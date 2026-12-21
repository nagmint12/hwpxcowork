// [hwpx-cowork] 2026-12-19 L10 W5 — insert_document 의 drop_emptied_lines(기관서식 샘플 30 평가 03·21·24: 예시 범위의 목록 줄이 새 글보다 많을 때
// 지울 길이 뼈대(skeleton)에만 있었다). 엔진 engine/page-layout.js emptiedInSnippet → engine/agency/skeleton.js emptiedLines(뼈대와 같은 규칙).
// 예시 문서는 빈 문서 틀에 엔진으로 직접 만든다(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { editPageLayout } from '../engine/page-layout.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';
import { InsertDocumentOpSchema } from '../server/page-layout-schema.js';

const blankDoc = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
// 예시: s0/p1 '목차' · p2 '가 항목' · p3 '나 항목' · p4 '다 항목' · p5 ''(빈 줄 — 간격) · p6 표(칸: '칸 머리' · '칸 가' · '칸 나') · p7 '끝 문단'
function example() {
  const doc = blankDoc();
  doc.insertFinalParagraphsAfter(0, 0, ['목차', '가 항목', '나 항목', '다 항목', '']);
  doc.insertTableAfter(0, 5, { rows: [['칸 머리']] });
  doc.editTable('s0/p6#t0', [{ op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: ['칸 머리', '칸 가', '칸 나'].map((text) => ({ text })) }]);
  doc.insertFinalParagraphsAfter(0, 6, ['끝 문단']);
  if (doc.changes().length) doc.acceptAll();
  return saveDoc(doc);
}
const EX = loadDoc(example());
const documentOf = (aid, op, o) => (o?.readOnly ? EX : loadDoc(saveDoc(EX)));
const body = (doc) => doc.paragraphs().filter((p) => !p.parent).map((p) => p.text);
const run = (op) => { const doc = blankDoc(); const r = editPageLayout(doc, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p1', to: 's0/p7', ...op }], { documentOf, agencySkill: true, author: 'AI' }); return { doc, r: r.reports[0] }; };

test('예시 확인', () => {
  assert.deepEqual(body(EX), ['', '목차', '가 항목', '나 항목', '다 항목', '', '', '끝 문단']);
  assert.equal(EX.tables()[0].cells[0].text, '칸 머리\n칸 가\n칸 나');
});

test('drop_emptied_lines 없음 — 빈 줄로 남고 영수증 emptied_lines 가 넣은 문서 주소로 알린다(예시의 빈 줄은 세지 않는다)', () => {
  const { doc, r } = run({ fill: [{ find: '다 항목', with: '' }] });
  assert.deepEqual(r.emptied_lines, ['s0/p3'], JSON.stringify(r));
  assert.equal(r.removed_lines, undefined);
  assert.equal(body(doc).filter((t) => t === '').length, 3, '빈 첫 문단에 채움(목차 = s0/p0) — 다 항목 줄 + 예시 빈 줄 + 표 문단');
});

test('drop_emptied_lines:true — 비운 줄을 지우고 예시의 빈 줄(간격)·표 문단은 그대로', () => {
  const { doc, r } = run({ drop_emptied_lines: true, fill: [{ find: '다 항목', with: '' }, { find: '칸 나', with: '' }] });
  assert.equal(r.removed_lines, 2, JSON.stringify(r));
  assert.equal(r.emptied_lines, undefined);
  assert.deepEqual(body(doc), ['목차', '가 항목', '나 항목', '', '', '끝 문단']);
  assert.equal(doc.tables()[0].cells[0].text, '칸 머리\n칸 가');
});

test('줄 늘리기(with 의 줄바꿈)와 함께여도 맞는 줄을 지운다', () => {
  const { doc, r } = run({ drop_emptied_lines: true, fill: [{ find: '가 항목', with: '새 가\n새 가 둘째' }, { find: '다 항목', with: '' }, { find: '칸 가', with: '칸 새\n칸 새 둘째' }, { find: '칸 나', with: '' }] });
  assert.equal(r.removed_lines, 2, JSON.stringify(r));
  assert.deepEqual(body(doc), ['목차', '새 가', '새 가 둘째', '나 항목', '', '', '끝 문단']);
  assert.equal(doc.tables()[0].cells[0].text, '칸 머리\n칸 새\n칸 새 둘째');
});

test('예시 답변 그대로(글이 같음)·비운 줄 없음 — 영수증 칸이 없고 문서가 예시와 같다', () => {
  const { doc, r } = run({ drop_emptied_lines: true, fill: [{ find: '가 항목', with: '가 항목' }] });
  assert.equal(r.emptied_lines, undefined); assert.equal(r.removed_lines, undefined);
  assert.deepEqual(body(doc), body(EX).slice(1));
  const plain = run({});
  assert.equal(plain.r.emptied_lines, undefined);
});

test('꼴: insert_document 가 drop_emptied_lines 를 받는다', () => {
  assert.ok(InsertDocumentOpSchema.safeParse({ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p1', to: 's0/p3', drop_emptied_lines: true }).success);
});
