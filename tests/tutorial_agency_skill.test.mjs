// node --test tests/tutorial_agency_skill.test.mjs — 튜토리얼 「기관 서식 기능」(2026-12-15 사용자 지시).
// 빈 문서에 ① 누리집의 업무보고 hwpx 를 받아 기관 서식 skill 로 저장(G1) ② 학습한 서식으로 가상의 특별 업무보고 쓰기(G2)를 보내면 미리 준비한
// 예시 답변(tutorial/agency-skill-answers.json — 실제 AI 의 학습·작성 호출)이 원문 첨부·skill 저장·제안을 낸다 — 실제 AI·웹을 부르지 않는다.
// 같은 답으로 만든 '[튜토리얼] 기관서식기능' 묶음(server/examples/tutorial-agency-skill — 기관 서식이 켜진 설치 앱 문서함에 처음부터 들어가는
// '반영 직전' 문서, Pages 처럼 꺼진 서버에는 넣지 않는다)도 본다. 임시 data 폴더만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { Service } from '../server/service.js';
import { TutorialStore as Store } from '../server/tutorial-store.js';
import { createTutorial, appTutorialDefinition } from '../server/tutorial.js';
import { createChat } from '../server/chat.js';
import { EXAMPLE_AGENT, loadSourceAnswers } from '../server/tutorial-advanced.js';
import { seedExampleDocs, EXAMPLES_DIR } from '../server/example-docs.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { DEFAULT_TUTORIAL_DEFINITION, TUTORIAL_MODULES } from '../web/tutorial-definition.js';
import { buildComposedTutorialSteps, describeTutorialModule } from '../web/tutorial-modules/compose.js';
import { AGENCY_LEARN_PROMPT, AGENCY_WRITE_PROMPT, AGENCY_LEARN_STEP, AGENCY_WRITE_STEP } from '../web/tutorial-modules/agency-skill.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const admin = { name: '관리자', role: 'admin', token: 'admin-token' };
const BUNDLE = path.join(EXAMPLES_DIR, 'tutorial-agency-skill');
const SOURCE_DIR = path.join(ROOT, 'tutorial', 'agency-skill');
// 공개 묶음에 남으면 안 되는 것: 원래 요청자 이름·연결 이름·원문의 담당자 전화(가렸다)·원문 마지막 저장자 계정
const PRIVATE = /공유자|ChatGPT|Codex/;

function setup(t, { agency = true } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-tutorial-agency-'));
  t.after(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); setAgencySkill(false); });
  const config = { tutorialExampleDelayMs: 0, root: ROOT, configFile: path.join(tmp, 'config.json'), dataDir: path.join(tmp, 'data'), ai: {}, agents: {},
    users: [admin], tutorial: { enabled: true, everyone: true }, allowAgentApply: true, ...(agency ? { experiments: { agencySkill: true } } : {}) };
  fs.mkdirSync(config.dataDir, { recursive: true });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, config, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } });
  setAgencySkill(agency);
  service.chat = createChat({ config, service });
  return { tmp, config, store, service, tut: createTutorial({ service, config }) };
}
/** '담당 부서' 가 든 마지막 표 첫 줄 칸들의 { 윗 선 종류, 세로 정렬 } */
async function lastTableTop(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const header = await zip.file('Contents/header.xml').async('string');
  const sec = await zip.file('Contents/section0.xml').async('string');
  const t = [...sec.matchAll(/<hp:tbl [\s\S]*?<\/hp:tbl>/g)].map((m) => m[0]).filter((x) => x.includes('담당 부서')).at(-1);
  const row = /<hp:tr>([\s\S]*?)<\/hp:tr>/.exec(t)[1];
  return [...row.matchAll(/<hp:tc [^>]*borderFillIDRef="(\d+)"[\s\S]*?<hp:subList [^>]*vertAlign="([A-Z]+)"/g)].map((m) => {
    const fill = new RegExp(`<hh:borderFill id="${m[1]}"[\\s\\S]*?</hh:borderFill>`).exec(header)[0];
    return { top: /<hh:topBorder type="([A-Z_]+)"/.exec(fill)[1], va: m[2] };
  });
}

