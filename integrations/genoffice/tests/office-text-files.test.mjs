// 글 파일(.py 같은 임의 확장자)을 Markdown 편집기의 텍스트 모드로 열기(2026-12-05 — 사용자 지시 'apk 에서 py 같은 임의의 확장자도 열 수 있게, md 형식으로 텍스트로').
//  - 켜기: config.office.textFiles:true 또는 환경 변수 HWPX_COWORK_TEXT_FILES=1(Android 앱 관리 프로세스가 준다). 꺼져 있으면 지금 그대로 KIND 거절
//  - 받은 글 파일 = kind md + 원래 확장자(ext). 작업 파일·세션 파일이 원래 확장자라 GenOffice Markdown 편집기가 블록 편집기가 아닌 텍스트 모드로 연다
//  - 저장·내려받기는 원래 이름·바이트 그대로, 글이 아닌 파일(NUL·UTF-8 아님)과 HWPX·HWP 는 거절
// 실제 server/index.js 를 임시 config(office 켬)·임시 data·빈 포트로. 모델·네트워크 호출 없음.
// 실행: node --test integrations/genoffice/tests/office-text-files.test.mjs   (Markdown 세션 부분은 electron-host/build.mjs 뒤)
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { startServer } from '../../../tests/helpers/server.mjs';
import { officeAppsAvailable } from '../../../server/office-host.js';
import { textFileExt, looksLikeText, officeExt } from '../office-store.mjs';

const apps = officeAppsAvailable();
const PY = Buffer.from('# 주석은 제목이 아니다\nimport os\n\ndef f(x):\n    return x * 2  # *강조* 아님\n---\n1. 목록 아님\n', 'utf8');

const post = (srv, who, name, body) => fetch(`${srv.base}/api/office?space=private`, { method: 'POST', body, headers: { Authorization: `Bearer ${srv.tokens[who]}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) } });

test('이름·내용 판정: office·HWPX 는 글 파일이 아니다, 확장자 없으면 .txt, 바이너리 거절', () => {
  assert.equal(textFileExt('run.py'), '.py');
  assert.equal(textFileExt('a/b/Makefile'), '.txt');
  assert.equal(textFileExt('config.YAML'), '.yaml');
  for (const n of ['a.docx', 'a.md', 'a.html', 'a.pdf', 'a.hwpx', 'a.HWP']) assert.equal(textFileExt(n), null, n);
  assert.equal(textFileExt('a.이상한확장자'), null);
  assert.equal(looksLikeText(PY), true);
  assert.equal(looksLikeText(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])), false);
  assert.equal(looksLikeText(Buffer.from([0xff, 0xfe, 0x41])), false);
  assert.equal(officeExt({ kind: 'md', ext: '.py' }), '.py');
  assert.equal(officeExt({ kind: 'md' }), '.md');
  assert.equal(officeExt({ kind: 'docx', ext: '.py' }), '.docx');
});

test('꺼진 서버(기본): textFiles 를 알리지 않고 .py 는 지금처럼 거절', async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const cfg = await srv.api('a')('/api/office/config');
  assert.equal(cfg.textFiles, undefined);
  const r = await post(srv, 'a', 'run.py', PY);
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'KIND');
});

test('켠 서버(config.office.textFiles): .py → Markdown 문서 + 원래 확장자, 받기 = 같은 이름·바이트, 바이너리·HWPX 거절', async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true, textFiles: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  assert.equal((await A('/api/office/config')).textFiles, true);
  const r = await post(srv, 'a', 'run.py', PY);
  const doc = await r.json();
  assert.equal(r.status, 201, JSON.stringify(doc));
  assert.equal(doc.kind, 'md');
  assert.equal(doc.ext, '.py');
  assert.equal(doc.title, 'run');
  assert.ok(existsSync(path.join(srv.dataDir, 'office', doc.id, 'work.py')), '작업 파일은 원래 확장자');
  const file = await fetch(`${srv.base}/api/office/${doc.id}/file`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } });
  assert.equal(file.status, 200);
  assert.match(decodeURIComponent(file.headers.get('content-disposition')), /run\.py$/);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), PY);
  // 글이 아닌 파일(NUL 바이트): 2026-12-11 부터 들어오는 파일 검사(server/upload-guard.js — 확장자와 내용 꼴)가 저장소보다 먼저 415 BAD_FILE_TYPE 으로 막는다
  const bin = await post(srv, 'a', 'photo.raw', Buffer.from([1, 2, 0, 3]));
  assert.equal(bin.status, 415);
  assert.equal((await bin.json()).error, 'BAD_FILE_TYPE');
  const listed = (await A('/api/office')).docs.find((d) => d.id === doc.id);
  assert.equal(listed?.ext, '.py');
});

test('Android 앱 환경 변수(HWPX_COWORK_TEXT_FILES=1)로도 켜지고, config false 면 꺼진다', async (t) => {
  const on = await startServer({ env: { HWPX_COWORK_TEXT_FILES: '1' }, config: { mcp: {}, office: { enabled: true } } });
  t.after(() => on.stop());
  assert.equal((await on.api('a')('/api/office/config')).textFiles, true);
  assert.equal((await post(on, 'a', 'notes.log', Buffer.from('줄 하나\n'))).status, 201);
  const off = await startServer({ env: { HWPX_COWORK_TEXT_FILES: '1' }, config: { mcp: {}, office: { enabled: true, textFiles: false } } });
  t.after(() => off.stop());
  assert.equal((await off.api('a')('/api/office/config')).textFiles, undefined);
});

test('편집기 세션: Markdown 앱이 원래 확장자 파일(.py)을 열고 글을 그대로 읽고 저장한다', { skip: apps.markdown ? false : 'Markdown 메인 묶음 없음 — 미검증' }, async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true, textFiles: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const doc = await (await post(srv, 'a', 'run.py', PY)).json();
  const h = { Authorization: `Bearer ${srv.tokens.a}` };
  const ipc = async (sid, ch, args = []) => {
    const r = await fetch(`${srv.base}/api/office/${doc.id}/app/ipc`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ sid, ch, args }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.message);
    return j.result;
  };
  const s = await A(`/api/office/${doc.id}/app/session`, { method: 'POST' });
  assert.equal(s.app, 'markdown');
  const p = await ipc(s.sid, 'markdown:consume-pending');
  assert.match(p, /run\.py$/, '세션 파일이 .py — 편집기가 텍스트 모드로 연다(GenOffice textModeForPath)');
  assert.equal(await ipc(s.sid, 'markdown:read-file', [p]), PY.toString('utf8'));
  const text = PY.toString('utf8') + 'print(f(2))\n';
  const saved = await ipc(s.sid, 'markdown:save', [{ text, mode: 'save' }]);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal((await A(`/api/office/${doc.id}`)).version, 2);
  assert.equal(await (await fetch(`${srv.base}/api/office/${doc.id}/file`, { headers: h })).text(), text);
});
