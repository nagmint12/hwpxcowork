// [hwpx-cowork] 2026-12-18 기관서식 샘플 30개 평가 W1 — 한 호출의 styles 들여오기(apply_now)·paper·page_number 가 한 쪽 구성 제안으로 묶이면
// '같은 요청의 예시 넣기가 바뀐 구역 구성을 따라간다'(server/service.js copiesExample) 예외에서 빠져 뒤 넣기가 모두 STALE 이던 것(12건, 실패한 dry_run 14번).
// 실제 실패 호출의 꼴: [styles {import:{resource:'agency/example.hwpx', attachment_id}, apply_now:true}, paper, page_number, insert_document …]
// 예시 문서는 시험이 엔진으로 만든 가상 문서(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));

test('임시 서버: styles 들여오기·용지·쪽 번호가 한 제안으로 묶여도 같은 요청의 예시 넣기가 따라간다', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const exBytes = makeAgency('A').bytes;
  const ex = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(exBytes), '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(ex.id, lrid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '가상A 큰 항목', from: 's0/p2' }, { name: '가상A 작은 항목', from: 's0/p3' }],
    skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }, { name: '자료 표', from: 's0/p13', use: '붙임 자료 표' }] }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved).slice(0, 800));

  const d = await uploadDoc(srv.base, srv.tokens.a, blankBytes(), '새 문서.hwpx');
  const D = `/api/docs/${d.id}`;
  const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로 새 문서를 써 줘', mode: 'edit', route: 'queue', skills: [(await A('/api/chat/skills')).skills.find((k) => k.name === '가상A').id] } });
  const rid = turn.thread.turns.at(-1).rid; await m.task(d.id, rid);
  await m.edit(d.id, [{ op: 'skill_assign', skill: '가상A' }], { rid, attempt: 1 });
  const skillAid = (await A(`${D}/attachments`)).find((x) => /\.skill$/u.test(x.name))?.aid;
  assert.ok(skillAid, '지정한 skill 묶음이 문서 첨부로 붙었다');
  const ops = [
    { op: 'styles', import: { resource: 'agency/example.hwpx', attachment_id: skillAid }, apply_now: true },
    { op: 'paper', section: 0, width_mm: 210, height_mm: 297, orientation: 'portrait', margins: { left: 22, right: 22, top: 16, bottom: 16, header: 10, footer: 10, gutter: 0 } },
    { op: 'page_number', section: 0, position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' },
    { op: 'skeleton', after: 's0/p0', name: '제목 상자' },
    { op: 'skeleton', after: 's0/p0', name: '자료 표' },
  ];
  const dry = await m.edit(d.id, ops, { rid, attempt: 1, dryRun: true });
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, `dry_run 반영 검사: ${String(JSON.stringify(dry.apply_failed || dry.failed)).slice(0, 900)}`);

  const savedOps = await m.call('edit', { doc_id: d.id, request_id: rid, expected_attempt: 1, dry_run_id: dry.dry_run_id });
  assert.ok(!savedOps.failed?.length, JSON.stringify(savedOps).slice(0, 800));
  const pending = (await A(`${D}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid);
  for (const p of pending) { const res = await A.res(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); assert.equal(res.status, 200, `#${p.pid} ${JSON.stringify(res.data).slice(0, 400)}`); }
  const cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  assert.equal(cur.tables().length, 2, '두 뼈대가 모두 반영됐다');
});
