/** input-handler mouse methods — extracted from InputHandler class */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { hyperlinkAtPointer, hoverHyperlink, rememberHyperlinkClick, followHyperlinkClick } from './input-handler-hyperlink';
import { cyclePageObjects } from './input-handler-picture';
import { t } from '../i18n/index.ts';
import type { ContextMenuItem } from '@/ui/context-menu';
import { chartTargetFromSelection, matchChartRef } from '@/core/chart-data-target';
import * as _connector from './input-handler-connector';
import { MoveLineEndpointCommand, SetZOrderCommand } from './command';
import { computeLineEndpointRecord } from './object-drag-record';
// [hwpx-cowork] upstream v0.9.2 #9229: 칸 안 직선 끝점 끌기(경로판·오프셋 공간).
import { lineEndpointTarget, lineOffsetOrigin, toLineOffsetSpace } from './line-endpoint-target';
import { emitHeaderFooterModeChanged } from './header-footer-mode';
import { cacheTableCellBboxes, ensureTableCellBboxCache, isSameNestedTablePath } from './table-bbox-cache';
import type { CellBbox, DocumentPosition } from '@/core/types';
import type { SelectionUnitKind } from './cursor';
import type { TableRef } from './table-bbox-cache';
import { atTableCorner, pageCells, resizeWholeTable, startTableHandle, tableHandleFrame, tablePageFrame } from './table-object-resize';
import { shouldStartPersistentTableResize } from './table-resize-updates';
// [hwpx-cowork] E1 e: 한/글 2022 경계 잡힘 띠(화면 px ±1)·오른쪽 바깥선 바깥의 표 옮기기 띠·위 바깥선 옮기기.
import { borderGrabTolerance, isTableMoveBand } from './table-resize-renderer';
import { isTableMoveBorderAt, selectTableObjectFromResize, startTableMoveFromBorder, topLevelTableRowCount } from './input-handler-table';

function protectedCellKey(hit: any): string | null {
  if (!hit || hit.isTextBox) return null;
  if (
    hit.parentParaIndex === undefined ||
    hit.controlIndex === undefined ||
    hit.cellIndex === undefined
  ) return null;
  if ((hit.cellPath?.length ?? 0) > 1) return null;
  return `${hit.sectionIndex}:${hit.parentParaIndex}:${hit.controlIndex}:${hit.cellIndex}`;
}

function isProtectedCellHit(self: any, hit: any): boolean {
  const key = protectedCellKey(hit);
  if (!key) return false;
  if (self.protectedCellHitCache?.key === key) {
    return self.protectedCellHitCache.protected === true;
  }

  let protectedCell = false;
  try {
    protectedCell = self.wasm.getCellProperties(
      hit.sectionIndex,
      hit.parentParaIndex,
      hit.controlIndex,
      hit.cellIndex,
    ).cellProtect === true;
  } catch { /* 보호 셀 판별 실패 시 일반 셀로 처리 */ }
  self.protectedCellHitCache = { key, protected: protectedCell };
  return protectedCell;
}

function showProtectedCellHover(self: any, e: MouseEvent): void {
  if (!self.protectedCellHoverEl) {
    const el = document.createElement('div');
    el.className = 'protected-cell-hover-guard';
    el.setAttribute('aria-hidden', 'true');
    el.textContent = '×';
    document.body.appendChild(el);
    self.protectedCellHoverEl = el;
  }
  self.protectedCellHoverEl.style.left = `${e.clientX + 12}px`;
  self.protectedCellHoverEl.style.top = `${e.clientY + 12}px`;
  self.protectedCellHoverEl.style.display = 'flex';
  self.container.style.cursor = 'not-allowed';
}

function hideProtectedCellHover(self: any): void {
  if (self.protectedCellHoverEl) {
    self.protectedCellHoverEl.style.display = 'none';
  }
  if (self.container.style.cursor === 'not-allowed') {
    self.container.style.cursor = '';
  }
}

function selectTableObject(this: any, tableRef: { sec: number; ppi: number; ci: number }): void {
  hideProtectedCellHover(this);
  this.cursor.clearSelection();
  this.cursor.exitCellSelectionMode();
  this.cellSelectionRenderer?.clear();
  this.exitPictureObjectSelectionIfNeeded();
  this.cursor.enterTableObjectSelectionDirect(tableRef.sec, tableRef.ppi, tableRef.ci);
  this.active = true;
  this.caret.hide();
  this.fieldMarker.hide();
  this.selectionRenderer.clear();
  this.tableResizeRenderer?.clear();
  this.renderTableObjectSelection();
  this.eventBus.emit('table-object-selection-changed', true);
  this.eventBus.emit('command-state-changed');
  this.textarea.focus();
}

function selectOleObjectFromHit(this: any, oleHit: any): void {
  hideProtectedCellHover(this);
  this.cursor.clearSelection();
  this.cursor.exitCellSelectionMode();
  this.cellSelectionRenderer?.clear();
  this.exitPictureObjectSelectionIfNeeded();
  this.cursor.enterPictureObjectSelectionDirect(
    oleHit.sec,
    oleHit.ppi,
    oleHit.ci,
    'ole',
    oleHit.cellIdx,
    oleHit.cellParaIdx,
    oleHit.headerFooter,
    oleHit.outerTableControlIdx,
    oleHit.cellPath,
    oleHit.noteRef,
  );
  this.active = true;
  this.caret.hide();
  this.fieldMarker.hide();
  this.selectionRenderer.clear();
  this.renderPictureObjectSelection();
  this.eventBus.emit('picture-object-selection-changed', true);
  this.eventBus.emit('command-state-changed');
  this.textarea.focus();
}

/**
 * 연결선은 표 셀·글상자 위에 그려질 수 있다. 본문 hit-test를 먼저 처리하면 그
 * 컨테이너가 선택을 소비하므로, 선 자체의 적중을 먼저 객체 선택으로 확정한다.
 */
function selectLineObjectFromHit(this: any, lineHit: any): void {
  this.cursor.clearSelection();
  this.exitPictureObjectSelectionIfNeeded();
  this.cursor.enterPictureObjectSelectionDirect(
    lineHit.sec,
    lineHit.ppi,
    lineHit.ci,
    'line',
    lineHit.cellIdx,
    lineHit.cellParaIdx,
    lineHit.headerFooter,
    lineHit.outerTableControlIdx,
    lineHit.cellPath,
    lineHit.noteRef,
    lineHit.missing,
    lineHit.pageIndex,
  );
  this.active = true;
  this.caret.hide();
  this.selectionRenderer.clear();
  this.renderPictureObjectSelection();
  this.eventBus.emit('picture-object-selection-changed', true);
  this.textarea.focus();
}

function selectProtectedCell(this: any, hit: any): void {
  hideProtectedCellHover(this);
  this.cursor.clearSelection();
  this.exitPictureObjectSelectionIfNeeded();
  if (this.cursor.isInTableObjectSelection()) {
    this.cursor.exitTableObjectSelection();
    this.tableObjectRenderer?.clear();
    this.eventBus.emit('table-object-selection-changed', false);
  }
  this.cursor.moveToHit(hit);
  this.cursor.resetPreferredX();
  if (!this.cursor.enterCellSelectionMode('protected')) return;
  this.active = true;
  this.caret.hide();
  this.fieldMarker.hide();
  this.selectionRenderer.clear();
  this.updateCellSelection();
  this.eventBus.emit('command-state-changed');
  this.textarea.focus();
}

function startCellSelectionDrag(this: any, e: MouseEvent, cellRC: { row: number; col: number }): void {
  hideProtectedCellHover(this);
  this.active = true;
  this.cursor.setCellSelectionAnchor?.(cellRC.row, cellRC.col);
  this.updateCellSelection();
  this.cellSelectionDragState = {
    startClientX: e.clientX,
    startClientY: e.clientY,
    lastClientX: e.clientX,
    lastClientY: e.clientY,
    startRow: cellRC.row,
    startCol: cellRC.col,
    lastRow: cellRC.row,
    lastCol: cellRC.col,
    isDragging: false,
  };
  document.addEventListener('mousemove', this.onMouseMoveBound);
  document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
  this.textarea.focus();
}

function startCellSelectionDragCandidate(this: any, e: MouseEvent, cellRC: { row: number; col: number }): void {
  this.cellSelectionDragCandidate = {
    startClientX: e.clientX,
    startClientY: e.clientY,
    startRow: cellRC.row,
    startCol: cellRC.col,
  };
}

export function resolveTableResizeHit(
  self: any,
  pageIdx: number,
  pageX: number,
  pageY: number,
  hit: ReturnType<import('@/core/wasm-bridge').WasmBridge['hitTest']>,
): { tableRef: TableRef; bboxes: CellBbox[]; pageBboxes: CellBbox[] } | null {
  // [hwpx-cowork] 이동 이벤트와 mousedown 사이에 한 프레임도 없을 수 있다. 누른 쪽의
  // hitTest에서 표 신원을 얻어 캐시를 채운다. 본문 클릭으로 문서 전체 표를 조회하지 않는다.
  const zoom = self.viewportManager.getZoom();
  let inner = hit;
  if (hit.parentParaIndex === undefined) {
    const cached: CellBbox[] = self.cachedCellBboxes ?? [];
    const pageBboxes = cached.filter(b => b.pageIndex === pageIdx);
    if (self.cachedTableRef && (atTableCorner(tablePageFrame(pageBboxes, pageIdx), pageX, pageY, zoom) ||
        self.tableResizeRenderer.hitTestBorder(pageX, pageY, pageBboxes, borderGrabTolerance(zoom)) ||
        isTableMoveBand(pageX, pageY, pageBboxes, zoom, () => topLevelTableRowCount(self, self.cachedTableRef)))) {
      return { tableRef: self.cachedTableRef, bboxes: cached, pageBboxes };
    }
    const inset = 4 / zoom;
    inner = self.wasm.hitTest(pageIdx, pageX - inset, pageY - inset);
  }
  if (inner.parentParaIndex === undefined || inner.controlIndex === undefined ||
      (inner.isTextBox && (inner.cellPath?.length ?? 0) < 2)) return null;
  const ref = { sec: inner.sectionIndex, ppi: inner.parentParaIndex, ci: inner.controlIndex, path: inner.cellPath };
  const bboxes = ensureTableCellBboxCache<CellBbox>(self, ref, pageIdx);
  return bboxes ? { tableRef: ref, bboxes, pageBboxes: bboxes.filter(b => b.pageIndex === pageIdx) } : null;
}

function updateCellSelectionDrag(this: any, e: MouseEvent): void {
  const state = this.cellSelectionDragState;
  if (!state) return;
  state.lastClientX = e.clientX;
  state.lastClientY = e.clientY;

  const dx = e.clientX - state.startClientX;
  const dy = e.clientY - state.startClientY;
  if (!state.isDragging && Math.hypot(dx, dy) < 3) return;
  state.isDragging = true;

  const cellRC = this.hitTestCellRowCol(e);
  if (!cellRC) return;
  if (cellRC.row === state.lastRow && cellRC.col === state.lastCol) return;

  state.lastRow = cellRC.row;
  state.lastCol = cellRC.col;
  this.cursor.setCellSelectionFocus?.(cellRC.row, cellRC.col);
  this.updateCellSelection();
}

function finishCellSelectionDrag(this: any, e: MouseEvent): void {
  const state = this.cellSelectionDragState;
  if (!state) return;
  this.cellSelectionDragState = null;
  document.removeEventListener('mousemove', this.onMouseMoveBound);

  if (!state.isDragging) {
    const hit = this.hitTestFromClientPoint?.(e.clientX, e.clientY);
    if (hit) {
      if (this.cursor.isProtectedCellSelectionMode?.() && isProtectedCellHit(this, hit)) {
        this.updateCellSelection();
        this.textarea.focus();
        return;
      }
      this.cursor.exitCellSelectionMode();
      this.cellSelectionRenderer?.clear();
      this.cursor.clearSelection();
      this.cursor.moveToHit(hit);
      this.cursor.resetPreferredX();
      this.cursor.setAnchor();
      this.active = true;
      this.selectionRenderer.clear();
      this.updateCaret();
      this.updateFieldMarkers?.();
      this.eventBus.emit('command-state-changed');
      this.textarea.focus();
      return;
    }
  }

  this.updateCellSelection();
  this.textarea.focus();
}

function promoteCellSelectionDragCandidate(this: any, e: MouseEvent): boolean {
  const candidate = this.cellSelectionDragCandidate;
  if (!candidate) return false;

  const dx = e.clientX - candidate.startClientX;
  const dy = e.clientY - candidate.startClientY;
  if (Math.hypot(dx, dy) < 3) return false;

  const cellRC = this.hitTestCellRowCol(e);
  if (!cellRC) return false;
  if (cellRC.row === candidate.startRow && cellRC.col === candidate.startCol) return false;

  this.stopTextSelectionDrag?.();
  this.cellSelectionDragCandidate = null;
  document.removeEventListener('mouseup', this.onMouseUpBound);
  this.cursor.clearSelection();
  if (!this.cursor.enterCellSelectionMode()) return false;

  this.caret.hide();
  this.fieldMarker.hide();
  this.selectionRenderer.clear();
  this.eventBus.emit('command-state-changed');

  startCellSelectionDrag.call(this, {
    clientX: candidate.startClientX,
    clientY: candidate.startClientY,
  } as MouseEvent, { row: candidate.startRow, col: candidate.startCol });
  updateCellSelectionDrag.call(this, e);
  return true;
}

