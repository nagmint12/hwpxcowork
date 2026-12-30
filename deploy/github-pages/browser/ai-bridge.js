// 웹 편집기 탭 ↔ PC 연결 프로그램(deploy/web-connector/host.mjs). 연결 프로그램이 넘긴 AI 실행기의 요청을 이 사이트의 서비스 워커(브라우저 안 서버)에
// 물어 답을 돌려준다. 서비스 워커는 쉬면 꺼지므로 통로는 탭이 쥔다. 탭이 여럿이면 하나만 쥐고(Web Locks), 그 탭이 닫히면 다른 탭이 이어받는다.
const RUNNERS = ['claude-code', 'codex', 'antigravity'];
const LINK = 'hwpx.webAi.link', WANTED = 'hwpx.webAi.runners', CHUNK = 384 * 1024;
// 실행기가 쓰는 길만 연다(문서 지우기·제안 반영 같은 사람의 일은 열지 않는다)
const ROUTES = [
  ['*', /^\/mcp$/], ['GET', /^\/api\/(?:config|me|me\/ai-run|me\/ai-sessions\/runner|agent\/(?:events|status)|work-files\/[^/]+)$/], ['PUT', /^\/api\/me\/(?:ai-run\/catalog|ai-sessions\/runner)$/],
  ['POST', /^\/api\/(?:me\/ai-sessions\/runner\/(?:claim|done)|agent\/requests\/claim)$/],
  ['GET', /^\/api\/docs\/[^/]+\/(?:requests\/\d+(?:\/(?:claim|brief))?|attachments(?:\/[^/]+(?:\/[^/]+)?)?)$/], ['POST', /^\/api\/docs\/[^/]+\/requests\/\d+\/(?:start|finish|files|question-usage|usage)$/],
  // PPT(office.js — PPT 없이 지은 사이트에서는 404 로 답한다)
  ['*', /^\/mcp\/pptx$/], ['POST', /^\/api\/office-agent\/(?:claim|[^/]+\/requests\/\d+\/(?:fail|renew|usage))$/], ['GET', /^\/api\/office-agent\/[^/]+\/requests\/\d+$/],
  ['GET', /^\/api\/office\/[^/]+\/attachments\/[^/]+$/], ['POST', /^\/api\/office\/[^/]+\/requests\/\d+\/files$/],
];
export const allowed = (method, path) => ROUTES.some(([m, re]) => (m === '*' || m === method) && re.test(path));
/** 연결 프로그램이 연 주소의 # 조각: #connect=<포트>.<토큰> */
export function readLink(hash) {
  const m = /^#connect=(\d{2,5})\.([0-9a-f]{64})$/.exec(hash || '');
  return m && Number(m[1]) <= 65535 ? { port: Number(m[1]), token: m[2] } : null;
}
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 저장소가 막힘 — 이 탭에서만 */ } },
};
const toBase64 = bytes => { let text = ''; for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(text); };
const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
/** 이 기기의 프로그램에 연결하는 허용(크롬 loopback-network, 앞 판은 local-network-access) — 모르는 브라우저면 null */
async function permission() {
  for (const name of ['loopback-network', 'local-network-access']) try { return (await navigator.permissions.query({ name })).state; } catch { /* 이 이름을 모르는 브라우저 */ }
  return null;
}

