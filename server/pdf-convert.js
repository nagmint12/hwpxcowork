// [hwpx-cowork] PDF → HWPX 변환(2026-12-08 사용자 지시 '운영에서 켜고' — 고른 방식: 서버에서 변환).
// 문서함에 PDF 를 올리거나 파일 열기로 PDF 를 고를 때 'HWPX 로 바꿔 열기'를 고르면 서버가 PDF 가져오기를 켠 따로 빌드한 엔진으로
// 편집 우선(editable — 본문 흐름·쪽 여백·단을 원본에서 잰 꼴) HWPX 를 만들어 보통 문서로 등록한다(server/service.js createDocument).
// · 편집기 엔진(vendor/rhwp/pkg — 웹 WASM)은 그대로다(PDF 가져오기를 넣으면 웹 WASM 이 커진다 — 2026-11-10 뺐다).
// · 변환 엔진 자리 HWPX_COWORK_PDF_ENGINE_PKG(기본 vendor/rhwp-pdf/pkg). 없거나 PDF 가져오기가 빠진 빌드면 예전 길이 꺼진다
//   (2026-12-18 부터 새 엔진 engine/pdf2 가 있으면 features.pdfConvert 는 켜진다 — 아래 pdfConvertAvailable).
// · 엔진은 동기라 작업자 스레드(server/pdf-convert-worker.js)에서 돌리고 일마다 새로 띄워 끝나면 버린다(WASM 메모리를 남기지 않는다).
//   한 번에 하나, 기다림은 PDF_MAX_QUEUE 까지(넘으면 BUSY), 시간 제한을 넘으면 작업자를 끝낸다(TIMEOUT).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.resolve(root, process.env.HWPX_COWORK_PDF_ENGINE_PKG || path.join('vendor', 'rhwp-pdf', 'pkg'));
const workerFile = path.join(root, 'server', 'pdf-convert-worker.js');   // layout-check.js 와 같은 꼴(묶은 앱에서도 server/ 기준)
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const TIMEOUT_MS = num(process.env.HWPX_COWORK_PDF_TIMEOUT_MS, 180000);
const MAX_BYTES = num(process.env.HWPX_COWORK_PDF_MAX_BYTES, 100 * 1024 * 1024);
const MAX_QUEUE = 3;

export class PdfConvertError extends Error {
  constructor(code, message, status = 400, detail = null) { super(message); this.code = code; this.status = status; if (detail) this.detail = String(detail).slice(0, 500); }
}

let available = null;
/** 예전 길의 변환 엔진이 있고 PDF 가져오기를 켠 빌드인가(빌드 정보 cowork-engine.json 의 features 가 'default' — 서버 시작 뒤 한 번 본다) */
export function pdfLegacyAvailable() {
  if (available != null) return available;
  try {
    const ok = fs.existsSync(path.join(pkgDir, 'rhwp.js')) && fs.existsSync(path.join(pkgDir, 'rhwp_bg.wasm'));
    const info = ok && fs.existsSync(path.join(pkgDir, 'cowork-engine.json')) ? JSON.parse(fs.readFileSync(path.join(pkgDir, 'cowork-engine.json'), 'utf8')) : null;
    available = !!ok && (!info || info.features === 'default');
  } catch { available = false; }
  return available;
}

// [hwpx-cowork] 2026-12-18 새 엔진만 있어도 변환을 켠다(사용자 지시 '0.8.5 APK … 새로 바뀐 pdf 변환 기능 포함해서 가능해야') — 설치 앱·APK 에는
// 예전 길의 PDF 전용 WASM(vendor/rhwp-pdf/pkg)이 없어 변환이 늘 꺼져 있었다. 새 엔진 engine/pdf2 는 순수 JS(unpdf 의 pdf.js)라 함께 실린다.
// 예전 길이 있으면 지금처럼 새 엔진이 못 읽은 PDF 와 두 번째 시도(fidelity)를 맡고, 없으면 새 엔진 한 번으로 끝낸다(못 읽으면 웹이 쪽 그림 길로).
// HWPX_COWORK_PDF_ENGINE=legacy 면 예전 길만(그 엔진이 없으면 꺼짐 — 작업자의 엔진 고르기와 같다).
let pdf2 = null;
function pdf2Available() {
  if (pdf2 != null) return pdf2;
  pdf2 = process.env.HWPX_COWORK_PDF_ENGINE !== 'legacy'
    && fs.existsSync(path.join(root, 'engine', 'pdf2', 'index.js'))
    && fs.existsSync(path.join(root, 'node_modules', 'unpdf', 'dist', 'index.mjs'));
  return pdf2;
}

