// node --test tests/agency_eval_fix_skill.test.mjs — 2026-12-14 기관 서식 평가 뒤 고침(skill 저장 길·모델이 읽는 안내)
//  B3  같은 이름 skill_save 가 다른 자료로 배우면 앞 판 묶음 내용(예시 2..N·예시 요청·문장 본보기·표 꼴·그림·뼈대·안내 문구·남은 틀 글 설정·설명)을 옮기지 않는다
//      — id·판 사슬(v+1, 앞 판 기록)과 매크로 단추는 그대로, 같은 자료면 예전처럼 이어받는다. 매크로만 든 묶음 표시는 한 곳에서. 이어받은 고정 표의 rows 는 앞 판 값
//  B4  8MB 넘는 예시는 큰 그림을 먼저 자리 그림으로 줄인다(작은 로고·틀 그림은 남는다)
//  B14① skill 을 지우면 앞 판 기록(history/<id>.v*)도 지운다
//  4-1 안내 진입점은 통째 안내(id='skill') 대신 장면 절(id='skill:<장면>')
//  4-2 요청 하나에 AGENCY_ADAPT_LINE 이 한 번만 — 지침(SKILL.md)에 있으면 frame 할 일에서 뺀다
// 가상 자료만 쓴다(tests/helpers/agency-fixtures.mjs 의 가상 기관 · 임시 폴더 · 빈 포트 임시 서버 · 실제 AI 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import JSZip from 'jszip';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { createChat } from '../server/chat.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { SKILL_BRIEF, SKILL_SCENES, skillGuide, runSkillOp } from '../server/agency-skill.js';
import { AGENCY_BUILTIN_SKILLS, AGENCY_ADAPT_LINE } from '../server/chat-skills.js';
import { formatSourcesTodo } from '../server/format-index.js';
import { FRAME_TODO, FRAME_TODO_HEAD, frameTodo } from '../server/agency-frame.js';

const ADMIN = { name: '관리자', role: 'admin' };
const countOf = (text, part) => String(text).split(part).length - 1;
/** 묶음(.skill) 안 파일 — 폴더 이름을 몰라도 끝 경로로 찾는다 */
async function bundleFiles(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files);
  const find = (suffix) => names.find((n) => n.endsWith(suffix));
  return {
    names,
    has: (suffix) => !!find(suffix),
    json: async (suffix) => JSON.parse(await zip.file(find(suffix)).async('string')),
    text: async (suffix) => zip.file(find(suffix)).async('string'),
    bytes: async (suffix) => zip.file(find(suffix)).async('nodebuffer'),
  };
}

test('4-1 안내 진입점: SKILL_BRIEF·/서식고치기·/매크로·format_sources 할 일이 장면 절을 가리킨다', () => {
  const scenes = Object.keys(SKILL_SCENES);
  for (const line of SKILL_BRIEF) {
    assert.doesNotMatch(line, /id='skill'\)/, `통째 안내로 보내지 않는다: ${line.slice(0, 40)}`);
    const ids = [...line.matchAll(/'skill:([a-z]+)'/g)].map((m) => m[1]);
    assert.ok(ids.length >= 1, `장면 절 하나 이상: ${line.slice(0, 40)}`);
    for (const id of ids) {
      assert.ok(scenes.includes(id), `있는 장면: ${id}`);
      assert.notEqual(skillGuide(`skill:${id}`), skillGuide('skill'), '그 장면 절은 통째와 다르다');
    }
  }
  assert.match(SKILL_BRIEF[0], /'skill:learn'/); assert.match(SKILL_BRIEF[1], /'skill:learn'/);
  assert.match(SKILL_BRIEF[2], /'skill:write'/); assert.match(SKILL_BRIEF[3], /'skill:write'/);
  const relearn = AGENCY_BUILTIN_SKILLS.find((k) => k.id === 'b:agency-relearn');
  const macro = AGENCY_BUILTIN_SKILLS.find((k) => k.id === 'b:agency-macro');
  assert.match(relearn.instructions, /id='skill:learn'/);
  assert.doesNotMatch(relearn.instructions, /id='skill'\)/);
  assert.match(skillGuide('skill:learn'), /skill_update/, '고치기 꼴은 learn 절에 있다');
  assert.match(macro.instructions, /id="skill:macro"/);
  assert.doesNotMatch(macro.instructions, /id="skill"\)/);
  assert.match(skillGuide('skill:macro'), /macros_only:true/, '매크로 꼴은 macro 절에 있다');
  const todo = formatSourcesTodo([{ name: '가', skill: 'kabc123', skill_name: '가 서식' }]);
  assert.match(todo, /read\(view='guide', id='skill:write'\)/);
  assert.doesNotMatch(todo, /id='skill'\)/);
  assert.doesNotMatch(todo, /않는다|말라|금지/, '부정 꼴 없이');
});

