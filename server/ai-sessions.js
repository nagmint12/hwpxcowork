// AI 세션 설정·목록·정리(2026-12-23 사용자 지시) — 세션과 작업 폴더는 실행기 PC 에 있고(server/runner-sessions.js), 서버는 설정을 맡아 두고 목록과 명령을 중계한다.
//   저장: <dataDir>/ai-sessions.json { version: 1, serverId, users: { 이름: { prefs, hosts: { PC 이름: { at, root, defaultRoot, rootError, sessions } }, queue: [기억 지우기 예약] } } }
//         earlier: 새 사용자 기본값(NEW_USER_PREFS, 2026-12-23)이 생기기 전부터 있던 이름 — 저장한 설정이 없으면 예전 기본값(개인 도구 끔)을 그대로 쓴다
//   웹   GET·PUT /api/me/ai-sessions · POST /api/me/ai-sessions/commands { host, key, action: 'open'|'forget'|'delete' } · GET …/commands/:id
//   실행기 GET …/runner(설정) · PUT …/runner(목록) · POST …/runner/claim { host }(명령 하나 받기) · POST …/runner/done { id, ok, error }
//   명령은 SSE 'ai_session' 으로 그 사람의 실행기를 깨운다. 열기·삭제는 그 PC 의 실행기가 붙어 있을 때만, 대화 삭제에 따른 기억 지우기(forgetThread)는 다음에 켤 때까지 맡아 둔다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ServiceError } from './service.js';
import { writeFileAtomic } from './store.js';
import { quote } from '../engine/errors.js';
import { cleanPrefs, DEFAULT_PREFS, NEW_USER_PREFS, SESSION_MODES, FILE_SCOPES, FOLDERS_MAX } from './ai-session-prefs.js';

const KEY_RE = /^[A-Za-z0-9_-]{1,80}$/;
const ACTIONS = ['open', 'forget', 'delete'];
const WAIT_MS = 60000;                  // 열기·삭제 명령이 실행기를 기다리는 시간
const KEEP_MS = 10 * 60000;             // 끝난 명령의 결과를 묻는 웹을 위해
const QUEUE_MS = 30 * 24 * 3600000; const QUEUE_MAX = 200;
const HOSTS_MAX = 10; const SESSIONS_MAX = 200;   // 사람마다 — 목록 보고가 상태 파일을 끝없이 키우지 않게(오래 안 온 PC 부터 뺀다)
const bad = (message, code = 'BAD_AI_SESSION', status = 400) => new ServiceError(code, message, status);
const text = (v, max) => [...String(v ?? '')].filter((c) => c.codePointAt(0) > 31).slice(0, max).join('');
const num = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);

