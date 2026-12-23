// 새 표·그림의 제목·주석·단위 줄 — AI 가 정하지 않았을 때만 서버가 기관 서식 예시 꼴로 쓴다(2026-12-22 사용자 지시
// 'AI가 정하지 않았을때 서버가 예시에 맞춰 정하게 하고 AI가 정했다면 그대로 … AI가 정한것을 서버가 바꾸는일은 절대 없어야함').
//   · 서버는 스타일 정의를 고치지 않는다 — 새로 쓰는 문단의 글자·정렬만(engine/agency/object-look.js, server/object-look.js)
//   · AI 가 정한 스타일은 언제 정했든(같은 호출의 앞·뒤, 앞 요청, 반영 전 제안, 크기만, 틀과 같은 값) 그대로 · 뒤에 정하면 이미 쓴 제목에도 AI 의 값이 선다
// 예시 문서는 새 문서 틀에 엔진으로 만든다(실제 기관 문서 아님). 임시 서버·모의 AI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { charShapeProps, defineStyle, formatParagraphs, inspectFormatting, styleDefinitions } from '../engine/formatting.js';
import { exampleObjectLook, openObjectStyles, OWN_OBJECT_STYLES } from '../engine/agency/object-look.js';
import { decidedObjectStyles } from '../server/object-look.js';
import { formatCheck } from '../server/format-check.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const HFT = '한양신명조'; const KOPUB = 'KoPubWorld돋움체 Light';
const blankDoc = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const styleOf = (doc, name) => styleDefinitions(doc).find((s) => s.name === name);
const look = (c) => `${c.font} ${c.sizePt}${c.bold ? ' 굵게' : ''}`;
const defined = (doc, name) => look(charShapeProps(doc, styleOf(doc, name).charPrId));
/** 예시: 본문은 한양신명조 11pt, 표는 있고 제목은 없다(captioned 면 돋움 13pt 굵게 가운데 제목) */
function example({ captioned = false } = {}) {
  const doc = blankDoc();
  const id = defineStyle(doc, { name: '예시 본문', format: { char: { font: HFT, sizePt: 11 } } }).id;
  doc.insertFinalParagraphsAfter(0, 0, ['여름철 보도에서 보행자가 느끼는 더위는 기온뿐 아니라 복사와 바람에 따라 달라진다. '.repeat(3), '가로수 그늘은 복사를 줄인다.']);
  formatParagraphs(doc, ['s0/p1', 's0/p2'], { styleId: id });
  doc.insertTableAfter(0, 2, { rows: [['구분', '값'], ['가', '1']], headerRows: 1, ...(captioned ? { caption: '예시 표 제목' } : {}) });
  if (captioned) formatParagraphs(doc, ['s0/p3/n0'], { char: { font: '돋움', sizePt: 13, bold: true }, paragraph: { align: 'CENTER' } });
  return doc;
}

test('엔진: 틀 값 그대로인 스타일만 연다 — 하나라도 다르거나 AI 가 이름을 적었으면 닫는다 · 정의는 그대로', () => {
  const tpl = blankDoc(); const names = (doc, decided) => [...openObjectStyles(doc, tpl, decided).values()].sort();
  assert.deepEqual(names(blankDoc()), [...OWN_OBJECT_STYLES].sort());
  const sized = blankDoc(); defineStyle(sized, { name: '&표제목', update: true, format: { char: { sizePt: 13 } } });
  assert.ok(!names(sized).includes('&표제목'), '크기만 정했어도 그대로 둔다');
  const aligned = blankDoc(); defineStyle(aligned, { name: '&표주석', update: true, format: { paragraph: { align: 'RIGHT' } } });
  assert.ok(!names(aligned).includes('&표주석'), '정렬만 정했어도 그대로 둔다');
  assert.ok(!names(blankDoc(), new Set(['&그림제목'])).includes('&그림제목'));
  // 이름이 겹친 스타일은 손대지 않는다(들이기도 막지 않는다)
  const twice = blankDoc(); const one = styleOf(twice, '&표제목'); const other = defineStyle(twice, { name: '겹침', baseStyle: '&표제목' });
  twice.header.xml = twice.header.xml.replace('name="겹침"', 'name="&amp;표제목"'); assert.ok(one && other);
  assert.ok(!names(twice).includes('&표제목'));
});