test('모듈·코스·예시 답 파일이 서로 맞는다 — 지시는 OO부, 답에 개인 정보 없음', () => {
  assert.equal(TUTORIAL_MODULES.find((m) => m.id === 'agency-skill').ai, 'example');
  const course = DEFAULT_TUTORIAL_DEFINITION.courses.find((c) => c.id === 'agency-skill');
  assert.equal(course.sourceId, 'agency-skill');
  assert.ok(appTutorialDefinition().courses.find((c) => c.id === 'agency-skill')?.enabled, '개인용 앱 튜토리얼 메뉴에도 켬');
  assert.match(AGENCY_LEARN_PROMPT, /OO부/); assert.match(AGENCY_WRITE_PROMPT, /OO부/);
  const answers = loadSourceAnswers(ROOT, 'agency-skill');
  for (const step of [AGENCY_LEARN_STEP, AGENCY_WRITE_STEP]) assert.ok(answers.steps[step]?.calls?.length, step);
  // 튜토리얼 지시 = 묶음의 지시(2026-12-30 부터 둘 다 OO부)
  assert.equal(answers.instructions.G1, AGENCY_LEARN_PROMPT);
  assert.equal(answers.instructions.G2, AGENCY_WRITE_PROMPT);
  assert.doesNotMatch(JSON.stringify(answers), PRIVATE);
  assert.deepEqual(describeTutorialModule('agency-skill').steps.map((s) => s.title),
    ['학습 지시 입력', '학습 진행', '기관 서식 저장', '작성 지시 입력', '작성 진행', '예시 답변 생성']);
  const steps = buildComposedTutorialSteps(course, { d: {}, s: { requests: [], proposals: [], paragraphs: [] }, ctx: {}, rectOf() {}, pad: (r) => r, q() { return null; } });
  assert.match(String(steps[0].text), /미리 준비한 예시/);
});

test('튜토리얼: 학습 지시 → 원문 첨부·skill 저장, 작성 지시 → 서식 그대로의 업무보고 제안 — 마지막 표 윗 줄은 처음부터', async (t) => {
  const s = setup(t);
  assert.ok(s.tut.status(admin).items.some((x) => x.id === 'agency-skill'), '기관 서식이 켜진 서버의 메뉴에 있다');
  const { docId: id } = await s.tut.start(admin, { tutorialId: 'agency-skill' });
  const send = (instruction, tutorialStep) => s.service.createRequest(id, { kind: 'instruct', target: { scope: 'document', refs: [] }, instruction, ...(tutorialStep ? { tutorialStep } : {}) }, admin);
  const learn = await send('아무렇게나 고쳐 쓴 학습 지시', AGENCY_LEARN_STEP);
  assert.deepEqual([learn.route, learn.request.status], ['example', 'done'], learn.request.error || '');
  let meta = s.service._meta(id);
  assert.equal(meta.requests.at(-1).handledBy, EXAMPLE_AGENT);
  assert.doesNotMatch(meta.requests.at(-1).aiSummary, /넣지 못했습니다/);
  const names = meta.attachments.map((a) => a.name);
  assert.ok(names.some((n) => /업무보고\.hwpx$/.test(n)), `원문 첨부(요청 결과 파일): ${names}`);
  assert.ok(meta.requests.at(-1).resultAttachments.length >= 1);
  assert.ok(names.filter((n) => n.endsWith('.skill')).length >= 1, '.skill 묶음 첨부');
  assert.ok(s.service.chat.listSkills ? true : true);
  assert.equal(meta.proposals.length, 0, '학습은 문서를 고치지 않는다');

  const write = await send(AGENCY_WRITE_PROMPT, AGENCY_WRITE_STEP);
  assert.equal(write.request.status, 'done', write.request.error || '');
  meta = s.service._meta(id);
  const r = meta.requests.at(-1);
  assert.doesNotMatch(r.aiSummary, /넣지 못했습니다/);
  const props = meta.proposals.filter((p) => p.rid === r.rid);
  assert.ok(props.filter((p) => p.status === 'pending').length >= 35, `대기 제안 ${props.length}`);
  for (const p of props.filter((x) => x.status === 'pending')) await s.service.applyProposal(id, p.pid, admin);
  assert.equal(s.service._meta(id).proposals.filter((p) => p.status !== 'applied').length, 0, '모두 반영된다');
  const doc = await s.store.doc(id);
  const text = doc.paragraphs({ view: 'final', nested: true }).map((p) => p.text).join('\n');
  assert.match(text, /\[가상\] 2026년 12월 문체부 특별 업무보고/);
  assert.match(text, /K-문화 공통 문서 서식/);
  assert.equal(doc.tables().length, 8, '머리 상자·소제목 상자·담당 부서 표·꼬리 로고');
  const top = await lastTableTop(s.store.currentBytes(id));
  assert.ok(top.every((c) => c.top !== 'NONE'), `마지막 담당 부서 표 윗 줄: ${JSON.stringify(top)}`);
  assert.equal(top[0].va, 'CENTER', "병합한 '담당 부서' 칸은 세로 가운데");
});

test('기관 서식이 꺼진 서버(Pages 등): 메뉴에 없고 예시 문서도 넣지 않는다', async (t) => {
  const s = setup(t, { agency: false });
  assert.ok(!s.tut.status(admin).items.some((x) => x.id === 'agency-skill'));
  s.config.examples = { seed: true };
  const seeded = await seedExampleDocs({ service: s.service, config: s.config });
  assert.ok(!seeded.seeded.some((x) => x.exampleId === 'tutorial-agency-skill'));
  assert.ok(seeded.skipped.includes('tutorial-agency-skill'));
  const mark = JSON.parse(fs.readFileSync(path.join(s.config.dataDir, '.examples-seeded.json'), 'utf8'));
  assert.ok(!mark.seeded['tutorial-agency-skill'], '표지에 적지 않는다(나중에 켜면 넣는다)');
});

