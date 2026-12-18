// [hwpx-cowork] 2026-12-16 공동 작업 안전(사용자 지시 — artifacts/collab-safety-20261216/DESIGN.md):
//  예1 지우고 새로 쓴 3번째 문단은 예전 3번째가 아니다 → 대기 AI 제안은 갈 곳을 잃는다(GONE) · [새 문단으로 넣기]는 문단 변화 이력의 자리에
//  예2 3번째 문단 앞에 5문단이 들면 예전 3번째는 8번째 → AI 가 읽은 판의 주소를 서버가 옮긴다(대기 제안·AI 의 늦은 edit 모두)
//  예3 AI 가 문장을 다시 쓰는 동안 사람이 같은 문단에 이어 쓰면 → 반영은 AI 글 + 사람 글을 모두 남기고 '원문과 다름'을 알린다
// 임시 서버(tests/helpers/server.mjs)·모의 에이전트(MCP v3 task·edit 를 직접 부른다 — 실행기와 같은 길)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { merge3, mergeKeep, renewed } from '../engine/diff.js';

const FX = fixture('tool_memo_tracked.hwpx');
const PREP = { author: '준비' }; const ED = { author: '편집기' };
const USERS = [{ name: '관리자', role: 'admin' }, { name: '홍길동', role: 'editor' }, { name: '김검토', role: 'editor' }];
const A = '홍길동'; const B = '김검토';
const P = ['첫째 문단입니다.', '둘째 문단입니다.', '셋째 문단에는 사가가 있습니다.', '넷째 문단입니다.', '다섯째 문단입니다.'];
const at = (k) => `s0/p${2 + k}`;   // k = 1..5 번째 문단(앞 문서의 본문 문단 3개 뒤)
let srv;
const tok = (n) => srv.userList.find((u) => u.name === n).token;
const X = (n) => srv.api(tok(n));
const ADM = () => X('관리자');

async function newDoc(name, track = 'final') {
  const d = await (await HwpxDoc.load(fs.readFileSync(FX))).flattened();
  P.forEach((t, i) => d.insertParagraphAfter(0, 2 + i, t, PREP)); d.acceptAll();
  const { id } = await uploadDoc(srv.base, tok('관리자'), Buffer.from(await d.save()), `${name}.hwpx`);
  await ADM()(`/api/docs/${id}/settings`, { method: 'PATCH', body: { editMode: 'realtime', track } });
  return id;
}
class Client {
  constructor(n, id) { this.X = X(n); this.id = id; this.win = 100 + Math.floor(Math.random() * 800000); this.seq = this.win * 1000; }
  undo(redo = false) { return this.X.res(`/api/docs/${this.id}/live/undo`, { method: 'POST', body: { win: this.win, redo } }); }
  async open() { const r = await this.X.res(`/api/docs/${this.id}/file?kind=working`); this.doc = await HwpxDoc.load(r.data); this.base = Number(r.headers.get('x-doc-version')); }
  async edit(fn) { const w = await this.doc.clone(); fn(w); this.doc = await w.flattened(); }
  async push() {
    const b = Buffer.from(await (await this.doc.flattened()).save());
    const r = await this.X.res(`/api/docs/${this.id}/live?base=${this.base}&seq=${++this.seq}`, { method: 'PUT', body: b });
    assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300));
    if (r.data.clean && r.data.version > this.base) this.base = r.data.version;
    return r.data;
  }
}
async function mcp(who, name, args, session) {
  const r = await fetch(`${srv.base}/mcp?agent=Claude%20Code`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${tok(who)}`, 'X-Hwpx-Agent-Session': session },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const raw = await r.text(); const line = raw.split(/\r?\n/).find((l) => l.startsWith('data:'));
  const msg = JSON.parse(line ? line.slice(5) : raw);
  const text = msg.result?.content?.[0]?.text ?? msg.error?.message ?? '';
  let json = null; try { json = JSON.parse(text); } catch { /* 글 */ }
  return { isError: !!(msg.error || msg.result?.isError), text, json };
}
/** who 의 AI 요청을 맡아 task 로 읽는다 → { rid, session, attempt } */
async function aiTake(who, id, instruction, target) {
  const q = await X(who)(`/api/docs/${id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction, target, route: 'queue' } });
  const rid = q.request.rid; const session = `s-${who === A ? 'a' : 'b'}-${rid}-${Date.now()}`;
  const t = await mcp(who, 'task', { doc_id: id, request_id: rid }, session);
  assert.ok(!t.isError, t.text);
  return { rid, session, attempt: t.json.attempt };
}
async function aiEdit(who, id, take, ops) {
  return mcp(who, 'edit', { doc_id: id, request_id: take.rid, expected_attempt: take.attempt, ops, done: '제안함.' }, take.session);
}
const bodyTexts = async (id) => (await ADM()(`/api/docs/${id}/paragraphs?view=final`)).filter((p) => !p.parent && !p.cell).map((p) => p.text).slice(3);
const prop = async (id, pid) => (await ADM()(`/api/docs/${id}/proposals`)).find((p) => p.pid === pid);
const act = (who, id, pid, a) => X(who).res(`/api/docs/${id}/proposals/${pid}/${a}`, { method: 'POST' });

