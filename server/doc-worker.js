// [hwpx-cowork] 2026-12-22 문서 작업자(worker_threads — server/doc-workers.js 가 띄운다, 설계 docs/DOC_WORKERS.md).
// 메인과 같은 설정·데이터 폴더로 서비스를 하나 만들어 문서 일을 한다. 메인에만 있는 것은 여기서 대신 세운다:
//   문서·대화 잠금 → 메인에서 받아 온다 · WebSocket 알림(hub)·텔레메트리·서식 대조 → 메인에 전한다 · 에이전트 연결 → 메인이 준 목록 사본(보내기는 메인이)
//   조판 작업자·PDF 변환·파일 링크 → 메인의 것을 부른다(작업자마다 따로 띄우지 않는다)
import { parentPort, workerData } from 'node:worker_threads';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { loadConfig } from './config.js';
import { TutorialStore } from './tutorial-store.js';
import { Service } from './service.js';
import { AiProposer } from './ai.js';
import { AgentRegistry } from './agents.js';
import { ChangeRequests } from './crs.js';
import { LiveEditor } from './live.js';
import { createChat } from './chat.js';
import { createPersonalAi } from './personal-ai.js';
import { createAiRun } from './ai-run.js';
import { createNewDocStyles } from './new-doc-style.js';
import { createFormatIndex } from './format-index.js';
import { agencySkillOn } from './agency-flag.js';
import { withAiDebug } from './ai-debug.js';
import { setLayoutChecker } from './layout-check.js';
import { setPdfConverter } from './pdf-convert.js';
import { bytePaths, packError, Pending, actorRuns, reviveActors } from './doc-wire.js';

const post = (m) => parentPort.postMessage(m);
const cfg = loadConfig(workerData.root);

// ── 메인 부르기(비동기) ──
const answers = new Pending();
// 서버 AI 실행 표지(기호 키)는 복제에서 빠진다 — 값을 따로 실어 보내고 메인이 다시 단다(server/doc-wire.js actorRuns, 2026-12-23)
const callMain = (name, ...args) => { const { n, promise } = answers.open(); post({ t: 'call', n, name, args, bytes: bytePaths(args), runs: actorRuns(args, (u) => service._serverRunOf(u)) }); return promise; };

// ── 잠금: 메인의 큐에서 받아 온다 ──
const waiting = new Map(); let lockSeq = 0;
async function withMainLock(key, chat, fn) {
  const n = ++lockSeq;
  await new Promise((go) => { waiting.set(n, go); post({ t: 'lock', n, key, chat }); });
  try { return await fn(); } finally { post({ t: 'unlock', n }); }
}

const store = new TutorialStore(cfg.dataDir);
store.cache.configure({ ...(cfg.server || {}), ...workerData.share });
{
  // 안쪽 큐(queues)는 그대로 둔다 — 문서 캐시가 '쓰는 중'을 이것으로 안다(server/store.js DocCache)
  const local = store.withDoc.bind(store);
  store.withDoc = (id, fn) => local(id, () => withMainLock(id, false, fn));
}
const hub = { broadcast: (id, msg) => post({ t: 'hub', id, msg }), broadcastAll: (msg) => post({ t: 'hub', all: true, msg }), agentList: () => agents.presenceList() };
const service = new Service({ store, hub, config: cfg, ai: new AiProposer(cfg) });

// ── 에이전트 연결의 사본: 고르는 규칙(server/agents.js)은 같은 코드로 여기서, 실제 보내기는 메인이 ──
const agents = new AgentRegistry({ hub: null });
{
  const noteUsed = agents.noteUsed.bind(agents);
  agents.noteUsed = (user, info) => { noteUsed(user, info); post({ t: 'agentUsed', user: typeof user === 'string' ? user : user?.name, info }); };
}
function setAgents(snap) {
  agents.byUser.clear(); agents.lastUsed = new Map(snap?.lastUsed || []);
  for (const h of snap?.handles || []) {
    const handle = { ...h, closed: false, res: { destroyed: false, writableEnded: false, write: (chunk) => post({ t: 'agent', user: h.user, id: h.id, chunk }), end() {} } };
    if (!agents.byUser.has(h.user)) agents.byUser.set(h.user, new Set());
    agents.byUser.get(h.user).add(handle);
  }
}
service.agents = agents;

