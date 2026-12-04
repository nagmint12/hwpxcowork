import { isBodyControl } from './picture-hit-policy';
/** input-handler table methods — extracted from InputHandler class */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { MoveTableCommand, MovePictureCommand, MoveShapeCommand } from './command';
import { getObjectProperties, setObjectProperties } from './input-handler-picture';
import type { CellBbox } from '@/core/types';
import type { TableCellResizeResult, TableCellResizeUpdate, TableColumnBoundaryDrag, TableResizeRequest, WasmBridge } from '@/core/wasm-bridge';
import { fixedHeightBoundary, fromRenderedRows, tableBridge } from './table-object-resize';
import type { TableRef } from './table-bbox-cache';
import type { BorderEdge } from './table-resize-renderer';
import {
  buildColumnResizeUpdates,
  KEYBOARD_RESIZE_DELTA_HWP,
  findResizeCompensationNeighbors,
  type CellSelectionRange,
  type LocalResizeUpdate,
  type ResizeArrowKey,
} from './table-resize-updates';
import { showToast } from '@/ui/toast';
import { HU_PER_PAGE_PX, huToPagePx, pagePxToHu } from './page-units';

const MIN_TABLE_CELL_SIZE_HWP = 200;

function computeResizePositionBounds(
  self: any,
  edge: BorderEdge,
  pageBboxes: CellBbox[],
): { min: number; max: number } {
  const minSizePx = huToPagePx(MIN_TABLE_CELL_SIZE_HWP);
  const { rowLines, colLines } = self.tableResizeRenderer.computeBorderLines(pageBboxes);
  const lines = edge.type === 'row'
    ? rowLines.map((line: any) => ({ pos: line.y, index: line.index }))
    : colLines.map((line: any) => ({ pos: line.x, index: line.index }));
  const lineIdx = lines.findIndex((line: any) => line.index === edge.index);
  if (lineIdx < 0) return { min: -Infinity, max: Infinity };

  const prev = lines[lineIdx - 1]?.pos;
  const next = lines[lineIdx + 1]?.pos;
  return {
    min: prev === undefined ? -Infinity : prev + minSizePx,
    max: next === undefined ? Infinity : next - minSizePx,
  };
}

function clampResizePosition(pos: number, bounds: { min: number; max: number }): number {
  return Math.min(Math.max(pos, bounds.min), bounds.max);
}

// [hwpx-cowork] E1 e: 한/글 2022 마우스 표 크기 조절의 증감은 (끝 − 시작) 을 283HU 단위로 0 쪽으로 자른 값이다.
// 시작은 누른 자리가
// 아니라 경계선 자리다. 실측(한/글 2022 화면):
// 오른쪽 바깥선 +7·+28·−14 px → +283·+1,698·−849, 안쪽 열선 +5 px 는 선 오른쪽에서 누르면 +283·왼쪽에서 누르면 0,
// −5 px 는 그 반대, 행 경계 +4·+7·+14·+28·−5·−7·−14·−28 px → +283·+283·+849·+1,698·−283·−283·−566·−1,698
// (아래 행이 반대로 보상) — 모두 '놓은 자리 − 경계선' 을 자른 값이다. 왼쪽 바깥선은 표 옮기기라 자르지 않고
// 누른 자리부터 잰다(실측 x 446·447·448 에서 +14 px → horzOffset 912 로 같음). 클릭 판정은 누른 자리부터의 이동이다.
const MOUSE_RESIZE_STEP_HU = 0x11b;

function snapMouseResize(deltaHu: number): number {
  return Math.trunc(deltaHu / MOUSE_RESIZE_STEP_HU) * MOUSE_RESIZE_STEP_HU;
}

function resolveResizeDrag(state: {
  edge: BorderEdge; borderOriginalPos: number; pointerStartX: number; pointerStartY: number;
  columnMarkerScale: number; minResizePos: number; maxResizePos: number;
}, pageX: number, pageY: number) {
  const isColumn = state.edge.type === 'col';
  const origin = state.borderOriginalPos;
  // 1 page px (96 DPI) = 75 HWPUNIT(`page-units.ts` — K15 E-7, 바꾸기는 그 한 자리). 열 입력은 모델 증감량이고 마커는 실제 선의 이동이다.
  const minDelta = pagePxToHu(state.minResizePos - origin);
  const maxDelta = pagePxToHu(state.maxResizePos - origin);
  const clamp = (delta: number) => Math.min(Math.max(delta, minDelta), maxDelta);
  const moved = isColumn ? pageX - state.pointerStartX : pageY - state.pointerStartY;
  const isClick = Math.abs(pagePxToHu(moved)) < HU_PER_PAGE_PX;
  if (!isColumn) {
    const deltaHwpUnit = clamp(snapMouseResize(pagePxToHu(pageY - origin)));
    return { deltaHwpUnit, isClick, markerPos: origin + huToPagePx(isClick ? 0 : deltaHwpUnit) };
  }
  const deltaHwpUnit = clamp(state.edge.index === 0
    ? pagePxToHu(moved)
    : snapMouseResize(pagePxToHu(pageX - origin)));
  const markerPos = origin + huToPagePx((isClick ? 0 : deltaHwpUnit) * state.columnMarkerScale);
  return { deltaHwpUnit, isClick, markerPos };
}

export function selectTableObjectFromResize(this: any, tableRef: TableRef): void {
  this.cursor.clearSelection();
  this.cursor.exitCellSelectionMode();
  this.cellSelectionRenderer?.clear();
  this.exitPictureObjectSelectionIfNeeded();
  // [#7442] 드래그 state 의 표 참조가 중첩 경로를 들고 있으면 안쪽 표를 선택한다.
  this.cursor.enterTableObjectSelectionDirect(
    tableRef.sec, tableRef.ppi, tableRef.ci,
    tableRef.path && tableRef.path.length > 1 ? [...tableRef.path] : undefined,
  );
  this.active = true;
  this.caret.hide();
  this.fieldMarker.hide();
  this.selectionRenderer.clear();
  this.renderTableObjectSelection();
  this.eventBus.emit('table-object-selection-changed', true);
  this.eventBus.emit('command-state-changed');
  this.textarea.focus();
}

/**
 * [hwpx-cowork] E1 e: 한/글 2022 에서 위 바깥선(116% y 409–411)과 오른쪽 바깥선 바깥 띠를 끌면 표를 옮긴다 — 크기는
 * 그대로, 옮긴 양은 누른 자리부터의 포인터 이동(자르지 않음: +14 px → vertOffset +912, horzOffset +912). 편집기의
 * 표 개체 옮기기(`moveTableOffset`, 놓을 때 한 번)를 그대로 쓴다. 칸 안 표는 그 길이 없어 옮기지 않는다(false).
 */
