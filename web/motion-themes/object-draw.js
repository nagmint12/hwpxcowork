// 개체(SVG 그림·표·도식 표·차트·래스터 그림) 반영 드로잉 애니메이션 엔진(2026-12-16).
// 3가지 옵션(contract.js OBJECT_STYLES):
//   · flow    — 플로우 드로잉(기본): 화면 중앙에서 확대된 상태로 선·면·글자가 그려지며 제자리로 축소·이동(FLIP)해 안착
//   · inplace — 제자리 드로잉: 목표 자리에서 종이 가리개 위에 곧바로 선·면·글자 드로잉
//   · mask    — 마스킹 벗기기: 기존 테마 덮개(.cfx-wash) 벗겨내기(이 모듈을 쓰지 않고 null 반환)
import { AI_RGB, clamp, wait, play, tr } from './geometry.js';
import { editorServices } from './editor-viewport.js';

export const OBJECT_DRAW_CSS = `
.cfx-obj-paper { position: absolute; background: var(--doc-paper, #ffffff); border-radius: 3px; pointer-events: none; z-index: 3; }
.cfx-obj-outline { position: absolute; border: 2px dashed rgba(var(--cfx-rgb, ${AI_RGB}), .55); background: rgba(var(--cfx-rgb, ${AI_RGB}), .045); border-radius: 5px; pointer-events: none; z-index: 4; }
.cfx-obj-stage { position: absolute; left: 0; top: 0; transform-origin: top left; will-change: transform, opacity; pointer-events: none; z-index: 5; }
.cfx-obj-stage.cfx-obj-flow { background: var(--doc-paper, #fff); box-shadow: 0 0 0 6px var(--doc-paper, #fff); z-index: 9; }
.cfx-obj-flow .cfx-draw-svg.cfx-go .cfx-ad-ink {
  animation: cfx-flow-draw var(--cfx-dur, 550ms) cubic-bezier(.35, 0, .3, 1) var(--cfx-delay, 0ms) both;
}
.cfx-draw-svg { display: block; width: 100%; height: 100%; overflow: visible; }
.cfx-draw-svg .cfx-ad-ink { stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 1; stroke-dashoffset: 1; }
.cfx-draw-svg.cfx-go .cfx-ad-ink { animation: cfx-ad-draw var(--cfx-dur, 460ms) cubic-bezier(.32, 0, .26, 1) var(--cfx-delay, 0ms) forwards; }
.cfx-draw-svg .cfx-ad-dashed,
.cfx-draw-svg .cfx-ad-fill,
.cfx-draw-svg .cfx-ad-text { opacity: 0; }
.cfx-draw-svg.cfx-go .cfx-ad-dashed { animation: cfx-ad-fade var(--cfx-dur, 300ms) ease-out var(--cfx-delay, 0ms) forwards; }
.cfx-draw-svg.cfx-go .cfx-ad-fill { animation: cfx-ad-fade var(--cfx-dur, 300ms) ease-out var(--cfx-delay, 0ms) forwards; }
.cfx-draw-svg.cfx-go .cfx-ad-text { animation: cfx-ad-fade var(--cfx-dur, 220ms) ease-out var(--cfx-delay, 0ms) forwards; }
.cfx-draw-svg .cfx-ad-bar { transform-box: fill-box; transform-origin: bottom center; transform: scaleY(0); opacity: 0; }
.cfx-draw-svg.cfx-go .cfx-ad-bar { animation: cfx-ad-bar var(--cfx-dur, 380ms) cubic-bezier(.22, .85, .28, 1) var(--cfx-delay, 0ms) forwards; }
.cfx-draw-svg .cfx-ad-dot { transform-box: fill-box; transform-origin: center; transform: scale(0); opacity: 0; }
.cfx-draw-svg.cfx-go .cfx-ad-dot { animation: cfx-ad-dot var(--cfx-dur, 240ms) cubic-bezier(.22, 1.35, .36, 1) var(--cfx-delay, 0ms) forwards; }
.cfx-raster-wrap { position: relative; width: 100%; height: 100%; overflow: hidden; border-radius: 4px; background: #f8fafc; }
.cfx-raster-img { display: block; width: 100%; height: 100%; clip-path: inset(0 0 100% 0); }
.cfx-raster-scan { position: absolute; left: 0; right: 0; top: 0; height: 3px; background: linear-gradient(90deg, transparent, rgb(var(--cfx-rgb, ${AI_RGB})), #38bdf8, transparent); box-shadow: 0 0 12px rgba(var(--cfx-rgb, ${AI_RGB}), .75); opacity: 0; }
.cfx-raster-frame { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
@keyframes cfx-ad-draw { to { stroke-dashoffset: 0; } }
/* 둥근 선의 첫 점이 대기 중에 미리 보이지 않게 한다. */
@keyframes cfx-flow-draw { from { visibility: hidden; } to { visibility: visible; stroke-dashoffset: 0; } }
@keyframes cfx-ad-fade { to { opacity: 1; } }
@keyframes cfx-ad-bar { from { transform: scaleY(0); opacity: .25; } to { transform: scaleY(1); opacity: 1; } }
@keyframes cfx-ad-dot { from { transform: scale(0); opacity: 0; } to { transform: scale(1); opacity: 1; } }
`;

const FORBIDDEN_TAGS = new Set([
  'script', 'foreignobject', 'iframe', 'object', 'embed', 'audio', 'video',
  'animate', 'animatetransform', 'animatemotion', 'set', 'handler', 'listener',
]);
const SKIP_CONTAINERS = new Set(['defs', 'clippath', 'mask', 'pattern', 'marker', 'symbol', 'filter']);
const SHAPE_TAGS = new Set(['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse']);
const DEFAULT_SVG_FONT = '"KoPubWorldDotum","KoPubWorld돋움체 Medium","Noto Sans KR","Malgun Gothic",sans-serif';

let seqCounter = 0;

/** SVG 원문에서 위험한 태그·이벤트·외부 참조를 제거한다(문자열 단계 1차 방어 + DOM 단계 2차 방어) */
export function sanitizeSvgText(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  if (/<!DOCTYPE|<!ENTITY/i.test(s)) return '';
  const open = /<svg\b[^>]*>/i.exec(s);
  if (!open || !/<\/svg\s*>/i.test(s)) return '';
  // 스크립트·foreignObject 블록 제거
  s = s.replace(/<(script|foreignObject|iframe|object|embed)\b[\s\S]*?<\/\1\s*>/gi, '');
  s = s.replace(/<(script|foreignObject|iframe|object|embed)\b[^>]*\/\s*>/gi, '');
  return s;
}

