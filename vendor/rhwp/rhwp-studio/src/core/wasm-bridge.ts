import { toCaretOffsetAfterObjects, toCaretRange, toTextPosition } from '../engine/caret-offset';
import { publishPreparedPdf } from './pdf-open';
import { RecoveryCipher } from '../recovery/recovery-crypto';
import init, { HwpDocument, version } from '@wasm/rhwp.js';
import { CanvasMetricSession, withPortableMetrics } from './canvas-metric-session';
import { HostCanvasFontSession, scopedHostCanvasFont, withHostCanvasFonts } from './host-canvas-fonts';
import { ordinaryTextFontFaceData, type OrdinaryTextFontSource } from './ordinary-text-font';
import { NativePuaFontSession, type NativePuaFontDocument } from './native-pua-font-session';
import { CanvasFontResolutionScope } from './canvas-font-resolution-scope';
import { MetafileFontSession, type MetafileFontDocument } from './metafile-font-session';
import { hasHostFontProvider, prepareHostFontCatalog, getHostFontState, getLocalFontState, localFontFaceKey, fontLookupStateKey, type LocalFontRecord } from './local-fonts';
import { getDetectedOSFonts } from './font-loader';
import { collectHostFontRequests } from './host-font-requests';
import type { CanvasMetricDocument } from './canvas-metric-session';
import { requireCharShapeRunsDocument, parseCharShapeRuns, validateCharShapeRuns } from './char-shape-runs';
import type { CharShapeRun } from './types';
import type { HyperlinkTarget, HyperlinkContext } from './hyperlink';
import type { MemoAnchor } from './memo';
import * as wasmExports from '@wasm/rhwp.js';
import { inspectFontSymbols } from './wasm-font-symbol-coverage';
import { hasPdfImportCapability } from './pdf-import-capability';
import { createDocumentForBytes, isPdfBytes } from './pdf-import-layout';
import { LayoutWorkerClient, type LayoutWorkerPort } from './layout-worker-client';
import type { DocumentOpening } from './layout-worker-replay';
import { userSettings } from './user-settings';
import type { CellSelectionRange } from '../engine/table-resize-updates';
import { inspectClipboardDocument, pasteClipboardWithPage, type ClipboardPageMode } from '../engine/clipboard-page-setup';
import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { DocumentInfo, PageInfo, PageDef, SectionDef, PageBorderFillSettings, EndnoteShapeSettings, NoteEditInfo, CursorRect, HitTestResult, BodyFootnoteMarkerHit, FootnoteAtCursorResult, DeleteFootnoteResult, LineInfo, TableDimensions, CellInfo, CellBbox, CellProperties, TableProperties, DocumentPosition, MoveVerticalResult, SelectionRect, CharProperties, ParaProperties, CellPathEntry, CellPathLike, NavContextEntry, FieldInfoResult, BookmarkInfo, CodeControlTarget, CodeControlInfo, CodeGapInfo, CodeDeleteTarget, TocOptions, TocRegionInfo, LayerRenderProfile, PageLayerTree, CanvasKitDocumentPreflight } from './types';
import { parseCanvasKitDocumentPreflight } from './canvaskit-document-preflight';
import { LayerResourceStore } from './layer-resource-store';
import { readLayerTreeTransport, type LayerTreeExportOptions } from './layer-tree-transport';
import {
  normalizeHmlSaveState,
  parseHmlSaveState,
  type HmlSaveBlocker,
  type HmlSaveState,
} from './hml-save-capability';
import {
  getSelectionRectsInCellByPathWithPageHints,
  getSelectionRectsInCellWithPageHints,
  type CellSelectionRectDocument,
  type PathCellSelectionRectDocument,
  type SelectionPageHints,
} from './selection-page-hints';
import {
  parseLocalBodyTextReplaceResult,
  type LocalBodyTextReplaceResult,
} from './local-text-replace-result';
import {
  runReportedExport,
  type DocumentExportArtifact,
  type WasmDocumentExport,
} from './export-content-loss';

/** fresh WASM binding의 reported export 표면. 구버전 모듈은 런타임 가드에서 거부한다. */
interface ReportedWasmDocument {
  exportHwpWithReport(): WasmDocumentExport;
  exportHwpWithPasswordAndReport(password: string): WasmDocumentExport;
  exportHwpxWithReport(): WasmDocumentExport;
  exportHwpxWithPasswordAndReport(password: string): WasmDocumentExport;
}

interface FontDecisionTraceWasmDocument {
  getFontDecisionTrace(page: number, optionsJson: string): string;
}

/**
 * 문단 병합으로 사라진 문단의 스코프 메타데이터 (Task #2342).
 *
 * 병합 결과에 실려 오고 undo 분할에 그대로 되돌려주는 불투명 값이다 — 스튜디오는
 * 내용을 해석하지 않는다.
 */
export type RemovedParaMeta = Record<string, unknown>;

function serializeParaMeta(meta: RemovedParaMeta | undefined): string | undefined {
  return meta && JSON.stringify(meta);
}

/** HWPX 비표준 감지 경고 리포트 (#177). */
export interface ValidationReport {
  /** 경고 총 개수 */
  count: number;
  /** 경고 종류별 요약 (key: 한국어 설명, value: 개수) */
  summary: Record<string, number>;
  /** 개별 경고 목록 */
  warnings: Array<{
    section: number;
    paragraph: number;
    kind: 'LinesegArrayEmpty' | 'LinesegUncomputed' | 'LinesegTextRunReflow';
    cell: { ctrl: number; row: number; col: number; innerPara: number } | null;
  }>;
}

export type HmlWarningCode =
  | 'UnsupportedElement'
  | 'UnsupportedAttribute'
  | 'UnsupportedEquationSemantics'
  | 'MissingResource'
  | 'ExternalResourceBlocked'
  | 'InvalidReference'
  | 'LossyConversion';

export interface HmlOpenMetadata {
  format: 'hml';
  hwpmlVersion?: string;
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be';
  resourceCount: number;
  /** HML로 다시 저장 가능한지 여부 (보존 불가 요소가 있으면 false). */
  hmlSavable: boolean;
  /** hmlSavable이 false일 때, 보존할 수 없는 요소의 경로 목록. */
  saveBlockers: HmlSaveBlocker[];
  warnings: Array<{
    code: HmlWarningCode;
    xmlPath: string;
    message: string;
    preserved: boolean;
  }>;
}

export interface TableCellResizeUpdate {
  cellIdx: number;
  widthDelta?: number;
  heightDelta?: number;
  localResize?: boolean;
  renderWidth?: number;
  renderHeight?: number;
}

/** moveTableOffset 회신 — 옮기기 전 자리(from*)는 되돌리기가 그대로 쓴다. */
export interface TableMoveResult {
  ok: boolean;
  ppi: number;
  ci: number;
  floating?: boolean;
  fromPpi?: number;
  fromPos?: number;
  fromVert?: number;
  fromHorz?: number;
}

export interface TableColumnBoundaryDrag {
  cellIdx: number;
  side: 'start' | 'end';
  widthDelta: number;
  selection: CellSelectionRange | null;
  /** 한계·미리보기 조회에만 싣는 끌기 쪽 색인(안쪽·바깥쪽 정렬은 홀짝 쪽에 따라 뒤집힌다). */
  pageIndex?: number;
}

export type TableColumnChange = [row: number, rowSpan: number,
  previousCol: number, previousSpan: number, col: number, span: number];
export interface TableRowBoundaryDrag {
  boundary: number; startCol: number; endCol: number; heightDelta: number;
}
export interface TableHeightDrag {
  tableHeightDelta: number;
  measuredRows?: number[];
}
export type TableTrackResize = TableCellResizeUpdate[] | TableRowBoundaryDrag;
export type TableResizeRequest = TableTrackResize | TableColumnBoundaryDrag | TableHeightDrag |
  { measuredRows: number[]; resize: TableTrackResize };

export interface TableCellResizeResult {
  ok: boolean;
  moved?: boolean;
  movedTable?: boolean;
  columnChanges?: TableColumnChange[];
  rowChanges?: TableColumnChange[];
}

export interface TableTransposeResult {
  ok: boolean;
  paraIdx?: number;
  controlIdx?: number;
  sourceRows: number;
  sourceCols: number;
  targetRows: number;
  targetCols: number;
}

/** deferred cell text mutation의 pagination 경계 결과 (#2214/#2424). */
export interface DeferredFocusedCellCursorGeometry {
  baseRevision: number;
  revision: number;
  sourceCharOffset: number;
  targetCharOffset: number;
  deltaX: number;
}

export interface DeferredFocusedPagePatch {
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DeferredCellTextMutationResult {
  ok: boolean;
  charOffset: number;
  paginationDeferred: boolean;
  cellFlowChanged: boolean;
  /** stable tail edit가 focused page tree의 TextLine 캐시를 직접 갱신했는지. */
  focusedPageTreePatched: boolean;
  focusedCursorGeometry?: DeferredFocusedCellCursorGeometry;
  focusedPagePatch?: DeferredFocusedPagePatch;
}

function parseDeferredFocusedCellCursorGeometry(
  value: unknown,
): DeferredFocusedCellCursorGeometry | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<DeferredFocusedCellCursorGeometry>;
  const integers = [
    candidate.baseRevision,
    candidate.revision,
    candidate.sourceCharOffset,
    candidate.targetCharOffset,
  ];
  if (
    !integers.every((item) => Number.isSafeInteger(item) && (item as number) >= 0)
    || (candidate.revision as number) <= (candidate.baseRevision as number)
    || typeof candidate.deltaX !== 'number'
    || !Number.isFinite(candidate.deltaX)
  ) {
    return undefined;
  }
  return {
    baseRevision: candidate.baseRevision as number,
    revision: candidate.revision as number,
    sourceCharOffset: candidate.sourceCharOffset as number,
    targetCharOffset: candidate.targetCharOffset as number,
    deltaX: candidate.deltaX,
  };
}

function parseDeferredFocusedPagePatch(value: unknown): DeferredFocusedPagePatch | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<DeferredFocusedPagePatch>;
  const numbers = [
    candidate.x,
    candidate.y,
    candidate.width,
    candidate.height,
  ];
  if (
    !Number.isSafeInteger(candidate.pageIndex)
    || (candidate.pageIndex as number) < 0
    || !numbers.every((item) => typeof item === 'number' && Number.isFinite(item))
    || (candidate.width as number) <= 0
    || (candidate.height as number) <= 0
  ) {
    return undefined;
  }
  return {
    pageIndex: candidate.pageIndex as number,
    x: candidate.x as number,
    y: candidate.y as number,
    width: candidate.width as number,
    height: candidate.height as number,
  };
}

export type DeferredPaginationStatus = 'none' | 'pending' | 'complete' | 'fallback' | 'stale';

export interface DeferredPaginationResult {
  ok: boolean;
  status: DeferredPaginationStatus;
  revision: number;
  fragmentsProcessed: number;
  pageCount: number;
  /** [hwpx-cowork] 별도 작업자를 기다리는 중 — 이만큼 뒤에 다시 묻는다. */
  retryAfterMs?: number;
}

import {
  fontFamilyCandidatesForDisplay,
  documentSubstituteFamilies,
  formatCssFontFamilyList,
  parseCssFontFamilyList,
  completeFontFamilyList,
} from './font-substitution';
import { rememberRawCanvasFontDescriptor } from './canvas-font-raw';
import type { FileSystemFileHandleLike } from '@/command/file-system-access';

/**
 * CSS font 문자열에서 font-family를 추출하여 폰트 치환을 적용한다.
 *
 * 입력: 'bold 14.5px "안상수2006가는", sans-serif'
 * 출력: 'bold 14.5px "돋움", sans-serif'
 *
 * [#6600] **들어온 체인을 버리지 않는다.** 엔진(`renderer::canvas_font_family_chain`)이
 * 이미 설치 face 별칭을 담은 체인을 준다 — `"한양중고딕", "HY중고딕", "HYGothic",
 * "HYGothic-Medium", "HCR Dotum", "함초롬돋움", 'Malgun Gothic', …` 처럼. 종전에는 첫
 * 이름만 떼어내 studio 체인으로 **통째로 대체**해서, 그 별칭들이 사라지고 곧바로
 * `Malgun Gothic` 으로 떨어졌다. Windows DirectWrite 는 `-Medium` 을 스타일 토큰으로
 * 떼어내 `HY중고딕`·`HYGothic-Medium` 둘 다 해석하지 못하고 `HYGothic` 만 해석하므로
 * (`src/renderer/mod.rs:1674` 실측 주석), 별칭이 빠지면 `【`·`『` 가 Malgun 의 반각
 * (0.518em) 글리프로 폴백해 1em 상자 왼쪽에 붙는다.
 *
 * 그래서 순서를 이렇게 합친다:
 *   1. studio 문서 치환이 고른 face (`휴먼명조` → `HY신명조` 같은 판정을 보존)
 *   2. 엔진이 준 체인 그대로 (설치 별칭 → generic 순서가 이미 옳다)
 *   3. studio 체인의 나머지 (엔진 체인이 없거나 짧을 때의 backstop)
 */
function substituteCssFontFamily(cssFont: string): string {
  const pxIdx = cssFont.indexOf('px ');
  if (pxIdx < 0) return cssFont;

  const prefix = cssFont.substring(0, pxIdx + 3);
  const familyPart = cssFont.substring(pxIdx + 3);

  const incoming = parseCssFontFamilyList(familyPart);
  const primary = incoming[0];
  if (!primary) return cssFont;

  // 같은 원 이름의 언어 슬롯에 다른 대체가 있으면 엔진이 지정한 체인을 따른다.
  const declaredTargets = documentSubstituteFamilies(primary).filter(target => incoming.includes(target));
  const studioChain = fontFamilyCandidatesForDisplay(primary, 0, 0,
    declaredTargets.length ? { documentFallbackFamilies: declaredTargets } : {});
  const merged: string[] = [];
  const seen = new Set<string>();
  const push = (name: string) => {
    const key = name.toLocaleLowerCase('en-US');
    if (!name || seen.has(key)) return;
    seen.add(key);
    merged.push(name);
  };
  if (studioChain[0]) push(studioChain[0]);
  // 표시 정책이 제외한 원 face를 엔진 체인에서 다시 넣지 않는다. 예를 들어
  // 휴먼명조 → HY신명조 치환 후 원 face가 남으면, HY신명조가 없는 macOS에서
  // legacy 휴먼명조를 선택해 한글이 .notdef로 그려지고 뒤의 fallback에 도달하지 않는다.
  const primaryAllowed = studioChain.some(name =>
    name.toLocaleLowerCase('en-US') === primary.toLocaleLowerCase('en-US'));
  const localFontsEnabled = getLocalFontState().stored;
  for (const name of incoming) {
    if (name === primary && !primaryAllowed) continue;
    // 감지 승인이 없으면 엔진의 설치 face 별칭으로 원본 로컬 글꼴이 우회되지 않게 한다.
    if (!localFontsEnabled && !studioChain.some(candidate =>
      candidate.toLocaleLowerCase('en-US') === name.toLocaleLowerCase('en-US'))) continue;
    push(name);
  }
  return prefix + formatCssFontFamilyList(completeFontFamilyList(merged, studioChain.slice(1)));
}

// [hwpx-cowork] 캔버스 글꼴 치환 기억(2026-10-31): ctx.font 를 칠 때마다(글자 조각마다 — 한 쪽에 수천 번) 대체 글꼴 사슬을 새로 셈하면,
// 호스트 글꼴로 바로 잡히지 않는 글꼴(새 문서의 함초롬바탕·돋움 등)은 글자 하나 칠 때마다 쪽을 다시 그리느라 수백 ms 가 걸렸다(14쪽 문서 실측
// 240~490ms → 셈 기억 뒤 수십 ms). 같은 글꼴 문자열·같은 글꼴 상태(설치 목록·호스트 글꼴·감지한 OS 글꼴 수)면 결과를 다시 쓴다
const substitutedCanvasFonts = new Map<string, string>();
let substitutedCanvasFontsKey = '';
function substituteCssFontFamilyCached(cssFont: string): string {
  const key = `${fontLookupStateKey()}|${getDetectedOSFonts().size}`;
  if (key !== substitutedCanvasFontsKey) { substitutedCanvasFonts.clear(); substitutedCanvasFontsKey = key; }
  let out = substitutedCanvasFonts.get(cssFont);
  if (out === undefined) {
    out = substituteCssFontFamily(cssFont);
    if (substitutedCanvasFonts.size >= 4000) substitutedCanvasFonts.clear();
    substitutedCanvasFonts.set(cssFont, out);
  }
  return out;
}

let canvasFontSubstitutionInstalled = false;

const canvasFontResolution = new CanvasFontResolutionScope(
  font => scopedHostCanvasFont(font) ?? substituteCssFontFamily(font),
);

function withCanvasFontResolution<T>(session: HostCanvasFontSession | null, operation: () => T): T {
  return withHostCanvasFonts(session, () => canvasFontResolution.run(operation));
}

function installCanvasFontSubstitution(): void {
  if (canvasFontSubstitutionInstalled) return;
  if (typeof CanvasRenderingContext2D === 'undefined') return;

  const proto = CanvasRenderingContext2D.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'font');
  if (!descriptor?.get || !descriptor.set || descriptor.configurable === false) return;
  rememberRawCanvasFontDescriptor(descriptor);

  Object.defineProperty(proto, 'font', {
    configurable: true,
    enumerable: descriptor.enumerable,
    get() {
      return descriptor.get!.call(this);
    },
    set(value: string) {
      descriptor.set!.call(this, canvasFontResolution.resolve(String(value)));
    },
  });
  canvasFontSubstitutionInstalled = true;
}

import { declaredOpenTypeProgram, prepareDeclaredFontPrograms, type DocumentFontSelectionPlan } from './declared-font-environment';
import { documentFontPreferences, applyDocumentFontPreferences } from './document-font-preferences.ts';

interface DocumentFontEnvironmentApi {
  getDocumentFontSelectionPlan(): string;
  buildFontEnvironmentFromAvailablePrograms(snapshot: string): string;
  setFontEnvironment(environment?: string): boolean;
}

// [hwpx-cowork] 실행 취소용 WASM 객체를 문서 이력 수명에 맞춰 해제한다.
export interface ParagraphHistory { free(): void }
export type MasterTextEntry = { section: number; master: number; paragraph: number; text: string };
interface PageSourceApi {
  getSourceFormat(): string;
  captureNoteShape(section: number, endnote: boolean): ParagraphHistory;
  swapNoteShape(history: ParagraphHistory): void;
  capturePageHide(section: number, paragraph: number): ParagraphHistory;
  swapPageHide(history: ParagraphHistory): void;
  getPageMasterText(page: number): string;
  replaceMasterText(section: number, master: number, paragraph: number, old: string, next: string): ParagraphHistory;
  swapMasterText(history: ParagraphHistory): void;
}

export interface BodyRangeHistory {
  isEmpty(): boolean;
  free(): void;
}
interface BodyRangeApi {
  applyBodyRangeFormat(section: number, paragraph: number, offset: number,
    endSection: number, endParagraph: number, endOffset: number, properties: string, page: number, paragraphFormat?: boolean): BodyRangeHistory;
  bodyRangeSourcePending?(): boolean;
  tryDeleteWholeBodySelection?(section: number, first: number, offset: number, last: number, until: number): number | undefined;
  swapBodyRangeFormat(history: BodyRangeHistory, page: number): void;
  // [hwpx-cowork] 2026-11-28 표 칸 범위(셀 블록) 서식 — 칸 번호 목록을 한 명령으로. 이력은 본문 범위와 같은 꼴.
  applyCellRangeFormat?(section: number, paragraph: number, control: number, cells: string,
    properties: string, page: number, paragraphFormat?: boolean): BodyRangeHistory;
}
export class WasmBridge {
  private doc: HwpDocument | null = null;
  supportsBodyRangeFormat(): boolean {
    return typeof (this.doc as unknown as Partial<BodyRangeApi> | null)?.applyBodyRangeFormat === 'function';
  }
  supportsCellRangeFormat(): boolean {
    return typeof (this.doc as unknown as Partial<BodyRangeApi> | null)?.applyCellRangeFormat === 'function';
  }
  /** [hwpx-cowork] 2026-11-28 셀 블록의 칸들에 서식 한 건 — 보이는 쪽 칸부터 적용하고 나머지는 쉬는 동안(엔진 `range_format::cells`). */
  applyCellRangeFormat(
    sec: number, ppi: number, ci: number, cells: number[], props: Record<string, unknown>, page: number, paragraph: boolean,
  ): BodyRangeHistory {
    return (this.doc as unknown as Required<BodyRangeApi>).applyCellRangeFormat(
      sec, ppi, ci, JSON.stringify(cells), JSON.stringify(props), page, paragraph,
    );
  }
  /** [hwpx-cowork] 2026-12-10 서식 단계 키(글자 크게·장평·자간·줄 간격·왼쪽 여백·들여쓰기를 모양마다 한 단계)를 받는 엔진인지. */
  supportsFormatSteps(): boolean {
    return typeof (this.doc as unknown as { supportsFormatSteps?: unknown } | null)?.supportsFormatSteps === 'function';
  }
  /** [hwpx-cowork] 2026-12-16 본문 문단 스타일을 범위 서식 한 건으로 받는 엔진인지(보이는 쪽 먼저, 나머지는 쉬는 동안). */
  supportsBodyRangeStyle(): boolean {
    return typeof (this.doc as unknown as { supportsBodyRangeStyle?: unknown } | null)?.supportsBodyRangeStyle === 'function';
  }
  supportsTypedBodyRangeFormat(): boolean {
    return typeof (this.doc as unknown as Partial<BodyRangeApi> | null)?.bodyRangeSourcePending === 'function';
  }
  applyBodyRangeFormat(
    start: DocumentPosition, end: DocumentPosition, props: Record<string, unknown>, page: number, paragraph?: boolean,
  ): BodyRangeHistory {
    return (this.doc as unknown as BodyRangeApi).applyBodyRangeFormat(
      start.sectionIndex, start.paragraphIndex, start.charOffset,
      end.sectionIndex, end.paragraphIndex, end.charOffset, JSON.stringify(props), page, paragraph,
    );
  }
  swapBodyRangeFormat(history: BodyRangeHistory, page: number): void {
    (this.doc as unknown as BodyRangeApi).swapBodyRangeFormat(history, page);
  }
  supportsPageSourceEdits(): boolean {
    return typeof (this.doc as unknown as Partial<PageSourceApi> | null)?.capturePageHide === 'function';
  }
  supportsNoteShapeHistory(): boolean {
    const api = this.doc as unknown as Partial<PageSourceApi> | null;
    return typeof api?.captureNoteShape === 'function' && api.getSourceFormat?.() === 'hwpx';
  }
  captureNoteShape(section: number, endnote: boolean): ParagraphHistory {
    return (this.doc as unknown as PageSourceApi).captureNoteShape(section, endnote);
  }
  swapNoteShape(history: ParagraphHistory): void {
    (this.doc as unknown as PageSourceApi).swapNoteShape(history);
  }
  capturePageHide(section: number, paragraph: number): ParagraphHistory {
    return (this.doc as unknown as PageSourceApi).capturePageHide(section, paragraph);
  }
  swapPageHide(history: ParagraphHistory): void {
    (this.doc as unknown as PageSourceApi).swapPageHide(history);
  }
  getPageMasterText(page: number): MasterTextEntry[] {
    return JSON.parse((this.doc as unknown as PageSourceApi).getPageMasterText(page));
  }
  replaceMasterText(entry: MasterTextEntry, next: string): ParagraphHistory {
    return (this.doc as unknown as PageSourceApi).replaceMasterText(
      entry.section, entry.master, entry.paragraph, entry.text, next,
    );
  }
  swapMasterText(history: ParagraphHistory): void {
    (this.doc as unknown as PageSourceApi).swapMasterText(history);
  }

  private canvasMetrics = new CanvasMetricSession();
  private readonly hostCanvasFonts = new HostCanvasFontSession(inspectFontSymbols);
  private readonly nativePuaFonts = new NativePuaFontSession();
  private readonly metafileFonts = new MetafileFontSession();
  private canvasFontGeneration = 0;

  private canvasMetricDocument(): CanvasMetricDocument | null {
    const doc = this.doc as unknown as Partial<CanvasMetricDocument> | null;
    return doc && ['collectCanvasMetricRequests', 'registerCanvasMetricReplies', 'selectCanvasMetrics', 'canvasMetricsActive', 'getCanvasPageLayerTree']
      .every(key => typeof doc[key as keyof CanvasMetricDocument] === 'function') ? doc as CanvasMetricDocument : null;
  }

  invalidateCanvasMetricFonts(): void {
    this.nativePuaFonts.clear(this.doc as unknown as NativePuaFontDocument | null);
    this.canvasFontGeneration += 1;
    this.invalidateCanvasMetrics();
  }

  get canvasMetricFontGeneration(): number { return this.canvasFontGeneration; }

  /** Discard suspect measurements without manufacturing an external font change. */
  invalidateCanvasMetrics(): void {
    this.canvasMetrics.invalidate();
    this.canvasMetricDocument()?.selectCanvasMetrics(false);
  }

  async prepareCanvasMetrics(backend: string, isCurrent: () => boolean = () => true): Promise<boolean> {
    const doc = this.doc;
    const documentGeneration = this._documentGeneration;
    const current = () => this.doc === doc && this._documentGeneration === documentGeneration && isCurrent();
    const metafileFontGeneration = this.canvasFontGeneration;
    if (!await this.metafileFonts.prepare(doc as unknown as MetafileFontDocument | null,
      metafileFontGeneration, () => current() && this.canvasFontGeneration === metafileFontGeneration)) return false;
    if (backend === 'canvas2d' && hasHostFontProvider()) {
      const generation = getHostFontState().generation;
      await prepareHostFontCatalog();
      if (!current() || generation !== getHostFontState().generation) return false;
      const records = this.withPortableMetrics(() => {
        const selected = new Map<string, LocalFontRecord>();
        for (let page = 0; page < this.pageCount; page++) {
          for (const record of collectHostFontRequests(this.getPageLayerTreeObject(page))) {
            selected.set(localFontFaceKey(record), record);
          }
        }
        for (const record of this.nativePuaFonts.records(doc as unknown as NativePuaFontDocument | null)) {
          selected.set(localFontFaceKey(record), record);
        }
        return [...selected.values()];
      });
      await this.hostCanvasFonts.prepare(records, doc, current);
      if (!current() || generation !== getHostFontState().generation) return false;
      const puaFontGeneration = this.canvasFontGeneration;
      if (!await this.nativePuaFonts.prepare(doc as unknown as NativePuaFontDocument | null,
        puaFontGeneration, record => this.hostCanvasFonts.isPrepared(record),
        () => current() && this.canvasFontGeneration === puaFontGeneration)) return false;
    } else {
      this.hostCanvasFonts.reset();
      this.nativePuaFonts.clear(doc as unknown as NativePuaFontDocument | null);
      if (backend === 'canvas2d') {
        const otfDoc = doc as unknown as NativePuaFontDocument | null;
        otfDoc?.prepareNativeOtfFonts?.(raw => {
          const request = JSON.parse(raw) as {family: string; source_ttf?: boolean};
          return declaredOpenTypeProgram(request.family, Boolean(request.source_ttf));
        });
      }
    }
    const metricDoc = this.canvasMetricDocument();
    if (!metricDoc || !current()) return false;
    return this.canvasMetrics.prepare(metricDoc,
      { document: this._documentGeneration, fonts: this.canvasFontGeneration }, backend,
      current, () => document.fonts.ready, () => {
        const context = document.createElement('canvas').getContext('2d');
        return context ? this.hostCanvasFonts.measurementContext(context) : null;
      });
  }

  releaseCanvasFontResources(): void {
    this.hostCanvasFonts.reset();
    this.invalidateCanvasMetrics();
  }

  getHostCanvasFontDiagnostics(): { loaded: number; pending: number; failed: number } {
    return this.hostCanvasFonts.diagnostics();
  }

  /** CanvasKit의 일반 텍스트도 현재 문서의 공통 기본 윤곽 처리를 소비한다. */
  prepareOrdinaryTextFont(data: ArrayBuffer, faceIndex = 0): ArrayBuffer | null {
    return ordinaryTextFontFaceData(data, faceIndex, this.doc as OrdinaryTextFontSource | null);
  }

  withPortableMetrics<T>(operation: () => T): T {
    return withCanvasFontResolution(null, () => withPortableMetrics(this.canvasMetricDocument(), operation));
  }
  private initialized = false;
  private _fileName = 'document.hwp';
  private _currentFileHandle: FileSystemFileHandleLike | null = null;
  /** 현재 backing copy의 보호 의도만 보관한다. 암호 문자열은 보관하지 않는다. */
  private _recoveryCipher: RecoveryCipher | null = null;
  onRecoveryProtectionChanged?: () => void;
  private _pdfImport: Record<string, unknown> | null = null;
  private _requiresPasswordForSave = false;
  private _documentDigest: string | null = null;
  /** 같은 바이트를 다시 열어도 구분되는 문서 인스턴스 세대. */
  private _documentGeneration = 0;
  private automaticFontEnvironment: { generation: number; id: string } | null = null;
  private automaticFontPrograms: { generation: number; fingerprint: string } | null = null;
  private automaticFontRequest = 0;
  private readonly layerResourceStore = new LayerResourceStore();
  /** 개발 진단에서만 읽는 wasm 선형 메모리. 일반 wasm-glue에는 없을 수 있다. */
  private wasmLinearMemory: WebAssembly.Memory | null = null;
  /** [#3313] 외부 연결 그림 비동기 주입 완료 훅 — 주입 성공(>0)시에만 호출된다.
   * 첫 렌더 이후에 fetch 가 끝나면 뷰가 재갱신 없이는 이미지를 표시하지 못하므로,
   * main 쪽에서 뷰 갱신을 배선한다 (dirty 마킹 없는 뷰 전용 경로여야 함). */
  onExternalImagesInjected?: (injected: number) => void;
  /** 문서 로드·새 문서·저장 이름 확정 후 알림. 메인 창만 제목 갱신을 구독한다. */
  onFileNameChanged?: (fileName: string) => void;

