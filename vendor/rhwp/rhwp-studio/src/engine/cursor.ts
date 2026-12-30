import { caretLength, toCaretOffset, toTextOffset } from './caret-offset';
import type { DocumentPosition, CursorRect, LineInfo, CellPathEntry, NavContextEntry, CellBbox } from '@/core/types';
import type { TableColumnChange, WasmBridge } from '@/core/wasm-bridge';
// [#2756] 셀 좌표 축 헬퍼는 command.ts 와 단일 정의를 공유한다(축 유도 복제 금지).
import { cellAxisPath, cellPathForEdit, type FocusedCellCursorGeometry } from './command';
// 제외 셀 Set 의 키 형식은 조립하는 쪽과 조회하는 쪽이 반드시 같아야 한다 → 단일 정의.
import { excludedCellKey } from './cell-block-format';
import type { CellSelectionPhase, CellSelectionPoint } from './cell-selection-phase';
import { codeControlTarget } from './input-handler-code-delete';

type CellSelectionReason = 'manual' | 'protected';

/** [Task #6741] undo 복원을 위해 캡처한 셀 블록 선택 상태. */
export type CellBlockSelectionState = {
  readonly sec: number;
  readonly ppi: number;
  readonly ci: number;
  readonly cellPath?: CellPathEntry[];
  readonly anchor: CellSelectionPoint;
  readonly focus: CellSelectionPoint;
  readonly phase: CellSelectionPhase;
  readonly reason: CellSelectionReason;
  readonly excluded: string[];
};

export type HeaderFooterTextPosition = {
  sectionIdx: number;
  isHeader: boolean;
  applyTo: number;
  paraIdx: number;
  charOffset: number;
};

type PictureSelectionRef = {
  sec: number;
  ppi: number;
  ci: number;
  type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole';
  cellIdx?: number;
  cellParaIdx?: number;
  outerTableControlIdx?: number;
  cellPath?: CellPathEntry[];
  noteRef?: any;
  headerFooter?: { kind: 'header' | 'footer'; outerParaIdx: number; outerControlIdx: number };
  /** [Task #2230] 그림 미지정 placeholder — 더블클릭 시 그림 지정 진입. */
  missing?: boolean;
  /** 마우스 hit 당시의 실제 page layout. 동일 주소의 분할 항목 선택에 사용한다. */
  pageIndex?: number;
};

/** [hwpx-cowork] 2026-12-29 두 번·세 번 누르기와 왼쪽 여백 누르기가 고르는 단위 */
export type SelectionUnitKind = 'word' | 'line' | 'paragraph' | 'document';
/** 단위로 고르기를 시작한 자리(끌기에 쓴다) */
export interface UnitSelection { kind: SelectionUnitKind; press: DocumentPosition; start: DocumentPosition; end: DocumentPosition }

