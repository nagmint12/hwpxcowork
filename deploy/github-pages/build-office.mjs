// 웹 편집기의 PPT 기능에 쓰는 묶음을 만든다. 저장소에는 만든 것을 office-dist/ 에 넣어 두고(studio/dist 와 같다) build-site.mjs 가 그것을 싣는다 — 자동 빌드는 GenOffice 를 받지 않는다.
//   node deploy/github-pages/build-office.mjs <빈 폴더>        다시 만들 때: office-dist/ 를 지우고 deploy/github-pages/office-dist 를 준다
//     engine.js   GenOffice 의 PPT 편집 메인 코드 + PPT AI 도구(genoffice mcp 의 slides·create·info·guide) + 쪽 그림 + 기관 서식의 장 옮기기.
//                 함수 하나(self.hwpxOfficeEngine)를 두기만 하고, 서비스 워커가 PPT 를 처음 쓸 때 부른다(browser/office-engine.js)
//     slides/     PPT 편집기 화면(integrations/genoffice/web-apps/slides/dist 그대로)
//     notices/    GenOffice 의 라이선스·고지
// GenOffice 원본(vendor/genoffice)과 연결 코드(integrations/genoffice)가 있어야 한다(node scripts/prepare-genoffice.mjs). 원본은 고치지 않고 묶을 때만 바꿔 끼운다:
// 바꿀 자리가 정확히 맞지 않으면 빌드를 멈춘다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const LIMIT = 6 * 1024 * 1024;   // build-worker.mjs LIMIT 와 같은 까닭(Chrome 시크릿 창의 서비스 워커 파일 한도)
const once = (text, from, to, where) => { const n = typeof from === 'string' ? text.split(from).length - 1 : (text.match(new RegExp(from.source, 'g')) || []).length; if (n !== 1) throw Error(`${where}: 바꿀 자리가 하나가 아닙니다(${n}) — ${String(from).slice(0, 80)}`); return text.replace(from, () => to); };

