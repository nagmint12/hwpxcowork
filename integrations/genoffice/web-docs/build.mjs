// [hwpx-cowork] GenOffice Docs 화면을 웹용으로 빌드한다 — 시험판.
//   runtime\node.exe integrations/genoffice/web-docs/build.mjs            (vite 빌드 + 다리)
//   runtime\node.exe integrations/genoffice/web-docs/build.mjs --bridge-only   (다리만 다시 — vite 빌드는 그대로)
// 결과 integrations/genoffice/web-docs/dist/ 는 생성물이다(손으로 고치지 않는다).
//  1) vendor/genoffice/apps/docs 의 vite.renderer.config.ts 그대로 `vite build --base ./`
//  2) GenOffice shared/ipc.ts 의 DesktopApi 를 TypeScript 검사기로 읽어 메서드·반환 꼴 표 → bridge-template.js 에 넣어 dist/hwpx-bridge.js
//  3) dist/index.html 에 다리 스크립트를 편집기 모듈보다 앞에 넣는다
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertApplied, vitePatchPlugin } from '../patches.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const GO = path.join(ROOT, 'vendor', 'genoffice');
const DOCS = path.join(GO, 'apps', 'docs');
// --out <폴더>: 결과를 그 폴더에(시험용 — 운영이 내려주는 web-docs/dist 를 건드리지 않는다. 시험 서버는 HWPX_GENOFFICE_WEB_DOCS=<폴더>)
const argv = process.argv.slice(2);
const outAt = argv.indexOf('--out');
if (outAt >= 0 && !argv[outAt + 1]) { console.error('--out 뒤에 폴더를 주세요'); process.exit(1); }
const DIST = outAt >= 0 ? path.resolve(argv[outAt + 1]) : path.join(HERE, 'dist');

const args = outAt >= 0 ? argv.filter((_, i) => i !== outAt && i !== outAt + 1) : argv;
const known = new Set(['--bridge-only']);
const bad = args.filter((a) => !known.has(a));
if (bad.length) { console.error(`모르는 인자: ${bad.join(' ')} (쓸 수 있는 것: ${[...known].join(' ')})`); process.exit(1); }
const bridgeOnly = args.includes('--bridge-only');

if (!bridgeOnly) {
  const vite = path.join(GO, 'node_modules', 'vite', 'dist', 'node', 'index.js');
  if (!existsSync(vite)) { console.error('vendor/genoffice 에 vite 가 없습니다 — vendor/genoffice 에서 npm ci --ignore-scripts'); process.exit(1); }
  // vite.renderer.config.ts 그대로(`vite build -c vite.renderer.config.ts --base ./` 와 같음) + 빌드할 때만 덧대는 고침(../patches.mjs — 2026-12-02 PC 글꼴)
  const { build } = await import(pathToFileURL(vite).href);
  const applied = new Set();
  const cwd = process.cwd();
  process.chdir(DOCS);   // 설정의 root:'src/renderer' 는 작업 폴더 기준(예전 CLI 를 cwd: DOCS 로 돌린 것과 같게)
  try {
    await build({ configFile: path.join(DOCS, 'vite.renderer.config.ts'), base: './', logLevel: 'warn', build: { outDir: DIST, emptyOutDir: true }, plugins: [vitePatchPlugin(GO, applied)] });
  } catch (e) {
    console.error(`vite build 실패: ${e?.message || e}`); process.exit(1);
  } finally { process.chdir(cwd); }
  assertApplied(applied, ['docs-installed-localized-face']);
}
if (!existsSync(path.join(DIST, 'index.html'))) { console.error('dist/index.html 이 없습니다 — --bridge-only 없이 먼저 빌드'); process.exit(1); }

