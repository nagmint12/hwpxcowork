// 앱 묶음(payload/app)의 서버를 파일 몇 개로 묶는다(2026-12-03 — 앱 시작이 오래 걸리던 원인: Windows 보안 실시간 검사가
// 개인 서버가 처음 여는 JS 파일 약 550개를 하나씩 검사해 하루 첫 실행·재부팅 뒤 시작이 10초 남짓 걸렸다. 묶으면 여는 파일이 몇 개로 준다).
//   node scripts/bundle-server.mjs <app 폴더> [--esbuild <esbuild 꾸러미 폴더>]
// 결과: server/index.bundle.mjs + server/index.chunk-*.mjs(동적 import 로 나눈 조각), server/index.js 는 그 묶음을 부르는 한 줄,
//       원래 시작 파일은 server/index.unbundled.js. 다른 서버 파일·node_modules 는 그대로 둔다(AI 실행기·MCP 다리·작업자 프로세스가 따로 읽는다).
// 묶음은 server/ 안에 둔다 — engine/·server/ 는 같은 깊이라 묶인 코드의 import.meta.url 기준 '../x' 경로가 그대로 맞고,
// server/ 의 './x' 도 그대로다(하위 폴더의 './x' 를 쓰는 파일이 생기면 checkSelfPaths 가 멈춘다).
// 코드 나누기(splitting)를 켠다: 끄면 esbuild 가 동적 import 대상을 게으른 초기화 함수로 감싸는데, 그 안에 든 zod v4 를 MCP SDK
// 가 다시 내보내기 사슬로 읽을 때 초기화를 부르지 않아 'Class2 is not a constructor' 로 멈췄다(2026-12-03 확인).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const app = path.resolve(args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) || '');
const serverDir = path.join(app, 'server');
const entry = path.join(serverDir, 'index.js');
const original = path.join(serverDir, 'index.unbundled.js');
if (!fs.existsSync(entry)) throw new Error('서버 시작 파일이 없습니다: ' + entry);
if (fs.existsSync(original)) throw new Error('이미 묶은 폴더입니다(server/index.unbundled.js 있음): ' + app);

// esbuild: 지정한 폴더 → 루트 node_modules → GenOffice 의 것(앱 빌드는 GenOffice 를 준비한 뒤 돈다 — scripts/prepare-genoffice.mjs)
const esbuildDir = [opt('--esbuild'), path.join(root, 'node_modules/esbuild'), path.join(root, 'vendor/genoffice/node_modules/esbuild')]
  .find((d) => d && fs.existsSync(path.join(d, 'package.json')));
if (!esbuildDir) throw new Error('esbuild 가 없습니다 — scripts/prepare-genoffice.mjs 로 GenOffice 를 준비하거나 --esbuild <폴더>');
const esbuild = createRequire(path.join(esbuildDir, 'package.json'))(esbuildDir);

// 묶음 밖(그대로 파일): 작업자(worker) 파일 — 따로 띄우는 스레드의 시작 파일이다. 경로를 묶음(server/) 기준으로
// (GenOffice 연결부 integrations/genoffice/* 도 묶는다 — 자기 자리로 GenOffice 번들을 찾는 import.meta.url 은 selfMeta 가 원래 자리로 바꿔 넣는다)
const keepOutside = (abs) => /-worker\.js$/.test(abs);
const ourExternal = {
  name: 'hwpx-external',
  setup(build) {
    build.onResolve({ filter: /^\.\.?\// }, (a) => {
      const abs = path.resolve(a.resolveDir, a.path);
      if (!keepOutside(abs)) return null;
      let rel = path.relative(serverDir, abs).split(path.sep).join('/');
      if (!rel.startsWith('.')) rel = `./${rel}`;
      return { path: rel, external: true };
    });
  },
};

