// node --test tests/page_number_new_section.test.mjs — 새 구역(new_section)·page_number 의 쪽 번호 부호 자리(2026-12-12, engine/page-layout.js startPart·pageNumInsert).
// 한/글 2022 실측(artifacts/golden-mss-20261212/exp — 30쪽 공고문 정답):
//  - 글자처럼 취급한 표가 줄을 꽉 채운 문단에 쪽 번호 부호를 더하면(표 앞·뒤·구역 정의 run 안 모두) 한/글이 한 줄을 더해 쪽이 늘었다
//  - 쪽 번호는 구역을 넘어 이어진다(새 구역에 부호가 없어도 앞 구역의 쪽 번호를 찍음 — 편집기 엔진도 같음)
//  - 표 첫 칸의 첫 문단 맨 앞에 둔 부호는 줄을 늘리지 않고, 한/글·엔진 모두 그 쪽부터 따랐다
// 그래서: 넣은 내용이 예시의 쪽 번호 부호를 품었거나 이어지는 쪽 번호가 예시와 같은 꼴이면 그대로 두고,
// 바꿔야 할 때는 구역 첫 문단이 표를 품으면 그 표 첫 칸의 첫 문단 맨 앞에 둔다. 예시 문서는 시험 도우미가 엔진으로 만든 가상 예시.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { editPageLayout } from '../engine/page-layout.js';

const PN = '<hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>';
const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const count = (xml) => (xml.match(/<hp:pageNum\b/g) || []).length;
/** 예시: 가상기관 A(s0/p1 = 글자처럼 취급한 표만 든 문단)의 s0/p2 첫 run 에 쪽 번호 부호 — 예시처럼 머리 표 다음 문단에 */
// [hwpx-cowork] 2026-12-19 L1 at — 쪽 번호 부호를 둘 예시 문단(기본 p2). '쪽 번호를 바꿔야 하는데' 시험은 p0(넣은 범위 p1 앞 — 그 자리에 유효한 쪽 번호):
// 새 규칙은 범위 시작에 유효한 것(그 자리 또는 앞)만 세우고 범위 뒤의 부호를 끌어오지 않는다(예전 시험지는 범위 뒤 p2 의 부호가 끌려오는 것에 기댔다 — 샘플 20 의 결함과 같은 길)
function example(at0 = 2) {
  const src = loadDoc(makeAgency('A').bytes); const sec = src.sections[0]; const p2 = sec.bodyParas[at0];
  const at = sec.xml.indexOf('>', sec.xml.indexOf('<hp:run', p2.start)) + 1;
  sec.load(sec.xml.slice(0, at) + PN + sec.xml.slice(at));
  return src;
}
/** 문단 XML 에서 표 밖(문단 자신) 쪽 번호 부호 수 · 표 안 부호 수 */
function where(sec, i) {
  const p = sec.bodyParas[i]; const xml = sec.xml.slice(p.start, p.end);
  const outside = xml.replace(/<hp:tbl\b[\s\S]*<\/hp:tbl>/, '');
  return { top: count(outside), inTable: count(xml) - count(outside) };
}
const target = (withPageNum) => {
  const d = blank(); d.insertParagraphAfter(0, 0, '본문');
  if (withPageNum) editPageLayout(d, [{ op: 'page_number', section: 0, position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' }]);
  return d;
};

test('이어지는 쪽 번호가 예시와 같은 꼴이면 새 구역에 부호를 더하지 않는다 — 머리 표 문단 그대로', () => {
  const src = example(); const d = target(true);
  assert.equal(count(d.sections[0].xml), 1, '앞 구역의 쪽 번호');
  editPageLayout(d, [{ op: 'insert_document', after: 's0/p1', attachment_id: 'a', from: 's0/p1', to: 's0/p1', new_section: true }], { agencySkill: true, documentOf: () => src });
  assert.equal(d.sections.length, 2);
  assert.equal(count(d.sections[1].xml), 0, '새 구역에 쪽 번호 부호 없음(앞 구역의 것이 이어진다)');
  assert.equal(where(d.sections[1], 0).top, 0);
});

test('넣은 범위가 예시의 쪽 번호 부호를 품으면 그 자리 그대로 — 첫 문단에 더하지 않는다', () => {
  const src = example(); const d = target(false);
  editPageLayout(d, [{ op: 'insert_document', after: 's0/p1', attachment_id: 'a', from: 's0/p1', to: 's0/p2', new_section: true }], { agencySkill: true, documentOf: () => src });
  const sec = d.sections[1];
  assert.equal(count(sec.xml), 1, '예시에서 옮겨 온 부호 하나');
  assert.deepEqual(where(sec, 0), { top: 0, inTable: 0 }, '머리 표 문단에는 없다');
  assert.equal(where(sec, 1).top, 1, '예시와 같은 자리(머리 표 다음 문단)');
});

test('쪽 번호를 바꿔야 하는데 첫 문단이 표를 품으면 그 표 첫 칸의 첫 문단 맨 앞', () => {
  const src = example(0); const d = target(false);   // [hwpx-cowork] 2026-12-19 L1 — 예시 쪽 번호는 범위(p1) 앞 p0(그 자리에 유효한 것)
  editPageLayout(d, [{ op: 'insert_document', after: 's0/p1', attachment_id: 'a', from: 's0/p1', to: 's0/p1', new_section: true }], { agencySkill: true, documentOf: () => src });
  const sec = d.sections[1];
  assert.equal(count(sec.xml), 1);
  assert.deepEqual(where(sec, 0), { top: 0, inTable: 1 }, '표 첫 칸 안');
  const p = sec.bodyParas[0]; const xml = sec.xml.slice(p.start, p.end);
  const cell = xml.indexOf('<hp:p ', xml.indexOf('<hp:tc'));
  assert.ok(xml.indexOf('<hp:pageNum') > cell && xml.indexOf('<hp:pageNum') < xml.indexOf('</hp:p>', cell), '첫 칸의 첫 문단');
  assert.match(xml.slice(cell, xml.indexOf('<hp:pageNum')), /^<hp:p [^>]*><hp:run [^>]*><hp:ctrl>$/, '그 문단 첫 run 맨 앞');
});

test('page_number op 도 같은 자리 — 첫 문단이 표면 첫 칸, 글 문단이면 예전처럼 첫 문단', () => {
  const d = loadDoc(makeAgency('A').bytes);
  // 첫 문단을 지운 꼴: 머리 표 문단이 구역 첫 문단
  const sec = d.sections[0]; const p0 = sec.bodyParas[0], p1 = sec.bodyParas[1];
  const head = sec.xml.slice(p0.start, p0.end).match(/<hp:secPr\b[\s\S]*?<\/hp:secPr>(?:<hp:ctrl><hp:colPr\b[^>]*\/><\/hp:ctrl>)?/)[0];
  const tbl = sec.xml.slice(p1.start, p1.end);
  const tblWithHead = tbl.replace(/(<hp:run\b[^>]*>)/, `$1${head}`);
  sec.load(sec.xml.slice(0, p0.start) + tblWithHead + sec.xml.slice(p1.end));
  assert.ok(d.sections[0].xml.slice(d.sections[0].bodyParas[0].start, d.sections[0].bodyParas[0].end).includes('<hp:tbl '));
  editPageLayout(d, [{ op: 'page_number', section: 0, position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' }]);
  assert.deepEqual(where(d.sections[0], 0), { top: 0, inTable: 1 });
  const t = target(true);
  assert.deepEqual(where(t.sections[0], 0), { top: 1, inTable: 0 }, '글 문단이면 첫 문단(예전 자리)');
});
