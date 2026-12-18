// 기본 native API 어댑터 계약을 검증한다.
// API 세 제공자(OpenAI·Claude·Gemini)가 같은 MCP 도구(server/tool-profiles.js 의 api 프로필)를 쓰는지. API 는 가짜 fetch, 문서·서버는 임시 복사본.
// 2026-12-03: MCP 는 v3 하나 — 모델은 read·edit·finish 를 부르고 최종 JSON 은 없다(예전 연결의 도구 규칙 글·구조화 출력·결과 중복 빼기는 지웠다)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../server/mcp.js';
import { TOOL_PROFILES, RUNNER_EXCLUDED, LOCAL_FILES } from '../server/tool-profiles.js';
import { HUMAN_DECISION_TOOLS } from '../server/mcp2.js';
import { AiProposer } from '../server/ai.js';
import { createApiWorker } from '../server/worker.js';
import { createApiToolContext } from '../server/api-mcp-tools.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { createPersonalAi } from '../server/personal-ai.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
const claudeMsg = (content, stop_reason) => json({ id: 'msg_test', type: 'message', role: 'assistant', model: 'fake-claude', stop_reason, content, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 4 } });
const geminiMsg = parts => json({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts } }], modelVersion: 'fake-gemini', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });

function tempService(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-api-tools-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const user = { name: '시험 사용자', role: 'admin' };
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'sample.hwpx', bytes: fs.readFileSync(fixture('tool_memo_tracked.hwpx')), by: user.name }).id;
  return { user, config, store, service, docId };
}