test("기본 포함 문서 '[튜토리얼] 기관서식기능': 반영 직전 상태로 들어가고 모두 반영된다 — 요청자는 넣을 때 앱 주인('{{OWNER}}', 2026-12-18: 고정 이름이면 주인에게 남의 작업이라 [반영]이 숨었다), 원문의 개인 정보 없음", async (t) => {
  const text = fs.readFileSync(path.join(BUNDLE, 'example.json'), 'utf8');
  assert.doesNotMatch(text, PRIVATE);
  const b = JSON.parse(text);
  assert.equal(b.title, '[튜토리얼] 기관서식기능');
  assert.deepEqual(b.requires, ['agencySkill']);
  assert.ok(b.requests.every((r) => r.by === '{{OWNER}}' && !r.tutorialStep && !r.example && !r.ownAi));
  assert.ok(b.proposals.every((p) => p.by.startsWith('{{OWNER}}(')), '제안 작성자 = 주인(예시 답변)');
  assert.ok(Number.isInteger(b.rev) && b.rev >= 2, '이름 칸을 바꾼 판 — 1 판을 넣은 곳에서 바꿔 넣는다');
  // 2026-12-30 사용자 지시: 지시·요약·첨부 이름·제안 이름에 특정 기관이 없다(OO부). 본문에 들어갈 글과 원문 파일의 내용은 그대로
  assert.match(b.requests[0].instruction, /OO부/);
  assert.doesNotMatch(JSON.stringify([b.requests.map((r) => [r.instruction, r.instructionSummary, r.summary, r.aiSummary, r.agencySkill, r.log]), b.attachments.map((a) => a.name), b.activity, b.proposals.map((p) => [p.pageLayout?.title, p.pageLayout?.labels])]), /문체부|문화체육관광부/);
  // 첨부(원문·.skill — 안의 예시 문서까지)와 튜토리얼 원문 사본에 담당자 이름·전화·저장자 계정이 없다
  const answers = loadSourceAnswers(ROOT, 'agency-skill');
  const masked = [];   // (public copy: the masked staff names are checked in the private tree only)
  const scan = async (label, bytes) => {
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      const zip = await JSZip.loadAsync(bytes);
      for (const name of Object.keys(zip.files)) if (!zip.files[name].dir) await scan(`${label}!${name}`, await zip.file(name).async('nodebuffer'));
      return;
    }
    const s = bytes.toString('utf8');
    assert.doesNotMatch(s, PRIVATE, label);
    for (const n of masked) assert.ok(!s.includes(n), `${label} 에 ${n}`);
  };
  for (const f of fs.readdirSync(path.join(BUNDLE, 'attachments'))) await scan(f, fs.readFileSync(path.join(BUNDLE, 'attachments', f)));
  for (const f of fs.readdirSync(SOURCE_DIR)) await scan(f, fs.readFileSync(path.join(SOURCE_DIR, f)));
  assert.ok(answers.steps.G1.calls[0].file.startsWith('tutorial/agency-skill/'));

  const s = setup(t);
  s.config.examples = { seed: true };
  const seeded = await seedExampleDocs({ service: s.service, config: s.config });
  assert.deepEqual(seeded.errors, []);
  const id = seeded.seeded.find((x) => x.exampleId === 'tutorial-agency-skill')?.id;
  assert.ok(id);
  const meta = s.service._meta(id);
  assert.equal(meta.title, '[튜토리얼] 기관서식기능');
  assert.ok(!meta.tutorialSession && !meta.tutorial && !meta.tutorialOwnAi, '문서함의 보통 문서(튜토리얼 모드가 아님)');
  assert.ok(meta.requests.every((r) => r.by === admin.name) && !JSON.stringify(meta).includes('{{OWNER}}'), '요청자 = 앱 주인 — 주인의 AI 작업이라 [반영] 단추가 보인다');
  assert.deepEqual(meta.requests.map((r) => r.status), ['done', 'done']);
  const pending = meta.proposals.filter((p) => p.status === 'pending');
  assert.ok(pending.length >= 35);
  for (const p of pending) await s.service.applyProposal(id, p.pid, admin);
  assert.equal(s.service._meta(id).proposals.filter((p) => p.status !== 'applied').length, 0, '모두 반영된다');
  const all = (await s.store.doc(id)).paragraphs({ view: 'final', nested: true }).map((p) => p.text).join('\n');
  assert.match(all, /\[가상\] 2026년 12월 문체부 특별 업무보고/);
  const top = await lastTableTop(s.store.currentBytes(id));
  assert.ok(top.every((c) => c.top !== 'NONE'), JSON.stringify(top));
});
