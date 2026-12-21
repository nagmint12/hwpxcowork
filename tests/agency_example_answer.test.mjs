// [hwpx-cowork] 2026-12-19 L1 2차 — 문서 틀의 예시 답변을 그대로 내면 예시가 다시 지어져야 한다(L2 엔진 평가가 찾은 갈래). 합성 문서만(실제 기관 문서 아님).
//  N6 빈 문단을 직접 든 insert(예시 답변)에 서버가 역할 근거로 빈 문단·쪽 나눔을 더하지 않는다 — 글만 쓴 insert 는 예전대로 더한다
//  N4 글 조각의 언어별 글꼴(한글 밖)이 역할 스타일과 다른 문단은 예시 문단을 그대로 옮기는 op 로 적는다
//  N7 구역 보이기 값(hideFirstEmptyLine 등)도 예시 것을 옮긴다
//  영역 표지 — 예시 답변의 영역 첫 op 에 region, 빈 문서의 첫 내용 op 가 그 표지를 달면 서버가 그 앞에 그 영역 시작의 쪽 설정(page_default)을 낸다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { defineStyle, formatParagraphs } from '../engine/formatting.js';
import { editPageLayout, elements } from '../engine/page-layout.js';
import { insertCode, listCodes } from '../engine/codes.js';
import { buildFrame } from '../engine/agency/frame.js';
import { spacingExpectations } from '../server/agency-writing.js';
import { layoutWritingOps } from '../server/agency-spacing.js';
import { parseOps, prepareOps } from '../server/mcp2/ops.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const none = { observations: 0, distinct: 0, items: [] };
/** 역할 하나의 근거 — 앞 빈 문단 1개(모두 같음) */
function sampleBefore(n, style) {
  return { example: 1, spacing: { new_page: none, blank_before: { observations: n, distinct: 1, items: [{ value: 1, count: n, from: 's0/p1' }] }, blank_after: none,
    blank_before_shape: { observations: n, distinct: 1, items: [{ value: { size_pt: 8, line_spacing: { type: 'PERCENT', value: 150 } }, count: n, from: 's0/p1' }] }, blank_after_shape: none,
    number_spacing: none, letter_spread: none, style: { observations: n, distinct: 1, items: [{ value: style, count: n, from: 's0/p1' }] } } };
}

test('N6 빈 문단을 직접 든 insert 에는 역할 근거로 빈 문단을 더하지 않는다 — 글만 쓴 insert 는 더한다', () => {
  const doc = blank();
  defineStyle(doc, { name: '항목꼴', baseStyle: '바탕글' });
  const exp = spacingExpectations([sampleBefore(12, '항목꼴')]);
  const check = { roleOf: (s) => (s === '항목꼴' ? { name: '□ 항목', exp } : null) };
  // 예시 답변 꼴: 예시에서는 둘째 □ 앞에 빈 줄이 없다(근거 12/12 는 표본만 센 것) — 빈 문단을 직접 들었다
  const answer = [{ name: 'insert', index: 0, op: { op: 'insert', after: 's0/p0', paragraphs: [{ text: '□ 첫째', style: '항목꼴' }, { text: '' }, { text: '○ 설명' }, { text: '□ 둘째', style: '항목꼴' }] } }];
  layoutWritingOps(doc, answer, { plans: new Map(), check });
  assert.deepEqual(answer[0].op.paragraphs.map((p) => p.text), ['□ 첫째', '', '○ 설명', '□ 둘째'], '예시 답변 그대로');
  // 예시 답변의 op 표지(region — 문서 틀이 단다)가 있으면 빈 문단이 없어도 그대로(예시에 빈 문단이 없는 자리)
  const marked = [{ name: 'insert', index: 0, region: { n: 3 }, op: { op: 'insert', after: 's0/p0', paragraphs: [{ text: '○ 설명' }, { text: '□ 둘째', style: '항목꼴' }] } }];
  layoutWritingOps(doc, marked, { plans: new Map(), check });
  assert.deepEqual(marked[0].op.paragraphs.map((p) => p.text), ['○ 설명', '□ 둘째'], '표지 있는 예시 답변 op 는 그대로');
  // 글만 쓴 insert(새로 쓴 글) — 예전대로 앞 빈 문단을 더한다
  const fresh = [{ name: 'insert', index: 0, op: { op: 'insert', after: 's0/p0', paragraphs: [{ text: '○ 설명' }, { text: '□ 둘째', style: '항목꼴' }] } }];
  layoutWritingOps(doc, fresh, { plans: new Map(), check });
  assert.deepEqual(fresh[0].op.paragraphs.map((p) => p.text), ['○ 설명', '', '□ 둘째'], '글만 쓴 insert 는 근거대로 더한다');
});

