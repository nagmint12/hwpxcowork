const LAYOUT_BOUNDARY_OPERATION_TYPES = new Set([
  'pageBreak',
  'columnBreak',
  'splitParagraph',
  // [hwpx-cowork] 용지를 포함한 조각은 새 구역을 만든다. 가상 쪽 위치가 갱신된
  // 뒤 붙인 끝의 캐럿과 화면을 다시 맞춘다. 실행 취소·다시 실행도 같은 경로다.
  'pasteDocumentFragment',
  'clearParagraphBreak', // [hwpx-cowork] 쪽·단 나누기 지우기 — 캐럿 문단이 앞 쪽으로 올라간다
]);

function baseOperationType(operationType: string): string {
  return operationType.startsWith('snapshot:')
    ? operationType.slice('snapshot:'.length)
    : operationType;
}

/**
 * 쪽/단 나누기와 본문 Enter는 mutation 직후의 WASM 좌표보다 가상 쪽 배치가 늦게 갱신된다.
 * 다음 mutation layout 완료 뒤 캐럿을 한 번 더 드러내도록 예약한다.
 */
export class CaretLayoutReveal {
  private pending = false;

  requestFor(operationType: string): void {
    if (LAYOUT_BOUNDARY_OPERATION_TYPES.has(baseOperationType(operationType))) {
      this.pending = true;
    }
  }

  clear(): void {
    this.pending = false;
  }

  consume(): boolean {
    const pending = this.pending;
    this.pending = false;
    return pending;
  }
}
