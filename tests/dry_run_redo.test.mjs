// [hwpx-cowork] 2026-12-22 이미 저장한 dry_run 을 patch 로 다시 내기(server/mcp2/dry-run-store.js redoPlan)와 op 마다 본문 주소가 기대는 판(server/collab-safety.js _trailRemapBy).
// 근거: 서식 점검의 고침(check_fix)이 '그대로 내면 된다'고 이 길을 권하면서 드러난 것(독립 검증 12-22) —
//  ① 그 사이 사람이 반영한 op 까지 다시 내 같은 글이 두 번, 거절한 글이 되살아남  ② 요청 없이 저장한 것은 patch 로 고칠 수 없음
//  ③ dry_run 뒤 남이 문단을 넣고 AI 가 문서를 다시 읽은 다음 그 dry_run_id 로 저장하면 글이 그만큼 앞 문단에 들어감
// 합성 문서만 쓴다. 모델을 부르지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { layoutChecker } from '../server/layout-check.js';
import { applyDryRunPatch, patchTouches, redoPlan } from '../server/mcp2/dry-run-store.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = { name: '가', role: 'user', agentSession: 's1' }; const B = { name: '나', role: 'user', agentSession: 's2' };
const AGENT = 'codex';
const load = (bytes) => new HwpxDoc(containerFromBytesSync(new Uint8Array(bytes)));
const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
setAgencySkill(true);
test.after(async () => { await layoutChecker().stop(); });

