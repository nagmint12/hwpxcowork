// node --test tests/tutorial_ai_contract.test.mjs — 튜토리얼의 AI 계약(2026-11-24).
// 튜토리얼은 실제 AI(관리자 공유·본인 연결·유료 API)를 부르지 않는다(2026-11-12 사용자 결정). 모듈마다 web/tutorial-definition.js 의 ai 로
// 'example'(보내면 서버가 예시 답변으로 끝냄) · 'prepared'(보내지 않음 — 미리 넣은 결과만) · 'connect'(연결 안내만) · 'none' 을 밝히고,
// 이 시험이 그 약속을 화면 글·단계·요청 창 잠금·예시 답변 파일·서버 문서 표시까지 한 번에 본다. 모듈을 고치거나 새로 더하면 여기서 걸린다.
// 실제 AI·브라우저·외부 호출 없음(엔진 WASM 도 부르지 않는다).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TUTORIAL_MODULES, TUTORIAL_AI_MODES, DEFAULT_TUTORIAL_DEFINITION } from '../web/tutorial-definition.js';
import { buildComposedTutorialSteps } from '../web/tutorial-modules/compose.js';
import { buildAiReview } from '../web/tutorial-modules/ai-review.js';
import { buildReportFlow } from '../web/tutorial-modules/report-flow.js';
import { tutorialMotionSpec } from '../web/tutorial-motion.js';
import { tutorialWaitText } from '../web/request-wait.js';
import { TUTORIAL_AI_TASKS } from '../web/tutorial-advanced-tasks.js';
import { answerFor, loadSourceAnswers, whenMatches } from '../server/tutorial-advanced.js';
import { Service } from '../server/service.js';
import { TutorialStore as Store } from '../server/tutorial-store.js';
import { createTutorial } from '../server/tutorial.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = Object.fromEntries(TUTORIAL_MODULES.map(m => [m.id, m.ai]));
// 실제 AI 가 처리한다고 읽히는 말 — 예시 답변 문서의 안내에 나오면 안 된다
const REAL_AI = /관리자가 공유한 API|연결된 AI(가|로|에)|유료 API로 처리|AI가 요청을 맡으면/;
// 보내기 단추를 누르라는 안내(press 이름표·글)
const SEND_PRESS = /^(보내기|AI에게 요청|✦ 보내기)$/;

const env = (extra = {}) => {
  const closed = [];
  return {
    closed,
    d: { closeWindow(k) { closed.push(k); }, openComposer(target, kind, opts = {}) { this.s.composer = { phase: 'edit', target, kind, instruction: opts.instruction || '' }; } },
    s: { paragraphs: [{ ref: 's0/p9', text: '예시 문단 A — 본 조사는 2026년 9월에 실시했다.' }], requests: [], proposals: [], memos: [], attachments: [], draft: {} },
    ctx: {}, clipboard: { seq: 0 }, config: { publicUrl: 'https://document.example' }, dragHow: '끌어',
    saveButton() {}, focusIn() {}, rectOf() { return null; }, pad: r => r, q() { return null; }, fdoc() {}, inFrame() { return null; }, frameRect() { return null; },
    selectFor: async () => null, locate: () => null, phraseRect() { return null; }, cw() {}, toolbarShown: () => false, selHas: () => false, toolbarBtn() { return null; },
    motionReduced: () => false, docEnv: () => ({}), ...extra,
  };
};
const bind = e => { e.d.s = e.s; return e; };
const evalText = (v) => { try { return typeof v === 'function' ? String(v() ?? '') : String(v ?? ''); } catch { return ''; } };
// 관리자가 직접 쓰는 'custom'(단계 목록이 구성에 있다)은 빈 모듈로 조합할 수 없어 단계 시험에서 뺀다 — 그 요청도 서버가 예시 답변으로 끝낸다(아래 서버 시험)
const BUILT_IN = TUTORIAL_MODULES.filter(m => m.id !== 'custom');
const stepsOf = (moduleId, e = bind(env())) => {
  const descriptor = TUTORIAL_MODULES.find(m => m.id === moduleId);
  return buildComposedTutorialSteps({ sourceId: descriptor.sourceId || 'report', modules: [{ key: moduleId, moduleId, ...(moduleId === 'guide' ? { title: '안내', text: '안내 글' } : {}) }] }, e);
};

