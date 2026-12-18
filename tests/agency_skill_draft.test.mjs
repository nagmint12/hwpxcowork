// 기관 서식 학습 초안 read(view='skill_draft') — 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.4-2(2026-12-10).
// 서버가 예시에서 센 초안(engine/agency/draft.js · server/agency-draft.js)이 그대로 낼 수 있는 skill_save 인자인지, /서식학습이 두 걸음(초안 → 고쳐 저장)인지 본다.
// 예시는 시험이 메모리에서 만든 가상 기관 문서(tests/helpers/agency-fixtures.mjs)와 지어낸 글뿐이다. 임시 서버(빈 포트·임시 data)만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, root, fixture } from './helpers/server.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { docBytesSync } from '../engine/toc.js';
import { skillDraft, leadMark } from '../engine/agency/draft.js';
import { SkillSaveSchema } from '../server/agency-skill.js';
import { AGENCY_BUILTIN_SKILLS } from '../server/chat-skills.js';
import { leftoverFinder, resetLeftoverFinder, DRAFT_NEXT } from '../server/agency-draft.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (r) => { assert.ok(!r.isError, textOf(r)); return JSON.parse((r.content || []).find((c) => c.type === 'text').text); };

test('초안: 가상 기관 셋 — 역할 이름(글머리·수준·제목·참고)·뼈대·표 꼴·작성 관례 근거, 그대로 skill_save 꼴', () => {
  // 2026-12-14 이름의 수준 번호 = 문서 틀의 수준(engine/agency/frame.js paragraphLevels): 맨 위 글머리(□·■·1.)는 영역의 제목이라 0수준, 그 아래가 1·2수준
  // (전에는 글머리 꼴의 차례 번호 1·2·3수준 — 꼴이 많은 문서에서 '27수준' 같은 이름이 나와 틀의 수준과 뜻이 엇갈렸다)
  const want = {
    A: { '0수준': 's0/p2', '1수준': 's0/p3', '2수준': 's0/p4', 참고: 's0/p5' },
    B: { 제목: 's0/p2', '0수준': 's0/p4', '1수준': 's0/p5', '2수준': 's0/p6', 주석: 's0/p7' },
    C: { 제목: 's0/p1', '0수준': 's0/p4', '1수준': 's0/p5', '2수준': 's0/p6', 참고: 's0/p7' },
  };
  for (const id of ['A', 'B', 'C']) {
    const doc = loadDoc(makeAgency(id).bytes);
    const { skill_save: s, candidates: c, notes } = skillDraft(doc, { label: `가상${id}.hwpx` });
    assert.equal(SkillSaveSchema.safeParse(s).success, true, `${id}: ${JSON.stringify(SkillSaveSchema.safeParse(s).error?.issues)}`);
    assert.equal(s.name, `가상${id} 서식`);
    const roleAt = Object.fromEntries(c.roles.filter((r) => r.area === 'body').map((r) => [r.role, r.from]));
    for (const [role, at] of Object.entries(want[id])) assert.equal(roleAt[role], at, `${id} ${role}: ${JSON.stringify(roleAt)}`);
    assert.ok(s.styles.some((x) => x.name === `가상${id} 표 머리`), '표 머리 칸 역할');
    assert.ok(s.tables.some((t) => t.kind === 'grid' && t.header_rows === 1), `${id} 자료 표 꼴: ${JSON.stringify(s.tables)}`);
    assert.ok(s.writing_roles.every((w) => w.samples[0].at.length >= 2), '작성 관례 근거는 같은 꼴 문단 둘 이상');
    assert.ok(c.roles.every((r) => r.why && r.paragraphs >= 1), '후보마다 근거');
    // 예시 글(내용)은 skill_save 인자에 옮기지 않는다 — 글 앞머리(sample)는 후보 목록(읽기 보기)에만
    const { instructions, ...args } = s;
    for (const r of c.roles) if (r.sample.length > 6) { assert.ok(!JSON.stringify(args).includes(r.sample), `${id}: 인자에 예시 글 「${r.sample}」`); assert.ok(!instructions.includes(r.sample)); }
    assert.match(instructions, /## 톤앤매너[\s\S]*## 역할과 스타일[\s\S]*## 쓰는 절차/);
    assert.deepEqual(notes.length, 1, '남은 틀 글 판정이 없으면 알린다');
  }
  // 글머리·로고 머리: A 는 글로 친 □○- 와 로고가 든 제목 상자(뼈대), B 는 자동 글머리
  const a = skillDraft(loadDoc(makeAgency('A').bytes));
  assert.deepEqual(a.candidates.roles.filter((r) => /수준$/.test(r.role)).map((r) => r.mark), ['□', '○', '-']);
  assert.match(a.skill_save.instructions, /글 앞에 '□' 를 쳐서 쓴다/);
  assert.deepEqual(a.skill_save.skeletons.map((k) => [k.name, k.from, k.to]), [['머리 상자', 's0/p0', 's0/p1']]);
  const b = skillDraft(loadDoc(makeAgency('B').bytes));
  assert.deepEqual(b.candidates.roles.filter((r) => /수준$/.test(r.role)).map((r) => r.heading?.char), ['■', '●', '-']);
  assert.match(b.skill_save.instructions, /자동 글머리 '■'\(글에는 기호 없이 내용만\)/);
  assert.deepEqual(['□ 가', '1. 가', '가. 나', '1) 다', '(1) 라', '※ 참', '본문', '(괄호'].map(leadMark), ['□', '1.', '가.', '1)', '(1)', '※', null, null]);
});

test('초안: 쓰기 가능한 누름틀은 칸 자리(style_profile.form_fields 와 같은 주소·이름 — 이름이 겹치면 번호)', () => {
  const doc = loadDoc(fs.readFileSync(fixture('field_fill_seed.hwpx')));
  const { skill_save: s, notes } = skillDraft(doc, {});
  assert.ok(notes.some((n) => /styles 는 비어 있습니다/.test(n)), '칸 자리 문단만 든 양식 — 역할은 없어도 칸 자리 초안');
  assert.deepEqual(s.slots, [{ name: '신청인', at: 's0/p0#c2' }, { name: '소속', at: 's0/p1#c0' }, { name: '날짜', at: 's0/p2#c0' }, { name: '날짜 2', at: 's0/p2#c1' }]);
  assert.equal(SkillSaveSchema.safeParse(s).success, true);
});

const blankDoc = () => HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
async function docOf(lines) {
  const doc = await blankDoc();
  lines.forEach((t, i) => doc.insertParagraphAfter(0, i, t, { author: '시험' }));
  doc.acceptAll();
  return doc;
}
// engine/agency/leftover.js 의 실제 출력 꼴(서식 점검 C 레인 — 2026-12-10 그 모듈에 아래 글을 넣어 본 값): 개조식 '…작성함·입력함·표시함' 문장 전체를 '작성 안내 문장'으로,
// 괄호 안 서식 지정만 '(16pt)' 로, 자리 표시는 '○○○' 로 낸다. 이 트리에 그 모듈이 있으면 실제 모듈도 같은 시험을 거친다(아래 realLeftovers)
function likeLeftover(paras) {
  const out = [];
  for (const p of paras) {
    for (const m of p.text.matchAll(/○○○/g)) out.push({ ref: p.ref, kind: 'placeholder', match: m[0], index: m.index, why: '자리 표시 ○○' });
    for (const m of p.text.matchAll(/\([^()]*(?:pt|굵게)[^()]*\)/g)) out.push({ ref: p.ref, kind: 'guide', match: m[0], index: m.index, why: '괄호 안 서식 지정' });
    if (/(?:작성|입력|표시|기재)함?$/.test(p.text) && !/\(/.test(p.text.slice(-6))) out.push({ ref: p.ref, kind: 'guide', match: p.text, index: 0, why: '작성 안내 문장' });
  }
  return out;
}
const realLeftovers = fs.existsSync(path.join(root, 'engine', 'agency', 'leftover.js')) ? (await import('../engine/agency/leftover.js')).findLeftovers : null;
const finders = [['실제 꼴 흉내', likeLeftover], ...(realLeftovers ? [['engine/agency/leftover.js', realLeftovers]] : [])];

test('초안: 안내 문구는 짧은 서식 지정만 skill_save 에 — 개조식 본문 문장(…작성함)·사람 이름은 인자·지침에 싣지 않는다(검토 1)', async () => {
  const lines = ['가상 기관 결과 보고', '□ 추진 경과', '○ 가상 주무관 김가상(010-0000-0000)이 결과 보고서를 작성함', '○ 민원인 이가상 씨의 주소를 시스템에 입력함', '○ 예산 집행 현황을 표시함',
    '○ 다음 달 계획 수립 예정', '(16pt, 굵게)', '제목은 가운데 (16pt)', '세부 내용은 별지에 기재', '○○○', '담당: ○○○ 주무관', '첫째 문단은 지어낸 글이다.', '둘째 문단도 지어낸 글이다.'];
  const refOf = (t) => `s0/p${lines.indexOf(t) + 1}`;
  for (const [tag, findLeftovers] of finders) {
    const doc = await docOf(lines);
    const { skill_save: s, candidates: c, notes } = skillDraft(doc, { label: '김가상_결과보고.hwpx', findLeftovers });
    assert.equal(SkillSaveSchema.safeParse(s).success, true, `${tag}: ${JSON.stringify(SkillSaveSchema.safeParse(s).error?.issues)}`);
    assert.deepEqual(s.guide_phrases, ['(16pt, 굵게)', '(16pt)'], `${tag}: 괄호 안 서식 지정만`);
    const text = JSON.stringify(s);
    for (const leak of ['작성함', '입력함', '표시함', '김가상(', '이가상', '010-', '별지에 기재', '제목은 가운데']) assert.ok(!text.includes(leak), `${tag}: skill_save 에 「${leak}」`);
    assert.doesNotMatch(s.instructions, /## 양식의 작성 안내/, '안내 절은 저장할 때 서버가 manifest 값에서 적는다');
    assert.ok(c.guide_texts.some((g) => /작성함$/.test(g.text) && !g.phrase), `${tag}: 문장 꼴 안내 후보는 읽기 보기(candidates)에만`);
    // 그 지정만으로 된 문단만 역할·근거에서 뺀다 — '…작성함' 본문 문단·'제목은 가운데 (16pt)' 는 근거에 남는다
    const writing = (s.writing_roles || []).flatMap((w) => w.samples[0].at);
    assert.ok(!writing.includes(refOf('(16pt, 굵게)')) && !writing.includes(refOf('○○○')), `${tag}: 지정만 든 문단·칸 자리 문단은 근거에서 뺀다`);
    assert.ok(writing.includes(refOf('○ 예산 집행 현황을 표시함')), `${tag}: 안내로 판정된 본문 문장 문단은 근거에 남는다 ${JSON.stringify(writing)}`);
    assert.deepEqual(s.slots, [{ name: '자리', at: refOf('○○○') }], '문단 전체가 자리 표시면 칸 자리');
    assert.ok(c.slots.some((x) => x.at === refOf('담당: ○○○ 주무관') && x.partial), '문장 속 자리 표시는 후보 목록에만(partial)');
    assert.equal(s.name, '김가상 결과보고 서식', '이름 후보 = 문서 이름의 짧은 제목(사람 이름 가리기는 서버 maskText·AI 몫 — next 안내)');
    assert.deepEqual(notes, []);
  }
});

test('초안: 스타일 접두어는 skill 이름에서 · 이름이 없으면 기관 서식 · 짧은 제목(검토 2)', async () => {
  const doc = await docOf(['가상 보고', '지어낸 본문 하나입니다.', '지어낸 본문 둘입니다.']);
  const named = skillDraft(doc, { name: '가상 보고 서식' }).skill_save;
  assert.ok(named.styles.every((x) => x.name.startsWith('가상 보고 ')), JSON.stringify(named.styles));
  const plain = skillDraft(doc, {}).skill_save;
  assert.equal(plain.name, '기관 서식');
  assert.ok(plain.styles.every((x) => x.name.startsWith('기관 ')));
  assert.equal(skillDraft(doc, { label: '2026.12.01 가상 기관 업무 보고(최종).hwpx' }).skill_save.name, '가상 기관 업무 보고 서식', '날짜·괄호 꼬리를 걷는다');
});

test('초안: 걸러 낸 문단은 꼴 셈에도 넣지 않는다 · 꼴이 많아도 표 칸·캡션 역할 · 쓰인 수 적은 꼴은 후보에만(검토 3·4)', async () => {
  const doc = await docOf(['(16pt)', '(16pt)', '(16pt)', '지어낸 본문 하나입니다.', '지어낸 본문 둘입니다.']);
  const { candidates: c } = skillDraft(doc, { findLeftovers: likeLeftover });
  assert.deepEqual(c.roles.map((r) => [r.role, r.count]), [['본문', 2]], '안내 문단 셋은 본문 꼴의 문단 수에 들지 않는다');
  // [2026-12-13] 줄 간격만 다른 문단 20개는 한 역할의 변형이다(눈에 보이는 꼴 — 글머리·앞 공백·글꼴·크기·굵기·정렬 — 이 같으면 한 묶음: 손으로 서식을 준 문서의 역할이 흩어지지 않게)
  const same = await blankDoc();
  for (let i = 0; i < 20; i++) same.insertParagraphAfter(0, i, `지어낸 본문 ${i}번 문단입니다.`, { author: '시험' });
  same.acceptAll();
  for (let i = 0; i < 20; i++) same.formatRange(`s0/p${i + 1}`, { start: 0, end: same.inspectFormatting(`s0/p${i + 1}`).length, paragraph: { lineSpacing: { type: 'PERCENT', value: 120 + i * 5 } } });
  assert.deepEqual(skillDraft(same, {}).candidates.roles.map((r) => [r.role, r.count, r.in_skill]), [['본문', 20, true]], '줄 간격만 다른 꼴은 한 역할');
  // 글자 크기가 다른 본문 꼴 45개 + 캡션 달린 표
  const many = await blankDoc();
  for (let i = 0; i < 45; i++) many.insertParagraphAfter(0, i, `지어낸 본문 ${i}번 문단입니다.`, { author: '시험' });
  many.insertTableAfter(0, 45, { rows: [['가', '나'], ['다', '라'], ['마', '바']], caption: '가상 표' }, { author: '시험' });
  many.acceptAll();
  for (let i = 0; i < 45; i++) many.formatRange(`s0/p${i + 1}`, { start: 0, end: many.inspectFormatting(`s0/p${i + 1}`).length, char: { sizePt: 8 + i * 0.5 } });
  const { skill_save: s, candidates: mc, notes } = skillDraft(many, {});
  assert.ok(s.styles.length <= 40);
  assert.ok(mc.roles.some((r) => r.role === '표 본문' && r.in_skill) && mc.roles.some((r) => r.role === '캡션' && r.in_skill), JSON.stringify(mc.roles.map((r) => [r.role, r.area, r.in_skill])));
  assert.ok(mc.roles.some((r) => !r.in_skill), '넘친 꼴은 후보 목록에만');
  assert.ok(notes.some((n) => /후보 목록에만/.test(n)));
  assert.equal(SkillSaveSchema.safeParse(s).success, true);
});

test('초안: 표지는 첫 구역이 짧을 때만 · 표만 든 문서는 머리 상자가 아니라 표 꼴 · 역할이 없으면 skill_save 없음(검토 5·9)', async () => {
  const twoSections = async (n) => {
    const d = await docOf(Array.from({ length: n }, (_, i) => `표지 글 ${i}`));
    const b = await docOf(['지어낸 본문 하나입니다.', '지어낸 본문 둘입니다.']);
    d.rebuildSections([d.sections[0], new Section(b.sections[0].xml, 1)]);
    return d;
  };
  assert.deepEqual(skillDraft(await twoSections(3), {}).skill_save.skeletons?.map((k) => k.name), ['표지']);
  assert.equal(skillDraft(await twoSections(20), {}).skill_save.skeletons, undefined, '글 문단이 많은 첫 구역은 표지가 아니다');
  const tableOnly = await blankDoc();
  tableOnly.insertTableAfter(0, 0, { rows: [['항목', '값'], ['가', '지어낸 값'], ['나', '지어낸 값']], caption: '' }, { author: '시험' });
  tableOnly.acceptAll();
  const t = skillDraft(tableOnly, {}).skill_save;
  assert.equal(t.skeletons, undefined, '표만 든 문서를 머리 상자로 덮지 않는다');
  assert.equal(t.tables?.length, 1);
  const empty = skillDraft(await blankDoc(), {});
  assert.equal(empty.skill_save, null);
  assert.ok(empty.notes.some((n) => /역할\)을 찾지 못해/.test(n)));
});

test('초안: 같은 꼴 표가 되풀이되면 칸 자리는 첫 표 것만(되풀이 수는 notes · 검토 10)', async () => {
  const doc = await docOf(['가상 신청서']);
  for (let i = 0; i < 4; i++) doc.insertTableAfter(0, 1 + i, { rows: [['성명', '○○○'], ['소속', '○○○']], caption: '' }, { author: '시험' });
  doc.acceptAll();
  const { skill_save: s, notes } = skillDraft(doc, { findLeftovers: likeLeftover });
  assert.deepEqual(s.slots.map((x) => x.name), ['성명', '소속'], '이름은 같은 줄 왼쪽 칸의 머리 글');
  assert.ok(notes.some((n) => /같은 꼴 표가 4개/.test(n)), JSON.stringify(notes));
});

test('/서식학습은 두 걸음(초안 읽기 → 고쳐 skill_save) · 남은 틀 글 모듈 받을 자리(없을 때만 null — 다른 오류는 기억하지 않음)', async () => {
  const learn = AGENCY_BUILTIN_SKILLS.find((k) => k.id === 'b:agency-learn').instructions;
  assert.match(learn, /두 걸음: ① read\(view="skill_draft"\)[^\n]*② 그 인자를 고쳐 edit 의 skill_save 하나로 낸다/);
  assert.match(learn, /스타일 이름의 접두어·칸 자리 이름/);
  assert.match(learn, /역할·작성 관례 근거에서 뺐고\(예시 사본에는 남는다\)/);
  assert.match(DRAFT_NEXT, /스타일 이름의 접두어와 칸 자리 이름/);
  resetLeftoverFinder();
  const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
  try {
    assert.equal(await leftoverFinder(async () => { throw new SyntaxError('가상 오류'); }), null);
    assert.equal(warned, 1, '모듈 안 오류는 기록한다');
    assert.equal(typeof await leftoverFinder(async () => ({ findLeftovers: () => [] })), 'function', '다음 호출에 다시 읽는다');
    resetLeftoverFinder();
    assert.equal(await leftoverFinder(async () => { throw Object.assign(new Error("Cannot find module 'x/engine/agency/leftover.js'"), { code: 'ERR_MODULE_NOT_FOUND' }); }), null);
    assert.equal(await leftoverFinder(async () => ({ findLeftovers: () => [] })), null, '모듈이 없으면 기억한다');
  } finally { console.warn = warn; resetLeftoverFinder(); }
  const f = await leftoverFinder();
  const has = fs.existsSync(path.join(root, 'engine', 'agency', 'leftover.js'));
  assert.equal(typeof f === 'function', has, has ? 'leftover.js 가 있으면 findLeftovers 를 쓴다' : '없으면 null(칸 자리는 누름틀만)');
});

test('임시 서버: /서식학습 → read(view=skill_draft) → 초안을 고쳐 skill_save → 묶음(SKILL.md·manifest guide_phrases) · 변경 추적 문서 · 첨부 예시(HWPX·HWP)', { timeout: 240000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  let client;
  try {
    const A = srv.api('a');
    // 변경 추적이 남은 예시: 머리 상자 뒤 첫 글 문단(s0/p2)을 추적 삭제 — skill_save 는 수락한 사본에서 주소를 푼다(server/agency-skill.js exampleDoc)
    const tracked = loadDoc(makeAgency('A').bytes);
    tracked.deleteTracked('s0/p2', 0, tracked.inspectFormatting('s0/p2').length, { author: '검토자' });
    tracked.deleteBreakAfter('s0/p2', { author: '검토자' });
    assert.ok(tracked.changes().length, '추적 변경이 남은 예시');
    const accepted = loadDoc(docBytesSync(tracked)); accepted.acceptAll();
    const d1 = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(tracked), '가상A 예시.hwpx');
    client = new Client({ name: 'agency-draft', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp?v=3`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    const readTool = (await client.listTools()).tools.find((t) => t.name === 'read');
    assert.ok(JSON.stringify(readTool.inputSchema).includes('skill_draft'), 'read 의 view 에 skill_draft');
    const s1 = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text: '이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: 가상A 서식', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid = s1.thread.turns.at(-1).rid;
    assert.match(JSON.stringify(json(await call('task', { doc_id: d1.id, request_id: rid }))), /skill_draft/, '학습 지침이 초안 읽기를 안내한다');
    const draft = json(await call('read', { doc_id: d1.id, view: 'skill_draft' }));
    assert.equal(draft.source.format, 'hwpx');
    assert.equal(draft.skill_save.name, '가상A 예시 서식', '이름 후보 = 문서 이름');
    assert.match(draft.next, /edit \{op:'skill_save'/);
    assert.ok(draft.candidates.roles.length >= 4 && draft.candidates.object_conventions, JSON.stringify(draft.candidates).slice(0, 400));
    // 주소는 수락한 사본의 것 — 추적 삭제 문단 뒤 역할·근거가 밀리지 않는다
    const local = skillDraft(accepted, { label: '가상A 예시.hwpx' }).skill_save;
    assert.deepEqual(draft.skill_save.styles, local.styles, '수락한 사본에서 센 주소');
    assert.deepEqual(draft.skill_save.writing_roles, local.writing_roles);
    // 두 걸음: 이름을 고치면 스타일 접두어·칸 이름도 고친다(next 안내) — 초안은 문서 이름('가상A 예시')을 접두어로 붙인다.
    // 2026-12-10 검토 2: 전에는 '가상A 예시 1수준'이 그대로 저장되는 것을 기대했다(문서 이름이 skill 을 쓰는 모든 문서의 스타일 이름에 들어갔다) — 고친 이름을 기대한다
    const rename = (x) => ({ ...x, name: x.name.replace(/^가상A 예시 /, '가상A ') });
    const op = { ...draft.skill_save, name: '가상A 서식', styles: draft.skill_save.styles.map(rename), instructions: draft.skill_save.instructions.replaceAll('가상A 예시 ', '가상A '), guide_phrases: ['(16pt)'] };
    const saved = json(await call('edit', { doc_id: d1.id, request_id: rid, expected_attempt: 1, ops: [op], done: '가상A 서식 skill 을 저장했습니다.' }));
    assert.ok(!saved.failed?.length, JSON.stringify(saved));
    assert.equal(saved.completed, true, JSON.stringify(saved).slice(0, 600));
    const mine = (await A('/api/chat/skills')).skills.find((k) => k.name === '가상A 서식');
    const zip = await JSZip.loadAsync(Buffer.from((await A.res(`/api/chat/skills/${mine.id}/export`)).data));
    const file = (n) => zip.file(Object.keys(zip.files).find((k) => k.endsWith(n))).async('string');
    const md = await file('SKILL.md');
    const first = local.styles.find((x) => x.name.endsWith(' 1수준')).from;
    assert.match(md, new RegExp(`「가상A 1수준」 ← ${first.replace('/', '\\/')}`), '고친 스타일 이름 · 수락한 사본 주소');
    assert.doesNotMatch(md, /가상A 예시 1수준/);
    assert.match(md, /## 역할과 스타일[\s\S]*글 앞에 '□' 를 쳐서 쓴다/);
    assert.match(md, /「머리 상자」/);
    assert.match(md, /## 양식의 작성 안내\n[^\n]*\n {2}- 「\(16pt\)」/, '안내 절은 manifest 값에서 서버가 적는다');
    const mf = JSON.parse(await file('agency/manifest.json'));
    assert.deepEqual(mf.guide_phrases, ['(16pt)'], '안내 문구는 묶음 manifest 에 남는다(서식 점검이 읽는다)');
    assert.ok(mf.writing_roles?.length >= 3, '작성 관례 근거가 그대로 저장된다');
    // skill_update: 안내 문구를 바꾸면 SKILL.md 의 절도 바뀐다 · 무관한 고치기는 앞 판 문구를 이어받는다
    const s2 = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text: '「가상A 서식」 안내 문구를 고쳐 줘', mode: 'edit', route: 'queue', skills: ['b:agency-relearn'] } });
    const rid2 = s2.thread.turns.at(-1).rid;
    json(await call('task', { doc_id: d1.id, request_id: rid2 }));
    const up = json(await call('edit', { doc_id: d1.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'skill_update', skill: mine.id, guide_phrases: ['(10pt, 굵게)'] }], done: '안내 문구를 고쳤습니다.' }));
    assert.ok(!up.failed?.length, JSON.stringify(up));
    const exportMd = async () => {
      const k = (await A('/api/chat/skills')).skills.find((x) => x.name === '가상A 서식');
      const z = await JSZip.loadAsync(Buffer.from((await A.res(`/api/chat/skills/${k.id}/export`)).data));
      const f = (n) => z.file(Object.keys(z.files).find((x) => x.endsWith(n))).async('string');
      return { md: await f('SKILL.md'), mf: JSON.parse(await f('agency/manifest.json')) };
    };
    let got = await exportMd();
    assert.match(got.md, /「\(10pt, 굵게\)」/); assert.doesNotMatch(got.md, /「\(16pt\)」/);
    assert.equal(got.md.split('## 양식의 작성 안내').length, 2, '절은 하나');
    const s3 = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text: '「가상A 서식」 설명만 고쳐 줘', mode: 'edit', route: 'queue', skills: ['b:agency-relearn'] } });
    const rid3 = s3.thread.turns.at(-1).rid;
    json(await call('task', { doc_id: d1.id, request_id: rid3 }));
    const up2 = json(await call('edit', { doc_id: d1.id, request_id: rid3, expected_attempt: 1, ops: [{ op: 'skill_update', skill: mine.id, description: '가상 기관 서식' }], done: '설명을 고쳤습니다.' }));
    assert.ok(!up2.failed?.length, JSON.stringify(up2));
    got = await exportMd();
    assert.deepEqual(got.mf.guide_phrases, ['(10pt, 굵게)'], '무관한 고치기는 앞 판 문구를 이어받는다');
    assert.equal(got.md.split('## 양식의 작성 안내').length, 2);
    // 첨부 예시: 다른 문서에 HWPX 를 붙이고 id=aid
    const d2 = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), '빈 문서.hwpx');
    const attach = async (bytes, name) => {
      const att = await A(`/api/docs/${d2.id}/attachments`, { method: 'POST', body: Buffer.from(bytes), headers: { 'x-file-name': encodeURIComponent(name) } });
      return String(att.aid ?? att.attachment?.aid ?? att.attachments?.[0]?.aid);
    };
    const aid = await attach(makeAgency('B').bytes, '가상B 예시.hwpx');
    const d2draft = json(await call('read', { doc_id: d2.id, view: 'skill_draft', id: aid }));
    assert.equal(d2draft.skill_save.source, aid, '첨부 예시는 skill_save.source');
    assert.equal(d2draft.source.attachment_id, aid);
    assert.ok(d2draft.candidates.roles.some((r) => r.role === '제목'));
    // HWP 첨부: 엔진이 HWPX 로 바꾼 사본에서 초안 → 그 초안 그대로 skill_save
    // (tests/fixtures/hwp_import_min.hwp 는 글자 모양 장평이 0 인 작은 표본이라 skill_save 의 스타일 값 검사가 거절한다 — 초안까지만. 저장은 장평이 온전한 rhwp 공개 표본으로)
    const hid0 = await attach(fs.readFileSync(fixture('hwp_import_min.hwp')), '가상 예시.hwp');
    const hdraft0 = json(await call('read', { doc_id: d2.id, view: 'skill_draft', id: hid0 }));
    assert.equal(hdraft0.source.format, 'hwp');
    assert.ok(hdraft0.skill_save?.styles?.length, JSON.stringify(hdraft0.notes));
    const sample = path.join(root, 'vendor', 'rhwp', 'samples', 'hwpx', 'upstream-092', 'issue8927-base-a4.hwp');
    if (!fs.existsSync(sample)) return;   // 공개 표본이 없는 판 — HWP 초안 → 저장은 미검증
    const hid = await attach(fs.readFileSync(sample), '가상 예시 2.hwp');
    const hdraft = json(await call('read', { doc_id: d2.id, view: 'skill_draft', id: hid }));
    assert.equal(hdraft.source.format, 'hwp');
    assert.equal(hdraft.skill_save?.source, hid, JSON.stringify(hdraft.notes));
    const s4 = await A(`/api/docs/${d2.id}/chat/send`, { method: 'POST', body: { text: '첨부 HWP 를 예시로 skill 을 만들어 줘', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid4 = s4.thread.turns.at(-1).rid;
    json(await call('task', { doc_id: d2.id, request_id: rid4 }));
    const hsaved = json(await call('edit', { doc_id: d2.id, request_id: rid4, expected_attempt: 1, ops: [{ ...hdraft.skill_save, name: '가상 HWP 서식' }], done: 'HWP 예시로 skill 을 저장했습니다.' }));
    assert.ok(!hsaved.failed?.length, JSON.stringify(hsaved));
    assert.equal(hsaved.completed, true, JSON.stringify(hsaved).slice(0, 600));
  } finally {
    await client?.close().catch(() => {});
    await srv.stop();
  }
});

test('꺼짐: read 의 view 에 skill_draft 가 없다', async () => {
  setAgencySkill(false);
  try {
    const { registerTaskTools } = await import('../server/mcp2.js');
    const defs = {};
    registerTaskTools({ register: (n, d) => { defs[n] = d; }, service: {}, user: { name: 'x' }, wrap: (f) => f, text: (v) => v, actor: () => ({}), agent: () => null, sessionId: () => null });
    assert.ok(!JSON.stringify(defs.read).includes('skill_draft'));
  } finally { setAgencySkill(true); }
});
