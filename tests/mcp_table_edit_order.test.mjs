// 표의 줄·칸을 바꾸는 표 고치기와 같은 표 안 글 제안의 차례(2026-12-01 — artifacts/mcp-token-perf-20261201/REPORT.md). 모델을 부르지 않는다.
// 운영 실행 3건: 한 edit 호출에 같은 표의 칸 글 바꿈과 table_edit(열 지우기·줄 넣기·칸 넣기)를 함께 냈다(지침대로 주소는 모두 읽은 그대로).
// 서버는 제안 번호를 op 차례로 매기고(칸 문단 수를 바꾸는 바꿈은 맨 뒤로 보냈다) [모두 반영]은 번호 차례로 반영하므로, 표의 줄·칸이 먼저 바뀐 뒤의
// 칸 글 제안은 주소가 어긋나 STALE 이 됐다 — 모델이 거두고 다시 내느라 모델 호출을 모두 4번 더 썼다.
// 고침: 같은 호출 안에서는 서버가 그 표의 글 제안을 먼저, 줄·칸 바꾸기를 뒤에 저장한다(문단 옮기기의 textBeforeMoves 와 같은 뜻).
//   node --test tests/mcp_table_edit_order.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { parseOps, prepareOps } from '../server/mcp2/ops.js';
import { formCellDoc, FORM_SIGN } from './helpers/form-cell-doc.mjs';

const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'claude-code';
const KEY = 's0/p2#t0';

async function setup(t, verify = { pages: false }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-table-order-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const { doc } = await formCellDoc();
  const docId = store.create({ fileName: 'form.hwpx', bytes: Buffer.from(await doc.save()), by: user.name }).id;
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '표를 고쳐 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return { service, store, docId, rid: r.rid };
}
const edit = (env, ops, more = {}) => env.service.agentEdit(env.docId, { surface: 'v3', rid: env.rid, ops, ...more }, user, AGENT);
const mine = async (env) => (await env.service.listProposals(env.docId)).filter((p) => p.rid === env.rid).sort((a, b) => a.pid - b.pid);
/** 반영한 뒤의 표 → { rows, cols, cell(row, col) → 그 칸 문단 글들 } */
async function tableNow(env) {
  const { doc } = await env.service._load(env.docId);   // 반영 뒤의 문서(서비스가 가진 것 그대로 — 읽기만 한다)
  const t = doc.tables().find((x) => x.key === KEY);
  return { rows: t.rows, cols: t.cols, cell: (row, col) => { const c = t.cells.find((x) => x.row === row && x.col === col); return c ? c.refs.map((r) => doc.text(r, 'final')) : null; } };
}
const NEW_ROW = { op: 'table_edit', table: KEY, ops: [{ op: 'insert_rows', row: 0, position: 'below', values: [['회의주제', '분기 점검', '', '']] }], reason: '줄 추가' };

test('한 호출: 칸 문단 수를 바꾸는 바꿈 + 같은 표 줄 넣기 → 글이 먼저 반영되게 저장한다(모두 반영에서 실패 없음)', { timeout: 60000 }, async (t) => {
  const env = await setup(t);
  // 모델이 낸 차례: 칸 글 바꿈(글만) → 서명 칸 통째로 다시 쓰기(문단 2 → 1개 — 표 고치기 제안으로 풀린다) → 줄 넣기. 주소는 모두 읽은 그대로
  const out = await edit(env, [
    { op: 'replace', at: { table: KEY, row: 0, col: 1 }, find: '2031. 3. 4.', with: '2032. 4. 5.' },
    { op: 'replace', at: { table: KEY, row: 3, col: 0 }, whole: true, with: '작성자·확인자 서명' },
    NEW_ROW,
  ]);
  assert.deepEqual(out.failed || [], [], JSON.stringify(out.failed));
  const list = await mine(env);
  assert.equal(list.length, 3);
  // 줄 넣기는 같은 표의 글 제안들(칸 문단 수를 바꾸는 표 고치기 포함)보다 뒤 번호
  const grid = list.find((p) => p.type === 'table_edit' && p.tableEdit.ops.some((o) => o.op === 'insert_rows'));
  const others = list.filter((p) => p !== grid);
  assert.ok(others.every((p) => p.pid < grid.pid), `줄 넣기가 맨 뒤: ${list.map((p) => `${p.pid}:${p.type}`).join(' ')}`);
  assert.ok((out.notes || []).some((n) => /줄·칸을 바꾸는 표 고치기/.test(n.note) && n.op === 2), JSON.stringify(out.notes));
  // 영수증의 op 번호는 모델이 낸 번호 그대로
  assert.deepEqual(out.saved.map((s) => s.op), [0, 1, 2]);
  const res = await env.service.resolveRequest(env.docId, env.rid, { apply: 'rest' }, user);
  assert.equal(res.counts.failed, 0, JSON.stringify(res.results.filter((x) => !x.ok)));
  assert.ok(res.results.length === (await mine(env)).length && res.results.every((x) => x.ok));
  const now = await tableNow(env);
  assert.equal(now.rows, 5);
  assert.deepEqual(now.cell(0, 1), ['2032. 4. 5.(화) 10:00 ~ 11:00']);
  assert.deepEqual(now.cell(1, 0), ['회의주제']);
  assert.deepEqual(now.cell(4, 0), ['작성자·확인자 서명'], '서명 칸(줄이 하나 밀린 자리)이 문단 하나로');
  assert.deepEqual(now.cell(3, 0), ['안건 및\n회의내용'], '밀려 온 다른 칸은 그대로');
});

