// [hwpx-cowork] 표 선택 테두리의 여덟 조절점과 선택 전 오른쪽 아래 모서리가 같은 편집을 한다.
// 수평은 한/글 실측된 전체 블록 경계 비례 조절, 높이는 현재 배치된 행 높이를 기준으로 조절한다.
import type { CellBbox } from '@/core/types';
import type { TableResizeRequest, TableTrackResize, WasmBridge } from '@/core/wasm-bridge';
import { scopeBridgeToNestedTable } from './nested-table-scope';
import { huToPagePx, pagePxToHu } from './page-units';
import type { TableRef } from './table-bbox-cache';
import type { HandleDirection } from './table-object-renderer';

type Direction = Exclude<HandleDirection, 'rotate'>;
type Frame = { pageIndex: number; x: number; y: number; width: number; height: number };
export type TableHandleDrag = { ref: TableRef; direction: Direction; frame: Frame; inline: boolean; startX: number; startY: number };

export function tablePageFrame(boxes: CellBbox[], pageIndex: number): Frame | null {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const b of boxes) {
    if (b.pageIndex !== pageIndex) continue;
    x = Math.min(x, b.x); y = Math.min(y, b.y);
    right = Math.max(right, b.x + b.w); bottom = Math.max(bottom, b.y + b.h);
  }
  return right > x && bottom > y ? { pageIndex, x, y, width: right - x, height: bottom - y } : null;
}

export function atTableCorner(frame: Frame | null, x: number, y: number, zoom: number): boolean {
  return !!frame && Math.abs(x - frame.x - frame.width) * zoom <= 4 &&
    Math.abs(y - frame.y - frame.height) * zoom <= 4;
}

export function tableBridge(wasm: WasmBridge, ref: TableRef): WasmBridge {
  return ref.path && ref.path.length > 1 ? scopeBridgeToNestedTable(wasm, ref.path) : wasm;
}

export function pageCells(wasm: WasmBridge, ref: TableRef, page: number): CellBbox[] {
  return ref.path && ref.path.length > 1
    ? wasm.getTableCellBboxesByPath(ref.sec, ref.ppi, JSON.stringify(ref.path))
    : wasm.getTableCellBboxesAtPage(ref.sec, ref.ppi, ref.ci, page);
}

export function startTableHandle(self: any, ref: TableRef, direction: Direction, frame: Frame, e: MouseEvent): void {
  e.preventDefault();
  if (self.isFormMode?.()) return;
  const props = tableBridge(self.wasm, ref).getTableProperties(ref.sec, ref.ppi, ref.ci);
  if (props.sizeProtect) return;
  const rect = self.container.querySelector('#scroll-content').getBoundingClientRect();
  self.tableHandleDrag = { ref, direction, frame, inline: props.treatAsChar, startX: e.clientX - rect.left, startY: e.clientY - rect.top };
  self.textarea.focus();
  document.addEventListener('mouseup', self.onMouseUpBound, { once: true });
}

export function tableHandleFrame(self: any, drag: TableHandleDrag, e: MouseEvent): Frame {
  const { frame, direction } = drag;
  const rect = self.container.querySelector('#scroll-content').getBoundingClientRect();
  const zoom = self.viewportManager.getZoom();
  const dx = (e.clientX - rect.left - drag.startX) / zoom;
  const dy = (e.clientY - rect.top - drag.startY) / zoom;
  const west = direction.includes('w'), north = direction.includes('n');
  const width = Math.max(huToPagePx(200), frame.width + (west ? -dx : direction.includes('e') ? dx : 0));
  const height = Math.max(huToPagePx(200), frame.height + (north ? -dy : direction.includes('s') ? dy : 0));
  return {
    ...frame, width, height,
    x: frame.x + (west && !drag.inline ? frame.width - width : 0),
    y: frame.y + (north && !drag.inline ? frame.height - height : 0),
  };
}

/** 한 쪽에 온전히 있는 행 경계만 조절의 기준으로 전달한다. 쪽 사이 여백이나 반복 제목은 행 높이에 넣지 않는다. */
function measuredRows(boxes: CellBbox[], rows: number, page: number): number[] | undefined {
  const edges = new Map<number, number>();
  for (const box of boxes) {
    if (box.pageIndex !== page) return;
    edges.set(box.row, box.y);
    edges.set(box.row + box.rowSpan, box.y + box.h);
  }
  if (edges.size !== rows + 1) return;
  const heights = Array.from({ length: rows }, (_, row) => pagePxToHu(edges.get(row + 1)! - edges.get(row)!));
  return heights.every(h => h > 0) ? heights : undefined;
}

