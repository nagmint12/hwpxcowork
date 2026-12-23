// 한 호출·한 요청 안의 스타일 수정(styles update·applyToBase)이 표·그림·글 넣기 뒤에 있어도 대기로 남지 않는다(2026-12-22).
//   · 반영하는 순간에, 같은 요청이 제안 뒤에 넣은 문단을 빼고 세어 제안 때와 같으면 반영한다(server/style-follow.js) — 제안 차례·되돌리기는 그대로
//   · 제안한 뒤 직접 정한 값(AI 가 새 글에 준 값·들여온 글의 값·사람이 고친 값)은 덮지 않는다 — 스타일의 옛 값 그대로인 속성만 바꾼다
//   · 다른 요청·다른 사람의 반영으로도 막지 않는다(2026-12-23 사용자 지시 — 그 경우들은 tests/style_free.test.mjs) · 뒤에 낸 값을 앞 제안이 덮지 않는다
// 임시 서버·모의 AI·새 문서 틀(실제 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { charShapeProps, inspectFormatting, styleDefinitions, styleUsage } from '../engine/formatting.js';
import { ownValues, recordLooks, stylesOnly } from '../server/style-follow.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="180" height="80" fill="#88aacc"/></svg>';
const AI = { font: '바탕', bold: true };
const up = (name, char = AI) => ({ op: 'styles', update: [{ name, char }] });
const table = (after = 's0/p1', more = {}) => ({ op: 'table', after, rows: [['구분', '값'], ['가', '1']], header_rows: 1, caption: '보행자 수', ...more });
const figure = (after = 's0/p1', more = {}) => ({ op: 'figure', after, svg: SVG, caption: '그늘', width_mm: 80, ...more });
const chart = { op: 'chart', after: 's0/p1', chart: { type: 'bar', categories: ['가', '나'], series: [{ name: '수', values: [1, 2] }] }, caption: '막대' };
const bare = (op) => { const { caption, ...rest } = op; return rest; };
const text = (after, t, more = {}) => ({ op: 'insert', after, paragraphs: [{ text: t, ...more }] });

test('직접 준 값 모으기: 글자·문단·부분 서식만 — 스타일 이름과 스타일 정의는 아니다 · 정의만 고치는 제안 가리기', () => {
  for (const p of [{ format: { styleId: '3' } }, { table: { rows: [['가']], caption: '제목' } }, { pageLayout: { ops: [up('&표제목')] } }, { format: { char: {} } }]) assert.deepEqual(ownValues(p), []);
  assert.deepEqual(ownValues({ format: { styleId: '3', char: { sizePt: 14 } }, runs: [{ start: 0, end: 1, char: { bold: true } }] }), [['sizePt', 14], ['bold', true]]);
  assert.deepEqual(ownValues({ pageLayout: { ops: [{ op: 'insert_coded', paragraphs: [{ text: '가', format: { paragraph: { align: 'CENTER' } } }] }] } }), [['align', 'CENTER']]);
  assert.equal(stylesOnly([up('&표제목'), { op: 'page_number' }]), false); assert.equal(stylesOnly([up('&표제목'), { op: 'restyle', at: [{ style: '&표주석' }] }]), true); assert.equal(stylesOnly([]), false);
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))); doc.insertFinalParagraphsAfter(0, 0, ['가', '나', '다']); const v = recordLooks(doc, [up('바탕글')])['바탕글']; assert.equal(v.t.length, 1); assert.match(v.s, /^0\*\d+$/, '같은 꼴은 묶어 적는다');
});