/**
 * [hwpx-cowork] 2026-12-29 누른 횟수와 자리로 고를 단위 — 한/글 2022 실측: 글 위는 두 번 낱말·세 번 문단,
 * 본문 왼쪽 여백은 한 번 줄·두 번 문단·세 번 문서 전체. 손가락 누르기와 조합 글쇠는 종전대로 캐럿만 옮긴다.
 */
export function clickSelectionUnit(
  e: Pick<MouseEvent, 'button' | 'detail' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>, leftMargin: boolean,
): SelectionUnitKind | null {
  if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return null;
  if ((e as any).sourceCapabilities?.firesTouchEvents) return null;
  const clicks = Math.min(Math.max(1, e.detail || 1), 3);
  return leftMargin
    ? (['line', 'paragraph', 'document'] as const)[clicks - 1]
    : ([null, 'word', 'paragraph'] as const)[clicks - 1];
}

/** 단위로 고르기 시작(누른 채 끌면 그 단위로 넓힌다). 고를 것이 없으면 false — 부른 쪽이 보통 누르기로 잇는다. */
function startUnitSelection(this: any, e: MouseEvent, hit: DocumentPosition, kind: SelectionUnitKind): boolean {
  this.cursor.clearSelection();
  this.cursor.moveToHit(hit);
  this.cursor.resetPreferredX();
  const press = this.cursor.getPosition();
  const unit = this.cursor.selectionUnitAt(kind);
  if (!unit) return false;
  this.cursor.selectBetween(unit.start, unit.end);
  this.active = true;
  this.cellSelectionDragCandidate = null;
  this.startTextSelectionDrag(e);
  this.unitSelection = { kind, press, ...unit };
  // 긴 문단의 끝(캐럿)으로 화면이 튀지 않게 스크롤하지 않는다
  this.updateCaret(true);
  this.updateFieldMarkers?.();
  document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
  this.textarea.focus();
  return true;
}

/** 머리말/꼬리말·각주 안: 두 번 낱말, 세 번 문단. 골랐으면 true(끌기는 시작하지 않는다). */
function selectUnitInSubEditor(this: any, e: MouseEvent): boolean {
  const kind = clickSelectionUnit(e, false);
  if ((kind !== 'word' && kind !== 'paragraph') || !this.cursor.selectUnitInSubEditor(kind)) return false;
  this.active = true;
  this.updateCaret(true);
  this.textarea.focus();
  return true;
}

