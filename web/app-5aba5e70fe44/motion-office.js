// [hwpx-cowork] office 문서(PPTX·DOCX·XLSX)의 반영·거절·되돌리기 모션(2026-12-29 사용자 지시 — 'PPT 도 HWPX 처럼 AI 반영 효과').
// HWPX 모션(motion-fx.js)과 같은 테마·강도·선택값(localStorage hwpx.motion*, /api/me/motion)을 쓰고, 틀·덮개·커서·알림표·글자 연출은
// 테마 그리기(motion-themes/<id>/theme.js — createBrush 약속)를 그대로 부른다. 여기에는 PPT 화면에서 자리를 재는 일과 장면 순서만 있다.
//  · 문서 동작에 끼어들지 않는다: genoffice-view.js 의 act() 가 시작·다시 열기·결과만 알리고(기다리지 않는다), 이 파일의 오류·시간 초과는 조용히 걷는다
//  · 자리와 '무엇이 바뀌었나'는 편집기 화면(같은 출처 iframe)의 Konva 장면을 읽어 안다 — 반영 전·후의 슬라이드·요소를 견준다.
//    제안의 종류(요소 고치기·표·insert_document·applyTemplate…)를 따로 가리지 않아 새 op 가 생겨도 그대로 된다. 편집기의 글·모델은 읽기만 한다
//  · 편집기는 새 판을 iframe 다시 만들기로 연다 → 그동안 지금 화면의 사본(정지 화면)을 같은 자리에 덮어 깜빡임을 가리고, 새 화면이 다 그려지면 걷는다
//  · 장면: [고침] 바뀐 요소마다 덮개 → 커서 → 걷기·타이핑 → 초록 끝 표시.  [새 슬라이드 여럿] 첫 장을 크게 드러냄 → 뒤 장을 빠르게 훑으며
//    왼쪽 목록에 차례로 나타남(여섯 장까지 — 장 수에 비례해 늘지 않는다) → '반영됨' 알림표
import { motionStyle, hookTop, topLayer, pointerOrigin } from './motion-fx.js';
import { AI_RGB, FADE, clamp, pad, play, tr, union, wait } from './motion-themes/geometry.js';
import { FRAME_CSS, createBrush, durOf } from './motion-themes/basic/theme.js';
import { activeTheme, activeOptions, resolveTheme, decorate, scaleMs } from './motion-themes/runtime.js';
import { graphemes, prepareTextTransition, sameVisualLine, typingFromFinal } from './motion-themes/text-transition.js';

const OPEN_WAIT = 12000;    // 새 화면이 이 안에 그려지지 않으면 효과 없이 걷는다
const SCENE_MAX = 20000;    // 장면 하나가 이보다 오래 남으면 지운다
const UNIT_MAX = 12;        // 한 슬라이드에서 따로 그리는 요소 수(HWPX 의 한 화면 상한과 같다)
const CURSORS = 3;          // 요소마다 붙는 커서는 셋까지 — 나머지는 덮개만 걷는다
const TOUR_MAX = 6;         // 크게 훑는 뒤 장의 수
const TYPE_MAX = 160;       // 이보다 긴 글은 타이핑 대신 줄 덮개를 걷는다
const FLOW_WHOLE = 0.6;     // 요소의 이만큼이 바뀌면 슬라이드 전체가 바뀐 것으로 본다

const LAYER_CSS = `
.cowork-fx.mo-layer { position:absolute; left:0; top:0; width:100%; height:100%; pointer-events:none; z-index:40; line-height:normal; direction:ltr; }
.mo-patch { position:absolute; display:block; pointer-events:none; }
.cowork-fx .cfx-g > .mo-cover { z-index:5; }
.mo-cover > canvas { position:absolute; left:0; top:0; width:100%; height:100%; display:block; }
.mo-cover > .mo-tint { position:absolute; inset:0; background:inherit; }
.mo-page { position:absolute; overflow:hidden; z-index:5; background:#fff; box-shadow:0 10px 30px rgba(15,23,42,.26); }
.mo-page > canvas { position:absolute; left:0; top:0; width:100% !important; height:100% !important; display:block; }
.mo-page > .cfx-wash { position:absolute; inset:0; border:0; border-radius:0; -webkit-backdrop-filter:none; backdrop-filter:none; }
.mo-ring { position:absolute; inset:0; pointer-events:none; z-index:3; border-radius:2px; box-shadow:inset 0 0 0 3px rgb(var(--cfx-rgb, ${AI_RGB})); background:rgba(var(--cfx-rgb, ${AI_RGB}), .14); opacity:0; }
.mo-ring.mo-done { box-shadow:inset 0 0 0 3px var(--cfx-done, #2b8a3e); background:rgba(43,138,62,.1); }
`;

if (typeof document !== 'undefined') hookTop();   // 누른 [반영] 단추를 커서의 출발점으로 기억한다

// ── 편집기 화면 읽기 ──
// 문서 탭은 가려져도 iframe 이 살아 있게 visibility·inert 로 숨긴다(.office-document.parked) — 상자 유무만 보면 보이는 것으로 안다
const shows = (el) => !!el && el.isConnected && el.getClientRects().length > 0 && !el.closest('.office-document.parked') && getComputedStyle(el).visibility !== 'hidden';
/** 슬라이드 편집기 화면. 아직 그려지지 않았으면 null */
function slidesView(frame) {
  try {
    const doc = frame?.contentDocument, K = frame?.contentWindow?.Konva;
    const zoomBox = doc?.querySelector('.stage-zoom-box'), wrap = doc?.querySelector('.stage-wrap');
    if (!K?.stages || !zoomBox || !wrap) return null;
    const main = K.stages.find((s) => { const c = s.container(); return c?.isConnected && zoomBox.contains(c); });
    if (!main) return null;
    const thumbs = [...doc.querySelectorAll('.slide-list .thumb[data-index]')].map((el) => ({
      el, index: Number(el.dataset.index), active: el.classList.contains('active'),
      stage: K.stages.find((s) => { const c = s.container(); return c?.isConnected && el.contains(c); }) || null,
    }));
    return { frame, doc, zoomBox, wrap, main, thumbs, count: thumbs.length, current: thumbs.find((t) => t.active)?.index ?? 0 };
  } catch { return null; }
}
const kids = (n) => (typeof n.getChildren === 'function' ? [...n.getChildren()] : []);
const RECT = { skipShadow: true };
/**
 * Konva 장면 → { bg(슬라이드 사각형, stage px), units[{id, at, sig, shape, text, words, rect}], base(바탕 표식), sig }.
 * 큰 화면과 목록 그림이 같은 꼴이다: 맨 앞의 도형 = 종이·바탕, 그 뒤 = 요소(차례가 곧 요소의 이름 — 목록 그림에는 id 가 없다). 자리는 슬라이드 크기에 대한 비율로 적어 서로 견준다
 */
