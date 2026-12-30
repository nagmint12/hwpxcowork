// 2026-12-18 user request: the Pages personal editor converts PDF to HWPX too (server/pdf-convert.js stand-in).
// The installed server runs the new engine (engine/pdf2 — pure JS, pdf.js via unpdf) in a separate worker thread with the older
// WASM path as a fallback. A service worker has neither worker threads nor that WASM: it runs the same pdf2 engine in place and,
// when pdf2 cannot read a file, the page falls back to page pictures (x-convert: pages — server/pdf-pages.js), as on the server.
import { pdfEngine } from 'pdf:engine';   // 처음 바꿀 때 켠다(pdf-engine.js)

const convert = async bytes => (await pdfEngine()).pdfToHwpx(bytes);

const MAX_PDF = 200 * 1024 * 1024;

export function pdfConvertAvailable() { return true; }

function failure(code, message, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

// Same error codes as the server worker (server/pdf-convert-worker.js pdf2Code) so the page decides its fallback the same way.
function codeOf(e) {
  const s = `${e?.name || ''} ${e?.message || e || ''}`;
  if (/PasswordException|password/i.test(s)) return 'PDF_PASSWORD_REQUIRED';
  if (/InvalidPDFException|MissingPDFException|Invalid PDF|FormatError/i.test(s)) return 'PDF_PARSE_FAILED';
  return 'PDF2_FAILED';
}

export async function pdfToHwpx(input, opts = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || []);
  if (!bytes.length) throw failure('BAD_FILE', 'PDF 가 비어 있습니다');
  if (bytes.length > MAX_PDF) throw failure('TOO_LARGE', 'PDF 가 너무 큽니다(최대 200MB)', 413);
  if (opts.layout === 'fidelity') throw failure('NOT_READY', '쪽 모양 그대로 바꾸기는 설치판에서 제공합니다', 503);
  const t0 = Date.now();
  let out;
  try { out = await convert(new Uint8Array(bytes)); }
  catch (e) { throw failure(codeOf(e), `PDF 를 한글 문서로 바꾸지 못했습니다: ${String(e?.message ?? e).slice(0, 300)}`); }
  const { bytes: hwpx, stats } = out || {};
  if (!stats?.pages || !hwpx?.length) throw failure('PDF_PARSE_FAILED', 'PDF 에서 쪽을 찾지 못했습니다');
  return { bytes: Buffer.from(hwpx), layout: 'editable', pages: stats.pages, sourcePages: stats.sourcePages, warnings: 0,
    flow: { engine: 'pdf2', paragraphs: stats.paragraphs, tables: stats.tables, pictures: stats.pictures }, ms: Date.now() - t0 };
}