test('엔진: 예시 꼴 — 제목이 없으면 본문 글꼴만, 있으면 그 제목의 글꼴·크기·굵게·정렬', () => {
  const plain = exampleObjectLook(example()); assert.deepEqual([plain.font, plain.table, plain.figure], [HFT, null, null]);
  const cap = exampleObjectLook(example({ captioned: true })).table;
  assert.deepEqual([cap.char.font, cap.char.sizePt, cap.char.bold, cap.align], ['돋움', 13, true, 'CENTER']);
});

test('제안에서 모으기: define·update 로 적은 이름 — 대기·반영만(거절·거둠은 아님)', () => {
  const p = (status, ops) => ({ status, pageLayout: { ops } }); const up = (name) => [{ op: 'styles', update: [{ name }] }];
  const meta = { proposals: [p('applied', up('&표제목')), p('pending', up(' &표주석 ')), p('rejected', up('&표단위')), p('applied', [{ op: 'styles', define: [{ name: '새 이름' }] }]), { status: 'applied', type: 'insert' }] };
  assert.deepEqual([...decidedObjectStyles(meta)].sort(), ['&표제목', '&표주석'].sort()); assert.equal(decidedObjectStyles({}).size, 0);
  assert.deepEqual([...decidedObjectStyles({ proposals: [p('applied', [{ op: 'styles', import: 'standard' }])] })], [...OWN_OBJECT_STYLES], '표준서식을 들이면 네 스타일을 고른 것');
  assert.deepEqual([...decidedObjectStyles({ proposals: [p('applied', [{ op: 'styles', import: { attachment_id: 'a1', only: ['예시 본문', '&그림제목'] } }])] })], ['&그림제목'], '콕 집어 들인 것');
});