export function onClick(this: any, e: MouseEvent): void {
  rememberHyperlinkClick(this, e);
  if ((this.wasm?.pageCount ?? 0) <= 0) {
    return;
  }
  // [hwpx-cowork] 2026-12-29 가운데 단추는 브라우저의 자동 스크롤 몫이다. 종전에는 왼쪽 단추처럼 캐럿을 옮기고 preventDefault 해서
  // 가운데 누르기 스크롤이 시작되지 않았다. 앞으로/뒤로 단추(3·4)도 캐럿을 옮기지 않는다. 누르면 포커스가 문서로 빠지므로 곧 돌려놓는다.
  if (e.button !== 0 && e.button !== 2) {
    if (this.active && document.activeElement === this.textarea) {
      setTimeout(() => this.textarea?.focus({ preventScroll: true }), 0);
    }
    return;
  }

  // 연결선 드로잉 모드: 연결점 클릭으로 시작/끝
  if (this.connectorDrawingMode && e.button === 0) {
    const target = e.target as HTMLElement;
    if (target.closest('#menu-bar') || target.closest('#icon-toolbar') || target.closest('#style-bar')) return;
    e.preventDefault();

    const sc = this.container.querySelector('#scroll-content');
    if (!sc) return;
    const zoom = this.viewportManager.getZoom();
    const cr = sc.getBoundingClientRect();
    const cx = e.clientX - cr.left;
    const cy = e.clientY - cr.top;
    const pi = this.virtualScroll.getPageAtPoint(cx, cy);
    const po = this.virtualScroll.getPageOffset(pi);
    const pw = this.virtualScroll.getPageWidth(pi);
    const pl = this.virtualScroll.getPageLeftResolved(pi, sc.clientWidth);
    const pageX = (cx - pl) / zoom;
    const pageY = (cy - po) / zoom;

    const cp = _connector.findNearestConnectionPoint.call(this, pi, pageX, pageY, 15,
      this.connectorStartRef ? { sec: this.connectorStartRef.sec, ppi: this.connectorStartRef.ppi, ci: this.connectorStartRef.ci } : undefined);

    this.textarea.focus();
    if (!this.connectorStartRef) {
      // 시작점 클릭
      if (cp) {
        this.connectorStartRef = { sec: cp.sec, ppi: cp.ppi, ci: cp.ci, index: cp.index, x: cp.x, y: cp.y, pageIdx: pi };
      }
    } else {
      // 끝점 클릭 → 연결선 생성
      if (cp) {
        _connector.finishConnectorDrawing.call(this,
          { ...this.connectorStartRef, instanceId: 0 } as any,
          { ...cp, instanceId: 0 } as any,
          this.connectorType);
      }
      _connector.exitConnectorDrawingMode.call(this);
    }
    return;
  }

  // 다각형 그리기 모드: 클릭으로 꼭짓점 추가
  if (this.polygonDrawingMode && e.button === 0) {
    const target = e.target as HTMLElement;
    if (target.closest('#menu-bar') || target.closest('#icon-toolbar') || target.closest('#style-bar')) return;
    e.preventDefault();
    // 시작점 근접 체크 (2mm ≈ 7.6px at 96dpi)
    if (this.polygonPoints.length >= 3) {
      const first = this.polygonPoints[0];
      const dist = Math.hypot(e.clientX - first.x, e.clientY - first.y);
      if (dist < 8) {
        // 닫힌 다각형
        this.polygonPoints.push({ x: first.x, y: first.y });
        this.finishPolygonDrawing();
        return;
      }
    }
    this.polygonAddPoint(e.clientX, e.clientY);
    this.textarea?.focus(); // Backspace/Esc 키 이벤트 수신 유지
    return;
  }

  // 그림 배치 모드: 마우스다운 시 드래그 시작
  if (this.imagePlacementMode && this.imagePlacementData && e.button === 0) {
    const target = e.target as HTMLElement;
    if (target.closest('#menu-bar') || target.closest('#icon-toolbar') || target.closest('#style-bar')) return;
    e.preventDefault();
    this.imagePlacementDrag = {
      startClientX: e.clientX, startClientY: e.clientY,
      currentClientX: e.clientX, currentClientY: e.clientY,
      isDragging: false,
    };
    this.showImagePlacementOverlay(e.clientX, e.clientY, e.clientX, e.clientY);
    document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
    return;
  }

  // 글상자 배치 모드: 마우스다운 시 드래그 시작
  if (this.textboxPlacementMode && e.button === 0) {
    const target = e.target as HTMLElement;
    if (target.closest('#menu-bar') || target.closest('#icon-toolbar') || target.closest('#style-bar')) return;
    e.preventDefault();
    this.textboxPlacementDrag = {
      startClientX: e.clientX, startClientY: e.clientY,
      currentClientX: e.clientX, currentClientY: e.clientY,
      isDragging: false,
    };
    this.showTextboxPlacementOverlay(e.clientX, e.clientY, e.clientX, e.clientY);
    document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
    return;
  }

  // 메뉴바/툴바/스타일바 클릭은 무시
  const target = e.target as HTMLElement;
  if (target.closest('#menu-bar') || target.closest('#icon-toolbar') || target.closest('#style-bar')) return;

  // 스크롤바 영역 클릭은 무시 (네이티브 스크롤 동작을 방해하지 않음)
  const containerRect = this.container.getBoundingClientRect();
  const localX = e.clientX - containerRect.left;
  const localY = e.clientY - containerRect.top;
  if (localX >= this.container.clientWidth || localY >= this.container.clientHeight) {
    return;
  }

  if (e.button === 0 && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    const sc = this.container.querySelector('#scroll-content')!;
    const rect = sc.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const page = this.virtualScroll.getPageAtPoint(x, y);
    const zoom = this.viewportManager.getZoom();
    if (cyclePageObjects(this, 1, page, {
      x: (x - this.virtualScroll.getPageLeftResolved(page, sc.clientWidth)) / zoom,
      y: (y - this.virtualScroll.getPageOffset(page)) / zoom,
    })) { e.preventDefault(); return; }
  }

  // 표 객체 선택 중 클릭 처리
  if (this.cursor.isInTableObjectSelection()) {
    // 우클릭 → 표 객체 선택 유지 (컨텍스트 메뉴에서 처리)
    if (e.button === 2) return;

    let clickedInsideSelectedTable = false;

    // 좌클릭이 표 내부이면 → 이동 드래그 시작
    const ref = this.cursor.getSelectedTableRef();
    if (ref && e.button === 0) {
      const zoom = this.viewportManager.getZoom();
      const sc = this.container.querySelector('#scroll-content');
      if (sc) {
        const cr = sc.getBoundingClientRect();
        const cx = e.clientX - cr.left;
        const cy = e.clientY - cr.top;
        const pi = this.virtualScroll.getPageAtPoint(cx, cy);
        const po = this.virtualScroll.getPageOffset(pi);
        const pl = this.virtualScroll.getPageLeftResolved(pi, sc.clientWidth);
        const px = (cx - pl) / zoom;
        const py = (cy - po) / zoom;
        try {
          const handleDir = this.tableObjectRenderer?.getHandleAtPoint(cx, cy);
          const tableRef = {sec:ref.sec, ppi:ref.ppi, ci:ref.ci, path:ref.cellPath};
          const bbox = tablePageFrame(pageCells(this.wasm, tableRef, pi), pi);
          if (bbox && handleDir && handleDir !== 'rotate') {
            startTableHandle(this, tableRef, handleDir, bbox, e);
            return;
          }
          let enterCellHit: any = null;
          if (!handleDir) {
            const hit = this.wasm.hitTest(pi, px, py);
            if ((!hit.isTextBox || (hit.cellPath?.length ?? 0) > 1) &&
                hit.sectionIndex === ref.sec &&
                hit.parentParaIndex === ref.ppi &&
                hit.controlIndex === ref.ci &&
                (!ref.cellPath || ref.cellPath.length < 2 || isSameNestedTablePath(ref.cellPath, hit.cellPath)) &&
                !this.isTableBorderClick(pi, px, py, hit.sectionIndex, hit.parentParaIndex, hit.controlIndex)) {
              enterCellHit = hit;
            }
          }
          if (bbox && px >= bbox.x && px <= bbox.x + bbox.width &&
              py >= bbox.y && py <= bbox.y + bbox.height) {
            if (ref.cellPath?.length > 1 && !enterCellHit) return;
            clickedInsideSelectedTable = true;
            e.preventDefault();
            this.isMoveDragging = true;
            this.moveDragState = {
              tableRef,
              pageIndex: pi,
              startPageX: px, startPageY: py,
              totalDeltaH: 0, totalDeltaV: 0,
              pendingEnterCellHit: enterCellHit,
            };
            this.container.style.cursor = 'move';
            document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
            this.textarea.focus();
            return;
          }
        } catch { /* bbox 조회 실패 시 무시 */ }
      }
    }

    if (!clickedInsideSelectedTable) {
      // 표 밖 좌클릭 → 표 객체 선택 해제
      this.cursor.exitTableObjectSelection();
      this.eventBus.emit('table-object-selection-changed', false);
      this.container.style.cursor = '';
    }
  }

  // 그림/글상자 객체 선택 중 클릭 처리
  if (this.cursor.isInPictureObjectSelection()) {
    if (e.button === 2) return; // 우클릭 → 컨텍스트 메뉴에서 처리

    // 다중 선택 상태: 핸들 리사이즈 + BBOX 내부 이동 드래그
    if (this.cursor.isMultiPictureSelection()) {
      if (e.button === 0 && !e.shiftKey) {
        const sc = this.container.querySelector('#scroll-content');
        if (sc) {
          const zoom = this.viewportManager.getZoom();
          const cr = sc.getBoundingClientRect();
          const cx = e.clientX - cr.left;
          const cy = e.clientY - cr.top;
          const pi = this.virtualScroll.getPageAtPoint(cx, cy);
          const po = this.virtualScroll.getPageOffset(pi);
          const pw = this.virtualScroll.getPageWidth(pi);
          const pl = this.virtualScroll.getPageLeftResolved(pi, sc.clientWidth);
          const px = (cx - pl) / zoom;
          const py = (cy - po) / zoom;
          // 합산 BBOX 계산
          const refs = this.cursor.getSelectedPictureRefs();
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          let bboxPage = 0;
          for (const r of refs) {
            const bbox = this.findPictureBbox(r);
            if (bbox) { bboxPage = bbox.pageIndex; minX = Math.min(minX, bbox.x); minY = Math.min(minY, bbox.y); maxX = Math.max(maxX, bbox.x + bbox.w); maxY = Math.max(maxY, bbox.y + bbox.h); }
          }

          // (1) 핸들 감지 → 리사이즈 드래그 시작
          if (minX < Infinity && this.pictureObjectRenderer) {
            const dir = this.pictureObjectRenderer.getHandleAtPoint(cx, cy);
            if (dir && dir !== 'rotate') {
              e.preventDefault();
              const combinedW = maxX - minX;
              const combinedH = maxY - minY;
              // 각 개체의 원래 크기/위치/bbox 저장
              const multiResizeRefs: { sec: number; ppi: number; ci: number; type: string; origWidth: number; origHeight: number; origHorzOffset: number; origVertOffset: number; bboxX: number; bboxY: number }[] = [];
              let hasSizeProtected = false;
              for (const r of refs) {
                try {
                  const p = this.getObjectProperties(r);
                  if (p.sizeProtect) {
                    hasSizeProtected = true;
                    continue;
                  }
                  const bb = this.findPictureBbox(r);
                  if (!p.treatAsChar && bb) multiResizeRefs.push({ ...r, origWidth: p.width, origHeight: p.height, origHorzOffset: p.horzOffset, origVertOffset: p.vertOffset, bboxX: bb.x, bboxY: bb.y });
                } catch { /* skip */ }
              }
              if (hasSizeProtected) return;
              if (multiResizeRefs.length > 0) {
                this.isPictureResizeDragging = true;
                this.pictureResizeState = {
                  dir,
                  ref: multiResizeRefs[0] as any,
                  origWidth: Math.round(combinedW * 75), // page px → HWPUNIT
                  origHeight: Math.round(combinedH * 75),
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  pageIndex: bboxPage,
                  bbox: { x: minX, y: minY, w: combinedW, h: combinedH },
                  multiRefs: multiResizeRefs,
                };
                document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
                return;
              }
            }
          }

          // (2) BBOX 내부 클릭 → 이동 드래그
          if (minX < Infinity && pi === bboxPage &&
              px >= minX && px <= maxX && py >= minY && py <= maxY) {
            const multiMoveRefs: { sec: number; ppi: number; ci: number; type: string; origHorzOffset: number; origVertOffset: number }[] = [];
            for (const r of refs) {
              try {
                const p = this.getObjectProperties(r);
                if (!p.treatAsChar) multiMoveRefs.push({ ...r, origHorzOffset: p.horzOffset, origVertOffset: p.vertOffset });
              } catch { /* skip */ }
            }
            if (multiMoveRefs.length > 0) {
              e.preventDefault();
              this.isPictureMoveDragging = true;
              this.pictureMoveState = {
                ref: multiMoveRefs[0] as any,
                origHorzOffset: multiMoveRefs[0].origHorzOffset,
                origVertOffset: multiMoveRefs[0].origVertOffset,
                startPageX: px, startPageY: py,
                grabOffsetX: px - minX, grabOffsetY: py - minY,
                totalDeltaH: 0, totalDeltaV: 0,
                pageIndex: pi,
                multiRefs: multiMoveRefs,
              };
              this.container.style.cursor = 'move';
              document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
              this.textarea.focus();
              return;
            }
          }
        }
        // BBOX 밖 클릭 → 선택 해제
        this.exitPictureObjectSelectionIfNeeded();
      }
      // Shift+클릭은 아래 findPictureAtClick에서 토글 처리
    } else {

    // 핸들 드래그 리사이즈 / 회전 시작 감지 (수식은 이동/리사이즈/회전 미지원)
    const selRef = this.cursor.getSelectedPictureRef();
    if (e.button === 0 && this.pictureObjectRenderer && selRef?.type !== 'equation') {
      const sc = this.container.querySelector('#scroll-content');
      if (sc) {
        const cr = sc.getBoundingClientRect();
        const cx = e.clientX - cr.left;
        const cy = e.clientY - cr.top;
        const dir = this.pictureObjectRenderer.getHandleAtPoint(cx, cy);
        if (dir) {
          e.preventDefault();
          const ref = this.cursor.getSelectedPictureRef();
          if (ref) {
            const picBbox = this.findPictureBbox(ref);
            if (picBbox) {
              const props = this.getObjectProperties(ref);
              if (props.sizeProtect) return;
              // 직선/연결선: 끝점 핸들 드래그 (sw=시작, ne=끝)
              if (ref.type === 'line' && (dir === 'sw' || dir === 'ne')) {
                // [hwpx-cowork] upstream v0.9.2 #9229: 칸 안 직선은 경로판으로 옮긴다. 머리말·각주
                // 안 직선은 속성(오프셋)을 읽을 길이 없어 끌지 않는다 — 본문 API 로 보내면 본문의
                // 엉뚱한 컨트롤을 옮긴다.
                const target = lineEndpointTarget(ref);
                if (target.kind === 'unsupported') return;
                const zoom = this.viewportManager.getZoom();
                const po = this.virtualScroll.getPageOffset(picBbox.pageIndex);
                const pw = this.virtualScroll.getPageWidth(picBbox.pageIndex);
                const pl = this.virtualScroll.getPageLeftResolved(picBbox.pageIndex, sc.clientWidth);
                // [Task #2759] 드래그 시작 시 원래 끝점을 캡처해 종료 시 Undo 기록의 before 로
                // 쓴다. (x1,y1)=시작점, (x2,y2)=끝점 — 드래그 중 좌표 계산(PX2HWP=75)과 동일.
                const PX2HWP_LINE = 75;
                const pageOrig = {
                  sx: Math.round((picBbox.x1 ?? 0) * PX2HWP_LINE),
                  sy: Math.round((picBbox.y1 ?? 0) * PX2HWP_LINE),
                  ex: Math.round((picBbox.x2 ?? 0) * PX2HWP_LINE),
                  ey: Math.round((picBbox.y2 ?? 0) * PX2HWP_LINE),
                };
                // 칸 안 직선의 저장 좌표는 칸 기준 오프셋이다 — 쪽 좌표와의 차이를 기준점으로 둔다.
                const origin = target.kind === 'path' ? lineOffsetOrigin(pageOrig, props) : { x: 0, y: 0 };
                if (!origin) return;
                this.isLineEndpointDragging = true;
                this.lineEndpointState = {
                  ref: { sec: ref.sec, ppi: ref.ppi, ci: ref.ci, type: ref.type, cellPath: ref.cellPath },
                  target: target.kind === 'path'
                    ? { parentParaIdx: target.parentParaIdx, cellPath: target.cellPath }
                    : null,
                  origin,
                  endpoint: dir === 'sw' ? 'start' : 'end',
                  pageIndex: picBbox.pageIndex,
                  pageLeft: pl, pageOffset: po, zoom,
                  orig: toLineOffsetSpace(pageOrig, origin),
                };
                this.container.style.cursor = 'crosshair';
                document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
                return;
              }
              if (dir === 'rotate') {
                // 회전 드래그 시작
                const zoom = this.viewportManager.getZoom();
                const po = this.virtualScroll.getPageOffset(picBbox.pageIndex);
                const pw = this.virtualScroll.getPageWidth(picBbox.pageIndex);
                const pl = this.virtualScroll.getPageLeftResolved(picBbox.pageIndex, sc.clientWidth);
                // 도형 중심 (scroll-content 좌표)
                const objCx = pl + (picBbox.x + picBbox.w / 2) * zoom;
                const objCy = po + (picBbox.y + picBbox.h / 2) * zoom;
                // 현재 회전각
                const origAngle = props.rotationAngle ?? 0;
                // 마우스→중심 각도
                const startAngle = Math.atan2(cy - objCy, cx - objCx);
                this.isPictureRotateDragging = true;
                this.pictureRotateState = {
                  ref: { ...ref },
                  bbox: { pageIndex: picBbox.pageIndex, x: picBbox.x, y: picBbox.y, width: picBbox.w, height: picBbox.h },
                  startClientX: e.clientX, startClientY: e.clientY,
                  origAngle,
                  centerX: objCx,
                  centerY: objCy,
                  startAngle,
                  pageIndex: picBbox.pageIndex,
                };
                this.container.style.cursor = 'grabbing';
                document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
                return;
              }
              // 리사이즈 드래그 시작
              this.isPictureResizeDragging = true;
              this.pictureResizeState = {
                dir,
                ref: { ...ref },
                origWidth: props.width,
                origHeight: props.height,
                origHorzOffset: props.horzOffset,
                origVertOffset: props.vertOffset,
                rotationAngle: (props.rotationAngle ?? 0) as number,
                startClientX: e.clientX,
                startClientY: e.clientY,
                pageIndex: picBbox.pageIndex,
                bbox: { x: picBbox.x, y: picBbox.y, w: picBbox.w, h: picBbox.h },
              };
              document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
              return;
            }
          }
        }
      }
    }

    // 핸들 밖 클릭 → 본체 클릭이면 이동 드래그 시작, 아니면 선택 해제 (수식은 이동 미지원)
    if (e.button === 0) {
      const ref = this.cursor.getSelectedPictureRef();
      if (ref && ref.type !== 'equation') {
        const picBbox = this.findPictureBbox(ref);
        if (picBbox) {
          const sc = this.container.querySelector('#scroll-content');
          if (sc) {
            const zoom = this.viewportManager.getZoom();
            const cr = sc.getBoundingClientRect();
            const cx = e.clientX - cr.left;
            const cy = e.clientY - cr.top;
            const pi = this.virtualScroll.getPageAtPoint(cx, cy);
            const po = this.virtualScroll.getPageOffset(pi);
            const pw = this.virtualScroll.getPageWidth(pi);
            const pl = this.virtualScroll.getPageLeftResolved(pi, sc.clientWidth);
            const px = (cx - pl) / zoom;
            const py = (cy - po) / zoom;
            if (!e.shiftKey && pi === picBbox.pageIndex &&
                px >= picBbox.x && px <= picBbox.x + picBbox.w &&
                py >= picBbox.y && py <= picBbox.y + picBbox.h) {
              try {
                const props = this.getObjectProperties(ref);
                if (!props.treatAsChar) {
                  e.preventDefault();
                  this.isPictureMoveDragging = true;
                  this.pictureMoveState = {
                    ref: { ...ref },
                    origHorzOffset: props.horzOffset,
                    origVertOffset: props.vertOffset,
                    startPageX: px, startPageY: py,
                    grabOffsetX: px - picBbox.x, grabOffsetY: py - picBbox.y,
                    totalDeltaH: 0, totalDeltaV: 0,
                    pageIndex: pi,
                  };
                  this.container.style.cursor = 'move';
                  document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
                  this.textarea.focus();
                  return;
                }
              } catch { /* ignore */ }
            }
          }
        }
      }
    }
    // Shift+클릭: 다중 선택을 위해 선택 유지 (아래 findPictureAtClick에서 처리)
    if (!e.shiftKey) {
      this.exitPictureObjectSelectionIfNeeded();
    }
    } // else (단일 선택) 블록 끝
  }

  // 셀 선택 모드 중 클릭 처리
  if (this.cursor.isInCellSelectionMode()) {
    // 우클릭 → 셀 선택 영역 유지 (컨텍스트 메뉴에서 처리)
    if (e.button === 2) return;
    // Shift+경계 클릭은 아래 셀 범위 선택이 소유한다. 지속 가능한 일반
    // geometry만 drag listener와 marker lifecycle을 시작한다.
    if (shouldStartPersistentTableResize(e.button) && this.tableResizeRenderer) {
      const ctx = this.cursor.getCellTableContext();
      if (ctx) {
        try {
          const zoom = this.viewportManager.getZoom();
          const scrollContent = this.container.querySelector('#scroll-content');
          if (scrollContent) {
            const contentRect = scrollContent.getBoundingClientRect();
            const contentX = e.clientX - contentRect.left;
            const contentY = e.clientY - contentRect.top;
            const pageIdx = this.virtualScroll.getPageAtPoint(contentX, contentY);
            // [#4117] 현재 페이지를 hint 로 넘긴다 — 없으면 엔진이 페이지 0부터
            // 렌더 트리를 훑어 뒤쪽 페이지의 표일수록 느려진다.
            // [#7442] 중첩 표 ctx 는 경로 API 로 bbox 를 얻고, 캐시 신원에도
            // 경로를 실어야 finishResizeDrag 가 resizeTableCellsByPath 로 보낸다.
            const nested = (ctx.cellPath?.length ?? 0) > 1;
            const bboxes = nested
              ? this.wasm.getTableCellBboxesByPath(ctx.sec, ctx.ppi, JSON.stringify(ctx.cellPath))
              : this.wasm.getTableCellBboxes(ctx.sec, ctx.ppi, ctx.ci, pageIdx);
            const ref = nested
              ? { sec: ctx.sec, ppi: ctx.ppi, ci: ctx.ci, path: ctx.cellPath }
              : { sec: ctx.sec, ppi: ctx.ppi, ci: ctx.ci };
            cacheTableCellBboxes(this, ref, pageIdx, bboxes);
            const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
            const pageDisplayWidth = this.virtualScroll.getPageWidth(pageIdx);
            const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, scrollContent.clientWidth);
            const pageX = (contentX - pageLeft) / zoom;
            const pageY = (contentY - pageOffset) / zoom;
            const pageBboxes = bboxes.filter((b: any) => b.pageIndex === pageIdx);
            const frame = tablePageFrame(pageBboxes, pageIdx);
            if (frame && atTableCorner(frame, pageX, pageY, zoom) && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
              startTableHandle(this, ref, 'se', frame, e);
              return;
            }
            if (isTableMoveBand(pageX, pageY, pageBboxes, zoom, () => topLevelTableRowCount(this, ref))
              && startTableMoveFromBorder.call(this, ref, pageIdx, pageX, pageY)) {
              e.preventDefault();
              this.textarea.focus();
              return;
            }
            const edge = this.tableResizeRenderer.hitTestBorder(pageX, pageY, pageBboxes, borderGrabTolerance(zoom));
            if (edge) {
              e.preventDefault();
              this.startResizeDrag(edge, pageX, pageY, pageBboxes, e);
              this.textarea.focus();
              return;
            }
          }
        } catch { /* bboxes 조회 실패 시 무시 */ }
      }
    }
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      // 클릭된 셀의 row/col 가져오기
      const cellRC = this.hitTestCellRowCol(e);
      if (cellRC) {
        e.preventDefault();
        if (e.shiftKey) {
          this.cursor.shiftSelectCell(cellRC.row, cellRC.col);
        } else {
          this.cursor.ctrlToggleCell(cellRC.row, cellRC.col);
        }
        this.updateCellSelection();
        this.textarea.focus();
        return;
      }
    }
    if (e.button === 0) {
      const cellRC = this.hitTestCellRowCol(e);
      if (cellRC) {
        e.preventDefault();
        startCellSelectionDrag.call(this, e, cellRC);
        return;
      }
    }
    // 셀 밖 일반 좌클릭 → 셀 선택 모드 종료
    this.cursor.exitCellSelectionMode();
    this.cellSelectionRenderer?.clear();
  }

  // 우클릭 → 텍스트 선택 블록 유지 (컨텍스트 메뉴에서 처리)
  if (e.button === 2) {
    e.preventDefault();
    this.textarea.focus();
    return;
  }

  // 브라우저 기본 포커스 동작을 방지하여 textarea 포커스 유지
  e.preventDefault();

  const zoom = this.viewportManager.getZoom();
  const scrollContent = this.container.querySelector('#scroll-content')!;
  const contentRect = scrollContent.getBoundingClientRect();

  // 클릭 좌표 → scroll-content 내 좌표 (getBoundingClientRect가 스크롤 반영)
  const contentX = e.clientX - contentRect.left;
  const contentY = e.clientY - contentRect.top;

  // 페이지 찾기
  const pageIdx = this.virtualScroll.getPageAtPoint(contentX, contentY);
  const pageOffset = this.virtualScroll.getPageOffset(pageIdx);

  // CSS 중앙 정렬 보정 (left:50%; transform:translateX(-50%))
  const pageDisplayWidth = this.virtualScroll.getPageWidth(pageIdx);
  const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, scrollContent.clientWidth);

  // 페이지 내 좌표 (줌 역산)
  const pageX = (contentX - pageLeft) / zoom;
  const pageY = (contentY - pageOffset) / zoom;
  let pageHit: ReturnType<import('@/core/wasm-bridge').WasmBridge['hitTest']> | undefined;
  const hitAtClick = () => pageHit ??= this.wasm.hitTest(pageIdx, pageX, pageY);

  // 표 경계선 클릭 → 리사이즈 드래그 시작
  if (shouldStartPersistentTableResize(e.button) && this.tableResizeRenderer) {
    const resizeHit = resolveTableResizeHit(this, pageIdx, pageX, pageY, hitAtClick());
    const frame = resizeHit && tablePageFrame(resizeHit.pageBboxes, pageIdx);
    if (resizeHit && frame && atTableCorner(frame, pageX, pageY, zoom) && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      startTableHandle(this, resizeHit.tableRef, 'se', frame, e);
      return;
    }
    if (resizeHit && isTableMoveBand(pageX, pageY, resizeHit.pageBboxes, zoom,
      () => topLevelTableRowCount(this, resizeHit.tableRef))
      && startTableMoveFromBorder.call(this, resizeHit.tableRef, pageIdx, pageX, pageY)) {
      e.preventDefault();
      this.textarea.focus();
      return;
    }
    const edge = resizeHit
      ? this.tableResizeRenderer.hitTestBorder(pageX, pageY, resizeHit.pageBboxes, borderGrabTolerance(zoom))
      : null;
    if (edge) {
      e.preventDefault();
      this.startResizeDrag(edge, pageX, pageY, resizeHit!.pageBboxes, e);
      this.textarea.focus();
      return;
    }
  }

  // 머리말/꼬리말 편집 모드에서 본문 영역 클릭 → 편집 모드 탈출
  if (this.cursor.isInHeaderFooter()) {
    try {
      const hfHit = this.wasm.hitTestHeaderFooter(pageIdx, pageX, pageY);
      if (!hfHit.hit) {
        // 본문 영역 클릭 → 편집 모드 탈출 (스크롤 없이 — 이후 hitTest에서 커서 재배치)
        this.cursor.exitHeaderFooterMode();
        emitHeaderFooterModeChanged(this.eventBus, this.cursor);
        // 본문 hitTest로 계속 진행
      } else {
        const clickedIsHeader = hfHit.isHeader ?? (this.cursor.headerFooterMode === 'header');
        const isPreviewSurface = pageIdx === this.cursor.hfPreviewPage
          && clickedIsHeader === (this.cursor.headerFooterMode === 'header');
        const clickedSection = isPreviewSurface
          ? this.cursor.hfSectionIdx
          : (hfHit.sectionIndex ?? this.cursor.hfSectionIdx);
        const clickedApplyTo = isPreviewSurface
          ? this.cursor.hfApplyTo
          : (hfHit.applyTo ?? this.cursor.hfApplyTo);
        const sameTarget = this.cursor.headerFooterMode === (clickedIsHeader ? 'header' : 'footer')
          && this.cursor.hfSectionIdx === clickedSection
          && this.cursor.hfApplyTo === clickedApplyTo;
        if (!sameTarget) {
          this.cursor.switchHeaderFooterTarget(
            clickedIsHeader,
            clickedSection,
            clickedApplyTo,
            pageIdx,
          );
          emitHeaderFooterModeChanged(this.eventBus, this.cursor);
        }

        // [Task #825] 머리말/꼬리말 편집 모드 — 그림 hit-test 우선, miss 시 텍스트 hit.
        // 머리말 그림은 ImageNode 에 header_footer_ref 동반되어 picHit 정상 반환.
        const picHit = isPreviewSurface
          ? null
          : this.findPictureAtClick(pageIdx, pageX, pageY);
        if (picHit && (picHit.type === 'image' || picHit.type === 'shape' || picHit.type === 'line' || picHit.type === 'ole')) {
          // 머리말 안 그림 객체 선택 → context menu 에 "개체 속성" 표시 가능
          this.cursor.clearSelection();
          this.exitPictureObjectSelectionIfNeeded();
          this.cursor.enterPictureObjectSelectionDirect(
            picHit.sec, picHit.ppi, picHit.ci, picHit.type as any,
            picHit.cellIdx, picHit.cellParaIdx,
            (picHit as any).headerFooter,
            (picHit as any).outerTableControlIdx,
            (picHit as any).cellPath,
            undefined,
            (picHit as any).missing,
            (picHit as any).pageIndex,
          );
          this.active = true;
          this.caret.hide();
          this.selectionRenderer.clear();
          this.renderPictureObjectSelection();
          this.eventBus.emit('picture-object-selection-changed', true);
          this.textarea.focus();
          return;
        }
        // 머리말/꼬리말 영역 클릭 → 내부 텍스트 히트테스트로 커서 이동
        try {
          const inHfHit = this.wasm.hitTestInHeaderFooterTarget(
            pageIdx,
            clickedSection,
            clickedIsHeader,
            clickedApplyTo,
            pageX,
            pageY,
          );
          if (
            inHfHit.hit
            && inHfHit.sectionIndex === clickedSection
            && inHfHit.applyTo === clickedApplyTo
            && inHfHit.paraIndex !== undefined
            && inHfHit.charOffset !== undefined
          ) {
            if (e.shiftKey && sameTarget) this.cursor.setHfAnchor();
            else this.cursor.clearSelection();
            this.cursor.setHfCursorPosition(inHfHit.paraIndex, inHfHit.charOffset);
            if (selectUnitInSubEditor.call(this, e)) return; // [hwpx-cowork] 2026-12-29
            if (!e.shiftKey || !sameTarget) this.cursor.setHfAnchor();
            this.active = true;
            this.startTextSelectionDrag(e);
            this.updateCaret();
            document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
          }
        } catch { /* 무시 */ }
        this.textarea.focus();
        return;
      }
    } catch { /* 무시 */ }
  }

  // 각주 편집 모드에서 클릭 처리
  if (this.cursor.isInFootnote()) {
    try {
      const fnHit = this.wasm.pageHasFootnoteFootholds(pageIdx)
        ? this.wasm.hitTestFootnote(pageIdx, pageX, pageY)
        : { hit: false };
      if (!fnHit.hit) {
        // 본문 영역 클릭 → 각주 편집 모드 탈출
        this.cursor.exitFootnoteMode();
        this.eventBus.emit('footnoteModeChanged', false);
        // 본문 hitTest로 계속 진행
      } else {
        // 각주 영역 클릭 → 내부 텍스트 히트테스트로 커서 이동
        try {
          const inFnHit = this.wasm.hitTestInFootnote(pageIdx, pageX, pageY);
          if (inFnHit.hit && inFnHit.fnParaIndex !== undefined && inFnHit.charOffset !== undefined) {
            this.cursor.clearSelection();
            this.cursor.setFnCursorPosition(inFnHit.fnParaIndex, inFnHit.charOffset);
            if (selectUnitInSubEditor.call(this, e)) return; // [hwpx-cowork] 2026-12-29
            this.cursor.setFnAnchor();
            this.active = true;
            this.startTextSelectionDrag(e);
            this.updateCaret();
            document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
          }
        } catch { /* 무시 */ }
        this.textarea.focus();
        return;
      }
    } catch { /* 무시 */ }
  }

  // 본문 각주 마커 클릭 → 각주 편집 모드 진입
  if (!this.cursor.isInFootnote()) {
    try {
      const markerHit = this.wasm.hitTestBodyFootnoteMarker(pageIdx, pageX, pageY);
      if (
        markerHit.hit &&
        markerHit.sectionIndex !== undefined &&
        markerHit.paragraphIndex !== undefined &&
        markerHit.controlIndex !== undefined &&
        markerHit.footnoteIndex !== undefined
      ) {
        this.cursor.enterFootnoteMode(
          markerHit.sectionIndex,
          markerHit.paragraphIndex,
          markerHit.controlIndex,
          markerHit.footnoteIndex,
          pageIdx,
        );
        this.eventBus.emit('footnoteModeChanged', true);
        this.cursor.setFnCursorPosition(0, 0);
        this.active = true;
        this.updateCaret();
        this.textarea.focus();
        return;
      }
    } catch { /* 무시 */ }
  }

  // 각주 영역 클릭 → 각주 편집 모드 진입
  if (!this.cursor.isInFootnote()) {
    try {
      const fnHit = this.wasm.pageHasFootnoteFootholds(pageIdx)
        ? this.wasm.hitTestFootnote(pageIdx, pageX, pageY)
        : { hit: false };
      if (fnHit.hit) {
        // hitTestInFootnote로 정확한 footnoteIndex와 커서 위치를 얻기
        const inFnHit = this.wasm.hitTestInFootnote(pageIdx, pageX, pageY);
        if (inFnHit.hit && inFnHit.footnoteIndex !== undefined) {
          const pageInfo = this.wasm.getPageFootnoteInfo(pageIdx, inFnHit.footnoteIndex);
          if (pageInfo && pageInfo.sourceType === 'body') {
            this.cursor.enterFootnoteMode(
              pageInfo.sectionIdx, pageInfo.paraIdx, pageInfo.controlIdx,
              inFnHit.footnoteIndex, pageIdx,
            );
            this.eventBus.emit('footnoteModeChanged', true);
            if (inFnHit.fnParaIndex !== undefined && inFnHit.charOffset !== undefined) {
              this.cursor.clearSelection();
              this.cursor.setFnCursorPosition(inFnHit.fnParaIndex, inFnHit.charOffset);
              if (selectUnitInSubEditor.call(this, e)) return; // [hwpx-cowork] 2026-12-29
              this.cursor.setFnAnchor();
              this.active = true;
              this.startTextSelectionDrag(e);
              document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
            }
            this.updateCaret();
            this.textarea.focus();
            return;
          }
        }
      }
    } catch { /* 무시 */ }
  }

  // [hwpx-cowork] 2026-12-15 조판 부호 보기에서 보이는 부호 표지([선]·[차트]·[그림] 등)를 직접 클릭한 경우
  // 겹친 떠 있는 개체(선/OLE) 선택으로 가로채지 않고 캐럿 배치·드래그 경로로 보낸다.
  const clickedCodeLabel = Boolean(this.wasm.getShowControlCodes?.() && hitAtClick()?.isCodeLabel);
  if (!clickedCodeLabel) {
    const earlyObjectHit = this.findPictureAtClick(pageIdx, pageX, pageY);
    if (earlyObjectHit?.type === 'ole') {
      selectOleObjectFromHit.call(this, earlyObjectHit);
      return;
    }
    if (earlyObjectHit?.type === 'line') {
      selectLineObjectFromHit.call(this, earlyObjectHit);
      return;
    }
  }

  try {
    const hit = hitAtClick();

    // 머리말/꼬리말 마커 para_index(usize::MAX - hf_idx) 감지 → 무시
    if (hit.paragraphIndex >= 0xFFFFFF00) {
      this.textarea.focus();
      return;
    }

    // 표 경계선 클릭 감지 → 표 객체 선택 (셀 내부에서 외곽 클릭; 조판 부호 표지 직접 클릭은 제외)
    if (!hit.isCodeLabel && hit.parentParaIndex !== undefined && hit.controlIndex !== undefined && !hit.isTextBox) {
      // [#7442] hit 의 칸 경로가 중첩 표 안이면 안쪽 표의 외곽 경계를 먼저 본다.
      // 평면 bbox 는 최외곽 표만 돌려줘 안쪽 표 테두리 클릭을 개체 선택으로 못 올렸다.
      const nestedPath = Array.isArray(hit.cellPath) && hit.cellPath.length > 1
        ? hit.cellPath
        : undefined;
      const nestedBorder = nestedPath !== undefined &&
        this.isNestedTableBorderClick(
          pageIdx, pageX, pageY, hit.sectionIndex, hit.parentParaIndex, nestedPath,
        );
      if (nestedBorder ||
          this.isTableBorderClick(pageIdx, pageX, pageY, hit.sectionIndex, hit.parentParaIndex, hit.controlIndex)) {
        this.cursor.clearSelection();
        this.cursor.moveToHit(hit); // 셀 위치로 이동 (유효한 렌더링 위치)
        this.cursor.enterTableObjectSelectionDirect(
          hit.sectionIndex, hit.parentParaIndex, hit.controlIndex,
          nestedBorder ? nestedPath : undefined,
        );
        this.active = true;
        this.caret.hide();
        this.selectionRenderer.clear();
        this.renderTableObjectSelection();
        this.eventBus.emit('table-object-selection-changed', true);
        // [Task #394] 셀 진입 자동 ON 로직 비활성화 — input-handler.ts 의 코멘트 참고.
        // this.checkTransparentBordersTransition();
        this.textarea.focus();
        return;
      }
    }

    // 표 외곽 클릭 감지 → 표 객체 선택 (셀 바깥에서 외곽 근처 클릭; 조판 부호 표지 직접 클릭은 제외)
    if (!hit.isCodeLabel && (hit.parentParaIndex === undefined || hit.controlIndex === undefined)) {
      const tableHit = this.findTableByOuterClick(pageIdx, pageX, pageY, hit.sectionIndex, hit.paragraphIndex);
      if (tableHit) {
        this.cursor.clearSelection();
        this.cursor.enterTableObjectSelectionDirect(tableHit.sec, tableHit.ppi, tableHit.ci);
        this.active = true;
        this.caret.hide();
        this.selectionRenderer.clear();
        this.renderTableObjectSelection();
        this.eventBus.emit('table-object-selection-changed', true);
        // [Task #394] 셀 진입 자동 ON 로직 비활성화 — input-handler.ts 의 코멘트 참고.
        // this.checkTransparentBordersTransition();
        this.textarea.focus();
        return;
      }
    }

    // 보호 셀은 텍스트 커서를 넣지 않고 셀 선택 상태로 전환한다.
    if (isProtectedCellHit(this, hit)) {
      selectProtectedCell.call(this, hit);
      if (e.button === 0) {
        const cellRC = this.hitTestCellRowCol(e);
        if (cellRC) startCellSelectionDrag.call(this, e, cellRC);
      }
      return;
    }

    // [Task #919] 글상자 객체 선택 중 글상자 내부 클릭 → 텍스트 편집 진입.
    // 한컴 UX: 객체 선택 후 다시 클릭 시 텍스트 편집 모드로 전환.
    // 단, 외곽 경계선 (tolerance 5px) 클릭은 객체 선택 유지.
    if (this.cursor.isInPictureObjectSelection() && hit.isTextBox
        && hit.parentParaIndex !== undefined && hit.controlIndex !== undefined) {
      const ref = this.cursor.getSelectedPictureRef();
      if (ref && ref.type === 'shape'
          && ref.sec === hit.sectionIndex
          && ref.ppi === hit.parentParaIndex
          && ref.ci === hit.controlIndex
          && !this.isShapeBorderClickByRef(pageX, pageY, hit.sectionIndex, hit.parentParaIndex, hit.controlIndex)) {
        // 같은 글상자 내부 클릭 → 객체 선택 해제 + 텍스트 편집 진입
        this.cursor.exitPictureObjectSelection();
        this.pictureObjectRenderer?.clear();
        this.eventBus.emit('picture-object-selection-changed', false);
        this.cursor.clearSelection();
        this.cursor.moveToHit(hit);
        this.cursor.resetPreferredX();
        this.cursor.setAnchor();
        this.active = true;
        this.startTextSelectionDrag(e);
        this.updateCaret();
        document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
        this.textarea.focus();
        return;
      }
    }

    // [Task #919] 글상자 외곽 경계선 클릭 (tolerance 5px) → 글상자 객체 선택.
    // hit.isTextBox && hit.parentParaIndex/controlIndex 가 있는 경우 (글상자 안 hit)
    // 만 경계선 검사 — 한컴 UX 정합 (글상자 BBox 테두리만 객체 선택).
    if (!hit.isCodeLabel && hit.isTextBox && hit.parentParaIndex !== undefined && hit.controlIndex !== undefined) {
      if (this.isShapeBorderClickByRef(pageX, pageY, hit.sectionIndex, hit.parentParaIndex, hit.controlIndex)) {
        this.cursor.clearSelection();
        this.exitPictureObjectSelectionIfNeeded();
        this.cursor.enterPictureObjectSelectionDirect(
          hit.sectionIndex, hit.parentParaIndex, hit.controlIndex, 'shape',
          undefined, undefined, undefined, undefined, undefined, undefined, undefined, pageIdx,
        );
        this.active = true;
        this.caret.hide();
        this.selectionRenderer.clear();
        this.renderPictureObjectSelection();
        this.eventBus.emit('picture-object-selection-changed', true);
        this.textarea.focus();
        return;
      }
    }

    // [Task #919] 글상자 외곽 클릭 감지 — 글상자 바깥에서 외곽 근처 클릭
    // hit 가 본문 paragraph 이고 인접 paragraph 에 글상자 컨트롤이 있는 경우.
    if (!hit.isCodeLabel && !hit.isTextBox) {
      const shapeHit = this.findShapeByOuterClick(pageX, pageY, hit.sectionIndex, hit.paragraphIndex);
      if (shapeHit) {
        this.cursor.clearSelection();
        this.exitPictureObjectSelectionIfNeeded();
        this.cursor.enterPictureObjectSelectionDirect(
          shapeHit.sec, shapeHit.ppi, shapeHit.ci, 'shape',
          undefined, undefined, undefined, undefined, undefined, undefined, undefined, pageIdx,
        );
        this.active = true;
        this.caret.hide();
        this.selectionRenderer.clear();
        this.renderPictureObjectSelection();
        this.eventBus.emit('picture-object-selection-changed', true);
        this.textarea.focus();
        return;
      }
    }

    // [Task #1171] 글상자(Shape text_box) 내부 클릭이 아래 텍스트 편집 진입으로 단락되기
    // 전에 글상자 안 picture 를 선제 hit-test 한다. picture 우선(작업지시자 확정): 글상자
    // 안 picture 위 클릭은 항상 picture 객체선택 (표 셀 안 picture 와 동작 일관).
    // cellPath 동반(글상자/셀 중첩) image/equation 만 가로채고, picture 없는 글상자 영역
    // 클릭은 아래 텍스트 편집으로 fall-through.
    if (!hit.isCodeLabel && hit.isTextBox) {
      const tbPic = this.findPictureAtClick(pageIdx, pageX, pageY);
      if (tbPic && (tbPic.type === 'image' || tbPic.type === 'equation') && (tbPic as any).cellPath) {
        this.cursor.clearSelection();
        this.exitPictureObjectSelectionIfNeeded();
        this.cursor.enterPictureObjectSelectionDirect(
          tbPic.sec, tbPic.ppi, tbPic.ci, tbPic.type,
          tbPic.cellIdx, tbPic.cellParaIdx, (tbPic as any).headerFooter,
          (tbPic as any).outerTableControlIdx,
          (tbPic as any).cellPath,
          (tbPic as any).noteRef,
          (tbPic as any).missing,
          (tbPic as any).pageIndex,
        );
        this.active = true;
        this.caret.hide();
        this.selectionRenderer.clear();
        this.renderPictureObjectSelection();
        this.eventBus.emit('picture-object-selection-changed', true);
        this.textarea.focus();
        return;
      }
    }

    // 글상자 내부 텍스트/빈 영역 직접 히트 → 바로 캐럿 진입 (한컴 UX).
    // [Task #919] hit_test_native 가 글상자 안 빈 영역에서도 isTextBox=true 반환.
    if (hit.isTextBox) {
      this.exitPictureObjectSelectionIfNeeded();
      const unit = hit.isCodeLabel ? null : clickSelectionUnit(e, false); // [hwpx-cowork] 2026-12-29
      if (unit && startUnitSelection.call(this, e, hit, unit)) return;
      this.cursor.clearSelection();
      this.cursor.moveToHit(hit);
      this.cursor.resetPreferredX();
      this.cursor.setAnchor();
      this.active = true;
      this.startTextSelectionDrag(e);
      this.updateCaret();
      // [Task #394] 셀 진입 자동 ON 로직 비활성화 — input-handler.ts 의 코멘트 참고.
      // this.checkTransparentBordersTransition();
      document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
      this.textarea.focus();
      return;
    }

    // 그림/글상자 클릭 감지 (조판 부호 표지를 직접 클릭한 경우는 개체 선택으로 가로채지 않음)
    if (!hit.isCodeLabel) {
      const picHit = this.findPictureAtClick(pageIdx, pageX, pageY);
      if (picHit) {
        // Shift+클릭: 다중 선택 + 맨 앞으로 이동
        if (e.shiftKey && this.cursor.isInPictureObjectSelection()) {
          bringShapeToFront.call(this, picHit);
          const selType = picHit.type === 'shape' ? 'shape' as const : picHit.type as any;
          this.cursor.togglePictureObjectSelection({ ...picHit, type: selType });
          this.caret.hide();
          this.selectionRenderer.clear();
          this.renderPictureObjectSelection();
          this.eventBus.emit('picture-object-selection-changed', this.cursor.isInPictureObjectSelection());
          this.textarea.focus();
          return;
        }

        if (picHit.type === 'line') {
          selectLineObjectFromHit.call(this, picHit);
          return;
        }
        if (picHit.type === 'shape') {
          // 이미 편집 중인 같은 글상자 → hitTest 위치로 커서 이동
          if (this.cursor.isInTextBox()) {
            const pos = this.cursor.getPosition();
            if (pos.parentParaIndex === picHit.ppi && pos.controlIndex === picHit.ci) {
              this.cursor.clearSelection();
              this.cursor.moveToHit(hit);
              this.cursor.resetPreferredX();
              this.cursor.setAnchor();
              this.active = true;
              this.startTextSelectionDrag(e);
              this.updateCaret();
              document.addEventListener('mouseup', this.onMouseUpBound, { once: true });
              this.textarea.focus();
              return;
            }
          }
          // [Task #919] 한컴 UX: 글상자 (Shape with text_box) 의 외곽 경계선만
          // 객체 선택, 내부 클릭은 즉시 텍스트 편집 진입. picHit 의 shape 분기는
          // 이미 hit 가 본문 fall-through 후 도달 — hit.isTextBox=false 상태.
          // 외곽 경계선 검사 → 통과 시 객체 선택, 아니면 본 분기 무시하고 일반
          // 캐럿 배치로 fall-through.
          // (글상자 내부 영역은 위쪽 hit.isTextBox 분기 + isShapeBorderClick 으로
          // 이미 처리됨. 본 분기는 hit_test_native 가 textbox_hit 매칭 못한 케이스
          // 또는 글상자 안 표/이미지 hit 등으로 textbox 처리가 안 된 케이스.)
          if (this.isShapeBorderClickByRef(pageX, pageY, picHit.sec, picHit.ppi, picHit.ci)) {
            bringShapeToFront.call(this, picHit);
            this.cursor.clearSelection();
            this.exitPictureObjectSelectionIfNeeded();
            this.cursor.enterPictureObjectSelectionDirect(
              picHit.sec, picHit.ppi, picHit.ci, 'shape',
              undefined, undefined, (picHit as any).headerFooter,
              undefined, undefined, undefined, undefined, (picHit as any).pageIndex,
            );
            this.active = true;
            this.caret.hide();
            this.selectionRenderer.clear();
            this.renderPictureObjectSelection();
            this.eventBus.emit('picture-object-selection-changed', true);
            this.textarea.focus();
            return;
          }
          // 글상자 내부 클릭이나 hit_test_native 가 textbox 매칭 안 한 케이스
          // → 일반 캐럿 배치로 fall-through (글상자 가로채기 제거)
        }
        // 이미지/방정식/OLE → 객체 선택 (z-order 미지원)
        this.cursor.clearSelection();
        this.exitPictureObjectSelectionIfNeeded();
        this.cursor.enterPictureObjectSelectionDirect(
          picHit.sec, picHit.ppi, picHit.ci, picHit.type,
          picHit.cellIdx, picHit.cellParaIdx, (picHit as any).headerFooter,
          (picHit as any).outerTableControlIdx,
          (picHit as any).cellPath,
          (picHit as any).noteRef,
          (picHit as any).missing,
          (picHit as any).pageIndex,
        );
        this.active = true;
        this.caret.hide();
        this.selectionRenderer.clear();
        this.renderPictureObjectSelection();
        this.eventBus.emit('picture-object-selection-changed', true);
        this.textarea.focus();
        return;
      }
    }

    // 양식 개체 클릭 감지 (조판 부호 표지 직접 클릭은 제외)
    if (!hit.isCodeLabel) {
      const formHit = this.wasm.getFormObjectAt(pageIdx, pageX, pageY);
      if (formHit.found) {
        this.handleFormObjectClick(formHit, pageIdx, zoom);
        this.textarea.focus();
        return;
      }
    }

    // [hwpx-cowork] 2026-12-29 두 번 = 낱말, 세 번 = 문단, 왼쪽 여백 = 줄·문단·문서(한/글 2022)
    if (!hit.isCodeLabel) {
      const inBody = hit.parentParaIndex === undefined;
      const pageInfo = inBody ? this.wasm.getPageInfo(pageIdx) : null;
      const leftMargin = !!pageInfo && pageX < (pageInfo.bodyLeft ?? pageInfo.marginLeft) - 2
        && pageY >= pageInfo.marginTop && pageY <= pageInfo.height - pageInfo.marginBottom;
      const unit = clickSelectionUnit(e, leftMargin);
      // 머리말/꼬리말 자리의 두 번 누르기는 그 편집으로 들어간다(onDblClick)
      const onHeaderFooter = unit !== null && (() => {
        try { return !!this.wasm.hitTestHeaderFooter(pageIdx, pageX, pageY).hit; } catch { return false; }
      })();
      if (unit && !onHeaderFooter && startUnitSelection.call(this, e, hit, unit)) return;
    }

    if (e.shiftKey) {
      // Shift+클릭: 현재 위치에서 클릭 위치까지 선택 확장
      this.cursor.setAnchor(); // anchor가 없으면 현재 커서 위치를 anchor로
      this.cursor.moveToHit(hit);
      this.active = true;
      this.updateCaret();
      this.textarea.focus();
      return;
    }

    // 일반 클릭: 커서 배치 + 드래그 시작
    this.cursor.clearSelection();
    this.cursor.moveToHit(hit);
    this.cursor.resetPreferredX();
    this.prepareClickHerePointerEntry?.(pageX);
    this.cursor.setAnchor(); // 드래그 시작점(anchor) 설정
    this.active = true;
    if (
      e.button === 0 &&
      hit.parentParaIndex !== undefined &&
      hit.controlIndex !== undefined &&
      !hit.isTextBox
    ) {
      const cellRC = this.hitTestCellRowCol(e);
      if (cellRC) startCellSelectionDragCandidate.call(this, e, cellRC);
    } else {
      this.cellSelectionDragCandidate = null;
    }
    this.startTextSelectionDrag(e);

    const rect = this.cursor.getRect();
    if (rect) {
      this.caret.show(rect, zoom);
    }
    this.selectionRenderer.clear();
    this.emitCursorFormatState();
    // [Task #394] 셀 진입 자동 ON 로직 비활성화 — input-handler.ts 의 코멘트 참고.
    // this.checkTransparentBordersTransition();

    // 필드(누름틀) 마커 표시 + 상태 표시줄 갱신
    this.updateFieldMarkers();

    // 드래그 종료를 위한 mouseup 리스너 (document에 등록)
    document.addEventListener('mouseup', this.onMouseUpBound, { once: true });

    // textarea에 포커스하여 키보드 입력 수신
    this.textarea.focus();
  } catch (err) {
    console.warn('[InputHandler] hitTest 실패:', err);
  }
}

