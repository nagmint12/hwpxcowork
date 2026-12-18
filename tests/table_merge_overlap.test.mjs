// 겹치는 병합을 서버가 맞추기(2026-12-13 사례 e4-cx-1 — 사용자 규칙 'AI 실수는 엔진·지시 문제: 서버가 받아 맞추고 영수증으로 알린다').
// 실제 실행: 예시 표(39×14)를 본뜬 새 표(table {like:{attachment_id, resource, table}})에 AI 가 병합 97개를 주었는데, 서버가 같은 크기 본보기의 합친 칸
// (5, 2)~(6, 4) 를 먼저 합친 뒤 AI 의 r4c1:r5c4 가 그 가운데를 잘라 TABLE_RANGE 로 호출 전체가 거절됐다.
// 규칙: ① AI 병합끼리 겹치면 합이 꼭 직사각형일 때 그 하나로(같은 범위·안에 든 범위 포함 — engine/table-edit.js planMerges)
//       ② 본보기 표에서 따라온 합친 칸이 AI 병합과 겹치면 본보기 것을 빼고 AI 것을 따른다(같은 문서 표 like 와 같은 규칙)
//       ③ 표 고치기 merge 가 합친 칸의 가운데를 자르면 합이 꼭 직사각형일 때 그 직사각형으로 넓힌다(engine/table-edit.js widenMergeRange)
//       합이 직사각형이 아닌 겹침만 예전처럼 거절(품을 범위의 예와 함께). 예시 문서는 시험 도우미가 엔진으로 만든 것(실제 기관 문서 아님)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { planMerges } from '../engine/table-edit.js';
import { editPageLayout } from '../engine/page-layout.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const VERIFY_NOTE = Symbol.for('hwpx-cowork.verifyNote');
const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const spans = (t) => t.cells.filter((c) => c.rowSpan > 1 || c.colSpan > 1).map((c) => `r${c.row}c${c.col}:r${c.row + c.rowSpan - 1}c${c.col + c.colSpan - 1}`).sort();
const merge = (r0, c0, r1, c1) => ({ op: 'merge', range: { row_from: r0, col_from: c0, row_to: r1, col_to: c1 } });
const LIKE = 's0/p13#t0';   // 도우미 예시 A 의 4×3 표

test('planMerges: 같은 범위·안에 든 범위·합이 직사각형인 겹침은 하나로(알림 한 줄씩), 합이 직사각형이 아닌 겹침만 conflict', () => {
  assert.deepEqual(planMerges(['r0c0:r0c1', 'r2c0:r3c0']), { merges: ['r0c0:r0c1', 'r2c0:r3c0'], notes: [], conflict: null }, '겹치지 않으면 그대로');
  const same = planMerges(['r0c0:r0c1', 'r0c0:r0c1']);
  assert.deepEqual(same.merges, ['r0c0:r0c1']); assert.equal(same.notes.length, 1);
  const inside = planMerges(['r0c0:r2c2', 'r1c1:r1c2', 'r3c0:r3c1']);
  assert.deepEqual(inside.merges, ['r0c0:r2c2', 'r3c0:r3c1']); assert.match(inside.notes[0], /merges\[0\] r0c0:r2c2 \+ merges\[1\] r1c1:r1c2 → r0c0:r2c2/);
  const rect = planMerges(['r4c1:r5c4', 'r5c1:r6c4']);
  assert.deepEqual(rect.merges, ['r4c1:r6c4']);
  // 사슬: 셋이 차례로 이어져 하나가 된다
  assert.deepEqual(planMerges(['r0c0:r0c1', 'r0c1:r0c2', 'r0c2:r0c3']).merges, ['r0c0:r0c3']);
  // 합이 직사각형이 아님 → conflict(두 범위와 둘을 품는 범위)
  const bad = planMerges(['r4c1:r5c4', 'r5c2:r6c4']);
  assert.equal(bad.merges, null); assert.deepEqual([bad.conflict.i, bad.conflict.j], [0, 1]);
  assert.match(bad.conflict.text, /겹칩니다/); assert.match(bad.conflict.text, /r4c1:r6c4/);
});

test('표 고치기 merge: 합친 칸의 가운데를 잘라도 합이 직사각형이면 넓혀 합치고 이름표로 알린다, 아니면 TABLE_RANGE(품을 범위 예)', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  doc.editTable(LIKE, [merge(0, 1, 0, 2)]);
  const out = doc.editTable(LIKE, [merge(0, 0, 0, 1)]);
  assert.deepEqual(spans(doc._tableTarget(LIKE).t), ['r0c0:r0c2']);
  assert.ok(out.labels.some((l) => /합칠 범위 \(0, 0\)~\(0, 1\) 를 \(0, 0\)~\(0, 2\) 로 넓힘/.test(l)), out.labels.join(' | '));
  // 안에 든 범위(이미 합친 칸 안을 다시 합치기) → 그 합친 칸 그대로
  doc.editTable(LIKE, [merge(1, 0, 3, 1)]);
  doc.editTable(LIKE, [merge(2, 0, 2, 1)]);
  assert.deepEqual(spans(doc._tableTarget(LIKE).t), ['r0c0:r0c2', 'r1c0:r3c1']);
  // 합이 직사각형이 아님(ㄱ자) → 거절, 품을 범위의 예
  assert.throws(() => doc.editTable(LIKE, [merge(0, 1, 1, 2)]), (e) => e.code === 'TABLE_RANGE' && /가운데를 자릅니다/.test(e.message) && /예: \(0, 0\)~\(3, 2\)/.test(e.message));
});

