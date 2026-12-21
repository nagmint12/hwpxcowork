// tests/format_bundle_terms.test.mjs — '서식묶음'(= 기관 서식) 이름·표준서식 서식묶음·서식묶음으로 새 문서(2026-12-20 사용자 지시 — artifacts/format-bundle-20261220/COMMON.md §4·§5).
// [hwpx-cowork] 2026-12-21 사용자 지시 — 이름을 다시 '기관 서식'으로: 서버가 내는 이름(기본 제공 skill·요청 내용 format·오류 글)은 12-20 전 글,
//   새 skill 태그는 '기관 서식' 하나. 알아듣기(별칭 넷 — 이미 '서식묶음' 태그로 저장된 skill 도 기관 서식)와 표준서식·새 문서·요청 기록 기능은 그대로 — 기대값만 바꿈.
//  ① 순수: 별칭 넷(서식묶음·서식 묶음·기관 서식·기관서식) — 태그 판정·skill 가리키기·장면 고르기
//  ② 임시 서버(빈 포트·임시 data·모의 AI·기관 서식 켬): features.formatBundle · 새 skill 태그 둘 · /api/me/new-doc-style bundles ·
//     style 'skill:<id>' 새 문서(예시의 스타일·쪽 설정 + 지정) · PUT 'standard' → standard:true + 요청 내용 format 표준서식 + guide 표준서식 ·
//     요청 기록 r.formatBundle·r.skillNames · 잘못된 값의 오류 글에 받은 값
//  ③ 기관 서식 끔: 칸 없음
// 가상 문서(tests/helpers/agency-fixtures.mjs makeAgency)만 쓴다 — 실제 기관 문서는 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { setAgencySkill } from '../server/agency-flag.js';
import { hasAgencyTag, AGENCY_TAGS } from '../server/chat-skills.js';
import { findSkillRefs } from '../server/skill-refs.js';
import { nameHit } from '../server/format-index.js';
import { skillScene } from '../server/agency-scenes.js';
import { formattingCatalog } from '../engine/formatting.js';

test('순수: 별칭 넷 — 태그 판정·skill 가리키기·장면', () => {
  assert.deepEqual([...AGENCY_TAGS], ['기관 서식']);   // [2026-12-21] 새 skill 태그는 '기관 서식' 하나(사용자 지시)
  for (const t of ['서식묶음', '서식 묶음', '기관 서식', '기관서식']) assert.equal(hasAgencyTag([t]), true, t);
  assert.equal(hasAgencyTag(['서식']), false); assert.equal(hasAgencyTag(null), false);
  const sk = [{ id: 'k111111111111', name: '가상부 기관서식' }, { id: 'k222222222222', name: '가상대 학위논문 서식 묶음' }];
  assert.deepEqual(findSkillRefs('「가상부 서식묶음」으로 써 줘', sk).refs.map((r) => r.id), ['k111111111111']);
  assert.deepEqual(findSkillRefs('가상부 기관 서식으로 바꿔 줘', sk).refs.map((r) => r.id), ['k111111111111']);
  const v = findSkillRefs('가상대 학위논문 기관서식 판 2 로 써 줘', sk).refs;
  assert.deepEqual(v.map((r) => [r.id, r.version]), [['k222222222222', 2]]);
  assert.ok(nameHit('가상부 서식묶음으로 써', '가상부 기관 서식') > 0, '서식 색인 이름 맞춤도 별칭');
  assert.equal(skillScene({ instruction: '이 문서를 예시로 서식묶음(기관 서식)을 만들어 줘. 이름: 가상' }), 'learn');
  assert.equal(skillScene({ instruction: '서식묶음을 만들어 줘' }), 'learn');
  assert.equal(skillScene({ instruction: '이 문서를 예시로 기관 서식 skill 을 만들어 줘' }), 'learn');
  assert.equal(skillScene({ instruction: '서식묶음으로 보고서를 써 줘' }), 'write');
  assert.equal(skillScene({ instruction: '기관서식으로 바꿔 줘' }), 'convert');
});

