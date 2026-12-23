// [hwpx-cowork] 2026-12-21 office 문서(DOCX·PPTX·XLSX·PDF·MD·HTML) 탭의 실시간 알림 — HWPX 문서와 같은 허브 WebSocket(/ws?token=&doc=<office id>).
// 서버(server/office.js _broadcast·_savedNote)는 문서 글·제안 내용 없이 { type:'office', doc, what, action, version? } 만 보낸다 — 받으면 탭이 지금처럼 REST 로 다시 읽는다.
// 이 파일은 아무것도 import 하지 않는다(브라우저·Node 시험에서 같은 코드 — integrations/genoffice/tests/office-realtime.test.mjs).
// 서버가 /api/office/config 의 realtime 을 알릴 때만 genoffice-view.js 가 쓴다(옛 서버면 지금 그대로 2초 폴링).

/** 붙어 있지 않을 때의 폴링 간격(예전과 같다) */
export const OFFICE_FAST_POLL_MS = 2000;
/** 붙어 있을 때의 안전망 폴링 — 알림을 놓쳐도 이 안에 맞춰진다 */
export const OFFICE_SAFETY_POLL_MS = 20000;
/** 같은 문서 알림이 몰리면 이 안에서 한 번만 다시 읽는다 */
export const OFFICE_NOTE_DEBOUNCE_MS = 200;

/** /ws 주소(토큰은 HWPX store.js 와 같은 쿼리 꼴) */
export function officeWsUrl(loc, token, id) {
  const proto = loc.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${loc.host}/ws?${new URLSearchParams({ token: token || '', doc: String(id) })}`;
}

/**
 * @param {object} o
 * @param {() => string} o.url                    붙을 때마다 부른다(토큰이 바뀌었을 수 있다)
 * @param {Function} o.WebSocketImpl              브라우저 WebSocket(시험은 가짜)
 * @param {(msg:object) => void} o.onNote         office 알림(묶어서 마지막 것 하나)
 * @param {(msg:object) => void} [o.onChat]       대화 알림(그대로 — 대화 탭이 스스로 묶는다)
 * @param {(msg:object) => void} [o.onAgent]      실행기 접속 알림
 * @param {(live:boolean, info:object) => void} [o.onLive]  붙음·끊김
 * @param {number} [o.debounceMs]
 * @param {number} [o.retryMs]                    처음 다시 붙기 간격(두 배씩, retryMaxMs 까지)
 * @param {number} [o.retryMaxMs]
 */
export function createOfficeRealtime({ url, WebSocketImpl, onNote, onChat = () => {}, onAgent = () => {}, onLive = () => {}, debounceMs = OFFICE_NOTE_DEBOUNCE_MS, retryMs = 1500, retryMaxMs = 30000 }) {
  let ws = null; let stopped = true; let live = false; let dropped = false;
  let wait = retryMs; let retryTimer = null; let noteTimer = null; let lastNote = null;
  const safe = (fn, ...a) => { try { fn(...a); } catch (e) { try { console.error(e); } catch { /* 없음 */ } } };

  function retry() {
    if (stopped) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, wait);
    wait = Math.min(retryMaxMs, wait * 2);
  }
  function note(msg) {
    lastNote = msg;
    if (noteTimer) return;
    noteTimer = setTimeout(() => { noteTimer = null; const m = lastNote; lastNote = null; if (!stopped && m) safe(onNote, m); }, debounceMs);
  }
  function connect() {
    if (stopped) return;
    let sock;
    try { sock = new WebSocketImpl(url()); } catch { dropped = true; retry(); return; }
    ws = sock;
    sock.onopen = () => {
      if (stopped || ws !== sock) return;
      wait = retryMs; live = true;
      const reconnected = dropped; dropped = false;
      safe(onLive, true, { reconnected });
    };
    sock.onmessage = (ev) => {
      if (stopped || ws !== sock) return;
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'office') note(msg);
      else if (msg.type === 'chat') safe(onChat, msg);
      else if (msg.type === 'agent') safe(onAgent, msg);
      // hello·presence·pong·server 등은 쓰지 않는다
    };
    sock.onerror = () => { /* close 가 뒤따른다 */ };
    sock.onclose = (ev) => {
      if (ws !== sock) return;
      ws = null;
      const was = live; live = false; dropped = true;
      if (stopped) return;
      safe(onLive, false, { code: ev?.code ?? null, was });
      // 4001 = 로그인 세션 만료(server/hub.js) — 다시 붙지 않는다(느린 폴링이 아니라 빠른 폴링으로 돌아가고, 폴링의 401 이 로그인 만료를 알린다)
      if (ev?.code === 4001) return;
      retry();
    };
  }
  return {
    get live() { return live; },
    start() { if (!stopped) return; stopped = false; wait = retryMs; connect(); },
    stop() {
      stopped = true; live = false;
      clearTimeout(retryTimer); retryTimer = null; clearTimeout(noteTimer); noteTimer = null; lastNote = null;
      const s = ws; ws = null;
      if (s) { s.onopen = null; s.onmessage = null; s.onerror = null; s.onclose = null; try { s.close(); } catch { /* 없음 */ } }
    },
    /** 시험용: 지금 소켓 */
    get socket() { return ws; },
  };
}
