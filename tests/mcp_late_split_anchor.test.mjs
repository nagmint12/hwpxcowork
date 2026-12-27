// [hwpx-cowork] 2026-12-25(3) 늦은 구역 나눔의 닻 — 문서의 다른 곳이 바뀌어도 그 문단 앞에서 나눈다. 모델을 부르지 않는다.
// 늦은 구역 나눔(이 요청이 넣는 문단 앞의 split_section — tests/mcp_late_split_section.test.mjs)은 처음에 '구역별 문단 수가 해 볼 때와 같을 때만' 반영했다. 그러면 다른 요청의 제안이
// 먼저 반영되거나 사람이 문서의 다른 곳에 문단 하나를 넣기만 해도 그 제안은 다시는 반영되지 못했다(검증 지적 — 막다른 길. 거절당한 뒤 쓰던 빈 서식 넣기는 이런 일에 멈추지 않았다).
// 이제 나눌 문단을 '지금 문서에 이미 있는 가장 가까운 앞 문단(닻)에서 몇째 뒤'로도 적어 두고, 닻은 대기 중에 보통 주소처럼 따라 옮긴다:
//  ① 제안에 닻이 적히고 기대 상태에 구역별 문단 수가 없다 — 모델이 준 via 는 버린다
//  ② 사람이 낸 넣기 제안이 문서의 앞쪽에 먼저 반영돼도(문단이 한 칸 밀린다) 부록 제목 앞에서 나뉜다 — 넣기를 반영한 뒤에 끼어들어도 같다
//  ③ 닻과 나눌 문단 사이에 다른 문단이 끼어들면 STALE — 엉뚱한 문단 앞에서 나누지 않는다(문서는 그대로)
//  ④ 닻 문단이 지워지면 반영하지 않는다(문서는 그대로)
//  ⑤ 요청 없이 낸 두 호출 — 앞 호출의 대기 제안까지 번호 차례로 모두 반영해도 나뉜다(검증이 짚은 경우)
//  ⑥ 밀린 뒤 반영 → 되돌리기 → 다시 열기 → 다시 반영
//   node --test tests/mcp_late_split_anchor.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { setAgencySkill } from '../server/agency-flag.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'claude-code';
// 먼저 반영해 둘 본문: s0 = p0(빈 첫 문단) · p1 제목 · p2~p5 본문 넷
const BODY = { op: 'insert', after: 's0/p0', paragraphs: [{ text: '본문 제목' }, { text: '본문 하나.' }, { text: '본문 둘.' }, { text: '본문 셋.' }, { text: '본문 넷.' }] };
// 부록: 마지막 문단(s0/p5) 뒤 — 넣기를 반영하면 p6 부록 제목 · p7 부록 설명 · 그 뒤 표
const APPENDIX = { op: 'insert', after: 's0/p5', paragraphs: [{ text: '부록. 설비별 도입 명세표' }, { text: '부록의 설명 문단입니다.' }] };
const TABLE = { op: 'table', after: 's0/p5', caption: '설비별 도입 명세', rows: [['번호', '설비', '수량'], ['1', '수집 모듈', '24']] };
const SPLIT = [{ op: 'split_section', before_ref: 's0/p6' }, { op: 'paper', section: 1, orientation: 'landscape' }];

function setup(t) {
  setAgencySkill(true);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-late-anchor-'));
  t.after(() => { setAgencySkill(true); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'doc.hwpx', bytes: fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), by: user.name }).id;
  return { store, service, docId };
}
const pending = (store, docId) => store.readMeta(docId).proposals.filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid);
async function applyAll(service, store, docId) { for (;;) { const p = pending(store, docId)[0]; if (!p) break; await service.applyProposal(docId, p.pid, user); } }
const lateOf = (store, docId) => store.readMeta(docId).proposals.find((p) => p.type === 'page_layout' && p.pageLayout?.late);
const landscapeOf = (sec) => /\blandscape="([A-Z_]+)"/.exec(/<hp:pagePr\b[^>]*>/.exec(sec.xml)?.[0] || '')?.[1] ?? null;
/** 본문이 든 문서(요청 없이 넣고 모두 반영) → 그 뒤 부록 + 늦은 구역 나눔을 낸 상태(대기) */
async function written(t, { rid = false } = {}) {
  const ctx = setup(t); const { store, service, docId } = ctx;
  const first = await service.agentEdit(docId, { ops: [BODY] }, user, AGENT);
  assert.ok(!first.failed?.length, JSON.stringify(first.failed));
  await applyAll(service, store, docId);
  assert.equal((await store.doc(docId)).sections[0].bodyParas.length, 6);
  let id = null;
  if (rid) {
    const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '부록을 가로 쪽에 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
    await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid }); id = r.rid;
  }
  return { ...ctx, rid: id };
}
async function assertSplit(store, docId, what, bodyParas) {
  const doc = await store.doc(docId);
  assert.equal(doc.sections.length, 2, `${what}: 구역 둘`);
  assert.equal(doc.text('s1/p0', 'final'), '부록. 설비별 도입 명세표', `${what}: 부록 제목부터 새 구역`);
  assert.equal(doc.sections[0].bodyParas.length, bodyParas, `${what}: 앞 구역의 문단 수`);
  assert.equal(doc.text(`s0/p${bodyParas - 1}`, 'final'), '본문 넷.', `${what}: 앞 구역은 본문 끝까지`);
  assert.notEqual(landscapeOf(doc.sections[1]), landscapeOf(doc.sections[0]), `${what}: 새 구역만 가로`);
  assert.equal((doc.sections[1].xml.match(/<hp:tbl\b/g) || []).length, 1, `${what}: 표는 새 구역에`);
  return doc;
}