test('임시 서버(기관 서식 켬): 서식묶음 이름·표준서식 지정·서식묶음으로 새 문서·요청 기록', { timeout: 300000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const A = srv.api('a');
  assert.equal((await A('/api/config')).features.formatBundle, 1, 'features.formatBundle');

  // 기본 제공 skill 이름
  const builtins = (await A('/api/chat/skills')).skills.filter((k) => String(k.id).startsWith('b:agency'));
  // [2026-12-21] 기본 제공 이름·태그는 12-20 전 그대로
  assert.deepEqual(builtins.map((k) => k.name).sort(), ['기관 서식 skill 고쳐 학습', '기관 서식 skill 만들기', '기관서식 매크로 만들기']);
  assert.ok(builtins.every((k) => JSON.stringify(k.tags) === JSON.stringify(['기관 서식'])), '기본 제공 기관 서식 skill 태그 = 기관 서식');
  assert.ok(!JSON.stringify(builtins).includes('서식묶음'), '기본 제공 skill 의 이름·설명·시작 문장에 서식묶음 없음');

  // 학습 → 새 skill 태그 둘
  const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서를 예시로 서식묶음(기관 서식)을 만들어 줘. 이름: 가상A 서식', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const rid0 = s.thread.turns.at(-1).rid;
  await m.task(ex.id, rid0);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A 서식', instructions: '## 톤앤매너\n- 개조식', styles: [{ name: '가상A 1수준', from: 's0/p2' }, { name: '가상A 제목', from: 's0/p3' }] }], { rid: rid0, attempt: 1, done: '저장했습니다' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved));
  const sk = (await A('/api/chat/skills')).skills.find((k) => k.name === '가상A 서식');
  assert.ok(sk, '저장된 서식묶음');
  assert.deepEqual(sk.tags, ['기관 서식'], '새 skill 태그 = 기관 서식');   // [2026-12-21]

  // /api/me/new-doc-style bundles
  const nds = await A('/api/me/new-doc-style');
  assert.ok(Array.isArray(nds.bundles), 'bundles 칸');
  const b = nds.bundles.find((x) => x.id === sk.id);
  assert.deepEqual({ id: b?.id, name: b?.name, version: b?.version }, { id: sk.id, name: '가상A 서식', version: sk.version || 1 });
  assert.equal(nds.effective, 'standard', '예전 칸 그대로');

  // 서식묶음으로 새 문서
  const made = await A('/api/library/docs', { method: 'POST', body: { title: '서식묶음 새 문서', style: `skill:${sk.id}` } });
  assert.ok(made.id, JSON.stringify(made));
  assert.deepEqual(made.formatBundle, { id: sk.id, name: '가상A 서식', version: sk.version || 1 });
  const as = await A(`/api/docs/${made.id}/agency-skill`);
  assert.equal(as.skill?.id, sk.id, '새 문서에 그 서식묶음 지정'); assert.equal(as.standard, false);
  const bytes = await A(`/api/docs/${made.id}/file?kind=working`);
  const nd = loadDoc(Buffer.from(bytes));
  const names = new Set(formattingCatalog(nd).styles.map((x) => x.name));
  assert.ok(names.has('가상A 1수준') && names.has('가상A 제목'), `예시의 역할 스타일이 새 문서에 — ${[...names].slice(-6).join(',')}`);
  assert.equal(nd.sections.length, 1); assert.equal(nd.sections[0].bodyParas.length, 1, '본문은 빈 문단 하나');
  assert.equal(nd.paragraphs({ nested: false })[0].text, '', '예시 글은 넣지 않는다');
  // 잘못된 서식묶음 — 받은 값이 오류 글에
  const bad = await A.res('/api/library/docs', { method: 'POST', body: { style: 'skill:k000000000000' } });
  assert.equal(bad.status, 404); assert.match(bad.data.message, /k000000000000/);
  const badStyle = await A.res('/api/library/docs', { method: 'POST', body: { style: 'xyz' } });
  assert.equal(badStyle.status, 400); assert.match(badStyle.data.message, /skill:<기관 서식 id>/); assert.match(badStyle.data.message, /xyz/);   // [2026-12-21]

  // 표준서식 서식묶음 지정(제 서식을 가진 문서 — 내용으로는 표준서식이 아니다)
  const D = `/api/docs/${ex.id}`;
  const before = await m.task(ex.id, rid0);
  assert.notEqual(before.format, '표준서식', `지정 전 format — ${before.format}`);
  const st = await A(`${D}/agency-skill`, { method: 'PUT', body: { skill: 'standard' } });
  assert.deepEqual(st, { skill: null, standard: true });
  assert.deepEqual(await A(`${D}/agency-skill`), { skill: null, standard: true });
  const req = await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '요약해 줘', target: { scope: 'document' }, route: 'queue', skills: [sk.id] } });
  const r = req.request;
  assert.deepEqual(r.formatBundle, { id: 'standard', name: '표준서식' }, 'r.formatBundle 표준서식');
  assert.deepEqual(r.skillNames, [{ id: sk.id, name: '가상A 서식', bundle: true }], 'r.skillNames');
  const brief = await m.task(ex.id, r.rid);
  assert.equal(brief.format, '표준서식', '표준서식 서식묶음 문서의 요청 내용 format');
  const guide = await m.read(ex.id, { view: 'guide' });
  assert.match(JSON.stringify(guide), /"format":"standard"/, `guide 표준서식 — ${JSON.stringify(guide).slice(0, 160)}`);

  // 진짜 서식묶음 지정 → 표준서식 지정이 지워짐 · format = 서식묶음(기관 서식) 「이름」
  const st2 = await A(`${D}/agency-skill`, { method: 'PUT', body: { sid: sk.id } });
  assert.equal(st2.skill?.id, sk.id); assert.equal(st2.standard, false);
  const req2 = await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '고쳐 줘', target: { scope: 'document' }, route: 'queue' } });
  assert.deepEqual(req2.request.formatBundle, { id: sk.id, name: '가상A 서식', version: sk.version || 1 });
  assert.equal(req2.request.skillNames, undefined, '고른 skill 이 없으면 칸 없음');
  assert.equal((await m.task(ex.id, req2.request.rid)).format, '기관 서식 「가상A 서식」');   // [2026-12-21] 12-20 전 글
  // 대화 차례의 skill 도 r.skillNames
  const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상A 서식묶음으로 정리해 줘', mode: 'edit', route: 'queue', skills: ['b:agency-relearn'] } });
  const tr = turn.request;
  assert.ok(tr.skillNames.some((x) => x.id === 'b:agency-relearn' && x.bundle === false && x.name === '기관 서식 skill 고쳐 학습'), JSON.stringify(tr.skillNames));   // [2026-12-21]
  assert.ok(tr.skillNames.some((x) => x.id === sk.id && x.bundle === true), '지정된 서식묶음도 차례의 skill 로');

  // null·'' = 둘 다 지움
  await A(`${D}/agency-skill`, { method: 'PUT', body: { skill: 'standard' } });
  assert.deepEqual(await A(`${D}/agency-skill`, { method: 'PUT', body: { skill: '' } }), { skill: null, standard: false });
  await A(`${D}/agency-skill`, { method: 'PUT', body: { skill: 'standard' } });
  assert.deepEqual(await A(`${D}/agency-skill`, { method: 'PUT', body: { sid: null } }), { skill: null, standard: false });
  const req3 = await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '다시', target: { scope: 'document' }, route: 'queue' } });
  assert.equal(req3.request.formatBundle, undefined, '지정 없음 = 칸 없음');
  // 표준서식에는 판이 없다
  const badVer = await A.res(`${D}/agency-skill`, { method: 'PUT', body: { skill: 'standard', version: 2 } });
  assert.equal(badVer.status, 400);
});

test('임시 서버(기관 서식 끔): formatBundle·bundles·요청 칸 없음', { timeout: 120000 }, async (t) => {
  setAgencySkill(false);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: false } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  assert.equal((await A('/api/config')).features.formatBundle, undefined);
  const nds = await A('/api/me/new-doc-style');
  assert.equal('bundles' in nds, false);
  const bad = await A.res('/api/library/docs', { method: 'POST', body: { style: 'skill:k000000000000' } });
  assert.equal(bad.status, 400); assert.match(bad.data.message, /기관 서식 기능이 꺼진/);   // [2026-12-21]
  const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
  const req = await A(`/api/docs/${ex.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '요약해 줘', target: { scope: 'document' }, route: 'queue' } });
  assert.equal(req.request.formatBundle, undefined); assert.equal(req.request.skillNames, undefined);
  assert.equal((await A.res(`/api/docs/${ex.id}/agency-skill`)).status, 404);
});
