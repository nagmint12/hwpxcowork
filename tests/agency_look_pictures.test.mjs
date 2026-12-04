// 표 꼴의 칸 그림: 자르기(crop)와 한 문단에 나란히 놓인 그림(para)(2026-12-04).
// 실측(private/round5/run3-mcst): 문체부 끝 로고 띠를 표 꼴로 배웠더니 ① '대체불가 대한민국'은 띠 그림(341280×43140) 가운데만 보이는 자르기(imgClip)였는데
// 꼴에 자르기가 없어 그림 전체가 21.5×12.3mm 칸에 눌려 그려졌고 ② 한 문단에 나란히 놓인 공공누리 표시 둘이 위아래로 쌓였다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadDoc, saveDoc, logoPng } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';
import { extractTableLook, applyTableLook } from '../engine/agency/table-look.js';
import { TableLookSchema } from '../server/agency-look.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const IMG = { 띠: logoPng(400, 50, 'diamond'), 고리: logoPng(80, 80, 'ring'), 마름모: logoPng(90, 45, 'diamond', [20, 120, 60], [200, 40, 40]) };
const tagIn = (xml, t) => new RegExp(`<hp:${t}\\b[^>]*/?>`).exec(xml)?.[0] || '';
const at = (tag, k) => Number(new RegExp(`\\b${k}="([^"]*)"`).exec(tag)?.[1]);

/** 예시: 1×2 표 — 0칸 = 띠 그림의 가운데만 보이는 그림(자르기), 1칸 = 한 문단에 그림 둘 */
function example() {
  const doc = blank();
  const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['', '']], headerRows: 0 });
  doc.editTable(tableKey, [{ op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: [{ figure: { aid: '띠', widthMm: 20 } }] }], { images: (a) => IMG[a] });
  doc.editTable(tableKey, [{ op: 'cell_paragraphs', row: 0, col: 1, count: 1, paragraphs: [{ figure: [{ aid: '고리', widthMm: 12 }, { aid: '마름모', widthMm: 16 }] }] }], { images: (a) => IMG[a] });
  // 0칸 그림을 한/글처럼 자른다: 띠 그림(400×50px = 30000×3750 HU)의 가운데 40%·org 는 dim 의 1/3
  const sec = doc.sections[0];
  const pic = /<hp:pic\b[\s\S]*?<\/hp:pic>/.exec(sec.xml)[0];
  const cut = pic.replace(/<hp:imgClip\b[^>]*\/>/, '<hp:imgClip left="9000" right="21000" top="0" bottom="3750"/>')
    .replace(/<hp:orgSz\b[^>]*\/>/, '<hp:orgSz width="10000" height="1250"/>');
  sec.load(sec.xml.replace(pic, cut));
  return { doc: loadDoc(saveDoc(doc)), tableKey };
}

test('꼴 칸 그림: 예시의 자르기(crop 비율)와 같은 문단(para)을 배우고, 입히면 같은 자르기·한 문단에 나란히', () => {
  const ex = example();
  assert.equal(ex.doc.figures().map((f) => `${f.ref}#${f.n}`).join(' '), `${ex.tableKey.replace(/#t\d+$/, '')}/n0#1 ${ex.tableKey.replace(/#t\d+$/, '')}/n1#1 ${ex.tableKey.replace(/#t\d+$/, '')}/n1#2`, '예시: 1칸 한 문단에 그림 둘');
  const look = extractTableLook(ex.doc, ex.tableKey, { kind: 'fixed' });
  const [band] = look.cells[0][0].pictures; const pair = look.cells[0][1].pictures;
  assert.deepEqual(band.crop, { left: 0.3, right: 0.7, top: 0, bottom: 1, org_w: 0.33333, org_h: 0.33333 }, JSON.stringify(band.crop));
  assert.equal(pair.length, 2); assert.deepEqual(pair.map((p) => p.para), [0, 0], '둘 다 칸의 0째 문단');
  assert.equal(pair[0].crop, undefined, '자르지 않은 그림은 crop 없음');
  // 저장 꼴(그림 이름으로) — 스키마 통과
  const names = new Map();
  for (const row of look.cells) for (const c of row) for (const p of c?.pictures || []) { const n = `b${p.bin}`; names.set(n, Buffer.from(ex.doc.binaryItem(p.bin).bytes)); p.image = n; delete p.bin; }
  assert.equal(TableLookSchema.safeParse(look).success, true, JSON.stringify(TableLookSchema.safeParse(look).error?.issues?.slice(0, 2)));

  const doc = blank();
  const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['', '']], headerRows: 0 });
  applyTableLook(doc, tableKey, look, { imageOf: (n) => names.get(n) });
  const out = loadDoc(saveDoc(doc));
  const base = tableKey.replace(/#t\d+$/, '');
  assert.equal(out.figures().map((f) => `${f.ref}#${f.n}`).join(' '), `${base}/n0#1 ${base}/n1#1 ${base}/n1#2`, '입힌 표도 1칸 한 문단에 그림 둘(위아래로 쌓지 않는다)');
  const pics = [...out.sections[0].xml.matchAll(/<hp:pic\b[\s\S]*?<\/hp:pic>/g)].map((m) => m[0]);
  const clip = tagIn(pics[0], 'imgClip'); const dim = tagIn(pics[0], 'imgDim'); const org = tagIn(pics[0], 'orgSz');
  const dw = at(dim, 'dimwidth');
  assert.equal(dw, 30000, '그림 파일 크기 그대로(px × 75)');
  assert.equal(at(clip, 'left'), 9000); assert.equal(at(clip, 'right'), 21000);
  assert.equal(at(org, 'width'), 10000, 'orgSz 도 예시 비율');
  assert.match(tagIn(pics[1], 'imgClip'), /left="0"/, '자르지 않은 그림은 전체');
});

test('앞 판 꼴(crop·para 없음)은 종전대로 — 그림마다 문단 하나·자르기 없음', () => {
  const doc = blank();
  const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['']], headerRows: 0 });
  const look = { kind: 'fixed', rows: 1, cols: 1, cells: [[{ pictures: [{ image: '고리', width_mm: 12, height_mm: 12 }, { image: '마름모', width_mm: 16, height_mm: 8 }] }]] };
  applyTableLook(doc, tableKey, look, { imageOf: (n) => IMG[n] });
  const base = tableKey.replace(/#t\d+$/, '');
  assert.equal(loadDoc(saveDoc(doc)).figures().map((f) => `${f.ref}#${f.n}`).join(' '), `${base}/n0#1 ${base}/n1#1`);
});
