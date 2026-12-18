import test from 'node:test';
import assert from 'node:assert/strict';
import { createTutorialMotion, tutorialMotionSpec } from '../web/tutorial-motion.js';
import { buildComposedTutorialSteps, describeTutorialModule, validateTutorialStepReferences } from '../web/tutorial-modules/compose.js';
import { buildReportFlow } from '../web/tutorial-modules/report-flow.js';
import { buildAiReview } from '../web/tutorial-modules/ai-review.js';
import { buildEditorBasics } from '../web/tutorial-modules/editor-basics.js';
import { normalizeTutorialDefinition } from '../web/tutorial-definition.js';
import { startServer } from './helpers/server.mjs';

const fakeDoc = () => {
  const nodes = [];
  const label = { textContent: '' };
  const makeNode = () => {
    const classes = new Set();
    const n = {
      hidden: false, style: {}, className: '',
      classList: { toggle(c, v) { if (v) classes.add(c); else classes.delete(c); }, has: c => classes.has(c) },
      setAttribute() {}, querySelector: () => label, remove() {},
    };
    nodes.push(n);
    return n;
  };
  return {
    nodes, label,
    doc: { defaultView: { innerWidth: 1000, innerHeight: 700, matchMedia: () => ({ matches: false }) }, createElement: makeNode },
  };
};

const baseEnv = () => {
  const closed = [];
  return {
    closed,
    d: { closeWindow(k) { closed.push(k); }, openComposer(_t, _k, opts) { this.opened = opts; } },
    s: { paragraphs: [], requests: [], proposals: [], memos: [], draft: {} },
    ctx: {}, config: { publicUrl: 'https://document.example' }, clipboard: { seq: 0 },
    dragHow: '마우스로 끌어', saveButton() {}, focusIn() {}, rectOf() {}, pad: r => r, q() {}, fdoc() {}, inFrame() {},
    frameRect() {}, selectFor: async () => ({ ref: 's0/p1' }), locate: () => ({ ref: 's0/p1', start: 0, end: 5 }), phraseRect() {}, cw() {},
    toolbarShown: () => false, selHas: () => false, motionReduced: () => false,
  };
};

test('가상 커서는 클릭 대상을 향해 반복 이동하고 버튼에는 끌어 선택 모드를 쓰지 않는다', () => {
  const { doc, nodes, label } = fakeDoc();
  const motion = createTutorialMotion({ ownerDocument: doc, append() {} }, { reduced: () => false });
  const target = { x: 420, y: 260, w: 90, h: 36 };
  const pointer = nodes[1];
  // 이동 거리에 따라 도착 시간이 달라진다. 이 버튼에서는 400ms와 900ms 모두 중앙에서 머무는 시각이다.
  const center = `translate3d(${(target.x+target.w/2).toFixed(1)}px,${(target.y+target.h/2).toFixed(1)}px,0)`;
  const frames = [];
  for (let time=0; time<5000; time+=16) {
    motion.update({ rect: target, mode: 'click', press: '보내기' }, time, 1);
    frames.push({ position:pointer.style.transform, click:pointer.classList.has('tour-demo-click') });
  }
  const landed = frames.findIndex(f => f.click && f.position === center);
  assert.ok(landed > 0 && new Set(frames.slice(0,landed).map(f=>f.position)).size > 2, '실제 중간 위치를 거쳐 버튼 중앙을 클릭한다');
  assert.equal(frames[landed+1].position,center,'누른 뒤 중앙에 머문다');
  const left = frames.findIndex((f,i) => i>landed && f.position!==center);
  assert.ok(left>landed && frames.slice(left).some(f=>f.position===center && f.click), '물러났다가 같은 버튼 중앙을 다시 클릭한다');
  assert.equal(pointer.classList.has('tour-demo-press'), true);
  assert.equal(label.textContent, '보내기 클릭');

  // 제목에 '선택'이 들어 있어도 버튼(isControl/press)에는 drag가 아니라 click을 적용한다.
  const buttonSpec = tutorialMotionSpec({ title: '복사할 내용을 직접 선택하기' }, { target, isControl: true });
  assert.equal(buttonSpec.mode, 'click');
  // explicit.motion()이 rect: null을 돌려줘도 target 폴백을 막지 않는다.
  const fallbackSpec = tutorialMotionSpec({ title: '결과 반영', motion: () => ({ rect: null, mode: 'click' }) }, { target, press: '모두 반영' });
  assert.equal(fallbackSpec.rect, target);
  assert.equal(fallbackSpec.mode, 'click');
});

