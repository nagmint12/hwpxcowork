// 기관 서식 fill(뼈대·예시 범위 글 바꾸기)과 skill 학습 칸 자리의 글자 모양(2026-12-07 사용자 지시).
// 실측: 과기정통부 공고 skill 로 쓴 문서 mxcrjjv17fc32a — 「본문 후속 장 머리 띠」 3~7장 제목 앞 빈칸이 사라져 번호 상자에 붙었고(B),
// 「지원 목적 요약 상자」 ☞ 문장에 예시의 굵은 글씨가 글자 차례로 흩어졌고(C), skill 학습이 표지 제목 칸을 앞의 17pt 빈칸 run 모양으로
// 잡아 24pt 제목이 17pt 가 됐다(D). 규칙: 앞뒤 여백 공백은 남기고, 모양이 섞인 구간의 새 글은 그 구간의 바탕 모양 하나로,
// 칸 자리는 빈칸을 뺀 글자 수가 가장 많은 모양(글꼴·크기 묶음 → 굵기는 역할 스타일 학습과 같은 셈).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { applyFill, baseCharPr } from '../engine/agency/snippet.js';
import { setSlots } from '../server/agency-skill.js';

const CELL = 's0/p13/n1';
/** 문단 ref 의 본문 XML 을 바꾼다(시험지 만들기) */
const setPara = (doc, ref, inner) => { const { sec, p } = doc.resolve(ref); const xml = sec.xml.slice(p.start, p.end); const open = xml.slice(0, xml.indexOf('>') + 1); sec.load(sec.xml.slice(0, p.start) + open + inner + '</hp:p>' + sec.xml.slice(p.end)); };
/** 글이 든 run 마다 [글, 글자 모양 id] */
const runs = (doc, ref) => {
  const out = []; let cur = null;
  for (const c of doc.resolve(ref).p.chars.filter((c) => !c.del)) {
    const id = String(c.run?.charPr);
    if (!cur || cur[1] !== id) { cur = [c.inline === 'hp:tab' ? '\t' : c.ch, id]; out.push(cur); } else cur[0] += c.inline === 'hp:tab' ? '\t' : c.ch;
  }
  return out;
};
const run = (cp, text) => `<hp:run charPrIDRef="${cp}"><hp:t>${text}</hp:t></hp:run>`;
// 시험 자료 글자 모양: 0 = 9pt 보통, BOLD = 12pt 굵게(자료 표 머리행 칸 CELL 의 모양). PLAIN = BOLD 에서 굵기만 뺀 12pt 보통(같은 모양 묶음)
// BOLD 는 번호를 박지 않고 그 칸에서 읽는다 — 글자 모양 번호는 새 문서 틀(server/templates/blank.hwpx)의 글자 모양 수에 따라 밀린다
// (2026-12-10 표준서식 틀 바탕글 글꼴을 바꾼 판에서 82 → 81 — 그 전에는 82 로 박아 두었다)
const PLAIN = '9001';
const BOLD = String(loadDoc(makeAgency('A').bytes).resolve(CELL).p.chars.find((c) => c.ch.trim())?.run?.charPr);
function fixture() {
  const doc = loadDoc(makeAgency('A').bytes);
  const m = new RegExp(`<hh:charPr\\b[^>]*?\\bid="${BOLD}"[^>]*>[\\s\\S]*?<\\/hh:charPr>`).exec(doc.header.xml);
  assert.ok(m && /<hh:bold\b/.test(m[0]) && /\bheight="1200"/.test(m[0]), `시험 자료: ${CELL} 의 모양 ${BOLD} 는 12pt 굵은 모양`);
  const plain = m[0].replace(new RegExp(`\\bid="${BOLD}"`), `id="${PLAIN}"`).replace(/<hh:bold\b[^>]*\/>/g, '');
  doc.header.xml = doc.header.xml.replace(m[0], m[0] + plain);
  return doc;
}

test('B: 조각 전체를 바꿔도 원래 앞·뒤 여백 공백은 남긴다 — 새 글이 공백을 주거나 지우기일 때만 바꾼다', () => {
  const doc = fixture();
  setPara(doc, CELL, run(BOLD, ' 사업 주요내용'));
  applyFill(doc, [{ find: '사업 주요내용', with: '수행기관 선정 및 평가 기준' }]);
  assert.equal(doc.text(CELL, 'final'), ' 수행기관 선정 및 평가 기준', '제목 앞 여백 공백이 남는다(머리 띠)');
  setPara(doc, CELL, run(BOLD, '2 '));
  applyFill(doc, [{ find: '2', with: '3' }]);
  assert.equal(doc.text(CELL, 'final'), '3 ', '번호 뒤 여백 공백도 남는다');
  setPara(doc, CELL, run(BOLD, '   제목'));
  applyFill(doc, [{ find: '제목', with: ' 새 제목' }]);
  assert.equal(doc.text(CELL, 'final'), ' 새 제목', '새 글이 앞 공백을 스스로 주면 그 공백으로 바꾼다');
  setPara(doc, CELL, run(BOLD, ' 지울 글 '));
  applyFill(doc, [{ find: '지울 글', with: '' }]);
  assert.equal(doc.text(CELL, 'final'), '', '지우기는 여백 공백까지 지운다');
  setPara(doc, CELL, run(BOLD, ' 앞 ') + run(0, '뒤'));
  applyFill(doc, [{ find: '앞', with: '새' }]);
  assert.equal(doc.text(CELL, 'final'), ' 새 뒤', '여러 run 문단의 한 run 전체 일치도 같다');
});

