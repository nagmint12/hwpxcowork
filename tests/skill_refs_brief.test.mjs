// tests/skill_refs_brief.test.mjs — 지시가 가리킨 기관 서식 skill 이 요청 내용(brief)에 실리는지(2026-12-10 레인 L — server/skill-refs.js · chat.skillRefs ·
// server/mcp2/service.js agentBrief). 임시 서버(빈 포트·임시 data·모의 AI):
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import { setAgencySkill } from '../server/agency-flag.js';

test('임시 서버: 「이름」 판 n 지시 → brief.skill_refs + 이전 판 언급과 실제 적용하는 최신판을 구분한다 · skill 이 없는 지시는 brief 그대로', { timeout: 300000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'admin');
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const ADM = srv.api('admin');

  // [2026-12-15] /서식학습은 새 skill — 같은 이름의 새 판은 이름을 적은 /서식고치기 요청의 skill_update
  const learn = async (name, how, sid = null) => {
    const ex = await uploadDoc(srv.base, srv.tokens.admin, makeAgency('A').bytes, `${name} 예시.hwpx`);
    const s = await ADM(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: sid ? `「${name}」 을 이 문서로 고쳐 배워 줘` : `이 문서로 기관 서식 skill 을 만들어 줘 — ${name}`, mode: 'edit', route: 'queue', skills: [sid ? 'b:agency-relearn' : 'b:agency-learn'] } });
    const rid = s.thread.turns.at(-1).rid;
    await m.task(ex.id, rid);
    const r = await m.edit(ex.id, [{ ...(sid ? { op: 'skill_update', skill: sid } : { op: 'skill_save', name }), instructions: `## 톤앤매너\n- ${how}`, styles: [{ name: '가상A 1수준', from: 's0/p2' }] }], { rid, attempt: 1, done: '저장했습니다' });
    assert.ok(!r.failed?.length, JSON.stringify(r));
    return (await ADM('/api/chat/skills')).skills.find((k) => k.name === name);
  };
  const A = await learn('가상대 학위논문서식', '개조식');
  await learn('가상대 데이터과학대학원 학위논문 서식', '서술식');
  const C1 = await learn('가상대 학위논문_추가수정버전', '첫 판');
  const C2 = await learn('가상대 학위논문_추가수정버전', '둘째 판', C1.id);
  assert.equal(C2.id, C1.id); assert.equal(C2.version, 2, '같은 이름으로 다시 배우면 새 판');

  const doc = await uploadDoc(srv.base, srv.tokens.admin, makeAgency('B').bytes, '내 논문.hwpx');
  const D = `/api/docs/${doc.id}`;
  const ask = async (text) => { const s = await ADM(`${D}/chat/send`, { method: 'POST', body: { text, mode: 'edit', route: 'queue' } }); return s.thread.turns.at(-1).rid; };

  // skill 이 보이지 않는 지시 — 새 칸·할 일 문장 없음
  const ridPlain = await ask('셋째 문단의 맞춤법을 고쳐 줘');
  const plain = await m.task(doc.id, ridPlain);
  assert.equal(plain.skill_refs, undefined); assert.equal(plain.skill_candidates, undefined);
  assert.doesNotMatch(plain.todo || '', /skill_refs|skill_candidates/);
  await m.finish(doc.id, ridPlain, { no_changes_reason: '시험' });

  // 정확한 이름 + 판
  const rid = await ask('이 문서를 「가상대 학위논문_추가수정버전」 판 1 로 바꿔 줘');
  const brief = await m.task(doc.id, rid);
  assert.deepEqual(brief.skill_refs, [{ skill: C1.id, name: '가상대 학위논문_추가수정버전', latest: 2, version: 1 }]);
  assert.equal(brief.skill_candidates, undefined, '정확히 가리켰으면 후보를 싣지 않는다');
  assert.ok(brief.todo.includes(`{op:'skill_assign', skill:'${C1.id}'}`), brief.todo);
  assert.match(brief.todo, /최신판만 적용/);
  const as = await m.edit(doc.id, [{ op: 'skill_assign', skill: C1.id }], { rid, attempt: 1 });
  assert.ok(!as.failed?.length, JSON.stringify(as));
  const cur = await ADM(`${D}/agency-skill`);
  assert.deepEqual([cur.skill?.id, cur.skill?.version, cur.skill?.pinned], [C1.id, 2, undefined]);
  const brief2 = await m.task(doc.id, rid);
  assert.equal(brief2.format, '기관 서식 「가상대 학위논문_추가수정버전」');
  assert.deepEqual(brief2.skill_refs, brief.skill_refs, '지시에서 언급한 이전 판과 현재 판을 구분한다');

  // 비슷한 이름만 — 후보(고르지 않는다)
  const vague = await m.task(doc.id, await ask('가상대 학위논문으로 다시 써 줘'));
  assert.deepEqual(vague.skill_refs, undefined);
  assert.ok(vague.skill_candidates?.some((c) => c.skill === A.id), JSON.stringify(vague.skill_candidates));
  assert.match(vague.todo, /skill_candidates/);
});