export function startTableMoveFromBorder(
  this: any, tableRef: TableRef, pageIndex: number, pageX: number, pageY: number,
): boolean {
  if (!tableRef || this.isFormMode?.() || (tableRef.path && tableRef.path.length > 1)) return false;
  selectTableObjectFromResize.call(this, tableRef);
  this.isMoveDragging = true;
  this.moveDragState = {
    tableRef: { sec: tableRef.sec, ppi: tableRef.ppi, ci: tableRef.ci },
    pageIndex,
    startPageX: pageX, startPageY: pageY,
    totalDeltaH: 0, totalDeltaV: 0,
    pendingEnterCellHit: null,
  };
  this.container.style.cursor = 'move';
  document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
  return true;
}

/**
 * 쪽 조각의 위 바깥선은 한/글에서 표 옮기기다 — 첫 조각(116% y 409–411 → vertOffset +912)도, 쪽을 넘어
 * 이어지는 조각의 위선(200% y 80–82 → +525)도 같다(hangul-scope-band·-drag-page2).
 */
export function isTableTopBorder(edge: BorderEdge, _pageBboxes: CellBbox[]): boolean {
  return edge.type === 'row' && edge.index === 0;
}

/**
 * 표를 옮기는 가로선인지 — 쪽 조각의 위선, 그리고 표가 다음 쪽으로 이어지는 조각의 아래선.
 * 한/글 2022: 2쪽으로 이어지는 1쪽 조각의 아래선(200% y 402–404)을 끌면 표를 옮긴다(+14 px → vertOffset +525,
 * −14 px → 앞 문단으로 앵커가 옮겨 1,075). 그 선에는 높이 조절 자리가 없다(hangul-scope-scan-view2·-view3,
 * -drag-view3). 표의 마지막 행이 든 조각의 아래선은 마지막 행 높이 조절이다(바깥 띠는 `isTableMoveBand`).
 * `rowLineCount` 는 이 쪽 조각의 가로선 수, `rowCount` 는 표 전체 행 수(모르면 아래선은 옮기기로 보지 않는다).
 */
export function isTableMoveBorder(
  edge: BorderEdge, pageBboxes: CellBbox[], rowLineCount: number, rowCount: () => number | undefined,
): boolean {
  if (edge.type !== 'row') return false;
  if (edge.index === 0) return true;
  if (edge.index !== rowLineCount - 1 || pageBboxes.length === 0) return false;
  const rows = rowCount();
  return rows !== undefined && Math.max(...pageBboxes.map(box => box.row + box.rowSpan)) < rows;
}

/** 표 전체 행 수(칸 안 표는 옮기는 길이 없어 undefined). */
export function topLevelTableRowCount(self: any, ref: TableRef | null | undefined): number | undefined {
  if (!ref || (ref.path && ref.path.length > 1)) return undefined;
  try {
    return self.wasm.getTableDimensions(ref.sec, ref.ppi, ref.ci).rowCount;
  } catch {
    return undefined;
  }
}

function rowLineCountOf(self: any, pageBboxes: CellBbox[]): number {
  try {
    return self.tableResizeRenderer.computeBorderLines(pageBboxes).rowLines.length;
  } catch {
    return 0;
  }
}

/** 편집기 경로에서 쓰는 꼴: 이 쪽 조각과 표 참조로 옮기는 가로선인지 본다. */
export function isTableMoveBorderAt(self: any, edge: BorderEdge, pageBboxes: CellBbox[], ref: TableRef | null): boolean {
  return isTableMoveBorder(edge, pageBboxes, rowLineCountOf(self, pageBboxes), () => topLevelTableRowCount(self, ref));
}

function findRowResizeTarget(
  pageX: number,
  pageY: number,
  bboxes: CellBbox[],
  borderOriginalPos: number,
): { cellIdx: number; side: 'start' | 'end' } | null {
  const tolerance = 4.0;
  const rounded = (v: number) => Math.round(v * 10) / 10;
  const border = rounded(borderOriginalPos);
  const candidates: Array<{ cellIdx: number; side: 'start' | 'end'; score: number }> = [];

  for (const b of bboxes) {
    if (pageX < b.x - tolerance || pageX > b.x + b.w + tolerance) continue;
    const startDistance = Math.abs(rounded(b.y) - border);
    const endDistance = Math.abs(rounded(b.y + b.h) - border);
    if (startDistance <= tolerance) {
      candidates.push({ cellIdx: b.cellIdx, side: 'start', score: Math.abs(pageX - (b.x + b.w / 2)) });
    }
    if (endDistance <= tolerance) {
      candidates.push({ cellIdx: b.cellIdx, side: 'end', score: Math.abs(pageX - (b.x + b.w / 2)) });
    }
  }

  if (candidates.length === 0) return null;

  const preferredSide: 'start' | 'end' =
    pageY <= borderOriginalPos ? 'end' : 'start';
  const preferred = candidates
    .filter(c => c.side === preferredSide)
    .sort((a, b) => a.score - b.score)[0];
  if (preferred) return { cellIdx: preferred.cellIdx, side: preferred.side };

  const fallback = candidates.sort((a, b) => a.score - b.score)[0];
  return { cellIdx: fallback.cellIdx, side: fallback.side };
}

function clampCompensatedResizeDelta(
  wasm: any,
  tableRef: TableRef,
  edge: BorderEdge,
  pairs: Array<{ targetCellIdx: number; neighborCellIdxs: number[] }>,
  requestedDelta: number,
): number {
  if (requestedDelta === 0) return 0;
  const finiteLimits: number[] = [];
  const properties = (cellIdx: number) => tableRef.path && tableRef.path.length > 1
    ? wasm.getCellPropertiesByPath(tableRef.sec, tableRef.ppi, JSON.stringify(tableRef.path), cellIdx)
    : wasm.getCellProperties(tableRef.sec, tableRef.ppi, tableRef.ci, cellIdx);

  for (const pair of pairs) {
    try {
      const targetProps = properties(pair.targetCellIdx);
      const targetSize = edge.type === 'col' ? targetProps.width : targetProps.height;
      if (requestedDelta < 0 && Number.isFinite(targetSize)) {
        finiteLimits.push(Math.max(0, Math.round(targetSize - MIN_TABLE_CELL_SIZE_HWP)));
      }

      for (const neighborCellIdx of pair.neighborCellIdxs) {
        const neighborProps = properties(neighborCellIdx);
        const neighborSize = edge.type === 'col' ? neighborProps.width : neighborProps.height;
        if (requestedDelta > 0 && Number.isFinite(neighborSize)) {
          finiteLimits.push(Math.max(0, Math.round(neighborSize - MIN_TABLE_CELL_SIZE_HWP)));
        }
      }
    } catch {
      // 조회 실패 셀은 기존 동작처럼 clamp 대상에서 제외한다.
    }
  }

  if (finiteLimits.length === 0) return requestedDelta;
  const limit = Math.min(...finiteLimits);
  if (requestedDelta > 0) return Math.min(requestedDelta, limit);
  return -Math.min(Math.abs(requestedDelta), limit);
}