export async function buildOffice(out) {
  const vendor = path.join(root, 'vendor/genoffice'), link = path.join(root, 'integrations/genoffice');
  const slides = path.join(link, 'web-apps/slides/dist');
  for (const need of [path.join(vendor, 'package.json'), path.join(vendor, 'node_modules'), path.join(slides, 'index.html')]) if (!fs.existsSync(need)) throw Error(`PPT 묶음에 필요한 것이 없습니다: ${need} — node scripts/prepare-genoffice.mjs 를 먼저 실행하세요`);
  const go = fs.realpathSync(vendor);
  const { esbuildPatchPlugin, applyPatches, patchesFor, assertApplied, PATCHES } = await import(pathToFileURL(path.join(link, 'patches.mjs')).href);
  const applied = new Set();
  const src = (...parts) => path.join(go, ...parts);
  // 없어도 되는 것: 다른 문서 종류(Word·Excel·PDF)의 읽기·쓰기와 PC 의 앱·클라우드 명령. 부르면 까닭을 알린다
  const CLI = src('packages/cli/src') + path.sep;
  const ABSENT = /^(?:formats[\\/](?:docx|docx-check|docx-sections|csv|pdf|xlsx|xlsx-[\w-]+|markdown|odf|hwp|legacy-\w+|app-export|render)|commands[\\/](?:convert|docs|sheet|merge|pdf|render|search|image|media|open|selection|install|mcp|skill|capabilities)|gui)$/;
  const absent = name => `const f=()=>{throw Object.assign(new Error('웹 편집기에는 없는 기능입니다: ${name}'),{code:'NOT_IN_BROWSER'})};module.exports=new Proxy(f,{get:(t,k)=>k==='__esModule'?false:k==='then'?undefined:f});`;
  const EDITS = {   // GenOffice 소스 → 묶을 때만 바꾸는 자리
    'packages/cli/src/cli.ts': t => once(t, /return new CommandRegistry\(\)[\s\S]*?\n\}/, 'return new CommandRegistry().register(infoCommand).register(createCommand).register(slidesCommand).register(guideCommand)\n}', 'cli.ts'),
    'packages/cli/src/mcp/tools.ts': t => once(t, 'return TOOLS.map((tool) => resolveTool(tool, registry))', 'return TOOLS.filter((tool) => registry.get(tool.command)).map((tool) => resolveTool(tool, registry))', 'tools.ts'),
    // 흘려 쓰기는 Node 의 스트림이 있어야 한다 — 같은 묶음을 한 번에 만들어 쓰는 savePptx 로
    'packages/pptx-engine/src/index.ts': t => once(t, /export async function savePptxToFile\([\s\S]*?\n\}/, "export async function savePptxToFile(opened: OpenedPptx, filePath: string): Promise<void> {\n  const { writeFileSync } = await import('node:fs')\n  writeFileSync(filePath, await savePptx(opened))\n}", 'pptx-engine/index.ts'),
    // 화면의 글자 폭은 브라우저가 잰 것으로(browser/office-fonts.js). AI 가 보는 쪽 그림은 글꼴 파일로 재고 그린다
    'apps/slides/src/main/session-state.ts': t => once(t, 'if (!fontMetrics) fontMetrics = createSystemFontMetrics()', 'if (!fontMetrics) fontMetrics = screenMetrics(createSystemFontMetrics())', 'session-state.ts')
      + `\nimport { screenMetrics } from ${JSON.stringify(path.join(here, 'browser/office-fonts.js'))};\nlet plainMetrics: FontMetricsProvider | null = null\nexport const getPlainFontMetrics = (): FontMetricsProvider => (plainMetrics ??= createSystemFontMetrics())\n`,
    // 30초마다 만드는 복구 사본 대신 고칠 때마다 남긴다(browser/office.js) — 서비스 워커는 언제든 멈춘다
    'apps/slides/src/main/slides-main.ts': t => once(t, '}, 30_000)', '}, 0x7fffffff)', 'slides-main.ts'),
  };
  const entry = `
    import { setUiLang } from '@genoffice/i18n';
    setUiLang('ko');
    export { createMcpServer } from './packages/cli/src/mcp/server.ts';
    export { createContext } from './packages/cli/src/mcp/run.ts';
    export { createBlankPptx } from './packages/pptx-engine/src/blank.ts';
    export { openPptx, savePptx, copySlide, pasteSlide, deleteSlide, copyElementData, pasteElements, ensureTableStylePart } from './packages/pptx-engine/src/index.ts';
    export { slideDurableId, elementDurableId, matchesElementRef } from './packages/pptx-engine/src/identity.ts';
    export const slideRender = () => require(${JSON.stringify(path.join(link, 'slide-render-entry.mjs'))});
    export { sessions, markMetaDirty } from './apps/slides/src/main/session-state.ts';
    export const startHost = () => require(${JSON.stringify(path.join(link, 'electron-host/host-process.cjs'))});`;
  const natives = new Set([...builtinModules, ...builtinModules.map(name => 'node:' + name)]);
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, 'engine.js');
  const result = await build({
    stdin: { contents: entry, resolveDir: go, sourcefile: 'office-engine-entry.ts', loader: 'ts' },
    outfile: file, bundle: true, format: 'cjs', platform: 'browser', target: 'es2022', minify: true, charset: 'utf8', legalComments: 'none', logLevel: 'error', metafile: true,
    nodePaths: [path.join(go, 'node_modules')],
    tsconfigRaw: { compilerOptions: { strict: true, target: 'ES2022', useDefineForClassFields: true, jsx: 'react-jsx' } },   // 파일마다 tsconfig 를 찾게 두면 "use strict" 가 붙고 안 붙는 것이 지을 때마다 달라진다
    supported: { 'dynamic-import': false },   // 서비스 워커에서는 import() 가 막혀 있다 — 모두 require 로
    banner: { js: '/* GenOffice (Apache-2.0, Copyright 2026 Mainfunc, Inc.) — office-notices/ */\nself.hwpxOfficeEngine=function(require,process,setImmediate,document){const module={exports:{}},exports=module.exports;' },
    footer: { js: 'return module.exports};' },
    define: { 'import.meta.url': '"file:///office/engine.js"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"', 'process.env.NODE_ENV': '"production"', __dirname: '"/office"', __filename: '"/office/engine.js"' },
    loader: { '.node': 'empty', '.wasm': 'empty', '.ttf': 'empty', '.woff': 'empty', '.woff2': 'empty', '.png': 'empty', '.css': 'empty' },
    plugins: [{ name: 'office-browser', setup(b) {
      b.onResolve({ filter: /\?asset$/ }, args => ({ path: args.path, namespace: 'asset' }));
      b.onLoad({ filter: /.*/, namespace: 'asset' }, () => ({ contents: 'module.exports="/office/none"' }));
      b.onResolve({ filter: /\?raw$/ }, async args => ({ path: (await b.resolve(args.path.slice(0, -4), { resolveDir: args.resolveDir, kind: 'import-statement' })).path, namespace: 'raw' }));
      b.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }));
      b.onResolve({ filter: /^office-source:/ }, args => ({ path: src(args.path.slice(14)) }));
      b.onLoad({ filter: /slide-render-entry\.mjs$/ }, args => ({ contents: once(fs.readFileSync(args.path, 'utf8').replace('import { getFontMetrics,', 'import { getPlainFontMetrics,'), 'metrics: getFontMetrics()', 'metrics: getPlainFontMetrics()', 'slide-render-entry.mjs'), loader: 'js', resolveDir: path.dirname(args.path) }));
      b.onResolve({ filter: /^electron$/ }, () => ({ path: path.join(link, 'electron-host/electron.cjs') }));
      b.onResolve({ filter: /^(?:undici|codepage|pdfjs-dist(?:\/.*)?|jsdom|@rhwp\/core|mermaid)$/ }, args => ({ path: args.path.replace(/\.mjs$/, ''), namespace: 'absent' }));
      b.onResolve({ filter: /^[\w@]/ }, args => (natives.has(args.path) ? { path: args.path, external: true } : undefined));
      b.onResolve({ filter: /^\.\.?\// }, args => {
        const target = path.resolve(args.resolveDir, args.path).replace(/\.ts$/, '');
        if (target.startsWith(CLI) && ABSENT.test(target.slice(CLI.length))) return { path: 'cli/' + target.slice(CLI.length).split(path.sep).join('/'), namespace: 'absent' };
      });
      b.onLoad({ filter: /.*/, namespace: 'absent' }, args => ({ contents: args.path === 'cli/gui' ? 'export const assertNotOpenInGui=()=>{};export const guiSession=()=>null;' : absent(args.path), loader: 'js' }));
      b.onLoad({ filter: /electron-host[\\/]host-process\.cjs$/ }, args => ({ contents: once(fs.readFileSync(args.path, 'utf8'), 'const m = require(path.join(DIST, `${app}-main.cjs`));',
        `if (app !== 'slides') throw new Error('웹 편집기에는 없는 문서 종류입니다: ' + app);\n  const m = require(${JSON.stringify(src('apps/slides/src/main/slides-main.ts'))});`, 'host-process.cjs'), loader: 'js', resolveDir: path.dirname(args.path) }));
      // 쪽 그림이 쓰는 document 대역은 이 묶음 안에만 둔다 — 서비스 워커 전체에 두면 PDF 변환 같은 다른 코드가 화면이 있는 줄 안다
      b.onLoad({ filter: /slide-render-shim\.mjs$/ }, args => ({ contents: once(fs.readFileSync(args.path, 'utf8'), "typeof globalThis.document === 'undefined'", 'false', 'slide-render-shim.mjs'), loader: 'js' }));
      b.onLoad({ filter: /\.ts$/ }, args => {
        const relative = path.relative(go, args.path).split(path.sep).join('/');
        if (!Object.hasOwn(EDITS, relative)) return;
        const patches = patchesFor(args.path, go); for (const p of patches) applied.add(p.id);
        applied.add('web:' + relative);
        return { contents: EDITS[relative](applyPatches(fs.readFileSync(args.path, 'utf8'), patches)), loader: 'ts', resolveDir: path.dirname(args.path) };
      });
    } }, esbuildPatchPlugin(go, applied)],
  });
  assertApplied(applied, [...Object.keys(EDITS).map(name => 'web:' + name), 'slides-system-family-index', 'slides-text-styles-main']);
  // 묶은 PC 의 경로가 남지 않았는지(공개 사이트에 나간다)
  const text = fs.readFileSync(file, 'utf8');
  for (const p of [root, go]) for (const form of [p, p.split('\\').join('/'), p.split('\\').join('\\\\')]) if (text.includes(form)) throw Error('PPT 묶음에 빌드 경로가 남았습니다: ' + form);
  const bytes = fs.statSync(file).size;
  if (/[^.\w$]import\s*\(/.test(text)) throw Error('PPT 묶음에 import() 가 남았습니다 — 서비스 워커에서 멈춥니다');
  if (bytes > LIMIT) throw Error(`PPT 묶음이 너무 큽니다: ${bytes} B (6MiB 넘음 — Chrome 시크릿 창에서 등록 실패)`);
  fs.cpSync(slides, path.join(out, 'slides'), { recursive: true });
  fs.mkdirSync(path.join(out, 'notices'), { recursive: true });
  const third = src('apps/shell/build/THIRD-PARTY-NOTICES.txt');
  if (!fs.existsSync(third)) throw Error('GenOffice 제3자 고지가 없습니다 — node scripts/prepare-genoffice.mjs 를 먼저 실행하세요');
  for (const [from, to] of [[src('LICENSE'), 'genoffice-LICENSE.txt'], [src('NOTICE'), 'genoffice-NOTICE.txt'], [src('LICENSE-UNICODE.txt'), 'genoffice-LICENSE-UNICODE.txt'], [third, 'genoffice-THIRD-PARTY-NOTICES.txt']]) fs.copyFileSync(from, path.join(out, 'notices', to));
  fs.writeFileSync(path.join(out, 'notices', 'genoffice.md'), ['# GenOffice (Apache License 2.0)', '',
    '웹 편집기의 PPT 기능은 GenOffice(https://github.com/genspark-ai/genoffice, Copyright 2026 Mainfunc, Inc.)를 빌드한 것을 씁니다.', '',
    '- 라이선스 전문: genoffice-LICENSE.txt · NOTICE: genoffice-NOTICE.txt · 유니코드 자료: genoffice-LICENSE-UNICODE.txt', '- 제3자 구성 요소 고지: genoffice-THIRD-PARTY-NOTICES.txt', '',
    'HWPX Cowork 가 바꾼 점(GenOffice 원본 소스는 고치지 않았고, 아래는 빌드할 때만 넣습니다):',
    '- Electron 대신 HWPX Cowork 의 연결 코드를 끼워 브라우저의 서비스 워커에서 돌게 했습니다. Word·Excel·PDF 처리와 클라우드·데스크톱 명령은 뺐습니다.',
    '- 편집 화면의 글자 폭을 브라우저가 잰 폭으로 배치합니다. PPTX 저장을 한 번에 쓰는 함수로 바꾸고, 30초마다 만드는 복구 사본 대신 고칠 때마다 남기게 했습니다.',
    ...PATCHES.filter(p => applied.has(p.id)).map(p => `- ${p.file}: ${p.summary}.`), ''].join('\n'));
  const info = { bytes, sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), applied: [...applied].sort() };
  fs.writeFileSync(path.join(out, 'engine.json'), JSON.stringify(info, null, 1) + '\n');
  return { ...info, metafile: result.metafile };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] || '');
  if (!process.argv[2] || (fs.existsSync(out) && fs.readdirSync(out).length)) throw Error('비어 있는 출력 폴더를 지정하세요.');
  const { metafile, ...info } = await buildOffice(out);
  console.log('[pages] PPT 묶음', JSON.stringify(info));
}
