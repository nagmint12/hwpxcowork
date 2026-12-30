// 예시 문서 넣기(server/example-docs.js — 2026-12-02)와 개인용 앱의 간소 튜토리얼 구성(server/tutorial.js appTutorialDefinition) 시험.
// 임시 data·config·빈 포트 서버만 쓴다(진짜 config.json·data/ 는 읽지도 쓰지도 않는다). 모의 AI 도 부르지 않는다(AI 끔).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { startServer, root } from './helpers/server.mjs';
import { seedExampleDocs, exampleIds, seedIds, personalize, EXAMPLES_DIR, SEED_MARK } from '../server/example-docs.js';
import { appTutorialDefinition, APP_TUTORIAL_COURSES } from '../server/tutorial.js';
import { normalizeTutorialDefinition, defaultTutorialDefinition } from '../web/tutorial-definition.js';
import { validateTutorialStepReferences } from '../web/tutorial-modules/compose.js';
import { personalConfig } from '../deploy/portable/personal.mjs';
import { installedExamplesConfig, installedTutorialConfig } from '../server/config.js';

const TITLE = '[예시] 5페이지 논문작성';
// 2026-12-15 사용자 지시: 처음 넣는 예시 = 반영 직전 튜토리얼 문서 둘(server/examples/seed.json) — paper-5p 는 묶음에만 남고 config.examples.ids 로만 넣는다
// 2026-12-21 사용자 지시: 셋째 '[예시] HWPX Cowork 소개 논문'(example-cowork-paper — tests/example_cowork_paper.test.mjs)
const FIRST = ['[튜토리얼] 예시 문서 작성', '[튜토리얼] 기관서식기능', '[예시] HWPX Cowork 소개 논문', '[예시] 데이터로 읽는 대학과 AI (가상보고서)'];
const OWNER = '홍길동';
// 배포 묶음의 개인 정보 검사(scripts/package-portable.mjs PRIVATE_TERMS)와 같은 낱말 + 원본에 있던 이름·연결 이름
const PRIVATE = [/ChatGPT\s*\(?Edu\)?/, /공유자/, /[\w.+-]+@(?:gmail|naver|daum)\.com/i,
  /[A-Za-z]:[\\/]+Users[\\/]+\w/, /개인 키/];

test('예시 묶음: 개인 정보 없음 · 첨부 모두 있음 · 대기 제안 69건(거둔 27건) · 사람 이름 자리는 {{OWNER}}', () => {
  assert.deepEqual(exampleIds(), ['example-cowork-paper', 'example-data-ai-report', 'paper-5p', 'tutorial-agency-pptx', 'tutorial-agency-skill', 'tutorial-example-doc']);   // 2026-12-15 '[튜토리얼] 예시 문서 작성'(tests/tutorial_example_doc.test.mjs)·'[튜토리얼] 기관서식기능'(tests/tutorial_agency_skill.test.mjs — 기관 서식이 켜진 서버에만)
  assert.deepEqual(seedIds(), ['tutorial-example-doc', 'tutorial-agency-skill', 'example-cowork-paper', 'example-data-ai-report', 'tutorial-agency-pptx'], '처음 넣는 것은 seed.json 의 다섯 — 넷째는 가상보고서(2026-12-30, tests/example_data_ai_report.test.mjs), 다섯째는 PPTX(2026-12-29, tests/example_agency_pptx.test.mjs · office 가 꺼진 서버에는 없다)(차례 = seed.json — Pages 첫 방문은 첫 것)');
  assert.deepEqual(seedIds(EXAMPLES_DIR, { examples: { seed: true, ids: ['paper-5p', 'nope'] } }), ['paper-5p'], 'config.examples.ids 가 이긴다(없는 id 는 뺀다)');
  const dir = path.join(EXAMPLES_DIR, 'paper-5p');
  const text = fs.readFileSync(path.join(dir, 'example.json'), 'utf8');
  for (const re of PRIVATE) assert.ok(!re.test(text), `example.json 에 ${re} 흔적`);
  for (const f of fs.readdirSync(path.join(dir, 'attachments'))) {
    if (/\.(svg|txt)$/.test(f)) { const t = fs.readFileSync(path.join(dir, 'attachments', f), 'utf8'); for (const re of PRIVATE) assert.ok(!re.test(t), `${f} 에 ${re} 흔적`); }
  }
  const b = JSON.parse(text);
  assert.equal(b.format, 1); assert.equal(b.title, TITLE);
  for (const a of b.attachments) assert.ok(fs.existsSync(path.join(dir, 'attachments', a.file)), `첨부 ${a.file}`);
  assert.equal(b.attachments.length, 10);
  assert.equal(b.proposals.filter((p) => p.status === 'pending').length, 69);
  assert.equal(b.proposals.filter((p) => p.status === 'withdrawn').length, 27);
  assert.ok(b.requests.every((r) => r.by === '{{OWNER}}' && r.memoId == null && r.claim == null && r.usage === undefined));
  assert.ok(b.proposals.every((p) => p.by.startsWith('{{OWNER}}(')), '제안 작성자 = 주인(AI 이름) — 주인이 자기 요청의 제안을 반영·거절할 수 있게');
  // 이름·시각 바꾸기는 깊은 사본(묶음 원본을 고치지 않음)
  const p = personalize({ by: '{{OWNER}}(예시 AI)', at: '2026-01-01T00:00:00.000Z', n: 3 }, { owner: OWNER, shiftMs: 60000 });
  assert.deepEqual(p, { by: `${OWNER}(예시 AI)`, at: '2026-01-01T00:01:00.000Z', n: 3 });
});

