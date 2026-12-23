// [hwpx-cowork] 2026-12-21 관리자 운영 상태(GET /api/admin/health — 관리자 [상태] 탭).
// 12-18 힙 부족(OOM)·실행기가 밤새 멈춘 일·12-20 이벤트 루프가 120초 막혀 감독 heartbeat 재시작이 난 일을 모두 사후에 알았다 —
// 힙·RSS 추이, 이벤트 루프 지연, 연결 수, AI 요청 대기열, PDF 변환, 실행기, 감독 재시작 사유, 디스크 여유를 한 응답에 모은다.
// · 읽기만 한다(문서·설정을 고치지 않는다). 표본 고리는 메모리에만(재시작하면 비워진다), 타이머는 unref 하고 예외를 밖으로 내지 않는다.
// · 응답에 토큰·사용자 문서 글·서버 절대 경로를 싣지 않는다(실행기 주인은 표시 이름만, 오류는 코드만).
// · 감독 재시작 사유는 감독 프로세스가 이미 남기는 기록(<runtime>/events.jsonl — server/supervisor.js·recovery-state.js createJournal)을 읽는다.
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { pdfConvertState } from './pdf-convert.js';

const MiB = 1024 * 1024;
export const MIN_FREE_DEFAULT = 2 * 1024 * MiB;   // server/upload-guard.js MIN_FREE_BYTES 와 같은 값(그 모듈을 들이지 않으려고 따로 둔다)
export const SAMPLE_MS_DEFAULT = 30_000;
export const TREND_MAX = 120;                     // 30초 × 120 = 60분
export const TREND_WINDOW_MS = 60 * 60_000;

/** 경고 문턱 — 한 곳에서 고친다(화면 글도 이 값을 쓴다) */
export const THRESHOLDS = Object.freeze({
  heapWarnPct: 80, heapDangerPct: 92,
  loopWindowMs: 10 * 60_000, loopWarnMs: 5_000, loopDangerMs: 30_000,
  diskWarnFactor: 2,                     // 여유 < minFree × 2 = warn, < minFree = danger
  runnersOffMs: 10 * 60_000,             // 대기 요청이 있는데 실행기가 10분 넘게 모두 꺼짐
  restartWindowMs: 24 * 3600_000, restartWarn: 3,   // 계획하지 않은 감독 재시작(heartbeat·비정상 끝남)이 24시간 3번 이상
  pdfMinTries: 4, pdfFailRatePct: 50,
  runnerFailWarn: 3,
});

const UNPLANNED = new Set(['heartbeat', 'crash', 'exit', 'startup-failure']);
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const secSince = (ms, now) => (Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 1000)) : null);
const round1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : 0);
const mb = (b) => `${Math.round(b / MiB)}MB`;
const gb = (b) => `${(b / (1024 * MiB)).toFixed(1)}GB`;
/** 오류 글 → 짧은 코드(글은 문서 내용을 담을 수 있어 싣지 않는다) */
export const errorCode = (text) => { const m = /^\s*([A-Z][A-Z0-9_]{2,40})\b/.exec(String(text ?? '')); return m ? m[1] : 'FAILED'; };

/**
 * 경고 목록(순수 함수 — 시험이 값을 넣어 본다). h = 응답 모양의 일부, now = ms.
 * → [{ level: 'warn'|'danger', code, message }]
 */
