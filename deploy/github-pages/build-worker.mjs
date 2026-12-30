// 웹 편집기의 브라우저 안 서버(서비스 워커) 묶기. 원본 server/·engine/ 은 고치지 않는다: 브라우저에 없는 것만 묶을 때 바꿔 끼운다.
// 바꿀 자리가 정확히 맞지 않으면 빌드를 멈춘다. 결과는 파일 셋 — personal-worker.js(서버) · personal-worker-lib-<지문>.js(큰 라이브러리) · personal-pdf-<지문>.js(PDF 변환 엔진).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
const dir = path.dirname(fileURLToPath(import.meta.url));
const browser = path.join(dir, 'browser');
const root = path.resolve(dir, '../..');
const require = createRequire(import.meta.url);
const { parse } = createRequire(path.join(root, 'package.json'))('@babel/parser');
const shim = name => path.join(browser, name);
const posix = p => p.split(path.sep).join('/');
// 2026-12-21: Chrome 시크릿 창(디스크 대신 메모리 캐시)은 6.25MiB 넘는 항목을 담지 못해 서비스 워커 등록이 'Failed to access storage' 로 실패한다
// (0.8.9 첫 빌드 6,609,102 B — 시크릿 창·Pages 워크플로의 글꼴 확인에서 앱이 열리지 않았다). 파일마다 6MiB 를 넘으면 빌드를 멈춘다.
// 2026-12-23: AI 연결(MCP)을 넣으며 넘게 되어, 큰 라이브러리를 따로 묶어 importScripts 로 읽는다.
// 2026-12-30: PDF 엔진의 글꼴 표·JPEG 2000 해독기로 또 넘어(7,126,568 B) PDF 엔진을 따로 묶는다 — 함수 하나로 싣고 처음 바꿀 때 켠다(browser/pdf-engine.js).
const LIMIT = 6 * 1024 * 1024;
const LIBS = { unpdf: 'unpdf', exceljs: 'exceljs/dist/exceljs.min.js', jszip: 'jszip' };

const aliases = { fs: shim('files.js'), crypto: shim('crypto.js'), zlib: shim('zlib.js'), path: 'path-browserify', stream: 'readable-stream',
  events: 'events/', buffer: 'buffer/', util: 'util/', process: 'process/browser.js' };