test('설정이 켜지지 않으면 넣지 않는다 — 개인용 앱 첫 설정만 examples.seed', async () => {
  assert.equal(await seedExampleDocs({ service: null, config: {} }), null);
  assert.equal(await seedExampleDocs({ service: null, config: { examples: { seed: 'yes' } } }), null);
  const example = JSON.parse(fs.readFileSync(path.join(root, 'config.example.json'), 'utf8'));
  assert.equal(example.examples, undefined, '중앙 서버 예제 설정에는 없다');
  assert.equal(personalConfig(example, { name: '나', port: 8790, token: 't'.repeat(32) }).examples.seed, true);
});

test('설치한 앱(Windows 앱·설치 도우미)의 예전 프로필: examples 칸이 없으면 seed 켬, seed:false 는 그대로 — 중앙 서버는 그대로', () => {
  const saved = process.env.HWPX_COWORK_DESKTOP_MANAGED;
  try {
    delete process.env.HWPX_COWORK_DESKTOP_MANAGED;
    assert.equal(installedExamplesConfig({}), undefined, '중앙 서버(운영): 칸이 없으면 없음');
    assert.deepEqual(installedExamplesConfig({ installation: { guided: true } }), { seed: true, formats: true }, '설치 도우미 프로필 — 기본 보고서 서식까지(2026-12-30)');
    assert.deepEqual(installedExamplesConfig({ installation: { guided: true }, examples: { seed: false } }), { seed: false });
    assert.deepEqual(installedTutorialConfig({ tutorial: { enabled: true, provider: 'x' } }, root), { enabled: true, provider: 'x' }, '중앙 서버 튜토리얼 설정 그대로');
    process.env.HWPX_COWORK_DESKTOP_MANAGED = '1';
    assert.deepEqual(installedExamplesConfig({}), { seed: true, formats: true }, 'Windows 앱이 띄운 서버');
    assert.deepEqual(installedExamplesConfig({ examples: { seed: false } }), { seed: false }, '명시적으로 끈 것은 그대로');
    // 튜토리얼: 예전 판이 남긴 { enabled:false } 와, 튜토리얼 설정을 고쳐 저장한 예전 프로필(preset 칸 없음) 모두 간소 구성. preset 을 적었으면 그대로
    assert.equal(installedTutorialConfig({ tutorial: { enabled: false } }, root).preset, 'app');
    assert.equal(installedTutorialConfig({ tutorial: { enabled: true, provider: 'x' } }, root).preset, 'app');
    assert.equal(installedTutorialConfig({ tutorial: { enabled: true, preset: 'full' } }, root).preset, 'full');
  } finally {
    if (saved === undefined) delete process.env.HWPX_COWORK_DESKTOP_MANAGED; else process.env.HWPX_COWORK_DESKTOP_MANAGED = saved;
  }
});