function readStage(stage) {
  const layer = stage?.getLayers?.()[0]; if (!layer) return null;
  const all = kids(layer); const paper = all.find((n) => n.name() === 'slide-bg') || (all[0]?.getClassName() === 'Rect' ? all[0] : null); if (!paper) return null;
  const bg = paper.getClientRect({ skipShadow: true, skipStroke: true }); if (!(bg.width > 1 && bg.height > 1)) return null;
  const q = (v, size) => Math.round((v / size) * 400);
  const at = (r) => [q(r.x - bg.x, bg.width), q(r.y - bg.y, bg.height), q(r.width, bg.width), q(r.height, bg.height)].join(',');
  function describe(node) {
    const shape = [], full = [], words = []; let filled = false, picture = false;
    (function walk(n) {
      if (n.visible && !n.visible()) return;
      const inner = kids(n);
      if (inner.length || n.getClassName() === 'Group') { inner.forEach(walk); return; }
      const cls = n.getClassName(); const r = n.getClientRect(RECT);
      if (!(r.width > 0 || r.height > 0)) return;
      const fill = String(n.fill?.() ?? ''), stroke = String(n.stroke?.() ?? '');
      if (cls === 'Text') {
        const text = String(n.text?.() ?? '');
        full.push(`t${at(r)}:${text}:${fill}:${n.fontStyle?.() || ''}`);
        words.push({ node: n, text, r });
        return;
      }
      if (cls === 'Image') { const im = n.image?.(); if (!im) return; picture = true; full.push(`i${at(r)}:${im.naturalWidth || im.width}x${im.naturalHeight || im.height}`); shape.push(full.at(-1)); return; }
      if ((fill && fill !== 'transparent' && !/,\s*0\)$/.test(fill)) || stroke || n.fillPriority?.() !== 'color') filled = true;
      full.push(`${cls}${at(r)}:${fill}:${stroke}`); shape.push(full.at(-1));
    })(node);
    return { sig: full.join('|'), shape: shape.join('|'), words, filled, picture };
  }
  const units = [], base = [], first = all.findIndex((n) => n.getClassName() === 'Group');
  all.forEach((n, at) => {
    const d = describe(n);
    if (first < 0 || at < first) { if (d.sig && !base.includes(d.sig)) base.push(d.sig); return; }   // 큰 화면은 종이를 두 번(그림자·바탕) 그린다
    units.push({ id: `u${at - first}`, at, ...d, text: d.words.map((w) => w.text).join('').trim(), rect: n.getClientRect(RECT) });
  });
  return { stage, layer, bg, units, base: base.join('|'), sig: `${base.join('|')}#${units.map((u) => u.sig).join('#')}` };
}
/** 슬라이드 그림 한 장을 이 문서의 캔버스로(글·요소를 뺀 그림은 장면 사본에서 — 편집기 장면은 그대로) */
function pictureOf(info, width, { without } = {}) {
  const { bg } = info; let layer = info.layer, copy = null;
  if (without) { copy = layer.clone({ listening: false }); without(copy); layer = copy; }
  try { return layer.toCanvas({ x: bg.x, y: bg.y, width: bg.width, height: bg.height, pixelRatio: clamp(width / bg.width, 0.2, 16) }); }
  finally { copy?.destroy(); }
}

/** 반영 전·후 장면을 견준다. 슬라이드 수가 늘었으면 짝 없는 장은 새 슬라이드로, 아니면 차례로 짝지어 고친 슬라이드로 본다 */
export function compareSlides(before, after) {
  const left = new Map(); for (const s of before) if (s.sig != null) left.set(s.sig, (left.get(s.sig) || 0) + 1);
  const fresh = [];
  for (const s of after) { if (s.sig == null) continue; const n = left.get(s.sig) || 0; if (n) left.set(s.sig, n - 1); else fresh.push(s); }
  const gone = []; const seen = new Map(after.reduce((m, s) => (s.sig != null ? m.set(s.sig, (m.get(s.sig) || 0) + 1) : m), new Map()));
  for (const s of before) { if (s.sig == null) continue; const n = seen.get(s.sig) || 0; if (n) seen.set(s.sig, n - 1); else gone.push(s); }
  return fresh.map((s, i) => ({ index: s.index, from: gone[i]?.index ?? null, isNew: gone[i] == null }));
}
/** 한 슬라이드 안의 바뀐 요소(반영 뒤 기준)와 사라진 요소(반영 전 기준) */
export function compareUnits(before, after) {
  const count = (list) => list.reduce((m, u) => m.set(u.sig, (m.get(u.sig) || 0) + 1), new Map());
  const rest = (list, seen) => list.filter((u) => { const n = seen.get(u.sig) || 0; if (n) { seen.set(u.sig, n - 1); return false; } return true; });
  const seen = (u) => u.sig, changed = rest(after.units, count(before.units)).filter(seen), removed = rest(before.units, count(after.units)).filter(seen);
  const whole = before.base !== after.base || (!before.units.length && after.units.length > 1)
    || changed.length > UNIT_MAX || (changed.length > 3 && changed.length / after.units.length > FLOW_WHOLE);
  return { changed, removed, whole };
}
/** 뒤 장에서 크게 훑을 것을 고르게 뽑는다(마지막 장은 꼭) */
export function pickTour(list, max = TOUR_MAX) {
  if (list.length <= max) return [...list];
  return Array.from({ length: max }, (_, i) => list[Math.round((i * (list.length - 1)) / (max - 1))]);
}