/** PDF 를 HWPX 로 바꿀 수 있나(새 엔진 또는 예전 길) — features.pdfConvert */
export function pdfConvertAvailable() { return pdfLegacyAvailable() || pdf2Available(); }

// [hwpx-cowork] 2026-12-21 PaddleOCR 한국어 글자 인식(사용자 지시 'PaddleOCR 한국어 모델(cls 끔)을 별도로 넣어줘 … PDF 불러올 때 OCR 로 불러올지 개인이 선택').
// 새 엔진(engine/pdf2/ocrrows.js)이 글자를 윤곽 경로로 그린 PDF 의 글을 읽는다. 모델 vendor/paddleocr/korean(HWPX_COWORK_OCR_MODEL_DIR)·런타임 onnxruntime-web 이
// 있어야 켜진다 — features.pdfOcr. 본 프로세스에서는 파일만 본다(모델은 변환 작업자가 읽는다).
let ocrOk = null;
export function pdfOcrAvailable() {
  if (ocrOk != null) return ocrOk;
  try {
    const dir = path.resolve(process.env.HWPX_COWORK_OCR_MODEL_DIR || path.join(root, 'vendor', 'paddleocr', 'korean'));
    ocrOk = pdf2Available() && fs.existsSync(path.join(dir, 'rec.onnx')) && fs.existsSync(path.join(dir, 'dict.txt'))
      && fs.existsSync(path.join(root, 'node_modules', 'onnxruntime-web', 'package.json'));
  } catch { ocrOk = false; }
  return ocrOk;
}
// OCR 을 켠 변환의 시간 제한 배수 — 윤곽 글자 1,800자 10쪽이 약 18초(작업자 한 코어). 글이 많은 긴 문서도 끝나게
const OCR_TIMEOUT_FACTOR = 3;

/** 엔진 오류 앞머리 → 사용자 글·HTTP 상태 */
function explain(code, message) {
  if (/^PDF_(PASSWORD_REQUIRED|PASSWORD_INVALID|ENCRYPTION_UNSUPPORTED)$/.test(code)) return new PdfConvertError('PDF_LOCKED', '암호가 걸린 PDF 는 HWPX 로 바꿀 수 없습니다', 400);
  if (/^PDF_(INVALID_INPUT|PARSE_FAILED|NO_DOCUMENT)$/.test(code)) return new PdfConvertError('BAD_FILE', 'PDF 를 읽지 못했습니다 — 손상되었거나 PDF 가 아닌 파일입니다', 400);
  if (/^PDF_RESOURCE_(LIMIT|POLICY)$/.test(code)) return new PdfConvertError('TOO_LARGE', 'PDF 가 너무 크거나 복잡해 HWPX 로 바꾸지 못했습니다', 413);
  if (code === 'NOT_READY' || code === 'PDF_IMPORT_DISABLED') return new PdfConvertError('NOT_READY', 'PDF 변환 엔진이 준비되지 않았습니다', 503);
  return new PdfConvertError('CONVERT_FAILED', `PDF 를 HWPX 로 바꾸지 못했습니다 (${code})`, 422, message);
}

