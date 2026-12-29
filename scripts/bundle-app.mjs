// 앱 묶음(payload/app)의 Node 코드를 파일 몇십 개로 묶고, 묶인 꾸러미(node_modules)와 원래 파일을 지운다(2026-12-18 사용자 지시 '파일 묶기 진행').
// 까닭: Windows 앱 설치는 약 11,900 파일을 풀고 백신이 파일마다 검사한다 — 파일이 많을수록 설치가 오래 멈춘 듯 보였다(설치 보고 '10분 멈춤').
//   node scripts/bundle-app.mjs <app 폴더> [--esbuild <esbuild 꾸러미 폴더>] [--desktop-source <앱 본체 폴더>] [--keep-going]
// 결과(app 기준):
//   bundle/<자리>.mjs·bundle/chunk-*.mjs  묶음(모든 ESM 시작 파일을 한 번에, 코드 나누기 켬 — 같은 모듈은 한 벌)
//   시작 파일(경로로 띄우거나 부르는 파일)은 제자리에 남고 내용은 그 묶음을 다시 내보내는 몇 줄(export * from '../bundle/…')
//   GenOffice 다리 integrations/genoffice/electron-host/host-process.cjs 는 CommonJS 로 제자리에 묶는다(__dirname 이 그대로 맞게)
//   묶음에 들어간 원래 파일은 지우고, node_modules 는 경로로 읽는 꾸러미(KEEP_PACKAGES)만 남긴다
//   지운 꾸러미의 라이선스 글은 ../NOTICES/node_modules-licenses.txt 에 모은다
//   실행기 ZIP(/api/worker-package)은 원래 파일로 미리 만들어 server/worker-package.zip 에 둔다(server/worker-package.js 가 먼저 본다)
// 묶인 코드의 import.meta.url·dirname·filename 은 '원래 파일 자리'로 바꿔 넣는다 — 묶기 전과 같은 경로로 풀린다(모든 묶음 파일이 bundle/ 한 곳에 있다).
// 코드 나누기(splitting)를 켠다: 끄면 esbuild 가 동적 import 대상을 게으른 초기화 함수로 감싸는데, 그 안에 든 zod v4 를 MCP SDK
// 가 다시 내보내기 사슬로 읽을 때 초기화를 부르지 않아 'Class2 is not a constructor' 로 멈췄다(2026-12-03 확인 — scripts/bundle-server.mjs).
// 점검(하나라도 걸리면 멈춘다 — 앱을 만들지 않는다): 묶음 밖에 남은 우리 Node 파일이 지운 파일·꾸러미를 부르는지, 지운 파일 이름을 경로 글로 쓰는 곳,
// 묶인 꾸러미의 __dirname·import.meta, 메서드 섞기 차례, 빌드 PC 경로.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const app = path.resolve(args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) || '');
const BUNDLE = 'bundle';
const bundleDir = path.join(app, BUNDLE);
const posix = (p) => p.split(path.sep).join('/');
const rel = (abs) => posix(path.relative(app, abs));

// 경로로 읽는 꾸러미 — 지우지 않고 묶지 않는다:
//   @resvg/resvg-wasm  require.resolve('…/index_bg.wasm') 로 wasm 을 찾는다(figure-svg-worker·mcp2/pictures·preview·pptx-preview·engine/pdf2/png)
//   unpdf              engine/pdf2/scene.js 가 파일 경로로도 부르고, server/pdf-convert.js 가 있는지 보고, dist/pdfjs.mjs 를 브라우저에 준다
//   vue                브라우저에 파일 그대로 준다(server/index.js /vendor/vue.esm-browser.prod.js)
// onnxruntime-web·onnxruntime-common(2026-12-21 PDF OCR — engine/pdf2/paddleocr.js 가 createRequire 로 자리를 찾아 그 dist 의 wasm 을 읽는다)
export const KEEP_PACKAGES = ['@resvg/resvg-wasm', 'unpdf', 'vue', 'onnxruntime-web', 'onnxruntime-common'];
// 묶지 않는 이름(설치돼 있지 않은 선택 의존성·Electron 안에서만 있는 것) — 부르면 그때 없다고 나는 것이 묶기 전과 같다
const EXTERNAL = [...KEEP_PACKAGES, 'bufferutil', 'utf-8-validate', 'esbuild', 'canvas', 'supports-color', 'electron'];

