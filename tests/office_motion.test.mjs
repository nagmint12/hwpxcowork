// PPT 반영 모션(web/motion-office.js) — 반영 전·후 장면을 견주는 규칙과, 화면이 없거나 '끔'일 때 문서 동작에 닿지 않는 약속.
// 실제 화면(테마·정지 화면·훑기)은 브라우저로 본다: artifacts/pptx-motion-20261229/shoot.py
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSlides, compareUnits, doneText, officeFx, pickTour } from '../web/motion-office.js';

const slides = (...sigs) => sigs.map((sig, index) => ({ index, sig }));
const unit = (id, sig) => ({ id, sig });
const stage = (base, ...units) => ({ base, units });

test('빈 1장이 12장이 되면 첫 장은 고친 슬라이드, 나머지는 새 슬라이드다', () => {
  const diff = compareSlides(slides('빈'), slides('표지', '목차', '간지', '본문'));
  assert.deepEqual(diff.map((d) => [d.index, d.isNew]), [[0, false], [1, true], [2, true], [3, true]]);
  assert.equal(diff[0].from, 0);
});

test('가운데 끼운 장은 새 슬라이드이고 뒤로 밀린 장은 바뀐 것이 아니다', () => {
  assert.deepEqual(compareSlides(slides('가', '나', '다'), slides('가', '새', '나', '다')), [{ index: 1, from: null, isNew: true }]);
  // 같은 모양의 장이 둘이어도 하나씩만 짝짓는다
  assert.deepEqual(compareSlides(slides('가', '가'), slides('가', '가', '가')).length, 1);
});

test('아직 그려지지 않은 목록 그림(sig 없음)은 바뀐 것으로 세지 않는다', () => {
  assert.deepEqual(compareSlides([{ index: 0, sig: 'a' }, { index: 1, sig: null }], [{ index: 0, sig: 'b' }, { index: 1, sig: null }]).map((d) => d.index), [0]);
});

test('요소: 바뀐 것만 고르고, 바탕이 바뀌었거나 대부분이 바뀌면 슬라이드 전체로 본다', () => {
  const before = stage('흰', unit('u0', '제목'), unit('u1', '표'), unit('u2', '그림'), unit('u3', '꼬리'));
  const edit = compareUnits(before, stage('흰', unit('u0', '새 제목'), unit('u1', '표'), unit('u2', '그림'), unit('u3', '꼬리')));
  assert.deepEqual(edit.changed.map((u) => u.id), ['u0']); assert.equal(edit.whole, false); assert.deepEqual(edit.removed.map((u) => u.id), ['u0']);
  assert.equal(compareUnits(before, stage('남색', ...before.units)).whole, true);
  assert.equal(compareUnits(stage('흰'), stage('흰', unit('u0', 'a'), unit('u1', 'b'))).whole, true);
  assert.equal(compareUnits(before, stage('흰', unit('u0', 'a'), unit('u1', 'b'), unit('u2', 'c'), unit('u3', 'd'))).whole, true);
});

test('뒤 장 훑기는 여섯 장까지 — 첫 장과 마지막 장을 넣어 고르게 뽑는다', () => {
  assert.deepEqual(pickTour([1, 2, 3]), [1, 2, 3]);
  const many = pickTour(Array.from({ length: 40 }, (_, i) => i));
  assert.equal(many.length, 6); assert.equal(many[0], 0); assert.equal(many.at(-1), 39);
});

test('알림표 글', () => {
  assert.equal(doneText('apply', 12), '✓ 반영됨 · 슬라이드 12장');
  assert.equal(doneText('apply', 1), '✓ 반영됨');
  assert.equal(doneText('reject', 3), '✕ 거절됨');
});

test('화면을 읽을 수 없으면 오류 없이 그리지 않는다', () => {
  const warn = console.warn; console.warn = () => {};
  const store = { s: { info: { kind: 'pptx' } } };
  try { assert.equal(officeFx(store, () => null, 'apply', { pid: 1 }), null); } finally { console.warn = warn; }
  // 튜토리얼 실행기(web/tutorial.js fxPlaying·fxShown)가 읽는 약속
  assert.equal(store.motion.playing(), false); assert.equal(store.motion.shown(1), false);
});
