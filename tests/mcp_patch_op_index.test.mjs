// [hwpx-cowork] 2026-12-25(4) dry_run 영수증의 op 번호표 · patch 가 엉뚱한 op 를 가리켰을 때의 오류 글. 모델을 부르지 않는다.
// 운영 4차 실험 E3 두 건(Claude Code·서버 AI): op 25개쯤인 dry_run 에서 도식 표를 고치려고 patch 의 diagram 을 두 칸 앞 그림 op·한 칸 앞 넣기 op 에 합쳤다(번호를 잘못 셌다).
// 그 op 가 받는 키가 아니어서 거절됐지만 받는 키였다면 엉뚱한 op 가 조용히 바뀐다 — 번호를 세지 않아도 되게 영수증이 개체·구조 op 의 번호를 싣는다:
//  ① op 가 여덟 개 이상인 dry_run 영수증에 op_index — 개체·구조 op 의 번호·종류·캡션 머리(도식 표는 '(diagram)'), 글 op 는 수만
//  ② op 가 적은 dry_run 에는 싣지 않는다 · 저장 영수증에도 없다(저장 영수증은 saved 가 op 번호를 싣는다)
//  ③ patch 의 merge 가 그 키를 받지 않는 op 를 가리키면 오류 글이 그 키가 든 op 의 번호를 알린다 — 바로 그 번호로 고쳐 내면 된다
//   node --test tests/mcp_patch_op_index.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { opIndexLine } from '../server/mcp2/service.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'claude-code';
const para = (text) => ({ op: 'insert', after: 's0/p0', paragraphs: [{ text }] });
const table = (caption) => ({ op: 'table', after: 's0/p0', caption, rows: [['구분', '값'], ['가', '1']] });
const DIAGRAM = { cols_mm: [30, 10, 30], rows_mm: [10, 6, 10], boxes: [{ at: 'r0c0:r0c2', text: '총괄' }, { at: 'r2c0', text: '실무 하나' }, { at: 'r2c2', text: '실무 둘' }] };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect x="10" y="10" width="380" height="180" fill="#2F5597"/></svg>';
// 실험의 꼴: 글 → 표 → 글 → 그림 → 글 → 도식 표(맨 뒤)
const OPS = [para('하나'), table('연령대별 응답자 수와 비율을 정리한 표'), para('둘'), table('분야별 만족도'), para('셋'), { op: 'figure', after: 's0/p0', svg: SVG, width_mm: 100, caption: '우선 추진 과제' }, para('넷'),
  { op: 'table', after: 's0/p0', caption: '추진 체계', diagram: DIAGRAM }];

function setup(t) {
  setAgencySkill(true);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-op-index-'));
  t.after(() => { setAgencySkill(true); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'doc.hwpx', bytes: fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '보고서를 써 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}

test('① ② op 번호표 — 개체·구조 op 의 번호·종류·캡션 머리, 글 op 는 수만 · op 가 적으면 없다', { timeout: 120000 }, async (t) => {
  const { service, docId } = setup(t); const rid = await request(service, docId);
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops: OPS }, user, AGENT);
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed));
  assert.equal(dry.op_index, '1 table 「연령대별 응답자 수와 비율…」 · 3 table 「분야별 만족도」 · 5 figure 「우선 추진 과제」 · 7 table(diagram) 「추진 체계」 — 나머지 4개는 글 op(insert·replace 등)');
  const few = await service.agentEdit(docId, { rid, dryRun: true, ops: OPS.slice(0, 7) }, user, AGENT);
  assert.ok(!few.failed?.length, JSON.stringify(few.failed)); assert.equal(few.op_index, undefined, 'op 가 일곱 개면 싣지 않는다');
  const saved = await service.agentEdit(docId, { rid, ops: OPS }, user, AGENT);
  assert.ok(!saved.failed?.length, JSON.stringify(saved.failed)); assert.equal(saved.op_index, undefined, '저장 영수증은 saved 가 번호를 싣는다'); assert.ok(saved.saved.some((s) => s.op === 7));
  // 글 op 뿐이면 싣지 않는다 · 많으면 앞의 40개와 남은 수
  assert.equal(opIndexLine(Array.from({ length: 9 }, (_, index) => ({ index, name: 'insert', op: {} }))), null);
  const many = opIndexLine(Array.from({ length: 45 }, (_, index) => ({ index, name: 'table', op: {} })));
  assert.match(many, /^0 table · 1 table · /); assert.match(many, / · 39 table 외 5개$/);
});

test('③ patch 가 그 키를 받지 않는 op 를 가리키면 그 키가 든 op 의 번호를 알린다 — 그 번호로 고쳐 내면 된다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops: OPS }, user, AGENT);
  assert.ok(!dry.failed?.length && dry.dry_run_id, JSON.stringify(dry.failed));
  const next = { ...DIAGRAM, boxes: [...DIAGRAM.boxes.slice(0, 2), { at: 'r2c2', text: '실무 둘(보강)' }] };
  // 실험의 착오: 도식 표(ops[7])를 고치려던 것을 두 칸 앞 그림 op 에 — 그리고 한 칸 앞 넣기 op 에
  for (const wrong of [5, 6]) {
    const out = await service.agentEdit(docId, { rid, dryRunId: dry.dry_run_id, patch: [{ op: wrong, merge: { diagram: next } }], done: '끝' }, user, AGENT);
    assert.equal(out.saved.length, 0); assert.equal(out.failed.length, 1); assert.equal(out.failed[0].op ?? out.failed[0].index, wrong);
    assert.match(out.failed[0].error, /Unrecognized key: "diagram"/); assert.match(out.failed[0].error, /이 dry_run 에서 diagram 키가 든 op: ops\[7\]\(table\)/, out.failed[0].error.slice(0, 200) + ' … ' + out.failed[0].error.slice(-120));
  }
  assert.equal(store.readMeta(docId).proposals.length, 0, '아무것도 저장하지 않았다');
  const ok = await service.agentEdit(docId, { rid, dryRunId: dry.dry_run_id, patch: [{ op: 7, merge: { diagram: next } }] }, user, AGENT);
  assert.ok(!ok.failed?.length, JSON.stringify(ok.failed)); assert.ok(ok.saved.length >= 8);
});
