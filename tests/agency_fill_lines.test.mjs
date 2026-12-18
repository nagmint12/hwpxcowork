// 기관 서식 fill 의 여러 줄(2026-12-11 — 30쪽 공고문 실측: 제안요청서 뼈대의 목록 줄 수가 새 주제와 달라 fill 이 FILL_SPEC 로 막혔다).
//  ① 엔진: find 가 문단 글 전체면 with 의 줄바꿈마다 같은 모양(문단 모양·스타일·바탕 글자 모양)의 문단을 그 뒤에 늘린다(engine/agency/snippet.js applyFill)
//  ② 엔진: 늘린 뒤에도 drop_emptied_lines 가 맞는 줄을 지운다(engine/agency/skeleton.js — fill 앞 차례를 늘린 수만큼 옮김)
//  ③ 엔진: 문단 일부를 바꾸는 fill 의 줄바꿈은 예전처럼 FILL_SPEC — 까닭과 자리
//  ④ 꼴: skeleton·insert_document 의 fill 항목 3000개(2026-12-13 300 → 3000 — 실험 e3-cx 가 30쪽 공고문 fill 을 300개 넘게 내 INPUT 오류)·with 5000자, 안내 글
// 예시 문서는 빈 문서 틀에 엔진으로 직접 만든다(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspectFormatting } from '../engine/formatting.js';
import { prepareSkeleton } from '../engine/agency/skeleton.js';
import { applyFill } from '../engine/agency/snippet.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';
import { InsertDocumentOpSchema, SkeletonOpSchema } from '../server/page-layout-schema.js';
import { skillGuide } from '../server/agency-skill.js';

const blankDoc = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));

/** 뼈대: s0/p0(구역 설정) · 표 하나(칸 문단 '목차' · 가 · 나 · 다 · 라) */
function skeleton() {
  const doc = blankDoc();
  doc.insertTableAfter(0, 0, { rows: [['목차']] });
  doc.editTable('s0/p1#t0', [{ op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: ['목차', '가 항목', '나 항목', '다 항목', '라 항목'].map((text) => ({ text })) }]);
  return saveDoc(doc);
}

test('엔진: with 의 줄바꿈 = 같은 모양 문단으로 늘리기 · 늘린 뒤 drop_emptied_lines 는 맞는 줄을 지운다', () => {
  const bytes = skeleton();
  const doc = loadDoc(bytes);
  const look = (ref) => { const f = inspectFormatting(doc, ref); return { paraPr: f.paragraph.id ?? f.paraPrId, style: f.style?.name ?? f.styleId, cp: f.runs[0]?.charPrId }; };
  const r = prepareSkeleton(doc, { name: '목차', drop_emptied_lines: true, fill: [
    { find: '가 항목', with: '새 가\n새 가 둘째\n새 가 셋째' },
    { find: '다 항목', with: '' },
  ] });
  assert.deepEqual(r.emptied, { left: [], removed: 1 }, '늘린 두 줄 뒤로 밀린 「다 항목」 줄을 지운다');
  assert.equal(doc.tables()[0].cells[0].text, '목차\n새 가\n새 가 둘째\n새 가 셋째\n나 항목\n라 항목');
  const refs = doc.tables()[0].cells[0].refs;
  assert.deepEqual(look(refs[2]), look(refs[1]), '늘린 줄은 첫 줄과 같은 문단 모양·스타일·글자 모양');
  assert.deepEqual(look(refs[3]), look(refs[1]));
  // 다시 읽어도 같은 글(저장 꼴이 맞다)
  assert.equal(loadDoc(saveDoc(doc)).tables()[0].cells[0].text, '목차\n새 가\n새 가 둘째\n새 가 셋째\n나 항목\n라 항목');
});

// [hwpx-cowork] 2026-12-11 기대값 바꿈(사용자 지시 — 'fill 이라서 다른 방법이 있어서는 안 된다'): 문단 일부의 줄바꿈은 FILL_SPEC 이 아니라 replace 처럼
// 바꾼 글 뒤에서 문단을 나눈다(종전: FILL_SPEC 「문단 글 전체가 아닙니다」 + 문단 수 그대로). 합쳐진 문단은 예전처럼 FILL_SPEC
test('엔진: 본문 문단도 늘린다 · 빈 줄도 줄 하나 · 문단 일부의 줄바꿈은 replace 처럼 문단 나눔', () => {
  const doc = blankDoc();
  doc.insertFinalParagraphsAfter(0, 0, ['1. 추진 배경', '○ 첫 항목', '○ 둘째 항목']);
  applyFill(doc, [{ find: '○ 첫 항목', with: '○ 가\n\n○ 나' }]);
  assert.deepEqual(doc.paragraphs().filter((p) => !p.parent).map((p) => p.text), ['', '1. 추진 배경', '○ 가', '', '○ 나', '○ 둘째 항목']);
  const bad = blankDoc();
  bad.insertFinalParagraphsAfter(0, 0, ['○ 첫 항목 설명']);
  applyFill(bad, [{ find: '첫 항목', with: '가\n나' }]);
  assert.deepEqual(bad.paragraphs().filter((p) => !p.parent).map((p) => p.text), ['', '○ 가', '나 설명'], '첫 줄은 그 자리, 마지막 줄 + 꼬리(「 설명」)는 새 문단');
});

test('꼴·안내: fill 3000개·with 5000자 · 줄바꿈 안내', () => {
  const fill = Array.from({ length: 3000 }, (_, k) => ({ find: `줄 ${k}`, with: `새 줄 ${k}\n둘째` }));
  assert.equal(SkeletonOpSchema.safeParse({ op: 'skeleton', after: 's0/p0', name: '뼈대', fill }).success, true);
  assert.equal(InsertDocumentOpSchema.safeParse({ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', fill: [{ find: '가', with: 'x'.repeat(5000) }] }).success, true);
  assert.equal(SkeletonOpSchema.safeParse({ op: 'skeleton', after: 's0/p0', name: '뼈대', fill: [...fill, { find: 'z', with: 'z' }] }).success, false);
  assert.match(skillGuide('skill:write'), /줄이 예시보다 많으면 find 를 그 줄\(문단\) 글 전체로 주고 with 에 줄바꿈/u);
});