/** 같은 직선(수평·수직) 위에서 이어지는 표 테두리 선분들을 하나의 긴 선분으로 병합한다 */
export function mergeCollinearLines(segments, tol = 1.5) {
  const groups = new Map();
  for (const l of segments || []) {
    const x1 = Number(l.x1), y1 = Number(l.y1), x2 = Number(l.x2), y2 = Number(l.y2);
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
    const stroke = String(l.stroke || '#000000').trim();
    const sw = Number(l.sw ?? l.strokeWidth) || 1;
    const dash = String(l.dash || '').trim();
    const horiz = Math.abs(y1 - y2) <= 0.6 && Math.abs(x1 - x2) > 0.5;
    const vert = !horiz && Math.abs(x1 - x2) <= 0.6 && Math.abs(y1 - y2) > 0.5;
    if (!horiz && !vert) {
      const k = `diag:${groups.size}`;
      groups.set(k, { kind: 'diag', x1, y1, x2, y2, stroke, sw, dash });
      continue;
    }
    const axis = horiz ? 'h' : 'v';
    const pos = Math.round((horiz ? (y1 + y2) / 2 : (x1 + x2) / 2) * 2) / 2;
    const a = horiz ? Math.min(x1, x2) : Math.min(y1, y2);
    const b = horiz ? Math.max(x1, x2) : Math.max(y1, y2);
    const key = `${axis}|${Math.round(pos)}|${stroke}|${sw.toFixed(2)}|${dash}`;
    if (!groups.has(key)) groups.set(key, { kind: axis, pos, stroke, sw, dash, list: [] });
    groups.get(key).list.push([a, b, horiz ? y1 : x1]);
  }
  const out = [];
  for (const g of groups.values()) {
    if (g.kind === 'diag') { out.push(g); continue; }
    g.list.sort((u, v) => u[0] - v[0]);
    let cur = null;
    for (const [a, b, p] of g.list) {
      if (cur && a <= cur.b + tol) cur.b = Math.max(cur.b, b);
      else { if (cur) out.push(cur); cur = { kind: g.kind, pos: p, a, b, stroke: g.stroke, sw: g.sw, dash: g.dash }; }
    }
    if (cur) out.push(cur);
  }
  out.sort((u, v) => {
    const uy = u.kind === 'h' ? u.pos : u.kind === 'v' ? u.a : Math.min(u.y1, u.y2);
    const vy = v.kind === 'h' ? v.pos : v.kind === 'v' ? v.a : Math.min(v.y1, v.y2);
    if (Math.abs(uy - vy) > 2) return uy - vy;
    const ux = u.kind === 'v' ? u.pos : u.kind === 'h' ? u.a : Math.min(u.x1, u.x2);
    const vx = v.kind === 'v' ? v.pos : v.kind === 'h' ? v.a : Math.min(v.x1, v.x2);
    return ux - vx;
  });
  return out.map((l) => (
    l.kind === 'h' ? { x1: l.a, y1: l.pos, x2: l.b, y2: l.pos, stroke: l.stroke, sw: l.sw, dash: l.dash }
    : l.kind === 'v' ? { x1: l.pos, y1: l.a, x2: l.pos, y2: l.b, stroke: l.stroke, sw: l.sw, dash: l.dash }
    : { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, stroke: l.stroke, sw: l.sw, dash: l.dash }
  ));
}

function insideDefs(el, root) {
  for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
    if (SKIP_CONTAINERS.has(p.tagName.toLowerCase())) return true;
  }
  return false;
}

function parseStyleProp(el, prop) {
  const attr = el.getAttribute(prop);
  if (attr != null && attr !== '') return attr.trim();
  const st = el.getAttribute('style') || '';
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i').exec(st);
  return m ? m[1].trim() : '';
}

