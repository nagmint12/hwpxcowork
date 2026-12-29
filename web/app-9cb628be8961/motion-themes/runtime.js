import { installed, validManifest, DEFAULT_THEME, DEFAULT_OPTIONS, PALETTES, normalizeOptions, themeId, legacyEffects, savedOptions } from './contract.js';
export { classify, DEFAULT_THEME, DEFAULT_OPTIONS, PALETTES, normalizeOptions } from './contract.js';
const base = { id: 'basic' };
const cache = new Map();
const inflight = new Map();
const approved = new Map(installed.map(t => [t.id, t]));
export const documentOrder = id => (approved.get(id)?.painting?.order || approved.get(id)?.order) === 'document';
let trials = new WeakMap();
let memory = { theme: DEFAULT_THEME, strength: 'full', options: { ...DEFAULT_OPTIONS } };

export function rememberMotion(theme, strength, options) {
  memory = {
    theme: theme || DEFAULT_THEME,
    strength: strength || 'full',
    options: options ? normalizeOptions(options) : memory.options,
  };
}
export const memoryStrength = () => memory.strength;
export function activeOptions(doc) {
  const trial = doc && trials.get(doc);
  const overlay = opts => trial ? { ...opts, ...trial.effects } : opts;
  try {
    const raw = localStorage.getItem('hwpx.motion.options');
    const theme = localStorage.getItem('hwpx.motion.theme');
    if (raw || themeId(theme) !== theme) return overlay(savedOptions(theme, raw ? JSON.parse(raw) : {}));
  } catch { /* 저장소 사용 불가 */ }
  return overlay({ ...memory.options });
}
export const scaleMs = (ms, opts) => {
  const sp = opts?.speed || DEFAULT_OPTIONS.speed;
  return Math.max(40, Math.round(ms / sp));
};

globalThis.addEventListener?.('hwpx-motion-trial-end', event => { if (event.detail) trials.delete(event.detail); });
export function allowedThemes(list) {
  approved.clear();
  for (const t of list) approved.set(t.id, t);
}
export function activeTheme(doc) {
  let id = doc && trials.get(doc)?.theme;
  try { id ||= themeId(localStorage.getItem('hwpx.motion.theme')) || memory.theme; } catch { id ||= memory.theme; }
  return approved.has(id) ? id : (approved.has(DEFAULT_THEME) ? DEFAULT_THEME : 'basic');
}
// 체험 중 선택은 계정에 쓰지 않는다. 마지막 선택에서만 개인 설정으로 저장한다.
export function tryTheme(id, doc, effects) {
  if (!doc) { trials = new WeakMap(); return; }
  if (!approved.has(themeId(id))) { trials.delete(doc); return; }
  const switches = typeof effects === 'boolean' ? { typing: effects } : effects;
  trials.set(doc, { theme: themeId(id), effects: { ...legacyEffects(id), ...switches } });
  resolveTheme(themeId(id));
}
export function resolveTheme(id) {
  if (id === 'basic' || !approved.has(id)) return { ready: base };
  if (cache.has(id)) return { ready: cache.get(id) };
  if (!inflight.has(id)) {
    const load = async () => {
      const dir = new URL('./' + id + '/', import.meta.url);
      const asset = async name => { const r = await fetch(new URL(name, dir)); if (!r.ok) throw Error(name); return r; };
      const m = await (await asset('theme.json')).json();
      if (!validManifest(m, id)) throw Error('테마 장면표');
      const [mod, css] = await Promise.all([import(new URL(m.module, dir).href), asset(m.css).then(r => r.text())]);
      if (typeof mod.create !== 'function' || !css.trim() || css.trimStart().startsWith('<')) throw Error('그리기 파일');
      const pack = { id, create: mod.create, matches: mod.matches, css, manifest: m };
      cache.set(id, pack);
      return pack;
    };
    // 늦은 자원 한 건이 문서의 대기 표시를 붙잡지 않게 한다. 다음 동작에서는 도착한 캐시를 쓴다.
    let timer;
    const limit = new Promise(resolve => { timer = setTimeout(() => resolve(base), 1800); });
    inflight.set(id, Promise.race([load(), limit]).catch(e => { console.warn('[motion] 기본 효과 사용', id, e.message); return base; })
      .finally(() => { clearTimeout(timer); inflight.delete(id); }));
  }
  return { ready: base, loading: inflight.get(id) };
}
export async function loadThemePack(id) {
  const res = resolveTheme(id);
  return res.loading ? await res.loading : res.ready;
}

