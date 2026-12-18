// GenOffice 앱 화면(Slides·PDF·Sheets)의 서버 쪽 — 하위 프로세스 + HTTP IPC + 허용 목록 + 저장 반영 + 권한(2026-11-30).
// 실제 server/index.js 를 임시 config(office 켬)·임시 data·빈 포트로. 모델·네트워크 호출 없음.
// 실행: runtime\node.exe --test integrations/genoffice/tests/office-apps.test.mjs   (먼저 make-samples.mjs·electron-host/build.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../../tests/helpers/server.mjs';
import { officeAppsAvailable } from '../../../server/office-host.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const apps = officeAppsAvailable();
let SAMPLES = null;
async function samples() {
  if (SAMPLES) return SAMPLES;
  SAMPLES = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-office-samples-'));
  execFileSync(process.execPath, [path.join(HERE, 'make-samples.mjs'), SAMPLES], { stdio: 'pipe' });
  return SAMPLES;
}

async function upload(srv, who, file, name) {
  const r = await fetch(`${srv.base}/api/office?space=private`, { method: 'POST', body: await fs.readFile(file), headers: { Authorization: `Bearer ${srv.tokens[who]}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) } });
  const j = await r.json();
  assert.equal(r.status, 201, JSON.stringify(j));
  return j;
}
const ipc = (srv, who, id, body) => fetch(`${srv.base}/api/office/${id}/app/ipc`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens[who]}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('Slides 앱 세션: 열기·막은 채널은 빈 값·저장하면 판이 오름·알림·남은 세션을 못 씀', { skip: apps.slides ? false : 'Slides 메인 묶음 없음 — 미검증' }, async (t) => {
  const dir = await samples();
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a'); const B = srv.api('b');
  const cfg = await A('/api/office/config');
  assert.equal(cfg.editors.pptx, '/genoffice/slides/');
  assert.equal((await fetch(`${srv.base}/genoffice/slides/`)).status, 200);
  const doc = await upload(srv, 'a', path.join(dir, 'sample.pptx'), '발표.pptx');
  const s = await A(`/api/office/${doc.id}/app/session`, { method: 'POST' });
  assert.equal(s.app, 'slides');
  assert.match(s.sid, /^[0-9a-f]{48}$/);
  const opened = (await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'slides:consume-pending-open', args: [1280] })).json()).result;
  assert.equal(opened.slides.length, 2);
  // 화면용 모델은 글자마다 run 으로 나뉜다 — 이어 붙여 본다
  const runs = [];
  JSON.stringify(opened.slides[0], (k, v) => { if (k === 'text' && typeof v === 'string') runs.push(v); return v; });
  assert.ok(runs.join('').includes('분기 보고'), runs.join('').slice(0, 80));
  // 막은 채널: 처리기를 돌리지 않고 빈 값(서버 임의 경로 열기·최근 파일)
  assert.deepEqual((await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'slides:recent' })).json()).result, []);
  assert.equal((await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'slides:open-path', args: [path.join(os.homedir(), 'x.pptx')] })).json()).result, null);
  // 허용된 편집 기능: 슬라이드 복사·붙여넣기(사용자별 프로세스 메모리 클립보드 — 서버 OS 클립보드 미접근, 다른 사용자와 격리)
  assert.equal((await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'slides:copy-slides', args: [{ slideIndexes: [0] }] })).json()).result, true);
  const pasted = (await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'slides:paste-slide', args: [{ afterIndex: 0, fitWidthPx: 1280 }] })).json()).result;
  assert.ok(pasted && Array.isArray(pasted.order) && pasted.order.length === 3 && Array.isArray(pasted.slides) && pasted.slides.length === 1, `슬라이드 붙여넣기 성공: ${JSON.stringify(pasted).slice(0, 200)}`);
  // 다른 사용자(b)는 자기 전용 하위 프로세스를 쓰므로 a 가 복사한 슬라이드가 섞이지 않는다
  const docB = await upload(srv, 'b', path.join(dir, 'sample.pptx'), '다른발표.pptx');
  const sB = await B(`/api/office/${docB.id}/app/session`, { method: 'POST' });
  await ipc(srv, 'b', docB.id, { sid: sB.sid, ch: 'slides:consume-pending-open', args: [1280] });
  assert.equal((await (await ipc(srv, 'b', docB.id, { sid: sB.sid, ch: 'slides:paste-slide', args: [{ afterIndex: 0, fitWidthPx: 1280 }] })).json()).result, null);
  await fetch(`${srv.base}/api/office-app/close?sid=${sB.sid}`, { method: 'POST' });
  // 셸 채널: 한국어, GenOffice 안 AI 꺼짐
  assert.equal((await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'app:get-language' })).json()).result, 'ko');
  assert.deepEqual((await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'ai:gsk-status' })).json()).result, { loggedIn: false });
  // 저장 → 판 2
  const saved = await A(`/api/office/${doc.id}/app/save`, { method: 'POST', body: { sid: s.sid } });
  assert.equal(saved.ok, true);
  assert.equal((await A(`/api/office/${doc.id}`)).version, 2);
  const ev = await A(`/api/office/${doc.id}/app/events?sid=${s.sid}&since=0`);
  assert.ok(ev.events.some((e) => e.ch === 'hwpx:saved'));
  // 남(b): 같은 세션 ID 로 부르지 못함(404), 그 문서 자체도 없는 것처럼
  assert.equal((await ipc(srv, 'b', doc.id, { sid: s.sid, ch: 'slides:get-slide-size' })).status, 404);
  assert.equal((await B.res(`/api/office/${doc.id}/app/session`, { method: 'POST' })).status, 404);
  // 그림 주소: 세션 없는 열쇠는 404, 전용 주소가 아니면 400
  assert.equal((await fetch(`${srv.base}/api/office-app/media?sid=deadbeef&u=genoffice-slide-media:x`)).status, 404);
  assert.equal((await fetch(`${srv.base}/api/office-app/media?sid=${s.sid}&u=${encodeURIComponent('file:///C:/Windows/win.ini')}`)).status, 400);
  // 닫기
  await fetch(`${srv.base}/api/office-app/close?sid=${s.sid}`, { method: 'POST' });
  assert.equal((await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'slides:get-slide-size' })).status, 404);
});

test('PDF 앱 세션: 허락한 사본만 읽고(바이트 그대로), 다른 경로는 거절, 서명·인증서 채널은 빈 값', { skip: apps.pdf ? false : 'PDF 메인 묶음 없음 — 미검증' }, async (t) => {
  const dir = await samples();
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const doc = await upload(srv, 'a', path.join(dir, 'sample.pdf'), '검토.pdf');
  const s = await A(`/api/office/${doc.id}/app/session`, { method: 'POST' });
  assert.equal(s.app, 'pdf');
  const p = (await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'pdf:consume-pending' })).json()).result;
  assert.match(String(p), /검토\.pdf$/);
  const r = await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'pdf:read-file', args: [p] });
  assert.equal(r.headers.get('x-hwpx-binary'), 'ab');
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString(), '%PDF');
  const other = await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'pdf:read-file', args: [path.join(os.homedir(), 'NTUSER.DAT')] });
  assert.equal(other.status, 500);
  assert.match((await other.json()).message, /not granted/);
  assert.deepEqual((await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'pdf:list-system-certificates' })).json()).result, []);
  assert.equal((await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'pdf:get-username' })).json()).result, srv.users.a.name, '서버 OS 사용자 이름이 아니라 hwpx-cowork 사용자');
  // 허용된 PDF 기능: OCR(Windows 기본 OCR 도우미)·쪽 추출(브라우저 내려받기 이벤트로 전달)
  const ocr = (await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'pdf:ocr-page', args: [''] })).json()).result;
  assert.ok(Array.isArray(ocr), `pdf:ocr-page 가 막히지 않고 배열을 반환해야 한다: ${JSON.stringify(ocr)}`);
  const extracted = (await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'pdf:extract-pages', args: [{ path: p, pages: [0], suggestedName: '추출.pdf' }] })).json()).result;
  assert.equal(extracted?.ok, true, JSON.stringify(extracted));
  const pdfEv = await A(`/api/office/${doc.id}/app/events?sid=${s.sid}&since=0`);
  assert.ok(pdfEv.events.some((e) => e.ch === 'hwpx:download'), `추출한 PDF 가 내려받기 이벤트로 와야 한다: ${JSON.stringify(pdfEv.events.map((e) => e.ch))}`);
});

test('Sheets 앱 세션: 넣어 둔 통합 문서를 열고, 서버의 다른 파일 열기는 막는다', { skip: apps.sheets ? false : 'Sheets 메인 묶음·xlsx-sidecar 없음 — 미검증' }, async (t) => {
  const dir = await samples();
  if (!existsSync(path.join(dir, 'sample.xlsx'))) return t.skip('sample.xlsx 없음');
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const doc = await upload(srv, 'a', path.join(dir, 'sample.xlsx'), '매출.xlsx');
  const s = await A(`/api/office/${doc.id}/app/session`, { method: 'POST' });
  assert.equal(s.app, 'sheets');
  assert.equal((await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'sheets:has-queued-workbook' })).json()).result, true);
  const opened = (await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'workbook:select' })).json()).result;
  assert.ok(opened && opened.sessionId, JSON.stringify(opened).slice(0, 300));
  assert.match(JSON.stringify(opened), /매출/);
  assert.equal((await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'workbook:reopen', args: [path.join(os.homedir(), 'x.xlsx')] })).json()).result, null);
  assert.equal((await (await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'user:display-name' })).json()).result, srv.users.a.name);
});

test('판 충돌: 화면을 연 뒤 다른 곳에서 판이 오르면 그 화면의 저장은 덮어쓰지 않고 409 — 알림·내 고침 받기, PUT 도 X-Base-Version 으로', { skip: apps.slides ? false : 'Slides 메인 묶음 없음 — 미검증' }, async (t) => {
  const dir = await samples();
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const doc = await upload(srv, 'a', path.join(dir, 'sample.pptx'), '발표.pptx');
  const s = await A(`/api/office/${doc.id}/app/session`, { method: 'POST' });
  assert.equal(s.version, 1);
  await ipc(srv, 'a', doc.id, { sid: s.sid, ch: 'slides:consume-pending-open', args: [1280] });   // 화면이 연 것처럼
  // 다른 곳(예: 다른 탭의 Docs·다른 사람)이 판 1 을 기준으로 저장 → 판 2
  const put = (base, body) => fetch(`${srv.base}/api/office/${doc.id}/file`, { method: 'PUT', body, headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/octet-stream', ...(base != null ? { 'X-Base-Version': String(base) } : {}) } });
  const bytes = await fs.readFile(path.join(dir, 'sample.pptx'));
  assert.equal((await put(1, bytes)).status, 200);
  assert.equal((await A(`/api/office/${doc.id}`)).version, 2);
  // 판 1 로 연 화면의 저장 → 409, 판 그대로, 화면에 hwpx:conflict, 저장 안 한 고침 '있음'
  const r = await A.res(`/api/office/${doc.id}/app/save`, { method: 'POST', body: { sid: s.sid } });
  assert.equal(r.status, 409, JSON.stringify(r.data));
  assert.equal(r.data.error, 'CONFLICT');
  assert.equal((await A(`/api/office/${doc.id}`)).version, 2);
  const ev = await A(`/api/office/${doc.id}/app/events?sid=${s.sid}&since=0`);
  const c = ev.events.find((e) => e.ch === 'hwpx:conflict');
  assert.ok(c && c.args[0].version === 2, JSON.stringify(ev.events.map((e) => e.ch)));
  // 같은 세션의 다음 저장도 막힌다(새 판 다시 열기로만 풀림)
  assert.equal((await A.res(`/api/office/${doc.id}/app/save`, { method: 'POST', body: { sid: s.sid } })).status, 409);
  assert.equal((await A(`/api/office/${doc.id}`)).version, 2);
  const d = await A(`/api/office/${doc.id}/app/dirty?sid=${s.sid}`);
  assert.equal(d.dirty, true); assert.equal(d.conflict, true);
  // 내 고침(세션 사본) 받기 — 주인만
  const cp = await fetch(`${srv.base}/api/office/${doc.id}/app/copy?sid=${s.sid}`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } });
  assert.equal(cp.status, 200);
  assert.match(decodeURIComponent(cp.headers.get('content-disposition')), /\(내 고침\)\.pptx/);
  assert.equal(Buffer.from(await cp.arrayBuffer()).subarray(0, 2).toString(), 'PK');
  assert.equal((await srv.api('b').res(`/api/office/${doc.id}/app/copy?sid=${s.sid}`)).status, 404);
  // PUT: 낡은 판 → 409, 지금 판 → 200, 판을 안 보내는 옛 꼴은 그대로 저장
  assert.equal((await put(1, bytes)).status, 409);
  assert.equal((await put(2, bytes)).status, 200);
  assert.equal((await put(null, bytes)).status, 200);
  assert.equal((await A(`/api/office/${doc.id}`)).version, 4);
});