test('모든 모듈이 AI 계약(ai)을 밝힌다 — example·prepared·connect·none 가운데 하나', () => {
  for (const m of TUTORIAL_MODULES) assert.ok(TUTORIAL_AI_MODES.includes(m.ai), `${m.id}: ai=${m.ai}`);
  assert.equal(MODE['ai-review'], 'prepared');
  for (const id of ['report-flow', 'report-ai-edit', 'report-memo-ai', 'report-toc']) assert.equal(MODE[id], 'example', id);
});

test("'example' 모듈의 요청마다 준비된 예시 답변이 있다(없으면 학습자는 '예시 없음'만 본다)", () => {
  // 결과보고서: 글 고치기(T1)·메모 답글(T2)·차례(T3) — report-flow 의 고를 글과 예시 지시로 만든 요청
  const report = loadSourceAnswers(ROOT, 'report').steps || {};
  const reqs = {
    T1: { followUp: null, instruction: '‘보인다’ 말고, 적절한 표현으로', target: { text: '일정 부분 기여한 것으로 보인다' } },
    T2: { followUp: { memoId: 1 }, instruction: '이 메모대로 문장을 고쳐 줘', target: { text: '학생 만족도' } },
    T3: { followUp: null, instruction: '차례 새로고침해줘', target: { text: '<제목 차례>' } },
  };
  for (const [id, r] of Object.entries(reqs)) assert.ok(report[id] && whenMatches(report[id].when, r), `결과보고서 ${id} 예시 답변`);
  // AI 활용 심화·AI로 보고서 만들기: 작업 카드마다 단계 답(tutorialStep)
  for (const task of TUTORIAL_AI_TASKS) assert.ok(answerFor(ROOT, task.id), `작업 ${task.id} 예시 답변`);
});

test("'prepared'(AI 작업 맡기기)는 요청을 보내게 하지 않는다 — 요청 창은 잠그고, 지시를 대신 치지 않고, 가상 커서도 없다", () => {
  const e = bind(env());
  const steps = buildAiReview(e);
  const prep = steps.find(s => s.title === '요청·자료·보낼 곳 확인');
  assert.ok(prep, '요청 창 단계');
  prep.enter();
  assert.equal(e.s.composer?.tutorialPreview, true, '[보내기] 잠금');
  assert.equal(e.s.composer.instruction, '', '지시를 대신 쳐 넣지 않는다');
  assert.equal(e.s.composer.tutorialTyping, undefined);
  assert.equal(prep.action, undefined, '[대신 예시 작성하기] 없음');
  assert.equal(tutorialMotionSpec(prep, { target: { x: 10, y: 10, w: 300, h: 200 } }), null, '가상 커서 없음');
  // 창을 닫았다 다시 열어도 잠근다(그릴 때마다 확인)
  e.s.composer = { phase: 'edit', instruction: '', target: {} };
  prep.open(); assert.equal(e.s.composer.tutorialPreview, true);
  assert.match(evalText(prep.text), /보내지 않습니다/);
  for (const s of steps) {
    const press = evalText(s.press);
    assert.doesNotMatch(press, SEND_PRESS, `${s.title}: 보내기 누르기 안내`);
  }
});

test("'none'·'connect'·'prepared' 모듈에는 [보내기]·[AI에게 요청]을 누르라는 단계가 없다", () => {
  for (const m of BUILT_IN.filter(m => m.ai !== 'example')) {
    for (const s of stepsOf(m.id)) assert.doesNotMatch(evalText(s.press), SEND_PRESS, `${m.id} / ${s.title}`);
  }
});

