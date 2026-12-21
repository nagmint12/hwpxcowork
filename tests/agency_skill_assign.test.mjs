// tests/agency_skill_assign.test.mjs — 쓴 문서·빈 문서에 기관 서식 빌려 쓰기(2026-12-09 사용자 지시 — 설계 artifacts/agency-borrow-20261209/DESIGN.md, docs/MCP_REDESIGN_2026-11-16.md §37).
//  ① 엔진: 같은 이름 스타일은 문서의 것을 「이름_이전」으로 남기고 원본을 그 이름으로 들인다(지우지 않는다) — 옛 문단 모양 그대로 · 첫 스타일(id 0)은 그대로 · 겹친 이름 (2)
//  ② 엔진: skeleton·insert_document 의 new_section(넣은 첫 문단부터 새 구역 + 원본 용지·머리말) · page_break_before · 빈 새 문서면 첫 구역에 입힌다
//  ③ 임시 서버(빈 포트·임시 data·모의 AI): 대화에서 고른 기관 서식 skill → 요청 내용의 format·할 일 → skill_assign → 들여오기(이름 바꿈) → 뼈대 new_section,
//     다른 기관 서식이 지정된 문서에 다른 skill 의 스타일 하나만(only — 기본은 문서 것 그대로)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { setAgencySkill } from '../server/agency-flag.js';
import { defineStyle, copyStyleDefinitionsFromSync, formattingCatalog, styleDetail, formattingTransaction, formatParagraphs, inspectFormatting } from '../engine/formatting.js';
import { editPageLayout } from '../engine/page-layout.js';
import { parseOps, prepareOps } from '../server/mcp2/ops.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const styleOf = (doc, name) => { const s = formattingCatalog(doc).styles.find((x) => x.name === name); return s ? styleDetail(doc, s) : null; };
const styleNameOf = (doc, ref) => { const id = String(inspectFormatting(doc, ref).styleId); return formattingCatalog(doc).styles.find((s) => String(s.id) === id)?.name; };
const marginLeft = (xml) => /<hp:margin\b[^>]*\sleft="(\d+)"/.exec(xml)?.[1];
const headerText = (xml) => { const i = xml.indexOf('<hp:header '); if (i < 0) return null; const j = xml.indexOf('</hp:header>', i); return [...xml.slice(i, j).matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map((m) => m[1]).join(''); };

test('엔진: 원본이 이기면 문서의 같은 이름 스타일은 「이름_이전」으로 남고 원본이 그 이름으로 — 옛 문단 모양 그대로', () => {
  const src = blank();
  defineStyle(src, { name: '학위논문 제목', baseStyle: '바탕글', format: { char: { sizePt: 20, bold: true } } });
  defineStyle(src, { name: '새 역할', baseStyle: '바탕글', format: { char: { sizePt: 11 } } });
  const source = loadDoc(saveDoc(src));
  const doc = blank();
  defineStyle(doc, { name: '학위논문 제목', baseStyle: '바탕글', format: { char: { sizePt: 18 } } });
  doc.insertParagraphAfter(0, 0, '옛 제목');
  const ref = doc.paragraphs({ nested: false }).find((p) => p.text === '옛 제목').ref;
  formatParagraphs(doc, [ref], { styleId: formattingCatalog(doc).styles.find((s) => s.name === '학위논문 제목').id });
  const count = formattingCatalog(doc).styles.length;

  const r = formattingTransaction(doc, () => copyStyleDefinitionsFromSync(doc, source, { only: ['학위논문 제목', '새 역할'], rename: true }));
  assert.deepEqual(r.added, ['새 역할']);
  assert.deepEqual(r.renamed.map((x) => [x.name, x.as, x.paragraphs]), [['학위논문 제목', '학위논문 제목_이전', 1]]);
  assert.match(r.renamed[0].diff.join(' '), /크기 18→20/);
  const re = loadDoc(saveDoc(doc));
  assert.equal(formattingCatalog(re).styles.length, count + 2, '지운 스타일 없이 둘이 늘었다(원본 같은 이름 + 새 역할)');
  assert.equal(styleOf(re, '학위논문 제목').char.sizePt, 20);
  assert.equal(styleOf(re, '학위논문 제목_이전').char.sizePt, 18);
  const ref2 = re.paragraphs({ nested: false }).find((p) => p.text === '옛 제목').ref;
  assert.equal(styleNameOf(re, ref2), '학위논문 제목_이전', '옛 문단은 옛 정의(이름만 바뀜)');
  assert.equal(inspectFormatting(re, ref2).runs[0].char.sizePt, 18, '모양 그대로');

  const again = formattingTransaction(re, () => copyStyleDefinitionsFromSync(re, source, { only: ['학위논문 제목'], rename: true }));
  assert.deepEqual([again.added, again.renamed, again.kept], [[], [], []], '값이 같으면 아무 일도 없다');
  const src3 = blank(); defineStyle(src3, { name: '학위논문 제목', baseStyle: '바탕글', format: { char: { sizePt: 22 } } });
  const third = formattingTransaction(re, () => copyStyleDefinitionsFromSync(re, loadDoc(saveDoc(src3)), { only: ['학위논문 제목'], rename: true }));
  assert.deepEqual(third.renamed.map((x) => x.as), ['학위논문 제목_이전(2)'], '이미 있는 「_이전」과 겹치면 (2)');

  const src4 = blank(); defineStyle(src4, { name: '바탕글', baseStyle: '바탕글', update: true, format: { char: { sizePt: 13 } } });
  const first = formattingTransaction(re, () => copyStyleDefinitionsFromSync(re, loadDoc(saveDoc(src4)), { only: ['바탕글'], rename: true }));
  assert.deepEqual(first.renamed, []); assert.equal(first.kept[0]?.first, true, '문서의 첫 스타일(기본 스타일 자리)은 이름을 바꾸지 않는다');
});

test('엔진: insert_document 의 new_section = 넣은 첫 문단부터 새 구역(원본 용지·머리말) · page_break_before = 같은 구역 새 쪽 · 빈 새 문서는 첫 구역에 입힌다', () => {
  const exBytes = makeAgency('A').bytes;
  const ex = loadDoc(exBytes);
  const exLeft = marginLeft(ex.sections[0].xml);
  const junk = () => {
    const d = blank(); d.insertFinalParagraphsAfter(0, 0, ['ㅁㄴㅇㄹ', '   ', '']);
    editPageLayout(d, [{ op: 'paper', section: 0, margins: { left: 35 } }]);
    return d;
  };
  // new_section
  const d1 = junk();
  const ownLeft = marginLeft(d1.sections[0].xml);
  assert.notEqual(ownLeft, exLeft);
  const r1 = editPageLayout(d1, [{ op: 'insert_document', after: 's0/p3', attachment_id: 'x', new_section: true }], { documentOf: () => loadDoc(exBytes) });
  assert.equal(d1.sections.length, 2, '새 구역');
  const s0 = d1.paragraphs({ nested: false }).filter((p) => p.ref.startsWith('s0/')).map((p) => p.text);
  assert.ok(s0.includes('ㅁㄴㅇㄹ'), '앞의 글은 그대로 남는다');
  assert.ok(d1.tables()[0].ref.startsWith('s1/p'), '넣은 내용은 둘째 구역에서 시작');
  assert.equal(d1.paragraphs({ nested: false }).find((p) => p.ref === 's1/p0') != null, true);
  assert.equal(marginLeft(d1.sections[0].xml), ownLeft, '앞 구역 용지는 그대로');
  assert.equal(marginLeft(d1.sections[1].xml), exLeft, '새 구역 = 원본 용지·여백');
  assert.equal(headerText(d1.sections[1].xml), '가상기관 A', '새 구역 = 원본 머리말');
  assert.ok(r1 && typeof r1 === 'object');
  // page_break_before
  const d2 = junk();
  editPageLayout(d2, [{ op: 'insert_document', after: 's0/p3', attachment_id: 'x', page_break_before: true }], { documentOf: () => loadDoc(exBytes) });
  assert.equal(d2.sections.length, 1);
  const p4 = d2.sections[0].bodyParas[4];
  assert.match(d2.sections[0].xml.slice(p4.start, d2.sections[0].xml.indexOf('>', p4.start) + 1), /pageBreak="1"/, '넣은 첫 문단 앞 쪽 나눔');
  // page_setup — 나누지 않고 넣은 곳의 구역에 원본 쪽 설정(쓴 문서를 그 서식으로 바꿀 때)
  const d4 = junk();
  editPageLayout(d4, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'x', from: 's0/p1', to: 's0/p1', page_setup: true }], { documentOf: () => loadDoc(exBytes) });
  assert.equal(d4.sections.length, 1);
  assert.equal(marginLeft(d4.sections[0].xml), exLeft, 'page_setup = 그 구역에 원본 용지·여백');
  assert.equal(headerText(d4.sections[0].xml), '가상기관 A', 'page_setup = 그 구역에 원본 머리말');
  assert.ok(d4.paragraphs({ nested: false }).some((p) => p.text === 'ㅁㄴㅇㄹ'), '글은 그대로');
  // 빈 새 문서(빈 첫 문단 하나) — 나누지 않고 첫 구역에 입힌다
  const d3 = blank();
  editPageLayout(d3, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'x', from: 's0/p1', to: 's0/p3', new_section: true }], { documentOf: () => loadDoc(exBytes) });
  assert.equal(d3.sections.length, 1);
  assert.equal(marginLeft(d3.sections[0].xml), exLeft);
  assert.equal(headerText(d3.sections[0].xml), '가상기관 A');
  // [hwpx-cowork] 2026-12-14 빈 새 문서의 첫 문단이 작업 기록 메모 자리(memoLine — 채우지 않음)여도 그 뒤 new_section·page_break_before 는 나누지 않고 첫 구역에 입힌다
  // (예전에는 메모 문단만 든 빈 첫 구역·빈 첫 쪽이 생겼다 — 운영 실험 쓰기 다섯 번)
  for (const extra of [{ new_section: true }, { page_break_before: true }, { new_section: true, page_break_before: true }]) {
    const d5 = blank();
    const r5 = editPageLayout(d5, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'x', from: 's0/p1', to: 's0/p3', ...extra }], { documentOf: () => loadDoc(exBytes), fillFirst: false, memoLine: true });
    assert.equal(d5.sections.length, 1, `메모 자리 뒤 ${JSON.stringify(extra)} — 구역을 나누지 않는다`);
    assert.equal(d5.sections[0].bodyParas.length, 4, '첫 문단(메모 자리)은 비운 채 그 뒤에 넣는다');
    assert.equal(d5.paragraphs({ nested: false })[0].text, '', '첫 문단은 빈 채');
    const p1 = d5.sections[0].bodyParas[1];
    assert.doesNotMatch(d5.sections[0].xml.slice(p1.start, d5.sections[0].xml.indexOf('>', p1.start) + 1), /pageBreak="1"/, '넣은 첫 문단에 쪽 나눔 없음');
    if (extra.new_section) { assert.equal(marginLeft(d5.sections[0].xml), exLeft, '쪽 설정은 첫 구역에'); assert.equal(headerText(d5.sections[0].xml), '가상기관 A'); }
    assert.ok(r5 && typeof r5 === 'object');
  }
  // 메모 자리가 아닌 쓴 문서의 빈 첫 줄은 예전대로 나눈다
  const d6 = blank();
  editPageLayout(d6, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'x', from: 's0/p1', to: 's0/p3', new_section: true }], { documentOf: () => loadDoc(exBytes), fillFirst: false });
  assert.equal(d6.sections.length, 2, 'memoLine 이 없으면 예전대로 새 구역');
});