before(async () => { srv = await startServer({ ai: 'off', users: USERS }); });
after(async () => { await srv?.stop(); });

test('diff: 실시간 같은 자리 넣기는 둘 다 남기고(먼저 들어온 글 먼저, 변경 요청은 충돌 그대로), mergeKeep 은 사람 글을 지우지 않는다', () => {
  assert.deepEqual(merge3('가나다', '가X나다', '가Y나다', { keepInserts: true }), { ok: true, text: '가YX나다' });
  assert.equal(merge3('가나다', '가X나다', '가Y나다').ok, false);   // 변경 요청(crs)은 예전처럼 사람이 고르는 충돌
  const k = mergeKeep('앞 문장이다. 뒤 문장이다.', '새로 쓴 앞 문장. 뒤 문장이다.', '앞 문장이다. 뒤 문장이다. 사람이 이어 씀.');
  assert.equal(k.text, '새로 쓴 앞 문장. 뒤 문장이다. 사람이 이어 씀.');
  const c = mergeKeep('앞 문장이다. 뒤 문장이다.', '새로 쓴 앞 문장. 뒤 문장이다.', '앞 문장이였다. 뒤 문장이다.');
  assert.equal(c.text, '앞 문장이였다. 뒤 문장이다.'); assert.equal(c.applied, 0);
  assert.equal(renewed('셋째 문단에는 사가가 있습니다.', '완전히 다른 새 글을 썼어요'), true);
  assert.equal(renewed('셋째 문단에는 사가가 있습니다.', '셋째 문단에는 사가가 있습니다. 더'), false);
  assert.equal(renewed('셋째 문단', ''), true);
});

test('예2: 3번째 문단 앞에 5문단이 들면 대기 제안도, 그 전에 읽은 AI 의 늦은 edit 도 8번째 문단으로 간다', async () => {
  const id = await newDoc('ex2');
  const tA = await aiTake(A, id, '사가를 사과로', { ref: at(3) });
  const e1 = await aiEdit(A, id, tA, [{ op: 'replace', at: at(3), find: '사가', with: '사과' }]);
  assert.ok(!e1.isError && e1.json.saved?.length, e1.text);
  const pid = e1.json.saved[0].pid;
  // 늦게 edit 할 B 의 AI 가 먼저 읽는다
  const tB = await aiTake(B, id, '넷째 문단 뒤에 문단을 넣어 줘', { ref: at(4) });
  // 사람(홍길동 편집기)이 3번째 문단 앞에 다섯 문단을 넣는다
  const c = new Client(A, id); await c.open();
  await c.edit((d) => { for (let i = 0; i < 5; i++) d.insertParagraphAfter(0, 4 + i, `새 문단 ${i + 1}`, ED); });
  await c.push();
  assert.deepEqual((await bodyTexts(id)).slice(0, 8), [P[0], P[1], '새 문단 1', '새 문단 2', '새 문단 3', '새 문단 4', '새 문단 5', P[2]]);
  const p = await prop(id, pid);
  assert.equal(p.ref, at(8), '대기 제안은 8번째 문단으로 따라감');
  // B 의 AI 는 읽은 판 주소 그대로 '넷째 문단(s0/p6) 뒤'에 넣는다 → 서버가 9번째(넷째) 문단 뒤로 옮긴다
  const e2 = await aiEdit(B, id, tB, [{ op: 'insert', after: at(4), text: '넷째 뒤에 넣은 문단입니다.' }]);
  assert.ok(!e2.isError && e2.json.saved?.length, e2.text);
  assert.match(JSON.stringify(e2.json.notes || ''), /주소를 옮겼습니다/);
  assert.equal((await act(A, id, pid, 'apply')).status, 200);
  assert.equal((await act(B, id, e2.json.saved[0].pid, 'apply')).status, 200);
  const t = await bodyTexts(id);
  assert.equal(t[7], '셋째 문단에는 사과가 있습니다.');
  assert.equal(t[8], P[3]); assert.equal(t[9], '넷째 뒤에 넣은 문단입니다.');
});

