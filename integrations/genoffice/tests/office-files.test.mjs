// Markdown·HTML 앱 탭과 편집기 '파일' 기능의 서버 쪽(2026-11-30 오후 — 사용자 지시 'Markdown·HTML 앱도 탭으로, 파일 열기 등이 적절히 연결되게').
//  - md·html 문서: 올리기·종류·AI 요청 거절(GenOffice MCP 에 고치는 도구 없음)·받기 머리글(sandbox·nosniff)
//  - 앱 세션: 열기·저장(판 오름)·붙여 넣은 그림(assets/)을 저장소에 보관하고 새 세션에 되살림
//  - 열기 대화상자 → 브라우저 파일 고르기(hwpx:pick → /pick → /pick-done) · 저장 대화상자 → 세션 폴더 → 내려받기(hwpx:download)
//  - 인쇄 문서(/api/office-app/print): 스크립트 막힘 sandbox 머리글, HTML 앱은 그림 기준 <base>
// 실제 server/index.js 를 임시 config(office 켬)·임시 data·빈 포트로. 모델·네트워크 호출 없음.
// 실행: runtime\node.exe --test integrations/genoffice/tests/office-files.test.mjs   (먼저 electron-host/build.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../../tests/helpers/server.mjs';
import { officeAppsAvailable } from '../../../server/office-host.js';

