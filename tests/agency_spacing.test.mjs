// 기관 서식 skill — 역할 문단의 앞뒤 빈 문단·새 쪽·번호 꼴·글자 벌림 배우기·쓰기·견주기(2026-12-09 — artifacts/agency-spacing-20261209/BRIEF.md).
// 임시 서버(빈 포트·임시 data·모의 AI)만 쓴다. 예시 문서는 빈 문서 틀에 엔진으로 직접 만든다(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { defineStyle, forcedPageBreak, formatParagraphs, formatRange, formattingCatalogReadOnly, inspectFormatting } from '../engine/formatting.js';
import { letterSpread, numberHead } from '../engine/agency/spacing.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const blankDoc = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const STYLES = ['장제목', '본문꼴', '목차꼴'];
function withStyles(doc) {
  const ids = {};
  for (const name of STYLES) ids[name] = defineStyle(doc, { name, baseStyle: '바탕글', format: name === '장제목' ? { char: { bold: true } } : {} }).id;
  return ids;
}
/**
 * 예시: 표지 · 목차(글자 벌림) · 빈 · [장 제목(쪽 나눔) · 빈×k(8pt·130%) · 본문…]×chapters · 표(칸 안: 항목 · 빈 · 항목)
 * → { bytes, refs: { title:[장 제목], toc, body:[본문 — 앞 빈 문단 k], second(앞 빈 문단 0인 본문), cell:[칸 항목 둘] } }
 */
function example({ blanks = 2, chapters = 3 } = {}) {
  const doc = blankDoc();
  const ids = withStyles(doc);
  const texts = ['표지 제목', '목     차', ''];
  const at = { title: [], body: [], blank: [], toc: 's0/p2' };
  for (let c = 1; c <= chapters; c++) {
    at.title.push(`s0/p${texts.length + 1}`);
    texts.push(`제 ${c} 장 ${['총칙', '운영', '보칙', '부칙'][c - 1]}`);
    for (let k = 0; k < blanks; k++) { texts.push(''); at.blank.push(`s0/p${texts.length}`); }
    at.body.push(`s0/p${texts.length + 1}`);
    texts.push(`  본문 ${c}입니다.`);
    if (c === 1) { at.second = `s0/p${texts.length + 1}`; texts.push('  본문 이어집니다.'); }
  }
  doc.insertFinalParagraphsAfter(0, 0, texts);
  const owner = texts.length;
  doc.insertTableAfter(0, owner, { rows: [['항목 가', '값']] });
  doc.editTable(`s0/p${owner + 1}`, [{ op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: [{ text: '항목 가' }, { text: '' }, { text: '항목 나' }] }]);
  formatParagraphs(doc, at.title, { styleId: ids['장제목'] });
  formatParagraphs(doc, [...at.body, at.second], { styleId: ids['본문꼴'] });
  formatParagraphs(doc, [at.toc], { styleId: ids['목차꼴'] });
  formatParagraphs(doc, at.blank, { char: { sizePt: 8 }, paragraph: { lineSpacing: { type: 'PERCENT', value: 130 } } });
  for (const r of at.title) formatRange(doc, r, { start: 0, end: doc.resolve(r).p.chars.length, paragraph: { pageBreakBefore: true } });
  const cell = doc.tables()[0].cells[0].refs;
  return { bytes: saveDoc(doc), refs: { ...at, cell: [cell[0], cell[2]] } };
}
/** 쓸 문서: 머리 · 빈 하나 · 다음 문단(+ 칸 문단 하나인 표) */
function target({ table = false } = {}) {
  const doc = blankDoc();
  withStyles(doc);
  doc.insertFinalParagraphsAfter(0, 0, ['기존 머리 문단', '', '기존 다음 문단']);
  if (table) doc.insertTableAfter(0, 3, { rows: [['기존 칸', '값']] });
  return saveDoc(doc);
}
const noteText = r => (r.notes || []).map(n => n.note ?? n);

