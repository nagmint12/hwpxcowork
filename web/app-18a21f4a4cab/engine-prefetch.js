// [hwpx-cowork] 문서함 화면에서 편집기 엔진 미리 받기(2026-11-27, 사용자 승인 — artifacts/product-20261127/STATUS.md).
// 편집기 반영마다 엔진 WASM(약 29MB, br 6.8MB)·편집기 JS 이름(해시)이 바뀌어 반영 뒤 첫 문서 열기가 모두 빈 캐시로 내려받는다.
// 문서함(#/)이 뜨고 한가할 때 지금 편집기의 진입 HTML 에서 진입 JS 를, 그 JS 에서 엔진 WASM 이름을 읽어(이름을 박아 두지 않는다)
// 낮은 우선순위로 받아 HTTP 캐시에 둔다 — 문서를 열면 편집기가 같은 주소를 캐시에서 쓴다(둘 다 immutable 1년).
// 하지 않는 때: 휴대폰·터치 작은 화면, 데이터 절약(saveData), 느린 연결(2g·3g), 창이 가려짐, 문서·튜토리얼 등 문서함 밖 화면, 로그인 전.
// 이 모듈의 실패는 아무 데도 알리지 않는다(문서 열기는 원래대로 받는다).
const DONE_KEY = 'hwpx.enginePrefetch';
const EMBED = '/studio/cowork-embed.html?chrome=embed';
let started = false;

const homeRoute = () => { const h = location.hash || ''; return h === '' || h === '#' || h === '#/' || h.startsWith('#/?'); };

function skipDevice() {
  const c = navigator.connection;
  if (c && (c.saveData || c.type === 'cellular' || /^(slow-2g|2g|3g)$/.test(c.effectiveType || ''))) return true;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')) return true;
  try { if (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820) return true; } catch { /* matchMedia 없음 */ }
  return false;
}

const loggedIn = () => { try { return !!localStorage.getItem('hwpx.token'); } catch { return false; } };
const getDone = () => { try { return localStorage.getItem(DONE_KEY) || ''; } catch { return ''; } };
const setDone = (v) => { try { localStorage.setItem(DONE_KEY, v); } catch { /* 저장 못 함 */ } };

/** 끝까지 읽어 캐시에 남긴다(본문은 버린다 — 큰 WASM 을 한 덩어리로 들고 있지 않게) */
async function drain(url) {
  const r = await fetch(url, { priority: 'low', credentials: 'same-origin' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  if (!r.body) { await r.arrayBuffer(); return; }
  const rd = r.body.getReader();
  for (;;) { const { done } = await rd.read(); if (done) break; }
}

async function run() {
  if (started || !homeRoute() || document.visibilityState !== 'visible' || !loggedIn() || skipDevice()) return;
  started = true;
  try {
    const html = await (await fetch(EMBED, { cache: 'no-cache', priority: 'low', credentials: 'same-origin' })).text();
    const entry = /src="(\/studio\/assets\/index-[\w-]+\.js)"/.exec(html)?.[1];
    if (!entry) return;
    const js = await (await fetch(entry, { priority: 'low', credentials: 'same-origin' })).text();   // 진입 JS 도 열 때 쓰는 것 — 캐시에 남는다
    const wasm = /\/studio\/assets\/rhwp_bg-[\w-]+\.wasm/.exec(js)?.[0];
    if (!wasm || getDone() === wasm) return;
    if (!homeRoute() || document.visibilityState !== 'visible') { started = false; return; }   // 그새 문서를 열었으면 편집기가 받는다
    await drain(wasm);
    setDone(wasm);
  } catch {
    started = false;   // 다음에 문서함으로 돌아오면 다시
  }
}

function schedule() {
  if (started || !homeRoute()) return;
  setTimeout(() => {
    const go = () => { void run(); };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 8000 }); else go();
  }, 3000);
}

export function scheduleEnginePrefetch() {
  schedule();
  addEventListener('hashchange', schedule);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(); });
}
