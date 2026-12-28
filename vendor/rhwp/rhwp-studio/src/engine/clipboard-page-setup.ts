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

/** [hwpx-cowork] 2026-12-28 조각의 용지·표 폭만 읽거나 용지만 바꿀 때는 쪽 배치 없이 연다(그 길이 없는 옛 엔진은 보통 열기). */
function openFragment(Document: any, bytes: Uint8Array): any {
  return typeof Document.openWithoutLayout === 'function' ? Document.openWithoutLayout(bytes) : new Document(bytes);
}

// [hwpx-cowork] 2026-12-28 한 번의 붙여넣기에서 조각을 한 번만 연다.
// 용지 알아보기(inspect) → 용지 바꿔 내보내기(prepare) → 첫 문단 서식 읽기(studio/build/native-paste.mjs)가 저마다 같은 조각을 열었다.
// 저장 줄이 없는 조각은 열 때마다 모든 문단의 줄을 다시 나눠, 1,002쪽 조각은 한 번에 2.2초씩 세 번이 들었다.
// 알아볼 때 연 문서를 이번 작업(task)이 끝날 때까지 들고 있다가 내보내기가 이어 쓰고, 첫 문단 서식은 연 김에 읽어 그 바이트에 붙여 둔다.
// 알아보기는 읽기만 하므로 이어 쓰는 문서는 새로 연 것과 같다.
// 용지를 묻는 창처럼 작업이 끊기면 그때 놓고 종전대로 다시 연다 — 붙일 문서를 오래 들고 있지 않는다.
type FragmentFormat = { brush: any; info: any };
const formats: WeakMap<Uint8Array, FragmentFormat> = ((globalThis as any).__hwpxFragmentFormats ??= new WeakMap());
let held: { bytes: Uint8Array; doc: any } | null = null;

/** 들고 있던 조각 문서를 놓는다. `only` 를 주면 그 문서일 때만. */
function releaseHeld(only?: any): void {
  if (!held || (only && held.doc !== only)) return;
  const doc = held.doc;
  held = null;
  try { doc.free(); } catch { /* 이미 놓은 문서 */ }
}

/** 이 바이트의 첫 문단 서식을 적어 둔다. 읽지 못하면 붙일 때 종전대로 연다. */
function noteFormat(bytes: Uint8Array, doc: any): void {
  try { formats.set(bytes, { brush: doc.exportFormatBrush(0, 0, '[]', 0), info: JSON.parse(doc.getFormatBrushInfo(0, 0, '[]', 0)) }); }
  catch { formats.delete(bytes); }
}

export function inspectClipboardDocument(Document: any, bytes: Uint8Array): { page: PageDef; width: number } {
  releaseHeld();
  const doc = openFragment(Document, bytes);
  let read = false;
  try {
    const result = { page: JSON.parse(doc.getPageDef(0)), width: Math.max(0, ...tables(doc).map(t => t.width)) };
    noteFormat(bytes, doc);
    read = true;
    return result;
  } finally {
    if (read) { held = { bytes, doc }; setTimeout(() => releaseHeld(doc), 0); }
    else doc.free();
  }
}

/** Modify an isolated source fragment; cancellation never changes the target. */
export function prepareClipboardDocument(Document: any, bytes: Uint8Array, mode: ClipboardPageMode, target: PageDef, tail: boolean): Uint8Array {
  return prepareFragment(Document, bytes, mode, target, tail).bytes;
}

/** [hwpx-cowork] 2026-12-28 붙일 바이트와 그 첫 구역의 용지를 함께 돌려준다 — 용지를 알려고 다시 열지 않는다. */
function prepareFragment(Document: any, bytes: Uint8Array, mode: ClipboardPageMode, target: PageDef, tail: boolean): { bytes: Uint8Array; page: PageDef } {
  // 표 칸 크기 바꾸기('fit')는 배치 결과를 읽으므로 보통 열기를 쓴다.
  // 알아볼 때 연 같은 조각이 아직 있으면 그 문서를 이어 쓴다(쪽 배치 없이 연 문서).
  const kept = mode !== 'fit' && held?.bytes === bytes ? held.doc : null;
  if (kept) held = null; else releaseHeld();
  const doc = kept ?? (mode === 'fit' ? new Document(bytes) : openFragment(Document, bytes));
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
    const prepared = { page: JSON.parse(doc.getPageDef(0)) as PageDef, bytes: doc.exportHwpx() as Uint8Array };
    // 붙이는 쪽이 이 바이트를 다시 열어 첫 문단 서식을 읽지 않게, 내보낸 그 문서에서 읽어 둔다.
    noteFormat(prepared.bytes, doc);
    return prepared;
  } finally { doc.free(); }
}

/** [hwpx-cowork] Keep the destination's preceding and following page settings
 * when the user inserts the source paper as its own section(s). The caller
 * owns the snapshot, including selection deletion, so undo is one operation.
 */
export function pasteClipboardWithPage(Document: any, doc: any, sec: number, para: number, path: string, offset: number,
  bytes: Uint8Array, mode: ClipboardPageMode, paste = (...args: any[]) => doc.pasteDocumentFragment(...args)): string {
  // 용지를 바꾸지 않는 길은 알아볼 때 연 문서를 쓰지 않는다 — 붙이는 동안 들고 있지 않게 먼저 놓는다.
  if (path !== '[]') { releaseHeld(); return paste(sec, para, path, offset, bytes); }
  const targetPage: PageDef = JSON.parse(doc.getPageDef(sec));
  const empty = doc.canAdoptDocumentFragment(sec, para, path, offset);
  const ownSection = !empty && (mode === 'source' || mode === 'landscape');
  const hasTail = ownSection && (para + 1 < doc.getParagraphCount(sec) || offset < doc.getLogicalLength(sec, para));
  // [hwpx-cowork] 2026-12-28 빈 문서에 원본 용지 그대로 붙이면 바꿀 것이 없다. 엔진이 그 문서를 보통 열기로 들이므로 받은 바이트를 그대로 준다.
  if (empty && mode === 'source') releaseHeld();
  const { bytes: prepared, page: preparedPage } = empty && mode === 'source'
    ? { bytes, page: targetPage } : prepareFragment(Document, bytes, mode, targetPage, hasTail);
  let batch = false;
  if (ownSection) {
    if (para !== 0 || offset !== 0) {
      const split = JSON.parse(doc.splitSection(sec, para, offset));
      sec = split.section; para = split.para; offset = split.charOffset;
      // [hwpx-cowork] 2026-12-28 새로 나눈 구역의 용지 바꾸기와 붙이기를 한 번에 배치한다.
      batch = typeof Document.openWithoutLayout === 'function';
    }
    if (batch) doc.beginBatch();
  }
  let result: any;
  try {
    if (ownSection) doc.setPageDef(sec, JSON.stringify(preparedPage));
    result = JSON.parse(paste(sec, para, path, offset, prepared));
  } finally { if (batch) doc.endBatch(); }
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
