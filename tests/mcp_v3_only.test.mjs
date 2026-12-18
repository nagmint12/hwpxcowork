// MCP 는 v3 하나(2026-12-03 사용자 지시 — 예전 연결 v1·v2·얇은 흐름 lean 은 지웠다, 사본 backups/mcp-v3-only_2026-12-03/).
//  · 예전 연결을 밝히는 모든 길(머리글 X-Hwpx-Mcp: 1|2 · 주소 ?v=1|2 · lean(X-Hwpx-Lean: 1·?lean=1) · config.mcp.defaultSurface 'v1'·'v2' ·
//    옛 클라이언트 이름 'hwpx-…' · initialize 없는 한 번짜리 tools/call)이 같은 v3 도구·안내로 열린다 — 예전 도구(claim_next_request·propose_changes 등)는 없다
//  · 실행기 제어 REST(POST /api/agent/requests/claim · …/requests/:rid/start·finish · GET …/claim)로 맡기·늘리기·사용량·실패 기록
//  · /api/config features: mcp3 true, mcp2 true(호환 표지 — 붙으면 v3), mcpDefault 'v3', runnerRest 1
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, fixture } from './helpers/server.mjs';

const V3_ALL = ['list_documents', 'create_document', 'update_memo', 'delete_memo', 'preview_figure', 'export_figure', 'get_attachment_file', 'save_result_file',
  'read_skill_resource', 'export_skill_resource', 'list_change_requests', 'get_change_request', 'comment_change_request', 'review_change_request', 'ask', 'task', 'read', 'edit', 'finish'];
const RETIRED = ['read_document', 'propose_changes', 'claim_next_request', 'start_request', 'get_request', 'complete_request', 'fail_request', 'list_requests', 'add_memo', 'apply_proposal', 'get_edit_workspace'];

async function connect(srv, { headers = {}, query = '', clientName = 'test-client' } = {}) {
  const client = new Client({ name: clientName, version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp${query}`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}`, ...headers } } }));
  return client;
}
async function upload(srv) {
  const bytes = fs.readFileSync(fixture('tool_memo_tracked.hwpx'));
  const r = await fetch(`${srv.base}/api/docs`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('v3only.hwpx') }, body: bytes });
  assert.equal(r.status, 200);
  return (await r.json()).id;
}

