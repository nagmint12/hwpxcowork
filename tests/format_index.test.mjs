// tests/format_index.test.mjs — 서식 색인(공용 기관 서식 모음 — 2026-12-10, server/format-index.js · /api/admin/formats · brief format_sources).
//  ① 순수 함수: 이름 맞추기(빈칸·부호 무시, 낱말 모두) · 입력 검사(내부 주소·길이·skill/주소 둘 다 없음) · 할 일 한 줄
//  ② 임시 서버(빈 포트·임시 data·모의 AI, 기관 서식 켬): 관리자만 · 관리자 자신의 기관 서식 skill 을 고르면 공용으로 올림 · 남의 skill 거절 ·
//     같은 이름 409 · 판 어긋남 409 · 지시에 이름(다른 이름)이 보이면 brief.format_sources + skill_assign(id) 할 일 → 지정 뒤에는 assigned · 주소만 항목 · 맞지 않는 지시는 칸 없음 · 고치기·지우기
//  ③ 기관 서식 꺼짐: 경로 404 · features 에 formatIndex 없음(도구·features 바이트 같음은 tests/agency_off.test.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import { setAgencySkill } from '../server/agency-flag.js';
import os from 'node:os';
import { nameHit, cleanEntry, formatSourcesTodo, squash, createFormatIndex } from '../server/format-index.js';

test('순수 함수: 이름 맞추기 · 입력 검사 · 할 일 한 줄', () => {
  assert.equal(squash(' 가상 대학교·학위논문 '), '가상대학교학위논문');
  assert.ok(nameHit('가상대학교 학위 논문 형식으로 바꿔 줘', '가상대학교 학위논문') > 0, '빈칸이 달라도');
  assert.ok(nameHit('학위논문을 가상대학교 서식에 맞춰', '가상대학교 학위논문') > 0, '낱말이 모두 있으면');
  assert.equal(nameHit('학위논문을 써 줘', '가상대학교 학위논문'), 0, '낱말 하나만이면 아님');
  assert.equal(nameHit('', '가상'), 0);
  assert.ok(nameHit('GVU 보고서 꼴로', 'gvu') > 0, '영문은 대소문자 무시');

  assert.deepEqual(cleanEntry({ name: ' 가상  대학 ', aliases: '가상대, 가상 대학 , GVU', url: 'https://example.com/a b.hwp' }),
    { name: '가상 대학', aliases: ['가상대', 'GVU'], skill: null, url: 'https://example.com/a%20b.hwp', note: '' }, '이름과 같은 다른 이름은 뺀다');
  assert.throws(() => cleanEntry({ name: '', url: 'https://example.com/' }), /이름이 필요/);
  assert.throws(() => cleanEntry({ name: '가' }), /skill 이나 원천 주소/);
  assert.throws(() => cleanEntry({ name: '가', url: 'http://127.0.0.1/x.hwp' }), /공개 http/);
  assert.throws(() => cleanEntry({ name: '가', url: 'file:///C:/x.hwp' }), /공개 http/);
  assert.throws(() => cleanEntry({ name: '가'.repeat(41), url: 'https://example.com/' }), /40자/);
  assert.throws(() => cleanEntry({ name: '가', skill: '../x', url: 'https://example.com/' }), /skill 은/);

  assert.equal(formatSourcesTodo([]), '');
  assert.equal(formatSourcesTodo([{ name: '가', skill: 'k1', assigned: true }]), '', '이미 지정된 것만이면 줄 없음');
  assert.match(formatSourcesTodo([{ name: '가', skill: 'kabc123', skill_name: '가 서식' }]), /\{op:'skill_assign', skill:'kabc123'\}/);
  assert.match(formatSourcesTodo([{ name: '가', url: 'https://example.com/a.hwp' }]), /save_result_file \{url\}/);
  assert.doesNotMatch(formatSourcesTodo([{ name: '가', skill: 'kabc123' }, { name: '나', url: 'https://example.com/' }]), /않는다|말라|금지/, '부정 꼴 없이');
});

