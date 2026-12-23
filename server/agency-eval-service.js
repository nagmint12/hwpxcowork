// [hwpx-cowork] 2026-12-19 기관 서식 엔진 평가 서비스(사용자 지시 '기관 서식 기능에 엔진과 사용자(선택)가 그 서식을 평가하는 기능').
// 학습 저장(skill_save·skill_update) 뒤 서버가 뒤에서 평가를 돌리고(대기열 · 한 번에 하나 · 자식 프로세스 server/agency-eval-worker.js),
// 결과와 사용자 평가를 <dataDir>/chat/skills/eval/ 에 저장해 REST(server/routes/agency.js)·MCP 보기 read(view='skill_eval')에 준다.
// · 평가는 판단 자료다 — 저장·완료를 막지 않고 기다리지 않는다(12-14). 평가가 실패해도 서버·저장 흐름은 그대로다.
// · 운영 서버 프로세스 안에서 평가를 돌리지 않는다: 자식이 임시 서버를 하나 더 띄우고 큰 묶음은 수 GB 를 쓴다(L2 실측) — 자식 하나 · 대기열 · 시간 한도 · 메모리 상한.
// · 자식 정리: 자식과 IPC 통로로 잇는다 — 서버가 끝나면(강제 종료도) 통로가 끊기고 자식이 제 임시 서버를 pid 로 끄고 끝난다.
//   시간이 넘으면 통로를 끊어 정리를 맡기고, 3초 안에 안 끝나면 자식과 자식이 알린 임시 서버를 pid 로(Windows 는 taskkill /T) 끈다.
// · 저장 자리: eval/<id>.v<판>.json(판마다 남는다 — skill 이력 history/ 와 같은 꼴) · eval/<id>.review.json(사용자 평가 하나) — 묶음은 고치지 않는다.
// · 캐시 열쇠 = 묶음 sha256 + 평가 판(EVAL_VERSION·FIDELITY_VERSION): 같으면 다시 돌리지 않는다(force 는 다시). 결과를 낸 서버 코드(server·engine 의
//   JS 지문)가 지금과 다르면 stale:true 로 알린다(다시 돌리지는 않는다 — 사람이 [다시 평가]).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './store.js';
import { removeFile } from './fs-safe.js';   // rmSync 는 Node 24.11 에서 한글 경로의 프로세스를 죽인다
import { ServiceError } from './service-error.js';
import { removeRunDirectory } from './codex-ai.js';
import { agencySkillOn } from './agency-flag.js';
// 평가 판(캐시 열쇠) — agency-eval.js 는 상수만 읽는다(이 프로세스에서 평가를 돌리지 않는다)
import { EVAL_VERSION } from './agency-eval.js';
import { FIDELITY_VERSION, FIDELITY_KINDS } from '../engine/agency/fidelity.js';

// [hwpx-cowork] 2026-12-21 Q2 4-B 차이 갈래 = HWPX(engine/agency/fidelity.js FIDELITY_KINDS) + Word 평가의 구역(server/docx-eval.js DOCX_EVAL_KINDS 의 section)
const EVAL_KINDS = Object.freeze([...FIDELITY_KINDS, 'section']);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EVAL_RECORD_VERSION = 1;
export const REVIEW_VERSION = 1;
// [hwpx-cowork] 2026-12-20 자동 한도 10분 → 20분(통합 실측: 큰 skill(샘플 18)은 혼자 576~684초, 다른 평가와 함께면 600초를 넘겨 자동 평가가 늘 시간 넘김) — 수동 30분은 그대로
export const EVAL_DEFAULTS = Object.freeze({ auto: true, autoTimeoutMs: 20 * 60 * 1000, manualTimeoutMs: 30 * 60 * 1000, maxHeapMb: 4096 });
export const REVIEW_LIMITS = Object.freeze({ note: 500, items: 200 });
const QUEUE_MAX = 100;              // 대기열 한도(넘는 자동 평가는 받지 않는다 — 사람이 나중에 [평가])
const KILL_WAIT_MS = 3000;          // 통로를 끊은 뒤 자식이 스스로 끝나기를 기다리는 시간
const SWEEP_AGE_MS = 6 * 3600 * 1000;   // 남은 작업 폴더(강제 종료로 못 지운 것)를 다음 시작 때 지우는 나이
const JOB_PREFIX = 'hwpx-evalsvc-';
const SID = /^k[0-9a-f]{12}$/;
const nowIso = () => new Date().toISOString();
const clip = (s, n) => { const a = Array.from(String(s ?? '').replace(/\s+/g, ' ').trim()); return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join(''); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const fail = (code, message, status = 400) => new ServiceError(code, message, status);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; return null; } };
const intIn = (v, lo, hi, d) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Math.round(Number(v)) : d);