export function onDblClick(this: any, e: MouseEvent): void {
  if (!this.active) return;
  if (this.imagePlacementMode || this.textboxPlacementMode) return;

  // 다각형 그리기 모드: 더블클릭으로 완료
  if (this.polygonDrawingMode) {
    e.preventDefault();
    this.finishPolygonDrawing();
    return;
  }

  const target = e.target as HTMLElement;
  if (target.closest('#menu-bar') || target.closest('#icon-toolbar') || target.closest('#style-bar')) return;

  // 머리말/꼬리말 영역 더블클릭 → 편집 모드 진입
  if (!this.cursor.isInHeaderFooter()) {
    try {
      const zoom = this.viewportManager.getZoom();
      const sc = this.container.querySelector('#scroll-content');
      if (sc) {
        const cr = sc.getBoundingClientRect();
        const contentX = e.clientX - cr.left;
        const contentY = e.clientY - cr.top;
        const pageIdx = this.virtualScroll.getPageAtPoint(contentX, contentY);
        if (pageIdx >= 0) {
          const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
          const pageDisplayWidth = this.virtualScroll.getPageWidth(pageIdx);
          const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, (sc as HTMLElement).clientWidth);
          const pageX = (contentX - pageLeft) / zoom;
          const pageY = (contentY - pageOffset) / zoom;
          const hfHit = this.wasm.hitTestHeaderFooter(pageIdx, pageX, pageY);
          if (hfHit.hit) {
            e.preventDefault();
            const sectionIdx = hfHit.sectionIndex ?? 0;
            const applyTo = hfHit.applyTo ?? 0;
            const isHeader = hfHit.isHeader ?? true;
            // 머리말/꼬리말이 없으면 생성
            const existing = JSON.parse(this.wasm.getHeaderFooter(sectionIdx, isHeader, applyTo));
            if (!existing.exists) {
              this.wasm.createHeaderFooter(sectionIdx, isHeader, applyTo);
            }
            this.cursor.enterHeaderFooterMode(isHeader, sectionIdx, applyTo, pageIdx);
            // [hwpx-cowork] 2026-12-29 누른 글자 자리에서 시작한다 — 전에는 늘 머리말 맨 앞이었다
            const at = this.wasm.hitTestInHeaderFooterTarget(pageIdx, sectionIdx, isHeader, applyTo, pageX, pageY);
            if (at.hit && at.paraIndex !== undefined && at.charOffset !== undefined) {
              this.cursor.setHfCursorPosition(at.paraIndex, at.charOffset);
            }
            emitHeaderFooterModeChanged(this.eventBus, this.cursor);
            this.updateCaret();
            this.textarea.focus();
            return;
          }
        }
      }
    } catch { /* hitTest 실패 시 무시 */ }
  }

  // 객체 선택 중 더블클릭
  if (this.cursor.isInPictureObjectSelection()) {
    const ref = this.cursor.getSelectedPictureRef();
    // [Task #2230] 그림 미지정 placeholder → 그림 지정 (파일 선택)
    if (ref && ref.type === 'image' && ref.missing) {
      e.preventDefault();
      this.promptAssignPictureImage(ref);
      return;
    }
    // 수식 객체 → 수식 편집 대화상자
    if (ref && ref.type === 'equation') {
      e.preventDefault();
      this.eventBus.emit('equation-edit-request', { sec: ref.sec, ppi: ref.ppi, ci: ref.ci });
      return;
    }
    // [#4694] 차트(ole) 객체 → 차트 데이터 편집 대화상자 (한컴 더블클릭 UX 동형).
    // 대조 실패(차트 아님·미지원 컨테이너)면 기존처럼 아무 동작 없음.
    if (ref && ref.type === 'ole') {
      let editable = false;
      try {
        const target = chartTargetFromSelection(ref);
        editable = target !== null && matchChartRef(this.wasm.listCharts(), target) !== null;
      } catch { editable = false; }
      if (editable) {
        e.preventDefault();
        this.eventBus.emit('chart-data-edit-request');
        return;
      }
      // 한/글 5.x 수식은 OLE로 저장된다. 차트가 아닌 OLE는 명령 쪽에서 Contents를
      // 검증해 native equation으로 전환한 뒤 수식 편집기를 연다(#7105).
      e.preventDefault();
      this.eventBus.emit('equation-edit-request', { sec: ref.sec, ppi: ref.ppi, ci: ref.ci });
      return;
    }
    // 글상자 객체 → 텍스트 편집 진입
    if (ref && ref.type === 'shape') {
      e.preventDefault();
      const pagePoint = this.pagePointFromClientPoint(e.clientX, e.clientY);
      const hit = this.hitTestFromEvent(e);
      let canEnter = false;
      if (pagePoint && hit?.isTextBox && hit.sectionIndex === ref.sec
          && hit.parentParaIndex === ref.ppi && hit.controlIndex === ref.ci) {
        try {
          const path = hit.cellPath ?? [{ controlIndex: ref.ci, cellIndex: 0, cellParaIndex: hit.cellParaIndex ?? 0 }];
          const target = this.wasm.getCursorRectByPathNear(
            ref.sec, ref.ppi, JSON.stringify(path), hit.charOffset, pagePoint.pageIdx,
          );
          // #686 protects repeated master-page objects whose editable target is
          // on another page. Paragraph 0 alone does not establish that origin.
          canEnter = target.pageIndex === pagePoint.pageIdx;
        } catch {
          // Unresolvable/repeated drawing is not a body TextBox editing target.
        }
      }
      this.cursor.exitPictureObjectSelection();
      this.pictureObjectRenderer?.clear();
      this.eventBus.emit('picture-object-selection-changed', false);
      if (canEnter && hit) {
        this.cursor.clearSelection();
        this.cursor.moveToHit(hit);
        this.cursor.resetPreferredX();
        this.updateCaret();
      }
      this.textarea.focus();
      return;
    }
  }
}