test('4-2 frame 할 일: 지침에 AGENCY_ADAPT_LINE 이 있으면 빼고, 없는 예전 skill 은 그대로 싣는다', () => {
  assert.equal(FRAME_TODO, `${FRAME_TODO_HEAD} ${AGENCY_ADAPT_LINE}`, 'FRAME_TODO 글은 예전 그대로');
  assert.equal(frameTodo(null), FRAME_TODO);
  assert.equal(frameTodo('## 지침\n- 개조식'), FRAME_TODO, '그 줄이 없는 예전 skill');
  const md = `## 지침\n- 개조식\n\n## 예시 자료(서버가 적음)\n- ${AGENCY_ADAPT_LINE}`;
  assert.equal(frameTodo(md), FRAME_TODO_HEAD);
  assert.equal(countOf(md + frameTodo(md), AGENCY_ADAPT_LINE), 1, '지침 + 할 일 = 한 번');
});

test('B14① skill 을 지우면 앞 판 기록(history/<id>.v*.json·.skill)도 지운다 — 다른 skill 의 기록은 그대로', async (t) => {
  setAgencySkill(true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-evalfix-del-'));
  t.after(() => { setAgencySkill(false); fs.rmSync(dir, { recursive: true, force: true }); });
  const chat = createChat({ config: { dataDir: dir, users: [ADMIN] }, service: { _metaView: () => null, canEdit: () => true, _reqView: () => ({}) } });
  const learn = (name, body) => chat.putSkillVersion(ADMIN, { name, instructions: `## 지침\n- ${body}` }, { archive: Buffer.from(`PK-${name}-${body}`), agency: { format: 'hwpx' } });
  const a1 = learn('가상 지울 서식', '첫 판'); learn('가상 지울 서식', '둘째 판'); learn('가상 지울 서식', '셋째 판');
  const b1 = learn('가상 남길 서식', '첫 판'); learn('가상 남길 서식', '둘째 판');
  const hist = path.join(dir, 'chat', 'skills', 'history');
  const mine = (id) => fs.readdirSync(hist).filter((n) => n.startsWith(`${id}.v`));
  assert.equal(mine(a1.id).length, 4, '앞 판 둘의 기록·묶음');
  assert.equal(mine(b1.id).length, 2);
  assert.deepEqual(chat.deleteSkill(ADMIN, a1.id), { deleted: a1.id });
  assert.deepEqual(mine(a1.id), [], '지운 skill 의 앞 판 기록이 남지 않는다');
  assert.equal(mine(b1.id).length, 2, '다른 skill 의 기록은 그대로');
  assert.ok(!fs.existsSync(path.join(dir, 'chat', 'skills', `${a1.id}.json`)));
});

test('B4 8MB 넘는 예시: 큰 그림을 먼저 자리 그림으로 줄이고 작은 로고·틀 그림은 남긴다', async () => {
  setAgencySkill(true);
  try {
    const doc = loadDoc(makeAgency('A').bytes);
    const big = doc._addBinary(crypto.randomBytes(9 * 1024 * 1024), { ext: 'jpg', mime: 'image/jpeg' });
    doc.header.xml = doc.header.xml.replace('</hh:borderFills>', `<hh:borderFill id="999"><hc:fillBrush><hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="${big}"/></hc:imgBrush></hc:fillBrush></hh:borderFill></hh:borderFills>`);
    const picsBefore = countOf(doc.sections.map((s) => s.xml).join(''), '<hp:pic');
    assert.ok(picsBefore >= 2, `예시의 작은 그림(로고 등) ${picsBefore}개`);
    assert.ok(saveDoc(doc).length > 8 * 1024 * 1024, '예시가 8MB 를 넘는다');
    let record = null;
    const service = { _read: (_id, fn) => fn(), _engine: (fn) => fn(), _load: () => ({ doc, meta: { title: '가상 큰 예시' } }),
      chat: { findOwnSkill: () => record, putSkillVersion: (_o, fields, pack) => { const skill = { ...fields, id: 'k1', version: (record?.skill.version || 0) + 1 }; record = { skill, archive: pack.archive }; return skill; } } };
    const out = await runSkillOp(service, 'd1', { op: { op: 'skill_save', name: '가상 큰 예시 서식', instructions: '## 지침\n- 개조식', styles: [{ name: '가상A 1수준', from: 's0/p2' }] } }, { name: '편집자', role: 'editor' });
    assert.ok(out.pictures_placeholder >= 1, `큰 그림을 자리 그림으로: ${out.pictures_placeholder}`);
    assert.equal(out.pictures_dropped, undefined, '줄인 뒤 8MB 안이면 그림을 빼지 않는다');
    const files = await bundleFiles(record.archive);
    const example = loadDoc(await files.bytes('agency/example.hwpx'));
    assert.equal(countOf(example.sections.map((s) => s.xml).join(''), '<hp:pic'), picsBefore, '작은 그림 개체가 모두 남는다');
    assert.ok(out.example_bytes <= 8 * 1024 * 1024);
  } finally { setAgencySkill(false); }
});

test('B3 같은 이름 skill_save: 다른 자료면 묶음 내용을 옮기지 않고(매크로·판 사슬은 그대로), 같은 자료면 이어받는다 · 매크로만 표시 · 이어받은 고정 표 rows', { timeout: 300000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'agencyEvalFixB3' });
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const A = srv.api('a');
  const attach = (docId, name, bytes) => A(`/api/docs/${docId}/attachments`, { method: 'POST', body: Buffer.from(bytes), headers: { 'x-file-name': name } });
  const exportOf = async (id) => bundleFiles((await A.res(`/api/chat/skills/${id}/export`)).data);
  const listed = async (id) => (await A('/api/chat/skills')).skills.find((k) => k.id === id);
  // [2026-12-15] skill_save 는 늘 새 skill — 같은 이름으로 다시 내 판을 올리는 것은 그 skill 을 만든 요청 안에서만. 그래서 이 시험의 저장은 모두 예시 A 문서의 한 /서식학습 요청 안에서 한다
  let rid = null;
  const saveOk = async (docId, op) => {
    const r = await m.edit(docId, [op], { rid, attempt: 1 });
    assert.deepEqual(r.failed || [], [], JSON.stringify(r.failed || r));
    return r.skills[0];
  };
  const NAME = '가상 평가 서식';
  const docA = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
  const extra = await attach(docA.id, 'example-c.hwpx', makeAgency('C').bytes);
  const attB0 = await attach(docA.id, 'example-b0.hwpx', makeAgency('B').bytes);   // '다른 자료' = 같은 요청 안의 다른 첨부
  rid = (await A(`/api/docs/${docA.id}/chat/send`, { method: 'POST', body: { text: `이 문서로 기관 서식 skill 을 만들어 줘 — ${NAME}`, mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } })).thread.turns.at(-1).rid;
  await m.task(docA.id, rid);

  const hist = path.join(srv.dataDir, 'chat', 'skills', 'history');
  let k1;
  await t.test('판 1 저장(모든 칸)', async () => {
    // 판 1: 예시 A + 함께 배운 예시 C · 예시 요청 · 표 꼴(고정·자료) · 그림 · 뼈대 · 문장 본보기 · 안내 문구 · 남은 틀 글 설정 · 설명 · 매크로 단추
    const s1 = await saveOk(docA.id, { op: 'skill_save', name: NAME, instructions: '## 톤앤매너\n- 개조식', description: '가상 A 자료 설명',
      styles: [{ name: '가상A 1수준', from: 's0/p2' }], examples: [extra.aid], prompts: [{ label: '1쪽', text: '가상 사업 1쪽 보고서를 써 줘' }],
      tables: [{ name: '제목 상자', from: 's0/p1', kind: 'fixed' }, { name: '자료 표', from: 's0/p13' }], images: [{ name: '로고', from: 's0/p1' }],
      skeletons: [{ name: '머리 상자', from: 's0/p1', use: '문서 맨 앞' }], sentences: [{ role: '본문', at: ['s0/p3'] }],
      guide_phrases: ['가상 안내 문구'], leftover: { check: false }, macros: [{ kind: 'fit_table', name: '한 줄 맞춤' }] });
    k1 = s1.skill;
    assert.equal(k1.version, 1);
    const b1 = await exportOf(k1.id); const m1 = await b1.json('agency/manifest.json');
    assert.equal(m1.examples.length, 2); assert.ok(b1.has('agency/example-2.hwpx'));
    assert.equal(m1.prompts.length, 1); assert.equal(m1.tables.length, 2); assert.ok(m1.images.length >= 1); assert.equal(m1.skeletons.length, 1);
    assert.equal(m1.sentences.length, 1); assert.deepEqual(m1.guide_phrases, ['가상 안내 문구']); assert.deepEqual(m1.leftover, { check: false });
    assert.equal((await listed(k1.id)).description, '가상 A 자료 설명');
    assert.ok(s1.macros.some((x) => x.name === '한 줄 맞춤'));
  });
  await t.test('같은 이름 · 다른 자료: 묶음 내용을 옮기지 않고 매크로·판 사슬은 그대로, 같은 자료면 이어받는다', async () => {
    // 판 2: 같은 이름, 다른 자료(가상 B 문서) — 묶음 내용은 옮기지 않는다, 매크로 단추·판 사슬은 그대로(STALE_SKILL 없음)
    const s2 = await saveOk(docA.id, { op: 'skill_save', name: NAME, instructions: '## 톤앤매너\n- 서술식', styles: [{ name: '가상B 제목', from: 's0/p2' }], source: attB0.aid });
    assert.equal(s2.skill.id, k1.id, '같은 이름 = 같은 skill');
    assert.equal(s2.skill.version, 2, '판이 오른다');
    const b2 = await exportOf(k1.id); const m2 = await b2.json('agency/manifest.json');
    assert.equal(m2.examples.length, 1, '앞 판의 함께 배운 예시를 싣지 않는다');
    assert.ok(!b2.has('agency/example-2.hwpx'));
    assert.deepEqual(m2.prompts, []); assert.deepEqual(m2.tables, []); assert.deepEqual(m2.images, []); assert.deepEqual(m2.skeletons, []);
    assert.equal(m2.sentences, undefined); assert.equal(m2.guide_phrases, undefined); assert.equal(m2.leftover, undefined);
    assert.ok(!(await listed(k1.id)).description, '앞 판 설명을 옮기지 않는다');
    assert.equal(m2.source.attachment, attB0.aid);
    assert.ok(s2.macros.some((x) => x.name === '한 줄 맞춤'), '매크로 단추는 이어 쌓는다');
    assert.ok((s2.notes || []).some((n) => /앞 판\(판 1\)과 학습 자료가 달라/.test(n) && /예시 요청 1개/.test(n) && /표 꼴 2개/.test(n)), JSON.stringify(s2.notes));
    const md2 = await b2.text('SKILL.md');
    assert.doesNotMatch(md2, /제목 상자|머리 상자|가상 안내 문구/);
    // 4-2: 실제 저장된 SKILL.md(자동 절)에 그 줄이 한 번 있고, 그 지침과 함께 나가는 frame 할 일은 그 줄을 빼 요청 하나에 한 번
    assert.equal(countOf(md2, AGENCY_ADAPT_LINE), 1);
    assert.equal(countOf(md2 + frameTodo(md2), AGENCY_ADAPT_LINE), 1);
    assert.ok(fs.existsSync(path.join(hist, `${k1.id}.v1.json`)) && fs.existsSync(path.join(hist, `${k1.id}.v1.skill`)), '앞 판은 기록에 남는다');

    // 판 3·4: 같은 자료(가상 B 그대로)로 다시 저장하면 예전처럼 이어받는다
    await saveOk(docA.id, { op: 'skill_save', name: NAME, instructions: '## 톤앤매너\n- 서술식', styles: [{ name: '가상B 제목', from: 's0/p2' }], source: attB0.aid, prompts: [{ label: '2쪽', text: '가상 사업 2쪽 계획을 써 줘' }], description: '가상 B 자료 설명' });
    const s4 = await saveOk(docA.id, { op: 'skill_save', name: NAME, instructions: '## 톤앤매너\n- 서술식', styles: [{ name: '가상B 제목', from: 's0/p2' }], source: attB0.aid });
    assert.equal(s4.skill.version, 4);
    const m4 = await (await exportOf(k1.id)).json('agency/manifest.json');
    assert.deepEqual(m4.prompts.map((p) => p.label), ['2쪽'], '같은 자료는 이어받는다');
    assert.equal((await listed(k1.id)).description, '가상 B 자료 설명');
    assert.ok(!(s4.notes || []).some((n) => /학습 자료가 달라/.test(n)));
    assert.equal(s2.fixable_notes, s4.fixable_notes, '옮기지 않은 항목 알림은 고칠 수 있는 알림 수(끝맺음 미룸)에 세지 않는다 — 같은 예시·같은 인자의 판 4 와 같은 수');
  });
  await t.test('매크로만 든 묶음 위 같은 이름 일반 skill_save: 저장 표시와 문서 틀이 같은 판단', async () => {
    // 매크로만 든 묶음 위에 같은 이름의 일반 skill_save: 저장 표시와 문서 틀이 같은 판단(일반 묶음 → 문서 틀이 있다)
    const NAME3 = '가상 매크로 묶음';
    const mo = await saveOk(docA.id, { op: 'skill_save', name: NAME3, macros_only: true, tables: [{ name: '자료 표', from: 's0/p13' }] });
    assert.equal(mo.macros_only, true);
    assert.equal((await listed(mo.skill.id)).macrosOnly, true);
    const normal = await saveOk(docA.id, { op: 'skill_save', name: NAME3, instructions: '## 톤앤매너\n- 개조식', styles: [{ name: '가상A 1수준', from: 's0/p2' }] });
    assert.equal(normal.skill.id, mo.skill.id);
    assert.equal(normal.macros_only, undefined);
    assert.ok(normal.frame?.regions >= 1, '일반 묶음이면 문서 틀을 만든다');
    assert.ok((await exportOf(mo.skill.id)).has('agency/frame.json'));
    assert.ok(!(await listed(mo.skill.id)).macrosOnly);
  });
  await t.test('이어받은 고정 표 rows 는 앞 판 값(새 예시의 같은 주소를 읽지 않는다)', async () => {
    // 이어받은 고정 표의 rows: skill_update 가 다른 자료(가상 B 첨부)로 스타일을 다시 배워도 rows 는 앞 판(가상 A 의 그 표) 값
    const NAME2 = '가상 고정 표 서식';
    const f1 = await saveOk(docA.id, { op: 'skill_save', name: NAME2, instructions: '## 톤앤매너\n- 개조식', styles: [{ name: '가상A 1수준', from: 's0/p2' }], tables: [{ name: '제목 상자', from: 's0/p1', kind: 'fixed' }] });
    const t1 = (await (await exportOf(f1.skill.id)).json('agency/manifest.json')).tables.find((x) => x.name === '제목 상자');
    assert.equal(t1?.kind, 'fixed'); assert.match(t1.rows, /가상기관 A 주간 업무 보고/);
    const attB = await attach(docA.id, 'example-b.hwpx', makeAgency('B').bytes);
    const f2 = await m.edit(docA.id, [{ op: 'skill_update', skill: f1.skill.id, styles: [{ name: '가상A 1수준', from: 's0/p2' }], source: attB.aid }], { rid, attempt: 1 });
    assert.deepEqual(f2.failed || [], [], JSON.stringify(f2.failed || f2));
    const t2 = (await (await exportOf(f1.skill.id)).json('agency/manifest.json')).tables.find((x) => x.name === '제목 상자');
    assert.equal(t2.rows, t1.rows, '새 예시의 같은 주소(다른 표)를 읽지 않는다');
    assert.doesNotMatch(t2.rows, /가상기관 B/);
  });
  await t.test('B14① 서버 길: DELETE 뒤 앞 판 기록이 남지 않는다', async () => {
    // B14①(서버 길): DELETE 뒤 앞 판 기록이 남지 않는다
    assert.ok(fs.readdirSync(hist).some((n) => n.startsWith(`${k1.id}.v`)));
    await A(`/api/chat/skills/${k1.id}`, { method: 'DELETE' });
    assert.deepEqual(fs.readdirSync(hist).filter((n) => n.startsWith(`${k1.id}.v`)), []);
  });
});
