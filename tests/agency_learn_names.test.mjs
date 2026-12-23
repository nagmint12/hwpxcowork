// [hwpx-cowork] 2026-12-22 학습 저장이 사소한 꼴 때문에 통째로 거절되지 않는다(12-19 사용자 지시 '모델이 흔히 내는 꼴을 거절하지 않는다'와 같은 방향):
//  ① 이름의 < > { } → 닮은 글자(〈 〉 ( ))로 바꿔 저장하고 알린다 — 지침 글의 같은 이름도(운영 12-19: 「… <> 도표 제목」 하나로 skill_save 전체 거절)
//  ② writing_roles 의 예시 문단이 50개를 넘으면 고르게 50개를 골라 세고 알린다(운영 12-15~12-19: 52·55·88개로 거절 3번)
//  ③ 차례 안내: 표 칸 안 문단도 모은다(엔진 동작 — 낡은 '본문 문단만 모은다' 문장이 남아 있었다)
// 예시 문서는 시험이 엔진으로 만든 가상 문서(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { tidySkillNames, savedNames } from '../server/agency-skill.js';
import { evenRefs, WRITING_AT_MAX } from '../server/agency-writing.js';
import { docBytesSync } from '../engine/toc.js';
import { TOC_GUIDE } from '../server/mcp2/ops.js';

/** 저장할 때와 같은 차례: 이름 칸을 고치고(parse) → 앞 판의 이름을 읽은 뒤 지침 글을 고친다(runSkillOp) */
const learn = (op, old = {}) => { const t = tidySkillNames(op); return { ...savedNames(t.op, old, t.renamed), given: t.renamed }; };

test('이름 기호 바꾸기: < > { } 는 어느 칸에서든 늘 같은 이름으로 · 보통 괄호와 글(가리기·안내 문구)은 그대로', () => {
  const op = { op: 'skill_save', name: '가상 <틀>', instructions: '- 「가상 <> 도표 제목」', mask: ['<홍길동>'], guide_phrases: ['<표 제목>'],
    styles: [{ name: '가상 <> 도표 제목', from: 's0/p2' }, { name: '가상 {중}괄호', from: 's0/p3' }, { name: '본문 (작게)', from: 's0/p4' }], writing_roles: [{ name: '가상 {중}괄호', samples: [{ at: ['s0/p3'] }] }],
    slots: [{ name: '{기관}', at: 's0/p1' }, { name: ' {{ 담당 부서 }} ', at: 's0/p5' }], frame: { regions: [{ from: 's0/p0', name: '<표지>' }] } };
  const { op: out, renamed } = tidySkillNames(op);
  assert.deepEqual(out.styles.map((x) => x.name), ['가상 〈〉 도표 제목', '가상 (중)괄호', '본문 (작게)']); assert.equal(out.writing_roles[0].name, '가상 (중)괄호');
  assert.deepEqual(out.slots.map((x) => x.name), ['기관', '담당 부서'], '이름 전체를 감싼 괄호는 벗긴다'); assert.equal(out.frame.regions[0].name, '〈표지〉');
  assert.deepEqual([out.instructions, out.mask, out.guide_phrases, out.name], [op.instructions, op.mask, op.guide_phrases, op.name]); assert.equal(renamed.length, 5);
  const plain = { op: 'skill_update', skill: 'x', styles: [{ name: '보통 (이름)', from: 's0/p1' }] }; assert.equal(tidySkillNames(plain).op, plain, '바꿀 것이 없으면 그대로'); assert.equal(tidySkillNames('x').op, 'x');
});

