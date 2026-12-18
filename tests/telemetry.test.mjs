// AI 작업 텔레메트리(server/telemetry.js — OTLP/HTTP JSON, 기본 끔) 시험. 실제 수집기·유료 AI 없이:
//  · 단위: 정해진 추적 번호, OTLP JSON 꼴(16진 번호·나노초 글·형 붙은 속성), 글 싣기 끔/켬·자르기, 모아 보내기, 실패 견딤, 큐 한도, 꺼짐 = fetch 없음, 설정·환경 변수
//  · 임시 서버(tests/helpers/server.mjs — 임시 data·빈 포트) + 가짜 수집기: MCP v3 로 맡기 → 읽기 → 고치기(done) → 실행기의 사용량 보고,
//    질문으로 끝난 시도 → 답 → 다음 시도 취소, 서버 AI(모의) 실행이 같은 추적 번호로 도착하는지
//   node --test tests/telemetry.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTelemetry, traceIds, toolErrorCode, hwpxRequestEnd, officeRequestEnd, tracesUrl, NOOP_TELEMETRY, MAX_QUEUE, traceOfficeToolCall, traceOfficeRequestEnd } from '../server/telemetry.js';
import { normalizeTelemetry, parseOtlpHeaders } from '../server/config.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 가짜 fetch: 받은 POST 를 모은다. respond(i) → { status } 또는 던짐 */
function fakeFetch(respond = () => ({ status: 200 })) {
  const calls = [];
  const fn = async (url, init) => {
    const i = calls.length;
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = await respond(i);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, arrayBuffer: async () => new ArrayBuffer(0) };
  };
  fn.calls = calls;
  fn.spans = () => calls.flatMap((c) => c.body.resourceSpans.flatMap((rs) => rs.scopeSpans.flatMap((ss) => ss.spans)));
  return fn;
}
const attrsOf = (span) => Object.fromEntries((span.attributes || []).map((a) => [a.key, a.value]));
const val = (v) => (v == null ? undefined : v.stringValue ?? (v.intValue != null ? Number(v.intValue) : v.boolValue ?? v.doubleValue));
const flat = (span) => Object.fromEntries(Object.entries(attrsOf(span)).map(([k, v]) => [k, val(v)]));
const on = (more = {}) => ({ enabled: true, endpoint: 'http://collector.test:4318', flushMs: 60000, ...more });

test('추적 번호: 문서·요청·시도에서 정해진 값(sha256 앞부분), 시도가 다르면 다른 추적', () => {
  const a = traceIds('d1', 3, 1);
  assert.equal(a.traceId, sha('d1:3:1').slice(0, 32));
  assert.equal(a.spanId, sha('d1:3:1:root').slice(0, 16));
  assert.match(a.traceId, /^[0-9a-f]{32}$/); assert.match(a.spanId, /^[0-9a-f]{16}$/);
  assert.deepEqual(traceIds('d1', 3, 1), a);
  assert.notEqual(traceIds('d1', 3, 2).traceId, a.traceId);
  assert.equal(tracesUrl('http://h:4318/'), 'http://h:4318/v1/traces');
  assert.equal(tracesUrl('http://h:4318/v1/traces'), 'http://h:4318/v1/traces');
});

test('오류 코드: 오류(CODE) 머리 · JSON error · 오류 아님', () => {
  assert.equal(toolErrorCode({ isError: true, content: [{ type: 'text', text: '오류(CLAIMED): 다른 세션' }] }), 'CLAIMED');
  assert.equal(toolErrorCode({ isError: true, content: [{ type: 'text', text: '{"status":"error","error":"ASK_MODE"}' }] }), 'ASK_MODE');
  assert.equal(toolErrorCode({ isError: true, content: [{ type: 'text', text: '그냥 실패' }] }), 'ERR');
  assert.equal(toolErrorCode({ content: [{ type: 'text', text: '오류(X): 아님' }] }), null);
});

