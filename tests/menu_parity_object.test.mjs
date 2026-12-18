// node --test tests/menu_parity_object.test.mjs — 한/글 2022 메뉴 대조(2026-12-03, 표·그림 영역) 엔진 값 확인.
//  감사 artifacts/menu-parity-20261202/audit/table.md 의 D11(칸 안 표에서 바깥 표가 바뀜)·D4(셀 너비가 칸 하나만)·
//  D5(표 크기·크기 고정)·D10(한 줄로 입력)을 엔진 호출로 본다. 편집기 명령·대화상자가 부르는 것과 같은 호출을 그대로 한다.
//  - D11: 엔진 `tableOpByPath` 가 칸 안 표만 바꾸고 바깥 표는 그대로, 저장·다시 열기·그리기·되돌리기(스냅샷)·서버 diffDocs 덩어리.
//  - D4: 대화상자 셀 너비가 만드는 칸 크기 조절 묶음(rhwp-studio/src/ui/table-size-updates.ts)으로 열 전체가 같이 바뀌고 다시 열어도 격자가 맞는다.
//  - D5·D10: 표 sizeProtect·셀 lineWrap 읽기·쓰기 → HWPX(hp:sz protect·hp:subList lineWrap) → 다시 열기.
//  기대값의 근거: 감사 재현(07-out.txt: 줄 추가가 바깥 1→2줄)·OWPML 속성 이름. 한/글 새 실측은 하지 않았다.
// 엔진 pkg: RHWP_PKG(기본 vendor/rhwp/pkg), 편집기 소스: RHWP_STUDIO(기본 vendor/rhwp/rhwp-studio).
// 새 엔진 API(tableOpByPath·lineWrap·sizeProtect)가 없는 pkg 에서는 그 시험을 건너뛴다(= 미검증).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { HwpxDoc, diffDocs } from '../engine/doc.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
const studioDir = path.resolve(root, process.env.RHWP_STUDIO || 'vendor/rhwp/rhwp-studio');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }

const fx = (rel) => fs.readFileSync(path.join(root, rel));
const open = (bytes) => new mod.HwpDocument(new Uint8Array(bytes));
const J = (s) => JSON.parse(s);
const HAS_PATH_OP = typeof mod.HwpDocument.prototype.tableOpByPath === 'function';
const SKIP_NEW = !HAS_PATH_OP && `엔진(${pkgDir})에 tableOpByPath 가 없습니다 — 새 엔진 빌드 뒤 RHWP_PKG 로 다시 돌린다(미검증)`;
const sizeModPath = path.join(studioDir, 'src/ui/table-size-updates.ts');
const sizeMod = fs.existsSync(sizeModPath) ? await import(pathToFileURL(sizeModPath).href) : null;

const NESTED = 'tests/fixtures/h2022_table/nested_formula_hangul.hwpx';

/** 바깥 표(문단 0)와 칸 안 표의 경로(hitTest 가 주는 caret cellPath 와 같은 꼴) */
function nestedAt(doc) {
  const outer = { s: 0, p: 0, c: 2 };
  const path = [{ controlIndex: 2, cellIndex: 0, cellParaIndex: 0 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }];
  const dims = J(doc.getTableDimensionsByPath(0, 0, JSON.stringify(path)));
  assert.ok(dims.cellCount > 0, '칸 안 표');
  return { outer, path, pathJson: JSON.stringify(path), dims };
}
const outerDims = (doc) => J(doc.getTableDimensions(0, 0, 2));
const innerDims = (doc, n) => J(doc.getTableDimensionsByPath(0, 0, n.pathJson));
const innerCell = (doc, n, cell) => J(doc.getCellPropertiesByPath(0, 0, n.pathJson, cell));

