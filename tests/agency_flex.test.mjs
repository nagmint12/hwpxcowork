import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { connectV3 } from './helpers/mcp3.mjs';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { docBytesSync } from '../engine/toc.js';
import { defineStyle, styleDefinitions, formatParagraphs } from '../engine/formatting.js';
import { leftoverKinds } from '../engine/agency/leftover.js';
import { pageParas } from '../server/mcp2/page-facts.js';
import { AGENCY_BUILTIN_SKILLS } from '../server/chat-skills.js';
import { skillGuide } from '../server/agency-skill.js';

const blank = fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url));
function example(lines, styled = null) {
  const doc = loadDoc(blank);
  doc.insertFinalParagraphsAfter(0, 0, lines);
  if (doc.changes().length) doc.acceptAll();
  // [hwpx-cowork] 2026-12-18 styled = { 스타일 이름: 문단 주소 } — 그 이름의 스타일을 만들어 입힌다(점검이 어느 판의 역할 이름을 쓰는지 보려고)
  for (const [name, ref] of Object.entries(styled || {})) {
    defineStyle(doc, { name, format: { char: { sizePt: 11 } } });
    formatParagraphs(doc, [ref], { styleId: styleDefinitions(doc).find((x) => x.name === name).id });
  }
  return Buffer.from(docBytesSync(doc));
}
// [hwpx-cowork] 2026-12-18 지정 서식의 역할 밖 글 문단(no_role) 주소 — '남은 틀 글' 갈래를 뺀 뒤(server/format-check.js) 점검이 지정 skill 을 쓰는지는 이것으로 본다
const noRoleRefs = (items) => items.filter((i) => i.kind === 'no_role').flatMap((i) => (i.text || '').match(/s\d+\/p\d+/g) || []);
async function setup(t) {
  const s = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, tutorial: { enabled: false } } });
  t.after(() => s.stop());
  const m = await connectV3(s, 'a', { agent: '가상 서식 확인', session: 'agencyFlex1' });
  t.after(() => m.close());
  const api = s.api('a');
  return { m, api, upload: (bytes, name) => uploadDoc(s.base, s.tokens.a, bytes, name + '.hwpx'),
    working: async id => loadDoc(Buffer.from((await api.res('/api/docs/' + id + '/file?kind=working')).data)) };
}

test('기관이나 장르별 목차를 강제하지 않고 관찰과 활용 제안을 구분한다', () => {
  const learn = AGENCY_BUILTIN_SKILLS.find(s => s.id === 'b:agency-learn').instructions;
  for (const msg of [learn, skillGuide('skill:learn')]) {
    assert.match(msg, /frame\.basis/);
    assert.match(msg, /observed.*suggested/);
    assert.doesNotMatch(msg, /그 ops 에서 시작해 글만 새 내용으로/);
  }
  for (const msg of [skillGuide('skill:write'), skillGuide('skill:convert')]) {
    assert.match(msg, /일반 지식/);
    assert.match(msg, /의도한 차이/);
    assert.doesNotMatch(msg, /영역의 차례는 지킨다|영역: 차례를 지킨다/);
  }
});

test('띄어 쓴 작성 안내와 자리별 예외를 구별한다', () => {
  for (const t of ['사업명을 작성할 것', '제목을 기재해 주세요.', '이름을 적어 넣을 것', '이름을 써 넣으세요', '이름을 채워 넣어 주세요', '이름을 기입 하십시오', '가운데에 표시할 것']) {
    assert.equal(leftoverKinds(t, { source: t })[0]?.kind, 'guide', t);
    assert.deepEqual(leftoverKinds(t, { source: '무관한 예시' }), []);
  }
  const line = '담당자  ○○○ / 예산 ○○○원';
  assert.deepEqual(leftoverKinds(line, { keep: ['담당자 ○○○'] }).map(h => h.index), [line.lastIndexOf('○○○')]);
  assert.deepEqual(leftoverKinds(line, { keep: ['○○○'] }), []);
  assert.deepEqual(leftoverKinds('사업명을 기재하였다.'), []);
});