const flags = { telemetry: false, evalAvailable: false };
service.telemetry = new Proxy({}, { get: (_t, k) => (k === 'enabled' ? flags.telemetry : typeof k === 'string' ? (...args) => { try { post({ t: 'telemetry', method: k, args }); } catch { /* 부가 기능 */ } } : undefined) });
service.agencyEval = { get available() { return flags.evalAvailable; }, afterSave: (a) => callMain('agencyEval.afterSave', a), viewText: (...a) => callMain('agencyEval.viewText', ...a) };
service.workFiles = { attachment: (...a) => callMain('workFiles.attachment', ...a), save: (...a) => callMain('workFiles.save', ...a) };
service.tutorialChatGPTReady = () => false;   // 연습 문서는 메인에서 한다
let opSeq = 0;
service.trackOperation = (fn) => { const n = ++opSeq; post({ t: 'op', n }); return Promise.resolve().then(fn).finally(() => post({ t: 'opEnd', n })); };
service.activity.share(workerData.activitySeq);
service.activity.onAdd = (id, rid, row) => post({ t: 'activity', id, rid, row });

const chat = createChat({ config: cfg, service, withLock: (key, fn) => withMainLock(key, true, fn) });
service.chat = chat;
service.newDocStyle = createNewDocStyles({ dataDir: cfg.dataDir, service });
if (agencySkillOn()) service.formatIndex = createFormatIndex({ config: cfg, chat });
const crs = new ChangeRequests({ service, store, hub, config: cfg, registry: agents }); service.crs = crs;
const live = new LiveEditor({ service, crs }); service.live = live;
const targets = { service, crs, live, chat };
// 창마다의 메모 목록은 메인에도(문서를 다른 작업자로 옮기거나 이 작업자가 죽어도 이어지게)
const setKnown = Map.prototype.set.bind(live.memoKnown);
live.memoKnown.set = (key, value) => { setKnown(key, value); post({ t: 'known', key, value }); return live.memoKnown; };

// AI 가 읽은 문서·뒤에서 도는 실행을 메인에 알린다(그동안 이 문서를 다른 작업자로 옮기지 않는다)
const noteReader = service._noteReader;
service._noteReader = function (id, ...rest) { post({ t: 'pin', id }); return noteReader.call(this, id, ...rest); };
let holdSeq = 0;
for (const [name, runOf] of [['_runAi', (a) => ({ rid: a[0], run: a[3] ?? null })], ['_runAiDetached', (a) => ({ rid: a[0], run: a[3] ?? null })], ['_createRequestCore', () => null]]) {
  const orig = service[name];
  service[name] = function (id, ...rest) {
    const n = ++holdSeq; post({ t: 'hold', id, n, run: runOf(rest) });
    let p; try { p = orig.call(this, id, ...rest); } catch (e) { post({ t: 'release', id, n }); throw e; }
    Promise.resolve(p).catch(() => {}).finally(() => post({ t: 'release', id, n }));
    return p;
  };
}

// ── 조판 작업자·PDF 변환은 메인의 것 하나를 함께 쓴다 ──
const delivers = new Map(); let layoutSeq = 0;
setLayoutChecker({
  estimate: (docs, opts) => callMain('layout.estimate', docs, opts),
  tighten: (input, opts) => callMain('layout.tighten', input, opts),
  paraPages: (bytes, opts = {}) => callMain('layout.tighten', { bytes }, { ...opts, kind: 'paraPages' }),
  enqueue: ({ deliver, ...job }) => { const n = ++layoutSeq; delivers.set(n, deliver); post({ t: 'layout', n, job }); },
});
setPdfConverter((bytes, opts) => callMain('pdf.convert', bytes, opts));

