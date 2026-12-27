// Claude Messages API 실행기의 스트리밍·응답 길이 한도·대화 캐시(2026-12-01 — artifacts/mcp-token-perf-20261201/REPORT.md). 실제 API 는 부르지 않는다(가짜 fetch).
//  · 순수: SSE 조립(글·생각 signature·도구 인수 조각·끊긴 인수·usage·오류·모르는 블록), 모델별 응답 한도, 대화 끝 캐시 표지
//  · 서버 AI(서버에 등록한 개인 키): 스트리밍으로 보내고 받으며, 응답 한도 64,000·지침의 한도 줄, 요청마다 대화 끝에 캐시 표지를 옮겨 붙인다(쌓이지 않는다)
//  · 어댑터: 큰 한도를 거절(400)하면 예전 한도로 한 번 다시, 긴 생성 도중 요청이 취소되면 받던 응답을 끊는다, 끊긴 도구 인수는 실행하지 않는다
//   node --test tests/api_messages_stream.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { messageFromSse, responseFromSse, geminiResponseFromSse, sseEvents } from '../server/api-messages-stream.js';
import { runMessagesAgent, withTailCache } from '../server/api-messages-agent.js';
import { runResponsesAgent } from '../server/api-responses-agent.js';
import { runGeminiAgent } from '../server/api-gemini-agent.js';
import { apiMaxTokens, claudeMaxTokens, geminiThinkingConfig, LEGACY_MAX_TOKENS } from '../server/ai.js';
import { outputLimitNote } from '../server/editor-instructions.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { createPersonalAi } from '../server/personal-ai.js';
import { fixture } from './helpers/server.mjs';

const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const chunks = (s, n) => { const out = []; for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n)); return out.length ? out : ['']; };
/** 비스트리밍 꼴 메시지 → API 가 보내는 것과 같은 SSE 글(도구 인수·글·생각은 조각으로) */
function sseOf(message, { cutInputAt = null, stop = true } = {}) {
  const { content, stop_reason, stop_sequence = null, stop_details, usage, ...head } = message;
  let out = ev('message_start', { message: { ...head, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } });
  out += 'event: ping\ndata: {"type": "ping"}\n\n';
  content.forEach((block, index) => {
    if (block.type === 'text') {
      out += ev('content_block_start', { index, content_block: { type: 'text', text: '' } });
      for (const piece of chunks(block.text, 7)) out += ev('content_block_delta', { index, delta: { type: 'text_delta', text: piece } });
    } else if (block.type === 'thinking') {
      out += ev('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } });
      for (const piece of chunks(block.thinking, 5)) if (piece) out += ev('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: piece } });
      out += ev('content_block_delta', { index, delta: { type: 'signature_delta', signature: block.signature } });
    } else if (block.type === 'tool_use') {
      out += ev('content_block_start', { index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } });
      let raw = JSON.stringify(block.input);
      if (cutInputAt != null && index === content.length - 1) raw = raw.slice(0, cutInputAt);
      for (const piece of chunks(raw, 11)) out += ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: piece } });
    } else out += ev('content_block_start', { index, content_block: block });
    out += ev('content_block_stop', { index });
  });
  out += ev('message_delta', { delta: { stop_reason, stop_sequence, ...(stop_details ? { stop_details } : {}) }, usage: { output_tokens: usage.output_tokens } });
  if (stop) out += ev('message_stop', {});
  return out;
}
const sse = (message, options) => new Response(sseOf(message, options), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
const USAGE = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 40, cache_creation_input_tokens: 10 };

test('SSE 조립: 글·생각 signature·도구 인수 조각을 비스트리밍 응답과 같은 메시지로', () => {
  const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-test', stop_reason: 'tool_use', usage: USAGE, content: [
    { type: 'thinking', thinking: '', signature: 'SIG-'.repeat(50) },
    { type: 'text', text: '표를 고치겠습니다 — "따옴표"와\n줄바꿈.' },
    { type: 'tool_use', id: 'toolu_1', name: 'read', input: { view: 'text', at: 's0/p1..s0/p9' } },
    { type: 'tool_use', id: 'toolu_2', name: 'edit', input: { ops: [{ op: 'replace', at: 's0/p3', find: '가', with: '나 "다"\n라' }], done: '끝' } },
    { type: 'tool_use', id: 'toolu_3', name: 'finish', input: {} },
  ] };
  const got = messageFromSse(sseOf(message));
  assert.deepEqual(got.content, message.content, '블록은 받은 그대로(생각 signature·인수 포함)');
  assert.equal(got.stop_reason, 'tool_use'); assert.equal(got.model, 'claude-test'); assert.equal(got.id, 'msg_1');
  assert.deepEqual(got.usage, USAGE, 'usage 는 message_start 의 입력·캐시 + message_delta 의 출력');
  assert.deepEqual(got.cutInputs, []); assert.ok(!Object.keys(got).includes('cutInputs'), '숨은 속성(대화에 되돌릴 때 실리지 않는다)');
  // CRLF·data 줄 사이 공백 없는 꼴도 읽는다
  assert.equal(sseEvents('event: a\r\ndata:{"x":1}\r\n\r\nevent: b\r\ndata: {"y":2}\r\n\r\n').length, 2);
});

