// 표 꼴(look)의 병합이 AI 가 따로 준 칸 글 여럿을 한 칸에 모을 때 영수증 알림(2026-12-21 — 18번 재시험).
// 실제 실행: 꼴 「요건 표」의 머리 병합 r0c0:r0c1 이 AI 의 머리 칸 「구 분」·「번호」를 한 칸의 두 문단으로 모았는데 영수증에 말이 없었다.
// 규칙(2026-12-30 바꿈): 막지 않고, 칸마다 글이 있는 자리는 꼴의 병합을 하지 않는다 — warning(제안의 VERIFY_NOTE) 한 줄에 자리·꼴대로 합치는 길. 덮이는 칸이 비면 꼴대로 합치고 알리지 않는다.
// 예전 기대(12-21~12-30)는 '합쳐서 두 문단으로 모으고 알린다'였다. 클라우드 실험에서 merges:[] 로 병합을 거절한 표까지 머리글 둘이 한 칸에 모여, AI 가 준 칸 글을 서버가 바꾸지 않게 고쳤다.
// 예시 문서는 시험 도우미가 엔진으로 만든 것(실제 기관 문서 아님), 꼴은 지어낸 3열 자료 표 꼴.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const VERIFY_NOTE = Symbol.for('hwpx-cowork.verifyNote');
const cell = { lines: { left: 'SOLID 0.12 #000000', right: 'SOLID 0.12 #000000', top: 'SOLID 0.12 #000000', bottom: 'SOLID 0.12 #000000' } };
const LOOK = { kind: 'grid', cols: 3, col_widths_mm: [10, 12, 120], header_rows: 1, header: [{ height_mm: 7.5, cells: [cell, cell, cell] }], body: { height_mm: 7, cells: [cell, cell, cell] }, header_merges: ['r0c0:r0c1'] };

test('표 꼴 병합 자리에 글 있는 칸이 둘 이상이면 합치지 않고 영수증 warning 한 줄, 한 칸만 글이면 꼴대로 합치고 알림 없음', { timeout: 120000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-look-merge-note-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
  const docId = store.create({ fileName: 'a.hwpx', bytes: makeAgency('A').bytes, by: user.name }).id;
  const body = [['입지', '1', '생활권 안에 있어야 함'], ['면적', '2', '100㎡ 이상']];
  // 18번 꼴: 머리 칸 셋을 모두 줌 → r0c0·r0c1 을 합치지 않는다
  const p = await service.propose(docId, { type: 'table', afterRef: 's0/p0', table: { rows: [['구 분', '번호', '요 건'], ...body], headerRows: 1, look: structuredClone(LOOK) } }, user, 'claude-code');
  assert.match(p[VERIFY_NOTE] || '', /^표 꼴 병합\(저장됨\): 꼴의 병합 r0c0:r0c1 은 하지 않음 — 그 자리의 칸마다 글이 있다/);
  assert.match(p[VERIFY_NOTE], /왼쪽 위 칸에만 글을 주고 덮이는 칸은 ''/);
  assert.equal(p.status, 'pending', '막지 않는다 — 제안은 저장됨');
  await service.applyProposal(docId, p.pid, user);
  const after = (await service.listProposals(docId)).find((x) => x.pid === p.pid);
  const doc = await store.doc(docId);
  const tab = doc.tables().find((x) => x.key === after.tableKey);
  assert.deepEqual(tab.cells.filter((c) => c.row === 0).map((c) => c.text), ['구 분', '번호', '요 건'], '머리 칸 셋이 따로');
  // 꼴대로 한 칸에만 글 → 알림 없음
  const q = await service.propose(docId, { type: 'table', afterRef: 's0/p0', table: { rows: [['구 분', '', '요 건'], ...body], headerRows: 1, look: structuredClone(LOOK) } }, user, 'claude-code');
  // [2026-12-25(9)] 열 너비 알림(표 꼴(저장됨): …)은 따로다 — 이 꼴의 10mm 열에 '입지'·'면적'을 넣으면 두 글자가 갈려 글 길이로 정한다
  assert.doesNotMatch(q[VERIFY_NOTE] || '', /표 꼴 병합/); assert.match(q[VERIFY_NOTE] || '', /^표 꼴\(저장됨\): 열 너비는 칸 글 길이로 정했다/);
  // look 없는 새 표(AI 가 준 merges)는 이 알림과 상관없다
  const r = await service.propose(docId, { type: 'table', afterRef: 's0/p0', table: { rows: [['구 분', '번호', '요 건'], ...body], merges: ['r0c0:r0c1'] } }, user, 'claude-code');
  assert.doesNotMatch(r[VERIFY_NOTE] || '', /표 꼴 병합/);
});