test('지침 글의 이름: 바꾼 이름만 따라 바꾼다 · 긴 이름 안의 짧은 이름 · 자리 표기 {{이름}} · 짧거나 <…> 로만 싸인 이름은 「…」로 부른 것만', () => {
  const a = learn({ op: 'skill_save', styles: [{ name: '가상 <> 도표 제목' }, { name: '표 {중} 큰' }, { name: '기관명' }], writing_roles: [{ name: '표 {중}' }], slots: [{ name: '{{기관명}}' }],
    instructions: '- 「가상 <> 도표 제목」은 표 위에. 「표 {중} 큰」 · 「표 {중}」. 표지의 {{기관명}} 자리. 부등호 a < b' });
  assert.equal(a.op.instructions, '- 「가상 〈〉 도표 제목」은 표 위에. 「표 (중) 큰」 · 「표 (중)」. 표지의 {{기관명}} 자리. 부등호 a < b');
  assert.deepEqual(a.op.slots, [{ name: '기관명' }], '자리와 스타일은 이름이 같아도 된다'); assert.deepEqual(a.renamed.map((x) => x[0]), ['가상 <> 도표 제목', '표 {중} 큰', '표 {중}'], '자리 표기는 글에서 바꾸지 않으므로 적지 않는다');
  const b = learn({ op: 'skill_save', styles: [{ name: '<표>' }, { name: '<표 제목>' }], instructions: '- 「<표>」 앞은 한 줄 띈다. 제목 글은 <표 제목> 꼴로 쓰고 스타일은 「<표 제목>」, 주소 https://a.test/?q=<표 제목>' });
  assert.equal(b.op.instructions, '- 「〈표〉」 앞은 한 줄 띈다. 제목 글은 <표 제목> 꼴로 쓰고 스타일은 「〈표 제목〉」, 주소 https://a.test/?q=<표 제목>');
});

test('고치기: 앞 판을 저장할 때 바꾼 이름을 예전 꼴로 부른 글은 저장한 이름으로 · 처음부터 괄호가 든 이름은 그대로', () => {
  const old = { styles: [{ name: '가상 〈〉 도표 제목' }, { name: '(별첨)' }], writing_roles: [{ name: '가상 (중)괄호' }], slots: [{ name: '별첨' }],
    renamed: [['가상 <> 도표 제목', '가상 〈〉 도표 제목'], ['가상 {중}괄호', '가상 (중)괄호'], ['가상 <뺀> 이름', '가상 〈뺀〉 이름']] };
  const op = { op: 'skill_update', skill: 'x', append: { section: '「가상 <> 도표 제목」 쓰는 법', lines: ['「가상 <> 도표 제목」은 표 위에', 'a < b · 기관명 {영문} · {{별첨}} · 「가상 <뺀> 이름」'] }, remove: { lines: ['- 「가상 {중}괄호」 줄'] } };
  const got = learn(op, old);
  assert.deepEqual(got.op.append, { section: '「가상 〈〉 도표 제목」 쓰는 법', lines: ['「가상 〈〉 도표 제목」은 표 위에', 'a < b · 기관명 {영문} · {{별첨}} · 「가상 <뺀> 이름」'] }); assert.deepEqual(got.op.remove.lines, ['- 「가상 (중)괄호」 줄']);
  assert.deepEqual(got.renamed.map((x) => x[0]), ['가상 <> 도표 제목', '가상 {중}괄호'], '지금 쓰지 않는 이름은 표에서 빠진다');
  // 한 칸만 다시 줘도 같은 이름이 된다 · 앞 판의 지침 글도 함께 고친다(fix)
  const one = learn({ op: 'skill_update', skill: 'x', styles: [{ name: '가상 {중}괄호' }] }, old); assert.equal(one.op.styles[0].name, old.writing_roles[0].name); assert.equal(one.fix('「가상 {중}괄호」'), '「가상 (중)괄호」');
  const plain = { op: 'skill_update', skill: 'x', instructions: '바꿀 것 없음' }; assert.equal(savedNames(plain, old).op, plain);
  for (const renamed of [undefined, null, 'x', {}, ['x', [1, 2], ['a'], [null, 'b'], ['가상', '없는 이름'], ['a < b', '가상 〈〉 도표 제목'], ['도표 제목', '가상 〈〉 도표 제목']]]) assert.equal(savedNames(op, { ...old, renamed }).op, op, '가져온 묶음의 깨진 값은 읽지 않는다');
});