test('예시 답변 문서의 안내 글은 실제 AI 가 처리한다고 말하지 않는다 — 문서 정보를 읽기 전에도', () => {
  for (const docEnv of [() => ({}), () => ({ ownAi: true, auto: '예시 답변', autoRoute: 'example' })]) {
    for (const m of BUILT_IN.filter(m => m.ai === 'example' || m.ai === 'prepared')) {
      for (const s of stepsOf(m.id, bind(env({ docEnv })))) {
        assert.doesNotMatch(evalText(s.text), REAL_AI, `${m.id} / ${s.title}`);
      }
    }
    const intro = buildReportFlow(bind(env({ docEnv })))[0];
    assert.match(evalText(intro.text), /미리 준비한 예시/, '결과보고서 시작 안내');
  }
  // 서버가 예시를 끈 설정(시험용 config.tutorial.examples:false)을 알릴 때만 관리자 API 문구
  assert.match(evalText(buildReportFlow(bind(env({ docEnv: () => ({ apiOnly: true }) })))[0].text), /관리자가 공유한 API/);
});

test('코스 첫 안내가 모듈 계약대로 말한다 — 결과보고서·AI 활용 심화는 예시 답변, AI 작업 맡기기는 보내지 않음', () => {
  const intro = id => { const c = DEFAULT_TUTORIAL_DEFINITION.courses.find(x => x.id === id); return evalText(buildComposedTutorialSteps(c, bind(env()))[0].text); };
  for (const id of ['report', 'ai-advanced', 'ai-work']) { assert.match(intro(id), /미리 준비한 예시/, id); assert.doesNotMatch(intro(id), REAL_AI, id); }
  assert.match(intro('ai-requests'), /AI 요청은 보내지 않습니다/);
  assert.doesNotMatch(intro('overview'), /예시 답변|보내지 않습니다/);
});