/** 커서 상태를 관리한다 */
export class CursorState {
  private position: DocumentPosition = { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
  private rect: CursorRect | null = null;
  /** [#3137] 직전 rect가 현재 공개 pagination의 exact/hit geometry에서 출발했는지 여부. */
  private focusedGeometryValid = false;
  /** fast path로 적용한 마지막 deferred mutation revision. exact 조회 뒤에는 null이다. */
  private focusedGeometryRevision: number | null = null;
  /** mutation 직후 다음 moveTo 한 번에만 소비하는 focused geometry transition. */
  private preparedFocusedGeometry: FocusedCellCursorGeometry | null = null;

  /** 수직 이동 시 원래 X 좌표를 기억 (§6.4.4 preferred X) */
  private preferredX: number | null = null;

  /** 줄 끝 이동 후 경계 위치 판별용 — soft-wrap 줄 경계에서 charEnd == 다음 줄 charStart 동일 문제 해결 */
  private atLineEnd = false;

  /**
   * [hwpx-cowork] 조판 부호 틈 자리 — 캐럿 자리 앞 틈의 폭 없는 부호 가운데 캐럿 앞에 있는 개수(null = 틈 끝, 부호 뒤).
   * 본문 문단에서만 쓴다. 이 값이 가리키는 캐럿 자리(codeGapKey)와 지금 자리가 다르면 버린다 — 자리를 바꾸는 길이 많아
   * 길마다 지우지 않고 updateRect 에서 맞춘다.
   */
  private codeGap: number | null = null;
  private codeGapKey = '';
  /** [hwpx-cowork] 2026-12-15 틈 자리를 화살표 걸음이 정함(`codeGapFromKeys`) */
  private codeGapKeyed = false;

  /** 선택 시작점 (anchor). null이면 선택 없음 */
  private anchor: DocumentPosition | null = null;
  /** 각주/미주 내부 선택 시작점. 본문 anchor와 별도로 관리한다. */
  private fnAnchor: { fnParaIdx: number; charOffset: number } | null = null;
  /** 머리말/꼬리말 내부 선택 시작점. 정의 target까지 함께 소유한다. */
  private hfAnchor: HeaderFooterTextPosition | null = null;

  // ─── 머리말/꼬리말 편집 모드 ──────────────────────────────
  private _headerFooterMode: 'none' | 'header' | 'footer' = 'none';
  private _hfSectionIdx = 0;
  private _hfApplyTo = 0; // 0=Both, 1=Even, 2=Odd
  private _hfParaIdx = 0;
  private _hfCharOffset = 0;
  /** 머리말/꼬리말 정의를 투영해 편집하는 구역 첫 페이지 */
  private _hfPreviewPage = -1;
  /** 편집 모드 진입 전 본문 커서 위치 (탈출 시 복원용) */
  private _savedBodyPosition: DocumentPosition | null = null;

  // ─── 각주 편집 모드 ──────────────────────────────────────
  private _footnoteMode = false;
  /** 각주가 속한 본문 문단 인덱스 */
  private _fnParaIdx = 0;
  /** 각주 컨트롤 인덱스 */
  private _fnControlIdx = 0;
  /** 각주 내 문단 인덱스 */
  private _fnInnerParaIdx = 0;
  /** 각주 내 문자 오프셋 */
  private _fnCharOffset = 0;
  /** 각주가 표시된 페이지 */
  private _fnPageNum = 0;
  /** footnotes 배열 내 인덱스 */
  private _fnFootnoteIndex = 0;
  /** 각주 구역 인덱스 */
  private _fnSectionIdx = 0;

  // ─── F5 셀 블록 선택 ──────────────────────────────────────
  private _cellSelectionMode = false;
  /** 셀 선택 단계: 1=단일셀, 2=범위선택, 3=전체선택 */
  private _cellSelectionPhase: CellSelectionPhase = 1;
  private _cellSelectionReason: CellSelectionReason = 'manual';
  private cellAnchor: { row: number; col: number } | null = null;
  private cellFocus: { row: number; col: number } | null = null;
  /** Ctrl+클릭으로 제외된 셀 ("row,col" 문자열 Set) */
  private excludedCells = new Set<string>();
  /** 셀 선택 모드 시 표의 식별 정보 (sec/ppi/ci/dims) */
  private cellTableCtx: { sec: number; ppi: number; ci: number; rowCount: number; colCount: number; cellPath?: CellPathEntry[] } | null = null;

  // ─── F5 본문 블록 선택 모드 (#220) ────────────────────────
  private _blockSelectionMode = false;
  private _expandPhase = 0; // F3 확장 단계: 0=none, 1=word, 2=sentence, 3=paragraph, 4=section, 5=document

  // ─── 표 객체 선택 ──────────────────────────────────────
  private _tableObjectSelected = false;
  private selectedTableRef: { sec: number; ppi: number; ci: number; cellPath?: CellPathEntry[] } | null = null;

  constructor(private wasm: WasmBridge) {}

  /** 실패한 명령의 논리 편집 상태. WASM handle과 파생 geometry는 복제하지 않는다. */
  recoveryCheckpoint(): { restore(): void; unchanged(): boolean } {
    const read = () => ({
      position: this.position,
      preferredX: this.preferredX,
      atLineEnd: this.atLineEnd,
      anchor: this.anchor,
      fnAnchor: this.fnAnchor,
      hfAnchor: this.hfAnchor,
      _headerFooterMode: this._headerFooterMode,
      _hfSectionIdx: this._hfSectionIdx,
      _hfApplyTo: this._hfApplyTo,
      _hfParaIdx: this._hfParaIdx,
      _hfCharOffset: this._hfCharOffset,
      _hfPreviewPage: this._hfPreviewPage,
      _savedBodyPosition: this._savedBodyPosition,
      _footnoteMode: this._footnoteMode,
      _fnParaIdx: this._fnParaIdx,
      _fnControlIdx: this._fnControlIdx,
      _fnInnerParaIdx: this._fnInnerParaIdx,
      _fnCharOffset: this._fnCharOffset,
      _fnPageNum: this._fnPageNum,
      _fnFootnoteIndex: this._fnFootnoteIndex,
      _fnSectionIdx: this._fnSectionIdx,
      _cellSelectionMode: this._cellSelectionMode,
      _cellSelectionPhase: this._cellSelectionPhase,
      _cellSelectionReason: this._cellSelectionReason,
      cellAnchor: this.cellAnchor,
      cellFocus: this.cellFocus,
      cellTableCtx: this.cellTableCtx,
      _blockSelectionMode: this._blockSelectionMode,
      _expandPhase: this._expandPhase,
      _tableObjectSelected: this._tableObjectSelected,
      selectedTableRef: this.selectedTableRef,
      _pictureObjectSelected: this._pictureObjectSelected,
      selectedPictureRef: this.selectedPictureRef,
      selectedPictureRefs: this.selectedPictureRefs,
      excludedCells: [...this.excludedCells],
    });
    const saved = structuredClone(read());
    const signature = JSON.stringify(saved);
    return {
      restore: () => {
        const state = structuredClone(saved);
        this.position = state.position;
        this.preferredX = state.preferredX;
        this.atLineEnd = state.atLineEnd;
        this.anchor = state.anchor;
        this.fnAnchor = state.fnAnchor;
        this.hfAnchor = state.hfAnchor;
        this._headerFooterMode = state._headerFooterMode;
        this._hfSectionIdx = state._hfSectionIdx;
        this._hfApplyTo = state._hfApplyTo;
        this._hfParaIdx = state._hfParaIdx;
        this._hfCharOffset = state._hfCharOffset;
        this._hfPreviewPage = state._hfPreviewPage;
        this._savedBodyPosition = state._savedBodyPosition;
        this._footnoteMode = state._footnoteMode;
        this._fnParaIdx = state._fnParaIdx;
        this._fnControlIdx = state._fnControlIdx;
        this._fnInnerParaIdx = state._fnInnerParaIdx;
        this._fnCharOffset = state._fnCharOffset;
        this._fnPageNum = state._fnPageNum;
        this._fnFootnoteIndex = state._fnFootnoteIndex;
        this._fnSectionIdx = state._fnSectionIdx;
        this._cellSelectionMode = state._cellSelectionMode;
        this._cellSelectionPhase = state._cellSelectionPhase;
        this._cellSelectionReason = state._cellSelectionReason;
        this.cellAnchor = state.cellAnchor;
        this.cellFocus = state.cellFocus;
        this.cellTableCtx = state.cellTableCtx;
        this._blockSelectionMode = state._blockSelectionMode;
        this._expandPhase = state._expandPhase;
        this._tableObjectSelected = state._tableObjectSelected;
        this.selectedTableRef = state.selectedTableRef;
        this._pictureObjectSelected = state._pictureObjectSelected;
        this.selectedPictureRef = state.selectedPictureRef;
        this.selectedPictureRefs = state.selectedPictureRefs;
        this.excludedCells = new Set(state.excludedCells);
        this.focusedGeometryValid = false;
        this.focusedGeometryRevision = null;
        this.preparedFocusedGeometry = null;
        this.updateRect(true);
      },
      unchanged: () => JSON.stringify(read()) === signature,
    };
  }



  // ─── Selection (선택 영역) ──────────────────────────────

  /** 선택 영역이 있는지 반환한다 */
  hasSelection(): boolean {
    return this.anchor !== null || this.fnAnchor !== null || this.hfAnchor !== null;
  }

  /**
   * [hwpx-cowork] 2026-12-15 고른 것이 없는 선택인가 — 시작·끝이 같은 자리(조판 부호 틈 자리까지). 문서 끝에서 Shift+→ 는 움직이지 못해
   * 이렇게 남는다. 한/글 2022 실측(save-cmp `out/h-sel.json` codes_hangul_all p23 k4 selbs): 그 뒤 Backspace 는 앞 글자를 지운다.
   */
  isCollapsedSelection(): boolean {
    if (!this.anchor || this.fnAnchor !== null || this.hfAnchor !== null) return false;
    if (this.isInCellSelectionMode() || this._blockSelectionMode) return false;
    const focus = this.getPosition();
    return CursorState.comparePositions(this.anchor, focus) === 0
      && (this.anchor.codeGap ?? null) === (focus.codeGap ?? null)
      && !!this.anchor.isTextBox === !!focus.isTextBox;
  }

  /** 선택 영역 (anchor → focus)을 반환한다 */
  getSelection(): { anchor: DocumentPosition; focus: DocumentPosition } | null {
    if (!this.anchor) return null;
    // [hwpx-cowork] 2026-12-15 끝(캐럿) 쪽도 조판 부호 틈 자리째 — 시작(anchor = getPosition())과 같은 꼴. 빠지면 부호 앞에서 끝난 선택이
    // 틈 끝까지로 읽혀 복사가 범위 밖 부호(감추기·새 번호·책갈피 등)까지 담았다(save-cmp r5 붙여넣기, 한/글 2022 실측)
    return { anchor: { ...this.anchor }, focus: this.getPosition() };
  }

  /** 선택 영역을 start < end 순서로 반환한다 */
  getSelectionOrdered(): { start: DocumentPosition; end: DocumentPosition } | null {
    if (!this.anchor) return null;
    const focus = this.getPosition(); // [hwpx-cowork] 2026-12-15 틈 자리째(getSelection 과 같은 까닭)
    let cmp = CursorState.comparePositions(this.anchor, focus);
    // 같은 글자 자리면 틈 자리 차례(없음 = 틈 끝 = 가장 뒤) — Shift+← 로 같은 틈 안에서 고른 선택도 시작·끝이 바르게
    if (cmp === 0) cmp = (this.anchor.codeGap ?? Infinity) <= (focus.codeGap ?? Infinity) ? -1 : 1;
    if (cmp <= 0) {
      return { start: { ...this.anchor }, end: focus };
    } else {
      return { start: focus, end: { ...this.anchor } };
    }
  }

  /** [hwpx-cowork] 글자 자리 하나 안에서 실제로 선택한 조판 부호의 범위. */
  getCodeGapSelection() {
    const anchor = this.anchor;
    if (!anchor) return null;
    const focus = this.getPosition();
    if (anchor.codeGap === focus.codeGap || CursorState.comparePositions(anchor, focus) !== 0) return null;
    const target = codeControlTarget(focus);
    if (!target) return null;
    const n = this.wasm.getCodeGap(target, focus.charOffset)?.codes.length ?? 0;
    const from = anchor.codeGap ?? n;
    const to = focus.codeGap ?? n;
    if (from === to) return null;
    return { target, charOffset: focus.charOffset, first: Math.min(from, to), last: Math.max(from, to) };
  }

  /** 각주/미주 내부 선택 영역을 반환한다. */
  getFootnoteSelection(): {
    anchor: { fnParaIdx: number; charOffset: number };
    focus: { fnParaIdx: number; charOffset: number };
    pageNum: number;
    footnoteIndex: number;
  } | null {
    if (!this.fnAnchor) return null;
    return {
      anchor: { ...this.fnAnchor },
      focus: { fnParaIdx: this._fnInnerParaIdx, charOffset: this._fnCharOffset },
      pageNum: this._fnPageNum,
      footnoteIndex: this._fnFootnoteIndex,
    };
  }

  /** 각주/미주 내부 선택 영역을 start < end 순서로 반환한다. */
  getFootnoteSelectionOrdered(): {
    start: { fnParaIdx: number; charOffset: number };
    end: { fnParaIdx: number; charOffset: number };
    pageNum: number;
    footnoteIndex: number;
  } | null {
    if (!this.fnAnchor) return null;
    const focus = { fnParaIdx: this._fnInnerParaIdx, charOffset: this._fnCharOffset };
    const cmp = CursorState.compareFootnotePositions(this.fnAnchor, focus);
    if (cmp <= 0) {
      return {
        start: { ...this.fnAnchor },
        end: focus,
        pageNum: this._fnPageNum,
        footnoteIndex: this._fnFootnoteIndex,
      };
    }
    return {
      start: focus,
      end: { ...this.fnAnchor },
      pageNum: this._fnPageNum,
      footnoteIndex: this._fnFootnoteIndex,
    };
  }

  /** 머리말/꼬리말 내부 선택 영역을 start < end 순서로 반환한다. */
  getHeaderFooterSelectionOrdered(): {
    start: HeaderFooterTextPosition;
    end: HeaderFooterTextPosition;
    previewPage: number;
  } | null {
    if (!this.hfAnchor || this._headerFooterMode === 'none') return null;
    const focus = this.currentHeaderFooterTextPosition();
    if (!CursorState.sameHeaderFooterTarget(this.hfAnchor, focus)) return null;
    const cmp = CursorState.compareHeaderFooterPositions(this.hfAnchor, focus);
    return cmp <= 0
      ? { start: { ...this.hfAnchor }, end: focus, previewPage: this._hfPreviewPage }
      : { start: focus, end: { ...this.hfAnchor }, previewPage: this._hfPreviewPage };
  }

  /** 현재 위치를 anchor로 설정 (선택 시작) */
  setAnchor(): void {
    if (!this.anchor) {
      this.anchor = this.getPosition();
    }
  }

  /** 현재 각주/미주 내부 위치를 anchor로 설정한다. */
  setFnAnchor(): void {
    if (!this.fnAnchor) {
      this.fnAnchor = {
        fnParaIdx: this._fnInnerParaIdx,
        charOffset: this._fnCharOffset,
      };
    }
  }

  /** 현재 머리말/꼬리말 위치를 anchor로 설정한다. */
  setHfAnchor(): void {
    if (!this.hfAnchor && this._headerFooterMode !== 'none') {
      this.hfAnchor = this.currentHeaderFooterTextPosition();
    }
  }

  hasHeaderFooterSelection(): boolean {
    return this.hfAnchor !== null;
  }

  /**
   * history가 보관한 HF 선택을 현재 문서에 복원한다.
   *
   * target과 양 끝의 문단/오프셋을 모두 확인한 뒤에만 상태를 바꾼다. 조회 실패나 stale
   * 범위는 false로 거절하며, 호출부가 history jump 직후 해제된 상태를 그대로 유지하게 한다.
   */
  selectHeaderFooterRange(
    start: HeaderFooterTextPosition,
    end: HeaderFooterTextPosition,
    previewPage: number,
  ): boolean {
    if (this._headerFooterMode === 'none') return false;
    const current = this.currentHeaderFooterTextPosition();
    if (
      !CursorState.sameHeaderFooterTarget(start, end)
      || !CursorState.sameHeaderFooterTarget(start, current)
    ) return false;

    const valid = (pos: HeaderFooterTextPosition): boolean => {
      if (
        !Number.isInteger(pos.paraIdx)
        || !Number.isInteger(pos.charOffset)
        || pos.paraIdx < 0
        || pos.charOffset < 0
      ) return false;
      try {
        const info = JSON.parse(this.wasm.getHeaderFooterParaInfo(
          pos.sectionIdx,
          pos.isHeader,
          pos.applyTo,
          pos.paraIdx,
        ));
        return pos.paraIdx < Number(info.paraCount)
          && pos.charOffset <= Number(info.charCount);
      } catch {
        return false;
      }
    };
    if (!valid(start) || !valid(end)) return false;

    this.hfAnchor = { ...start };
    this._hfParaIdx = end.paraIdx;
    this._hfCharOffset = end.charOffset;
    if (previewPage >= 0) {
      this._hfPreviewPage = this.resolveHeaderFooterPreviewPage(
        this._headerFooterMode === 'header',
        this._hfSectionIdx,
        this._hfApplyTo,
        previewPage,
      );
    }
    this.updateRect();
    return true;
  }

  /**
   * 선택 범위를 명시적으로 세운다 — anchor 는 `start`, 커서는 `end` (Task #3416).
   *
   * `setAnchor()` 는 "현재 위치에서 선택을 시작한다" 이고 이미 anchor 가 있으면 아무것도 하지
   * 않는다. undo 뒤 복원처럼 **범위 전체를 지정해야 하는** 자리에는 쓸 수 없어 따로 둔다.
   *
   * **두 끝이 모두 현재 문서에서 확인될 때만 세운다.** anchor/focus 의 소유자가 여기이므로
   * "선택은 실재하는 위치를 가리킨다"(#2339)를 지키는 것도 여기 몫이다 — 호출부의 선의에
   * 맡기면 호출부가 하나 늘 때마다 유령 범위가 되살아난다. 세우지 못하면 아무것도 바꾸지
   * 않고 `false` 를 돌려준다(종전 선택 상태 그대로).
   */
  selectRange(
    start: DocumentPosition,
    end: DocumentPosition,
    blockPhase: number | null = null,
  ): boolean {
    if (!this.isVerifiedBodyPosition(start) || !this.isVerifiedBodyPosition(end)) return false;
    this.anchor = { ...start };
    this.position = { ...end };
    // [hwpx-cowork] 2026-12-15 Undo 선택 복원 시 끝 위치의 틈 자리(codeGap)도 함께 복원한다.
    this.adoptCodeGap(end);
    // 범위와 블록 상태를 **한 번에** 세운다. 따로 세우면 그 사이에 "단계는 있는데 범위가 없는"
    // 상태가 생기고, 다음 F3 가 그 단계에서 이어 확장해 엉뚱한 범위를 만든다.
    this._blockSelectionMode = blockPhase !== null;
    this._expandPhase = blockPhase ?? 0;
    this.updateRect();
    return true;
  }

  /**
   * 지금이 F3 블록 선택이면 그 확장 단계, 아니면 `null` (Task #3416).
   *
   * `null` 과 `0` 은 다르다 — `0` 은 "블록 모드인데 아직 확장 전"(F5 로 들어온 직후)이고
   * `null` 은 "블록 모드가 아님"이다. 되살릴 때 이 둘을 같게 취급하면 평범한 드래그 선택이
   * 블록 모드로 되살아난다.
   */
  blockSelectionPhase(): number | null {
    return this._blockSelectionMode ? this._expandPhase : null;
  }

  /**
   * 본문 좌표계에서 **실재가 확인된** 위치인가 (Task #3416).
   *
   * 셀 안 위치(`parentParaIndex`)는 `false` 다 — 확인이 중첩 셀 경로(`cellPath`)를 따라가는
   * 별도 축이라 이 산술로는 실재를 말할 수 없다. "없다" 가 아니라 "이 판정으로는 확인할 수
   * 없다" 는 뜻이고, 확인할 수 없는 위치를 세우지 않는 것이 #2339 의 판단과 같다.
   */
  /**
   * [hwpx-cowork] 2026-12-15 본문 문단의 캐럿 길이 — 본문 캐럿(charOffset)은 논리 자리다(글자처럼 취급한 그림·각주·수식 = 한 칸).
   * getParagraphLength 는 글자 수라, 그런 개체가 든 문단의 '문단 끝'을 그것으로 잡으면 캐럿이 개체 수만큼 앞에 섰다(Ctrl+End·F3·표에서 나가기 등).
   */
  private bodyCaretLength(sec: number, para: number): number {
    return caretLength(this.wasm, { sectionIndex: sec, paragraphIndex: para, charOffset: 0 }, () => this.wasm.getParagraphLength(sec, para));
  }

  /** [hwpx-cowork] 2026-12-15 본문 논리 자리 → 글자 자리(getTextRange 의 축). 바꿀 수 없으면 그대로 */
  private bodyTextOffset(sec: number, para: number, logical: number): number {
    return toTextOffset(this.wasm, { sectionIndex: sec, paragraphIndex: para, charOffset: logical });
  }

  /** [hwpx-cowork] 2026-12-15 본문 글자 자리 → 논리 자리. 글 끝이면 논리 길이(끝에 붙은 개체 뒤) */
  private bodyLogicalOffset(sec: number, para: number, textOffset: number): number {
    return toCaretOffset(this.wasm, { sectionIndex: sec, paragraphIndex: para, charOffset: 0 }, textOffset);
  }

  private isVerifiedBodyPosition(pos: DocumentPosition): boolean {
    if (pos.parentParaIndex !== undefined) return false;
    try {
      const paraCount = this.wasm.getParagraphCount(pos.sectionIndex);
      if (pos.paragraphIndex < 0 || pos.paragraphIndex >= paraCount) return false;
      const len = this.bodyCaretLength(pos.sectionIndex, pos.paragraphIndex);
      return pos.charOffset >= 0 && pos.charOffset <= len;
    } catch {
      // 조회 자체가 실패하면 그 위치를 실재한다고 말할 수 없다.
      return false;
    }
  }

  /** 선택을 해제한다 */
  clearSelection(): void {
    this.anchor = null;
    this.fnAnchor = null;
    this.hfAnchor = null;
  }

  static compareHeaderFooterPositions(
    a: Pick<HeaderFooterTextPosition, 'paraIdx' | 'charOffset'>,
    b: Pick<HeaderFooterTextPosition, 'paraIdx' | 'charOffset'>,
  ): number {
    if (a.paraIdx !== b.paraIdx) return a.paraIdx < b.paraIdx ? -1 : 1;
    if (a.charOffset !== b.charOffset) return a.charOffset < b.charOffset ? -1 : 1;
    return 0;
  }

  private static sameHeaderFooterTarget(
    a: HeaderFooterTextPosition,
    b: HeaderFooterTextPosition,
  ): boolean {
    return a.sectionIdx === b.sectionIdx
      && a.isHeader === b.isHeader
      && a.applyTo === b.applyTo;
  }

  static compareFootnotePositions(
    a: { fnParaIdx: number; charOffset: number },
    b: { fnParaIdx: number; charOffset: number },
  ): number {
    if (a.fnParaIdx !== b.fnParaIdx) return a.fnParaIdx < b.fnParaIdx ? -1 : 1;
    if (a.charOffset !== b.charOffset) return a.charOffset < b.charOffset ? -1 : 1;
    return 0;
  }

  /** 두 DocumentPosition을 비교한다 (-1: a<b, 0: a==b, 1: a>b) */
  static comparePositions(a: DocumentPosition, b: DocumentPosition): number {
    // 본문↔셀 혼합 비교: 셀 컨텍스트가 다르면 parentParaIndex 기준으로 비교
    const aInCell = a.parentParaIndex !== undefined;
    const bInCell = b.parentParaIndex !== undefined;

    if (aInCell && bInCell) {
      // [#2756] 둘 다 셀 내부 — **최내곽 축**으로 비교한다.
      //
      // flat controlIndex/cellIndex/cellParaIndex 는 hit-test 가 cellPath[0](최외곽)에서
      // 채운다(cursor_rect.rs 의 `outer = &ctx.path[0]`). 중첩 표에서 이 셋을 그대로 쓰면
      // 안쪽 셀의 서로 다른 문단이 **같은 위치**로 보여 charOffset 으로 낙하하고, 그 결과
      // 선택 양끝이 뒤바뀐다. 소비자 DeleteSelectionCommand 는 cellParaIndexOf(=안쪽 축)로
      // start/end 를 읽으므로 startPara > endPara 가 되어 savedTexts 가 비고, Rust
      // delete_range_in_cell_by_path 는 start_para != end_para 분기를 타 **선택 범위의
      // 여집합**을 지운다. undo 는 복원할 텍스트가 없어 무효가 된다.
      if (a.parentParaIndex !== b.parentParaIndex) return a.parentParaIndex! < b.parentParaIndex! ? -1 : 1;

      // 셀 경로를 깊이 순으로 비교 — 바깥에서 안쪽으로 진입 순서가 곧 문서 순서다.
      // 각 깊이의 cellParaIndex 는 (중간 깊이) 어느 문단에서 다음 표로 내려갔는지 /
      // (최내곽) 커서가 어느 문단에 있는지를 뜻하므로 두 경우 모두 올바른 정렬 키다.
      const pathA = cellAxisPath(a);
      const pathB = cellAxisPath(b);
      const common = Math.min(pathA.length, pathB.length);
      for (let d = 0; d < common; d++) {
        const ea = pathA[d];
        const eb = pathB[d];
        if (ea.controlIndex !== eb.controlIndex) return ea.controlIndex < eb.controlIndex ? -1 : 1;
        if (ea.cellIndex !== eb.cellIndex) return ea.cellIndex < eb.cellIndex ? -1 : 1;
        if (ea.cellParaIndex !== eb.cellParaIndex) return ea.cellParaIndex < eb.cellParaIndex ? -1 : 1;
      }
      // 공통 구간이 같으면 얕은 쪽(바깥 셀 본문)이 그 문단에서 표로 내려가기 전이므로 앞선다.
      if (pathA.length !== pathB.length) return pathA.length < pathB.length ? -1 : 1;

      // 같은 최내곽 셀·같은 문단: 마지막 루프 반복이 곧 cellParaIndexOf 비교였다.
      if (a.charOffset !== b.charOffset) return a.charOffset < b.charOffset ? -1 : 1;
      return 0;
    }

    if (!aInCell && !bInCell) {
      // 둘 다 본문
      if (a.sectionIndex !== b.sectionIndex) return a.sectionIndex < b.sectionIndex ? -1 : 1;
      if (a.paragraphIndex !== b.paragraphIndex) return a.paragraphIndex < b.paragraphIndex ? -1 : 1;
      if (a.charOffset !== b.charOffset) return a.charOffset < b.charOffset ? -1 : 1;
      return 0;
    }

    // 본문↔셀 혼합: parentParaIndex를 본문 paragraphIndex와 비교
    // [hwpx-cowork] 구역이 다르면 구역 차례가 먼저다(셀 자리도 그 표가 든 구역에 있다)
    if (a.sectionIndex !== b.sectionIndex) return a.sectionIndex < b.sectionIndex ? -1 : 1;
    const aParaRef = aInCell ? a.parentParaIndex! : a.paragraphIndex;
    const bParaRef = bInCell ? b.parentParaIndex! : b.paragraphIndex;
    if (aParaRef !== bParaRef) return aParaRef < bParaRef ? -1 : 1;
    // 같은 문단이면 셀이 본문보다 뒤로 간주
    return aInCell ? 1 : -1;
  }

  /** 현재 커서 위치를 반환한다 */
  getPosition(): DocumentPosition {
    const pos: DocumentPosition = { ...this.position };
    const gap = this.currentCodeGap();
    if (gap !== null) pos.codeGap = gap;
    return pos;
  }

  /**
   * [hwpx-cowork] 2026-12-15 글 넣기(입력·한글 조합·Tab·붙여넣기) 자리 — 화살표로 온 틈 끝(그 자리 모든 부호 뒤) 캐럿은 틈 끝도 숫자로 싣는다
   * (지우기 `tryDeleteCodeControl` 과 같은 규칙). 싣지 않으면 보기를 끈 엔진은 틈 자리를 모르는 캐럿(누른 자리)으로 보고 '하이퍼링크 시작 경계에
   * 친 글 = 링크 밖' 규칙으로 넣어, 화살표로 [하이퍼링크 시작]을 넘어온 캐럿에서 친 글이 링크 앞에 들어갔다(한/글 2022 실측 save-cmp
   * out/h-fields.json codes_hangul_fields 끔 p25 k3 type: 링크 안 'Z마바' — 편집기 '가나Z[링크]'). 보기를 켜면 엔진이 틈 자리를 모르는 캐럿도
   * 틈 끝으로 넣으므로 결과는 같다. 누르기·moveTo 로 온 캐럿은 그대로(링크 밖 규칙).
   */
  getEditPosition(): DocumentPosition {
    const pos = this.getPosition();
    if (pos.codeGap === undefined && this._headerFooterMode === 'none' && !this._footnoteMode && this.codeGapFromKeys()) {
      const g = this.codeGapStops(this.position);
      if (g) pos.codeGap = g.n;
    }
    return pos;
  }

  // ─── [hwpx-cowork] 조판 부호 틈 자리 ─────────────────────────

  private static codeGapKeyOf(p: DocumentPosition): string {
    const cell = p.parentParaIndex === undefined ? ''
      : `${p.parentParaIndex}|${JSON.stringify((p.cellPath ?? []).map((e) => [e.controlIndex, e.cellIndex, e.cellParaIndex]))}|${p.controlIndex}|${p.cellIndex}|${p.cellParaIndex}`;
    return `${p.sectionIndex}|${p.paragraphIndex}|${cell}|${p.charOffset}`;
  }

  /** 지금 캐럿의 틈 자리(본문·표 칸·캡션·글상자 — 틈 끝이 아닐 때만) */
  currentCodeGap(): number | null {
    if (this.codeGap === null || this._headerFooterMode !== 'none' || this._footnoteMode) return null;
    return this.codeGapKey === CursorState.codeGapKeyOf(this.position) ? this.codeGap : null;
  }

  /** 틈 자리를 정한다(null = 틈 끝) */
  setCodeGap(gap: number | null): void {
    this.codeGap = gap;
    this.codeGapKey = CursorState.codeGapKeyOf(this.position);
    this.codeGapKeyed = false;
  }

  /**
   * [hwpx-cowork] 2026-12-15 지금 틈 자리를 화살표 걸음(`stepCodeGap`·`landInCodeGap`)이 정했는지 — 조판 부호 보기를 꺼도 누름틀·메모 표지는
   * 늘 멈출 자리라(`codeGapStops`), 화살표로 온 자리는 틈 자리가 누름틀 안·밖을 정한다(한/글 2022 실측 codes_hangul_all p11 끔: 앞 2 · 안 10 · 뒤 24).
   * 누르기·moveTo 로 온 자리는 false — 포인터 경계 길(누른 x 가 시작 앞·끝 뒤)이 정한다.
   */
  codeGapFromKeys(): boolean {
    return this.codeGapKeyed && this.codeGapKey === CursorState.codeGapKeyOf(this.position);
  }

  /** 캐럿 자리 앞 틈의 캐럿 멈출 자리 — 조판 부호 보기 켬: 모든 자리, 끔: 틈 끝과 늘 보이는 부호(메모·누름틀) 앞 */
  private codeGapStops(pos: DocumentPosition): { n: number; stops: number[] } | null {
    const target = codeControlTarget(pos);
    if (!target) return null;
    const info = this.wasm.getCodeGap?.(target, pos.charOffset);
    if (!info || info.codes.length === 0) return null;
    const n = info.codes.length;
    const stops: number[] = [];
    for (let b = 0; b <= n; b++) {
      if (info.codesView || b === n || !info.codes[b].hidden) stops.push(b);
    }
    return { n, stops };
  }

  /**
   * [hwpx-cowork] 2026-12-15 지정 위치의 앞 틈에서 맨 앞 조판 부호 자리(codeGap)를 반환한다.
   * · includeHidden = true (Ctrl+A 전체 선택 — 한/글 2022 COM 실측): 보기 켬/끔과 무관하게 틈에 부호가 있으면 0(모든 부호 앞).
   * · includeHidden = false (Home·Ctrl+Home·Alt+Home — 한/글 2022 COM 실측): 보기 켬이면 0, 보기 끔이면 첫 비숨김(!hidden) 부호 앞(모두 숨김이면 null = 틈 끝).
   */
  leadingCodeGap(pos: DocumentPosition, includeHidden: boolean): number | null {
    const target = codeControlTarget(pos);
    if (!target) return null;
    const info = this.wasm.getCodeGap?.(target, pos.charOffset);
    if (!info || info.codes.length === 0) return null;
    if (includeHidden || info.codesView) return 0;
    const idx = info.codes.findIndex((c) => !c.hidden);
    return idx >= 0 ? idx : null;
  }

  /** [hwpx-cowork] 2026-12-15 셀·글상자 문단의 캐럿 길이(논리 길이 — 인라인 차트·그림·표·수식 포함). */
  private cellCaretLength(pos: DocumentPosition, fallback: () => number): number {
    const target = codeControlTarget(pos);
    const info = target ? this.wasm.getCodeGap?.(target, 0) : null;
    if (typeof info?.len === 'number') return info.len;
    return fallback();
  }

  /** 틈 안에서 한 걸음 — 옮겼으면 true(글자를 넘는 이동은 호출부가 한다) */
  private stepCodeGap(delta: number): boolean {
    if (this._headerFooterMode !== 'none' || this._footnoteMode) return false;
    const g = this.codeGapStops(this.position);
    if (!g) return false;
    const j = this.currentCodeGap() ?? g.n;
    const next = delta > 0 ? g.stops.find((b) => b > j) : [...g.stops].reverse().find((b) => b < j);
    if (next === undefined) return false;
    this.setCodeGap(next >= g.n ? null : next);
    this.codeGapKeyed = true;
    this.updateRect();
    return true;
  }

  /** 글자를 넘어 새 자리에 왔을 때: 오른쪽으로 왔으면 그 글자 바로 뒤(다음 틈의 첫 멈출 자리), 왼쪽이면 틈 끝(부호 뒤) */
  private landInCodeGap(delta: number): void {
    this.setCodeGap(null);
    this.codeGapKeyed = true;
    if (delta <= 0) return;
    const g = this.codeGapStops(this.position);
    if (g && g.stops[0] < g.n) {
      this.setCodeGap(g.stops[0]);
      this.codeGapKeyed = true;
      this.updateRect();
    }
  }

  /** [hwpx-cowork] 표 칸·캡션·글상자 안 틈 자리 캐럿(조판 부호 보기) — 틈 자리가 없거나 못 재면 null */
  private codeGapCaretInCell(): CursorRect | null {
    const gap = this.currentCodeGap();
    if (gap === null) { this.codeGap = null; return null; }
    const target = codeControlTarget(this.position);
    if (!target) return null;
    try { return this.wasm.getCodeGapCaretAt?.(target, this.position.charOffset, gap) ?? null; } catch { return null; }
  }

  /** 받은 위치에서 틈 자리를 떼어 캐럿 상태로 옮긴다 */
  private adoptCodeGap(pos: DocumentPosition): void {
    const gap = typeof pos.codeGap === 'number' ? pos.codeGap : null;
    delete (this.position as DocumentPosition).codeGap;
    this.setCodeGap(gap);
  }

  /**
   * [hwpx-cowork] 2026-12-29 마우스로 두 번·세 번 누르기, 왼쪽 여백 누르기가 고르는 범위 — 한/글 2022 실측
   * : 낱말 = 띄어쓰기 사이의 글 + 뒤 빈칸(문장 부호는 낱말의 일부),
   * 문단 = 문단 처음 → 다음 문단 처음(문단 끝 부호까지; 칸·문서의 마지막 문단은 글 끝), 줄 = 그 줄, 문서 = 처음 → 끝.
   * 지금 캐럿 자리의 범위를 돌려주고 캐럿은 옮기지 않는다. 고를 것이 없으면(빈 문단의 낱말) null.
   */
  selectionUnitAt(kind: SelectionUnitKind): { start: DocumentPosition; end: DocumentPosition } | null {
    if (this._headerFooterMode !== 'none' || this._footnoteMode) return null;
    const { codeGap: _gap, cursorRect: _rect, ...pos } = this.getPosition();
    const sec = pos.sectionIndex;
    const inner = pos.parentParaIndex !== undefined;
    const path = inner && (pos.cellPath?.length ?? 0) > 0 ? pos.cellPath! : null;
    const lead = (at: DocumentPosition, all: boolean): DocumentPosition => {
      const gap = this.leadingCodeGap(at, all);
      return gap === null ? at : { ...at, codeGap: gap };
    };
    try {
      if (kind === 'line') {
        const before = this.getPosition(); const atEnd = this.atLineEnd; const x = this.preferredX;
        this.moveToLineStart(); const start = this.getPosition();
        this.moveToLineEnd(); const end = this.getPosition();
        this.moveTo(before); this.atLineEnd = atEnd; this.preferredX = x;
        return { start, end };
      }
      if (kind === 'document') {
        const lastSec = this.wasm.getSectionCount() - 1;
        const last = this.wasm.getParagraphCount(lastSec) - 1;
        return {
          start: lead({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 }, false),
          end: { sectionIndex: lastSec, paragraphIndex: last, charOffset: this.bodyCaretLength(lastSec, last) },
        };
      }
      const para = path ? path[path.length - 1].cellParaIndex : inner ? pos.cellParaIndex! : pos.paragraphIndex;
      const textLength = !inner ? this.wasm.getParagraphLength(sec, para)
        : path ? this.wasm.getCellParagraphLengthByPath(sec, pos.parentParaIndex!, JSON.stringify(path))
          : this.wasm.getCellParagraphLength(sec, pos.parentParaIndex!, pos.controlIndex!, pos.cellIndex!, para);
      if (kind === 'word') {
        const text = textLength <= 0 ? '' : !inner ? this.wasm.getTextRange(sec, para, 0, textLength)
          : path ? this.wasm.getTextInCellByPath(sec, pos.parentParaIndex!, JSON.stringify(path), 0, textLength)
            : this.wasm.getTextInCell(sec, pos.parentParaIndex!, pos.controlIndex!, pos.cellIndex!, para, 0, textLength);
        // [hwpx-cowork] 2026-12-30 칸·글상자의 캐럿 자리도 논리 자리다 — 글자 번호로 바꿔 낱말을 찾고 되돌린다.
        const word = findSpacedWordAt(text, inner ? toTextOffset(this.wasm, pos) : this.bodyTextOffset(sec, para, pos.charOffset));
        if (word.start === word.end) return null;
        const at = (offset: number): DocumentPosition =>
          ({ ...pos, charOffset: inner ? toCaretOffset(this.wasm, pos, offset) : this.bodyLogicalOffset(sec, para, offset) });
        return { start: at(word.start), end: at(word.end) };
      }
      const start = lead({ ...pos, charOffset: 0 }, false);
      if (!inner) {
        if (para + 1 < this.wasm.getParagraphCount(sec)) return { start, end: lead({ ...pos, paragraphIndex: para + 1, charOffset: 0 }, true) };
        if (sec + 1 < this.wasm.getSectionCount()) return { start, end: lead({ sectionIndex: sec + 1, paragraphIndex: 0, charOffset: 0 }, true) };
        return { start, end: { ...pos, charOffset: this.bodyCaretLength(sec, para) } };
      }
      const count = path ? this.wasm.getCellParagraphCountByPath(sec, pos.parentParaIndex!, JSON.stringify(path))
        : this.wasm.getCellParagraphCount(sec, pos.parentParaIndex!, pos.controlIndex!, pos.cellIndex!);
      if (para + 1 < count) {
        return { start, end: lead({
          ...pos, paragraphIndex: para + 1, cellParaIndex: para + 1, charOffset: 0,
          ...(path ? { cellPath: path.map((e, i) => i < path.length - 1 ? e : { ...e, cellParaIndex: para + 1 }) } : {}),
        }, true) };
      }
      return { start, end: { ...pos, charOffset: this.cellCaretLength(pos, () => textLength) } };
    } catch (e) {
      console.warn('[CursorState] selectionUnitAt 실패:', e);
      return null;
    }
  }

  /** [hwpx-cowork] 2026-12-29 anchor → focus 를 그대로 고른다(두 번·세 번 누르기). */
  selectBetween(anchor: DocumentPosition, focus: DocumentPosition): void {
    this.clearSelection();
    this.position = { ...anchor };
    this.adoptCodeGap(anchor);
    this.anchor = this.getPosition();
    this.moveTo(focus);
    this.preferredX = null;
  }

  /** [hwpx-cowork] 2026-12-29 두 번·세 번 누른 채 끌기 — 지금 캐럿 자리의 단위까지 넓힌다. 처음 고른 단위는 늘 남는다(한/글 2022 실측). */
  extendUnitSelection(origin: UnitSelection): void {
    const here = this.getPosition();
    const unit = this.selectionUnitAt(origin.kind) ?? { start: here, end: here };
    if (CursorState.comparePositions(here, origin.press) < 0) this.selectBetween(origin.end, unit.start);
    else this.selectBetween(origin.start, unit.end);
  }

  /** [hwpx-cowork] 2026-12-29 머리말/꼬리말·각주 안에서 두 번(낱말)·세 번(문단) 누르기. 고른 것이 있으면 true. */
  selectUnitInSubEditor(kind: 'word' | 'paragraph'): boolean {
    try {
      let text: string; let next: boolean;
      const hf = this._headerFooterMode !== 'none';
      if (hf) {
        const info = JSON.parse(this.wasm.getHeaderFooterParaInfo(
          this._hfSectionIdx, this._headerFooterMode === 'header', this._hfApplyTo, this._hfParaIdx,
        ));
        text = typeof info.text === 'string' ? info.text : '';
        next = this._hfParaIdx + 1 < Number(info.paraCount);
      } else if (this._footnoteMode) {
        const info = this.wasm.getFootnoteInfo(this._fnSectionIdx, this._fnParaIdx, this._fnControlIdx);
        text = info.texts[this._fnInnerParaIdx] ?? '';
        next = this._fnInnerParaIdx + 1 < info.paraCount;
      } else return false;
      const para = hf ? this._hfParaIdx : this._fnInnerParaIdx;
      const length = Array.from(text).length;
      const range = kind === 'word' ? findSpacedWordAt(text, hf ? this._hfCharOffset : this._fnCharOffset) : { start: 0, end: length };
      const toNext = kind === 'paragraph' && next;
      if (range.start === range.end && !toNext) return false;
      const move = (p: number, o: number) => { if (hf) this.setHfCursorPosition(p, o); else this.setFnCursorPosition(p, o); };
      this.clearSelection();
      move(para, range.start);
      if (hf) this.setHfAnchor(); else this.setFnAnchor();
      if (toNext) move(para + 1, 0); else move(para, range.end);
      return true;
    } catch (e) {
      console.warn('[CursorState] selectUnitInSubEditor 실패:', e);
      return false;
    }
  }

  /** 현재 커서의 픽셀 좌표를 반환한다 */
  getRect(): CursorRect | null {
    return this.rect ? { ...this.rect } : null;
  }

  private static sameFocusedCellPosition(
    left: DocumentPosition,
    right: DocumentPosition,
  ): boolean {
    if (
      left.sectionIndex !== right.sectionIndex
      || left.paragraphIndex !== right.paragraphIndex
      || left.parentParaIndex !== right.parentParaIndex
      || left.charOffset !== right.charOffset
      || left.isTextBox !== right.isTextBox
    ) {
      return false;
    }
    const leftPath = cellAxisPath(left);
    const rightPath = cellAxisPath(right);
    return leftPath.length === rightPath.length
      && leftPath.every((entry, index) => {
        const other = rightPath[index];
        return entry.controlIndex === other.controlIndex
          && entry.cellIndex === other.cellIndex
          && entry.cellParaIndex === other.cellParaIndex;
      });
  }

  /**
   * [#3137] mutation 결과의 같은-line transition을 다음 moveTo에 준비한다.
   *
   * 준비가 실패하면 mutation 뒤의 직전 rect는 더 이상 현재 문서의 exact geometry가
   * 아니므로 invalid로 두고, moveTo가 기존 WASM exact query로 복구하게 한다.
   */
  prepareFocusedCellCursorGeometry(geometry: FocusedCellCursorGeometry): boolean {
    this.preparedFocusedGeometry = null;
    const revisionMatches = this.focusedGeometryRevision === null
      || geometry.baseRevision === this.focusedGeometryRevision;
    if (
      !this.focusedGeometryValid
      || !this.rect
      || this.rect.cellOverflowed === true
      || !Number.isFinite(geometry.deltaX)
      || geometry.revision <= geometry.baseRevision
      || !revisionMatches
      || !CursorState.sameFocusedCellPosition(this.position, geometry.source)
      || this.isInVerticalCell()
    ) {
      this.invalidateFocusedCellCursorGeometry();
      return false;
    }
    this.preparedFocusedGeometry = geometry;
    return true;
  }

  /** pagination commit/flush 또는 geometry 없는 mutation 뒤 다음 이동을 exact query로 강제한다. */
  invalidateFocusedCellCursorGeometry(): void {
    this.preparedFocusedGeometry = null;
    this.focusedGeometryValid = false;
    this.focusedGeometryRevision = null;
  }

  private applyPreparedFocusedCellCursorGeometry(): boolean {
    const geometry = this.preparedFocusedGeometry;
    this.preparedFocusedGeometry = null;
    if (
      !geometry
      || !this.focusedGeometryValid
      || !this.rect
      || !CursorState.sameFocusedCellPosition(this.position, geometry.target)
    ) {
      return false;
    }
    const x = this.rect.x + geometry.deltaX;
    if (!Number.isFinite(x)) return false;
    const bounds = this.rect.cellBounds;
    if (bounds && (x < bounds.x || x > bounds.x + Math.max(0, bounds.w))) {
      return false;
    }
    this.rect = { ...this.rect, x };
    this.focusedGeometryRevision = geometry.revision;
    this.focusedGeometryValid = true;
    return true;
  }

  /** 커서가 셀 내부에 있는지 반환한다 */
  isInCell(): boolean {
    return (this.position.cellPath?.length ?? 0) > 0
        || this.position.parentParaIndex !== undefined;
  }

  /** 중첩 표 깊이를 반환한다 (0=본문, 1=단일 표, 2+=중첩 표) */
  nestingDepth(): number {
    return this.position.cellPath?.length ?? (this.isInCell() ? 1 : 0);
  }

  /** 커서가 글상자 내부에 있는지 반환한다 */
  isInTextBox(): boolean {
    return this.position.isTextBox === true;
  }

  /** 커서가 세로쓰기 셀 내부에 있는지 반환한다 */
  isInVerticalCell(): boolean {
    if (!this.isInCell() || this.isInTextBox()) return false;
    const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellIndex: cei } = this.position;
    if (ppi === undefined || ci === undefined || cei === undefined) return false;
    try {
      return this.wasm.getCellTextDirection(sec, ppi, ci, cei) !== 0;
    } catch {
      return false;
    }
  }

