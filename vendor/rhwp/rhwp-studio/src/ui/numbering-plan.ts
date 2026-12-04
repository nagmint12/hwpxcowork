/**
 * [hwpx-cowork] 2026-12-03 문단 번호 모양 창의 '시작 번호 방식' → 어떤 번호 정의(numberingId)를 쓸지 정하는 순수 모듈
 * (감사 format-page-review.md D2). DOM·엔진이 없어 Node 단위 시험이 그대로 부른다.
 *
 * 근거: 한/글 HWP/HWPX 에는 문단마다 '다시 시작' 표지가 없다(HWPX hh:heading 은 type·idRef·level 뿐, HWP5 ParaShape 도 같음).
 * 번호의 이어짐은 번호 정의 id 로만 갈린다 — 엔진 계수기(renderer/layout.rs NumberingState::advance)도 같은 규칙:
 *   같은 id 가 이어지면 '앞 번호 이어', 앞서 쓴 다른 id 로 돌아오면 그 id 의 지난 번호에서 '이전 번호 이어',
 *   처음 나온 id 면 그 정의의 시작 번호부터 '새 번호 시작'.
 * 그래서 창의 세 갈래를 '어느 id 를 쓰나'로 옮긴다(한/글 창이 기존 정의를 고치는지 새로 만드는지는 미실측 —
 * 다른 문단이 쓰는 정의는 건드리지 않는다).
 *   - 앞 번호 목록에 이어: 바로 앞 번호 목록(캐럿 앞 가장 가까운 번호 문단들)의 모양이 고른 모양과 같으면 그 id.
 *     아니면(모양을 바꿈) 지금 문단의 정의가 그 모양이면 그대로, 아니면 같은 모양·시작 번호의 정의를 찾아 쓰고 없으면 만든다.
 *   - 이전 번호 목록에 이어: 바로 앞 목록 앞의 목록들 가운데 고른 모양과 같은 가장 가까운 것, 없으면 바로 그 앞 목록.
 *     그런 목록이 없으면 '앞 번호 이어'와 같다.
 *   - 새 번호 목록 시작: 지금 문단이 이미 그 모양·시작 번호의 '처음 나온' 정의면 그대로, 아니면 늘 새 정의(시작 번호 = 칸 값).
 *     기존 정의를 다시 쓰면 그 정의를 쓰는 다른 목록과 번호가 섞이므로 찾지 않는다.
 */

/** 비교에 쓰는 수준 수(창의 프리셋은 7수준) */
export const NUMBERING_COMPARE_LEVELS = 7;

/** 번호 모양: 수준별 번호 서식 글(^1. 등)과 번호 모양 코드(표 43) */
export interface NumberingShape {
  levelFormats: string[];
  numberFormats: number[];
}

/** 엔진 getNumberingDetail 의 필요한 칸만 */
export interface NumberingDef extends NumberingShape {
  id: number;
  /** 1수준 시작 번호(엔진 levels[0].start) */
  start: number;
}

/** getNumberingDetail 결과 → NumberingDef */
export function numberingDefFromDetail(detail: { id: number; startNumber?: number; levels?: Array<Record<string, unknown>> }): NumberingDef {
  const levels = Array.isArray(detail.levels) ? detail.levels : [];
  const levelFormats: string[] = [];
  const numberFormats: number[] = [];
  for (let i = 0; i < NUMBERING_COMPARE_LEVELS; i++) {
    const lv = levels[i] ?? {};
    levelFormats.push(typeof lv.format === 'string' ? lv.format : '');
    numberFormats.push(Number(lv.numFormat) || 0);
  }
  const start = Number((levels[0] ?? {}).start);
  return { id: detail.id, levelFormats, numberFormats, start: Number.isFinite(start) && start > 0 ? start : 1 };
}