test('SSE 조립: 길이 한도로 끊긴 도구 인수는 {} 로 두고 cutInputs 에 남긴다 — 모르는 블록·거절 사유는 그대로', () => {
  const cut = messageFromSse(sseOf({ id: 'm', type: 'message', role: 'assistant', model: 'claude-test', stop_reason: 'max_tokens', usage: USAGE, content: [
    { type: 'thinking', thinking: '', signature: 'S' },
    { type: 'tool_use', id: 'toolu_cut', name: 'edit', input: { ops: [{ op: 'replace', at: 's0/p1', find: '가나다', with: '라마바' }] } },
  ] }, { cutInputAt: 30 }));
  assert.equal(cut.stop_reason, 'max_tokens');
  assert.deepEqual(cut.content[1], { type: 'tool_use', id: 'toolu_cut', name: 'edit', input: {} });
  assert.deepEqual(cut.cutInputs, ['toolu_cut']);
  // 서버 쪽 대체 실행(fallback) 블록 같은 모르는 종류는 받은 그대로, 거절은 stop_details 까지
  const refused = messageFromSse(sseOf({ id: 'm', type: 'message', role: 'assistant', model: 'claude-test', stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' }, usage: USAGE,
    content: [{ type: 'fallback', from: { model: 'a' }, to: { model: 'b' } }, { type: 'redacted_thinking', data: 'ENC' }] }));
  assert.deepEqual(refused.content, [{ type: 'fallback', from: { model: 'a' }, to: { model: 'b' } }, { type: 'redacted_thinking', data: 'ENC' }]);
  assert.equal(refused.stop_details.category, 'cyber');
});

test('SSE 조립: 오류 이벤트·끝나지 않은 스트림은 던진다(원격 오류 글은 싣지 않는다)', () => {
  const head = ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  assert.throws(() => messageFromSse(head + ev('error', { error: { type: 'overloaded_error', message: 'SECRET remote text' } })),
    (e) => e.code === 'API_STREAM_ERROR' && e.type === 'overloaded_error' && !/SECRET/.test(e.message));
  assert.throws(() => messageFromSse(head + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })), { code: 'API_STREAM_INCOMPLETE' });
  assert.throws(() => messageFromSse(''), { code: 'API_STREAM_INCOMPLETE' });
  // message_stop 이 빠져도 stop_reason 까지 왔으면 받은 것으로 본다
  assert.equal(messageFromSse(sseOf({ id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', usage: USAGE, content: [{ type: 'text', text: '끝' }] }, { stop: false })).content[0].text, '끝');
});

test('모델별 응답 한도·지침의 한도 줄·대화 끝 캐시 표지(순수)', () => {
  assert.equal(claudeMaxTokens('claude-opus-5-5'), 64000); assert.equal(claudeMaxTokens('claude-sonnet-5-5'), 64000); assert.equal(claudeMaxTokens('claude-haiku-4-5'), 64000);
  assert.equal(claudeMaxTokens('claude-opus-4-1-20250805'), 32000); assert.equal(claudeMaxTokens('claude-opus-4-20250514'), 32000); assert.equal(claudeMaxTokens('claude-opus-4-5'), 64000);
  assert.equal(claudeMaxTokens('claude-3-5-haiku-20241022'), LEGACY_MAX_TOKENS); assert.equal(claudeMaxTokens('claude-3-7-sonnet-20250219'), 64000);
  assert.equal(claudeMaxTokens('claude-opus-5-5', 32000), 32000, 'config.ai.maxTokens'); assert.equal(claudeMaxTokens('claude-opus-5-5', 12), 64000, '범위 밖 설정은 버린다');
  assert.match(outputLimitNote(64000), /약 64,000토큰에서 끊기고/); assert.match(outputLimitNote(16000), /약 16,000토큰/); assert.equal(outputLimitNote(0), '');
  // 캐시 표지: 가장 최근 사용자 차례의 마지막 블록에만, 원본 대화는 바꾸지 않는다
  const messages = [
    { role: 'user', content: [{ type: 'text', text: '요청', cache_control: { type: 'ephemeral' } }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'S' }, { type: 'tool_use', id: 't1', name: 'read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '결과 1' }] }, { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: '결과 2' }] }] },
  ];
  const before = structuredClone(messages);
  const sent = withTailCache(messages);
  assert.deepEqual(messages, before, '저장해 둔 대화에는 표지를 남기지 않는다');
  assert.deepEqual(sent.at(-1).content.map((b) => !!b.cache_control), [false, true]);
  assert.equal(sent[1], messages[1], '앞 차례는 같은 객체(생각 블록을 건드리지 않는다)');
  const firstOnly = [messages[0]];
  assert.equal(withTailCache(firstOnly), firstOnly, '첫 요청은 그대로(첫 사용자 글의 고정 표지뿐)');
  const empty = [messages[0], messages[1], { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [] }] }];
  assert.equal(withTailCache(empty), empty, '빈 결과에는 표지를 붙이지 않는다');
});

function tempService(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-api-stream-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const user = { name: '시험 사용자', role: 'admin' };
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: { mcp: 'v3' }, agents: { leaseMinutes: 10 }, verify: { pages: false } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'sample.hwpx', bytes: fs.readFileSync(fixture('tool_memo_tracked.hwpx')), by: user.name }).id;
  return { user, config, store, service, docId };
}

