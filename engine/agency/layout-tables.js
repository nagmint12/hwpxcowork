// [hwpx-cowork] 2026-12-10 배치용 표의 번호 셈 빼기(docs/FORMAT_WORK_PLAN_2026-12-09.md §5.1-7 — 설계 docs/MCP_REDESIGN_2026-11-16.md §39.1).
// 표지·인준지·결재란처럼 칸으로 자리만 잡은 표(캡션 없음)도 번호 종류가 표(TABLE)면 한/글이 표 번호를 하나 센다 — 뒤 자료 표 캡션이 '[표 2]'부터 나온 일(§2.3 걸음).
// insert_document·skeleton 이 끼울 사본(원본은 그대로)에서 캡션 없는 표의 numberingType 을 NONE 으로 바꾼다. 캡션 있는 표는 그 캡션 번호가 이 셈이라 그대로.
import { applyEdits } from '../doc.js';

const TBL_OPEN = /<hp:tbl\b[^>]*>/g;

/** 섹션 XML 안 캡션 없는 표의 번호 셈을 뺀 편집 목록 */
function unnumberEdits(xml) {
  const edits = [];
  for (const m of xml.matchAll(TBL_OPEN)) {
    const open = m[0];
    const kind = /\bnumberingType="([^"]*)"/.exec(open)?.[1] ?? 'TABLE';
    if (kind !== 'TABLE') continue;
    // 표 머리(여는 태그 ~ 첫 줄) 안에 그 표 자신의 캡션이 있다 — 칸 안 표의 캡션은 첫 줄 뒤에 있다
    const end = m.index + open.length;
    const tr = xml.indexOf('<hp:tr', end);
    const head = xml.slice(end, tr < 0 ? xml.length : tr);
    if (head.includes('<hp:caption')) continue;
    const text = /\bnumberingType="/.test(open) ? open.replace(/\bnumberingType="[^"]*"/, 'numberingType="NONE"') : open.replace('<hp:tbl ', '<hp:tbl numberingType="NONE" ');
    edits.push({ start: m.index, end, insert: text });
  }
  return edits;
}

/** 끼울 사본 문서의 캡션 없는 표 → 번호 셈 없음(NONE). 돌려주는 값 = 바꾼 표 수 */
export function unnumberLayoutTables(source) {
  let n = 0;
  for (const sec of source.sections) {
    const edits = unnumberEdits(sec.xml);
    if (!edits.length) continue;
    sec.load(applyEdits(sec.xml, edits));
    n += edits.length;
  }
  return n;
}
