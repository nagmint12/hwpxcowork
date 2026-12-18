// 시험 받침(2026-12-09): 본문이 표를 품은 문단 하나뿐인 문서(표지·인준지·양식처럼) — 가상기관 A 예시의 제목 상자 표(s0/p1)와 자료 표(s0/p13)를 첫 문단(s0/p0)에 차례로 넣고
// 나머지 본문 문단을 지운다. 글이 든 본문 문단이 없어 문서 전체 요청의 작업 기록 메모가 그 문단에 달리고, 메모의 문단이 표 사이에 놓여 둘째 표의 칸 문단 번호(/n)가 밀린다
// (운영 실측 2026-12-09 학위논문 표지 — server/mcp2/nested-refs.js 가 다시 맞춘다). 표 id 가 겹치는 시험용 문서다 — 한/글에서 여는 용도가 아니다.
import { HwpxDoc } from '../../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../../engine/toc.js';
import { makeAgency } from './agency-fixtures.mjs';

// lead: 표 A 앞에 둘 글(2026-12-10) — 글 있는 문단의 메모는 글을 감싸 표 앞에 놓이므로 칸 번호가 밀린다(서버의 다시 맞추기·낡은 주소 시험용).
// 글이 없으면(기본) 메모는 마지막 표 뒤에 놓여 칸 번호가 그대로다(engine/memo-anchor.js — §5.6 안 2).
export function twoTableHostBytes({ lead = '' } = {}) {
  const doc = new HwpxDoc(containerFromBytesSync(makeAgency('A').bytes));
  const sec = doc.sections[0];
  const paraXml = (i) => { const p = sec.bodyParas[i]; return sec.xml.slice(p.start, p.end); };
  const tblOf = (i) => { const m = /<hp:tbl\b[\s\S]*<\/hp:tbl>/.exec(paraXml(i)); if (!m) throw new Error(`s0/p${i} 에 표가 없습니다`); return m[0]; };
  const a = tblOf(1); const b = tblOf(13);
  const first = sec.bodyParas[0]; const last = sec.bodyParas[sec.bodyParas.length - 1];
  const head = sec.xml.slice(first.start, first.end);
  const close = head.lastIndexOf('</hp:p>');
  // 첫 문단: 원래 run 들(구역 설정·머리말·꼬리말) + 표 A 를 든 run + 표 B 를 든 run. 줄 정보(linesegarray)는 뗀다(엔진이 다시 짠다)
  const body = head.slice(0, close).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/, '');
  const merged = `${body}<hp:run charPrIDRef="0">${lead ? `<hp:t>${lead}</hp:t>` : '<hp:t/>'}${a}</hp:run><hp:run charPrIDRef="0"><hp:t/>${b}</hp:run></hp:p>`;
  sec.load(sec.xml.slice(0, first.start) + merged + sec.xml.slice(last.end));
  return Buffer.from(docBytesSync(doc));
}