test('예전 판에서 업데이트(문서가 있는 데이터 폴더·examples 칸 없는 설정): 설치한 앱으로 켜면 예시를 한 번 넣는다 · seed:false 면 넣지 않는다', { timeout: 240000 }, async (t) => {
  // 1) 중앙 서버처럼(설치 표시 없음) 켜서 문서를 하나 올린다 — 예시는 넣지 않는다(운영 그대로)
  const srv = await startServer({ users: [{ name: OWNER, role: 'admin' }], config: { tutorial: { enabled: false } } });
  t.after(() => srv.stop());
  const admin = srv.api('admin');
  const examples = async () => (await admin('/api/docs')).filter((d) => FIRST.includes(d.title) || d.title === TITLE);
  const own = await admin('/api/docs', { method: 'POST', body: fs.readFileSync(path.join(root, 'tests', 'fixtures', 'tool_memo_tracked.hwpx')), headers: { 'x-file-name': 'existing.hwpx' } });
  assert.equal((await examples()).length, 0, '중앙 서버(설치 표시 없음)는 넣지 않는다');
  assert.ok(!fs.existsSync(path.join(srv.dataDir, SEED_MARK)));
  // 2) 예전 판 설치 도우미가 만든 설정(installation.guided, examples 칸 없음)으로 다시 켠다 = 업데이트 뒤 첫 실행
  const cfg = JSON.parse(fs.readFileSync(srv.configPath, 'utf8'));
  assert.equal(Object.hasOwn(cfg, 'examples'), false);
  fs.writeFileSync(srv.configPath, JSON.stringify({ ...cfg, installation: { guided: true, mode: 'personal' } }, null, 1));
  await srv.restart();
  const seeded = await examples();
  assert.deepEqual(seeded.map((d) => d.title).sort(), [...FIRST].sort(), '업데이트 뒤 첫 실행에 예시 넷(설치 앱은 기관 서식 켬 — paper-5p 는 넣지 않는다)');
  for (const d of seeded) assert.ok((await admin(`/api/docs/${d.id}/proposals?status=pending`)).length > 0, `${d.title}: 반영 직전(대기 제안)`);
  assert.ok((await admin('/api/docs')).some((d) => d.id === own.id), '있던 문서는 그대로');
  assert.ok(!Object.hasOwn(JSON.parse(fs.readFileSync(srv.configPath, 'utf8')), 'examples'), '설정 파일은 고치지 않는다');
  await srv.restart();
  assert.equal((await examples()).length, 4, '다시 켜도 넷');
  await admin(`/api/docs/${seeded[0].id}`, { method: 'DELETE' });
  await srv.restart();
  assert.equal((await examples()).length, 3, '지운 것은 다시 넣지 않는다');

  // 3) Windows 앱이 띄운 서버라도 examples: { seed: false } 면 넣지 않는다
  const off = await startServer({ users: [{ name: OWNER, role: 'admin' }], config: { tutorial: { enabled: false }, examples: { seed: false } }, env: { HWPX_COWORK_DESKTOP_MANAGED: '1' } });
  t.after(() => off.stop());
  assert.equal((await off.api('admin')('/api/docs')).filter((d) => d.title === TITLE || FIRST.includes(d.title)).length, 0, 'seed:false');
  assert.ok(!fs.existsSync(path.join(off.dataDir, SEED_MARK)));
});

test('개인용 앱 기본 튜토리얼 구성 — 결과보고서·AI로 보고서 만들기·기관 서식 기능·PPT 기관 서식 기능(2026-12-29 사용자 지시)·PDF 바꾸기·AI 연결만 켜짐(관리자 참고는 2026-12-30 사용자 지시로 끔)(차례 = 2026-12-15 사용자 지시, 제목은 기본 구성 그대로)', () => {
  const d = normalizeTutorialDefinition(appTutorialDefinition());
  validateTutorialStepReferences(d);
  const on = d.courses.filter((c) => c.enabled);
  assert.deepEqual(on.map((c) => c.id), ['report', 'ai-work', 'agency-skill', 'agency-pptx', 'pdf-convert', 'ai-connect']);
  assert.equal(d.courses.find((c) => c.id === 'example-doc')?.enabled, false, '예시 문서 작성은 목록에 남고 꺼짐');
  const base = defaultTutorialDefinition();
  for (const c of on) assert.equal(c.title, base.courses.find((x) => x.id === c.id).title);
  assert.deepEqual(d.courses.map((c) => c.id), APP_TUTORIAL_COURSES.map(([id]) => id));
  assert.equal(d.courses.find((c) => c.id === 'ai-work').modules.find((m) => m.moduleId === 'document-proofread').motion, false);
  assert.equal(d.entryCourseId, 'report');
  // 전체 기본 구성(중앙 서버)은 그대로
  assert.ok(base.courses.filter((c) => c.enabled).length > 5);
});

