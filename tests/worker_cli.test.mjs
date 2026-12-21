import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkerArgs, checkWorkerConnection, createWorkerAi, workerAgentName } from '../scripts/ai-worker.mjs';
import { createApiWorker } from '../server/worker.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import fs from 'node:fs';

test('API 작업공간은 명시한 hosted 옵션을 전달하고 Codex·다른 제공자의 hosted 사용을 거절한다', () => {
  const env = { HWPX_COWORK_TOKEN: 't', BAZE_API_KEY: 'fake-api-key' };
  const options = parseWorkerArgs(['--provider', 'openai', '--gateway', 'baze', '--model', 'model', '--workspace', 'hosted'], env);
  assert.equal(createWorkerAi(options).cfg.workspace, 'hosted');
  assert.throws(() => parseWorkerArgs(['--provider', 'codex', '--workspace', 'hosted'], env), /codex/);
  assert.throws(() => parseWorkerArgs(['--provider', 'gemini', '--gateway', 'baze', '--model', 'model', '--workspace', 'hosted'], env), /OpenAI/);
});

test('ChatGPT 로그인 실행기는 API 키 없이 선택하고 API 제공자 호환성은 유지한다', () => {
  const env = { HWPX_COWORK_TOKEN: 'local-token', OPENAI_API_KEY: 'do-not-use', CODEX_API_KEY: 'do-not-use-either', HWPX_COWORK_AI_MODEL: 'api-model' };
  const options = parseWorkerArgs(['--provider', 'codex', '--check'], env);
  assert.equal(options.provider, 'codex'); assert.equal(options.check, true);
  assert.equal(options.key, undefined); assert.equal(options.model, undefined);
  assert.equal(parseWorkerArgs(['--provider', 'codex', '--model', 'chosen', '--codex-command', 'C:/my codex/codex.exe'], env).command, 'C:/my codex/codex.exe');
  assert.equal(parseWorkerArgs(['--provider', 'codex'], { HWPX_COWORK_TOKEN: 't', HWPX_COWORK_CODEX_MODEL: 'my-model' }).model, 'my-model');
  assert.throws(() => parseWorkerArgs(['--provider', 'codex'], {}), /HWPX_COWORK_TOKEN/);
  assert.throws(() => parseWorkerArgs(['--provider', 'codex', '--codex-command'], env), /값/);
  assert.throws(() => parseWorkerArgs(['--provider', 'openai'], { HWPX_COWORK_TOKEN: 't' }), /OPENAI_API_KEY/);
  assert.equal(parseWorkerArgs(['--provider', 'openai'], { HWPX_COWORK_TOKEN: 't', OPENAI_API_KEY: 'k' }).model, undefined, '2026-12-21 API 도 --model 없이 — 웹 목록에서 고른다');
  assert.equal(parseWorkerArgs(['--provider', 'chatgpt', '--model', 'api-model'], env).provider, 'openai');
});

