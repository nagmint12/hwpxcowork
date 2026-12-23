// [hwpx-cowork] GenOffice Slides·PDF·Sheets·Markdown·HTML 화면을 웹 탭용으로 빌드한다(2026-11-30, GenOffice 코드는 고치지 않음).
//   runtime\node.exe integrations/genoffice/web-apps/build.mjs [slides] [pdf] [sheets] [markdown] [html] [--preload-only]
//  1) apps/<앱>/vite.renderer.config.ts 그대로 vite build --base ./  → web-apps/<앱>/dist(생성물)
//  2) GenOffice preload(apps/<앱>/src/preload/index.ts)를 브라우저용으로 묶되 'electron' 은 electron-renderer.js(HTTP IPC 대역)로 → dist/hwpx-preload.js
//  3) index.html: preload 를 화면 모듈보다 앞에, AI 단추 숨김 CSS, CSP connect-src 에 blob:
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertApplied, esbuildPatchPlugin, vitePatchPlugin } from '../patches.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const GO = path.join(ROOT, 'vendor', 'genoffice');
const require = createRequire(path.join(GO, 'package.json'));
const esbuild = require('esbuild');

const APPS = ['slides', 'pdf', 'sheets', 'markdown', 'html'];
const argv = process.argv.slice(2);
// --out <폴더>: 결과를 <폴더>/<앱>/dist 에(시험용 — 운영이 내려주는 web-apps/<앱>/dist 를 건드리지 않는다. 시험 서버는 HWPX_GENOFFICE_WEB_APPS=<폴더>)
const outAt = argv.indexOf('--out');
const OUT_ROOT = outAt >= 0 ? path.resolve(argv[outAt + 1] || '') : HERE;
if (outAt >= 0 && !argv[outAt + 1]) { console.error('--out 뒤에 폴더를 주세요'); process.exit(1); }
const args = outAt >= 0 ? argv.filter((_, i) => i !== outAt && i !== outAt + 1) : argv;
const flags = new Set(['--preload-only']);
const bad = args.filter((a) => !APPS.includes(a) && !flags.has(a));
if (bad.length) { console.error(`모르는 인자: ${bad.join(' ')} (쓸 수 있는 것: ${[...APPS, ...flags].join(' ')})`); process.exit(1); }
const preloadOnly = args.includes('--preload-only');
const want = args.filter((a) => APPS.includes(a));
// 빌드 때 덧대는 고침(../patches.mjs) 중 앱마다 꼭 들어가야 하는 것(2026-12-07 Slides 글 스타일)
const REQUIRED = {
  slides: {
    renderer: ['slides-text-styles-ctx', 'slides-text-styles-ribbon', 'overlay:apps/slides/src/renderer/hwpx-text-styles.tsx', 'overlay:apps/slides/src/renderer/hwpx-text-styles.css'],
    preload: ['slides-text-styles-preload'],
  },
  // 2026-12-21 사용자 지시 '자동 OCR 끄기'
  pdf: { renderer: ['pdf-no-auto-ocr'], preload: [] },
};

for (const name of want.length ? want : APPS) {
  const appDir = path.join(GO, 'apps', name);
  const dist = path.join(OUT_ROOT, name, 'dist');
  if (!preloadOnly) {
    // vite.renderer.config.ts 그대로(`vite build -c vite.renderer.config.ts --base ./` 와 같음) + 빌드할 때만 덧대는 고침(web-docs/build.mjs 와 같은 길)
    const { build } = await import(pathToFileURL(path.join(GO, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
    const applied = new Set();
    const cwd = process.cwd();
    process.chdir(appDir);
    try {
      await build({ configFile: path.join(appDir, 'vite.renderer.config.ts'), base: './', logLevel: 'warn', build: { outDir: dist, emptyOutDir: true }, plugins: [vitePatchPlugin(GO, applied)] });
    } catch (e) {
      console.error(`${name}: vite build 실패: ${e?.message || e}`); process.exit(1);
    } finally { process.chdir(cwd); }
    if (REQUIRED[name]) assertApplied(applied, REQUIRED[name].renderer);
  }
  if (!existsSync(path.join(dist, 'index.html'))) { console.error(`${name}: dist/index.html 이 없습니다 — --preload-only 없이 먼저 빌드`); process.exit(1); }
  const preApplied = new Set();
  const pre = await esbuild.build({
    entryPoints: [path.join(appDir, 'src', 'preload', 'index.ts')], bundle: true, platform: 'browser', format: 'iife', target: 'es2022',
    outfile: path.join(dist, 'hwpx-preload.js'), alias: { electron: path.join(HERE, 'electron-renderer.js') },
    plugins: [esbuildPatchPlugin(GO, preApplied)],
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning', legalComments: 'none',
  });
  if (pre.errors.length) process.exit(1);
  if (REQUIRED[name]) assertApplied(preApplied, REQUIRED[name].preload);
  copyFileSync(path.join(ROOT, 'integrations', 'genoffice', 'web-docs', 'bridge.css'), path.join(dist, 'hwpx-bridge.css'));
  let html = readFileSync(path.join(dist, 'index.html'), 'utf8');
  if (!html.includes('hwpx-preload.js')) {
    html = html.replace(/<script type="module"/, '<script src="./hwpx-preload.js"></script>\n    <script type="module"');
    html = html.replace(/<html lang="[^"]*">/, '<html lang="ko">');
    html = html.replace('</head>', '    <link rel="stylesheet" href="./hwpx-bridge.css">\n  </head>');
    html = html.replace(/connect-src 'self'/, "connect-src 'self' blob:");
  }
  // HTML 앱: 미리보기 틀은 html-preview: 만 허락돼 있다 — 웹에서는 그 주소를 서버 주소('self' — 출처 없는 격리 문서로 내준다)로 바꿔 부르고,
  // 인쇄도 같은 서버의 격리 주소를 숨은 틀로 연다(electron-renderer.js printViaBrowser). 여러 번 빌드해도 한 번만
  if (/frame-src html-preview:/.test(html) && !/frame-src 'self'/.test(html)) html = html.replace(/frame-src html-preview:/, "frame-src 'self' html-preview:");
  writeFileSync(path.join(dist, 'index.html'), html);
  const head = spawnSync('git', ['-C', GO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(path.join(dist, 'BUILD.json'), JSON.stringify({ app: name, genoffice: head, builtAt: new Date().toISOString() }, null, 1));
  console.log(`[web-apps] ${name} → ${path.relative(ROOT, dist)}`);
}
