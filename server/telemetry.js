// AI 작업 텔레메트리(2026-12-03, 기본 끔): AI 요청 시도·MCP 도구 호출·토큰 사용량을 OpenTelemetry OTLP/HTTP(JSON)로 관리자가 정한 수집기에 보낸다.
// HWPX 요청(server/service.js)과 DOCX·PPTX·XLSX 요청(server/office.js·server/office-mcp.js)이 같은 꼴로 낸다. 의존성 없이 fetch 로 POST 한다.
//
// 꼴(속성 이름은 OpenTelemetry GenAI 의미 규약을 따르고, 우리 것은 hwpx. 접두어):
//   · 요청 시도 하나 = 뿌리 구간 'ai.request'(시작 = 맡은 때, 끝 = 완료·실패·취소·질문). gen_ai.operation.name='invoke_agent'
//   · MCP 도구 호출 하나 = 자식 구간 'tool <이름>'(gen_ai.operation.name='execute_tool', gen_ai.tool.name, hwpx.mcp.surface, 결과·오류 코드)
//   · 토큰 사용량 = 자식 구간 'ai.usage' + 같은 이름의 구간 사건(event). 사용량은 뿌리 구간이 끝난 뒤에 따로 올 때가 많다
//     (실행기는 완료 뒤 complete_request 를 한 번 더 불러 사용량을 보낸다)
// 서로 다른 때·프로세스가 같은 추적으로 묶이도록 번호는 정해진 값이다: traceId = sha256(`${문서}:${요청}:${시도}`) 앞 32자,
// 뿌리 spanId = sha256(같은 씨앗 + ':root') 앞 16자. 도구·사용량 구간의 spanId 는 무작위.
// 글(지시·도구 인자·결과·요약)은 telemetry.content === true 일 때만 싣고, 속성 글자는 telemetry.maxAttrChars(기본 4000)에서 자른다.
// 보내기: 메모리에 모아 flushMs(기본 5초)마다 또는 100개가 차면 `${endpoint}/v1/traces` 로. 실패하면 버리고 경고는 1분에 한 번.
// 큐는 5000개를 넘으면 오래된 것부터 버린다. 요청 처리에는 절대 던지지 않는다(모든 공개 함수가 스스로 잡는다).
import crypto from 'node:crypto';

export const TELEMETRY_DEFAULTS = Object.freeze({ enabled: false, endpoint: '', headers: Object.freeze({}), serviceName: 'hwpx-cowork', content: false, maxAttrChars: 4000, flushMs: 5000 });
export const BATCH_SPANS = 100;        // 이만큼 모이면 기다리지 않고 보낸다
export const MAX_QUEUE = 5000;         // 넘으면 오래된 것부터 버린다
const POST_SPANS = 500;                // POST 한 번에 싣는 구간 수
const POST_TIMEOUT_MS = 10000;
const WARN_EVERY_MS = 60000;
const CLOSE_TIMEOUT_MS = 5000;
const MEMO_MAX = 5000;                 // 같은 끝·같은 사용량을 두 번 내지 않게 기억하는 수
const HINT_MAX = 1000;                 // 세션 → 맡은 요청 어림(요청 번호 없는 도구 호출을 묶는 데)

// OTLP JSON: SpanKind INTERNAL = 1, StatusCode ERROR = 2(나머지는 정하지 않음 = 0 — 싣지 않는다)
const SPAN_KIND_INTERNAL = 1;
const STATUS_ERROR = 2;
/** 요청 상태 → 텔레메트리 상태 이름 */
const STATUS_NAMES = Object.freeze({ done: 'done', failed: 'failed', cancelled: 'cancelled', awaiting_answer: 'asked', working: 'working', pending: 'pending' });

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const randHex = (bytes) => crypto.randomBytes(bytes).toString('hex');
const toMs = (v) => { if (v == null || v === '') return null; const n = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(n) ? n : null; };
const nanos = (ms) => (BigInt(Math.max(0, Math.round(ms))) * 1000000n).toString();
const clip = (s, max) => { const t = String(s); return t.length > max ? `${t.slice(0, Math.max(0, max - 1))}…` : t; };

/** 추적 번호: 같은 문서·요청·시도면 어느 프로세스·어느 때든 같다 */
export function traceIds(docId, rid, attempt) {
  const seed = `${docId}:${rid}:${attempt}`;
  return { traceId: sha(seed).slice(0, 32), spanId: sha(`${seed}:root`).slice(0, 16) };
}