// ESM 시작 파일: 프로세스·작업자·다른 프로그램이 경로로 띄우거나 부르는 파일(있는 것만). 이 경로는 사용자 설정(MCP 연결)에도 적혀 있어 바꾸지 않는다
const ENTRY_FILES = [
  'server/index.js', 'server/launcher.js',                       // 앱이 portable/personal.mjs → launcher → fork(index.js)
  'server/codex-mcp.js', 'server/mcp-stdio.js', 'server/personal-stdio.js',   // AI CLI·MCP 클라이언트가 띄움(personal-stdio 경로는 사용자 MCP 설정에 적힘)
  'server/desktop-pipe.js', 'server/bridge.js',                   // Electron 본체·cli/connection.mjs 가 경로로 부름
  'server/watchdog.js', 'server/control-cli.js',
  'server/mcp2/pictures.js', 'server/mcp2/preview.js',            // new Worker(new URL(import.meta.url)) — 자기 자신을 작업자로 띄움
  'integrations/google-drive/desktop/electron.mjs',               // Electron 본체가 부름
  'engine/pdf2/index.js',                                          // server/pdf-convert.js pdf2Available() 이 있는지 본다
  'engine/pdf2/pptx.js',                                           // server/pdf-pptx.js pdfPptxEngines() 가 있는지 본다(2026-12-29)
];
const ENTRY_GLOBS = [
  (r) => /^server\/[^/]+-worker\.js$/.test(r),                    // new Worker(…-worker.js)
  (r) => /^(scripts|cli|portable)\/[^/]+\.mjs$/.test(r),           // node <경로>(앱 본체·설치 도우미·.cmd·npm 명령)
  (r) => /^agent\/\.claude\/[^/]+\.mjs$/.test(r),                 // Claude Code 훅
];
// CommonJS 시작 파일 — 제자리에 묶는다(그 파일 자신의 __dirname 이 그대로)
const CJS_ENTRIES = ['integrations/genoffice/electron-host/host-process.cjs'];
// 지워도 되는 자리(묶음에 들어간 .js·.mjs·.cjs 만) — web/·studio/·vendor/·electron-host/dist·브라우저 앱은 묶음과 상관없이 그대로
const DELETABLE = (r) => /\.(m?js|cjs)$/.test(r) && (
  /^(server|engine)\//.test(r)
  || /^(scripts|cli|portable)\/[^/]+$/.test(r)
  || /^agent\/\.claude\/[^/]+$/.test(r)
  || /^integrations\/genoffice\/[^/]+$/.test(r)
  || /^integrations\/genoffice\/electron-host\/[^/]+$/.test(r)
  || /^integrations\/google-drive\/desktop\/[^/]+$/.test(r)
);
// 우리 Node 코드가 있는 자리(묶음 밖에 남은 파일 점검 대상)
const OUR_NODE = (r) => /\.(m?js|cjs)$/.test(r) && !r.startsWith(`${BUNDLE}/`) && (
  /^(server|engine|scripts|cli|portable|agent)\//.test(r)
  || /^integrations\/genoffice\/[^/]+$/.test(r)
  || /^integrations\/genoffice\/electron-host\/[^/]+$/.test(r)
  || /^integrations\/google-drive\//.test(r)
);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out); else out.push(full);
  }
  return out;
}
const fail = (msg) => { throw new Error(msg); };

/** esbuild: 지정한 폴더 → 루트 node_modules → GenOffice 의 것 */
function loadEsbuild() {
  const dir = [opt('--esbuild'), path.join(root, 'node_modules/esbuild'), path.join(root, 'vendor/genoffice/node_modules/esbuild')]
    .find((d) => d && fs.existsSync(path.join(d, 'package.json')));
  if (!dir) fail('esbuild 가 없습니다 — scripts/prepare-genoffice.mjs 로 GenOffice 를 준비하거나 --esbuild <폴더>');
  return createRequire(path.join(dir, 'package.json'))(dir);
}

const isNodeModules = (abs) => rel(abs).startsWith('node_modules/');
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/[^\n]*/g, '$1');