/** 저장된 셀 최소 높이보다 실제 행이 큰 경우에만, 같은 스냅샷 안에서 화면 경계로부터 세로 편집을 시작한다. */
export function fromRenderedRows(wasm: WasmBridge, ref: TableRef, boxes: CellBbox[], request: TableTrackResize): TableResizeRequest {
  if (!boxes.length || (Array.isArray(request) && !request.some(c => c.heightDelta))) return request;
  const model = tableBridge(wasm, ref);
  const addr: [number, number, number] = [ref.sec, ref.ppi, ref.ci];
  const dims = model.getTableDimensions(...addr);
  if (boxes.length !== dims.cellCount || model.getTableProperties(...addr).cellSpacing) return request;
  const rows = measuredRows(boxes, dims.rowCount, boxes[0].pageIndex);
  if (!rows) return request;
  const differs = boxes.some(c => Math.abs(pagePxToHu(c.h) - model.getCellProperties(...addr, c.cellIdx).height) > 8);
  return differs ? { measuredRows: rows, resize: request } : request;
}

/** 한/글은 내용이 꽉 찬 이웃 칸을 줄일 수 없으면 내부 경계를 옮기지 않는다.
 * 같은 엔진이 수정 후 배치한 표 외곽을 비교해 글줄·여백·중첩 개체의 실제 하한을 적용한다.
 * 조절이 불가능하면 명령 자체의 스냅샷으로 원래 셀 높이와 격자까지 복원한다. */
export function fixedHeightBoundary(ref: TableRef, boxes: CellBbox[], request: TableResizeRequest) {
  const edit = !Array.isArray(request) && 'measuredRows' in request && 'resize' in request ? request.resize : request;
  const isFixed = Array.isArray(edit)
    ? edit.some(c => (c.heightDelta ?? 0) > 0) && edit.some(c => (c.heightDelta ?? 0) < 0)
    : 'boundary' in edit;
  if (!isFixed || !boxes.length || boxes.some(c => c.pageIndex !== boxes[0].pageIndex)) return;
  const page = boxes[0].pageIndex;
  const before = tablePageFrame(boxes, page);
  if (!before) return;
  let snapshot: number | undefined;
  return {
    capture(wasm: WasmBridge) { snapshot = wasm.saveSnapshot(); return snapshot; },
    fits(wasm: WasmBridge) {
      const after = tablePageFrame(pageCells(wasm, ref, page), page);
      // 네 경계 좌표가 각각 0.1px 단위로 주어지는 데서 생기는 최대 반올림 차이.
      if (snapshot === undefined || (after && Math.abs(after.height - before.height) <= 0.21)) return true;
      wasm.restoreSnapshot(snapshot);
      return false;
    },
  };
}

/** 모델 전체 칸을 대상으로 한다. 누른 쪽에 보이는 조각만 고치면 저장 격자가 갈라진다. */
export function resizeWholeTable(self: any, ref: TableRef, frame: Frame, target: Frame): void {
  const dw = pagePxToHu(target.width - frame.width), dh = pagePxToHu(target.height - frame.height);
  if ((!dw && !dh) || self.isFormMode?.()) return;
  const addr: [number, number, number] = [ref.sec, ref.ppi, ref.ci];
  const model = tableBridge(self.wasm, ref);
  const props = model.getTableProperties(...addr);
  if (props.sizeProtect) return;
  const dims = model.getTableDimensions(...addr);
  const local = pageCells(self.wasm, ref, frame.pageIndex);
  const right = dw && local.find(c => c.col + c.colSpan === dims.colCount);
  const all = { startRow: 0, startCol: 0, endRow: dims.rowCount - 1, endCol: dims.colCount - 1 };
  // split 표의 현재 조각만 보이는 경우에는 엔진의 전체 행 높이를 쓴다.
  const rows = dh && !props.cellSpacing && local.length === dims.cellCount
    ? measuredRows(model.getTableCellBboxes(...addr), dims.rowCount, frame.pageIndex)
    : undefined;
  self.executeOperation({
    kind: 'snapshot', operationType: 'resizeWholeTable',
    operation(wasm: WasmBridge) {
      const edit = tableBridge(wasm, ref);
      // 같은 스냅샷에서 두 축을 확정해야 대각선 끌기도 한 번에 되돌릴 수 있다.
      if (right) edit.resizeTableCells(...addr, { cellIdx: right.cellIdx, side: 'end', widthDelta: dw, selection: all });
      if (dh) edit.resizeTableCells(...addr, { tableHeightDelta: dh, measuredRows: rows });
      if (!props.treatAsChar) {
        const actual = tablePageFrame(pageCells(wasm, ref, frame.pageIndex), frame.pageIndex);
        if (actual) {
          const rightAligned = props.horzAlign === 'Right' || props.horzAlign === (frame.pageIndex % 2 ? 'Inside' : 'Outside');
          const dx = dw ? pagePxToHu(target.x - actual.x) * (rightAligned ? -1 : 1) : 0;
          const dy = dh ? pagePxToHu(target.y - actual.y) * (props.vertAlign === 'Bottom' ? -1 : 1) : 0;
          if (dx || dy) edit.setTableProperties(...addr, {
            ...(dx ? {horzOffset:(props.horzOffset ?? 0) + dx} : {}),
            ...(dy ? {vertOffset:(props.vertOffset ?? 0) + dy} : {}),
          });
        }
      }
      return self.cursor.getPosition();
    },
  });
}
