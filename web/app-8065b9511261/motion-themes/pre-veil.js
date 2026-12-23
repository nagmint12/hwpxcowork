// 대량 반영 시 화면 밖 대기 제안(deferred)을 편집기 엔진 페이지 좌표에 고정해 미리 가려 두는 사전 가리개(Pre-Veil) 엔진(2026-12-16).
// - 새로 넣은 문단·표·그림(+캡션): 종이 바탕색(#fff) 가리개 → 스크롤 진입 전 완성본 사전 노출 0%
// - 기존 문장 수정(replace·format): 옅은 대기 베일 → 수정 대기 상태에서 진입 즉시 반영
// - 모든 사각형을 배율·폭 불변의 엔진 페이지 좌표 { page, px, py, pw, ph }로 보관해
//   위·아래 스크롤·확대/축소(zoom-changed)·창/패널 크기 변경(viewport-resize)·조판 갱신(document-layout-refreshed) 시
//   편집기 엔진(virtualScroll·ViewportManager)에 붙어 동기적으로 정확한 위치를 유지한다.
import { AI_RGB, play, FADE } from './geometry.js';
import { editorServices } from './editor-viewport.js';

export const PRE_VEIL_CSS = `
.cfx-veils { position: absolute; inset: 0; pointer-events: none; z-index: 1; }
.cfx-defer-veil { position: absolute; box-sizing: border-box; pointer-events: none; }
.cfx-defer-veil.cfx-veil-add { background: var(--doc-paper, #ffffff); border-radius: 2px; }
.cfx-defer-veil.cfx-veil-edit {
  background: rgba(var(--cfx-rgb, ${AI_RGB}), .14);
  border-radius: 3px;
  box-shadow: inset 0 0 0 1px rgba(var(--cfx-rgb, ${AI_RGB}), .2);
}
`;

const ADD_TYPES = new Set(['insert', 'table', 'figure']);

/** 현재 편집기(rhwp)의 배율·폭·쪽 좌표 투영기를 스냅샷으로 읽는다 */
export function engineSnapshot(v) {
  if (!v?.content) return null;
  const cw = v.content.clientWidth || 0;
  try {
    const svc = editorServices(v.frame);
    const vm = svc?.getViewportManager();
    const vs = svc?.getInputHandler()?.virtualScroll;
    const wasm = svc?.wasm;
    const zoom = Number(vm?.getZoom());
    const z = Number.isFinite(zoom) && zoom > 0.1 ? zoom : 1;
    if (vs && typeof vs.getPageOffset === 'function' && typeof vs.getPageLeftResolved === 'function') {
      const pageCount = Number(wasm?.pageCount || vs.getPageCount?.() || 0);
      return {
        zoom: z,
        cw,
        hasPages: true,
        pageAtPoint(x, y) {
          if (typeof vs.getPageAtPoint === 'function') {
            const p = vs.getPageAtPoint(x, y);
            if (Number.isInteger(p) && p >= 0) return p;
          }
          // 쪽 사이 여백에 걸친 경우 중심 y가 가장 가까운 쪽으로 귀속
          let best = 0, bestDist = Infinity;
          for (let i = 0; i < pageCount; i++) {
            const top = vs.getPageOffset(i);
            const h = typeof vs.getPageHeight === 'function' ? vs.getPageHeight(i) : 0;
            const d = Math.abs(y - (top + h / 2));
            if (d < bestDist) { bestDist = d; best = i; }
          }
          return best;
        },
        pageLeft: (page, width = cw) => vs.getPageLeftResolved(page, width),
        pageTop: (page) => vs.getPageOffset(page),
      };
    }
    return { zoom: z, cw, hasPages: false, pageAtPoint: () => -1, pageLeft: () => 0, pageTop: () => 0 };
  } catch {
    return { zoom: 1, cw, hasPages: false, pageAtPoint: () => -1, pageLeft: () => 0, pageTop: () => 0 };
  }
}