test('개인용 앱 서버: 처음 켜면 예시 문서가 개인 문서함에 — 대기 제안 반영 · 한 번만 · 지우면 다시 넣지 않음 · 튜토리얼 넷', { timeout: 240000 }, async (t) => {
  const srv = await startServer({
    users: [{ name: OWNER, role: 'admin' }],
    // paper-5p 묶음의 넣기·반영을 보려고 ids 로 고른다(기본으로는 넣지 않는다 — 위 seedIds)
    config: { examples: { seed: true, ids: ['paper-5p'] }, tutorial: { enabled: false }, documents: { defaultEditMode: 'realtime' }, changeRequests: { requireApprovals: 0, allowDirectApply: true } },
    env: { HWPX_COWORK_DESKTOP_MANAGED: '1' },
  });
  t.after(() => srv.stop());
  const admin = srv.api('admin');
  const findDocs = async () => (await admin('/api/docs')).filter((d) => d.title === TITLE);

  const docs = await findDocs();
  assert.equal(docs.length, 1, '예시 문서 하나');
  const id = docs[0].id;
  const lib = await admin('/api/library');
  assert.ok(JSON.stringify(lib).includes(id), '문서함 목록에 있다');
  const meta = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'docs', id, 'meta.json'), 'utf8'));
  assert.equal(meta.space, 'private'); assert.equal(meta.spaceOwner, OWNER); assert.equal(meta.exampleId, 'paper-5p');
  const metaText = JSON.stringify(meta);
  assert.ok(!metaText.includes('{{OWNER}}'), '이름 자리를 모두 바꿨다');
  for (const re of PRIVATE) assert.ok(!re.test(metaText), `meta 에 ${re} 흔적`);
  assert.equal(meta.requests[0].by, OWNER); assert.ok(meta.requests[0].memoId, 'AI 작업 기록 메모를 새로 썼다');
  assert.ok(Date.parse(meta.requests[0].doneAt) <= Date.now() + 1000, '시각은 지금 이전으로 옮겼다');
  assert.ok(fs.existsSync(path.join(srv.dataDir, SEED_MARK)), '표지 파일');
  // 본문(HWPX): 메모 작성자·문서 정보에 다른 사람 이름이 없다(빈 문서 + 앱 주인이 쓴 AI 작업 기록 메모)
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(srv.dataDir, 'docs', id, 'current.hwpx')));
  let xml = '';
  for (const name of Object.keys(zip.files)) if (/\.(xml|hpf)$/.test(name)) xml += await zip.file(name).async('string');
  for (const re of PRIVATE) assert.ok(!re.test(xml), `HWPX 에 ${re} 흔적`);
  assert.ok(xml.includes(`Author" value="${OWNER}"`) || xml.includes(`/${OWNER}/`), '메모 작성자 = 앱 주인');

  const pending = await admin(`/api/docs/${id}/proposals?status=pending`);
  assert.equal(pending.length, 69, '대기 제안 69건');
  const memos = await admin(`/api/docs/${id}/memos`);
  const memoList = Array.isArray(memos) ? memos : memos.memos || [];
  assert.ok(memoList.some((m) => m.author === OWNER), 'AI 작업 기록 메모 작성자 = 앱 주인');

  // [반영] 하나 → [모두 반영](남은 대기 제안 모두 — 그림·표·쪽 번호 포함)
  await admin(`/api/docs/${id}/proposals/1/apply`, { method: 'POST' });
  assert.equal((await admin(`/api/docs/${id}/proposals?status=pending`)).length, 68);
  const done = await admin(`/api/docs/${id}/requests/1/resolve`, { method: 'POST', body: { apply: 'rest' } });
  assert.equal(done.counts.failed, 0, JSON.stringify(done.results.filter((r) => !r.ok)).slice(0, 500));
  assert.equal(done.counts.applied, 68);
  assert.equal((await admin(`/api/docs/${id}/proposals?status=pending`)).length, 0);

  // 튜토리얼 목록 = 다섯(2026-12-15 사용자 지시 차례 + 12-30 PDF 바꾸기 — 설치 앱은 기관 서식 켬). PPT 과정은 office 문서가 꺼진 이 서버에는 없다(켠 서버는 tests/tutorial_agency_pptx.test.mjs)
  const tut = await admin('/api/tutorial');
  assert.equal(tut.enabled, true);
  assert.deepEqual(tut.items.map((x) => x.id), ['report', 'ai-work', 'agency-skill', 'pdf-convert', 'ai-connect']);
  assert.deepEqual(tut.items.map((x) => x.number), [1, 2, 3, 4, 5]);

  // 다시 켜도 하나 — 표지 파일을 잃어도 같은 예시가 있으면 넣지 않는다
  await srv.restart();
  assert.equal((await findDocs()).length, 1, '다시 켜도 하나');
  fs.rmSync(path.join(srv.dataDir, SEED_MARK));
  await srv.restart();
  assert.equal((await findDocs()).length, 1, '표지가 없어도 이미 있는 예시를 덮어쓰거나 겹쳐 넣지 않는다');
  assert.ok(fs.existsSync(path.join(srv.dataDir, SEED_MARK)), '표지를 다시 적었다');

  // 사용자가 지우면 다시 넣지 않는다
  await admin(`/api/docs/${id}`, { method: 'DELETE' });
  await srv.restart();
  assert.equal((await findDocs()).length, 0, '지운 예시는 다시 넣지 않는다');
});