test('N4 언어별 글꼴이 역할 스타일과 다른 글 문단은 예시 문단을 옮기는 op 로 적는다', () => {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, ['□ 같은 글꼴 Latin', '□ 다른 영문 글꼴 Latin']);
  if (doc.changes().length) doc.acceptAll();
  const st = defineStyle(doc, { name: '항목', baseStyle: '바탕글', format: { char: { font: '함초롬바탕' } } });
  formatParagraphs(doc, ['s0/p1', 's0/p2'], { styleId: st.id });
  // 둘째 문단만 글자 모양의 영문 칸 글꼴을 바꾼다(한글 칸은 그대로)
  const sec = doc.sections[0]; const p2 = sec.bodyParas[2];
  const cp = /charPrIDRef="(\d+)"/.exec(sec.xml.slice(p2.start, p2.end))[1];
  const xml = doc.header.block('charPr', cp);
  const fontId = /<hh:fontRef\b[^>]*\blatin="(\d+)"/.exec(xml)[1];
  const other = [...doc.header.xml.matchAll(/<hh:fontface lang="LATIN"[\s\S]*?<\/hh:fontface>/g)][0]?.[0] || '';
  const alt = [...other.matchAll(/<hh:font id="(\d+)"/g)].map((m) => m[1]).find((id) => id !== fontId);
  assert.ok(alt, '시험지: 다른 영문 글꼴');
  const maxId = Math.max(...[...doc.header.xml.matchAll(/<hh:charPr id="(\d+)"/g)].map((m) => Number(m[1])));
  const nextXml = xml.replace(/(<hh:charPr id=")\d+/, `$1${maxId + 1}`).replace(/(<hh:fontRef\b[^>]*\blatin=")\d+/, `$1${alt}`);
  doc.header.xml = doc.header.xml.replace(/(<hh:charProperties itemCnt=")(\d+)("[^>]*>)/, (m, a, n, b) => `${a}${Number(n) + 1}${b}`).replace('</hh:charProperties>', `${nextXml}</hh:charProperties>`);
  sec.load(sec.xml.slice(0, p2.start) + sec.xml.slice(p2.start, p2.end).replace(/charPrIDRef="\d+"/g, `charPrIDRef="${maxId + 1}"`) + sec.xml.slice(p2.end));
  const ex = loadDoc(saveDoc(doc));
  const frame = buildFrame(ex, { roles: [{ name: '항목' }], regions: [{ from: 's0/p0', name: '전체' }] });
  const ops = frame.regions[0].ops;
  const ins = ops.filter((o) => o.op === 'insert').flatMap((o) => o.paragraphs.map((p) => p.text));
  assert.ok(ins.includes('□ 같은 글꼴 Latin'), '언어별 글꼴이 같은 문단은 역할 스타일 글 넣기');
  assert.ok(!ins.includes('□ 다른 영문 글꼴 Latin'), '영문 칸 글꼴이 다른 문단은 글 넣기로 적지 않는다');
  assert.ok(ops.some((o) => o.op === 'insert_document' && o.from === 's0/p2'), '예시 문단을 옮기는 op');
  assert.match(frame.notes.join(' '), /언어별 글꼴\(영문·한자 등\)이 역할 스타일과 다른 글 문단 1개/);
});

