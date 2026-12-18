// [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 기관 서식 학습 엔진의 결함(평가서 B5·B6·B7·B8·B9·B10·B11·B15)마다 시험지 하나.
// 모두 메모리에서 만든 문서(새 문서 틀 server/templates/blank.hwpx · 시험 자료 field_fill_seed.hwpx)로 엔진만 부른다 — 서버·실제 AI 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyEdits } from '../engine/doc.js';
import { formatRange, formattingCatalogReadOnly } from '../engine/formatting.js';
import { Section } from '../engine/section.js';
import { defineRoleStyles, markRoleParagraphs } from '../engine/agency/style-from.js';
import { pickSameLook } from '../engine/agency/same-look.js';
import { buildFrame } from '../engine/agency/frame.js';
import { extractTableLook } from '../engine/agency/table-look.js';
import { prepareSkeleton } from '../engine/agency/skeleton.js';
import { analyzeWritingSample } from '../engine/agency/profile.js';
import { checkInsertXml } from '../engine/agency/xml-insert.js';
import { agencyFieldSlot } from '../engine/agency/field-slots.js';
import { writeFieldParagraphs } from '../engine/agency/field-span.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { fixture, root } from './helpers/server.mjs';

const blankDoc = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const styleNames = (doc) => { const names = new Map(formattingCatalogReadOnly(doc).styles.map((s) => [String(s.id), s.name])); const sec = doc.sections[0];
  return sec.bodyParas.map((p) => names.get(/styleIDRef="([^"]*)"/.exec(sec.xml.slice(p.start, sec.xml.indexOf('>', p.start)))?.[1] ?? '0')); };

test('B8 역할 표본: 같은 번호로 시작해도 글자 크기가 다른 문단은 한 무리가 아니다 — 15pt 굵은 제목의 스타일은 15pt', () => {
  const doc = blankDoc();
  doc.insertFinalParagraphsAfter(0, 0, ['1. 사업 개요', '1. 첫째 본문 문장은 길게 이어지는 설명이다.', '1. 둘째 본문 문장도 길게 이어지는 설명이다.', '1. 셋째 본문 문장도 길게 이어진다.']);
  formatRange(doc, 's0/p1', { start: 0, end: doc.text('s0/p1').length, char: { sizePt: 15, bold: true } });
  const [title] = defineRoleStyles(doc, [{ name: '대제목', from: 's0/p1' }]);
  assert.equal(title.values.char.sizePt, 15, '대제목 스타일 = 예시 제목의 15pt(예전: 같은 번호의 11pt 본문이 섞여 11pt)');
  assert.deepEqual(title.peers, ['s0/p1'], '크기가 다른 11pt 본문은 표본에 넣지 않는다');
  // 굵기만 다른(크기·글꼴 같은) 같은 번호 문단은 예전처럼 한 무리 — 굵게는 강조 셈이 맡는다
  const same = blankDoc();
  same.insertFinalParagraphsAfter(0, 0, ['1. 굵은 첫 줄', '1. 보통 둘째 줄', '1. 보통 셋째 줄']);
  formatRange(same, 's0/p1', { start: 0, end: same.text('s0/p1').length, char: { bold: true } });
  assert.equal(defineRoleStyles(same, [{ name: '번호 줄', from: 's0/p1' }])[0].peers.length, 3);
});

test('B9 영역: 굵지 않아도 본문보다 큰 제목 셋이 되풀이하면 그 줄마다 영역을 자른다(굵은 제목 무리가 있으면 예전 그대로)', () => {
  const doc = blankDoc();
  const lines = ['계획 개요', '이 계획은 도시숲을 늘리는 일이다.', '세부 계획을 따로 적는 일이다.', '추진 방향', '관리 인력을 늘리는 일이다.', '예산을 나눠 쓰는 일이다.', '기대 효과', '숲이 늘어나는 일이다.', '시민이 쉬는 일이다.'];
  doc.insertFinalParagraphsAfter(0, 0, lines);
  const titles = ['s0/p1', 's0/p4', 's0/p7'];
  for (const ref of titles) formatRange(doc, ref, { start: 0, end: doc.text(ref).length, char: { sizePt: 16 } });
  const frame = buildFrame(doc);
  const heads = frame.regions.filter((r) => r.why === '맨 위 제목 꼴').map((r) => r.from);
  assert.deepEqual(heads, titles, JSON.stringify(frame.regions.map((r) => [r.from, r.why])));
  // 굵은 제목 무리가 있는 문서: 굵은 줄로만 자른다(굵지 않은 큰 줄은 그 안의 글)
  const mixed = blankDoc();
  mixed.insertFinalParagraphsAfter(0, 0, ['1. 첫 장', '큰 소제목', '본문 문장이 이어지는 일이다.', '2. 둘째 장', '큰 소제목 둘', '본문 문장이 또 이어지는 일이다.']);
  for (const ref of ['s0/p1', 's0/p4']) formatRange(mixed, ref, { start: 0, end: mixed.text(ref).length, char: { bold: true } });
  for (const ref of ['s0/p2', 's0/p5']) formatRange(mixed, ref, { start: 0, end: mixed.text(ref).length, char: { sizePt: 16 } });
  assert.deepEqual(buildFrame(mixed).regions.filter((r) => r.why === '맨 위 제목 꼴').map((r) => r.from), ['s0/p1', 's0/p4']);
});

test('B10 같은 꼴 역할: 첫 글뿐인 역할·peers 로 다 적은 역할은 후보가 하나 남아도 넓히지 않는다 — 못 가르면 알림', () => {
  const R = (name, ev) => ({ name, ev: { mark: '', kind: 'head', head: null, firstOnly: false, listed: false, ...ev } });
  const title = R('제목', { firstOnly: true }); const chapL = R('장 제목', { listed: true }); const body = R('본문', { kind: 'sentence' });
  // 예전: 'listed' 거르기 뒤 후보가 「제목」 하나 → 거르기가 멈춰 본문 문장이 「제목」
  const none = pickSameLook({ mark: '', kind: 'sentence', head: null }, [title, chapL]);
  assert.equal(none.role, undefined);
  assert.deepEqual(none.candidates, []);
  assert.deepEqual(none.excluded.map((r) => r.name), ['제목', '장 제목']);
  // 예전: 생김(head) 거르기 뒤 「제목」 하나만 남아 첫 글뿐인 역할 거르기가 건너뛰어졌다 — 이제는 그 역할을 먼저 빼고 남은 역할(생김은 무른 거르기)
  assert.equal(pickSameLook({ mark: '', kind: 'head', head: null }, [title, body]).role, body);
  // 영역 머리·생김은 예전처럼 무른 거르기(맞는 역할이 없으면 그대로 둔다)
  const chapH = R('장 제목', { head: true }); const bodyH = R('본문', { kind: 'sentence', head: false });
  assert.equal(pickSameLook({ mark: '', kind: 'head', head: false }, [chapH, bodyH]).role, bodyH);

  // 문서에서: 제목(문서 첫 글) · 장 제목(peers 로 적음)이 같은 꼴 — 적지 않은 본문 문장은 「제목」이 되지 않고 알림(why 'excluded')
  const doc = blankDoc();
  doc.insertFinalParagraphsAfter(0, 0, ['사업 계획', '추진 배경', '도시숲 면적은 해마다 조금씩 늘었다.', '관리 방향', '관리 인력을 늘리는 일이 필요하다.']);
  const roles = defineRoleStyles(doc, [{ name: '틀 제목', from: 's0/p1' }, { name: '틀 장 제목', from: 's0/p2', peers: ['s0/p4'] }]);
  const ambiguous = []; const decided = [];
  markRoleParagraphs(doc, roles, { ambiguous, decided });
  const names = styleNames(doc);
  assert.equal(names[1], '틀 제목'); assert.equal(names[2], '틀 장 제목'); assert.equal(names[4], '틀 장 제목');
  assert.notEqual(names[3], '틀 제목', '본문 문장이 첫 글뿐인 「제목」으로 넓혀지지 않는다');
  assert.notEqual(names[5], '틀 제목');
  assert.deepEqual(ambiguous.filter((x) => x.why === 'excluded').map((x) => x.ref), ['s0/p3', 's0/p5']);
});

/** 표: 0열 칸만 머리 칸(header="1") — rows = [['구분','값'],['가','1'],['나','2']] */
function leftHeadTable({ topRow = false } = {}) {
  const doc = blankDoc();
  doc.insertTableAfter(0, 0, { rows: [['구분', '값'], ['가', '1'], ['나', '2']], headerRows: 0 });
  doc.acceptAll();
  const sec = doc.sections[0];
  const edits = [];
  for (const m of sec.xml.matchAll(/<hp:tc\b[^>]*>/gu)) {
    const rest = sec.xml.slice(m.index);
    const addr = /<hp:cellAddr\b[^>]*colAddr="(\d+)"[^>]*rowAddr="(\d+)"/u.exec(rest);
    const head = addr && (addr[1] === '0' || (topRow && addr[2] === '0'));
    if (head) edits.push({ start: m.index, end: m.index + m[0].length, insert: m[0].replace(/\sheader="[^"]*"/u, ' header="1"') });
  }
  sec.load(applyEdits(sec.xml, edits));
  return doc;
}

test('B7 표 꼴: 머리행 = 줄의 칸이 모두 머리 칸인 줄 — 왼쪽 머리 열 표도 저장된다', () => {
  const left = leftHeadTable();
  const key = left.tables()[0].key;
  const look = extractTableLook(left, key, {});   // 예전: 모든 줄이 머리행 → 본문 줄 없음(TABLE_LOOK)
  assert.equal(look.kind, 'grid');
  assert.equal(look.header_rows, 1, '머리행 표시가 줄째가 아니면 grid 기본 머리행 1');
  assert.ok(look.body?.cells?.length === 2);
  // 맨 위 줄도 모두 머리 칸이면 그 한 줄만 머리행
  const both = leftHeadTable({ topRow: true });
  assert.equal(extractTableLook(both, both.tables()[0].key, {}).header_rows, 1);
});

/** 뼈대: s0/p0(구역 설정) · 표 하나(칸 문단 '{{목차}}' · 가 · 나 · 다 · 라) */
function slotSkeleton() {
  const doc = blankDoc();
  doc.insertTableAfter(0, 0, { rows: [['목차']] });
  doc.editTable('s0/p1#t0', [{ op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: ['{{목차}}', '가 항목', '나 항목', '다 항목', '라 항목'].map((text) => ({ text })) }]);
  return saveDoc(doc);
}
const withSlots = (bytes) => { const d = loadDoc(bytes); d.agencySlots = { names: new Set(['목차']), refs: new Map([['s0/p1/n0', '목차']]) }; return d; };

test('B15① 뼈대에 등록한 자리가 있어도 fill 이 비운 줄을 알리고 drop_emptied_lines 로 지운다', () => {
  const bytes = slotSkeleton();
  const fill = [{ find: '다 항목', with: '' }, { find: '라 항목', with: '' }];
  const kept = withSlots(bytes);
  const a = prepareSkeleton(kept, { name: '목차', fill });
  assert.deepEqual(a.emptied, { left: ['s0/p1/n3', 's0/p1/n4'], removed: 0 }, '예전: 자리 길이 먼저 돌아가 emptied 가 늘 비었다');
  assert.ok(!kept.sections[0].xml.includes('coworkHadText'), '임시 표지는 남기지 않는다');
  const dropped = withSlots(bytes);
  const b = prepareSkeleton(dropped, { name: '목차', fill, drop_emptied_lines: true });
  assert.deepEqual(b.emptied, { left: [], removed: 2 });
  assert.deepEqual(dropped.tables()[0].cells[0].refs.length, 3);
  // 바꾼 줄만 있으면 알림 없음 · 채우지 않은 자리는 예전처럼 ○○○
  const c = prepareSkeleton(withSlots(bytes), { name: '목차', fill: [{ find: '가 항목', with: '새 가' }] });
  assert.deepEqual(c.emptied, { left: [], removed: 0 });
  assert.deepEqual(c.unfilled, ['목차']);
});

test('B15② 글로 친 숫자 글머리는 세 자리까지 — 날짜 줄 「2027. 1. 15.」은 「1.」 글머리로 세지 않는다', () => {
  const doc = blankDoc();
  doc.insertFinalParagraphsAfter(0, 0, ['2027. 1. 15.', '2027. 2. 3. 공고', '1. 추진 배경', '2. 세부 내용', '(2027) 연도 줄', '(1) 첫 항목']);
  const refs = doc.sections[0].bodyParas.slice(1).map((p) => p.ref);
  const starts = analyzeWritingSample(doc, refs, { slotRefs: new Set() }).conventions.literal_start.items;
  const count = (v) => starts.find((x) => x.value === v)?.count ?? 0;
  assert.equal(count('1.'), 2, JSON.stringify(starts));
  assert.equal(count('(1)'), 1, JSON.stringify(starts));
});

test('B11 insert_document {xml}: 맨 & · 홑따옴표 번호 · 속성 붙은 닫는 태그는 자리와 받은 값을 실은 오류', () => {
  const src = blankDoc();
  const para = (inner, open = '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">') => `${open}<hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`;
  assert.throws(() => checkInsertXml(src, para('<hp:t>R&D 사업</hp:t>')), (e) => e.code === 'BAD_XML' && /&amp;/u.test(e.message) && /R&D/u.test(e.message) && /번째 문단 근처/u.test(e.message));
  assert.throws(() => checkInsertXml(src, para('<hp:t>글</hp:t>', "<hp:p id='0' paraPrIDRef='99999' styleIDRef='0'>")), (e) => e.code === 'BAD_XML' && /paraPrIDRef 99999/u.test(e.message));
  assert.throws(() => checkInsertXml(src, para('<hp:t>글</hp:t id="1">')), (e) => e.code === 'BAD_XML' && /닫는 태그 꼴/u.test(e.message) && /hp:t id/u.test(e.message));
  assert.throws(() => checkInsertXml(src, para('<hp:t>글</hp:t/>')), (e) => e.code === 'BAD_XML');
  // 정상 엔티티·홑따옴표의 있는 번호·닫는 태그 안 빈칸은 받는다
  const ok = checkInsertXml(src, para("<hp:t>R&amp;D &lt;1&gt; &quot;가&quot; &apos;나&apos; &#65; &#x41;</hp:t >", "<hp:p id='0' paraPrIDRef='0' styleIDRef='0'>"));
  assert.equal(ok.paragraphs, 1);
});

test('B6 여러 문단 누름틀: keepParagraphs 인데 줄이 문단보다 많아도 멈추지 않는다(원래 문단 수 안의 줄은 그대로)', () => {
  const doc = loadDoc(fs.readFileSync(fixture('field_fill_seed.hwpx')));
  doc.insertFinalParagraphsAfter(0, 2, ['원본 필드 둘째 문단', '원본 필드 끝 문단', '원본 밖 꼬리 문단']);
  const sec = doc.sections[0];
  const end = Section.fieldCtrls(sec.bodyParas[2]).find((a) => a.innerAttrs.get('beginIDRef') === '3');
  const last = sec.bodyParas[4];
  sec.load(applyEdits(sec.xml, [{ start: end.start, end: end.end, insert: '' }, { pos: sec.tokens[last.runs.at(-1).closeTok].start, insert: sec.xml.slice(end.start, end.end) + '<hp:t> 필드 바깥</hp:t>' }]));
  const at = 's0/p2#c1';
  const slot = agencyFieldSlot(doc, at);
  assert.equal(slot.paragraphs.length, 3);
  writeFieldParagraphs(slot.sec, slot.paragraphs, slot.begin, slot.end, '하나\n둘\n셋\n넷', { keepParagraphs: true });   // 예전: TypeError(paragraphs[3])
  assert.equal(agencyFieldSlot(doc, at).field.value, '하나\n둘\n셋\n넷');
  assert.equal(doc.text('s0/p5'), '넷 필드 바깥');
  assert.ok(loadDoc(saveDoc(doc)).sections[0].bodyParas.length >= 7, '저장해 다시 열 수 있다');
});

test('B5 문서 틀 fill: 줄바꿈이 든 다중 모양 문단에서 자리를 못 집은 조각만 건너뛰고 뒤 조각은 남긴다 — 틀 notes 에 알림', () => {
  const doc = blankDoc();
  doc.insertFinalParagraphsAfter(0, 0, ['본문 첫 줄', '가가가\n나 가가', '끝 문단']);
  formatRange(doc, 's0/p2', { start: 0, end: 1, char: { bold: true } });
  const frame = buildFrame(doc);
  const fill = frame.regions.flatMap((r) => r.ops).filter((o) => o.op === 'insert_document').flatMap((o) => o.fill || []).filter((f) => f.at === 's0/p2');
  assert.deepEqual(fill.map((f) => f.find), ['가', '나 가가'], '예전: 「가가」에서 멈춰 다음 줄 「나 가가」가 빠졌다');
  assert.ok(frame.notes.some((n) => /자리를 집지 못한 조각 1개: s0\/p2 「가가」/u.test(n)), frame.notes.join('\n'));
  // 겹침이 없는 문단은 알림 없음
  const plain = blankDoc();
  plain.insertFinalParagraphsAfter(0, 0, ['본문', '첫 줄\n둘째 줄', '끝']);
  formatRange(plain, 's0/p2', { start: 0, end: 1, char: { bold: true } });
  assert.ok(!buildFrame(plain).notes.some((n) => /자리를 집지 못한/u.test(n)));
});
