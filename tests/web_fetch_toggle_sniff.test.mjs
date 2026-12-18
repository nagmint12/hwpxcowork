// [hwpx-cowork] 2026-12-14 사용자 지시:
//   ① 관리자 [기능 설정] '서버가 웹 파일 받기'(config.attachments.webFetch)를 재시작 없이 켜고 끈다 — 서버 AI·원격 앱 연결의 save_result_file {url}
//   ② 이름과 내용이 달라도 실제 문서(HWP·HWPX·DOC·DOCX·XLS·XLSX·PPT·PPTX·PDF)면 그 종류의 확장자로 바꿔 받는다(server/upload-guard.js)
//      — 예: 정책브리핑 공고문 「….hwpx」의 속이 HWP(OLE). 문서가 아닌 내용(실행 파일·압축·웹 페이지)·위험한 묶음은 예전처럼 거절.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { inspectUpload, withExt } from '../server/upload-guard.js';
import { sniffExt, fileNameFor } from '../server/file-names.js';
import { createAdminAccounts } from '../server/admin-accounts.js';
import { createWorkFiles } from '../server/work-files.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';

const fixture = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
const HWPX = fixture('tool_memo_tracked.hwpx');
const HWP = fixture('hwp_import_min.hwp');

function makeZip(entries) {
  const local = []; const central = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8'); const data = Buffer.from(e.data ?? '');
    const raw = zlib.deflateRawSync(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(raw.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(raw.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    local.push(lh, name, raw); central.push(ch, name); off += 30 + name.length + raw.length;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, end]);
}
const office = (dir, extra = []) => makeZip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: `${dir}/main.xml`, data: '<x/>' }, ...extra]);
/**
 * 작은 진짜 OLE 복합 파일(CFB v3, 512바이트 섹터) — 디렉터리만 있고 스트림은 비었다(종류 가르기는 뿌리 아래 이름만 본다).
 * items = 이름 | [저장소 이름, items](하위 저장소 — 끼워 넣은 개체)
 */
