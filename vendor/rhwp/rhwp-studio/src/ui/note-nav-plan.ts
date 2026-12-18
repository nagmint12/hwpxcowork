/**
 * [hwpx-cowork] 2026-12-03 주석 이전/다음 이동(한/글 NoteToPrev·NoteToNext — 도구 상자 > 주석, 감사 format-page-review '없음')의
 * 순수 고르기. DOM·엔진 없이 Node 단위 시험이 부른다.
 * 주석 자리는 엔진 getControls(ctrlId 'fn'·'en', 본문 list 0 의 para = 구역을 넘어 센 본문 문단 차례, controlIndex)와 그 문단의 getControlTextPositions(캐럿과 같은
 * 논리 오프셋 — getControls 의 pos 는 원문 UTF-16 자리라 캐럿과 견줄 수 없다) — 본문 문단의 주석만 센다.
 * 한/글이 끝에서 처음으로 돌아가는지는 미실측 — 돌아가지 않고 없으면 null(부르는 쪽이 알림).
 */
export interface NoteSpot {
  sec: number;
  para: number;
  pos: number;
  controlIndex: number;
  kind: 'footnote' | 'endnote';
}

/** 엔진 getControls 결과 → 본문 주석 자리(문서 차례) */
export function noteSpotsFromControls(
  controls: Array<{ ctrlId: string; list: number; para: number; controlIndex: number }>,
  sectionParaCounts: number[],
  textPos: (sec: number, para: number, controlIndex: number) => number,
): NoteSpot[] {
  const local = (global: number): { sec: number; para: number } | null => {
    let rest = global;
    for (let sec = 0; sec < sectionParaCounts.length; sec++) {
      if (rest < sectionParaCounts[sec]) return { sec, para: rest };
      rest -= sectionParaCounts[sec];
    }
    return null;
  };
  const out: NoteSpot[] = [];
  for (const c of controls) {
    const id = c.ctrlId.trim();
    if (c.list !== 0 || (id !== 'fn' && id !== 'en')) continue; // 본문(list 0)만 — 칸·글상자 안 주석은 세지 않는다
    const at = local(c.para);
    if (!at) continue;
    out.push({ ...at, pos: textPos(at.sec, at.para, c.controlIndex), controlIndex: c.controlIndex, kind: id === 'fn' ? 'footnote' : 'endnote' });
  }
  return out.sort((a, b) => a.sec - b.sec || a.para - b.para || a.pos - b.pos);
}

const cmp = (a: { sec: number; para: number; pos: number }, b: { sec: number; para: number; pos: number }) =>
  a.sec - b.sec || a.para - b.para || a.pos - b.pos;

/** 기준 자리(본문 캐럿 또는 편집 중인 주석의 자리)에서 dir 쪽 가장 가까운 주석. 기준 자리의 주석 자신은 건너뛴다. */
export function pickAdjacentNote(spots: NoteSpot[], at: { sec: number; para: number; pos: number }, dir: 1 | -1): NoteSpot | null {
  if (dir > 0) return spots.find((s) => cmp(s, at) > 0) ?? null;
  for (let i = spots.length - 1; i >= 0; i--) if (cmp(spots[i], at) < 0) return spots[i];
  return null;
}