test('D11 전제: 서버 diffDocs 는 칸 안 표만 바뀐 문서를 덩어리로 본다(기존 경로판 resizeTableCellsByPath 로 바꾼 문서)', async () => {
  const base = await HwpxDoc.load(fx(NESTED));
  const doc = open(fx(NESTED));
  const n = nestedAt(doc);
  doc.resizeTableCellsByPath(0, 0, n.pathJson, JSON.stringify([{ cellIdx: 0, heightDelta: 2000 }, { cellIdx: 1, heightDelta: 2000 }, { cellIdx: 2, heightDelta: 2000 }]));
  const r = await diffDocs(base, await HwpxDoc.load(doc.exportHwpx()));
  assert.ok(r.hunks.length >= 1, '덩어리 없음 — 서버 저장본에서 빠진다');
  assert.equal(r.hunks.filter((h) => h.unsupported || h.kind === 'unsupported').length, 0);
});

test('D11: tableOpByPath — 칸 안 표만 바뀌고 바깥 표는 그대로', { skip: SKIP_NEW }, async () => {
  const base = await HwpxDoc.load(fx(NESTED));
  const doc = open(fx(NESTED));
  const n = nestedAt(doc);
  const outerBefore = outerDims(doc);
  const snap = doc.saveSnapshot();
  const svgBefore = doc.renderPageSvg(0);

  const r = J(doc.tableOpByPath(0, 0, n.pathJson, 'insertTableRow', JSON.stringify([n.dims.rowCount - 1, true])));
  assert.equal(r.rowCount, n.dims.rowCount + 1);
  assert.equal(innerDims(doc, n).rowCount, n.dims.rowCount + 1, '안쪽 표 줄 추가');
  assert.deepEqual(outerDims(doc), outerBefore, '바깥 표 그대로(감사 07: 바깥 1→2줄이던 것)');

  doc.tableOpByPath(0, 0, n.pathJson, 'setCellProperties', JSON.stringify([0, JSON.stringify({ verticalAlign: 2 })]));
  assert.equal(innerCell(doc, n, 0).verticalAlign, 2, '안쪽 칸 세로 아래');
  assert.notEqual(J(doc.getCellProperties(0, 0, 2, 0)).verticalAlign, 2, '바깥 칸 그대로');

  doc.tableOpByPath(0, 0, n.pathJson, 'insertTableColumn', JSON.stringify([0, true]));
  assert.equal(innerDims(doc, n).colCount, n.dims.colCount + 1);
  doc.tableOpByPath(0, 0, n.pathJson, 'mergeTableCells', JSON.stringify([0, 0, 0, 1]));
  assert.equal(J(doc.getCellInfoByPath(0, 0, n.pathJson)).colSpan, 2, '안쪽 첫 칸 합침');
  doc.tableOpByPath(0, 0, n.pathJson, 'splitTableCellInto', JSON.stringify([0, 0, 1, 2, false, false]));
  doc.tableOpByPath(0, 0, n.pathJson, 'deleteTableColumn', JSON.stringify([0]));
  assert.equal(innerDims(doc, n).colCount, n.dims.colCount);
  const tp = J(doc.tableOpByPath(0, 0, n.pathJson, 'getTableProperties', '[]'));
  assert.equal(typeof tp.cellSpacing, 'number');
  doc.tableOpByPath(0, 0, n.pathJson, 'setTableProperties', JSON.stringify([JSON.stringify({ cellSpacing: 150 })]));
  assert.equal(J(doc.tableOpByPath(0, 0, n.pathJson, 'getTableProperties', '[]')).cellSpacing, 150);
  assert.notEqual(J(doc.getTableProperties(0, 0, 2)).cellSpacing, 150, '바깥 표 셀 간격 그대로');
  assert.deepEqual(outerDims(doc), outerBefore);
  assert.notEqual(doc.renderPageSvg(0), svgBefore, '그림이 바뀐다');

  // 저장·다시 열기
  const bytes = doc.exportHwpx();
  const re = open(bytes);
  assert.deepEqual(outerDims(re), outerBefore);
  assert.equal(innerDims(re, n).rowCount, n.dims.rowCount + 1);
  assert.equal(innerCell(re, n, 0).verticalAlign, 2);
  // 서버 diffDocs 덩어리
  const d = await diffDocs(base, await HwpxDoc.load(bytes));
  assert.ok(d.hunks.length >= 1);
  assert.equal(d.hunks.filter((h) => h.unsupported || h.kind === 'unsupported').length, 0);
  // 되돌리기(편집기는 칸 안 표 명령을 문서 스냅샷으로 기록한다)
  doc.restoreSnapshot(snap);
  assert.deepEqual(innerDims(doc, n), n.dims);
  assert.equal(doc.renderPageSvg(0), svgBefore);
});