  /** 커서를 문서 위치로 이동한다 */
  moveTo(pos: DocumentPosition): void {
    this.position = { ...pos };
    this.adoptCodeGap(pos);
    this.atLineEnd = false;
    this.updateRect();
  }

  /**
   * 방금 수행한 pointer hit-test 위치로 커서를 이동한다.
   *
   * 경로 기반 좌표 조회는 한 페이지에 같은 셀 문단의 여러 continuation run이 있으면
   * 같은 page의 다른 run을 고를 수 있다. pointer hit-test가 제공한 좌표를 최종 기하로
   * 직접 사용하고, 좌표가 없는 호환 경로에서만 기존 경로 기반 조회로 보완한다.
   * 편집·키보드 이동에는 오래된 hit 좌표가 남을 수 있으므로 이 메서드를 사용하지 않는다.
   */
  moveToHit(pos: DocumentPosition): void {
    this.position = { ...pos };
    this.adoptCodeGap(pos);
    this.atLineEnd = false;
    this.preparedFocusedGeometry = null;
    if (pos.cursorRect) {
      this.rect = { ...pos.cursorRect };
      this.focusedGeometryValid = true;
      this.focusedGeometryRevision = null;
    } else {
      this.updateRect();
    }
  }

  /** preferredX 초기화 (수평 이동/클릭/편집 시) */
  resetPreferredX(): void {
    this.preferredX = null;
    this.atLineEnd = false;
  }

  // ─── 수평 이동 ──────────────────────────────────────────

  /** 커서를 좌/우로 이동한다 — 문서 트리 DFS 기반 통합 이동 */
  moveHorizontal(delta: number): void {
    this.moveHorizontalOnce(delta);
    this.skipAtomicField(delta);
  }

  /**
   * [hwpx-cowork] 2026-12-15 화살표(Shift 포함)가 상호 참조·개인 정보 필드 안에 섰으면 필드째 건너뛴다 — 한/글 2022 실측
   * (한/글 2022 실측): [시작] 앞에서 → 는 [끝] 뒤로,
   * 필드 안(누르기로는 설 수 있다)에서 → 는 [끝] 뒤, ← 는 [시작] 앞. 누르기·moveTo 는 그대로 둔다(한/글도 SetPos 로는 안에 선다).
   */
  private skipAtomicField(delta: number): void {
    if (delta === 0 || this._headerFooterMode !== 'none' || this._footnoteMode) return;
    const target = codeControlTarget(this.position);
    if (!target) return;
    const r = this.wasm.getCaretAtomicField?.(target, this.position.charOffset, this.currentCodeGap());
    const to = r?.inside ? (delta > 0 ? r.after : r.before) : undefined;
    if (!to) return;
    this.position = { ...this.position, charOffset: to.charOffset };
    this.setCodeGap(to.gap < 0 ? null : to.gap);
    this.codeGapKeyed = true;
    this.updateRect();
  }

  private moveHorizontalOnce(delta: number): void {
    this.preferredX = null;
    this.atLineEnd = false;

    // [hwpx-cowork] 조판 부호 틈 — 한/글처럼 화살표 한 번에 부호 하나(보기를 끄면 숨은 부호는 건너뛴다). 본문·표 칸·캡션 모두
    if (this.stepCodeGap(delta)) return;

    // 표 셀 내부는 기존 로직 유지 (Tab 셀 이동과 연동)
    if (this.isInCell() && !this.isInTextBox()) {
      const before = CursorState.codeGapKeyOf(this.position);
      this.moveHorizontalInCell(delta);
      if (CursorState.codeGapKeyOf(this.position) !== before) this.landInCodeGap(delta);
      return;
    }

    const savedPos = { ...this.position };

    // 렌더 불가능한 위치(오버플로우 텍스트 등)를 자동으로 건너뛰기 위해
    // updateRect 실패 시 같은 방향으로 재시도한다 (최대 maxRetries회).
    const maxRetries = 20;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const pos = this.position;
      const sec = pos.sectionIndex;
      const context = this.buildNavContext();
      const effectivePara = this.getEffectivePara(context);

      const contextJson = JSON.stringify(context);

      const result = this.wasm.navigateNextEditable(
        sec, effectivePara, pos.charOffset, delta,
        contextJson,
      );

      if (result.type !== 'text') {
        // boundary → 원래 위치로 복원
        this.position = savedPos;
        return;
      }

      this.applyNavResult(sec, result);

      if (this.rect) {
        // 렌더 가능한 위치에 도착 → 성공
        this.landInCodeGap(delta);
        return;
      }
      // rect가 null → 렌더 불가능한 위치, 같은 방향으로 재시도
    }