test('① 닻이 적히고 기대 상태에 문단 수가 없다 — 모델이 준 via 는 버린다', { timeout: 120000 }, async (t) => {
  const { store, service, docId, rid } = await written(t, { rid: true });
  const forged = { ...SPLIT[0], via: { anchor: 's0/p1', skip: 0, near: 'x' }, late: true };
  const out = await service.agentEdit(docId, { rid, ops: [APPENDIX, TABLE, forged, SPLIT[1]] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const late = lateOf(store, docId); const split = late.pageLayout.ops[0];
  assert.equal(split.op, 'split_section'); assert.equal(split.before_ref, 's0/p6'); assert.equal(split.late, true);
  assert.equal(split.via.anchor, 's0/p5', '닻 = 지금 문서의 마지막 문단'); assert.equal(split.via.skip, 1); assert.match(split.via.near, /^[0-9a-f]{16}$/);
  assert.equal(late.pageLayout.state.sizes, undefined, '닻이 있으면 구역별 문단 수에 기대지 않는다');
  assert.deepEqual(late.pageLayout.state.shape.paras, [9], '해 볼 때의 문단 수(오류 글·닻을 찾지 못할 때의 보장)');
  await applyAll(service, store, docId);
  await assertSplit(store, docId, '①', 6);
});

test('② 문서의 앞쪽에 다른 제안이 먼저 반영돼도 부록 제목 앞에서 나뉜다 — 넣기 뒤에 끼어들어도 같다', { timeout: 120000 }, async (t) => {
  for (const when of ['넣기 앞', '넣기 뒤']) {
    const { store, service, docId, rid } = await written(t, { rid: true });
    const out = await service.agentEdit(docId, { rid, ops: [APPENDIX, TABLE, ...SPLIT] }, user, AGENT);
    assert.ok(!out.failed?.length, JSON.stringify(out.failed));
    const late = lateOf(store, docId);
    const others = pending(store, docId).filter((p) => p.pid !== late.pid);
    if (when === '넣기 뒤') for (const p of others) await service.applyProposal(docId, p.pid, user);
    // 사람이 문서 앞쪽(제목 뒤)에 문단 하나를 넣어 바로 반영한다 — 이 요청과 상관없는 변화
    const human = await service.propose(docId, { type: 'insert', afterRef: 's0/p1', text: '사람이 끼워 넣은 문단.' }, user);
    await service.applyProposal(docId, human.pid ?? human.proposal?.pid, user);
    const moved = lateOf(store, docId).pageLayout.ops[0];
    assert.equal(moved.via.anchor, 's0/p6', `${when}: 닻이 한 칸 따라 옮겨졌다`); assert.equal(moved.before_ref, 's0/p6', `${when}: 적힌 주소는 그대로`);
    await applyAll(service, store, docId);
    const doc = await assertSplit(store, docId, `② ${when}`, 7);
    assert.equal(doc.text('s0/p2', 'final'), '사람이 끼워 넣은 문단.');
    assert.ok(lateOf(store, docId).pageLayout.labels.some((l) => l.startsWith('「부록. 설비별 도입 명세표」 앞에서 구역 나누기')), JSON.stringify(lateOf(store, docId).pageLayout.labels));
  }
});

test('③ 닻과 나눌 문단 사이에 다른 문단이 끼어들면 STALE — 문서는 그대로', { timeout: 120000 }, async (t) => {
  const { store, service, docId, rid } = await written(t, { rid: true });
  const out = await service.agentEdit(docId, { rid, ops: [APPENDIX, TABLE, ...SPLIT] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const late = lateOf(store, docId);
  for (const p of pending(store, docId).filter((x) => x.pid !== late.pid)) await service.applyProposal(docId, p.pid, user);
  // 본문 끝(닻 s0/p5)과 부록 제목 사이에 사람이 문단을 넣는다
  const human = await service.propose(docId, { type: 'insert', afterRef: 's0/p5', text: '본문 끝에 덧붙인 문단.' }, user);
  await service.applyProposal(docId, human.pid ?? human.proposal?.pid, user);
  const before = (await store.doc(docId)).sections.map((s) => s.xml).join('');
  await assert.rejects(() => service.applyProposal(docId, late.pid, user), (e) => { assert.equal(e.code, 'STALE'); assert.match(e.message, /앞 제안들을 모두 반영한 문서의 문단 주소/); assert.match(e.message, /문단 9 → 10개/); return true; });
  const doc = await store.doc(docId);
  assert.equal(doc.sections.length, 1); assert.equal(doc.sections.map((s) => s.xml).join(''), before, '문서는 그대로');
});

test('④ 닻 문단이 지워지면 반영하지 않는다 — 문서는 그대로', { timeout: 120000 }, async (t) => {
  const { store, service, docId, rid } = await written(t, { rid: true });
  const out = await service.agentEdit(docId, { rid, ops: [APPENDIX, TABLE, ...SPLIT] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const late = lateOf(store, docId);
  for (const p of pending(store, docId).filter((x) => x.pid !== late.pid)) await service.applyProposal(docId, p.pid, user);
  // 닻(본문 끝 문단 s0/p5)을 다른 호출이 통째로 지운다
  const del = await service.agentEdit(docId, { ops: [{ op: 'delete_paragraphs', at: 's0/p5' }] }, user, AGENT);
  assert.ok(!del.failed?.length, JSON.stringify(del.failed));
  const delPid = pending(store, docId).find((x) => x.pid !== late.pid).pid;
  await service.applyProposal(docId, delPid, user);
  assert.equal(lateOf(store, docId).lost, true, '닻을 잃은 제안');
  const before = (await store.doc(docId)).sections.length;
  await assert.rejects(() => service.applyProposal(docId, late.pid, user));
  assert.equal((await store.doc(docId)).sections.length, before, '구역은 나뉘지 않았다');
});

test('⑤ 요청 없이 낸 두 호출 — 앞 호출의 대기 제안까지 번호 차례로 모두 반영해도 나뉜다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = await written(t);
  const one = await service.agentEdit(docId, { ops: [{ op: 'insert', after: 's0/p2', paragraphs: [{ text: '앞 호출이 넣는 문단.' }] }] }, user, AGENT);
  assert.ok(!one.failed?.length, JSON.stringify(one.failed));
  const two = await service.agentEdit(docId, { ops: [APPENDIX, TABLE, ...SPLIT] }, user, AGENT);
  assert.ok(!two.failed?.length, JSON.stringify(two.failed));
  const late = lateOf(store, docId);
  assert.equal(late.pageLayout.ops[0].via.anchor, 's0/p5'); assert.equal(late.rid ?? null, null);
  await applyAll(service, store, docId);
  const doc = await assertSplit(store, docId, '⑤', 7);
  assert.equal(doc.text('s0/p3', 'final'), '앞 호출이 넣는 문단.');
});

test('⑥ 밀린 뒤 반영 → 되돌리기 → 다시 열기 → 다시 반영', { timeout: 120000 }, async (t) => {
  const { store, service, docId, rid } = await written(t, { rid: true });
  const out = await service.agentEdit(docId, { rid, ops: [APPENDIX, TABLE, ...SPLIT] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const human = await service.propose(docId, { type: 'insert', afterRef: 's0/p1', text: '사람이 끼워 넣은 문단.' }, user);
  await service.applyProposal(docId, human.pid ?? human.proposal?.pid, user);
  await applyAll(service, store, docId);
  await assertSplit(store, docId, '⑥ 반영', 7);
  const late = lateOf(store, docId);
  await service.undoProposal(docId, late.pid, user);
  assert.equal((await store.doc(docId)).sections.length, 1, '되돌리면 구역 하나');
  await service.reopenProposal(docId, late.pid, user);
  await service.applyProposal(docId, late.pid, user);
  await assertSplit(store, docId, '⑥ 다시 반영', 7);
});

// 이 요청이 닻보다 앞에도 문단을 넣으면 사본에서 닻의 번호가 밀린다 — 닻은 지금 문서의 주소(s0/p5)로 적혀야 하고, 반영할 때는 그 넣기가 먼저 반영돼 한 칸 따라 옮겨진다
test('⑦ 이 요청이 닻 앞에도 문단을 넣는다 — 닻은 지금 문서의 주소로, 사람의 넣기가 더 끼어도 부록 제목 앞에서 나뉜다', { timeout: 120000 }, async (t) => {
  const { store, service, docId, rid } = await written(t, { rid: true });
  const early = { op: 'insert', after: 's0/p1', paragraphs: [{ text: '요청이 앞쪽에 넣는 문단.' }] };
  const out = await service.agentEdit(docId, { rid, ops: [early, APPENDIX, TABLE, { op: 'split_section', before_ref: 's0/p7' }, SPLIT[1]] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const split = lateOf(store, docId).pageLayout.ops[0];
  assert.equal(split.before_ref, 's0/p7'); assert.deepEqual({ anchor: split.via.anchor, skip: split.via.skip }, { anchor: 's0/p5', skip: 1 }, '닻 = 지금 문서의 본문 끝 문단');
  const human = await service.propose(docId, { type: 'insert', afterRef: 's0/p3', text: '사람이 끼워 넣은 문단.' }, user);
  await service.applyProposal(docId, human.pid ?? human.proposal?.pid, user);
  await applyAll(service, store, docId);
  const doc = await assertSplit(store, docId, '⑦', 8);
  assert.equal(doc.text('s0/p2', 'final'), '요청이 앞쪽에 넣는 문단.');
});
