// 서버 연결 시험 — 실제 server/index.js 를 임시 config(office 켬)·임시 data·빈 포트로 띄운다(tests/helpers/server.mjs). 모델 호출 없음.
// 2026-12-01: DOCX·PPTX·XLSX 의 AI MCP 는 종류마다 따로인 서버(/mcp/docx·/mcp/pptx·/mcp/xlsx — server/office-mcp.js), HWPX /mcp 에는 office 도구가 없다.
// 실행: runtime\node.exe --test integrations/genoffice/tests/server-office.test.mjs   (루트 npm test 밖)
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer } from '../../../tests/helpers/server.mjs';
import { genofficeAvailable } from '../runtime.mjs';
import { OFFICE_BLANK, officeBlankAvailable } from '../../../server/office.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIMPLE_DOCX = path.resolve(HERE, '..', '..', '..', 'vendor', 'genoffice', 'apps', 'docs', 'tests', 'pagination-corpus', 'docx', 'simple.docx');
const skip = genofficeAvailable() ? false : 'GenOffice CLI 번들 없음 — 미검증';
const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (r) => { assert.ok(!r.isError, textOf(r)); return JSON.parse(textOf(r)); };
const codeOf = (r) => /^오류\(([A-Za-z_]+)\)/.exec(textOf(r))?.[1] || null;

/** path = '/mcp'(HWPX v3) 또는 '/mcp/docx' 등 */
async function connect(srv, who, agent, { path: p = '/mcp', session = null, headers = {} } = {}) {
  const client = new Client({ name: 'office-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(`${srv.base}${p}?agent=${encodeURIComponent(agent)}`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens[who]}`, ...(session ? { 'X-Hwpx-Agent-Session': session } : {}), ...headers } } });
  await client.connect(transport);
  return { client, call: (name, args = {}) => client.callTool({ name, arguments: args }), close: async () => { await transport.terminateSession().catch(() => {}); await client.close().catch(() => {}); } };
}

async function upload(srv, who, name, bytes, q = 'space=private') {
  const r = await fetch(`${srv.base}/api/office?${q}`, { method: 'POST', body: bytes, headers: { Authorization: `Bearer ${srv.tokens[who]}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) } });
  const data = await r.json();
  assert.equal(r.status, 201, JSON.stringify(data));
  return data;
}

const rpc = (srv, p, body, headers = {}) => fetch(`${srv.base}${p}`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } });

test('office 꺼짐(기본): /api/office/config 만 꺼짐, 나머지 404, /mcp/docx 도 404, HWPX MCP 에 office 도구 없음', { skip }, async (t) => {
  const srv = await startServer({ config: { mcp: {} } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  assert.deepEqual((await A('/api/office/config')).enabled, false);
  assert.equal((await A.res('/api/office')).status, 404);
  assert.equal((await fetch(`${srv.base}/genoffice/docs/`)).status, 404);
  for (const k of ['docx', 'pptx', 'xlsx']) assert.equal((await rpc(srv, `/mcp/${k}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Authorization: `Bearer ${srv.tokens.a}` })).status, 404, k);
  const m = await connect(srv, 'a', 'Claude', { headers: { 'X-Hwpx-Mcp': '3' } });
  t.after(() => m.close());
  const names = (await m.client.listTools()).tools.map((x) => x.name);
  assert.ok(names.includes('task') && !names.some((n) => /^office_|_apply$|_read$/.test(n)), names.join(','));
});