// ---- DesktopApi 표
const require = createRequire(path.join(GO, 'package.json'));
const ts = require('typescript');
const ipc = path.join(DOCS, 'src', 'shared', 'ipc.ts');
const program = ts.createProgram([ipc], { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, strict: true });
const checker = program.getTypeChecker();
let iface = null;
ts.forEachChild(program.getSourceFile(ipc), (n) => { if (ts.isInterfaceDeclaration(n) && n.name.text === 'DesktopApi') iface = n; });
if (!iface) { console.error('DesktopApi 를 찾지 못했습니다'); process.exit(1); }
const api = {};
for (const sym of checker.getPropertiesOfType(checker.getTypeAtLocation(iface))) {
  const t = checker.getTypeOfSymbolAtLocation(sym, iface).getNonNullableType();
  const sig = t.getCallSignatures()[0];
  if (!sig) { api[sym.name] = { kind: 'value' }; continue; }
  let ret = checker.getReturnTypeOfSignature(sig); let promise = false;
  if (ret.getSymbol()?.name === 'Promise') { promise = true; ret = checker.getTypeArguments(ret)[0]; }
  const str = checker.typeToString(ret, undefined, ts.TypeFormatFlags.NoTruncation);
  const nn = ret.getNonNullableType();
  const nullable = ret.isUnion() ? ret.types.some((x) => x.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) : !!(ret.flags & (ts.TypeFlags.Null | ts.TypeFlags.Any | ts.TypeFlags.Unknown));
  let kind;
  if (checker.isArrayType(nn)) kind = 'array';
  else if (!promise && nn.getCallSignatures().length) kind = 'unsubscribe';
  else if (nullable || str.includes('null')) kind = 'null';
  else if (str === 'void' || str === 'undefined') kind = 'void';
  else if (nn.flags & ts.TypeFlags.BooleanLike) kind = 'false';
  else if (str === 'number') kind = 'zero';
  else if (str === 'string') kind = 'string';
  else if (checker.getIndexInfosOfType(nn).length || /^Record<|^\{ \[/.test(str)) kind = 'object';
  else if (nn.getProperty?.('ok')) kind = 'notok';
  else if (nn.flags & ts.TypeFlags.Object) kind = 'required'; // null 이면 안 되는 객체 — 다리가 값을 직접 줘야 한다(아래 검사)
  else kind = 'null';
  api[sym.name] = { kind, promise, type: str.slice(0, 200) };
}
// preload 에만 있는 이름(인터페이스 밖)도 빈 답으로
const preload = readFileSync(path.join(DOCS, 'src', 'preload', 'index.ts'), 'utf8');
const body = preload.slice(preload.indexOf('const api: DesktopApi = {'), preload.indexOf('contextBridge.exposeInMainWorld'));
for (const m of body.matchAll(/^ {2}([a-zA-Z]+):/gm)) if (!api[m[1]]) api[m[1]] = { kind: m[1].startsWith('on') ? 'unsubscribe' : 'null', promise: !m[1].startsWith('on') };

const template = readFileSync(path.join(HERE, 'bridge-template.js'), 'utf8');
if (!template.includes('/*__API__*/ {}')) { console.error('bridge-template.js 의 /*__API__*/ 자리가 없습니다'); process.exit(1); }
// null 이 될 수 없는 객체를 돌려주는 메서드는 다리(own)가 값을 줘야 한다 — 빠진 것이 있으면 빌드를 멈춘다(GenOffice 판이 바뀌어 새로 생긴 경우)
const ownBlock = template.slice(template.indexOf('var own = {'), template.indexOf('var desktop = {}'));
const ownNames = new Set([...ownBlock.matchAll(/^ {4}([a-zA-Z]+):/gm)].map((m) => m[1]));
const missing = Object.entries(api).filter(([n, a]) => a.kind === 'required' && !ownNames.has(n));
if (missing.length) { console.error(`다리가 값을 줘야 하는 메서드: ${missing.map(([n, a]) => `${n} → ${a.type}`).join(' · ')}`); process.exit(1); }
// GenOffice 자체 기본값(AI 설정)을 그대로 — esbuild 로 providers.ts 를 묶어 한 번 돌린다. 클라우드 도구는 끈다
const esbuild = require('esbuild');
const probe = await esbuild.build({
  stdin: { contents: "import { defaultAiSettings } from './packages/ai-provider/src/providers.ts'; process.stdout.write(JSON.stringify(defaultAiSettings()))", resolveDir: GO, loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
});
const run = spawnSync(process.execPath, ['--input-type=module', '-'], { input: probe.outputFiles[0].text, encoding: 'utf8' });
if (run.status !== 0) { console.error('GenOffice defaultAiSettings 를 읽지 못했습니다', run.stderr); process.exit(1); }
const aiSettings = { ...JSON.parse(run.stdout), gskToolsEnabled: false };
writeFileSync(path.join(DIST, 'hwpx-bridge.js'), template.replace('/*__API__*/ {}', JSON.stringify(api)).replace('/*__DEFAULTS__*/ {}', JSON.stringify({ aiSettings })));

// ---- index.html: 다리를 편집기 모듈 앞에, AI 진입점 숨김 CSS 를 편집기 CSS 뒤에
writeFileSync(path.join(DIST, 'hwpx-bridge.css'), readFileSync(path.join(HERE, 'bridge.css'), 'utf8'));
let html = readFileSync(path.join(DIST, 'index.html'), 'utf8');
if (!html.includes('hwpx-bridge.js')) {
  html = html.replace(/<script type="module"/, '<script src="./hwpx-bridge.js"></script>\n    <script type="module"');
  html = html.replace('<html lang="zh-CN">', '<html lang="ko">');
  html = html.replace('</head>', '    <link rel="stylesheet" href="./hwpx-bridge.css">\n  </head>');
  // 다리가 토큰을 붙여 받은 문서를 blob: 주소로 넘긴다 — 편집기의 fetch 가 그 주소를 읽게 connect-src 에 blob: 을 더한다
  html = html.replace(/connect-src 'self'/, "connect-src 'self' blob:");
  writeFileSync(path.join(DIST, 'index.html'), html);
}
const head = spawnSync('git', ['-C', GO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
writeFileSync(path.join(DIST, 'BUILD.json'), JSON.stringify({ genoffice: head, builtAt: new Date().toISOString(), bridgeMethods: Object.keys(api).length, kinds: Object.values(api).reduce((a, x) => ((a[x.kind] = (a[x.kind] || 0) + 1), a), {}) }, null, 1));
console.log(`[web-docs] dist 준비 — 다리 메서드 ${Object.keys(api).length}개, GenOffice ${head.slice(0, 10)}`);
