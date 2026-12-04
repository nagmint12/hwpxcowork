// [hwpx-cowork] 2026-12-03 캡션 번호 넣기 대상(메뉴 대조 감사 picture.md '없음') — 명령(command/commands/picture-menu.ts)과
// 글자 빠른 메뉴(input-handler)가 같이 쓴다. 무거운 모듈을 끌어오지 않게 따로 둔다.
import type { CellPathEntry, DocumentPosition } from '@/core/types';
import type { WasmBridge } from '@/core/wasm-bridge';

/**
 * 캐럿이 캡션 안이면 엔진 캡션 번호 넣기 대상(`{sec, para, cellPath}`), 아니면 null.
 * 표 캡션 = cellIndex 65534. 그림 캡션은 바깥 경로와 마지막 그림 컨트롤을 함께 확인한다.
 */
export function captionNumberTarget(
  wasm: WasmBridge,
  pos: DocumentPosition,
): { sec: number; para: number; cellPath: CellPathEntry[] } | null {
  if (pos.parentParaIndex === undefined || pos.controlIndex === undefined) return null;
  const sec = pos.sectionIndex;
  const para = pos.parentParaIndex;
  const path = pos.cellPath?.length ? pos.cellPath : [{
    controlIndex: pos.controlIndex, cellIndex: pos.cellIndex ?? 0, cellParaIndex: pos.cellParaIndex ?? 0,
  }];
  const owner = path[path.length - 1];
  if (owner.cellIndex !== 65534) {
    if (owner.cellIndex !== 0 || (path.length === 1 && !pos.isTextBox)) return null;
    try {
      const props = path.length === 1
        ? wasm.getPictureProperties(sec, para, owner.controlIndex)
        : wasm.getCellPicturePropertiesByPath(sec, para, path.slice(0, -1), owner.controlIndex);
      if (!props?.hasCaption) return null;
    } catch { return null; }
  }
  return { sec, para, cellPath: path.map(step => ({ ...step })) };
}
