// 2026-12-09 사용자 결정: 모든 AI 길이 웹을 찾아 쓴다 — API 실행기(Claude Messages·OpenAI Responses·Gemini generateContent)는 제공자의
// 기본 제공 웹 도구를 MCP 도구와 함께 늘 싣는다. 실제 API 는 부르지 않는다(가짜 응답·가짜 SSE).
//  · 요청 꼴: Claude web_search/web_fetch(4.6 이후 모델 = 새 동적판 _20260318(거절되면 _20260209), 그 밖 = 기본판), OpenAI {type:'web_search'}, Gemini googleSearch·urlContext
//    + toolConfig.includeServerSideToolInvocations(AUTO 없음). MCP 도구가 없는 실행에는 싣지 않는다
//  · Claude: 서버 도구 블록(encrypted_content·인용)을 그대로 되돌림, pause_turn 은 사용자 글 없이 되돌려 잇고 다음 모델 차례와 한 차례로 합침,
//    SSE 의 server_tool_use 인수 조립, 첫 요청 거절 → 동적판 → 기본판 → 없음
//  · OpenAI: web_search_call 항목을 그대로 되돌림, 첫 요청 거절 → 웹 검색 빼기
//  · Gemini: toolCall·toolResponse(thoughtSignature) 부분을 그대로 되돌림, 첫 요청 거절 → 웹 도구 빼고 AUTO 로
//  · 웹 사용 수는 진단 기록(model.turn)의 web 에만 — 사용량(usage) 칸은 그대로
//   node --test tests/api_web_search.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { messageFromSse, geminiResponseFromSse } from '../server/api-messages-stream.js';
import { runMessagesAgent, withTailCache, dynamicWebModel, WEB_TOOLS } from '../server/api-messages-agent.js';
import { runResponsesAgent } from '../server/api-responses-agent.js';
import { runGeminiAgent } from '../server/api-gemini-agent.js';
import { withAiDebug } from '../server/ai-debug.js';

const SCHEMA = { type: 'object', properties: {} };
function fakeContext({ tools = ['edit', 'finish'] } = {}) {
  const executed = [];
  const toolContext = { surface: 'v3', tools: tools.map((name) => ({ name, description: '', parameters: SCHEMA })),
    call: async (name, args) => { executed.push([name, args]); if (name === 'finish' || args?.done) toolContext.finished = { status: 'done', tool: name }; return { content: [{ type: 'text', text: '{"ok":true}' }] }; } };
  return { toolContext, executed };
}
const REJECT = (who) => new Error(`${who} 오류 HTTP 400(키·모델·사용 한도를 확인하세요)`);