/** 설정(config.agencyEval — 부를 때마다 읽는다): 자동 실행·시간 한도·자식 메모리 상한 */
export function evalSettings(cfg) {
  const o = cfg?.agencyEval && typeof cfg.agencyEval === 'object' ? cfg.agencyEval : {};
  return {
    auto: o.auto !== false,
    autoTimeoutMs: intIn(o.autoTimeoutMs, 1000, 6 * 3600 * 1000, EVAL_DEFAULTS.autoTimeoutMs),
    manualTimeoutMs: intIn(o.manualTimeoutMs, 1000, 12 * 3600 * 1000, EVAL_DEFAULTS.manualTimeoutMs),
    maxHeapMb: intIn(o.maxHeapMb, 256, 65536, EVAL_DEFAULTS.maxHeapMb),
    // 자식이 스스로 시간 넘김을 알릴 때까지 더 기다리는 시간(시험에서 0) — 넘으면 서버가 pid 로 끈다
    graceMs: intIn(o.graceMs, 0, 10 * 60 * 1000, 15000),
  };
}

/** NODE_OPTIONS 에 메모리 상한 — 자식과 자식이 띄우는 임시 서버가 함께 읽는다(있던 상한은 바꾼다) */
function nodeOptions(prev, heapMb) {
  const rest = String(prev || '').split(/\s+/).filter((x) => x && !/^--max-old-space-size(=|$)/.test(x));
  return [...rest, `--max-old-space-size=${heapMb}`].join(' ');
}

