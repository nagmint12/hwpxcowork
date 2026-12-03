// API 제공자(OpenAI·Gemini·Claude) 요청 꼴 — 주소·인증·첨부·사용량·오류·취소·게이트웨이. 실제 API 는 부르지 않는다(가짜 fetch).
// 2026-12-03: MCP 는 v3 하나 — 실행은 runV2(요청 내용 + 작업 도구), 모델은 finish·edit 로 끝낸다. 예전 연결의 최종 JSON(구조화 출력 스키마·
// 결과 정규화·'이전 실행 결과' 안내)은 지웠다
import test from 'node:test';
import assert from 'node:assert/strict';
import { AiProposer } from '../server/ai.js';
import { openaiTurn, geminiTurn, anthropicTurn, fakeBrief, fakeToolContext } from './helpers/apiv3-fake.mjs';

const input = { brief: fakeBrief({ kind: 'review', label: 'AI 검토', instruction: '간결하게', target: { ref: 's0/p0' } }) };
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
const make = (provider, handler, more = {}) => new AiProposer({ ai: { provider, model: 'test-model', enabled: true, ...more } }, { key: 'unit-test-key', fetch: handler });
const FINISH = [['finish', { no_changes_reason: '대상 문장을 검토했으며 고칠 곳이 없습니다.' }]];
const tools = () => fakeToolContext(['read', 'edit', 'finish']);

test('OpenAI Responses: 첨부 원본·usage 를 처리하고 추론 블록을 본문으로 읽지 않으며 구조화 출력은 없다', async () => {
  let request;
  const ai = make('openai', async (url, init) => {
    request = { url, headers: init.headers, body: JSON.parse(init.body) };
    return json(openaiTurn(FINISH, { model: 'test-openai', usage: { input_tokens: 30, output_tokens: 20 }, extra: [{ type: 'reasoning', summary: [] }] }));
  });
  const context = tools();
  const out = await ai.runV2({ ...input, attachments: [
    { aid: 'a1', name: '자료.pdf', kind: 'pdf', base64: 'PDFTEST' },
    { aid: 'a2', name: '그림.png', kind: 'image', mime: 'image/png', base64: 'IMGTEST' },
    { aid: 'a3', name: '자료.csv', kind: 'sheet', text: '원문,자료' },
  ] }, { toolContext: context });
  assert.equal(request.url, 'https://api.openai.com/v1/responses');
  assert.equal(request.headers.Authorization, 'Bearer unit-test-key');
  assert.equal(request.body.store, false);
  assert.equal(request.body.text?.format, undefined, '구조화 출력(최종 JSON)이 없다');
  // 원본 첨부(PDF·그림)는 이름표 + 원본 블록, 글 첨부(표)는 싣지 않는다(모델이 read 로) — 마지막은 요청 내용
  assert.deepEqual(request.body.input[0].content.map((b) => b.type), ['input_text', 'input_file', 'input_text', 'input_image', 'input_text']);
  assert.equal(request.body.input[0].content[1].file_data, 'data:application/pdf;base64,PDFTEST');
  assert.match(request.body.input[0].content.at(-1).text, /첨부 원본 2개\(id a1·a2\)/);
  assert.deepEqual(context.calls.map((c) => c[0]), ['finish']);
  assert.deepEqual(out.finished, { status: 'done', tool: 'finish' });
  assert.deepEqual(out.usage, { input: 30, output: 20, modelCalls: 1, toolCalls: 1 });
  assert.equal(out.model, 'test-openai');
  assert.equal(ai.agentName, 'OpenAI API');
});

test('Gemini REST: 키는 헤더에만 보내고 그림 첨부는 inlineData 로, 생각 부분은 본문으로 읽지 않는다', async () => {
  let request;
  const ai = make('gemini', async (url, init) => {
    request = { url, headers: init.headers, body: JSON.parse(init.body) };
    const turn = geminiTurn(FINISH, { model: 'test-gemini', usage: { promptTokenCount: 12, candidatesTokenCount: 7 } });
    turn.candidates[0].content.parts.unshift({ thought: true, text: '내부 추론' });
    return json(turn);
  });
  const out = await ai.runV2({ ...input, attachments: [{ aid: 'a1', name: '그림.png', kind: 'image', mime: 'image/png', base64: 'TEST' }] }, { toolContext: tools() });
  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/models/test-model:streamGenerateContent?alt=sse');
  assert.ok(!request.url.includes('unit-test-key'));
  assert.equal(request.headers['x-goog-api-key'], 'unit-test-key');
  assert.equal(request.body.generationConfig.responseMimeType, undefined, '구조화 출력(최종 JSON)이 없다');
  assert.equal(request.body.contents[0].parts[1].inlineData.data, 'TEST');
  assert.deepEqual(out.finished, { status: 'done', tool: 'finish' });
  assert.deepEqual(out.usage, { input: 12, output: 7, modelCalls: 1, toolCalls: 1 });
});

