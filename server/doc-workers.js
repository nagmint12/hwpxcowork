// [hwpx-cowork] 2026-12-22 문서 작업자(사용자 지시 '서버가 멈춘다는 게 아예 없도록 메인 서버는 있고 작업자가 따로 있어서 작업자가 처리하게').
// 문서를 읽고 고치고 저장하는 일(열기·반영·모두 반영·되돌리기·실시간 저장·AI 도구·내려받기·올리기)을 worker_threads 의 작업자(server/doc-worker.js)가 한다.
// 메인은 접수·권한·WebSocket·배분만 — 설계와 되돌리기는 docs/DOC_WORKERS.md.
//  · 문서 하나는 한 작업자가 맡는다(쉬면 다시 고른다). 작업자 안에는 같은 서비스 코드(Service·ChangeRequests·LiveEditor)가 돈다
//  · 문서 순서는 메인의 store.withDoc 큐 하나가 지킨다 — 작업자의 withDoc 은 메인에서 잠금을 받아 온다. 그래서 메인에서 도는 일과 섞여도 차례가 지켜진다
//  · 문서 내용은 디스크가 기준이다(기록 번호가 다르면 다시 읽는다 — server/store.js Store.doc). 메모리 문서를 주고받지 않는다
//  · 작업자가 죽으면 그 일만 503 WORKER_RESTARTED, 쥐고 있던 문서는 마지막 저장 상태로 맞추고 새 작업자를 띄운다
//  · 준비를 마치기 전에는 일을 건네지 않고 메인이 쥐고 있는다(2026-12-24) — 뜨다 죽거나 startMs 안에 준비되지 않으면 그 일은 메인이 한다. 그 뒤로는 준비된 작업자가 생길 때까지 기다리지 않고 메인이 맡는다
// 켜고 끄기: config.server.docWorkers = { enabled, count, heapMb, startMs, groups: ['read','export','edit','upload'] } · 환경 HWPX_DOC_WORKERS=0(끔)|수 · HWPX_DOC_WORKER_GROUPS=read,edit
// PC 폴더 연결(개인용 앱 — config.local.enabled)과 튜토리얼 연습 문서는 예전처럼 메인에서 한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import { AsyncResource } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { ServiceError } from './service-error.js';
import { packError, Pending, bytePaths, actorRuns, reviveActors } from './doc-wire.js';
import { currentAiDebug } from './ai-debug.js';
import { layoutChecker } from './layout-check.js';
import { pdfToHwpx } from './pdf-convert.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerFile = path.join(root, 'server', 'doc-worker.js');
export const DOC_WORKER_GROUPS = Object.freeze(['read', 'export', 'edit', 'upload']);
const IDLE_MS = 30 * 60 * 1000;       // 이만큼 쉰 문서는 다음에 작업자를 다시 고른다
const STATE_MS = 3 * 60 * 60 * 1000;   // AI 가 읽은 문서는 이동안 작업자를 바꾸지 않는다(문단 변화 이력의 수명 — server/para-trail.js TRAIL_MS)
const PING_MS = 15_000;
const START_MS = 20_000;               // 이 안에 준비를 마치지 못한 작업자는 기다리지 않는다(보통 1초, PC 가 바쁘면 더)
const HEAVY = /^(resolveRequest|undoRequest|acceptAll|rejectAll|resolveChangeList|merge|rebase|createDocument|agentEdit|exportWithReviews|uploadEdited)$/;   // 처음부터 긴 줄 아는 일 — 시작하자마자 옆 문서가 비킨다
const LONG_JOB_MS = 150;              // 이보다 오래 도는 일이 있는 작업자의 다른 문서는 쉬는 작업자로 옮긴다
// 작업자 메모리에 이 문서의 상태(AI 가 읽은 판·dry_run·그림 미리보기)를 남기는 메서드 — 쓴 문서는 옮기지 않는다.
// 실시간 저장이 창마다 기억하는 메모 목록(server/live.js memoKnown)은 메인에도 두고 옮길 때 넘긴다 — 글을 치는 중인 문서도 옮길 수 있게
const KEEPS_STATE = /^(agent|mcp|previewFigure$)/;