test('C: 모양이 섞인 구간의 새 글은 바탕 모양 하나로 — 굵은 글씨가 글자 차례로 흩어지지 않는다', () => {
  const doc = fixture();
  // 굵은 글자 4/12 = 33% → 바탕은 같은 크기의 보통 모양
  setPara(doc, CELL, run(PLAIN, '가나다 ') + run(BOLD, '라마바사') + run(PLAIN, ' 아자차카타'));
  applyFill(doc, [{ find: '가나다 라마바사 아자차카타', with: '반복 작성과 자료 검색에 드는 시간을 줄이고' }]);
  assert.equal(doc.text(CELL, 'final'), '반복 작성과 자료 검색에 드는 시간을 줄이고');
  assert.deepEqual(runs(doc, CELL), [['반복 작성과 자료 검색에 드는 시간을 줄이고', PLAIN]]);
  // 굵은 글자가 85% 넘으면 굵은 모양
  setPara(doc, CELL, run(BOLD, '가나다라마바사아자') + run(PLAIN, '차'));
  applyFill(doc, [{ find: '가나다라마바사아자차', with: '완전히 다른 글' }]);
  assert.deepEqual(runs(doc, CELL), [['완전히 다른 글', BOLD]]);
  // 모양이 하나면 종전과 같다(덩어리 차례로 채움)
  setPara(doc, CELL, run(PLAIN, '가나다') + run(PLAIN, '라마'));
  applyFill(doc, [{ find: '가나다라마', with: '하나둘셋넷다섯여섯' }]);
  assert.equal(doc.text(CELL, 'final'), '하나둘셋넷다섯여섯');
});

test('C: 낱말 가운데에서 끊긴 우연한 공통 글자는 남기지 않고, 빈칸·부호에서 끊긴 공통 글은 원래 모양 그대로', () => {
  const doc = fixture();
  // 「…있음」 → 「…않음」: 「음」 하나가 굵게 남지 않는다
  setPara(doc, CELL, run(PLAIN, '가나다라마바사있') + run(BOLD, '음'));
  applyFill(doc, [{ find: '가나다라마바사있음', with: '새로운 글이 않음' }]);
  assert.deepEqual(runs(doc, CELL), [['새로운 글이 않음', PLAIN]]);
  // 「【붙임】」(부호에서 끊김)은 원래 모양으로 남고 나머지는 바탕 모양
  setPara(doc, CELL, run(BOLD, '【붙임】') + run(PLAIN, '가나다라마바사아자'));
  applyFill(doc, [{ find: '【붙임】가나다라마바사아자', with: '【붙임】새 요구사항' }]);
  assert.deepEqual(runs(doc, CELL), [['【붙임】', BOLD], ['새 요구사항', PLAIN]]);
  // 「☞ 」(빈칸에서 끊김)도 그대로
  setPara(doc, CELL, run(0, '☞ ') + run(PLAIN, '가나다 ') + run(BOLD, '라마'));
  applyFill(doc, [{ find: '☞ 가나다 라마', with: '☞ 새 문장' }]);
  assert.deepEqual(runs(doc, CELL), [['☞ ', '0'], ['새 문장', PLAIN]]);
});

test('baseCharPr: 빈칸만 든 run 은 세지 않고, 크기가 다른 모양은 따로 묶는다', () => {
  const doc = fixture();
  setPara(doc, CELL, run(0, '  ') + run(BOLD, '큰 제목') + run(0, '꼬리'));
  assert.equal(baseCharPr(doc, doc.resolve(CELL).p.chars), BOLD, '12pt 굵게 3자 > 9pt 2자 — 굵기 셈은 같은 크기 안에서만');
  setPara(doc, CELL, run(0, '   '));
  assert.equal(baseCharPr(doc, doc.resolve(CELL).p.chars), null);
});

test('D: 칸 자리는 첫 run 이 아니라 그 문장이 가장 많이 쓰는 모양(크기)에 넣는다', () => {
  const doc = fixture();
  // 첫 글 run 은 9pt 「가」, 문장 대부분은 12pt — 자리는 12pt
  setPara(doc, CELL, run(0, '  ') + run(0, '가 ') + run(BOLD, '큰 제목 글입니다'));
  assert.equal(setSlots(doc, [{ at: CELL, name: '제목' }]), 1);
  assert.deepEqual(runs(doc, CELL).filter(([t]) => t.trim()), [['{{제목}}', BOLD]]);
  // 앞뒤 빈칸 run(17pt 꼴)은 자리 모양이 되지 않는다
  setPara(doc, CELL, run(BOLD, '  ') + run(PLAIN, '공동활용 데이터 지원사업 공고문') + run(BOLD, ' '));
  setSlots(doc, [{ at: CELL, name: '사업' }]);
  assert.deepEqual(runs(doc, CELL).filter(([t]) => t.trim()), [['{{사업}}', PLAIN]]);
});
