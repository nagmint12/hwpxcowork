// [hwpx-cowork] PDF → HWPX 변환 작업자(2026-12-08) — worker_threads 안에서만 돈다(server/pdf-convert.js 가 일마다 띄우고 끝나면 버린다).
// 시간 제한은 띄운 쪽이 작업자를 끝내 지킨다.
// 받는 일: { bytes: ArrayBuffer(PDF), layout: 'editable'|'fidelity', nativeFlow?: boolean, ocr?: 'paddle' } → 돌려줌: { ok, hwpx: ArrayBuffer, pages, warnings, ms } 또는 { ok:false, code, message }
//
// [hwpx-cowork] 2026-12-17 변환 엔진 둘(사용자 지시 '운영에 반영' — docs/PDF2HWPX_REDESIGN_2026-12-16.md):
//   'pdf2'   새 엔진 engine/pdf2(순수 JS — pdf.js 로 한 번 읽어 표·칸 대각선·빗금 무늬·문단·바탕쪽으로). 편집 변환의 첫 시도에 쓴다.
//   'legacy' 예전 길: PDF 가져오기를 켠 따로 빌드한 엔진(HWPX_COWORK_PDF_ENGINE_PKG, 기본 vendor/rhwp-pdf/pkg)이 좌표를 뽑고
//            engine/pdf-flow.js 가 본문을 조립한다. 새 엔진이 실패한 PDF(암호·손상 포함 — 오류 부호는 이 길이 낸다)와
//            띄운 쪽의 두 번째 시도(layout 'fidelity')·명시적 fidelity 는 이 길로 간다.
// 고르기: 환경 변수 HWPX_COWORK_PDF_ENGINE=pdf2|legacy, 없으면 아래 DEFAULT_ENGINE.
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_ENGINE = 'pdf2';
const ENGINE = /^(pdf2|legacy)$/.test(process.env.HWPX_COWORK_PDF_ENGINE || '') ? process.env.HWPX_COWORK_PDF_ENGINE : DEFAULT_ENGINE;

const t0 = Date.now();
const pkgDir = workerData?.pkgDir;
// [hwpx-cowork] 2026-12-18 예전 길이 있나(띄운 쪽 server/pdf-convert.js 가 알려 준다 — 그 칸이 없는 앞 판 띄운 쪽은 있다고 본다).
// 없으면(설치 앱·APK) 새 엔진 한 번으로 끝내고, 못 읽은 PDF 는 그 까닭을 오류로 돌려준다(웹이 쪽 그림 길로 연다).
const legacyOk = workerData?.legacy !== false;
let mod = null, modError = null;
/** 예전 길의 PDF 전용 WASM — 처음 쓸 때 읽는다(새 엔진만 쓰는 일에서는 읽지 않는다) */
async function legacyModule() {
  if (mod || modError) return mod;
  try {
    const m = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
    globalThis.measureTextWidth ??= (font, text) => String(text).length * 10;   // toc-engine.js 와 같은 스텁(글자 폭은 엔진 안 폭 표)
    m.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) });
    mod = m;
  } catch (e) { modError = `PDF 변환 엔진을 읽지 못했습니다: ${e?.message || e}`; }
  return mod;
}

/** 엔진 오류 글의 'PDF_XXX' 표지(앞에 '유효하지 않은 파일: PDF 오류: ' 처럼 감싼 글이 붙어 온다) */
function codeOf(e) { return /\b(PDF_[A-Z][A-Z_]+)\b/.exec(String(e?.message ?? e ?? ''))?.[1] || 'ENGINE'; }

function warningsOf(d) {
  try {
    const meta = JSON.parse(d.getPdfImportDiagnostics() || 'null');
    const list = Array.isArray(meta?.warnings) ? meta.warnings : [];
    return { meta, count: list.length, sourcePages: Number.isSafeInteger(meta?.sourcePageCount) ? meta.sourcePageCount : null };
  } catch { return { count: 0, sourcePages: null }; }
}

const transferable = out => (out.buffer.byteLength === out.byteLength ? out.buffer : out.slice().buffer);