test('한 호출: 줄 넣기를 먼저 적고 그 표의 칸 글을 뒤에 적어도 글이 먼저 반영된다', { timeout: 60000 }, async (t) => {
  const env = await setup(t);
  const out = await edit(env, [
    NEW_ROW,
    { op: 'replace', at: { table: KEY, row: 1, col: 0 }, find: '참석', with: '참석자' },
    { op: 'replace', at: { table: KEY, row: 0, col: 3 }, find: '소회의실', with: '대회의실' },
    { op: 'replace', at: 's0/p1', find: '분기 점검 회의록', with: '분기 점검 회의 기록' },
  ]);
  assert.deepEqual(out.failed || [], [], JSON.stringify(out.failed));
  const list = await mine(env);
  const grid = list.find((p) => p.type === 'table_edit');
  const inTable = list.filter((p) => p.type === 'replace' && p.ref.startsWith('s0/p2/'));
  assert.equal(inTable.length, 2); assert.ok(inTable.every((p) => p.pid < grid.pid), list.map((p) => `${p.pid}:${p.type}:${p.ref}`).join(' '));
  assert.ok((out.notes || []).some((n) => n.op === 0 && /ops\[1, 2\]/.test(n.note)), JSON.stringify(out.notes));
  const res = await env.service.resolveRequest(env.docId, env.rid, { apply: 'rest' }, user);
  assert.equal(res.counts.failed, 0, JSON.stringify(res.results.filter((x) => !x.ok)));
  assert.ok(res.results.length === (await mine(env)).length && res.results.every((x) => x.ok));
  const now = await tableNow(env);
  assert.equal(now.rows, 5);
  assert.deepEqual(now.cell(2, 0), ['참석자']); assert.deepEqual(now.cell(0, 3), ['대회의실']); assert.deepEqual(now.cell(1, 1), ['분기 점검']);
});

