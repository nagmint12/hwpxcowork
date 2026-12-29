// [hwpx-cowork] 2026-12-29 PDF → PPTX 변환 작업자 — worker_threads 안에서만 돈다(server/pdf-pptx.js 가 일마다 띄우고 끝나면 버린다).
// 시간 제한은 띄운 쪽이 작업자를 끝내 지킨다. 엔진(engine/pdf2/pptx.js)은 일마다 새로 읽으므로 고친 엔진은 서버 재시작 없이 실린다.
// 받는 일: { bytes: ArrayBuffer(PDF) } → 돌려줌: { ok:true, pptx: ArrayBuffer, pages, sourcePages, warnings, ms } 또는 { ok:false, code, message }
import { parentPort } from 'node:worker_threads';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// 엔진이 던진 오류(pdf.js 의 예외 이름)를 server/pdf-convert-worker.js 와 같은 오류 부호로
function codeOf(e) {
  const s = `${e?.name || ''} ${e?.message || e || ''}`;
  if (/PasswordException|password/i.test(s)) return 'PDF_PASSWORD_REQUIRED';
  if (/InvalidPDFException|MissingPDFException|Invalid PDF|FormatError/i.test(s)) return 'PDF_PARSE_FAILED';
  return /\b(PDF_[A-Z][A-Z_]+)\b/.exec(s)?.[1] || 'PDF2_FAILED';
}

parentPort.once('message', async (job) => {
  const t0 = Date.now();
  let engine;
  // HWPX_COWORK_PDF2_PPTX_ENGINE = 후보 엔진 폴더(engine/pdf2 사본 — 체험·시험용). 없으면 운영 엔진
  try { engine = await import(process.env.HWPX_COWORK_PDF2_PPTX_ENGINE ? pathToFileURL(path.join(path.resolve(process.env.HWPX_COWORK_PDF2_PPTX_ENGINE), 'pptx.js')).href : '../engine/pdf2/pptx.js'); }
  catch (e) { parentPort.postMessage({ ok: false, code: 'NOT_READY', message: `PPTX 변환 엔진을 읽지 못했습니다: ${e?.message || e}` }); return; }
  try {
    const { bytes, stats } = await engine.pdfToPptx(new Uint8Array(job.bytes), { ocr: 'auto' });   // 'auto' = 글자가 모두 윤곽인 쪽만 PaddleOCR 로 읽는다(모델이 없으면 그림 그대로)
    if (!bytes?.length || !stats?.pages) throw new Error('쪽이 없습니다');
    // 큰 버퍼의 일부만 가리키는 결과면 그 부분만 넘긴다
    const pptx = bytes.buffer.byteLength === bytes.byteLength ? bytes.buffer : bytes.slice().buffer;
    parentPort.postMessage({ ok: true, pptx, pages: stats.pages, sourcePages: stats.sourcePages ?? null, warnings: Array.isArray(stats.warnings) ? stats.warnings.length : Number(stats.warnings) || 0, ms: Date.now() - t0 }, [pptx]);
  } catch (e) {
    parentPort.postMessage({ ok: false, code: codeOf(e), message: String(e?.message ?? e).slice(0, 500) });
  }
});