const off = name => `const off=()=>{throw Object.assign(new Error('설치판에서 제공합니다: ${name}'),{code:'NOT_IN_BROWSER'})};`;
const virtual = {
  os: "export const homedir=()=>'/personal'; export const tmpdir=()=>'/tmp'; export const platform=()=>'browser'; export const hostname=()=>'browser'; export const cpus=()=>[{}]; export const totalmem=()=>4e9; export const freemem=()=>2e9; export const networkInterfaces=()=>({}); export const release=()=>'0'; export const type=()=>'browser'; export const arch=()=>'wasm'; export const endianness=()=>'LE'; export const loadavg=()=>[0,0,0]; export const uptime=()=>0; export const userInfo=()=>({username:'me'}); export const EOL='\\n'; export const constants={errno:{},signals:{}}; export default {homedir,tmpdir,platform,hostname,cpus,totalmem,freemem,networkInterfaces,release,type,arch,endianness,loadavg,uptime,userInfo,EOL,constants};",
  url: "export const fileURLToPath=u=>decodeURIComponent(new URL(u).pathname); export const pathToFileURL=p=>new URL('file://'+p); const U=globalThis.URL,S=globalThis.URLSearchParams; export {U as URL,S as URLSearchParams}; export default {fileURLToPath,pathToFileURL,URL:U,URLSearchParams:S};",
  // 쪽 그림·그림 목록(server/mcp2/preview.js·pictures.js)이 Node 에서 읽던 것: 브라우저에서는 부를 때 오류
  module: "export const createRequire=()=>{const r=id=>{throw new Error('설치판에서 제공합니다: '+id)}; r.resolve=r; return r;}; export default {createRequire};",
  child_process: off('프로세스') + 'export const spawn=off,execFile=off,fork=off,spawnSync=off,execFileSync=off,exec=off,execSync=off; export default {spawn,execFile,fork,spawnSync,execFileSync,exec,execSync};',
  http: off('http') + 'export const request=off,get=off,createServer=off; export class Agent{} export default {request,get,createServer,Agent};',
  https: off('https') + 'export const request=off,get=off; export class Agent{} export default {request,get,Agent};',
  net: off('net') + "export const isIP=s=>/^\\d+(\\.\\d+){3}$/.test(s)?4:String(s).includes(':')?6:0; export const isIPv4=s=>isIP(s)===4,isIPv6=s=>isIP(s)===6; export const connect=off,createConnection=off,createServer=off; export class BlockList{addAddress(){}addSubnet(){}addRange(){}check(){return false}} export default {isIP,isIPv4,isIPv6,connect,createConnection,createServer,BlockList};",
  tls: off('tls') + 'export const connect=off; export default {connect};',
  dns: off('dns') + 'export const lookup=off,promises={lookup:off}; export default {lookup,promises};',
  'dns/promises': off('dns') + 'export const lookup=off; export default {lookup};',
  v8: 'export const getHeapStatistics=()=>({heap_size_limit:4e9,used_heap_size:0,total_heap_size:0}); export const serialize=v=>v,deserialize=v=>v,setFlagsFromString=()=>{}; export default {getHeapStatistics,serialize,deserialize,setFlagsFromString};',
  perf_hooks: 'const p=globalThis.performance; export {p as performance}; export const monitorEventLoopDelay=()=>({enable(){},disable(){},reset(){},percentile:()=>0,max:0,mean:0}); export default {performance:p,monitorEventLoopDelay};',
  // 서비스 워커에는 비동기 문맥이 없다 — 진단 기록에만 쓰이므로 동기 구간만 지킨다
  async_hooks: 'export class AsyncLocalStorage{run(s,f,...a){const o=this.s;this.s=s;try{return f(...a)}finally{this.s=o}} getStore(){return this.s} exit(f,...a){return this.run(undefined,f,...a)} enterWith(s){this.s=s}} export default {AsyncLocalStorage};',
  'stream/promises': off('stream') + 'export const pipeline=off; export default {pipeline};',
  'timers/promises': 'export const setTimeout=(ms,v)=>new Promise(r=>globalThis.setTimeout(()=>r(v),ms)); export default {setTimeout};',
  'fs/promises': "import fs from 'node:fs'; export default fs.promises; export const {readFile,writeFile,mkdir,rm,rename,unlink,stat,lstat,readdir,realpath,access,copyFile,open,mkdtemp,appendFile,chmod,utimes}=fs.promises;",
  // 본문은 routes 가 부르기 전에 읽어 둔다(browser/router.js) — express 의 본문 받기 미들웨어는 지나가기만 한다
  express: 'const pass=()=>(_q,_s,next)=>next(); const express=()=>{throw new Error("Native server unavailable")}; express.raw=pass; express.json=pass; express.static=pass; export const raw=pass,json=pass; export default express;',
  ws: 'export class WebSocketServer{constructor(){this.clients=new Set()}on(){}close(){}} export default {WebSocketServer};',
  // 2026-12-21 PDF 변환의 'OCR 로 글자 읽기'(engine/pdf2/paddleocr.js — onnxruntime-web·모델은 설치판에만): 묶음에 런타임을 싣지 않게 막이만
  'onnxruntime-web': off('OCR') + 'export const env={wasm:{}}; export const InferenceSession={create:off}; export const Tensor=class{constructor(){off()}}; export default {env,InferenceSession,Tensor};',
};
const debug = `export const withAiDebug=(_,fn)=>fn(); export const debugRecord=()=>{}; export const debugError=e=>e?.message; export const debugServiceState=()=>null;
  export const currentAiDebug=()=>null; export const debugHttpResponse=r=>r; export const connectDebugTransport=(s,t)=>s.connect(t); export const debugStream=()=>null;
  export const createAiDebug=()=>({record(){},directory:null}); export const createDebugStdioTransport=(C,o)=>new C(o);`;

const once = (text, from, to, where) => { if (text.split(from).length !== 2) throw Error(`${where}: 바꿀 자리가 하나가 아닙니다 — ${String(from).slice(0, 80)}`); return text.replace(from, () => to); };
const ENTRY_LINE = 'if (!isMainThread && workerData?.kind === WORKER_KIND) void runWorker();';