/** 합성 예시: 구역 첫 문단 = 머리말 「머리 하나」·쪽 번호, 구역 보이기 hideFirstEmptyLine=1, s0/p3 부터 둘째 영역(글 문단) */
function example() {
  let doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, ['표지 제목', '표지 둘째', '둘째 영역 첫 글', '둘째 영역 둘째 글']);
  if (doc.changes().length) doc.acceptAll();
  insertCode(doc, 's0/p0', { kind: 'header', apply_to: 'BOTH', text: '머리 하나' });
  insertCode(doc, 's0/p0', { kind: 'page_number', position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' });
  editPageLayout(doc, [{ op: 'paper', section: 0, width_mm: 182, height_mm: 257, margins: { left: 25, right: 25 } }]);
  const sec = doc.sections[0];
  sec.load(sec.xml.replace(/(<hp:visibility\b[^>]*\bhideFirstEmptyLine=")\d(")/, '$11$2'));
  return loadDoc(saveDoc(doc));
}
const visibilityOf = (doc) => elements(doc.sections[0].xml, 'hp:visibility')[0]?.attrs || {};

test('영역 표지: 예시 답변의 영역 첫 op 에 region — 빈 문서의 첫 내용 op 가 그 표지를 달면 서버가 page_default 를 그 앞에 낸다', () => {
  const doc = blank();
  const parsed = parseOps([
    { op: 'styles', import: { attachment_id: 'a1', resource: 'agency/example.hwpx' }, apply_now: true },
    { op: 'insert', after: 's0/p0', paragraphs: [{ text: '둘째 영역 첫 글' }], region: { n: 2, at: 's0/p3', attachment_id: 'a1' } },
  ]);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.ok[1].region, { n: 2, at: 's0/p3', attachment_id: 'a1' }, '표지는 op 꼴 검사 앞에 떼어 둔다');
  assert.equal(parsed.ok[1].op.region, undefined);
  const prep = prepareOps(doc, parsed.ok);
  const first = prep.steps.find((s) => s.kind === 'solo_layout');
  assert.deepEqual(first?.ops?.[0], { op: 'page_default', section: 0, attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p3', region: 2 });
  assert.ok(prep.steps.indexOf(first) < prep.steps.findIndex((s) => s.kind === 'proposals'), '쪽 설정 제안이 글 넣기보다 먼저');
  // 끄기 · 첫 영역(s0/p0) · 쓴 문서에는 내지 않는다 · 모델이 page_default 를 직접 내면 모르는 op
  const off = prepareOps(doc, parseOps([{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '글' }], region: { n: 2, at: 's0/p3', attachment_id: 'a1', page_setup: false } }]).ok);
  assert.ok(!off.steps.some((s) => s.kind === 'solo_layout'));
  const lead = prepareOps(doc, parseOps([{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '글' }], region: { n: 1, at: 's0/p0', attachment_id: 'a1' } }]).ok);
  assert.ok(!lead.steps.some((s) => s.kind === 'solo_layout'));
  const written = blank(); written.insertFinalParagraphsAfter(0, 0, ['쓴 글']); written.acceptAll?.();
  const w = prepareOps(written, parseOps([{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '글' }], region: { n: 2, at: 's0/p3', attachment_id: 'a1' } }]).ok);
  assert.ok(!w.steps.some((s) => s.kind === 'solo_layout'), '빈 문서가 아니면 내지 않는다');
  assert.match(JSON.stringify(parseOps([{ op: 'page_default', attachment_id: 'a1', from: 's0/p3' }]).errors), /모르는 op/);
});