// ── Claude Messages ───────────────────────────────────────────────────────────
const START = { model: 'claude-opus-5-5', max_tokens: 64000, system: '지시', messages: [{ role: 'user', content: [{ type: 'text', text: '최신 경력개발 논문을 정리해 줘' }] }] };
const msg = (content, stop_reason, usage = {}) => ({ id: 'msg', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason, usage: { input_tokens: 10, output_tokens: 5, ...usage }, content });
const SEARCH_CALL = { type: 'server_tool_use', id: 'srvtoolu_01', name: 'web_search', input: { query: '경력개발 논문 2026' } };
const SEARCH_RESULT = { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_01', content: [{ type: 'web_search_result', url: 'https://example.org/paper', title: '논문', encrypted_content: 'ENC-PAGE-1', page_age: '2026-11-01' }] };
const CITED = { type: 'text', text: '최근 연구는 ...', citations: [{ type: 'web_search_result_location', url: 'https://example.org/paper', title: '논문', encrypted_index: 'ENC-IDX', cited_text: '...' }] };
const THINK = { type: 'thinking', thinking: '', signature: 'SIG-1' };
const webTypes = (body) => (body.tools || []).filter((t) => !t.input_schema).map((t) => t.type);

test('Claude: 웹 도구 판 고르기 — 4.6 이후 모델은 동적판, 그 밖은 기본판(날짜 꼬리·접두어가 붙어도)', () => {
  for (const m of ['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-6-20260115', 'claude-sonnet-5-5', 'claude-sonnet-4-6', 'claude-fable-5-2', 'claude-mythos-5-1', 'us.anthropic.claude-sonnet-5', 'anthropic/claude-opus-4-7'])
    assert.equal(dynamicWebModel(m), true, m);
  for (const m of ['claude-haiku-4-5', 'claude-haiku-5-5', 'claude-opus-4-5', 'claude-sonnet-4-5', 'claude-opus-4-1', 'fake-claude', '', undefined])
    assert.equal(dynamicWebModel(m), false, String(m));
  assert.deepEqual(WEB_TOOLS.lean, [{ type: 'web_search_20260318', name: 'web_search' }, { type: 'web_fetch_20260318', name: 'web_fetch', response_inclusion: 'excluded' }],
    '다 쓴 읽기 결과만 응답에서 뺀다 — 검색 결과를 빼면 다음 요청의 web_fetch 가 그 주소를 못 연다');
  assert.deepEqual(WEB_TOOLS.dynamic.map((t) => [t.type, t.name]), [['web_search_20260209', 'web_search'], ['web_fetch_20260209', 'web_fetch']]);
  assert.deepEqual(WEB_TOOLS.basic.map((t) => [t.type, t.name]), [['web_search_20250305', 'web_search'], ['web_fetch_20250910', 'web_fetch']]);
});

test('Claude: 웹 도구를 MCP 도구 뒤에 싣고(beta 머리글 없음), 서버 도구 블록·인용·생각 블록을 받은 그대로 되돌린다', async () => {
  const bodies = [], headers = [];
  const queue = [
    msg([THINK, SEARCH_CALL, SEARCH_RESULT, CITED, { type: 'tool_use', id: 'toolu_1', name: 'edit', input: { ops: [] } }], 'tool_use', { server_tool_use: { web_search_requests: 1 } }),
    msg([{ type: 'tool_use', id: 'toolu_2', name: 'finish', input: { summary: '끝' } }], 'tool_use'),
  ];
  const ai = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body, h) => { bodies.push(structuredClone(body)); headers.push(h); return queue.shift(); } };
  const { toolContext, executed } = fakeContext();
  const done = await runMessagesAgent(ai, {}, structuredClone(START), { toolContext });
  assert.equal(done.finished.tool, 'finish'); assert.deepEqual(executed.map((x) => x[0]), ['edit', 'finish']);
  assert.deepEqual(bodies[0].tools.map((t) => t.name), ['edit', 'finish', 'web_search', 'web_fetch'], '웹 도구는 MCP 도구 뒤 — 캐시 앞부분이 차례마다 같다');
  assert.deepEqual(webTypes(bodies[0]), ['web_search_20260318', 'web_fetch_20260318']);
  assert.deepEqual(bodies[0].tools.slice(2).map((t) => t.response_inclusion), [undefined, 'excluded']);
  assert.ok(bodies[0].tools.slice(2).every((t) => !t.cache_control), '웹 도구 정의에는 캐시 표지를 붙이지 않는다');
  assert.equal(headers[0]['anthropic-beta'], undefined, '웹 도구에는 beta 머리글이 필요 없다');
  // 둘째 요청: 모델 차례가 블록 하나 바뀌지 않고 되돌아온다(암호화된 내용·인용 색인 포함), 그 뒤 우리 도구 결과 + 대화 끝 캐시 표지
  const [assistant, results] = bodies[1].messages.slice(-2);
  assert.deepEqual(assistant, { role: 'assistant', content: [THINK, SEARCH_CALL, SEARCH_RESULT, CITED, { type: 'tool_use', id: 'toolu_1', name: 'edit', input: { ops: [] } }] });
  assert.deepEqual(results.content.map((b) => [b.type, b.tool_use_id]), [['tool_result', 'toolu_1']]);
  assert.deepEqual(results.content.at(-1).cache_control, { type: 'ephemeral' });
  const marks = JSON.stringify(bodies[1]).match(/"cache_control"/g) || [];
  assert.ok(marks.length <= 4, `캐시 표지는 4개까지(${marks.length})`);
  assert.deepEqual(webTypes(bodies[1]), ['web_search_20260318', 'web_fetch_20260318'], '도구 목록은 실행 내내 같다');
  // 모르는 모델 → 기본판
  const basic = []; const ai2 = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => { basic.push(webTypes(body)); return msg([{ type: 'tool_use', id: 't', name: 'finish', input: {} }], 'tool_use'); } };
  await runMessagesAgent(ai2, {}, { ...structuredClone(START), model: 'claude-haiku-4-5' }, { toolContext: fakeContext().toolContext });
  assert.deepEqual(basic, [['web_search_20250305', 'web_fetch_20250910']]);
});

