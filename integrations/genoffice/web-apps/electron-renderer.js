// [hwpx-cowork] GenOffice Slides·PDF·Sheets·Markdown·HTML 화면의 preload 가 쓰는 'electron'(contextBridge·ipcRenderer·webUtils)을 브라우저에서 대신한다(2026-11-30).
// build.mjs 가 GenOffice 의 preload(apps/<앱>/src/preload/index.ts)를 고치지 않고 묶으면서 'electron' 을 이 파일로 바꿔 끼운다.
//  - ipcRenderer.invoke/send → POST /api/office/<문서>/app/ipc (서버가 GenOffice 메인 처리기로 — 허용 목록만)
//  - ipcRenderer.on → GET …/app/events 오래 기다리기로 받은 메인 알림
//  - 전용 주소(genoffice-slide-media: 등)는 /api/office-app/media?sid=… 로 바꿔 부른다(<img> 는 토큰 머리글을 못 실음)
//  - 토큰은 주소에 싣지 않는다: 같은 곳의 부모 창 손잡이 → localStorage 'hwpx.token'
const q = new URLSearchParams(location.search);
const DOC = q.get('doc') || '';
const APP = q.get('app') || '';
const BASE = `/api/office/${encodeURIComponent(DOC)}/app`;
if (typeof globalThis.process === 'undefined') {
  globalThis.process = { platform: /Mac/i.test(navigator.platform) ? 'darwin' : 'win32', env: {}, versions: {}, type: 'renderer' };
}

function token() {
  let t = null;
  try { t = window.parent && window.parent !== window && typeof window.parent.__hwpxOfficeToken === 'function' ? window.parent.__hwpxOfficeToken() : null; } catch { t = null; }
  if (!t) { try { t = localStorage.getItem('hwpx.token'); } catch { t = null; } }
  return t;
}
const headers = (extra = {}) => { const t = token(); return t ? { ...extra, Authorization: `Bearer ${t}` } : extra; };

// ── 값 꼴(서버 server/office-host.js encodeWire·decodeWire 와 같음) ──
const B = '\u0000b'; const AB = '\u0000ab'; const MAP = '\u0000map'; const SET = '\u0000set'; const DATE = '\u0000date';
const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => { const bin = atob(s); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; };
function encode(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof ArrayBuffer) return { [AB]: b64(new Uint8Array(v)) };
  if (ArrayBuffer.isView(v)) return { [B]: b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)), t: v.constructor.name };
  if (v instanceof Map) return { [MAP]: [...v.entries()].map(([k, x]) => [encode(k), encode(x)]) };
  if (v instanceof Set) return { [SET]: [...v].map(encode) };
  if (v instanceof Date) return { [DATE]: v.toISOString() };
  if (typeof File !== 'undefined' && v instanceof File) return { name: v.name, size: v.size, type: v.type };
  if (Array.isArray(v)) return v.map(encode);
  if (typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) if (x !== undefined && typeof x !== 'function') o[k] = encode(x); return o; }
  return v;
}
function decode(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(decode);
  if (B in v) return unb64(v[B]);
  if (AB in v) return unb64(v[AB]).buffer;
  if (MAP in v) return new Map(v[MAP].map(([k, x]) => [decode(k), decode(x)]));
  if (SET in v) return new Set(v[SET].map(decode));
  if (DATE in v) return new Date(v[DATE]);
  const o = {}; for (const [k, x] of Object.entries(v)) o[k] = decode(x);
  return o;
}

// ── 세션 ──
const state = { sid: null, version: null, canEdit: false, dead: false, saving: 0, error: null, conflict: false };
const listeners = new Map();
const dispatch = (ch, args) => { for (const fn of [...(listeners.get(ch) || [])]) { try { fn({ sender: ipcRenderer, ports: [] }, ...args); } catch (e) { console.error(e); } } };
const ready = fetch(`${BASE}/session`, { method: 'POST', headers: headers() }).then(async (r) => {
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `편집기 세션을 열지 못했습니다(HTTP ${r.status})`);
  // mediaKey: 그림·미리보기 주소용 읽기 전용 열쇠(세션 ID 와 따로 — HTML 미리보기 안 문서 스크립트가 주소를 읽어도 세션은 못 쓴다)
  Object.assign(state, { sid: j.sid, mediaKey: j.mediaKey || j.sid, version: j.version, canEdit: !!j.canEdit });
  pump();
  return j;
});
ready.catch((e) => { state.error = e.message; showNotice(e.message); });