/** 빈 첫 문단 + 하나·둘·셋·넷(s0/p1~p4), table 이면 그 뒤에 2×2 표 */
function lines({ table = false, widths = null, rows = [['갑', '을'], ['병', '정']] } = {}) {
  const doc = fin(load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
  ['하나', '둘', '셋', '넷'].forEach((x, i) => doc.insertParagraphAfter(0, i, x, { author: '준비' })); fin(doc);
  if (table) { doc.insertTableAfter(0, 4, { rows, headerRows: 0 }); fin(doc); if (widths) { doc.editTable(doc.tables()[0].key, [{ op: 'col_widths', widths }]); fin(doc); } }
  return Buffer.from(docBytesSync(doc));
}
async function setup(t, { bytes = lines(), request = true, layout = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-redo-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, formatCheck: { fonts: false }, experiments: { agencySkill: true },
    verify: layout ? { layout: true, pages: { enabled: true, checkFixBudgetMs: 20000 } } : { layout: false, pages: { enabled: false } } };
  const store = new Store(path.join(tmp, 'store'));
  const s = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const d = store.create({ fileName: 'redo.hwpx', bytes, by: A.name }).id;
  let rid = null;
  if (request) {
    rid = (await s.createRequest(d, { kind: 'instruct', instruction: '글을 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, A)).request.rid;
    await s.agentTake(A, AGENT, A.agentSession, { docId: d, rid });
  }
  const doc = async (fn) => s._read(d, async () => fn((await s._load(d)).doc));
  const x = {
    s, d, rid, doc,
    edit: (input) => s.agentEdit(d, { ...(rid != null ? { rid } : {}), session: A.agentSession, ...input }, A, AGENT),
    read: (view = 'text') => s.agentRead(d, { view, session: A.agentSession }, A),
    /** 본문 글(빈 첫 문단은 빼고) */
    texts: () => doc((k) => Array.from({ length: k.sectionSizes()[0] }, (_, i) => k.text(`s0/p${i}`, 'final')).slice(1)),
    all: async () => (await s.listProposals(d)).map((p) => `${p.pid}:${p.status}`).join(' '),
    pending: async () => (await s.listProposals(d)).filter((p) => p.status === 'pending').map((p) => p.pid),
    apply: (pid, who = A) => s.applyProposal(d, pid, who),
    applyRest: async () => { for (const p of (await s.listProposals(d)).filter((q) => q.status === 'pending')) await s.applyProposal(d, p.pid, A); },
    /** 다른 사람이 after 뒤에 한 문단을 넣어 반영한다 */
    other: async (after, text) => { const p = await s.propose(d, { type: 'insert', afterRef: after, text }, B); await s.applyProposal(d, p.pid, B); },
  };
  return x;
}
const ins = (after, text) => ({ op: 'insert', after, text });
const pidsOf = (r) => r.saved.map((q) => q.pid).filter((q) => q != null);
const notes = (r) => (r.notes || []).map((n) => (typeof n === 'string' ? n : n.note)).join('\n');
const okay = (r) => { assert.ok(!r.failed?.length, JSON.stringify(r.failed || r)); return r; };
/** dry_run 하고 그 번호로 저장 */
const save = async (x, ops) => { const dry = okay(await x.edit({ dryRun: true, ops })); const r = okay(await x.edit({ dryRunId: dry.dry_run_id })); return { id: dry.dry_run_id, pids: pidsOf(r) }; };

test('사람이 그 사이 반영·거절한 op 는 다시 내지 않는다 — 같은 글 두 번·거절한 글 되살아남 없음, 남은 op 만 고쳐진다', async (t) => {
  for (const act of ['applyProposal', 'rejectProposal']) {
    const x = await setup(t); const { id, pids } = await save(x, [ins('s0/p1', '첫 글'), ins('s0/p3', '둘째 글')]);
    await x.s[act](x.d, pids[0], A);
    const r = okay(await x.edit({ dryRunId: id, patch: [{ op: 1, merge: { text: '둘째 글 고침' } }] }));
    assert.equal(pidsOf(r).length, 1, JSON.stringify(r)); assert.deepEqual(await x.pending(), pidsOf(r), '대기는 고친 것 하나');
    assert.match(notes(r), new RegExp(`그 저장의 대기 제안 #${pids[1]} 을 거두고 patch 한 op 로 다시 냈다\\(그 사이 반영·거절된 #${pids[0]} 는 그대로 두고 그 op 는 다시 내지 않았다\\)`));
    await x.applyRest();
    assert.deepEqual(await x.texts(), act === 'applyProposal' ? ['하나', '첫 글', '둘', '셋', '둘째 글 고침', '넷'] : ['하나', '둘', '셋', '둘째 글 고침', '넷']);
  }
});

test('정해진 op 를 고치려는 patch 는 아무것도 바꾸지 않고 고치는 길을 알린다 · 더하기만 있는 patch 는 더한 op 만 낸다', async (t) => {
  const x = await setup(t); const { id, pids } = await save(x, [ins('s0/p1', '첫 글'), ins('s0/p3', '둘째 글')]);
  await x.apply(pids[0]);
  const before = await x.all(); const r = await x.edit({ dryRunId: id, patch: [{ op: 1, merge: { text: '둘째 고침' } }, { op: 0, merge: { text: '첫 글 고침' } }] });
  assert.equal(r.failed?.length, 1, JSON.stringify(r)); assert.match(r.failed[0].error, new RegExp(`^patch\\[1\\]: ops\\[0\\] 의 제안 #${pids[0]}\\(반영\\)은 그 사이 정해졌다 — 지금 문서의 그 자리를 고치는 op 를 ops 로 낸다`));
  assert.equal(await x.all(), before, '대기 제안도 그대로'); assert.match(r.note, /아무것도 바꾸지 않았습니다/);
  await x.apply(pids[1]);
  const add = okay(await x.edit({ dryRunId: id, patch: [{ add: [ins('s0/p5', '더한 글')] }] }));
  assert.equal(pidsOf(add).length, 1); assert.equal((await x.pending()).length, 1);
  await x.applyRest(); assert.equal((await x.texts()).filter((q) => /글/.test(q)).length, 3, '앞의 두 글은 한 번씩만');
  const none = await x.edit({ dryRunId: id, patch: [{ op: 0, remove: true }] });
  assert.ok(none.failed?.length && !none.saved?.length, JSON.stringify(none)); assert.match(none.failed[0].error, /다시 낼 op 가 없습니다/);
});

test('한 제안으로 묶인 op 들(쪽 구성 묶음 · 칸 문단 수 바꾸기)은 함께 정해진 것으로 본다', async (t) => {
  // 여러 문단 서식 둘 = 쪽 구성 제안 하나
  const x = await setup(t); const bold = (at) => ({ op: 'format', at, char: { bold: true } });
  const a = await save(x, [bold('s0/p1..p2'), { op: 'format', at: 's0/p3..p4', paragraph: { align: 'RIGHT' } }, ins('s0/p4', '끝 글')]);
  const props = await x.s.listProposals(x.d); const layout = props.find((p) => p.type === 'page_layout'); assert.ok(layout, JSON.stringify(props.map((p) => p.type)));
  await x.apply(layout.pid);
  const r = okay(await x.edit({ dryRunId: a.id, patch: [{ op: 2, merge: { text: '끝 글 고침' } }] }));
  assert.equal(pidsOf(r).length, 1); assert.deepEqual((await x.s.listProposals(x.d)).filter((p) => p.status === 'pending').map((p) => p.type), ['insert']);
  // 묶음이 대기 중일 때 넣기만 반영됐으면: 묶음의 op 하나를 고치면 묶음째 다시 낸다
  const y = await setup(t); const b = await save(y, [bold('s0/p1..p2'), { op: 'format', at: 's0/p3..p4', paragraph: { align: 'RIGHT' } }, ins('s0/p4', '끝 글')]);
  const list = await y.s.listProposals(y.d); await y.apply(list.find((p) => p.type === 'insert').pid);
  const q = okay(await y.edit({ dryRunId: b.id, patch: [{ op: 1, merge: { paragraph: { align: 'CENTER' } } }] }));
  const pend = (await y.s.listProposals(y.d)).filter((p) => p.status === 'pending'); assert.equal(pend.length, 1); assert.equal(pend[0].type, 'page_layout'); assert.equal(pend[0].pageLayout.ops.length, 2, JSON.stringify(q));
  // 칸 둘의 문단 수를 바꾸는 replace 둘 = 표 고치기 제안 하나
  const z = await setup(t, { bytes: lines({ table: true }) }); const key = await z.doc((k) => k.tables()[0].key); const cell = (col, text) => ({ op: 'replace', at: { table: key, row: 0, col }, whole: true, with: text });
  const c = await save(z, [cell(0, '갑\n갑2'), cell(1, '을\n을2'), ins('s0/p1', '첫 글')]);
  const edit = (await z.s.listProposals(z.d)).filter((p) => p.type === 'table_edit'); assert.equal(edit.length, 1, '두 op 가 한 제안');
  await z.apply(edit[0].pid);
  const bad = await z.edit({ dryRunId: c.id, patch: [{ op: 1, merge: { with: '을\n을3' } }] }); assert.match(bad.failed?.[0]?.error || '', /ops\[1\] 의 제안 #\d+\(반영\)은 그 사이 정해졌다/);
  const good = okay(await z.edit({ dryRunId: c.id, patch: [{ op: 2, merge: { text: '첫 글 고침' } }] })); assert.equal(pidsOf(good).length, 1);
  await z.applyRest(); assert.deepEqual(await z.doc((k) => k.tables()[0].cells.slice(0, 2).map((q2) => q2.text ?? q2.refs.map((ref) => k.text(ref, 'final')).join('\n'))), ['갑\n갑2', '을\n을2']);
});

test('이미 적은 메모와 이미 한 거두기는 patch 가 고치지 않으면 되풀이하지 않는다 · 손대지 않은 저장은 통째로 다시 낸다(두 번 내도 한 벌)', async (t) => {
  const x = await setup(t); const old = okay(await x.edit({ ops: [ins('s0/p2', '버릴 글')] })); const [gone] = pidsOf(old);
  const { id } = await save(x, [{ op: 'memo', at: 's0/p1', text: '확인할 것' }, { op: 'withdraw', pids: [gone] }, ins('s0/p3', '둘째 글')]);
  const memos = () => x.doc((k) => k.memos().filter((m) => /확인할 것/.test(JSON.stringify(m))).length); assert.equal(await memos(), 1);
  for (const text of ['둘째 고침', '둘째 고침']) { const r = okay(await x.edit({ dryRunId: id, patch: [{ op: 2, merge: { text } }] })); assert.equal(pidsOf(r).length, 1); }
  assert.equal(await memos(), 1, '메모는 하나'); assert.equal((await x.pending()).length, 1);
  await x.applyRest(); assert.deepEqual(await x.texts(), ['하나', '둘', '셋', '둘째 고침', '넷']);
});

test('같은 자리에 넣는 op: 차례가 바뀔 때만 거절한다(요청이 있으면 뒤 op 가, 없으면 앞 op 가 먼저 반영된 때)', async (t) => {
  const ops = [ins('s0/p2', '첫째'), ins('s0/p2', '둘째')];
  for (const request of [true, false]) {
    // 차례가 그대로인 쪽
    const x = await setup(t, { request }); const a = await save(x, ops); const first = request ? 0 : 1;
    await x.apply(a.pids[first]);
    okay(await x.edit({ dryRunId: a.id, patch: [{ op: 1 - first, merge: { text: '고침' } }] })); await x.applyRest();
    assert.deepEqual(await x.texts(), request ? ['하나', '둘', '첫째', '고침', '셋', '넷'] : ['하나', '둘', '고침', '둘째', '셋', '넷'], `요청 ${request}`);
    // 바뀌는 쪽은 아무것도 바꾸지 않고 알린다
    const y = await setup(t, { request }); const b = await save(y, ops); await y.apply(b.pids[1 - first]); const before = await y.all();
    const r = await y.edit({ dryRunId: b.id, patch: [{ op: first, merge: { text: '고침' } }] });
    assert.match(r.failed?.[0]?.error || '', /다시 내면 차례가 바뀐다/, `요청 ${request}: ${JSON.stringify(r)}`); assert.equal(await y.all(), before);
  }
});

test('요청 없이 저장한 것도 patch 로 다시 낸다 — 그 저장의 대기 제안만 거둔다 · 손으로 적은 withdraw 는 그대로 요청이 있어야', async (t) => {
  const x = await setup(t, { request: false });
  const mine = okay(await x.edit({ ops: [ins('s0/p1', '따로 낸 글')] })); const { id, pids } = await save(x, [ins('s0/p2', '첫 글'), ins('s0/p3', '둘째 글')]);
  // 미리 해 보고(dry_run) 그 번호로 저장해도 같다
  const dry = okay(await x.edit({ dryRunId: id, dryRun: true, patch: [{ op: 0, merge: { text: '첫 글 고침' } }] })); assert.equal((await x.pending()).length, 3, 'dry_run 은 아무것도 거두지 않는다');
  const r = okay(await x.edit({ dryRunId: dry.dry_run_id }));
  assert.deepEqual((await x.pending()).sort((a, b) => a - b), [...pidsOf(mine), ...pidsOf(r)].sort((a, b) => a - b)); for (const q of pids) assert.ok(!(await x.pending()).includes(q));
  // 처음 번호로 다시 고쳐도 앞서 다시 낸 것을 거두고 한 벌
  const again = okay(await x.edit({ dryRunId: id, patch: [{ op: 1, merge: { text: '둘째 글 고침' } }] })); assert.equal((await x.pending()).length, 3, JSON.stringify(again));
  await x.applyRest(); assert.deepEqual(await x.texts(), ['하나', '따로 낸 글', '둘', '첫 글', '셋', '둘째 글 고침', '넷']);
  const hand = await x.edit({ ops: [{ op: 'withdraw', pids: pidsOf(mine) }, ins('s0/p1', '새 글')] }); assert.match(hand.failed?.[0]?.error || '', /request_id 와 함께 씁니다/);
});

test('기억해 둔 dry_run 의 주소는 그 op 를 쓸 때 읽은 판에서 옮긴다 — 다시 읽은 뒤에도, 여러 번 바뀐 뒤에도 · patch 가 새로 준 주소는 지금 읽은 판', async (t) => {
  const want = ['남이 넣은 글', '하나', '둘', '셋', '셋 뒤 글', '넷'];
  for (const patch of [null, [{ op: 0, merge: { reason: '까닭만 고침' } }], [{ op: 0, set: { op: 'insert', after: 's0/p3', text: '셋 뒤 글' } }], [{ op: 0, merge: { after: 's0/p4' } }]]) {
    const x = await setup(t); await x.read(); const dry = okay(await x.edit({ dryRun: true, ops: [ins('s0/p3', '셋 뒤 글')] }));
    await x.other('s0/p0', '남이 넣은 글'); await x.read();
    okay(await x.edit({ dryRunId: dry.dry_run_id, ...(patch ? { patch } : {}) })); await x.applyRest();
    assert.deepEqual(await x.texts(), want, JSON.stringify(patch));
  }
  // 이력은 dry_run 이 기대는 판을 남겨 둔다: 바뀜과 읽기가 되풀이돼도
  const y = await setup(t); await y.read(); const dry = okay(await y.edit({ dryRun: true, ops: [ins('s0/p3', '셋 뒤 글')] }));
  for (let i = 0; i < 5; i++) { await y.other('s0/p0', `끼운 글 ${i}`); await y.read(); }
  // 더한 op 는 지금 읽은 판의 주소: 지금 '하나'는 s0/p6
  okay(await y.edit({ dryRunId: dry.dry_run_id, patch: [{ add: [ins('s0/p6', '하나 뒤 글')] }] })); await y.applyRest();
  assert.deepEqual((await y.texts()).slice(5), ['하나', '하나 뒤 글', '둘', '셋', '셋 뒤 글', '넷']);
  // 남겨 두는 판은 최근 것 몇 개뿐(이력 하나가 문단 수만큼의 번호 목록이라 문서 정보가 끝없이 커지지 않게)
  const z = await setup(t); for (let i = 0; i < 12; i++) { await z.read(); okay(await z.edit({ dryRun: true, ops: [ins('s0/p1', '글 ' + i)] })); await z.other('s0/p0', '끼운 글 ' + i); }
  const points = z.s._metaView(z.d).paraTrail.points.length; assert.ok(points >= 8 && points <= 10, '남은 판 ' + points);
});

test('점검의 고침(check_fix): 지금 문서의 주소는 그 AI 가 읽은 판의 주소로 · 남의 저장이나 닫힌 요청의 patch 는 싣지 않는다', { timeout: 300000 }, async (t) => {
  const NARROW = [15, 135]; const NEW = [14, 136]; const rows = [['가상', '가상 설명 글'], ['예시', '가상 설명 글']];
  const x = await setup(t, { bytes: lines({ table: true, rows, widths: NARROW }), layout: true }); const key = await x.doc((k) => k.tables()[0].key);
  await x.read(); await x.other('s0/p0', '남이 넣은 글');   // AI 는 다시 읽지 않았다 — 표는 한 문단 뒤로 밀렸다
  const put = { op: 'replace', at: { table: key, row: 1, col: 0 }, find: '예시', with: '권리관계' };
  const dry = okay(await x.edit({ dryRun: true, ops: [put] })); const add = dry.check_fix?.patch?.[0]?.add; assert.ok(add, JSON.stringify(dry));
  assert.ok(String(add[0].at).startsWith(`${key.split('#')[0]}/n`), `읽은 판의 주소(${key}) — ${JSON.stringify(add)}`);
  const done = okay(await x.edit({ dryRunId: dry.dry_run_id, patch: dry.check_fix.patch })); assert.ok(!/줄이 바뀐 칸/.test(done.check || ''), done.check);
  // 이번 호출의 새 표: 낸 사람에게만 patch, 요청이 끝나면 글로만
  const ops = [{ op: 'table', after: 's0/p1', rows: [['가상', '가상 설명 글'], ['권리관계', '가상 설명 글']], edits: [{ op: 'col_widths', widths: NEW }] }];
  const s = okay(await x.edit({ ops })); assert.ok(s.check_fix?.patch, JSON.stringify(s));
  const view = (who) => x.s.formatCheckView(x.d, { rid: x.rid, fixes: true }, who);
  assert.ok((await view(A)).check_fix?.patch, '낸 사람'); const other = await view(B); assert.ok(other.total > 0, JSON.stringify(other)); assert.equal(other.check_fix?.patch, undefined, JSON.stringify(other.check_fix));
  await x.s.completeRequest(x.d, x.rid, { summary: '마침', session: A.agentSession }, A, AGENT);
  assert.equal((await view(A)).check_fix?.patch, undefined, '닫힌 요청');
  assert.equal((await x.s.formatCheckView(x.d, { dryRunId: s.check_fix.dry_run_id, fixes: true }, A)).check_fix?.patch, undefined, '닫힌 요청의 dry_run_id 로 봐도');
});

test('저장 때 dry_run 의 점검 결과를 다시 쓰는 것은 읽은 판이 그대로일 때만 — 그 사이 다시 읽었으면 고침의 주소가 다른 판의 것이다', { timeout: 120000 }, async (t) => {
  for (const again of [false, true]) {
    const x = await setup(t, { layout: true }); await x.read(); await x.other('s0/p0', '남이 넣은 글');
    const dry = okay(await x.edit({ dryRun: true, ops: [ins('s0/p3', '셋 뒤 글')] })); if (again) await x.read();
    let hit = 0; const was = x.s._reusedEstimate; x.s._reusedEstimate = async function (...a) { const got = await was.apply(this, a); if (got) hit++; return got; };
    okay(await x.edit({ dryRunId: dry.dry_run_id })); assert.equal(hit > 0, !again, '다시 읽음 ' + again); await x.applyRest();
    assert.deepEqual(await x.texts(), ['남이 넣은 글', '하나', '둘', '셋', '셋 뒤 글', '넷']);
  }
});

test('redoPlan·patchTouches·applyDryRunPatch.from: 어느 op 를 뺄지, 주소를 누가 줬는지', () => {
  const ops = [ins('s0/p1', 'ㄱ'), ins('s0/p3', 'ㄴ'), { op: 'memo', at: 's0/p1', text: 'ㄷ' }];
  const e = (o) => ({ ops, rid: 1, committedPids: [1, 2], opPids: new Map([[0, new Set([1])], [1, new Set([2])]]), opSpent: new Set([2]), ...o }); const P = (a, b) => [{ pid: 1, status: a }, { pid: 2, status: b }];
  assert.deepEqual(redoPlan(e(), P('pending', 'pending')), { withdraw: [1, 2], drop: new Set([2]), settled: [] });
  assert.deepEqual(redoPlan(e(), P('applied', 'pending')), { withdraw: [2], drop: new Set([0, 2]), settled: [1] });
  assert.deepEqual(redoPlan(e(), P('withdrawn', 'pending'), { touched: new Set([1]) }).drop, new Set([0, 2]), 'AI 가 스스로 거둔 op');
  // 어느 제안에 들었는지 모르는 op 가 있으면 나누지 않는다 — 저장하지 못한 op 는 안다
  assert.match(redoPlan(e({ opPids: new Map([[0, new Set([1])]]) }), P('applied', 'pending')).error.text, /가를 수 없어/);
  assert.equal(redoPlan(e({ opPids: new Map([[0, new Set([1])]]), opMissed: new Set([1]) }), P('applied', 'pending')).error, undefined);
  assert.deepEqual(patchTouches([{ op: 0, remove: true }, { op: 1, paragraph: 0, remove: true }, { op: 2, merge: {} }, { add: [ops[0]] }]), { touched: new Set([1, 2]), removed: new Set([0]) });
  const got = applyDryRunPatch(ops, [{ op: 0, merge: { text: 'ㄹ' } }, { op: 1, set: { op: 'insert', after: 's0/p4', text: 'ㄴ' } }, { add: [ops[0]] }]);
  assert.deepEqual(got.from, [{ op: 0, given: false }, { op: 1, given: true }, { op: 2, given: false }, { op: null, given: true }]);
});