test('Claude: pause_turn — 사용자 글 없이 멈춘 차례를 되돌려 잇고, 이어진 차례는 같은 모델 차례로 합친다(캐시 표지는 사용자 차례에만)', async () => {
  const bodies = [];
  const paused = [THINK, SEARCH_CALL, SEARCH_RESULT, { type: 'server_tool_use', id: 'srvtoolu_02', name: 'web_fetch', input: { url: 'https://example.org/paper' } }];
  const queue = [
    msg(paused, 'pause_turn', { server_tool_use: { web_search_requests: 1 } }),
    msg([{ type: 'web_fetch_tool_result', tool_use_id: 'srvtoolu_02', content: { type: 'web_fetch_result', url: 'https://example.org/paper', content: { type: 'document', source: { type: 'text', media_type: 'text/plain', data: '본문' } } } },
      CITED, { type: 'tool_use', id: 'toolu_1', name: 'edit', input: { ops: [] } }], 'tool_use', { server_tool_use: { web_fetch_requests: 1 } }),
    msg([{ type: 'tool_use', id: 'toolu_2', name: 'finish', input: { summary: '끝' } }], 'tool_use'),
  ];
  const ai = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => { bodies.push(structuredClone(body)); return queue.shift(); } };
  const { toolContext, executed } = fakeContext();
  const done = await runMessagesAgent(ai, {}, structuredClone(START), { toolContext });
  assert.equal(done.finished.tool, 'finish'); assert.deepEqual(executed.map((x) => x[0]), ['edit', 'finish']);
  assert.equal(done.usage.modelCalls, 3, '멈춘 차례도 모델 호출 한 번');
  // 둘째 요청: [첫 사용자 글, 멈춘 모델 차례] — '계속하라'는 사용자 글이 없다
  assert.deepEqual(bodies[1].messages.map((m) => m.role), ['user', 'assistant']);
  assert.deepEqual(bodies[1].messages[1].content, paused, '멈춘 차례를 그대로');
  assert.ok(!JSON.stringify(bodies[1].messages[1]).includes('cache_control'), '모델 차례 블록에는 캐시 표지를 붙이지 않는다');
  // 셋째 요청: 멈춘 차례 + 이어진 차례가 모델 차례 하나로(tool_use 와 그 결과가 바로 이어진다)
  assert.deepEqual(bodies[2].messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.deepEqual(bodies[2].messages[1].content.map((b) => b.type), ['thinking', 'server_tool_use', 'web_search_tool_result', 'server_tool_use', 'web_fetch_tool_result', 'text', 'tool_use']);
  assert.equal(bodies[2].messages[2].content[0].tool_use_id, 'toolu_1');
  // 대화 끝 캐시 표지: 멈춘 차례 뒤에도 가장 최근 사용자 차례의 끝 블록에 옮겨 붙인다
  const tailed = withTailCache([{ role: 'user', content: [{ type: 'text', text: 'a' }] }, { role: 'assistant', content: [{ type: 'text', text: 'b' }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'r' }] }] }, { role: 'assistant', content: paused }]);
  assert.deepEqual(tailed[2].content[0].cache_control, { type: 'ephemeral' }); assert.ok(!JSON.stringify(tailed[3]).includes('cache_control'));
});