test('이름 맞추기(검토 고침): 최소 길이 · ASCII 낱말 경계 · 여러 낱말은 낱말 앞머리', () => {
  assert.equal(nameHit('settings 를 바꿔 줘', 'GS'), 0, '두 글자 이름은 맞추지 않는다');
  assert.equal(nameHit('settings 를 바꿔 줘', 'GSE'), 0);
  assert.equal(nameHit('gsat 보고서', 'GSA'), 0, '영문 이름은 낱말 경계');
  assert.ok(nameHit('GSA 서식으로 써 줘', 'gsa') > 0);
  assert.ok(nameHit('KDI의 보고서 꼴로', 'KDI') > 0, '영문 뒤 한글 조사는 경계');
  assert.equal(nameHit('가상화폐 거래 관련 금융기관 보도자료를 요약해 줘', '가상 기관 보도자료'), 0, '낱말이 다른 낱말 속에만 있으면 아님');
  assert.ok(nameHit('가상 기관 보도자료 꼴로 써 줘', '가상 기관 보도자료') > 0);
  assert.ok(nameHit('가상대 학위논문으로 바꿔', '가상대학교 학위논문') === 0 && nameHit('가상대학교의 학위논문으로', '가상대 학위논문') > 0, "'가상대' 는 '가상대학교' 의 앞머리");
  assert.throws(() => cleanEntry({ name: '가상', url: 'https://example.com/' }), /3자 이상/);
  assert.throws(() => cleanEntry({ name: '가상 대학', aliases: 'GV', url: 'https://example.com/' }), /「GV」/);
});

test('색인 저장: 공용으로 올리기가 실패하면 색인을 앞 판으로 되돌린다 · 고치기 때도 skill 을 다시 확인', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-fmt-idx-'));
  try {
    const skill = { id: 'kabc1234', name: '가상 서식', agency: { format: 'hwpx' }, scope: 'personal', mine: true };
    let fails = true; const shared = [];
    const chat = { listSkills: () => [skill], getSkill: () => skill, updateSkill: (u, sid, b) => { if (fails) throw new Error('저장 실패(시험)'); shared.push(sid); skill.scope = b.scope; } };
    const idx = createFormatIndex({ config: { dataDir: dir }, chat });
    const admin = { name: '관리자', role: 'admin' };
    assert.throws(() => idx.save(admin, { name: '가상 기관 서식', skill: skill.id }, 0), /저장 실패/);
    assert.deepEqual(idx.read(), { revision: 0, formats: [] }, '색인이 앞 판으로');
    fails = false;
    const one = idx.save(admin, { name: '가상 기관 서식', skill: skill.id }, 0);
    assert.equal(one.revision, 1); assert.deepEqual(shared, [skill.id]);
    // 그새 공용에서 내려간 skill: 같은 skill 로 고쳐도 다시 공용으로
    skill.scope = 'personal';
    idx.save(admin, { id: one.formats[0].id, name: '가상 기관 서식', skill: skill.id, note: '고침' }, 1);
    assert.deepEqual(shared, [skill.id, skill.id]);
    // 고를 수 없는 skill(남의 것)이면 색인을 쓰지 않는다
    chat.listSkills = () => [];
    assert.throws(() => idx.save(admin, { id: one.formats[0].id, name: '가상 기관 서식', skill: skill.id }, 2), /공용으로 쓸 수 있는/);
    assert.equal(idx.read().revision, 2);
  } finally { const r = path.resolve(dir); assert.ok(path.basename(r).startsWith('hwpx-fmt-idx-')); fs.rmSync(r, { recursive: true, force: true }); }
});

