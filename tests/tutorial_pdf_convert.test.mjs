// 목적: 튜토리얼 「PDF를 한글 문서·PPT로 바꾸기」 — 연습용 PDF 가 실제 엔진으로 HWPX·PPTX 연습 문서가 되고, 문서마다 맞는 단계만 이어지는지(2026-12-30 사용자 지시)
// 임시 서버와 실제 변환 엔진(engine/pdf2)만 쓴다. AI·운영 자료 없음. PPTX 는 GenOffice 묶음이 있을 때만(없으면 skip = 미검증)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { startServer, root } from './helpers/server.mjs';
import { officeEnabled } from '../server/office.js';
import { createTutorial } from '../server/tutorial.js';
import { PDF_TUTORIAL_FILE } from '../server/tutorial-catalog.js';
import { buildComposedTutorialSteps, describeTutorialModule } from '../web/tutorial-modules/compose.js';
import { DEFAULT_TUTORIAL_DEFINITION, TUTORIAL_MODULES } from '../web/tutorial-definition.js';
import { PDF_NAME, PDF_PAGES, PDF_EDIT_TEXT, PDF_TABLE_TEXT } from '../web/tutorial-modules/pdf-convert.js';

const NO_CLI = !officeEnabled({ office: { enabled: true } }) && 'GenOffice 묶음이 없다';
const course = DEFAULT_TUTORIAL_DEFINITION.courses.find((c) => c.id === 'pdf-convert');
const content = (steps) => steps.slice(1, -1).map((x) => x.title);

function build({ stage, pptx = true, entry = {}, extra = {} } = {}) {
  const s = { paragraphs: [{ ref: 's0/p2', text: `${PDF_EDIT_TEXT}. 생성형 AI를 써 본 국민은 해마다 늘었다` }], draft: {}, requests: [], proposals: [], memos: [] };
  const env = { d: {}, s, ctx: {}, config: { features: pptx ? { pdfPptx: ['pdf2'] } : {} }, rectOf: () => null, pad: (r) => r, q: () => null, fdoc: () => null, frameRect: () => null,
    locate: (t) => { const p = s.paragraphs.find((x) => x.text.includes(t)); return p ? { ref: p.ref } : null; }, phraseRect: () => null, focusIn: () => {}, cw: () => ({ debug: { text: (ref) => s.paragraphs.find((p) => p.ref === ref)?.text } }), saveButton: () => null, ...extra };
  return { s, env, steps: buildComposedTutorialSteps({ ...course, modules: [{ key: 'pdf-convert', moduleId: 'pdf-convert', ...(stage ? { stage } : {}), ...entry }] }, env) };
}

test('단계: 첫 문서는 PDF 열고 형식 고르기까지, 바뀐 문서는 그 형식의 단계만 · PPTX 를 못 하는 서버에서는 권하지 않는다', () => {
  assert.equal(TUTORIAL_MODULES.find((m) => m.id === 'pdf-convert').ai, 'none');
  assert.deepEqual(content(build().steps), ['바꿀 PDF 살펴보기', 'PDF 파일 열기', '바꿀 형식 고르기']);
  assert.deepEqual(content(build({ stage: 'hwpx' }).steps), ['바뀐 한글 문서 살펴보기', '바뀐 글 고쳐 보기', '표의 칸도 고치기', '한글 파일로 받기', 'PPTX로도 바꿔 보기']);
  assert.deepEqual(content(build({ stage: 'pptx' }).steps), ['바뀐 발표자료 살펴보기', '슬라이드의 글 고쳐 보기', 'PowerPoint 파일로 받기', '한글 문서로도 바꿔 보기']);
  assert.ok(!content(build({ stage: 'hwpx', pptx: false }).steps).includes('PPTX로도 바꿔 보기'));
  const pick = build({ pptx: false }).steps.find((x) => x.title === '바꿀 형식 고르기'); assert.doesNotMatch(pick.text(), /PPTX/);
});