test('칸 안 표·그림을 본문 문단 주소에서 뺀다. 다른 본문 개체는 남긴다', () => {
  const controls = [
    { type: 'table', secIdx: 1, paraIdx: 8, x: 10, y: 10, w: 300, h: 400 },
    { type: 'table', secIdx: 1, paraIdx: 57, x: 20, y: 20, w: 50, h: 40 },
    { type: 'image', secIdx: 1, paraIdx: 2, x: 24, y: 24, w: 10, h: 10 },
    { type: 'image', secIdx: 1, paraIdx: 10, x: 24, y: 415, w: 10, h: 10 },
  ];
  const pages = pageParas({ getPageTextLayout: () => '{}', getPageControlLayout: () => JSON.stringify({ controls }) }, 0);
  assert.deepEqual([...pages.keys()], ['1/8', '1/10']);
});

test('예시 한 개의 구조, 반복과 학습 근거가 같은 판의 웹·요청·frame에 보이고 예시에 없던 장을 작성할 수 있다', { timeout: 120000 }, async t => {
  const { m, api, upload, working } = await setup(t);
  const source = await upload(example(['논문 제목', '작성자', '학위논문 양식']), '가상대학 표지');
  const basis = { kind: 'form', observed: '표지의 제목과 작성자만 확인됨', suggested: '연구 성격에 따라 방법을 여러 장에 나누어도 됨' };
  const saved = await m.edit(source.id, [{ op: 'skill_save', name: '가상대학 학위논문', instructions: '## 양식\n표지의 제목 모양을 활용한다.',
    styles: [{ name: '가상대학 제목', from: 's0/p1' }],
    frame: { basis, regions: [{ from: 's0/p0', name: '표지', repeat: true, note: '기관과 제출자 표시' }] } }]);
  const k = saved.skills[0];
  assert.deepEqual(k.frame.basis, basis);
  const sid = k.skill.id;
  const doc = await api('/api/library/docs', { method: 'POST', body: { title: '새 연구', space: 'private' } });
  const base = '/api/docs/' + doc.id;
  await api(base + '/agency-skill', { method: 'PUT', body: { sid, version: 1 } });
  const view = await api('/api/chat/skills/' + sid + '/agency?doc=' + doc.id + '&version=1');
  assert.deepEqual(view.basis, basis);
  assert.equal(view.regions[0].repeat, true);
  assert.equal(view.regions[0].levels.some(l => l.role === '가상대학 제목'), true);
  assert.doesNotMatch(JSON.stringify(view.regions), /"(sample|flow|ops|fill|text)":/);
  const req = await api(base + '/requests', { method: 'POST', body: { kind: 'instruct', instruction: '이 서식으로 새로운 주제의 연구 개요를 써 줘', target: { scope: 'document' }, route: 'queue' } });
  const rid = req.request.rid;
  const brief = await m.task(doc.id, rid);
  assert.deepEqual(brief.frame.basis, basis);
  assert.equal(brief.frame.answer[0].repeat, true);
  const outline = await m.read(doc.id, { view: 'frame' });
  assert.deepEqual(outline.basis, basis);
  assert.equal(outline.regions[0].repeat, true);
  assert.equal(outline.regions.length, 1);
  const sections = ['탐구 주제', '연구 문제', '연구 방법', '해석의 한계와 후속 과제'];
  const ops = [...outline.setup.ops, { op: 'insert', after: 's0/p0', paragraphs: sections.map(text => ({ text, style: '가상대학 제목' })) }];
  const out = await m.edit(doc.id, ops, { rid, attempt: brief.attempt, done: '요청에 맞게 구성했습니다.' });
  assert.deepEqual(out.failed ?? [], []);
  assert.ok(out.completed);
  for (const p of (await api(base + '/proposals')).filter(x => x.status === 'pending').sort((a,b) => a.pid-b.pid)) await api(base + '/proposals/' + p.pid + '/apply', { method: 'POST', body: {} });
  const body = (await working(doc.id)).paragraphs({ nested: false }).map(p => p.text).filter(Boolean);
  assert.deepEqual(body, sections);
});

