// 기본 테마(스튜디오 클래식) 및 공통 브러시 엔진. 문서 순서·좌표와 생명 주기는 motion-fx.js 가 소유한다.
import { AI_RGB, clamp, wait, tr, union, pad, play, FADE, travelMs, sweepMs } from '../geometry.js';
import { TEXT_CSS } from '../text-transition.js';
import { OBJECT_DRAW_CSS } from '../object-draw.js';
import { PRE_VEIL_CSS } from '../pre-veil.js';
import { PALETTES, scaleMs } from '../runtime.js';

const CURSOR_CSS = `
.cfx-cur { position: absolute; left: 0; top: 0; will-change: transform; pointer-events: none; filter: drop-shadow(0 3px 6px rgba(15, 23, 42, .28)); z-index: 6; }
.cfx-cur svg { display: block; }
.cfx-pointer-tail { display:none; position:absolute; pointer-events:none; z-index:-1; top:24px; left:11px; width:4px; height:var(--cfx-tail-length,14px); transform-origin:50% 0; transform:rotate(-28deg); border-radius:90% 50% 90% 50%; background:var(--cfx-tail-paint, linear-gradient(180deg, rgba(var(--cfx-rgb, ${AI_RGB}), .8), rgba(var(--cfx-rgb2, var(--cfx-rgb, ${AI_RGB})), .36) 55%, transparent)); }
.cfx-cur[data-fx-trail="1"]:not(.cfx-writing) .cfx-pointer-tail { display:block; }
.cfx-cur[data-fx-trail="1"]:not(.cfx-writing):not(.cfx-flip) .cfx-cur-l { left:25px; }
.cfx-cur[data-fx-cursor="ring"] .cfx-pointer-tail { left:6px; top:11px; }
.cfx-cur .cfx-cur-ring { display:block; box-sizing:border-box; }
.cfx-cur .cfx-click { position:absolute; left:-9px; top:-9px; width:18px; height:18px; box-sizing:border-box; border:1.5px solid var(--cfx-accent,#537bc7); border-radius:50%; }
.cfx-cur .cfx-grid { position:absolute; left:22px; top:24px; z-index:2; display:grid; gap:2px; padding:7px; background:#fff; border:1px solid #a5b5cc; box-shadow:0 3px 10px #29354b33; border-radius:5px; }
.cfx-grid i { width:8px; height:8px; box-sizing:border-box; background:#e5edfa; border:1px solid var(--cfx-accent,#6485ba); border-radius:1px; }
.cfx-grid b { grid-column:1/-1; width:max-content; font:600 10px/1.4 sans-serif; color:#243755; }
.cfx-cur-l { position: absolute; left: 14px; top: 19px; white-space: nowrap; font: 700 11px/1 var(--font, "Pretendard", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif); color: #fff; background: rgb(var(--cfx-rgb, ${AI_RGB})); padding: 4px 8px; border-radius: 6px; box-shadow: 0 3px 10px rgba(var(--cfx-rgb, ${AI_RGB}), .34), inset 0 1px 0 rgba(255,255,255,.26); transition: transform .16s cubic-bezier(.16,1,.3,1); letter-spacing: -.01em; }
.cfx-cur.cfx-flip .cfx-cur-l { transform: translateX(calc(-100% - 22px)); }
.cfx-cur[data-fx-cursor="badge"] .cfx-cur-l { display: inline-flex; align-items: center; gap: 5px; padding: 5px 10px; border-radius: 999px; border: 1px solid rgba(255,255,255,.35); }
.cfx-cur[data-fx-cursor="badge"] .cfx-cur-dot { width: 6px; height: 6px; border-radius: 50%; background: #fff; box-shadow: 0 0 6px #fff; flex: none; }
.cfx-cur[data-fx-cursor="ring"] { filter: drop-shadow(0 2px 6px rgba(var(--cfx-rgb, ${AI_RGB}), .35)); }
.cfx-cur-ring { width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 50%; border: 2px solid rgb(var(--cfx-rgb, ${AI_RGB})); background: rgba(var(--cfx-rgb, ${AI_RGB}), .14); box-shadow: 0 0 0 2px rgba(255,255,255,.82), 0 0 12px rgba(var(--cfx-rgb, ${AI_RGB}), .42); position: relative; }
.cfx-cur-ring::after { content: ""; position: absolute; left: 50%; top: 50%; width: 5px; height: 5px; margin: -2.5px 0 0 -2.5px; border-radius: 50%; background: rgb(var(--cfx-rgb, ${AI_RGB})); }
.cfx-cur[data-fx-cursor="ring"] .cfx-cur-l { left: 12px; top: 10px; }
.cfx-cur[data-fx-trail="0"]::before, .cfx-cur[data-fx-trail="0"]::after { display: none !important; }
.cfx-cur[data-fx-glow="0"]:not(.cfx-writing) { filter: drop-shadow(0 1px 2px rgba(0,0,0,.22)) !important; }
.cfx-cur[data-fx-glow="0"] .cfx-cur-l { box-shadow: 0 1px 3px rgba(0,0,0,.22) !important; }
`;
export const TOP_CSS = `#cowork-fx-fly { position: fixed; left: 0; top: 0; right: 0; bottom: 0; pointer-events: none; overflow: hidden; z-index: 8990; }
.cfx-sum { position: absolute; transform: translate(-50%, 0); padding: 7px 14px; border-radius: 999px; background: rgba(24, 28, 36, .92); color: #fff; font: 700 12px/1.2 var(--font, "Pretendard", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif); white-space: nowrap; box-shadow: 0 6px 20px rgba(15, 23, 42, .32), inset 0 1px 0 rgba(255,255,255,.16); opacity: 0; letter-spacing: -.01em; }${CURSOR_CSS}${OBJECT_DRAW_CSS}`;

