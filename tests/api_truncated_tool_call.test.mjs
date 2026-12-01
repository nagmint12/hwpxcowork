// 응답 길이 한도로 끊긴 도구 호출(2026-11-30): 끊긴 차례는 생각·추론 항목째 모델 자리로 되돌리고, 끊긴 호출에는 실행하지 않았다는 오류 결과로 답한다.
// 예전에는 끊긴 응답 전체를 JSON 글로 사용자 글에 붙여 생각 블록 signature·암호화된 추론이 평문으로 들어갔고,
// 운영 요청 하나가 다음 호출에서 Anthropic API 의 refusal(reasoning_extraction)로 끝났다. 유료 API 는 부르지 않는다(가짜 _jsonRequest).
import test from 'node:test';
import assert from 'node:assert/strict';
import { runResponsesAgent } from '../server/api-responses-agent.js';
import { runMessagesAgent } from '../server/api-messages-agent.js';
import { runGeminiAgent } from '../server/api-gemini-agent.js';

const SECRET = 'SECRET-REASONING-BLOB-0123456789';
const usage = { input_tokens: 10, output_tokens: 10 };

const replies = {
  openai: [
    { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage, output: [
      { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: SECRET },
      { type: 'function_call', id: 'fc_1', call_id: 'call_cut', name: 'edit', arguments: '{"ops":[{"op":"replace","with":"끊긴' },
    ] },
    { status: 'completed', usage, output: [{ type: 'function_call', id: 'fc_2', call_id: 'call_fin', name: 'finish', arguments: '{"summary":"끝"}' }] },
  ],
  anthropic: [
    { id: 'msg_1', type: 'message', role: 'assistant', stop_reason: 'max_tokens', usage, content: [
      { type: 'thinking', thinking: '', signature: SECRET },
      { type: 'tool_use', id: 'toolu_cut', name: 'edit', input: {} },
    ] },
    { id: 'msg_2', type: 'message', role: 'assistant', stop_reason: 'tool_use', usage, content: [{ type: 'tool_use', id: 'toolu_fin', name: 'finish', input: { summary: '끝' } }] },
  ],
  gemini: [
    { candidates: [{ finishReason: 'MAX_TOKENS', content: { role: 'model', parts: [
      { text: '생각 요약', thought: true },
      { functionCall: { name: 'edit', args: {} }, thoughtSignature: SECRET },
    ] } }] },
    { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { name: 'finish', args: { summary: '끝' } } }] } }] },
  ],
};

// 사람(user) 자리의 글만 모은다 — 도구 결과는 따로 본다
const userTexts = (provider, body) => provider === 'openai'
  ? body.input.filter(i => i.role === 'user').map(i => typeof i.content === 'string' ? i.content : JSON.stringify(i.content))
  : provider === 'anthropic'
    ? body.messages.filter(m => m.role === 'user').flatMap(m => m.content.filter(c => c.type === 'text').map(c => c.text))
    : body.contents.filter(c => c.role === 'user').flatMap(c => c.parts.filter(p => typeof p.text === 'string').map(p => p.text));

