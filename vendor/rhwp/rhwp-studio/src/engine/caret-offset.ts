// [hwpx-cowork] 2026-12-30 캐럿 자리와 글자 번호 — 두 셈을 바꾸는 곳은 이 파일 하나다.
//
// 캐럿·누른 자리·선택의 `charOffset` 은 **논리 자리**다: 글자처럼 취급한 그림·표·도형·수식과 각주·미주가 한 칸씩 차지한다.
// 글을 읽고 넣고 지우고 글자 서식을 거는 엔진 함수(`getTextInCell…`·`deleteText…`·`applyCharFormat…`·`get/setCharShapeRuns…`·
// `getCharPropertiesAt…`)는 개체를 세지 않는 **글자 번호**를 받는다 — 플러그인의 실시간 맞추기·찾기·하이퍼링크도 글자 번호로 부르므로
// 함수의 뜻은 바꾸지 않고, 캐럿 자리를 넘기는 편집기 쪽에서 바꾼다. 그대로 넘기면 아이콘이 든 칸에서 한 글자 뒤가 고쳐지고,
// 문단 끝까지 고르면 '글자 모양 구간: 범위 0..97, 문단 길이 96' 으로 서식 전체가 취소됐다.
// 본문의 글 넣기·지우기는 2026-12-15 에 먼저 고쳤다 — 한/글 2022 대조: '가나[그림]다라' 의 [그림] 뒤에서 Z 를 치면 한/글 '가나[그림]Z다라',
// 편집기 '가나[그림]다Z라' 였고, 그 뒤 Backspace 는 '다' 대신 '라' 를 지웠다. 지금은 본문·칸·글상자가 모두 이 파일을 쓴다.
//
// 문단 나누기·합치기(`splitParagraph…`)와 이름에 Logical·CodeGap 이 든 함수, h2022 서식 함수는 논리 자리를 그대로 받는다.
// 머리말·꼬리말·각주 안 캐럿은 처음부터 글자 번호다(엔진의 누른 자리·캐럿 함수가 바꿔 준다).
import type { DocumentPosition } from '@/core/types';
import type { WasmBridge } from '@/core/wasm-bridge';

type OffsetApi = Partial<Pick<WasmBridge,
  'getLogicalLength' | 'getParagraphLength' | 'logicalToTextOffset' | 'textToLogicalOffset'
  | 'getLogicalLengthInCellByPath' | 'getCellParagraphLengthByPath' | 'logicalToTextOffsetInCellByPath' | 'textToLogicalOffsetInCellByPath'>>;

/** 칸·글상자·캡션 자리의 경로. 본문이면 null */
function pathOf(pos: DocumentPosition): string | null {
  if (pos.parentParaIndex === undefined) return null;
  return JSON.stringify(pos.cellPath?.length ? pos.cellPath
    : [{ controlIndex: pos.controlIndex, cellIndex: pos.cellIndex, cellParaIndex: pos.cellParaIndex ?? 0 }]);
}

function lengths(wasm: OffsetApi, pos: DocumentPosition): { text: number; caret: number } | null {
  const path = pathOf(pos);
  try {
    if (path === null) {
      if (!wasm.getLogicalLength || !wasm.getParagraphLength) return null;
      return { text: wasm.getParagraphLength(pos.sectionIndex, pos.paragraphIndex), caret: wasm.getLogicalLength(pos.sectionIndex, pos.paragraphIndex) };
    }
    if (!wasm.getLogicalLengthInCellByPath || !wasm.getCellParagraphLengthByPath) return null;
    return {
      text: wasm.getCellParagraphLengthByPath(pos.sectionIndex, pos.parentParaIndex!, path),
      caret: wasm.getLogicalLengthInCellByPath(pos.sectionIndex, pos.parentParaIndex!, path),
    };
  } catch {
    return null;
  }
}

/** 이 문단에 캐럿이 한 칸으로 세는 개체가 있는가(없으면 두 셈이 같다) */
export function hasInlineSlots(wasm: OffsetApi, pos: DocumentPosition): boolean {
  const length = lengths(wasm, pos);
  return length !== null && length.text !== length.caret;
}

/** 캐럿이 설 수 있는 마지막 자리(논리 길이). 엔진이 답하지 못하면 `fallback` */
export function caretLength(wasm: OffsetApi, pos: DocumentPosition, fallback: () => number): number {
  return lengths(wasm, pos)?.caret ?? fallback();
}

/** 캐럿 자리 → 글자 번호 */
export function toTextOffset(wasm: OffsetApi, pos: DocumentPosition, offset = pos.charOffset): number {
  if (!hasInlineSlots(wasm, pos)) return offset;
  const path = pathOf(pos);
  return path === null
    ? wasm.logicalToTextOffset!(pos.sectionIndex, pos.paragraphIndex, offset)
    : wasm.logicalToTextOffsetInCellByPath!(pos.sectionIndex, pos.parentParaIndex!, path, offset);
}

/** 글자 번호 → 캐럿 자리. 글의 끝이면 끝에 붙은 개체 뒤 */
export function toCaretOffset(wasm: OffsetApi, pos: DocumentPosition, textOffset: number): number {
  const length = lengths(wasm, pos);
  if (!length || length.text === length.caret) return textOffset;
  return textOffset >= length.text ? length.caret : toCaretOffsetBeforeObjects(wasm, pos, textOffset);
}

/** 글자 번호 → 그 자리에 붙은 개체들의 앞 캐럿 자리 */
export function toCaretOffsetBeforeObjects(wasm: OffsetApi, pos: DocumentPosition, textOffset: number): number {
  if (!hasInlineSlots(wasm, pos)) return textOffset;
  const path = pathOf(pos);
  return path === null
    ? wasm.textToLogicalOffset!(pos.sectionIndex, pos.paragraphIndex, textOffset)
    : wasm.textToLogicalOffsetInCellByPath!(pos.sectionIndex, pos.parentParaIndex!, path, textOffset);
}

/** 글자 번호 → 그 자리에 붙은 개체들의 뒤 캐럿 자리(그 글자 바로 앞) */
export function toCaretOffsetAfterObjects(wasm: OffsetApi, pos: DocumentPosition, textOffset: number): number {
  const length = lengths(wasm, pos);
  if (!length || length.text === length.caret) return textOffset;
  return textOffset >= length.text ? length.caret : toCaretOffsetBeforeObjects(wasm, pos, textOffset + 1) - 1;
}

/** 글자 범위(찾은 글·누름틀·링크) → 그 글자들만 덮는 캐럿 범위. 양 끝에 붙은 개체는 넣지 않는다 */
export function toCaretRange(wasm: OffsetApi, pos: DocumentPosition, start: number, end: number): { start: number; end: number } {
  if (!hasInlineSlots(wasm, pos)) return { start, end };
  const from = toCaretOffsetAfterObjects(wasm, pos, start);
  return { start: from, end: end > start ? toCaretOffsetBeforeObjects(wasm, pos, end) : from };
}

/** 글자 번호로 바꾼 자리. 두 셈이 같은 문단이면 받은 것 그대로 */
export function toTextPosition(wasm: OffsetApi, pos: DocumentPosition): DocumentPosition {
  const charOffset = toTextOffset(wasm, pos);
  return charOffset === pos.charOffset ? pos : { ...pos, charOffset };
}
