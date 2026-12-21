// 서식 점검 — 놓임 꼴과 표 안 글의 몫(2026-12-12 사용자 지시 — 30쪽 공고문 실험 8 평가 뒤 3번, server/format-check.js).
//  ① lead_hang: 글 앞 공백의 폭이 내어쓰기보다 넓은 문단(실험 8 — ※ 주석 19문단: 앞 공백 5칸인데 스타일의 내어쓰기는 앞 공백 1칸 꼴의 값이라 둘째 줄이 첫 줄 글보다 왼쪽에서 시작)
//  ② break_hang: 내어쓰기 문단 안에서 같은 갈래 글머리의 항목을 줄 나눔으로 이은 것(동점 기준 상자 — '①…⏎②…' 가 한 칸 문단에: ②부터 내어쓰기만큼 들여 놓임)
//  ③ cell_share: 지정 서식의 예시는 그 구역 글이 거의 표 칸 안인데 본문으로 풀어 쓴 구역(첨부 RFP — 예시 86%, 쓴 문서 30%)
// 모두 막지 않는 '서식 일치' 항목이다. 글은 지어낸 것이다. 모델·서버를 띄우지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { formatParagraphs } from '../engine/formatting.js';
import { formatCheck, exampleCellShare, exampleLeadLooks, BLOCKING, CHECK_GROUPS } from '../server/format-check.js';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';
import { lineBreakRows } from './helpers/cell-breaks.mjs';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const settle = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const kinds = (out, kind) => out.items.filter((x) => x.kind === kind);
const LONG = '가상 기관의 지어낸 안내 글이며 둘째 줄까지 이어지도록 길게 적은 문장으로, 실제 기관·사업과 관계가 없습니다.';
// 문단에 저장된 줄 정보(hp:linesegarray)를 n줄로 넣는다(한/글·편집기가 조판해 저장한 문단처럼)
function storeLines(doc, ref, n) {
  const sec = doc.sections[Number(/^s(\d+)/.exec(ref)[1])];
  const p = sec.paras.find((x) => x.ref === ref);
  const seg = '<hp:lineseg textpos="0" vertpos="0" vertsize="1100" textheight="1100" baseline="935" spacing="880" horzpos="0" horzsize="42520" flags="393216"/>';
  const xml = sec.xml.slice(p.start, p.end).replace(/<\/hp:p>$/, `<hp:linesegarray>${seg.repeat(n)}</hp:linesegarray></hp:p>`);
  sec.load(sec.xml.slice(0, p.start) + xml + sec.xml.slice(p.end));
}

test('lead_hang: 앞 공백이 내어쓰기보다 넓은 문단만 — 공백 수·폭·내어쓰기와 주소를 싣는다', () => {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, [
    `     ※ ${LONG}`,          // p1: 앞 공백 5칸(11pt 글자 — 약 28pt) > 내어쓰기 20pt
    `     ※ 둘째 ${LONG}`,     // p2: 같은 꼴
    ` ※ ${LONG}`,              // p3: 앞 공백 1칸(약 6pt) < 20pt — 맞는 꼴
    `\t※ ${LONG}`,             // p4: 탭으로 시작 — 폭을 모른다
    `     ※ ${LONG}`,          // p5: 내어쓰기 없음
    `　　※ ${LONG}`,   // p6: 전각 공백 2칸(22pt) > 20pt
  ]);
  settle(doc);
  formatParagraphs(doc, ['s0/p1', 's0/p2', 's0/p3', 's0/p4', 's0/p6'], { paragraph: { indentPt: -20 } });
  const got = kinds(formatCheck(doc, {}), 'lead_hang');
  assert.equal(got.length, 2, JSON.stringify(got));
  const five = got.find((x) => x.count === 2);
  assert.deepEqual(five.refs, ['s0/p1', 's0/p2']);
  assert.match(five.text, /^「바탕글」 문단 2개의 글 앞 공백 5칸\(약 28pt\)이 내어쓰기 20pt 보다 넓다 — 둘째 줄부터가 첫 줄 글보다 왼쪽에서 시작한다 — s0\/p1 · s0\/p2$/u);
  assert.match(five.fix, /앞 공백 수를 그 꼴의 내어쓰기에 맞게 고친다/u);
  const wide = got.find((x) => x.count === 1);
  assert.deepEqual(wide.refs, ['s0/p6']);
  assert.match(wide.text, /앞 공백 2칸\(약 22pt\)/u);
  assert.equal(five.group, 'format');
  assert.ok(!BLOCKING.has('lead_hang') && !BLOCKING.has('break_hang') && !BLOCKING.has('cell_share'), '끝맺음을 되돌리지 않는다');
  assert.equal(CHECK_GROUPS[five.group], '서식 일치');
});

