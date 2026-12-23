// [hwpx-cowork] 2026-12-21 studio/plugin/local-font-access.ts — 한 파일이 실행 환경으로 가른다(빌드 때 파일을 바꿔 끼우던 손작업을 없앰).
// 지킬 것: 맨 위 창에 `hwpxPages` 표지가 없으면(공동 서버·설치 앱) 권한 변화 감시를 달지 않는다 = 2026-12-02 전 동작(그 변경은 운영 미승인).
//          표지가 있으면(GitHub Pages 개인 편집기) 권한이 '허용'으로 바뀔 때 한 번 감지한다.
// 편집기 소스에서 형만 걷어(Node 내장 stripTypeScriptTypes — 가져오기는 가짜로) 그대로 돌린다. 그 함수가 없는 Node 에서는 건너뛴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as nodeModule from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const source = path.join(root, 'studio', 'plugin', 'local-font-access.ts');
const have = fs.existsSync(source) && typeof nodeModule.stripTypeScriptTypes === 'function';

function load() {
  const body = fs.readFileSync(source, 'utf8').replace(/^import .*$/gmu, '').replace('export async function', 'async function');
  const js = nodeModule.stripTypeScriptTypes(body);
  return new Function('deps', 'window', 'navigator', 'sessionStorage', 'DOMException',
    `const { changedLocalFontNames, detectLocalFonts, getLocalFontRecords, getLocalFontState, isLocalFontAccessSupported, showToast } = deps;\n${js}\nreturn offerLocalFontAccess;`);
}
function world({ pages = false, crossOriginParent = false, state = 'prompt', source: fontSource = 'none' } = {}) {
  const calls = { detect: 0, toasts: [] };
  const status = { state, onchange: undefined };
  const window = {};
  window.top = window;
  if (crossOriginParent) Object.defineProperty(window, 'parent', { get() { throw new Error('SecurityError'); } });
  else window.parent = pages ? { hwpxPages: {} } : window;
  const deps = {
    isLocalFontAccessSupported: () => true,
    getLocalFontState: () => ({ source: fontSource }),
    getLocalFontRecords: () => [],
    changedLocalFontNames: () => [],
    detectLocalFonts: async () => { calls.detect++; return []; },
    showToast: (t) => calls.toasts.push(t),
  };
  const store = new Map();
  const sessionStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const navigator = { permissions: { query: async () => status } };
  const services = { wasm: { getDocumentFontCandidates: () => [] }, eventBus: { emit() {} } };
  const offer = load()(deps, window, navigator, sessionStorage, class extends Error {});
  return { offer: () => offer(services), calls, status };
}
const skip = have ? false : '편집기 소스가 없거나 형 걷기(stripTypeScriptTypes)가 없는 Node';

test('공동 서버·설치 앱(표지 없음): 권한 변화 감시를 달지 않는다 — 12-02 전 동작', { skip }, async () => {
  const w = world({ pages: false, state: 'prompt' });
  await w.offer();
  assert.equal(w.status.onchange, undefined, '감시를 달지 않는다');
  assert.equal(w.calls.toasts.length, 1, '안내 한 번');
  assert.equal(w.calls.detect, 0);
  // 안내 단추는 누를 때마다 감지한다(겹침 막기도 예전에는 없었다)
  w.calls.toasts[0].action.onClick(); w.calls.toasts[0].action.onClick();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(w.calls.detect, 2);
});

test('공동 서버: 이미 허용이면 바로 한 번 감지, 거부면 아무것도 하지 않는다', { skip }, async () => {
  const granted = world({ state: 'granted' });
  await granted.offer();
  assert.equal(granted.calls.detect, 1); assert.equal(granted.calls.toasts.length, 0); assert.equal(granted.status.onchange, undefined);
  const known = world({ state: 'granted', source: 'local-font-access' });
  await known.offer();
  assert.equal(known.calls.detect, 0, '이미 읽은 목록이 있으면 다시 읽지 않는다');
  const denied = world({ state: 'denied' });
  await denied.offer();
  assert.equal(denied.calls.detect, 0); assert.equal(denied.calls.toasts.length, 0); assert.equal(denied.status.onchange, undefined);
});

test('개인 편집기(Pages 표지): 권한이 허용으로 바뀌면 한 번 감지한다', { skip }, async () => {
  const w = world({ pages: true, state: 'prompt' });
  await w.offer();
  assert.equal(typeof w.status.onchange, 'function');
  w.status.state = 'denied'; w.status.onchange();
  assert.equal(w.calls.detect, 0, '허용이 아니면 그대로 기다린다');
  w.status.state = 'granted'; w.status.onchange();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(w.calls.detect, 1);
  assert.equal(w.status.onchange, null, '한 번 감지한 뒤 감시를 뗀다');
  // 거부 상태로 열어도 감시는 단다(나중에 사이트 설정에서 허용)
  const denied = world({ pages: true, state: 'denied' });
  await denied.offer();
  assert.equal(typeof denied.status.onchange, 'function'); assert.equal(denied.calls.toasts.length, 0);
});

test('다른 출처 부모 창이어도 멈추지 않고 표지 없음으로 본다', { skip }, async () => {
  const w = world({ crossOriginParent: true, state: 'prompt' });
  await w.offer();
  assert.equal(w.status.onchange, undefined);
  assert.equal(w.calls.toasts.length, 1);
});
