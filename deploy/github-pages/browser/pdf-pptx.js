// PDF → PPTX(server/pdf-pptx.js 자리). 설치판은 같은 엔진(engine/pdf2/pptx.js — 순수 JS)을 작업자 스레드에서 돌리고, 서비스 워커에는 스레드가 없어 그 자리에서 돌린다.
// 오류 부호와 글은 설치판과 같다. OCR 모델은 싣지 않아 글자가 그림(윤곽)인 쪽은 그림으로 들어간다.
import { pdfEngine } from 'pdf:engine';   // 처음 바꿀 때 켠다(pdf-engine.js)

const convert = async bytes => (await pdfEngine()).pdfToPptx(bytes);

const MAX_BYTES = 100 * 1024 * 1024;
const failure = (code, message, status = 400, detail = null) => Object.assign(new Error(message), { code, status, ...(detail ? { detail: String(detail).slice(0, 500) } : {}) });
export const pdfPptxEngines = () => ['pdf2'];

let turn = Promise.resolve();
export async function pdfToPptx(input, { engine = null } = {}) {
  if (engine && engine !== 'pdf2') throw failure('BAD_ENGINE', 'PPTX 변환 방식은 하나(pdf2)입니다 — 화면을 새로 고쳐 주세요');
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || []);
  if (!bytes.length) throw failure('BAD_FILE', '빈 파일입니다');
  if (bytes.length > MAX_BYTES) throw failure('TOO_LARGE', `PDF 가 너무 큽니다(${MAX_BYTES / 1048576}MB 까지)`, 413);
  if (!new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw failure('BAD_FILE', 'PDF 파일이 아닙니다');
  const run = turn.then(async () => {   // 한 번에 하나(메모리)
    const started = Date.now();
    let out;
    try { out = await convert(new Uint8Array(bytes)); }
    catch (error) {
      const text = `${error?.name || ''} ${error?.message || error || ''}`;
      if (/PasswordException|password/i.test(text)) throw failure('PDF_LOCKED', '암호가 걸린 PDF 는 PPTX 로 바꿀 수 없습니다');
      if (/InvalidPDFException|MissingPDFException|Invalid PDF|FormatError/i.test(text)) throw failure('BAD_FILE', 'PDF 를 읽지 못했습니다 — 손상되었거나 PDF 가 아닌 파일입니다');
      throw failure('CONVERT_FAILED', 'PDF 를 PPTX 로 바꾸지 못했습니다', 422, text);
    }
    if (!out?.bytes?.length || !out.stats?.pages) throw failure('CONVERT_FAILED', 'PDF 에서 쪽을 찾지 못했습니다', 422);
    return { bytes: Buffer.from(out.bytes), pages: out.stats.pages, warnings: Array.isArray(out.stats.warnings) ? out.stats.warnings.length : Number(out.stats.warnings) || 0, ms: Date.now() - started, engine: 'pdf2' };
  });
  turn = run.catch(() => {});
  return run;
}