test('임시 서버: 서버는 정하지 않은 것만 예시대로, AI 가 정한 것은 언제 정했든 그대로', { timeout: 240000 }, async (t) => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } }); t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3ObjectLook' }); t.after(() => m.close()); const api = srv.api('a');
  const bundleOf = async (doc, name) => { const src = await uploadDoc(srv.base, srv.tokens.a, saveDoc(doc)); const r = await m.edit(src.id, [{ op: 'skill_save', name, instructions: '## 톤앤매너\n- 개조식', styles: [{ name: '예시 본문', from: 's0/p1' }] }]); assert.deepEqual(r.failed || [], [], JSON.stringify(r)); return { sid: r.skills[0].skill.id, bytes: Buffer.from((await api.res(`/api/chat/skills/${r.skills[0].skill.id}/export`)).data) }; };
  const plain = await bundleOf(example(), '제목 없는 서식'); const captioned = await bundleOf(example({ captioned: true }), '제목 있는 서식');
  const open = async (bundle, start = blankDoc()) => {
    start.insertFinalParagraphsAfter(0, 0, ['첫 문단', '끝 문단']); const d = await uploadDoc(srv.base, srv.tokens.a, saveDoc(start)); const route = `/api/docs/${d.id}`;
    const aid = (await api(`${route}/attachments`, { method: 'POST', body: bundle.bytes, headers: { 'x-file-name': 'look.skill' } })).aid;
    const file = async () => loadDoc(Buffer.from((await api.res(`${route}/file?kind=working`)).data));
    const rids = new Map(); let rid = null;
    /** 새 요청 하나로 낸다 → 그 제안 번호들 */
    const edit = async (...ops) => { const r = await api(`${route}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '써 줘', target: { scope: 'document' }, route: 'queue' } }); rid = r.request.rid; await m.task(d.id, rid); const out = receiptPids(assertSaved(await m.edit(d.id, ops, { rid, attempt: 1, done: '냈습니다' }))); rids.set(out.join(), rid); return out; };
    /** 그 요청의 [모두 반영] */
    const apply = async (pids) => { const r = await api(`${route}/requests/${rids.get(pids.join())}/resolve`, { method: 'POST', body: { apply: 'rest' } }); assert.ok(!r.failed?.length && !r.counts?.failed, JSON.stringify(r).slice(0, 600)); };
    const one = (pid) => api(`${route}/proposals/${pid}/apply`, { method: 'POST', body: {} }).then(() => 'ok', (e) => /"error":"([A-Z_]+)"/.exec(e.message)?.[1] || e.message);
    return { id: d.id, route, file, edit, apply, one, both: async (...ops) => { const pids = await edit(...ops); await apply(pids); return pids; }, IMP: { op: 'styles', import: { attachment_id: aid, resource: 'agency/example.hwpx' } } };
  };
  const TABLE = { op: 'table', after: 's0/p1', rows: [['구분', '값'], ['가', '1']], header_rows: 1, caption: '보행자 수', unit: '명', notes: ['자료: 가상 조사'] };
  const up = (char) => ({ op: 'styles', update: [{ name: '&표제목', char }] });
  /** 표 제목·주석·단위 줄에 실제로 쓴 글자 */
  const used = (doc) => { const o = {}; const names = new Map(styleDefinitions(doc).map((s) => [String(s.id), s.name])); for (const sec of doc.sections) for (const p of sec.paras) { const f = inspectFormatting(doc, p.ref, { fingerprint: false }); const n = names.get(String(f.styleId)); if (!OWN_OBJECT_STYLES.includes(n)) continue; const r = f.runs.filter((x) => /[가-힣]/u.test(x.text)).at(-1); if (r) o[n] = `${look(r.char)} ${f.paragraph.align}`; } return o; };
  const STD = Object.fromEntries(OWN_OBJECT_STYLES.map((n) => [n, defined(blankDoc(), n)]));

  await t.test('정하지 않음 → 예시 본문 글꼴(크기·정렬은 틀 그대로) · 스타일 정의는 한 글자도 바뀌지 않는다', async () => {
    const d = await open(plain); await d.both(d.IMP, TABLE); const doc = await d.file(); const u = used(doc);
    assert.deepEqual(u, { '&표제목': `${HFT} 10 JUSTIFY`, '&표주석': `${HFT} 9 LEFT`, '&표단위': `${HFT} 9 RIGHT` });
    for (const n of OWN_OBJECT_STYLES) assert.equal(defined(doc, n), STD[n], `${n} 의 정의`);
  });
  await t.test('서식 점검은 서버가 입힌 예시 글꼴을 덧준 글자 모양으로 세지 않는다(사람이 크기까지 덧준 줄은 센다)', async () => {
    const d = await open(plain); await d.both(d.IMP, TABLE, { ...TABLE, after: 's0/p2', caption: '차로 수' }); const doc = await d.file(); const over = (x) => formatCheck(x, { roles: new Set(['예시 본문', '&표단위']) }).items.filter((i) => i.kind === 'style_override' || i.code === 'style_override' || /덧줬다/.test(i.text));
    const units = doc.sections[0].bodyParas.map((p) => p.ref).filter((r) => styleDefinitions(doc).find((s) => String(s.id) === String(inspectFormatting(doc, r).styleId))?.name === '&표단위'); assert.equal(units.length, 2);
    assert.doesNotMatch(JSON.stringify(over(doc)), /글자 모양을 덧줬다/); formatParagraphs(doc, units, { char: { sizePt: 14 } }); assert.match(JSON.stringify(over(doc)), /글자 모양을 덧줬다/);
  });
  await t.test('예시에 제목이 있으면 그 꼴', async () => { const d = await open(captioned); await d.both(d.IMP, TABLE); assert.equal(used(await d.file())['&표제목'], '돋움 13 굵게 CENTER'); });
  await t.test('기관 서식이 없는 문서는 예전 그대로', async () => { const d = await open(plain); await d.both(TABLE); assert.match(used(await d.file())['&표제목'], new RegExp(`^${KOPUB} 10`)); });

  const AI = { font: '바탕', bold: true };
  for (const [name, run] of [
    ['같은 op', (d) => d.both({ ...d.IMP, ...up(AI), op: 'styles' }, TABLE)],
    ['한 호출 — 들이기 앞', (d) => d.both(up(AI), d.IMP, TABLE)],
    ['한 호출 — 표 뒤', (d) => d.both(d.IMP, TABLE, up(AI))],
    ['앞 요청에서 정하고 나중에 들임', async (d) => { await d.both(up(AI)); await d.both(d.IMP); await d.both(TABLE); }],
    ['표를 넣은 뒤 다음 요청에서 정함', async (d) => { await d.both(d.IMP); await d.both(TABLE); await d.both(up(AI)); }],
  ]) await t.test(`AI 가 정함(${name}) → AI 의 값`, async () => { const d = await open(plain); await run(d); const doc = await d.file(); assert.match(used(doc)['&표제목'], /^바탕 10 굵게/); assert.equal(defined(doc, '&표제목'), '바탕 10 굵게'); });

  await t.test('예시 꼴로 쓴 제목이 있는 문서에서 [새 표 → 스타일 수정] → 앞 제목도 새 제목도 AI 의 값(서버가 고른 꼴은 정한 값이 아니다)', async () => {
    for (const bundle of [plain, captioned]) {
      const d = await open(bundle); await d.both(d.IMP, TABLE); assert.doesNotMatch(used(await d.file())['&표제목'], /^바탕/); await d.both({ ...TABLE, after: 's0/p1', caption: '차로 수' }, up(AI)); const doc = await d.file(); const id = String(styleOf(doc, '&표제목').id);
      const all = doc.sections[0].paras.filter((p) => String(inspectFormatting(doc, p.ref, { fingerprint: false }).styleId) === id).map((p) => look(charShapeProps(doc, inspectFormatting(doc, p.ref, { fingerprint: false }).runs.filter((x) => /[가-힣]/u.test(x.text)).at(-1).charPrId)));
      assert.equal(all.length, 2); for (const x of all) assert.match(x, /^바탕 \d+ 굵게$/);
    }
  });
  await t.test('AI 가 준 그림·표의 정렬은 같은 호출의 문단 스타일 수정이 덮지 않는다', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="180" height="80" fill="#88aacc"/></svg>'; const cell = { height_mm: 8 };
    for (const op of [{ op: 'figure', after: 's0/p1', svg, width_mm: 60, align: 'RIGHT' }, { op: 'table', after: 's0/p1', rows: [['가', '나'], ['1', '2']], look: { kind: 'grid', align: 'RIGHT', header_rows: 1, header: [{ cells: [cell, cell] }], body: { cells: [cell, cell] } } }]) {
      const d = await open(plain); await d.both(op, { op: 'styles', update: [{ name: '바탕글', paragraph: { align: 'CENTER' } }] }); const doc = await d.file();
      assert.deepEqual(doc.sections[0].bodyParas.slice(1).map((p) => inspectFormatting(doc, p.ref).paragraph.align), ['CENTER', 'RIGHT', 'CENTER']);
    }
  });
  await t.test('크기만 정함 → 그 스타일 그대로(글꼴도 손대지 않는다), 정하지 않은 주석은 예시대로', async () => { const d = await open(plain); await d.both(up({ sizePt: 13 })); await d.both(d.IMP, TABLE); const u = used(await d.file()); assert.match(u['&표제목'], new RegExp(`^${KOPUB} 13`)); assert.match(u['&표주석'], new RegExp(`^${HFT}`)); });
  await t.test('틀과 같은 값으로 정함 → 그대로', async () => { const d = await open(plain); await d.both(up({ font: KOPUB })); await d.both(d.IMP); await d.both(TABLE); assert.match(used(await d.file())['&표제목'], new RegExp(`^${KOPUB} 10`)); });
  await t.test('반영 전인 AI 의 정의가 있으면 기다린다 — 표만 먼저 반영하면 서버는 꼴을 정하지 않는다', async () => {
    const d = await open(plain); await d.both(d.IMP); await d.edit(up(AI)); await d.both(TABLE); const u = used(await d.file());
    assert.match(u['&표제목'], new RegExp(`^${KOPUB} 10`)); assert.match(u['&표주석'], new RegExp(`^${HFT}`), 'AI 가 적지 않은 스타일은 예시대로');
  });
  await t.test('같은 요청의 들이기보다 표를 먼저 반영해도 예시대로', async () => { const d = await open(plain); const pids = await d.edit(d.IMP, TABLE); const list = await api(`${d.route}/proposals`); const table = list.find((p) => pids.includes(p.pid) && p.type === 'table'); assert.equal(await d.one(table.pid), 'ok'); assert.match(used(await d.file())['&표제목'], new RegExp(`^${HFT} 10`)); });
  await t.test('들이기가 대기 중인 AI 의 정의를 STALE 로 만들지 않는다', async () => { const d = await open(plain); const style = await d.edit(up(AI)); await d.both({ ...d.IMP, apply_now: true }); await d.apply(style); await d.both(TABLE); assert.match(used(await d.file())['&표제목'], /^바탕 10 굵게/); });
  await t.test('AI 가 표준서식 스타일을 들이면 표준서식 그대로', async () => { const d = await open(captioned); await d.both(d.IMP, { op: 'styles', import: 'standard' }, TABLE); const u = used(await d.file()); assert.match(u['&표제목'], new RegExp(`^${KOPUB} 10`)); assert.match(u['&표주석'], new RegExp(`^${KOPUB} 9`)); });
  await t.test('서식을 지정만 하고 묶음이 첨부되지 않은 문서도 예시대로 — AI 가 정했으면 그대로', async () => {
    for (const [ops, want] of [[[], `${HFT} 10`], [[up(AI)], '바탕 10 굵게']]) {
      const start = blankDoc(); start.insertFinalParagraphsAfter(0, 0, ['첫 문단', '끝 문단']); const d = await uploadDoc(srv.base, srv.tokens.a, saveDoc(start)); const route = `/api/docs/${d.id}`;
      await api(`${route}/agency-skill`, { method: 'PUT', body: { sid: plain.sid } }); assert.equal((await api(`${route}/attachments`).catch(() => [])).length || 0, 0, '첨부가 없는 문서(이 시험의 전제)');
      for (const op of [...ops, TABLE]) for (const pid of receiptPids(assertSaved(await m.edit(d.id, [op])))) await api(`${route}/proposals/${pid}/apply`, { method: 'POST', body: {} });
      assert.ok(used(loadDoc(Buffer.from((await api.res(`${route}/file?kind=working`)).data)))['&표제목'].startsWith(want), want);
    }
  });
  await t.test('AI 가 그 스타일 이름으로 직접 쓴 글은 스타일 그대로', async () => { const d = await open(plain); await d.both(d.IMP); await d.both({ op: 'insert', after: 's0/p1', paragraphs: [{ text: '직접 쓴 주석', style: '&표주석' }] }); assert.equal(used(await d.file())['&표주석'], `${KOPUB} 9 LEFT`); });
  await t.test('표를 되돌리면 본문·정의가 표 넣기 전과 같다', async () => { const d = await open(plain); await d.both(d.IMP); const before = await d.file(); const pids = await d.edit(TABLE); await d.apply(pids); for (const pid of pids) await api(`${d.route}/proposals/${pid}/undo`, { method: 'POST', body: {} }); const after = await d.file(); const paras = (doc) => doc.sections[0].bodyParas.map((p) => { const f = inspectFormatting(doc, p.ref, { fingerprint: false }); return [f.text, f.styleId, f.paraPrId, f.runs.map((r) => [r.text, r.charPrId])]; }); assert.deepEqual(paras(after), paras(before), '요청 기록 메모 말고는 같다'); assert.equal(after.tables().length, 0); for (const n of OWN_OBJECT_STYLES) assert.equal(defined(after, n), STD[n]); });
});
