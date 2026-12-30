const embeddedSettingsKey = 'hwpx-cowork.studio-settings';
const standaloneSettingsKey = 'rhwp-settings';
const changeEvent = 'hwpx-office-theme-change';
let sessionMode;

function readSettings(key) {
  try {
    const settings = JSON.parse(localStorage.getItem(key));
    return settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : null;
  } catch { return null; }
}

export function readOfficeThemeMode() {
  const mode = sessionMode ?? (readSettings(embeddedSettingsKey) ?? readSettings(standaloneSettingsKey))?.theme?.mode;
  return mode === 'dark' || mode === 'light' ? mode : 'system';
}

export function setOfficeThemeMode(mode) {
  if (!['system', 'light', 'dark'].includes(mode)) return;
  let settings = readSettings(embeddedSettingsKey);
  if (!settings) {
    // Studio의 첫 실행과 같은 보기 설정으로 시작한다 (studio-embedded-settings.js).
    settings = readSettings(standaloneSettingsKey) ?? {};
    const view = settings.view ?? {};
    settings.view = { ...view, toolbarBasic: typeof view.toolbarBasic === 'boolean' && view.toolbarBasic };
  }
  settings.theme = { ...settings.theme, mode };
  try {
    localStorage.setItem(embeddedSettingsKey, JSON.stringify(settings));
    sessionMode = undefined;
  } catch { sessionMode = mode; }
  // 같은 창에는 브라우저가 storage 이벤트를 보내지 않는다.
  window.dispatchEvent(new Event(changeEvent));
}

export function isOfficeThemeStorage(event) {
  return event.key === null || event.key === embeddedSettingsKey || event.key === standaloneSettingsKey;
}

export function onOfficeThemeChange(callback) {
  const onStorage = event => {
    if (isOfficeThemeStorage(event)) { sessionMode = undefined; callback(); }
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(changeEvent, callback);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(changeEvent, callback);
  };
}

export function followOfficeTheme(onChange) {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  function apply() {
    const mode = readOfficeThemeMode();
    const root = document.documentElement;
    root.dataset.officeTheme = mode === 'system' ? (media.matches ? 'dark' : 'light') : mode;
    root.dataset.officeThemeMode = mode;
    onChange?.(mode);
  }
  apply();
  const stop = onOfficeThemeChange(apply);
  if (media.addEventListener) media.addEventListener('change', apply);
  else media.addListener(apply);
  return () => {
    stop();
    if (media.removeEventListener) media.removeEventListener('change', apply);
    else media.removeListener(apply);
  };
}

