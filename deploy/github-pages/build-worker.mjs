import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
const dir = path.dirname(fileURLToPath(import.meta.url));
const browser = path.join(dir, 'browser');
const root = path.resolve(dir, '../..');
const require = createRequire(import.meta.url);
const aliases = { fs: './browser/files.js', crypto: './browser/crypto.js', zlib: './browser/zlib.js', path: 'path-browserify', stream: 'readable-stream', events: 'events/', buffer: 'buffer/', util: 'util/', process: 'process/browser.js' };
const os = "export const homedir=()=>'/personal'; export const tmpdir=()=>'/tmp'; export const platform=()=>'browser'; export const endianness=()=>'LE'; export default {homedir,tmpdir,platform,endianness,EOL:'\\n', constants:{errno:{}}};";
const publicModules = {
  'node:os': os, os,
  'node:url': "export const fileURLToPath=url=>decodeURIComponent(new URL(url).pathname); export const pathToFileURL=path=>new URL('file://'+path);",
  // memfs 는 require('url').URL 로 URL 인 경로를 알아본다 — 없으면 fs.readFileSync(new URL('./templates/blank.hwpx', …)) 가 모두 실패한다(0.9.0 캡션·표 스타일)
  url: "export const URL=globalThis.URL; export const URLSearchParams=globalThis.URLSearchParams; export default {URL,URLSearchParams};",
  'node:worker_threads': "export class Worker {constructor(){throw new Error('Native worker unavailable')}} export const isMainThread=true, parentPort=null, workerData=null, threadId=0;",
  // 2026-12-04 쪽 그림·그림 목록(server/mcp2/preview.js·pictures.js — 설치판 전용, resvg 를 Node 에서 읽음): 브라우저에서는 부를 때 오류
  'node:module': "export const createRequire=()=>{const r=id=>{throw new Error('설치판에서 제공합니다: '+id)}; r.resolve=r; return r;};",
  'node:child_process': "export function spawn(){throw new Error('Native process unavailable')} export const execFile=spawn;",
  'node:http': 'export default {};',
  // 2026-12-15 기관 서식 튜토리얼이 쓰는 skill 저장소(server/chat.js)가 웹 파일 받기·알림 보내기 모듈을 들여온다: 브라우저에는 그 길이 없으니 부를 때 오류
  'node:https': "const off=()=>{throw new Error('Native network unavailable')}; export default {request:off,get:off,Agent:class{}};",
  'node:dns': "const off=()=>{throw new Error('Native network unavailable')}; export const lookup=off; export const promises={lookup:off}; export default {lookup:off,promises:{lookup:off}};",
  'node:stream/promises': "export function pipeline(){throw new Error('Native stream unavailable')}",
  // 2026-12-12 첨부 크기 한도(server/upload-limits.js — 서버의 첨부 본문 받기 미들웨어)가 express 를 들여온다: 브라우저에는 HTTP 서버가 없으니 부를 때 오류
  express: "const express=()=>{throw new Error('Native server unavailable')}; express.raw=()=>()=>{throw new Error('Native server unavailable')}; export default express;",
  // 2026-12-21 PDF 변환의 'OCR 로 글자 읽기'(engine/pdf2/paddleocr.js — onnxruntime-web·모델은 설치판에만): Pages 는 features.pdfOcr 를 알리지 않으니 부를 일이 없다 — 묶음에 런타임을 싣지 않게 막이만
  'onnxruntime-web': "const off=()=>{throw new Error('설치판에서 제공합니다: OCR')}; export const env={wasm:{}}; export const InferenceSession={create:off}; export const Tensor=class{constructor(){off()}}; export default {env,InferenceSession,Tensor};",
};
const debug = `export const withAiDebug=(_,fn)=>fn(); export const debugRecord=()=>{}; export const debugError=e=>e?.message; export const debugServiceState=()=>null;
  export const currentAiDebug=()=>null; export const debugHttpResponse=r=>r; export const connectDebugTransport=(s,t)=>s.connect(t); export const debugStream=()=>null;`;
