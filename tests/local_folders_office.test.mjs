// PC 폴더의 office 문서(2026-12-02 — 사용자 지시 '폴더를 여니까 docx pdf 등이 추가가 안된다'): DOCX·PPTX·XLSX·PDF·Markdown·HTML 도
// HWPX 처럼 PC 폴더 목록에 보이고, 처음 열 때 office 저장소에 등록되며, 고친 파일을 그 PC 파일에 다시 쓴다(server/local-folders.js·server/office.js).
// 그리고 두레이 드라이브에서 가져오기도 office 문서로(server/drive.js importDocument — 가짜 두레이).
//   node --test tests/local_folders_office.test.mjs
// 임시 서버·임시 PC 폴더(ASCII 이름)만 쓴다. 지운 파일은 HWPX_COWORK_LOCAL_TRASH 폴더로(휴지통을 건드리지 않는다). GenOffice 번들이 없으면 건너뛴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, fixture } from './helpers/server.mjs';
import { genofficeAvailable } from '../integrations/genoffice/runtime.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SKIP = !genofficeAvailable() && 'GenOffice 번들이 없다(vendor/genoffice)';
const MD = Buffer.from('# Notes\n\nfirst line\n', 'utf8');
const HTML = Buffer.from('<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>Page</title></head><body><p>hello</p></body></html>\n', 'utf8');
const HWPX = fs.readFileSync(fixture('hangul_trk_brk_base.hwpx'));