test('결과보고서의 4개 독립 모듈은 개별 조합·제거해도 의존성 오류 없이 실행된다', () => {
  const env = baseEnv();
  const modules = [
    { key: 'edit', moduleId: 'report-ai-edit' },
    { key: 'export', moduleId: 'report-export' },
  ];
  const def = normalizeTutorialDefinition({ version: 1, entryCourseId: 'short-report', courses: [{ id: 'short-report', title: '짧은 보고서 연습', description: '핵심만 연습', sourceId: 'report', enabled: true, modules }] });
  validateTutorialStepReferences(def);
  const steps = buildComposedTutorialSteps({ sourceId: 'report', modules }, env);
  assert.equal(steps.length, 8); // intro + 5 + 1 + finish
  assert.equal(steps[1].moduleTitle, 'AI 문장 수정 (결과보고서)');
  assert.equal(steps[6].moduleTitle, '한/글 파일로 저장 (결과보고서)');
});

test('모듈 경계 전환 시 이전 모듈에서 열린 떠 있는 창(composer·popover·reply)을 자동 정리한다', () => {
  const env = baseEnv();
  // 앞 모듈(table-format)의 결과 반영 단계를 비활성화한 구성에서도 다음 모듈 진입 시 창이 정리되어야 한다.
  const tSteps = describeTutorialModule('table-format').steps;
  const modules = [
    { key: 'table-format', moduleId: 'table-format', steps: [{ key: tSteps[0].stepId, kind: 'builtin', stepId: tSteps[0].stepId }, { key: tSteps[1].stepId, kind: 'builtin', stepId: tSteps[1].stepId, enabled: false }] },
    { key: 'document-proofread', moduleId: 'document-proofread' },
  ];
  const steps = buildComposedTutorialSteps({ sourceId: 'ai-advanced', modules }, env);
  const proofAsk = steps.find(step => step.moduleKey === 'document-proofread');
  env.closed.length = 0;
  proofAsk.enter();
  assert.deepEqual(env.closed, ['composer', 'popover', 'reply']);
});

test('editor-basics·ai-review·clipboard-transfer의 필수 선행 의존성을 저장 전에 검증한다', () => {
  const checkMissingDep = (sourceId, moduleId, skipTitle) => {
    const specs = describeTutorialModule(moduleId).steps;
    const refs = specs.map(s => ({ key: s.stepId, kind: 'builtin', stepId: s.stepId, ...(s.title === skipTitle ? { enabled: false } : {}) }));
    assert.throws(() => validateTutorialStepReferences({ courses: [{ sourceId, modules: [{ key: moduleId, moduleId, steps: refs }] }] }), /준비 단계/);
  };
  checkMissingDep('overview', 'editor-basics', '문장을 직접 고쳐 보기');
  checkMissingDep('overview', 'editor-basics', '메모를 직접 남기기');
  checkMissingDep('ai-requests', 'ai-review', '제안 하나 반영하기');
  checkMissingDep('clipboard', 'clipboard-transfer', '복사할 내용을 직접 선택하기');
});

test('결과보고서·기본 편집의 입력 시연은 모션이 켜져 있을 때 즉시 채우지 않고 타이핑 경로를 사용한다(AI 검토는 보내지 않는 창이라 치지 않는다)', async () => {
  // AI 작업 맡기기(ai-review)는 AI 계약 'prepared' — 요청 창에 지시를 쳐 넣지 않고 [보내기]를 잠근다(tests/tutorial_ai_contract.test.mjs)
  for (const [build, title] of [[buildReportFlow, '3. AI 에게 말하기']]) {
    const env = baseEnv();
    env.s.composer = { phase: 'edit', instruction: '' };
    const step = build(env).find(st => st.title === title);
    step.enter();
    // 모션이 켜져 있으면 동기 호출 직후 전체 문장이 한 번에 박히지 않고 타이핑이 시작된다.
    assert.equal(env.s.composer.tutorialTyping, true, title);
    assert.equal(env.s.composer.instruction, '', title);
    // 단계가 끝나면 타이핑이 중단되도록 정리
    env.s.composer = null;
  }
  const e2 = baseEnv();
  e2.s.paragraphs = [{ ref: 's0/p1', text: '이 문단의 아무 글이나 고쳐 보세요' }];
  const s2 = buildEditorBasics(e2).find(st => st.title === '고친 글 되돌리기');
  assert.equal(typeof s2.press, 'function');
});

test('POST /api/tutorial/start는 사용자가 고른 moduleKeys만 세션에 담아 시작하고 빈 선택은 400을 반환한다', async () => {
  const server = await startServer();
  try {
    const user = server.api('a');
    const started = await user('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'ai-advanced', moduleKeys: ['image-create', 'conclusion'] } });
    const info = await user(`/api/docs/${started.docId}`);
    assert.deepEqual(info.tutorialModules.map(m => m.key), ['image-create', 'conclusion']);
    const bad = await user.res('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'ai-advanced', moduleKeys: ['nonexistent'] } });
    assert.equal(bad.status, 400);
  } finally {
    await server.stop();
  }
});
