/**
 * [hwpx-cowork] 2026-12-03 표/셀 속성 창의 셀 너비(셀 탭)·표 너비·높이(기본 탭)를 칸 크기 조절 묶음
 * (`resizeTableCells` 의 `{cellIdx, widthDelta?, heightDelta?}`)으로 바꾼다 — 한/글 2022 메뉴 대조 감사 table.md.
 *
 * 종전 셀 너비는 그 칸의 저장 너비(cellSz)만 고쳐 화면 폭은 그대로이고 다시 열면 격자가 어긋났다(12000 → 12356).
 * - 셀 너비: 바꿀 칸(앵커 + 셀 블록)이 걸친 열들을 고르고, 앵커 칸 너비가 새 값이 되도록 고른 열마다 같은 양을 더한다.
 *   그 열을 지나는 모든 칸(다른 줄 포함)이 함께 바뀌므로 격자가 맞는다 — 키보드 칸 크기 조절(buildColumnResizeUpdates)과 같은 셈.
 * - 표 너비·높이: 바뀐 양을 열(줄) 수로 똑같이 나눠(나머지는 마지막 열·줄) 모든 칸에 더한다 —
 *   Ctrl+방향키 표 비례 조절(resizeTableProportional)과 같은 셈.
 * 한/글의 블록 너비 적용 방식·표 크기 나눔 방식은 미실측이다.
 */
import type { CellInfo, TableDimensions } from '@/core/types';

export interface TableSizeRequest {
  anchorCell: number;
  blockCells?: number[];
  /** 앵커 칸의 지금 너비(HWPUNIT) */
  anchorWidth: number;
  /** 앵커 칸의 새 너비 — 없으면 셀 너비를 바꾸지 않는다 */
  anchorWidthTarget?: number;
  /** [지금, 새] 표 너비 */
  tableWidth?: [number, number];
  /** [지금, 새] 표 높이 */
  tableHeight?: [number, number];
}

export type TableSizeUpdate = { cellIdx: number; widthDelta?: number; heightDelta?: number };

/** total 을 count 몫으로 — 합이 꼭 total 이 되게 나머지는 마지막 몫에. */
export function splitEvenly(total: number, count: number): number[] {
  if (count <= 0) return [];
  const each = Math.trunc(total / count);
  return Array.from({ length: count }, (_, i) => each + (i === count - 1 ? total - each * count : 0));
}

export function buildTableSizeUpdates(
  infos: Array<Pick<CellInfo, 'row' | 'col' | 'rowSpan' | 'colSpan'>>,
  dims: Pick<TableDimensions, 'rowCount' | 'colCount'>,
  req: TableSizeRequest,
): TableSizeUpdate[] {
  const span = (n: number | undefined) => Math.max(1, n ?? 1);
  const colDelta = new Array<number>(dims.colCount).fill(0);
  const rowDelta = new Array<number>(dims.rowCount).fill(0);

  if (req.anchorWidthTarget !== undefined) {
    const anchor = infos[req.anchorCell];
    const diff = req.anchorWidthTarget - req.anchorWidth;
    if (anchor && diff) {
      const anchorCols = Array.from({ length: span(anchor.colSpan) }, (_, k) => anchor.col + k);
      const each = splitEvenly(diff, anchorCols.length);
      const cols = new Set<number>();
      for (const idx of [req.anchorCell, ...(req.blockCells ?? [])]) {
        const c = infos[idx];
        if (c) for (let k = 0; k < span(c.colSpan); k++) cols.add(c.col + k);
      }
      for (const c of cols) if (c < colDelta.length) colDelta[c] += each[0];
      // 앵커 칸 너비가 정확히 새 값이 되게 앵커 마지막 열에 나머지를 더한다.
      const lastCol = anchorCols[anchorCols.length - 1];
      if (lastCol < colDelta.length) colDelta[lastCol] += each[each.length - 1] - each[0];
    }
  }
  if (req.tableWidth) {
    splitEvenly(req.tableWidth[1] - req.tableWidth[0], dims.colCount).forEach((v, i) => { colDelta[i] += v; });
  }
  if (req.tableHeight) {
    splitEvenly(req.tableHeight[1] - req.tableHeight[0], dims.rowCount).forEach((v, i) => { rowDelta[i] += v; });
  }

  const out: TableSizeUpdate[] = [];
  infos.forEach((c, cellIdx) => {
    let w = 0;
    for (let k = 0; k < span(c.colSpan); k++) w += colDelta[c.col + k] ?? 0;
    let h = 0;
    for (let k = 0; k < span(c.rowSpan); k++) h += rowDelta[c.row + k] ?? 0;
    if (w || h) out.push({ cellIdx, ...(w ? { widthDelta: w } : {}), ...(h ? { heightDelta: h } : {}) });
  });
  return out;
}