/** MCP 도구 결과의 오류 코드: 첫 글 '오류(CODE): …'(HWPX·office MCP 같은 꼴) 또는 JSON { error|code } — 오류가 아니면 null */
export function toolErrorCode(result) {
  if (!result?.isError) return null;
  const first = String((result.content || []).find((c) => c?.type === 'text')?.text || '');
  const m = /^오류\(([^)\s]{1,80})\)/.exec(first);
  if (m) return m[1];
  try { const j = JSON.parse(first); const c = j?.error ?? j?.code; if (typeof c === 'string' && c) return c.slice(0, 80); } catch { /* 글 */ }
  return 'ERR';
}

/** OTLP AnyValue */
function anyValue(v, max) {
  if (typeof v === 'boolean') return { boolValue: v };
  if (typeof v === 'bigint') return { intValue: v.toString() };
  if (typeof v === 'number') return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map((x) => anyValue(x, max)) } };
  return { stringValue: clip(v, max) };
}

/** { 이름: 값 } → OTLP 속성 목록(빈 값·NaN 은 뺀다) */
function attrList(obj, max) {
  const out = [];
  for (const [key, v] of Object.entries(obj || {})) {
    if (v == null || v === '' || (typeof v === 'number' && !Number.isFinite(v))) continue;
    out.push({ key, value: anyValue(v, max) });
  }
  return out;
}

/** 사용량(server/edit-usage.js 의 칸 — office 는 input·output·cacheRead·cacheWrite) → GenAI 속성 */
function usageAttrs(usage, model) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const n = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
  return {
    'gen_ai.usage.input_tokens': n(u.input), 'gen_ai.usage.output_tokens': n(u.output),
    'hwpx.usage.cache_read_tokens': n(u.cacheRead), 'hwpx.usage.cache_write_tokens': n(u.cacheWrite),
    'hwpx.usage.model_calls': n(u.modelCalls), 'hwpx.usage.tool_calls': n(u.toolCalls),
    'gen_ai.request.model': typeof model === 'string' && model.trim() ? model.trim() : null,
  };
}
const hasUsage = (u) => !!u && typeof u === 'object' && !Array.isArray(u) && ['input', 'output', 'cacheRead', 'cacheWrite', 'modelCalls', 'toolCalls'].some((k) => Number.isFinite(Number(u[k])) && u[k] != null);

/** MCP 결과 → 글(내용을 실을 때만): 글 조각을 잇고 그림은 '[image]' */
function resultText(result) {
  if (result == null) return null;
  if (!Array.isArray(result.content)) return typeof result === 'string' ? result : JSON.stringify(result);
  return result.content.map((c) => (c?.type === 'text' ? c.text : `[${c?.type || 'part'}]`)).join('\n');
}
const jsonText = (v) => { if (v == null) return null; try { return typeof v === 'string' ? v : JSON.stringify(v); } catch { return null; } };

/** 이 시도가 대기열에 들어간 때(마지막 다시 요청·답변, 없으면 요청한 때)와 그 기록 위치 */
function attemptQueued(r) {
  const log = Array.isArray(r?.log) ? r.log : [];
  let last = -1;
  log.forEach((l, i) => { if (l?.action === 'retry' || l?.action === 'answer') last = i; });
  return { log, last, queuedAt: last >= 0 ? log[last].at : r?.at ?? null };
}
const lastAskedAt = (r) => (Array.isArray(r?.clarifications) && r.clarifications.length ? r.clarifications.at(-1).askedAt : null);

/**
 * HWPX 요청 기록(meta.requests[] — server/service.js) → requestEnd 칸. attempt = service._attempt(r).
 * 시작 = 이 시도에서 처음 맡은 때(마지막 다시 요청·답변 뒤 첫 '처리 시작' 기록, 서버 AI·쓰기 도구로 맡은 선점 claim.at 중 이른 것 —
 * 맡은 시간이 끝나 다른 세션이 이어받아도 같은 시도이므로 처음 맡은 때). 맡지 않고 끝났으면(대기 중 취소) 대기열에 들어간 때
 */