const tokens = ['blue-rgb','purple-rgb','pink-rgb','flow-mid','halo-rgb','sweep','flow'];
const THEME_COLORS = {
  basic:   { rgb: '124,92,255',  rgb2: '96,165,250',  accent: '#7c5cff' },
  prism:   { rgb: '59,130,246',  rgb2: '129,140,248', accent: '#3b82f6' },
  flow:    { rgb: '139,92,246',  rgb2: '217,111,181', accent: '#8b5cf6' },
  kinetic: { rgb: '236,72,153',  rgb2: '139,92,246',  accent: '#ec4899' },
  ink:     { rgb: '30,58,138',   rgb2: '217,119,6',   accent: '#1e3a8a' },
  zen:     { rgb: '13,148,136',  rgb2: '20,184,166',  accent: '#0d9488' },
  marker:  { rgb: '234,179,8',   rgb2: '245,158,11',  accent: '#eab308' },
  silk:    { rgb: '6,182,212',   rgb2: '99,102,241',  accent: '#06b6d4' },
};
export function decorate(node, s) {
  const pack = s.pack || base;
  const opts = s.o2?.opts || activeOptions();
  node.dataset.fxTheme = pack.id;
  node.dataset.fxStrength = s.o2?.st || 'full';
  node.dataset.fxCursor = opts.cursor;
  node.dataset.fxPalette = opts.palette;
  node.dataset.fxBlur = opts.blur ? '1' : '0';
  node.dataset.fxGlow = opts.glow ? '1' : '0';
  node.dataset.fxTrail = opts.trail ? '1' : '0';
  node.dataset.fxParticles = opts.particles ? '1' : '0';
  node.dataset.fxLettering = s.textEffect ? '1' : '0';
  if (s.scene) node.dataset.fxIntent = s.scene;

  const pal = PALETTES[opts.palette];
  const nativeColor = THEME_COLORS[pack.id] || THEME_COLORS.basic;
  if (pal && pal.rgb) {
    node.style.setProperty('--cfx-rgb', pal.rgb);
    if (pal.secondary) node.style.setProperty('--cfx-rgb2', pal.secondary);
    if (pal.done) node.style.setProperty('--cfx-done', pal.done);
    if (pal.hex) node.style.setProperty('--cfx-accent', pal.hex);
    node.style.setProperty('--cfx-writing-ink', `linear-gradient(90deg, rgb(${pal.rgb}), rgb(${pal.secondary || pal.rgb}))`);
    node.style.setProperty('--cfx-tail-paint', `linear-gradient(180deg, rgba(${pal.rgb}, .82), rgba(${pal.secondary || pal.rgb}, .4) 55%, transparent)`);
  } else {
    node.style.setProperty('--cfx-rgb', nativeColor.rgb);
    node.style.setProperty('--cfx-rgb2', nativeColor.rgb2);
    node.style.setProperty('--cfx-accent', pack.manifest?.accent || nativeColor.accent);
    node.style.removeProperty('--cfx-done');
    node.style.removeProperty('--cfx-writing-ink');
    node.style.removeProperty('--cfx-tail-paint');
  }
  if (pack.id === 'flow') {
    if (pal && pal.rgb) {
      node.style.setProperty('--run-blue-rgb', pal.rgb);
      node.style.setProperty('--run-purple-rgb', pal.secondary || pal.rgb);
      node.style.setProperty('--run-pink-rgb', pal.secondary || pal.rgb);
      node.style.setProperty('--run-halo-rgb', pal.rgb);
      node.style.setProperty('--run-flow-mid', pal.hex || `rgb(${pal.rgb})`);
      node.style.setProperty('--run-sweep', `linear-gradient(90deg, rgba(${pal.rgb},0), rgb(${pal.rgb}) 30%, rgb(${pal.secondary || pal.rgb}) 70%, rgba(${pal.rgb},0))`);
      node.style.setProperty('--run-flow', `linear-gradient(180deg, rgb(${pal.rgb}), rgb(${pal.secondary || pal.rgb}) 50%, rgb(${pal.rgb}))`);
    } else if (typeof document !== 'undefined' && document.body) {
      const source = getComputedStyle(document.body);
      for (const suffix of tokens) { const key = '--run-' + suffix; node.style.setProperty(key, source.getPropertyValue(key)); }
    }
  }
  if (!pack.css) return;
  const doc = node.ownerDocument;
  // iframe과 바깥 비행 층·멈춘 화면은 서로 다른 스타일 트리를 쓴다.
  for (const target of new Set([doc, typeof document !== 'undefined' ? document : doc].filter(Boolean))) {
    const key = 'cfx-asset-' + pack.id;
    if (!target.getElementById(key)) {
      const st = target.createElement('style'); st.id = key; st.textContent = pack.css; target.head.append(st);
    }
  }
}