export async function buildWorker(output) {
  await build({ entryPoints: [path.join(browser, 'service.js')], outfile: output, bundle: true, format: 'iife', platform: 'browser', target: 'es2022', minify: true,
    // 2026-12-21: 한국어 글을 \uXXXX 대신 UTF-8 그대로(글자마다 6 → 3바이트 — 묶음 약 0.5MB 줄어듦). 서비스 워커 스크립트는 늘 UTF-8 로 읽힌다
    charset: 'utf8',
    legalComments: 'eof', inject: [path.join(browser, 'platform.js')], define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'personal-browser', setup(b) {
      b.onResolve({ filter: /.*/ }, args => {
        if (publicModules[args.path]) return { path: args.path, namespace: 'platform' };
        const spec = args.path.replace(/^node:/, '');
        if (Object.hasOwn(aliases, spec)) return { path: require.resolve(aliases[spec]) };
        if (args.path.endsWith('/ai-debug.js')) return { path: 'debug', namespace: 'platform' };
        if (args.path.endsWith('/layout-check.js')) return { path: 'layout', namespace: 'platform' };
        if (args.path === './local.js' && args.importer.endsWith('library.js')) return { path: 'machine', namespace: 'platform' };
        // 2026-12-18 user request: PDF → HWPX on Pages too — the real pdf.js (unpdf) goes into the worker (it also reads PDF attachments' text now),
        // and server/pdf-convert.js (worker threads + WASM fallback) is replaced by the in-place pdf2 engine (browser/pdf-convert.js)
        if (args.path === './pdf-convert.js' && /[\\/]server[\\/]service\.js$/.test(args.importer)) return { path: path.join(browser, 'pdf-convert.js') };
        if (args.path === 'exceljs') return { path: require.resolve('exceljs/dist/exceljs.min.js') };
      });
      b.onLoad({ filter: /.*/, namespace: 'platform' }, args => ({ contents: publicModules[args.path] ?? ({
        debug, layout: 'export const enqueueLayoutCheck=()=>{}; export const takeLayoutNote=()=>null; export const layoutChecker=()=>null; export const pageEstimateEnabled=()=>false;',
        machine: 'export const isSameMachine=()=>false;',
      })[args.path] }));
      b.onLoad({ filter: /[\\/]studio[\\/]dist[\\/]rhwp\.js$/ }, args => ({
        contents: fs.readFileSync(args.path, 'utf8').replaceAll('import.meta.url', 'new URL("studio/rhwp.js", self.registration.scope).href'),
        loader: 'js', resolveDir: path.dirname(args.path),
      }));
      b.onLoad({ filter: /[\\/](server|engine)[\\/].*\.js$/ }, args => {
        if (!args.path.startsWith(root + path.sep) || args.path.includes(path.sep + 'node_modules' + path.sep)) return;
        let contents = fs.readFileSync(args.path, 'utf8');
        const relative = path.relative(root, args.path).split(path.sep).join('/');
        if (relative === 'server/toc-engine.js') {
          const start = contents.indexOf('let mod = null;'), end = contents.indexOf('class TocEngineError', start);
          if (start < 0 || end < 0) throw Error('편집기 엔진 초기화 코드를 확인하세요.');
          contents = contents.slice(0,start) + "import * as mod from '../studio/dist/rhwp.js'; const loadError=null;\n" + contents.slice(end);
        }
        if (relative === 'server/chart.js' || relative === 'server/figure-svg.js') {
          const kind = relative.includes('figure-svg') ? 'Svg' : 'Chart';
          const cut = contents.indexOf('export function render' + kind + '(');
          if (cut < 0) throw Error('튜토리얼 그림 생성기를 확인하세요.');
          contents = contents.slice(0,cut) + "export { render" + kind + " } from '../deploy/github-pages/browser/figures.js';";
        }
        if (relative === 'engine/pdf2/scene.js') {
          // A service worker has OffscreenCanvas and ImageDecoder: pdf.js would hand images over as ImageBitmap. The engine reads raw pixels
          // (as in Node), so turn both off — the same image data the server gets.
          const open = 'isEvalSupported: false,';
          if (contents.split(open).length !== 3) throw Error('PDF 엔진의 pdf.js 열기 옵션을 확인하세요: ' + relative);
          contents = contents.replaceAll(open, open + ' isOffscreenCanvasSupported: false, isImageDecoderSupported: false,');
        }
        if (relative === 'engine/pdf2/png.js') {
          // Vector art → PNG uses resvg: the installed server reads its wasm from node_modules; here it comes from the site (build-personal copies it).
          const start = contents.indexOf('let resvgPromise = null;'), end = contents.indexOf('/** SVG 글 → PNG', start);
          if (start < 0 || end < 0) throw Error('PDF 엔진의 그림 엔진 읽기 코드를 확인하세요: ' + relative);
          contents = contents.slice(0, start) + `import * as ResvgWasm from '@resvg/resvg-wasm';
let resvgPromise = null;
async function resvg() {
  resvgPromise ||= (async () => {
    const response = await fetch(new URL('vendor/resvg/index_bg.wasm', self.registration.scope));
    if (!response.ok) throw new Error('그림 엔진을 읽지 못했습니다 (' + response.status + ')');
    try { await ResvgWasm.initWasm(response); } catch (e) { if (!/already/i.test(String(e?.message))) throw e; }
    return ResvgWasm.Resvg;
  })().catch(e => { resvgPromise = null; throw e; });
  return resvgPromise;
}
export const resvgClass = () => resvg();
` + contents.slice(end);
        }
        if (relative === 'server/mcp2/preview.js' || relative === 'server/mcp2/pictures.js') {
          // 따로 스레드 시작 줄(최상위 await)은 브라우저 묶음(iife)에 넣을 수 없고 브라우저에는 그 스레드도 없다
          const entry = 'if (!isMainThread && workerData?.kind === WORKER_KIND) await runWorker();';
          if (contents.split(entry).length !== 2) throw Error('쪽 그림·그림 목록의 스레드 시작 줄을 확인하세요: ' + relative);
          contents = contents.replace(entry, '');
        }
        return { contents: contents.replaceAll('import.meta.url', JSON.stringify('file:///project/' + relative)), resolveDir: path.dirname(args.path), loader: 'js' };
      });
    } }] });
  // 2026-12-21: Chrome 시크릿 창(디스크 대신 메모리 캐시)은 6.25MiB 넘는 항목을 담지 못해 서비스 워커 등록이 'Failed to access storage' 로 실패한다
  // (0.8.9 첫 빌드 6,609,102 B — 시크릿 창·Pages 워크플로의 글꼴 확인에서 앱이 열리지 않았다). 6MiB 를 넘으면 빌드를 멈춘다 — 묶음에서 뺄 것을 찾는다
  const bytes = fs.statSync(output).size;
  if (bytes > 6 * 1024 * 1024) throw new Error(`서비스 워커 묶음이 너무 큽니다: ${bytes} B (6MiB 넘음 — Chrome 시크릿 창에서 등록 실패)`);
}
