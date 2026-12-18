// node --test tests/tutorial_example_doc.test.mjs — 튜토리얼 「예시 문서 작성」(2026-12-15 사용자 지시).
// 빈 문서(tutorial/예시 문서 작성.hwpx)에 지시 하나를 보내면 미리 준비한 예시 답변(tutorial/example-doc-answers.json)이 5쪽 예시 논문을
// 제안으로 넣는다 — 실제 AI·API 를 부르지 않는다. 같은 답으로 만든 '[튜토리얼] 예시 문서 작성' 묶음(server/examples/tutorial-example-doc —
// 개인용 앱·Pages 문서함에 처음부터 들어가는 '반영 직전' 문서)도 본다. 임시 data 폴더만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { TutorialStore as Store } from '../server/tutorial-store.js';
import { createTutorial, appTutorialDefinition } from '../server/tutorial.js';
import { EXAMPLE_AGENT, loadSourceAnswers } from '../server/tutorial-advanced.js';
import { seedExampleDocs, EXAMPLES_DIR } from '../server/example-docs.js';
import { DEFAULT_TUTORIAL_DEFINITION, TUTORIAL_MODULES } from '../web/tutorial-definition.js';
import { buildComposedTutorialSteps, describeTutorialModule } from '../web/tutorial-modules/compose.js';
import { EXAMPLE_DOC_PROMPT, EXAMPLE_DOC_STEP } from '../web/tutorial-modules/example-doc.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const admin = { name: '관리자', role: 'admin', token: 'admin-token' };
const BUNDLE = path.join(EXAMPLES_DIR, 'tutorial-example-doc');

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-tutorial-exdoc-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const config = { tutorialExampleDelayMs: 0, root: ROOT, configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {},
    users: [admin], tutorial: { enabled: true, everyone: true } };
  fs.mkdirSync(config.dataDir, { recursive: true });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, config, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } });
  return { tmp, config, store, service, tut: createTutorial({ service, config }) };
}

test('모듈·코스·예시 답 파일이 서로 맞는다', () => {
  assert.equal(TUTORIAL_MODULES.find((m) => m.id === 'example-doc').ai, 'example');
  const course = DEFAULT_TUTORIAL_DEFINITION.courses.find((c) => c.id === 'example-doc');
  assert.equal(course.sourceId, 'example-doc');
  // 2026-12-15 오후 사용자 지시: 개인용 앱·Pages 메뉴는 결과보고서·AI로 보고서 만들기·기관 서식 기능·AI 연결·관리자 참고 — 이 과정은 목록에 남고 꺼짐(문서는 예시로 넣는다)
  assert.equal(appTutorialDefinition().courses.find((c) => c.id === 'example-doc')?.enabled, false, '개인용 앱 튜토리얼 목록에 있고 꺼짐');
  const answers = loadSourceAnswers(ROOT, 'example-doc');
  assert.equal(answers.instruction, EXAMPLE_DOC_PROMPT, '화면이 입력하는 지시 = 원래 요청의 지시');
  assert.ok(answers.steps[EXAMPLE_DOC_STEP]?.calls?.length);
  assert.doesNotMatch(JSON.stringify(answers), /공유자/);
  // 단계 셋: 지시 입력 → 진행 → 예시 답변 생성
  assert.deepEqual(describeTutorialModule('example-doc').steps.map((s) => s.title), ['지시 입력', '진행', '예시 답변 생성']);
  const steps = buildComposedTutorialSteps(course, { d: {}, s: { requests: [], proposals: [], paragraphs: [] }, ctx: {}, rectOf() {}, pad: (r) => r, q() { return null; } });
  assert.match(String(steps[0].text), /미리 준비한 예시/);
});