/** 두 번호 모양이 앞 7수준에서 같은가(빈 서식 수준은 번호 모양 코드를 보지 않는다) */
export function sameNumberingShape(a: NumberingShape, b: NumberingShape): boolean {
  for (let i = 0; i < NUMBERING_COMPARE_LEVELS; i++) {
    const fa = a.levelFormats[i] ?? '';
    const fb = b.levelFormats[i] ?? '';
    if (fa !== fb) return false;
    if (fa === '') continue;
    if ((a.numberFormats[i] ?? 0) !== (b.numberFormats[i] ?? 0)) return false;
  }
  return true;
}

/** 캐럿 앞 번호 문단들의 id(가까운 것부터) → 목록(같은 id 가 이어진 묶음) id 차례. 0(번호 아님)은 건너뛴다. */
export function numberingRuns(prevIdsNearestFirst: number[]): number[] {
  const runs: number[] = [];
  for (const id of prevIdsNearestFirst) {
    if (!(id > 0)) continue;
    if (runs[runs.length - 1] !== id) runs.push(id);
  }
  return runs;
}

export type NumberingPlan =
  | { kind: 'use'; id: number }
  | { kind: 'create'; shape: NumberingShape; start: number };

export interface NumberingPlanInput {
  /** 0 = 앞 번호 목록에 이어, 1 = 이전 번호 목록에 이어, 2 = 새 번호 목록 시작 */
  mode: number;
  shape: NumberingShape;
  /** 새 번호 시작의 시작 번호(그 밖에는 정의를 새로 만들 때만 씀) */
  startNumber: number;
  /** 지금 문단: 번호 문단이면 그 정의 id, 아니면 0 */
  currentId: number;
  /** 캐럿 앞 번호 문단 id(가까운 것부터) */
  prevIds: number[];
  /** 문서의 번호 정의들 */
  defs: NumberingDef[];
}

export function planNumbering(input: NumberingPlanInput): NumberingPlan {
  const { shape, currentId, defs } = input;
  const start = Math.min(999, Math.max(1, Math.round(input.startNumber) || 1));
  const defOf = (id: number) => defs.find((d) => d.id === id);
  const shapeIs = (id: number) => { const d = defOf(id); return !!d && sameNumberingShape(d, shape); };
  const runs = numberingRuns(input.prevIds);

  if (input.mode === 2) {
    const cur = defOf(currentId);
    if (cur && sameNumberingShape(cur, shape) && cur.start === start && !input.prevIds.includes(currentId)) {
      return { kind: 'use', id: currentId };
    }
    return { kind: 'create', shape, start };
  }

  if (input.mode === 1 && runs.length > 1) {
    const earlier = runs.slice(1);
    const same = earlier.find((id) => shapeIs(id));
    return { kind: 'use', id: same ?? earlier[0] };
  }

  // 앞 번호 목록에 이어(그리고 앞앞 목록이 없는 '이전 번호 이어')
  if (runs.length > 0 && shapeIs(runs[0])) return { kind: 'use', id: runs[0] };
  if (currentId > 0 && shapeIs(currentId)) return { kind: 'use', id: currentId };
  const found = defs.find((d) => sameNumberingShape(d, shape) && d.start === 1);
  if (found) return { kind: 'use', id: found.id };
  return { kind: 'create', shape, start: 1 };
}

/** 지금 문단의 시작 번호 방식(창 초기값) — planNumbering 의 거꿀셈 */
export function inferRestartMode(currentId: number, prevIds: number[]): number {
  if (!(currentId > 0)) return 0;
  const runs = numberingRuns(prevIds);
  if (runs.length === 0 || runs[0] === currentId) return 0;
  if (runs.slice(1).includes(currentId)) return 1;
  return 2;
}

/** 프리셋 목록에서 지금 정의와 같은 모양의 차례(없으면 -1) */
export function matchPresetIndex(presets: NumberingShape[], def: NumberingShape | null | undefined): number {
  if (!def) return -1;
  return presets.findIndex((p) => p.levelFormats.some((f) => f !== '') && sameNumberingShape(p, def));
}
