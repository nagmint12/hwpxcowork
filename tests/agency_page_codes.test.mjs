// [hwpx-cowork] 2026-12-19 L1 — 기관 서식 예시 범위 넣기의 조판 부호(머리말·꼬리말·쪽 번호 위치·감추기·새 번호). 사용자 지시: 한/글 문서는 머리말·꼬리말·쪽 번호
// 시작이 쪽 구간마다 다를 수 있다(1~5쪽 머리말과 6~10쪽 머리말이 다름) — 그런 구간은 영역으로 나눠 다룬다.
// 규칙: 범위 안의 부호는 제자리에 그대로 옮긴다 · 범위 밖의 부호는 끌어오지 않는다 · new_section·page_setup 은 그 범위(구역) 시작에 유효한 쪽 설정만 세운다.
// 합성 예시(실제 기관 문서 아님): 표지(구역 첫 문단에 머리말·쪽 번호·새 번호 + 표지 표의 칸 둘에 감추기 둘) → 본문 → 머리말이 바뀌는 2부 → 홀수 쪽 꼬리말이 생기는 3부
// → 새 구역(부록 — 다른 꼴의 쪽 번호 + 새 번호). 예전 엔진(startPart 가 예시 구역 전체의 머리말·꼬리말을 첫 문단에 모음 · 감추기 첫 하나만 · 구역 첫 문단의 새 번호를 걷음)에서는
// 아래 ①②③⑤ 가 실패한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { editPageLayout } from '../engine/page-layout.js';
import { insertCode, listCodes } from '../engine/codes.js';
import { frameLines, buildFrame, frameOpsFor } from '../engine/agency/frame.js';
import { Section } from '../engine/section.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));

/** 구역 0 의 p1(표 문단)을 p0(구역 정의 문단) 안으로 합친다 — 표지 표가 구역 첫 문단에 든 꼴(실제 기관 서식에 흔하다) */
function tableIntoFirst(doc) {
  const sec = doc.sections[0]; const p0 = sec.bodyParas[0]; const p1 = sec.bodyParas[1];
  const strip = (x) => x.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '');
  const x0 = strip(sec.xml.slice(p0.start, p0.end)); const x1 = strip(sec.xml.slice(p1.start, p1.end));
  const merged = x0.slice(0, x0.lastIndexOf('</hp:p>')) + x1.slice(x1.indexOf('>') + 1, x1.lastIndexOf('</hp:p>')) + '</hp:p>';
  sec.load(sec.xml.slice(0, p0.start) + merged + sec.xml.slice(p1.end));
  return loadDoc(saveDoc(doc));
}

