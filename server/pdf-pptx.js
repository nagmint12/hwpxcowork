// [hwpx-cowork] 2026-12-29 PDF → PPTX 변환(사용자 지시 — PDF 를 불러올 때 PPTX 로도).
// POST /api/office 에 PDF 를 보내며 머리글 x-convert: pptx → 여기서 바꿔 보통 PPTX 문서로 올린다(server/routes/office.js).
// 변환은 우리 해석 엔진 engine/pdf2 + PPTX 쓰기(engine/pdf2/pptx.js pdfToPptx) — 작업자 스레드(server/pdf-pptx-worker.js).
// 처음에는 GenOffice CLI 의 변환(`convert --to pptx`)도 '방식 1'로 함께 켜 두고 견줬다 — 한/글이 만든 PDF 의 숫자가 빠지고 글자가 윤곽인 PDF 는 글이 통째로 빠져
// 같은 날 사용자 결정으로 뺐다('방식 2만 남기기'). 그 길을 되살리지 않는다.
// 한 번에 하나, 기다림은 MAX_QUEUE 까지(넘으면 BUSY), 시간 제한을 넘으면 작업자를 끝낸다(TIMEOUT) — server/pdf-convert.js 와 같은 꼴.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerFile = path.join(root, 'server', 'pdf-pptx-worker.js');   // pdf-convert.js 와 같은 꼴(묶은 앱에서도 server/ 기준)
const TIMEOUT_MS = 540000;      // 글자가 윤곽인 쪽은 OCR 로 읽는다(15쪽에 30초쯤) — 긴 문서도 끝나게
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_QUEUE = 3;
const HEAP_MB = 1024;

export class PdfPptxError extends Error {
  constructor(code, message, status = 400, detail = null) { super(message); this.code = code; this.status = status; if (detail) this.detail = String(detail).slice(0, 500); }
}

let engines = null;
/** 쓸 수 있는 변환 길 — ['pdf2'] 또는 빈 배열(서버 시작 뒤 한 번만 본다). features.pdfPptx(배열 꼴은 앞 판 화면과 맞추려고 그대로 둔다) */
export function pdfPptxEngines() {
  if (engines) return engines;
  const has = (...p) => fs.existsSync(path.join(root, ...p));
  // jszip 은 보지 않는다 — 묶은 Windows 앱은 묶음 안에 넣고 node_modules 에서 지워, 되는 변환을 '없음'으로 알렸다(2026-12-30 0.9.10 앱 시험)
  engines = has('engine', 'pdf2', 'pptx.js') && has('node_modules', 'unpdf', 'dist', 'index.mjs') ? ['pdf2'] : [];
  return engines;
}

/** 엔진의 오류 부호 → 사용자 글·HTTP 상태 */
function explain(code, message) {
  if (/^PDF_(PASSWORD_REQUIRED|PASSWORD_INVALID|ENCRYPTION_UNSUPPORTED)$/.test(code)) return new PdfPptxError('PDF_LOCKED', '암호가 걸린 PDF 는 PPTX 로 바꿀 수 없습니다', 400);
  if (/^PDF_(INVALID_INPUT|PARSE_FAILED|NO_DOCUMENT)$/.test(code)) return new PdfPptxError('BAD_FILE', 'PDF 를 읽지 못했습니다 — 손상되었거나 PDF 가 아닌 파일입니다', 400);
  if (code === 'NOT_READY') return new PdfPptxError('NOT_READY', 'PDF → PPTX 변환 엔진이 준비되지 않았습니다', 503, message);
  return new PdfPptxError('CONVERT_FAILED', `PDF 를 PPTX 로 바꾸지 못했습니다 (${code})`, 422, message);
}
const timeoutError = (ms) => new PdfPptxError('TIMEOUT', `PDF 변환이 ${Math.round(ms / 1000)}초 안에 끝나지 않아 멈췄습니다`, 504);

// ── engine/pdf2/pptx.js(작업자) ──
function viaPdf2(job) {
  return new Promise((resolve, reject) => {
    const w = new Worker(workerFile, { resourceLimits: { maxOldGenerationSizeMb: HEAP_MB } });
    let settled = false;
    const finish = (err, out) => {
      if (settled) return; settled = true;
      clearTimeout(timer); w.terminate().catch(() => {});
      if (err) reject(err); else resolve(out);
    };
    const timer = setTimeout(() => finish(timeoutError(job.timeoutMs)), job.timeoutMs);
    w.on('message', (m) => {
      if (m?.ok) finish(null, { bytes: Buffer.from(m.pptx), pages: m.pages ?? null, warnings: m.warnings || 0 });
      else finish(explain(m?.code || 'ENGINE', m?.message || ''));
    });
    w.on('error', (e) => finish(new PdfPptxError('CONVERT_FAILED', `PDF 변환 작업자가 멈췄습니다: ${e?.message || e}`, 500)));
    w.on('exit', (c) => finish(new PdfPptxError('CONVERT_FAILED', `PDF 변환 작업자가 끝났습니다(코드 ${c})`, 500)));
    const ab = job.bytes.buffer.slice(job.bytes.byteOffset, job.bytes.byteOffset + job.bytes.byteLength);   // 복사본 — 부른 쪽의 Buffer 는 그대로
    w.postMessage({ bytes: ab }, [ab]);
  });
}

const queue = [];
let running = false;
async function next() {
  if (running || !queue.length) return;
  running = true;
  const job = queue.shift();
  const t0 = Date.now();
  try {
    const out = await viaPdf2(job);
    if (!out.bytes?.length) throw explain('EMPTY', '변환 결과가 비었습니다');
    job.resolve({ ...out, ms: Date.now() - t0, engine: job.engine });
  } catch (e) {
    job.reject(e instanceof PdfPptxError ? e : new PdfPptxError('CONVERT_FAILED', `PDF 를 PPTX 로 바꾸지 못했습니다: ${e?.message || e}`, 500));
  } finally { running = false; setImmediate(next); }
}

/**
 * PDF 바이트 → { bytes: PPTX Buffer, pages(슬라이드 수, 모르면 null), ms, engine('pdf2'), warnings(경고 수) }.
 * engine 은 'pdf2' 뿐이다(없어도 된다 — 앞 판 화면이 보내는 값을 받으려고 둔다). 실패면 PdfPptxError(code·status).
 */
export async function pdfToPptx(bytes, { engine = null, timeoutMs = TIMEOUT_MS } = {}) {
  if (engine && engine !== 'pdf2') throw new PdfPptxError('BAD_ENGINE', '이 서버의 PPTX 변환 방식은 하나(pdf2)입니다 — 화면을 새로 고쳐 주세요', 400);
  if (!pdfPptxEngines().includes('pdf2')) throw explain('NOT_READY', 'pdf2');
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!buf.length) throw new PdfPptxError('BAD_FILE', '빈 파일입니다', 400);
  if (buf.length > MAX_BYTES) throw new PdfPptxError('TOO_LARGE', `PDF 가 너무 큽니다(${Math.round(MAX_BYTES / 1048576)}MB 까지)`, 413);
  if (buf.subarray(0, 1024).indexOf('%PDF-') < 0) throw new PdfPptxError('BAD_FILE', 'PDF 파일이 아닙니다', 400);
  if (queue.length >= MAX_QUEUE) throw new PdfPptxError('BUSY', '다른 PDF 를 바꾸는 중입니다 — 잠시 뒤 다시 해 주세요', 503);
  return new Promise((resolve, reject) => { queue.push({ bytes: buf, engine: 'pdf2', timeoutMs, resolve, reject }); void next(); });
}