test('임시 서버: 관리자 [기관 서식 모음] → 지시에 이름이 보이면 brief.format_sources → skill_assign(id) · 고치기·지우기', { timeout: 300000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const adm = await connectV3(srv, 'admin');
  const m = await connectV3(srv, 'a');
  t.after(async () => { await adm.close(); await m.close(); await srv.stop(); setAgencySkill(false); });
  const ADM = srv.api('admin'); const A = srv.api('a');

  const cfg = await ADM('/api/config');
  assert.equal(cfg.features.formatIndex, 1, 'features.formatIndex');
  let idx = await ADM('/api/admin/formats');
  assert.deepEqual([idx.revision, idx.formats, idx.skills], [0, [], []], '처음은 빈 색인');
  assert.equal((await A.res('/api/admin/formats')).status, 403, '관리자만');
  assert.equal((await A.res('/api/admin/formats', { method: 'POST', body: { format: { name: 'x', url: 'https://example.com/' } } })).status, 403);

  // 관리자가 예시로 기관 서식 skill 을 배운다(개인 skill) · 편집자도 하나 배운다(남의 것 — 고를 수 없다)
  const learn = async (who, mc, name) => {
    const ex = await uploadDoc(srv.base, srv.tokens[who], makeAgency('A').bytes, `${name} 예시.hwpx`);
    const s = await srv.api(who)(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: `이 문서로 기관 서식 skill 을 만들어 줘 — ${name}`, mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid = s.thread.turns.at(-1).rid;
    await mc.task(ex.id, rid);
    const r = await mc.edit(ex.id, [{ op: 'skill_save', name, instructions: '## 톤앤매너\n- 개조식', styles: [{ name: '가상A 1수준', from: 's0/p2' }] }], { rid, attempt: 1, done: '저장했습니다' });
    assert.ok(!r.failed?.length, JSON.stringify(r));
    return (await srv.api(who)('/api/chat/skills')).skills.find((k) => k.name === name);
  };
  const mine = await learn('admin', adm, '가상대 학위논문 서식');
  const other = await learn('a', m, '편집자 서식');
  assert.equal(mine.scope, 'personal');
  idx = await ADM('/api/admin/formats');
  assert.deepEqual(idx.skills.map((k) => [k.name, k.shared]), [['가상대 학위논문 서식', false]], '관리자 자신의 기관 서식 skill 만(남의 개인 skill 은 없다)');

  const bad = await ADM.res('/api/admin/formats', { method: 'POST', body: { format: { name: '편집자 것', skill: other.id }, revision: 0 } });
  assert.equal(bad.status, 404, '남의 개인 skill 은 고를 수 없다');
  assert.equal((await ADM.res('/api/admin/formats', { method: 'POST', body: { format: { name: '내부', url: 'http://10.0.0.1/a.hwp' }, revision: 0 } })).status, 400, '내부 주소 거절');

  idx = await ADM('/api/admin/formats', { method: 'POST', body: { format: { name: '가상대학교 학위논문', aliases: '가상대 학위논문, GVU 학위논문', skill: mine.id, url: 'https://example.com/forms/thesis.hwp', note: '대학원 양식 게시판' }, revision: 0 } });
  assert.equal(idx.revision, 1);
  const thesis = idx.formats[0];
  assert.deepEqual([thesis.name, thesis.aliases, thesis.skill?.name, thesis.skill?.shared, thesis.url], ['가상대학교 학위논문', ['가상대 학위논문', 'GVU 학위논문'], '가상대 학위논문 서식', true, 'https://example.com/forms/thesis.hwp']);
  assert.equal((await A('/api/chat/skills')).skills.find((k) => k.id === mine.id)?.scope, 'shared', '고른 skill 은 공용으로 올라가 편집자에게도 보인다');
  idx = await ADM('/api/admin/formats', { method: 'POST', body: { format: { name: '가상 기관 보도자료', url: 'https://example.com/press/form.hwpx' }, revision: 1 } });
  assert.equal(idx.formats.length, 2);
  const stale = await ADM.res('/api/admin/formats', { method: 'POST', body: { format: { name: '다른 것', url: 'https://example.com/' }, revision: 1 } });
  assert.equal(stale.status, 409, '판이 어긋나면 409'); assert.equal(stale.data.error, 'CONFIG_CHANGED');
  const dup = await ADM.res('/api/admin/formats', { method: 'POST', body: { format: { name: 'gvu 학위논문', url: 'https://example.com/' }, revision: 2 } });
  assert.equal(dup.status, 409, '다른 이름과 겹쳐도 409'); assert.equal(dup.data.error, 'DUPLICATE_FORMAT');
  const saved = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'formats.json'), 'utf8'));
  assert.equal(saved.formats.length, 2, '<dataDir>/formats.json');
  assert.ok(!JSON.stringify(saved).includes('PK'), '양식 파일은 두지 않는다(주소만)');

  // 편집자의 요청: 다른 이름이 지시에 보인다 → format_sources + skill_assign(id) 할 일
  const blank = await uploadDoc(srv.base, srv.tokens.a, makeAgency('B').bytes, '내 논문.hwpx');
  const D = `/api/docs/${blank.id}`;
  const ask = async (text) => { const s = await A(`${D}/chat/send`, { method: 'POST', body: { text, mode: 'edit', route: 'queue' } }); return s.thread.turns.at(-1).rid; };
  const rid = await ask('이 문서를 GVU 학위논문 형식으로 바꿔 줘');
  const brief = await m.task(blank.id, rid);
  assert.deepEqual(brief.format_sources, [{ name: '가상대학교 학위논문', skill: mine.id, skill_name: '가상대 학위논문 서식', url: 'https://example.com/forms/thesis.hwp' }]);
  assert.match(brief.todo, new RegExp(`\\{op:'skill_assign', skill:'${mine.id}'\\}`));
  const as = await m.edit(blank.id, [{ op: 'skill_assign', skill: mine.id }], { rid, attempt: 1 });
  assert.ok(!as.failed?.length, JSON.stringify(as));
  assert.equal((await A(`${D}/agency-skill`)).skill?.id, mine.id, 'id 로 지정');
  const brief2 = await m.task(blank.id, rid);
  assert.equal(brief2.format_sources[0].assigned, true, '지정된 뒤에는 assigned');
  assert.doesNotMatch(brief2.todo || '', /format_sources/, '지정된 것만이면 할 일 줄 없음');
  await m.finish(blank.id, rid, { summary: '지정했습니다' });

  // 주소만 있는 항목 · 맞지 않는 지시
  const rid2 = await ask('가상 기관 보도자료 꼴로 새 글을 써 줘');
  const b3 = await m.task(blank.id, rid2);
  assert.deepEqual(b3.format_sources, [{ name: '가상 기관 보도자료', url: 'https://example.com/press/form.hwpx' }]);
  assert.match(b3.todo, /save_result_file \{url\}/);
  await m.finish(blank.id, rid2, { summary: '끝' });
  const rid3 = await ask('맞춤법만 고쳐 줘');
  const b4 = await m.task(blank.id, rid3);
  assert.equal(b4.format_sources, undefined, '맞는 이름이 없으면 칸이 없다');
  await m.finish(blank.id, rid3, { summary: '끝' });
  // 대화 질문·검토 모드: skill_assign 을 거절하는 모드라 format_sources·할 일 줄을 싣지 않는다
  for (const mode of ['ask', 'review']) {
    const sent = await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상 기관 보도자료 꼴은 어떤가요?', mode, route: 'queue' } });
    const rq = sent.thread.turns.at(-1).rid;
    const bq = await m.task(blank.id, rq);
    assert.equal(bq.format_sources, undefined, `${mode} 모드`);
    assert.doesNotMatch(bq.todo || '', /skill_assign|save_result_file \{url\}/, `${mode} 모드 할 일`);
    await m.finish(blank.id, rq, { summary: '끝' });
  }

  // 고치기·지우기 — skill 을 떼면 그 항목은 주소만
  idx = await ADM('/api/admin/formats');
  const edited = await ADM('/api/admin/formats', { method: 'POST', body: { format: { id: thesis.id, name: '가상대학교 학위논문', aliases: [], skill: null, url: 'https://example.com/forms/thesis2.hwp' }, revision: idx.revision } });
  assert.deepEqual([edited.formats.find((f) => f.id === thesis.id).skill, edited.formats.find((f) => f.id === thesis.id).url], [null, 'https://example.com/forms/thesis2.hwp']);
  const rid4 = await ask('GVU 학위논문 형식으로');
  assert.equal((await m.task(blank.id, rid4)).format_sources, undefined, '다른 이름을 지웠으니 맞지 않는다');
  await m.finish(blank.id, rid4, { summary: '끝' });
  const gone = await ADM(`/api/admin/formats/${thesis.id}`, { method: 'DELETE', body: { revision: edited.revision } });
  assert.deepEqual(gone.formats.map((f) => f.name), ['가상 기관 보도자료']);
  assert.equal((await ADM.res('/api/admin/formats/fnone', { method: 'DELETE', body: { revision: gone.revision } })).status, 404);
});

test('기관 서식 꺼짐: 색인 경로·features 칸이 없다', { timeout: 120000 }, async (t) => {
  setAgencySkill(false);
  const srv = await startServer({ ai: 'mock' });
  t.after(() => srv.stop());
  const ADM = srv.api('admin');
  assert.equal((await ADM('/api/config')).features.formatIndex, undefined);
  assert.equal((await ADM.res('/api/admin/formats')).status, 404);
  assert.ok(!fs.existsSync(path.join(srv.dataDir, 'formats.json')));
});