export const FRAME_CSS = TEXT_CSS + OBJECT_DRAW_CSS + PRE_VEIL_CSS + `
#scroll-content > .cowork-fx { position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; z-index: 9; }
.cowork-fx .cfx-g { position: absolute; left: 0; top: 0; width: 0; height: 0; }
.cowork-fx .cfx-g > * { position: absolute; box-sizing: border-box; pointer-events: none; }
.cfx-lock { border: 2px dashed rgb(var(--cfx-rgb, ${AI_RGB})); background: rgba(var(--cfx-rgb, ${AI_RGB}), .09); border-radius: 5px; overflow: hidden; animation: cfx-pulse .48s ease-in-out infinite alternate; box-shadow: 0 0 0 1px rgba(var(--cfx-rgb, ${AI_RGB}), .12); }
.cfx-lock.cfx-still, .cfx-lock.cfx-ok, .cfx-lock.cfx-rej, .cfx-lock.cfx-err { animation: none; }
.cfx-lock.cfx-ok { border-style: solid; border-color: var(--cfx-done, #2b8a3e); background: rgba(43, 138, 62, .11); box-shadow: 0 0 0 1px rgba(43, 138, 62, .16); }
.cfx-lock.cfx-rej { border-style: solid; border-color: #e03131; background: rgba(224, 49, 49, .08); }
.cfx-lock.cfx-err { border-style: solid; border-color: #e67700; background: rgba(230, 119, 0, .14); box-shadow: 0 0 0 2px rgba(230, 119, 0, .18); }
@keyframes cfx-pulse { from { opacity: .64; } to { opacity: 1; } }
.cfx-hl { background: rgba(240, 140, 0, .09); border-bottom: 2px dashed #f08c00; transform-origin: 50% 100%; overflow: hidden; border-radius: 2px; }
.cfx-hl.cfx-after { background: none; }
.cfx-strike { position: absolute; display: block; left: 0; right: 0; top: 50%; height: 2px; margin-top: -1px; background: #e03131; transform-origin: 0 50%; transform: scaleX(0); border-radius: 2px; }
.cfx-strike.cfx-on { transform: none; }
.cfx-stamp { padding: 3px 9px; border-radius: 999px; font: 700 11px/1.55 var(--font, "Pretendard", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif); color: #fff; white-space: nowrap; box-shadow: 0 6px 16px rgba(15, 23, 42, .24), inset 0 1px 0 rgba(255,255,255,.22); opacity: 0; z-index: 5; letter-spacing: -.01em; }
.cfx-stamp.cfx-ok { background: var(--cfx-done, #2b8a3e); }
.cfx-stamp.cfx-undo { background: #405476; }
.cfx-stamp.cfx-err { background: linear-gradient(135deg, #e67700, #d9480f); }
.cfx-stamp.cfx-rej { background: linear-gradient(135deg, #e03131, #c92a2a); }
.cfx-wash { background: linear-gradient(108deg, rgba(var(--cfx-rgb, ${AI_RGB}), .44), rgba(var(--cfx-rgb2, var(--cfx-rgb, ${AI_RGB})), .32)); border-bottom: var(--cfx-ul-h, 2px) solid rgb(var(--cfx-rgb, ${AI_RGB})); border-radius: 3px; -webkit-backdrop-filter: blur(5px); backdrop-filter: blur(5px); box-shadow: inset 0 1px 0 rgba(255,255,255,.32); overflow: hidden; }
.cfx-done { border-bottom: var(--cfx-ul-h, 2px) solid var(--cfx-done, #2b8a3e); opacity: 0; }
.cfx-toc-line { background: var(--cfx-accent, rgb(var(--cfx-rgb))); transform-origin: left center; border-radius: 2px; }
.cfx-undo-line { border-bottom: var(--cfx-ul-h, 2px) dashed var(--cfx-accent, rgb(var(--cfx-rgb))); transform-origin: right; }
.cfx-done.cfx-frame { border: 2px solid var(--cfx-done, #2b8a3e); border-radius: 5px; box-shadow: 0 0 10px rgba(43, 138, 62, .16); }
.cfx-mk { width: 16px; height: 16px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; background: var(--cfx-done, #2b8a3e); color: #fff; font: 700 10px/1 system-ui, sans-serif; text-align: center; box-shadow: 0 0 0 1.5px #fff, 0 1px 3px rgba(0, 0, 0, .35); z-index: 4; }
.cfx-gap { background: #e03131; transform-origin: 0 50%; }
.cfx-spark { width: 5px; height: 5px; border-radius: 50%; pointer-events: none; z-index: 5; }
.cfx-g[data-fx-blur="0"] :is(.cfx-wash, .cfx-lock) { -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }
.cfx-g[data-fx-glow="0"] :is(.cfx-lock, .cfx-wash, .cfx-done, .cfx-zen-beam, .cfx-marker-edge, .cfx-k-ring, .cfx-spark) { box-shadow: none !important; }
.cfx-g[data-fx-palette]:not([data-fx-palette="theme"]) .cfx-done:not(.cfx-frame) { border-bottom: var(--cfx-ul-h, 2px) solid var(--cfx-done, rgb(var(--cfx-rgb, ${AI_RGB}))); background: none; }
.cfx-g[data-fx-palette]:not([data-fx-palette="theme"]) .cfx-done:not(.cfx-frame)::before { background: linear-gradient(90deg, rgb(var(--cfx-rgb, ${AI_RGB})), var(--cfx-done, rgb(var(--cfx-rgb2, var(--cfx-rgb, ${AI_RGB}))))); }
.cfx-g[data-fx-palette]:not([data-fx-palette="theme"]) .cfx-done.cfx-frame { border-color: var(--cfx-done, rgb(var(--cfx-rgb, ${AI_RGB}))); }
.cfx-g[data-fx-palette]:not([data-fx-palette="theme"]) .cfx-mk,
.cfx-g[data-fx-palette]:not([data-fx-palette="theme"]) .cfx-stamp.cfx-ok { background: linear-gradient(135deg, rgb(var(--cfx-rgb, ${AI_RGB})), var(--cfx-done, rgb(var(--cfx-rgb2, var(--cfx-rgb, ${AI_RGB}))))); }
.cfx-g[data-fx-palette]:not([data-fx-palette="theme"]) .cfx-cur-l,
.cfx-cur[data-fx-palette]:not([data-fx-palette="theme"]) .cfx-cur-l,
.cfx-sum[data-fx-palette]:not([data-fx-palette="theme"]) { background: linear-gradient(125deg, rgb(var(--cfx-rgb, ${AI_RGB})), rgb(var(--cfx-rgb2, var(--cfx-rgb, ${AI_RGB})))); }
/* 글자 모핑·타이핑(레터링 표지가 켜진 묶음)도 대기 틀·덮개는 테마 그대로(2026-11-30 사용자 지시 — 예전에는 밑줄 하나로 줄이고 테마 장식을 숨겼다).
   덮개는 바뀌는 글자 조각만 덮고(cfx-wash-text) 캐럿 바로 앞에서 걷히므로 친 글은 덮지 않는다 — peelTextCovers */
${CURSOR_CSS}`;