test('office 켬: HWPX /mcp(v3)에는 office 도구가 없고, /mcp/docx 는 다섯 도구 — 맡기→읽기→제안(done 으로 끝)→반영·되돌리기 · 인증·세션 규칙', { skip }, async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a'); const B = srv.api('b'); const ADM = srv.api('admin');
  const cfg = await A('/api/office/config');
  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.exts, ['.docx', '.pptx', '.pdf', '.xlsx', '.md', '.markdown', '.html', '.htm']);
  assert.equal(cfg.files, true);
  assert.equal(cfg.docsEditor, '/genoffice/docs/');
  const page = await fetch(`${srv.base}/genoffice/docs/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /hwpx-bridge\.js/);

  const a = srv.users.a.name;
  const doc = await upload(srv, 'a', '보고서.docx', await fs.readFile(SIMPLE_DOCX));
  assert.equal(doc.kind, 'docx');
  assert.equal(doc.createdBy, a);
  assert.deepEqual((await A('/api/office')).docs.map((d) => d.id), [doc.id]);
  assert.deepEqual((await ADM('/api/office')).docs.map((d) => d.id), [doc.id]);
  assert.deepEqual((await B('/api/office')).docs, []);
  assert.equal((await B.res(`/api/office/${doc.id}`)).status, 404, '남의 개인 문서는 없는 것처럼');
  assert.equal((await fetch(`${srv.base}/api/office/${doc.id}/file`)).status, 401, '토큰 없이 파일을 받지 못함');

  // HWPX 연결(v3·v2·v1)에는 office 도구가 하나도 없다 — 섞지 않는다(2026-12-01 사용자 결정)
  for (const v of ['3', '2', '1']) {
    const hw = await connect(srv, 'a', 'Claude', { headers: { 'X-Hwpx-Mcp': v } });
    const names = (await hw.client.listTools()).tools.map((x) => x.name);
    await hw.close();
    assert.ok(!names.some((n) => /^office_|^(docs|slides|sheet|pdf)_|^(info|guide)$/.test(n)), `v${v}: ${names.join(',')}`);
  }

  // 인증: 토큰 없음 401, 남의 세션 재사용 404, 머리글 꼴 400
  assert.equal((await rpc(srv, '/mcp/docx', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  assert.equal((await rpc(srv, '/mcp/docx', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Authorization: `Bearer ${srv.tokens.a}`, 'X-Hwpx-Agent-Session': 'bad session!' })).status, 400);
  assert.equal((await rpc(srv, `/mcp/docx/t/${srv.tokens.a}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 200, '경로 토큰(/t/<토큰>)도 받는다');

  const req = await A(`/api/office/${doc.id}/requests`, { method: 'POST', body: { text: '첫 문단을 한국어로' } });
  assert.equal(req.status, 'pending'); assert.equal(req.attempt, 1);

  const m = await connect(srv, 'a', 'Claude', { path: '/mcp/docx', session: 'claudeSessionA' });
  t.after(() => m.close());
  const tools = (await m.client.listTools()).tools;
  assert.deepEqual(tools.map((x) => x.name), ['task', 'read', 'ask', 'edit', 'create_file', 'finish', 'save_result_file']);   // create_file — 2026-12-03
  assert.match(m.client.getInstructions(), /DOCX\(Word\)/);
  // 남의 세션 id 로는 그 연결을 쓰지 못한다
  const sid = m.client.transport?.sessionId;
  if (sid) assert.equal((await rpc(srv, '/mcp/docx', { jsonrpc: '2.0', id: 9, method: 'tools/list' }, { Authorization: `Bearer ${srv.tokens.b}`, 'mcp-session-id': sid })).status, 404);

  const task = json(await m.call('task'));
  assert.equal(task.doc_id, doc.id); assert.equal(task.kind, 'docx'); assert.equal(task.attempt, 1);
  assert.equal((await A(`/api/office/${doc.id}`)).requests[0].handledBy, `${a}(Claude)`);
  const ids = { doc_id: doc.id, request_id: task.request_id, expected_attempt: task.attempt };
  const guide = await m.call('read', { doc_id: doc.id, view: 'guide', id: 'findReplace' });
  assert.ok(!guide.isError && /findReplace/.test(textOf(guide)));
  const read = json(await m.call('read', { doc_id: doc.id }));
  assert.equal(read.detail.items[1].text, '第一段。');
  const bad = await m.call('edit', { ...ids, ops: [{ op: 'nope' }] });
  assert.equal(bad.isError, true); assert.match(textOf(bad), /^오류\(unknown_op\)/);
  // 같은 사용자의 다른 세션(다른 실행기)은 쓰지 못한다
  const m2 = await connect(srv, 'a', 'Codex', { path: '/mcp/docx', session: 'codexSessionB' });
  t.after(() => m2.close());
  assert.equal(codeOf(await m2.call('edit', { ...ids, ops: [{ op: 'findReplace', find: '第二段', replace: 'x' }] })), 'NOT_OWNER');
  const made = json(await m.call('edit', { ...ids, ops: [{ op: 'findReplace', find: '第一段', replace: '첫째 문단' }], reason: '한국어로', done: '첫 문단을 한국어로 바꿨습니다.' }));
  assert.deepEqual([made.proposal, made.mode, made.request], [1, 'tracked', 'done']);

  let view = await A(`/api/office/${doc.id}`);
  assert.equal(view.requests[0].status, 'done');
  assert.equal(view.requests[0].aiSummary, '첫 문단을 한국어로 바꿨습니다.');
  assert.equal(view.proposals[0].status, 'pending');
  assert.deepEqual(view.proposals[0].actions, ['apply', 'reject']);
  assert.equal(view.proposals[0].author, `${a}(Claude) · 제안 #1`);
  assert.equal(view.proposals[0].reason, '한국어로');
  assert.equal((await B.res(`/api/office/${doc.id}/proposals/1/apply`, { method: 'POST' })).status, 404);
  view = await A(`/api/office/${doc.id}/proposals/1/apply`, { method: 'POST' });
  assert.equal(view.proposals[0].status, 'applied');
  assert.deepEqual(view.proposals[0].actions, ['undo']);
  view = await A(`/api/office/${doc.id}/proposals/1/undo`, { method: 'POST' });
  assert.equal(view.proposals[0].status, 'undone');
  assert.deepEqual(view.proposals[0].actions, ['apply', 'reject']);
  assert.equal((await A.res(`/api/office/${doc.id}/proposals/1/reject`, { method: 'POST', body: { expectedStatus: 'pending' } })).status, 409);

  // 볼 수 없는 사람의 연결은 맡을 것이 없다
  await A(`/api/office/${doc.id}/requests`, { method: 'POST', body: { text: '둘째 요청' } });
  const mb = await connect(srv, 'b', 'Codex', { path: '/mcp/docx' });
  t.after(() => mb.close());
  assert.equal(json(await mb.call('task')).none, true);
  // 세션 없는 단발 호출(스크립트용)도 된다 — 선점 세션은 '사용자|에이전트'
  const one = await rpc(srv, '/mcp/docx', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read', arguments: { doc_id: doc.id, view: 'info' } } }, { Authorization: `Bearer ${srv.tokens.a}` });
  assert.equal(one.status, 200);
});