export function createAiSessions({ config, agents = () => null }) {
  const file = path.join(config.dataDir, 'ai-sessions.json');
  let state = null; const commands = new Map();   // id → { id, user, host, key, action, state: wait|run|done|failed, error, at }
  const online = new Map();                       // 사용자 \0 PC → Map(실행기 세션 → 종류)
  function data() {
    if (state) return state;
    try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw bad('AI 세션 설정 파일을 읽지 못했습니다(관리자에게 알리세요)', 'AI_SESSION_STORAGE', 500); }
    if (!state || state.version !== 1 || typeof state.users !== 'object') state = { version: 1, users: {}, earlier: [] };   // 새 설치 — 다시 켜도 모두 새 사용자
    state.serverId ||= crypto.randomBytes(12).toString('hex');
    return state;
  }
  const save = () => { fs.mkdirSync(config.dataDir, { recursive: true }); writeFileAtomic(file, JSON.stringify(data(), null, 1)); };
  const mine = (user) => (data().users[user.name] ||= {});
  const prefsOf = (user) => { const saved = data().users[user.name]?.prefs; return cleanPrefs(saved, saved || data().earlier?.includes(user.name) ? DEFAULT_PREFS : NEW_USER_PREFS); };
  // 이 기능을 이미 쓰던 서버를 처음 올릴 때 한 번: 지금 있는 사람을 적어 둔다. 설정 파일이 없는 새 설치는 모두 새 사용자다
  if (fs.existsSync(file)) {
    try { if (!data().earlier) { state.earlier = [...new Set([...(config.users || []).map((u) => u.name), ...Object.keys(state.users)])]; save(); } }
    catch (e) { console.error('[AI 세션] 설정 파일을 준비하지 못했습니다:', e.message); }
  }
  const connected = (user) => new Set((agents()?.sessions?.(user.name) || []).filter((s) => s.runKind).map((s) => s.session));
  function hostOnline(user, host) { const live = connected(user); return [...(online.get(`${user.name}\u0000${host}`)?.keys() || [])].some((s) => live.has(s)); }
  /** 그 사람의 붙어 있는 실행기를 깨운다(host 를 주면 그 PC 의 것만) */
  function wake(user, host = null) {
    const reg = agents(); if (!reg) return; const only = host ? online.get(`${user.name}\u0000${host}`) : null;
    for (const session of connected(user)) if (!host || only?.has(session)) reg.sendSession(user.name, session, 'ai_session', {});
  }
  function sweep() { const now = Date.now(); for (const [id, c] of commands) { if (['wait', 'run'].includes(c.state) && now - c.at > WAIT_MS) { c.state = 'failed'; c.error = '실행기가 답하지 않습니다 — 그 PC 의 실행기를 확인해 주세요'; } if (now - c.at > KEEP_MS) commands.delete(id); } }

  function view(user) {
    const u = data().users[user.name] || {};
    return { prefs: prefsOf(user), modes: [...SESSION_MODES], scopes: [...FILE_SCOPES], foldersMax: FOLDERS_MAX,
      hosts: Object.entries(u.hosts || {}).map(([host, h]) => ({ host, ...h, online: hostOnline(user, host) })).sort((a, b) => String(b.at).localeCompare(String(a.at))) };
  }
  function savePrefs(user, body) {
    let next; try { next = cleanPrefs(body, prefsOf(user), { strict: true }); } catch (e) {
      if (e.code !== 'BAD_AI_SESSION') throw e;
      throw bad(e.field === 'root' || e.field === 'folders' ? `폴더는 절대 경로로 적습니다(예: D:\\AI작업${e.field === 'folders' ? ` · ${FOLDERS_MAX}개까지` : ''}) — 받은 값 ${quote(e.value, 80)}` : `${e.message}(받은 값 ${quote(e.value, 40)})`);
    }
    mine(user).prefs = next; save(); wake(user); return view(user);
  }

  // ── 실행기
  const runnerView = (user) => ({ serverId: data().serverId, user: user.name, prefs: prefsOf(user) });
  function report(user, body = {}, session = null, kind = null) {
    const host = text(body.host, 80).trim(); if (!host) throw bad('host(PC 이름)가 필요합니다');
    const sessions = (Array.isArray(body.sessions) ? body.sessions : []).slice(0, SESSIONS_MAX).filter((s) => KEY_RE.test(String(s?.key || ''))).map((s) => ({ key: s.key, mode: s.mode === 'all' ? 'all' : 'file', docId: KEY_RE.test(String(s.docId || '')) ? s.docId : null,
      title: text(s.title, 200), path: text(s.path, 400), files: num(s.files), bytes: num(s.bytes), updatedAt: text(s.updatedAt, 40) || null, kinds: (Array.isArray(s.kinds) ? s.kinds : []).map((k) => text(k, 20)).slice(0, 6), busy: s.busy === true }));
    const hosts = (mine(user).hosts ||= {}); const before = hosts[host];
    hosts[host] = { at: new Date().toISOString(), root: text(body.root, 400), defaultRoot: text(body.defaultRoot, 400), rootError: body.rootError ? text(body.rootError, 200) : null, sessions };
    if (session) { const k = `${user.name}\u0000${host}`; const live = connected(user); const m = online.get(k) || new Map(); for (const s of m.keys()) if (!live.has(s)) m.delete(s); m.set(session, kind); online.set(k, m); }
    for (const [h] of Object.entries(hosts).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(HOSTS_MAX)) delete hosts[h];
    if (JSON.stringify({ ...before, at: 0 }) !== JSON.stringify({ ...hosts[host], at: 0 })) save();   // 바뀐 것이 없으면 쓰지 않는다
    return { ok: true };
  }
  function claim(user, body = {}) {
    sweep(); const host = text(body.host, 80).trim();
    for (const c of commands.values()) if (c.user === user.name && c.host === host && c.state === 'wait') { c.state = 'run'; return { id: c.id, action: c.action, key: c.key, root: c.root }; }
    const u = data().users[user.name]; const q = u?.queue || [];
    if (!q.length) return { none: true };
    // 대화 삭제에 따른 기억 지우기 — 여러 PC 에 세션이 있을 수 있어 PC 마다 한 번씩
    // 끝났다는 답(done)이 와야 그 PC 는 끝난 것 — 작업 중이라 못 지웠으면 다음에 다시 준다(이번에 이미 해 본 것은 skip 으로 거른다)
    const skip = new Set((Array.isArray(body.skip) ? body.skip : []).map(String));
    const item = q.find((x) => !x.hosts.includes(host) && !skip.has(`q-${x.id}`)); if (!item) return { none: true };
    return { id: `q-${item.id}`, action: 'forget', docId: item.docId, thread: item.thread };
  }
  function done(user, body = {}) {
    const item = (data().users[user.name]?.queue || []).find((x) => `q-${x.id}` === body.id); const host = text(body.host, 80).trim();
    if (item && host && !item.hosts.includes(host)) { item.tries = { ...item.tries, [host]: (item.tries?.[host] || 0) + (body.busy === true ? 0 : 1) }; if (body.ok === true || item.tries[host] >= 5) item.hosts.push(host); save(); }
    const c = commands.get(String(body.id || '')); if (c && c.user === user.name) { c.state = body.ok === true ? 'done' : 'failed'; c.error = body.ok === true ? null : text(body.error, 200) || '처리하지 못했습니다'; c.at = Date.now(); }
    return { ok: true };
  }

  // ── 웹의 명령
  function command(user, body = {}) {
    sweep(); const host = String(body.host || ''); const key = String(body.key || ''); const action = String(body.action || '');
    if (!ACTIONS.includes(action)) throw bad(`action 은 ${ACTIONS.join('·')} 중 하나입니다(받은 값 ${quote(action, 20)})`);
    if (!data().users[user.name]?.hosts?.[host]?.sessions.some((s) => s.key === key)) throw bad('그 세션을 찾지 못했습니다 — 목록을 새로 고쳐 주세요', 'NO_SESSION', 404);
    const root = data().users[user.name].hosts[host].root;
    if (body.root != null && String(body.root) !== root) throw bad('작업 폴더 위치가 바뀌었습니다 — 목록을 새로 고친 뒤 다시 해 주세요', 'ROOT_CHANGED', 409);
    if (!hostOnline(user, host)) throw bad(`「${host}」의 실행기가 꺼져 있습니다 — 그 PC 에서 실행기를 켠 뒤 다시 해 주세요`, 'RUNNER_OFFLINE', 409);
    const c = { id: crypto.randomBytes(9).toString('base64url'), user: user.name, host, key, root, action, state: 'wait', error: null, at: Date.now() };
    commands.set(c.id, c); wake(user, host); return { id: c.id, state: c.state };
  }
  function commandState(user, id) { sweep(); const c = commands.get(String(id)); if (!c || c.user !== user.name) throw bad('명령을 찾지 못했습니다', 'NOT_FOUND', 404); return { id: c.id, state: c.state === 'run' ? 'wait' : c.state, error: c.error }; }

  /** 따로 대화([새 대화])를 지웠다 → 그 대화의 CLI 기억도(server/chat.js deleteThread) */
  function forgetThread(user, docId, thread) {
    const u = data().users[user.name]; if (!u?.hosts || !KEY_RE.test(String(docId)) || !KEY_RE.test(String(thread))) return;
    const now = Date.now(); u.queue = [...(u.queue || []).filter((x) => now - x.at < QUEUE_MS), { id: crypto.randomBytes(6).toString('hex'), docId, thread, hosts: [], at: now }].slice(-QUEUE_MAX);
    save(); wake(user);
  }
  return { view, savePrefs, runnerView, report, claim, done, command, commandState, forgetThread };
}