test('예시 표를 본뜬 새 표(table_like): 본보기 합친 칸이 AI merges 와 겹치면 AI 것을 따르고, AI merges 끼리 겹침도 맞춰 이름표에 알린다(사례 e4-cx-1)', () => {
  const src = loadDoc(makeAgency('A').bytes);
  src.editTable(LIKE, [merge(1, 1, 2, 2), merge(3, 0, 3, 1)]);   // 본보기의 합친 칸 둘
  const rows = [['머리1', '머리2', '머리3'], ['가', '', ''], ['', '', ''], ['라', '', '바']];
  const like = { attachment_id: 'a', table: LIKE };
  // 예전: 본보기 (1, 1)~(2, 2) 를 먼저 합친 뒤 AI r1c0:r2c1 이 그 가운데를 잘라 TABLE_RANGE 로 거절됐다
  const doc = blank();
  const r = editPageLayout(doc, [{ op: 'table_like', after: 's0/p0', like, rows, merges: ['r1c0:r2c1', 'r1c0:r1c1'] }], { documentOf: () => src });
  const key = r.reports[0].table;
  assert.deepEqual(spans(doc._tableTarget(key).t), ['r1c0:r2c1', 'r3c0:r3c1'], 'AI 병합 + 겹치지 않는 본보기 병합');
  assert.match(r.labels[0], /병합 맞춤/);
  assert.match(r.labels[0], /merges\[0\] r1c0:r2c1 \+ merges\[1\] r1c0:r1c1 → r1c0:r2c1/);
  assert.match(r.labels[0], /예시 표의 합친 칸 1개\(r1c1:r2c2\)는 merges 와 겹쳐 merges 를 따름/);
  // merges 를 주지 않으면 예전처럼 본보기 병합을 모두 따른다(이름표에 알림 없음)
  const plain = blank();
  const r2 = editPageLayout(plain, [{ op: 'table_like', after: 's0/p0', like, rows }], { documentOf: () => src });
  assert.deepEqual(spans(plain._tableTarget(r2.reports[0].table).t), ['r1c1:r2c2', 'r3c0:r3c1']);
  assert.doesNotMatch(r2.labels[0], /병합 맞춤/);
  // 본보기와 같은 범위를 준 AI 병합은 알림 없이 그대로
  const again = blank();
  const r3 = editPageLayout(again, [{ op: 'table_like', after: 's0/p0', like, rows, merges: ['r1c1:r2c2'] }], { documentOf: () => src });
  assert.deepEqual(spans(again._tableTarget(r3.reports[0].table).t), ['r1c1:r2c2', 'r3c0:r3c1']);
  assert.doesNotMatch(r3.labels[0], /병합 맞춤/);
  // AI 병합끼리의 합이 직사각형이 아니면 거절(어느 직사각형인지 고를 수 없다)
  assert.throws(() => editPageLayout(blank(), [{ op: 'table_like', after: 's0/p0', like, rows, merges: ['r0c0:r1c1', 'r1c1:r2c2'] }], { documentOf: () => src }),
    (e) => e.code === 'TABLE_RANGE' && /merges\[0\] r0c0:r1c1 와 merges\[1\] r1c1:r2c2 가 겹칩니다/.test(e.message));
});

test('새 표(table)의 merges: 합이 직사각형인 겹침은 하나로 저장·반영하고 영수증 warning 으로 알린다, 아니면 만들 때 거절', { timeout: 120000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-merge-fit-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
  const docId = store.create({ fileName: 'a.hwpx', bytes: makeAgency('A').bytes, by: user.name }).id;
  const rows = [['구분', '', 'N'], ['성별', '남', '1'], ['', '여', '2']];
  const p = await service.propose(docId, { type: 'table', afterRef: 's0/p0', table: { rows, merges: ['r0c0:r0c1', 'r1c0:r2c0', 'r0c0:r0c1'] } }, user, 'claude-code');
  assert.deepEqual(p.table.merges, ['r0c0:r0c1', 'r1c0:r2c0']);
  assert.match(p[VERIFY_NOTE], /^병합 맞춤\(저장됨\): merges\[0\] r0c0:r0c1 \+ merges\[2\] r0c0:r0c1 → r0c0:r0c1/);
  await service.applyProposal(docId, p.pid, user);
  const after = (await service.listProposals(docId)).find((x) => x.pid === p.pid);
  const doc = await store.doc(docId);
  assert.deepEqual(spans(doc.tables().find((x) => x.key === after.tableKey)), ['r0c0:r0c1', 'r1c0:r2c0']);
  await assert.rejects(service.propose(docId, { type: 'table', afterRef: 's0/p0', table: { rows, merges: ['r0c0:r1c1', 'r1c1:r2c2'] } }, user, 'claude-code'), /겹칩니다/);
});
