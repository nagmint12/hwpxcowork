// [hwpx-cowork] 2026-12-25 늦은 구역 나눔 — 이 요청이 새로 넣는 문단 앞에서 구역을 나눈다(split_section 의 before_ref = 넣기를 모두 반영한 사본의 주소). 모델을 부르지 않는다.
// 운영 실험 12-24·25 E4('부록 표는 가로 방향 쪽에') 여섯 건 가운데 다섯이 [넣기…, split_section(새 문단 주소), paper(section 1 가로)] 를 냈다가 '구역 나눔 위치가 본문 문단 범위 밖'으로 거절됐다
// (기관 서식 지침도 '그 구역에 들 내용을 넣은 뒤 split_section' 이라고 한다). 이제 그 묶음을 내용 뒤의 제안 하나로 받는다:
//  ① 한 호출: 넣기 + 구역 나눔 + 새 구역의 용지·머리말·쪽 번호 — [모두 반영] 차례로 반영하면 그 문단부터 새 구역(가로), 앞 구역은 그대로. 이름표에 나뉜 문단의 글
//  ② dry_run 뒤 patch 로 구역 나눔을 더해 저장(실험의 실제 꼴) — 직접 낸 것과 같다
//  ③ 앞 제안보다 먼저 반영하면 '먼저 반영' 오류(문서는 그대로), 앞 제안을 반영한 뒤에는 된다
//  ④ 앞 제안을 거절한 뒤 반영하면 STALE(엉뚱한 문단 앞에서 나누지 않는다)
//  ⑤ 넣기를 모두 반영해도 없는 주소 → 그 op 의 오류(반영한 뒤의 범위를 알린다), 아무것도 저장하지 않는다
//  ⑥ 넣을 내용이 없는 호출의 범위 밖 주소 → 예전대로 범위 오류(되는 길을 알린다)
//  ⑦ 문서에 있는 문단 앞의 구역 나눔은 예전 그대로(바로 미리 해 본다 — late 아님)
//  ⑧ 빈 문서의 첫 문단에 글을 쓴 요청이 끝나며 메모 문단이 맨 앞에 끼어도(문단이 한 칸 밀린다) 그 문단 앞에서 나뉜다
//   node --test tests/mcp_late_split_section.test.mjs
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
const BODY = { op: 'insert', after: 's0/p0', paragraphs: [{ text: '본문 제목' }, { text: '본문 첫 문단입니다.' }, { text: '본문 둘째 문단입니다.' }] };
const APPENDIX = { op: 'insert', after: 's0/p0', paragraphs: [{ text: '부록. 설비별 도입 명세표' }, { text: '부록의 설명 문단입니다.' }] };
const TABLE = { op: 'table', after: 's0/p0', caption: '설비별 도입 명세', rows: [['번호', '구분', '설비', '규격', '수량', '단가', '금액'], ['1', '하드웨어', '수집 모듈', 'OPC UA', '24', '1,500', '36,000']] };
// 넣기를 반영하면 s0: p0(빈 첫 문단) · p1~p3 본문 · p4 부록 제목 · p5 부록 설명 · 그 뒤 표
const SPLIT = [{ op: 'split_section', before_ref: 's0/p4' }, { op: 'paper', section: 1, orientation: 'landscape' }, { op: 'header', section: 1, text: '부록 머리말' }, { op: 'page_number', section: 1, position: 'BOTTOM_CENTER' }];