    // 재시도 한도 초과 → 원래 위치로 복원
    this.position = savedPos;
    this.updateRect();
  }

  /** 현재 DocumentPosition에서 NavContextEntry[] 구성 */
  private buildNavContext(): NavContextEntry[] {
    const pos = this.position;
    if (pos.isTextBox && pos.parentParaIndex !== undefined && pos.controlIndex !== undefined) {
      return [{
        parentPara: pos.parentParaIndex,
        ctrlIdx: pos.controlIndex,
        ctrlTextPos: 0, // Rust가 재계산
        cellIdx: 0,
        isTextBox: true,
      }];
    }
    // body (표 셀은 moveHorizontalInCell에서 별도 처리)
    return [];
  }

  /** context 기반 현재 문단 인덱스 반환 */
  private getEffectivePara(context: NavContextEntry[]): number {
    if (context.length > 0) {
      // 컨테이너 내부에서는 cellParaIndex가 실제 문단 인덱스
      return this.position.cellParaIndex ?? this.position.paragraphIndex;
    }
    return this.position.paragraphIndex;
  }

  /** NavResult를 DocumentPosition으로 변환하여 적용 */
  private applyNavResult(
    currentSec: number,
    result: { type: string; sec: number; para: number; charOffset: number; context: NavContextEntry[] },
  ): void {
    const ctx = result.context;

    if (ctx.length === 0) {
      // Body 본문 텍스트
      this.position = {
        sectionIndex: result.sec,
        paragraphIndex: result.para,
        charOffset: result.charOffset,
      };
    } else {
      const last = ctx[ctx.length - 1];
      if (last.isTextBox) {
        // TextBox 내부
        this.position = {
          sectionIndex: result.sec,
          paragraphIndex: result.para,
          charOffset: result.charOffset,
          parentParaIndex: last.parentPara,
          controlIndex: last.ctrlIdx,
          cellIndex: 0,
          cellParaIndex: result.para,
          isTextBox: true,
        };
      } else {
        // Table Cell 내부
        this.position = {
          sectionIndex: result.sec,
          paragraphIndex: result.para,
          charOffset: result.charOffset,
          parentParaIndex: last.parentPara,
          controlIndex: last.ctrlIdx,
          cellIndex: last.cellIdx,
          cellParaIndex: result.para,
        };
      }
    }
    this.updateRect();
  }

  /** 셀 내부 좌/우 이동 (한컴 방식: 셀 경계에서 다음/이전 셀로 이동) */
  private moveHorizontalInCell(delta: number): void {
    const pos = this.position;
    const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellIndex: cei, charOffset, cellPath } = pos;
    const useCellPath = (cellPath?.length ?? 0) > 0 && ppi !== undefined;
    const cpi = useCellPath ? cellPath![cellPath!.length - 1].cellParaIndex : pos.cellParaIndex!;
    let newOffset = charOffset + delta;

    // hit-test가 cellPath를 제공하면 1-depth 표라도 경로 기반 API가 더 정확하다.
    const getParaLen = (paraIdx: number): number => {
      if (useCellPath) {
        const path = cellPath!;
        const p = path.map((e, i) => i < path.length - 1 ? e : { ...e, cellParaIndex: paraIdx });
        return caretLength(this.wasm, { ...pos, cellPath: p }, () => this.wasm.getCellParagraphLengthByPath(sec, ppi!, JSON.stringify(p)));
      }
      return caretLength(this.wasm, { ...pos, cellParaIndex: paraIdx }, () => this.wasm.getCellParagraphLength(sec, ppi!, ci!, cei!, paraIdx));
    };
    const getParaCount = (): number => {
      if (useCellPath) {
        return this.wasm.getCellParagraphCountByPath(sec, ppi!, JSON.stringify(cellPath));
      }
      return this.wasm.getCellParagraphCount(sec, ppi!, ci!, cei!);
    };
    const updateCellParaInPath = (newCpi: number): DocumentPosition => {
      const newPos = { ...pos, paragraphIndex: newCpi, cellParaIndex: newCpi };
      if (cellPath && cellPath.length > 0) {
        newPos.cellPath = cellPath.map((e, i) => i < cellPath.length - 1 ? e : { ...e, cellParaIndex: newCpi });
      }
      return newPos;
    };

    if (newOffset < 0) {
      if (cpi > 0) {
        // 이전 셀 문단 끝으로 이동
        const prevLen = getParaLen(cpi - 1);
        this.position = { ...updateCellParaInPath(cpi - 1), charOffset: prevLen };
      } else {
        // 셀 첫 문단 시작에서 ArrowLeft → 이전 셀로 이동
        this.moveToCellPrev();
        return; // updateRect는 moveToCellPrev 내부에서 호출
      }
    } else {
      const paraLen = getParaLen(cpi);
      if (newOffset > paraLen) {
        const paraCount = getParaCount();
        if (cpi + 1 < paraCount) {
          // 다음 셀 문단 시작으로 이동
          this.position = { ...updateCellParaInPath(cpi + 1), charOffset: 0 };
        } else {
          // 셀 마지막 문단 끝에서 ArrowRight → 다음 셀로 이동
          this.moveToCellNext();
          return;
        }
      } else {
        this.position = { ...pos, charOffset: newOffset };
      }
    }

    this.updateRect();
  }

  // ─── 수직 이동 (ArrowUp/Down) ──────────────────────────

  /** 커서를 위/아래로 이동한다 (delta: -1=위, +1=아래) — WASM 단일 호출 */
  moveVertical(delta: number): void {
    const wasAtLineEnd = this.atLineEnd;
    this.atLineEnd = false;
    let px = this.preferredX ?? this.rect?.x ?? -1.0;
    const pos = this.position;
    let queryPos = pos;
    let preserveLineEndAffinity = false;

    if (wasAtLineEnd && pos.charOffset > 0) {
      try {
        const prevLineInfo = this.getLineInfoForOffset(pos, pos.charOffset - 1);
        if (prevLineInfo.charEnd === pos.charOffset) {
          queryPos = { ...pos, charOffset: pos.charOffset - 1 };
          // soft-wrap 경계의 줄 끝은 다음 줄 시작 offset과 같다.
          // X를 줄 끝 쪽으로 보낸 뒤 WASM이 대상 줄에서 가장 오른쪽 후보를 고르게 한다.
          px = Number.MAX_SAFE_INTEGER;
          preserveLineEndAffinity = true;
        }
      } catch {
        queryPos = pos;
      }
    }

    try {
      let result;
      if ((queryPos.cellPath?.length ?? 0) > 0 && queryPos.parentParaIndex !== undefined) {
        // cellPath가 있으면 1-depth 표/글상자도 경로 기반 API 사용
        const pathJson = JSON.stringify(queryPos.cellPath);
        result = this.wasm.moveVerticalByPath(
          queryPos.sectionIndex, queryPos.parentParaIndex, pathJson,
          queryPos.charOffset, delta, px,
        );
      } else {
        const ppi = queryPos.parentParaIndex ?? 0xFFFFFFFF;
        const ci = queryPos.controlIndex ?? 0xFFFFFFFF;
        const cei = queryPos.cellIndex ?? 0xFFFFFFFF;
        const cpi = queryPos.cellParaIndex ?? 0xFFFFFFFF;
        result = this.wasm.moveVertical(
          queryPos.sectionIndex, queryPos.paragraphIndex, queryPos.charOffset,
          delta, px,
          ppi, ci, cei, cpi,
        );
      }

      // 위치 갱신
      this.position = {
        sectionIndex: result.sectionIndex,
        paragraphIndex: result.paragraphIndex,
        charOffset: result.charOffset,
        parentParaIndex: result.parentParaIndex,
        controlIndex: result.controlIndex,
        cellIndex: result.cellIndex,
        cellParaIndex: result.cellParaIndex,
        cellPath: result.cellPath,
        isTextBox: result.isTextBox,
      };

      // 캐럿 좌표 갱신
      if (result.rectValid === false) {
        // 좌표 조회 실패 → updateRect()로 별도 조회 시도
        this.updateRect();
      } else {
        this.rect = {
          pageIndex: result.pageIndex,
          x: result.x,
          y: result.y,
          height: result.height,
        };
      }

      this.atLineEnd = preserveLineEndAffinity && this.isPreviousLineEnd(this.position);
      // preferredX 저장 (다음 연속 이동에 재사용)
      this.preferredX = this.atLineEnd ? (this.rect?.x ?? result.x) : result.preferredX;
    } catch (e) {
      console.warn('[CursorState] moveVertical 실패:', e);
    }
  }

  // ─── Home/End (줄 시작/끝) ──────────────────────────────

  /** 줄 시작으로 이동 (Home) */
  moveToLineStart(): void {
    this.preferredX = null;
    try {
      const pos = this.position;
      let lineInfo = this.getLineInfoAtCursor();
      // #785: soft-wrap 줄 경계 — charEnd(line N) == charStart(line N+1) 동일 위치.
      // End 키 후 Home 키 시 getLineInfo 가 다음 줄로 판정하여 charStart = 현재 위치 → 미이동.
      // atLineEnd 플래그가 설정된 상태에서 현재 위치가 줄 시작과 동일하면 이전 줄로 판정.
      if (this.atLineEnd && pos.charOffset === lineInfo.charStart && pos.charOffset > 0) {
        const prevLineInfo = this.getLineInfoForOffset(pos, pos.charOffset - 1);
        if (prevLineInfo.charEnd === pos.charOffset) {
          lineInfo = prevLineInfo;
        }
      }
      this.atLineEnd = false;
      this.position = { ...this.position, charOffset: lineInfo.charStart };
      // [hwpx-cowork] 2026-12-15 한/글 2022 실측: Home 은 빈 줄뿐 아니라 글이 있는 줄에서도 줄 머리 첫 캐럿 멈출 자리
      // (보기 켬 = 모든 부호 앞 0, 보기 끔 = 첫 비숨김 부호 앞 또는 숨은 부호 뒤 null)로 간다.
      const lead = this.leadingCodeGap(this.position, false);
      this.setCodeGap(lead);
      if (lead !== null) {
        this.updateRect();
        return;
      }
      const visualRect = this.getCursorRectOnVisualLine(lineInfo.lineIndex, false);
      if (visualRect) this.rect = visualRect;
      else this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToLineStart 실패:', e);
    }
  }

  /** 줄 끝으로 이동 (End) */
  moveToLineEnd(): void {
    this.preferredX = null;
    try {
      const pos = this.position;
      let lineInfo = this.getLineInfoAtCursor();
      // soft-wrap 줄 끝 offset은 다음 줄 시작 offset과 같다.
      // End를 반복 입력할 때 현재 줄 끝 affinity를 잃고 다음 줄 끝으로 이동하지 않도록 한다.
      if (this.atLineEnd && pos.charOffset === lineInfo.charStart && pos.charOffset > 0) {
        const prevLineInfo = this.getLineInfoForOffset(pos, pos.charOffset - 1);
        if (prevLineInfo.charEnd === pos.charOffset) {
          lineInfo = prevLineInfo;
        }
      }
      this.position = { ...this.position, charOffset: lineInfo.charEnd };
      this.atLineEnd = true;
      // [hwpx-cowork] 2026-12-15 End 는 줄 끝 틈의 조판 부호 뒤(틈 끝)까지 — 한/글 2022 실측 save-cmp 보기 켬 '가나다라[감추기]' 에서 [감추기] 앞에
      // 있던 캐럿도 End 뒤 글은 [감추기] 뒤에 들어간다. 예전에는 같은 글자 자리의 틈 자리가 남아 부호 앞에 멈췄다.
      this.setCodeGap(null);
      const visualRect = this.getCursorRectOnVisualLine(lineInfo.lineIndex, true);
      if (visualRect) this.rect = visualRect;
      else this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToLineEnd 실패:', e);
    }
  }

  /** 현재 커서 위치의 줄 정보를 얻는다 (본문/셀 자동 분기) */
  private getLineInfoAtCursor(): LineInfo {
    return this.getLineInfoForOffset(this.position, this.position.charOffset);
  }

  private getLineInfoForOffset(pos: DocumentPosition, charOffset: number): LineInfo {
    if (pos.cellPath && pos.cellPath.length > 1 && pos.parentParaIndex !== undefined) {
      return this.wasm.getLineInfoByPath(pos.sectionIndex, pos.parentParaIndex, pos.cellPath, charOffset);
    }
    const inCell = (pos.cellPath?.length ?? 0) > 0 || pos.parentParaIndex !== undefined;
    if (inCell) {
      return this.wasm.getLineInfoInCell(
        pos.sectionIndex, pos.parentParaIndex!, pos.controlIndex!,
        pos.cellIndex!, pos.cellParaIndex!, charOffset,
      );
    } else {
      return this.wasm.getLineInfo(pos.sectionIndex, pos.paragraphIndex, charOffset);
    }
  }

  private getCursorRectOnVisualLine(lineIndex: number, atEnd: boolean): CursorRect | null {
    const pos = this.position;
    if (pos.cellPath && pos.cellPath.length > 1) return null;
    try {
      return this.wasm.getCursorRectOnLine(
        pos.sectionIndex,
        pos.paragraphIndex,
        lineIndex,
        atEnd,
        pos.parentParaIndex ?? 0xFFFFFFFF,
        pos.controlIndex ?? 0xFFFFFFFF,
        pos.cellIndex ?? 0xFFFFFFFF,
        pos.cellParaIndex ?? 0xFFFFFFFF,
      );
    } catch {
      return null;
    }
  }

  private isPreviousLineEnd(pos: DocumentPosition): boolean {
    if (pos.charOffset <= 0) return false;
    try {
      const prevLineInfo = this.getLineInfoForOffset(pos, pos.charOffset - 1);
      return prevLineInfo.charEnd === pos.charOffset;
    } catch {
      return false;
    }
  }

  // ─── 문서 시작/끝 (Ctrl+Home/End) ──────────────────────

  /** 문서 시작으로 이동 (Ctrl+Home) */
  moveToDocumentStart(): void {
    this.preferredX = null;
    this.atLineEnd = false;
    this.position = { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
    // [hwpx-cowork] 2026-12-15 한/글 2022 실측: Ctrl+Home 도 줄 시작과 같이 첫 멈출 자리(보기 켬=0, 끔=첫 비숨김 부호 앞)
    this.setCodeGap(this.leadingCodeGap(this.position, false));
    this.updateRect();
  }

  /** 문서 끝으로 이동 (Ctrl+End) */
  moveToDocumentEnd(): void {
    this.preferredX = null;
    this.atLineEnd = false;
    try {
      const secCount = this.wasm.getSectionCount();
      const lastSec = secCount > 0 ? secCount - 1 : 0;
      const paraCount = this.wasm.getParagraphCount(lastSec);
      if (paraCount > 0) {
        const lastPara = paraCount - 1;
        const paraLen = this.bodyCaretLength(lastSec, lastPara);
        this.position = { sectionIndex: lastSec, paragraphIndex: lastPara, charOffset: paraLen };
      } else {
        this.position = { sectionIndex: lastSec, paragraphIndex: 0, charOffset: 0 };
      }
      // [hwpx-cowork] 2026-12-15 문서 끝은 항상 마지막 틈의 끝(모든 부호 뒤 = null).
      // 1문단 0글자 문서에서 Ctrl+A 시 anchor(codeGap=0)와 같은 위치(0,0,0)라도 focus 를 틈 끝(null)으로 풀어야 선택이 접히지 않는다.
      this.setCodeGap(null);
      this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToDocumentEnd 실패:', e);
    }
  }

  // ─── 문단 단위 이동 (Ctrl+↑/↓) ────────────────────────

  /** 이전/다음 문단 시작으로 이동 (direction: -1=이전, +1=다음).
   *  한컴 표준 정합 — 본문은 현재 구역 내 문단 이동 (구역 경계 영역 영역 인접 구역 이동).
   *  표 셀 내부는 cellParaIndex 이동 (셀 내부 문단 경계). */
  moveToParagraphBoundary(direction: -1 | 1): void {
    this.preferredX = null;
    this.atLineEnd = false;
    const pos = this.position;

    if (this.isInCell() && !this.isInTextBox()) {
      // [#2914] 본문 분기와 동일한 한컴 표준 — 문단 중간(Ctrl+↑)이면 먼저 현재 문단 시작에서 멈춘다.
      const cellLead = this.leadingCodeGap({ ...pos, charOffset: 0 }, false);
      if (direction === -1 && (pos.charOffset > 0 || this.currentCodeGap() !== cellLead)) {
        this.position = { ...pos, charOffset: 0 };
        this.setCodeGap(cellLead);
        this.updateRect();
        return;
      }
      try {
        const sec = pos.sectionIndex;
        const ppi = pos.parentParaIndex!;
        const ci = pos.controlIndex!;
        const cei = pos.cellIndex!;
        const cellPath = pos.cellPath;
        const useCellPath = (cellPath?.length ?? 0) > 0;
        const cpi = useCellPath ? cellPath![cellPath!.length - 1].cellParaIndex : pos.cellParaIndex!;
        const cellParaCount = useCellPath
          ? this.wasm.getCellParagraphCountByPath(sec, ppi, JSON.stringify(cellPath))
          : this.wasm.getCellParagraphCount(sec, ppi, ci, cei);
        const target = cpi + direction;
        if (target >= 0 && target < cellParaCount) {
          this.position = {
            ...pos,
            paragraphIndex: target,
            cellParaIndex: target,
            cellPath: useCellPath
              ? cellPath!.map((e, i) => i < cellPath!.length - 1 ? e : { ...e, cellParaIndex: target })
              : cellPath,
            charOffset: 0,
          };
          this.setCodeGap(this.leadingCodeGap(this.position, false));
          this.updateRect();
        }
      } catch (e) {
        console.warn('[CursorState] moveToParagraphBoundary (cell) 실패:', e);
      }
      return;
    }

    try {
      const sec = pos.sectionIndex;
      const paraCount = this.wasm.getParagraphCount(sec);
      if (direction === 1) {
        const target = pos.paragraphIndex + 1;
        if (target < paraCount) {
          this.position = { ...pos, paragraphIndex: target, charOffset: 0 };
          this.setCodeGap(this.leadingCodeGap(this.position, false));
        } else {
          // 구역 경계 — 다음 구역 첫 문단으로
          const secCount = this.wasm.getSectionCount();
          if (sec + 1 < secCount) {
            this.position = { sectionIndex: sec + 1, paragraphIndex: 0, charOffset: 0 };
            this.setCodeGap(this.leadingCodeGap(this.position, false));
          } else {
            // 문서 마지막 문단 끝
            const lastPara = paraCount - 1;
            const paraLen = this.bodyCaretLength(sec, lastPara);
            this.position = { ...pos, paragraphIndex: lastPara, charOffset: paraLen };
            this.setCodeGap(null);
          }
        }
      } else {
        const bodyLead = this.leadingCodeGap({ ...pos, charOffset: 0 }, false);
        if (pos.charOffset > 0 || this.currentCodeGap() !== bodyLead) {
          // 현재 문단 시작으로 (한컴 표준)
          this.position = { ...pos, charOffset: 0 };
          this.setCodeGap(bodyLead);
        } else if (pos.paragraphIndex > 0) {
          this.position = { ...pos, paragraphIndex: pos.paragraphIndex - 1, charOffset: 0 };
          this.setCodeGap(this.leadingCodeGap(this.position, false));
        } else if (sec > 0) {
          // 구역 경계 — 이전 구역 마지막 문단 시작으로
          const prevParaCount = this.wasm.getParagraphCount(sec - 1);
          this.position = {
            sectionIndex: sec - 1,
            paragraphIndex: prevParaCount > 0 ? prevParaCount - 1 : 0,
            charOffset: 0,
          };
          this.setCodeGap(this.leadingCodeGap(this.position, false));
        }
      }
      this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToParagraphBoundary 실패:', e);
    }
  }

  // ─── 단어 단위 이동 (Alt/Option+Arrow) ────────────────

  /** 단어 경계로 이동 (direction: -1=왼쪽, +1=오른쪽) */
  moveToWordBoundary(direction: -1 | 1): void {
    this.preferredX = null;
    const pos = this.position;

    if (this.isInCell() && !this.isInTextBox()) {
      this.moveToWordBoundaryInCell(direction);
      return;
    }

    try {
      const sec = pos.sectionIndex;
      const para = pos.paragraphIndex;
      // [hwpx-cowork] 2026-12-15 캐럿은 논리 자리, getTextRange 는 글자 자리 — 바꿔 가며 센다(그림·각주가 든 문단에서 개체 수만큼 어긋났다).
      // 개체 하나만 사이에 있으면 그 개체 한 칸을 넘는다(멈춰 서지 않게)
      const paraLen = this.bodyCaretLength(sec, para);
      const textLen = this.wasm.getParagraphLength(sec, para);

      if (direction === 1) {
        if (pos.charOffset >= paraLen) {
          // 문단 끝 → 다음 문단 시작으로 이동
          this.moveHorizontal(1);
          return;
        }
        const t0 = this.bodyTextOffset(sec, para, pos.charOffset);
        const text = this.wasm.getTextRange(sec, para, t0, Math.min(Math.max(0, textLen - t0), 50));
        const offset = findWordBoundaryForward(text);
        let next = this.bodyLogicalOffset(sec, para, t0 + offset);
        if (next <= pos.charOffset) next = pos.charOffset + 1;
        this.position = { ...pos, charOffset: Math.min(next, paraLen) };
      } else {
        if (pos.charOffset <= 0) {
          // 문단 시작 → 이전 문단 끝으로 이동
          this.moveHorizontal(-1);
          return;
        }
        const t0 = this.bodyTextOffset(sec, para, pos.charOffset);
        const start = Math.max(0, t0 - 50);
        const text = this.wasm.getTextRange(sec, para, start, t0 - start);
        const offset = findWordBoundaryBackward(text);
        let prev = this.bodyLogicalOffset(sec, para, start + offset);
        if (prev >= pos.charOffset) prev = pos.charOffset - 1;
        this.position = { ...pos, charOffset: Math.max(0, prev) };
      }
      this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToWordBoundary 실패:', e);
    }
  }

  private moveToWordBoundaryInCell(direction: -1 | 1): void {
    const pos = this.position;
    const sec = pos.sectionIndex;
    const ppi = pos.parentParaIndex!;
    const ci = pos.controlIndex!;
    const cei = pos.cellIndex!;
    const cellPath = pos.cellPath;
    const useCellPath = (cellPath?.length ?? 0) > 0;
    const cpi = useCellPath ? cellPath![cellPath!.length - 1].cellParaIndex : pos.cellParaIndex!;

    try {
      const pathJson = useCellPath ? JSON.stringify(cellPath) : '';
      const paraLen = useCellPath
        ? this.wasm.getCellParagraphLengthByPath(sec, ppi, pathJson)
        : this.wasm.getCellParagraphLength(sec, ppi, ci, cei, cpi);
      const at = toTextOffset(this.wasm, pos); // [hwpx-cowork] 2026-12-30 낱말은 글자 번호로 찾고 캐럿 자리로 되돌린다

      if (direction === 1) {
        if (at >= paraLen) {
          this.moveHorizontal(1);
          return;
        }
        const remaining = paraLen - at;
        const text = useCellPath
          ? this.wasm.getTextInCellByPath(sec, ppi, pathJson, at, Math.min(remaining, 50))
          : this.wasm.getTextInCell(sec, ppi, ci, cei, cpi, at, Math.min(remaining, 50));
        const offset = findWordBoundaryForward(text);
        this.position = { ...pos, charOffset: toCaretOffset(this.wasm, pos, at + offset) };
      } else {
        if (pos.charOffset <= 0) {
          this.moveHorizontal(-1);
          return;
        }
        const start = Math.max(0, at - 50);
        const count = at - start;
        const text = useCellPath
          ? this.wasm.getTextInCellByPath(sec, ppi, pathJson, start, count)
          : this.wasm.getTextInCell(sec, ppi, ci, cei, cpi, start, count);
        const offset = findWordBoundaryBackward(text);
        const caret = toCaretOffset(this.wasm, pos, start + offset);
        // 문단 처음의 개체 뒤에서는 한 칸 앞(개체 앞)으로
        this.position = { ...pos, charOffset: caret < pos.charOffset ? caret : pos.charOffset - 1 };
      }
      this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToWordBoundaryInCell 실패:', e);
      this.moveHorizontal(direction);
    }
  }

  // ─── 셀 탐색 (Tab/Shift+Tab) ──────────────────────────

  /** 읽기 순서(row → col)로 정렬된 cellIdx 배열을 반환한다 */
  private getCellReadingOrder(): number[] {
    const pos = this.position;
    const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellPath } = pos;
    const useCellPath = (cellPath?.length ?? 0) > 1 || ((cellPath?.length ?? 0) > 0 && !this.isInTextBox());

    let bboxes: { cellIdx: number; row: number; col: number }[];
    if (useCellPath && cellPath) {
      bboxes = this.wasm.getTableCellBboxesByPath(sec, ppi!, JSON.stringify(cellPath));
    } else {
      bboxes = this.wasm.getTableCellBboxes(sec, ppi!, ci!);
    }

    // cellIdx 기준으로 중복 제거 (다중 페이지 표에서 동일 셀이 여러 페이지에 나타남)
    const seen = new Set<number>();
    const unique: { cellIdx: number; row: number; col: number }[] = [];
    for (const b of bboxes) {
      if (!seen.has(b.cellIdx)) {
        seen.add(b.cellIdx);
        unique.push(b);
      }
    }

    // 읽기 순서: row 우선, col 다음
    unique.sort((a, b) => a.row !== b.row ? a.row - b.row : a.col - b.col);
    return unique.map(u => u.cellIdx);
  }

  /** 다음 셀로 이동 (Tab) — 셀 내부에서만 호출 */
  moveToCellNext(): void {
    if (!this.isInCell()) return;
    this.preferredX = null;
    this.atLineEnd = false;

    const pos = this.position;
    const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellPath } = pos;
    const useCellPath = (cellPath?.length ?? 0) > 1 || ((cellPath?.length ?? 0) > 0 && !this.isInTextBox());
    const cei = (useCellPath && cellPath) ? cellPath[cellPath.length - 1].cellIndex : pos.cellIndex!;

    try {
      const order = this.getCellReadingOrder();
      const curPos = order.indexOf(cei);
      if (curPos < 0 || curPos + 1 >= order.length) {
        // 마지막 셀 → 표 밖 다음 위치로 이동
        this.exitTable(1);
        return;
      }

      const nextCellIdx = order[curPos + 1];
      this.moveToCellByIndex(sec, ppi!, ci, cellPath, nextCellIdx, 'start');
      this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToCellNext 실패:', e);
    }
  }

  /**
   * [hwpx-cowork] Alt+방향키 = 셀 단위로 커서 이동(한컴 「단축키 일람」 '표 내부에 커서를 둔 상태').
   * 병합 칸은 그 칸의 끝 다음 줄/칸으로 넘어가고, 표 가장자리에서는 움직이지 않는다(표 밖으로
   * 나가지 않는다 — Tab 과 다르다). 이동한 칸의 처음에 캐럿을 둔다.
   * @returns 다른 칸으로 옮겼으면 true.
   */
  moveToAdjacentCell(deltaRow: number, deltaCol: number): boolean {
    if (!this.isInCell()) return false;
    const pos = this.position;
    const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellPath } = pos;
    if (ppi === undefined) return false;
    const useCellPath = (cellPath?.length ?? 0) > 1 || ((cellPath?.length ?? 0) > 0 && !this.isInTextBox());
    // 글상자 본문(표 칸이 아님)은 다루지 않는다.
    if (this.isInTextBox() && (cellPath?.length ?? 0) < 2) return false;
    const cei = (useCellPath && cellPath) ? cellPath[cellPath.length - 1].cellIndex : pos.cellIndex;
    if (cei === undefined) return false;
    try {
      const bboxes: CellBbox[] = useCellPath && cellPath
        ? this.wasm.getTableCellBboxesByPath(sec, ppi, JSON.stringify(cellPath))
        : this.wasm.getTableCellBboxes(sec, ppi, ci!);
      const cur = bboxes.find(b => b.cellIdx === cei);
      if (!cur) return false;
      let row = cur.row;
      let col = cur.col;
      if (deltaCol > 0) col = cur.col + cur.colSpan;
      else if (deltaCol < 0) col = cur.col - 1;
      else if (deltaRow > 0) row = cur.row + cur.rowSpan;
      else if (deltaRow < 0) row = cur.row - 1;
      const target = bboxes.find(b =>
        row >= b.row && row < b.row + b.rowSpan && col >= b.col && col < b.col + b.colSpan);
      if (!target || target.cellIdx === cei) return false;
      this.preferredX = null;
      this.atLineEnd = false;
      this.moveToCellByIndex(sec, ppi, ci, cellPath, target.cellIdx, 'start');
      this.updateRect();
      return true;
    } catch (e) {
      console.warn('[CursorState] moveToAdjacentCell 실패:', e);
      return false;
    }
  }

  /** 이전 셀로 이동 (Shift+Tab) — 셀 내부에서만 호출 */
  moveToCellPrev(): void {
    if (!this.isInCell()) return;
    this.preferredX = null;
    this.atLineEnd = false;

    const pos = this.position;
    const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellPath } = pos;
    const useCellPath = (cellPath?.length ?? 0) > 1 || ((cellPath?.length ?? 0) > 0 && !this.isInTextBox());
    const cei = (useCellPath && cellPath) ? cellPath[cellPath.length - 1].cellIndex : pos.cellIndex!;

    try {
      const order = this.getCellReadingOrder();
      const curPos = order.indexOf(cei);
      if (curPos <= 0) {
        // 첫 셀 → 표 밖 이전 위치로 이동
        this.exitTable(-1);
        return;
      }

      const prevCellIdx = order[curPos - 1];
      this.moveToCellByIndex(sec, ppi!, ci, cellPath, prevCellIdx, 'end');
      this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToCellPrev 실패:', e);
    }
  }

  /** cellIndex 기준으로 셀 위치를 설정한다 (start=셀 첫 위치, end=셀 마지막 위치) */
  private moveToCellByIndex(
    sec: number, ppi: number, ci: number | undefined,
    cellPath: CellPathEntry[] | undefined,
    targetCellIdx: number, where: 'start' | 'end',
  ): void {
    const useCellPath = (cellPath?.length ?? 0) > 1 || ((cellPath?.length ?? 0) > 0 && !this.isInTextBox());
    if (useCellPath && cellPath) {
      const basePath = cellPath.map((e, i) => i < cellPath.length - 1 ? e : { ...e, cellIndex: targetCellIdx, cellParaIndex: 0 });
      if (where === 'end') {
        const paraCount = this.wasm.getCellParagraphCountByPath(sec, ppi, JSON.stringify(basePath));
        const lastCpi = paraCount > 0 ? paraCount - 1 : 0;
        const lastPath = cellPath.map((e, i) => i < cellPath.length - 1 ? e : { ...e, cellIndex: targetCellIdx, cellParaIndex: lastCpi });
        const lastParaLen = caretLength(this.wasm, { sectionIndex: sec, paragraphIndex: lastCpi, charOffset: 0, parentParaIndex: ppi, cellPath: lastPath },
          () => this.wasm.getCellParagraphLengthByPath(sec, ppi, JSON.stringify(lastPath)));
        this.position = {
          sectionIndex: sec, paragraphIndex: lastCpi, charOffset: lastParaLen,
          parentParaIndex: ppi, controlIndex: cellPath[0].controlIndex,
          cellIndex: targetCellIdx, cellParaIndex: lastCpi, cellPath: lastPath,
        };
      } else {
        this.position = {
          sectionIndex: sec, paragraphIndex: 0, charOffset: 0,
          parentParaIndex: ppi, controlIndex: cellPath[0].controlIndex,
          cellIndex: targetCellIdx, cellParaIndex: 0, cellPath: basePath,
        };
      }
    } else {
      if (where === 'end') {
        const paraCount = this.wasm.getCellParagraphCount(sec, ppi, ci!, targetCellIdx);
        const lastCpi = paraCount > 0 ? paraCount - 1 : 0;
        const lastParaLen = caretLength(this.wasm, { sectionIndex: sec, paragraphIndex: lastCpi, charOffset: 0, parentParaIndex: ppi, controlIndex: ci, cellIndex: targetCellIdx, cellParaIndex: lastCpi },
          () => this.wasm.getCellParagraphLength(sec, ppi, ci!, targetCellIdx, lastCpi));
        this.position = {
          sectionIndex: sec, paragraphIndex: lastCpi, charOffset: lastParaLen,
          parentParaIndex: ppi, controlIndex: ci, cellIndex: targetCellIdx, cellParaIndex: lastCpi,
        };
      } else {
        this.position = {
          sectionIndex: sec, paragraphIndex: 0, charOffset: 0,
          parentParaIndex: ppi, controlIndex: ci, cellIndex: targetCellIdx, cellParaIndex: 0,
        };
      }
    }
  }

  /**
   * 현재 셀/글상자 내용 전체를 선택한다 (한컴 ⌘A 정합) — 셀 첫 문단 시작 ~
   * 마지막 문단 끝. 중첩 표·글상자는 cellPath/flat 축 구분을 기존 셀 이동과 같이 따른다.
   */
  selectAllInCell(): boolean {
    if (!this.isInCell()) return false;
    const pos = this.position;
    const { sectionIndex: sec, parentParaIndex: ppi } = pos;
    if (ppi === undefined) throw new Error('셀 편집 대상의 부모 문단이 없습니다.');
    try {
      const cellPath = cellPathForEdit(pos);
      const outer = cellPath[0];
      // 글상자(1-depth)는 flat 조회 규약을 보존하되 선택 주소는 같은 경로를 가진다.
      const useCellPath = cellPath.length > 1 || !this.isInTextBox();
      const paraCount = useCellPath && cellPath
        ? this.wasm.getCellParagraphCountByPath(sec, ppi, JSON.stringify(cellPath))
        : this.wasm.getCellParagraphCount(sec, ppi, outer.controlIndex, outer.cellIndex);
      if (!Number.isSafeInteger(paraCount) || paraCount < 1) {
        throw new Error('셀 편집 대상에 문단이 없습니다.');
      }
      const lastCpi = paraCount - 1;
      const pathAtCpi = (cpi: number): CellPathEntry[] =>
        cellPath.map((e, i) => i < cellPath.length - 1 ? e : { ...e, cellParaIndex: cpi });
      const lastPath = pathAtCpi(lastCpi);
      const atCpi = (cpi: number, charOffset: number, codeGap?: number): DocumentPosition => {
        const p: DocumentPosition = {
          ...pos,
          paragraphIndex: cpi,
          controlIndex: outer.controlIndex,
          cellIndex: outer.cellIndex,
          cellParaIndex: cellPath.length === 1 ? cpi : outer.cellParaIndex,
          charOffset,
          cellPath: pathAtCpi(cpi),
        };
        delete p.codeGap;
        if (typeof codeGap === 'number') p.codeGap = codeGap;
        return p;
      };
      // [hwpx-cowork] 2026-12-15 셀·글상자 전체 선택도 한/글 2022 와 같게 첫 문단 앞 틈 부호(0)부터
      // 마지막 문단 논리 끝(인라인 차트·그림·표 포함, 틈 끝)까지 선택한다.
      const lastLen = this.cellCaretLength(
        atCpi(lastCpi, 0),
        () => (lastPath && useCellPath
          ? this.wasm.getCellParagraphLengthByPath(sec, ppi, JSON.stringify(lastPath))
          : this.wasm.getCellParagraphLength(sec, ppi, outer.controlIndex, outer.cellIndex, lastCpi)),
      );
      const startPos = atCpi(0, 0);
      const startGap = this.leadingCodeGap(startPos, true);
      // setAnchor()는 기존 anchor를 유지하므로, 부분 선택 상태에서 ⌘A를 눌러도
      // 범위가 셀 시작부터 잡히도록 먼저 선택을 비운다.
      this.clearSelection();
      this.moveTo(atCpi(0, 0, startGap ?? undefined));
      this.setAnchor();
      this.moveTo(atCpi(lastCpi, lastLen));
      return true;
    } catch (e) {
      console.warn('[CursorState] selectAllInCell 실패:', e);
      // false는 상위 단축키에서 본문 전체 선택으로 이어진다. 잘못된 셀은 확장하지 않는다.
      throw e;
    }
  }

  /** 표 밖으로 나가기 (delta: +1=다음 위치, -1=이전 위치) — Tab/Shift+Tab 전용 */
  private exitTable(delta: number): void {
    const { sectionIndex: sec, parentParaIndex: ppi } = this.position;
    if (delta > 0) {
      const paraCount = this.wasm.getParagraphCount(sec);
      if (ppi! + 1 < paraCount) {
        this.position = { sectionIndex: sec, paragraphIndex: ppi! + 1, charOffset: 0 };
      } else {
        return;
      }
    } else {
      this.position = { sectionIndex: sec, paragraphIndex: ppi!, charOffset: 0 };
    }
    this.updateRect();
  }

  // ─── 캐럿 좌표 갱신 ───────────────────────────────────

  /** WASM에서 캐럿 좌표를 갱신한다 */
  updateRect(strict = false): void {
    try {
      // 머리말/꼬리말 편집 모드
      if (this._headerFooterMode !== 'none') {
        this.preparedFocusedGeometry = null;
        this.focusedGeometryValid = false;
        this.focusedGeometryRevision = null;
        const isHeader = this._headerFooterMode === 'header';
        this.rect = this.wasm.getCursorRectInHeaderFooter(
          this._hfSectionIdx, isHeader, this._hfApplyTo,
          this._hfParaIdx, this._hfCharOffset, this._hfPreviewPage,
        );
        return;
      }

      // 각주 편집 모드
      if (this._footnoteMode) {
        this.preparedFocusedGeometry = null;
        this.focusedGeometryValid = false;
        this.focusedGeometryRevision = null;
        const noteRect = this.wasm.getCursorRectInNote?.(
          this._fnSectionIdx,
          this._fnParaIdx,
          this._fnControlIdx,
          this._fnInnerParaIdx,
          this._fnCharOffset,
        );
        if (noteRect) {
          this._fnPageNum = noteRect.pageIndex; // [hwpx-cowork] 논리 주석 위치가 배치된 최신 쪽
          this.rect = noteRect;
          return;
        }
        this.rect = this.wasm.getCursorRectInFootnote(
          this._fnPageNum, this._fnFootnoteIndex, this._fnInnerParaIdx, this._fnCharOffset,
        );
        return;
      }

      if (this.applyPreparedFocusedCellCursorGeometry()) {
        return;
      }

      if ((this.position.cellPath?.length ?? 0) > 0) {
        // cellPath가 있으면 1-depth 표/글상자도 경로 기반 API 사용
        const { sectionIndex: sec, parentParaIndex: ppi, cellPath, charOffset } = this.position;
        const pathJson = JSON.stringify(cellPath);
        // [#2021] 직전 캐럿 페이지를 힌트로 — 거대 표 문서의 선형 페이지 탐색 회피
        const hintPage = this.rect?.pageIndex;
        this.rect = this.codeGapCaretInCell() ?? (hintPage != null
          ? this.wasm.getCursorRectByPathNear(sec, ppi!, pathJson, charOffset, hintPage)
          : this.wasm.getCursorRectByPath(sec, ppi!, pathJson, charOffset));
      } else if (this.isInCell()) {
        const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellIndex: cei, cellParaIndex: cpi, charOffset } = this.position;
        this.rect = this.codeGapCaretInCell() ?? this.wasm.getCursorRectInCell(sec, ppi!, ci!, cei!, cpi!, charOffset);
      } else {
        // [hwpx-cowork] 조판 부호 틈 자리면 그 자리 뒤 부호 표지 앞
        const gap = this.currentCodeGap();
        if (gap === null) this.codeGap = null;
        this.rect = (gap !== null
          ? this.wasm.getCodeGapCaret?.(this.position.sectionIndex, this.position.paragraphIndex, this.position.charOffset, gap)
          : null) ?? this.wasm.getCursorRect(
          this.position.sectionIndex,
          this.position.paragraphIndex,
          this.position.charOffset,
        );
      }
      // WASM 결과가 hitTest의 cursorRect와 페이지가 다르면 잘못된 좌표 → 폴백
      if (this.rect && this.position.cursorRect &&
          this.rect.pageIndex !== this.position.cursorRect.pageIndex) {
        if (strict) throw new Error('복구한 커서 페이지를 확인할 수 없습니다.');
        console.warn('[CursorState] 캐럿 페이지 불일치 (WASM=%d, hitTest=%d) → hitTest 폴백',
          this.rect.pageIndex, this.position.cursorRect.pageIndex);
        this.rect = { ...this.position.cursorRect };
      }
      this.focusedGeometryValid = this.rect !== null;
      this.focusedGeometryRevision = null;
    } catch (e) {
      this.invalidateFocusedCellCursorGeometry();
      if (strict) throw e;
      // getCursorRect 실패 시 hitTest에서 전달된 cursorRect 폴백
      const pos = this.position;
      if (pos.cursorRect) {
        console.warn('[CursorState] updateRect 실패 → hitTest 폴백 pos=(%d,%d,%d) cell=(%s,%s,%s,%s):',
          pos.sectionIndex, pos.paragraphIndex, pos.charOffset,
          pos.parentParaIndex, pos.controlIndex, pos.cellIndex, pos.cellParaIndex, e);
        this.rect = { ...pos.cursorRect };
      } else {
        // 인라인 컨트롤 위치 건너뛰기는 정상 동작 (조판부호 감추기 모드)
        const msg = String(e);
        if (!msg.includes('인라인 컨트롤 위치')) {
          console.warn('[CursorState] updateRect 실패 → rect=null pos=(%d,%d,%d) cell=(%s,%s,%s,%s):',
            pos.sectionIndex, pos.paragraphIndex, pos.charOffset,
            pos.parentParaIndex, pos.controlIndex, pos.cellIndex, pos.cellParaIndex, e);
        }
        this.rect = null;
      }
    }
  }

  // ─── F5 셀 블록 선택 모드 ─────────────────────────────────

  /** 셀 선택 모드에 진입한다. 현재 셀의 row/col이 anchor/focus가 된다. */
  enterCellSelectionMode(reason: CellSelectionReason = 'manual'): boolean {
    if (!this.isInCell() || (this.isInTextBox() && this.nestingDepth() < 2)) return false;
    const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellIndex: cei, cellPath } = this.position;
    if (ppi === undefined || ci === undefined || cei === undefined) return false;

    try {
      let info, dims;
      if ((cellPath?.length ?? 0) > 0) {
        // cellPath가 있으면 1-depth 표도 경로 기반 API 사용
        const pathJson = JSON.stringify(cellPath);
        info = this.wasm.getCellInfoByPath(sec, ppi, pathJson);
        dims = this.wasm.getTableDimensionsByPath(sec, ppi, pathJson);
      } else {
        info = this.wasm.getCellInfo(sec, ppi, ci, cei);
        dims = this.wasm.getTableDimensions(sec, ppi, ci);
      }
      this.cellAnchor = { row: info.row, col: info.col };
      this.cellFocus = { row: info.row, col: info.col };
      this.cellTableCtx = { sec, ppi, ci, rowCount: dims.rowCount, colCount: dims.colCount, cellPath };
      this._cellSelectionMode = true;
      this._cellSelectionPhase = 1;
      this._cellSelectionReason = reason;
      return true;
    } catch (e) {
      console.warn('[CursorState] enterCellSelectionMode 실패:', e);
      return false;
    }
  }

  /** 셀 선택 모드를 종료한다. */
  exitCellSelectionMode(): void {
    this._cellSelectionMode = false;
    this._cellSelectionPhase = 1;
    this._cellSelectionReason = 'manual';
    this.cellAnchor = null;
    this.cellFocus = null;
    this.excludedCells.clear();
    this.cellTableCtx = null;
  }

  /** 셀 선택 단계를 반환한다. */
  getCellSelectionPhase(): CellSelectionPhase { return this._cellSelectionPhase; }

  /** 방향키 이동·확장의 활성 끝점. renderer가 정렬 range에서 방향을 다시 추론하지 않게 한다. */
  getCellSelectionFocus(): CellSelectionPoint | null {
    if (!this._cellSelectionMode || !this.cellFocus) return null;
    return { ...this.cellFocus };
  }

  /**
   * [Task #6741] 셀 블록 선택을 undo 복원용으로 캡처한다.
   *
   * 한컴은 셀 블록에서 내용을 지우고 되돌리면 지우기 전 블록을 되살린다(#6741 실측).
   * rhwp 는 히스토리 점프 시 파생 상태를 해제하므로(#2339), 되살리려면 해제 전에
   * 잡아 둔 값이 필요하다 — F3 확장 단계가 `blockPhase` 로 그렇게 하는 것과 같다(#5691).
   *
   * `rowCount`/`colCount` 는 담지 않는다. 복원 시점의 표에서 다시 읽어야 그 사이
   * 행·열이 바뀐 경우에 유령 범위를 만들지 않는다.
   */
  captureCellSelection(): CellBlockSelectionState | null {
    if (!this._cellSelectionMode || !this.cellAnchor || !this.cellFocus || !this.cellTableCtx) return null;
    const { sec, ppi, ci, cellPath } = this.cellTableCtx;
    return {
      sec, ppi, ci,
      cellPath: cellPath ? cellPath.map((e) => ({ ...e })) : undefined,
      anchor: { ...this.cellAnchor },
      focus: { ...this.cellFocus },
      phase: this._cellSelectionPhase,
      reason: this._cellSelectionReason,
      excluded: [...this.excludedCells],
    };
  }

  /**
   * [Task #6741] 캡처한 셀 블록 선택을 되살린다.
   *
   * 표가 사라졌거나 행·열이 줄어 범위가 밖으로 나가면 되살리지 않고 `false` 를 준다 —
   * 유령 범위를 만들지 않는 것이 #2339 가 세운 규약이다.
   */
  restoreCellSelection(state: CellBlockSelectionState): boolean {
    let dims: { rowCount: number; colCount: number };
    try {
      dims = state.cellPath && state.cellPath.length > 0
        ? this.wasm.getTableDimensionsByPath(state.sec, state.ppi, JSON.stringify(state.cellPath))
        : this.wasm.getTableDimensions(state.sec, state.ppi, state.ci);
    } catch {
      return false;
    }
    const inside = (p: CellSelectionPoint) =>
      p.row >= 0 && p.col >= 0 && p.row < dims.rowCount && p.col < dims.colCount;
    if (!inside(state.anchor) || !inside(state.focus)) return false;

    this.cellAnchor = { ...state.anchor };
    this.cellFocus = { ...state.focus };
    this.cellTableCtx = {
      sec: state.sec, ppi: state.ppi, ci: state.ci,
      rowCount: dims.rowCount, colCount: dims.colCount,
      cellPath: state.cellPath,
    };
    this._cellSelectionMode = true;
    this._cellSelectionPhase = state.phase;
    this._cellSelectionReason = state.reason;
    this.excludedCells = new Set(state.excluded);
    return true;
  }

  /** 열 경계 재유도 뒤에도 같은 모델 셀이 선택되도록 셀 블록 좌표를 옮긴다. */
  remapCellSelectionColumns(changes: TableColumnChange[], vertical = false): void {
    const state = this.captureCellSelection();
    if (!state || changes.length === 0) return;
    const remap = (point: CellSelectionPoint, endOfRange = false): CellSelectionPoint => {
      const lane = vertical ? point.col : point.row;
      const axis = vertical ? point.row : point.col;
      const change = changes.find(([row, rowSpan, col, span]) =>
        lane >= row && lane < row + rowSpan && axis >= col && axis < col + span);
      if (!change) return point;
      const [, , previousCol, previousSpan, col, span] = change;
      const offset = axis - previousCol;
      const next = col + (endOfRange && offset + 1 === previousSpan ? span - 1 : Math.min(offset, span - 1));
      return vertical ? {row:next, col:lane} : {row:lane, col:next};
    };
    this.restoreCellSelection({
      ...state,
      anchor: remap(state.anchor, vertical ? state.anchor.row > state.focus.row : state.anchor.col > state.focus.col),
      focus: remap(state.focus, vertical ? state.focus.row > state.anchor.row : state.focus.col > state.anchor.col),
      excluded: state.excluded.map(key => {
        const [row, col] = key.split(',').map(Number);
        const next = remap({ row, col });
        return excludedCellKey(next.row, next.col);
      }),
    });
  }

  /** F5 반복: 셀 선택 단계를 다음으로 진행한다. */
  advanceCellSelectionPhase(): void {
    if (!this._cellSelectionMode || !this.cellTableCtx) return;
    if (this._cellSelectionPhase === 1) {
      // phase 1→2: 범위 선택 모드 (anchor 고정, 방향키로 focus 확장)
      this._cellSelectionPhase = 2;
    } else if (this._cellSelectionPhase === 2) {
      // phase 2→3: 전체 셀 선택
      this._cellSelectionPhase = 3;
      this.selectAllCells();
    }
  }

  /** [hwpx-cowork] 한/글 셀 블록에서 F7은 현재 열, F8은 현재 행 전체를 선택한다. */
  selectCellLine(column: boolean): void {
    if (!this.cellTableCtx || !this.cellFocus) return;
    const { row, col } = this.cellFocus;
    this.cellAnchor = column ? { row: 0, col } : { row, col: 0 };
    this.cellFocus = column
      ? { row: this.cellTableCtx.rowCount - 1, col }
      : { row, col: this.cellTableCtx.colCount - 1 };
    this.excludedCells.clear();
    this._cellSelectionPhase = 2;
  }

  private selectAllCells(): void {
    if (!this.cellTableCtx) return;
    this.cellAnchor = { row: 0, col: 0 };
    this.cellFocus = { row: this.cellTableCtx.rowCount - 1, col: this.cellTableCtx.colCount - 1 };
    this.excludedCells.clear();
  }

  /** 범위 선택: anchor 고정, focus만 이동 (phase 2) */
  expandCellSelection(deltaRow: number, deltaCol: number): void {
    if (!this._cellSelectionMode || !this.cellFocus || !this.cellTableCtx) return;
    const { rowCount, colCount } = this.cellTableCtx;
    this.cellFocus = {
      row: Math.max(0, Math.min(rowCount - 1, this.cellFocus.row + deltaRow)),
      col: Math.max(0, Math.min(colCount - 1, this.cellFocus.col + deltaCol)),
    };
  }

  /** 셀 선택 모드인가? */
  isInCellSelectionMode(): boolean {
    return this._cellSelectionMode;
  }

  /** 보호 셀 클릭으로 진입한 셀 선택 모드인가? */
  isProtectedCellSelectionMode(): boolean {
    return this._cellSelectionMode && this._cellSelectionReason === 'protected';
  }

  // ─── F5 본문 블록 선택 (#220) ──────────────────────
  isInBlockSelectionMode(): boolean { return this._blockSelectionMode; }

  enterBlockSelectionMode(): void {
    this._blockSelectionMode = true;
    this._expandPhase = 0;
    this.anchor = { ...this.position };
  }

  exitBlockSelectionMode(): void {
    this._blockSelectionMode = false;
    this._expandPhase = 0;
    this.clearSelection();
  }

  expandSelection(): void {
    this._expandPhase++;
    const pos = this.position;
    const sec = pos.sectionIndex;
    const para = pos.paragraphIndex;
    try {
      // [hwpx-cowork] 2026-12-15 본문 캐럿은 논리 자리 — 글(글자 자리)에서 찾은 범위를 논리 자리로 돌린다(그림·각주가 든 문단)
      const body = pos.parentParaIndex === undefined;
      const toText = (o: number) => (body ? this.bodyTextOffset(sec, para, o) : o);
      const toLogical = (o: number) => (body ? this.bodyLogicalOffset(sec, para, o) : o);
      if (this._expandPhase === 1) {
        // 단어 선택 — 현재 위치의 단어 범위
        const paraLen = this.wasm.getParagraphLength(sec, para);
        const text = this.wasm.getTextRange(sec, para, 0, paraLen);
        const { start, end } = findWordAt(text, toText(pos.charOffset));
        this.anchor = { ...pos, charOffset: toLogical(start) };
        this.position = { ...pos, charOffset: toLogical(end) };
      } else if (this._expandPhase === 2) {
        // 문장 선택 (#839, 한컴 F3 5단계 정합)
        const paraLen = this.wasm.getParagraphLength(sec, para);
        const text = this.wasm.getTextRange(sec, para, 0, paraLen);
        const { start, end } = findSentenceAt(text, toText(pos.charOffset));
        this.anchor = { ...pos, charOffset: toLogical(start) };
        this.position = { ...pos, charOffset: toLogical(end) };
      } else if (this._expandPhase === 3) {
        // 문단 전체 선택
        const paraLen = body ? this.bodyCaretLength(sec, para) : this.wasm.getParagraphLength(sec, para);
        this.anchor = { ...pos, charOffset: 0 };
        this.position = { ...pos, charOffset: paraLen };
      } else if (this._expandPhase === 4) {
        // 구역 전체 선택
        const paraCount = this.wasm.getParagraphCount(sec);
        const lastParaLen = this.bodyCaretLength(sec, paraCount - 1);
        this.anchor = { sectionIndex: sec, paragraphIndex: 0, charOffset: 0 };
        this.position = { sectionIndex: sec, paragraphIndex: paraCount - 1, charOffset: lastParaLen };
      } else {
        // 문서 전체 선택
        const secCount = this.wasm.getSectionCount();
        const lastSec = secCount - 1;
        const lastParaCount = this.wasm.getParagraphCount(lastSec);
        const lastParaLen = this.bodyCaretLength(lastSec, lastParaCount - 1);
        this.anchor = { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
        this.position = { sectionIndex: lastSec, paragraphIndex: lastParaCount - 1, charOffset: lastParaLen };
        this._expandPhase = 5; // cap
      }
      this.updateRect();
    } catch (e) {
      console.warn('[CursorState] expandSelection 실패:', e);
    }
  }

  /** 셀 선택을 화살표 방향으로 이동한다 (anchor/focus 함께 이동, 단일 셀 선택). */
  moveCellSelection(deltaRow: number, deltaCol: number): void {
    if (!this._cellSelectionMode || !this.cellFocus || !this.cellTableCtx) return;
    const { rowCount, colCount } = this.cellTableCtx;
    const { sec, ppi, ci, cellPath } = this.cellTableCtx;

    // 현재 셀의 병합 정보 조회
    let bboxes: CellBbox[];
    try {
      bboxes = cellPath
        ? this.wasm.getTableCellBboxesByPath(sec, ppi, JSON.stringify(cellPath))
        : this.wasm.getTableCellBboxes(sec, ppi, ci!);
    } catch { bboxes = []; }

    const curCell = bboxes.find(b =>
      this.cellFocus!.row >= b.row && this.cellFocus!.row < b.row + b.rowSpan &&
      this.cellFocus!.col >= b.col && this.cellFocus!.col < b.col + b.colSpan
    );

    let newRow = this.cellFocus.row;
    let newCol = this.cellFocus.col;

    if (curCell) {
      if (deltaCol > 0) {
        // 오른쪽: 현재 셀의 오른쪽 끝 다음 열로 이동
        newCol = curCell.col + curCell.colSpan;
        if (newCol >= colCount) {
          // 오른쪽에 셀 없음 → 다음 행 첫 열
          newRow = curCell.row + curCell.rowSpan;
          newCol = 0;
        }
      } else if (deltaCol < 0) {
        // 왼쪽: 현재 셀 왼쪽 열로 이동
        newCol = curCell.col - 1;
        if (newCol < 0) {
          // 왼쪽에 셀 없음 → 이전 행 마지막 열
          newRow = curCell.row - 1;
          newCol = colCount - 1;
        }
      } else if (deltaRow > 0) {
        // 아래: 현재 셀 하단 다음 행으로 이동
        newRow = curCell.row + curCell.rowSpan;
      } else if (deltaRow < 0) {
        // 위: 현재 셀 위 행으로 이동
        newRow = curCell.row - 1;
      }
    } else {
      newRow += deltaRow;
      newCol += deltaCol;
    }

    // 범위 체크: 표 경계를 벗어나면 이동하지 않음
    if (newRow < 0 || newRow >= rowCount || newCol < 0 || newCol >= colCount) {
      return; // 표 끝 → 멈춤
    }

    this.cellAnchor = { row: newRow, col: newCol };
    this.cellFocus = { row: newRow, col: newCol };
    this.excludedCells.clear();

    // F5 단일 셀 선택의 화살표 이동은 하이라이트뿐 아니라 실제 편집 캐럿도 대상 셀 첫 위치로 옮긴다.
    // 그래야 셀 선택을 끝낸 직후의 입력·서식 명령이 표시된 셀에 적용된다.
    const targetCell = bboxes.find(b =>
      newRow >= b.row && newRow < b.row + b.rowSpan
        && newCol >= b.col && newCol < b.col + b.colSpan,
    );
    if (!targetCell) return;
    this.preferredX = null;
    this.atLineEnd = false;
    this.moveToCellByIndex(sec, ppi, ci, cellPath, targetCell.cellIdx, 'start');
    this.updateRect();
  }

  /** Shift+클릭: anchor 고정, focus를 클릭 셀로 이동 (범위 선택). */
  shiftSelectCell(row: number, col: number): void {
    this.setCellSelectionFocus(row, col);
  }

  /** 마우스 드래그 시작 셀을 anchor/focus로 지정한다. */
  setCellSelectionAnchor(row: number, col: number): void {
    if (!this._cellSelectionMode || !this.cellTableCtx) return;
    const clamped = this.clampCellSelectionPoint(row, col);
    this.cellAnchor = clamped;
    this.cellFocus = clamped;
    this.excludedCells.clear();
    this._cellSelectionPhase = 1;
  }

  /** 셀 선택 anchor를 유지하고 focus만 갱신한다. */
  setCellSelectionFocus(row: number, col: number): void {
    if (!this._cellSelectionMode || !this.cellTableCtx) return;
    this.cellFocus = this.clampCellSelectionPoint(row, col);
    this.excludedCells.clear();
  }

  private clampCellSelectionPoint(row: number, col: number): { row: number; col: number } {
    if (!this.cellTableCtx) return { row, col };
    const { rowCount, colCount } = this.cellTableCtx;
    return {
      row: Math.max(0, Math.min(rowCount - 1, row)),
      col: Math.max(0, Math.min(colCount - 1, col)),
    };
  }

  /** [hwpx-cowork] Ctrl+클릭은 떨어진 셀도 더한다. 새 사각형에 들어오는 중간 셀은 제외한다. */
  ctrlToggleCell(row: number, col: number): void {
    const range = this.getSelectedCellRange();
    if (!range) return;
    const key = excludedCellKey(row, col);
    if (row < range.startRow || row > range.endRow || col < range.startCol || col > range.endCol) {
      const top = Math.min(row, range.startRow), bottom = Math.max(row, range.endRow);
      const left = Math.min(col, range.startCol), right = Math.max(col, range.endCol);
      for (let r = top; r <= bottom; r++) {
        for (let c = left; c <= right; c++) {
          if (r < range.startRow || r > range.endRow || c < range.startCol || c > range.endCol) {
            this.excludedCells.add(excludedCellKey(r, c));
          }
        }
      }
      this.cellFocus = { row: row < range.startRow ? top : bottom, col: col < range.startCol ? left : right };
      this.cellAnchor = { row: this.cellFocus.row === top ? bottom : top, col: this.cellFocus.col === left ? right : left };
      this.excludedCells.delete(key);
      return;
    }
    if (this.excludedCells.has(key)) {
      this.excludedCells.delete(key);
    } else {
      this.excludedCells.add(key);
    }
  }

  /** 선택된 셀 범위를 반환한다 (정렬된 start/end). */
  getSelectedCellRange(): { startRow: number; startCol: number; endRow: number; endCol: number } | null {
    if (!this._cellSelectionMode || !this.cellAnchor || !this.cellFocus) return null;
    return {
      startRow: Math.min(this.cellAnchor.row, this.cellFocus.row),
      startCol: Math.min(this.cellAnchor.col, this.cellFocus.col),
      endRow: Math.max(this.cellAnchor.row, this.cellFocus.row),
      endCol: Math.max(this.cellAnchor.col, this.cellFocus.col),
    };
  }

  /** 제외된 셀 목록을 반환한다. */
  getExcludedCells(): Set<string> {
    return this.excludedCells;
  }

  /** 현재 셀 선택의 표 컨텍스트를 반환한다 (셀 bbox 조회용). */
  getCellTableContext(): { sec: number; ppi: number; ci: number; cellPath?: CellPathEntry[] } | null {
    if (this.cellTableCtx) return this.cellTableCtx;
    if (!this.isInCell()) return null;

    const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellPath } = this.position;
    if (ppi === undefined || ci === undefined) return null;
    return { sec, ppi, ci, cellPath };
  }

  // ─── 표 객체 선택 모드 ─────────────────────────────────

  /** 현재 셀 위치의 표를 객체 선택한다. 셀 내부가 아니면 false.
   *
   *  [Task #919] 글상자 안 표 셀 (isInTextBox + cellPath.length >= 2) 도
   *  허용 — 가장 안쪽 표를 객체 선택한다. 한컴 UX 정합 (글상자 안 표 Esc).
   *  글상자 직접 셀 (cellPath.length === 1, 글상자 자체) 은 표가 아니므로 제외.
   */
  enterTableObjectSelection(): boolean {
    if (!this.isInCell()) return false;
    const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellPath } = this.position;
    if (ppi === undefined || ci === undefined) return false;
    // 글상자 안 본문 (cellPath.length === 1, 글상자 자체) → 표 객체 선택 대상 아님
    if (this.isInTextBox() && (cellPath?.length ?? 0) < 2) return false;
    this._tableObjectSelected = true;
    if (cellPath && cellPath.length > 1) {
      // 중첩 표: 내부 표를 선택 (cellPath 포함)
      this.selectedTableRef = { sec, ppi, ci, cellPath };
    } else {
      this.selectedTableRef = { sec, ppi, ci };
    }
    return true;
  }

  /** 지정한 표를 객체 선택한다 (커서 위치와 무관).
   *
   *  [#7442] `cellPath`(깊이 ≥2)가 오면 중첩 표를 가리킨다 — 테두리 클릭으로
   *  안쪽 표를 선택할 때 사용. 깊이 1 이하면 평면 참조와 동일하므로 버린다.
   */
  enterTableObjectSelectionDirect(
    sec: number, ppi: number, ci: number,
    cellPath?: CellPathEntry[],
  ): void {
    this._tableObjectSelected = true;
    this.selectedTableRef =
      cellPath && cellPath.length > 1 ? { sec, ppi, ci, cellPath } : { sec, ppi, ci };
  }

  /** 표 객체 선택을 해제한다. */
  exitTableObjectSelection(): void {
    this._tableObjectSelected = false;
    this.selectedTableRef = null;
  }

  /** 표 객체 선택 모드인가? */
  isInTableObjectSelection(): boolean {
    return this._tableObjectSelected;
  }

  /** 선택된 표의 참조 정보를 반환한다. */
  getSelectedTableRef(): { sec: number; ppi: number; ci: number; cellPath?: CellPathEntry[] } | null {
    return this.selectedTableRef;
  }

  /** 표 이동 후 selectedTableRef의 ppi/ci를 갱신한다. */
  updateSelectedTableRef(sec: number, ppi: number, ci: number): void {
    if (!this.selectedTableRef) return;
    this.selectedTableRef = { ...this.selectedTableRef, sec, ppi, ci };
  }

  /**
   * [hwpx-cowork] 2026-12-15 고른 개체(표·그림·도형·수식)가 놓인 본문 문단의 그 개체 자리로 캐럿을 옮긴다.
   *
   *  - 고른 채 글을 치면(mode 'type') 개체 바로 앞에 들어간다 — 글자처럼 취급한 개체·떠 있는 개체 모두.
   *  - Esc(mode 'escape') 는 글자처럼 취급한 개체면 그 앞, 떠 있는 개체면 그 뒤(끔 보기에서 떠 있는 개체 앞에는 멈출 자리가 없다).
   * 예전에는 표 바깥 테두리를 눌러 고른 표(캐럿을 옮기지 않는 길)에서 글을 치면 예전 캐럿 자리(다른 문단)에 들어갔고,
   * Esc 는 다음 문단 머리(표)·그 문단 머리(그림)로 갔다. 칸·글상자·머리말·각주 안 개체는 false(부른 쪽이 예전 길).
   */
  moveToObjectAnchor(
    ref: { sec: number; ppi: number; ci: number; cellPath?: CellPathEntry[]; cellIdx?: number; headerFooter?: unknown; noteRef?: unknown } | null,
    mode: 'type' | 'escape',
  ): boolean {
    if (!ref || (ref.cellPath?.length ?? 0) > 0 || ref.cellIdx !== undefined || ref.headerFooter || ref.noteRef) return false;
    if (this._headerFooterMode !== 'none' || this._footnoteMode) return false;
    let at: number | undefined;
    try { at = this.wasm.getControlTextPositions(ref.sec, ref.ppi)[ref.ci]; } catch { return false; }
    if (at === undefined || at < 0) return false;
    this.position = { sectionIndex: ref.sec, paragraphIndex: ref.ppi, charOffset: at };
    this.setCodeGap(null);
    // 떠 있는 개체는 그 자리 틈의 부호 하나다(앞 = 그 부호 앞 틈, 뒤 = 다음 틈). 글자처럼 취급한 개체는 글자 칸이라 at 의 틈 끝이 바로 그 앞
    const info = this.wasm.getCodeGap?.({ sec: ref.sec, para: ref.ppi }, at);
    const b = info ? info.codes.findIndex((c) => c.item === 'control' && c.codeIndex === ref.ci) : -1;
    if (info && b >= 0) {
      const g = mode === 'type' ? b : b + 1;
      this.setCodeGap(g >= info.codes.length ? null : g);
    }
    this.updateRect();
    return true;
  }

  /** 표 객체 선택 상태에서 표 밖으로 커서를 이동한다. */
  moveOutOfSelectedTable(): void {
    if (!this.selectedTableRef) return;
    const { sec, ppi, cellPath } = this.selectedTableRef;

    if (cellPath && cellPath.length > 1) {
      // 중첩 표 객체 선택 → 외부 셀로 이동 (한 단계 위)
      // [Task #919] 글상자 안 표였으면 (가장 바깥이 글상자 = isTextBox) 유지.
      const wasInTextBox = this.position.isTextBox === true;
      const outerPath = cellPath.slice(0, -1);
      const lastOuter = outerPath[outerPath.length - 1];
      // outerPath.length === 1 이고 글상자였으면 isTextBox 유지 → 다음 Esc 시
      // 글상자 객체 선택으로 전이 가능
      const stillInTextBox = wasInTextBox && outerPath.length === 1;
      this.position = {
        sectionIndex: sec,
        paragraphIndex: lastOuter.cellParaIndex,
        charOffset: 0,
        parentParaIndex: ppi,
        controlIndex: outerPath[0].controlIndex,
        cellIndex: lastOuter.cellIndex,
        cellParaIndex: lastOuter.cellParaIndex,
        cellPath: outerPath,
        isTextBox: stillInTextBox ? true : undefined,
      };
    } else {
      // 단일 표 객체 선택 → 표 밖으로 이동
      const paraCount = this.wasm.getParagraphCount(sec);
      if (ppi + 1 < paraCount) {
        this.position = { sectionIndex: sec, paragraphIndex: ppi + 1, charOffset: 0 };
      } else if (ppi > 0) {
        const prevLen = this.bodyCaretLength(sec, ppi - 1);
        this.position = { sectionIndex: sec, paragraphIndex: ppi - 1, charOffset: prevLen };
      } else {
        // [hwpx-cowork] 2026-12-15 본문이 1문단뿐인 문서에서도 표 객체 선택을 풀면 본문 문단으로 나간다
        // (종전에는 셀 안 position 이 그대로 남아 Ctrl+A 가 표 한 칸만 골랐다).
        this.position = { sectionIndex: sec, paragraphIndex: ppi, charOffset: 0 };
      }
    }
    this.exitTableObjectSelection();
    this.updateRect();
  }

  // ── 그림/글상자 객체 선택 모드 ─────────────────────────────────
  private _pictureObjectSelected = false;
  private selectedPictureRef: PictureSelectionRef | null = null;
  /** 다중 선택된 개체 목록 */
  private selectedPictureRefs: PictureSelectionRef[] = [];

  /** 지정한 개체(그림/글상자/묶음)를 객체 선택한다.
   * [Task #825] `headerFooter` — 머리말/꼬리말 안 그림일 때 outer 위치 marker 보존. */
  enterPictureObjectSelectionDirect(
    sec: number, ppi: number, ci: number,
    type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole' = 'image',
    cellIdx?: number, cellParaIdx?: number,
    headerFooter?: { kind: 'header' | 'footer'; outerParaIdx: number; outerControlIdx: number },
    outerTableControlIdx?: number,
    cellPath?: CellPathEntry[],
    noteRef?: any,
    missing?: boolean,
    pageIndex?: number,
  ): void {
    this.exitTableObjectSelection();
    this._pictureObjectSelected = true;
    this.selectedPictureRef = { sec, ppi, ci, type, cellIdx, cellParaIdx, outerTableControlIdx, cellPath, noteRef, headerFooter, missing, pageIndex };
    this.selectedPictureRefs = [{ ...this.selectedPictureRef }];
  }

  /** Shift+클릭: 개체를 다중 선택에 추가/제거 (토글) */
  togglePictureObjectSelection(ref: PictureSelectionRef): void;
  togglePictureObjectSelection(sec: number, ppi: number, ci: number, type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole'): void;
  togglePictureObjectSelection(
    refOrSec: PictureSelectionRef | number,
    ppi?: number,
    ci?: number,
    type?: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole',
  ): void {
    this.exitTableObjectSelection();
    this._pictureObjectSelected = true;
    const ref: PictureSelectionRef =
      typeof refOrSec === 'number'
        ? { sec: refOrSec, ppi: ppi!, ci: ci!, type: type! }
        : refOrSec;
    const idx = this.selectedPictureRefs.findIndex(r =>
      r.sec === ref.sec &&
      r.ppi === ref.ppi &&
      r.ci === ref.ci &&
      JSON.stringify(r.cellPath ?? []) === JSON.stringify(ref.cellPath ?? []),
    );
    if (idx >= 0) {
      this.selectedPictureRefs.splice(idx, 1);
      if (this.selectedPictureRefs.length === 0) {
        this.exitPictureObjectSelection();
        return;
      }
    } else {
      this.selectedPictureRefs.push({ ...ref });
    }
    // 기본 ref는 마지막 선택된 개체
    const last = this.selectedPictureRefs[this.selectedPictureRefs.length - 1];
    this.selectedPictureRef = { ...last };
  }

  /** 개체 객체 선택을 해제한다. */
  exitPictureObjectSelection(): void {
    this._pictureObjectSelected = false;
    this.selectedPictureRef = null;
    this.selectedPictureRefs = [];
  }

  /** 개체 객체 선택 모드인가? */
  isInPictureObjectSelection(): boolean {
    return this._pictureObjectSelected;
  }

  /** 선택된 개체의 참조 정보를 반환한다. */
  getSelectedPictureRef(): PictureSelectionRef | null {
    return this.selectedPictureRef;
  }

  /** 다중 선택된 개체 목록 반환 */
  getSelectedPictureRefs(): PictureSelectionRef[] {
    return this.selectedPictureRefs;
  }

  /** 다중 선택 상태인가? */
  isMultiPictureSelection(): boolean {
    return this.selectedPictureRefs.length > 1;
  }

  /**
   * 선택된 개체 **밖**(인접 문단)의 위치. 커서를 옮기지도, 선택을 풀지도 않는다 (Task #3351).
   *
   * `moveOutOfSelectedPicture` 가 쓰던 규칙을 그대로 꺼낸 것이다. 개체 조작을 히스토리에
   * 기록하는 쪽은 **위치만** 필요한데, 그러자고 선택을 푸는 메서드를 부를 수는 없기 때문이다.
   * 규칙이 갈라지면 Delete 키 경로와 메뉴 경로의 착지가 또 어긋난다.
   *
   * 인접 문단을 잡을 수 없으면(개체가 든 문단이 유일) `null` 이다.
   */
  positionOutsideSelectedPicture(): DocumentPosition | null {
    if (!this.selectedPictureRef) return null;
    const { sec, ppi } = this.selectedPictureRef;
    return this.positionOutsideObject(sec, ppi);
  }

  /**
   * `sec` 구역 `ppi` 문단에 놓인 개체 **밖**의 위치 (Task #3351).
   *
   * 선택 상태를 읽지 않고 ref 만 받는다 — 클릭으로 z순서를 바꾸는 경로처럼 **선택 진입 전에**
   * 기록해야 하는 자리가 있기 때문이다. 인접 문단을 잡을 수 없으면 `null`.
   */
  positionOutsideObject(sec: number, ppi: number): DocumentPosition | null {
    const paraCount = this.wasm.getParagraphCount(sec);
    if (ppi + 1 < paraCount) {
      return { sectionIndex: sec, paragraphIndex: ppi + 1, charOffset: 0 };
    }
    if (ppi > 0) {
      const prevLen = this.bodyCaretLength(sec, ppi - 1);
      return { sectionIndex: sec, paragraphIndex: ppi - 1, charOffset: prevLen };
    }
    return null;
  }

  /** 개체 객체 선택 상태에서 개체 밖으로 커서를 이동한다. */
  moveOutOfSelectedPicture(): void {
    if (!this.selectedPictureRef) return;
    const { sec, ppi } = this.selectedPictureRef;
    const outside = this.positionOutsideSelectedPicture();
    // [hwpx-cowork] 2026-12-15 1문단 문서의 개체 선택 해제(Ctrl+A 등)에서도 본문 문단으로 나간다.
    this.position = outside ?? { sectionIndex: sec, paragraphIndex: ppi, charOffset: 0 };
    this.exitPictureObjectSelection();
    this.updateRect();
  }

  /** Esc는 선택 개체의 원래 편집 컨테이너로 복귀한다. 삭제·붙여넣기의 인접 문단 착지와 구분한다. */
  returnToSelectedObjectOwner(): void {
    const ref = this.selectedPictureRef;
    if (!ref) return;
    // 머리말·각주 모드는 이미 해당 컨테이너의 커서를 보존하고 있다.
    if (!ref.headerFooter && !ref.noteRef) {
      const path = ref.cellPath?.map(entry => ({ ...entry }));
      if (path?.length) {
        const last = path[path.length - 1];
        this.position = {
          sectionIndex: ref.sec,
          paragraphIndex: last.cellParaIndex,
          charOffset: 0,
          parentParaIndex: ref.ppi,
          controlIndex: path[0].controlIndex,
          cellIndex: last.cellIndex,
          cellParaIndex: last.cellParaIndex,
          cellPath: path,
          isTextBox: this.position.isTextBox,
        };
      } else if (ref.cellIdx !== undefined && ref.outerTableControlIdx !== undefined) {
        this.position = {
          sectionIndex: ref.sec, paragraphIndex: ref.cellParaIdx ?? 0, charOffset: 0,
          parentParaIndex: ref.ppi, controlIndex: ref.outerTableControlIdx,
          cellIndex: ref.cellIdx, cellParaIndex: ref.cellParaIdx ?? 0,
        };
      } else if (!this.moveToObjectAnchor(ref, 'escape')) {
        // [hwpx-cowork] 2026-12-15 본문 개체 Esc = 그 개체 자리(moveToObjectAnchor — 한/글 실측). 못 찾으면 예전대로 문단 머리
        this.position = { sectionIndex: ref.sec, paragraphIndex: ref.ppi, charOffset: 0 };
      }
    }
    this.clearSelection();
    this.exitPictureObjectSelection();
    this.updateRect();
  }

  // ─── 머리말/꼬리말 편집 모드 API ────────────────────────────

  /** 머리말/꼬리말 편집 모드인지 반환 */
  get headerFooterMode(): 'none' | 'header' | 'footer' { return this._headerFooterMode; }
  /** 머리말/꼬리말 편집 중인 구역 인덱스 */
  get hfSectionIdx(): number { return this._hfSectionIdx; }
  /** 머리말/꼬리말 applyTo (0=Both, 1=Even, 2=Odd) */
  get hfApplyTo(): number { return this._hfApplyTo; }
  /** 머리말/꼬리말 내 문단 인덱스 */
  get hfParaIdx(): number { return this._hfParaIdx; }
  /** 머리말/꼬리말 내 문자 오프셋 */
  get hfCharOffset(): number { return this._hfCharOffset; }
  /** 머리말/꼬리말 정의를 투영해 편집하는 구역 첫 페이지 */
  get hfPreviewPage(): number { return this._hfPreviewPage; }

  /** 머리말/꼬리말 편집 모드인지 반환 */
  isInHeaderFooter(): boolean { return this._headerFooterMode !== 'none'; }

  /**
   * 머리말/꼬리말을 고칠 쪽. [hwpx-cowork] 2026-12-29 지금 쪽(sourcePage)에 그 정의가 보이면 그 쪽, 아니면 그 정의가 시작되는 쪽
   * (한/글 2022 실측) — 전에는 늘 구역 첫 쪽이라 뒤쪽 머리말을 두 번 누르면 1쪽으로 옮겨 갔다.
   */
  private resolveHeaderFooterPreviewPage(isHeader: boolean, sectionIdx: number, applyTo: number, sourcePage: number): number {
    const wasm = this.wasm as unknown as {
      getHeaderFooterEditPage?: (sectionIdx: number, isHeader: boolean, applyTo: number, sourcePage: number) => number;
      getHeaderFooterPreviewPage?: (sectionIdx: number) => number;
    };
    try {
      if (typeof wasm.getHeaderFooterEditPage === 'function') return wasm.getHeaderFooterEditPage(sectionIdx, isHeader, applyTo, sourcePage);
      if (typeof wasm.getHeaderFooterPreviewPage === 'function') return wasm.getHeaderFooterPreviewPage(sectionIdx);
    } catch { /* 구버전/부분 mock은 호출자가 준 페이지를 유지 */ }
    return sourcePage;
  }

  /** 머리말/꼬리말 편집 모드에 진입한다. */
  enterHeaderFooterMode(isHeader: boolean, sectionIdx: number, applyTo: number, sourcePage = -1): void {
    // 현재 본문 커서 위치 저장
    this._savedBodyPosition = { ...this.position };

    this._headerFooterMode = isHeader ? 'header' : 'footer';
    this._hfSectionIdx = sectionIdx;
    this._hfApplyTo = applyTo;
    this._hfParaIdx = 0;
    this._hfCharOffset = 0;
    this._hfPreviewPage = this.resolveHeaderFooterPreviewPage(
      isHeader,
      sectionIdx,
      applyTo,
      sourcePage >= 0 ? sourcePage : (this.rect?.pageIndex ?? 0),
    );

    // 선택 해제
    this.clearSelection();

    // 커서 좌표 갱신
    this.updateRect();
  }

  /** 머리말/꼬리말 편집 모드에서 탈출한다. */
  exitHeaderFooterMode(): void {
    if (this._headerFooterMode === 'none') return;

    this._headerFooterMode = 'none';

    // 본문 커서 위치 복원
    if (this._savedBodyPosition) {
      // 머리말/꼬리말 마커 para_index(usize::MAX 계열)가 저장된 경우 → 문서 시작으로 초기화
      if (this._savedBodyPosition.paragraphIndex >= 0xFFFFFF00) {
        this._savedBodyPosition.paragraphIndex = 0;
        this._savedBodyPosition.charOffset = 0;
      }
      this.position = { ...this._savedBodyPosition };
      this._savedBodyPosition = null;
    }

    this.clearSelection();
    this.updateRect();
  }

  /** 다른 머리말/꼬리말로 직접 전환한다 (exit→enter 사이의 updateRect 호출을 피함). */
  switchHeaderFooterTarget(isHeader: boolean, sectionIdx: number, applyTo: number, sourcePage = -1): void {
    if (this._headerFooterMode === 'none') return;
    this._headerFooterMode = isHeader ? 'header' : 'footer';
    this._hfSectionIdx = sectionIdx;
    this._hfApplyTo = applyTo;
    this._hfParaIdx = 0;
    this._hfCharOffset = 0;
    this._hfPreviewPage = this.resolveHeaderFooterPreviewPage(
      isHeader,
      sectionIdx,
      applyTo,
      sourcePage >= 0 ? sourcePage : (this.rect?.pageIndex ?? this._hfPreviewPage),
    );
    this.clearSelection();
    this.updateRect();
  }

  /** 머리말/꼬리말 내 커서 위치를 설정한다. */
  setHfCursorPosition(paraIdx: number, charOffset: number): void {
    this._hfParaIdx = paraIdx;
    this._hfCharOffset = charOffset;
    this.updateRect();
  }

  /** 현재 머리말/꼬리말 정의의 첫 위치부터 마지막 문단 끝까지 선택한다. */
  selectAllInHeaderFooter(): boolean {
    if (this._headerFooterMode === 'none') return false;
    const isHeader = this._headerFooterMode === 'header';

    try {
      const currentInfo = JSON.parse(this.wasm.getHeaderFooterParaInfo(
        this._hfSectionIdx, isHeader, this._hfApplyTo, this._hfParaIdx,
      ));
      const lastPara = Math.max(0, Number(currentInfo.paraCount) - 1);
      const lastInfo = lastPara === this._hfParaIdx
        ? currentInfo
        : JSON.parse(this.wasm.getHeaderFooterParaInfo(
          this._hfSectionIdx, isHeader, this._hfApplyTo, lastPara,
        ));
      const target = {
        sectionIdx: this._hfSectionIdx,
        isHeader,
        applyTo: this._hfApplyTo,
      };
      return this.selectHeaderFooterRange(
        { ...target, paraIdx: 0, charOffset: 0 },
        { ...target, paraIdx: lastPara, charOffset: Number(lastInfo.charCount) },
        this._hfPreviewPage,
      );
    } catch (e) {
      console.warn('[CursorState] selectAllInHeaderFooter 실패:', e);
      return false;
    }
  }

  private currentHeaderFooterTextPosition(): HeaderFooterTextPosition {
    return {
      sectionIdx: this._hfSectionIdx,
      isHeader: this._headerFooterMode === 'header',
      applyTo: this._hfApplyTo,
      paraIdx: this._hfParaIdx,
      charOffset: this._hfCharOffset,
    };
  }

  /**
   * 머리말/꼬리말 내 현재 문단의 처음(-1)/끝(1) 으로 — Home/End.
   *
   * 이 모드의 문단은 한 줄로 조판되므로 문단 경계가 곧 줄 경계다. 본문의
   * `moveToLineStart/End` 는 본문 좌표계를 쓰므로 여기에 쓸 수 없다.
   */
  moveToParagraphEdgeInHf(edge: -1 | 1): void {
    if (this._headerFooterMode === 'none') return;
    if (edge < 0) {
      this._hfCharOffset = 0;
    } else {
      const isHeader = this._headerFooterMode === 'header';
      try {
        const info = JSON.parse(this.wasm.getHeaderFooterParaInfo(
          this._hfSectionIdx, isHeader, this._hfApplyTo, this._hfParaIdx,
        ));
        this._hfCharOffset = info.charCount as number;
      } catch {
        return; // WASM 호출 실패 — 커서를 옮기지 않는다
      }
    }
    this.updateRect();
  }

  /** 머리말/꼬리말 내 단어 경계로 이동한다 (Option/Ctrl+←/→). */
  moveToWordBoundaryInHf(direction: -1 | 1): void {
    if (this._headerFooterMode === 'none') return;
    const isHeader = this._headerFooterMode === 'header';

    try {
      const info = JSON.parse(this.wasm.getHeaderFooterParaInfo(
        this._hfSectionIdx, isHeader, this._hfApplyTo, this._hfParaIdx,
      ));
      const charCount = Number(info.charCount);
      const text = typeof info.text === 'string' ? info.text : '';

      if (direction > 0) {
        if (this._hfCharOffset >= charCount) {
          this.moveHorizontalInHf(1);
          return;
        }
        const remaining = Array.from(text).slice(this._hfCharOffset, this._hfCharOffset + 50).join('');
        this._hfCharOffset = Math.min(
          charCount,
          this._hfCharOffset + findWordBoundaryForward(remaining),
        );
      } else {
        if (this._hfCharOffset <= 0) {
          this.moveHorizontalInHf(-1);
          return;
        }
        const start = Math.max(0, this._hfCharOffset - 50);
        const preceding = Array.from(text).slice(start, this._hfCharOffset).join('');
        this._hfCharOffset = start + findWordBoundaryBackward(preceding);
      }
      this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToWordBoundaryInHf 실패:', e);
    }
  }

  /** 머리말/꼬리말의 이전/다음 문단 경계로 이동한다 (Ctrl+↑/↓). */
  moveToParagraphBoundaryInHf(direction: -1 | 1): void {
    if (this._headerFooterMode === 'none') return;
    const isHeader = this._headerFooterMode === 'header';

    try {
      const info = JSON.parse(this.wasm.getHeaderFooterParaInfo(
        this._hfSectionIdx, isHeader, this._hfApplyTo, this._hfParaIdx,
      ));
      const paraCount = Number(info.paraCount);
      if (direction < 0) {
        if (this._hfCharOffset > 0) {
          this._hfCharOffset = 0;
        } else if (this._hfParaIdx > 0) {
          this._hfParaIdx--;
          this._hfCharOffset = 0;
        }
      } else if (this._hfParaIdx + 1 < paraCount) {
        this._hfParaIdx++;
        this._hfCharOffset = 0;
      } else {
        this._hfCharOffset = Number(info.charCount);
      }
      this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToParagraphBoundaryInHf 실패:', e);
    }
  }

  /** 머리말/꼬리말 편집 target 전체의 처음/끝으로 이동한다 (Cmd+↑/↓, Ctrl+Home/End). */
  moveToHeaderFooterBoundary(edge: -1 | 1): void {
    if (this._headerFooterMode === 'none') return;
    const isHeader = this._headerFooterMode === 'header';

    try {
      const currentInfo = JSON.parse(this.wasm.getHeaderFooterParaInfo(
        this._hfSectionIdx, isHeader, this._hfApplyTo, this._hfParaIdx,
      ));
      if (edge < 0) {
        this._hfParaIdx = 0;
        this._hfCharOffset = 0;
      } else {
        const lastPara = Math.max(0, Number(currentInfo.paraCount) - 1);
        const lastInfo = JSON.parse(this.wasm.getHeaderFooterParaInfo(
          this._hfSectionIdx, isHeader, this._hfApplyTo, lastPara,
        ));
        this._hfParaIdx = lastPara;
        this._hfCharOffset = Number(lastInfo.charCount);
      }
      this.updateRect();
    } catch (e) {
      console.warn('[CursorState] moveToHeaderFooterBoundary 실패:', e);
    }
  }

  /** 머리말/꼬리말 내 수평 이동 */
  moveHorizontalInHf(delta: number): void {
    if (this._headerFooterMode === 'none') return;
    const isHeader = this._headerFooterMode === 'header';

    try {
      const info = JSON.parse(this.wasm.getHeaderFooterParaInfo(
        this._hfSectionIdx, isHeader, this._hfApplyTo, this._hfParaIdx
      ));
      const paraCount = info.paraCount as number;
      const charCount = info.charCount as number;

      const newOffset = this._hfCharOffset + delta;

      if (newOffset >= 0 && newOffset <= charCount) {
        // 같은 문단 내 이동
        this._hfCharOffset = newOffset;
      } else if (delta > 0 && this._hfParaIdx + 1 < paraCount) {
        // 다음 문단 시작으로
        this._hfParaIdx++;
        this._hfCharOffset = 0;
      } else if (delta < 0 && this._hfParaIdx > 0) {
        // 이전 문단 끝으로
        this._hfParaIdx--;
        const prevInfo = JSON.parse(this.wasm.getHeaderFooterParaInfo(
          this._hfSectionIdx, isHeader, this._hfApplyTo, this._hfParaIdx
        ));
        this._hfCharOffset = prevInfo.charCount as number;
      }
      // else: 문서 경계 — 이동 불가
    } catch {
      // WASM 호출 실패 시 무시
    }

    this.updateRect();
  }

  /** 머리말/꼬리말에서 현재 X를 유지해 위·아래 시각 줄로 이동한다. */
  moveVerticalInHf(delta: -1 | 1): void {
    if (this._headerFooterMode === 'none' || !this.rect) return;
    const isHeader = this._headerFooterMode === 'header';
    const pageNum = this.rect.pageIndex;
    const startPara = this._hfParaIdx;
    const startOffset = this._hfCharOffset;
    const baseStep = Math.max(12, this.rect.height * 1.25);

    for (const multiplier of [1, 2, 4]) {
      try {
        const wasm = this.wasm as unknown as {
          hitTestInHeaderFooterTarget?: WasmBridge['hitTestInHeaderFooterTarget'];
          hitTestInHeaderFooter: WasmBridge['hitTestInHeaderFooter'];
        };
        const hit = typeof wasm.hitTestInHeaderFooterTarget === 'function'
          ? wasm.hitTestInHeaderFooterTarget(
              pageNum,
              this._hfSectionIdx,
              isHeader,
              this._hfApplyTo,
              this.rect.x,
              this.rect.y + delta * baseStep * multiplier,
            )
          : wasm.hitTestInHeaderFooter(
              pageNum,
              isHeader,
              this.rect.x,
              this.rect.y + delta * baseStep * multiplier,
            );
        if (
          hit.hit
          && hit.sectionIndex === this._hfSectionIdx
          && hit.applyTo === this._hfApplyTo
          && hit.paraIndex !== undefined
          && hit.charOffset !== undefined
          && (hit.paraIndex !== startPara || hit.charOffset !== startOffset)
        ) {
          this._hfParaIdx = hit.paraIndex;
          this._hfCharOffset = hit.charOffset;
          this.updateRect();
          return;
        }
      } catch {
        return;
      }
    }
  }

  // ─── 각주 편집 모드 ──────────────────────────────────────

  isInFootnote(): boolean { return this._footnoteMode; }

  get fnSectionIdx(): number { return this._fnSectionIdx; }
  get fnParaIdx(): number { return this._fnParaIdx; }
  get fnControlIdx(): number { return this._fnControlIdx; }
  get fnInnerParaIdx(): number { return this._fnInnerParaIdx; }
  get fnCharOffset(): number { return this._fnCharOffset; }
  get fnFootnoteIndex(): number { return this._fnFootnoteIndex; }
  get fnPageNum(): number { return this._fnPageNum; }

  /** 각주 편집 모드에 진입한다.
   *
   * [Task #1058 reopen Round 5] 신규/기존 각주 inner_para 의 한컴 contract 는
   * 두 placeholder space + AutoNumber 8 cu 차지 (text="  ", char_offsets=[0, 8]).
   * caret 초기 위치를 char_offset=2 로 설정하여 사용자 입력이 placeholder 뒤
   * (실제 본문 작성 영역) 부터 시작하도록 한다. char_offset=0/1 위치는 placeholder
   * 자리이므로 사용자 입력 시 AutoNumber jump 8 byte contract 깨짐 (한컴 거부).
   */
  enterFootnoteMode(
    sectionIdx: number, paraIdx: number, controlIdx: number,
    footnoteIndex: number, pageNum: number,
  ): void {
    this._savedBodyPosition = { ...this.position };
    this._footnoteMode = true;
    this._fnSectionIdx = sectionIdx;
    this._fnParaIdx = paraIdx;
    this._fnControlIdx = controlIdx;
    this._fnFootnoteIndex = footnoteIndex;
    this._fnInnerParaIdx = 0;
    this._fnCharOffset = 2;
    this._fnPageNum = pageNum;
    this.clearSelection();
    this.updateRect();
  }

  /** 각주 편집 모드에서 탈출한다. */
  exitFootnoteMode(): void {
    if (!this._footnoteMode) return;
    this._footnoteMode = false;
    if (this._savedBodyPosition) {
      if (this._savedBodyPosition.paragraphIndex >= 0xFFFFFF00) {
        this._savedBodyPosition.paragraphIndex = 0;
        this._savedBodyPosition.charOffset = 0;
      }
      this.position = { ...this._savedBodyPosition };
      this._savedBodyPosition = null;
    }
    this.clearSelection();
    this.updateRect();
  }

  /** 각주 내 커서 위치를 설정한다. */
  setFnCursorPosition(fnParaIdx: number, charOffset: number): void {
    this._fnInnerParaIdx = fnParaIdx;
    this._fnCharOffset = charOffset;
    this.updateRect();
  }

  /** 각주 내 현재 문단의 처음(-1)/끝(1) 으로 — Home/End. `moveToParagraphEdgeInHf` 참고. */
  moveToParagraphEdgeInFn(edge: -1 | 1): void {
    if (!this._footnoteMode) return;
    if (edge < 0) {
      this._fnCharOffset = 0;
    } else {
      try {
        const info = this.wasm.getFootnoteInfo(
          this._fnSectionIdx, this._fnParaIdx, this._fnControlIdx,
        );
        this._fnCharOffset = (info.texts[this._fnInnerParaIdx] ?? '').length;
      } catch {
        return; // WASM 호출 실패 — 커서를 옮기지 않는다
      }
    }
    this.updateRect();
  }

  /** 각주 내 수평 이동 */
  moveHorizontalInFn(delta: number): void {
    if (!this._footnoteMode) return;

    try {
      const info = this.wasm.getFootnoteInfo(this._fnSectionIdx, this._fnParaIdx, this._fnControlIdx);
      const paraCount = info.paraCount;
      // 현재 문단의 텍스트 길이
      const currentText = info.texts[this._fnInnerParaIdx] ?? '';
      const charCount = currentText.length;

      const newOffset = this._fnCharOffset + delta;

      if (newOffset >= 0 && newOffset <= charCount) {
        this._fnCharOffset = newOffset;
      } else if (delta > 0 && this._fnInnerParaIdx + 1 < paraCount) {
        this._fnInnerParaIdx++;
        this._fnCharOffset = 0;
      } else if (delta < 0 && this._fnInnerParaIdx > 0) {
        this._fnInnerParaIdx--;
        const prevText = info.texts[this._fnInnerParaIdx] ?? '';
        this._fnCharOffset = prevText.length;
      }
    } catch {
      // WASM 호출 실패 시 무시
    }

    this.updateRect();
  }
}

