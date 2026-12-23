// 스타일을 다루는 제안은 그 사이 문서가 바뀌었다고 막지 않는다(2026-12-23 사용자 지시 '막는 것 모두 풀고'). 스타일만 골라 되돌리는 기능은 두지 않는다(같은 날 사용자 결정).
//   · 제안한 뒤 AI·사람이 직접 정한 값은 덮지 않는다(server/style-follow.js)
//   · 다른 요청이 바꾼 스타일 값을 바꾸면 알린다 · 같은 요청은 반영 차례와 상관없이 뒤에 낸 값이 이긴다
// 임시 서버·모의 AI·새 문서 틀(실제 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { charShapeProps, copyFormattingBatch, formatParagraphs, formatRange, inspectFormatting, namedStyle, styleDefinitions, styleUsage } from '../engine/formatting.js';
import { editPageLayout } from '../engine/page-layout.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const T = '&표제목'; const N = '&표주석';
const up = (name, char, paragraph) => ({ op: 'styles', update: [{ name, ...(char ? { char } : {}), ...(paragraph ? { paragraph } : {}) }] });
const table = (after, caption = '새 표') => ({ op: 'table', after, rows: [['구분', '값'], ['가', '1']], header_rows: 1, caption });
const ins = (after, text, more = {}) => ({ op: 'insert', after, paragraphs: [{ text, ...more }] });
const big = { format: { char: { sizePt: 14 } } };
/** 문서의 모든 문단 꼴(메모 빼고) — 글·스타일 이름·글자마다의 값·문단 값 */
const shape = (doc) => { const names = new Map(styleDefinitions(doc).map((s) => [String(s.id), s.name])); return doc.sections.flatMap((sec) => sec.paras.filter((p) => p.container !== 'hp:fieldBegin').map((p) => { const f = inspectFormatting(doc, p.ref, { fingerprint: false }); return [names.get(String(f.styleId)), f.runs.map((r) => { const c = charShapeProps(doc, r.charPrId); return [r.text, c.font, c.sizePt, c.bold, c.color]; }), f.paragraph.align, f.paragraph.lineSpacing.value]; })); };
const rows = (doc, name) => { const st = styleDefinitions(doc).find((s) => s.name === name); return (styleUsage(doc).get(st?.id) || []).map((ref) => { const f = inspectFormatting(doc, ref, { fingerprint: false }); return `${f.runs.map((r) => r.text).join('').trim()} ${f.runs.filter((r) => r.text.trim()).map((r) => { const c = charShapeProps(doc, r.charPrId); return `${c.sizePt}${c.bold ? '굵게' : ''}`; }).filter((x, i, a) => x !== a[i - 1]).join('/')}`; }); };
const def = (doc, name) => { const st = styleDefinitions(doc).find((s) => s.name === name); const c = st && charShapeProps(doc, st.charPrId); return c && `${c.sizePt}${c.bold ? '굵게' : ''}`; };