function setup(t, { agency = true } = {}) {
  setAgencySkill(agency);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-late-split-'));
  t.after(() => { setAgencySkill(true); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, ...(agency ? { experiments: { agencySkill: true } } : {}) };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'doc.hwpx', bytes: fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '부록을 가로 쪽에 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
const paperOf = (sec) => { const pp = /<hp:pagePr\b[^>]*>/.exec(sec.xml)?.[0] || ''; return { landscape: /\blandscape="([A-Z_]+)"/.exec(pp)?.[1] ?? null, tables: (sec.xml.match(/<hp:tbl\b/g) || []).length, paras: sec.bodyParas.length, header: /<hp:header\b/.test(sec.xml) }; };
const pending = (store, docId) => store.readMeta(docId).proposals.filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid);
async function applyAll(service, store, docId) { for (;;) { const p = pending(store, docId)[0]; if (!p) break; await service.applyProposal(docId, p.pid, user); } }
const labelsOf = (out) => [...(out.structure?.labels || []), ...(out.saved || []).flatMap((s) => s.labels || [])].map(String);
const noteTexts = (out) => (Array.isArray(out.notes) ? out.notes : []).map((n) => String(n?.note ?? n));
async function assertSplit(store, docId, what) {
  const doc = await store.doc(docId);
  assert.equal(doc.sections.length, 2, `${what}: 구역 둘`);
  const [s0, s1] = doc.sections.map(paperOf);
  assert.notEqual(s1.landscape, s0.landscape, `${what}: 새 구역만 가로`); assert.equal(s1.tables, 1, `${what}: 표는 새 구역에`); assert.equal(s0.tables, 0);
  assert.equal(doc.text('s1/p0', 'final'), '부록. 설비별 도입 명세표', `${what}: 부록 제목부터 새 구역`); assert.equal(doc.text('s0/p3', 'final'), '본문 둘째 문단입니다.');
  assert.ok(s1.header, `${what}: 새 구역의 머리말`);
  return doc;
}

test('① 한 호출 — 넣기 + 새 문단 앞 구역 나눔 + 새 구역의 용지·머리말·쪽 번호', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const ops = [BODY, APPENDIX, TABLE, ...SPLIT];
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, AGENT);
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed));
  assert.ok(labelsOf(dry).some((l) => l.startsWith('「부록. 설비별 도입 명세표」 앞에서 구역 나누기')), JSON.stringify(dry.structure));
  assert.ok(noteTexts(dry).some((n) => n.includes('split_section') && n.includes('반영한 뒤의 문단')), JSON.stringify(dry.notes));
  assert.equal(store.readMeta(docId).proposals.length, 0, 'dry_run 은 저장하지 않는다');
  const out = await service.agentEdit(docId, { rid, ops }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const made = pending(store, docId); const late = made.at(-1);
  assert.equal(late.type, 'page_layout'); assert.equal(late.pageLayout.late, true, '늦은 묶음은 맨 뒤 제안'); assert.equal(late.pageLayout.ops[0].op, 'split_section'); assert.equal(late.pageLayout.ops[0].late, true);
  assert.ok(late.pageLayout.labels.some((l) => l.includes('「부록. 설비별 도입 명세표」')), JSON.stringify(late.pageLayout.labels));
  await applyAll(service, store, docId);
  await assertSplit(store, docId, '①');
  // 되돌리기: 구역 나눔 제안 하나를 되돌리면 구역 하나로
  await service.undoProposal(docId, late.pid, user);
  assert.equal((await store.doc(docId)).sections.length, 1, '되돌리면 구역 하나');
});

test('② dry_run 뒤 patch 로 구역 나눔을 더해 저장 — 직접 낸 것과 같다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const first = await service.agentEdit(docId, { rid, dryRun: true, ops: [BODY, APPENDIX, TABLE] }, user, AGENT);
  assert.ok(first.dry_run_id && !first.failed?.length, JSON.stringify(first.failed));
  const second = await service.agentEdit(docId, { rid, dryRun: true, dryRunId: first.dry_run_id, patch: SPLIT.map((op) => ({ after_op: 2, add: op })).reverse() }, user, AGENT);
  assert.ok(!second.failed?.length, JSON.stringify(second.failed)); assert.ok(second.dry_run_id);
  assert.ok(labelsOf(second).some((l) => l.includes('「부록. 설비별 도입 명세표」')), JSON.stringify(second.structure));
  const saved = await service.agentEdit(docId, { rid, dryRunId: second.dry_run_id }, user, AGENT);
  assert.ok(!saved.failed?.length, JSON.stringify(saved.failed));
  await applyAll(service, store, docId);
  await assertSplit(store, docId, '②');
});