export function startResizeDrag(this: any,
  edge: BorderEdge,
  pageX: number, pageY: number,
  pageBboxes: CellBbox[],
  modifiers?: MouseEvent,
): void {
  if (!this.cachedTableRef || !this.cachedCellBboxes || !this.tableResizeRenderer) return;
  const ref: TableRef = this.cachedTableRef;
  if (this.isFormMode?.() || tableBridge(this.wasm, ref).getTableProperties(ref.sec, ref.ppi, ref.ci).sizeProtect) return;
  if (isTableMoveBorderAt(this, edge, pageBboxes, this.cachedTableRef)
    && startTableMoveFromBorder.call(this, this.cachedTableRef, edge.pageIndex, pageX, pageY)) return;

  let borderOriginalPos: number;
  let columnDrag: TableColumnBoundaryDrag | undefined;
  let columnMarkerScale = 1;
  let resizeBounds: { min: number; max: number };
  let affectedCellIndices: number[] = [];
  const mode = modifiers?.shiftKey ? 'cell' : modifiers?.ctrlKey || modifiers?.metaKey ? 'grow' : null;
  let picked: {cellIdx:number; side:'start'|'end'} | undefined;
  if (edge.type === 'col') {
    // [hwpx-cowork] 2026-11-27 E1: 열 경계 끌기는 그 경계를 공유하는 모든 행 — 한/글 2022 실측
    // 쪽 좌표에서는 경계의 셀과 방향만 찾는다. 수정 대상은 엔진이 표 모델에서 구한다.
    if (!edge.anchor) return;
    const { x, cellIdx, side } = edge.anchor;
    picked = {cellIdx, side};
    borderOriginalPos = x;
    columnDrag = {
      cellIdx,
      side,
      widthDelta: 0,
      selection: this.cursor.isInCellSelectionMode() ? this.cursor.getSelectedCellRange() : null,
    };
    if (mode === 'cell') {
      const cell = pageBboxes.find(b => b.cellIdx === cellIdx);
      if (cell) columnDrag.selection = {startRow:cell.row, endRow:cell.row, startCol:cell.col, endCol:cell.col};
    }
    const path = ref.path?.length ? ref.path : [{ controlIndex: ref.ci, cellIndex: 0, cellParaIndex: 0 }];
    try {
      // [hwpx-cowork] E1 e: 오른쪽선 미리보기는 그 쪽에서 엔진이 표를 놓는 정렬을 따른다(안쪽·바깥쪽은 홀짝 쪽).
      const { minDelta, maxDelta, edgeDeltaPerWidthDelta } = this.wasm.getTableColumnDragLimits(
        ref.sec, ref.ppi, path, { ...columnDrag, pageIndex: edge.pageIndex },
      );
      resizeBounds = { min: borderOriginalPos + huToPagePx(minDelta), max: borderOriginalPos + huToPagePx(maxDelta) };
      columnMarkerScale = edgeDeltaPerWidthDelta;
    } catch (err) {
      console.warn('[InputHandler] getTableColumnDragLimits 실패:', err);
      return;
    }
  } else {
    const { rowLines } = this.tableResizeRenderer.computeBorderLines(pageBboxes);
    const line = rowLines.find((l: { index: number }) => l.index === edge.index);
    if (!line) return;
    borderOriginalPos = line.y;
    const rowTarget = findRowResizeTarget(pageX, pageY, pageBboxes, borderOriginalPos);
    if (!rowTarget) return;
    picked = rowTarget;
    const targetBox = pageBboxes.find(box => box.cellIdx === rowTarget.cellIdx);
    if (!targetBox) return;
    const boundaryRow = rowTarget.side === 'end' ? targetBox.row + targetBox.rowSpan : targetBox.row;
    const targetCoord = Math.round(rowTarget.side === 'end' ? targetBox.y + targetBox.h : targetBox.y);
    const aligned = pageBboxes.filter((box: CellBbox) =>
      box.row + box.rowSpan === boundaryRow && Math.abs(Math.round(box.y + box.h) - targetCoord) <= 1);
    const candidates = aligned.length > 0 ? aligned : pageBboxes.filter((box: CellBbox) =>
      Math.abs(Math.round((box.y + box.h) * 10) / 10 - Math.round(borderOriginalPos * 10) / 10) <= 1);
    affectedCellIndices = [...new Set<number>(candidates.map((box: CellBbox) => box.cellIdx))];
    if (affectedCellIndices.length === 0) return;
    resizeBounds = computeResizePositionBounds(this, edge, pageBboxes);
  }

  if (mode === 'grow') {
    resizeBounds.max = Infinity; // 이웃을 줄이지 않으므로 다음 괘선은 상한이 아니다.
    columnMarkerScale = 1;
  }
  this.isResizeDragging = true;
  this.resizeDragState = {
    edge,
    tableRef: { ...this.cachedTableRef },
    bboxes: this.cachedCellBboxes,
    pageBboxes,
    affectedCellIndices,
    columnDrag,
    mode, picked,
    pointerStartX: pageX,
    pointerStartY: pageY,
    columnMarkerScale,
    borderOriginalPos,
    minResizePos: resizeBounds.min,
    maxResizePos: resizeBounds.max,
  };

  // mouseup 리스너 등록 (document 레벨)
  document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
}