function ole(...items) {
  const NONE = 0xFFFFFFFF, END = 0xFFFFFFFE;
  const ents = [{ name: 'Root Entry', type: 5, left: NONE, right: NONE, child: NONE }];
  const add = (list) => {   // 형제는 오른쪽으로 잇는다(붉은검은 나무 색은 읽는 쪽이 보지 않는다)
    let first = NONE, prev = null;
    for (const it of list) {
      const e = Array.isArray(it) ? { name: it[0], type: 1, left: NONE, right: NONE, child: NONE } : { name: it, type: 2, left: NONE, right: NONE, child: NONE };
      const id = ents.push(e) - 1;
      if (prev) prev.right = id; else first = id;
      prev = e;
      if (Array.isArray(it)) e.child = add(it[1]);
    }
    return first;
  };
  ents[0].child = add(items);
  const dirSectors = Math.ceil(ents.length / 4);
  const head = Buffer.alloc(512, 0);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(head, 0);
  head.writeUInt16LE(0x3E, 0x18); head.writeUInt16LE(3, 0x1A); head.writeUInt16LE(0xFFFE, 0x1C); head.writeUInt16LE(9, 0x1E); head.writeUInt16LE(6, 0x20);
  head.writeUInt32LE(1, 0x2C); head.writeUInt32LE(1, 0x30); head.writeUInt32LE(4096, 0x38);
  head.writeUInt32LE(END, 0x3C); head.writeUInt32LE(END, 0x44);
  for (let i = 0; i < 109; i++) head.writeUInt32LE(i === 0 ? 0 : NONE, 0x4C + i * 4);
  const fat = Buffer.alloc(512, 0xFF);
  fat.writeUInt32LE(0xFFFFFFFD, 0);
  for (let i = 0; i < dirSectors; i++) fat.writeUInt32LE(i === dirSectors - 1 ? END : i + 2, (i + 1) * 4);
  const dir = Buffer.alloc(dirSectors * 512, 0);
  ents.forEach((e, i) => {
    const o = i * 128; const nb = Buffer.from(`${e.name}\u0000`, 'utf16le');
    nb.copy(dir, o); dir.writeUInt16LE(nb.length, o + 0x40); dir[o + 0x42] = e.type; dir[o + 0x43] = 1;
    dir.writeUInt32LE(e.left, o + 0x44); dir.writeUInt32LE(e.right, o + 0x48); dir.writeUInt32LE(e.child, o + 0x4C);
    dir.writeUInt32LE(END, o + 0x74); dir.writeUInt32LE(0, o + 0x78);
  });
  for (let i = ents.length; i < dirSectors * 4; i++) { dir.writeUInt32LE(NONE, i * 128 + 0x44); dir.writeUInt32LE(NONE, i * 128 + 0x48); dir.writeUInt32LE(NONE, i * 128 + 0x4C); }
  return Buffer.concat([head, fat, dir]);
}
const EXE = Buffer.concat([Buffer.from('MZ\x90\x00', 'latin1'), Buffer.alloc(200)]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n');

test('내용으로 문서 종류: 이름이 틀려도 실제 문서면 그 확장자로 바꿔 받는다', async () => {
  const cases = [
    ['국토교통부 공고문.hwpx', HWP, '국토교통부 공고문.hwp', 'ole'],   // 사용자 보고 — 속이 HWP 인 .hwpx
    ['서식.docx', HWPX, '서식.hwpx', 'zip'],
    ['표.xlsx', office('word'), '표.docx', 'zip'],
    ['발표.docx', office('ppt'), '발표.pptx', 'zip'],
    ['자료.pptx', office('xl'), '자료.xlsx', 'zip'],
    ['논문.png', PDF, '논문.pdf', 'pdf'],
    ['download.do', PDF, 'download.pdf', 'pdf'],
    ['이름없음', PDF, '이름없음.pdf', 'pdf'],
    ['설치.exe', HWP, '설치.hwp', 'ole'],   // 문서 바이트에 실행 파일 이름 — 저장은 .hwp 로(실행되지 않는다)
    ['예전.hwp', ole('WordDocument'), '예전.doc', 'ole'],
    ['예전.hwpx', ole('Workbook'), '예전.xls', 'ole'],
    ['예전.pdf', ole('PowerPoint Document'), '예전.ppt', 'ole'],
  ];
  for (const [name, bytes, want, form] of cases) {
    const g = await inspectUpload(name, bytes);
    assert.equal(g.name, want, name); assert.equal(g.form, form, name); assert.ok(g.renamedFrom !== undefined, name);
  }
  // 이름이 맞으면 그대로(renamedFrom 없음)
  const same = await inspectUpload('공고문.hwp', HWP);
  assert.equal(same.name, '공고문.hwp'); assert.equal(same.renamedFrom, undefined);
  assert.equal((await inspectUpload('양식.hwp', HWPX)).name, '양식.hwp', 'HWPX 를 .hwp 이름으로 둔 것은 예전처럼 그 이름으로');
});

test('문서가 아닌 내용·위험한 묶음은 이름을 바꿔 주지 않고 거절한다', async () => {
  const no = async (name, bytes, code) => assert.rejects(() => inspectUpload(name, bytes), (e) => { assert.equal(e.code, code, `${name}: ${e.message}`); return true; });
  await no('공고문.hwpx', EXE, 'BAD_FILE_TYPE');
  await no('공고문.hwpx', Buffer.from('<!doctype html><html><title>오류</title></html>'), 'BAD_FILE_TYPE');
  await no('공고문.hwpx', makeZip([{ name: 'a.txt', data: 'x' }]), 'BAD_FILE_TYPE');   // 문서가 아닌 ZIP
  await no('공고문.hwpx', ole('Something'), 'BAD_FILE_TYPE');   // 종류를 모르는 OLE
  await no('자료.zip', makeZip([{ name: 'a.txt', data: 'x' }]), 'BAD_FILE_TYPE');
  // 검증 지적: 이름을 바꿀 때 PDF 는 맨 앞 %PDF- 만, HWPX 는 짜임(Contents/header.xml + content.hpf·mimetype)이 있을 때만
  await no('설치.exe', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100), Buffer.from('%PDF-1.4')]), 'BAD_FILE_TYPE');
  await no('p.hwpx', Buffer.from('<html>%PDF-1.4</html>'), 'BAD_FILE_TYPE');
  await no('묶음.zip', makeZip([{ name: 'Contents/x.xml', data: '<x/>' }, { name: 'tool.exe', data: 'MZ' }]), 'BAD_FILE_TYPE');
  // 매크로: Word 문서로 바꿔 다시 보면 매크로 꼴이라 거절(.docx 는 매크로를 담지 않는 꼴)
  await no('표.xlsx', office('word', [{ name: 'word/vbaProject.bin', data: 'x' }]), 'UNSAFE_FILE');
  // 압축 폭탄 꼴은 이름을 바꿔 다시 보지 않는다
  await no('공고문.hwp', makeZip([{ name: 'Contents/x.xml', data: '' }, { name: '../evil', data: 'x' }]), 'UNSAFE_FILE');
});

