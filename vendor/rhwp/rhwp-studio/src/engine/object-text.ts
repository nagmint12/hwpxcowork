// [hwpx-cowork] 2026-12-30 개체로 고른 것의 '안 글'과 '놓인 문단' — 서식을 거는 모든 길이 이 파일로 대상을 구한다.
//
// 한/글 2022 실측(숨은 한/글, 개체 하나·여럿): 개체를 고른 채
//  · 글자 서식·문단 서식·글자 스타일은 고른 개체 모두의 안 글(표의 칸·글상자·묶음 속 글상자)에 걸리고, 글이 없는 개체는 그대로다.
//  · 문단 스타일은 안 글에 걸리고, 글이 없으면서 글자처럼 놓인 개체는 놓인 문단에 걸린다. 둘 다 직접 서식을 걷는다(블록과 같다).
import type { CellPathEntry } from '@/core/types';
import type { WasmBridge } from '@/core/wasm-bridge';
import type { SelectedCellBlock } from './cell-block-format';
import type { ParaFormatTarget } from './command';
import { objectInfo } from './object-h2022.ts';

export type ObjectTextRef = {
  sec: number; ppi: number; ci: number; type: string;
  cellIdx?: number; cellParaIdx?: number; outerTableControlIdx?: number;
  cellPath?: Array<Partial<CellPathEntry> & { controlIdx?: number; cellIdx?: number; cellParaIdx?: number }>;
  headerFooter?: { outerParaIdx: number; outerControlIdx: number };
  noteRef?: unknown;
};

/** 개체가 놓인 문단까지의 길: 본문이면 빈 길, 칸·글상자·머리말이면 그 문단을 가리키는 경로. 각주 안 개체는 엔진 경로가 없어 null */
export function objectHost(ref: ObjectTextRef): { parentPara: number; path: CellPathEntry[] } | null {
  if (ref.noteRef) return null;
  const hf = ref.headerFooter;
  if (hf) return { parentPara: hf.outerParaIdx, path: [{ controlIndex: hf.outerControlIdx, cellIndex: 0, cellParaIndex: ref.ppi }] };
  if (ref.cellPath?.length) {
    return {
      parentPara: ref.ppi,
      path: ref.cellPath.map(entry => ({
        controlIndex: entry.controlIndex ?? entry.controlIdx ?? 0,
        cellIndex: entry.cellIndex ?? entry.cellIdx ?? 0,
        cellParaIndex: entry.cellParaIndex ?? entry.cellParaIdx ?? 0,
      })),
    };
  }
  if (ref.outerTableControlIdx !== undefined && ref.cellIdx !== undefined && ref.cellParaIdx !== undefined) {
    return { parentPara: ref.ppi, path: [{ controlIndex: ref.outerTableControlIdx, cellIndex: ref.cellIdx, cellParaIndex: ref.cellParaIdx }] };
  }
  return { parentPara: ref.ppi, path: [] };
}

/** 글상자(묶음이면 그 안 글상자 전부)의 글을 칸 묶음 꼴로. `cellIndices` 는 글상자 차례다. 안 글이 없으면 null */
export function objectTextBlock(wasm: WasmBridge, ref: ObjectTextRef): SelectedCellBlock | null {
  if (ref.type !== 'shape' && ref.type !== 'group') return null;
  const host = objectHost(ref);
  if (!host) return null;
  const at = (index: number) => [...host.path, { controlIndex: ref.ci, cellIndex: index, cellParaIndex: 0 }];
  const cellIndices: number[] = [];
  for (let index = 0; ; index++) {
    let count = 0;
    try { count = wasm.getCellParagraphCountByPath(ref.sec, host.parentPara, JSON.stringify(at(index))); } catch { break; }
    if (count <= 0) break;
    cellIndices.push(index);
  }
  if (cellIndices.length === 0) return null;
  return { sec: ref.sec, ppi: host.parentPara, ci: ref.ci, cellIndices, textBox: true, ...(host.path.length ? { cellPath: at(0) } : {}) };
}

/** 글자처럼 놓인 개체가 든 문단. 떠 있는 개체는 null(한/글은 떠 있는 개체를 고르고 스타일을 걸면 아무것도 바꾸지 않는다) */
export function objectHostParagraph(wasm: WasmBridge, ref: ObjectTextRef): ParaFormatTarget | null {
  const host = objectHost(ref);
  if (!host || !objectInfo(wasm, ref)?.treatAsChar) return null;
  return host.path.length
    ? { kind: 'cellPath', sec: ref.sec, parentPara: host.parentPara, path: host.path }
    : { kind: 'body', sec: ref.sec, para: host.parentPara };
}

/** 문서 뒤쪽 개체부터(구역 → 문단 → 칸 경로 → 개체 번호의 거꾸로) — 하나씩 지워도 남은 것의 번호가 밀리지 않는다 */
export function refsFromLast<T extends ObjectTextRef>(refs: readonly T[]): T[] {
  const key = (ref: ObjectTextRef) => {
    const host = objectHost(ref);
    return [ref.sec, host?.parentPara ?? ref.ppi, ...(host?.path ?? []).flatMap(entry => [entry.controlIndex, entry.cellIndex, entry.cellParaIndex]), ref.ci];
  };
  return [...refs].sort((a, b) => {
    const x = key(a), y = key(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (y[i] ?? -1) - (x[i] ?? -1);
    return 0;
  });
}