async function pump() {
  let since = 0;
  while (!state.dead) {
    try {
      const r = await fetch(`${BASE}/events?sid=${state.sid}&since=${since}`, { headers: headers(), cache: 'no-store' });
      if (r.status === 404) { state.dead = true; showNotice('편집기 세션이 끝났습니다 — 탭을 다시 여세요'); return; }
      if (!r.ok) { await new Promise((ok) => setTimeout(ok, 1500)); continue; }
      const j = decode(await r.json());
      for (const e of j.events || []) {
        since = Math.max(since, e.seq);
        if (e.ch === 'hwpx:saved') { state.version = e.args?.[0]?.version ?? state.version; state.conflict = false; hideConflict(); settleSave({ ok: true, version: state.version }); continue; }
        if (e.ch === 'hwpx:conflict') { state.conflict = true; showConflict(e.args?.[0] || {}); settleSave({ ok: false, error: e.args?.[0]?.message || 'CONFLICT' }); continue; }
        // 편집기 안 내보내기가 서버 세션 폴더에 쓴 파일 → 내려받기 · 열기 대화상자 → 브라우저 파일 고르기(server/office-host.js)
        if (e.ch === 'hwpx:download') { const d = e.args?.[0] || {}; downloadUrl(`${BASE}/download?sid=${state.sid}&token=${encodeURIComponent(d.token || '')}`, d.name).catch((x) => showNotice(`내려받지 못했습니다: ${x.message}`)); continue; }
        if (e.ch === 'hwpx:pick') { answerPick(e.args?.[0] || {}); continue; }
        dispatch(e.ch, e.args || []);
      }
    } catch { await new Promise((ok) => setTimeout(ok, 1500)); }
  }
}

async function call(ch, args, send = false) {
  // 데스크톱 GenOffice 의 대화상자·인쇄·새 탭 열기를 쓰는 채널은 브라우저 길로 먼저 받는다(아래 INTERCEPT)
  const own = !send && INTERCEPT[APP]?.[ch];
  if (own) return own(...(args || []));
  return callRemote(ch, args, send);
}
async function callRemote(ch, args, send = false) {
  const s = await ready;
  const r = await fetch(`${BASE}/ipc`, { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ sid: s.sid, ch, args: encode(args), ...(send ? { send: true } : {}) }) });
  const bin = r.headers.get('x-hwpx-binary');
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(`Error invoking remote method '${ch}': ${e.message || `HTTP ${r.status}`}`); }
  if (bin) { const ab = await r.arrayBuffer(); return bin === 'ab' ? ab : new Uint8Array(ab); }
  return decode((await r.json()).result);
}

export const ipcRenderer = {
  invoke: (ch, ...args) => call(ch, args),
  send: (ch, ...args) => { call(ch, args, true).catch(() => {}); },
  sendSync: () => undefined,
  sendToHost: () => {},
  postMessage: () => {},
  on(ch, fn) { if (!listeners.has(ch)) listeners.set(ch, new Set()); listeners.get(ch).add(fn); return ipcRenderer; },
  once(ch, fn) { const w = (...a) => { ipcRenderer.removeListener(ch, w); fn(...a); }; return ipcRenderer.on(ch, w); },
  removeListener(ch, fn) { listeners.get(ch)?.delete(fn); return ipcRenderer; },
  off(ch, fn) { return ipcRenderer.removeListener(ch, fn); },
  removeAllListeners(ch) { if (ch) listeners.delete(ch); else listeners.clear(); return ipcRenderer; },
};
export const contextBridge = { exposeInMainWorld(key, api) { window[key] = api; }, exposeInIsolatedWorld() {} };
export const webUtils = { getPathForFile: () => '' };
export const webFrame = { setZoomFactor() {}, getZoomFactor: () => 1, setZoomLevel() {}, getZoomLevel: () => 0, setVisualZoomLevelLimits() { return Promise.resolve(); }, insertCSS() { return ''; }, removeInsertedCSS() {} };
export default { ipcRenderer, contextBridge, webUtils, webFrame };