test('서버 AI(개인 Claude 키): 스트리밍으로 주고받고, 응답 한도 64,000·한도 줄, 대화 끝 캐시 표지는 요청마다 하나씩 옮겨 붙는다', { timeout: 30000 }, async (t) => {
  const env = tempService(t); const { service, docId, user, config } = env;
  const seen = [];
  const say = (calls, usage) => sse({ id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', usage,
    content: [{ type: 'thinking', thinking: '', signature: `SIG${seen.length}` }, ...calls.map(([name, input], i) => ({ type: 'tool_use', id: `toolu_${seen.length}_${i}`, name, input }))] });
  service.personalAi = createPersonalAi({ config, fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body); seen.push({ url: String(url), body });
    if (seen.length === 1) return say([['read', { at: 's0/p0..s0/p1' }], ['read', { view: 'outline' }]], { input_tokens: 4, output_tokens: 30, cache_read_input_tokens: 0, cache_creation_input_tokens: 5000 });
    if (seen.length === 2) return say([['read', { at: 's0/p2' }]], { input_tokens: 6, output_tokens: 20, cache_read_input_tokens: 5000, cache_creation_input_tokens: 900 });
    return say([['edit', { ops: [{ op: 'replace', at: 's0/p1', find: '둘째 문단입니다.', with: '두 번째 문단입니다.' }], done: '표현 하나를 고쳤습니다.' }]], { input_tokens: 5, output_tokens: 60, cache_read_input_tokens: 5900, cache_creation_input_tokens: 300 });
  } });
  service.personalAi.save(user, { provider: 'anthropic', model: 'claude-opus-5-5', key: 'fake-api-key-stream' });
  const out = await service.createRequest(docId, { kind: 'instruct', route: 'server', target: { ref: 's0/p1' }, instruction: '문단 표현을 다듬어 줘' }, user);
  assert.equal(out.request.status, 'done', out.request.error || '');
  assert.equal(seen.length, 3);
  for (const { body } of seen) {
    assert.equal(body.stream, true, '스트리밍으로 요청한다'); assert.equal(body.max_tokens, 64000);
    assert.equal(body.system.length, 1); assert.deepEqual(body.system[0].cache_control, { type: 'ephemeral' });
    assert.match(body.system[0].text, /약 64,000토큰에서 끊기고/);
    assert.deepEqual(body.messages[0].content.at(-1).cache_control, { type: 'ephemeral' }, '첫 사용자 글의 고정 표지');
    const marks = JSON.stringify(body).split('"cache_control"').length - 1;
    assert.ok(marks <= 4, `캐시 표지는 4개까지(${marks})`);
  }
  // 대화 끝 표지: 첫 요청은 없음(첫 글 표지와 같은 자리), 그 뒤로는 가장 최근 도구 결과의 마지막 블록에만
  const tailMarks = (body) => body.messages.slice(1).flatMap((m, i) => m.content.map((b, j) => (b.cache_control ? `${i + 1}.${j}` : null))).filter(Boolean);
  assert.deepEqual(tailMarks(seen[0].body), []);
  assert.deepEqual(tailMarks(seen[1].body), ['2.1'], '두 번째 요청: 도구 결과 둘 가운데 마지막');
  assert.deepEqual(tailMarks(seen[2].body), ['4.0'], '세 번째 요청: 표지가 새 끝으로 옮겨 간다(앞 자리의 표지는 남지 않는다)');
  // 앞 요청의 대화는 다음 요청에 그대로(캐시 표지만 빼고) — 앞부분이 달라지면 캐시를 못 읽는다
  const strip = (messages) => JSON.parse(JSON.stringify(messages, (k, v) => (k === 'cache_control' ? undefined : v)));
  assert.deepEqual(strip(seen[2].body.messages).slice(0, 3), strip(seen[1].body.messages));
  assert.equal(seen[1].body.messages[1].content[0].signature, 'SIG1', '생각 블록은 받은 그대로 되돌린다');
  // 사용량: 캐시 읽기·쓰기가 요청에 남는다
  assert.deepEqual(out.request.usage, { input: 15, output: 110, cacheRead: 10900, cacheWrite: 6200, modelCalls: 3, toolCalls: 4 });
  const proposals = (await service.listProposals(docId)).filter((p) => p.rid === out.request.rid);
  assert.deepEqual(proposals.map((p) => [p.type, p.ref, p.replace]), [['replace', 's0/p1', '두 번째 문단입니다.']]);
});

const SCHEMA = { type: 'object', properties: {} };
function fakeContext(extra = {}) {
  const executed = [];
  const toolContext = { surface: 'v3', tools: [{ name: 'edit', description: '', parameters: SCHEMA }, { name: 'finish', description: '', parameters: SCHEMA }],
    call: async (name, args) => { executed.push([name, args]); if (name === 'finish') toolContext.finished = { status: 'done', tool: 'finish' }; return { content: [{ type: 'text', text: '{"ok":true}' }] }; }, ...extra };
  return { toolContext, executed };
}
const START = { model: 'claude-opus-5-5', max_tokens: 64000, system: '지시', messages: [{ role: 'user', content: [{ type: 'text', text: '시작' }] }] };
const FINISH = { id: 'msg_f', type: 'message', role: 'assistant', stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'tool_use', id: 'toolu_fin', name: 'finish', input: { summary: '끝' } }] };