test('Claude: 길이 한도로 끊긴 차례 — 결과 없이 끊긴 서버 도구 호출은 빼고 결과가 온 것·생각 블록은 그대로', async () => {
  const bodies = [];
  const queue = [
    msg([THINK, SEARCH_CALL, SEARCH_RESULT, { type: 'server_tool_use', id: 'srvtoolu_cut', name: 'web_search', input: {} }], 'max_tokens'),
    msg([{ type: 'tool_use', id: 'toolu_2', name: 'finish', input: { summary: '끝' } }], 'tool_use'),
  ];
  const ai = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => { bodies.push(structuredClone(body)); return queue.shift(); } };
  await runMessagesAgent(ai, {}, structuredClone(START), { toolContext: fakeContext().toolContext });
  const [assistant, user] = bodies[1].messages.slice(-2);
  assert.deepEqual(assistant.content, [THINK, SEARCH_CALL, SEARCH_RESULT]);
  assert.equal(user.role, 'user'); assert.equal(user.content[0].type, 'text');
});

test('Claude SSE 조립: server_tool_use 인수(input_json_delta)·결과 블록·인용 조각·서버 도구 사용 수를 받은 그대로 조립한다', async () => {
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const sse = ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 9, output_tokens: 1 } } })
    + ev('content_block_start', { index: 0, content_block: { type: 'server_tool_use', id: 'srvtoolu_01', name: 'web_search', input: {} } })
    + ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"경력' } })
    + ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '개발 논문 2026"}' } })
    + ev('content_block_stop', { index: 0 })
    + ev('content_block_start', { index: 1, content_block: SEARCH_RESULT }) + ev('content_block_stop', { index: 1 })
    + ev('content_block_start', { index: 2, content_block: { type: 'text', text: '', citations: [] } })
    + ev('content_block_delta', { index: 2, delta: { type: 'citations_delta', citation: CITED.citations[0] } })
    + ev('content_block_delta', { index: 2, delta: { type: 'text_delta', text: '최근 연구는 ...' } })
    + ev('content_block_stop', { index: 2 })
    + ev('content_block_start', { index: 3, content_block: { type: 'tool_use', id: 'toolu_9', name: 'finish', input: {} } })
    + ev('content_block_delta', { index: 3, delta: { type: 'input_json_delta', partial_json: '{"summary":"끝"}' } })
    + ev('content_block_stop', { index: 3 })
    + ev('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 40, server_tool_use: { web_search_requests: 1 } } }) + ev('message_stop', {});
  const m = messageFromSse(sse);
  assert.deepEqual(m.content, [SEARCH_CALL, SEARCH_RESULT, CITED, { type: 'tool_use', id: 'toolu_9', name: 'finish', input: { summary: '끝' } }]);
  assert.deepEqual(m.cutInputs, []); assert.deepEqual(m.usage.server_tool_use, { web_search_requests: 1 });
  // 어댑터까지: 웹 사용 수는 진단 기록(model.turn)의 web 에만, 사용량(usage)에는 새 칸이 없다
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-web-debug-'));
  try {
    const ai = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async () => messageFromSse(sse) };
    const done = await withAiDebug({ directory: dir, context: { docId: 'doc', requestId: 1 } }, () => runMessagesAgent(ai, {}, structuredClone(START), { toolContext: fakeContext().toolContext }));
    assert.deepEqual(done.usage, { input: 9, output: 40, modelCalls: 1, toolCalls: 1 });
    assert.deepEqual(turnRecords(dir).map((t) => t.web), [{ search: 1 }]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/** 진단 기록 폴더의 model.turn 기록들(차례 순) */
function turnRecords(dir) {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/-model\.turn\.json$/.test(e.name)) out.push(p); } };
  walk(dir);
  return out.sort().map((p) => JSON.parse(fs.readFileSync(p, 'utf8')));
}