const apps = officeAppsAvailable();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function upload(srv, who, name, body) {
  const r = await fetch(`${srv.base}/api/office?space=private`, { method: 'POST', body, headers: { Authorization: `Bearer ${srv.tokens[who]}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) } });
  const j = await r.json();
  assert.equal(r.status, 201, JSON.stringify(j));
  return j;
}
function client(srv, who, id) {
  const h = { Authorization: `Bearer ${srv.tokens[who]}` };
  const ipc = async (sid, ch, args = [], send = false) => {
    const r = await fetch(`${srv.base}/api/office/${id}/app/ipc`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ sid, ch, args, ...(send ? { send: true } : {}) }) });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.message), { status: r.status });
    return j.result;
  };
  const events = async (sid, since = 0) => (await (await fetch(`${srv.base}/api/office/${id}/app/events?sid=${sid}&since=${since}`, { headers: h })).json());
  // 세션마다 읽은 자리까지 기억한다(앞서 받은 알림을 다시 집지 않게)
  const seen = new Map();
  const waitEvent = async (sid, ch, ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const j = await events(sid, seen.get(sid) || 0);
      for (const e of j.events || []) {
        seen.set(sid, Math.max(seen.get(sid) || 0, e.seq));
        if (e.ch === ch) return e.args?.[0];
      }
    }
    throw new Error(`알림이 오지 않았습니다: ${ch}`);
  };
  return { h, ipc, events, waitEvent };
}

test('Markdown 문서: 종류·AI 요청 거절·받기 머리글·세션 저장·그림 보관과 되살림·열기 대화상자 = 브라우저 파일 고르기', { skip: apps.markdown ? false : 'Markdown 메인 묶음 없음 — 미검증' }, async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const cfg = await A('/api/office/config');
  assert.ok(cfg.exts.includes('.md') && cfg.exts.includes('.html'), JSON.stringify(cfg.exts));
  assert.equal(cfg.editors.md, '/genoffice/markdown/');
  assert.equal(cfg.editors.html, '/genoffice/html/');
  assert.equal(cfg.files, true);
  const doc = await upload(srv, 'a', '회의.md', Buffer.from('# 회의\n\n첫 줄\n'));
  assert.equal(doc.kind, 'md');
  const view = await A(`/api/office/${doc.id}`);
  assert.equal(view.ai, false);
  assert.equal(view.editable, false);
  // AI 요청은 받지 않는다(GenOffice MCP 에 Markdown 을 고치는 도구가 없음 — 새 op 를 만들지 않는다)
  const req = await fetch(`${srv.base}/api/office/${doc.id}/requests`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '요약해 줘', mode: 'ask' }) });
  assert.equal(req.status, 400);
  assert.equal((await req.json()).error, 'NO_AI');
  // 받기는 attachment + 격리 머리글
  const file = await fetch(`${srv.base}/api/office/${doc.id}/file`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } });
  assert.match(file.headers.get('content-type'), /^text\/markdown/);
  assert.equal(file.headers.get('content-security-policy'), 'sandbox');
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');

  const C = client(srv, 'a', doc.id);
  const s = await A(`/api/office/${doc.id}/app/session`, { method: 'POST' });
  assert.equal(s.app, 'markdown');
  const p = await C.ipc(s.sid, 'markdown:consume-pending');
  assert.match(p, /회의\.md$/);
  assert.equal(await C.ipc(s.sid, 'markdown:read-file', [p]), '# 회의\n\n첫 줄\n');
  // 막은 채널(공용 '보관함' 폴더 훑기)은 빈 값
  assert.deepEqual(await C.ipc(s.sid, 'markdown:list-wiki-notes'), []);
  assert.equal(await C.ipc(s.sid, 'app:get-language'), 'ko');
  // 그림 붙여 넣기(바이트) → 문서 옆 assets/
  const rel = await C.ipc(s.sid, 'markdown:save-image', [{ base64: PNG.toString('base64'), ext: 'png' }]);
  assert.match(rel, /^assets\/.+\.png$/);
  // 그림 넣기(열기 대화상자) → 화면에 파일 고르기 알림 → 올리기 → 끝 → 처리기가 그 파일을 assets/ 로
  const picking = C.ipc(s.sid, 'markdown:pick-image');
  const ask = await C.waitEvent(s.sid, 'hwpx:pick');
  assert.match(ask.accept, /\.png/);
  const up = await fetch(`${srv.base}/api/office/${doc.id}/app/pick?sid=${s.sid}&token=${ask.token}`, { method: 'POST', headers: { ...C.h, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('사진.png') }, body: PNG });
  assert.equal(up.status, 200);
  await fetch(`${srv.base}/api/office/${doc.id}/app/pick-done`, { method: 'POST', headers: { ...C.h, 'Content-Type': 'application/json' }, body: JSON.stringify({ sid: s.sid, token: ask.token }) });
  const rel2 = await picking;
  assert.equal(rel2, 'assets/사진.png');
  // 다른 사람은 이 세션의 고르기에 끼어들 수 없다
  const B = client(srv, 'b', doc.id);
  const bad = await fetch(`${srv.base}/api/office/${doc.id}/app/pick?sid=${s.sid}&token=${ask.token}`, { method: 'POST', headers: { ...B.h, 'Content-Type': 'application/octet-stream' }, body: PNG });
  assert.ok(bad.status === 404 || bad.status === 403, String(bad.status));
  // 저장(편집기 저장 채널) → 판 2, 그림 폴더도 저장소에
  const text = `# 회의\n\n첫 줄\n\n![](${rel})\n\n![](${rel2})\n`;
  const saved = await C.ipc(s.sid, 'markdown:save', [{ text, mode: 'save', imageSources: [rel, rel2] }]);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal((await A(`/api/office/${doc.id}`)).version, 2);
  assert.equal(await (await fetch(`${srv.base}/api/office/${doc.id}/file`, { headers: C.h })).text(), text);
  const assetsDir = path.join(srv.dataDir, 'office', doc.id, 'assets');
  assert.ok(existsSync(path.join(assetsDir, '사진.png')), '저장소 assets/ 에 그림');
  // 새 세션: 그림이 되살아나 md-asset: 주소로 읽힌다
  const s2 = await A(`/api/office/${doc.id}/app/session`, { method: 'POST' });
  const p2 = await C.ipc(s2.sid, 'markdown:consume-pending');
  const url = `md-asset:///${path.join(path.dirname(p2), 'assets', '사진.png').replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/%3A/gi, ':')}`;
  assert.match(s2.mediaKey, /^[0-9a-f]{48}$/);
  assert.notEqual(s2.mediaKey, s2.sid, '그림 열쇠는 세션 ID 와 따로');
  const img = await fetch(`${srv.base}/api/office-app/media?k=${s2.mediaKey}&u=${encodeURIComponent(url)}`);
  assert.equal(img.status, 200, url);
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);
  assert.equal(img.headers.get('content-security-policy'), 'sandbox');
  // '다른 이름으로 저장'(mode saveAs)은 서버 대화상자를 열지 않는다(화면 다리가 save 로 바꿔 보낸다) — 그대로 오면 '취소'
  const sa = await C.ipc(s2.sid, 'markdown:save', [{ text, mode: 'saveAs' }]);
  assert.equal(sa.canceled, true);
  assert.equal((await A(`/api/office/${doc.id}`)).version, 2, '취소된 저장은 판을 올리지 않는다');
  // 인쇄 문서: 스크립트를 돌리지 않는 격리
  const pr = await (await fetch(`${srv.base}/api/office/${doc.id}/app/print?sid=${s2.sid}&title=${encodeURIComponent('회의')}`, { method: 'POST', headers: { ...C.h, 'Content-Type': 'text/html' }, body: '<html><head></head><body><h1>회의</h1><script>parent.x=1</script></body></html>' })).json();
  const pd = await fetch(`${srv.base}/api/office-app/print?sid=${s2.sid}&token=${pr.token}`);
  assert.equal(pd.headers.get('content-security-policy'), 'sandbox allow-same-origin allow-modals');
  const pdText = await pd.text();
  assert.match(pdText, /<title>회의<\/title>/);
  assert.doesNotMatch(pdText, /<base /, 'Markdown 인쇄에는 그림 기준을 넣지 않는다');
  assert.equal((await fetch(`${srv.base}/api/office-app/print?sid=${s2.sid}&token=${pr.token}`)).status, 404, '인쇄 토큰은 한 번만');
  assert.equal((await fetch(`${srv.base}/api/office-app/print?sid=${s2.sid}&token=nope`)).status, 404);
  // 그림 열쇠로는 세션을 닫거나 IPC 를 쓸 수 없다(세션 ID 가 아님)
  await fetch(`${srv.base}/api/office-app/close?sid=${s2.mediaKey}`, { method: 'POST' });
  assert.equal(await C.ipc(s2.sid, 'app:get-language'), 'ko', '그림 열쇠로 닫기를 불러도 세션은 그대로');
});

test('HTML 문서: 미리보기는 출처 없는 격리·그림 기준 경로 · 한 파일 HTML 내보내기 = 서버가 쓴 파일 내려받기 · 인쇄 기준 <base>', { skip: apps.html ? false : 'HTML 메인 묶음 없음 — 미검증' }, async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const html = '<!doctype html><html><head><title>소개</title></head><body><h1>소개</h1><img src="assets/a.png"><script>document.title="x"</script></body></html>';
  const doc = await upload(srv, 'a', '소개.htm', Buffer.from(html));
  assert.equal(doc.kind, 'html');
  const C = client(srv, 'a', doc.id);
  const s = await A(`/api/office/${doc.id}/app/session`, { method: 'POST' });
  assert.equal(s.app, 'html');
  const p = await C.ipc(s.sid, 'html:consume-pending');
  assert.equal(await C.ipc(s.sid, 'html:read-file', [p]), html);
  // 미리보기: 화면이 버퍼를 보내면(send) html-preview: 주소로 그 문서 — 격리 머리글, <base> 는 서버 경로
  await C.ipc(s.sid, 'html:preview-update', [html], true);
  const info = await C.ipc(s.sid, 'html:preview-info');
  assert.match(info.url, /^html-preview:\/\/view-\d+\/$/);
  const prev = await fetch(`${srv.base}/api/office-app/media?k=${s.mediaKey}&u=${encodeURIComponent(info.url)}`);
  assert.equal(prev.status, 200);
  assert.equal(prev.headers.get('content-security-policy'), 'sandbox allow-scripts allow-forms allow-popups allow-modals');
  const body = await prev.text();
  const base = /<base href="([^"]+)">/.exec(body)?.[1];
  assert.equal(base, `/api/office-app/a/${s.mediaKey}/`, '<base> 는 그림 열쇠 주소(서버 경로·세션 ID 를 싣지 않음)');
  assert.ok(!body.includes(s.sid), '미리보기 문서에 세션 ID 가 없다');
  assert.ok(!/html-asset:/.test(body), '미리보기 문서에 서버 경로(html-asset:)가 남지 않는다');
  // 그림 붙여 넣기 → 같은 기준 경로로 읽힌다
  const rel = await C.ipc(s.sid, 'html:save-image', [{ base64: PNG.toString('base64'), ext: 'png' }]);
  const asset = await fetch(`${srv.base}${base}${rel.split('/').map(encodeURIComponent).join('/')}`);
  assert.equal(asset.status, 200, `${base}${rel}`);
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), PNG);
  // 한 파일 HTML 내보내기: 서버 처리기가 저장 대화상자로 고른 자리(세션 폴더 out/)에 쓰고 → 화면에 내려받기 알림
  const ex = await C.ipc(s.sid, 'html:export-html', [{ html: html.replace('assets/a.png', rel), suggestedName: '소개' }]);
  assert.equal(ex.ok, true, JSON.stringify(ex));
  const dl = await C.waitEvent(s.sid, 'hwpx:download');
  assert.match(dl.name, /\.html$/);
  const got = await fetch(`${srv.base}/api/office/${doc.id}/app/download?sid=${s.sid}&token=${dl.token}`, { headers: C.h });
  assert.equal(got.status, 200);
  assert.match(got.headers.get('content-disposition'), /^attachment/);
  const out = await got.text();
  assert.match(out, /data:image\/png;base64,/, '한 파일 HTML 은 그림을 글 안에 넣는다');
  // 다른 사람은 남의 세션 내려받기를 못 받는다
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}/app/download?sid=${s.sid}&token=${dl.token}`, { headers: { Authorization: `Bearer ${srv.tokens.b}` } })).status, 404);
  // Chromium 이 있어야 하는 변환(Word·PDF·인쇄)은 서버에서 막는다(화면 다리가 브라우저 인쇄로 먼저 받는다)
  assert.equal(await C.ipc(s.sid, 'html:export-pdf', [{ html, suggestedName: 'x' }]), null);
  // 인쇄 문서: HTML 앱은 문서 폴더 기준 <base>, 스크립트 막힘
  const pr = await (await fetch(`${srv.base}/api/office/${doc.id}/app/print?sid=${s.sid}&asset=1`, { method: 'POST', headers: { ...C.h, 'Content-Type': 'text/html' }, body: html })).json();
  const pd = await fetch(`${srv.base}/api/office-app/print?sid=${s.sid}&token=${pr.token}`);
  assert.equal(pd.headers.get('content-security-policy'), 'sandbox allow-same-origin allow-modals');
  const pdBody = await pd.text();
  assert.match(pdBody, new RegExp(`<base href="/api/office-app/a/${s.mediaKey}/">`));
  assert.ok(!pdBody.includes(s.sid), '인쇄 문서에 세션 ID 가 없다');
  // 저장 → 판 2
  const saved = await C.ipc(s.sid, 'html:save', [{ text: html.replace('소개</h1>', '소개 고침</h1>'), mode: 'save' }]);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal((await A(`/api/office/${doc.id}`)).version, 2);
});

test('앱 세션의 열기 대화상자: 허락된 채널만 브라우저 파일 고르기, 그 밖은 취소 · 고르기를 취소하면 처리기도 취소', { skip: apps.slides ? false : 'Slides 메인 묶음 없음 — 미검증' }, async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-office-files-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'make-samples.mjs'), dir], { stdio: 'pipe' });
  const doc = await upload(srv, 'a', '발표.pptx', await fs.readFile(path.join(dir, 'sample.pptx')));
  const C = client(srv, 'a', doc.id);
  const s = await A(`/api/office/${doc.id}/app/session`, { method: 'POST' });
  await C.ipc(s.sid, 'slides:consume-pending-open', [1280]);
  // 그림 넣기 → 고르기 알림 → 취소 → 처리기도 null
  const pending = C.ipc(s.sid, 'slides:insert-image', [0, 1280]);
  const ask = await C.waitEvent(s.sid, 'hwpx:pick');
  assert.match(ask.accept, /\.png/);
  await fetch(`${srv.base}/api/office/${doc.id}/app/pick-done`, { method: 'POST', headers: { ...C.h, 'Content-Type': 'application/json' }, body: JSON.stringify({ sid: s.sid, token: ask.token, cancel: true }) });
  assert.equal(await pending, null);
  // 다시: 그림을 고르면 슬라이드에 들어간다
  const again = C.ipc(s.sid, 'slides:insert-image', [0, 1280]);
  const ask2 = await C.waitEvent(s.sid, 'hwpx:pick');
  await fetch(`${srv.base}/api/office/${doc.id}/app/pick?sid=${s.sid}&token=${ask2.token}`, { method: 'POST', headers: { ...C.h, 'Content-Type': 'application/octet-stream', 'x-file-name': 'a.png' }, body: PNG });
  await fetch(`${srv.base}/api/office/${doc.id}/app/pick-done`, { method: 'POST', headers: { ...C.h, 'Content-Type': 'application/json' }, body: JSON.stringify({ sid: s.sid, token: ask2.token }) });
  const r = await again;
  assert.ok(r && r.sourceId, JSON.stringify(r).slice(0, 200));
  assert.equal((await A(`/api/office/${doc.id}/app/dirty?sid=${s.sid}`)).dirty, true);
  // 허락 목록 밖(서버 경로를 받는 열기·다른 이름으로 저장)은 그대로 막힘
  assert.equal(await C.ipc(s.sid, 'slides:open'), null);
  assert.equal((await C.ipc(s.sid, 'slides:save-as', ['x.pptx'])).ok, false);
});

test('문서함 관리: office 문서도 HWPX 와 같은 규칙으로 이름 바꾸기·옮기기·권한·삭제, office 문서가 든 폴더는 지우지 않는다', async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const hA = { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json' };
  const hB = { Authorization: `Bearer ${srv.tokens.b}`, 'Content-Type': 'application/json' };
  assert.equal((await A('/api/office/config')).library, true);
  const doc = await upload(srv, 'a', '메모.md', Buffer.from('# 메모\n'));
  assert.ok(doc.perms.includes('manage') && doc.perms.includes('delete'), doc.perms.join(','));
  assert.deepEqual(doc.access, { custom: false });
  // 이름 바꾸기(확장자·경로 글자는 빼거나 바꾼다) → 받는 파일 이름도
  const r1 = await (await fetch(`${srv.base}/api/office/${doc.id}`, { method: 'PATCH', headers: hA, body: JSON.stringify({ title: ' 회의/메모.md ' }) })).json();
  assert.equal(r1.title, '회의_메모');
  const f = await fetch(`${srv.base}/api/office/${doc.id}/file`, { headers: hA });
  assert.match(decodeURIComponent(f.headers.get('content-disposition')), /회의_메모\.md$/);
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}`, { method: 'PATCH', headers: hA, body: JSON.stringify({ title: '  ' }) })).status, 400);
  // 남(김검토)은 볼 수도 없다(개인 문서함) → 권한에 '보기'로 더하면 보이지만 고치지 못한다
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}`, { headers: hB })).status, 404);
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}/access`, { method: 'PUT', headers: hB, body: JSON.stringify({ inherit: true }) })).status, 404);
  const ac = await (await fetch(`${srv.base}/api/office/${doc.id}/access`, { method: 'PUT', headers: hA, body: JSON.stringify({ acl: [{ name: srv.users.b.name, perms: ['read'] }] }) })).json();
  assert.equal(ac.access.custom, true);
  assert.deepEqual(ac.access.acl, [{ name: srv.users.b.name, perms: ['read'] }]);
  const seen = await (await fetch(`${srv.base}/api/office/${doc.id}`, { headers: hB })).json();
  assert.deepEqual(seen.perms, ['read']);
  assert.deepEqual(seen.access, { custom: true }, '관리 권한이 없으면 접근 목록은 싣지 않는다');
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}`, { method: 'PATCH', headers: hB, body: JSON.stringify({ title: 'x' }) })).status, 403);
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}`, { method: 'DELETE', headers: hB })).status, 403);
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}/location`, { method: 'PATCH', headers: hB, body: JSON.stringify({ space: 'public' }) })).status, 403);
  // 옮기기: 내 개인 폴더로 → 폴더가 비어 있지 않아 지우지 못한다 → 다시 맨 위로 옮기면 지운다
  const folder = await (await fetch(`${srv.base}/api/folders`, { method: 'POST', headers: hA, body: JSON.stringify({ name: '오피스', space: 'private' }) })).json();
  assert.ok(folder.id, JSON.stringify(folder));
  const mv = await (await fetch(`${srv.base}/api/office/${doc.id}/location`, { method: 'PATCH', headers: hA, body: JSON.stringify({ folderId: folder.id }) })).json();
  assert.equal(mv.folderId, folder.id);
  const del1 = await fetch(`${srv.base}/api/folders/${folder.id}`, { method: 'DELETE', headers: hA });
  assert.notEqual(del1.status, 200, 'office 문서가 든 폴더는 지우지 않는다');
  const back = await (await fetch(`${srv.base}/api/office/${doc.id}/location`, { method: 'PATCH', headers: hA, body: JSON.stringify({ space: 'private', owner: srv.users.a.name }) })).json();
  assert.equal(back.folderId, null);
  assert.equal((await fetch(`${srv.base}/api/folders/${folder.id}`, { method: 'DELETE', headers: hA })).status, 200);
  // 따로 정한 권한을 거두면(폴더 권한 따름) 다시 안 보인다
  await fetch(`${srv.base}/api/office/${doc.id}/access`, { method: 'PUT', headers: hA, body: JSON.stringify({ inherit: true }) });
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}`, { headers: hB })).status, 404);
  // 삭제
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}`, { method: 'DELETE', headers: hA })).status, 200);
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}`, { headers: hA })).status, 404);
});