test('어댑터: 새 꼴(스트리밍·큰 응답 한도)을 거절(400)하면 예전 꼴(비스트리밍·16,000)로 한 번 물러나 그 꼴로 이어 간다', async () => {
  const sent = [];
  // 웹 도구 판(2026-12-09): 첫 요청이 거절되면 웹 도구부터 낮춰 보고(새 동적판 → 동적판 → 기본판 → 없음), 예전 꼴로 물러날 때는 기본판으로 되살린다
  const webOf = (body) => (body.tools || []).filter((t) => !t.input_schema).map((t) => t.type).join(',') || '-';
  const jsonSent = () => sent.filter((x) => x[0] === 'json').length;
  const answer = () => (jsonSent() < 2 ? { ...FINISH, content: [{ type: 'tool_use', id: `toolu_e${sent.length}`, name: 'edit', input: { ops: [] } }] } : FINISH);
  const ai = { cfg: { model: 'old' }, key: 'k',
    _messagesRequest: async (url, body) => { sent.push(['stream', body.max_tokens, webOf(body)]); throw new Error('Claude 오류 HTTP 400(키·모델·사용 한도를 확인하세요)'); },
    _jsonRequest: async (url, body) => { sent.push(['json', body.max_tokens, webOf(body)]); assert.equal(body.stream, undefined); return answer(); } };
  const { toolContext, executed } = fakeContext();
  const done = await runMessagesAgent(ai, {}, structuredClone(START), { toolContext });
  const lean = 'web_search_20260318,web_fetch_20260318', dyn = 'web_search_20260209,web_fetch_20260209', basic = 'web_search_20250305,web_fetch_20250910';
  assert.deepEqual(sent, [['stream', 64000, lean], ['stream', 64000, dyn], ['stream', 64000, basic], ['stream', 64000, '-'], ['json', 16000, basic], ['json', 16000, basic]]);
  assert.deepEqual(executed.map((x) => x[0]), ['edit', 'finish']); assert.equal(done.finished.tool, 'finish');
  // 물러나도 400 이면 도구 요청 거절로 알린다(끝없이 되풀이하지 않는다) — 모델 'x'(모르는 모델 → 기본판): 스트리밍(웹·없음) → 예전 꼴(웹·없음)
  let tries = 0;
  const bad = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async () => { tries += 1; throw new Error('Claude 오류 HTTP 400(키·모델·사용 한도를 확인하세요)'); }, _jsonRequest: async () => { tries += 1; throw new Error('Claude 오류 HTTP 400(키·모델·사용 한도를 확인하세요)'); } };
  await assert.rejects(runMessagesAgent(bad, {}, { ...structuredClone(START), model: 'x' }, { toolContext: fakeContext().toolContext }), { code: 'API_TOOLS_UNAVAILABLE' });
  assert.equal(tries, 4);
});

test('어댑터: 대화 끝 캐시 표지를 거절(400)하는 호환 서버 — 표지 없이 다시 보내고 그 실행에서는 붙이지 않는다', async () => {
  const sent = [];
  const tail = (body) => body.messages.slice(1).some((m) => m.content.some((b) => b.cache_control));
  const ai = { cfg: { model: 'gw' }, key: 'k', _messagesRequest: async (url, body) => {
    sent.push(tail(body));
    if (tail(body)) throw new Error('Claude 오류 HTTP 400(키·모델·사용 한도를 확인하세요)');
    const n = sent.filter((x) => !x).length;
    return n < 3 ? { ...FINISH, content: [{ type: 'tool_use', id: `toolu_e${n}`, name: 'edit', input: { ops: [] } }] } : FINISH;
  } };
  const { toolContext, executed } = fakeContext();
  const done = await runMessagesAgent(ai, {}, structuredClone(START), { toolContext });
  // 첫 요청(표지 없음) → 둘째 요청은 표지를 붙였다가 거절 → 표지 없이 다시 → 셋째 요청부터는 붙이지 않는다
  assert.deepEqual(sent, [false, true, false, false]);
  assert.deepEqual(executed.map((x) => x[0]), ['edit', 'edit', 'finish']); assert.equal(done.finished.tool, 'finish');
});

