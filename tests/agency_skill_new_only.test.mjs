// 기관 서식 skill 저장 = 늘 새 skill, 기존 skill 의 판 올리기는 사용자가 명시·확인했을 때만(2026-12-15 사용자 지시 —
// '사용자가 지정하지 않았는데 기존 skill 에 2판 3판 업데이트하는 학습을 한다. 업데이트는 사용자가 skill 로 명시한 것에만, /서식학습은 새 skill 을 만드는 명령.
//  업데이트를 요청했는데 서식학습을 쓴 경우에는 반드시 묻고 업데이트, 아니면 skill 2개'):
//   ① 같은 이름 skill_save(다른 요청) → 기존 판은 그대로, 새 skill 「이름 (2)」 + 영수증 알림
//   ② 같은 요청이 만든 skill 은 skill_update 로 고친다(저장 뒤 알림 고치기)
//   ③ 지시가 가리키지 않은 기존 skill 의 skill_update → 거절(SKILL_NOT_NAMED)
//   ④ /서식학습 + 지시가 그 skill 을 가리킴 → 묻기 전에는 거절(SKILL_UPDATE_ASK) → ask·답 뒤에는 새 판
//   ⑤ /서식고치기 「이름」 → 묻지 않고 새 판(명시한 고치기 명령)
// 가상 자료만(tests/helpers/agency-fixtures.mjs) · 빈 포트 임시 서버 · 실제 AI 없음
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';

const STYLES = [{ name: '가상A 1수준', from: 's0/p2' }, { name: '가상A 2수준', from: 's0/p3' }];
const INSTR = '# 가상A 서식\n\n## 역할과 스타일\n- 1수준 □ = 가상A 1수준 · 2수준 ○ = 가상A 2수준';

