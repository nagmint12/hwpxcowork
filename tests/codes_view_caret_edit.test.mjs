// node --test tests/codes_view_caret_edit.test.mjs — 캐럿이 그려진 자리 = 실제 편집 자리(편집기 엔진 rhwp WASM, RHWP_PKG 또는 vendor/rhwp/pkg).
//  2026-12-15 사용자 보고: '현재 커서의 편집 위치와 실제 편집이 다르다'(첫 줄 부호 앞 Backspace 가 엉뚱한 부호를 묻고, 친 글이 표지 반대편에 들어감).
//  기준(독립 근거):
//   - 한/글 2022 조판 부호 보기 켬 실측(artifacts/codes-audit-20261202/3-hangul-reference.md — 빈 누름틀 p11: 누름틀 앞 col5,
//     안내문 머리 col18 = [누름틀 시작] 표지 바로 뒤, 안내문 끝 col29, 누름틀 뒤 col40): 보기 켬에서 캐럿은 부호 앞뒤마다 서고
//     표지가 글을 민다 — 친 글은 캐럿이 선 그 틈 자리에 들어간다(앞 표지 뒤·뒤 표지 앞).
//   - 틈 끝(모든 표지 뒤)에 그려진 캐럿에서 친 글은 모든 표지 뒤다([메모 끝]·[하이퍼링크 시작]·[누름틀 끝] 뒤).
//   - 빈 누름틀 안(시작·끝 사이) 캐럿은 [누름틀 시작] 표지 바로 뒤(안내문 머리)에 그려지고, 친 글이 누름틀 안 첫 글이 된다.
//  시험 문서: tests/fixtures/codes_hangul_all.hwpx(p7 메모, p11 빈 누름틀) · codes_hangul_fields.hwpx(p25 하이퍼링크).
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

const ALL = path.join(root, 'tests', 'fixtures', 'codes_hangul_all.hwpx');
const FIELDS = path.join(root, 'tests', 'fixtures', 'codes_hangul_fields.hwpx');
const J = (s) => JSON.parse(s);
const open = (f, on = true) => { const d = new mod.HwpDocument(new Uint8Array(fs.readFileSync(f))); d.setShowControlCodes(on); return d; };
const SKIP = typeof open(ALL).getCodeGapCaretAt !== 'function' && '엔진에 조판 부호 틈 API 가 없습니다';

const gap = (d, para, off) => J(d.getCodeGap(JSON.stringify({ sec: 0, para, charOffset: off })));
const marks = (d, para, off) => gap(d, para, off).codes.map((c) => c.mark);
/** 문단 para 의 조판 부호 표지 상자 [{text, x, w}] (쪽 0~1) */
function labels(d, para) {
  const out = [];
  for (let page = 0; page < Math.min(2, d.pageCount()); page++) {
    (function walk(n) {
      if (n.type === 'TextRun' && n.pi === para && /^\[[^\]]+\]$/.test(n.text || '')) out.push({ text: n.text, x: n.bbox.x, w: n.bbox.w, page });
      for (const c of n.children || []) walk(c);
    })(J(d.getPageRenderTree(page)));
  }
  return out;
}
/** 문단 para 의 논리 자리 off 에 Z 를 넣고(틈 자리 g, -1 = 모름) 그 뒤 Z 앞·뒤 틈의 부호 */
function typeZ(f, para, off, g, on = true) {
  const d = open(f, on);
  const r = J(d.insertTextAtCodeGap(JSON.stringify({ sec: 0, para, charOffset: off, gap: g, text: 'Z' })));
  assert.ok(r.ok, `넣기 실패 ${JSON.stringify(r)}`);
  return { before: marks(d, para, off), after: marks(d, para, off + 1) };
}

