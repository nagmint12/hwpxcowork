// 구역 첫 문단(글 + 구역 정의)에 등록 자리를 둔 뼈대(2026-12-11 — 실제 작업 평가: 경희대 학위논문 예시의 s0/p0·s1/p0 자리 때문에
// skill_save 가 'BAD_SLOT 뼈대에서 같은 등록 자리의 주소가 여럿입니다' 로 막혀 AI 가 dry_run 14번으로 자리를 하나씩 빼 보았다).
// 뼈대 첫 문단은 넣지 않는 구역 정의 문단인데 예시 첫 문단의 문단 머리(자리 표시 포함)를 물려받아 같은 자리가 s0/p0·s0/p1 에 잡혔다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSkeleton } from '../engine/agency/skeleton.js';
import { loadDoc } from './helpers/agency-fixtures.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const example = () => {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  doc.insertTracked('s0/p0', 0, '석사학위논문', { author: '시험' });
  doc.acceptAll();
  doc.insertFinalParagraphsAfter(0, 0, ['논문 제목', '저자 성명']);
  return doc;
};

test('구역 첫 문단의 등록 자리는 뼈대의 첫 본문 문단(s0/p1)에 한 번만 잡힌다', () => {
  const doc = example();
  const p0 = doc.sections[0].bodyParas[0];
  assert.ok(p0.anchors.some((a) => a.name === 'hp:secPr'), '시험지 첫 문단에 구역 정의');
  assert.equal(doc.text('s0/p0'), '석사학위논문');
  const built = buildSkeleton(doc, { from: 's0/p0', to: 's0/p2', slots: [{ name: '학위 구분', at: 's0/p0' }, { name: '제목', at: 's0/p1' }, { name: '저자', at: 's0/p2' }] });
  assert.deepEqual(built.slots, [{ name: '학위 구분', at: 's0/p1' }, { name: '제목', at: 's0/p2' }, { name: '저자', at: 's0/p3' }]);
  const sk = loadDoc(built.bytes);
  assert.equal(sk.text('s0/p1'), '석사학위논문');
  assert.doesNotMatch(sk.sections[0].xml, /coworkSkeletonSlot/, '임시 자리 표시는 남지 않는다');
});

test('뼈대 범위 밖 자리(구역 첫 문단)는 오류 없이 빠진다', () => {
  const doc = example();
  const built = buildSkeleton(doc, { from: 's0/p1', to: 's0/p2', slots: [{ name: '학위 구분', at: 's0/p0' }, { name: '제목', at: 's0/p1' }] });
  assert.deepEqual(built.slots.map((s) => s.name), ['제목']);
});