/** 작업자로 보내는 메서드(첫 인자 = 문서 id). 반영과 AI 도구는 메모리 상태(읽은 판·dry_run)를 함께 쓰므로 한 묶음(edit)이다 */
export const METHODS = Object.freeze({
  service: {
    read: ['getDocument', 'paragraphs', 'paragraphsPayload', 'tables', 'readText', 'fields', 'search', 'memos', 'changes', 'formattingView', 'workingSnapshot',
      'workingCopy', 'listFigures', 'readFigureImage', 'getFormatting', 'bundlePreview', 'fillPlaces', 'documentFile'],
    edit: ['propose', 'proposeMany', 'proposeAlternatives', 'proposeFigure', 'proposeChart', 'previewFigure', 'exportFigure', 'applyProposal', 'rejectProposal', 'undoProposal',
      'reopenProposal', 'reinsertProposal', 'patchProposal', 'undoRequest', 'resolveRequest', 'refreshRequests', 'resolveChange', 'resolveChangeList', 'acceptAll', 'rejectAll',
      'uploadEdited', 'restoreVersion', 'saveMilestone', 'addMemo', 'patchMemo', 'deleteMemo', 'replyMemo', 'askAiFromMemo', 'resolveMemo', 'createRequest', 'requestReview',
      'requestFinalReview', 'recoverRequest', 'retryRequest', 'cancelRequest', 'patchRequest', 'questionUsage', 'askRequest', 'startRequest', 'completeRequest', 'failRequest',
      '_completeBounced', 'agentBrief', 'agentRead', 'agentEdit', 'agentFinish', 'mcpGetRequest', 'mcpListChangeRequests', 'mcpGetChangeRequest', 'mcpCommentChangeRequest',
      'mcpReviewChangeRequest', 'withdrawProposals', 'formatCheckView', 'formatCheckHangul', 'patchSettings', 'exportSkillResource', 'readSkillResource'],
    upload: ['addAttachment', 'addRequestFile', 'attachmentText'],
  },
  crs: {
    read: ['mine', 'mineFile', 'list', 'get', 'agentView'],
    export: ['exportWithReviews'],
    edit: ['saveDraft', 'discard', 'rebase', 'patch', 'submit', 'review', 'addThread', 'replyThread', 'resolveThread', 'merge', 'close', 'reopen', 'adopt', 'adoptFormat'],
  },
  live: { edit: ['push', 'undoMine'] },
  // 첫 인자가 문서가 아니다(사용자·skill id) — skill 마다 한 작업자
  chat: { edit: ['readMacro', 'applyMacro', 'agencyRoleStyles', 'importSkill'] },
});

const int = (v, lo, hi, d) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n >= lo ? Math.min(hi, n) : d; };
/** 설정(config.server.docWorkers)과 환경 변수 → { enabled, count, heapMb, groups, hangMs, startMs } */
export function docWorkerSettings(cfg, env = process.env) {
  const o = cfg?.server?.docWorkers && typeof cfg.server.docWorkers === 'object' ? cfg.server.docWorkers : {};
  const cores = os.availableParallelism?.() || os.cpus().length || 2;
  const auto = Math.min(5, Math.max(2, Math.floor(cores / 3)));
  const wanted = env.HWPX_DOC_WORKER_GROUPS != null ? env.HWPX_DOC_WORKER_GROUPS.split(',').map((x) => x.trim()) : Array.isArray(o.groups) ? o.groups : DOC_WORKER_GROUPS;
  const groups = DOC_WORKER_GROUPS.filter((g) => wanted.includes(g));
  const enabled = env.HWPX_DOC_WORKERS != null ? env.HWPX_DOC_WORKERS !== '0' : o.enabled !== false;
  return { enabled: enabled && groups.length > 0 && !cfg?.local?.enabled && fs.existsSync(workerFile),
    count: int(env.HWPX_DOC_WORKERS ?? o.count, 1, 16, auto), heapMb: int(o.heapMb, 256, 65536, 4096), groups, hangMs: int(env.HWPX_DOC_WORKER_HANG_MS ?? o.hangMs, 1000, 3600_000, 5 * 60 * 1000),
    startMs: int(env.HWPX_DOC_WORKER_START_MS ?? o.startMs, 200, 3600_000, START_MS) };
}

const gone = () => new ServiceError('WORKER_RESTARTED', '문서를 처리하던 작업자가 멈춰 이 작업을 끝내지 못했습니다. 문서는 마지막으로 저장된 상태입니다 — 다시 시도하세요.', 503);

/** 메인에서 도는 일을 작업자가 부를 때 쓰는 이름(작업자 → 메인, 비동기) */
function mainCalls({ service }) {
  return {
    'layout.estimate': (docs, opts) => layoutChecker().estimate(docs, opts),
    'layout.tighten': (input, opts) => layoutChecker().tighten(input, opts),
    'pdf.convert': (bytes, opts) => pdfToHwpx(bytes, opts),
    'workFiles.attachment': (...a) => service.workFiles.attachment(...a),
    'workFiles.save': (...a) => service.workFiles.save(...a),
    'agencyEval.afterSave': (a) => service.agencyEval?.afterSave?.(a) ?? null,
    'agencyEval.viewText': (...a) => service.agencyEval.viewText(...a),
  };
}

/**
 * 문서 작업자를 띄우고 service·crs·live 의 메서드를 배분기로 바꿔 끼운다(server/index.js 가 경로를 모두 단 뒤 한 번 부른다).
 * → { state(), close() } | null(끔)
 */