function makeExample() {
  let doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, ['본문 하나', '본문 둘', '2부', '2부 본문', '3부', '3부 본문', '부록', '부록 본문']);
  doc.insertTableAfter(0, 0, { rows: [['표지 제목', '가', '나']], headerRows: 0 });
  if (doc.changes().length) doc.acceptAll();
  doc = tableIntoFirst(doc);
  // 구역 첫 문단: 머리말 「머리 하나」 · 쪽 번호(아래 가운데) · 새 번호 1, 표지 표 칸 n1 = 머리말 감추기, n2 = 쪽 번호 감추기
  insertCode(doc, 's0/p0', { kind: 'header', apply_to: 'BOTH', text: '머리 하나' });
  insertCode(doc, 's0/p0', { kind: 'page_number', position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' });
  insertCode(doc, 's0/p0', { kind: 'new_number', num: 1, num_type: 'PAGE' });
  insertCode(doc, 's0/p0/n1', { kind: 'page_hiding', hide: ['header'] });
  insertCode(doc, 's0/p0/n2', { kind: 'page_hiding', hide: ['page_number'] });
  insertCode(doc, 's0/p3', { kind: 'header', apply_to: 'BOTH', text: '머리 둘' });        // 2부부터 머리말이 바뀐다
  insertCode(doc, 's0/p5', { kind: 'footer', apply_to: 'ODD', text: '꼬리 홀' });        // 3부부터 홀수 쪽 꼬리말(구역 가운데에만 있는 꼬리말)
  editPageLayout(doc, [{ op: 'split_section', before_ref: 's0/p7' }]);                 // 부록 = 새 구역
  insertCode(doc, 's1/p1', { kind: 'page_number', position: 'BOTTOM_RIGHT', format: 'DIGIT', side_char: '' });
  insertCode(doc, 's1/p1', { kind: 'new_number', num: 1, num_type: 'PAGE' });
  return loadDoc(saveDoc(doc));
}
const REGIONS = [{ from: 's0/p0', name: '표지' }, { from: 's0/p1', name: '본문' }, { from: 's0/p3', name: '2부' }, { from: 's0/p5', name: '3부', optional: true }];

/** 쪽 관련 부호 목록 — '본문 줄 차례(메모만 든 빈 문단은 뺀다) + 칸 안 주소 + 종류·값' */
function codesOf(doc) {
  const row = new Map(); let n = 0;
  for (const sec of doc.sections) for (const p of sec.bodyParas) {
    if (!Section.visibleParagraph(p)) continue;
    const memo = p.anchors.some((a) => a.inner === 'hp:fieldBegin') && !Section.text(p, 'final').trim() && !p.anchors.some((a) => Section.isObject(a));
    row.set(p.ref, memo ? 'memo' : n++);
  }
  const KINDS = new Set(['header', 'footer', 'page_hiding', 'page_number', 'new_number', 'page_start']);
  return listCodes(doc).filter((c) => KINDS.has(c.kind)).map((c) => {
    const top = /^s\d+\/p\d+/.exec(c.ref)[0];
    const v = c.kind === 'header' || c.kind === 'footer' ? `${c.props.apply_to}「${String(c.text || '').trim()}」` : c.kind === 'page_hiding' ? c.props.hide.join('+') : c.kind === 'page_number' ? c.props.position : c.kind === 'new_number' ? `${c.props.num}` : '';
    return `${row.get(top)}${c.ref.slice(top.length)} ${c.kind}:${v}`;
  }).sort();
}
const exampleDoc = makeExample();
const documentOf = (aid, ref, o) => (o?.readOnly ? exampleDoc : loadDoc(saveDoc(exampleDoc)));
const run = (doc, ops) => editPageLayout(doc, frameOpsFor(ops, { attachmentId: 'a1', after: 's0/p0' }), { documentOf, agencySkill: true });

test('예시 문서: 부호가 쪽 구간마다 놓였다(시험지 확인)', () => {
  assert.deepEqual(codesOf(exampleDoc), [
    '0 header:BOTH「머리 하나」', '0 new_number:1', '0 page_number:BOTTOM_CENTER', '0/n1 page_hiding:header', '0/n2 page_hiding:page_number',
    '3 header:BOTH「머리 둘」', '5 footer:ODD「꼬리 홀」', '8 new_number:1', '8 page_number:BOTTOM_RIGHT',
  ]);
  assert.equal(exampleDoc.sections.length, 2);
});

test('① 문서 틀의 예시 답변을 모두 내면 부호의 수와 자리가 예시와 같다(겹침 0)', () => {
  const frame = buildFrame(exampleDoc, { roles: [], regions: REGIONS });
  const doc = blank();
  // fill 항목(예시 글 그대로 바꾸기 — 서버 길에서만 반영)은 부호와 상관없어 뺀다
  run(doc, [...frame.setup, ...frame.regions.flatMap((r) => r.ops)].map(({ fill, ...op }) => op));
  assert.deepEqual(codesOf(doc), codesOf(exampleDoc));
  assert.equal(doc.sections.length, 2);
});

test('② 구역 첫 문단에서 시작한 범위 — 표지 칸 안 감추기 둘과 새 번호가 제자리에 남는다', () => {
  const doc = blank();
  run(doc, [{ op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', from: 's0/p0', to: 's0/p2', new_section: true }]);
  const got = codesOf(doc);
  for (const want of ['0/n1 page_hiding:header', '0/n2 page_hiding:page_number', '0 new_number:1', '0 header:BOTH「머리 하나」', '0 page_number:BOTTOM_CENTER']) assert.ok(got.includes(want), `${want} — 받은 ${got.join(' · ')}`);
  assert.equal(got.length, 5, `범위 밖(2부 머리말·3부 꼬리말·부록 쪽 번호)을 끌어오지 않는다 — ${got.join(' · ')}`);
});

test('③ 구역 가운데에서 시작한 범위 + new_section — 그 자리에 유효한 쪽 설정만(앞 머리말은 범위 첫 문단의 것이 이기고, 뒤 꼬리말은 제자리)', () => {
  const doc = blank();
  const r = run(doc, [{ op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', from: 's0/p3', to: 's0/p6', new_section: true }]);
  // 범위 = 2부(머리 둘)·2부 본문·3부(꼬리 홀)·3부 본문. 그 자리에 유효한 것 = 머리 둘(범위 첫 문단이 품음) · 쪽 번호(표지에서 이어짐 → 세움)
  assert.deepEqual(codesOf(doc), ['0 header:BOTH「머리 둘」', '0 page_number:BOTTOM_CENTER', '2 footer:ODD「꼬리 홀」']);
  assert.deepEqual(r.reports[0].page_codes_set, ['쪽 번호 위치(아래 가운데)']);
});

test('④ 둘째 구역에서 시작한 범위 — 앞 구역에서 이어지는 머리말·꼬리말을 세우고(빈 문서), 앞을 다 넣은 문서에는 더하지 않는다', () => {
  const alone = blank();
  run(alone, [{ op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', from: 's1/p0', to: 's1/p1', new_section: true }]);
  assert.deepEqual(codesOf(alone), ['0 footer:ODD「꼬리 홀」', '0 header:BOTH「머리 둘」', '0 page_number:BOTTOM_CENTER', '1 new_number:1', '1 page_number:BOTTOM_RIGHT']);
  const full = blank();
  run(full, [
    { op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', from: 's0/p0', to: 's0/p6', new_section: true },
    { op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', from: 's1/p0', to: 's1/p1', new_section: true },
  ]);
  assert.deepEqual(codesOf(full), codesOf(exampleDoc));
});

test('⑤ 같은 꼴 쪽 번호가 앞에서 이어지면 범위 첫 문단에 더하지 않고, 범위 안의 쪽 번호는 지우지 않는다', () => {
  const doc = blank();
  // 3부만(그 자리에 유효한 쪽 번호는 표지의 것 — 빈 문서라 세운다), 그 뒤 부록(제 쪽 번호가 범위 안 — 그대로)
  run(doc, [
    { op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', from: 's0/p5', to: 's0/p6', new_section: true },
    { op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', from: 's1/p0', to: 's1/p1', new_section: true },
  ]);
  const got = codesOf(doc);
  assert.equal(got.filter((x) => /page_number:BOTTOM_CENTER/.test(x)).length, 1, `이어지는 같은 꼴 쪽 번호는 한 번 — ${got.join(' · ')}`);
  assert.ok(got.includes('3 page_number:BOTTOM_RIGHT') && got.includes('3 new_number:1'), `범위 안의 쪽 번호·새 번호는 제자리 — ${got.join(' · ')}`);
});

test('⑥ 문서 틀: 머리말·꼬리말·쪽 번호가 바뀌는 문단은 영역 경계 — AI 가 준 영역 안이면 서버가 더하고(named:false) 영역마다 그 시작의 쪽 설정(page)', async () => {
  const { pageFactLine } = await import('../engine/agency/page-codes.js');
  const frame = buildFrame(exampleDoc, { roles: [], regions: [{ from: 's0/p0', name: '표지', note: '기관 표지' }, { from: 's0/p1', name: '본문 전체', varies: true }] });
  assert.deepEqual(frame.regions.map((r) => r.from), ['s0/p0', 's0/p1', 's0/p3', 's0/p5', 's1/p0', 's1/p1']);
  assert.deepEqual(frame.regions.map((r) => r.named ?? null), [true, true, false, false, null, false]);
  assert.equal(frame.regions[1].name, '본문 전체'); assert.equal(frame.regions[1].varies, true, 'AI 가 준 표지는 앞 조각이 갖는다');
  assert.equal(frame.regions[2].added, '쪽 설정');
  assert.equal(frame.regions[2].part_of, '본문 전체'); assert.equal(frame.regions[2].varies, true, '더한 조각은 품었던 AI 영역의 표지를 함께');
  // 12-22 — SKILL.md 의 영역 줄에도 어느 영역의 뒷부분인지(이름 없는 조각이 절반인 긴 서식)
  assert.match(frameLines(frame).find((l) => l.startsWith('  3. ')), /^ {2}3\. \(이름 없음\) \S+ \[「본문 전체」에서 이어짐 · /);
  const p0 = frame.regions[0].page;
  assert.deepEqual(p0.header, [{ apply: 'BOTH', text: '머리 하나' }]); assert.equal(p0.page_number.position, 'BOTTOM_CENTER'); assert.equal(p0.new_number, 1);
  assert.deepEqual(p0.hide.sort(), ['header', 'page_number']);
  assert.ok(p0.paper?.width_mm > 0, '구역 첫 영역은 용지·여백');
  assert.deepEqual(frame.regions[2].page.changes, ['머리말(양 쪽) 「머리 둘」']);
  assert.deepEqual(frame.regions[3].page.footer, [{ apply: 'ODD', text: '꼬리 홀' }]);
  assert.equal(frame.regions[4].page.header[0].text, '머리 둘', '구역을 넘어 이어지는 머리말');
  assert.match(pageFactLine(frame.regions[2].page), /^이 영역부터 머리말\(양 쪽\) 「머리 둘」$/);
  assert.match(pageFactLine(p0, { first: true }), /머리말\(양 쪽\) 「머리 하나」 · 쪽 번호 아래 가운데 · 쪽 번호 1부터 · 이 영역 첫 쪽은 감추기\(머리말·쪽 번호\)/);
  // 경계를 더해도 예시 답변을 모두 내면 예시가 다시 지어진다
  const doc = blank();
  run(doc, [...frame.setup, ...frame.regions.flatMap((r) => r.ops)].map(({ fill, ...op }) => op));
  assert.deepEqual(codesOf(doc), codesOf(exampleDoc));
});

test('⑦ 첫 영역을 건너뛰고 시작해도 빈 문서에 처음 넣는 예시 범위가 그 자리에 유효한 머리말·쪽 번호를 세운다(끄기 page_setup:false)', () => {
  const frame = buildFrame(exampleDoc, { roles: [], regions: REGIONS });
  const rest = frame.regions.slice(1).flatMap((r) => r.ops).map(({ fill, ...op }) => op);
  assert.notEqual(rest[0].new_section, true, '둘째 영역의 첫 넣기는 new_section 이 아니다');
  const doc = blank();
  const r = run(doc, [...frame.setup, ...rest]);
  const got = codesOf(doc);
  assert.ok(got.includes('0 header:BOTH「머리 하나」') && got.includes('0 page_number:BOTTOM_CENTER'), got.join(' · '));
  assert.ok(!got.some((x) => /^0.* (page_hiding|new_number)/.test(x)), `감추기·새 번호는 그 쪽의 것이라 잇지 않는다 — ${got.join(' · ')}`);
  assert.ok(got.includes('2 header:BOTH「머리 둘」') && got.includes('4 footer:ODD「꼬리 홀」'), '뒤 영역의 부호는 제자리');
  assert.ok(r.labels.some((l) => /그 자리의 쪽 설정을 세움: 머리말\(양 쪽\) 「머리 하나」 · 쪽 번호 위치\(아래 가운데\)\(빈 문서에 처음 넣은 예시 범위/.test(l)), r.labels.join('\n'));
  const off = blank();
  run(off, [...frame.setup, { ...rest[0], page_setup: false }, ...rest.slice(1)]);
  assert.ok(!codesOf(off).some((x) => /^0 /.test(x)), 'page_setup:false 면 세우지 않는다');
});

test('⑧ AI 의 page_number 뒤에 같은 꼴 쪽 번호가 든 예시 범위를 넣으면 하나만 남긴다(예시 자체의 되풀이는 그대로)', () => {
  const doc = blank();
  editPageLayout(doc, [{ op: 'page_number', section: 0, position: 'BOTTOM_RIGHT', format: 'DIGIT', side_char: '' }]);
  const r = run(doc, [{ op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', from: 's1/p0', to: 's1/p1' }]);
  const got = codesOf(doc);
  assert.equal(got.filter((x) => /page_number:BOTTOM_RIGHT/.test(x)).length, 1, got.join(' · '));
  assert.equal(r.reports[0].page_number_dropped, 1);
  assert.ok(got.some((x) => /new_number:1/.test(x)), '새 번호는 그대로');
});

test('⑨ 쓰는 AI 가 fill 로 머리말 글을 바꿨으면 다음 구역 첫머리에서 예시 글의 머리말을 다시 세우지 않는다(같은 꼴이면 이어지는 것)', () => {
  const doc = blank();
  run(doc, [
    { op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', from: 's0/p3', to: 's0/p6', new_section: true, fill: [{ find: '머리 둘', with: '새 머리' }] },
    { op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', from: 's1/p0', to: 's1/p1', new_section: true },
  ]);
  const got = codesOf(doc);
  assert.deepEqual(got.filter((x) => /header/.test(x)), ['0 header:BOTH「새 머리」'], got.join(' · '));
  assert.ok(got.includes('5 page_number:BOTTOM_RIGHT'), got.join(' · '));
});
