// [hwpx-cowork] GenOffice 앱(Slides·PDF·Sheets·Markdown·HTML)의 메인 프로세스 코드를 Node 서버용으로 묶는다(GenOffice 코드는 고치지 않음, 2026-11-30).
//   runtime\node.exe integrations/genoffice/electron-host/build.mjs [slides] [pdf] [sheets] [markdown] [html] [blank] [fonts] [pivot] [pptx-transfer] [slide-render] [cli] [--out <폴더>]
// --out <폴더>: 결과를 그 폴더에(시험용 — 운영 하위 프로세스가 읽는 dist/ 를 건드리지 않는다. 시험 서버는 HWPX_GENOFFICE_HOST_DIST=<폴더>)
// GenOffice 원본은 고치지 않는다 — 빌드할 때만 덧대는 고침은 ../patches.mjs 한 곳(2026-12-02 PC 글꼴 찾기)
// 'electron' 은 electron.cjs(대역)로, electron-vite 의 '?asset' 은 실제 파일 경로 글로 바꾼다. 결과 dist/<앱>-main.cjs(생성물 — 손으로 고치지 않음)
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertApplied, esbuildPatchPlugin, PATCHES } from '../patches.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
// 작업용 나무의 vendor 는 접합일 수 있다 — 고침 표(../patches.mjs)는 파일의 실제 경로로 견준다
const GO = realpathSync(path.join(ROOT, 'vendor', 'genoffice'));
const require = createRequire(path.join(GO, 'package.json'));
const esbuild = require('esbuild');

const APPS = {
  slides: { entry: 'apps/slides/src/main/slides-main.ts' },
  pdf: { entry: 'apps/pdf/src/main/pdf-main.ts' },
  sheets: { entry: 'apps/sheets/src/main/sheets-main.ts' },
  // 11-30 오후: Markdown·HTML(사용자 지시 'Markdown·HTML 앱도 탭으로')
  markdown: { entry: 'apps/markdown/src/main/markdown-main.ts' },
  html: { entry: 'apps/html/src/main/html-main.ts' },
};
// 'blank' = 빈 DOCX·PPTX·XLSX 만들기(서버 [새 문서] — GenOffice 앱이 '새 문서'에 쓰는 생성기 그대로, 2026-12-01). 결과 dist/blank.cjs
const BLANK = 'blank';
// 'fonts' = 서버 PC 글꼴의 세로 크기·다른 이름(GenOffice @genoffice/font-metrics 그대로 — Docs 화면의 설치 글꼴 판단, 2026-12-02). 결과 dist/font-metrics.cjs
const FONTS = 'fonts';
// 'pivot' = 피벗 정의 읽기(GenOffice xlsx-gateway 의 parsePivotDefinition 그대로 — CLI 묶음에서는 쓰이지 않아 빠져 있다,
// 피벗 고치기·새로 고침 ../xlsx-pivot.mjs 가 읽는다, 2026-12-03). 결과 dist/pivot-tools.cjs
const PIVOT = 'pivot';
const argv = process.argv.slice(2);
const outAt = argv.indexOf('--out');
if (outAt >= 0 && !argv[outAt + 1]) { console.error('--out 뒤에 폴더를 주세요'); process.exit(1); }
const DIST = outAt >= 0 ? path.resolve(argv[outAt + 1]) : path.join(HERE, 'dist');
const args = outAt >= 0 ? argv.filter((_, i) => i !== outAt && i !== outAt + 1) : argv;
const TRANSFER = 'pptx-transfer';
// 'slide-render' = PPT 쪽 그림 미리보기(read(view='preview')) — 슬라이드 앱의 배치(buildRenderSlide)와 PDF 내보내기의 SVG 길(renderSlideToSvg)을
// 브라우저 없이(../slide-render-entry.mjs, 2026-12-16). 결과 dist/slide-render.cjs — 서버 작업자 스레드(server/pptx-preview.js)가 읽는다
const SLIDE_RENDER = 'slide-render';
// 'cli' = GenOffice CLI 묶음(genoffice.cjs — 서버의 office AI 도구가 부르는 'genoffice mcp')에 PPT 고침(packages/pptx-*)을 넣어 다시 짓는다(2026-12-30).
// GenOffice 의 packages/cli/build.mjs 가 만든 것과 같은 설정이라 다른 것은 고침뿐이다. 자리도 그 자리(vendor/genoffice/packages/cli/dist — git 이 따르지 않는 생성물)
const CLI = 'cli';
const EXTRA = [BLANK, FONTS, PIVOT, TRANSFER, SLIDE_RENDER, CLI];
const bad = args.filter((a) => !APPS[a] && !EXTRA.includes(a));
if (bad.length) { console.error(`모르는 인자: ${bad.join(' ')} (쓸 수 있는 것: ${[...Object.keys(APPS), ...EXTRA].join(' ')} --out <폴더>)`); process.exit(1); }
const all = !args.length;
const want = all ? Object.keys(APPS) : args.filter((a) => APPS[a]);