/** 쪽 하나짜리 PDF(xref 자리를 맞게 셈) */
function tinyPdf() {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(80); }
  throw new Error(`기다리다 시간 초과: ${what} (${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

async function setup(t, { files = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-pc-office-'));
  const pc = path.join(tmp, 'docs');
  const trash = path.join(tmp, 'trash');
  fs.mkdirSync(path.join(pc, 'sub'), { recursive: true });
  for (const [rel, bytes] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(pc, rel)), { recursive: true }); fs.writeFileSync(path.join(pc, rel), bytes); }
  const srv = await startServer({ config: { local: { enabled: true, writeDelayMs: 40 }, office: { enabled: true } }, env: { HWPX_COWORK_LOCAL_TRASH: trash } });
  t.after(async () => { await srv.stop(); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 남겨도 됨 */ } });
  const A = srv.api('admin');
  const linked = (await A('/api/local/links', { method: 'POST', body: { path: pc } })).link;
  const office = async () => (await A('/api/office')).docs;
  const byName = async (name) => (await office()).find((d) => d.name === name);
  const rescan = () => A('/api/local/rescan', { method: 'POST' });
  const fileOf = async (id) => Buffer.from(await A(`/api/office/${id}/file`));
  return { srv, A, pc, trash, linked, office, byName, rescan, fileOf };
}

test('PC 폴더 목록: office 파일(DOCX·PDF·MD·HTML)이 보이고, 다시 훑어도 같은 id·겹치지 않음, HWP·TXT 는 싣지 않는다', { skip: SKIP }, async (t) => {
  const { A, pc, linked, office, rescan } = await setup(t, {
    files: { 'notes.md': MD, 'page.htm': HTML, 'scan.pdf': tinyPdf(), 'only/deck.markdown': MD, 'report.hwpx': HWPX, 'old.hwp': Buffer.from('x'), 'memo.txt': Buffer.from('x') },
  });
  const docs = await office();
  const names = docs.map((d) => d.name).sort();
  assert.deepEqual(names, ['deck.markdown', 'notes.md', 'page.htm', 'scan.pdf']);
  for (const d of docs) {
    assert.match(d.id, /^o[0-9a-f]{12}$/);
    assert.equal(d.local.state, 'file');
    assert.equal(d.version, 0);
    assert.equal(d.space, 'private');
  }
  assert.equal(docs.find((d) => d.name === 'scan.pdf').kind, 'pdf');
  assert.equal(docs.find((d) => d.name === 'page.htm').kind, 'html');
  assert.equal(docs.find((d) => d.name === 'notes.md').folderId, linked.folderId);
  // office 파일만 든 하위 폴더도 문서함 폴더로 비친다
  const lib = await A('/api/library');
  const only = lib.folders.find((f) => f.name === 'only');
  assert.ok(only, 'office 파일만 든 폴더가 보인다');
  assert.equal(docs.find((d) => d.name === 'deck.markdown').folderId, only.id);
  // HWPX 는 그대로 문서함 목록에(office 목록에는 없다)
  assert.ok(lib.docs.some((d) => d.fileName === 'report.hwpx'));
  assert.ok(!lib.docs.some((d) => /\.(md|htm|pdf|markdown)$/.test(d.fileName || '')));
  // 다시 훑어도 같은 id, 겹치지 않음
  await rescan(); await rescan();
  const again = await office();
  assert.deepEqual(again.map((d) => d.id).sort(), docs.map((d) => d.id).sort());
  assert.ok(fs.existsSync(path.join(pc, 'old.hwp')));
});

test('열기 → 등록, 저장 → PC 파일에 쓰기, 밖에서 바뀐 파일은 다시 읽기(PC 파일이 기준)', { skip: SKIP }, async (t) => {
  const { srv, A, pc, office, byName, rescan, fileOf } = await setup(t, { files: { 'notes.md': MD, 'scan.pdf': tinyPdf() } });
  const pseudo = await byName('notes.md');
  // 처음 부르면 office 저장소에 등록된다(같은 id)
  const opened = await A(`/api/office/${pseudo.id}`);
  assert.equal(opened.id, pseudo.id);
  assert.equal(opened.version, 1);
  assert.equal(opened.local.state, 'ok');
  assert.ok(fs.existsSync(path.join(srv.dataDir, 'office', pseudo.id, 'meta.json')));
  assert.ok((await fileOf(pseudo.id)).equals(MD));
  await rescan();
  const list = await office();
  assert.equal(list.filter((d) => d.name === 'notes.md').length, 1, '등록 뒤에도 하나');
  assert.equal(list.find((d) => d.name === 'notes.md').version, 1);
  // DOCX: 탐색기로 넣은 파일도 목록에 보이고 열면 등록된다(빈 DOCX 는 서버의 새 문서 생성기로 만든 바이트)
  const blank = await A('/api/office/new', { method: 'POST', body: { kind: 'docx', title: 'seed' } });
  const docxBytes = Buffer.from(await A(`/api/office/${blank.id}/file`));
  fs.writeFileSync(path.join(pc, 'sub', 'letter.docx'), docxBytes);
  await rescan();
  const docxPseudo = await byName('letter.docx');
  assert.equal(docxPseudo.kind, 'docx'); assert.equal(docxPseudo.local.state, 'file');
  const docxOpened = await A(`/api/office/${docxPseudo.id}`);
  assert.equal(docxOpened.version, 1); assert.equal(docxOpened.local.state, 'ok');
  assert.ok((await fileOf(docxPseudo.id)).equals(docxBytes));
  // PDF 도 열린다(읽기만). 개발 나무(vendor/genoffice)의 GenOffice CLI 는 pdfium.wasm 을 찾지 못해(앱 묶음은 vendor/genoffice-cli/wasm 에 있다,
  // runtime.mjs 는 GENOFFICE_* 환경을 넘기지 않는다) 그때는 열기만 건너뛴다 — 못 연 파일은 등록하지 않고 목록에 그대로 남아야 한다
  const pdf = await byName('scan.pdf');
  const pdfRes = await A.res(`/api/office/${pdf.id}`);
  if (pdfRes.ok) {
    assert.equal(pdfRes.data.kind, 'pdf');
    assert.equal(pdfRes.data.local.state, 'ok');
  } else {
    assert.equal(pdfRes.data.error, 'OPEN');
    assert.match(pdfRes.data.message, /pdfium/);
    t.diagnostic('이 나무의 GenOffice 는 pdfium.wasm 이 없어 PDF 열기는 건너뜀');
    const still = await byName('scan.pdf');
    assert.equal(still.id, pdf.id); assert.equal(still.local.state, 'file');
    assert.ok(!fs.existsSync(path.join(srv.dataDir, 'office', pdf.id)), '못 연 PDF 는 등록하지 않는다');
  }
  // 편집기 저장 = 작업 파일 바꾸기 → 잠깐 뒤 PC 파일에(임시 파일 → 이름 바꿔 끼우기)
  const edited = Buffer.from('# Notes\n\nedited in app\n', 'utf8');
  const saved = await A(`/api/office/${pseudo.id}/file`, { method: 'PUT', body: edited, raw: true, headers: { 'x-base-version': '1', 'content-type': 'application/octet-stream' } });
  assert.equal(saved.version, 2);
  await until(() => fs.readFileSync(path.join(pc, 'notes.md')).equals(edited), 'PC 파일에 쓰기');
  await until(async () => (await A(`/api/office/${pseudo.id}`)).local.state === 'ok', '쓰기 뒤 상태 ok');
  assert.ok(!fs.readdirSync(pc).some((n) => /\.tmp|~/.test(n)), '임시 파일이 남지 않는다');
  // 밖(탐색기·다른 프로그램)에서 바뀐 파일 → 다음에 부를 때 그 내용으로 판이 오른다
  await sleep(30);
  const outside = Buffer.from('# Notes\n\nchanged outside, longer text\n', 'utf8');
  fs.writeFileSync(path.join(pc, 'notes.md'), outside);
  const reread = await until(async () => { const d = await A(`/api/office/${pseudo.id}`); return d.version === 3 && d; }, '밖에서 바뀐 파일 다시 읽기');
  assert.equal(reread.local.state, 'ok');
  assert.ok((await fileOf(pseudo.id)).equals(outside));
  // 다시 읽은 판은 PC 파일에 되쓰지 않는다(내용 그대로)
  await sleep(300);
  assert.ok(fs.readFileSync(path.join(pc, 'notes.md')).equals(outside));
  // 서버를 다시 켜도 같은 문서(같은 id·판)로 잇고 겹치지 않는다
  await srv.restart();
  const after = (await office()).filter((d) => d.name === 'notes.md');
  assert.equal(after.length, 1);
  assert.equal(after[0].id, pseudo.id); assert.equal(after[0].version, 3); assert.equal(after[0].local.state, 'ok');
});

test('PC 폴더 안에서 올리기·새 문서·이름 바꾸기·옮기기·지우기 = PC 파일에 그대로, 서버 문서를 PC 폴더로 옮기면 파일이 생긴다', { skip: SKIP }, async (t) => {
  const { srv, A, pc, trash, linked, byName } = await setup(t, { files: { 'keep.md': MD, 'scan.pdf': tinyPdf() } });
  const sub = (await A('/api/library')).folders.find((f) => f.name === 'sub');
  // 올리기(PC 폴더) — 그 폴더에 파일로, 같은 이름이면 (2)
  const up = await A(`/api/office?folderId=${encodeURIComponent(linked.folderId)}`, { method: 'POST', body: MD, raw: true, headers: { 'x-file-name': encodeURIComponent('up.md'), 'content-type': 'application/octet-stream' } });
  assert.equal(up.local.state, 'ok');
  assert.equal(up.folderId, linked.folderId);
  assert.ok(fs.readFileSync(path.join(pc, 'up.md')).equals(MD));
  const up2 = await A(`/api/office?folderId=${encodeURIComponent(linked.folderId)}`, { method: 'POST', body: HTML, raw: true, headers: { 'x-file-name': encodeURIComponent('up.md'), 'content-type': 'application/octet-stream' } });
  assert.equal(up2.name, 'up (2).md');
  assert.ok(fs.existsSync(path.join(pc, 'up (2).md')));
  // 새 문서(빈 DOCX·HTML) — 그 폴더에 파일로
  const page = await A('/api/office/new', { method: 'POST', body: { kind: 'html', title: 'new page', folderId: sub.id } });
  assert.equal(page.local.state, 'ok');
  assert.ok(fs.existsSync(path.join(pc, 'sub', 'new page.html')));
  const docx = await A('/api/office/new', { method: 'POST', body: { kind: 'docx', title: 'letter', folderId: linked.folderId } });
  assert.equal(docx.kind, 'docx');
  const docxBytes = fs.readFileSync(path.join(pc, 'letter.docx'));
  assert.equal(docxBytes.subarray(0, 2).toString('latin1'), 'PK');
  // 이름 바꾸기 = 파일 이름 바꾸기(확장자 그대로, 못 쓰는 글자는 _)
  const renamed = await A(`/api/office/${up.id}`, { method: 'PATCH', body: { title: 'plan: v1' } });
  assert.equal(renamed.title, 'plan_ v1');
  assert.ok(fs.existsSync(path.join(pc, 'plan_ v1.md')) && !fs.existsSync(path.join(pc, 'up.md')));
  // 옮기기(PC 폴더 안) = 파일 옮기기, 서버 문서함으로는 옮기지 않는다
  const moved = await A(`/api/office/${up.id}/location`, { method: 'PATCH', body: { folderId: sub.id } });
  assert.equal(moved.folderId, sub.id);
  assert.ok(fs.existsSync(path.join(pc, 'sub', 'plan_ v1.md')) && !fs.existsSync(path.join(pc, 'plan_ v1.md')));
  assert.equal((await A.res(`/api/office/${up.id}/location`, { method: 'PATCH', body: { space: 'public' } })).data.error, 'LOCAL_ONLY');
  // 옮긴 뒤 저장해도 옮긴 파일에 쓴다
  const edited = Buffer.from('moved and edited\n', 'utf8');
  await A(`/api/office/${up.id}/file`, { method: 'PUT', body: edited, raw: true, headers: { 'content-type': 'application/octet-stream' } });
  await until(() => fs.readFileSync(path.join(pc, 'sub', 'plan_ v1.md')).equals(edited), '옮긴 파일에 쓰기');
  // 서버 문서함의 office 문서를 PC 폴더로 옮기면 그 폴더에 파일이 생기고 이어진다
  const server = await A('/api/office?space=private', { method: 'POST', body: HTML, raw: true, headers: { 'x-file-name': encodeURIComponent('server page.html'), 'content-type': 'application/octet-stream' } });
  assert.equal(server.local, undefined);
  const attached = await A(`/api/office/${server.id}/location`, { method: 'PATCH', body: { folderId: linked.folderId } });
  assert.equal(attached.local.state, 'ok');
  assert.ok(fs.readFileSync(path.join(pc, 'server page.html')).equals(HTML));
  // 지우기 = PC 파일도(여기서는 trash 폴더로)
  await A(`/api/office/${up2.id}`, { method: 'DELETE' });
  assert.ok(!fs.existsSync(path.join(pc, 'up (2).md')));
  assert.equal(fs.readdirSync(trash).filter((n) => n.endsWith('up (2).md')).length, 1);
  assert.ok(!fs.existsSync(path.join(srv.dataDir, 'office', up2.id)));
  // 아직 열지 않은 파일 지우기: 등록하지 않고 파일만
  const pdf = await byName('scan.pdf');
  assert.equal(pdf.local.state, 'file');
  await A(`/api/office/${pdf.id}`, { method: 'DELETE' });
  assert.ok(!fs.existsSync(path.join(pc, 'scan.pdf')) && !fs.existsSync(path.join(srv.dataDir, 'office', pdf.id)));
  assert.ok(!(await A('/api/office')).docs.some((d) => d.id === pdf.id));
  // GenOffice 가 못 여는 파일은 만들지 않는다(쓴 파일도 지운다)
  const bad = await A.res(`/api/office?folderId=${encodeURIComponent(linked.folderId)}`, { method: 'POST', body: Buffer.from('not a zip'), raw: true, headers: { 'x-file-name': encodeURIComponent('broken.docx'), 'content-type': 'application/octet-stream' } });
  assert.equal(bad.ok, false);
  assert.ok(!fs.existsSync(path.join(pc, 'broken.docx')), '못 연 파일은 남기지 않는다');
});

// 두레이에서 받은 파일은 서버 보관 사본(/api/drive/files)을 거쳐 가져온다 — 그 사본부터 시작하므로 두레이(가짜 포함)를 부르지 않는다
test('두레이 드라이브에서 가져오기: DOCX·MD 는 office 문서로, 문서함 office 문서는 드라이브에 그 종류로 올린다', { skip: SKIP }, async (t) => {
  const srv = await startServer({ config: { office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('admin');
  // 빈 DOCX 를 서버에서 만들어 그 바이트를 '드라이브 파일'로 쓴다
  const made = await A('/api/office/new', { method: 'POST', body: { kind: 'docx', title: 'source' } });
  const docxBytes = Buffer.from(await A(`/api/office/${made.id}/file`));
  for (const [name, bytes] of [['from-drive.docx', docxBytes], ['notes.md', MD]]) {
    const staged = await A('/api/drive/files', { method: 'POST', body: bytes, raw: true, headers: { 'x-file-name': encodeURIComponent(name), 'content-type': 'application/octet-stream' } });
    const doc = await A(`/api/drive/files/${staged.id}/open`, { method: 'POST', body: { location: { space: 'private' } } });
    assert.match(doc.id, /^o[0-9a-f]{12}$/, `${name} = office 문서`);
    assert.equal(doc.name, name);
    assert.equal(doc.space, 'private');
    assert.ok(Buffer.from(await A(`/api/office/${doc.id}/file`)).equals(bytes));
  }
  // HWPX 는 그대로 HWPX 문서
  const stagedHwpx = await A('/api/drive/files', { method: 'POST', body: HWPX, raw: true, headers: { 'x-file-name': encodeURIComponent('report.hwpx'), 'content-type': 'application/octet-stream' } });
  const hwpxDoc = await A(`/api/drive/files/${stagedHwpx.id}/open`, { method: 'POST', body: { location: { space: 'private' } } });
  assert.doesNotMatch(hwpxDoc.id, /^o[0-9a-f]{12}$/);
  // 지원하지 않는 파일은 그대로 거절
  const stagedTxt = await A('/api/drive/files', { method: 'POST', body: Buffer.from('x'), raw: true, headers: { 'x-file-name': encodeURIComponent('memo.txt'), 'content-type': 'text/plain' } });
  assert.equal((await A.res(`/api/drive/files/${stagedTxt.id}/open`, { method: 'POST', body: { location: { space: 'private' } } })).ok, false);
  // 문서함의 office 문서 → 드라이브에 올릴 서버 사본(그 종류의 확장자·바이트)
  const out = await A(`/api/drive/documents/${made.id}/stage`, { method: 'POST' });
  assert.equal(out.name, 'source.docx');
  assert.match(out.mime, /wordprocessingml/);
  assert.ok(Buffer.from(await A(`/api/drive/files/${out.id}`)).equals(docxBytes));
});
