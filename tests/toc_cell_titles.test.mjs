// [hwpx-cowork] 2026-12-21 표 칸 안 제목을 모으는 차례 · 손 목차를 한 호출로 한/글 차례로 바꾸기(운영 문서 mxwlurr266af15 — 장·절 제목이 모두 제목 표 칸 안,
// 목차는 글상자로 직접 쓴 것. 운영 AI 는 '칸 안 문단은 모으지 않는다'는 안내 때문에 숨은 본문 제목 13개를 만들었다).
// 한/글 2022 실측(artifacts/toc-levels-20261221/cellprobe): '모든 차례 새로 고침'은 표 칸 안 문단(칸 안 표까지)도 스타일·제목 차례 표시 부호로 모으고,
// 차례는 문서 차례, 쪽 번호는 그 칸이 놓인 쪽(쪽을 넘는 표는 그 행의 쪽).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { receiptPids } from './helpers/feat3-tbl-util.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { tocRegions, physicalParas, docBytesSync, validateTocQuality } from '../engine/toc.js';
import { insertCode } from '../engine/codes.js';
import { createTocInEngine, editorEngine } from '../server/toc-engine.js';
import * as MT from '../server/memotext.js';

const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
let mod = null; try { mod = editorEngine(); } catch { /* 엔진 없음 */ }
const SKIP = typeof mod?.HwpDocument?.prototype?.makeTableOfContents !== 'function' && '엔진에 차례 API 가 없습니다 — npm run build:engine';
const D = { author: 't', date: new Date('2026-12-21T00:00:00Z') };
const rowsOf = (d) => { const r = tocRegions(d)[0]; return physicalParas(d.sections[r.sec]).slice(r.start, r.end + 1).map((p) => d.text(p.rec.ref)); };
const styleNames = (d) => new Map(d.formattingCatalog().styles.map((s) => [String(s.id), s.name]));
const L = (d, ref) => [...d.text(ref)].length;
const cellRef = (d, key, row) => d.tables().find((t) => t.key === key).cells.find((c) => c.row === row && c.col === 0).refs[0];