test('예1: 2~5문단을 지우고 새로 2,3,4 문단을 쓰면 예전 3문단 제안은 갈 곳을 잃고, [새 문단으로 넣기]는 1문단 뒤에', async () => {
  const id = await newDoc('ex1');
  const tA = await aiTake(A, id, '사가를 사과로', { ref: at(3) });
  const e1 = await aiEdit(A, id, tA, [{ op: 'replace', at: at(3), find: '사가', with: '사과' }]);
  const pid = e1.json.saved[0].pid;
  const c = new Client(B, id); await c.open();
  // 지우고 새로 쓴다: 2~5 문단을 지우고(한 번에 밀어 넣기) → 새 2,3,4 문단을 친다
  await c.edit((d) => { for (let k = 5; k >= 2; k--) d.removeBodyParagraph(0, 2 + k); });
  await c.push();
  await c.edit((d) => { ['새 둘째 문단', '새 셋째 문단', '새 넷째 문단'].forEach((t, i) => d.insertParagraphAfter(0, 3 + i, t, ED)); });
  await c.push();
  assert.deepEqual(await bodyTexts(id), [P[0], '새 둘째 문단', '새 셋째 문단', '새 넷째 문단']);
  const p = await prop(id, pid);
  assert.equal(p.lost, true);
  assert.equal(p.lostAfter, at(1));
  const r = await act(A, id, pid, 'apply');
  assert.equal(r.status, 409); assert.equal(r.data.error, 'GONE');
  assert.deepEqual(await bodyTexts(id), [P[0], '새 둘째 문단', '새 셋째 문단', '새 넷째 문단'], '새 3번째 문단은 그대로');
  const ri = await act(A, id, pid, 'reinsert');
  assert.equal(ri.status, 200, JSON.stringify(ri.data));
  assert.deepEqual(await bodyTexts(id), [P[0], '셋째 문단에는 사과가 있습니다.', '새 둘째 문단', '새 셋째 문단', '새 넷째 문단']);
});

test('예1-b: 지우지 않고 그 문단 글을 통째로 새로 써도(같은 자리) 예전 문단이 아니다 → GONE 뒤 새 문단으로 넣기', async () => {
  const id = await newDoc('ex1b');
  const tA = await aiTake(A, id, '사가를 사과로', { ref: at(3) });
  const pid = (await aiEdit(A, id, tA, [{ op: 'replace', at: at(3), find: '사가', with: '사과' }])).json.saved[0].pid;
  const c = new Client(B, id); await c.open();
  await c.edit((d) => d.mergeParagraphText(at(3), '전혀 다른 내용으로 새로 쓴 글', ED)); await c.push();
  const r = await act(A, id, pid, 'apply');
  assert.equal(r.status, 409); assert.equal(r.data.error, 'GONE');
  const p = await prop(id, pid); assert.equal(p.lost, true);
  assert.equal((await act(A, id, pid, 'reinsert')).status, 200);
  assert.deepEqual(await bodyTexts(id), [P[0], P[1], '셋째 문단에는 사과가 있습니다.', '전혀 다른 내용으로 새로 쓴 글', P[3], P[4]]);
});