test('임시 서버: 대화에서 고른 기관 서식 → format·할 일 → skill_assign → 이름 바꿔 들이기 → 뼈대 new_section · 지정된 문서에 다른 skill 의 스타일 하나만', { timeout: 300000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const A = srv.api('a');
  const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
  const learn = async (name, styles, skeletons) => {
    const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: `이 문서로 기관 서식 skill 을 만들어 줘 — ${name}`, mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid = s.thread.turns.at(-1).rid;
    await m.task(ex.id, rid);
    const r = await m.edit(ex.id, [{ op: 'skill_save', name, instructions: '## 톤앤매너\n- 개조식', styles, ...(skeletons ? { skeletons } : {}) }], { rid, attempt: 1, done: '저장했습니다' });
    assert.ok(!r.failed?.length, JSON.stringify(r));
    return (await A('/api/chat/skills')).skills.find((k) => k.name === name);
  };
  const skA = await learn('가상A 서식', [{ name: '가상A 1수준', from: 's0/p2' }, { name: '공통 제목', from: 's0/p3' }], [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }]);
  const skB = await learn('다른 기관', [{ name: '공통 제목', from: 's0/p2' }]);
  assert.ok(skA && skB);

  // 의미 없는 글·공백 문단이 든 문서 + 같은 이름의 다른 스타일
  const junk = blank();
  junk.insertFinalParagraphsAfter(0, 0, ['ㅁㄴㅇㄹ', '   ', '']);
  defineStyle(junk, { name: '공통 제목', baseStyle: '바탕글', format: { char: { sizePt: 9 } } });
  editPageLayout(junk, [{ op: 'paper', section: 0, margins: { left: 35 } }]);
  const J = await uploadDoc(srv.base, srv.tokens.a, saveDoc(junk), '쓰던 문서.hwpx');
  const D = `/api/docs/${J.id}`;
  const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로 주간 보고를 써 줘', mode: 'edit', route: 'queue', skills: [skA.id] } });
  const rid = turn.thread.turns.at(-1).rid;
  const brief = await m.task(J.id, rid);
  assert.match(brief.format, /^빈 문서/, `빈 문서 — ${brief.format}`);
  // [hwpx-cowork] 2026-12-21 고른 skill 은 id 로 안내(검토 — 이름으로 안내하면 같은 이름으로 다시 배운 「이름 (2)」 가 지정됐다)
  assert.ok(brief.todo.includes(`{op:'skill_assign', skill:'${skA.id}'}`), brief.todo.slice(0, 300));
  assert.doesNotMatch(brief.todo, /표준서식 문서 —|기본은 표준서식/, '고른 기관 서식이 있으면 표준서식 줄은 없다');

  const as = await m.edit(J.id, [{ op: 'skill_assign', skill: '가상A 서식' }], { rid, attempt: 1 });
  assert.ok(!as.failed?.length, JSON.stringify(as));
  assert.equal(as.skills?.[0]?.assigned?.name, '가상A 서식');
  const aidA = as.skills[0].attachment_id; assert.ok(aidA, '묶음이 문서 첨부로 붙는다');
  assert.equal((await A(`${D}/agency-skill`)).skill?.id, skA.id, '사람이 고르는 자리와 같은 지정');
  const brief2 = await m.task(J.id, rid);
  assert.equal(brief2.format, '기관 서식 「가상A 서식」');
  assert.doesNotMatch(brief2.todo, /skill_assign/, '지정된 skill 은 다시 권하지 않는다');

  const imp = await m.edit(J.id, [{ op: 'styles', import: { attachment_id: aidA, resource: 'agency/example.hwpx' }, apply_now: true }], { rid, attempt: 1 });
  assert.ok(!imp.failed?.length, JSON.stringify(imp));
  assert.match(JSON.stringify(imp), /「공통 제목」→「공통 제목_이전」/, '영수증이 이름 바꿈을 알린다');
  let cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  assert.equal(styleOf(cur, '공통 제목_이전').char.sizePt, 9, '문서의 것은 이름만 바뀌어 남는다');
  assert.equal(styleOf(cur, '공통 제목').char.sizePt, 15, '기관 서식 값이 이긴다');

  // 같은 호출의 본문 넣기(같은 after)는 새 구역의 뼈대 뒤에 이어진다(E1 실험 — 앞 구역 끝에 들어가 뼈대가 본문 뒤로 밀렸다)
  const sk = await m.edit(J.id, [{ op: 'skeleton', after: 's0/p3', name: '제목 상자', new_section: true, fill: [{ find: '가상기관 A 주간 업무 보고', with: '새 주간 보고' }] },
    { op: 'insert', after: 's0/p3', paragraphs: [{ text: '□ 첫 항목', style: '가상A 1수준' }, { text: '○ 내용', style: '공통 제목' }] }], { rid, attempt: 1, done: '썼습니다' });
  assert.ok(!sk.failed?.length && !sk.apply_failed?.length, JSON.stringify(sk));
  for (const p of (await A(`${D}/proposals`)).filter((x) => x.status === 'pending')) {
    const r = await A.res(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  assert.equal(cur.sections.length, 2, '뼈대가 새 구역에서 시작');
  assert.ok(cur.paragraphs({ nested: false }).some((p) => p.ref.startsWith('s0/') && p.text === 'ㅁㄴㅇㄹ'), '의미 없는 글은 그대로');
  assert.ok(cur.tables()[0].ref.startsWith('s1/'), '제목 상자 = 새 구역 맨 앞');
  const exLeft = marginLeft(loadDoc(makeAgency('A').bytes).sections[0].xml);
  assert.equal(marginLeft(cur.sections[1].xml), exLeft, '새 구역 = 예시 용지·여백');
  assert.notEqual(marginLeft(cur.sections[0].xml), exLeft, '앞 구역은 그대로');
  assert.equal(headerText(cur.sections[1].xml), '가상기관 A', '예시 머리말');
  assert.ok(cur.paragraphs({ nested: true }).some((p) => p.text === '새 주간 보고'));
  const s1 = cur.paragraphs({ nested: false }).filter((p) => p.ref.startsWith('s1/')).map((p) => p.text);
  assert.deepEqual(s1.slice(1, 3), ['□ 첫 항목', '○ 내용'], `본문이 뼈대 뒤(새 구역)에 — ${JSON.stringify(cur.paragraphs({ nested: false }).map((p) => [p.ref, p.text]))}`);
  assert.ok(!cur.paragraphs({ nested: false }).some((p) => p.ref.startsWith('s0/') && p.text === '□ 첫 항목'));

  // 사례 ③: A 가 지정된 문서에 다른 skill(B)의 스타일 하나만 — 기본은 문서 것 그대로, 지정은 A 그대로
  const turn2 = await A(`${D}/chat/send`, { method: 'POST', body: { text: '다른 기관의 공통 제목 스타일만 가져와 줘', mode: 'edit', route: 'queue', skills: [skB.id] } });
  const rid2 = turn2.thread.turns.at(-1).rid;
  const brief3 = await m.task(J.id, rid2);
  assert.equal(brief3.format, '기관 서식 「가상A 서식」');
  assert.match(brief3.todo, /고른 기관 서식 skill 「다른 기관」\(k[0-9a-f]+\) — 이 문서는 기관 서식 「가상A 서식」/);
  const atts = await A(`${D}/attachments`);
  const aidB = String((Array.isArray(atts) ? atts : atts.attachments).filter((a) => /\.skill$/.test(a.name)).find((a) => String(a.aid) !== String(aidA)).aid);
  const keep = await m.edit(J.id, [{ op: 'styles', import: { attachment_id: aidB, resource: 'agency/example.hwpx', only: ['공통 제목'] }, apply_now: true }], { rid: rid2, attempt: 1 });
  assert.ok(!keep.failed?.length, JSON.stringify(keep));
  assert.match(JSON.stringify(keep), /이 문서 값 그대로/);
  cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  assert.equal(styleOf(cur, '공통 제목').char.sizePt, 15);
  assert.equal(styleOf(cur, '공통 제목_이전(2)'), null, '이름 바꿈 없음');
  const win = await m.edit(J.id, [{ op: 'styles', import: { attachment_id: aidB, resource: 'agency/example.hwpx', only: ['공통 제목'], replace: true }, apply_now: true }], { rid: rid2, attempt: 1, done: '가져왔습니다' });
  assert.match(JSON.stringify(win), /「공통 제목」→「공통 제목_이전\(2\)」/);
  assert.equal((await A(`${D}/agency-skill`)).skill?.id, skA.id, '문서 지정은 A 그대로');
});

test('skill_assign 거절: 모르는 skill · 대화 질문 모드', { timeout: 120000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const A = srv.api('a');
  const d = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), '빈.hwpx');
  const bad = await m.edit(d.id, [{ op: 'skill_assign', skill: '없는 서식' }]);
  assert.match(JSON.stringify(bad.failed), /지정할 수 있는 기관 서식 skill 「없는 서식」 이 없습니다/);
  const ask = await A(`/api/docs/${d.id}/chat/send`, { method: 'POST', body: { text: '이 문서는 무슨 서식이야?', mode: 'ask', route: 'queue' } });
  const rid = ask.thread.turns.at(-1).rid;
  await m.task(d.id, rid);
  const blocked = await m.edit(d.id, [{ op: 'skill_assign', skill: null }], { rid, attempt: 1 });
  assert.ok(blocked.failed?.length, '질문 모드는 쓰지 않는다');
  const brief = await m.task(d.id, rid);
  assert.match(brief.format, /^빈 문서/);
});

