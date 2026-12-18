// 기본 native API: 비용 없는 fake provider로 실제 MCP 스키마·대화·이어쓰기를 확인한다.
// 2026-12-03: MCP 는 v3 하나 — 첫 입력은 요청 내용(brief — task 응답과 같다), 모델은 read·edit·finish 를 부르고 최종 JSON 은 없다.
// 예전 연결의 '전체 문서·모든 서식을 첫 입력에'(input.document·formattingHeader)와 최종 JSON 검사(API_RESULT_INCOMPLETE)는 지웠다 —
// 결과 없는 완료 주장은 서버(completeRequest)가 거절한다(tests/api_agent.test.mjs '빈 보고서 성공 주장은 failed')
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../server/mcp.js';
import { createApiToolContext } from '../server/api-mcp-tools.js';
import { AiProposer } from '../server/ai.js';

const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const PROVIDERS = ['openai', 'anthropic', 'gemini'];
/** 글 답(clipped = 응답 길이 한도로 끊김) */
const response = (provider, text, clipped = false) => provider === 'openai'
  ? json({ status: clipped ? 'incomplete' : 'completed', ...(clipped ? { incomplete_details: { reason: 'max_output_tokens' } } : {}), output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 100, output_tokens: 10 } })
  : provider === 'anthropic' ? json({ id: 'msg_1', type: 'message', role: 'assistant', model: 'fake-model', stop_reason: clipped ? 'max_tokens' : 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 100, output_tokens: 10 } })
    : json({ candidates: [{ finishReason: clipped ? 'MAX_TOKENS' : 'STOP', content: { role: 'model', parts: [{ text }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } });
/** 도구 호출 한 번 */
const toolReply = (provider, name, args, id = 'write_1') => provider === 'openai'
  ? json({ status: 'completed', output: [{ type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) }], usage: { input_tokens: 100, output_tokens: 10 } })
  : provider === 'anthropic' ? json({ id: 'msg_1', type: 'message', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input: args }], usage: { input_tokens: 100, output_tokens: 10 } })
    : json({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { id, name, args }, thoughtSignature: 'native-signature' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } });
const brief = (extra = {}) => ({ surface: 'v3', doc_id: 'bound-doc', request_id: 7, attempt: 2, status: 'working', kind: 'instruct', instruction: '이 메모대로 문장을 고쳐 줘', target: { ref: 's0/p1' }, ...extra });
/** MCP v3 연결 흉내 — finish(또는 done 이 있는 edit)를 부르면 요청이 끝난 것으로 */
function fakeContext(names, onCall = () => ({ content: [{ type: 'text', text: '{}' }] })) {
  const context = { surface: 'v3', finished: null, tools: names.map(name => ({ name, description: '', parameters: { type: 'object', properties: {} } })),
    call: async (name, args) => { const out = await onCall(name, args); if (name === 'finish' || (name === 'edit' && args.done)) context.finished = { status: 'done', tool: name }; return out; } };
  return context;
}