test('근거 문단 고르기: 처음과 끝을 넣어 고르게 50개', () => {
  const refs = Array.from({ length: 88 }, (_, i) => `s0/p${i}`); const got = evenRefs([...refs, 's0/p3']);
  assert.equal(got.length, WRITING_AT_MAX); assert.equal(got[0], 's0/p0'); assert.equal(got.at(-1), 's0/p87'); assert.equal(new Set(got).size, WRITING_AT_MAX);
  assert.deepEqual(evenRefs(['s0/p1', 's0/p1', 's0/p2']), ['s0/p1', 's0/p2']);
});

test('임시 서버: 기호가 든 이름·예시 문단 60개인 역할로 저장되고 영수증이 알린다 · 고치기도 그대로 된다', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a'); t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const base = loadDoc(Buffer.from(makeAgency('A').bytes)); const last = base.sections[0].bodyParas.length - 1;
  for (let i = 0; i < 60; i++) base.insertParagraphAfter(0, last + i, `가상 설명 문장 ${i + 1}번입니다`, { author: '시험' });
  base.acceptAll();
  const ex = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(docBytesSync(base)), '가상A 긴 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const rid = s.thread.turns.at(-1).rid; await m.task(ex.id, rid);
  const at = Array.from({ length: 60 }, (_, i) => `s0/p${last + 1 + i}`);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 표\n- 표 위에는 「가상A <> 도표 제목」을 쓴다',
    styles: [{ name: '가상A <> 도표 제목', from: 's0/p2' }, { name: '가상A 설명', from: at[0] }], writing_roles: [{ name: '가상A 설명', samples: [{ at }] }] }], { rid, attempt: 1 });
  assert.ok(!saved.failed?.length, JSON.stringify(saved.failed || saved).slice(0, 900));
  const out = saved.skills[0]; const notes = JSON.stringify(out.notes || []);
  assert.match(notes, /「가상A <> 도표 제목」 → 「가상A 〈〉 도표 제목」/); assert.match(notes, /「가상A 설명」 60개 가운데 처음부터 끝까지 고르게 고른 50개로 셌다/);
  const md = JSON.stringify(await m.call('read_skill_resource', { doc_id: ex.id, attachment_id: out.file.aid, resource: 'SKILL.md' }));
  assert.match(md, /표 위에는 「가상A 〈〉 도표 제목」을 쓴다/); assert.ok(!md.includes('가상A <> 도표 제목'));
  const upd = await m.edit(ex.id, [{ op: 'skill_update', skill: out.skill.id, description: '설명만 고침' }], { rid, attempt: 1 });
  assert.ok(!upd.failed?.length, JSON.stringify(upd.failed || upd).slice(0, 600));   // 저장한 근거 문단이 읽기 쪽 한도(50개) 안이라 이어받는다
  const swap = await m.edit(ex.id, [{ op: 'skill_update', skill: out.skill.id, append: { section: '표', lines: ['- 「가상A <> 도표 제목」 앞은 한 줄 띈다'] }, remove: { lines: ['- 표 위에는 「가상A <> 도표 제목」을 쓴다'] } }], { rid, attempt: 1 });
  assert.ok(!swap.failed?.length, JSON.stringify(swap.failed || swap).slice(0, 600));
  const md2 = JSON.stringify(await m.call('read_skill_resource', { doc_id: ex.id, attachment_id: swap.skills[0].file.aid, resource: 'SKILL.md' }));
  assert.match(md2, /「가상A 〈〉 도표 제목」 앞은 한 줄 띈다/); assert.ok(!md2.includes('표 위에는 「가상A') && !md2.includes('가상A <> 도표 제목'), '예전 꼴로 부른 줄도 지워진다');
  const manifest = JSON.parse((await m.call('read_skill_resource', { doc_id: ex.id, attachment_id: swap.skills[0].file.aid, resource: 'agency/manifest.json' })).text);
  assert.deepEqual(manifest.renamed, [['가상A <> 도표 제목', '가상A 〈〉 도표 제목']], '바꾼 이름은 묶음에 적어 두고 고칠 때마다 이어받는다');
  // 처음부터 괄호가 든 이름은 '바꾼 이름'이 아니다 — 지침의 {{자리}} 표기·중괄호를 건드리지 않는다
  const par = await m.edit(ex.id, [{ op: 'skill_save', name: '가상B', instructions: '## 표지\n- 「(별첨)」 스타일', styles: [{ name: '(별첨)', from: 's0/p2' }], slots: [{ name: '별첨', at: 's0/p3' }] }], { rid, attempt: 1 }); assert.ok(!par.failed?.length, JSON.stringify(par.failed || par).slice(0, 600));
  const par2 = await m.edit(ex.id, [{ op: 'skill_update', skill: par.skills[0].skill.id, append: { section: '표지', lines: ['- 첫 줄은 {{별첨}} 자리를 채운다'] } }], { rid, attempt: 1 }); assert.ok(!par2.failed?.length, JSON.stringify(par2.failed || par2).slice(0, 600));
  assert.match(JSON.stringify(await m.call('read_skill_resource', { doc_id: ex.id, attachment_id: par2.skills[0].file.aid, resource: 'SKILL.md' })), /첫 줄은 \{\{별첨\}\} 자리를 채운다/);
  // 고칠 때 스타일만 다시 줘도 작성 관례·지침과 같은 이름이다 · 서로 다른 두 이름이 같아지면 까닭을 알린다
  const res = async (aid, resource) => (await m.call('read_skill_resource', { doc_id: ex.id, attachment_id: aid, resource })).text; const C = '가상C {중} 글';
  const c1 = await m.edit(ex.id, [{ op: 'skill_save', name: '가상C', instructions: `## 본문\n- 「${C}」 로 쓴다`, styles: [{ name: C, from: 's0/p2' }], writing_roles: [{ name: C, samples: [{ at: ['s0/p2'] }] }] }], { rid, attempt: 1 }); assert.ok(!c1.failed?.length, JSON.stringify(c1.failed || c1).slice(0, 600));
  const c2 = await m.edit(ex.id, [{ op: 'skill_update', skill: c1.skills[0].skill.id, styles: [{ name: C, from: 's0/p2' }] }], { rid, attempt: 1 }); assert.ok(!c2.failed?.length, JSON.stringify(c2.failed || c2).slice(0, 600));
  const mc = JSON.parse(await res(c2.skills[0].file.aid, 'agency/manifest.json')); assert.ok(mc.styles.some((x) => x.name === '가상C (중) 글')); assert.equal(mc.writing_roles[0].name, '가상C (중) 글'); assert.ok(!(await res(c2.skills[0].file.aid, 'SKILL.md')).includes('{중}'));
  const dup = await m.edit(ex.id, [{ op: 'skill_save', name: '가상D', instructions: '- 글', styles: [{ name: '가상D <가> 제목', from: 's0/p2' }, { name: '가상D 〈가〉 제목', from: 's0/p3' }] }], { rid, attempt: 1 });
  assert.match(JSON.stringify(dup), /두 번 있습니다 — 이름의 < > \{ \} 는 〈 〉 \( \) 로 바꿔 저장한다\(「가상D <가> 제목」 → 「가상D 〈가〉 제목」\)/);
  const guide = JSON.stringify(await m.call('read', { doc_id: ex.id, view: 'guide', id: 'skill:write' }));
  assert.ok(!/본문 문단만 모은다|모이지 않는다/.test(guide), '낡은 차례 문장'); assert.match(guide, /표 칸 안 문단\(제목 표·장 머리 띠의 글, 칸 안 표까지\)/);
  assert.match(TOC_GUIDE, /표 칸 안 문단\(칸 안 표까지\)도/, '차례 안내와 같은 사실');
});