test('엔진: 표 칸 안 제목(스타일·제목 차례 표시·칸 안 표)도 문서 차례로 모으고 쪽 번호는 그 칸의 쪽(한/글 2022 실측과 같다)', { skip: SKIP }, async () => {
  const d = await HwpxDoc.load(fs.readFileSync(BLANK));
  d.insertFinalParagraphsAfter(0, 0, ['', '앞 글', '가운데 글', '중첩 앞', '끝 글']);
  const big = Array.from({ length: 60 }, (_, i) => [`행 ${i}`]); big[50] = ['긴 표 뒤쪽 제목'];
  d.insertTableAfter(0, 4, { rows: [['중첩 바깥']] }, D);
  d.insertTableAfter(0, 3, { rows: big, headerRows: 0 }, D);
  d.insertTableAfter(0, 2, { rows: [['칸 표시 제목']] }, D);
  d.acceptAll?.();
  const ids = new Map(d.formattingCatalog().styles.map((s) => [s.name, String(s.id)]));
  const [tMark, tBig, tOut] = d.tables().map((t) => t.key);
  insertCode(d, cellRef(d, tMark, 0), { kind: 'title_mark' });
  const grid_top_pad = cellRef(d, tBig, 50); d.formatRange(grid_top_pad, { start: 0, end: L(d, grid_top_pad), styleId: ids.get('&본문제목') });
  d.editTable(tOut, [{ op: 'cell_paragraphs', row: 0, col: 0, paragraphs: [{ keep: 0 }, { table: { rows: [['중첩 안 제목']] } }] }]);
  const inner = d.tables().find((t) => /\/n\d+#t/.test(t.key)).cells[0].refs[0]; d.formatRange(inner, { start: 0, end: L(d, inner), styleId: ids.get('&본문제목') });
  // 스타일로만(차례 코드 끔 — 서버 toc op 와 같은 꼴): 칸 표시 제목은 빠지고 스타일 칸 제목 둘, 쪽 = 2
  const byStyle = await HwpxDoc.load(createTocInEngine(docBytesSync(d), { sec: 0, para: 1, collectStyles: ['&본문제목'] }).bytes);
  assert.deepEqual(rowsOf(byStyle).slice(1, 3), ['긴 표 뒤쪽 제목\t2', '중첩 안 제목\t2']);
});

test('임시 서버 MCP v3: 칸 안 제목 문서의 손 목차 → 한 호출(styles·format keep_look·toc replace) → [모두 반영] 차례대로 → 수준 스타일·쪽 나눔·꼴 그대로', { skip: SKIP }, async () => {
  // 문서: 표지 · 손 목차(새 쪽 — 장·절 줄, 절 줄은 빈칸 들여쓰기) · 장 제목 표 · 본문 · 절 제목 표 · 본문
  const d = await HwpxDoc.load(fs.readFileSync(BLANK));
  d.insertFinalParagraphsAfter(0, 0, ['표지', '목 차', '1. 개요\t1', '   1.1 배경\t1', '본문 글 하나', '본문 글 둘']);
  d.insertTableAfter(0, 5, { rows: [['1.1 배경']], headerRows: 0 }, D);
  d.insertTableAfter(0, 4, { rows: [['1. 개요']], headerRows: 0 }, D);
  d.acceptAll?.();
  d.formatParagraphs(['s0/p2'], { paragraph: { pageBreakBefore: true } });
  const keyOf = (txt) => d.tables().find((t) => d.text(t.cells[0].refs[0]) === txt).cells[0].refs[0];
  const chap = keyOf('1. 개요'); const sect = keyOf('1.1 배경');
  // 장 제목 칸에 직접 서식(크게·굵게) — keep_look 은 이 꼴을 그대로 둬야 한다
  d.formatRange(chap, { start: 0, end: L(d, chap), char: { sizePt: 16, bold: true } });
  const srv = await startServer({ config: { experiments: { agencySkill: true }, agencyEval: { auto: false } } });
  try {
    const m = await connectV3(srv, 'a', { agent: 'codex', session: 'tocCell1' });
    const A = srv.api('a');
    const doc = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(d), '칸제목.hwpx');
    const before = await HwpxDoc.load(Buffer.from(await A(`/api/docs/${doc.id}/file?kind=working`)));
    const ops = [
      // from 은 주소 글자만 줘도 받는다({at} — 모델이 흔히 내는 꼴)
      { op: 'styles', define: [{ name: '장 제목', from: chap }, { name: '절 제목', from: { at: sect } }, { name: '차례 장', from: { at: 's0/p3' } }, { name: '차례 절', from: { at: 's0/p4' }, paragraph: { leftMarginPt: 15 } }] },
      { op: 'format', at: [chap], style: '장 제목', keep_look: true },
      { op: 'format', at: [sect], style: '절 제목', keep_look: true },
      // 같은 호출에서 정의하는 스타일(collect_styles·styles.levelN)도 받는다 — 차례는 맨 뒤에 반영
      { op: 'toc', replace: 's0/p2..s0/p4', lists: ['title'], collect_styles: ['장 제목', { style: '절 제목', level: 2 }], styles: { level1: '차례 장', level2: '차례 절' } },
    ];
    const dry = await m.edit(doc.id, ops, { dryRun: true });
    assert.deepEqual(dry.failed || [], [], JSON.stringify(dry.failed));
    const rc = await m.edit(doc.id, ops);
    assert.deepEqual(rc.failed || [], [], JSON.stringify(rc.failed));
    const props = [].concat(await A(`/api/docs/${doc.id}/proposals`)).flat().filter((p) => receiptPids(rc).includes(p.pid));
    const order = MT.groupBundles(props.sort(MT.applyOrder));
    assert.deepEqual(order.map((p) => p.type), ['page_layout', 'toc', 'para_delete'], '손 목차 지우기(afterToc)는 차례 뒤');
    for (const p of order) { const ar = await A.res(`/api/docs/${doc.id}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); assert.ok(ar.ok, `${p.pid} ${p.type}: ${JSON.stringify(ar.data)}`); }
    const out = await HwpxDoc.load(Buffer.from(await A(`/api/docs/${doc.id}/file?kind=working`)));
    const reg = tocRegions(out)[0];
    assert.ok(reg, '차례 필드');
    assert.equal(validateTocQuality(out, reg, { checkLinks: true }).ok, true);
    const names = styleNames(out); const sec = out.sections[reg.sec]; const ph = physicalParas(sec);
    const chapNow = out.tables().find((t) => out.text(t.cells[0].refs[0]) === '1. 개요').cells[0].refs[0];
    if (process.env.TOC_DBG) console.log('DBG', reg.command, out.sections[0].bodyParas.map((p, i) => i + ':' + out.text(p.ref)).join(' | '));
    const rows = ph.slice(reg.start, reg.end + 1).map((p) => { const h = /^<hp:p\b[^>]*>/.exec(sec.xml.slice(p.start, p.start + 400))[0]; return { text: out.text(p.rec.ref).split('\t')[0], style: names.get(/styleIDRef="(\d+)"/.exec(h)[1]), head: h }; });
    assert.deepEqual(rows.slice(1, 3).map((r) => [r.text.trim(), r.style]), [['1. 개요', '차례 장'], ['1.1 배경', '차례 절']], JSON.stringify(rows));
    assert.match(rows[0].head, /pageBreak="1"/, '바꾼 손 목차의 새 쪽 시작을 차례 첫 줄이 이어받는다');
    assert.ok(!rows.some((r) => r.text === '목 차') && !out.sections[0].bodyParas.some((p) => /^ *1\.1 배경\t1$/.test(out.text(p.ref))), '손 목차 문단은 지워졌다');
    // keep_look: 제목 칸은 스타일 이름만 바뀌고 글자 모양(16pt 굵게)은 그대로
    const cr = out.resolve(chapNow); const ch = /^<hp:p\b[^>]*>/.exec(cr.sec.xml.slice(cr.p.start, cr.p.start + 400))[0];
    assert.equal(names.get(/styleIDRef="(\d+)"/.exec(ch)[1]), '장 제목');
    const cp = /charPrIDRef="(\d+)"/.exec(cr.sec.xml.slice(cr.p.start, cr.p.end))[1];
    assert.match(out.header.block('charPr', cp), /height="1600"/); assert.match(out.header.block('charPr', cp), /<hh:bold\b/);
  } finally { await srv.stop(); }
});

test('toc replace 꼴 검사: 차례가 이미 있으면 거절, 구역 첫 문단부터면 after 요구', { skip: SKIP }, async () => {
  const d = await HwpxDoc.load(fs.readFileSync(BLANK));
  d.insertFinalParagraphsAfter(0, 0, ['목차 줄', '본문']);
  const srv = await startServer({ config: { agencyEval: { auto: false } } });
  try {
    const m = await connectV3(srv, 'a', { agent: 'codex', session: 'tocCell2' });
    const doc = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(d), '첫문단.hwpx');
    const r = await m.edit(doc.id, [{ op: 'toc', replace: 's0/p0' }], { dryRun: true });
    assert.match(JSON.stringify(r.failed), /replace: s0\/p0 은 구역의 첫 문단/);
  } finally { await srv.stop(); }
});