export function onContextMenu(this: any, e: MouseEvent): void {
  e.preventDefault();
  if (!this.active || !this.contextMenu) return;

  // 그림 객체 선택 중 우클릭 → 그림 객체 메뉴 표시 (선택 유지)
  if (this.cursor.isInPictureObjectSelection()) {
    this.contextMenu.show(e.clientX, e.clientY, this.getPictureObjectContextMenuItems());
    return;
  }

  // 표 객체 선택 중 우클릭 → 표 객체 메뉴 표시 (선택 유지)
  if (this.cursor.isInTableObjectSelection()) {
    this.contextMenu.show(e.clientX, e.clientY, this.getTableObjectContextMenuItems());
    return;
  }

  // 머리말/꼬리말 편집 모드 우클릭 → 전용 메뉴 (글자/문단 모양 포함)
  if (this.cursor.isInHeaderFooter()) {
    this.contextMenu.show(e.clientX, e.clientY, this.getDefaultContextMenuItems());
    return;
  }

  // 클릭 좌표 → hitTest로 표 셀 내부/외부 판별
  const zoom = this.viewportManager.getZoom();
  const scrollContent = this.container.querySelector('#scroll-content')!;
  const contentRect = scrollContent.getBoundingClientRect();
  const contentX = e.clientX - contentRect.left;
  const contentY = e.clientY - contentRect.top;
  const pageIdx = this.virtualScroll.getPageAtPoint(contentX, contentY);
  const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
  const pageDisplayWidth = this.virtualScroll.getPageWidth(pageIdx);
  const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, scrollContent.clientWidth);
  const pageX = (contentX - pageLeft) / zoom;
  const pageY = (contentY - pageOffset) / zoom;

  let inTable = false;
  let bodyHit: any = null;
  try {
    const hit = this.wasm.hitTest(pageIdx, pageX, pageY);
    inTable = hit.parentParaIndex !== undefined && !hit.isTextBox;
    bodyHit = hit;
  } catch { /* hitTest 실패 시 표 밖으로 처리 */ }

  let items: ContextMenuItem[] = inTable
    ? this.getTableContextMenuItems()
    : this.getDefaultContextMenuItems();

  // [hwpx-cowork] 차례 필드 안을 누르면 '차례 새로 고침'(한/글 우클릭 메뉴) — 캐럿을 그 차례로 옮긴다(명령은 캐럿이 든 차례에 한다)
  try {
    const sec = bodyHit?.sectionIndex;
    const para = bodyHit?.parentParaIndex ?? bodyHit?.paragraphIndex;
    const toc = sec != null && para != null ? this.wasm.getTableOfContentsAt?.(sec, para) : null;
    if (toc) {
      const cur = this.cursor.getPosition();
      const curPara = cur.parentParaIndex ?? cur.paragraphIndex;
      if (cur.sectionIndex !== toc.sec || curPara < toc.start || curPara > toc.end) {
        this.cursor.clearSelection();
        this.cursor.moveTo(bodyHit.parentParaIndex !== undefined
          ? { sectionIndex: sec, paragraphIndex: para, charOffset: 0 }
          : { sectionIndex: sec, paragraphIndex: para, charOffset: bodyHit.charOffset ?? 0 });
        this.cursor.resetPreferredX();
        this.updateCaret();
        this.selectionRenderer.clear();
      }
      items = [...items, { type: 'separator' },
        { type: 'command', commandId: 'tool:toc-update', label: t('command.tool.tocUpdate.label') },
        { type: 'command', commandId: 'tool:toc-update-all', label: t('command.tool.tocUpdateAll.label') },
        { type: 'command', commandId: 'tool:toc-edit', label: `${t('command.tool.tocEdit.label')}...` }];
    }
  } catch { /* 차례 없는 엔진·문맥은 그대로 */ }

  const hyperlinkHit = hyperlinkAtPointer(this, e);
  if (hyperlinkHit) {
    this.cursor.clearSelection();
    this.cursor.moveTo(hyperlinkHit.position);
    this.cursor.resetPreferredX();
    this.updateCaret();
    this.selectionRenderer.clear();
    items = [...items, { type: 'separator' },
      { type: 'command', commandId: 'hyperlink:edit', label: '하이퍼링크 고치기...' },
      { type: 'command', commandId: 'hyperlink:remove', label: '하이퍼링크 지우기' }];
    this.contextMenu.show(e.clientX, e.clientY, items);
    return;
  }

  // 누름틀 필드 내부이면 필드 메뉴 항목 추가
  try {
    const fi = this.wasm.getFieldInfoAt(this.cursor.getPosition());
    if (fi.inField) {
      items = [
        ...items,
        { type: 'separator' },
        { type: 'command', commandId: 'field:edit', label: '누름틀 고치기(E)...' },
        { type: 'command', commandId: 'field:remove', label: '누름틀 지우기(J)' },
      ];
    }
  } catch { /* 무시 */ }

  this.contextMenu.show(e.clientX, e.clientY, items);
}

