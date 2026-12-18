// 작업 기록 메모 자리 결정의 기록(2026-12-14 사용자 물음 — '새 구역으로 나눌지 말지를 서버가 기록해 처리할 수 있니'):
// 빈 새 문서 맨 앞에서 시작한 요청이 빈 첫 문단 자리에 넣는 쪽 구성 제안은 만들 때 p.pageLayout.memoLine 을 적고, 반영은 그 기록을 따른다
// — 만든 뒤 사람이 둘째 문단에 글을 쳐도 new_section 을 나누지 않는다(메모만 든 빈 첫 쪽 막기 · server/service.js _memoSpot · engine/page-layout.js startPart)
// 임시 서버(빈 포트·임시 data)·모의 AI 만 쓴다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { Section } from '../engine/section.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);

test('임시 서버: 빈 문서 요청의 쪽 구성 제안은 메모 자리 결정을 적고, 사람이 둘째 문단에 쓴 뒤 반영해도 새 구역을 나누지 않는다', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(ex.id, lrid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 톤앤매너\n- 개조식',
    skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }] }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved));
  const d = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), '새 공고.hwpx');
  const D = `/api/docs/${d.id}`;
  // AI 작업 탭의 요청(작업 기록 메모를 남기는 요청 — 대화 차례는 메모를 고르지 않으면 메모 자리가 아니다)
  const req = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '가상A 서식으로 새 공고를 써 줘', target: { scope: 'document' }, route: 'queue' } })).request;
  const rid = req.rid; await m.task(d.id, rid);
  assert.equal(req.target?.emptyDoc ?? (await A(`${D}/requests/${rid}`)).target?.emptyDoc, true, '빈 새 문서에서 시작한 요청');
  await m.edit(d.id, [{ op: 'skill_assign', skill: '가상A' }], { rid, attempt: 1 });
  const w = await m.edit(d.id, [{ op: 'skeleton', after: 's0/p0', name: '제목 상자', new_section: true }], { rid, attempt: 1 });
  assert.ok(!w.failed?.length, JSON.stringify(w));
  const meta = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'docs', d.id, 'meta.json'), 'utf8'));
  const ai = meta.proposals.find((p) => p.type === 'page_layout' && p.rid === rid && p.status === 'pending');
  assert.equal(ai?.pageLayout?.fillFirst, true, JSON.stringify(ai?.pageLayout ?? null).slice(0, 300));
  assert.equal(ai.pageLayout.memoLine, true, '만들 때 메모 자리 결정을 적는다');
  // 반영 전에 사람이 둘째 문단에 글을 친다(첫 문단은 빈 채)
  const human = await A(`${D}/proposals`, { method: 'POST', body: { type: 'insert', afterRef: 's0/p0', text: '사람이 친 글', applyNow: true } });
  assert.ok(human, '사람의 넣기');
  const res = await A.res(`${D}/proposals/${ai.pid}/apply`, { method: 'POST', body: {} });
  assert.equal(res.status, 200, JSON.stringify(res.data).slice(0, 300));
  const cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  assert.equal(cur.sections.length, 1, '기록대로 나누지 않는다 — 메모 자리만 든 빈 첫 쪽이 생기지 않는다');
  const texts = cur.sections[0].bodyParas.map((p) => Section.text(p, 'final'));
  assert.equal(texts[0], '', '첫 문단(메모 자리)은 비운 채');
  assert.ok(texts.includes('사람이 친 글'));
  assert.ok(cur.tables().length >= 1, '뼈대(제목 상자)가 들어왔다');
});