test('skill_save 는 늘 새 skill, 기존 skill 의 판은 명시·확인했을 때만', { timeout: 240000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-new-only-'));
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const A = srv.api('a');
  const file = path.join(tmp, 'a.hwpx'); fs.writeFileSync(file, makeAgency('A').bytes);
  const d = await uploadDoc(srv.base, srv.tokens.a, file);
  const send = async (text, skills) => (await A(`/api/docs/${d.id}/chat/send`, { method: 'POST', body: { text, mode: 'edit', route: 'queue', skills } })).thread.turns.at(-1).rid;
  const skillsNow = async () => (await A('/api/chat/skills')).skills.filter((k) => k.scope === 'personal');
  const errorsOf = (res) => JSON.stringify(res.failed || []);

  // ① 처음 배우기 → 새 skill v1, 같은 요청 안의 skill_update 는 그 skill 을 고친다(②)
  const r1 = await send('이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: 가상A 서식', ['b:agency-learn']);
  await m.task(d.id, r1);
  const s1 = await m.edit(d.id, [{ op: 'skill_save', name: '가상A 서식', instructions: INSTR, styles: STYLES }], { rid: r1, attempt: 1 });
  assert.equal(errorsOf(s1), '[]');
  const K1 = s1.skills?.[0]?.skill || s1.skill;
  const k1 = (await skillsNow()).find((k) => k.name === '가상A 서식');
  assert.equal(k1.version, 1);
  const u1 = await m.edit(d.id, [{ op: 'skill_update', skill: '가상A 서식', append: { section: '반드시 쓰는 문구', lines: ['문서 끝에 「끝.」'] } }], { rid: r1, attempt: 1, done: '저장했습니다.' });
  assert.equal(errorsOf(u1), '[]', '같은 요청이 만든 skill 은 고친다');
  assert.equal((await skillsNow()).find((k) => k.id === k1.id).version, 2);
  assert.ok(K1);

  // ① 다른 요청의 같은 이름 skill_save → 새 skill 「가상A 서식 (2)」, 기존 판 그대로
  const r2 = await send('/서식학습 이 문서를 다시 배워 줘. 이름은 새 서식으로', ['b:agency-learn']);
  await m.task(d.id, r2);
  const s2 = await m.edit(d.id, [{ op: 'skill_save', name: '가상A 서식', instructions: INSTR, styles: STYLES }], { rid: r2, attempt: 1 });
  assert.equal(errorsOf(s2), '[]');
  assert.match(JSON.stringify(s2), /가상A 서식 \(2\)/, '영수증이 새 이름을 알린다');
  let list = await skillsNow();
  assert.equal(list.find((k) => k.id === k1.id).version, 2, '기존 skill 의 판은 그대로');
  const k2 = list.find((k) => k.name === '가상A 서식 (2)');
  assert.ok(k2 && k2.id !== k1.id && k2.version === 1, '새 skill 이 따로 생긴다');
  // ③ 지시가 가리키지 않은 기존 skill 은 고치지 않는다
  const u2 = await m.edit(d.id, [{ op: 'skill_update', skill: k1.id, append: { section: '반드시 쓰는 문구', lines: ['붙임'] } }], { rid: r2, attempt: 1 });
  assert.match(errorsOf(u2), /이 요청의 지시가 가리킨 skill 이 아닙니다/);
  assert.equal((await skillsNow()).find((k) => k.id === k1.id).version, 2);
  // 같은 요청이 만든 「가상A 서식 (2)」 는 AI 가 처음 준 이름으로도 고친다
  const u2b = await m.edit(d.id, [{ op: 'skill_update', skill: '가상A 서식', append: { section: '반드시 쓰는 문구', lines: ['붙임'] } }], { rid: r2, attempt: 1, done: '새로 저장했습니다.' });
  assert.equal(errorsOf(u2b), '[]');
  list = await skillsNow();
  assert.equal(list.find((k) => k.id === k2.id).version, 2); assert.equal(list.find((k) => k.id === k1.id).version, 2);

  // ④ /서식학습 + 지시가 「가상A 서식」 업데이트를 말함 → 먼저 묻는다
  const r3 = await send('/서식학습 이 문서로 「가상A 서식」을 업데이트해 줘', ['b:agency-learn']);
  await m.task(d.id, r3);
  const u3 = await m.edit(d.id, [{ op: 'skill_update', skill: k1.id, styles: STYLES }], { rid: r3, attempt: 1 });
  assert.match(errorsOf(u3), /먼저 ask 로 사용자에게 묻는다/);
  assert.equal((await skillsNow()).find((k) => k.id === k1.id).version, 2);
  // [hwpx-cowork] 2026-12-21 보기 글은 서버가 정한 둘(오류 글이 알려 준다) — 사용자가 첫 보기를 그대로 고른 답만 판 올림(검토: '따로 만듦'을 골라도 판이 올랐다)
  assert.match(errorsOf(u3), /기존 서식 「가상A 서식」의 새 판으로 올림/);
  const UP = ['기존 서식 「가상A 서식」의 새 판으로 올림', '새 서식으로 따로 만듦'];
  // ④-1 '새 서식으로 따로 만듦'을 고르면 판을 올리지 않는다
  const r3a = await send('/서식학습 이 문서로 「가상A 서식」을 업데이트해 줘', ['b:agency-learn']);
  await m.task(d.id, r3a);
  await m.call('ask', { doc_id: d.id, request_id: r3a, expected_attempt: 1, question: '「가상A 서식」을 새 판으로 올릴까요?', options: UP });
  const w3a = await A(`/api/docs/${d.id}/requests/${r3a}`);
  await A(`/api/docs/${d.id}/requests/${r3a}/answer`, { method: 'POST', body: { questionId: w3a.clarifications[0].id, choice: UP[1] } });
  await m.task(d.id, r3a);
  const u3a = await m.edit(d.id, [{ op: 'skill_update', skill: k1.id, styles: STYLES }], { rid: r3a, attempt: 2 });
  assert.match(errorsOf(u3a), /사용자가 「새 서식으로 따로 만듦」을 골랐다/);
  assert.equal((await skillsNow()).find((k) => k.id === k1.id).version, 2, '따로 만듦을 고르면 판 그대로');
  // ④-2 직접 입력한 답(보기와 다른 글)도 판 올림이 아니다
  const r3c = await send('/서식학습 이 문서로 「가상A 서식」을 업데이트해 줘', ['b:agency-learn']);
  await m.task(d.id, r3c);
  await m.call('ask', { doc_id: d.id, request_id: r3c, expected_attempt: 1, question: '「가상A 서식」을 새 판으로 올릴까요?', options: UP });
  const w3c = await A(`/api/docs/${d.id}/requests/${r3c}`);
  await A(`/api/docs/${d.id}/requests/${r3c}/answer`, { method: 'POST', body: { questionId: w3c.clarifications[0].id, text: '음 글쎄요 올려도 될 것 같기도' } });
  await m.task(d.id, r3c);
  const u3c = await m.edit(d.id, [{ op: 'skill_update', skill: k1.id, styles: STYLES }], { rid: r3c, attempt: 2 });
  assert.match(errorsOf(u3c), /판을 올리지 않고/);
  assert.equal((await skillsNow()).find((k) => k.id === k1.id).version, 2);
  // ④-3 판 올림 보기를 고르면 올린다
  await m.call('ask', { doc_id: d.id, request_id: r3, expected_attempt: 1, question: '「가상A 서식」을 새 판으로 올릴까요?', options: UP });
  const waiting = await A(`/api/docs/${d.id}/requests/${r3}`);
  assert.equal(waiting.status, 'awaiting_answer');
  await A(`/api/docs/${d.id}/requests/${r3}/answer`, { method: 'POST', body: { questionId: waiting.clarifications[0].id, choice: UP[0] } });
  await m.task(d.id, r3);
  const u3b = await m.edit(d.id, [{ op: 'skill_update', skill: k1.id, styles: STYLES }], { rid: r3, attempt: 2, done: '새 판으로 올렸습니다.' });
  assert.equal(errorsOf(u3b), '[]', '답을 받은 뒤에는 판을 올린다');
  assert.equal((await skillsNow()).find((k) => k.id === k1.id).version, 3);

  // ⑤ /서식고치기 「이름」 = 명시한 고치기 → 묻지 않고 새 판
  const r4 = await send('「가상A 서식」 skill 에서 고칠 점: 끝맺음 문구', ['b:agency-relearn']);
  await m.task(d.id, r4);
  const u4 = await m.edit(d.id, [{ op: 'skill_update', skill: '가상A 서식', append: { section: '반드시 쓰는 문구', lines: ['끝맺음'] } }], { rid: r4, attempt: 1, done: '고쳤습니다.' });
  assert.equal(errorsOf(u4), '[]');
  assert.equal((await skillsNow()).find((k) => k.id === k1.id).version, 4);

  // 질문이 「가상A 서식 (2)」 를 물었으면 「가상A 서식」 의 판은 올리지 않는다(이름 뒤 번호까지 본다 — 검증 지적)
  const r5 = await send('/서식학습 이 문서로 「가상A 서식」을 업데이트해 줘', ['b:agency-learn']);
  await m.task(d.id, r5);
  await m.call('ask', { doc_id: d.id, request_id: r5, expected_attempt: 1, question: '「가상A 서식 (2)」 를 새 판으로 올릴까요?', options: ['예', '아니오'] });
  const w5 = await A(`/api/docs/${d.id}/requests/${r5}`);
  await A(`/api/docs/${d.id}/requests/${r5}/answer`, { method: 'POST', body: { questionId: w5.clarifications[0].id, choice: '예' } });
  await m.task(d.id, r5);
  const u5 = await m.edit(d.id, [{ op: 'skill_update', skill: k1.id, append: { section: '반드시 쓰는 문구', lines: ['x'] } }], { rid: r5, attempt: 2 });
  assert.match(errorsOf(u5), /먼저 ask 로 사용자에게 묻는다/);
  assert.equal((await skillsNow()).find((k) => k.id === k1.id).version, 4);
});