/** #scroll-content 좌표 사각형 목록 → 배율·폭 불변 엔진 페이지 좌표 목록 */
export function toPageSpaceRects(absRects, eng) {
  if (!Array.isArray(absRects) || !absRects.length || !eng) return [];
  const z = eng.zoom || 1;
  const out = [];
  for (const r of absRects) {
    if (!r || !(r.w > 0.5) || !(r.h > 0.5)) continue;
    const page = eng.hasPages ? eng.pageAtPoint(r.x + r.w / 2, r.y + r.h / 2) : -1;
    const left = page >= 0 ? eng.pageLeft(page, eng.cw) : 0;
    const top = page >= 0 ? eng.pageTop(page) : 0;
    out.push({
      page,
      px: (r.x - left) / z,
      py: (r.y - top) / z,
      pw: r.w / z,
      ph: r.h / z,
    });
  }
  return out;
}

/** 엔진 페이지 좌표 목록 → 현재 배율·폭 기준 #scroll-content 픽셀 좌표 목록 */
export function fromPageSpaceRects(pageRects, eng) {
  if (!Array.isArray(pageRects) || !pageRects.length || !eng) return [];
  const z = eng.zoom || 1;
  const out = [];
  for (const pr of pageRects) {
    const left = pr.page >= 0 && eng.hasPages ? eng.pageLeft(pr.page, eng.cw) : 0;
    const top = pr.page >= 0 && eng.hasPages ? eng.pageTop(pr.page) : 0;
    out.push({
      x: left + pr.px * z,
      y: top + pr.py * z,
      w: pr.pw * z,
      h: pr.ph * z,
    });
  }
  return out;
}

/** 기준 인덱스에서 위·아래 양방향 대칭으로 가까운 순서대로 정렬 (+0, +1, -1, +2, -2 ...) */
export function orderByDistance(items, anchorIdx = 0) {
  if (!Array.isArray(items) || items.length <= 1) return [...(items || [])];
  const a = Math.max(0, Math.min(items.length - 1, Math.round(anchorIdx || 0)));
  const out = [items[a]];
  for (let d = 1; out.length < items.length; d++) {
    if (a + d < items.length) out.push(items[a + d]);
    if (a - d >= 0) out.push(items[a - d]);
  }
  return out;
}

function veilKindOf(p) {
  const t = p?.type || 'replace';
  return ADD_TYPES.has(t) ? 'add' : 'edit';
}

function applyRectStyle(el, r, kind, zoom) {
  const padX = kind === 'add' ? Math.max(2, 2.5 * zoom) : Math.max(1, 1.5 * zoom);
  const padY = kind === 'add' ? Math.max(1.5, 2 * zoom) : Math.max(1, 1.5 * zoom);
  el.style.left = `${(r.x - padX).toFixed(1)}px`;
  el.style.top = `${(r.y - padY).toFixed(1)}px`;
  el.style.width = `${(r.w + padX * 2).toFixed(1)}px`;
  el.style.height = `${(r.h + padY * 2).toFixed(1)}px`;
}

/**
 * 엔진 연동 사전 가리개(Pre-Veil) 제어기.
 * [hwpx-cowork] 2026-12-18 가볍게(사용자 보고 — 저사양 PC 에서 대량 반영 효과가 무거워 편집기가 멈춤): 미뤄 둔 반영을 '저장'하는 일이 편집기를 기다리게 하지 않는다.
 *   · 가리개는 지금 화면에 가까운 것 VEIL_WINDOW 개까지만 둔다(문서 차례로 화면 기준 위·아래 교대). 나머지는 번호만 기억하고(wanted) 재지 않는다 —
 *     스크롤하면 새 화면 근처를 다시 골라 가리고(focus), 멀어진 가리개는 걷는다(그 반영은 그대로 미뤄 둠 — 도착하면 재생).
 *   · 바로 가리는 몇 개(immediateCount — 멈춘 화면을 걷기 전 인접 쪽 보호)를 뺀 나머지는 브라우저가 쉴 때(requestIdleCallback)만 하나씩 잰다.
 *   · 조판 갱신(document-layout-refreshed)은 모아서(LAYOUT_DEBOUNCE) 창 안의 것만 쉴 때 다시 잰다(예전: 갱신마다 가린 것 모두를 쉬지 않고 다시 잼).
 * - prime(v, pids, opts): 미뤄 둔 반영 번호를 더하고 화면 근처 창을 가린다
 * - syncGeometry(v): 확대/축소·창 크기 변경 시 같은 프레임에 모든 가리개 좌표를 엔진 기준으로 동기 재계산
 * - liveRectsOf(v, pid): 가려 둔 제안의 현재 배율·폭 기준 좌표를 동기 반환(onScreen 고속 판정)
 * - clearPid(pid): 실제 애니메이션 덮개·무대가 올라온 직후 같은 턴에 원자적 교체 제거
 */