export function updateResizeDrag(this: any, e: MouseEvent): void {
  if (!this.resizeDragState || !this.tableResizeRenderer) return;

  const zoom = this.viewportManager.getZoom();
  const scrollContent = this.container.querySelector('#scroll-content');
  if (!scrollContent) return;
  const contentRect = scrollContent.getBoundingClientRect();
  const contentX = e.clientX - contentRect.left;
  const contentY = e.clientY - contentRect.top;
  const pageIdx = this.resizeDragState.edge.pageIndex;
  const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
  const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, scrollContent.clientWidth);
  const pageX = (contentX - pageLeft) / zoom;
  const pageY = (contentY - pageOffset) / zoom;

  const { markerPos } = resolveResizeDrag(this.resizeDragState, pageX, pageY);
  // 드래그 마커 표시
  this.tableResizeRenderer.showDragMarker(
    this.resizeDragState.edge.type,
    markerPos,
    pageIdx,
    this.resizeDragState.pageBboxes,
    zoom,
  );
}

export function finishResizeDrag(this: any, e: MouseEvent): void {
  if (!this.resizeDragState || !this.tableResizeRenderer) {
    this.cleanupResizeDrag();
    return;
  }

  const state = this.resizeDragState;

  // mouseup 이벤트 좌표에서 page 좌표 계산
  const zoom = this.viewportManager.getZoom();
  const scrollContent = this.container.querySelector('#scroll-content');
  if (!scrollContent) {
    this.cleanupResizeDrag();
    return;
  }
  const contentRect = scrollContent.getBoundingClientRect();
  const contentX = e.clientX - contentRect.left;
  const contentY = e.clientY - contentRect.top;
  const pageIdx = state.edge.pageIndex;
  const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
  const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, scrollContent.clientWidth);
  const pageX = (contentX - pageLeft) / zoom;
  const pageY = (contentY - pageOffset) / zoom;

  const { deltaHwpUnit, isClick } = resolveResizeDrag(state, pageX, pageY);
  if (isClick) {
    // [hwpx-cowork] E1 e: 한/글 정지 클릭 — 왼쪽 바깥선 ±1 px 는 표 선택(446–448), 오른쪽·아래 바깥선 위
    // (639–640, 200% 583–584·821)와 안쪽선·행 경계는 아무것도 하지 않는다(hangul-scope-scan·-scan-small).
    const shouldSelectTable = state.edge.type === 'col' && state.edge.index === 0;
    const tableRef = { ...state.tableRef };
    this.cleanupResizeDrag();
    if (state.mode && this.cursor.isInCellSelectionMode()) {
      const rc = this.hitTestCellRowCol(e);
      if (rc) {
        if (state.mode === 'cell') this.cursor.shiftSelectCell(rc.row, rc.col);
        else this.cursor.ctrlToggleCell(rc.row, rc.col);
        this.updateCellSelection();
      }
      return;
    }
    if (shouldSelectTable) {
      selectTableObjectFromResize.call(this, tableRef);
    }
    return;
  }

  const inCellSel = this.cursor.isInCellSelectionMode();
  let updates: TableResizeRequest;

  if (state.mode && state.picked) {
    const cell = state.pageBboxes.find((b: CellBbox) => b.cellIdx === state.picked.cellIdx);
    const request = cell && modifiedBoundaryRequest(this.wasm, state.tableRef, state.edge.type, cell, state.picked.side,
      {startRow:cell.row, endRow:cell.row, startCol:cell.col, endCol:cell.col}, state.mode, deltaHwpUnit);
    if (!request) { this.cleanupResizeDrag(); return; }
    updates = request;
  } else if (state.edge.type === 'col') {
    if (!state.columnDrag || deltaHwpUnit === 0) {
      this.cleanupResizeDrag();
      return;
    }
    updates = { ...state.columnDrag, widthDelta: deltaHwpUnit };
  } else {
    const pairs = state.affectedCellIndices.map((cellIdx: number) => {
      const bbox = state.bboxes.find((box: CellBbox) => box.cellIdx === cellIdx);
      return {
        targetCellIdx: cellIdx,
        neighborCellIdxs: bbox ? findResizeCompensationNeighbors(state.edge, bbox, state.bboxes)
          .map(neighbor => neighbor.cellIdx) : [],
      };
    });
    const delta = clampCompensatedResizeDelta(this.wasm, state.tableRef, state.edge, pairs, deltaHwpUnit);
    if (delta === 0) {
      this.cleanupResizeDrag();
      return;
    }
    const neighbors = new Set<number>();
    const rowUpdates: TableCellResizeUpdate[] = pairs.map(({ targetCellIdx, neighborCellIdxs }: { targetCellIdx: number; neighborCellIdxs: number[] }) => {
      for (const neighbor of neighborCellIdxs) neighbors.add(neighbor);
      return { cellIdx: targetCellIdx, heightDelta: delta };
    });
    for (const neighbor of neighbors) rowUpdates.push({ cellIdx: neighbor, heightDelta: -delta });
    updates = rowUpdates;
  }

  if (state.edge.type === 'row' && (Array.isArray(updates) || 'boundary' in updates)) {
    updates = fromRenderedRows(this.wasm, state.tableRef, state.bboxes, updates);
  }
  // WASM 배치 API 호출 (복합 셀 보상 변경은 스냅샷으로 Undo 기록)
  try {
    let result: TableCellResizeResult | undefined;
    const fixed = fixedHeightBoundary(state.tableRef, state.bboxes, updates);
    this.executeOperation({
      kind: 'snapshot',
      operationType: 'resizeTableCells',
      // [hwpx-cowork] 가로선 이동은 문단 원문을 보존하며 격자·줄 기록만 이력에 필요하다.
      captureBefore: !Array.isArray(updates) && 'widthDelta' in updates && !(state.tableRef.path?.length > 1)
        ? (wasm: any) => wasm.saveTableWidthUndo(state.tableRef.sec, state.tableRef.ppi, state.tableRef.ci)
        : fixed?.capture,
      operation: (wasm: any) => {
        // [#7189] 중첩 표는 경로로 확정한다. 평면 API 는 `(sec, ppi, ci)` 로 최외곽 표만
        // 가리켜, 안쪽 표에서 얻은 셀 번호가 **바깥 표에 적용**된다.
        const path = state.tableRef.path;
        if (path && path.length > 1) {
          result = wasm.resizeTableCellsByPath(
            state.tableRef.sec,
            state.tableRef.ppi,
            JSON.stringify(path),
            updates,
          );
        } else {
          result = wasm.resizeTableCells(
            state.tableRef.sec,
            state.tableRef.ppi,
            state.tableRef.ci,
            updates,
          );
        }
        if (result?.moved !== false && fixed && !fixed.fits(wasm)) result = { ok: true, moved: false };
        return result?.moved === false ? null : this.cursor.getPosition();
      },
    });
    if (result?.moved !== false && inCellSel) {
      if (result?.columnChanges?.length) this.cursor.remapCellSelectionColumns(result.columnChanges);
      if (result?.rowChanges?.length) this.cursor.remapCellSelectionColumns(result.rowChanges, true);
      this.updateCellSelection();
    } else if (result?.movedTable) {
      selectTableObjectFromResize.call(this, state.tableRef);
    }
  } catch (err) {
    console.warn('[InputHandler] resizeTableCells 실패:', err);
  }

  this.cleanupResizeDrag();
}

