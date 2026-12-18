/**
 * [hwpx-cowork] 2026-12-03 조판 부호 지우기의 종류 묶기 규칙(DOM 없음 — 시험이 부른다). 창은 `delete-codes-dialog.ts`.
 *
 * [hwpx-cowork] 2026-12-03 후속(artifacts/followup-20261203/menus/REPORT.md): 표 칸·표 캡션·글상자·그림 캡션 문단(본문 문단에 든 한 겹)의
 * 부호도 훑는다. 엔진 조판 부호 API(`getCodeControls`·`deleteCodeControl`)는 처음부터 cellPath 를 받았다 — 편집기가 본문만 훑었을 뿐.
 * 칸 안 표(두 겹 이상)·머리말·꼬리말·각주는 아직 훑지 않는다(문단의 컨트롤 수를 칸 안에서 읽을 엔진 API 가 없다 — 보고서 계획).
 */
import type { CellPathEntry, CodeControlInfo, CodeControlTarget } from '@/core/types';

export interface Spot { sec: number; para: number; cellPath?: CellPathEntry[]; code: CodeControlInfo }

/** 종류 이름 */
export function codeGroupName(c: Pick<CodeControlInfo, 'label' | 'kind'>): string {
  return c.label || ({
    autoNum: '번호 넣기', newNum: '새 번호', pageNum: '쪽 번호 위치', pageHiding: '감추기', bookmark: '책갈피',
    indexMark: '찾아보기 표시', pageNumCtrl: '쪽 번호 제어', object: '개체', memo: '메모', other: '기타',
  } as Record<string, string>)[c.kind] || c.kind;
}

/** 범위 안 부호들을 종류 이름으로 묶는다(DOM 없음 — 시험이 부른다) */
export function groupCodes(spots: Spot[]): Map<string, Spot[]> {
  const out = new Map<string, Spot[]>();
  for (const s of spots) {
    const k = codeGroupName(s.code);
    const list = out.get(k) ?? [];
    list.push(s);
    out.set(k, list);
  }
  return out;
}

/** 조판 부호 지우기가 훑는 엔진 함수(WasmBridge 의 일부 — 시험은 가짜를 준다) */
export interface CodeScanEngine {
  getCodeControls(target: CodeControlTarget): CodeControlInfo[];
  getControlTextPositions(sec: number, para: number): number[];
  getTableDimensions(sec: number, para: number, controlIdx: number): { cellCount: number };
  getCellParagraphCount(sec: number, para: number, controlIdx: number, cellIdx: number): number;
}

/** 표 캡션 칸 번호(엔진 TABLE_CAPTION_CELL_SENTINEL) */
const TABLE_CAPTION_CELL = 65534;
/** 글상자·캡션 문단을 끝없이 훑지 않게 */
const MAX_LIST_PARAS = 4096;

/**
 * 본문 문단 `para` 의 컨트롤(차례 = getControlTextPositions)마다 그 안 문단 한 겹의 부호.
 * 표 = 칸마다 문단 수(getCellParagraphCount) + 캡션(칸 65534), 그 밖(글상자·그림 캡션) = 칸 0 의 문단을 엔진이 거절할 때까지.
 * `keep(ci, textPos)` 가 false 인 컨트롤은 건너뛴다(블록 가장자리 문단에서 블록 밖 개체).
 */
export function nestedSpots(
  eng: CodeScanEngine,
  sec: number,
  para: number,
  keep: (controlIndex: number, textPos: number) => boolean = () => true,
): Spot[] {
  let positions: number[] = [];
  try { positions = eng.getControlTextPositions(sec, para) ?? []; } catch { return []; }
  const out: Spot[] = [];
  const take = (cellPath: CellPathEntry[]): boolean => {
    let codes: CodeControlInfo[];
    try { codes = eng.getCodeControls({ sec, para, cellPath }); } catch { return false; }
    for (const code of codes) out.push({ sec, para, cellPath, code });
    return true;
  };
  for (let ci = 0; ci < positions.length; ci++) {
    if (!keep(ci, positions[ci])) continue;
    let cells = -1;
    try {
      const d = eng.getTableDimensions(sec, para, ci);
      if (typeof d?.cellCount === 'number' && d.cellCount > 0) cells = d.cellCount;
    } catch { cells = -1; }
    if (cells > 0) {
      for (let c = 0; c < cells; c++) {
        let n = 0;
        try { n = eng.getCellParagraphCount(sec, para, ci, c); } catch { n = 0; }
        for (let i = 0; i < n; i++) take([{ controlIndex: ci, cellIndex: c, cellParaIndex: i }]);
      }
      for (let i = 0; i < MAX_LIST_PARAS && take([{ controlIndex: ci, cellIndex: TABLE_CAPTION_CELL, cellParaIndex: i }]); i++);
      continue;
    }
    for (let i = 0; i < MAX_LIST_PARAS && take([{ controlIndex: ci, cellIndex: 0, cellParaIndex: i }]); i++);
  }
  return out;
}

/** 같은 목록(칸·글상자) 안 문단 i 의 경로 — 마지막 칸의 문단 번호만 바꾼다 */
export function pathWithParagraph(path: CellPathEntry[], cellParaIndex: number): CellPathEntry[] {
  return path.map((e, i) => (i === path.length - 1 ? { ...e, cellParaIndex } : { ...e }));
}

const pathKey = (s: Spot): string => (s.cellPath ?? []).map((e) => `${e.controlIndex}.${e.cellIndex}.${e.cellParaIndex}`).join('/');

/**
 * 지우는 차례: 뒤 구역·뒤 문단부터, 한 본문 문단 안에서는 칸·글상자 안 부호(깊은 것)를 먼저 지운 뒤 본문 부호를 지운다 —
 * 본문 부호를 먼저 빼면 같은 문단의 표·글상자 컨트롤 번호가 당겨져 칸 경로(controlIndex)가 어긋난다.
 * 같은 문단(같은 경로) 안에서는 뒤 부호부터(앞 부호 번호가 밀리지 않게).
 */
export function deletionOrder(spots: Spot[]): Spot[] {
  return [...spots].sort((a, b) => b.sec - a.sec || b.para - a.para
    || (b.cellPath?.length ?? 0) - (a.cellPath?.length ?? 0)
    || (pathKey(a) < pathKey(b) ? -1 : pathKey(a) > pathKey(b) ? 1 : 0)
    || b.code.codeIndex - a.code.codeIndex);
}
