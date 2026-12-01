import test from 'node:test';
import assert from 'node:assert/strict';

const embedded = 'hwpx-cowork.studio-settings';
const standalone = 'rhwp-settings';

async function browser(t, initial = {}, writable = true) {
  const values = new Map(Object.entries(initial));
  const media = Object.assign(new EventTarget(), { matches: true });
  const window = Object.assign(new EventTarget(), { matchMedia: () => media });
  const document = { documentElement: { dataset: {} } };
  const localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem(key, value) {
      if (!writable) throw new Error('Storage unavailable');
      values.set(key, value);
    },
  };
  const originals = new Map();
  for (const [name, value] of Object.entries({ window, document, localStorage })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  let stop;
  t.after(() => {
    stop?.();
    for (const [name, previous] of originals) {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    }
  });
  const theme = await import('../web/office-theme.js?test=' + encodeURIComponent(t.name));
  stop = theme.followOfficeTheme();
  return { ...theme, values, media, root: document.documentElement.dataset };
}

test('첫 테마 선택은 별도 편집기의 사용자 설정을 보존하고 내장 도구 상자의 기본값을 따른다', async t => {
  const original = JSON.stringify({ theme: { mode: 'light', skin: 'flat' }, font: { recentFontCount: 9 } });
  const { values, root, setOfficeThemeMode } = await browser(t, { [standalone]: original });
  assert.equal(root.officeTheme, 'light');
  setOfficeThemeMode('dark');
  assert.equal(root.officeTheme, 'dark');
  assert.equal(values.get(standalone), original);
  assert.deepEqual(JSON.parse(values.get(embedded)), {
    theme: { mode: 'dark', skin: 'flat' }, font: { recentFontCount: 9 }, view: { toolbarBasic: false },
  });
});

test('기존 설정과 다른 창에서 고른 모드를 보존하고 시스템 모드일 때 기기 설정을 따른다', async t => {
  const original = { theme: { mode: 'light', skin: 'oldschool' }, view: { toolbarBasic: true } };
  const { values, media, root, setOfficeThemeMode } = await browser(t, { [embedded]: JSON.stringify(original) });
  setOfficeThemeMode('dark');
  media.matches = false;
  media.dispatchEvent(new Event('change'));
  assert.equal(root.officeTheme, 'dark');
  const saved = JSON.parse(values.get(embedded));
  assert.deepEqual(saved, { ...original, theme: { ...original.theme, mode: 'dark' } });
  saved.theme.mode = 'system';
  values.set(embedded, JSON.stringify(saved));
  window.dispatchEvent(Object.assign(new Event('storage'), { key: embedded }));
  assert.equal(root.officeThemeMode, 'system');
  assert.equal(root.officeTheme, 'light');
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  assert.equal(root.officeTheme, 'dark');
});

test('저장소를 쓸 수 없어도 현재 창의 테마를 바꿀 수 있다', async t => {
  const { root, values, readOfficeThemeMode, setOfficeThemeMode } = await browser(t, {}, false);
  setOfficeThemeMode('light');
  assert.equal(root.officeTheme, 'light');
  assert.equal(readOfficeThemeMode(), 'light');
  assert.equal(values.has(embedded), false);
});