test('op 풀기: 같은 표의 글이 없으면 차례 그대로, 다른 표·본문 글은 세지 않는다 — 표 문단을 지우는 op 는 넘지 않는다', async () => {
  const { doc } = await formCellDoc();
  const prep = (ops) => { const parsed = parseOps(ops, { surface: 'v3' }); assert.deepEqual(parsed.errors, []); return prepareOps(doc, parsed.ok, { textRanges: true, surface: 'v3' }); };
  const order = (out) => out.steps.filter((s) => s.kind === 'proposals').flatMap((s) => s.items.map((x) => `${x.index}:${x.input.type}`));
  const moved = (out) => (out.notes || []).filter((n) => /줄·칸을 바꾸는 표 고치기/.test(n.note));
  // 같은 표의 글 제안이 없다 → 그대로
  const plain = prep([NEW_ROW, { op: 'replace', at: 's0/p1', find: '분기', with: '반기' }]);
  assert.deepEqual(order(plain), ['0:table_edit', '1:replace']); assert.deepEqual(moved(plain), []);
  // 글이 이미 앞에 있다 → 그대로
  const fine = prep([{ op: 'replace', at: { table: KEY, row: 1, col: 0 }, find: '참석', with: '참석자' }, NEW_ROW]);
  assert.deepEqual(order(fine), ['0:replace', '1:table_edit']); assert.deepEqual(moved(fine), []);
  // 줄·칸을 바꾸지 않는 표 고치기(칸 색)는 옮기지 않는다
  const fill = prep([{ op: 'table_edit', table: KEY, ops: [{ op: 'fill', range: { row_from: 0, row_to: 0 }, color: '#EEEEEE' }] }, { op: 'replace', at: { table: KEY, row: 1, col: 0 }, find: '참석', with: '참석자' }]);
  assert.deepEqual(order(fill), ['0:table_edit', '1:replace']); assert.deepEqual(moved(fill), []);
  // 표 문단을 통째로 지우는 op 가 사이에 있으면 넘지 않는다(지운 뒤의 표 고치기는 대상이 없다)
  const blocked = prep([NEW_ROW, { op: 'delete_paragraphs', at: 's0/p2' }, { op: 'replace', at: { table: KEY, row: 1, col: 0 }, find: '참석', with: '참석자' }]);
  assert.deepEqual(order(blocked), ['0:table_edit', '1:para_delete', '2:replace']); assert.deepEqual(moved(blocked), []);
  // 같은 표의 줄·칸 바꾸기 둘은 서로의 차례를 지킨다
  const two = prep([NEW_ROW, { op: 'table_edit', table: KEY, ops: [{ op: 'delete_rows', rows: [0] }] }, { op: 'replace', at: { table: KEY, row: 1, col: 0 }, find: '참석', with: '참석자' }]);
  assert.deepEqual(order(two), ['2:replace', '0:table_edit', '1:table_edit']); assert.equal(moved(two).length, 2);
  assert.deepEqual(FORM_SIGN.length, 2);
});

test('앞선 호출에서 낸 줄 넣기 뒤의 칸 글 제안: 반영 검사가 어느 제안과의 차례인지와 고치는 길을 알린다', { timeout: 120000 }, async (t) => {
  const env = await setup(t, {});   // 반영 흉내(쪽 수 어림)를 켠다 — apply_failed 는 사본에 반영해 본 결과다
  const first = await edit(env, [NEW_ROW]);
  assert.deepEqual(first.failed || [], []);
  const gridPid = first.saved[0].pid;
  // 다음 호출: 그 표의 칸 글(읽은 주소 그대로) — 저장은 되지만 [모두 반영]에서는 줄 넣기가 먼저라 주소가 어긋난다
  const second = await edit(env, [{ op: 'replace', at: { table: KEY, row: 1, col: 0 }, find: '참석', with: '참석자' }]);
  if (!second.apply_failed) { t.diagnostic(`반영 흉내가 돌지 않았다: ${second.apply_check}`); assert.match(String(second.apply_check), /하지 않음|끝까지 못 함/); return; }
  const textPid = second.saved[0].pid;
  assert.equal(second.apply_failed.length, 1); assert.equal(second.apply_failed[0].pid, textPid);
  assert.ok(second.apply_failed[0].error.includes(`대기 제안 #${gridPid} 이 먼저 반영돼`), second.apply_failed[0].error);
  assert.ok(second.apply_failed[0].error.includes(`withdraw(pids:[${gridPid}, ${textPid}])`), second.apply_failed[0].error);
  assert.match(second.apply_check, /^실패/);
  // 안내대로: 둘을 거두고 한 호출에 함께 다시 낸다 → 검사 통과, 모두 반영에서 실패 없음
  const third = await edit(env, [{ op: 'withdraw', pids: [gridPid, textPid] }, NEW_ROW, { op: 'replace', at: { table: KEY, row: 1, col: 0 }, find: '참석', with: '참석자' }]);
  assert.deepEqual(third.failed || [], [], JSON.stringify(third.failed)); assert.ok(!third.apply_failed, JSON.stringify(third.apply_failed));
  assert.match(third.apply_check, /^통과/);
  const res = await env.service.resolveRequest(env.docId, env.rid, { apply: 'rest' }, user);
  assert.equal(res.counts.failed, 0, JSON.stringify(res.results.filter((x) => !x.ok)));
  const now = await tableNow(env);
  assert.equal(now.rows, 5); assert.deepEqual(now.cell(2, 0), ['참석자']);
});