export function hwpxRequestEnd(docId, r, attempt, { status, endReason, endedAt } = {}) {
  const { log, last, queuedAt } = attemptQueued(r);
  const firstWork = log.slice(last + 1).find((l) => l?.action === 'working')?.at;
  const starts = [toMs(firstWork), toMs(r?.claim?.at)].filter((x) => x != null);
  const st = status || STATUS_NAMES[r?.status] || String(r?.status || 'unknown');
  const runKind = r?.claim?.runKind || r?.options?.runSettings?.kind || (r?.claim?.server ? (r.example ? 'example' : 'server') : null);
  return {
    docId, kind: 'hwpx', rid: r?.rid, attempt, status: st, endReason: endReason || null,
    mode: r?.chat?.mode || r?.kind || null, requestKind: r?.kind || null,
    queuedAt, claimedAt: starts.length ? Math.min(...starts) : null,
    endedAt: endedAt ?? (st === 'asked' ? lastAskedAt(r) : r?.doneAt) ?? null,
    runKind, agent: r?.handledBy || r?.claim?.agent || null,
    proposals: Array.isArray(r?.proposals) ? r.proposals.length : null, memos: Array.isArray(r?.comments) ? r.comments.length : null,
    takeovers: Number.isInteger(r?.takeovers) ? r.takeovers : null,
    error: st === 'failed' ? r?.error || null : null, model: r?.model || null, usage: hasUsage(r?.usage) ? r.usage : null,
    instruction: r?.instruction || null, summary: r?.aiSummary || null,
  };
}

/** office 요청 기록(DOCX·PPTX·XLSX — server/office.js meta.requests[]) → requestEnd 칸. 시도 번호는 기록의 attempt, 맡은 때는 claimedAt */
export function officeRequestEnd(docId, kind, r, { status, endReason, endedAt } = {}) {
  const { queuedAt } = attemptQueued(r);
  const st = status || STATUS_NAMES[r?.status] || String(r?.status || 'unknown');
  const claimedAt = toMs(r?.claimedAt) ?? toMs(r?.claim?.at);
  return {
    docId, kind: kind || null, rid: r?.rid, attempt: Number(r?.attempt) || 1, status: st, endReason: endReason || null,
    mode: r?.mode || null, queuedAt, claimedAt,
    endedAt: endedAt ?? (st === 'asked' ? lastAskedAt(r) : r?.doneAt) ?? null,
    // 맡은 실행기 종류: 맡을 때 적어 둔 값(claimNext 의 runKind — 끝나면 claim 은 지워진다) > 선점 > 모델을 지정한 요청
    runKind: r?.runKind || r?.claim?.runKind || r?.options?.runSettings?.kind || null, agent: r?.handledBy || r?.claim?.agent || null,
    proposals: Array.isArray(r?.proposals) ? r.proposals.length : null, memos: Array.isArray(r?.comments) ? r.comments.length : null,
    takeovers: Number.isInteger(r?.takeovers) ? r.takeovers : null,
    error: st === 'failed' ? r?.error || null : null, model: r?.model || null, usage: hasUsage(r?.usage) ? r.usage : null,
    instruction: r?.text || null, summary: r?.aiSummary || null,
  };
}

/**
 * office MCP(server/office-mcp.js createOfficeMcpServer 의 CallTool 처리기) 도구 호출 하나 → toolCall. 결과(out)를 받은 뒤 부른다.
 * 요청 번호·시도: 인자(request_id·expected_attempt) → task 결과(요청 내용 JSON 의 doc_id·request_id·attempt) → 같은 세션의 어림(toolCall).
 * telemetry 가 없거나 꺼져 있으면 아무것도 하지 않고, 던지지 않는다
 */
export function traceOfficeToolCall(telemetry, { kind = null, name, args = {}, out = null, start, end = Date.now(), session = null, agent = null } = {}) {
  if (!telemetry?.enabled) return;
  try {
    const a = args && typeof args === 'object' ? args : {};
    let doc = a.doc_id ?? null; let rid = a.request_id ?? null; let attempt = a.expected_attempt ?? null;
    if (name === 'task' && out && !out.isError) {
      try {
        const b = JSON.parse((out.content || []).find((c) => c?.type === 'text')?.text || 'null');
        if (b?.request_id != null) { rid = b.request_id; attempt = b.attempt ?? attempt; doc = b.doc_id ?? doc; }
      } catch { /* { none } 등 */ }
    }
    telemetry.toolCall({ docId: doc != null ? String(doc) : null, kind, rid, attempt, surface: 'office', tool: name, start, end,
      isError: !!out?.isError, code: toolErrorCode(out), args, result: out, session, agent });
  } catch { /* 부가 기능 */ }
}