// 묶인 우리 코드의 import.meta.url·dirname·filename → 원래 파일 자리(bundle/ 기준 상대 경로)
const selfMeta = {
  name: 'hwpx-self-meta',
  setup(build) {
    build.onLoad({ filter: /\.m?js$/ }, (a) => {
      if (isNodeModules(a.path)) return null;
      const text = fs.readFileSync(a.path, 'utf8');
      if (!text.includes('import.meta.')) return null;
      const fileUrl = `new URL(${JSON.stringify(posix(path.relative(bundleDir, a.path)))}, import.meta.url).href`;
      const contents = text
        .replaceAll('import.meta.url', fileUrl)
        .replaceAll('import.meta.filename', `__hwpxFileURLToPath(${fileUrl})`)
        .replaceAll('import.meta.dirname', `__hwpxPathDirname(__hwpxFileURLToPath(${fileUrl}))`);
      return { contents, loader: 'js', resolveDir: path.dirname(a.path) };
    });
  },
};
const BANNER = "import { createRequire as __hwpxCreateRequire } from 'node:module'; import { fileURLToPath as __hwpxFileURLToPath } from 'node:url'; import { dirname as __hwpxPathDirname } from 'node:path'; const require = __hwpxCreateRequire(import.meta.url);";

/** 묶음 자리에서 틀리게 풀리는 것을 쓰는지 — ESM 묶음에는 __dirname 이 없고(우리 파일·꾸러미 모두), 꾸러미의 import.meta.url 은 묶음 파일 자리다(우리 파일은 selfMeta 가 바꾼다) */
function checkInputs(inputs, { cjs = false } = {}) {
  const bad = [];
  for (const r of inputs) {
    if (!/\.(m?js|cjs)$/.test(r)) continue;
    const code = stripComments(fs.readFileSync(path.join(app, r), 'utf8'));
    if (!cjs && /\b__(dirname|filename)\b/.test(code)) bad.push(`${r}: __dirname/__filename`);
    if (r.startsWith('node_modules/') && /import\.meta\.(url|dirname|filename|resolve)/.test(code)) bad.push(`${r}: import.meta`);
  }
  return bad;
}

