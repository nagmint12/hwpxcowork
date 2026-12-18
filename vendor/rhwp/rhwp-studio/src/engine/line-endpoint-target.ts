/**
 * [hwpx-cowork] upstream v0.9.2 #9292: 직선 끝점 끌기의 대상·좌표 공간 — 순수 함수 모듈.
 *
 * 본문 직선은 `moveLineEndpoint(sec, ppi, ci, …)` 에 쪽 좌표(HWPUNIT)를 그대로 준다(기존 동작).
 * 표 칸 안 직선은 그 길로는 본문 문단의 엉뚱한 컨트롤을 가리켰다 — 엔진의 경로판
 * `moveLineEndpointByPath(sec, parentPara, cellPath, ci, …)` 로 보내고, 좌표는 그 직선의
 * 오프셋 공간(칸 안 기준점이 0)으로 옮겨 준다. 엔진은 받은 두 끝점의 작은 쪽을 새 오프셋으로
 * 저장하므로, 끌기 시작 때의 쪽 좌표와 저장 오프셋의 차이(= 기준점)를 빼면 된다.
 *
 * 머리말·꼬리말·각주 안 직선은 아직 편집기에서 끌지 않는다: 그 도형의 속성(오프셋·크기 보호)을
 * 읽는 길이 없어(`getObjectProperties` 가 본문 문단으로 떨어진다) 기준점을 정할 수 없다.
 * 엔진 API 는 머리말 경로도 받는다(`[{머리말 컨트롤, 0, 머리말 문단}]`).
 *
 * object-drag-record.ts 처럼 외부 import 없이 두어 node:test 단위 시험 대상으로 둔다.
 */

/** 직선 끝점 좌표(HWPUNIT). */
export interface LineEndpointCoords {
  sx: number;
  sy: number;
  ex: number;
  ey: number;
}

/** 엔진 경로 한 단계 — by-path API 의 긴 꼴. */
export interface LineEndpointPathEntry {
  controlIndex: number;
  cellIndex: number;
  cellParaIndex: number;
}

/** 경로판 대상: 바깥 본문 문단 + 칸 경로. */
export interface LineEndpointPathTarget {
  parentParaIdx: number;
  cellPath: LineEndpointPathEntry[];
}

export type LineEndpointTarget =
  | { kind: 'body' }
  | ({ kind: 'path' } & LineEndpointPathTarget)
  | { kind: 'unsupported'; reason: string };

/** 선택 ref 중 이 모듈이 읽는 필드. */
export interface LineEndpointRefLike {
  ppi: number;
  /** CellPathLike — 긴 꼴(controlIndex…)과 짧은 꼴(controlIdx…) 모두. */
  cellPath?: ReadonlyArray<object>;
  headerFooter?: unknown;
  noteRef?: unknown;
}

function pathIndex(entry: object, long: string, short: string): number | null {
  const fields = entry as Record<string, unknown>;
  const value = fields[long] ?? fields[short];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/** 선택 ref 가 가리키는 직선을 어느 엔진 API 로 옮길지 정한다. */
export function lineEndpointTarget(ref: LineEndpointRefLike): LineEndpointTarget {
  if (ref.headerFooter) {
    return { kind: 'unsupported', reason: '머리말·꼬리말 안 직선 — 도형 속성을 읽는 길이 없다' };
  }
  if (ref.noteRef) {
    return { kind: 'unsupported', reason: '각주·미주 안 직선 — 경로가 없다' };
  }
  if (!Array.isArray(ref.cellPath) || ref.cellPath.length === 0) return { kind: 'body' };
  const cellPath: LineEndpointPathEntry[] = [];
  for (const entry of ref.cellPath) {
    const controlIndex = pathIndex(entry, 'controlIndex', 'controlIdx');
    const cellIndex = pathIndex(entry, 'cellIndex', 'cellIdx');
    const cellParaIndex = pathIndex(entry, 'cellParaIndex', 'cellParaIdx');
    if (controlIndex === null || cellIndex === null || cellParaIndex === null) {
      return { kind: 'unsupported', reason: '칸 경로가 온전하지 않다' };
    }
    cellPath.push({ controlIndex, cellIndex, cellParaIndex });
  }
  return { kind: 'path', parentParaIdx: ref.ppi, cellPath };
}

/** 엔진이 u32 로 내보내는 오프셋을 HWPUNIT 부호 있는 값으로 읽는다(음수 오프셋은 2^32 근처). */
function signedHwpunit(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value | 0;
}

/**
 * 쪽 좌표의 끝점과 그 직선의 저장 오프셋(`horzOffset`·`vertOffset`)으로 오프셋 공간의 기준점
 * (오프셋 0 이 놓이는 쪽 좌표)을 구한다. 엔진이 두 끝점의 작은 쪽을 오프셋으로 저장한다는
 * 계약(set_line_endpoints)의 역이다. 속성이 없으면 null — 끌기를 시작하지 않는다.
 */
export function lineOffsetOrigin(
  page: LineEndpointCoords,
  props: { horzOffset?: unknown; vertOffset?: unknown } | null | undefined,
): { x: number; y: number } | null {
  const horz = signedHwpunit(props?.horzOffset);
  const vert = signedHwpunit(props?.vertOffset);
  if (horz === null || vert === null) return null;
  if (![page.sx, page.sy, page.ex, page.ey].every(Number.isFinite)) return null;
  return { x: Math.min(page.sx, page.ex) - horz, y: Math.min(page.sy, page.ey) - vert };
}

/** 쪽 좌표 끝점을 기준점만큼 옮긴다(본문 직선은 기준점 {0,0} 이라 그대로). */
export function toLineOffsetSpace(
  page: LineEndpointCoords,
  origin: { x: number; y: number },
): LineEndpointCoords {
  return {
    sx: page.sx - origin.x,
    sy: page.sy - origin.y,
    ex: page.ex - origin.x,
    ey: page.ey - origin.y,
  };
}

/** 끝점 이동 setter 를 가진 브리지(시험에서는 가짜). */
export interface LineEndpointMover {
  moveLineEndpoint(sec: number, para: number, ci: number, sx: number, sy: number, ex: number, ey: number): void;
  moveLineEndpointByPath(
    sec: number, parentPara: number, cellPath: LineEndpointPathEntry[], ci: number,
    sx: number, sy: number, ex: number, ey: number,
  ): void;
}

/**
 * 끝점을 옮긴다. `target` 이 있으면 경로판, 없으면 본문판. 좌표는 각 판의 공간
 * (본문 = 쪽 좌표, 경로판 = 오프셋 공간)이다. 끌기·되돌리기·다시 하기가 같은 함수를 쓴다.
 */
export function applyLineEndpoints(
  mover: LineEndpointMover,
  sec: number,
  ppi: number,
  ci: number,
  target: LineEndpointPathTarget | null | undefined,
  p: LineEndpointCoords,
): void {
  if (target) {
    mover.moveLineEndpointByPath(sec, target.parentParaIdx, target.cellPath, ci, p.sx, p.sy, p.ex, p.ey);
    return;
  }
  mover.moveLineEndpoint(sec, ppi, ci, p.sx, p.sy, p.ex, p.ey);
}