test('어댑터: 긴 생성 도중 요청이 취소·다시 요청되면 받던 응답을 끊고 그 오류로 멈춘다', async () => {
  let aborted = false; let touches = 0;
  const ai = { cfg: { model: 'x' }, key: 'k', _messagesRequest: (url, body, headers, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('AI 요청이 취소되었습니다')); });
  }) };
  const { toolContext, executed } = fakeContext({ touchMs: 15, touch: async () => { touches += 1; if (touches >= 2) throw Object.assign(new Error('이 API 실행은 취소되거나 다른 실행으로 바뀌었습니다'), { code: 'REQUEST_CLOSED' }); } });
  await assert.rejects(runMessagesAgent(ai, {}, structuredClone(START), { toolContext }), { code: 'REQUEST_CLOSED' });
  assert.equal(aborted, true, '받던 요청을 끊었다'); assert.deepEqual(executed, []);
  // 요청이 살아 있으면 끊지 않고, 끝나면 확인을 멈춘다
  let alive = 0;
  const slow = { cfg: { model: 'x' }, key: 'k', _messagesRequest: () => new Promise((resolve) => setTimeout(() => resolve(FINISH), 60)) };
  const ok = fakeContext({ touchMs: 10, touch: async () => { alive += 1; } });
  const done = await runMessagesAgent(slow, {}, structuredClone(START), { toolContext: ok.toolContext });
  assert.equal(done.finished.tool, 'finish'); assert.ok(alive >= 2, `긴 생성 동안 확인했다(${alive})`);
  const after = alive; await new Promise((r) => setTimeout(r, 40)); assert.equal(alive, after, '응답을 받은 뒤에는 확인하지 않는다');
});

test('어댑터: 스트리밍에서 인수가 끝까지 오지 않은 도구 호출은 실행하지 않고 오류 결과로 답한다', async () => {
  const bodies = [];
  const cutMessage = messageFromSse(sseOf({ id: 'm1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'max_tokens', usage: { input_tokens: 10, output_tokens: 64000 },
    content: [{ type: 'thinking', thinking: '', signature: 'SIG' }, { type: 'tool_use', id: 'toolu_cut', name: 'edit', input: { ops: [{ op: 'replace', at: 's0/p1', find: '가', with: '나' }], done: '끝' } }] }, { cutInputAt: 25 }));
  const queue = [cutMessage, FINISH];
  const ai = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => { bodies.push(structuredClone(body)); return queue.shift(); } };
  const { toolContext, executed } = fakeContext();
  const done = await runMessagesAgent(ai, {}, structuredClone(START), { toolContext });
  assert.deepEqual(executed.map((x) => x[0]), ['finish'], '끊긴 edit 는 실행하지 않는다');
  assert.equal(done.usage.modelCalls, 2); assert.equal(done.usage.output, 64005);
  const [assistant, result] = bodies[1].messages.slice(-2);
  assert.deepEqual(assistant.content, [{ type: 'thinking', thinking: '', signature: 'SIG' }, { type: 'tool_use', id: 'toolu_cut', name: 'edit', input: {} }]);
  assert.equal(result.content[0].tool_use_id, 'toolu_cut'); assert.equal(result.content[0].is_error, true); assert.match(result.content[0].content[0].text, /OUTPUT_LIMIT/);
  assert.deepEqual(result.content[0].cache_control, { type: 'ephemeral' }, '오류 결과에도 대화 끝 캐시 표지');
});

test('다시 요청: 끝난 시도의 사용량은 시도 기록(usagePast)으로 옮기고 새 시도의 사용량과 따로 남는다', { timeout: 30000 }, async (t) => {
  const env = tempService(t); const { service, docId, user, config } = env;
  let n = 0;
  service.personalAi = createPersonalAi({ config, fetchImpl: async () => {
    n += 1;
    // 1차 시도: 모델이 거절 → 실패(쓴 토큰은 남는다). 2차 시도: 바로 edit(done)
    if (n === 1) return sse({ id: 'm1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' }, usage: { input_tokens: 500, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 4000 }, content: [] });
    return sse({ id: 'm2', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: { input_tokens: 9, output_tokens: 80, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0 },
      content: [{ type: 'tool_use', id: 'toolu_done', name: 'edit', input: { ops: [{ op: 'replace', at: 's0/p1', find: '둘째 문단입니다.', with: '두 번째 문단입니다.' }], done: '표현 하나를 고쳤습니다.' } }] });
  } });
  service.personalAi.save(user, { provider: 'anthropic', model: 'claude-opus-5-5', key: 'fake-api-key-retry' });
  await assert.rejects(service.createRequest(docId, { kind: 'instruct', route: 'server', target: { ref: 's0/p1' }, instruction: '문단 표현을 다듬어 줘' }, user), { code: 'AI_FAILED' });
  const rid = service._metaView(docId).requests[0].rid;
  const failed = service._metaView(docId).requests[0];
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /거절/);
  assert.deepEqual(failed.usage, { input: 500, output: 7, cacheWrite: 4000, modelCalls: 1, toolCalls: 0 });
  const out = await service.retryRequest(docId, rid, user);
  assert.equal(out.request.status, 'done', out.request.error || '');
  const r = service._metaView(docId).requests[0];
  assert.deepEqual(r.usage, { input: 9, output: 80, cacheRead: 4000, modelCalls: 1, toolCalls: 1 }, '새 시도의 사용량');
  assert.equal(r.usagePast.length, 1);
  assert.deepEqual(r.usagePast[0].usage, { input: 500, output: 7, cacheWrite: 4000, modelCalls: 1, toolCalls: 0 }, '앞 시도의 사용량은 그대로 남는다');
  assert.equal(r.usagePast[0].attempt, 1); assert.equal(r.usagePast[0].status, 'failed'); assert.equal(r.usagePast[0].model, 'claude-opus-5-5');
});