export function installDocWorkers({ service, store, hub, config, crs, live, agents = null, chat = null, trackOperation = (fn) => fn(), log = (m) => console.error(m) }) {
  const s = docWorkerSettings(config);
  if (!s.enabled) return null;
  const targets = { service, crs, live, chat };
  const calls = mainCalls({ service });
  const slots = Array.from({ length: s.count }, (_, i) => ({ i, w: null, jobs: new Pending(), locks: new Map(), ops: new Map(), cfg: null, missed: 0, ready: false, late: false, waiting: [], stats: null, restarts: 0, bornAt: 0, fails: 0 }));
  const owners = new Map();   // 문서 id → { slot, at, busy, stateAt(AI 가 읽은 때), held(답을 보낸 뒤에도 그 작업자에서 도는 AI 실행) }
  const mainUntil = new Map();   // 문서 id → 이때까지 메인이 맡는다: 작업자가 없는 동안 AI 가 메인에서 읽은 문서(읽은 판이 메인 메모리에 있다 — 작업자끼리 옮기지 않는 까닭과 같다)
  const counts = { done: 0, failed: 0, fallback: 0, crashes: 0, hangs: 0, lateStarts: 0, moved: 0 };
  let closed = false;
  let badStarts = 0;             // 잇달아 준비를 마치지 못한 수(뜨다 죽음·늦음). 0 이 아니면 뜨는 중인 작업자를 기다리지 않는다 — 띄울 때마다 요청이 startMs 씩 서지 않게

  // ── 작업자에게 알려 둘 메인의 상태(바뀔 때만 보낸다) ──
  const agentSnapshot = () => {
    if (!agents?.byUser) return null;
    const handles = [];
    for (const name of [...agents.byUser.keys()]) for (const h of agents._handles(name)) { const { res, closed: c, ...rest } = h; handles.push(rest); }
    return { handles, lastUsed: [...agents.lastUsed] };
  };
  const stateNow = () => ({ cfg: config, agents: agentSnapshot(), flags: { telemetry: !!service.telemetry?.enabled, evalAvailable: !!service.agencyEval?.available } });
  function sync(slot) {
    const now = stateNow(); const key = JSON.stringify(now);
    if (slot.cfg === key) return;
    slot.cfg = key; slot.w.postMessage({ t: 'state', state: JSON.parse(key) });
  }

  // ── 잠금: 메인의 큐 하나 ──
  function grant(slot, m) {
    const w = slot.w;
    const run = () => new Promise((release) => {
      if (slot.w !== w || closed) return release();   // 기다리는 사이 그 작업자가 죽었다
      slot.locks.set(m.n, { release, key: m.key, chat: m.chat });
      w.postMessage({ t: 'grant', n: m.n });
    });
    const p = m.chat ? chat.withLock(m.key, run) : store.withDoc(m.key, run);
    p.catch(() => {});
  }

  function onMessage(slot, w, m) {
    if (slot.w !== w) return;
    if (m.t === 'ready') {
      slot.ready = true; slot.late = false; slot.missed = 0; badStarts = 0;
      sync(slot);   // 늦은 작업자에는 그사이 바뀐 상태를 보내지 않았다
      for (const job of slot.waiting.splice(0)) { try { w.postMessage(job.msg); } catch (e) { doHere(slot, job, String(e.message).slice(0, 120)); } }   // 기다리던 일
      if (!slot.jobs.map.size) w.unref();
      // 띄우는 사이 문서가 더 모였으면(재시작 직후 여럿이 한꺼번에) 하나 더
      let recent = 0; for (const v of owners.values()) if (v.busy || Date.now() - v.at < 60_000) recent++;
      if (recent > slots.filter((x) => x.w && !x.late).length) grow();
      return undefined;
    }
    if (m.t === 'done') { if (m.error) counts.failed++; else counts.done++; slot.fails = 0; slot.jobs.settle(m); if (!slot.jobs.map.size) w.unref(); return undefined; }
    if (m.t === 'lock') return grant(slot, m);
    if (m.t === 'unlock') { const l = slot.locks.get(m.n); slot.locks.delete(m.n); l?.release(); return undefined; }
    if (m.t === 'hub') return m.all ? hub.broadcastAll(m.msg) : hub.broadcast(m.id, m.msg);
    // 작업자 안에서 AI 가 문서를 읽었다 / 뒤에서 도는 실행이 시작·끝났다 — 그 문서는 이 작업자에 묶어 둔다(옮기면 읽은 판을 잃어 AI 글이 다른 문단에 들어간다)
    if (m.t === 'pin') { const o = owners.get(m.id); if (o?.slot === slot) o.stateAt = Date.now(); return undefined; }
    if (m.t === 'hold') { const o = owners.get(m.id); if (o?.slot === slot) o.held.set(m.n, m.run); return undefined; }
    if (m.t === 'release') { owners.get(m.id)?.held.delete(m.n); return undefined; }
    if (m.t === 'known') {
      setKnown(m.key, m.value);
      if (known.size > 500) { const old = Date.now() - 24 * 3600_000; for (const [k, v] of known) if (v.at < old) known.delete(k); }   // 하루 지난 창은 잊는다(live.js 와 같게)
      return undefined;
    }
    if (m.t === 'pong') { slot.missed = 0; slot.stats = m.stats; slot.perf = m.perf; slot.pong?.(); return undefined; }
    if (m.t === 'activity') { try { service.activity.mirror(m.id, m.rid, m.row); } catch { /* 진행 기록은 부가 기능 */ } return undefined; }
    if (m.t === 'agent') { const h = agents?._handles?.(m.user).find((x) => x.id === m.id); if (h) agents._write(h, m.chunk); return undefined; }
    if (m.t === 'agentUsed') { agents?.noteUsed?.(m.user, m.info); return undefined; }
    if (m.t === 'telemetry') { try { service.telemetry?.[m.method]?.(...m.args); } catch { /* 부가 기능 */ } return undefined; }
    if (m.t === 'op') { let end; const p = new Promise((r) => { end = r; }); slot.ops.set(m.n, end); trackOperation(() => p); return undefined; }
    if (m.t === 'opEnd') { slot.ops.get(m.n)?.(); slot.ops.delete(m.n); return undefined; }
    if (m.t === 'layout') {   // 편집 뒤 조판 검사: 결과를 넣은 작업자에게 돌려준다
      layoutChecker().enqueue({ ...m.job, deliver: (result) => { if (slot.w === w) w.postMessage({ t: 'layoutDone', n: m.n, result }); } });
      return undefined;
    }
    if (m.t === 'call') {
      const back = (x) => { if (slot.w === w) w.postMessage({ t: 'answer', n: m.n, ...x }); };
      Promise.resolve().then(() => calls[m.name](...reviveActors(reviveArgs(m), m.runs, asRun))).then((value) => back({ value, bytes: bytePaths(value) })).catch((e) => back({ error: packError(e) }));
    }
    return undefined;
  }
  // 서버 AI 실행 표지(기호 키)는 복제에서 빠진다 — 오갈 때마다 값을 따로 싣고 다시 단다(server/doc-wire.js actorRuns)
  const runOf = (u) => service._serverRunOf(u); const asRun = (u, run) => service._asServerRun(u, run);
  const reviveArgs = (m) => { for (const at of m.bytes || []) { let o = m.args; for (let i = 0; i < at.length - 1; i++) o = o[at[i]]; const u = o[at.at(-1)]; o[at.at(-1)] = Buffer.from(u.buffer, u.byteOffset, u.byteLength); } return m.args; };

  // 서버를 --max-old-space-size(운영 8192)로 띄우면 그 값이 작업자의 resourceLimits 를 덮는다(실측) — 띄우는 동안만 작업자 한도로 바꾼다. 이미 도는 메인의 한도는 바뀌지 않는다
  const processHeap = /--max[-_]old[-_]space[-_]size=(\d+)/.exec([...process.execArgv, process.env.NODE_OPTIONS || ''].join(' '))?.[1];
  function spawn(slot) {
    if (processHeap) v8.setFlagsFromString(`--max-old-space-size=${s.heapMb}`);
    let w;
    try { w = new Worker(workerFile, {
      workerData: { root, share: { docCacheMb: (Number(config.server?.docCacheMb) || 2048) / s.count, docCacheDocs: Math.ceil((Number(config.server?.docCacheDocs) || 64) / s.count) }, activitySeq: service.activity.shared() },
      resourceLimits: { maxOldGenerationSizeMb: s.heapMb },
    }); } catch (e) {   // 스레드를 만들지 못함(메모리·스레드 부족) — 타이머 안에서 던지면 서버가 꺼진다. 쉬었다 다시, 그동안은 메인이 한다
      if (processHeap) v8.setFlagsFromString(`--max-old-space-size=${processHeap}`);
      badStarts++; slot.fails++; log(`[문서 작업자 ${slot.i}] 띄우지 못했습니다: ${e.code || ''} ${e.message}`); return later(slot);
    }
    slot.w = w; slot.ready = false; slot.late = false; slot.cfg = null; slot.missed = 0; slot.bornAt = Date.now(); slot.stats = null; slot.perf = null;
    if (processHeap) w.once('online', () => v8.setFlagsFromString(`--max-old-space-size=${processHeap}`));
    w.on('message', (m) => onMessage(slot, w, m));
    w.on('error', (e) => dead(slot, w, e));
    w.on('exit', (code) => dead(slot, w, new Error(`작업자 종료(${code})`)));
    w.unref();
    setTimeout(() => lateStart(slot, w), s.startMs).unref?.();
    sync(slot);
    for (const [id, o] of owners) if (o.slot === slot) handOver(w, id);   // 죽었다 다시 뜬 작업자
  }

  /** 작업자에 건네지 않은 일을 메인에서 한다(부른 쪽이 기다리던 약속을 그 결과로 끝낸다) */
  function doHere(slot, { n, id, method, here }, why = null) {
    const p = slot.jobs.map.get(n); if (!p) return;
    slot.jobs.map.delete(n); counts.fallback++;
    if (why) log(`[문서 작업자] ${method} 는 메인에서 처리합니다: ${why}`);
    else if (KEEPS_STATE.test(method)) stayHere(id);
    Promise.resolve().then(here).then(p.ok, p.no);
  }
  /** 쓸 작업자가 없어 AI 가 메인에서 읽거나 고친 문서는 한동안 메인이 맡는다(작업자가 다시 생겨도 — 읽은 판의 주소를 옮길 이력이 여기 있다) */
  function stayHere(id) {
    const now = Date.now(); mainUntil.set(id, now + STATE_MS);
    if (mainUntil.size > 500) for (const [k, at] of mainUntil) if (at <= now) mainUntil.delete(k);
  }
  /**
   * 준비를 마치지 못했다(디스크가 아주 느리거나 멈춤): 기다리던 일은 메인이 하고 다른 작업자를 하나 더 띄운다(거듭되면 띄엄띄엄). 늦게라도 준비되면 그때부터 쓴다.
   * 끄지는 않는다 — 모듈을 읽는 중인 스레드를 terminate() 하면 V8 이 프로세스를 통째로 죽인다("Check failed: (location_) != nullptr" — 부르는 모듈에 최상위 await 가 있다, 2026-12-23 재현).
   * 멈춘 채로 남는 스레드는 많아야 자리 수만큼이다
   */
  function lateStart(slot, w) {
    if (closed || slot.w !== w || slot.ready) return;
    slot.late = true; badStarts++; counts.lateStarts++;
    log(`[문서 작업자 ${slot.i}] ${Math.round(s.startMs / 100) / 10}초 안에 준비를 마치지 못했습니다 — 기다리던 ${slot.waiting.length}건은 메인이 처리하고, 준비될 때까지 맡기지 않습니다`);
    for (const [id, o] of owners) if (o.slot === slot) owners.delete(id);   // 아직 아무 일도 하지 않은 작업자다
    for (const job of slot.waiting.splice(0)) doHere(slot, job);
    w.unref(); setTimeout(() => grow(true), badStarts > 1 ? badStarts * 60_000 : 0).unref?.();
  }

  /** 작업자가 죽음: 쥐고 있던 문서를 마지막 저장 상태로 맞춘 뒤 잠금을 푼다 → 그 작업자의 일은 503 → 새 작업자. 아직 건네지 않은 일은 메인이 한다 */
  function dead(slot, w, e) {
    if (slot.w !== w) return;
    slot.w = null; slot.late = false; const waiting = slot.waiting.splice(0);
    if (closed) { slot.jobs.failAll(gone); for (const l of slot.locks.values()) l.release(); slot.locks.clear(); return; }
    counts.crashes++; slot.restarts++; slot.fails++; if (!slot.ready) badStarts++;
    for (const job of waiting) doHere(slot, job);
    log(`[문서 작업자 ${slot.i}] 멈춤: ${e?.code || ''} ${e?.message || e} — 처리 중 ${slot.jobs.map.size}건`);
    for (const l of slot.locks.values()) {
      if (!l.chat) { try { if (store.repairCurrent(l.key)) log(`[문서 작업자 ${slot.i}] ${l.key} 를 마지막 저장 기록으로 맞췄습니다`); } catch (err) { log(`[문서 작업자] ${l.key} 확인 실패: ${err.message}`); } store.dropPeek(l.key); }
      l.release();
    }
    slot.locks.clear();
    for (const end of slot.ops.values()) end(); slot.ops.clear();
    slot.jobs.failAll(gone);
    // 그 작업자에서 돌던 서버 AI 실행은 끝낼 사람이 없다 — 선점 만료(15분)를 기다리지 않고 실패로 닫는다(다시 요청할 수 있게)
    for (const [id, o] of owners) if (o.slot === slot && o.held.size) { const runs = [...o.held.values()].filter((r) => r?.run); o.held.clear(); for (const r of runs) service.failLostRun(id, r.rid, r.run).catch((err) => log(`[문서 작업자] ${id} #${r.rid} 닫기 실패: ${err.message}`)); }
    later(slot);
  }
  /** 다시 띄우기. 곧바로 거듭 죽으면(시작 오류 등) 쉬었다가 — 그동안 이 자리의 문서는 다른 작업자나 메인이 맡는다 */
  function later(slot) { setTimeout(() => { if (!closed && !slot.w) spawn(slot); }, slot.fails > 1 ? Math.min(60_000, 1000 * 2 ** slot.fails) : 0).unref?.(); }

  // 작업자는 하나로 시작해 문서가 겹칠 때 하나씩 늘린다 — 한꺼번에 띄우면 모듈을 읽느라 서버 시작과 다른 일이 늦어진다(실측 12-22: 5개를 함께 띄우면 시작이 30초를 넘기도 했다)
  let growing = null;
  function grow(pastLate = false) {   // pastLate = 늦은 작업자를 두고 하나 더(lateStart 만)
    if (closed || growing?.w && !growing.ready && !(pastLate && growing.late)) return;
    const next = slots.find((x) => !x.w && !x.started); if (!next) return;
    next.started = true; growing = next; spawn(next);
  }

  // ── 배분 ──
  // 창마다의 메모 목록(server/live.js memoKnown — 열쇠 = 문서·사람·창)은 메인의 것 하나에 모은다: 작업자가 알린 것을 넣고, 문서를 맡길 때 넘기고, 메인이 한 저장의 것은 맡은 작업자에도 알린다.
  // 끊기면 창이 단 메모를 남이 단 것으로 알아 그 창에서 지워도 남는다(2026-12-24 — 메인과 작업자를 오갈 때)
  const known = live?.memoKnown ?? new Map(); const setKnown = Map.prototype.set.bind(known);
  known.set = (key, value) => { setKnown(key, value); owners.get(key.split('\u0000')[0])?.slot.w?.postMessage({ t: 'known', entries: [[key, value]] }); return known; };
  const handOver = (w, id) => { const entries = [...known].filter(([k]) => k.startsWith(`${id}\u0000`)); if (entries.length) w.postMessage({ t: 'known', entries }); };
  const longJob = (slot, now) => { for (const e of slot.jobs.map.values()) if (HEAVY.test(e.info.method) || now - e.info.at > LONG_JOB_MS) return true; return false; };
  function slotFor(id) {
    const now = Date.now();
    const stay = mainUntil.get(id); if (stay) { if (stay > now) return null; mainUntil.delete(id); }
    let o = owners.get(id);
    if (o && o.slot.w && (o.slot.ready || !badStarts) && (o.busy || o.held.size || now - o.at < IDLE_MS || now - o.stateAt < STATE_MS)) {
      // 옆 문서의 긴 일(모두 반영 등)을 기다리지 않게: 이 문서가 쉬고 있고 옮겨도 되는 상태면 일이 없는 작업자로(문서는 디스크에서 다시 읽는다)
      if (o.busy || o.held.size || now - o.stateAt < STATE_MS || !longJob(o.slot, now)) return o;
      const free = slots.find((x) => x.w && x.ready && !x.jobs.map.size);
      if (!free) { grow(); return o; }
      o.slot.w.postMessage({ t: 'drop', id }); o.slot = free; counts.moved++; handOver(free.w, id);
      return o;
    }
    const ready = slots.filter((x) => x.w && x.ready); const pool = ready.length ? ready : badStarts ? [] : slots.filter((x) => x.w && !x.late);
    if (!pool.length) return null;
    if (owners.size > 500) for (const [k, v] of owners) if (!v.busy && !v.held.size && now - v.at > IDLE_MS && now - v.stateAt > STATE_MS) owners.delete(k);
    // 지금 하는 일이 적고, 최근 5분 안에 쓴 문서가 적은 작업자
    const recent = new Map(pool.map((x) => [x, 0]));
    for (const v of owners.values()) if (recent.has(v.slot) && (v.busy || now - v.at < 5 * 60 * 1000)) recent.set(v.slot, recent.get(v.slot) + 1);
    const slot = pool.reduce((a, b) => ((b.jobs.map.size - a.jobs.map.size) || (recent.get(b) - recent.get(a))) < 0 ? b : a);
    if (slot !== o?.slot) handOver(slot.w, id);
    o = { slot, at: now, busy: 0, stateAt: 0, held: new Map() }; owners.set(id, o);
    if (recent.get(slot) > 0 || slot.jobs.map.size) grow();   // 고른 작업자가 이미 다른 문서를 맡고 있다 — 다음 문서를 위해 하나 더
    return o;
  }
  /** 작업자에 보낸다. 쓸 작업자가 없거나 보낼 수 없는 값(함수 등)이면 null 을 돌려주고 부른 쪽이 메인에서 한다. here = 메인에서 하는 같은 일(준비를 기다리던 작업자를 못 쓰게 되면) */
  function send(id, target, method, args, here) {
    const o = slotFor(id); if (!o) { if (KEEPS_STATE.test(method)) stayHere(id); return null; }
    const { slot } = o; const trace = currentAiDebug();
    sync(slot);
    const { n, promise } = slot.jobs.open({ target, method, at: Date.now() });
    const msg = { t: 'job', n, target, method, args, runs: actorRuns(args, runOf), debug: trace ? { context: trace.context, runId: trace.runId } : null };
    if (!slot.ready) slot.waiting.push({ n, id, method, msg, here: AsyncResource.bind(here) });   // 준비를 마치면 건넨다(onMessage 'ready'). 메인이 하게 되면 이 요청의 맥락(server/ai-debug.js)에서
    else try { slot.w.postMessage(msg); }
    catch (e) {
      slot.jobs.map.delete(n); if (e?.name !== 'DataCloneError') throw e;
      counts.fallback++; log(`[문서 작업자] ${target}.${method} 는 메인에서 처리합니다(보낼 수 없는 값): ${String(e.message).slice(0, 120)}`);
      return null;
    }
    slot.w.ref();   // 맡긴 일이 있는 동안은 프로세스를 붙잡는다(서버가 뜨기 전 예시 문서 넣기 — 붙잡지 않으면 답을 기다리다 끝난다)
    o.busy++; if (KEEPS_STATE.test(method)) o.stateAt = Date.now();
    return promise.finally(() => { o.busy--; o.at = Date.now(); });
  }
  const onMain = (id) => {
    if (typeof id !== 'string' || !id) return true;
    let m = null; try { m = store.peekMeta(id); } catch { return true; }
    return !m || !!m.tutorialSession;   // 없는 문서(404)·연습 문서는 예전 길
  };

  // 메인이 기억해 두는 열기 응답(문단 목록·작업본): 기록 번호와 파일 정보가 그대로면 작업자에 묻지 않는다
  const opened = new Map(); const OPENED_BYTES = 192 * 1024 * 1024; let openedBytes = 0;
  const stampOf = (id) => { const st = fs.statSync(path.join(store._docDir(id), 'current.hwpx'), { throwIfNoEntry: false }); return st ? `${Number(service._metaView(id).version) || 0}:${st.mtimeMs}:${st.size}:${st.ino}` : null; };
  const recall = (id, key) => { try { const e = opened.get(id); if (!e || e.stamp !== stampOf(id)) return null; opened.delete(id); opened.set(id, e); return e.items.get(key) || null; } catch { return null; } };
  const forget = (id) => { const e = opened.get(id); if (e) { opened.delete(id); openedBytes -= e.bytes; } };
  const keep = (id, key, version, value, bytes) => {
    let stamp = null; try { stamp = stampOf(id); } catch { return; }
    if (!stamp || !stamp.startsWith(`${version}:`)) return;   // 그 사이 새 기록이 생겼다
    if (opened.get(id)?.stamp !== stamp) forget(id);
    let e = opened.get(id); if (!e) { e = { stamp, items: new Map(), bytes: 0 }; opened.set(id, e); }
    if (!e.items.has(key)) { e.bytes += bytes; openedBytes += bytes; } e.items.set(key, value);
    for (const k of opened.keys()) { if (openedBytes <= OPENED_BYTES || k === id) break; forget(k); }
  };
  const parasKey = ({ view = 'final', nested = true } = {}) => `p|${view}|${nested ? 1 : 0}`;
  const memo = {
    paragraphsPayload: { get: (id, a) => recall(id, parasKey(a[0])), put: (id, a, v) => keep(id, parasKey(a[0]), v.version, v, v.item.buf.length * 2) },
    workingSnapshot: { get: (id) => recall(id, 'w'), put: (id, a, v) => { if (v.tag) keep(id, 'w', v.version, v, v.bytes.length); } },
  };

  for (const [name, target] of Object.entries(targets)) {
    if (!target) continue;
    for (const group of s.groups) for (const method of METHODS[name][group] || []) {
      const orig = target[method]; if (typeof orig !== 'function') continue;
      const m = name === 'service' ? memo[method] : null;
      target[method] = function (...args) {
        // 사본 흉내(page-estimate.js sandbox — Object.create(service))는 늘 제자리에서
        if (this !== target || closed || (name !== 'chat' && onMain(args[0]))) return orig.apply(this, args);
        const hit = m?.get(args[0], args.slice(1)); if (hit) return Promise.resolve(hit);
        const p = send(name === 'chat' ? `skill:${typeof args[1] === 'string' ? args[1] : 'new'}` : args[0], name, method, args, () => orig.apply(this, args));
        if (!p) return orig.apply(this, args);
        return m ? p.then((v) => { m.put(args[0], args.slice(1), v); return v; }) : p;
      };
    }
  }
  if (s.groups.includes('read')) {
    const { workingTag, paragraphsTag } = service;
    service.workingTag = function (id) { const v = recall(id, 'w'); return v ? { version: v.version, tag: v.tag } : workingTag.call(this, id); };
    service.paragraphsTag = function (id, opts = {}) { const v = recall(id, parasKey(opts)); return v ? { version: v.version, tag: v.item.tag } : paragraphsTag.call(this, id, opts); };
  }
  if (s.groups.includes('upload')) {
    const orig = service.createDocument;
    // 새 문서: id 를 먼저 정해 그 문서를 맡을 작업자가 검사·변환·첫 저장까지 한다(그 작업자의 문서 캐시가 바로 데워진다)
    service.createDocument = function (args) {
      if (this !== service || closed || args?.extra?.tutorialSession) return orig.call(this, args);
      const id = args.id || store.newId();
      return send(id, 'service', 'createDocument', [{ ...args, id }], () => orig.call(this, args)) || orig.call(this, args);
    };
  }

  // 관리자 셈(캐시)은 작업자의 것을 더해서 보인다 — GET /api/admin/perf-cache 는 새 셈을 받아 온 뒤(refreshPerf), [상태]는 마지막 셈으로
  const add = (a, b) => { if (typeof a === 'number' && typeof b === 'number') return a + b; if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a)) { const o = { ...a }; for (const k of Object.keys(b)) o[k] = k in o ? add(o[k], b[k]) : b[k]; return o; } return a ?? b; };
  const perfHere = service.perfCacheStats;
  service.perfCacheStats = function () {
    const here = perfHere.call(this); if (this !== service) return here;
    let out = here; for (const x of slots) if (x.w && x.perf) out = add(out, x.perf);
    return { ...out, process: here.process };   // rss 는 프로세스 하나의 값이다
  };
  service.refreshPerf = () => Promise.all(slots.filter((x) => x.w && x.ready).map((x) => new Promise((ok) => { const t = setTimeout(ok, 1000); x.pong = () => { clearTimeout(t); x.pong = null; ok(); }; x.w.postMessage({ t: 'ping' }); })));

  // 메인이 문서를 버리면(지우기·같은 자리에 다시 만들기·반쯤 고친 문서) 맡은 작업자의 사본도 버린다
  const drop = store.cache.delete.bind(store.cache);
  store.cache.delete = (id) => { const o = owners.get(id); o?.slot.w?.postMessage({ t: 'drop', id }); forget(id); return drop(id); };
  // 메인에서 남긴 진행 기록도 작업자의 사본에(같은 요청의 되풀이 줄 가리기 — server/layout-check.js)
  service.activity.onAdd = (id, rid, row) => { owners.get(id)?.slot.w?.postMessage({ t: 'activity', id, rid, row }); };
  if (agents) for (const k of ['connect', 'disconnect', 'noteUsed']) {
    const orig = agents[k]; agents[k] = function (...a) { const out = orig.apply(this, a); for (const x of slots) if (x.w && !x.late && !closed) sync(x); return out; };
  }

  grow();
  const every = Math.min(PING_MS, Math.max(200, s.hangMs / 4));
  const pinger = setInterval(() => {
    for (const slot of slots) {
      if (!slot.w || slot.late) continue;   // 늦은 작업자에는 읽지 못할 핑을 쌓지 않는다
      // 시계가 아니라 '답 없이 보낸 핑 수'로 센다 — PC 가 절전에서 깨면 시계만 훌쩍 간다. 끝낸 뒤의 정리(dead)는 스레드가 정말 끝났을 때(exit) 한다: 쓰던 파일과 겹치지 않게
      if (slot.ready && slot.missed * every > s.hangMs) { if (slot.missed !== Infinity) { counts.hangs++; log(`[문서 작업자 ${slot.i}] ${Math.round(s.hangMs / 1000)}초 넘게 답이 없어 다시 띄웁니다`); slot.missed = Infinity; slot.w.terminate().catch(() => {}); } continue; }
      if (slot.ready) slot.missed++;
      slot.w.postMessage({ t: 'ping' });
    }
  }, every);
  pinger.unref();

  return {
    settings: s,
    /** 관리자 [상태] — 셈만(문서 id·글 없음) */
    state: () => ({ count: s.count, up: slots.filter((x) => x.w && x.ready).length, groups: [...s.groups], active: slots.reduce((a, x) => a + x.jobs.map.size, 0), ...counts,
      workers: slots.map((x) => ({ up: !!x.w && !x.late, active: x.jobs.map.size, locks: x.locks.size, restarts: x.restarts, ...(x.stats || {}) })) }),
    _slots: slots, _owner: (id) => owners.get(id)?.slot.i ?? null,
    async close() {
      closed = true; clearInterval(pinger);
      // 뜨는 도중의 작업자는 준비를 마칠 때까지(3초) 기다렸다 끈다. 그래도 준비되지 않으면 끄지 않고 둔다 — 곧 프로세스가 끝난다(까닭은 lateStart)
      await Promise.all(slots.map(async (x) => {
        const { w } = x; if (!w) return;
        if (!x.ready) await new Promise((ok) => { const t = setTimeout(ok, 3000); const end = () => { clearTimeout(t); ok(); }; w.on('message', (m) => { if (m.t === 'ready') end(); }); w.once('exit', end); });
        if (x.ready) await w.terminate().catch(() => {}); else x.jobs.failAll(gone);
      }));
    },
  };
}