test('예시와 다른 문서에 지정한 직후에도 묶음 첨부를 만들지 않고 같은 근거로 안내한다', { timeout: 120000 }, async t => {
  const { m, api, upload } = await setup(t);
  const lines = ['사업명을 작성할 것', '사업명을 기재해 주세요', '담당자 ○○○', '예산 ○○○원'];
  const ex = await upload(example(lines), '가상 기관 사업 양식');
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '기관 사업 양식', instructions: '## 양식\n사업용 양식',
    styles: [{ name: '사업 양식 본문', from: 's0/p1' }], leftover: { keep: ['담당자 ○○○'] } }]);
  const target = await upload(example([...lines, '원문에 없는 설명을 작성할 것']), '새 사업');
  const base = '/api/docs/' + target.id;
  await api(base + '/agency-skill', { method: 'PUT', body: { sid: saved.skills[0].skill.id } });
  const before = await api(base + '/attachments');
  const check = async () => noRoleRefs((await m.read(target.id, { view: 'check' })).items);
  assert.deepEqual(await check(), ['s0/p1', 's0/p2', 's0/p3', 's0/p4', 's0/p5'], '지정 서식의 역할로 점검한다(묶음 첨부 없이)');
  assert.deepEqual(await api(base + '/attachments'), before);
  await m.read(target.id, { view: 'frame' });
  assert.deepEqual(await check(), ['s0/p1', 's0/p2', 's0/p3', 's0/p4', 's0/p5']);
});

test('최신판의 입력 칸과 부분 채우기, 여러 줄, 빈 자리 및 원본 보존', { timeout: 120000 }, async t => {
  const { m, api, upload, working } = await setup(t);
  const ex = await upload(makeAgency('A').bytes, '가상 주간 업무');
  // [2026-12-15] skill_save 는 늘 새 skill — 같은 skill 의 새 판은 skill_update(지시가 그 skill 을 가리킨 경우의 길)
  const learn = async (title, sid) => {
    const out = await m.edit(ex.id, [{ ...(sid ? { op: 'skill_update', skill: sid } : { op: 'skill_save', name: '가상 주간 업무' }), instructions: '## 가상 양식\n업무별 항목을 쓴다.',
      slots: [{ name: title, at: 's0/p2' }, { name: '일정', at: 's0/p3' }, { name: title, at: 's0/p7' }],
      styles: [{ name: '가상 주간 제목', from: 's0/p2' }] }]);
    return out.skills[0].skill.id;
  };
  const sid = await learn('제목');
  assert.equal(await learn('새 제목', sid), sid);
  const doc = await api('/api/library/docs', { method: 'POST', body: { title: '받을 문서', space: 'private' } });
  await api('/api/docs/' + doc.id + '/agency-skill', { method: 'PUT', body: { sid } });
  const route = '/api/chat/skills/' + sid;
  const query = '?doc=' + doc.id + '&version=2';
  const info = await api(route + '/agency' + query);
  assert.equal(info.version, 2);
  assert.deepEqual(info.examples[0].fields.map(f => f.name), ['새 제목', '일정']);
  assert.equal((await api.res(route + '/template?doc=' + doc.id + '&version=1', { method: 'POST', body: {} })).status, 409);
  assert.equal((await api(route + '/agency')).version, 2);
  assert.equal((await api.res(route + '/agency?version=1')).status, 409);
  const make = body => api.res(route + '/template' + query, { method: 'POST', body });
  assert.equal((await make({ example: 9 })).status, 404);
  assert.equal((await make({ fields: { '새 제목': '내 제목' } })).status, 400);
  assert.equal((await make({ fields: { 미등록: '새 값' }, partial: true })).status, 400);
  const made = await make({ fields: { '새 제목': '첫 줄 & 새 주제\n다음 줄' }, partial: true, expandParagraphs: true });
  assert.equal(made.status, 200);
  const copy = await working(made.data.doc.id);
  assert.equal(copy.text('s0/p2'), '첫 줄 & 새 주제');
  assert.equal(copy.text('s0/p3'), '다음 줄');
  assert.equal(copy.text('s0/p4'), '{{일정}}');
  assert.equal(copy.text('s0/p8'), '첫 줄 & 새 주제');
  const raw = await working((await make({ example: 1 })).data.doc.id);
  assert.equal(raw.text('s0/p2'), '{{새 제목}}');
  assert.equal(raw.text('s0/p3'), '{{일정}}');
  assert.equal((await working(ex.id)).text('s0/p2'), loadDoc(makeAgency('A').bytes).text('s0/p2'));
});

