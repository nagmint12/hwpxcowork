// node --test tests/menu_parity_format.test.mjs — 한/글 2022 메뉴 대조 서식·쪽 고침(2026-12-03, 감사
//  artifacts/menu-parity-20261202/audit/format-page-review.md)이 편집기가 부르는 엔진 호출로 동작하는가.
//  엔진 pkg: RHWP_PKG(기본 vendor/rhwp/pkg). 편집기 순수 모듈은 MP_STUDIO(기본 artifacts/menu-parity-20261202/wt-format/rhwp-studio)에서 읽는다.
//  Rust 를 고친 항목(D5 글꼴에 어울리는 빈칸·D6 영문 줄 나눔 저장·D7 한 줄로 입력·D9 양각/음각 SVG·주석 바꾸기 등)은
//  그 엔진이 없으면 SKIP 사유를 남긴다 — 고친 엔진을 빌드한 뒤 RHWP_PKG=<그 pkg> 로 다시 돌린다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
const studio = path.resolve(root, process.env.MP_STUDIO || 'artifacts/menu-parity-20261202/wt-format/rhwp-studio');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }
const plan = await import(pathToFileURL(path.join(studio, 'src/ui/numbering-plan.ts')).href);

const J = (s) => (typeof s === 'string' ? JSON.parse(s) : s);
const open = (bytes) => new mod.HwpDocument(new Uint8Array(bytes));
const seed = () => open(fs.readFileSync(path.join(root, 'tests/fixtures/h2022_format/seed.hwpx')));
const reopen = (doc) => open(doc.exportHwpx());
const svgText = (doc, p = 0) => [...doc.renderPageSvg(p).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join('');
async function xmlFiles(bytes) {
  const z = await JSZip.loadAsync(bytes);
  const out = {};
  for (const n of Object.keys(z.files)) if (/\.xml$/.test(n)) out[n] = await z.file(n).async('string');
  return out;
}
const has = (name) => typeof mod.HwpDocument.prototype[name] === 'function';

// ── D2 번호 모양 창: format.ts onApplyShape 와 같은 길(numberingContext → planNumbering → createNumbering|기존 id → applyParaFormat) ──
const A = { levelFormats: ['^1.', '^2.', '^3)', '^4)', '(^5)', '(^6)', '^7'], numberFormats: [0, 8, 0, 8, 0, 8, 1] };
const B = { levelFormats: ['^1.', '^2.', '^3.', '^4.', '^5.', '^6.', '^7.'], numberFormats: [8, 0, 0, 0, 0, 0, 0] };
function context(doc, para) {
  const defs = J(doc.getNumberingList()).map((n) => plan.numberingDefFromDetail(J(doc.getNumberingDetail(n.id))));
  const prevIds = [];
  for (let p = para - 1; p >= 0; p--) {
    const pp = J(doc.getParaPropertiesAt(0, p));
    if (pp.headType === 'Number' && pp.numberingId > 0) prevIds.push(pp.numberingId);
  }
  return { defs, prevIds };
}
function dialogApply(doc, para, shape, mode, start = 1) {
  const cur = J(doc.getParaPropertiesAt(0, para));
  const curNid = cur.headType === 'Number' ? cur.numberingId : 0;
  const { defs, prevIds } = context(doc, para);
  const p = plan.planNumbering({ mode, shape, startNumber: start, currentId: curNid, prevIds, defs });
  const id = p.kind === 'use' ? p.id
    : doc.createNumbering(JSON.stringify({ levelFormats: p.shape.levelFormats, numberFormats: p.shape.numberFormats, startNumber: p.start }));
  doc.applyParaFormat(0, para, JSON.stringify(curNid > 0 ? { headType: 'Number', numberingId: id } : { headType: 'Number', numberingId: id, paraLevel: 0 }));
  return id;
}
const NUM_SKIP = !has('getNumberingDetail') && `엔진(${pkgDir})에 getNumberingDetail 이 없습니다`;

test('D2 번호 모양 창: 같은 모양은 정의를 다시 쓰고 앞 번호에 이어진다', { skip: NUM_SKIP }, () => {
  const d = seed();
  assert.ok(d.getParagraphCount(0) >= 3, 'seed 문단 3개 이상');
  const before = J(d.getNumberingList()).length;
  const a = dialogApply(d, 0, A, 0);
  const b = dialogApply(d, 1, A, 0);
  const c = dialogApply(d, 2, A, 0);
  assert.equal(a, b); assert.equal(b, c);
  assert.ok(J(d.getNumberingList()).length <= before + 1, '정의는 많아야 하나 늘어난다');
  const t = svgText(d);
  assert.match(t, /1\..*2\..*3\./, `1. 2. 3. 이 이어져야 함: ${t.slice(0, 120)}`);
  const r = reopen(d);
  assert.match(svgText(r), /1\..*2\..*3\./, '저장·다시 열기 뒤에도 이어진다');
});

test('D2: 번호 문단에서 다른 모양을 고르면 모양이 바뀐다 / 새 번호 시작 5 / 이전 번호 이어', { skip: NUM_SKIP }, () => {
  const d = seed();
  dialogApply(d, 0, A, 0);
  dialogApply(d, 1, A, 0);
  const idB = dialogApply(d, 1, B, 0); // 둘째 문단을 '가.' 모양으로
  assert.notEqual(J(d.getParaPropertiesAt(0, 0)).numberingId, idB);
  assert.match(svgText(d), /가\./, `가. 모양: ${svgText(d).slice(0, 120)}`);
  // 셋째 문단: 이전 번호 목록(첫째 문단의 A 목록)에 이어 → 2.
  const idC = dialogApply(d, 2, A, 1);
  assert.equal(idC, J(d.getParaPropertiesAt(0, 0)).numberingId);
  assert.match(svgText(d), /1\..*가\..*2\./, `1. 가. 2. 기대: ${svgText(d).slice(0, 160)}`);
  // 셋째 문단을 새 번호 시작 5
  const idN = dialogApply(d, 2, A, 2, 5);
  assert.notEqual(idN, J(d.getParaPropertiesAt(0, 0)).numberingId);
  assert.match(svgText(d), /1\..*가\..*5\./, `1. 가. 5. 기대: ${svgText(d).slice(0, 160)}`);
  // 창을 다시 열면 시작 번호 방식 = 새 번호 시작, 시작 번호 5
  const ctx = context(d, 2);
  assert.equal(plan.inferRestartMode(idN, ctx.prevIds), 2);
  assert.equal(ctx.defs.find((x) => x.id === idN).start, 5);
  assert.match(svgText(reopen(d)), /1\..*가\..*5\./, '저장·다시 열기 뒤에도 같다');
});

// ── D10 각주/미주 모양 창: 새 칸 시작 번호·사용자 기호가 창의 next 꼴(설정 전체 + 바꾼 칸)으로 엔진에 가서 저장된다 ──
test('D10 주석 모양 창: 시작 번호·사용자 기호', () => {
  for (const kind of ['foot', 'end']) {
    const d = seed();
    const get = (doc) => J(kind === 'foot' ? doc.getFootnoteShape(0) : doc.getEndnoteShape(0));
    const next = { ...get(d), numberFormat: 'userChar', userChar: '*', startNumber: 7 };
    if (kind === 'foot') d.applyFootnoteShape(0, JSON.stringify(next)); else d.applyEndnoteShape(0, JSON.stringify(next));
    for (const g of [get(d), get(reopen(d))]) {
      assert.equal(g.numberFormat, 'userChar', kind);
      assert.equal(g.userChar, '*', kind);
      assert.equal(g.startNumber, 7, kind);
    }
  }
});

// ── D8 구역 설정: 감추기 칸이 따로 저장되고, '선택된 문자열'은 그 범위를 새 구역으로 떼어 적용(section-settings-dialog applyToSelection 과 같은 차례) ──
test('D8 구역 설정: 머리말만·배경만 감추기, 선택된 문자열 범위', () => {
  const d = seed();
  const sd = J(d.getSectionDef(0));
  d.setSectionDef(0, JSON.stringify({ ...sd, hideHeader: true, hideFooter: false, hideBorder: false, hideFill: true }));
  const g = J(reopen(d).getSectionDef(0));
  assert.deepEqual([g.hideHeader, g.hideFooter, g.hideBorder, g.hideFill], [true, false, false, true]);

  const e = seed();
  const base = J(e.getSectionDef(0));
  const start = { sec: 0, para: 1, off: 2 }, end = { sec: 0, para: 1, off: 5 };
  J(e.splitSection(end.sec, end.para, end.off));
  const r = J(e.splitSection(start.sec, start.para, start.off));
  e.setSectionDef(r.section, JSON.stringify({ ...base, hideMasterPage: true }));
  assert.equal(e.getSectionCount(), 3);
  const r2 = reopen(e);
  assert.equal(r2.getSectionCount(), 3);
  assert.deepEqual([0, 1, 2].map((s) => J(r2.getSectionDef(s)).hideMasterPage), [false, true, false]);
  assert.equal(r2.getTextRange(1, 0, 0, r2.getParagraphLength(1, 0)), '다라마', '가운데 구역 = 고른 글');
});

// ── Rust 고침(이 가지 엔진을 빌드한 뒤 RHWP_PKG 로): 새 엔진은 글자 속성에 useFontSpace 칸을 싣는다 ──
const NEW_ENGINE = (() => { try { return 'useFontSpace' in J(seed().getCharPropertiesAt(0, 0, 0)); } catch { return false; } })();
const RUST_SKIP = !NEW_ENGINE && `엔진(${pkgDir})이 메뉴 대조 서식 Rust 고침 전 판입니다 — 고친 엔진 빌드 뒤 RHWP_PKG=<그 pkg>`;

test('D5 글꼴에 어울리는 빈칸: 글자 모양 창 useFontSpace → 읽기·저장(charPr useFontSpace)·다시 열기', { skip: RUST_SKIP }, async () => {
  const d = seed();
  const len = d.getParagraphLength(0, 0);
  d.applyCharFormat(0, 0, 0, len, JSON.stringify({ useFontSpace: true }));
  assert.equal(J(d.getCharPropertiesAt(0, 0, 1)).useFontSpace, true);
  const bytes = d.exportHwpx();
  const id = J(d.getCharPropertiesAt(0, 0, 1)).charShapeId;
  const h = (await xmlFiles(bytes))['Contents/header.xml'];
  const at = h.indexOf(`<hh:charPr id="${id}"`);
  assert.ok(at >= 0);
  assert.match(h.slice(at, at + 400), /useFontSpace="1"/);
  assert.equal(J(open(bytes).getCharPropertiesAt(0, 0, 1)).useFontSpace, true);
});

test('D6 영문 줄 나눔 단위가 저장·다시 열기에 남는다(breakLatinWord)', { skip: RUST_SKIP }, async () => {
  for (const [unit, token] of [[1, 'HYPHENATION'], [2, 'BREAK_WORD']]) {
    const d = seed();
    d.applyParaFormat(0, 0, JSON.stringify({ englishBreakUnit: unit }));
    const id = J(d.getParaPropertiesAt(0, 0)).paraShapeId;
    const bytes = d.exportHwpx();
    const h = (await xmlFiles(bytes))['Contents/header.xml'];
    const at = h.indexOf(`<hh:paraPr id="${id}"`);
    assert.match(h.slice(at, at + 1500), new RegExp(`breakLatinWord="${token}"`));
    assert.equal(J(open(bytes).getParaPropertiesAt(0, 0)).englishBreakUnit, unit);
  }
});

test('D7 한 줄로 입력: 편집 중 줄이 하나로 모이고, 저장·다시 열기·끄기도 맞다', { skip: RUST_SKIP }, () => {
  const prep = () => { const d = seed(); d.insertText(0, 0, 0, '긴 문단 '.repeat(40)); return d; };
  const lines = (d) => new Set([...d.renderPageSvg(0).matchAll(/<text x="[^"]*" y="([^"]*)"/g)].map((m) => Math.round(+m[1]))).size;
  const base = lines(prep());
  const d = prep();
  d.applyParaFormat(0, 0, JSON.stringify({ singleLine: true }));
  assert.ok(lines(d) <= base - 3, `여러 줄(${base}) → 한 줄: ${lines(d)}`);
  assert.equal(lines(reopen(d)), lines(d), '다시 열어도 같다');
  d.applyParaFormat(0, 0, JSON.stringify({ singleLine: false }));
  assert.equal(lines(d), base, '끄면 다시 나뉜다');
});

test('D9 양각·음각이 인쇄 SVG 에도 그려진다', { skip: RUST_SKIP }, () => {
  for (const k of ['emboss', 'engrave']) {
    const a = seed(); const b = seed();
    b.applyCharFormat(0, 0, 0, b.getParagraphLength(0, 0), JSON.stringify({ [k]: true }));
    const svg = b.renderPageSvgWithProfile(0, 'print');
    assert.notEqual(svg, a.renderPageSvgWithProfile(0, 'print'), k);
    assert.match(svg, /fill="#ffffff"|fill="#808080"/, k);
  }
});

// ── 새 명령: 여백·첫 줄 단추(format.ts stepParaIndent 와 같은 값), 문단 번호 새 번호로 시작(restartParaNumber 와 같은 차례) ──
test('왼쪽 여백 늘리기·첫 줄 내어쓰기: 한 글자(글자 크기)씩', () => {
  const d = seed();
  const fs0 = J(d.getCharPropertiesAt(0, 0, 0)).fontSize; // HWPUNIT
  const raw2x = (px) => Math.round((px ?? 0) * 150);
  const p0 = J(d.getParaPropertiesAt(0, 0));
  d.applyParaFormat(0, 0, JSON.stringify({ marginLeft: raw2x(p0.marginLeft) + fs0 * 2 }));
  d.applyParaFormat(0, 0, JSON.stringify({ indent: raw2x(p0.indent) - fs0 * 2 }));
  const p1 = J(reopen(d).getParaPropertiesAt(0, 0));
  // 조회 값은 px(소수 반올림)라 HWPUNIT 로 돌리면 몇 단위 어긋난다
  assert.ok(Math.abs((p1.marginLeft - p0.marginLeft) * 72 / 96 * 100 - fs0) <= 5, `왼쪽 여백 = +1글자: ${p1.marginLeft - p0.marginLeft}px`);
  assert.ok(Math.abs((p1.indent - p0.indent) * 72 / 96 * 100 + fs0) <= 5, `첫 줄 = −1글자: ${p1.indent - p0.indent}px`);
});

test('문단 번호 새 번호로 시작: 그 문단부터 1, 뒤 문단도 이어서', { skip: NUM_SKIP }, () => {
  const d = seed();
  for (const p of [0, 1, 2]) dialogApply(d, p, A, 0);
  assert.match(svgText(d), /1\..*2\..*3\./);
  const oldId = J(d.getParaPropertiesAt(0, 1)).numberingId;
  const def = plan.numberingDefFromDetail(J(d.getNumberingDetail(oldId)));
  const id = d.createNumbering(JSON.stringify({ levelFormats: def.levelFormats, numberFormats: def.numberFormats, startNumber: 1 }));
  for (let p = 1; p < d.getParagraphCount(0); p++) {
    const pp = J(d.getParaPropertiesAt(0, p));
    if (pp.headType !== 'Number') continue;
    if (pp.numberingId !== oldId) break;
    d.applyParaFormat(0, p, JSON.stringify({ numberingId: id }));
  }
  assert.match(svgText(d), /1\.가.*1\.가.*2\.가/, `1. 1. 2. 기대: ${svgText(d).slice(0, 160)}`);
  assert.match(svgText(reopen(d)), /1\.가.*1\.가.*2\.가/);
});

// ── 편집 용지 적용 범위(page-setup-dialog apply 와 같은 차례): 새 구역으로 = 캐럿에서 구역 나누기 뒤 그 구역만 ──
test('편집 용지 적용 범위: 새 구역으로 / 문서 전체', () => {
  const d = seed();
  const pd = J(d.getPageDef(0));
  const r = J(d.splitSection(0, 1, 0));
  d.setPageDef(r.section, JSON.stringify({ ...pd, landscape: true }));
  const x = reopen(d);
  assert.equal(x.getSectionCount(), 2);
  assert.deepEqual([J(x.getPageDef(0)).landscape, J(x.getPageDef(1)).landscape], [false, true]);
  for (let s = 0; s < x.getSectionCount(); s++) x.setPageDef(s, JSON.stringify({ ...pd, marginLeft: pd.marginLeft + 1000 }));
  const y = reopen(x);
  assert.deepEqual([0, 1].map((s) => J(y.getPageDef(s)).marginLeft), [pd.marginLeft + 1000, pd.marginLeft + 1000]);
});

// ── 개요 번호 모양(format.ts openOutlineNumberShape 와 같은 차례): 정의가 있으면 replaceNumberingEx(그 자리), 없으면 새 정의 + 구역 outlineNumberingId ──
test('개요 번호 모양: 구역 개요 번호 정의를 고치면 개요 문단 번호가 바뀌고 저장된다', { skip: RUST_SKIP || (!has('replaceNumberingEx') && '엔진에 replaceNumberingEx 없음') }, async () => {
  const d = seed();
  const st = J(d.getStyleList()).find((s) => /^개요\s*1$/.test(s.name));
  assert.ok(st, '개요 1 스타일');
  d.applyStyle(0, 0, st.id);
  d.applyStyle(0, 1, st.id);
  const levels = Array.from({ length: 10 }, (_, i) => ({ format: i === 0 ? '제^1장' : `^${i + 1}.`, numFormat: 0, start: 1 }));
  const sd = J(d.getSectionDef(0));
  if (sd.outlineNumberingId > 0) d.replaceNumberingEx(sd.outlineNumberingId, JSON.stringify({ levels }));
  else d.setSectionDef(0, JSON.stringify({ ...sd, outlineNumberingId: J(d.createNumberingEx(JSON.stringify({ levels }))).id }));
  assert.match(svgText(d), /제1장.*제2장/, svgText(d).slice(0, 120));
  const bytes = d.exportHwpx();
  const header = (await xmlFiles(bytes))['Contents/header.xml'];
  assert.match(header, /제\^1장/);
  assert.match(svgText(open(bytes)), /제1장.*제2장/);
});

// ── 주석 이전/다음(page.ts moveToNote 와 같은 자리 셈) · 각주를 미주로(convertNote, 이 가지 Rust) ──
test('주석 이전/다음: 엔진 getControls + getControlTextPositions 로 고른 주석에 getNoteEditInfo 가 들어간다', async () => {
  const nav = await import(pathToFileURL(path.join(studio, 'src/ui/note-nav-plan.ts')).href);
  const d = seed();
  d.insertFootnote(0, 0, 3); d.insertEndnote(0, 1, 2); d.insertFootnote(0, 2, 5);
  const counts = Array.from({ length: d.getSectionCount() }, (_, s) => d.getParagraphCount(s));
  const spots = nav.noteSpotsFromControls(J(d.getControls()), counts, (s, p, ci) => J(d.getControlTextPositions(s, p))[ci] ?? 0);
  assert.deepEqual(spots.map((s) => [s.para, s.pos, s.kind]), [[0, 3, 'footnote'], [1, 2, 'endnote'], [2, 5, 'footnote']]);
  const n = nav.pickAdjacentNote(spots, { sec: 0, para: 0, pos: 4 }, 1);
  assert.equal(n.kind, 'endnote');
  assert.equal(J(d.getNoteEditInfo(0, n.para, n.controlIndex)).ok, true);
});

test('각주를 미주로·미주를 각주로', { skip: RUST_SKIP || (!has('convertNote') && '엔진에 convertNote 없음') }, () => {
  const d = seed();
  d.insertFootnote(0, 0, 3); d.insertFootnote(0, 2, 5);
  d.insertTextInFootnote(0, 0, 2, 0, 2, '첫 주석');
  const r = J(d.convertNote(0, 0, 2, true));
  assert.equal(r.changed, true);
  const kinds = (doc) => J(doc.getControls()).filter((c) => ['fn', 'en'].includes(c.ctrlId.trim())).map((c) => c.ctrlId.trim());
  assert.deepEqual(kinds(d), ['en', 'fn']);
  const x = reopen(d);
  assert.deepEqual(kinds(x), ['en', 'fn']);
  assert.match(J(x.getFootnoteInfo(0, 0, 2)).texts.join(''), /첫 주석/);
  assert.equal(J(x.getFootnoteInfo(0, 2, 0)).number, 1, '남은 각주 번호 1');
  assert.equal(J(d.convertNote(0, 0, 2, true)).changed, false);
  J(x.convertNote(0, 0, 2, false));
  assert.deepEqual(kinds(reopen(x)), ['fn', 'fn']);
});