export function onMouseMove(this: any, e: MouseEvent): void {
  if (this.tableHandleDrag) {
    this.tableObjectRenderer?.renderDragPreview(tableHandleFrame(this, this.tableHandleDrag, e), this.viewportManager.getZoom());
    return;
  }
  // 창 밖에서 놓아 mouseup을 받지 못했다면 다음 이동을 새 편집으로 확정하지 않는다.
  if (e.buttons === 0 && this.cancelObjectDragPreview()) return;
  // 연결선 드로잉 모드: 연결점 오버레이 + 프리뷰
  if (this.connectorDrawingMode) {
    const sc = this.container.querySelector('#scroll-content');
    if (sc) {
      const zoom = this.viewportManager.getZoom();
      const cr = sc.getBoundingClientRect();
      const cx = e.clientX - cr.left;
      const cy = e.clientY - cr.top;
      const pi = this.virtualScroll.getPageAtPoint(cx, cy);
      const po = this.virtualScroll.getPageOffset(pi);
      const pw = this.virtualScroll.getPageWidth(pi);
      const pl = this.virtualScroll.getPageLeftResolved(pi, sc.clientWidth);
      const pageX = (cx - pl) / zoom;
      const pageY = (cy - po) / zoom;
      _connector.showConnectionPointOverlay.call(this, pi, pageX, pageY);
      if (this.connectorStartRef) {
        _connector.updateConnectorPreview.call(this,
          this.connectorStartRef.x, this.connectorStartRef.y,
          pageX, pageY, this.connectorStartRef.pageIdx ?? pi);
      }
    }
    return;
  }

  // 다각형 그리기 모드: 마우스 이동 시 프리뷰
  if (this.polygonDrawingMode && this.polygonPoints.length > 0) {
    this.updatePolygonOverlay(e.clientX, e.clientY);
    return;
  }

  // 그림 배치 모드 드래그 중
  if (this.imagePlacementMode && this.imagePlacementDrag) {
    this.imagePlacementDrag.currentClientX = e.clientX;
    this.imagePlacementDrag.currentClientY = e.clientY;
    const dx = e.clientX - this.imagePlacementDrag.startClientX;
    const dy = e.clientY - this.imagePlacementDrag.startClientY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      this.imagePlacementDrag.isDragging = true;
    }
    this.showImagePlacementOverlay(
      this.imagePlacementDrag.startClientX, this.imagePlacementDrag.startClientY,
      e.clientX, e.clientY,
    );
    return;
  }

  // 글상자 배치 모드 드래그 중
  if (this.textboxPlacementMode && this.textboxPlacementDrag) {
    this.textboxPlacementDrag.currentClientX = e.clientX;
    this.textboxPlacementDrag.currentClientY = e.clientY;
    const dx = e.clientX - this.textboxPlacementDrag.startClientX;
    const dy = e.clientY - this.textboxPlacementDrag.startClientY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      this.textboxPlacementDrag.isDragging = true;
    }
    this.showTextboxPlacementOverlay(
      this.textboxPlacementDrag.startClientX, this.textboxPlacementDrag.startClientY,
      e.clientX, e.clientY, e.shiftKey,
    );
    return;
  }

  // 직선 끝점 드래그 중
  if (this.isLineEndpointDragging && this.lineEndpointState) {
    if (this.dragRafId) return;
    this.dragRafId = requestAnimationFrame(() => {
      this.dragRafId = 0;
      if (!this.isLineEndpointDragging || !this.lineEndpointState) return;
      const st = this.lineEndpointState;
      const sc = this.container.querySelector('#scroll-content');
      if (!sc) return;
      const cr = sc.getBoundingClientRect();
      const cx = e.clientX - cr.left;
      const cy = e.clientY - cr.top;
      const px = (cx - st.pageLeft) / st.zoom;
      const py = (cy - st.pageOffset) / st.zoom;
      // page px → HWPUNIT
      const PX2HWP = 75;
      let newX = Math.round(px * PX2HWP);
      let newY = Math.round(py * PX2HWP);

      // Shift: 수평/수직/45도 스냅
      if (e.shiftKey) {
        const bbox = this.findPictureBbox(st.ref);
        if (bbox) {
          const gx1 = Math.round(bbox.x1 * PX2HWP);
          const gy1 = Math.round(bbox.y1 * PX2HWP);
          const gx2 = Math.round(bbox.x2 * PX2HWP);
          const gy2 = Math.round(bbox.y2 * PX2HWP);
          const [fx, fy] = st.endpoint === 'start' ? [gx2, gy2] : [gx1, gy1];
          const ddx = newX - fx, ddy = newY - fy;
          const angle = Math.atan2(ddy, ddx);
          const snapAngle = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
          const dist = Math.sqrt(ddx * ddx + ddy * ddy);
          newX = fx + Math.round(dist * Math.cos(snapAngle));
          newY = fy + Math.round(dist * Math.sin(snapAngle));
        }
      }
      // 고정점: 현재 속성에서 가져옴
      try {
        const bbox = this.findPictureBbox(st.ref);
        if (!bbox) return;
        // 현재 시작/끝 글로벌 좌표
        const gx1 = Math.round(bbox.x1 * PX2HWP);
        const gy1 = Math.round(bbox.y1 * PX2HWP);
        const gx2 = Math.round(bbox.x2 * PX2HWP);
        const gy2 = Math.round(bbox.y2 * PX2HWP);
        const [sx, sy, ex, ey] = st.endpoint === 'start'
          ? [newX, newY, gx2, gy2]
          : [gx1, gy1, newX, newY];
        // [hwpx-cowork] upstream v0.9.2 #9229: 칸 안 직선은 경로판에 오프셋 공간 좌표로 보낸다.
        const p = toLineOffsetSpace({ sx, sy, ex, ey }, st.origin);
        if (st.target) {
          this.wasm.moveLineEndpointByPath(st.ref.sec, st.target.parentParaIdx, st.target.cellPath,
            st.ref.ci, p.sx, p.sy, p.ex, p.ey);
        } else {
          this.wasm.moveLineEndpoint(st.ref.sec, st.ref.ppi, st.ref.ci, p.sx, p.sy, p.ex, p.ey);
        }
        this.eventBus.emit('document-changed');
        this.renderPictureObjectSelection();
      } catch { /* ignore */ }
    });
    return;
  }

  // [hwpx-cowork] 이동 중에는 예비선만 바꾸고 놓을 때 최종 좌표로 문서를 갱신한다.
  if (this.isMoveDragging) { this.updateMoveDrag(e); return; }
  if (this.isPictureMoveDragging) { this.updatePictureMoveDrag(e); return; }
  if (this.isPictureRotateDragging) { this.updatePictureRotateDrag(e); return; }
  if (this.isPictureResizeDragging && this.pictureResizeState) {
    this.updatePictureResizeDrag(e);
    const state = this.pictureResizeState;
    this.container.style.cursor = getRotatedCursor(state.dir, state.rotationAngle ?? 0);
    return;
  }

  // 리사이즈 드래그 중: 마커 위치 갱신
  if (this.isResizeDragging && this.resizeDragState) {
    if (this.dragRafId) return;
    this.dragRafId = requestAnimationFrame(() => {
      this.dragRafId = 0;
      if (!this.isResizeDragging || !this.resizeDragState) return;
      this.updateResizeDrag(e);
    });
    return;
  }

  // 셀 블록 선택 드래그 중
  if (this.cellSelectionDragState) {
    updateCellSelectionDrag.call(this, e);
    return;
  }

  // 드래그 중: requestAnimationFrame으로 throttle하여 성능 확보
  if (this.isDragging) {
    if (promoteCellSelectionDragCandidate.call(this, e)) return;
    this.updateTextSelectionDragPointer(e);
    if (this.dragRafId) return; // 이미 예약된 프레임이 있으면 건너뜀
    this.dragRafId = requestAnimationFrame(() => {
      this.dragRafId = 0;
      if (!this.isDragging) return;
      // [Task #661] 포인터 좌표 기반 hit-test (드래그 영역의 자동 스크롤 영역과 동기).
      // PR #693 의 직접 hit + moveTo + updateCaretDuringDrag 영역은 PR #718 의
      // updateTextSelectionDragFromPointer 래퍼 영역에 포함됨 (dragLastClientX/Y 사용).
      // [Issue #669] 셀 가드는 input-handler.ts 의 래퍼 내부에 적용됨.
      this.updateTextSelectionDragFromPointer();
    });
    return;
  }

  // 그림 객체 선택 중 → 핸들 커서 변경
  if (this.cursor.isInPictureObjectSelection() && this.pictureObjectRenderer) {
    const scrollContent = this.container.querySelector('#scroll-content');
    if (!scrollContent) return;
    const contentRect = scrollContent.getBoundingClientRect();
    const x = e.clientX - contentRect.left;
    const y = e.clientY - contentRect.top;
    const dir = this.pictureObjectRenderer.getHandleAtPoint(x, y);
    if (dir) {
      const ref = this.cursor.getSelectedPictureRef();
      if (ref) {
        try {
          const props = this.getObjectProperties(ref);
          if (props.sizeProtect) {
            this.container.style.cursor = '';
            return;
          }
        } catch { /* ignore */ }
      }
      if (dir === 'rotate') {
        this.container.style.cursor = 'grab';
      } else {
        // 회전된 도형의 경우 커서 방향도 회전시켜 표시
        let angleDeg = 0;
        if (ref && (ref.type === 'shape' || ref.type === 'ole')) {
          try {
            const props = this.getObjectProperties(ref);
            angleDeg = (props.rotationAngle ?? 0) as number;
          } catch { /* ignore */ }
        }
        this.container.style.cursor = getRotatedCursor(dir, angleDeg);
      }
    } else {
      // 핸들 밖 → 그림 본체 위이면 move 커서
      const ref = this.cursor.getSelectedPictureRef();
      if (ref) {
        const picBbox = this.findPictureBbox(ref);
        if (picBbox) {
          const zoom = this.viewportManager.getZoom();
          const pi = this.virtualScroll.getPageAtPoint(x, y);
          const po = this.virtualScroll.getPageOffset(pi);
          const pw = this.virtualScroll.getPageWidth(pi);
          const pl = this.virtualScroll.getPageLeftResolved(pi, scrollContent.clientWidth);
          const px = (x - pl) / zoom;
          const py = (y - po) / zoom;
          if (pi === picBbox.pageIndex &&
              px >= picBbox.x && px <= picBbox.x + picBbox.w &&
              py >= picBbox.y && py <= picBbox.y + picBbox.h) {
            try {
              const props = this.getObjectProperties(ref);
              this.container.style.cursor = props.treatAsChar ? '' : 'move';
            } catch {
              this.container.style.cursor = '';
            }
          } else {
            this.container.style.cursor = '';
          }
        } else {
          this.container.style.cursor = '';
        }
      } else {
        this.container.style.cursor = '';
      }
    }
    return;
  }

  // 표 객체 선택 중 → 핸들 커서 변경
  if (this.cursor.isInTableObjectSelection() && this.tableObjectRenderer) {
    const scrollContent = this.container.querySelector('#scroll-content');
    if (!scrollContent) return;
    const contentRect = scrollContent.getBoundingClientRect();
    const x = e.clientX - contentRect.left;
    const y = e.clientY - contentRect.top;

    const dir = this.tableObjectRenderer.getHandleAtPoint(x, y);
    if (dir) {
      const cursorMap: Record<string, string> = {
        nw: 'nwse-resize', se: 'nwse-resize',
        ne: 'nesw-resize', sw: 'nesw-resize',
        n: 'ns-resize', s: 'ns-resize',
        e: 'ew-resize', w: 'ew-resize',
      };
      this.container.style.cursor = this.tableHandlesLocked ? 'not-allowed' : cursorMap[dir] ?? '';
    } else {
      // 핸들 밖이면 표 내부인지 확인 → move 커서
      const ref = this.cursor.getSelectedTableRef();
      if (ref) {
        const zoom = this.viewportManager.getZoom();
        const pi = this.virtualScroll.getPageAtPoint(x, y);
        const po = this.virtualScroll.getPageOffset(pi);
        const pw = this.virtualScroll.getPageWidth(pi);
        const pl = this.virtualScroll.getPageLeftResolved(pi, scrollContent.clientWidth);
        const px = (x - pl) / zoom;
        const py = (y - po) / zoom;
        try {
          const bbox = this.wasm.getTableBBoxAtPage(ref.sec, ref.ppi, ref.ci, pi);
          if (px >= bbox.x && px <= bbox.x + bbox.width &&
              py >= bbox.y && py <= bbox.y + bbox.height) {
            this.container.style.cursor = 'move';
          } else {
            this.container.style.cursor = '';
          }
        } catch {
          this.container.style.cursor = '';
        }
      } else {
        this.container.style.cursor = '';
      }
    }
    return;
  }

  if (hoverHyperlink(this, e)) return;

  // 표 경계선 hover 감지 (RAF throttle)
  if (this.tableResizeRenderer) {
    if (this.resizeHoverRafId) return;
    this.resizeHoverRafId = requestAnimationFrame(() => {
      this.resizeHoverRafId = 0;
      this.handleResizeHover(e);
    });
  } else {
    if (this.container.style.cursor) {
      this.container.style.cursor = '';
    }
  }
}

