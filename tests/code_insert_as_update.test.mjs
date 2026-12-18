// [hwpx-cowork] 2026-12-13 문단마다 하나인 조판 부호(단 정의·제목 차례 표시)를 이미 그 부호가 있는 문단에 insert 하면 그 부호의 update 로 받는다
// (실험 agency5 e3pdf-cc-2 — 새 문서 s0/p0 에는 구역 단 정의가 늘 있는데 AI 가 {op:'code', action:'insert', kind:'columns', at:'s0/p0', count:2, type:'NEWSPAPER'} 를 냈고
// CODE_EXISTS '이미 단 정의가 있습니다 — 그 부호를 update 로 고칩니다' 로 실패해 다시 읽고 다시 냈다). 사용자 규칙: AI 실수는 서버 규칙(받기·자동 고침)으로 —
// 영수증 글이 update 로 한 것과 그 부호 주소를 알린다. 엔진 engine/codes.js insertCode·checkCodeOp·applyCodeOp.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import * as C from '../engine/codes.js';
import { root } from './helpers/server.mjs';

const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const columnsOf = (doc, at) => C.listCodes(doc, at).filter((c) => c.ref === at && c.kind === 'columns');

test('엔진: 구역 단 정의가 있는 s0/p0 에 columns insert = 그 단 정의의 update(준 값만) — 부호는 하나, 영수증에 update', async () => {
  const doc = await HwpxDoc.load(blankBytes());
  const before = columnsOf(doc, 's0/p0');
  assert.equal(before.length, 1, '새 문서 첫 문단에는 구역 단 정의가 있다');
  const op = { op: 'code', action: 'insert', kind: 'columns', at: 's0/p0', count: 2, type: 'NEWSPAPER' };   // e3pdf-cc-2 의 op 그대로
  const chk = C.checkCodeOp(doc, op);
  assert.equal(chk.asUpdate, before[0].code, '검사는 오류 없이 그 부호의 update 로');
  const r = C.applyCodeOp(doc, op);
  assert.match(r.label, /^조판 부호 고치기: 단 정의\(2단\) — s0\/p0#c\d+ · 이 문단에 이미 단 정의\(s0\/p0#c\d+\)가 있어 insert 를 그 부호의 update 로 했습니다/, r.label);
  const after = columnsOf(doc, 's0/p0');
  assert.equal(after.length, 1, '단 정의를 하나 더 만들지 않는다');
  assert.equal(after[0].props.count, 2); assert.equal(after[0].props.type, 'NEWSPAPER');
  assert.equal(after[0].props.gap_mm, 8, '한 단 → 여러 단이면 update 와 같은 기본 간격 8mm');
  assert.match(after[0].label, /^구역 단 정의\(2단/, '구역의 단 정의 그대로(지우거나 옮기지 않음)');
  // 저장·다시 열기
  const again = await HwpxDoc.load(await doc.save());
  assert.deepEqual(columnsOf(again, 's0/p0').map((c) => c.props.count), [2]);
  // 같은 값을 또 넣으면 그대로(영수증에 '그대로')
  const same = C.applyCodeOp(again, op);
  assert.match(same.label, /^조판 부호 그대로: .*이미 같은 값의 /, same.label);
  // 값 하나만(count 없이) — 단 정의가 이미 있으면 update 로 받는다
  const line = C.applyCodeOp(again, { op: 'code', action: 'insert', kind: 'columns', at: 's0/p0', line: true });
  assert.match(line.label, /update 로 했습니다/);
  assert.deepEqual(columnsOf(again, 's0/p0').map((c) => [c.props.count, c.props.line]), [[2, true]]);
});

test('엔진: 단 정의가 없는 문단은 예전 넣기 그대로 · 받지 않는 값은 예전 오류 그대로', async () => {
  const doc = await HwpxDoc.load(blankBytes());
  doc.insertFinalParagraphsAfter(0, 0, ['둘째 문단']);
  const r = C.applyCodeOp(doc, { op: 'code', action: 'insert', kind: 'columns', at: 's0/p1', count: 2 });
  assert.match(r.label, /^조판 부호 넣기: 단 정의\(2단\) — s0\/p1/);
  assert.equal(columnsOf(doc, 's0/p1').length, 1);
  const check = (op) => { try { C.checkCodeOp(doc, op); return null; } catch (e) { return e.message; } };
  assert.match(check({ action: 'insert', kind: 'columns', at: 's0/p0', url: 'x' }), /columns 은\(는\) url 을\(를\) 받지 않습니다/, '틀린 값은 update 로 바꾸지 않고 예전 글');
  assert.match(check({ action: 'insert', kind: 'columns', at: 's0/p0' }), /count 이\(가\) 필요합니다/, '바꿀 값이 하나도 없으면 예전 넣기 오류');
});

test('엔진: 제목 차례 표시 — 이미 있으면 update(차례 숨김 → 표시), 같으면 그대로', async () => {
  const doc = await HwpxDoc.load(blankBytes());
  doc.insertFinalParagraphsAfter(0, 0, ['제1장 서론']);
  C.insertCode(doc, 's0/p1', { kind: 'title_mark', exclude: true });
  const marks = () => C.listCodes(doc, 's0/p1').filter((c) => c.kind === 'title_mark');
  assert.deepEqual(marks().map((c) => c.props.exclude), [true]);
  const r = C.applyCodeOp(doc, { op: 'code', action: 'insert', kind: 'title_mark', at: 's0/p1' });
  assert.match(r.label, /^조판 부호 고치기: 제목 차례 표시 — s0\/p1#c\d+ · 이 문단에 이미 제목 차례 표시/, r.label);
  assert.deepEqual(marks().map((c) => c.props.exclude), [false], '하나 그대로, insert 의 기본(차례에 보임)으로');
  const same = C.insertCode(doc, 's0/p1', { kind: 'title_mark' });
  assert.equal(same.same, true);
  assert.equal(marks().length, 1);
  assert.equal(doc.text('s0/p1'), '제1장 서론', '글은 그대로');
});

test('서비스(v3 edit): e3pdf-cc-2 의 op — 오류 없이 제안 하나, 영수증 labels 에 update, 반영하면 2단', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-code-upd-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'cols.hwpx', bytes: blankBytes(), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '2단으로', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  const ops = [{ op: 'paper', section: 0, orientation: 'landscape' }, { op: 'code', action: 'insert', kind: 'columns', at: 's0/p0', count: 2, type: 'NEWSPAPER' }];
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, 'codex');
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed));
  const out = await service.agentEdit(docId, { rid, ops }, user, 'codex');
  assert.ok(!out.failed?.length && !out.apply_failed?.length, JSON.stringify(out.failed || out.apply_failed));
  const p = (await service.listProposals(docId)).find((x) => x.status === 'pending' && x.pageLayout);
  assert.ok(p, '쪽 구성 묶음 제안 하나');
  assert.match(p.pageLayout.labels.join('\n'), /insert 를 그 부호의 update 로 했습니다/, p.pageLayout.labels.join('\n'));
  await service.applyProposal(docId, p.pid, user);
  const doc = await store.doc(docId);
  assert.deepEqual(columnsOf(doc, 's0/p0').map((c) => [c.props.count, c.props.type]), [[2, 'NEWSPAPER']]);
});