async function main() {
  if (!fs.existsSync(path.join(app, 'server/index.js'))) fail('서버 시작 파일이 없습니다: ' + path.join(app, 'server/index.js'));
  // 미리 만든 실행기 ZIP 이 이미 있으면 server/worker-package.js 가 그것을 돌려준다 — 묶기 전 원래 파일로 새로 만들도록 그런 폴더는 받지 않는다
  if (fs.existsSync(bundleDir) || fs.existsSync(path.join(app, 'server/index.unbundled.js')) || fs.existsSync(path.join(app, 'server/worker-package.zip'))) fail('이미 묶은 폴더입니다: ' + app);
  const esbuild = loadEsbuild();
  const started = Date.now();
  const report = { entries: 0, inputs: 0, outputs: [], deleted: { sources: 0, packages: 0, packageFiles: 0 }, kept: KEEP_PACKAGES.slice() };
  const all = walk(app).map(rel);
  const entries = [...new Set([...ENTRY_FILES.filter((r) => all.includes(r)), ...all.filter((r) => ENTRY_GLOBS.some((g) => g(r)))])].sort();
  const cjsEntries = CJS_ENTRIES.filter((r) => all.includes(r));
  const outName = (r) => r.replace(/\.(m?js|cjs)$/, '').replaceAll('/', '__');
  const readByZip = new Set();   // 이름 글로 적혀 있어도 묶은 앱에서 읽지 않는 원래 파일(미리 만든 실행기 ZIP 이 대신하는 목록·없으면 넘어가는 진단 해시)
  const made = [];   // 실패하면 지울 새 파일·폴더(앞 단계는 원래 파일을 건드리지 않는다)
  const undo = () => { for (const f of made) fs.rmSync(f, { recursive: true, force: true }); };

  try {
    // 1) 실행기 ZIP 을 원래 파일로 미리 만든다(묶은 뒤에는 원래 파일이 없다)
    {
      const mod = await import(pathToFileURL(path.join(app, 'server/worker-package.js')).href);
      const file = path.join(app, mod.WORKER_PACKAGE_PREBUILT || fail('server/worker-package.js 에 WORKER_PACKAGE_PREBUILT 가 없습니다 — 미리 만든 ZIP 을 읽지 못합니다'));
      const bytes = await mod.createWorkerPackage(app);
      made.push(file);
      fs.writeFileSync(file, bytes);
      report.workerZip = bytes.length;
      for (const r of mod.WORKER_PACKAGE_FILES) readByZip.add(r);
      // 진단 기록의 구현 파일 해시 — 없으면 'unavailable'(server/ai-debug.js)
      for (const r of (await import(pathToFileURL(path.join(app, 'server/ai-debug.js')).href)).AI_DEBUG_IMPLEMENTATION_FILES || fail('server/ai-debug.js 에 AI_DEBUG_IMPLEMENTATION_FILES 가 없습니다')) readByZip.add(r);
    }

    // 2) ESM 묶기 → bundle/
    made.push(bundleDir);
    const result = await esbuild.build({
      absWorkingDir: app,   // 묶음 안 주석의 모듈 이름을 app 기준 상대 경로로(빌드 PC 절대 경로가 들어가지 않게)
      entryPoints: entries.map((r) => ({ in: path.join(app, r), out: outName(r) })),
      outdir: bundleDir, outExtension: { '.js': '.mjs' }, chunkNames: 'chunk-[hash]',
      bundle: true, splitting: true, platform: 'node', format: 'esm', target: 'node22',
      external: EXTERNAL, plugins: [selfMeta], banner: { js: BANNER },
      legalComments: 'none',   // 꾸러미 라이선스 글은 NOTICES/node_modules-licenses.txt 에 모은다
      charset: 'utf8',         // 한글 글을 \uXXXX 로 바꾸지 않는다(오류 글·스택이 원래대로 읽히게, 묶음도 작아진다)
      logLevel: 'error', metafile: true,
    });
    const inputs = new Set(Object.keys(result.metafile.inputs).map(posix));
    const outputs = result.metafile.outputs;
    const outFiles = Object.keys(outputs).map((f) => path.resolve(app, f));

    // 3) CommonJS 시작 파일 → 같은 폴더의 임시 파일(적용 때 제자리로 — 그 파일 자신의 __dirname 이 그대로)
    const cjsInputs = new Set();
    const cjsOut = new Map();
    for (const r of cjsEntries) {
      const outfile = path.join(app, r.replace(/\.cjs$/, '.bundled.cjs'));
      made.push(outfile);
      const out = await esbuild.build({
        absWorkingDir: app, entryPoints: [path.join(app, r)], outfile,
        bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: EXTERNAL,
        legalComments: 'none', charset: 'utf8', logLevel: 'error', metafile: true,
      });
      for (const i of Object.keys(out.metafile.inputs).map(posix)) if (i !== r) cjsInputs.add(i);
      // 묶인 우리 CommonJS 파일이 다른 폴더에 있으면 __dirname 이 달라진다 — 같은 폴더 파일만 받는다
      const elsewhere = [...cjsInputs].filter((i) => !i.startsWith('node_modules/') && path.posix.dirname(i) !== path.posix.dirname(r) && /\b__(dirname|filename)\b/.test(stripComments(fs.readFileSync(path.join(app, i), 'utf8'))));
      if (elsewhere.length) fail(`${r} 묶음: 다른 폴더의 __dirname 을 쓰는 파일 ${elsewhere.join(', ')}`);
      cjsOut.set(r, outfile);
    }

    // 점검 0: 묶음 자리에서 틀리게 풀리는 코드(ESM 묶음에는 __dirname 이 없고, 꾸러미의 import.meta.url 은 묶음 파일 자리다)
    const problems = [...checkInputs(inputs), ...checkInputs(cjsInputs, { cjs: true })];
    if (problems.length) fail('묶음 자리에서 틀리게 풀리는 코드:\n  ' + problems.join('\n  '));

    // 4) 지울 것: 묶음에 들어간 원래 파일(시작 파일 빼고) + 남길 꾸러미 밖의 node_modules
    const entrySet = new Set([...entries, ...cjsEntries]);
    const deleteSources = [...new Set([...inputs, ...cjsInputs])].filter((r) => !r.startsWith('node_modules/') && !entrySet.has(r) && DELETABLE(r) && fs.existsSync(path.join(app, r)));
    const keepPkg = (r) => KEEP_PACKAGES.some((p) => r.startsWith(`node_modules/${p}/`));
    const deletePackages = all.filter((r) => r.startsWith('node_modules/') && !keepPkg(r));

    // 점검 A: 지울 파일 이름을 경로 글로 쓰는 곳 — 묶음(모듈 이름 주석 빼고)·남는 우리 파일·앱 본체(desktop-source)
    const refProblems = pathReferences({ deleteSources, outFiles, keptOurs: all.filter((r) => OUR_NODE(r) && !entrySet.has(r) && !deleteSources.includes(r)), readByZip });
    if (refProblems.length) fail('지울 파일을 경로 글로 부르는 곳(그 파일을 시작 파일 목록에 넣거나 --allow-refs 로):\n  ' + refProblems.join('\n  '));
    report.allowedRefs = allowRefs.length;

    // 점검 B: 묶음 밖에 남는 우리 Node 파일 — 상대 import 는 남는 파일로, 꾸러미 import 는 남긴 꾸러미·Node 내장으로 풀려야 한다(지울 것을 부르면 멈춤)
    const left = all.filter(OUR_NODE).filter((r) => !entrySet.has(r) && !deleteSources.includes(r));
    const broken = await leftoverImports(esbuild, left, new Set([...deleteSources, ...deletePackages]));
    if (broken.length) fail('묶음 밖에 남는 파일이 지울 파일·꾸러미를 부릅니다:\n  ' + broken.join('\n  '));
    report.leftNodeFiles = left;

    // 점검 C: 메서드 섞기 차례(순환 고리 안 모듈을 동적 import 하면 코드 나누기가 실행 차례를 바꾼다 — 0.8.2 '_sealBundles is not a function')
    const mixinOrder = [];
    for (const f of outFiles) {
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      const defs = new Map();
      lines.forEach((l, i) => { const m = /^var ([A-Za-z_$][\w$]*) = /.exec(l); if (m && !defs.has(m[1])) defs.set(m[1], i); });
      lines.forEach((l, i) => { const m = /^Object\.assign\([A-Za-z_$][\w$.]*,\s*([A-Za-z_$][\w$]*)\);/.exec(l); if (m && defs.get(m[1]) > i) mixinOrder.push(`${path.basename(f)}:${i + 1} ${m[1]}`); });
    }
    if (mixinOrder.length) fail('묶음의 메서드 섞기가 정의보다 앞입니다(순환 고리 안 모듈의 동적 import 를 찾으세요): ' + mixinOrder.join(', '));
    // 점검 D: 빌드 PC 경로
    const leak = [...outFiles, ...cjsEntries.map((r) => path.join(app, r))]
      .filter((f) => { const t = fs.readFileSync(f, 'utf8'); return [app, root].some((p) => t.includes(p) || t.includes(p.replaceAll('\\', '/'))); });
    if (leak.length) fail('묶음에 빌드 PC 경로가 들어갔습니다: ' + leak.map(rel).join(', '));

    // 5) 적용: 시작 파일을 묶음을 다시 내보내는 몇 줄로, CommonJS 묶음을 제자리로, 원래 파일·꾸러미 지우기(라이선스 글은 먼저 읽는다)
    const byEntry = new Map();
    for (const [file, o] of Object.entries(outputs)) if (o.entryPoint) byEntry.set(posix(o.entryPoint), { file: path.resolve(app, file), exports: o.exports || [] });
    const stubs = entries.map((r) => {
      const out = byEntry.get(r) || fail('묶음에 시작 파일의 결과가 없습니다: ' + r);
      const file = path.join(app, r);
      const original = fs.readFileSync(file, 'utf8');
      let to = posix(path.relative(path.dirname(file), out.file));
      if (!to.startsWith('.')) to = './' + to;
      return [file, [
        ...(original.startsWith('#!') ? [original.split('\n')[0]] : []),
        `// 앱 묶음: 이 파일의 코드는 ${rel(out.file)} 에 묶여 있다(scripts/bundle-app.mjs). 경로로 띄우거나 부르는 자리라 남겨 둔다.`,
        `export * from '${to}';`,
        ...(out.exports.includes('default') ? [`export { default } from '${to}';`] : []),
      ].join('\n') + '\n'];
    });
    const licenseBody = readLicenses(deletePackages);
    made.length = 0;   // 여기부터는 되돌리지 않는다(앱 묶음 단계는 다시 만들면 된다)
    for (const [file, text] of stubs) fs.writeFileSync(file, text);
    for (const [r, outfile] of cjsOut) fs.renameSync(outfile, path.join(app, r));
    for (const r of deleteSources) fs.rmSync(path.join(app, r));
    for (const r of deletePackages) fs.rmSync(path.join(app, r));
    pruneEmpty(app);
    report.deleted.sources = deleteSources.length;
    report.deleted.packageFiles = deletePackages.length;
    report.deleted.packages = new Set(deletePackages.map((r) => r.split('/').slice(0, r.startsWith('node_modules/@') ? 3 : 2).join('/'))).size;

    // 6) 지운 꾸러미의 라이선스 글을 NOTICES 로
    const notices = path.join(app, '..', 'NOTICES');
    if (fs.existsSync(notices)) report.licenses = writeLicenses(notices, licenseBody);

    report.entries = entries.length + cjsEntries.length;
    report.inputs = inputs.size + cjsInputs.size;
    report.outputs = outFiles.map((f) => path.basename(f));
    report.bytes = outFiles.reduce((n, f) => n + fs.statSync(f).size, 0);
    report.files = walk(app).length;
    report.ms = Date.now() - started;
    console.log(JSON.stringify(report));
  } catch (e) { undo(); throw e; }
}