  async initialize(): Promise<void> {
    if (this.initialized) return;
    installCanvasFontSubstitution();
    this.installMeasureTextWidth();
    // @wasm path alias는 개발 glue를 가리킬 수 있어 init 반환값을 unknown으로 추론한다.
    // wasm-bindgen의 InitOutput memory만 선택적으로 읽고, 개발 glue의 memory 부재는 허용한다.
    const wasmModule = await this.initKeepingModule() as { memory?: WebAssembly.Memory };
    this.wasmLinearMemory = wasmModule.memory ?? null;
    this.initialized = true;
    console.log(`[WasmBridge] WASM 초기화 완료 (rhwp ${version()})`);
  }

  /**
   * WASM 모듈 export namespace를 내부 런타임에 빌려준다.
   *
   * 문서 핸들처럼 소유권을 넘기지 않는다. 개발 전용 렌더 런타임만 이 값을 받아 feature export
   * 존재 여부를 확인하며, 소켓·감시자·재도색 수명은 `main.ts`가 소유한다 (#4636, #4641).
   */
  getWasmModuleExports(): object {
    return wasmExports;
  }

  /**
   * 현재 wasm 선형 메모리 크기(byte). glue가 이를 노출하지 않으면 `null` 이다.
   * 개발 전용 패치 세션 경고에만 쓰며, 수명/용량 판정의 기준으로 사용하지 않는다.
   */
  getWasmLinearMemoryBytes(): number | null {
    return this.wasmLinearMemory?.buffer.byteLength ?? null;
  }

  /** WASM 렌더러가 호출하는 텍스트 폭 측정 함수를 등록한다 */
  private installMeasureTextWidth(): void {
    if ((globalThis as Record<string, unknown>).measureTextWidth) return;
    let ctx: CanvasRenderingContext2D | null = null;
    let lastFont = '';
    (globalThis as Record<string, unknown>).measureTextWidth = (font: string, text: string): number => {
      if (!ctx) {
        ctx = document.createElement('canvas').getContext('2d');
      }
      const resolved = scopedHostCanvasFont(font) ?? (canvasFontSubstitutionInstalled ? font : substituteCssFontFamilyCached(font));   // [hwpx-cowork] 기억
      if (resolved !== lastFont) {
        ctx!.font = resolved;
        lastFont = resolved;
      }
      return ctx!.measureText(text).width;
    };
  }

  /**
   * 문서 IR만 해제한다. WASM 모듈 초기화 상태는 유지한다.
   * 비교 상세 창 등 보조 WasmBridge 인스턴스에서 반복 로드 시 메모리 누수를 줄이기 위해 사용한다.
   */
  releaseDocument(): void {
    this._documentGeneration += 1;
    this.releaseCanvasFontResources();
    this.clearLayerResourceCache();
    if (this.doc) {
      try {
        this.doc.free();
      } catch {
        /* noop */
      }
      this.doc = null;
    }
    this._currentFileHandle = null;
    this.setRecoveryCipher(null);
    this._pdfImport = null;
    this._requiresPasswordForSave = false;
    this._documentDigest = null;
  }

  private loadDocumentAtomically(
    data: Uint8Array,
    fileName: string | undefined,
    requiresPasswordForSave: boolean,
    createDocument: () => HwpDocument,
    validate?: (document: HwpDocument) => void,
    prepared?: { digest: string },
  ): void {
    const nextFileName = fileName ?? 'document.hwp';
    const nextDocumentDigest = prepared?.digest ?? `blake3:${bytesToHex(blake3(data))}`;
    let nextDoc: HwpDocument | null = null;

    try {
      nextDoc = createDocument();
      if (!prepared && !requiresPasswordForSave) this.trackLayoutWorker(nextDoc, data);
      if (!prepared) nextDoc.convertToEditable();
      validate?.(nextDoc);
      if (!prepared) this.ensureParagraphStableIdsFor(nextDoc);
      nextDoc.setFileName(nextFileName);

    } catch (error) {
      if (nextDoc && !prepared) {
        try { nextDoc.free(); } catch { /* candidate cleanup */ }
      }
      throw error;
    }
    // Candidate preparation ends before this commit. Observers and cleanup may
    // fail, but cannot return ownership of an already published document.
    const previousDoc = this.doc;
    this.doc = nextDoc;
    this.applyTypesetTailDeferral();
    this._fileName = nextFileName;
    this._currentFileHandle = null;
    const previousCipher = this._recoveryCipher;
    this._recoveryCipher = null;
    this._pdfImport = null;
    this._requiresPasswordForSave = requiresPasswordForSave;
    this._documentDigest = nextDocumentDigest;
    this._documentGeneration += 1;
    const notify = (work: () => void) => {
      try { work(); } catch (error) { console.warn('[WasmBridge] 문서 교체 후 정리/알림 실패', error); }
    };
    notify(() => previousCipher?.dispose());
    notify(() => this.releaseCanvasFontResources());
    notify(() => this.clearLayerResourceCache());
    if (previousDoc) notify(() => previousDoc.free());
    if (previousCipher) notify(() => this.onRecoveryProtectionChanged?.());
    notify(() => this.onFileNameChanged?.(this._fileName));
    void this.populateExternalImagesFromDevServer();
  }

  loadDocument(data: Uint8Array, fileName?: string): DocumentInfo {
    // PDF는 환경 설정의 가져오기 배치를 따른다. 다른 형식과 기본 배치는 같은 생성자를 쓴다.
    const layout = userSettings.getPdfImportLayout();
    this.loadDocumentAtomically(
      data,
      fileName,
      false,
      () => createDocumentForBytes(HwpDocument, data, layout),
    );
    return this.getDocumentInfo();
  }

  hasPdfImportCapability(): boolean {
    return hasPdfImportCapability(HwpDocument);
  }

  classifyHyperlinkDestination(uri: string): import('./link-navigation').LinkDestination | null {
    const destination = JSON.parse(HwpDocument.classifyHyperlinkDestination(uri));
    return destination.kind ? destination : null;
  }

  getPdfImportPolicy(options: object = {}): import('./pdf-open').PdfImportPolicy {
    return JSON.parse(HwpDocument.getPdfImportPolicyWithOptions(options));
  }

  async loadImportedPdf(result: import('./pdf-open').PreparedPdfDocument, fileName: string,
    signal = new AbortController().signal, generation = this.documentGeneration): Promise<DocumentInfo> {
    await publishPreparedPdf(result, signal, () => generation === this.documentGeneration, {
      create: timeout => {
        const api = (wasmExports as unknown as { PdfEditorReopen: {
          open(data: Uint8Array, options: object, maximum: number, remaining: number, timeout: number):
            { takeDocument(): HwpDocument; free(): void } } }).PdfEditorReopen;
        if (!api) throw new Error('PDF_IMPORT_DISABLED: 편집 문서 재열기 API가 없습니다.');
        const owner = api.open(result.editable, JSON.parse(result.reopen.options),
          result.reopen.inputBytes, result.reopen.decodedBytes, timeout);
        try { return owner.takeDocument(); } finally { owner.free(); }
      },
      prepare: document => {
        document.convertToEditable();
        if (document.pageCount() !== result.pageCount) throw new Error('PDF_REOPEN_PAGE_COUNT: 편집 문서의 쪽수가 일치하지 않습니다.');
        this.ensureParagraphStableIdsFor(document);
        document.setFileName(fileName);
      },
      publish: (document, digest) => {
        this.loadDocumentAtomically(result.input, fileName, false, () => document, undefined, { digest });
        this._pdfImport = result.diagnostics;
      },
      destroy: document => document.free(),
    });
    return this.getDocumentInfo();
  }

  getPdfImportDiagnostics(): Record<string, unknown> | null {
    if (this._pdfImport) return this._pdfImport;
    const api = this.doc as unknown as { getPdfImportDiagnostics?: () => string } | null;
    return api?.getPdfImportDiagnostics ? JSON.parse(api.getPdfImportDiagnostics()) : null;
  }

  loadDocumentWithPassword(data: Uint8Array, password: string, fileName?: string): void {
    this.loadDocumentAtomically(
      data,
      fileName,
      true,
      () => HwpDocument.openWithPassword(data, password),
    );
  }

  /** [Task #741 후속] 외부 file path 그림 영역 영역 dev 서버 영역 영역 fetch + inject. */
  private async populateExternalImagesFromDevServer(): Promise<void> {
    if (!this.doc) return;
    // [#3348] /samples/ fetch는 vite dev 서버 전용(server.fs.allow). 프로덕션 빌드
    // (Pages·확장)에는 경로가 없어 실패 로그만 쌓이므로 dev 외에는 시도하지 않는다.
    // 프로덕션 사이드카 공급 UX는 #3313 잔여 범위.
    if (!import.meta.env.DEV) return;
    try {
      const basenamesJson = this.doc.getExternalImageBasenames();
      const basenames: string[] = JSON.parse(basenamesJson);
      if (basenames.length === 0) return;
      console.log(`[WasmBridge] 외부 image 영역 영역 ${basenames.length}개 영역 영역 fetch 시도`);
      let totalInjected = 0;
      for (const name of basenames) {
        try {
          const url = `/samples/${name}`;
          const res = await fetch(url);
          if (!res.ok) {
            console.warn(`[WasmBridge] 외부 image 영역 영역 영역 fetch 실패: ${url} (status=${res.status})`);
            continue;
          }
          const buf = await res.arrayBuffer();
          // [Task #741 후속] OS 절대 경로 영역 영역 X-File-Path header 영역 영역 영역 → dialog
          // 영역 영역 한컴 viewer 정합 (resolved local path 영역 영역).
          const filePathHeader = res.headers.get('X-File-Path');
          const displayPath = filePathHeader ? decodeURI(filePathHeader) : '';
          const injected = this.doc.injectExternalImage(name, new Uint8Array(buf), displayPath);
          totalInjected += injected;
          console.log(`[WasmBridge] 외부 image inject: ${name} → ${displayPath || url} (${buf.byteLength} bytes, ${injected} 영역)`);
        } catch (e) {
          console.warn(`[WasmBridge] 외부 image 영역 영역 영역: ${name}`, e);
        }
      }
      // [#3313] 주입은 첫 렌더 이후에 끝나므로, 주입이 있었으면 뷰 갱신 훅을 호출한다.
      // 훅 없이는 페이지 트리 캐시만 무효화되고 화면은 재요청 전까지 이전 프레임을 유지한다.
      if (totalInjected > 0) {
        this.onExternalImagesInjected?.(totalInjected);
      }
    } catch (e) {
      console.warn('[WasmBridge] populateExternalImagesFromDevServer 실패', e);
    }
  }

  /** 메인 뷰에 문서가 올라와 있는지(비교 보조 WasmBridge 등과 구분). */
  hasLoadedDocument(): boolean {
    return this.doc != null;
  }

  createNewDocument(): DocumentInfo {
    if (!this.doc) {
      // 아직 WASM 객체가 없으면 더미로 생성 (createEmpty → 즉시 교체)
      this.doc = HwpDocument.createEmpty();
      this.trackLayoutWorker(this.doc, null);
    }
    const info: DocumentInfo = JSON.parse(this.doc.createBlankDocument());
    this.applyTypesetTailDeferral();
    this.ensureParagraphStableIds();
    this._fileName = '새 문서.hwp';
    this._currentFileHandle = null;
    this.setRecoveryCipher(null);
    this._pdfImport = null;
    this._requiresPasswordForSave = false;
    this.doc.setFileName(this._fileName);
    try {
      this._documentDigest = `blake3:${bytesToHex(blake3(this.doc.exportHwp()))}`;
    } catch {
      this._documentDigest = null;
    }
    this._documentGeneration += 1;
    this.releaseCanvasFontResources();
    this.clearLayerResourceCache();
    console.log(`[WasmBridge] 새 문서 생성: ${info.pageCount}페이지`);
    this.onFileNameChanged?.(this._fileName);
    return info;
  }

  get fileName(): string {
    return this._fileName;
  }

  get documentDigest(): string | null {
    return this._documentDigest;
  }

  get documentGeneration(): number {
    return this._documentGeneration;
  }

  /**
   * 플러그인 차용용 문서 핸들.
   *
   * **소유권을 넘기는 것이 아니다** — `free()` 는 이 클래스만 부른다. 빌린 쪽은 매 사용마다
   * `documentGeneration` 과 함께 유효성을 확인해야 한다. 문서가 교체·해제되면 세대가 올라가고
   * 이전에 빌린 핸들은 그 순간 무효다(해제된 핸들 호출은 방어적 코드를 거치면 예외가 아니라
   * 조용한 오답이 된다).
   *
   * 이 접근자 외의 경로로 문서를 넘기지 않는다. 문서를 바꾸는 일은 `PluginHost.transaction`
   * 경유여야 하고, 그래야 undo 계약이 선다.
   */
  borrowDocumentHandle(): HwpDocument | null {
    return this.doc;
  }

  set fileName(name: string) {
    this.doc?.setFileName(name);
    this._fileName = name;
    this.onFileNameChanged?.(name);
  }

  get currentFileHandle(): FileSystemFileHandleLike | null {
    return this._currentFileHandle;
  }

  set currentFileHandle(handle: FileSystemFileHandleLike | null) {
    this._currentFileHandle = handle;
  }

  get requiresPasswordForSave(): boolean {
    return this._requiresPasswordForSave;
  }

  set requiresPasswordForSave(value: boolean) {
    const changed = this._requiresPasswordForSave !== value;
    this._requiresPasswordForSave = value;
    if (!value) this.setRecoveryCipher(null);
    if (changed) this.onRecoveryProtectionChanged?.();
  }

  get recoveryCipher(): RecoveryCipher | null { return this._recoveryCipher; }
  setRecoveryCipher(cipher: RecoveryCipher | null): void {
    if (this._recoveryCipher === cipher) return;
    this._recoveryCipher?.dispose();
    this._recoveryCipher = cipher;
    this.onRecoveryProtectionChanged?.();
  }


  get isNewDocument(): boolean {
    return this._fileName === '새 문서.hwp';
  }

  /**
   * [#4180] 바이트 생산 직전 호출되는 훅 — 저장 시점 캐럿 스탬핑용 (main.ts 가 등록).
   * 편집별 스탬핑은 "마지막 본문 편집 위치"를 남겨 열기 캐럿이 엉뚱한 페이지로
   * 복원됐다. 저장/autosave/비교/히스토리 등 모든 export 경로가 이 브리지 메서드를
   * 지나므로 여기가 단일 지점이다.
   */
  onBeforeExport: (() => void) | null = null;
  // [hwpx-cowork] 호스트 비동기 저장에서 현재 쪽 밖의 조판을 이벤트 루프에 양보한다.
  // [hwpx-cowork] 2026-12-27 저장에는 조판이 필요 없다 — 엔진이 미뤄 둔 서식만 원문에 적고 사본을 만든다. 호스트 저장 작업자가 부르는 자리만 남긴다(하는 일 없음).
  prepareAsyncExport?: (pause?: () => Promise<void>) => Promise<void>;

  // [hwpx-cowork] 구버전 엔진과 짧은 문서는 동기 XML writer를 사용할 수 있다.
  beginHwpxSave() {
    type Save = { step(units: number): boolean; finish(): Uint8Array; free(): void };
    const doc = this.doc as unknown as { beginHwpxSave?: () => Save | undefined } | null;
    if (!doc?.beginHwpxSave) return null;
    this.onBeforeExport?.();
    return doc.beginHwpxSave() ?? null;
  }

  exportHwp(): Uint8Array {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.onBeforeExport?.();
    return this.doc.exportHwp();
  }

  /**
   * 명시적 저장용 HWP artifact. 바이트와 content-loss 보고서는 같은 WASM 결과에 속한다.
   * byte-only `exportHwp()`는 autosave/embed/history/compare/hwpctl/digest 호환 표면이며
   * 보고서를 전달하지 않는다.
   */
  exportHwpWithReport(): DocumentExportArtifact {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.onBeforeExport?.();
    const exportFn = (this.doc as unknown as Partial<ReportedWasmDocument>).exportHwpWithReport;
    if (typeof exportFn !== 'function') {
      throw new Error('현재 WASM 빌드는 HWP 내용 손실 보고를 지원하지 않습니다');
    }
    return runReportedExport(
      () => exportFn.call(this.doc) as WasmDocumentExport,
    );
  }

  exportHwpWithPassword(password: string): Uint8Array {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.onBeforeExport?.();
    return this.doc.exportHwpWithPassword(password);
  }

  exportHwpWithPasswordAndReport(password: string): DocumentExportArtifact {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.onBeforeExport?.();
    const exportFn = (this.doc as unknown as Partial<ReportedWasmDocument>)
      .exportHwpWithPasswordAndReport;
    if (typeof exportFn !== 'function') {
      throw new Error('현재 WASM 빌드는 비밀번호 HWP 내용 손실 보고를 지원하지 않습니다');
    }
    return runReportedExport(
      () => exportFn.call(this.doc, password) as WasmDocumentExport,
    );
  }

  exportHwpx(): Uint8Array {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.onBeforeExport?.();
    return this.doc.exportHwpx();
  }

  /** 명시적 저장용 HWPX artifact. byte-only 보조 소비자와 의도적으로 분리한다. */
  exportHwpxWithReport(): DocumentExportArtifact {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.onBeforeExport?.();
    const exportFn = (this.doc as unknown as Partial<ReportedWasmDocument>).exportHwpxWithReport;
    if (typeof exportFn !== 'function') {
      throw new Error('현재 WASM 빌드는 HWPX 내용 손실 보고를 지원하지 않습니다');
    }
    return runReportedExport(
      () => exportFn.call(this.doc) as WasmDocumentExport,
    );
  }

  exportHwpxWithPassword(password: string): Uint8Array {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.exportHwpxWithPassword(password);
  }

  exportHwpxWithPasswordAndReport(password: string): DocumentExportArtifact {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.onBeforeExport?.();
    const exportFn = (this.doc as unknown as Partial<ReportedWasmDocument>)
      .exportHwpxWithPasswordAndReport;
    if (typeof exportFn !== 'function') {
      throw new Error('현재 WASM 빌드는 비밀번호 HWPX 내용 손실 보고를 지원하지 않습니다');
    }
    return runReportedExport(
      () => exportFn.call(this.doc, password) as WasmDocumentExport,
    );
  }

  /** HML로 저장 (보존 불가 요소가 있으면 던진다). 현재 WASM 빌드가 지원하지 않으면 던진다. */
  exportHml(): Uint8Array {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const exportFn = (this.doc as any).exportHml?.bind(this.doc);
    if (!exportFn) throw new Error('현재 WASM 빌드는 HML 저장을 지원하지 않습니다');
    return exportFn();
  }

  hasHmlExportCapability(): boolean {
    return typeof (this.doc as any)?.exportHml === 'function';
  }

  getHmlSaveState(): HmlSaveState {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const raw = (this.doc as any).getHmlSaveState?.();
    if (typeof raw !== 'string') throw new Error('HML 저장 정보를 확인할 수 없습니다');
    const saveState = parseHmlSaveState(JSON.parse(raw));
    if (!saveState) throw new Error('HML 저장 정보를 확인할 수 없습니다');
    return saveState;
  }