// ── 전용 주소 → 서버 주소 ──
// Markdown 그림(md-asset:)·HTML 그림(html-asset:)·HTML 미리보기(html-preview: — 출처 없는 틀 안에서 도는 문서)도 같은 길
const SCHEME = /^(genoffice-[a-z-]+|md-asset|html-asset|html-preview):/i;
const mediaUrl = (u) => (state.mediaKey && typeof u === 'string' && SCHEME.test(u) ? `/api/office-app/media?k=${state.mediaKey}&u=${encodeURIComponent(u)}` : u);
for (const C of [window.HTMLImageElement, window.HTMLVideoElement, window.HTMLAudioElement, window.HTMLSourceElement, window.HTMLIFrameElement]) {
  const d = C && Object.getOwnPropertyDescriptor(C.prototype, 'src');
  if (d?.set) Object.defineProperty(C.prototype, 'src', { ...d, set(v) { d.set.call(this, mediaUrl(v)); } });
}
const setAttr = Element.prototype.setAttribute;
Element.prototype.setAttribute = function (name, value) { return setAttr.call(this, name, (name === 'src' || name === 'href' || name === 'xlink:href') ? mediaUrl(value) : value); };
const realFetch = window.fetch.bind(window);
window.fetch = (input, init) => (typeof input === 'string' && SCHEME.test(input) ? realFetch(mediaUrl(input), init) : realFetch(input, init));
const xhrOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (m, u, ...rest) { return xhrOpen.call(this, m, mediaUrl(String(u)), ...rest); };

// ── 단축키: Electron 에서는 앱 메뉴(accelerator)가 받아 화면에 '메뉴 명령'으로 보낸다(slides-main.ts buildSlidesMenu) — 웹 탭에는 그 메뉴가 없어 여기서 같은 명령으로.
// 잘라내기·복사·붙여넣기는 브라우저 기본 동작에 맡긴다(요소 클립보드는 여럿이 쓰는 서버라 막음 — channels.mjs)
const MENU_KEYS = {
  slides: { ch: 'slides:menu', keys: { s: 'save', z: 'undo', y: 'redo', 'shift+z': 'redo', '=': 'zoom-in', '+': 'zoom-in', '-': 'zoom-out', '0': 'zoom-reset' } },
  sheets: { ch: 'menu:action', keys: { s: 'save', z: 'undo', y: 'redo', 'shift+z': 'redo' } },   // sheets-main.ts 앱 메뉴(sendMenuAction)
  // Markdown·HTML: GenOffice 셸 메뉴의 [저장](requestMarkdownSave → 화면에 save-request 알림). 되돌리기는 편집기(TipTap·CodeMirror)가 스스로 받는다
  markdown: { ch: 'markdown:save-request', keys: { s: 'save' } },
  html: { ch: 'html:save-request', keys: { s: 'save' } },
};
/** 저장을 화면에 시키는 알림(Sheets·Markdown·HTML — 고친 내용을 화면이 들고 있는 앱) */
const SAVE_EVENT = { sheets: ['menu:action', 'save'], markdown: ['markdown:save-request', 'save'], html: ['html:save-request', 'save'] };
addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const key = (e.shiftKey ? 'shift+' : '') + String(e.key || '').toLowerCase();
  if (APP === 'pdf' && key === 's') {   // PDF: 화면이 스스로 저장한다(닫기 전 저장 요청과 같은 길)
    e.preventDefault(); dispatch('pdf:close-save-request', [{ flushAll: false }]); return;
  }
  const menu = MENU_KEYS[APP];
  const cmd = menu?.keys[key];
  if (!cmd) return;
  // 글 입력 칸 안의 되돌리기는 그 칸에 맡긴다(브라우저 기본)
  const t = e.target;
  if ((cmd === 'undo' || cmd === 'redo') && t && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName))) return;
  // Electron 에서는 메뉴가 먼저 가져가 화면은 이 키를 받지 않는다 — 같게(두 번 처리 막기)
  e.preventDefault(); e.stopImmediatePropagation();
  dispatch(menu.ch, [cmd]);
}, true);

// ── 탭(호스트)이 쓰는 손잡이 ──
window.__hwpxBridge = {
  app: APP, state,
  ready,
  async isDirty() { const s = await ready; const r = await fetch(`${BASE}/dirty?sid=${s.sid}`, { headers: headers() }); return r.ok ? !!(await r.json()).dirty : false; },
  async save() {
    const s = await ready;
    if (SAVE_EVENT[APP]) return saveViaMenu();
    state.saving++;
    try { const r = await fetch(`${BASE}/save`, { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ sid: s.sid }) }); const j = await r.json(); if (j.version != null) state.version = j.version; return r.ok ? j : { ok: false, error: j.message }; }
    finally { state.saving--; }
  },
};
// Sheets·Markdown·HTML: 고친 내용이 화면에 있으므로 화면의 저장 메뉴(Ctrl+S 와 같은 길)로 저장하고 서버 알림(hwpx:saved / hwpx:conflict)을 기다린다
const saveWaits = [];
function settleSave(r) { for (const f of saveWaits.splice(0)) f(r); }
async function saveViaMenu() {
  if (!(await window.__hwpxBridge.isDirty())) return { ok: true, version: state.version, unchanged: true };
  state.saving++;
  try {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => { const i = saveWaits.indexOf(done); if (i >= 0) saveWaits.splice(i, 1); resolve({ ok: false, error: '저장이 30초 안에 끝나지 않았습니다' }); }, 30000);
      function done(r) { clearTimeout(timer); resolve(r); }
      saveWaits.push(done);
      dispatch(SAVE_EVENT[APP][0], [SAVE_EVENT[APP][1]]);
    });
  } finally { state.saving--; }
}
addEventListener('pagehide', () => { if (state.sid) { try { navigator.sendBeacon(`/api/office-app/close?sid=${state.sid}`); } catch { /* 무시 */ } } });