test('SSE 조립: 응답 도중 대체 모델로 넘어간 차례 — 경계(fallback) 앞의 생각·쓰다 만 도구 호출은 빼고 글과 경계만 남긴다', () => {
  const head = ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 1 } } });
  const block = (index, content_block, deltas = []) => ev('content_block_start', { index, content_block }) + deltas.map((delta) => ev('content_block_delta', { index, delta })).join('') + ev('content_block_stop', { index });
  const end = ev('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 50 } }) + ev('message_stop', {});
  // [생각, 글, 쓰다 만 edit] ‖ fallback ‖ [생각, read] — 비스트리밍 응답은 경계 앞 조각을 통째로 빼지만 스트리밍은 남긴다
  const mid = messageFromSse(head
    + block(0, { type: 'thinking', thinking: '', signature: '' }, [{ type: 'signature_delta', signature: 'OLD' }])
    + block(1, { type: 'text', text: '' }, [{ type: 'text_delta', text: '먼저 읽겠습니다.' }])
    + block(2, { type: 'tool_use', id: 'toolu_declined', name: 'edit', input: {} }, [{ type: 'input_json_delta', partial_json: '{"ops":[{"op":"repl' }])
    + block(3, { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-5' } })
    + block(4, { type: 'thinking', thinking: '', signature: '' }, [{ type: 'signature_delta', signature: 'NEW' }])
    + block(5, { type: 'tool_use', id: 'toolu_ok', name: 'read', input: {} }, [{ type: 'input_json_delta', partial_json: '{"view":"text"}' }])
    + end);
  assert.deepEqual(mid.content.map((b) => b.type), ['text', 'fallback', 'thinking', 'tool_use']);
  assert.equal(mid.content[2].signature, 'NEW'); assert.deepEqual(mid.content[3], { type: 'tool_use', id: 'toolu_ok', name: 'read', input: { view: 'text' } });
  assert.deepEqual(mid.cutInputs, [], '거절된 조각의 쓰다 만 호출은 남기지 않는다(실행·오류 답 대상이 아니다)');
  // 출력 전에 넘어간 차례(fallback 이 맨 앞)·넘어가지 않은 차례는 그대로
  const pre = messageFromSse(head + block(0, { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } }) + block(1, { type: 'thinking', thinking: '', signature: '' }, [{ type: 'signature_delta', signature: 'S' }]) + block(2, { type: 'tool_use', id: 't', name: 'read', input: {} }) + end);
  assert.deepEqual(pre.content.map((b) => b.type), ['fallback', 'thinking', 'tool_use']);
  const plain = messageFromSse(head + block(0, { type: 'thinking', thinking: '', signature: '' }, [{ type: 'signature_delta', signature: 'S' }]) + block(1, { type: 'tool_use', id: 't', name: 'read', input: {} }) + end);
  assert.deepEqual(plain.content.map((b) => b.type), ['thinking', 'tool_use']);
});