// 지울 파일 이름을 글로 쓰지만 묶은 앱에서는 그 길을 타지 않는 곳(까닭과 함께) — 나머지는 --allow-refs 로 한 번만
const ALLOWED_REFS = [
  // VS Code 에이전트 설치 도우미가 훅 원본의 import 를 개발 폴더 경로로 바꾼다 — 앱은 이 도우미를 띄우지 않는다
  'bundle/scripts__setup-agent.mjs: ../../server/ai-debug.js',
  // 앱 본체(asar)의 desktop-ai.mjs 는 개발 폴더에서만 쓴다 — 묶은 앱은 payload 의 scripts/desktop-ai.mjs 를 띄운다(host.mjs aiScript)
  'desktop-source/desktop-ai.mjs: ../../server/',
];
const allowRefs = [...ALLOWED_REFS, ...(opt('--allow-refs') || '').split(',').filter(Boolean)];
/** 지울 파일의 이름을 따옴표 안 경로 글로 쓰는 곳(읽기·띄우기·existsSync 로 그 파일을 찾는 코드) — 모듈 이름 주석(// server/x.js)은 뺀다 */
function pathReferences({ deleteSources, outFiles, keptOurs, readByZip = new Set() }) {
  const names = new Map();
  for (const r of deleteSources) { const b = path.posix.basename(r); if (!names.has(b)) names.set(b, []); names.get(b).push(r); }
  if (!names.size) return [];
  const files = [...outFiles, ...keptOurs.map((r) => path.join(app, r))];
  const desktopSource = opt('--desktop-source');
  if (desktopSource) for (const f of walk(path.resolve(desktopSource))) if (/\.(m?js|cjs)$/.test(f) && !f.includes(`${path.sep}node_modules${path.sep}`)) files.push(f);
  // 따옴표 안 글 전체를 잡는다 — 꾸러미 모듈 이름("node_modules/…")·미리 만든 실행기 ZIP 이 대신 읽는 파일 목록은 뺀다
  const escape = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameRe = new RegExp(`(["'\`])((?:[^"'\`\\n]*/)?(${[...names.keys()].map(escape).join('|')}))\\1`, 'g');
  const found = [];
  for (const f of files) {
    // selfMeta 가 넣은 '원래 파일 자리'(new URL("../x.js", import.meta.url))는 그 파일을 읽는 것이 아니다
    const text = stripComments(fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*\/\/ [\w@./-]+\.(m?js|cjs|json)$/.test(l)).join('\n'))
      .replace(/new URL\("[^"\n]*", import\.meta\.url\)/g, 'SELF_URL');
    for (const m of text.matchAll(nameRe)) {
      if (m[2].startsWith('node_modules/') || readByZip.has(m[2])) continue;
      const where = f.startsWith(app) ? rel(f) : `desktop-source/${posix(path.relative(path.resolve(desktopSource), f))}`;
      const line = text.slice(text.lastIndexOf('\n', m.index) + 1, text.indexOf('\n', m.index) >>> 0).trim().slice(0, 160);
      found.push(`${where}: ${m[2]} (${names.get(m[3]).join(', ')}) — ${line}`);
    }
  }
  return [...new Set(found)].filter((x) => !allowRefs.some((a) => x.includes(a)));
}