export function cleanupResizeDrag(this: any): void {
  this.isResizeDragging = false;
  this.resizeDragState = null;
  this.tableResizeRenderer?.clear();
  this.container.style.cursor = '';
  // 캐시 무효화 (크기 변경 후 bbox가 stale)
  this.cachedTableRef = null;
  this.cachedCellBboxes = null;
  if (this.dragRafId) {
    cancelAnimationFrame(this.dragRafId);
    this.dragRafId = 0;
  }
}

export function cancelImagePlacement(this: any): void {
  this.imagePlacementMode = false;
  this.imagePlacementData = null;
  this.imagePlacementDrag = null;
  this.hideImagePlacementOverlay();
  this.container.style.cursor = '';
}

export function showImagePlacementOverlay(this: any, x1: number, y1: number, x2: number, y2: number): void {
  if (!this.imagePlacementOverlay) {
    this.imagePlacementOverlay = document.createElement('div');
    this.imagePlacementOverlay.style.cssText =
      'position:fixed;border:2px dashed #0078d7;background:rgba(0,120,215,0.08);pointer-events:none;z-index:9999;';
    document.body.appendChild(this.imagePlacementOverlay);
  }
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  this.imagePlacementOverlay.style.left = `${left}px`;
  this.imagePlacementOverlay.style.top = `${top}px`;
  this.imagePlacementOverlay.style.width = `${w}px`;
  this.imagePlacementOverlay.style.height = `${h}px`;
}

export function hideImagePlacementOverlay(this: any): void {
  if (this.imagePlacementOverlay) {
    this.imagePlacementOverlay.remove();
    this.imagePlacementOverlay = null;
  }
}

export function finishImagePlacement(this: any, e: MouseEvent): void {
  const drag = this.imagePlacementDrag;
  const imgData = this.imagePlacementData;
  if (!drag || !imgData) { this.cancelImagePlacement(); return; }

  this.hideImagePlacementOverlay();

  // 클릭 위치에서 hitTest → 삽입할 문단 결정
  const hit = this.hitTestFromEvent(e);
  if (!hit) {
    this.imagePlacementDrag = null;
    this.container.style.cursor = 'crosshair';
    showToast({
      message: '그림을 넣을 문단을 찾지 못했습니다.\n문서 본문이나 표 셀 안쪽을 다시 클릭하세요.',
      durationMs: 5000,
    });
    return;
  }

  const sec = hit.sectionIndex;
  // 표 셀/글상자 안 클릭: cellPath 와 parentParaIndex (= 소유 본문 paragraph) 를 사용한다.
  // 표 셀은 기존 #1151 경로처럼 parent paragraph sibling floating 으로 삽입되고,
  // 글상자는 #1322 보강 경로에서 text_box 내부 paragraph control 로 삽입된다.
  const isTextBoxHit = hit.isTextBox === true;
  const inCell = (hit.cellPath?.length ?? 0) > 0 && hit.parentParaIndex !== undefined && !isTextBoxHit;
  const inTextBox = isTextBoxHit && (hit.cellPath?.length ?? 0) > 0 && hit.parentParaIndex !== undefined;
  const textBoxControlIdx = hit.controlIndex ?? hit.cellPath?.[0]?.controlIdx ?? hit.cellPath?.[0]?.controlIndex;
  // 표 셀: 외곽 표 소유 본문 para, 글상자: 글상자 소유 본문 para, 본문: 클릭 문단.
  const useParentPara = (inCell || inTextBox) && hit.parentParaIndex !== undefined;
  const paraIdx = useParentPara ? hit.parentParaIndex! : hit.paragraphIndex;
  const charOffset = hit.charOffset;
  const cellPathJson = (inCell || inTextBox) ? JSON.stringify(hit.cellPath) : '';

  // 크기 결정
  const zoom = this.viewportManager.getZoom();
  let wPx: number, hPx: number;
  if (drag.isDragging) {
    // 드래그 영역 크기 (화면 px → 페이지 px)
    wPx = Math.abs(drag.currentClientX - drag.startClientX) / zoom;
    hPx = Math.abs(drag.currentClientY - drag.startClientY) / zoom;
    if (wPx < 10) wPx = 10;
    if (hPx < 10) hPx = 10;
  } else {
    // 클릭만 한 경우: 원본 크기 100%
    wPx = imgData.naturalWidth;
    hPx = imgData.naturalHeight;
  }

  // px → HWPUNIT (1px = 75 HWPUNIT at 96 DPI)
  let wHwp = Math.round(wPx * 75);
  let hHwp = Math.round(hPx * 75);

  // [Task #1151 v8 결함 C / v9 결함 E] 셀 안 + 본문 floating picture 의 paper-relative
  // offset 계산. 사용자가 드래그/클릭한 위치 (drag.startClientX/Y) 를 page (= paper)
  // 좌표로 변환. v9 결함 E 후 본문 path 도 floating sibling 으로 통합되었으므로
  // inCell 제한 제거 — 본문에서도 사용자 클릭 위치 전달 필요.
  let paperOffsetXHu: number | undefined;
  let paperOffsetYHu: number | undefined;
  {
    const scrollContent = this.container.querySelector('#scroll-content');
    if (scrollContent) {
      const contentRect = scrollContent.getBoundingClientRect();
      const dragContentX = drag.startClientX - contentRect.left;
      const dragContentY = drag.startClientY - contentRect.top;
      const pageIdx = this.virtualScroll.getPageAtPoint(dragContentX, dragContentY);
      const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
      const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, scrollContent.clientWidth);
      const dragPageX = (dragContentX - pageLeft) / zoom;
      const dragPageY = (dragContentY - pageOffset) / zoom;
      if (inTextBox) {
        paperOffsetXHu = 0;
        paperOffsetYHu = 0;
        try {
          const layout = { controls: this.wasm.getPageControlLayout(pageIdx).controls.filter(isBodyControl) };
          const shape = layout.controls.find((ctrl: any) =>
            ctrl.type === 'shape' &&
            ctrl.secIdx === sec &&
            ctrl.paraIdx === paraIdx &&
            ctrl.controlIdx === textBoxControlIdx
          );
          if (shape) {
            const props = this.wasm.getShapeProperties(sec, paraIdx, textBoxControlIdx);
            const marginLeftPx = ((props as any).tbMarginLeft ?? 0) / 75;
            const marginTopPx = ((props as any).tbMarginTop ?? 0) / 75;
            paperOffsetXHu = Math.max(0, Math.round((dragPageX - shape.x - marginLeftPx) * 75));
            paperOffsetYHu = Math.max(0, Math.round((dragPageY - shape.y - marginTopPx) * 75));
          }
        } catch {
          // 글상자 bbox 조회 실패 시 글상자 내부 좌상단 삽입으로 fallback.
          paperOffsetXHu = 0;
          paperOffsetYHu = 0;
        }
      } else {
        paperOffsetXHu = Math.round(dragPageX * 75);
        paperOffsetYHu = Math.round(dragPageY * 75);
      }
    }
  }

  // 열 폭 초과 시 비례 축소
  try {
    const pageDef = this.wasm.getPageDef(sec);
    const colWidth = pageDef.width - pageDef.marginLeft - pageDef.marginRight;
    if (wHwp > colWidth) {
      const ratio = colWidth / wHwp;
      wHwp = Math.round(colWidth);
      hHwp = Math.round(hHwp * ratio);
    }
  } catch { /* 페이지 정보 없으면 그대로 */ }

  // 개체 설명문 생성 (한컴 기본 패턴)
  const desc = `그림입니다.\r\n원본 그림의 이름: ${imgData.fileName}\r\n원본 그림의 크기: 가로 ${imgData.naturalWidth}pixel, 세로 ${imgData.naturalHeight}pixel`;

  // WASM 호출 — 스냅샷으로 기록 (Undo 지원, pasteImage 경로와 동일 패턴)
  try {
    let insertFailedMsg: string | null = null;
    this.executeOperation({ kind: 'snapshot', operationType: 'insertPicture', operation: (wasm: WasmBridge) => {
      const result = wasm.insertPicture(
        sec, paraIdx, charOffset, cellPathJson, imgData.data,
        wHwp, hHwp, imgData.naturalWidth, imgData.naturalHeight,
        imgData.ext, desc,
        paperOffsetXHu, paperOffsetYHu,
      );
      if (!result.ok) {
        insertFailedMsg = (result as any).error || '삽입 위치 또는 이미지 정보를 확인할 수 없습니다.';
        console.warn('[InputHandler] 그림 삽입 실패:', result);
      }
      return this.cursor.getPosition();
    }});
    if (insertFailedMsg) {
      showToast({
        message: `그림 삽입에 실패했습니다.\n${insertFailedMsg}`,
        durationMs: 6000,
      });
    }
  } catch (err) {
    console.warn('[InputHandler] 그림 삽입 실패:', err);
    const msg = err instanceof Error ? err.message : String(err);
    showToast({
      message: `그림 삽입에 실패했습니다.\n${msg}`,
      durationMs: 6000,
    });
  }

  // 모드 종료
  this.imagePlacementMode = false;
  this.imagePlacementData = null;
  this.imagePlacementDrag = null;
  this.container.style.cursor = '';
}

