// [hwpx-cowork] 2026-12-19 기관 서식 엔진 평가 — skill 묶음(.skill) 하나를 AI 없이 재는 길.
// 문서 틀의 예시 답변(read(view='frame') 의 ops)을 그대로 내고 모두 반영해 되살린 문서를 예시(agency/example.hwpx)와 영역마다 견준다(engine/agency/fidelity.js).
// 임시 서버를 띄워 잰다(임시 data·config·빈 포트 — 운영 data/·config.json 은 읽지도 쓰지도 않는다, 실제 AI 를 부르지 않는다).
// 결과 꼴 = artifacts/conduct-20261219/COMMON.md §8 EvalResult(맨 위 열쇠 그대로 + 더한 칸: summary.regions_skipped·diff_counts,
//   regions[].rebuilt_range·counts·truncated, document.paragraphs, replay{calls,applied,left,failed,ms}).
// 평가는 판단 자료다 — 저장을 막거나 점수로 거르지 않는다(12-14).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import http from 'node:http';
import { Readable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync } from '../engine/toc.js';
import { compareToExample, FIDELITY_VERSION } from '../engine/agency/fidelity.js';
import { LayoutChecker } from './layout-check.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const EVAL_VERSION = 1;
export const EVAL_TIMEOUT_MS = 10 * 60 * 1000;
const EXAMPLE = 'agency/example.hwpx';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const loadDoc = (bytes) => new HwpxDoc(containerFromBytesSync(bytes));
// 띄운 임시 서버 — 시간이 넘으면 끈다(남은 서버가 프로세스를 붙잡지 않게)
const liveServers = new Set();

/** skill 묶음 → { name, example(바이트) | null } */
export async function skillArchiveParts(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files);
  const exName = names.find((n) => n.endsWith(EXAMPLE));
  const mdName = names.find((n) => /(^|\/)SKILL\.md$/.test(n));
  const md = mdName ? await zip.file(mdName).async('string') : '';
  const name = /^name:\s*(.+)$/mu.exec(md)?.[1]?.trim() || '';
  return { name, example: exName ? Buffer.from(await zip.file(exName).async('nodebuffer')) : null };
}

/**
 * [hwpx-cowork] 2026-12-19 L6 — 띄운 임시 서버를 pid 로 바로 끈다(동기 — 부모 서버가 끝나 작업자가 곧 끝날 때·시간 넘김).
 * Windows 는 그 pid 와 그 자식(taskkill /T), 그 밖은 SIGKILL. 이름으로 끄지 않는다. 임시 폴더는 남을 수 있다(서버가 작업 폴더째 지운다)
 */
export function killEvalServers() {
  for (const h of [...liveServers]) {
    liveServers.delete(h);
    if (!Number.isInteger(h.pid) || h.pid <= 0) continue;
    if (process.platform === 'win32') { try { spawnSync('taskkill.exe', ['/PID', String(h.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch { /* 이미 끝남 */ } }
    else { try { process.kill(h.pid, 'SIGKILL'); } catch { /* 이미 끝남 */ } }
  }
}

/**
 * node:http 로 하는 fetch — Node 내장 fetch(undici)는 응답 머리를 5분(headersTimeout)만 기다린다. 큰 묶음의 [모두 반영]·편집 호출은 5분을 넘을 수 있어
 * (18번: 모두 반영 5분 넘음) 임시 서버와의 REST·MCP 는 이것으로 — 시간 한도는 평가 전체의 timeoutMs 하나
 */
export function httpFetch(url, init = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(String(url));
    const headers = {}; new Headers(init.headers || {}).forEach((v, k) => { headers[k] = v; });
    const method = init.method || 'GET';
    const req = http.request(u, { method, headers }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) { if (Array.isArray(v)) v.forEach((x) => h.append(k, x)); else if (v != null) h.set(k, String(v)); }
      const empty = [101, 204, 205, 304].includes(res.statusCode) || method === 'HEAD';
      if (empty) res.resume();
      resolve(new Response(empty ? null : Readable.toWeb(res), { status: res.statusCode, statusText: res.statusMessage, headers: h }));
    });
    req.on('error', reject);
    if (init.signal) {
      if (init.signal.aborted) { req.destroy(); reject(init.signal.reason || new Error('aborted')); return; }
      init.signal.addEventListener('abort', () => req.destroy(init.signal.reason instanceof Error ? init.signal.reason : new Error('aborted')), { once: true });
    }
    const b = init.body;
    if (b == null) req.end();
    else if (typeof b === 'string' || b instanceof Uint8Array) req.end(b);
    else if (b instanceof ArrayBuffer) req.end(Buffer.from(b));
    else req.end(String(b));
  });
}