test('빈 누름틀(p11) 보기 켬 — 누름틀 안 캐럿은 [누름틀 시작] 표지 바로 뒤', { skip: SKIP }, () => {
  const d = open(ALL);
  const g = gap(d, 11, 2);
  assert.deepEqual(g.codes.map((c) => c.mark), ['[누름틀 시작]', '[누름틀 끝]']);
  const ls = labels(d, 11);
  const begin = ls.find((l) => l.text === '[누름틀 시작]');
  const end = ls.find((l) => l.text === '[누름틀 끝]');
  assert.ok(begin && end, '표지 상자');
  const at = (b) => J(d.getCodeGapCaretAt(JSON.stringify({ sec: 0, para: 11, charOffset: 2, gap: b }))).x;
  assert.ok(Math.abs(at(0) - begin.x) <= 0.2, `앞 = [누름틀 시작] 왼쪽 (${at(0)} / ${begin.x})`);
  assert.ok(Math.abs(at(1) - (begin.x + begin.w)) <= 0.2, `안 = [누름틀 시작] 오른쪽 (${at(1)} / ${begin.x + begin.w})`);
  assert.ok(Math.abs(at(2) - (end.x + end.w)) <= 0.2, `뒤(틈 끝) = [누름틀 끝] 오른쪽 (${at(2)} / ${end.x + end.w})`);
});

test('빈 누름틀(p11) 보기 켬 — 친 글은 캐럿이 선 틈 자리에(앞·안·뒤)', { skip: SKIP }, () => {
  assert.deepEqual(typeZ(ALL, 11, 2, 0), { before: [], after: ['[누름틀 시작]', '[누름틀 끝]'] }, '누름틀 앞');
  assert.deepEqual(typeZ(ALL, 11, 2, 1), { before: ['[누름틀 시작]'], after: ['[누름틀 끝]'] }, '누름틀 안');
  assert.deepEqual(typeZ(ALL, 11, 2, 2), { before: ['[누름틀 시작]', '[누름틀 끝]'], after: [] }, '누름틀 뒤(틈 자리 n)');
  assert.deepEqual(typeZ(ALL, 11, 2, -1), { before: ['[누름틀 시작]', '[누름틀 끝]'], after: [] }, '누름틀 뒤(틈 자리 모름 = 틈 끝)');
});

test('빈 누름틀(p11) 보기 켬 — 안내문을 누르면 누름틀 안 틈 자리', { skip: SKIP }, () => {
  const d = open(ALL);
  const ls = labels(d, 11);
  const begin = ls.find((l) => l.text === '[누름틀 시작]');
  const end = ls.find((l) => l.text === '[누름틀 끝]');
  const tree = J(d.getPageRenderTree(begin.page));
  let line = null;
  (function walk(n) { if (n.type === 'TextLine' && n.pi === 11) line = line || n.bbox; for (const c of n.children || []) walk(c); })(tree);
  const h = J(d.hitTest(begin.page, (begin.x + begin.w + end.x) / 2, line.y + line.h / 2));
  assert.equal(h.paragraphIndex, 11);
  assert.equal(h.isField, true);
  assert.equal(h.codeGap, 1, `안내문 적중 ${JSON.stringify(h)}`);
});

test('틈 끝 캐럿(틈 자리 모름)의 넣기 = 모든 표지 뒤 — [메모 끝]·[하이퍼링크 시작]', { skip: SKIP }, () => {
  // p7: '…[메모 시작]가나[메모 끝]…' — 논리 자리 4 앞 틈 = [메모 끝]
  assert.deepEqual(marks(open(ALL), 7, 4), ['[메모 끝]']);
  assert.deepEqual(typeZ(ALL, 7, 4, -1).before, ['[메모 끝]'], '켬: 메모 뒤');
  // 끔 보기도 틈 끝 = [메모 끝] 뒤(메모 밖). 한/글 2022 실측(save-cmp `out/h-all.json` codes_hangul_all 끔 p7): 표지가 안 보여도 [메모 끝] 앞(k5, col 12 →
  // 'T:마바Z FE' 메모 안)과 뒤(k6, col 20 → 'FE T:Z다라' 메모 밖) 두 멈출 자리가 따로 있고, 틈 끝 캐럿은 뒤 자리다(편집기 r7 도 두 자리 모두 한/글과 같음).
  // 2026-12-15 이전 기대 '끔: 메모 안(예전 그대로 — 메모를 늘림)'은 멈출 자리가 겹친다고 본 것이었다.
  assert.deepEqual(typeZ(ALL, 7, 4, -1, false).before, ['[메모 끝]'], '끔: 메모 뒤(틈 끝)');
  // p25 하이퍼링크 시작 표지 — 켬: 표지 뒤(링크 안)
  assert.deepEqual(marks(open(FIELDS), 25, 2), ['[하이퍼링크 시작]']);
  assert.deepEqual(typeZ(FIELDS, 25, 2, -1).before, ['[하이퍼링크 시작]'], '켬: 링크 시작 표지 뒤');
  assert.deepEqual(typeZ(FIELDS, 25, 2, -1, false).before, [], '끔: 링크 밖(2026-12-03 규칙 그대로)');
});