const queue = [];
let running = null;
// [hwpx-cowork] 2026-12-22 문서 작업자(server/doc-workers.js) — 작업자는 메인의 변환 대기열(한 번에 하나)을 함께 쓴다
let remote = null;
export function setPdfConverter(fn) { remote = fn; }
export const pdfConvertStats = { done: 0, failed: 0, timeouts: 0, busy: 0, retries: 0, lastMs: null };
// [hwpx-cowork] 2026-12-21 관리자 [상태](server/health.js) — 지금 도는 일·기다리는 일 수와 시작 뒤 셈, 마지막 실패(코드만)
let lastFailure = null;
export function pdfConvertState() { return { active: running ? 1 : 0, queued: queue.length, ...pdfConvertStats, lastFailure }; }
// 다른 꼴로 다시 해 볼 만한 실패(엔진 오류·작업자 멈춤). PDF_LOCKED·BAD_FILE·TOO_LARGE·TIMEOUT·BUSY·NOT_READY 는 꼴과 무관하다
const RETRY_CODES = new Set(['CONVERT_FAILED']);

// [hwpx-cowork] 2026-12-16 변환 작업자 JS 힙 512 → 1024 MB. 117쪽 한컴 PDF(대학 사업계획서)의 본문 조립(engine/pdf-flow.js —
// 구역마다 XML 을 읽고 고친다)이 512 MB 에서 'JS heap out of memory' 로 멈춰 쪽 그림으로만 들어갔다(1024 MB 면 20초 120쪽,
// artifacts/pdf-reject-20261216/heap.mjs). 변환은 한 번에 하나(queue)라 동시에 하나만 잡는다. WASM 메모리는 이 한도 밖.
const HEAP_MB = 1024;

function next() {
  if (running || !queue.length) return;
  const job = queue.shift();
  running = job;
  const t0 = Date.now();
  let settled = false;
  // legacy = 예전 길이 있나(없으면 작업자는 새 엔진 한 번으로 끝낸다 — 2026-12-18)
  const w = new Worker(workerFile, { workerData: { pkgDir, legacy: pdfLegacyAvailable() }, resourceLimits: { maxOldGenerationSizeMb: HEAP_MB } });
  const layout = job.layouts[0];
  const finish = (err, out) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    w.terminate().catch(() => {});
    running = null;
    // [hwpx-cowork] 2026-12-08 편집 우선(editable) 꼴이 실패하면 같은 일 자리에서 쪽 모양 우선(fidelity) 꼴로 한 번 더 —
    // editable 만 거치는 단 흐름 짜기의 엔진 결함(빈 목록 중앙값 패닉 등)으로 PDF 하나가 통째로 안 열리던 것(ActionObject.pdf).
    // 엔진이 패닉하면 그 WASM 인스턴스는 다시 못 쓰므로 새 작업자로. 암호·손상·크기 한도·시간 초과는 꼴을 바꿔도 같으니 다시 하지 않는다.
    if (err && job.layouts.length > 1 && RETRY_CODES.has(err.code)) {
      job.layouts.shift();
      job.failures.push({ layout, code: err.code, detail: err.detail || err.message });
      pdfConvertStats.retries++;
      queue.unshift(job);
      setImmediate(next);
      return;
    }
    if (err) { pdfConvertStats.failed++; lastFailure = { at: new Date().toISOString(), code: String(err.code || 'FAILED') }; if (job.failures.length) err.tried = [...job.failures.map((f) => f.layout), layout]; job.reject(err); } else {
      pdfConvertStats.done++; pdfConvertStats.lastMs = Date.now() - t0;
      job.resolve({ ...out, layout, ...(job.failures.length ? { fallbackFrom: job.failures } : {}) });
    }
    setImmediate(next);
  };
  const timer = setTimeout(() => { pdfConvertStats.timeouts++; finish(new PdfConvertError('TIMEOUT', `PDF 변환이 ${Math.round(job.timeoutMs / 1000)}초 안에 끝나지 않아 멈췄습니다`, 504)); }, job.timeoutMs);
  w.on('message', (m) => {
    if (m?.ok) finish(null, { bytes: Buffer.from(m.hwpx), pages: m.pages, sourcePages: m.sourcePages ?? null, warnings: m.warnings || 0, ms: m.ms,
      ...(m.flow ? { flow: m.flow } : {}) });
    else finish(explain(m?.code || 'ENGINE', m?.message || ''));
  });
  w.on('error', (e) => finish(new PdfConvertError('CONVERT_FAILED', `PDF 변환 작업자가 멈췄습니다: ${e?.message || e}`, 500)));
  w.on('exit', (c) => finish(new PdfConvertError('CONVERT_FAILED', `PDF 변환 작업자가 끝났습니다(코드 ${c})`, 500)));
  // PDF 바이트는 작업자에게 넘긴다(복사본 — 부른 쪽의 Buffer 는 그대로)
  const ab = job.bytes.buffer.slice(job.bytes.byteOffset, job.bytes.byteOffset + job.bytes.byteLength);
  // 편집 변환의 두 번째 시도도 좌표만 fidelity로 얻는다. 최종 문서는 같은 본문 생성기를 거친다.
  w.postMessage({ bytes: ab, layout, nativeFlow: job.nativeFlow, ...(job.ocr ? { ocr: job.ocr } : {}) }, [ab]);
}