// ───────── 임시 서버(tests/helpers/server.mjs 와 같은 꼴 — 서버 묶음에는 tests/ 가 없어 따로 둔다) ─────────
async function startTempServer({ tree, log, startTimeoutMs = 60000, config = {}, onServer = null }) {
  const root = tree ? path.resolve(tree) : path.resolve(here, '..');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-eval-'));
  const dataDir = path.join(tmpDir, 'data'); fs.mkdirSync(dataDir, { recursive: true });
  const configPath = path.join(tmpDir, 'config.json');
  const token = crypto.randomBytes(16).toString('hex');
  const cfg = {
    host: '127.0.0.1', port: 0, dataDir: './data', allowAgentApply: true,
    users: [{ name: '관리자', role: 'admin', token: crypto.randomBytes(16).toString('hex') }, { name: '평가', role: 'editor', token }],
    // 키 파일은 없는 경로: 어떤 경우에도 실제 API 를 부르지 않는다
    ai: { enabled: false, mock: false, keyFile: path.join(tmpDir, 'no-such-key.txt'), maxProposals: 10 },
    studio: { mode: 'local' }, agents: { leaseMinutes: 60, othersCanTake: false }, changeRequests: { requireApprovals: 1 },
    experiments: { agencySkill: true },
    agencyEval: { enabled: false },   // [hwpx-cowork] 2026-12-19 L6 — 되살리는 임시 서버는 엔진 평가를 다시 띄우지 않는다(server/agency-eval-service.js)
    ...config,
  };
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 1));
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^HWPX_COWORK_/i.test(k)) env[k] = v;
  Object.assign(env, { HWPX_COWORK_CONFIG: configPath, HWPX_COWORK_DATA_DIR: dataDir, HWPX_COWORK_HOST: '127.0.0.1', HWPX_COWORK_PORT: '0', HWPX_COWORK_AI: 'off' });
  const logFd = log ? fs.openSync(log, 'a') : null;
  let tail = '';
  const onOut = (s) => { tail = (tail + s).slice(-4000); if (logFd != null) { try { fs.writeSync(logFd, s); } catch { /* 기록 실패는 무시 */ } } };
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const lines = [];
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  child.stderr.setEncoding('utf8'); child.stderr.on('data', onOut);
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`서버가 ${startTimeoutMs}ms 안에 뜨지 않았습니다 ${tail.slice(-500)}`)), startTimeoutMs);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`서버가 시작하다 끝났습니다(code ${code}) ${tail.slice(-800)}`)); });
    rl.on('line', (l) => {
      lines.push(l); onOut(l + '\n');
      if (lines.length === 2) {
        clearTimeout(timer);
        const port = /^LISTENING (\d+)$/.exec(lines[0])?.[1];
        if (!port) reject(new Error(`stdout 첫 줄이 LISTENING 이 아닙니다: ${lines[0]}`)); else resolve(Number(port));
      }
    });
  });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => { const t = setTimeout(resolve, 5000); child.once('exit', () => { clearTimeout(t); resolve(); }); try { child.kill(); } catch { clearTimeout(t); resolve(); } });
    }
    rl.close();
    if (logFd != null) { try { fs.closeSync(logFd); } catch { /* 무시 */ } }
    // [hwpx-cowork] 2026-12-19 L6 — 다시 시도 없이 한 번(잠긴 파일에 멈추지 않게 — server/codex-ai.js removeRunDirectory 관례). 서버가 띄운 평가는 작업 폴더째 서버가 지운다
    try { await fs.promises.rm(tmpDir, { recursive: true, force: true }); } catch { /* 남아도 평가 실패로 치지 않는다 */ }
  };
  const handle = { stop: null, pid: child.pid };
  const stopOnce = async () => { liveServers.delete(handle); await stop(); };
  handle.stop = stopOnce; liveServers.add(handle);
  // [hwpx-cowork] 2026-12-19 L6 — 띄운 임시 서버 pid 를 알린다(서버가 띄운 평가: 시간이 넘으면 서버가 이 pid 도 끈다 — server/agency-eval-service.js)
  try { onServer?.(child.pid); } catch { /* 알림 실패는 평가와 무관 */ }
  let port;
  try { port = await ready; } catch (e) { await stopOnce(); throw e; }
  const base = `http://127.0.0.1:${port}`;
  // 이 서버가 답하는지(/api/config)
  for (let i = 0; i < 100; i++) { try { const r = await fetch(`${base}/api/config`); if (r.ok) break; } catch { /* 다시 */ } await sleep(100); }
  const api = async (p, { method = 'GET', body, headers = {} } = {}) => {
    const h = { Authorization: `Bearer ${token}`, ...headers };
    let b;
    if (body !== undefined) { if (body instanceof Uint8Array) { b = body; h['Content-Type'] ??= 'application/octet-stream'; } else { b = JSON.stringify(body); h['Content-Type'] = 'application/json'; } }
    const r = await httpFetch(new URL(p, base), { method, headers: h, body: b });
    const ct = r.headers.get('content-type') || '';
    const data = /json/i.test(ct) ? await r.json() : /^text\//i.test(ct) ? await r.text() : Buffer.from(await r.arrayBuffer());
    if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${typeof data === 'string' ? data.slice(0, 300) : Buffer.isBuffer(data) ? '' : JSON.stringify(data).slice(0, 300)}`);
    return data;
  };
  return { base, token, api, stop: stopOnce, child, tail: () => tail };
}

async function connectMcp(base, token, session) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const url = new URL(`${base}/mcp`); url.searchParams.set('agent', '엔진 평가');
  const client = new Client({ name: 'hwpx-agency-eval', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: httpFetch, requestInit: { headers: { Authorization: `Bearer ${token}`, 'X-Hwpx-Agent-Session': session } } }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 30 * 60 * 1000 });
    const text = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text)[0] || '';
    let value; try { value = JSON.parse(text); } catch { value = text; }
    if (r.isError) throw Object.assign(new Error(text.slice(0, 1200)), { code: /오류\(([A-Z_]+)\)/.exec(text)?.[1] || 'TOOL_FAILED' });
    return value;
  };
  return { call, close: () => client.close().catch(() => {}) };
}

/**
 * 되살리기: 임시 서버에 skill 을 들이고, 빈 새 문서에 지정, 문서 틀의 예시 답변 ops 를 영역마다 그대로 edit → 모두 반영 → 결과 바이트.
 * @returns { frame(영역 차례: n·name·from·to), rebuilt(바이트), replay{…} }
 */
export async function replaySkillArchive(bytes, { tree = null, log = null, detail = false, per = 'region', deadline = Infinity, onServer = null } = {}) {
  const srv = await startTempServer({ tree, log, onServer });
  const conns = [];
  const replay = { calls: [], failed: [], notes: [] };
  const left = () => { if (Date.now() > deadline) throw Object.assign(new Error('평가 시간이 넘었습니다'), { code: 'TIMEOUT' }); };
  try {
    const k = await srv.api('/api/chat/skills/import', { method: 'POST', body: bytes, headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('eval.skill') } });
    const doc = await srv.api('/api/library/docs', { method: 'POST', body: { title: '엔진 평가 — 예시 답변 되살리기', space: 'private' } });
    await srv.api(`/api/docs/${doc.id}/agency-skill`, { method: 'PUT', body: { sid: k.id } });
    const rq = await srv.api(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: `「${k.name || '기관 서식'}」 서식으로 예시와 같은 구성의 문서를 써 줘`, target: { scope: 'document' }, route: 'queue' } });
    const rid = rq.request?.rid ?? rq.rid;
    const m = await connectMcp(srv.base, srv.token, `agencyEval${crypto.randomBytes(4).toString('hex')}`); conns.push(m);
    const brief = await m.call('task', { doc_id: doc.id, request_id: rid });
    left();
    const outline = await m.call('read', { doc_id: doc.id, view: 'frame' });
    const setupOps = outline.setup?.ops || [];
    const regions = [];
    for (const r of outline.regions || []) {
      let cursor = null; const ops = [];
      do {
        const got = await m.call('read', { doc_id: doc.id, view: 'frame', id: String(r.n), ...(detail ? { detail: true } : {}), ...(cursor ? { cursor } : {}) });
        ops.push(...(got.ops || [])); cursor = got.more?.cursor || null;
      } while (cursor);
      regions.push({ n: r.n, name: r.name, from: r.from, to: r.to, ops });
    }
    left();
    const calls = [{ name: '준비', ops: setupOps }];
    if (per === 'all') calls.push({ name: '모든 영역', ops: regions.flatMap((r) => r.ops) });
    else for (const r of regions) calls.push({ name: `${r.n}. ${r.name}`, ops: r.ops });
    calls.at(-1).done = '예시 답변(문서 틀의 ops)을 그대로 냈습니다.';
    for (const c of calls) {
      left();
      const t0 = Date.now();
      let out; let error = null;
      try { out = await m.call('edit', { doc_id: doc.id, request_id: rid, ...(brief?.attempt ? { expected_attempt: brief.attempt } : {}), ops: c.ops, ...(c.done ? { done: c.done } : {}) }); } catch (e) { error = String(e.message || e).slice(0, 600); }
      const failed = Array.isArray(out?.failed) ? out.failed : [];
      // 영수증의 알림(서버 기본 빈 줄·새 쪽·들이기 등 — 차이의 까닭을 가르는 데 쓴다)은 앞 12개만 짧게
      const rnotes = Array.isArray(out?.notes) ? out.notes.slice(0, 12).map((n) => String(typeof n === 'string' ? n : JSON.stringify(n)).slice(0, 240)) : [];
      replay.calls.push({ name: c.name, ops: c.ops.length, ms: Date.now() - t0, made: out?.made ?? null, failed: failed.length, ...(rnotes.length ? { notes: rnotes } : {}), ...(error ? { error } : {}) });
      for (const f of failed) replay.failed.push({ call: c.name, ...(typeof f === 'object' ? f : { error: String(f) }) });
    }
    // 끝내기가 서식 점검으로 한 번 미뤄졌으면 다시
    let st = await srv.api(`/api/docs/${doc.id}/requests/${rid}`);
    if (st.status !== 'done') {
      try { await m.call('edit', { doc_id: doc.id, request_id: rid, ...(brief?.attempt ? { expected_attempt: brief.attempt } : {}), done: '예시 답변을 그대로 냈습니다(알림 확인).' }); } catch (e) { replay.notes.push(`끝내기 다시: ${String(e.message || e).slice(0, 200)}`); }
      st = await srv.api(`/api/docs/${doc.id}/requests/${rid}`);
    }
    replay.request = st.status;
    left();
    const t0 = Date.now();
    const pend = await srv.api(`/api/docs/${doc.id}/proposals?status=pending`);
    try { await srv.api(`/api/docs/${doc.id}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } }); } catch (e) { replay.notes.push(`모두 반영: ${String(e.message || e).slice(0, 300)}`); }
    let rest = await srv.api(`/api/docs/${doc.id}/proposals?status=pending`);
    // 모두 반영이 남긴 제안은 하나씩(차례대로)
    for (const p of [...rest].sort((a, b) => a.pid - b.pid)) { try { await srv.api(`/api/docs/${doc.id}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); } catch (e) { replay.notes.push(`제안 ${p.pid} 반영 실패: ${String(e.message || e).slice(0, 200)}`); } }
    rest = await srv.api(`/api/docs/${doc.id}/proposals?status=pending`);
    const all = await srv.api(`/api/docs/${doc.id}/proposals`);
    replay.applied = { pending_before: pend.length, left: rest.length, lost: all.filter((p) => p.status === 'lost' || p.lost).length, ms: Date.now() - t0 };
    const rebuilt = await srv.api(`/api/docs/${doc.id}/file?kind=working`);
    return { frame: { regions: regions.map(({ ops, ...r }) => ({ ...r, ops: ops.length })) }, rebuilt, replay, skill: { id: k.id, name: k.name } };
  } finally {
    for (const c of conns) await c.close();
    await srv.stop();
  }
}

/**
 * 쪽(참고 — 기준이 아니다, 12-14): 예시·되살린 문서를 조판 작업자(server/layout-worker.js paraPages)로 한 번씩 조판해 쪽 수와 영역 시작 쪽(1부터)을 채운다.
 * 못 재면 null 과 까닭(notes). 작업자 스레드는 이 호출 안에서 띄우고 끈다
 */
export async function addPages(result, exampleBytes, rebuiltBytes, { timeoutMs = 120000 } = {}) {
  const lc = new LayoutChecker({ maxBytes: 64 * 1024 * 1024, maxOldGenerationSizeMb: 1024 });
  try {
    const one = async (bytes) => { const r = await lc.paraPages(new Uint8Array(bytes), { waitMs: timeoutMs, timeoutMs }); return r?.ok && r.data?.first ? r.data : { error: r?.reason || r?.error || '조판하지 못했다' }; };
    const pe = await one(exampleBytes); const pr = await one(rebuiltBytes);
    const pageOf = (data, ref) => { const m = /^s(\d+)\/p(\d+)/.exec(String(ref || '')); const v = m ? data?.first?.[Number(m[1])]?.[Number(m[2])] : null; return Number.isInteger(v) ? v + 1 : null; };
    result.document.pages = { example: pe.error ? null : pe.pages, rebuilt: pr.error ? null : pr.pages, note: '참고 — 쪽 수·분량은 평가 기준이 아니다' };
    for (const g of result.regions) g.page_start = { example: pe.error ? null : pageOf(pe, g.from), rebuilt: pr.error || !g.rebuilt_range ? null : pageOf(pr, g.rebuilt_range.from) };
    if (pe.error || pr.error) result.notes.push(`쪽을 재지 못했습니다(참고 칸): 예시 ${pe.error || '됨'} · 되살린 문서 ${pr.error || '됨'}`);
  } catch (e) {
    result.notes.push(`쪽을 재지 못했습니다(참고 칸): ${String(e.message || e).slice(0, 200)}`);
  } finally { await lc.stop(); }
}

/**
 * skill 묶음 하나를 엔진이 평가한다 → EvalResult(COMMON.md §8).
 * 실패해도 던지지 않고 { engine:{ ok:false, error } } 를 돌려준다.
 * @param bytes      .skill 바이트
 * @param opts.timeoutMs  전체 시간 한도(기본 10분)
 * @param opts.tree       다른 후보 나무의 서버 코드로 되살린다(견주는 엔진 모듈은 이 파일 쪽 — 재는 자는 그대로, 재는 대상만 바뀐다)
 * @param opts.log        임시 서버 출력 기록 파일
 * @param opts.keepRebuilt 되살린 문서 바이트를 결과 밖으로 돌려준다(result.$rebuilt — JSON 에 싣지 않음)
 * @param opts.pages      쪽(참고 칸 document.pages·regions[].page_start)도 잰다 — 기본 켬, 남은 시간 안에서만
 */
export async function evaluateSkillArchive(bytes, { timeoutMs = EVAL_TIMEOUT_MS, tree = null, log = null, detail = false, per = 'region', keepRebuilt = false, pages = true, onServer = null } = {}) {
  const t0 = Date.now();
  const result = {
    version: EVAL_VERSION, fidelity: FIDELITY_VERSION,
    skill: { name: '', sha256: sha256(bytes) },
    engine: { at: new Date(t0).toISOString(), ms: 0, ok: false, error: null },
    summary: null, regions: [], document: null, notes: [],
  };
  let timer;
  try {
    const parts = await skillArchiveParts(bytes);
    result.skill.name = parts.name;
    if (!parts.example) throw Object.assign(new Error('묶음에 예시 문서(agency/example.hwpx)가 없습니다 — 문체·매크로만 담은 skill 은 엔진 평가를 하지 않는다'), { code: 'NO_EXAMPLE' });
    const work = (async () => {
      const got = await replaySkillArchive(bytes, { tree, log, detail, per, deadline: t0 + timeoutMs, onServer });
      const ex = loadDoc(parts.example); const rb = loadDoc(got.rebuilt);
      const cmp = compareToExample(ex, rb, got.frame);
      return { got, cmp };
    })();
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`평가가 ${Math.round(timeoutMs / 1000)}초 안에 끝나지 않았습니다`), { code: 'TIMEOUT' })), timeoutMs); });
    work.catch(() => {});
    const { got, cmp } = await Promise.race([work, timeout]);
    Object.assign(result, { summary: cmp.summary, regions: cmp.regions, document: cmp.document });
    result.notes.push(...cmp.notes);
    if (got.replay.failed.length) result.notes.push(`예시 답변 op ${got.replay.failed.length}개가 거절됐습니다: ${got.replay.failed.slice(0, 3).map((f) => `${f.call} ${String(f.error || f.message || f.code || '').slice(0, 120)}`).join(' / ')}`);
    result.replay = got.replay;
    if (pages) { const leftMs = t0 + timeoutMs - Date.now(); if (leftMs > 15000) await addPages(result, parts.example, got.rebuilt, { timeoutMs: Math.min(120000, leftMs - 5000) }); else result.notes.push('쪽을 재지 않았습니다(참고 칸) — 남은 시간이 모자람'); }
    if (keepRebuilt) Object.defineProperty(result, '$rebuilt', { value: got.rebuilt, enumerable: false });
    result.engine.ok = true;
  } catch (e) {
    result.engine.error = `${e.code ? `${e.code}: ` : ''}${String(e.message || e).slice(0, 1500)}`;
    if (e.code === 'TIMEOUT') for (const h of [...liveServers]) await h.stop().catch(() => {});
  } finally {
    clearTimeout(timer);
    result.engine.ms = Date.now() - t0;
  }
  return result;
}

/**
 * 견주기만 다시(서버 없이) — 앞서 되살린 문서(--keep-rebuilt 로 남긴 .rebuilt.hwpx)와 그때의 결과(영역 차례·replay)로.
 * 비교 규칙(engine/agency/fidelity.js)을 고친 뒤 같은 되살리기를 다시 재는 데 쓴다(서버 되살리기는 그대로).
 */
export async function recompareSaved(bytes, rebuiltBytes, previous, { pages = true } = {}) {
  const t0 = Date.now();
  const parts = await skillArchiveParts(bytes);
  const frame = { regions: (previous?.regions || []).map(({ n, name, from, to }) => ({ n, name, from, to })) };
  const cmp = compareToExample(loadDoc(parts.example), loadDoc(rebuiltBytes), frame);
  const out = { ...previous, fidelity: FIDELITY_VERSION, skill: { name: parts.name, sha256: sha256(bytes) }, summary: cmp.summary, regions: cmp.regions, document: cmp.document,
    notes: [...cmp.notes, ...(previous?.notes || []).filter((n) => /^예시 답변 op/.test(n))], recompared: { at: new Date(t0).toISOString(), ms: 0 } };
  if (pages) await addPages(out, parts.example, rebuiltBytes);
  else if (previous?.document?.pages) {   // 쪽을 다시 재지 않으면 앞 결과의 쪽(참고 칸)을 그대로 — 영역이 같은 차례일 때만
    out.document.pages = previous.document.pages;
    const ps = new Map((previous.regions || []).map((g) => [`${g.n}|${g.from}`, g.page_start]));
    for (const g of out.regions) if (ps.get(`${g.n}|${g.from}`)) g.page_start = ps.get(`${g.n}|${g.from}`);
  }
  out.recompared.ms = Date.now() - t0;
  return out;
}
