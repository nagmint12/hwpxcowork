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
.cfx-defer-veil { position: absolute; box-sizing: border-box; pointer-events: none; will-change: opacity; }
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
 * - prime(v, pids, opts): 가까운 양방향 제안은 즉시 가리고 나머지는 프레임 분할로 백그라운드 가리기
 * - syncGeometry(v): 확대/축소·창 크기 변경 시 같은 프레임에 모든 가리개 좌표를 엔진 기준으로 동기 재계산
 * - liveRectsOf(v, pid): 가려 둔 제안의 현재 배율·폭 기준 좌표를 동기 반환(onScreen 고속 판정)
 * - clearPid(pid): 실제 애니메이션 덮개·무대가 올라온 직후 같은 턴에 원자적 교체 제거
 */
export function createPreVeil({ env, layer, getProposal, measureRects, sortPids, onViewportEvent, onUserEdit }) {
  const entries = new Map();   // pid → { pid, kind, pageRects, els }
  const pending = new Set();   // 측정 대기 중인 pid
  let gen = 0;
  let container = null;
  let hookedDoc = null;
  let unsubs = [];
  let resizeObs = null;
  let relayoutRaf = 0;
  let bgRunning = false;
  let bgQueue = [];
  let remeasuring = false;

  const hasWork = () => entries.size > 0 || pending.size > 0;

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
      sub('viewport-scroll', () => { if (hasWork()) onViewportEvent?.('scroll'); });
      sub('document-layout-refreshed', () => {
        const cur = env();
        if (cur && hasWork()) remeasureAll(cur).catch(() => {});
      });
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

  function mountEntry(v, pid, kind, pageRects, eng) {
    if (!pageRects.length) return;
    const prev = entries.get(pid);
    if (prev) for (const el of prev.els) { try { el.remove(); } catch { /* 없음 */ } }
    const box = ensureContainer(v);
    const live = fromPageSpaceRects(pageRects, eng);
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

  async function measureAndMount(v, pid, myGen) {
    if (myGen !== gen || !pending.has(pid)) return;
    const p = getProposal(pid);
    if (!p || p.status !== 'applied' || p.type === 'toc') { pending.delete(pid); return; }
    if ((p.type || 'replace') === 'insert' && !String(p.text || '').trim()) { pending.delete(pid); return; }
    const eng0 = engineSnapshot(v);
    let abs = await measureRects(v, p);
    if (myGen !== gen || !pending.has(pid)) return;
    let v2 = env();
    if (!v2 || v2.doc !== v.doc) { pending.delete(pid); return; }
    let eng = engineSnapshot(v2);
    // 측정 중 배율이나 폭이 바뀌었으면 새 엔진 기준으로 한 번 다시 잰다(레이스 방지)
    if (eng0 && eng && (eng.zoom !== eng0.zoom || eng.cw !== eng0.cw)) {
      abs = await measureRects(v2, p);
      if (myGen !== gen || !pending.has(pid)) return;
      v2 = env();
      if (!v2 || v2.doc !== v.doc) { pending.delete(pid); return; }
      eng = engineSnapshot(v2);
    }
    pending.delete(pid);
    if (!abs?.length) return;
    const pageRects = toPageSpaceRects(abs, eng);
    if (pageRects.length) mountEntry(v2, pid, veilKindOf(p), pageRects, eng);
  }

  async function drainBackground(myGen) {
    if (bgRunning) return;
    bgRunning = true;
    try {
      while (bgQueue.length && myGen === gen) {
        const sliceStart = performance.now();
        while (bgQueue.length && myGen === gen && performance.now() - sliceStart < 10) {
          const pid = bgQueue.shift();
          if (!pending.has(pid)) continue;
          const v = env();
          if (!v) return;
          await measureAndMount(v, pid, myGen);
        }
        if (bgQueue.length && myGen === gen) await new Promise((r) => requestAnimationFrame(r));
      }
    } finally {
      bgRunning = false;
      if (bgQueue.length && myGen === gen) drainBackground(myGen).catch(() => {});
    }
  }

  /**
   * 화면 밖 대기 제안들을 양방향(기준 인덱스에서 아래·위 교대)으로 사전 가리기.
   * immediateCount 개는 즉시 가리고 반환(thaw 전 인접 페이지 0프레임 보호), 나머지는 rAF 청크로 백그라운드 처리.
   */
  async function prime(v, pids, { anchorIndex = 0, immediateCount = 16 } = {}) {
    if (!v || !Array.isArray(pids) || !pids.length) return;
    const fresh = [];
    for (const raw of pids) {
      const pid = Number(raw);
      if (!Number.isFinite(pid) || entries.has(pid) || pending.has(pid)) continue;
      const p = getProposal(pid);
      if (!p || p.status !== 'applied' || p.type === 'toc') continue;
      if ((p.type || 'replace') === 'insert' && !String(p.text || '').trim()) continue;
      pending.add(pid);
      fresh.push(pid);
    }
    if (!fresh.length) return;
    attachEngine(v);
    const sorted = typeof sortPids === 'function' ? sortPids(fresh) : fresh;
    const ordered = orderByDistance(sorted, anchorIndex);
    const myGen = gen;
    const immediate = ordered.slice(0, immediateCount);
    const rest = ordered.slice(immediateCount);
    for (const pid of immediate) {
      if (myGen !== gen) return;
      const cur = env();
      if (!cur || cur.doc !== v.doc) return;
      await measureAndMount(cur, pid, myGen);
    }
    if (rest.length && myGen === gen) {
      bgQueue.push(...rest);
      drainBackground(myGen).catch(() => {});
    }
  }

  async function remeasureAll(v) {
    if (remeasuring || !v || !entries.size) return;
    remeasuring = true;
    const myGen = gen;
    try {
      const pids = [...entries.keys()];
      for (const pid of pids) {
        if (myGen !== gen || !entries.has(pid)) continue;
        const cur = env();
        if (!cur || cur.doc !== v.doc) return;
        const p = getProposal(pid);
        if (!p || p.status !== 'applied') { clearPid(pid); continue; }
        const abs = await measureRects(cur, p);
        if (myGen !== gen || !entries.has(pid)) continue;
        const cur2 = env();
        if (!cur2 || cur2.doc !== v.doc) return;
        const eng = engineSnapshot(cur2);
        const pageRects = toPageSpaceRects(abs, eng);
        if (pageRects.length) mountEntry(cur2, pid, veilKindOf(p), pageRects, eng);
      }
      onViewportEvent?.('layout');
    } finally {
      remeasuring = false;
    }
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
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    for (const el of entry.els) { try { el.remove(); } catch { /* 없음 */ } }
    if (!hasWork()) detachEngine();
  }

  function clearAll(fade = false) {
    gen++;
    pending.clear();
    bgQueue = [];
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
    has: (pid) => entries.has(Number(pid)) || pending.has(Number(pid)),
    size: () => entries.size,
    pendingSize: () => pending.size,
    debug: () => ({ veiled: [...entries.keys()], pending: [...pending], hooked: !!hookedDoc }),
  };
}