// [2026-12-21] 웹 원본은 루트 web/ 하나다 — 운영 화면이 여는 판 폴더는 scripts/web-release.mjs 가 원본을 그대로 복사해 만든다(web/app-<해시>/).
// 옛 꼴 판 폴더(web/cowork-…, 손으로 고치던 폴더)를 아직 읽는 동안에는 두 곳이 같아야 한다(판 폴더에서만 고친 파일은 tests/web_release.test.mjs 도 잡는다).
// 새 꼴 판 폴더는 사본이므로 견주지 않는다(원본을 고치고 아직 내보내지 않은 동안 다른 것은 정상) — 요청 창 잠금은 원본 ui.js 에서 본다.
test('운영 화면이 여는 판 폴더에도 같은 튜토리얼 코드가 있다', () => {
  const index = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  const bundle = /import\('\/([^/']+)\/app\.js'\)/.exec(index)?.[1];
  if (!bundle) return;   // 판 폴더 없이 web/ 를 바로 여는 구성
  const legacy = bundle.startsWith('cowork-');
  const dir = legacy ? path.join(ROOT, 'web', bundle) : path.join(ROOT, 'web');
  const names = [...fs.readdirSync(path.join(ROOT, 'web')).filter(n => /^tutorial.*\.js$|^request-wait\.js$/.test(n)), ...fs.readdirSync(path.join(ROOT, 'web', 'tutorial-modules')).map(n => `tutorial-modules/${n}`)];
  for (const name of names) {
    const copy = path.join(dir, name);
    if (!legacy || !fs.existsSync(copy)) continue;   // 옛 꼴 판 폴더는 app.js 가 불러오는 파일만 담는다
    assert.equal(fs.readFileSync(copy, 'utf8'), fs.readFileSync(path.join(ROOT, 'web', name), 'utf8'), `${bundle}/${name} 이 web/${name} 과 다르다 — 둘 다 고친다`);
  }
  const ui = fs.readFileSync(path.join(dir, 'ui.js'), 'utf8');
  assert.match(ui, /const canSend = computed\(\(\) => [^\n]*!m\.tutorialPreview/, `${bundle}/ui.js 요청 창 잠금`);
  assert.match(ui, /const routeTip = computed\(\(\) => env\.value\.ownAi \? EXAMPLE_TIP/, `${bundle}/ui.js 보낼 곳 설명`);
});

test('예시 답변 요청의 대기·처리 글은 예시 답변이라고 말한다', () => {
  for (const status of ['pending', 'working']) {
    for (const r of [{ status, route: 'example' }, { status, ownAi: true }, { status }]) {
      const text = tutorialWaitText(r, r.route || r.ownAi ? {} : { ownAi: true });
      assert.match(text, /예시 답변/, JSON.stringify(r));
      assert.doesNotMatch(text, REAL_AI);
    }
  }
});

test('요청 창은 tutorialPreview 면 보내지 않는다(web/ui.js canSend·안내 글)', () => {
  const ui = fs.readFileSync(path.join(ROOT, 'web', 'ui.js'), 'utf8');
  assert.match(ui, /const canSend = computed\(\(\) => [^\n]*!m\.tutorialPreview/);
  assert.match(ui, /if \(m\.tutorialPreview\) return '튜토리얼 연습/);
  // 예시 답변 문서의 보낼 곳 설명은 '연결된 AI'가 아니라 예시 답변
  assert.match(ui, /const routeTip = computed\(\(\) => env\.value\.ownAi \? EXAMPLE_TIP/);
  assert.match(ui, /const routeHelp = computed\(\(\) => env\.value\.ownAi \?/);
});

test('서버: 모든 기본 코스와 모듈 일부만 고른 시작이 예시 답변 문서다(실제 AI 경로 없음)', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-tutorial-ai-contract-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const admin = { name: '관리자', role: 'admin' }; const learner = { name: '김학습', role: 'editor' };
  const config = { tutorialExampleDelayMs: 0, root: ROOT, configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {},
    users: [{ ...admin, token: 'admin-token' }, { ...learner, token: 'learner-token' }],
    tutorial: { shareFrom: [admin.name], shareAgent: 'hwpx-api-worker', provider: 'claude-code', everyone: true, enabled: true } };
  fs.mkdirSync(config.dataDir, { recursive: true });
  const service = new Service({ store: new Store(path.join(tmp, 'store')), config, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } });
  service.agents = { online: () => true, sessions: () => [], sendSession() { return true; }, deliver() { throw new Error('실행기에 전달하면 안 됨'); } };
  const tut = createTutorial({ service, config, pdf: { hwpxOn: () => true } });   // 「PDF를 한글 문서·PPT로 바꾸기」도 본다
  // 「기관 서식 기능」·「PPT 기관 서식 기능」은 기관 서식(·office 문서)이 켜진 서버에만 있다(이 시험 서버는 꺼짐) — 켠 서버는 tests/tutorial_agency_skill.test.mjs·tutorial_agency_pptx.test.mjs
  for (const course of DEFAULT_TUTORIAL_DEFINITION.courses.filter(c => c.id !== 'admin' && !['agency-skill', 'agency-pptx'].includes(c.sourceId))) {
    const picks = [undefined, ...(course.modules.length > 1 ? [[course.modules[0].key], [course.modules.at(-1).key]] : [])];
    for (const moduleKeys of picks) {
      const { docId } = await tut.start(learner, { tutorialId: course.id, ...(moduleKeys ? { moduleKeys } : {}) });
      const meta = service._meta(docId);
      assert.equal(service._exampleDoc(meta), true, `${course.id} ${moduleKeys || ''}: 예시 답변 문서`);
      assert.equal(service._tutorialApiOnly(learner.name, { by: learner.name, tutorial: meta.tutorial, ownAi: true }), false, `${course.id}: 관리자 API 경로 아님`);
    }
  }
});