test('BAZE 게이트웨이 실행기는 BAZE_API_KEY 만 쓰고 연결 방식·추론 강도를 AI 설정과 처리자 이름에 넘긴다', () => {
  const env = { HWPX_COWORK_TOKEN: 't', OPENAI_API_KEY: 'provider-key', BAZE_API_KEY: 'baze-key' };
  const options = parseWorkerArgs(['--provider', 'openai', '--gateway', 'BAZE', '--model', 'gpt-6.1-sol', '--effort', 'medium'], env);
  assert.equal(options.gateway, 'baze'); assert.equal(options.key, 'baze-key'); assert.equal(options.effort, 'medium');
  const ai = createWorkerAi(options, env);
  assert.equal(ai.enabled, true); assert.equal(ai.baseUrl, 'https://api.baze.co/v1/gateway'); assert.equal(ai.cfg.effort, 'medium');
  assert.equal(workerAgentName(options), 'OpenAI API (게이트웨이)');
  assert.equal(workerAgentName(parseWorkerArgs(['--provider', 'openai', '--model', 'm'], env)), 'OpenAI API');
  assert.throws(() => parseWorkerArgs(['--provider', 'anthropic', '--gateway', 'baze', '--model', 'm'], { HWPX_COWORK_TOKEN: 't', ANTHROPIC_API_KEY: 'provider-key' }), /BAZE_API_KEY/);
  assert.throws(() => parseWorkerArgs(['--provider', 'gemini', '--gateway', 'baze', '--model', 'm'], { HWPX_COWORK_TOKEN: 't', GOOGLE_API_KEY: 'provider-key' }), /BAZE_API_KEY/);
  // 환경 변수로도 고를 수 있고, 잘못된 값은 시작 전에 거절
  const fromEnv = parseWorkerArgs(['--provider', 'gemini', '--model', 'gemini-3.5-flash-lite'], { ...env, HWPX_COWORK_AI_GATEWAY: 'baze' });
  assert.equal(fromEnv.gateway, 'baze'); assert.equal(fromEnv.key, 'baze-key');
  assert.throws(() => parseWorkerArgs(['--provider', 'openai', '--gateway', 'other', '--model', 'm'], env), /--gateway/);
  assert.throws(() => parseWorkerArgs(['--provider', 'openai', '--effort', 'turbo', '--model', 'm'], env), /--effort/);
  assert.throws(() => parseWorkerArgs(['--provider', 'openai', '--base-url', 'http://remote.example/v1', '--model', 'm'], env), /https/);
  // 임의 주소는 보낼 키 변수를 --key-env 로 밝혀야 한다(환경의 제공자 키가 새지 않게)
  assert.throws(() => parseWorkerArgs(['--provider', 'openai', '--base-url', 'https://gateway.example/v1', '--model', 'm'], env), /--key-env/);
  const custom = parseWorkerArgs(['--provider', 'openai', '--base-url', 'https://gateway.example/v1/', '--key-env', 'MY_GATEWAY_KEY', '--model', 'm'], { ...env, MY_GATEWAY_KEY: 'gateway-key' });
  assert.equal(custom.baseUrl, 'https://gateway.example/v1'); assert.equal(custom.key, 'gateway-key');
  assert.equal(workerAgentName(custom), 'OpenAI API (게이트웨이)');
  assert.throws(() => parseWorkerArgs(['--provider', 'openai', '--base-url', 'https://gateway.example/v1', '--key-env', 'MY_GATEWAY_KEY', '--model', 'm'], env), /MY_GATEWAY_KEY/);
  assert.throws(() => parseWorkerArgs(['--provider', 'openai', '--base-url', 'https://gateway.example/v1', '--key-env', 'bad name', '--model', 'm'], env), /--key-env/);
  // codex 는 API 연결 옵션을 받지 않고, 환경 변수의 API 설정은 무시한다
  assert.throws(() => parseWorkerArgs(['--provider', 'codex', '--gateway', 'baze'], env), /codex/);
  assert.equal(parseWorkerArgs(['--provider', 'codex'], { ...env, HWPX_COWORK_AI_GATEWAY: 'baze' }).provider, 'codex');
});

test('실제 격리 서버 사전 점검은 API 계정·도구만 읽고 대기열을 선점하지 않는다', { timeout: 15000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  let aiCalls = 0;
  const worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai: { runV2() { aiCalls++; } }, log() {} });   // 2026-12-03: 실행기는 runV2(API)·runMcp(CLI) 가 있어야 만든다
  try {
    const doc = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(fixture('tool_memo_tracked.hwpx')));
    const api = srv.api('a');
    const request = (await api(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'review', target: { ref: 's0/p1' }, route: 'queue' } })).request;
    const before = await api(`/api/docs/${doc.id}`);
    const checked = await checkWorkerConnection(worker);
    assert.equal(checked.user, srv.users.a.name); assert.equal(checked.toolsReady, true);
    const after = await api(`/api/docs/${doc.id}/requests/${request.rid}`);
    assert.equal(after.status, 'pending'); assert.equal(after.claim, null);
    assert.equal((await api(`/api/docs/${doc.id}`)).version, before.version);
    assert.equal(aiCalls, 0);
    assert.equal((await api('/api/agent/status')).me.online, false, '--check does not advertise a running channel');
  } finally { await worker.stop(); await srv.stop(); }
});

