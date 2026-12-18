// RHWP_PKG=<후보 pkg> node --test tests/code_label_look.test.mjs
// 조판 부호 표지 모양이 한/글 2022 화면과 같은가 — 기대값은 2026-12-03 한/글 2022(12.0.0.3146) 보이는 전용 창 캡처 실측
// (artifacts/followup-20261203/labellook/hangul/ — README.md). 엔진 계산값(SVG 그리기 출력)으로만 본다(브라우저 없음).
//  · 색 #FF6F00(글자 속 픽셀 RGB 255,111,0), 글꼴 바탕체(문서 글꼴과 무관), 크기·장평·굵게·기울임은 run, 자간·글자색은 안 따름
//  · run 의 밑줄·취소선·음영은 표지 아래로 이어진다
//  · 머리말·꼬리말·각주 영역의 붉은 영역 표지는 없다
//  · 글자처럼 표만 든 줄의 `[표]` 기준선 = 표 아래 테두리
// 시험 문서: tests/fixtures/codes_hangul_{all,codeonly}.hwpx, tests/fixtures/code_label_style{1,2}.hwpx(한/글이 codes_hangul_all 사본의
//  글자 모양을 바꿔 저장한 것 — scripts/capture.py make_style, capture2.py make_style2).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }

const FX = path.join(root, 'tests', 'fixtures');
const open = (f) => new mod.HwpDocument(new Uint8Array(fs.readFileSync(f)));
const ORANGE = '#ff6f00';
const PT = 96 / 72;

/** SVG 의 <text> 글자 하나씩: {x, y, ch, family, size, weight, style, fill, scaleX} */
function glyphs(svg) {
  const out = [];
  for (const m of svg.matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)) {
    const a = m[1];
    const get = (k) => (a.match(new RegExp(`(?:^| )${k}="([^"]*)"`)) || [])[1];
    let x = +get('x'), y = +get('y'), scaleX = 1;
    const tr = get('transform');
    if (tr) {
      const t = tr.match(/translate\(([-\d.e]+),([-\d.e]+)\)/); if (t) { x = +t[1]; y = +t[2]; }
      const s = tr.match(/scale\(([-\d.e]+),/); if (s) scaleX = +s[1];
    }
    // 굵게: font-weight bold 또는 가짜 굵게(바탕체는 굵은 글꼴이 없어 글자색 테두리 stroke — 한/글도 가짜 굵게 +1px)
    const bold = get('font-weight') === 'bold' || (!!get('stroke') && (get('stroke') || '').toLowerCase() === (get('fill') || '').toLowerCase());
    out.push({ x, y, ch: m[2], family: (get('font-family') || '').replace(/&apos;/g, "'"), size: +get('font-size'), weight: bold ? 'bold' : get('font-weight'), style: get('font-style'), fill: (get('fill') || '').toLowerCase(), scaleX });
  }
  return out;
}
/** 표지 글자 줄: y(기준선)별로 주황 글자 묶음 */
function labelRows(svg) {
  const rows = new Map();
  for (const g of glyphs(svg).filter((g) => g.fill === ORANGE)) {
    const k = g.y.toFixed(2);
    if (!rows.has(k)) rows.set(k, []);
    rows.get(k).push(g);
  }
  return [...rows.entries()].map(([y, gs]) => ({ y: +y, gs: gs.sort((a, b) => a.x - b.x), text: gs.sort((a, b) => a.x - b.x).map((g) => g.ch).join('') }));
}
const rowWith = (svg, text) => labelRows(svg).find((r) => r.text.includes(text));
const near = (a, b, eps = 0.3) => Math.abs(a - b) <= eps;

