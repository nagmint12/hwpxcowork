// MCP v3 기본 연결의 안내·무상태(2026-07-28) 길·실행기 모델 도구 연결 시험(2026-12-03 — MCP 는 v3 하나). 모델·실제 AI 를 부르지 않는다.
// tests/mcp_default_v2.test.mjs(연결 고르기 v1·v2·v3 — 지웠다, 사본 backups/mcp-v3-only_2026-12-03/tests/)에서 연결 고르기와 상관없는 단언만 옮겼다.
// 연결 고르기 자체(예전 연결을 밝히는 모든 길이 같은 v3 로 열린다)는 tests/mcp_v3_only.test.mjs.
//  · 도구 범위 'all' 안내 = 맡은 요청 없이 직접 시킬 때의 길(list_documents), 'core' 안내 = 없는 도구를 적지 않는다
//  · 2026-07-28(무상태 — ChatGPT 이벤트): 발견(server/discover) 안내·도구 목록(사람 결정 도구 없음)·이벤트 설명의 도구 이름(task)·tools/call
//  · 실행기의 모델 도구 연결(server/codex-mcp.js — Codex·Claude Code 실행기): 배정된 요청 작업 = 작업 도구 다섯(예전 도구 없음)
//   node --test tests/mcp_v3_defaults.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { startServer } from './helpers/server.mjs';
import { HUMAN_DECISION_TOOLS } from '../server/mcp2.js';
import { createCodexMcpBridge } from '../server/codex-mcp.js';

const WORK = ['task', 'read', 'ask', 'edit', 'finish'];
const RETIRED = ['read_document', 'propose_changes', 'claim_next_request', 'start_request', 'get_request', 'complete_request', 'fail_request', 'add_memo'];
const firstText = (r) => (r.content || []).find((c) => c.type === 'text')?.text ?? '';

async function connect(srv, { headers = {}, query = '' } = {}) {
  const client = new Client({ name: 'claude-code', version: 'v3-defaults-test' });
  const transport = new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp${query}`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}`, ...headers } } });
  await client.connect(transport);
  const names = (await client.listTools()).tools.map((t) => t.name);
  return { names, instructions: client.getInstructions() || '', close: async () => { await transport.terminateSession().catch(() => {}); await client.close().catch(() => {}); } };
}
const MODERN = '2026-07-28';
async function modern(srv, method, params = {}, { clientName = 'chatgpt', headers = {} } = {}) {
  const r = await fetch(`${srv.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': MODERN, 'Mcp-Method': method,
    ...(method === 'tools/call' ? { 'Mcp-Name': params.name } : {}), 'X-OpenAI-Session': 'v3-defaults-task', 'X-OpenAI-Subject': 'v3-defaults-user', ...headers },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientInfo': { name: clientName, version: 'v3-defaults-test' }, 'io.modelcontextprotocol/clientCapabilities': {} } } }) });
  return r.json();
}

test('MCP v3 기본: 도구 범위별 안내 · 2026-07-28 발견·도구·이벤트 설명·tools/call · 실행기 모델 도구 연결 = 작업 도구', { timeout: 90000 }, async (t) => {
  // https 공개 주소 = MCP 이벤트 켬(ChatGPT 이벤트 설명을 본다)
  const srv = await startServer({ ai: 'off', config: { mcp: {}, publicUrl: 'https://cowork.example' } });
  const open = [];
  t.after(async () => { for (const c of open) await c.close(); await srv.stop(); });

  // 도구 범위 'all'(서버 기본 — 웹 AI 커넥터·채널 에이전트): 맡은 요청 없이 직접 시킬 때의 길까지, 예전 도구 이름 없음, 사람 결정 도구 없음
  const all = await connect(srv); open.push(all);
  for (const n of WORK) assert.ok(all.names.includes(n), n);
  for (const hidden of [...HUMAN_DECISION_TOOLS, ...RETIRED]) assert.ok(!all.names.includes(hidden), `${hidden} 없음`);
  assert.match(all.instructions, /task\(맡기/); assert.match(all.instructions, /list_documents 로 문서를 찾아/); assert.ok(!/start_request|propose_changes/.test(all.instructions));
  // 'core': 없는 도구(list_documents)를 안내에 적지 않는다
  const core = await connect(srv, { headers: { 'X-Hwpx-Tools': 'core' } }); open.push(core);
  assert.ok(!core.names.includes('list_documents'));
  assert.match(core.instructions, /task\(맡기/); assert.ok(!/list_documents/.test(core.instructions), 'core 안내에는 없는 도구를 적지 않는다');

  // 2026-07-28(무상태 — ChatGPT 이벤트): 발견·도구 목록·이벤트 설명이 v3 도구 이름으로 나가고 tools/call 이 된다
  const discover = await modern(srv, 'server/discover');
  assert.match(discover.result.instructions, /task\(맡기/);
  const listed = (await modern(srv, 'tools/list')).result.tools.map((x) => x.name);
  for (const n of WORK) assert.ok(listed.includes(n), n);
  for (const hidden of [...HUMAN_DECISION_TOOLS, ...RETIRED]) assert.ok(!listed.includes(hidden), `2026-07-28 도구 목록에 ${hidden} 없음`);
  const events = (await modern(srv, 'events/list')).result.events;
  assert.match(events[0].description, /task\(doc_id=document_id, request_id\)/); assert.ok(!/get_request|start_request|complete_request/.test(events[0].description), events[0].description);
  const called = await modern(srv, 'tools/call', { name: 'task', arguments: {} });
  assert.deepEqual(JSON.parse(firstText(called.result)), { none: true });

  // 실행기의 모델 도구 연결(server/codex-mcp.js): 배정된 요청 작업(surface 없음·'v3')은 작업 도구 다섯 — 예전 읽기·요청 도구 없음
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-v3-defaults-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const job of [{ type: 'request', docId: 'doc_x', requestId: 1, attempt: 1 }, { type: 'request', docId: 'doc_x', requestId: 1, attempt: 1, surface: 'v3' }]) {
    const bridge = await createCodexMcpBridge({ job, url: `${srv.base}/mcp`, token: srv.tokens.a, session: 'v3-defaults-session', filesDir: path.join(tmp, 'work'), log() {} });
    const client = new Client({ name: 'codex', version: 'v3-defaults-test' });
    try {
      const [a, b] = InMemoryTransport.createLinkedPair(); await bridge.server.connect(b); await client.connect(a);
      const names = (await client.listTools()).tools.map((x) => x.name);
      for (const n of WORK) assert.ok(names.includes(n), `${JSON.stringify(job)}: ${names.join(',')}`);
      for (const n of RETIRED) assert.ok(!names.includes(n), `${n} 없음: ${names.join(',')}`);
      assert.equal(bridge.surface, 'v3');
    } finally { await client.close().catch(() => {}); await bridge.stop(); }
  }
  // 다른 연결 값을 밝힌 작업은 거절(조용히 다른 연결로 열지 않는다)
  await assert.rejects(createCodexMcpBridge({ job: { type: 'request', docId: 'doc_x', requestId: 1, attempt: 1, surface: 'v2' }, url: `${srv.base}/mcp`, token: srv.tokens.a, session: 'v3-defaults-session', filesDir: path.join(tmp, 'work'), log() {} }));
});