export function moveSelectedTable(this: any, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
  const ref = this.cursor.getSelectedTableRef();
  if (!ref || this.isFormMode?.()) return;

  const step = Math.round(this.gridStepMm * 7200 / 25.4); // mm → HWPUNIT
  let deltaH = 0;
  let deltaV = 0;
  switch (key) {
    case 'ArrowLeft':  deltaH = -step; break;
    case 'ArrowRight': deltaH = step;  break;
    case 'ArrowUp':    deltaV = -step; break;
    case 'ArrowDown':  deltaV = step;  break;
  }

  try {
    if (ref.cellPath?.length > 1) {
      moveNestedTable(this, {...ref, path:ref.cellPath}, deltaH, deltaV);
      return;
    }
    const result = this.wasm.moveTableOffset(ref.sec, ref.ppi, ref.ci, deltaH, deltaV);
    // Undo 기록
    this.executeOperation({ kind: 'record', command:
      new MoveTableCommand(ref.sec, ref.ppi, ref.ci, deltaH, deltaV, result.ppi, result.ci,
        undefined, MoveTableCommand.beforeFrom(result), MoveTableCommand.afterFrom(this.wasm, ref.sec, result)),
    });
    // 문단 경계를 넘어 이동한 경우 selectedTableRef 갱신
    if (result.ppi !== ref.ppi || result.ci !== ref.ci) {
      this.cursor.updateSelectedTableRef(ref.sec, result.ppi, result.ci);
    }
    this.eventBus.emit('document-changed');
    this.renderTableObjectSelection();
  } catch (err) {
    console.warn('[InputHandler] 표 이동 실패:', err);
  }
}

export function moveSelectedPicture(this: any, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
  const refs = this.cursor.getSelectedPictureRefs();
  const ref = this.cursor.getSelectedPictureRef();
  if (!ref) return;

  const step = Math.round(this.gridStepMm * 7200 / 25.4); // mm → HWPUNIT
  let deltaH = 0;
  let deltaV = 0;
  switch (key) {
    case 'ArrowLeft':  deltaH = -step; break;
    case 'ArrowRight': deltaH = step;  break;
    case 'ArrowUp':    deltaV = -step; break;
    case 'ArrowDown':  deltaV = step;  break;
  }

  // 다중 선택: 모든 선택된 개체를 동일 delta만큼 이동
  const targets = refs.length > 1 ? refs : [ref];
  try {
    for (const r of targets) {
      const props = getObjectProperties.call(this, r);
      if (props.treatAsChar) continue; // treat_as_char 개체는 이동 불가
      const newHorzOffset = props.horzOffset + deltaH;
      const newVertOffset = props.vertOffset + deltaV;
      setObjectProperties.call(this, r, {
        horzOffset: newHorzOffset,
        vertOffset: newVertOffset,
      });
      const CmdClass = r.type === 'shape' || r.type === 'line' || r.type === 'group' ? MoveShapeCommand : MovePictureCommand;
      this.executeOperation({ kind: 'record', command:
        new CmdClass(r.sec, r.ppi, r.ci, deltaH, deltaV, props.horzOffset, props.vertOffset, r.cellPath),
      });
    }
    // 연결선 자동 추적
    try { this.wasm.updateConnectorsInSection(targets[0].sec); } catch { /* ignore */ }
    this.eventBus.emit('document-changed');
    this.renderPictureObjectSelection();
  } catch (err) {
    console.warn('[InputHandler] 개체 이동 실패:', err);
  }
}

