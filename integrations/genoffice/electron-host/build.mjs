// [hwpx-cowork] GenOffice 앱(Slides·PDF·Sheets·Markdown·HTML)의 메인 프로세스 코드를 Node 서버용으로 묶는다(GenOffice 코드는 고치지 않음, 2026-11-30).
//   runtime\node.exe integrations/genoffice/electron-host/build.mjs [slides] [pdf]
// 'electron' 은 electron.cjs(대역)로, electron-vite 의 '?asset' 은 실제 파일 경로 글로 바꾼다. 결과 dist/<앱>-main.cjs(생성물 — 손으로 고치지 않음)
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const GO = path.join(ROOT, 'vendor', 'genoffice');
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
const args = process.argv.slice(2);
const bad = args.filter((a) => !APPS[a] && a !== BLANK);
if (bad.length) { console.error(`모르는 인자: ${bad.join(' ')} (쓸 수 있는 것: ${[...Object.keys(APPS), BLANK].join(' ')})`); process.exit(1); }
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

mkdirSync(path.join(HERE, 'dist'), { recursive: true });
// 셸 채널 'ai:get-settings' 의 기본값 = GenOffice 자체 defaultAiSettings()(host-process.cjs 가 클라우드 도구를 끄고 돌려준다)
if (want.length) {
  const probe = await esbuild.build({
    stdin: { contents: "import { defaultAiSettings } from './packages/ai-provider/src/providers.ts'; process.stdout.write(JSON.stringify(defaultAiSettings()))", resolveDir: GO, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
  });
  const { spawnSync } = await import('node:child_process');
  const run = spawnSync(process.execPath, ['--input-type=module', '-'], { input: probe.outputFiles[0].text, encoding: 'utf8' });
  if (run.status !== 0) { console.error('defaultAiSettings 를 읽지 못했습니다', run.stderr); process.exit(1); }
  writeFileSync(path.join(HERE, 'dist', 'ai-defaults.json'), run.stdout);
}
for (const name of want) {
  const entry = path.join(GO, APPS[name].entry);
  if (!existsSync(entry)) { console.error(`없음: ${entry}`); process.exit(1); }
  const out = path.join(HERE, 'dist', `${name}-main.cjs`);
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
    plugins: [assetPlugin],
    define: { 'import.meta.url': '__hwpxImportMetaUrl', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"' },
    banner: { js: "const __hwpxImportMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
    logLevel: 'warning', sourcemap: false, legalComments: 'none',
    loader: { '.node': 'file', '.wasm': 'file', '.ttf': 'file', '.woff2': 'file', '.png': 'file' },
  });
  if (r.errors.length) process.exit(1);
  writeFileSync(path.join(HERE, 'dist', `${name}-main.json`), JSON.stringify({ entry: APPS[name].entry, builtAt: new Date().toISOString(), ms: Date.now() - t0 }, null, 1));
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
  const out = path.join(HERE, 'dist', 'blank.cjs');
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