/** 남는 파일들의 import 를 esbuild 로 풀어 본다(적용 전) — 상대 경로는 있어야 하고 지울 파일이면 안 되며, 꾸러미는 남긴 꾸러미·Node 내장만 */
async function leftoverImports(esbuild, left, doomed) {
  if (!left.length) return [];
  const external = (p) => p.startsWith('node:') || EXTERNAL.some((x) => p === x || p.startsWith(x + '/'));
  const builtin = new Set((await import('node:module')).builtinModules);
  const r = await esbuild.build({
    absWorkingDir: app, entryPoints: left.map((x) => path.join(app, x)), bundle: true, write: false, metafile: true,
    platform: 'node', format: 'esm', target: 'node22', outdir: path.join(app, '.bundle-check'), splitting: true, logLevel: 'silent',
    plugins: [{ name: 'packages', setup(b) { b.onResolve({ filter: /^[^./]/ }, (a) => (external(a.path) || builtin.has(a.path.split('/')[0]) ? { path: a.path, external: true } : null)); } }],
  }).catch((e) => ({ errors: e.errors || [{ text: e.message }] }));
  if (r.errors?.length) return r.errors.map((e) => `${e.location?.file || ''}: ${e.text}`);
  // 남는 파일이 끌어들인 것 가운데 지울 것(묶인 원래 파일·꾸러미)
  return Object.keys(r.metafile.inputs).map(posix).filter((i) => doomed.has(i)).map((i) => `${i} (지울 파일인데 남는 파일이 부른다)`);
}