/** office 요청 시도 하나의 끝(server/office.js — 완료·실패·취소·질문·이어받기 한도) → requestEnd. telemetry 가 없거나 꺼져 있으면 아무것도 하지 않는다 */
export function traceOfficeRequestEnd(telemetry, docId, kind, r, extra) {
  if (!telemetry?.enabled || !r) return;
  try { telemetry.requestEnd(officeRequestEnd(docId, kind, r, extra)); } catch { /* 부가 기능 */ }
}

/** 꺼져 있을 때: 아무것도 하지 않는다(부르는 쪽은 enabled 를 보지 않아도 된다) */
export const NOOP_TELEMETRY = Object.freeze({
  enabled: false,
  toolCall() {}, requestEnd() {}, usage() {},
  async flush() {}, async close() {},
  stats() { return { enabled: false, queued: 0, sent: 0, dropped: 0, failedPosts: 0 }; },
});

/** OTLP 주소: 이미 /v1/traces 로 끝나면 그대로, 아니면 붙인다(OTEL_EXPORTER_OTLP_ENDPOINT 는 바탕 주소) */
export function tracesUrl(endpoint) {
  const e = String(endpoint || '').trim().replace(/\/+$/, '');
  if (!e) return '';
  return /\/v1\/traces$/i.test(e) ? e : `${e}/v1/traces`;
}

/**
 * createTelemetry(config.telemetry, { fetch, serviceVersion, warn }) → { enabled, toolCall, requestEnd, usage, flush, close, stats }
 * config 는 server/config.js normalizeTelemetry 를 거친 값(빠진 칸은 기본값). 꺼져 있거나 주소가 없으면 NOOP_TELEMETRY.
 */
