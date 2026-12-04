// [hwpx-cowork] 다른 문서(예시·조각)의 표를 본보기로 새 표 만들기(2026-12-03 — DESIGN §3.3 table like 외부 원본, M0 시제품 p6 길 A).
// 지금 like 는 같은 문서의 표만 받는다(engine/doc.js _tableModel). 여기서는 원본 사본에서 insertTableAfter({like}) 로 표를 만들고,
// 그 표 문단 하나만 든 작은 문서를 target.insertDocumentAfter 로 옮긴다 — 모양 번호는 importFormattingRefs 가 target 정의로 옮긴다.
// 같은 크기면 칸마다 본보기 칸 모양, 다른 크기면 행 종류별 모양(지금 like 와 같은 규칙).
import { containerFromBytesSync, docBytesSync } from '../toc.js';
import { bareFirstParagraph } from './snippet.js';

const MM = 7200 / 25.4;
/**
 * [hwpx-cowork] 2026-12-03(강원도 보도자료 실측 — 일정표 차이 73): 새 표가 본보기와 줄·칸 수가 같으면 본보기의 칸 너비·표 폭·줄 높이·합친 칸을 그대로.
 * insertTableAfter 의 like 는 칸 모양만 빌리고 폭은 본문 폭에 맞추며(본보기 49,890 → 48,190) 합친 칸을 버렸다.
 * 합친 칸은 새 rows 에서 그 칸이 덮는 자리가 모두 비었을 때만 합친다(글이 있으면 그 사람이 합치지 않은 표를 원한 것)
 */
function sameGridGeometry(work, likeKey, rows, headerRows = 1) {
  // [hwpx-cowork] 2026-12-03 엔진이 표 소유자별로 읽은 칸을 쓴다. 안쪽 표가 바깥 칸의 주소·너비보다 먼저 나올 수 있다.
  const { t: ex } = work._tableTarget(likeKey);
  const nCols = Math.max(...rows.map((r) => r.length));
  // 칸 수가 같으면 칸 너비·표 폭은 늘 본보기대로, 줄 수까지 같으면 줄 높이·합친 칸도
  if (!ex || ex.cols !== nCols) return null;
  const sameRows = ex.rows === rows.length;
  const cells = ex.cells;
  const ops = []; const out = rows.map((r) => Array.from({ length: nCols }, (_, c) => r[c] ?? ''));
  const colW = Array.from({ length: ex.cols }, (_, c) => cells.find((x) => x.col === c && x.colSpan === 1)?.width);
  if (colW.every((w) => w > 0)) { const total = Number(/\bwidth="(\d+)"/.exec(ex.parts['hp:sz'])?.[1]) || colW.reduce((s, w) => s + w, 0); ops.push({ op: 'col_widths', widths: colW, total_mm: Math.round((total / MM) * 1000) / 1000 }); }
  if (sameRows) {
    const rowsByHeight = new Map();
    for (let r = 0; r < ex.rows; r++) {
      const height = cells.find(c => c.row === r && c.rowSpan === 1)?.height;
      const mm = Math.round(height / MM * 1000) / 1000;
      if (!(mm >= 1 && mm <= 300)) continue;
      if (!rowsByHeight.has(mm)) rowsByHeight.set(mm, []);
      rowsByHeight.get(mm).push(r);
    }
    for (const [mm, indexes] of rowsByHeight) ops.push({ op: 'row_height', rows: indexes, height_mm: mm });
  }
  const text = (r, c) => String(out[r]?.[c] ?? '').trim();
  // 줄 수가 다르면 머리행 안에 든 합친 칸만(머리행 꼴은 그대로 — 「시 간」 두 칸 합침)
  for (const x of cells.filter((c) => (c.rowSpan > 1 || c.colSpan > 1) && c.row + c.rowSpan <= rows.length && (sameRows || c.row + c.rowSpan <= headerRows))) {
    let ok = true;
    for (let r = x.row; r < x.row + x.rowSpan; r++) for (let c = x.col; c < x.col + x.colSpan; c++) if ((r !== x.row || c !== x.col) && text(r, c) && text(r, c) !== text(x.row, x.col)) ok = false;
    if (!ok) continue;
    // 덮이는 자리에 위 칸과 같은 글을 되풀이해 적었으면(시간대 줄마다 같은 시각) 비운다 — 합친 칸에 글이 겹치지 않게
    for (let r = x.row; r < x.row + x.rowSpan; r++) for (let c = x.col; c < x.col + x.colSpan; c++) if (r !== x.row || c !== x.col) out[r][c] = '';
    ops.push({ op: 'merge', range: { row_from: x.row, row_to: x.row + x.rowSpan - 1, col_from: x.col, col_to: x.col + x.colSpan - 1 } });
  }
  return { rows: out, ops };
}

/**
 * @returns 새 표 열쇠(target 의 's{si}/p{after+1}#t0' 꼴)
 */
export function insertTableLikeExternal(target, si, after, source, likeKey, rows, { headerRows = 1, caption = '' } = {}) {
  const work = new source.constructor(containerFromBytesSync(docBytesSync(source)));
  const ws = work.sections[Number(/^s(\d+)/.exec(likeKey)?.[1] ?? 0)];
  const wsi = work.sections.indexOf(ws);
  const geo = sameGridGeometry(work, likeKey, rows, headerRows);
  const made0 = work.insertTableAfter(wsi, ws.bodyParas.length - 1, { rows: geo?.rows || rows, headerRows, caption, like: likeKey });
  if (typeof work.changes === 'function' && work.changes().length) work.acceptAll();
  if (geo?.ops.length) work.editTable(made0.tableKey, geo.ops);
  const s = work.sections[wsi]; const p = s.bodyParas.at(-1);
  const tableParaXml = s.xml.slice(p.start, p.end);
  // [hwpx-cowork] 2026-12-03 대기 제안의 영수증은 삽입한 표를 가리켜야 한다. 그 자리의 기존 표도 삽입 뒤 새 주소를 받는다.
  for (const [i, sec] of work.sections.entries()) {
    const first = sec.bodyParas[0];
    sec.load(sec.xml.slice(0, first.start) + bareFirstParagraph(sec.xml.slice(first.start, first.end)) + (i === wsi ? tableParaXml : '') + sec.xml.slice(sec.bodyParas.at(-1).end));
  }
  target.insertDocumentAfter(si, after, work, { importBinaries: true });
  return target.tables().find(t => t.ref === `s${si}/p${after + 1}`)?.key ?? null;
}