test('API 인증 오류 본문이나 잘못된 출력에 든 키·원문을 오류 기록에 복사하지 않는다', async () => {
  for (const provider of ['openai', 'gemini']) {
    const denied = make(provider, async () => json({ error: { message: 'unit-test-key 민감한 문서 원문' } }, 401));
    await assert.rejects(denied.runV2(input, { toolContext: tools() }), (e) => /HTTP 401/.test(e.message) && !/unit-test-key|민감한/.test(e.message));
    // 도구로 끝내지 않고 글만(키가 든 글) 내면 재촉 뒤 실패 — 오류 글에 그 글을 싣지 않는다
    const malformed = make(provider, async () => provider === 'openai'
      ? json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{unit-test-key' }] }] })
      : json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{unit-test-key' }] } }] }));
    await assert.rejects(malformed.runV2(input, { toolContext: tools() }), (e) => e.code === 'API_MCP_INCOMPLETE' && !/unit-test-key/.test(e.message));
  }
});

test('거절·복구 불가 중단·차단 결과는 완료 데이터로 채택하지 않는다', async () => {
  for (const output of [
    { status: 'incomplete', output: [] },
    { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: '거절' }] }] },
  ]) await assert.rejects(make('openai', async () => json(output)).runV2(input, { toolContext: tools() }));
  for (const output of [
    { promptFeedback: { blockReason: 'SAFETY' } },
    { candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] },
  ]) await assert.rejects(make('gemini', async () => json(output)).runV2(input, { toolContext: tools() }));
});

test('API 호출 전·중 취소가 실제 fetch에 전파되어 결과를 만들지 않는다', async () => {
  const before = new AbortController(); before.abort();
  let calls = 0;
  const ai = make('openai', async (url, init) => { calls++; return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('secret-key')), { once: true })); });
  await assert.rejects(ai.runV2(input, { signal: before.signal, toolContext: tools() })); assert.equal(calls, 0);
  const during = new AbortController(); const context = tools(); const pending = ai.runV2(input, { signal: during.signal, toolContext: context });
  during.abort(); await assert.rejects(pending, /취소/); assert.equal(calls, 1); assert.equal(context.calls.length, 0);
});

test('BAZE 게이트웨이: 제공자별 BAZE 주소·Bearer 인증·추론 강도, 처리자 이름에 경유 표시', async () => {
  const seen = [];
  const handler = async (url, init) => {
    seen.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    if (String(url).includes('/responses')) return json(openaiTurn(FINISH, { model: 'gpt-6.1-sol' }));
    if (String(url).includes(':generateContent') || String(url).includes(':streamGenerateContent')) return json(geminiTurn(FINISH));
    return json(anthropicTurn(FINISH, { model: 'claude-test' }));
  };
  const openai = make('openai', handler, { gateway: 'baze', model: 'gpt-6.1-sol', effort: 'medium' });
  assert.equal(openai.agentName, 'OpenAI API (게이트웨이)');
  await openai.runV2(input, { toolContext: tools() });
  assert.equal(seen[0].url, 'https://api.baze.co/v1/gateway/responses');
  assert.equal(seen[0].headers.get('authorization'), 'Bearer unit-test-key');
  assert.deepEqual(seen[0].body.reasoning, { effort: 'medium' });
  await make('gemini', handler, { gateway: 'baze', effort: 'high' }).runV2(input, { toolContext: tools() });
  assert.equal(seen[1].url, 'https://api.baze.co/v1/gateway/gemini/v1beta/models/test-model:streamGenerateContent?alt=sse');
  assert.equal(seen[1].headers.get('authorization'), 'Bearer unit-test-key');
  assert.equal(seen[1].headers.get('x-goog-api-key'), null);
  assert.deepEqual(seen[1].body.generationConfig.thinkingConfig, { thinkingLevel: 'high' });
  await make('anthropic', handler, { gateway: 'baze', effort: 'low' }).runV2(input, { toolContext: tools() });
  assert.match(seen[2].url, /^https:\/\/api\.baze\.co\/v1\/gateway\/claude\/v1\/messages/);
  assert.equal(seen[2].headers.get('x-api-key'), 'unit-test-key');
  assert.equal(seen[2].body.output_config.effort, 'low');
  // 직접 연결은 effort 를 적었을 때만 reasoning 을 보낸다(추론 없는 모델 보호)
  await make('openai', handler).runV2(input, { toolContext: tools() });
  assert.equal(seen[3].url, 'https://api.openai.com/v1/responses');
  assert.equal(seen[3].body.reasoning, undefined);
  // 사용자 지정 주소: 끝 / 를 떼고, 계정·질의가 든 주소·http 원격 주소는 거절
  await make('openai', handler, { baseUrl: 'https://gateway.example/v1/' }).runV2(input, { toolContext: tools() });
  assert.equal(seen[4].url, 'https://gateway.example/v1/responses');
  for (const baseUrl of ['http://gateway.example/v1', 'https://user:pw@gateway.example/v1', 'https://gateway.example/v1?key=x', 'not a url']) {
    assert.equal(make('openai', handler, { baseUrl }).enabled, false, baseUrl);
  }
  assert.equal(make('openai', handler, { baseUrl: 'http://localhost:4000/v1' }).baseUrl, 'http://localhost:4000/v1');
  assert.equal(make('openai', handler, { gateway: 'unknown' }).enabled, false);
  assert.equal(make('openai', handler, { effort: 'turbo' }).enabled, false);
});

