// 기관 서식 학습 = 예시에 역할 스타일을 입혀 저장(2026-12-14 사용자 지시 — '예시를 "스타일"로 적용하여 처음에 기관서식 학습할때 저장한다.
// 굵게·밑줄 같은 글자 강조는 스타일이 아니라 부분 글자 모양이다. 예시에서 쓰는 스타일만, 사용자가 옮기라고 한 스타일은 예시에서 옮겨 온다').
//  ① 역할 문단마다 스타일의 문단·글자 모양을 입히고 문단 일부의 강조는 조각의 글자 모양으로 남긴다(engine/agency/style-from.js applyRoleStyles)
//  ② 작은 차이(줄 간격 등)는 스타일 값으로, 꼴이 다른 문단(정렬·여백·글자 크기·글꼴…)은 남기고 알린다(kept)
//  ③ 예시 작성자가 같은 스타일로 묶은 문단은 그 스타일 문단 대부분이 든 역할로 넓힌다(markByExampleStyle) · 역할 없는 본문 글 문단은 알린다(roleless)
//  ④ 예시에서 쓰이지 않는 스타일은 묶음에서 뺀다 · keep_styles 는 남긴다(server/agency-example.js pruneExampleStyles)
//  ⑤ 서식 점검은 번호가 아니라 값으로 스타일과 견준다(engine/formatting.js sameShapeValues)
//  ⑥ 실제 AI 실행(Claude API, 12-14)에서 본 것: read(view='check', id='dr…')·read(view='targets', id=<첨부>) 가 id 를 조용히 무시하던 것,
//     paper·page_number·section{page_parts_from} 과 예시 넣기를 한 호출에 내면 넣기가 모두 STALE 이던 것, 표 쪽 나눔 NONE 의 영수증 알림(12-25 사용자 결정으로 없앰 — 쪽 나눔은 지시와 서식이 정하고 경고하지 않는다)
// 예시 문서는 시험이 엔진으로 만든 가상 문서(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { formatParagraphs, defineStyle, styleDefinitions, inspectFormatting, sameShapeValues } from '../engine/formatting.js';
import { learnAgencyRoles, pruneExampleStyles } from '../server/agency-example.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const BODY = { char: { font: '함초롬바탕', sizePt: 11 }, paragraph: { align: 'JUSTIFY', leftMarginPt: 10, indentPt: 0, lineSpacing: { type: 'PERCENT', value: 160 } } };

/** 가상 예시: p1 제목 · p2~p4 예시 스타일 「원래 본문」(p2 표본 — 가운데 '강조' 굵게, p3 줄 간격만 다름, p4 정렬이 다름) · p5 「원래 기타」 · 쓰이지 않는 「원래 참고」 */
function example() {
  const doc = loadDoc(blankBytes());
  const at = doc.sections[0].bodyParas.length - 1;
  doc.insertFinalParagraphsAfter(0, at, ['가상 계획 제목', '본문 하나 강조 끝', '본문 둘', '본문 셋', '기타 글 한 줄']);
  if (doc.changes().length) doc.acceptAll();
  defineStyle(doc, { name: '원래 본문', format: BODY });
  defineStyle(doc, { name: '원래 기타', format: { char: { font: '함초롬바탕', sizePt: 10 } } });
  defineStyle(doc, { name: '원래 참고', format: { char: { font: '함초롬바탕', sizePt: 9 } } });
  const id = (name) => styleDefinitions(doc).find((s) => s.name === name).id;
  const r = (i) => `s0/p${at + i}`;
  formatParagraphs(doc, [r(1)], { char: { font: '함초롬돋움', sizePt: 18, bold: true }, paragraph: { align: 'CENTER' } });
  formatParagraphs(doc, [r(2), r(3), r(4)], { styleId: id('원래 본문') });
  formatParagraphs(doc, [r(3)], { paragraph: { lineSpacing: { type: 'PERCENT', value: 163 } } });
  formatParagraphs(doc, [r(4)], { paragraph: { align: 'CENTER' } });
  formatParagraphs(doc, [r(5)], { styleId: id('원래 기타') });
  doc.formatRange(r(2), { char: { bold: true }, start: 6, end: 8 });   // '강조'
  return { doc, r };
}
const styleOf = (doc, ref) => styleDefinitions(doc).find((s) => s.id === inspectFormatting(doc, ref, { fingerprint: false }).styleId)?.name;