test('도구 프로필: 모든 MCP 도구가 실행기 프로필·제외 목록 중 한 곳에 있고, 실행기 프로필에는 사람이 정할 도구가 없다', async () => {
  const server = createMcpServer({ service: { drive: { aiEnabled: true } }, user: { name: '시험' } });
  const client = new Client({ name: 'profile-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  try {
    const names = (await client.listTools()).tools.map(t => t.name);
    const known = new Set([...TOOL_PROFILES.api, ...TOOL_PROFILES.cli, ...Object.keys(RUNNER_EXCLUDED)]);
    assert.deepEqual(names.filter(n => !known.has(n)), [], '새 MCP 도구는 server/tool-profiles.js 에 분류한다');
    assert.deepEqual(TOOL_PROFILES.api.filter(n => !names.includes(n)), [], 'API 프로필의 도구는 MCP 서버에 있다');
    // CLI 프로필 가운데 MCP 서버에 없는 것은 내 PC 브리지의 파일 도구뿐
    assert.deepEqual(TOOL_PROFILES.cli.filter(n => !names.includes(n)).sort(), [...LOCAL_FILES].sort());
    // 사람이 정할 일(반영·거절·되돌리기)은 MCP 에 없다
    for (const n of HUMAN_DECISION_TOOLS) assert.ok(!names.includes(n), n);
    for (const n of [...Object.keys(RUNNER_EXCLUDED), ...HUMAN_DECISION_TOOLS]) assert.ok(!TOOL_PROFILES.api.includes(n) && !TOOL_PROFILES.cli.includes(n), n);
    // API 실행기는 task(맡기)를 쓰지 않는다 — 실행기가 맡고 요청 내용을 첫 입력에 싣는다
    assert.ok(!TOOL_PROFILES.api.includes('task') && TOOL_PROFILES.cli.includes('task'));
    // Claude Code 에이전트 설정이 막는 MCP 도구도 실행기에 주지 않는다
    const settings = JSON.parse(fs.readFileSync(new URL('../agent/.claude/settings.json', import.meta.url), 'utf-8'));
    const deny = settings.permissions.deny.filter(d => d.startsWith('mcp__hwpx__')).map(d => d.slice(11));
    for (const n of deny) assert.ok(!TOOL_PROFILES.api.includes(n) && !TOOL_PROFILES.cli.includes(n), n);
    // 거꾸로 실행기 도구는 Claude Code 에이전트(dontAsk)도 묻지 않고 쓸 수 있어야 한다 — 빠지면 채널 세션이 거부로 멈춘다(11-03 get_writing_guide)
    const allow = new Set(settings.permissions.allow.filter(d => d.startsWith('mcp__hwpx__')).map(d => d.slice(11)));
    assert.deepEqual(TOOL_PROFILES.cli.filter(n => !allow.has(n)), [], 'agent/.claude/settings.json 허용 목록에 넣는다');
  } finally { await client.close(); await server.close(); }
});

test('서버 개인 Claude 키: tool_use 로 v3 읽기·쓰기, 생각 블록·tool_result 를 되돌리고 edit(done) 으로 끝낸다 — 최종 JSON·구조화 출력 없음', { timeout: 30000 }, async t => {
  const { user, config, service, docId } = tempService(t);
  const seen = [];
  service.personalAi = createPersonalAi({ config, fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body); seen.push({ url: String(url), body });
    if (seen.length === 1) return claudeMsg([{ type: 'thinking', thinking: '', signature: 'sig-1' }, { type: 'tool_use', id: 'toolu_01', name: 'read', input: { at: 's0/p0..s0/p2' } }], 'tool_use');
    assert.deepEqual(body.messages[1], { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sig-1' }, { type: 'tool_use', id: 'toolu_01', name: 'read', input: { at: 's0/p0..s0/p2' } }] });
    const result = body.messages[2].content[0];
    assert.equal(result.type, 'tool_result'); assert.equal(result.tool_use_id, 'toolu_01'); assert.ok(!result.is_error);
    assert.match(result.content[0].text, /둘째 문단입니다/);
    return claudeMsg([{ type: 'tool_use', id: 'toolu_02', name: 'edit', input: { ops: [
      { op: 'replace', at: 's0/p1', find: '둘째 문단입니다.', with: '두 번째 문단입니다.', reason: '표현' },
      { op: 'replace', at: 's0/p2', find: '셋째 문단은', with: '세 번째 문단은', reason: '표현' }], done: '표현 두 곳을 다듬었습니다.' } }], 'tool_use');
  } });
  service.personalAi.save(user, { provider: 'anthropic', gateway: 'baze', model: 'fake-claude', key: 'fake-api-key' });
  const done = await service.createRequest(docId, { kind: 'instruct', route: 'server', target: { ref: 's0/p1' }, instruction: '다른 문단도 조회해 표현을 다듬어 줘' }, user);
  assert.equal(done.request.status, 'done', done.request.error); assert.equal(seen.length, 2, 'edit(done) 뒤 모델을 다시 부르지 않는다');
  const first = seen[0];
  assert.match(first.url, /^https:\/\/api\.baze\.co\/v1\/gateway\/claude\/v1\/messages/);
  // MCP 도구(input_schema 가 있는 사용자 도구)와 웹 서버 도구(2026-12-09 — 이름 web_search·web_fetch, 모델을 모르면 기본판)를 나눠 본다
  const names = first.body.tools.filter(tool => tool.input_schema).map(tool => tool.name);
  assert.deepEqual([...names].sort(), [...TOOL_PROFILES.api].sort(), 'API 프로필의 도구를 모두 준다');
  assert.deepEqual(first.body.tools.filter(tool => !tool.input_schema), [{ type: 'web_search_20250305', name: 'web_search' }, { type: 'web_fetch_20250910', name: 'web_fetch' }], '웹 검색·읽기 서버 도구를 MCP 도구 뒤에 함께 준다');
  for (const name of ['edit', 'export_figure']) {
    const schema = first.body.tools.find(tool => tool.name === name).input_schema;
    assert.equal(schema.type, 'object'); assert.ok(!schema.properties.doc_id && !schema.properties.request_id && !schema.properties.expected_attempt && !schema.properties.image_base64 && !schema.$schema, name);
  }
  assert.equal(first.body.system[0].cache_control.type, 'ephemeral'); assert.match(first.body.system[0].text, /read·ask·edit·finish/);
  assert.equal(first.body.messages[0].content.at(-1).cache_control.type, 'ephemeral');
  assert.equal(first.body.output_config?.format, undefined, '구조화 출력(최종 JSON)이 없다');
  const proposals = (await service.listProposals(docId)).filter(p => p.rid === done.request.rid);
  assert.deepEqual(proposals.map(p => [p.ref, p.replace]).sort(), [['s0/p1', '두 번째 문단입니다.'], ['s0/p2', '세 번째 문단은']]);
  assert.deepEqual(done.usage, { input: 20, output: 10, cacheRead: 8, modelCalls: 2, toolCalls: 2 });
});

test('서버 개인 Gemini 키: functionCall 로 의견(edit memo), 생각 서명 되돌림, 함수 선언은 Gemini 가 받는 스키마로 — 구조화 출력 없음', { timeout: 30000 }, async t => {
  const { user, config, service, docId } = tempService(t);
  const seen = [];
  const memo = { ops: [{ op: 'memo', at: 's0/p0', text: '근거 자료를 확인해 주세요.' }] };
  service.personalAi = createPersonalAi({ config, fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body); seen.push({ url: String(url), body });
    if (seen.length === 1) return geminiMsg([{ text: '생각', thought: true, thoughtSignature: 'c2ln' }, { functionCall: { id: 'fc_1', name: 'edit', args: memo } }]);
    assert.deepEqual(body.contents[1], { role: 'model', parts: [{ text: '생각', thought: true, thoughtSignature: 'c2ln' }, { functionCall: { id: 'fc_1', name: 'edit', args: memo } }] });
    const response = body.contents[2].parts[0].functionResponse;
    assert.equal(response.name, 'edit'); assert.equal(response.id, 'fc_1'); assert.ok(response.response.result && !response.response.error);
    return geminiMsg([{ functionCall: { id: 'fc_2', name: 'finish', args: { summary: '근거가 필요한 곳에 의견을 남겼습니다.' } } }]);
  } });
  service.personalAi.save(user, { provider: 'gemini', gateway: 'baze', model: 'fake-gemini', key: 'fake-api-key' });
  const done = await service.createRequest(docId, { kind: 'instruct', route: 'server', target: { ref: 's0/p0' }, instruction: '근거가 필요한 곳을 알려 줘' }, user);
  assert.equal(done.request.status, 'done', done.request.error); assert.equal(seen.length, 2);
  assert.equal(seen[0].url, 'https://api.baze.co/v1/gateway/gemini/v1beta/models/fake-gemini:streamGenerateContent?alt=sse');
  const declarations = seen[0].body.tools[0].functionDeclarations;
  assert.deepEqual(declarations.map(d => d.name).sort(), [...TOOL_PROFILES.api].sort());
  const schemas = JSON.stringify(declarations.map(d => d.parametersJsonSchema));
  assert.doesNotMatch(schemas, /"(oneOf|const|\$schema|minimum|maximum|minItems|maxItems|minLength|maxLength|pattern)"/);
  assert.equal(seen[0].body.generationConfig.responseMimeType, undefined, '구조화 출력(최종 JSON)이 없다');
  assert.equal(seen[0].body.generationConfig.responseJsonSchema, undefined);
  assert.match(seen[0].body.systemInstruction.parts[0].text, /read·ask·edit·finish/);
  assert.equal(done.comments.length, 1); assert.match(done.comments[0].text, /근거 자료를 확인해 주세요/);
});