test('page_default(엔진): 그 영역 시작에 유효한 용지·여백·보이기·머리말·쪽 번호를 빈 문서에 세운다 — 문서에 내용이 있으면 건너뛴다 · N7 보이기 값', () => {
  const ex = example();
  const documentOf = (aid, ref, o) => (o?.readOnly ? ex : loadDoc(saveDoc(ex)));
  const doc = blank();
  const r = editPageLayout(doc, [{ op: 'page_default', section: 0, attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p3', region: 2 }], { documentOf, agencySkill: true });
  const codes = listCodes(doc).filter((c) => ['header', 'page_number'].includes(c.kind)).map((c) => `${c.ref} ${c.kind}${c.text ? ' ' + c.text.trim() : ''}`);
  assert.deepEqual(codes.sort(), ['s0/p0 header 머리 하나', 's0/p0 page_number']);
  const pr = elements(doc.sections[0].xml, 'hp:pagePr')[0].attrs; const exPr = elements(ex.sections[0].xml, 'hp:pagePr')[0].attrs;
  assert.equal(pr.width, exPr.width); assert.equal(pr.height, exPr.height);
  assert.equal(visibilityOf(doc).hideFirstEmptyLine, '1', 'N7 구역 보이기 값');
  assert.match(r.labels[0], /영역 2 시작\(예시 s0\/p3\)의 쪽 설정을 세움: 용지·여백 · 머리말\(양 쪽\) 「머리 하나」 · 쪽 번호 위치\(아래 가운데\)/);
  // 이미 내용이 있으면 건너뛴다
  const busy = blank(); busy.insertFinalParagraphsAfter(0, 0, ['쓴 글']); busy.acceptAll?.();
  const r2 = editPageLayout(busy, [{ op: 'page_default', section: 0, attachment_id: 'a1', from: 's0/p3', region: 2 }], { documentOf, agencySkill: true });
  assert.match(r2.labels[0], /세우지 않았다 — 문서에 이미 내용이 있다/);
  assert.equal(listCodes(busy).filter((c) => c.kind === 'header').length, 0);
});

test('N7 new_section 도 구역 보이기 값(hideFirstEmptyLine)을 예시에서 옮긴다', () => {
  const ex = example();
  const documentOf = (aid, ref, o) => (o?.readOnly ? ex : loadDoc(saveDoc(ex)));
  const doc = blank();
  editPageLayout(doc, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p0', to: 's0/p2', new_section: true }], { documentOf, agencySkill: true });
  assert.equal(visibilityOf(doc).hideFirstEmptyLine, '1');
});

// ── N1·N2·N5 (2026-12-19 L1 2차) ──
import { applyEdits } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { agencyFieldSlot, fillAgencyFieldSlots } from '../engine/agency/field-slots.js';
import { detachSectionDefinition } from '../engine/agency/snippet.js';
import { fixture } from './helpers/server.mjs';

/** field_fill_seed 의 누름틀(s0/p2#c1, id 3)을 s0/p2 ~ s0/p4 에 걸치게: 첫 줄 = '{{본문}}', 나머지 두 줄 = 빈 줄(역할 스타일을 입힌 틀 줄 꼴) */
function spanningMarker() {
  const doc = loadDoc(fs.readFileSync(fixture('field_fill_seed.hwpx')));
  doc.insertFinalParagraphsAfter(0, 2, ['', '', '밖 문단']);
  if (doc.changes().length) doc.acceptAll();
  const sec = doc.sections[0];
  const end = Section.fieldCtrls(sec.bodyParas[2]).find((a) => a.innerAttrs.get('beginIDRef') === '3');
  const last = sec.bodyParas[4];
  sec.load(applyEdits(sec.xml, [{ start: end.start, end: end.end, insert: '' }, { pos: sec.tokens[last.runs.at(-1).closeTok].start, insert: sec.xml.slice(end.start, end.end) }]));
  const slot = agencyFieldSlot(doc, 's0/p2#c1');
  fillAgencyFieldSlots(doc, [{ ...slot, with: '{{본문}}\n\n' }], { keepParagraphs: false });
  return doc;
}

test('N1 여러 문단 누름틀의 자리 표시를 그대로 둔 채움(with = 첫 줄 글)은 빈 틀 줄을 접지 않는다 — 새 글로 바꾸면 예전대로 쓴다', () => {
  const doc = spanningMarker();
  const before = agencyFieldSlot(doc, 's0/p2#c1');
  assert.equal(before.field.value, '{{본문}}\n\n');
  assert.equal(before.paragraphs.length, 3);
  fillAgencyFieldSlots(doc, [{ ...before, with: '{{본문}}' }]);
  const same = agencyFieldSlot(doc, 's0/p2#c1');
  assert.equal(same.paragraphs.length, 3, '틀 줄 셋 그대로');
  assert.equal(same.field.value, '{{본문}}\n\n');
  fillAgencyFieldSlots(doc, [{ ...same, with: '새 본문' }]);
  assert.equal(agencyFieldSlot(doc, 's0/p2#c1').field.value, '새 본문', '다른 글이면 예전대로 그 글로');
});

test('N2 등록한 여러 문단 누름틀 안의 영역 경계는 누름틀 뒤로 옮기고 그 문단들은 한 범위 넣기 — 누름틀이 남는다', () => {
  const doc = spanningMarker();
  doc.agencySlots = { names: new Set(['본문']), refs: new Map(), fields: new Map([['s0/p2#c1', '본문']]) };
  const frame = buildFrame(doc, { roles: [], regions: [{ from: 's0/p0', name: '머리' }, { from: 's0/p3', name: '본문 가운데' }, { from: 's0/p5', name: '끝' }] });
  assert.match(frame.notes.join(' '), /여러 문단에 걸친 누름틀 안에 있던 영역 경계 1곳을 그 누름틀 뒤로 옮겼다\(s0\/p3→s0\/p5\)/);
  const ranges = frame.regions.flatMap((r) => r.ops).filter((o) => o.op === 'insert_document').map((o) => `${o.from}~${o.to}`);
  assert.ok(ranges.some((r) => r === 's0/p0~s0/p4' || /~s0\/p4$/.test(r) && !/^s0\/p3/.test(r)), `누름틀 s0/p2~p4 가 한 범위: ${ranges}`);
  assert.ok(!frame.regions.some((r) => r.from === 's0/p3'), '누름틀 안에서 시작하는 영역 없음');
});

test('N5 구역 정의를 뗀 첫 문단에 빈 run 을 남기지 않는다(빈 줄 글자 모양 = 예시의 개체 run)', () => {
  const xml = '<hp:p id="0" paraPrIDRef="1" styleIDRef="0"><hp:run charPrIDRef="7"><hp:secPr id=""><hp:grid/></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" colCount="1"/></hp:ctrl></hp:run><hp:run charPrIDRef="46"><hp:t>개체 자리</hp:t></hp:run></hp:p>';
  const out = detachSectionDefinition(xml);
  assert.doesNotMatch(out, /secPr|colPr/);
  assert.doesNotMatch(out, /<hp:run charPrIDRef="7">/, '빈 run 을 뺀다');
  assert.match(out, /<hp:run charPrIDRef="46"><hp:t>개체 자리<\/hp:t><\/hp:run>/);
  const only = '<hp:p id="0" paraPrIDRef="1" styleIDRef="0"><hp:run charPrIDRef="7"><hp:secPr id=""><hp:grid/></hp:secPr></hp:run></hp:p>';
  assert.match(detachSectionDefinition(only), /<hp:run charPrIDRef="7"/, 'run 이 하나뿐이면 남긴다(빈 문단의 글자 모양)');
});

test('역할 스타일을 입힌 예시(학습 12-14~)에서 역할 스타일이 없는 글 문단은 꼴로 역할을 짐작하지 않고 예시 문단을 옮긴다', () => {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, ['□ 첫째 항목', '□ 둘째 항목', '□ 셋째 항목', '□ 역할 밖 같은 꼴']);
  if (doc.changes().length) doc.acceptAll();
  const st = defineStyle(doc, { name: '항목', baseStyle: '바탕글' });
  formatParagraphs(doc, ['s0/p1', 's0/p2', 's0/p3'], { styleId: st.id });
  const ex = loadDoc(saveDoc(doc));
  const frame = buildFrame(ex, { roles: [{ name: '항목' }], regions: [{ from: 's0/p0', name: '전체' }] });
  const ops = frame.regions[0].ops;
  const texts = ops.filter((o) => o.op === 'insert').flatMap((o) => o.paragraphs.map((p) => `${p.style}:${p.text}`));
  assert.ok(texts.includes('항목:□ 첫째 항목'));
  assert.ok(!texts.some((t) => t.endsWith('역할 밖 같은 꼴')), `역할 밖 문단은 글 넣기로 적지 않는다: ${texts}`);
  assert.ok(ops.some((o) => o.op === 'insert_document' && o.from === 's0/p4'));
});

test('N5 표 칸 안 문단의 빈 run 은 그대로(그 빈 줄의 글자 모양)', () => {
  const xml = '<hp:p id="0" paraPrIDRef="1" styleIDRef="0"><hp:run charPrIDRef="7"><hp:secPr id=""><hp:grid/></hp:secPr></hp:run><hp:run charPrIDRef="46"><hp:tbl id="1" rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList><hp:p id="0" paraPrIDRef="2" styleIDRef="0"><hp:run charPrIDRef="99"/></hp:p></hp:subList></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>';
  const out = detachSectionDefinition(xml);
  assert.match(out, /<hp:run charPrIDRef="99"\/>/, '칸 안 빈 run 은 남긴다');
  assert.doesNotMatch(out, /<hp:run charPrIDRef="7">/, '첫 문단 바로 아래 빈 run 은 뺀다');
});

test('누름틀이 든 문단의 예시 답변 fill: 자리 표시는 자리 줄, 바꾸기 줄은 자리 밖 글만(자리까지 덮지 않는다)', () => {
  const doc = loadDoc(fs.readFileSync(fixture('field_fill_seed.hwpx')));
  const slot = agencyFieldSlot(doc, 's0/p2#c1');
  fillAgencyFieldSlots(doc, [{ ...slot, with: '{{기관}}' }]);
  const text = doc.text('s0/p2');
  assert.ok(text.includes('{{기관}}') && text.replace('{{기관}}', '').trim(), `시험지: 자리 밖 글도 있는 문단 — ${text}`);
  const frame = buildFrame(loadDoc(saveDoc(doc)), { roles: [], regions: [{ from: 's0/p0', name: '전체' }] });
  const fill = frame.regions[0].ops.flatMap((o) => o.fill || []);
  assert.ok(fill.some((f) => f.find === '{{기관}}' && f.with === '{{기관}}' && !f.op), '자리 줄');
  const p2 = fill.filter((f) => f.at === 's0/p2');
  assert.ok(p2.length > 0, '자리 밖 글의 바꾸기 줄');
  assert.ok(p2.every((f) => !f.whole && !String(f.find).includes('{{')), `자리를 덮는 바꾸기 줄이 없다: ${JSON.stringify(p2)}`);
});