/**
 * PDF 바이트 → { bytes: HWPX Buffer, pages(바꾼 문서 쪽 수), sourcePages, warnings(엔진 경고 수), ms, layout(실제로 바꾼 꼴), fallbackFrom?([{layout, code, detail}]) }.
 * layout 'editable'(기본 — 편집 우선) | 'fidelity'(쪽마다 글상자). ocr 'paddle' = 윤곽 글자를 PaddleOCR 로 읽기(새 엔진 길만 — 못 쓰면 그냥 바꾼다).
 * 실패면 PdfConvertError(code·status).
 */
export function pdfToHwpx(bytes, { layout = 'editable', timeoutMs, ocr = null } = {}) {
  if (remote) return remote(bytes, { layout, ocr, ...(timeoutMs ? { timeoutMs } : {}) });
  const wantOcr = ocr === 'paddle' && pdfOcrAvailable();
  timeoutMs ??= wantOcr ? TIMEOUT_MS * OCR_TIMEOUT_FACTOR : TIMEOUT_MS;
  if (!pdfConvertAvailable()) return Promise.reject(new PdfConvertError('NOT_READY', 'PDF 변환 엔진이 준비되지 않았습니다', 503));
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!buf.length) return Promise.reject(new PdfConvertError('BAD_FILE', '빈 파일입니다', 400));
  if (buf.length > MAX_BYTES) return Promise.reject(new PdfConvertError('TOO_LARGE', `PDF 가 너무 큽니다(${Math.round(MAX_BYTES / 1048576)}MB 까지)`, 413));
  if (buf.subarray(0, 1024).indexOf('%PDF-') < 0) return Promise.reject(new PdfConvertError('BAD_FILE', 'PDF 파일이 아닙니다', 400));
  if (queue.length >= MAX_QUEUE) { pdfConvertStats.busy++; return Promise.reject(new PdfConvertError('BUSY', '다른 PDF 를 바꾸는 중입니다 — 잠시 뒤 다시 해 주세요', 503)); }
  // editable 이 실패하면 fidelity 로 한 번 더(위 finish) — fidelity 를 고른 일은 한 번만.
  // fidelity 는 예전 길만 하므로 그 엔진이 없으면 다시 시도하지 않고, fidelity 를 고른 일은 받지 않는다(2026-12-18).
  const legacy = pdfLegacyAvailable();
  if (layout === 'fidelity' && !legacy) return Promise.reject(new PdfConvertError('NOT_READY', '쪽 모양 우선(fidelity) 변환 엔진이 준비되지 않았습니다', 503));
  const layouts = layout === 'fidelity' ? ['fidelity'] : legacy ? ['editable', 'fidelity'] : ['editable'];
  return new Promise((resolve, reject) => { queue.push({ bytes: buf, layouts, nativeFlow: layout !== 'fidelity', failures: [], timeoutMs, ...(wantOcr ? { ocr: 'paddle' } : {}), resolve, reject }); next(); });
}
