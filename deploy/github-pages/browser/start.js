// Register at the repository root before mounting the same Vue application used by the desktop app.
const base = new URL('./', import.meta.url);
const rooms = new Map();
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
    for (const { doc, event } of data.events) for (const room of rooms.get(doc) || []) room.onmessage?.({ data: JSON.stringify(event) });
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
  const ready = await fetch(new URL('api/config', base));
  if (!ready.ok) throw new Error((await ready.json()).message);
  await openExampleOnce();
  await import(document.querySelector('meta[name="hwpx-personal-app"]').content);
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
