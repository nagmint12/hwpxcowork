// 목적: 카드뉴스·표지처럼 종이를 덮는 바탕 위에 도형·글을 얹은 PDF(디자인 쪽)와, 그때 함께 고친 변환 규칙(2026-12-28)이 유지되는지 본다.
//   쪽 크기 표가 다음 쪽과 이어지지 않는다 · 한국어 cMap · 기울인 글 · 그러데이션 · ▲▼ · 바탕글과 빈 문단 10pt · 글 시작 자리 = 왼쪽 여백
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { pdfToHwpx } from '../engine/pdf2/index.js';

/** 쪽 내용 여러 개 → PDF(600×600). F1 = Helvetica, K1 = 유니코드 표 없는 Adobe-Korea1 글꼴, S1 = 가로 그러데이션 */
function pdfOf(contents) {
  const n = contents.length, first = 9;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${contents.map((_, i) => `${first + 2 * i} 0 R`).join(' ')}] /Count ${n} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /TestTitle /Encoding /Identity-H /DescendantFonts [5 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /TestTitle /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /DW 1000 /FontDescriptor 6 0 R >>',
    '<< /Type /FontDescriptor /FontName /TestTitle /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 850 /Descent -150 /CapHeight 700 /StemV 80 >>',
    '<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 600 0] /Function 8 0 R /Extend [true true] >>',
    '<< /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >>',
  ];
  contents.forEach((c, i) => {
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 600] /Contents ${first + 2 * i + 1} 0 R /Resources << /Font << /F1 3 0 R /K1 4 0 R >> /Shading << /S1 7 0 R >> >> >>`);
    objs.push(`<< /Length ${Buffer.byteLength(c)} >>\nstream\n${c}\nendstream`);
  });
  let out = '%PDF-1.5\n';
  const at = [];
  objs.forEach((o, i) => { at.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const text = (x, y, s, size = 14, rgb = '0 0 0') => `${rgb} rg BT /F1 ${size} Tf ${x} ${y} Td (${s}) Tj ET\n`;
const rect = (x, y, w, h, rgb) => `${rgb} rg ${x} ${y} ${w} ${h} re f\n`;
/** 파란 종이 + 흰 상자 + 막대 셋 + 왼쪽 60pt 에서 시작하는 글 세 줄 */
const card = k => rect(0, 0, 600, 600, '0.2 0.4 0.7') + rect(40, 40, 520, 520, '1 1 1') + rect(100, 80, 40, 150, '0.9 0.4 0.3') + rect(200, 80, 40, 100, '0.9 0.4 0.3') + rect(300, 80, 40, 180, '0.9 0.4 0.3') +
  text(60, 500, `Card number ${k} first body line`) + text(60, 470, `Card number ${k} second body line`) + text(60, 440, `Card number ${k} third body line`) + text(105, 60, 'A') + text(205, 60, 'B') + text(305, 60, 'C');
async function read(bytes) {
  const z = await JSZip.loadAsync(bytes);
  return { h: await z.file('Contents/header.xml').async('string'), s: await z.file('Contents/section0.xml').async('string'), z };
}
const sizeOf = (h, id) => Number(new RegExp(`<hh:charPr id="${id}" height="(\\d+)"`).exec(h)[1]);

test('디자인 쪽: 바탕이 쪽 크기 표가 되지 않고 쪽마다 따로 남는다', async () => {
  const { bytes, stats } = await pdfToHwpx(pdfOf([card(1), card(2), card(3)]));
  const { s } = await read(bytes);
  assert.equal(stats.designPages, 3);
  assert.equal(stats.joinedTables || 0, 0);
  assert.equal((s.match(/<hp:tbl /g) || []).length, 0, '막대·바탕은 표가 아니다');
  assert.equal((s.match(/<hp:p [^>]*pageBreak="1"/g) || []).length, 2);
  const fills = [...s.matchAll(/faceColor="([^"]+)"/g)].map(m => m[1]);
  assert.equal(fills.filter(c => /^#3366B[23]$/.test(c)).length, 3, '쪽마다 바탕 사각형 하나: ' + fills.join(' '));
  for (const k of [1, 2, 3]) assert.match(s, new RegExp(`Card number ${k} third body line`));
});

test('디자인 쪽: 글이 시작하는 자리가 왼쪽 여백', async () => {
  const { bytes, stats } = await pdfToHwpx(pdfOf([card(1), card(2)]));
  const { s } = await read(bytes);
  const left = Number(/<hp:margin [^>]*left="(\d+)"/.exec(s)[1]);
  assert.ok(Math.abs(left - 6000) <= 30, `왼쪽 여백 ${left}(60pt 이어야 한다)`);
  assert.equal(stats.margins.left, left);
});

test('바탕글은 10pt, 빈 간격 문단은 제 높이에 드는 크기', async () => {
  const { bytes } = await pdfToHwpx(pdfOf([text(60, 500, 'Plain page first line here') + text(60, 300, 'Plain page second line here')]));
  const { h, s } = await read(bytes);
  const st = /<hh:style id="0"[^>]*name="바탕글"[^>]*charPrIDRef="(\d+)"/.exec(h);
  assert.equal(sizeOf(h, st[1]), 1000);
  const c = await read((await pdfToHwpx(pdfOf([card(1)]))).bytes);
  const blank = [...c.s.matchAll(/<hp:p [^>]*paraPrIDRef="(\d+)"[^>]*><hp:run charPrIDRef="(\d+)">(?:(?!<hp:t>|<\/hp:p>)[\s\S])*?<\/hp:run><\/hp:p>/g)];
  for (const [, pp, cp] of blank) {
    const line = Number(new RegExp(`<hh:paraPr id="${pp}"[\\s\\S]*?<hh:lineSpacing type="FIXED" value="(\\d+)"`).exec(c.h)?.[1] ?? 0);
    if (line >= 1000) assert.equal(sizeOf(c.h, cp), 1000, `줄 높이 ${line} 인 빈 문단`);
  }
  assert.ok(s.includes('Plain page second line here'));
});

test('유니코드 표 없는 한국어 글꼴의 글자를 읽는다(cMap)', async () => {
  // Adobe-Korea1 CID 1086 = '가'(KS X 1001 첫 한글), 1861 = '만', 2706 = '족', 1576 = '도' — 카드뉴스 제목에서 확인한 값
  const cid = [1861, 2706, 1576].map(v => v.toString(16).padStart(4, '0')).join('');
  const { bytes } = await pdfToHwpx(pdfOf([`0 0 0 rg BT /K1 20 Tf 60 500 Td <${cid}> Tj ET\n` + text(60, 460, 'body line of the page')]));
  assert.match((await read(bytes)).s, /만족도/);
});

test('비스듬한 글은 돌린 글맵시로 남는다', async () => {
  const a = 10 * Math.PI / 180, m = [Math.cos(a), -Math.sin(a), Math.sin(a), Math.cos(a)].map(v => v.toFixed(5)).join(' ');
  const { bytes } = await pdfToHwpx(pdfOf([text(60, 500, 'body line of the page') + `0 0 0 rg BT /F1 40 Tf ${m} 100 400 Tm (Slanted) Tj ET\n`]));
  const { s } = await read(bytes);
  const t = /<hp:textart [^>]*text="Slanted"[\s\S]*?<\/hp:textart>/.exec(s)?.[0];
  assert.ok(t, '글맵시가 없다');
  assert.match(t, /<hp:rotationInfo angle="10"/);
});

test('그러데이션 바탕은 그림으로, 증감 세모는 ▲▼ 글자로', async () => {
  const tri = (x, y, up) => `0 0 1 rg ${up ? `${x} ${y} m ${x + 10} ${y} l ${x + 5} ${y + 9} l h f` : `${x} ${y + 9} m ${x + 10} ${y + 9} l ${x + 5} ${y} l h f`}\n`;
  const c = 'q 0 0 600 600 re W n /S1 sh Q\n' + rect(50, 380, 300, 160, '1 1 1') + text(60, 500, 'Change against last year') + tri(60, 440, false) + text(72, 440, '0.01') + tri(160, 440, true) + text(172, 440, '0.08');
  const { bytes, stats } = await pdfToHwpx(pdfOf([c]));
  const { s, z } = await read(bytes);
  assert.equal(stats.designPages, 1);
  assert.ok(Object.keys(z.files).some(n => /BinData\/image\d+\.png/.test(n)), '그러데이션 그림이 없다');
  assert.match(s, /▼/); assert.match(s, /▲/);
  assert.doesNotMatch(s, /Y\s*0\.01/);
});