// ── 메인에서 바뀌는 설정·파일 ──
// 폴더·개인 AI 키·모델 설정은 메인이 파일로 저장한다. 메모리에 들고 있는 모듈은 파일이 바뀌면 새로 만든다
const watched = [
  ['folders.json', () => { service._library = null; }],
  ['personal-ai.json', () => { service.personalAi = createPersonalAi({ config: cfg }); }],
  ['ai-run.json', () => { service.aiRun = createAiRun({ config: cfg }); }],
].map(([name, renew]) => ({ file: path.join(cfg.dataDir, name), renew, mark: undefined }));
function refreshFiles(force = false) {
  for (const x of watched) {
    const st = fs.statSync(x.file, { throwIfNoEntry: false }); const mark = st ? `${st.mtimeMs}:${st.size}:${st.ino}` : null;
    if (force || mark !== x.mark) { x.mark = mark; x.renew(); }
  }
}
let cfgKey = null;
function setState({ cfg: next, agents: snap, flags: f }) {
  for (const k of Object.keys(cfg)) if (!(k in next)) delete cfg[k];
  Object.assign(cfg, next); Object.assign(flags, f);
  const key = JSON.stringify(next);
  if (key !== cfgKey) { cfgKey = key; service.ai = new AiProposer(cfg); refreshFiles(true); }
  setAgents(snap);
}

const loop = monitorEventLoopDelay({ resolution: 20 }); loop.enable();
const stats = () => { const max = loop.max / 1e6; loop.reset(); const m = v8.getHeapStatistics(); return { loopMaxMs: Math.round(max), heapUsedMb: Math.round(m.used_heap_size / 1048576), heapLimitMb: Math.round(m.heap_size_limit / 1048576), docs: store.cache.size, docCacheMb: Math.round(store.cache.weight / 1048576) }; };

const buffers = (v, depth = 0) => {   // 받은 인자의 바이트를 Buffer 로(제자리)
  if (v == null || typeof v !== 'object' || depth > 6) return v;
  if (v instanceof Uint8Array) return Buffer.isBuffer(v) ? v : Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) if (v[i] && typeof v[i] === 'object') v[i] = buffers(v[i], depth + 1); return v; }
  if (Object.getPrototypeOf(v) === Object.prototype) for (const k of Object.keys(v)) if (v[k] && typeof v[k] === 'object') v[k] = buffers(v[k], depth + 1);
  return v;
};

// '준비됨'은 모듈 평가가 끝난 뒤에 알린다(2026-12-24) — 메인은 이 소식 뒤에만 일을 건네고 끈다. 평가 도중의 terminate() 는 V8 이 프로세스를 통째로 죽인다(server/doc-workers.js lateStart)
setImmediate(() => { post({ t: 'ready' }); try { service.warmStartup(); } catch { /* 넘김 */ } });
async function job(m) {
  try {
    refreshFiles();
    const args = reviveActors(buffers(m.args), m.runs, (u, run) => service._asServerRun(u, run)); const target = targets[m.target];
    const run = () => target[m.method](...args);
    const value = await (m.debug ? withAiDebug({ directory: path.join(cfg.dataDir, 'runtime', 'ai-debug'), context: { ...m.debug.context, parentRunId: m.debug.runId, worker: true } }, run) : run());
    try { post({ t: 'done', n: m.n, value, bytes: bytePaths(value) }); }
    catch (e) { if (e?.name !== 'DataCloneError') throw e; throw new Error(`작업자 응답을 옮기지 못했습니다(${m.target}.${m.method}): ${e.message}`); }
  } catch (e) { post({ t: 'done', n: m.n, error: packError(e) }); }
}

parentPort.on('message', (m) => {
  if (m.t === 'job') return void job(m);
  if (m.t === 'grant') { const go = waiting.get(m.n); waiting.delete(m.n); return go?.(); }
  if (m.t === 'answer') return answers.settle(m);
  if (m.t === 'state') return setState(m.state);
  if (m.t === 'drop') { store.cache.delete(m.id); service._wcDrop(m.id); return store.dropPeek(m.id); }
  if (m.t === 'activity') return service.activity.mirror(m.id, m.rid, m.row);
  if (m.t === 'known') { for (const [k, v] of m.entries) setKnown(k, v); return undefined; }
  if (m.t === 'layoutDone') { const f = delivers.get(m.n); delivers.delete(m.n); return f?.(m.result); }
  if (m.t === 'ping') return post({ t: 'pong', stats: stats(), perf: service.perfCacheStats() });
  return undefined;
});