/** 편집기 화면의 정지 사본: 문서를 복제한 iframe(스크립트 없음) + 캔버스 그림. 새 화면이 그려질 때까지 같은 자리를 덮는다 */
function freezeFrame(frame) {
  const src = frame.contentDocument; const r = frame.getBoundingClientRect();
  if (!src?.documentElement || !(r.width > 10)) return null;
  const host = document.createElement('iframe'); host.className = 'mo-freeze'; host.setAttribute('aria-hidden', 'true'); host.tabIndex = -1;
  Object.assign(host.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, border: '0', pointerEvents: 'none', zIndex: '8985', background: '#fff' });
  document.body.append(host);
  try {
    const d = host.contentDocument; d.open(); d.write('<!doctype html><html><head></head><body></body></html>'); d.close();
    const root = src.documentElement.cloneNode(true);
    for (const n of root.querySelectorAll('script, iframe, link')) n.remove();
    const css = [];
    for (const sheet of [...src.styleSheets, ...(src.adoptedStyleSheets || [])]) {
      if (sheet.ownerNode && sheet.ownerNode.tagName !== 'LINK') continue;   // <style> 은 이미 복제됐다
      try { css.push([...sheet.cssRules].filter((x) => x.type !== 5).map((x) => x.cssText).join('\n')); } catch { /* 읽을 수 없는 시트 */ }
    }
    const st = document.createElement('style'); st.textContent = css.join('\n'); root.querySelector('head')?.prepend(st);
    d.replaceChild(d.adoptNode(root), d.documentElement);
    const from = src.querySelectorAll('canvas'), to = d.querySelectorAll('canvas');
    from.forEach((cv, i) => { try { if (to[i] && cv.width && cv.height) to[i].getContext('2d').drawImage(cv, 0, 0); } catch { /* 그릴 수 없는 층 */ } });
    for (const sel of ['.slide-list', '.stage-wrap']) { const a = src.querySelector(sel), b = d.querySelector(sel); if (a && b) { b.scrollTop = a.scrollTop; b.scrollLeft = a.scrollLeft; } }
    const areas = src.querySelectorAll('textarea, input'), copies = d.querySelectorAll('textarea, input');
    areas.forEach((a, i) => { if (copies[i]) { if (a.type === 'checkbox') copies[i].checked = a.checked; else if (a.type !== 'file') copies[i].value = a.value; } });
    return host;
  } catch { host.remove(); return null; }
}

const DONE = { apply: '✓ 반영됨', undo: '↶ 되돌림', reject: '✕ 거절됨' };
export const doneText = (kind, slides) => `${DONE[kind] || ''}${slides > 1 && kind !== 'reject' ? ` · 슬라이드 ${slides}장` : ''}`;