test('OpenAI·Gemini SSE 조립 · apiMaxTokens(64K) · geminiThinkingConfig(순수)', () => {
  // 1) apiMaxTokens — 세 제공자 모두 v3 기본 64,000 + config.ai.maxTokens 반영 + 옛 모델 상한
  assert.equal(apiMaxTokens('openai', 'gpt-6.2-sol'), 64000);
  assert.equal(apiMaxTokens('openai', 'gpt-5.4'), 64000);
  assert.equal(apiMaxTokens('openai', 'gpt-4.1'), 32768);
  assert.equal(apiMaxTokens('openai', 'gpt-4o'), LEGACY_MAX_TOKENS);
  assert.equal(apiMaxTokens('openai', 'gpt-6.2-sol', 48000), 48000);
  assert.equal(apiMaxTokens('gemini', 'gemini-3.5-pro'), 64000);
  assert.equal(apiMaxTokens('gemini', 'gemini-2.5-pro'), 64000);
  assert.equal(apiMaxTokens('gemini', 'gemini-2.0-flash'), 8192);
  assert.equal(apiMaxTokens('gemini', 'gemini-3.5-pro', 32000), 32000);
  // 2) geminiThinkingConfig — 2.5 계열은 thinkingBudget, 3/4+ 계열은 thinkingLevel
  assert.deepEqual(geminiThinkingConfig('gemini-2.5-pro', 'medium'), { thinkingBudget: 4096 });
  assert.deepEqual(geminiThinkingConfig('gemini-2.5-pro', 'high'), { thinkingBudget: 16384 });
  assert.deepEqual(geminiThinkingConfig('gemini-3.5-pro', 'medium'), { thinkingLevel: 'medium' });
  assert.deepEqual(geminiThinkingConfig('gemini-4-neon', 'xhigh'), { thinkingLevel: 'high' });
  assert.equal(geminiThinkingConfig('gemini-3.5-pro', ''), null);
  // 3) OpenAI Responses SSE 조립(completed · incomplete · 오류 · 끊김)
  const oaiSse = [
    'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1","model":"gpt-6.2","status":"in_progress","output":[]}}',
    'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","call_id":"call_1","name":"edit","arguments":""}}',
    'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","output_index":0,"delta":"{\\"ops\\":["}',
    'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","output_index":0,"delta":"]}"}',
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","model":"gpt-6.2","status":"completed","output":[],"usage":{"input_tokens":50,"output_tokens":12}}}',
  ].join('\n\n') + '\n\n';
  const oai = responseFromSse(oaiSse);
  assert.equal(oai.status, 'completed'); assert.equal(oai.model, 'gpt-6.2');
  assert.deepEqual(oai.output, [{ type: 'function_call', call_id: 'call_1', name: 'edit', arguments: '{"ops":[]}' }]);
  assert.throws(() => responseFromSse('event: response.failed\ndata: {"type":"response.failed","response":{"error":{"code":"rate_limit","message":"SECRET"}}}\n\n'),
    (e) => e.code === 'API_STREAM_ERROR' && e.type === 'rate_limit' && !/SECRET/.test(e.message));
  assert.throws(() => responseFromSse('event: response.created\ndata: {"type":"response.created","response":{"id":"r"}}\n\n'), { code: 'API_STREAM_INCOMPLETE' });
  // 4) Gemini streamGenerateContent(?alt=sse) 조립(thoughtSignature 보존 + functionCall + usage 누적)
  const gemSse = [
    'data: ' + JSON.stringify({ modelVersion: 'gemini-3.5-pro', candidates: [{ content: { role: 'model', parts: [{ thought: true, text: '생각 ' }] } }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 3 } }),
    'data: ' + JSON.stringify({ modelVersion: 'gemini-3.5-pro', candidates: [{ content: { role: 'model', parts: [{ thought: true, text: '계속' }, { thought: true, text: '', thoughtSignature: 'GSIG' }] } }] }),
    'data: ' + JSON.stringify({ modelVersion: 'gemini-3.5-pro', candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { id: 'fc_1', name: 'edit', args: { ops: [] } } }] } }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 15, cachedContentTokenCount: 8 } }),
  ].join('\n\n') + '\n\n';
  const gem = geminiResponseFromSse(gemSse);
  assert.equal(gem.modelVersion, 'gemini-3.5-pro');
  assert.equal(gem.candidates[0].finishReason, 'STOP');
  assert.deepEqual(gem.candidates[0].content.parts, [
    { thought: true, text: '생각 계속' },
    { thought: true, text: '', thoughtSignature: 'GSIG' },
    { functionCall: { id: 'fc_1', name: 'edit', args: { ops: [] } } },
  ]);
  assert.deepEqual(gem.usageMetadata, { promptTokenCount: 20, candidatesTokenCount: 15, cachedContentTokenCount: 8 });
  assert.throws(() => geminiResponseFromSse('data: {"error":{"status":"RESOURCE_EXHAUSTED","message":"SECRET"}}\n\n'),
    (e) => e.code === 'API_STREAM_ERROR' && e.type === 'RESOURCE_EXHAUSTED' && !/SECRET/.test(e.message));
  assert.throws(() => geminiResponseFromSse('data: {"candidates":[{"content":{"role":"model","parts":[{"text":"hi"}]}}]}\n\n'), { code: 'API_STREAM_INCOMPLETE' });
});