test('D11: 칸 안 표 계산식(setTableCellFormula·evaluateTableFormula)도 그 표의 칸', { skip: SKIP_NEW }, () => {
  const doc = open(fx(NESTED));
  const n = nestedAt(doc);
  const before = J(doc.getCellProperties(0, 0, 2, 0));
  const v = doc.tableOpByPath(0, 0, n.pathJson, 'evaluateTableFormula', JSON.stringify([0, 0, '=1+2', false]));
  assert.match(v, /3/);
  assert.deepEqual(J(doc.getCellProperties(0, 0, 2, 0)), before);
});

test('D4: 셀 너비 = 열 크기 조절 — 같은 열 다른 줄도 같이 바뀌고 다시 열어도 격자가 맞는다', { skip: !sizeMod && `편집기 소스 없음(${sizeModPath})` }, () => {
  const doc = open(fx('tests/fixtures/h2022_table/widths_3x3.hwpx'));
  let t = null;
  for (let p = 0; p < 4 && !t; p++) for (let c = 0; c < 6 && !t; c++) { try { const d = J(doc.getTableDimensions(0, p, c)); if (d.cellCount) t = { p, c, ...d }; } catch { /* */ } }
  const infos = [...Array(t.cellCount).keys()].map((i) => J(doc.getCellInfo(0, t.p, t.c, i)));
  const cp = J(doc.getCellProperties(0, t.p, t.c, 4));
  const updates = sizeMod.buildTableSizeUpdates(infos, t, { anchorCell: 4, anchorWidth: cp.width, anchorWidthTarget: cp.width + 2000 });
  const col = infos[4].col;
  const widthsOf = (d) => [...Array(t.cellCount).keys()].map((i) => J(d.getCellProperties(0, t.p, t.c, i)).width);
  const before = widthsOf(doc);
  doc.resizeTableCells(0, t.p, t.c, JSON.stringify(updates));
  const after = widthsOf(doc);
  assert.equal(after[4], cp.width + 2000, '앵커 칸 새 너비');
  infos.forEach((c, i) => assert.equal(after[i] - before[i], c.col === col ? 2000 : 0, `칸 ${i}`));
  const re = open(doc.exportHwpx());
  assert.deepEqual(widthsOf(re), after, '다시 열어도 같은 격자(종전 12000 → 12356)');
});

test('D5·D10: 표 크기 고정·셀 한 줄로 입력 — 읽기·쓰기·HWPX·다시 열기', { skip: SKIP_NEW }, async () => {
  const doc = open(fx('tests/fixtures/h2022_table/widths_3x3.hwpx'));
  const p = 0; let c = 0;
  for (; c < 6; c++) { try { if (J(doc.getTableDimensions(0, p, c)).cellCount) break; } catch { /* */ } }
  assert.equal(J(doc.getTableProperties(0, p, c)).sizeProtect, false);
  assert.equal(J(doc.getCellProperties(0, p, c, 1)).lineWrap, 0);
  doc.setTableProperties(0, p, c, JSON.stringify({ sizeProtect: true }));
  doc.setCellProperties(0, p, c, 1, JSON.stringify({ lineWrap: 1 }));
  const bytes = doc.exportHwpx();
  const xml = await (await JSZip.loadAsync(bytes)).file('Contents/section0.xml').async('string');
  assert.match(/<hp:tbl\b[\s\S]*?<hp:sz\b[^>]*>/.exec(xml)[0], /protect="1"/);
  assert.match(xml, /lineWrap="SQUEEZE"/);
  const re = open(bytes);
  assert.equal(J(re.getTableProperties(0, p, c)).sizeProtect, true);
  assert.equal(J(re.getCellProperties(0, p, c, 1)).lineWrap, 1);
});