const blur = (n, on = true) => (on ? { backdropFilter: `blur(${n}px)`, webkitBackdropFilter: `blur(${n}px)` } : {});
const POP = [{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1.25)', opacity: 1, offset: 0.55 }, { transform: 'scale(1)', opacity: 1 }];
const SHAKE = [{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)', offset: 0.2 }, { transform: 'translateX(6px)', offset: 0.4 }, { transform: 'translateX(-4px)', offset: 0.6 }, { transform: 'translateX(3px)', offset: 0.8 }, { transform: 'translateX(0)' }];

export const durOf = (s, ms) => scaleMs(ms, s?.o2?.opts);

export const THEME_PARTICLES = {
  basic:   { colors: ['#7c5cff', '#2b8a3e', '#60a5fa'], count: 4 },
  prism:   { colors: ['#38bdf8', '#818cf8', '#e879f9', '#ffffff'], count: 8 },
  flow:    { colors: ['#4f8cff', '#9b72f2', '#d96fb5', '#38bdf8'], count: 7 },
  kinetic: { colors: ['#ec4899', '#8b5cf6', '#06b6d4', '#10b981', '#f59e0b'], count: 9 },
  ink:     { colors: ['#1e3a8a', '#d97706', '#f59e0b'], count: 5 },
  zen:     { colors: [], count: 0 },
  marker:  { colors: ['#facc15', '#eab308', '#22c55e', '#f59e0b'], count: 5 },
  silk:    { colors: ['#06b6d4', '#38bdf8', '#818cf8', '#2dd4bf'], count: 6 },
};

// 완료 입자는 포인터 자루가 끝나는 바깥쪽에서 아래로 흩어진다. 타이핑 세로 캐럿 모드에서는 끝 글자 위치에서 바로 터진다.
export function accentPoint(s, point) {
  if (s.textStage && s.o2?.opts?.typing) return point;
  if (!['prism','flow','kinetic','marker','silk'].includes(s.pack?.id)) return point;
  const ring = s.o2?.opts?.cursor === 'ring';
  return { x: point.x + (ring ? 12 : 21), y: point.y + (ring ? 21 : 33) };
}

export function playThemeFinish(s, pt) {
  if (!s?.g || s.dead || s.o2?.st !== 'full' || !pt) return;
  const id = s.pack?.id || 'basic';
  if (id === 'kinetic') {
    const ring = s.g.ownerDocument.createElement('i');
    ring.className = 'cfx-k-ring';
    const accent = accentPoint(s, pt);
    Object.assign(ring.style, { left: `${accent.x - 7}px`, top: `${accent.y - 7}px`, width: '14px', height: '14px' });
    s.g.append(ring);
    play(ring, [{ transform: 'scale(.25)', opacity: 0.9 }, { transform: 'scale(2.1)', opacity: 0 }], { duration: durOf(s, 360), easing: 'cubic-bezier(.16,1,.3,1)' })
      .then(() => { try { ring.remove(); } catch { /* 없음 */ } });
  }
  const spec = THEME_PARTICLES[id] || THEME_PARTICLES.basic;
  if (spec.count > 0) {
    const pal = PALETTES[s.o2?.opts?.palette];
    const colors = pal?.rgb ? [`rgb(${pal.rgb})`, `rgb(${pal.secondary || pal.rgb})`, pal.done || '#10b981'] : spec.colors;
    burstParticles(s, pt, colors, spec.count);
  }
}

// ── 이중 레이어: 글자 모핑·타이핑 위의 테마 덮개(2026-11-30 사용자 지시) ──
// 아래층 글자 가리개(문서 바탕색, text-transition.js)는 글자마다 열리고, 위층 테마 덮개는 spans(바뀌는 글자 조각)만 덮고
// 같은 시계로 앞머리가 캐럿 바로 앞을 지나며 걷힌다. 테마마다 흐림·불투명도·장식(빛줄기·형광펜 끝·리본·광선)·가속은 그 테마 것.
const PEEL_BLUR = { prism: 'blur(8px) saturate(1.42)', flow: 'blur(7px) saturate(1.32)', kinetic: 'blur(5px)', basic: 'blur(5px)', ink: 'blur(4px)', silk: 'blur(3px) saturate(1.18)', zen: 'blur(2px)', marker: 'blur(2px) saturate(1.12)' };
const PEEL_EDGE = { zen: ['cfx-zen-beam', 0.15], marker: ['cfx-marker-edge', 0.2], silk: ['cfx-silk-ribbon', 0.1] };
const PRISM_RAY = [{ transform: 'translateX(-110%) skewX(-22deg)', opacity: 0 }, { transform: 'translateX(40%) skewX(-22deg)', opacity: 0.95, offset: 0.45 }, { transform: 'translateX(240%) skewX(-22deg)', opacity: 0 }];
export function makeTextCovers(s, spans, mk, { instant = false } = {}) {
  return (spans || []).map((sp) => {
    const b = mk('cfx-wash cfx-wash-text', sp);
    if (!instant) play(b, [{ opacity: 0 }, { opacity: 1 }], { duration: durOf(s, 110), easing: 'ease-out' });
    return b;
  });
}
export async function peelTextCovers(s, covers, spans) {
  if (!covers?.length) return;
  const id = s.pack?.id || 'basic', opts = s.o2?.opts || {};
  const morphOnly = !opts.typing;
  const filter = (v) => (opts.blur !== false ? { backdropFilter: v, webkitBackdropFilter: v } : {});
  // 모핑만: 미끄러지는 글자가 덮개 너머로 비쳐 보이게 흐림·불투명도를 낮춘다
  const on = filter(morphOnly ? `blur(${id === 'zen' || id === 'marker' ? 1.5 : 3}px) saturate(1.18)` : (PEEL_BLUR[id] || PEEL_BLUR.basic));
  const off = filter('blur(0px) saturate(1)');
  const startOpacity = morphOnly ? 0.78 : id === 'zen' ? 0.92 : id === 'silk' ? 0.9 : 0.96;
  const easing = id === 'kinetic' ? 'cubic-bezier(.34,1.35,.64,1)' : id === 'ink' ? 'cubic-bezier(.25,.9,.3,1)' : 'cubic-bezier(.16,1,.3,1)';
  const doc = covers[0].ownerDocument;
  const jobs = covers.map((b, i) => {
    const sp = spans[i] || {};
    // 타이핑 조각은 글자 시계 그대로(하한 없음), 모핑 조각은 최소 120ms
    const delay = Math.max(0, Number(sp.delayMs) || 0);
    const duration = sp.typing ? Math.max(1, Number(sp.durMs) || 1) : Math.max(120, Number(sp.durMs) || durOf(s, 420));
    // 조각 첫 글자가 나타나는 순간(offset 0)에 그 글자 오른쪽 끝까지 바로 걷는다 — 지연 동안은 다 덮고(fill both 의 첫 칸 = 0%),
    // 바로 뒤 아주 짧은 칸에서 첫 글자 끝으로(빠뜨리면 첫 글자가 한 박자 덮인 채 나타난다 — 실측 −14px)
    const raw = sp.typing ? (sp.steps || []).filter((st) => st.offset < 0.998) : [];
    // spans 는 첫 글자보다 조금 먼저(PEEL_LEAD) 시작하므로 첫 칸 offset 이 0 보다 크다. 0 이면(조각이 맨 처음에 시작) 아주 짧은 칸으로 바로 첫 글자 끝까지
    const mid = raw.map((st, k) => (k === 0 && st.offset <= 1e-6 ? { ...st, offset: Math.min(0.001, (raw[1]?.offset ?? 0.5) / 2) } : st));
    const time = { duration, delay, easing: sp.typing ? 'linear' : easing, fill: 'both' };
    const edge = PEEL_EDGE[id];
    if (edge) {
      const el = doc.createElement('i'); el.className = edge[0]; b.append(el);
      play(el, mid.length
        ? [{ left: '0%', opacity: 0 }, ...mid.map((st, k) => ({ left: `${st.pct.toFixed(1)}%`, opacity: k ? 0.92 : 0.95, offset: st.offset })), { left: '100%', opacity: edge[1] }]
        : [{ left: '0%', opacity: 0 }, { left: '4%', opacity: 0.95, offset: 0.06 }, { left: '100%', opacity: edge[1] }], time);
    } else if (id === 'prism') {
      const ray = doc.createElement('i'); ray.className = 'cfx-prism-ray'; b.append(ray);
      play(ray, PRISM_RAY, { ...time, easing: 'cubic-bezier(.22,1,.36,1)' });
    }
    if (mid.length) {
      return play(b, [
        { clipPath: 'inset(0 0 0 0%)', opacity: startOpacity, ...on, offset: 0 },
        ...mid.map((st) => ({ clipPath: `inset(0 0 0 ${st.pct.toFixed(1)}%)`, opacity: startOpacity, ...on, offset: st.offset })),
        { clipPath: 'inset(0 0 0 100%)', opacity: 0, ...off, offset: 1 },
      ], time);
    }
    return play(b, [{ clipPath: 'inset(0 0 0 0)', opacity: startOpacity, ...on }, { clipPath: 'inset(0 0 0 100%)', opacity: 0, ...off }], time);
  });
  await Promise.all(jobs);
  for (const n of covers) { try { n.remove(); } catch { /* 없음 */ } }
}

export function burstParticles(s, pt, colors = ['#7c5cff', '#38bdf8', '#2b8a3e', '#f59e0b'], count = 6) {
  const opts = s?.o2?.opts;
  if (!s?.g || s.dead || s.o2?.st !== 'full' || opts?.particles === false) return;
  const doc = s.g.ownerDocument;
  const origin = accentPoint(s, pt);
  for (let i = 0; i < count; i++) {
    const dot = doc.createElement('i');
    dot.className = 'cfx-spark';
    const angle = origin === pt ? (Math.PI * 2 * i) / count + (i % 2 ? 0.28 : -0.18)
      : Math.PI * (.1 + .8 * i / Math.max(1,count-1));
    const dist = 14 + (i % 3) * 8;
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist - 4;
    const sz = 4 + (i % 2) * 2;
    Object.assign(dot.style, {
      left: `${(origin.x - sz / 2).toFixed(1)}px`,
      top: `${(origin.y - sz / 2).toFixed(1)}px`,
      width: `${sz}px`,
      height: `${sz}px`,
      background: colors[i % colors.length],
      boxShadow: opts?.glow === false ? 'none' : `0 0 6px ${colors[i % colors.length]}`,
    });
    s.g.append(dot);
    play(dot, [
      { transform: 'translate3d(0,0,0) scale(1)', opacity: 0.95 },
      { transform: `translate3d(${dx.toFixed(1)}px,${dy.toFixed(1)}px,0) scale(.2)`, opacity: 0 },
    ], { duration: durOf(s, 420 + (i % 3) * 70), easing: 'cubic-bezier(.16,1,.3,1)' }).then(() => {
      try { dot.remove(); } catch { /* 없음 */ }
    });
  }
}

export function makeCursor(doc, rgb, label, opts) {
  const style = opts?.cursor || 'compact';
  const c = doc.createElement('div');
  c.className = 'cfx-cur';
  c.style.setProperty('--cfx-rgb', rgb);
  if (style === 'ring') {
    c.innerHTML = '<span class="cfx-cur-ring"></span>' + (label ? '<span class="cfx-cur-l"></span>' : '');
  } else {
    c.innerHTML = '<svg viewBox="0 0 21 25" width="19" height="23"><path d="M2 1L2 20L7 15L12 24L16 22L11 13L20 12Z" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>' +
      (label ? (style === 'badge' ? '<span class="cfx-cur-l"><i class="cfx-cur-dot"></i><b></b></span>' : '<span class="cfx-cur-l"></span>') : '');
    const p = c.querySelector('path');
    if (p) p.style.fill = `rgb(var(--cfx-rgb, ${rgb}))`;
  }
  if (label) {
    const lbl = style === 'badge' ? c.querySelector('.cfx-cur-l b') : c.querySelector('.cfx-cur-l');
    if (lbl) lbl.textContent = label;
  }
  const tail = doc.createElement('i');
  tail.className = 'cfx-pointer-tail'; tail.setAttribute('aria-hidden','true');
  c.prepend(tail);
  return c;
}

export function createBrush(ctx) {
  const { box, wipe, env, frames, shapes, perLine, end, noteShown, maybeThaw, dropCursor, topLayer, acquireCursor, decorate } = ctx;

  function stamp(s, text, cls, dur = 900) {
    if (!s.g) return;
    if (s.o2?.opts?.stamp === false && cls !== 'cfx-err') return;
    const b = s.g.ownerDocument.createElement('b'); b.className = `cfx-stamp ${cls}`; b.textContent = text;
    let left = 6, top = s.o.y < 26 ? 4 : -18;
    try {
      const v = env();
      if (v) {
        const cl = v.content.getBoundingClientRect(); const bx = v.box.getBoundingClientRect();
        const maxLeft = (bx.right - cl.left) - s.o.x - 140;
        const minLeft = (bx.left - cl.left) - s.o.x + 6;
        left = clamp(left, minLeft, Math.max(minLeft, maxLeft));
      }
    } catch { /* 없음 */ }
    b.style.left = `${left.toFixed(1)}px`; b.style.top = `${top}px`; s.g.append(b);
    play(b, s.o2.st === 'reduced'
      ? [{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }]
      : [{ opacity: 0, transform: 'translateY(6px) scale(.72)' }, { opacity: 1, transform: 'translateY(-4px) scale(1.04)', offset: 0.22 }, { opacity: 1, transform: 'translateY(-8px) scale(1)', offset: 0.75 }, { opacity: 0, transform: 'translateY(-16px) scale(.95)' }],
    { duration: durOf(s, dur), easing: 'cubic-bezier(.16,1,.3,1)' });
  }
  function mark(s, r, pop) {
    if (s.markX == null || !s.g || s.o2?.opts?.stamp === false) return null;
    let mx = s.markX;
    try {
      const v = env();
      if (v) {
        const cl = v.content.getBoundingClientRect(); const bx = v.box.getBoundingClientRect();
        mx = clamp(mx, (bx.left - cl.left) + 4, (bx.right - cl.left) - 20);
      }
    } catch { /* 없음 */ }
    const m = box(s, 'cfx-mk', { x: mx - s.o.x, y: r.y + Math.min(r.h, 52) / 2 - 8, w: 16, h: 16 }); m.textContent = '✓';
    if (pop) play(m, POP, { duration: durOf(s, 260) });
    return m;
  }
  const cover = (s, rr, instant) => {
    const had = !!instant || !!(s.g && s.g.querySelector('.cfx-wash'));
    wipe(s, '.cfx-wash, .cfx-lock');
    return s.brush.coverRects(s, rr).map((r) => {
      const b = box(s, 'cfx-wash', r);
      if (!had) play(b, [{ opacity: 0 }, { opacity: 1 }], { duration: durOf(s, 110), easing: 'ease-out' });
      return b;
    });
  };
  const unfold = (s, rr) => {
    for (const r of frames(s.set, rr).map((x) => pad(x))) {
      const f = box(s, 'cfx-lock cfx-still', r); f.style.transformOrigin = '50% 0';
      play(f, [{ transform: `scaleY(${Math.min(1, Math.max(0.04, 7 / r.h)).toFixed(3)})`, opacity: 1 }, { transform: 'scaleY(1)', opacity: 1, offset: 0.6 }, { transform: 'scaleY(1)', opacity: 0 }], { duration: durOf(s, 480), easing: 'cubic-bezier(.2,.8,.2,1)' })
        .then(() => { try { f.remove(); } catch { /* 없음 */ } });
    }
  };

  function toTop(s, pt) {
    const v = env(); if (!v) return null;
    const c = v.content.getBoundingClientRect(); const f = v.frame.getBoundingClientRect(); const b = v.box.getBoundingClientRect();
    return { x: f.left + clamp(c.left + s.o.x + pt.x, b.left, b.right), y: f.top + clamp(c.top + s.o.y + pt.y, b.top, b.bottom) };
  }
  async function flyTo(s, c, from, pt) {
    const to = toTop(s, pt); if (!to) return;
    const lift = Math.min(38, Math.hypot(to.x-from.x,to.y-from.y)*.12, Math.max(0,Math.min(from.y,to.y)-8));
    const path = Array.from({length:9}, (_, i) => {
      const t = i / 8;
      return { offset:t, transform:tr({x:from.x+(to.x-from.x)*t, y:from.y+(to.y-from.y)*t-4*lift*t*(1-t)}) };
    });
    c.classList.toggle('cfx-flip', to.x > innerWidth - 150);
    await play(c,path,
      {duration:durOf(s,travelMs(from,to)), easing:'cubic-bezier(.42,0,.22,1)'});
    // 비행 중 휠·창 크기 변경으로 도착점이 움직였으면 현재 자리까지 이어 간다.
    const moved = toTop(s,pt);
    if (!s.dead && c.isConnected && moved && Math.hypot(moved.x-to.x,moved.y-to.y)>3)
      await play(c,[{transform:tr(to)},{transform:tr(moved)}],{duration:durOf(s,travelMs(to,moved)),easing:'ease-out'});
  }
  function flip(s, c, x) {
    try {
      const v = env(); if (!v) return;
      const cl = v.content.getBoundingClientRect(); const b = v.box.getBoundingClientRect();
      const edge = Math.min(150, Math.max(96, b.width * 0.42));
      c.classList.toggle('cfx-flip', cl.left + s.o.x + x > b.right - edge);
    } catch { /* 없음 */ }
  }
  const listPoint = (s, r) => ({ x: Math.max(-s.o.x + 6, r.x - Math.min(20, Math.max(8, r.h * 0.9))), y: r.y + r.h / 2 });
  const startPt = (s, set, rr) => set === 'list' ? listPoint(s, rr[0]) : (perLine(set) || set === 'insert' || set === 'remove' ? { x: rr[0].x, y: rr[0].y + rr[0].h * 0.55 } : { x: rr[0].x, y: rr[0].y });

  async function cursorIn(s, rr) {
    if (!s.g || !acquireCursor(s)) return;
    const generation = s.generation;
    const pt = s.textStage?.start || startPt(s, s.set, rr);
    const from = s.o2.from;
    if (from) {
      const c = makeCursor(document, s.rgb, s.label, s.o2.opts); decorate(c, s); s.fly = c; topLayer().append(c); c.style.transform = tr(from);
      const departure = await s.brush.depart(s, c, from);
      if (!s.dead && c.isConnected) await flyTo(s, c, departure, pt);
      c.remove();
      if (generation !== s.generation) return;
      s.fly = null;
      if (s.dead || !s.g || !s.g.isConnected) { dropCursor(s); return; }
    }
    const c2 = makeCursor(s.g.ownerDocument, s.rgb, s.label, s.o2.opts); decorate(c2, s); s.g.append(c2); s.cur = c2; c2.style.transform = tr(pt); flip(s, c2, pt.x);
    if (!from) await play(c2, [{ transform: tr({ x: pt.x - 56, y: pt.y - 32 }), opacity: 0 }, { transform: tr(pt), opacity: 1 }], { duration: durOf(s, 240), easing: 'cubic-bezier(.16,1,.3,1)' });
  }
  function cursorOut(s, endPt) {
    const c = s.cur; if (!c) { dropCursor(s); return; }
    flip(s, c, endPt.x);
    const dest = s.textStage ? endPt : { x: endPt.x + 10, y: endPt.y - 8 };
    play(c, [{ transform: tr(endPt), opacity: 1 }, { transform: tr(dest), opacity: 0 }], { duration: durOf(s, 300), delay: durOf(s, 110), easing: 'ease-out' }).then(() => dropCursor(s));
  }

  // 다시 계산한 차례 항목과 쪽 번호는 계속 읽을 수 있도록 줄 아래만 순서대로 긋는다.
  async function revealList(s, rows) {
    const duration = durOf(s, 440), gap = durOf(s, Math.min(65, 650 / rows.length));
    const lines = rows.map(r => {
      const h = clamp(r.h * 0.09, 1.5, 3.0);
      const off = clamp(r.h * 0.08, 1, 2.5);
      return box(s, 'cfx-toc-line', { x: r.x, y: r.y + r.h + off, w: r.w, h });
    });
    const jobs = lines.map((line, i) => play(line, [{ transform:'scaleX(0)' }, { transform:'scaleX(1)' }],
      { duration, delay:i * gap, easing:'ease-out', fill:'both' }));
    if (s.cur && rows.length > 1) jobs.push(play(s.cur, rows.map(r => ({ transform:tr(listPoint(s, r)) })),
      { duration:duration + (rows.length - 1) * gap, easing:'ease-in-out' }));
    await Promise.all(jobs);
    return listPoint(s, rows.at(-1));
  }

  async function reveal(s, rr, covers) {
    const set = s.set; const c = s.cur; const mid = (r) => r.y + r.h * 0.55;
    const useBlur = s.o2?.opts?.blur !== false;
    const OUT_X = [{ clipPath: 'inset(0 0 0 0)', ...blur(5, useBlur) }, { clipPath: 'inset(0 0 0 100%)', ...blur(0, useBlur) }];
    const OUT_Y = [{ clipPath: 'inset(0 0 0 0)', ...blur(5, useBlur) }, { clipPath: 'inset(100% 0 0 0)', ...blur(0, useBlur) }];
    const mv = (a, b, dur) => {
      if (!c) return null;
      flip(s, c, a.x); setTimeout(() => { if (s.cur === c) flip(s, c, b.x); }, dur * 0.5);
      return play(c, [{ transform: tr(a) }, { transform: tr(b) }], { duration: dur, easing: 'ease-in-out' });
    };
    let endPt;
    if (set === 'line') {
      for (let i = 0; i < covers.length; i++) {
        const r = rr[i]; const dur = durOf(s, sweepMs([r]));
        if (i) {
          const prev = rr[i-1], a = {x:prev.x+prev.w,y:mid(prev)}, b = {x:r.x,y:mid(r)};
          await mv(a,b,durOf(s,travelMs(a,b)));
          if (s.dead) return null;
        }
        await Promise.all([play(covers[i], OUT_X, { duration: dur, easing: 'ease-in-out' }), mv({ x: r.x, y: mid(r) }, { x: r.x + r.w, y: mid(r) }, dur)]);
        if (s.dead) return null;
      }
      const z = rr[rr.length - 1]; endPt = { x: z.x + z.w, y: mid(z) };
    } else if (set === 'list') {
      const each = durOf(s, sweepMs(rr)); const gap = durOf(s, 45); const total = each + gap * (covers.length - 1);
      covers.forEach((b, i) => { play(b, OUT_X, { duration: each, delay: i * gap, easing: 'ease-out', fill: 'both' }); });
      const a = rr[0]; const z = rr[rr.length - 1]; endPt = { x: z.x + z.w, y: mid(z) };
      await Promise.all([wait(total), mv({ x: a.x, y: mid(a) }, endPt, total)]);
    } else if (set === 'insert' || set === 'remove') {
      const r = rr[0]; endPt = { x: r.x + r.w, y: mid(r) };
      const dur = durOf(s, sweepMs([r]));
      await Promise.all([play(covers[0], OUT_X, { duration: dur, easing: 'ease-in-out' }), mv({ x: r.x, y: mid(r) }, endPt, dur)]);
    } else {
      const bl = shapes(set, rr);
      for (let i = 0; i < covers.length; i++) {
        const r = bl[i] || union(rr); const z = { x: r.x + r.w, y: r.y + r.h };
        if (set === 'object') {
          const dur = durOf(s, travelMs(r,z,'sweep'));
          await Promise.all([play(covers[i], [{ opacity: 1, ...blur(5, useBlur) }, { opacity: 0, ...blur(0, useBlur) }], { duration: dur, easing: 'ease-out' }), mv({ x: r.x, y: r.y }, z, dur)]);
        } else {
          const dur = durOf(s, travelMs(r,z,'sweep'));
          await Promise.all([play(covers[i], OUT_Y, { duration: dur, easing: 'ease-in-out' }), mv({ x: r.x, y: r.y }, z, dur)]);
        }
        if (s.dead) return null;
        endPt = z;
      }
      if (!endPt) { const u = union(rr); endPt = { x: u.x + u.w, y: u.y + u.h }; }
    }
    for (const b of covers) { try { b.remove(); } catch { /* 없음 */ } }
    return endPt;
  }

  function complete(s, rr, endPt) {
    if (s.dead || !s.g) return end(s);
    s.idle = true;
    const per = perLine(s.set); const thin = s.set === 'insert' || s.set === 'remove';
    const doneDur = durOf(s, 1550);
    if (!thin) {
      for (const r of per ? rr : frames(s.set, rr).map((x) => pad(x))) {
        if (per) {
          // 글자 크기·배율에 비례한 밑줄 두께와 글자 아래 여백 — 50% 배율·작은 글씨에서도 받침을 가리지 않고, 200%·큰 제목에서도 또렷하다.
          const ulH = clamp(r.h * 0.09, 1.4, 3.2);
          const ulGap = clamp(r.h * 0.1, 1, 2.8);
          const u = box(s, 'cfx-done', { x: r.x, y: r.y, w: r.w, h: r.h + ulGap + ulH });
          u.style.setProperty('--cfx-ul-h', `${ulH.toFixed(1)}px`);
          play(u, [{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: doneDur, easing: 'linear' });
        } else {
          const u = box(s, 'cfx-done cfx-frame', r);
          play(u, [{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: doneDur, easing: 'linear' });
        }
      }
    } else {
      const r0 = rr[0];
      const ulH = clamp((r0.h || 14) * 0.09, 1.5, 3.0);
      const u = box(s, 'cfx-done', r0.h > 6 ? { x: r0.x, y: r0.y, w: r0.w, h: r0.h + 1 + ulH } : r0);
      u.style.setProperty('--cfx-ul-h', `${ulH.toFixed(1)}px`);
      play(u, [{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: doneDur, easing: 'linear' });
    }
    const m = mark(s, rr[0], true);
    const pt = endPt || startPt(s, s.set, rr);
    playThemeFinish(s, pt);
    noteShown(s);
    cursorOut(s, pt);
    wait(durOf(s, 1450)).then(() => (m ? play(m, FADE, { duration: durOf(s, 300) }) : null)).then(() => end(s));
  }

  async function undo(s, rr) {
    const reduced = s.o2.st === 'reduced';
    const lines = rr.map(r => {
      const ulH = clamp(r.h * 0.09, 1.5, 3.0);
      const l = box(s, 'cfx-undo-line', { x: r.x, y: r.y + r.h + 1, w: r.w, h: ulH });
      l.style.setProperty('--cfx-ul-h', `${ulH.toFixed(1)}px`);
      return l;
    });
    stamp(s, '↶ 되돌림', 'cfx-undo', 1300);
    s.idle = true;
    maybeThaw();
    await Promise.all(lines.map(line => play(line, reduced ? FADE : [
      { transform:'scaleX(0)', opacity:0 }, { transform:'scaleX(1)', opacity:1, offset:.3 },
      { transform:'scaleX(1)', opacity:1, offset:.75 }, { transform:'scaleX(1)', opacity:0 },
    ], { duration:durOf(s,1300) })));
    end(s);
  }

  async function office(s, rr, text) {
    wipe(s, '.cfx-wash, .cfx-lock');
    const boxes = frames(s.set, rr).map((r) => box(s, 'cfx-lock cfx-ok cfx-still', pad(r)));
    stamp(s, text, 'cfx-ok', 2200);
    const m = mark(s, rr[0], false);
    noteShown(s);
    s.idle = true;
    maybeThaw();
    await wait(durOf(s, 1900)); if (s.dead) return;
    await Promise.all([...boxes, m].filter(Boolean).map((b) => play(b, FADE, { duration: durOf(s, 400) })));
    end(s);
  }

  /** 실패(STALE): 주황 경고 프레임 + 수평 바운스 + 알림표. 커서는 절대 움직이지 않는다 */
  async function stale(s, text) {
    if (!s.g || !s.pre) return end(s);
    wipe(s, '.cfx-wash, .cfx-hl');
    let locks = [...s.g.querySelectorAll('.cfx-lock')];
    if (!locks.length) locks = frames(s.set, s.pre).map((r) => box(s, 'cfx-lock', pad(r)));
    const full = s.o2.st === 'full';
    const doShake = full && s.o2?.opts?.failStyle !== 'badge';
    for (const b of locks) { b.className = 'cfx-lock cfx-err'; if (doShake) play(b, SHAKE, { duration: durOf(s, 400), easing: 'ease', fill: 'none' }); }
    stamp(s, text, 'cfx-err', full ? 1700 : 2300);
    try { const card = s.o2.card; if (doShake && card && card.isConnected) play(card, SHAKE, { duration: durOf(s, 360), easing: 'ease', fill: 'none' }); } catch { /* 없음 */ }
    await wait(durOf(s, full ? 1500 : 2000)); if (s.dead) return;
    await Promise.all(locks.map((b) => play(b, FADE, { duration: durOf(s, full ? 220 : 400) })));
    end(s);
  }

  function reject(s, boxes, full) {
    return finishReject(s, boxes, full);
  }
  async function finishReject(s, boxes, full) {
    const rStyle = s.o2?.opts?.rejectStyle || 'theme';
    const strike = (b) => { const ln = b.ownerDocument.createElement('b'); ln.className = 'cfx-strike'; b.append(ln); return ln; };
    if (full) {
      if (s.o2.delay) await wait(s.o2.delay);
      if (rStyle === 'fade') {
        await Promise.all(boxes.map((b, i) => play(b, [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-3px)' }], { duration: durOf(s, 280), delay: Math.min(i, 4) * 35, easing: 'ease-out' })));
        return end(s);
      }
      await Promise.all(boxes.map((b, i) => play(strike(b), [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: durOf(s, 170), delay: Math.min(i, 4) * durOf(s, 50), easing: 'cubic-bezier(.16,1,.3,1)' })));
      if (s.dead) return;
      const foldLimit = 44 * Math.max(0.5, Number(s.zoom) || 1);
      await Promise.all(boxes.map((b) => play(b, parseFloat(b.style.height) > foldLimit ? FADE : [{ opacity: 1, transform: 'scaleY(1)' }, { opacity: 0, transform: 'scaleY(.14)' }], { duration: durOf(s, 220), easing: 'ease-in' })));
      return end(s);
    }
    for (const b of boxes) { b.className = 'cfx-lock cfx-rej'; strike(b).classList.add('cfx-on'); }
    stamp(s, '✕ 거절됨', 'cfx-rej', 2200);
    s.idle = true;
    await wait(durOf(s, 1900)); if (s.dead) return;
    await Promise.all(boxes.map((b) => play(b, FADE, { duration: durOf(s, 400) })));
    end(s);
  }

  function summary(kind, n, some, st, scene) {
    const v = env(); if (!v || !(n > 0)) return;
    const f = v.frame.getBoundingClientRect(); const b = v.box.getBoundingClientRect();
    const chip = document.createElement('div'); chip.className = 'cfx-sum';
    chip.textContent = `${kind === 'fail' ? '⚠' : kind === 'reject' ? '✕' : '✓'} ${some ? '그 밖 ' : ''}${n}건${some ? '도' : ''} ${kind === 'fail' ? '처리 실패' : kind === 'reject' ? '거절됨' : '반영됨'}`;
    chip.style.left = `${f.left + b.left + b.width / 2}px`; chip.style.top = `${f.top + b.bottom - 92}px`;
    decorate(chip, scene); topLayer().append(chip);
    const up = st === 'reduced' ? 'translate(-50%, 0)' : 'translate(-50%, 8px)';
    play(chip, [{ opacity: 0, transform: up }, { opacity: 1, transform: 'translate(-50%, 0)', offset: 0.1 }, { opacity: 1, transform: 'translate(-50%, 0)', offset: 0.85 }, { opacity: 0, transform: 'translate(-50%, 0)' }], { duration: 2600, easing: 'linear' })
      .then(() => { try { chip.remove(); } catch { /* 없음 */ } });
  }

  function pending(s) {
    for (const r of frames(s.set, s.pre)) box(s, `cfx-lock${s.o2.st === 'reduced' ? ' cfx-still' : ''}`, pad(r));
  }
  function rejectPending(s, full) {
    return frames(s.set, s.pre).map(r => full ? box(s, `cfx-hl${s.range.after ? ' cfx-after' : ''}`, r) : box(s, 'cfx-lock cfx-still', pad(r)));
  }
  function depart(s, cursor, from) {
    return from;
  }
  // 글자 모핑·타이핑의 위층 테마 덮개 — 자리는 text-transition 의 spans(바뀌는 글자 조각), 걷기는 글자 가리개와 같은 시계
  const coverText = (s, spans, instant) => {
    wipe(s, '.cfx-wash, .cfx-lock');
    return makeTextCovers(s, spans, (cls, r) => box(s, cls, r), { instant: !!instant });
  };
  return { pending, rejectPending, reject, cover, coverText, peelText: (s, covers, spans) => peelTextCovers(s, covers, spans), coverRects: (s, rr) => shapes(s.set, rr), unfold, depart,
    cursorIn, cursorOut, reveal, revealList, complete, undo, office, stale, summary };
}