test('Claude: 첫 요청이 거절되면 웹 도구를 새 동적판 → 동적판 → 기본판 → 없음 차례로 낮추고 그 실행 내내 그 판으로 간다', async () => {
  const sent = [];
  // 동적판·기본판 웹 도구를 모두 거절하는 서버(예: 조직에서 웹 도구를 끈 키)
  const ai = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => {
    sent.push(webTypes(body).join(',') || '-');
    if (webTypes(body).length) throw REJECT('Claude');
    return sent.filter((x) => x === '-').length < 2 ? msg([{ type: 'tool_use', id: `t${sent.length}`, name: 'edit', input: { ops: [] } }], 'tool_use') : msg([{ type: 'tool_use', id: 'tf', name: 'finish', input: {} }], 'tool_use');
  } };
  const { toolContext, executed } = fakeContext();
  const done = await runMessagesAgent(ai, {}, structuredClone(START), { toolContext });
  assert.equal(done.finished.tool, 'finish'); assert.deepEqual(executed.map((x) => x[0]), ['edit', 'finish']);
  assert.deepEqual(sent, ['web_search_20260318,web_fetch_20260318', 'web_search_20260209,web_fetch_20260209', 'web_search_20250305,web_fetch_20250910', '-', '-'], '한 단계씩 낮추고, 받은 뒤로는 바꾸지 않는다');
  // 새 동적판만 모르는 서버 → 앞 동적판으로 이어 간다(response_inclusion 칸도 싣지 않는다)
  const sent0 = [];
  const ai0 = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => {
    sent0.push([webTypes(body)[1], 'response_inclusion' in body.tools.at(-1)]);
    if (webTypes(body).includes('web_fetch_20260318')) throw REJECT('Claude');
    return msg([{ type: 'tool_use', id: 'tf', name: 'finish', input: {} }], 'tool_use');
  } };
  await runMessagesAgent(ai0, {}, structuredClone(START), { toolContext: fakeContext().toolContext });
  assert.deepEqual(sent0, [['web_fetch_20260318', true], ['web_fetch_20260209', false]]);
  // 동적판을 모두 거절 → 기본판으로 이어 간다
  const sent2 = [];
  const ai2 = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => {
    sent2.push(webTypes(body)[0] || '-');
    if (/_2026/.test(webTypes(body)[0])) throw REJECT('Claude');
    return msg([{ type: 'tool_use', id: 'tf', name: 'finish', input: {} }], 'tool_use');
  } };
  await runMessagesAgent(ai2, {}, structuredClone(START), { toolContext: fakeContext().toolContext });
  assert.deepEqual(sent2, ['web_search_20260318', 'web_search_20260209', 'web_search_20250305']);
  // 대화가 쌓인 뒤(둘째 요청부터)의 거절에는 도구 목록을 바꾸지 않는다 — 생각 블록이 무효가 된다
  let n = 0; const seen = [];
  const ai3 = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => {
    n += 1; seen.push(webTypes(body).length);
    if (n === 1) return msg([{ type: 'tool_use', id: 't1', name: 'edit', input: { ops: [] } }], 'tool_use');
    throw REJECT('Claude');
  } };
  await assert.rejects(runMessagesAgent(ai3, {}, structuredClone(START), { toolContext: fakeContext().toolContext }), { code: 'API_TOOLS_UNAVAILABLE' });
  assert.ok(seen.every((x) => x === 2), `웹 도구를 그대로 둔다(${seen})`);
});

