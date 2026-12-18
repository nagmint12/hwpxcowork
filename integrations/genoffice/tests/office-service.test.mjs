// server/office.js(OfficeService) + server/office-mcp.js(종류별 MCP 서버 — 네 도구 task·read·ask·edit·finish) 시험 —
// 실제 GenOffice MCP + 실제 문서함 권한(server/library.js)을 임시 폴더에서, MCP 는 메모리 연결. 모델·네트워크 호출 없음.
// 실행: runtime\node.exe --test integrations/genoffice/tests/office-service.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { genofficeAvailable } from '../runtime.mjs';
import { OfficeService, OFFICE_BLANK, officeBlankAvailable } from '../../../server/office.js';
import { createOfficeMcpServer } from '../../../server/office-mcp.js';
import { Library } from '../../../server/library.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIMPLE_DOCX = path.resolve(HERE, '..', '..', '..', 'vendor', 'genoffice', 'apps', 'docs', 'tests', 'pagination-corpus', 'docx', 'simple.docx');
const skip = genofficeAvailable() ? false : 'GenOffice CLI 번들 없음 — 미검증';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const admin = { name: '관리자', role: 'admin' };
const kim = { name: '김검토', role: 'user' };
const lee = { name: '이열람', role: 'user' };

async function setup(t, { enabled = true, agents = {} } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-office-svc-'));
  const events = [];
  const service = { library: new Library(dataDir), authorName: (u, a) => (a ? `${u.name}(${a})` : u.name) };
  const office = new OfficeService(service, { broadcast: (id, m) => events.push({ id, ...m }) }, { dataDir, office: { enabled }, agents });
  t.after(async () => { await office.close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  return { office, events, dataDir };
}

/** 종류별 MCP 서버에 메모리로 붙은 모델 연결 하나(에이전트 이름·선점 세션) */
async function connect(t, office, user, kind, { agent = 'Claude', session = 'sessionOne' } = {}) {
  const server = createOfficeMcpServer({ office, user, kind, agentName: agent, agentSession: session });
  const client = new Client({ name: 'office-svc-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  t.after(() => client.close().catch(() => {}));
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const txt = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    let json = null; try { json = JSON.parse(txt); } catch { /* 오류 글 */ }
    return { r, txt, json, err: !!r.isError, code: /^오류\(([A-Za-z_]+)\)/.exec(txt)?.[1] || null };
  };
  return { client, call };
}

test('꺼져 있으면 OFFICE_OFF(404)', { skip }, async (t) => {
  const { office } = await setup(t, { enabled: false });
  await assert.rejects(office.list(kim), (e) => e.code === 'OFFICE_OFF' && e.status === 404);
});

test('문서함 권한: 개인 문서함에 올린 문서는 주인·관리자만, 남에게는 없는 문서(404)', { skip }, async (t) => {
  const { office } = await setup(t);
  const doc = await office.upload(kim, { name: '보고서.docx', bytes: await fs.readFile(SIMPLE_DOCX) });
  assert.equal(doc.space, 'private');
  assert.equal(doc.createdBy, '김검토');
  assert.deepEqual((await office.list(kim)).map((d) => d.id), [doc.id]);
  assert.deepEqual((await office.list(admin)).map((d) => d.id), [doc.id]);
  assert.deepEqual(await office.list(lee), []);
  await assert.rejects(office.get(lee, doc.id), (e) => e.code === 'NO_DOC' && e.status === 404);
  await assert.rejects(office.upload(kim, { name: 'a.hwpx', bytes: Buffer.from('x') }), (e) => e.code === 'KIND');
});

test('DOCX MCP: 다섯 도구만(힌트 포함) → task(요청 내용·얼개) → read(GenOffice 읽기 그대로) → edit = 제안 → finish → 사람 [반영]', { skip }, async (t) => {
  const { office, events } = await setup(t);
  const doc = await office.upload(kim, { name: '보고서.docx', bytes: await fs.readFile(SIMPLE_DOCX) });
  const r = await office.createRequest(kim, doc.id, { text: '첫 문단을 한국어로' });
  assert.equal(r.status, 'pending'); assert.equal(r.attempt, 1);

  const m = await connect(t, office, kim, 'docx');
  const listed = (await m.client.listTools()).tools;
  assert.deepEqual(listed.map((x) => x.name), ['task', 'read', 'ask', 'edit', 'create_file', 'finish', 'save_result_file'], 'HWPX v3 와 같은 다섯 도구 + 새 파일 만들기 create_file(2026-12-03)');
  const hint = (n) => listed.find((x) => x.name === n).annotations;
  for (const n of ['task', 'edit', 'finish']) { assert.equal(hint(n).destructiveHint, false, n); assert.equal(hint(n).openWorldHint, false, n); }
  assert.equal(hint('read').readOnlyHint, true);
  const edit = listed.find((x) => x.name === 'edit');
  assert.match(edit.description, /findReplace \{ find, replace/, 'op 꼴은 GenOffice guide 그대로');
  assert.ok(edit.inputSchema.properties.ops && edit.inputSchema.properties.expected_attempt && !edit.inputSchema.properties.doc && !edit.inputSchema.properties.best_effort);
  assert.match(m.client.getInstructions(), /DOCX\(Word\) 문서 공동 검토 MCP/);

  // 남(이열람)은 맡지 못한다(볼 수 없는 문서)
  const other = await connect(t, office, lee, 'docx', { agent: 'Codex', session: 'leeSession' });
  assert.equal((await other.call('task')).json.none, true);
  const task = (await m.call('task')).json;
  assert.equal(task.surface, 'office'); assert.equal(task.kind, 'docx');
  assert.equal(task.doc_id, doc.id); assert.equal(task.request_id, r.rid); assert.equal(task.attempt, 1);
  assert.equal(task.status, 'working'); assert.equal(task.instruction, '첫 문단을 한국어로');
  assert.deepEqual(task.target, { scope: '문서 전체' });
  assert.equal(task.map.items[1].text, '第一段。', '얼개 = GenOffice docs_read 결과');
  assert.match(task.todo, /expected_attempt=1/);

  const read = (await m.call('read', { doc_id: doc.id, view: 'blocks', range: '1-1' })).json;
  assert.equal(read.detail.items[0].text, '第一段。');
  const guide = await m.call('read', { doc_id: doc.id, view: 'guide', id: 'findReplace' });
  assert.match(guide.txt, /findReplace/);
  const ids = { doc_id: doc.id, request_id: r.rid, expected_attempt: 1 };
  const dry = (await m.call('edit', { ...ids, ops: [{ op: 'findReplace', find: '第一段', replace: '첫째 문단' }], dry_run: true })).json;
  assert.equal(dry.dry_run, true);
  assert.equal((await office.get(kim, doc.id)).proposals.length, 0, 'dry_run 은 저장하지 않는다');
  const bad = await m.call('edit', { ...ids, ops: [{ op: 'noSuchOp' }] });
  assert.equal(bad.err, true); assert.equal(bad.code, 'unknown_op', '오류는 GenOffice 안내 그대로 — 오류(CODE) 꼴');
  const made = (await m.call('edit', { ...ids, ops: [{ op: 'findReplace', find: '第一段', replace: '첫째 문단' }], reason: '번역' })).json;
  assert.deepEqual([made.status, made.proposal, made.mode], ['ok', 1, 'tracked']);
  // 다른 연결(세션)은 그 요청에 쓰지 못한다(NOT_OWNER)
  const intruder = await connect(t, office, kim, 'docx', { agent: 'Codex', session: 'otherSession' });
  assert.equal((await intruder.call('edit', { ...ids, ops: [{ op: 'findReplace', find: '第二段', replace: 'x' }] })).code, 'NOT_OWNER');

  const fin = (await m.call('finish', { ...ids, summary: '첫 문단을 바꿨습니다.' })).json;
  assert.equal(fin.status, 'done');
  let view = await office.get(kim, doc.id);
  assert.deepEqual(view.requests[0].proposals, [1]);
  assert.equal(view.requests[0].open, 1);
  assert.equal(view.proposals[0].author, '김검토(Claude) · 제안 #1');
  assert.equal((await m.call('finish', ids)).code, 'REQUEST_CLOSED');

  await assert.rejects(office.proposalAction(lee, doc.id, 1, 'apply'), (e) => e.status === 404);
  view = await office.proposalAction(kim, doc.id, 1, 'apply');
  assert.equal(view.proposals[0].status, 'applied');
  assert.equal(view.requests[0].open, 0);
  assert.ok(events.some((e) => e.type === 'office' && e.action === 'proposal' && e.status === 'applied'));
  assert.ok(events.some((e) => e.action === 'request' && e.status === 'working'));
});

test('종류가 다른 MCP 서버는 그 문서를 다루지 않고 맡지도 않는다(WRONG_KIND) · 종류마다 GenOffice 프로세스가 따로', { skip: skip || (officeBlankAvailable('pptx') ? false : '빈 문서 생성기 묶음 없음 — 미검증') }, async (t) => {
  const { office } = await setup(t);
  const doc = await office.upload(kim, { name: '보고서.docx', bytes: await fs.readFile(SIMPLE_DOCX) });
  await office.createRequest(kim, doc.id, { text: '정리' });
  const deck = await office.upload(kim, { name: '발표.pptx', bytes: await OFFICE_BLANK.pptx() });
  const p = await connect(t, office, kim, 'pptx');
  assert.equal((await p.call('task')).json.none, true, 'pptx 서버는 docx 요청을 맡지 않는다');
  assert.equal((await p.call('read', { doc_id: doc.id })).code, 'WRONG_KIND');
  assert.equal((await p.call('task', { doc_id: doc.id, request_id: 1 })).code, 'WRONG_KIND');
  const slides = (await p.call('read', { doc_id: deck.id })).json;
  assert.equal(slides.detail.pages[0].id, 's_1');
  // 프로세스: docx·pptx 는 각자 띄웠다(서로 기다리지 않는다), xlsx 는 쓰지 않아 아직 없다
  const rt = office.store.runtimes;
  assert.ok(rt.docx.proc && rt.pptx.proc && rt.docx.proc.pid !== rt.pptx.proc.pid);
  assert.equal(rt.xlsx.proc, null);
  assert.notEqual(rt.docx.home, rt.pptx.home);
});

test('AI 는 변경 추적을 반영·거절하지 못한다(DECISION_OP — accept_changes·reject_changes, 검사만도) · 사람의 [반영]은 그대로', { skip }, async (t) => {
  const { office } = await setup(t);
  const doc = await office.upload(kim, { name: 'a.docx', bytes: await fs.readFile(SIMPLE_DOCX) });
  const r1 = await office.createRequest(kim, doc.id, { text: '첫 문단을 한국어로' });
  const m = await connect(t, office, kim, 'docx');
  await m.call('task');
  const ids = { doc_id: doc.id, request_id: r1.rid, expected_attempt: 1 };
  assert.equal((await m.call('edit', { ...ids, ops: [{ op: 'findReplace', find: '第一段', replace: '첫째 문단' }] })).json.proposal, 1);
  // 남의 제안(또는 제 제안)을 AI 가 반영·거절하려는 묶음 — 배열·JSON 글 모두, dry_run 도
  for (const ops of [[{ op: 'accept_changes', all: true }], [{ op: 'findReplace', find: '第二段', replace: 'x' }, { op: 'reject_changes', author: '김검토(Claude) · 제안 #1' }]]) {
    assert.equal((await m.call('edit', { ...ids, ops })).code, 'DECISION_OP', JSON.stringify(ops));
    assert.equal((await m.call('edit', { ...ids, ops: JSON.stringify(ops) })).code, 'DECISION_OP');
    assert.equal((await m.call('edit', { ...ids, ops, dry_run: true })).code, 'DECISION_OP');
  }
  let view = await office.get(kim, doc.id);
  assert.deepEqual(view.proposals.map((p) => [p.pid, p.status]), [[1, 'pending']], '제안은 그대로 대기');
  view = await office.proposalAction(kim, doc.id, 1, 'apply');
  assert.equal(view.proposals[0].status, 'applied', '사람의 [반영]은 그대로 된다');
});

test('질문 요청(mode ask)은 edit 를 막고(ASK_MODE) 답만 finish 로', { skip }, async (t) => {
  const { office } = await setup(t);
  const doc = await office.upload(kim, { name: 'a.docx', bytes: await fs.readFile(SIMPLE_DOCX) });
  const r = await office.createRequest(kim, doc.id, { text: '이 문서는 몇 문단?', mode: 'ask' });
  const m = await connect(t, office, kim, 'docx');
  const task = (await m.call('task')).json;
  assert.equal(task.mode, 'ask'); assert.match(task.todo, /질문 요청/);
  const ids = { doc_id: doc.id, request_id: r.rid, expected_attempt: 1 };
  assert.equal((await m.call('edit', { ...ids, ops: [{ op: 'findReplace', find: '第一段', replace: 'x' }] })).code, 'ASK_MODE');
  const fin = (await m.call('finish', { ...ids, summary: '세 문단입니다.' })).json;
  assert.equal(fin.summary, '세 문단입니다.');
  assert.equal((await office.get(kim, doc.id)).proposals.length, 0);
});

test('시도·맡은 시간(HWPX 와 같은 뜻): 다시 요청하면 attempt+1 → 옛 시도는 ATTEMPT_CHANGED · 맡은 시간이 끝나면 다른 연결이 이어받고 옛 연결은 NOT_OWNER · 이어받기 한도', { skip }, async (t) => {
  const { office } = await setup(t, { agents: { leaseMinutes: 0.025, maxTakeovers: 1 } });   // 맡은 시간 1.5초
  const doc = await office.upload(kim, { name: 'a.docx', bytes: await fs.readFile(SIMPLE_DOCX) });
  const r = await office.createRequest(kim, doc.id, { text: '정리' });
  const one = await connect(t, office, kim, 'docx', { session: 'one' });
  const two = await connect(t, office, kim, 'docx', { session: 'two' });
  const ids = { doc_id: doc.id, request_id: r.rid };
  await one.call('read', { doc_id: doc.id });   // GenOffice 를 먼저 띄워 둔다(첫 task 의 얼개 읽기가 맡은 시간을 넘지 않게)
  assert.equal((await one.call('task')).json.request_id, r.rid);
  assert.equal((await two.call('task', ids)).code, 'CLAIMED', '맡은 시간 안에는 다른 연결이 맡지 못한다');
  await sleep(1700);
  const taken = (await two.call('task', ids)).json;
  assert.equal(taken.request_id, r.rid, '맡은 시간이 끝나면 이어받는다');
  assert.equal((await one.call('finish', { ...ids, expected_attempt: 1, summary: 'x' })).code, 'NOT_OWNER');
  await sleep(1700);
  // 이어받기 한도(1)를 넘으면 실패로 닫는다
  assert.equal((await one.call('task', ids)).code, 'REQUEST_CLOSED');
  let req = (await office.get(kim, doc.id)).requests[0];
  assert.equal(req.status, 'failed'); assert.match(req.error, /멈췄습니다/);
  // 다시 요청 → 시도 2, 이어받기 횟수는 새로
  await office.retryRequest(kim, doc.id, r.rid);
  req = (await office.get(kim, doc.id)).requests[0];
  assert.equal(req.attempt, 2); assert.equal(req.status, 'pending');
  const again = (await one.call('task')).json;
  assert.equal(again.attempt, 2);
  assert.equal((await one.call('edit', { ...ids, expected_attempt: 1, ops: [{ op: 'findReplace', find: '第一段', replace: 'x' }] })).code, 'ATTEMPT_CHANGED');
  assert.equal((await one.call('task', { ...ids, expected_attempt: 1 })).code, 'ATTEMPT_CHANGED');
  assert.equal((await one.call('finish', { ...ids, expected_attempt: 2, summary: '정리했습니다' })).json.status, 'done');
});