test('이름 도우미·웹 받기 이름: OLE 종류 가르기 · .docx·.xlsx·.pptx 끼리는 머리 훑기로 바꾸지 않음', () => {
  assert.equal(withExt('a.b.hwpx', '.hwp'), 'a.b.hwp'); assert.equal(withExt('a', '.pdf'), 'a.pdf');
  assert.equal(sniffExt(HWP), '.hwp');
  assert.equal(sniffExt(ole('WordDocument')), '.doc');
  assert.equal(sniffExt(ole('Book')), '.xls');
  assert.equal(sniffExt(ole('Bookmarks')), null, "짧은 이름 'Book' 은 끝까지 맞아야");
  // 검증 지적: 끼워 넣은 개체(하위 저장소)의 스트림 이름으로 종류를 바꾸지 않는다 — Word 개체를 품은 XLS 는 XLS
  assert.equal(sniffExt(ole('Workbook', ['MBD0001', ['WordDocument', '1Table']])), '.xls');
  assert.equal(sniffExt(ole('PowerPoint Document', ['MBD0002', ['Workbook']])), '.ppt');
  assert.equal(fileNameFor({ given: 'book.xls', bytes: ole('Workbook', ['MBD0001', ['WordDocument']]) }), 'book.xls');
  assert.equal(sniffExt(Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(504), Buffer.from('WordDocument\u0000', 'utf16le')])), null, '디렉터리를 읽지 못하는 OLE = 모름');
  assert.equal(fileNameFor({ given: '공고문.hwpx', bytes: HWP }), '공고문.hwp');
  assert.equal(fileNameFor({ given: '예전.hwp', bytes: ole('WordDocument') }), '예전.doc');
  assert.equal(fileNameFor({ given: '표.xlsx', bytes: office('word') }), '표.xlsx', '묶음 목록을 읽는 서버 검사가 가른다');
  assert.equal(fileNameFor({ given: '자료.bin', bytes: office('word') }), '자료.docx');
});

async function setup() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-webfetch-sniff-'));
  const configFile = path.join(temp, 'config.json');
  const users = [{ name: '관리자', token: 'test-only-wf-admin', role: 'admin' }];
  fs.writeFileSync(configFile, JSON.stringify({ users, attachments: { maxPerDoc: 100 } }, null, 2));
  const config = { users: [...users], configFile, publicUrl: 'https://files.example.test', attachments: { maxBytes: 4194304, maxPerDoc: 100 }, agents: { leaseMinutes: 15 } };
  const service = new Service({ store: new Store(path.join(temp, 'data')), config, hub: { broadcast() {} }, ai: { enabled: false } });
  const downloads = [];
  const work = createWorkFiles({ config, service, download: async (url) => { downloads.push(url); return { bytes: HWP, mime: 'application/octet-stream', name: '공고문.hwpx', url }; } });
  service.workFiles = work;
  const accounts = createAdminAccounts({ config });
  return { temp, configFile, config, service, work, accounts, user: users[0], downloads,
    close: () => { const r = path.resolve(temp); assert.ok(path.basename(r).startsWith('hwpx-webfetch-sniff-')); fs.rmSync(r, { recursive: true, force: true }); } };
}