test('기관 서식이 꺼지면 skill_assign 은 모르는 op · new_section·page_break_before 는 꺼진 꼴에 없다', () => {
  setAgencySkill(false);
  assert.match(parseOps([{ op: 'skill_assign', skill: 'x' }]).errors[0].error, /모르는 op "skill_assign"/);
  assert.ok(parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', new_section: true }]).errors.length, '꺼진 insert_document 꼴은 after·attachment_id 만');
});

test("replace 의 find:'' 는 빈 문단 넣기 — 글이 있는 문단이면 저장 전에 멈추고 앞에 붙이는 꼴을 알린다(E2 실험: '□ ' 가 끝에 붙었다)", () => {
  const doc = blank(); doc.insertFinalParagraphsAfter(0, 0, ['사업 개요', '']);
  const parsed = parseOps([{ op: 'replace', at: 's0/p1', find: '', with: '□ ' }, { op: 'replace', at: 's0/p2', find: '', with: '새 글' }]);
  assert.deepEqual(parsed.errors, []);
  const out = prepareOps(doc, parsed.ok);
  assert.equal(out.errors.length, 1, JSON.stringify(out.errors));
  assert.match(out.errors[0].error, /find:'' 는 빈 문단·빈 칸에 글을 넣을 때 쓴다 — s0\/p1 에는 글 「사업 개요」/);
  assert.match(out.errors[0].error, /앞에 붙이기 = \{op:'replace', at:'s0\/p1', find:'사업 개요', with:'<붙일 글>사업 개요'\}/);
});

test('임시 서버: 쓴 문서 바꾸기 — 맨 앞 뼈대 page_setup + 같은 요청의 문단 지우기·서식 · 다른 뼈대(new_section) — 반영 차례와 상관없이 STALE 없이 예시 용지·머리말', { timeout: 300000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const A = srv.api('a');
  const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(ex.id, lrid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 톤앤매너\n- 개조식', styles: [{ name: '가상A 1수준', from: 's0/p2' }],
    skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }, { name: '자료 표', from: 's0/p13', use: '붙임 자료 표' }] }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved));
  const exLeft = marginLeft(loadDoc(makeAgency('A').bytes).sections[0].xml);
  for (const order of ['pid', 'reverse']) {
    const d = await uploadDoc(srv.base, srv.tokens.a, makeAgency('B').bytes, `가상B 문서 ${order}.hwpx`);
    const D = `/api/docs/${d.id}`;
    const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '이 문서 전체를 가상A 서식으로 바꿔 줘', mode: 'edit', route: 'queue', skills: [(await A('/api/chat/skills')).skills.find((k) => k.name === '가상A').id] } });
    const rid = turn.thread.turns.at(-1).rid; await m.task(d.id, rid);
    const as = await m.edit(d.id, [{ op: 'skill_assign', skill: '가상A' }, { op: 'styles', import: { attachment_id: 'a1', resource: 'agency/example.hwpx' }, apply_now: true }], { rid, attempt: 1 });
    assert.ok(!as.failed?.length, JSON.stringify(as));
    // .skill 묶음을 문서처럼 읽으면 묶음 안을 읽는 길을 알린다(E2 재실험: '문서 구역이 없다'로만 끝났다)
    if (order === 'pid') await assert.rejects(m.read(d.id, { view: 'style_profile', id: 'a1' }), /skill 묶음\(\.skill\)이다 — 안의 글·예시는 read_skill_resource/);
    const r = await m.edit(d.id, [
      { op: 'skeleton', after: 's0/p0', name: '제목 상자', page_setup: true, fill: [{ find: '가상기관 A 주간 업무 보고', with: '가상기관 B 사업 추진 계획' }] },
      { op: 'delete_paragraphs', at: 's0/p1..p2' },
      { op: 'format', at: ['s0/p4', 's0/p8'], style: '가상A 1수준' },
      { op: 'replace', at: 's0/p4', find: '사업 개요', with: '□ 사업 개요' },
      { op: 'skeleton', after: 's0/p11', name: '자료 표', new_section: true },
    ], { rid, attempt: 1, done: '바꿨습니다' });
    assert.ok(!r.failed?.length && !r.apply_failed?.length, JSON.stringify(r));
    const pending = (await A(`${D}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => (order === 'pid' ? a.pid - b.pid : b.pid - a.pid));
    for (const p of pending) {
      const res = await A.res(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
      assert.equal(res.status, 200, `${order} #${p.pid} ${p.type} ${JSON.stringify(res.data)}`);
    }
    const cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
    assert.equal(cur.sections.length, 2, `${order}: 자료 표 뼈대가 새 구역`);
    assert.equal(marginLeft(cur.sections[0].xml), exLeft, `${order}: page_setup = 첫 구역에 예시 여백`);
    assert.equal(headerText(cur.sections[0].xml), '가상기관 A', `${order}: page_setup = 첫 구역에 예시 머리말`);
    const texts = cur.paragraphs({ nested: false }).map((p) => p.text);
    assert.ok(texts.includes('□ 사업 개요') && !texts.includes('가상기관 B 사업 추진 계획'), `${order}: ${JSON.stringify(texts)}`);
    assert.ok(cur.tables()[0].ref.startsWith('s0/p'), `${order}: 제목 상자는 첫 구역`);
    assert.equal(cur.tables().at(-1).ref, 's1/p0', `${order}: 자료 표는 둘째 구역 맨 앞`);
  }
});