test('③ 앞 제안보다 먼저 반영하면 알리고 그대로 둔다 — 앞 제안을 반영한 뒤에는 된다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const out = await service.agentEdit(docId, { rid, ops: [BODY, APPENDIX, TABLE, ...SPLIT] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const late = pending(store, docId).at(-1);
  await assert.rejects(() => service.applyProposal(docId, late.pid, user), (e) => { assert.equal(e.code, 'STALE'); assert.match(e.message, /먼저 #\d+/); assert.match(e.message, /반영하세요/); return true; });
  assert.equal((await store.doc(docId)).sections.length, 1); assert.equal(store.readMeta(docId).proposals.find((x) => x.pid === late.pid).status, 'pending');
  await applyAll(service, store, docId);
  await assertSplit(store, docId, '③');
});

test('④ 앞 제안을 거절한 뒤에는 STALE — 엉뚱한 문단 앞에서 나누지 않는다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  await service.agentEdit(docId, { rid, ops: [BODY, APPENDIX, TABLE, ...SPLIT] }, user, AGENT);
  const list = pending(store, docId); const late = list.at(-1);
  await service.rejectProposal(docId, list[0].pid, user);   // 본문 넣기를 거절
  for (const p of pending(store, docId)) if (p.pid !== late.pid) await service.applyProposal(docId, p.pid, user);
  await assert.rejects(() => service.applyProposal(docId, late.pid, user), (e) => { assert.equal(e.code, 'STALE'); assert.match(e.message, /앞 제안들을 모두 반영한 문서/); assert.match(e.message, /본문 문단/); return true; });
  assert.equal((await store.doc(docId)).sections.length, 1, '나누지 않았다');
});

test('⑤ 넣기를 모두 반영해도 없는 주소 — 그 op 의 오류, 아무것도 저장하지 않는다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const ops = [BODY, APPENDIX, { op: 'split_section', before_ref: 's0/p40' }, { op: 'paper', section: 1, orientation: 'landscape' }];
  for (const dryRun of [true, false]) {
    const out = await service.agentEdit(docId, { rid, dryRun, ops }, user, AGENT);
    assert.equal(out.failed?.length, 1, JSON.stringify(out)); assert.equal(out.failed[0].op, 2);
    assert.match(out.failed[0].error, /구역 나눔 위치가 본문 문단 범위 밖입니다/); assert.match(out.failed[0].error, /넣기를 반영한 뒤 s0 는 p1~p5 앞에서 나눌 수 있습니다/);
    assert.equal(store.readMeta(docId).proposals.length, 0);
  }
});

test('⑥ 넣을 내용이 없는 호출의 범위 밖 주소 — 예전대로 범위 오류 · ⑦ 문서에 있는 문단 앞은 예전 그대로', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  let text = null;
  try { const out = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'split_section', before_ref: 's0/p3' }, { op: 'paper', section: 1, orientation: 'landscape' }] }, user, AGENT); text = JSON.stringify(out.failed || out); } catch (e) { text = e.message; }
  assert.match(text, /구역 나눔 위치가 본문 문단 범위 밖입니다/); assert.match(text, /p0 하나라 나눌 자리가 없다/); assert.match(text, /같은 호출\(또는 그 dry_run 의 patch\)/);
  assert.equal(store.readMeta(docId).proposals.length, 0);
  // ⑦ 내용을 먼저 반영한 문서: 있는 문단 앞의 구역 나눔은 late 가 아니다(지금 문서 주소 — 대기 중 주소 옮기기 대상)
  await service.agentEdit(docId, { rid, ops: [BODY, APPENDIX, TABLE] }, user, AGENT); await applyAll(service, store, docId);
  const out = await service.agentEdit(docId, { rid, ops: SPLIT }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const p = pending(store, docId).at(-1); assert.ok(!p.pageLayout.late, '있는 문단 앞은 예전 길'); assert.ok(!p.pageLayout.ops[0].late);
  await applyAll(service, store, docId);
  await assertSplit(store, docId, '⑦');
});

test('⑧ 첫 문단에 글을 쓴 요청이 끝나며 메모 문단이 맨 앞에 끼어도 그 문단 앞에서 나뉜다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  // 첫 문단(s0/p0)에 제목을 쓰고(메모 전용 문단이 따로 끼는 꼴), 그 뒤에 본문·부록을 넣는다 — 사본에서는 p0 제목 · p1~p3 본문 · p4 부록 제목
  const ops = [{ op: 'replace', at: 's0/p0', find: '', with: '문서 제목' }, BODY, APPENDIX, TABLE, ...SPLIT];
  const out = await service.agentEdit(docId, { rid, ops, done: '부록을 가로 구역에 넣었습니다.' }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const late = pending(store, docId).at(-1); assert.equal(late.pageLayout.late, true);
  const before = (await store.doc(docId)).sections[0].bodyParas.length;
  await applyAll(service, store, docId);
  const doc = await store.doc(docId);
  assert.equal(doc.sections.length, 2, `구역 둘(반영 전 문단 ${before}개)`);
  assert.equal(doc.text('s1/p0', 'final'), '부록. 설비별 도입 명세표', '메모 문단이 끼어도 부록 제목부터 새 구역');
  assert.notEqual(paperOf(doc.sections[1]).landscape, paperOf(doc.sections[0]).landscape);
});
