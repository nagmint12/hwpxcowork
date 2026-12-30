// [hwpx-cowork] 2026-12-30 예시 표의 머리행 수 — 학습 초안(draft.js)과 표 꼴(table-look.js)이 같은 셈을 쓴다.
// 예전에는 머리 칸 표시(hp:tc header="1")가 이어진 줄만 세어, 표 첫 줄이 '(단위: 명, %)' 인 표는 그 줄만 머리행이고 진짜 머리글 줄이 본문 꼴로 배워졌다
// (클라우드 실험 — 단위 줄이 든 표 넷 모두, 머리글이 두 줄인 표도 한 줄로).
import { readBorderFill } from '../table-edit.js';

const HEAD_MAX = 4;
const FIGURE = /^[-+△▲▼▽(]*\d[\d,.\s]*[)%]*$/u;
const UNIT = /^[\s(（[［〈<]*단\s*위\s*[:：]/u;

/** 칸 테두리/배경 번호 → 배경색 글(없으면 null) */
export function fillText(header, id) {
  if (id == null) return null;
  try { const v = readBorderFill(header, String(id)).fill; return !v ? null : typeof v === 'string' ? v : JSON.stringify(v); } catch { return null; }
}

/**
 * cells = [{ row, col, rowSpan, colSpan, header, text, fill? }](합친 칸은 한 번), fill = 칸 배경색(없으면 null)
 * → { rows: 머리행 수(0 = 머리 표시도 짜임도 없음), unit: 첫 줄이 단위 줄인가 }
 *  ① 위에서부터 줄의 칸이 모두 머리 칸인 줄 수(모든 줄이 머리 칸이면 믿지 않고 0)
 *  ② 첫 줄이 단위 줄뿐이면 그다음 줄까지는 머리행 ③ 머리행에서 시작해 아래로 합친 머리 칸이 덮는 줄까지
 *  ④ 머리행과 같은 배경색이 모든 칸에 이어지고 그 아래 줄은 그 색이 아닌 줄
 */
export function headRowCount(cells, rows) {
  const at = (r) => cells.filter((c) => c.row === r);
  let head = 0;
  for (let r = 0; r < rows; r++) { const row = at(r); if (row.length && row.every((c) => c.header)) head++; else break; }
  if (head >= rows) head = 0;
  const said = (r) => at(r).map((c) => String(c.text || '').trim()).filter(Boolean);
  const first = said(0);
  const unit = rows > 2 && first.length > 0 && first.every((t) => UNIT.test(t));
  if (unit && head < 2) head = 2;
  const from = unit ? 1 : 0;
  // 머리 표시가 없는 표는 두 줄 머리글의 짜임(가로로 합친 칸 + 세로로 합친 칸)이고 본문이 두 줄 넘게 남을 때만 어림한다(3줄 이하의 합친 표는 제목 상자 같은 장식 표가 많다)
  const twoTier = (r) => at(r).some((c) => c.colSpan > 1) && at(r).some((c) => c.rowSpan > 1);
  // 세로로 합친 칸은 꼭 두 줄일 때만 — 첫 열을 여러 줄 합친 분류표·사진 칸이 든 신청서는 머리글이 아니다(독립 검증 12-30: 12줄 분류표가 머리행 10 으로 배워졌다)
  if (!head && rows >= 4 && twoTier(0) && at(0).every((c) => c.rowSpan <= 2)) head = 1;
  if (!head) return { rows: 0, unit };
  for (let grown = true; grown;) {
    grown = false;
    const reach = Math.max(head, ...cells.filter((c) => c.row >= from && c.row < head).map((c) => c.row + c.rowSpan));
    if (reach > head && reach < rows && reach <= HEAD_MAX) { head = reach; grown = true; continue; }
    const tone = [...new Set(at(head - 1).map((c) => c.fill || ''))];
    // 머리행과 배경이 같아도 숫자 칸이 있거나 '전체·합계'로 시작하는 줄은 자료 줄이다
    const data = (r) => said(r).some((t) => FIGURE.test(t) && !/^(?:19|20)\d\d$/u.test(t)) || /^(?:전\s*체|합\s*계|총\s*계|소\s*계|계|평\s*균)$/u.test(said(r)[0] || '');
    const same = (r) => { const row = at(r); return row.length > 0 && !data(r) && row.every((c) => (c.fill || '') === tone[0]); };
    if (tone.length === 1 && tone[0] && !/^#?f{6}$/iu.test(tone[0]) && head + 1 < rows && same(head) && !same(head + 1)) { head++; grown = true; }
  }
  return { rows: head >= rows ? 0 : head, unit };
}