function createOfficeMotion(store, frameOf) {
  let scene = null;
  const shownAt = new Map();   // 제안 번호 → 화면에서 보여 준 때

  // ── 장면 하나의 수명: 만든 것은 모두 여기 적고 한꺼번에 치운다 ──
  function open(kind, p, st) {
    close(scene);
    const id = activeTheme(store), asset = resolveTheme(id), opts = activeOptions(store), from = pointerOrigin();
    const sc = {
      kind, p, st, opts, theme: id, pack: asset.ready, loading: asset.loading || null, card: from?.card || null, from: from ? { x: from.x, y: from.y } : null,
      dead: false, sessions: new Set(), anims: new Set(), nodes: new Set(), layer: null, view: null, freeze: null, cursors: 0, before: null, watching: false, raf: 0,
    };
    if (sc.loading) sc.loading.then((pack) => { sc.pack = pack; }).catch(() => {});
    sc.dog = setTimeout(() => close(sc), SCENE_MAX);
    scene = sc; follow(sc);
    return sc;
  }
  function close(sc) {
    if (!sc || sc.dead) return; sc.dead = true;
    clearTimeout(sc.dog); cancelAnimationFrame(sc.raf);
    for (const s of [...sc.sessions]) end(s);
    for (const a of sc.anims) { try { a.cancel(); } catch { /* 없음 */ } }
    for (const n of sc.nodes) { try { n.remove(); } catch { /* 없음 */ } }
    try { sc.layer?.remove(); } catch { /* 없음 */ }
    try { sc.freeze?.remove(); } catch { /* 없음 */ } sc.freeze = null;
    if (sc.url) URL.revokeObjectURL(sc.url);
    if (scene === sc) scene = null;
  }
  /** 화면이 사라지거나(탭 바꿈·닫기) 배율·슬라이드가 바뀌면 치운다. 정지 화면은 편집기 자리를 따라간다 */
  function follow(sc) {
    const tick = () => {
      if (sc.dead) return;
      try {
        const frame = frameOf();
        if (document.hidden || (frame ? !shows(frame) : !sc.freeze)) { close(sc); return; }
        if (sc.view && sc.view.frame !== frame) { close(sc); return; }   // 다른 까닭으로 편집기가 다시 열렸다
        if (sc.freeze && frame) { const r = frame.getBoundingClientRect(); Object.assign(sc.freeze.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }); }
        if (sc.watching && sc.view) {
          const v = sc.view, active = v.doc.querySelector('.slide-list .thumb.active');
          if (Math.abs(v.zoomBox.clientWidth - sc.width) > 1 || (active && Number(active.dataset.index) !== sc.target)) { close(sc); return; }
        }
      } catch { close(sc); return; }
      sc.raf = requestAnimationFrame(tick);
    };
    sc.raf = requestAnimationFrame(tick);
  }
  const animate = (sc, el, frames, opts) => { const a = el.animate(frames, opts); sc.anims.add(a); return a.finished.catch(() => {}); };

  // ── 테마 그리기에 넘기는 자리(HWPX motion-fx.js 의 brushContext 와 같은 약속) ──
  const env = () => (scene?.view && scene.layer?.isConnected ? { frame: scene.view.frame, doc: scene.view.doc, content: scene.layer, box: scene.view.wrap } : null);
  const box = (s, cls, r, tag = 'i') => { const b = s.g.ownerDocument.createElement(tag); b.className = cls; Object.assign(b.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` }); s.g.append(b); return b; };
  const wipe = (s, sel) => { if (s.g) for (const n of [...s.g.querySelectorAll(sel)]) n.remove(); };
  const perLine = (set) => set === 'line' || set === 'list';
  const each = (set, rr) => rr;
  function dropCursor(s) { try { s.cur?.remove(); } catch { /* 없음 */ } s.cur = null; if (s.hasCursor) { s.hasCursor = false; s.scene.cursors--; } }
  function acquireCursor(s) {
    if (s.o2.opts.cursor === 'none' || s.dead || !s.wantCursor || s.scene.cursors >= Math.min(CURSORS, s.o2.opts.cursorCap || CURSORS)) return false;
    s.scene.cursors++; s.hasCursor = true; return true;
  }
  function end(s) {
    if (s.gone) return; s.gone = true; s.dead = true;
    dropCursor(s); try { s.fly?.remove(); } catch { /* 없음 */ } try { s.g?.remove(); } catch { /* 없음 */ }
    s.scene.sessions.delete(s); s.finish();
  }
  const noteShown = (s) => { try { const r = s.scene.layer?.getBoundingClientRect(); if (r?.width) shownAt.set(s.scene.p.pid, performance.now()); } catch { /* 없음 */ } };
  const context = { box, wipe, env, frames: each, shapes: each, perLine, end, noteShown, maybeThaw() {}, dropCursor, topLayer, acquireCursor, decorate };
  const basic = createBrush(context);
  /** 테마 그리기의 오류는 그 자리에서 기본 그리기로 잇는다(motion-fx.js attachBrush 와 같은 규칙) */
  function brushOf(s, pack) {
    s.pack = { id: 'basic' }; s.brush = basic;
    try {
      if (!pack?.create || (pack.matches && !pack.matches(context, s))) return;
      const made = pack.create(context, basic);
      if (!Object.keys(basic).every((k) => typeof made[k] === 'function')) return;
      const wrapped = { ...made };
      for (const k of Object.keys(basic)) {
        if (made[k] === basic[k]) continue;
        const fallback = (...args) => { s.pack = { id: 'basic' }; s.brush = basic; if (s.g) decorate(s.g, s); return basic[k](...args); };
        wrapped[k] = (...args) => { try { const out = made[k](...args); return out?.catch ? out.catch(() => fallback(...args)) : out; } catch { return fallback(...args); } };
      }
      s.pack = pack; s.brush = wrapped;
    } catch { s.pack = { id: 'basic' }; s.brush = basic; }
  }
  /** 자리 하나(또는 줄 여럿)의 묶음. abs = 층 좌표 사각형들 */
  function session(sc, set, abs, { cursor = false, delay = 0 } = {}) {
    let finish; const finished = new Promise((r) => { finish = r; });
    const by = String(sc.p.by || '').replace(/^.*\(([^)]+)\)\s*$/, '$1').trim(), mode = sc.opts.label || 'ai';
    const s = {
      scene: sc, pid: sc.p.pid, kind: sc.kind, p: sc.p, set, rgb: AI_RGB, wantCursor: cursor, generation: 0, range: {}, markX: null,
      label: mode === 'off' ? '' : mode === 'action' ? '반영' : `${by && by.length <= 14 ? by : 'AI'} · 반영`,
      o2: { st: sc.st, opts: sc.opts, from: cursor ? sc.from : null, card: sc.card, delay }, zoom: 1, finished, finish,
      g: null, o: { x: 0, y: 0 }, pre: null, cur: null, fly: null, hasCursor: false, dead: false, gone: false, idle: false, textStage: null,
    };
    brushOf(s, sc.pack);
    s.g = sc.view.doc.createElement('div'); s.g.className = 'cfx-g'; s.g.style.setProperty('--cfx-rgb', s.rgb); decorate(s.g, s);
    s.o = { x: abs[0].x, y: abs[0].y }; s.g.style.transform = `translate(${s.o.x}px,${s.o.y}px)`;
    s.pre = abs.map((r) => ({ x: r.x - s.o.x, y: r.y - s.o.y, w: r.w, h: r.h }));
    sc.layer.append(s.g); sc.sessions.add(s);
    return s;
  }
  /** 슬라이드 위 층을 붙이고, stage 좌표 → 층 좌표 자를 만든다 */
  function mount(sc, view, info) {
    if (!view.doc.getElementById('mo-style')) { const st = view.doc.createElement('style'); st.id = 'mo-style'; st.textContent = FRAME_CSS + LAYER_CSS; view.doc.head.append(st); }
    const layer = view.doc.createElement('div'); layer.className = 'cowork-fx mo-layer'; layer.setAttribute('aria-hidden', 'true');
    view.zoomBox.append(layer);
    const l = layer.getBoundingClientRect(), c = info.stage.content.getBoundingClientRect(), k = c.width / info.stage.width();
    const rect = (r) => ({ x: c.left - l.left + r.x * k, y: c.top - l.top + r.y * k, w: r.width * k, h: r.height * k });
    sc.layer = layer; sc.view = view; sc.rect = rect; sc.k = k; sc.slide = rect(info.bg); sc.info = info; sc.width = view.zoomBox.clientWidth; sc.target = view.current;
    decorate(layer, { pack: sc.pack, o2: { st: sc.st, opts: sc.opts } });
  }
  /** 요소의 자리: 슬라이드 밖으로 나간 부분은 뺀다 */
  function unitRect(sc, u) {
    const r = sc.rect(u.rect), b = sc.slide;
    const x = Math.max(r.x, b.x), y = Math.max(r.y, b.y);
    return { x, y, w: Math.max(4, Math.min(r.x + r.w, b.x + b.w) - x), h: Math.max(4, Math.min(r.y + r.h, b.y + b.h) - y) };
  }
  function linesOf(sc, u) {
    const lines = [];
    for (const w of u.words) { if (!w.text.trim()) continue; const r = sc.rect(w.r); const row = lines.find((l) => sameVisualLine(l[0], r)); if (row) row.push(r); else lines.push([r]); }
    return lines.map(union);
  }
  /** 덮개 안에 반영 전 그림을 깐다 → 덮개가 걷히는 만큼 새 화면이 드러난다 */
  function lining(sc, s, covers, rects) {
    const was = sc.before?.picture; if (!was) return;
    covers.forEach((c, i) => {
      const r = rects[i]; if (!r) return;
      const kx = was.width / sc.slide.w, ky = was.height / sc.slide.h, cv = c.ownerDocument.createElement('canvas');
      cv.width = Math.max(1, Math.round(r.w * kx)); cv.height = Math.max(1, Math.round(r.h * ky));
      cv.getContext('2d').drawImage(was, (r.x + s.o.x - sc.slide.x) * kx, (r.y + s.o.y - sc.slide.y) * ky, r.w * kx, r.h * ky, 0, 0, cv.width, cv.height);
      const tint = c.ownerDocument.createElement('i'); tint.className = 'mo-tint';
      c.classList.add('mo-cover'); c.prepend(cv, tint);
    });
  }

  // ── 글자 연출: 슬라이드의 낱말 자리에서 글자 자리를 재고, 글을 뺀 슬라이드 그림을 가리개로 쓴다(바탕이 그림이어도 자연스럽다) ──
  function glyphsOf(sc, u) {
    const pen = document.createElement('canvas').getContext('2d'), out = [];
    for (const w of u.words) {
      if (Math.abs(w.node.getAbsoluteRotation?.() || 0) > 0.5) return [];
      const r = sc.rect(w.r), parts = graphemes(w.text); if (!parts.length) continue;
      pen.font = `${w.node.fontStyle?.() || 'normal'} ${w.node.fontSize?.() || 16}px ${w.node.fontFamily?.() || 'sans-serif'}`;
      const widths = parts.map((t) => Math.max(0.01, pen.measureText(t).width)), total = widths.reduce((a, b) => a + b, 0);
      let x = r.x;
      // 글꼴에 따라 글자 윗부분이 낱말 상자보다 조금 위로 나온다 → 가리개를 그만큼 올려 잡는다
      parts.forEach((text, i) => { const gw = (widths[i] / total) * r.w; out.push({ text, x, y: r.y - r.h * 0.14, w: gw, h: r.h * 1.18 }); x += gw; });
    }
    return out;
  }
  async function blankText(sc, units) {
    const at = new Set(units.map((u) => u.at));
    const cv = pictureOf(sc.info, Math.min(2200, sc.slide.w * Math.min(2, sc.view.doc.defaultView.devicePixelRatio || 1)), {
      without: (copy) => { kids(copy).forEach((n, i) => { if (at.has(i)) for (const t of n.find?.('Text') || []) t.visible(false); }); },
    });
    const blob = await new Promise((r) => { cv.toBlob(r, 'image/png'); }); if (!blob) return false;
    const url = URL.createObjectURL(blob); const im = new Image(); im.src = url;
    try { await im.decode(); } catch { URL.revokeObjectURL(url); return false; }
    if (sc.dead) { URL.revokeObjectURL(url); return false; }
    sc.url = url; sc.keep = im; return true;
  }
  function stageText(sc, s, u, beforeText, pace = 1) {
    const glyphs = glyphsOf(sc, u); if (!glyphs.length || glyphs.length > TYPE_MAX || !sc.url) return null;
    const b = sc.slide;
    for (const g of glyphs) g.paper = `url("${sc.url}") ${(b.x - g.x).toFixed(2)}px ${(b.y - g.y).toFixed(2)}px / ${b.w.toFixed(2)}px ${b.h.toFixed(2)}px no-repeat`;
    const change = typingFromFinal(beforeText || '', glyphs);
    try { return prepareTextTransition(s.g, change.before, change.glyphs, { origin: s.o, typing: true, morph: false, speed: (sc.opts.speed || 1) * pace, matches: change.matches }); } catch { return null; }
  }
  const wantsTyping = (sc) => sc.st === 'full' && !!sc.opts.typing;

  // ── 새 화면 기다리기 ──
  async function ready(sc, old) {
    const t0 = performance.now(); let last = '', same = 0;
    while (!sc.dead && performance.now() - t0 < OPEN_WAIT) {
      const frame = frameOf();
      const v = frame && frame !== old ? slidesView(frame) : null, info = v ? readStage(v.main) : null;
      if (info) {
        const mark = `${v.count}/${v.current}/${v.thumbs.filter((t) => t.stage).length}/${info.sig}`;
        if (mark === last && ++same >= 2) return { v, info };
        if (mark !== last) { last = mark; same = 0; }
      }
      await wait(45);
    }
    return null;
  }
  async function goTo(sc, old, got, index) {
    if (index == null || index === got.v.current || index < 0 || index >= got.v.count) return got;
    try { await got.v.frame.contentWindow.__genofficeControl({ cmd: 'goto', target: { kind: 'slide', slide: index } }); } catch { return got; }
    await wait(40);
    return (await ready(sc, old)) || got;
  }
  const stagesOf = (v) => v.thumbs.map((t) => { const info = t.stage ? readStage(t.stage) : null; return { index: t.index, info, sig: info ? info.sig : null }; });
  function snapshot(v) {
    const info = readStage(v.main); if (!info) return null;
    let picture = null;
    try {   // 지금 보이는 픽셀 그대로(편집기 화면은 곧 사라지므로 이 문서의 캔버스로 옮긴다)
      const src = info.layer.getNativeCanvasElement(), ratio = src.width / info.stage.width();
      picture = document.createElement('canvas'); picture.width = Math.round(info.bg.width * ratio); picture.height = Math.round(info.bg.height * ratio);
      picture.getContext('2d').drawImage(src, info.bg.x * ratio, info.bg.y * ratio, picture.width, picture.height, 0, 0, picture.width, picture.height);
    } catch { picture = null; }
    return { count: v.count, current: v.current, main: info, slides: stagesOf(v), picture };
  }
  const strip = (t) => String(t || '').replace(/\s+/g, '');
  /** 대기 제안이 그 슬라이드에서 가리키는 요소(제안의 고치기 전 글로 찾는다). 못 찾으면 [] */
  function pointed(texts, info) {
    return texts.length && info ? info.units.filter((u) => { const t = strip(u.text); return t && texts.includes(t); }).slice(0, UNIT_MAX) : [];
  }

  // ── 장면 ──
  /** 판정을 기다리는 틀(누르자마자) — 가리키는 요소. 요소를 적지 않은 제안(문서째 넣기 등)은 슬라이드 전체, 다른 장의 요소면 왼쪽 목록의 그 장 */
  function pending(sc) {
    const v = slidesView(frameOf()); if (!v) return;
    sc.before = snapshot(v); if (!sc.before) return;
    mount(sc, v, sc.before.main);
    const changes = (sc.p.changes || []).filter((c) => c?.type === 'element'), texts = changes.map((c) => strip(c.before)).filter((t) => t.length > 1);
    const units = pointed(texts, sc.before.main), away = !units.length && changes.length > 0 && sc.kind !== 'undo';
    sc.at = session(sc, 'object', units.length ? units.map((u) => unitRect(sc, u)) : [pad(sc.slide, -3)]);
    if (away) { sc.at.away = true; for (const x of sc.before.slides) if (pointed(texts, x.info).length) void ring(sc, v.thumbs.find((t) => t.index === x.index), { hold: 1400, done: false }); }
    else if (sc.kind === 'apply') sc.at.brush.pending(sc.at);
  }
  function chip(sc, text) {
    if (sc.opts.stamp === false || sc.dead) return;
    const frame = frameOf(); if (!frame) return;
    const f = frame.getBoundingClientRect(), b = sc.view?.wrap?.isConnected ? sc.view.wrap.getBoundingClientRect() : { left: 0, top: 0, width: f.width, bottom: f.height };
    const el = document.createElement('div'); el.className = 'cfx-sum'; el.dataset.testid = 'office-fx-chip'; el.textContent = text;
    el.style.left = `${f.left + b.left + b.width / 2}px`; el.style.top = `${f.top + Math.min(b.bottom, f.height) - 58}px`;
    decorate(el, { pack: sc.pack, o2: { st: sc.st, opts: sc.opts } }); topLayer().append(el);
    const up = sc.st === 'reduced' ? 'translate(-50%, 0)' : 'translate(-50%, 8px)';
    // 장면이 끝난 뒤에도 알림표는 제 시간만큼 남는다(HWPX 알림과 같다)
    play(el, [{ opacity: 0, transform: up }, { opacity: 1, transform: 'translate(-50%, 0)', offset: 0.1 }, { opacity: 1, transform: 'translate(-50%, 0)', offset: 0.85 }, { opacity: 0, transform: 'translate(-50%, 0)' }], { duration: 2400, easing: 'linear' }).then(() => el.remove());
    const watch = setInterval(() => { if (!el.isConnected || !shows(frameOf())) { clearInterval(watch); el.remove(); } }, 150);   // 탭을 바꾸면 함께 치운다
  }
  const thaw = (sc, ms = 160) => { const f = sc.freeze; if (!f) return; sc.freeze = null; sc.nodes.add(f); play(f, FADE, { duration: ms, easing: 'ease-out' }).then(() => { f.remove(); sc.nodes.delete(f); }); };
  function ring(sc, thumb, { delay = 0, hold = 260, done = false } = {}) {
    const el = thumb.el.ownerDocument.createElement('i'); el.className = `mo-ring${done ? ' mo-done' : ''}`;
    decorate(el, { pack: sc.pack, o2: { st: sc.st, opts: sc.opts } }); thumb.el.append(el); sc.nodes.add(el);
    return animate(sc, el, [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], { duration: hold, delay, fill: 'both' }).then(() => { el.remove(); sc.nodes.delete(el); });
  }
  /** 새 장은 왼쪽 목록에서 숨겨 두었다가 훑는 때에 맞춰 차례로 나타난다(보이는 연출만 — 목록 자체는 그대로다) */
  function hideThumbs(sc, thumbs) {
    return thumbs.map((t) => { const a = t.el.animate([{ opacity: 0, transform: 'translateX(-14px) scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: scaleMs(300, sc.opts), easing: 'cubic-bezier(.2,.9,.25,1.12)', fill: 'both' }); a.pause(); sc.anims.add(a); return { ...t, a }; });
  }
  async function tour(sc, slides, hidden) {
    const picks = pickTour(slides.filter((x) => x.info));
    const step = picks.length ? durOf(sc.pace, clamp(1750 / picks.length, 270, 480)) : 0, total = Math.max(step * picks.length, hidden.length ? 420 : 0);
    hidden.forEach((t, i) => { setTimeout(() => { if (!sc.dead) { try { t.a.play(); } catch { /* 없음 */ } void ring(sc, t, { hold: scaleMs(620, sc.opts) }); } }, (total * i) / Math.max(1, hidden.length)); });
    if (!hidden.length) picks.forEach((x, i) => { const t = sc.view.thumbs.find((k) => k.index === x.index); if (t) void ring(sc, t, { delay: step * i, hold: scaleMs(760, sc.opts) }); });
    const doc = sc.view.doc, b = sc.slide, pages = [];
    for (const x of picks) {
      if (sc.dead) return;
      const t0 = performance.now(); let cv = x.picture;
      if (!cv) { try { cv = pictureOf(x.info, b.w * Math.min(1.5, doc.defaultView.devicePixelRatio || 1)); } catch { continue; } }
      const page = doc.createElement('div'); page.className = 'mo-page'; Object.assign(page.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
      const veil = doc.createElement('i'); veil.className = 'cfx-wash'; page.append(cv, veil); sc.layer.append(page); pages.push(page);
      const inn = Math.min(step * 0.8, 300);
      void animate(sc, page, [{ opacity: 0, transform: 'translateX(5%) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: inn, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'both' });
      void animate(sc, veil, [{ clipPath: 'inset(0 0 0 0)', opacity: 0.95 }, { clipPath: 'inset(0 0 0 100%)', opacity: 0.6 }], { duration: Math.max(140, step * 0.82), easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'both' });
      await wait(Math.max(30, step - (performance.now() - t0)));
      while (pages.length > 2) pages.shift().remove();
    }
    if (hidden.length && !picks.length) await wait(total);
    if (sc.dead || !pages.length) return;
    const top = pages.pop(); for (const p of pages) p.remove();
    void animate(sc, top, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(1.015)' }], { duration: scaleMs(300, sc.opts), easing: 'ease-in', fill: 'both' }).then(() => top.remove());
  }

  /** 슬라이드 한 장을 통째로 드러낸다: 반영 전 그림이 든 덮개를 커서가 걷고, 제목을 이어 친다 */
  async function revealSlide(sc, title) {
    const s = session(sc, 'block', [sc.slide], { cursor: true }); sc.pace = s;
    const stage = title ? stageText(sc, s, title, '', 1.4) : null;
    const washes = stage ? s.brush.coverText(s, stage.spans, true) : [];
    const covers = s.brush.cover(s, s.pre, true); lining(sc, s, covers, s.pre);
    s.g.append(...washes);   // 큰 덮개 아래에 제목 덮개를 미리 둔다 — 걷힌 자리에 빈 제목이 보이지 않게
    thaw(sc);
    await s.brush.cursorIn(s, s.pre); if (s.dead) return null;
    let at = await s.brush.reveal(s, s.pre, covers); if (s.dead) return null;
    if (stage) {
      s.textStage = stage;
      s.cur?.classList.remove('cfx-flip');
      if (s.cur && at) await play(s.cur, [{ transform: tr(at) }, { transform: tr(stage.start) }], { duration: durOf(s, 220), easing: 'cubic-bezier(.42,0,.22,1)' });
      at = await stage.reveal(s.cur, () => s.brush.peelText(s, washes, stage.spans)); if (s.dead) return null;
    }
    s.brush.cursorOut(s, at || { x: s.pre[0].w, y: s.pre[0].h });
    return s;
  }
  /** 바뀐 요소 하나: 글만 바뀌었으면 줄·타이핑, 그 밖(표·그림·도형)은 요소 덮개 */
  async function revealUnit(sc, u, i, before) {
    const lines = u.words.length ? linesOf(sc, u) : [];
    const was = before?.units.find((b) => b.id === u.id) || null;
    const asText = lines.length > 0 && !u.picture && (was ? was.shape === u.shape && !!was.text : !u.filled);
    const s = session(sc, asText ? (lines.length <= 3 ? 'line' : 'block') : 'object', asText ? (lines.length <= 3 ? lines : [union(lines)]) : [unitRect(sc, u)], { cursor: i < CURSORS });
    const stage = asText && wantsTyping(sc) ? stageText(sc, s, u, was?.text || '') : null;
    let covers;
    if (stage) { s.textStage = stage; covers = s.brush.coverText(s, stage.spans, true); }
    else { covers = s.brush.cover(s, s.pre, true); lining(sc, s, covers, s.pre); }
    return async () => {
      if (i) await wait(durOf(s, Math.min(i, 8) * 110));
      if (s.dead) return;
      await s.brush.cursorIn(s, s.pre); if (s.dead) return;
      const at = stage ? await stage.reveal(s.cur, () => s.brush.peelText(s, covers, stage.spans)) : await s.brush.reveal(s, s.pre, covers);
      if (s.dead) return;
      s.brush.complete(s, s.pre, at);
      await s.finished;
    };
  }

  async function runApply(sc, old, undo) {
    const got0 = await ready(sc, old); if (!got0 || sc.dead) return;
    if (sc.loading) await sc.loading;
    const before = sc.before; if (!before) return;
    // 바뀐 슬라이드 → 보던 장이 바뀌었으면 그 장, 아니면 바뀐 첫 장
    let now = stagesOf(got0.v), diff = compareSlides(before.slides, now);
    const hit = diff.find((x) => x.index === before.current) || diff[0];
    const target = hit ? hit.index : (await fromProposal(sc)) ?? Math.min(before.current, got0.v.count - 1);
    const got = await goTo(sc, old, got0, target); if (sc.dead) return;
    if (got !== got0) { now = stagesOf(got.v); diff = compareSlides(before.slides, now); }
    if (sc.dead) return;
    mount(sc, got.v, got.info); sc.watching = true; sc.pace = { o2: { opts: sc.opts } };
    // 이 장의 바뀐 요소: 같은 크기로 그린 그림끼리 견준다(목록 그림 ↔ 목록 그림, 없으면 큰 화면끼리)
    const pair = diff.find((x) => x.index === target);
    const small = now.find((x) => x.index === target)?.info, was = pair && !pair.isNew ? before.slides.find((x) => x.index === pair.from)?.info : pair ? null : before.slides.find((x) => x.index === target)?.info;
    const change = was && small && small.units.length === got.info.units.length ? compareUnits(was, small) : before.current === target && got.v.count === before.count ? compareUnits(before.main, got.info) : { changed: [], removed: [], whole: true };
    // 목록 그림에서 찾은 요소 → 큰 화면의 같은 요소
    const units = change.changed.map((u) => got.info.units.find((x) => x.id === u.id)).filter(Boolean)
      .sort((a, b) => Math.round((a.rect.y - b.rect.y) / 24) || a.rect.x - b.rect.x);
    if (!pair || pair.from !== before.current) { if (before.current !== target) before.picture = null; }   // 다른 장의 그림은 밑에 깔지 않는다
    const whole = change.whole || !units.length, added = Math.max(0, got.v.count - before.count);
    const others = now.filter((x) => x.index !== target && diff.some((d) => d.index === x.index));
    const total = Math.max(added + diff.filter((x) => !x.isNew).length, diff.length);
    const text = doneText(undo ? 'undo' : 'apply', total);

    if (undo || sc.st === 'reduced') {
      const rects = whole ? [pad(sc.slide, -3)] : units.slice(0, UNIT_MAX).map((u) => unitRect(sc, u));
      if (undo && !change.changed.length && !change.whole && !change.removed.length) { thaw(sc); chip(sc, text); return; }
      const s = session(sc, 'object', rects);
      thaw(sc, sc.st === 'reduced' ? 160 : 320);
      if (undo) { if (total > 1 && got.v.count === before.count) chip(sc, text); await s.brush.undo(s, s.pre); return; }   // 한 장이면 자리의 알림표만
      for (const t of got.v.thumbs) if (diff.some((x) => x.index === t.index)) void ring(sc, t, { hold: scaleMs(1900, sc.opts), done: true });
      await s.brush.office(s, s.pre, text); await s.finished;
      return;
    }
    const fresh = got.v.thumbs.filter((t) => t.index !== target && diff.some((x) => x.index === t.index && x.isNew));
    const hidden = hideThumbs(sc, fresh);
    const title = whole && wantsTyping(sc) ? [...got.info.units].filter((u) => u.text && !u.picture && u.text.length <= 80).sort((a, b) => Math.max(...b.words.map((w) => w.r.height)) - Math.max(...a.words.map((w) => w.r.height)))[0] : null;
    if (wantsTyping(sc)) { try { await blankText(sc, whole ? [title].filter(Boolean) : units); } catch { /* 글자 연출 없이 덮개만 */ } if (sc.dead) return; }
    // 훑을 장의 큰 그림을 정지 화면 뒤에서 미리 만든다(시간을 넘기면 나머지는 그때그때)
    const t0 = performance.now();
    for (const x of pickTour(others.filter((o) => o.info))) { if (performance.now() - t0 > 260) break; try { x.picture = pictureOf(x.info, sc.slide.w * Math.min(1.5, sc.view.doc.defaultView.devicePixelRatio || 1)); } catch { /* 그때 다시 */ } await wait(0); if (sc.dead) return; }

    if (whole) {
      const s = await revealSlide(sc, title); if (!s || sc.dead) return;
      if (others.length || hidden.length) await tour(sc, others, hidden);
      if (sc.dead) return;
      chip(sc, text); s.brush.complete(s, s.pre.map((r) => pad(r, -4)), null);
      await s.finished;
      return;
    }
    const runs = []; for (const [i, u] of units.slice(0, UNIT_MAX).entries()) runs.push(await revealUnit(sc, u, i, before.main.units.length && before.current === target ? before.main : was));
    thaw(sc);
    const thumb = got.v.thumbs.find((t) => t.index === target); if (thumb) void ring(sc, thumb, { hold: scaleMs(1500, sc.opts) });
    const all = Promise.all(runs.map((run) => run()));
    if (others.length || hidden.length) { await all; if (!sc.dead) await tour(sc, others, hidden); if (!sc.dead) chip(sc, text); } else { await wait(scaleMs(900, sc.opts)); chip(sc, text); await all; }
  }
  /** 목록 그림에서 찾지 못한 곳(멀리 있는 슬라이드)은 제안이 적어 둔 슬라이드로 */
  async function fromProposal(sc) {
    const id = (sc.p.changes || []).find((c) => c?.type === 'element' && c.slide != null)?.slide ?? (sc.p.targets || []).find((t) => t?.slide != null)?.slide;
    if (id == null) return null;
    if (/^\d+$/.test(String(id))) return Number(id);
    try { const { api } = await import('./util.js'); const o = await api(`${store.base}/outline`); return o?.slides?.find((s) => s.id === id)?.index ?? null; } catch { return null; }
  }

  async function runReject(sc) {
    const s = sc.at; chip(sc, doneText('reject'));
    if (!s || s.dead || s.away) return;
    if (sc.loading) { await sc.loading; if (s.dead) return; brushOf(s, sc.pack); decorate(s.g, s); }
    const full = sc.st === 'full', boxes = s.brush.rejectPending(s, full);
    await Promise.all([s.brush.reject(s, boxes, full), s.finished]);
  }
  const quietly = (sc, job) => Promise.resolve().then(job).catch((e) => console.warn('[motion] office', e)).finally(() => close(sc));

  /** 시작 → { reopening(), ok(), fail(e) } — 그리지 않을 때 null */
  function start(kind, p) {
    const st = motionStyle(); close(scene);
    if (st === 'off' || document.hidden || !p || !DONE[kind] || !shows(frameOf())) return null;
    if (kind === 'undo') shownAt.delete(p.pid);
    if (kind === 'reject' && activeOptions(store).rejectStyle === 'off') return null;
    const slides = store.s.info?.kind === 'pptx', sc = open(kind, p, st);
    let old = null;
    const safe = (fn) => { try { if (!sc.dead) fn(); } catch (e) { console.warn('[motion] office', e); close(sc); } };
    if (slides) safe(() => pending(sc));
    return {
      /** 편집기 화면이 곧 새 판으로 바뀐다 — 지금 화면을 정지 사본으로 붙잡는다 */
      reopening: () => safe(() => { if (!slides || !sc.before) return; old = frameOf(); sc.freeze = freezeFrame(old); for (const s of [...sc.sessions]) end(s); sc.layer?.remove(); sc.layer = null; sc.view = null; }),
      ok: () => safe(() => {
        if (kind === 'reject' && slides) { void quietly(sc, () => runReject(sc)); return; }
        if (old) { void quietly(sc, () => runApply(sc, old, kind === 'undo')); return; }
        chip(sc, DONE[kind]); close(sc);   // Word·Excel, 또는 판이 그대로인 결정: 알림표만
      }),
      fail: (e) => safe(() => {
        const s = sc.at; if (!s || s.dead) { close(sc); return; }
        const stale = Number(e?.status) === 409;
        void quietly(sc, () => Promise.all([s.brush.stale(s, stale ? '⚠ 409 STALE · 원복됨' : kind === 'undo' ? '⚠ 되돌리지 못함' : kind === 'reject' ? '⚠ 거절하지 못함' : '⚠ 반영하지 못함 · 원복됨'), s.finished]));
      }),
    };
  }
  return {
    start, dispose: () => close(scene), style: motionStyle,
    /** 튜토리얼(web/tutorial.js)이 묻는 것 — HWPX 모션(d.motion)과 같은 뜻 */
    playing: () => !!scene,
    shown: (pid) => { const t = shownAt.get(Number(pid)); return t != null && performance.now() - t < 60000; },
    debug: () => (scene ? { kind: scene.kind, theme: scene.pack.id, st: scene.st, sessions: scene.sessions.size, frozen: !!scene.freeze, target: scene.target } : null),
  };
}

const motions = new WeakMap();   // 문서 store → 모션
/** act() 가 부르는 입구. store.motion 을 달고 시작한다. 어떤 오류도 밖으로 내지 않는다(효과가 없을 뿐) */
export function officeFx(store, frameOf, kind, p) {
  try {
    if (!motions.has(store)) { const m = createOfficeMotion(store, frameOf); motions.set(store, m); store.motion = m; }
    return motions.get(store).start(kind, p);
  } catch (e) { console.warn('[motion] office', e); return null; }
}
