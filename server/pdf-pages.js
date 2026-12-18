// [hwpx-cowork] PDF 쪽 그림 → HWPX(2026-12-08 사용자 지시 '적어도 PDF 모양 그대로(그림처럼이라도) 열리게').
// PDF 변환 엔진(server/pdf-convert.js)이 어떤 꼴로도 못 바꾸는 PDF(지원하지 않는 글자 그리기·엔진 결함 등)도 열리게 하는 마지막 길이다.
// 브라우저가 pdf.js 로 쪽마다 그림(PNG·JPEG)을 그려 보내면(웹 판 폴더 pdf-open-choice.js), 서버가 편집기와 같은 엔진(rhwp — server/toc-engine.js)으로
// 쪽마다 그림 한 장(용지에 맞춤·글 뒤로·여백 0)인 한글 문서를 만든다. 글은 고칠 수 없는 문서가 된다(그림).
// · 받는 꼴(POST /api/docs 머리글 x-convert: pages): [4바이트 BE = 머리 JSON 길이][머리 JSON][그림 바이트를 차례로 이어 붙임]
//   머리 JSON = { v: 1, pages: [{ w, h(PDF 쪽 크기, pt), px: [폭, 높이](그림 화소), type: 'png'|'jpeg', len(바이트 수) }] }
// · 용지 = 첫 쪽 크기(가로 쪽이면 가로 용지). 크기가 다른 쪽은 그 용지 안에 비율을 지켜 맞추고 가운데 둔다.
// · 엔진 순서: 쪽 나누기 문단을 먼저 다 만들고 그 뒤에 문단마다 그림을 넣는다(그림을 넣은 문단 끝에서 쪽 나누기를 하면 그림이 새 문단으로 딸려 간다).
import { editorEngine, TocEngineError } from './toc-engine.js';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const BLANK_HWPX = fileURLToPath(new URL('./templates/blank.hwpx', import.meta.url));
export const PDF_PAGES_MAX = 500;                 // 쪽 수 한도(한 문서)
const PT = 100;                                    // 1pt = 100 HWPUNIT
const MAX_SIDE_HU = 14_400 * 100;                  // 한 변 5m 넘는 쪽은 받지 않는다(잘못 잰 값)

export class PdfPagesError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}

const isPng = (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const isJpeg = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** 받은 묶음 → [{ w, h(HU), pxW, pxH, ext, bytes }] */
export function parsePagesPayload(buf) {
  const bad = (m) => new PdfPagesError('BAD_FILE', `쪽 그림 묶음을 읽지 못했습니다: ${m}`, 400);
  if (!Buffer.isBuffer(buf) || buf.length < 8) throw bad('비어 있습니다');
  const headLen = buf.readUInt32BE(0);
  if (!headLen || headLen > 1_000_000 || 4 + headLen > buf.length) throw bad('머리 길이');
  let head;
  try { head = JSON.parse(buf.subarray(4, 4 + headLen).toString('utf8')); } catch { throw bad('머리 JSON'); }
  if (head?.v !== 1 || !Array.isArray(head.pages) || !head.pages.length) throw bad('쪽 목록');
  if (head.pages.length > PDF_PAGES_MAX) throw new PdfPagesError('TOO_LARGE', `쪽이 너무 많습니다(${PDF_PAGES_MAX}쪽까지)`, 413);
  let at = 4 + headLen;
  const pages = head.pages.map((p, i) => {
    const len = Number(p?.len);
    const w = Math.round(Number(p?.w) * PT); const h = Math.round(Number(p?.h) * PT);
    const pxW = Math.round(Number(p?.px?.[0])); const pxH = Math.round(Number(p?.px?.[1]));
    if (!Number.isSafeInteger(len) || len <= 0 || at + len > buf.length) throw bad(`${i + 1}쪽 길이`);
    if (!(w > 0 && h > 0 && w <= MAX_SIDE_HU && h <= MAX_SIDE_HU)) throw bad(`${i + 1}쪽 크기`);
    if (!(pxW > 0 && pxH > 0 && pxW <= 20000 && pxH <= 20000)) throw bad(`${i + 1}쪽 화소 크기`);
    const bytes = buf.subarray(at, at + len); at += len;
    const ext = isPng(bytes) ? 'png' : isJpeg(bytes) ? 'jpg' : null;
    if (!ext) throw bad(`${i + 1}쪽 그림 꼴(PNG·JPEG 만)`);
    return { w, h, pxW, pxH, ext, bytes };
  });
  if (at !== buf.length) throw bad('남는 바이트');
  return pages;
}

/** 쪽 그림 → HWPX 바이트(Buffer). 실패면 PdfPagesError */
export function pagesToHwpx(pages) {
  let m;
  try { m = editorEngine(); } catch (e) { throw new PdfPagesError('NOT_READY', e.message, 503); }
  const d = new m.HwpDocument(new Uint8Array(fs.readFileSync(BLANK_HWPX)));
  try {
    // 용지 = 첫 쪽. rhwp PageDef 의 width·height 는 세로 방향 값이고 landscape 가 돌린다(가로 쪽 = 짧은 변·긴 변 + landscape)
    const W = pages[0].w, H = pages[0].h;
    const land = W > H;
    const pd = JSON.parse(d.getPageDef(0));
    d.setPageDef(0, JSON.stringify({ ...pd, width: Math.min(W, H), height: Math.max(W, H), landscape: land, marginLeft: 0, marginRight: 0, marginTop: 0, marginBottom: 0, marginHeader: 0, marginFooter: 0, marginGutter: 0 }));
    for (let i = 1; i < pages.length; i++) {
      const n = d.getParagraphCount(0);
      d.insertPageBreak(0, n - 1, d.getParagraphLength(0, n - 1));
    }
    if (d.getParagraphCount(0) !== pages.length) throw new PdfPagesError('CONVERT_FAILED', '쪽 문단을 만들지 못했습니다', 500);
    pages.forEach((p, i) => {
      // 용지 안에 비율을 지켜 맞춤(첫 쪽과 같은 크기면 용지 그대로)
      const s = Math.min(W / p.w, H / p.h);
      const w = Math.max(1, Math.round(p.w * s)), h = Math.max(1, Math.round(p.h * s));
      const r = JSON.parse(d.insertPicture(0, i, 0, '', p.bytes, w, h, p.pxW, p.pxH, p.ext, `${i + 1}쪽`));
      if (!r?.ok) throw new PdfPagesError('CONVERT_FAILED', `${i + 1}쪽 그림을 넣지 못했습니다`, 500);
      d.setPictureProperties(0, r.paraIdx, r.controlIdx, JSON.stringify({ textWrap: 'BehindText', vertRelTo: 'Paper', horzRelTo: 'Paper', vertOffset: Math.round((H - h) / 2), horzOffset: Math.round((W - w) / 2) }));
    });
    return Buffer.from(d.exportHwpx());
  } catch (e) {
    if (e instanceof PdfPagesError) throw e;
    throw new PdfPagesError(e instanceof TocEngineError && e.code === 'NOT_READY' ? 'NOT_READY' : 'CONVERT_FAILED', `쪽 그림으로 한글 문서를 만들지 못했습니다: ${e?.message || e}`, 500);
  } finally { d.free?.(); }
}