test('같은 예시는 영역·활용 근거와 자리·작성 관례를 보존하고, 새 예시는 독립적으로 분석한다', { timeout: 120000 }, async t => {
  const { m, api, upload } = await setup(t);
  const ex = await upload(makeAgency('A').bytes, '가상A 학습 자료');
  const frame = { basis: { kind: 'mixed', observed: '제목 뒤에 세부 항목이 반복됨', suggested: '항목 수는 자료에 맞게 조정' },
    regions: [{ from: 's0/p0', name: '표제부' }, { from: 's0/p2', name: '활동 내역', repeat: true, varies: true, note: '유형별로 묶어도 좋음' },
      { from: 's0/p11', name: '후속 업무', optional: true }] };
  const styles = ['제목', '설명', '상세', '참고'].map((name, i) => ({ name: '기관 ' + name, from: 's0/p' + (i + 2) }));
  const save = await m.edit(ex.id, [{ op: 'skill_save', name: '가상 보고서', instructions: '## 지침\n업무 보고에 활용', frame, styles,
    slots: [{ name: '보고 제목', at: 's0/p2' }], writing_roles: [{ name: '기관 설명', samples: [{ at: ['s0/p3'] }] }] }]);
  const sid = save.skills[0].skill.id;
  const url = '/api/chat/skills/' + sid + '/agency';
  const initial = await api(url);
  assert.deepEqual(initial.previousVersions, []);
  const change = await m.edit(ex.id, [{ op: 'skill_update', skill: sid, styles: styles.map((s, i) => i === 3 ? { ...s, name: '기관 주석' } : s) }]);
  assert.deepEqual(change.failed || [], []);
  assert.equal(change.skills[0].writing_roles[0].name, '기관 설명');
  const revised = await api(url);
  assert.equal(revised.version, 2);
  assert.deepEqual(revised.previousVersions, [1]);
  assert.deepEqual(revised.basis, frame.basis);
  assert.deepEqual(revised.examples[0].fields, initial.examples[0].fields);
  for (const [i, r] of frame.regions.entries()) {
    for (const key of Object.keys(r)) assert.equal(revised.regions[i][key], r[key], r.name + ' ' + key);
  }
  assert.equal(revised.evidence.named, 3);
  assert.ok(revised.evidence.learnedAt);
  assert.ok(revised.evidence.repeated.some(x => x.role === '기관 설명' && x.count > 1));
  const at = revised.regions[1].levels.find(x => x.role === '기관 설명').at;
  assert.equal(at, 's0/p3');
  const preview = await api.res(url + '/preview?version=2&at=' + at);
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get('cache-control'), /no-store/);
  assert.deepEqual([preview.data.at, preview.data.page, preview.data.pages], [at, 1, 1]);
  assert.equal(Buffer.from(preview.data.png, 'base64').readUInt32BE(16), 820);
  assert.equal((await api.res(url + '/preview?at=s0/p9000')).status, 400);
  assert.equal((await api.res(url + '/preview?page=2')).status, 400);
  assert.equal((await api.res(url + '/preview?example=2')).status, 404);
  assert.equal((await api.res(url + '/preview?version=1')).status, 409);
  assert.equal((await api.res(url + '/compare?previous=2')).status, 404);
  const diff = await api(url + '/compare?previous=1&version=2');
  assert.equal(diff.instructionsChanged, false);
  assert.ok(diff.changes.some(c => c.group === '역할' && c.key === '기관 주석'));
  assert.doesNotMatch(JSON.stringify([revised, diff]), /"(contentHash|archiveFile|bytes|flow|ops|sample|instructions)":/);
  const other = await upload(makeAgency('B').bytes, '가상B');
  const update = await m.edit(other.id, [{ op: 'skill_update', skill: sid, styles, writing_roles: [] }]);
  assert.deepEqual(update.failed || [], []);
  const changed = await api(url);
  assert.equal(changed.version, 3);
  assert.equal(changed.basis, null);
  assert.ok(changed.evidence.automatic > 0);
  assert.ok(changed.regions.every(r => !r.named && !r.note && !r.optional && !r.repeat));
  assert.ok(changed.evidence.fonts.length && changed.evidence.sizeRange.length === 2);
  assert.equal((await api.res(url + '/compare?previous=1&version=2')).status, 409);
  const newDiff = await api(url + '/compare?previous=1&version=3');
  assert.deepEqual([newDiff.previous, newDiff.latest], [1, 3]);
  assert.ok(newDiff.changes.some(c => c.group === '학습 메모' && c.before && !c.after));
});