/** pid 하나(와 그 자식)를 끈다 — 내가 띄운 pid 만 부른다. 이름으로 끄지 않는다 */
function killPid(pid, { sync = false } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve();
  if (process.platform === 'win32') {
    const args = ['/PID', String(pid), '/T', '/F'];
    if (sync) { try { spawnSync('taskkill.exe', args, { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch { /* 이미 끝남 */ } return Promise.resolve(); }
    return new Promise((resolve) => {
      let k; try { k = spawn('taskkill.exe', args, { windowsHide: true, stdio: 'ignore', shell: false }); } catch { resolve(); return; }
      const t = setTimeout(resolve, 5000); t.unref?.();
      k.once('exit', () => { clearTimeout(t); resolve(); }); k.once('error', () => { clearTimeout(t); try { process.kill(pid, 'SIGKILL'); } catch { /* 없음 */ } resolve(); });
    });
  }
  try { process.kill(pid, 'SIGKILL'); } catch { /* 이미 끝남 */ }
  return Promise.resolve();
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** 서버 코드 지문(server·engine·bundle 의 JS) — 결과가 그 뒤 코드 변경으로 낡았는지(stale) 보는 표지. 처음 쓸 때 한 번 센다 */
function codeMarkOf(root) {
  const h = crypto.createHash('sha256');
  for (const r of codeFiles(root)) { try { h.update(r); h.update('\0'); h.update(fs.readFileSync(path.join(root, r))); h.update('\0'); } catch { /* 읽지 못한 파일은 건너뛴다 */ } }
  return h.digest('hex').slice(0, 16);
}
/** [hwpx-cowork] 2026-12-22 서버 시작 뒤 미리 세는 길 — 같은 지문을 파일마다 양보하며(한 번에 세면 메인이 0.2초쯤 멈췄다, 실측) */
async function codeMarkSlow(root) {
  const h = crypto.createHash('sha256');
  for (const r of codeFiles(root)) { let b; try { b = await fs.promises.readFile(path.join(root, r)); } catch { h.update(r); h.update('\0'); continue; } h.update(r); h.update('\0'); h.update(b); h.update('\0'); }
  return h.digest('hex').slice(0, 16);
}
function codeFiles(root) {
  const out = [];
  const walk = (rel) => {
    let ents; try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'examples' && e.name !== 'templates') walk(r); continue; }
      if (!/\.(m?js|cjs)$/.test(e.name)) continue;
      out.push(r);
    }
  };
  for (const d of ['server', 'engine', 'bundle']) walk(d);
  return out;
}

/** diffs 를 종류마다 몇 개로(큰 차이 먼저 · minor 는 뒤) — 나머지는 수만 */
function shortRegion(g, perKind = 3) {
  const out = { n: g.n, name: g.name, from: g.from, to: g.to, verdict: g.verdict, ...(g.minor_only ? { minor_only: true } : {}) };
  if (g.rebuilt_range) out.rebuilt_range = g.rebuilt_range;
  if (g.page_start) out.page_start = g.page_start;
  // [hwpx-cowork] 2026-12-19 L7 사람이 읽는 쪽 설정 글(example_label·rebuilt_label — engine/agency/fidelity.js pageLabels)도 싣는다
  if (g.page_parts) out.page_parts = g.page_parts.same ? { same: true } : { same: false, example: g.page_parts.example ?? null, rebuilt: g.page_parts.rebuilt ?? null,
    ...(g.page_parts.example_label ? { example_label: g.page_parts.example_label } : {}), ...(g.page_parts.rebuilt_label ? { rebuilt_label: g.page_parts.rebuilt_label } : {}) };
  const diffs = Array.isArray(g.diffs) ? g.diffs : [];
  const kinds = {}; const shown = [];
  for (const k of EVAL_KINDS) {
    const all = diffs.filter((d) => d.kind === k);
    if (!all.length && !g.counts?.[k]) continue;
    const major = all.filter((d) => !d.minor); const minor = all.filter((d) => d.minor);
    const total = g.counts?.[k] ?? all.length;
    // [hwpx-cowork] 2026-12-19 L7 example_label·rebuilt_label(사람이 읽는 글 — 웹 카드가 보인다)도 통과
    const pick = [...major, ...minor].slice(0, perKind).map((d) => ({ kind: d.kind, where: d.where, example: clip(d.example, 120), rebuilt: clip(d.rebuilt, 120), ...(d.example_label ? { example_label: clip(d.example_label, 120) } : {}), ...(d.rebuilt_label ? { rebuilt_label: clip(d.rebuilt_label, 120) } : {}), ...(d.note ? { note: clip(d.note, 120) } : {}), ...(d.minor ? { minor: true } : {}) }));
    shown.push(...pick);
    kinds[k] = { total, major: major.length, minor: minor.length, shown: pick.length, more: Math.max(0, total - pick.length), ...(g.truncated?.[k] ? { truncated: g.truncated[k] } : {}) };
  }
  // 큰 차이가 있는 종류를 먼저
  shown.sort((a, b) => (a.minor ? 1 : 0) - (b.minor ? 1 : 0));
  out.diff_kinds = kinds; out.diffs = shown;
  return out;
}
/** GET 응답의 result — summary·document·notes 와 줄인 regions(전체는 ?full=1) */
export function compactResult(r) {
  if (!r || typeof r !== 'object') return null;
  const doc = r.document ? { ...r.document, codes: r.document.codes ? { ...r.document.codes, diff: (r.document.codes.diff || []).slice(0, 30), ...(r.document.codes.diff_label ? { diff_label: r.document.codes.diff_label.slice(0, 30) } : {}) /* [hwpx-cowork] 2026-12-19 L7 사람이 읽는 글 */, ...((r.document.codes.diff || []).length > 30 ? { diff_more: r.document.codes.diff.length - 30 } : {}) } : null } : null;
  return { version: r.version, fidelity: r.fidelity, engine: r.engine, summary: r.summary, document: doc, notes: (r.notes || []).slice(0, 20).map((n) => clip(n, 400)),
    ...(r.replay ? { replay: { calls: (r.replay.calls || []).length, failed: (r.replay.failed || []).length, applied: r.replay.applied || null, request: r.replay.request || null } } : {}),
    regions: (r.regions || []).map((g) => shortRegion(g)) };
}

/**
 * @param config  서버 설정(dataDir·agencyEval)
 * @param chat    server/chat.js(skillEvalTarget·skillsChanged)
 * @param instance 서버 인스턴스 표지(기록에 남긴다 — 참고)
 */
export function createAgencyEval({ config, chat, instance = null, root = ROOT, workerFile = path.join(root, 'server', 'agency-eval-worker.js') }) {
  const dir = path.join(config.dataDir, 'chat', 'skills', 'eval');
  // 쓸 수 있는 서버: 기관 서식 켬 · 평가 작업자 파일이 있음 · 자식 프로세스를 띄울 수 있음(Android 앱은 메모리·프로세스 제약으로 끔) · config.agencyEval.enabled 가 false 가 아님
  const available = agencySkillOn() && config?.agencyEval?.enabled !== false && process.platform !== 'android' && fs.existsSync(workerFile) && typeof process.execPath === 'string' && !!process.execPath;
  const queue = []; let current = null; let closed = false;
  let codeMark = null;
  const mark = () => (codeMark ??= codeMarkOf(root));
  const key = () => ({ eval: EVAL_VERSION, fidelity: FIDELITY_VERSION });
  const sameKey = (k) => !!k && k.eval === EVAL_VERSION && k.fidelity === FIDELITY_VERSION;
  const recordFile = (id, v) => path.join(dir, `${id}.v${v}.json`);
  const reviewFile = (id) => path.join(dir, `${id}.review.json`);
  const changed = () => { try { chat?.skillsChanged?.(); } catch { /* 알림 실패는 평가와 무관 */ } };

  /** 그 skill 의 기록 판 번호(새 것부터) */
  function recordVersions(id) {
    let names = []; try { names = fs.readdirSync(dir); } catch { return []; }
    const re = new RegExp(`^${id}\\.v(\\d+)\\.json$`);
    return names.map((n) => re.exec(n)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => b - a);
  }
  /** sha 가 같은 기록(평가 판이 같은 것을 먼저 — 없으면 판이 다른 것도) */
  function recordFor(id, sha) {
    let other = null;
    for (const v of recordVersions(id)) {
      const r = readJson(recordFile(id, v));
      if (!r || r.sha256 !== sha) continue;
      if (sameKey(r.key)) return r;
      other ??= r;
    }
    return other;
  }
  const latestRecord = (id) => { for (const v of recordVersions(id)) { const r = readJson(recordFile(id, v)); if (r) return r; } return null; };
  const jobOf = (id) => (current && current.id === id && !current.cancelled ? current : queue.find((j) => j.id === id) || null);
  // [hwpx-cowork] 2026-12-20 H3 그 묶음(sha)의 작업 — 앞 판이 도는 동안 새 판이 대기열에 있으면 그 대기 작업(예전: jobOf 가 도는 앞 판을 먼저 돌려주고
  // sha 가 달라 상태가 'none' — skill_save v1 평가 중 skill_update v2 직후 화면이 잠시 '평가 없음', 18 재시험)
  const jobFor = (id, sha) => (current && current.id === id && !current.cancelled && current.sha === sha ? current : queue.find((j) => j.id === id && j.sha === sha) || null);

  // 남은 작업 폴더 정리(강제 종료로 못 지운 것 — 다른 서버가 쓰는 중일 수 있어 오래된 것만) · 코드 지문은 뒤에서 미리 센다(첫 GET 이 기다리지 않게)
  if (available) {
    const m = setTimeout(() => { codeMarkSlow(root).then((v) => { codeMark ??= v; }, () => { /* 처음 쓸 때 다시 */ }); }, 5000); m.unref?.();
    const t = setTimeout(async () => {
      let names = []; try { names = (await fs.promises.readdir(os.tmpdir())).filter((n) => n.startsWith(JOB_PREFIX)); } catch { return; }
      // 주인 서버(owner 파일의 pid)가 끝난 폴더, 또는 6시간 넘은 폴더만 — 다른 서버(시험 서버 여럿 등)가 도는 평가의 폴더는 그대로 둔다.
      // Windows 는 서버가 강제로 끝나면 자식이 함께 끝나(libuv 작업 개체) 작업 폴더를 지울 사람이 없다 — 그 폴더를 여기서 지운다
      for (const n of names) {
        const p = path.join(os.tmpdir(), n);
        try {
          const owner = Number(fs.readFileSync(path.join(p, 'owner'), 'utf8')) || 0;
          const old = Date.now() - fs.statSync(p).mtimeMs > SWEEP_AGE_MS;
          if (owner !== process.pid && (old || owner <= 0 || !alive(owner))) await removeRunDirectory(p, { timeoutMs: 5000 });
        } catch (e) { if (e?.code === 'ENOENT') { try { if (Date.now() - fs.statSync(p).mtimeMs > 60000) await removeRunDirectory(p, { timeoutMs: 5000 }); } catch { /* 다음 것 */ } } }
      }
    }, 3000);
    t.unref?.();
  }

  /** 평가 대상(그 skill 을 볼 수 있는 사람 — 아니면 chat 이 404) */
  function target(user, sid) {
    if (!chat?.skillEvalTarget) throw fail('EVAL_OFF', '이 서버는 엔진 평가를 하지 않습니다', 404);
    const t = chat.skillEvalTarget(user, String(sid));
    if (t.supported && !t.sha256 && t.archive) { try { t.sha256 = sha256(fs.readFileSync(t.archive)); } catch { /* 묶음이 없다 */ } }
    return t;
  }

  function enqueue({ id, version, bytes, sha, trigger, by, force = false, name = '' }) {
    if (closed) return { status: 'none' };
    const running = current && current.id === id && !current.cancelled ? current : null;
    if (running && running.sha === sha && !force) return { status: 'running' };
    const queued = queue.find((j) => j.id === id);
    if (queued && queued.sha === sha && !force) return { status: 'queued' };
    if (!force) { const rec = recordFor(id, sha); if (rec && sameKey(rec.key)) return { status: rec.status, cached: true }; }
    if (queued) { queue.splice(queue.indexOf(queued), 1); dropJobDir(queued); }   // 같은 skill 의 더 앞선 판 대기는 새 판으로 바꾼다
    if (queue.length >= QUEUE_MAX) {
      if (trigger === 'auto') return { status: 'none', note: '평가 대기열이 가득 차 자동 평가를 받지 않았습니다' };
      throw fail('EVAL_BUSY', `평가 대기열이 가득 찼습니다(${QUEUE_MAX}개) — 잠시 뒤 다시`, 503);
    }
    const s = evalSettings(config);
    // 묶음 사본은 바로 작업 폴더에(대기열이 묶음 바이트를 메모리에 붙잡지 않게 — 큰 묶음 여럿이 쌓여도)
    const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), JOB_PREFIX));
    fs.writeFileSync(path.join(jobDir, 'owner'), String(process.pid));   // 이 폴더의 주인 서버(남은 폴더 정리가 본다)
    fs.writeFileSync(path.join(jobDir, 'skill.skill'), bytes);
    queue.push({ id, version, sha, dir: jobDir, trigger, by: by || null, name, at: nowIso(), timeoutMs: trigger === 'auto' ? s.autoTimeoutMs : s.manualTimeoutMs });
    setImmediate(pump);
    return { status: 'queued' };
  }

  const dropJobDir = (job) => { if (job?.dir) removeRunDirectory(job.dir, { timeoutMs: 5000 }).catch(() => {}); };
  async function pump() {
    if (current || closed || !queue.length) return;
    const job = queue.shift(); current = job;
    try { await runJob(job); } catch (e) { console.error('[엔진 평가] 작업 실패:', e?.message || e); }
    finally { current = null; if (!closed) setImmediate(pump); }
  }

  async function stopChild(job) {
    const child = job.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) { for (const p of job.pids || []) if (p !== child?.pid && alive(p)) await killPid(p); return; }
    try { if (child.connected) child.disconnect(); } catch { /* 이미 끊김 */ }
    const ended = await new Promise((resolve) => { const t = setTimeout(() => resolve(false), KILL_WAIT_MS); t.unref?.(); child.once('exit', () => { clearTimeout(t); resolve(true); }); });
    if (!ended) await killPid(child.pid);
    for (const p of job.pids || []) if (p !== child.pid && alive(p)) await killPid(p);
  }

  async function runJob(job) {
    const s = evalSettings(config);
    const t0 = Date.now(); job.startedAt = nowIso();
    const jobDir = job.dir; let result = null; let error = null; let code = null;
    try {
      const tmp = path.join(jobDir, 'tmp'); fs.mkdirSync(tmp, { recursive: true });
      const skillFile = path.join(jobDir, 'skill.skill');
      const outFile = path.join(jobDir, 'result.json');
      const env = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, NODE_OPTIONS: nodeOptions(process.env.NODE_OPTIONS, s.maxHeapMb) };
      const child = spawn(process.execPath, [workerFile, skillFile, '--per', 'all', '--timeout', String(job.timeoutMs), '--out', outFile, '--tree', root],
        { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
      job.child = child; job.pids = new Set([child.pid]);
      // 낮은 우선순위(뒤에서 도는 판단 자료 — 운영 서버·사용자 작업보다 뒤에). Windows 는 자식(임시 서버)이 이 우선순위를 이어받는다
      const lower = (pid) => { try { os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* 못 바꿔도 평가는 그대로 */ } };
      lower(child.pid);
      let tail = '';
      child.stderr?.setEncoding('utf8'); child.stderr?.on('data', (d) => { tail = (tail + d).slice(-2000); });
      child.on('message', (m) => { if (m && m.type === 'server' && Number.isInteger(m.pid)) { job.pids.add(m.pid); lower(m.pid); } });
      const exited = new Promise((resolve) => { child.once('exit', (c, sig) => resolve({ c, sig })); child.once('error', (e) => resolve({ c: null, sig: null, e })); });
      const hard = setTimeout(() => { job.timedOut = true; stopChild(job).catch(() => {}); }, job.timeoutMs + s.graceMs);
      hard.unref?.();
      const ex = await exited; clearTimeout(hard); code = ex.c;
      // 자식이 정리하지 못하고 끝났으면(강제 종료·오류) 알린 임시 서버를 끈다
      if (ex.c !== 0) for (const p of job.pids) if (p !== child.pid && alive(p)) await killPid(p);
      result = readJson(outFile);
      if (job.cancelled) return;
      if (job.timedOut || /^TIMEOUT\b/.test(String(result?.engine?.error || ''))) error = 'timeout';
      else if (!result) error = ex.e ? `평가 작업자를 띄우지 못했습니다: ${clip(ex.e.message, 300)}` : `평가 작업자가 결과 없이 끝났습니다(code ${ex.c}${ex.sig ? ` ${ex.sig}` : ''}) ${clip(tail, 600)}`;
      else if (!result.engine?.ok) error = clip(String(result.engine?.error || '평가하지 못했습니다').replace(/^([A-Z_]+): 오류\(\1\):\s*/, '$1: '), 1500);
    } catch (e) {
      error = clip(e?.message || e, 600);
    } finally {
      // 작업 폴더 지우기는 기록을 기다리게 하지 않는다 — 막 끈 임시 서버의 파일 손잡이가 늦게 풀려도(Windows) 15초 안에서 다시 시도, 남으면 다음 시작 때(주인 pid)
      removeRunDirectory(jobDir, { tries: 10, delayMs: 200, timeoutMs: 15000 }).catch(() => {});
    }
    if (job.cancelled) return;
    const rec = { version: EVAL_RECORD_VERSION, id: job.id, skillVersion: job.version, sha256: job.sha, key: key(), name: job.name || result?.skill?.name || '',
      status: error ? 'failed' : 'done', error, trigger: job.trigger, by: job.by, at: job.startedAt, queuedAt: job.at, finishedAt: nowIso(), ms: Date.now() - t0,
      timeoutMs: job.timeoutMs, ...(code != null && code !== 0 ? { exitCode: code } : {}),
      server: { instance, code: mark() }, result: result || null };
    try { fs.mkdirSync(dir, { recursive: true }); writeFileAtomic(recordFile(job.id, job.version), JSON.stringify(rec)); }
    catch (e) { console.error('[엔진 평가] 기록을 쓰지 못했습니다:', e?.message || e); }
    changed();
  }

  /** 사용자 평가(그 skill 의 것 하나) — stale = 평가할 때의 묶음과 지금 묶음이 다르다(영역 번호는 그 묶음의 문서 틀 기준) */
  function reviewOf(t) {
    const r = readJson(reviewFile(t.id));
    if (!r || r.version !== REVIEW_VERSION) return null;
    return { version: r.version, by: r.by, at: r.at, overall: r.overall ?? null, items: Array.isArray(r.items) ? r.items : [], skillVersion: r.skillVersion ?? null,
      stale: !!(r.sha256 && t.sha256 && r.sha256 !== t.sha256) };
  }

  /** GET 꼴(§11) */
  function statusOf(user, sid, { full = false } = {}) {
    const t = target(user, sid);
    const skill = { id: t.id, name: t.name, version: t.version, sha256: t.sha256 || null };
    const review = reviewOf(t);
    const base = { skill, canRun: !!t.canEdit && t.supported, ...(review ? { review } : {}) };
    if (!t.supported) return { status: 'none', ...base, supported: false, reason: t.reason };
    const job = t.sha256 ? jobFor(t.id, t.sha256) : null;   // [hwpx-cowork] 2026-12-20 H3 jobOf → jobFor(sha 가 맞는 작업)
    if (job) {
      const ahead = job === current ? 0 : queue.indexOf(job) + (current ? 1 : 0);
      return { status: job === current ? 'running' : 'queued', ...base, at: job === current ? job.startedAt : job.at, ...(job === current ? {} : { ahead }), trigger: job.trigger };
    }
    const rec = t.sha256 ? recordFor(t.id, t.sha256) : null;
    if (!rec) {
      const prev = latestRecord(t.id);
      // [hwpx-cowork] 2026-12-20 H3 이 skill 의 다른 판(앞 판) 작업이 도는 중·대기 중이면 그 사실을 함께(other_job) — 이 판은 아직 대기열에 없다
      const other = jobOf(t.id);
      return { status: 'none', ...base, ...(prev ? { previous: { version: prev.skillVersion, status: prev.status, at: prev.at } } : {}),
        ...(other ? { other_job: { version: other.version, status: other === current ? 'running' : 'queued' } } : {}) };
    }
    const stale = !sameKey(rec.key) || (rec.server?.code && rec.server.code !== mark());
    return { status: rec.status, ...base, at: rec.at, ms: rec.ms, stale: !!stale, trigger: rec.trigger, evaluatedVersion: rec.skillVersion,
      ...(rec.error ? { error: rec.error } : {}), ...(rec.result ? { result: full ? rec.result : compactResult(rec.result) } : {}) };
  }

  /** POST — 사람이 누른 평가(고칠 수 있는 사람만) */
  function run(user, sid, { force = false } = {}) {
    const t = target(user, sid);
    if (!t.supported) throw fail('EVAL_UNSUPPORTED', `엔진 평가를 할 수 없는 skill 입니다 — ${t.reason}`, 409);
    if (!t.canEdit) throw fail('FORBIDDEN', '이 skill 을 고칠 수 있는 사람만 평가를 돌립니다', 403);
    let bytes; try { bytes = fs.readFileSync(t.archive); } catch { throw fail('NO_ARCHIVE', `skill ${t.id} 의 묶음 파일이 없습니다`, 404); }
    const sha = sha256(bytes);
    return enqueue({ id: t.id, version: t.version, bytes, sha, trigger: 'manual', by: user.name, force: !!force, name: t.name });
  }

  /** skill_save·skill_update 가 저장한 뒤(server/agency-skill.js) — 자동 평가. 기다리지 않는다 · 막지 않는다 */
  function afterSave({ id, version, archive, macrosOnly = false, by = null, name = '' }) {
    if (!available || closed || !SID.test(String(id)) || macrosOnly || !archive?.length) return null;
    // 예시 문서가 없는 묶음(문체·매크로만)은 돌리지 않는다 — ZIP 안 이름이 바이트 그대로 보인다. [hwpx-cowork] 2026-12-21 Q2 4-B Word skill 묶음(docx/manifest.json — server/docx-eval.js)도
    const buf = Buffer.from(archive);
    if (!buf.includes(Buffer.from('agency/example.hwpx')) && !buf.includes(Buffer.from('docx/manifest.json')) && !buf.includes(Buffer.from('pptx/manifest.json'))) return null;   // [hwpx-cowork] 2026-12-21 E2 PPT skill 묶음(server/pptx-eval.js)도
    const s = evalSettings(config);
    const sha = sha256(archive);
    if (!s.auto) { const rec = recordFor(id, sha); return rec && sameKey(rec.key) ? { status: rec.status, cached: true } : null; }
    return enqueue({ id, version, bytes: Buffer.from(archive), sha, trigger: 'auto', by, name });
  }

  /** PUT 사용자 평가(선택 기능 — 고칠 수 있는 사람만, skill 의 판을 올리지 않는다) */
  function saveReview(user, sid, body) {
    const t = target(user, sid);
    if (!t.supported) throw fail('EVAL_UNSUPPORTED', `평가할 수 없는 skill 입니다 — ${t.reason}`, 409);
    if (!t.canEdit) throw fail('FORBIDDEN', '이 skill 을 고칠 수 있는 사람만 평가를 남깁니다', 403);
    const b = body && typeof body === 'object' ? body : {};
    const overall = b.overall === undefined ? null : b.overall;
    if (overall !== null && overall !== 'ok' && overall !== 'issues') throw fail('BAD_REVIEW', `overall 은 'ok'·'issues'·null 입니다(받은 값: ${clip(JSON.stringify(b.overall), 30)})`);
    const raw = b.items === undefined ? [] : b.items;
    if (!Array.isArray(raw)) throw fail('BAD_REVIEW', 'items 는 배열입니다');
    if (raw.length > REVIEW_LIMITS.items) throw fail('BAD_REVIEW', `items 는 ${REVIEW_LIMITS.items}개까지입니다(받은 ${raw.length}개)`);
    // 영역 번호는 지금 묶음의 평가 결과에 있는 영역이어야 한다(결과가 없으면 1 이상의 정수만 본다)
    const rec = t.sha256 ? recordFor(t.id, t.sha256) : null;
    const known = rec?.status === 'done' && rec.result?.regions?.length ? new Set(rec.result.regions.map((g) => g.n)) : null;
    const byRegion = new Map();
    raw.forEach((x, i) => {
      if (!x || typeof x !== 'object') throw fail('BAD_REVIEW', `items[${i}] 는 {region, verdict, note?} 입니다`);
      const region = x.region;
      if (!Number.isInteger(region) || region < 1 || region > 9999) throw fail('BAD_REVIEW', `items[${i}].region 은 영역 번호(1 이상의 정수)입니다(받은 값: ${clip(JSON.stringify(region), 30)})`);
      if (known && !known.has(region)) throw fail('BAD_REVIEW', `items[${i}].region ${region} 은 이 판의 문서 틀에 없는 영역입니다 — 있는 영역: ${[...known].join(', ')}`);
      if (x.verdict !== 'ok' && x.verdict !== 'wrong') throw fail('BAD_REVIEW', `items[${i}].verdict 는 'ok'·'wrong' 입니다(받은 값: ${clip(JSON.stringify(x.verdict), 30)})`);
      if (x.note != null && typeof x.note !== 'string') throw fail('BAD_REVIEW', `items[${i}].note 는 글입니다`);
      const note = String(x.note ?? '').replace(/\r\n/g, '\n').trim();
      if (Array.from(note).length > REVIEW_LIMITS.note) throw fail('BAD_REVIEW', `items[${i}].note 는 ${REVIEW_LIMITS.note}자까지입니다(받은 ${Array.from(note).length}자)`);
      byRegion.set(region, { region, verdict: x.verdict, ...(note ? { note } : {}) });   // 같은 영역은 뒤의 것
    });
    const items = [...byRegion.values()].sort((a, b) => a.region - b.region);
    const value = { version: REVIEW_VERSION, by: user.name, at: nowIso(), overall, items, skillVersion: t.version, sha256: t.sha256 || null };
    fs.mkdirSync(dir, { recursive: true });
    writeFileAtomic(reviewFile(t.id), JSON.stringify(value));
    changed();
    return { review: reviewOf(t) };
  }

  /** skill 을 지울 때(server/chat.js deleteSkill) — 기록·사용자 평가를 지우고 대기·실행 중인 평가를 멈춘다 */
  function forget(id) {
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].id === id) dropJobDir(queue.splice(i, 1)[0]);
    if (current && current.id === id) { current.cancelled = true; stopChild(current).catch(() => {}); }
    let names = []; try { names = fs.readdirSync(dir); } catch { names = []; }
    for (const n of names) if (n.startsWith(`${id}.`) && (/^\.v\d+\.json$/.test(n.slice(id.length)) || n.slice(id.length) === '.review.json')) { try { removeFile(path.join(dir, n)); } catch { /* 다음 것 */ } }
  }

  /** MCP read(view='skill_eval') 의 글 */
  function viewText(user, sid, { maxChars = 12000 } = {}) {
    const st = statusOf(user, sid);
    const k = st.skill;
    const head = `엔진 평가 — 「${k.name}」(${k.id}, 판 ${k.version})`;
    const lines = [];
    const what = '엔진 평가 = 문서 틀의 예시 답변(ops)을 그대로 반영해 되살린 문서를 예시와 0수준 영역마다 견준 판단 자료(쪽 수·분량은 기준이 아니다).';
    if (st.supported === false) lines.push(`${head}: 평가 대상이 아니다 — ${st.reason}`);
    else if (st.status === 'queued') lines.push(`${head}: 대기 중(앞에 ${st.ahead ?? 0}개) — 끝나면 다시 읽는다.`);
    else if (st.status === 'running') lines.push(`${head}: 도는 중(${st.at} 시작) — 끝나면 다시 읽는다.`);
    else if (st.status === 'none') lines.push(`${head}: 이 판의 평가 결과가 아직 없다${st.previous ? `(앞 판 ${st.previous.version} 의 결과는 ${st.previous.status})` : ''}. 평가는 skill_save·skill_update 뒤 서버가 뒤에서 돌리고, 사람이 화면의 [엔진 평가]로도 돌린다.`, what);
    else if (st.status === 'failed' && /^NO_(FRAME|EXAMPLE)\b/.test(String(st.error))) lines.push(`${head}: 평가할 문서 틀이 없는 묶음이다(예시 문서·0수준 영역이 없다 — 문체·매크로만 담은 skill 이거나 영역을 정하지 않고 저장함). 영역을 정해 다시 배우면(skill_update 의 frame.regions·styles) 평가한다.`);
    else if (st.status === 'failed') lines.push(`${head}: 평가가 끝나지 못했다 — ${st.error === 'timeout' ? `시간 한도(${st.trigger === 'auto' ? '자동 평가' : '평가'})를 넘었다. 사람이 화면의 [다시 평가]로 더 긴 한도로 돌릴 수 있다` : clip(st.error, 400)}.`);
    else {
      const r = st.result || {};
      const sum = r.summary || {};
      const major = (r.regions || []).filter((g) => g.verdict === 'diff' && !g.minor_only);
      lines.push(`${head} · ${st.at} · ${Math.round((st.ms || 0) / 100) / 10}초${st.stale ? ' · 그 뒤 서버 코드가 바뀌어 낡았을 수 있다' : ''}`, what);
      lines.push(`영역 ${sum.regions ?? 0}개: 같음 ${sum.regions_same ?? 0} · 작은 차이만 ${sum.regions_same_but_minor ?? 0} · 큰 차이 ${major.length}${sum.regions_skipped ? ` · 건너뜀 ${sum.regions_skipped}` : ''}`);
      const mc = sum.major_counts || {};
      const kinds = EVAL_KINDS.filter((x) => mc[x]).map((x) => `${x} ${mc[x]}`);
      if (kinds.length) lines.push(`큰 차이(종류별 수): ${kinds.join(' · ')}`);
      if (r.replay?.failed) lines.push(`되살리기에서 거절된 예시 답변 op ${r.replay.failed}개`);
      for (const g of major) {
        const total = Object.values(g.diff_kinds || {}).reduce((n, x) => n + (x.major || 0), 0);
        lines.push(`[영역 ${g.n} 「${clip(g.name, 30)}」 ${g.from}..${g.to}] 큰 차이 ${total}`);
        for (const d of (g.diffs || []).filter((x) => !x.minor).slice(0, 4)) lines.push(` - ${d.kind} ${d.where?.example ?? '-'} → ${d.where?.rebuilt ?? '-'}: 예시 「${clip(d.example, 40)}」 / 되살림 「${clip(d.rebuilt, 40)}」${d.note ? ` (${clip(d.note, 40)})` : ''}`);
      }
      for (const n of (r.notes || []).slice(0, 3)) lines.push(`참고: ${clip(n, 200)}`);
    }
    const rv = st.review;
    if (rv) {
      const items = rv.items.map((x) => `영역 ${x.region} ${x.verdict}${x.note ? ` 「${clip(x.note, 80)}」` : ''}`);
      // 사람 이름은 싣지 않는다(모델에게 가는 글 — 남긴 때·영역·판정·메모만)
      lines.push(`사용자 평가(${rv.at}${rv.stale ? ' — 앞 묶음에 남긴 평가' : ''}): 전체 ${rv.overall ?? '-'}${items.length ? ` · ${items.join(' · ')}` : ''}`);
    }
    let text = lines.join('\n');
    if (Array.from(text).length > maxChars) text = `${Array.from(text).slice(0, maxChars - 30).join('')}\n…(글이 길어 뒷부분을 줄였다)`;
    return text;
  }

  /** 서버가 끝날 때(server/index.js prepareShutdown) — 대기를 비우고 도는 평가를 끈다 */
  async function close() {
    closed = true; for (const j of queue.splice(0)) dropJobDir(j);
    if (current) { current.cancelled = true; await stopChild(current).catch(() => {}); }
  }
  // 정상 종료 밖의 끝(process.exit) — 남은 자식을 pid 로 바로 끈다(강제 종료는 IPC 통로가 끊겨 자식이 스스로 정리한다)
  const onExit = () => { const j = current; if (!j?.pids) return; for (const p of j.pids) if (alive(p)) killPid(p, { sync: true }); };
  if (available) process.once('exit', onExit);

  return { available, settings: () => evalSettings(config), statusOf, run, afterSave, saveReview, forget, viewText, close,
    // 시험·관리용: 지금 도는 작업(자식 pid 들)
    _current: () => (current ? { id: current.id, pids: [...(current.pids || [])] } : null), _queue: () => queue.map((j) => j.id) };
}