export function healthWarnings(h, { now = Date.now(), t = THRESHOLDS } = {}) {
  const out = [];
  const add = (level, code, message) => out.push({ level, code, message });
  const mem = h?.memory;
  if (mem && Number.isFinite(mem.heapUsedPct)) {
    if (mem.heapUsedPct >= t.heapDangerPct) add('danger', 'HEAP_HIGH', `힙 ${Math.round(mem.heapUsedPct)}% — 한도에 가깝습니다(${mb(mem.heapUsed)} / ${mb(mem.heapLimit)})`);
    else if (mem.heapUsedPct >= t.heapWarnPct) add('warn', 'HEAP_HIGH', `힙 ${Math.round(mem.heapUsedPct)}% 사용(${mb(mem.heapUsed)} / ${mb(mem.heapLimit)})`);
  }
  const loopMax = Number(h?.eventLoop?.recentMaxMs);
  if (Number.isFinite(loopMax)) {
    const s = Math.round(loopMax / 100) / 10;
    if (loopMax >= t.loopDangerMs) add('danger', 'LOOP_BLOCKED', `최근 10분에 서버가 ${s}초 멈췄습니다(이벤트 루프 막힘)`);
    else if (loopMax >= t.loopWarnMs) add('warn', 'LOOP_BLOCKED', `최근 10분에 서버가 ${s}초 멈췄습니다(이벤트 루프 막힘)`);
  }
  const d = h?.disk;
  if (d && Number.isFinite(d.freeBytes) && Number.isFinite(d.minFreeBytes) && d.minFreeBytes > 0) {
    if (d.freeBytes < d.minFreeBytes) add('danger', 'DISK_LOW', `디스크 여유 ${gb(d.freeBytes)} — 첨부 받기 하한(${gb(d.minFreeBytes)})보다 적습니다`);
    else if (d.freeBytes < d.minFreeBytes * t.diskWarnFactor) add('warn', 'DISK_LOW', `디스크 여유 ${gb(d.freeBytes)}`);
  }
  const pending = Number(h?.requests?.pending) || 0;
  const rs = Array.isArray(h?.runners) ? h.runners : [];
  if (pending > 0 && !rs.some((r) => r.online)) {
    const offSec = Number(h?.runnersOfflineSec);
    if (Number.isFinite(offSec) && offSec * 1000 >= t.runnersOffMs) add('warn', 'RUNNERS_OFFLINE', `대기 요청 ${pending}건 — 실행기가 ${Math.round(offSec / 60)}분째 모두 꺼져 있습니다`);
  }
  const restarts = Array.isArray(h?.supervisor?.restarts) ? h.supervisor.restarts : [];
  const recent = restarts.filter((r) => UNPLANNED.has(r.reason) && now - Date.parse(r.at) <= t.restartWindowMs);
  if (recent.length >= t.restartWarn) add('warn', 'RESTARTS', `24시간 안에 예기치 않은 재시작 ${recent.length}번`);
  const p = h?.pdf;
  if (p && (p.done + p.failed) >= t.pdfMinTries && p.failRate * 100 >= t.pdfFailRatePct) add('warn', 'PDF_FAILING', `PDF 변환 실패율 ${Math.round(p.failRate * 100)}% (${p.failed}/${p.done + p.failed})`);
  for (const r of rs) if ((r.consecutiveFailures || 0) >= t.runnerFailWarn) add('warn', 'RUNNER_FAILING', `실행기 ${r.kind || '?'}(${r.owner || '?'}) 연속 실패 ${r.consecutiveFailures}번`);
  // 심각한 것부터
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'danger' ? -1 : 1));
}

/**
 * 감독 기록(events.jsonl 줄 객체들, 오래된 것부터) → 서버 자식이 다시 뜬 때와 그 앞의 사유 [{ at, reason, code, signal }](오래된 것부터).
 * reason: start(감독 시작 — PC 재부팅·감시 작업) · planned(관리자 정상 재시작) · heartbeat(응답 없음으로 감독이 끔) · crash(비정상 끝남) ·
 *         exit(코드 0 으로 끝남) · startup-failure · stop · unknown
 */
export function restartsFromJournal(events) {
  const out = [];
  let pend = {};
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    switch (e.event) {
      case 'supervisor-start': pend.reason ||= 'start'; break;
      case 'heartbeat-timeout': pend.reason = 'heartbeat'; break;
      case 'app-shutdown': if (e.reason === 'restart') pend.reason ||= 'planned'; else if (e.reason === 'stop') pend.reason ||= 'stop'; break;
      case 'intentional-stop': pend.reason ||= 'stop'; break;
      case 'fatal': pend.reason ||= 'crash'; break;
      case 'app-exit-observed':
        pend.code = e.code ?? null; pend.signal = e.signal ?? null;
        if (!pend.reason) pend.reason = e.code === 0 ? 'exit' : 'crash';
        break;
      case 'recovery-scheduled': pend.reason ||= e.reason === 'startup-failure' ? 'startup-failure' : 'crash'; break;
      case 'app-ready':
        out.push({ at: typeof e.at === 'string' ? e.at : null, reason: pend.reason || 'unknown', code: pend.code ?? null, signal: pend.signal ?? null });
        pend = {};
        break;
      default: break;
    }
  }
  return out;
}