// ─── 단어 경계 탐색 유틸 (PR #794, Alt+Arrow 단어 이동) ──────────────────────────────────

const enum CharClass { Space, Hangul, Latin, Digit, Punct }

function classifyChar(ch: string): CharClass {
  const c = ch.charCodeAt(0);
  if (c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0D || c === 0xA0) return CharClass.Space;
  if (c >= 0xAC00 && c <= 0xD7AF) return CharClass.Hangul; // 완성형
  if (c >= 0x3131 && c <= 0x318E) return CharClass.Hangul; // 자모
  if (c >= 0x1100 && c <= 0x11FF) return CharClass.Hangul; // 첫가끝
  if ((c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A)) return CharClass.Latin;
  if (c >= 0x30 && c <= 0x39) return CharClass.Digit;
  return CharClass.Punct;
}

function findWordBoundaryForward(text: string): number {
  if (text.length === 0) return 0;
  const startClass = classifyChar(text[0]);
  let i = 0;
  // Skip current word (same class)
  if (startClass === CharClass.Space) {
    while (i < text.length && classifyChar(text[i]) === CharClass.Space) i++;
  } else {
    while (i < text.length && classifyChar(text[i]) === startClass) i++;
    // Also skip trailing spaces
    while (i < text.length && classifyChar(text[i]) === CharClass.Space) i++;
  }
  return i || 1;
}