export function updateMoveDrag(this: any, e: MouseEvent): void {
  if (this.moveDragState) this.updateObjectMovePreview(this.moveDragState, this.tableObjectRenderer, e, 3);
}

export function finishMoveDrag(this: any): void {
  const state = this.moveDragState;
  this.isMoveDragging = false;
  this.moveDragState = null;
  this.tableObjectRenderer?.previewMove(0, 0);
  this.container.style.cursor = '';
  if (!state) return;

  // [hwpx-cowork] moveTableOffset은 문서 조판을 동반하므로 놓을 때만 호출한다.
  const { tableRef: ref, totalDeltaH, totalDeltaV } = state;
  if ((totalDeltaH || totalDeltaV) && !this.isFormMode?.()) {
    try {
      if (ref.path?.length > 1) {
        moveNestedTable(this, ref, totalDeltaH, totalDeltaV);
        return;
      }
      const result = this.wasm.moveTableOffset(ref.sec, ref.ppi, ref.ci, totalDeltaH, totalDeltaV);
      if (result.ppi !== ref.ppi || result.ci !== ref.ci) {
        this.cursor.updateSelectedTableRef(ref.sec, result.ppi, result.ci);
      }
      this.executeOperation({ kind: 'record', command:
        new MoveTableCommand(ref.sec, ref.ppi, ref.ci, totalDeltaH, totalDeltaV, result.ppi, result.ci,
          undefined, MoveTableCommand.beforeFrom(result), MoveTableCommand.afterFrom(this.wasm, ref.sec, result)),
      });
      this.eventBus.emit('document-changed');
    } catch (err) {
      console.warn('[InputHandler] 표 이동 드래그 실패:', err);
    }
  }

  if (state.pendingEnterCellHit && !state.hasMoved) {
    this.cursor.exitTableObjectSelection();
    this.tableObjectRenderer?.clear();
    this.eventBus.emit('table-object-selection-changed', false);
    this.cursor.clearSelection();
    this.cursor.moveTo(state.pendingEnterCellHit);
    this.cursor.resetPreferredX();
    this.cursor.setAnchor();
    this.active = true;
    this.updateCaret();
    this.textarea.focus();
  }
}

function moveNestedTable(self: any, ref: TableRef, dx: number, dy: number): void {
  const addr: [number, number, number] = [ref.sec, ref.ppi, ref.ci];
  const props = tableBridge(self.wasm, ref).getTableProperties(...addr);
  if (props.treatAsChar) return;
  self.executeOperation({kind:'snapshot', operationType:'moveNestedTable', operation(wasm: WasmBridge) {
    tableBridge(wasm, ref).setTableProperties(...addr, {horzOffset:(props.horzOffset ?? 0) + dx, vertOffset:(props.vertOffset ?? 0) + dy});
    return self.cursor.getPosition();
  }});
}

// [hwpx-cowork] 같은 경계를 마우스와 글쇠로 고친 결과가 저장·재열기 후에도 같아야 한다.
function modifiedBoundaryRequest(
  wasm: WasmBridge, ref: TableRef, axis: 'col' | 'row', cell: CellBbox,
  side: 'start' | 'end', range: CellSelectionRange, mode: 'grow' | 'cell' | 'line', delta: number,
): TableResizeRequest | null {
  if (!delta) return null;
  const model = tableBridge(wasm, ref);
  const addr: [number, number, number] = [ref.sec, ref.ppi, ref.ci];
  const dims = model.getTableDimensions(...addr);
  const horizontal = axis === 'col';
  const start = horizontal ? cell.col : cell.row;
  const boundary = start + (side === 'start' ? 0 : horizontal ? cell.colSpan : cell.rowSpan);
  const count = horizontal ? dims.colCount : dims.rowCount;
  if (!boundary || (boundary >= count && mode !== 'grow')) return null;
  if (mode === 'grow') {
    const cells: number[] = [];
    for (let i = 0; i < dims.cellCount; i++) {
      const info = model.getCellInfo(...addr, i);
      const start = horizontal ? info.col : info.row;
      const span = horizontal ? info.colSpan : info.rowSpan;
      if (start >= boundary || start + span < boundary) continue;
      cells.push(i);
      if (delta < 0) {
        const size = model.getCellProperties(...addr, i);
        const extent = horizontal ? size.width : Math.max(size.height, pagePxToHu(cell.h) / Math.max(1, cell.rowSpan));
        delta = Math.max(delta, Math.min(0, MIN_TABLE_CELL_SIZE_HWP - extent));
      }
    }
    return cells.length && delta
      ? cells.map(cellIdx => horizontal ? { cellIdx, widthDelta: delta } : { cellIdx, heightDelta: delta })
      : null;
  }
  if (horizontal) return { cellIdx: cell.cellIdx, side, widthDelta: delta, selection: mode === 'cell' ? range : null };
  return {
    boundary,
    startCol: mode === 'cell' ? range.startCol : 0,
    endCol: mode === 'cell' ? range.endCol : dims.colCount - 1,
    heightDelta: delta,
  };
}

export function resizeCellBoundaryByKey(self: any, key: ResizeArrowKey, mode: 'cell' | 'line' | 'grow'): void {
  const ctx = self.cursor.getCellTableContext();
  if (!ctx || self.isFormMode?.()) return;
  const ref = { ...ctx, path: ctx.cellPath };
  const addr: [number, number, number] = [ctx.sec, ctx.ppi, ctx.ci];
  const model = tableBridge(self.wasm, ref);
  if (model.getTableProperties(...addr).sizeProtect) return;
  const last = ctx.cellPath?.at(-1)?.cellIndex ?? self.cursor.getPosition().cellIndex;
  if (last == null) return;
  const caret = model.getCellInfo(...addr, last);
  const selected = self.cursor.getSelectedCellRange();
  let range = selected ?? { startRow: caret.row, endRow: caret.row, startCol: caret.col, endCol: caret.col };
  const focus = self.cursor.getCellSelectionFocus();
  if (focus && self.cursor.getExcludedCells().size) {
    range = { startRow: focus.row, endRow: focus.row, startCol: focus.col, endCol: focus.col };
  }
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const targetRow = horizontal ? range.startRow : range.endRow;
  const targetCol = horizontal ? range.endCol : range.startCol;
  const boxes: CellBbox[] = model.getTableCellBboxes(...addr);
  const cell = boxes.find(b => b.row <= targetRow && targetRow < b.row + b.rowSpan &&
    b.col <= targetCol && targetCol < b.col + b.colSpan);
  if (!cell) return;
  const delta = (key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1) * KEYBOARD_RESIZE_DELTA_HWP;
  const request = modifiedBoundaryRequest(self.wasm, ref, horizontal ? 'col' : 'row', cell, 'end', range, mode, delta);
  if (!request) return;
  const resize = !horizontal && (Array.isArray(request) || 'boundary' in request)
    ? fromRenderedRows(self.wasm, ref, boxes, request) : request;
  const fixed = fixedHeightBoundary(ref, boxes, resize);
  let result: TableCellResizeResult | undefined;
  self.executeOperation({
    kind: 'snapshot', operationType: 'resizeCellBoundary', captureBefore: fixed?.capture,
    operation(wasm: WasmBridge) {
      result = tableBridge(wasm, ref).resizeTableCells(...addr, resize);
      if (result.moved !== false && fixed && !fixed.fits(wasm)) result = { ok: true, moved: false };
      return result.moved === false ? null : self.cursor.getPosition();
    },
  });
  if (selected) {
    if (result?.columnChanges?.length) self.cursor.remapCellSelectionColumns(result.columnChanges);
    if (result?.rowChanges?.length) self.cursor.remapCellSelectionColumns(result.rowChanges, true);
    self.updateCellSelection();
  }
}