function pruneEmpty(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) pruneEmpty(path.join(dir, e.name));
  if (dir !== app && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
}

/** 지울 꾸러미 폴더(맨 위·안쪽 node_modules 모두)의 라이선스·고지 파일 글 — 지우기 전에 읽는다 */
function readLicenses(files) {
  const read = (r) => fs.readFileSync(path.join(app, r), 'utf8');
  const out = [];
  const pkgDirs = new Set();
  for (const r of files) {
    const parts = r.split('/');
    for (let i = 0; i < parts.length - 1; i++) {
      if (parts[i] !== 'node_modules') continue;
      const name = parts[i + 1]?.startsWith('@') ? parts.slice(i + 1, i + 3).join('/') : parts[i + 1];
      if (name) pkgDirs.add(parts.slice(0, i + 1).join('/') + '/' + name);
    }
  }
  for (const dir of [...pkgDirs].sort()) {
    const mf = files.find((r) => r === `${dir}/package.json`);
    if (!mf) continue;
    let m;
    try { m = JSON.parse(read(mf)); } catch { continue; }
    if (!m?.name || !m.version) continue;
    const license = typeof m.license === 'string' ? m.license : (m.license?.type || (Array.isArray(m.licenses) ? m.licenses.map((l) => l.type || l).join(' OR ') : 'UNKNOWN'));
    const texts = files.filter((r) => path.posix.dirname(r) === dir && /^(licen[cs]e|notice|copying|authors?)(\.|-|$)/i.test(path.posix.basename(r)));
    out.push(`==== ${m.name}@${m.version} (${license}) — 원래 자리 ${dir} ====`);
    if (!texts.length) out.push('(꾸러미에 라이선스 파일이 없습니다 — package.json 의 license 칸만 있습니다)');
    for (const t of texts) out.push(`-- ${path.posix.basename(t)} --`, read(t).trimEnd());
    out.push('');
  }
  return out;
}
function writeLicenses(notices, body) {
  const head = ['Windows 앱은 아래 Node 꾸러미의 코드를 묶음(app/bundle)에 담았습니다(scripts/bundle-app.mjs — 설치 파일 수를 줄이려고).',
    '꾸러미 폴더는 싣지 않으므로 각 꾸러미의 원래 라이선스·고지 글을 여기에 모았습니다. 이름·판·라이선스 목록은 node_modules.txt 에 있습니다.', '', ''];
  fs.writeFileSync(path.join(notices, 'node_modules-licenses.txt'), head.join('\n') + body.join('\n') + '\n');
  const list = path.join(notices, 'node_modules.txt');
  if (fs.existsSync(list)) {
    const text = fs.readFileSync(list, 'utf8').replace('각 패키지 폴더에 원래 라이선스 파일이 들어 있습니다.',
      `Windows 앱은 ${KEEP_PACKAGES.join('·')} 밖의 패키지 코드를 app/bundle 에 묶었습니다 — 그 패키지들의 원래 라이선스 글은 node_modules-licenses.txt 에 모았고, 남긴 패키지는 그 폴더에 라이선스 파일이 있습니다.`);
    fs.writeFileSync(list, text);
  }
  return body.filter((l) => l.startsWith('==== ')).length;
}

main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