function findWordBoundaryBackward(text: string): number {
  if (text.length === 0) return 0;
  let i = text.length;
  const endClass = classifyChar(text[i - 1]);
  // Skip trailing spaces
  if (endClass === CharClass.Space) {
    while (i > 0 && classifyChar(text[i - 1]) === CharClass.Space) i--;
  }
  if (i === 0) return 0;
  // Skip the word (same class)
  const wordClass = classifyChar(text[i - 1]);
  while (i > 0 && classifyChar(text[i - 1]) === wordClass) i--;
  return i;
}

// ─── 단어 범위 탐색 유틸 (PR #811, F3 단계 1 단어 선택) ──────────────────────────────────

function isWordChar(c: string): boolean {
  const code = c.charCodeAt(0);
  if (code >= 0x30 && code <= 0x39) return true; // digit
  if (code >= 0x41 && code <= 0x5A) return true; // A-Z
  if (code >= 0x61 && code <= 0x7A) return true; // a-z
  if (code >= 0xAC00 && code <= 0xD7AF) return true; // Hangul
  if (code >= 0x3131 && code <= 0x318E) return true; // Hangul Jamo
  return false;
}

/**
 * [hwpx-cowork] 2026-12-29 한/글 2022 의 두 번 누르기 낱말 — 빈칸·탭·줄 바꿈 사이의 글에 뒤따르는 빈칸을 더한 범위.
 * 낱말 바로 뒤 빈칸을 누르면 그 낱말, 잇단 빈칸의 둘째부터는 남은 빈칸만(실측 '라마바   사아자' 20~26 · 24~26). 자리는 글자(코드 포인트) 수다.
 */
