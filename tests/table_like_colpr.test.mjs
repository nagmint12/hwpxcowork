// [hwpx-cowork] 2026-12-20 S3 표 본뜨기(table {like, rows})가 본보기 칸 문단 머리의 단 정의(hp:ctrl>hp:colPr)를 새 칸으로 옮긴다
// (19번 재시험 — 칸 안 1단 정의 7 → 6: engine/doc.js _tableStyle cell 이 colPr 을 싣고 engine/table.js tableXml 이 칸 첫 문단 머리 run 에 쓴다).
// 두 길: 본문 새 표(insertTableAfter) · 칸 안 새 표(editTable cell_paragraphs {table:{like}} — _cellTableFactory). 문서는 빈 문서 틀에 엔진으로 만든 합성 문서.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';

const COL = '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>';
const ROWS = [['구분', '가', '나'], ['첫째', '1', '2'], ['둘째', '3', '4']];
const colCount = (x) => (x.match(/<hp:colPr\b/g) || []).length;

/** 본보기 표(3×3) 하나 든 문서 — (1,1) 칸 첫 문단 머리에 칸 안 1단 정의(제 run, 글자 모양 '0') */
async function modelDoc() {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  doc.insertTableAfter(0, 0, { rows: ROWS, headerRows: 1 }, { author: 't' });
  const zip = await JSZip.loadAsync(saveDoc(doc));
  const name = Object.keys(zip.files).find((n) => /section0\.xml$/.test(n));
  let xml = await zip.file(name).async('string');
  const at = xml.indexOf('<hp:cellAddr colAddr="1" rowAddr="1"/>');
  const tc = xml.lastIndexOf('<hp:tc ', at);
  const p = xml.indexOf('<hp:p ', tc);
  const open = xml.indexOf('>', p) + 1;
  xml = xml.slice(0, open) + `<hp:run charPrIDRef="0">${COL}</hp:run>` + xml.slice(open);
  zip.file(name, xml);
  return loadDoc(await zip.generateAsync({ type: 'nodebuffer' }));
}
/** 표 열쇠의 (r,c) 칸 첫 문단 XML */
function cellHead(doc, key, r, c) {
  const { sec, t } = doc._tableTarget(key);
  const x = t.cells.find((y) => y.row === r && y.col === c);
  return sec.xml.slice(x.paras[0].start, x.paras[0].end);
}

test('본문 새 표: 같은 크기 like 는 본보기 (1,1) 칸의 단 정의를 그 칸 첫 문단 머리 run 에 옮긴다', async () => {
  const doc = await modelDoc();
  const like = doc.tables()[0].key;
  assert.equal(colCount(cellHead(doc, like, 1, 1)), 1, '본보기 준비');
  const before = colCount(doc.sections[0].xml);
  doc.insertTableAfter(0, 0, { rows: [['항목', '갑', '을'], ['하나', '5', '6'], ['둘', '7', '8 아홉']], headerRows: 1, like }, { author: 't' });
  const made = doc.tables()[0].key;
  assert.notEqual(made, doc.tables()[1].key);
  assert.equal(colCount(doc.sections[0].xml), before + 1, '문서 전체 단 정의 하나 늚');
  const head = cellHead(doc, made, 1, 1);
  assert.match(head, /^<hp:p\b[^>]*><hp:run charPrIDRef="0"><hp:ctrl><hp:colPr\b[^>]*\/><\/hp:ctrl><\/hp:run><hp:run\b[^>]*><hp:t>5<\/hp:t>/);
  for (const [r, c] of [[0, 0], [1, 0], [2, 2]]) assert.equal(colCount(cellHead(doc, made, r, c)), 0, `(${r},${c}) 칸은 본보기에 단 정의가 없다`);
  // 칸 글 두 문단(U+2029) — 단 정의 없는 칸은 그대로, 단 정의는 첫 문단에만(한 칸에 하나)
  const { t } = doc._tableTarget(made);
  assert.equal(t.cells.find((y) => y.row === 2 && y.col === 2).paras.length, 2);
  // 저장·다시 읽기에서도 남는다(글은 그대로)
  const again = loadDoc(saveDoc(doc));
  assert.equal(colCount(again.sections[0].xml), before + 1);
  assert.match(cellHead(again, again.tables()[0].key, 1, 1), /<hp:t>5<\/hp:t>/);
});

test('본문 새 표: 본보기 칸에 단 정의가 없으면 새 표에도 없다(예전과 같은 XML)', async () => {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  doc.insertTableAfter(0, 0, { rows: ROWS, headerRows: 1 }, { author: 't' });
  const like = doc.tables()[0].key;
  const before = colCount(doc.sections[0].xml);
  doc.insertTableAfter(0, 0, { rows: ROWS, headerRows: 1, like }, { author: 't' });
  assert.equal(colCount(doc.sections[0].xml), before);
});

test('칸 안 새 표(cell_paragraphs {table:{like}}): 본보기 칸의 단 정의도 옮긴다', async () => {
  const doc = await modelDoc();
  const like = doc.tables()[0].key;
  // 칸 안 표를 품을 바깥 표(2×2)를 본보기 앞에
  doc.insertTableAfter(0, 0, { rows: [['바깥', ''], ['', '']], headerRows: 0 }, { author: 't' });
  const host = doc.tables()[0].key;
  const modelKey = doc.tables().find((x) => x.key !== host && colCount(cellHead(doc, x.key, 1, 1)) === 1).key;
  const before = colCount(doc.sections[0].xml);
  doc.editTable(host, [{ op: 'cell_paragraphs', row: 1, col: 1, count: 1, paragraphs: [{ table: { rows: [['항목', '갑', '을'], ['하나', '5', '6'], ['둘', '7', '8']], headerRows: 1, like: modelKey } }] }]);
  assert.equal(colCount(doc.sections[0].xml), before + 1, '칸 안 새 표에 단 정의 하나');
  const { sec, t } = doc._tableTarget(host);
  const cell = t.cells.find((y) => y.row === 1 && y.col === 1);
  const inner = sec.xml.slice(cell.paras[0].start, cell.paras.at(-1).end);
  assert.match(inner, /<hp:tbl\b[\s\S]*<hp:run charPrIDRef="0"><hp:ctrl><hp:colPr\b[^>]*\/><\/hp:ctrl><\/hp:run><hp:run\b[^>]*><hp:t>5<\/hp:t>/);
  assert.equal(colCount(loadDoc(saveDoc(doc)).sections[0].xml), before + 1);
});