export function handleResizeHover(this: any, e: MouseEvent): void {
  if (!this.tableResizeRenderer) return;
  hideProtectedCellHover(this);

  const zoom = this.viewportManager.getZoom();
  const scrollContent = this.container.querySelector('#scroll-content');
  if (!scrollContent) return;
  const contentRect = scrollContent.getBoundingClientRect();
  const contentX = e.clientX - contentRect.left;
  const contentY = e.clientY - contentRect.top;
  const pageIdx = this.virtualScroll.getPageAtPoint(contentX, contentY);
  const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
  const pageDisplayWidth = this.virtualScroll.getPageWidth(pageIdx);
  const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, scrollContent.clientWidth);
  const pageX = (contentX - pageLeft) / zoom;
  const pageY = (contentY - pageOffset) / zoom;

  // hitTest로 표 셀 위인지 확인
  let tableRef: { sec: number; ppi: number; ci: number; path?: any[] } | null = null;
  let tableHit: any = null;
  try {
    const hit = this.wasm.hitTest(pageIdx, pageX, pageY);
    if (hit.parentParaIndex !== undefined && hit.controlIndex !== undefined && !hit.isTextBox) {
      tableHit = hit;
      // [#7189] 셀 경로를 함께 싣는다. `sec/ppi/ci` 는 경로의 첫 마디(= 최외곽 표)라,
      // 중첩 표 위에서도 바깥 표만 가리켜 안쪽 괘선이 캐시에 아예 들어오지 않았다.
      tableRef = {
        sec: hit.sectionIndex,
        ppi: hit.parentParaIndex,
        ci: hit.controlIndex,
        path: Array.isArray(hit.cellPath) ? hit.cellPath : undefined,
      };
    }
  } catch { /* hitTest 실패 시 표 밖 */ }

  if (!tableRef) {
    // 경계선 바로 위에서는 hitTest가 셀 내부를 못 잡을 수 있다.
    // 직전 표 bbox 캐시로 한 번 더 경계선을 확인해 세로 경계 hover가 끊기지 않게 한다.
    if (this.cachedCellBboxes && this.cachedCellBboxes.length > 0) {
      const pageBboxes = this.cachedCellBboxes.filter((b: any) => b.pageIndex === pageIdx);
      if (atTableCorner(tablePageFrame(pageBboxes, pageIdx), pageX, pageY, zoom)) {
        this.container.style.cursor = 'nwse-resize';
        return;
      }
      const edge = this.tableResizeRenderer.hitTestBorder(pageX, pageY, pageBboxes, borderGrabTolerance(zoom));
      if (edge && isTableMoveBorderAt(this, edge, pageBboxes, this.cachedTableRef)) {
        this.tableResizeRenderer.clear();
        this.container.style.cursor = 'move';
        return;
      }
      if (edge) {
        // [hwpx-cowork] 2026-11-30 hover 는 커서 모양만 — 마커를 그리지 않는다(아래 같은 갈래 주석).
        this.tableResizeRenderer.clear();
        this.container.style.cursor = edge.type === 'row' ? 'row-resize' : 'col-resize';
        return;
      }
    }
    this.tableResizeRenderer.clear();
    this.cachedTableRef = null;
    this.cachedCellBboxes = null;
    hideProtectedCellHover(this);
    // 개체(도형/연결선) hover 감지: 커서 변경
    const picHit = this.findPictureAtClick(pageIdx, pageX, pageY);
    this.container.style.cursor = picHit ? 'pointer' : '';
    return;
  }

  // 셀 bbox 캐시 확보 (#4117)
  // 예전에는 셀 선택 모드 클릭이 채워 둔 캐시가 있을 때만 marker 를 갱신해,
  // 셀 선택 전에는 리사이즈가 시작되지 않았다. 이제 hover 가 표 진입당 1회
  // (그리고 document-changed 후 첫 hover 에 1회) 캐시를 채운다. 같은 표 위
  // 이동은 캐시만 읽으므로 task 2010 이 막은 "이동마다 표 전체 재계산"은
  // 여전히 일어나지 않는다.
  const bboxes = ensureTableCellBboxCache(this, tableRef, pageIdx);
  if (!bboxes || bboxes.length === 0) {
    this.tableResizeRenderer.clear();
    hideProtectedCellHover(this);
    if (this.container.style.cursor) {
      this.container.style.cursor = '';
    }
    return;
  }

  // 해당 페이지의 셀만 필터
  const pageBboxes = bboxes.filter((b: any) => b.pageIndex === pageIdx);
  if (pageBboxes.length === 0) {
    this.tableResizeRenderer.clear();
    hideProtectedCellHover(this);
    if (this.container.style.cursor) {
      this.container.style.cursor = '';
    }
    return;
  }

  // 경계선 감지
  // ensureTableCellBboxCache 는 쪽 상자 일반형으로 돌려주지만 이 표 길에서는 칸 상자(getTableCellBboxes)다.
  const cellBoxes = pageBboxes as CellBbox[];
  if (atTableCorner(tablePageFrame(cellBoxes, pageIdx), pageX, pageY, zoom)) {
    this.container.style.cursor = 'nwse-resize';
    return;
  }
  if (isTableMoveBand(pageX, pageY, cellBoxes, zoom, () => topLevelTableRowCount(this, tableRef))) {
    hideProtectedCellHover(this);
    this.tableResizeRenderer.clear();
    this.container.style.cursor = 'move';
    return;
  }
  const edge = this.tableResizeRenderer.hitTestBorder(pageX, pageY, pageBboxes, borderGrabTolerance(zoom));
  if (edge && isTableMoveBorderAt(this, edge, cellBoxes, tableRef)) {
    hideProtectedCellHover(this);
    this.tableResizeRenderer.clear();
    this.container.style.cursor = 'move';
    return;
  }
  if (edge) {
    hideProtectedCellHover(this);
    // [hwpx-cowork] 2026-11-30 한/글 2022 는 표 선 근처로 마우스가 지나가도 선을 굵게/색으로 강조하지
    // 않고 커서 모양(↔ ↕)만 바꾼다. 예전에는 여기서 3px 반투명 파랑 마커(showMarker)를 그려, 표 위를
    // 지나가기만 해도 선이 굵어졌다 얇아졌다 해 표가 떨려 보였다. 끌기 중 미리보기선(showDragMarker,
    // updateResizeDrag)은 그대로 둔다 — 끌기 시작(mousedown)은 이 마커가 아니라 hitTestBorder 로 정한다.
    this.tableResizeRenderer.clear();
    this.container.style.cursor = edge.type === 'row' ? 'row-resize' : 'col-resize';
  } else if (tableHit && isProtectedCellHit(this, tableHit)) {
    this.tableResizeRenderer.clear();
    showProtectedCellHover(this, e);
  } else {
    this.tableResizeRenderer.clear();
    hideProtectedCellHover(this);
    if (this.container.style.cursor) {
      this.container.style.cursor = '';
    }
  }
}