export function findSpacedWordAt(text: string, offset: number): { start: number; end: number } {
  const chars = Array.from(text);
  const gap = (c: string | undefined) => c === undefined || /\s/.test(c);
  let start = Math.max(0, Math.min(offset, chars.length));
  let end = start;
  while (start > 0 && !gap(chars[start - 1])) start--;
  while (end < chars.length && !gap(chars[end])) end++;
  while (chars[end] === ' ') end++;
  return { start, end };
}

function findWordAt(text: string, offset: number): { start: number; end: number } {
  if (!text || offset >= text.length) return { start: offset, end: offset };
  const atWord = isWordChar(text[offset] ?? '');
  let start = offset;
  let end = offset;
  if (atWord) {
    while (start > 0 && isWordChar(text[start - 1])) start--;
    while (end < text.length && isWordChar(text[end])) end++;
  } else {
    while (start > 0 && !isWordChar(text[start - 1])) start--;
    while (end < text.length && !isWordChar(text[end])) end++;
  }
  return { start, end };
}

// ─── 문장 범위 탐색 유틸 (#839, F3 단계 2 문장 선택) ──────────────────────────────────

const SENTENCE_TERMINATORS = new Set(['.', '?', '!', '。', '？', '！']);

function findSentenceAt(text: string, offset: number): { start: number; end: number } {
  if (!text) return { start: offset, end: offset };
  const len = text.length;
  const clampedOffset = Math.min(offset, len);

  let start = clampedOffset;
  while (start > 0) {
    const prev = text[start - 1];
    if (SENTENCE_TERMINATORS.has(prev)) break;
    start--;
  }
  while (start < clampedOffset && (text[start] === ' ' || text[start] === '\t')) start++;

  let end = clampedOffset;
  while (end < len) {
    if (SENTENCE_TERMINATORS.has(text[end])) { end++; break; }
    end++;
  }

  return { start, end };
}