// 2026-12-03: MCP 는 v3 하나 — 사전 점검은 /api/config 의 features.mcp3·runnerRest 와 v3 도구(task·read·ask·edit·finish + 그림·스킬, expected_attempt)를 본다.
// 도구 목록은 실행기의 probeTools(같은 세션으로 /mcp 에 도구 범위 core 로 붙어 목록만 읽음)가 읽는다
const V3_TOOL = (name, guarded = true) => ({ name, inputSchema: { type: 'object', properties: guarded ? { expected_attempt: {} } : {} } });
const V3_TOOLS = ['task', 'read', 'ask', 'edit', 'finish', 'preview_figure', 'export_figure', 'read_skill_resource', 'export_skill_resource'].map((n) => V3_TOOL(n));

test('이전 서버(MCP v3·실행기 REST 없음)·누락 도구·재시도 보호 없는 변경 도구를 사전 거절한다', async () => {
  const base = { url: new URL('https://example.test/mcp'), headers: () => ({ Authorization: 'Bearer hidden' }) };
  const fetchWith = (features) => async (url) => ({ ok: true, json: async () => (String(url).endsWith('/api/config') ? { features } : { name: 'tester' }) });
  const v3 = fetchWith({ mcp3: true, mcp2: false, mcpDefault: 'v3', runnerRest: 1 });
  let probed = 0;
  const worker = (tools) => ({ ...base, probeTools: async () => { probed++; return tools; } });
  // 예전 서버: v3·실행기 REST 표시가 없으면 도구를 읽기 전에 거절
  await assert.rejects(checkWorkerConnection(worker(V3_TOOLS), { fetchImpl: fetchWith({ mcp2: true }) }), { code: 'PREFLIGHT_FAILED' });
  await assert.rejects(checkWorkerConnection(worker(V3_TOOLS), { fetchImpl: fetchWith({ mcp3: true }) }), { code: 'PREFLIGHT_FAILED' });
  assert.equal(probed, 0);
  await assert.rejects(checkWorkerConnection(worker([]), { fetchImpl: v3 }), { code: 'PREFLIGHT_FAILED' });
  await assert.rejects(checkWorkerConnection(worker(V3_TOOLS.filter((t) => t.name !== 'ask')), { fetchImpl: v3 }), { code: 'PREFLIGHT_FAILED' });
  await assert.rejects(checkWorkerConnection(worker(V3_TOOLS.map((t) => (t.name === 'edit' ? V3_TOOL('edit', false) : t))), { fetchImpl: v3 }), { code: 'PREFLIGHT_FAILED' });
  assert.deepEqual(await checkWorkerConnection(worker(V3_TOOLS), { fetchImpl: v3 }), { connected: true, user: 'tester', toolsReady: true });
});

test('도구 목록 읽기(probeTools)는 같은 다음 쪽 표지를 되풀이하는 서버를 거절한다', async () => {
  // 가짜 MCP 서버(JSON 응답): initialize → 도구 목록이 늘 같은 nextCursor 를 준다
  let lists = 0;
  const fetchImpl = async (url, init = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    if ((init.method || 'GET') !== 'POST') return new Response(null, { status: 405 });
    if (!body?.id && body?.id !== 0) return new Response(null, { status: 202 });
    const reply = (result) => new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { headers: { 'Content-Type': 'application/json', 'mcp-session-id': 'fake-session' } });
    if (body.method === 'initialize') return reply({ protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } });
    if (body.method === 'tools/list') { lists++; return reply({ tools: [], nextCursor: 'same' }); }
    return reply({});
  };
  const worker = createApiWorker({ url: 'https://example.test/mcp', token: 't', ai: { runV2() {} }, fetchImpl, log() {} });
  try { await assert.rejects(worker.probeTools(), { code: 'PREFLIGHT_FAILED' }); assert.equal(lists, 2); }
  finally { await worker.stop(); }
});