for (const provider of ['openai', 'anthropic', 'gemini']) test(`${provider}: 끊긴 도구 호출은 생각·추론을 사용자 글에 싣지 않고 오류 결과로 답한다`, async () => {
  const bodies = [], executed = [], queue = structuredClone(replies[provider]);
  const ai = { cfg: { model: 'fake' }, key: 'fake', baseUrl: 'https://fake.invalid', _authHeaders: x => x,
    _jsonRequest: async (url, body) => { bodies.push(structuredClone(body)); return queue.shift(); } };
  const schema = { type: 'object', properties: {} };
  const toolContext = { surface: 'v3', tools: [{ name: 'edit', description: '', parameters: schema }, { name: 'finish', description: '', parameters: schema }],
    call: async name => { executed.push(name); if (name === 'finish') toolContext.finished = { status: 'done', tool: 'finish' }; return { content: [{ type: 'text', text: '{"ok":true}' }] }; } };
  const options = { toolContext, allowHosted: false };
  const done = provider === 'openai' ? await runResponsesAgent(ai, {}, { instructions: '지시', input: [{ role: 'user', content: '시작' }] }, options)
    : provider === 'anthropic' ? await runMessagesAgent(ai, {}, { model: 'fake', max_tokens: 100, system: '지시', messages: [{ role: 'user', content: [{ type: 'text', text: '시작' }] }] }, options)
      : await runGeminiAgent(ai, {}, { model: 'fake', system: '지시', contents: [{ role: 'user', parts: [{ text: '시작' }] }], generationConfig: {} }, options);

  assert.equal(bodies.length, 2);
  assert.deepEqual(executed, ['finish'], '끊긴 edit 는 실행하지 않는다');
  assert.equal(done.finished?.tool, 'finish');
  assert.equal(done.usage.modelCalls, 2);
  const second = bodies[1];
  for (const text of userTexts(provider, second)) {
    assert.ok(!text.includes(SECRET), '생각·추론 원문이 사용자 글에 들어가면 안 된다');
    assert.doesNotMatch(text, /중단된 도구 응답/);
  }
  if (provider === 'openai') {
    const reasoning = second.input.find(i => i.type === 'reasoning');
    assert.equal(reasoning.encrypted_content, SECRET, '추론 항목은 바꾸지 않고 되돌린다');
    const call = second.input.find(i => i.type === 'function_call' && i.call_id === 'call_cut');
    assert.equal(call.arguments, '{}');
    assert.ok(second.input.indexOf(reasoning) < second.input.indexOf(call));
    const out = second.input.find(i => i.type === 'function_call_output' && i.call_id === 'call_cut');
    assert.match(out.output, /OUTPUT_LIMIT/);
  } else if (provider === 'anthropic') {
    const at = second.messages.findIndex(m => m.role === 'assistant');
    assert.deepEqual(second.messages[at].content, replies.anthropic[0].content, '생각 블록·끊긴 호출은 assistant 자리에 그대로');
    const result = second.messages[at + 1].content;
    assert.equal(result.length, 1);
    assert.equal(result[0].type, 'tool_result'); assert.equal(result[0].tool_use_id, 'toolu_cut'); assert.equal(result[0].is_error, true);
    assert.match(result[0].content[0].text, /OUTPUT_LIMIT/);
  } else {
    const at = second.contents.findIndex(c => c.role === 'model');
    assert.deepEqual(second.contents[at].parts, replies.gemini[0].candidates[0].content.parts, '생각 서명이 붙은 부분까지 model 자리에 그대로');
    const parts = second.contents[at + 1].parts;
    assert.equal(parts.length, 1);
    assert.equal(parts[0].functionResponse.name, 'edit');
    assert.match(parts[0].functionResponse.response.error, /OUTPUT_LIMIT/);
  }
});

test('anthropic: id 없는 도구 호출 조각은 버리고 생각만 남은 차례는 이어쓰기 글로 잇는다', async () => {
  const bodies = [];
  const queue = [
    { id: 'msg_1', type: 'message', role: 'assistant', stop_reason: 'max_tokens', usage, content: [{ type: 'thinking', thinking: '', signature: SECRET }, { type: 'tool_use', name: 'edit', input: {} }] },
    { id: 'msg_2', type: 'message', role: 'assistant', stop_reason: 'tool_use', usage, content: [{ type: 'tool_use', id: 'toolu_fin', name: 'finish', input: {} }] },
  ];
  const ai = { cfg: { model: 'fake' }, key: 'fake', _jsonRequest: async (url, body) => { bodies.push(structuredClone(body)); return queue.shift(); } };
  const toolContext = { surface: 'v3', tools: [{ name: 'finish', parameters: { type: 'object', properties: {} } }],
    call: async () => { toolContext.finished = { status: 'done', tool: 'finish' }; return { content: [{ type: 'text', text: 'ok' }] }; } };
  await runMessagesAgent(ai, {}, { model: 'fake', max_tokens: 100, system: '지시', messages: [{ role: 'user', content: [{ type: 'text', text: '시작' }] }] }, { toolContext });
  const msgs = bodies[1].messages;
  assert.deepEqual(msgs.at(-2), { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: SECRET }] });
  assert.equal(msgs.at(-1).role, 'user'); assert.equal(msgs.at(-1).content[0].type, 'text');
  assert.ok(!msgs.at(-1).content[0].text.includes(SECRET));
});