test('학습: 역할 문단에 스타일을 입히고 강조는 조각 글자 모양으로 · 줄 간격 차이는 스타일 값 · 정렬이 다른 문단은 남겨 알림 · 예시 스타일로 넓힘 · 역할 없는 글 알림', () => {
  const { doc, r } = example();
  const before = inspectFormatting(doc, r(2), { fingerprint: false });
  const res = learnAgencyRoles(doc, [], [{ name: '예 제목', from: r(1) }, { name: '예 본문', from: r(2) }]);
  // ③ 넓힘 — p3·p4 는 꼴이 표본과 달라 같은 꼴 묶기에 안 잡히지만 작성자가 같은 스타일 「원래 본문」으로 묶었다
  assert.deepEqual(res.widened.map((w) => [w.style, w.role, w.refs]), [['원래 본문', '예 본문', [r(3), r(4)]]]);
  for (const i of [2, 3, 4]) assert.equal(styleOf(doc, r(i)), '예 본문', `${r(i)} 은 역할 스타일`);
  assert.equal(styleOf(doc, r(1)), '예 제목');
  // ① 강조는 조각으로 — '강조' 만 굵고 나머지는 굵지 않다, 글자 크기·글꼴은 스타일 그대로
  const after = inspectFormatting(doc, r(2), { fingerprint: false });
  assert.equal(after.text, before.text);
  const boldText = after.runs.filter((x) => x.char.bold).map((x) => x.text).join('');
  assert.equal(boldText, '강조', JSON.stringify(after.runs.map((x) => [x.text, x.char.bold])));
  assert.ok(after.runs.every((x) => x.char.sizePt === 11 && x.char.font === '함초롬바탕'), JSON.stringify(after.runs.map((x) => x.char)));
  // ② 줄 간격 163 → 스타일 160 · 정렬이 다른 p4 는 가운데 그대로 남기고 알림
  assert.deepEqual(inspectFormatting(doc, r(3), { fingerprint: false }).paragraph.lineSpacing, { type: 'PERCENT', value: 160 });
  assert.equal(inspectFormatting(doc, r(4), { fingerprint: false }).paragraph.align, 'CENTER');
  assert.deepEqual(res.applied.kept.map((k) => [k.name, k.refs]), [['예 본문', [r(4)]]]);
  assert.match(res.applied.kept[0].what.join('·'), /정렬/);
  // ③ 역할 없는 본문 글 = 예시 스타일별
  assert.deepEqual(res.applied.roleless.map((x) => [x.style, x.refs]), [['원래 기타', [r(5)]]]);
  // ⑤ 점검은 값으로 견준다 — 스타일을 입힌 문단은 스타일과 같고, 남긴 문단은 다르다
  const def = (name) => styleDefinitions(doc).find((s) => s.name === name);
  const shape = (ref) => inspectFormatting(doc, ref, { fingerprint: false });
  assert.equal(sameShapeValues(doc.header, 'paraPr', shape(r(3)).paraPrId, def('예 본문').paraPrId), true);
  assert.equal(sameShapeValues(doc.header, 'paraPr', shape(r(4)).paraPrId, def('예 본문').paraPrId), false);
  // ④ 쓰이지 않는 스타일은 빼고, keep_styles 는 남긴다 · 없는 이름은 있는 스타일 목록과 함께 거절
  assert.throws(() => pruneExampleStyles(doc, [], [{ style: '없는 스타일' }], ['예 제목', '예 본문']), (e) => e.code === 'NO_STYLE' && /있는 스타일/.test(e.message));
  assert.throws(() => pruneExampleStyles(doc, [], [{ style: '원래 참고', example: 3 }], ['예 제목', '예 본문']), (e) => e.code === 'NO_EXAMPLE' && /keep_styles\[0\]/.test(e.message));
  const pruned = pruneExampleStyles(doc, [], [{ style: '원래 참고' }], ['예 제목', '예 본문']);
  const names = styleDefinitions(doc).map((s) => s.name);
  assert.ok(pruned.removed > 0);
  for (const keep of ['예 제목', '예 본문', '원래 기타', '원래 참고']) assert.ok(names.includes(keep), `${keep} 남음 — ${names.join(',')}`);
  assert.ok(!names.includes('원래 본문'), '모든 문단이 역할로 옮겨 쓰이지 않게 된 예시 스타일은 뺀다');
  assert.deepEqual(pruned.kept.map((k) => k.name), ['원래 참고']);
  // 스타일 번호를 다시 매긴 뒤에도 문단은 같은 스타일 이름
  for (const i of [2, 3, 4]) assert.equal(styleOf(doc, r(i)), '예 본문');
  assert.equal(styleOf(doc, r(5)), '원래 기타');
});

