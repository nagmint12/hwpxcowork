// [hwpx-cowork] 2026-12-29 AI 회사가 보낸 오류를 바꾸지 않고 보인다(server/provider-error.js) — 본문은 실제로 받은 것(네 경로 실험 3라운드·abcd 실험)이다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { AiProposer } from '../server/ai.js';
import { cleanSource, connectionCause, httpFailure, keepFirst, limitText, maskSecrets, readError, runnerFailure, withSource, SOURCE_MAX } from '../server/provider-error.js';
import { messageFromSse, responseFromSse, geminiResponseFromSse } from '../server/api-messages-stream.js';
import { codexErrorText } from '../server/codex-ai.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { GoogleCliProposer } from '../server/google-cli-ai.js';
import { createApiWorker } from '../server/worker.js';

const PREFILL = 'This model does not support assistant message prefill. The conversation must end with a user message.';
const PAIR = 'messages.5: `tool_use` ids were found without `tool_result` blocks immediately after: toolu_013252SMgN4fetvStqiiDdkr, toolu_01Bf8E9EH4Div2AwejB63svd. Each `tool_use` block must have a corresponding `tool_result` block in the next message.';
const CLAUDE = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: PREFILL }, request_id: 'req_011CTestAbCdEf' });
const QUOTA = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h44m6s.';
const KEY = 'unit-test-key-1234567890';
const json = (v, status = 200, headers = {}) => new Response(typeof v === 'string' ? v : JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
const tools = () => { const c = { surface: 'v3', finished: null, tools: [{ name: 'finish', description: '', parameters: { type: 'object', properties: {} } }], call: async (name) => { if (name === 'finish') c.finished = { status: 'done', tool: 'finish' }; return { content: [{ type: 'text', text: '{}' }] }; } }; return c; };
const input = { brief: { surface: 'v3', doc_id: 'd', request_id: 1, attempt: 1, status: 'working', instruction: '시험' } };
const make = (provider, fetch) => new AiProposer({ ai: { enabled: true, provider, model: 'test-model' } }, { key: KEY, fetch, label: 'test-model · 개인 키' });
const failing = async (provider, answer) => { try { await make(provider, async () => answer()).runV2(input, { toolContext: tools() }); } catch (e) { return e; } throw new Error('거절되지 않음'); };

test('① 세 회사의 거절: 누구나 보는 글은 상태와 종류 이름, 원문은 한 글자도 바꾸지 않고 source 에', async () => {
  const claude = await failing('anthropic', () => json(CLAUDE, 400));
  assert.equal(claude.message, 'Claude API 오류 HTTP 400(요청 거절 · invalid_request_error)'); assert.equal(claude.source.message, PREFILL); assert.equal(claude.code, 'API_TOOLS_UNAVAILABLE', '첫 요청부터 거절 — 실행기를 멈추는 종류 이름은 그대로');
  assert.deepEqual([claude.source.who, claude.source.status, claude.source.type], ['Claude API', 400, 'invalid_request_error']);
  assert.ok(!/확인하세요|도구 규격|개인 키/.test(claude.message), '짐작한 까닭을 적지 않고, 표시 이름(모델 · 개인 키)을 오류 이름으로 쓰지 않는다');
  const openai = await failing('openai', () => json({ error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', param: null, code: 'insufficient_quota' } }, 429));
  assert.equal(openai.message, 'OpenAI API 오류 HTTP 429(사용 한도 · insufficient_quota)'); assert.equal(openai.source.message, 'You exceeded your current quota, please check your plan and billing details.'); assert.equal(openai.code, 'API_HTTP');
  const gemini = await failing('gemini', () => json([{ error: { code: 403, message: 'Generative Language API has not been used in project 123 before or it is disabled.', status: 'PERMISSION_DENIED' } }], 403));
  assert.equal(gemini.message, 'Gemini API 오류 HTTP 403(권한 없음 · PERMISSION_DENIED)'); assert.match(gemini.source.message, /^Generative Language API has not been used/);
});
test('② 비밀만 가린다 — 키·토큰·메일·조직 번호. 도구 호출 번호·모델 이름·수는 그대로', async () => {
  const e = await failing('openai', () => json({ error: { message: `Incorrect API key provided: ${KEY}. org-AbCdEf1234567890Gh a.b@c.org Bearer abcdefgh12345678`, type: 'invalid_request_error', code: 'invalid_api_key' } }, 401));
  assert.equal(e.source.message, 'Incorrect API key provided: <키>. <조직> <메일> Bearer <토큰>'); assert.ok(!JSON.stringify([e.message, e.source]).includes(KEY)); assert.equal(e.message, 'OpenAI API 오류 HTTP 401(인증 실패 · invalid_request_error/invalid_api_key)');
  assert.equal(maskSecrets(PAIR), PAIR); assert.equal(maskSecrets('sk-proj-abcdefgh1234 AIzaSyA1234567890 baze_TEST_KEY_abcdefWXYZ sk-ant-api03-ab**********yz.'), '<키> <키> <키> <키>.');
  for (const plain of ['Basic authentication is not supported', 'use bearer authentication', '@openai/codex@0.50.0', 'hwpx-cowork-editor', 'sk-learning-model', 'org-administrators only', 'Bearer Authorization']) assert.equal(maskSecrets(plain), plain, '낱말은 그대로');
  const key = 'QWERTYAb3dEf6hIj9kLm2nOp5qRs8t'; assert.ok(!httpFailure('AI', 502, `upstream rejected ${'x'.repeat(272)} ${key} tail`, { secrets: [key] }).source.message.includes('QWERTY'), '자르는 자리에 걸친 키도 남지 않는다'); assert.equal(maskSecrets('prompt is too long: 1012345 tokens > 1000000 maximum (user-specified claude-opus-5-6)'), 'prompt is too long: 1012345 tokens > 1000000 maximum (user-specified claude-opus-5-6)');
  assert.equal(maskSecrets("open 'C:\\Users\\someone\\내 문서\\비밀 계획.docx' 실패", { local: true }), "open '<경로>' 실패"); assert.equal(maskSecrets('at C:\\Users\\someone\\a.js:3 end', { local: true }), 'at <경로> end'); assert.equal(maskSecrets('/mnt/data/a.png'), '/mnt/data/a.png', 'API 글의 경로는 그대로');
});
test('③ JSON 이 아닌 답·본문 없는 답·연결 실패·스트림 오류·막힌 답도 있는 그대로', async () => {
  assert.deepEqual(readError('<html><head><title>502 Bad Gateway</title></head><body>x</body></html>'), { type: null, message: '502 Bad Gateway', max: 300 }); assert.equal(readError('<html></html>'), null); assert.equal(readError(''), null);
  assert.equal(readError('upstream connect error').message, 'upstream connect error'); assert.equal(readError({ detail: 'Not authorized' }).message, 'Not authorized'); assert.equal(readError({ error: 'plain text' }).message, 'plain text');
  const none = httpFailure('Claude API', 529, ''); assert.equal(none.message, 'Claude API 오류 HTTP 529(회사 서버 과부하)'); assert.equal(none.source, undefined);
  const net = await failing('anthropic', () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.anthropic.com'), { code: 'ENOTFOUND' }) }); });
  assert.equal(net.message, 'Claude API에 연결하지 못했습니다(ENOTFOUND)'); assert.equal(connectionCause(new Error('x')), '');
  const sse = (text) => new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const over = await failing('anthropic', () => sse('event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n')); assert.equal(over.message, 'Claude API 응답이 오류로 끝났습니다(overloaded_error)'); assert.equal(over.source.message, 'Overloaded');
  for (const [parse, text, detail] of [[messageFromSse, 'data: {"type":"error","error":{"type":"api_error","message":"Internal"}}\n\n', 'Internal'], [responseFromSse, 'data: {"type":"response.failed","response":{"error":{"code":"server_error","message":"The server had an error"}}}\n\n', 'The server had an error'], [geminiResponseFromSse, 'data: {"error":{"code":503,"status":"UNAVAILABLE","message":"The model is overloaded."}}\n\n', 'The model is overloaded.']]) assert.throws(() => parse(text), (e) => e.code === 'API_STREAM_ERROR' && e.detail === detail);
  const blocked = await failing('gemini', () => json({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT', blockReasonMessage: 'The prompt was blocked.' } })); assert.equal(blocked.message, 'Gemini API가 요청을 막았습니다(PROHIBITED_CONTENT)'); assert.equal(blocked.source.message, 'The prompt was blocked.');
  const refused = await failing('anthropic', () => json({ id: 'm', role: 'assistant', content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: 'This request was declined.' }, usage: { input_tokens: 1, output_tokens: 1 } })); assert.equal(refused.message, '모델이 요청을 거절했습니다 (cyber)'); assert.equal(refused.source.message, 'This request was declined.');
  const half = await failing('openai', () => json({ status: 'failed', output: [], error: { code: 'server_error', message: 'The model failed to generate a response.' } })); assert.equal(half.message, 'OpenAI API 응답이 끝나지 않았습니다(failed · server_error)'); assert.equal(half.source.message, 'The model failed to generate a response.');
});
test('④ 꼴을 바꿔 다시 보낸 뒤의 거절이 처음 까닭을 가리지 않고, 일하던 도중의 거절도 도구 지원 문제로 바꿔 적지 않는다', async () => {
  const first = { message: 'tools.0: web_search is not enabled for this organization.' }; let n = 0;
  const e = await failing('anthropic', () => json({ type: 'error', error: { type: 'invalid_request_error', message: n++ ? 'max_tokens: 64000 > 8192' : first.message } }, 400));
  assert.equal(e.source.message, `max_tokens: 64000 > 8192 (맨 처음 거절: ${first.message})`); assert.equal(keepFirst(new Error('x'), null).source, undefined);
  let k = 0; const late = await failing('anthropic', () => (k++ ? json(CLAUDE, 400) : json({ id: 'm1', role: 'assistant', model: 'test', content: [{ type: 'tool_use', id: 't1', name: 'read', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } })));
  assert.equal(late.code, 'API_TOOLS_UNAVAILABLE', '실행기를 멈추는 종류 이름은 예전 그대로'); assert.equal(late.source.message, PREFILL); assert.equal(late.message, 'Claude API 오류 HTTP 400(요청 거절 · invalid_request_error)');
});
test('⑤ 사용 한도와 풀리는 때(회사가 적은 것만) · 문맥 길이 같은 다른 limit 은 사용 한도가 아니다', () => {
  assert.equal(limitText(QUOTA), '사용 한도에 도달했습니다(풀리는 때: 2h44m6s 뒤)'); assert.equal(limitText("You've hit your limit · resets 3pm (Asia/Seoul)"), '사용 한도에 도달했습니다(풀리는 때: 3pm (Asia/Seoul))');
  assert.equal(limitText("You've hit your usage limit. Upgrade to Pro or try again in 3 days 4 hours 5 minutes."), '사용 한도에 도달했습니다(풀리는 때: 3 days 4 hours 5 minutes 뒤)'); assert.match(limitText('Claude AI usage limit reached|1794600000'), /^사용 한도에 도달했습니다\(풀리는 때: \d+월 \d+일 \d\d:\d\d\)$/);
  assert.equal(limitText('Weekly limit reached'), '사용 한도에 도달했습니다'); for (const t of ['input exceeds the context limit', 'messages.429: invalid', 'max output limit is 64000', 'Not logged in', '']) assert.equal(limitText(t), '', t);
});
test('⑥ 실행기 글: 우리 글은 그대로, Node 오류는 이름만(원문은 따로) · Codex JSON 기록의 오류 글 · 서버가 받는 원문 칸 다듬기', () => {
  assert.deepEqual(runnerFailure(Object.assign(new Error('Codex가 작업을 완료하지 못했습니다'), { cutOff: 'CLI 종료 코드 2' })), { error: 'Codex가 작업을 완료하지 못했습니다(CLI 종료 코드 2)', source: null });
  const node = runnerFailure(Object.assign(new Error("ENOENT: no such file or directory, open 'C:\\Users\\someone\\x'"), { code: 'ENOENT' })); assert.equal(node.error, '실행기 안에서 오류가 났습니다(ENOENT)'); assert.equal(node.source.message, "ENOENT: no such file or directory, open '<경로>'"); assert.equal(runnerFailure(new Error('HTTP 502')).error, '중앙 서버 응답 HTTP 502');
  // 한글이 들었어도 우리 글이 아니면(파일 이름·지시 조각) 누구나 보는 글에 싣지 않는다 — 원문 칸에만
  const file = runnerFailure(Object.assign(new Error("EPERM: operation not permitted, open 'C:\\Users\\kim\\내 문서\\인사 비밀.docx'"), { code: 'EPERM', errno: -4048, syscall: 'open' })); assert.equal(file.error, '실행기 안에서 오류가 났습니다(EPERM)'); assert.equal(file.source.message, "EPERM: operation not permitted, open '<경로>'");
  let parse; try { JSON.parse('비밀 지시 내용'); } catch (e) { parse = runnerFailure(e); } assert.equal(parse.error, '실행기 안에서 오류가 났습니다(SyntaxError)'); assert.match(parse.source.message, /비밀 지시 내용/);
  const big = runnerFailure(new Error('가'.repeat(4500))); assert.equal([...big.error].length, 481); assert.ok([...big.source.message].length > 1900, '긴 글은 잘라 닫고, 원문 칸에 더 싣는다');
  assert.equal(codexErrorText('{"type":"thread.started","thread_id":"a"}\n{"type":"error","message":"Reconnecting... 1/5"}\n{"type":"turn.failed","error":{"message":"You\'ve hit your usage limit."}}\n'), "You've hit your usage limit."); assert.equal(codexErrorText('{"type":"error","message":"stream disconnected"}'), 'stream disconnected'); assert.equal(codexErrorText('{"type":"item.completed","item":{"text":"\\"error\\""}}'), '');
  const long = cleanSource({ who: 'X', message: '가'.repeat(5000), extra: 1 }); assert.equal([...long.message].length, SOURCE_MAX + [...' …(뒤 3000자 생략)'].length); assert.deepEqual(cleanSource(long), long, '다시 다듬어도 같다'); assert.equal(long.extra, undefined);
  for (const bad of [null, 'x', [], {}, { message: 1 }, { message: ' ' }]) assert.equal(cleanSource(bad), null); assert.equal(withSource('글', null), '글'); assert.equal(withSource('글', { message: 'abc' }), '글 — 원문: abc'); assert.equal(withSource('글 abc', { message: 'abc' }), '글 abc', '이미 든 글은 되풀이하지 않는다');
});
test('⑦ 처음부터 끝까지: 실행기 실패 → 요청한 사람·관리자는 원문까지, 다른 참여자는 사실만 · 다시 요청하면 지워진다', { timeout: 60000 }, async (t) => {
  const srv = await startServer({ ai: 'off' }); t.after(() => srv.stop()); const lines = [];
  const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx')); const D = `/api/docs/${doc.id}`;
  const ai = { async runV2() { throw Object.assign(new Error('Antigravity CLI 사용 한도에 도달했습니다(풀리는 때: 2h44m6s 뒤)'), { code: 'GOOGLE_CLI_FAILED', source: { who: 'Antigravity CLI', message: QUOTA } }); } };
  const { request } = await srv.api('a')(`${D}/requests`, { method: 'POST', body: { kind: 'review', target: { ref: 's0/p1' }, instruction: '시험 요청', route: 'queue' } });
  const worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: '시험 실행기', timing: { pollMs: 80, connectTimeoutMs: 3000, callTimeoutMs: 15000, backoffMs: 30, maxBackoffMs: 60, deadMs: 5000 }, log: (l) => lines.push(String(l)) }).start(); t.after(() => worker.stop());
  const get = (who) => srv.api(who)(`${D}/requests/${request.rid}`); for (let i = 0; i < 300 && (await get('a')).status !== 'failed'; i++) await new Promise((r) => setTimeout(r, 50));
  const own = await get('a'); const other = await get('b'); const admin = await srv.api('admin')(`${D}/requests/${request.rid}`);
  const plain = 'Antigravity CLI 사용 한도에 도달했습니다(풀리는 때: 2h44m6s 뒤)'; assert.equal(own.error, `${plain} — 원문: ${QUOTA}`); assert.equal(admin.error, own.error); assert.equal(other.instructionHidden, true); assert.equal(other.error, plain, '다른 참여자에게는 사실만');
  for (const v of [own, other, admin]) assert.equal(v.errorSource, undefined, '원문 칸 자체는 내보내지 않는다'); assert.ok(!JSON.stringify(await srv.api('b')(D)).includes('Individual quota')); assert.ok(!JSON.stringify(await srv.api('b')(`${D}/history`)).includes('Individual quota'));
  assert.ok(lines.some((l) => l === `개인 AI 처리에 실패했습니다: ${own.error}`), lines.join('\n')); await worker.stop();
  const again = await srv.api('a')(`${D}/requests/${request.rid}/retry`, { method: 'POST' }); assert.equal((again.request || again).error, null); assert.ok(!JSON.stringify(await get('a')).includes('Individual quota'));
});
test('⑧ Antigravity 가 실제로 보낸 한도 답(result.error)이 실행기 오류의 글과 원문이 된다', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-quota-')); t.after(() => { assert.equal(path.dirname(base), os.tmpdir()); fs.rmSync(base, { recursive: true, force: true }); });
  const script = path.join(base, 'fake-agy.mjs'); fs.writeFileSync(script, `if (process.argv.includes('--help')) { console.log('-p --print --prompt --input-format --output-format --disable-slash-commands --mode --settings --effort --extensions --allowed-mcp-server-names --approval-mode --conversation --add-dir --model'); process.exit(0); }
console.log(JSON.stringify({ event: 'init', init: { model: 'gemini-4-neon-xhigh' }, conversation_id: 'c1' })); console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'c1', status: 'ERROR', response: '', error: ${JSON.stringify(QUOTA)}, usage: { input_tokens: 5, output_tokens: 1 }, finished_reason: 'error' } }));
console.error('error: ${QUOTA}\\nsecret-stderr-line'); process.exit(1);`);
  const ai = new GoogleCliProposer({ provider: 'antigravity' }, { tempRoot: base, env: { ...process.env }, resolveCommand: async () => ({ file: process.execPath, args: [script] }) });
  await assert.rejects(ai.runMcp({ type: 'request', docId: 'd', requestId: 1, attempt: 1, surface: 'v3' }, { url: 'http://localhost:8787/mcp', token: 'fake-token-123456', session: 'test-session', brief: input.brief }), (e) => {
    assert.equal(e.code, 'GOOGLE_CLI_FAILED', e.message); assert.equal(e.message, 'Antigravity CLI 사용 한도에 도달했습니다(풀리는 때: 2h44m6s 뒤)'); assert.deepEqual(e.source, { who: 'Antigravity CLI', message: QUOTA }); assert.ok(!JSON.stringify(e.source).includes('secret-stderr-line'), '그대로의 stderr 는 싣지 않는다'); return true;
  });
});
