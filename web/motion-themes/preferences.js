import { installed, STRENGTHS, DEFAULT_THEME, DEFAULT_OPTIONS, EFFECT_OPTIONS, OBJECT_STYLES, normalizeOptions, themeId, legacyEffects, savedOptions } from './contract.js';
import { allowedThemes, resolveTheme, tryTheme, rememberMotion } from './runtime.js';

const get = key => { try { return localStorage.getItem(key); } catch { return null; } };
const set = (key, val) => { try { localStorage.setItem(key, val); } catch { /* 저장소가 막혀도 현재 창에는 적용한다. */ } };
const storedOptions = () => {
  try { return JSON.parse(get('hwpx.motion.options')) || {}; } catch { return {}; }
};
const local = () => ({
  theme: themeId(get('hwpx.motion.theme')) || DEFAULT_THEME,
  strength: STRENGTHS.includes(get('hwpx.motion')) ? get('hwpx.motion') : 'full',
  options: savedOptions(get('hwpx.motion.theme'), storedOptions()),
});

let session = null, revision = 0;
let state = { ...local(), themes: installed, visible: true, message: '' };
export const motionPrefs = () => state;
const notify = () => globalThis.dispatchEvent?.(new CustomEvent('hwpx-motion', { detail: state.strength }));

function apply(p, extra = {}) {
  const nextOptions = p.options !== undefined ? normalizeOptions(p.options) : state.options;
  state = { ...state, ...p, options: nextOptions, ...extra };
  rememberMotion(state.theme, state.strength, state.options);
  if (state.strength !== 'full' || get('hwpx.motion') !== null) set('hwpx.motion', state.strength);
  set('hwpx.motion.theme', state.theme);
  set('hwpx.motion.options', JSON.stringify(state.options));
  resolveTheme(state.theme);
  notify();
}
export function disconnectMotion() {
  session?.controller.abort(); session = null; revision++;
  tryTheme(null); allowedThemes(installed);
  state = { ...local(), themes: installed, visible: true, message: '' };
  rememberMotion(state.theme, state.strength, state.options);
}
// 정적 화면이 서버보다 먼저 갱신될 수 있다. 구판이 받는 테마 이름과 옵션만 전송한다.
function readServerSettings(current, list, mine) {
  current.wireIds = list.themes.map(t => t.id);
  current.localEffects = EFFECT_OPTIONS.map(e => e.key).filter(key => typeof mine.options?.[key] !== 'boolean');
  current.localObjectStyle = typeof mine.options?.objectStyle !== 'string';
  const byId = new Map();
  for (const item of list.themes) {
    const id = themeId(item.id);
    if (id === item.id) byId.set(id, item);
    else if (!byId.has(id)) byId.set(id, installed.find(t => t.id === id));
  }
  const themes = [...byId.values()];
  allowedThemes(themes);
  const options = savedOptions(mine.theme, mine.options);
  if (get('hwpx.motion.owner') === current.name) {
    const prior = { ...legacyEffects(get('hwpx.motion.theme')), ...storedOptions() };
    for (const key of current.localEffects) if (typeof prior[key] === 'boolean') options[key] = prior[key];
    if (current.localObjectStyle && OBJECT_STYLES.includes(prior.objectStyle)) options.objectStyle = prior.objectStyle;
  }
  return { themes, theme:themeId(mine.theme), strength:mine.strength, options };
}
export async function connectMotion(me, api) {
  disconnectMotion();
  if (!me || me.browserPersonal || !me.features?.motionThemes) {
    state.visible = !me || !!me.browserPersonal;
    notify(); return false;
  }
  const current = session = { api, name:me.name, queue: Promise.resolve(), controller: new AbortController() };
  const ticket = revision;
  try {
    const signal = AbortSignal.any([current.controller.signal, AbortSignal.timeout(3500)]);
    const [list, mine] = await Promise.all([api('/api/motion/themes', { signal }), api('/api/me/motion', { signal })]);
    if (session !== current || ticket !== revision) return;
    const server = readServerSettings(current,list,mine);
    const owner = get('hwpx.motion.owner');
    const prior = local();
    const adoptLocal = !mine.saved && !owner && ['hwpx.motion.theme','hwpx.motion.options','hwpx.motion'].some(key => get(key) !== null);
    const theme = adoptLocal && server.themes.some(t => t.id === prior.theme) ? prior.theme : server.theme;
    const strength = adoptLocal ? prior.strength : mine.strength;
    const options = adoptLocal ? prior.options : server.options;
    set('hwpx.motion.owner', me.name);
    apply({ theme, strength, options }, { themes: server.themes, message: '' });
    if (adoptLocal && (strength !== mine.strength || theme !== server.theme ||
        Object.keys(options).some(key => options[key] !== server.options[key]))) await chooseMotion({ theme, strength, options });
    return session === current;
  } catch {
    if (session === current) { state.message = '이 브라우저 설정을 사용합니다.'; notify(); }
    return false;
  }
}
export function chooseMotion(patch) {
  const nextOptions = patch.resetOptions
    ? { ...DEFAULT_OPTIONS }
    : patch.options !== undefined
      ? normalizeOptions({ ...state.options, ...patch.options })
      : state.options;
  const value = {
    theme: patch.theme ?? state.theme,
    strength: patch.strength ?? state.strength,
    options: nextOptions,
  };
  if (!state.themes.some(t => t.id === value.theme) || !STRENGTHS.includes(value.strength)) return Promise.resolve(false);
  tryTheme(null); apply(value, { message: '' });
  const current = session, ticket = ++revision;
  if (!current) return Promise.resolve(true);
  current.queue = current.queue.then(async () => {
    if (session !== current || revision !== ticket) return false;
    try {
      const body = {...value, options:{...value.options}};
      if (body.theme === 'basic' && current.localEffects?.length) {
        const choices = [body.options.morph && body.options.typing && 'type', body.options.morph && 'morph', 'basic'];
        body.theme = choices.find(id => current.wireIds.includes(id)) || current.wireIds.find(id => themeId(id) === 'basic');
      }
      for (const key of current.localEffects || []) delete body.options[key];
      if (current.localObjectStyle) {
        delete body.options.objectStyle;
        if (body.options.speed > 2) body.options.speed = 2;
      }
      await current.api('/api/me/motion', { method: 'PUT', body, signal: current.controller.signal });
      if ((current.localEffects?.length || current.localObjectStyle) && session === current && revision === ticket) {
        state.message = '서버가 지원하지 않는 효과 옵션은 이 브라우저에 저장했습니다.'; notify();
      }
      return true;
    } catch (e) {
      if (session !== current || ticket !== revision) return false;
      if (e.status === 400) {
        try {
          const [list, mine] = await Promise.all([current.api('/api/motion/themes'), current.api('/api/me/motion')]);
          if (session === current && ticket === revision) {
            apply(readServerSettings(current,list,mine), { message: '서버가 허용한 테마로 바뀌었습니다.' });
          }
          return false;
        } catch { /* 연결을 다시 열면 서버 설정을 읽는다. */ }
      }
      state.message = '이 브라우저에 저장했습니다. 계정에 저장하려면 다시 고르세요.'; notify(); return false;
    }
  });
  return current.queue;
}
export function openMotionStudio() {
  globalThis.dispatchEvent?.(new CustomEvent('hwpx-motion-studio-open'));
}
export const previewURL = id => new URL('./' + id + '/preview.svg', import.meta.url).href;
if (typeof window !== 'undefined') {
  window.addEventListener('hwpx-motion-policy', async () => {
    const current = session, ticket = revision;
    if (!current) return;
    try {
      const signal = current.controller.signal;
      const [list, mine] = await Promise.all([current.api('/api/motion/themes', { signal }), current.api('/api/me/motion', { signal })]);
      if (current !== session || revision !== ticket) return;
      apply(readServerSettings(current,list,mine), { message: '' });
    } catch { /* 다시 접속할 때 최신 허용 목록을 읽는다. */ }
  });
  window.addEventListener('storage', e => {
    if (e.key === 'hwpx.motion' || e.key === 'hwpx.motion.theme' || e.key === 'hwpx.motion.options') {
      const value = local();
      if (!state.themes.some(t => t.id === value.theme)) value.theme = state.theme;
      state = { ...state, ...value }; rememberMotion(state.theme, state.strength, state.options); notify();
    }
  });
}
