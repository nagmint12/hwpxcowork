import { createBridge, readLink } from './ai-bridge.js';
import { openAiPanel } from './ai-panel.js';
// Register at the repository root before mounting the same Vue application used by the desktop app.
const base = new URL('./', import.meta.url);
const rooms = new Map();
// 2026-12-23 내 PC의 AI 연결: 연결 프로그램(deploy/web-connector)이 이 주소를 #connect=<포트>.<토큰> 과 함께 연다. 읽자마자 주소에서 지운다(방문 기록·공유에 남지 않게).
const link = readLink(location.hash);
if (location.hash.startsWith('#connect=')) history.replaceState(null, '', location.pathname + location.search);
const bridge = createBridge({ base, link });
window.hwpxDesktopEnvironment = { openRunnerManager: () => openAiPanel(bridge) };   // 왼쪽 위 메뉴의 [실행기 관리]
window.hwpxPages = {
  room(id) {
    const room = { close() { rooms.get(id)?.delete(room); }, send() {} };
    if (!rooms.has(id)) rooms.set(id, new Set());
    rooms.get(id).add(room);
    queueMicrotask(() => room.onopen?.());
    return room;
  },
};
async function start() {
  if (!navigator.serviceWorker || !window.indexedDB) throw new Error('이 브라우저에서는 개인 문서함을 열 수 없습니다. 사이트 저장소를 허용한 최신 브라우저에서 열어 주세요.');
  navigator.serviceWorker.addEventListener('message', ({ data }) => {
    if (data?.type !== 'hwpx-document-events') return;
    if (data.events.some(({ doc, event }) => doc === '*' && event.type === 'library')) window.dispatchEvent(new Event('hwpx:library'));   // 문서함 목록이 바뀜(처음 온 사람의 PPT 예시) — 30초 뒤가 아니라 바로 보이게
    for (const { doc, event } of data.events) for (const [id, list] of rooms) if (doc === '*' || doc === id) for (const room of list) room.onmessage?.({ data: JSON.stringify(event) });
  });
  const script = new URL('personal-worker.js', base).href;
  // 2026-12-04: always fetch the worker script from the network and look for a new deployment on every open.
  const registration = await navigator.serviceWorker.register(script, { scope: base.pathname, updateViaCache: 'none' });
  if (navigator.serviceWorker.controller?.scriptURL !== script) await new Promise((resolve, reject) => {
    const installing = registration.installing;
    const check = () => {
      const active = navigator.serviceWorker.controller?.scriptURL === script;
      if (!active && installing?.state !== 'redundant') return;
      navigator.serviceWorker.removeEventListener('controllerchange', check);
      installing?.removeEventListener('statechange', check);
      if (active) resolve();
      else reject(new Error('편집기 초기화를 완료하지 못했습니다. 새로 열어 주세요.'));
    };
    navigator.serviceWorker.addEventListener('controllerchange', check);
    installing?.addEventListener('statechange', check);
    check();
  });
  // A new deployment's worker takes over right away (service.js install → skipWaiting). Keep this page's code and the worker
  // on the same version: reload once when nothing is unsaved, otherwise ask the user to reopen.
  navigator.serviceWorker.addEventListener('controllerchange', newVersionReady);
  registration.update().catch(() => {});
  // Report storage failures before mounting: a local persistence failure should never look like a login prompt.
  if (link) await fetch(new URL('api/pages/ai', base), { method: 'POST' });   // 연결 프로그램을 켠 브라우저 — AI 요청 화면을 켠다
  const ready = await fetch(new URL('api/config', base));
  if (!ready.ok) throw new Error((await ready.json()).message);
  document.documentElement.toggleAttribute('data-web-ai', (await ready.json()).webAi === true);
  if (!link) await openExampleOnce();
  await import(document.querySelector('meta[name="hwpx-personal-app"]').content);
  if (link) openAiPanel(bridge);
}
// 2026-12-05 (user request): the example document put into this browser's library opens in its editor tab on the first visit,
// so the site starts with it already uploaded and open. Once per browser; a link to another page (#/doc/…, #/tutorial…) wins.
const EXAMPLE_OPENED = 'hwpx.pages.exampleOpened';
async function openExampleOnce() {
  try {
    if (localStorage.getItem(EXAMPLE_OPENED) || !/^(#\/?)?$/.test(location.hash)) return;
    const { id } = await (await fetch(new URL('api/pages/example', base))).json();
    localStorage.setItem(EXAMPLE_OPENED, '1');
    if (id && /^[\w-]+$/.test(id)) history.replaceState(null, '', '#/doc/' + id);
  } catch { /* the library opens as before */ }
}
// The app's own beforeunload guards (unsaved document body, unsent request or memo, tutorial editor) decide whether a reload
// would lose anything; asking them does not leave the page.
function hasUnsaved() {
  const probe = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(probe);
  return probe.defaultPrevented;
}
let reloading = false;
function newVersionReady() {
  if (reloading) return;
  if (!hasUnsaved()) { reloading = true; location.reload(); return; }
  if (document.querySelector('.pages-update-note')) return;
  const note = document.createElement('div');
  note.className = 'pages-update-note'; note.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.textContent = '새 판이 준비됐습니다. 고친 글을 저장한 뒤 다시 열어 주세요.';
  const reopen = document.createElement('button'); reopen.type = 'button'; reopen.textContent = '다시 열기';
  reopen.onclick = () => { reloading = true; location.reload(); };
  note.append(text, reopen);
  document.body.append(note);
}
// 2026-12-18: the first visit goes to the teaser first (web/intro.js marks the page while it moves there) — do not open the library meanwhile
// (it would also mark the example document as opened before the visitor ever sees it).
if (!document.documentElement.dataset.introRedirect) start().catch(error => {
  const root = document.getElementById('app');
  const p = document.createElement('p'); p.setAttribute('role', 'alert'); p.textContent = error.message;
  const retry = document.createElement('button'); retry.textContent = '다시 열기'; retry.onclick = () => location.reload();
  root.replaceChildren(p, retry);
});