for (const track of ['final', 'tracked']) {
  test(`예3(${track}): AI 가 앞 문장을 다시 쓰는 동안 사람이 같은 문단에 이어 쓰면 둘 다 남고 '원문과 다름'을 알린다`, async () => {
    const id = await newDoc(`ex3-${track}`, track);
    const tA = await aiTake(A, id, '문단 전체를 다듬어 줘', { ref: at(3) });
    // 문단 전체 바꿈(whole) — AI 는 앞 문장을 다시 썼다
    const pid = (await aiEdit(A, id, tA, [{ op: 'replace', at: at(3), find: P[2], with: '셋째 문단에는 사과가 들어 있습니다.' }])).json.saved[0].pid;
    const c = new Client(A, id); await c.open();
    await c.edit((d) => d.mergeParagraphText(at(3), `${P[2]} 그리고 사람이 뒤에 이어 친 문장입니다.`, ED)); await c.push();
    const r = await act(A, id, pid, 'apply');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.data.applyNote?.text || '', /원문과 다릅니다/);
    const t = await bodyTexts(id);
    assert.equal(t[2], '셋째 문단에는 사과가 들어 있습니다. 그리고 사람이 뒤에 이어 친 문장입니다.');
  });
}

test('예3-b: 사람이 AI 가 고친 낱말 자체를 고쳤으면 그 부분은 반영하지 않는다(사람 글 그대로) — 반영할 것이 없으면 STALE', async () => {
  const id = await newDoc('ex3b');
  const tA = await aiTake(A, id, '사가를 사과로', { ref: at(3) });
  const pid = (await aiEdit(A, id, tA, [{ op: 'replace', at: at(3), find: '사가', with: '사과' }])).json.saved[0].pid;
  const c = new Client(B, id); await c.open();
  await c.edit((d) => d.mergeParagraphText(at(3), '셋째 문단에는 사기가 있습니다.', ED)); await c.push();
  const r = await act(A, id, pid, 'apply');
  assert.equal(r.status, 409); assert.equal(r.data.error, 'STALE');
  assert.equal((await bodyTexts(id))[2], '셋째 문단에는 사기가 있습니다.');
});

test('실시간: 남이 지운 문단에 친 글·내가 지운 문단에 남이 친 글은 지워지지 않고 [새 문단으로 넣기]로 돌아온다', async () => {
  const id = await newDoc('rescue');
  // ① 김검토가 3문단을 지우는 동안 홍길동은 옛 판에서 그 문단에 글을 친다
  const a = new Client(A, id); await a.open();
  const b = new Client(B, id); await b.open();
  await b.edit((d) => d.removeBodyParagraph(0, 2 + 3)); await b.push();
  await a.edit((d) => d.mergeParagraphText(at(3), `${P[2]} 홍길동이 덧붙임.`, ED));
  const ra = await a.push();
  assert.equal(ra.rescued?.length, 1, JSON.stringify(ra));
  const pa = await prop(id, ra.rescued[0]);
  assert.equal(pa.lost, true); assert.equal(pa.by, A); assert.equal(pa.lostAfter, at(2));
  assert.deepEqual(await bodyTexts(id), [P[0], P[1], P[3], P[4]], '지움은 그대로(문서)');
  assert.equal((await act(A, id, pa.pid, 'reinsert')).status, 200);
  assert.deepEqual(await bodyTexts(id), [P[0], P[1], `${P[2]} 홍길동이 덧붙임.`, P[3], P[4]]);
  // ② 홍길동이 4문단 가운데를 고친 뒤, 옛 판의 김검토가 그 문단을 지운다(가운데 고침은 지움과 겹친다)
  const b2 = new Client(B, id); await b2.open();
  const a2 = new Client(A, id); await a2.open();
  await a2.edit((d) => d.mergeParagraphText(at(4), '넷째 문단(홍길동 고침)입니다.', ED)); await a2.push();
  await b2.edit((d) => d.removeBodyParagraph(0, 2 + 4)); const rb = await b2.push();
  assert.equal(rb.rescued?.length, 1, JSON.stringify(rb));
  const pb = await prop(id, rb.rescued[0]);
  assert.equal(pb.by, A); assert.equal(pb.text, '넷째 문단(홍길동 고침)입니다.');
  assert.deepEqual(await bodyTexts(id), [P[0], P[1], `${P[2]} 홍길동이 덧붙임.`, P[4]]);
});