/** worker_threads 로 돌던 파일을 같은 스레드에서 부르는 함수로: 정적 import 는 위에 두고 나머지 몸통을 run(parentPort, workerData) 안에 넣는다 */
function inProcess(contents, relative) {
  const ast = parse(contents, { sourceType: 'module', plugins: ['topLevelAwait'] });
  let head = '', body = '', at = 0;
  for (const node of ast.program.body) {
    if (node.type === 'ImportDeclaration') {
      body += contents.slice(at, node.start); at = node.end;
      if (!['node:worker_threads', '@resvg/resvg-wasm'].includes(node.source.value)) head += contents.slice(node.start, node.end) + '\n';
    } else if (node.type === 'ExportNamedDeclaration' && node.declaration) { body += contents.slice(at, node.start); at = node.declaration.start; }
    else if (/^Export/.test(node.type)) { body += contents.slice(at, node.start); at = node.end; }
  }
  body += contents.slice(at);
  // 엔진·그림 그리기 WASM 은 브라우저 안 서버와 하나를 함께 쓴다
  const engineRe = /await import\(pathToFileURL\(path\.join\((?:pkgDir|pkg), 'rhwp\.js'\)\)\.href\)/g;
  const engines = (body.match(engineRe) || []).length;
  body = body.replace(engineRe, '__engine()').replace(/^.*\binitSync\(\{[^}]*\}\);.*$/gm, line => line.replace(/\w+\.initSync\(\{[^}]*\}\);/, ''))
    .replace(/await import\(pathToFileURL\(require\.resolve\('@resvg\/resvg-wasm'\)\)\.href\)/g, '__resvg');
  body = body.replaceAll("fs.readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm'))", 'null');
  if (/initSync/.test(body)) throw Error(relative + ': 엔진 초기화 줄을 확인하세요');
  if (relative === 'server/layout-worker.js' && engines !== 1) throw Error(relative + ': 엔진 읽기 줄을 확인하세요');
  return `${head}\nimport { editorEngine as __engine } from ${JSON.stringify(posix(path.join(root, 'server/toc-engine.js')))};
import { resvg as __resvg } from ${JSON.stringify(posix(shim('resvg.js')))};
const { initWasm, Resvg } = __resvg;
const isMainThread = false;
export async function run(parentPort, workerData) {\n${body}\n}`;
}