// 감독 기록은 서버 출력 줄(app-stdout 등)도 함께 담아 2MB 마다 돌아간다 — 재시작에 닿는 사건 줄만 JSON 으로 푼다
const JOURNAL_EVENT = /"event":"(?:supervisor-start|heartbeat-timeout|app-shutdown|intentional-stop|fatal|app-exit-observed|recovery-scheduled|app-ready)"/;
/** 파일 끝 maxBytes 만 읽어 JSON 줄로(첫 줄은 잘렸을 수 있어 버린다). 없거나 깨진 줄은 건너뛴다. keep = 풀 줄 고르기(글 정규식) */
function tailJsonLines(file, maxBytes = 4 * 1024 * 1024, keep = null) {
  let fd = null;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size === 0) return [];
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, st.size - len);
    let text = buf.toString('utf8');
    if (len < st.size) text = text.slice(text.indexOf('\n') + 1);
    const out = [];
    for (const line of text.split('\n')) { if (!line.trim() || (keep && !keep.test(line))) continue; try { out.push(JSON.parse(line)); } catch { /* 깨진 줄 */ } }
    return out;
  } catch { return []; }
  finally { if (fd != null) try { fs.closeSync(fd); } catch { /* 무시 */ } }
}

/** 감독 재시작 최근 limit 번(새 것부터). 기록이 없거나 깨졌으면 [] */
export function readSupervisorRestarts(runtimeDir, limit = 10) {
  if (!runtimeDir) return [];
  const file = path.join(runtimeDir, 'events.jsonl');
  const sig = (f) => { try { const st = fs.statSync(f); return `${st.size}:${st.mtimeMs}`; } catch { return '-'; } };
  const key = `${runtimeDir}|${sig(`${file}.1`)}|${sig(file)}|${limit}`;
  if (journalMemo?.key === key) return journalMemo.value;
  const events = [...tailJsonLines(`${file}.1`, 4 * 1024 * 1024, JOURNAL_EVENT), ...tailJsonLines(file, 4 * 1024 * 1024, JOURNAL_EVENT)];
  const value = restartsFromJournal(events).slice(-limit).reverse();
  journalMemo = { key, value };
  return value;
}
let journalMemo = null;   // 파일이 그대로면 다시 읽지 않는다(화면이 10초마다 부른다)

/** 표본 고리에 넣고 창 밖·한도 넘는 것을 버린다(순수 — 시험용으로 내보낸다) */
export function pushRing(ring, item, { max = TREND_MAX, windowMs = TREND_WINDOW_MS, now = Date.now() } = {}) {
  ring.push(item);
  while (ring.length && now - ring[0].ms > windowMs) ring.shift();
  while (ring.length > max) ring.shift();
  return ring;
}

/**
 * createHealth({ config, service, hub, browserSessions, instanceId, mcpCount, runtimeDir, pdfState, sampleMs, now })
 *   → { snapshot(): Promise<object>, sample(), close() }
 * 손잡이는 모두 늦게 읽는다(서버가 다 뜬 뒤에 생기는 것 — service.agents·service.office·MCP 세션 표).
 */