test('설정: 기본 끔 · HWPX_COWORK_OTEL_ENDPOINT 는 켬 · 표준 OTEL_* 는 주소·머리글·이름만 · OTEL_SDK_DISABLED', () => {
  const d = normalizeTelemetry(undefined, {});
  assert.deepEqual({ ...d }, { enabled: false, endpoint: '', headers: {}, serviceName: 'hwpx-cowork', content: false, maxAttrChars: 4000, flushMs: 5000 });
  assert.equal(normalizeTelemetry({ enabled: true }, {}).enabled, false, '주소가 없으면 끈다');
  assert.equal(normalizeTelemetry({ enabled: true, endpoint: 'ftp://x' }, {}).enabled, false, 'http(s) 만');
  const own = normalizeTelemetry({}, { HWPX_COWORK_OTEL_ENDPOINT: 'http://a:4318/' });
  assert.equal(own.enabled, true); assert.equal(own.endpoint, 'http://a:4318');
  const std = normalizeTelemetry({ endpoint: 'http://cfg:4318', headers: { 'X-A': '1', 'bad name': 'x', 'X-B': 'a\r\nb' } },
    { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://env:4318', OTEL_EXPORTER_OTLP_HEADERS: 'X-A=2, Authorization=Bearer%20t', OTEL_SERVICE_NAME: 'svc' });
  assert.equal(std.enabled, false, '표준 주소만으로는 켜지 않는다');
  assert.equal(std.endpoint, 'http://env:4318', '환경 변수가 설정을 이긴다');
  assert.deepEqual(std.headers, { 'X-A': '2', Authorization: 'Bearer t' });
  assert.equal(std.serviceName, 'svc');
  assert.equal(normalizeTelemetry({ enabled: true, endpoint: 'http://a' }, { OTEL_SDK_DISABLED: 'true' }).enabled, false);
  assert.equal(normalizeTelemetry({ maxAttrChars: 5 }, {}).maxAttrChars, 64);
  assert.equal(normalizeTelemetry({ content: 'yes' }, {}).content, false, 'content 는 true 일 때만');
  assert.deepEqual(parseOtlpHeaders('a=1,b = x%3Dy ,=z,c'), { a: '1', b: 'x=y' });
});

test('꺼져 있으면 아무것도 보내지 않는다(fetch 를 부르지 않음)', async () => {
  const f = fakeFetch();
  for (const cfg of [undefined, {}, { enabled: false, endpoint: 'http://x' }, { enabled: true, endpoint: '' }]) {
    const t = createTelemetry(cfg, { fetch: f });
    assert.equal(t, NOOP_TELEMETRY);
    t.toolCall({ docId: 'd', rid: 1, tool: 'read', start: 1, end: 2 }); t.requestEnd({ docId: 'd', rid: 1 }); t.usage({ docId: 'd', rid: 1, usage: { input: 1 } });
    await t.flush(); await t.close();
  }
  assert.equal(f.calls.length, 0);
});

test('OTLP JSON 꼴: 뿌리·도구·사용량 구간이 한 추적, 형 붙은 속성, 글은 싣지 않음(content 끔), 머리글', async () => {
  const f = fakeFetch();
  const t = createTelemetry(on({ headers: { Authorization: 'Bearer k' } }), { fetch: f, serviceVersion: '9.9.9' });
  const T0 = Date.parse('2026-12-03T01:00:00.000Z');
  t.toolCall({ docId: 'd1', kind: 'hwpx', rid: 5, attempt: 2, surface: 'v3', tool: 'edit', start: T0 + 1000, end: T0 + 1500, args: { ops: [{ op: 'replace', with: '비밀 글' }] }, result: { content: [{ type: 'text', text: '결과 글' }] }, agent: 'TestAgent' });
  t.toolCall({ docId: 'd1', rid: 5, attempt: 2, surface: 'v3', tool: 'read', start: T0 + 1600, end: T0 + 1700, isError: true, code: 'BAD_ARGS' });
  t.requestEnd({ docId: 'd1', kind: 'hwpx', rid: 5, attempt: 2, mode: 'instruct', status: 'failed', claimedAt: '2026-12-03T01:00:00.000Z', queuedAt: '2026-12-03T00:59:00.000Z', endedAt: T0 + 2000,
    runKind: 'runner-a', agent: 'TestAgent', proposals: 3, memos: 1, error: '실행 실패', model: 'm1', usage: { input: 10, output: 2 }, instruction: '지시 원문' });
  t.usage({ docId: 'd1', rid: 5, attempt: 2, usage: { input: 100, output: 20, cacheRead: 7 }, model: 'm1', at: T0 + 3000 });
  assert.equal(f.calls.length, 0, '모아서 보낸다');
  await t.flush();
  assert.equal(f.calls.length, 1);
  const call = f.calls[0];
  assert.equal(call.url, 'http://collector.test:4318/v1/traces');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers['content-type'], 'application/json'); assert.equal(call.init.headers.Authorization, 'Bearer k');
  const rs = call.body.resourceSpans[0];
  const res = Object.fromEntries(rs.resource.attributes.map((a) => [a.key, val(a.value)]));
  assert.equal(res['service.name'], 'hwpx-cowork'); assert.equal(res['service.version'], '9.9.9');
  assert.equal(rs.scopeSpans[0].scope.name, 'hwpx-cowork.ai');
  const spans = f.spans();
  assert.equal(spans.length, 4);
  const ids = traceIds('d1', 5, 2);
  for (const s of spans) {
    assert.equal(s.traceId, ids.traceId); assert.match(s.spanId, /^[0-9a-f]{16}$/);
    assert.match(s.startTimeUnixNano, /^\d+$/); assert.match(s.endTimeUnixNano, /^\d+$/);
    assert.ok(BigInt(s.endTimeUnixNano) >= BigInt(s.startTimeUnixNano));
    assert.equal(s.kind, 1);
    for (const a of s.attributes) assert.equal(Object.keys(a.value).length, 1, `형 하나: ${a.key}`);
  }
  const root = spans.find((s) => s.name === 'ai.request');
  assert.equal(root.spanId, ids.spanId); assert.equal(root.parentSpanId, undefined);
  assert.equal(root.startTimeUnixNano, `${T0}000000`, '시작 = 맡은 때');
  assert.equal(root.endTimeUnixNano, `${T0 + 2000}000000`);
  assert.deepEqual(root.status, { code: 2, message: '실행 실패' });
  const ra = flat(root);
  assert.equal(attrsOf(root)['hwpx.request.id'].intValue, '5', '정수는 intValue 글');
  assert.equal(attrsOf(root)['hwpx.request.claimed'].boolValue, true);
  assert.deepEqual([ra['hwpx.doc.id'], ra['hwpx.doc.kind'], ra['hwpx.request.attempt'], ra['hwpx.request.mode'], ra['hwpx.request.status'], ra['hwpx.runner.kind'], ra['hwpx.agent'], ra['hwpx.proposals'], ra['hwpx.memos']],
    ['d1', 'hwpx', 2, 'instruct', 'failed', 'runner-a', 'TestAgent', 3, 1]);
  assert.equal(ra['gen_ai.operation.name'], 'invoke_agent'); assert.equal(ra['gen_ai.request.model'], 'm1');
  assert.equal(ra['gen_ai.usage.input_tokens'], 10); assert.equal(ra['hwpx.request.wait_ms'], 60000); assert.equal(ra['hwpx.request.error'], '실행 실패');
  assert.equal(ra['hwpx.request.instruction'], undefined, '글은 content 일 때만');
  const edit = spans.find((s) => s.name === 'tool edit');
  assert.equal(edit.parentSpanId, ids.spanId);
  const ea = flat(edit);
  assert.deepEqual([ea['gen_ai.operation.name'], ea['gen_ai.tool.name'], ea['hwpx.mcp.surface'], ea['hwpx.tool.outcome'], ea['hwpx.request.id']], ['execute_tool', 'edit', 'v3', 'ok', 5]);
  assert.equal(ea['gen_ai.tool.call.arguments'], undefined); assert.equal(ea['gen_ai.tool.call.result'], undefined);
  assert.equal(edit.status, undefined);
  const bad = spans.find((s) => s.name === 'tool read');
  assert.deepEqual(bad.status, { code: 2, message: 'BAD_ARGS' }); assert.equal(flat(bad)['error.type'], 'BAD_ARGS'); assert.equal(flat(bad)['hwpx.tool.outcome'], 'error');
  const use = spans.find((s) => s.name === 'ai.usage');
  assert.equal(use.parentSpanId, ids.spanId);
  assert.equal(use.events[0].name, 'ai.usage'); assert.equal(use.events[0].timeUnixNano, `${T0 + 3000}000000`);
  const ua = Object.fromEntries(use.events[0].attributes.map((a) => [a.key, val(a.value)]));
  assert.deepEqual([ua['gen_ai.usage.input_tokens'], ua['gen_ai.usage.output_tokens'], ua['hwpx.usage.cache_read_tokens'], ua['gen_ai.request.model']], [100, 20, 7, 'm1']);
  assert.equal(JSON.stringify(call.body).includes('비밀 글'), false);
  await t.close();
});

test('글 싣기(content 켬)와 속성 자르기(maxAttrChars)', async () => {
  const f = fakeFetch();
  const t = createTelemetry(on({ content: true, maxAttrChars: 64 }), { fetch: f });
  t.toolCall({ docId: 'd', rid: 1, attempt: 1, tool: 'edit', start: 1, end: 2, args: { text: '가'.repeat(500) }, result: { content: [{ type: 'text', text: '나'.repeat(300) }, { type: 'image', data: 'x' }] } });
  t.requestEnd({ docId: 'd', rid: 1, attempt: 1, status: 'done', instruction: '지시'.repeat(100), summary: '요약' });
  await t.close();
  const spans = f.spans();
  const ea = flat(spans.find((s) => s.name === 'tool edit'));
  assert.ok(ea['gen_ai.tool.call.arguments'].startsWith('{"text":"가'));
  assert.equal(ea['gen_ai.tool.call.arguments'].length, 64, '자른 글 = 한도(… 포함)');
  assert.ok(ea['gen_ai.tool.call.arguments'].endsWith('…'));
  assert.equal(ea['gen_ai.tool.call.result'].length, 64);
  const ra = flat(spans.find((s) => s.name === 'ai.request'));
  assert.equal(ra['hwpx.request.instruction'].length, 64); assert.equal(ra['hwpx.request.summary'], '요약');
});

test('모아 보내기: 100개가 차면 타이머 없이 보내고, 남은 것은 flush·close 가 보낸다', async () => {
  const f = fakeFetch();
  const t = createTelemetry(on(), { fetch: f });
  for (let i = 0; i < 99; i++) t.toolCall({ docId: 'd', tool: 'read', start: i, end: i + 1 });
  await sleep(30);
  assert.equal(f.calls.length, 0, '99개는 기다린다');
  t.toolCall({ docId: 'd', tool: 'read', start: 1, end: 2 });
  await sleep(30);
  assert.equal(f.calls.length, 1); assert.equal(f.spans().length, 100);
  for (let i = 0; i < 5; i++) t.toolCall({ docId: 'd', tool: 'read', start: i, end: i + 1 });
  await t.close();
  assert.equal(f.spans().length, 105);
  t.toolCall({ docId: 'd', tool: 'read', start: 1, end: 2 }); await t.flush();
  assert.equal(f.spans().length, 105, '닫은 뒤에는 받지 않는다');
  // 요청 번호 없는 도구 호출은 따로 선 추적(무작위)
  assert.equal(new Set(f.spans().map((s) => s.traceId)).size, 105);
});

test('주기 보내기(flushMs) — 타이머가 모은 것을 보낸다', async () => {
  const f = fakeFetch();
  const t = createTelemetry(on({ flushMs: 100 }), { fetch: f });
  t.requestEnd({ docId: 'd', rid: 1, attempt: 1, status: 'done' });
  for (let i = 0; i < 40 && !f.calls.length; i++) await sleep(25);
  assert.equal(f.calls.length, 1);
  await t.close();
});

test('실패 견딤: 수집기 오류·연결 실패에도 던지지 않고 버리며, 경고는 한 번(1분), 다음 보내기는 된다', async () => {
  const warns = [];
  const f = fakeFetch((i) => { if (i === 0) throw new Error('ECONNREFUSED'); if (i === 1) return { status: 500 }; return { status: 200 }; });
  const t = createTelemetry(on(), { fetch: f, warn: (m) => warns.push(m) });
  t.requestEnd({ docId: 'd', rid: 1, attempt: 1, status: 'done' });
  await t.flush();
  t.requestEnd({ docId: 'd', rid: 2, attempt: 1, status: 'done' });
  await t.flush();
  t.requestEnd({ docId: 'd', rid: 3, attempt: 1, status: 'done' });
  await t.flush();
  assert.equal(f.calls.length, 3);
  assert.deepEqual({ ...t.stats(), queued: undefined }, { enabled: true, queued: undefined, sent: 1, dropped: 2, failedPosts: 2 });
  assert.equal(warns.length, 1); assert.match(warns[0], /collector\.test:4318/); assert.doesNotMatch(warns[0], /Bearer/);
  // 이상한 입력에도 던지지 않는다
  assert.doesNotThrow(() => { t.toolCall(); t.toolCall({ tool: 'x', start: 'not a date', end: {} }); t.requestEnd(); t.requestEnd({ docId: 'd' }); t.usage(); t.usage({ docId: 'd', rid: 1, usage: 'x' }); });
  await t.close();
});

test(`큐 한도: ${MAX_QUEUE}개를 넘으면 오래된 것부터 버린다`, async () => {
  const f = fakeFetch();
  const warns = [];
  const t = createTelemetry(on(), { fetch: f, warn: (m) => warns.push(m) });
  for (let i = 0; i < MAX_QUEUE + 200; i++) t.toolCall({ docId: 'd', tool: `t${i}`, start: 1, end: 2 });
  assert.equal(t.stats().queued, MAX_QUEUE); assert.equal(t.stats().dropped, 200);
  assert.equal(warns.length, 1);
  await t.close();
  const names = f.spans().map((s) => s.name);
  assert.equal(names.length, MAX_QUEUE); assert.equal(names[0], 'tool t200', '앞의 200개가 버려졌다');
});

test('같은 시도의 끝·같은 사용량은 한 번만 · 세션 어림으로 요청 번호 없는 읽기를 묶는다', async () => {
  const f = fakeFetch();
  const t = createTelemetry(on(), { fetch: f });
  t.toolCall({ docId: 'd', kind: 'docx', rid: 4, attempt: 2, tool: 'task', session: 's1', start: 1, end: 2 });
  t.toolCall({ docId: 'd', kind: 'docx', tool: 'read', session: 's1', start: 3, end: 4 });
  t.toolCall({ docId: 'd', kind: 'docx', tool: 'read', session: 'other', start: 3, end: 4 });
  t.requestEnd({ docId: 'd', kind: 'docx', rid: 4, attempt: 2, status: 'done' });
  t.requestEnd({ docId: 'd', kind: 'docx', rid: 4, attempt: 2, status: 'failed' });
  t.toolCall({ docId: 'd', kind: 'docx', tool: 'read', session: 's1', start: 5, end: 6 });
  t.usage({ docId: 'd', rid: 4, attempt: 2, usage: { input: 1 } }); t.usage({ docId: 'd', rid: 4, attempt: 2, usage: { input: 1 } });
  t.usage({ docId: 'd', rid: 4, attempt: 2, usage: { input: 2 } });
  await t.close();
  const spans = f.spans(); const tid = traceIds('d', 4, 2).traceId;
  assert.equal(spans.filter((s) => s.name === 'ai.request').length, 1);
  assert.equal(spans.filter((s) => s.name === 'ai.usage').length, 2);
  const reads = spans.filter((s) => s.name === 'tool read');
  assert.equal(reads[0].traceId, tid, '같은 세션의 읽기는 맡은 요청 추적으로');
  assert.notEqual(reads[1].traceId, tid, '다른 세션은 따로');
  assert.notEqual(reads[2].traceId, tid, '끝난 뒤의 읽기는 어림을 잊는다');
});

test('요청 기록 → 뿌리 구간 칸: HWPX(이 시도의 처음 맡은 때·질문·실행기 종류) · office(attempt·claimedAt)', () => {
  const r = {
    rid: 7, kind: 'instruct', status: 'awaiting_answer', at: '2026-12-03T00:00:00Z', handledBy: 'TestAgent', proposals: [1, 2], comments: [],
    claim: { at: '2026-12-03T00:20:00Z', runKind: 'runner-a', agent: 'TestAgent' }, takeovers: 1,
    log: [{ action: 'request', at: '2026-12-03T00:00:00Z' }, { action: 'working', at: '2026-12-03T00:01:00Z' }, { action: 'retry', at: '2026-12-03T00:10:00Z' },
      { action: 'working', at: '2026-12-03T00:11:00Z', detail: '처리 시작' }, { action: 'working', at: '2026-12-03T00:20:00Z', detail: '처리 이어받음' }],
    clarifications: [{ attempt: 2, askedAt: '2026-12-03T00:30:00Z' }], instruction: '지시',
  };
  const f = hwpxRequestEnd('d', r, 2);
  assert.equal(f.status, 'asked'); assert.equal(f.claimedAt, Date.parse('2026-12-03T00:11:00Z'), '이어받기 앞의 처음 맡은 때');
  assert.equal(f.queuedAt, '2026-12-03T00:10:00Z'); assert.equal(f.endedAt, '2026-12-03T00:30:00Z');
  assert.deepEqual([f.runKind, f.agent, f.proposals, f.memos, f.takeovers, f.mode, f.instruction], ['runner-a', 'TestAgent', 2, 0, 1, 'instruct', '지시']);
  const unclaimed = hwpxRequestEnd('d', { rid: 1, status: 'cancelled', at: 'x', doneAt: '2026-12-03T01:00:00Z', log: [], claim: null }, 1);
  assert.equal(unclaimed.claimedAt, null); assert.equal(unclaimed.status, 'cancelled');
  assert.equal(hwpxRequestEnd('d', { rid: 1, status: 'done', claim: { server: true, at: '2026-12-03T00:00:00Z' }, log: [] }, 1).runKind, 'server');
  const o = officeRequestEnd('o1', 'pptx', { rid: 3, attempt: 2, mode: 'edit', status: 'failed', error: 'x', claimedAt: '2026-12-03T00:05:00Z', doneAt: '2026-12-03T00:06:00Z',
    text: '지시', usage: { input: 5, output: 1, attempt: 2 }, options: { runSettings: { kind: 'runner-b' } }, proposals: [9], log: [{ action: 'retry', at: '2026-12-03T00:04:00Z' }] });
  assert.deepEqual([o.kind, o.attempt, o.status, o.error, o.runKind, o.proposals, o.instruction, o.queuedAt], ['pptx', 2, 'failed', 'x', 'runner-b', 1, '지시', '2026-12-03T00:04:00Z']);
  assert.equal(o.claimedAt, Date.parse('2026-12-03T00:05:00Z'));
});

test('office 도우미: task 결과로 요청·시도를 알고, 같은 세션의 읽기·오류를 그 추적에 · 끝은 기록에서(이어받기 한도)', async () => {
  const f = fakeFetch();
  const t = createTelemetry(on(), { fetch: f });
  const brief = { content: [{ type: 'text', text: JSON.stringify({ surface: 'office', kind: 'pptx', doc_id: 'o1', request_id: 6, attempt: 3, status: 'working' }) }] };
  traceOfficeToolCall(t, { kind: 'pptx', name: 'task', args: {}, out: brief, start: 1, end: 2, session: 's', agent: 'TestAgent' });
  traceOfficeToolCall(t, { kind: 'pptx', name: 'read', args: { doc_id: 'o1', view: 'slides' }, out: { content: [{ type: 'text', text: '{}' }] }, start: 3, end: 4, session: 's' });
  traceOfficeToolCall(t, { kind: 'pptx', name: 'edit', args: { doc_id: 'o1', request_id: 6, expected_attempt: 3 }, out: { isError: true, content: [{ type: 'text', text: '오류(OP_REJECTED): 고치지 못했습니다' }] }, start: 5, end: 6, session: 's' });
  traceOfficeToolCall(t, { kind: 'pptx', name: 'task', args: {}, out: { content: [{ type: 'text', text: '{"none":true}' }] }, start: 7, end: 8, session: 'x' });
  traceOfficeToolCall(null, { name: 'read' }); traceOfficeToolCall(NOOP_TELEMETRY, { name: 'read' });   // 없음·꺼짐 = 아무것도
  traceOfficeRequestEnd(t, 'o1', 'pptx', { rid: 6, attempt: 3, mode: 'edit', status: 'failed', error: '처리 도중 4번 멈췄습니다', claimedAt: '2026-12-03T00:00:00Z', doneAt: '2026-12-03T00:30:00Z' }, { endReason: 'lease_expired' });
  traceOfficeRequestEnd(undefined, 'o1', 'pptx', { rid: 6 });
  await t.close();
  const ids = traceIds('o1', 6, 3);
  const spans = f.spans();
  const inTrace = spans.filter((s) => s.traceId === ids.traceId);
  assert.deepEqual(inTrace.map((s) => s.name).sort(), ['ai.request', 'tool edit', 'tool read', 'tool task']);
  for (const s of inTrace.filter((x) => x.name !== 'ai.request')) { assert.equal(s.parentSpanId, ids.spanId); assert.equal(flat(s)['hwpx.mcp.surface'], 'office'); assert.equal(flat(s)['hwpx.doc.kind'], 'pptx'); }
  assert.equal(flat(inTrace.find((s) => s.name === 'tool edit'))['error.type'], 'OP_REJECTED');
  const rootSpan = inTrace.find((s) => s.name === 'ai.request');
  assert.deepEqual([flat(rootSpan)['hwpx.request.status'], flat(rootSpan)['hwpx.request.end_reason'], flat(rootSpan)['hwpx.doc.kind']], ['failed', 'lease_expired', 'pptx']);
  assert.equal(spans.filter((s) => s.traceId !== ids.traceId).length, 1, '맡을 요청이 없던 task 는 따로');
});

// ── 임시 서버 + 가짜 수집기 ──

function startCollector() {
  const posts = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let json = null; try { json = JSON.parse(body); } catch { /* 시험이 본다 */ }
      posts.push({ url: req.url, method: req.method, headers: req.headers, json });
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`, posts,
    spans: () => posts.flatMap((p) => (p.json?.resourceSpans || []).flatMap((rs) => rs.scopeSpans.flatMap((ss) => ss.spans))),
    close: () => new Promise((r) => server.close(r)),
  })));
}

async function waitFor(pred, ms = 15000) {
  const until = Date.now() + ms;
  for (;;) { const v = pred(); if (v) return v; if (Date.now() > until) throw new Error('수집기에서 기다리던 구간이 오지 않았습니다'); await sleep(100); }
}

async function connect(srv, { query = '', session }) {
  const client = new Client({ name: 'telemetry-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp${query}`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}`, 'X-Hwpx-Agent-Session': session } } });
  await client.connect(transport);
  return { call: (name, args = {}) => client.callTool({ name, arguments: args }), close: async () => { await transport.terminateSession().catch(() => {}); await client.close().catch(() => {}); } };
}
const textOf = (result) => (result.content || []).filter((c) => c.type === 'text').map((c) => c.text);

test('임시 서버: MCP v3 맡기 → 읽기 → 고치기(done) → 사용량 보고 · 질문 → 다음 시도 취소 · 서버 AI 가 같은 추적 번호로 수집기에 도착', async (t) => {
  const col = await startCollector();
  const srv = await startServer({
    ai: 'mock',
    env: { OTEL_EXPORTER_OTLP_ENDPOINT: null, OTEL_EXPORTER_OTLP_HEADERS: null, OTEL_SERVICE_NAME: null, OTEL_SDK_DISABLED: null },
    config: { telemetry: { enabled: true, endpoint: col.url, flushMs: 200, headers: { 'X-Collector-Key': 'k1' } } },
  });
  const open = [];
  t.after(async () => { for (const c of open) await c.close(); await srv.stop(); await col.close(); });
  assert.match(srv.output(), /텔레메트리: OTLP\/HTTP → 127\.0\.0\.1:\d+/);
  const api = srv.api('a');
  const doc = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'tutorial', '결과보고서.hwpx'));
  const D = `/api/docs/${doc.id}`;
  const para = (await api(`${D}/paragraphs`)).find((p) => !p.parent && p.text.trim().length > 20);
  const make = async (body) => (await api(`${D}/requests`, { method: 'POST', body: { route: 'queue', kind: 'instruct', target: { scope: 'document' }, ...body } })).request;

  // 1) v3: 맡기 → 읽기(요청 번호 없음 — 세션이 맡은 요청으로 묶인다) → 틀린 읽기(오류 코드) → 고치기(done)
  const r1 = await make({ instruction: '검토 의견을 남겨 주세요' });
  const v3 = await connect(srv, { query: '?v=3', session: 'tel-s1' }); open.push(v3);
  const brief = JSON.parse(textOf(await v3.call('task'))[0]);
  assert.deepEqual([brief.doc_id, brief.request_id, brief.attempt], [doc.id, r1.rid, 1]);
  await v3.call('read', { doc_id: doc.id, at: para.ref });
  const bad = await v3.call('read', { doc_id: doc.id, view: 'format' });
  assert.equal(bad.isError, true);
  const done = JSON.parse(textOf(await v3.call('edit', { doc_id: doc.id, request_id: r1.rid, expected_attempt: 1, ops: [{ op: 'memo', at: para.ref, text: '근거 확인 필요' }], done: '의견 하나를 남겼습니다.' }))[0]);
  assert.equal(done.completed, true);
  // 실행기는 완료 뒤 사용량을 실행기 제어 REST(finish)로 한 번 더 보낸다(같은 세션 — 2026-12-03 MCP v3 하나로)
  const runner = (p, body, session) => api(p, { method: 'POST', body, headers: { 'X-Hwpx-Agent-Session': session } });
  await runner(`${D}/requests/${r1.rid}/finish`, { status: 'done', attempt: 1, usage: { input: 1200, output: 340, cacheRead: 100 }, model: 'test-model' }, 'tel-s1');

  // 2) 실행기 REST 로 실행기 종류를 밝혀 맡고(v3 질문) → 답(다음 시도, 대기) → 취소
  const r2 = await make({ instruction: '어느 쪽으로 고칠까요' });
  const claimed = await runner('/api/agent/requests/claim', { doc_id: doc.id, run_kind: 'runner-a' }, 'tel-s2');
  assert.equal(claimed.rid ?? claimed.request_id, r2.rid, JSON.stringify(claimed).slice(0, 300));
  const w = await connect(srv, { query: '?v=3', session: 'tel-s2' }); open.push(w);
  const asked = JSON.parse(textOf(await w.call('ask', { doc_id: doc.id, request_id: r2.rid, expected_attempt: 1, question: '어느 표현?', options: ['가', '나'] }))[0]);
  assert.equal(asked.status, 'awaiting_answer');
  await api(`${D}/requests/${r2.rid}/answer`, { method: 'POST', body: { questionId: asked.question_id, choice: '가' } });
  const cancelled = await api(`${D}/requests/${r2.rid}/cancel`, { method: 'POST' });
  assert.deepEqual([cancelled.status, cancelled.attempt], ['cancelled', 2]);

  // 3) 서버 AI(모의 — 예전 길): 요청과 함께 처리되고 끝
  const r3 = (await api(`${D}/requests`, { method: 'POST', body: { route: 'server', kind: 'review', target: { ref: para.ref, text: para.text.slice(0, 10), start: 0, end: [...para.text.slice(0, 10)].length } } })).request;
  assert.equal(r3.status, 'done', JSON.stringify(r3).slice(0, 300));

  const ids1 = traceIds(doc.id, r1.rid, 1); const ids2a = traceIds(doc.id, r2.rid, 1); const ids2b = traceIds(doc.id, r2.rid, 2); const ids3 = traceIds(doc.id, r3.rid, 1);
  await waitFor(() => {
    const s = col.spans();
    return s.some((x) => x.traceId === ids1.traceId && x.name === 'ai.usage' && flat(x)['gen_ai.usage.input_tokens'] === 1200)
      && s.some((x) => x.traceId === ids2b.traceId && x.name === 'ai.request')
      && s.some((x) => x.traceId === ids3.traceId && x.name === 'ai.request');
  });
  const spans = col.spans();
  // 보낸 꼴·머리글
  for (const p of col.posts) {
    assert.equal(p.method, 'POST'); assert.equal(p.url, '/v1/traces'); assert.equal(p.headers['x-collector-key'], 'k1');
    assert.match(p.headers['content-type'], /application\/json/);
    assert.equal(Object.fromEntries(p.json.resourceSpans[0].resource.attributes.map((a) => [a.key, val(a.value)]))['service.name'], 'hwpx-cowork');
  }

  // 1) 뿌리 + 도구 자식 + 사용량
  const t1 = spans.filter((s) => s.traceId === ids1.traceId);
  const root1 = t1.filter((s) => s.name === 'ai.request');
  assert.equal(root1.length, 1, '시도 하나 = 뿌리 하나');
  assert.equal(root1[0].spanId, ids1.spanId);
  const a1 = flat(root1[0]);
  assert.deepEqual([a1['hwpx.doc.id'], a1['hwpx.doc.kind'], a1['hwpx.request.id'], a1['hwpx.request.attempt'], a1['hwpx.request.status'], a1['hwpx.request.claimed'], a1['hwpx.memos']],
    [doc.id, 'hwpx', r1.rid, 1, 'done', true, 1]);
  assert.ok(a1['hwpx.agent'], '맡은 에이전트 이름');
  assert.equal(a1['hwpx.request.instruction'], undefined, '글은 싣지 않는다(content 끔)');
  const toolNames = t1.filter((s) => s.name.startsWith('tool ')).map((s) => s.name);
  for (const n of ['tool task', 'tool read', 'tool edit']) assert.ok(toolNames.includes(n), `${n} 없음: ${toolNames.join(', ')}`);
  for (const s of t1.filter((x) => x.name !== 'ai.request')) assert.equal(s.parentSpanId, ids1.spanId, `${s.name} 의 부모 = 뿌리`);
  const surfaces = Object.fromEntries(t1.filter((s) => s.name.startsWith('tool ')).map((s) => [s.name, flat(s)['hwpx.mcp.surface']]));
  assert.equal(surfaces['tool edit'], 'v3');
  const badSpan = t1.find((s) => s.name === 'tool read' && s.status?.code === 2);
  assert.ok(badSpan, '오류 난 읽기도 같은 추적'); assert.equal(flat(badSpan)['error.type'], 'BAD_ARGS');
  assert.ok(t1.filter((s) => s.name === 'tool read').some((s) => !s.status), '성공한 읽기');
  const use1 = t1.find((s) => s.name === 'ai.usage' && flat(s)['gen_ai.usage.input_tokens'] === 1200);
  assert.deepEqual([flat(use1)['gen_ai.usage.output_tokens'], flat(use1)['hwpx.usage.cache_read_tokens'], flat(use1)['gen_ai.request.model'], use1.events[0].name], [340, 100, 'test-model', 'ai.usage']);
  assert.ok(!JSON.stringify(t1).includes('근거 확인 필요'), '도구 인자 글은 싣지 않는다');

  // 2) 질문으로 끝난 시도 1, 답 뒤 시도 2(맡지 않고 취소)
  const root2a = spans.find((s) => s.traceId === ids2a.traceId && s.name === 'ai.request');
  assert.deepEqual([flat(root2a)['hwpx.request.status'], flat(root2a)['hwpx.runner.kind'], flat(root2a)['hwpx.request.attempt']], ['asked', 'runner-a', 1]);
  assert.ok(spans.some((s) => s.traceId === ids2a.traceId && s.name === 'tool ask' && s.parentSpanId === ids2a.spanId));
  const root2b = spans.find((s) => s.traceId === ids2b.traceId && s.name === 'ai.request');
  assert.deepEqual([flat(root2b)['hwpx.request.status'], flat(root2b)['hwpx.request.claimed'], flat(root2b)['hwpx.request.attempt']], ['cancelled', false, 2]);

  // 3) 서버 AI
  const root3 = spans.find((s) => s.traceId === ids3.traceId && s.name === 'ai.request');
  assert.deepEqual([flat(root3)['hwpx.request.status'], flat(root3)['hwpx.runner.kind']], ['done', 'server']);
  assert.ok(spans.some((s) => s.traceId === ids3.traceId && s.name === 'ai.usage'), '서버 AI 의 사용량(모의 0토큰)');
});

test('임시 서버: 텔레메트리를 켜지 않으면 수집기에 아무것도 오지 않는다', async (t) => {
  const col = await startCollector();
  const srv = await startServer({ ai: 'off', env: { OTEL_EXPORTER_OTLP_ENDPOINT: col.url, OTEL_SDK_DISABLED: null }, config: { telemetry: { flushMs: 100 } } });
  t.after(async () => { await srv.stop(); await col.close(); });
  assert.doesNotMatch(srv.output(), /텔레메트리/);
  const api = srv.api('a');
  const doc = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'tutorial', '결과보고서.hwpx'));
  const r = (await api(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { route: 'queue', kind: 'instruct', instruction: '가', target: { scope: 'document' } } })).request;
  await api(`/api/docs/${doc.id}/requests/${r.rid}/cancel`, { method: 'POST' });
  await sleep(500);
  assert.equal(col.posts.length, 0, '표준 OTEL 주소만으로는 켜지 않는다');
});

// 2026-12-03 office(DOCX·PPTX·XLSX) 길: 종류별 MCP 의 도구 호출(server/office-mcp.js)·요청 끝(server/office.js)·실행기 사용량 보고가 같은 추적으로
test('임시 서버: office DOCX — /mcp/docx 맡기 → 읽기 → finish · 실행기 사용량 REST · 취소한 요청도 끝 구간', async (t) => {
  const { OFFICE_BLANK, officeBlankAvailable } = await import('../server/office.js');
  if (!officeBlankAvailable('docx')) return t.skip('GenOffice 빈 문서 생성기 없음');
  const col = await startCollector();
  t.after(() => col.close());
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true }, telemetry: { enabled: true, endpoint: col.url, flushMs: 200 } } });
  t.after(() => srv.stop());
  const h = { Authorization: `Bearer ${srv.tokens.a}` };
  const up = await fetch(`${srv.base}/api/office?space=private`, { method: 'POST', body: await OFFICE_BLANK.docx(), headers: { ...h, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('추적.docx') } });
  const doc = await up.json();
  const req = async (body) => (await fetch(`${srv.base}/api/office/${doc.id}/requests`, { method: 'POST', body: JSON.stringify(body), headers: { ...h, 'Content-Type': 'application/json' } })).json();
  const r1 = await req({ text: '무엇이 들었나?', mode: 'ask' });
  const r2 = await req({ text: '나중 일', mode: 'ask' });
  const client = new Client({ name: 'telemetry-office', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp/docx?agent=Claude`), { requestInit: { headers: { ...h, 'X-Hwpx-Agent-Session': 'otel-office' } } });
  await client.connect(transport);
  t.after(() => client.close().catch(() => {}));
  const task = JSON.parse(textOf(await client.callTool({ name: 'task', arguments: { doc_id: doc.id, request_id: r1.rid } }))[0]);
  await client.callTool({ name: 'read', arguments: { doc_id: doc.id, view: 'blocks' } });
  await client.callTool({ name: 'read', arguments: { doc_id: doc.id, view: 'nope' } });   // 오류 구간
  await client.callTool({ name: 'finish', arguments: { doc_id: doc.id, request_id: r1.rid, expected_attempt: task.attempt, summary: '빈 문서입니다' } });
  await fetch(`${srv.base}/api/office-agent/${doc.id}/requests/${r1.rid}/usage`, { method: 'POST', body: JSON.stringify({ attempt: task.attempt, usage: { input: 1200, output: 80 }, model: 'm-test' }), headers: { ...h, 'Content-Type': 'application/json', 'X-Hwpx-Agent-Session': 'otel-office' } });
  await fetch(`${srv.base}/api/office/${doc.id}/requests/${r2.rid}/cancel`, { method: 'POST', headers: h });
  const { traceId } = traceIds(doc.id, r1.rid, task.attempt);
  const spans = await waitFor(() => { const s = col.spans().filter((x) => x.traceId === traceId); return s.some((x) => x.name === 'ai.request') && s.some((x) => x.name === 'ai.usage') ? s : null; });
  const attr = (s, k) => s.attributes.find((a) => a.key === k)?.value;
  const root = spans.find((s) => s.name === 'ai.request');
  assert.equal(attr(root, 'hwpx.doc.kind').stringValue, 'docx');
  assert.equal(attr(root, 'hwpx.request.status').stringValue, 'done');
  const tools = spans.filter((s) => s.name.startsWith('tool '));
  assert.deepEqual(tools.map((s) => s.name).sort(), ['tool finish', 'tool read', 'tool read', 'tool task']);
  assert.ok(tools.every((s) => s.parentSpanId === root.spanId), '도구 구간은 뿌리의 자식');
  assert.equal(attr(tools.find((s) => attr(s, 'hwpx.tool.outcome')?.stringValue === 'error'), 'error.type').stringValue, 'INVALID_VIEW');
  assert.equal(Number(attr(spans.find((s) => s.name === 'ai.usage'), 'gen_ai.usage.input_tokens').intValue), 1200);
  // 취소한 요청(맡지 않음)도 끝 구간 하나
  const t2 = traceIds(doc.id, r2.rid, 1).traceId;
  const c = await waitFor(() => col.spans().find((x) => x.traceId === t2 && x.name === 'ai.request'));
  assert.equal(attr(c, 'hwpx.request.status').stringValue, 'cancelled');
});