/** 세 모드 공통: 셀 bbox 조회 → 빌더 → snapshot 라우팅. */
function applyKeyboardResize(
  this: any,
  key: ResizeArrowKey,
  operationType: string,
  build: (bboxes: CellBbox[], range: CellSelectionRange, key: ResizeArrowKey) => LocalResizeUpdate[],
): void {
  const ctx = this.cursor.getCellTableContext();
  const range = this.cursor.getSelectedCellRange();
  if (!ctx || !range || this.isFormMode?.() || tableBridge(this.wasm, {...ctx, path:ctx.cellPath}).getTableProperties(ctx.sec, ctx.ppi, ctx.ci).sizeProtect) return;

  // [#7442] 중첩 표 컨텍스트는 경로 API로 bbox를 얻고 경로 API로 적용한다 —
  // 평면 질의는 최외곽 표를 가리켜 Ctrl+방향키가 바깥 표 칸을 재는 결함이 있었다.
  const nestedPath = ctx.cellPath && ctx.cellPath.length > 1 ? ctx.cellPath : undefined;
  const nestedPathJson = nestedPath ? JSON.stringify(nestedPath) : undefined;

  let bboxes: CellBbox[];
  try {
    bboxes = nestedPathJson
      ? this.wasm.getTableCellBboxesByPath(ctx.sec, ctx.ppi, nestedPathJson)
      : this.wasm.getTableCellBboxes(ctx.sec, ctx.ppi, ctx.ci);
  } catch { return; }

  const updates = build(bboxes, range, key);
  if (updates.length === 0) return;
  const request = fromRenderedRows(this.wasm, { ...ctx, path: ctx.cellPath }, bboxes, updates);

  try {
    this.executeOperation({
      kind: 'snapshot',
      operationType,
      operation: (wasm: any) => {
        if (nestedPathJson) {
          wasm.resizeTableCellsByPath(ctx.sec, ctx.ppi, nestedPathJson, request);
        } else {
          wasm.resizeTableCells(ctx.sec, ctx.ppi, ctx.ci, request);
        }
        return this.cursor.getPosition();
      },
    });
    this.updateCellSelection();
  } catch (err) {
    console.warn(`[InputHandler] ${operationType} 실패:`, err);
  }
}

/** Ctrl/Cmd+방향키 — 칸/줄 전체 크기 조절 (한컴 table(size).htm). */
export function resizeCellByKeyboard(this: any, key: ResizeArrowKey): void {
  applyKeyboardResize.call(this, key, 'resizeCellByKeyboard', buildColumnResizeUpdates);
}

/** 전체 표 비율 리사이즈 (phase 3, Ctrl+방향키) */
export function resizeTableProportional(this: any, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
  const ctx = this.cursor.getCellTableContext();
  if (!ctx || this.isFormMode?.() || tableBridge(this.wasm, {...ctx, path:ctx.cellPath}).getTableProperties(ctx.sec, ctx.ppi, ctx.ci).sizeProtect) return;

  const DELTA = KEYBOARD_RESIZE_DELTA_HWP;
  const isHoriz = (key === 'ArrowLeft' || key === 'ArrowRight');
  const delta = (key === 'ArrowRight' || key === 'ArrowDown') ? DELTA : -DELTA;

  // [#7442] 중첩 표 컨텍스트는 경로 API로 조회·적용한다 (applyKeyboardResize 와 동일).
  const nestedPathJson = ctx.cellPath && ctx.cellPath.length > 1
    ? JSON.stringify(ctx.cellPath)
    : undefined;

  try {
    const bboxes = nestedPathJson
      ? this.wasm.getTableCellBboxesByPath(ctx.sec, ctx.ppi, nestedPathJson)
      : this.wasm.getTableCellBboxes(ctx.sec, ctx.ppi, ctx.ci);
    const updates: Array<{ cellIdx: number; widthDelta?: number; heightDelta?: number }> = [];
    const processed = new Set<number>();

    for (const bbox of bboxes) {
      if (processed.has(bbox.cellIdx)) continue;
      processed.add(bbox.cellIdx);
      if (isHoriz) {
        // [hwpx-cowork] 2026-11-26 Axis: 병합 셀은 걸친 열 수만큼 늘려야 행별 총폭이 어긋나지 않는다.
        updates.push({ cellIdx: bbox.cellIdx, widthDelta: delta * Math.max(1, bbox.colSpan || 1) });
      } else {
        updates.push({ cellIdx: bbox.cellIdx, heightDelta: delta * Math.max(1, bbox.rowSpan || 1) });
      }
    }

    const request = fromRenderedRows(this.wasm, { ...ctx, path: ctx.cellPath }, bboxes, updates);
    this.executeOperation({
      kind: 'snapshot',
      operationType: 'resizeTableProportional',
      operation: (wasm: any) => {
        if (nestedPathJson) {
          wasm.resizeTableCellsByPath(ctx.sec, ctx.ppi, nestedPathJson, request);
        } else {
          wasm.resizeTableCells(ctx.sec, ctx.ppi, ctx.ci, request);
        }
        return this.cursor.getPosition();
      },
    });
    this.updateCellSelection();
  } catch (err) {
    console.warn('[InputHandler] resizeTableProportional 실패:', err);
  }
}
