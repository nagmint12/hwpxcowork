// node --test tests/menu_parity_engine.test.mjs — 한/글 2022 메뉴 대조(2026-12-02, docs/HANGUL2022_MENU_PARITY_2026-12-02.md)에서
// 고친 엔진 동작. 엔진 pkg: RHWP_PKG(기본 vendor/rhwp/pkg). 문단 번호 그리기(서식 D1)는 한/글 PDF 기준 시험 tests/numbering_display.test.mjs 가 본다.
//  1) 그림 자르기 기준(그림 D1): 한/글이 저장한 그림(imgDim ≠ orgSz)의 자르기 칸은 imgClip 이 imgDim 전체면 0 이고, 1mm 자르면 imgDim 안에서만 줄어든다.
//     근거: 한/글 저장본 codes_hangul_all.hwpx 의 imgClip(0,66480,0,15480) = imgDim(66480×15480) — 그림 전체를 보이는 한/글 저장 꼴.
//  2) 그림 테두리 선 종류(그림 D4): lineType 을 읽고 쓰며 저장(lineShape style)·다시 열기에 남는다.
//  3) 표 만들기 크기(표 D1): 글자처럼 취급이 아닌 표도 열 너비·줄 높이 임의 값을 쓴다.
//  4) 표 캡션 '여백 부분까지 너비 확대'(표 D6): captionIncludeMargin 읽기·쓰기·저장.
//  5) 표 테두리 칸별 적용(표 D2 — 편집기 대화상자 길): 가장자리 칸에만 setCellProperties({borderTop}) 하면 안쪽 칸 배경·선이 남는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }
const open = (bytes) => new mod.HwpDocument(new Uint8Array(bytes));
const J = (s) => JSON.parse(s);
const fx = (rel) => fs.readFileSync(path.join(root, rel));
async function sectionXml(bytes, n = 0) {
  const z = await JSZip.loadAsync(bytes);
  return z.file(`Contents/section${n}.xml`).async('string');
}
function firstPicture(doc) {
  for (let s = 0; s < 3; s++) for (let p = 0; p < 40; p++) for (let c = 0; c < 8; c++) {
    try { const pp = J(doc.getPictureProperties(s, p, c)); if (pp && pp.width) return { s, p, c, pp }; } catch { /* 그림 아님 */ }
  }
  throw new Error('그림 없음');
}
function firstTable(doc) {
  for (let p = 0; p < 6; p++) for (let c = 0; c < 6; c++) {
    try { const d = J(doc.getTableDimensions(0, p, c)); if (d.cellCount) return { p, c, ...d }; } catch { /* 표 아님 */ }
  }
  throw new Error('표 없음');
}
const attr = (xml, tag, name) => (new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`).exec(xml) || [])[1];

test('그림 자르기: 한/글 저장본(imgDim ≠ orgSz) — 안 자른 그림은 자르기 0, 1mm 자르면 imgDim 안에서만', async () => {
  const doc = open(fx('tests/fixtures/codes_hangul_all.hwpx'));
  const P = firstPicture(doc);
  assert.deepEqual([P.pp.cropLeft, P.pp.cropTop, P.pp.cropRight, P.pp.cropBottom], [0, 0, 0, 0]);
  doc.setPictureProperties(P.s, P.p, P.c, JSON.stringify({ cropLeft: 283 }));
  const x = await sectionXml(doc.exportHwpx());
  const dimW = Number(attr(x, 'hp:imgDim', 'dimwidth'));
  assert.equal(Number(attr(x, 'hp:imgClip', 'left')), 283);
  assert.equal(Number(attr(x, 'hp:imgClip', 'right')), dimW, '오른쪽 자르기 없음 = imgDim 끝');
  const back = J(doc.getPictureProperties(P.s, P.p, P.c));
  assert.deepEqual([back.cropLeft, back.cropRight], [283, 0]);
  doc.setPictureProperties(P.s, P.p, P.c, JSON.stringify({ cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0 }));
  const y = await sectionXml(doc.exportHwpx());
  assert.equal(Number(attr(y, 'hp:imgClip', 'right')), dimW, '[원래 그림으로] = imgDim 전체(그림 밖으로 가지 않음)');
});

test('그림 테두리 선 종류: 선 없는 그림에 실선 켜기 → 저장·다시 열기·그리기', async () => {
  const doc = open(fx('tests/fixtures/h2022_object_effects_base.hwpx'));
  const P = firstPicture(doc);
  assert.equal(P.pp.lineType, 0);
  doc.setPictureProperties(P.s, P.p, P.c, JSON.stringify({ lineType: 1, borderColor: 0x0000ff, borderWidth: 57 }));
  assert.equal(J(doc.getPictureProperties(P.s, P.p, P.c)).lineType, 1);
  const bytes = doc.exportHwpx();
  assert.match(await sectionXml(bytes, 1).catch(() => sectionXml(bytes, 0)), /<hp:lineShape [^>]*style="SOLID"/);
  const again = open(bytes);
  assert.equal(firstPicture(again).pp.lineType, 1);
  doc.setPictureProperties(P.s, P.p, P.c, JSON.stringify({ lineType: 0 }));
  assert.equal(J(doc.getPictureProperties(P.s, P.p, P.c)).lineType, 0);
});

test('표 만들기: 글자처럼 취급이 아닌 표도 열 너비·줄 높이 임의 값', () => {
  const doc = open(fx('tests/fixtures/h2022_table/widths_3x3.hwpx'));
  const w = Math.round(50 * 7200 / 25.4), hgt = Math.round(20 * 7200 / 25.4);
  const r = J(doc.createTableEx(JSON.stringify({ sectionIdx: 0, paraIdx: 0, charOffset: 0, rowCount: 2, colCount: 2, treatAsChar: false, colWidths: [w, w], rowHeights: [hgt, hgt] })));
  assert.ok(r.ok, JSON.stringify(r));
  const tp = J(doc.getTableProperties(0, r.paraIdx, r.controlIdx));
  const c0 = J(doc.getCellProperties(0, r.paraIdx, r.controlIdx, 0));
  assert.equal(tp.treatAsChar, false);
  assert.equal(c0.width, w);
  assert.equal(c0.height, hgt);
});

test('표 캡션 여백 부분까지 너비 확대: captionIncludeMargin 읽기·쓰기·저장', async () => {
  const doc = open(fx('tests/fixtures/h2022_table/widths_3x3.hwpx'));
  const t = firstTable(doc);
  doc.setTableProperties(0, t.p, t.c, JSON.stringify({ hasCaption: true, captionDirection: 3 }));
  assert.equal(J(doc.getTableProperties(0, t.p, t.c)).captionIncludeMargin, false);
  doc.setTableProperties(0, t.p, t.c, JSON.stringify({ captionIncludeMargin: true }));
  assert.equal(J(doc.getTableProperties(0, t.p, t.c)).captionIncludeMargin, true);
  const again = open(doc.exportHwpx());
  assert.equal(J(again.getTableProperties(0, t.p, t.c)).captionIncludeMargin, true);
});

test('표 테두리 칸별 적용: 가장자리 칸의 위 선만 바꾸면 안쪽 칸 배경·선은 그대로', () => {
  const doc = open(fx('tests/fixtures/h2022_table/widths_3x3.hwpx'));
  const t = firstTable(doc);
  const c4 = J(doc.getCellProperties(0, t.p, t.c, 4));
  doc.setCellProperties(0, t.p, t.c, 4, JSON.stringify({ borderFillId: c4.borderFillId, borderLeft: c4.borderLeft, borderRight: c4.borderRight, borderTop: c4.borderTop, borderBottom: { type: 1, width: 6, color: '#0000ff' }, borderPaintSides: [false, false, false, true], fillType: 'solid', fillColor: '#ffff00', patternColor: '#000000', patternType: -1 }));
  const red = { type: 1, width: 3, color: '#ff0000' };
  for (let i = 0; i < t.cellCount; i++) if (J(doc.getCellInfo(0, t.p, t.c, i)).row === 0) doc.setCellProperties(0, t.p, t.c, i, JSON.stringify({ borderTop: red }));
  const a1 = J(doc.getCellProperties(0, t.p, t.c, 1)), a4 = J(doc.getCellProperties(0, t.p, t.c, 4));
  assert.deepEqual(a1.borderTop, red);
  assert.notEqual(a4.borderTop.color, '#ff0000');
  assert.equal(a4.fillColor, '#ffff00');
  assert.equal(a4.borderBottom.color, '#0000ff');
});