test('튜토리얼: 지시를 보내면 예시 답변이 5쪽 예시 논문을 제안으로 넣는다 — 지시를 고쳐 써도 같은 예시, 실제 AI 없음', async (t) => {
  const s = setup(t);
  const started = await s.tut.start(admin, { tutorialId: 'example-doc' });
  const id = started.docId;
  assert.equal(s.store.readMeta(id).tutorialOwnAi, true);
  const res = await s.service.createRequest(id, { kind: 'instruct', target: { scope: 'document', refs: [] }, instruction: '아무렇게나 고쳐 쓴 지시', tutorialStep: EXAMPLE_DOC_STEP }, admin);
  assert.deepEqual([res.route, res.request.status], ['example', 'done'], res.request.error || '');
  const meta = s.service._meta(id);
  const r = meta.requests.at(-1);
  assert.equal(r.handledBy, EXAMPLE_AGENT);
  const props = meta.proposals.filter((p) => p.rid === r.rid);
  assert.ok(props.length >= 50, `제안 ${props.length}건`);
  assert.ok(props.every((p) => p.status === 'pending'), '반영 전 — 모두 대기');
  assert.ok(props.some((p) => p.type === 'figure') && props.filter((p) => p.type === 'table').length === 2, '그림 1·표 2');
  // 지시 글로도 같은 답을 고른다(단계 번호 없이 — 학습자가 [보내기] 대신 도구 막대로 맡긴 요청)
  const free = await s.service.createRequest(id, { kind: 'instruct', target: { scope: 'document', refs: [] }, instruction: '기관서식 논문을 써 줘' }, admin);
  assert.equal(free.request.status, 'done');
  // 모두 반영하면 제목·참고문헌까지 본문에 들어간다
  for (const p of props) await s.service.applyProposal(id, p.pid, admin);
  const text = (await s.store.doc(id)).paragraphs({ view: 'final' }).map((p) => p.text).join('\n');
  assert.match(text, /기관서식 기능과 업무효율성의 관계/);
  assert.match(text, /참고문헌/);
  assert.equal(s.service._meta(id).proposals.filter((p) => p.rid === r.rid && p.status !== 'applied').length, 0, '모든 제안이 반영된다');
});

test("기본 포함 문서 '[튜토리얼] 예시 문서 작성': 반영 직전 상태로 들어가고 모두 반영된다 — 요청자는 넣을 때 앱 주인('{{OWNER}}', 2026-12-18: 고정 이름이면 주인에게 남의 작업이라 [반영]이 숨었다)", async (t) => {
  const text = fs.readFileSync(path.join(BUNDLE, 'example.json'), 'utf8');
  assert.doesNotMatch(text, /공유자|ChatGPT|Codex/);
  const b = JSON.parse(text);
  assert.equal(b.title, '[튜토리얼] 예시 문서 작성');
  assert.ok(b.requests.every((r) => r.by === '{{OWNER}}' && !r.tutorialStep && !r.example && !r.ownAi));
  assert.ok(b.proposals.every((p) => p.by.startsWith('{{OWNER}}(')), '제안 작성자 = 주인(예시 답변)');
  assert.ok(Number.isInteger(b.rev) && b.rev >= 2, '이름 칸을 바꾼 판 — 1 판을 넣은 곳에서 바꿔 넣는다');
  const s = setup(t);
  s.config.examples = { seed: true };
  const seeded = await seedExampleDocs({ service: s.service, config: s.config });
  assert.deepEqual(seeded.errors, []);
  const id = seeded.seeded.find((x) => x.exampleId === 'tutorial-example-doc')?.id;
  assert.ok(id);
  const meta = s.service._meta(id);
  assert.equal(meta.title, '[튜토리얼] 예시 문서 작성');
  assert.ok(!meta.tutorialSession && !meta.tutorial && !meta.tutorialOwnAi, '문서함의 보통 문서(튜토리얼 모드가 아님)');
  assert.ok(meta.requests.every((r) => r.by === admin.name) && !JSON.stringify(meta).includes('{{OWNER}}'), '요청자 = 앱 주인 — 주인의 AI 작업이라 [반영] 단추가 보인다');
  const pending = meta.proposals.filter((p) => p.status === 'pending');
  assert.ok(pending.length >= 50);
  for (const p of pending) await s.service.applyProposal(id, p.pid, admin);
  assert.equal(s.service._meta(id).proposals.filter((p) => p.status !== 'applied').length, 0, '모두 반영된다(서식 지문 맞음)');
  const all = (await s.store.doc(id)).paragraphs({ view: 'final' }).map((p) => p.text).join('\n');
  assert.match(all, /기관서식 기능과 업무효율성의 관계/);
});
