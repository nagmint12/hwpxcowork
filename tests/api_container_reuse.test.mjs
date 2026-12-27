// [hwpx-cowork] 2026-12-25 Claude API 길: 코드 실행 컨테이너를 한 실행 동안 이어 쓴다. 실제 API 는 부르지 않는다(가짜 응답·가짜 SSE).
// 동적판 웹 도구(web_search_20260209·web_fetch_20260209)와 함께 API 가 코드 실행을 마련해 주고, 요청은 앞 응답의 container.id 를 돌려줄 때만 같은 컨테이너에서 돈다
// (Claude API 문서 code execution tool 'Container reuse'). 돌려주지 않던 때의 운영 실험(12-24 E2 — 첨부 CSV 회귀분석): 계산한 차례와 쓰는 차례가 다른 컨테이너라
// 쓰기 차례의 코드 실행 7번 가운데 4번이 NameError·FileNotFoundError 였고 자료 120줄을 코드에 다시 적어 넣었다.
//  ① 응답의 container.id 를 다음 요청부터 싣는다 · container 가 없는 응답 뒤에도 가진 ID 를 그대로 · 새 ID 가 오면 바꾼다 · 첫 요청에는 없다
//  ② 멈춘 차례(pause_turn)를 잇는 요청에도 싣는다(안 실으면 멈추기 전에 만든 파일이 사라진다)
//  ③ 컨테이너를 실은 요청이 거절되면 컨테이너 없이 다시 보내고 그 실행에서는 싣지 않는다 — 대화 끝 캐시 표지는 그대로 둔다
//  ④ 스트리밍 조립: message_delta 의 container 가 메시지에 실린다
//   node --test tests/api_container_reuse.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { messageFromSse } from '../server/api-messages-stream.js';
import { runMessagesAgent } from '../server/api-messages-agent.js';

const SCHEMA = { type: 'object', properties: {} };
function fakeContext() {
  const executed = [];
  const toolContext = { surface: 'v3', tools: ['read', 'edit', 'finish'].map((name) => ({ name, description: '', parameters: SCHEMA })),
    call: async (name, args) => { executed.push([name, args]); if (name === 'finish' || args?.done) toolContext.finished = { status: 'done', tool: name }; return { content: [{ type: 'text', text: '{"ok":true}' }] }; } };
  return { toolContext, executed };
}
const START = { model: 'claude-opus-5-5', max_tokens: 64000, system: '지시', messages: [{ role: 'user', content: [{ type: 'text', text: '첨부 자료로 회귀분석 보고서를 써 줘' }] }] };
const msg = (content, stop_reason, extra = {}) => ({ id: 'msg', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason, usage: { input_tokens: 10, output_tokens: 5 }, content, ...extra });
const box = (id) => ({ container: { id, expires_at: '2026-12-25T01:00:00Z' } });
const CODE = (n) => [{ type: 'server_tool_use', id: `srvtoolu_${n}`, name: 'code_execution', input: { code: 'print(1)' } },
  { type: 'code_execution_tool_result', tool_use_id: `srvtoolu_${n}`, content: { type: 'code_execution_result', stdout: '1\n', stderr: '', return_code: 0, content: [] } }];
const use = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });
// 대화 끝에 옮겨 붙이는 캐시 표지 수(첫 사용자 글의 고정 표지는 빼고 센다)
const tails = (body) => (JSON.stringify(body.messages.slice(1)).match(/"cache_control"/g) || []).length;

test('① 응답의 container.id 를 다음 요청부터 싣는다 — 없는 응답 뒤에도 그대로, 새 ID 가 오면 바꾼다', async () => {
  const bodies = [];
  const queue = [
    msg([...CODE(1), use('t1', 'read')], 'tool_use', box('container_A')),      // 계산한 차례
    msg([use('t2', 'read')], 'tool_use'),                                        // 코드 실행 없는 차례 — container 없음
    msg([...CODE(2), use('t3', 'edit', { ops: [] })], 'tool_use', box('container_B')),
    msg([use('t4', 'finish', { summary: '끝' })], 'tool_use', box('container_B')),
  ];
  const ai = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => { bodies.push(structuredClone(body)); return queue.shift(); } };
  const { toolContext, executed } = fakeContext();
  const done = await runMessagesAgent(ai, {}, structuredClone(START), { toolContext });
  assert.equal(done.finished.tool, 'finish'); assert.deepEqual(executed.map((x) => x[0]), ['read', 'read', 'edit', 'finish']);
  assert.deepEqual(bodies.map((b) => b.container), [undefined, 'container_A', 'container_A', 'container_B']);
  assert.ok(!Object.hasOwn(bodies[0], 'container'), '첫 요청에는 칸 자체가 없다');
  // 코드 실행 블록은 받은 그대로 되돌린다(결과가 든 대화) · 도구 목록은 실행 내내 같다
  assert.deepEqual(bodies[1].messages[1].content.map((b) => b.type), ['server_tool_use', 'code_execution_tool_result', 'tool_use']);
  assert.deepEqual(bodies[3].tools, bodies[0].tools);
  // 코드 실행이 한 번도 없던 실행은 예전과 같다(칸 없음)
  const plain = []; const q2 = [msg([use('t1', 'finish', {})], 'tool_use')];
  await runMessagesAgent({ cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => { plain.push(body); return q2.shift(); } }, {}, structuredClone(START), { toolContext: fakeContext().toolContext });
  assert.ok(plain.every((b) => !Object.hasOwn(b, 'container')));
});