export const VEIL_WINDOW = 40;        // 한때 가려 두는 반영 수(화면 근처) — 문서 층 요소 수와 다시 재기의 상한
const LAYOUT_DEBOUNCE = 250;          // 조판 갱신을 모으는 시간(ms)
const FOCUS_DEBOUNCE = 90;            // 스크롤이 멈추면 이만큼 뒤 창을 다시 고른다(ms)
const FOCUS_MAX_WAIT = 300;           // 계속 스크롤해도 이보다 오래 굶기지 않는다(ms)
const IDLE_MIN_MS = 4;                // 쉬는 틈이 이보다 짧으면 다음 틈에

export function createPreVeil({ env, layer, getProposal, measureRects, sortPids, onViewportEvent, onUserEdit }) {
  const entries = new Map();   // pid → { pid, kind, pageRects, els } — 지금 가려 둔 것(창 안)
  const wanted = new Set();    // 미뤄 둔 반영 번호 모두(가렸든 아니든) — 스크롤해 가까워지면 가린다
  const pending = new Set();   // 잴 차례를 기다리는 번호(쉴 때)
  let queue = [];              // 쉴 때 잴 차례(가까운 것부터)
  let gen = 0;
  let container = null;
  let hookedDoc = null;
  let unsubs = [];
  let resizeObs = null;
  let relayoutRaf = 0;
  let idleHandle = null, idleKind = '', idleWin = null;
  let focusSeq = 0;           // 창 다시 고르기 순번 — 늦게 끝난 옛 고르기가 새 창을 걷지 않게
  let layoutTimer = 0;
  let focusTimer = 0, focusFirst = 0, focusBusy = false, focusAgain = false;

  const hasWork = () => entries.size > 0 || wanted.size > 0;

  function ensureContainer(v) {
    const fx = layer(v);
    if (!container || container.ownerDocument !== v.doc || !container.isConnected) {
      if (container) { try { container.remove(); } catch { /* 없음 */ } }
      container = v.doc.createElement('div');
      container.className = 'cfx-veils';
      container.setAttribute('aria-hidden', 'true');
      fx.prepend(container);
    } else if (container.parentElement !== fx) {
      fx.prepend(container);
    }
    return container;
  }

  function detachEngine() {
    if (relayoutRaf) { try { cancelAnimationFrame(relayoutRaf); } catch { /* 없음 */ } relayoutRaf = 0; }
    clearTimeout(layoutTimer); layoutTimer = 0;
    clearTimeout(focusTimer); focusTimer = 0; focusFirst = 0;
    for (const fn of unsubs) { try { fn(); } catch { /* 없음 */ } }
    unsubs = [];
    if (resizeObs) { try { resizeObs.disconnect(); } catch { /* 없음 */ } resizeObs = null; }
    hookedDoc = null;
  }

  function attachEngine(v) {
    if (!v || !hasWork()) { detachEngine(); return; }
    if (hookedDoc === v.doc && (unsubs.length || resizeObs)) return;
    detachEngine();
    hookedDoc = v.doc;

    const onZoomOrResize = (reason) => {
      const cur = env();
      if (!cur || !hasWork()) return;
      syncGeometry(cur);
      if (relayoutRaf) cancelAnimationFrame(relayoutRaf);
      relayoutRaf = requestAnimationFrame(() => {
        relayoutRaf = 0;
        const cur2 = env();
        if (cur2 && hasWork()) syncGeometry(cur2);
        onViewportEvent?.(reason);
        scheduleFocus();
      });
    };

    const svc = editorServices(v.frame);
    const bus = svc?.eventBus;
    if (bus?.on) {
      const sub = (ev, fn) => {
        const u = bus.on(ev, fn);
        if (typeof u === 'function') unsubs.push(u);
      };
      sub('zoom-changed', () => onZoomOrResize('zoom'));
      sub('viewport-resize', () => onZoomOrResize('resize'));
      sub('viewport-scroll', () => { if (hasWork()) { onViewportEvent?.('scroll'); scheduleFocus(); } });
      sub('document-layout-refreshed', () => { if (hasWork()) scheduleRemeasure(); });
      sub('document-mutated', (source) => {
        if (source === 'input-handler-edit' && hasWork()) onUserEdit?.('mutated');
      });
    }

    // ResizeObserver 폴백(패널 폭 조절·줌으로 #scroll-content/#scroll-container 치수가 바뀔 때 즉시 동기화)
    if (typeof ResizeObserver === 'function') {
      resizeObs = new ResizeObserver(() => {
        const cur = env();
        if (cur && hasWork()) onZoomOrResize('resize');
      });
      try { resizeObs.observe(v.content); resizeObs.observe(v.box); } catch { /* 없음 */ }
    }

    // Esc 키나 가려진 영역 직접 클릭(스크롤바·이미 드러난 1쪽 클릭 제외) 시 즉시 해제
    const onKey = (e) => {
      if (e.key === 'Escape' && hasWork()) onUserEdit?.('escape');
    };
    const onDown = (e) => {
      if (!entries.size || e.button !== 0) return;
      const cur = env();
      if (!cur) return;
      const br = cur.box.getBoundingClientRect();
      // 스크롤바 영역 클릭·드래그는 제외
      if (e.clientX >= br.left + cur.box.clientWidth || e.clientY >= br.top + cur.box.clientHeight) return;
      if (!e.target || !cur.content.contains(e.target)) return;
      const cr = cur.content.getBoundingClientRect();
      const cx = e.clientX - cr.left, cy = e.clientY - cr.top;
      const eng = engineSnapshot(cur);
      if (!eng) return;
      for (const entry of entries.values()) {
        for (const r of fromPageSpaceRects(entry.pageRects, eng)) {
          if (cx >= r.x - 6 && cx <= r.x + r.w + 6 && cy >= r.y - 6 && cy <= r.y + r.h + 6) {
            onUserEdit?.('click');
            return;
          }
        }
      }
    };
    v.doc.addEventListener('keydown', onKey, true);
    v.doc.addEventListener('pointerdown', onDown, true);
    unsubs.push(() => {
      try { v.doc.removeEventListener('keydown', onKey, true); } catch { /* 없음 */ }
      try { v.doc.removeEventListener('pointerdown', onDown, true); } catch { /* 없음 */ }
    });
  }

  function dropEntry(pid) {
    const entry = entries.get(pid);
    if (!entry) return;
    entries.delete(pid);
    for (const el of entry.els) { try { el.remove(); } catch { /* 없음 */ } }
  }

  function mountEntry(v, pid, kind, pageRects, eng) {
    if (!pageRects.length) return;
    const prev = entries.get(pid);
    const box = ensureContainer(v);
    const live = fromPageSpaceRects(pageRects, eng);
    // 같은 수의 사각형이면 있는 요소를 옮기기만 한다(다시 재기마다 요소를 새로 만들지 않는다)
    if (prev && prev.els.length === live.length && prev.kind === kind) {
      for (let i = 0; i < live.length; i++) { const el = prev.els[i]; if (!el.isConnected) box.append(el); applyRectStyle(el, live[i], kind, eng.zoom); }
      prev.pageRects = pageRects;
      return;
    }
    if (prev) for (const el of prev.els) { try { el.remove(); } catch { /* 없음 */ } }
    const els = [];
    for (const r of live) {
      const el = v.doc.createElement('i');
      el.className = `cfx-defer-veil cfx-veil-${kind}`;
      el.dataset.veilPid = String(pid);
      applyRectStyle(el, r, kind, eng.zoom);
      box.append(el);
      els.push(el);
    }
    entries.set(pid, { pid, kind, pageRects, els });
  }

  function syncGeometry(v) {
    if (!v || !entries.size) return;
    const eng = engineSnapshot(v);
    if (!eng) return;
    const box = ensureContainer(v);
    for (const entry of entries.values()) {
      const live = fromPageSpaceRects(entry.pageRects, eng);
      for (let i = 0; i < entry.els.length && i < live.length; i++) {
        const el = entry.els[i];
        if (!el.isConnected) box.append(el);
        applyRectStyle(el, live[i], entry.kind, eng.zoom);
      }
    }
  }

  /** 가릴 만한 반영인가(반영됨·차례 아님·빈 넣기 아님) */
  function veilable(p) {
    if (!p || p.status !== 'applied' || p.type === 'toc') return false;
    return !((p.type || 'replace') === 'insert' && !String(p.text || '').trim());
  }

  async function measureAndMount(v, pid, myGen) {
    if (myGen !== gen || !wanted.has(pid) || !pending.has(pid)) { pending.delete(pid); return; }
    const p = getProposal(pid);
    if (!veilable(p)) { pending.delete(pid); wanted.delete(pid); dropEntry(pid); if (!hasWork()) { cancelIdle(); detachEngine(); } return; }
    const eng0 = engineSnapshot(v);
    let abs = await measureRects(v, p);
    if (myGen !== gen || !wanted.has(pid)) { pending.delete(pid); return; }
    let v2 = env();
    if (!v2 || v2.doc !== v.doc) { pending.delete(pid); return; }
    let eng = engineSnapshot(v2);
    // 측정 중 배율이나 폭이 바뀌었으면 새 엔진 기준으로 한 번 다시 잰다(레이스 방지)
    if (eng0 && eng && (eng.zoom !== eng0.zoom || eng.cw !== eng0.cw)) {
      abs = await measureRects(v2, p);
      if (myGen !== gen || !wanted.has(pid)) { pending.delete(pid); return; }
      v2 = env();
      if (!v2 || v2.doc !== v.doc) { pending.delete(pid); return; }
      eng = engineSnapshot(v2);
    }
    // 재는 동안 창이 옮겨 갔으면(다른 고르기가 이 번호를 뺐으면) 붙이지 않는다
    if (!pending.has(pid)) return;
    pending.delete(pid);
    if (!abs?.length) { dropEntry(pid); return; }
    const pageRects = toPageSpaceRects(abs, eng);
    if (pageRects.length) mountEntry(v2, pid, veilKindOf(p), pageRects, eng);
  }

  // ── 쉴 때 재기(requestIdleCallback — 없으면 짧은 타이머). 한 틈에 시간이 남는 만큼, 적어도 1초에 하나는 ──
  function cancelIdle() {
    if (idleHandle == null) return;
    try { if (idleKind === 'ric') idleWin?.cancelIdleCallback?.(idleHandle); else clearTimeout(idleHandle); } catch { /* 없음 */ }
    idleHandle = null; idleWin = null;
  }
  function scheduleIdle() {
    if (idleHandle != null || !queue.length) return;
    const w = env()?.doc?.defaultView || (typeof window !== 'undefined' ? window : null);
    if (w && typeof w.requestIdleCallback === 'function') { idleKind = 'ric'; idleWin = w; idleHandle = w.requestIdleCallback((dl) => { idleHandle = null; runIdle(dl).catch(() => {}); }, { timeout: 1000 }); }
    else { idleKind = 'timer'; idleHandle = setTimeout(() => { idleHandle = null; runIdle(null).catch(() => {}); }, 60); }
  }
  async function runIdle(deadline) {
    const myGen = gen;
    const t0 = performance.now();
    let done = 0;
    while (queue.length && myGen === gen) {
      const left = deadline ? deadline.timeRemaining() : 10 - (performance.now() - t0);
      // 틈이 짧으면 다음 틈에. 다만 바빠서 틈이 오지 않은 경우(시간 넘김)에도 하나는 잰다 — 멈추지 않게
      if (left < IDLE_MIN_MS && !(deadline?.didTimeout && done === 0)) break;
      const pid = queue.shift();
      if (!pending.has(pid)) continue;
      const v = env();
      if (!v) { pending.delete(pid); continue; }
      await measureAndMount(v, pid, myGen);
      done++;
    }
    if (queue.length && myGen === gen) scheduleIdle();
  }

  /** #scroll-content 좌표의 지금 보이는 띠 */
  function viewBand(v) {
    try {
      const b = v.box.getBoundingClientRect(); const c = v.content.getBoundingClientRect();
      return { y: b.top - c.top, h: v.box.clientHeight || b.height };
    } catch { return { y: 0, h: 0 }; }
  }
  async function rectsOf(v, pid) {
    const live = liveRectsOf(v, pid);
    if (live) return live;
    const p = getProposal(pid);
    if (!veilable(p)) return [];
    try { return (await measureRects(v, p)) || []; } catch { return []; }
  }
  /** 문서 차례로 늘어놓은 번호 가운데 지금 화면 위끝에 걸치거나 그 아래 첫 것(가둬 찾기 — 잰 자리는 부르는 쪽이 기억한다) */
  async function anchorOf(v, sorted) {
    const n = sorted.length;
    if (n <= 1) return 0;
    const view = viewBand(v);
    let lo = 0, hi = n - 1, ans = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      let k = mid, rs = await rectsOf(v, sorted[k]);
      // 잴 수 없는 것(지워진 자리 등)은 옆 몇 개로
      while (!rs.length && k < hi && k - mid < 3) { k++; rs = await rectsOf(v, sorted[k]); }
      if (!rs.length) { ans = mid; break; }
      const bottom = Math.max(...rs.map((r) => r.y + r.h));
      if (bottom < view.y) lo = k + 1;
      else { ans = mid; hi = mid - 1; }
    }
    return Math.max(0, Math.min(n - 1, ans));
  }
  /**
   * 화면 근처 창을 다시 고른다: 창 밖 가리개는 걷고(반영은 미뤄 둔 그대로), 창 안 가리지 않은 것은 immediate 개를 지금 재고 나머지는 쉴 때.
   */
  async function refocus(v, { immediateCount = 0, remeasure = false } = {}) {
    if (!v || !wanted.size) return;
    const myGen = gen;
    const mySeq = ++focusSeq;
    const live = () => myGen === gen && mySeq === focusSeq;
    attachEngine(v);
    const sorted = typeof sortPids === 'function' ? sortPids([...wanted]) : [...wanted];
    const anchor = await anchorOf(v, sorted);
    if (!live()) return;
    const win = orderByDistance(sorted, anchor).slice(0, VEIL_WINDOW);
    const keep = new Set(win);
    for (const pid of [...entries.keys()]) if (!keep.has(pid)) dropEntry(pid);
    const todo = win.filter((pid) => remeasure || !entries.has(pid));
    queue = queue.filter((pid) => keep.has(pid));
    for (const pid of [...pending]) if (!keep.has(pid)) pending.delete(pid);
    const now = todo.slice(0, immediateCount);
    const later = todo.slice(immediateCount).filter((pid) => !queue.includes(pid));
    for (const pid of now) {
      if (!live()) return;
      const cur = env();
      if (!cur || cur.doc !== v.doc) return;
      pending.add(pid);
      queue = queue.filter((x) => x !== pid);
      await measureAndMount(cur, pid, myGen);
    }
    if (!live()) return;
    for (const pid of later) pending.add(pid);
    queue = [...later, ...queue.filter((pid) => !later.includes(pid))];
    scheduleIdle();
  }

  function scheduleFocus() {
    if (!wanted.size) return;
    const now = performance.now();
    if (!focusFirst) focusFirst = now;
    clearTimeout(focusTimer);
    const wait = now - focusFirst >= FOCUS_MAX_WAIT ? 0 : FOCUS_DEBOUNCE;
    focusTimer = setTimeout(runFocus, wait);
  }
  async function runFocus() {
    focusTimer = 0; focusFirst = 0;
    if (focusBusy) { focusAgain = true; return; }
    const v = env();
    if (!v || !wanted.size) return;
    focusBusy = true;
    try { await refocus(v, { immediateCount: 4 }); } finally {
      focusBusy = false;
      if (focusAgain) { focusAgain = false; scheduleFocus(); }
    }
  }

  /**
   * 화면 밖 미뤄 둔 반영들을 기억하고, 화면 근처 창(VEIL_WINDOW)을 가린다.
   * immediateCount 개는 지금 가리고 돌아간다(멈춘 화면을 걷기 전 인접 쪽 보호), 창의 나머지는 쉴 때, 창 밖은 스크롤해 가까워지면.
   * (anchorIndex 는 예전 호출 꼴 — 이제 지금 화면에서 기준을 찾는다)
   */
  async function prime(v, pids, { immediateCount = 16 } = {}) {
    if (!v || !Array.isArray(pids) || !pids.length) return;
    let added = 0;
    for (const raw of pids) {
      const pid = Number(raw);
      if (!Number.isFinite(pid) || wanted.has(pid)) continue;
      if (!veilable(getProposal(pid))) continue;
      wanted.add(pid);
      added++;
    }
    if (!added) return;
    await refocus(v, { immediateCount });
  }

  /** 조판 갱신: 모아서 한 번 — 반영 자리 기억을 먼저 버리게 하고(layout), 창 안 가리개를 쉴 때 다시 잰다 */
  function scheduleRemeasure() {
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => {
      layoutTimer = 0;
      const v = env();
      if (v && hasWork()) remeasureAll(v).catch(() => {});
    }, LAYOUT_DEBOUNCE);
  }
  async function remeasureAll(v) {
    if (!v || !hasWork()) return;
    onViewportEvent?.('layout');
    await refocus(v, { immediateCount: 0, remeasure: true });
  }

  function liveRectsOf(v, pid) {
    const entry = entries.get(Number(pid));
    if (!entry || !v) return null;
    const eng = engineSnapshot(v);
    return eng ? fromPageSpaceRects(entry.pageRects, eng) : null;
  }

  function clearPid(pid) {
    const id = Number(pid);
    pending.delete(id);
    wanted.delete(id);
    queue = queue.filter((x) => x !== id);
    dropEntry(id);
    if (!hasWork()) { cancelIdle(); detachEngine(); }
  }

  function clearAll(fade = false) {
    gen++;
    pending.clear();
    wanted.clear();
    queue = [];
    cancelIdle();
    const box = container;
    container = null;
    entries.clear();
    detachEngine();
    if (!box) return;
    if (fade && box.isConnected && box.childElementCount) {
      play(box, FADE, { duration: 130, easing: 'ease-out' }).then(() => { try { box.remove(); } catch { /* 없음 */ } });
    } else {
      try { box.remove(); } catch { /* 없음 */ }
    }
  }

  return {
    prime,
    syncGeometry,
    remeasureAll,
    liveRectsOf,
    clearPid,
    clearAll,
    has: (pid) => entries.has(Number(pid)) || wanted.has(Number(pid)),
    size: () => entries.size,
    pendingSize: () => pending.size,
    debug: () => ({ veiled: [...entries.keys()], wanted: wanted.size, pending: [...pending], hooked: !!hookedDoc }),
  };
}
