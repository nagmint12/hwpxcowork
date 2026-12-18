// office 편집기의 PC 글꼴(2026-12-02 사용자 보고 'office 에서 내 PC 글꼴이 렌더링되지 않는다') — 모델 호출 없음.
//  - 빌드 때 덧대는 고침(../patches.mjs)이 지금 GenOffice 원본에 정확히 한 번씩 맞는지, 자리가 사라지면 빌드가 멈추는지
//  - Docs 글꼴 판단(packages/font-metrics resolve.ts): 설치된 한글 이름 글꼴은 그 글꼴, 없으면 예전처럼 대체, Word 자체 글꼴은 그대로
//  - Slides 메인 글꼴 찾기(apps/slides/src/main/fonts.ts): 파일 이름 ≠ 글꼴 이름인 PC 글꼴도 찾는다(이 PC 의 Windows 글꼴로 — 없으면 미검증)
//  - 서버 /api/office/:id/fonts/*: 문서 읽기 권한이 있어야, 서버 PC 글꼴의 세로 크기·다른 이름, 묶음이 없으면 예전 답(설치 안 됨)
//  - Docs 화면 다리(web-docs/bridge-template.js): 이 브라우저가 그리지 못하는 글꼴은 서버에 묻지 않고 '설치 안 됨', 다른 이름도 그리는 것만
// 실행: runtime\node.exe --test integrations/genoffice/tests/office-fonts.test.mjs   (루트 npm test 밖)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../../tests/helpers/server.mjs';
import { PATCHES, applyPatches, esbuildPatchPlugin } from '../patches.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const GO = path.join(ROOT, 'vendor', 'genoffice');
const goRequire = createRequire(path.join(GO, 'package.json'));
const SIMPLE_DOCX = path.join(GO, 'apps', 'docs', 'tests', 'pagination-corpus', 'docx', 'simple.docx');
const noGo = existsSync(path.join(GO, 'packages', 'font-metrics', 'src', 'resolve.ts')) ? false : 'vendor/genoffice 없음 — 미검증';
const tmpDir = (p) => mkdtempSync(path.join(os.tmpdir(), p));
const loadCjs = (code) => { const module = { exports: {} }; new Function('module', 'exports', 'require', code)(module, module.exports, goRequire); return module.exports; };

test('고침 자리: 지금 GenOffice 원본에 찾을 글이 정확히 한 번 — 자리가 사라지면 빌드를 멈춘다', { skip: noGo }, () => {
  assert.ok(PATCHES.length >= 2);
  for (const p of PATCHES) {
    const code = readFileSync(path.join(GO, p.file), 'utf8');
    const out = applyPatches(code, [p]);
    assert.notEqual(out, code, p.id);
    assert.ok(out.includes('[hwpx-cowork]'), p.id);
    const tampered = code.split(p.edits[0].find).join('');
    assert.throws(() => applyPatches(tampered, [p]), /1번이어야/, p.id);
  }
});