test('Claude·OpenAI·Gemini: MCP 도구가 없는 실행에는 웹 도구도 싣지 않는다', async () => {
  const ctx = () => { const c = fakeContext({ tools: [] }).toolContext; return c; };
  let body;
  await assert.rejects(runMessagesAgent({ cfg: { model: 'x' }, key: 'k', _messagesRequest: async (u, b) => { body = b; return msg([{ type: 'text', text: '글' }], 'end_turn'); } }, {}, structuredClone(START), { toolContext: ctx() }), { code: 'API_MCP_INCOMPLETE' });
  assert.equal(body.tools, undefined);
  await assert.rejects(runResponsesAgent({ cfg: { model: 'x', workspace: 'mcp' }, baseUrl: 'https://api.example/v1', key: 'k', _responsesRequest: async (u, b) => { body = b; return { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '글' }] }] }; } },
    {}, { model: 'x', instructions: '지시', input: [{ role: 'user', content: '시작' }], max_output_tokens: 64000 }, { toolContext: ctx() }), { code: 'API_MCP_INCOMPLETE' });
  assert.equal(body.tools, undefined);
  await assert.rejects(runGeminiAgent({ cfg: { model: 'g' }, baseUrl: 'https://api.example/v1beta', key: 'k', _authHeaders: (h) => h, _geminiStreamRequest: async (u, b) => { body = b; return { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: '글' }] } }] }; } },
    {}, { model: 'g', system: '지시', contents: [{ role: 'user', parts: [{ text: '시작' }] }], generationConfig: { maxOutputTokens: 64000 } }, { toolContext: ctx() }), { code: 'API_MCP_INCOMPLETE' });
  assert.equal(body.tools, undefined); assert.equal(body.toolConfig, undefined);
});

