// API 실행기가 만든 파일의 회수·저장과 사용량 보존(OpenAI Responses 어댑터 · 도구 반복문).
// 2026-12-03: MCP 는 v3 하나 — 예전 연결의 '파일만 실행(fileOnly)'·단일 판단(singleTurn)·최종 JSON 은 지웠다. 만든 파일은 결과 첨부로 저장하고
// 다음 차례에 edit 의 figure op(attachment_id)로 넣게 알리며, 모델은 finish 로 끝낸다
import test from 'node:test';
import assert from 'node:assert/strict';
import { runResponsesAgent } from '../server/api-responses-agent.js';
import { runToolLoop, responseFailure } from '../server/api-tool-loop.js';
import { makePng } from './helpers/image.mjs';

/** MCP v3 도구 연결 흉내 — finish 를 부르면 요청이 끝난 것으로 */
function v3Context(extra = {}) {
  const executed = [];
  const context = { surface: 'v3', tools: [{ name: 'edit', description: '', parameters: { type: 'object', properties: {} } }, { name: 'finish', description: '', parameters: { type: 'object', properties: {} } }],
    finished: null,
    call: async (name, args) => { executed.push([name, args]); if (name === 'finish') context.finished = { status: 'done', tool: 'finish' }; return { content: [{ type: 'text', text: '{"ok":true}' }] }; },
    ...extra };
  return { context, executed };
}

test('그림 생성 결과는 원본 바이트로 한 번 저장하고, 다음 차례에 edit 의 figure(attachment_id)로 넣게 알린다 — 사용량은 두 차례 합', async () => {
  const bodies = [], png = makePng(4, 4); let saved = 0;
  const { context, executed } = v3Context({ saveFile: async ({ bytes }) => { assert.deepEqual(bytes, png); saved++; return { aid: 'a1', name: 'result.png' }; } });
  const ai = { cfg: { model: 'fake' }, baseUrl: 'https://fake.invalid', key: 'fake', _jsonRequest: async (url, body) => {
    bodies.push(structuredClone(body));
    return { status: 'completed', model: 'file-model', usage: { input_tokens: 5, output_tokens: 2 }, output: bodies.length === 1
      ? [{ type: 'image_generation_call', id: 'img1', result: png.toString('base64') }]
      : [{ type: 'function_call', call_id: 'fin', name: 'finish', arguments: JSON.stringify({ summary: '그림을 만들었습니다.' }) }] };
  } };
  const out = await runResponsesAgent(ai, { instruction: '그림 새로 그려', target: { ref: 's0/p0' } }, { instructions: '지시', input: [] }, { imageGeneration: true, toolContext: context });
  assert.equal(saved, 1);
  assert.deepEqual(out.finished, { status: 'done', tool: 'finish' });
  assert.deepEqual(executed.map((x) => x[0]), ['finish']);
  assert.equal(bodies.length, 2); assert.equal(bodies[0].instructions, '지시');
  assert.ok(bodies[0].tools.some((t) => t.type === 'image_generation'));
  const note = bodies[1].input.at(-1).content;
  assert.match(note, /"attachment_id":"a1"/); assert.match(note, /op:'figure'/, '새 연결의 넣는 길(edit 의 figure op)을 알린다');
  assert.ok(!JSON.stringify(bodies[1]).includes('propose_figure'), '예전 도구 이름은 없다');
  assert.equal(out.usage.input, 10); assert.equal(out.usage.output, 4); assert.equal(out.usage.modelCalls, 2); assert.equal(out.usage.toolCalls, 1);
});

test('생성 파일 회수에 실패해도 받은 응답의 사용량·모델은 오류에 남는다', async () => {
  for (const [result, code] of [['!!!!', 'API_FILE_INVALID'], ['AAAA', 'BAD_IMAGE']]) {
    const ai = { cfg: {}, _jsonRequest: async () => ({ status: 'completed', model: 'received-model', usage: { input_tokens: 17, output_tokens: 4, input_tokens_details: { cached_tokens: 3 } }, output: [{ type: 'image_generation_call', result }] }) };
    await assert.rejects(runResponsesAgent(ai, {}, { instructions: '', input: [] }, { toolContext: v3Context({ saveFile: async () => { throw new Error('저장하지 않는다'); } }).context }), e => {
      assert.equal(e.code, code);
      assert.deepEqual(e.usage, { input: 17, output: 4, cacheRead: 3, modelCalls: 1, toolCalls: 0 });
      assert.equal(e.model, 'received-model'); return true;
    });
  }
});

test('failed next request does not count as model response; response-side failure accumulates exactly once', async () => {
  for (const received of [false, true]) {
    let sends = 0;
    const adapter = { send: async () => {
      if (++sends === 1) return { calls: [], more: true, usage: { input: 10, output: 2 }, model: 'first' };
      const e = new Error('safe failure');
      throw received ? responseFailure(e, { input: 7, output: 3, private: 'do not copy' }, 'second') : e;
    }, reply: async () => {}, size: () => 1 };
    await assert.rejects(runToolLoop({ cfg: {} }, {}, adapter, { toolContext: v3Context().context }), e => {
      assert.deepEqual(e.usage, { input: received ? 17 : 10, output: received ? 5 : 2, modelCalls: received ? 2 : 1, toolCalls: 0 });
      assert.equal(e.model, received ? 'second' : 'first'); assert.ok(!JSON.stringify(e).includes('do not copy')); return true;
    });
  }
});