// 표 칸 문단: 적중이 싣는 캐럿 사각형 = 그 자리에 편집기가 그리는 캐럿(getCodeGapCaretAt) — 칸 안 조판 부호 표지가 글을 칸 밖으로 밀어
//  캐럿을 칸 끝에 붙이는 경우(cellOverflowed)에도 같아야 한다. 그리고 칸 안 멈출 자리마다 그 캐럿 x 를 누르면 그 자리로 돌아온다
//  (겹치는 자리 — 같은 x 의 다른 자리 — 는 뺀다). 2026-12-15 — 칸 [메모 시작][메모 끝] 만 든 줄의 왼쪽을 누르면 틈 끝으로 가던 것.
const CELLS = path.join(root, 'tests', 'fixtures', 'codes_hangul_cells.hwpx');
test('표 칸 문단 보기 켬 — 적중 캐럿 = 그린 캐럿, 멈출 자리 왕복', { skip: SKIP }, () => {
  const d = open(CELLS);
  const tree = J(d.getPageRenderTree(0));
  const cellLines = [];
  (function walk(n, inCell) {
    if (n.type === 'TextLine' && inCell) cellLines.push(n.bbox);
    for (const c of n.children || []) walk(c, inCell || n.type === 'Cell' || n.type === 'TableCell');
  })(tree, false);
  assert.ok(cellLines.length >= 2, '칸 글줄');
  const tgtOf = (h) => ({ sec: h.sectionIndex, para: h.parentParaIndex, cellPath: h.cellPath });
  let checked = 0;
  const seenStops = new Map();
  for (const ln of cellLines) {
    const y = ln.y + ln.h / 2;
    for (let x = Math.floor(ln.x) - 4; x <= Math.ceil(ln.x + ln.w) + 4; x += 2) {
      const h = J(d.hitTest(0, x, y));
      if (!h.cellPath || !h.cellPath.length || h.isField) continue;
      const t = tgtOf(h);
      const n = J(d.getCodeGap(JSON.stringify({ ...t, charOffset: h.charOffset }))).codes.length;
      const g = typeof h.codeGap === 'number' && h.codeGap < n ? h.codeGap : n;
      const c = J(d.getCodeGapCaretAt(JSON.stringify({ ...t, charOffset: h.charOffset, gap: g })));
      assert.ok(Math.abs(c.x - h.cursorRect.x) <= 0.2, `x=${x}: 적중 캐럿 ${h.cursorRect.x} ≠ 그린 캐럿 ${c.x} (${JSON.stringify(h.cellPath)} 자리 ${h.charOffset}:${g})`);
      const key = `${JSON.stringify(h.cellPath)}|${h.charOffset}|${g}`;
      if (!seenStops.has(key)) seenStops.set(key, { t, off: h.charOffset, g, x: c.x, y });
      checked++;
    }
  }
  assert.ok(checked > 10, `견준 적중 ${checked}`);
  // 왕복: 멈출 자리의 그린 캐럿 x 를 누르면 그 자리(같은 x 에 다른 자리가 없을 때)
  const xs = [...seenStops.values()];
  for (const s of xs) {
    if (xs.some((o) => o !== s && Math.abs(o.x - s.x) < 0.6 && Math.abs(o.y - s.y) < 1)) continue;
    const h = J(d.hitTest(0, s.x, s.y));
    const n = J(d.getCodeGap(JSON.stringify({ ...s.t, charOffset: h.charOffset }))).codes.length;
    const g = typeof h.codeGap === 'number' && h.codeGap < n ? h.codeGap : n;
    assert.equal(`${h.charOffset}:${g}`, `${s.off}:${s.g}`, `x=${s.x}: 누른 자리 ${JSON.stringify(h.cellPath)}`);
  }
});
