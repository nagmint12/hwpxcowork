// [hwpx-cowork] 2026-12-29 튜토리얼 「PPT 기관 서식 기능」의 단계(web/tutorial-modules/agency-pptx.js) — 화면 없이 단계 차례·넘어가는 조건·되돌아갈 곳만 본다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildComposedTutorialSteps } from '../web/tutorial-modules/compose.js';
import { PPTX_LEARN_STEP, PPTX_WRITE_STEP, PPTX_SAMPLE, PPTX_WRITE_PROMPT } from '../web/tutorial-modules/agency-pptx.js';
import { TUTORIAL_MODULES, DEFAULT_TUTORIAL_DEFINITION } from '../web/tutorial-definition.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const make = () => {
  const s = { info: {}, requests: [], proposals: [], attachments: [], memos: [], paragraphs: [] }; const desk = { at: 'work', step: null, files: [] };
  const d = { s, closeWindow() {}, desk: { pickTab(t) { desk.at = t; }, tab: () => desk.at, setStep(v) { desk.step = v; }, attach(n) { desk.files.push(n); return true; } } };
  const input = { value: '', isConnected: true, focus() {}, setAttribute() {}, removeAttribute() {}, dispatchEvent() {} };
  const env = { d, s, ctx: {}, config: {}, q: (sel) => (/textarea/.test(sel) ? input : {}), rectOf: () => ({ x: 0, y: 0, w: 10, h: 10 }), pad: (r) => r, frameRect: () => ({ x: 0, y: 0, w: 900, h: 700 }), fdoc() {}, focusIn() {}, locate() {}, phraseRect() {}, cw() {}, inFrame() {}, selectFor: async () => null,
    motionReduced: () => true, isCurrentStep: () => true, stepIdentity: () => 1, docEnv: () => ({}) };
  const steps = buildComposedTutorialSteps({ sourceId: 'agency-pptx', modules: [{ key: 'agency-pptx', moduleId: 'agency-pptx' }] }, env);
  return { s, desk, input, steps, at: (title) => steps.find((x) => x.originalTitle === title), index: (title) => steps.findIndex((x) => x.originalTitle === title) };
};
const text = (step) => (typeof step.text === 'function' ? step.text() : step.text);

test('과정·모듈이 등록돼 있고 예시 답변 계약이다 · 지시의 첨부 이름이 앱에 싣는 예시와 같다', () => {
  assert.equal(TUTORIAL_MODULES.find((m) => m.id === 'agency-pptx').ai, 'example');
  const ids = DEFAULT_TUTORIAL_DEFINITION.courses.map((c) => c.id); assert.equal(ids[ids.indexOf('agency-skill') + 1], 'agency-pptx');
  const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/examples/tutorial-agency-pptx/example.json'), 'utf8')); assert.ok(bundle.attachments.some((a) => a.name === PPTX_SAMPLE));
  assert.ok(!/도서관/.test(PPTX_WRITE_PROMPT));
});

test('차례대로 넘어간다: 학습 요청 → 완료 → 기관 서식 탭 → 작성 요청 → 완료 → 반영', async () => {
  const t = make();
  assert.deepEqual(t.steps.map((x) => x.originalTitle || x.title), ['PPT 기관 서식 기능', '학습 지시 입력', '서식 학습', '학습한 서식 열기', '학습한 서식 살펴보기', '작성 지시 입력', '발표자료 작성', '제안 반영', '완성된 발표자료 살펴보기', 'PowerPoint 파일로 받기', '연습을 마쳤습니다']);
  const ask = t.at('학습 지시 입력'); ask.enter(); await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([t.desk.step, t.desk.files, ask.until()], [PPTX_LEARN_STEP, [PPTX_SAMPLE], false]); assert.match(t.input.value, /기관서식 skill 로 저장/); assert.match(text(ask), /\[보내기\]/);
  t.s.requests.push({ rid: 1, status: 'pending', tutorialStep: PPTX_LEARN_STEP }); assert.equal(ask.until(), true); ask.leave(); assert.equal(t.desk.step, null);
  const wait = t.at('서식 학습'); assert.equal(wait.until(), false); assert.match(text(wait), /예시 답변/); t.s.requests[0].status = 'done'; assert.equal(wait.until(), true);
  const open = t.at('학습한 서식 열기'); assert.equal(open.until(), false); t.desk.at = 'agency'; assert.equal(open.until(), true);
  const write = t.at('작성 지시 입력'); write.enter(); await new Promise((r) => setTimeout(r, 20)); assert.deepEqual([t.desk.step, t.desk.at, write.until()], [PPTX_WRITE_STEP, 'work', false]);
  t.s.requests.push({ rid: 2, status: 'done', tutorialStep: PPTX_WRITE_STEP }); assert.equal(write.until(), true); assert.equal(t.at('발표자료 작성').until(), true);
  const apply = t.at('제안 반영'); assert.equal(apply.until(), false); t.s.proposals.push({ pid: 1, rid: 2, status: 'pending' }); assert.equal(apply.until(), false); assert.equal(apply.lost(), null);
  t.s.proposals[0].status = 'applied'; t.s.busy = true; assert.equal(apply.until(), false, '반영이 끝나기 전'); t.s.busy = false; assert.equal(apply.until(), true);
});

test('막히면 되돌아갈 곳을 안다: 요청이 실패하거나 제안을 거절하면 그 지시 입력으로 · 되돌린 제안은 다시 반영', () => {
  const t = make(); t.at('작성 지시 입력').enter(); t.s.requests.push({ rid: 5, status: 'failed', error: '연결 끊김', tutorialStep: PPTX_WRITE_STEP }); t.at('작성 지시 입력').until();
  assert.equal(t.at('발표자료 작성').lost(), t.index('작성 지시 입력')); assert.match(text(t.at('발표자료 작성')), /연결 끊김/);
  t.s.requests[0].status = 'done'; t.s.proposals.push({ pid: 3, rid: 5, status: 'rejected' }); assert.equal(t.at('제안 반영').lost(), t.index('작성 지시 입력'));
  t.s.proposals[0].status = 'undone'; assert.equal(t.at('제안 반영').lost(), null); assert.match(text(t.at('제안 반영')), /다시 누르면/);
  // 반영한 뒤 살펴보는 단계에서 [되돌리기]를 눌러 보면 '완성된 발표자료'라고 하지 않고 다시 [반영]할 곳을 짚는다
  assert.match(text(t.at('완성된 발표자료 살펴보기')), /반영 전으로 되돌렸습니다.*\[반영\]을 다시/);
  t.s.proposals[0].status = 'applied'; assert.match(text(t.at('완성된 발표자료 살펴보기')), /왼쪽 목록에서 장을/);
});