test('lead_hang: 저장된 줄 정보가 한 줄인 문단은 세지 않는다 · 지정 서식의 예시에도 있는 꼴은 서식대로다', () => {
  const make = () => {
    const doc = blank();
    doc.insertFinalParagraphsAfter(0, 0, [`     ※ ${LONG}`, `     ※ 짧은 줄`]);
    settle(doc);
    formatParagraphs(doc, ['s0/p1', 's0/p2'], { paragraph: { indentPt: -20 } });
    return doc;
  };
  const oneLine = make(); storeLines(oneLine, 's0/p1', 1);
  assert.deepEqual(kinds(formatCheck(oneLine, {}), 'lead_hang'), [], '한 줄로 조판된 문단은 어긋남이 보이지 않는다(짧은 줄 p2 는 글 폭 어림으로 한 줄)');
  const twoLines = make(); storeLines(twoLines, 's0/p2', 2);
  assert.deepEqual(kinds(formatCheck(twoLines, {}), 'lead_hang')[0].refs, ['s0/p1', 's0/p2'], '저장된 줄 정보가 두 줄이면 짧아 보여도 센다');
  // 예시가 스스로 그렇게 쓴 줄의 꼴(공백 수|폭|내어쓰기) — 지정 서식이 있을 때만 뺀다
  const looks = exampleLeadLooks(make());
  assert.deepEqual([...looks], ['5|28|20']);
  const doc = make();
  assert.deepEqual(kinds(formatCheck(doc, { roles: new Set(['바탕글']), leadLooks: looks, skill: '시험 서식' }), 'lead_hang'), []);
  assert.equal(kinds(formatCheck(doc, { leadLooks: looks }), 'lead_hang').length, 1, '지정 서식이 없으면 그대로 센다');
  assert.equal(exampleLeadLooks(blank()), null);
});

test('lead_hang: 내어쓰기 6pt 아래는 보지 않는다 · 줄 정보 없는 본문 문단은 글이 한 줄에 들면 세지 않는다(칸 안 문단은 센다)', () => {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, [
    `  ※ ${LONG}`,        // p1: 내어쓰기 4pt + 앞 공백 2칸(11pt) — 문턱 아래
    '     ※ 짧은 줄',     // p2: 내어쓰기 20pt·앞 공백 5칸이지만 한 줄에 든다
    `     ※ ${LONG}`,     // p3: 두 줄로 넘어간다 — 센다
  ]);
  settle(doc);
  formatParagraphs(doc, ['s0/p1'], { paragraph: { indentPt: -4 } });
  formatParagraphs(doc, ['s0/p2', 's0/p3'], { paragraph: { indentPt: -20 } });
  doc.insertTableAfter(0, 3, { rows: [['     ※ 칸 안 짧은 줄']], headerRows: 0 });
  settle(doc);
  formatParagraphs(doc, ['s0/p4/n0'], { paragraph: { indentPt: -20 } });
  const got = kinds(formatCheck(doc, {}), 'lead_hang');
  assert.deepEqual(got.flatMap((x) => x.refs).sort(), ['s0/p3', 's0/p4/n0'], JSON.stringify(got));
});