// 묶인 코드의 import.meta.url 은 묶음 파일(server/) 자리다 — server/ 바로 아래가 아닌 우리 파일(engine/·web/·server/mcp2/ 등)은
// import.meta.url·dirname·filename 을 '원래 파일 자리'로 바꿔 넣어 묶기 전과 같은 경로로 풀리게 한다(모든 묶음 조각이 server/ 에 있다).
const selfMeta = {
  name: 'hwpx-self-meta',
  setup(build) {
    build.onLoad({ filter: /\.m?js$/ }, (a) => {
      const rel = path.relative(app, a.path).split(path.sep).join('/');
      if (rel.startsWith('node_modules/') || path.posix.dirname(rel) === 'server') return null;
      const text = fs.readFileSync(a.path, 'utf8');
      if (!text.includes('import.meta.')) return null;
      const fromServer = JSON.stringify(path.posix.relative('server', rel));
      const fileUrl = `new URL(${fromServer}, import.meta.url).href`;
      const contents = text
        .replaceAll('import.meta.url', fileUrl)
        .replaceAll('import.meta.filename', `__hwpxFileURLToPath(${fileUrl})`)
        .replaceAll('import.meta.dirname', `__hwpxPathDirname(__hwpxFileURLToPath(${fileUrl}))`);
      return { contents, loader: 'js', resolveDir: path.dirname(a.path) };
    });
  },
};
// CommonJS 의 __dirname·__filename 은 ESM 묶음에 없다 — 묶이는 파일이 쓰면 멈춘다(그 꾸러미는 external 로)
function checkCommonJsPaths(inputs) {
  const bad = inputs.filter((rel) => /\b__(dirname|filename)\b/.test(fs.readFileSync(path.join(app, rel), 'utf8').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')));
  if (bad.length) throw new Error('묶으면 __dirname·__filename 이 없어지는 파일: ' + bad.join(', '));
  const outside = inputs.filter((rel) => keepOutside(path.join(app, rel)));
  if (outside.length) throw new Error('묶음 밖에 둘 파일이 묶였습니다: ' + outside.join(', '));
}

fs.copyFileSync(entry, original);
const started = Date.now();
let result;
try {
  result = await esbuild.build({
    absWorkingDir: app,   // 묶음 안 주석의 모듈 이름을 app 기준 상대 경로로(빌드 PC 절대 경로가 들어가지 않게)
    entryPoints: { 'index.bundle': original },
    outdir: serverDir, outExtension: { '.js': '.mjs' }, entryNames: '[name]', chunkNames: 'index.chunk-[hash]',
    bundle: true, splitting: true, platform: 'node', format: 'esm', target: 'node22',
    // 필요할 때만 부르는 큰 꾸러미·선택 네이티브 모듈은 그대로 node_modules 에서
    external: ['exceljs', 'unpdf', 'bufferutil', 'utf-8-validate', '@resvg/resvg-wasm', 'esbuild'],
    plugins: [ourExternal, selfMeta],
    banner: { js: "import { createRequire as __hwpxCreateRequire } from 'node:module'; import { fileURLToPath as __hwpxFileURLToPath } from 'node:url'; import { dirname as __hwpxPathDirname } from 'node:path'; const require = __hwpxCreateRequire(import.meta.url);" },
    legalComments: 'none',   // 묶인 꾸러미의 라이선스 파일은 node_modules 에 그대로 남는다
    logLevel: 'error', metafile: true,
  });
  checkCommonJsPaths(Object.keys(result.metafile.inputs));
} catch (e) {
  // 실패하면 원래대로(묶지 않은 서버가 그대로 돈다)
  fs.renameSync(original, entry);
  for (const f of fs.readdirSync(serverDir)) if (/^index\.(bundle|chunk-[A-Z0-9]+)\.mjs$/.test(f)) fs.rmSync(path.join(serverDir, f));
  throw e;
}
fs.writeFileSync(entry, "// 앱 묶음: 서버를 묶은 파일을 부른다(scripts/bundle-server.mjs — 시작할 때 여는 파일 수를 줄여 Windows 보안 검사로 느린 첫 시작을 빠르게). 원래 시작 파일은 index.unbundled.js\nimport './index.bundle.mjs';\n");
const outputs = Object.keys(result.metafile.outputs).map((f) => path.basename(f));
const absLeak = outputs.filter((f) => fs.readFileSync(path.join(serverDir, f), 'utf8').includes(app.replaceAll('\\', '/'))
  || fs.readFileSync(path.join(serverDir, f), 'utf8').includes(app));
if (absLeak.length) throw new Error('묶음에 빌드 PC 경로가 들어갔습니다: ' + absLeak.join(', '));
// [hwpx-cowork] 2026-12-15 섞기 차례 점검 — 순환 고리(service ↔ format-bundle ↔ page-estimate) 안 모듈을 동적 import 하면 코드 나누기가 고리의 실행 차례를 바꿔
// 맨 위 `Object.assign(Service.prototype, xxxMethods)` 가 `var xxxMethods = {` 보다 먼저 돌아 메서드가 조용히 빠졌다(0.8.2 후보 — 실시간 저장 '_sealBundles is not a function').
// 같은 파일 안에서 섞기가 그 이름의 정의보다 앞이면 묶음을 실패로 한다
const mixinOrder = [];
for (const f of outputs) {
  const lines = fs.readFileSync(path.join(serverDir, f), 'utf8').split('\n');
  const defs = new Map();
  lines.forEach((l, i) => { const m = /^var ([A-Za-z_$][\w$]*) = /.exec(l); if (m && !defs.has(m[1])) defs.set(m[1], i); });
  lines.forEach((l, i) => { const m = /^Object\.assign\([A-Za-z_$][\w$.]*,\s*([A-Za-z_$][\w$]*)\);/.exec(l); if (m && defs.get(m[1]) > i) mixinOrder.push(`${f}:${i + 1} ${m[1]}`); });
}
if (mixinOrder.length) throw new Error('묶음의 메서드 섞기가 정의보다 앞입니다(순환 고리 안 모듈의 동적 import 를 찾으세요): ' + mixinOrder.join(', '));
const summary = { ms: Date.now() - started, inputs: Object.keys(result.metafile.inputs).length, outputs,
  bytes: outputs.reduce((n, f) => n + fs.statSync(path.join(serverDir, f)).size, 0) };
console.log(JSON.stringify(summary));