test('예전 연결을 밝히는 모든 길이 v3 하나로 열린다 — 도구·안내 같음, 예전 도구 없음', async (t) => {
  const srv = await startServer({ config: { mcp: { defaultSurface: 'v1' }, ai: { enabled: false, mcp: 'v1' } } });
  t.after(() => srv.stop());
  const cfg = await (await fetch(`${srv.base}/api/config`)).json();
  assert.equal(cfg.features.mcp3, true); assert.equal(cfg.features.mcp2, true);   // 호환 표지 — 예전 v2 고르기도 v3 로 붙는다 assert.equal(cfg.features.mcpDefault, 'v3'); assert.equal(cfg.features.runnerRest, 1);
  const variants = [{}, { headers: { 'X-Hwpx-Mcp': '1' } }, { headers: { 'X-Hwpx-Mcp': '2' } }, { query: '?v=1' }, { query: '?v=2' }, { headers: { 'X-Hwpx-Lean': '1' } }, { query: '?lean=1' }, { clientName: 'hwpx-codex-worker' }, { headers: { 'X-Hwpx-Mcp': '3' } }];
  let reference = null;
  for (const v of variants) {
    const c = await connect(srv, v);
    const names = (await c.listTools()).tools.map((x) => x.name);
    const instructions = c.getInstructions();
    await c.close();
    assert.deepEqual(names, V3_ALL, JSON.stringify(v));
    for (const n of RETIRED) assert.ok(!names.includes(n), `${n} 없음 ${JSON.stringify(v)}`);
    if (reference == null) reference = instructions; else assert.equal(instructions, reference, JSON.stringify(v));
    assert.match(instructions, /task\(맡기/);
  }
  // tools=core
  const core = await connect(srv, { query: '?tools=core&v=1' });
  assert.deepEqual((await core.listTools()).tools.map((x) => x.name), ['preview_figure', 'export_figure', 'save_result_file', 'read_skill_resource', 'export_skill_resource', 'ask', 'task', 'read', 'edit', 'finish']);
  await core.close();
  // initialize 없는 한 번짜리 tools/call: 예전 도구 이름은 없는 도구, v3 도구는 된다
  const call = async (name, args) => {
    const res = await fetch(`${srv.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data:'));
    return JSON.parse(line ? line.slice(5) : text);
  };
  const old = await call('claim_next_request', {});
  assert.ok(old.error || old.result?.isError, JSON.stringify(old).slice(0, 200));
  const none = await call('task', {});
  assert.deepEqual(JSON.parse(none.result.content[0].text), { none: true });
});

test('실행기 제어 REST: 맡기(run_kind·doc 고르기)·선점 상태·늘리기·끝내기(사용량)·실패 기록 — 세션 머리글이 꼭 있다', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const A = srv.api('a');
  const id = await upload(srv);
  const paras = await A(`/api/docs/${id}/paragraphs`);
  const p = paras.find((x) => x.text);
  const make = async (body = {}) => (await A(`/api/docs/${id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '다듬어 줘', route: 'queue', target: { ref: p.ref, start: 0, end: [...p.text].length, text: p.text }, ...body } })).request.rid;
  const r1 = await make();
  const S = 'runnerSessionA1';
  const rest = (path, { method = 'POST', body, session = S } = {}) => fetch(`${srv.base}${path}`, { method, headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json', ...(session ? { 'X-Hwpx-Agent-Session': session } : {}) }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await rest('/api/agent/requests/claim', { body: {}, session: null })).status, 400, '세션 머리글 없으면 400');
  const got = await (await rest('/api/agent/requests/claim', { body: { agent: '시험 실행기' } })).json();
  assert.equal(got.doc_id, id); assert.equal(got.request_id, r1); assert.equal(got.status, 'working'); assert.equal(got.mine, true); assert.equal(got.expired, false); assert.equal(got.attempt, 1);
  assert.ok(got.expires); assert.equal(got.by, srv.users.a.name); assert.equal(got.instruction_hidden, false);
  assert.deepEqual(await (await rest('/api/agent/requests/claim', { body: {} })).json(), { none: true });
  // 다른 세션에서는 mine:false
  const other = await (await rest(`/api/docs/${id}/requests/${r1}/claim`, { method: 'GET', session: 'otherSession2' })).json();
  assert.equal(other.mine, false);
  // 늘리기 — 같은 세션
  const renewed = await (await rest(`/api/docs/${id}/requests/${r1}/start`, { body: { attempt: 1 } })).json();
  assert.equal(renewed.mine, true); assert.equal(renewed.status, 'working');
  // 다른 시도 번호면 ATTEMPT_CHANGED
  const bad = await rest(`/api/docs/${id}/requests/${r1}/start`, { body: { attempt: 2 } });
  assert.equal(bad.status, 409); assert.equal((await bad.json()).error, 'ATTEMPT_CHANGED');
  // 실패 기록 + 사용량
  const failed = await (await rest(`/api/docs/${id}/requests/${r1}/finish`, { body: { attempt: 1, status: 'failed', error: '시험 실패', usage: { input: 10, output: 2 }, model: 'test-model', execution: 'tool-agent' } })).json();
  assert.equal(failed.status, 'failed'); assert.equal(failed.error, '시험 실패');
  // 같은 실패를 사용량만 덧붙여 다시 — 바뀌지 않는다
  assert.equal((await rest(`/api/docs/${id}/requests/${r1}/finish`, { body: { attempt: 1, status: 'failed', error: '시험 실패', usage: { input: 11, output: 3 } } })).status, 200);
  const view = await A(`/api/docs/${id}/requests/${r1}`);
  assert.equal(view.usage.input, 11); assert.equal(view.model, 'test-model');
  // 실행 설정이 있는 요청은 그 종류의 실행기만 맡는다(run_kind)
  const r2 = await make({ options: { runSettings: { kind: 'codex', model: 'x' } } });
  assert.deepEqual(await (await rest('/api/agent/requests/claim', { body: {} })).json(), { none: true }, 'run_kind 없으면 못 맡음');
  const got2 = await (await rest('/api/agent/requests/claim', { body: { run_kind: 'codex' } })).json();
  assert.equal(got2.request_id, r2); assert.equal(got2.run_settings?.kind, 'codex');
  assert.equal((await rest(`/api/docs/${id}/requests/${r2}/finish`, { body: { attempt: 1, status: 'nope' } })).status, 400);
});