/**
 * 판 충돌: 이 화면을 연 뒤 다른 곳(반영·되돌리기·다른 사람 저장)에서 판이 올라 저장을 막았다(서버가 덮어쓰지 않음).
 * 내 고침은 서버의 세션 사본에 남아 있다 — [내 고침 파일로 받기] 또는 [새 판 다시 열기](내 고침 버림).
 */
function showConflict({ version, message } = {}) {
  const show = () => {
    let el = document.getElementById('hwpx-app-conflict');
    if (!el) {
      el = document.createElement('div'); el.id = 'hwpx-app-conflict'; el.setAttribute('role', 'alert');
      el.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;max-width:min(680px,94vw);background:#fff4e5;color:#7a3e00;border:1px solid #f0c27b;border-radius:8px;padding:10px 14px;font:14px/1.5 sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.15);display:flex;gap:10px;align-items:center;flex-wrap:wrap';
      const msg = document.createElement('span'); msg.className = 'hwpx-conflict-msg'; msg.style.flex = '1 1 240px';
      const btn = (label, id, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.dataset.hwpx = id; b.style.cssText = 'border:1px solid #d9a35c;background:#fff;color:#7a3e00;border-radius:6px;padding:4px 10px;font:inherit;cursor:pointer'; b.addEventListener('click', fn); return b; };
      el.append(msg,
        btn('내 고침 파일로 받기', 'conflict-copy', () => downloadCopy().catch((e) => { msg.textContent = `받지 못했습니다: ${e.message}`; })),
        btn('새 판 다시 열기', 'conflict-reopen', () => { if (confirm('저장하지 못한 고침을 버리고 서버의 새 판을 엽니다. 계속할까요?')) location.reload(); }));
      document.body.appendChild(el);
    }
    el.querySelector('.hwpx-conflict-msg').textContent = `${message || '다른 곳에서 문서가 바뀌어 저장하지 않았습니다.'}${version != null ? ` (지금 판 ${version})` : ''}`;
  };
  if (document.body) show(); else addEventListener('DOMContentLoaded', show);
}
function hideConflict() { document.getElementById('hwpx-app-conflict')?.remove(); }
async function downloadCopy() {
  const s = await ready;
  const r = await fetch(`${BASE}/copy?sid=${s.sid}`, { headers: headers(), cache: 'no-store' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || `HTTP ${r.status}`);
  const cd = r.headers.get('content-disposition') || '';
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a'); a.href = url; a.download = m ? decodeURIComponent(m[1]) : 'copy'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function showNotice(text, ms = 0) {
  const show = () => {
    let el = document.getElementById('hwpx-app-notice');
    if (!el) { el = document.createElement('div'); el.id = 'hwpx-app-notice'; el.setAttribute('role', 'status'); el.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;background:#fff4e5;color:#7a3e00;border:1px solid #f0c27b;border-radius:8px;padding:8px 14px;font:14px sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.15)'; document.body.appendChild(el); }
    el.textContent = text;
    clearTimeout(el._t);
    if (ms) el._t = setTimeout(() => el.remove(), ms);
  };
  if (document.body) show(); else addEventListener('DOMContentLoaded', show);
}

// ───────── 파일 기능: 데스크톱 GenOffice 의 운영체제 대화상자·인쇄·새 탭 열기를 브라우저 길로(2026-11-30 오후 — 사용자 지시 '파일 열기 등이 적절히 연결되게') ─────────
//  - 열기·새로 만들기 → 부모(hwpx-cowork 탭)의 [파일 열기]: 고른 파일을 문서함에 올려 새 탭으로 연다(서버 경로를 고르지 않는다)
//  - 화면이 파일 바이트를 만드는 내보내기(Markdown→Word, Excel→CSV, 그림 저장, 슬라이드 그림) → 브라우저가 바로 내려받는다
//  - 인쇄·PDF 로 내보내기 → 인쇄할 문서를 서버에 잠깐 맡기고 격리된(sandbox) 주소로 열어 브라우저 인쇄 창('PDF로 저장' 포함)
//  - 서버 처리기가 대화상자로 파일을 쓰는 내보내기(HTML 한 파일) → 서버가 세션 폴더에 쓰게 하고 내려받기(hwpx:download)
//  - 그림 넣기처럼 서버 처리기가 '열기 대화상자'를 띄우는 것 → 브라우저 파일 고르기(hwpx:pick)
const OFFICE_KIND = { slides: 'pptx', pdf: 'pdf', sheets: 'xlsx', markdown: 'md', html: 'html' }[APP] || '';
function notifyParent(cmd, extra = {}) {
  try { if (window.parent && window.parent !== window) { window.parent.postMessage({ hwpxOffice: cmd, doc: DOC, app: APP, ...extra }, location.origin); return true; } } catch { /* 부모 없음 */ }
  return false;
}
const cleanName = (n, fallback) => String(n || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, '_').trim().slice(0, 150) || fallback;
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = cleanName(name, 'download'); a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  showNotice(`내려받기: ${a.download}`, 3500);
  return a.download;
}
async function downloadUrl(url, name) {
  const r = await fetch(url, { headers: headers(), cache: 'no-store' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || `HTTP ${r.status}`);
  const m = /filename\*=UTF-8''([^;]+)/i.exec(r.headers.get('content-disposition') || '');
  return saveBlob(await r.blob(), m ? decodeURIComponent(m[1]) : name);
}
/** 지금 서버 판(저장 안 한 고침은 먼저 저장) → 파일로 받기 = 웹 탭의 '다른 이름으로 저장' */
async function saveCopy() {
  const r = await window.__hwpxBridge.save().catch((e) => ({ ok: false, error: e.message }));
  if (r && r.ok === false && !r.unchanged) { showNotice(`저장하지 못해 받지 않았습니다: ${r.error || ''}`, 6000); return null; }
  return downloadUrl(`/api/office/${encodeURIComponent(DOC)}/file`, `document.${OFFICE_KIND}`);
}

/**
 * 브라우저 인쇄 — 인쇄할 HTML 을 서버에 맡기고(/app/print) 격리된 주소로 숨은 틀에 연다. 그 문서가 스스로 print() 하고 끝나면 알린다.
 *  asset: HTML 앱 — 문서의 상대 주소(그림·CSS)를 이 세션 문서 폴더로 풀게 서버가 <base> 를 넣는다
 */
async function printViaBrowser(html, { asset = false, title = '' } = {}) {
  const s = await ready;
  const r = await fetch(`${BASE}/print?sid=${s.sid}${asset ? '&asset=1' : ''}&title=${encodeURIComponent(String(title || ''))}`, { method: 'POST', headers: headers({ 'Content-Type': 'text/html; charset=utf-8' }), body: String(html || '') });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
  showNotice('인쇄 창을 엽니다 — PDF 로 받으려면 대상에서 ‘PDF로 저장’을 고르세요', 6000);
  // 같은 출처의 숨은 틀(문서 스크립트는 서버의 sandbox 머리글로 막힘) → 글꼴·그림이 다 읽히면 이 화면이 그 틀의 print() 를 부른다
  return new Promise((resolve) => {
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1; f.dataset.hwpx = 'print';
    f.style.cssText = 'position:fixed;right:100%;bottom:100%;width:900px;height:1200px;border:0;visibility:hidden';
    let settled = false;
    const finish = (ok) => { if (settled) return; settled = true; setTimeout(() => f.remove(), 1000); resolve(ok); };
    f.onload = async () => {
      try {
        const w = f.contentWindow;
        await Promise.race([w.document.fonts?.ready, new Promise((ok) => setTimeout(ok, 3000))]);
        await Promise.all([...w.document.images].map((i) => (i.complete ? null : new Promise((ok) => { i.onload = i.onerror = ok; setTimeout(ok, 5000); }))));
        await new Promise((ok) => setTimeout(ok, 200));
        w.focus(); w.print();
        finish(true);
      } catch (e) { showNotice(`인쇄 창을 열지 못했습니다: ${e.message}`, 6000); finish(false); }
    };
    setTimeout(() => finish(false), 10 * 60 * 1000);
    f.src = `/api/office-app/print?sid=${s.sid}&token=${encodeURIComponent(j.token)}`;
    document.body.appendChild(f);
  });
}
const printOk = (name) => ({ ok: true, path: name || '브라우저 인쇄' });

/** 슬라이드 쪽(svg·png) → 인쇄용 HTML(GenOffice pdf-export.ts 의 쪽 꼴과 같은 크기 셈: 높이 7.5in, 너비는 비율) */
function slidesPrintHtml(pages, widthPx, heightPx, fontCss = '') {
  const ratio = Number.isFinite(widthPx / heightPx) && heightPx > 0 ? Math.min(Math.max(widthPx / heightPx, 0.2), 5) : 16 / 9;
  const h = 7.5; const w = Math.round(ratio * h * 1000) / 1000;
  const page = (p) => (typeof p === 'string' ? `<img src="data:image/png;base64,${p}">` : p && p.svg ? p.svg : p && p.png ? `<img src="data:image/png;base64,${p.png}">` : '');
  const css = String(fontCss || '').replace(/<\/style/gi, '');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}
@page { size: ${w}in ${h}in; margin: 0; } html, body { margin: 0; padding: 0; }
.page { position: relative; width: ${w}in; height: ${h}in; overflow: hidden; page-break-after: always; } .page:last-child { page-break-after: auto; }
.page img, .page > svg { display: block; width: 100%; height: 100%; }</style></head><body>${(pages || []).map((p) => `<div class="page">${page(p)}</div>`).join('')}</body></html>`;
}
/** Excel 인쇄 꼴(용지·방향·여백) → @page */
function sheetPrintHtml(req) {
  const size = typeof req.pageSize === 'string' ? `${req.pageSize}${req.landscape ? ' landscape' : ''}` : req.pageSize ? `${req.pageSize.width}in ${req.pageSize.height}in` : 'A4';
  const m = req.margins || {};
  const margin = ['top', 'right', 'bottom', 'left'].map((k) => (Number.isFinite(m[k]) ? `${m[k]}in` : '0.5in')).join(' ');
  const css = `<style>@page { size: ${size}; margin: ${margin}; }</style>`;
  const html = String(req.html || '');
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (x) => x + css) : css + html;
}

/** 브라우저 파일 고르기(사람이 누른 직후가 아니면 브라우저가 막으므로, 그때는 작은 창의 [파일 고르기] 단추로) */
function pickFiles({ accept = '', multiple = false, title = '' } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file'; if (accept) input.accept = accept; input.multiple = !!multiple; input.style.display = 'none';
    let done = false;
    const finish = (files) => { if (done) return; done = true; input.remove(); box?.remove(); resolve(files); };
    input.addEventListener('change', () => finish([...(input.files || [])]));
    input.addEventListener('cancel', () => finish([]));
    document.body.appendChild(input);
    let box = null;
    const active = navigator.userActivation ? navigator.userActivation.isActive : false;
    if (active) { input.click(); return; }
    box = document.createElement('div'); box.setAttribute('role', 'dialog'); box.dataset.hwpx = 'pick';
    box.style.cssText = 'position:fixed;left:50%;top:18%;transform:translateX(-50%);z-index:99999;background:#fff;color:#222;border:1px solid #ccc;border-radius:10px;padding:14px 16px;font:14px/1.5 sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.2);display:flex;gap:10px;align-items:center;flex-wrap:wrap;max-width:min(520px,92vw)';
    const label = document.createElement('span'); label.textContent = title || '넣을 파일을 고르세요'; label.style.flex = '1 1 200px';
    const mk = (text, id, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.dataset.hwpx = id; b.style.cssText = 'border:1px solid #bbb;background:#f6f6f6;border-radius:6px;padding:4px 12px;font:inherit;cursor:pointer'; b.addEventListener('click', fn); return b; };
    box.append(label, mk('파일 고르기', 'pick-choose', () => input.click()), mk('취소', 'pick-cancel', () => finish([])));
    document.body.appendChild(box);
  });
}
/** 서버 처리기의 열기 대화상자(hwpx:pick) → 고른 파일을 올리고 끝을 알린다 */
async function answerPick({ token, accept, multiple, title }) {
  const files = await pickFiles({ accept, multiple, title });
  const s = await ready;
  try {
    for (const f of files) {
      const r = await fetch(`${BASE}/pick?sid=${s.sid}&token=${encodeURIComponent(token)}`, { method: 'POST', headers: headers({ 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name) }), body: f });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || `HTTP ${r.status}`);
    }
    await fetch(`${BASE}/pick-done`, { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ sid: s.sid, token, cancel: !files.length }) });
  } catch (e) {
    showNotice(`파일을 올리지 못했습니다: ${e.message}`, 6000);
    await fetch(`${BASE}/pick-done`, { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ sid: s.sid, token, cancel: true }) }).catch(() => {});
  }
}
const askOpen = () => { if (!notifyParent('file:open')) showNotice('hwpx-cowork 문서함에서 파일을 여세요', 4000); return null; };
const askNew = () => { showNotice('새 문서는 hwpx-cowork 문서함에서 만들거나 파일을 올려 여세요', 5000); return null; };
const notYet = (what) => () => { showNotice(`${what}은(는) 웹 탭에서 아직 쓸 수 없습니다`, 5000); return { ok: false, error: `${what}은(는) 웹 탭에서 아직 쓸 수 없습니다` }; };
const b64Blob = (b64, type) => new Blob([unb64(String(b64 || ''))], { type });
/** Markdown·HTML 화면의 '다른 이름으로 저장'(단추·Ctrl+Shift+S): 이 문서에 저장(mode save)한 뒤 그 판을 파일로 받는다 — 서버 경로 대화상자 없이 */
const saveAsThenCopy = (ch) => async (req) => {
  if (req?.mode !== 'saveAs') return callRemote(ch, [req]);
  const r = await callRemote(ch, [{ ...req, mode: 'save' }]);
  if (r && r.ok !== false && !r.canceled) await downloadUrl(`/api/office/${encodeURIComponent(DOC)}/file`, `document.${OFFICE_KIND}`).catch((e) => showNotice(`받지 못했습니다: ${e.message}`, 6000));
  return r;
};

const INTERCEPT = {
  slides: {
    'slides:open': askOpen, 'slides:open-path': askOpen, 'slides:new-blank': askNew,
    // 다른 이름으로 저장 = 지금 판을 파일로 받기(편집기는 같은 문서를 계속 고친다 — ok:false·오류 없음 = '취소'로 읽는다)
    'slides:save-as': async () => { await saveCopy(); return { ok: false }; },
    'slides:pick-export-pdf-path': (name) => `hwpx-print:${cleanName(name, 'slides.pdf')}`,
    'slides:export-pdf': async (op) => { await printViaBrowser(slidesPrintHtml(op?.pages, op?.widthPx, op?.heightPx, op?.fontCss)); return printOk(); },
    'slides:print': async (op) => { await printViaBrowser(slidesPrintHtml(op?.pngsBase64, op?.widthPx, op?.heightPx)); return { ok: true }; },
    'slides:save-picture': (op) => ({ ok: true, path: saveBlob(b64Blob(op?.pngBase64, 'image/png'), `${cleanName(op?.defaultName, 'picture')}.png`) }),
    'slides:native-clipboard': (op) => { try { document.execCommand(op); } catch { /* 브라우저 클립보드 폴백 */ } return null; },
    'slides:pick-export-video-path': () => { notYet('동영상으로 내보내기')(); return null; },
  },
  sheets: {
    // 처음 열 때도 이 채널로 '대기 중인 통합 문서'를 받는다 — 서버에 먼저 묻고, 열 것이 없을 때(= 사람이 [열기])만 앱 [파일 열기]로
    'workbook:select': async () => { const r = await callRemote('workbook:select', []); if (r) return r; askOpen(); return null; },
    'workbook:export-csv': (req) => {
      if (req?.hasFormulas && !confirm('CSV 에는 수식이 남지 않고 값만 저장됩니다. 계속할까요?')) return { canceled: true };
      const name = cleanName(req?.fileName, 'sheet.csv');
      const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
      return { canceled: false, path: saveBlob(new Blob([bom, String(req?.content ?? '')], { type: 'text/csv;charset=utf-8' }), /\.csv$/i.test(name) ? name : `${name}.csv`) };
    },
    'workbook:export-pdf': async (req) => { await printViaBrowser(sheetPrintHtml(req || {})); return { canceled: false, path: '브라우저 인쇄' }; },
    'workbook:print': async (req) => { await printViaBrowser(sheetPrintHtml(req || {})); return { ok: true }; },
  },
  pdf: {
    // PDF 인쇄 = 지금 판(저장 안 한 주석은 먼저 저장)을 브라우저 PDF 보기로 열어 그 인쇄
    'pdf:print': async () => { await printPdfFile(); return { ok: true }; },
    'pdf:print-file': async () => { await printPdfFile(); return { ok: true }; },
  },
  markdown: {
    'markdown:save': saveAsThenCopy('markdown:save'),
    'markdown:export-docx': async (req) => {
      const name = `${cleanName(req?.suggestedName, '문서')}.docx`;
      const blob = b64Blob(req?.base64, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      // 'Docs 에서 열기' = 문서함(이 문서와 같은 자리)에 새 Word 문서로 올려 새 탭으로
      if (req?.mode === 'openInDocs') {
        if (notifyParent('file:import', { name, bytes: await blob.arrayBuffer() })) return { ok: true, path: name };
      }
      return { ok: true, path: saveBlob(blob, name) };
    },
    'markdown:export-pdf': async (req) => { await printViaBrowser(req?.html, { title: req?.suggestedName }); return printOk(); },
    'markdown:prepare-image-export': () => ({ ok: false, error: '그림으로 내보내기는 웹 탭에서 아직 쓸 수 없습니다 — PDF 로 내보내기를 쓰세요' }),
    'markdown:save-image-as': async (src) => {
      const r = await fetch(mediaUrl(String(src || '')), { cache: 'no-store' });
      if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
      const base = String(src || '').split(/[?#]/)[0].split('/').pop() || 'image.png';
      return { ok: true, path: saveBlob(await r.blob(), decodeURIComponent(base)) };
    },
  },
  html: {
    'html:save': saveAsThenCopy('html:save'),
    'html:export-pdf': async (req) => { await printViaBrowser(req?.html, { asset: true, title: req?.suggestedName }); return printOk(); },
    'html:print-html': async (req) => { await printViaBrowser(req?.html, { asset: true }); return { ok: true }; },
    'html:export-docx': notYet('HTML → Word 변환'),
  },
};
/** PDF 인쇄: 저장 안 한 주석을 먼저 저장 → 세션 사본을 브라우저 PDF 보기로 숨은 틀에 열어 그 인쇄(같은 출처 — 'self' 틀) */
async function printPdfFile() {
  const s = await ready;
  await window.__hwpxBridge.save().catch(() => null);
  const f = document.createElement('iframe');
  f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
  f.style.cssText = 'position:fixed;right:100%;bottom:100%;width:900px;height:1200px;border:0;visibility:hidden';
  f.onload = () => { setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { showNotice(`인쇄 창을 열지 못했습니다: ${e.message}`, 6000); } }, 600); };
  f.src = `/api/office-app/file?sid=${s.sid}&v=${Date.now()}`;
  document.body.appendChild(f);
  setTimeout(() => f.remove(), 10 * 60 * 1000);
  showNotice('인쇄 창을 엽니다', 3000);
}

/** 부모 탭의 [파일] 메뉴가 부르는 명령(데스크톱 GenOffice 의 셸 메뉴와 같은 일) */
const MENU = {
  slides: { open: askOpen, save: () => window.__hwpxBridge.save(), 'save-as': saveCopy, 'export-pdf': () => dispatch('slides:menu', ['export-pdf']), print: () => dispatch('slides:menu', ['print']) },
  sheets: { open: askOpen, save: () => window.__hwpxBridge.save(), 'save-as': saveCopy, 'export-csv': () => dispatch('menu:action', ['export-csv']), 'export-pdf': () => dispatch('menu:action', ['export-pdf']), print: () => dispatch('menu:action', ['print']) },
  pdf: { open: askOpen, save: () => window.__hwpxBridge.save(), 'save-as': saveCopy, print: printPdfFile },
  markdown: { open: askOpen, save: () => window.__hwpxBridge.save(), 'save-as': saveCopy, 'export-docx': () => dispatch('markdown:export-request', ['docx']), 'open-in-docs': () => dispatch('markdown:export-request', ['docs']), 'export-pdf': () => dispatch('markdown:export-request', ['pdf']), print: () => dispatch('markdown:print-request', []) },
  html: { open: askOpen, save: () => window.__hwpxBridge.save(), 'save-as': saveCopy, 'export-html': () => dispatch('html:export-request', ['html']), 'export-pdf': () => dispatch('html:export-request', ['pdf']), print: () => dispatch('html:print-request', []) },
};
window.__hwpxBridge.menu = (cmd) => {
  const fn = MENU[APP]?.[cmd];
  if (!fn) return Promise.resolve({ ok: false, error: `모르는 명령: ${cmd}` });
  return Promise.resolve().then(fn).catch((e) => { showNotice(`${e.message}`, 6000); return { ok: false, error: e.message }; });
};
window.__hwpxBridge.menuItems = Object.keys(MENU[APP] || {});

// 단축키: 열기(Ctrl+O)·다른 이름으로 받기(Ctrl+Shift+S)·인쇄(Ctrl+P — 브라우저 인쇄는 편집기 화면째 찍히므로 앱의 인쇄로)
addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const key = (e.shiftKey ? 'shift+' : '') + String(e.key || '').toLowerCase();
  const cmd = { o: 'open', 'shift+s': 'save-as', p: 'print' }[key];
  if (!cmd || !MENU[APP]?.[cmd]) return;
  e.preventDefault(); e.stopImmediatePropagation();
  window.__hwpxBridge.menu(cmd);
}, true);