function sanitizeDomSvg(svg, idPrefix) {
  // 1) 위험 요소 제거
  for (const el of [...svg.querySelectorAll('*')]) {
    const tag = el.tagName.toLowerCase();
    if (FORBIDDEN_TAGS.has(tag)) { el.remove(); continue; }
    if (tag === 'style') {
      const css = el.textContent || '';
      if (/@import|url\s*\(\s*['"]?(?:https?:|\/\/|javascript:)|expression\s*\(/i.test(css)) {
        el.textContent = css
          .replace(/@import[^;]*;?/gi, '')
          .replace(/url\s*\(\s*['"]?(?:https?:|\/\/|javascript:)[^)]*\)/gi, 'none')
          .replace(/expression\s*\([^)]*\)/gi, '');
      }
    }
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase();
      const val = a.value || '';
      if (name.startsWith('on')) { el.removeAttribute(a.name); continue; }
      if (name === 'href' || name === 'xlink:href' || name === 'src') {
        if (!val.trim().startsWith('#')) el.removeAttribute(a.name);
        continue;
      }
      if (name === 'style' && /url\s*\(\s*['"]?(?:https?:|\/\/|javascript:)|expression\s*\(/i.test(val)) {
        el.setAttribute(a.name, val.replace(/url\s*\(\s*['"]?(?:https?:|\/\/|javascript:)[^)]*\)/gi, 'none'));
      }
    }
  }
  // 2) ID 격리 (문서 내 다른 SVG·UI ID 와 충돌 방지)
  const idMap = new Map();
  for (const el of svg.querySelectorAll('[id]')) {
    const oldId = el.getAttribute('id');
    if (!oldId) continue;
    const nextId = `${idPrefix}_${oldId}`;
    idMap.set(oldId, nextId);
    el.setAttribute('id', nextId);
  }
  if (idMap.size) {
    const fixRef = (v) => v.replace(/url\(\s*#([^)\s'"]+)\s*\)/g, (m, id) => (idMap.has(id) ? `url(#${idMap.get(id)})` : m));
    for (const el of svg.querySelectorAll('*')) {
      for (const a of [...el.attributes]) {
        const val = a.value;
        if (!val) continue;
        if ((a.name === 'href' || a.name === 'xlink:href') && val.startsWith('#')) {
          const k = val.slice(1);
          if (idMap.has(k)) el.setAttribute(a.name, `#${idMap.get(k)}`);
        } else if (val.includes('url(#')) {
          const next = fixRef(val);
          if (next !== val) el.setAttribute(a.name, next);
        }
      }
    }
  }
}

/**
 * 일반 SVG 문자열을 보안 정화·ID 격리하고 선/면/막대/점/글자 자동 드로잉 속성을 부여한다.
 * → { svg: SVGSVGElement, drawEndMs: number, counts: { inks, fills, bars, dots, texts } } | null
 */
export function prepareAutoDrawSvg(svgMarkup, { speed = 1.3, targetDoc = null, idPrefix = null, maxShapes = 420, detectBars = true, flow = false } = {}) {
  if (typeof DOMParser === 'undefined') return null;
  const clean = sanitizeSvgText(svgMarkup);
  if (!clean) return null;
  const parsed = new DOMParser().parseFromString(clean, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) return null;
  const svg = parsed.documentElement;
  if (!svg || svg.tagName.toLowerCase() !== 'svg') return null;

  const prefix = idPrefix || `cfx${++seqCounter}`;
  sanitizeDomSvg(svg, prefix);

  // viewBox 보강 (width/height 만 있는 SVG 대응)
  if (!svg.getAttribute('viewBox')) {
    const w = parseFloat(svg.getAttribute('width') || '0');
    const h = parseFloat(svg.getAttribute('height') || '0');
    if (w > 0 && h > 0) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  }
  const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const vbW = vb.length === 4 && vb[2] > 0 ? vb[2] : 600;
  const vbH = vb.length === 4 && vb[3] > 0 ? vb[3] : 300;
  if (!svg.getAttribute('font-family')) svg.setAttribute('font-family', DEFAULT_SVG_FONT);

  const inks = [], dashed = [], fills = [], fillOnlyRects = [], dots = [], texts = [];
  const strokes = [], pairs = new Map();
  let shapeCount = 0;

  for (const el of [...svg.querySelectorAll('*')]) {
    if (insideDefs(el, svg)) continue;
    const tag = el.tagName.toLowerCase();
    if (tag === 'text') { texts.push(el); continue; }
    if (!SHAPE_TAGS.has(tag)) continue;
    shapeCount++;
    if (shapeCount > maxShapes) return null;

    const fill = parseStyleProp(el, 'fill').toLowerCase();
    const stroke = parseStyleProp(el, 'stroke').toLowerCase();
    const dash = parseStyleProp(el, 'stroke-dasharray');
    const hasStroke = !!stroke && stroke !== 'none' && stroke !== 'transparent';
    const hasFill = fill !== 'none' && fill !== 'transparent' && (fill !== '' || !hasStroke);

    if (tag === 'circle') {
      const r = parseFloat(el.getAttribute('r') || '0');
      if (r > 0 && r <= Math.max(9, vbW * 0.015)) {
        el.classList.add('cfx-ad-dot');
        dots.push(el);
        continue;
      }
    }

    if (hasStroke && hasFill) {
      const fillClone = el.cloneNode(false);
      fillClone.removeAttribute('id');
      fillClone.setAttribute('stroke', 'none');
      if (fillClone.getAttribute('style')) {
        fillClone.setAttribute('style', fillClone.getAttribute('style').replace(/stroke\s*:[^;]+;?/gi, ''));
      }
      fillClone.classList.add('cfx-ad-fill');
      el.parentNode.insertBefore(fillClone, el);
      fills.push(fillClone);
      if (flow) pairs.set(fillClone, el);
      el.setAttribute('fill', 'none');
      if (el.getAttribute('style')) {
        el.setAttribute('style', el.getAttribute('style').replace(/fill\s*:[^;]+;?/gi, '') + ';fill:none');
      }
    }

    if (hasStroke) {
      if (flow) strokes.push(el);
      if (dash && dash !== 'none') {
        el.classList.add('cfx-ad-dashed');
        dashed.push(el);
      } else {
        el.setAttribute('pathLength', '1');
        el.classList.add('cfx-ad-ink');
        inks.push(el);
      }
    } else if (hasFill) {
      if (tag === 'rect') fillOnlyRects.push(el);
      else { el.classList.add('cfx-ad-fill'); fills.push(el); }
    }
  }

  if (flow) for (const r of fillOnlyRects) {
    const outline = pairedRect(r);
    if (outline) pairs.set(r, outline);
  }
  // 수직 막대그래프 바 자동 감지 (같은 바닥선 y+h 를 공유하는 2개 이상의 세로형 fill-only rect — 표의 넓은 가로 헤더 칸은 제외)
  const bars = [];
  const byBottom = new Map();
  if (detectBars) {
    for (const r of fillOnlyRects) {
      if (pairs.has(r)) continue;
      const w = parseFloat(r.getAttribute('width') || '0');
      const h = parseFloat(r.getAttribute('height') || '0');
      const y = parseFloat(r.getAttribute('y') || '0');
      if (w > 2 && h > 8 && h >= w * 0.55 && w < vbW * 0.25 && h < vbH * 0.9) {
        const bot = Math.round((y + h) / 3) * 3;
        if (!byBottom.has(bot)) byBottom.set(bot, []);
        byBottom.get(bot).push(r);
      }
    }
  }
  const barSet = new Set();
  for (const list of byBottom.values()) {
    if (list.length >= 2) for (const r of list) barSet.add(r);
  }
  for (const r of fillOnlyRects) {
    if (barSet.has(r)) { r.classList.add('cfx-ad-bar'); bars.push(r); }
    else { r.classList.add('cfx-ad-fill'); fills.push(r); }
  }

  if (!inks.length && !fills.length && !bars.length && !dashed.length && !dots.length && !texts.length) return null;

  // 시간 예산 정규화 (speed = 1.3 기본, 0.5~3.0)
  const sp = clamp(Number(speed) || 1.3, 0.5, 3);
  const S = (ms) => Math.max(25, Math.round(ms / sp));

  const drawEndMs = flow
    ? scheduleFlow({ strokes, fills, pairs, bars, dots, texts, vbW, vbH }, S)
    : scheduleInPlace({ inks, dashed, fills, bars, dots, texts }, S);
  svg.classList.add('cfx-draw-svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  const doc = targetDoc || document;
  const imported = doc.importNode ? doc.importNode(svg, true) : svg;
  return {
    svg: imported,
    drawEndMs,
    counts: { inks: inks.length, fills: fills.length, bars: bars.length, dots: dots.length, texts: texts.length },
  };
}


// housing_animation_reflow.html 첫 그림의 1배속 기준. 긴 도식도 착지 직전(2,175ms)까지 완성한다.
function scheduleFlow({ strokes, fills, pairs, bars, dots, texts, vbW = 600, vbH = 300 }, S) {
  let end = 0;
  const starts = new Map();
  const time = (el, at, duration) => {
    const delay = S(at), dur = S(duration);
    el.style.setProperty('--cfx-delay', `${delay}ms`);
    el.style.setProperty('--cfx-dur', `${dur}ms`);
    end = Math.max(end, delay + dur);
  };
  // 산점도·막대차트처럼 점/막대가 주체인 데이터 차트는 배경 영역·축을 초반부터 띄워 빈 상자 구간을 없앤다.
  const isDataPlot = dots.length >= 3 || bars.length >= 2;
  if (isDataPlot) {
    let bgIdx = 0;
    const detailPlot = (i, count, start, span) => start + i * Math.min(180, span / Math.max(1, count - 1));
    strokes.forEach((el, i) => {
      const at = detailPlot(i, strokes.length, 80, 920);
      starts.set(el, at);
      time(el, at, 460);
    });
    fills.forEach((el, i) => {
      const paired = starts.get(pairs.get(el));
      if (paired != null) { time(el, paired + 140, 300); return; }
      const rw = parseFloat(el.getAttribute('width') || '0');
      const rh = parseFloat(el.getAttribute('height') || '0');
      if (el.localName === 'rect' && rw >= vbW * 0.1 && rh >= vbH * 0.25) {
        time(el, 80 + bgIdx++ * 90, 340);
      } else {
        time(el, detailPlot(i, fills.length, 240, 1100), 320);
      }
    });
    bars.forEach((el, i) => time(el, detailPlot(i, bars.length, 240, 1250), 500));
    dots.forEach((el, i) => time(el, detailPlot(i, dots.length, 280, 1300), 280));
    const buckets = Math.min(12, texts.length);
    texts.forEach((el, i) => {
      el.classList.add('cfx-ad-text');
      const b = Math.floor(i * buckets / Math.max(1, texts.length));
      time(el, detailPlot(b, buckets, 320, 1280), 240);
    });
    return end;
  }
  // 도식의 앞쪽 외곽선과 보조선은 겹쳐 그리고, 이름이 붙은 도형부터 차례로 진행한다.
  const contours = [[80, 950], [100, 650]];
  const firstLabel = strokes.findIndex(el => el.nextElementSibling?.localName === 'text');
  const lead = Math.min(contours.length, firstLabel < 0 ? strokes.length : firstLabel);
  const detail = (i, count) => 400 + i * Math.min(230, 1225 / Math.max(1, count - 1));
  strokes.forEach((el, i) => {
    const [at, duration] = i < lead ? contours[i] : [detail(i - lead, strokes.length - lead), 550];
    starts.set(el, at);
    time(el, at, duration);
  });
  fills.forEach((el, i) => {
    const at = starts.get(pairs.get(el));
    if (at != null && at < 400) time(el, 350, 400);
    else time(el, (at ?? detail(i, fills.length)) + 180, 350);
  });
  bars.forEach((el, i) => time(el, detail(i, bars.length), 550));
  dots.forEach((el, i) => time(el, detail(i, dots.length) + 180, 300));
  const buckets = Math.min(12, texts.length);
  texts.forEach((el, i) => {
    el.classList.add('cfx-ad-text');
    const b = Math.floor(i * buckets / texts.length);
    // 한 칸의 글자가 여러 <text>로 나뉘어도 직전 글자의 지연을 누적하지 않는다.
    const prev = el.previousElementSibling;
    const at = prev?.localName === 'rect' ? starts.get(pairs.get(prev) || prev) : undefined;
    time(el, (at ?? detail(b, buckets)) + 300, 240);
  });
  return end;
}

// SVG가 면과 선을 따로 내보낸 사각형도 같은 칸으로 취급한다. 다른 좌표계의 도형은 묶지 않는다.
function pairedRect(el) {
  if (el.localName !== 'rect') return null;
  const attrs = ['x', 'y', 'width', 'transform'];
  const matches = n => n?.localName === 'rect' &&
    (n.classList.contains('cfx-ad-ink') || n.classList.contains('cfx-ad-dashed')) &&
    attrs.every(key => el.getAttribute(key) === n.getAttribute(key));
  const next = el.nextElementSibling, prev = el.previousElementSibling;
  if (matches(next) && el.getAttribute('height') === next.getAttribute('height')) return next;
  // 도형 안의 색 띠도 본체를 그릴 때 함께 채운다.
  if (matches(prev) && Number(el.getAttribute('height')) <= Number(prev.getAttribute('height'))) return prev;
}

/**
 * 문서와 미리보기 모두 최종 위치에서 역산한다. 편집기 안의 같은 레이어에 두면
 * 스크롤·패널 이동 중에도 종이와 도착점이 함께 움직인다.
 */
export function playObjectFlow(stage, viewport, speed, cursor = null, endPt = null, safeArea = null) {
  const dest = stage.getBoundingClientRect();
  const pane = viewport.getBoundingClientRect();
  const baseLeft = pane.left + viewport.clientLeft;
  const baseWidth = viewport.clientWidth || pane.width;
  const height = viewport.clientHeight || pane.height;
  // 오른쪽 메모 레일이 열려 있으면 레일을 피한 가시 종이 영역을 중앙·최대 폭 기준으로 삼는다.
  const areaLeft = safeArea && Number.isFinite(safeArea.left) ? Math.max(baseLeft, safeArea.left) : baseLeft;
  const areaRight = safeArea && Number.isFinite(safeArea.right) ? Math.min(baseLeft + baseWidth, safeArea.right) : baseLeft + baseWidth;
  const width = areaRight - areaLeft >= Math.max(dest.width + 16, 260) ? areaRight - areaLeft : baseWidth;
  const center = areaRight - areaLeft >= Math.max(dest.width + 16, 260) ? areaLeft + width / 2 : baseLeft + baseWidth / 2;
  const scale = Math.min(1.42, Math.max(1, width - 16) / dest.width,
    Math.max(1, height - 48) / (dest.height + 30));
  const top = pane.top + viewport.clientTop;
  const dy = clamp(height - dest.height * scale - 30, 28, 55);
  const x = center - dest.left - dest.width * scale / 2;
  const y = clamp(dest.top + dy, top + 6, top + height - dest.height * scale - 6) - dest.top;
  const start = `translate3d(${x}px,${y}px,0) scale(${scale})`;
  const sp = clamp(Number(speed) || 1.3, 0.5, 3);
  const delay = Math.round(760 / sp), duration = Math.round(1450 / sp);
  const jobs = [play(stage, [{ transform: start }, { transform: 'translate3d(0,0,0) scale(1)' }],
    { delay, duration, fill: 'both', easing: 'cubic-bezier(.22,.75,.22,1)' })];
  if (cursor && endPt) {
    // 반영 커서는 입장과 완료 때만 보이고 중간에는 도형이나 글자를 가리지 않는다.
    const from = cursor.style.transform, to = tr(endPt);
    jobs.push(play(cursor, [
      { transform: from, opacity: 1 }, { transform: from, opacity: 0, offset: .05 },
      { transform: to, opacity: 0, offset: .92 }, { transform: to, opacity: 1 },
    ], { duration: delay + duration, easing: 'linear' }));
  }
  return Promise.all(jobs);
}

function scheduleInPlace({ inks, dashed, fills, bars, dots, texts }, S) {
  const inkBudget = Math.min(820, Math.max(320, inks.length * 54));
  const inkStep = inks.length > 1 ? inkBudget / (inks.length - 1) : 0;
  const inkDur = 460;
  inks.forEach((el, i) => {
    el.style.setProperty('--cfx-delay', `${S(30 + i * inkStep)}ms`);
    el.style.setProperty('--cfx-dur', `${S(inkDur)}ms`);
  });

  const midAt = Math.min(640, 160 + inkBudget * 0.5);
  dashed.forEach((el, i) => {
    const step = Math.min(45, 240 / Math.max(1, dashed.length));
    el.style.setProperty('--cfx-delay', `${S(midAt + i * step)}ms`);
    el.style.setProperty('--cfx-dur', `${S(280)}ms`);
  });

  fills.forEach((el, i) => {
    const step = Math.min(55, 320 / Math.max(1, fills.length));
    el.style.setProperty('--cfx-delay', `${S(130 + i * step)}ms`);
    el.style.setProperty('--cfx-dur', `${S(300)}ms`);
  });

  bars.forEach((el, i) => {
    const step = Math.min(85, 360 / Math.max(1, bars.length));
    el.style.setProperty('--cfx-delay', `${S(190 + i * step)}ms`);
    el.style.setProperty('--cfx-dur', `${S(380)}ms`);
  });

  dots.forEach((el, i) => {
    const step = Math.min(65, 260 / Math.max(1, dots.length));
    el.style.setProperty('--cfx-delay', `${S(midAt + 110 + i * step)}ms`);
    el.style.setProperty('--cfx-dur', `${S(240)}ms`);
  });

  // 텍스트: 12개 버킷으로 양자화해 글자가 수백 개여도 애니메이션 부하 최소화
  const textStart = midAt + 90;
  const textSpan = Math.min(380, Math.max(120, texts.length * 16));
  const buckets = Math.min(12, Math.max(1, texts.length));
  texts.forEach((el, i) => {
    el.classList.add('cfx-ad-text');
    const b = Math.floor((i * buckets) / Math.max(1, texts.length));
    const d = buckets > 1 ? (b / (buckets - 1)) * textSpan : 0;
    el.style.setProperty('--cfx-delay', `${S(textStart + d)}ms`);
    el.style.setProperty('--cfx-dur', `${S(220)}ms`);
  });
  const inkEnd = inks.length ? 30 + inkBudget + inkDur : 0;
  const fillEnd = fills.length ? 130 + 320 + 300 : 0;
  const barEnd = bars.length ? 190 + 360 + 380 : 0;
  const textEnd = texts.length ? textStart + textSpan + 220 : 0;
  return S(Math.max(580, Math.min(1480, Math.max(inkEnd, fillEnd, barEnd, textEnd))));
}

/**
 * rhwp renderPageSvg(page) 결과에서 특정 개체 바운딩 박스(페이지 좌표) 영역만 추출해
 * 표 테두리 직선 병합 + 배경 + 텍스트 + OLE 차트를 담은 독립 SVG 문자열을 만든다.
 */
export function extractRegionSvg(pageSvgMarkup, box, { pad = 2, maxTexts = 360 } = {}) {
  if (typeof DOMParser === 'undefined' || !pageSvgMarkup || !box || !(box.w > 1) || !(box.h > 1)) return null;
  const parsed = new DOMParser().parseFromString(pageSvgMarkup, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) return null;
  const root = parsed.documentElement;
  if (!root || root.tagName.toLowerCase() !== 'svg') return null;

  const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const pageW = vb.length === 4 ? vb[2] : parseFloat(root.getAttribute('width') || '794');
  const pageH = vb.length === 4 ? vb[3] : parseFloat(root.getAttribute('height') || '1123');
  const x1 = box.x - pad, y1 = box.y - pad, x2 = box.x + box.w + pad, y2 = box.y + box.h + pad;
  const hitRect = (rx, ry, rw, rh) => rx + rw >= x1 && rx <= x2 && ry + rh >= y1 && ry <= y2;
  const hitPt = (px, py) => px >= x1 && px <= x2 && py >= y1 && py <= y2;

  const serializer = new XMLSerializer();
  const defs = [...root.querySelectorAll('defs')].map((d) => serializer.serializeToString(d)).join('');
  const fills = [];
  const rawLines = [];
  const others = [];
  const texts = [];
  const charts = [];
  const seenCharts = new Set();

  for (const chartG of root.querySelectorAll('g.hwp-ole-chart')) {
    const trAttr = chartG.getAttribute('transform') || '';
    const tm = /translate\(\s*([-\d.]+)[\s,]+([-\d.]+)/.exec(trAttr);
    const cx = tm ? parseFloat(tm[1]) : 0, cy = tm ? parseFloat(tm[2]) : 0;
    if (hitRect(cx, cy, box.w, box.h)) {
      seenCharts.add(chartG);
      charts.push(serializer.serializeToString(chartG));
    }
  }

  for (const el of root.querySelectorAll('line, rect, path, ellipse, circle, polygon, polyline, text')) {
    if (insideDefs(el, root)) continue;
    let inChart = false;
    for (const cg of seenCharts) if (cg.contains(el)) { inChart = true; break; }
    if (inChart) continue;

    const tag = el.tagName.toLowerCase();
    if (tag === 'line') {
      const lx1 = parseFloat(el.getAttribute('x1') || '0');
      const ly1 = parseFloat(el.getAttribute('y1') || '0');
      const lx2 = parseFloat(el.getAttribute('x2') || '0');
      const ly2 = parseFloat(el.getAttribute('y2') || '0');
      if (!hitRect(Math.min(lx1, lx2), Math.min(ly1, ly2), Math.abs(lx2 - lx1) + 0.5, Math.abs(ly2 - ly1) + 0.5)) continue;
      rawLines.push({
        x1: lx1, y1: ly1, x2: lx2, y2: ly2,
        stroke: el.getAttribute('stroke') || '#000000',
        sw: parseFloat(el.getAttribute('stroke-width') || '1') || 1,
        dash: el.getAttribute('stroke-dasharray') || '',
      });
    } else if (tag === 'rect') {
      const rx = parseFloat(el.getAttribute('x') || '0');
      const ry = parseFloat(el.getAttribute('y') || '0');
      const rw = parseFloat(el.getAttribute('width') || '0');
      const rh = parseFloat(el.getAttribute('height') || '0');
      // 페이지 전체 흰 배경 사각형은 제외
      if (rw >= pageW * 0.85 && rh >= pageH * 0.85) continue;
      if (!hitRect(rx, ry, rw, rh)) continue;
      fills.push(serializer.serializeToString(el));
    } else if (tag === 'text') {
      const tx = parseFloat(el.getAttribute('x') || '0');
      const ty = parseFloat(el.getAttribute('y') || '0');
      if (!hitPt(tx, ty)) continue;
      if (texts.length < maxTexts) texts.push(serializer.serializeToString(el));
    } else if (tag === 'circle' || tag === 'ellipse') {
      const cx = parseFloat(el.getAttribute('cx') || '0');
      const cy = parseFloat(el.getAttribute('cy') || '0');
      if (!hitPt(cx, cy)) continue;
      others.push(serializer.serializeToString(el));
    } else {
      const d = el.getAttribute('d') || el.getAttribute('points') || '';
      const nums = d.match(/-?\d+(?:\.\d+)?/g);
      if (nums && nums.length >= 2) {
        const px = parseFloat(nums[0]), py = parseFloat(nums[1]);
        if (!hitPt(px, py)) continue;
      }
      others.push(serializer.serializeToString(el));
    }
  }

  const merged = mergeCollinearLines(rawLines);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const lineTags = merged.map((l) => `<line x1="${l.x1.toFixed(2)}" y1="${l.y1.toFixed(2)}" x2="${l.x2.toFixed(2)}" y2="${l.y2.toFixed(2)}" stroke="${esc(l.stroke)}" stroke-width="${l.sw.toFixed(2)}"${l.dash ? ` stroke-dasharray="${esc(l.dash)}"` : ''}/>`);

  if (!lineTags.length && !fills.length && !others.length && !charts.length) return null;
  // viewBox 는 pad 없이 대상 개체의 정확한 좌표를 써야 가로/세로 비율 왜곡 없이 실제 캔버스 자리에 1:1 안착한다
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.x.toFixed(2)} ${box.y.toFixed(2)} ${box.w.toFixed(2)} ${box.h.toFixed(2)}">${defs}${fills.join('')}${lineTags.join('')}${others.join('')}${charts.join('')}${texts.join('')}</svg>`;
}

/** getPageControlLayout 표 셀 목록으로 간결한 격자 SVG 생성 (renderPageSvg 실패 시 2차 폴백) */
export function buildTableSvgFromControl(ctrl) {
  if (!ctrl || !Array.isArray(ctrl.cells) || !ctrl.cells.length || ctrl.cells.length > 160) return null;
  const rawLines = [];
  for (const c of ctrl.cells) {
    const x = Number(c.x), y = Number(c.y), w = Number(c.w), h = Number(c.h);
    if (!(w > 0.5) || !(h > 0.5)) continue;
    rawLines.push(
      { x1: x, y1: y, x2: x + w, y2: y, stroke: '#475569', sw: 1 },
      { x1: x, y1: y + h, x2: x + w, y2: y + h, stroke: '#475569', sw: 1 },
      { x1: x, y1: y, x2: x, y2: y + h, stroke: '#475569', sw: 1 },
      { x1: x + w, y1: y, x2: x + w, y2: y + h, stroke: '#475569', sw: 1 },
    );
  }
  const merged = mergeCollinearLines(rawLines);
  if (!merged.length) return null;
  const lines = merged.map((l) => `<line x1="${l.x1.toFixed(2)}" y1="${l.y1.toFixed(2)}" x2="${l.x2.toFixed(2)}" y2="${l.y2.toFixed(2)}" stroke="${l.stroke}" stroke-width="${l.sw}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${Number(ctrl.x).toFixed(2)} ${Number(ctrl.y).toFixed(2)} ${Number(ctrl.w).toFixed(2)} ${Number(ctrl.h).toFixed(2)}">${lines}</svg>`;
}

/** DOM <table> 요소에서 실제 셀 좌표·색·글자를 그대로 추출해 1:1 일치하는 SVG 문자열 생성 (스튜디오 시연용) */
export function buildTableSvgFromDom(tableEl) {
  if (!tableEl?.getBoundingClientRect) return null;
  const tr0 = tableEl.getBoundingClientRect();
  const W = Math.max(1, tr0.width), H = Math.max(1, tr0.height);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const fills = [], rawLines = [], texts = [];
  for (const cell of tableEl.querySelectorAll('th, td')) {
    const r = cell.getBoundingClientRect();
    const cs = tableEl.ownerDocument.defaultView.getComputedStyle(cell);
    const x = r.left - tr0.left, y = r.top - tr0.top, w = r.width, h = r.height;
    if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'rgb(255, 255, 255)') {
      fills.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${cs.backgroundColor}"/>`);
    }
    rawLines.push(
      { x1: x, y1: y, x2: x + w, y2: y, stroke: cs.borderTopColor || '#94a3b8', sw: parseFloat(cs.borderTopWidth) || 1 },
      { x1: x, y1: y + h, x2: x + w, y2: y + h, stroke: cs.borderBottomColor || '#94a3b8', sw: parseFloat(cs.borderBottomWidth) || 1 },
      { x1: x, y1: y, x2: x, y2: y + h, stroke: cs.borderLeftColor || '#94a3b8', sw: parseFloat(cs.borderLeftWidth) || 1 },
      { x1: x + w, y1: y, x2: x + w, y2: y + h, stroke: cs.borderRightColor || '#94a3b8', sw: parseFloat(cs.borderRightWidth) || 1 },
    );
    const txt = cell.textContent.trim();
    if (txt) {
      const align = cs.textAlign === 'right' ? 'end' : cs.textAlign === 'left' ? 'start' : 'middle';
      const tx = align === 'end' ? x + w - 6 : align === 'start' ? x + 6 : x + w / 2;
      const fs = parseFloat(cs.fontSize) || 11;
      texts.push(`<text x="${tx.toFixed(1)}" y="${(y + h / 2 + fs * 0.35).toFixed(1)}" text-anchor="${align}" font-size="${fs}" font-weight="${cs.fontWeight}" fill="${cs.color}">${esc(txt)}</text>`);
    }
  }
  const merged = mergeCollinearLines(rawLines);
  const lines = merged.map((l) => `<line x1="${l.x1.toFixed(1)}" y1="${l.y1.toFixed(1)}" x2="${l.x2.toFixed(1)}" y2="${l.y2.toFixed(1)}" stroke="${l.stroke}" stroke-width="${l.sw}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W.toFixed(1)} ${H.toFixed(1)}">${fills.join('')}${lines}${texts.join('')}</svg>`;
}

/** 서버 차트 명세(p.figure.chart) → 간결한 벡터 SVG 생성 */
export function buildChartSvgFromSpec(chart, width = 560, height = 260) {
  if (!chart || !Array.isArray(chart.categories) || !Array.isArray(chart.series) || !chart.series.length) return null;
  const W = Math.max(240, Math.round(width)), H = Math.max(140, Math.round(height));
  const cats = chart.categories.slice(0, 20), sers = chart.series.slice(0, 6);
  const vals = sers.flatMap((s) => (s.values || []).filter((v) => Number.isFinite(v)));
  if (!vals.length) return null;
  const maxV = Math.max(1, chart.y_max ?? Math.max(...vals, 0) * 1.12);
  const minV = Math.min(0, chart.y_min ?? Math.min(...vals, 0));
  const span = Math.max(1e-6, maxV - minV);
  const pal = ['#3b82f6', '#7c5cff', '#10b981', '#f59e0b', '#ec4899', '#06b6d4'];
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const L = 48, R = W - 20, T = 26, B = H - 34, pw = R - L, ph = B - T;
  const yOf = (v) => B - ((v - minV) / span) * ph;
  const parts = [
    `<rect x="2" y="2" width="${W - 4}" height="${H - 4}" rx="6" fill="#ffffff" stroke="#dbe3ee" stroke-width="1"/>`,
    `<path d="M${L} ${T} L${L} ${B} L${R} ${B}" fill="none" stroke="#334155" stroke-width="1.6"/>`,
  ];
  for (let i = 1; i <= 3; i++) {
    const gy = T + (ph * i) / 4;
    parts.push(`<line x1="${L}" y1="${gy.toFixed(1)}" x2="${R}" y2="${gy.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="3 3"/>`);
  }
  const n = cats.length, slot = pw / Math.max(1, n);
  if (chart.type === 'line') {
    sers.forEach((s, si) => {
      const col = pal[si % pal.length];
      const pts = [];
      cats.forEach((_, ci) => {
        const v = s.values?.[ci];
        if (Number.isFinite(v)) pts.push([L + slot * (ci + 0.5), yOf(v)]);
      });
      if (pts.length > 1) {
        parts.push(`<path d="M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L')}" fill="none" stroke="${col}" stroke-width="2.6"/>`);
      }
      for (const [x, y] of pts) parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="#ffffff" stroke="${col}" stroke-width="2"/>`);
    });
  } else {
    const gw = slot * 0.72, bw = gw / Math.max(1, sers.length);
    cats.forEach((_, ci) => {
      const x0 = L + slot * ci + (slot - gw) / 2;
      sers.forEach((s, si) => {
        const v = s.values?.[ci];
        if (!Number.isFinite(v)) return;
        const y = yOf(Math.max(minV, v)), h = Math.max(2, B - y);
        parts.push(`<rect x="${(x0 + si * bw + 1).toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(4, bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${pal[si % pal.length]}"/>`);
      });
    });
  }
  cats.forEach((c, ci) => {
    parts.push(`<text x="${(L + slot * (ci + 0.5)).toFixed(1)}" y="${B + 16}" text-anchor="middle" font-size="10" fill="#475569">${esc(String(c).slice(0, 12))}</text>`);
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`;
}

/** 제안의 SVG 원문 첨부(p.figure.svgAid)를 반영 대기 동안 미리 읽어 둔다 */
export function prefetchObjectSvg(d, p) {
  const aid = p?.type === 'figure' && p.figure?.svgAid ? String(p.figure.svgAid) : null;
  if (!aid || typeof d?.attachmentText !== 'function') return null;
  return Promise.resolve()
    .then(() => d.attachmentText({ aid }, 400000))
    .then((res) => (res && typeof res.text === 'string' && /<svg\b/i.test(res.text) ? res.text : null))
    .catch(() => null);
}

// rhwp가 본문 그림을 DOM으로 분리하면 해당 위치의 페이지 캔버스는 투명하다.
// page-renderer의 그림 프레임만 복제해 자르기·회전·필터와 기존 이미지 URL을 유지한다.
function renderedPicture(v, rect) {
  const content = v.content.getBoundingClientRect();
  const left = content.left + rect.x, top = content.top + rect.y;
  let best = null, score = 0.5;
  for (const layer of v.content.querySelectorAll('[data-rhwp-flow-image-page]')) {
    const page = layer.getBoundingClientRect();
    if (page.right <= left || page.bottom <= top || page.left >= left + rect.w || page.top >= top + rect.h) continue;
    for (const frame of layer.children) {
      const r = frame.getBoundingClientRect();
      const w = Math.min(left + rect.w, r.right) - Math.max(left, r.left);
      const h = Math.min(top + rect.h, r.bottom) - Math.max(top, r.top);
      if (w <= 0 || h <= 0 || !frame.querySelector('img')) continue;
      const overlap = w * h / (rect.w * rect.h + r.width * r.height - w * h);
      if (overlap > score) { best = { frame, page }; score = overlap; }
    }
  }
  if (!best) return null;
  const copy = best.frame.cloneNode(true);
  copy.style.left = `${best.page.left - left + parseFloat(best.frame.style.left)}px`;
  copy.style.top = `${best.page.top - top + parseFloat(best.frame.style.top)}px`;
  const wrap = v.doc.createElement('div');
  wrap.style.position = 'relative';
  wrap.append(copy);
  return wrap;
}

/** 편집기 페이지 캔버스에서 대상 사각형의 스냅샷 캔버스를 떠 온다 (래스터 그림용) */
function captureCanvasSnapshot(v, rect) {
  try {
    const content = v.content.getBoundingClientRect();
    const box = v.box.getBoundingClientRect();
    const left = content.left + rect.x, top = content.top + rect.y;
    const width = rect.w, height = rect.h;
    if (!(width > 4 && height > 4)) return null;
    const pages = [...v.content.querySelectorAll('canvas')]
      .filter((cv) => !cv.closest('.cowork-fx'))
      .map((cv) => ({ cv, r: cv.getBoundingClientRect() }))
      .filter(({ cv, r }) => cv.width > 0 && cv.height > 0 && r.width > 0 && r.height > 0 && r.right > left && r.left < left + width && r.bottom > top && r.top < top + height)
      .sort((a, b) => Number(a.cv.style.zIndex) - Number(b.cv.style.zIndex));
    if (!pages.length) return null;
    const density = Math.min(2, v.doc.defaultView.devicePixelRatio || 1, 2048 / width, 2048 / height);
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.ceil(width * density));
    out.height = Math.max(1, Math.ceil(height * density));
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    for (const { cv, r } of pages) {
      const x1 = Math.max(left, r.left), x2 = Math.min(left + width, r.right);
      const y1 = Math.max(top, r.top), y2 = Math.min(top + height, r.bottom);
      if (x2 <= x1 || y2 <= y1) continue;
      ctx.drawImage(
        cv,
        ((x1 - r.left) * cv.width) / r.width,
        ((y1 - r.top) * cv.height) / r.height,
        ((x2 - x1) * cv.width) / r.width,
        ((y2 - y1) * cv.height) / r.height,
        (x1 - left) * density,
        (y1 - top) * density,
        (x2 - x1) * density,
        (y2 - y1) * density,
      );
    }
    return out;
  } catch { return null; }
}

/** 편집기 rhwp WASM에서 표·네이티브 차트의 실제 페이지 조판 SVG 영역을 추출한다 */
function extractFromEditorWasm(v, objRect, p) {
  try {
    const svc = editorServices(v.frame);
    const vm = svc?.getViewportManager(), vs = svc?.getInputHandler()?.virtualScroll;
    const wasm = svc?.wasm;
    const doc = wasm?.borrowDocumentHandle?.();
    if (!vm || !vs || !doc) return null;
    const zoom = Number(vm.getZoom()) || 1;
    const cw = v.content.clientWidth;
    const page = vs.getPageAtPoint(objRect.x + objRect.w / 2, objRect.y + objRect.h / 2);
    if (!(page >= 0)) return null;
    const left = vs.getPageLeftResolved(page, cw), top = vs.getPageOffset(page);
    const pageBox = {
      x: (objRect.x - left) / zoom,
      y: (objRect.y - top) / zoom,
      w: objRect.w / zoom,
      h: objRect.h / zoom,
    };
    // 초대형·분할 표 확인 (셀 160개 초과 또는 여러 페이지에 걸친 표는 드로잉 생략/폴백 판단)
    let matchedCtrl = null;
    if (wasm?.getPageControlLayout) {
      const layout = wasm.getPageControlLayout(page);
      const controls = layout?.controls || [];
      for (const c of controls) {
        if (p.type === 'table' && c.type !== 'table') continue;
        const overlapX = Math.min(c.x + c.w, pageBox.x + pageBox.w) - Math.max(c.x, pageBox.x);
        const overlapY = Math.min(c.y + c.h, pageBox.y + pageBox.h) - Math.max(c.y, pageBox.y);
        if (overlapX > Math.min(c.w, pageBox.w) * 0.5 && overlapY > Math.min(c.h, pageBox.h) * 0.5) {
          matchedCtrl = c;
          break;
        }
      }
      if (matchedCtrl?.type === 'table' && Array.isArray(matchedCtrl.cells) && matchedCtrl.cells.length > 160) {
        return { tooLarge: true };
      }
    }
    const targetBox = matchedCtrl ? { x: matchedCtrl.x, y: matchedCtrl.y, w: matchedCtrl.w, h: matchedCtrl.h } : pageBox;
    if (typeof doc.renderPageSvg === 'function') {
      const pageSvg = doc.renderPageSvg(page);
      const regionSvg = extractRegionSvg(pageSvg, targetBox, { pad: 2 });
      if (regionSvg) return { svg: regionSvg };
    }
    if (matchedCtrl?.type === 'table') {
      const fallback = buildTableSvgFromControl(matchedCtrl);
      if (fallback) return { svg: fallback };
    }
    return null;
  } catch { return null; }
}

function buildRasterDom(targetDoc, source, w, h, speed, flow) {
  const sp = clamp(Number(speed) || 1.3, 0.5, 3);
  const S = (ms) => Math.max(30, Math.round(ms / sp));
  const wrap = targetDoc.createElement('div');
  wrap.className = 'cfx-raster-wrap';
  const img = source.localName === 'canvas' ? targetDoc.createElement('img') : source;
  img.className = 'cfx-raster-img';
  if (img !== source) img.src = source.toDataURL('image/png');
  const scan = targetDoc.createElement('div');
  scan.className = 'cfx-raster-scan';
  const ns = 'http://www.w3.org/2000/svg';
  const frame = targetDoc.createElementNS(ns, 'svg');
  frame.setAttribute('class', 'cfx-raster-frame cfx-draw-svg');
  frame.setAttribute('viewBox', `0 0 ${Math.max(2, Math.round(w))} ${Math.max(2, Math.round(h))}`);
  const r = targetDoc.createElementNS(ns, 'rect');
  r.setAttribute('x', '1.5'); r.setAttribute('y', '1.5');
  r.setAttribute('width', String(Math.max(2, Math.round(w) - 3)));
  r.setAttribute('height', String(Math.max(2, Math.round(h) - 3)));
  r.setAttribute('rx', '4'); r.setAttribute('fill', 'none');
  r.setAttribute('stroke', `rgb(var(--cfx-rgb, ${AI_RGB}))`);
  r.setAttribute('stroke-width', '2.4');
  r.setAttribute('pathLength', '1');
  r.setAttribute('class', 'cfx-ad-ink');
  // 벡터가 없는 그림도 윤곽선과 스캔이 이동에 겹치게 한다.
  const delay = S(flow ? 350 : 180), duration = S(flow ? 1825 : 580);
  r.style.setProperty('--cfx-delay', flow ? `${S(80)}ms` : '0ms');
  r.style.setProperty('--cfx-dur', `${S(flow ? 950 : 420)}ms`);
  frame.append(r);
  wrap.append(img, scan, frame);
  return {
    el: wrap,
    drawEndMs: flow ? delay + duration : S(820),
    start() {
      frame.classList.add('cfx-go');
      play(img, [{ clipPath: 'inset(0 0 100% 0)', filter: 'blur(3px)' }, { clipPath: 'inset(0 0 0% 0)', filter: 'blur(0px)' }], { delay, duration, easing: 'cubic-bezier(.22,.8,.28,1)' });
      play(scan, [{ top: '0%', opacity: 0 }, { top: '4%', opacity: 1, offset: .08 }, { top: '96%', opacity: 1, offset: .92 }, { top: '100%', opacity: 0 }], { delay, duration, easing: 'cubic-bezier(.22,.8,.28,1)' });
    },
  };
}

// 편집기 문서별 동시 플로우 드로잉 수 추적 — 일괄 반영에서도 텍스트 문단 수와 무관하게 화면당 1개 개체는 플로우 유지
const activeFlows = new WeakMap();
const flowCountOf = (doc) => (doc ? activeFlows.get(doc) || 0 : 0);

/** 편집기 가시 영역 중 오른쪽 문서 옆 메모 레일(.railover)을 피한 종이 안전 영역(iframe 좌표)을 구한다 */
function unobstructedPageBounds(v, objRect) {
  try {
    const pane = v.box.getBoundingClientRect();
    let left = pane.left + v.box.clientLeft;
    let right = left + (v.box.clientWidth || pane.width);
    // 실제 대상 페이지 캔버스의 좌우 범위를 참고해 종이 중심 쪽으로 맞춘다
    const content = v.content.getBoundingClientRect();
    const midY = content.top + objRect.y + objRect.h / 2;
    let bestPage = null, bestDist = Infinity;
    for (const cv of v.content.querySelectorAll('canvas')) {
      if (cv.closest('.cowork-fx')) continue;
      const r = cv.getBoundingClientRect();
      if (r.width < 120 || r.height < 120) continue;
      const dist = Math.abs((r.top + r.bottom) / 2 - midY);
      if (dist < bestDist) { bestDist = dist; bestPage = r; }
    }
    if (bestPage) {
      left = Math.max(left, bestPage.left);
      right = Math.min(right, bestPage.right);
    }
    // 바깥 문서 화면에 떠 있는 메모 레일이 편집기 오른쪽을 덮고 있으면 그 왼쪽까지만 안전 영역으로 잡는다
    if (typeof document !== 'undefined' && v.frame) {
      const fRect = v.frame.getBoundingClientRect();
      const area = v.frame.closest?.('.editorarea');
      const rail = area?.querySelector('.railover');
      if (rail && rail.offsetParent !== null) {
        const cards = [...rail.querySelectorAll('.rcard')].filter((c) => c.offsetParent !== null);
        let minRailLeft = Infinity;
        for (const c of cards) {
          const r = c.getBoundingClientRect();
          if (r.width > 20 && r.height > 20 && r.bottom > fRect.top && r.top < fRect.bottom) {
            minRailLeft = Math.min(minRailLeft, r.left);
          }
        }
        if (Number.isFinite(minRailLeft)) {
          const railInIframe = minRailLeft - fRect.left - 12;
          if (railInIframe > left + 260) right = Math.min(right, railInIframe);
        }
      }
    }
    return right > left + 120 ? { left, right } : null;
  } catch { return null; }
}

/**
 * 실제 편집기 반영 시 개체 드로잉 무대 준비(플로우 드로잉 / 제자리 드로잉).
 * style === 'mask' 이거나 대상이 맞지 않으면 null 반환 → 기존 마스킹 덮개 경로 유지.
 */
export async function prepareObjectDrawStage(v, d, s, targetRects, { decorate } = {}) {
  const opts = s?.o2?.opts || {};
  const style = opts.objectStyle || 'flow';
  if (style === 'mask' || s.o2?.st !== 'full' || !v || !s.g || !targetRects?.length) return null;
  const type = s.p?.type || 'replace';
  const eligible = type === 'figure' || type === 'table' || (type === 'table_edit' && (s.p.tableEdit?.ops || []).some((o) => o?.op === 'cell_paragraphs' && (o.paragraphs || []).some((e) => e?.figure)));
  if (!eligible) return null;

  const objAbs = s.objectAbs?.length ? s.objectAbs : targetRects;
  const multiPage = objAbs.length > 1;
  const objRect = objAbs[0];
  if (!objRect || !(objRect.w >= 24) || !(objRect.h >= 18)) return null;

  // 일괄 반영(텍스트+개체 혼합)에서도 화면당 1개 개체는 플로우 드로잉을 유지한다(동시 부유 개체 겹침·다쪽 분할만 제자리로 조정)
  const mode = style === 'flow' && !multiPage && flowCountOf(v.doc) === 0 ? 'flow' : 'inplace';
  let flowReserved = false;
  if (mode === 'flow' && v.doc) {
    activeFlows.set(v.doc, flowCountOf(v.doc) + 1);
    flowReserved = true;
  }
  const releaseFlow = () => {
    if (!flowReserved || !v.doc) return;
    flowReserved = false;
    const next = Math.max(0, flowCountOf(v.doc) - 1);
    if (next) activeFlows.set(v.doc, next);
    else activeFlows.delete(v.doc);
  };
  const speed = clamp(Number(opts.speed) || 1.3, 0.5, 3);
  const S = (ms) => Math.max(30, Math.round(ms / speed));

  // 1) 벡터 SVG 확보: ① SVG 원문 첨부 → ② 서버 차트 명세 → ③ rhwp WASM 표/네이티브 차트 → ④ 래스터 프레임 스캔
  let svgText = null;
  if (s.svgPromise) {
    try { svgText = await Promise.race([s.svgPromise, wait(900).then(() => null)]); } catch { svgText = null; }
  }
  if (!svgText && s.p?.figure?.chart) {
    svgText = buildChartSvgFromSpec(s.p.figure.chart, objRect.w, objRect.h);
  }
  if (!svgText && (type === 'table' || s.p?.figure?.nativeChart)) {
    const ext = extractFromEditorWasm(v, objRect, s.p);
    if (ext?.tooLarge) { releaseFlow(); return null; }   // 초대형 표(160칸 초과)는 기존 마스킹으로 안전 폴백
    if (ext?.svg) svgText = ext.svg;
  }

  const hostDoc = v.doc;
  const prepared = svgText ? prepareAutoDrawSvg(svgText, {
    speed, targetDoc: hostDoc, detectBars: type !== 'table', flow: mode === 'flow',
  }) : null;
  let raster = null;
  if (!prepared) {
    const picture = type === 'figure' ? renderedPicture(v, objRect) : null;
    const snap = picture || captureCanvasSnapshot(v, objRect);
    if (!snap) { releaseFlow(); return null; }
    raster = buildRasterDom(hostDoc, snap, objRect.w, objRect.h, speed, mode === 'flow');
  }
  if (s.dead || !s.g?.isConnected) { releaseFlow(); return null; }

  // 2) 실제 캔버스를 가린다. 제자리 드로잉에만 점선 틀을 표시한다.
  const papers = [];
  const outlines = [];
  for (const absR of targetRects) {
    const rel = { x: absR.x - s.o.x, y: absR.y - s.o.y, w: absR.w, h: absR.h };
    const pEl = v.doc.createElement('i');
    pEl.className = 'cfx-obj-paper';
    Object.assign(pEl.style, { left: `${rel.x - 2}px`, top: `${rel.y - 2}px`, width: `${rel.w + 4}px`, height: `${rel.h + 4}px` });
    s.g.append(pEl);
    papers.push(pEl);

    if (mode === 'flow') continue;
    const oEl = v.doc.createElement('i');
    oEl.className = 'cfx-obj-outline';
    Object.assign(oEl.style, { left: `${rel.x - 3}px`, top: `${rel.y - 3}px`, width: `${rel.w + 6}px`, height: `${rel.h + 6}px` });
    s.g.append(oEl);
    outlines.push(oEl);
  }

  // 3) 드로잉 무대 생성
  const stage = hostDoc.createElement('div');
  stage.className = `cfx-obj-stage ${mode === 'flow' ? 'cfx-obj-flow' : 'cfx-obj-inplace'}`;
  stage.dataset.objectStyle = mode;
  stage.style.setProperty('--cfx-rgb', s.rgb || AI_RGB);
  if (decorate) decorate(stage, s);
  stage.append(prepared ? prepared.svg : raster.el);
  // 일괄 반영 시 플로우 무대가 같은 화면의 다른 문단 덮개(.cfx-wash) 아래에 깔리지 않게 그룹 층을 올린다
  const prevGroupZ = mode === 'flow' ? s.g.style.zIndex : null;
  if (mode === 'flow') s.g.style.zIndex = '16';

  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    releaseFlow();
    if (mode === 'flow' && s.g) { try { s.g.style.zIndex = prevGroupZ || ''; } catch { /* 없음 */ } }
    try { stage.remove(); } catch { /* 없음 */ }
    for (const n of [...papers, ...outlines]) { try { n.remove(); } catch { /* 없음 */ } }
  };

  const relObj = { x: objRect.x - s.o.x, y: objRect.y - s.o.y, w: objRect.w, h: objRect.h };
  const endPt = { x: relObj.x + relObj.w, y: relObj.y + relObj.h };

  return {
    mode,
    end: endPt,
    remove,
    async reveal(cursor) {
      if (removed || s.dead) return null;
      const drawMs = prepared ? prepared.drawEndMs : raster.drawEndMs;

      Object.assign(stage.style, {
        left: `${relObj.x}px`, top: `${relObj.y}px`,
        width: `${relObj.w}px`, height: `${relObj.h}px`,
      });
      s.g.append(stage);
      const safeArea = mode === 'flow' ? unobstructedPageBounds(v, objRect) : null;
      const jobs = [wait(drawMs)];
      if (mode === 'flow') jobs.push(playObjectFlow(stage, v.box, speed, cursor, endPt, safeArea));
      else if (cursor) {
        jobs.push(play(cursor, [{ transform: cursor.style.transform || tr({ x: relObj.x, y: relObj.y }) }, { transform: tr(endPt) }], { duration: drawMs, easing: 'ease-in-out' }));
      }
      if (prepared) prepared.svg.classList.add('cfx-go');
      else raster.start();
      await Promise.all(jobs);

      if (removed || s.dead) return null;
      // 도착 크로스페이드: 실제 캔버스 개체 드러내고 무대·가리개 걷기
      // 불투명한 무대 뒤에서 먼저 종이를 걷어 교차하는 두 그림이 흐려지지 않게 한다.
      if (mode === 'flow') for (const paper of papers.splice(0)) paper.remove();
      const fadeDur = S(200);
      await Promise.all([
        play(stage, [{ opacity: 1 }, { opacity: 0 }], { duration: fadeDur, easing: 'ease-out' }),
        ...papers.map((n) => play(n, [{ opacity: 1 }, { opacity: 0 }], { duration: fadeDur, easing: 'ease-out' })),
        ...outlines.map((n) => play(n, [{ opacity: 1 }, { opacity: 0 }], { duration: fadeDur, easing: 'ease-out' })),
      ]);
      remove();
      return endPt;
    },
  };
}