test('엔진: 번호 표지·글자 벌림 알아보기', () => {
  assert.deepEqual(numberHead('제1장 총칙'), { class: 'N', shape: '제#장 ', kind: 'N|제#장', number: '1', start: 0, end: 4 });
  assert.equal(numberHead('  1.  추진 배경').shape, '#.  ');
  assert.equal(numberHead('(가) 항목').shape, '(#) ');
  assert.equal(numberHead('1.5배 늘었다'), null, '소수는 번호가 아니다');
  assert.equal(numberHead('1. '), null, '번호만 든 문단은 꼴을 셀 수 없다');
  assert.deepEqual(letterSpread('목     차'), { letters: 2, gap: '     ', positions: [0, 6] });
  assert.equal(letterSpread('목차').gap, '');
  assert.equal(letterSpread('업무 처리 안내'), null, '낱글자가 아니면 벌림이 아니다');
});

test('기관 서식 간격·공백: 배우기·쓰기·견주기', { timeout: 240000 }, async t => {
  const first = example({ blanks: 2, chapters: 3 });
  const second = example({ blanks: 1, chapters: 2 });
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3Spacing' });
  t.after(() => m.close());
  const api = srv.api('a');
  const attach = (id, name, bytes) => api(`/api/docs/${id}/attachments`, { method: 'POST', body: Buffer.from(bytes), headers: { 'x-file-name': name } });
  const source = await uploadDoc(srv.base, srv.tokens.a, first.bytes);
  const alt = await attach(source.id, 'example-2.hwpx', second.bytes);
  const R = first.refs, S = second.refs;
  const learned = await m.edit(source.id, [{ op: 'skill_save', name: '간격 서식', instructions: '장 제목은 새 쪽에서 시작한다.', examples: [alt.aid],
    writing_roles: [
      { name: '장 제목', samples: [{ at: R.title }, { example: 2, at: S.title }] },
      { name: '목차', samples: [{ at: [R.toc] }] },
      { name: '본문', samples: [{ at: R.body }] },
      { name: '본문 갈림', samples: [{ at: [R.body[0], R.second] }] },
      { name: '칸 항목', samples: [{ at: R.cell }] },
    ] }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const archive = Buffer.from((await api.res(`/api/chat/skills/${sid}/export`)).data);

  await t.test('배우기: manifest 관찰·셀 수 없는 자리 제외·SKILL.md 역할 줄', async () => {
    const zip = await JSZip.loadAsync(archive);
    const file = name => zip.file(Object.keys(zip.files).find(f => f.endsWith(name))).async('string');
    const roles = JSON.parse(await file('agency/manifest.json')).writing_roles;
    const role = name => roles.find(r => r.name === name);
    const [s1, s2] = role('장 제목').samples.map(s => s.spacing);
    assert.deepEqual(s1.new_page.items.map(x => [x.value, x.count]), [['page_break', 3]]);
    assert.equal(s1.edges.blank_before, 3, '제 쪽 나눔이 걸린 문단의 앞 빈 문단은 세지 않는다');
    assert.equal(s1.blank_before.observations, 0);
    assert.deepEqual(s1.blank_after.items.map(x => [x.value, x.count]), [[2, 3]]);
    assert.deepEqual(s1.blank_after_shape.items[0].value, { size_pt: 8, line_spacing: { type: 'PERCENT', value: 130 }, style: '바탕글' });
    assert.equal(s1.blank_after_shape.items[0].count, 6);
    assert.deepEqual(s1.number_spacing.items.map(x => [x.value, x.count]), [[{ class: 'N', shape: '제 # 장 ' }, 3]]);
    assert.deepEqual(s1.style.items.map(x => x.value), ['장제목']);
    assert.deepEqual(s2.blank_after.items.map(x => [x.value, x.count]), [[1, 2]], '예시 2는 빈 문단 하나');
    const toc = role('목차').samples[0].spacing;
    assert.deepEqual(toc.letter_spread.items.map(x => x.value), [{ letters: 2, gap: '     ' }]);
    assert.deepEqual(toc.blank_after.items.map(x => [x.value, x.count]), [[1, 1]]);
    assert.deepEqual(toc.new_page.items.map(x => x.value), ['none']);
    const cell = role('칸 항목').samples[0].spacing;
    assert.deepEqual([cell.blank_before.items.map(x => x.value), cell.blank_after.items.map(x => x.value)], [[1], [1]]);
    assert.deepEqual(cell.edges, { new_page: 0, blank_before: 1, blank_after: 1 }, '칸 처음·끝은 셀 수 없는 자리');
    assert.equal(cell.new_page.observations, 0, '새 쪽은 본문만');
    assert.deepEqual(role('본문 갈림').samples[0].spacing.blank_before.items.map(x => [x.value, x.count]), [[2, 1], [0, 1]]);
    const md = await file('SKILL.md');
    const line = name => md.split('\n').find(l => l.includes(`「${name}」`));
    assert.match(line('장 제목'), /간격·공백\(예시 합\): 새 쪽 시작 5\/5\(쪽 나눔 5\) · 뒤 빈 문단 2개 3\/5\(빈 문단 8pt·130%\) · 1개 2\/5 · 번호 꼴 '제␣N␣장␣' 5\/5/u);
    assert.match(line('목차'), /앞 빈 문단|뒤 빈 문단 1개 1\/1.*글자 벌림 2글자 '○␣␣␣␣␣○' 1\/1/u);
    assert.match(line('본문 갈림'), /앞 빈 문단 2개 1\/2\(빈 문단 8pt·130%\) · 0개 1\/2/u);
    assert.match(md, /공백은 ␣ 반각·⍽ 전각·⇥ 탭/u);
    assert.doesNotMatch(md, /본문 이어집니다|항목 가/u, '예시 글은 SKILL.md 에 싣지 않는다');
  });

  const newDoc = async (opts) => {
    const d = await uploadDoc(srv.base, srv.tokens.a, target(opts));
    const skill = await attach(d.id, 'spacing.skill', archive);
    const route = `/api/docs/${d.id}`;
    const working = async () => loadDoc(Buffer.from((await api.res(`${route}/file?kind=working`)).data));
    const applyAll = async result => {
      const current = await api(`${route}/proposals`);
      const done = [];
      for (const pid of receiptPids(result)) if (current.find(p => p.pid === pid)?.status === 'pending') {
        await api(`${route}/proposals/${pid}/apply`, { method: 'POST', body: {} });
        done.push(pid);
      }
      return done;
    };
    return { id: d.id, route, working, applyAll, w: (role, extra = {}) => ({ attachment_id: skill.aid, role, ...extra }) };
  };
  const body = doc => doc.paragraphs({ nested: false });

  await t.test('쓰기: 쪽 나눔·모자란 빈 문단만·번호 꼴, dry_run 과 저장의 notes 같음, 반영·되돌리기', async () => {
    const d = await newDoc();
    const ops = () => [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '제1장 시작', writing: d.w('장 제목', { example: 1 }) }] }];
    const dry = await m.edit(d.id, ops(), { dryRun: true });
    assert.deepEqual(dry.failed || [], [], JSON.stringify(dry));
    const saved = assertSaved(await m.edit(d.id, ops()));
    assert.deepEqual(noteText(saved), noteText(dry), 'dry_run 과 저장의 notes 가 같다');
    assert.deepEqual(noteText(saved), ["ops[0] 참고(서식 「장 제목」): 앞 쪽 나눔(3/3)·뒤 빈 문단 2개(3/3, 1개 더함, 8pt·130%) 적용 · 번호 꼴 '제␣N␣장␣'(3/3)으로 바꿈"]);
    const before = body(await d.working()).length;
    const applied = await d.applyAll(saved);
    const doc = await d.working();
    const list = body(doc);
    assert.deepEqual(list.map(p => p.text), ['', '기존 머리 문단', '제 1 장 시작', '', '', '기존 다음 문단'], '문서에 빈 문단이 하나 있어 하나만 더했다');
    assert.equal(list.length, before + 2);
    assert.equal(forcedPageBreak(doc, 's0/p2'), true);
    // 더한 빈 문단(s0/p3)의 XML: 글자 크기 8pt(height 800)·줄 간격 130%
    const added = inspectFormatting(doc, 's0/p3');
    const catalog = formattingCatalogReadOnly(doc);
    assert.equal(catalog.charProperties.find(c => c.id === String(added.emptyCharPrId ?? added.runs[0]?.charPrId)).props.sizePt, 8);
    assert.deepEqual(added.paragraph.lineSpacing, { type: 'PERCENT', value: 130 });
    const sec = doc.sections[0]; const p = doc.resolve('s0/p3').p;
    const start = sec.tokens[p.openTok].start;
    const xml = sec.xml.slice(start, sec.xml.indexOf('</hp:p>', start));
    const charId = /charPrIDRef="(\d+)"/u.exec(xml.slice(xml.indexOf('<hp:run')))[1];
    assert.match(doc.header.xml, new RegExp(`<hh:charPr id="${charId}"[^>]*height="800"`, 'u'));
    const paraId = /paraPrIDRef="(\d+)"/u.exec(xml)[1];
    const paraXml = doc.header.xml.slice(doc.header.xml.indexOf(`<hh:paraPr id="${paraId}"`));
    assert.match(paraXml.slice(0, paraXml.indexOf('</hh:paraPr>')), /<hh:lineSpacing type="PERCENT" value="130"/u);
    // 되돌리기: 반영한 차례 거꾸로
    for (const pid of [...applied].reverse()) await api(`${d.route}/proposals/${pid}/undo`, { method: 'POST', body: {} });
    assert.deepEqual(body(await d.working()).map(p => p.text), ['', '기존 머리 문단', '', '기존 다음 문단']);
  });

  await t.test('쓰기: 이어진 writing 문단 사이는 한 번만 · AI 가 준 pageBreakBefore:false 유지', async () => {
    const d = await newDoc();
    const saved = assertSaved(await m.edit(d.id, [
      { op: 'insert', after: 's0/p3', paragraphs: [
        { text: '제 2 장 운영', writing: d.w('장 제목', { example: 1 }) },
        { text: '  새 본문입니다.', writing: d.w('본문') },
      ] },
      { op: 'insert', after: 's0/p1', paragraphs: [{ text: '제 9 장 그대로', format: { paragraph: { pageBreakBefore: false } }, writing: d.w('장 제목', { example: 1, fields: ['page_break'] }) }] },
    ]));
    assert.ok(noteText(saved).some(n => /ops\[1\] 참고\(서식 「장 제목」\): 앞 쪽 나눔\(3\/3\) — 준 값\(pageBreakBefore:false\)을 그대로 두었습니다/u.test(n)), JSON.stringify(saved.notes));
    await d.applyAll(saved);
    const doc = await d.working();
    const list = body(doc);
    assert.deepEqual(list.map(p => p.text), ['', '기존 머리 문단', '제 9 장 그대로', '', '기존 다음 문단', '제 2 장 운영', '', '', '  새 본문입니다.']);
    assert.equal(forcedPageBreak(doc, list.find(p => p.text === '제 9 장 그대로').ref), false);
    assert.equal(forcedPageBreak(doc, list.find(p => p.text === '제 2 장 운영').ref), true);
  });

  await t.test('쓰기: runs 를 지키며 번호 꼴·글자 벌림(근거 1건)', async () => {
    const d = await newDoc();
    const saved = assertSaved(await m.edit(d.id, [{ op: 'insert', after: 's0/p3', paragraphs: [
      { runs: [{ text: '제3', char: { bold: true } }, { text: '장  규정' }], writing: d.w('장 제목', { example: 1, fields: ['number_spacing'] }) },
      { runs: [{ text: '목', char: { italic: true } }, { text: '차' }], writing: d.w('목차') },
    ] }]));
    const notes = noteText(saved);
    assert.ok(notes.some(n => /「목차」\): 뒤 빈 문단 1개\(1\/1 — 근거 1건, 1개 더함.*글자 벌림 '○␣␣␣␣␣○'\(1\/1 — 근거 1건\)으로 바꿈/u.test(n)), JSON.stringify(notes));
    await d.applyAll(saved);
    const doc = await d.working();
    const list = body(doc);
    assert.deepEqual(list.slice(4).map(p => p.text), ['제 3 장 규정', '목     차', '']);
    const runs = inspectFormatting(doc, list[4].ref).runs;
    assert.ok(runs.some(r => r.char.bold && r.text === '제 3'), JSON.stringify(runs));
    assert.ok(runs.some(r => !r.char.bold && r.text.startsWith(' 장 규정')), JSON.stringify(runs));
    assert.ok(inspectFormatting(doc, list[5].ref).runs.some(r => r.char.italic && r.text === '목'));
  });

  await t.test('쓰기: 근거가 갈리면 적용하지 않고 notes(오류 아님), fields 를 적으면 오류', async () => {
    const d = await newDoc();
    const before = await api(`${d.route}/proposals`);
    const dry = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [
      { text: '  갈린 본문', writing: d.w('본문 갈림') },
      { text: '제 4 장 갈림', writing: d.w('장 제목') },
    ] }], { dryRun: true });
    assert.deepEqual(dry.failed || [], [], JSON.stringify(dry));
    const notes = noteText(dry);
    assert.ok(notes.some(n => /「본문 갈림」\): 앞 빈 문단 — 예시마다 다릅니다\(2개 1\/2 · 0개 1\/2\), 그대로 두었습니다/u.test(n)), JSON.stringify(notes));
    assert.ok(notes.some(n => /「장 제목」\): 앞 쪽 나눔\(5\/5\) 적용 · 뒤 빈 문단 — 예시마다 다릅니다\(2개 3\/5 · 1개 2\/5\), 그대로 두었습니다/u.test(n)), JSON.stringify(notes));
    for (const [role, text, fields] of [['칸 항목', '항목 다', ['page_break']], ['본문', '1. 번호 본문', ['number_spacing']], ['칸 항목', '목차', ['letter_spread']]]) {
      const r = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text, writing: d.w(role, { fields }) }] }]);
      assert.match(r.failed?.[0]?.error ?? '', /WRITING_EVIDENCE/u, `${role} ${fields}`);
    }
    assert.deepEqual(await api(`${d.route}/proposals`), before);
    // notes 묶기: 같은 op·역할·문구는 한 줄(문단 n개), 한 호출은 12줄 안
    const grouped = noteText(await m.edit(d.id, [{ op: 'insert', after: 's0/p3', paragraphs: ['제1장 가', '제2장 나', '제3장 다'].map(text => ({ text, writing: d.w('장 제목', { example: 1 }) })) }], { dryRun: true }));
    assert.ok(grouped.some(n => n.startsWith('ops[0] 참고(서식 「장 제목」, 문단 3개): 앞 쪽 나눔(3/3)·뒤 빈 문단 2개(3/3, 2개 더함')), JSON.stringify(grouped));
    const many = noteText(await m.edit(d.id, Array.from({ length: 14 }, (_, i) => ({ op: 'insert', after: 's0/p3', paragraphs: [{ text: `제${i + 1}장 많음`, writing: d.w('장 제목', { example: 1 }) }] })), { dryRun: true }));
    assert.equal(many.filter(n => /참고/u.test(n)).length, 12, JSON.stringify(many));
    assert.match(many.at(-1), /같은 꼴 알림 3줄을 줄였습니다/u);
  });

  await t.test('쓰기: 표 칸 안 — 칸 처음·끝을 넘지 않는 빈 문단', async () => {
    const d = await newDoc({ table: true });
    const cellRef = (await d.working()).tables()[0].cells[0].refs[0];
    const saved = assertSaved(await m.edit(d.id, [{ op: 'insert', after: cellRef, paragraphs: [{ text: '항목 다', writing: d.w('칸 항목') }] }]));
    assert.ok(noteText(saved).some(n => /「칸 항목」\): 앞 빈 문단 1개\(1\/1 — 근거 1건, 1개 더함/u.test(n)), JSON.stringify(saved.notes));
    await d.applyAll(saved);
    const cell = (await d.working()).tables()[0].cells[0];
    assert.equal(cell.text, '기존 칸\n\n항목 다', '앞 빈 문단 하나만 — 칸 끝 뒤에는 더하지 않는다');
  });

  await t.test('지정 skill: attachment_id 생략 · style 만 준 문단 견주기 · 옛 묶음은 조용', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, target());
    const route = `/api/docs/${d.id}`;
    const omitted = [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '제5장 지정', writing: { role: '장 제목', example: 1 } }] }];
    assert.match((await m.edit(d.id, omitted, { dryRun: true })).failed?.[0]?.error ?? '', /attachment_id/u, '지정 skill 이 없으면 attachment_id 가 필요');
    await api(`${route}/agency-skill`, { method: 'PUT', body: { sid } });
    await api(`${route}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '장을 더해 줘', target: { scope: 'document' }, route: 'queue' } });
    const dry = await m.edit(d.id, omitted, { dryRun: true });
    assert.deepEqual(dry.failed || [], [], JSON.stringify(dry));
    assert.ok(noteText(dry).some(n => /앞 쪽 나눔\(3\/3\)·뒤 빈 문단 2개\(3\/3, 1개 더함/u.test(n)), JSON.stringify(dry.notes));
    // writing 없이 역할의 예시 스타일만: 다른 점만 알린다(뒤 빈 문단은 예시끼리 갈려 말하지 않는다)
    const styled = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '제 6 장 스타일만', style: '장제목' }] }], { dryRun: true });
    assert.deepEqual(noteText(styled).filter(n => /참고\(서식/u.test(n)),
      ["ops[0] 참고(서식 「장 제목」): 앞 쪽 나눔(5/5) · 이번 없음 — paragraphs[].writing:{role:'장 제목'} 을 주면 서버가 맞춥니다"]);
    const same = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '제 6 장 맞음', style: '장제목', format: { paragraph: { pageBreakBefore: true } } }] }], { dryRun: true });
    assert.deepEqual(noteText(same).filter(n => /참고\(서식/u.test(n)), [], '같으면 조용');
    const shared = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '본문 스타일만', style: '본문꼴' }] }], { dryRun: true });
    assert.deepEqual(noteText(shared).filter(n => /참고\(서식/u.test(n)), [], '여러 역할이 함께 쓰는 스타일은 견주지 않는다');

    // 옛 묶음(간격 관찰 칸 없음): 같은 묶음에서 spacing 만 지워 가져온다
    const zip = await JSZip.loadAsync(archive);
    const mf = Object.keys(zip.files).find(f => f.endsWith('agency/manifest.json'));
    const manifest = JSON.parse(await zip.file(mf).async('string'));
    for (const r of manifest.writing_roles) for (const s of r.samples) delete s.spacing;
    zip.file(mf, JSON.stringify(manifest));
    const oldBytes = await zip.generateAsync({ type: 'nodebuffer' });
    const imported = await api('/api/chat/skills/import', { method: 'POST', body: oldBytes, headers: { 'x-file-name': 'old.skill' } });
    const oldSid = (imported.skill ?? imported).id;
    assert.ok(oldSid, JSON.stringify(imported));
    const d2 = await uploadDoc(srv.base, srv.tokens.a, target());
    const r2 = `/api/docs/${d2.id}`;
    await api(`${r2}/agency-skill`, { method: 'PUT', body: { sid: oldSid } });
    await api(`${r2}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '장을 더해 줘', target: { scope: 'document' }, route: 'queue' } });
    const quiet = await m.edit(d2.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '제 7 장 옛 묶음', style: '장제목' }] }], { dryRun: true });
    assert.deepEqual(noteText(quiet).filter(n => /참고\(서식/u.test(n)), [], '옛 묶음 → 견주기 조용');
    const oldWrite = assertSaved(await m.edit(d2.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '제7장 옛 묶음', writing: { role: '장 제목', example: 1 } }] }]));
    assert.deepEqual(noteText(oldWrite).filter(n => /참고\(서식/u.test(n)), [], '옛 묶음 → 쓰기도 조용(간격은 건드리지 않는다)');
    const props = (await api(`${r2}/proposals`)).filter(p => receiptPids(oldWrite).includes(p.pid));
    assert.equal(props.length, 1, '빈 문단을 더하지 않았다');
  });
});
