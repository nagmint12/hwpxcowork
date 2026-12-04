// 기관 서식 skill 스타일 들여오기 — 같은 이름이 이미 있을 때(2026-12-04 실측: artifacts/agency-skill-macro-20261203/private/round5/run-mcst).
// 들여오기 꼴을 두 번 틀린 AI 가 역할 스타일을 추측해 정의한 뒤 올바르게 들여왔지만 '0개(이미 모두 있음)'만 받아 추측 값(줄 간격 180%·돋움)이 남았다.
//  ① 기본: 같은 이름은 그대로 두고, 무엇이 다른지(이 문서→원본) 영수증에 알린다 — 서버가 몰래 바꾸지 않는다
//  ② replace:true: 원본 값으로 바꾸고, 그 스타일 모양 그대로인 문단·글자도 따라 바꾼다 — 따로 준 굵게 등은 그대로
//  ③ 기관 서식이 켜지면 styles 꼴 오류 글에 import:{attachment_id, resource, replace} 가 보인다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';
import { defineStyle, copyStyleDefinitionsFromSync, inspectFormatting, formattingCatalog, styleDetail, formattingTransaction, formatParagraphs, formatRange } from '../engine/formatting.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { parseOps, opsGuide } from '../server/mcp2/ops.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const styleOf = (doc, name) => styleDetail(doc, formattingCatalog(doc).styles.find((s) => s.name === name));
const NAME = '가상 보도 본문';

/** 원본(예시 묶음의 역할 스타일): 줄 간격 150%·돋움체 10pt·자간 -2 */
function source() {
  const src = blank();
  defineStyle(src, { name: NAME, baseStyle: '바탕글', format: { char: { font: '돋움체', sizePt: 10, spacingPct: -2 }, paragraph: { lineSpacing: { type: 'PERCENT', value: 150 } } } });
  return loadDoc(saveDoc(src));
}
/** 대상: 같은 이름을 추측 값(돋움 12pt·기본 줄 간격)으로 먼저 정의 */
function guessed() {
  const doc = blank();
  defineStyle(doc, { name: NAME, baseStyle: '바탕글', format: { char: { font: '돋움', sizePt: 12 } } });
  return doc;
}

test('스타일 들여오기: 같은 이름이 있으면 그대로 두고 다른 값을 알린다(기본) · replace:true 면 원본 값으로 바꾼다', () => {
  const src = source(); const doc = guessed();
  const before = styleOf(doc, NAME);
  const r = formattingTransaction(doc, () => copyStyleDefinitionsFromSync(doc, src, { only: [NAME] }));
  assert.deepEqual(r.added, []);
  assert.equal(r.kept.length, 1);
  const diff = r.kept[0].diff.join(' · ');
  assert.match(diff, /줄 간격 \d+→150/, diff);
  assert.match(diff, /글꼴 돋움→돋움체/, diff);
  assert.match(diff, /크기 12→10/, diff);
  assert.deepEqual(styleOf(doc, NAME).char, before.char, '기본은 이 문서 값을 그대로 둔다');

  const r2 = formattingTransaction(doc, () => copyStyleDefinitionsFromSync(doc, src, { only: [NAME], replace: true }));
  assert.equal(r2.replaced.length, 1);
  const now = styleOf(doc, NAME);
  assert.equal(now.paragraph.lineSpacing.value, 150);
  assert.equal(now.char.font, '돋움체');
  assert.equal(now.char.sizePt, 10);
  assert.equal(now.char.spacingPct, -2);
  const again = formattingTransaction(doc, () => copyStyleDefinitionsFromSync(doc, src, { only: [NAME] }));
  assert.deepEqual(again.kept, [], '바꾼 뒤에는 다른 값이 없다');
});

test('replace:true: 그 스타일을 쓰는 문단 — 스타일 모양 그대로인 글자는 원본 값으로, 따로 준 굵게는 그대로', () => {
  const src = source(); const doc = guessed();
  doc.insertParagraphAfter(0, 0, '보도 본문 글 굵게');
  const ref = doc.paragraphs({ nested: false }).find((p) => p.text === '보도 본문 글 굵게').ref;
  const sid = formattingCatalog(doc).styles.find((s) => s.name === NAME).id;
  formatParagraphs(doc, [ref], { styleId: sid });
  const at = doc.text(ref, 'final').indexOf('굵게');
  formatRange(doc, ref, { start: at, end: at + 2, char: { bold: true } });
  assert.equal(inspectFormatting(doc, ref).runs[0].char.font, '돋움');

  const r = formattingTransaction(doc, () => copyStyleDefinitionsFromSync(doc, src, { only: [NAME], replace: true }));
  assert.equal(r.replaced[0].paragraphs, 1, JSON.stringify(r.replaced));
  const f = inspectFormatting(doc, ref);
  assert.equal(f.paragraph.lineSpacing.value, 150, '문단 모양 = 원본 스타일');
  const plain = f.runs.find((x) => !x.char.bold); const bold = f.runs.find((x) => x.char.bold);
  assert.equal(plain.char.font, '돋움체'); assert.equal(plain.char.sizePt, 10);
  assert.ok(bold, '굵게 그대로'); assert.equal(bold.char.font, '돋움', '따로 준 모양의 글자는 손대지 않는다');
  const re = loadDoc(saveDoc(doc));
  const ref2 = re.paragraphs({ nested: false }).find((p) => p.text === '보도 본문 글 굵게').ref;
  assert.equal(inspectFormatting(re, ref2).paragraph.lineSpacing.value, 150, '저장·다시 읽어도 같다');
});

test('기관 서식 켬: styles 꼴 오류 글에 import:{attachment_id, resource, replace} · 꺼짐이면 종전 꼴', () => {
  setAgencySkill(true);
  try {
    const on = parseOps([{ op: 'styles', import: 'standard', attachment_id: 'a1', resource: 'agency/example.hwpx', apply_now: true }]);
    assert.equal(on.errors.length, 1);
    assert.match(on.errors[0].error, /import\?:'standard'\|\{attachment_id, resource\?:'agency\/example\.hwpx', replace\?:true\}/);
    const ok = parseOps([{ op: 'styles', import: { attachment_id: 'a1', resource: 'agency/example.hwpx', replace: true }, apply_now: true }]);
    assert.equal(ok.errors.length, 0, JSON.stringify(ok.errors));
    // read(view='guide', id='styles') 도 — round5 문체부 AI 는 이 안내를 먼저 읽었다
    const guideOn = opsGuide('styles');
    assert.match(guideOn, /replace\?:true/);
    assert.match(guideOn, /define 으로 새로 짓지 않고 묶음에서 들여온다/);
  } finally { setAgencySkill(false); }
  const off = parseOps([{ op: 'styles', import: 'standard', attachment_id: 'a1' }]);
  assert.equal(off.errors.length, 1);
  assert.doesNotMatch(off.errors[0].error, /replace\?:true/);
  assert.doesNotMatch(opsGuide('styles'), /replace\?:true|묶음에서 들여온다/, '꺼짐이면 종전 안내 그대로');
});