test('관리자 [기능 설정] 서버가 웹 파일 받기: 기본 끔 → 켜면 재시작 없이 서버가 받고 → 끄면 다시 막음', async (t) => {
  const s = await setup(); t.after(s.close);
  const doc = await s.service.createDocument({ fileName: '문서.hwpx', bytes: HWPX, user: s.user });
  const f0 = s.accounts.features();
  assert.equal(f0.attachments.webFetch, false, '기본 끔');
  await assert.rejects(() => s.work.save({ doc_id: doc.id, url: 'https://www.example.go.kr/a.hwpx' }, s.user), (e) => e.code === 'WEB_FETCH_OFF' && /기능 설정/.test(e.message));
  assert.equal(s.downloads.length, 0);
  for (const bad of [{ webFetch: 'yes' }, { webFetch: true, other: 1 }, {}]) {
    assert.throws(() => s.accounts.saveFeatures({ attachments: bad }, f0.revision), (e) => e.code === 'INVALID_FEATURES', JSON.stringify(bad));
  }
  const f1 = s.accounts.saveFeatures({ attachments: { webFetch: true } }, f0.revision);
  assert.equal(f1.attachments.webFetch, true);
  const raw = JSON.parse(fs.readFileSync(s.configFile, 'utf8'));
  assert.equal(raw.attachments.webFetch, true); assert.equal(raw.attachments.maxPerDoc, 100, '다른 첨부 설정은 그대로');
  assert.equal(raw.attachments.maxBytes, undefined, '첨부 크기는 바꾸지 않았다');
  // 서버가 받고, 속이 HWP 인 .hwpx 는 .hwp 로 저장된다
  const saved = await s.work.save({ doc_id: doc.id, url: 'https://www.example.go.kr/a.hwpx' }, s.user);
  assert.equal(s.downloads.length, 1); assert.match(saved.name, /\.hwp$/);
  // 첨부 크기와 함께 저장해도 서로 덮지 않는다
  const f2 = s.accounts.saveFeatures({ attachments: { maxMb: 3 } }, f1.revision);
  assert.equal(f2.attachments.webFetch, true); assert.equal(f2.attachments.maxMb, 3);
  const f3 = s.accounts.saveFeatures({ attachments: { webFetch: false } }, f2.revision);
  assert.equal(f3.attachments.webFetch, false); assert.equal(f3.attachments.maxMb, 3);
  await assert.rejects(() => s.work.save({ doc_id: doc.id, url: 'https://www.example.go.kr/b.hwpx' }, s.user), (e) => e.code === 'WEB_FETCH_OFF');
  assert.equal(s.downloads.length, 1);
});

test('서비스: 사람 첨부·AI 결과 파일·문서 올리기 모두 실제 종류의 이름으로 저장', async (t) => {
  const s = await setup(); t.after(s.close);
  // 문서 올리기: 속이 HWP 인 .hwpx → HWP 로 받아 HWPX 로 바꿔 연다
  const doc = await s.service.createDocument({ fileName: '국토교통부 공고문.hwpx', bytes: HWP, user: s.user });
  assert.ok(doc.id);
  await assert.rejects(() => s.service.createDocument({ fileName: '보고서.hwpx', bytes: office('word'), user: s.user }), (e) => e.code === 'BAD_FILE' && /DOCX/.test(e.message));
  // 사람 첨부
  const a = await s.service.addAttachment(doc.id, { name: '국토교통부 공고문.hwpx', bytes: HWP }, s.user);
  assert.equal(a.name, '국토교통부 공고문.hwp');
  const entry = s.service._metaView(doc.id).attachments.find((x) => x.aid === a.aid);
  assert.equal(entry.converted, 'hwpx', 'HWP 첨부로 다뤄 HWPX 곁 파일을 만든다');
  await assert.rejects(() => s.service.addAttachment(doc.id, { name: '공고문.hwpx', bytes: EXE }, s.user), (e) => e.code === 'BAD_FILE_TYPE');
});