test('임시 서버: 스타일 수정이 뒤에 있어도 AI 가 정한 꼴이 선다', { timeout: 240000 }, async (t) => {
  const srv = await startServer({}); t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3LateStyle' }); t.after(() => m.close()); const api = srv.api('a');
  const open = async () => {
    const start = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))); start.insertFinalParagraphsAfter(0, 0, ['첫 문단', '가운데 문단', '끝 문단']);
    const d = await uploadDoc(srv.base, srv.tokens.a, saveDoc(start)); const route = `/api/docs/${d.id}`;
    const file = async () => loadDoc(Buffer.from((await api.res(`${route}/file?kind=working`)).data));
    /** 요청 하나에 edit 호출 여럿 → { rid, pids: 호출마다의 제안 번호들 } */
    const ask = async (...calls) => {
      const rid = (await api(`${route}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '써 줘', target: { scope: 'document' }, route: 'queue' } })).request.rid; await m.task(d.id, rid); const pids = [];
      for (const [i, ops] of calls.entries()) pids.push(receiptPids(assertSaved(await m.edit(d.id, ops, { rid, attempt: 1, ...(i === calls.length - 1 ? { done: '냈습니다' } : {}) }))));
      return { rid, pids };
    };
    const all = async ({ rid }) => { const r = await api(`${route}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } }); return r.results.filter((x) => !x.ok).map((x) => x.code); };
    const act = (pid, action) => api(`${route}/proposals/${pid}/${action}`, { method: 'POST', body: {} }).then(() => 'ok', (e) => /"error":"([A-Z_]+)"/.exec(e.message)?.[1] || e.message);
    const kinds = async () => new Map((await api(`${route}/proposals`)).map((p) => [p.pid, p]));
    return { id: d.id, file, ask, all, act, kinds, both: async (...ops) => { assert.deepEqual(await all(await ask(ops)), [], '준비'); } };
  };
  /** 그 스타일의 정의와, 그 스타일을 쓰는 문단마다 실제 글자 → { def, used } */
  const look = (doc, name) => {
    const say = (c) => `${c.font === '바탕' ? '바탕' : '틀 글꼴'} ${c.sizePt}${c.bold ? ' 굵게' : ''}`; const st = styleDefinitions(doc).find((s) => s.name === name);
    return { def: say(charShapeProps(doc, st.charPrId)), used: (styleUsage(doc).get(st.id) || []).map((ref) => { const r = inspectFormatting(doc, ref, { fingerprint: false }).runs.filter((x) => /[가-힣]/u.test(x.text)).at(-1); return say(charShapeProps(doc, r.charPrId)); }) };
  };
  const split = async (d, r) => { const k = await d.kinds(); const list = r.pids.flat(); return { style: list.filter((p) => k.get(p).type === 'page_layout'), body: list.filter((p) => k.get(p).type !== 'page_layout') }; };

  // ── 한 호출, [모두 반영] ──
  const T = '&표제목'; const F = '&그림제목'; const N = '&표주석';
  for (const [name, prep, ops, style, size, count] of [
    ['새 표', [], [table()], T, 10, 1], ['새 그림', [], [figure()], F, 10, 1], ['새 차트', [], [chart], F, 10, 1],
    ['주석 달린 새 표', [], [table('s0/p1', { notes: ['자료: 가상'] })], N, 9, 1], ['주석 달린 새 그림', [], [figure('s0/p1', { notes: ['자료: 가상'] })], N, 9, 1],
    ['있는 표에 제목', [bare(table())], [{ op: 'table_edit', table: 's0/p2#t0', ops: [{ op: 'table', caption: '붙인 제목' }] }], T, 10, 1],
    ['있는 그림에 제목', [bare(figure())], [{ op: 'figure_edit', figure: 's0/p2#1', caption_position: 'BOTTOM', caption: '붙인 제목' }], F, 10, 1],
    ['그 스타일로 쓴 글', [], [text('s0/p1', '직접 쓴 주석', { style: N })], N, 9, 1],
    ['제목 달린 표 앞에 다른 글', [table()], [text('s0/p0', '새 문단')], T, 10, 1], ['제목 달린 표 앞에 다른 그림', [table()], [figure('s0/p0')], T, 10, 1],
    ['제목 달린 표 앞에 새 표', [table()], [table('s0/p0')], T, 10, 2], ['문단을 나누는 바꿈', [table()], [{ op: 'replace', at: 's0/p0', whole: true, with: '한 줄\n두 줄' }], T, 10, 1],
  ]) await t.test(`한 호출: ${name} → 그 스타일 수정`, async () => {
    const d = await open(); if (prep.length) await d.both(...prep);
    assert.deepEqual(await d.all(await d.ask([...ops, up(style)])), []); const got = look(await d.file(), style);
    assert.equal(got.def, `바탕 ${size} 굵게`); assert.deepEqual(got.used, Array(count).fill(`바탕 ${size} 굵게`));
  });
  await t.test('한 호출: 제안 차례는 AI 가 낸 차례 그대로', async () => { const d = await open(); const r = await d.ask([{ op: 'replace', at: 's0/p0', whole: true, with: '고친 첫 문단' }, up(T)]); const k = await d.kinds(); assert.deepEqual(r.pids.flat().sort((a, b) => a - b).map((p) => k.get(p).type), ['replace', 'page_layout']); assert.deepEqual(await d.all(r), []); });
  await t.test('AI 가 그 글에 직접 준 값은 같은 호출의 스타일 수정이 덮지 않는다', async () => {
    const d = await open(); assert.deepEqual(await d.all(await d.ask([text('s0/p1', '직접 정한 주석', { style: N, format: { char: { sizePt: 14 } } }), text('s0/p1', '보통 주석', { style: N }), up(N, { sizePt: 8, bold: true })])), []);
    assert.deepEqual(look(await d.file(), N).used.sort(), ['틀 글꼴 14 굵게', '틀 글꼴 8 굵게'].sort());
  });

  // ── 사람이 하나씩 반영 ──
  for (const [name, op, style, want] of [['표', table(), T, '바탕 10 굵게'], ['그림', figure(), F, '바탕 10 굵게'], ['차트', chart, F, '바탕 10 굵게']]) await t.test(`하나씩: ${name}부터 반영해도 스타일 수정이 따라간다 · 되돌려도 맞는다`, async () => {
    const d = await open(); const r = await d.ask([op, up(style)]); const { style: [sp], body: [bp] } = await split(d, r);
    assert.equal(await d.act(bp, 'apply'), 'ok');
    assert.equal(await d.act(bp, 'undo'), 'ok'); assert.equal(await d.act(bp, 'reopen'), 'ok'); assert.equal(await d.act(bp, 'apply'), 'ok'); assert.equal(await d.act(sp, 'apply'), 'ok');
    assert.deepEqual(look(await d.file(), style), { def: want, used: [want] });
  });
  await t.test('하나씩: 표를 반영했다 되돌린 뒤 스타일 수정만 반영', async () => { const d = await open(); const { style: [sp], body: [bp] } = await split(d, await d.ask([table(), up(T)])); assert.equal(await d.act(bp, 'apply'), 'ok'); assert.equal(await d.act(bp, 'undo'), 'ok'); assert.equal(await d.act(sp, 'apply'), 'ok'); assert.deepEqual(look(await d.file(), T), { def: '바탕 10 굵게', used: [] }); });
  await t.test('한 문단의 일부에만 준 값: 그 글자만 두고 나머지는 스타일을 따른다', async () => {
    const d = await open(); await d.both(text('s0/p1', '있던 주석', { style: N })); assert.deepEqual(await d.all(await d.ask([{ op: 'replace', at: 's0/p2', find: '주석', with: '각주', format: { char: { sizePt: 14 } } }, table(), up(N, { sizePt: 8 })])), []);
    const doc = await d.file(); const ref = styleUsage(doc).get(styleDefinitions(doc).find((s) => s.name === N).id)[0]; assert.deepEqual(inspectFormatting(doc, ref).runs.map((r) => [r.text, charShapeProps(doc, r.charPrId).sizePt]), [['있던 ', 8], ['각주', 14]]);
  });
  await t.test('스타일의 옛 값과 같은 값을 직접 준 글도 그대로(틀과 같은 값으로 정한 것도 정한 것)', async () => { const d = await open(); assert.deepEqual(await d.all(await d.ask([text('s0/p1', '아홉으로 정함', { style: N, format: { char: { sizePt: 9 } } }), text('s0/p1', '보통 주석', { style: N }), up(N, { sizePt: 8 })])), []); assert.deepEqual(look(await d.file(), N).used.sort(), ['틀 글꼴 8', '틀 글꼴 9']); });
  await t.test('문단 모양도: 직접 준 정렬은 두고 줄 간격만 따른다', async () => {
    const d = await open(); assert.deepEqual(await d.all(await d.ask([text('s0/p1', '오른쪽 주석', { style: N, format: { paragraph: { align: 'RIGHT' } } }), text('s0/p1', '보통 주석', { style: N }), { op: 'styles', update: [{ name: N, paragraph: { align: 'CENTER', lineSpacing: { type: 'PERCENT', value: 200 } } }] }])), []);
    const doc = await d.file(); assert.deepEqual(styleUsage(doc).get(styleDefinitions(doc).find((s) => s.name === N).id).map((r) => { const f = inspectFormatting(doc, r).paragraph; return [f.align, f.lineSpacing.value]; }).sort(), [['CENTER', 200], ['RIGHT', 200]]);
  });
  await t.test('하나씩: 직접 값을 준 글을 먼저 반영해도 그 값은 남고 스타일은 선다 · 알림', async () => {
    const d = await open(); const { style: [sp], body: [bp] } = await split(d, await d.ask([text('s0/p1', '직접 정한 주석', { style: N, format: { char: { sizePt: 14 } } }), up(N, { sizePt: 8 })]));
    assert.equal(await d.act(bp, 'apply'), 'ok'); assert.equal(await d.act(sp, 'apply'), 'ok'); assert.deepEqual(look(await d.file(), N), { def: '틀 글꼴 8', used: ['틀 글꼴 14'] }); assert.match((await d.kinds()).get(sp).applyNote.text, /직접 정한 글자·문단 값이 있는 문단 1곳/);
  });
  await t.test('사람이 제안 뒤에 고친 값은 표를 먼저 넣었든 아니든 그대로', async () => {
    for (const ops of [[up(N, { sizePt: 8 })], [table(), up(N, { sizePt: 8 })]]) {
      const d = await open(); await d.both(text('s0/p2', '있던 주석', { style: N })); const r = await d.ask(ops); await d.both({ op: 'format', at: 's0/p3', find: '주석', char: { sizePt: 20 } }); assert.deepEqual(await d.all(r), []);
      const doc = await d.file(); const ref = styleUsage(doc).get(styleDefinitions(doc).find((s) => s.name === N).id)[0]; assert.deepEqual(inspectFormatting(doc, ref).runs.map((x) => [x.text, charShapeProps(doc, x.charPrId).sizePt]), [['있던 ', 8], ['주석', 20]]);
    }
  });
  /** 그 스타일을 쓰는 문단마다 [글, 글자 크기들, 정렬] */
  const rows = (doc, name) => styleUsage(doc).get(styleDefinitions(doc).find((s) => s.name === name).id).map((ref) => { const f = inspectFormatting(doc, ref); return [f.runs.map((r) => r.text).join('').trim(), [...new Set(f.runs.filter((r) => r.text.trim()).map((r) => charShapeProps(doc, r.charPrId).sizePt))].join('/'), f.paragraph.align]; });
  await t.test('문서에 이미 있던 꼴과 같은 값을 새 글에 직접 줘도 남는다(크기 · 정렬)', async () => {
    const d = await open(); await d.both(text('s0/p1', '있던 큰 주석', { style: N, format: { char: { sizePt: 14 }, paragraph: { align: 'CENTER' } } })); const r = await d.ask([text('s0/p1', '새 주석', { style: N })], [{ op: 'styles', update: [{ name: N, char: { sizePt: 8 }, paragraph: { align: 'RIGHT' } }] }]); const { style: [sp], body: [bp] } = await split(d, r);
    assert.equal(await d.act(bp, 'apply'), 'ok'); await d.both({ op: 'format', at: 's0/p2', char: { sizePt: 14 }, paragraph: { align: 'CENTER' } }); assert.equal(await d.act(sp, 'apply'), 'ok');
    assert.deepEqual(rows(await d.file(), N), [['새 주석', '14', 'CENTER'], ['있던 큰 주석', '8', 'RIGHT']]);
  });
  await t.test('이미 섞여 있던 문단에서 값의 자리를 옮긴 것도 직접 정한 것', async () => {
    const d = await open(); await d.both({ op: 'insert', after: 's0/p1', paragraphs: [{ runs: [{ text: '작은 글 ' }, { text: '큰 글', char: { sizePt: 14 } }], style: N }] }); const r = await d.ask([up(N, { sizePt: 8 })]);
    await d.both({ op: 'format', at: 's0/p2', char: { sizePt: 14 } }); assert.deepEqual(await d.all(r), []); assert.deepEqual(rows(await d.file(), N).map((x) => x[1]), ['14']);
  });
  await t.test('[넣기 → 스타일 수정]과 [스타일 수정 → 넣기]는 글자마다 같은 꼴의 문서가 된다(표·그림의 제목·단위 줄·주석)', async () => {
    const shape = (doc) => doc.sections[0].paras.filter((p) => p.container !== 'hp:fieldBegin').map((p) => { const f = inspectFormatting(doc, p.ref, { fingerprint: false }); return [f.runs.map((r) => { const c = charShapeProps(doc, r.charPrId); return [r.text, c.font, c.sizePt, c.bold, c.color]; }), f.paragraph.align, f.paragraph.lineSpacing.value]; });
    const styles = { op: 'styles', update: [T, F, N, '&표단위'].map((name) => ({ name, char: { ...AI, sizePt: 12 }, paragraph: { align: 'RIGHT' } })) };
    const put = [table('s0/p1', { unit: '명', notes: ['주: 가상', '자료: 가상'] }), figure('s0/p2', { notes: ['자료: 가상'] })]; const got = [];
    for (const ops of [[...put, styles], [styles, ...put]]) { const d = await open(); assert.deepEqual(await d.all(await d.ask(ops)), []); got.push(shape(await d.file())); }
    assert.deepEqual(got[0], got[1]);
  });
  await t.test('직접 정한 값이 없으면 알리지 않는다(주석 달린 새 표)', async () => { const d = await open(); const r = await d.ask([table('s0/p1', { notes: ['자료: 가상'] }), { op: 'styles', update: [{ name: N, char: { sizePt: 8 } }, { name: T, char: { sizePt: 13 } }] }]); assert.deepEqual(await d.all(r), []); assert.equal((await d.kinds()).get((await split(d, r)).style[0]).applyNote, undefined); const doc = await d.file(); assert.deepEqual([rows(doc, N)[0][1], rows(doc, T)[0][1]], ['8', '13']); });
  await t.test('글자 스타일(CHAR)로 쓴 새 글도 직접 정한 값이다', async () => {
    const d = await open(); await d.both({ op: 'styles', define: [{ name: '큰 글자', type: 'CHAR', char: { sizePt: 14 } }] }); await d.both(text('s0/p1', '있던 주석', { style: N }));
    assert.deepEqual(await d.all(await d.ask([text('s0/p2', '큰 글자로 쓴 주석', { style: '큰 글자' }), up(N, { sizePt: 8 })])), []); assert.deepEqual(rows(await d.file(), N).map((x) => x.slice(0, 2)), [['있던 주석', '8'], ['큰 글자로 쓴 주석', '14']]);
  });
  await t.test('이력으로 되돌린 뒤 다른 요청이 같은 자리에 쓴 글은 우리 것으로 세지 않는다', async () => {
    const d = await open(); await d.both(text('s0/p1', '있던 주석', { style: N })); const { style: [sp], body: [bp] } = await split(d, await d.ask([text('s0/p1', '우리 주석', { style: N })], [up(N, { sizePt: 8 })])); const route = `/api/docs/${d.id}`;
    const n = (await api(`${route}/history`)).versions.at(-1).n; assert.equal(await d.act(bp, 'apply'), 'ok'); await api(`${route}/versions/${n}/restore`, { method: 'POST', body: {} }); await d.both(text('s0/p1', '남의 주석', { style: N, format: { char: { sizePt: 14 } } }));
    assert.equal(await d.act(sp, 'apply'), 'ok'); assert.deepEqual(rows(await d.file(), N).map((x) => x[1]), ['14', '8']);
  });
  await t.test('제안할 때 이미 있던 직접 값에는 예전처럼 스타일 수정이 입혀진다', async () => { const d = await open(); await d.both(text('s0/p1', '전부터 14', { style: N, format: { char: { sizePt: 14 } } })); assert.deepEqual(await d.all(await d.ask([table(), up(N, { sizePt: 8 })])), []); assert.deepEqual(look(await d.file(), N).used, ['틀 글꼴 8']); });
  await t.test('[모두 되돌리기]로 스타일까지 돌아간다', async () => { const d = await open(); const r = await d.ask([table(), up(T)]); assert.deepEqual(await d.all(r), []); const { style: [sp], body: [bp] } = await split(d, r); assert.equal(await d.act(sp, 'undo'), 'ok'); assert.equal(await d.act(bp, 'undo'), 'ok'); assert.deepEqual(look(await d.file(), T), { def: '틀 글꼴 10', used: [] }); });

  // ── 한 요청의 여러 호출 ──
  await t.test('여러 호출: 표를 낸 다음 호출에서 스타일을 정함', async () => { const d = await open(); assert.deepEqual(await d.all(await d.ask([table()], [up(T)])), []); assert.deepEqual(look(await d.file(), T), { def: '바탕 10 굵게', used: ['바탕 10 굵게'] }); });
  await t.test('여러 호출: 같은 스타일을 두 번 고침 → 거꾸로 반영해도 앞 제안이 뒤의 값을 덮지 않는다', async () => {
    const e = await open(); const { style: [first, second], body: [bp] } = await split(e, await e.ask([table(), up(T, { sizePt: 13, bold: true })], [up(T, { sizePt: 11 })]));
    assert.equal(await e.act(second, 'apply'), 'ok'); assert.equal(await e.act(first, 'apply'), 'ok'); assert.equal(await e.act(bp, 'apply'), 'ok'); assert.deepEqual(look(await e.file(), T).used, ['틀 글꼴 11 굵게']);
  });

  // ── 막는 것은 그대로 ──
  await t.test('다른 요청의 반영으로 쓰는 문단이 달라져도 막지 않는다(2026-12-23)', async () => { const d = await open(); const style = await d.ask([up(T)]); await d.both(table()); assert.deepEqual(await d.all(style), []); assert.deepEqual(look(await d.file(), T), { def: '바탕 10 굵게', used: ['바탕 10 굵게'] }); });
  await t.test('요청 없이 낸 것도: 서로 다른 호출 · 한 호출', async () => {
    const d = await open(); const [a] = receiptPids(assertSaved(await m.edit(d.id, [up(T)]))); const [b] = receiptPids(assertSaved(await m.edit(d.id, [table()]))); assert.equal(await d.act(b, 'apply'), 'ok'); assert.equal(await d.act(a, 'apply'), 'ok'); assert.equal(look(await d.file(), T).used[0], '바탕 10 굵게');
    const e = await open(); const { style: [sp], body: [bp] } = await split(e, { pids: [receiptPids(assertSaved(await m.edit(e.id, [table(), up(T)])))] }); assert.equal(await e.act(bp, 'apply'), 'ok'); assert.equal(await e.act(sp, 'apply'), 'ok'); assert.equal(look(await e.file(), T).used[0], '바탕 10 굵게');
  });
  await t.test('시험 반영(dry_run)은 대기 제안을 건드리지 않고, 실제 반영과 같은 판정을 준다', async () => {
    const d = await open(); const r = await d.ask([table(), up(T)]); const before = JSON.stringify([...(await d.kinds()).values()].map((p) => p.pageLayout?.state));
    const dry = await m.edit(d.id, [table('s0/p2'), up(T)], { dryRun: true }); assert.doesNotMatch(JSON.stringify(dry), /STALE|apply_failed/, JSON.stringify(dry).slice(0, 500));
    assert.equal(JSON.stringify([...(await d.kinds()).values()].map((p) => p.pageLayout?.state)), before); assert.deepEqual(await d.all(r), []);
  });
});
