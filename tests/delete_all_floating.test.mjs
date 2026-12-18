// node --test tests/delete_all_floating.test.mjs — 떠 있는 개체가 든 본문의 선택 지우기(2026-12-14 Ctrl+A → Delete 막힘).
//  RHWP_PKG=<엔진 pkg 폴더> 로 후보 엔진을 시험한다(기본 vendor/rhwp/pkg).
//  문서: tests/fixtures/delete-all-20261214/fixture.hwpx — make-fixture.py 가 만든 합성 문서(사용자 문서 아님)
//    p0 = 구역 정의 + 문단 머리(글자 자리 0)에 떠 있는 선 둘 + '첫 문단', p1 = '가나' + 선 둘(자리 2) + '다라마', p2 = '끝 문단'
//  기준: 같은 폴더 hangul.json — 한/글 2022(12.0.0.3146) 별도 데스크톱 COM, 캐럿 이동·SelectAll 뒤 Delete 하고 다시 저장한 문단별 선 수·글
//    다시 재기: py -3.11 -I tests/fixtures/delete-all-20261214/hangul_fixture.py <fixture.hwpx> <결과.json>
//  편집기 흐름을 따른다: tryDeleteWholeBodySelection → checkDeleteRange(지우기 전 검사) → captureDeleteRange → deleteRange.
//  수정 전 엔진: 같은 자리의 선 둘 때문에 Ctrl+A 지우기가 '같은 자리의 여러 개체' 거절로 실패했고(편집기는 '편집 상태를 확인할 수
//  없습니다' 뒤 편집이 막힘), 선 하나만이면 지우기는 되지만 선(도형)이 남았다(지우기는 표·그림만 했다).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'tests', 'fixtures', 'delete-all-20261214');
const oracle = JSON.parse(fs.readFileSync(path.join(dir, 'hangul.json'), 'utf8'));
const pkg = process.env.RHWP_PKG ? path.resolve(process.env.RHWP_PKG) : path.join(root, 'vendor', 'rhwp', 'pkg');
const rhwp = await import(pathToFileURL(path.join(pkg, 'rhwp.js')).href);
rhwp.initSync({ module: fs.readFileSync(path.join(pkg, 'rhwp_bg.wasm')) });

