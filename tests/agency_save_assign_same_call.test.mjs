// [hwpx-cowork] 2026-12-25 기관 서식: 같은 호출의 skill_save 가 만들 skill 을 skill_assign 으로 지정하는 꼴 — 저장한 뒤에 지정한다. 모델을 부르지 않는다.
// 운영 실험 12-24 E1(Claude Code): [skill_save, skill_assign] 을 한 호출에 냈다가 지정을 먼저 검사한 서버가 '지정할 수 있는 기관 서식 skill 「…」 이 없습니다'로
// 호출 전체를 거절했고, 모델은 patch 로 지정 op 를 빼고 저장만 한 뒤 다시 지정하지 않았다 — 그 서식으로 쓴 문서가 지정 없이 남았다(다음 요청의 format·서식 띠가 빈다).
//  ① [skill_save, skill_assign] 한 호출: 저장되고 그 skill 이 문서에 지정된다 · 영수증 skills 에 둘 다
//  ② 같은 이름이 이미 있으면 새 skill 은 「이름 (2)」로 저장되고 지정은 방금 저장한 그것(id)
//  ③ 다른 이름의 없는 skill 을 지정하면 예전처럼 호출 전체를 거절한다(아무것도 저장하지 않는다) · dry_run 은 저장·지정 없이 지난다
//   node --test tests/agency_save_assign_same_call.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import { setAgencySkill } from '../server/agency-flag.js';

test('임시 서버: [skill_save, skill_assign] 한 호출 — 저장한 뒤 그 skill 을 지정한다', { timeout: 300000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const A = srv.api('a');
  const skillsNamed = async (name) => (await A('/api/chat/skills')).skills.filter((k) => k.name === name || k.name.startsWith(`${name} (`));
  const assigned = async (docId) => (await A(`/api/docs/${docId}/agency-skill`)).skill;
  const start = async (docId, text) => {
    const s = await A(`/api/docs/${docId}/chat/send`, { method: 'POST', body: { text, mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid = s.thread.turns.at(-1).rid; await m.task(docId, rid); return rid;
  };
  const save = (name, more = {}) => ({ op: 'skill_save', name, instructions: '## 톤앤매너\n- 개조식', styles: [{ name: `${name} 1수준`, from: 's0/p2' }], ...more });

  // ① 한 호출에 저장 + 지정
  const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
  const rid = await start(ex.id, '이 문서로 기관 서식을 배우고 이 문서에 지정해 줘 — 한 번에 서식');
  const r = await m.edit(ex.id, [save('한 번에 서식'), { op: 'skill_assign', skill: '한 번에 서식' }], { rid, attempt: 1 });
  assert.ok(!r.failed?.length, JSON.stringify(r.failed));
  assert.deepEqual(r.skills.map((x) => x.op).sort(), ['skill_assign', 'skill_save']);
  const made = (await skillsNamed('한 번에 서식'))[0]; assert.ok(made, 'skill 이 저장됐다');
  assert.equal((await assigned(ex.id))?.id, made.id, '방금 저장한 skill 이 문서에 지정됐다');
  assert.equal(r.skills.find((x) => x.op === 'skill_assign').assigned.id, made.id);

  // ② 같은 이름이 이미 있는 때: 새 skill 은 「이름 (2)」, 지정은 방금 저장한 그것
  const ex2 = await uploadDoc(srv.base, srv.tokens.a, makeAgency('B').bytes, '가상B 예시.hwpx');
  const rid2 = await start(ex2.id, '이 문서로 기관 서식을 배우고 이 문서에 지정해 줘 — 한 번에 서식');
  const r2 = await m.edit(ex2.id, [{ op: 'skill_assign', skill: '한 번에 서식' }, save('한 번에 서식')], { rid: rid2, attempt: 1 });   // 지정을 앞에 적어도 같다
  assert.ok(!r2.failed?.length, JSON.stringify(r2.failed));
  const both = await skillsNamed('한 번에 서식'); assert.equal(both.length, 2, both.map((k) => k.name).join(' | '));
  const second = both.find((k) => k.id !== made.id);
  assert.equal((await assigned(ex2.id))?.id, second.id, '둘째 문서에는 둘째로 저장한 skill');
  assert.equal((await assigned(ex.id))?.id, made.id, '첫 문서의 지정은 그대로');

  // ③ 다른 이름의 없는 skill: 예전처럼 호출 전체 거절(저장도 하지 않는다)
  const ex3 = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시 3.hwpx');
  const rid3 = await start(ex3.id, '이 문서로 기관 서식을 배워 줘 — 셋째 서식');
  const bad = await m.edit(ex3.id, [save('셋째 서식'), { op: 'skill_assign', skill: '없는 서식 이름' }], { rid: rid3, attempt: 1 });
  assert.equal(bad.failed?.length, 1); assert.equal(bad.failed[0].op, 1); assert.match(bad.failed[0].error, /ops\[1\] skill_assign: .*「없는 서식 이름」 이 없습니다/);
  assert.equal((await skillsNamed('셋째 서식')).length, 0, '거절된 호출은 아무것도 저장하지 않는다'); assert.equal(await assigned(ex3.id), null);
  // dry_run: 저장도 지정도 하지 않고 지난다 → 그대로 내면 저장 + 지정
  const dry = await m.edit(ex3.id, [save('셋째 서식'), { op: 'skill_assign', skill: '셋째 서식' }], { rid: rid3, attempt: 1, dryRun: true });
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed)); assert.equal((await skillsNamed('셋째 서식')).length, 0); assert.equal(await assigned(ex3.id), null);
  const real = await m.edit(ex3.id, [save('셋째 서식', { command: '셋째서식' }), { op: 'skill_assign', skill: '/셋째서식' }], { rid: rid3, attempt: 1 });   // /명령으로 가리켜도
  assert.ok(!real.failed?.length, JSON.stringify(real.failed));
  assert.equal((await assigned(ex3.id))?.name, '셋째 서식');
});