test('학습: 표본·peers 가 한 예시 스타일을 여러 역할로 나눴으면 대부분인 역할로만 넓히고 이미 적힌 문단은 그대로', () => {
  const { doc, r } = example();
  // p2 표본 「예 본문」, p3 은 peers 로 「예 참고」 — 「원래 본문」 문단에 적힌 역할이 1 : 1 이라 넓히지 않는다(p4 는 역할 없음)
  const res = learnAgencyRoles(doc, [], [{ name: '예 본문', from: r(2) }, { name: '예 참고', from: r(3), peers: [r(3)] }]);
  assert.deepEqual(res.widened, []);
  assert.equal(styleOf(doc, r(3)), '예 참고');
  // 제목(p1 — 역할을 주지 않음)·p4·p5 는 역할 없는 본문 글로 알린다(예시 스타일별)
  assert.deepEqual(res.applied.roleless.map((x) => [x.style, x.refs]).sort(), [['바탕글', [r(1)]], ['원래 기타', [r(5)]], ['원래 본문', [r(4)]]].sort());
});

test('학습: 바탕 조각 고르기 — 스타일 꼴 조각이 가장 많은 조각의 절반 이상이면 그 조각이 바탕(일부 자간은 남는다) · 긴 글이 다른 크기면 꼴이 다른 문단으로 알린다', () => {
  const { doc, r } = example();
  // p3: 앞 10자 = 스타일 꼴(11pt) · 뒤는 자간 −3 — 바탕은 스타일 꼴 조각, 자간 조각은 그대로
  doc.insertFinalParagraphsAfter(0, Number(r(5).split('/p')[1]), ['일이삼사오육칠팔구십 일이삼사오육칠팔구십일이', '일이삼사오육칠팔구십 일이삼사오육칠팔구십일이삼사오육칠팔구십']);
  if (doc.changes().length) doc.acceptAll();
  const id = (name) => styleDefinitions(doc).find((s) => s.name === name).id;
  formatParagraphs(doc, [r(6), r(7)], { styleId: id('원래 본문') });
  doc.formatRange(r(6), { char: { spacingPct: -3 }, start: 11, end: 23 });
  doc.formatRange(r(7), { char: { sizePt: 14 }, start: 11, end: 31 });
  const res = learnAgencyRoles(doc, [], [{ name: '예 본문', from: r(2), peers: [r(6), r(7)] }]);
  const six = inspectFormatting(doc, r(6), { fingerprint: false }).runs;
  assert.deepEqual(six.map((x) => [x.text, x.char.spacingPct ?? 0]).filter(([t]) => t.trim()), [['일이삼사오육칠팔구십 ', 0], ['일이삼사오육칠팔구십일이', -3]], JSON.stringify(six.map((x) => [x.text, x.char])));
  // p7: 스타일 꼴 10자 · 14pt 20자 — 글자 크기가 다른 문단으로 남기고 알린다(예전: 짧은 스타일 꼴 조각을 바탕으로 잡아 알림 없이 넘어갔다 — 검증 지적 A)
  const kept = res.applied.kept.find((k) => k.name === '예 본문');
  assert.ok(kept?.refs.includes(r(7)) && kept.what.includes('글자 크기'), JSON.stringify(res.applied.kept));
  assert.ok(!kept.refs.includes(r(6)));
});