export function createBridge({ base, link = null, fetcher = (url, options) => fetch(url, options), Socket = WebSocket, channelName = 'hwpx-web-ai' }) {
  const blank = () => Object.fromEntries(RUNNERS.map(id => [id, { state: 'off', line: null }]));
  let socket = null, info = null, error = null, runners = blank(), retry = null, tries = 0, owner = false, shared = null, wantedLock = false;
  const calls = new Map(), listeners = new Set();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(channelName) : null;
  const credentials = () => store.get(LINK, null) || link, wanted = () => store.get(WANTED, []).filter(id => RUNNERS.includes(id));
  if (link) store.set(LINK, link);
  const own = () => ({ connected: !!info, linked: !!credentials(), error, connectorVersion: info?.version || null, clis: info?.clis || null, runners: RUNNERS.map(id => ({ id, wanted: wanted().includes(id), ...runners[id] })) });
  const status = () => (owner || !shared ? own() : { ...shared, runners: shared.runners.map(r => ({ ...r, wanted: wanted().includes(r.id) })) });
  function tell() { if (owner) channel?.postMessage({ status: own() }); for (const fn of listeners) fn(status()); }

  function lost(ws, code) {
    if (socket !== ws) return;
    socket = null; info = null; runners = blank();
    for (const call of calls.values()) call.abort.abort(); calls.clear();
    error = code; tell();
    clearTimeout(retry);
    if (!['MOVED', 'DENIED', 'PROMPT'].includes(code)) retry = setTimeout(connect, Math.min(30000, 1500 * 2 ** Math.min(tries++, 5)));
  }
  async function connect() {
    clearTimeout(retry);
    const at = credentials(); if (!owner || socket || !at) return;
    const allow = await permission(); if (!owner || socket) return;
    if (allow === 'denied') { error = 'DENIED'; tell(); return; }
    if (allow === 'prompt') { error = 'ASKING'; tell(); }
    let ws; try { ws = new Socket(`ws://127.0.0.1:${at.port}/browser`, ['hwpx-ai', at.token]); } catch { error = 'BLOCKED'; tell(); return; }
    socket = ws; let opened = false;
    ws.onopen = () => { opened = true; };
    ws.onclose = async event => { const now = await permission(); lost(ws, event.code === 4001 ? 'MOVED' : now === 'denied' ? 'DENIED' : opened ? 'CLOSED' : now === 'prompt' ? 'PROMPT' : 'NO_HOST'); };
    ws.onmessage = event => { let message; try { message = JSON.parse(event.data); } catch { return; } receive(ws, message); };
  }
  const send = (ws, value) => { if (socket === ws && ws.readyState === 1) ws.send(JSON.stringify(value)); };
  function receive(ws, message) {
    if (socket !== ws) return;
    if (message.t === 'beat') { void fetcher(new URL('api/pages/ping', base)).catch(() => {}); return; }
    if (message.t === 'ready') { info = { version: String(message.version), clis: message.clis || null }; error = null; tries = 0; for (const id of wanted()) { runners[id] = { state: 'starting', line: null }; send(ws, { t: 'start', ai: id }); } tell(); }
    else if (message.t === 'clis') { if (info) { info.clis = message.clis || null; tell(); } }
    else if (message.t === 'runner') { if (Object.hasOwn(runners, message.ai)) { runners[message.ai] = { state: message.state, line: message.line || null }; tell(); } }
    else if (message.t === 'req') { const call = { ...message, parts: [], abort: new AbortController() }; calls.set(message.id, call); if (!message.body) void answer(ws, message.id, call); }
    else if (message.t === 'data') { const call = calls.get(message.id); if (call) { if (message.b64) call.parts.push(fromBase64(message.b64)); if (message.end) void answer(ws, message.id, call); } }
    else if (message.t === 'abort') { calls.get(message.id)?.abort.abort(); calls.delete(message.id); }
  }
  async function answer(ws, id, call) {
    const post = value => { if (calls.get(id) === call) send(ws, value); };
    try {
      const at = new URL(call.path, 'http://local.invalid');
      if (at.origin !== 'http://local.invalid' || !allowed(call.method, at.pathname)) {
        post({ t: 'head', id, status: 404, headers: { 'content-type': 'application/json' } }); post({ t: 'chunk', id, b64: btoa('{"error":"NOT_FOUND"}') }); post({ t: 'end', id }); return;
      }
      const response = await fetcher(new URL(at.pathname.slice(1) + at.search, base), { method: call.method, headers: call.headers, body: call.parts.length ? new Blob(call.parts) : undefined, signal: call.abort.signal, cache: 'no-store', credentials: 'omit' });
      post({ t: 'head', id, status: response.status, headers: Object.fromEntries(response.headers) });
      if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
          const { value, done } = await reader.read(); if (done) break;
          for (let i = 0; i < value.length; i += CHUNK) post({ t: 'chunk', id, b64: toBase64(value.subarray(i, i + CHUNK)) });
        }
      }
      post({ t: 'end', id });
    } catch (e) { post({ t: 'fail', id, message: String(e?.message || e) }); }
    finally { if (calls.get(id) === call) calls.delete(id); }
  }

  /** 통로를 쥔다 — 이미 쥔 탭이 있으면 그 탭이 닫힐 때까지 기다린다 */
  function hold() {
    if (wantedLock) return; wantedLock = true;
    const run = () => { owner = true; shared = null; tell(); void connect(); return new Promise(() => {}); };
    if (navigator.locks) navigator.locks.request('hwpx-web-ai', run).catch(() => {}); else void run();
  }
  if (channel) channel.onmessage = ({ data }) => {
    if (data?.status && !owner) { shared = data.status; for (const fn of listeners) fn(status()); }
    if (data?.ask && owner) tell();
    if (data?.action && owner) void act(data.action);
  };
  window.addEventListener('storage', event => { if (event.key === LINK && event.newValue) { hold(); if (owner) relink(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && owner && !socket && credentials() && !['DENIED', 'PROMPT', 'MOVED'].includes(error)) { tries = 0; void connect(); } });
  function relink() { const old = socket; socket = null; info = null; runners = blank(); error = null; tries = 0; try { old?.close(); } catch { /* 이미 닫힘 */ } tell(); void connect(); }
  async function act({ action, ai }) {
    if (action === 'connect') { if (!socket) { tries = 0; await connect(); } else if (info) send(socket, { t: 'scan' }); return; }
    if (!RUNNERS.includes(ai)) return;
    const list = wanted();
    if (action === 'start') { store.set(WANTED, [...new Set([...list, ai])]); if (info) { runners[ai] = { state: 'starting', line: null }; send(socket, { t: 'start', ai }); } else { tries = 0; await connect(); } }
    if (action === 'stop') { store.set(WANTED, list.filter(id => id !== ai)); if (info) send(socket, { t: 'stop', ai }); }
    tell();
  }
  if (credentials()) hold();
  return {
    status, onChange(fn) { listeners.add(fn); channel?.postMessage({ ask: true }); return () => listeners.delete(fn); },
    action(value) { hold(); if (owner || !shared) return act(value); channel.postMessage({ action: value }); },
  };
}