async function actualTools(t) {
  const server = createMcpServer({ service: { drive: { aiEnabled: true } }, user: { name: '시험' }, toolset: 'core' });
  const client = new Client({ name: 'native-api-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a);
  t.after(async () => { await client.close(); await server.close(); });
  return (await client.listTools()).tools;
}
for (const provider of PROVIDERS) test(`${provider}: 기본 실행에 큰 요청 내용(본문 문맥) 전체·native 도구와 결과 보존, 문서·요청·시도는 고정`, async t => {
  const source = await actualTools(t), sent = [], writes = [];
  let status = 'working';
  const context = await createApiToolContext({ docId: 'bound-doc', requestId: 7, attempt: 2, listTools: async () => source, requestStatus: async () => ({ status }),
    assertCurrent: async () => {}, callTool: async (name, args) => { writes.push({ name, args }); if (args.done) status = 'done'; return { content: [{ type: 'text', text: JSON.stringify({ saved: [{ pid: 5, receipt: 'actual-mcp-receipt' }] }) }] }; } });
  const input = { brief: brief({ context: '<document_context>\n전체문서시작\n' + '문서원문'.repeat(25000) + '\n전체문서끝\n</document_context>' }) };
  const original = structuredClone(input);
  const ai = new AiProposer({ ai: { provider, gateway: 'baze', model: 'fake-model' } }, { key: 'fake-key', fetch: async (url, init) => {
    const body = JSON.parse(init.body); sent.push(body);
    const all = JSON.stringify(body); assert.ok(all.includes('전체문서시작') && all.includes('전체문서끝'), '요청 내용을 자르지 않는다');
    // MCP 도구(함수 도구)만 센다 — 제공자 기본 제공 웹 검색·읽기 도구(2026-12-09)는 함께 실리지만 MCP 도구가 아니다
    const native = provider === 'gemini' ? body.tools[0].functionDeclarations : body.tools.filter(t => provider === 'openai' ? t.type === 'function' : t.input_schema);
    assert.equal(native.length, context.tools.length); assert.ok(native.some(t => t.name === 'edit'));
    if (sent.length === 1) return toolReply(provider, 'edit', { ops: [{ op: 'replace', at: 's0/p1', find: '둘째 문단', with: '두 번째 문단' }] });
    assert.match(all, /actual-mcp-receipt/);
    if (provider === 'gemini') assert.match(all, /native-signature/);
    return toolReply(provider, 'edit', { ops: [], done: '메모대로 고쳤습니다.' }, 'write_2');
  } });
  const done = await ai.runV2(input, { toolContext: context });
  assert.deepEqual(input, original, '받은 요청 내용을 바꾸지 않는다'); assert.equal(sent.length, 2); assert.equal(done.execution, 'tool-agent');
  assert.equal(done.usage.toolCalls, 2); assert.equal(writes.length, 2); assert.deepEqual(done.finished, { status: 'done', tool: 'edit' });
  assert.deepEqual([writes[0].args.doc_id, writes[0].args.request_id, writes[0].args.expected_attempt], ['bound-doc', 7, 2]);
});
for (const provider of PROVIDERS) test(`${provider}: 출력 길이 중단은 보존된 원문에서 내부 이어쓰기`, async () => {
  const partial = '앞부분까지 검토한 내용입니다. 남은 문단도 확인하면'; let calls = 0;
  const ai = new AiProposer({ ai: { provider, gateway: 'baze', model: 'fake-model' } }, { key: 'fake-key', fetch: async (url, init) => {
    const body = JSON.parse(init.body);
    if (++calls === 1) return response(provider, partial, true);
    assert.match(JSON.stringify(body), /길이 한도/); assert.ok(JSON.stringify(body).includes(partial), '끊긴 글을 대화에 남긴다');
    return toolReply(provider, 'finish', { no_changes_reason: '모든 문단을 검토했으며 고칠 곳이 없습니다.' });
  } });
  const done = await ai.runV2({ brief: brief({ kind: 'review', instruction: '문서를 검토해 줘' }) }, { toolContext: fakeContext(['read', 'finish']) });
  assert.equal(calls, 2); assert.deepEqual(done.finished, { status: 'done', tool: 'finish' }); assert.equal(done.usage.modelCalls, 2);
});

test('native 대화: 4MB를 넘는 도구 결과도 다음 요청에서 원문과 끝까지 보존', async () => {
  const whole = '대용량원문'.repeat(850000) + '원문마지막표식'; let rounds = 0;
  const context = fakeContext(['read', 'finish'], name => ({ content: [{ type: 'text', text: name === 'read' ? whole : '{}' }] }));
  const ai = new AiProposer({ ai: { provider: 'openai', model: 'fake-model' } }, { key: 'fake-key', fetch: async (url, init) => {
    const body = JSON.parse(init.body);
    if (++rounds === 1) return json({ status: 'completed', output: [{ type: 'function_call', call_id: 'read_full', name: 'read', arguments: '{}' }] });
    const saved = body.input.find(i => i.type === 'function_call_output');
    assert.equal(saved.output, whole); assert.ok(Buffer.byteLength(JSON.stringify(body.input)) > 4 * 1048576);
    return toolReply('openai', 'finish', { no_changes_reason: '문서 전체를 검토했으며 고칠 곳이 없습니다.' }, 'fin');
  } });
  const done = await ai.runV2({ brief: brief({ kind: 'review', instruction: '문서 전체 검토' }) }, { toolContext: context });
  assert.equal(rounds, 2); assert.equal(done.usage.toolCalls, 2, '읽기 하나 + 끝내기 하나');
});

test('생성 요청은 기본 deadline 없이 취소 signal을 보존하고 명시 timeout만 적용', async () => {
  const originalTimeout = AbortSignal.timeout, armed = [];
  AbortSignal.timeout = ms => { armed.push(ms); return originalTimeout(ms); };
  try {
    const ai = new AiProposer({ ai: { provider: 'openai', model: 'fake-model' } }, { key: 'fake-key', fetch: async (url, init) => {
      assert.equal(init.signal, undefined); return json({ ok: true });
    } });
    await ai._jsonRequest('https://example.invalid/responses', {}, {});
    assert.deepEqual(armed, []);
    const cancellation = new AbortController();
    ai._fetch = async (url, init) => { assert.equal(init.signal, cancellation.signal); return json({ ok: true }); };
    await ai._jsonRequest('https://example.invalid/responses', {}, {}, cancellation.signal);
    assert.deepEqual(armed, []);
    ai.cfg.timeoutMs = 15;
    ai._fetch = async (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      // 실제 HTTP 소켓처럼 timeout 신호를 기다리는 동안 이벤트 루프를 유지한다.
      const keepAlive = setTimeout(() => reject(new Error('명시 timeout이 적용되지 않음')), 1000);
      init.signal.addEventListener('abort', () => clearTimeout(keepAlive), { once: true });
    });
    await assert.rejects(ai._jsonRequest('https://example.invalid/responses', {}, {}), /응답 시간이 초과/);
    assert.deepEqual(armed, [15]);
  } finally { AbortSignal.timeout = originalTimeout; }
});

test('native 도구 인수 48만자 초과도 원문 그대로 실행', async () => {
  const source = '요청한본문'.repeat(110000); let rounds = 0, written;
  const context = fakeContext(['edit'], (name, args) => { written = args.ops[0].text; return { content: [{ type: 'text', text: '{"saved":[{"pid":1}],"completed":true}' }] }; });
  const ai = new AiProposer({ ai: { provider: 'openai', model: 'fake-model' } }, { key: 'fake-key', fetch: async () => { rounds++;
    return json({ status: 'completed', output: [{ type: 'function_call', call_id: 'large_write', name: 'edit', arguments: JSON.stringify({ ops: [{ op: 'insert', after: 's0/p1', text: source }], done: '본문을 완성했습니다.' }) }] }); } });
  await ai.runV2({ brief: brief({ instruction: '본문을 완성해 줘' }) }, { toolContext: context });
  assert.equal(written, source); assert.equal(rounds, 1);
});