export function onMouseUp(this: any, e: MouseEvent): void {
  try { finishMouseUp.call(this, e); }
  finally { followHyperlinkClick(this, e); }
}

function finishMouseUp(this: any, _e: MouseEvent): void {
  const handle = this.tableHandleDrag;
  if (handle) {
    this.tableHandleDrag = null;
    this.tableObjectRenderer?.clearDragPreview();
    try {
      resizeWholeTable(this, handle.ref, handle.frame, tableHandleFrame(this, handle, _e));
      selectTableObjectFromResize.call(this, handle.ref);
    } finally { this.container.style.cursor = ''; }
    return;
  }
  // 그림 배치 모드 마우스업 → 삽입 실행
  if (this.imagePlacementMode && this.imagePlacementDrag && this.imagePlacementData) {
    this.finishImagePlacement(_e);
    return;
  }

  // 글상자 배치 모드 마우스업 → 삽입 실행
  if (this.textboxPlacementMode && this.textboxPlacementDrag) {
    this.finishTextboxPlacement(_e);
    return;
  }

  // 표 이동 드래그 종료
  if (this.isMoveDragging) {
    this.updateMoveDrag(_e);
    this.finishMoveDrag();
    return;
  }

  // 그림 이동 드래그 종료
  if (this.isPictureMoveDragging) {
    this.updatePictureMoveDrag(_e);
    this.finishPictureMoveDrag();
    return;
  }

  // 그림 회전 드래그 종료
  if (this.isPictureRotateDragging) {
    this.finishPictureRotateDrag(_e);
    return;
  }

  // 직선 끝점 드래그 종료
  if (this.isLineEndpointDragging) {
    this.finishLineEndpointDrag();
    return;
  }

  // 그림 리사이즈 드래그 종료
  if (this.isPictureResizeDragging) {
    this.finishPictureResizeDrag(_e);
    return;
  }

  // 리사이즈 드래그 종료
  if (this.isResizeDragging) {
    this.finishResizeDrag(_e);
    return;
  }

  // 셀 블록 선택 드래그 종료
  if (this.cellSelectionDragState) {
    finishCellSelectionDrag.call(this, _e);
    return;
  }

  if (!this.isDragging) return;
  this.stopTextSelectionDrag();
  if (this.dragRafId) {
    cancelAnimationFrame(this.dragRafId);
    this.dragRafId = 0;
  }

  // anchor와 focus가 같으면 선택 해제 (단순 클릭)
  const sel = this.cursor.getSelectionOrdered();
  if (sel) {
    const { start, end } = sel;
    const samePos =
      start.sectionIndex === end.sectionIndex &&
      start.paragraphIndex === end.paragraphIndex &&
      start.charOffset === end.charOffset &&
      start.cellParaIndex === end.cellParaIndex;
    if (samePos) {
      this.cursor.clearSelection();
    }
  }
  const hfSel = this.cursor.getHeaderFooterSelectionOrdered();
  if (hfSel) {
    const samePos = hfSel.start.paraIdx === hfSel.end.paraIdx
      && hfSel.start.charOffset === hfSel.end.charOffset;
    if (samePos) this.cursor.clearSelection();
  }
  // [hwpx-cowork] 2026-12-29 각주도 — 누르기만 한 자리가 남으면 그 뒤에 친 글이 고른 글로 잡힌다
  if (this.cursor.isInFootnote?.() && !this.getNonEmptyFootnoteSelection()) this.cursor.clearSelection();

  // 연속 형광펜 모드: 드래그로 잡은 블록에 바로 칠한다
  this.applyHighlightPenToSelection();

  // [Task #779] mouseup 영역 의 updateCaret 은 scrollCaretIntoView skip.
  // 본질: cursor 변경 trigger 영역 (mousedown / drag selection move 등) 에서 이미 cursor 위치
  // 갱신 + scroll 호출 영역 동반. mouseup 영역 의 updateCaret 은 selection 종료 영역 의
  // visual cleanup 만 담당 — caret 위치 자체는 변경 부재 영역. scrollCaretIntoView 가 호출 시
  // 사용자 의도적 scrollbar drag (drag-during-scroll 패턴) 영역 의 caret 원본 위치 자동 복귀
  // 결함 발동.
  this.updateCaret(true);

}


/**
 * 회전각을 반영하여 적절한 리사이즈 커서 이름을 반환한다.
 * @param dir 기본 방향 ('nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w')
 * @param angleDeg 회전각 (도)
 */
function bringShapeToFront(this: any, picHit: any): void {
  if (picHit.type === 'shape' || picHit.type === 'line' || picHit.type === 'group' || picHit.type === 'ole') {
    try {
      // [Task #2759 → #5769 후속] 선택 시 z순서 변경도 문서 뮤테이션 — 메뉴 정렬과 같은
      // SetZOrderCommand 역연산 경로로 기록해 undo 가능·스냅샷 슬롯 무소비를 만든다.
      // UI 후처리(선택 진입·재렌더)는 호출부가 기존대로 수행한다. [Task #3351] 캐럿은
      // 클릭된 개체 인접을 기록한다 — 이 지점은 선택 진입 전이라 ref 로 위치를 구한다.
      const pos = this.cursor.positionOutsideObject(picHit.sec, picHit.ppi)
        ?? this.getCursorPosition();
      this.executeOperation({
        kind: 'command',
        command: new SetZOrderCommand(picHit.sec, picHit.ppi, picHit.ci, 'front', pos),
        meta: { refresh: 'full' },
      });
      this.eventBus.emit('document-changed');
    } catch { /* ignore */ }
  }
}

/**
 * [Task #2759] 직선 끝점 드래그 종료 — 드래그 중 이미 문서에 반영된 끝점 이동을 Undo
 * 히스토리에 기록한다. 다른 드래그 종료(finishPictureMoveDrag/finishPictureResizeDrag)와
 * 동형으로 kind:'record' 를 쓴다(after 는 종료 시점 문서에서 읽어 실제 반영값과 정합).
 */
export function finishLineEndpointDrag(this: any): void {
  const st = this.lineEndpointState;
  if (st && st.orig) {
    try {
      const PX2HWP = 75;
      const bbox = this.findPictureBbox(st.ref);
      if (bbox) {
        // [hwpx-cowork] upstream v0.9.2 #9229: before(orig)와 같은 좌표 공간으로 읽는다
        // (칸 안 직선은 오프셋 공간 — 되돌리기·다시 하기도 경로판으로 같은 값을 준다).
        const after = toLineOffsetSpace({
          sx: Math.round((bbox.x1 ?? 0) * PX2HWP),
          sy: Math.round((bbox.y1 ?? 0) * PX2HWP),
          ex: Math.round((bbox.x2 ?? 0) * PX2HWP),
          ey: Math.round((bbox.y2 ?? 0) * PX2HWP),
        }, st.origin ?? { x: 0, y: 0 });
        const record = computeLineEndpointRecord(st.orig, after);
        if (record) {
          this.executeOperation({
            kind: 'record',
            command: new MoveLineEndpointCommand(
              st.ref.sec, st.ref.ppi, st.ref.ci, record.before, record.after, undefined, st.target ?? null,
            ),
          });
        }
      }
    } catch (err) {
      console.warn('[InputHandler] 직선 끝점 이동 기록 실패:', err);
    }
  }
  this.isLineEndpointDragging = false;
  this.lineEndpointState = null;
  this.container.style.cursor = '';
  if (this.dragRafId) { cancelAnimationFrame(this.dragRafId); this.dragRafId = 0; }
}

function getRotatedCursor(dir: string, angleDeg: number): string {
  const dirs = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
  const idx = dirs.indexOf(dir);
  if (idx === -1) return '';

  // 45도 단위로 인덱스 시프트 (회전각 정규화)
  const normalizedAngle = ((angleDeg % 360) + 360) % 360;
  const shift = Math.round(normalizedAngle / 45);
  const rotatedDir = dirs[(idx + shift) % 8];

  const cursorMap: Record<string, string> = {
    n: 'ns-resize', s: 'ns-resize',
    e: 'ew-resize', w: 'ew-resize',
    nw: 'nwse-resize', se: 'nwse-resize',
    ne: 'nesw-resize', sw: 'nesw-resize',
  };
  return cursorMap[rotatedDir] ?? '';
}