test('스타일 수정: 막지 않고, 직접 정한 값은 지킨다', { timeout: 240000 }, async (t) => {
  const srv = await startServer({}); t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3StyleFree' }); t.after(() => m.close()); const api = srv.api('a');
  const open = async (...prep) => {
    const start = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))); start.insertFinalParagraphsAfter(0, 0, ['첫 문단', '둘째 문단', '셋째 문단', '끝 문단']);
    const d = await uploadDoc(srv.base, srv.tokens.a, saveDoc(start)); const route = `/api/docs/${d.id}`; const file = async () => loadDoc(Buffer.from((await api.res(`${route}/file?kind=working`)).data));
    const ask = async (...calls) => { const rid = (await api(`${route}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '써 줘', target: { scope: 'document' }, route: 'queue' } })).request.rid; await m.task(d.id, rid); const pids = []; for (const [i, ops] of calls.entries()) pids.push(receiptPids(assertSaved(await m.edit(d.id, ops, { rid, attempt: 1, ...(i === calls.length - 1 ? { done: '냈습니다' } : {}) })))); return { rid, pids: pids.flat() }; };
    const all = async ({ rid }) => (await api(`${route}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } })).results.filter((x) => !x.ok).map((x) => x.code);
    const both = async (...ops) => { const r = await ask(ops); assert.deepEqual(await all(r), []); return r; };
    const act = (pid, action) => api(`${route}/proposals/${pid}/${action}`, { method: 'POST', body: {} }).then(() => 'ok', (e) => /"error":"([A-Z_]+)"/.exec(e.message)?.[1] || e.message);
    const list = () => api(`${route}/proposals`); const note = async (pid) => (await list()).find((p) => p.pid === pid)?.applyNote?.text; for (const ops of prep) await both(...ops);
    return { route, file, ask, all, both, act, list, note };
  };
  const NOTES = [[ins('s0/p1', '큰 주석', { style: N, ...big })], [ins('s0/p1', '보통 주석', { style: N })], [{ op: 'insert', after: 's0/p1', paragraphs: [{ runs: [{ text: '섞인 ' }, { text: '주석', char: { sizePt: 14 } }], style: N }] }]];   // → 섞인·보통·큰

  // ── 막지 않기 ──
  for (const [name, ops, want] of [
    ['그 스타일을 쓰는 새 표', [table('s0/p4')], ['[표 1] 있던 표 13', '[표 2] 새 표 13']], ['앞에 관계없는 글', [ins('s0/p1', '보통 글')], null], ['앞 문단 지우기', [{ op: 'delete_paragraphs', at: 's0/p1' }], null],
    ['쪽 번호', [{ op: 'page_number', section: 0, position: 'BOTTOM_CENTER' }], null], ['머리말', [{ op: 'header', section: 0, text: '머리말' }], null], ['용지 여백', [{ op: 'paper', section: 0, margins: { left: 25, right: 25 } }], null], ['구역 나누기', [{ op: 'split_section', before_ref: 's0/p5' }], null],
    ['그 스타일로 바꾼 문단', [{ op: 'format', at: 's0/p5', style: T }], null],
  ]) await t.test(`다른 요청이 먼저: ${name} → 반영된다`, async () => { const d = await open([table('s0/p2', '있던 표')]); const r = await d.ask([up(T, { sizePt: 13 })]); await d.both(...ops); assert.deepEqual(await d.all(r), []); const got = rows(await d.file(), T); assert.ok(got.length && got.every((x) => /13$/.test(x)), got.join(' · ')); if (want) assert.equal(got.length, want.length); assert.equal(await d.note(r.pids[0]), undefined); });
  await t.test('다른 요청이 넣은 글의 직접 값은 남고 알린다', async () => { const d = await open([ins('s0/p1', '있던 주석', { style: N })]); const r = await d.ask([up(N, { sizePt: 8 })]); await d.both(ins('s0/p1', '남의 큰 주석', { style: N, ...big }), ins('s0/p1', '남의 주석', { style: N })); assert.deepEqual(await d.all(r), []); assert.deepEqual(rows(await d.file(), N).sort(), ['남의 주석 8', '남의 큰 주석 14', '있던 주석 8'].sort()); assert.match(await d.note(r.pids[0]), /직접 정한 글자·문단 값이 있는 문단 1곳/); });
  await t.test('제안할 때 있던 직접 값에는 문단이 밀렸어도 예전처럼 입힌다', async () => { const d = await open(...NOTES); const r = await d.ask([up(N, { sizePt: 8 })]); await d.both(ins('s0/p0', '앞에 넣은 글')); await d.both(ins('s0/p1', '남의 주석', { style: N, ...big })); assert.deepEqual(await d.all(r), []); assert.deepEqual(rows(await d.file(), N).sort(), ['남의 주석 14', '섞인 주석 8', '보통 주석 8', '큰 주석 8'].sort()); });
  await t.test('다른 요청이 같은 스타일을 고침 → 이 제안의 값으로 바꾸고 알린다(겹치지 않는 값은 둘 다)', async () => { const d = await open([table('s0/p2', '있던 표')]); const r = await d.ask([up(T, { sizePt: 13 })]); await d.both(up(T, { sizePt: 16, bold: true })); assert.deepEqual(await d.all(r), []); assert.equal(def(await d.file(), T), '13굵게'); assert.match(await d.note(r.pids[0]), /「&표제목」 의 글자 크기 값을 이 제안의 값으로/); });
  await t.test('같은 요청이 두 번에 나눠 고침 → 어느 쪽을 먼저 반영해도 뒤에 낸 값', async () => { for (const flip of [false, true]) { const d = await open([table('s0/p2', '있던 표')]); const { pids } = await d.ask([up(T, { sizePt: 13, bold: true })], [up(T, { sizePt: 11 })]); for (const pid of flip ? [...pids].reverse() : pids) assert.equal(await d.act(pid, 'apply'), 'ok'); const doc = await d.file(); assert.deepEqual([def(doc, T), ...rows(doc, T).map((x) => x.split(' ').at(-1))], ['11굵게', '11굵게']); } });
  await t.test('스타일로 고른 여러 문단 서식: 새 글도 함께, 직접 정한 값·뒤에 낸 글은 그대로', async () => {
    const d = await open([ins('s0/p1', '있던 주석', { style: N })]); const r = await d.ask([ins('s0/p1', '함께 낸 주석', { style: N }), { op: 'format', at: [{ style: N }], char: { sizePt: 8, bold: true } }]); await d.both(ins('s0/p1', '남의 큰 주석', { style: N, ...big })); assert.deepEqual(await d.all(r), []); assert.deepEqual(rows(await d.file(), N).sort(), ['남의 큰 주석 14굵게', '있던 주석 8굵게', '함께 낸 주석 8굵게'].sort());
    const e = await open([ins('s0/p1', '있던 주석', { style: N })]); const { pids: [fmt, late] } = await e.ask([{ op: 'format', at: [{ style: N }], char: { bold: true } }], [ins('s0/p1', '뒤에 낸 주석', { style: N })]); assert.equal(await e.act(late, 'apply'), 'ok'); assert.equal(await e.act(fmt, 'apply'), 'ok'); assert.deepEqual(rows(await e.file(), N).sort(), ['뒤에 낸 주석 9', '있던 주석 9굵게'].sort());
  });
  await t.test('쪽 설정과 함께 낸 스타일(카드 1개): 다른 요청이 글·스타일을 바꿔도 반영되고 바로 되돌리면 둘 다 돌아간다 · 쪽 설정을 바꿨으면 예전처럼 막는다', async () => {
    const mixed = [up(T, { sizePt: 13 }), { op: 'paper', section: 0, margins: { left: 25, right: 25 } }]; const page = async (d) => /<hp:margin\b[^>]*>/.exec((await d.file()).sections[0].xml)?.[0];
    const d = await open([table('s0/p2', '있던 표')]); const r = await d.ask(mixed); assert.equal(r.pids.length, 1); await d.both(up(T, { bold: true }), ins('s0/p1', '앞에 쓴 글')); const start = shape(await d.file()); const was = await page(d); assert.deepEqual(await d.all(r), []); assert.equal(def(await d.file(), T), '13굵게'); assert.notEqual(await page(d), was);
    assert.equal(await d.act(r.pids[0], 'undo'), 'ok'); assert.deepEqual(shape(await d.file()), start); assert.equal(await page(d), was);
    const e = await open([table('s0/p2', '있던 표')]); const q = await e.ask(mixed); await e.both({ op: 'page_number', section: 0, position: 'BOTTOM_CENTER' }); assert.deepEqual(await e.all(q), ['STALE']); assert.equal(def(await e.file(), T), '10');
  });
  await t.test('서식을 줄 문단이 지워져도 함께 낸 스타일은 반영된다', async () => { const d = await open([table('s0/p2', '있던 표')]); const r = await d.ask([up(T, { sizePt: 13 }), { op: 'format', at: ['s0/p1'], char: { bold: true } }]); await d.both({ op: 'delete_paragraphs', at: 's0/p1' }); assert.deepEqual(await d.all(r), []); assert.equal(def(await d.file(), T), '13'); });

  await t.test('대상 문단이 모두 없어진 서식은 건너뛰고 알린다 · 기준 스타일을 쓰던 문단이 없어지면 정의만', async () => {
    const d = await open([ins('s0/p1', '있던 주석', { style: N })]); const r = await d.ask([{ op: 'format', at: [{ style: N }], char: { bold: true } }]); const q = await d.ask([{ op: 'styles', define: [{ name: '새 주석', base: N, char: { sizePt: 8 }, applyToBase: true }] }]); await d.both({ op: 'delete_paragraphs', at: 's0/p2' });
    assert.deepEqual([await d.all(r), await d.all(q)], [[], []]); assert.match(await d.note(r.pids[0]), /「&표주석」 을 쓰는 문단이 없어/); assert.match(await d.note(q.pids[0]), /정의만 만들었습니다/); assert.equal(def(await d.file(), '새 주석'), '8');
  });
  await t.test('같은 요청의 뒤 제안이 같은 값을 모두 정했으면 앞 제안은 할 것이 없다(알림)', async () => { const d = await open(); const { pids: [a, b] } = await d.ask([up(T, { sizePt: 13 })], [up(T, { sizePt: 11 })]); assert.equal(await d.act(b, 'apply'), 'ok'); assert.equal(await d.act(a, 'apply'), 'ok'); assert.equal(def(await d.file(), T), '11'); assert.match(await d.note(a), /뒤 제안이 이미 정한 스타일 값 1개/); });

  await t.test('대기인 동안 다른 요청이 적어 준 값: 스타일의 지금 값과 같아도 · 있던 글과 똑같은 글에 줘도 · 글자 일부에 줘도 그대로', async () => {
    const a = await open([ins('s0/p1', '있던 주석', { style: N })]); const ra = await a.ask([up(N, { sizePt: 8 })]); await a.both(ins('s0/p1', '아홉으로 정함', { style: N, format: { char: { sizePt: 9 } } })); assert.deepEqual(await a.all(ra), []); assert.deepEqual(rows(await a.file(), N), ['아홉으로 정함 9', '있던 주석 8']);
    const b = await open([ins('s0/p1', '겹친 글', { style: N, ...big })]); const rb = await b.ask([up(N, { sizePt: 8 })]); await b.both(ins('s0/p1', '겹친 글', { style: N, ...big })); assert.deepEqual(await b.all(rb), []); assert.deepEqual(rows(await b.file(), N), ['겹친 글 14', '겹친 글 8']);
    const c = await open([ins('s0/p1', '큰 주석', { style: N, ...big })]); const rc = await c.ask([up(N, { sizePt: 8 })]); await c.both({ op: 'format', at: 's0/p2', find: '큰', char: { sizePt: 22 } }); assert.deepEqual(await c.all(rc), []); assert.deepEqual(rows(await c.file(), N), ['큰 주석 22/8']);
    const d = await open([ins('s0/p1', '큰 주석', { style: N, ...big })]); const rd = await d.ask([up(N, { sizePt: 8 })]); await d.both({ op: 'format', at: 's0/p2', char: { sizePt: 9 } }); assert.deepEqual(await d.all(rd), []); assert.deepEqual(rows(await d.file(), N), ['큰 주석 9']);
  });
  await t.test('대기인 동안 준 값: 여러 줄로 바꾼 글 · 조각(runs)으로 준 글 · 같은 낱말이 또 생긴 글에서도 그대로', async () => {
    const run = async (prep, calls, want) => { const d = await open(...prep); const r = await d.ask([up(N, { sizePt: 8 })]); for (const c of calls) await d.both(c); assert.deepEqual(await d.all(r), []); assert.deepEqual(rows(await d.file(), N), want); };
    const one = [[ins('s0/p1', '큰 주석', { style: N, ...big })]]; const F = (sizePt, more = {}) => ({ op: 'format', at: 's0/p2', ...more, char: { sizePt } }); const lines = { op: 'replace', at: 's0/p2', whole: true, with: '앞줄\n뒷줄' };
    await run(one, [F(20), lines], ['앞줄 20', '뒷줄 20']); await run(one, [F(9), lines], ['앞줄 9', '뒷줄 9']); await run([], [{ op: 'insert', after: 's0/p1', paragraphs: [{ runs: [{ text: '아홉', char: { sizePt: 9 } }, { text: '나머지' }], style: N }] }], ['아홉나머지 9/8']);
    await run(one, [F(9, { find: '큰' }), { op: 'replace', at: 's0/p2', find: '주석', with: '주석 큰' }], ['큰 주석 큰 9/14']);
  });
  await t.test('스타일이 먼저 반영돼도 대기 중인 서식 제안은 막히지 않는다', async () => { const d = await open([ins('s0/p1', '보통 주석', { style: N })]); const f = await d.ask([{ op: 'format', at: 's0/p2', find: '보통', char: { bold: true } }]); const g = await d.ask([{ op: 'format', at: 's0/p2', find: '주석', char: { sizePt: 20 } }]); await d.both(up(N, { sizePt: 8 })); assert.deepEqual(await d.all(f), []); assert.deepEqual(await d.all(g), []); assert.deepEqual(rows(await d.file(), N), ['보통 주석 8굵게/20']); });
});