/** 문서의 첫 그림 자리 */
function firstPicture(doc) {
  for (let s = 0; s < doc.getSectionCount(); s++) for (let p = 0; p < doc.getParagraphCount(s); p++) for (let c = 0; c < 16; c++) {
    try { const pp = J(doc.getPictureProperties(s, p, c)); if (pp?.width) return { s, p, c, pp }; } catch { /* 그림 아님 */ }
  }
  throw new Error('그림 없음');
}

test('그림: 하이퍼링크·본문 위치·같은 쪽 — 읽기·쓰기·HWPX(hp:pic href·textFlow·holdAnchorAndSO)·다시 열기', { skip: SKIP_NEW }, async () => {
  const doc = open(fx('tests/fixtures/h2022_object_effects_base.hwpx'));
  const P = firstPicture(doc);
  assert.equal(P.pp.hyperlink, '');
  assert.equal(typeof P.pp.textFlow, 'string');
  doc.setPictureProperties(P.s, P.p, P.c, JSON.stringify({ hyperlink: 'https://www.korea.kr', textFlow: 'LargestOnly', keepWithAnchor: true }));
  const bytes = doc.exportHwpx();
  const xml = await (await JSZip.loadAsync(bytes)).file(`Contents/section${P.s}.xml`).async('string');
  const pic = /<hp:pic\b[^>]*>/.exec(xml)[0];
  assert.match(pic, /href="https:\/\/www\.korea\.kr;1;0;0;"/, '한/글 저장본과 같은 꼴(주소;1;0;0;)');
  assert.match(pic, /textFlow="LARGEST_ONLY"/);
  assert.match(xml, /holdAnchorAndSO="1"/);
  const re = J(open(bytes).getPictureProperties(P.s, P.p, P.c));
  assert.equal(re.hyperlink, 'https://www.korea.kr');
  assert.equal(re.textFlow, 'LargestOnly');
  assert.equal(re.keepWithAnchor, true);
  doc.setPictureProperties(P.s, P.p, P.c, JSON.stringify({ hyperlink: '' }));
  assert.equal(J(doc.getPictureProperties(P.s, P.p, P.c)).hyperlink, '');
});

test('캡션 번호 넣기 — 그림 캡션 캐럿 자리에 그림 번호(atno)가 더해지고 저장·다시 열기에 남는다', { skip: SKIP_NEW }, async () => {
  const doc = open(fx('tests/fixtures/h2022_object_effects_base.hwpx'));
  const P = firstPicture(doc);
  if (!P.pp.hasCaption) doc.setPictureProperties(P.s, P.p, P.c, JSON.stringify({ hasCaption: true }));
  const count = async (bytes) => {
    const xml = await (await JSZip.loadAsync(bytes)).file(`Contents/section${P.s}.xml`).async('string');
    return (xml.match(/<hp:autoNum\b[^>]*numType="PICTURE"/g) ?? []).length;
  };
  const before = await count(doc.exportHwpx());
  const r = J(doc.insertCaptionNumber(JSON.stringify({ sec: P.s, para: P.p, cellPath: [{ controlIndex: P.c, cellIndex: 0, cellParaIndex: 0 }], charOffset: 0 })));
  assert.equal(r.charOffset, 1);
  const bytes = doc.exportHwpx();
  assert.equal(await count(bytes), before + 1);
  assert.equal(await count(open(bytes).exportHwpx()), before + 1);
  assert.throws(() => doc.insertCaptionNumber(JSON.stringify({ sec: P.s, para: P.p, charOffset: 0 })));
});