export function installAiSessionRoutes({ app, auth, wrap, sessions }) {
  const out = (res, value) => res.set('Cache-Control', 'no-store').json(value); const B = '/api/me/ai-sessions';
  const session = (req) => { const s = String(req.headers['x-hwpx-agent-session'] || ''); return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : null; };
  app.get(B, auth, wrap(async (req, res) => out(res, sessions.view(req.user))));
  app.put(B, auth, wrap(async (req, res) => out(res, sessions.savePrefs(req.user, req.body || {}))));
  app.post(`${B}/commands`, auth, wrap(async (req, res) => out(res.status(202), sessions.command(req.user, req.body || {}))));
  app.get(`${B}/commands/:id`, auth, wrap(async (req, res) => out(res, sessions.commandState(req.user, req.params.id))));
  app.get(`${B}/runner`, auth, wrap(async (req, res) => out(res, sessions.runnerView(req.user))));
  app.put(`${B}/runner`, auth, wrap(async (req, res) => out(res, sessions.report(req.user, req.body || {}, session(req), String(req.body?.kind || '').slice(0, 20)))));
  app.post(`${B}/runner/claim`, auth, wrap(async (req, res) => out(res, sessions.claim(req.user, req.body || {}))));
  app.post(`${B}/runner/done`, auth, wrap(async (req, res) => out(res, sessions.done(req.user, req.body || {}))));
}