const assetPlugin = {
  name: 'electron-vite-asset',
  setup(b) {
    b.onResolve({ filter: /\?asset$/ }, async (a) => {
      const bare = a.path.replace(/\?asset$/, '');
      const r = await b.resolve(bare, { resolveDir: a.resolveDir, kind: 'import-statement' });
      if (r.errors.length) return { errors: r.errors };
      return { path: r.path, namespace: 'asset-path' };
    });
    b.onLoad({ filter: /.*/, namespace: 'asset-path' }, (a) => ({ contents: `module.exports = ${JSON.stringify(a.path)};`, loader: 'js' }));
    // vite 의 '?raw'(글 그대로)
    b.onResolve({ filter: /\?raw$/ }, async (a) => {
      const r = await b.resolve(a.path.replace(/\?raw$/, ''), { resolveDir: a.resolveDir, kind: 'import-statement' });
      return r.errors.length ? { errors: r.errors } : { path: r.path, namespace: 'raw-text' };
    });
    b.onLoad({ filter: /.*/, namespace: 'raw-text' }, async (a) => ({ contents: await (await import('node:fs/promises')).readFile(a.path, 'utf8'), loader: 'text' }));
  },
};

// PPT 엔진의 고침(2026-12-30) — 편집 화면·CLI 묶음에 모두 들어가야 한다
const PPTX_FIXES = PATCHES.filter((p) => /^packages\/pptx-(?:engine|ops|render)\//.test(p.file)).map((p) => p.id);
mkdirSync(DIST, { recursive: true });
// 셸 채널 'ai:get-settings' 의 기본값 = GenOffice 자체 defaultAiSettings()(host-process.cjs 가 클라우드 도구를 끄고 돌려준다)
if (want.length) {
  const probe = await esbuild.build({
    stdin: { contents: "import { defaultAiSettings } from './packages/ai-provider/src/providers.ts'; process.stdout.write(JSON.stringify(defaultAiSettings()))", resolveDir: GO, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
  });
  const { spawnSync } = await import('node:child_process');
  const run = spawnSync(process.execPath, ['--input-type=module', '-'], { input: probe.outputFiles[0].text, encoding: 'utf8' });
  if (run.status !== 0) { console.error('defaultAiSettings 를 읽지 못했습니다', run.stderr); process.exit(1); }
  writeFileSync(path.join(DIST, 'ai-defaults.json'), run.stdout);
}
for (const name of want) {
  const entry = path.join(GO, APPS[name].entry);
  if (!existsSync(entry)) { console.error(`없음: ${entry}`); process.exit(1); }
  const out = path.join(DIST, `${name}-main.cjs`);
  const applied = new Set();
  const t0 = Date.now();
  // 시작점: GenOffice 메인 모듈을 그대로 내보내고, 그 묶음 안의 GenOffice i18n 을 한국어로(기본 중국어 — 파일 창 제목·기본 파일 이름 등 메인이 만드는 글).
  // 같은 묶음 안 같은 모듈이라 앱 코드가 쓰는 getUiLang() 이 'ko' 가 된다(GenOffice 코드는 고치지 않음, 2026-11-30 오후)
  const stdin = {
    contents: `export * from ${JSON.stringify('./' + path.basename(entry))};\nimport { setUiLang } from '@genoffice/i18n';\nsetUiLang('ko');\n`,
    resolveDir: path.dirname(entry), sourcefile: `hwpx-${name}-entry.ts`, loader: 'ts',
  };
  const r = await esbuild.build({
    stdin, bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: out,
    alias: { electron: path.join(HERE, 'electron.cjs') },
    plugins: [assetPlugin, esbuildPatchPlugin(GO, applied)],
    define: { 'import.meta.url': '__hwpxImportMetaUrl', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"' },
    banner: { js: "const __hwpxImportMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
    logLevel: 'warning', sourcemap: false, legalComments: 'none',
    loader: { '.node': 'file', '.wasm': 'file', '.ttf': 'file', '.woff2': 'file', '.png': 'file' },
  });
  if (r.errors.length) process.exit(1);
  if (name === 'slides') assertApplied(applied, ['slides-system-family-index', 'slides-text-styles-main', 'overlay:apps/slides/src/main/hwpx-text-styles.ts', ...PPTX_FIXES]);
  writeFileSync(path.join(DIST, `${name}-main.json`), JSON.stringify({ entry: APPS[name].entry, builtAt: new Date().toISOString(), ms: Date.now() - t0, patches: [...applied] }, null, 1));
  console.log(`[electron-host] ${name} → ${path.relative(ROOT, out)} (${Date.now() - t0}ms)`);
}
// PDF 시스템 OCR 도우미(Windows.Media.Ocr win-ocr.exe / macOS Vision vision-ocr)를 resources/ocr 로 복사(저작권 없는 OS OCR 브리지)
for (const helper of ['win-ocr.exe', 'vision-ocr']) {
  const src = path.join(GO, 'packages', 'pdf2docx', 'ocr-helper', helper);
  if (existsSync(src)) {
    const dstDir = path.join(HERE, 'resources', 'ocr');
    mkdirSync(dstDir, { recursive: true });
    copyFileSync(src, path.join(dstDir, helper));
    console.log(`[electron-host] ocr → ${path.relative(ROOT, path.join(dstDir, helper))}`);
  }
}

// 빈 문서 생성기: Docs 앱의 새 문서(buildBlankDocx — apps/docs/src/renderer/file-actions.ts blankDocxBytes 와 같은 선택지는 서버가 넘긴다),
// Slides 의 'slides:new-blank'(createBlankPptx), Sheets 의 새 통합 문서(blankXlsxBuffer). 모델 호출·네트워크 없음
if (all || args.includes(BLANK)) {
  const out = path.join(DIST, 'blank.cjs');
  const t0 = Date.now();
  const r = await esbuild.build({
    stdin: {
      contents: [
        "export { buildBlankDocx } from './packages/docx-engine/src/blank.ts';",
        "export { createBlankPptx } from './packages/pptx-engine/src/blank.ts';",
        "export { blankXlsxBuffer } from './packages/xlsx-gateway/src/gateway/csv-import-xlsx.ts';",
      ].join('\n'),
      resolveDir: GO, sourcefile: 'hwpx-blank-entry.ts', loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: out,
    logLevel: 'warning', sourcemap: false, legalComments: 'none',
  });
  if (r.errors.length) process.exit(1);
  console.log(`[electron-host] blank → ${path.relative(ROOT, out)} (${Date.now() - t0}ms)`);
}

// 서버 PC 글꼴의 세로 크기(hhea·OS/2)와 다른 이름(이름표 nameID 1/16 모든 언어): GenOffice Docs 메인의 'docs:font-metrics'·'docs:font-aliases' 가 쓰는 것과 같은 모듈.
// 서버 본체가 아니라 GenOffice 하위 프로세스(host-process.cjs 의 'fonts')가 읽는다 — 첫 색인(글꼴 파일마다 이름표 읽기)이 HWPX 서버를 멈추지 않게
if (all || args.includes(FONTS)) {
  const out = path.join(DIST, 'font-metrics.cjs');
  const t0 = Date.now();
  const r = await esbuild.build({
    stdin: {
      contents: "export { configureMetricsCache, familyAliases, familyVerticalMetrics } from './packages/font-metrics/src/index.ts';",
      resolveDir: GO, sourcefile: 'hwpx-font-metrics-entry.ts', loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: out,
    logLevel: 'warning', sourcemap: false, legalComments: 'none',
  });
  if (r.errors.length) process.exit(1);
  console.log(`[electron-host] fonts → ${path.relative(ROOT, out)} (${Date.now() - t0}ms)`);
}

// GenOffice CLI(MCP stdio) — 설정은 GenOffice packages/cli/build.mjs bundle() 그대로이고 고침 표만 더한다(고침 없이 지으면 그 도구가 만든 파일과 바이트까지 같다 — 2026-12-30 확인).
// 넣는 고침은 PPT 엔진 것만(packages/pptx-*) — Docs 화면의 글꼴 고침 같은 것은 CLI 의 Word 결과를 바꾸므로 넣지 않는다
if (all || args.includes(CLI)) {
  const cliDir = realpathSync(path.join(GO, 'packages', 'cli')), dist = path.join(cliDir, 'dist');
  const linked = outAt < 0 && (existsSync(dist) ? realpathSync(dist) : dist) !== path.join(realpathSync(ROOT), 'vendor', 'genoffice', 'packages', 'cli', 'dist');
  if (linked && !all) { console.error('vendor/genoffice 가 다른 폴더를 가리킵니다 — 그 폴더의 CLI 를 덮어쓰지 않게 --out 을 주세요'); process.exit(1); }
  if (linked) console.log('[electron-host] cli 는 짓지 않음 — vendor/genoffice 가 다른 폴더를 가리킨다(--out 을 주면 짓는다)');
  else {
    const out = path.join(outAt >= 0 ? DIST : dist, 'genoffice.cjs');
    const t0 = Date.now(); const applied = new Set();
    const { cliVersionBanner, findElectronRequires, resolveCliVersion } = await import(pathToFileURL(path.join(cliDir, 'build.mjs')).href);
    const version = resolveCliVersion(process.env, JSON.parse(readFileSync(path.join(cliDir, 'package.json'), 'utf8')).version);
    const r = await esbuild.build({
      absWorkingDir: cliDir, entryPoints: [path.join(cliDir, 'src', 'cli.ts')], outfile: out,
      bundle: true, platform: 'node', target: 'node22', format: 'cjs', logLevel: 'error',
      define: { 'import.meta.url': '__cliImportMetaUrl', __GENOFFICE_VERSION__: JSON.stringify(version) },
      banner: { js: ["const __cliImportMetaUrl = require('node:url').pathToFileURL(__filename).href;", cliVersionBanner(version)].join('\n') },
      jsx: 'automatic', external: ['electron', 'jsdom', 'mermaid', '@rhwp/core'],
      loader: { '.css': 'empty', '.ttf': 'empty', '.woff': 'empty', '.woff2': 'empty', '.svg': 'empty', '.png': 'empty' },
      plugins: [{ name: 'raw-text', setup(b) {
        b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: path.resolve(a.resolveDir, a.path.replace(/\?raw$/, '')), namespace: 'raw-text' }));
        b.onLoad({ filter: /.*/, namespace: 'raw-text' }, (a) => ({ contents: readFileSync(a.path, 'utf8'), loader: 'text' }));
      } }, esbuildPatchPlugin(GO, applied, (p) => PPTX_FIXES.includes(p.id))],
    });
    if (r.errors.length) process.exit(1);
    const electron = findElectronRequires(readFileSync(out, 'utf8'));
    if (electron.length) { console.error(`CLI 묶음이 electron 을 부릅니다: ${electron.join(', ')}`); process.exit(1); }
    assertApplied(applied, PPTX_FIXES);
    writeFileSync(path.join(path.dirname(out), 'genoffice.json'), JSON.stringify({ entry: 'packages/cli/src/cli.ts', version, builtAt: new Date().toISOString(), ms: Date.now() - t0, patches: [...applied] }, null, 1));
    console.log(`[electron-host] cli → ${path.relative(ROOT, out)} (${Date.now() - t0}ms)`);
  }
}

// 피벗 정의 읽기: GenOffice 가 피벗 새로 고침에 쓰는 해석기(xlsx-pivot.ts parsePivotDefinition — 필드·축·값 집계·보기 방식·필터·그룹,
// 다시 계산할 수 없는 설정은 unsupported 이유로)와 값 머리글 기본 이름. 피벗 고치기(../xlsx-pivot.mjs)가 읽는다 — GenOffice CLI 의
// 피벗 편집(refresh_pivot·delete_visual)은 편집기 안에서만 되므로 지우고 add_pivot 으로 다시 만든다. 모델 호출·네트워크 없음
if (all || args.includes(PIVOT)) {
  const out = path.join(DIST, 'pivot-tools.cjs');
  const t0 = Date.now();
  const r = await esbuild.build({
    stdin: {
      contents: [
        "export { parsePivotDefinition } from './packages/xlsx-gateway/src/gateway/xlsx-pivot.ts';",
        "export { defaultDataFieldCaption, showDataAsIsPercent, PIVOT_AGGREGATIONS, PIVOT_SHOW_DATA_AS } from './packages/xlsx-gateway/src/domain/pivot-value-modes.ts';",
      ].join('\n'),
      resolveDir: GO, sourcefile: 'hwpx-pivot-entry.ts', loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: out,
    logLevel: 'warning', sourcemap: false, legalComments: 'none',
  });
  if (r.errors.length) process.exit(1);
  console.log(`[electron-host] pivot → ${path.relative(ROOT, out)} (${Date.now() - t0}ms)`);
}

// 기관 서식 매크로는 편집기의 슬라이드·요소 복제와 동일한 OPC 관계 및 개체 ID 처리를 쓴다.
if (all || args.includes(TRANSFER)) {
  const out = path.join(DIST, 'pptx-transfer.cjs');
  await esbuild.build({
    stdin: {
      contents: [
        "export { openPptx, savePptx, copySlide, pasteSlide, deleteSlide, copyElementData, pasteElements, ensureTableStylePart } from './packages/pptx-engine/src/index.ts';",   // deleteSlide = 매크로 '현재 장 바꾸기'(2026-12-16)
        "export { slideDurableId, elementDurableId, matchesElementRef } from './packages/pptx-engine/src/identity.ts';",
      ].join('\n'),
      resolveDir: GO, sourcefile: 'pptx-transfer.ts', loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: out,
    // [2026-12-16] 장 옮기기의 그림 종류(patches.mjs pptx-transfer-default-ct-order)가 이 묶음에도 들어가게
    plugins: [esbuildPatchPlugin(GO, new Set())],   // 작업 나무의 vendor 가 이은 폴더여도 같은 파일로(slide-render 와 같게)
    logLevel: 'warning', sourcemap: false, legalComments: 'none',
  });
  console.log(`[electron-host] pptx-transfer → ${path.relative(ROOT, out)}`);
}

// PPT 쪽 그림 미리보기 — 슬라이드 앱 메인의 배치·글꼴 폭과 렌더러의 SVG 내보내기를 한 묶음으로(GenOffice 코드는 고치지 않는다, 글꼴 찾기 고침은 slides 와 같은 patches.mjs)
if (all || args.includes(SLIDE_RENDER)) {
  const out = path.join(DIST, 'slide-render.cjs');
  const applied = new Set();
  const t0 = Date.now();
  const r = await esbuild.build({
    entryPoints: [path.join(HERE, '..', 'slide-render-entry.mjs')],
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: out,
    nodePaths: [path.join(GO, 'node_modules')],
    alias: { electron: path.join(HERE, 'electron.cjs') },
    // 작업용 사본 나무(vendor 가 접합)에서도 고침이 들도록 GenOffice 실제 경로로 견준다
    plugins: [assetPlugin, esbuildPatchPlugin(GO, applied)],
    define: { 'import.meta.url': '__hwpxImportMetaUrl', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"' },
    banner: { js: "const __hwpxImportMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
    logLevel: 'warning', sourcemap: false, legalComments: 'none',
    loader: { '.node': 'file', '.wasm': 'file', '.ttf': 'file', '.woff2': 'file', '.png': 'file' },
  });
  if (r.errors.length) process.exit(1);
  assertApplied(applied, ['slides-system-family-index', 'pptx-pie-legend-size']);
  writeFileSync(path.join(DIST, 'slide-render.json'), JSON.stringify({ entry: 'integrations/genoffice/slide-render-entry.mjs', builtAt: new Date().toISOString(), ms: Date.now() - t0, patches: [...applied] }, null, 1));
  console.log(`[electron-host] slide-render → ${path.relative(ROOT, out)} (${Date.now() - t0}ms)`);
}
