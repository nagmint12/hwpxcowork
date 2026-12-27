// 목적: 빈 엔진을 1년 캐시로 붙든 브라우저(0.9.5 까지의 서버 + 전원 차단)가 스스로 풀리게 한 편집기의 다시 받기가, 정상 기기에서 두 번 받거나 끝없이 되풀이하지 않게 지킨다
// 편집기 빌드 패치 engine-reload-broken-cache-once(studio/build/patches.mjs) — 실제 번들과 같은 글(원본 + 패치)에서 엔진을 켜는 함수만 떼어 가짜 WebAssembly·fetch 로 돌린다.
// 견줄 패치 표는 환경 변수 HWPX_TEST_STUDIO_PATCHES(파일 경로)로 바꿀 수 있다(기본 ../studio/build/patches.mjs), 편집기 원본은 HWPX_TEST_STUDIO_SRC
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const env = process.env;
const { patchedStudioSource } = await import(env.HWPX_TEST_STUDIO_PATCHES ? pathToFileURL(path.resolve(env.HWPX_TEST_STUDIO_PATCHES)).href : '../studio/build/patches.mjs');
const src = env.HWPX_TEST_STUDIO_SRC ? path.resolve(env.HWPX_TEST_STUDIO_SRC) : fileURLToPath(new URL('../vendor/rhwp/rhwp-studio', import.meta.url));
const code = patchedStudioSource(src, 'src/core/wasm-bridge.ts');
const from = code.indexOf('  private async initKeepingModule()'); const to = code.indexOf('\n  }\n', from) + 5;
assert.ok(from > 0 && to > from, 'initKeepingModule 을 찾지 못했다');
const js = stripTypeScriptTypes(`class Bridge {\n${code.slice(from, to)}\n}`);

class CompileError extends Error {} class LinkError extends Error {}
const URL_ = 'http://localhost:1234/studio/assets/rhwp_bg-abc.wasm';
/** results = instantiateStreaming 을 부를 때마다의 결과(오류면 던짐). glue 의 init 처럼 받은 응답을 넘긴다 */
async function run(results, { url = URL_, reloadFails = false } = {}) {
  const fetched = []; const seen = []; const imports = { env: {} };
  const WebAssembly = {
    CompileError, instantiate: async () => { throw Error('쓰지 않는 길'); },
    instantiateStreaming: async (response, given) => { seen.push([await response, given]); const r = results[seen.length - 1]; if (r instanceof Error) throw r; return r; },
  };
  const original = { ...WebAssembly };
  const fetch = async (u, o) => { fetched.push([u, o]); if (reloadFails) throw new TypeError('Failed to fetch'); return { url: u, fresh: true }; };
  const init = () => WebAssembly.instantiateStreaming({ url }, imports);
  const Bridge = new Function('WebAssembly', 'fetch', 'init', 'console', `${js}; return Bridge;`)(WebAssembly, fetch, init, { warn() {} });
  const bridge = new Bridge(); let value; let error;
  try { value = await bridge.initKeepingModule(); } catch (e) { error = e; }
  assert.equal(WebAssembly.instantiateStreaming, original.instantiateStreaming, '표준 함수를 되돌린다');
  for (const s of seen) assert.equal(s[1], imports);
  return { value, error, fetched, seen, module: bridge.compiledEngine };
}

// 정상 기기: 다시 받지 않는다
test('엔진이 온전하면 다시 받지 않는다', async () => {
  const good = { module: 'M' }; const r = await run([good]);
  assert.equal(r.value, good); assert.equal(r.module, 'M'); assert.equal(r.fetched.length, 0);
});

// 빈 응답을 캐시한 기기: 캐시를 거치지 않고(cache: 'reload') 한 번 더 받아 켜고, 작업자와 나눠 쓸 모듈도 새것을 둔다
test('컴파일하지 못하면 캐시를 거치지 않고 한 번 더 받는다', async () => {
  const good = { module: 'M2' }; const r = await run([new CompileError('expected 4 bytes, fell off end @+0'), good]);
  assert.equal(r.error, undefined); assert.equal(r.value, good); assert.equal(r.module, 'M2');
  assert.deepEqual(r.fetched, [[URL_, { cache: 'reload' }]]); assert.equal(r.seen[1][0].fresh, true);
});

// 엔진이 정말 깨졌거나 다시 받지 못하면 한 번으로 그치고 처음 오류를 던진다
test('다시 받아도 안 되면 한 번으로 그치고 처음 오류를 던진다', async () => {
  const first = new CompileError('처음');
  for (const r of [await run([first, new CompileError('둘째')]), await run([first], { reloadFails: true })]) { assert.equal(r.error, first); assert.equal(r.fetched.length, 1); }
});

// 캐시와 상관없는 실패(판이 다른 glue·메모리 부족)와 http 가 아닌 주소(브라우저 확장)는 다시 받지 않는다
test('컴파일 오류가 아니거나 http 주소가 아니면 다시 받지 않는다', async () => {
  for (const [e, url] of [[new LinkError('import'), URL_], [new RangeError('memory'), URL_], [new CompileError('x'), 'chrome-extension://id/rhwp_bg.wasm']]) {
    const r = await run([e], { url }); assert.equal(r.error, e); assert.equal(r.fetched.length, 0);
  }
});