  /** HWP 직렬화 + 자기 재로드 검증 메타데이터를 JSON 문자열로 반환 (#178). */
  exportHwpVerify(): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.exportHwpVerify();
  }

  getSourceFormat(): string {
    return this._pdfImport ? 'pdf' : this.doc?.getSourceFormat?.() ?? 'hwp';
  }

  getHmlOpenMetadata(): HmlOpenMetadata | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const raw = (this.doc as any).getHmlOpenMetadata?.();
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const saveState = normalizeHmlSaveState(parsed);
      if (!saveState) return null;
      return {
        ...(parsed as HmlOpenMetadata),
        hmlSavable: saveState.hmlSavable,
        saveBlockers: saveState.saveBlockers,
        warnings: Array.isArray((parsed as HmlOpenMetadata).warnings)
          ? (parsed as HmlOpenMetadata).warnings
          : [],
      };
    } catch {
      return null;
    }
  }

  /** HWPX 비표준 감지 경고 조회 (#177). */
  getValidationWarnings(): ValidationReport {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const raw = (this.doc as any).getValidationWarnings?.();
    if (!raw) return { count: 0, summary: {}, warnings: [] };
    try {
      return JSON.parse(raw);
    } catch {
      return { count: 0, summary: {}, warnings: [] };
    }
  }

  /** 사용자 명시 요청에 의한 lineseg reflow (#177). 반환: reflow된 문단 수. */
  reflowLinesegs(): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).reflowLinesegs?.() ?? 0;
  }

  get pageCount(): number {
    return this.doc?.pageCount() ?? 0;
  }

  getFontDecisionTrace(page: number, maxCharacters: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const query = (this.doc as unknown as Partial<FontDecisionTraceWasmDocument>)
      .getFontDecisionTrace;
    if (typeof query !== 'function') {
      throw new Error('현재 WASM 빌드는 font decision trace를 지원하지 않습니다');
    }
    return query.call(this.doc, page, JSON.stringify({ maxCharacters }));
  }

  beginDeferredPagination(fragmentBudget = 1): DeferredPaginationResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { beginDeferredPagination?: (budget: number) => string };
    if (typeof d.beginDeferredPagination !== 'function') {
      return {
        ok: true,
        status: 'fallback',
        revision: 0,
        fragmentsProcessed: 0,
        pageCount: this.pageCount,
      };
    }
    return JSON.parse(d.beginDeferredPagination(Math.max(1, Math.trunc(fragmentBudget))));
  }

  stepDeferredPagination(fragmentBudget = 1): DeferredPaginationResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { stepDeferredPagination?: (budget: number) => string };
    if (typeof d.stepDeferredPagination !== 'function') {
      return {
        ok: true,
        status: 'fallback',
        revision: 0,
        fragmentsProcessed: 0,
        pageCount: this.pageCount,
      };
    }
    return JSON.parse(d.stepDeferredPagination(Math.max(1, Math.trunc(fragmentBudget))));
  }

  cancelDeferredPagination(): boolean {
    if (!this.doc) return false;
    const d = this.doc as unknown as { cancelDeferredPagination?: () => boolean };
    return typeof d.cancelDeferredPagination === 'function'
      ? d.cancelDeferredPagination()
      : false;
  }

  // [hwpx-cowork] 2026-11-20 뒤쪽 미루기(엔진 `document_core::typeset_tail`) — 편집 화면(InputHandler)이 켠다.
  // 켜면 편집의 쪽 나눔이 편집한 쪽 근처까지만 하고, 남은 작업을 stepTypesetTail 로 쉬는 동안 잇는다.
  // 새 문서마다 다시 건다. 엔진이 낡아 API 가 없으면 아무 일도 하지 않는다(늘 끝까지 바로 조판).
  private _typesetTailDeferral = false;

  setTypesetTailDeferral(enabled: boolean): void {
    this._typesetTailDeferral = enabled;
    this.applyTypesetTailDeferral();
  }

  private applyTypesetTailDeferral(): void {
    const d = this.doc as unknown as { setTypesetTailDeferral?: (enabled: boolean) => void } | null;
    if (d && typeof d.setTypesetTailDeferral === 'function') d.setTypesetTailDeferral(this._typesetTailDeferral);
  }

  // [hwpx-cowork] 2026-12-22 조판 작업자: 편집 화면의 문서만 켠다(비교 창·보조 인스턴스는 켜지 않는다).
  // 문서 핸들이 바뀌는 호출을 감싸므로 문서를 만든 바로 뒤에 붙인다. 바이트로 다시 열 수 없는 문서(암호·PDF)는 붙이지 않는다.
  private compiledEngine: WebAssembly.Module | undefined;

  /** glue 는 컴파일한 모듈을 내주지 않는다 — 초기화하는 동안만 표준 함수를 거쳐 받아 둔다(작업자와 함께 쓴다). */
  private async initKeepingModule(): Promise<unknown> {
    const { instantiate, instantiateStreaming } = WebAssembly;
    const keep = <T>(result: T): T => {
      this.compiledEngine ??= (result as { module?: WebAssembly.Module }).module;
      return result;
    };
    try {
      WebAssembly.instantiate = ((...args: Parameters<typeof instantiate>) => instantiate(...args).then(keep)) as typeof instantiate;
      if (instantiateStreaming) {
        WebAssembly.instantiateStreaming = (...args) => instantiateStreaming.call(WebAssembly, ...args).then(keep);
      }
      return await init();
    } finally {
      WebAssembly.instantiate = instantiate;
      if (instantiateStreaming) WebAssembly.instantiateStreaming = instantiateStreaming;
    }
  }

  private layoutWorkerFactory: (() => LayoutWorkerPort) | null = null;
  private readonly layoutWorkers = new WeakMap<object, LayoutWorkerClient>();

  enableLayoutWorker(): void {
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    if (typeof Worker !== 'function' || (memory !== undefined && memory < 4)
      || /Android|iPhone|iPad|iPod|Mobile/.test(navigator.userAgent)) return;
    this.layoutWorkerFactory = () =>
      new Worker(new URL('./layout-worker.ts', import.meta.url), { type: 'module' }) as unknown as LayoutWorkerPort;
  }

  private trackLayoutWorker(doc: HwpDocument, data: Uint8Array | null): void {
    if (!this.layoutWorkerFactory || (data && isPdfBytes(data))) return;
    const state = (doc as unknown as { progressiveOpenState?: () => string }).progressiveOpenState?.();
    const progressive = !!state && JSON.parse(state).state === 'pending';
    const opening: DocumentOpening = !data ? { method: 'createEmpty', args: [] }
      : progressive ? { method: 'openProgressive', args: [data, 2] } : { method: 'new', args: [data] };
    this.layoutWorkers.set(doc, new LayoutWorkerClient(
      doc as unknown as ConstructorParameters<typeof LayoutWorkerClient>[0], opening, this.layoutWorkerFactory,
      { module: () => this.compiledEngine }));
  }

  /** 진단용: 작업자가 넘긴 조판 수와 꺼진 까닭. */
  layoutWorkerStats(): Record<string, unknown> | null {
    const client = this.doc && this.layoutWorkers.get(this.doc);
    const engine = this.doc as unknown as { layoutPackageStats?: () => string } | null;
    return client ? { ...client.stats, ...JSON.parse(engine?.layoutPackageStats?.() ?? '{}') } : null;
  }

  interactiveLayoutPending(): boolean {
    const doc = this.doc as unknown as { interactiveLayoutPending?: () => boolean } | null;
    return doc?.interactiveLayoutPending?.() ?? false;
  }

  /** [hwpx-cowork] 2026-12-28 남은 일이 뒤쪽 조판뿐인가. 옛 엔진(함수 없음)이면 false — 종전대로 밀린 쪽 나눔을 끝낸다. */
  onlyTypesetTailPending(): boolean {
    const doc = this.doc as unknown as { onlyTypesetTailPending?: () => boolean } | null;
    return doc?.onlyTypesetTailPending?.() ?? false;
  }

  typesetTailPending(): boolean {
    const d = this.doc as unknown as { typesetTailPending?: () => boolean } | null;
    return !!d && typeof d.typesetTailPending === 'function' && d.typesetTailPending();
  }

  /** 남은 뒤쪽 조판을 budgetMs 동안 잇는다. status complete = 쪽 나눔이 바뀌었다. */
  stepTypesetTail(budgetMs: number): DeferredPaginationResult {
    const d = this.doc as unknown as { stepTypesetTail?: (budgetMs: number) => string } | null;
    if (!d || typeof d.stepTypesetTail !== 'function') {
      return { ok: true, status: 'none', revision: 0, fragmentsProcessed: 0, pageCount: this.pageCount };
    }
    // [hwpx-cowork] 2026-12-22 별도 작업자가 짜고 있으면 기다린다. 받은 조판은 이 걸음들이 확인하며 넣는다.
    const worker = this.doc ? this.layoutWorkers.get(this.doc) : undefined;
    const turn = worker?.poll() ?? 'self';
    if (turn === 'wait') {
      return { ok: true, status: 'pending', revision: 0, fragmentsProcessed: 0, pageCount: this.pageCount, retryAfterMs: 16 };
    }
    const result = JSON.parse(d.stepTypesetTail(Math.max(0, budgetMs))) as { status: DeferredPaginationStatus; pageCount: number };
    if (turn === 'take' && result.status !== 'pending') worker?.settled();
    return { ok: true, status: result.status, revision: 0, fragmentsProcessed: 0, pageCount: result.pageCount };
  }

  flushTypesetTail(): DeferredPaginationResult {
    const d = this.doc as unknown as { flushTypesetTail?: () => string } | null;
    if (!d || typeof d.flushTypesetTail !== 'function') {
      return { ok: true, status: 'none', revision: 0, fragmentsProcessed: 0, pageCount: this.pageCount };
    }
    const worker = this.doc ? this.layoutWorkers.get(this.doc) : undefined;
    worker?.takeOver();
    const result = JSON.parse(d.flushTypesetTail()) as { status: DeferredPaginationStatus; pageCount: number };
    worker?.settled();
    return { ok: true, status: result.status, revision: 0, fragmentsProcessed: 0, pageCount: result.pageCount };
  }

  flushDeferredPagination(): DeferredPaginationResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { flushDeferredPagination?: () => string };
    if (typeof d.flushDeferredPagination !== 'function') {
      return {
        ok: true,
        status: 'fallback',
        revision: 0,
        fragmentsProcessed: 0,
        pageCount: this.pageCount,
      };
    }
    return JSON.parse(d.flushDeferredPagination());
  }

  /**
   * 여러 뮤테이션을 한 번의 재페이지네이션으로 묶는다 (#4118).
   *
   * begin_batch~end_batch 사이의 뮤테이터는 파생 재계산을 end_batch 의 paginate()
   * 1회로 미루므로, 셀 블록 전체 적용처럼 셀 수만큼 뮤테이터를 호출하는 경로의
   * O(n²) 재조판을 O(n) 으로 만든다. fn 도중 예외가 나도 batch 가 새지 않게
   * finally 에서 닫는다. pkg 가 낡아 beginBatch 가 없으면 묶음 없이 실행한다 —
   * 결과는 동일하고 느릴 뿐이다.
   */
  runInBatch<T>(fn: () => T): T {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { beginBatch?: () => string; endBatch?: () => string };
    const batchable = typeof d.beginBatch === 'function' && typeof d.endBatch === 'function';
    if (!batchable) {
      return fn();
    }
    this.doc.beginBatch();
    try {
      return fn();
    } finally {
      this.doc.endBatch();
    }
  }

  getSectionCount(): number {
    return this.doc?.getSectionCount() ?? 0;
  }

  getPageInfo(pageNum: number): PageInfo {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getPageInfo(pageNum));
  }

  /** [hwpx-cowork] 편집 뒤 가상 스크롤에 필요한 연속 용지 크기. 이전 WASM은 개별 조회한다. */
  getPageSizeRuns(): string | undefined {
    return (this.doc as { getPageSizeRuns?: () => string } | null)?.getPageSizeRuns?.();
  }

  refreshLayout(): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    try {
      (this.doc as any).refreshLayout?.();
    } catch (e) {
      console.warn('[WasmBridge] refreshLayout failed:', e);
    }
  }

  /** 기본 브라우저의 실제 local 프로그램을 측정·paint의 같은 환경으로 선택한다. */
  async prepareDeclaredFontEnvironment(backend = 'canvas2d'): Promise<boolean> {
    const doc = this.doc;
    // CanvasKit/host는 CSS local() 프로그램을 소비하지 않으므로 이 증명으로 선택하지 않는다.
    if (!doc || backend !== 'canvas2d' || hasHostFontProvider()) return false;
    const api = doc as unknown as Partial<DocumentFontEnvironmentApi>;
    if (typeof api.getDocumentFontSelectionPlan !== 'function'
      || typeof api.buildFontEnvironmentFromAvailablePrograms !== 'function'
      || typeof api.setFontEnvironment !== 'function') return false;
    const generation = this._documentGeneration;
    const request = ++this.automaticFontRequest;
    const current = () => this.doc === doc && this._documentGeneration === generation
      && this.automaticFontRequest === request;
    const plan = JSON.parse(api.getDocumentFontSelectionPlan()) as DocumentFontSelectionPlan;
    // 사용자 명시 환경을 자동 선택으로 덮어쓰지 않는다.
    const owned = this.automaticFontEnvironment?.generation === generation
      ? this.automaticFontEnvironment.id : null;
    if (plan.environmentId !== null && plan.environmentId !== owned) return false;
    const programs = await prepareDeclaredFontPrograms(plan, current, inspectFontSymbols);
    if (!current()) return false;
    const preferences = documentFontPreferences(this._documentDigest);
    const preferredPrograms = Object.keys(preferences).length
      ? await prepareDeclaredFontPrograms({ environmentId: null,
        requests: [...new Set(Object.values(preferences))].map(target => ({ source: target, primary: [target], substitute: [] })),
      }, current, inspectFontSymbols) : { programs: [] };
    if (!current()) return false;
    try {
      const latest = JSON.parse(api.getDocumentFontSelectionPlan()) as DocumentFontSelectionPlan;
      if (latest.environmentId !== plan.environmentId) return false;
      // 같은 이름의 글꼴 파일이 바뀌어도 문서가 실제 조회하는 프로그램은 갱신한다.
      const fingerprint = JSON.stringify([...programs.programs, ...preferredPrograms.programs].map(program => [program.query, program.programId])
        .sort((left, right) => left[0].localeCompare(right[0])));
      const programsChanged = this.automaticFontPrograms?.generation === generation
        && this.automaticFontPrograms.fingerprint !== fingerprint;
      const automatic = api.buildFontEnvironmentFromAvailablePrograms(JSON.stringify(programs));
      const preferenceId = 'user-font-selection-' + bytesToHex(blake3(new TextEncoder().encode(
        JSON.stringify({ preferences, fingerprint }))));
      const environment = applyDocumentFontPreferences(automatic, preferences, preferredPrograms.programs,
        preferenceId, plan.supportsSourceMetricOverrides === true);
      const parsed = environment === 'null' ? null : JSON.parse(environment) as { id: string };
      const changed = parsed ? api.setFontEnvironment(environment)
        : owned !== null ? api.setFontEnvironment(undefined) : false;
      this.automaticFontEnvironment = parsed ? { generation, id: parsed.id } : null;
      this.automaticFontPrograms = { generation, fingerprint };
      if (!changed && programsChanged) this.refreshLayout();
      if (changed || programsChanged) this.invalidateCanvasMetricFonts();
      return changed || programsChanged;
    } catch (error) {
      // 유효하지 않은 공급 snapshot으로 문서 로드를 중단하거나 기존 환경을 바꾸지 않는다.
      console.warn('[WasmBridge] 선언 글꼴 환경을 적용하지 못했습니다', error);
      return false;
    }
  }

  getDocumentInfo(): DocumentInfo {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getDocumentInfo());
  }

  /** 열거에서 빠진 문서 원본 글꼴도 재감지의 확인 후보에 포함한다. */
  getDocumentFontCandidates(): string[] {
    if (!this.doc) return [];
    const api = this.doc as unknown as Partial<DocumentFontEnvironmentApi>;
    const names = [...(this.getDocumentInfo().fontsUsed ?? [])];
    if (typeof api.getDocumentFontSelectionPlan === 'function') {
      const plan = JSON.parse(api.getDocumentFontSelectionPlan()) as DocumentFontSelectionPlan;
      names.push(...plan.requests.flatMap(request => [request.source, ...request.primary, ...request.substitute]));
    }
    return [...new Set(names)];
  }

  getPageDef(sectionIdx: number): PageDef {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getPageDef(sectionIdx));
  }

  setPageDef(sectionIdx: number, pageDef: PageDef): { ok: boolean; pageCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.setPageDef(sectionIdx, JSON.stringify(pageDef)));
  }

  /** 쪽 여백 하나만 바꾼다 (HWPUNIT). 눈금자 핀 드래그 등 단일 필드 커밋용 —
   * 호출부가 PageDef 전체 셰이프를 알 필요 없이 read-modify-write를 여기서 닫는다. */
  setPageMargin(pageIdx: number, kind: 'top' | 'bottom' | 'left' | 'right', hwpunit: number): { ok: boolean; pageCount: number } {
    const sectionIdx = this.getPageInfo(pageIdx).sectionIndex;
    const def = this.getPageDef(sectionIdx);
    if (kind === 'top') def.marginTop = hwpunit;
    else if (kind === 'bottom') def.marginBottom = hwpunit;
    else if (kind === 'left') def.marginLeft = hwpunit;
    else def.marginRight = hwpunit;
    return this.setPageDef(sectionIdx, def);
  }

  getSectionDef(sectionIdx: number): SectionDef {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getSectionDef(sectionIdx));
  }

  setSectionDef(sectionIdx: number, sectionDef: SectionDef): { ok: boolean; pageCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.setSectionDef(sectionIdx, JSON.stringify(sectionDef)));
  }

  setSectionDefAll(sectionDef: SectionDef): { ok: boolean; pageCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.setSectionDefAll(JSON.stringify(sectionDef)));
  }

  getPageBorderFill(sectionIdx: number): PageBorderFillSettings {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getPageBorderFill(sectionIdx));
  }

  setPageBorderFill(sectionIdx: number, settings: PageBorderFillSettings): { ok: boolean; pageCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setPageBorderFill(sectionIdx, JSON.stringify(settings)));
  }

  renderPageToCanvas(pageNum: number, canvas: HTMLCanvasElement, scale = 1.0): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    withCanvasFontResolution(this.hostCanvasFonts, () => this.doc!.renderPageToCanvas(pageNum, canvas, scale));
  }

  /**
   * 다층 레이어 필터를 적용한 Canvas 렌더링 (Task #516, Stage 5.2).
   *
   * @param layerKind 'all' = 모든 PaintOp, 'background' = page background layer,
   *                  'flow' = 본문 layer (BehindText/InFrontOfText 제외),
   *                  'flow-dynamic' = 본문 layer 중 Image/RawSvg 제외,
   *                  'flow-static' = page background + 본문 Image/RawSvg layer,
   *                  'behind' = BehindText overlay, 'front' = InFrontOfText overlay
   */
  renderPageToCanvasFiltered(
    pageNum: number,
    canvas: HTMLCanvasElement,
    scale: number,
    layerKind: 'all' | 'background' | 'flow' | 'flow-dynamic' | 'flow-static' | 'behind' | 'front',
    profile: LayerRenderProfile = 'screen',
  ): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as {
      renderPageToCanvasFiltered?: (p: number, c: HTMLCanvasElement, s: number, k: string) => void;
      renderPageToCanvasFilteredWithProfile?: (
        p: number,
        c: HTMLCanvasElement,
        s: number,
        k: string,
        profile: string,
      ) => void;
    };
    if (typeof d.renderPageToCanvasFilteredWithProfile === 'function') {
      if (profile === 'print') {
        this.withPortableMetrics(() => d.renderPageToCanvasFilteredWithProfile!(pageNum, canvas, scale, layerKind, profile));
        return;
      }
      withCanvasFontResolution(this.hostCanvasFonts, () => d.renderPageToCanvasFilteredWithProfile!(pageNum, canvas, scale, layerKind, profile));
      return;
    }
    if (profile !== 'screen') {
      throw new Error('[WasmBridge] 현재 WASM은 profile별 Canvas2D 렌더링을 지원하지 않습니다');
    }
    if (typeof d.renderPageToCanvasFiltered === 'function') {
      withCanvasFontResolution(this.hostCanvasFonts, () => d.renderPageToCanvasFiltered!(pageNum, canvas, scale, layerKind));
      return;
    }
    // 구버전 WASM(public/rhwp.js 등): 레이어 필터 API 없음 → 전체 캔버스 렌더로 폴백
    withCanvasFontResolution(this.hostCanvasFonts, () => this.doc!.renderPageToCanvas(pageNum, canvas, scale));
  }

  /** 기존 Canvas를 유지한 채 page-space 일부만 filtered replay한다 (#3137 Stage 4). */
  renderPagePatchToCanvasFiltered(
    pageNum: number,
    canvas: HTMLCanvasElement,
    scale: number,
    layerKind: 'flow' | 'flow-dynamic',
    patch: DeferredFocusedPagePatch,
    profile: LayerRenderProfile = 'screen',
  ): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as {
      renderPagePatchToCanvasFilteredWithProfile?: (
        p: number,
        c: HTMLCanvasElement,
        s: number,
        k: string,
        profile: string,
        x: number,
        y: number,
        width: number,
        height: number,
      ) => void;
    };
    if (typeof d.renderPagePatchToCanvasFilteredWithProfile !== 'function') {
      throw new Error('[WasmBridge] 현재 WASM은 focused page patch 렌더링을 지원하지 않습니다');
    }
    withCanvasFontResolution(this.hostCanvasFonts, () => d.renderPagePatchToCanvasFilteredWithProfile!(
      pageNum,
      canvas,
      scale,
      layerKind,
      profile,
      patch.x,
      patch.y,
      patch.width,
      patch.height,
    ));
  }

  /**
   * PageLayerTree JSON 가져오기 (Task #516, Stage 5.2).
   * BehindText/InFrontOfText 그림의 메타정보 (bin_id, bbox, transform, effect, brightness, contrast,
   * watermark, wrap) 를 추출하여 overlay 생성에 사용.
   */
  getPageLayerTree(pageNum: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const metrics = this.canvasMetricDocument();
    if (metrics?.canvasMetricsActive()) return metrics.getCanvasPageLayerTree(pageNum, 'screen', false);
    const d = this.doc as unknown as { getPageLayerTree?: (p: number) => string };
    if (typeof d.getPageLayerTree === 'function') {
      return d.getPageLayerTree(pageNum);
    }
    return '{"pageWidth":0,"pageHeight":0,"profile":"screen","buildOptions":{"showTransparentBorders":false,"clipEnabled":true},"debugOptions":{"debugOverlay":false},"outputOptions":{"showParagraphMarks":false,"showControlCodes":false,"showTransparentBorders":false,"clipEnabled":true,"debugOverlay":false},"root":{"kind":"leaf","bounds":{"x":0,"y":0,"width":0,"height":0},"ops":[]}}';
  }

  /**
   * 페이지가 그리는 그림들의 신원 키만 받는다 (Task #3315).
   *
   * "그림이 그대로면 앞서 만든 디코드 결과를 재사용"을 판정하는 서명이다. 같은 판정을
   * PageLayerTree JSON 으로 하면 그림 1장에 수 MB 를 다시 받아 훑어야 한다.
   * 구형 WASM(키 조회 미지원)에서는 `null` — 호출부는 종전대로 매번 다시 계산한다.
   */
  getPageSourceImageKeys(pageNum: number): string | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { getPageSourceImageKeys?: (p: number) => string };
    if (typeof d.getPageSourceImageKeys !== 'function') return null;
    try {
      return d.getPageSourceImageKeys(pageNum);
    } catch {
      return null;
    }
  }

  /**
   * 본문(flow) 그림의 배치 정보만 받는다 (Task #3315).
   *
   * 전체 레이어 트리를 받아 flow 그림을 걸러내면 그림 1장에 수 MB 를 편집마다 옮긴다.
   * 이 질의는 바이트를 빼고 bbox·잘림·효과·신원 키만 주므로 수백 바이트다. 바이트는
   * `getSourceImageBytes(key)` 로 그림이 바뀔 때만 따로 받는다.
   *
   * 구형 WASM(미지원)에서는 `null` — 호출부는 종전의 전체 트리 경로로 되돌아간다.
   */
  getPageFlowImageOps(pageNum: number): string | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { getPageFlowImageOps?: (p: number) => string };
    if (typeof d.getPageFlowImageOps !== 'function') return null;
    try {
      return d.getPageFlowImageOps(pageNum);
    } catch {
      return null;
    }
  }

  /**
   * 그림 신원 키로 바이트를 받는다 (Task #3315).
   *
   * 키를 풀 수 없으면 `null` — 세대가 바뀐 낡은 키이거나 없는 그림이다. 호출부는 종전
   * 경로로 되돌아가야 한다.
   */
  getSourceImageBytes(key: string): Uint8Array | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { getSourceImageBytes?: (k: string) => Uint8Array };
    if (typeof d.getSourceImageBytes !== 'function') return null;
    try {
      return d.getSourceImageBytes(key);
    } catch {
      return null;
    }
  }

  /** Portable font key로 현재 document generation의 exact source bytes를 받는다. */
  getSourceFontBytes(key: string): Uint8Array | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { getSourceFontBytes?: (k: string) => Uint8Array };
    if (typeof d.getSourceFontBytes !== 'function') return null;
    try {
      return d.getSourceFontBytes(key);
    } catch {
      return null;
    }
  }

  getPageLayerTreeObject(
    pageNum: number,
    profile: LayerRenderProfile = 'screen',
    options: LayerTreeExportOptions = {},
  ): PageLayerTree {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const metrics = this.canvasMetricDocument();
    let parsed: unknown;
    if ((options.transport ?? 'json') === 'json' && (options.textProfile ?? 'v1Compat') === 'v1Compat'
      && metrics?.canvasMetricsActive()) {
      const source = this.doc as unknown as { getSourceFontBytes?: (key: string) => Uint8Array };
      const json = metrics.getCanvasPageLayerTree(pageNum, profile, typeof source.getSourceFontBytes === 'function');
      try { parsed = JSON.parse(json); }
      catch (error) { throw new Error(`[WasmBridge] PageLayerTree JSON parse 실패 (page=${pageNum}): ${error}`); }
    } else {
      // Typed/strict exports keep the Rust portable-metrics guard; never switch layout authority silently.
      parsed = readLayerTreeTransport(this.doc, pageNum, profile, options, this.layerResourceStore);
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new Error(`[WasmBridge] PageLayerTree JSON shape 오류 (page=${pageNum}): object가 아닙니다`);
    }
    const tree = parsed as Partial<PageLayerTree> & { layers?: unknown };
    if (!tree.root || typeof tree.root !== 'object' || !('kind' in tree.root)) {
      if (Array.isArray(tree.layers)) {
        const pageInfo = this.getPageInfo(pageNum);
        return {
          pageWidth: pageInfo.width,
          pageHeight: pageInfo.height,
          profile,
          buildOptions: {
            showTransparentBorders: false,
            clipEnabled: true,
          },
          debugOptions: {
            debugOverlay: false,
          },
          outputOptions: {
            showParagraphMarks: false,
            showControlCodes: false,
            showTransparentBorders: false,
            clipEnabled: true,
            debugOverlay: false,
          },
          root: {
            kind: 'leaf',
            bounds: { x: 0, y: 0, width: pageInfo.width, height: pageInfo.height },
            ops: [],
          },
        };
      }
      throw new Error(`[WasmBridge] PageLayerTree JSON shape 오류 (page=${pageNum}): root.kind가 없습니다`);
    }
    const rootKind = (tree.root as { kind?: unknown }).kind;
    if (rootKind !== 'group' && rootKind !== 'clipRect' && rootKind !== 'clipPath' && rootKind !== 'leaf') {
      throw new Error(`[WasmBridge] PageLayerTree JSON shape 오류 (page=${pageNum}): 알 수 없는 root.kind=${String(rootKind)}`);
    }
    if (tree.profile !== profile) {
      throw new Error(
        `[WasmBridge] PageLayerTree profile 불일치 (page=${pageNum}): requested=${profile}, actual=${String(tree.profile)}`,
      );
    }
    const outputOptions = tree.outputOptions ?? {};
    const buildOptions = tree.buildOptions ?? {};
    buildOptions.showTransparentBorders ??= outputOptions.showTransparentBorders ?? false;
    buildOptions.clipEnabled ??= outputOptions.clipEnabled ?? true;
    const debugOptions = tree.debugOptions ?? {};
    debugOptions.debugOverlay ??= outputOptions.debugOverlay ?? false;
    outputOptions.showParagraphMarks ??= false;
    outputOptions.showControlCodes ??= false;
    outputOptions.showTransparentBorders ??= buildOptions.showTransparentBorders;
    outputOptions.clipEnabled ??= buildOptions.clipEnabled;
    outputOptions.debugOverlay ??= debugOptions.debugOverlay;
    tree.outputOptions = outputOptions;
    tree.buildOptions = buildOptions;
    tree.debugOptions = debugOptions;
    return tree as PageLayerTree;
  }

  clearLayerResourceCache(): void {
    this.layerResourceStore.clear();
  }

  getCanvasKitReplayPlan(
    pageNum: number,
    mode: 'default' | 'compat' = 'default',
    profile: LayerRenderProfile = 'screen',
  ): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as {
      getCanvasKitReplayPlan?: (p: number, mode: string) => string;
      getCanvasKitReplayPlanWithProfile?: (p: number, mode: string, profile: string) => string;
    };
    if (typeof d.getCanvasKitReplayPlanWithProfile === 'function') {
      return d.getCanvasKitReplayPlanWithProfile(pageNum, mode, profile);
    }
    if (profile !== 'screen') {
      throw new Error('[WasmBridge] 현재 WASM은 profile별 CanvasKit replay plan을 지원하지 않습니다');
    }
    if (typeof d.getCanvasKitReplayPlan === 'function') {
      return d.getCanvasKitReplayPlan(pageNum, mode);
    }
    return JSON.stringify({
      mode,
      hiddenCanvas2dOverlayAllowed: false,
      directReplayRequired: true,
      summary: {
        totalItems: 0,
        directItems: 0,
        directRequiredItems: 0,
        compatOverlayItems: 0,
        textFallbackItems: 0,
        unsupportedItems: 0,
        hiddenOverlayViolations: 0,
      },
      items: [],
      textVariants: [],
      requiredFontFamilies: [],
      requiredFontFamiliesComplete: true,
    });
  }

  getCanvasKitDocumentPreflight(
    mode: 'default' | 'compat' = 'default',
    profile: LayerRenderProfile = 'screen',
  ): CanvasKitDocumentPreflight {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as {
      getCanvasKitDocumentPreflight?: (mode: string, profile: string) => string;
    };
    if (typeof d.getCanvasKitDocumentPreflight !== 'function') {
      throw new Error('[WasmBridge] 현재 WASM은 CanvasKit document preflight를 지원하지 않습니다');
    }
    return parseCanvasKitDocumentPreflight(
      this.withPortableMetrics(() => d.getCanvasKitDocumentPreflight!(mode, profile)),
      '[WasmBridge] CanvasKit document preflight',
    );
  }

  getPageOverlayImages(pageNum: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { getPageOverlayImages?: (p: number) => string };
    if (typeof d.getPageOverlayImages === 'function') {
      return d.getPageOverlayImages(pageNum);
    }
    return '';
  }

  renderPageSvg(pageNum: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.withPortableMetrics(() => this.doc!.renderPageSvg(pageNum));
  }

  renderPageSvgWithProfile(pageNum: number, profile: LayerRenderProfile): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as {
      renderPageSvgWithProfile?: (pageNum: number, profile: string) => string;
    };
    if (typeof d.renderPageSvgWithProfile !== 'function') {
      throw new Error('[WasmBridge] 현재 WASM은 profile별 SVG 렌더링을 지원하지 않습니다');
    }
    return this.withPortableMetrics(() => d.renderPageSvgWithProfile!(pageNum, profile));
  }

  getCursorRect(sec: number, para: number, charOffset: number): CursorRect {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCursorRect(sec, para, charOffset));
  }

  getCursorRectOnLine(
    sec: number,
    para: number,
    lineIndex: number,
    atEnd: boolean,
    parentPara: number,
    controlIdx: number,
    cellIdx: number,
    cellParaIdx: number,
  ): CursorRect {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const getRectOnLine = (this.doc as any).getCursorRectOnLine;
    if (typeof getRectOnLine !== 'function') {
      throw new Error('getCursorRectOnLine API를 사용할 수 없습니다');
    }
    return JSON.parse(getRectOnLine.call(
      this.doc,
      sec,
      para,
      lineIndex,
      atEnd,
      parentPara,
      controlIdx,
      cellIdx,
      cellParaIdx,
    ));
  }

  hitTest(pageNum: number, x: number, y: number): HitTestResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.hitTest(pageNum, x, y));
  }

  hitTestBodyFootnoteMarker(pageNum: number, x: number, y: number): BodyFootnoteMarkerHit {
    if (!this.doc) return { hit: false };
    const hitTest = (this.doc as any).hitTestBodyFootnoteMarker;
    if (typeof hitTest !== 'function') return { hit: false };
    return JSON.parse(hitTest.call(this.doc, pageNum, x, y));
  }

  insertText(sec: number, para: number, charOffset: number, text: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.insertText(sec, para, charOffset, text);
  }

  insertTextLogical(sec: number, para: number, logicalOffset: number, text: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.insertTextLogical(sec, para, logicalOffset, text);
  }

  replaceBodyTextLocal(
    sec: number,
    para: number,
    charOffset: number,
    deleteCount: number,
    text: string,
  ): LocalBodyTextReplaceResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const doc = this.doc as unknown as {
      replaceBodyTextLocal?: (
        sec: number,
        para: number,
        charOffset: number,
        deleteCount: number,
        text: string,
      ) => string;
    };
    if (typeof doc.replaceBodyTextLocal === 'function') {
      return parseLocalBodyTextReplaceResult(
        doc.replaceBodyTextLocal(sec, para, charOffset, deleteCount, text),
      );
    }
    if (deleteCount > 0) {
      this.doc.deleteText(sec, para, charOffset, deleteCount);
    }
    if (text.length > 0) {
      this.doc.insertText(sec, para, charOffset, text);
    }
    return {
      ok: true,
      charOffset: charOffset + [...text].length,
      documentPaginationPending: false,
      flowChanged: true,
    };
  }

  deleteText(sec: number, para: number, charOffset: number, count: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.deleteText(sec, para, charOffset, count);
  }

  splitParagraph(sec: number, para: number, charOffset: number, removedParaMeta?: RemovedParaMeta): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.splitParagraph(sec, para, charOffset, serializeParaMeta(removedParaMeta));
  }

  /** [hwpx-cowork] 2026-12-15 Enter — 캐럿이 선 조판 부호 틈 자리로 가른다(gap = 캐럿 앞 부호 수, 없으면 틈 끝). 옛 엔진이면 splitParagraph */
  splitParagraphAtCodeGap(sec: number, para: number, charOffset: number, gap: number | null | undefined): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).splitParagraphAtCodeGap;
    if (typeof fn !== 'function') return this.doc.splitParagraph(sec, para, charOffset, undefined);
    return fn.call(this.doc, sec, para, charOffset, typeof gap === 'number' ? gap : -1);
  }

  insertPageBreak(sec: number, para: number, charOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).insertPageBreak(sec, para, charOffset);
  }

  insertColumnBreak(sec: number, para: number, charOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).insertColumnBreak(sec, para, charOffset);
  }

  /** [hwpx-cowork] 본문 문단의 쪽·단 나누기와 구역 나누기(section — 문단 머리의 구역 정의; 엔진에 없으면 모두 false) */
  getParagraphBreak(sec: number, para: number): { page: boolean; column: boolean; section?: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).getParagraphBreak;
    if (typeof fn !== 'function') return { page: false, column: false };
    try { return JSON.parse(fn.call(this.doc, sec, para)); } catch { return { page: false, column: false }; }
  }

  /** [hwpx-cowork] 본문 문단의 쪽·단 나누기만 지운다(문단은 합치지 않음 — 한/글 Backspace·Delete) */
  clearParagraphBreak(sec: number, para: number): { ok: boolean; changed: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).clearParagraphBreak(sec, para));
  }

  getColumnDef(sec: number): { columnCount: number; columnType: number; sameWidth: boolean; spacing: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getColumnDef(sec));
  }

  insertNewNumber(sec: number, para: number, charOffset: number, startNum: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).insertNewNumber(sec, para, charOffset, startNum);
  }

  // ─── [hwpx-cowork] 조판 부호(자동 번호·새 번호로 시작·쪽 번호 위치·감추기·책갈피 등) ───
  // target = { sec, para, cellPath? } — cellPath 가 있으면 para 는 표·그림·글상자를 품은 본문 문단(표 캡션은 cellIndex 65534)

  /** 캐럿 옆 조판 부호 — backward = Backspace 가, forward = Delete 가 지울 부호. 없으면 null(옛 엔진도 null) */
  getCodeControlAt(target: CodeControlTarget, charOffset: number, direction: 'backward' | 'forward'): CodeControlInfo | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).getCodeControlAt;
    if (typeof fn !== 'function') return null;
    const r = JSON.parse(fn.call(this.doc, JSON.stringify({ ...target, charOffset, direction })));
    return r?.found ? r as CodeControlInfo : null;
  }

  /** [hwpx-cowork] 캐럿 자리(논리) 바로 앞 틈의 조판 부호들. 옛 엔진이면 null */
  getCodeGap(target: CodeControlTarget, charOffset: number): CodeGapInfo | null {
    if (!this.doc) return null;
    const fn = (this.doc as any).getCodeGap;
    if (typeof fn !== 'function') return null;
    try { return JSON.parse(fn.call(this.doc, JSON.stringify({ ...target, charOffset }))) as CodeGapInfo; } catch { return null; }
  }

  /** [hwpx-cowork] Backspace(backward)·Delete(forward) 가 지울 부호(한/글 실측 규칙). gap = 틈 자리(없으면 틈 끝). 없으면 null */
  getCodeDeleteTarget(target: CodeControlTarget, charOffset: number, gap: number | undefined, direction: 'backward' | 'forward'): CodeDeleteTarget | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).getCodeDeleteTarget;
    if (typeof fn !== 'function') return null;
    const r = JSON.parse(fn.call(this.doc, JSON.stringify({ ...target, charOffset, direction, ...(gap === undefined ? {} : { gap }) })));
    return r?.found ? r as CodeDeleteTarget : null;
  }

  /**
   * [hwpx-cowork] 2026-12-15 읽기 전용 필드(문서 정보·날짜 코드·문서 날짜·파일 경로) 안·옆 편집 — 한/글 2022 실측: 필드 안 글 넣기·글자 지우기는 막고(block),
   * 표지 바로 옆 Backspace·Delete 는 필드를 풀어 글만 남긴다(unwrap). gap = 틈 자리(없으면 틈 끝). 옛 엔진이면 none.
   */
  getReadOnlyFieldEdit(
    target: CodeControlTarget, charOffset: number, gap: number | null | undefined, direction: 'insert' | 'backward' | 'forward',
  ): { act: 'none' | 'block' | 'unwrap'; codeIndex?: number; label?: string; caret?: { charOffset: number; gap: number } } {
    const none = { act: 'none' as const };
    if (!this.doc) return none;
    const fn = (this.doc as any).getReadOnlyFieldEdit;
    if (typeof fn !== 'function') return none;
    try {
      return JSON.parse(fn.call(this.doc, JSON.stringify({ ...target, charOffset, direction, ...(typeof gap === 'number' ? { gap } : {}) })));
    } catch { return none; }
  }

  /** [hwpx-cowork] 2026-12-15 화살표가 서지 않는 필드(상호 참조·개인 정보) 안인가 — before = [시작] 앞, after = [끝] 뒤(gap -1 = 틈 끝), 엔진에 없으면 null */
  getCaretAtomicField(
    target: CodeControlTarget, charOffset: number, gap: number | null | undefined,
  ): { inside: boolean; before?: { charOffset: number; gap: number }; after?: { charOffset: number; gap: number } } | null {
    if (!this.doc) return null;
    const fn = (this.doc as any).getCaretAtomicField;
    if (typeof fn !== 'function') return null;
    try {
      return JSON.parse(fn.call(this.doc, JSON.stringify({ ...target, charOffset, ...(typeof gap === 'number' ? { gap } : {}) })));
    } catch { return null; }
  }

  /** [hwpx-cowork] 틈 자리 캐럿 사각형(본문·표 칸·캡션·글상자) */
  getCodeGapCaretAt(target: CodeControlTarget, charOffset: number, gap: number): CursorRect | null {
    if (!this.doc) return null;
    const fn = (this.doc as any).getCodeGapCaretAt;
    if (typeof fn !== 'function') return null;
    return JSON.parse(fn.call(this.doc, JSON.stringify({ ...target, charOffset, gap }))) as CursorRect;
  }

  /** [hwpx-cowork] 틈 가운데 글 넣기(한/글처럼 캐럿 자리 그대로). 옛 엔진이면 null */
  insertTextAtCodeGap(target: CodeControlTarget, charOffset: number, gap: number, text: string): { ok: boolean; charOffset: number; gapInsert: boolean } | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).insertTextAtCodeGap;
    if (typeof fn !== 'function') return null;
    return JSON.parse(fn.call(this.doc, JSON.stringify({ ...target, charOffset, gap, text })));
  }

  /** [hwpx-cowork] 틈 자리 캐럿 사각형(본문 문단) */
  getCodeGapCaret(sec: number, para: number, charOffset: number, gap: number): CursorRect | null {
    if (!this.doc) return null;
    const fn = (this.doc as any).getCodeGapCaret;
    if (typeof fn !== 'function') return null;
    return JSON.parse(fn.call(this.doc, sec, para, charOffset, gap)) as CursorRect;
  }

  /** 대상 문단의 지울 수 있는 조판 부호 목록 */
  getCodeControls(target: CodeControlTarget): CodeControlInfo[] {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).getCodeControls;
    return typeof fn === 'function' ? JSON.parse(fn.call(this.doc, JSON.stringify(target))) : [];
  }

  /** [hwpx-cowork] 찾아가기는 삭제 가능 목록에 없는 메모와 개체의 자리도 읽는다. */
  getCodeNavigationOffset(target: CodeControlTarget, kind: string): number | null {
    if (!this.doc) return null;
    const locate = (this.doc as unknown as { getCodeNavigationOffset?: (json: string) => number | undefined }).getCodeNavigationOffset;
    if (typeof locate !== 'function') return this.getCodeControls(target).find(code => code.kind === kind)?.charPos ?? null;
    return locate.call(this.doc, JSON.stringify({ ...target, kind })) ?? null;
  }

  /** 조판 부호 하나 지우기 → 캐럿을 둘 글자 자리 */
  deleteCodeControl(target: CodeControlTarget, codeIndex: number): { ok: boolean; charOffset: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).deleteCodeControl(JSON.stringify({ ...target, codeIndex })));
  }

  /** 새 번호로 시작 — codeIndex 가 있으면 그 새 번호를 고치고, 없으면 charOffset 자리에 넣는다 */
  setNewNumber(target: CodeControlTarget, opts: { charOffset?: number; numType: string; number: number; codeIndex?: number }): { ok: boolean; codeIndex: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setNewNumber(JSON.stringify({ ...target, ...opts })));
  }

  /** setNewNumber 가 있는 엔진인가(옛 엔진은 insertNewNumber — 쪽 번호만) */
  hasSetNewNumber(): boolean {
    return !!this.doc && typeof (this.doc as any).setNewNumber === 'function';
  }

  // ─── [hwpx-cowork] 차례 만들기·새로 고침·제목 차례 표시(도구 > 차례/색인) ───

  /** 차례 기능이 있는 엔진인가 */
  hasTableOfContents(): boolean {
    return !!this.doc && typeof (this.doc as any).makeTableOfContents === 'function';
  }

  /** 차례 만들기 — 캐럿 본문 문단 뒤(필드로 넣기 + 빈 문단이면 그 자리). options.newSection 이면 캐럿 문단 뒤 새 구역에 */
  makeTableOfContents(sec: number, para: number, options: TocOptions): TocRegionInfo {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const { newSection, ...rest } = options;
    return JSON.parse((this.doc as any).makeTableOfContents(JSON.stringify({ sec, para, options: rest, newSection: !!newSection })));
  }

  /** 본문 문단이 든 차례 필드(없으면 null) */
  getTableOfContentsAt(sec: number, para: number): TocRegionInfo | null {
    if (!this.doc) return null;
    const fn = (this.doc as any).getTableOfContentsAt;
    if (typeof fn !== 'function') return null;
    const r = JSON.parse(fn.call(this.doc, JSON.stringify({ sec, para })));
    return r?.found ? r as TocRegionInfo : null;
  }

  /** 문서의 차례 필드 목록 */
  listTablesOfContents(): TocRegionInfo[] {
    if (!this.doc) return [];
    const fn = (this.doc as any).listTablesOfContents;
    return typeof fn === 'function' ? JSON.parse(fn.call(this.doc)) : [];
  }

  /** 차례 새로 고침(options 가 있으면 그 선택 사항으로 고친다) */
  updateTableOfContents(sec: number, para: number, options?: TocOptions): TocRegionInfo {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).updateTableOfContents(JSON.stringify({ sec, para, ...(options ? { options } : {}) })));
  }

  /** 모든 차례 새로 고침 */
  updateAllTablesOfContents(): { ok: boolean; count: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).updateAllTablesOfContents());
  }

  /** 제목 차례 표시(title)·차례 숨기기(hide) 켜고 끄기 → 지금 표시 */
  setTitleMark(sec: number, para: number, kind: 'title' | 'hide' | 'none'): { ok: boolean; state: 'title' | 'hide' | 'none' } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setTitleMark(JSON.stringify({ sec, para, kind })));
  }

  /** 문단의 차례 표시 */
  getTitleMark(sec: number, para: number): 'title' | 'hide' | 'none' {
    if (!this.doc) return 'none';
    const fn = (this.doc as any).getTitleMark;
    if (typeof fn !== 'function') return 'none';
    return JSON.parse(fn.call(this.doc, JSON.stringify({ sec, para }))).state;
  }

  /** 문서 안 하이퍼링크(`?#<id>;…`·책갈피)의 대상 본문 문단 */
  findHyperlinkTarget(command: string): { sec: number; para: number; control?: number } | null {
    if (!this.doc) return null;
    const fn = (this.doc as any).findHyperlinkTarget;
    if (typeof fn !== 'function') return null;
    const r = JSON.parse(fn.call(this.doc, command));
    return r?.found ? r : null;
  }

  setColumnDef(sec: number, columnCount: number, columnType: number, sameWidth: number, spacingHu: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).setColumnDef(sec, columnCount, columnType, sameWidth, spacingHu);
  }

  mergeParagraph(sec: number, para: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.mergeParagraph(sec, para);
  }

  splitParagraphInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number, removedParaMeta?: RemovedParaMeta): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.splitParagraphInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset, serializeParaMeta(removedParaMeta));
  }

  mergeParagraphInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.mergeParagraphInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx);
  }

  getTextRange(sec: number, para: number, charOffset: number, count: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getTextRange(sec, para, charOffset, count);
  }

  getParagraphLength(sec: number, para: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getParagraphLength(sec, para);
  }

  getParagraphCount(sec: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getParagraphCount(sec);
  }

  getParagraphStableId(sec: number, para: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { getParagraphStableId?: (a: number, b: number) => string };
    if (typeof d.getParagraphStableId !== 'function') return '';
    return d.getParagraphStableId(sec, para) ?? '';
  }

  private ensureParagraphStableIdsFor(document: HwpDocument): void {
    const d = document as unknown as { ensureParagraphStableIds?: () => void };
    if (typeof d.ensureParagraphStableIds === 'function') {
      try {
        d.ensureParagraphStableIds();
      } catch (e) {
        console.warn('[WasmBridge] ensureParagraphStableIds skipped:', e);
      }
    }
  }

  /** 비교·스냅샷 생성 요청 시 현재 문서의 stable_id를 다시 보정한다. */
  ensureParagraphStableIds(): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.ensureParagraphStableIdsFor(this.doc);
  }

  /** 디버그: `JSON.parse(bridge.debugDumpStableIds(0,0,12))` 등 분할 직후 등 stable_id 확인 */
  debugDumpStableIds(sec: number, startPara: number, count: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { debugDumpStableIds?: (a: number, b: number, c: number) => string };
    if (typeof d.debugDumpStableIds !== 'function') return '[]';
    return d.debugDumpStableIds(sec, startPara, count) ?? '[]';
  }

  /** 문단에 텍스트박스 Shape 컨트롤이 있으면 control_index, 없으면 -1 */
  getTextBoxControlIndex(sec: number, para: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getTextBoxControlIndex(sec, para);
  }

  /** 문서 트리에서 다음 편집 가능한 컨트롤/본문을 찾는다. delta=+1(앞)/-1(뒤) */
  findNextEditableControl(sec: number, para: number, ctrlIdx: number, delta: number): { type: string; sec: number; para: number; ci: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.findNextEditableControl(sec, para, ctrlIdx, delta));
  }

  /** 커서에서 이전 방향으로 가장 가까운 선택 가능 컨트롤을 찾는다 (F11 키) */
  findNearestControlBackward(sec: number, para: number, charOffset: number): { type: string; sec: number; para: number; ci: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.findNearestControlBackward(sec, para, charOffset));
  }

  /** 현재 위치 이후의 가장 가까운 선택 가능 컨트롤 (Shift+F11) */
  findNearestControlForward(sec: number, para: number, charOffset: number): { type: string; sec: number; para: number; ci: number; charPos?: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).findNearestControlForward(sec, para, charOffset));
  }

  /** 문단 내 컨트롤의 텍스트 위치 배열 반환 */
  getControlTextPositions(sec: number, para: number): number[] {
    if (!this.doc) return [];
    try {
      return JSON.parse((this.doc as any).getControlTextPositions(sec, para));
    } catch { return []; }
  }

  /** 본문 텍스트 오프셋을 글자처럼 취급한 개체까지 한 칸씩 센 논리 오프셋으로 바꾼다. */
  textToLogicalOffset(sec: number, para: number, textOffset: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.textToLogicalOffset(sec, para, textOffset);
  }

  logicalToTextOffset(sec: number, para: number, logicalOffset: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.logicalToTextOffset(sec, para, logicalOffset);
  }

  // [hwpx-cowork] 2026-12-30 칸·글상자 문단의 논리 자리(캐럿) ↔ 글자 번호(engine/caret-offset.ts). 옛 엔진에 없으면 개체가 없는 것으로 본다.
  getLogicalLengthInCellByPath(sec: number, parentPara: number, pathJson: string): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const doc = this.doc as any;
    return typeof doc.getLogicalLengthInCellByPath === 'function'
      ? doc.getLogicalLengthInCellByPath(sec, parentPara, pathJson)
      : doc.getCellParagraphLengthByPath(sec, parentPara, pathJson);
  }

  logicalToTextOffsetInCellByPath(sec: number, parentPara: number, pathJson: string, logicalOffset: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).logicalToTextOffsetInCellByPath(sec, parentPara, pathJson, logicalOffset);
  }

  textToLogicalOffsetInCellByPath(sec: number, parentPara: number, pathJson: string, textOffset: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).textToLogicalOffsetInCellByPath(sec, parentPara, pathJson, textOffset);
  }

  /** 붙이기 결과의 charOffset 은 글자 번호다 — 부르는 쪽이 캐럿 자리로 바꾼다 */
  pasteInternalLogicalInCellByPath(sec: number, parentPara: number, pathJson: string, logicalOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).pasteInternalLogicalInCellByPath(sec, parentPara, pathJson, logicalOffset);
  }

  pasteHtmlLogicalInCellByPath(sec: number, parentPara: number, pathJson: string, logicalOffset: number, html: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).pasteHtmlLogicalInCellByPath(sec, parentPara, pathJson, logicalOffset, html);
  }

  insertTextLogicalInCellByPath(sec: number, parentPara: number, pathJson: string, logicalOffset: number, text: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).insertTextLogicalInCellByPath(sec, parentPara, pathJson, logicalOffset, text);
  }

  getLogicalLength(sec: number, para: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getLogicalLength(sec, para);
  }

  /** 문서 트리 DFS 기반 다음/이전 편집 가능 위치 반환 */
  navigateNextEditable(
    sec: number, para: number, charOffset: number, delta: number,
    contextJson: string,
  ): { type: string; sec: number; para: number; charOffset: number; context: NavContextEntry[] } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.navigateNextEditable(sec, para, charOffset, delta, contextJson));
  }

  // ─── 셀 편집 API ─────────────────────────────────────────

  getCursorRectInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number): CursorRect {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCursorRectInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset));
  }

  insertTextInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number, text: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.insertTextInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset, text);
  }

  insertTextInCellDeferredPagination(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number, text: string): DeferredCellTextMutationResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as {
      insertTextInCellDeferredPagination?: (
        sec: number,
        parentPara: number,
        controlIdx: number,
        cellIdx: number,
        cellParaIdx: number,
        charOffset: number,
        text: string,
      ) => string;
    };
    let raw: string;
    let paginationDeferred = false;
    if (typeof d.insertTextInCellDeferredPagination === 'function') {
      raw = d.insertTextInCellDeferredPagination(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset, text);
      paginationDeferred = true;
    } else {
      raw = this.doc.insertTextInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset, text);
    }
    const parsed = JSON.parse(raw) as Partial<DeferredCellTextMutationResult>;
    const parsedCharOffset = parsed.charOffset;
    if (
      parsed.ok !== true ||
      typeof parsedCharOffset !== 'number' ||
      !Number.isInteger(parsedCharOffset)
    ) {
      throw new Error('잘못된 deferred cell text insert 결과');
    }
    return {
      ok: true,
      charOffset: parsedCharOffset,
      paginationDeferred,
      // Stage 3 이전 deferred API는 신호가 없다. mutation 후 예외로
      // history/cursor를 놓치지 않도록 누락 시 보수적 경계 flush로 복구한다.
      cellFlowChanged: paginationDeferred && parsed.cellFlowChanged !== false,
      focusedPageTreePatched:
        paginationDeferred && parsed.focusedPageTreePatched === true,
      ...(paginationDeferred
        ? {
            focusedCursorGeometry: parseDeferredFocusedCellCursorGeometry(
              parsed.focusedCursorGeometry,
            ),
            focusedPagePatch: parseDeferredFocusedPagePatch(parsed.focusedPagePatch),
          }
        : {}),
    };
  }

  replaceTextInCellDeferredPagination(
    sec: number,
    parentPara: number,
    controlIdx: number,
    cellIdx: number,
    cellParaIdx: number,
    charOffset: number,
    deleteCount: number,
    text: string,
  ): DeferredCellTextMutationResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as {
      replaceTextInCellDeferredPagination?: (
        sec: number,
        parentPara: number,
        controlIdx: number,
        cellIdx: number,
        cellParaIdx: number,
        charOffset: number,
        deleteCount: number,
        text: string,
      ) => string;
    };

    let raw: string;
    let paginationDeferred = false;
    if (typeof d.replaceTextInCellDeferredPagination === 'function') {
      raw = d.replaceTextInCellDeferredPagination(
        sec,
        parentPara,
        controlIdx,
        cellIdx,
        cellParaIdx,
        charOffset,
        deleteCount,
        text,
      );
      paginationDeferred = true;
    } else {
      if (deleteCount > 0) {
        raw = this.doc.deleteTextInCell(
          sec,
          parentPara,
          controlIdx,
          cellIdx,
          cellParaIdx,
          charOffset,
          deleteCount,
        );
      } else {
        raw = JSON.stringify({ ok: true, charOffset });
      }
      if (text.length > 0) {
        raw = this.doc.insertTextInCell(
          sec,
          parentPara,
          controlIdx,
          cellIdx,
          cellParaIdx,
          charOffset,
          text,
        );
      }
    }

    const parsed = JSON.parse(raw) as Partial<DeferredCellTextMutationResult>;
    const parsedCharOffset = parsed.charOffset;
    if (
      parsed.ok !== true ||
      typeof parsedCharOffset !== 'number' ||
      !Number.isInteger(parsedCharOffset)
    ) {
      throw new Error('잘못된 deferred cell text replace 결과');
    }
    return {
      ok: true,
      charOffset: parsedCharOffset,
      paginationDeferred,
      cellFlowChanged: paginationDeferred && parsed.cellFlowChanged !== false,
      focusedPageTreePatched:
        paginationDeferred && parsed.focusedPageTreePatched === true,
      ...(paginationDeferred
        ? {
            focusedCursorGeometry: parseDeferredFocusedCellCursorGeometry(
              parsed.focusedCursorGeometry,
            ),
            focusedPagePatch: parseDeferredFocusedPagePatch(parsed.focusedPagePatch),
          }
        : {}),
    };
  }

  deleteTextInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number, count: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.deleteTextInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset, count);
  }

  deleteTextInCellDeferredPagination(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number, count: number): DeferredCellTextMutationResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as {
      deleteTextInCellDeferredPagination?: (
        sec: number,
        parentPara: number,
        controlIdx: number,
        cellIdx: number,
        cellParaIdx: number,
        charOffset: number,
        count: number,
      ) => string;
    };
    let raw: string;
    let paginationDeferred = false;
    if (typeof d.deleteTextInCellDeferredPagination === 'function') {
      raw = d.deleteTextInCellDeferredPagination(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset, count);
      paginationDeferred = true;
    } else {
      raw = this.doc.deleteTextInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset, count);
    }
    const parsed = JSON.parse(raw) as Partial<DeferredCellTextMutationResult>;
    const parsedCharOffset = parsed.charOffset;
    if (
      parsed.ok !== true ||
      typeof parsedCharOffset !== 'number' ||
      !Number.isInteger(parsedCharOffset)
    ) {
      throw new Error('잘못된 deferred cell text delete 결과');
    }
    return {
      ok: true,
      charOffset: parsedCharOffset,
      paginationDeferred,
      cellFlowChanged: paginationDeferred && parsed.cellFlowChanged !== false,
      focusedPageTreePatched:
        paginationDeferred && parsed.focusedPageTreePatched === true,
      ...(paginationDeferred
        ? {
            focusedCursorGeometry: parseDeferredFocusedCellCursorGeometry(
              parsed.focusedCursorGeometry,
            ),
            focusedPagePatch: parseDeferredFocusedPagePatch(parsed.focusedPagePatch),
          }
        : {}),
    };
  }

  // ─── 중첩 표 path 기반 편집 API ──────────────────────────

  insertTextInCellByPath(sec: number, parentPara: number, pathJson: string, charOffset: number, text: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).insertTextInCellByPath(sec, parentPara, pathJson, charOffset, text);
  }

  deleteTextInCellByPath(sec: number, parentPara: number, pathJson: string, charOffset: number, count: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).deleteTextInCellByPath(sec, parentPara, pathJson, charOffset, count);
  }

  /** deleteRangeInCell 의 cellPath 변형 — 중첩 표 셀의 선택 삭제가 최내곽 셀을 대상으로 한다. */
  deleteRangeInCellByPath(sec: number, parentPara: number, pathJson: string, startPara: number, startOffset: number, endPara: number, endOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).deleteRangeInCellByPath(sec, parentPara, pathJson, startPara, startOffset, endPara, endOffset);
  }

  splitParagraphInCellByPath(sec: number, parentPara: number, pathJson: string, charOffset: number, removedParaMeta?: RemovedParaMeta): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).splitParagraphInCellByPath(sec, parentPara, pathJson, charOffset, serializeParaMeta(removedParaMeta));
  }

  mergeParagraphInCellByPath(sec: number, parentPara: number, pathJson: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).mergeParagraphInCellByPath(sec, parentPara, pathJson);
  }

  getTextInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number, count: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getTextInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset, count);
  }

  getTextInCellByPath(sec: number, parentPara: number, pathJson: string, charOffset: number, count: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).getTextInCellByPath(sec, parentPara, pathJson, charOffset, count);
  }

  getCellParagraphLength(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getCellParagraphLength(sec, parentPara, controlIdx, cellIdx, cellParaIdx);
  }

  getCellParagraphCount(sec: number, parentPara: number, controlIdx: number, cellIdx: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getCellParagraphCount(sec, parentPara, controlIdx, cellIdx);
  }

  getCellParagraphCountByPath(sec: number, parentPara: number, pathJson: string): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getCellParagraphCountByPath(sec, parentPara, pathJson);
  }

  getCellParagraphLengthByPath(sec: number, parentPara: number, pathJson: string): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getCellParagraphLengthByPath(sec, parentPara, pathJson);
  }

  getCellTextDirection(sec: number, parentPara: number, controlIdx: number, cellIdx: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getCellTextDirection(sec, parentPara, controlIdx, cellIdx);
  }

  // ─── 커서 이동 API ─────────────────────────────────────────

  getLineInfo(sec: number, para: number, charOffset: number): LineInfo {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getLineInfo(sec, para, charOffset));
  }

  getLineInfoInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number): LineInfo {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getLineInfoInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset));
  }

  getLineInfoByPath(sec: number, parentPara: number, path: CellPathEntry[], charOffset: number): LineInfo {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const pathJson = JSON.stringify(path);
    const query = (this.doc as any).getLineInfoByPath;
    if (typeof query === 'function') return JSON.parse(query.call(this.doc, sec, parentPara, pathJson, charOffset));
    return { lineIndex: 0, lineCount: 1, charStart: 0, charEnd: this.getCellParagraphLengthByPath(sec, parentPara, pathJson) };
  }

  /**
   * 문서에 **저장된** 캐럿 스탬프({@link setCaretPosition} 가 남긴 값,
   * `doc_properties.caret_list_id/caret_para_id/caret_char_pos`)를 읽는다.
   *
   * **표 셀 컨텍스트는 실리지 않는다.** 반환 타입이 `DocumentPosition` 이라
   * `parentParaIndex`/`controlIndex`/`cellIndex`/`cellPath`/`isTextBox` 가 채워질 것처럼
   * 보이지만, 이 API 는 위 세 값(`sectionIndex`·`paragraphIndex`·`charOffset`)만 채운다 —
   * 커서가 표 셀 안에 있어도 마찬가지다. 저장 시점 복원용 좌표라 그렇다.
   *
   * 지금 커서가 어느 셀에 있는지가 필요하면 편집 중인 커서를 쓴다:
   * `InputHandler.getCursorPosition()`(내부적으로 `Cursor.getPosition()`). 스튜디오 자신도
   * 셀 진입 판정에 그 경로를 쓴다 — `pos.parentParaIndex !== undefined` 로 셀 안을 가른다.
   */
  getCaretPosition(): DocumentPosition | null {
    if (!this.doc) return null;
    try {
      return JSON.parse(this.doc.getCaretPosition());
    } catch {
      return null;
    }
  }

  /** [#4180] 저장 시점 캐럿 스탬핑 — 범위 밖 위치는 wasm 쪽에서 무시된다. */
  setCaretPosition(sec: number, para: number, charOffset: number): void {
    if (!this.doc) return;
    try {
      this.doc.setCaretPosition(sec, para, charOffset);
    } catch {
      // 저장을 막지 않는다
    }
  }

  getControls(): Array<{ ctrlId: string; list: number; para: number; controlIndex: number }> {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getControls());
  }

  // [hwpx-cowork] 구형 엔진은 undefined, 현재 격자에 칸이 없는 자리는 null.
  getTableCellIndexAt(sec: number, para: number, ctrl: number, row: number, col: number): number | null | undefined {
    const doc = this.doc as { getTableCellIndexAt?: (s: number, p: number, c: number, r: number, k: number) => number | undefined } | null;
    return doc?.getTableCellIndexAt ? doc.getTableCellIndexAt(sec, para, ctrl, row, col) ?? null : undefined;
  }

  getTableDimensions(sec: number, parentPara: number, controlIdx: number): TableDimensions {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getTableDimensions(sec, parentPara, controlIdx));
  }

  /** [hwpx-cowork] 2026-11-28 셀 블록 범위 안의 칸을 한 번에 — `[칸 번호, 행, 열]` 이어 붙임. 옛 WASM 은 null. */
  getCellBlockCells(sec: number, ppi: number, ci: number, startRow: number, startCol: number, endRow: number, endCol: number): Uint32Array | null {
    const d = this.doc as unknown as { getCellBlockCells?: (...a: number[]) => Uint32Array } | null;
    return typeof d?.getCellBlockCells === 'function' ? d.getCellBlockCells(sec, ppi, ci, startRow, startCol, endRow, endCol) : null;
  }

  getCellInfo(sec: number, parentPara: number, controlIdx: number, cellIdx: number): CellInfo {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCellInfo(sec, parentPara, controlIdx, cellIdx));
  }

  /** 현재 페이지의 표 조각만 조회한다. 구 WASM은 기존 hint API로 호환한다. */
  getTableCellBboxesAtPage(sec: number, parentPara: number, controlIdx: number, page: number): CellBbox[] {
    if (!this.doc) return [];
    if (typeof this.doc.getTableCellBboxesAtPage !== 'function') {
      return this.getTableCellBboxes(sec, parentPara, controlIdx, page);
    }
    return JSON.parse(this.doc.getTableCellBboxesAtPage(sec, parentPara, controlIdx, page));
  }

  getTableCellBboxes(sec: number, parentPara: number, controlIdx: number, pageHint?: number): CellBbox[] {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // [hwpx-cowork] 2026-12-23 쪽을 모르면 엔진이 1쪽부터 모든 쪽을 그려 보며 표를 찾는다(99쪽 문서 끝의 표에서 0.5초). 표를 품은
    // 문단이 처음 놓인 쪽의 바로 앞쪽부터 찾는다 — 여러 쪽에 걸친 표도 첫 조각부터 모두 나온다.
    let from = pageHint;
    if (from === undefined) {
      try {
        const found = this.getPageOfPosition(sec, parentPara) as { ok?: boolean; page?: number };
        if (found.ok && typeof found.page === 'number') from = Math.max(0, found.page - 1);
      } catch { /* 못 찾으면 종전처럼 1쪽부터 */ }
    }
    return JSON.parse(this.doc.getTableCellBboxes(sec, parentPara, controlIdx, from));
  }

  getTableBBox(sec: number, parentPara: number, controlIdx: number): { pageIndex: number; x: number; y: number; width: number; height: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getTableBBox(sec, parentPara, controlIdx));
  }

  /** 지정 page 에 배치된 표 fragment 의 페이지 좌표 bbox (#2400). */
  getTableBBoxAtPage(sec: number, parentPara: number, controlIdx: number, pageIdx: number): { pageIndex: number; x: number; y: number; width: number; height: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getTableBBoxAtPage(sec, parentPara, controlIdx, pageIdx));
  }

  /** [Task #919] 글상자/도형 컨트롤의 페이지 좌표 바운딩박스 */
  getShapeBBox(sec: number, parentPara: number, controlIdx: number): { pageIndex: number; x: number; y: number; width: number; height: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getShapeBBox(sec, parentPara, controlIdx));
  }

  deleteTableControl(sec: number, parentPara: number, controlIdx: number): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.deleteTableControl(sec, parentPara, controlIdx));
  }

  getCellProperties(sec: number, parentPara: number, controlIdx: number, cellIdx: number): CellProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCellProperties(sec, parentPara, controlIdx, cellIdx));
  }

  getCellPropertiesByPath(sec: number, parentPara: number, pathJson: string, cellIdx: number): CellProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getCellPropertiesByPath(sec, parentPara, pathJson, cellIdx));
  }

  getCellOwnProperties(sec: number, parentPara: number, controlIdx: number, cellIdx: number): CellProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const doc = this.doc as unknown as {
      getCellOwnProperties(sec: number, parentPara: number, controlIdx: number, cellIdx: number): string;
    };
    return JSON.parse(doc.getCellOwnProperties(sec, parentPara, controlIdx, cellIdx));
  }

  setCellProperties(
    sec: number,
    parentPara: number,
    controlIdx: number,
    cellIdx: number,
    props: Partial<CellProperties>,
  ): {
    ok: boolean;
    /** [#5959] borderFillId 전환 기록(target+이웃) — 구버전 wasm 에선 없다. */
    changes?: Array<{ cellIdx: number; beforeId: number; afterId: number }>;
    /**
     * [#5959] cellzone origin override(1×1) 전이 기록 — sync 가 zones 를
     * 만들거나 지울 때 셀 id 기록만으로 undo 가 부족하다. 구버전 wasm 에선 없다.
     */
    zones?: Array<{
      startRow: number;
      startCol: number;
      endRow: number;
      endCol: number;
      beforeId: number | null;
      afterId: number | null;
    }>;
    borderFillLenBefore?: number;
    docInfoDirtyBefore?: boolean;
    borderPaintUndoId?: number | null;
  } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.setCellProperties(sec, parentPara, controlIdx, cellIdx, JSON.stringify(props)));
  }

  /**
   * [#5959] 셀 테두리/배경 역연산 경로가 이 wasm 조합에 실려 있는가.
   *
   * 구버전 wasm 은 applyCellBorderFillIds 가 없다 — probe 통과 전에 캡처·뮤테이션을
   * 하면 undo 불능 상태로 문서만 오염된다(#5951 스크우 probe 선례).
   */
  hasCellBorderFillInverse(): boolean {
    const doc = this.doc as unknown as { applyCellBorderFillIds?: unknown };
    return !!doc && typeof doc.applyCellBorderFillIds === 'function';
  }

  /** [#5959] execute 의 변경 기록을 되돌린다 — 스타일 테이블은 건드리지 않는다. */
  applyCellBorderFillIds(
    sec: number,
    parentPara: number,
    controlIdx: number,
    payload: {
      cells: Array<{ cellIdx: number; id: number }>;
      zones: Array<{
        startRow: number;
        startCol: number;
        endRow: number;
        endCol: number;
        id: number | null;
      }>;
      borderPaintUndoIds?: number[];
    },
  ): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const doc = this.doc as unknown as {
      applyCellBorderFillIds(sec: number, parentPara: number, controlIdx: number, json: string): string;
    };
    return JSON.parse(doc.applyCellBorderFillIds(sec, parentPara, controlIdx, JSON.stringify(payload)));
  }

  discardBorderPaintUndo(id: number): void {
    const doc = this.doc as unknown as { discardBorderPaintUndo?: (id: number) => void };
    doc?.discardBorderPaintUndo?.(id);
  }

  /**
   * [#5959] 이번 apply 가 push 한 BorderFill 꼬리 항목 절단. 완전 절단에 성공하면
   * dirty 플래그를 `dirtyWas` 로 원복한다.
   */
  removeBorderFillTails(fromLen: number, dirtyWas: boolean): { ok: boolean; discarded: number; fullyDiscarded: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const doc = this.doc as unknown as {
      removeBorderFillTails(json: string): string;
    };
    return JSON.parse(doc.removeBorderFillTails(JSON.stringify({ fromLen, dirtyWas })));
  }

  setCellZoneProperties(
    sec: number,
    parentPara: number,
    controlIdx: number,
    range: { startRow: number; startCol: number; endRow: number; endCol: number },
    props: Partial<CellProperties>,
  ): {
    ok: boolean;
    borderFillId: number;
    /** [#5959] 적용 전 zone 의 id — null 이면 신설이다. 구버전 wasm 에선 없다. */
    zoneBeforeId?: number | null;
    borderFillLenBefore?: number;
    docInfoDirtyBefore?: boolean;
  } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const doc = this.doc as unknown as {
      setCellZoneProperties(
        sec: number,
        parentPara: number,
        controlIdx: number,
        startRow: number,
        startCol: number,
        endRow: number,
        endCol: number,
        json: string,
      ): string;
    };
    return JSON.parse(doc.setCellZoneProperties(
      sec,
      parentPara,
      controlIdx,
      range.startRow,
      range.startCol,
      range.endRow,
      range.endCol,
      JSON.stringify(props),
    ));
  }

  resizeTableCells(
    sec: number, parentPara: number, controlIdx: number,
    updates: TableResizeRequest,
  ): TableCellResizeResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.resizeTableCells(sec, parentPara, controlIdx, JSON.stringify(updates)));
  }

  /**
   * [#7189] 중첩 표의 셀 크기를 셀 경로로 조절한다.
   *
   * 평면 `resizeTableCells` 는 `(sec, ppi, ci)` 로 **최외곽** 표만 가리킨다. 중첩 표 경계를
   * 잡고 드래그하면 안쪽 셀 번호가 바깥 표에 적용되므로 경로 API 를 써야 한다.
   * 깊이 1 경로는 엔진이 평면 경로에 위임한다.
   */
  resizeTableCellsByPath(
    sec: number, parentPara: number, pathJson: string,
    updates: TableResizeRequest,
  ): TableCellResizeResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(
      (this.doc as any).resizeTableCellsByPath(sec, parentPara, pathJson, JSON.stringify(updates)),
    );
  }

  getTableColumnDragLimits(
    sec: number, parentPara: number, path: CellPathEntry[], drag: TableColumnBoundaryDrag,
  ): { minDelta: number; maxDelta: number; edgeDeltaPerWidthDelta: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getTableColumnDragLimits(sec, parentPara, JSON.stringify(path), JSON.stringify(drag)));
  }

  moveTableOffset(sec: number, parentPara: number, controlIdx: number, deltaH: number, deltaV: number): TableMoveResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.moveTableOffset(sec, parentPara, controlIdx, deltaH, deltaV));
  }

  /** [hwpx-cowork] E1 e: 떠 있는 표를 옮기기 전 자리(문단·글자 자리·오프셋)로 그대로 되돌린다(표 옮기기 되돌리기). */
  restoreTableAnchor(
    sec: number, curPpi: number, curCi: number, ppi: number, charPos: number, horzOffset: number, vertOffset: number,
  ): { ok: boolean; ppi: number; ci: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.restoreTableAnchor(sec, curPpi, curCi, ppi, charPos, horzOffset, vertOffset));
  }

  getTableProperties(sec: number, parentPara: number, controlIdx: number): TableProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getTableProperties(sec, parentPara, controlIdx));
  }

  getTableSignature(sec: number, parentPara: number, controlIdx: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const d = this.doc as unknown as { getTableSignature?: (a: number, b: number, c: number) => string };
    if (typeof d.getTableSignature !== 'function') {
      throw new Error('getTableSignature API unavailable');
    }
    return d.getTableSignature(sec, parentPara, controlIdx);
  }

  setTableProperties(sec: number, parentPara: number, controlIdx: number, props: Partial<TableProperties>): { ok: boolean; captionCharOffset?: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.setTableProperties(sec, parentPara, controlIdx, JSON.stringify(props)));
  }

  mergeTableCells(sec: number, parentPara: number, controlIdx: number, startRow: number, startCol: number, endRow: number, endCol: number): { ok: boolean; cellCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.mergeTableCells(sec, parentPara, controlIdx, startRow, startCol, endRow, endCol));
  }

  splitTableCell(sec: number, parentPara: number, controlIdx: number, row: number, col: number): { ok: boolean; cellCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.splitTableCell(sec, parentPara, controlIdx, row, col));
  }

  splitTableCellInto(
    sec: number, parentPara: number, controlIdx: number,
    row: number, col: number,
    nRows: number, mCols: number,
    equalRowHeight: boolean, mergeFirst: boolean,
  ): { ok: boolean; cellCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((this.doc as any).splitTableCellInto(sec, parentPara, controlIdx, row, col, nRows, mCols, equalRowHeight, mergeFirst));
  }

  splitTableCellsInRange(
    sec: number, parentPara: number, controlIdx: number,
    startRow: number, startCol: number, endRow: number, endCol: number,
    nRows: number, mCols: number, equalRowHeight: boolean,
  ): { ok: boolean; cellCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((this.doc as any).splitTableCellsInRange(sec, parentPara, controlIdx, startRow, startCol, endRow, endCol, nRows, mCols, equalRowHeight));
  }

  copyTableCellsTransposed(
    sec: number,
    parentPara: number,
    controlIdx: number,
    startRow: number,
    startCol: number,
    endRow: number,
    endCol: number,
  ): TableTransposeResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).copyTableCellsTransposed(
      sec,
      parentPara,
      controlIdx,
      startRow,
      startCol,
      endRow,
      endCol,
    ));
  }

  pasteTableCellsTransposed(
    sec: number,
    parentPara: number,
    controlIdx: number,
    startRow: number,
    startCol: number,
  ): TableTransposeResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).pasteTableCellsTransposed(
      sec,
      parentPara,
      controlIdx,
      startRow,
      startCol,
    ));
  }

  transposeTableCellsInPlace(
    sec: number,
    parentPara: number,
    controlIdx: number,
  ): TableTransposeResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).transposeTableCellsInPlace(sec, parentPara, controlIdx));
  }

  pasteTableCellsTransposedAsTable(
    sec: number,
    para: number,
    charOffset: number,
  ): TableTransposeResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).pasteTableCellsTransposedAsTable(sec, para, charOffset));
  }

  hasTableTransposeClipboard(): boolean {
    if (!this.doc) return false;
    return Boolean((this.doc as any).hasTableTransposeClipboard?.());
  }

  /** 표를 지정 행에서 두 개로 나눈다 (한컴 [표-표 나누기]). */
  splitTable(sec: number, parentPara: number, controlIdx: number, atRow: number): { ok: boolean; frontRows: number; backParaIdx: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.splitTable(sec, parentPara, controlIdx, atRow));
  }

  /** 현재 표에 다음 표를 이어 붙인다 (한컴 [표-표 붙이기]). */
  mergeTableWithNext(sec: number, parentPara: number, controlIdx: number): { ok: boolean; rowCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.mergeTableWithNext(sec, parentPara, controlIdx));
  }

  insertTableRow(sec: number, parentPara: number, controlIdx: number, rowIdx: number, below: boolean): { ok: boolean; rowCount: number; colCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.insertTableRow(sec, parentPara, controlIdx, rowIdx, below));
  }

  insertTableColumn(sec: number, parentPara: number, controlIdx: number, colIdx: number, right: boolean): { ok: boolean; rowCount: number; colCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.insertTableColumn(sec, parentPara, controlIdx, colIdx, right));
  }

  deleteTableRow(sec: number, parentPara: number, controlIdx: number, rowIdx: number): { ok: boolean; rowCount: number; colCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.deleteTableRow(sec, parentPara, controlIdx, rowIdx));
  }

  deleteTableColumn(sec: number, parentPara: number, controlIdx: number, colIdx: number): { ok: boolean; rowCount: number; colCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.deleteTableColumn(sec, parentPara, controlIdx, colIdx));
  }

  createTable(sec: number, para: number, charOffset: number, rows: number, cols: number): { ok: boolean; paraIdx: number; controlIdx: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.createTable(sec, para, charOffset, rows, cols));
  }

  createTableEx(options: {
    sectionIdx: number;
    paraIdx: number;
    charOffset: number;
    rowCount: number;
    colCount: number;
    treatAsChar?: boolean;
    colWidths?: number[];
    rowHeights?: number[];
  }): { ok: boolean; paraIdx: number; controlIdx: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).createTableEx(JSON.stringify(options)));
  }

  /**
   * [#8262] 표 칸 안 문단에 표를 만든다 — 셀 경로라 깊이에 상관없다.
   * 칸 안 표는 글자처럼 취급만 만든다(한/글 기본값). 반환 `cellPath` 는 안쪽 표 첫 칸까지다.
   */
  createTableInCellByPath(
    sec: number,
    parentPara: number,
    cellPath: CellPathEntry[],
    charOffset: number,
    options: { rowCount: number; colCount: number; colWidths?: number[]; rowHeights?: number[] },
  ): { ok: boolean; cellParaIdx: number; controlIdx: number; cellPath: CellPathEntry[] } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).createTableInCellByPath(
      sec, parentPara, JSON.stringify(cellPath), charOffset, JSON.stringify(options),
    ));
  }

  evaluateTableFormula(sec: number, parentPara: number, controlIdx: number,
    targetRow: number, targetCol: number, formula: string, writeResult: boolean): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.evaluateTableFormula(sec, parentPara, controlIdx, targetRow, targetCol, formula, writeResult);
  }

  // ─── [hwpx-cowork] 한/글 2022 표 기능(h2022 표 영역, 2026-11-11) ───────────────────────────
  /** 셀 블록(격자 행·열 포함 범위)의 너비 또는 높이를 같게(한/글 셀 너비를 같게 W / 셀 높이를 같게 H).
   *  엔진 equalizeTableCellSizes — 브리지 이름은 변경 동사 감사(mutation-routing-guard)가 잡도록 resize… 로 둔다. */
  resizeTableCellsEqual(sec: number, parentPara: number, controlIdx: number,
    startRow: number, startCol: number, endRow: number, endCol: number, axis: 'width' | 'height',
  ): { ok: boolean; rowCount: number; colCount: number; cellMap: number[] } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).equalizeTableCellSizes(sec, parentPara, controlIdx, startRow, startCol, endRow, endCol, axis));
  }

  /** 셀에 계산식 필드를 넣거나 바꾼다(한/글 계산식·쉬운 계산식·블록 계산식). resultFormat: `%g`·`%.Nf`(+ `,` 세 자리 쉼표). */
  setTableCellFormula(sec: number, parentPara: number, controlIdx: number, cellIdx: number,
    formula: string, resultFormat: string, keepText = false,
  ): { ok: boolean; result: number | null; text: string; formula: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // keepText: 계산식이 없던 칸의 글을 남기고 결과를 앞에 넣는다(한/글 블록 계산 '3x' — 엔진 setTableCellFormulaEx)
    if (keepText) {
      return JSON.parse((this.doc as any).setTableCellFormulaEx(sec, parentPara, controlIdx, cellIdx, formula, resultFormat, true));
    }
    return JSON.parse((this.doc as any).setTableCellFormula(sec, parentPara, controlIdx, cellIdx, formula, resultFormat));
  }

  /** 표 뒤집기(한/글 TableSwap Type 0 상하·1 좌우·2 X↔Y·3 반시계 90°·4 180°·5 시계 90° — 엔진 swapTable). */
  transposeTableSwap(sec: number, parentPara: number, controlIdx: number, kind: number,
  ): { ok: boolean; rowCount: number; colCount: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).swapTable(sec, parentPara, controlIdx, kind));
  }

  /** 표의 계산식 필드를 다시 계산한다(엔진 recalculateTableFormulas). editedCell < 0 이면 모두. */
  updateTableFormulas(sec: number, parentPara: number, controlIdx: number, editedCell: number, paginate: boolean,
  ): { ok: boolean; changed: number[]; cellFlowChanged: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).recalculateTableFormulas(sec, parentPara, controlIdx, editedCell, paginate));
  }

  /** 셀 첫 계산식 필드(없으면 null) — 계산식 대화상자가 지금 식을 보여 줄 때 쓴다. */
  getTableCellFormula(sec: number, parentPara: number, controlIdx: number, cellIdx: number,
  ): { formula: string; resultFormat: string; lastResult: string } | null {
    if (!this.doc) return null;
    const fn = (this.doc as any).getTableCellFormula;
    if (typeof fn !== 'function') return null;
    const r = JSON.parse(fn.call(this.doc, sec, parentPara, controlIdx, cellIdx));
    return r && r.formula !== undefined ? r : null;
  }

  /** 셀들 안 숫자에 1,000 단위 자릿점(쉼표)을 넣거나(insert) 뺀다(한/글 자릿점 넣기/빼기). */
  applyTableThousandsSeparator(sec: number, parentPara: number, controlIdx: number, cellIndices: number[], insert: boolean,
  ): { ok: boolean; changedCells: number[] } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).applyTableThousandsSeparator(sec, parentPara, controlIdx, JSON.stringify(cellIndices), insert));
  }

  /**
   * 커서 위치에 그림을 삽입한다.
   *
   * @param cellPathJson 표 셀 안 삽입 시 cellPath JSON (#1151).
   *   빈 문자열 또는 `'[]'` 면 본문 sibling floating picture 삽입
   *   (한컴 정합, treat_as_char=false). 비어있지 않으면 셀 영역에 floating
   *   picture 삽입 (tac=false, wrap=Square, Page-relative offset). 셀 자체는
   *   비어있는 채로 유지되어 클릭 시 cursor 가 정상 동작한다.
   *   예: `JSON.stringify([{controlIndex:0, cellIndex:2, cellParaIndex:0}])`
   */
  insertPicture(sec: number, paraIdx: number, charOffset: number,
                cellPathJson: string,
                imageData: Uint8Array, width: number, height: number,
                naturalWidthPx: number, naturalHeightPx: number,
                extension: string, description: string = '',
                // [Task #1151 v8 결함 C] 사용자 클릭/드래그 paper-relative 좌표 (HU).
                // 셀 floating 분기에서 사용. undefined 면 셀 좌상단 default (기존 동작).
                paperOffsetXHu?: number, paperOffsetYHu?: number): { ok: boolean; paraIdx: number; controlIdx: number; logicalOffset?: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).insertPicture(
      sec, paraIdx, charOffset, cellPathJson, imageData,
      width, height, naturalWidthPx, naturalHeightPx, extension, description,
      paperOffsetXHu, paperOffsetYHu,
    ));
  }

  /** 띄운 그림을 다른 문단·셀 문단으로 옮겨 붙인다 (다른 쪽으로 끌어 놓기). 셀 경로 `[]` 는 본문. */
  relocateFloatingPicture(srcSec: number, srcPara: number, srcCellPathJson: string, srcControl: number,
                          dstSec: number, dstPara: number, dstCharOffset: number, dstCellPathJson: string,
                          horzOffset: number, vertOffset: number): { ok: boolean; sec: number; paraIdx: number; controlIdx: number; cellPath: CellPathLike } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).relocateFloatingPicture(
      srcSec, srcPara, srcCellPathJson, srcControl, dstSec, dstPara, dstCharOffset, dstCellPathJson,
      horzOffset, vertOffset));
  }

  /**
   * 표 셀 안 문단에 그림을 넣는다 — 서명·도장처럼 셀과 함께 움직여야 하는 그림.
   * insertPicture 의 셀 분기(표 밖 본문 문단에 띄움)와 달리 cellPath 가 가리키는
   * 셀 문단의 컨트롤이 된다(가로 기준 단, 세로 기준 문단). offset 은 그 기준의 HU(음수 허용).
   * 반환 controlIdx 는 셀 문단 안 번호 — 속성은 setCellPicturePropertiesByPath 로 바꾼다.
   */
  insertPictureInCell(sec: number, paraIdx: number, charOffset: number,
                      cellPathJson: string,
                      imageData: Uint8Array, width: number, height: number,
                      naturalWidthPx: number, naturalHeightPx: number,
                      extension: string, description: string = '',
                      offsetXHu?: number, offsetYHu?: number): { ok: boolean; paraIdx: number; controlIdx: number; logicalOffset?: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).insertPictureInCell(
      sec, paraIdx, charOffset, cellPathJson, imageData,
      width, height, naturalWidthPx, naturalHeightPx, extension, description,
      offsetXHu, offsetYHu,
    ));
  }

  /** [hwpx-cowork] 한/글 2022 캐럿에 넣은 그림은 본문·셀·글상자의 문단 안에 글자처럼 남는다. */
  insertPictureAtCaret(
    pos: DocumentPosition, data: Uint8Array, width: number, height: number,
    naturalWidth: number, naturalHeight: number, extension: string, description = '',
  ): DocumentPosition {
    const sec = pos.sectionIndex;
    const para = pos.parentParaIndex ?? pos.paragraphIndex;
    const path = pos.cellPath?.length ? pos.cellPath : pos.parentParaIndex === undefined ? [] : [{
      controlIndex: pos.controlIndex!, cellIndex: pos.cellIndex!, cellParaIndex: pos.cellParaIndex!,
    }];
    const pathJson = JSON.stringify(path);
    return this.runInBatch(() => {
      const result = path.length
        ? this.insertPictureInCell(sec, para, pos.charOffset, pathJson, data, width, height, naturalWidth, naturalHeight, extension, description)
        : this.insertPicture(sec, para, pos.charOffset, pathJson, data, width, height, naturalWidth, naturalHeight, extension, description);
      if (!result.ok) throw new Error('캐럿 위치에 그림을 넣지 못했습니다.');
      const props = { treatAsChar: true, restrictInPage: true, horzRelTo: 'Column', vertRelTo: 'Para' };
      const changed = path.length
        ? this.setCellPicturePropertiesByPath(sec, para, path, result.controlIdx, props)
        : this.setPictureProperties(sec, para, result.controlIdx, props);
      if (!changed.ok) throw new Error('그림에 글자처럼 취급을 적용하지 못했습니다.');
      // [hwpx-cowork] 본문의 글자처럼 취급 전환이 가로 기준을 문단으로 옮긴다. 캐럿 삽입은 한/글처럼 단 기준을 쓴다.
      if (!path.length && !this.setPictureProperties(sec, para, result.controlIdx, { horzRelTo: 'Column' }).ok) {
        throw new Error('그림에 캐럿 기준 배치를 적용하지 못했습니다.');
      }
      return { ...pos, charOffset: result.logicalOffset ?? pos.charOffset + 1, codeGap: undefined };
    });
  }

  /**
   * [Task #2230] 기존 Picture 컨트롤에 이미지를 지정한다 — 그림 미지정
   * placeholder(missing image 컨트롤)의 편집 뷰 그림 삽입.
   * 개체 틀 크기는 유지된다 (한컴 placeholder 는 틀에 그림을 맞춤).
   * cellPathJson 규약은 insertPicture 와 동일 (빈 문자열/"[]" = 본문).
   */
  assignPictureImage(sec: number, parentParaIdx: number, cellPathJson: string,
                     controlIdx: number, imageData: Uint8Array,
                     naturalWidthPx: number, naturalHeightPx: number,
                     extension: string): { ok: boolean; binDataId: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).assignPictureImage(
      sec, parentParaIdx, cellPathJson, controlIdx, imageData,
      naturalWidthPx, naturalHeightPx, extension,
    ));
  }

  // ── 그림 속성 API ─────────────────────────────────────
  getPageControlLayout(pageNum: number): { controls: import('./types').ControlLayoutItem[] } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getPageControlLayout(pageNum));
  }

  getPictureProperties(sec: number, para: number, ci: number): import('./types').PictureProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getPictureProperties(sec, para, ci));
  }

  /** [Task #825] 머리말/꼬리말 안 그림 속성 조회. */
  getHeaderFooterPictureProperties(
    sec: number,
    outerPara: number,
    outerCtrl: number,
    innerPara: number,
    innerCtrl: number,
  ): import('./types').PictureProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(
      (this.doc as any).getHeaderFooterPictureProperties(sec, outerPara, outerCtrl, innerPara, innerCtrl)
    );
  }

  /** [Task #825] 머리말/꼬리말 안 그림 속성 변경. */
  setHeaderFooterPictureProperties(
    sec: number,
    outerPara: number,
    outerCtrl: number,
    innerPara: number,
    innerCtrl: number,
    props: Record<string, unknown>,
  ): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(
      (this.doc as any).setHeaderFooterPictureProperties(
        sec, outerPara, outerCtrl, innerPara, innerCtrl, JSON.stringify(props),
      )
    );
  }

  /** [Task #1138] 표 셀 내 Shape 속성 조회 (by_path). */
  getCellShapePropertiesByPath(
    sec: number,
    parentPara: number,
    cellPath: CellPathLike,
    innerControlIdx: number,
  ): import('./types').ShapeProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(
      (this.doc as any).getCellShapePropertiesByPath(
        sec, parentPara, JSON.stringify(cellPath), innerControlIdx,
      )
    );
  }

  /** [Task #1151 v4] 표 셀 내 Picture 속성 조회 (by_path). Shape 패턴 정합. */
  getCellPicturePropertiesByPath(
    sec: number,
    parentPara: number,
    cellPath: CellPathLike,
    innerControlIdx: number,
  ): import('./types').PictureProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(
      (this.doc as any).getCellPicturePropertiesByPath(
        sec, parentPara, JSON.stringify(cellPath), innerControlIdx,
      )
    );
  }

  /** [Task #1138] 표 셀 내 Shape 속성 변경 (by_path). */
  setCellShapePropertiesByPath(
    sec: number,
    parentPara: number,
    cellPath: CellPathLike,
    innerControlIdx: number,
    props: Record<string, unknown>,
  ): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(
      (this.doc as any).setCellShapePropertiesByPath(
        sec, parentPara, JSON.stringify(cellPath), innerControlIdx, JSON.stringify(props),
      )
    );
  }

  setPictureProperties(sec: number, para: number, ci: number, props: Record<string, unknown>): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.setPictureProperties(sec, para, ci, JSON.stringify(props)));
  }

  /** [Task #1151 v4] 표 셀 내 Picture 속성 변경 (by_path). Shape 패턴 정합. */
  setCellPicturePropertiesByPath(
    sec: number,
    parentPara: number,
    cellPath: CellPathLike,
    innerControlIdx: number,
    props: Record<string, unknown>,
  ): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(
      (this.doc as any).setCellPicturePropertiesByPath(
        sec, parentPara, JSON.stringify(cellPath), innerControlIdx, JSON.stringify(props),
      )
    );
  }

  // ── 차트 데이터 API (#4694) ───────────────────────────
  /** [#4694] 문서의 모든 차트를 문서 순서로 열거한다 — matchChartRef 의 입력. */
  listCharts(): import('./chart-data-target').ChartRefJson[] {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).listCharts());
  }

  /** [#4694] 본문 직속 차트 데이터 조회 (3인자). 컨테이너 안 차트는 ByIndex 를 쓴다. */
  getChartData(sec: number, para: number, ci: number): import('./chart-data-target').ChartDataResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getChartData(sec, para, ci));
  }

  /** [#4694] 문서 순번(0-based)으로 차트 데이터 조회 — 정본 주소. */
  getChartDataByIndex(index: number): import('./chart-data-target').ChartDataResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getChartDataByIndex(index));
  }

  /** [#4694] 본문 직속 차트 데이터 변경 (3인자). */
  setChartData(
    sec: number,
    para: number,
    ci: number,
    edits: import('./chart-data-target').ChartEditsInput,
  ): import('./chart-data-target').SetChartDataResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setChartData(sec, para, ci, JSON.stringify(edits)));
  }

  /** [#4694] 문서 순번(0-based)으로 차트 데이터 변경 — 정본 주소. */
  setChartDataByIndex(
    index: number,
    edits: import('./chart-data-target').ChartEditsInput,
  ): import('./chart-data-target').SetChartDataResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setChartDataByIndex(index, JSON.stringify(edits)));
  }

  /** [hwpx-cowork] 한/글 2022 차트 구성 상태(종류·제목·범례·데이터 레이블·축) — 엔진 h2022_chart.rs */
  getChartFormatByIndex(index: number): import('./h2022-chart-format').ChartFormatState {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getChartFormatByIndex(index));
  }

  /** [hwpx-cowork] 한/글 2022 차트 구성 편집(차트 종류 변경·차트 구성 추가) — ①②에 함께 쓴다 */
  setChartFormatByIndex(
    index: number,
    ops: import('./h2022-chart-format').ChartFormatOps,
  ): { ok: boolean; chart?: number; wrote?: string[]; changed?: boolean; invalid?: { reason: string; message: string }[] } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setChartFormatByIndex(index, JSON.stringify(ops)));
  }

  // ── 수식 속성 API ─────────────────────────────────────
  getEquationProperties(sec: number, para: number, ci: number, cellIdx?: number, cellParaIdx?: number): import('./types').EquationProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getEquationProperties(sec, para, ci, cellIdx ?? -1, cellParaIdx ?? -1));
  }

  getNoteEquationProperties(noteRef: import('./types').NoteControlRef): import('./types').EquationProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getNoteEquationProperties(
      noteRef.kind,
      noteRef.sectionIdx,
      noteRef.paraIdx,
      noteRef.controlIdx,
      noteRef.noteParaIdx,
      noteRef.innerControlIdx,
    ));
  }

  setEquationProperties(sec: number, para: number, ci: number, cellIdx: number | undefined, cellParaIdx: number | undefined, props: Record<string, unknown>): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.setEquationProperties(sec, para, ci, cellIdx ?? -1, cellParaIdx ?? -1, JSON.stringify(props)));
  }

  setNoteEquationProperties(noteRef: import('./types').NoteControlRef, props: Record<string, unknown>): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setNoteEquationProperties(
      noteRef.kind,
      noteRef.sectionIdx,
      noteRef.paraIdx,
      noteRef.controlIdx,
      noteRef.noteParaIdx,
      noteRef.innerControlIdx,
      JSON.stringify(props),
    ));
  }

  renderEquationPreview(script: string, fontSizeHwpunit: number, color: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.renderEquationPreview(script, fontSizeHwpunit, color);
  }

  deletePictureControl(sec: number, para: number, ci: number): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.deletePictureControl(sec, para, ci));
  }

  /** [Task #1171 / PR #1254] 표 셀/글상자 내부 Picture 삭제 (by_path). */
  deleteCellPictureControlByPath(
    sec: number,
    parentPara: number,
    cellPath: CellPathLike,
    innerControlIdx: number,
  ): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(
      (this.doc as any).deleteCellPictureControlByPath(
        sec, parentPara, JSON.stringify(cellPath), innerControlIdx,
      )
    );
  }

  /** 표 셀·글상자 안의 도형을 전체 소유 경로로 삭제한다. */
  deleteCellShapeControlByPath(
    sec: number,
    parentPara: number,
    cellPath: CellPathLike,
    innerControlIdx: number,
  ): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).deleteCellShapeControlByPath(
      sec, parentPara, JSON.stringify(cellPath), innerControlIdx,
    ));
  }

  /** [hwpx-cowork] 2026-12-15 표 셀·글상자 안의 중첩 표를 전체 소유 경로로 삭제한다. */
  deleteCellTableControlByPath(
    sec: number,
    parentPara: number,
    cellPath: CellPathLike,
    innerControlIdx: number,
  ): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).deleteCellTableControlByPath(
      sec, parentPara, JSON.stringify(cellPath), innerControlIdx,
    ));
  }

  createShapeControl(params: Record<string, unknown>): { ok: boolean; paraIdx: number; controlIdx: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.createShapeControl(JSON.stringify(params)));
  }

  getShapeProperties(sec: number, para: number, ci: number): import('./types').ShapeProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getShapeProperties(sec, para, ci));
  }

  getShapeText(sec: number, para: number, ci: number): { ok: boolean; text: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getShapeText(sec, para, ci));
  }

  setShapeProperties(sec: number, para: number, ci: number, props: Record<string, unknown>): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.setShapeProperties(sec, para, ci, JSON.stringify(props)));
  }

  deleteShapeControl(sec: number, para: number, ci: number): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.deleteShapeControl(sec, para, ci));
  }

  deleteEquationControl(sec: number, para: number, ci: number): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.deleteEquationControl(sec, para, ci));
  }

  changeShapeZOrder(
    sec: number,
    para: number,
    ci: number,
    operation: string,
  ): { ok: boolean; zOrder?: number; moves?: { ppi: number; ci: number; before: number; after: number }[] } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.changeShapeZOrder(sec, para, ci, operation));
  }

  /** [#5769 후속] z 순서 절대 대입 — SetZOrderCommand 의 undo/redo 가 쓴다. */
  applyShapeZOrderPairs(sec: number, pairsJson: string): { ok: boolean; applied?: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).applyShapeZOrderPairs(sec, pairsJson));
  }

  /**
   * [#5769 후속1] changeShapeZOrder 가 moves 응답과 절대 대입 쌍을 지원하는가.
   * 구버전 wasm 과 짝이 어긋난 조합을 뮤테이션 **전에** 가린다 — 적용 뒤에
   * 알아채면 실제 변이의 undo 기록을 잃는다(gpt 3차 리뷰).
   */
  hasShapeZOrderInverse(): boolean {
    const doc = this.doc as unknown as Record<string, unknown> | null;
    return typeof doc?.applyShapeZOrderPairs === 'function';
  }

  groupShapes(sec: number, targets: { paraIdx: number; controlIdx: number }[]): { ok: boolean; paraIdx: number; controlIdx: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const json = JSON.stringify({ sectionIdx: sec, targets });
    return JSON.parse((this.doc as any).groupShapes(json));
  }

  insertEquation(sec: number, para: number, charOffset: number, script: string, fontSizeHwpunit: number, color: number): { ok: boolean; paraIdx: number; controlIdx: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).insertEquation(sec, para, charOffset, script, fontSizeHwpunit, color));
  }

  /**
   * [hwpx-cowork] 본문 글자 자리에 차트(한/글 HWPX 꼴 hp:chart + Chart/chartN.xml)를 글자처럼 넣는다.
   * options 를 비우면 한/글 기본 차트(묶은 세로 막대, 항목 4 × 계열 3).
   */
  insertChart(
    sec: number,
    para: number,
    charOffset: number,
    options: Record<string, unknown> = {},
  ): { ok: boolean; paraIdx: number; controlIdx: number; chartIndex: number | null; chartIDRef: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).insertChart(sec, para, charOffset, JSON.stringify(options)));
  }

  promoteOleEquation(sec: number, para: number, ci: number): { ok: boolean; paraIdx: number; controlIdx: number; script: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).promoteOleEquation(sec, para, ci));
  }

  insertFootnote(sec: number, para: number, charOffset: number): { ok: boolean; paraIdx: number; controlIdx: number; footnoteNumber: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).insertFootnote(sec, para, charOffset));
  }

  insertEndnote(sec: number, para: number, charOffset: number): { ok: boolean; paraIdx: number; controlIdx: number; endnoteNumber: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).insertEndnote(sec, para, charOffset));
  }

  // ─── [hwpx-cowork] 한/글 2022 서식·쪽(h2022-format, 2026-11-12) ───
  // 엔진 src/wasm_api/h2022_format.rs·footnote_shape.rs·section_ops 의 바인딩. 쓰기 메서드는 mutation-method-registry 의 MUTATING_METHODS.

  /** 캐럿 문단에 적용되는 단 정의(구역 가운데 다단 포함) */
  getColumnDefAt(sec: number, para: number): Record<string, any> {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getColumnDefAt(sec, para));
  }

  /** 캐럿 문단에 적용되는 단 정의('현재 다단')를 고친다 */
  setColumnDefAt(sec: number, para: number, props: Record<string, unknown>): { ok: boolean; ownerPara: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setColumnDefAt(sec, para, JSON.stringify(props)));
  }

  /** 다단 설정 나누기(BreakColDef) — 새 다단 첫 문단의 캐럿 자리 */
  insertColumnDefBreak(sec: number, para: number, offset: number, props?: Record<string, unknown>): { ok: boolean; para: number; charOffset: number; inserted: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).insertColumnDefBreak(sec, para, offset, props ? JSON.stringify(props) : ''));
  }

  /** 쪽 번호 매기기 읽기(위치·모양·줄표·시작 번호) */
  getPageNumbering(sec: number): Record<string, any> {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getPageNumbering(sec));
  }

  /** 쪽 번호 매기기(PageNumPos) — startNumber 0 은 시작 번호를 건드리지 않음 */
  setPageNumbering(sec: number, position: number, format: number, dash: boolean, startNumber: number): Record<string, any> {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setPageNumbering(sec, position, format, dash, startNumber));
  }

  /** 감추기(문단의 hp:pageHiding) 읽기 */
  getPageHide(sec: number, para: number): Record<string, any> {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getPageHide(sec, para));
  }

  /** 감추기 넣기·고치기(모두 false 면 지움) — 머리말·꼬리말·바탕쪽·테두리·배경·쪽 번호 */
  setPageHide(sec: number, para: number, flags: [boolean, boolean, boolean, boolean, boolean, boolean]): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setPageHide(sec, para, ...flags));
  }

  /** 구역 나누기(BreakSection) — 새 구역 첫 문단 */
  splitSection(sec: number, para: number, offset: number): { ok: boolean; section: number; para: number; charOffset: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).splitSection(sec, para, offset));
  }

  /** 번호·개요 문단 수준 한 단계(−1 위로, +1 아래로) */
  changeParaNumberLevel(sec: number, para: number, delta: number): { ok: boolean; changed: boolean; level?: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).changeParaNumberLevel(sec, para, delta));
  }

  /** 형광펜(한/글 MarkPenShape) — 본문 범위(같은 구역)를 color(#RRGGBB)로 칠한다. '' 이면 그 범위의 형광펜을 지운다 */
  applyMarkpen(sec: number, startPara: number, startOffset: number, endPara: number, endOffset: number, color: string): { ok: boolean; changed: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).applyMarkpen(sec, startPara, startOffset, endPara, endOffset, color));
  }

  /** 형광펜 — 표 칸 문단 한 곳의 범위 */
  applyMarkpenInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellPara: number, startOffset: number, endOffset: number, color: string): { ok: boolean; changed: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).applyMarkpenInCell(sec, parentPara, controlIdx, cellIdx, cellPara, startOffset, endOffset, color));
  }

  /** 형광펜 — 문단 하나(path=표 칸·중첩 표·글상자, hf=머리말·꼬리말, note=각주·미주)의 [from, to) 범위 */
  applyMarkpenTarget(target: Record<string, unknown>, from: number, to: number, color: string): { ok: boolean; changed: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).applyMarkpenTarget(JSON.stringify(target), from, to, color));
  }

  /** 본문 형광펜 범위 목록(형광펜 이동) */
  getMarkpenRanges(sec: number): { ok: boolean; ranges: Array<{ para: number; start: number; end: number; color: string }> } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getMarkpenRanges(sec));
  }

  /** 번호 정의(1부터)의 수준별 값 */
  getNumberingDetail(numberingId: number): { ok: boolean; id: number; startNumber: number; levels: Array<Record<string, any>> } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getNumberingDetail(numberingId));
  }

  /** 문단 번호 사용자 정의 — 수준별 값으로 새 번호 정의를 만든다 */
  createNumberingEx(def: Record<string, unknown>): { ok: boolean; id: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).createNumberingEx(JSON.stringify(def)));
  }

  /** [hwpx-cowork] 2026-12-03 번호 정의(1부터)를 수준별 값으로 그 자리에서 고친다(서식 > 개요 번호 모양). 옛 엔진이면 null */
  replaceNumberingEx(numberingId: number, def: Record<string, unknown>): { ok: boolean; id: number } | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).replaceNumberingEx;
    if (typeof fn !== 'function') return null;
    return JSON.parse(fn.call(this.doc, numberingId, JSON.stringify(def)));
  }

  /** 구역의 각주 모양 */
  getFootnoteShape(sec: number): Record<string, any> {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getFootnoteShape(sec));
  }

  /** 구역의 각주 모양 바꾸기(빠진 키는 그대로) */
  applyFootnoteShape(sec: number, props: Record<string, unknown>): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).applyFootnoteShape(sec, JSON.stringify(props)));
  }

  getEndnoteShape(sec: number): EndnoteShapeSettings {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getEndnoteShape(sec));
  }

  applyEndnoteShape(sec: number, settings: EndnoteShapeSettings): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).applyEndnoteShape(sec, JSON.stringify(settings)));
  }

  getFootnoteInfo(sec: number, para: number, controlIdx: number): { ok: boolean; paraCount: number; totalTextLen: number; number: number; texts: string[] } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getFootnoteInfo(sec, para, controlIdx));
  }

  getFootnoteAtCursor(sec: number, para: number, charOffset: number, direction: 'backward' | 'forward'): FootnoteAtCursorResult {
    if (!this.doc) return { hit: false };
    const getter = (this.doc as any).getFootnoteAtCursor;
    if (typeof getter !== 'function') return { hit: false };
    return JSON.parse(getter.call(this.doc, sec, para, charOffset, direction));
  }

  /** [hwpx-cowork] 2026-12-03 엔진에 각주↔미주 바꾸기(convertNote)가 있는가 */
  hasConvertNote(): boolean {
    return typeof (this.doc as any)?.convertNote === 'function';
  }

  /** [hwpx-cowork] 2026-12-03 본문 각주를 미주로(toEndnote) 또는 미주를 각주로 바꾼다(도구 상자 > 주석) */
  changeNoteKind(sec: number, para: number, controlIdx: number, toEndnote: boolean): { ok: boolean; changed: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).convertNote(sec, para, controlIdx, toEndnote));
  }

  deleteFootnote(sec: number, para: number, controlIdx: number): DeleteFootnoteResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).deleteFootnote(sec, para, controlIdx));
  }

  insertTextInFootnote(sec: number, para: number, controlIdx: number, fnParaIdx: number, charOffset: number, text: string): { ok: boolean; charOffset: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).insertTextInFootnote(sec, para, controlIdx, fnParaIdx, charOffset, text));
  }

  deleteTextInFootnote(sec: number, para: number, controlIdx: number, fnParaIdx: number, charOffset: number, count: number): { ok: boolean; charOffset: number; deletedText: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).deleteTextInFootnote(sec, para, controlIdx, fnParaIdx, charOffset, count));
  }

  splitParagraphInFootnote(sec: number, para: number, controlIdx: number, fnParaIdx: number, charOffset: number, removedParaMeta?: RemovedParaMeta): { ok: boolean; fnParaIndex: number; charOffset: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).splitParagraphInFootnote(sec, para, controlIdx, fnParaIdx, charOffset, serializeParaMeta(removedParaMeta)));
  }

  mergeParagraphInFootnote(sec: number, para: number, controlIdx: number, fnParaIdx: number): { ok: boolean; fnParaIndex: number; charOffset: number; removedParaMeta: RemovedParaMeta } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).mergeParagraphInFootnote(sec, para, controlIdx, fnParaIdx));
  }

  getPageFootnoteInfo(pageNum: number, footnoteIndex: number): { ok: boolean; sectionIdx: number; paraIdx: number; controlIdx: number; sourceType: string } | null {
    if (!this.doc) return null;
    try {
      return JSON.parse((this.doc as any).getPageFootnoteInfo(pageNum, footnoteIndex));
    } catch { return null; }
  }

  pageHasFootnoteFootholds(pageNum: number): boolean {
    if (!this.doc) return false;
    return (this.doc as any).pageHasFootnoteFootholds(pageNum);
  }

  hitTestFootnote(pageNum: number, x: number, y: number): { hit: boolean; footnoteIndex?: number } {
    if (!this.doc) return { hit: false };
    return JSON.parse((this.doc as any).hitTestFootnote(pageNum, x, y));
  }

  hitTestInFootnote(pageNum: number, x: number, y: number): { hit: boolean; fnParaIndex?: number; charOffset?: number; footnoteIndex?: number; cursorRect?: { pageIndex: number; x: number; y: number; height: number } } {
    if (!this.doc) return { hit: false };
    return JSON.parse((this.doc as any).hitTestInFootnote(pageNum, x, y));
  }

  getCursorRectInFootnote(pageNum: number, footnoteIndex: number, fnParaIdx: number, charOffset: number): { pageIndex: number; x: number; y: number; height: number } | null {
    if (!this.doc) return null;
    try {
      return JSON.parse((this.doc as any).getCursorRectInFootnote(pageNum, footnoteIndex, fnParaIdx, charOffset));
    } catch { return null; }
  }

  getNoteEditInfo(sec: number, para: number, controlIdx: number): NoteEditInfo | null {
    if (!this.doc) return null;
    try {
      return JSON.parse((this.doc as any).getNoteEditInfo(sec, para, controlIdx));
    } catch { return null; }
  }

  getCursorRectInNote(sec: number, para: number, controlIdx: number, noteParaIdx: number, charOffset: number): CursorRect | null {
    if (!this.doc) return null;
    try {
      return JSON.parse((this.doc as any).getCursorRectInNote(sec, para, controlIdx, noteParaIdx, charOffset));
    } catch { return null; }
  }

  getParaPropertiesInFootnote(sec: number, para: number, controlIdx: number, fnParaIdx: number): ParaProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getParaPropertiesInFootnote(sec, para, controlIdx, fnParaIdx));
  }

  /** [hwpx-cowork] 2026-12-30 각주·미주에서 고른 글의 글자 서식(자리 = 글자 번호) */
  applyCharFormatInFootnote(sec: number, para: number, controlIdx: number, startPara: number, startOffset: number, endPara: number, endOffset: number, propsJson: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).applyCharFormatInFootnote(sec, para, controlIdx, startPara, startOffset, endPara, endOffset, propsJson);
  }

  /** [hwpx-cowork] 2026-12-30 각주·미주 안 글자의 속성 */
  getCharPropertiesInFootnote(sec: number, para: number, controlIdx: number, fnParaIdx: number, charOffset: number): CharProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getCharPropertiesInFootnote(sec, para, controlIdx, fnParaIdx, charOffset));
  }

  applyParaFormatInFootnote(sec: number, para: number, controlIdx: number, fnParaIdx: number, propsJson: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).applyParaFormatInFootnote(sec, para, controlIdx, fnParaIdx, propsJson);
  }

  moveLineEndpoint(sec: number, para: number, ci: number, sx: number, sy: number, ex: number, ey: number): void {
    if (!this.doc) return;
    (this.doc as any).moveLineEndpoint(sec, para, ci, sx, sy, ex, ey);
  }

  /**
   * [hwpx-cowork] upstream v0.9.2 #9229: 표 칸·글상자·머리말 안 직선의 끝점 이동(경로판).
   * 좌표는 그 직선의 오프셋 기준 HWPUNIT, `cellPath` 는 setCellShapePropertiesByPath 와 같은 경로.
   */
  moveLineEndpointByPath(
    sec: number, parentPara: number, cellPath: CellPathLike, ci: number,
    sx: number, sy: number, ex: number, ey: number,
  ): void {
    if (!this.doc) return;
    (this.doc as any).moveLineEndpointByPath(sec, parentPara, JSON.stringify(cellPath), ci, sx, sy, ex, ey);
  }

  updateConnectorsInSection(sec: number): void {
    if (!this.doc) return;
    (this.doc as any).updateConnectorsInSection(sec);
  }

  ungroupShape(sec: number, para: number, ci: number): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).ungroupShape(sec, para, ci));
  }

  moveVertical(
    sec: number, para: number, charOffset: number,
    delta: number, preferredX: number,
    parentPara: number, controlIdx: number,
    cellIdx: number, cellParaIdx: number,
  ): MoveVerticalResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.moveVertical(
      sec, para, charOffset, delta, preferredX,
      parentPara, controlIdx, cellIdx, cellParaIdx,
    ));
  }

  // ─── 경로 기반 중첩 표 API ─────────────────────────────

  getCursorRectByPath(sec: number, parentPara: number, pathJson: string, charOffset: number): CursorRect {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCursorRectByPath(sec, parentPara, pathJson, charOffset));
  }

  /** [#2021] 경로 기반 커서 좌표 + 페이지 힌트 — 직전 캐럿 페이지를 넘기면 해당
   *  페이지(±1)를 먼저 탐색해 거대 표 문서의 선형 페이지 재빌드를 피한다.
   *  힌트가 틀려도 전체 탐색 fallback으로 좌표는 동일하다. */
  getCursorRectByPathNear(
    sec: number, parentPara: number, pathJson: string, charOffset: number, hintPage: number,
  ): CursorRect {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    if (typeof this.doc.getCursorRectByPathNear !== 'function') {
      // 구버전 wasm 폴백
      return JSON.parse(this.doc.getCursorRectByPath(sec, parentPara, pathJson, charOffset));
    }
    return JSON.parse(
      this.doc.getCursorRectByPathNear(sec, parentPara, pathJson, charOffset, hintPage),
    );
  }

  getCellInfoByPath(sec: number, parentPara: number, pathJson: string): CellInfo {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCellInfoByPath(sec, parentPara, pathJson));
  }

  getTableDimensionsByPath(sec: number, parentPara: number, pathJson: string): TableDimensions {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getTableDimensionsByPath(sec, parentPara, pathJson));
  }

  getTableCellBboxesByPath(sec: number, parentPara: number, pathJson: string): CellBbox[] {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getTableCellBboxesByPath(sec, parentPara, pathJson));
  }

  moveVerticalByPath(
    sec: number, parentPara: number, pathJson: string,
    charOffset: number, delta: number, preferredX: number,
  ): MoveVerticalResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.moveVerticalByPath(
      sec, parentPara, pathJson, charOffset, delta, preferredX,
    ));
  }

  // ─── Selection API ──────────────────────────────────────

  /** [hwpx-cowork] 논리 선택 범위(틈 자리 codeGap 포함) 안에서 화면에 보이는 본문 줄과 표 조각만 칠한다. */
  getVisibleBodySelection(
    pages: number[], start: DocumentPosition, end: DocumentPosition,
  ): SelectionRect[] | null {
    const doc = this.doc as unknown as {
      getBodySelectionOnPageWithGaps?: (page: number, section: number, para: number, offset: number, startGap: number,
        endSection: number, endPara: number, endOffset: number, endGap: number) => string;
      getBodySelectionOnPage?: (page: number, section: number, para: number, offset: number,
        endSection: number, endPara: number, endOffset: number) => string;
    } | null;
    if (!doc?.getBodySelectionOnPageWithGaps && !doc?.getBodySelectionOnPage) return null;
    const gap = (v: number | null | undefined) => (typeof v === 'number' && v >= 0 ? v : -1);
    const result: SelectionRect[] = [];
    for (const page of pages) {
      const projection: { rects: SelectionRect[]; tables: [number, number, number][] } = JSON.parse(
        doc.getBodySelectionOnPageWithGaps
          ? doc.getBodySelectionOnPageWithGaps(
            page, start.sectionIndex, start.paragraphIndex, start.charOffset, gap(start.codeGap),
            end.sectionIndex, end.paragraphIndex, end.charOffset, gap(end.codeGap),
          )
          : doc.getBodySelectionOnPage!(
            page, start.sectionIndex, start.paragraphIndex, start.charOffset,
            end.sectionIndex, end.paragraphIndex, end.charOffset,
          ),
      );
      result.push(...projection.rects);
      for (const [section, paragraph, control] of projection.tables) {
        const cells = this.getTableCellBboxesAtPage(section, paragraph, control, page);
        if (!cells.length) continue;
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (const cell of cells) {
          left = Math.min(left, cell.x);
          top = Math.min(top, cell.y);
          right = Math.max(right, cell.x + cell.w);
          bottom = Math.max(bottom, cell.y + cell.h);
        }
        result.push({ pageIndex: page, x: left, y: top, width: right - left, height: bottom - top });
      }
    }
    return result;
  }

  getSelectionRects(sec: number, startPara: number, startOffset: number, endPara: number, endOffset: number): SelectionRect[] {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getSelectionRects(sec, startPara, startOffset, endPara, endOffset));
  }

  /** [hwpx-cowork] 2026-12-15 틈 자리(codeGap)까지 반영한 본문 선택 사각형 조회. 옛 엔진이면 null */
  getSelectionRectsWithGaps(
    sec: number, startPara: number, startOffset: number, startGap: number | null | undefined,
    endPara: number, endOffset: number, endGap: number | null | undefined,
  ): SelectionRect[] | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).getSelectionRectsWithGaps;
    if (typeof fn !== 'function') return null;
    const gap = (v: number | null | undefined) => (typeof v === 'number' && v >= 0 ? v : -1);
    return JSON.parse(fn.call(this.doc, sec, startPara, startOffset, gap(startGap), endPara, endOffset, gap(endGap)));
  }

  /** [hwpx-cowork] 2026-12-15 틈 자리(codeGap)까지 반영한 셀·글상자 선택 사각형 조회. 옛 엔진이면 null */
  getSelectionRectsInCellByPathWithGaps(
    sec: number, parentPara: number, path: string,
    startCellPara: number, startOffset: number, startGap: number | null | undefined,
    endCellPara: number, endOffset: number, endGap: number | null | undefined,
  ): SelectionRect[] | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).getSelectionRectsInCellByPathWithGaps;
    if (typeof fn !== 'function') return null;
    const gap = (v: number | null | undefined) => (typeof v === 'number' && v >= 0 ? v : -1);
    return JSON.parse(fn.call(
      this.doc, sec, parentPara, path,
      startCellPara, startOffset, gap(startGap),
      endCellPara, endOffset, gap(endGap),
    ));
  }

  getSelectionRectsInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, startCellPara: number, startOffset: number, endCellPara: number, endOffset: number, pageHints?: SelectionPageHints): SelectionRect[] {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return getSelectionRectsInCellWithPageHints(
      this.doc as unknown as CellSelectionRectDocument,
      {
        sectionIdx: sec,
        parentParaIdx: parentPara,
        controlIdx,
        cellIdx,
        startCellParaIdx: startCellPara,
        startCharOffset: startOffset,
        endCellParaIdx: endCellPara,
        endCharOffset: endOffset,
      },
      pageHints,
    );
  }

  getSelectionRectsInCellByPath(sec: number, parentPara: number, path: string, startCellPara: number, startOffset: number, endCellPara: number, endOffset: number, pageHints?: SelectionPageHints): SelectionRect[] {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return getSelectionRectsInCellByPathWithPageHints(
      this.doc as unknown as PathCellSelectionRectDocument,
      {
        sectionIdx: sec,
        parentParaIdx: parentPara,
        path,
        startCellParaIdx: startCellPara,
        startCharOffset: startOffset,
        endCellParaIdx: endCellPara,
        endCharOffset: endOffset,
      },
      pageHints,
    );
  }

  getSelectionRectsInFootnote(pageNum: number, footnoteIndex: number, startFnPara: number, startOffset: number, endFnPara: number, endOffset: number): SelectionRect[] {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getSelectionRectsInFootnote(pageNum, footnoteIndex, startFnPara, startOffset, endFnPara, endOffset));
  }

  deleteRange(sec: number, startPara: number, startOffset: number, endPara: number, endOffset: number): { ok: boolean; paraIdx: number; charOffset: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.deleteRange(sec, startPara, startOffset, endPara, endOffset));
  }

  /**
   * [hwpx-cowork] 2026-12-15 캐럿 틈 자리까지 아는 본문 선택 지우기 — 범위 안 조판 부호만 지우고(필드는 표지가 범위 안이면 풀어 글을 남긴다)
   * 글은 그 사이만(한/글 2022 실측). gap 음수 = 틈 끝. 옛 엔진이면 null(종전 deleteRange 로).
   */
  /** [hwpx-cowork] 2026-12-15 엔진에 deleteRangeAtCodeGaps 가 있는가 — 있으면 글자 축 지우기 전 검사(checkDeleteRange)를 거치지 않는다 */
  hasDeleteRangeAtCodeGaps(): boolean {
    return typeof (this.doc as any)?.deleteRangeAtCodeGaps === 'function';
  }

  deleteRangeAtCodeGaps(sec: number, startPara: number, startOffset: number, startGap: number, endPara: number, endOffset: number, endGap: number): { ok: boolean; paraIdx: number; charOffset: number; codeGap: number; blocked?: boolean } | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).deleteRangeAtCodeGaps;
    if (typeof fn !== 'function') return null;
    return JSON.parse(fn.call(this.doc, sec, startPara, startOffset, startGap, endPara, endOffset, endGap));
  }

  /** [hwpx-cowork] 2026-12-15 표 칸·캡션·글상자 안 선택 지우기의 틈 자리판 — 엔진에 없으면 null(호출부가 예전 deleteRangeInCellByPath 로) */
  deleteRangeAtCodeGapsByPath(sec: number, parentPara: number, pathJson: string, startPara: number, startOffset: number, startGap: number, endPara: number, endOffset: number, endGap: number): { ok: boolean; paraIdx: number; charOffset: number; codeGap: number; blocked?: boolean } | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).deleteRangeAtCodeGapsByPath;
    if (typeof fn !== 'function') return null;
    return JSON.parse(fn.call(this.doc, sec, parentPara, pathJson, startPara, startOffset, startGap, endPara, endOffset, endGap));
  }

  /** [hwpx-cowork] deleteRange 가 거절할 범위면 문서를 바꾸지 않고 그 오류를 던진다(옛 엔진에는 없음 — 그때는 검사 없이 지나간다) */
  checkDeleteRange(sec: number, startPara: number, startOffset: number, endPara: number, endOffset: number): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const check = (this.doc as any).checkDeleteRange;
    if (typeof check === 'function') check.call(this.doc, sec, startPara, startOffset, endPara, endOffset);
  }

  /** [hwpx-cowork] 구역을 넘는 본문 범위 지우기 — 사이의 구역 나누기를 지워 구역을 앞 구역에 합친다(docs/SECTIONS.md) */
  deleteRangeAcross(startSec: number, startPara: number, startOffset: number, endSec: number, endPara: number, endOffset: number): { ok: boolean; secIdx: number; paraIdx: number; charOffset: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).deleteRangeAcross(startSec, startPara, startOffset, endSec, endPara, endOffset));
  }

  /** [hwpx-cowork] 2026-12-15 구역을 넘는 본문 선택 지우기의 틈 자리판. 옛 엔진이면 null */
  deleteRangeAcrossAtCodeGaps(
    startSec: number, startPara: number, startOffset: number, startGap: number,
    endSec: number, endPara: number, endOffset: number, endGap: number,
  ): { ok: boolean; secIdx: number; paraIdx: number; charOffset: number; codeGap: number; blocked?: boolean } | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).deleteRangeAcrossAtCodeGaps;
    if (typeof fn !== 'function') return null;
    return JSON.parse(fn.call(this.doc, startSec, startPara, startOffset, startGap, endSec, endPara, endOffset, endGap));
  }

  deleteRangeInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, startCellPara: number, startOffset: number, endCellPara: number, endOffset: number): { ok: boolean; paraIdx: number; charOffset: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.deleteRangeInCell(sec, parentPara, controlIdx, cellIdx, startCellPara, startOffset, endCellPara, endOffset));
  }

  // ─── 클립보드 API ──────────────────────────────────────

  copySelection(sec: number, startPara: number, startOffset: number, endPara: number, endOffset: number, startAfterCodes?: boolean): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).copySelection(sec, startPara, startOffset, endPara, endOffset, startAfterCodes);
  }

  /** [hwpx-cowork] 글자 사이에서 선택한 조판 부호만 내부 클립보드에 복사한다. */
  copyCodeGap(target: CodeControlTarget, charOffset: number, first: number, last: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).copyCodeGap(target.sec, target.para, JSON.stringify(target.cellPath ?? []), charOffset, first, last);
  }

  /** [hwpx-cowork] 구역을 넘는 본문 범위 복사 — 넘는 구역 나누기를 실제 구역 정의째 싣는다(붙이면 구역이 나뉜다) */
  /** [hwpx-cowork] 2026-12-15 본문 캐럿 두 자리(논리 자리 + 틈 자리)로 복사 — 범위 밖 조판 부호를 담지 않는다. 옛 엔진이면 null */
  copySelectionAtCodeGaps(sec: number, startPara: number, startLogical: number, startGap: number | null | undefined,
    endPara: number, endLogical: number, endGap: number | null | undefined): string | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).copySelectionAtCodeGaps;
    if (typeof fn !== 'function') return null;
    const g = (v: number | null | undefined) => (typeof v === 'number' ? v : -1);
    return fn.call(this.doc, sec, startPara, startLogical, g(startGap), endPara, endLogical, g(endGap));
  }

  copySelectionAcross(startSec: number, startPara: number, startOffset: number, endSec: number, endPara: number, endOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).copySelectionAcross(startSec, startPara, startOffset, endSec, endPara, endOffset);
  }

  /** [hwpx-cowork] 2026-12-15 구역을 넘는 본문 선택 영역의 틈 자리 복사. 옛 엔진이면 null */
  copySelectionAcrossAtCodeGaps(
    startSec: number, startPara: number, startLogical: number, startGap: number | null | undefined,
    endSec: number, endPara: number, endLogical: number, endGap: number | null | undefined,
  ): string | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).copySelectionAcrossAtCodeGaps;
    if (typeof fn !== 'function') return null;
    const g = (v: number | null | undefined) => (typeof v === 'number' && v >= 0 ? v : -1);
    return fn.call(this.doc, startSec, startPara, startLogical, g(startGap), endSec, endPara, endLogical, g(endGap));
  }

  copySelectionInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, startCellPara: number, startOffset: number, endCellPara: number, endOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.copySelectionInCell(sec, parentPara, controlIdx, cellIdx, startCellPara, startOffset, endCellPara, endOffset);
  }

  copySelectionInCellByPath(sec: number, parentPara: number, pathJson: string, startCellPara: number, startOffset: number, endCellPara: number, endOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).copySelectionInCellByPath(sec, parentPara, pathJson, startCellPara, startOffset, endCellPara, endOffset);
  }

  /** [hwpx-cowork] 2026-12-15 표 칸·캡션·글상자 안 선택 영역의 틈 자리·논리 오프셋 복사. 옛 엔진이면 null */
  copySelectionInCellAtCodeGaps(
    sec: number, parentPara: number, pathJson: string,
    startCellPara: number, startLogical: number, startGap: number | null | undefined,
    endCellPara: number, endLogical: number, endGap: number | null | undefined,
  ): string | null {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).copySelectionInCellAtCodeGaps;
    if (typeof fn !== 'function') return null;
    const g = (v: number | null | undefined) => (typeof v === 'number' && v >= 0 ? v : -1);
    return fn.call(
      this.doc, sec, parentPara, pathJson,
      startCellPara, startLogical, g(startGap),
      endCellPara, endLogical, g(endGap),
    );
  }

  pasteInternal(sec: number, para: number, charOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.pasteInternal(sec, para, charOffset);
  }

  pasteInternalInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.pasteInternalInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset);
  }

  pasteInternalInCellByPath(sec: number, parentPara: number, pathJson: string, charOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).pasteInternalInCellByPath(sec, parentPara, pathJson, charOffset);
  }

  hasInternalClipboard(): boolean {
    if (!this.doc) return false;
    return this.doc.hasInternalClipboard();
  }

  getClipboardText(): string {
    if (!this.doc) return '';
    return this.doc.getClipboardText();
  }

  // [Task #1161] cellPathJson: 셀/글상자 안 picture 복사 시 다단계 경로
  // (`[{controlIndex,cellIndex,cellParaIndex},...]`). 빈 문자열이면 본문.
  copyControl(sec: number, para: number, ci: number, cellPathJson = ''): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.copyControl(sec, para, cellPathJson, ci);
  }

  // [hwpx-cowork] A multiple-object selection is one clipboard payload.
  copyControls(targets: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.copyControls(targets);
  }

  exportClipboardFragmentHtml(): string {
    return this.doc?.exportClipboardFragmentHtml() ?? '';
  }

  exportControlHtml(sec: number, para: number, ci: number, cellPathJson = ''): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.exportControlHtml(sec, para, cellPathJson, ci);
  }

  getControlImageData(sec: number, para: number, ci: number, cellPathJson = ''): Uint8Array {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getControlImageData(sec, para, cellPathJson, ci);
  }

  getControlImageMime(sec: number, para: number, ci: number, cellPathJson = ''): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getControlImageMime(sec, para, cellPathJson, ci);
  }

  clipboardHasControl(): boolean {
    if (!this.doc) return false;
    return this.doc.clipboardHasControl();
  }

  // [hwpx-cowork] Ctrl+C on a cell block uses the portable table fragment.
  copyCellBlock(sec: number, para: number, path: string, startRow: number, startCol: number, endRow: number, endCol: number): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.copyCellBlock(sec, para, path, startRow, startCol, endRow, endCol);
  }

  exportCellBlockHtml(): string {
    return this.doc?.exportCellBlockHtml() ?? '';
  }

  canPasteCells(sec: number, para: number, path: string, format: string, bytes: Uint8Array): boolean {
    return this.doc?.canPasteCells(sec, para, path, format, bytes) ?? false;
  }

  pasteCells(sec: number, para: number, path: string, offset: number, format: string, bytes: Uint8Array, mode: string, origin: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.pasteCells(sec, para, path, offset, format, bytes, mode, origin);
  }

  // [hwpx-cowork] Snapshot the internal clipboard before a cut edits the source.
  exportClipboardHwpx(): Uint8Array {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).exportClipboardHwpx();
  }

  // [hwpx-cowork] 같은 PC 의 한/글 원본 형식 변환용 조각 — 스타일 정의를 붙여넣기 비교 기준으로 바꿔
  // 붙인 글의 글꼴·크기가 받는 문서 스타일로 바뀌지 않게 한다. 엔진에 없으면 웹 조각.
  exportClipboardHwpxHancom(): Uint8Array {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).exportClipboardHwpxHancom;
    return typeof fn === 'function' ? fn.call(this.doc) : (this.doc as any).exportClipboardHwpx();
  }

  // [hwpx-cowork] 한글 Ctrl+V 가 읽는 문서모델(hwpjson) 보드 HTML. 엔진이 없으면 빈 문자열.
  exportClipboardHancomHtml(): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).exportClipboardHancomHtml;
    return typeof fn === 'function' ? fn.call(this.doc) : '';
  }

  // [hwpx-cowork] Cross-document clipboard with native controls and resources.
  canReadNativeClipboard(bytes: Uint8Array): boolean {
    // Read before starting an undoable edit so malformed clipboard data can fall back to HTML.
    try {
      const fragment = new HwpDocument(bytes);
      fragment.free();
      return true;
    } catch {
      return false;
    }
  }

  pasteDocumentFragment(sec: number, para: number, path: string, offset: number, bytes: Uint8Array): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).pasteDocumentFragment(sec, para, path, offset, bytes);
  }

  // [hwpx-cowork] Portable, lossless Alt+C format definitions, no body content.
  exportFormatBrush(sec: number, para: number, path: string, offset: number): Uint8Array {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).exportFormatBrush(sec, para, path, offset);
  }

  getFormatBrushInfo(sec: number, para: number, path: string, offset: number): import('../engine/format-brush').FormatBrushInfo {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getFormatBrushInfo(sec, para, path, offset));
  }

  applyFormatBrush(targets: string, bytes: Uint8Array, mode: string): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).applyFormatBrush(targets, bytes, mode));
  }

  // [hwpx-cowork] 2026-11-23 한/글 클립보드 문서모델 → HWPX 조각(붙여넣기 경로를 Hwp Native 와 같게)
  hwpJsonToHwpx(json: string): Uint8Array | null {
    const doc = this.doc as unknown as { hwpJsonToHwpx?: (json: string) => Uint8Array } | null;
    return doc && typeof doc.hwpJsonToHwpx === 'function' ? doc.hwpJsonToHwpx(json) : null;
  }

  // [hwpx-cowork] All browser clipboard formats enter the same foreign-document
  // importer. Only an explicit page choice may reframe a nonempty destination.
  inspectClipboard(bytes: Uint8Array): { page: PageDef; width: number } {
    return inspectClipboardDocument(HwpDocument, bytes);
  }

  canAdoptDocumentFragment(sec: number, para: number, path: string, offset: number): boolean {
    return !!this.doc?.canAdoptDocumentFragment(sec, para, path, offset);
  }

  htmlClipboardFragment(html: string, page: PageDef): Uint8Array {
    const doc = HwpDocument.createEmpty();
    try {
      doc.createBlankDocument();
      doc.setPageDef(0, JSON.stringify(page));
      doc.pasteHtml(0, 0, 0, html);
      return doc.exportHwpx();
    } finally { doc.free(); }
  }

  pasteClipboardWithPage(sec: number, para: number, path: string, offset: number, bytes: Uint8Array, mode: ClipboardPageMode, gap?: number | null): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return pasteClipboardWithPage(HwpDocument, this.doc, sec, para, path, offset, bytes, mode,
      (s, p, route, at, source) => this.withPasteCodeGap(route === '[]' && s === sec && p === para && at === offset ? gap : null,
        () => this.pasteDocumentFragment(s, p, route, at, source)));
  }

  /** [hwpx-cowork] 2026-12-15 본문 붙여넣기의 캐럿 부호 틈 자리를 엔진에 걸고 붙인다 — 캐럿 뒤 숨은 부호(틈 끝 캐럿)의 앞뒤를
   * 글자 입력·Enter 와 같게(한/글 2022 대조). 옛 엔진이면 그냥 붙인다. */
  withPasteCodeGap<T>(gap: number | null | undefined, paste: () => T): T {
    const set = (this.doc as any)?.setPasteCodeGap;
    if (typeof set !== 'function' || typeof gap !== 'number') return paste();
    set.call(this.doc, gap);
    try { return paste(); } finally { set.call(this.doc, -1); }
  }

  /** [hwpx-cowork] 2026-12-15 편집기 자체 클립보드의 본문 붙여넣기 — 논리 위치 + 부호 틈 자리 */
  pasteInternalAtCodeGap(sec: number, para: number, charOffset: number, gap: number | null | undefined): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).pasteInternalAtCodeGap;
    if (typeof fn !== 'function') return this.doc.pasteInternal(sec, para, charOffset);
    return fn.call(this.doc, sec, para, charOffset, typeof gap === 'number' ? gap : -1);
  }

  pasteHwpJsonFragment(sec: number, para: number, path: string, offset: number, json: string, gap?: number | null): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.withPasteCodeGap(path === '[]' ? gap : null, () => (this.doc as any).pasteHwpJsonFragment(sec, para, path, offset, json));
  }

  pasteControl(sec: number, para: number, charOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.pasteControl(sec, para, charOffset);
  }

  exportSelectionHtml(sec: number, startPara: number, startOffset: number, endPara: number, endOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.exportSelectionHtml(sec, startPara, startOffset, endPara, endOffset);
  }

  exportSelectionInCellHtml(sec: number, parentPara: number, controlIdx: number, cellIdx: number, startCellPara: number, startOffset: number, endCellPara: number, endOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.exportSelectionInCellHtml(sec, parentPara, controlIdx, cellIdx, startCellPara, startOffset, endCellPara, endOffset);
  }

  exportSelectionInCellHtmlByPath(sec: number, parentPara: number, pathJson: string, startCellPara: number, startOffset: number, endCellPara: number, endOffset: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).exportSelectionInCellHtmlByPath(sec, parentPara, pathJson, startCellPara, startOffset, endCellPara, endOffset);
  }

  /**
   * 한글 클립보드 문서모델(hwpjson) 붙여넣기.
   *
   * HTML 에는 글꼴 등록·문단모양 정의·쪽 설정이 없어 원본 조판이 재현되지 않는다.
   * 한글이 클립보드 주석에 함께 싣는 문서 모델을 코어가 HWPX 로 옮겨 붙인다.
   * 코어가 이 진입점을 갖고 있지 않은 옛 wasm 에서도 죽지 않도록 존재를 확인한다.
   */
  pasteHwpJson(sec: number, para: number, charOffset: number, json: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const fn = (this.doc as any).pasteHwpJson;
    if (typeof fn !== 'function') return '{"ok":false,"error":"pasteHwpJson 미지원"}';
    return fn.call(this.doc, sec, para, charOffset, json);
  }

  pasteHtml(sec: number, para: number, charOffset: number, html: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.pasteHtml(sec, para, charOffset, html);
  }

  pasteHtmlInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number, html: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.pasteHtmlInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset, html);
  }

  pasteHtmlInCellByPath(sec: number, parentPara: number, pathJson: string, charOffset: number, html: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).pasteHtmlInCellByPath(sec, parentPara, pathJson, charOffset, html);
  }

  // ─── CharShape (서식) API ──────────────────────────────

  getCharPropertiesAt(sec: number, para: number, charOffset: number): CharProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCharPropertiesAt(sec, para, charOffset));
  }

  getCellCharPropertiesAt(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, charOffset: number): CharProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCellCharPropertiesAt(sec, parentPara, controlIdx, cellIdx, cellParaIdx, charOffset));
  }

  /** getCellCharPropertiesAt 의 cellPath 변형 — 중첩 셀의 charShapeId 조회. */
  getCellCharPropertiesAtByPath(sec: number, parentPara: number, pathJson: string, charOffset: number): CharProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getCellCharPropertiesAtByPath(sec, parentPara, pathJson, charOffset));
  }

  applyCharFormat(sec: number, para: number, startOffset: number, endOffset: number, propsJson: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.applyCharFormat(sec, para, startOffset, endOffset, propsJson);
  }

  getCharShapeRuns(sec: number, para: number, start: number, end: number): CharShapeRun[] {
    return parseCharShapeRuns(requireCharShapeRunsDocument(this.doc).getCharShapeRuns(sec, para, start, end), start, end);
  }

  setCharShapeRuns(sec: number, para: number, start: number, end: number, runs: CharShapeRun[]): string {
    const doc = requireCharShapeRunsDocument(this.doc);
    const json = JSON.stringify(validateCharShapeRuns(runs, start, end));
    return doc.setCharShapeRuns(sec, para, start, end, json);
  }

  getCharShapeRunsInCellByPath(sec: number, para: number, path: string, start: number, end: number): CharShapeRun[] {
    return parseCharShapeRuns(requireCharShapeRunsDocument(this.doc).getCharShapeRunsInCellByPath(sec, para, path, start, end), start, end);
  }

  setCharShapeRunsInCellByPath(sec: number, para: number, path: string, start: number, end: number, runs: CharShapeRun[]): string {
    const doc = requireCharShapeRunsDocument(this.doc);
    const json = JSON.stringify(validateCharShapeRuns(runs, start, end));
    return doc.setCharShapeRunsInCellByPath(sec, para, path, start, end, json);
  }

  setCharShapeId(sec: number, para: number, startOffset: number, endOffset: number, charShapeId: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).setCharShapeId(sec, para, startOffset, endOffset, charShapeId);
  }

  applyCharFormatInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, startOffset: number, endOffset: number, propsJson: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.applyCharFormatInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, startOffset, endOffset, propsJson);
  }

  /** applyCharFormatInCell 의 cellPath 변형 — 중첩 셀 선택에 서식을 적용한다. */
  applyCharFormatInCellByPath(sec: number, parentPara: number, pathJson: string, startOffset: number, endOffset: number, propsJson: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).applyCharFormatInCellByPath(sec, parentPara, pathJson, startOffset, endOffset, propsJson);
  }

  setCharShapeIdInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, startOffset: number, endOffset: number, charShapeId: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).setCharShapeIdInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, startOffset, endOffset, charShapeId);
  }

  /** setCharShapeIdInCell 의 cellPath 변형 — 중첩 셀 서식 undo 복원. */
  setCharShapeIdInCellByPath(sec: number, parentPara: number, pathJson: string, startOffset: number, endOffset: number, charShapeId: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).setCharShapeIdInCellByPath(sec, parentPara, pathJson, startOffset, endOffset, charShapeId);
  }

  findOrCreateFontId(name: string): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.findOrCreateFontId(name);
  }

  findOrCreateFontIdForLang(lang: number, name: string): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).findOrCreateFontIdForLang(lang, name) as number;
  }

  // ─── 문단 서식 API ──────────────────────────────────────

  getParaPropertiesAt(sec: number, para: number): ParaProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getParaPropertiesAt(sec, para));
  }

  getCellParaPropertiesAt(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number): ParaProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCellParaPropertiesAt(sec, parentPara, controlIdx, cellIdx, cellParaIdx));
  }

  setNumberingRestart(sec: number, para: number, mode: number, startNum: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).setNumberingRestart(sec, para, mode, startNum);
  }

  getCellParaPropertiesAtByPath(sec: number, parentPara: number, pathJson: string): ParaProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCellParaPropertiesAtByPath(sec, parentPara, pathJson));
  }

  applyParaFormatInCellByPath(sec: number, parentPara: number, pathJson: string, propsJson: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.applyParaFormatInCellByPath(sec, parentPara, pathJson, propsJson);
  }

  setCellParaShapeIdByPath(sec: number, parentPara: number, pathJson: string, paraShapeId: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.setCellParaShapeIdByPath(sec, parentPara, pathJson, paraShapeId);
  }

  applyParaFormat(sec: number, para: number, propsJson: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.applyParaFormat(sec, para, propsJson);
  }

  setParaShapeId(sec: number, para: number, paraShapeId: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).setParaShapeId(sec, para, paraShapeId);
  }

  applyParaFormatInCell(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, propsJson: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.applyParaFormatInCell(sec, parentPara, controlIdx, cellIdx, cellParaIdx, propsJson);
  }

  setCellParaShapeId(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, paraShapeId: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return (this.doc as any).setCellParaShapeId(sec, parentPara, controlIdx, cellIdx, cellParaIdx, paraShapeId);
  }

  /** 머리말/꼬리말 문단의 문단 속성을 조회한다 */
  getParaPropertiesInHf(sec: number, isHeader: boolean, applyTo: number, hfParaIdx: number): ParaProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getParaPropertiesInHf(sec, isHeader, applyTo, hfParaIdx));
  }

  /** 머리말/꼬리말 문단에 문단 서식을 적용한다 */
  applyParaFormatInHf(sec: number, isHeader: boolean, applyTo: number, hfParaIdx: number, propsJson: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.applyParaFormatInHf(sec, isHeader, applyTo, hfParaIdx, propsJson);
  }

  /**
   * 머리말/꼬리말 문단에 필드 마커를 삽입한다 (1=쪽번호, 2=총쪽수, 3=파일이름).
   *
   * `charOffset`은 삽입 뒤 커서 좌표, `insertedAt`/`insertedLength`는 history가
   * 역연산할 실제 모델 텍스트 범위다. inline control 뒤 cursor처럼 둘이 다를 수 있다.
   */
  insertFieldInHf(sec: number, isHeader: boolean, applyTo: number, hfParaIdx: number, charOffset: number, fieldType: number): { ok: boolean; charOffset: number; insertedAt: number; insertedLength: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.insertFieldInHf(sec, isHeader, applyTo, hfParaIdx, charOffset, fieldType));
  }

  applyHfTemplate(sec: number, isHeader: boolean, applyTo: number, templateId: number): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.applyHfTemplate(sec, isHeader, applyTo, templateId));
  }

  // ─── 스타일 API ──────────────────────────────────────

  getStyleList(): Array<{ id: number; name: string; englishName: string; type: number; nextStyleId: number; paraShapeId: number; charShapeId: number }> {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((this.doc as any).getStyleList());
  }

  getStyleDetail(styleId: number): { charProps: import('./types').CharProperties; paraProps: import('./types').ParaProperties } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((this.doc as any).getStyleDetail(styleId));
  }

  updateStyle(styleId: number, json: string): boolean {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this.doc as any).updateStyle(styleId, json);
  }

  updateStyleShapes(styleId: number, charModsJson: string, paraModsJson: string): boolean {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this.doc as any).updateStyleShapes(styleId, charModsJson, paraModsJson);
  }

  createStyle(json: string): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this.doc as any).createStyle(json);
  }

  deleteStyle(styleId: number): boolean {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this.doc as any).deleteStyle(styleId);
  }

  // ─── 번호/글머리표 API ─────────────────────────────────

  getNumberingList(): Array<{ id: number; levelFormats: string[]; startNumber: number }> {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((this.doc as any).getNumberingList());
  }

  getBulletList(): Array<{ id: number; char: string; rawCode: number }> {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((this.doc as any).getBulletList());
  }

  ensureDefaultNumbering(): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this.doc as any).ensureDefaultNumbering();
  }

  createNumbering(json: string): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this.doc as any).createNumbering(json);
  }

  ensureDefaultBullet(bulletChar: string): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this.doc as any).ensureDefaultBullet(bulletChar);
  }

  getStyleAt(sec: number, para: number): { id: number; name: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((this.doc as any).getStyleAt(sec, para));
  }

  getCellStyleAt(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number): { id: number; name: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((this.doc as any).getCellStyleAt(sec, parentPara, controlIdx, cellIdx, cellParaIdx));
  }

  /** [hwpx-cowork] reset: 직접 서식을 버리고 스타일로 되돌린다(블록을 잡고 적용 — 한/글 실측) */
  applyStyle(sec: number, para: number, styleId: number, reset = false): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((this.doc as any).applyStyle(sec, para, styleId, reset));
  }

  applyCellStyle(sec: number, parentPara: number, controlIdx: number, cellIdx: number, cellParaIdx: number, styleId: number, reset = false): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((this.doc as any).applyCellStyle(sec, parentPara, controlIdx, cellIdx, cellParaIdx, styleId, reset));
  }

  /** [hwpx-cowork] 2026-12-22 중첩 표 칸 문단의 스타일(경로 JSON). */
  applyCellStyleByPath(sec: number, parentPara: number, pathJson: string, styleId: number, reset = false): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as unknown as {
      applyCellStyleByPath(sec: number, para: number, path: string, styleId: number, reset: boolean): string;
    }).applyCellStyleByPath(sec, parentPara, pathJson, styleId, reset));
  }

  // ─── 보기 옵션 API ──────────────────────────────────

  setShowParagraphMarks(enabled: boolean): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.setShowParagraphMarks(enabled);
  }

  /** 문단부호 표시 여부 반환 */
  getShowParagraphMarks(): boolean {
    if (!this.doc) return false;
    return (this.doc as any).getShowParagraphMarks();
  }

  /** 조판부호 표시 여부 반환 */
  getShowControlCodes(): boolean {
    if (!this.doc) return false;
    return (this.doc as any).getShowControlCodes();
  }

  setShowControlCodes(enabled: boolean): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.setShowControlCodes(enabled);
  }

  getShowTransparentBorders(): boolean {
    if (!this.doc) return false;
    return this.doc.getShowTransparentBorders();
  }

  setShowTransparentBorders(enabled: boolean): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.setShowTransparentBorders(enabled);
  }

  setClipEnabled(enabled: boolean): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.setClipEnabled(enabled);
  }

  // ─── Undo/Redo 스냅샷 API ──────────────────────────

  capturePictureTransform(target: Record<string, unknown>): number {
    const doc = this.doc as any;
    if (!doc || typeof doc.capturePictureTransform !== 'function'
      || typeof doc.swapPictureTransform !== 'function'
      || typeof doc.discardPictureTransform !== 'function') {
      throw new Error('그림 리사이즈 Undo를 지원하는 WASM 빌드가 필요합니다');
    }
    return doc.capturePictureTransform(JSON.stringify(target));
  }

  swapPictureTransform(id: number): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    (this.doc as any).swapPictureTransform(id);
  }

  discardPictureTransform(id: number): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    (this.doc as any).discardPictureTransform(id);
  }

  saveSnapshot(): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.saveSnapshot();
  }

  // [hwpx-cowork] 구형 엔진도 동일한 명령 히스토리에서 복원한다.
  // [hwpx-cowork] 행 추가 때 엔진이 기존 문서의 행 의존성에 맞춰 Undo 범위를 정한다.
  saveInsertRowUndo(section: number, para: number, control: number, after: number): number {
    const doc = this.doc as { saveInsertRowUndo?: (s: number, p: number, c: number, r: number) => number } | null;
    return doc?.saveInsertRowUndo?.(section, para, control, after) ?? this.saveSnapshot();
  }

  /** [hwpx-cowork] 행 하나를 바꾸는 명령의 실행 취소. 엔진이 격자를 인증할 수 없으면 전체 이력을 보존한다. */
  saveTableRowUndo(section: number, para: number, control: number, row: number, action: 'above' | 'below' | 'delete'): number {
    const doc = this.doc as { saveTableRowUndo?: (s: number, p: number, c: number, r: number, action: string) => number } | null;
    return doc?.saveTableRowUndo?.(section, para, control, row, action)
      ?? (action === 'below' ? this.saveInsertRowUndo(section, para, control, row) : this.saveSnapshot());
  }

  /** [hwpx-cowork] 2026-11-29 표 가로 자리만 바꾸는 표 속성의 되돌리기(표 한 개의 칸 밖 속성). 다른 속성이면 전체 스냅샷과 같다. */
  saveTableWidthUndo(section: number, para: number, control: number): number {
    const doc = this.doc as { saveTableWidthUndo?: (s: number, p: number, c: number) => number } | null;
    return doc?.saveTableWidthUndo?.(section, para, control) ?? this.saveSnapshot();
  }

  // [hwpx-cowork] 열 하나를 고치는 정상 명령은 원본 열 단위로 실행 취소한다.
  saveTableColumnUndo(s: number, p: number, c: number, col: number, action: 'left' | 'right' | 'delete'): number {
    const doc = this.doc as { saveTableColumnUndo?: (s: number, p: number, c: number, col: number, action: string) => number } | null;
    return doc?.saveTableColumnUndo?.(s, p, c, col, action) ?? this.saveSnapshot();
  }

  saveTableAttrsUndo(section: number, para: number, control: number, props: Record<string, unknown>): number {
    const doc = this.doc as { saveTableAttrsUndo?: (s: number, p: number, c: number, j: string) => number } | null;
    return doc?.saveTableAttrsUndo?.(section, para, control, JSON.stringify(props)) ?? this.saveSnapshot();
  }

  /** [hwpx-cowork] 2026-11-29 표 한 개의 몇 칸(칸 통째)만 바꾸는 명령의 되돌리기 — 되돌릴 때 행 창으로. 옛 WASM 이면 전체 스냅샷. */
  saveTableCellsUndo(section: number, para: number, control: number, cells: number[]): number {
    const doc = this.doc as { saveTableCellsUndo?: (s: number, p: number, c: number, j: string) => number } | null;
    return doc?.saveTableCellsUndo?.(section, para, control, JSON.stringify(cells)) ?? this.saveSnapshot();
  }

  saveRedoSnapshot(before: number): number {
    const doc = this.doc as { saveRedoSnapshot?: (id: number) => number } | null;
    return doc?.saveRedoSnapshot?.(before) ?? this.saveSnapshot();
  }

  savePageBreakUndo(section: number, para: number, offset: number): number {
    const doc = this.doc as { savePageBreakUndo?: (s: number, p: number, o: number) => number } | null;
    return doc?.savePageBreakUndo?.(section, para, offset) ?? this.saveSnapshot();
  }

  restoreSnapshot(id: number): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.restoreSnapshot(id);
  }

  discardSnapshot(id: number): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.discardSnapshot(id);
  }

  /**
   * [#7002 후속] 코어의 undo 스냅샷 축출 상한. 예산의 유일한 출처다.
   *
   * 구형 WASM(내보내기 없음)에서는 `null` 을 돌려준다 — 호출부가 종전 기본값으로
   * 물러설 수 있게 한다. 상수를 studio 에 복제하지 않는 것이 이 메서드의 목적이다.
   */
  snapshotCapacity(): number | null {
    if (!this.doc) return null;
    const fn = (this.doc as any).snapshotCapacity;
    if (typeof fn !== 'function') return null;
    return fn.call(this.doc);
  }

  // ─── [#5769] 삭제 조각(fragment) API ──────────────────

  tryDeleteWholeBodySelection(start: DocumentPosition, end: DocumentPosition): number | undefined {
    const doc = this.doc as unknown as Partial<BodyRangeApi> | null;
    return doc?.tryDeleteWholeBodySelection?.(start.sectionIndex, start.paragraphIndex, start.charOffset,
      end.paragraphIndex, end.charOffset);
  }

  captureDeleteRange(sectionIdx: number, startPara: number, endPara: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.captureDeleteRange(sectionIdx, startPara, endPara);
  }

  restoreDeleteFragment(id: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.restoreDeleteFragment(id);
  }

  discardDeleteFragment(id: number): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.discardDeleteFragment(id);
  }

  // ─── [#5769 Stage 4] 구역 raw 저널 API ─────────────────

  captureSectionRaw(sectionIdx: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.captureSectionRaw(sectionIdx);
  }

  restoreSectionRaw(id: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.restoreSectionRaw(id);
  }

  discardSectionRaw(id: number): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.discardSectionRaw(id);
  }

  // ─── 머리말/꼬리말 API ──────────────────────────────────

  getHeaderFooter(sectionIdx: number, isHeader: boolean, applyTo: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getHeaderFooter(sectionIdx, isHeader, applyTo);
  }

  createHeaderFooter(sectionIdx: number, isHeader: boolean, applyTo: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.createHeaderFooter(sectionIdx, isHeader, applyTo);
  }

  insertTextInHeaderFooter(sec: number, isHeader: boolean, applyTo: number, hfParaIdx: number, charOffset: number, text: string): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.insertTextInHeaderFooter(sec, isHeader, applyTo, hfParaIdx, charOffset, text);
  }

  deleteTextInHeaderFooter(sec: number, isHeader: boolean, applyTo: number, hfParaIdx: number, charOffset: number, count: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.deleteTextInHeaderFooter(sec, isHeader, applyTo, hfParaIdx, charOffset, count);
  }

  splitParagraphInHeaderFooter(sec: number, isHeader: boolean, applyTo: number, hfParaIdx: number, charOffset: number, removedParaMeta?: RemovedParaMeta): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.splitParagraphInHeaderFooter(sec, isHeader, applyTo, hfParaIdx, charOffset, serializeParaMeta(removedParaMeta));
  }

  mergeParagraphInHeaderFooter(sec: number, isHeader: boolean, applyTo: number, hfParaIdx: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.mergeParagraphInHeaderFooter(sec, isHeader, applyTo, hfParaIdx);
  }

  getHeaderFooterParaInfo(sec: number, isHeader: boolean, applyTo: number, hfParaIdx: number): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.getHeaderFooterParaInfo(sec, isHeader, applyTo, hfParaIdx);
  }

  replaceRangeInHeaderFooter(
    sec: number,
    isHeader: boolean,
    applyTo: number,
    startHfParaIdx: number,
    startOffset: number,
    endHfParaIdx: number,
    endOffset: number,
    replacementText: string,
  ): { ok: boolean; hfParaIndex: number; charOffset: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.replaceRangeInHeaderFooter(
      sec,
      isHeader,
      applyTo,
      startHfParaIdx,
      startOffset,
      endHfParaIdx,
      endOffset,
      replacementText,
    ));
  }

  copySelectionInHeaderFooter(
    sec: number,
    isHeader: boolean,
    applyTo: number,
    startHfParaIdx: number,
    startOffset: number,
    endHfParaIdx: number,
    endOffset: number,
  ): { ok: boolean; text: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.copySelectionInHeaderFooter(
      sec,
      isHeader,
      applyTo,
      startHfParaIdx,
      startOffset,
      endHfParaIdx,
      endOffset,
    ));
  }

  getCharPropertiesInHeaderFooter(
    sec: number,
    isHeader: boolean,
    applyTo: number,
    hfParaIdx: number,
    charOffset: number,
  ): CharProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCharPropertiesInHeaderFooter(
      sec,
      isHeader,
      applyTo,
      hfParaIdx,
      charOffset,
    ));
  }

  applyCharFormatInHeaderFooter(
    sec: number,
    isHeader: boolean,
    applyTo: number,
    startHfParaIdx: number,
    startOffset: number,
    endHfParaIdx: number,
    endOffset: number,
    propsJson: string,
  ): string {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.applyCharFormatInHeaderFooter(
      sec,
      isHeader,
      applyTo,
      startHfParaIdx,
      startOffset,
      endHfParaIdx,
      endOffset,
      propsJson,
    );
  }

  /** 구역 첫 페이지에 투영된 대표 HF 편집 표면의 캐럿 좌표를 반환한다. */
  getCursorRectInHeaderFooter(sec: number, isHeader: boolean, applyTo: number, hfParaIdx: number, charOffset: number, previewPage: number): CursorRect {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getCursorRectInHeaderFooter(sec, isHeader, applyTo, hfParaIdx, charOffset, previewPage));
  }

  getSelectionRectsInHeaderFooter(
    sec: number,
    isHeader: boolean,
    applyTo: number,
    pageNum: number,
    startHfParaIdx: number,
    startOffset: number,
    endHfParaIdx: number,
    endOffset: number,
  ): SelectionRect[] {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getSelectionRectsInHeaderFooter(
      sec,
      isHeader,
      applyTo,
      pageNum,
      startHfParaIdx,
      startOffset,
      endHfParaIdx,
      endOffset,
    ));
  }

  hitTestHeaderFooter(pageNum: number, x: number, y: number): { hit: boolean; isHeader?: boolean; sectionIndex?: number; applyTo?: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.hitTestHeaderFooter(pageNum, x, y));
  }

  /**
   * 이 쪽에서 머리말/꼬리말을 편집할 때 대상이 되는 (구역, applyTo).
   *
   * 좌표 없이 쪽만으로 묻는다 — 히트테스트(`hitTestHeaderFooter`)가 영역 판정 뒤에 쓰는
   * 것과 같은 답이다 (Task #3206).
   */
  getHeaderFooterEditTarget(pageNum: number, isHeader: boolean): { sectionIndex: number; applyTo: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getHeaderFooterEditTarget(pageNum, isHeader));
  }

  /** [hwpx-cowork] 2026-12-29 HF 정의를 고칠 쪽 — sourcePage 에 보이면 그 쪽, 아니면 그 정의가 시작되는 쪽. */
  getHeaderFooterEditPage(sectionIdx: number, isHeader: boolean, applyTo: number, sourcePage: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const doc = this.doc as unknown as {
      getHeaderFooterEditPage?: (sectionIdx: number, isHeader: boolean, applyTo: number, sourcePage: number) => string;
    };
    if (typeof doc.getHeaderFooterEditPage !== 'function') return this.getHeaderFooterPreviewPage(sectionIdx);
    return JSON.parse(doc.getHeaderFooterEditPage(sectionIdx, isHeader, applyTo, sourcePage)).pageIndex;
  }

  /** HF 정의의 대표 편집 페이지. 구버전 WASM은 PageInfo를 훑어 같은 답으로 폴백한다. */
  getHeaderFooterPreviewPage(sectionIdx: number): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const doc = this.doc as unknown as {
      getHeaderFooterPreviewPage?: (sectionIdx: number) => string;
    };
    if (typeof doc.getHeaderFooterPreviewPage === 'function') {
      const result = JSON.parse(doc.getHeaderFooterPreviewPage(sectionIdx));
      if (Number.isSafeInteger(result.pageIndex) && result.pageIndex >= 0) {
        return result.pageIndex;
      }
    }
    for (let pageIndex = 0; pageIndex < this.pageCount; pageIndex++) {
      if (this.getPageInfo(pageIndex).sectionIndex === sectionIdx) return pageIndex;
    }
    throw new Error(`구역 ${sectionIdx}의 대표 HF 편집 페이지를 찾을 수 없습니다`);
  }

  hitTestInHeaderFooter(pageNum: number, isHeader: boolean, x: number, y: number): { hit: boolean; sectionIndex?: number; applyTo?: number; paraIndex?: number; charOffset?: number; cursorRect?: { pageIndex: number; x: number; y: number; height: number } } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.hitTestInHeaderFooter(pageNum, isHeader, x, y));
  }

  hitTestInHeaderFooterTarget(
    pageNum: number,
    sectionIdx: number,
    isHeader: boolean,
    applyTo: number,
    x: number,
    y: number,
  ): { hit: boolean; sectionIndex?: number; applyTo?: number; paraIndex?: number; charOffset?: number; cursorRect?: { pageIndex: number; x: number; y: number; height: number } } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const doc = this.doc as unknown as {
      hitTestInHeaderFooterTarget?: (
        pageNum: number,
        sectionIdx: number,
        isHeader: boolean,
        applyTo: number,
        x: number,
        y: number,
      ) => string;
    };
    if (typeof doc.hitTestInHeaderFooterTarget !== 'function') {
      return this.hitTestInHeaderFooter(pageNum, isHeader, x, y);
    }
    return JSON.parse(doc.hitTestInHeaderFooterTarget(
      pageNum,
      sectionIdx,
      isHeader,
      applyTo,
      x,
      y,
    ));
  }

  renderHeaderFooterEditPreviewToCanvas(
    pageNum: number,
    sectionIdx: number,
    isHeader: boolean,
    applyTo: number,
    canvas: HTMLCanvasElement,
    scale: number,
  ): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const doc = this.doc as unknown as {
      renderHeaderFooterEditPreviewToCanvas?: (
        pageNum: number,
        sectionIdx: number,
        isHeader: boolean,
        applyTo: number,
        canvas: HTMLCanvasElement,
        scale: number,
      ) => void;
    };
    if (typeof doc.renderHeaderFooterEditPreviewToCanvas !== 'function') {
      throw new Error('현재 WASM은 HF 대표 편집 preview 렌더링을 지원하지 않습니다');
    }
    withCanvasFontResolution(this.hostCanvasFonts, () => doc.renderHeaderFooterEditPreviewToCanvas!(
      pageNum,
      sectionIdx,
      isHeader,
      applyTo,
      canvas,
      scale,
    ));
  }

  deleteHeaderFooter(sectionIdx: number, isHeader: boolean, applyTo: number): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.deleteHeaderFooter(sectionIdx, isHeader, applyTo);
  }

  getHeaderFooterList(currentSectionIdx: number, currentIsHeader: boolean, currentApplyTo: number): { ok: boolean; items: { sectionIdx: number; isHeader: boolean; applyTo: number; label: string }[]; currentIndex: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getHeaderFooterList(currentSectionIdx, currentIsHeader, currentApplyTo));
  }

  toggleHideHeaderFooter(pageIndex: number, isHeader: boolean): { hidden: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.toggleHideHeaderFooter(pageIndex, isHeader));
  }

  navigateHeaderFooterByPage(currentPage: number, isHeader: boolean, direction: number): { ok: boolean; pageIndex?: number; sectionIdx?: number; isHeader?: boolean; applyTo?: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.navigateHeaderFooterByPage(currentPage, isHeader, direction));
  }

  // ─── 필드 API (Task 230) ─────────────────────────────────

  /** 문서 내 모든 필드 목록을 반환한다. */
  getFieldList(): Array<{
    fieldId: number;
    fieldType: string;
    /** 셀 구역 이름(가상 필드)이면 true. `fieldType` 은 누름틀과 셀 필드를 가르지 못한다. */
    cellField: boolean;
    name: string;
    guide: string;
    command: string;
    value: string;
    location: { sectionIndex: number; paraIndex: number; path?: Array<any> };
    startCharIdx?: number;
    endCharIdx?: number;
    editableInForm?: boolean;
  }> {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getFieldList());
  }

  /** field_id로 필드 값을 조회한다. */
  getFieldValue(fieldId: number): { ok: boolean; value: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getFieldValue(fieldId));
  }

  /** 필드 이름으로 값을 조회한다. */
  getFieldValueByName(name: string): { ok: boolean; fieldId: number; value: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).getFieldValueByName(name));
  }

  /** field_id로 필드 값을 설정한다. */
  setFieldValue(fieldId: number, value: string): { ok: boolean; fieldId: number; oldValue: string; newValue: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setFieldValue(fieldId, value));
  }

  /** 필드 이름으로 값을 설정한다. */
  setFieldValueByName(name: string, value: string): { ok: boolean; fieldId: number; oldValue: string; newValue: string } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse((this.doc as any).setFieldValueByName(name, value));
  }

  getHyperlinkContext(target: HyperlinkTarget): HyperlinkContext {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getHyperlinkContext(JSON.stringify(target)));
  }

  /** 문서 순서의 메모 기준 글자 위치. `getMemoList()` 의 위치 필드만 쓴다. */
  getMemoAnchors(): MemoAnchor[] {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.doc.getMemoList());
  }

  insertHyperlink(target: HyperlinkTarget, start: number, end: number, uri: string): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.insertHyperlinkEx(JSON.stringify({ target, start, end, uri }));
  }

  updateHyperlink(target: HyperlinkTarget, fieldId: number, uri: string): boolean {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.updateHyperlinkEx(JSON.stringify({ target, fieldId, uri }));
  }

  /** [hwpx-cowork] 2026-12-03 문서 안 책갈피 링크 달기(엔진 insertHyperlinkEx{bookmark} — 한컴 Command `?이름;0;0;0;`) */
  insertBookmarkHyperlink(target: HyperlinkTarget, start: number, end: number, bookmark: string): number {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.insertHyperlinkEx(JSON.stringify({ target, start, end, bookmark }));
  }

  /** [hwpx-cowork] 2026-12-03 책갈피 링크의 대상 책갈피만 바꾸기(엔진 updateHyperlinkEx{bookmark}) */
  updateBookmarkHyperlink(target: HyperlinkTarget, fieldId: number, bookmark: string): boolean {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.updateHyperlinkEx(JSON.stringify({ target, fieldId, bookmark }));
  }

  replaceHyperlinkText(target: HyperlinkTarget, fieldId: number, text: string): boolean {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return this.doc.replaceHyperlinkTextEx(JSON.stringify({ target, fieldId, text }));
  }

  removeHyperlink(target: HyperlinkTarget, fieldId: number, restoreFormatting = false): void {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    this.doc.removeHyperlinkEx(JSON.stringify({ target, fieldId, restoreFormatting }));
  }

  /** 커서 위치의 필드 범위 정보를 조회한다. */
  /** [hwpx-cowork] 2026-12-30 받는 자리와 돌려주는 범위 모두 캐럿 자리다. 엔진의 누름틀 함수는 글자 번호라 여기서 바꾼다. */
  getFieldInfoAt(caret: DocumentPosition): FieldInfoResult {
    const info = this.readFieldInfoAt(toTextPosition(this, caret));
    if (info.startCharIdx === undefined || info.endCharIdx === undefined) return info;
    const { start, end } = toCaretRange(this, caret, info.startCharIdx, info.endCharIdx);
    return { ...info, startCharIdx: start, endCharIdx: end };
  }

  private readFieldInfoAt(pos: DocumentPosition): FieldInfoResult {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    // 중첩 표 (depth > 1): path 기반 API 사용
    if ((pos.cellPath?.length ?? 0) > 1 && pos.parentParaIndex !== undefined) {
      return JSON.parse((this.doc as any).getFieldInfoAtByPath(
        pos.sectionIndex, pos.parentParaIndex, JSON.stringify(pos.cellPath), pos.charOffset,
      ));
    }
    if (pos.parentParaIndex !== undefined && pos.controlIndex !== undefined) {
      return JSON.parse((this.doc as any).getFieldInfoAtInCell(
        pos.sectionIndex, pos.parentParaIndex, pos.controlIndex,
        pos.cellIndex ?? 0, pos.cellParaIndex ?? 0, pos.charOffset,
        pos.isTextBox ?? false,
      ));
    }
    return JSON.parse((this.doc as any).getFieldInfoAt(
      pos.sectionIndex, pos.paragraphIndex, pos.charOffset,
    ));
  }

  /** 커서 위치의 누름틀 필드와 내용을 제거한다. */
  removeFieldAt(caret: DocumentPosition): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    const pos = toTextPosition(this, caret); // [hwpx-cowork] 캐럿 자리 → 글자 번호
    if (pos.parentParaIndex !== undefined && pos.controlIndex !== undefined) {
      return JSON.parse((this.doc as any).removeFieldAtInCell(
        pos.sectionIndex, pos.parentParaIndex, pos.controlIndex,
        pos.cellIndex ?? 0, pos.cellParaIndex ?? 0, pos.charOffset,
        pos.isTextBox ?? false,
      ));
    }
    return JSON.parse((this.doc as any).removeFieldAt(
      pos.sectionIndex, pos.paragraphIndex, pos.charOffset,
    ));
  }

  /** 활성 필드를 설정한다 (안내문 숨김용). 변경 시 true 반환. */
  setActiveField(caret: DocumentPosition): boolean {
    if (!this.doc) return false;
    const pos = toTextPosition(this, caret); // [hwpx-cowork] 캐럿 자리 → 글자 번호
    // 중첩 표 (depth > 1): path 기반 API 사용
    if ((pos.cellPath?.length ?? 0) > 1 && pos.parentParaIndex !== undefined) {
      return (this.doc as any).setActiveFieldByPath(
        pos.sectionIndex, pos.parentParaIndex, JSON.stringify(pos.cellPath), pos.charOffset,
      );
    }
    if (pos.parentParaIndex !== undefined && pos.controlIndex !== undefined) {
      return (this.doc as any).setActiveFieldInCell(
        pos.sectionIndex, pos.parentParaIndex, pos.controlIndex,
        pos.cellIndex ?? 0, pos.cellParaIndex ?? 0, pos.charOffset,
        pos.isTextBox ?? false,
      );
    } else {
      return (this.doc as any).setActiveField(
        pos.sectionIndex, pos.paragraphIndex, pos.charOffset,
      );
    }
  }

  /** 활성 필드를 해제한다 (안내문 다시 표시). */
  clearActiveField(): void {
    if (!this.doc) return;
    (this.doc as any).clearActiveField();
  }

  /** 누름틀 필드 속성을 조회한다. */
  getClickHereProps(fieldId: number): { ok: boolean; guide?: string; memo?: string; name?: string; editable?: boolean } {
    if (!this.doc) return { ok: false };
    return JSON.parse((this.doc as any).getClickHereProps(fieldId));
  }

  /** 누름틀 필드 속성을 수정한다. */
  updateClickHereProps(fieldId: number, guide: string, memo: string, name: string, editable: boolean): { ok: boolean } {
    if (!this.doc) return { ok: false };
    return JSON.parse((this.doc as any).updateClickHereProps(fieldId, guide, memo, name, editable));
  }

  /** 현재 커서 위치에 누름틀 필드를 삽입한다. */
  insertClickHereField(
    caret: DocumentPosition,
    guide: string,
    memo: string,
    name: string,
    editable: boolean,
  ): { ok: boolean; fieldId?: number; charOffset?: number } {
    if (!this.doc) return { ok: false };
    const pos = toTextPosition(this, caret); // [hwpx-cowork] 2026-12-30 캐럿 자리 → 글자 번호, 결과는 다시 캐럿 자리로
    const result = this.insertClickHereFieldAtText(pos, guide, memo, name, editable);
    return result.ok && typeof result.charOffset === 'number' && pos !== caret
      ? { ...result, charOffset: toCaretOffsetAfterObjects(this, caret, result.charOffset) } : result;
  }

  private insertClickHereFieldAtText(
    pos: DocumentPosition, guide: string, memo: string, name: string, editable: boolean,
  ): { ok: boolean; fieldId?: number; charOffset?: number } {
    const doc = this.doc as any;
    if ((pos.cellPath?.length ?? 0) > 1 && pos.parentParaIndex !== undefined) {
      return JSON.parse(doc.insertClickHereFieldByPath(
        pos.sectionIndex,
        pos.parentParaIndex,
        JSON.stringify(pos.cellPath),
        pos.charOffset,
        guide,
        memo,
        name,
        editable,
      ));
    }
    if (pos.parentParaIndex !== undefined && pos.controlIndex !== undefined) {
      return JSON.parse(doc.insertClickHereFieldInCell(
        pos.sectionIndex,
        pos.parentParaIndex,
        pos.controlIndex,
        pos.cellIndex ?? 0,
        pos.cellParaIndex ?? 0,
        pos.charOffset,
        pos.isTextBox ?? false,
        guide,
        memo,
        name,
        editable,
      ));
    }
    return JSON.parse(doc.insertClickHereField(
      pos.sectionIndex,
      pos.paragraphIndex,
      pos.charOffset,
      guide,
      memo,
      name,
      editable,
    ));
  }

  // ─────────────────────────────────────────────
  // 양식 개체(Form Object) API
  // ─────────────────────────────────────────────

  /** 페이지 좌표에서 양식 개체를 찾는다. */
  getFormObjectAt(pageNum: number, x: number, y: number): import('./types').FormObjectHitResult {
    if (!this.doc || typeof (this.doc as any).getFormObjectAt !== 'function') return { found: false };
    return JSON.parse((this.doc as any).getFormObjectAt(pageNum, x, y));
  }

  /** 양식 개체 값을 조회한다. */
  getFormValue(sec: number, para: number, ci: number): import('./types').FormValueResult {
    if (!this.doc || typeof (this.doc as any).getFormValue !== 'function') return { ok: false };
    return JSON.parse((this.doc as any).getFormValue(sec, para, ci));
  }

  /** 양식 개체 값을 설정한다. */
  setFormValue(sec: number, para: number, ci: number, valueJson: string): { ok: boolean } {
    if (!this.doc || typeof (this.doc as any).setFormValue !== 'function') return { ok: false };
    return JSON.parse((this.doc as any).setFormValue(sec, para, ci, valueJson));
  }

  /** 셀 내부 양식 개체 값을 설정한다. */
  setFormValueInCell(sec: number, tablePara: number, tableCi: number, cellIdx: number, cellPara: number, formCi: number, valueJson: string): { ok: boolean } {
    if (!this.doc || typeof (this.doc as any).setFormValueInCell !== 'function') return { ok: false };
    return JSON.parse((this.doc as any).setFormValueInCell(sec, tablePara, tableCi, cellIdx, cellPara, formCi, valueJson));
  }

  getFormActionContext(address: import('../../../rhwp-shared/forms/action-runtime').FormAddress): import('../../../rhwp-shared/forms/action-runtime').FormActionContext {
    if (!this.doc) throw new Error('FORM_ACTION_NO_DOCUMENT');
    return JSON.parse((this.doc as HwpDocument & { getFormActionContext(json: string): string }).getFormActionContext(JSON.stringify(address)));
  }
  applyFormActionUpdates(updates: import('../../../rhwp-shared/forms/action-runtime').FormActionPlan['updates']): void {
    if (!this.doc) throw new Error('FORM_ACTION_NO_DOCUMENT');
    (this.doc as HwpDocument & { applyFormActionUpdates(json: string): void }).applyFormActionUpdates(JSON.stringify(updates));
  }

  /** 양식 개체 상세 정보를 반환한다. */
  getFormObjectInfo(sec: number, para: number, ci: number): import('./types').FormObjectInfoResult {
    if (!this.doc || typeof (this.doc as any).getFormObjectInfo !== 'function') return { ok: false };
    return JSON.parse((this.doc as any).getFormObjectInfo(sec, para, ci));
  }

  // ── 검색/치환 API ──

  /**
   * [#3865] includeCells 를 켜면 표 셀 안의 일반 텍스트 매치도 돌려준다. 그 결과에는
   * cellContext 가 실리므로 호출자는 셀 좌표로 커서를 옮길 수 있어야 한다.
   * 기본값은 종전대로 본문만 — 셀 이동을 못 하는 호출자가 무회귀로 남는다.
   */
  searchText(query: string, fromSec: number, fromPara: number, fromChar: number, forward: boolean, caseSensitive: boolean, includeCells: boolean = false): import('./types').SearchResult {
    if (!this.doc || typeof (this.doc as any).searchText !== 'function') return { found: false };
    return JSON.parse((this.doc as any).searchText(query, fromSec, fromPara, fromChar, forward, caseSensitive, includeCells));
  }

  searchAllText(query: string, caseSensitive: boolean, includeCells: boolean = false): import('./types').SearchHit[] {
    if (!this.doc || typeof (this.doc as any).searchAllText !== 'function') return [];
    return JSON.parse((this.doc as any).searchAllText(query, caseSensitive, includeCells));
  }

  replaceText(sec: number, para: number, charOffset: number, length: number, newText: string): import('./types').ReplaceResult {
    if (!this.doc || typeof (this.doc as any).replaceText !== 'function') return { ok: false };
    return JSON.parse((this.doc as any).replaceText(sec, para, charOffset, length, newText));
  }

  replaceOne(query: string, newText: string, caseSensitive: boolean): import('./types').ReplaceOneResult {
    if (!this.doc || typeof (this.doc as any).replaceOne !== 'function') return { ok: false };
    return JSON.parse((this.doc as any).replaceOne(query, newText, caseSensitive));
  }

  replaceAll(query: string, newText: string, caseSensitive: boolean): import('./types').ReplaceAllResult {
    if (!this.doc || typeof (this.doc as any).replaceAll !== 'function') return { ok: false };
    return JSON.parse((this.doc as any).replaceAll(query, newText, caseSensitive));
  }

  getPositionOfPage(globalPage: number): { ok: boolean; sec?: number; para?: number; charOffset?: number } {
    if (!this.doc || typeof (this.doc as any).getPositionOfPage !== 'function') return { ok: false };
    return JSON.parse((this.doc as any).getPositionOfPage(globalPage));
  }

  getPageOfPosition(sectionIdx: number, paraIdx: number): import('./types').PageOfPositionResult {
    if (!this.doc || typeof (this.doc as any).getPageOfPosition !== 'function') return { ok: false };
    return JSON.parse((this.doc as any).getPageOfPosition(sectionIdx, paraIdx));
  }

  // ── 책갈피 API ──

  getBookmarks(): BookmarkInfo[] {
    if (!this.doc) return [];
    try {
      const json = (this.doc as any).getBookmarks();
      return typeof json === 'string' ? JSON.parse(json) : json;
    } catch { return []; }
  }

  addBookmark(sec: number, para: number, charOffset: number, name: string): { ok: boolean; error?: string } {
    if (!this.doc) return { ok: false, error: '문서가 로드되지 않았습니다' };
    try {
      const json = (this.doc as any).addBookmark(sec, para, charOffset, name);
      return typeof json === 'string' ? JSON.parse(json) : json;
    } catch (e) { return { ok: false, error: String(e) }; }
  }

  deleteBookmark(sec: number, para: number, ctrlIdx: number): { ok: boolean; error?: string } {
    if (!this.doc) return { ok: false, error: '문서가 로드되지 않았습니다' };
    try {
      const json = (this.doc as any).deleteBookmark(sec, para, ctrlIdx);
      return typeof json === 'string' ? JSON.parse(json) : json;
    } catch (e) { return { ok: false, error: String(e) }; }
  }

  renameBookmark(sec: number, para: number, ctrlIdx: number, newName: string): { ok: boolean; error?: string } {
    if (!this.doc) return { ok: false, error: '문서가 로드되지 않았습니다' };
    try {
      const json = (this.doc as any).renameBookmark(sec, para, ctrlIdx, newName);
      return typeof json === 'string' ? JSON.parse(json) : json;
    } catch (e) { return { ok: false, error: String(e) }; }
  }

  // ── [hwpx-cowork] 2026-12-03 표 칸·글상자 경로 자리의 책갈피·수식(입력 메뉴 '넣을 자리', engine/insert-target.ts) ──
  // pathJson = cellPathForEdit 꼴 `[{controlIndex, cellIndex, cellParaIndex}, …]`. 엔진에 API 가 없으면(옛 빌드) 오류.

  private menuInsertApi(name: string): (...args: unknown[]) => string {
    const fn = (this.doc as any)?.[name];
    if (typeof fn !== 'function') throw new Error('이 편집기 엔진에는 표 칸·글상자 자리 넣기가 없습니다.');
    return fn.bind(this.doc);
  }

  hasMenuInsertByPath(): boolean {
    return typeof (this.doc as any)?.addBookmarkByPath === 'function'
      && typeof (this.doc as any)?.insertEquationByPath === 'function';
  }

  addBookmarkByPath(sec: number, parentPara: number, pathJson: string, charOffset: number, name: string): { ok: boolean; error?: string } {
    if (!this.doc) return { ok: false, error: '문서가 로드되지 않았습니다' };
    try {
      return JSON.parse(this.menuInsertApi('addBookmarkByPath')(sec, parentPara, pathJson, charOffset, name));
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  }

  deleteBookmarkByPath(sec: number, parentPara: number, pathJson: string, ctrlIdx: number): { ok: boolean; error?: string } {
    if (!this.doc) return { ok: false, error: '문서가 로드되지 않았습니다' };
    try {
      return JSON.parse(this.menuInsertApi('deleteBookmarkByPath')(sec, parentPara, pathJson, ctrlIdx));
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  }

  renameBookmarkByPath(sec: number, parentPara: number, pathJson: string, ctrlIdx: number, newName: string): { ok: boolean; error?: string } {
    if (!this.doc) return { ok: false, error: '문서가 로드되지 않았습니다' };
    try {
      return JSON.parse(this.menuInsertApi('renameBookmarkByPath')(sec, parentPara, pathJson, ctrlIdx, newName));
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  }

  insertEquationByPath(
    sec: number, parentPara: number, pathJson: string, charOffset: number,
    script: string, fontSizeHwpunit: number, color: number,
  ): { ok: boolean; paraIdx: number; controlIdx: number } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.menuInsertApi('insertEquationByPath')(sec, parentPara, pathJson, charOffset, script, fontSizeHwpunit, color));
  }

  getEquationPropertiesByPath(sec: number, parentPara: number, pathJson: string, controlIdx: number): import('./types').EquationProperties {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.menuInsertApi('getEquationPropertiesByPath')(sec, parentPara, pathJson, controlIdx));
  }

  setEquationPropertiesByPath(sec: number, parentPara: number, pathJson: string, controlIdx: number, props: Record<string, unknown>): { ok: boolean } {
    if (!this.doc) throw new Error('문서가 로드되지 않았습니다');
    return JSON.parse(this.menuInsertApi('setEquationPropertiesByPath')(sec, parentPara, pathJson, controlIdx, JSON.stringify(props)));
  }

}
