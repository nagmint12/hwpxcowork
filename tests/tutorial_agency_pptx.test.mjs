// 목적: 튜토리얼 「PPT 기관 서식 기능」의 서버 쪽 — PPTX(office) 연습 문서도 HWPX 연습 문서와 같게 돌고 실제 AI 로 새지 않는지(2026-12-29 사용자 지시)
// 시작 → P1 학습(내 skill·결과 첨부·지정) → P2 작성(제안 하나) → [반영] 12장 → 진행 저장·되돌리기 → 완료·버리기. 임시 서버·GenOffice CLI 만 쓴다(실제 AI·웹·운영 자료 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import WebSocket from 'ws';
import { startServer, root } from './helpers/server.mjs';
import { officeEnabled } from '../server/office.js';
import { appTutorialDefinition } from '../server/tutorial.js';
import { EXAMPLE_AGENT, NO_EXAMPLE } from '../server/tutorial-advanced.js';

const BUNDLE = path.join(root, 'server', 'examples', 'tutorial-agency-pptx');
const bundle = JSON.parse(fs.readFileSync(path.join(BUNDLE, 'example.json'), 'utf8'));
const SAMPLE = '솔빛시_야간도서관_추진계획.pptx'; const SKILL = '솔빛시 발표 서식';
const NO_CLI = !officeEnabled({ office: { enabled: true } }) && 'GenOffice 묶음이 없다';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const slides = async (bytes) => Object.keys((await JSZip.loadAsync(bytes)).files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length;
const ON = { office: { enabled: true }, experiments: { agencySkill: true }, tutorialExampleDelayMs: 0 };

async function open(t, config = {}) {
  const srv = await startServer({ config: { ...ON, ...config } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const dir = (id) => path.join(srv.dataDir, 'office', id);
  const file = async (id, who = 'a') => { const r = await fetch(`${srv.base}/api/office/${id}/file`, { headers: { Authorization: `Bearer ${srv.tokens[who]}` } }); return Buffer.from(await r.arrayBuffer()); };
  const until = async (id, rid, status = 'done') => {
    for (let k = 0; k < 200; k++) {
      const d = await A(`/api/office/${id}`); const r = d.requests.find((x) => x.rid === rid);
      if (r && !['pending', 'working'].includes(r.status)) { assert.equal(r.status, status, r.error || ''); return { d, r }; }
      await new Promise((ok) => setTimeout(ok, 50));
    }
    throw new Error(`요청 #${rid} 이 끝나지 않는다`);
  };
  const send = async (id, body) => { const made = await A(`/api/office/${id}/requests`, { method: 'POST', body: { mode: 'edit', ...body } }); return { made, ...(await until(id, made.rid)) }; };
  const start = async () => (await A('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'agency-pptx' } })).docId;
  const claim = (who = 'a') => srv.api(who)('/api/office-agent/claim', { method: 'POST', body: { format: 2, run_kind: 'codex' }, headers: { 'X-Hwpx-Agent-Session': 'runner-1' } });
  return { srv, A, B: srv.api('b'), admin: srv.api('admin'), dir, file, until, send, start, claim };
}

test('메뉴: 기관 서식과 office 문서가 켜진 서버에만 나온다 · 앱 기본 구성에서는 기관 서식 기능 바로 뒤', { skip: NO_CLI }, async (t) => {
  const ids = appTutorialDefinition().courses.filter((c) => c.enabled).map((c) => c.id);
  assert.equal(ids[ids.indexOf('agency-skill') + 1], 'agency-pptx');
  const s = await open(t);
  const item = (await s.A('/api/tutorial')).items.find((x) => x.id === 'agency-pptx');
  assert.equal(item.kind, 'pptx'); assert.ok(!('file' in item));
  for (const config of [{ office: { enabled: false } }, { experiments: {} }]) {
    const off = await startServer({ config: { ...ON, ...config } });
    try {
      const A = off.api('a');
      assert.ok(!(await A('/api/tutorial')).items.some((x) => x.id === 'agency-pptx'), JSON.stringify(config));
      assert.equal((await A.res('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'agency-pptx' } })).status, 404);
    } finally { await off.stop(); }
  }
});

test('시작 → 문서함에 없고 본인만 연다 → P1 학습 → P2 제안 하나 → 반영 12장 → 완료하면 문서함에', { skip: NO_CLI, timeout: 60000 }, async (t) => {
  const s = await open(t);
  assert.equal((await s.A('/api/me')).tutorialAsk, true);
  const made = await s.A('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'agency-pptx' } });
  const id = made.docId; assert.match(id, /^o[0-9a-f]{12}$/);
  assert.deepEqual([made.temporary, made.guided, made.tutorialId, made.created], [true, true, 'agency-pptx', true]);
  assert.equal((await s.A('/api/me')).tutorialAsk, false, '연습을 시작했으면 묻지 않는다');

  const d = await s.A(`/api/office/${id}`);
  assert.deepEqual([d.tutorialSession, d.tutorialOwnAi, d.tutorialId, d.tutorialSourceId, d.tutorialGuided, d.tutorialCompletedAt, d.space, d.spaceOwner], [true, true, 'agency-pptx', 'agency-pptx', true, null, 'private', '홍길동']);
  assert.equal(d.tutorialTitle, 'PPT 기관 서식 기능'); assert.ok(d.tutorialDescription); assert.deepEqual(d.tutorialModules.map((m) => m.moduleId), ['agency-pptx']); assert.ok('tutorialDefinitionRevision' in d);
  assert.ok(!JSON.stringify(d).includes('tutorialOwnerKey'), '토큰 흔적을 내보내지 않는다');
  assert.deepEqual(d.attachments.map((a) => [a.name, a.kind, !!a.result]), [[SAMPLE, 'doc', false]]);
  assert.ok(d.perms.includes('edit') && !d.perms.includes('manage'));

  // 목록·개수에 없고 남은 못 연다(관리자도 — HWPX 연습 문서와 같다)
  for (const api of [s.A, s.B, s.admin]) assert.equal((await api('/api/office')).docs.length, 0);
  for (const api of [s.B, s.admin]) {
    for (const [url, opt] of [[`/api/office/${id}`], [`/api/office/${id}/file`], [`/api/office/${id}/requests`, { method: 'POST', body: { text: '남의 요청', tutorialStep: 'P1' } }],
      [`/api/tutorial/${id}/progress`], [`/api/tutorial/${id}/complete`, { method: 'POST', body: {} }], [`/api/tutorial/${id}`, { method: 'DELETE' }]]) assert.equal((await api.res(url, opt)).status, 404, url);
  }
  const mine = (await s.A('/api/tutorial')).sessions; assert.deepEqual(mine.map((x) => [x.docId, x.tutorialId, x.guided, x.kind]), [[id, 'agency-pptx', true, 'pptx']]);
  assert.deepEqual((await s.B('/api/tutorial')).sessions, []);

  // P1 — 지시를 고쳐 써도, 실행기를 골라도 같은 예시
  const sample = d.attachments[0].aid;
  const p1 = await s.send(id, { text: '고쳐 쓴 학습 지시', tutorialStep: 'P1', attachments: [sample], options: { runSettings: { kind: 'codex', model: 'x' } } });
  assert.equal(p1.made.status, 'pending');
  assert.deepEqual([p1.r.tutorialStep, p1.r.handledBy, p1.r.aiSummary, p1.r.open, p1.r.options], ['P1', EXAMPLE_AGENT, bundle.requests[0].aiSummary, 0, undefined]);
  const skillAtt = p1.d.attachments.filter((a) => a.kind === 'skill');
  assert.deepEqual(skillAtt.map((a) => [a.name, a.result, a.rid]), [['솔빛시-발표-서식.skill', true, p1.r.rid]]); assert.deepEqual(p1.r.resultAttachments, [skillAtt[0].aid]);
  assert.equal(p1.d.proposals.length, 0); assert.equal(p1.d.version, 1, '학습은 문서를 고치지 않는다');
  const own = (await s.A('/api/chat/skills')).skills || (await s.A('/api/chat/skills'));
  const skill = own.find((k) => k.name === SKILL); assert.ok(skill?.mine && skill.agency && skill.macros.length >= 10, '내 PPT 기관 서식');
  assert.equal((await s.A(`/api/office/${id}/agency-skill`)).skill.id, skill.id, '이 문서의 기관 서식으로 지정');

  // P2 — 제안 하나(대기), op 의 첨부 번호는 실제로 붙은 것
  const t0 = Date.now(); const p2 = await s.send(id, { text: '작성 지시', tutorialStep: 'P2' });
  assert.ok(Date.now() - t0 < 5000, `P2 ${Date.now() - t0}ms`);
  assert.deepEqual(p2.r.attachments.map((a) => a.aid), [skillAtt[0].aid], '지정한 서식의 묶음은 결과 첨부 그대로 — 두 벌 붙지 않는다');
  assert.deepEqual(p2.d.proposals.map((p) => [p.status, p.rid, p.by, p.mode]), [['pending', p2.r.rid, `홍길동(${EXAMPLE_AGENT})`, 'held']]); assert.equal(p2.r.open, 1); assert.deepEqual(p2.r.proposals, [p2.d.proposals[0].pid]);
  const work = p2.d.attachments.find((a) => a.result && a.rid === p2.r.rid); assert.equal(work.name, bundle.attachments[1].name);
  const disk = JSON.parse(fs.readFileSync(path.join(s.dir(id), 'meta.json'), 'utf8'));
  assert.deepEqual(disk.proposals[0].ops.filter((o) => o.attachment).map((o) => o.attachment), [work.aid, work.aid]); assert.equal(disk.proposals[0].changes[0].attachment, work.aid); assert.notEqual(work.aid, 'a2');

  // P2 를 다시 보내면 대기 제안은 하나만
  const again = await s.send(id, { text: '작성 지시', tutorialStep: 'P2' });
  assert.deepEqual(again.d.proposals.map((p) => p.status), ['rejected', 'pending']); assert.deepEqual(again.d.requests.map((r) => r.open), [0, 0, 1]);
  assert.deepEqual(fs.readdirSync(path.join(s.dir(id), 'preview')), ['p2.pptx']);

  const pid = again.d.proposals[1].pid;
  const applied = await s.A(`/api/office/${id}/proposals/${pid}/apply`, { method: 'POST', body: {} });
  assert.equal(applied.proposals.find((p) => p.pid === pid).status, 'applied');
  const bytes = await s.file(id); assert.equal(await slides(bytes), 12); assert.equal(sha(bytes), sha(fs.readFileSync(path.join(BUNDLE, 'preview', 'p1.pptx'))));
  const third = await s.send(id, { text: '작성 지시', tutorialStep: 'P2' });
  assert.match(third.r.aiSummary, /이미 이 문서에 반영/); assert.equal(third.d.proposals.length, 2, '반영한 위에 또 넣지 않는다');

  const done = await s.A(`/api/tutorial/${id}/complete`, { method: 'POST', body: {} });
  assert.deepEqual([done.docId, done.saved], [id, true]);
  const shown = (await s.A('/api/office')).docs; assert.deepEqual(shown.map((x) => [x.id, x.space, x.spaceOwner, x.tutorialSession, x.tutorialCompletedAt]), [[id, 'private', '홍길동', false, done.completedAt]]); assert.ok(shown[0].perms.includes('manage'));
  assert.deepEqual((await s.A('/api/tutorial')).sessions, []);
  assert.equal((await s.A.res(`/api/tutorial/${id}`, { method: 'DELETE' })).data.error, 'TUTORIAL_SAVED');
  // 완료 기록 파일을 잃어도 문서에서 되찾는다(해 본 사람으로)
  fs.rmSync(path.join(s.srv.dataDir, 'tutorial-state.json')); assert.equal((await s.A('/api/me')).tutorialAsk, false);
});

test('실제 AI 로 새지 않는다: 실행기 대기열·MCP 맡기기에 보이지 않고, 대화·질문·다시 요청도 예시 답변으로 끝난다', { skip: NO_CLI, timeout: 60000 }, async (t) => {
  const s = await open(t, { tutorialExampleDelayMs: 1200 });
  // 견줄 것: 보통 PPTX 문서의 요청은 같은 방법으로 맡긴다
  const plain = await s.A('/api/office?space=private', { method: 'POST', raw: true, body: fs.readFileSync(path.join(BUNDLE, 'base.pptx')), headers: { 'x-file-name': 'plain.pptx' } });
  const normal = await s.A(`/api/office/${plain.id}/requests`, { method: 'POST', body: { text: '보통 요청', tutorialStep: 'P1' } }); assert.ok(!('tutorialStep' in normal) && !('example' in normal)); assert.ok(!('tutorialId' in plain));
  assert.deepEqual([(await s.claim()).doc, (await s.claim()).none], [plain.id, true]);

  const id = await s.start();
  const ws = new WebSocket(`${s.srv.base.replace('http', 'ws')}/ws?doc=${id}&token=${s.srv.tokens.a}`); const notes = [];
  ws.on('message', (m) => { const x = JSON.parse(m); if (x.type === 'office' && x.action === 'request') notes.push(x.status); });
  await new Promise((ok, no) => { ws.once('open', ok); ws.once('error', no); }); t.after(() => ws.terminate());
  const made = await s.A(`/api/office/${id}/requests`, { method: 'POST', body: { text: '학습', tutorialStep: 'P1' } });
  assert.equal(made.status, 'pending');
  const seen = new Set();
  const session = { 'X-Hwpx-Agent-Session': 'runner-1' };
  for (let k = 0; k < 40; k++) {
    const q = (await s.A(`/api/office/${id}`)).requests[0]; const st = q.status; seen.add(st); assert.notEqual(st, 'failed', q.error);
    if (['pending', 'working'].includes(st)) {
      assert.equal((await s.claim()).none, true, '실행기 대기열에 없다'); assert.equal((await s.claim('admin')).none, true);
      const mcp = await fetch(`${s.srv.base}/mcp/pptx`, { method: 'POST', headers: { Authorization: `Bearer ${s.srv.tokens.a}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...session },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'task', arguments: { doc_id: id, request_id: made.rid } } }) });
      const said = await mcp.text(); assert.match(said, /REQUEST_CLOSED/, said.slice(0, 300)); assert.doesNotMatch(said, /"instruction"/, '짚어 불러도 맡지 못한다');
      if (!k) assert.equal((await s.A.res(`/api/tutorial/${id}/complete`, { method: 'POST', body: {} })).data.error, 'TUTORIAL_BUSY');
    }
    if (st === 'done') break;
    await new Promise((ok) => setTimeout(ok, 120));
  }
  assert.deepEqual([...seen], ['pending', 'working', 'done']); assert.deepEqual(notes, ['pending', 'working', 'done'], '실시간 알림');

  const none = async (rid) => { const { d, r } = await s.until(id, rid); assert.deepEqual([r.aiSummary, r.handledBy, r.route], [NO_EXAMPLE.summary, EXAMPLE_AGENT, 'example']); assert.equal(d.proposals.length, 0); return r; };
  for (const body of [{ text: '단계 없는 요청' }, { text: '질문', mode: 'ask' }, { text: '모르는 단계', tutorialStep: 'Z9' }, { text: '이상한 단계', tutorialStep: '../x' }]) await none((await s.A(`/api/office/${id}/requests`, { method: 'POST', body })).rid);
  const chat = await s.A(`/api/office/${id}/chat/send`, { method: 'POST', body: { text: '대화로 물어봅니다', mode: 'ask', route: 'agent' } });
  assert.deepEqual([chat.route, chat.queued], ['example', false]); await none(chat.request.rid);
  const retried = await s.A(`/api/office/${id}/chat/threads/${chat.thread.id}/turns/${chat.turn}/retry`, { method: 'POST', body: {} }); assert.equal(retried.request.attempt, 2); await none(chat.request.rid);

  // 학습을 다시 요청해도 skill·첨부가 늘지 않는다. 취소하면 그 자리에서 멈춘다
  await s.A(`/api/office/${id}/requests/${made.rid}/retry`, { method: 'POST', body: {} });
  const { d } = await s.until(id, made.rid); assert.equal(d.attachments.filter((a) => a.kind === 'skill').length, 1);
  const list = await s.A('/api/chat/skills'); assert.equal((list.skills || list).filter((k) => k.name.startsWith(SKILL)).length, 1);
  const cut = await s.A(`/api/office/${id}/requests`, { method: 'POST', body: { text: '작성', tutorialStep: 'P2' } });
  await s.A(`/api/office/${id}/requests/${cut.rid}/cancel`, { method: 'POST', body: {} });
  // 서버가 꺼져 멈춘 요청은 문서를 읽을 때 이어 끝낸다
  const stuck = await s.A(`/api/office/${id}/requests`, { method: 'POST', body: { text: '작성', tutorialStep: 'P2' } });
  await s.srv.restart();
  const end = await s.until(id, stuck.rid); assert.equal(end.d.proposals.filter((p) => p.status === 'pending').length, 1);
  assert.equal(end.d.requests.find((r) => r.rid === cut.rid).status, 'cancelled'); assert.deepEqual(end.d.proposals.map((p) => p.rid), [stuck.rid], '취소한 요청은 제안을 내지 않았다');

  // 예시 답변을 기다리던 중의 단계로 되돌리면 요청 전 단계로 가고, 돌던 답은 문서에 닿지 않는다
  const put = (i, revision) => s.A(`/api/tutorial/${id}/progress`, { method: 'PUT', body: { i, ctx: { currentStepId: `m/0/s${i}` }, revision } });
  const p1 = await put(1, 0); const calm = await s.A(`/api/office/${id}`);
  await s.A(`/api/office/${id}/requests`, { method: 'POST', body: { text: '작성', tutorialStep: 'P2' } });
  const p2 = await put(2, p1.revision); assert.deepEqual(p2.checkpoints.map((c) => c.resumable), [true, false]);
  const back = await s.A(`/api/tutorial/${id}/restore`, { method: 'POST', body: { i: 2, revision: p2.revision, operationId: 'in-flight-0001' } });
  assert.deepEqual([back.i, back.recoveryFallback], [1, { requestedI: 2, reason: 'AI_IN_FLIGHT' }]);
  await new Promise((ok) => setTimeout(ok, 1800));
  const after = await s.A(`/api/office/${id}`); for (const key of ['requests', 'proposals', 'attachments']) assert.deepEqual(after[key], calm[key], key);
});

test('진행 저장 · 단계 되돌리기(문서·제안·첨부·지정) · 버리기', { skip: NO_CLI, timeout: 60000 }, async (t) => {
  const s = await open(t);
  const id = await s.start(); const url = `/api/tutorial/${id}`;
  const ctx = (stepId, more = {}) => ({ currentStepId: `agency-pptx/0/${stepId}`, ...more });
  const put = (body) => s.A(`${url}/progress`, { method: 'PUT', body });
  assert.deepEqual(await s.A(`${url}/progress`), { docId: id, i: 0, ctx: {}, revision: 0, checkpointId: null, checkpoints: [] });
  assert.equal((await s.A.res(`${url}/progress`, { method: 'PUT', body: { i: -1, ctx: {} } })).data.error, 'BAD_TUTORIAL_PROGRESS');
  const one = await put({ i: 1, ctx: ctx('learn-ask'), revision: 0 });
  assert.equal(one.saved, true); assert.equal(one.revision, 1); assert.deepEqual(Object.keys(one.checkpoints[0]).sort(), ['at', 'checkpointId', 'i', 'resumable', 'stepId', 'version']);
  assert.equal((await s.A.res(`${url}/progress`, { method: 'PUT', body: { i: 2, ctx: {}, revision: 0 } })).data.error, 'TUTORIAL_PROGRESS_CHANGED');
  await s.send(id, { text: '학습', tutorialStep: 'P1' });
  const before = await s.A(`/api/office/${id}`);
  const two = await put({ i: 5, ctx: ctx('write-ask', { learnRid: 1 }), revision: 1 });
  const p2 = await s.send(id, { text: '작성', tutorialStep: 'P2' });
  const three = await put({ i: 7, ctx: ctx('apply', { writeRid: p2.r.rid }), revision: 2 });
  const pid = p2.d.proposals[0].pid; const blank = sha(await s.file(id));
  await s.A(`/api/office/${id}/proposals/${pid}/apply`, { method: 'POST', body: {} });
  assert.deepEqual(three.checkpoints.map((c) => c.i), [1, 5, 7]);
  const back = (point, revision, operationId = crypto.randomUUID()) => ({ checkpointId: point.checkpointId, i: point.i, revision, operationId });

  // 반영 직전으로 — 대기 제안이 살아나고, 다시 [반영]하면 같은 12장
  const op = back(three.checkpoints[2], 3); const r1 = await s.A(`${url}/restore`, { method: 'POST', body: op });
  assert.deepEqual([r1.i, r1.revision, r1.restored, r1.ctx.writeRid, r1.checkpoints.length], [7, 4, true, p2.r.rid, 3]);
  assert.deepEqual(await s.A(`${url}/restore`, { method: 'POST', body: op }), { ...r1, duplicate: true }, '같은 작업 번호는 한 번만');
  assert.equal((await s.A.res(`${url}/restore`, { method: 'POST', body: { ...op, i: 5 } })).data.error, 'TUTORIAL_OPERATION_CHANGED');
  assert.equal((await s.A.res(`${url}/restore`, { method: 'POST', body: back(three.checkpoints[1], 3) })).data.error, 'TUTORIAL_PROGRESS_CHANGED');
  let d = await s.A(`/api/office/${id}`); assert.equal(d.proposals[0].status, 'pending'); assert.ok(d.version > 2, '판은 내려가지 않는다'); assert.equal(sha(await s.file(id)), blank);
  await s.A(`/api/office/${id}/proposals/${pid}/apply`, { method: 'POST', body: {} }); assert.equal(sha(await s.file(id)), sha(fs.readFileSync(path.join(BUNDLE, 'preview', 'p1.pptx'))));
  await s.A(`/api/office/${id}/proposals/${pid}/undo`, { method: 'POST', body: {} }); assert.equal(sha(await s.file(id)), blank, '되돌린 뒤에도 [되돌리기]');

  // 작성 지시 직전으로 — 학습까지의 상태 그대로
  const r2 = await s.A(`${url}/restore`, { method: 'POST', body: back(three.checkpoints[1], 4) });
  d = await s.A(`/api/office/${id}`); assert.equal(r2.checkpoints.length, 2);
  for (const key of ['requests', 'attachments', 'proposals', 'title']) assert.deepEqual(d[key], before[key], key);
  assert.ok((await s.A(`/api/office/${id}/agency-skill`)).skill);
  const p2b = await s.send(id, { text: '작성', tutorialStep: 'P2' }); assert.ok(p2b.r.rid > p2.r.rid, '번호는 겹치지 않는다'); assert.deepEqual(p2b.d.proposals.map((p) => p.status), ['pending']);

  // 학습 전으로 — 묶음·지정이 없어지고, 저장한 내 skill 은 남아 다시 배우면 「이름 (2)」(HWPX 학습과 같다)
  await s.A(`${url}/restore`, { method: 'POST', body: back(three.checkpoints[0], 5) });
  d = await s.A(`/api/office/${id}`); assert.deepEqual([d.requests, d.proposals, d.attachments.map((a) => a.name)], [[], [], [SAMPLE]]);
  assert.equal((await s.A(`/api/office/${id}/agency-skill`)).skill, null);
  const relearn = await s.send(id, { text: '학습', tutorialStep: 'P1' }); assert.match(relearn.r.aiSummary, /솔빛시 발표 서식 \(2\)/); assert.equal(relearn.d.attachments.filter((a) => a.kind === 'skill').length, 1);
  assert.equal((await s.A(`/api/office/${id}/agency-skill`)).skill.name, `${SKILL} (2)`);

  // 기준 파일이 망가졌으면 되돌리지 않는다
  const files = path.join(s.dir(id), 'tutorial-recovery', 'files'); for (const f of fs.readdirSync(files)) fs.appendFileSync(path.join(files, f), 'x');
  assert.equal((await s.A.res(`${url}/restore`, { method: 'POST', body: back(three.checkpoints[0], 6) })).data.error, 'TUTORIAL_CHECKPOINT_CORRUPT');

  assert.deepEqual(await s.A(url, { method: 'DELETE' }), { discarded: true });
  assert.equal(fs.existsSync(s.dir(id)), false); assert.equal((await s.A.res(`${url}/progress`)).data.error, 'NO_TUTORIAL_SESSION'); assert.deepEqual((await s.A('/api/tutorial')).sessions, []);
});

test('연습 문서를 먼저 고친 뒤의 P2 는 지금 문서에 맞춰 제안을 만든다(GenOffice)', { skip: NO_CLI, timeout: 60000 }, async (t) => {
  const s = await open(t); const id = await s.start();
  const z = await JSZip.loadAsync(await s.file(id)); z.comment = 'edited'; const edited = await z.generateAsync({ type: 'nodebuffer', comment: 'edited' });
  const r = await fetch(`${s.srv.base}/api/office/${id}/file`, { method: 'PUT', headers: { Authorization: `Bearer ${s.srv.tokens.a}`, 'Content-Type': 'application/octet-stream' }, body: edited }); assert.equal(r.status, 200);
  const { d } = await s.send(id, { text: '작성', tutorialStep: 'P2' });
  assert.deepEqual(d.proposals.map((p) => [p.status, p.mode]), [['pending', 'held']]); assert.equal(d.requests[0].open, 1);
  await s.A(`/api/office/${id}/proposals/1/apply`, { method: 'POST', body: {} }); assert.equal(await slides(await s.file(id)), 12);
});
