// [hwpx-cowork] 2026-12-19 L10 — 학습 때 역할 스타일을 입혀도 문단의 장평·자간(작성자가 칸 폭·줄에 맞춘 값)은 남는다(2차 작성 평가 01: 좁은 표 칸 머리 글의 자간 −19% 가
// 쪽 맞추기 조이기 범위(−10%) 밖이라 스타일 값 0 으로 펴져 학습한 예시부터 넘쳤다 — engine/agency/style-from.js applyRoleStyles widthOnlyApart).
// 12-14 규칙은 그대로: 조이기 범위 안 값은 남고(예전과 같음), 글자 크기·글꼴이 다르면 꼴이 다른 문단으로 남겨 알린다. 합성 문서.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { formatParagraphs, defineStyle, styleDefinitions, inspectFormatting } from '../engine/formatting.js';
import { learnAgencyRoles } from '../server/agency-example.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const BODY = { char: { font: '함초롬바탕', sizePt: 11 }, paragraph: { align: 'JUSTIFY', lineSpacing: { type: 'PERCENT', value: 160 } } };
function example() {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const at = doc.sections[0].bodyParas.length - 1;
  doc.insertFinalParagraphsAfter(0, at, ['본문 표본 문장입니다', '좁은 자리에 맞춘 긴 머리 글입니다', '장평을 줄인 문단입니다', '조금 조인 문단입니다', '굵게 강조하고 자간도 크게 줄인 문단']);
  if (doc.changes().length) doc.acceptAll();
  defineStyle(doc, { name: '원래 본문', format: BODY });
  const id = styleDefinitions(doc).find((s) => s.name === '원래 본문').id;
  const r = (i) => `s0/p${at + i}`;
  formatParagraphs(doc, [r(1), r(2), r(3), r(4), r(5)], { styleId: id });
  const all = (ref, char) => doc.formatRange(ref, { char, start: 0, end: doc.text(ref).length });
  all(r(2), { spacingPct: -19 });            // 범위 밖 자간(문단 전체)
  all(r(3), { ratioPct: 80 });               // 범위 밖 장평(문단 전체)
  all(r(4), { spacingPct: -5 });             // 범위 안 자간 — 12-14 규칙으로 이미 남던 것
  all(r(5), { spacingPct: -15, bold: true }); // 문단 전체 굵게 + 범위 밖 자간
  return { doc, r };
}
const runsOf = (doc, ref) => inspectFormatting(doc, ref, { fingerprint: false }).runs.filter((x) => x.text.trim()).map((x) => ({ s: x.char.spacingPct ?? 0, w: x.char.ratioPct ?? 100, b: !!x.char.bold }));
const styleOf = (doc, ref) => styleDefinitions(doc).find((s) => s.id === inspectFormatting(doc, ref, { fingerprint: false }).styleId)?.name;

test('학습: 범위 밖 장평·자간도 문단에 남고 문단은 역할 스타일을 쓴다(알림 없음) · 범위 안 값·강조는 예전처럼', () => {
  const { doc, r } = example();
  const res = learnAgencyRoles(doc, [], [{ name: '예 본문', from: r(1), peers: [r(2), r(3), r(4), r(5)] }]);
  for (const i of [2, 3, 4, 5]) assert.equal(styleOf(doc, r(i)), '예 본문', `p${i} 스타일`);
  assert.deepEqual(runsOf(doc, r(2)), [{ s: -19, w: 100, b: false }]);
  assert.deepEqual(runsOf(doc, r(3)), [{ s: 0, w: 80, b: false }]);
  assert.deepEqual(runsOf(doc, r(4)), [{ s: -5, w: 100, b: false }]);
  assert.deepEqual(runsOf(doc, r(5)), [{ s: -15, w: 100, b: true }]);
  assert.ok(!res.applied.kept.some((k) => k.refs.some((x) => [r(2), r(3), r(4), r(5)].includes(x))), JSON.stringify(res.applied.kept));
});

// 글자 크기·글꼴이 다른 문단(꼴이 다른 문단으로 남겨 알림)은 tests/agency_style_apply.test.mjs 의 p7 사례가 지킨다
