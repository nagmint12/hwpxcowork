import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTutorialId, tutorialNavigation } from '../web/tutorial-navigation.js';

test('튜토리얼 마지막은 다음 항목으로 이어지고 기본으로 꺼 둔 관리자 참고로는 가지 않는다', () => {
  // 기본 메뉴의 AI 실습 아홉 개(2026-12-15 예시 문서 작성·기관 서식 기능, 2026-12-29 PPT 기관 서식 기능)를 마친 뒤 편집 기능 소개로 이어진다(관리자 참고는 2026-12-30 기본 구성에서 뺌).
  const ids = ['report', 'ai-work', 'motion-themes', 'ai-requests', 'ai-connect', 'ai-advanced', 'example-doc', 'agency-skill', 'agency-pptx', 'pdf-convert', 'overview', 'clipboard'];
  for (let i = 0; i < ids.length; i++) assert.equal(nextTutorialId(ids[i]), ids[i + 1] || null);
  assert.equal(nextTutorialId('unknown'), null);
});

test('이전 단계를 읽을 때 이미 끝낸 자동 조건으로 즉시 앞으로 이동하지 않는다', () => {
  const nav = tutorialNavigation(4, 4);
  nav.move(3, true); assert.equal(nav.reviewing, true);
  nav.move(2, true); assert.equal(nav.reviewing, true);
  nav.move(3); assert.equal(nav.reviewing, true);
  nav.move(4); assert.equal(nav.reviewing, false, '진행하던 단계로 돌아오면 실제 연습을 계속한다');
  nav.move(5); assert.equal(nav.reviewing, false);
  assert.equal(nav.high, 5);
});
