// PC 에서 연 파일 하나를 원본에 저장(2026-12-22 — 더블클릭·연결 프로그램·브라우저 확장·앱의 [파일 열기]): POST /api/local/open → server/local-folders.js openFile
//   node --test tests/local_open_file.test.mjs
// 임시 서버·임시 PC 폴더만 쓴다. 지운 파일은 HWPX_COWORK_LOCAL_TRASH 폴더로(휴지통을 건드리지 않는다).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { startServer, fixture } from './helpers/server.mjs';
import { genofficeAvailable } from '../integrations/genoffice/runtime.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = fs.readFileSync(fixture('hangul_trk_brk_base.hwpx'));
const OTHER = fs.readFileSync(fixture('tool_memo_tracked.hwpx'));
const HWP = fs.readFileSync(fixture('hwp_import_min.hwp'));

async function until(fn, what, ms = 8000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(60); }
  throw new Error(`기다리다 시간 초과: ${what} (${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

async function setup(t, { office = false, writeDelayMs = 40 } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-open-'));
  const pc = path.join(tmp, '내려받기'); const trash = path.join(tmp, 'trash');
  fs.mkdirSync(pc);
  const srv = await startServer({ config: { local: { enabled: true, writeDelayMs }, ...(office ? { office: { enabled: true } } : {}) }, env: { HWPX_COWORK_LOCAL_TRASH: trash } });
  t.after(async () => { await srv.stop(); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 남겨도 됨 */ } });
  const A = srv.api('admin');
  const put = (name, bytes) => { const f = path.join(pc, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, bytes); return f; };
  const openRes = (p, extra = {}) => A.res('/api/local/open', { method: 'POST', body: { path: p }, ...extra });
  const open = async (p) => { const r = await openRes(p); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.doc; };
  const memo = (id, text) => A(`/api/docs/${id}/memos`, { method: 'POST', body: { ref: 's0/p0', text } });
  const relist = async () => { await A('/api/local/rescan', { method: 'POST' }); return A('/api/library'); };
  const info = (id) => A(`/api/docs/${id}`);
  return { srv, A, pc, trash, put, open, openRes, memo, relist, info };
}

test('HWPX: 열기만 하면 그대로, 고치면 그 파일에 저장, 다시 열면 같은 문서, 밖에서 고치면 다시 읽는다', async (t) => {
  const { A, pc, trash, put, open, memo, relist, info } = await setup(t);
  const file = put('공고문.hwpx', BASE);
  const [one, two] = await Promise.all([open(file), open(file)]);
  assert.equal(one.id, two.id, '잇달아 열어도 문서 하나');
  assert.equal(one.title, '공고문');
  const first = await info(one.id);
  assert.equal(first.space, 'private'); assert.equal(first.folderId ?? null, null, '개인 문서함 맨 위');
  assert.deepEqual([first.local.state, first.local.single, first.local.path], ['ok', true, file]);
  assert.ok(fs.readFileSync(file).equals(BASE), '열기만 해서는 원본을 건드리지 않는다');

  await memo(one.id, '원본에 저장되는 메모');
  const saved = await until(() => { const b = fs.readFileSync(file); return b.equals(BASE) ? null : b; }, '원본에 저장');
  assert.equal((await HwpxDoc.load(saved)).memos().length, 1);
  assert.deepEqual(fs.readdirSync(pc), ['공고문.hwpx'], '사본·임시 파일을 만들지 않는다');
  assert.ok((await A(`/api/docs/${one.id}/file?kind=version&n=1`)).equals(BASE), '고치기 전 원본은 버전 이력에 남는다');
  await until(async () => (await info(one.id)).local.state === 'ok', '저장 표시');

  if (process.platform === 'win32') assert.equal((await open(file.toUpperCase().replace('.HWPX', '.hwpx'))).id, one.id, '대소문자만 다른 경로도 같은 문서');
  const lib = await relist();
  assert.deepEqual(lib.docs.map((d) => d.id), [one.id]);
  assert.deepEqual(lib.local.links, [], '폴더 연결 목록에는 나오지 않는다');
  assert.equal(lib.folders.length, 0, '문서함 폴더를 만들지 않는다');

  fs.writeFileSync(file, OTHER);
  assert.equal((await open(file)).id, one.id);
  assert.ok((await A(`/api/docs/${one.id}/file?kind=tracked`)).equals(OTHER), '밖에서 고친 파일을 열면 지금 파일 내용');

  // 문서함에서 지우기 = 목록에서만. 원본은 제자리, 다시 열면 새로 등록
  await A(`/api/docs/${one.id}`, { method: 'DELETE' });
  assert.ok(fs.readFileSync(file).equals(OTHER)); assert.ok(!fs.existsSync(trash));
  assert.equal((await relist()).docs.length, 0);
  assert.equal((await info((await open(file)).id)).version, 1);
});

test('HWP: 원본은 그대로 두고, 처음 고칠 때 옆에 HWPX 로 저장한다(있는 파일은 덮어쓰지 않는다)', async (t) => {
  const { pc, put, open, memo, relist, info, A } = await setup(t);
  const hwp = put('안내.hwp', HWP);
  const doc = await open(hwp);
  assert.equal(doc.converted, true); assert.equal(doc.fileName, '안내.hwpx');
  assert.equal((await info(doc.id)).local.state, 'unwritten');
  assert.deepEqual(fs.readdirSync(pc), ['안내.hwp'], '보기만 하면 파일을 만들지 않는다');
  assert.equal((await open(hwp)).id, doc.id, '다시 열어도 같은 문서');
  assert.deepEqual((await relist()).docs.map((d) => d.id), [doc.id], '아직 쓰지 않은 문서도 목록에 보인다');

  const mine = put('안내.hwpx', BASE);   // 그사이 같은 이름의 다른 파일이 생김
  await memo(doc.id, 'HWP 에서 바꾼 문서');
  const made = path.join(pc, '안내 (2).hwpx');
  await until(() => fs.existsSync(made), '옆에 새 HWPX');
  assert.ok(fs.readFileSync(mine).equals(BASE), '있던 파일은 그대로');
  assert.ok(fs.readFileSync(hwp).equals(HWP), '원본 HWP 는 그대로');
  const now = await until(async () => { const d = await info(doc.id); return d.local.state === 'ok' ? d : null; }, '저장 표시');
  assert.equal(now.local.path, made); assert.equal(now.fileName, '안내 (2).hwpx');
  assert.equal((await open(hwp)).id, doc.id, '고친 뒤 원본 HWP 를 다시 열면 고치던 문서');
  assert.equal((await open(made)).id, doc.id);
  await memo(doc.id, '둘째 메모');
  await until(async () => (await HwpxDoc.load(fs.readFileSync(made))).memos().length === 2, '그다음부터는 그 HWPX 에 저장');
  assert.deepEqual(fs.readdirSync(pc).sort(), ['안내 (2).hwpx', '안내.hwp', '안내.hwpx']);
  // 이름만 .hwpx 인 HWP 도 원본을 덮어쓰지 않는다
  const fake = put('이름만.hwpx', HWP);
  const f = await open(fake);
  assert.equal(f.converted, true);
  await memo(f.id, '메모');
  await until(() => fs.existsSync(path.join(pc, '이름만 (2).hwpx')), '옆에 저장');
  assert.ok(fs.readFileSync(fake).equals(HWP));
  assert.ok(A);
});

test('연결한 폴더와 함께: 폴더 안 파일은 그 폴더의 문서, 나중에 폴더를 연결·끊어도 문서가 둘이 되지 않는다', async (t) => {
  const { A, pc, put, open, memo, relist, info } = await setup(t);
  const file = put(path.join('사업', '계획.hwpx'), BASE);
  const doc = await open(file);
  await memo(doc.id, '메모');
  await until(async () => (await info(doc.id)).local.state === 'ok' && !fs.readFileSync(file).equals(BASE), '저장');
  const { link } = await A('/api/local/links', { method: 'POST', body: { path: pc } });
  let lib = await relist();
  assert.deepEqual(lib.docs.map((d) => d.id), [doc.id], '같은 파일에 문서 하나');
  assert.equal(lib.docs[0].folderId, lib.folders.find((f) => f.name === '사업').id, '연결한 폴더 안으로');
  assert.equal((await open(file)).id, doc.id);
  // 폴더 안의 아직 열지 않은 파일
  const second = put('둘째.hwpx', OTHER);
  const d2 = await open(second);
  lib = await relist();
  assert.equal(lib.docs.length, 2); assert.equal(lib.docs.find((d) => d.id === d2.id).local.single, undefined);
  // 연결을 끊은 뒤 더블클릭 → 같은 문서가 이어진다
  await A(`/api/local/links/${link.id}`, { method: 'DELETE' });
  assert.equal((await relist()).docs.length, 0);
  assert.equal((await open(file)).id, doc.id);
  assert.equal((await info(doc.id)).local.single, true);
  assert.deepEqual((await relist()).docs.map((d) => d.id), [doc.id]);
});

test('문서함 폴더로 옮기기는 PC 파일을 옮기지 않고, 이름 바꾸기는 PC 파일 이름도 바꾼다', async (t) => {
  const { A, pc, put, open, memo, relist, info } = await setup(t);
  const file = put('초안.hwpx', BASE);
  const doc = await open(file);
  const folder = await A('/api/folders', { method: 'POST', body: { name: '검토', space: 'private' } });
  const fid = folder.id || folder.folder.id;
  await A(`/api/docs/${doc.id}/location`, { method: 'PATCH', body: { space: 'private', folderId: fid } });
  await relist();
  assert.equal((await info(doc.id)).folderId, fid);
  assert.ok(fs.existsSync(file));
  assert.equal((await A.res(`/api/docs/${doc.id}/location`, { method: 'PATCH', body: { space: 'public' } })).data.error, 'LOCAL_ONLY', '공용 문서함으로는 옮기지 않는다');
  await A(`/api/docs/${doc.id}`, { method: 'PATCH', body: { title: '최종' } });
  assert.deepEqual(fs.readdirSync(pc), ['최종.hwpx']);
  await memo(doc.id, '메모');
  await until(() => !fs.readFileSync(path.join(pc, '최종.hwpx')).equals(BASE), '바뀐 이름의 파일에 저장');
  assert.deepEqual(fs.readdirSync(pc), ['최종.hwpx']);
  assert.equal((await info(doc.id)).folderId, fid, '저장해도 문서함 자리는 그대로');
});

test('거절: 관리자·이 PC 의 요청만, 읽기 전용·앱 폴더·없는 파일·다른 종류', async (t) => {
  const { srv, pc, put, openRes } = await setup(t);
  const file = put('a.hwpx', BASE);
  assert.equal((await srv.api('a').res('/api/local/open', { method: 'POST', body: { path: file } })).status, 403);
  assert.equal((await openRes(file, { headers: { 'X-Forwarded-For': '203.0.113.5' } })).status, 403);
  assert.equal((await openRes('a.hwpx')).data.error, 'BAD_PATH');
  assert.equal((await openRes(path.join(pc, '없음.hwpx'))).status, 404);
  assert.equal((await openRes(put('b.txt', 'x'))).data.error, 'KIND');
  assert.equal((await openRes(put('c.hwpx', 'HWPX 아님'))).data.error, 'BAD_FILE_TYPE', '올리기와 같은 내용 검사');
  assert.equal((await openRes(path.join(srv.dataDir, '..', 'config.json'))).data.error, 'KIND');
  const own = path.join(srv.dataDir, 'x.hwpx'); fs.writeFileSync(own, BASE);
  assert.equal((await openRes(own)).data.error, 'LOCAL_OWN');
  const ro = put('읽기 전용.hwpx', BASE); fs.chmodSync(ro, 0o444);
  try { if (process.getuid?.() !== 0) assert.equal((await openRes(ro)).data.error, 'LOCAL_READONLY'); } finally { fs.chmodSync(ro, 0o666); }
});

test('고친 뒤 원본에 쓰기 전에 서버가 꺼져도, 다시 켜면 원본에 마저 쓴다', async (t) => {
  const { srv, A, put, open, memo, info, pc } = await setup(t, { writeDelayMs: 600000 });
  const file = put('보고서.hwpx', BASE); const hwp = put('안내.hwp', HWP);
  const a = await open(file); const b = await open(hwp);
  await memo(a.id, '끄기 전'); await memo(b.id, '끄기 전');
  assert.ok(fs.readFileSync(file).equals(BASE));
  await srv.restart();
  assert.deepEqual((await A('/api/library')).docs.map((d) => d.id).sort(), [a.id, b.id].sort());
  await until(() => !fs.readFileSync(file).equals(BASE), '다시 켠 뒤 원본에 쓰기');
  await A(`/api/docs/${a.id}`);
  await until(async () => { await A('/api/local/rescan', { method: 'POST' }); return fs.existsSync(path.join(pc, '안내.hwpx')); }, 'HWP 에서 바꾼 문서도 마저 쓴다');
  assert.equal((await info(b.id)).local.state, 'ok');
});

test('office 문서도 원본과 잇는다', { skip: !genofficeAvailable() && 'GenOffice 번들이 없다' }, async (t) => {
  const { A, pc, put, open, relist } = await setup(t, { office: true });
  const file = put('메모.md', '# 제목\n\n본문\n');
  const doc = await open(file);
  assert.equal(doc.kind, 'md');
  assert.equal((await open(file)).id, doc.id);
  const view = (await A('/api/office')).docs.find((d) => d.id === doc.id);
  assert.equal(view.local.single, true);
  fs.writeFileSync(file, '# 제목\n\n밖에서 고침\n');
  assert.equal((await open(file)).id, doc.id);
  assert.match(Buffer.from(await A(`/api/office/${doc.id}/file`)).toString('utf8'), /밖에서 고침/);
  await A(`/api/office/${doc.id}`, { method: 'PATCH', body: { title: '새 메모' } });
  assert.deepEqual(fs.readdirSync(pc), ['새 메모.md']);
  await relist();
  await A(`/api/office/${doc.id}`, { method: 'DELETE' });
  assert.deepEqual(fs.readdirSync(pc), ['새 메모.md'], '문서함에서 지워도 원본은 남는다');
});