test('Docs 글꼴 판단: 설치된 한글 이름 글꼴은 그 글꼴로 · 없으면 예전처럼 대체 · Word 자체 글꼴·macOS 목록은 그대로', { skip: noGo }, async () => {
  const esbuild = goRequire('esbuild');
  const bundle = async (plugins) => loadCjs((await esbuild.build({ entryPoints: [path.join(GO, 'packages', 'font-metrics', 'src', 'resolve.ts')], bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent', plugins })).outputFiles[0].text);
  const before = await bundle([]);
  const after = await bundle([esbuildPatchPlugin(GO)]);
  const wordFaces = goRequire(path.join(GO, 'packages', 'font-metrics', 'word-faces.json'));
  // 서버가 이 PC 에서 준 것과 같은 꼴(함초롬바탕 hhea 1070/-230/0, upem 1000 — office-host fonts → fromVertical)
  const installedFace = (family, source = 'installed') => ({ family, source, hheaTotal: 1.3, ascent: 1.07, descent: 0.23, xAvg: 0.5, eastAsian: true });
  const ctxOf = (m, installed, hints = {}) => m.storeContext(wordFaces, { installed: (k) => (k in installed ? installed[k] : null), hints: (k) => hints[k] });
  const has = { '함초롬바탕': installedFace('함초롬바탕') };

  const was = before.resolveFace('함초롬바탕', ctxOf(before, has));
  assert.equal(was?.substituted, true, '고치기 전: 설치돼 있어도 대체(바탕)였다 — 사용자 보고의 원인');
  const now = after.resolveFace('함초롬바탕', ctxOf(after, has));
  assert.equal(now.substituted, false);
  assert.equal(now.family, '함초롬바탕');
  assert.equal(now.source, 'installed');
  // altName 바탕 이어도(한글 문서에서 흔함) 설치돼 있으면 그 글꼴 — Windows Word
  assert.equal(after.resolveFace('함초롬바탕', ctxOf(after, has, { '함초롬바탕': { altName: '바탕' } })).substituted, false);
  // 설치 안 됨 → 예전과 같다
  assert.deepEqual(after.resolveFace('함초롬바탕', ctxOf(after, {})), before.resolveFace('함초롬바탕', ctxOf(before, {})));
  // macOS 목록(source system)은 설치로 치지 않는다
  assert.equal(after.resolveFace('함초롬바탕', ctxOf(after, { '함초롬바탕': installedFace('함초롬바탕', 'system') })).substituted, true);
  // Word 자체 글꼴(word-faces.json 의 지역 이름)·영문 이름은 고치기 전과 같다
  for (const name of ['맑은 고딕', '바탕', '굴림', 'Malgun Gothic', 'Calibri', 'Times New Roman']) {
    const inst = { [name.toLowerCase()]: installedFace(name.toLowerCase()) };
    assert.deepEqual(after.resolveFace(name, ctxOf(after, inst)), before.resolveFace(name, ctxOf(before, inst)), name);
  }
});

const winFonts = process.platform === 'win32' && existsSync('C:\\Windows\\Fonts\\HANBatang.ttf') && existsSync('C:\\Windows\\Fonts\\H2GTRE.TTF');
test('Slides 글꼴 찾기: 파일 이름이 글꼴 이름과 다른 PC 글꼴(HANBatang.ttf = 함초롬바탕, H2GTRE.TTF = HY견고딕)도 찾는다', { skip: noGo || (winFonts ? false : '이 PC 에 함초롬바탕·HY견고딕 글꼴 파일이 없음 — 미검증') }, async () => {
  const esbuild = goRequire('esbuild');
  // electron-host/build.mjs 의 '?asset'(파일 경로 글) 처리와 같게
  const assetPlugin = { name: 'asset', setup(b) {
    b.onResolve({ filter: /\?asset$/ }, async (a) => { const r = await b.resolve(a.path.replace(/\?asset$/, ''), { resolveDir: a.resolveDir, kind: 'import-statement' }); return r.errors.length ? { errors: r.errors } : { path: r.path, namespace: 'asset-path' }; });
    b.onLoad({ filter: /.*/, namespace: 'asset-path' }, (a) => ({ contents: `module.exports = ${JSON.stringify(a.path)};`, loader: 'js' }));
  } };
  const run = async (plugins) => {
    const dir = tmpDir('hwpx-slides-fonts-');
    try {
      await esbuild.build({ stdin: { contents: "export { familyAvailable } from './apps/slides/src/main/fonts.ts';", resolveDir: GO, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: path.join(dir, 'f.cjs'), logLevel: 'silent', plugins: [assetPlugin, ...plugins], loader: { '.wasm': 'file', '.ttf': 'file', '.node': 'file' } });
      const out = spawnSync(process.execPath, ['-e', `const m = require(${JSON.stringify(path.join(dir, 'f.cjs'))}); process.stdout.write(JSON.stringify(['함초롬바탕', 'HY견고딕', 'Malgun Gothic', 'no-such-font-hwpx'].map((f) => m.familyAvailable(f))))`], { encoding: 'utf8', timeout: 60000 });
      assert.equal(out.status, 0, out.stderr);
      return JSON.parse(out.stdout);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  assert.deepEqual(await run([]), [false, false, true, false], '고치기 전: 파일 이름이 다른 PC 글꼴은 못 찾았다 — 사용자 보고의 원인');
  assert.deepEqual(await run([esbuildPatchPlugin(GO)]), [true, true, true, false]);
});

test('서버: 문서를 읽을 수 있으면 서버 PC 글꼴의 세로 크기·다른 이름 · 없는 글꼴 null · 남의 문서 막힘 · 묶음 없으면 예전 답', { skip: noGo }, async (t) => {
  const dist = tmpDir('hwpx-fonts-dist-');
  const empty = tmpDir('hwpx-fonts-empty-');
  t.after(() => { rmSync(dist, { recursive: true, force: true }); rmSync(empty, { recursive: true, force: true }); });
  const b = spawnSync(process.execPath, [path.join(ROOT, 'integrations', 'genoffice', 'electron-host', 'build.mjs'), 'fonts', '--out', dist], { encoding: 'utf8', timeout: 120000 });
  assert.equal(b.status, 0, b.stderr || b.stdout);
  assert.ok(existsSync(path.join(dist, 'font-metrics.cjs')));
  for (const [label, hostDist, withFonts] of [['묶음 있음', dist, true], ['묶음 없음(예전 서버와 같은 답)', empty, false]]) {
    const srv = await startServer({ config: { mcp: {}, office: { enabled: true } }, env: { HWPX_GENOFFICE_HOST_DIST: hostDist } });
    try {
      const up = await fetch(`${srv.base}/api/office?space=private`, { method: 'POST', body: readFileSync(SIMPLE_DOCX), headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('글꼴.docx') } });
      const doc = await up.json();
      assert.equal(up.status, 201, JSON.stringify(doc));
      const A = srv.api('a');
      const metrics = (f) => A(`/api/office/${doc.id}/fonts/metrics?family=${encodeURIComponent(f)}`);
      assert.deepEqual(await metrics('no-such-font-hwpx'), { metrics: null }, label);
      const aliases = await A(`/api/office/${doc.id}/fonts/aliases`, { method: 'POST', body: { names: ['맑은 고딕', 'no-such-font-hwpx', 42] } });
      if (withFonts && process.platform === 'win32') {
        const m = (await metrics('맑은 고딕')).metrics;
        assert.ok(m && m.unitsPerEm > 0 && m.hheaAscender > 0, JSON.stringify(m));
        assert.deepEqual(Object.keys(m).sort(), ['codePageRange1', 'hheaAscender', 'hheaDescender', 'hheaLineGap', 'typoAscender', 'typoDescender', 'typoLineGap', 'unitsPerEm', 'useTypoMetrics', 'winAscent', 'winDescent', 'xAvgCharWidth'], '답은 세로 크기뿐(경로 없음)');
        assert.ok(aliases.aliases['맑은 고딕']?.includes('Malgun Gothic'), JSON.stringify(aliases));
        assert.equal(aliases.aliases['no-such-font-hwpx'], undefined);
      } else if (!withFonts) {
        assert.deepEqual(await metrics('맑은 고딕'), { metrics: null });
        assert.deepEqual(aliases, { aliases: {} });
      }
      const other = await srv.api('b').res(`/api/office/${doc.id}/fonts/metrics?family=x`);
      assert.ok(other.status === 404 || other.status === 403, `${label}: 남의 개인 문서 → ${other.status}`);
    } finally { await srv.stop(); }
  }
});

test('Docs 화면 다리: 이 브라우저가 그리지 못하는 글꼴은 서버에 묻지 않고 설치 안 됨 · 다른 이름은 그리는 것만 · 같은 글꼴은 한 번만 묻는다', async () => {
  const template = readFileSync(path.join(ROOT, 'integrations', 'genoffice', 'web-docs', 'bridge-template.js'), 'utf8');
  const API = { fontMetrics: { kind: 'null', promise: true }, fontAliases: { kind: 'object', promise: true } };
  const code = template.replace('/*__API__*/ {}', JSON.stringify(API)).replace('/*__DEFAULTS__*/ {}', '{}');
  // 이 브라우저에 있는 글꼴(캔버스 폭이 기본 글꼴과 달라지는 이름)
  const local = new Set(['hcr batang', '함초롬바탕', 'malgun gothic']);
  const ctx2d = { font: '', measureText() {
    const first = /^\d+px\s+"([^"]+)"/.exec(this.font)?.[1]?.toLowerCase();
    if (first && local.has(first)) return { width: 77 };
    return { width: this.font.includes('monospace') ? 60 : 55 };
  } };
  const calls = [];
  const window = {
    location: { search: '?doc=o123&title=t' }, parent: null,
    fetch: async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', auth: init.headers?.Authorization, body: init.body });
      const body = String(url).includes('/fonts/metrics') ? { metrics: { unitsPerEm: 1000, hheaAscender: 1070 } } : { aliases: { '함초롬바탕': ['HCR Batang', 'NotHere Batang'], 'HY견고딕': ['HYGothic-Extra'] } };
      return { ok: true, status: 200, json: async () => body };
    },
  };
  window.parent = window;
  Object.assign(window, {
    window, self: window, URLSearchParams, AbortController, setTimeout, clearTimeout, setInterval: () => 0, Promise, JSON, Object, Array, String, Number, console, Proxy,
    localStorage: { getItem: (k) => (k === 'hwpx.token' ? 'tok' : null) },
    document: { createElement: (tag) => (tag === 'canvas' ? { getContext: () => ctx2d } : {}), body: null, getElementById: () => null },
    addEventListener() {},
  });
  vm.runInNewContext(code, window);
  const d = window.desktop;
  assert.equal(await d.fontMetrics('no-such-font'), null);
  assert.equal(calls.length, 0, '브라우저가 못 그리는 글꼴은 서버에 묻지 않는다');
  assert.deepEqual(await d.fontMetrics('함초롬바탕'), { unitsPerEm: 1000, hheaAscender: 1070 });
  assert.deepEqual(await d.fontMetrics('함초롬바탕'), { unitsPerEm: 1000, hheaAscender: 1070 });
  assert.equal(calls.length, 1, '같은 글꼴은 한 번만');
  assert.equal(calls[0].url, '/api/office/o123/fonts/metrics?family=' + encodeURIComponent('함초롬바탕'));
  assert.equal(calls[0].auth, 'Bearer tok');
  const al = await d.fontAliases(['함초롬바탕', 'HY견고딕', 7]);
  // (다리 안 객체는 다른 vm 영역의 Object — 값으로 견준다)
  assert.deepEqual(JSON.parse(JSON.stringify(al)), { '함초롬바탕': ['HCR Batang'] }, '브라우저가 그리는 다른 이름만(HYGothic-Extra 는 이 가짜 브라우저에 없음)');
  assert.equal(calls[1].method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].body), { names: ['함초롬바탕', 'HY견고딕'] });
});