const open = (name) => new rhwp.HwpDocument(new Uint8Array(fs.readFileSync(path.join(dir, name))));
const sectionXml = async (doc) => (await JSZip.loadAsync(doc.exportHwpx())).file('Contents/section0.xml').async('string');
const paragraphs = (xml) => [...xml.matchAll(/<hp:p\b.*?<\/hp:p>(?=<hp:p\b|<\/hs:sec>)/gs)].map(([p]) => ({
  lines: (p.match(/<hp:line\b/g) ?? []).length,
  text: [...p.matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map((m) => m[1]).join(''),
}));

/** 편집기 DeleteSelectionCommand(같은 구역 본문) 와 같은 차례로 지운다 */
function deleteSelection(doc, [sp, so], [ep, eo]) {
  const whole = doc.tryDeleteWholeBodySelection?.(0, sp, so, ep, eo);
  if (whole !== undefined) return;
  if (typeof doc.checkDeleteRange === 'function') doc.checkDeleteRange(0, sp, so, ep, eo);
  doc.captureDeleteRange(0, sp, ep);
  doc.deleteRange(0, sp, so, ep, eo);
}

// 한/글 사례 → 같은 선택의 엔진 좌표(p0 4자, p1 5자 — 선은 p1 의 글자 자리 2, p2 4자)
const SAME = {
  select_all: [[0, 0], [2, 4]], // Ctrl+A — 편집기의 전체 선택은 문서 처음 ~ 끝
  p0_tail: [[0, 1], [0, 4]],
  p1_all: [[1, 0], [1, 5]],
  p1_before: [[1, 0], [1, 1]],
  p1_inside: [[1, 1], [1, 4]],
  p1_after: [[1, 3], [1, 5]],
  x_p0from1_to_p1_0: [[0, 1], [1, 0]],
  x_p0end_to_p1_1: [[0, 4], [1, 1]],
  x_p1from3_docend: [[1, 3], [2, 4]],
};

for (const [name, [from, to]] of Object.entries(SAME)) {
  test(`${name}: 남는 선·글이 한/글과 같다`, async () => {
    const doc = open('fixture.hwpx');
    deleteSelection(doc, from, to);
    assert.deepEqual(paragraphs(await sectionXml(doc)), oracle.out[name], `한/글 ${oracle.cases[name]}`);
  });
}

// 경계 자리의 남은 차이(고치기 전부터 — 이번 수정과 따로): 한/글은 캐럿을 떠 있는 개체 뒤에 두어 '개체 자리에서 시작한 선택은
// 개체를 남기고, 개체 자리에서 끝난 선택은 지운다'(SelectAll 만 처음 개체까지 지움). 엔진의 글자 축 경계는 반대(시작 자리 포함·끝 자리 제외).
for (const name of ['p0_all', 'p1_end_at_anchor', 'p1_start_at_anchor', 'x_doc_sel', 'x_p0_to_p1_1', 'x_p1from2_docend', 'x_p0end_to_p1_2']) {
  test.todo(`${name}: 개체 자리 경계 — 한/글 ${oracle.cases[name]} 과 다름(캐럿 축 모델 필요)`);
}

// ─── 2차(2026-12-14): 누름틀·메모·형광펜·표 칸에서도 거절하지 않는다 ───────────────────────────────
//  문서: make-fixture2.py(표 칸 cell·cell-field·cell-mark = codes_hangul_cells.hwpx 첫 칸 '가나'+선 둘+'다라마', body-mark = fixture 의 p1 '나' 형광펜),
//    make-memo.mjs(fixture-memo = p0 에 메모, fixture-memo-p2 = p2 에 메모), fixture-field.hwpx(p1 '나' 누름틀)
//  기준: hangul2.json — 한/글 2022 별도 데스크톱 COM(hangul_fixture2.py), 지운 뒤 문단(표 칸은 첫 칸 문단)마다 선 수·글·누름틀·형광펜
//  수정 전 엔진: 본문은 '필드나 같은 자리의 여러 개체를 포함한 경계 삭제는 아직 지원하지 않습니다'로 거절(편집기는 지우지 못함),
//    표 칸은 선(도형)을 남기고 누름틀은 빈 채로 남겼다.
const oracle2 = JSON.parse(fs.readFileSync(path.join(dir, 'hangul2.json'), 'utf8')).out;
const info = (p) => ({
  lines: (p.match(/<hp:line\b/g) ?? []).length,
  text: [...p.replace(/<hp:markpen(Begin|End)\b[^>]*\/>/g, '').matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map((x) => x[1]).join(''),
  fields: [...p.matchAll(/<hp:fieldBegin\b[^>]*\btype="([A-Z_]+)"/g)].map((x) => x[1]),
  fieldEnds: (p.match(/<hp:fieldEnd\b/g) ?? []).length,
  markpens: (p.match(/<hp:markpenBegin\b/g) ?? []).length,
});
const snapshot2 = (xml, cell) => cell
  ? [...xml.match(/<hp:tc\b.*?<\/hp:tc>/s)[0].matchAll(/<hp:p\b.*?<\/hp:p>/gs)].map(([p]) => info(p))
  : [...xml.matchAll(/<hp:p\b.*?<\/hp:p>(?=<hp:p\b|<\/hs:sec>)/gs)].map(([p]) => info(p));
function deleteCase(doc, cell, range) {
  if (!cell) return deleteSelection(doc, range[0], range[1]);
  let ci = -1; // 표 = 본문 문단 1 의 개체, 첫 칸
  for (let c = 0; c < 4 && ci < 0; c++) { try { if (doc.getCellParagraphCount(0, 1, c, 0) > 0) ci = c; } catch {} }
  doc.deleteRangeInCell(0, 1, ci, 0, 0, range[0], 0, range[1]);
}
// [문서, 한/글 사례, 엔진 범위] — 본문 [[문단, 글자], [문단, 글자]], 표 칸 [글자, 글자]
const BODY2 = (doc) => [[doc, 'select_all', [[0, 0], [2, 4]]], [doc, 'p1_all', [[1, 0], [1, 5]]],
  [doc, 'p1_from1_end', [[1, 1], [1, 5]]], [doc, 'x_p1from1_docend', [[1, 1], [2, 4]]]];
const SAME2 = [
  ...BODY2('fixture-field'), ...BODY2('body-mark'), ['body-mark', 'p1_1_4', [[1, 1], [1, 4]]],
  ...['cell', 'cell-field', 'cell-mark'].flatMap((doc) => [[doc, 'c_all', [0, 5]], [doc, 'c_from1_end', [1, 5]], [doc, 'c_selall', [0, 5]]]),
  ['cell', 'c_inside', [1, 4]], ['cell-mark', 'c_inside', [1, 4]], ['cell-field', 'c_start_at_anchor', [1, 2]],
  ['fixture-memo', 'select_all', [[0, 0], [2, 4]]], ['fixture-memo', 'x_p1_to_end', [[1, 0], [2, 4]]],
  ['fixture-memo-p2', 'select_all', [[0, 0], [2, 4]]], ['fixture-memo-p2', 'x_p1_to_end', [[1, 0], [2, 4]]],
  ['fixture-memo-p2', 'x_p0from1_docend', [[0, 1], [2, 4]]],
];
for (const [name, key, range] of SAME2) {
  test(`${name} ${key}: 거절하지 않고 남는 선·글·누름틀·형광펜이 한/글과 같다, 저장 뒤 다시 열어도 같다`, async () => {
    const cell = name.startsWith('cell');
    const doc = open(name + '.hwpx');
    deleteCase(doc, cell, range);
    const bytes = doc.exportHwpx();
    const xml = (await JSZip.loadAsync(bytes)).file('Contents/section0.xml');
    const got = snapshot2(await xml.async('string'), cell);
    assert.deepEqual(got, oracle2[`${name}:${key}`].after, `한/글 ${oracle2[`${name}:${key}`].seq}`);
    const again = new rhwp.HwpDocument(new Uint8Array(bytes));
    assert.deepEqual(snapshot2(await sectionXml(again), cell), got, '저장 → 다시 열기');
  });
}
// 경계 틈의 남은 차이(위 todo 와 같은 까닭 — 엔진의 글자 축 경계는 시작 틈 포함·끝 틈 제외): 거절은 없고 결과만 다르다
for (const [name, key] of [['fixture-field', 'x_doc_sel'], ['body-mark', 'x_doc_sel'], ['fixture-field', 'p1_1_4'],
  ['fixture-field', 'x_p0from1_to_p1_3'], ['body-mark', 'p1_na'], ['body-mark', 'x_p0from1_to_p1_3'], ['cell-field', 'c_inside'],
  ['cell', 'c_end_at_anchor'], ['cell-mark', 'c_end_at_anchor'], ['cell-field', 'c_end_at_anchor'], ['cell', 'c_start_at_anchor'],
  ['cell-mark', 'c_start_at_anchor'], ['cell', 'c_na'], ['cell-mark', 'c_na'], ['fixture-memo', 'p0_all'], ['fixture-memo-p2', 'p0_all']]) {
  test.todo(`${name} ${key}: 개체·부호 자리 경계 — 한/글 ${oracle2[`${name}:${key}`].seq} 과 다름(캐럿 축 모델 필요)`);
}

test('누름틀이 든 경계 문단도 미리 검사가 거절하지 않는다', async () => {
  const doc = open('fixture-field.hwpx');
  if (typeof doc.checkDeleteRange !== 'function') assert.fail('엔진에 checkDeleteRange 가 없다');
  const before = await sectionXml(doc);
  doc.checkDeleteRange(0, 1, 1, 2, 4); // 수정 전: '경계 삭제는 아직 지원하지 않습니다'
  assert.equal(await sectionXml(doc), before, '미리 검사는 문서를 바꾸지 않는다');
});

test('미리 검사는 통과한 범위에서 던지지 않는다(정상 대조군)', () => {
  const doc = open('fixture.hwpx');
  if (typeof doc.checkDeleteRange !== 'function') assert.fail('엔진에 checkDeleteRange 가 없다');
  for (const [from, to] of Object.values(SAME)) doc.checkDeleteRange(0, from[0], from[1], to[0], to[1]);
  assert.throws(() => doc.checkDeleteRange(0, 2, 0, 1, 0), /범위/);
  assert.throws(() => doc.checkDeleteRange(0, 0, 3, 0, 1), /오프셋/);
});
