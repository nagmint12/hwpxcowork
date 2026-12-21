// [hwpx-cowork] 2026-12-11 들어오는 파일의 경계(server/upload-guard.js) · 문서 묶음 풀기 한도(engine/container.js·zip-sync.js) ·
// 떨어진 작업자의 파일 열기(server/attach-parse.js) · 파일 참조 호스트(server/work-files.js fileRefHostOk) — 공격 꼴을 하나씩 넣어 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { inspectUpload, GUARD_LIMITS, checkDiskRoom } from '../server/upload-guard.js';
import { HwpxContainer } from '../engine/container.js';
import { containerFromBytesSync } from '../engine/toc.js';
import { parseUntrusted, hwpToHwpxIsolated, parseStats } from '../server/attach-parse.js';
import { fileSource, fileRefHostOk } from '../server/work-files.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';

const fixture = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
const HWPX = fixture('tool_memo_tracked.hwpx');
const HWP = fixture('hwp_import_min.hwp');

/** 손으로 짓는 ZIP — size(기록할 풀린 크기)·flags 를 일부러 틀리게 줄 수 있다 */
function makeZip(entries) {
  const local = []; const central = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '');
    const method = e.method ?? 8;
    const raw = method === 8 ? zlib.deflateRawSync(data) : data;
    const size = e.size ?? data.length; const flags = (e.flags ?? 0) | 0x800;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(raw.length, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(raw.length, 20); ch.writeUInt32LE(size, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    local.push(lh, name, raw); central.push(ch, name);
    off += 30 + name.length + raw.length;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, end]);
}
const docx = (extra = []) => makeZip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'word/document.xml', data: '<w:document/>' }, ...extra]);
const EXE = Buffer.concat([Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1'), Buffer.alloc(200)]);
const rejects = async (name, bytes, code, opts) => {
  await assert.rejects(() => inspectUpload(name, bytes, opts), (e) => { assert.equal(e.code, code, `${name}: ${e.message}`); return true; });
};

test('통과: 정상 문서·글·그림은 받는다(내용 꼴이 이름과 맞을 때)', async () => {
  assert.equal((await inspectUpload('보고서.hwpx', HWPX)).form, 'zip');
  assert.equal((await inspectUpload('서식.hwp', HWP)).form, 'ole');
  assert.equal((await inspectUpload('a.docx', docx())).form, 'zip');
  assert.equal((await inspectUpload('a.xlsx', makeZip([{ name: '[Content_Types].xml', data: '<T/>' }, { name: 'xl/workbook.xml', data: '<w/>' }]))).form, 'zip');
  assert.equal((await inspectUpload('a.pdf', Buffer.from('%PDF-1.7\n%…\n'))).form, 'pdf');
  assert.equal((await inspectUpload('a.png', Buffer.from('89504e470d0a1a0a0000', 'hex'))).form, 'image');
  assert.equal((await inspectUpload('a.csv', Buffer.from([0xc7, 0xd1, 0x2c, 0x31, 0x0a]))).form, 'text');   // CP949 '한,1'
  assert.equal((await inspectUpload('표.xls', Buffer.from('<html><table><tr><td>1</td></tr></table></html>'))).form, 'text');   // 공공 누리집 '엑셀 받기'
  assert.equal((await inspectUpload('a.doc', Buffer.from('{\\rtf1\\ansi 글}'))).form, 'rtf');
  assert.equal((await inspectUpload('a.svg', Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'))).form, 'text');
  assert.equal((await inspectUpload('기관.skill', makeZip([{ name: 'skill/SKILL.md', data: '# s' }]))).form, 'zip');
});

test('거절: 확장자만 바꾼 실행 파일·묶음 — 다른 사람이 받아 여는 파일이다', async () => {
  await rejects('보고서.pdf', EXE, 'BAD_FILE_TYPE');
  await rejects('보고서.txt', EXE, 'BAD_FILE_TYPE');
  await rejects('보고서.hwp', EXE, 'BAD_FILE_TYPE');
  await rejects('보고서.docx', EXE, 'BAD_FILE_TYPE');
  // [2026-12-14] 사용자 지시: 이름이 틀려도 실제 문서면 그 종류로 받는다 — PDF 를 .png 이름으로 둔 것은 .pdf 로(tests/web_fetch_toggle_sniff.test.mjs)
  assert.equal((await inspectUpload('보고서.png', Buffer.from('%PDF-1.4'))).name, '보고서.pdf');
  await rejects('보고서.docx', makeZip([{ name: 'payload.exe', data: EXE }]), 'BAD_FILE_TYPE');   // ZIP 이지만 DOCX 가 아니다
  await rejects('보고서.xls', makeZip([{ name: 'a', data: 'x' }]), 'BAD_FILE_TYPE');
  await rejects('setup.exe', EXE, 'BAD_FILE_TYPE');
  await rejects('자료.zip', makeZip([{ name: 'a.txt', data: 'x' }]), 'BAD_FILE_TYPE');
});

test('거절: 압축 폭탄 — 큰 풀린 크기·비정상 압축률·크기를 속인 자료·자료 수', async () => {
  // 자료 하나가 한도(256MB)보다 크다고 기록 — 풀지 않고 목록에서 거절
  await rejects('a.docx', docx([{ name: 'word/media/big.bin', data: 'x', size: GUARD_LIMITS.entry + 1 }]), 'UNSAFE_FILE');
  // 0 으로 채운 40MB(정직한 기록) — 압축률 수천 배
  await rejects('a.docx', docx([{ name: 'word/zero.xml', data: Buffer.alloc(40 * 1024 * 1024) }]), 'UNSAFE_FILE');
  // 기록은 1KB, 실제로는 10MB 로 풀림(크기를 속인 꼴 — 중앙 목록만 보는 검사를 지나간다)
  await rejects('a.docx', docx([{ name: 'word/lie.xml', data: Buffer.alloc(10 * 1024 * 1024), size: 1024 }]), 'UNSAFE_FILE');
  // 같은 자료를 여러 이름이 가리키는 꼴은 합한 기록 크기로 잡힌다 — 합 한도
  const many = Array.from({ length: 3 }, (_, i) => ({ name: `word/m${i}.bin`, data: 'x', size: 200 * 1024 * 1024 }));
  await rejects('a.docx', docx(many), 'UNSAFE_FILE');
  await rejects('a.docx', docx(Array.from({ length: GUARD_LIMITS.entries + 1 }, (_, i) => ({ name: `word/e${i}`, data: '', method: 0 }))), 'UNSAFE_FILE');
});

test('거절: 암호·경로 넘김·같은 이름·매크로가 든 Office', async () => {
  await rejects('a.docx', docx([{ name: 'word/x.xml', data: 'x', flags: 1 }]), 'UNSAFE_FILE');
  await rejects('a.docx', docx([{ name: '../../evil.xml', data: 'x' }]), 'UNSAFE_FILE');
  await rejects('a.docx', docx([{ name: 'word/document.xml', data: 'y' }]), 'UNSAFE_FILE');
  await rejects('a.docx', docx([{ name: 'word/vbaProject.bin', data: 'x' }]), 'UNSAFE_FILE');
  // office 문서 올리기(names:false)의 .xlsm 은 매크로 꼴이 그 형식이라 받는다(서버는 매크로를 돌리지 않는다)
  const xlsm = makeZip([{ name: '[Content_Types].xml', data: '<T/>' }, { name: 'xl/workbook.xml', data: '<w/>' }, { name: 'xl/vbaProject.bin', data: 'x' }]);
  assert.equal((await inspectUpload('a.xlsm', xlsm, { names: false })).form, 'zip');
  // 첨부로는 받지 않는 종류 — [2026-12-14] 내용이 Excel 이라 .xlsx 로 다시 보지만 매크로가 들어 거절(그 전에는 이름으로 BAD_FILE_TYPE)
  await rejects('a.xlsm', xlsm, 'UNSAFE_FILE');
});

test('문서 묶음 열기의 마지막 울타리: 크기를 속인 자료는 엔진이 풀지 않는다(비동기·동기 모두)', async () => {
  const lie = makeZip([{ name: 'mimetype', data: 'application/hwp+zip', method: 0 }, { name: 'Contents/section0.xml', data: Buffer.alloc(8 * 1024 * 1024), size: 100 }]);
  await assert.rejects(() => HwpxContainer.load(lie), /기록보다 크게|한도/);
  assert.throws(() => containerFromBytesSync(lie), /한도|크기/);
  // 정상 문서는 그대로 열린다
  const c = await HwpxContainer.load(HWPX);
  assert.ok(c.order.length > 3 && c.getText('Contents/section0.xml').includes('<hs:sec'));
  assert.ok(containerFromBytesSync(HWPX).order.length > 3);
});

test('떨어진 작업자: HWP 를 HWPX 로 바꾸고 글을 뽑는다 · 시간 한도를 넘으면 작업자를 버리고 다음 일은 새 작업자가', async () => {
  const hwpx = await hwpToHwpxIsolated(HWP);
  assert.ok(hwpx.length > 100 && hwpx.subarray(0, 2).toString() === 'PK');
  const r = await parseUntrusted(HWP, '.hwp', { name: '서식.hwp' });
  assert.ok(r.hwpx && r.hwpx.length > 100, '바꾼 HWPX 를 돌려준다(곁 파일로 둔다)');
  assert.equal(typeof r.out.text, 'string');
  const before = parseStats.timeouts;
  const slow = Buffer.from('가,나,다,라\n'.repeat(1500000));   // 글 뽑기에 수백 ms 가 걸리는 큰 CSV
  await assert.rejects(() => parseUntrusted(slow, '.csv', { timeoutMs: 20 }), (e) => e.code === 'PARSE_TIMEOUT');
  assert.equal(parseStats.timeouts, before + 1);
  const again = await parseUntrusted(Buffer.from('한글 글'), '.txt');
  assert.equal(again.out.text, '한글 글');
  // 깨진 HWP 는 본 프로세스를 건드리지 않고 '바꾸지 못함'으로 끝난다
  const bad = await parseUntrusted(Buffer.concat([HWP.subarray(0, 512), Buffer.alloc(4096, 0xff)]), '.hwp');
  assert.ok(bad.convertFailed || bad.out?.error);
});

test('파일 참조(ChatGPT file)의 download_url 은 그 앱의 파일 저장소 호스트만', () => {
  assert.equal(fileRefHostOk('https://files.oaiusercontent.com/file-abc?se=1', {}), true);
  assert.equal(fileRefHostOk('https://sdmntpr.oaiusercontent.com/x', {}), true);
  for (const bad of ['https://evil.example.com/x', 'https://oaiusercontent.com.evil.com/x', 'https://evilopenai.com/x', 'notaurl']) assert.equal(fileRefHostOk(bad, {}), false, bad);
  assert.throws(() => fileSource({ file: { download_url: 'https://evil.example.com/a.hwpx', file_id: 'f1' } }, {}), (e) => e.code === 'FILE_REF_HOST' && e.status === 403);
  assert.equal(fileSource({ file: { download_url: 'https://files.oaiusercontent.com/f', file_id: 'f1' } }, {}).sourceFileId, 'f1');
  assert.throws(() => fileSource({ file: { download_url: 'https://files.oaiusercontent.com/f', file_id: 'f1' } }, { attachments: { fileRefHosts: [] } }), (e) => e.code === 'FILE_REF_HOST');
  assert.equal(fileRefHostOk('https://files.example.org/f', { attachments: { fileRefHosts: ['example.org'] } }), true);
});

test('서비스 경계: 사람 첨부·AI 결과 파일·문서 올리기 모두 같은 검사 · 디스크 하한', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const users = [{ name: '관리자', token: 'test-only-guard', role: 'admin' }];
  const config = { users, publicUrl: 'https://files.example.test', attachments: { maxBytes: 52428800, maxPerDoc: 100 }, agents: { leaseMinutes: 15 } };
  const service = new Service({ store: new Store(dir), config, hub: { broadcast() {} }, ai: { enabled: false } });
  const user = users[0];
  const meta = await service.createDocument({ fileName: '문서.hwpx', bytes: HWPX, user });
  const id = meta.id;
  await assert.rejects(() => service.addAttachment(id, { name: '자료.pdf', bytes: EXE }, user), (e) => e.code === 'BAD_FILE_TYPE' && e.status === 415);
  await assert.rejects(() => service.addAttachment(id, { name: '자료.docx', bytes: docx([{ name: 'word/z.xml', data: Buffer.alloc(40 * 1024 * 1024) }]) }, user), (e) => e.code === 'UNSAFE_FILE' && e.status === 422);
  await assert.rejects(() => service.createDocument({ fileName: '폭탄.hwpx', bytes: makeZip([{ name: 'Contents/section0.xml', data: Buffer.alloc(4 * 1024 * 1024), size: 10 }]), user }), (e) => e.code === 'UNSAFE_FILE');
  // HWP 첨부는 올릴 때 작업자가 HWPX 로 바꿔 곁 파일로 둔다 — 엔진 보기는 그것을 읽는다
  const a = await service.addAttachment(id, { name: '서식.hwp', bytes: HWP }, user);
  const entry = service._metaView(id).attachments.find((x) => x.aid === a.aid);
  assert.equal(entry.converted, 'hwpx');
  const src = service.attach.engineBytes(id, entry);
  assert.equal(src.converted, true); assert.equal(src.bytes.subarray(0, 2).toString(), 'PK');
  // 디스크 하한을 넘기면 507
  config.attachments.minFreeBytes = Number.MAX_SAFE_INTEGER;
  await assert.rejects(() => service.addAttachment(id, { name: '메모.txt', bytes: Buffer.from('글') }, user), (e) => e.code === 'NO_SPACE' && e.status === 507);
  assert.throws(() => checkDiskRoom(dir, 0, Number.MAX_SAFE_INTEGER), (e) => e.code === 'NO_SPACE');
});

// [hwpx-cowork] 2026-12-19 배포용(암호화) HWPX — 매니페스트에 암호화 표지 + 본문이 XML 이 아니면 올릴 때 422 UNSAFE_FILE(샘플 21-1). 합성 묶음(표지만 흉내)
test('거절: 배포용(암호화) HWPX — 매니페스트 표지 + 이진 본문 · 표지만 있고 본문이 XML 이면 받는다', async () => {
  const man = '<?xml version="1.0"?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><odf:file-entry odf:full-path="Contents/section0.xml" odf:media-type="application/xml"><odf:encryption-data odf:checksum-type="SHA1" odf:checksum="AAAA"><odf:algorithm odf:algorithm-name="AES"/></odf:encryption-data></odf:file-entry></odf:manifest>';
  const bin = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 37 + 11) & 255));
  const base = [{ name: 'mimetype', data: 'application/hwp+zip', method: 0 }, { name: 'META-INF/manifest.xml', data: man }, { name: 'Contents/header.xml', data: '<hh:head/>' }];
  for (const method of [0, 8]) {
    const enc = makeZip([...base, { name: 'Contents/section0.xml', data: bin, method }]);
    await assert.rejects(() => inspectUpload('배포용.hwpx', enc), (e) => e.code === 'UNSAFE_FILE' && e.status === 422 && /배포용\(암호화\) 문서라 서버가 본문을 읽을 수 없습니다/.test(e.message) && /해제/.test(e.message), `method ${method}`);
    await assert.rejects(() => inspectUpload('배포용.hwp', enc), (e) => e.code === 'UNSAFE_FILE', '.hwp 이름의 HWPX 도');
  }
  const plain = makeZip([...base, { name: 'Contents/section0.xml', data: '\uFEFF<?xml version="1.0"?><hs:sec/>' }]);
  assert.equal((await inspectUpload('표지만.hwpx', plain)).form, 'zip');
  const noMark = makeZip([{ name: 'mimetype', data: 'application/hwp+zip', method: 0 }, { name: 'META-INF/manifest.xml', data: '<odf:manifest/>' }, { name: 'Contents/section0.xml', data: bin, method: 0 }]);
  assert.equal((await inspectUpload('표지없음.hwpx', noMark)).form, 'zip', '표지가 없으면 예전처럼(본문 검사는 엔진이)');
  assert.equal((await inspectUpload('a.hwpx', HWPX)).form, 'zip');
});