/** 원본 server/·engine/ 파일을 브라우저에 맞게 고쳐 읽는다 */
function adapt(relative, contents) {
  if (relative === 'server/toc-engine.js') {
    const start = contents.indexOf('let mod = null;'), end = contents.indexOf('class TocEngineError', start);
    if (start < 0 || end < 0) throw Error('편집기 엔진 초기화 코드를 확인하세요.');
    return contents.slice(0, start) + "import * as mod from '../studio/dist/rhwp.js'; const loadError=null;\n" + contents.slice(end);
  }
  if (relative === 'server/chart.js' || relative === 'server/figure-svg.js') {
    // 튜토리얼 예시 답의 그림은 미리 그려 둔 것, 나머지는 원래 길(SVG 는 브라우저에서 그리고, 차트는 Python 이 없어 까닭을 알린다)
    const svg = relative.includes('figure-svg'), name = svg ? 'renderSvg' : 'renderChart';
    contents = once(contents, `export function ${name}(`, `function __${name}(`, relative);
    return contents + `\nimport { prepared as __prepared } from ${JSON.stringify(posix(shim('figures.js')))};\n` + (svg
      ? 'export async function renderSvg(source, options = {}) { return __prepared(source, options) || __renderSvg(source, options); }\n'
      : 'export async function renderChart(spec, options = {}) { return __prepared(JSON.stringify(spec))?.png || __renderChart(spec, options); }\n');
  }
  // 실행기 코드는 상수만 쓴다(실행은 PC 의 연결 프로그램에서) — iife 에 넣을 수 없는 시작 줄만 걷어 낸다
  if (relative === 'server/codex-ai.js') return once(contents, "await import('./mcp2/ops.js')", '__ops', relative) + "\nimport * as __ops from './mcp2/ops.js';\n";
  if (relative === 'server/codex-mcp.js') return contents.replace(/^if \(process\.argv\[1\].*await main\(\);\s*$/m, '');
  if (relative === 'engine/pdf2/scene.js') {
    // A service worker has OffscreenCanvas and ImageDecoder: pdf.js would hand images over as ImageBitmap. The engine reads raw pixels
    // (as in Node), so turn both off — the same image data the server gets.
    const open = 'isEvalSupported: false,';
    if (contents.split(open).length !== 3) throw Error('PDF 엔진의 pdf.js 열기 옵션을 확인하세요: ' + relative);
    return contents.replaceAll(open, open + ' isOffscreenCanvasSupported: false, isImageDecoderSupported: false,');
  }
  if (relative === 'engine/pdf2/png.js') {
    // Vector art → PNG uses resvg: the installed server reads its wasm from node_modules; here it comes from the site (build-personal copies it).
    const start = contents.indexOf('let resvgPromise = null;'), end = contents.indexOf('/** SVG 글 → PNG', start);
    if (start < 0 || end < 0) throw Error('PDF 엔진의 그림 엔진 읽기 코드를 확인하세요: ' + relative);
    return contents.slice(0, start) + `import { resvg as __resvg } from ${JSON.stringify(posix(shim('resvg.js')))};\nconst resvg = async () => { await __resvg.initWasm(); return __resvg.Resvg; };\nexport const resvgClass = () => resvg();\n` + contents.slice(end);
  }
  if (relative === 'server/mcp2/preview.js') {
    contents = once(contents, ENTRY_LINE, '', relative);
    const start = contents.indexOf('let engineModule = null;'), end = contents.indexOf('let cachedFonts = null;', start);
    if (start < 0 || end < 0) throw Error('쪽 그림의 엔진 읽기 코드를 확인하세요');
    return contents.slice(0, start) + 'const modules = async () => [true, true];\n' + contents.slice(end);
  }
  if (relative === 'server/mcp2/pictures.js') return once(once(contents, ENTRY_LINE, '', relative), 'const resvg = await resvgWasm();', 'const resvg = true;', relative);
  return contents;
}

/** Word·PowerPoint·Excel 은 웹 편집기에 없다: PPT 기관 서식 모듈(integrations/genoffice/)은 부르는 이름만 두고 부르면 오류.
 *  Pages 워크플로는 integrations 폴더를 받지 않으므로 그 파일이 아니라 부르는 쪽(server/)에서 이름을 모은다 */
function officeOff(name) {
  const names = new Set(), from = new RegExp(`import\\s*\\{([^}]+)\\}\\s*from\\s*['"][^'"]*/${name.replaceAll('.', '\\.')}['"]`, 'g');
  for (const file of fs.readdirSync(path.join(root, 'server'), { recursive: true })) if (file.endsWith('.js'))
    for (const [, list] of fs.readFileSync(path.join(root, 'server', file), 'utf8').matchAll(from)) for (const one of list.split(',')) if (one.trim()) names.add(one.trim().split(/\s+as\s+/)[0]);
  if (!names.size) throw Error('PPT 기관 서식 모듈을 부르는 자리를 찾지 못했습니다: ' + name);
  return off('PowerPoint') + [...names].map(n => `export const ${n}=off;`).join('');
}

const common = { bundle: true, format: 'iife', platform: 'browser', target: 'es2022', minify: true, charset: 'utf8', legalComments: 'eof', logLevel: 'error',   // charset: 한국어 글을 \uXXXX 대신 UTF-8 그대로(0.5MB 줄어듦)
  inject: [shim('platform.js')], define: { 'process.env.NODE_ENV': '"production"' } };
function builtins(args) {
  const spec = args.path.replace(/^node:/, '');
  if (spec === 'worker_threads') return { path: shim('threads.js') };
  if (Object.hasOwn(virtual, spec)) return { path: spec, namespace: 'platform' };
  if (Object.hasOwn(aliases, spec)) return { path: path.isAbsolute(aliases[spec]) ? aliases[spec] : require.resolve(aliases[spec]) };
}
const size = file => { const bytes = fs.statSync(file).size; if (bytes > LIMIT) throw new Error(`서비스 워커 파일이 너무 큽니다: ${path.basename(file)} ${bytes} B (6MiB 넘음 — Chrome 시크릿 창에서 등록 실패)`); return bytes; };

// ── PPT(--with-office — build-office.mjs 의 묶음이 있을 때만). 서버의 office 코드(server/office*.js·routes/office.js·integrations/genoffice/*.mjs)는 원본 그대로 쓰고, 브라우저에 없는 것만 바꿔 끼운다 ──
const OFFICE_MODULES = {   // 부르는 자리 → 웹 편집기의 대역
  'http-transport': "export class StreamableHTTPServerTransport { constructor() { throw new Error('웹 편집기에는 없는 통로입니다'); } }",
  module: "import { nativeModule } from 'office:engine'; export const createRequire=()=>{const r=id=>{const m=nativeModule(id); if(m) return m; throw new Error('설치판에서 제공합니다: '+id)}; r.resolve=r; return r;}; export default {createRequire};",
};
const CHANNELS = `JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'channels.json'), 'utf8'))`;
function adaptOffice(relative, contents) {
  // 쪽 그림: 그림 엔진(resvg)은 브라우저 안 서버와 하나를 함께 쓰고, 이름이 없는 글꼴은 사이트의 Noto Sans KR 로 그린다
  if (relative === 'server/pptx-preview.js') return once(contents, "WebAssembly.compile(fs.readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm')))", 'null', relative);
  if (relative === 'server/pptx-preview-worker.js') return once(once(contents, "const BASE_FAMILIES = ['Malgun Gothic', 'Arial'];", "const BASE_FAMILIES = ['Noto Sans KR'];", relative),
    "const base = facesOf('Malgun Gothic').length ? 'Malgun Gothic' : (families[0] || 'Arial');", "const base = 'Noto Sans KR';", relative);
  return contents;
}

/** PDF 변환 엔진 → 함수 하나(self.hwpxPdfEngine). Node 모듈·그림 엔진은 부르는 쪽(browser/pdf-engine.js)이 준다 */
const PDF_HOST = ['fs', 'crypto', 'zlib', 'path', 'os', 'url', 'module', 'child_process'];   // browser/pdf-engine.js 의 HOST 와 같게
async function buildPdf(output, office) {
  const temporary = path.join(path.dirname(output), 'personal-pdf.js');
  await build({ ...common, inject: [], format: 'cjs', outfile: temporary,
    stdin: { resolveDir: root, sourcefile: 'pdf-engine-entry.js', loader: 'js', contents: "export { pdfToHwpx } from './engine/pdf2/index.js';" + (office ? "\nexport { pdfToPptx } from './engine/pdf2/pptx.js';" : '') },
    banner: { js: 'self.hwpxPdfEngine=function(require,Buffer,process){const module={exports:{}},exports=module.exports;' }, footer: { js: 'return module.exports};' },
    plugins: [{ name: 'pdf-engine', setup(b) {
      b.onResolve({ filter: /.*/ }, args => {
        if (Object.hasOwn(LIBS, args.path)) return { path: args.path, namespace: 'library' };
        if (args.path === 'onnxruntime-web') return { path: args.path, namespace: 'platform' };
        if (args.path === 'cowork:resvg') return { path: args.path, external: true };
        const spec = args.path.replace(/^node:/, '');
        if (PDF_HOST.includes(spec)) return { path: spec, external: true };
        if (args.path.startsWith('node:')) throw Error('PDF 엔진이 새 Node 모듈을 부릅니다 — browser/pdf-engine.js HOST 에 더하세요: ' + args.path);
      });
      b.onLoad({ filter: /.*/, namespace: 'library' }, args => ({ contents: `module.exports = self.hwpxWorkerLib[${JSON.stringify(args.path)}];`, loader: 'js' }));
      b.onLoad({ filter: /.*/, namespace: 'platform' }, args => ({ contents: virtual[args.path], loader: 'js' }));
      b.onLoad({ filter: /[\\/]browser[\\/]resvg\.js$/ }, () => ({ contents: "export { resvg } from 'cowork:resvg';", loader: 'js' }));
      b.onLoad({ filter: /[\\/]engine[\\/].*\.js$/ }, args => {
        const relative = posix(path.relative(root, args.path));
        return { contents: adapt(relative, fs.readFileSync(args.path, 'utf8')).replaceAll('import.meta.url', JSON.stringify('file:///project/' + relative)), resolveDir: path.dirname(args.path), loader: 'js' };
      });
    } }] });
  const name = 'personal-pdf-' + crypto.createHash('sha256').update(fs.readFileSync(temporary)).digest('hex').slice(0, 12) + '.js';
  fs.renameSync(temporary, path.join(path.dirname(output), name));
  return name;
}

export async function buildWorker(output, { office = null } = {}) {
  const version = JSON.parse(fs.readFileSync(path.join(root, 'deploy/desktop/package.json'), 'utf8')).version;
  // 1) 큰 라이브러리
  const libFile = output.replace(/\.js$/, '-lib.js');
  await build({ ...common, outfile: libFile, stdin: { resolveDir: dir, loader: 'js', contents: `import * as unpdf from 'unpdf'; import exceljs from 'exceljs'; import jszip from 'jszip';\nself.hwpxWorkerLib = { unpdf, exceljs, jszip };` },
    plugins: [{ name: 'libraries', setup(b) {
      b.onResolve({ filter: /.*/ }, args => (Object.hasOwn(LIBS, args.path) ? { path: require.resolve(LIBS[args.path]) } : builtins(args)));
      b.onLoad({ filter: /.*/, namespace: 'platform' }, args => ({ contents: virtual[args.path], resolveDir: dir }));
    } }] });
  const libName = path.basename(output, '.js') + '-lib-' + crypto.createHash('sha256').update(fs.readFileSync(libFile)).digest('hex').slice(0, 12) + '.js';
  fs.renameSync(libFile, path.join(path.dirname(output), libName));
  // 2) PDF 변환 엔진
  const pdfName = await buildPdf(output, !!office);
  // 3) 서버
  const result = await build({ ...common, entryPoints: [shim('service.js')], outfile: output, metafile: true, banner: { js: `importScripts('./${libName}','./${pdfName}'${office ? `,'./${office.script}'` : ''});` },
    define: { ...common.define, APP_VERSION: JSON.stringify(version), WITH_OFFICE: String(!!office) },
    plugins: [{ name: 'personal-browser', setup(b) {
      b.onResolve({ filter: /^office:/ }, args => {
        const name = args.path.slice(7);
        if (office) return { path: shim(name === 'routes' ? 'office.js' : 'office-' + name + '.js') };
        return { path: name, namespace: 'office-absent' };
      });
      b.onLoad({ filter: /.*/, namespace: 'office-absent' }, () => ({ contents: 'export const installOffice=()=>null;', loader: 'js' }));
      if (office) {
        b.onResolve({ filter: /^(?:node:)?child_process$/ }, args => (/[\\/]server[\\/]office-host\.js$/.test(args.importer) ? { path: shim('office-fork.js') } : undefined));
        b.onResolve({ filter: /^(?:node:)?module$/ }, args => (/[\\/](?:server[\\/]office\.js|pptx-preview(?:-worker)?\.js|genoffice[\\/][\w-]+\.mjs)$/.test(args.importer) ? { path: 'module', namespace: 'office-node' } : undefined));
        b.onResolve({ filter: /^\.\.\/pdf-pptx\.js$/ }, args => (/[\\/]server[\\/]routes[\\/]office\.js$/.test(args.importer) ? { path: shim('pdf-pptx.js') } : undefined));
        // 설치판의 HTTP 문(Node 요청·응답) — 웹 편집기는 browser/mcp.js 의 Request → Response 문을 쓴다
        b.onResolve({ filter: /sdk\/server\/streamableHttp\.js$/ }, () => ({ path: 'http-transport', namespace: 'office-node' }));
        b.onLoad({ filter: /.*/, namespace: 'office-node' }, args => ({ contents: OFFICE_MODULES[args.path], resolveDir: dir, loader: 'js' }));
        b.onResolve({ filter: /[\\/]genoffice[\\/]runtime\.mjs$|^\.\/runtime\.mjs$/ }, () => ({ path: shim('office-runtime.js') }));
        b.onLoad({ filter: /[\\/]integrations[\\/]genoffice[\\/].*\.(?:mjs|json)$/ }, args => {
          if (args.path.endsWith('.json')) return;
          const relative = posix(path.relative(root, args.path));
          let text = fs.readFileSync(args.path, 'utf8');
          // 편집기가 부를 수 있는 채널의 허용 목록 — 시작할 때 파일로 읽던 것을 묶음에 넣는다
          if (relative.endsWith('/channels.mjs')) text = once(text, CHANNELS, JSON.stringify(JSON.parse(fs.readFileSync(path.join(path.dirname(args.path), 'channels.json'), 'utf8'))), relative);
          return { contents: text.replaceAll('import.meta.url', JSON.stringify('file:///project/' + relative)).replaceAll('import.meta.dirname', JSON.stringify('/project/' + path.posix.dirname(relative))), resolveDir: path.dirname(args.path), loader: 'js' };
        });
        b.onLoad({ filter: /[\\/]browser[\\/]threads\.js$/ }, args => ({ contents: once(fs.readFileSync(args.path, 'utf8'), 'const jobs = {', "import * as slides from 'inprocess:server/pptx-preview-worker.js';\nconst jobs = { 'pptx-preview-worker.js': slides,", 'threads.js'), resolveDir: path.dirname(args.path), loader: 'js' }));
      }
      b.onResolve({ filter: /^inprocess:/ }, args => ({ path: args.path.slice(10), namespace: 'inprocess' }));
      b.onResolve({ filter: /.*/ }, args => {
        if (Object.hasOwn(LIBS, args.path)) return { path: args.path, namespace: 'library' };
        const builtin = builtins(args); if (builtin) return builtin;
        if (args.path.endsWith('/ai-debug.js')) return { path: 'debug', namespace: 'platform' };
        if (args.path === './local.js' && args.importer.endsWith('library.js')) return { path: 'machine', namespace: 'platform' };
        if (!office && /[\\/]integrations[\\/]genoffice[\\/]pptx-[\w-]+\.mjs$/.test(args.path)) return { path: path.posix.basename(args.path), namespace: 'office' };
        if (args.path === 'pdf:engine') return { path: shim('pdf-engine.js') };
        // 2026-12-18 user request: PDF → HWPX on Pages too — server/pdf-convert.js (worker threads + WASM fallback) is replaced by the in-place pdf2 engine
        if (args.path === './pdf-convert.js' && /[\\/]server[\\/]service\.js$/.test(args.importer)) return { path: shim('pdf-convert.js') };
      });
      b.onLoad({ filter: /.*/, namespace: 'library' }, args => ({ contents: `module.exports = self.hwpxWorkerLib[${JSON.stringify(args.path)}];`, loader: 'js' }));
      b.onLoad({ filter: /.*/, namespace: 'office' }, args => ({ contents: officeOff(args.path), loader: 'js' }));
      b.onLoad({ filter: /.*/, namespace: 'platform' }, args => ({ contents: virtual[args.path] ?? { debug, machine: 'export const isSameMachine=()=>false;' }[args.path], resolveDir: dir }));
      b.onLoad({ filter: /.*/, namespace: 'inprocess' }, args => {
        let contents = fs.readFileSync(path.join(root, args.path), 'utf8');
        if (contents.includes(ENTRY_LINE)) contents = once(contents, ENTRY_LINE, 'await runWorker();', args.path);
        if (office) contents = adaptOffice(args.path, contents);
        contents = inProcess(contents, args.path);
        return { contents: contents.replaceAll('import.meta.url', JSON.stringify('file:///project/' + args.path)), resolveDir: path.dirname(path.join(root, args.path)), loader: 'js' };
      });
      b.onLoad({ filter: /[\\/]studio[\\/]dist[\\/]rhwp\.js$/ }, args => ({
        contents: fs.readFileSync(args.path, 'utf8').replaceAll('import.meta.url', 'new URL("studio/rhwp.js", self.registration.scope).href'),
        loader: 'js', resolveDir: path.dirname(args.path),
      }));
      b.onLoad({ filter: /[\\/](server|engine)[\\/].*\.js$/ }, args => {
        if (!args.path.startsWith(root + path.sep) || args.path.includes(path.sep + 'node_modules' + path.sep)) return;
        const relative = posix(path.relative(root, args.path));
        const source = office ? adaptOffice(relative, fs.readFileSync(args.path, 'utf8')) : fs.readFileSync(args.path, 'utf8');
        return { contents: adapt(relative, source).replaceAll('import.meta.url', JSON.stringify('file:///project/' + relative)), resolveDir: path.dirname(args.path), loader: 'js' };
      });
    } }] });
  // 이 저장소의 Pages 워크플로는 server·engine·web·studio 만 받는다 — 다른 폴더의 소스가 섞이면 그쪽 빌드가 깨진다
  const stray = Object.keys(result.metafile.inputs).map(posix).filter(f => !f.includes('node_modules/') && !/^[\w-]+:/.test(f) && !(office && /(?:^|\/)integrations\/genoffice\//.test(f)) && /^(?:\.\.\/)*(?:[\w.-]+\/)*(?:integrations|scripts|cli|agent|office-tabs)\//.test(posix(path.relative(root, path.resolve(f)))));
  if (stray.length) throw Error('서비스 워커에 다른 폴더의 소스가 섞였습니다: ' + stray.join(', '));
  return { worker: size(output), library: size(path.join(path.dirname(output), libName)), libName, pdf: size(path.join(path.dirname(output), pdfName)), pdfName };
}