test('이전 묶음이 붙은 문서도 새 요청이 오기 전에 최신 틀과 점검을 함께 사용한다', { timeout: 120000 }, async t => {
  const { m, api, upload } = await setup(t);
  const lines = ['사업명을 작성할 것', '사업명을 기재해 주세요', '담당자 ○○○', '예산 ○○○원'];
  const ex = await upload(example(lines), '학습 예시');
  const target = await upload(example(lines, { '새 자료': 's0/p3' }), '활용 문서');   // s0/p3 = 2판의 역할 스타일 이름
  const base = '/api/docs/' + target.id;
  const save = async (label, keep, sid) => {
    const res = await m.edit(ex.id, [{ ...(sid ? { op: 'skill_update', skill: sid } : { op: 'skill_save', name: '사업 양식' }), instructions: '## 안내\n' + label,
      styles: [{ name: label, from: 's0/p1' }], leftover: { keep: [keep] },
      frame: { regions: [{ from: 's0/p0', name: label }], basis: { observed: label } } }]);
    return res.skills[0].skill.id;
  };
  const sid = await save('첫 자료', lines[2]);
  const first = await m.edit(target.id, [{ op: 'skill_assign', skill: sid }]);
  const aid = first.skills[0].attachment_id;
  assert.ok(aid);
  // 1판 역할 = '첫 자료' → s0/p3('새 자료')도 역할 밖 · 2판 역할 = '새 자료' → s0/p3 은 역할(점검이 최신 판을 쓰는지)
  const check = async () => noRoleRefs((await m.read(target.id, { view: 'check' })).items).includes('s0/p3') ? '1판' : '2판';
  const frame = async () => (await m.read(target.id, { view: 'frame' })).basis.observed;
  assert.equal(await frame(), '첫 자료');
  assert.equal(await check(), '1판');
  assert.equal(await save('새 자료', lines[3], sid), sid);
  const before = await api(base + '/attachments');
  assert.equal((await api(base + '/agency-skill')).skill.version, 2);
  assert.equal(await check(), '2판');
  assert.deepEqual(await api(base + '/attachments'), before);
  const stale = await m.edit(target.id, [{ op: 'styles', import: { attachment_id: aid, resource: 'agency/example.hwpx' }, apply_now: true }]);
  assert.match(JSON.stringify(stale.failed), /이전 판/);
  assert.equal(await frame(), '새 자료');
  assert.equal(await check(), '2판');
  const after = await api(base + '/attachments');
  assert.notDeepEqual(after, before);
  assert.equal(await frame(), '새 자료');
  assert.deepEqual(await api(base + '/attachments'), after);
});

test('구조 메모 없는 긴 양식도 실제 문단이 있는 쪽을 찾아 앞뒤로 읽는다', { timeout: 120000 }, async t => {
  const { m, api, upload } = await setup(t);
  const doc = await upload(example(Array.from({ length: 100 }, (_, i) => '세부 사업 설명 ' + (i + 1))), '사업 양식');
  const learned = await m.edit(doc.id, [{ op: 'skill_save', name: '긴 양식', instructions: '## 활용\n분량은 자료에 맞춘다.',
    styles: [{ name: '세부 사업', from: 's0/p100' }] }]);
  const route = '/api/chat/skills/' + learned.skills[0].skill.id + '/agency';
  const detail = await api(route);
  assert.equal(detail.basis, null);
  assert.ok(detail.evidence.automatic);
  const last = await api(route + '/preview?at=s0/p100');
  assert.ok(last.pages > 1);
  assert.equal(last.page, last.pages);
  const page = await api(route + '/preview?page=' + last.page);
  assert.equal(page.png, last.png);
  const front = await api(route + '/preview?page=1');
  assert.notEqual(front.png, last.png);
  assert.equal(front.pages, last.pages);
});
