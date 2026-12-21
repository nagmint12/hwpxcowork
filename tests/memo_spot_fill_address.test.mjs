// 빈 첫 쪽(2026-12-18 기관서식 샘플 30개 평가 — 7건): 빈 새 문서 맨 앞에서 시작한 요청이 기관 서식 예시를 insert_document {after:'s0/p0', new_section:true} 로 넣고
// 그 fill 에 예시 원본의 주소(at:'s0/p0')가 있으면, 서버가 그것을 '이 요청이 첫 문단에 쓴다'로 잘못 세어(_writesFirstParagraph) 작업 기록 메모 전용 문단을 따로 끼우고
// 대기 제안을 s0/p1 뒤로 옮겼다 → 반영 때 메모 자리 판정(engine/page-layout.js startPart, 예전 first === 1)이 걸리지 않아 구역을 나눠 메모·빈 문단만 든 빈 첫 쪽.
// 지켜야 할 것: ① fill·codes 같은 다른 문서 주소는 첫 문단 쓰기로 세지 않는다 ② 넣은 곳 앞이 모두 빈 문단이면 메모 자리로 보고 나누지 않는다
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
import { HwpxDoc } from '../engine/doc.js';
import { editPageLayout } from '../engine/page-layout.js';

setAgencySkill(true);

test('임시 서버: fill 에 예시 주소 s0/p0 가 든 new_section 넣기 — 끝낸 뒤 모두 반영해도 빈 첫 쪽(구역 0 에 메모·빈 문단만)이 생기지 않는다', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(ex.id, lrid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 톤앤매너\n- 개조식' }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved));
  const d = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), '새 공고.hwpx');
  const D = `/api/docs/${d.id}`;
  const req = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '가상A 서식으로 새 공고를 써 줘', target: { scope: 'document' }, route: 'queue' } })).request;
  const rid = req.rid; await m.task(d.id, rid);
  await m.edit(d.id, [{ op: 'skill_assign', skill: '가상A' }], { rid, attempt: 1 });
  // 예시 묶음 첨부 id(skill_assign 이 붙인 .skill)
  const att = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'docs', d.id, 'meta.json'), 'utf8')).attachments.find((a) => a.kind === 'skill' || /\.skill$/i.test(a.name || ''));
  assert.ok(att, 'skill 묶음 첨부');
  const w = await m.edit(d.id, [{ op: 'insert_document', after: 's0/p0', attachment_id: att.aid, resource: 'agency/example.hwpx', from: 's0/p0', to: 's0/p1',
    fill: [{ op: 'replace', at: 's0/p0', whole: true, with: '새 공고 제목' }], new_section: true }], { rid, attempt: 1, done: '새 공고를 썼습니다' });
  assert.ok(!w.failed?.length, JSON.stringify(w).slice(0, 600));
  const meta = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'docs', d.id, 'meta.json'), 'utf8'));
  const ai = meta.proposals.find((p) => p.type === 'page_layout' && p.rid === rid && (p.pageLayout?.ops || []).some((o) => o.op === 'insert_document'));
  assert.equal(ai?.pageLayout?.memoLine, true, '메모 자리 결정');
  const res = await A.res(`${D}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
  assert.equal(res.status, 200, JSON.stringify(res.data).slice(0, 300));
  const after = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'docs', d.id, 'meta.json'), 'utf8'));
  assert.equal(after.proposals.filter((p) => p.rid === rid && p.status === 'pending').length, 0, '모두 반영');
  const cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  const sec0 = cur.sections[0].bodyParas.map((p) => Section.text(p, 'final'));
  assert.ok(sec0.some((x) => x.includes('새 공고 제목')), `구역 0 에 넣은 내용이 있다 — 빈 첫 쪽이 아니다(구역 ${cur.sections.length}개, 구역 0 문단 ${JSON.stringify(sec0).slice(0, 200)})`);
  assert.ok(cur.sections[0].bodyParas.length <= 4, '메모 전용 문단이 따로 끼워지지 않았다');
});

test('엔진: 메모 자리 뒤 넣기 — 앞 문단이 모두 빈 문단(메모 문단 + 빈 문단)이면 new_section 을 나누지 않는다', async () => {
  const base = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  base.insertParagraphAfter(0, -1, '', { atStart: true });                 // 메모 전용 문단이 따로 끼워진 꼴 — 빈 문단 둘
  assert.equal(base.sections[0].bodyParas.length, 2);
  const src = makeAgency('A').bytes;
  const run = (memoLine) => {
    const d = loadDoc(Buffer.from(base.saveSync ? base.saveSync() : fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
    if (d.sections[0].bodyParas.length === 1) d.insertParagraphAfter(0, -1, '', { atStart: true });
    editPageLayout(d, [{ op: 'insert_document', after: 's0/p1', attachment_id: 'x', from: 's0/p0', to: 's0/p1', new_section: true }],
      { documentOf: () => loadDoc(src), attachmentBytes: () => src, agencySkill: true, fillFirst: false, memoLine });
    return d;
  };
  assert.equal(run(true).sections.length, 1, '메모 자리면 나누지 않는다');
  assert.equal(run(false).sections.length, 2, '메모 자리가 아니면(쓴 문서의 빈 줄) 예전대로 나눈다');
  assert.ok(HwpxDoc);
});