test('게이트웨이 키는 BAZE_API_KEY 에서만 — 제공자 키·키 파일을 게이트웨이로 보내지 않는다', () => {
  const ai = (provider, env, extra = {}) => new AiProposer({ ai: { provider, enabled: true, model: 'test-model', ...extra } }, { env });
  assert.equal(ai('openai', { BAZE_API_KEY: 'baze-key', OPENAI_API_KEY: 'openai-key' }, { gateway: 'baze' }).key, 'baze-key');
  const noKey = ai('anthropic', { ANTHROPIC_API_KEY: 'anthropic-key' }, { gateway: 'baze', keyFile: 'SHOULD-NOT-READ' });
  assert.equal(noKey.enabled, false); assert.match(noKey.reason, /BAZE_API_KEY/);
  assert.equal(ai('gemini', { GOOGLE_API_KEY: 'google-key' }, { gateway: 'baze' }).enabled, false);
  assert.equal(ai('openai', { CUSTOM_GATEWAY_KEY: 'custom' }, { baseUrl: 'https://gateway.example/v1', keyEnv: 'CUSTOM_GATEWAY_KEY' }).key, 'custom');
  assert.equal(ai('openai', {}, { baseUrl: 'https://gateway.example/v1', keyFile: 'SHOULD-NOT-READ' }).enabled, false);
  // 임의 주소는 keyEnv 를 꼭 밝힌다 — 환경의 OPENAI_API_KEY 를 그 주소로 보내지 않는다(BAZE 와 함께 줘도 같다)
  for (const extra of [{ baseUrl: 'https://gateway.example/v1' }, { gateway: 'baze', baseUrl: 'https://gateway.example/v1' }]) {
    const unsafe = ai('openai', { OPENAI_API_KEY: 'openai-key', BAZE_API_KEY: 'baze-key' }, extra);
    assert.equal(unsafe.enabled, false); assert.equal(unsafe.key, null); assert.match(unsafe.reason, /keyEnv/);
  }
});

test('제공자별 환경키 선택, 모델 누락·호출 꺼짐·알 수 없는 제공자 검사', async () => {
  const ai = (provider, env, extra = {}) => new AiProposer({ ai: { provider, enabled: true, model: 'test-model', ...extra } }, { env });
  assert.equal(ai('openai', { OPENAI_API_KEY: 'test-openai' }).key, 'test-openai');
  assert.equal(ai('gemini', { GOOGLE_API_KEY: 'test-google' }).key, 'test-google');
  assert.equal(ai('claude', { ANTHROPIC_API_KEY: 'test-anthropic' }).provider, 'anthropic');
  assert.equal(ai('openai', { ANTHROPIC_API_KEY: 'wrong-provider' }).enabled, false);
  assert.equal(ai('openai', { OPENAI_API_KEY: 'test' }, { enabled: false }).enabled, false);
  assert.equal(ai('openai', { OPENAI_API_KEY: 'test' }, { model: null }).enabled, false);
  assert.equal(ai('invalid', {}).enabled, false);
});
