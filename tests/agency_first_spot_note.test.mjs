// [hwpx-cowork] 2026-12-22 빈 새 문서에 예시 범위·뼈대를 여러 번 넣을 때 '빈 문서에 처음 넣은 내용'(예시 쪽 설정을 함께 세움)이라는 안내는 첫 넣기에만 싣는다.
// 예전에는 시험 반영이 시간 한도로 멈춘 dry_run 이 op 마다 빈 문서에 따로 미리 보아 모든 넣기에 그 안내가 붙었고(실측 11개 가운데 10개), AI 가 그 말을 믿고
// op 64개에 page_setup:false 를 붙여 두 번 더 왕복했다. 저장한 제안의 결과도 같은 뜻이다(둘째 넣기부터는 앞 넣기가 먼저 놓인다).
// 예시 문서는 시험이 엔진으로 만든 가상 문서(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const FIRST = /빈 문서에 처음 넣은/;

/** 가상A 예시로 skill 을 배우고 그 skill 을 지정한 빈 새 문서 → { A, m, d, D, rid, aid } */
async function prepare(srv, m) {
  const A = srv.api('a');
  const ex = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(makeAgency('A').bytes), '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(ex.id, lrid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 톤앤매너\n- 개조식', styles: [{ name: '가상A 큰 항목', from: 's0/p2' }, { name: '가상A 작은 항목', from: 's0/p3' }],
    skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }, { name: '자료 표', from: 's0/p13', use: '붙임 자료 표' }] }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved).slice(0, 600));
  const d = await uploadDoc(srv.base, srv.tokens.a, blankBytes(), '새 문서.hwpx'); const D = `/api/docs/${d.id}`;
  const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로 새 문서를 써 줘', mode: 'edit', route: 'queue', skills: [(await A('/api/chat/skills')).skills.find((k) => k.name === '가상A').id] } });
  const rid = turn.thread.turns.at(-1).rid; await m.task(d.id, rid);
  await m.edit(d.id, [{ op: 'skill_assign', skill: '가상A' }], { rid, attempt: 1 });
  const aid = (await A(`${D}/attachments`)).find((x) => /\.skill$/u.test(x.name))?.aid; assert.ok(aid);
  return { A, d, D, rid, aid };
}
const opsOf = (aid) => [
  { op: 'insert_document', after: 's0/p0', attachment_id: aid, resource: 'agency/example.hwpx', from: 's0/p0', to: 's0/p2' },
  { op: 'insert_document', after: 's0/p0', attachment_id: aid, resource: 'agency/example.hwpx', from: 's0/p3', to: 's0/p4' },
  { op: 'skeleton', after: 's0/p0', attachment_id: aid, name: '자료 표' },
  { op: 'insert_document', after: 's0/p0', attachment_id: aid, resource: 'agency/example.hwpx', from: 's0/p5', to: 's0/p6' },
];

test('시간 한도로 멈춘 dry_run: 미리 보기의 \'빈 문서에 처음 넣은\' 안내는 첫 넣기에만 · 저장한 제안도 같다', { timeout: 240000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, verify: { pages: { enabled: true, budgetMs: 1, checkBudgetMs: 1 } } } });
  const m = await connectV3(srv, 'a'); t.after(async () => { await m.close(); await srv.stop(); });
  const { A, d, D, rid, aid } = await prepare(srv, m);
  const dry = await m.edit(d.id, opsOf(aid), { rid, attempt: 1, dryRun: true });
  assert.equal(dry.layout?.length, 4, `시간 한도로 멈춰 op 마다 미리 보았다: ${JSON.stringify(dry).slice(0, 500)}`);
  const said = dry.layout.filter((x) => FIRST.test(JSON.stringify(x))).map((x) => x.op);
  assert.ok(said.every((op) => op === 0), `첫 넣기(ops[0])에만: ${JSON.stringify(said)}`);
  const saved = await m.edit(d.id, opsOf(aid), { rid, attempt: 1 });
  assert.ok(!saved.failed?.length, JSON.stringify(saved).slice(0, 600));
  const list = (await A(`${D}/proposals`)).filter((p) => p.status === 'pending' && p.type === 'page_layout').sort((a, b) => a.pid - b.pid);
  assert.equal(list.length, 4); assert.ok(list.slice(1).every((p) => !FIRST.test(JSON.stringify(p.pageLayout?.result || []))), '둘째 넣기부터는 싣지 않는다');
  // 그대로 모두 반영하면 넣은 차례대로 놓이고 예시 쪽 설정은 첫 넣기가 한 번 세운다
  const r = await A(`${D}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } }); assert.equal(r.counts?.failed ?? 0, 0);
  const cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  assert.equal(cur.sections.length, 1, '구역이 늘지 않는다'); assert.ok(cur.tables().length >= 1);
});

test('앞 호출의 넣기가 대기 중이면 다음 호출의 넣기에도 싣지 않는다', { timeout: 240000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, verify: { pages: { enabled: true, budgetMs: 1, checkBudgetMs: 1 } } } });
  const m = await connectV3(srv, 'a'); t.after(async () => { await m.close(); await srv.stop(); });
  const { d, rid, aid } = await prepare(srv, m);
  const [first, ...rest] = opsOf(aid);
  await m.edit(d.id, [first], { rid, attempt: 1 });
  const dry = await m.edit(d.id, rest, { rid, attempt: 1, dryRun: true });
  assert.equal(dry.layout?.length, 3, JSON.stringify(dry).slice(0, 500));
  assert.ok(dry.layout.every((x) => !FIRST.test(JSON.stringify(x))), JSON.stringify(dry.layout).slice(0, 700));
});