export function createHealth({ config = {}, docWorkers = null, service = null, hub = null, browserSessions = null, instanceId = '', mcpCount = null, officeMcpCount = null, runtimeDir = null, pdfState = pdfConvertState, sampleMs = null, now = Date.now } = {}) {
  const startedAt = now() - Math.round(process.uptime() * 1000);
  const interval = Math.max(200, Number(sampleMs ?? process.env.HWPX_COWORK_HEALTH_SAMPLE_MS) || SAMPLE_MS_DEFAULT);
  const memTrend = [];   // { ms, rss, heapUsed }
  const loopTrend = [];  // { ms, mean, p50, p99, max }
  const runnersSeen = new Map();   // owner|agent → { owner, agent, kind, firstMs, lastMs, online }
  let lastAnyOnlineMs = null;
  let loop = null;
  try { loop = monitorEventLoopDelay({ resolution: 20 }); loop.enable(); } catch { loop = null; }
  const ns = (v) => (Number.isFinite(v) ? v / 1e6 : 0);
  const loopNow = () => (loop ? { mean: round1(ns(loop.mean)), p50: round1(ns(loop.percentile(50))), p99: round1(ns(loop.percentile(99))), max: round1(ns(loop.max)) } : null);

  function observeRunners(t = now()) {
    const reg = service?.agents;
    const live = new Set();
    try {
      for (const [user, set] of reg?.byUser || []) {
        for (const h of set || []) {
          if (!h || h.closed) continue;
          const key = `${user}\u0000${h.agent || ''}`;
          live.add(key);
          const seenMs = Date.parse(h.lastSeen) || t;
          const prev = runnersSeen.get(key);
          runnersSeen.set(key, { owner: user, agent: h.agent || '', kind: h.runKind || prev?.kind || h.agent || '', firstMs: prev?.firstMs ?? t, lastMs: Math.max(seenMs, t), online: true, working: 0 });
        }
      }
    } catch { /* 등록부가 없거나 모양이 다르다 */ }
    for (const [key, r] of runnersSeen) {
      if (!live.has(key)) r.online = false;
      // 꺼진 지 하루 지난 것은 잊는다
      if (!r.online && t - r.lastMs > 24 * 3600_000) runnersSeen.delete(key);
    }
    if (live.size) lastAnyOnlineMs = t;
  }

  function sample() {
    try {
      const t = now();
      const m = process.memoryUsage();
      pushRing(memTrend, { ms: t, rss: m.rss, heapUsed: m.heapUsed }, { now: t });
      const l = loopNow();
      if (l) { pushRing(loopTrend, { ms: t, ...l }, { now: t }); loop.reset(); }
      observeRunners(t);
    } catch { /* 표본 하나를 못 얻어도 서버는 그대로 */ }
  }
  const timer = setInterval(sample, interval);
  timer.unref?.();
  // 첫 표본은 조금 뒤(시작 때 조판 준비로 막힌 시간이 첫 창에 실려도 괜찮다)
  setTimeout(sample, Math.min(interval, 2000)).unref?.();

  function requestCounts(t) {
    const out = { working: 0, pending: 0, oldestWorkingSec: 0 };
    const finished = new Map();   // owner|agent → [{ ms, failed, code }]
    const add = (r) => {
      if (!r || typeof r !== 'object') return;
      if (r.status === 'pending') out.pending++;
      else if (r.status === 'working') {
        out.working++;
        const since = Date.parse(r.claim?.since || r.claim?.at || r.at);
        if (Number.isFinite(since)) out.oldestWorkingSec = Math.max(out.oldestWorkingSec, Math.round((t - since) / 1000));
        // 실행기가 처리 중인 요청 수
        const key = `${r.claim?.by || r.by || ''}\u0000${r.claim?.agent || r.handledBy || ''}`;
        const seen = runnersSeen.get(key); if (seen && !r.claim?.server) seen.working++;
      } else if ((r.status === 'done' || r.status === 'failed') && r.handledBy && !r.claim?.server && r.route !== 'server') {
        const ms = Date.parse(r.doneAt);
        if (!Number.isFinite(ms) || t - ms > 24 * 3600_000) return;
        const key = `${r.by || ''}\u0000${r.handledBy}`;
        if (!finished.has(key)) finished.set(key, []);
        finished.get(key).push({ ms, failed: r.status === 'failed', code: r.status === 'failed' ? errorCode(r.error) : null });
      }
    };
    for (const r of runnersSeen.values()) r.working = 0;
    let metas = [];
    try { metas = typeof service?._metaViews === 'function' ? service._metaViews() : []; } catch { metas = []; }
    for (const m of metas) for (const r of m?.requests || []) add(r);
    return { counts: out, finished };
  }

  async function officeCounts() {
    // office 저장소는 처음 쓸 때 만든다 — 아직 없으면 세지 않는다(상태 보기가 office 를 띄우지 않게)
    const store = service?.office?._store;
    if (!store || typeof store.list !== 'function') return null;
    try {
      const out = { working: 0, pending: 0 };
      for (const m of await store.list()) for (const r of m?.requests || []) { if (r?.status === 'pending') out.pending++; else if (r?.status === 'working') out.working++; }
      return out;
    } catch { return null; }
  }

  function diskInfo() {
    const minFree = Number(config?.attachments?.minFreeBytes ?? MIN_FREE_DEFAULT);
    try {
      const st = fs.statfsSync(config?.dataDir || process.cwd());
      const free = Number(st.bavail) * Number(st.bsize); const total = Number(st.blocks) * Number(st.bsize);
      return { freeBytes: free, totalBytes: total, freePct: total ? round1((free / total) * 100) : null, minFreeBytes: minFree };
    } catch { return { freeBytes: null, totalBytes: null, freePct: null, minFreeBytes: minFree }; }
  }

  function pdfInfo() {
    let s = null;
    try { s = typeof pdfState === 'function' ? pdfState() : null; } catch { s = null; }
    if (!s) return { active: null, queued: null, done: null, failed: null, failRate: null, lastFailure: null };
    const tries = (s.done || 0) + (s.failed || 0);
    return { active: s.active ?? 0, queued: s.queued ?? 0, done: s.done || 0, failed: s.failed || 0, failRate: tries ? Math.round(((s.failed || 0) / tries) * 1000) / 1000 : 0,
      timeouts: s.timeouts || 0, busy: s.busy || 0, retries: s.retries || 0, lastMs: s.lastMs ?? null, lastFailure: s.lastFailure || null };
  }

  const count = (fn) => { try { const v = typeof fn === 'function' ? fn() : null; return Number.isFinite(v) ? v : null; } catch { return null; } };

  async function snapshot() {
    const t = now();
    observeRunners(t);
    const m = process.memoryUsage();
    let heapLimit = 0; try { heapLimit = v8.getHeapStatistics().heap_size_limit; } catch { /* 무시 */ }
    const cur = loopNow();
    const windowStart = t - THRESHOLDS.loopWindowMs;
    const recentMaxMs = Math.max(cur?.max ?? 0, ...loopTrend.filter((x) => x.ms >= windowStart).map((x) => x.max));
    let worst = null;
    for (const x of loopTrend) if (!worst || x.max > worst.ms) worst = { ms: x.max, at: iso(x.ms) };
    if (cur && (!worst || cur.max > worst.ms)) worst = { ms: cur.max, at: iso(t) };
    const lastLoop = loopTrend.length ? loopTrend[loopTrend.length - 1] : null;

    const { counts, finished } = requestCounts(t);
    const office = await officeCounts();

    // 실행기: 시작 뒤 본 것 + 최근 24시간에 요청을 끝낸 것
    const runners = [];
    const keys = new Set([...runnersSeen.keys(), ...finished.keys()]);
    for (const key of keys) {
      const seen = runnersSeen.get(key);
      const [owner, agent] = key.split('\u0000');
      const done = (finished.get(key) || []).sort((a, b) => b.ms - a.ms);
      let consecutive = 0; for (const f of done) { if (!f.failed) break; consecutive++; }
      const lastFail = done.find((f) => f.failed);
      runners.push({ kind: seen?.kind || agent, owner, online: !!seen?.online, lastSeenSec: seen ? secSince(seen.lastMs, t) : null, working: seen?.working || 0,
        consecutiveFailures: consecutive, lastError: lastFail ? { at: iso(lastFail.ms), code: lastFail.code } : null });
    }
    runners.sort((a, b) => Number(b.online) - Number(a.online) || String(a.owner).localeCompare(String(b.owner)) || String(a.kind).localeCompare(String(b.kind)));
    const runnersOfflineSec = runners.some((r) => r.online) ? 0 : lastAnyOnlineMs != null ? secSince(lastAnyOnlineMs, t) : secSince(startedAt, t);

    let caches = {};
    try { caches = typeof service?.perfCacheStats === 'function' ? service.perfCacheStats() : {}; } catch { caches = {}; }

    const out = {
      version: 1, at: iso(t),
      instance: { id: String(instanceId || ''), startedAt: iso(startedAt), uptimeSec: Math.round(process.uptime()), pid: process.pid, node: process.version, platform: process.platform },
      memory: { rss: m.rss, heapUsed: m.heapUsed, heapTotal: m.heapTotal, heapLimit, heapUsedPct: heapLimit ? round1((m.heapUsed / heapLimit) * 100) : null, external: m.external, arrayBuffers: m.arrayBuffers ?? 0,
        trend: memTrend.map((x) => ({ t: iso(x.ms), rss: x.rss, heapUsed: x.heapUsed })) },
      eventLoop: { delayMs: lastLoop ? { mean: lastLoop.mean, p50: lastLoop.p50, p99: lastLoop.p99, max: lastLoop.max } : (cur || { mean: 0, p50: 0, p99: 0, max: 0 }),
        current: cur, recentMaxMs, worst, sampleMs: interval,
        trend: loopTrend.map((x) => ({ t: iso(x.ms), p99: x.p99, max: x.max })) },
      connections: { ws: count(() => hub?.wss?.clients?.size), mcpSessions: count(mcpCount), officeMcpSessions: count(officeMcpCount), browserSessions: count(() => (browserSessions?.enabled?.() ? browserSessions.listActive().length : null)) },
      requests: { working: counts.working + (office?.working || 0), pending: counts.pending + (office?.pending || 0), oldestWorkingSec: counts.oldestWorkingSec,
        hwpx: { working: counts.working, pending: counts.pending }, office },
      pdf: pdfInfo(),
      docWorkers: docWorkers?.() ?? null,   // [hwpx-cowork] 2026-12-22 문서 작업자(server/doc-workers.js) — 셈만
      runners, runnersOfflineSec,
      supervisor: { restarts: readSupervisorRestarts(runtimeDir) },
      disk: diskInfo(),
      caches,
      thresholds: THRESHOLDS,
    };
    out.warnings = healthWarnings({ ...out, eventLoop: { ...out.eventLoop, recentMaxMs } }, { now: t });
    return out;
  }

  function close() { clearInterval(timer); try { loop?.disable(); } catch { /* 무시 */ } }
  return { snapshot, sample, close, _rings: { memTrend, loopTrend } };
}