test('PPTX·XLSX 서버도 같은 다섯 도구 · 문서 종류가 다르면 WRONG_KIND · PDF·MD·HTML 은 AI 요청을 받지 않는다', { skip: skip || (['pptx', 'xlsx', 'docx'].every((k) => officeBlankAvailable(k)) ? false : '빈 문서 생성기 묶음 없음 — 미검증') }, async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const deck = await upload(srv, 'a', '발표.pptx', await OFFICE_BLANK.pptx());
  const book = await upload(srv, 'a', '표.xlsx', await OFFICE_BLANK.xlsx());
  const note = await upload(srv, 'a', '메모.md', Buffer.from('# 제목\n', 'utf8'));
  assert.equal((await A.res(`/api/office/${note.id}/requests`, { method: 'POST', body: { text: '정리' } })).status, 400, 'MD 는 AI 요청 없음');
  const rx = await A(`/api/office/${book.id}/requests`, { method: 'POST', body: { text: 'A1 에 제목' } });
  const p = await connect(srv, 'a', 'Claude', { path: '/mcp/pptx', session: 'pptxSession' });
  const x = await connect(srv, 'a', 'Claude', { path: '/mcp/xlsx', session: 'xlsxSession' });
  t.after(() => p.close()); t.after(() => x.close());
  for (const c of [p, x]) assert.deepEqual((await c.client.listTools()).tools.map((z) => z.name), ['task', 'read', 'ask', 'edit', 'create_file', 'finish', 'save_result_file']);   // create_file — 2026-12-03
  assert.match((await p.client.listTools()).tools.find((z) => z.name === 'edit').description, /setText/);
  assert.match((await x.client.listTools()).tools.find((z) => z.name === 'edit').description, /set_cell/);
  assert.equal(json(await p.call('task')).none, true, 'pptx 서버는 xlsx 요청을 맡지 않는다');
  assert.equal(codeOf(await p.call('read', { doc_id: book.id })), 'WRONG_KIND');
  const slides = json(await p.call('read', { doc_id: deck.id }));
  assert.equal(slides.detail.pages[0].id, 's_1');
  const tx = json(await x.call('task'));
  assert.equal(tx.doc_id, book.id); assert.equal(tx.map.sheet, 'Sheet1');
  const made = json(await x.call('edit', { doc_id: book.id, request_id: rx.rid, expected_attempt: 1, cells: [{ cell: 'A1', value: '제목' }], done: 'A1 에 제목을 넣었습니다.' }));
  assert.deepEqual([made.proposal, made.mode, made.request], [1, 'held', 'done']);
});