test('PPTX 로 바꾸지 못하는 곳(크롬 확장)의 메뉴·연습 문서 이름에는 PPT 가 없다', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tut-pdf-'));
  const item = (pptx) => createTutorial({ service: { store: { list: () => [], listSessions: () => [] }, tutorialAiStatus: () => null, office: { enabled: true, store: { list: () => [] } } },
    config: { root, dataDir, tutorial: { enabled: true, everyone: true, preset: 'app' } }, pdf: { hwpxOn: () => true, pptx } }).status({ name: '사용자', token: 't' }).items.find((x) => x.id === 'pdf-convert');
  try {
    const off = item(null); assert.equal(off.title, 'PDF를 한글 문서로 바꾸기'); assert.match(off.description, /한글 문서\(HWPX\)로 바꾸고/); assert.doesNotMatch(off.title + off.description, /PPT|프레젠테이션/);
    const on = item(async () => null); assert.equal(on.title, course.title); assert.equal(on.description, course.description);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('관리자가 단계 목록을 저장한 구성도 돈다: 다른 문서의 단계는 건너뛴다', () => {
  const all = describeTutorialModule('pdf-convert').steps; assert.equal(all.length, 12); assert.equal(new Set(all.map((x) => x.stepId)).size, 12);
  const steps = all.map((x) => ({ key: x.stepId, kind: 'builtin', stepId: x.stepId }));
  assert.deepEqual(content(build({ entry: { steps } }).steps), ['바꿀 PDF 살펴보기', 'PDF 파일 열기', '바꿀 형식 고르기']);
  assert.equal(content(build({ stage: 'pptx', entry: { steps } }).steps).length, 4);
});

test('고쳐 보기: 글을 바꾸고 저장된 뒤에만 넘어간다 · 다른 형식은 지금 문서를 완료하고 바꾼다', async () => {
  const calls = []; const t = build({ stage: 'hwpx', extra: { convertPractice: async (...a) => { calls.push(a); } } });
  const step = t.steps.find((x) => x.title === '바뀐 글 고쳐 보기'); step.enter(); assert.equal(step.until(), false);
  t.s.paragraphs[0].text += '!'; t.s.draft.dirty = true; assert.equal(step.until(), false, '저장 전'); t.s.draft.dirty = false; assert.equal(step.until(), true);
  await t.steps.find((x) => x.title === 'PPTX로도 바꿔 보기').action.run(); assert.deepEqual(calls, [['pptx', { complete: true }]]);
});

test('안내를 닫으면 [파일 열기] 가로채기가 풀리고 고르다 만 연습 창도 닫힌다(보통의 파일 열기를 막지 않는다)', (t) => {
  const listeners = new Set(); const before = globalThis.window; t.after(() => { globalThis.window = before; });
  globalThis.window = { addEventListener: (_n, fn) => listeners.add(fn), removeEventListener: (_n, fn) => listeners.delete(fn) };
  let closed = 0; const { steps } = build({ extra: { askPdfOpen: async () => null, q: (sel) => (/pdf-open-cancel/.test(sel) ? { click: () => { closed++; } } : null) } });
  const release = steps.find((x) => x.title === 'PDF 파일 열기').enter(); assert.equal(listeners.size, 1); release(); assert.equal(listeners.size, 0);
  steps.find((x) => x.title === '바꿀 형식 고르기').enter()(); assert.equal(closed, 1);
});

test('서버: 시작 → HWPX 로 바꾸기 → 완료 → PPTX 로도 바꾸기 · 남의 문서·다른 과정·모르는 형식은 거절', { skip: NO_CLI, timeout: 60000 }, async (t) => {
  assert.equal(path.basename(PDF_TUTORIAL_FILE), PDF_NAME);
  const srv = await startServer({ config: { office: { enabled: true } } }); t.after(() => srv.stop());
  const A = srv.api('a'); const B = srv.api('b'); const post = (api, id, to) => api.res(`/api/tutorial/${id}/convert`, { method: 'POST', body: { to } });
  const item = (await A('/api/tutorial')).items.find((x) => x.id === 'pdf-convert'); assert.ok(item && !('file' in item));
  const first = await A('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'pdf-convert' } });
  assert.equal((await post(A, first.docId, 'docx')).status, 400); assert.equal((await post(B, first.docId, 'hwpx')).status, 404);
  const other = await A('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'overview' } }); assert.equal((await post(A, other.docId, 'hwpx')).status, 400);
  await A(`/api/tutorial/${other.docId}`, { method: 'DELETE' });

  const made = await post(A, first.docId, 'hwpx'); assert.equal(made.status, 201); const id = made.data.docId;
  const doc = await A(`/api/docs/${id}`);
  assert.deepEqual([doc.tutorialSession, doc.tutorialGuided, doc.tutorialId, doc.title], [true, true, 'pdf-convert', PDF_NAME.replace(/\.pdf$/, '')]);
  assert.deepEqual(doc.tutorialModules.map((m) => [m.moduleId, m.stage]), [['pdf-convert', 'hwpx']]);
  const texts = JSON.stringify(doc.paragraphs || await A(`/api/docs/${id}/paragraphs`)); for (const want of [PDF_EDIT_TEXT, PDF_TABLE_TEXT]) assert.ok(texts.includes(want), `안내가 짚는 글이 변환 결과에 있다: ${want}`);
  await A(`/api/tutorial/${first.docId}`, { method: 'DELETE' });
  assert.deepEqual((await A('/api/tutorial')).sessions.map((x) => x.docId), [id], '첫 문서는 남지 않는다');
  assert.equal((await A(`/api/tutorial/${id}/progress`)).i ?? 0, 0);

  await A(`/api/tutorial/${id}/complete`, { method: 'POST', body: {} });
  const ppt = await post(A, id, 'pptx'); assert.equal(ppt.status, 201, JSON.stringify(ppt.data)); assert.equal(ppt.data.kind, 'pptx'); const pid = ppt.data.docId;
  const office = await A(`/api/office/${pid}`); assert.deepEqual([office.tutorialSession, office.tutorialGuided, office.tutorialModules[0].stage], [true, true, 'pptx']);
  const file = Buffer.from(await (await fetch(`${srv.base}/api/office/${pid}/file`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer());
  const zip = await JSZip.loadAsync(file); assert.equal(Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length, PDF_PAGES);
  assert.ok((await zip.file('ppt/slides/slide3.xml').async('string')).includes(PDF_TABLE_TEXT));
  await A(`/api/tutorial/${pid}/progress`, { method: 'PUT', body: { i: 1, ctx: {} } }); assert.equal((await A(`/api/tutorial/${pid}/progress`)).i, 1);
  assert.equal((await post(A, pid, 'hwpx')).status, 201, '반대로도');
  await A(`/api/tutorial/${pid}/complete`, { method: 'POST', body: {} }); assert.ok((await A('/api/office')).docs.some((x) => x.id === pid));
});

test('PPTX 를 못 하는 서버: 과정은 나오고 PPTX 로 바꾸기만 거절한다', async (t) => {
  const srv = await startServer({ config: { office: { enabled: false } } }); t.after(() => srv.stop()); const A = srv.api('a');
  const first = await A('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'pdf-convert' } });
  assert.equal((await A.res(`/api/tutorial/${first.docId}/convert`, { method: 'POST', body: { to: 'pptx' } })).status, 503);
  assert.equal((await A.res(`/api/tutorial/${first.docId}/convert`, { method: 'POST', body: { to: 'hwpx' } })).status, 201);
});

test('앱·웹판 묶음 목록에 연습 자료가 있다', () => {
  for (const f of ['scripts/package-portable.mjs', 'deploy/github-pages/build-seed.mjs']) { const t = fs.readFileSync(path.join(root, f), 'utf8'); assert.ok(t.includes(PDF_NAME) && t.includes('PDF 변환 연습.hwpx'), f); }
});
