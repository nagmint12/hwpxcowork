// [hwpx-cowork] 2026-12-10 §5.6 안 2 — 개체만 든 문단(최종본 글 없음 + 표·그림·도형)에 다는 메모는 그 문단의 마지막 개체 뒤에 둔다.
// 칸·글상자 문단 주소 s0/pK/nM 의 M 은 그 본문 문단 아래 자식 문단을 XML 차례로 세고 메모 안 문단도 함께 센다(engine/section.js _run).
// 예전에는 빈 문단 길(emptyParagraphEdit — 마지막 run 의 빈 hp:t 자리)로 넣어, 표 둘을 품은 문단(표지·인준지·양식)에서는 메모가
// 두 표 사이에 생겨 둘째 표의 칸 번호가 메모 문단 수만큼 밀렸다. 마지막 개체 뒤에 두면 메모 문단은 칸 문단들 뒤에 세어져 칸 주소가 그대로다.
// 한/글이 열다가 멈추는 꼴(빈 hp:t 바로 뒤 글 없는 메모 — CLAUDE.md)을 만들지 않는다: 메모 앞은 개체의 닫는 태그이고,
// 개체 바로 뒤에 빈 hp:t 가 있으면 그 빈 hp:t 를 메모로 바꾼다(emptyParagraphEdit 의 memoFirst 길과 같은 꼴).
import { Section, isObjectAnchor } from './section.js';

const EMPTY_T = /^<hp:t(?:\s[^>]*)?(?:\/>|><\/hp:t>)/;
const EMPTY_T_END = /<hp:t(?:\s[^>]*)?(?:\/>|><\/hp:t>)$/;

// [hwpx-cowork] 2026-12-12 마지막 개체가 표면 메모를 그 표의 마지막 칸 마지막 문단 끝에 둔다(칸 번호는 그대로 — 메모 문단은 칸 문단들 뒤에 세어진다).
// 한/글 2022 실측(artifacts/golden-mss-20261212/exp, 30쪽 공고문): 표 뒤(같은 문단)에 둔 메모는 표가 줄을 꽉 채우면(글자처럼 취급, 표 폭 + 바깥 여백 ≥ 본문 폭)
// 그 뒤에 한 줄(23.4pt·24pt)을, 떠 있는 표(위아래 배치)면 19.5pt 를 더해 쪽이 늘었다 — 편집기 엔진은 메모를 조판에 넣지 않아 쪽 수가 갈렸다.
// 마지막 칸 끝에 두면 네 표(줄을 채운 표 둘·떠 있는 표·표 둘을 품은 문단) 모두 한/글 줄 자리가 그대로였다.
// 그 칸 문단도 글 없이 개체만 들었으면 같은 규칙을 한 겹 안으로(안쪽 표의 마지막 칸 — 4겹까지).
// 다룰 수 없으면 null(예전 길 — 표 뒤): 칸 문단을 찾지 못함, 나눔을 지워 이은 칸 문단.
function memoInLastCellEdit(sec, p, tbl, xml, depth) {
  const cell = (p.children || []).filter((c) => c.start > tbl.start && c.end <= tbl.end).at(-1);
  if (!cell || cell.members) return null;
  if (depth < 4 && !Section.visibleChars(cell, 'final').length) { const inner = memoAfterObjectsEdit(sec, cell, xml, depth + 1); if (inner) return inner; }
  const run = cell.runs.at(-1);
  if (!run) return null;
  if (run.selfclose) {
    const open = sec.xml.slice(run.start, run.end).replace(/\s*\/>$/, '>');
    return { start: run.start, end: run.end, insert: `${open}${xml}</hp:run>` };
  }
  const at = run.end - '</hp:run>'.length;
  if (sec.xml.slice(at, run.end) !== '</hp:run>') return null;
  // 빈 hp:t 바로 뒤에 글 없는 메모를 두지 않는다(한/글이 열다가 멈춘 꼴 — CLAUDE.md) — 그 빈 hp:t 를 메모로 바꾼다
  const empty = EMPTY_T_END.exec(sec.xml.slice(Math.max(run.start, at - 200), at));
  return empty ? { start: at - empty[0].length, end: at, insert: xml } : { pos: at, insert: xml };
}

/**
 * 문단 p(최종본 글 없음)의 마지막 개체 뒤에 xml(메모 시작·끝)을 넣는 편집 — 개체가 없거나 이 길로 다룰 수 없으면 null(예전 빈 문단 길).
 * 다룰 수 없는 것: 변경 추적으로 넣은 개체(거절하면 개체째 빠지는 범위 안에 메모가 들지 않게), 나눔을 지워 이은 기록의 앞 물리 문단에 있는 개체.
 */
export function memoAfterObjectsEdit(sec, p, xml, depth = 0) {
  const objs = p.anchors.filter((a) => isObjectAnchor(a) && a.closeTok != null && Section.visibleObject(a, 'final'));
  const a = objs.at(-1);
  if (!a || a.ins) return null;
  if (p.members && a.start < p.members[p.members.length - 1].start) return null;
  if (a.name === 'hp:tbl') { const inCell = memoInLastCellEdit(sec, p, a, xml, depth); if (inCell) return inCell; }
  // 개체 뒤에 이미 메모·필드 부호가 있으면 그 뒤에(먼저 단 메모가 앞 — 예전 길과 같은 차례, putMemo 의 '글 없는 문단' 길과도 같음)
  const at = Math.max(a.end, ...Section.fieldCtrls(p).filter((c) => c.start >= a.end).map((c) => c.end));
  const empty = EMPTY_T.exec(sec.xml.slice(at));
  return empty ? { start: at, end: at + empty[0].length, insert: xml } : { pos: at, insert: xml };
}