test('실행 취소: 남의 글이 들어온 뒤의 Ctrl+Z 는 이 창의 내 마지막 고침만 되돌리고, 남이 같은 자리를 고쳤으면 막는다(마지막 사람만)', async () => {
  const id = await newDoc('undo');
  const a = new Client(A, id); await a.open();
  const b = new Client(B, id); await b.open();
  await a.edit((d) => d.mergeParagraphText(at(3), '셋째 문단에는 사과가 있습니다.', ED)); await a.push();
  await b.edit((d) => d.mergeParagraphText(at(5), '다섯째 문단(김검토).', ED)); await b.push();
  // 홍길동 되돌리기 → 3문단만 돌아오고 김검토의 5문단 고침은 그대로
  const u = await a.undo();
  assert.equal(u.status, 200, JSON.stringify(u.data)); assert.ok(u.data.undone > 0); assert.ok(!u.data.noop, JSON.stringify(u.data));
  assert.deepEqual(await bodyTexts(id), [P[0], P[1], P[2], P[3], '다섯째 문단(김검토).']);
  // 다시 실행
  const r = await a.undo(true);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(await bodyTexts(id), [P[0], P[1], '셋째 문단에는 사과가 있습니다.', P[3], '다섯째 문단(김검토).']);
  // 김검토는 자기 것만: 김검토의 되돌리기는 5문단만
  const ub = await b.undo();
  assert.equal(ub.status, 200, JSON.stringify(ub.data));
  assert.deepEqual(await bodyTexts(id), [P[0], P[1], '셋째 문단에는 사과가 있습니다.', P[3], P[4]]);
  // 겹침: 홍길동이 4문단을 고친 뒤 김검토가 같은 낱말을 다시 고침 → 홍길동 되돌리기는 막힌다(김검토 글 그대로)
  const a2 = new Client(A, id); await a2.open();
  await a2.edit((d) => d.mergeParagraphText(at(4), '넷째 문단이었습니다.', ED)); await a2.push();
  const b2 = new Client(B, id); await b2.open();
  await b2.edit((d) => d.mergeParagraphText(at(4), '넷째 문단이었다고 합니다.', ED)); await b2.push();
  const c = await a2.undo();
  assert.equal(c.status, 409); assert.equal(c.data.error, 'UNDO_CONFLICT');
  assert.equal((await bodyTexts(id))[3], '넷째 문단이었다고 합니다.');
  // 되돌릴 차이가 문서에 이미 없으면(남이 같은 글로 되돌려 둠) noop 으로 그 기록만 표시하고, 다음 Ctrl+Z 는 그 앞 기록으로 넘어간다
  const a3 = new Client(A, id); await a3.open();
  await a3.edit((d) => d.mergeParagraphText(at(1), '첫째 문단 X.', ED)); await a3.push();
  await a3.edit((d) => d.mergeParagraphText(at(2), '둘째 문단 Y.', ED)); await a3.push();
  const b3 = new Client(B, id); await b3.open();
  await b3.edit((d) => d.mergeParagraphText(at(2), P[1], ED)); await b3.push();
  const n1 = await a3.undo();
  assert.equal(n1.status, 200, JSON.stringify(n1.data)); assert.equal(n1.data.noop, true);
  const n2 = await a3.undo();
  assert.equal(n2.status, 200, JSON.stringify(n2.data)); assert.ok(!n2.data.noop); assert.ok(n2.data.undone < n1.data.undone);
  assert.deepEqual((await bodyTexts(id)).slice(0, 2), [P[0], P[1]]);
  // 남의 창 번호로는 내 것이 없다
  const none = await X(A).res(`/api/docs/${id}/live/undo`, { method: 'POST', body: { win: b2.win } });
  assert.equal(none.status, 409); assert.equal(none.data.error, 'NOTHING_TO_UNDO');
});