test('OpenAI·Gemini 어댑터: 64K 스트리밍 + 400 폴백 + thinkingConfig 제거 + 긴 생성 중 touch() 취소', { timeout: 30000 }, async (t) => {
  // 1) 서버 AI v3: OpenAI·Gemini 모두 64,000 + 스트리밍 + 64,000 한도 지침 + Gemini thinkingConfig
  for (const [provider, model] of [['openai', 'gpt-6.2-sol'], ['gemini', 'gemini-3.5-pro']]) {
    const env = tempService(t);
    const seen = [];
    env.service.personalAi = createPersonalAi({ config: env.config, fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body); seen.push({ url: String(url), body });
      if (provider === 'openai') {
        const payload = 'event: response.completed\ndata: ' + JSON.stringify({
          type: 'response.completed',
          response: { id: 'r1', status: 'completed', model, usage: { input_tokens: 10, output_tokens: 20 },
            output: [{ type: 'function_call', call_id: 'c1', name: 'finish', arguments: JSON.stringify({ summary: '완료', no_changes_reason: '확인 완료, 변경 없음' }) }] },
        }) + '\n\n';
        return new Response(payload, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      const payload = 'data: ' + JSON.stringify({
        modelVersion: model, usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 },
        candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { id: 'fc1', name: 'finish', args: { summary: '완료', no_changes_reason: '확인 완료, 변경 없음' } } }] } }],
      }) + '\n\n';
      return new Response(payload, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    } });
    env.service.personalAi.save(env.user, { provider, model, effort: 'high', key: 'fake-api-key-64k' });
    const out = await env.service.createRequest(env.docId, { kind: 'review', route: 'server', target: { ref: 's0/p1' }, instruction: '검토' }, env.user);
    assert.equal(out.request.status, 'done', `${provider}: ${out.request.error || ''}`);
    if (provider === 'openai') {
      assert.equal(seen[0].body.stream, true); assert.equal(seen[0].body.max_output_tokens, 64000);
      assert.match(seen[0].body.instructions, /약 64,000토큰에서 끊기고/);
      assert.deepEqual(seen[0].body.reasoning, { effort: 'high' });
    } else {
      assert.match(seen[0].url, /:streamGenerateContent\?alt=sse$/);
      assert.equal(seen[0].body.generationConfig.maxOutputTokens, 64000);
      assert.deepEqual(seen[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'high' });
      assert.match(seen[0].body.systemInstruction.parts[0].text, /약 64,000토큰에서 끊기고/);
    }
  }
  // 2) OpenAI 어댑터: 400 시 웹 검색을 먼저 빼 보고(2026-12-09) → 비스트리밍·16,000 폴백(웹 검색은 되살림) + touch() 취소
  const oaiSent = [];
  const oaiWeb = (b) => (b.tools || []).some((t) => t.type === 'web_search');
  const oaiAi = { cfg: { model: 'old', workspace: 'mcp' }, baseUrl: 'https://api.example/v1', key: 'k',
    _responsesRequest: async (_u, b) => { oaiSent.push(['stream', b.max_output_tokens, oaiWeb(b)]); throw new Error('OpenAI 오류 HTTP 400'); },
    _jsonRequest: async (_u, b) => { oaiSent.push(['json', b.max_output_tokens, oaiWeb(b)]); return { status: 'completed', model: 'old', usage: { input_tokens: 1, output_tokens: 1 }, output: [{ type: 'function_call', call_id: 'c1', name: 'finish', arguments: '{"summary":"끝"}' }] }; } };
  const oaiDone = await runResponsesAgent(oaiAi, {}, { model: 'old', instructions: '지시', input: [{ role: 'user', content: [{ type: 'input_text', text: '시작' }] }], max_output_tokens: 64000 }, { toolContext: fakeContext().toolContext });
  assert.deepEqual(oaiSent, [['stream', 64000, true], ['stream', 64000, false], ['json', 16000, true]]); assert.equal(oaiDone.finished.tool, 'finish');

  let oaiAborted = false; let oaiTouches = 0;
  const oaiHang = { cfg: { model: 'x', workspace: 'mcp' }, baseUrl: 'https://api.example/v1', key: 'k',
    _responsesRequest: (_u, _b, _h, sig) => new Promise((_, rej) => { sig.addEventListener('abort', () => { oaiAborted = true; rej(new Error('취소')); }); }) };
  await assert.rejects(runResponsesAgent(oaiHang, {}, { model: 'x', instructions: '지시', input: [{ role: 'user', content: [{ type: 'input_text', text: '시작' }] }], max_output_tokens: 64000 },
    { toolContext: fakeContext({ touchMs: 15, touch: async () => { if (++oaiTouches >= 2) throw Object.assign(new Error('취소'), { code: 'REQUEST_CLOSED' }); } }).toolContext }), { code: 'REQUEST_CLOSED' });
  assert.equal(oaiAborted, true);

  // 3) Gemini 어댑터: 400 시 웹 도구를 먼저 빼 보고(2026-12-09) → thinkingConfig 제거(웹 되살림) → 스트리밍 404/400 시 비스트리밍·16,000 폴백(웹 되살림) + touch() 취소
  const gemSent = [];
  const gemWeb = (b) => (b.tools || []).some((t) => t.googleSearch);
  const gemAi = { cfg: { model: 'g' }, baseUrl: 'https://api.example/v1beta', key: 'k', _authHeaders: (h) => h,
    _geminiStreamRequest: async (_u, b) => { gemSent.push(['stream', !!b.generationConfig.thinkingConfig, b.generationConfig.maxOutputTokens, gemWeb(b)]); throw new Error('Gemini 오류 HTTP 400'); },
    _jsonRequest: async (_u, b) => { gemSent.push(['json', !!b.generationConfig.thinkingConfig, b.generationConfig.maxOutputTokens, gemWeb(b)]); return { modelVersion: 'g', usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 }, candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { id: 'f1', name: 'finish', args: { summary: '끝' } } }] } }] }; } };
  const gemDone = await runGeminiAgent(gemAi, {}, { model: 'g', system: '지시', contents: [{ role: 'user', parts: [{ text: '시작' }] }], generationConfig: { maxOutputTokens: 64000, thinkingConfig: { thinkingLevel: 'high' } } }, { toolContext: fakeContext().toolContext });
  assert.deepEqual(gemSent, [['stream', true, 64000, true], ['stream', true, 64000, false], ['stream', false, 64000, true], ['stream', false, 64000, false], ['json', false, 16000, true]]); assert.equal(gemDone.finished.tool, 'finish');

  let gemAborted = false; let gemTouches = 0;
  const gemHang = { cfg: { model: 'g' }, baseUrl: 'https://api.example/v1beta', key: 'k', _authHeaders: (h) => h,
    _geminiStreamRequest: (_u, _b, _h, sig) => new Promise((_, rej) => { sig.addEventListener('abort', () => { gemAborted = true; rej(new Error('취소')); }); }) };
  await assert.rejects(runGeminiAgent(gemHang, {}, { model: 'g', system: '지시', contents: [{ role: 'user', parts: [{ text: '시작' }] }], generationConfig: { maxOutputTokens: 64000 } },
    { toolContext: fakeContext({ touchMs: 15, touch: async () => { if (++gemTouches >= 2) throw Object.assign(new Error('취소'), { code: 'REQUEST_CLOSED' }); } }).toolContext }), { code: 'REQUEST_CLOSED' });
  assert.equal(gemAborted, true);
});
