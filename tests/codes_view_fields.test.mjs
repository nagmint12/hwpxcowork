// node --test tests/codes_view_fields.test.mjs — 필드 종류별 조판 부호 표지 이름·폭이 한/글 2022 와 같은가(편집기 엔진 rhwp WASM, RHWP_PKG 또는 vendor/rhwp/pkg).
//  기준: 숨은 전용 한/글 2022 실측(CPU 관문 -Kind hangul) — 보기 켬에서 부호 뒤 칸 − 앞 칸 = 표지 글자 칸(한글 2칸, `[ ]`·공백 1칸),
//   부호 이름은 KeyIndicator(시작 자리에서 그 종류 이름). 보기 끔에서도 시작·끝 앞에 캐럿 자리가 있고 칸은 0(숨은 부호 아님).
//   - 2026-12-02 artifacts/codes-audit-20261202/3-hangul-reference.md §2: 메모 11/9 · 누름틀 13/11 · 하이퍼링크 17/15 · 문서 정보 16/14.
//   - 2026-12-03 artifacts/followup-20261203/labels/hangul/run1/positions.txt(시험지 tools/build_fields.py, 측정 tools/probe_fields.py):
//     상호 참조 16/14 · 계산식 13/11 · 책갈피 영역 18/16 · 날짜 코드(DATE·DOC_DATE) 16/14 · 파일 경로 16/14 · 사용자 정보 18/16 ·
//     문서 정보 16/14 · 메일 머지 16/14 · 개인 정보 16/14 · 하이퍼링크 17/15.
//   - 보기 켬/끔의 linesegarray 는 같다(줄 나눔·줄 자리는 표지와 관계없다).
// 시험 문서: tests/fixtures/codes_hangul_fields.hwpx = codes_hangul_all.hwpx 뒤에 종류마다 'Fnn 이름' 문단과 '가나[시작]마바[끝]다라' 문단을
//  덧붙이고 한/글 2022 가 보기 켬 상태로 다시 저장한 것(글은 지어낸 것, 날짜·파일 경로·문서 정보 필드 글은 한/글이 다시 셈한 값).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }

const FIELDS = path.join(root, 'tests', 'fixtures', 'codes_hangul_fields.hwpx');
const open = (f) => new mod.HwpDocument(new Uint8Array(fs.readFileSync(f)));
const SKIP = typeof open(FIELDS).getCodeGap !== 'function' && '엔진에 조판 부호 틈 API 가 없습니다';

const em = 10 * 96 / 72;   // 시험지 글자 모양 10pt
const cellW = (n) => n * em / 2;
const near = (a, b, eps = 0.3) => Math.abs(a - b) <= eps;
const isLabel = (t) => typeof t === 'string' && /^\[[^\]]+\]$/.test(t);
/** 표지 글자 칸 수 — 한/글 상태 줄 '칸'(한글 2, ASCII 1) */
const cellsOf = (s) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);

// [문단, 한/글 부호 이름(KeyIndicator), 시작 표지 칸, 끝 표지 칸, 필드 안 글 길이] — 한/글 2022 실측
const CASES = [
  [7, '메모', 11, 9, 2],
  [11, '누름틀', 13, 11, 6],
  [12, '문서 정보', 16, 14, null],
  [25, '하이퍼링크', 17, 15, 2],
  [27, '상호 참조', 16, 14, 2],
  [29, '계산식', 13, 11, 2],
  [31, '책갈피 영역', 18, 16, 2],
  [33, '날짜 코드', 16, 14, null],
  [35, '날짜 코드', 16, 14, null],
  [37, '파일 경로', 16, 14, null],
  [39, '사용자 정보', 18, 16, 2],
  [41, '문서 정보', 16, 14, null],
  [43, '메일 머지', 16, 14, 2],
  [45, '개인 정보', 16, 14, 2],
];

/** 모든 쪽의 본문 줄(문단 pi) — 칸·글상자·머리말 밖 */
function linesOf(doc, pi) {
  const out = [];
  for (let p = 0; p < doc.pageCount(); p++) {
    const tree = JSON.parse(doc.getPageRenderTree(p));
    (function walk(n, inner) {
      const sub = inner || ['Cell', 'TextBox', 'Header', 'Footer', 'FootnoteArea'].includes(n.type);
      if (!sub && n.type === 'TextLine' && (pi === undefined || n.pi === pi)) out.push({ page: p, pi: n.pi, y: n.bbox.y, h: n.bbox.h, runs: (n.children ?? []).filter((c) => c.type === 'TextRun') });
      for (const c of n.children ?? []) walk(c, sub);
    })(tree, false);
  }
  return out;
}
const gap = (doc, para, charOffset) => JSON.parse(doc.getCodeGap(JSON.stringify({ sec: 0, para, charOffset })));