// ── OpenAI Responses ──────────────────────────────────────────────────────────
const OAI_START = { model: 'gpt-6.2-sol', store: false, instructions: '지시', input: [{ role: 'user', content: [{ type: 'input_text', text: '최신 논문을 정리해 줘' }] }], max_output_tokens: 64000 };
const REASONING = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC-REASON' };
const WS_CALL = { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', query: '경력개발 논문 2026' } };
const WS_OPEN = { type: 'web_search_call', id: 'ws_2', status: 'completed', action: { type: 'open_page', url: 'https://example.org/paper' } };

test('OpenAI: {type:"web_search"} 를 함수 도구와 함께 싣고 web_search_call·추론 항목을 받은 그대로 되돌린다', async () => {
  const bodies = [];
  const queue = [
    { status: 'completed', model: 'gpt-6.2-sol', usage: { input_tokens: 10, output_tokens: 5 }, output: [REASONING, WS_CALL, WS_OPEN, { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'edit', arguments: '{"ops":[]}' }] },
    { status: 'completed', model: 'gpt-6.2-sol', usage: { input_tokens: 10, output_tokens: 5 }, output: [{ type: 'function_call', id: 'fc_2', call_id: 'call_2', name: 'finish', arguments: '{"summary":"끝"}' }] },
  ];
  const ai = { cfg: { model: 'gpt-6.2-sol', workspace: 'mcp' }, baseUrl: 'https://api.example/v1', key: 'k', _responsesRequest: async (u, b) => { bodies.push(structuredClone(b)); return queue.shift(); } };
  const { toolContext, executed } = fakeContext();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-web-debug-'));
  try {
    const done = await withAiDebug({ directory: dir, context: { docId: 'doc', requestId: 2 } }, () => runResponsesAgent(ai, {}, structuredClone(OAI_START), { toolContext }));
    assert.equal(done.finished.tool, 'finish'); assert.deepEqual(executed.map((x) => x[0]), ['edit', 'finish']);
    assert.deepEqual(turnRecords(dir).map((t) => t.web), [{ search: 2 }, undefined], '웹 검색 호출 수는 진단 기록에만');
    assert.deepEqual(Object.keys(done.usage).sort(), ['input', 'modelCalls', 'output', 'toolCalls']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(bodies[0].tools.map((t) => t.type), ['function', 'function', 'web_search']);
  assert.equal(bodies[0].parallel_tool_calls, true); assert.deepEqual(bodies[0].include, ['reasoning.encrypted_content']); assert.equal(bodies[0].store, false);
  assert.deepEqual(bodies[1].input.slice(1), [REASONING, WS_CALL, WS_OPEN, { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'edit', arguments: '{"ops":[]}' },
    { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' }], '항목 그대로(id·status·action) + 함수 결과');
  // hosted 작업공간이면 code_interpreter 와 함께
  const hostedBodies = [];
  const hosted = { cfg: { model: 'x', workspace: 'hosted' }, baseUrl: 'https://api.example/v1', key: 'k', _responsesRequest: async (u, b) => { hostedBodies.push(b); return { status: 'completed', output: [{ type: 'function_call', call_id: 'c', name: 'finish', arguments: '{}' }] }; } };
  await runResponsesAgent(hosted, {}, structuredClone(OAI_START), { toolContext: fakeContext().toolContext });
  assert.deepEqual(hostedBodies[0].tools.map((t) => t.type), ['function', 'function', 'code_interpreter', 'web_search']);
});

test('OpenAI: 첫 요청이 거절되면(추론 강도 minimal·게이트웨이 등) 웹 검색을 빼고 다시, 그 뒤로는 바꾸지 않는다', async () => {
  const sent = [];
  const ai = { cfg: { model: 'x', workspace: 'mcp' }, baseUrl: 'https://api.example/v1', key: 'k', _responsesRequest: async (u, b) => {
    const web = (b.tools || []).some((t) => t.type === 'web_search'); sent.push(web);
    if (web) throw REJECT('OpenAI');
    return sent.length < 3 ? { status: 'completed', output: [{ type: 'function_call', call_id: `c${sent.length}`, name: 'edit', arguments: '{"ops":[]}' }] } : { status: 'completed', output: [{ type: 'function_call', call_id: 'cf', name: 'finish', arguments: '{}' }] };
  } };
  const { toolContext, executed } = fakeContext();
  const done = await runResponsesAgent(ai, {}, { ...structuredClone(OAI_START), reasoning: { effort: 'minimal' } }, { toolContext });
  assert.equal(done.finished.tool, 'finish'); assert.deepEqual(executed.map((x) => x[0]), ['edit', 'finish']);
  assert.deepEqual(sent, [true, false, false]);
});

// ── Gemini ────────────────────────────────────────────────────────────────────
const GEM_START = { model: 'gemini-3.5-pro', system: '지시', contents: [{ role: 'user', parts: [{ text: '최신 논문을 정리해 줘' }] }], generationConfig: { maxOutputTokens: 64000, thinkingConfig: { thinkingLevel: 'high' } } };
const G_TOOLCALL = { toolCall: { toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['경력개발 논문 2026'] }, id: 'tc_1' }, thoughtSignature: 'GSIG-1' };
const G_TOOLRESP = { toolResponse: { toolType: 'GOOGLE_SEARCH_WEB', response: { search_suggestions: '...' }, id: 'tc_1' }, thoughtSignature: 'GSIG-2' };
const G_URLCALL = { toolCall: { toolType: 'URL_CONTEXT', args: { urls: ['https://example.org/paper'] }, id: 'tc_2' } };

test('Gemini: googleSearch·urlContext 를 함수 선언 뒤에 싣고 includeServerSideToolInvocations(AUTO 없음), 서버 쪽 도구 부분을 그대로 되돌린다', async () => {
  const bodies = [];
  const queue = [
    { modelVersion: 'gemini-3.5-pro', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
      candidates: [{ finishReason: 'STOP', groundingMetadata: { webSearchQueries: ['경력개발 논문 2026'] },
        content: { role: 'model', parts: [G_TOOLCALL, G_TOOLRESP, G_URLCALL, { text: '찾았습니다' }, { functionCall: { id: 'fc_1', name: 'edit', args: { ops: [] } }, thoughtSignature: 'GSIG-3' }] } }] },
    { modelVersion: 'gemini-3.5-pro', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
      candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { id: 'fc_2', name: 'finish', args: { summary: '끝' } } }] } }] },
  ];
  const ai = { cfg: { model: 'g' }, baseUrl: 'https://api.example/v1beta', key: 'k', _authHeaders: (h) => h, _geminiStreamRequest: async (u, b) => { bodies.push(structuredClone(b)); return queue.shift(); } };
  const { toolContext, executed } = fakeContext();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-web-debug-'));
  try {
    const done = await withAiDebug({ directory: dir, context: { docId: 'doc', requestId: 3 } }, () => runGeminiAgent(ai, {}, structuredClone(GEM_START), { toolContext }));
    assert.equal(done.finished.tool, 'finish'); assert.deepEqual(executed.map((x) => x[0]), ['edit', 'finish']);
    assert.deepEqual(turnRecords(dir).map((t) => t.web), [{ search: 1, fetch: 1 }, undefined]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(bodies[0].tools[0].functionDeclarations.map((d) => d.name), ['edit', 'finish'], 'tools[0] 은 늘 함수 선언');
  assert.deepEqual(bodies[0].tools.slice(1), [{ googleSearch: {} }, { urlContext: {} }]);
  assert.deepEqual(bodies[0].toolConfig, { includeServerSideToolInvocations: true }, '함께 쓰는 꼴에서는 AUTO 를 보내지 않는다(기본 VALIDATED)');
  assert.deepEqual(bodies[0].generationConfig.thinkingConfig, { thinkingLevel: 'high' });
  const [model, reply] = bodies[1].contents.slice(-2);
  assert.deepEqual(model, { role: 'model', parts: [G_TOOLCALL, G_TOOLRESP, G_URLCALL, { text: '찾았습니다' }, { functionCall: { id: 'fc_1', name: 'edit', args: { ops: [] } }, thoughtSignature: 'GSIG-3' }] }, '서명째 그대로');
  assert.deepEqual(reply.parts.map((p) => p.functionResponse?.id), ['fc_1'], '함수 결과만 답한다(서버 쪽 도구는 서버가 답했다)');
});

test('Gemini SSE 조립: toolCall·toolResponse 부분과 groundingMetadata 를 보존한다', () => {
  const sse = [
    'data: ' + JSON.stringify({ modelVersion: 'gemini-3.5-pro', candidates: [{ content: { role: 'model', parts: [G_TOOLCALL] } }] }),
    'data: ' + JSON.stringify({ candidates: [{ content: { role: 'model', parts: [G_TOOLRESP, { text: '근거: ' }] } }] }),
    'data: ' + JSON.stringify({ candidates: [{ finishReason: 'STOP', groundingMetadata: { webSearchQueries: ['q'] }, content: { role: 'model', parts: [{ text: '논문 셋' }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4 } }),
  ].join('\n\n') + '\n\n';
  const r = geminiResponseFromSse(sse);
  assert.deepEqual(r.candidates[0].content.parts, [G_TOOLCALL, G_TOOLRESP, { text: '근거: 논문 셋' }]);
  assert.deepEqual(r.candidates[0].groundingMetadata, { webSearchQueries: ['q'] });
});

test('Gemini: 첫 요청이 거절되면 웹 도구를 빼고(AUTO 로 되돌림) 다시 — Gemini 3 이전처럼 함께 쓰기를 받지 않는 모델', async () => {
  const sent = [];
  const ai = { cfg: { model: 'g' }, baseUrl: 'https://api.example/v1beta', key: 'k', _authHeaders: (h) => h, _geminiStreamRequest: async (u, b) => {
    const web = b.tools.length > 1; sent.push([web, !!b.generationConfig.thinkingConfig, JSON.stringify(b.toolConfig)]);
    if (web) throw REJECT('Gemini');
    return { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { id: 'f', name: 'finish', args: {} } }] } }] };
  } };
  const done = await runGeminiAgent(ai, {}, { ...structuredClone(GEM_START), model: 'gemini-2.5-pro' }, { toolContext: fakeContext().toolContext });
  assert.equal(done.finished.tool, 'finish');
  assert.deepEqual(sent, [[true, true, '{"includeServerSideToolInvocations":true}'], [false, true, '{"functionCallingConfig":{"mode":"AUTO"}}']], '생각 설정은 지키고 웹 도구만 뺀다');
});