export function createTelemetry(cfg, { fetch: fetchImpl = globalThis.fetch, serviceVersion = '', warn = (m) => console.warn(m), now = Date.now } = {}) {
  const c = { ...TELEMETRY_DEFAULTS, ...(cfg && typeof cfg === 'object' ? cfg : {}) };
  const url = tracesUrl(c.endpoint);
  if (c.enabled !== true || !url || typeof fetchImpl !== 'function') return NOOP_TELEMETRY;
  const max = Number.isInteger(c.maxAttrChars) && c.maxAttrChars >= 16 ? c.maxAttrChars : TELEMETRY_DEFAULTS.maxAttrChars;
  const content = c.content === true;
  const flushMs = Number.isFinite(Number(c.flushMs)) && Number(c.flushMs) >= 50 ? Number(c.flushMs) : TELEMETRY_DEFAULTS.flushMs;
  const headers = {};
  for (const [k, v] of Object.entries(c.headers && typeof c.headers === 'object' ? c.headers : {})) if (k && v != null) headers[String(k)] = String(v);
  const host = (() => { try { return new URL(url).host; } catch { return '(주소)'; } })();   // 경고에는 주소의 host 만(경로·질의에 열쇠가 있을 수 있다)
  const resource = { attributes: attrList({
    'service.name': c.serviceName || TELEMETRY_DEFAULTS.serviceName, 'service.version': serviceVersion || null,
    'service.instance.id': crypto.randomUUID(), 'telemetry.sdk.name': 'hwpx-cowork', 'telemetry.sdk.language': 'nodejs',
  }, max) };
  const scope = { name: 'hwpx-cowork.ai', ...(serviceVersion ? { version: String(serviceVersion) } : {}) };

  let queue = []; let inflight = null; let closed = false;
  const counts = { sent: 0, dropped: 0, failedPosts: 0 };
  let lastWarn = 0; let unwarned = 0;
  const memo = new Map();    // 낸 끝·사용량(같은 프로세스에서 두 번 내지 않게)
  const hints = new Map();   // `${종류}|${문서}|${세션}` → { rid, attempt }

  const remember = (map, key, value, cap) => { map.delete(key); map.set(key, value); if (map.size > cap) map.delete(map.keys().next().value); };
  const once = (key) => { if (memo.has(key)) return false; remember(memo, key, true, MEMO_MAX); return true; };
  const say = (msg, n = 0) => {
    unwarned += n;
    const t = now();
    if (t - lastWarn < WARN_EVERY_MS) return;
    lastWarn = t;
    try { warn(`[텔레메트리] ${msg}${unwarned ? ` — 버린 구간 ${unwarned}개` : ''}`); } catch { /* 경고도 부가 */ }
    unwarned = 0;
  };

  function span({ traceId, spanId, parentSpanId = null, name, start, end, attributes, events = null, error = null }) {
    const s = Math.round(start); const e = Math.max(s, Math.round(end));
    return {
      traceId, spanId, ...(parentSpanId ? { parentSpanId } : {}), name, kind: SPAN_KIND_INTERNAL,
      startTimeUnixNano: nanos(s), endTimeUnixNano: nanos(e), attributes: attrList(attributes, max),
      ...(events?.length ? { events: events.map((ev) => ({ timeUnixNano: nanos(ev.at), name: ev.name, attributes: attrList(ev.attributes, max) })) } : {}),
      ...(error != null ? { status: { code: STATUS_ERROR, ...(error ? { message: clip(error, Math.min(max, 1000)) } : {}) } } : {}),
    };
  }

  function push(s) {
    if (closed) return;
    queue.push(s);
    if (queue.length > MAX_QUEUE) {
      const drop = queue.length - MAX_QUEUE;
      queue.splice(0, drop); counts.dropped += drop;
      say(`보내기 큐가 ${MAX_QUEUE}개를 넘어 오래된 구간을 버렸습니다`, drop);
    }
    if (queue.length >= BATCH_SPANS && !inflight) setImmediate(() => { flush().catch(() => {}); });
  }

  async function post(batch) {
    const body = JSON.stringify({ resourceSpans: [{ resource, scopeSpans: [{ scope, spans: batch }] }] });
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body, signal: AbortSignal.timeout(POST_TIMEOUT_MS) });
    try { await res.arrayBuffer?.(); } catch { /* 본문은 버린다 */ }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }

  function flush() {
    if (inflight) return inflight;
    if (!queue.length) return Promise.resolve();
    inflight = (async () => {
      while (queue.length) {
        const batch = queue.splice(0, POST_SPANS);
        try { await post(batch); counts.sent += batch.length; } catch (e) {
          counts.failedPosts += 1; counts.dropped += batch.length;
          say(`${host} 로 보내지 못했습니다(${String(e?.message || e).slice(0, 120)})`, batch.length);
        }
      }
    })().finally(() => { inflight = null; });
    return inflight;
  }

  const timer = setInterval(() => { flush().catch(() => {}); }, flushMs);
  timer.unref?.();

  /** 요청 번호 없이 부른 도구를 묶을 어림: 같은 세션이 그 문서에서 마지막으로 맡은 요청 */
  const hintKey = (kind, docId, session) => `${kind || ''}|${docId}|${session}`;

  return {
    enabled: true,
    /** MCP 도구 호출 하나. rid 를 모르면 같은 세션의 어림, 그래도 모르면 따로 선 구간(무작위 추적) */
    toolCall({ docId = null, kind = 'hwpx', rid = null, attempt = null, surface = null, tool, start, end, isError = false, code = null, args, result, session = null, agent = null } = {}) {
      try {
        if (!tool) return;
        let target = rid != null && docId ? { rid: Number(rid), attempt: Number(attempt) > 0 ? Number(attempt) : null } : null;
        const key = docId && session ? hintKey(kind, docId, session) : null;
        const hint = key ? hints.get(key) : null;
        if (!target && hint) target = { ...hint };
        if (target && target.attempt == null) target.attempt = hint && hint.rid === target.rid ? hint.attempt : 1;
        if (target && key) remember(hints, key, target, HINT_MAX);
        const ids = target ? traceIds(docId, target.rid, target.attempt) : null;
        const t1 = toMs(end) ?? now(); const t0 = toMs(start) ?? t1;
        const err = isError ? String(code || 'ERR') : null;
        push(span({
          traceId: ids ? ids.traceId : randHex(16), spanId: randHex(8), parentSpanId: ids?.spanId, name: `tool ${tool}`, start: t0, end: t1,
          attributes: {
            'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': String(tool), 'gen_ai.agent.name': agent,
            'hwpx.mcp.surface': surface, 'hwpx.doc.id': docId, 'hwpx.doc.kind': kind,
            'hwpx.request.id': target?.rid ?? null, 'hwpx.request.attempt': target?.attempt ?? null, 'hwpx.agent': agent,
            'hwpx.tool.outcome': isError ? 'error' : 'ok', 'error.type': err,
            ...(content ? { 'gen_ai.tool.call.arguments': jsonText(args), 'gen_ai.tool.call.result': resultText(result) } : {}),
          },
          error: err,
        }));
      } catch { /* 부가 기능 — 도구 결과에 영향 없음 */ }
    },
    /** 요청 시도 하나의 끝 → 뿌리 구간(같은 시도는 한 번만) */
    requestEnd(f = {}) {
      try {
        if (!f.docId || f.rid == null) return;
        const attempt = Number(f.attempt) > 0 ? Number(f.attempt) : 1;
        const { traceId, spanId } = traceIds(f.docId, f.rid, attempt);
        if (!once(`end:${traceId}`)) return;
        for (const [k, v] of hints) if (v.rid === Number(f.rid) && k.startsWith(`${f.kind || ''}|${f.docId}|`)) hints.delete(k);
        const end = toMs(f.endedAt) ?? now();
        const claimed = toMs(f.claimedAt); const queued = toMs(f.queuedAt);
        const start = Math.min(claimed ?? queued ?? end, end);
        const failed = f.status === 'failed';
        push(span({
          traceId, spanId, name: 'ai.request', start, end,
          attributes: {
            'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': f.agent || null,
            'hwpx.doc.id': f.docId, 'hwpx.doc.kind': f.kind || null, 'hwpx.request.id': Number(f.rid), 'hwpx.request.attempt': attempt,
            'hwpx.request.mode': f.mode || null, 'hwpx.request.kind': f.requestKind || null, 'hwpx.request.status': f.status || null,
            'hwpx.request.end_reason': f.endReason || null, 'hwpx.request.claimed': claimed != null,
            'hwpx.request.wait_ms': claimed != null && queued != null ? Math.max(0, claimed - queued) : null,
            'hwpx.request.takeovers': Number.isInteger(f.takeovers) && f.takeovers > 0 ? f.takeovers : null,
            'hwpx.runner.kind': f.runKind || null, 'hwpx.agent': f.agent || null,
            'hwpx.proposals': Number.isInteger(f.proposals) ? f.proposals : null, 'hwpx.memos': Number.isInteger(f.memos) ? f.memos : null,
            'hwpx.request.error': failed && f.error ? clip(f.error, Math.min(max, 1000)) : null,
            ...(hasUsage(f.usage) || f.model ? usageAttrs(f.usage, f.model) : {}),
            ...(content ? { 'hwpx.request.instruction': f.instruction || null, 'hwpx.request.summary': f.summary || null } : {}),
          },
          error: failed ? String(f.error || 'failed') : null,
        }));
      } catch { /* 부가 기능 */ }
    },
    /** 토큰 사용량(뿌리 구간이 끝난 뒤여도 같은 추적의 자식 구간 + 사건 'ai.usage') */
    usage({ docId, kind = 'hwpx', rid, attempt = 1, usage, model = null, at = null } = {}) {
      try {
        if (!docId || rid == null || !hasUsage(usage)) return;
        const n = Number(attempt) > 0 ? Number(attempt) : 1;
        const ids = traceIds(docId, rid, n);
        if (!once(`usage:${ids.traceId}:${jsonText(usage)}:${model || ''}`)) return;
        const t = toMs(at) ?? now();
        const a = usageAttrs(usage, model);
        push(span({
          traceId: ids.traceId, spanId: randHex(8), parentSpanId: ids.spanId, name: 'ai.usage', start: t, end: t,
          attributes: { 'hwpx.doc.id': docId, 'hwpx.doc.kind': kind, 'hwpx.request.id': Number(rid), 'hwpx.request.attempt': n, ...a },
          events: [{ at: t, name: 'ai.usage', attributes: a }],
        }));
      } catch { /* 부가 기능 */ }
    },
    flush() { return flush().catch(() => {}); },
    /** 서버를 끌 때: 타이머를 멈추고 남은 구간을 보낸다(오래 걸리면 5초에서 그만) */
    async close() {
      if (closed) return; clearInterval(timer);
      const drain = (async () => { while (queue.length || inflight) await flush(); })().catch(() => {});
      await Promise.race([drain, new Promise((r) => { const t = setTimeout(r, CLOSE_TIMEOUT_MS); t.unref?.(); })]);
      closed = true; queue = [];
    },
    stats() { return { enabled: true, queued: queue.length, ...counts }; },
  };
}