test('필드 종류마다 [이름 시작]…[이름 끝] — 한/글 이름·칸 수, 시작은 필드 글 앞·끝은 뒤', { skip: SKIP }, () => {
  const doc = open(FIELDS);
  doc.setShowControlCodes(true);
  for (const [pi, name, startCells, endCells, innerLen] of CASES) {
    const [line] = linesOf(doc, pi);
    assert.ok(line, `p${pi} 줄`);
    const labels = line.runs.filter((r) => isLabel(r.text)).sort((a, b) => a.bbox.x - b.bbox.x);
    assert.deepEqual(labels.map((r) => r.text), [`[${name} 시작]`, `[${name} 끝]`], `p${pi} ${name} 표지`);
    const [s, e] = labels;
    assert.equal(cellsOf(s.text), startCells, `p${pi} 시작 표지 칸(한/글 ${startCells})`);
    assert.equal(cellsOf(e.text), endCells, `p${pi} 끝 표지 칸(한/글 ${endCells})`);
    assert.ok(near(s.bbox.w, cellW(startCells)), `p${pi} 시작 표지 폭 = ${startCells}칸(${s.bbox.w})`);
    assert.ok(near(e.bbox.w, cellW(endCells)), `p${pi} 끝 표지 폭 = ${endCells}칸(${e.bbox.w})`);
    // 글 흐름: 가나 | [시작] | 필드 글 | [끝] | 다라 (한/글: 가나 뒤 칸 5 에 시작 표지)
    const text = line.runs.filter((r) => !isLabel(r.text) && r.text !== '').sort((a, b) => a.bbox.x - b.bbox.x);
    const first = text[0]; const last = text[text.length - 1];
    assert.equal(first.text, '가나', `p${pi} 첫 글`); assert.equal(last.text, '다라', `p${pi} 끝 글`);
    const inner = text.slice(1, -1);
    assert.ok(inner.length > 0, `p${pi} 필드 글`);
    if (innerLen !== null && name !== '누름틀') assert.equal(inner.map((r) => r.text).join('').length, innerLen, `p${pi} 필드 글 길이`);
    assert.ok(near(s.bbox.x, first.bbox.x + first.bbox.w), `p${pi} [시작] 은 가나 바로 뒤`);
    assert.ok(near(inner[0].bbox.x, s.bbox.x + s.bbox.w), `p${pi} 필드 글은 [시작] 바로 뒤`);
    const innerEnd = Math.max(...inner.map((r) => r.bbox.x + r.bbox.w));
    assert.ok(near(e.bbox.x, innerEnd), `p${pi} [끝] 은 필드 글 바로 뒤`);
    assert.ok(near(last.bbox.x, e.bbox.x + e.bbox.w), `p${pi} 다라는 [끝] 바로 뒤`);
  }
});

test('보기 켬/끔: 줄 수·줄 y 같고 끔에는 표지 없음 — 필드 시험지 전체', { skip: SKIP }, () => {
  const doc = open(FIELDS);
  const shape = () => linesOf(doc).map((l) => `${l.page}:${l.pi}:${l.y.toFixed(2)}:${l.h.toFixed(2)}`);
  doc.setShowControlCodes(false);
  const off = shape();
  const offLabels = linesOf(doc).flatMap((l) => l.runs).filter((r) => isLabel(r.text)).length;
  doc.setShowControlCodes(true);
  const on = shape();
  assert.deepEqual(on, off, '줄 수·줄 자리 같다');
  assert.equal(offLabels, 0, '보기 끔에는 표지 없음');
  assert.equal(doc.pageCount(), 2, '한/글 2쪽');
});

test('캐럿 틈: 필드 시작·끝 앞뒤에 멈출 자리(보기 끔에도 숨은 부호 아님) · 지우기 이름', { skip: SKIP }, () => {
  const doc = open(FIELDS);
  for (const [pi, name, , , innerLen] of CASES.filter((c) => c[0] >= 25 && c[4] !== null)) {
    const a = gap(doc, pi, 2).codes;
    assert.deepEqual(a.map((c) => [c.mark, c.label, c.hidden, c.item, c.kind]), [[`[${name} 시작]`, name, false, 'control', 'field']], `p${pi} 시작 틈`);
    const b = gap(doc, pi, 2 + innerLen).codes;
    assert.deepEqual(b.map((c) => [c.mark, c.hidden, c.item]), [[`[${name} 끝]`, false, 'fieldEnd']], `p${pi} 끝 틈`);
  }
  // 하이퍼링크: 보기 켬, [하이퍼링크 시작] 뒤 Backspace 는 그 부호(이름 '하이퍼링크', 갈래 field — 편집기는 종전 길)
  const t = JSON.parse(doc.getCodeDeleteTarget(JSON.stringify({ sec: 0, para: 25, charOffset: 2, direction: 'backward', codes: true, gap: 1 })));
  assert.equal(t.found, true); assert.equal(t.label, '하이퍼링크'); assert.equal(t.kind, 'field');
  // 보기 끔·틈 자리를 모르는 캐럿은 글 붙은 필드 표지를 지우기 대상으로 보지 않는다(종전 규칙 — 글자 지우기)
  assert.equal(JSON.parse(doc.getCodeDeleteTarget(JSON.stringify({ sec: 0, para: 25, charOffset: 4, direction: 'backward', codes: false }))).found, false);
});

test('하이퍼링크 경계 넣기: 틈 자리를 모르는 캐럿은 종전대로 링크 밖, 화살표로 선 캐럿은 [시작] 앞 = 밖 · 뒤 = 안', { skip: SKIP }, () => {
  const linkOf = (doc) => JSON.parse(doc.getHyperlinkContext(JSON.stringify({ section: 0, para: 25, cellPath: [] }))).links.map((l) => [l.start, l.end]);
  const ins = (doc, g) => JSON.parse(doc.insertTextAtCodeGap(JSON.stringify({ sec: 0, para: 25, charOffset: 2, gap: g, text: 'X' })));
  assert.deepEqual(linkOf(open(FIELDS)), [[2, 4]]);
  let doc = open(FIELDS); ins(doc, -1);
  assert.deepEqual(linkOf(doc), [[3, 5]], '누른 자리(틈 모름): 링크 밖 — 링크가 한 칸 밀린다');
  doc = open(FIELDS); ins(doc, 0);
  assert.deepEqual(linkOf(doc), [[3, 5]], '[하이퍼링크 시작] 앞: 링크 밖');
  doc = open(FIELDS); ins(doc, 1);
  assert.deepEqual(linkOf(doc), [[2, 5]], '[하이퍼링크 시작] 뒤: 링크 안');
});
