// [hwpx-cowork] 2026-12-11 밖에서 들어온 파일을 여는 일(글 뽑기·HWP → HWPX)은 떨어진 작업자 하나에서 차례로 한다(server/attach-parse-worker.js).
// 까닭: 한/글 5(HWP)·PDF·Office 파서는 이상한 파일에 메모리·시간을 끝없이 쓸 수 있고, HWP 바꾸기의 엔진(WASM)은 한번 망가지면 그 인스턴스를
// 다시 쓸 수 없다 — 본 프로세스에서 열면 공동 서버 전체가 멈춘다. 작업자는 JS 힙 1GB·작업 하나 90초 한도이고, 한도를 넘거나 오류로 끝나면
// 그 작업자를 버리고 다음 일에 새로 띄운다(망가진 WASM 을 다시 쓰지 않는다). 서버 묶음(scripts/bundle-server.mjs)은 '-worker.js' 를 밖에 둔다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerFile = path.join(root, 'server', 'attach-parse-worker.js');   // pdf-convert.js 와 같은 꼴(묶은 앱에서도 server/ 기준)
export const PARSE_TIMEOUT_MS = 90000;
export const parseStats = { done: 0, failed: 0, timeouts: 0, crashes: 0, lastMs: null };

export class ParseError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

let worker = null; let seq = 0; let running = null;
const queue = [];

function next() {
  if (running || !queue.length) return;
  const job = running = queue.shift();
  let w;
  try { w = worker ??= new Worker(workerFile, { resourceLimits: { maxOldGenerationSizeMb: 1024 } }); }
  catch (e) { running = null; job.reject(new ParseError('PARSE_FAILED', `파일 읽기 작업자를 띄우지 못했습니다: ${e?.message || e}`)); next(); return; }
  w.unref();   // 쉬는 작업자가 프로세스 끝내기를 막지 않게(일하는 동안은 아래 시간 재기가 붙잡는다)
  const started = Date.now();
  const finish = (err, value, recycle) => {
    if (running !== job) return;
    running = null; clearTimeout(timer);
    w.off('message', onMessage); w.off('error', onError); w.off('exit', onExit);
    if (recycle) { if (worker === w) worker = null; w.terminate().catch(() => {}); }
    parseStats.lastMs = Date.now() - started;
    if (err) job.reject(err); else job.resolve(value);
    next();
  };
  const onMessage = (m) => {
    if (m?.id !== job.id) return;
    if (m.ok) { parseStats.done++; finish(null, m, !!m.convertFailed); }
    else { parseStats.failed++; finish(new ParseError(m.code || 'PARSE_FAILED', m.error), null, true); }
  };
  const onError = (e) => { parseStats.crashes++; finish(new ParseError('PARSE_CRASHED', `파일을 여는 중 작업자가 멈췄습니다(${String(e?.code || e?.message || e).slice(0, 80)})`), null, true); };
  const onExit = (code) => { parseStats.crashes++; finish(new ParseError('PARSE_CRASHED', `파일을 여는 중 작업자가 끝났습니다(${code})`), null, true); };
  const timer = setTimeout(() => {
    parseStats.timeouts++;
    finish(new ParseError('PARSE_TIMEOUT', `파일을 여는 데 ${Math.round(job.timeoutMs / 1000)}초가 넘게 걸려 멈췄습니다`), null, true);
  }, job.timeoutMs);
  w.on('message', onMessage); w.on('error', onError); w.on('exit', onExit);
  w.postMessage({ id: job.id, kind: job.kind, bytes: job.bytes, ext: job.ext, name: job.name, maxChars: job.maxChars });
}

function run(job) {
  return new Promise((resolve, reject) => { queue.push({ ...job, id: ++seq, resolve, reject }); next(); });
}

/** 글 뽑기(attachments.js extractText 와 같은 결과) → { out, hwpx?: Buffer, convertFailed? } — HWP 면 바꾼 HWPX 도 */
export async function parseUntrusted(bytes, ext, { name = '', maxChars = Infinity, timeoutMs = PARSE_TIMEOUT_MS } = {}) {
  const m = await run({ kind: 'text', bytes: new Uint8Array(bytes), ext, name, maxChars, timeoutMs });
  return { out: m.out, hwpx: m.hwpx ? Buffer.from(m.hwpx.buffer, m.hwpx.byteOffset, m.hwpx.byteLength) : null, convertFailed: !!m.convertFailed };
}

/** HWP(한/글 5) → HWPX 바이트(작업자에서) */
export async function hwpToHwpxIsolated(bytes, { timeoutMs = PARSE_TIMEOUT_MS } = {}) {
  const m = await run({ kind: 'hwp', bytes: new Uint8Array(bytes), timeoutMs });
  return Buffer.from(m.hwpx.buffer, m.hwpx.byteOffset, m.hwpx.byteLength);
}
