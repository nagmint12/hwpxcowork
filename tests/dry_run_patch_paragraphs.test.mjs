// [hwpx-cowork] 2026-12-19 patch 의 여러 문단(paragraphs 배열)에 merge·set 도 — 2차 작성 평가 20번: {op:24, paragraphs:[9,11,14], merge:{style}} 가
// 'paragraphs 배열은 remove:true 와 함께만'으로 거절돼 세 번 다시 냈다(artifacts/agency-write2-20261219/REPORT.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDryRunPatch } from '../server/mcp2/dry-run-store.js';

const base = [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '가' }, { text: '나' }, { text: '다' }, { text: '라' }] }];

test('paragraphs 배열 + merge = 문단마다 같은 merge', () => {
  const r = applyDryRunPatch(base, [{ op: 0, paragraphs: [0, 2], merge: { style: '본문' } }]);
  assert.ok(!r.errors, JSON.stringify(r.errors));
  assert.deepEqual(r.ops[0].paragraphs, [{ text: '가', style: '본문' }, { text: '나' }, { text: '다', style: '본문' }, { text: '라' }]);
});

test('paragraphs 배열 + set · remove 는 예전처럼', () => {
  const r = applyDryRunPatch(base, [{ op: 0, paragraphs: [1, 3], set: { text: '새' } }]);
  assert.ok(!r.errors, JSON.stringify(r.errors));
  assert.deepEqual(r.ops[0].paragraphs.map((p) => p.text), ['가', '새', '다', '새']);
  const d = applyDryRunPatch(base, [{ op: 0, paragraphs: [1, 3], remove: true }]);
  assert.deepEqual(d.ops[0].paragraphs.map((p) => p.text), ['가', '다']);
});

test('paragraphs 배열: 범위 밖 번호는 자리·범위를 싣고, 두 동작을 함께 주면 오류', () => {
  const r = applyDryRunPatch(base, [{ op: 0, paragraphs: [1, 9], merge: { style: '본문' } }]);
  assert.match(JSON.stringify(r.errors), /patch\[0\] \(ops\[0\]\): paragraphs 번호\(9\) 가 범위 밖입니다\(0 ~ 3\)/u);
  const two = applyDryRunPatch(base, [{ op: 0, paragraphs: [1], merge: { style: '본문' }, remove: true }]);
  assert.match(JSON.stringify(two.errors), /remove:true · merge · set 가운데 하나/u);
  const clash = applyDryRunPatch(base, [{ op: 0, paragraphs: [1], merge: { style: '본문' } }, { op: 0, paragraph: 1, remove: true }]);
  assert.match(JSON.stringify(clash.errors), /remove 하면서 동시에 수정할 수 없습니다/u);
});
