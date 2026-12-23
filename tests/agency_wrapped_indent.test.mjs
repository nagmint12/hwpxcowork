// [hwpx-cowork] 2026-12-23 역할 스타일의 들여쓰기는 두 줄 이상인 문단에서 배운다(engine/agency/style-from.js wrappedIndent — 계획 문서 실험 P3: 한 줄 문단 10개의 −24.4pt 를
// 최빈값으로 골라 쓴 문서의 둘째 줄이 튀어나왔다). 합성 문서(빈 문서 틀에 저장 줄을 손으로 단다 — textpos 만 본다)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { formatParagraphs, formattingCatalog } from '../engine/formatting.js';
import { paragraphStyleFormat, defineRoleStyles } from '../engine/agency/style-from.js';

const LS = (n) => `<hp:linesegarray>${Array.from({ length: n }, (_, i) => `<hp:lineseg textpos="${i * 5}" vertpos="${i * 1600}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="20000" flags="393216"/>`).join('')}</hp:linesegarray>`;
/** rows = [[내어쓰기 pt, 저장 줄 수(0 = 저장 줄 없음), 덧붙일 문단 모양?, 글?]] → { doc, refs } */
function make(rows) {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))); const at = doc.sections[0].bodyParas.length - 1;
  doc.insertFinalParagraphsAfter(0, at, rows.map((r) => r[3] ?? ' ○ 가나다 라마바사 아자차 카타파하')); if (doc.changes().length) doc.acceptAll();
  const refs = rows.map((_, i) => `s0/p${at + 1 + i}`);
  rows.forEach(([indentPt, , more], i) => formatParagraphs(doc, [refs[i]], { paragraph: { indentPt, leftMarginPt: 0, ...(more || {}) } }));
  for (let i = rows.length - 1; i >= 0; i--) { const { p } = doc.resolve(refs[i]); const s = doc.sections[0]; const x = s.xml.slice(p.start, p.end).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/, '').replace(/<\/hp:p>$/, `${rows[i][1] ? LS(rows[i][1]) : ''}</hp:p>`); s.load(s.xml.slice(0, p.start) + x + s.xml.slice(p.end)); }
  return { doc, refs };
}
const learn = ({ doc, refs }) => paragraphStyleFormat(doc, refs[0], { peers: refs }).format.paragraph.indentPt;
const ONE = [-24, 1]; const near = (a, b) => assert.ok(Math.abs(a - b) < 0.2, `${a} ≠ ${b}`);

test('한 줄 문단의 값이 가장 많아도 두 줄 이상인 문단들의 가운데 값을 배운다 — 정의한 스타일까지', () => {
  const x = make([ONE, ONE, ONE, ONE, [-29.5, 2], [-30, 2], [-30.5, 3], [-31, 2], [-32, 2]]);
  near(learn(x), -30.5);
  const [r] = defineRoleStyles(x.doc, [{ name: '가상 2수준', from: x.refs[0], peers: x.refs.slice(1) }]);
  const cat = formattingCatalog(x.doc); const st = cat.styles.find((s) => s.id === r.id); near(cat.paragraphProperties.find((p) => p.id === st.paraPrId).props.indentPt, -30.5);
});
test('예전대로 두는 것: 두 줄 이상이 셋보다 적음 · 저장 줄 없음 · 2pt 안의 흔들림', () => {
  near(learn(make([ONE, ONE, ONE, [-30, 2], [-31, 2]])), -24);
  near(learn(make([[-24, 0], [-24, 0], [-24, 0], [-30, 0], [-30.5, 0], [-31, 0]])), -24);
  near(learn(make([[-30, 1], [-30, 1], [-30, 1], [-29, 2], [-31, 2], [-31.5, 2]])), -30);
});
test('앞 빈칸 수·여백·줄 간격이 다른 문단의 값은 섞지 않는다', () => {
  near(learn(make([ONE, ONE, ONE, ...[-40, -40, -41].map((v) => [v, 2, null, '    ○ 가나다 라마바사 아자차 카타파하'])])), -24);
  near(learn(make([ONE, ONE, ONE, ...[-30, -30, -31].map((v) => [v, 2, { leftMarginPt: 20 }])])), -24);
  const wide = { lineSpacing: { type: 'PERCENT', value: 200 } };
  near(learn(make([ONE, ONE, ONE, ONE, [-30, 2, wide], [-30, 2, wide], [-30.5, 2, wide]])), -24);
});
test('글머리·줄 나눔 설정이 다른 문단으로는 바꾸지 않는다 · 글 길이를 넘는 낡은 저장 줄은 두 줄로 세지 않는다', () => {
  const bullet = { heading: { type: 'BULLET', char: '○' } }; const dash = { heading: { type: 'BULLET', char: '-' } }; const T = '가나다 라마바사 아자차 카타파하';
  for (const other of [null, dash]) {
    const x = make([...Array(5).fill([-24, 1, bullet, T]), ...Array(4).fill([-30, 2, other, T])]); const was = paragraphStyleFormat(x.doc, x.refs[0]).format.paragraph;
    const now = paragraphStyleFormat(x.doc, x.refs[0], { peers: x.refs }).format.paragraph; assert.ok(was.heading, '글머리가 있는 예시'); assert.deepEqual(now.heading, was.heading); near(now.indentPt, -24);
  }
  const same = make([...Array(5).fill([-24, 1, bullet, T]), ...Array(4).fill([-30, 2, bullet, T])]); const got = paragraphStyleFormat(same.doc, same.refs[0], { peers: same.refs }).format.paragraph; assert.ok(got.heading); near(got.indentPt, -30);
  near(learn(make([...Array(5).fill([-24, 1, null, ' ○ 가']), ...Array(4).fill([-60, 4, null, ' ○ 가'])])), -24);   // 글 4자에 textpos 5·10·15 = 낡은 줄
});