/** 새 엔진. 되면 결과를 보내고 true, 안 되면 까닭 글을 돌려준다(예전 길로 넘어간다). */
async function convertPdf2(job, t1) {
  try {
    const { pdfToHwpx } = await import('../engine/pdf2/index.js');
    // pdfToHwpx 는 받은 바이트를 복사해 읽는다 — 실패해도 job.bytes 는 예전 길이 그대로 쓴다
    // ocr 'paddle' = 글자를 윤곽으로 그린 PDF 의 글을 PaddleOCR 로 읽는다(2026-12-21 — engine/pdf2/ocrrows.js, 사용자가 고른 때만)
    const { bytes, stats } = await pdfToHwpx(new Uint8Array(job.bytes), job.ocr === 'paddle' ? { ocr: 'paddle' } : {});
    if (!stats.pages || !bytes?.length) return '쪽이 없습니다';
    const flow = { engine: 'pdf2', frames: 0, paragraphs: stats.paragraphs, naturalParas: stats.naturalParas, tables: stats.tables, cells: stats.cells,
      diagonals: stats.diagonals, hatchCells: stats.hatchCells, shapes: stats.shapes, pictures: stats.pictures, bins: stats.bins, textBoxes: stats.textBoxes,
      textart: stats.textArt, master: stats.master, headerItems: stats.headerItems, spreads: stats.spreads, imagesFailed: stats.imagesFailed,
      unknownFonts: stats.unknownFonts.length, ...(stats.paddle?.requested ? { ocr: { available: !!stats.paddle.available, rows: stats.paddle.rows || 0, made: stats.paddle.made || 0, left: stats.paddle.left || 0, ms: stats.paddle.ms || 0, ...(stats.paddle.error ? { error: String(stats.paddle.error).slice(0, 200) } : {}) } } : {}) };
    const hwpx = transferable(bytes);
    parentPort.postMessage({ ok: true, hwpx, pages: stats.pages, sourcePages: stats.sourcePages, warnings: 0, flow, ms: Date.now() - t1, initMs: t1 - t0 }, [hwpx]);
    return true;
  } catch (e) { pdf2Failure = e; return String(e?.message ?? e).slice(0, 300); }
}

// 새 엔진이 던진 오류(pdf.js 의 예외 이름)를 예전 길과 같은 오류 부호로 — 예전 길이 없을 때만 쓴다
let pdf2Failure = null;
function pdf2Code(e) {
  const s = `${e?.name || ''} ${e?.message || e || ''}`;
  if (/PasswordException|password/i.test(s)) return 'PDF_PASSWORD_REQUIRED';
  if (/InvalidPDFException|MissingPDFException|Invalid PDF|FormatError/i.test(s)) return 'PDF_PARSE_FAILED';
  return 'PDF2_FAILED';
}

/** 예전 길(2026-12-16 판 그대로). pdf2Error = 새 엔진이 넘긴 까닭(결과의 flow 에 적는다). */
async function convertLegacy(job, t1, pdf2Error = null) {
  if (!(await legacyModule())) { parentPort.postMessage({ ok: false, code: 'NOT_READY', message: modError }); return; }
  let d = null;
  try {
    if (!mod.HwpDocument.supportsPdfImport?.()) throw new Error('PDF_IMPORT_DISABLED: 이 엔진은 PDF 가져오기를 빼고 빌드했습니다');
    try { d = mod.HwpDocument.importPdf(new Uint8Array(job.bytes), { layout: job.layout === 'fidelity' ? 'fidelity' : 'editable' }); }
    catch (e) { parentPort.postMessage({ ok: false, code: codeOf(e), message: String(e?.message ?? e) }); return; }
    let pages = d.pageCount();
    const { meta, count, sourcePages } = warningsOf(d);
    let out = d.exportHwpx();
    let flow;
    if (job.nativeFlow !== false) {
      // [hwpx-cowork] WASM은 PDF 읽기와 좌표 추출을 맡고 최종 본문 XML은 작업자에서 조립한다.
      // 기존 서버도 기본 변환과 자동 재시도에 새 작업자를 쓴다. 명시적 fidelity만 제외한다.
      d.free();
      d = null;
      const { editablePdfHwpx } = await import('../engine/pdf-flow.js');
      const result = await editablePdfHwpx(out, meta, job.bytes);
      out = result.bytes;
      flow = result.stats;
      if (flow.frames) {
        d = new mod.HwpDocument(new Uint8Array(out));
        pages = d.pageCount();
      }
    }
    if (pdf2Error) flow = { ...(flow || {}), engine: 'legacy', pdf2Error };
    const hwpx = transferable(out);
    parentPort.postMessage({ ok: true, hwpx, pages, sourcePages, warnings: count, flow, ms: Date.now() - t1, initMs: t1 - t0 }, [hwpx]);
  } catch (e) {
    parentPort.postMessage({ ok: false, code: codeOf(e), message: String(e?.message ?? e) });
  } finally {
    try { d?.free?.(); } catch { /* 작업자는 곧 끝난다 */ }
  }
}

// 예전 엔진만 쓰는 설정에서는 전처럼 일을 받기 전에 엔진을 읽고, 못 읽으면 바로 알린다
if (ENGINE === 'legacy' && !(await legacyModule())) parentPort.postMessage({ ok: false, code: 'NOT_READY', message: modError });
else {
  parentPort.once('message', async (job) => {
    const t1 = Date.now();
    // 새 엔진은 편집 변환의 첫 시도에만(두 번째 시도 = layout 'fidelity' 와 명시적 fidelity 는 예전 길)
    const first = ENGINE === 'pdf2' && job.nativeFlow !== false && job.layout !== 'fidelity';
    const tried = first ? await convertPdf2(job, t1) : null;
    if (tried === true) return;
    if (!legacyOk) {
      parentPort.postMessage({ ok: false, code: first ? pdf2Code(pdf2Failure || tried) : 'NOT_READY', message: first ? `새 변환 엔진이 이 PDF 를 바꾸지 못했습니다: ${tried}` : '예전 길의 PDF 변환 엔진이 없습니다' });
      return;
    }
    await convertLegacy(job, t1, tried);
  });
}
