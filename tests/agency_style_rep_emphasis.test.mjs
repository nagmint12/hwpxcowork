// [hwpx-cowork] 2026-12-19 L10 — 역할 스타일의 대표 글자 모양이 문단 일부 라벨의 음영·글자 테두리 모양으로 잡히지 않는다(1차 평가 24: 「2수준 총괄 결과」 스타일이
// '(총괄)' 두 글자의 회색 글자 배경(borderFill)을 받아 그 스타일로 쓴 문단 전체가 음영. 까닭 = 대표 고르기가 자간이 다수 값(줄 맞춤으로 run 마다 다르면 0)과 같은
// 조각을 먼저 골랐는데 자간 0 인 조각이 라벨뿐이었다 — engine/agency/style-from.js paragraphStyleFormat). 12-14 규칙(부분 강조는 스타일이 아니다)과 같은 방향:
// 대표는 바탕 조각들 가운데 강조 상태(음영·글자 테두리·밑줄 등)가 글자 수로 가장 많은 쪽에서 고른다. 문단 전체가 음영이면 음영이 바탕이다. 합성 문서.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { inspectFormatting, styleDefinitions } from '../engine/formatting.js';
import { learnAgencyRoles } from '../server/agency-example.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const T1 = '□ (총괄) 올해 상용근로자 사업체의 전체 임금총액은 전년보다 늘었다';
const T2 = '□ (총괄) 근로시간은 전년동월대비 줄었고 입직자는 늘었다';
function example({ whole = false } = {}) {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const at = doc.sections[0].bodyParas.length - 1;
  doc.insertFinalParagraphsAfter(0, at, [T1, T2]);
  if (doc.changes().length) doc.acceptAll();
  const r = (i) => `s0/p${at + i}`;
  for (const [i, t] of [[1, T1], [2, T2]]) {
    doc.formatRange(r(i), { char: { bold: true }, start: 2, end: t.length });   // '□ ' 는 보통 굵기
    // 줄 맞춤으로 조각마다 다른 자간(다수 값이 60% 가 안 되면 스타일 자간 = 0) — 라벨 '(총괄)' 만 자간 0
    doc.formatRange(r(i), { char: { spacingPct: -3 }, start: 7, end: 20 });
    doc.formatRange(r(i), { char: { spacingPct: -2 }, start: 20, end: t.length });
    doc.formatRange(r(i), { char: { shadeColor: '#CCCCCC' }, start: whole ? 0 : 3, end: whole ? t.length : 5 });   // '총괄' 음영(whole 이면 문단 전체)
  }
  return { doc, r };
}
const styleChar = (doc, name) => { const st = styleDefinitions(doc).find((s) => s.name === name); return doc.header.block('charPr', st.charPrId); };

test('학습: 라벨 두 글자의 음영이 역할 스타일 글자 모양이 되지 않는다', () => {
  const { doc, r } = example();
  learnAgencyRoles(doc, [], [{ name: '총괄 결과', from: r(1), peers: [r(2)] }]);
  const x = styleChar(doc, '총괄 결과');
  assert.match(x, /shadeColor="none"/, x.slice(0, 200));
  assert.match(x, /<hh:bold\b/, '바탕은 굵게(굵은 글자가 85% 넘음)');
  // 예시 문단: 라벨만 음영, 나머지는 음영 없음(스타일 입히기 뒤에도)
  const runs = inspectFormatting(doc, r(1), { fingerprint: false }).runs.filter((x) => x.text.trim());
  assert.deepEqual(runs.filter((x) => x.char.shadeColor && x.char.shadeColor !== 'none').map((x) => x.text), ['총괄']);
});

test('학습: 문단 전체가 음영이면 음영이 바탕(스타일 글자 모양에 남는다)', () => {
  const { doc, r } = example({ whole: true });
  learnAgencyRoles(doc, [], [{ name: '총괄 결과', from: r(1), peers: [r(2)] }]);
  assert.match(styleChar(doc, '총괄 결과'), /shadeColor="#CCCCCC"/);
});
