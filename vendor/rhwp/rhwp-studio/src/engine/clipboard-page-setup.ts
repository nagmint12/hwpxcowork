// [hwpx-cowork] Clipboard page settings come from the received document/RTF.
// Hancom 2022 whole-document Copy carries landscape in both; object Copy carries
// portrait in both. A wide table therefore needs an explicit user choice.
import type { PageDef } from '@/core/types';

export type ClipboardPageMode = 'destination' | 'source' | 'landscape' | 'fit';

/** Read the first RTF section, excluding text, escaped words and destinations. */
export function readRtfPageSetup(rtf: string): Partial<PageDef> | null {
  if (!/^\{\\rtf\d/.test(rtf) || rtf.length > 32 * 1024 * 1024) return null;
  const values: Record<string, number> = {};
  let depth = 0;
  for (let i = 0; i < rtf.length;) {
    const c = rtf[i++];
    if (c === '{') { depth++; continue; }
    if (c === '}') { depth--; continue; }
    if (c !== '\\') continue;
    if (!/[a-z]/i.test(rtf[i] || '')) { i += rtf[i] === "'" ? 3 : 1; continue; }
    const start = i;
    while (/[a-z]/i.test(rtf[i] || '')) i++;
    const key = rtf.slice(start, i);
    const numStart = i;
    if (rtf[i] === '-') i++;
    while (/[0-9]/.test(rtf[i] || '')) i++;
    const n = i > numStart ? Number(rtf.slice(numStart, i)) : 1;
    if (rtf[i] === ' ') i++;
    if (key === 'bin' && Number.isSafeInteger(n) && n > 0) { i += n; continue; }
    if (depth !== 1) continue;
    if (key === 'sect') break;
    if (/^(paperw|paperh|pgwsxn|pghsxn|landscape|lndscpsxn|marg[lrbt]|marg[lrbt]sxn|headery|footery|gutter)$/.test(key)) values[key] = n;
  }
  const w = (values.pgwsxn ?? values.paperw) * 5;
  const h = (values.pghsxn ?? values.paperh) * 5;
  if (!(w > 0 && h > 0 && w <= 10000000 && h <= 10000000)) return null;
  const page: Partial<PageDef> = { width: Math.min(w, h), height: Math.max(w, h),
    landscape: !!(values.lndscpsxn ?? values.landscape ?? (w > h)) };
  for (const [property, section, document] of [
    ['marginLeft', 'marglsxn', 'margl'], ['marginRight', 'margrsxn', 'margr'],
    ['marginGutter', 'gutter', 'gutter'],
  ]) {
    const value = values[section] ?? values[document];
    if (Number.isFinite(value) && value >= 0) (page as any)[property] = value * 5;
  }
  // RTF margins locate the body relative to the paper; header/footer distances
  // locate their outer edges. HWP stores the intervening bands separately.
  // Hancom 2022 source: top 5668 + header 4252 -> margt 1984 / headery 1134 twips.
  for (const [bodyKey, edgeKey, marginKey, bandKey] of [
    ['margt','headery','marginTop','marginHeader'], ['margb','footery','marginBottom','marginFooter'],
  ]) {
    const body = (values[bodyKey+'sxn'] ?? values[bodyKey]) * 5;
    if (!Number.isFinite(body) || body < 0) continue;
    const edge = values[edgeKey] === undefined ? body : Math.min(body, Math.max(0, values[edgeKey] * 5));
    (page as any)[marginKey] = edge;
    (page as any)[bandKey] = body - edge;
  }
  return page;
}

export function clipboardBodyWidth(page: PageDef): number {
  return (page.landscape ? Math.max(page.width, page.height) : Math.min(page.width, page.height))
    - page.marginLeft - page.marginRight - (page.binding === 2 ? 0 : page.marginGutter);
}

function tables(doc: any): Array<{ sec: number; para: number; control: number; width: number }> {
  const result = [];
  for (let sec = 0; sec < doc.getSectionCount(); sec++) {
    for (let para = 0; para < doc.getParagraphCount(sec); para++) {
      const positions = JSON.parse(doc.getControlTextPositions(sec, para));
      for (let control = 0; control < positions.length; control++) {
        try {
          const props = JSON.parse(doc.getTableProperties(sec, para, control));
          result.push({sec, para, control, width: props.tableWidth || 0});
        } catch { /* not a top-level table */ }
      }
    }
  }
  return result;
}

export function inspectClipboardDocument(Document: any, bytes: Uint8Array): { page: PageDef; width: number } {
  const doc = new Document(bytes);
  try { return { page: JSON.parse(doc.getPageDef(0)), width: Math.max(0, ...tables(doc).map(t => t.width)) }; }
  finally { doc.free(); }
}

/** Modify an isolated source fragment; cancellation never changes the target. */
export function prepareClipboardDocument(Document: any, bytes: Uint8Array, mode: ClipboardPageMode, target: PageDef, tail: boolean): Uint8Array {
  const doc = new Document(bytes);
  try {
    if (mode === 'landscape' || mode === 'fit' || mode === 'destination') {
      for (let s = 0; s < doc.getSectionCount(); s++) {
        // Ordinary insertion follows the destination for the first section;
        // later explicit source section breaks retain their own paper.
        if (mode === 'destination' && s > 0) continue;
        const page = mode !== 'landscape' ? target : { ...JSON.parse(doc.getPageDef(s)), landscape: true };
        doc.setPageDef(s, JSON.stringify(page));
      }
    }
    if (mode === 'fit') {
      const available = clipboardBodyWidth(target);
      if (available <= 0) throw new Error('붙일 쪽의 본문 폭이 없습니다.');
      for (const t of tables(doc)) if (t.width > available) {
        const count = JSON.parse(doc.getTableDimensions(t.sec, t.para, t.control)).cellCount;
        const updates = [];
        for (let cell = 0; cell < count; cell++) {
          const props = JSON.parse(doc.getCellProperties(t.sec, t.para, t.control, cell));
          updates.push({cellIdx: cell, widthDelta: Math.floor(props.width * available / t.width) - props.width});
        }
        doc.resizeTableCells(t.sec, t.para, t.control, JSON.stringify(updates));
        if (JSON.parse(doc.getTableProperties(t.sec, t.para, t.control)).tableWidth > available)
          throw new Error('셀의 최소 너비 때문에 이 쪽 폭에 맞출 수 없습니다. 더 넓은 용지를 선택해 주세요.');
      }
    }
    if (tail) {
      const s = doc.getSectionCount() - 1, p = doc.getParagraphCount(s) - 1;
      // Separate the destination tail after all source controls, including a
      // table-only fragment whose visible text length is zero.
      doc.splitParagraph(s, p, doc.getLogicalLength(s, p));
    }
    return doc.exportHwpx();
  } finally { doc.free(); }
}

/** [hwpx-cowork] Keep the destination's preceding and following page settings
 * when the user inserts the source paper as its own section(s). The caller
 * owns the snapshot, including selection deletion, so undo is one operation.
 */
export function pasteClipboardWithPage(Document: any, doc: any, sec: number, para: number, path: string, offset: number,
  bytes: Uint8Array, mode: ClipboardPageMode, paste = (...args: any[]) => doc.pasteDocumentFragment(...args)): string {
  if (path !== '[]') return paste(sec, para, path, offset, bytes);
  const targetPage: PageDef = JSON.parse(doc.getPageDef(sec));
  const empty = doc.canAdoptDocumentFragment(sec, para, path, offset);
  const ownSection = !empty && (mode === 'source' || mode === 'landscape');
  const hasTail = ownSection && (para + 1 < doc.getParagraphCount(sec) || offset < doc.getLogicalLength(sec, para));
  const prepared = prepareClipboardDocument(Document, bytes, mode, targetPage, hasTail);
  if (ownSection) {
    if (para !== 0 || offset !== 0) {
      const split = JSON.parse(doc.splitSection(sec, para, offset));
      sec = split.section; para = split.para; offset = split.charOffset;
    }
    doc.setPageDef(sec, JSON.stringify(inspectClipboardDocument(Document, prepared).page));
  }
  const result = JSON.parse(paste(sec, para, path, offset, prepared));
  if (!result.ok) throw new Error(result.error || '붙여넣기 실패');
  if (hasTail) {
    const pastedSection = result.secIdx ?? sec;
    const tail = JSON.parse(doc.splitSection(pastedSection, result.paraIdx, result.charOffset));
    doc.setPageDef(tail.section, JSON.stringify(targetPage));
    // [hwpx-cowork] 분리용 문단은 뒤 구역으로 이동했다. 붙인 구역의 마지막
    // 문단 끝을 반환해야 커서 표시·다음 입력이 붙여넣은 쪽을 따라간다.
    result.secIdx = pastedSection;
    result.paraIdx = doc.getParagraphCount(pastedSection) - 1;
    result.charOffset = doc.getLogicalLength(pastedSection, result.paraIdx);
  }
  return JSON.stringify(result);
}