test('도구 오류: 틀린 입력의 오류 글은 모델에 되돌리고, 취소·다시 요청 오류(isError)는 실행을 멈춘다', async () => {
  let reply = { isError: true, content: [{ type: 'text', text: '오류(NOT_FOUND): 문단 s0/p1 에서 「없는 글」을 찾지 못했습니다' }] };
  const context = await createApiToolContext({ docId: 'doc', requestId: 1, attempt: 1, assertCurrent: async () => {}, uploadFile() {}, requestStatus: async () => ({ status: 'working' }),
    listTools: async () => [{ name: 'edit', inputSchema: { type: 'object', properties: { doc_id: {}, request_id: {}, expected_attempt: {}, ops: {}, done: {} } } }],
    callTool: async () => reply });
  assert.equal(await context.call('edit', { ops: [] }), reply);
  assert.equal(context.finished, null, '틀린 입력은 요청을 끝내지 않는다');
  reply = { isError: true, content: [{ type: 'text', text: '오류(REQUEST_CLOSED): 이미 취소된 요청입니다' }] };
  await assert.rejects(context.call('edit', { ops: [{ op: 'memo', at: 's0/p1', text: 'x' }] }), { code: 'REQUEST_CLOSED' });
});

test('개인 API 실행기(Claude): 원격 MCP v3 도구를 tool_use 로 쓰고, 틀린 자리 오류 글을 모델이 받아 고친 뒤 edit(done) 으로 한 번만 저장', { timeout: 30000 }, async () => {
  const srv = await startServer(); let worker;
  try {
    const api = srv.api('a'), doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const route = `/api/docs/${doc.id}`; let round = 0, offered;
    const model = new AiProposer({ ai: { provider: 'anthropic', model: 'fake-claude', enabled: true } }, { key: 'fake-api-key', fetch: async (url, init) => {
      if (init.method === 'GET') return json({ data: [] });   // 실행기가 켤 때 읽는 모델 목록(과금 없음)
      const body = JSON.parse(init.body);
      assert.ok(!JSON.stringify(body).includes(srv.tokens.a), 'HWPX 토큰은 모델에 가지 않는다');
      if (++round === 1) { offered = body.tools.filter(tool => tool.input_schema).map(tool => tool.name); return claudeMsg([{ type: 'tool_use', id: 'toolu_00', name: 'edit', input: { ops: [{ op: 'insert', after: 's0/p99', text: '없는 자리' }] } }], 'tool_use'); }
      // v3 edit 는 틀린 op 를 영수증의 failed 로 알리고(아무것도 저장하지 않음) 모델이 고쳐 다시 낸다
      const failed = body.messages.at(-1).content[0];
      assert.equal(failed.tool_use_id, 'toolu_00'); assert.ok(!failed.is_error);
      const receipt = JSON.parse(failed.content[0].text);
      assert.deepEqual(receipt.saved, []); assert.match(receipt.failed[0].error, /오류\([A-Z_]+\): [^\n]*s0\/p99/, '실행기 경로도 오류 글을 그대로 되돌린다');
      return claudeMsg([{ type: 'tool_use', id: 'toolu_01', name: 'edit', input: { ops: [{ op: 'insert', after: 's0/p2', text: '넷째 문단을 더합니다.', reason: '추가' }], done: '문단 하나를 더했습니다.' } }], 'tool_use');
    } });
    worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai: model, log() {}, timing: { pollMs: 100 } });
    const request = (await api(`${route}/requests`, { method: 'POST', body: { kind: 'insert', target: { ref: 's0/p2' }, instruction: '문단을 하나 더해 줘', route: 'queue' } })).request;
    worker.start();
    const end = Date.now() + 20000;
    while (worker.stats().completed + worker.stats().failed < 1 && Date.now() < end) await new Promise(r => setTimeout(r, 25));
    assert.equal(worker.stats().failed, 0); assert.equal(worker.stats().completed, 1); assert.equal(round, 2);
    assert.deepEqual([...offered].sort(), [...TOOL_PROFILES.api].sort(), '요청 종류와 관계없이 api 프로필 전부 — 고르기는 모델');
    assert.equal((await api(`${route}/requests/${request.rid}`)).status, 'done');
    const proposals = (await api(`${route}/proposals`)).filter(p => p.rid === request.rid);
    assert.deepEqual(proposals.map(p => [p.type, p.text]), [['insert', '넷째 문단을 더합니다.']]);
  } finally { await worker?.stop(); await srv.stop(); }
});