test('색 #FF6F00 · 글꼴 바탕체(문서 글꼴과 무관) — 옛 #FF8000 없음', () => {
  const doc = open(path.join(FX, 'codes_hangul_all.hwpx'));
  doc.setShowControlCodes(true);
  const svg = doc.renderPageSvg(0);
  assert.doesNotMatch(svg, /#ff8000/i, '옛 표지 색이 없다');
  const r = rowWith(svg, '[감추기]');
  assert.ok(r, '[감추기] 표지');
  for (const g of r.gs) {
    assert.equal(g.fill, ORANGE);
    assert.match(g.family, /^'바탕체'/, `표지 글꼴은 바탕체 (${g.family.slice(0, 40)})`);
  }
  // 맑은 고딕 run(style1 p20)·궁서 run(style2 p20) 안 표지도 바탕체
  for (const f of ['code_label_style1.hwpx', 'code_label_style2.hwpx']) {
    const d = open(path.join(here, 'fixtures', f)); d.setShowControlCodes(true);
    const s = d.renderPageSvg(0);
    const all = glyphs(s);
    const lab = all.filter((g) => g.fill === ORANGE);
    assert.ok(lab.length > 50, f);
    assert.ok(lab.every((g) => /^'바탕체'/.test(g.family)), `${f}: 모든 표지 글자가 바탕체`);
    assert.ok(all.some((g) => g.fill !== ORANGE && /맑은 고딕|궁서/.test(g.family.split(',')[0])), `${f}: 본문은 바뀐 글꼴 그대로`);
  }
});

test('크기·장평·굵게·기울임은 run 을 따르고, 자간·글자색은 따르지 않는다(칸 폭 한글 1em·ASCII 0.5em)', () => {
  const d1 = open(path.join(here, 'fixtures', 'code_label_style1.hwpx')); d1.setShowControlCodes(true);
  const s1 = d1.renderPageSvg(0);
  // p8 20pt — [새 쪽 번호]
  const big = rowWith(s1, '[새쪽번호]');
  assert.ok(big && big.gs.every((g) => near(g.size, 20 * PT)), '20pt run 의 표지는 20pt');
  // p10 장평 50 — [책갈피]: scale(0.5) · 칸 폭 반
  const narrow = rowWith(s1, '[책갈피]');
  assert.ok(narrow.gs.every((g) => near(g.scaleX, 0.5, 0.001)), '장평 50');
  assert.ok(near(narrow.gs[1].x - narrow.gs[0].x, 0.5 * 10 * PT * 0.5), '`[` 칸 = 0.5em × 장평');
  // p16 굵게+기울임 — [사각형]
  const bi = rowWith(s1, '[사각형]');
  assert.ok(bi.gs.every((g) => g.weight === 'bold' && /oblique|italic/.test(g.style || '')), '굵게·기울임');
  // p19 자간 30 + 파랑 글자 — [감추기](문단 머리): 칸 폭은 자간 없이, 색은 주황
  const sp = labelRows(s1).filter((r) => r.text === '[감추기]').find((r) => near(r.gs[0].x, 113.39, 0.5) && glyphs(s1).some((g) => g.fill === '#0000ff' && near(g.y, r.y, 0.01)));
  assert.ok(sp, 'p19 표지(파랑 글 줄)');
  const em = 10 * PT;
  const dx = sp.gs.slice(1).map((g, i) => g.x - sp.gs[i].x);
  assert.deepEqual(dx.map((v) => +v.toFixed(2)), [0.5, 1, 1, 1].map((k) => +(k * em).toFixed(2)), '자간을 더하지 않는다');
  // style2 p1 굵게만 — [감추기] 굵게(한/글은 가짜 굵게 +1px)
  const d2 = open(path.join(here, 'fixtures', 'code_label_style2.hwpx')); d2.setShowControlCodes(true);
  const s2 = d2.renderPageSvg(0);
  const bold = labelRows(s2).find((r) => r.text === '[감추기]' && r.gs.every((g) => g.weight === 'bold'));
  assert.ok(bold, 'style2 p1 굵게');
  // style2 p18 자간 -30 — [감추기][선] 칸 폭 그대로
  const neg = rowWith(s2, '[감추기][선]');
  const ndx = neg.gs.slice(1).map((g, i) => +(g.x - neg.gs[i].x).toFixed(2));
  assert.deepEqual(ndx, [0.5, 1, 1, 1, 0.5, 0.5, 1].map((k) => +(k * em).toFixed(2)));
  // style2 p22 장평 200 — [선]
  assert.ok(labelRows(s2).some((r) => r.text === '[선]' && r.gs.every((g) => near(g.scaleX, 2, 0.001))), '장평 200');
});

test('run 의 밑줄·취소선·음영은 표지 아래로 이어진다', () => {
  const d1 = open(path.join(here, 'fixtures', 'code_label_style1.hwpx')); d1.setShowControlCodes(true);
  const s1 = d1.renderPageSvg(0);
  const lines = [...s1.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"[^>]*stroke="#000000"/g)].map((m) => ({ x1: +m[1], y: +m[2], x2: +m[3] }));
  const rects = [...s1.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" fill="#ffff00"/g)].map((m) => ({ x: +m[1], y: +m[2], w: +m[3] }));
  // p19 밑줄: 표지 [감추기](113.4~166.7) 아래에도
  const sp = labelRows(s1).find((r) => r.text === '[감추기]' && near(r.gs[0].x, 113.39, 0.5) && glyphs(s1).some((g) => g.fill === '#0000ff' && near(g.y, r.y, 0.01)));
  const under = lines.filter((l) => l.y > sp.y && l.y < sp.y + 5);
  assert.ok(under.some((l) => l.x1 <= sp.gs[0].x + 0.5 && l.x2 >= sp.gs.at(-1).x + 1), `밑줄이 표지 아래 (${JSON.stringify(under)})`);
  // p22 음영(노랑): 표지 [선] 자리도
  const sh = labelRows(s1).find((r) => r.text === '[선]' && rects.some((q) => q.y <= r.y && q.y + 20 >= r.y && q.x <= r.gs[0].x && q.x + q.w >= r.gs[0].x));
  assert.ok(sh, '음영이 표지 아래');
  // style2 p16 취소선 — [사각형]
  const d2 = open(path.join(here, 'fixtures', 'code_label_style2.hwpx')); d2.setShowControlCodes(true);
  const s2 = d2.renderPageSvg(0);
  const sq = rowWith(s2, '[사각형]');
  // 선 색은 run 의 취소선(검정 — 한/글 화면), 표지 주황이 아님
  const strikes = [...s2.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"[^>]*stroke="#0[01]0[01]0[01]"/g)].map((m) => ({ x1: +m[1], y: +m[2], x2: +m[3] }))
    .filter((l) => l.y < sq.y && l.y > sq.y - 10);
  assert.ok(strikes.some((l) => l.x1 <= sq.gs[0].x + 0.5 && l.x2 >= sq.gs.at(-1).x + 1), '취소선이 표지를 지난다');
});

test('머리말·꼬리말·각주 영역 표지(붉은 [머리말] 등)는 없다', () => {
  const doc = open(path.join(FX, 'codes_hangul_codeonly.hwpx'));
  doc.setShowControlCodes(true);
  for (let p = 0; p < doc.pageCount(); p++) assert.doesNotMatch(doc.renderPageSvg(p), /#CC3333/i, `쪽 ${p}`);
  // 부호 표지 [각주 번호]·[머리말(양쪽)] 은 그대로
  assert.ok(rowWith(doc.renderPageSvg(0), '[각주번호]'));
});

test('글자처럼 표만 든 줄의 [표] 기준선 = 표 아래 테두리(바깥 여백 더하지 않음)', () => {
  const doc = open(path.join(FX, 'codes_hangul_codeonly.hwpx'));
  doc.setShowControlCodes(true);
  const tree = JSON.parse(doc.getPageRenderTree(0));
  const tables = [];
  (function walk(n) { if (n.type === 'Table' && n.pi === 27) tables.push(n.bbox); for (const c of n.children ?? []) walk(c); })(tree);
  assert.equal(tables.length, 1);
  const tb = tables[0];
  const r = labelRows(doc.renderPageSvg(0)).find((x) => x.text === '[표]' && x.gs[0].x > tb.x + tb.w && x.y > tb.y && x.y < tb.y + tb.h + 10);
  assert.ok(r, '표 오른쪽 [표]');
  assert.ok(near(r.y, tb.y + tb.h, 0.2), `기준선 ${r.y} = 표 아래 ${tb.y + tb.h}`);
});