test('② 멈춘 차례(pause_turn)를 잇는 요청에도 컨테이너를 싣는다', async () => {
  const bodies = [];
  const paused = [{ type: 'server_tool_use', id: 'srvtoolu_9', name: 'code_execution', input: { code: 'open("/tmp/d.csv","w").write("a")' } }];
  const queue = [
    msg(paused, 'pause_turn', box('container_P')),
    msg([{ type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_9', content: { type: 'code_execution_result', stdout: '', stderr: '', return_code: 0, content: [] } }, use('t1', 'finish', {})], 'tool_use', box('container_P')),
  ];
  const ai = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => { bodies.push(structuredClone(body)); return queue.shift(); } };
  const done = await runMessagesAgent(ai, {}, structuredClone(START), { toolContext: fakeContext().toolContext });
  assert.equal(done.finished.tool, 'finish');
  assert.equal(bodies[1].container, 'container_P');
  assert.deepEqual(bodies[1].messages.map((m) => m.role), ['user', 'assistant'], "'계속하라'는 사용자 글 없이 멈춘 차례를 그대로");
});

test('③ 컨테이너를 실은 요청이 거절되면 컨테이너 없이 다시 보내고 그 실행에서는 싣지 않는다 — 캐시 표지는 그대로', async () => {
  const bodies = [];
  const queue = [
    msg([...CODE(1), use('t1', 'read')], 'tool_use', box('container_OLD')),
    msg([...CODE(2), use('t2', 'read')], 'tool_use', box('container_NEW')),
    msg([use('t3', 'finish', {})], 'tool_use'),
  ];
  const ai = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => {
    bodies.push(structuredClone(body));
    if (body.container === 'container_OLD') throw new Error('AI 오류 HTTP 400(키·모델·사용 한도를 확인하세요)');   // 만료된 컨테이너
    return queue.shift();
  } };
  const done = await runMessagesAgent(ai, {}, structuredClone(START), { toolContext: fakeContext().toolContext });
  assert.equal(done.finished.tool, 'finish');
  assert.deepEqual(bodies.map((b) => b.container), [undefined, 'container_OLD', undefined, undefined], '거절된 뒤에는 새 ID 가 와도 싣지 않는다(같은 거절을 되풀이하지 않게)');
  assert.equal(tails(bodies[1]), 1); assert.equal(tails(bodies[2]), 1, '다시 보낸 요청도 대화 끝 캐시 표지를 지닌다'); assert.equal(tails(bodies[3]), 1);
  assert.equal(done.usage.modelCalls, 3, '거절된 요청은 모델 호출로 세지 않는다');
  // 컨테이너 때문이 아닌 거절(컨테이너를 빼도 거절)은 예전 길로: 캐시 표지를 떼고 다시
  const seen = []; let first = true;
  const ai2 = { cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => {
    seen.push([body.container, tails(body)]);
    if (first) { first = false; return msg([...CODE(1), use('t1', 'read')], 'tool_use', box('container_X')); }
    if (tails(body)) throw new Error('AI 오류 HTTP 400(키·모델·사용 한도를 확인하세요)');
    return msg([use('t2', 'finish', {})], 'tool_use');
  } };
  const done2 = await runMessagesAgent(ai2, {}, structuredClone(START), { toolContext: fakeContext().toolContext });
  assert.equal(done2.finished.tool, 'finish');
  assert.deepEqual(seen, [[undefined, 0], ['container_X', 1], [undefined, 1], [undefined, 0]]);
});

test('④ 스트리밍 조립: message_delta 의 container 가 메시지에 실린다', () => {
  const ev = (o) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
  const sse = ev({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 3, output_tokens: 1 } } })
    + ev({ type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srvtoolu_1', name: 'code_execution', input: {} } })
    + ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"code":"print(1)"}' } })
    + ev({ type: 'content_block_stop', index: 0 })
    + ev({ type: 'content_block_start', index: 1, content_block: { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'code_execution_result', stdout: '1\n', stderr: '', return_code: 0, content: [] } } })
    + ev({ type: 'content_block_stop', index: 1 })
    + ev({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null, container: { id: 'container_S', expires_at: '2026-12-25T01:00:00Z' } }, usage: { output_tokens: 9 } })
    + ev({ type: 'message_stop' });
  const m = messageFromSse(sse);
  assert.equal(m.container.id, 'container_S'); assert.equal(m.stop_reason, 'end_turn');
  assert.deepEqual(m.content[0].input, { code: 'print(1)' }); assert.equal(m.content[1].content.stdout, '1\n');
});
