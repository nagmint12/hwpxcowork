import { executeFormButton, applyFormActionPlan } from './input-handler-form-action';
import { captionNumberTarget } from './caption-number-target'; // [hwpx-cowork] 2026-12-03 캡션 번호 넣기
import { screenPxToHu } from './page-units';
import { assertFormActionsEnabled } from '../core/form-action-policy.ts';
import { applyMarkpenSelection } from './input-handler-markpen'; // [hwpx-cowork] 한/글 형광펜(h2022-format)
import type { FormActionPlan } from '../../../rhwp-shared/forms/action-runtime';
import { CommandErrorBoundary, type CommandErrorV1, type RollbackOutcome } from '../core/command-error';
import { isBodyControl } from './picture-hit-policy';
import { showToast } from '@/ui/toast';
import { t } from '@/i18n/index';
import { WasmBridge } from '@/core/wasm-bridge';
import type { TableColumnBoundaryDrag } from '@/core/wasm-bridge';
import { isCharFormatError, CharFormatRecoveryError } from '@/core/char-format-error';
import { caretLength, toTextOffset } from './caret-offset';
import type { DeferredFocusedPagePatch } from '@/core/wasm-bridge';
import { EventBus } from '@/core/event-bus';
import { CursorState, type UnitSelection } from './cursor';
import { CaretRenderer } from './caret-renderer';
import { resolveGlyphStartRect, isCompositionBoxRepresentable } from './line-start-affinity';
import { FieldMarkerRenderer } from './field-marker-renderer';
import { SelectionRenderer } from './selection-renderer';
import { CommandHistory } from './history';
import { DeleteSelectionCommand, ApplyCharFormatCommand, ApplyParaFormatCommand, SnapshotCommand, SubmodeSnapshotCommand, SubmodeSelectionSnapshotCommand, SetFormValueCommand, TextMutationEffectAccumulator, IMMEDIATE_TEXT_MUTATION_EFFECTS, applyCharShapeModsToRange, cellAxisPath, cellParaIndexOf, cellParagraphPosition } from './command';
import { readFormatBrush, storeFormatBrush, formatBrushBytes } from './format-brush'; // [hwpx-cowork]
import { showFormatCopyDialog } from '@/ui/format-copy-dialog';
import type { OperationDescriptor, ParaFormatTarget, RefreshPolicy, TextMutationEffects, EditCommand, EditContext, HeaderFooterSelectionSnapshot, FormValueTarget } from './command';
import { selectCellIndicesInRange, paraFormatTargetsForCellBlock, withCellPathTarget, excludedCellKey, cellBlockMenuGeometry } from './cell-block-format';
import { objectHostParagraph, objectTextBlock, refsFromLast } from './object-text'; // [hwpx-cowork]
import type { SelectedCellBlock, CellBlockMenuGeometry } from './cell-block-format';
import { chartTargetFromSelection, matchChartRef } from '@/core/chart-data-target';
import type { SelectedOleRefLike } from '@/core/chart-data-target';
import { VirtualScroll } from '@/view/virtual-scroll';
import { ViewportManager } from '@/view/viewport-manager';
// [hwpx-cowork] 2026-12-03 격자 방식(자석 효과·격자에만 붙이기)을 개체 끌기에(감사 D7)
import { getGridViewSettings } from '@/view/grid-settings';
import { snapObjectCorner } from '@/view/grid-snap';
import { BodyRangeFormatCommand } from './command';
import { codeControlTarget } from './input-handler-code-delete';
import type {
  DocumentPosition,
  CharProperties,
  ParaProperties,
  CursorRect,
  CellProperties,
  FormObjectHitResult,
  LayerNode,
  LayerTextRunOp,
  PageInfo,
} from '@/core/types';
import type { CommandDispatcher } from '@/command/dispatcher';
import type { EditorEditMode } from '@/command/types';
import { matchShortcut, defaultShortcuts } from '@/command/shortcut-map';
import type { ContextMenu, ContextMenuItem } from '@/ui/context-menu';
import type { CommandPalette } from '@/ui/command-palette';
import type { CellSelectionRenderer } from './cell-selection-renderer';
import type { TableObjectRenderer } from './table-object-renderer';
import type { TableResizeRenderer, BorderEdge } from './table-resize-renderer';
import type { CellBbox, CellPathEntry, CellPathLike } from '@/core/types';
import { showConfirm } from '@/ui/confirm-dialog';
import { askCellBlockDelete } from '@/ui/cell-block-delete-dialog';
import { clampedCellAfterDelete } from '@/engine/table-cell-clamp';
import * as _mouse from './input-handler-mouse';
import * as _table from './input-handler-table';
import { scopeBridgeToNestedTable } from './nested-table-scope';
import * as _keyboard from './input-handler-keyboard';
import * as _text from './input-handler-text';
import * as _picture from './input-handler-picture';
import { computeHangingIndentPx } from './hanging-indent';
// [hwpx-cowork] upstream v0.9.2 #9229: 칸 안 직선 끝점 끌기의 경로판 대상.
import type { LineEndpointPathTarget } from './line-endpoint-target';
// [hwpx-cowork] upstream v0.9.2 #9447: Shift+Tab 내어쓰기 저장값은 정수 HWPUNIT ×2(짝수 — 홀수는 CHAR 단위로 풀린다).
import { paragraphLengthFromPx } from '@/core/paragraph-spacing';
import { isPageLocalTextEditCommand, type PageLocalTextEditOptions } from './input-edit-invalidation';
import type { NavigationKeyInput } from './navigation-keymap';
import { isPointNearBoxBorder } from './table-border-hit';
import { isSameNestedTablePath } from './table-bbox-cache';
import type { TableRef } from './table-bbox-cache';
import { pageCells, tablePageFrame } from './table-object-resize';
import { DeferredPaginationRunner } from './deferred-pagination-runner';
import { tableObjectClipboardTarget } from './table-object-clipboard-target';
import { clearObjectEditingPage } from './object-selection-page';
import { showInitialCaretAndPublishFocus } from './initial-caret-focus';
import { CaretLayoutReveal } from './caret-layout-reveal';
import { emitHeaderFooterModeChanged } from './header-footer-mode';
import { CellBlockLetterImeGuard } from '@/command/contextual-shortcut';
import { ImeNavigationGuard } from './ime-navigation-guard';

const SVG_NS = 'http://www.w3.org/2000/svg';
const DRAG_SCROLL_EDGE_PX = 48;
const DRAG_SCROLL_MIN_STEP_PX = 2;
const DRAG_SCROLL_MAX_STEP_PX = 20;
const PX_TO_HWPUNIT = 75;
const DOCUMENT_PAGINATION_IDLE_FLUSH_DELAY_MS = 120;
// 최초 입력의 paint 기회를 확보하고 반복 입력이 이 추가 예약 지연을 연장하지 않게 한다.
const DOCUMENT_PAGINATION_INITIAL_START_DELAY_MS = 100;
// #3794: 250ms cadence의 obsolete work를 줄이되 최신 job 완료의 10% 회귀 상한 안에 둔다.
const DOCUMENT_PAGINATION_RESTART_COALESCE_DELAY_MS = 200;
// 첫 fragment 하나 뒤 다음 입력과 후속 step이 겹치지 않게 하는 짧은 settle gap.
const DOCUMENT_PAGINATION_POST_FIRST_STEP_DELAY_MS = 25;
/**
 * [hwpx-cowork] 2026-11-20 뒤쪽 미루기(엔진 `document_core::typeset_tail`)의 한 걸음 시간(ms).
 * 편집의 쪽 나눔은 편집한 쪽 뒤 두 쪽까지만 하고 남은 쪽을 엔진에 멈춰 둔다. 입력이 쉬는 동안 이 시간씩 이어
 * 끝내고, 끝나면 화면을 다시 그린다. 한 걸음이 입력 한 번을 이 시간 넘게 막지 않는다.
 */
const TYPESET_TAIL_STEP_BUDGET_MS = 8;

export class DocumentAgentRenderCommitError extends Error {
  readonly code = 'RENDER_FAILED';
  readonly recovered: boolean;
  override readonly cause: unknown;

  constructor(cause: unknown, recovered: boolean) {
    super(recovered
      ? 'document-agent render 실패 후 snapshot을 복구했습니다.'
      : 'document-agent render 실패 후 snapshot 복구도 실패했습니다.');
    this.name = 'DocumentAgentRenderCommitError';
    this.recovered = recovered;
    this.cause = cause;
  }
}
/**
 * [#3412] idle 자동 flush 대상 문서 크기 상한.
 *
 * #3248 이 idle 병합을 도입하면서 이 게이트(#2010 의 30쪽 상한)를 함께 지워 모든 문서가
 * 120ms 정지마다 동기 전체 pagination 을 하게 됐다. 대형 문서에서는 그 flush 자체가
 * 결함이다 — 115쪽 문서 실측으로 메인 스레드를 839ms 막고, #2214 의 재개형 러너를
 * 취소해 페이지-로컬 리페인트 계약(flush 0)을 깬다. 큰 문서는 러너와 명시 boundary
 * flush(undo/redo/navigation/blur/저장·인쇄)로 마감한다.
 */
const DOCUMENT_PAGINATION_IDLE_FLUSH_PAGE_LIMIT = 30;
/** [hwpx-cowork] 2026-12-28 셀 블록 강조: 표가 이만큼의 쪽을 넘어가면 보이는 쪽만 구한다(그보다 짧으면 종전처럼 한 번에 모두 그린다). */
const CELL_SELECTION_ALL_PAGES_LIMIT = 4;

/**
 * 두 위치가 같은 셀 컨테이너에 있는지 전체 경로로 판정한다(#4272).
 * 마지막 cellParaIndex는 컨테이너 안의 현재 문단 축이므로 달라도 같은 셀이다.
 */
function isSameSelectionCellContainer(a: DocumentPosition, b: DocumentPosition): boolean {
  if (a.sectionIndex !== b.sectionIndex || a.parentParaIndex !== b.parentParaIndex) return false;
  const left = cellAxisPath(a);
  const right = cellAxisPath(b);
  if (left.length !== right.length || left.length === 0) return false;
  return left.every((entry, index) => {
    const other = right[index];
    return entry.controlIndex === other.controlIndex
      && entry.cellIndex === other.cellIndex
      && (index + 1 === left.length || entry.cellParaIndex === other.cellParaIndex);
  });
}

type PagePoint = {
  pageIdx: number;
  pageX: number;
  pageY: number;
};


function pxToRaw(px: number): number {
  return Math.round(px * PX_TO_HWPUNIT);
}

function availableDropWidthPx(pageInfo: PageInfo, pageX: number): number {
  const bodyWidth = Math.max(1, pageInfo.bodyRight - pageInfo.bodyLeft);
  const columns = pageInfo.columns?.filter((column) => column.width > 0) ?? [];
  if (columns.length === 0) return bodyWidth;

  const containing = columns.find((column) => pageX >= column.x && pageX <= column.x + column.width);
  if (containing) return Math.min(containing.width, bodyWidth);

  const nearest = columns.reduce((best, column) => {
    const bestCenter = best.x + best.width / 2;
    const columnCenter = column.x + column.width / 2;
    return Math.abs(columnCenter - pageX) < Math.abs(bestCenter - pageX) ? column : best;
  }, columns[0]);
  return Math.min(nearest.width, bodyWidth);
}

function fitDroppedImageSizeRaw(
  naturalWidth: number,
  naturalHeight: number,
  pageInfo: PageInfo | null,
  pageX: number,
): { width: number; height: number } {
  const originalWidth = Math.round(naturalWidth * PX_TO_HWPUNIT);
  const originalHeight = Math.round(naturalHeight * PX_TO_HWPUNIT);
  if (!pageInfo || originalWidth <= 0 || originalHeight <= 0) {
    return { width: originalWidth, height: originalHeight };
  }

  const maxWidth = Math.floor(availableDropWidthPx(pageInfo, pageX) * PX_TO_HWPUNIT);
  const maxHeight = Math.floor(
    Math.max(1, pageInfo.height - pageInfo.marginTop - pageInfo.marginBottom) * PX_TO_HWPUNIT,
  );
  const scale = Math.min(1, maxWidth / originalWidth, maxHeight / originalHeight);
  if (!Number.isFinite(scale) || scale <= 0) {
    return { width: originalWidth, height: originalHeight };
  }
  return {
    width: Math.max(1, Math.round(originalWidth * scale)),
    height: Math.max(1, Math.round(originalHeight * scale)),
  };
}

function createOverlaySvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.style.width = '100%';
  svg.style.height = '100%';
  svg.style.overflow = 'visible';
  return svg;
}

function setSvgAttrs(el: SVGElement, attrs: Record<string, string | number>): void {
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
}

function appendOverlayLine(
  svg: SVGSVGElement,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  dashed = false,
): void {
  const line = document.createElementNS(SVG_NS, 'line');
  setSvgAttrs(line, {
    x1,
    y1,
    x2,
    y2,
    stroke: '#333',
    'stroke-width': 2,
  });
  if (dashed) line.setAttribute('stroke-dasharray', '6,3');
  svg.appendChild(line);
}

function createOverlayLabel(x: number, y: number, text: string): HTMLDivElement {
  const label = document.createElement('div');
  label.style.cssText =
    `position:fixed;left:${x}px;top:${y}px;` +
    'background:rgba(0,0,0,0.75);color:#fff;font-size:11px;padding:2px 6px;' +
    'border-radius:3px;white-space:nowrap;pointer-events:none';
  label.textContent = text;
  return label;
}

/** 연속 형광펜 모드 커서: 펜 몸통을 선택한 색으로 칠한 SVG (핫스팟 = 펜촉) */
function highlightPenCursor(color: string): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 20 20'>`
    + `<path d='M13 2l5 5-9 9H4v-5z' fill='${color}' stroke='#333' stroke-width='1.2'/>`
    + `<path d='M2 18h7' stroke='${color}' stroke-width='2.5'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 2 18, text`;
}

interface ObjectMovePreview {
  pageIndex: number;
  startPageX: number;
  startPageY: number;
  totalDeltaH: number;
  totalDeltaV: number;
  hasMoved?: boolean;
  dropPage?: number;
  dropX?: number;
  dropY?: number;
}

/** 클릭 커서 배치 + 키보드 입력을 처리한다 */
export class InputHandler {
  private cursor: CursorState;
  private formActionOnly = false;
  private caret: CaretRenderer;
  private fieldMarker: FieldMarkerRenderer;
  private selectionRenderer: SelectionRenderer;
  private history: CommandHistory;
  private textarea: HTMLTextAreaElement;
  private active = false;
  private cancelPendingObjectCut: (() => void) | null = null;
  private insertMode = true;  // true=삽입, false=수정(덮어쓰기)
  private editMode: EditorEditMode = 'normal';
  /** 마지막 셀 키 (눈금자 셀 bbox 중복 조회 방지) */
  private lastCellKey: string | null = null;
  /** [#4162] 선택 없이 지정한 글자 서식 — 다음 삽입 런에 적용 예약(캐럿 대기 글자 모양) */
  private pendingCharShape: Partial<CharProperties> | null = null;
  /** pendingCharShape 를 예약·연장한 캐럿 위치. 여기서 벗어나면(진짜 이동) 예약을 버린다. */
  private pendingCharShapeAnchor: DocumentPosition | null = null;
  private dispatcher: CommandDispatcher | null = null;
  private contextMenu: ContextMenu | null = null;
  private commandPalette: CommandPalette | null = null;
  private cellSelectionRenderer: CellSelectionRenderer | null = null;
  /** [hwpx-cowork] 2026-12-28 여러 쪽 표의 셀 블록: 쪽마다 구한 칸 상자(null = 표의 모든 쪽을 그린 상태라 스크롤에 다시 그릴 것이 없다) */
  private cellSelectionPageBoxes: Map<number, CellBbox[]> | null = null;
  /** 위 상태에서 지금 강조를 그려 둔 쪽 */
  private cellSelectionDrawnPages = new Set<number>();
  private tableObjectRenderer: TableObjectRenderer | null = null;
  private tableResizeRenderer: TableResizeRenderer | null = null;
  private pictureObjectRenderer: TableObjectRenderer | null = null;
  /** 마지막 rhwp-studio 내부 복사의 시스템 클립보드 marker token */
  private rhwpClipboardToken: string | null = null;
  /** 누름틀 시작 경계에서 왼쪽/Home 이동으로 필드 밖에 머문 상태 */
  private fieldStartExitKey: string | null = null;
  /** 누름틀 끝 경계에서 오른쪽 이동으로 필드 밖에 머문 상태 */
  private fieldEndExitKey: string | null = null;
  /** 누름틀을 포함한 붙여넣기 직후 마지막 필드 끝을 바깥 위치로 고정한다 */
  private pastedFieldEndOutsidePending = false;

  // 마우스 드래그 선택 상태
  private isDragging = false;
  /** [hwpx-cowork] 2026-12-29 두 번·세 번 누른 채 끄는 중이면 처음 고른 단위 */
  private unitSelection: UnitSelection | null = null;
  private dragRafId = 0; // requestAnimationFrame throttle용
  private dragAutoScrollRafId = 0;
  private dragLastClientX = 0;
  private dragLastClientY = 0;
  private cellSelectionDragState: {
    startClientX: number;
    startClientY: number;
    lastClientX: number;
    lastClientY: number;
    startRow: number;
    startCol: number;
    lastRow: number;
    lastCol: number;
    isDragging: boolean;
  } | null = null;
  private cellSelectionDragCandidate: {
    startClientX: number;
    startClientY: number;
    startRow: number;
    startCol: number;
  } | null = null;

  // 표 경계선 hover 상태
  private resizeHoverRafId = 0;
  private cachedTableRef: {
    sec: number;
    ppi: number;
    ci: number;
    pageHint?: number;
    pageIndexes?: ReadonlySet<number>;
  } | null = null;
  private cachedCellBboxes: CellBbox[] | null = null;
  // [#4117] hover 캐시 채움(ensureTableCellBboxCache) 실패 메모 — 같은 (표, 페이지)
  // 조회를 마우스 이동마다 재시도하지 않기 위한 표식. 문서 변경 시 함께 비운다.
  private tableBboxFetchFailures = new Set<string>();
  private protectedCellHitCache: { key: string; protected: boolean } | null = null;
  private protectedCellHoverEl: HTMLDivElement | null = null;
  private deferredPaginationFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private deferredPaginationPending = false;
  private readonly deferredPaginationRunner: DeferredPaginationRunner;
  /** [hwpx-cowork] 2026-11-20 엔진에 멈춰 둔 뒤쪽 조판을 쉬는 동안 잇는다(표 칸의 미룬 쪽 나눔과 따로). */
  private readonly typesetTailRunner: DeferredPaginationRunner;
  private rawTextMutationEffects = new TextMutationEffectAccumulator();
  private pendingFocusedPagePatch: DeferredFocusedPagePatch | null = null;
  /** 쪽/단 나누기 뒤 CanvasView의 새 page offset이 준비되면 캐럿을 다시 드러낸다. */
  private readonly caretLayoutReveal = new CaretLayoutReveal();
  private tailViewportAnchor?: {
    page: number; x: number; y: number; offset: number; scrollTop: number; zoom: number; generation: number;
  };

  // [hwpx-cowork] 표 조절점은 놓을 때 한 번만 문서를 바꾼다.
  private tableHandleDrag: import('./table-object-resize').TableHandleDrag | null = null;
  private tableHandlesLocked = false;
  // 표 경계선 리사이즈 드래그 상태
  private isResizeDragging = false;
  private resizeDragState: {
    edge: BorderEdge;
    tableRef: { sec: number; ppi: number; ci: number };
    bboxes: CellBbox[];
    pageBboxes: CellBbox[];
    affectedCellIndices: number[];
    columnDrag?: TableColumnBoundaryDrag;
    pointerStartX: number;
    pointerStartY: number;
    columnMarkerScale: number;
    borderOriginalPos: number;
    minResizePos: number;
    maxResizePos: number;
  } | null = null;

  // 표 이동 드래그 상태
  private isMoveDragging = false;
  private moveDragState: ObjectMovePreview & {
    tableRef: { sec: number; ppi: number; ci: number };
    pendingEnterCellHit?: DocumentPosition | null;
  } | null = null;

  // 그림 삽입 배치 모드 상태
  private imagePlacementMode = false;
  private imagePlacementData: {
    data: Uint8Array; ext: string; fileName: string;
    naturalWidth: number; naturalHeight: number;
  } | null = null;
  private imagePlacementDrag: {
    startClientX: number; startClientY: number;
    currentClientX: number; currentClientY: number;
    isDragging: boolean;
  } | null = null;
  private imagePlacementOverlay: HTMLDivElement | null = null;

  // 도형/글상자 삽입 배치 모드 상태
  private shapePlacementType: string = 'rectangle'; // 'rectangle' | 'ellipse' | 'line' | 'arc' | 'polygon' | 'textbox' | 'connector-*'
  private textboxPlacementMode = false;
  /** 연속 형광펜 모드 색 (null 이면 비활성). 드래그로 블록을 잡을 때마다 이 색을 칠한다. */
  private highlightPenColor: string | null = null;
  private textboxPlacementDrag: {
    startClientX: number; startClientY: number;
    currentClientX: number; currentClientY: number;
    isDragging: boolean;
  } | null = null;
  private textboxPlacementOverlay: HTMLDivElement | null = null;

  // 연결선 드로잉 모드 상태
  private connectorDrawingMode = false;
  private connectorType: string = 'connector-straight';
  private connectorStartRef: { sec: number; ppi: number; ci: number; pointIndex: number; x: number; y: number } | null = null;
  private connectorOverlay: HTMLDivElement | null = null;

  // 다각형 그리기 모드 상태
  private polygonDrawingMode = false;
  private polygonPoints: { x: number; y: number }[] = [];
  private polygonOverlay: HTMLDivElement | null = null;
  private polygonMousePos: { x: number; y: number } | null = null;

  // 그림/글상자 핸들 드래그 리사이즈 상태
  private isPictureResizeDragging = false;
  private pictureResizeState: {
    dir: string;
    ref: { sec: number; ppi: number; ci: number; type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole'; cellPath?: CellPathLike; headerFooter?: { kind: 'header' | 'footer'; outerParaIdx: number; outerControlIdx: number } };
    origWidth: number;
    origHeight: number;
    origHorzOffset?: number;
    origVertOffset?: number;
    pointerMoved?: boolean;
    startClientX: number;
    startClientY: number;
    pageIndex: number;
    bbox: { x: number; y: number; w: number; h: number };
    /** 다중 선택 리사이즈 시 각 개체의 원래 크기/위치 */
    multiRefs?: { sec: number; ppi: number; ci: number; type: string; origWidth: number; origHeight: number; origHorzOffset: number; origVertOffset: number; bboxX: number; bboxY: number }[];
  } | null = null;

  // 그림/글상자 이동 드래그 상태
  private isPictureMoveDragging = false;
  private pictureMoveState: ObjectMovePreview & {
    ref: { sec: number; ppi: number; ci: number; type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole'; cellPath?: CellPathLike; headerFooter?: { kind: 'header' | 'footer'; outerParaIdx: number; outerControlIdx: number } };
    origHorzOffset: number;
    origVertOffset: number;
    grabOffsetX: number;
    grabOffsetY: number;
    /** 다중 선택 이동 시 각 개체의 원래 offset 기록 */
    multiRefs?: { sec: number; ppi: number; ci: number; type: string; origHorzOffset: number; origVertOffset: number }[];
  } | null = null;

  // 그림/글상자 회전 드래그 상태
  private isPictureRotateDragging = false;
  private pictureRotateState: {
    ref: { sec: number; ppi: number; ci: number; type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole'; cellPath?: CellPathLike; headerFooter?: { kind: 'header' | 'footer'; outerParaIdx: number; outerControlIdx: number } };
    bbox: { pageIndex: number; x: number; y: number; width: number; height: number };
    startClientX: number;
    startClientY: number;
    finalAngle?: number;
    origAngle: number;      // 드래그 시작 시 원래 회전각 (도)
    centerX: number;        // 도형 중심 (scroll-content 좌표, px)
    centerY: number;
    startAngle: number;     // 드래그 시작 시 마우스→중심 각도 (rad)
    pageIndex: number;
  } | null = null;

  // 직선 끝점 드래그 상태
  private isLineEndpointDragging = false;
  private lineEndpointState: {
    // [hwpx-cowork] upstream v0.9.2 #9229: 칸 안 직선은 cellPath 까지 담아야 findPictureBbox 가
    // 그 직선을 찾는다(본문 3좌표만 담으면 칸 안 개체와 맞지 않아 끌기가 아무것도 하지 않았다).
    ref: { sec: number; ppi: number; ci: number; type: string; cellPath?: CellPathLike };
    // 칸 안 직선이면 경로판 대상(moveLineEndpointByPath), 본문 직선이면 null.
    target: LineEndpointPathTarget | null;
    // 쪽 좌표 → 이 직선의 끝점 좌표 공간 기준점(본문 직선은 {0,0} — 쪽 좌표 그대로).
    origin: { x: number; y: number };
    endpoint: 'start' | 'end';
    pageIndex: number;
    pageLeft: number;
    pageOffset: number;
    zoom: number;
    // [Task #2759] 드래그 시작 시 캡처한 원래 끝점 — 종료 시 Undo 기록의 before.
    // 본문 직선은 쪽 HWPUNIT, 칸 안 직선은 오프셋 공간(origin 을 뺀 값).
    orig: { sx: number; sy: number; ex: number; ey: number };
  } | null = null;

  // 양식 개체 오버레이
  private formOverlay: HTMLElement | null = null;

  // [Task #394] 셀 진입 자동 ON 로직 비활성화 — checkTransparentBordersTransition 와 동시 주석 처리.
  // 되돌리려면 아래 3 개 변수 + 호출 지점 + 메서드 본체의 주석을 동시에 해제.
  // // 투명선 자동 활성화 상태
  // private wasInCell = false;
  // private manualTransparentBorders = false;
  // private autoTransparentBorders = false;

  // IME 조합 상태
  private isComposing = false;
  private compositionAnchor: DocumentPosition | null = null;
  private compositionLength = 0; // 문서에 삽입된 조합 텍스트 길이
  private compositionBodyLogical = false;
  /** [#7489] 수정 모드에서 이번 조합이 덮어쓴 글자. null 이면 첫 조합 글자에서 정한다. */
  private _compositionCovered: string | null = '';
  /** [#7489] 이번 조합이 덮기 직전 문단 조각. 조합 취소면 되살리고, 확정이면 기록에 넘긴다. */
  private _compositionFragment: number | null = null;
  /** [#7489] 덮은 조합의 앵커가 누름틀 밖(빠져나온 끝 포함)인가. 덮을 글자를 정할 때 함께 정한다. */
  private _compositionOutsideField = false;
  private _lastCompositionText = '';
  private _lastComposedText = '';
  /** HF 선택 위 IME는 선택 삭제와 최종 조합 문자열을 하나의 snapshot으로 기록한다. */
  private headerFooterSelectionComposition = false;
  private _pendingNavAfterIME: NavigationKeyInput | null = null;
  private _imeNavigationGuard = new ImeNavigationGuard();
  private _cellBlockLetterImeGuard = new CellBlockLetterImeGuard();
  // iOS 폴백: composition 이벤트 없이 input만으로 한글 조합 처리
  private _iosComposing = false;
  private _iosAnchor: DocumentPosition | null = null;
  private _iosBeforePageIndex: number | undefined = undefined;
  private _iosLength = 0;
  private _iosPrevText = '';
  private _iosInputTimer: any = null;
  private _iosRequiresFullRefresh = false;
  private _isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  private onClickBound: (e: MouseEvent) => void;
  private onDblClickBound: (e: MouseEvent) => void;
  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onKeyUpBound: (e: KeyboardEvent) => void;
  private onIMEWindowBlurBound: () => void;
  private onInputBound: (e?: Event) => void;
  private onCompositionStartBound: () => void;
  private onCompositionEndBound: () => void;
  private onInputBlurBound: () => void;
  private onCopyBound: (e: ClipboardEvent) => void;
  private onCutBound: (e: ClipboardEvent) => void;
  private onPasteBound: (e: ClipboardEvent) => void;
  private onContextMenuBound: (e: MouseEvent) => void;
  private onMouseMoveBound: (e: MouseEvent) => void;
  private onMouseUpBound: (e: MouseEvent) => void;
  private onF11InterceptBound: (e: KeyboardEvent) => void;

  constructor(
    private container: HTMLElement,
    private wasm: WasmBridge,
    private eventBus: EventBus,
    private virtualScroll: VirtualScroll,
    private viewportManager: ViewportManager,
  ) {
    this.cursor = new CursorState(wasm);
    this.caret = new CaretRenderer(container, virtualScroll);
    this.fieldMarker = new FieldMarkerRenderer(container, virtualScroll);
    this.selectionRenderer = new SelectionRenderer(container, virtualScroll);
    this.history = new CommandHistory();
    this.deferredPaginationRunner = new DeferredPaginationRunner(
      wasm,
      (result) => this.completeResumablePagination(result.pageCount),
      () => this.fallbackFromResumablePagination(),
    );
    // [hwpx-cowork] 2026-11-20 뒤쪽 미루기: 편집할 때마다(화면 갱신 알림) 엔진에 남은 뒤쪽 조판이 있으면 쉬는 동안 잇는다.
    this.typesetTailRunner = new DeferredPaginationRunner(
      {
        beginDeferredPagination: () => ({
          ok: true,
          status: this.wasm.typesetTailPending() ? 'pending' : 'none',
          revision: 0,
          fragmentsProcessed: 0,
          pageCount: this.wasm.pageCount,
        }),
        stepDeferredPagination: () => this.wasm.stepTypesetTail(TYPESET_TAIL_STEP_BUDGET_MS),
        cancelDeferredPagination: () => false,
      },
      () => this.completeTypesetTail('typeset-tail-complete'),
      (result) => {
        // stale: 엔진이 바뀐 문서를 보고 버렸다(다시 나눴을 수 있다). fallback: 잇다가 예외 — 지금 끝낸다.
        if (result.status === 'stale') this.completeTypesetTail('typeset-tail-stale');
        else if (result.status === 'fallback') this.flushTypesetTailIfPending('typeset-tail-fallback');
      },
    );
    this.wasm.setTypesetTailDeferral(true);
    this.eventBus.on('document-changed', () => this.startTypesetTailIfPending());
    this.eventBus.on('document-page-invalidated', () => this.startTypesetTailIfPending());

    // Hidden input 요소 생성
    // iOS WebKit에서는 <textarea>로 composition 이벤트가 발생하지 않으므로
    // contentEditable <div>를 사용하고 .value 프록시를 추가한다.
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const inputHost = this.container.closest('main') ?? document.body;

    if (isIOS) {
      const div = document.createElement('div');
      div.contentEditable = 'true';
      div.style.cssText =
        'position:absolute;left:0;top:0;width:2em;height:1.5em;' +
        'color:transparent;background:transparent;caret-color:transparent;' +
        'border:none;outline:none;overflow:hidden;white-space:nowrap;' +
        'z-index:10;font-size:16px;padding:0;margin:0;';
      div.setAttribute('autocomplete', 'off');
      div.setAttribute('autocorrect', 'off');
      div.setAttribute('autocapitalize', 'off');
      div.setAttribute('spellcheck', 'false');
      div.setAttribute('inputmode', 'text');
      div.setAttribute('aria-label', '문서 편집 입력');
      inputHost.appendChild(div);
      // textarea 인터페이스 호환을 위한 프록시
      Object.defineProperty(div, 'value', {
        get() { return div.textContent || ''; },
        set(v: string) { div.textContent = v; },
      });
      this.textarea = div as unknown as HTMLTextAreaElement;
    } else {
      this.textarea = document.createElement('textarea');
      this.textarea.style.cssText =
        'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
      this.textarea.setAttribute('autocomplete', 'off');
      this.textarea.setAttribute('autocorrect', 'off');
      this.textarea.setAttribute('autocapitalize', 'off');
      this.textarea.setAttribute('spellcheck', 'false');
      this.textarea.setAttribute('aria-label', '문서 편집 입력');
      inputHost.appendChild(this.textarea);
    }

    this.onClickBound = this.onClick.bind(this);
    this.onDblClickBound = this.onDblClick.bind(this);
    this.onKeyDownBound = this.onKeyDown.bind(this);
    this.onKeyUpBound = e => this._imeNavigationGuard.release(e);
    this.onIMEWindowBlurBound = () => {
      this._imeNavigationGuard.reset();
      this.cancelObjectDragPreview();
    };
    this.onInputBound = this.onInput.bind(this);
    this.onCompositionStartBound = this.onCompositionStart.bind(this);
    this.onCompositionEndBound = this.onCompositionEnd.bind(this);
    this.onInputBlurBound = () => {
      this._imeNavigationGuard.reset();
      this.flushDeferredPaginationIfNeeded('input-blur', false);
    };
    this.onCopyBound = this.onCopy.bind(this);
    this.onCutBound = this.onCut.bind(this);
    this.onPasteBound = this.onPaste.bind(this);
    this.onContextMenuBound = this.onContextMenu.bind(this);
    this.onMouseMoveBound = this.onMouseMove.bind(this);
    this.onMouseUpBound = this.onMouseUp.bind(this);

    // F11 브라우저 fullscreen 방지 (capture 단계에서 차단) + 컨트롤 선택 실행
    this.onF11InterceptBound = (e: KeyboardEvent) => {
      // [hwpx-cowork] 본문에 포커스가 있을 때만 개체 선택을 실행한다. 대화상자의
      // 입력 칸과 다른 단축키(Ctrl/Alt+F11)에 문서 선택이 끼어들지 않게 한다.
      if (e.key === 'F11' && !e.ctrlKey && !e.altKey && !e.metaKey &&
          e.target === this.textarea && !document.querySelector('.modal-overlay')) {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          _keyboard.handleShiftF11.call(this);
        } else {
          _keyboard.handleF11.call(this);
        }
      }
    };
    document.addEventListener('keydown', this.onF11InterceptBound, true);

    container.addEventListener('mousedown', this.onClickBound);
    container.addEventListener('dblclick', this.onDblClickBound);
    container.addEventListener('contextmenu', this.onContextMenuBound);
    container.addEventListener('mousemove', this.onMouseMoveBound);
    this.textarea.addEventListener('keydown', this.onKeyDownBound);
    // Capture keyup even when a replayed Tab/Escape moves focus away from the textarea.
    document.addEventListener('keyup', this.onKeyUpBound, true);
    window.addEventListener('blur', this.onIMEWindowBlurBound);
    this.textarea.addEventListener('input', this.onInputBound);
    this.textarea.addEventListener('compositionstart', this.onCompositionStartBound);
    this.textarea.addEventListener('compositionend', this.onCompositionEndBound);
    this.textarea.addEventListener('blur', this.onInputBlurBound);
    this.textarea.addEventListener('copy', this.onCopyBound);
    this.textarea.addEventListener('cut', this.onCutBound);
    this.textarea.addEventListener('paste', this.onPasteBound);

    // 배율이나 자동 열 수가 바뀌면 페이지 기준 오버레이도 같은 확정 좌표로 옮긴다.
    eventBus.on('zoom-changed', () => this.updateViewportOverlayPositions());

    eventBus.on('document-view-changed', () => {
      if (!this.active) return;
      requestAnimationFrame(() => this.updateCaret(true));
    });

    // mutation 직후에는 VirtualScroll이 이전 쪽 배치일 수 있다. 완료 시점의 현재 선택을
    // 다시 투영한다. 선택 삭제 undo도 포함하되, 캐럿 자동 스크롤 예약과는 분리한다.
    eventBus.on('document-layout-refreshed', () => {
      const revealCaret = this.caretLayoutReveal.consume();
      const anchor = this.tailViewportAnchor;
      this.tailViewportAnchor = undefined;
      if (anchor && this.active && !this.isComposing && this.container.scrollTop === anchor.scrollTop
        && this.viewportManager.getZoom() === anchor.zoom && this.wasm.documentGeneration === anchor.generation) {
        const rect = this.cursor.getRect();
        if (rect?.pageIndex === anchor.page && rect.x === anchor.x && rect.y === anchor.y) {
          // [hwpx-cowork] CanvasView가 비동기로 갱신한 새 종이 높이와 쪽 간격까지 반영한다.
          this.container.scrollTop = Math.max(0, this.virtualScroll.getPageOffset(anchor.page) + rect.y * anchor.zoom - anchor.offset);
        }
      }
      if (!this.active) return;
      if (revealCaret) {
        this.cursor.updateRect();
        this.updateCaret();
      } else {
        // 비동기 시작 시의 선택을 보관하지 않는다. 그동안 변경·해제된 선택도 반영하며
        // anchor/focus와 사용자가 스크롤한 위치는 바꾸지 않는다.
        this.caret.updatePosition(this.viewportManager.getZoom());
        this.updateSelection();
      }
    });

    // HF 선택은 같은 정의를 쓰는 visible page마다 투영한다. ViewportManager가 scroll
    // 이벤트를 rAF당 한 번으로 합치므로 여기서는 추가 프레임을 중첩하지 않는다.
    eventBus.on('viewport-scroll', () => {
      if (this.cursor.getHeaderFooterSelectionOrdered() || this.cursor.hasSelection()) this.updateSelection();
      this.extendCellSelectionToViewport();
    });
    eventBus.on('viewport-resize', () => {
      // CanvasView가 같은 이벤트에서 VirtualScroll을 먼저 확정한 다음 그 좌표를 읽는다.
      window.setTimeout(() => this.updateViewportOverlayPositions(), 0);
    });

    // 표 객체 선택 변경 시 렌더링
    eventBus.on('table-object-selection-changed', (selected) => {
      if (selected) {
        this.renderTableObjectSelection();
      } else {
        this.tableObjectRenderer?.clear();
      }
    });

    // 문서 변경 후 그림/표 선택 마커 재렌더링
    eventBus.on('document-changed', () => {
      this.protectedCellHitCache = null;
      this.protectedCellHoverEl?.remove();
      this.protectedCellHoverEl = null;
      requestAnimationFrame(() => {
        if (this.cursor.isInPictureObjectSelection()) {
          this.renderPictureObjectSelection();
        }
        if (this.cursor.isInTableObjectSelection()) {
          this.renderTableObjectSelection();
        }
        // [hwpx-cowork] 2026-12-16 셀 블록 강조도 바뀐 칸 자리로 다시 그린다. 서식바(글자 크기 ▲▼·글꼴·색)·메뉴·리본·
        // 대화상자로 셀 블록 서식을 바꾸면 칸 높이가 달라지는데, 강조를 다시 그리는 것은 단축키 길
        // (dispatchCellBlockFormatShortcut)뿐이라 강조가 옛 칸 크기에 남았다(10줄 표 위 4줄 블록 → 글자 크게 ▲:
        // 글은 4행까지 커졌는데 강조는 3행까지). 미룬 쪽 나눔이 끝날 때도 이 알림이 와서 뒤늦은 칸 높이도 따라간다.
        if (this.cursor.isInCellSelectionMode()) {
          this.updateCellSelection();
        }
      });
    });
    eventBus.on('create-new-document', () => {
      this.clearTableResizeRuntimeCache();
    });
    // [#7194] 문서 교체는 `open-document-bytes` 가 아니라 **공통 깔때기**에서 듣는다.
    // 그 이벤트를 거치는 열기 경로는 여섯 중 하나뿐이라, 드롭·파일 input·`?url=`·
    // 자동저장 복구·호스트 API 로 연 문서에서는 이전 문서의 칸 좌표가 그대로 남았다.
    // `main.ts loadBytes()` 가 문서를 갈아치운 직후 이 이벤트를 낸다.
    eventBus.on('document-mutated', () => this.cancelObjectDragPreview());
    eventBus.on('document-swapped', () => {
      this.cancelObjectDragPreview(false);
      this.clearTableResizeRuntimeCache();
    });

    // 형광펜 색 선택: 블록이 있으면 즉시 칠하고, 없으면 연속 형광펜 모드로 진입한다.
    eventBus.on('highlight-pick', (color) => {
      if (!this.active) return;
      if (this.editMode === 'form') return;
      // 셀 블록은 텍스트 anchor와 별개이며, 빈 길이 anchor는 선택한 글자가 아니다.
      // 각주의 기존 서식 지원 경계는 유지하고 지원하는 범위의 공통 판정을 재사용한다.
      const hasSelectedText = this.cursor.isInFootnote()
        ? this.cursor.hasSelection()
        : this.getNonEmptySelection() !== null || this.getNonEmptyHeaderFooterSelection() !== null;
      if (hasSelectedText || this.getSelectedCellBlock()) {
        // [hwpx-cowork] 한/글 형광펜(markpen)으로 칠한다(본문·표 칸·셀 블록·중첩 표·글상자·머리말·각주) — 옛 엔진이면 종전 글자 음영(h2022-format)
        if (!applyMarkpenSelection(this as never, color as string)) this.applyCharFormat({ shadeColor: color as string });
      } else {
        this.setHighlightPen(color as string);
      }
      this.focusTextarea();
    });
    eventBus.on('highlight-pen-exit', () => {
      this.setHighlightPen(null);
      this.focusTextarea();
    });

    // Toolbar에서 서식 적용 요청 수신 (글꼴명, 크기, 색상 — 커맨드 시스템 미경유)
    eventBus.on('format-char', (props) => {
      if (!this.active) return;
      if (this.editMode === 'form') return;
      // [#4162] 선택이 없어도(캐럿만) applyCharFormat 이 캐럿 대기 서식으로 예약한다 —
      // 여기서 선택 유무로 걸러내면 글꼴/크기/색 피커가 다시 무언 no-op 이 된다.
      this.applyCharFormat(props as Partial<CharProperties>);
      // 서식바 조작으로 빠진 포커스를 항상 복원
      this.focusTextarea();
    });
    // [hwpx-cowork] 2026-12-16 서식바 글자 크기 ▲▼ — 글자 크게·작게 명령과 같은 걸음(adjustFontSize).
    eventBus.on('format-size-step', (delta) => {
      if (!this.active) return;
      if (this.editMode === 'form') return;
      this.adjustFontSize(Number(delta) || 0);
      this.focusTextarea();
    });
  }

  /** 연속 형광펜 모드 진입(color)/종료(null) */
  setHighlightPen(color: string | null): void {
    if (this.highlightPenColor === color) return;
    this.highlightPenColor = color;
    this.container.classList.toggle('highlight-pen-mode', color != null);
    if (color) {
      this.container.style.setProperty('--highlight-pen-cursor', highlightPenCursor(color));
    } else {
      this.container.style.removeProperty('--highlight-pen-cursor');
    }
    this.eventBus.emit('highlight-pen-changed', color);
  }

  /** 연속 형광펜 모드에서 드래그로 잡은 블록에 형광펜을 칠하고 블록을 해제한다 */
  private applyHighlightPenToSelection(): void {
    if (!this.highlightPenColor || !this.cursor.hasSelection()) return;
    // [hwpx-cowork] 연속 형광펜도 한/글 형광펜(markpen) — 옛 엔진이면 종전 글자 음영(h2022-format)
    if (!applyMarkpenSelection(this as never, this.highlightPenColor)) this.applyCharFormat({ shadeColor: this.highlightPenColor });
    this.cursor.clearSelection();
  }

  /** [hwpx-cowork] 이 쪽이 지금 화면에 걸쳐 있는가 */
  private isPageOnScreen(pageIndex: number | undefined): boolean {
    if (pageIndex === undefined || !this.virtualScroll || !this.viewportManager) return false;
    const { width, height } = this.viewportManager.getViewportSize();
    return this.virtualScroll.getVisiblePages(this.viewportManager.getScrollY(), height, this.viewportManager.getScrollX(), width).includes(pageIndex);
  }

  /** 줌·resize 뒤 VirtualScroll 확정 좌표에 캐럿과 선택 오버레이를 다시 투영한다. */
  private updateViewportOverlayPositions(): void {
    // updatePosition은 CaretRenderer가 현재 rect를 보유하지 않으면 no-op이고 display도 바꾸지
    // 않는다. textarea focus가 순간 빠진 상태에서도 화면에 남은 캐럿은 새 쪽 슬롯을 따라야 한다.
    this.caret.updatePosition(this.viewportManager.getZoom());
    if (this.active && this.fieldMarker.isVisible) this.updateFieldMarkers();
    if (this.cursor.hasSelection()) this.updateSelection();
    if (this.cursor.isInCellSelectionMode()) this.updateCellSelection();
    if (this.cursor.isInPictureObjectSelection()) this.renderPictureObjectSelection();
    if (this.cursor.isInTableObjectSelection()) this.renderTableObjectSelection();
  }

  /** 클릭 이벤트 처리 — hitTest로 커서 배치 */
  private onClick(e: MouseEvent): void {
    _mouse.onClick.call(this, e);
  }

  /** 우클릭 컨텍스트 메뉴 처리 */
  private onContextMenu(e: MouseEvent): void {
    _mouse.onContextMenu.call(this, e);
  }

  /** 더블클릭: 글상자 객체 선택 → 텍스트 편집 진입 */
  private onDblClick(e: MouseEvent): void {
    _mouse.onDblClick.call(this, e);
  }

  /** 마우스 이동: 드래그 선택 또는 표 객체 선택 중 핸들 위 커서 변경 */
  private onMouseMove(e: MouseEvent): void {
    _mouse.onMouseMove.call(this, e);
  }

  /** 표 경계선 hover 감지 처리 */
  private handleResizeHover(e: MouseEvent): void {
    _mouse.handleResizeHover.call(this, e);
  }

  /** 리사이즈 드래그를 시작한다 */
  private startResizeDrag(
    edge: BorderEdge,
    pageX: number, pageY: number,
    pageBboxes: CellBbox[],
    modifiers?: MouseEvent,
  ): void {
    _table.startResizeDrag.call(this, edge, pageX, pageY, pageBboxes, modifiers);
  }

  /** 리사이즈 드래그 중 마커 위치를 갱신한다 */
  private updateResizeDrag(e: MouseEvent): void {
    _table.updateResizeDrag.call(this, e);
  }

  /** 리사이즈 드래그를 완료하고 셀 크기를 적용한다 */
  private finishResizeDrag(e: MouseEvent): void {
    _table.finishResizeDrag.call(this, e);
  }

  /** 리사이즈 드래그 상태를 초기화한다 */
  private cleanupResizeDrag(): void {
    _table.cleanupResizeDrag.call(this);
  }

  // ─── 격자 이동 크기 (mm) ───────────────────────────────
  private gridStepMm = 3; // 기본 3mm

  /** 격자 간격 설정 (mm 단위) */
  setGridStep(mm: number): void { this.gridStepMm = mm; }

  /** 현재 격자 간격 반환 (mm 단위) */
  getGridStepMm(): number { return this.gridStepMm; }

  /** 문서 스냅샷 전환 뒤 표 resize 런타임 캐시를 비운다. */
  private clearTableResizeRuntimeCache(): void {
    this.cachedTableRef = null;
    this.cachedCellBboxes = null;
    // 본문 표 앵커(선택 하이라이트용)도 문서 순서가 바뀌면 무효다.
    this.bodyTableAnchorCache = null;
    // [#4117] hover 채움 실패 메모도 함께 비운다 — 문서가 바뀌면 실패했던
    // (표, 페이지) 조회가 성공할 수 있다.
    this.tableBboxFetchFailures.clear();
    this.tableResizeRenderer?.clear();
  }

  // ─── 그림 삽입 배치 모드 ───────────────────────────────

  /** 그림 배치 모드 진입: 파일 선택 후 호출. 마우스로 영역 지정 대기 */
  enterImagePlacementMode(data: Uint8Array, ext: string, naturalWidth: number, naturalHeight: number, fileName: string = ''): void {
    this.imagePlacementMode = true;
    this.imagePlacementData = { data, ext, fileName, naturalWidth, naturalHeight };
    this.imagePlacementDrag = null;
    this.container.style.cursor = 'crosshair';
    this.focusTextarea();
  }

  /** [hwpx-cowork] 그림 놓기에서 현재 캐럿을 고른 경우 본문·표 칸·글상자 문단 안에 삽입한다. */
  insertImageAtPlacementCaret(): void {
    const image = this.imagePlacementData;
    if (!image || !this.imagePlacementMode) return;
    if (this.isInSeparateCaretSpace()) {
      showToast({ message: '캐럿에 그림 넣기는 본문, 표 칸, 글상자에서 사용할 수 있습니다.' });
      return;
    }
    const pos = this.cursor.getPosition();
    const page = this.getPageInfoForDrop(this.cursor.rect?.pageIndex ?? 0);
    const size = fitDroppedImageSizeRaw(image.naturalWidth, image.naturalHeight, page, this.cursor.rect?.x ?? 0);
    try {
      this.executeOperation({ kind: 'snapshot', operationType: 'insertPictureAtCaret', operation: (wasm) =>
        wasm.insertPictureAtCaret(pos, image.data, size.width, size.height, image.naturalWidth, image.naturalHeight, image.ext, image.fileName),
      });
      this.cancelImagePlacement();
      this.focusTextarea();
    } catch (error) {
      console.warn('[insert:image] 캐럿에 그림 넣기 실패:', error);
      showToast({ message: '캐럿 위치에 그림을 넣지 못했습니다.' });
    }
  }

  /** 외부 파일 드롭 그림 삽입: 한컴처럼 원본 크기, 글자처럼 취급으로 바로 넣는다. */
  insertDroppedImageAtClientPoint(
    data: Uint8Array,
    ext: string,
    naturalWidth: number,
    naturalHeight: number,
    fileName: string,
    clientX: number,
    clientY: number,
  ): { ok: boolean; error?: string } {
    const pagePoint = this.pagePointFromClientPoint(clientX, clientY);
    if (!pagePoint) {
      return { ok: false, error: '그림을 넣을 문단을 찾지 못했습니다.' };
    }
    if (naturalWidth <= 0 || naturalHeight <= 0) {
      return { ok: false, error: '이미지 크기를 확인할 수 없습니다.' };
    }

    let hit: DocumentPosition | null = null;
    try {
      hit = this.wasm.hitTest(pagePoint.pageIdx, pagePoint.pageX, pagePoint.pageY);
    } catch {
      hit = null;
    }
    if (!hit) {
      return { ok: false, error: '그림을 넣을 문단을 찾지 못했습니다.' };
    }

    const sec = hit.sectionIndex;
    const isTextBoxHit = hit.isTextBox === true;
    const hasPath = (hit.cellPath?.length ?? 0) > 0 && hit.parentParaIndex !== undefined;
    const inCell = hasPath && !isTextBoxHit;
    const inTextBox = hasPath && isTextBoxHit;
    const paraIdx = (inCell || inTextBox) && hit.parentParaIndex !== undefined
      ? hit.parentParaIndex
      : hit.paragraphIndex;
    const cellPath = (inCell || inTextBox) ? hit.cellPath ?? [] : [];
    const cellPathJson = cellPath.length > 0 ? JSON.stringify(cellPath) : '';
    const pageInfo = this.getPageInfoForDrop(pagePoint.pageIdx);
    const { width, height } = fitDroppedImageSizeRaw(naturalWidth, naturalHeight, pageInfo, pagePoint.pageX);
    const desc =
      `그림입니다.\r\n원본 그림의 이름: ${fileName}\r\n원본 그림의 크기: 가로 ${naturalWidth}pixel, 세로 ${naturalHeight}pixel`;

    try {
      // 삽입 + 인라인 전환을 하나의 스냅샷으로 기록 (Undo 지원, pasteImage 경로와 동일 패턴)
      let insertError: string | null = null;
      this.executeOperation({ kind: 'snapshot', operationType: 'insertPicture', operation: (wasm: WasmBridge) => {
        const result = wasm.insertPicture(
          sec,
          paraIdx,
          hit.charOffset,
          cellPathJson,
          data,
          width,
          height,
          naturalWidth,
          naturalHeight,
          ext,
          desc,
          undefined,
          undefined,
        );
        if (!result.ok) {
          insertError = (result as any).error || '삽입 위치 또는 이미지 정보를 확인할 수 없습니다.';
          return hit;
        }

        const logicalOffset = typeof result.logicalOffset === 'number'
          ? result.logicalOffset
          : hit.charOffset + 1;
        const cursorAfter: DocumentPosition = inTextBox
          ? { ...hit, charOffset: logicalOffset }
          : {
              sectionIndex: sec,
              paragraphIndex: result.paraIdx ?? paraIdx,
              charOffset: logicalOffset,
            };

        if (inTextBox && cellPath.length > 0) {
          wasm.setCellPicturePropertiesByPath(
            sec,
            paraIdx,
            cellPath,
            result.controlIdx,
            { treatAsChar: true },
          );
        } else {
          wasm.setPictureProperties(
            sec,
            result.paraIdx ?? paraIdx,
            result.controlIdx,
            { treatAsChar: true },
          );
        }
        this.cursor.clearSelection();
        return cursorAfter;
      }});
      if (insertError) {
        return { ok: false, error: insertError };
      }
      this.active = true;
      this.focusTextarea();
      return { ok: true };
    } catch (err) {
      console.warn('[InputHandler] 드롭 그림 삽입 실패:', err);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** 그림 배치 모드 취소 */
  private cancelImagePlacement(): void {
    _table.cancelImagePlacement.call(this);
  }

  /** 그림 배치 사각형 오버레이 표시/갱신 */
  private showImagePlacementOverlay(x1: number, y1: number, x2: number, y2: number): void {
    _table.showImagePlacementOverlay.call(this, x1, y1, x2, y2);
  }

  /** 그림 배치 오버레이 제거 */
  private hideImagePlacementOverlay(): void {
    _table.hideImagePlacementOverlay.call(this);
  }

  /** 그림 배치 완료: 마우스업 시 호출 */
  private finishImagePlacement(e: MouseEvent): void {
    _table.finishImagePlacement.call(this, e);
  }

  // ─── 글상자 삽입 배치 모드 ───────────────────────────────

  /** 글상자 배치 모드 진입: 메뉴에서 호출. 마우스로 영역 지정 대기 */
  enterTextboxPlacementMode(): void {
    // 글상자는 백엔드에서 text_box(내부 문단)를 가진 도형으로 생성되어야 한다.
    // 'rectangle'을 전달하면 text_box 없는 Rectangle이 만들어져 커서 진입·타이핑·붙여넣기가 모두 실패한다(#1280).
    this.shapePlacementType = 'textbox';
    this.textboxPlacementMode = true;
    this.textboxPlacementDrag = null;
    this.container.style.cursor = 'crosshair';
  }

  /** 도형 배치 모드 진입 (도형 타입 지정) */
  enterShapePlacementMode(shapeType: string): void {
    this.shapePlacementType = shapeType;
    if (shapeType.startsWith('connector-')) {
      // 연결선: 개체 연결점 클릭→드래그→연결점 모드
      this.connectorDrawingMode = true;
      this.connectorType = shapeType;
      this.connectorStartRef = null;
      this.container.style.cursor = 'crosshair';
    } else if (shapeType === 'polygon') {
      // 다각형: 클릭-클릭-더블클릭 모드
      this.polygonDrawingMode = true;
      this.polygonPoints = [];
      this.polygonMousePos = null;
      this.container.style.cursor = 'crosshair';
    } else {
      this.textboxPlacementMode = true;
      this.textboxPlacementDrag = null;
      this.container.style.cursor = 'crosshair';
    }
  }

  /** 다각형 그리기: 꼭짓점 추가 (클릭) */
  private polygonAddPoint(clientX: number, clientY: number): void {
    this.polygonPoints.push({ x: clientX, y: clientY });
    this.updatePolygonOverlay(clientX, clientY);
  }

  /** 다각형 그리기: 마우스 이동 시 프리뷰 갱신 */
  private updatePolygonOverlay(mx: number, my: number): void {
    this.polygonMousePos = { x: mx, y: my };
    if (!this.polygonOverlay) {
      this.polygonOverlay = document.createElement('div');
      this.polygonOverlay.style.cssText =
        'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:9999;';
      document.body.appendChild(this.polygonOverlay);
    }
    const pts = this.polygonPoints;
    if (pts.length === 0) {
      this.polygonOverlay.replaceChildren();
      return;
    }

    const svg = createOverlaySvg();
    // 확정된 변
    for (let i = 0; i < pts.length - 1; i++) {
      appendOverlayLine(svg, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y);
    }
    // 마지막 점 → 마우스 위치 (프리뷰)
    const last = pts[pts.length - 1];
    appendOverlayLine(svg, last.x, last.y, mx, my, true);
    // 꼭짓점 마커
    for (const p of pts) {
      const circle = document.createElementNS(SVG_NS, 'circle');
      setSvgAttrs(circle, {
        cx: p.x,
        cy: p.y,
        r: 3,
        fill: '#fff',
        stroke: '#333',
        'stroke-width': 1,
      });
      svg.appendChild(circle);
    }
    // 크기 표시
    const allX = [...pts.map(p => p.x), mx];
    const allY = [...pts.map(p => p.y), my];
    const minX = Math.min(...allX), maxX = Math.max(...allX);
    const minY = Math.min(...allY), maxY = Math.max(...allY);
    const zoom = this.viewportManager.getZoom();
    const wMm = ((maxX - minX) / zoom * 25.4 / 96).toFixed(1);
    const hMm = ((maxY - minY) / zoom * 25.4 / 96).toFixed(1);
    const sizeLabel = createOverlayLabel(maxX + 4, maxY + 4, `${wMm} × ${hMm} mm`);

    this.polygonOverlay.replaceChildren(svg, sizeLabel);
  }

  /** 다각형 그리기: 완료 (더블클릭 또는 시작점 근접) */
  private finishPolygonDrawing(): void {
    const pts = this.polygonPoints;
    if (pts.length < 2) { this.cancelPolygonDrawing(); return; }

    // 화면 좌표 → 종이 좌표 (HWPUNIT)
    const zoom = this.viewportManager.getZoom();
    const scrollContent = this.container.querySelector('#scroll-content');
    const contentRect = scrollContent?.getBoundingClientRect();
    if (!contentRect) { this.cancelPolygonDrawing(); return; }

    // bbox 계산
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    const maxX = Math.max(...xs), maxY = Math.max(...ys);
    const wPx = (maxX - minX) / zoom;
    const hPx = (maxY - minY) / zoom;
    const wHwp = Math.round(wPx * 75);
    const hHwp = Math.round(hPx * 75);

    // 종이 좌표로 오프셋 계산
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const cX = centerX - contentRect.left;
    const cY = centerY - contentRect.top;
    const pageIdx = this.virtualScroll.getPageAtPoint(cX, cY);
    const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
    const pageDisplayWidth = this.virtualScroll.getPageWidth(pageIdx);
    const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, (scrollContent as HTMLElement).clientWidth);
    const paperX = ((cX - pageLeft) / zoom) * 75;
    const paperY = ((cY - pageOffset) / zoom) * 75;
    const horzOffset = Math.max(0, Math.round(paperX - wHwp / 2));
    const vertOffset = Math.max(0, Math.round(paperY - hHwp / 2));

    // 꼭짓점을 HWPUNIT 로컬 좌표로 변환 (bbox 기준)
    const pointsHwp = pts.map(p => ({
      x: Math.round(((p.x - minX) / zoom) * 75),
      y: Math.round(((p.y - minY) / zoom) * 75),
    }));

    // 커서 위치
    const cursorPos = this.cursor.getPosition();
    const sec = cursorPos.sectionIndex;
    const paraIdx = cursorPos.paragraphIndex;
    const charOffset = cursorPos.charOffset;

    try {
      const result = this.wasm.createShapeControl({
        sectionIdx: sec,
        paraIdx,
        charOffset,
        width: wHwp || 2250,
        height: hHwp || 2250,
        horzOffset,
        vertOffset,
        shapeType: 'polygon',
        polygonPoints: pointsHwp,
      });
      if (result.ok) {
        this.eventBus.emit('document-changed');
        this.cursor.enterPictureObjectSelectionDirect(sec, result.paraIdx, result.controlIdx, 'shape');
        this.caret.hide();
        this.selectionRenderer.clear();
        this.renderPictureObjectSelection();
        this.eventBus.emit('picture-object-selection-changed', true);
      }
    } catch (err) {
      console.warn('[InputHandler] 다각형 삽입 실패:', err);
    }

    this.cancelPolygonDrawing();
  }

  /** 다각형 그리기: 취소 */
  private cancelPolygonDrawing(): void {
    this.polygonDrawingMode = false;
    this.polygonPoints = [];
    this.polygonMousePos = null;
    if (this.polygonOverlay) {
      this.polygonOverlay.remove();
      this.polygonOverlay = null;
    }
    this.container.style.cursor = '';
  }

  /** 글상자 배치 모드 취소 */
  private cancelTextboxPlacement(): void {
    this.textboxPlacementMode = false;
    this.textboxPlacementDrag = null;
    this.hideTextboxPlacementOverlay();
    this.container.style.cursor = '';
  }

  /** 도형 배치 오버레이 표시/갱신 (도형 타입별 SVG) */
  private showTextboxPlacementOverlay(x1: number, y1: number, x2: number, y2: number, shiftKey = false): void {
    if (!this.textboxPlacementOverlay) {
      this.textboxPlacementOverlay = document.createElement('div');
      this.textboxPlacementOverlay.style.cssText =
        'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:9999;';
      document.body.appendChild(this.textboxPlacementOverlay);
    }
    const type = this.shapePlacementType;

    const zoom = this.viewportManager.getZoom();
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    const w = Math.abs(x2 - x1);
    const h = Math.abs(y2 - y1);
    // mm 크기 계산 (96dpi 기준: 1px = 25.4/96 mm)
    const wMm = (w / zoom * 25.4 / 96).toFixed(1);
    const hMm = (h / zoom * 25.4 / 96).toFixed(1);
    const sizeLabel = createOverlayLabel(left + w + 4, top + h + 4, `${wMm} × ${hMm} mm`);

    const svg = createOverlaySvg();
    let customLabel: HTMLDivElement | null = null;
    if (type === 'line') {
      let ex = x2, ey = y2;
      if (shiftKey) {
        const dx = x2 - x1, dy = y2 - y1;
        const angle = Math.atan2(dy, dx);
        const snapAngle = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
        const dist = Math.sqrt(dx * dx + dy * dy);
        ex = x1 + dist * Math.cos(snapAngle);
        ey = y1 + dist * Math.sin(snapAngle);
      }
      if (this.textboxPlacementDrag && shiftKey) {
        this.textboxPlacementDrag.currentClientX = ex;
        this.textboxPlacementDrag.currentClientY = ey;
      }
      appendOverlayLine(svg, x1, y1, ex, ey, true);
      // 직선: 길이 표시
      const lenPx = Math.hypot(ex - x1, ey - y1);
      const lenMm = (lenPx / zoom * 25.4 / 96).toFixed(1);
      const mx = (x1 + ex) / 2, my = (y1 + ey) / 2;
      customLabel = createOverlayLabel(mx + 8, my + 8, `${lenMm} mm`);
    } else if (type === 'ellipse') {
      const cx = left + w / 2, cy = top + h / 2;
      const ellipse = document.createElementNS(SVG_NS, 'ellipse');
      setSvgAttrs(ellipse, {
        cx,
        cy,
        rx: w / 2,
        ry: h / 2,
        fill: 'rgba(0,0,0,0.05)',
        stroke: '#333',
        'stroke-width': 2,
        'stroke-dasharray': '6,3',
      });
      svg.appendChild(ellipse);
    } else if (type === 'arc') {
      // 호: 사각형에 내접하는 타원의 1/4 호
      // 우상 사분면: 상단 중앙 → 우측 중앙
      const rx = w / 2, ry = h / 2;
      if (rx > 1 && ry > 1) {
        const cx = left + w / 2, cy = top + h / 2;
        // 시작: 상단 중앙 (cx, top), 끝: 우측 중앙 (left+w, cy)
        const path = document.createElementNS(SVG_NS, 'path');
        setSvgAttrs(path, {
          d: `M ${cx} ${top} A ${rx} ${ry} 0 0 1 ${left + w} ${cy}`,
          fill: 'none',
          stroke: '#333',
          'stroke-width': 2,
          'stroke-dasharray': '6,3',
        });
        svg.appendChild(path);
        // 보조선: 내접 사각형
        const guide = document.createElementNS(SVG_NS, 'rect');
        setSvgAttrs(guide, {
          x: left,
          y: top,
          width: w,
          height: h,
          fill: 'none',
          stroke: '#ccc',
          'stroke-width': 1,
          'stroke-dasharray': '3,3',
        });
        svg.appendChild(guide);
      }
    } else if (type === 'polygon') {
      // 다각형: 삼각형 프리뷰
      const tx = left + w / 2, ty = top;
      const polygon = document.createElementNS(SVG_NS, 'polygon');
      setSvgAttrs(polygon, {
        points: `${tx},${ty} ${left + w},${top + h} ${left},${top + h}`,
        fill: 'rgba(0,0,0,0.05)',
        stroke: '#333',
        'stroke-width': 2,
        'stroke-dasharray': '6,3',
      });
      svg.appendChild(polygon);
    } else {
      // rectangle / textbox
      const rect = document.createElementNS(SVG_NS, 'rect');
      setSvgAttrs(rect, {
        x: left,
        y: top,
        width: w,
        height: h,
        fill: 'rgba(0,0,0,0.05)',
        stroke: '#333',
        'stroke-width': 2,
        'stroke-dasharray': '6,3',
      });
      svg.appendChild(rect);
    }

    const label = customLabel || (w > 5 || h > 5 ? sizeLabel : null);
    this.textboxPlacementOverlay.replaceChildren(...(label ? [svg, label] : [svg]));
  }

  /** 도형 배치 오버레이 제거 */
  private hideTextboxPlacementOverlay(): void {
    if (this.textboxPlacementOverlay) {
      this.textboxPlacementOverlay.remove();
      this.textboxPlacementOverlay = null;
    }
  }

  /** 글상자 배치 완료: 마우스업 시 호출 */
  private finishTextboxPlacement(e: MouseEvent): void {
    const drag = this.textboxPlacementDrag;
    if (!drag) { this.cancelTextboxPlacement(); return; }

    this.hideTextboxPlacementOverlay();

    // 커서 위치에 도형 컨트롤 삽입 (한컴 동작: 커서 위치에 인라인 컨트롤 배치)
    const cursorPos = this.cursor.getPosition();
    const hit = {
      sectionIndex: cursorPos.sectionIndex,
      paragraphIndex: cursorPos.paragraphIndex,
      charOffset: cursorPos.charOffset,
    };
    if (hit.sectionIndex === undefined) { this.cancelTextboxPlacement(); return; }

    const sec = hit.sectionIndex;
    const paraIdx = hit.paragraphIndex;
    const charOffset = hit.charOffset;

    // 크기 결정
    const zoom = this.viewportManager.getZoom();
    let wPx: number, hPx: number;
    if (drag.isDragging) {
      wPx = Math.abs(drag.currentClientX - drag.startClientX) / zoom;
      hPx = Math.abs(drag.currentClientY - drag.startClientY) / zoom;
      const isLineType = this.shapePlacementType === 'line' || this.shapePlacementType.startsWith('connector-');
      if (!isLineType) {
        if (wPx < 10) wPx = 10;
        if (hPx < 10) hPx = 10;
      }
    } else {
      // 클릭만 한 경우
      const mm30 = 30 * 96 / 25.4; // ≈113.4 px
      if (this.shapePlacementType === 'line' || this.shapePlacementType.startsWith('connector-')) {
        wPx = mm30; hPx = 0; // 수평 직선/연결선
      } else {
        wPx = mm30; hPx = mm30;
      }
    }

    // px → HWPUNIT (1px = 75 HWPUNIT at 96 DPI)
    let wHwp = Math.round(wPx * 75);
    let hHwp = Math.round(hPx * 75);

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

    // 도형 위치 계산 (종이 기준 오프셋, HWPUNIT)
    // [Task #1280 v2] 글상자도 floating(InFrontOfText)으로 삽입하므로 종이 기준 오프셋을
    //   계산한다(기존 사각형 등과 동일 경로). 수정 전엔 글상자만 인라인이라 offset=0 으로 스킵했다.
    let horzOffset = 0;
    let vertOffset = 0;
    {
      // 드래그 영역 중심점의 화면 좌표
      const centerX = (drag.startClientX + drag.currentClientX) / 2;
      const centerY = (drag.startClientY + drag.currentClientY) / 2;
      // 화면 좌표 → 종이 좌표 (px, 줌 보정 전)
      const scrollContent = this.container.querySelector('#scroll-content');
      if (scrollContent) {
        const contentRect = scrollContent.getBoundingClientRect();
        const cX = centerX - contentRect.left;
        const cY = centerY - contentRect.top;
        const pageIdx = this.virtualScroll.getPageAtPoint(cX, cY);
        const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
        const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, scrollContent.clientWidth);
        // 종이 좌표 (px → HWPUNIT)
        const paperX = ((cX - pageLeft) / zoom) * 75;
        const paperY = ((cY - pageOffset) / zoom) * 75;
        // 도형 좌상단 = 중심점 - 반폭/반높이
        horzOffset = Math.max(0, Math.round(paperX - wHwp / 2));
        vertOffset = Math.max(0, Math.round(paperY - hHwp / 2));
      }
    }

    // 직선 방향 결정: 드래그 시작→끝의 X/Y 방향
    let lineFlipX = false;
    let lineFlipY = false;
    if ((this.shapePlacementType === 'line' || this.shapePlacementType.startsWith('connector-')) && drag.isDragging) {
      lineFlipX = drag.currentClientX < drag.startClientX;
      lineFlipY = drag.currentClientY < drag.startClientY;
    }

    // WASM 호출로 도형 생성
    try {
      // [Task #1280 v2] 삽입 글상자는 한컴 정답값 floating(treat_as_char=false) + 글앞으로
      //   (InFrontOfText)로 생성한다. 그래야 글상자 위 어울림(Square) 이미지가 글상자 뒤로 가고
      //   (plane 3>2), 로드된 기존 글상자(이미 floating)와도 정합한다.
      const isTextbox = this.shapePlacementType === 'textbox';
      const result = this.wasm.createShapeControl({
        sectionIdx: sec,
        paraIdx,
        charOffset,
        width: wHwp,
        height: hHwp,
        horzOffset,
        vertOffset,
        shapeType: this.shapePlacementType,
        lineFlipX,
        lineFlipY,
        ...(isTextbox ? { treatAsChar: false, textWrap: 'InFrontOfText' } : {}),
      });
      if (result.ok) {
        this.eventBus.emit('document-changed');
        // 생성된 도형을 선택 상태로 진입
        const selType = (this.shapePlacementType === 'line' || this.shapePlacementType.startsWith('connector-')) ? 'line' : 'shape';
        this.cursor.enterPictureObjectSelectionDirect(sec, result.paraIdx, result.controlIdx, selType);
        this.caret.hide();
        this.selectionRenderer.clear();
        this.renderPictureObjectSelection();
        this.eventBus.emit('picture-object-selection-changed', true);
      }
    } catch (err) {
      console.warn('[InputHandler] 글상자 삽입 실패:', err);
    }

    // 모드 종료
    this.textboxPlacementMode = false;
    this.textboxPlacementDrag = null;
    this.container.style.cursor = '';
  }

  /** 표 객체 선택 모드에서 방향키로 표 위치 이동 */
  private moveSelectedTable(key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
    _table.moveSelectedTable.call(this, key);
  }

  /** 그림 객체 선택 모드에서 방향키로 그림 위치 이동 */
  private moveSelectedPicture(key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
    _table.moveSelectedPicture.call(this, key);
  }

  /** 그림 객체 선택 모드에서 Shift+방향키로 개체 크기 조절 (#1231) */
  private resizeSelectedPicture(key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
    _picture.resizeSelectedPicture.call(this, key);
  }

  /** 마우스 드래그로 표 이동 — 드래그 중 갱신 */
  private updateMoveDrag(e: MouseEvent): void {
    _table.updateMoveDrag.call(this, e);
  }

  /** 마우스 드래그로 표 이동 — 드래그 종료 */
  private finishMoveDrag(): void {
    _table.finishMoveDrag.call(this);
  }

  /** 셀 선택 모드에서 Ctrl+방향키로 셀 크기 조절 */
  private resizeCellByKeyboard(key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
    _table.resizeCellByKeyboard.call(this, key);
  }

  private resizeTableProportional(key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
    _table.resizeTableProportional.call(this, key);
  }

  /** 마우스 버튼 놓기: 드래그 선택 종료 */
  private onMouseUp(_e: MouseEvent): void {
    _mouse.onMouseUp.call(this, _e);
  }

  /** [Task #2759] 직선 끝점 드래그 종료 — 끝점 이동을 Undo 히스토리에 기록 */
  private finishLineEndpointDrag(): void {
    _mouse.finishLineEndpointDrag.call(this);
  }

  /** 마우스 이벤트에서 hitTest 결과를 반환한다 */
  private hitTestFromEvent(e: MouseEvent): DocumentPosition | null {
    return this.hitTestFromClientPoint(e.clientX, e.clientY);
  }

  /** 화면 좌표에서 hitTest 결과를 반환한다 */
  private hitTestFromClientPoint(clientX: number, clientY: number): DocumentPosition | null {
    const pagePoint = this.pagePointFromClientPoint(clientX, clientY);
    if (!pagePoint) return null;
    try {
      return this.wasm.hitTest(pagePoint.pageIdx, pagePoint.pageX, pagePoint.pageY);
    } catch {
      return null;
    }
  }

  private pagePointFromClientPoint(clientX: number, clientY: number): PagePoint | null {
    const zoom = this.viewportManager.getZoom();
    const scrollContent = this.container.querySelector('#scroll-content');
    if (!scrollContent) return null;
    const contentRect = scrollContent.getBoundingClientRect();
    // [Task #661 + #685+#689 통합] PR #718 영역 의 clientX/Y parameter 영역 +
    // PR #693 영역 의 getPageAtPoint (그리드 모드 click 좌표 정합) 보존.
    const contentX = clientX - contentRect.left;
    const contentY = clientY - contentRect.top;
    const pageIdx = this.virtualScroll.getPageAtPoint(contentX, contentY);
    const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
    const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, scrollContent.clientWidth);
    const pageX = (contentX - pageLeft) / zoom;
    const pageY = (contentY - pageOffset) / zoom;
    return { pageIdx, pageX, pageY };
  }

  private getPageInfoForDrop(pageIdx: number): PageInfo | null {
    try {
      return this.wasm.getPageInfo(pageIdx);
    } catch {
      return null;
    }
  }

  /** 화면 좌표에서 각주/미주 내부 hitTest 결과를 반환한다. */
  private footnoteHitTestFromClientPoint(clientX: number, clientY: number): {
    pageIdx: number;
    hit: {
      hit: boolean;
      fnParaIndex?: number;
      charOffset?: number;
      footnoteIndex?: number;
      cursorRect?: { pageIndex: number; x: number; y: number; height: number };
    };
  } | null {
    const zoom = this.viewportManager.getZoom();
    const scrollContent = this.container.querySelector('#scroll-content');
    if (!scrollContent) return null;
    const contentRect = scrollContent.getBoundingClientRect();
    const contentX = clientX - contentRect.left;
    const contentY = clientY - contentRect.top;
    const pageIdx = this.virtualScroll.getPageAtPoint(contentX, contentY);
    const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
    const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, scrollContent.clientWidth);
    const pageX = (contentX - pageLeft) / zoom;
    const pageY = (contentY - pageOffset) / zoom;
    try {
      return { pageIdx, hit: this.wasm.hitTestInFootnote(pageIdx, pageX, pageY) };
    } catch {
      return null;
    }
  }

  /** 화면 좌표에서 현재 머리말/꼬리말 내부 hitTest 결과를 반환한다. */
  private headerFooterHitTestFromClientPoint(clientX: number, clientY: number): {
    pageIdx: number;
    hit: {
      hit: boolean;
      sectionIndex?: number;
      applyTo?: number;
      paraIndex?: number;
      charOffset?: number;
      cursorRect?: { pageIndex: number; x: number; y: number; height: number };
    };
  } | null {
    if (!this.cursor.isInHeaderFooter()) return null;
    const pagePoint = this.pagePointFromClientPoint(clientX, clientY);
    if (!pagePoint) return null;
    try {
      return {
        pageIdx: pagePoint.pageIdx,
        hit: this.wasm.hitTestInHeaderFooterTarget(
          pagePoint.pageIdx,
          this.cursor.hfSectionIdx,
          this.cursor.headerFooterMode === 'header',
          this.cursor.hfApplyTo,
          pagePoint.pageX,
          pagePoint.pageY,
        ),
      };
    } catch {
      return null;
    }
  }

  /** 텍스트 선택 드래그를 시작한다 */
  private startTextSelectionDrag(e: MouseEvent): void {
    this.isDragging = true;
    this.unitSelection = null;
    this.dragLastClientX = e.clientX;
    this.dragLastClientY = e.clientY;
    document.addEventListener('mousemove', this.onMouseMoveBound);
  }

  /** 텍스트 선택 드래그 포인터 좌표를 갱신한다 */
  private updateTextSelectionDragPointer(e: MouseEvent): void {
    this.dragLastClientX = e.clientX;
    this.dragLastClientY = e.clientY;
    this.updateTextSelectionDragAutoScroll();
  }

  /** 마지막 포인터 좌표 기준으로 드래그 선택 focus를 갱신한다 */
  private updateTextSelectionDragFromPointer(): void {
    if (!this.isDragging) return;

    if (this.cursor.isInHeaderFooter()) {
      const hfHit = this.headerFooterHitTestFromClientPoint(
        this.dragLastClientX,
        this.dragLastClientY,
      );
      if (
        hfHit?.hit.hit
        && hfHit.hit.sectionIndex === this.cursor.hfSectionIdx
        && hfHit.hit.applyTo === this.cursor.hfApplyTo
        && hfHit.hit.paraIndex !== undefined
        && hfHit.hit.charOffset !== undefined
      ) {
        this.cursor.setHfCursorPosition(
          hfHit.hit.paraIndex,
          hfHit.hit.charOffset,
        );
        this.updateCaretDuringDrag();
      }
      return;
    }

    if (this.cursor.isInFootnote()) {
      const fnHit = this.footnoteHitTestFromClientPoint(this.dragLastClientX, this.dragLastClientY);
      if (
        fnHit?.hit.hit &&
        fnHit.hit.footnoteIndex === this.cursor.fnFootnoteIndex &&
        fnHit.hit.fnParaIndex !== undefined &&
        fnHit.hit.charOffset !== undefined
      ) {
        this.cursor.setFnCursorPosition(fnHit.hit.fnParaIndex, fnHit.hit.charOffset);
        this.updateCaretDuringDrag();
      }
      return;
    }

    const hit = this.hitTestFromClientPoint(this.dragLastClientX, this.dragLastClientY);
    if (hit && hit.paragraphIndex < 0xFFFFFF00) {
      // [Issue #669] 셀 내부 드래그: anchor와 같은 셀 컨텍스트인 경우만 커서 이동.
      // 셀↔본문 혼합은 선택 렌더링 불가이므로 무시 (셀 내 선택 유지).
      const sel = this.cursor.getSelection();
      if (sel) {
        const anchorInCell = sel.anchor.parentParaIndex !== undefined;
        const hitInSameCell = anchorInCell &&
          hit.parentParaIndex === sel.anchor.parentParaIndex &&
          hit.controlIndex === sel.anchor.controlIndex &&
          hit.cellIndex === sel.anchor.cellIndex;
        if (anchorInCell && !hitInSameCell) {
          return;
        }
        // [hwpx-cowork] 2026-12-15 본문에서 시작한 드래그가 표·글상자 위를 지나갈 때 셀 안으로 들어가면
        // 본문↔셀 혼합 선택이 되어 강조가 사라지고 삭제도 실패한다. 소유 본문 문단의 앞/끝 자리로 승격한다.
        if (!anchorInCell && hit.parentParaIndex !== undefined) {
          const sec = hit.sectionIndex;
          const ppi = hit.parentParaIndex;
          const anchorRect = sel.anchor.cursorRect;
          const hitRect = hit.cursorRect;
          const beforeAnchorOnSamePara = Boolean(
            sec === sel.anchor.sectionIndex && ppi === sel.anchor.paragraphIndex && anchorRect && hitRect
            && (hitRect.pageIndex < anchorRect.pageIndex
              || (hitRect.pageIndex === anchorRect.pageIndex
                && (hitRect.y + hitRect.height < anchorRect.y
                  || (Math.abs(hitRect.y - anchorRect.y) < Math.max(hitRect.height, anchorRect.height) && hitRect.x < anchorRect.x)))),
          );
          const draggingBackward = sec < sel.anchor.sectionIndex
            || (sec === sel.anchor.sectionIndex && ppi < sel.anchor.paragraphIndex)
            || beforeAnchorOnSamePara;
          const bodyLen = typeof (this.wasm as any).getLogicalLength === 'function'
            ? (this.wasm as any).getLogicalLength(sec, ppi)
            : this.wasm.getParagraphLength(sec, ppi);
          const bodyPos: DocumentPosition = {
            sectionIndex: sec,
            paragraphIndex: ppi,
            charOffset: draggingBackward ? 0 : bodyLen,
          };
          if (draggingBackward) {
            const lead = this.cursor.leadingCodeGap?.(bodyPos, false);
            if (typeof lead === 'number') bodyPos.codeGap = lead;
          }
          this.cursor.moveTo(bodyPos);
          if (this.unitSelection) this.cursor.extendUnitSelection(this.unitSelection);
          this.updateCaretDuringDrag();
          return;
        }
      }
      this.cursor.moveToHit(hit);
      if (this.unitSelection) this.cursor.extendUnitSelection(this.unitSelection); // [hwpx-cowork] 2026-12-29
      this.updateCaretDuringDrag();
    }
  }

  /** 텍스트 선택 드래그를 종료한다 */
  private stopTextSelectionDrag(): void {
    this.isDragging = false;
    this.unitSelection = null;
    this.cellSelectionDragCandidate = null;
    document.removeEventListener('mousemove', this.onMouseMoveBound);
    this.stopTextSelectionDragAutoScroll();
  }

  private getTextSelectionDragScrollDeltaY(): number {
    const rect = this.container.getBoundingClientRect();
    const topEdge = rect.top + DRAG_SCROLL_EDGE_PX;
    const bottomEdge = rect.top + this.container.clientHeight - DRAG_SCROLL_EDGE_PX;
    const clientY = this.dragLastClientY;

    if (clientY < topEdge) {
      return -this.scaleTextSelectionDragScrollStep(topEdge - clientY);
    }
    if (clientY > bottomEdge) {
      return this.scaleTextSelectionDragScrollStep(clientY - bottomEdge);
    }
    return 0;
  }

  private scaleTextSelectionDragScrollStep(distance: number): number {
    const ratio = Math.min(1, Math.max(0, distance / DRAG_SCROLL_EDGE_PX));
    return Math.round(DRAG_SCROLL_MIN_STEP_PX + (DRAG_SCROLL_MAX_STEP_PX - DRAG_SCROLL_MIN_STEP_PX) * ratio);
  }

  private updateTextSelectionDragAutoScroll(): void {
    if (!this.isDragging) {
      this.stopTextSelectionDragAutoScroll();
      return;
    }
    if (this.getTextSelectionDragScrollDeltaY() === 0) {
      this.stopTextSelectionDragAutoScroll();
      return;
    }
    if (!this.dragAutoScrollRafId) {
      this.dragAutoScrollRafId = requestAnimationFrame(() => this.runTextSelectionDragAutoScroll());
    }
  }

  private runTextSelectionDragAutoScroll(): void {
    this.dragAutoScrollRafId = 0;
    if (!this.isDragging) return;

    const deltaY = this.getTextSelectionDragScrollDeltaY();
    if (deltaY === 0) return;

    const before = this.container.scrollTop;
    const maxScrollTop = Math.max(0, this.container.scrollHeight - this.container.clientHeight);
    this.container.scrollTop = Math.max(0, Math.min(maxScrollTop, before + deltaY));

    if (this.container.scrollTop === before) return;

    this.updateTextSelectionDragFromPointer();
    this.dragAutoScrollRafId = requestAnimationFrame(() => this.runTextSelectionDragAutoScroll());
  }

  private stopTextSelectionDragAutoScroll(): void {
    if (this.dragAutoScrollRafId) {
      cancelAnimationFrame(this.dragAutoScrollRafId);
      this.dragAutoScrollRafId = 0;
    }
  }

  /** 클릭 좌표가 표 외곽 경계선 위인지 판별한다 (페이지 좌표 기준) */
  private isTableBorderClick(
    pageIdx: number,
    pageX: number, pageY: number,
    sec: number, ppi: number, ci: number,
  ): boolean {
    try {
      const bbox = this.wasm.getTableBBoxAtPage(sec, ppi, ci, pageIdx);
      return isPointNearBoxBorder(pageX, pageY, bbox, this.viewportManager.getZoom());
    } catch {
      return false;
    }
  }

  /**
   * [#7442] 클릭 좌표가 중첩 표 외곽 경계선 위인지 판별한다 (페이지 좌표 기준).
   * `cellPath`(깊이 ≥2)가 가리키는 안쪽 표의 칸 bbox 합집합에 같은 테두리
   * 임계값을 적용한다 — 평면 `getTableBBoxAtPage` 는 최외곽 표만 돌려줘
   * 안쪽 표 외곽을 못 잡는다.
   */
  private isNestedTableBorderClick(
    pageIdx: number,
    pageX: number, pageY: number,
    sec: number, ppi: number,
    cellPath: { controlIndex: number; cellIndex: number; cellParaIndex: number }[],
  ): boolean {
    try {
      const bboxes = this.wasm.getTableCellBboxesByPath(sec, ppi, JSON.stringify(cellPath));
      const cells = bboxes.filter((b: { pageIndex: number }) => b.pageIndex === pageIdx);
      if (cells.length === 0) return false;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const c of cells) {
        minX = Math.min(minX, c.x);
        minY = Math.min(minY, c.y);
        maxX = Math.max(maxX, c.x + c.w);
        maxY = Math.max(maxY, c.y + c.h);
      }
      return isPointNearBoxBorder(pageX, pageY, { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
        this.viewportManager.getZoom());
    } catch {
      return false;
    }
  }

  /** [Task #919] 클릭 좌표가 (sec, ppi, ci) 글상자의 외곽 경계선 위인지 판정.
   *  isShapeBorderClick(picture 모듈) 의 sec/ppi/ci 변형 — getShapeBBox API 사용
   *  tolerance 5px 한컴 정합 (Native bbox + 5px 안). */
  isShapeBorderClickByRef(
    pageX: number, pageY: number,
    sec: number, ppi: number, ci: number,
  ): boolean {
    try {
      const bbox = this.wasm.getShapeBBox(sec, ppi, ci);
      const tolerance = 5;
      const nearLeft = Math.abs(pageX - bbox.x) <= tolerance;
      const nearRight = Math.abs(pageX - (bbox.x + bbox.width)) <= tolerance;
      const nearTop = Math.abs(pageY - bbox.y) <= tolerance;
      const nearBottom = Math.abs(pageY - (bbox.y + bbox.height)) <= tolerance;
      const inVertRange = pageY >= bbox.y - tolerance && pageY <= bbox.y + bbox.height + tolerance;
      const inHorzRange = pageX >= bbox.x - tolerance && pageX <= bbox.x + bbox.width + tolerance;
      return (nearLeft && inVertRange) || (nearRight && inVertRange) ||
             (nearTop && inHorzRange) || (nearBottom && inHorzRange);
    } catch {
      return false;
    }
  }

  /** [Task #919] 클릭 좌표 근처에 글상자가 있는지 확인 (글상자 바깥에서 외곽 근처 클릭) */
  findShapeByOuterClick(
    pageX: number, pageY: number,
    sec: number, paragraphIndex: number,
  ): { sec: number; ppi: number; ci: number } | null {
    // 현재 문단 및 인접 문단 (±2) 검사 — findTableByOuterClick 동일 패턴
    for (let offset = 0; offset <= 2; offset++) {
      const candidates = offset === 0
        ? [paragraphIndex]
        : [paragraphIndex - offset, paragraphIndex + offset];
      for (const ppi of candidates) {
        if (ppi < 0) continue;
        // Shape 컨트롤은 paragraph 의 어느 위치든 있을 수 있으므로 0..N 시도
        for (let ci = 0; ci < 10; ci++) {
          if (this.isShapeBorderClickByRef(pageX, pageY, sec, ppi, ci)) {
            return { sec, ppi, ci };
          }
        }
      }
    }
    return null;
  }

  /**
   * 클릭 좌표 근처에 표가 있는지 확인한다 (표 바깥에서 클릭한 경우).
   * 페이지 레이아웃의 실제 표 컨트롤 인덱스를 우선 사용하고, 보조로 주변 문단을 검사한다.
   */
  private findTableByOuterClick(
    pageIdx: number,
    pageX: number, pageY: number,
    sec: number, paragraphIndex: number,
  ): { sec: number; ppi: number; ci: number } | null {
    try {
      const layout = { controls: this.wasm.getPageControlLayout(pageIdx).controls.filter(isBodyControl) };
      const isNearBorder = (x: number, y: number, w: number, h: number): boolean => {
        return isPointNearBoxBorder(pageX, pageY, { x, y, width: w, height: h }, this.viewportManager.getZoom());
      };

      for (const item of layout.controls) {
        if (item.type !== 'table') continue;
        if (item.paraIdx === undefined || item.controlIdx === undefined) continue;
        if ((item.secIdx ?? sec) !== sec) continue;
        if (Math.abs(item.paraIdx - paragraphIndex) > 2) continue;
        if (isNearBorder(item.x, item.y, item.w, item.h)) {
          return { sec: item.secIdx ?? sec, ppi: item.paraIdx, ci: item.controlIdx };
        }
      }
    } catch { /* 레이아웃 조회 실패 시 주변 문단 스캔으로 보조 */ }

    // 현재 문단 및 인접 문단 (±2) 검사. 컨트롤 인덱스는 0 고정이 아니므로 일부 범위를 시도한다.
    for (let offset = 0; offset <= 2; offset++) {
      const candidates = offset === 0
        ? [paragraphIndex]
        : [paragraphIndex - offset, paragraphIndex + offset];
      for (const ppi of candidates) {
        if (ppi < 0) continue;
        for (let ci = 0; ci < 10; ci++) {
          if (this.isTableBorderClick(pageIdx, pageX, pageY, sec, ppi, ci)) {
            return { sec, ppi, ci };
          }
        }
      }
    }
    return null;
  }

  /** 표 객체 선택 상태 컨텍스트 메뉴 항목 */
  private getTableObjectContextMenuItems(): ContextMenuItem[] {
    return [
      { type: 'command', commandId: 'edit:cut' },
      { type: 'command', commandId: 'edit:copy' },
      { type: 'command', commandId: 'edit:paste' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:caption-toggle', label: '캡션 넣기(A)' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:cell-props', label: '표 속성...' },
      { type: 'separator' },
      // 표 나누기는 커서 행이 분할 기준이라 셀 내부 메뉴에만 둔다 —
      // 객체 선택 상태에는 기준 행이 없다.
      { type: 'command', commandId: 'table:attach', label: '표 붙이기' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:delete' },
    ];
  }

  /** [#4694] 선택된 ole 이 데이터 편집 가능한 차트로 해석되는가 — 우클릭당 1회 열거. */
  private isChartDataEditable(ref: SelectedOleRefLike): boolean {
    try {
      const target = chartTargetFromSelection(ref);
      return target !== null && matchChartRef(this.wasm.listCharts(), target) !== null;
    } catch {
      return false;
    }
  }

  /** 그림 객체 선택 컨텍스트 메뉴 항목 */
  private getPictureObjectContextMenuItems(): ContextMenuItem[] {
    const ref = this.cursor.getSelectedPictureRef();

    // 다중 선택: 개체 묶기 메뉴
    if (this.cursor.isMultiPictureSelection()) {
      return [
        { type: 'command', commandId: 'insert:group-shapes', label: '개체 묶기(G)' },
        { type: 'separator' },
        // [hwpx-cowork] 한/글 2022 맞춤·간격·크기(기준 = 마지막에 고른 개체)
        { type: 'command', commandId: 'object:align-left', label: '왼쪽 맞춤' },
        { type: 'command', commandId: 'object:align-center', label: '가운데 맞춤' },
        { type: 'command', commandId: 'object:align-right', label: '오른쪽 맞춤' },
        { type: 'command', commandId: 'object:align-top', label: '위쪽 맞춤' },
        { type: 'command', commandId: 'object:align-middle', label: '중간 맞춤' },
        { type: 'command', commandId: 'object:align-bottom', label: '아래쪽 맞춤' },
        { type: 'command', commandId: 'object:space-horz', label: '가로 간격을 동일하게' },
        { type: 'command', commandId: 'object:space-vert', label: '세로 간격을 동일하게' },
        { type: 'command', commandId: 'object:same-width', label: '너비를 같게' },
        { type: 'command', commandId: 'object:same-height', label: '높이를 같게' },
        { type: 'command', commandId: 'object:same-size', label: '너비 및 높이를 같게' },
        { type: 'separator' },
        { type: 'command', commandId: 'insert:picture-delete', label: '지우기(D)' },
      ];
    }

    const items: ContextMenuItem[] = [
      { type: 'command', commandId: 'edit:cut' },
      { type: 'command', commandId: 'edit:copy' },
      { type: 'command', commandId: 'edit:paste' },
      { type: 'separator' },
    ];
    // native 수식과 레거시 hwpeq5 OLE 모두 편집기로 연다. 후자는 클릭 시 native
    // equation으로 변환되며, 다른 OLE은 코어가 명시적 오류로 거부한다.
    if (ref?.type === 'equation' || ref?.type === 'ole') {
      items.push(
        {
          type: 'command',
          commandId: 'insert:equation-edit',
          label: ref.type === 'ole' ? '수식으로 변환하여 편집...' : '수식 편집...',
        },
        { type: 'separator' },
      );
    }
    // [#4694] 차트(ole) 객체: 열거·대조가 성공하는 선택에만 데이터 편집 항목을 노출한다.
    if (ref?.type === 'ole' && this.isChartDataEditable(ref)) {
      items.push(
        { type: 'command', commandId: 'insert:chart-data-edit', label: '차트 데이터 편집...' },
        // [hwpx-cowork] 한/글 2022 차트 영역 메뉴(차트 영역) — 차트 종류 변경·차트 구성 추가·줄/칸 전환
        { type: 'command', commandId: 'chart:change-type', label: '차트 종류 변경...' },
        { type: 'command', commandId: 'chart:items', label: '차트 구성 추가...' },
        { type: 'command', commandId: 'chart:switch-row-col', label: '줄/칸 전환' },
        { type: 'separator' },
      );
    }
    items.push(
      { type: 'command', commandId: 'insert:arrange-front', label: '맨 앞으로' },
      { type: 'command', commandId: 'insert:arrange-forward', label: '앞으로' },
      { type: 'command', commandId: 'insert:arrange-backward', label: '뒤로' },
      { type: 'command', commandId: 'insert:arrange-back', label: '맨 뒤로' },
      // [hwpx-cowork] 한/글 2022 빠른 메뉴(그리기 개체·그림) — 배치·개체 모양·보호
      { type: 'command', commandId: 'object:in-front-of-text', label: '글 앞으로' },
      { type: 'command', commandId: 'object:behind-text', label: '글 뒤로' },
      { type: 'separator' },
      { type: 'command', commandId: 'object:copy-format', label: '개체 모양 복사' },
      { type: 'command', commandId: 'object:paste-format', label: '개체 모양 붙이기' },
      ...(ref?.type === 'image' ? [
        { type: 'command' as const, commandId: 'object:picture-change', label: '그림 바꾸기...' },
        { type: 'command' as const, commandId: 'object:picture-effects', label: '그림 효과...' },
        { type: 'command' as const, commandId: 'object:picture-save', label: '삽입 그림 저장하기' },
        // [hwpx-cowork] 2026-12-03 한/글 빠른 메뉴 그림 > 하이퍼링크
        { type: 'command' as const, commandId: 'object:picture-hyperlink', label: '하이퍼링크...' },
      ] : []),
      { type: 'command', commandId: 'object:lock', label: '개체 보호하기' },
      { type: 'separator' },
    );
    // 그룹 개체: 개체 풀기
    if (ref?.type === 'group') {
      items.push(
        { type: 'command', commandId: 'insert:ungroup-shapes', label: '개체 풀기(U)' },
        { type: 'separator' },
      );
    }
    // 그림/도형 객체: 캡션 넣기
    if (ref?.type === 'image' || ref?.type === 'shape') {
      items.push(
        { type: 'command', commandId: 'insert:caption-toggle', label: '캡션 넣기(A)' },
      );
    }
    items.push(
      { type: 'command', commandId: 'insert:picture-props', label: '개체 속성(P)...' },
      { type: 'separator' },
      { type: 'command', commandId: 'insert:picture-delete', label: '지우기(D)' },
    );
    return items;
  }

  /** 표 셀 내부 컨텍스트 메뉴 항목 */
  private getTableContextMenuItems(): ContextMenuItem[] {
    return [
      { type: 'command', commandId: 'edit:cut' },
      { type: 'command', commandId: 'edit:copy' },
      { type: 'command', commandId: 'edit:paste' },
      { type: 'command', commandId: 'edit:format-copy' },
      { type: 'command', commandId: 'edit:format-paste' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:cell-props', label: '셀 속성...' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:insert-row-col' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:delete-row-col' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:cell-height-equal' },
      { type: 'command', commandId: 'table:cell-width-equal' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:cell-merge' },
      { type: 'command', commandId: 'table:cell-split' },
      { type: 'command', commandId: 'table:transpose-copy' },
      { type: 'command', commandId: 'table:transpose-paste' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:border-each', label: '셀 테두리/배경 - 각 셀마다 적용(E)...' },
      { type: 'command', commandId: 'table:border-one', label: '셀 테두리/배경 - 하나의 셀처럼 적용(Z)...' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:caption-toggle', label: '캡션 넣기(A)' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:formula', label: '계산식(F)...' },
      { type: 'separator' },
      { type: 'command', commandId: 'table:split', label: '표 나누기' },
      { type: 'command', commandId: 'table:attach', label: '표 붙이기' },
      { type: 'command', commandId: 'table:delete' },
    ];
  }

  /** 일반 컨텍스트 메뉴 항목 */
  private getDefaultContextMenuItems(): ContextMenuItem[] {
    return [
      { type: 'command', commandId: 'edit:cut' },
      { type: 'command', commandId: 'edit:copy' },
      { type: 'command', commandId: 'edit:paste' },
      { type: 'command', commandId: 'edit:format-copy' },
      { type: 'command', commandId: 'edit:format-paste' },
      { type: 'command', commandId: 'table:transpose-paste' },
      { type: 'separator' },
      { type: 'command', commandId: 'format:char-shape', label: '글자 모양' },
      { type: 'command', commandId: 'format:para-shape', label: '문단 모양' },
      { type: 'separator' },
      { type: 'command', commandId: 'format:para-num-shape', label: '문단 번호 모양(N)...' },
      // [hwpx-cowork] 2026-12-03 캡션 안이면 한/글 캡션 빠른 메뉴의 '캡션 번호 넣기'
      ...(captionNumberTarget(this.wasm, this.cursor.getPosition())
        ? [{ type: 'separator' as const }, { type: 'command' as const, commandId: 'insert:caption-number', label: '캡션 번호 넣기' },
          // [hwpx-cowork] 2026-12-03 같은 빠른 메뉴의 '캡션 없음'(DetachCaption — command/commands/menu-gaps.ts)
          { type: 'command' as const, commandId: 'insert:caption-detach', label: '캡션 없음' }]
        : []),
    ];
  }

  /** 특수 키 처리 (Backspace, Enter, 화살표, Ctrl+Z/Y) */
  private onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && this.cancelObjectDragPreview()) {
      e.preventDefault();
      return;
    }
    _keyboard.onKeyDown.call(this, e);
  }

  /**
   * PgUp/PgDn·Home/End 를 포커스 주인과 무관하게 편집기 경로로 처리한다.
   *
   * 편집기 textarea 가 포커스를 잃으면(툴바 버튼·서식 콤보) keydown 이 오지 않아 이
   * 키들이 통째로 무동작이 된다. 전역 폴백(main.ts)이 그때 keydown 을 그대로 넘기는
   * 진입점이다 — 분기 로직을 복제하지 않고 같은 경로를 태워 동작을 하나로 유지한다.
   */
  handleDocumentNavigationKey(e: KeyboardEvent): void {
    if (!this.active) return;
    _keyboard.onKeyDown.call(this, e);
  }

  /** Ctrl/Meta 단축키 처리 */
  private handleCtrlKey(e: KeyboardEvent): void {
    _keyboard.handleCtrlKey.call(this, e);
  }

  /** Ctrl+A: 전체 선택 */
  private handleSelectAll(): void {
    _keyboard.handleSelectAll.call(this);
  }

  // ─── 클립보드 이벤트 처리 ─────────────────────────────

  /** 복사 이벤트 처리 */
  private onCopy(e: ClipboardEvent): boolean {
    return _keyboard.onCopy.call(this, e);
  }

  /** 잘라내기 이벤트 처리 */
  private onCut(e: ClipboardEvent): void {
    _keyboard.onCut.call(this, e);
  }

  /** 붙여넣기 이벤트 처리 */
  private onPaste(e: ClipboardEvent): void {
    _keyboard.onPaste.call(this, e);
  }

  // ─── 서식 적용 ─────────────────────────────────────────

  /**
   * 선택 범위에 글자 서식을 적용한다. 선택이 없으면 캐럿 대기 서식으로 예약한다.
   * [hwpx-cowork] 2026-12-30 실패하면 화면에 알린다 — 종전에는 서식 전체가 취소되어도 아무 표시가 없었다.
   */
  private applyCharFormat(props: Partial<CharProperties>): void {
    try {
      this.applyCharFormatToSelection(props);
    } catch (error) {
      console.error('[InputHandler] 글자 서식 적용 실패:', error);
      const recovery = [error, (error as { cause?: unknown })?.cause].find(e => e instanceof CharFormatRecoveryError);
      showToast({ message: recovery ? (recovery as Error).message : t('editor.charFormat.failed'), durationMs: 5000 });
    }
  }

  private applyCharFormatToSelection(props: Partial<CharProperties>): void {
    // [hwpx-cowork] 2026-12-30 개체를 고른 채면 고른 개체 모두의 안 글에만 건다(engine/object-text.ts). 머리말 안 개체도 있어 문맥보다 먼저 본다.
    const objects = this.getSelectedObjectTextBlocks();
    if (objects) {
      if (objects.length) this.applyCharFormatToCellBlocks(objects, props);
      return;
    }
    // [#4271 리뷰] cursor.getPosition() 은 머리말/꼬리말·각주 모드 진입 전 본문 위치에
    // 고정돼(Cursor 편집 위치는 hfCharOffset/fnCharOffset 로 별도 추적) 예약 앵커로 쓸 수
    // 없고, 전용 삽입 분기(insertTextInHeaderFooter/insertTextInFootnote)도 예약을 소비하지
    // 않는다 — 그대로 두면 이 모드에서 고른 서식이 모드를 나온 뒤 본문으로 샌다. 아직 지원
    // HF는 Stage 1의 전용 범위 API로 선택된 기존 텍스트만 바꾼다. 선택 없는 다음 입력
    // 서식 예약은 이번 이슈 범위 밖이라 그대로 no-op이다.
    if (this.cursor.isInHeaderFooter()) {
      this.applyCharFormatInHeaderFooterSelection(props);
      return;
    }
    // [hwpx-cowork] 2026-12-30 각주·미주도 고른 글에 건다(종전에는 아무 일도 하지 않고 끝났다). 선택이 없으면 예약하지 않는다.
    if (this.cursor.isInFootnote()) {
      this.applyCharFormatInFootnoteSelection(props);
      return;
    }
    const block = this.getSelectedCellBlock();
    if (block) {
      // F5 블록에서 Ctrl+클릭으로 모든 셀을 제외한 경우다. 빈 블록을 일반 텍스트
      // 선택 없음으로 fallback하면 앵커 셀 하나를 바꾸므로, history도 만들지 않고 끝낸다.
      if (block.cellIndices.length === 0) return;
      this.applyCharFormatToCellBlocks([block], props);
      return;
    }
    // [#4162] getSelectionOrdered() 는 anchor 만 있어도(빈 range) non-null 을 돌려줘
    // ApplyCharFormatCommand 가 to<=from 으로 조용히 no-op 됐다. 실제 범위가 있을 때만
    // 즉시 적용하고, 그 외(선택 없음/빈 선택)는 한컴처럼 다음 삽입 런에 예약한다.
    const sel = this.getNonEmptySelection();
    if (!sel) {
      this.stagePendingCharShape(props);
      return;
    }
    // 글자 스타일은 모양 번호째로 바꾸는 명령 길로 보낸다(엔진의 범위 서식은 이 항목을 모른다)
    if (!('styleCharShapeId' in props) && this.applyBodyRangeIfSupported(sel, props, 'applyCharFormat')) return;
    const cmd = new ApplyCharFormatCommand(sel.start, sel.end, props);
    this.executeOperation({ kind: 'command', command: cmd });
  }

  /** [hwpx-cowork] 2026-12-30 각주·미주에서 고른 글의 글자 서식 — 스냅샷 하나라 되돌리기 한 번에 돌아온다 */
  private applyCharFormatInFootnoteSelection(props: Partial<CharProperties>): boolean {
    const selected = this.getNonEmptyFootnoteSelection();
    if (!selected) return false;
    const cur = this.cursor;
    const [sec, para, ctrl] = [cur.fnSectionIdx, cur.fnParaIdx, cur.fnControlIdx];
    const { start, end } = selected;
    const context: EditContext = {
      mode: 'footnote', sectionIdx: sec, paraIdx: para, controlIdx: ctrl,
      footnoteIndex: cur.fnFootnoteIndex, pageNum: cur.fnPageNum, innerParaIdx: cur.fnInnerParaIdx, charOffset: cur.fnCharOffset,
    };
    const bodyPosition = cur.getPosition();
    this.executeOperation({
      kind: 'snapshot',
      operationType: 'applyCharFormatInFootnote',
      editContext: context,
      editContextAfter: context,
      operation: (wasm) => {
        wasm.applyCharFormatInFootnote(sec, para, ctrl, start.fnParaIdx, start.charOffset, end.fnParaIdx, end.charOffset, JSON.stringify(props));
        return { ...bodyPosition };
      },
    });
    return true;
  }

  private applyCharFormatInHeaderFooterSelection(props: Partial<CharProperties>): boolean {
    const ordered = this.getNonEmptyHeaderFooterSelection();
    if (!ordered) return false;
    const selection = this.headerFooterSelectionSnapshot(ordered);
    const context: EditContext = {
      mode: 'headerFooter',
      sectionIdx: ordered.end.sectionIdx,
      isHeader: ordered.end.isHeader,
      applyTo: ordered.end.applyTo,
      paraIdx: this.cursor.hfParaIdx,
      charOffset: this.cursor.hfCharOffset,
      previewPage: ordered.previewPage,
    };
    const bodyPosition = this.cursor.getPosition();
    this.executeOperation({
      kind: 'snapshot',
      operationType: 'applyCharFormatInHeaderFooter',
      editContext: context,
      editContextAfter: context,
      selectionBefore: selection,
      selectionAfter: selection,
      operation: (wasm) => {
        wasm.applyCharFormatInHeaderFooter(
          ordered.start.sectionIdx,
          ordered.start.isHeader,
          ordered.start.applyTo,
          ordered.start.paraIdx,
          ordered.start.charOffset,
          ordered.end.paraIdx,
          ordered.end.charOffset,
          JSON.stringify(props),
        );
        return { ...bodyPosition };
      },
    });
    return true;
  }

  /** [#4162][#4271 리뷰] 선택 없이 지정한 글자 서식을 다음 삽입 런에 적용하도록 예약한다.
   *
   * 새 props 를 병합하기 전에 getPendingCharShape() 로 낡은 예약을 먼저 걷어낸다 — 안 그러면
   * A 에서 예약한 서식이 B 로 캐럿이 실제로 이동한 뒤에도 raw 필드에 남아 있다가, B 에서
   * 새로 예약할 때 그대로 병합돼(굵게@A + 색@B) 요청한 적 없는 서식이 B 로 샌다. */
  private stagePendingCharShape(props: Partial<CharProperties>): void {
    this.getPendingCharShape();
    // [hwpx-cowork] 2026-12-30 글자 스타일은 글자 모양을 통째로 바꾼다 — 앞서 예약한 서식을 남기지 않는다.
    this.pendingCharShape = 'styleCharShapeId' in props ? { ...props } : { ...this.pendingCharShape, ...props };
    this.pendingCharShapeAnchor = this.cursor.getPosition();
  }

  /**
   * 예약된 캐럿 대기 서식을 반환한다. 캐럿이 예약 지점에서 실제로 벗어났으면(탐색·클릭 등
   * 진짜 이동) 예약을 버리고 undefined 를 돌려준다 — 매 이동 지점을 일일이 후킹하는 대신
   * 조회 시점에 위치를 대조하는 지연 검증이다.
   *
   * [#4271 리뷰 후속] 머리말/꼬리말·각주 모드 중에는 앵커가 그대로 유효해도(진입 전 본문
   * 위치와 cursor.getPosition() 이 여전히 같으므로) undefined 를 돌려준다. IME 조합 소비
   * 경로(applyPendingCharShapeToRange)는 모드를 가리지 않고 이 값을 그대로 실제 wasm 범위
   * 적용에 쓰는데, 그 범위는 hfCharOffset/fnCharOffset(모드 내부 오프셋)을 본문 charOffset
   * 인 것처럼 anchor 에 실어 온다 — 걸러내지 않으면 모드 진입 직전 본문에서 예약한 서식이
   * 엉뚱한 본문 오프셋에 실제로 적용된다. 예약 자체는 지우지 않으므로, 모드에 들어갔다
   * 나오기만 하고 진짜 이동이 없었으면(캐럿이 예약 지점 그대로면) 본문 삽입에는 여전히
   * 정상 적용된다.
   */
  getPendingCharShape(): Partial<CharProperties> | undefined {
    if (!this.pendingCharShape || !this.pendingCharShapeAnchor) return undefined;
    if (this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) return undefined;
    if (CursorState.comparePositions(this.cursor.getPosition(), this.pendingCharShapeAnchor) !== 0) {
      this.pendingCharShape = null;
      this.pendingCharShapeAnchor = null;
      return undefined;
    }
    return this.pendingCharShape;
  }

  /** [#4162] Command 를 거치지 않는 삽입(IME 조합)에 예약 서식을 직접 적용한다. */
  applyPendingCharShapeToRange(anchor: DocumentPosition, count: number): void {
    const props = this.getPendingCharShape();
    if (!props) return;
    const from = toTextOffset(this.wasm, anchor);
    // 서식 범위는 텍스트 자리지만 예약은 갱신 전후의 논리 캐럿을 따른다.
    const previous = this.compositionBodyLogical ? this.cursor.getPosition() : anchor;
    applyCharShapeModsToRange(this.wasm, anchor, from, from + count, props);
    this.advancePendingCharShapeAnchor(previous, { ...anchor, charOffset: anchor.charOffset + count });
  }

  /**
   * [#4162][#4271 리뷰 후속] 삽입으로 캐럿이 전진한 것은 "이동"이 아니므로 예약을 새
   * 위치로 이어간다 — 단, 이번 삽입이 실제로 예약 지점(oldPos)에서 시작했을 때만이다.
   *
   * `desc.command.type === 'insertText'`이기만 하면 호출부(executeOperation)가 무조건
   * 이 메서드를 부르는데, 붙여넣기(pastePlainText)처럼 예약 서식과 무관한 삽입도
   * `insertText` 타입이다. raw `pendingCharShape` 필드만 보고(옛 구현) 무조건 새 위치로
   * 옮기면, A 에서 예약한 뒤 커서가 실제로 C 로 이동해(예약은 이미 낡았지만 아직
   * getPendingCharShape() 로 걸러진 적 없어 필드엔 남아 있는 상태) C 에서 서식과 무관한
   * 삽입(붙여넣기 등)을 해도 그 예약이 삽입 뒤 캐럿 위치로 그대로 딸려가 살아난다.
   * oldPos 가 예약 지점과 다르면 이미 낡은 것이므로 이어가지 않고 버린다.
   */
  private advancePendingCharShapeAnchor(oldPos: DocumentPosition, newPos: DocumentPosition): void {
    if (!this.pendingCharShape || !this.pendingCharShapeAnchor) return;
    if (CursorState.comparePositions(oldPos, this.pendingCharShapeAnchor) !== 0) {
      this.pendingCharShape = null;
      this.pendingCharShapeAnchor = null;
      return;
    }
    this.pendingCharShapeAnchor = { ...newPos };
  }

  /**
   * 셀 블록 안 모든 셀의 모든 문단 전체 범위에 글자 서식을 적용한다.
   *
   * ApplyCharFormatCommand 는 한 셀 안의 문단만 순회한다(cellPathJsonForPara 가 start 의
   * 셀 경로를 재사용). 여러 셀에 걸친 글자 서식 커맨드가 없어서, 같은 블록을 대상으로 하는
   * 셀 속성 변경과 같은 스냅샷 경로를 쓴다.
   * 근본 해결: ParaFormatEntry 에 셀 좌표를 실어 ApplyCharFormatCommand 가 셀 목록을
   * 받게 하면 셀별 charShapeId 되돌리기가 되고 스냅샷이 필요 없어진다.
   *
   * [hwpx-cowork] 2026-12-10 한/글 2022 실측: 빈 칸 문단(len 0)도 글자 모양을 받는다
   * (엔진 표 칸 범위 서식과 같게 — 빈 문단은 0..0 이 문단 전체다).
   */
  private applyCharFormatToCellBlocks(blocks: SelectedCellBlock[], props: Partial<CharProperties>): void {
    // [hwpx-cowork] 2026-11-28 바깥 표의 셀 블록은 칸 서식 한 건(엔진 표 칸 범위 — 보이는 쪽 칸부터, 나머지는 쉬는 동안).
    // 칸마다 applyCharFormatInCell 을 부르고 문서 전체 스냅샷을 잡던 길은 중첩 표 셀 블록(cellPath)과 개체로 고른 글상자에만 남는다.
    if (blocks.length !== 1 || !this.applyCellRangeIfSupported(blocks[0], props, 'applyCharFormat')) {
      const propsJson = JSON.stringify(props);
      const cursorBefore = this.cursor.getPosition();
      this.executeOperation({
        kind: 'snapshot',
        operationType: 'applyCharFormatCellBlock',
        operation: (wasm) => {
          // 셀 수만큼 뮤테이터를 호출하므로 재페이지네이션을 묶는다.
          wasm.runInBatch(() => {
            for (const block of blocks) {
              for (const cellIdx of block.cellIndices) {
                if (block.cellPath) {
                  const path = block.cellPath;
                  const paraCount = wasm.getCellParagraphCountByPath(block.sec, block.ppi, JSON.stringify(withCellPathTarget(path, cellIdx)));
                  for (let cellParaIdx = 0; cellParaIdx < paraCount; cellParaIdx++) {
                    const pathJson = JSON.stringify(withCellPathTarget(path, cellIdx, cellParaIdx));
                    const len = wasm.getCellParagraphLengthByPath(block.sec, block.ppi, pathJson);
                    wasm.applyCharFormatInCellByPath(block.sec, block.ppi, pathJson, 0, len, propsJson);
                  }
                  continue;
                }
                const paraCount = wasm.getCellParagraphCount(block.sec, block.ppi, block.ci, cellIdx);
                for (let cellParaIdx = 0; cellParaIdx < paraCount; cellParaIdx++) {
                  const len = wasm.getCellParagraphLength(block.sec, block.ppi, block.ci, cellIdx, cellParaIdx);
                  wasm.applyCharFormatInCell(block.sec, block.ppi, block.ci, cellIdx, cellParaIdx, 0, len, propsJson);
                }
              }
            }
          });
          return { ...cursorBefore };
        },
      });
    }
    // [#4151] 블록 적용 경로는 텍스트 선택 경로의 "적용 → 상태 재조회·방출" 후처리를 타지
    // 않아 툴바 눌림 상태가 이전 값으로 남는다. 적용 직후 앵커 셀 기준으로 방출해 동기화한다.
    try {
      this.eventBus.emit('cursor-format-changed', this.getCharPropertiesAtCellBlockAnchor(blocks[0]));
    } catch {
      // 문서 상태 경합 시 다음 캐럿 이동에서 자연 동기화
    }
  }

  /** [hwpx-cowork] 2026-11-28 셀 블록 서식 한 건 — 엔진 표 칸 범위(`applyCellRangeFormat`). 쓸 수 없으면 false. */
  private applyCellRangeIfSupported(
    block: SelectedCellBlock, props: Record<string, unknown>, type: 'applyCharFormat' | 'applyParaFormat',
  ): boolean {
    if (block.textBox || block.cellPath || block.cellIndices.length === 0 || !this.wasm.supportsCellRangeFormat?.()) return false;
    const position = this.cursor.getPosition();
    const focus = () => {
      const size = this.viewportManager?.getViewportSize?.();
      const pages = size && this.virtualScroll?.getVisiblePages?.(
        this.viewportManager.getScrollY(), size.height, this.viewportManager.getScrollX(), size.width,
      );
      return pages?.[0] ?? this.getCursorPageIndex();
    };
    this.executeOperation({
      kind: 'command',
      command: new BodyRangeFormatCommand(type, position, position, props, focus, {
        sec: block.sec, ppi: block.ppi, ci: block.ci, cellIndices: [...block.cellIndices],
      }),
    });
    return true;
  }

  /** [#4151] 셀 블록 서식의 토글 방향·툴바 상태 기준: 블록 첫 셀의 첫 글자 서식. */
  private getCharPropertiesAtCellBlockAnchor(block: SelectedCellBlock): CharProperties {
    if (block.cellPath) {
      const pathJson = JSON.stringify(withCellPathTarget(block.cellPath, block.cellIndices[0], 0));
      return this.wasm.getCellCharPropertiesAtByPath(block.sec, block.ppi, pathJson, 0);
    }
    return this.wasm.getCellCharPropertiesAt(block.sec, block.ppi, block.ci, block.cellIndices[0], 0, 0);
  }

  /** 토글 서식 적용 (상호 배타 처리 포함) */
  private applyToggleFormat(prop: 'bold' | 'italic' | 'underline' | 'strikethrough' | 'emboss' | 'engrave' | 'outline' | 'superscript' | 'subscript'): void {
    // [#4162] 선택·셀 블록이 없어도(캐럿만) applyCharFormat 이 캐럿 대기 서식으로 예약한다 —
    // 여기서 조기 종료하면 Ctrl+B 등이 다시 무언 no-op 이 된다.
    // 셀 블록에서는 앵커 셀 텍스트의 현재 값이 토글 방향을 정한다. 칸마다 값이 다를 때
    // 블록 전체를 한 방향으로 맞추려면 기준이 하나여야 하고, 텍스트 선택도 같은 기준이다.
    // [#4151] 커서 위치 조회는 셀 블록 모드에서 블록 밖(호스트 문단 등)을 읽어 방금 적용한
    // 서식이 보이지 않는다 — 두 번째 클릭이 해제가 아니라 재적용이 되는 원인. 블록 모드에선
    // 블록 첫 셀의 첫 글자 서식을 기준으로 삼는다. 빈 블록(전 셀 Ctrl+클릭 제외)은 앵커
    // 셀이 없으므로 커서 기준 폴백 — applyCharFormat 이 어차피 빈 블록에서 조기 종료한다.
    const toggleBlock = this.getSelectedCellBlock() ?? this.getSelectedObjectTextBlocks()?.[0];
    const current = toggleBlock && toggleBlock.cellIndices.length > 0
      ? this.getCharPropertiesAtCellBlockAnchor(toggleBlock)
      : this.getCharPropertiesAtCursor();

    if (prop === 'emboss') {
      const newVal = !current.emboss;
      const mods: Partial<CharProperties> = { emboss: newVal };
      if (newVal) mods.engrave = false;
      this.applyCharFormat(mods);
    } else if (prop === 'engrave') {
      const newVal = !current.engrave;
      const mods: Partial<CharProperties> = { engrave: newVal };
      if (newVal) mods.emboss = false;
      this.applyCharFormat(mods);
    } else if (prop === 'outline') {
      const curOutline = current.outlineType ?? 0;
      this.applyCharFormat({ outlineType: curOutline ? 0 : 1 });
    } else if (prop === 'superscript') {
      const newVal = !current.superscript;
      const mods: Partial<CharProperties> = { superscript: newVal };
      if (newVal) mods.subscript = false;
      this.applyCharFormat(mods);
    } else if (prop === 'subscript') {
      const newVal = !current.subscript;
      const mods: Partial<CharProperties> = { subscript: newVal };
      if (newVal) mods.superscript = false;
      this.applyCharFormat(mods);
    } else {
      this.applyCharFormat({ [prop]: !current[prop] });
    }
  }

  /**
   * [#4162] 실제로 문자가 선택된 범위만 돌려준다. anchor 만 있고 focus 와 같은 위치
   * (빈 선택, 드래그 없이 클릭만 한 상태)는 선택 없음으로 접는다 — getSelectionOrdered()
   * 는 anchor 유무만 보고 non-null 을 돌려줘, 그대로 쓰면 서식 커맨드가 빈 range 로
   * 조용히 no-op 된다.
   */
  private getNonEmptySelection(): { start: DocumentPosition; end: DocumentPosition } | null {
    const sel = this.cursor.getSelectionOrdered();
    if (!sel) return null;
    if (CursorState.comparePositions(sel.start, sel.end) === 0) return null;
    return sel;
  }

  /** 커서 위치의 글자 서식을 조회한다. 선택이 있으면 선택 첫 글자, 없으면 캐럿 앞 글자 기준. */
  private getCharPropertiesAtCursor(): CharProperties {
    if (this.cursor.isInFootnote() && this.wasm.getCharPropertiesInFootnote) { // [hwpx-cowork] 2026-12-30 종전에는 본문 캐럿 자리의 속성을 보였다
      const cur = this.cursor;
      const at = this.getNonEmptyFootnoteSelection()?.start ?? { fnParaIdx: cur.fnInnerParaIdx, charOffset: Math.max(0, cur.fnCharOffset - 1) };
      return this.wasm.getCharPropertiesInFootnote(cur.fnSectionIdx, cur.fnParaIdx, cur.fnControlIdx, at.fnParaIdx, at.charOffset);
    }
    if (this.cursor.isInHeaderFooter()) {
      const selection = this.getNonEmptyHeaderFooterSelection();
      const paraIdx = selection?.start.paraIdx ?? this.cursor.hfParaIdx;
      const charOffset = selection
        ? selection.start.charOffset
        : (this.cursor.hfCharOffset > 0 ? this.cursor.hfCharOffset - 1 : 0);
      return this.wasm.getCharPropertiesInHeaderFooter(
        this.cursor.hfSectionIdx,
        this.cursor.headerFooterMode === 'header',
        this.cursor.hfApplyTo,
        paraIdx,
        charOffset,
      );
    }
    const sel = this.getNonEmptySelection();
    const pos = sel ? sel.start : this.cursor.getPosition();
    // 선택 시작 offset 은 그 자리 글자가 곧 선택 첫 글자다(offset-1 이면 선택 밖을 읽는다).
    // 선택이 없으면 offset이 0인 경우만 그 위치, 아니면 offset-1 위치(커서 앞 글자 기준).
    // [hwpx-cowork] 2026-12-30 캐럿 자리(논리)를 글자 번호로 — 개체가 든 문단에서 옆 글자의 글꼴·굵기를 보였다.
    const queryOffset = toTextOffset(this.wasm, pos, sel ? pos.charOffset : (pos.charOffset > 0 ? pos.charOffset - 1 : 0));
    if (pos.parentParaIndex !== undefined) {
      // [#2756] 중첩 표는 최내곽 셀 대상 ...ByPath 로 조회한다. flat controlIndex/cellIndex/
      // cellParaIndex 는 hit-test 가 cellPath[0](최외곽)에서 채우므로 그대로 넘기면 **바깥
      // 셀**의 서식을 읽는다. applyToggleFormat 이 이 값에서 !current[prop] 로 토글 방향을
      // 정하므로(그리고 실제 적용 ApplyCharFormatCommand 는 이미 ...ByPath 로 안쪽 셀에
      // 적용) 방향이 어긋나 Ctrl+B/I 가 거꾸로 동작하고 툴바 표시도 오답이 된다.
      if ((pos.cellPath?.length ?? 0) > 0) {
        return this.wasm.getCellCharPropertiesAtByPath(
          pos.sectionIndex, pos.parentParaIndex, JSON.stringify(pos.cellPath), queryOffset,
        );
      }
      return this.wasm.getCellCharPropertiesAt(
        pos.sectionIndex, pos.parentParaIndex, pos.controlIndex!,
        pos.cellIndex!, pos.cellParaIndex!, queryOffset,
      );
    }
    return this.wasm.getCharPropertiesAt(pos.sectionIndex, pos.paragraphIndex, queryOffset);
  }

  /** 커서 위치 문단에 문단 서식을 적용한다 */
  private applyParaFormat(props: Record<string, unknown>): void {
    try {
      const objects = this.getSelectedObjectTextBlocks();
      if (objects) {
        if (objects.length === 1 && this.applyCellRangeIfSupported(objects[0], props, 'applyParaFormat')) return;
        if (objects.length) this.executeParaFormatCommand(objects.flatMap(block => this.getParaFormatTargetsForCellBlock(block)), props);
        return;
      }
      if (this.applyParaFormatInNoteOrHeader(props)) return;
      const picked = this.getNonEmptySelection();
      const selection = picked && { start: picked.start, end: this.paraFormatEnd(picked.start, picked.end) };
      // [hwpx-cowork] 2026-11-28 바깥 표의 셀 블록은 칸 서식 한 건(엔진 표 칸 범위). 블록은 한 번만 구한다.
      const block = this.getSelectedCellBlock();
      if (selection && !block && this.applyBodyRangeIfSupported(selection, props, 'applyParaFormat')) return;
      if (block && this.applyCellRangeIfSupported(block, props, 'applyParaFormat')) return;
      const targets = this.getParaFormatTargetsAtCursor();
      this.executeParaFormatCommand(targets, props);
    } catch (err) {
      console.warn('[InputHandler] applyParaFormat 실패:', err);
    }
  }

  getCursorPageIndex(): number { return this.cursor.getRect()?.pageIndex ?? 0; }

  private applyBodyRangeIfSupported(
    selection: { start: DocumentPosition; end: DocumentPosition },
    props: Record<string, unknown>, type: 'applyCharFormat' | 'applyParaFormat',
  ): boolean {
    const { start, end } = selection;
    const supported = type === 'applyCharFormat'
      ? typeof props.fontSize === 'number' || typeof props.strikethrough === 'boolean' || typeof props.underline === 'boolean'
      : typeof props.alignment === 'string';
    if ((!this.wasm.supportsTypedBodyRangeFormat?.() && (!supported || Object.keys(props).length !== 1)) || !this.wasm.supportsBodyRangeFormat?.()
      || start.parentParaIndex !== undefined || end.parentParaIndex !== undefined || start.isTextBox || end.isTextBox
      || (start.sectionIndex === end.sectionIndex && start.paragraphIndex === end.paragraphIndex)) return false;
    const focus = () => {
      const size = this.viewportManager?.getViewportSize?.();
      const pages = size && this.virtualScroll?.getVisiblePages?.(
        this.viewportManager.getScrollY(), size.height, this.viewportManager.getScrollX(), size.width,
      );
      return pages?.[0] ?? this.getCursorPageIndex();
    };
    this.executeOperation({ kind: 'command', command: new BodyRangeFormatCommand(type, start, end, props, focus) });
    return true;
  }

  /**
   * 머리말/꼬리말·각주 문단에 문단 서식을 적용한다. 해당 문맥이 아니면 false.
   *
   * 코어에는 `applyParaFormatInHf` / `applyParaFormatInFootnote` 가 이미 있는데 호출하는
   * 곳이 없었다 — `getParaFormatTargetsForRange` 가 두 문맥에서 빈 배열을 반환해 정렬·줄
   * 간격이 아무 반응 없이 끝났다. 조회 쪽(`getParaProperties`)은 두 문맥을 정확히 분기하고
   * 있어 툴바 표시만 맞고 적용은 안 되는 상태였다.
   *
   * `ApplyParaFormatCommand` 의 되돌리기는 문단 모양 ID 를 `setParaShapeId` /
   * `setCellParaShapeId` 로 복원하는데 이 두 문맥용 setter 가 코어에 없다. 되돌리기를
   * 포기하지 않으려고 표 구조 변경과 같은 스냅샷 경로를 쓴다.
   * 근본 해결: 코어에 `setParaShapeIdInHf` / `setParaShapeIdInFootnote` 를 추가하고
   * `ParaFormatTarget` 에 두 갈래를 넣어 네 문맥(본문/셀/머리말/각주)을 한 커맨드로 통일한다.
   */
  private applyParaFormatInNoteOrHeader(props: Record<string, unknown>): boolean {
    const cur = this.cursor;
    const propsJson = JSON.stringify(props);
    const cursorBefore = cur.getPosition();

    if (cur.isInHeaderFooter()) {
      const isHeader = cur.headerFooterMode === 'header';
      const sectionIdx = cur.hfSectionIdx;
      const applyTo = cur.hfApplyTo;
      const hfParaIdx = cur.hfParaIdx;
      const hfCharOffset = cur.hfCharOffset;
      this.executeOperation({
        kind: 'snapshot',
        operationType: 'applyParaFormatInHf',
        editContext: {
          mode: 'headerFooter',
          sectionIdx,
          isHeader,
          applyTo,
          paraIdx: hfParaIdx,
          charOffset: hfCharOffset,
          previewPage: cur.hfPreviewPage,
        },
        operation: (wasm) => {
          wasm.applyParaFormatInHf(sectionIdx, isHeader, applyTo, hfParaIdx, propsJson);
          return { ...cursorBefore };
        },
      });
      return true;
    }

    if (cur.isInFootnote()) {
      // 인자 축은 조회 쪽(getParaProperties)과 같다 — sec / para / controlIdx / innerParaIdx.
      const sectionIdx = cur.fnSectionIdx;
      const paraIdx = cur.fnParaIdx;
      const controlIdx = cur.fnControlIdx;
      const innerParaIdx = cur.fnInnerParaIdx;
      const charOffset = cur.fnCharOffset;
      const footnoteIndex = cur.fnFootnoteIndex;
      const pageNum = cur.fnPageNum;
      this.executeOperation({
        kind: 'snapshot',
        operationType: 'applyParaFormatInFootnote',
        editContext: {
          mode: 'footnote',
          sectionIdx,
          paraIdx,
          controlIdx,
          footnoteIndex,
          pageNum,
          innerParaIdx,
          charOffset,
        },
        operation: (wasm) => {
          wasm.applyParaFormatInFootnote(sectionIdx, paraIdx, controlIdx, innerParaIdx, propsJson);
          return { ...cursorBefore };
        },
      });
      return true;
    }

    return false;
  }

  private executeParaFormatCommand(targets: ParaFormatTarget[], props: Record<string, unknown>): boolean {
    if (targets.length === 0) {
      console.info('[InputHandler] 문단 서식 Undo/Redo: unsupported context');
      return false;
    }
    const cmd = new ApplyParaFormatCommand(targets, props as Partial<ParaProperties>, this.cursor.getPosition());
    this.executeOperation({ kind: 'command', command: cmd });
    return true;
  }

  /**
   * F5 셀 블록 선택에 든 셀 목록을 만든다. 블록 선택이 아니면 null.
   *
   * 셀 블록 선택은 cellAnchor/cellFocus 축이라 텍스트 선택(anchor)을 만들지 않는다.
   * 그래서 서식 경로가 getSelectionOrdered() 만 보면 커서가 있는 앵커 셀 하나만 대상이
   * 된다 — 여러 칸을 골라도 첫 칸만 바뀌는 증상.
   *
   * 셀 산출 축은 다른 셀 속성 변경과 같은 블록을 대상으로 한다.
   * (getCellTableContext + getSelectedCellRange + getExcludedCells, 중첩 표 제외).
   */
  /** [hwpx-cowork] 2026-12-30 개체로 고른 표의 칸 전부(F5 로 표 전체를 고른 것과 같은 묶음). 표를 고르지 않았으면 null */
  private getSelectedTableCells(): SelectedCellBlock | null {
    const table = this.cursor.isInTableObjectSelection() ? this.cursor.getSelectedTableRef() : null;
    if (!table) return null;
    const { sec, ppi, ci, cellPath } = table;
    const nested = (cellPath?.length ?? 0) > 1 ? cellPath : undefined;
    const { cellCount } = nested
      ? this.wasm.getTableDimensionsByPath(sec, ppi, JSON.stringify(nested)) : this.wasm.getTableDimensions(sec, ppi, ci);
    return { sec, ppi, ci, cellIndices: Array.from({ length: cellCount }, (_, i) => i), ...(nested ? { cellPath: nested } : {}) };
  }

  /**
   * [hwpx-cowork] 2026-12-30 개체로 고른 것 모두의 안 글 — 표는 모든 칸, 글상자·묶음은 그 안 글상자의 글.
   * 개체를 고르지 않았으면 null, 골랐지만 안 글이 없으면 [](아무것도 바꾸지 않는다 — 한/글 2022 실측).
   */
  private getSelectedObjectTextBlocks(): SelectedCellBlock[] | null {
    const table = this.getSelectedTableCells();
    if (table) return [table];
    if (!this.cursor.isInPictureObjectSelection()) return null;
    return this.cursor.getSelectedPictureRefs().flatMap(ref => objectTextBlock(this.wasm, ref) ?? []);
  }

  private getSelectedCellBlock(): SelectedCellBlock | null {
    if (!this.cursor.isInCellSelectionMode()) return null;
    const ctx = this.cursor.getCellTableContext();
    const range = this.cursor.getSelectedCellRange();
    if (!ctx || !range) return null;
    const excluded = this.cursor.getExcludedCells();

    if (ctx.cellPath && ctx.cellPath.length > 1) {
      const path = ctx.cellPath;
      const dims = this.wasm.getTableDimensionsByPath(ctx.sec, ctx.ppi, JSON.stringify(path));
      const cellIndices = selectCellIndicesInRange(
        dims.cellCount,
        (cellIdx) => this.wasm.getCellInfoByPath(ctx.sec, ctx.ppi, JSON.stringify(withCellPathTarget(path, cellIdx))),
        range,
        excluded,
      );
      return { sec: ctx.sec, ppi: ctx.ppi, ci: ctx.ci, cellIndices, cellPath: path };
    }

    // [hwpx-cowork] 2026-11-28 범위 안의 칸을 엔진에서 한 번에 받는다(칸마다 getCellInfo 를 부르지 않음 — 결과는 같은 차례·같은 칸).
    const flat = this.wasm.getCellBlockCells?.(ctx.sec, ctx.ppi, ctx.ci, range.startRow, range.startCol, range.endRow, range.endCol);
    if (flat) {
      const cellIndices: number[] = [];
      for (let i = 0; i + 2 < flat.length; i += 3) {
        if (!excluded.has(excludedCellKey(flat[i + 1], flat[i + 2]))) cellIndices.push(flat[i]);
      }
      return { sec: ctx.sec, ppi: ctx.ppi, ci: ctx.ci, cellIndices };
    }
    const dims = this.wasm.getTableDimensions(ctx.sec, ctx.ppi, ctx.ci);
    const cellIndices = selectCellIndicesInRange(
      dims.cellCount,
      (cellIdx) => this.wasm.getCellInfo(ctx.sec, ctx.ppi, ctx.ci, cellIdx),
      range,
      excluded,
    );
    return { sec: ctx.sec, ppi: ctx.ppi, ci: ctx.ci, cellIndices };
  }

  /**
   * [Task #6741] 선택한 셀 블록의 내용을 한 번에 지운다.
   *
   * 한컴은 셀 블록에서 `Delete` 를 누르면 선택한 칸들의 글자를 모두 지우고 블록을 유지한다
   * (#6741 실측). 종전 rhwp 에는 이 조작 자체가 없어 `Delete` 가 블록을 해제하고 캐럿에서
   * 한 글자만 지웠다.
   *
   * 지우는 것이 글자만이 아니라 문단·서식·인라인 컨트롤까지라 역연산으로 되돌릴 수 없다 →
   * 스냅샷으로 기록한다(#3230 로드맵의 "내용 보관이 필요한 조작" 분류).
   * 지우기 전 셀 블록을 함께 실어 undo 뒤 복원되게 한다.
   */
  private clearSelectedCellBlock(): boolean {
    const block = this.getSelectedCellBlock();
    if (!block || block.cellIndices.length === 0) return false;
    const selection = this.cursor.captureCellSelection();
    const cursorBefore = this.cursor.getPosition();

    this.executeOperation({
      kind: 'snapshot',
      operationType: 'clearCellBlock',
      operation: (wasm) => {
        let changed = false;
        // [hwpx-cowork] 2026-12-28 칸마다 쪽을 나누지 않게 묶는다(끝에 한 번).
        wasm.runInBatch(() => {
          for (const cellIdx of block.cellIndices) {
            if (block.cellPath) {
              const headJson = JSON.stringify(withCellPathTarget(block.cellPath, cellIdx));
              const paraCount = wasm.getCellParagraphCountByPath(block.sec, block.ppi, headJson);
              const lastPara = Math.max(0, paraCount - 1);
              const lastJson = JSON.stringify(withCellPathTarget(block.cellPath, cellIdx, lastPara));
              const lastLen = wasm.getCellParagraphLengthByPath(block.sec, block.ppi, lastJson);
              if (paraCount <= 1 && lastLen === 0) continue;
              const lastShape = paraCount > 1 ? wasm.getCellParaPropertiesAtByPath(block.sec, block.ppi, lastJson).paraShapeId : undefined;
              wasm.deleteRangeInCellByPath(block.sec, block.ppi, headJson, 0, 0, lastPara, lastLen);
              if (lastShape !== undefined) {
                wasm.setCellParaShapeIdByPath(block.sec, block.ppi, JSON.stringify(withCellPathTarget(block.cellPath, cellIdx, 0)), lastShape);
              }
            } else {
              const paraCount = wasm.getCellParagraphCount(block.sec, block.ppi, block.ci, cellIdx);
              const lastPara = Math.max(0, paraCount - 1);
              const lastLen = wasm.getCellParagraphLength(block.sec, block.ppi, block.ci, cellIdx, lastPara);
              if (paraCount <= 1 && lastLen === 0) continue;
              // [hwpx-cowork] 2026-12-10 한/글 2022 실측(셀 블록 지우기, 문단 둘인 칸): 남는 빈 문단은 **마지막** 문단의
              // 문단 모양을 갖는다(가운데·왼쪽 여백 10pt 둘째 문단 → 비운 칸도 그 모양). 범위 지우기는 첫 문단 모양을 남긴다.
              const lastShape = paraCount > 1
                ? wasm.getCellParaPropertiesAt(block.sec, block.ppi, block.ci, cellIdx, lastPara).paraShapeId : undefined;
              wasm.deleteRangeInCell(block.sec, block.ppi, block.ci, cellIdx, 0, 0, lastPara, lastLen);
              if (lastShape !== undefined) wasm.setCellParaShapeId(block.sec, block.ppi, block.ci, cellIdx, 0, lastShape);
            }
            changed = true;
          }
        });
        // [Task #2370] 이미 빈 칸만 골랐으면 문서가 그대로다 → 기록하지 않는다.
        if (!changed) return null;
        // 캐럿이 방금 비운 칸 안이면 그 칸의 시작으로 내린다. `moveTo` 는 클램프하지 않으므로
        // 지우기 전 오프셋을 그대로 돌려주면 빈 칸에 범위 밖 위치가 남고, 이후 편집이
        // 문단 길이 검사에 걸린다. 문단이 여럿이던 칸은 cellParaIndex 도 범위 밖이 된다.
        // [hwpx-cowork] upstream v0.9.2 #9788(#9734 d122a15bf): 칸 안 표(중첩)에서는 flat cellIndex 가
        // 맨 바깥 칸 번호라 안쪽 표의 cellIndices 와 견주면 틀리고, cellParaIndex 만 0 으로 바꾸면
        // cellPath 의 마지막 cellParaIndex·paragraphIndex 는 지우기 전 문단을 가리킨 채 남는다.
        // 판정은 경로의 마지막 칸(캐럿이 실제로 있는 칸)으로, 같은 칸 컨테이너인지는 전체 경로로 보고,
        // 위치는 cellParagraphPosition 으로 path·flat 을 함께 맞춘다.
        const caretCell = cellAxisPath(cursorBefore).at(-1);
        if (cursorBefore.cellIndex === undefined || !caretCell || !block.cellIndices.includes(caretCell.cellIndex)) {
          return cursorBefore;
        }
        const target: DocumentPosition = {
          ...cursorBefore,
          sectionIndex: block.sec,
          parentParaIndex: block.ppi,
          controlIndex: block.ci,
          cellIndex: caretCell.cellIndex,
          cellPath: block.cellPath && withCellPathTarget(block.cellPath, caretCell.cellIndex),
        };
        return isSameSelectionCellContainer(cursorBefore, target)
          ? cellParagraphPosition(cursorBefore, 0, 0) : cursorBefore;
      },
      selectionBefore: selection ? { mode: 'cellBlock', state: selection } : null,
    });
    return true;
  }

  private getParaFormatTargetsAtCursor(): ParaFormatTarget[] {
    const block = this.getSelectedCellBlock();
    if (block) return this.getParaFormatTargetsForCellBlock(block);
    const sel = this.cursor.getSelectionOrdered();
    if (sel) return this.getParaFormatTargetsForRange(sel.start, this.paraFormatEnd(sel.start, sel.end));
    const pos = this.cursor.getPosition();
    return this.getParaFormatTargetsForRange(pos, pos);
  }

  /**
   * [hwpx-cowork] 2026-12-29 다음 문단의 맨 처음에서 끝난 선택(세 번 누르기 = 문단 끝 부호까지)은 문단 서식·스타일에서 그 다음 문단을 뺀다
   * — 한/글 2022 실측(세 번 누르고 가운데 정렬 → 그 문단만 가운데).
   */
  private paraFormatEnd(start: DocumentPosition, end: DocumentPosition): DocumentPosition {
    if (end.charOffset !== 0 || (end.codeGap ?? 0) !== 0) return end;
    if (end.parentParaIndex === undefined) {
      if (start.parentParaIndex !== undefined) return end;
      if (end.paragraphIndex > 0) {
        const later = end.sectionIndex > start.sectionIndex || end.paragraphIndex > start.paragraphIndex;
        return later ? { sectionIndex: end.sectionIndex, paragraphIndex: end.paragraphIndex - 1, charOffset: 0 } : end;
      }
      if (end.sectionIndex <= start.sectionIndex) return end;
      const sec = end.sectionIndex - 1;
      return { sectionIndex: sec, paragraphIndex: Math.max(0, this.wasm.getParagraphCount(sec) - 1), charOffset: 0 };
    }
    if (!isSameSelectionCellContainer(start, end)) return end;
    const paraOf = (p: DocumentPosition) => p.cellPath?.length ? p.cellPath[p.cellPath.length - 1].cellParaIndex : p.cellParaIndex ?? 0;
    const para = paraOf(end) - 1;
    if (para < paraOf(start)) return end;
    return {
      ...end, codeGap: undefined, paragraphIndex: para, cellParaIndex: para,
      ...(end.cellPath?.length ? { cellPath: end.cellPath.map((entry, i, all) => i < all.length - 1 ? entry : { ...entry, cellParaIndex: para }) } : {}),
    };
  }

  /** 셀 블록 안 모든 셀의 모든 문단을 문단 서식 대상으로 만든다 */
  private getParaFormatTargetsForCellBlock(block: SelectedCellBlock): ParaFormatTarget[] {
    return paraFormatTargetsForCellBlock(
      block,
      (cellIdx) => block.cellPath
        ? this.wasm.getCellParagraphCountByPath(
            block.sec, block.ppi, JSON.stringify(withCellPathTarget(block.cellPath, cellIdx)),
          )
        : this.wasm.getCellParagraphCount(block.sec, block.ppi, block.ci, cellIdx),
    );
  }

  private getParaFormatTargetsForRange(start: DocumentPosition, end: DocumentPosition): ParaFormatTarget[] {
    if (this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) return [];
    if ((start.cellPath?.length ?? 0) > 1 || (end.cellPath?.length ?? 0) > 1) {
      if (start.parentParaIndex === undefined || !isSameSelectionCellContainer(start, end)) return [];
      const path = start.cellPath!;
      const first = path[path.length - 1];
      const last = end.cellPath![end.cellPath!.length - 1];
      const targets: ParaFormatTarget[] = [];
      for (let para = Math.min(first.cellParaIndex, last.cellParaIndex);
        para <= Math.max(first.cellParaIndex, last.cellParaIndex); para++) {
        targets.push({
          kind: 'cellPath', sec: start.sectionIndex, parentPara: start.parentParaIndex,
          path: withCellPathTarget(path, first.cellIndex, para),
        });
      }
      return targets;
    }

    const startInCell = start.parentParaIndex !== undefined;
    const endInCell = end.parentParaIndex !== undefined;
    if (startInCell || endInCell) {
      if (!startInCell || !endInCell) return [];
      if (start.sectionIndex !== end.sectionIndex) return [];
      if (start.parentParaIndex !== end.parentParaIndex) return [];
      const startPath = start.cellPath?.[0];
      const endPath = end.cellPath?.[0];
      const startControl = startPath?.controlIndex ?? start.controlIndex;
      const endControl = endPath?.controlIndex ?? end.controlIndex;
      const startCell = startPath?.cellIndex ?? start.cellIndex;
      const endCell = endPath?.cellIndex ?? end.cellIndex;
      const startCellPara = startPath?.cellParaIndex ?? start.cellParaIndex;
      const endCellPara = endPath?.cellParaIndex ?? end.cellParaIndex;
      if (
        startControl === undefined ||
        endControl === undefined ||
        startCell === undefined ||
        endCell === undefined ||
        startCellPara === undefined ||
        endCellPara === undefined ||
        startControl !== endControl ||
        startCell !== endCell
      ) {
        return [];
      }
      const from = Math.min(startCellPara, endCellPara);
      const to = Math.max(startCellPara, endCellPara);
      const targets: ParaFormatTarget[] = [];
      for (let cp = from; cp <= to; cp++) {
        targets.push({
          kind: 'cell',
          sec: start.sectionIndex,
          parentPara: start.parentParaIndex!,
          controlIdx: startControl,
          cellIdx: startCell,
          cellParaIdx: cp,
        });
      }
      return targets;
    }

    // [hwpx-cowork] 본문 선택은 구역을 넘을 수 있다 — 구역마다 그 안의 문단을 차례로(docs/SECTIONS.md)
    const [a, b] = CursorState.comparePositions(start, end) <= 0 ? [start, end] : [end, start];
    const targets: ParaFormatTarget[] = [];
    for (let s = a.sectionIndex; s <= b.sectionIndex; s++) {
      const from = s === a.sectionIndex ? a.paragraphIndex : 0;
      const to = s === b.sectionIndex ? b.paragraphIndex : this.wasm.getParagraphCount(s) - 1;
      for (let p = from; p <= to; p++) {
        targets.push({ kind: 'body', sec: s, para: p });
      }
    }
    return targets;
  }

  /** 한컴식 Shift+Tab: 첫 줄 시작 위치를 기준으로 문단 내어쓰기를 설정한다. */
  applyHangingIndentAtCursor(): boolean {
    if (this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) {
      console.info('[InputHandler] Shift+Tab hanging indent: unsupported note/header context');
      return false;
    }

    const pos = this.cursor.getPosition();
    if (pos.isTextBox || (pos.cellPath?.length ?? 0) > 1) {
      console.info('[InputHandler] Shift+Tab hanging indent: unsupported nested/textbox context');
      return false;
    }

    try {
      let cursorRect: CursorRect | null = this.cursor.getRect();
      let firstLineStartRect: CursorRect;

      if (pos.parentParaIndex !== undefined) {
        const pathEntry = pos.cellPath?.[0];
        const controlIndex = pathEntry?.controlIndex ?? pos.controlIndex;
        const cellIndex = pathEntry?.cellIndex ?? pos.cellIndex;
        const cellParaIndex = pathEntry?.cellParaIndex ?? pos.cellParaIndex;

        if (controlIndex === undefined || cellIndex === undefined || cellParaIndex === undefined) {
          console.warn('[InputHandler] Shift+Tab hanging indent: incomplete cell position', pos);
          return false;
        }

        const firstLineInfo = this.wasm.getLineInfoInCell(
          pos.sectionIndex,
          pos.parentParaIndex,
          controlIndex,
          cellIndex,
          cellParaIndex,
          0,
        );

        if (pos.cellPath?.length === 1) {
          const pathJson = JSON.stringify(pos.cellPath);
          firstLineStartRect = this.wasm.getCursorRectByPath(
            pos.sectionIndex,
            pos.parentParaIndex,
            pathJson,
            firstLineInfo.charStart,
          );
          cursorRect ??= this.wasm.getCursorRectByPath(
            pos.sectionIndex,
            pos.parentParaIndex,
            pathJson,
            pos.charOffset,
          );
        } else {
          firstLineStartRect = this.wasm.getCursorRectInCell(
            pos.sectionIndex,
            pos.parentParaIndex,
            controlIndex,
            cellIndex,
            cellParaIndex,
            firstLineInfo.charStart,
          );
          cursorRect ??= this.wasm.getCursorRectInCell(
            pos.sectionIndex,
            pos.parentParaIndex,
            controlIndex,
            cellIndex,
            cellParaIndex,
            pos.charOffset,
          );
        }

        const hangingPx = computeHangingIndentPx(cursorRect.x, firstLineStartRect.x);
        this.executeParaFormatCommand(
          [{
            kind: 'cell',
            sec: pos.sectionIndex,
            parentPara: pos.parentParaIndex,
            controlIdx: controlIndex,
            cellIdx: cellIndex,
            cellParaIdx: cellParaIndex,
          }],
          { indent: -paragraphLengthFromPx(hangingPx) },
        );
        return true;
      }

      const firstLineInfo = this.wasm.getLineInfo(pos.sectionIndex, pos.paragraphIndex, 0);
      firstLineStartRect = this.wasm.getCursorRect(
        pos.sectionIndex,
        pos.paragraphIndex,
        firstLineInfo.charStart,
      );
      cursorRect ??= this.wasm.getCursorRect(pos.sectionIndex, pos.paragraphIndex, pos.charOffset);

      const hangingPx = computeHangingIndentPx(cursorRect.x, firstLineStartRect.x);
      this.executeParaFormatCommand(
        [{ kind: 'body', sec: pos.sectionIndex, para: pos.paragraphIndex }],
        { indent: -paragraphLengthFromPx(hangingPx) },
      );
      return true;
    } catch (err) {
      console.warn('[InputHandler] Shift+Tab hanging indent 실패:', err);
      return false;
    }
  }

  /** 커서 위치 서식 상태를 Toolbar에 알린다 */
  private emitCursorFormatState(): void {
    if (!this.active) return;
    try {
      const props = this.getCharPropertiesAtCursor();
      this.eventBus.emit('cursor-format-changed', props);
    } catch {
      // 문서 없거나 위치 초과 시 무시
    }
    // 문단 속성 (눈금자 마커용) + 스타일
    try {
      const pos = this.cursor.getPosition();
      const inFootnote = this.cursor.isInFootnote();
      const inCell = !inFootnote && pos.parentParaIndex !== undefined;
      // 문단 모양 대화상자와 같은 리더를 쓴다. 여기에 갈래를 따로 두면 문맥이 하나 빠져도
      // 컴파일이 통과하고, 실제로 머리말/꼬리말 갈래가 빠져 있었다 — 머리말 편집 중 툴바와
      // 눈금자가 본문 문단 값을 보여줬다(대화상자는 머리말 값을 정확히 읽는데).
      const paraProps = this.getParaProperties();
      this.eventBus.emit('cursor-para-changed', paraProps);

      // 스타일 드롭다운 갱신용
      try {
        const styleInfo = inCell
          ? this.wasm.getCellStyleAt(
              pos.sectionIndex, pos.parentParaIndex!, pos.controlIndex!,
              pos.cellIndex!, pos.cellParaIndex!,
            )
          : this.wasm.getStyleAt(pos.sectionIndex, pos.paragraphIndex);
        this.eventBus.emit('cursor-style-changed', styleInfo);
      } catch { /* 스타일 조회 실패 시 무시 */ }

      // 셀 영역 정보 (눈금자 셀 너비 표시용)
      // getTableCellBboxes는 대형/중첩 표에서 수 초 동안 main thread를 막을 수 있다.
      // 일반 커서 이동/텍스트 입력 경로에서는 새 bbox 조회를 하지 않고, 표 hover/resize 경로에서
      // 이미 확보한 캐시가 있을 때만 재사용한다.
      if (inCell) {
        const cellKey = `${pos.sectionIndex}:${pos.parentParaIndex}:${pos.controlIndex}:${pos.cellIndex}`;
        if (cellKey !== this.lastCellKey) {
          this.lastCellKey = cellKey;
          const sec = pos.sectionIndex;
          const ppi = pos.parentParaIndex!;
          const ci = pos.controlIndex!;
          const cellIdx = pos.cellIndex!;
          const cached = this.cachedTableRef?.sec === sec
            && this.cachedTableRef.ppi === ppi
            && this.cachedTableRef.ci === ci
            ? this.cachedCellBboxes
            : null;
          const bbox = cached?.find(b => b.cellIdx === cellIdx);
          if (bbox) {
            this.eventBus.emit('cursor-cell-changed', {
              inCell: true, cellX: bbox.x, cellWidth: bbox.w,
            });
          } else {
            this.eventBus.emit('cursor-cell-changed', { inCell: false });
          }
        }
      } else if (this.lastCellKey !== null) {
        this.lastCellKey = null;
        this.eventBus.emit('cursor-cell-changed', { inCell: false });
      }
    } catch {
      // 무시
    }
  }

  /**
   * 선택 영역을 삭제한다.
   *
   * @param options.deferRecord true 이면 히스토리 기록 없이 직접 실행만 한다 —
   *   붙여넣기 등에서 스냅샷 콜백 안에 들어갈 때 사용. 호출자가 SnapshotCommand 로
   *   기록하므로 중복 엔트리를 방지한다.
   */
  private getNonEmptyHeaderFooterSelection(): ReturnType<CursorState['getHeaderFooterSelectionOrdered']> {
    const selection = this.cursor.getHeaderFooterSelectionOrdered();
    if (!selection) return null;
    return CursorState.compareHeaderFooterPositions(selection.start, selection.end) === 0
      ? null
      : selection;
  }

  private headerFooterSelectionSnapshot(
    selection: NonNullable<ReturnType<CursorState['getHeaderFooterSelectionOrdered']>>,
  ): HeaderFooterSelectionSnapshot {
    return {
      mode: 'headerFooter',
      start: { ...selection.start },
      end: { ...selection.end },
      previewPage: selection.previewPage,
    };
  }

  /**
   * 현재 HF 선택(없으면 접힌 캐럿)을 코어의 원자 범위 primitive로 치환한다.
   * typing/IME/paste는 선택을 복원하지 않고, delete/cut만 undo용 선택을 보관한다.
   */
  private replaceHeaderFooterSelection(
    replacementText: string,
    options: {
      operationType: string;
      restoreSelectionOnUndo?: boolean;
      allowCollapsed?: boolean;
    },
  ): boolean {
    if (!this.cursor.isInHeaderFooter()) return false;
    const ordered = this.getNonEmptyHeaderFooterSelection();
    if (!ordered && options.allowCollapsed !== true) return false;
    if (!ordered && replacementText.length === 0) return false;

    const isHeader = this.cursor.headerFooterMode === 'header';
    const target = {
      sectionIdx: this.cursor.hfSectionIdx,
      isHeader,
      applyTo: this.cursor.hfApplyTo,
    };
    const collapsed = {
      sectionIdx: target.sectionIdx,
      isHeader: target.isHeader,
      applyTo: target.applyTo,
      paraIdx: this.cursor.hfParaIdx,
      charOffset: this.cursor.hfCharOffset,
    };
    const start = ordered?.start ?? collapsed;
    const end = ordered?.end ?? collapsed;
    const previewPage = this.cursor.hfPreviewPage;
    const contextBefore: EditContext = {
      mode: 'headerFooter',
      ...target,
      paraIdx: this.cursor.hfParaIdx,
      charOffset: this.cursor.hfCharOffset,
      previewPage,
    };
    const selectionBefore = ordered && options.restoreSelectionOnUndo
      ? this.headerFooterSelectionSnapshot(ordered)
      : null;
    const bodyPosition = this.cursor.getPosition();
    let result: { ok: boolean; hfParaIndex: number; charOffset: number } | null = null;
    let succeeded = false;

    this.cursor.clearSelection();
    try {
      this.executeOperation({
        kind: 'snapshot',
        operationType: options.operationType,
        editContext: contextBefore,
        editContextAfter: () => {
          if (!result?.ok) throw new Error('HF 범위 치환 결과가 없습니다');
          return {
            mode: 'headerFooter',
            ...target,
            paraIdx: result.hfParaIndex,
            charOffset: result.charOffset,
            previewPage,
          };
        },
        selectionBefore,
        operation: (wasm) => {
          result = wasm.replaceRangeInHeaderFooter(
            target.sectionIdx,
            target.isHeader,
            target.applyTo,
            start.paraIdx,
            start.charOffset,
            end.paraIdx,
            end.charOffset,
            replacementText,
          );
          if (!result.ok) throw new Error('HF 범위 치환을 코어가 거부했습니다');
          succeeded = true;
          return { ...bodyPosition };
        },
      });
      return succeeded;
    } catch (err) {
      if (ordered) {
        this.cursor.selectHeaderFooterRange(
          ordered.start,
          ordered.end,
          ordered.previewPage,
        );
      }
      console.warn('[InputHandler] HF 범위 치환 실패:', err);
      return false;
    }
  }

  /** [hwpx-cowork] 2026-12-29 각주·미주 안에서 실제로 고른 범위(누르기만 한 접힌 선택은 null) */
  private getNonEmptyFootnoteSelection(): ReturnType<CursorState['getFootnoteSelectionOrdered']> {
    const selection = this.cursor.isInFootnote() ? this.cursor.getFootnoteSelectionOrdered() : null;
    return selection && CursorState.compareFootnotePositions(selection.start, selection.end) !== 0 ? selection : null;
  }

  /**
   * [hwpx-cowork] 2026-12-29 각주·미주에서 고른 글(없으면 접힌 캐럿)을 바꾼다. 종전에는 각주 선택을 아무도 보지 않아 친 글이 끼어들고
   * Delete 는 한 글자만 지웠다. 스냅샷 하나라 되돌리기 한 번에 글자 모양까지 돌아온다.
   * 여러 문단이면 앞 문단에 이어 붙이고(한/글과 같다), 글의 줄 바꿈은 문단으로 나눈다 — 문단 수가 달라진 각주는 서버가 각주째 옮긴다
   * (engine/doc.js diffDocs, 2026-12-29).
   */
  private replaceFootnoteSelection(text: string, options: { operationType: string; allowCollapsed?: boolean }): boolean {
    const cur = this.cursor;
    if (!cur.isInFootnote()) return false;
    const selected = this.getNonEmptyFootnoteSelection();
    if (!selected && (!options.allowCollapsed || !text)) return false;
    const [sec, para, ctrl] = [cur.fnSectionIdx, cur.fnParaIdx, cur.fnControlIdx];
    const caret = { fnParaIdx: cur.fnInnerParaIdx, charOffset: cur.fnCharOffset };
    const { start, end } = selected ?? { start: caret, end: caret };
    const context = (at: { fnParaIdx: number; charOffset: number }): EditContext => ({
      mode: 'footnote', sectionIdx: sec, paraIdx: para, controlIdx: ctrl,
      footnoteIndex: cur.fnFootnoteIndex, pageNum: cur.fnPageNum, innerParaIdx: at.fnParaIdx, charOffset: at.charOffset,
    });
    const bodyPosition = cur.getPosition();
    const after = { ...start };
    try {
      this.executeOperation({
        kind: 'snapshot',
        operationType: options.operationType,
        editContext: context(caret),
        editContextAfter: () => context(after),
        operation: (wasm) => {
          const texts = wasm.getFootnoteInfo(sec, para, ctrl).texts;
          const cut = (p: number, from: number, to: number) => {
            if (to > from) wasm.deleteTextInFootnote(sec, para, ctrl, p, from, to - from);
          };
          const length = (p: number) => Array.from(texts[p] ?? '').length;
          if (start.fnParaIdx === end.fnParaIdx) cut(start.fnParaIdx, start.charOffset, end.charOffset);
          else {
            cut(end.fnParaIdx, 0, end.charOffset);
            for (let p = end.fnParaIdx - 1; p > start.fnParaIdx; p--) cut(p, 0, length(p));
            cut(start.fnParaIdx, start.charOffset, length(start.fnParaIdx));
            for (let n = end.fnParaIdx - start.fnParaIdx; n > 0; n--) wasm.mergeParagraphInFootnote(sec, para, ctrl, start.fnParaIdx + 1);
          }
          text.split(/\r\n?|\n/).forEach((line, i) => {
            if (i > 0) {
              after.fnParaIdx = wasm.splitParagraphInFootnote(sec, para, ctrl, after.fnParaIdx, after.charOffset).fnParaIndex;
              after.charOffset = 0;
            }
            if (!line) return;
            wasm.insertTextInFootnote(sec, para, ctrl, after.fnParaIdx, after.charOffset, line);
            after.charOffset += Array.from(line).length;
          });
          // 실패하면 고른 것이 그대로 남도록 끝까지 된 뒤에 푼다
          cur.clearSelection();
          return { ...bodyPosition };
        },
      });
      this.selectionRenderer.clear();
      return true;
    } catch (err) {
      console.warn('[InputHandler] 각주 범위 바꾸기 실패:', err);
      return false;
    }
  }

  /** [hwpx-cowork] 2026-12-29 각주에서 고른 글 위 한글 조합 — 지우기와 조합 글을 되돌리기 하나로 묶는다(머리말/꼬리말과 같은 길) */
  private beginFootnoteSelectionComposition(): boolean {
    this.headerFooterSelectionComposition = this.replaceFootnoteSelection('', { operationType: 'replaceSelectionInFootnote' });
    return this.headerFooterSelectionComposition;
  }

  /** IME 조합 시작 전 선택 삭제를 최종 조합 문자열과 같은 snapshot에 묶는다. */
  private beginHeaderFooterSelectionComposition(): boolean {
    const started = this.replaceHeaderFooterSelection('', {
      operationType: 'replaceSelectionInHeaderFooter',
      restoreSelectionOnUndo: false,
    });
    this.headerFooterSelectionComposition = started;
    return started;
  }

  /** 조합 raw mutation이 끝난 뒤 snapshot의 redo 문맥을 최종 HF 캐럿으로 확정한다. */
  private finishHeaderFooterSelectionComposition(): boolean {
    if (!this.headerFooterSelectionComposition) return false;
    this.headerFooterSelectionComposition = false;
    const cmd = this.history.peekUndoTop();
    if (!(cmd instanceof SubmodeSelectionSnapshotCommand)) return true;
    if (this.cursor.isInFootnote()) { // [hwpx-cowork] 2026-12-29
      cmd.updateContextAfter({
        mode: 'footnote', sectionIdx: this.cursor.fnSectionIdx, paraIdx: this.cursor.fnParaIdx, controlIdx: this.cursor.fnControlIdx,
        footnoteIndex: this.cursor.fnFootnoteIndex, pageNum: this.cursor.fnPageNum,
        innerParaIdx: this.cursor.fnInnerParaIdx, charOffset: this.cursor.fnCharOffset,
      });
      return true;
    }
    cmd.updateContextAfter({
      mode: 'headerFooter',
      sectionIdx: this.cursor.hfSectionIdx,
      isHeader: this.cursor.headerFooterMode === 'header',
      applyTo: this.cursor.hfApplyTo,
      paraIdx: this.cursor.hfParaIdx,
      charOffset: this.cursor.hfCharOffset,
      previewPage: this.cursor.hfPreviewPage,
    });
    return true;
  }

  private deleteSelection(options?: { deferRecord?: boolean }): void {
    if (this.cursor.isInFootnote()) { // [hwpx-cowork] 2026-12-29 각주 안의 선택
      if (!options?.deferRecord && this.canDeleteSelectionInFormMode()) this.replaceFootnoteSelection('', { operationType: 'deleteSelectionInFootnote' });
      return;
    }
    const hfSelection = this.getNonEmptyHeaderFooterSelection();
    if (hfSelection) {
      // HF paste는 별도 원자 치환 경로를 사용하므로 deferRecord로 분리 삭제하지 않는다.
      if (options?.deferRecord) return;
      this.replaceHeaderFooterSelection('', {
        operationType: 'deleteSelectionInHeaderFooter',
        restoreSelectionOnUndo: true,
      });
      return;
    }
    const sel = this.cursor.getSelectionOrdered();
    if (!sel) return;
    if (!this.canDeleteSelectionInFormMode()) return;

    // [Task #3416] F3 블록이면 확장 단계도 함께 기록한다 — 한컴은 undo 뒤 단계까지 되돌린다.
    const cmd = new DeleteSelectionCommand(sel.start, sel.end, this.cursor.blockSelectionPhase());
    this.cursor.clearSelection();
    if (options?.deferRecord) {
      // 붙여넣기 등 스냅샷 콜백에서 호출될 때 — 히스토리 기록 없이 직접 실행만.
      // 호출자의 SnapshotCommand 가 before-snapshot 으로 전체 undo 를 커버한다.
      //
      // 반환값을 반드시 소비해 JS 커서를 옮긴다 — getPosition() 은 내부 캐시
      // (`{ ...this.position }`)라 WASM 캐럿이 움직여도 갱신되지 않는다. 놓치면
      // 이어지는 붙여넣기가 삭제 **전** 좌표(선택 끝)에 삽입된다(실측:
      // "AAAABBBBCCCC" 에서 BBBB 선택+붙여넣기 → XYZ 가 끝에 붙는다).
      // executeOperation('command') 의 moveTo·resetPreferredX 에 해당하는 최소 배선.
      const newPos = cmd.execute(this.wasm);
      this.cursor.moveTo(newPos);
      this.cursor.resetPreferredX();
      // [hwpx-cowork] 기록하지 않는 명령의 되돌리기 자원(조각·스냅샷 — 구역을 넘으면 스냅샷)은 바로 놓는다 — 남기면
      // 붙여넣기마다 스냅샷 칸이 하나씩 샌다
      cmd.discard(this.wasm);
    } else {
      this.executeOperation({ kind: 'command', command: cmd });
    }
  }

  /**
   * [hwpx-cowork] 2026-12-28 본문 짧은 글자 넣기·지우기의 되돌리기·다시 실행 — 글자를 넣을 때와 같은 길로 한다(`replaceBodyTextLocal`, 줄 수가
   * 그대로면 쪽 배치는 밀린 일로 남긴다). 앞 글자의 밀린 배치를 먼저 끝내지 않고, 화면도 넣을 때처럼 그 쪽만 고친다. 했으면 true.
   */
  private replayTextLocally(direction: 'undo' | 'redo'): boolean {
    const command = direction === 'undo' ? this.history.peekUndoTop?.() : this.history.peekRedoTop?.();
    if (!command?.canReplayTextLocally || this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()
      || !command.canReplayTextLocally(this.wasm, direction)) return false;
    const beforePos = this.cursor.getPosition();
    const beforePageIndex = this.cursor.getRect()?.pageIndex;
    let newPos: DocumentPosition | null;
    try { newPos = direction === 'undo' ? this.history.undoTextLocally(this.wasm) : this.history.redo(this.wasm); }
    catch (error) { this.handleCharFormatError(error); return true; }
    if (!newPos) return true;
    const boundaryHandled = this.prepareTextMutationBeforeCursor(this.history.consumeLastExecutionEffects());
    this.clearTableResizeRuntimeCache();
    this.resetDerivedStateAfterHistoryJump();
    this.restoreEditContextAfterHistory(command, newPos);
    this.caretLayoutReveal.requestFor(command.type);
    // 캐럿이 다른 문단·다른 쪽에 있었으면 판정이 전체 갱신으로 보낸다(그때는 밀린 배치도 끝낸다).
    this.refreshAfterOperation(undefined, 'auto', command.type, beforePos, newPos, {
      ...command.getPageLocalTextEditOptions?.(),
      beforePageIndex,
      afterPageIndex: this.cursor.getRect()?.pageIndex,
    }, boundaryHandled);
    return true;
  }

  /** Undo 처리 */
  private handleUndo(): void {
    this.withCommandErrorBoundary('undo', () => {
      if (this.replayTextLocally('undo')) return;
      this.flushDeferredPaginationIfNeeded('before-undo', false);
      let newPos: DocumentPosition | null;
      try { newPos = this.history.undo(this.wasm); }
      catch (error) { this.handleCharFormatError(error); return; }
      if (newPos) {
        this.prepareTextMutationBeforeCursor(IMMEDIATE_TEXT_MUTATION_EFFECTS);
        this.clearTableResizeRuntimeCache();
        const preservePosition = this.history.peekRedoTop() instanceof BodyRangeFormatCommand;
        if (preservePosition) {
          // [hwpx-cowork] 본문 범위 서식은 글자 주소를 바꾸지 않는다. 현재 선택과 화면을 유지한다.
          this.caretLayoutReveal.clear();
        } else {
          this.resetDerivedStateAfterHistoryJump();
          this.restoreEditContextAfterHistory(this.history.peekRedoTop(), newPos);
          this.restoreSelectionAfterUndo(this.history.peekRedoTop());
        }
        this.caretLayoutReveal.requestFor(this.history.peekRedoTop()?.type ?? '');
        this.afterEdit(true, preservePosition);
      }
    });
  }

  /** Redo 처리 */
  private handleRedo(): void {
    this.withCommandErrorBoundary('redo', () => {
      if (this.replayTextLocally('redo')) return;
      this.flushDeferredPaginationIfNeeded('before-redo', false);
      let newPos: DocumentPosition | null;
      try { newPos = this.history.redo(this.wasm); }
      catch (error) { this.handleCharFormatError(error); return; }
      if (newPos) {
        const boundaryHandled = this.prepareTextMutationBeforeCursor(
          this.history.consumeLastExecutionEffects(),
        );
        this.clearTableResizeRuntimeCache();
        const preservePosition = this.history.peekUndoTop() instanceof BodyRangeFormatCommand;
        if (preservePosition) {
          this.caretLayoutReveal.clear();
        } else {
          this.resetDerivedStateAfterHistoryJump();
          this.restoreEditContextAfterHistory(this.history.peekUndoTop(), newPos);
          this.restoreSelectionAfterRedo(this.history.peekUndoTop());
        }
        this.caretLayoutReveal.requestFor(this.history.peekUndoTop()?.type ?? '');
        this.afterEdit(!boundaryHandled, preservePosition);
      }
    });
  }

  /**
   * [Task #2337] undo/redo 후 편집 컨텍스트(본문 vs HF/FN) 복원.
   *
   * 본문 커맨드(editContext 없음)는 기존대로 HF/FN 모드를 빠져나오고 본문 커서를
   * 이동한다. HF/FN 편집 커맨드는 해당 모드로 (재)진입해 커서 오프셋을 복원하며,
   * 이때 본문 moveTo 는 건너뛴다(HF/FN 커서는 별도 상태라 본문 위치 이동이 부적합).
   * 모드 전환 시 mode-change 이벤트를 emit 해 툴바/오버레이가 따라오게 한다.
   * enterHeaderFooterMode/enterFootnoteMode 는 _savedBodyPosition 을 덮어쓰므로 이미
   * 같은 모드일 때는 재진입하지 않고 switch/set 만 한다.
   */
  private restoreEditContextAfterHistory(cmd: EditCommand | null, bodyPos: DocumentPosition): void {
    const ctx: EditContext | null = cmd?.editContext?.() ?? null;

    if (ctx?.mode === 'headerFooter') {
      if (this.cursor.isInFootnote()) {
        this.cursor.exitFootnoteMode();
        this.eventBus.emit('footnoteModeChanged', false);
      }
      const sameTarget = this.cursor.isInHeaderFooter()
        && this.cursor.hfSectionIdx === ctx.sectionIdx
        && (this.cursor.headerFooterMode === 'header') === ctx.isHeader
        && this.cursor.hfApplyTo === ctx.applyTo;
      if (!sameTarget) {
        if (this.cursor.isInHeaderFooter()) {
          this.cursor.switchHeaderFooterTarget(
            ctx.isHeader,
            ctx.sectionIdx,
            ctx.applyTo,
            ctx.previewPage,
          );
        } else {
          this.cursor.enterHeaderFooterMode(
            ctx.isHeader,
            ctx.sectionIdx,
            ctx.applyTo,
            ctx.previewPage,
          );
        }
        // 진입/전환 양쪽 모두 mode-change 를 알려 툴바/오버레이가 stale 하지 않게 한다.
        emitHeaderFooterModeChanged(this.eventBus, this.cursor);
      }
      this.cursor.setHfCursorPosition(ctx.paraIdx, ctx.charOffset);
      return;
    }

    if (ctx?.mode === 'footnote') {
      if (this.cursor.isInHeaderFooter()) {
        this.cursor.exitHeaderFooterMode();
        emitHeaderFooterModeChanged(this.eventBus, this.cursor);
      }
      const sameTarget = this.cursor.isInFootnote()
        && this.cursor.fnSectionIdx === ctx.sectionIdx
        && this.cursor.fnParaIdx === ctx.paraIdx
        && this.cursor.fnControlIdx === ctx.controlIdx;
      if (!sameTarget) {
        if (this.cursor.isInFootnote()) this.cursor.exitFootnoteMode();
        this.cursor.enterFootnoteMode(ctx.sectionIdx, ctx.paraIdx, ctx.controlIdx, ctx.footnoteIndex, ctx.pageNum);
        this.eventBus.emit('footnoteModeChanged', true);
      }
      this.cursor.setFnCursorPosition(ctx.innerParaIdx, ctx.charOffset);
      return;
    }

    // 본문 커맨드 — HF/FN 모드였으면 빠져나오고 본문 커서 이동.
    if (this.cursor.isInHeaderFooter()) {
      this.cursor.exitHeaderFooterMode();
      emitHeaderFooterModeChanged(this.eventBus, this.cursor);
    }
    if (this.cursor.isInFootnote()) {
      this.cursor.exitFootnoteMode();
      this.eventBus.emit('footnoteModeChanged', false);
    }
    this.cursor.moveTo(bodyPos);
  }

  /**
   * [Task #2303 → #2339] 히스토리 점프(undo/redo)는 문단/컨트롤 구성을 되돌리므로,
   * 위치 기반 파생 상태가 이전 문서를 가리킨 채 stale 로 남아 다음 조작에서 WASM 예외나
   * 무언 오편집을 일으킨다. 커서-소유 파생 상태(개체/표 선택·텍스트 선택·셀 블록 선택)를
   * 여기서 일괄 해제하고, 외부 모듈(find-dialog 등)이 정리할 수 있도록 'history-jumped'
   * 를 emit 한다. 이후 stale 파생 상태는 handleUndo/Redo 수정 없이 이 이벤트를 구독만
   * 하면 된다(계급 2 근절·확장점). 비선택/비활성 항목은 no-op.
   */
  private resetDerivedStateAfterHistoryJump(): void {
    // [#2303] 위치 기반 개체/표 선택 ref({sec, ppi, ci})는 undo 로 어긋나 이후 개체 속성
    // 커맨드가 WASM 예외("지정된 컨트롤이 그림이 아닙니다")로 실패 → 선택 모드 해제.
    if (this.cursor.isInPictureObjectSelection()) {
      this.cursor.exitPictureObjectSelection();
      this.pictureObjectRenderer?.clear();
      this.eventBus.emit('picture-object-selection-changed', false);
    }
    if (this.cursor.isInTableObjectSelection()) {
      this.cursor.exitTableObjectSelection();
      this.eventBus.emit('table-object-selection-changed', false);
    }
    // [#2339] 텍스트 선택 anchor/focus 는 undo 로 축소된 문서에서 유령 범위가 되어 이후
    // Bold/Backspace 시 WASM 예외·본 적 없는 범위 무언 삭제를 유발한다. 본문 블록 선택
    // (F3 확장 단계·F5)도 _blockSelectionMode/_expandPhase 가 stale 로 남으면 이후 F5 첫
    // 입력이 모드 종료에만 소비되고 F3 이 미처리 단계로 넘어가므로, 선택만이 아니라 단계까지
    // 초기화하는 exitBlockSelectionMode 로 해제(내부에서 clearSelection 수행 — 안전 최소).
    this.cursor.exitBlockSelectionMode();
    // [#2339] F5 셀 블록 선택은 커서 ctx 해제만으로 stale 병합을 막지만, 하이라이트 DIV 는
    // 렌더러 clear 까지 해야 사라진다(afterEdit·document-changed 경로가 셀 렌더러 미처리) →
    // 고스트 오버레이 제거를 위해 렌더러도 함께 clear.
    this.cursor.exitCellSelectionMode();
    this.cellSelectionRenderer?.clear();
    // [#2339] 외부 위치-기반 파생 상태(find currentHit 등)를 구독으로 정리하는 확장점.
    this.eventBus.emit('history-jumped');
  }

  /**
   * [Task #3416] undo 뒤 "지우기 전 선택" 을 되살린다.
   *
   * 한컴 2024 실측 — 선택을 지우고 undo 하면 지우기 전 범위가 그대로 복원되고(캐럿은 선택 끝),
   * redo 하면 해제된다. 선택 위에 타이핑해 대체한 경우의 undo 는 복원하지 않는다. 그래서 이
   * 복원은 `selectionBefore()` 를 구현한 커맨드(선택 삭제)에만 걸리고, 나머지는
   * `resetDerivedStateAfterHistoryJump` 의 해제가 그대로 최종 상태다.
   *
   * **복원 전에 현재 문서에서 유효한 범위인지 반드시 확인한다.** #2339 가 해제를 넣은 이유가
   * 유령 범위이기 때문이다 — 문서에 없는 anchor/focus 를 세우면 이후 Bold·Backspace 가 본 적
   * 없는 범위를 만진다. 유효하지 않으면 해제된 상태로 둔다(종전 동작).
   */
  private restoreSelectionAfterUndo(cmd: EditCommand | null): void {
    const range = cmd?.selectionBefore?.();
    if (!range) return;
    if ('mode' in range) {
      if (range.mode === 'headerFooter') {
        this.cursor.selectHeaderFooterRange(range.start, range.end, range.previewPage);
      } else if (range.mode === 'cellBlock') {
        // [Task #6741] 한컴은 셀 블록에서 지운 뒤 되돌리면 지우기 전 블록을 되살린다(실측).
        // `resetDerivedStateAfterHistoryJump` 가 방금 해제한 것을 여기서 다시 세운다 —
        // F3 확장 단계를 본문 범위와 같은 호출로 되살리는 것과 같은 자리다.
        // 표가 사라졌거나 범위가 밖으로 나가면 `restoreCellSelection` 이 거절한다(#2339 규약).
        if (this.cursor.restoreCellSelection(range.state)) {
          this.caret.hide();
          this.selectionRenderer.clear();
          this.updateCellSelection();
        }
      }
      return;
    }
    // [hwpx-cowork] 구역을 걸치는 범위도 한 구역 안과 같게 되살린다 — 구역을 넘는 지우기를 되돌리면 구역이 다시
    // 나뉘고 지운 범위가 그대로 선택된다(docs/SECTIONS.md). 종전에는 한 구역 안에서만 되살렸다.
    // 범위가 현재 문서에 실재하는지는 `selectRange` 가 판정하고 거절한다(#2339 유령 범위
    // 차단은 anchor/focus 소유자의 계약이다). 거절되면 해제된 상태 그대로 둔다.
    // 블록 단계는 범위와 같은 호출로 세운다 — `resetDerivedStateAfterHistoryJump` 의
    // `exitBlockSelectionMode()` 가 방금 0 으로 되돌린 것을 여기서 되살린다.
    this.cursor.selectRange(range.start, range.end, range.blockPhase);
  }

  /** redo 뒤 선택 유지가 명시된 명령(HF 부분 서식)의 범위를 복원한다. */
  private restoreSelectionAfterRedo(cmd: EditCommand | null): void {
    const range = cmd?.selectionAfter?.();
    if (!range) return;
    if ('mode' in range && range.mode === 'headerFooter') {
      this.cursor.selectHeaderFooterRange(range.start, range.end, range.previewPage);
    }
  }

  /**
   * 편집 작업 통합 라우터.
   * 호출부는 OperationDescriptor로 "무엇을 하려는가"만 서술하고,
   * 라우터가 적절한 Undo 전략을 자동 선택한다.
   */
  private commandErrors: CommandErrorBoundary | null = null;
  private readCommandDirty: (() => boolean) | null = null;
  private insideCommandBoundary = false;

  configureCommandErrors(options: { isDirty(): boolean; render(): Promise<void>; publish(payload: CommandErrorV1): void }): void {
    this.readCommandDirty = options.isDirty;
    this.commandErrors = new CommandErrorBoundary({
      generation: () => this.wasm.documentGeneration,
      refresh: async () => {
        await options.render();
        this.updateCaret();
        this.updateViewportOverlayPositions();
      },
      probe: () => {
        if (this.wasm.pageCount < 1 || this.wasm.getSectionCount() < 1) throw new Error('Document unavailable');
        this.cursor.updateRect(true);
        if (!this.cursor.getRect()) throw new Error('Cursor geometry unavailable');
      },
      publish: options.publish,
    });
  }

  getCommandErrorState() { return this.commandErrors?.state() ?? null; }

  private withCommandErrorBoundary(operation: string, run: () => void): void {
    if (!this.commandErrors || this.insideCommandBoundary) { run(); return; }
    const boundary = this.commandErrors;
    boundary.assertReady();
    const sessionId = boundary.sessionId();
    const cursor = this.cursor.recoveryCheckpoint();
    const historyUnchanged = this.history.recoveryCheckpoint();
    const dirty = this.readCommandDirty!();
    const readEditing = () => ({
      pendingCharShape: this.pendingCharShape, pendingCharShapeAnchor: this.pendingCharShapeAnchor,
      fieldStartExitKey: this.fieldStartExitKey, fieldEndExitKey: this.fieldEndExitKey,
      pastedFieldEndOutsidePending: this.pastedFieldEndOutsidePending,
    });
    const editing = structuredClone(readEditing());
    // IME와 지연 pagination의 실행 중 상태는 v1의 성공 증거에 포함되지 않는다.
    const eligible = !this.isComposing && !this.deferredPaginationPending;
    this.history.lastFailureRecovery = 'unknown';
    this.insideCommandBoundary = true;
    try { run(); }
    catch (cause) {
      // [hwpx-cowork] 2026-12-30 고치기 전에 거절된 명령은 조합·미룬 쪽 나눔과 상관없이 문서를 건드리지 않았다.
      const outcome = this.history.lastFailureRecovery as RollbackOutcome;
      throw boundary.fail(operation, cause, eligible || outcome === 'rejected' ? outcome : 'unknown', {
        restoreEditing: () => {
          cursor.restore();
          Object.assign(this, structuredClone(editing));
          this.pendingFocusedPagePatch = null;
          this.lastCellKey = null;
          this.protectedCellHitCache = null;
          this.clearTableResizeRuntimeCache();
        },
        editingUnchanged: () => cursor.unchanged() && JSON.stringify(readEditing()) === JSON.stringify(editing),
        historyUnchanged,
        dirtyUnchanged: () => this.readCommandDirty!() === dirty,
      }, sessionId);
    } finally { this.insideCommandBoundary = false; }
  }

  private handleCharFormatError(error: unknown): void {
    if (this.commandErrors) throw error;
    if (!isCharFormatError(error)) throw error;
    console.error(error);
    if (error instanceof CharFormatRecoveryError) {
      // 실패하더라도 부분 변경은 실제 상태다. 화면과 dirty/history UI를 갱신한다.
      this.prepareTextMutationBeforeCursor(IMMEDIATE_TEXT_MUTATION_EFFECTS);
      this.resetDerivedStateAfterHistoryJump();
      this.afterEdit();
    }
    alert(error.message);
  }

  executeOperation(desc: OperationDescriptor): void {
    // [hwpx-cowork] 2026-12-15 읽기 전용 필드(문서 정보) 안 편집은 한/글처럼 조용히 아무 일도 하지 않는다
    if (this.readOnlyFieldRejects(desc)) return;
    this.withCommandErrorBoundary(desc.kind === 'snapshot' ? desc.operationType : desc.command.type, () => {
      if (!this.isOperationAllowedInEditMode(desc)) {
        if (!this.commandErrors) return;
        this.history.lastFailureRecovery = 'rejected';
        throw new Error('현재 편집 모드에서는 명령을 실행할 수 없습니다.');
      }
      switch (desc.kind) {
        case 'command': {
          const beforePos = this.cursor.getPosition();
          const beforePageIndex = this.cursor.getRect()?.pageIndex;
          const keepFieldStartOutside = (desc.command.type === 'insertText' || desc.command.type === 'deleteText')
            && this.isExitedFieldStartPosition(beforePos);
          if (keepFieldStartOutside) {
            this.wasm.clearActiveField();
          }
          let newPos: DocumentPosition;
          try { newPos = this.history.execute(desc.command, this.wasm); }
          catch (error) { this.handleCharFormatError(error); return; }
          if (desc.command.type === 'splitParagraph' && desc.command.isNoOp?.()) break;
          const boundaryHandled = this.prepareTextMutationBeforeCursor(
            this.history.consumeLastExecutionEffects(),
          );
          // 글자/문단 서식 변경은 문서 구조 불변 → 선택 영역 유지
          if (desc.command.type !== 'applyCharFormat' && desc.command.type !== 'applyParaFormat') {
            this.cursor.moveTo(newPos);
            this.cursor.resetPreferredX();
          } else if (this.isPageOnScreen(beforePageIndex)) {
            // [hwpx-cowork] 2026-12-30 글 폭이 바뀌었다 — 캐럿 자리는 그대로여도 화면 좌표는 다시 잰다(옛 자리에 남아 글 가운데에 서 있었다).
            // 모두 선택처럼 캐럿이 화면 밖 먼 쪽에 있으면 재지 않는다(그 쪽까지 조판을 부른다).
            this.cursor.updateRect();
          }
          // [#4162] 삽입으로 캐럿이 전진한 것은 "이동"이 아니므로 예약을 이어간다.
          if (desc.command.type === 'insertText') {
            this.advancePendingCharShapeAnchor(beforePos, newPos);
          }
          if (keepFieldStartOutside) {
            this.markCurrentFieldStartOutside();
          }
          this.caretLayoutReveal.requestFor(desc.command.type);
          this.refreshAfterOperation(desc.meta?.refresh, 'auto', desc.command.type, beforePos, newPos, {
            ...desc.command.getPageLocalTextEditOptions?.(),
            beforePageIndex,
            afterPageIndex: this.cursor.getRect()?.pageIndex,
          }, boundaryHandled);
          break;
        }
        case 'snapshot': {
          const cursorBefore = this.cursor.getPosition();
          // 일반 snapshot은 구조 편집의 본문 복귀 의미를 유지한다. HF/FN 안에서만
          // 문맥을 보존하는 전용 명령을 써서 undo/redo의 대상 범위를 호출부가 드러낸다.
          const hasSelectionContext = desc.editContext !== undefined
            && (
              desc.editContextAfter !== undefined
              || desc.selectionBefore !== undefined
              || desc.selectionAfter !== undefined
            );
          const cmd = desc.editContext
            ? hasSelectionContext
              ? new SubmodeSelectionSnapshotCommand(
                  desc.operationType,
                  cursorBefore,
                  cursorBefore,
                  desc.operation,
                  desc.editContext,
                  desc.editContextAfter ?? desc.editContext,
                  desc.selectionBefore ?? null,
                  desc.selectionAfter ?? null,
                )
              : new SubmodeSnapshotCommand(
                  desc.operationType,
                  cursorBefore,
                  cursorBefore,
                  desc.operation,
                  desc.editContext,
                )
            : new SnapshotCommand(
                desc.operationType,
                cursorBefore,
                cursorBefore,
                desc.operation,
                desc.selectionBefore ?? null,
                desc.captureBefore, // [hwpx-cowork] 실제 page:break 명령만 전달한다.
              );
          const newPos = this.history.execute(cmd, this.wasm);
          const markPastedFieldEndOutside = this.pastedFieldEndOutsidePending;
          // 무변경 경로에서도 pending 플래그는 소비한다 — 남겨 두면 다음 연산으로 샌다.
          this.pastedFieldEndOutsidePending = false;
          // [Task #2370] operation 이 무변경(null)을 알리면 기록도 리프레시도 없다.
          // 문서가 그대로이므로 다시 그릴 것이 없고, 커서도 움직이지 않았다.
          if (cmd.isNoOp()) break;
          if (desc.ownsPriorTextPagination) this.prepareTextMutationBeforeCursor(IMMEDIATE_TEXT_MUTATION_EFFECTS);
          if (cmd instanceof SubmodeSelectionSnapshotCommand) {
            this.restoreEditContextAfterHistory(cmd, newPos);
            this.restoreSelectionAfterRedo(cmd);
          } else {
            this.cursor.moveTo(newPos);
            this.cursor.resetPreferredX();
          }
          this.caretLayoutReveal.requestFor(desc.operationType);
          if (markPastedFieldEndOutside) {
            this.markCurrentFieldEndOutside();
          }
          this.refreshAfterOperation(desc.meta?.refresh, 'full', desc.operationType, cursorBefore, newPos);
          break;
        }
        case 'record': {
          const pos = this.cursor.getPosition();
          this.history.recordWithoutExecute(desc.command, this.wasm);
          this.refreshAfterOperation(desc.meta?.refresh, 'none', desc.command.type, pos, pos);
          // [hwpx-cowork] 'record' 는 이미 적용된 문서 변경이다(그림 끌어 크기·위치 바꾸기, Shift+방향키 크기, 표 옮기기 …).
          // 그리기 갱신은 호출부가 하지만 변경 알림이 없어 편집 감시(cowork 플러그인 자동 저장·실시간 밀어 넣기)가 몰랐다 —
          // 그림 크기를 줄이고 [저장]·[한글로 저장]을 눌러도 서버에 가지 않던 원인. 이미 알린 편집이 한 번 더
          // 알려져도 저장 예약이 한 번 더 미뤄질 뿐이다.
          this.eventBus.emit('document-mutated', 'record');
          break;
        }
      }
    });
  }

  /**
   * document-agent 전용 two-phase snapshot 경로.
   *
   * 기존 executeOperation은 history commit 직후 document event로 비동기 render를 예약한다.
   * exact command는 host 응답 전에 실제 visible page render가 성공해야 하므로, snapshot을
   * history에 올린 뒤 strict render를 먼저 기다리고 성공할 때만 mutation event를 commit한다.
   */
  async executeDocumentAgentOperation(
    desc: Extract<OperationDescriptor, { kind: 'snapshot' }>,
    render: () => Promise<void>,
  ): Promise<void> {
    if (!this.isOperationAllowedInEditMode(desc)) {
      throw new Error('현재 편집 모드에서는 document-agent snapshot을 실행할 수 없습니다.');
    }
    const cursorBefore = this.cursor.getPosition();
    const command = new SnapshotCommand(
      desc.operationType,
      cursorBefore,
      cursorBefore,
      desc.operation,
    );
    const newPos = this.history.execute(command, this.wasm);
    if (command.isNoOp()) {
      throw new Error('document-agent snapshot이 mutation 없이 종료되었습니다.');
    }
    this.cursor.moveTo(newPos);
    this.cursor.resetPreferredX();
    this.pendingFocusedPagePatch = null;
    this.lastCellKey = null;
    this.protectedCellHitCache = null;
    this.clearTableResizeRuntimeCache();

    try {
      await render();
      this.updateCaret();
    } catch (renderError) {
      try {
        const restored = this.history.rollbackUncommittedSnapshot(command.type, this.wasm);
        if (!restored) throw new Error('복구할 최신 snapshot을 찾을 수 없습니다.');
        this.cursor.moveTo(restored);
        this.cursor.resetPreferredX();
        await render();
        this.updateCaret();
      } catch (rollbackError) {
        throw new DocumentAgentRenderCommitError(
          new AggregateError([renderError, rollbackError]),
          false,
        );
      }
      throw new DocumentAgentRenderCommitError(renderError, true);
    }

    // commit 통지는 strict render 뒤에만 낸다. EventBus는 모든 subscriber를 실행한 뒤 첫
    // 예외를 되던지므로, 개별 observer 실패가 이미 성공한 문서 transaction을 뒤집지 않게 한다.
    try {
      this.eventBus.emit('document-mutated', 'document-agent');
    } catch (error) {
      console.error('[InputHandler] document-agent mutation observer 실패:', error);
    }
    try {
      this.eventBus.emit('document-changed', 'document-agent-rendered');
    } catch (error) {
      console.error('[InputHandler] document-agent change observer 실패:', error);
    }
  }

  /** Backspace 처리 */
  private handleBackspace(pos: DocumentPosition, inCell: boolean): void {
    _text.handleBackspace.call(this, pos, inCell);
  }

  /** Delete 처리 */
  private handleDelete(pos: DocumentPosition, inCell: boolean): void {
    _text.handleDelete.call(this, pos, inCell);
  }

  /** IME 조합 시작 */
  private onCompositionStart(): void {
    _text.onCompositionStart.call(this);
  }

  /** IME 조합 완료 — 조합 텍스트를 Command로 기록 */
  private onCompositionEnd(): void {
    _text.onCompositionEnd.call(this);
  }

  /** 위치에서 텍스트를 읽는다 (본문/셀 자동 분기) */
  private getTextAt(pos: DocumentPosition, count: number): string {
    return _text.getTextAt.call(this, pos, count);
  }

  /** 텍스트 입력 처리 (textarea input 이벤트) */
  private onInput(e?: Event): void {
    _text.onInput.call(this, e as InputEvent);
  }

  /** 위치에 텍스트를 삽입한다 (WASM 직접 호출, IME 조합용) */
  private insertTextAtRaw(pos: DocumentPosition, text: string): void {
    this.rawTextMutationEffects.add(_text.insertTextAtRaw.call(this, pos, text));
  }

  private replaceTextAtRaw(pos: DocumentPosition, deleteCount: number, text: string): void {
    this.rawTextMutationEffects.add(
      _text.replaceTextAtRaw.call(this, pos, deleteCount, text),
    );
  }

  /** 위치에서 텍스트를 삭제한다 (WASM 직접 호출, IME 조합용) */
  private deleteTextAt(pos: DocumentPosition, count: number): void {
    this.rawTextMutationEffects.add(_text.deleteTextAt.call(this, pos, count));
  }

  /** textarea에 포커스를 설정한다 (iOS 호환) */
  private focusTextarea(): void {
    if (document.querySelector('.modal-overlay')) return;
    this.textarea.focus();
  }

  /** 편집 후 처리: 재렌더링 + 캐럿 갱신 */
  private afterEdit(flushDeferredPagination = true, keepSelectionViewport = false): void {
    this.pendingFocusedPagePatch = null;
    if (flushDeferredPagination) {
      this.flushDeferredPaginationIfNeeded('before-full-edit', false);
    } else if (this.deferredPaginationPending) {
      // 경계 pre-flush 후 추가된 stable raw 입력은 즉시 재-flush하지 않고
      // 기존 작은 문서 idle 정책으로만 마무리한다.
      this.scheduleDeferredPaginationFlush();
    }
    this.lastCellKey = null; // 편집 후 셀 bbox 캐시 무효화
    this.protectedCellHitCache = null;
    // 표 구조 편집(줄/칸 삽입·삭제, 셀 합치기·나누기)은 cachedCellBboxes 의 기하와 cellIdx
    // 번호를 모두 바꾸지만, cachedTableRef 는 {sec, ppi, ci} 라 표 "정체성"만 담아 신선도
    // 검사를 그대로 통과한다. 지우지 않으면 hover marker 가 옛 경계에 그려지고
    // resolveTableResizeHit → startResizeDrag 가 옛 번호의 cellIdx 로 엉뚱한 행을 리사이즈한다.
    // undo/redo 경로가 이미 같은 이유로 이 루틴을 부른다.
    this.clearTableResizeRuntimeCache();
    this.eventBus.emit('document-mutated', 'input-handler-edit');
    this.eventBus.emit('document-changed');
    this.updateCaret(keepSelectionViewport);
  }

  /** 셀 내부 단일 텍스트 편집 후 처리: 현재 페이지 canvas만 갱신한다. */
  private afterPageLocalEdit(): void {
    const focusedPagePatch = this.pendingFocusedPagePatch;
    this.pendingFocusedPagePatch = null;
    if (this.flushDeferredPaginationForCellOverflow()) return;

    // 텍스트 입력은 셀 폭을 바꾸지 않으므로 눈금자 셀 bbox 캐시를 무효화하지 않는다.
    this.protectedCellHitCache = null;
    this.eventBus.emit('document-mutated', 'input-handler-edit');
    const pageIndex = this.cursor.getRect()?.pageIndex;
    if (typeof pageIndex === 'number' && Number.isInteger(pageIndex) && pageIndex >= 0) {
      this.eventBus.emit('document-page-invalidated', {
        pageIndex,
        reason: 'text-edit',
        ...(focusedPagePatch?.pageIndex === pageIndex ? { focusedPagePatch } : {}),
      });
    } else {
      this.eventBus.emit('document-changed');
    }
    if (this.deferredPaginationPending) {
      this.scheduleDeferredPaginationFlush();
    }
    this.updateCaret();
  }

  /** 셀 안 새 줄이 기존 가시 높이를 넘으면 즉시 전체 표 레이아웃을 다시 계산한다. */
  private flushDeferredPaginationForCellOverflow(): boolean {
    if (!this.cursor.getRect()?.cellOverflowed) return false;

    this.cancelDeferredPaginationFlush();
    this.deferredPaginationRunner.cancel();
    try {
      this.wasm.flushDeferredPagination();
      this.deferredPaginationPending = false;
      this.cursor.invalidateFocusedCellCursorGeometry();
      this.lastCellKey = null;
      this.protectedCellHitCache = null;
      this.eventBus.emit('document-mutated', 'input-handler-cell-overflow');
      this.eventBus.emit('document-changed', 'cell-overflow-pagination');
      this.cursor.moveTo(this.cursor.getPosition());
      this.updateCaret();
      return true;
    } catch (err) {
      console.warn('[InputHandler] 셀 overflow 페이지네이션 flush 실패:', err);
      return false;
    }
  }

  private scheduleDeferredPaginationFlush(): void {
    this.cancelDeferredPaginationFlush();
    this.deferredPaginationPending = true;
    if (!this.shouldAutoFlushDeferredPagination()) return;
    this.deferredPaginationFlushTimer = setTimeout(() => {
      this.flushDeferredPaginationIfNeeded('idle-auto');
    }, DOCUMENT_PAGINATION_IDLE_FLUSH_DELAY_MS);
  }

  /**
   * [#3412] idle 자동 flush 대상 여부.
   *
   * 전진 중인 재개형 잡이 있으면 idle flush 는 그 잡을 취소하고 같은 일을 동기로 다시
   * 하는 셈이라 예약하지 않는다. 문서 크기 상한은 위 상수 주석 참조.
   */
  private shouldAutoFlushDeferredPagination(): boolean {
    if (this.deferredPaginationRunner.hasPendingWork()) return false;
    return this.wasm.pageCount <= DOCUMENT_PAGINATION_IDLE_FLUSH_PAGE_LIMIT;
  }

  private cancelDeferredPaginationFlush(): void {
    if (this.deferredPaginationFlushTimer) {
      clearTimeout(this.deferredPaginationFlushTimer);
      this.deferredPaginationFlushTimer = null;
    }
  }

  /** deferred mutation을 cursor lookup 전에 등록하고 flow 경계에서는 resumable job을 시작한다. */
  private prepareTextMutationBeforeCursor(effects: TextMutationEffects): boolean {
    this.pendingFocusedPagePatch = effects.focusedPagePatch
      ? { ...effects.focusedPagePatch }
      : null;
    const hasTextMutation = effects.documentPaginationPending
      || effects.flowChanged
      || effects.paginationCompleted;
    if (effects.focusedCursorGeometry) {
      this.cursor.prepareFocusedCellCursorGeometry(effects.focusedCursorGeometry);
    } else if (hasTextMutation) {
      this.cursor.invalidateFocusedCellCursorGeometry();
    }

    if (effects.paginationCompleted) {
      this.cancelDeferredPaginationFlush();
      this.deferredPaginationRunner.cancel();
      this.deferredPaginationPending = false;
    }
    if (effects.flowChanged && effects.paginationCompleted) return true;
    if (!effects.documentPaginationPending) return false;

    const replacesPendingJob = this.deferredPaginationRunner.hasPendingWork();
    this.cancelDeferredPaginationFlush();
    this.deferredPaginationPending = true;
    if (!effects.flowChanged && !replacesPendingJob) return false;

    // 최초 admission은 고정 timer target을 유지하고, active restart만 마지막 입력까지 합친다.
    this.deferredPaginationRunner.requestStart(
      DOCUMENT_PAGINATION_RESTART_COALESCE_DELAY_MS,
      DOCUMENT_PAGINATION_INITIAL_START_DELAY_MS,
      DOCUMENT_PAGINATION_POST_FIRST_STEP_DELAY_MS,
    );
    return true;
  }

  private completeResumablePagination(_pageCount: number): void {
    this.cancelDeferredPaginationFlush();
    this.deferredPaginationPending = false;
    this.lastCellKey = null;
    this.protectedCellHitCache = null;
    this.eventBus.emit('document-mutated', 'input-handler-resumable-pagination');
    this.eventBus.emit('document-changed', 'deferred-pagination-complete');
    const position = this.cursor.getPosition();
    this.cursor.invalidateFocusedCellCursorGeometry();
    this.cursor.moveTo(position);
    this.updateCaret();
  }

  private fallbackFromResumablePagination(): void {
    // 구버전 WASM 또는 fast-path 비대상 문서는 기존 동기 barrier 의미론을 유지한다.
    this.flushDeferredPaginationIfNeeded('resumable-fallback');
  }

  /** [hwpx-cowork] 2026-11-20 엔진에 멈춰 둔 뒤쪽 조판이 있으면 쉬는 동안 잇게 예약한다(입력이 이어지면 더 미룬다). */
  private startTypesetTailIfPending(): void {
    if (!this.wasm.typesetTailPending()) return;
    this.typesetTailRunner.requestStart(
      DOCUMENT_PAGINATION_RESTART_COALESCE_DELAY_MS,
      DOCUMENT_PAGINATION_INITIAL_START_DELAY_MS,
      DOCUMENT_PAGINATION_POST_FIRST_STEP_DELAY_MS,
    );
  }

  /** 뒤쪽 조판이 끝나 쪽 나눔이 바뀌었다 — 표 칸 미룬 쪽 나눔을 마친 때(`completeResumablePagination`)처럼 다시 그린다. */
  private completeTypesetTail(reason: string): void {
    // [hwpx-cowork] 입력하던 글자가 다른 쪽으로 넘어가도 화면 안에서 같은
    // 높이에 남긴다. 사용자가 다른 쪽으로 스크롤한 동안에는 그 시점을 유지한다.
    const viewport = this.container;
    const caretY = (rect: CursorRect | null | undefined) => rect && this.virtualScroll
      ? this.virtualScroll.getPageOffset(rect.pageIndex) + rect.y * this.viewportManager.getZoom()
      : undefined;
    const previous = viewport?.clientHeight ? caretY(this.cursor.getRect()) : undefined;
    const offset = previous === undefined ? undefined : previous - viewport.scrollTop;
    const visible = offset !== undefined && offset >= 0 && offset < viewport.clientHeight;
    this.tailViewportAnchor = undefined;
    this.lastCellKey = null;
    this.protectedCellHitCache = null;
    this.eventBus.emit('document-changed', reason);
    // 한글 조합 중에는 캐럿·조합 상자를 옮기지 않는다 — 편집한 쪽은 멈추기 전에 이미 끝까지 조판했다.
    if (this.isComposing) return;
    this.cursor.invalidateFocusedCellCursorGeometry();
    // [hwpx-cowork] 쪽이 옮겨져도 선택 범위·주석·셀·조합의 원본 주소를 보존한다.
    this.cursor.updateRect();
    if (visible) {
      const rect = this.cursor.getRect();
      const current = caretY(rect);
      if (rect && current !== undefined && Number.isFinite(current)) {
        viewport.scrollTop = Math.max(0, current - offset);
        this.tailViewportAnchor = { page: rect.pageIndex, x: rect.x, y: rect.y, offset,
          scrollTop: viewport.scrollTop, zoom: this.viewportManager.getZoom(), generation: this.wasm.documentGeneration };
      }
    }
    this.updateCaret(true);
  }

  /**
   * [hwpx-cowork] 2026-12-27 저장 준비는 엔진이 한다(미뤄 둔 범위 서식만 원문에 적는다 — `finish_interactive_layout_for_export`). 여기서 남은 쪽 나눔을
   * 돌리지 않는다: 저장에는 조판이 필요 없고, 돌리면 1,002쪽 문서 앞쪽을 고친 뒤의 저장이 뒤 1,000쪽의 쪽 나눔(약 5초)을 기다렸다. 쪽 나눔은 쉬는 동안
   * 종전대로 이어진다. 호스트 저장 작업자가 부르는 자리는 그대로 둔다.
   */
  async prepareAsyncExport(_pause?: () => Promise<void>): Promise<void> { /* 할 일 없음 */ }

  /** [hwpx-cowork] 동기 인쇄·내보내기에서 남은 쪽을 끝낸다. */
  flushTypesetTailIfPending(reason = 'manual'): boolean {
    this.typesetTailRunner.cancel();
    if (!this.wasm.typesetTailPending()) return false;
    try {
      const result = this.wasm.flushTypesetTail();
      if (result.status === 'complete' || result.status === 'stale') {
        this.completeTypesetTail(`typeset-tail-flush:${reason}`);
      }
      return true;
    } catch (err) {
      console.warn('[InputHandler] 뒤쪽 조판 마무리 실패:', err);
      return false;
    }
  }

  private resetRawTextMutationEffects(): void {
    this.rawTextMutationEffects.clear();
  }

  private consumeRawTextMutationBeforeCursor(): boolean {
    return this.prepareTextMutationBeforeCursor(this.rawTextMutationEffects.consume());
  }

  hasDeferredPaginationPending(): boolean {
    return this.deferredPaginationPending;
  }

  flushDeferredPaginationIfNeeded(reason = 'manual', emitChange = true): boolean {
    const shouldFlush = this.deferredPaginationPending
      || this.deferredPaginationFlushTimer !== null
      || this.deferredPaginationRunner.hasPendingWork();
    this.cancelDeferredPaginationFlush();
    if (!shouldFlush) return false;
    // [hwpx-cowork] 2026-12-28 글자를 되돌린 뒤(밀린 쪽 나눔이 남는다)의 문단 합치기 같은 편집은 제 쪽과 밀린 글 편집을 함께 짜고 뒤쪽만
    // 미룬다. 여기서 '마저 끝내면' 미뤄 둔 뒤쪽 1,000쪽을 그 자리에서 다 짠다 — 남은 것이 뒤쪽뿐이면 쉬는 동안 잇는다.
    if ((reason === 'before-full-edit' || reason === 'before-undo' || reason === 'before-redo') && this.wasm.onlyTypesetTailPending?.()) {
      this.deferredPaginationRunner.cancel();
      this.deferredPaginationPending = false;
      this.cursor.invalidateFocusedCellCursorGeometry();
      this.startTypesetTailIfPending();
      return false;
    }
    if (this.wasm.interactiveLayoutPending?.() && (
      reason === 'before-undo' || reason === 'before-redo' || reason === 'before-full-edit'
      || reason === 'input-blur' || reason === 'after-input-blur' || reason === 'idle-auto'
      || reason === 'before-deactivate' || reason === 'before-dispose'
    )) {
      // [hwpx-cowork] 이 명령들은 원본에 바로 적용된다. 남은 조판은 아래에서 다시 이어 간다(저장은 조판을 기다리지 않는다 — 2026-12-27).
      this.startTypesetTailIfPending();
      return false;
    }
    if (reason === 'input-blur') {
      // [hwpx-cowork] 목록 버튼을 누르면 click보다 textarea blur가 먼저 온다.
      // 모델은 이미 편집됐다. 목록을 그릴 기회를 주고 다음 입력이 오면 이 예약은 합친다.
      this.deferredPaginationFlushTimer = setTimeout(() => {
        this.flushDeferredPaginationIfNeeded('after-input-blur', emitChange);
      }, DOCUMENT_PAGINATION_IDLE_FLUSH_DELAY_MS);
      return false;
    }

    try {
      this.deferredPaginationRunner.cancel();
      this.wasm.flushDeferredPagination();
      this.deferredPaginationPending = false;
      this.cursor.invalidateFocusedCellCursorGeometry();
      if (emitChange) {
        this.eventBus.emit('document-changed', `deferred-pagination-flush:${reason}`);
      } else {
        // [hwpx-cowork] 2026-12-23 알림 없이 나눈 쪽도 뒤쪽이 남을 수 있다. 이어 짜지 않으면 다음 편집(예: 셀 블록 스타일)이 문서
        // 전체를 한 번에 짠다(99쪽 문서 끝의 표에서 1.2초).
        this.startTypesetTailIfPending();
      }
      return true;
    } catch (err) {
      this.deferredPaginationPending = true;
      console.warn('[InputHandler] 지연 페이지네이션 flush 실패:', err);
      return false;
    }
  }

  /**
   * [#4031] 동기 full pagination을 소유하는 structural command(셀 Enter 분할)가 확정된
   * 경로에서, 곧 폐기될 stale deferred job을 계산 완료 없이 취소한다.
   * `wasm.flushDeferredPagination()`을 호출하지 않는 것이 flush 경로와의 유일한 차이다.
   * runner.cancel()이 전진 중인 WASM resumable job까지 취소한다.
   * `deferredPaginationPending`은 유지한다 — mutation이 실패하면 다음 boundary flush가
   * 기존 barrier 의미론으로 복구하도록 fail-closed로 남긴다.
   */
  cancelDeferredPaginationForOwnedMutation(): void {
    this.cancelDeferredPaginationFlush();
    this.deferredPaginationRunner.cancel();
  }

  /** raw IME/iOS 텍스트 입력처럼 command를 거치지 않는 경로의 갱신 라우터. */
  private afterTextInputEdit(
    beforePos: DocumentPosition,
    afterPos: DocumentPosition,
    pageLocalOptions: PageLocalTextEditOptions = {},
    boundaryHandled = false,
  ): void {
    if (boundaryHandled) {
      this.afterEdit(false);
      return;
    }
    if (this.shouldUsePageLocalRefresh('insertText', beforePos, afterPos, pageLocalOptions)) {
      this.afterPageLocalEdit();
    } else {
      this.afterEdit();
    }
  }

  private refreshAfterOperation(
    requested: RefreshPolicy | undefined,
    fallback: RefreshPolicy,
    commandType: string,
    beforePos: DocumentPosition,
    afterPos: DocumentPosition,
    pageLocalOptions: PageLocalTextEditOptions = {},
    boundaryHandled = false,
  ): void {
    // [hwpx-cowork] Ctrl+A의 논리 선택 끝은 수천 쪽 뒤에 있을 수 있다.
    // 서식을 적용해도 사용자가 그 명령을 내린 화면과 선택 범위를 함께 유지한다.
    const keepSelectionViewport = (commandType === 'applyCharFormat' || commandType === 'applyParaFormat')
      && this.cursor.hasSelection();
    if (keepSelectionViewport) this.caretLayoutReveal.clear();
    if (boundaryHandled) {
      this.afterEdit(false, keepSelectionViewport);
      return;
    }
    const policy = requested ?? fallback;
    switch (policy) {
      case 'none':
        return;
      case 'selectionOnly':
        this.updateCaret(keepSelectionViewport);
        return;
      case 'pageLocal':
        this.afterPageLocalEdit();
        return;
      case 'full':
        this.afterEdit(true, keepSelectionViewport);
        return;
      case 'auto':
      default:
        if (this.shouldUsePageLocalRefresh(commandType, beforePos, afterPos, pageLocalOptions)) {
          this.afterPageLocalEdit();
        } else {
          this.afterEdit(true, keepSelectionViewport);
        }
    }
  }

  private shouldUsePageLocalRefresh(
    commandType: string,
    beforePos: DocumentPosition,
    afterPos: DocumentPosition,
    pageLocalOptions: PageLocalTextEditOptions = {},
  ): boolean {
    if (this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) return false;
    // page-local redraw는 pagination을 지연한 stable mutation에서만 안전하다.
    // immediate pagination은 후속 페이지 cut을 바꿀 수 있으므로 full 표시 무효화로 보낸다.
    if (!this.deferredPaginationPending) return false;
    return isPageLocalTextEditCommand(commandType, beforePos, afterPos, pageLocalOptions);
  }

  /**
   * IME 조합 오버레이의 원점 rect 를 돌려준다.
   *
   * [Issue #6553] 조합 중인 글자가 soft-wrap 으로 다음 줄로 넘어가면 `anchor.charOffset` 이
   * 줄 경계 offset 이 되고, 줄 affinity 인자가 없는 exact 조회는 이전 줄 끝을 돌려준다.
   * 오버레이는 글자가 실제로 그려지는 줄에 놓여야 하므로 시각 줄을 명시해 다시 조회한다.
   * 머리말/꼬리말·각주와 2단 이상 중첩 셀은 `getCursorRectOnLine` 이 대상 문단을 지목할 수
   * 없어 제외한다(exact 유지).
   */
  private compositionOverlayStartRect(anchor: DocumentPosition, exact: CursorRect): CursorRect {
    if (this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) return exact;
    if ((anchor.cellPath?.length ?? 0) > 1) return exact;
    const inCell = anchor.parentParaIndex !== undefined;
    // 두 질의 모두 실패를 null 로 알린다 — 여기서 예외가 새면 updateCaret 의 바깥 catch 가
    // 조합 오버레이를 통째로 접어버려, exact 로 물러나는 것보다 나쁜 결과가 된다.
    return resolveGlyphStartRect(anchor.charOffset, exact, {
      lineInfoAt: (charOffset) => {
        try {
          return inCell
            ? this.wasm.getLineInfoInCell(
                anchor.sectionIndex, anchor.parentParaIndex!, anchor.controlIndex!,
                anchor.cellIndex!, anchor.cellParaIndex!, charOffset,
              )
            : this.wasm.getLineInfo(anchor.sectionIndex, anchor.paragraphIndex, charOffset);
        } catch {
          return null;
        }
      },
      rectAtLineStart: (lineIndex) => {
        try {
          return this.wasm.getCursorRectOnLine(
            anchor.sectionIndex, anchor.paragraphIndex, lineIndex, false,
            anchor.parentParaIndex ?? 0xFFFFFFFF, anchor.controlIndex ?? 0xFFFFFFFF,
            anchor.cellIndex ?? 0xFFFFFFFF, anchor.cellParaIndex ?? 0xFFFFFFFF,
          );
        } catch {
          // getCursorRectOnLine 을 내보내지 않는 wasm 빌드 — 기존 exact 동작을 유지한다.
          return null;
        }
      },
    });
  }

  /**
   * 캐럿 위치를 갱신한다.
   *
   * @param skipScroll true 시 `scrollCaretIntoView` 호출 skip — cursor 변경 trigger 가 동반되지 않은
   *                   onMouseUp (예: drag-during-scroll 영역, scrollbar release 영역) 의 자동 scroll back
   *                   결함 차단 영역. (Task #779)
   */
  private updateCaret(skipScroll: boolean = false): void {
    const rect = this.cursor.getRect();
    if (rect) {
      const zoom = this.viewportManager.getZoom();
      const caretRect = this.adjustExitedFieldEndCaretRect(rect);

      // IME 조합 중: 블랙박스 캐럿 표시
      if (this.isComposing && this.compositionAnchor && this.compositionLength > 0) {
        try {
          const anchor = this.compositionAnchor;
          let startRect: CursorRect;
          if (this.cursor.isInHeaderFooter()) {
            const isHeader = this.cursor.headerFooterMode === 'header';
            startRect = this.wasm.getCursorRectInHeaderFooter(
              this.cursor.hfSectionIdx, isHeader, this.cursor.hfApplyTo,
              this.cursor.hfParaIdx, anchor.charOffset, this.cursor.hfPreviewPage,
            )!;
          } else if (this.cursor.isInFootnote()) {
            startRect = this.wasm.getCursorRectInFootnote(
              this.cursor.fnPageNum, this.cursor.fnFootnoteIndex,
              this.cursor.fnInnerParaIdx, anchor.charOffset,
            )!;
          } else if ((anchor.cellPath?.length ?? 0) > 1 && anchor.parentParaIndex !== undefined) {
            startRect = this.wasm.getCursorRectByPath(
              anchor.sectionIndex, anchor.parentParaIndex,
              JSON.stringify(anchor.cellPath), anchor.charOffset,
            );
          } else if (anchor.parentParaIndex !== undefined) {
            startRect = this.wasm.getCursorRectInCell(
              anchor.sectionIndex, anchor.parentParaIndex,
              anchor.controlIndex!, anchor.cellIndex!,
              anchor.cellParaIndex!, anchor.charOffset,
            );
          } else {
            startRect = this.wasm.getCursorRect(
              anchor.sectionIndex, anchor.paragraphIndex, anchor.charOffset,
            );
          }
          startRect = this.compositionOverlayStartRect(anchor, startRect);
          if (!isCompositionBoxRepresentable(startRect, rect)) {
            // [Issue #6738] 머리말/꼬리말·각주·2단계 이상 중첩 셀에는 줄 affinity 를 물을
            // API 가 없어, 조합 글자가 줄이나 쪽을 넘어가도 시작 좌표를 바로잡을 수 없다.
            // 틀린 자리에 박스를 그리는 대신 조회 실패와 같은 경로로 일반 캐럿을 보여준다.
            this.caret.hideComposition();
            this.caret.update(rect, zoom);
          } else {
            const charWidth = rect.x - startRect.x;
            const text = this.textarea.value || '';
            // 현재 커서 위치의 글꼴 정보
            let fontFamily = 'sans-serif';
            try {
              const props = this.getCharPropertiesAtCursor();
              if (props.fontFamily) fontFamily = props.fontFamily;
            } catch { /* fallback */ }
            this.caret.showComposition(startRect, charWidth, zoom, text, fontFamily);
          }
        } catch {
          // getCursorRect 실패 시 일반 캐럿
          this.caret.hideComposition();
          this.caret.update(rect, zoom);
        }
      } else {
        this.caret.hideComposition();
        this.caret.update(caretRect, zoom);
      }
      if (!skipScroll) {
        this.scrollCaretIntoView(caretRect);
      }
    }
    this.updateSelection();
    this.emitCursorFormatState();
    // [Task #394] 셀 진입 자동 ON 로직 비활성화 — 한컴 출력 정합성을 위해 OFF 기본값 유지.
    // 되돌리려면 아래 호출 + line ~1520 의 동일 호출 + 메서드 본체 / 상태 변수 / 이벤트 핸들러
    // 의 주석을 동시에 풀면 이전 동작 복원.
    // this.checkTransparentBordersTransition();
    this.updateFieldMarkers();
    // 눈금자 다단 영역 표시용 커서 좌표 전달
    const cursorRect = this.cursor.getRect();
    if (cursorRect) {
      const adjustedCursorRect = this.adjustExitedFieldEndCaretRect(cursorRect);
      this.eventBus.emit('cursor-rect-updated', {
        pageIndex: adjustedCursorRect.pageIndex,
        x: adjustedCursorRect.x,
        y: adjustedCursorRect.y,
      });
    }
  }

  /** 빈 누름틀 끝 바깥 상태에서는 caret을 안내문 오른쪽에 둔다. */
  private adjustExitedFieldEndCaretRect(rect: CursorRect): CursorRect {
    const pos = this.cursor.getPosition();
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      if (!fi.inField || fi.fieldType !== 'clickhere' || !fi.isGuide || !fi.guideName) {
        return rect;
      }
      if (!this.isAtExitedFieldEnd(pos, fi)) return rect;

      const guideRect = this.findGuideTextRect(rect, fi.guideName);
      if (guideRect) {
        return { ...rect, x: guideRect.x + guideRect.width };
      }

      const measured = this.measureGuideTextWidth(fi.guideName, rect);
      return measured > 0 ? { ...rect, x: rect.x + measured } : rect;
    } catch {
      return rect;
    }
  }

  private findGuideTextRect(
    caretRect: CursorRect,
    guideName: string,
  ): { x: number; y: number; width: number; height: number } | null {
    let best: { x: number; y: number; width: number; height: number; score: number } | null = null;
    try {
      const tree = this.wasm.getPageLayerTreeObject(caretRect.pageIndex);
      const visit = (node: LayerNode | undefined): void => {
        if (!node) return;
        if (node.kind === 'group') {
          for (const child of node.children) visit(child);
          return;
        }
        if ((node.kind === 'clipRect' || node.kind === 'clipPath')) {
          visit(node.child);
          return;
        }
        for (const op of node.ops) {
          if (op.type !== 'textRun') continue;
          const textOp = op as LayerTextRunOp;
          if (textOp.text !== guideName) continue;
          const b = textOp.bbox;
          const score = Math.abs(b.y - caretRect.y) + Math.abs(b.x - caretRect.x) * 0.25;
          if (!best || score < best.score) {
            best = { x: b.x, y: b.y, width: b.width, height: b.height, score };
          }
        }
      };
      visit(tree.root);
    } catch {
      return null;
    }
    const found = best as { x: number; y: number; width: number; height: number; score: number } | null;
    return found ? { x: found.x, y: found.y, width: found.width, height: found.height } : null;
  }

  private measureGuideTextWidth(guideName: string, rect: CursorRect): number {
    const measure = (globalThis as { measureTextWidth?: (font: string, text: string) => number }).measureTextWidth;
    if (typeof measure !== 'function') return 0;
    try {
      const props = this.getCharPropertiesAtCursor();
      const fontFamily = props.fontFamily || 'sans-serif';
      const font = `italic ${Math.max(1, rect.height)}px ${fontFamily}`;
      return measure(font, guideName);
    } catch {
      return 0;
    }
  }

  /** 캐럿 위치를 갱신하되 스크롤하지 않는다 (머리말/꼬리말 닫기 등) */
  private updateCaretNoScroll(): void {
    const rect = this.cursor.getRect();
    if (rect) {
      this.caret.update(rect, this.viewportManager.getZoom());
    }
    this.updateSelection();
    this.emitCursorFormatState();
    // [Task #394] 셀 진입 자동 ON 로직 비활성화 — 위 updateCaretAndScroll 의 코멘트 참고.
    // this.checkTransparentBordersTransition();
  }

  /** 드래그 중 캐럿/선택만 가볍게 갱신한다 */
  private updateCaretDuringDrag(): void {
    if (this.isComposing) {
      this.updateCaret();
      return;
    }

    const rect = this.cursor.getRect();
    if (rect) {
      const zoom = this.viewportManager.getZoom();
      this.caret.hideComposition();
      this.caret.updateLive(rect, zoom);
      // [Task #661] 드래그 중 스크롤은 caret rect 가 아니라 포인터 edge 기준 경로에서만 처리한다.
      // 메인테이너 통합 정정: devel 의 updateLive (PR #664 깜박임 타이머 유지 본질) 보존 +
      // PR #718 의 scrollCaretIntoView 부재 본질 적용.
    }
    this.updateSelection();

    const cursorRect = this.cursor.getRect();
    if (cursorRect) {
      this.eventBus.emit('cursor-rect-updated', {
        pageIndex: cursorRect.pageIndex,
        x: cursorRect.x,
        y: cursorRect.y,
      });
    }
  }

  /** 클릭 좌표에서 같은 표 내 셀의 row/col을 반환한다. 다른 표이거나 셀이 아니면 null. */
  private hitTestCellRowCol(e: MouseEvent): { row: number; col: number } | null {
    const ctx = this.cursor.getCellTableContext();
    if (!ctx) return null;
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
    try {
      const hit = this.wasm.hitTest(pageIdx, pageX, pageY);
      // 같은 표인지 확인
      if (hit.sectionIndex !== ctx.sec || hit.parentParaIndex !== ctx.ppi || hit.controlIndex !== ctx.ci) return null;
      if (hit.cellIndex === undefined) return null;
      if (ctx.cellPath && ctx.cellPath.length > 1) {
        // [#7442] 중첩 표 컨텍스트: hit 이 정확히 같은 안쪽 표를 가리킬 때만
        // row/col 을 인정한다. 깊이 1(바깥 칸)이나 형제 표 경로를 그대로 넘기면
        // 엉뚱한 표의 셀로 드래그/Shift 선택이 붙는다.
        if (!isSameNestedTablePath(ctx.cellPath, hit.cellPath)) return null;
        const pathJson = JSON.stringify(hit.cellPath);
        const info = this.wasm.getCellInfoByPath(ctx.sec, ctx.ppi, pathJson);
        return { row: info.row, col: info.col };
      }
      const info = this.wasm.getCellInfo(ctx.sec, ctx.ppi, ctx.ci, hit.cellIndex);
      return { row: info.row, col: info.col };
    } catch {
      return null;
    }
  }

  /** [hwpx-cowork] 2026-12-28 셀 블록 강조를 그릴 쪽 — 보이는 쪽과 그 앞뒤 한 줄(캔버스를 미리 그리는 쪽과 같다) */
  private cellSelectionViewportPages(): number[] {
    const { width, height } = this.viewportManager.getViewportSize();
    return this.virtualScroll.getPrefetchPages(
      this.viewportManager.getScrollY(), height, this.viewportManager.getScrollX(), width,
    ).filter((page) => page < this.wasm.pageCount);
  }

  /** [hwpx-cowork] 2026-12-28 표를 품은 문단부터 다음 문단까지의 쪽 수가 많은가(쪽 나눔 결과만 읽어 싸다). 모르면 많다고 본다. */
  private isManyPageTable(sec: number, ppi: number): boolean {
    try {
      const at = (para: number) => this.wasm.getPageOfPosition(sec, para) as { ok?: boolean; page?: number };
      const first = at(ppi);
      if (!first.ok || typeof first.page !== 'number') return true;
      const next = ppi + 1 < this.wasm.getParagraphCount(sec) ? at(ppi + 1) : null;
      const last = next?.ok && typeof next.page === 'number' ? next.page : this.wasm.pageCount - 1;
      return last - first.page >= CELL_SELECTION_ALL_PAGES_LIMIT;
    } catch {
      return true;
    }
  }

  /** [hwpx-cowork] 2026-12-28 스크롤해 아직 강조하지 않은 쪽이 보이면 그 쪽의 칸 상자만 더 구해 그린다. */
  private extendCellSelectionToViewport(): void {
    if (!this.cellSelectionPageBoxes || !this.cursor.isInCellSelectionMode()) return;
    if (this.cellSelectionViewportPages().every((page) => this.cellSelectionDrawnPages.has(page))) return;
    this.updateCellSelection(true);
  }

  /** F5 셀 선택 하이라이트를 갱신한다. `keepBoxes` = 선택·배치가 그대로인 스크롤이라 이미 구한 쪽의 칸 상자를 다시 쓴다 */
  private updateCellSelection(keepBoxes = false): void {
    if (!this.cellSelectionRenderer) return;
    const known = keepBoxes ? this.cellSelectionPageBoxes : null;
    this.cellSelectionPageBoxes = null;
    const range = this.cursor.getSelectedCellRange();
    const ctx = this.cursor.getCellTableContext();
    if (!range || !ctx) {
      this.cellSelectionRenderer.clear();
      return;
    }
    try {
      let bboxes;
      if (ctx.cellPath && ctx.cellPath.length > 1) {
        // 중첩 표: 경로 기반 API 사용
        const pathJson = JSON.stringify(ctx.cellPath);
        bboxes = this.wasm.getTableCellBboxesByPath(ctx.sec, ctx.ppi, pathJson);
      } else if (known || this.isManyPageTable(ctx.sec, ctx.ppi)) {
        // [hwpx-cowork] 2026-12-28 표가 놓인 모든 쪽의 칸 상자를 구하면 그 쪽을 모두 그려 본다(1,001쪽 표에서 명령마다 3~4초).
        // 보이는 쪽만 구하고 나머지는 스크롤할 때 `extendCellSelectionToViewport` 가 더한다.
        const pageBoxes = known ?? new Map<number, CellBbox[]>();
        const pages = this.cellSelectionViewportPages();
        for (const page of pages) {
          if (!pageBoxes.has(page)) {
            pageBoxes.set(page, this.wasm.getTableCellBboxesAtPage(ctx.sec, ctx.ppi, ctx.ci, page)
              .filter((box) => box.pageIndex === page));
          }
        }
        bboxes = pages.flatMap((page) => pageBoxes.get(page) ?? []);
        this.cellSelectionPageBoxes = pageBoxes;
        this.cellSelectionDrawnPages = new Set(pages);
      } else {
        bboxes = this.wasm.getTableCellBboxes(ctx.sec, ctx.ppi, ctx.ci);
      }
      const zoom = this.viewportManager.getZoom();
      const excluded = this.cursor.getExcludedCells();
      // 보호 셀 클릭의 내부 선택은 F5 학습 상태가 아니다. 기존 하이라이트만 유지한다.
      const showPhase = !this.cursor.isProtectedCellSelectionMode();
      const phase = showPhase ? this.cursor.getCellSelectionPhase() : undefined;
      const focus = showPhase ? this.cursor.getCellSelectionFocus() ?? undefined : undefined;
      this.cellSelectionRenderer.render(
        bboxes,
        range,
        zoom,
        excluded.size > 0 ? excluded : undefined,
        phase,
        focus,
      );
    } catch (e) {
      console.warn('[InputHandler] updateCellSelection 실패:', e);
      this.cellSelectionRenderer.clear();
    }
  }

  /** 선택 영역 하이라이트를 갱신한다 */
  private updateSelection(): void {
    const hfSel = this.cursor.getHeaderFooterSelectionOrdered();
    if (hfSel) {
      const { start, end } = hfSel;
      const zoom = this.viewportManager.getZoom();
      const { width, height } = this.viewportManager.getViewportSize();
      const pages = this.virtualScroll.getVisiblePages(
        this.viewportManager.getScrollY(),
        height,
        this.viewportManager.getScrollX(),
        width,
      );
      try {
        const rects = pages.flatMap((pageNum) => this.wasm.getSelectionRectsInHeaderFooter(
          start.sectionIdx,
          start.isHeader,
          start.applyTo,
          pageNum,
          start.paraIdx,
          start.charOffset,
          end.paraIdx,
          end.charOffset,
        ));
        this.selectionRenderer.render(rects, zoom);
      } catch (e) {
        console.warn('[InputHandler] getSelectionRectsInHeaderFooter 실패:', e);
        this.selectionRenderer.clear();
      }
      return;
    }

    const fnSel = this.cursor.getFootnoteSelectionOrdered();
    if (fnSel) {
      const { start, end, pageNum, footnoteIndex } = fnSel;
      const zoom = this.viewportManager.getZoom();
      try {
        const rects = this.wasm.getSelectionRectsInFootnote(
          pageNum,
          footnoteIndex,
          start.fnParaIdx,
          start.charOffset,
          end.fnParaIdx,
          end.charOffset,
        );
        this.selectionRenderer.render(rects, zoom);
      } catch (e) {
        console.warn('[InputHandler] getSelectionRectsInFootnote 실패:', e);
        this.selectionRenderer.clear();
      }
      return;
    }

    const sel = this.cursor.getSelectionOrdered();
    if (!sel) {
      this.selectionRenderer.clear();
      return;
    }

    const { start, end } = sel;
    const zoom = this.viewportManager.getZoom();

    try {
      let rects;
      const startInCell = start.parentParaIndex !== undefined;
      const endInCell = end.parentParaIndex !== undefined;

      if (startInCell && endInCell && isSameSelectionCellContainer(start, end)) {
        // 같은 셀 내부 선택
        const cellPath = cellAxisPath(start);
        // [hwpx-cowork] 2026-12-15 틈 자리(codeGap) 인식 셀·글상자 선택 사각형(줄바꿈 부호·혼합 선택·0글자 부호 선택 포함)
        const gapRects = this.wasm.getSelectionRectsInCellByPathWithGaps?.(
          start.sectionIndex,
          start.parentParaIndex!,
          JSON.stringify(cellPath),
          cellParaIndexOf(start),
          start.charOffset,
          start.codeGap,
          cellParaIndexOf(end),
          end.charOffset,
          end.codeGap,
        );
        if (gapRects) {
          rects = gapRects;
        } else {
          const codeSelection = this.cursor.getCodeGapSelection();
          if (codeSelection) {
            const { target, charOffset, first, last } = codeSelection;
            const left = this.wasm.getCodeGapCaretAt(target, charOffset, first);
            const right = this.wasm.getCodeGapCaretAt(target, charOffset, last);
            if (left && right && left.pageIndex === right.pageIndex) {
              this.selectionRenderer.render([{
                ...left,
                x: Math.min(left.x, right.x),
                width: Math.abs(right.x - left.x),
              }], zoom);
              return;
            }
          }
          const pageHints = start.cursorRect && end.cursorRect
            ? {
              startPageHint: start.cursorRect.pageIndex,
              endPageHint: end.cursorRect.pageIndex,
            }
            : undefined;
          if (cellPath.length > 1) {
            rects = this.wasm.getSelectionRectsInCellByPath(
              start.sectionIndex,
              start.parentParaIndex!,
              JSON.stringify(cellPath),
              cellParaIndexOf(start),
              start.charOffset,
              cellParaIndexOf(end),
              end.charOffset,
              pageHints,
            );
          } else {
            rects = this.wasm.getSelectionRectsInCell(
              start.sectionIndex, start.parentParaIndex!, start.controlIndex!, start.cellIndex!,
              start.cellParaIndex!, start.charOffset,
              end.cellParaIndex!, end.charOffset,
              pageHints,
            );
          }
        }
      } else if (!startInCell && !endInCell) {
        // [hwpx-cowork] 선택의 시작·끝은 그대로 두고 화면에 새로 들어온 쪽만 그린다.
        if (this.wasm.getVisibleBodySelection && this.viewportManager.getViewportSize && this.virtualScroll?.getVisiblePages) {
          const { width, height } = this.viewportManager.getViewportSize();
          const pages = this.virtualScroll.getVisiblePages(
            this.viewportManager.getScrollY(), height, this.viewportManager.getScrollX(), width,
          );
          const local = this.wasm.getVisibleBodySelection(pages, start, end);
          if (local) {
            this.selectionRenderer.render(local, zoom);
            return;
          }
        }
        // 본문 선택
        // [hwpx-cowork] getSelectionRects 는 한 구역 안만 받는다. 구역을 넘는 선택(구역이 여럿인 문서의
        // Ctrl+A·끌어 고르기)은 구역마다 나눠 모은다 — 종전에는 끝 구역의 문단 번호를 시작 구역에 넘겨
        // '문단 인덱스 범위 초과'로 하이라이트가 통째로 사라져 모두 선택이 안 되는 것처럼 보였다.
        rects = [];
        let usedGapRects = false;
        for (let s = start.sectionIndex; s <= end.sectionIndex; s++) {
          const lastPara = this.wasm.getParagraphCount(s) - 1;
          if (lastPara < 0) continue;
          const isFirst = s === start.sectionIndex;
          const isLast = s === end.sectionIndex;
          const lastLen = typeof (this.wasm as any).getLogicalLength === 'function'
            ? (this.wasm as any).getLogicalLength(s, lastPara)
            : this.wasm.getParagraphLength(s, lastPara);
          const secGapRects = this.wasm.getSelectionRectsWithGaps?.(
            s,
            isFirst ? start.paragraphIndex : 0,
            isFirst ? start.charOffset : 0,
            isFirst ? start.codeGap : 0,
            isLast ? end.paragraphIndex : lastPara,
            isLast ? end.charOffset : lastLen,
            isLast ? end.codeGap : undefined,
          );
          if (secGapRects) {
            usedGapRects = true;
            rects.push(...secGapRects);
          } else {
            rects.push(...this.wasm.getSelectionRects(
              s,
              isFirst ? start.paragraphIndex : 0, isFirst ? start.charOffset : 0,
              isLast ? end.paragraphIndex : lastPara,
              isLast ? end.charOffset : lastLen,
            ));
          }
        }
        if (!usedGapRects) {
          const codeSelection = this.cursor.getCodeGapSelection();
          if (codeSelection) {
            const { target, charOffset, first, last } = codeSelection;
            const left = this.wasm.getCodeGapCaretAt(target, charOffset, first);
            const right = this.wasm.getCodeGapCaretAt(target, charOffset, last);
            if (left && right && left.pageIndex === right.pageIndex) {
              this.selectionRenderer.render([{
                ...left,
                x: Math.min(left.x, right.x),
                width: Math.abs(right.x - left.x),
              }], zoom);
              return;
            }
          }
        }
        // getSelectionRects 는 텍스트 run만 뒤집어 선택 범위 안의 표가 통째로 빠진다.
        // 한컴은 범위에 든 표를 뒤집으므로 표 bbox의 페이지별 합집합을 얹는다.
        rects = rects.concat(this.bodyTableRectsInRange(start, end));
      } else {
        // 셀↔본문 또는 셀↔다른 셀 혼합 선택: 렌더링 생략
        this.selectionRenderer.clear();
        return;
      }
      this.selectionRenderer.render(rects, zoom);
    } catch (e) {
      console.warn('[InputHandler] getSelectionRects 실패:', e);
      this.selectionRenderer.clear();
    }
  }

  /**
   * 본문 최외곽 표의 {구역, 문단, 컨트롤, 앵커 문자 오프셋} 캐시.
   * getControls() 는 문서 전체를 순회·직렬화하므로 매번 부르지 않고 문서 변경
   * (afterEdit 계열 → clearTableResizeRuntimeCache) 때 비운다.
   * getControls() 의 para 는 모든 document.sections[*].paragraphs 를 가로지르는
   * 평탄 번호다 — 구역 변환은 SectionDef 표식이 아니라 getSectionCount()/
   * getParagraphCount() 로 세운 시작 경계로 한다.
   */
  private bodyTableAnchorCache: { sec: number; para: number; ci: number; off: number }[] | null = null;

  private bodyTableAnchors(): { sec: number; para: number; ci: number; off: number }[] {
    if (this.bodyTableAnchorCache) return this.bodyTableAnchorCache;
    const tables: { sec: number; para: number; ci: number; off: number }[] = [];
    try {
      const secCount = this.wasm.getSectionCount();
      const starts = [0];
      for (let s = 1; s < secCount; s++) {
        starts.push(starts[s - 1] + this.wasm.getParagraphCount(s - 1));
      }
      for (const c of this.wasm.getControls()) {
        if (c.ctrlId !== 'tbl' || c.list !== 0) continue;
        let sec = 0;
        for (let s = starts.length - 1; s >= 0; s--) {
          if (c.para >= starts[s]) { sec = s; break; }
        }
        const para = c.para - starts[sec];
        const off = this.wasm.getControlTextPositions(sec, para)[c.controlIndex];
        if (off !== undefined) tables.push({ sec, para, ci: c.controlIndex, off });
      }
    } catch { /* 캐시 없이 빈 목록 */ }
    this.bodyTableAnchorCache = tables;
    return tables;
  }

  /**
   * 본문 선택 범위 [start, end)에 앵커 문자가 든 최외곽 표의 페이지별 합집합 rect.
   * 텍스트 선택 하이라이트(getSelectionRects)가 표를 건너뛰는 빈 곳을 메운다.
   * 셀 안 표(list !== 0)는 겉 표 rect에 이미 포함되므로 제외한다.
   */
  private bodyTableRectsInRange(
    start: DocumentPosition,
    end: DocumentPosition,
  ): { pageIndex: number; x: number; y: number; width: number; height: number }[] {
    const tables = this.bodyTableAnchors();
    if (!tables.length) return [];
    try {
      const startGapOrd = typeof start.codeGap === 'number' ? start.codeGap : Infinity;
      const endGapOrd = typeof end.codeGap === 'number' ? end.codeGap : Infinity;
      const cmp4 = (a: [number, number, number, number], b: [number, number, number, number]) =>
        (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]) || (a[3] === b[3] ? 0 : a[3] < b[3] ? -1 : 1);
      const cmp3 = (a: [number, number, number], b: [number, number, number]) =>
        (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
      const inRange = (t: { sec: number; para: number; ci: number; off: number }): boolean => {
        const atBoundary = (t.sec === start.sectionIndex && t.para === start.paragraphIndex && t.off === start.charOffset)
          || (t.sec === end.sectionIndex && t.para === end.paragraphIndex && t.off === end.charOffset);
        if (atBoundary) {
          const rank = this.wasm.getCodeGap?.({ sec: t.sec, para: t.para }, t.off)
            ?.codes?.findIndex((c: { codeIndex: number }) => c.codeIndex === t.ci) ?? -1;
          if (rank >= 0) {
            return cmp4([t.sec, t.para, t.off, rank], [start.sectionIndex, start.paragraphIndex, start.charOffset, startGapOrd]) >= 0
              && cmp4([t.sec, t.para, t.off, rank], [end.sectionIndex, end.paragraphIndex, end.charOffset, endGapOrd]) < 0;
          }
        }
        return cmp3([t.sec, t.para, t.off], [start.sectionIndex, start.paragraphIndex, start.charOffset]) >= 0
          && cmp3([t.sec, t.para, t.off], [end.sectionIndex, end.paragraphIndex, end.charOffset]) < 0;
      };
      const rects: { pageIndex: number; x: number; y: number; width: number; height: number }[] = [];
      for (const t of tables) {
        if (!inRange(t)) continue;
        // 표마다 따로 합친다 — 한 쪽의 여러 표를 한 rect로 합치면 사이 여백까지 뒤집힌다.
        const byPage = new Map<number, { x0: number; y0: number; x1: number; y1: number }>();
        for (const b of this.wasm.getTableCellBboxes(t.sec, t.para, t.ci)) {
          const u = byPage.get(b.pageIndex)
            ?? { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
          u.x0 = Math.min(u.x0, b.x); u.y0 = Math.min(u.y0, b.y);
          u.x1 = Math.max(u.x1, b.x + b.w); u.y1 = Math.max(u.y1, b.y + b.h);
          byPage.set(b.pageIndex, u);
        }
        for (const [pageIndex, u] of byPage) {
          rects.push({ pageIndex, x: u.x0, y: u.y0, width: u.x1 - u.x0, height: u.y1 - u.y0 });
        }
      }
      return rects;
    } catch {
      return [];
    }
  }

  /** 표 객체 선택 시 외곽선 + 핸들을 렌더링한다 */
  private clearTableObjectSelectionRender(): void {
    this.tableObjectRenderer?.clear();
    clearObjectEditingPage(this.eventBus);
  }

  private renderTableObjectSelection(): void {
    if (!this.tableObjectRenderer) return;
    const ref = this.cursor.getSelectedTableRef();
    if (!ref) {
      this.clearTableObjectSelectionRender();
      return;
    }
    try {
      const zoom = this.viewportManager.getZoom();
      const pageHint = this.cursor.getRect()?.pageIndex;
      // 셀 bbox를 페이지별로 그룹화하여 합집합 계산 (다중 페이지 표 지원)
      let cellBboxes: { cellIdx: number; row: number; col: number; rowSpan: number; colSpan: number; pageIndex: number; x: number; y: number; w: number; h: number }[];
      if (ref.cellPath && ref.cellPath.length > 1) {
        // 중첩 표: 경로 기반 API
        const pathJson = JSON.stringify(ref.cellPath);
        cellBboxes = this.wasm.getTableCellBboxesByPath(ref.sec, ref.ppi, pathJson);
      } else {
        // 외부 표: flat API
        cellBboxes = this.wasm.getTableCellBboxes(ref.sec, ref.ppi, ref.ci, pageHint);
      }
      if (cellBboxes.length === 0) {
        this.clearTableObjectSelectionRender();
        return;
      }
      // 페이지별 그룹화
      const byPage = new Map<number, typeof cellBboxes>();
      for (const b of cellBboxes) {
        let arr = byPage.get(b.pageIndex);
        if (!arr) { arr = []; byPage.set(b.pageIndex, arr); }
        arr.push(b);
      }
      const pageBboxes: { pageIndex: number; x: number; y: number; width: number; height: number }[] = [];
      for (const [pageIndex, cells] of byPage) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const c of cells) {
          minX = Math.min(minX, c.x);
          minY = Math.min(minY, c.y);
          maxX = Math.max(maxX, c.x + c.w);
          maxY = Math.max(maxY, c.y + c.h);
        }
        pageBboxes.push({ pageIndex, x: minX, y: minY, width: maxX - minX, height: maxY - minY });
      }
      const scoped = ref.cellPath && ref.cellPath.length > 1 ? scopeBridgeToNestedTable(this.wasm, ref.cellPath) : this.wasm;
      this.tableHandlesLocked = this.isFormMode() || !!scoped.getTableProperties(ref.sec, ref.ppi, ref.ci).sizeProtect;
      this.tableObjectRenderer.renderMultiPage(pageBboxes, zoom, this.tableHandlesLocked);
      const selectedPage = pageHint !== undefined && byPage.has(pageHint)
        ? pageHint
        : pageBboxes[0].pageIndex;
      this.eventBus.emit('editing-page-changed', selectedPage);
    } catch (e) {
      console.warn('[InputHandler] renderTableObjectSelection 실패:', e);
      this.clearTableObjectSelectionRender();
    }
  }

  /** 그림/글상자 클릭 감지 — getPageControlLayout으로 개체 bbox 겹침 확인 */
  private findPictureAtClick(
    pageIdx: number, pageX: number, pageY: number,
  ): { sec: number; ppi: number; ci: number; type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole'; cellIdx?: number; cellParaIdx?: number; noteRef?: any; x1?: number; y1?: number; x2?: number; y2?: number } | null {
    return _picture.findPictureAtClick.call(this, pageIdx, pageX, pageY);
  }

  /** 선택된 그림/글상자의 bbox를 페이지 레이아웃에서 찾는다 */
  private findPictureBbox(
    ref: { sec: number; ppi: number; ci: number; type?: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole' },
  ): { pageIndex: number; x: number; y: number; w: number; h: number } | null {
    return _picture.findPictureBbox.call(this, ref);
  }

  /** 개체 속성을 타입에 따라 조회한다 (그림/글상자 분기) */
  private getObjectProperties(ref: { sec: number; ppi: number; ci: number; type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole' }): any {
    return _picture.getObjectProperties.call(this, ref);
  }

  /** 개체 속성을 타입에 따라 변경한다 (그림/글상자 분기) */
  private setObjectProperties(ref: { sec: number; ppi: number; ci: number; type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole' }, props: Record<string, unknown>): void {
    _picture.setObjectProperties.call(this, ref, props);
  }

  /** 개체를 타입에 따라 삭제한다 (그림/글상자 분기) */
  private deleteObjectControl(ref: { sec: number; ppi: number; ci: number; type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole' }): void {
    _picture.deleteObjectControl.call(this, ref);
  }

  /** [Task #2230] 그림 미지정 placeholder 에 그림 지정 (파일 선택 → assignPictureImage) */
  private promptAssignPictureImage(ref: { sec: number; ppi: number; ci: number; type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole'; cellPath?: any }): void {
    _picture.promptAssignPictureImage.call(this, ref);
  }

  /** 그림 객체 선택 시 외곽선 + 핸들을 렌더링한다 */
  private renderPictureObjectSelection(): void {
    _picture.renderPictureObjectSelection.call(this);
  }

  /** 그림 객체 선택을 해제한다 (있으면) */
  private exitPictureObjectSelectionIfNeeded(): void {
    _picture.exitPictureObjectSelectionIfNeeded.call(this);
  }

  /** 클릭 좌표가 글상자의 경계선 위인지 판정한다 */
  private isShapeBorderClick(
    pageX: number, pageY: number,
    shape: { sec: number; ppi: number; ci: number },
  ): boolean {
    return _picture.isShapeBorderClick.call(this, pageX, pageY, shape);
  }

  // ─── 그림 핸들 드래그 리사이즈 ─────────────────────────


  /** 드래그 중 실시간 피드백: 핸들 위치를 새 bbox에 맞춰 재렌더 */
  private updatePictureResizeDrag(e: MouseEvent): void {
    _picture.updatePictureResizeDrag.call(this, e);
  }

  /** 드래그 완료: 새 크기를 WASM에 반영 */
  private finishPictureResizeDrag(e: MouseEvent): void {
    _picture.finishPictureResizeDrag.call(this, e);
  }

  /** 드래그 delta로 새 bbox 계산 (page coords) */
  private calcResizedBbox(e: MouseEvent, zoom: number): { x: number; y: number; width: number; height: number } {
    return _picture.calcResizedBbox.call(this, e, zoom);
  }

  private cleanupPictureResizeDrag(): void {
    _picture.cleanupPictureResizeDrag.call(this);
  }

  // [hwpx-cowork] 쪽을 넘겨도 시작 쪽 기준으로 총 이동량을 구하고, 놓은 쪽 안의 좌표는 따로 보관한다.
  private updateObjectMovePreview(
    state: ObjectMovePreview, renderer: TableObjectRenderer | null, e: MouseEvent, threshold = 0,
  ): void {
    const sc = this.container.querySelector<HTMLElement>('#scroll-content');
    if (!sc) return;
    const rect = sc.getBoundingClientRect();
    const zoom = this.viewportManager.getZoom();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const left = this.virtualScroll.getPageLeftResolved(state.pageIndex, sc.clientWidth);
    const top = this.virtualScroll.getPageOffset(state.pageIndex);
    let dx = x - left - state.startPageX * zoom;
    let dy = y - top - state.startPageY * zoom;
    if (!state.hasMoved && Math.hypot(dx, dy) < threshold) return;
    state.hasMoved = true;
    // [hwpx-cowork] 2026-12-03 보기 > 격자 설정의 격자 방식 — 개체 왼쪽 위 꼭짓점을 격자에 붙인다(감사 D7, grid-snap.ts).
    // 미리보기·놓을 때 오프셋·다른 쪽에 놓을 때의 자리 모두 붙인 양을 쓴다.
    let snapX = 0;
    let snapY = 0;
    const grid = getGridViewSettings();
    if (grid.visible && grid.snapMode !== 'free') {
      const corner = this.objectMoveCorner(state);
      if (corner) {
        try {
          const info = this.wasm.getPageInfo(state.pageIndex);
          const snapped = snapObjectCorner(grid, info, corner.x + dx / zoom, corner.y + dy / zoom);
          snapX = (snapped.x - corner.x) * zoom - dx;
          snapY = (snapped.y - corner.y) * zoom - dy;
          dx += snapX;
          dy += snapY;
        } catch { /* 쪽 정보를 못 얻으면 붙이지 않는다 */ }
      }
    }
    // [hwpx-cowork] 2026-11-30 K15 E-7: 화면 px → HU 는 `page-units.ts` 한 자리(같은 식).
    state.totalDeltaH = screenPxToHu(dx, zoom);
    state.totalDeltaV = screenPxToHu(dy, zoom);
    const page = this.virtualScroll.getPageAtPoint(x, y);
    state.dropPage = page;
    state.dropX = (x + snapX - (page === state.pageIndex ? left : this.virtualScroll.getPageLeftResolved(page, sc.clientWidth))) / zoom;
    state.dropY = (y + snapY - (page === state.pageIndex ? top : this.virtualScroll.getPageOffset(page))) / zoom;
    renderer?.previewMove(dx, dy);
  }

  /** [hwpx-cowork] 2026-12-03 끌기 시작 때 개체 왼쪽 위 꼭짓점(쪽 px) — 그림은 잡은 자리에서, 표는 표 상자에서(한 번만 잰다) */
  private objectMoveCorner(state: ObjectMovePreview): { x: number; y: number } | null {
    const s = state as ObjectMovePreview & {
      grabOffsetX?: number; grabOffsetY?: number; snapCorner?: { x: number; y: number } | null;
      tableRef?: TableRef;
    };
    if (typeof s.grabOffsetX === 'number' && typeof s.grabOffsetY === 'number') {
      return { x: s.startPageX - s.grabOffsetX, y: s.startPageY - s.grabOffsetY };
    }
    if (s.tableRef) {
      if (s.snapCorner === undefined) {
        try {
          const ref = s.tableRef;
          const b = ref.path && ref.path.length > 1
            ? tablePageFrame(pageCells(this.wasm, ref, s.pageIndex), s.pageIndex)
            : this.wasm.getTableBBoxAtPage(ref.sec, ref.ppi, ref.ci, s.pageIndex);
          s.snapCorner = b && { x: b.x, y: b.y };
        } catch { s.snapCorner = null; }
      }
      return s.snapCorner;
    }
    return null;
  }

  private cancelObjectDragPreview(redraw = true): boolean {
    if (this.tableHandleDrag || this.isResizeDragging) {
      this.tableHandleDrag = null;
      this.cleanupResizeDrag();
      this.tableObjectRenderer?.clearDragPreview();
      document.removeEventListener('mouseup', this.onMouseUpBound);
      if (redraw && this.cursor.isInTableObjectSelection()) this.renderTableObjectSelection();
      return true;
    }
    if (!this.isMoveDragging && !this.isPictureMoveDragging &&
        !this.isPictureResizeDragging && !this.isPictureRotateDragging) return false;
    const hadPictureOutline = this.isPictureResizeDragging || this.isPictureRotateDragging;
    this.isMoveDragging = this.isPictureMoveDragging = this.isPictureRotateDragging = false;
    this.moveDragState = this.pictureMoveState = this.pictureRotateState = null;
    this.cleanupPictureResizeDrag();
    this.tableObjectRenderer?.previewMove(0, 0);
    this.pictureObjectRenderer?.previewMove(0, 0);
    if (redraw && hadPictureOutline) this.renderPictureObjectSelection();
    return true;
  }

  // ─── 그림 이동 드래그 ──────────────────────────────

  /** 마우스 드래그로 그림 이동 — 드래그 중 갱신 */
  private updatePictureMoveDrag(e: MouseEvent): void {
    _picture.updatePictureMoveDrag.call(this, e);
  }

  /** 마우스 드래그로 그림 이동 — 드래그 종료 */
  private finishPictureMoveDrag(): void {
    _picture.finishPictureMoveDrag.call(this);
  }

  /** 마우스 드래그로 그림 회전 — 드래그 업데이트 */
  private updatePictureRotateDrag(e: MouseEvent): void {
    _picture.updatePictureRotateDrag.call(this, e);
  }

  /** 마우스 드래그로 그림 회전 — 드래그 종료 */
  private finishPictureRotateDrag(e: MouseEvent): void {
    _picture.finishPictureRotateDrag.call(this, e);
  }

  /* [Task #394] 셀 진입 자동 ON 로직 비활성화 — 호출 지점 (updateCaretAndScroll, updateCaretNoScroll)
     의 호출도 같이 주석 처리됨. 되돌리려면 본 블록 주석 + 호출 지점 주석 + 상태 변수 / 이벤트 핸들러
     주석을 동시에 풀면 이전 동작 복원.

  // 셀 진입/탈출 시 투명선 자동 ON/OFF
  private checkTransparentBordersTransition(): void {
    const nowInCell = this.cursor.isInCell() && !this.cursor.isInTextBox();
    if (nowInCell && !this.wasInCell) {
      // 셀 밖 → 셀 진입: 자동 ON
      if (!this.manualTransparentBorders) {
        this.autoTransparentBorders = true;
        this.wasm.setShowTransparentBorders(true);
        document.querySelectorAll('[data-cmd="view:border-transparent"]').forEach(el => {
          el.classList.add('active');
        });
        this.eventBus.emit('document-changed');
      }
    } else if (!nowInCell && this.wasInCell) {
      // 셀 안 → 셀 탈출: 자동으로 켜진 경우에만 OFF
      if (this.autoTransparentBorders && !this.manualTransparentBorders) {
        this.autoTransparentBorders = false;
        this.wasm.setShowTransparentBorders(false);
        document.querySelectorAll('[data-cmd="view:border-transparent"]').forEach(el => {
          el.classList.remove('active');
        });
        this.eventBus.emit('document-changed');
      }
    }
    this.wasInCell = nowInCell;
  }
  */

  /** 캐럿이 화면 밖이면 스크롤을 조정한다 */
  private scrollCaretIntoView(rect: import('@/core/types').CursorRect): void {
    const zoom = this.viewportManager.getZoom();
    const pageOffset = this.virtualScroll.getPageOffset(rect.pageIndex);
    const pageLeft = this.virtualScroll.getPageLeftResolved(
      rect.pageIndex,
      this.container.scrollWidth,
    );
    const caretDocY = pageOffset + rect.y * zoom;
    const caretDocX = pageLeft + rect.x * zoom;
    const caretHeight = rect.height * zoom;

    const scrollTop = this.container.scrollTop;
    const viewHeight = this.container.clientHeight;
    const scrollLeft = this.container.scrollLeft;
    const viewWidth = this.container.clientWidth;
    const margin = 20; // 여백 px

    if (caretDocY < scrollTop + margin) {
      // 캐럿이 화면 위쪽 밖
      this.container.scrollTop = Math.max(0, caretDocY - margin);
    } else if (caretDocY + caretHeight > scrollTop + viewHeight - margin) {
      // 캐럿이 화면 아래쪽 밖
      this.container.scrollTop = caretDocY + caretHeight - viewHeight + margin;
    }

    if (caretDocX < scrollLeft + margin) {
      this.container.scrollLeft = Math.max(0, caretDocX - margin);
    } else if (caretDocX > scrollLeft + viewWidth - margin) {
      this.container.scrollLeft = caretDocX - viewWidth + margin;
    }
  }

  /** [hwpx-cowork] 2026-12-30 캐럿 위끝의 화면 y — 펼쳐진 도구 상자가 캐럿을 덮었는지 볼 때 쓴다(`CommandRibbon`). */
  caretScreenTop(): number | null {
    const rect = this.cursor.getRect();
    if (!this.active || !rect) return null;
    return this.container.getBoundingClientRect().top - this.container.scrollTop
      + this.virtualScroll.getPageOffset(rect.pageIndex) + rect.y * this.viewportManager.getZoom();
  }

  /** 문서 로딩 후 저장된 캐럿 위치에 캐럿을 배치한다 */
  /**
   * [hwpx-cowork] 2026-12-29 새 문서를 실은 뒤 앞 문서의 머리말/꼬리말·각주 편집 상태를 남기지 않는다 — 남으면 캐럿은 본문에 있는데
   * 키는 (새 문서에 없을 수도 있는) 머리말로 간다. 고치던 자리를 되살리는 일은 호스트가 한다(플러그인 restoreSubEdit).
   */
  private leaveSubEditors(): void {
    try {
      if (this.cursor.isInHeaderFooter()) {
        this.cursor.exitHeaderFooterMode();
        emitHeaderFooterModeChanged(this.eventBus, this.cursor);
      }
      if (this.cursor.isInFootnote()) {
        this.cursor.exitFootnoteMode();
        this.eventBus.emit('footnoteModeChanged', false);
      }
    } catch (e) {
      console.warn('[InputHandler] 머리말·각주 편집 정리 실패:', e);
    }
  }

  activateWithCaretPosition(): void {
    this.leaveSubEditors();
    try {
      const savedPos = this.wasm.getCaretPosition();
      if (savedPos) {
        this.cursor.moveTo(savedPos);
      } else {
        this.cursor.moveTo({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 });
      }
      this.cursor.resetPreferredX();
      this.active = true;

      const rect = this.cursor.getRect();
      // 문서 초기화 직후에도 실제 캐럿 쪽을 편집 focus로 확정한다. 이 발행이 없으면
      // CanvasView는 첫 쪽을 viewport fallback으로만 알고, 줌으로 배치가 바뀔 때
      // 눈금자 대상도 뷰포트 중심의 다른 쪽으로 이동한다.
      showInitialCaretAndPublishFocus(
        rect,
        this.viewportManager.getZoom(),
        this.caret,
        this.eventBus,
      );
      this.emitCursorFormatState();
      this.focusTextarea();
    } catch (e) {
      console.warn('[InputHandler] 캐럿 자동 배치 실패:', e);
      // 실패 시 문서 시작에 배치
      this.cursor.moveTo({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 });
      this.active = true;
      const rect = this.cursor.getRect();
      showInitialCaretAndPublishFocus(
        rect,
        this.viewportManager.getZoom(),
        this.caret,
        this.eventBus,
      );
      this.focusTextarea();
    }
  }

  /** 캐럿을 숨기고 히스토리를 초기화한다 */
  /** textarea에 포커스를 복원한다 (대화상자 닫힌 후 등) */
  focus(): void {
    this.focusTextarea();
  }

  deactivate(): void {
    this.cancelPendingObjectCut?.();
    this.cancelPendingObjectCut = null;
    this.flushDeferredPaginationIfNeeded('before-deactivate', false);
    this.active = false;
    // 문서 교체와 mutation renderer 선택이 경합해 layout 완료 이벤트가 생략돼도
    // 이전 문서의 one-shot reveal 예약을 다음 문서로 넘기지 않는다.
    this.caretLayoutReveal.clear();
    this.cancelDeferredPaginationFlush();
    this.deferredPaginationRunner.cancel();
    this.typesetTailRunner.cancel(); // [hwpx-cowork] 2026-11-20
    this.deferredPaginationPending = false;
    this.resetRawTextMutationEffects();
    this.isComposing = false;
    this.compositionAnchor = null;
    this.compositionLength = 0;
    this.compositionBodyLogical = false;
    this._compositionCovered = '';
    // [#7489] 기록되기 전 덮은 조합의 문단 조각은 해제만 한다. deactivate 는 문서를 바꾼 뒤 불리므로
    // (같은 코어를 다시 쓰는 새 문서 포함) 되살리면 옛 문단이 새 문서에 끼어든다.
    if (this._compositionFragment !== null) this.wasm.discardDeleteFragment(this._compositionFragment);
    this._compositionFragment = null;
    // [#4162] 문서 전환·닫기에서 안 지우면, 이전 문서에서 예약한 서식이 새 문서의
    // 흔한 시작 캐럿 위치(예: {sec:0,para:0,offset:0})와 우연히 일치할 때 새 문서
    // 첫 글자로 새어 들어간다 — 실행 확인: deactivate() 호출 전후 필드가 안 바뀜.
    this.pendingCharShape = null;
    this.pendingCharShapeAnchor = null;
    this._lastCompositionText = '';
    this._lastComposedText = '';
    this._pendingNavAfterIME = null;
    this._imeNavigationGuard.reset();
    this._cellBlockLetterImeGuard.reset();
    if (this._iosInputTimer) {
      clearTimeout(this._iosInputTimer);
      this._iosInputTimer = null;
    }
    this._iosAnchor = null;
    this._iosBeforePageIndex = undefined;
    this._iosComposing = false;
    this._iosLength = 0;
    this._iosPrevText = '';
    this._iosRequiresFullRefresh = false;
    this.textarea.value = '';
    this.caret.hide();
    this.fieldMarker.hide();
    this.cursor.clearSelection();
    this.selectionRenderer.clear();
    this.history.clear(this.wasm);
  }

  dispose(): void {
    this.cancelPendingObjectCut?.();
    this.cancelPendingObjectCut = null;
    this.cancelObjectDragPreview(false);
    this.flushDeferredPaginationIfNeeded('before-dispose', false);
    if (this.isResizeDragging) {
      this.cleanupResizeDrag();
    }
    if (this.dragRafId) {
      cancelAnimationFrame(this.dragRafId);
      this.dragRafId = 0;
    }
    this.cellSelectionDragState = null;
    this.cellSelectionDragCandidate = null;
    this.stopTextSelectionDragAutoScroll();
    if (this.resizeHoverRafId) {
      cancelAnimationFrame(this.resizeHoverRafId);
      this.resizeHoverRafId = 0;
    }
    this.cancelDeferredPaginationFlush();
    this.deferredPaginationRunner.cancel();
    this.typesetTailRunner.cancel(); // [hwpx-cowork] 2026-11-20
    this.deferredPaginationPending = false;
    this.resetRawTextMutationEffects();
    this.isComposing = false;
    this.compositionAnchor = null;
    this.compositionLength = 0;
    this.compositionBodyLogical = false;
    this._compositionCovered = '';
    // [#7489] 기록되기 전 덮은 조합의 문단 조각을 해제한다(deactivate 와 같다).
    if (this._compositionFragment !== null) this.wasm.discardDeleteFragment(this._compositionFragment);
    this._compositionFragment = null;
    // [#4162] 문서 전환·닫기에서 안 지우면, 이전 문서에서 예약한 서식이 새 문서의
    // 흔한 시작 캐럿 위치(예: {sec:0,para:0,offset:0})와 우연히 일치할 때 새 문서
    // 첫 글자로 새어 들어간다 — 실행 확인: deactivate() 호출 전후 필드가 안 바뀜.
    this.pendingCharShape = null;
    this.pendingCharShapeAnchor = null;
    this._lastCompositionText = '';
    this._lastComposedText = '';
    this._pendingNavAfterIME = null;
    this._imeNavigationGuard.reset();
    this._cellBlockLetterImeGuard.reset();
    if (this._iosInputTimer) {
      clearTimeout(this._iosInputTimer);
      this._iosInputTimer = null;
    }
    this._iosAnchor = null;
    this._iosBeforePageIndex = undefined;
    this._iosComposing = false;
    this._iosLength = 0;
    this._iosPrevText = '';
    this._iosRequiresFullRefresh = false;
    document.removeEventListener('keydown', this.onF11InterceptBound, true);
    this.container.removeEventListener('mousedown', this.onClickBound);
    this.container.removeEventListener('dblclick', this.onDblClickBound);
    this.container.removeEventListener('contextmenu', this.onContextMenuBound);
    this.container.removeEventListener('mousemove', this.onMouseMoveBound);
    document.removeEventListener('mousemove', this.onMouseMoveBound);
    document.removeEventListener('mouseup', this.onMouseUpBound);
    this.textarea.removeEventListener('keydown', this.onKeyDownBound);
    document.removeEventListener('keyup', this.onKeyUpBound, true);
    window.removeEventListener('blur', this.onIMEWindowBlurBound);
    this.textarea.removeEventListener('input', this.onInputBound);
    this.textarea.removeEventListener('compositionstart', this.onCompositionStartBound);
    this.textarea.removeEventListener('compositionend', this.onCompositionEndBound);
    this.textarea.removeEventListener('blur', this.onInputBlurBound);
    this.textarea.removeEventListener('copy', this.onCopyBound);
    this.textarea.removeEventListener('cut', this.onCutBound);
    this.textarea.removeEventListener('paste', this.onPasteBound);
    this.textarea.remove();
    this.caret.dispose();
    this.fieldMarker.dispose();
    this.selectionRenderer.dispose();
    this.cellSelectionRenderer?.dispose();
    this.tableObjectRenderer?.dispose();
    this.tableResizeRenderer?.dispose();
    this.protectedCellHoverEl?.remove();
    this.contextMenu?.dispose();
  }

  // ─── 커맨드 시스템용 public 접근자 ─────────────────────────

  /** 커맨드 디스패처를 주입한다 (main.ts에서 호출) */
  setDispatcher(d: CommandDispatcher): void { this.dispatcher = d; }

  /** 현재 편집 모드를 설정한다 */
  setEditMode(mode: EditorEditMode): void {
    this.editMode = mode;
    if (mode === 'form') {
      if (this.cursor.isInPictureObjectSelection()) {
        this.cursor.moveOutOfSelectedPicture();
        this.pictureObjectRenderer?.clear();
        this.eventBus.emit('picture-object-selection-changed', false);
      }
      if (this.cursor.isInTableObjectSelection()) {
        this.cursor.moveOutOfSelectedTable();
        this.tableObjectRenderer?.clear();
        this.eventBus.emit('table-object-selection-changed', false);
      }
    }
    this.eventBus.emit('command-state-changed');
  }

  /** 양식 모드인가? */
  isFormMode(): boolean { return this.editMode === 'form'; }

  /** 현재 커서가 양식 모드에서 편집 가능한 누름틀 안인가? */
  canEditCurrentFormField(): boolean {
    return this.isEditableFormFieldPosition(this.cursor.getPosition());
  }

  private isSameTextContainer(a: DocumentPosition, b: DocumentPosition): boolean {
    if (a.sectionIndex !== b.sectionIndex) return false;
    if (a.paragraphIndex !== b.paragraphIndex) return false;
    if (a.parentParaIndex !== b.parentParaIndex) return false;
    if (a.controlIndex !== b.controlIndex) return false;
    if (a.cellIndex !== b.cellIndex) return false;
    if (a.cellParaIndex !== b.cellParaIndex) return false;
    if ((a.isTextBox ?? false) !== (b.isTextBox ?? false)) return false;
    return JSON.stringify(a.cellPath ?? []) === JSON.stringify(b.cellPath ?? []);
  }

  private getFormFieldInfoAt(pos: DocumentPosition): any | null {
    if (this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) return null;
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      if (!fi?.inField) return null;
      if (fi.fieldType !== 'clickhere') return null;
      return fi;
    } catch {
      return null;
    }
  }

  private isEditableFormFieldPosition(pos: DocumentPosition): boolean {
    const fi = this.getFormFieldInfoAt(pos);
    if (!fi?.editableInForm) return false;
    const start = fi.startCharIdx ?? -1;
    const end = fi.endCharIdx ?? -1;
    return pos.charOffset >= start && pos.charOffset <= end;
  }

  /**
   * [hwpx-cowork] 2026-12-15 캐럿 자리가 읽기 전용 필드(문서 정보·날짜 코드·문서 날짜·파일 경로) 안이라 글 넣기·글자 지우기를 막는가 — 한/글 2022 실측
   * (한/글 문서 p12: 안에서 글자·IME·Tab·Enter·Backspace·Delete 는 아무 일도 없다).
   */
  readOnlyFieldBlocks(pos: DocumentPosition): boolean {
    if (this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) return false;
    const target = codeControlTarget(pos);
    if (!target) return false;
    return this.wasm.getReadOnlyFieldEdit(target, pos.charOffset, pos.codeGap, 'insert').act === 'block';
  }

  /** [hwpx-cowork] 2026-12-15 읽기 전용 필드 안에서 막는 편집 명령 — 글 넣기·Tab·줄 나눔·문단 나누기·글자 지우기·(선택 없는) 붙여넣기 */
  private readOnlyFieldRejects(desc: OperationDescriptor): boolean {
    try {
      if (desc.kind === 'command') {
        const type = desc.command.type;
        if (!['insertText', 'insertTab', 'insertLineBreak', 'splitParagraph', 'splitParagraphInCell', 'deleteText'].includes(type)) return false;
        return this.readOnlyFieldBlocks((desc.command as any).position ?? this.cursor.getPosition());
      }
      if (desc.kind === 'snapshot' && /^paste/.test(desc.operationType) && !this.cursor.hasSelection()) {
        return this.readOnlyFieldBlocks(this.cursor.getPosition());
      }
    } catch { /* 판정 못 하면 막지 않는다 */ }
    return false;
  }

  canInsertTextInFormMode(pos: DocumentPosition): boolean {
    if (this.readOnlyFieldBlocks(pos)) return false;
    if (this.editMode !== 'form') return true;
    return this.isEditableFormFieldPosition(pos);
  }

  canDeleteTextInFormMode(pos: DocumentPosition, count: number): boolean {
    if (this.readOnlyFieldBlocks(pos)) return false;
    if (this.editMode !== 'form') return true;
    const fi = this.getFormFieldInfoAt(pos);
    if (!fi?.editableInForm) return false;
    const start = fi.startCharIdx ?? -1;
    const end = fi.endCharIdx ?? -1;
    return pos.charOffset >= start && pos.charOffset + count <= end;
  }

  canDeleteSelectionInFormMode(): boolean {
    // [hwpx-cowork] Ordinary body edits use DeleteSelectionCommand's snapshot
    // and deleteRangeAcross. Keep the single-field boundary only in form mode.
    if (this.editMode !== 'form') return true;
    const sel = this.cursor.getSelectionOrdered();
    if (sel && sel.start.sectionIndex !== sel.end.sectionIndex) {
      showToast({ message: t('editor.crossSectionSelectionUnsupported') });
      return false;
    }
    if (!sel) return this.canEditCurrentFormField();
    if (!this.isSameTextContainer(sel.start, sel.end)) return false;
    const fi = this.getFormFieldInfoAt(sel.start);
    if (!fi?.editableInForm) return false;
    if (fi.fieldId === undefined) return false;
    const endInfo = this.getFormFieldInfoAt(sel.end);
    if (!endInfo?.editableInForm || endInfo.fieldId !== fi.fieldId) return false;
    const start = fi.startCharIdx ?? -1;
    const end = fi.endCharIdx ?? -1;
    return sel.start.charOffset >= start && sel.end.charOffset <= end;
  }

  moveToAdjacentFormField(delta: number): boolean {
    if (this.editMode !== 'form') return false;
    const currentInfo = this.getFormFieldInfoAt(this.cursor.getPosition());
    const currentFieldId = currentInfo?.fieldId;
    const currentKey = this.formFieldSortKey(this.cursor.getPosition());
    const fields = this.wasm.getFieldList()
      .filter((field: any) =>
        field.fieldType === 'clickhere'
        && field.editableInForm === true
        && typeof field.startCharIdx === 'number')
      .map((field: any) => {
        const pos = this.formFieldPosition(field);
        return pos ? { field, pos, key: this.formFieldSortKey(pos) } : null;
      })
      .filter(Boolean)
      .sort((a: any, b: any) => this.compareFormFieldKeys(a.key, b.key));

    if (fields.length === 0) return false;

    const forward = delta >= 0;
    const withoutCurrent = fields.filter((entry: any) => entry.field.fieldId !== currentFieldId);
    const candidates = withoutCurrent.length > 0 ? withoutCurrent : fields;
    const target = forward
      ? candidates.find((entry: any) => this.compareFormFieldKeys(entry.key, currentKey) > 0) ?? candidates[0]
      : [...candidates].reverse().find((entry: any) => this.compareFormFieldKeys(entry.key, currentKey) < 0) ?? candidates[candidates.length - 1];

    if (!target) return false;
    this.cursor.clearSelection();
    this.cursor.moveTo(target.pos);
    this.cursor.resetPreferredX();
    this.active = true;
    this.updateCaret();
    this.updateFieldMarkers();
    this.focusTextarea();
    this.eventBus.emit('command-state-changed');
    return true;
  }

  private formFieldPosition(field: any): DocumentPosition | null {
    const loc = field.location;
    if (!loc || typeof loc.sectionIndex !== 'number' || typeof loc.paraIndex !== 'number') {
      return null;
    }
    const charOffset = typeof field.startCharIdx === 'number' ? field.startCharIdx : 0;
    const path = Array.isArray(loc.path) ? loc.path : [];
    if (path.length === 0) {
      return { sectionIndex: loc.sectionIndex, paragraphIndex: loc.paraIndex, charOffset };
    }

    const cellPath = path.map((entry: any) => ({
      controlIndex: entry.controlIndex ?? 0,
      cellIndex: entry.type === 'textbox' ? 0 : (entry.cellIndex ?? 0),
      cellParaIndex: entry.paraIndex ?? 0,
    }));
    const last = cellPath[cellPath.length - 1];
    const lastRaw = path[path.length - 1] ?? {};
    return {
      sectionIndex: loc.sectionIndex,
      paragraphIndex: last.cellParaIndex,
      charOffset,
      parentParaIndex: loc.paraIndex,
      controlIndex: cellPath[0].controlIndex,
      cellIndex: last.cellIndex,
      cellParaIndex: last.cellParaIndex,
      cellPath,
      isTextBox: lastRaw.type === 'textbox',
    };
  }

  private formFieldSortKey(pos: DocumentPosition): number[] {
    const pathKey = (pos.cellPath ?? [])
      .flatMap((entry: any) => [
        entry.controlIndex ?? entry.controlIdx ?? 0,
        entry.cellIndex ?? entry.cellIdx ?? 0,
        entry.cellParaIndex ?? entry.cellParaIdx ?? 0,
      ]);
    return [
      pos.sectionIndex,
      pos.parentParaIndex ?? pos.paragraphIndex,
      ...pathKey,
      pos.paragraphIndex,
      pos.charOffset,
    ];
  }

  private compareFormFieldKeys(a: number[], b: number[]): number {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const av = a[i] ?? -1;
      const bv = b[i] ?? -1;
      if (av !== bv) return av - bv;
    }
    return 0;
  }

  private isOperationAllowedInEditMode(desc: OperationDescriptor): boolean {
    if (this.editMode !== 'form') return true;
    // [Task #2337-review] kind:'record' 는 이미 적용된 뮤테이션을 히스토리에 기록만 한다.
    // form mode 에서 이를 드롭하면 그 뮤테이션이 undo 불가한 미기록 편집으로 남아(더블클릭
    // 진입한 HF/FN 입력·Enter 분할 등) 이 커밋이 막으려는 무언 손실 경로가 그대로 유지된다.
    // 뮤테이션 적용 여부는 호출부의 form-mode 게이트(IME 조합·본문 입력 경로)가 이미 결정하므로,
    // 이미 적용된 편집은 항상 기록한다.
    if (desc.kind === 'record') return true;
    if (desc.kind === 'snapshot') return desc.operationType === 'formAction' && this.formActionOnly;

    const command = desc.command as any;
    switch (command.type) {
      case 'insertText':
        return this.canInsertTextInFormMode(command.position ?? this.cursor.getPosition());
      case 'deleteText':
        return this.canDeleteTextInFormMode(command.position ?? this.cursor.getPosition(), command.count ?? 1);
      case 'deleteSelection':
        return this.canDeleteSelectionInFormMode();
      default:
        return false;
    }
  }

  /** 편집 영역이 활성 상태인지 (문서 로드 + 편집 영역 포커스) */
  isActive(): boolean { return this.active; }

  /** 컨텍스트 메뉴를 주입한다 (main.ts에서 호출) */
  setContextMenu(cm: ContextMenu): void { this.contextMenu = cm; }

  /** 커맨드 팔레트를 주입한다 (main.ts에서 호출) */
  setCommandPalette(cp: CommandPalette): void { this.commandPalette = cp; }

  /** 셀 선택 렌더러를 주입한다 (main.ts에서 호출) */
  setCellSelectionRenderer(r: CellSelectionRenderer): void { this.cellSelectionRenderer = r; }

  /** 표 객체 선택 렌더러를 주입한다 (main.ts에서 호출) */
  setTableObjectRenderer(r: TableObjectRenderer): void { this.tableObjectRenderer = r; }

  /** 그림 객체 선택 렌더러를 주입한다 (main.ts에서 호출) */
  setPictureObjectRenderer(r: TableObjectRenderer): void { this.pictureObjectRenderer = r; }

  /** 그림 객체 선택 모드인가? */
  isInPictureObjectSelection(): boolean { return this.cursor.isInPictureObjectSelection(); }

  /** 선택된 그림/글상자 참조 반환 ([Task #825] headerFooter 동반 시 머리말/꼬리말 picture marker) */
  getSelectedPictureRef(): { sec: number; ppi: number; ci: number; type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole'; cellIdx?: number; cellParaIdx?: number; outerTableControlIdx?: number; cellPath?: Array<{ controlIndex: number; cellIndex: number; cellParaIndex: number }>; noteRef?: any; headerFooter?: { kind: 'header' | 'footer'; outerParaIdx: number; outerControlIdx: number } } | null { return this.cursor.getSelectedPictureRef(); }

  /**
   * 선택된 개체 밖(인접 문단)의 위치 — 커서를 옮기지 않는다 (Task #3351).
   *
   * 개체 조작을 기록하는 쪽이 "그 조작이 일어난 자리" 를 캐럿으로 남기기 위해 쓴다.
   */
  getPositionOutsideSelectedPicture(): DocumentPosition | null {
    return this.cursor.positionOutsideSelectedPicture();
  }

  /** 다중 선택된 개체 목록 */
  getSelectedPictureRefs(): { sec: number; ppi: number; ci: number; type: string }[] { return this.cursor.getSelectedPictureRefs(); }

  /** 다중 선택 상태인가? */
  isMultiPictureSelection(): boolean { return this.cursor.isMultiPictureSelection(); }

  /** 지정 개체를 선택 상태로 진입 */
  selectPictureObject(sec: number, ppi: number, ci: number, type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole', hostPath?: CellPathEntry[]): void {
    this.cursor.enterPictureObjectSelectionDirect(
      sec, ppi, ci, type, undefined, undefined, undefined, undefined, hostPath,
    );
    this.renderPictureObjectSelection();
    this.eventBus.emit('picture-object-selection-changed', true);
  }

  /** 그림 삭제 후: 선택 해제 + afterEdit */
  /** 커서 위치 반환 */
  getPosition(): { sectionIndex: number; paragraphIndex: number; charOffset: number } {
    return this.cursor.getPosition();
  }

  /** 편집 완료 후 렌더링 갱신 */
  triggerAfterEdit(): void {
    this.afterEdit();
  }

  exitPictureObjectSelectionAndAfterEdit(): void {
    this.exitPictureObjectSelectionIfNeeded();
    this.afterEdit();
  }

  /** 글상자 내부 텍스트 편집 모드 진입 */
  private enterTextboxEditing(sec: number, ppi: number, ci: number): void {
    this.enterInlineEditing(sec, ppi, ci, 0);
  }

  /** 글상자 내부 텍스트 편집 모드 진입 */
  private enterInlineEditing(sec: number, ppi: number, ci: number, charOffset = 0): void {
    this.cursor.clearSelection();
    this.cursor.moveTo({
      sectionIndex: sec,
      paragraphIndex: 0,
      charOffset,
      parentParaIndex: ppi,
      controlIndex: ci,
      cellIndex: 0,
      cellParaIndex: 0,
      isTextBox: true,
    });
    this.cursor.resetPreferredX();
    this.updateCaret();
    this.focusTextarea();
  }

  /** [hwpx-cowork] 한/글 2022와 같이 선택한 개체가 소유하는 캡션 문단에서 편집을 시작한다. */
  enterCaptionEditing(
    sec: number, ppi: number, ci: number, charOffset: number,
    hostPath: CellPathLike | undefined, table: boolean,
  ): void {
    const path: CellPathEntry[] = (hostPath ?? []).map(step => 'controlIndex' in step ? step : {
      controlIndex: step.controlIdx, cellIndex: step.cellIdx, cellParaIndex: step.cellParaIdx,
    });
    const owner = { controlIndex: ci, cellIndex: table ? 65534 : 0, cellParaIndex: 0 };
    path.push(owner);
    const outer = path[0];
    let isTextBox: boolean | undefined = !table && path.length === 1 ? true : undefined;
    if (path.length > 1) {
      try { isTextBox = !!this.wasm.getShapeProperties(sec, ppi, outer.controlIndex) || undefined; }
      catch { /* 바깥 컨테이너는 표다. */ }
    }
    this.cursor.clearSelection();
    this.cursor.moveTo({
      sectionIndex: sec,
      paragraphIndex: 0,
      charOffset,
      parentParaIndex: ppi,
      controlIndex: outer.controlIndex,
      cellIndex: owner.cellIndex,
      cellParaIndex: 0,
      cellPath: path,
      isTextBox,
    });
    this.cursor.resetPreferredX();
    this.updateCaret();
    this.focusTextarea();
  }

  /** 선택한 표 또는 캐럿이 있는 표의 주소. 중첩 표의 마지막 항목은 해당 표를 가리킨다. */
  getCaptionTableRef(): { sec: number; ppi: number; ci: number; cellPath?: CellPathEntry[] } | null {
    const selected = this.getSelectedTableRef();
    if (selected) return selected;
    const pos = this.getCursorPosition();
    if (pos.isTextBox && (pos.cellPath?.length ?? 0) < 2) return null;
    return this.getCellTableContext();
  }

  /** 표 경계선 리사이즈 렌더러를 주입한다 (main.ts에서 호출) */
  setTableResizeRenderer(r: TableResizeRenderer): void { this.tableResizeRenderer = r; }

  /** 선택 영역이 있는가? */
  hasSelection(): boolean { return this.getNonEmptySelection() !== null; }
  /** [hwpx-cowork] 글자 선택과 별도로 복사할 수 있는 조판 부호 범위. */
  hasCodeSelection(): boolean { return this.cursor.getCodeGapSelection() !== null; }

  /** 모양 복사 상태가 있는가? */
  hasCopiedFormat(): boolean { return readFormatBrush() !== null; }

  /** 현재 커서 위치를 반환한다 */
  getCursorPosition(): DocumentPosition { return this.cursor.getPosition(); }

  /** 캐럿이 머리말·꼬리말·각주의 별도 좌표계에 있는가. 본문·표 칸 좌표로 읽으면 안 되는 상태다. */
  isInSeparateCaretSpace(): boolean {
    return this.cursor.isInHeaderFooter() || this.cursor.isInFootnote();
  }

  /** 별도 좌표계·개체 선택을 본문 링크 편집으로 오인하지 않도록 명시적으로 차단한다. */
  canEditHyperlink(): boolean {
    return !this.cursor.isInHeaderFooter() && !this.cursor.isInFootnote()
      && !this.cursor.isInCellSelectionMode() && !this.cursor.isInPictureObjectSelection()
      && !this.cursor.isInTableObjectSelection();
  }

  /** 본문 탐색 전에 각주 전용 편집 컨텍스트를 종료한다. */
  exitFootnoteModeForBodyNavigation(): void {
    if (!this.cursor.isInFootnote()) return;
    this.cursor.exitFootnoteMode();
    this.eventBus.emit('footnoteModeChanged', false);
  }

  /** 커서를 지정 위치로 이동하고 캐럿을 표시한다. 성공하면 true 반환. */
  moveCursorTo(pos: DocumentPosition): boolean {
    // 이동 전 위치가 유효한지 사전 검증 (경고 로그 방지)
    try {
      const testRect = this.wasm.getCursorRect(pos.sectionIndex, pos.paragraphIndex, pos.charOffset);
      if (!testRect || testRect.pageIndex === undefined) return false;
    } catch {
      return false;
    }

    this.cursor.clearSelection();
    this.cursor.moveTo(pos);
    this.cursor.resetPreferredX();
    this.active = true;
    const rect = this.cursor.getRect();
    if (rect) {
      this.caret.show(rect, this.viewportManager.getZoom());
      this.updateCaret();
      this.focusTextarea();
      return true;
    }
    this.focusTextarea();
    return false;
  }

  /**
   * 문서 에이전트의 exact body paragraph target을 선택하고 해당 쪽을 뷰포트 중앙에 둔다.
   * 문서를 바꾸지 않는 navigation 전용 경계이며 셀·각주·머리말 좌표는 받지 않는다.
   */
  focusBodyParagraph(section: number, paragraph: number, length: number): boolean {
    if (!Number.isSafeInteger(section) || section < 0
        || !Number.isSafeInteger(paragraph) || paragraph < 0
        || !Number.isSafeInteger(length) || length < 0) return false;
    try {
      if (this.wasm.getParagraphLength(section, paragraph) !== length) return false;
      this.wasm.getCursorRect(section, paragraph, 0);
      this.wasm.getCursorRect(section, paragraph, length);

      this.exitFootnoteModeForBodyNavigation();
      this.cursor.clearSelection();
      this.cursor.moveTo({ sectionIndex: section, paragraphIndex: paragraph, charOffset: 0 });
      this.cursor.setAnchor();
      this.cursor.moveTo({ sectionIndex: section, paragraphIndex: paragraph, charOffset: length });
      this.cursor.resetPreferredX();
      this.active = true;
      this.updateCaret(true);
      this.focusTextarea();

      const rect = this.cursor.getRect();
      if (rect) {
        const zoom = this.viewportManager.getZoom();
        const centerY = this.virtualScroll.getPageOffset(rect.pageIndex) + rect.y * zoom;
        const maxScrollTop = Math.max(0, this.container.scrollHeight - this.container.clientHeight);
        this.container.scrollTop = Math.max(
          0,
          Math.min(maxScrollTop, centerY - this.container.clientHeight / 2),
        );
      }
      return true;
    } catch {
      return false;
    }
  }

  /** 현재 커서 위치의 누름틀 필드와 내용을 제거한다. */
  removeCurrentField(posOverride?: DocumentPosition): void {
    const pos = posOverride ?? this.cursor.getPosition();
    let restorePos: DocumentPosition | null = null;
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      if (fi.inField && fi.fieldType === 'clickhere') {
        restorePos = {
          ...pos,
          charOffset: fi.startCharIdx ?? pos.charOffset,
        };
      }
    } catch {
      restorePos = null;
    }

    try {
      // [Task #2377] 누름틀 제거는 필드+안내문 텍스트를 지운다(문자 수 변경) — 일반
      // 모드에선 snapshot 으로 기록해 undo 가능하게 한다. 아래 양식 모드 분기는 방어적이다:
      // field:remove는 canExecute에서, 키보드 경계 삭제는 tryConfirmRemove…에서 양식 모드를
      // 이미 막으므로 현재 도달 경로가 없다. 미래의 직접 호출이 생겨도 snapshot 게이트의
      // 무언 폐기를 피하려 기존 직접 경로를 보존한다(기록 역연산 설계는 명시적 범위 외).
      if (this.editMode === 'form') {
        const result = this.wasm.removeFieldAt(pos);
        if (!result.ok) return;
        if (restorePos) {
          this.cursor.clearSelection();
          this.cursor.moveTo(restorePos);
          this.cursor.resetPreferredX();
        }
        this.afterEdit();
      } else {
        this.cursor.clearSelection();
        this.executeOperation({
          kind: 'snapshot',
          operationType: 'removeField',
          operation: (wasm) => {
            const result = wasm.removeFieldAt(pos);
            if (!result.ok) throw new Error('removeFieldAt not ok');
            return restorePos ?? pos;
          },
        });
        // 커서 이동·refresh 는 라우터가 수행.
      }
      this.fieldMarker.hide();
      this.fieldStartExitKey = null;
      this.fieldEndExitKey = null;
      this.wasm.clearActiveField();
      this.eventBus.emit('field-info-changed', null);
    } catch (err) {
      console.warn('[InputHandler] 누름틀 제거 실패:', err);
    }
  }

  /** 현재 커서 위치의 누름틀 제거를 한컴처럼 확인 후 수행한다. */
  confirmRemoveCurrentField(): boolean {
    const pos = this.cursor.getPosition();
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      if (!fi.inField || fi.fieldType !== 'clickhere') return false;
    } catch {
      return false;
    }

    void showConfirm('지우기', '[누름틀]을 지울까요?')
      .then((ok) => {
        if (ok) this.removeCurrentField(pos);
        this.focusTextarea();
      })
      .catch(() => {
        this.focusTextarea();
      });
    return true;
  }

  /** 누름틀 끝에서 오른쪽 이동 시 같은 charOffset을 필드 밖 위치로 취급한다. */
  tryExitCurrentFieldEnd(): boolean {
    if (this.arrowGapDecidesField()) return false; // [hwpx-cowork] 2026-12-15 틈 자리가 누름틀 안·밖을 정한다(보기 켬, 또는 끔이어도 그 자리 틈에 누름틀 표지)
    const pos = this.cursor.getPosition();
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      const start = fi.startCharIdx ?? -1;
      const end = fi.endCharIdx ?? -1;
      if (!fi.inField || fi.fieldType !== 'clickhere' || start < 0 || end < 0) return false;
      if (this.isAtExitedFieldEnd(pos, fi)) return false;
      if (pos.charOffset < end) return false;
      this.fieldStartExitKey = null;
      this.fieldEndExitKey = this.fieldBoundaryKey(pos, fi.fieldId, end);
      this.fieldMarker.hide();
      this.wasm.clearActiveField();
      this.eventBus.emit('field-info-changed', null);
      this.eventBus.emit('document-changed');
      this.updateCaret(true);
      requestAnimationFrame(() => this.updateCaret(true));
      return true;
    } catch {
      return false;
    }
  }

  /** 누름틀 시작에서 왼쪽 이동 시 같은 charOffset을 필드 밖 위치로 취급한다. */
  tryExitCurrentFieldStart(): boolean {
    if (this.arrowGapDecidesField()) return false; // [hwpx-cowork] 2026-12-15 틈 자리가 누름틀 안·밖을 정한다(보기 켬, 또는 끔이어도 그 자리 틈에 누름틀 표지)
    const pos = this.cursor.getPosition();
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      const start = fi.startCharIdx ?? -1;
      const end = fi.endCharIdx ?? -1;
      if (!fi.inField || fi.fieldType !== 'clickhere' || start < 0 || end < 0) return false;
      if (this.isAtExitedFieldStart(pos, fi)) return false;
      if (start === end || pos.charOffset > start) return false;
      this.fieldEndExitKey = null;
      this.fieldStartExitKey = this.fieldBoundaryKey(pos, fi.fieldId, start);
      this.fieldMarker.hide();
      this.wasm.clearActiveField();
      this.eventBus.emit('field-info-changed', null);
      this.eventBus.emit('document-changed');
      return true;
    } catch {
      return false;
    }
  }

  /** 누름틀 시작 밖 위치에서 오른쪽 이동하면 같은 charOffset의 필드 내부 시작으로 들어간다. */
  tryEnterExitedFieldStart(): boolean {
    if (this.arrowGapDecidesField()) return false; // [hwpx-cowork] 2026-12-15 틈 자리가 누름틀 안·밖을 정한다(보기 켬, 또는 끔이어도 그 자리 틈에 누름틀 표지)
    const pos = this.cursor.getPosition();
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      if (!fi.inField || fi.fieldType !== 'clickhere' || !this.isAtExitedFieldStart(pos, fi)) {
        return false;
      }
      this.fieldStartExitKey = null;
      this.updateFieldMarkers();
      return true;
    } catch {
      return false;
    }
  }

  /** 누름틀 끝 밖 위치에서 왼쪽 이동하면 같은 charOffset의 필드 내부 끝으로 들어간다. */
  tryEnterExitedFieldEnd(): boolean {
    if (this.arrowGapDecidesField()) return false; // [hwpx-cowork] 2026-12-15 틈 자리가 누름틀 안·밖을 정한다(보기 켬, 또는 끔이어도 그 자리 틈에 누름틀 표지)
    const pos = this.cursor.getPosition();
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      if (!fi.inField || fi.fieldType !== 'clickhere' || !this.isAtExitedFieldEnd(pos, fi)) {
        return false;
      }
      this.fieldEndExitKey = null;
      this.updateFieldMarkers();
      return true;
    } catch {
      return false;
    }
  }

  /** Home 이동 결과가 누름틀 시작이면 한컴처럼 누름틀 이전 위치로 취급한다. */
  markCurrentFieldStartOutside(): boolean {
    if (this.codesViewOn()) return false; // [hwpx-cowork] 2026-12-15 조판 부호 보기: 틈 자리가 누름틀 안·밖을 정한다
    const pos = this.cursor.getPosition();
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      const start = fi.startCharIdx ?? -1;
      const end = fi.endCharIdx ?? -1;
      if (!fi.inField || fi.fieldType !== 'clickhere' || start < 0 || end < 0) return false;
      if (start === end || pos.charOffset !== start) return false;
      this.fieldEndExitKey = null;
      this.fieldStartExitKey = this.fieldBoundaryKey(pos, fi.fieldId, start);
      this.fieldMarker.hide();
      this.wasm.clearActiveField();
      this.eventBus.emit('field-info-changed', null);
      this.eventBus.emit('document-changed');
      this.updateCaret(true);
      requestAnimationFrame(() => this.updateCaret(true));
      return true;
    } catch {
      return false;
    }
  }

  /** End 이동 결과가 누름틀 끝이면 한컴처럼 누름틀 이후 위치로 취급한다. */
  markCurrentFieldEndOutside(): boolean {
    if (this.codesViewOn()) return false; // [hwpx-cowork] 2026-12-15 조판 부호 보기: 틈 자리가 누름틀 안·밖을 정한다
    const pos = this.cursor.getPosition();
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      const start = fi.startCharIdx ?? -1;
      const end = fi.endCharIdx ?? -1;
      if (!fi.inField || fi.fieldType !== 'clickhere' || start < 0 || end < 0) return false;
      if (pos.charOffset !== end) return false;
      this.fieldStartExitKey = null;
      this.fieldEndExitKey = this.fieldBoundaryKey(pos, fi.fieldId, end);
      this.fieldMarker.hide();
      this.wasm.clearActiveField();
      this.eventBus.emit('field-info-changed', null);
      this.eventBus.emit('document-changed');
      this.updateCaret(true);
      requestAnimationFrame(() => this.updateCaret(true));
      return true;
    } catch {
      return false;
    }
  }

  isAtExitedFieldStart(pos: DocumentPosition, fi?: { fieldId?: number; startCharIdx?: number }): boolean {
    const start = fi?.startCharIdx ?? pos.charOffset;
    return this.fieldStartExitKey === this.fieldBoundaryKey(pos, fi?.fieldId, start);
  }

  private isExitedFieldStartPosition(pos: DocumentPosition): boolean {
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      return fi.inField
        && fi.fieldType === 'clickhere'
        && this.isAtExitedFieldStart(pos, fi);
    } catch {
      return false;
    }
  }

  isAtExitedFieldEnd(pos: DocumentPosition, fi?: { fieldId?: number; endCharIdx?: number }): boolean {
    const end = fi?.endCharIdx ?? pos.charOffset;
    return this.fieldEndExitKey === this.fieldBoundaryKey(pos, fi?.fieldId, end);
  }

  /** 빈 누름틀 안내문 클릭 후 첫 입력 위치를 실제 field start로 정규화한다. */
  prepareClickHereInputPosition(): DocumentPosition {
    const pos = this.cursor.getPosition();
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      const start = fi.startCharIdx ?? -1;
      if (!fi.inField || fi.fieldType !== 'clickhere' || !fi.isGuide || start < 0) {
        return pos;
      }
      // [hwpx-cowork] 2026-12-15 경계 밖 캐럿(빈 누름틀 시작 앞·끝 뒤 — 같은 글자 자리)은 누름틀 안으로 옮기지 않는다. 조판 부호 보기에서
      // [누름틀 끝] 오른쪽을 눌러 친 글이 캐럿(끝 뒤)과 달리 누름틀 안(안내문 자리)에 들어갔다 — 누를 때는 끝 밖으로 잡히는데 글을 칠 때
      // 여기서 누름틀을 다시 활성으로 만들었다(한/글 2022: 끝 뒤에 친 글은 [누름틀 끝] 뒤). 보기를 켰으면 틈 자리가 안·밖을 정한다
      // (부분 호스트 — 이 셋이 없는 시험 대역 — 에서는 예전처럼 정규화한다)
      this.syncFieldExitFromCodeGap?.(pos, fi);
      if (this.isAtExitedFieldStart?.(pos, fi) || this.isAtExitedFieldEnd?.(pos, fi)) {
        this.wasm.clearActiveField?.();
        return pos;
      }

      const normalized = { ...pos, charOffset: start };
      this.fieldStartExitKey = null;
      this.fieldEndExitKey = null;
      this.cursor.clearSelection();
      if (pos.charOffset !== start) {
        this.cursor.moveTo(normalized);
      }
      this.wasm.setActiveField(normalized);
      return normalized;
    } catch {
      return pos;
    }
  }

  /** 마우스로 누름틀 위치를 직접 클릭하면 키보드 경계 이탈 상태를 해제한다. */
  prepareClickHerePointerEntry(pageX?: number): void {
    const pos = this.cursor.getPosition();
    // [hwpx-cowork] 2026-12-15 조판 부호 보기: 누른 자리의 틈 자리(안내문을 누르면 엔진이 누름틀 안 틈 자리를 싣는다)가 안·밖을 정한다
    if (this.codesViewOn()) {
      try {
        const fi = this.wasm.getFieldInfoAt(pos);
        if (fi.inField && this.syncFieldExitFromCodeGap(pos, fi)) {
          // [hwpx-cowork] 2026-12-15 활성 누름틀도 틈 자리대로 — 빈 누름틀 [끝] 뒤(그 오른쪽 글 '다' 앞)를 누르면 엔진 적중·캐럿 사각형은 틈 끝인데,
          // 누르기 전에 활성이 된 누름틀이 남아 캐럿이 누름틀 안에 그려지고 친 글도 안에 들어갔다(엔진은 틈을 모르는 넣기를 활성 빈 누름틀 안에 둔다)
          const side = this.codesViewFieldSide(pos, fi);
          if (side === 'inside') {
            if (this.wasm.setActiveField(pos)) this.eventBus.emit('document-changed');
          } else {
            this.wasm.clearActiveField();
            this.eventBus.emit('field-info-changed', null);
          }
        } else if (!fi.inField) { this.fieldStartExitKey = null; this.fieldEndExitKey = null; }
      } catch { /* 일반 클릭 처리 */ }
      return;
    }
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      const guidePos = this.findEmptyClickHereGuideHitPosition(pos);
      if (guidePos) {
        this.fieldStartExitKey = null;
        this.fieldEndExitKey = null;
        this.cursor.moveTo(guidePos);
        const fieldChanged = this.wasm.setActiveField(guidePos);
        if (fieldChanged) this.eventBus.emit('document-changed');
        return;
      }

      if (!fi.inField || fi.fieldType !== 'clickhere') {
        return;
      }

      // [hwpx-cowork] 2026-12-15 빈 누름틀(시작 = 끝 글자 자리)은 틈 자리가 안·밖을 정한다 — 누름틀 [끝] 뒤를 눌러도
      // 아래 길이 누름틀을 활성으로 만들어 친 글이 누름틀 안에 들어갔다(조판 부호 보기 끔, 한/글 실측 p11 k4 = 누름틀 뒤)
      if (fi.startCharIdx !== undefined && fi.startCharIdx === fi.endCharIdx) {
        const side = this.clickHereGapSide(pos, fi);
        if (side === 'start' || side === 'end') {
          this.fieldStartExitKey = side === 'start' ? this.fieldBoundaryKey(pos, fi.fieldId, fi.startCharIdx) : null;
          this.fieldEndExitKey = side === 'end' ? this.fieldBoundaryKey(pos, fi.fieldId, fi.endCharIdx ?? fi.startCharIdx) : null;
          this.wasm.clearActiveField();
          this.eventBus.emit('field-info-changed', null);
          return;
        }
      }

      if (typeof pageX === 'number' && this.prepareClickHerePointerBoundaryExit(pos, fi, pageX)) {
        return;
      }

      this.fieldStartExitKey = null;
      this.fieldEndExitKey = null;

      if (!fi.isGuide || fi.startCharIdx === undefined) return;

      const normalized = { ...pos, charOffset: fi.startCharIdx };
      if (pos.charOffset !== fi.startCharIdx) {
        this.cursor.moveTo(normalized);
      }
      const fieldChanged = this.wasm.setActiveField(normalized);
      if (fieldChanged) this.eventBus.emit('document-changed');
    } catch {
      // 클릭 hit-test 직후 필드 조회 실패는 일반 클릭 처리로 흘려보낸다.
    }
  }

  private prepareClickHerePointerBoundaryExit(pos: DocumentPosition, fi: any, pageX: number): boolean {
    const start = fi.startCharIdx ?? -1;
    const end = fi.endCharIdx ?? -1;
    if (start < 0 || end < 0 || start === end) return false;

    const rects = this.getClickHereBoundaryRects(pos, start, end);
    if (!rects) return false;

    const tolerance = 1;
    if (pos.charOffset <= start && pageX < rects.startRect.x - tolerance) {
      this.fieldEndExitKey = null;
      this.fieldStartExitKey = this.fieldBoundaryKey(pos, fi.fieldId, start);
      this.fieldMarker.hide();
      this.wasm.clearActiveField();
      this.eventBus.emit('field-info-changed', null);
      return true;
    }

    if (pos.charOffset >= end && pageX > rects.endRect.x + tolerance) {
      this.fieldStartExitKey = null;
      this.fieldEndExitKey = this.fieldBoundaryKey(pos, fi.fieldId, end);
      this.fieldMarker.hide();
      this.wasm.clearActiveField();
      this.eventBus.emit('field-info-changed', null);
      return true;
    }

    return false;
  }

  private findEmptyClickHereGuideHitPosition(pos: DocumentPosition): DocumentPosition | null {
    try {
      const fields = this.wasm.getFieldList()
        .filter((field: any) =>
          field.fieldType === 'clickhere'
          && typeof field.startCharIdx === 'number'
          && field.startCharIdx === field.endCharIdx)
        .map((field: any) => {
          const fieldPos = this.formFieldPosition(field);
          if (!fieldPos || !this.isSameTextContainer(pos, fieldPos)) return null;
          const guideLen = Array.from(field.guide ?? '').length;
          if (guideLen <= 0) return null;
          const start = field.startCharIdx;
          const guideEnd = start + guideLen;
          // [hwpx-cowork] 2026-12-15 안내문은 논리 글자가 아니다 — 엔진은 안내문을 누르면 누름틀 자리(start)의 안쪽 틈을 싣는다.
          // 예전 셈(start..start+안내문 글자 수)은 누름틀 뒤 글자('가나[누름틀]다라' 의 '다'·'라' 뒤 — 줄 끝 누르기 포함)까지
          // 안내문으로 보아 캐럿을 누름틀 안으로 옮겼고, 친 글이 누름틀에 들어갔다(조판 부호 보기 끔). 틈 정보가 없는 엔진만 예전 셈
          let gapInfo: unknown = null;
          try { const t = codeControlTarget(pos); gapInfo = t ? this.wasm.getCodeGap?.(t, pos.charOffset) ?? null : null; } catch { gapInfo = null; }
          if (gapInfo) return pos.charOffset === start && this.clickHereGapSide(pos, field) === 'inside' ? fieldPos : null;
          if (pos.charOffset < start || pos.charOffset > guideEnd) return null;
          return fieldPos;
        })
        .filter((fieldPos: DocumentPosition | null): fieldPos is DocumentPosition => fieldPos !== null)
        .sort((a: DocumentPosition, b: DocumentPosition) => b.charOffset - a.charOffset);
      return fields[0] ?? null;
    } catch {
      return null;
    }
  }

  /** 현재 위치가 빈 누름틀 안내문 영역인지 확인한다. */
  isClickHereGuidePosition(pos: DocumentPosition): boolean {
    try {
      const fi = this.wasm.getFieldInfoAt(pos);
      return fi.inField && fi.fieldType === 'clickhere' && fi.isGuide === true;
    } catch {
      return false;
    }
  }

  /** 빈 누름틀 첫 입력 직후 안내문/마커 캐시를 새 field value 기준으로 다시 잡는다. */
  refreshClickHereAfterFirstInput(): void {
    this.lastCellKey = null;
    this.fieldStartExitKey = null;
    this.fieldEndExitKey = null;
    this.fieldMarker.hide();
    this.wasm.clearActiveField();
    this.eventBus.emit('document-changed');
    requestAnimationFrame(() => {
      this.updateCaret();
      this.eventBus.emit('document-changed');
    });
  }

  /**
   * [hwpx-cowork] 2026-12-15 조판 부호 보기에서는 누름틀 안·밖을 캐럿의 조판 부호 틈 자리(`codeGap`)가 정한다 — [누름틀 시작] 앞이면
   * 시작 밖, [누름틀 끝] 뒤면 끝 밖, 그 사이면 안. 보기를 켜면 두 표지가 제자리에 그려지고 캐럿은 그 앞뒤에 따로 서므로
   * (`cursor.ts stepCodeGap`), 같은 글자 자리를 '빠져나온 상태'로 가르던 예전 길(키보드 경계 이탈·포인터 경계)을 쓰지 않는다.
   * 예전 길을 함께 쓰면 캐럿은 [누름틀 끝] 뒤에 그려지는데 누름틀이 활성이 되어 친 글이 누름틀 안(안내문 자리)에 들어갔다.
   * 보기를 끄면 null(예전 길).
   */
  private codesViewFieldSide(pos: DocumentPosition, fi: { fieldType?: string }): 'start' | 'end' | 'inside' | null {
    // [hwpx-cowork] 2026-12-15 보기를 꺼도 화살표로 온 틈 자리면 틈이 정한다 — 끈 보기에서 빈 누름틀 자리에 화살표 멈춤이 하나 더 있었다
    // (틈 걸음 셋 + 예전 '끝 밖' 걸음 하나 = 넷, 한/글은 셋: codes_hangul_all p11 끔)
    if (!this.codesViewOn() && !this.cursor.codeGapFromKeys()) return null;
    return this.clickHereGapSide(pos, fi);
  }

  /** [hwpx-cowork] 2026-12-15 화살표의 누름틀 경계 이탈 길(같은 글자 자리 안·밖 가르기)을 쓰지 않고 틈 걸음에 맡길지 — 보기 켬, 또는 그 자리 틈에 누름틀 표지 */
  private arrowGapDecidesField(): boolean {
    if (this.codesViewOn()) return true;
    try {
      const pos = this.cursor.getPosition();
      const fi = this.wasm.getFieldInfoAt(pos);
      return !!fi.inField && this.clickHereGapSide(pos, fi) !== null;
    } catch {
      return false;
    }
  }

  /**
   * [hwpx-cowork] 2026-12-15 캐럿 틈 자리로 본 누름틀 안·밖(보기와 무관). 그 글자 자리 틈에 누름틀 시작·끝 표지가 없으면 null.
   * 보기를 꺼도 빈 누름틀 자리에는 캐럿 멈출 자리가 셋이다(한/글 2022 실측 codes_hangul_all p11 끔: 누름틀 앞 pos 2 · 안 10 · 뒤 24).
   */
  private clickHereGapSide(pos: DocumentPosition, fi: { fieldType?: string }): 'start' | 'end' | 'inside' | null {
    try {
      if (fi.fieldType !== 'clickhere') return null;
      const target = codeControlTarget(pos);
      if (!target) return null;
      const info = this.wasm.getCodeGap?.(target, pos.charOffset);
      const codes: Array<{ item?: string; kind?: string }> = info?.codes ?? [];
      const gap = typeof pos.codeGap === 'number' ? Math.min(pos.codeGap, codes.length) : codes.length;
      const begin = codes.findIndex((c) => c.kind === 'clickHere' && c.item === 'control');
      const end = codes.findIndex((c) => c.kind === 'clickHere' && c.item === 'fieldEnd');
      if (begin < 0 && end < 0) return null;
      if (begin >= 0 && gap <= begin) return 'start';
      if (end >= 0 && gap > end) return 'end';
      return 'inside';
    } catch {
      return null;
    }
  }

  /** [hwpx-cowork] 2026-12-15 조판 부호 보기의 누름틀 안·밖(`codesViewFieldSide`)을 경계 이탈 상태에 옮긴다. 보기를 끄면 false(예전 길). */
  private syncFieldExitFromCodeGap(pos: DocumentPosition, fi: { fieldId?: number; fieldType?: string; startCharIdx?: number; endCharIdx?: number }): boolean {
    const side = this.codesViewFieldSide(pos, fi);
    if (side === null) return false;
    this.fieldStartExitKey = side === 'start' ? this.fieldBoundaryKey(pos, fi.fieldId, fi.startCharIdx ?? pos.charOffset) : null;
    this.fieldEndExitKey = side === 'end' ? this.fieldBoundaryKey(pos, fi.fieldId, fi.endCharIdx ?? pos.charOffset) : null;
    return true;
  }

  /** [hwpx-cowork] 2026-12-15 조판 부호 보기 켬 */
  private codesViewOn(): boolean {
    try { return !!this.wasm.getShowControlCodes?.(); } catch { return false; }
  }

  private fieldBoundaryKey(pos: DocumentPosition, fieldId: number | undefined, charOffset: number): string {
    const path = JSON.stringify(pos.cellPath ?? []);
    return [
      pos.sectionIndex,
      pos.parentParaIndex ?? -1,
      pos.paragraphIndex,
      pos.controlIndex ?? -1,
      pos.cellIndex ?? -1,
      pos.cellParaIndex ?? -1,
      pos.isTextBox ? 1 : 0,
      path,
      fieldId ?? -1,
      charOffset,
    ].join(':');
  }

  private getClickHereBoundaryRects(pos: DocumentPosition, start: number, end: number): { startRect: CursorRect; endRect: CursorRect } | null {
    try {
      if ((pos.cellPath?.length ?? 0) > 1 && pos.parentParaIndex !== undefined) {
        const pathJson = JSON.stringify(pos.cellPath);
        return {
          startRect: this.wasm.getCursorRectByPath(
            pos.sectionIndex, pos.parentParaIndex, pathJson, start,
          ),
          endRect: this.wasm.getCursorRectByPath(
            pos.sectionIndex, pos.parentParaIndex, pathJson, end,
          ),
        };
      }

      if (pos.parentParaIndex !== undefined) {
        return {
          startRect: this.wasm.getCursorRectInCell(
            pos.sectionIndex, pos.parentParaIndex, pos.controlIndex!,
            pos.cellIndex!, pos.cellParaIndex!, start,
          ),
          endRect: this.wasm.getCursorRectInCell(
            pos.sectionIndex, pos.parentParaIndex, pos.controlIndex!,
            pos.cellIndex!, pos.cellParaIndex!, end,
          ),
        };
      }

      return {
        startRect: this.wasm.getCursorRect(pos.sectionIndex, pos.paragraphIndex, start),
        endRect: this.wasm.getCursorRect(pos.sectionIndex, pos.paragraphIndex, end),
      };
    } catch {
      return null;
    }
  }

  /** 커서 위치의 필드 상태에 따라 낫표 마커를 표시/숨김한다 */
  private updateFieldMarkers(): void {
    const wasVisible = this.fieldMarker.isVisible;
    if (this.cursor.hasSelection()) {
      if (wasVisible) this.fieldMarker.hide();
      this.wasm.clearActiveField();
      this.eventBus.emit('field-info-changed', null);
      return;
    }
    try {
      const pos = this.cursor.getPosition();
      const fi = this.wasm.getFieldInfoAt(pos);
      if (fi.inField && fi.startCharIdx !== undefined && fi.endCharIdx !== undefined) {
        const codesView = this.syncFieldExitFromCodeGap(pos, fi);
        if (this.isAtExitedFieldStart(pos, fi) || this.isAtExitedFieldEnd(pos, fi)) {
          if (wasVisible) this.fieldMarker.hide();
          this.wasm.clearActiveField();
          this.eventBus.emit('field-info-changed', null);
          return;
        }
        if (!codesView) {
          this.fieldStartExitKey = null;
          this.fieldEndExitKey = null;
        }
        // 활성 필드 설정 → 안내문 숨김 + 페이지 캐시 무효화
        const fieldChanged = this.wasm.setActiveField(pos);
        const zoom = this.viewportManager.getZoom();
        const rects = this.getClickHereBoundaryRects(pos, fi.startCharIdx, fi.endCharIdx);
        if (!rects) return;
        const { startRect, endRect } = rects;
        this.fieldMarker.show(startRect, endRect, zoom);
        // 필드 진입 또는 다른 필드로 전환 시 재렌더링 (안내문 표시/숨김 반영)
        if (!wasVisible || fieldChanged) {
          this.eventBus.emit('document-changed');
          // 재렌더링 후 캐럿 위치 재계산 (가이드 텍스트 제거로 좌표 변경됨)
          this.cursor.updateRect();
          this.updateCaret();
        }
        // 상태 표시줄에 필드 정보 표시
        this.eventBus.emit('field-info-changed', {
          fieldId: fi.fieldId, fieldType: fi.fieldType, guideName: fi.guideName,
        });
        return;
      }
    } catch (err) { console.warn('[updateFieldMarkers] 필드 마커 갱신 실패:', err); }
    // 필드 밖이면 마커 숨김 + 활성 필드 해제
    this.fieldStartExitKey = null;
    this.fieldEndExitKey = null;
    if (wasVisible) {
      this.fieldMarker.hide();
      this.wasm.clearActiveField();
      this.eventBus.emit('document-changed');
      this.eventBus.emit('field-info-changed', null);
    }
  }

  /** 커서가 누름틀 필드 내부인가? */
  isInField(): boolean {
    try {
      const fi = this.wasm.getFieldInfoAt(this.cursor.getPosition());
      return fi.inField;
    } catch { return false; }
  }

  /** 현재 커서 위치의 필드 정보를 반환한다. */
  getFieldInfo(): { fieldId: number; fieldType: string; guideName: string } | null {
    try {
      const fi = this.wasm.getFieldInfoAt(this.cursor.getPosition());
      if (fi.inField && fi.fieldId !== undefined) {
        return { fieldId: fi.fieldId, fieldType: fi.fieldType ?? '', guideName: fi.guideName ?? '' };
      }
    } catch { /* 무시 */ }
    return null;
  }

  /** 커서가 표 셀 내부인가? */
  isInTable(): boolean { return this.cursor.isInCell(); }

  /** 셀 선택 모드인가? */
  isInCellSelectionMode(): boolean { return this.cursor.isInCellSelectionMode(); }

  /** 여러 셀이 선택된 상태인가? */
  hasMultiCellSelection(): boolean {
    const range = this.cursor.getSelectedCellRange();
    return Boolean(range && (range.startRow !== range.endRow || range.startCol !== range.endCol));
  }

  /** 표 객체 선택 모드인가? */
  isInTableObjectSelection(): boolean { return this.cursor.isInTableObjectSelection(); }

  /** 선택된 표의 참조 정보 반환 */
  getSelectedTableRef() { return this.cursor.getSelectedTableRef(); }

  /** 표 객체 선택 해제 + 재렌더링 */
  exitTableObjectSelection(): void {
    this.cursor.exitTableObjectSelection();
    this.afterEdit();
  }

  /** 셀 선택 범위 반환 (셀 선택 모드가 아니면 null) */
  getSelectedCellRange() { return this.cursor.getSelectedCellRange(); }

  /** 셀 선택 중인 표의 컨텍스트 반환 */
  getCellTableContext() { return this.cursor.getCellTableContext(); }

  /** 제외 셀이 있는 비직사각형 셀 선택인가? */
  hasExcludedCellSelection(): boolean { return this.cursor.getExcludedCells().size > 0; }

  /** 셀 선택 모드 종료 */
  exitCellSelectionMode(): void {
    this.cursor.exitCellSelectionMode();
    this.cellSelectionRenderer?.clear();
    this.updateCaret();
  }

  /** Undo 가능한가? */
  canUndo(): boolean { return this.history.canUndo(); }

  /** Redo 가능한가? */
  canRedo(): boolean { return this.history.canRedo(); }

  /** Undo 실행 (커맨드 시스템용) */
  performUndo(): void { this.handleUndo(); }

  /** Redo 실행 (커맨드 시스템용) */
  performRedo(): void { this.handleRedo(); }

  /**
   * [hwpx-cowork] 2026-12-03 방금 한 편집(되돌리기 맨 위가 `type`)을 없었던 일로 — 되돌린 뒤 다시 실행 기록도 버린다.
   * 입력 > 수식처럼 '넣고 나서 편집 창'인 명령이 창 취소 때 넣은 개체를 거두는 데 쓴다(한/글: 취소하면 넣지 않음).
   * 맨 위가 그 편집이 아니면(창이 떠 있는 동안 다른 편집이 기록됨) 아무것도 하지 않고 false.
   */
  cancelLastEdit(type: string): boolean {
    if (this.history.peekUndoTop()?.type !== type) return false;
    this.handleUndo();
    this.history.discardRedoTop(this.wasm);
    return true;
  }

  /** 복사 (커맨드 시스템용 — 컨텍스트 메뉴/도구 상자에서 호출) */
  performCopy(): void {
    if (this.cursor.isInPictureObjectSelection() || this.cursor.isInTableObjectSelection()) {
      void this.copySelectedObject().catch((err) => {
        console.warn('[InputHandler] 개체 복사 실패:', err);
      });
      return;
    }
    // 텍스트 선택 → textarea 포커스 후 execCommand
    this.focusTextarea();
    document.execCommand('copy');
  }

  private async copySelectedObject(isCurrent: () => boolean = () => true, includeMultiple = true): Promise<boolean> {
    // 개체 선택 모드 → 직접 클립보드 기록 (textarea 포커스 불필요)
    if (this.cursor.isInPictureObjectSelection()) {
      const ref = this.cursor.getSelectedPictureRef();
      if (ref) {
        try {
          if (includeMultiple && this.cursor.getSelectedPictureRefs().length > 1) {
            const { text, html } = _keyboard.copyMultipleObjects.call(this);
            if (!isCurrent()) return false;
            await _keyboard.writeTextHtmlToClipboard(text, html);
            return isCurrent();
          }
          const cellPathJson = _keyboard.pictureCellPathJson(ref);
          const result = this.wasm.copyControl(ref.sec, ref.ppi, ref.ci, cellPathJson);
          if (JSON.parse(result).ok !== true) return false;
          const text = this.wasm.getClipboardText() || '[그림]';
          let html = '';
          try { html = this.wasm.exportControlHtml(ref.sec, ref.ppi, ref.ci, cellPathJson) || ''; } catch { /* 무시 */ }
          const markedHtml = _keyboard.prepareRhwpInternalClipboardHtml(this, html, text);
          if (!isCurrent()) return false;
          if (ref.type === 'image') {
            await _keyboard.writeImageToClipboard(this.wasm, ref.sec, ref.ppi, ref.ci, text, markedHtml, cellPathJson, isCurrent)
              .catch(() => { if (isCurrent()) return navigator.clipboard.writeText(text); });
          } else {
            await _keyboard.writeTextHtmlToClipboard(text, markedHtml)
              .catch(() => { if (isCurrent()) return navigator.clipboard.writeText(text); });
          }
          return isCurrent();
        } catch (err) {
          console.warn('[InputHandler] 개체 복사 실패:', err);
        }
      }
      return false;
    }
    if (this.cursor.isInTableObjectSelection()) {
      const ref = this.cursor.getSelectedTableRef();
      if (ref) {
        try {
          const target = tableObjectClipboardTarget(ref);
          const result = this.wasm.copyControl(
            ref.sec, ref.ppi, target.controlIndex, target.ownerCellPathJson,
          );
          if (JSON.parse(result).ok !== true) return false;
          const text = this.wasm.getClipboardText() || '[표]';
          let html = '';
          try {
            html = this.wasm.exportControlHtml(
              ref.sec, ref.ppi, target.controlIndex, target.ownerCellPathJson,
            ) || '';
          } catch { /* 무시 */ }
          const markedHtml = _keyboard.prepareRhwpInternalClipboardHtml(this, html, text);
          if (!isCurrent()) return false;
          await _keyboard.writeTextHtmlToClipboard(text, markedHtml)
            .catch(() => { if (isCurrent()) return navigator.clipboard.writeText(text); });
          return isCurrent();
        } catch (err) {
          console.warn('[InputHandler] 표 복사 실패:', err);
        }
      }
      return false;
    }
    return false;
  }

  /** 붙이기 (커맨드 시스템용 — 컨텍스트 메뉴/도구 상자에서 호출) */
  performPaste(): boolean {
    if (this.editMode === 'form') return false;
    this.focusTextarea();
    if (document.execCommand('paste')) return true;
    if (!navigator.clipboard?.read) return false;
    // [hwpx-cowork] Browsers usually reject execCommand('paste'). Menu paste
    // can use the Clipboard API and run the same handler as Ctrl+V.
    const guard = _keyboard.guardPasteTarget.call(this);
    void (async () => {
      try {
        const data = new DataTransfer();
        for (const item of await navigator.clipboard.read()) {
          for (const type of item.types) {
            if (type === 'text/plain' || type === 'text/html' || type === 'text/rtf') {
              data.setData(type, await (await item.getType(type)).text());
            } else if (type.startsWith('image/')) {
              data.items.add(new File([await item.getType(type)], 'clipboard-image', { type }));
            }
          }
        }
        if (!guard.current()) return;
        this.onPaste(new ClipboardEvent('paste', { clipboardData: data, cancelable: true }));
      } catch {
        showToast({ message: '클립보드를 읽을 수 없습니다. Ctrl+V로 붙여넣어 주세요.', durationMs: 4000 });
      } finally {
        guard.stop();
      }
    })();
    return true;
  }

  /** 잘라내기 (커맨드 시스템용 — 컨텍스트 메뉴/도구 상자에서 호출) */
  performCut(): void {
    if (this.editMode === 'form') return;
    if (this.cursor.isInPictureObjectSelection() || this.cursor.isInTableObjectSelection()) {
      void this.cutSelectedObject().catch((err) => {
        console.warn('[InputHandler] 개체 잘라내기 실패:', err);
      });
      return;
    }
    // 텍스트 선택 → textarea 포커스 후 execCommand
    this.focusTextarea();
    document.execCommand('cut');
  }

  private async cutSelectedObject(): Promise<void> {
    if (!this.active || this.editMode === 'form' || this.isComposing || this.cancelPendingObjectCut) return;
    const picture = this.cursor.isInPictureObjectSelection() ? this.cursor.getSelectedPictureRef() : null;
    const table = !picture && this.cursor.isInTableObjectSelection() ? this.cursor.getSelectedTableRef() : null;
    const ref = picture ?? table;
    if (!ref) return;
    // 중첩 표 잘라내기는 지원하지 않는다. keydown 경로도 같은 선택 상태를 유지한다.
    if (table?.cellPath && table.cellPath.length > 1) return;
    const handle = this.wasm.borrowDocumentHandle();
    if (!handle) return;
    const generation = this.wasm.documentGeneration;
    const undoTop = this.history.peekUndoTop();
    const section = ref.sec;
    const paragraph = ref.ppi;
    const type = picture?.type;
    const target = picture
      ? { controlIndex: picture.ci, ownerCellPathJson: _keyboard.pictureCellPathJson(picture) }
      : tableObjectClipboardTarget(table!);
    // 복사를 기다리는 동안 편집된 개체를 오래된 클립보드로 지우지 않는다.
    let invalidated = false;
    const stopMutation = this.eventBus.on('document-mutated', () => { invalidated = true; });
    const stopChange = this.eventBus.on('document-changed', () => { invalidated = true; });
    const cancel = () => {
      invalidated = true;
      stopMutation();
      stopChange();
    };
    this.cancelPendingObjectCut = cancel;
    const isCurrent = () => {
      if (invalidated || this.cancelPendingObjectCut !== cancel
        || !this.active || this.isFormMode() || this.isComposing
        || this.wasm.documentGeneration !== generation || this.wasm.borrowDocumentHandle() !== handle
        || this.history.peekUndoTop() !== undoTop) return false;
      if (picture
        ? !this.cursor.isInPictureObjectSelection() || this.cursor.getSelectedPictureRef() !== picture
        : !this.cursor.isInTableObjectSelection() || this.cursor.getSelectedTableRef() !== table) return false;
      const currentTarget = picture
        ? { controlIndex: picture.ci, ownerCellPathJson: _keyboard.pictureCellPathJson(picture) }
        : tableObjectClipboardTarget(table!);
      return ref.sec === section && ref.ppi === paragraph && picture?.type === type
        && currentTarget.controlIndex === target.controlIndex
        && currentTarget.ownerCellPathJson === target.ownerCellPathJson;
    };
    try {
      if (!await this.copySelectedObject(isCurrent, false) || !isCurrent()) return;
      if (picture) {
        this.cursor.moveOutOfSelectedPicture();
        this.pictureObjectRenderer?.clear();
        this.executeOperation({ kind: 'snapshot', operationType: 'cutObject', operation: () => {
          this.deleteObjectControl(picture);
          return this.cursor.getPosition();
        }});
        this.eventBus.emit('picture-object-selection-changed', false);
      } else {
        this.cursor.moveOutOfSelectedTable();
        this.executeOperation({ kind: 'snapshot', operationType: 'cutTable', operation: (wasm: WasmBridge) => {
          wasm.deleteTableControl(ref.sec, ref.ppi, ref.ci);
          return this.cursor.getPosition();
        }});
        this.eventBus.emit('table-object-selection-changed', false);
      }
    } finally {
      cancel();
      if (this.cancelPendingObjectCut === cancel) this.cancelPendingObjectCut = null;
    }
  }

  /** 선택 영역 삭제 (커맨드 시스템용 — 편집 > 지우기) */
  performDelete(): void {
    if (this.editMode === 'form') return;
    if (this.cursor.isInPictureObjectSelection()) {
      // [hwpx-cowork] 2026-12-30 고른 개체를 모두 지운다(되돌리기 한 번). 앞의 것을 지우면 뒤 개체 번호가 밀리므로 뒤에서부터.
      const refs = refsFromLast(this.cursor.getSelectedPictureRefs());
      if (refs.length) {
        this.cursor.moveOutOfSelectedPicture();
        this.pictureObjectRenderer?.clear();
        this.eventBus.emit('picture-object-selection-changed', false);
        this.executeOperation({ kind: 'snapshot', operationType: 'deleteObject', operation: () => {
          for (const ref of refs) this.deleteObjectControl(ref);
          return this.cursor.getPosition();
        }});
      }
      return;
    }
    if (this.cursor.isInTableObjectSelection()) {
      const ref = this.cursor.getSelectedTableRef();
      if (!ref) return;
      if (ref.cellPath && ref.cellPath.length > 1) {
        this.cursor.moveOutOfSelectedTable();
        this.eventBus.emit('table-object-selection-changed', false);
        this.updateCaret();
        return;
      }
      this.cursor.moveOutOfSelectedTable();
      this.eventBus.emit('table-object-selection-changed', false);
      this.executeOperation({ kind: 'snapshot', operationType: 'deleteTable', operation: (wasm: WasmBridge) => {
        wasm.deleteTableControl(ref.sec, ref.ppi, ref.ci);
        return this.cursor.getPosition();
      }});
      return;
    }
    if (this.cursor.isInCellSelectionMode()) {
      void this.deleteSelectedCellBlock().catch((err) => {
        console.warn('[InputHandler] 셀 블록 지우기 실패:', err);
      });
      return;
    }
    if (this.cursor.hasSelection()) {
      this.deleteSelection();
    }
  }

  /** Delete selected cells, asking before structurally removing complete rows or columns. */
  private async deleteSelectedCellBlock(): Promise<void> {
    if (this.cursor.isProtectedCellSelectionMode()) return;
    const ctx = this.cursor.getCellTableContext();
    const range = this.cursor.getSelectedCellRange();
    if (!ctx || !range) return;

    const clearContents = () => {
      this.clearSelectedCellBlock();
      this.updateCellSelection();
    };

    const nested = (ctx.cellPath?.length ?? 0) > 1;
    let structural: 'table' | 'rows' | 'cols' | null = null;
    if (!nested && this.cursor.getExcludedCells().size === 0) {
      const dims = this.wasm.getTableDimensions(ctx.sec, ctx.ppi, ctx.ci);
      const fullRows = range.startCol === 0 && range.endCol === dims.colCount - 1;
      const fullCols = range.startRow === 0 && range.endRow === dims.rowCount - 1;
      if (fullRows || fullCols) {
        const bboxes = this.wasm.getTableCellBboxes(ctx.sec, ctx.ppi, ctx.ci);
        const straddles = bboxes.some((b) => {
          if (fullRows) {
            const inside = b.row >= range.startRow && b.row + b.rowSpan - 1 <= range.endRow;
            const touches = b.row <= range.endRow && b.row + b.rowSpan - 1 >= range.startRow;
            return touches && !inside;
          }
          const inside = b.col >= range.startCol && b.col + b.colSpan - 1 <= range.endCol;
          const touches = b.col <= range.endCol && b.col + b.colSpan - 1 >= range.startCol;
          return touches && !inside;
        });
        if (!straddles) structural = fullRows && fullCols ? 'table' : fullRows ? 'rows' : 'cols';
      }
    }

    if (!structural) {
      clearContents();
      return;
    }

    const answer = await askCellBlockDelete();
    this.focusTextarea();
    if (answer === 'cancel') return;
    if (answer === 'keep') {
      clearContents();
      return;
    }

    const selection = this.cursor.captureCellSelection();
    const pos = this.cursor.getPosition();
    const bodyPos: DocumentPosition = { sectionIndex: ctx.sec, paragraphIndex: ctx.ppi, charOffset: 0 };
    this.executeOperation({
      kind: 'snapshot',
      operationType: 'deleteCellBlock',
      operation: (wasm: WasmBridge) => {
        if (structural === 'table') {
          wasm.deleteTableControl(ctx.sec, ctx.ppi, ctx.ci);
          return bodyPos;
        }
        let result: { ok: boolean; rowCount: number; colCount: number } | null = null;
        if (structural === 'rows') {
          for (let r = range.endRow; r >= range.startRow; r -= 1) {
            result = wasm.deleteTableRow(ctx.sec, ctx.ppi, ctx.ci, r);
            if (!result?.ok) throw new Error('셀 블록 행 삭제 실패');
          }
        } else {
          for (let c = range.endCol; c >= range.startCol; c -= 1) {
            result = wasm.deleteTableColumn(ctx.sec, ctx.ppi, ctx.ci, c);
            if (!result?.ok) throw new Error('셀 블록 열 삭제 실패');
          }
        }
        const corrected = result && clampedCellAfterDelete(
          wasm, ctx.sec, ctx.ppi, ctx.ci,
          range.startRow, range.startCol, result.rowCount, result.colCount,
          pos.cellPath,
        );
        if (!corrected) return bodyPos;
        return { ...pos, charOffset: 0, ...corrected };
      },
      selectionBefore: selection ? { mode: 'cellBlock', state: selection } : null,
    });
    this.cursor.exitCellSelectionMode();
    this.cellSelectionRenderer?.clear();
    this.updateCaret();
  }

  /** 전체 선택 (커맨드 시스템용) */
  performSelectAll(): void { this.handleSelectAll(); }

  /** 모양 복사/붙여넣기 (커맨드 시스템용) */
  performFormatCopy(): void {
    if (!this.isFormMode() && readFormatBrush() &&
        (this.cursor.hasSelection() || this.cursor.isInCellSelectionMode())) {
      this.applyCopiedFormatToCurrentTarget();
      return;
    }
    this.copyFormatAtCursor();
  }

  /** 모양 붙여넣기만 수행한다 (커맨드 시스템용) */
  performFormatPaste(): void {
    this.applyCopiedFormatToCurrentTarget();
  }

  private applyCopiedFormatToCurrentTarget(): boolean {
    const brush = readFormatBrush();
    if (!brush || this.isFormMode()) return false;
    const targets = this.formatBrushTargets();
    if (!targets.length) return false;
    try {
      const bytes = formatBrushBytes(brush);
      const caret = this.cursor.getPosition();
      this.executeOperation({ kind: 'snapshot', operationType: 'formatBrush', operation: wasm => {
        const result = wasm.applyFormatBrush(JSON.stringify(targets), bytes, brush.mode);
        if (!result.ok) throw new Error('모양 적용 실패');
        return caret;
      }});
      this.focusTextarea();
      this.eventBus.emit('command-state-changed');
      return true;
    } catch (error) {
      console.warn('[format-copy] 모양 적용 실패:', error);
      showToast({ message: '복사한 모양을 적용하지 못했습니다. 원본 위치에서 다시 Alt+C로 복사해 주세요.', durationMs: 5000 });
      return false;
    }
  }

  private copyFormatAtCursor(): void {
    const pos = this.cursor.getPosition();
    if (this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) {
      showToast({ message: '본문·표 칸·캡션에서 모양을 복사해 주세요.', durationMs: 4000 });
      return;
    }
    try {
      const path = this.formatBrushPath(pos);
      const para = pos.parentParaIndex ?? pos.paragraphIndex;
      const at = toTextOffset(this.wasm, pos); // [hwpx-cowork] 2026-12-30 붓은 글자 번호를 받는다
      const info = this.wasm.getFormatBrushInfo(pos.sectionIndex, para, JSON.stringify(path), at);
      const preset = this.wasm.exportFormatBrush(pos.sectionIndex, para, JSON.stringify(path), at);
      showFormatCopyDialog(info, readFormatBrush()?.mode ?? 'character', mode => {
        storeFormatBrush(mode, preset, info);
        this.eventBus.emit('command-state-changed');
        showToast({ message: '모양을 복사했습니다. 적용할 부분을 선택하고 Alt+C를 누르세요.', durationMs: 3000 });
      }, () => this.focusTextarea());
    } catch (error) {
      console.warn('[format-copy] 모양 복사 실패:', error);
      showToast({ message: '이 위치의 모양을 복사하지 못했습니다.', durationMs: 4000 });
    }
  }

  private formatBrushPath(pos: DocumentPosition): Array<{ controlIndex: number; cellIndex: number; cellParaIndex: number }> {
    if (pos.cellPath?.length) return pos.cellPath.map(p => ({ ...p }));
    return pos.parentParaIndex === undefined ? [] : [{ controlIndex: pos.controlIndex!, cellIndex: pos.cellIndex!, cellParaIndex: pos.cellParaIndex! }];
  }

  private formatBrushTargets(): Array<{ sec: number; para: number; path: number[][]; start: number; end: number }> {
    const targets: Array<{ sec: number; para: number; path: number[][]; start: number; end: number }> = [];
    const addCell = (sec: number, para: number, path: Array<{ controlIndex: number; cellIndex: number; cellParaIndex: number }>, start = 0, end?: number) => {
      const length = this.wasm.getCellParagraphLengthByPath(sec, para, JSON.stringify(path));
      // [hwpx-cowork] 2026-12-30 붓은 글자 번호를 받는다(선택의 끝은 캐럿 자리)
      const at = (offset: number) => toTextOffset(this.wasm, { sectionIndex: sec, paragraphIndex: para, charOffset: offset, parentParaIndex: para, cellPath: path });
      targets.push({ sec, para, path: path.map(p => [p.controlIndex, p.cellIndex, p.cellParaIndex]), start: at(start), end: end === undefined ? length : at(end) });
    };
    const block = this.getSelectedCellBlock();
    if (block) {
      for (const cell of block.cellIndices) {
        const head = block.cellPath ? withCellPathTarget(block.cellPath, cell, 0)
          : [{ controlIndex: block.ci, cellIndex: cell, cellParaIndex: 0 }];
        const count = this.wasm.getCellParagraphCountByPath(block.sec, block.ppi, JSON.stringify(head));
        for (let cp = 0; cp < count; cp++) addCell(block.sec, block.ppi, withCellPathTarget(head, cell, cp));
      }
      return targets;
    }
    if (!this.cursor.hasSelection() || this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) return [];
    const range = this.cursor.getSelectionOrdered();
    if (!range) return [];
    const { start, end } = range;
    const from = this.formatBrushPath(start), to = this.formatBrushPath(end);
    if (from.length || to.length) {
      if (!isSameSelectionCellContainer(start, end)) return [];
      const first = from[from.length - 1].cellParaIndex, last = to[to.length - 1].cellParaIndex;
      for (let cp = first; cp <= last; cp++) {
        if (cp === last && cp > first && end.charOffset === 0) break;
        addCell(start.sectionIndex, start.parentParaIndex!, withCellPathTarget(from, from[from.length - 1].cellIndex, cp), cp === first ? start.charOffset : 0, cp === last ? end.charOffset : undefined);
      }
    } else {
      for (let sec = start.sectionIndex; sec <= end.sectionIndex; sec++) {
        const first = sec === start.sectionIndex ? start.paragraphIndex : 0;
        const last = sec === end.sectionIndex ? end.paragraphIndex : this.wasm.getParagraphCount(sec) - 1;
        for (let para = first; para <= last; para++) {
          if (sec === end.sectionIndex && para === last && end.charOffset === 0 && (sec !== start.sectionIndex || para !== start.paragraphIndex)) break;
          targets.push({ sec, para, path: [], start: sec === start.sectionIndex && para === first ? toTextOffset(this.wasm, start) : 0,
            end: sec === end.sectionIndex && para === last ? toTextOffset(this.wasm, end) : this.wasm.getParagraphLength(sec, para) });
        }
      }
    }
    return targets;
  }

  /** 서식 토글 (커맨드 시스템용) */
  toggleFormat(prop: 'bold' | 'italic' | 'underline' | 'strikethrough' | 'emboss' | 'engrave' | 'outline' | 'superscript' | 'subscript'): void {
    this.applyToggleFormat(prop);
  }

  /** 문단 정렬 적용 (커맨드 시스템용) */
  applyParaAlign(align: string): void {
    this.applyParaFormat({ alignment: align });
  }

  /** 줄 간격 적용 (커맨드 시스템용, Percent 타입) */
  setLineSpacing(value: number): void {
    this.applyParaFormat({ lineSpacing: value, lineSpacingType: 'Percent' });
  }

  /**
   * [hwpx-cowork] 2026-12-10 한/글 2022 실측(숨은 한/글 — 셀 블록·글 선택): 글자 크게/작게·장평·자간은
   * 블록 안 글자 모양마다 **그 값에서** 한 단계 움직인다(10→11, 15→16, 20→21pt · 장평 80→81, 100→101).
   * 종전에는 캐럿 자리 값 ± 단계를 모두에 같은 값으로 걸었다. 선택·셀 블록이 있으면 엔진의
   * 단계 키(fontSizeStep·ratioStep·spacingStep)로 보내고, 캐럿만이면 다음 입력 예약(종전 값)이다.
   */
  private hasFormatRange(): boolean {
    if (this.getSelectedCellBlock() || this.getSelectedObjectTextBlocks()) return true;
    if (this.cursor.isInHeaderFooter()) return this.getNonEmptyHeaderFooterSelection() !== null;
    return this.getNonEmptySelection() !== null;
  }

  /** 글꼴 크기 증감 (커맨드 시스템용, delta: HWPUNIT, 1pt=100) */
  adjustFontSize(delta: number): void {
    if (this.hasFormatRange() && this.wasm.supportsFormatSteps?.()) {
      this.applyCharFormat({ fontSizeStep: delta } as unknown as Partial<CharProperties>);
      return;
    }
    // [#4162] 선택이 없어도(캐럿만) applyCharFormat 이 캐럿 대기 서식으로 예약한다.
    const current = this.getCharPropertiesAtCursor();
    const newSize = Math.max(100, (current.fontSize ?? 1000) + delta); // 최소 1pt
    this.applyCharFormat({ fontSize: newSize });
  }

  /** 장평 증감 (커맨드 시스템용, delta: percent point) */
  adjustCharRatio(delta: number): void {
    if (this.hasFormatRange() && this.wasm.supportsFormatSteps?.()) {
      this.applyCharFormat({ ratioStep: Math.round(delta) } as unknown as Partial<CharProperties>);
      return;
    }
    const current = this.getCharPropertiesAtCursor();
    const currentRatio = current.ratios?.[0] ?? 100;
    const nextRatio = Math.max(50, Math.min(200, Math.round(currentRatio + delta)));
    this.applyCharFormat({ ratios: Array(7).fill(nextRatio) });
  }

  /** 자간 증감 (커맨드 시스템용, delta: percent point) */
  adjustCharSpacing(delta: number): void {
    if (this.hasFormatRange() && this.wasm.supportsFormatSteps?.()) {
      this.applyCharFormat({ spacingStep: Math.round(delta) } as unknown as Partial<CharProperties>);
      return;
    }
    const current = this.getCharPropertiesAtCursor();
    const currentSpacing = current.spacings?.[0] ?? 0;
    const nextSpacing = Math.max(-50, Math.min(50, Math.round(currentSpacing + delta)));
    this.applyCharFormat({ spacings: Array(7).fill(nextSpacing) });
  }

  /** 스타일 적용 (커맨드 시스템용) */
  applyStyle(styleId: number): void {
    try {
      // [hwpx-cowork] 한/글 2022 실측: 블록을 잡고 적용하면 처음 누름이어도 블록이 걸친 문단의 직접 서식
      // (문단·글자)을 버리고 스타일로 되돌린다. 캐럿만이면 다른 스타일은 직접 서식을 두고(엔진),
      // 같은 스타일을 거듭 누르면 되돌린다(엔진). 셀 블록(F5·끌기·줄·여러 칸)도 블록이다(2026-12-10 실측).
      // [hwpx-cowork] 2026-12-30 글자 스타일은 고른 글에만 걸고, 고른 글이 없으면 이어서 칠 글에 건다(한/글 2022 실측). 종전에는 문단
      // 스타일처럼 문단 전체의 글자를 바꿨다. 셀 블록·개체로 고른 것은 안 글 전부라 아래 문단 길 그대로다.
      if (this.applyStyleToSelectedObjects(styleId)) return;
      const style = this.wasm.getStyleList().find(item => item.id === styleId);
      if (style?.type === 1 && !this.cursor.isInCellSelectionMode()) {
        if (!this.cursor.isInHeaderFooter() && !this.cursor.isInFootnote()) {
          this.applyCharFormat({ styleCharShapeId: style.charShapeId } as unknown as Partial<CharProperties>);
        }
        return;
      }
      const reset = this.cursor.hasSelection() || this.cursor.isInCellSelectionMode();
      // [hwpx-cowork] 2026-12-22 편집기는 무엇을 고칠지만 넘긴다. 보이는 쪽부터 걸고 나머지를 미루는 일, 바뀐 자리부터
      // 다시 조판하는 일은 엔진이 정한다(`document_core::layout_coordinator`).
      const block = this.getSelectedCellBlock();
      if (block && this.applyCellRangeIfSupported(block, { styleId, styleReset: reset }, 'applyParaFormat')) return;
      const targets = this.getParaFormatTargetsAtCursor();
      if (targets.length === 0) return;
      const cursorBefore = this.cursor.getPosition();
      if (targets.every(target => target.kind === 'body')) {
        const body = targets as Array<{ kind: 'body'; sec: number; para: number }>;
        const first = body[0], last = body[body.length - 1];
        const start: DocumentPosition = { sectionIndex: first.sec, paragraphIndex: first.para, charOffset: 0 };
        const end: DocumentPosition = { sectionIndex: last.sec, paragraphIndex: last.para, charOffset: 0 };
        const focus = () => {
          const size = this.viewportManager?.getViewportSize?.();
          const pages = size && this.virtualScroll?.getVisiblePages?.(
            this.viewportManager.getScrollY(), size.height, this.viewportManager.getScrollX(), size.width,
          );
          return pages?.[0] ?? this.getCursorPageIndex();
        };
        // 명령 종류는 문단 서식(선택·화면 자리를 그대로 두는 길) — 엔진은 styleId 로 스타일 적용을 가른다.
        this.executeOperation({
          kind: 'command',
          command: new BodyRangeFormatCommand('applyParaFormat', start, end, { styleId, styleReset: reset }, focus),
        });
        return;
      }
      // 칸 안 글 일부·중첩 표 칸·글상자: 문단마다 걸고 묶음 끝에 한 번 조판한다.
      this.executeOperation({
        kind: 'snapshot',
        operationType: 'applyStyle',
        operation: (wasm: WasmBridge): DocumentPosition => {
          wasm.runInBatch(() => {
            for (const target of targets) {
              if (target.kind === 'cell') {
                wasm.applyCellStyle(target.sec, target.parentPara, target.controlIdx, target.cellIdx, target.cellParaIdx, styleId, reset);
              } else if (target.kind === 'cellPath') {
                wasm.applyCellStyleByPath(target.sec, target.parentPara, JSON.stringify(target.path), styleId, reset);
              } else {
                wasm.applyStyle(target.sec, target.para, styleId, reset);
              }
            }
          });
          return { ...cursorBefore };
        },
      });
    } catch (err) {
      console.warn('[InputHandler] applyStyle 실패:', err);
    }
  }

  private executeStyleOnTargets(targets: ParaFormatTarget[], styleId: number, reset: boolean): void {
    const cursorBefore = this.cursor.getPosition();
    this.executeOperation({
      kind: 'snapshot',
      operationType: 'applyStyle',
      operation: (wasm: WasmBridge): DocumentPosition => {
        wasm.runInBatch(() => {
          for (const target of targets) {
            if (target.kind === 'cell') {
              wasm.applyCellStyle(target.sec, target.parentPara, target.controlIdx, target.cellIdx, target.cellParaIdx, styleId, reset);
            } else if (target.kind === 'cellPath') {
              wasm.applyCellStyleByPath(target.sec, target.parentPara, JSON.stringify(target.path), styleId, reset);
            } else {
              wasm.applyStyle(target.sec, target.para, styleId, reset);
            }
          }
        });
        return { ...cursorBefore };
      },
    });
  }

  /** [hwpx-cowork] 2026-12-30 개체를 고른 채 문단 스타일 — 안 글(직접 서식도 걷는다), 글이 없으면 글자처럼 놓인 문단. 개체 선택이 아니면 false */
  private applyStyleToSelectedObjects(styleId: number): boolean {
    const table = this.getSelectedTableCells();
    if (table) {
      if (!this.applyCellRangeIfSupported(table, { styleId, styleReset: true }, 'applyParaFormat')) {
        this.executeStyleOnTargets(this.getParaFormatTargetsForCellBlock(table), styleId, true);
      }
      return true;
    }
    if (!this.cursor.isInPictureObjectSelection()) return false;
    const style = this.wasm.getStyleList().find(item => item.id === styleId);
    const targets = this.cursor.getSelectedPictureRefs().flatMap((ref): ParaFormatTarget[] => {
      const block = objectTextBlock(this.wasm, ref);
      if (block) return this.getParaFormatTargetsForCellBlock(block);
      const host = style?.type === 1 ? null : objectHostParagraph(this.wasm, ref);
      return host ? [host] : [];
    });
    if (targets.length) this.executeStyleOnTargets(targets, styleId, true);
    return true;
  }

  /** 개요 수준 변경 (delta: +1=한 수준 증가, -1=한 수준 감소) */
  changeOutlineLevel(delta: number): void {
    const pos = this.cursor.getPosition();
    try {
      const inCell = pos.parentParaIndex !== undefined;
      const currentStyle = inCell
        ? this.wasm.getCellStyleAt(
            pos.sectionIndex, pos.parentParaIndex!, pos.controlIndex!,
            pos.cellIndex!, pos.cellParaIndex!,
          )
        : this.wasm.getStyleAt(pos.sectionIndex, pos.paragraphIndex);

      // 현재 개요 수준 파싱 (개요 1~7)
      const match = currentStyle.name.match(/^개요\s*(\d)$/);
      if (!match) return; // 개요 스타일이 아니면 무시

      const currentLevel = parseInt(match[1], 10);
      const targetLevel = currentLevel + delta;
      if (targetLevel < 1 || targetLevel > 7) return;

      // 스타일 목록에서 대상 개요 스타일 찾기
      const styles = this.wasm.getStyleList();
      const targetStyle = styles.find(s => {
        const m = s.name.match(/^개요\s*(\d)$/);
        return m && parseInt(m[1], 10) === targetLevel;
      });
      if (!targetStyle) return;

      this.applyStyle(targetStyle.id);
    } catch (err) {
      console.warn('[InputHandler] changeOutlineLevel 실패:', err);
    }
  }

  /** 문단 번호 토글: None→Number, Number/Outline→None */
  toggleNumbering(): void {
    try {
      const props = this.getParaProperties();
      if (props.headType && props.headType !== 'None') {
        // 번호 해제
        this.applyParaFormat({ headType: 'None' } as Partial<import('@/core/types').ParaProperties>);
      } else {
        // 번호 적용
        const nid = this.wasm.ensureDefaultNumbering();
        this.applyParaFormat({
          headType: 'Number',
          numberingId: nid,
          paraLevel: 0,
        } as Partial<import('@/core/types').ParaProperties>);
      }
      this.focusTextarea();
    } catch (err) {
      console.warn('[InputHandler] toggleNumbering 실패:', err);
    }
  }

  /** 글머리표 토글: None→Bullet, Bullet→None */
  toggleBullet(bulletChar = '●'): void {
    try {
      const props = this.getParaProperties();
      if (props.headType === 'Bullet') {
        // 글머리표 해제
        this.applyParaFormat({ headType: 'None' } as Partial<import('@/core/types').ParaProperties>);
      } else {
        // 글머리표 적용
        const bid = this.wasm.ensureDefaultBullet(bulletChar);
        this.applyParaFormat({
          headType: 'Bullet',
          numberingId: bid,
          paraLevel: 0,
        } as Partial<import('@/core/types').ParaProperties>);
      }
      this.focusTextarea();
    } catch (err) {
      console.warn('[InputHandler] toggleBullet 실패:', err);
    }
  }

  /** 글머리표 적용 (팝업에서 선택한 문자, 토글 없이 항상 적용) */
  applyBullet(bulletChar: string): void {
    try {
      const bid = this.wasm.ensureDefaultBullet(bulletChar);
      this.applyParaFormat({
        headType: 'Bullet',
        numberingId: bid,
        paraLevel: 0,
      } as Partial<import('@/core/types').ParaProperties>);
      this.focusTextarea();
    } catch (err) {
      console.warn('[InputHandler] applyBullet 실패:', err);
    }
  }

  /** 문단 번호 모양 적용 (대화상자에서 선택한 numberingId) */
  applyNumbering(numberingId: number): void {
    try {
      this.applyParaFormat({
        headType: 'Number',
        numberingId,
        paraLevel: 0,
      } as Partial<import('@/core/types').ParaProperties>);
      this.focusTextarea();
    } catch (err) {
      console.warn('[InputHandler] applyNumbering 실패:', err);
    }
  }

  /** 글자 모양 대화상자용: 커서 위치의 글자 서식 조회 (커맨드 시스템용) */
  getCharProperties(): CharProperties {
    return this.getCharPropertiesAtCursor();
  }

  /** 문단 모양 대화상자용: 커서 위치의 문단 서식 조회 (커맨드 시스템용) */
  getParaProperties(): ParaProperties {
    // 머리말/꼬리말 모드
    if (this.cursor.isInHeaderFooter()) {
      const isHeader = this.cursor.headerFooterMode === 'header';
      return this.wasm.getParaPropertiesInHf(
        this.cursor.hfSectionIdx, isHeader, this.cursor.hfApplyTo, this.cursor.hfParaIdx,
      );
    }
    if (this.cursor.isInFootnote()) {
      return this.wasm.getParaPropertiesInFootnote(
        this.cursor.fnSectionIdx,
        this.cursor.fnParaIdx,
        this.cursor.fnControlIdx,
        this.cursor.fnInnerParaIdx,
      );
    }
    const pos = this.cursor.getPosition();
    if (pos.parentParaIndex !== undefined) {
      if ((pos.cellPath?.length ?? 0) > 1) {
        return this.wasm.getCellParaPropertiesAtByPath(
          pos.sectionIndex, pos.parentParaIndex, JSON.stringify(pos.cellPath),
        );
      }
      return this.wasm.getCellParaPropertiesAt(
        pos.sectionIndex, pos.parentParaIndex, pos.controlIndex!,
        pos.cellIndex!, pos.cellParaIndex!,
      );
    }
    return this.wasm.getParaPropertiesAt(pos.sectionIndex, pos.paragraphIndex);
  }

  /** 커서 위치의 문단 스타일 ID를 반환한다 (스타일 대화상자용) */
  getCurrentStyleId(): number {
    try {
      const pos = this.cursor.getPosition();
      const info = pos.parentParaIndex !== undefined
        ? this.wasm.getCellStyleAt(
            pos.sectionIndex, pos.parentParaIndex, pos.controlIndex!,
            pos.cellIndex!, pos.cellParaIndex!,
          )
        : this.wasm.getStyleAt(pos.sectionIndex, pos.paragraphIndex);
      return info.id;
    } catch {
      return 0;
    }
  }

  /** 현재 선택 범위를 반환한다 (커맨드 시스템용) */
  getSelection(): { start: DocumentPosition; end: DocumentPosition } | null {
    return this.cursor.getSelectionOrdered();
  }

  /** 지정된 선택 범위에 글자 서식을 적용한다 (커맨드 시스템용) */
  applyCharPropsToRange(
    start: DocumentPosition,
    end: DocumentPosition,
    props: Partial<CharProperties>,
  ): void {
    // [hwpx-cowork] 2026-12-28 글자 모양 창의 [확인]도 Ctrl+B 와 같은 범위 서식 한 건으로 — 문단마다 부르면 문단마다 쪽을 나눴다.
    if (this.applyDialogRangeIfSupported(start, end, props as Record<string, unknown>, 'applyCharFormat')) return;
    const cmd = new ApplyCharFormatCommand(start, end, props);
    this.executeOperation({ kind: 'command', command: cmd });
  }

  /**
   * [hwpx-cowork] 2026-12-28 창(글자 모양·문단 모양)이 저장해 둔 본문 선택에 범위 서식 한 건을 건다. 쓸 수 없으면 false(문단마다 옛길).
   * 머리말·꼬리말·각주 편집 중이거나 끝이 본문 문단 밖(미주 글)이면 옛길 그대로다.
   */
  private applyDialogRangeIfSupported(
    start: DocumentPosition, end: DocumentPosition,
    props: Record<string, unknown>, type: 'applyCharFormat' | 'applyParaFormat',
  ): boolean {
    if (this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) return false;
    if (start.parentParaIndex !== undefined || end.parentParaIndex !== undefined) return false;
    if (start.sectionIndex === end.sectionIndex && start.paragraphIndex === end.paragraphIndex) return false;
    if (end.paragraphIndex >= this.wasm.getParagraphCount(end.sectionIndex)) return false;
    if (type === 'applyParaFormat' && this.rangeHasSameLineSpacing(start, end, props)) return false;
    return this.applyBodyRangeIfSupported({ start, end }, props, type);
  }

  /**
   * [hwpx-cowork] 2026-12-28 고를 줄 간격을 이미 가진 문단이 범위에 있는가. 문단 서식(`applyParaFormat`)은 그런 문단의 파일 줄을
   * 그대로 두지만(#9784) 엔진의 범위 서식은 줄을 다시 나눈다 — 결과가 갈리므로 이때만 문단마다의 옛길로 간다.
   */
  private rangeHasSameLineSpacing(start: DocumentPosition, end: DocumentPosition, props: Record<string, unknown>): boolean {
    const { lineSpacing, lineSpacingType } = props;
    if (lineSpacing === undefined && lineSpacingType === undefined) return false;
    for (let s = start.sectionIndex; s <= end.sectionIndex; s++) {
      const first = s === start.sectionIndex ? start.paragraphIndex : 0;
      const last = s === end.sectionIndex ? end.paragraphIndex : this.wasm.getParagraphCount(s) - 1;
      for (let p = first; p <= last; p++) {
        const now = this.wasm.getParaPropertiesAt(s, p);
        const type = now.lineSpacingType ?? 'Percent';
        if (lineSpacingType !== undefined && lineSpacingType !== type) continue;
        // 조회 값은 비율이면 %, 그 밖은 px 다(px 는 반올림이 있어 1단위까지 같다고 본다).
        const raw = type === 'Percent' ? now.lineSpacing ?? 160 : pxToRaw(now.lineSpacing ?? 0);
        if (typeof lineSpacing !== 'number' || Math.abs(raw - lineSpacing) <= 1) return true;
      }
    }
    return false;
  }

  /** 지정된 선택 범위에 문단 서식을 적용한다 (커맨드 시스템용) */
  applyParaPropsToRange(
    start: DocumentPosition,
    end: DocumentPosition,
    props: Partial<ParaProperties>,
  ): void {
    try {
      // [hwpx-cowork] 2026-12-28 문단 모양 창의 [확인]도 도구 막대와 같은 범위 서식 한 건으로.
      if (this.applyDialogRangeIfSupported(start, end, props as Record<string, unknown>, 'applyParaFormat')) return;
      if (this.getSelectedObjectTextBlocks()) { this.applyParaFormat(props as Record<string, unknown>); return; } // [hwpx-cowork] 개체를 고른 채 연 창
      const targets = this.getParaFormatTargetsForRange(start, end);
      this.executeParaFormatCommand(targets, props as Record<string, unknown>);
    } catch (err) {
      console.warn('[InputHandler] applyParaPropsToRange 실패:', err);
    }
  }

  /** 커서 위치 문단에 문단 서식을 적용한다 (커맨드 시스템용) */
  applyParaPropsAtCursor(props: Partial<ParaProperties>): void {
    this.applyParaFormat(props as Record<string, unknown>);
  }

  /**
   * [hwpx-cowork] 글자 서식을 지금 대상에 적용한다 — 셀 블록이면 블록 칸 전부, 아니면 선택(없으면
   * 캐럿 대기 서식). 셀 블록에서 Alt+L(글자 모양)로 연 대화상자가 쓴다.
   */
  applyCharPropsToCurrentTarget(props: Partial<CharProperties>): void {
    this.applyCharFormat(props);
  }

  /**
   * [hwpx-cowork] 셀 블록이 고른 칸 번호(위쪽 표만). 표/셀 속성(P)의 셀 탭을 블록 칸 전부에
   * 적용할 때 쓴다. 블록이 아니거나 중첩 표면 null.
   */
  /**
   * [hwpx-cowork] 지금 셀 블록의 범위를 (startRow,startCol)~(endRow,endCol)로 바꾼다(단계·표는 그대로). 블록 계산 뒤
   * 한/글처럼 블록을 결과 칸까지 넓힐 때 쓴다(h2022 표 — 한/글 2022 COM: A1: 블록 합계 뒤 블록이 A1:C3).
   * 표 밖 범위면 `restoreCellSelection` 이 거절하고 거짓을 준다.
   */
  setCellSelectionRange(startRow: number, startCol: number, endRow: number, endCol: number): boolean {
    const state = this.cursor.captureCellSelection();
    if (!state) return false;
    const ok = this.cursor.restoreCellSelection({
      ...state, anchor: { row: startRow, col: startCol }, focus: { row: endRow, col: endCol }, excluded: [],
    });
    if (ok) this.updateCellSelection();
    return ok;
  }

  getSelectedCellBlockIndices(includeNested = false): { sec: number; ppi: number; ci: number; cellIndices: number[] } | null {
    const block = this.getSelectedCellBlock();
    if (!block || (block.cellPath && !includeNested)) return null;
    return { sec: block.sec, ppi: block.ppi, ci: block.ci, cellIndices: [...block.cellIndices] };
  }

  /** [hwpx-cowork]: 메뉴 활성화와 실행에 같은 물리 셀 범위를 쓴다. 엔진은 평면 표만 받는다. */
  getCellBlockMenuGeometry(): ({ sec: number; ppi: number; ci: number } & CellBlockMenuGeometry) | null {
    if (!this.cursor.isInCellSelectionMode() || this.hasExcludedCellSelection()) return null;
    const ctx = this.cursor.getCellTableContext();
    const range = this.cursor.getSelectedCellRange();
    if (!ctx || !range || (ctx.cellPath?.length ?? 0) > 1) return null;
    const { sec, ppi, ci } = ctx;
    try {
      const flat = this.wasm.getCellBlockCells(sec, ppi, ci, range.startRow, range.startCol, range.endRow, range.endCol);
      const geometry = cellBlockMenuGeometry(range, flat, flat ? [] : (this.getSelectedCellBlock()?.cellIndices ?? []),
        (cellIdx) => this.wasm.getCellInfo(sec, ppi, ci, cellIdx));
      return geometry ? { sec, ppi, ci, ...geometry } : null;
    } catch {
      return null; // 문서 교체/되돌리기로 사라진 표 등 옛 선택을 실행하지 않는다.
    }
  }

  /**
   * [hwpx-cowork] 한 줄 지우기(한컴 Ctrl+Y). 캐럿이 있는 **화면 줄**을 지운다. 그 줄이 문단의
   * 마지막 줄이고 같은 묶음(본문 구역·같은 칸)에 다음 문단이 있으면 문단 나눔까지 지워 줄이
   * 통째로 사라지게 한다. 되돌리기 한 번에 돌아온다(선택 지우기 한 번).
   */
  performDeleteLine(): void {
    if (!this.prepareLineDelete()) return;
    this.cursor.moveToLineStart();
    this.cursor.setAnchor();
    this.cursor.moveToLineEnd();
    if (this.caretAtParagraphEnd()) {
      const before = this.cursor.getPosition();
      this.cursor.moveToParagraphBoundary(1);
      const after = this.cursor.getPosition();
      const movedToNext = after.sectionIndex === before.sectionIndex
        && after.charOffset === 0
        && (before.parentParaIndex === undefined
          ? after.parentParaIndex === undefined && after.paragraphIndex === before.paragraphIndex + 1
          : after.parentParaIndex === before.parentParaIndex
            && after.controlIndex === before.controlIndex
            && after.cellIndex === before.cellIndex
            && (after.cellParaIndex ?? -1) === (before.cellParaIndex ?? -1) + 1);
      if (!movedToNext) this.cursor.moveTo(before);
    }
    this.finishLineDelete();
  }

  /** [hwpx-cowork] 줄 뒤 지우기(한컴 Alt+Y) — 캐럿부터 화면 줄 끝까지. */
  performDeleteToLineEnd(): void {
    if (!this.prepareLineDelete()) return;
    this.cursor.setAnchor();
    this.cursor.moveToLineEnd();
    this.finishLineDelete();
  }

  private prepareLineDelete(): boolean {
    if (this.editMode === 'form') return false;
    if (this.cursor.isInHeaderFooter() || this.cursor.isInFootnote()) return false;
    if (this.cursor.isInPictureObjectSelection() || this.cursor.isInTableObjectSelection()) return false;
    if (this.cursor.isInCellSelectionMode()) {
      this.cursor.exitCellSelectionMode();
      this.cellSelectionRenderer?.clear();
    }
    this.cursor.clearSelection();
    return true;
  }

  private finishLineDelete(): void {
    if (this.cursor.hasSelection()) {
      this.deleteSelection();
    } else {
      this.cursor.clearSelection();
      this.updateCaret();
    }
  }

  /** 캐럿이 문단 끝인가. 문단 나눔을 함께 지울 수 있는 곳(본문·위쪽 표 칸)만 본다. */
  private caretAtParagraphEnd(): boolean {
    const pos = this.cursor.getPosition();
    try {
      if (pos.parentParaIndex === undefined) {
        return pos.charOffset >= caretLength(this.wasm, pos, () => this.wasm.getParagraphLength(pos.sectionIndex, pos.paragraphIndex));
      }
      if (this.cursor.isInTextBox() || (pos.cellPath?.length ?? 0) > 1) return false;
      if (pos.controlIndex === undefined || pos.cellIndex === undefined || pos.cellParaIndex === undefined) return false;
      const { parentParaIndex, controlIndex, cellIndex, cellParaIndex } = pos;
      return pos.charOffset >= caretLength(this.wasm, pos,
        () => this.wasm.getCellParagraphLength(pos.sectionIndex, parentParaIndex, controlIndex, cellIndex, cellParaIndex));
    } catch {
      return false;
    }
  }

  /**
   * [Task #2374] 이미 적용된 양식 값 변경을 역연산 커맨드로 기록한다(no-op 제외).
   * 미기록 시 이후 스냅샷 undo 가 값 변경 이전 문서를 복원해 양식 값을 무언 파괴한다
   * (#2337 계급). 양식 모드에서는 snapshot 이 게이트에서 드롭되므로 record 가 유일한
   * 기록 경로다. before==after(이미 선택된 라디오 재클릭 등)는 유령 엔트리 방지를 위해
   * 기록하지 않는다.
   */
  private recordFormValueChanges(targets: FormValueTarget[]): void {
    const changed = targets.filter((t) => t.beforeJson !== t.afterJson);
    if (changed.length === 0) return;
    this.executeOperation({
      kind: 'record',
      command: new SetFormValueCommand(changed, this.cursor.getPosition()),
    });
  }

  /**
   * 셀 내부 컨트롤 locator (뮤테이션 분기와 record 대상이 같은 조건을 공유).
   *
   * 셀 안 양식 개체는 hit 결과의 para 가 "표를 담은 최상위 문단" 이고 ci 는 "셀 문단 안의
   * 컨트롤 인덱스" 다(form_query.rs get_form_object_at_native). 따라서 flat
   * setFormValue(sec, para, ci) 로 쓰면 표 컨트롤 슬롯을 가리켜 항상 실패한다
   * (set_form_value_native 의 `not a form object`). 셀 안이면 반드시 이 locator 로
   * setFormValueInCell 을 쓰고, 기록에도 inCell 을 실어야 undo 가 같은 슬롯을 되돌린다.
   */
  private formInCellLoc(formHit: FormObjectHitResult):
    { tablePara: number; tableCi: number; cellIdx: number; cellPara: number } | undefined {
    return (formHit.inCell && formHit.tablePara !== undefined && formHit.tableCi !== undefined
        && formHit.cellIdx !== undefined && formHit.cellPara !== undefined)
      ? { tablePara: formHit.tablePara, tableCi: formHit.tableCi, cellIdx: formHit.cellIdx, cellPara: formHit.cellPara }
      : undefined;
  }

  /** 양식 개체 클릭 처리 */
  handleFormObjectClick(formHit: FormObjectHitResult, pageIdx: number, _zoom: number): void {
    if (!formHit.found || formHit.sec === undefined || formHit.para === undefined || formHit.ci === undefined) return;

    const { sec, para, ci, formType } = formHit;

    const inCellLoc = this.formInCellLoc(formHit);

    // 셀 내부 폼 값 설정 헬퍼
    const setFormVal = (valueJson: string) => {
      if (inCellLoc) {
        this.wasm.setFormValueInCell(sec, inCellLoc.tablePara, inCellLoc.tableCi,
          inCellLoc.cellIdx, inCellLoc.cellPara, ci, valueJson);
      } else {
        this.wasm.setFormValue(sec, para, ci, valueJson);
      }
    };

    switch (formType) {
      case 'CheckBox': {
        // 체크박스 토글: value 0↔1
        const oldValue = formHit.value ?? 0;
        const newValue = oldValue === 0 ? 1 : 0;
        const afterJson = JSON.stringify({ value: newValue });
        setFormVal(afterJson);
        this.recordFormValueChanges([{
          sec, para, ci, inCell: inCellLoc,
          beforeJson: JSON.stringify({ value: oldValue }),
          afterJson,
        }]);
        this.afterEdit();
        break;
      }
      case 'RadioButton': {
        // 라디오 버튼: 같은 그룹 내 다른 라디오 버튼 해제 후 선택
        this.handleRadioButtonClick(sec, para, ci);
        break;
      }
      case 'PushButton': {
        void executeFormButton({ owner: this, wasm: this.wasm, eventBus: this.eventBus,
          executePlan: plan => this.executeFormActionPlan(plan) }, formHit, pageIdx)
          .catch(error => showToast({ message: String(error) }));
        break;
      }
      case 'ComboBox': {
        this.showComboBoxOverlay(sec, para, ci, formHit, pageIdx);
        break;
      }
      case 'Edit': {
        this.showEditOverlay(sec, para, ci, formHit, pageIdx);
        break;
      }
    }
  }

  executeFormActionPlan(plan: FormActionPlan): void {
    assertFormActionsEnabled();
    const formOnly = plan.commands.every(command => command.name === 'Print' || command.name === 'FileSave');
    if (this.editMode === 'form' && !formOnly) throw new Error('FORM_ACTION_PROTECTED: 양식 모드에서는 양식 값만 변경할 수 있습니다.');
    for (const command of plan.commands) {
      const id = command.name === 'Print' ? 'file:print' : command.name === 'FileSave' ? 'file:save' : null;
      if (id && !this.dispatcher?.isEnabled(id)) throw new Error('FORM_ACTION_HOST_UNAVAILABLE');
    }
    if (plan.updates.length || plan.commands.some(command => command.name !== 'Print' && command.name !== 'FileSave')) {
      let applied = false;
      this.formActionOnly = formOnly;
      try {
        this.executeOperation({ kind: 'snapshot', operationType: 'formAction', selectionBefore: null,
          operation: wasm => { const result = applyFormActionPlan(wasm, plan, this.cursor.getPosition()); applied = true; return result; },
        });
      } finally { this.formActionOnly = false; }
      if (!applied) throw new Error('FORM_ACTION_REJECTED');
    }
    for (const command of plan.commands) {
      if (command.name === 'Print') this.dispatcher?.dispatch('file:print');
      else if (command.name === 'FileSave') this.dispatcher?.dispatch('file:save');
    }
  }

  /** 라디오 버튼 클릭: 같은 그룹 내 다른 라디오 버튼 해제 */
  private handleRadioButtonClick(sec: number, para: number, ci: number): void {
    // 현재 클릭된 라디오 버튼의 그룹 이름 조회
    const info = this.wasm.getFormObjectInfo(sec, para, ci);
    if (!info.ok) return;

    const groupName = info.properties?.['GroupName'] ?? '';
    // [Task #2374] 그룹 해제+선택은 다중 쓰기 — 이전 값을 캡처해 1 엔트리로 원자 기록
    // (개별 기록 시 undo 가 해제만 복원하는 반쪽 상태를 만든다).
    const changes: FormValueTarget[] = [];

    // 같은 문단 내 다른 라디오 버튼 찾아서 해제
    // (HWP 양식에서 라디오 버튼은 보통 같은 문단에 배치됨)
    const section = sec;
    // 동일 문단의 모든 컨트롤을 순회하여 같은 그룹의 라디오 버튼 해제
    for (let i = 0; i < 50; i++) { // 최대 50개 컨트롤 검사
      if (i === ci) continue;
      const otherInfo = this.wasm.getFormObjectInfo(section, para, i);
      if (!otherInfo.ok || otherInfo.formType !== 'RadioButton') continue;
      const otherGroup = otherInfo.properties?.['GroupName'] ?? '';
      if (otherGroup === groupName && otherInfo.value !== 0) {
        this.wasm.setFormValue(section, para, i, JSON.stringify({ value: 0 }));
        changes.push({
          sec: section, para, ci: i,
          beforeJson: JSON.stringify({ value: otherInfo.value }),
          afterJson: JSON.stringify({ value: 0 }),
        });
      }
    }

    // 클릭된 라디오 버튼 선택
    this.wasm.setFormValue(sec, para, ci, JSON.stringify({ value: 1 }));
    changes.push({
      sec, para, ci,
      beforeJson: JSON.stringify({ value: info.value ?? 0 }),
      afterJson: JSON.stringify({ value: 1 }),
    });
    this.recordFormValueChanges(changes);
    this.afterEdit();
  }

  /** 양식 개체 bbox를 scroll-content 내 절대 좌표로 변환 */
  private formBboxToOverlayRect(bbox: { x: number; y: number; w: number; h: number }, pageIdx: number): { left: number; top: number; width: number; height: number } {
    const zoom = this.viewportManager.getZoom();
    const pageOffset = this.virtualScroll.getPageOffset(pageIdx);
    const scrollContent = this.container.querySelector('#scroll-content');
    const contentWidth = scrollContent?.clientWidth ?? 0;
    const pageLeft = this.virtualScroll.getPageLeftResolved(pageIdx, contentWidth);

    return {
      left: pageLeft + bbox.x * zoom,
      top: pageOffset + bbox.y * zoom,
      width: bbox.w * zoom,
      height: bbox.h * zoom,
    };
  }

  /** 기존 양식 오버레이 제거 */
  private removeFormOverlay(): void {
    if (this.formOverlay) {
      try { this.formOverlay.remove(); } catch { /* 이미 제거됨 */ }
      this.formOverlay = null;
    }
  }

  /** ComboBox 드롭다운 오버레이 */
  private showComboBoxOverlay(sec: number, para: number, ci: number, formHit: FormObjectHitResult, pageIdx: number): void {
    this.removeFormOverlay();
    if (!formHit.bbox) return;

    const info = this.wasm.getFormObjectInfo(sec, para, ci);
    if (!info.ok) return;

    // 항목 목록: 스크립트 InsertString 추출 결과 (WASM에서 제공)
    const items: string[] = info.items ?? [];
    const currentText = formHit.text ?? '';

    if (items.length === 0) {
      // 항목 없으면 Edit 오버레이로 대체
      this.showEditOverlay(sec, para, ci, formHit, pageIdx);
      return;
    }

    const rect = this.formBboxToOverlayRect(formHit.bbox, pageIdx);
    const fontSize = Math.max(rect.height * 0.6, 10);
    const itemHeight = fontSize * 1.6;

    // 컨테이너 (콤보박스 위치에 드롭다운 리스트 표시)
    const dropdown = document.createElement('div');
    dropdown.className = 'form-combo-dropdown';
    dropdown.style.left = `${rect.left}px`;
    dropdown.style.top = `${rect.top + rect.height}px`;
    dropdown.style.width = `${rect.width}px`;

    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'form-combo-item' + (item === currentText ? ' selected' : '');
      row.textContent = item;
      row.style.fontSize = `${fontSize}px`;
      row.style.lineHeight = `${itemHeight}px`;
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.wasm.setFormValue(sec, para, ci, JSON.stringify({ text: item }));
        // [Task #2374] 콤보 선택 기록(동일 항목 재선택은 no-op 제외).
        this.recordFormValueChanges([{
          sec, para, ci,
          beforeJson: JSON.stringify({ text: currentText }),
          afterJson: JSON.stringify({ text: item }),
        }]);
        this.removeFormOverlay();
        this.afterEdit();
      });
      dropdown.appendChild(row);
    }

    // 외부 클릭 시 닫기
    const onDocClick = (e: MouseEvent) => {
      if (!dropdown.contains(e.target as Node)) {
        this.removeFormOverlay();
        document.removeEventListener('mousedown', onDocClick, true);
      }
    };
    // 다음 프레임에 등록 (현재 클릭 이벤트 무시)
    requestAnimationFrame(() => {
      document.addEventListener('mousedown', onDocClick, true);
    });

    const scrollContent = this.container.querySelector('#scroll-content');
    (scrollContent ?? this.container).appendChild(dropdown);
    this.formOverlay = dropdown;
  }

  /** Edit 입력 오버레이 */
  private showEditOverlay(sec: number, para: number, ci: number, formHit: FormObjectHitResult, pageIdx: number): void {
    this.removeFormOverlay();
    if (!formHit.bbox) return;

    const rect = this.formBboxToOverlayRect(formHit.bbox, pageIdx);

    const input = document.createElement('input');
    input.type = 'text';
    input.value = formHit.text ?? '';
    input.className = 'form-edit-input';
    input.style.left = `${rect.left}px`;
    input.style.top = `${rect.top}px`;
    input.style.width = `${rect.width}px`;
    input.style.height = `${rect.height}px`;
    input.style.fontSize = `${rect.height * 0.6}px`;

    // Enter 커밋의 오버레이 제거가 blur 커밋을 재유발해도 이중 적용·이중 기록되지 않게 1회 가드.
    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      // 셀 안 Edit 필드는 flat setFormValue 로 쓰면 표 컨트롤 슬롯을 가리켜 조용히 실패한다
      // (CheckBox 분기와 동일 조건 — formInCellLoc 참고). 기록에도 inCell 을 실어야 undo 가
      // 같은 슬롯을 되돌린다(SetFormValueCommand.apply 가 inCell 로 분기).
      const inCellLoc = this.formInCellLoc(formHit);
      const afterJson = JSON.stringify({ text: input.value });
      if (inCellLoc) {
        this.wasm.setFormValueInCell(sec, inCellLoc.tablePara, inCellLoc.tableCi,
          inCellLoc.cellIdx, inCellLoc.cellPara, ci, afterJson);
      } else {
        this.wasm.setFormValue(sec, para, ci, afterJson);
      }
      // [Task #2374] 편집 필드 커밋 기록(동일 텍스트는 no-op 제외).
      this.recordFormValueChanges([{
        sec, para, ci, inCell: inCellLoc,
        beforeJson: JSON.stringify({ text: formHit.text ?? '' }),
        afterJson,
      }]);
      this.removeFormOverlay();
      this.afterEdit();
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        // 취소는 blur가 뒤따라도 값을 적용하거나 히스토리를 기록하지 않아야 한다.
        committed = true;
        this.removeFormOverlay();
      }
    });
    input.addEventListener('blur', () => {
      commit();
    });

    const scrollContent = this.container.querySelector('#scroll-content');
    (scrollContent ?? this.container).appendChild(input);
    this.formOverlay = input;

    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  }
}
