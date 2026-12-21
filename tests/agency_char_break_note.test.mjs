// [hwpx-cowork] 2026-12-19 L10 L3 — 줄 나눔 '글자'(breakNonLatinWord="BREAK_WORD")인데 저장 줄은 어절에서 끊긴 역할 알림(기관서식 샘플 30 평가 07·08·09·16).
// 학습(skill_save — server/agency-example.js learnAgencyRoles 의 charBreak → server/agency-skill.js notes)과 학습 초안(read(view='skill_draft') — engine/agency/draft.js notes)에
// 사실 한 줄. 줄 나눔 설정은 바꾸지 않는다. 합성 문서(빈 문서 틀에 저장 줄을 손으로 단다 — textpos 만 본다).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { formatParagraphs, defineStyle, styleDefinitions } from '../engine/formatting.js';
import { charBreakParagraphs, charBreakNote } from '../engine/agency/style-from.js';
import { skillDraft } from '../engine/agency/draft.js';
import { learnAgencyRoles } from '../server/agency-example.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const A = '가나다 라마바사 아자차 카타파하 가나다라';   // 저장 줄: 9(라 앞 — 빈칸 뒤) · 18(카 앞 — 빈칸 뒤) = 어절
const B = '가나다 라마바사 아자차 카타파하 마바사아';   // 저장 줄: 6(바 앞 — 낱말 가운데)
const C = '가나다 라마바사 아자차 카타파하 자차카타';   // 줄 나눔 '어절' 문단(세지 않는다)
const E = '한 줄로 저장된 꽤 긴 글자 단위 문장입니다 하나둘셋';   // 저장 줄 한 줄(빈칸 뺀 글자 20 이상) — 예시에서 줄 나눔이 드러나지 않는다
const S = '짧은 한 줄';   // 짧은 한 줄(세지 않는다)
const LS = (tp) => `<hp:linesegarray>${tp.map((t, i) => `<hp:lineseg textpos="${t}" vertpos="${i * 1600}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="20000" flags="393216"/>`).join('')}</hp:linesegarray>`;
function example({ apart = false } = {}) {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const at = doc.sections[0].bodyParas.length - 1;
  doc.insertFinalParagraphsAfter(0, at, [A, A, B, C, E, S]);
  if (doc.changes().length) doc.acceptAll();
  defineStyle(doc, { name: '원래 본문', format: { char: { font: '함초롬바탕', sizePt: 11 } } });
  const sid = styleDefinitions(doc).find((s) => s.name === '원래 본문').id;
  const r = (i) => `s0/p${at + i}`;
  formatParagraphs(doc, [r(1), r(2), r(3), r(4), r(5), r(6)], { styleId: sid });
  // p3 을 다른 꼴·다른 예시 스타일로(같은 꼴이나 같은 예시 스타일이면 같은 역할로 묶인다 — markRoleParagraphs·markByExampleStyle)
  if (apart) { defineStyle(doc, { name: '원래 기타', format: { char: { font: '함초롬바탕', sizePt: 15 } } }); formatParagraphs(doc, [r(3)], { styleId: styleDefinitions(doc).find((s) => s.name === '원래 기타').id }); }
  // '글자' 문단 모양: 쓰는 문단 모양을 베껴 breakNonLatinWord 만 BREAK_WORD 로
  const sec = doc.sections[0];
  const ppOf = (ref) => /\sparaPrIDRef="([^"]*)"/.exec(sec.xml.slice(doc.resolve(ref).p.start, sec.xml.indexOf('>', doc.resolve(ref).p.start) + 1))[1];
  const pp = ppOf(r(1));
  const charPp = String(doc.header.addItem('paraProperties', 'paraPr', doc.header.block('paraPr', pp).replace('breakNonLatinWord="KEEP_WORD"', 'breakNonLatinWord="BREAK_WORD"')));
  const lines = { [r(1)]: [0, 9, 18], [r(2)]: [0, 9], [r(3)]: [0, 6], [r(4)]: [0, 9], [r(5)]: [0], [r(6)]: [0] };
  for (const ref of [r(6), r(5), r(4), r(3), r(2), r(1)]) {   // 뒤에서부터(앞 문단 길이가 바뀌지 않게)
    const { p } = doc.resolve(ref); const s = doc.sections[0];
    let x = s.xml.slice(p.start, p.end);
    if (ref !== r(4)) x = x.replace(/(<hp:p\b[^>]*\sparaPrIDRef=")[^"]*"/, `$1${charPp}"`);
    x = x.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/, '').replace(/<\/hp:p>$/, `${LS(lines[ref])}</hp:p>`);
    s.load(s.xml.slice(0, p.start) + x + s.xml.slice(p.end));
  }
  return { doc, r };
}

test('엔진: 어절에서 끊긴 글자 단위 문단만 word · 낱말 가운데에서 끊긴 문단은 mid · 어절 단위 문단은 세지 않는다', () => {
  const { doc, r } = example();
  assert.deepEqual(charBreakParagraphs(doc, [r(1), r(2), r(3), r(4), r(5), r(6)]), { word: [r(1), r(2)], oneLine: [r(5)], mid: 1 });
  assert.equal(charBreakNote([]), null);
  assert.match(charBreakNote([{ name: '본문', word: [r(1)], oneLine: [r(5)] }]), /^줄 나눔이 글자 단위\(문단 모양의 한글 줄 나눔 '글자'\)인데 예시에서는 낱말 가운데 줄 나눔이 드러나지 않는 역할\(저장 줄이 어절에서만 끊기거나 한 줄\): 「본문」 2문단/);
});

test('학습: 역할 문단에 낱말 가운데 줄 나눔이 없을 때만 charBreak 로 돌려준다(스타일 입히기 전에 센다)', () => {
  const { doc, r } = example({ apart: true });
  const one = learnAgencyRoles(doc, [], [{ name: '예 본문', from: r(1), peers: [r(2)] }]);
  assert.deepEqual(one.charBreak, [{ name: '예 본문', word: [r(1), r(2)], oneLine: [r(5)] }]);
  const { doc: d2, r: r2 } = example();
  const two = learnAgencyRoles(d2, [], [{ name: '예 본문', from: r2(1), peers: [r2(2)] }]);
  assert.deepEqual(two.charBreak, [], '같은 꼴로 같은 역할에 든 p3 이 낱말 가운데에서 끊겨 있으면(예시가 이미 글자 단위로 보인다) 알리지 않는다');
});

test('학습 초안: notes 에 한 줄', () => {
  const { doc } = example({ apart: true });
  const d = skillDraft(doc, { label: '가상 서식' });
  assert.equal(d.notes.filter((n) => /^줄 나눔이 글자 단위/.test(n)).length, 1, JSON.stringify(d.notes));
  // skill_save 초안 인자에는 싣지 않는다(알림만)
  assert.doesNotMatch(JSON.stringify(d.skill_save), /글자 단위/);
});