test('break_hang: 내어쓰기 문단에서 같은 갈래 글머리의 항목을 줄 나눔으로 이은 것만', () => {
  const doc = blank();
  // [2026-12-21] 받침의 줄바꿈은 '문단 안 줄바꿈'이다(이 점검이 보는 꼴) — 엔진 칸 글의 줄바꿈은 칸 안 문단 나눔이 되어 줄 구분자로 적는다(lineBreakRows)
  doc.insertTableAfter(0, 0, { rows: lineBreakRows([
    ['① 첫 항목\n② 둘째 항목\n③ 셋째 항목'],            // n0: 같은 갈래(①) — 센다
    ['가. 필요성\n(15)'],                                 // n1: 덧붙임 줄 — 세지 않는다
    ['□ 큰 항목\n· 딸린 줄 하나\n· 딸린 줄 둘'],          // n2: 첫 줄 아래 딸린 줄 — 세지 않는다
    ['□ 큰 항목\n· 딸린 줄\n□ 다음 큰 항목'],            // n3: 줄 나눔 뒤에 첫 줄과 같은 □ — 센다
    ['- 범부처 시스템 접속 후\n사업공고 메뉴에서 신청'],   // n4: 이어지는 글 — 세지 않는다
    ['① 내어쓰기 없는 칸\n② 둘째'],                      // n5: 내어쓰기 없음 — 세지 않는다
    ['· 작은 내어쓰기\n· 둘째'],                          // n6: 내어쓰기 4pt(문턱 6pt 아래) — 세지 않는다
    ['2026. 3. 1.\n2027. 3. 1.'],                         // n7: 날짜 — 항목 번호가 아니다
    ['1.5배 늘림\n2.3배 늘림'],                           // n8: 소수
    ['-10%\n-20%'],                                       // n9: 음수
    ['3. 1.(월) 접수\n3. 8.(월) 마감'],                   // n10: 월. 일.
    ['1) 첫째 항목\n2) 둘째 항목'],                       // n11: 번호 항목 — 센다
    ['- 첫째 항목\n- 둘째 항목'],                         // n12: 줄표 항목 — 센다
    ['- 2026년 계획\n- 2027년 계획'],                     // n13: 줄표 + 공백 + 숫자로 시작하는 항목 — 센다(2차 검증 A-1)
    ['3.  1.(월) 접수\n3.  8.(월) 마감'],                 // n14: 공백 두 칸 날짜 — 세지 않는다(A-2)
    ['1. 1.5배 늘림\n2. 2026. 3. 1. 접수'],               // n15: 번호 뒤 글이 수치·날짜로 시작하는 항목 — 센다(A-3)
  ]), headerRows: 0 });
  settle(doc);
  const cell = (n) => `s0/p1/n${n}`;
  formatParagraphs(doc, [0, 1, 2, 3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(cell), { paragraph: { indentPt: -30 } });
  formatParagraphs(doc, [cell(6)], { paragraph: { indentPt: -4 } });
  const got = kinds(formatCheck(doc, {}), 'break_hang');
  assert.equal(got.length, 1, JSON.stringify(got));
  assert.deepEqual(got[0].refs, [cell(0), cell(3), cell(11), cell(12), cell(13), cell(15)], '날짜·소수·음수 줄(n7~n10·n14)은 항목이 아니다');
  assert.equal(got[0].count, 6);
  assert.match(got[0].text, /^내어쓰기 문단 6개가 목록 항목을 줄 나눔으로 이었다 — 줄 나눔 뒤 항목이 첫 항목보다 내어쓰기\(30pt\)만큼 들여 놓인다 — s0\/p1\/n0 · s0\/p1\/n3 · s0\/p1\/n11 · s0\/p1\/n12 · s0\/p1\/n13 · s0\/p1\/n15$/u);
  assert.match(got[0].fix, /항목마다 문단으로 나눈다 — 표 칸이면 replace \{at:\{table,row,col\}, whole:true/u);
});

test('cell_share: 예시는 표 칸 안인 구역을 본문으로 풀어 쓰면 센다 — 지정 서식·같은 구역 수일 때만', () => {
  const inCells = blank();   // 예시 꼴: 글이 표 칸 안
  inCells.insertTableAfter(0, 0, { rows: [['항목', LONG.repeat(4)], ['조건', LONG.repeat(4)]], headerRows: 0 });   // 빈칸 뺀 글자 300자 넘게(그보다 적은 구역은 견주지 않는다)
  settle(inCells);
  inCells.insertFinalParagraphsAfter(0, 0, ['짧은 머리 글']);
  settle(inCells);
  const share = exampleCellShare(inCells);
  assert.equal(share.sections, 1);
  assert.ok(share.share[0] > 0.9, JSON.stringify(share));
  const ctx = { roles: new Set(['바탕글']), cellShare: share, skill: '시험 서식' };
  assert.deepEqual(kinds(formatCheck(inCells, ctx), 'cell_share'), [], '예시 그대로면 없다');

  const inBody = blank();    // 쓴 문서: 같은 분량을 본문 문단으로
  inBody.insertFinalParagraphsAfter(0, 0, Array.from({ length: 8 }, () => LONG));
  settle(inBody);
  inBody.insertTableAfter(0, 0, { rows: [['항목', '짧은 칸 글']], headerRows: 0 });
  settle(inBody);
  const got = kinds(formatCheck(inBody, ctx), 'cell_share');
  assert.equal(got.length, 1, JSON.stringify(got));
  assert.match(got[0].text, /^구역 1 글의 \d+%만 표 칸 안에 있다\(본문 글 문단 8개\) — 서식 「시험 서식」의 예시는 그 구역 글의 9\d%가 표 칸 안이다 — s0\//u);
  assert.equal(got[0].count, 8);
  assert.match(got[0].fix, /예시의 그 구역 표를 본뜬다/u);
  assert.deepEqual(kinds(formatCheck(inBody, { cellShare: share }), 'cell_share'), [], '지정 서식이 없으면 세지 않는다');
  assert.deepEqual(kinds(formatCheck(inBody, { ...ctx, cellShare: { ...share, sections: 2 } }), 'cell_share'), [], '구역 수가 예시와 다르면 세지 않는다');
  // 예시의 표 안 몫이 낮은 구역(본문 위주)은 견줄 것이 없다 · 글이 적은 구역도
  assert.equal(exampleCellShare(inBody), null);
  assert.equal(exampleCellShare(blank()), null);
});
