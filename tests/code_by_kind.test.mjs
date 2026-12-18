// [hwpx-cowork] 2026-12-14 조판 부호 update·delete 를 code(부호 주소) 없이 at(문단) + kind 로 준 꼴 — 그 문단에 그 종류의 부호가 하나뿐이면 그 부호로 받는다.
// 실제 AI 검증(artifacts/agency-frame-20261213/runs-ai/v1 — Codex): 예시 범위를 넣으며 그 문단의 쪽 번호 부호를 빼려고 fill 에
// {op:'code', action:'delete', at:'s1/p1', kind:'page_number'} 를 냈고 'delete 에는 code(부호 주소)가 필요합니다'로 거절됐다(받아 맞추는 길 — engine/codes.js codeByKind).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import * as C from '../engine/codes.js';
import { root, startServer } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const ofKind = (doc, at, kind) => C.listCodes(doc, at).filter((c) => c.ref === at && c.kind === kind);

test('엔진: at + kind 로 가리킨 delete·update — 하나뿐이면 받고, 없거나 둘 이상이면 그 문단의 부호 주소와 함께 오류', async () => {
  const doc = await HwpxDoc.load(blankBytes());
  doc.insertFinalParagraphsAfter(0, 0, ['둘째 문단']);
  C.applyCodeOp(doc, { op: 'code', action: 'insert', kind: 'new_number', at: 's0/p1', num_type: 'PAGE', num: 5 });
  const one = ofKind(doc, 's0/p1', 'new_number');
  assert.equal(one.length, 1, '새 번호 부호 하나');
  const chk = C.checkCodeOp(doc, { op: 'code', action: 'update', at: 's0/p1', kind: 'new_number', num: 7 });
  assert.equal(chk.byKind, one[0].code, '검사는 그 부호 주소로 받는다');
  const up = C.applyCodeOp(doc, { op: 'code', action: 'update', at: 's0/p1', kind: 'new_number', num: 7 });
  assert.match(up.label, /^조판 부호 고치기/);
  assert.equal(ofKind(doc, 's0/p1', 'new_number')[0].props.num, 7);
  const del = C.applyCodeOp(doc, { op: 'code', action: 'delete', at: 's0/p1', kind: 'new_number' });
  assert.match(del.label, /^조판 부호 지우기/);
  assert.equal(ofKind(doc, 's0/p1', 'new_number').length, 0);
  const check = (op) => { try { C.checkCodeOp(doc, op); return null; } catch (e) { return e; } };
  const none = check({ op: 'code', action: 'delete', at: 's0/p1', kind: 'new_number' });
  assert.equal(none.code, 'NO_CODE'); assert.match(none.message, /s0\/p1 문단에 kind 'new_number' 부호가 없습니다/);
  // kind 없이 at 만 주면 예전 오류 그대로(부호 주소가 필요하다)
  assert.match(check({ op: 'code', action: 'delete', at: 's0/p1' }).message, /delete 에는 code\(부호 주소/);
  // code 를 줬으면 예전 길 그대로
  C.applyCodeOp(doc, { op: 'code', action: 'insert', kind: 'new_number', at: 's0/p1', num_type: 'PAGE', num: 3 });
  const again = ofKind(doc, 's0/p1', 'new_number')[0];
  assert.equal(C.checkCodeOp(doc, { op: 'code', action: 'delete', code: again.code }).byKind, undefined);
});

test('임시 서버: edit 의 code delete {at, kind} — 저장되고 영수증 notes 가 받은 부호 주소를 알린다', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'mock' });
  let m;
  try {
    const A = srv.api('a');
    const doc = await A('/api/library/docs', { method: 'POST', body: { title: '부호 시험', space: 'private' } });
    m = await connectV3(srv, 'a', { agent: '시험', session: 'codeKind1' });
    const first = await m.edit(doc.id, [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '둘째 문단' }] }]);
    for (const p of (await A(`/api/docs/${doc.id}/proposals`)).filter((x) => x.status === 'pending')) await A(`/api/docs/${doc.id}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
    assert.ok(first.saved?.length, JSON.stringify(first).slice(0, 300));
    const ins = await m.edit(doc.id, [{ op: 'code', action: 'insert', kind: 'new_number', at: 's0/p1', num_type: 'PAGE', num: 5 }]);
    assert.equal(ins.failed, undefined, JSON.stringify(ins.failed ?? null));
    for (const p of (await A(`/api/docs/${doc.id}/proposals`)).filter((x) => x.status === 'pending')) await A(`/api/docs/${doc.id}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
    const out = await m.edit(doc.id, [{ op: 'code', action: 'delete', at: 's0/p1', kind: 'new_number' }]);
    assert.equal(out.failed, undefined, JSON.stringify(out.failed ?? null));
    assert.ok(JSON.stringify(out.notes || out).includes('부호가 하나뿐이라'), JSON.stringify(out).slice(0, 600));
  } finally {
    if (m) await m.close();
    await srv.stop();
  }
});