test('임시 서버: 기관 서식 학습 영수증 · 같은 호출의 용지·쪽 번호·머리말 옮기기 뒤 예시 넣기가 따라간다 · id 로 준 dry_run·첨부 · 표 쪽 나눔 NONE 은 경고 없이', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const exBytes = makeAgency('A').bytes;
  const ex = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(exBytes), '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(ex.id, lrid);
  const exDoc = loadDoc(exBytes);
  const unused = styleDefinitions(exDoc).find((x) => x.name === '&참고문헌')?.name;
  assert.ok(unused, '표준서식 틀에서 만든 예시에 쓰이지 않는 &참고문헌 스타일이 있다');
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '가상A 큰 항목', from: 's0/p2' }, { name: '가상A 작은 항목', from: 's0/p3' }], keep_styles: [{ style: unused }],
    skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }, { name: '자료 표', from: 's0/p13', use: '붙임 자료 표' }] }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved));
  const notes = JSON.stringify(saved.skills?.[0]?.notes || []);
  assert.match(notes, /역할 스타일을 입혔다/);
  assert.match(notes, /옮겨 둔 스타일/);

  // 새 문서: 예시 첨부 + 한 호출에 paper·page_number·section{page_parts_from} + 뼈대 넣기 둘(dry_run) — 넣기가 STALE 이 되지 않는다
  const d = await uploadDoc(srv.base, srv.tokens.a, blankBytes(), '새 문서.hwpx');
  const D = `/api/docs/${d.id}`;
  const att = await A(`${D}/attachments`, { method: 'POST', body: Buffer.from(exBytes), headers: { 'x-file-name': encodeURIComponent('가상A 예시.hwpx') } });
  const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로 새 문서를 써 줘', mode: 'edit', route: 'queue', skills: [(await A('/api/chat/skills')).skills.find((k) => k.name === '가상A').id] } });
  const rid = turn.thread.turns.at(-1).rid; await m.task(d.id, rid);
  await m.edit(d.id, [{ op: 'skill_assign', skill: '가상A' }], { rid, attempt: 1 });
  const ops = [
    { op: 'paper', section: 0, width_mm: 210, height_mm: 297, orientation: 'portrait', margins: { left: 22, right: 22, top: 16, bottom: 16, header: 10, footer: 10, gutter: 0 } },
    { op: 'page_number', section: 0, position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' },
    { op: 'section', section: 0, page_parts_from: { attachment_id: att.aid, section: 0 } },
    { op: 'skeleton', after: 's0/p0', name: '제목 상자' },
    { op: 'skeleton', after: 's0/p0', name: '자료 표' },
  ];
  const dry = await m.edit(d.id, ops, { rid, attempt: 1, dryRun: true });
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, `dry_run 반영 검사: ${String(JSON.stringify(dry.apply_failed || dry.failed)).slice(0, 800)}`);
  assert.ok(dry.dry_run_id);

  // id 에 준 dry_run 번호 = 그 사본(예전: id 를 무시하고 저장한 문서를 읽었다)
  const byId = await m.read(d.id, { view: 'text', id: dry.dry_run_id });
  const byArg = await m.read(d.id, { view: 'text', dry_run_id: dry.dry_run_id });
  assert.equal(JSON.stringify(byId), JSON.stringify(byArg));
  assert.match(JSON.stringify(byId), /dry_run/);
  await assert.rejects(m.read(d.id, { view: 'text', id: dry.dry_run_id, dry_run_id: 'dr0000000000' }), (e) => e.code === 'BAD_ARGS' && /다르다/.test(e.message));
  const checkById = await m.read(d.id, { view: 'check', id: dry.dry_run_id });
  const checkByArg = await m.read(d.id, { view: 'check', dry_run_id: dry.dry_run_id });
  assert.equal(JSON.stringify(checkById), JSON.stringify(checkByArg));

  // 첨부 문서의 편집 대상(예전: 0건 — 빈 새 문서를 읽었다)
  const targets = JSON.stringify(await m.read(d.id, { view: 'targets', id: att.aid }));
  assert.match(targets, /가상기관 A/);
  assert.doesNotMatch(targets, /편집 대상 0건/);
  assert.match(targets, new RegExp(`첨부 ${att.aid}`));

  // 저장 뒤 표 쪽 나눔 NONE — 막지 않고 경고도 하지 않는다([2026-12-25(9)] 사용자 결정. 그 전에는 '제목이 쪽 끝에 남는다'고 알렸다)
  const savedOps = await m.call('edit', { doc_id: d.id, request_id: rid, expected_attempt: 1, dry_run_id: dry.dry_run_id });
  assert.ok(!savedOps.failed?.length, JSON.stringify(savedOps).slice(0, 800));
  const pending = (await A(`${D}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid);
  for (const p of pending) { const res = await A.res(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); assert.equal(res.status, 200, `#${p.pid} ${JSON.stringify(res.data).slice(0, 300)}`); }
  const cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  assert.equal(cur.tables().length, 2, '두 뼈대가 모두 반영됐다');
  const key = cur.tables()[1].key;
  const r2 = await m.edit(d.id, [{ op: 'table_edit', table: key, ops: [{ op: 'table', page_break: 'NONE' }] }], { rid, attempt: 1 });
  assert.doesNotMatch(JSON.stringify(r2.notes || []), /쪽 나눔을 NONE|쪽 끝에 남/);
});
