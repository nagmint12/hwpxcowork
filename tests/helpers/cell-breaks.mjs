// [hwpx-cowork] 2026-12-21 시험 받침 — 엔진 칸 글의 뜻(사용자 결정: '\n' = 칸 안 문단 나눔, 줄 구분자 = 문단 안 줄바꿈 — engine/table.js cellParagraphs).
// 12-20 까지 쓴 시험 받침은 doc.insertTableAfter 의 rows 에 '\n' 을 '문단 안 줄바꿈'으로 적었다 — 그 뜻 그대로 두려는 받침은 lineBreakRows 로 감싼다.
export const LB = String.fromCharCode(0x2028);   // 줄 구분자 = 문단 안 줄바꿈(hp:lineBreak)
export const PS = String.fromCharCode(0x2029);   // 문단 구분자 = 칸 안 문단 나눔('\n' 과 같은 뜻으로 받는다)
/** 칸 글의 '\n' 을 문단 안 줄바꿈(줄 구분자)으로 */
export const lineBreakText = (s) => (typeof s === 'string' ? s.replace(/\r\n?/g, '\n').replaceAll('\n', LB) : s);
/** rows(칸 글 2차원 배열)의 '\n' 을 문단 안 줄바꿈으로 */
export const lineBreakRows = (rows) => rows.map((r) => (Array.isArray(r) ? r.map(lineBreakText) : r));
