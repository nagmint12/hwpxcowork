// 목적: 2026-12-28 PDF 변환 개선(글·그림이 사라지던 꼴)이 유지되는지 본다 — 가로줄 없는 통계표, 쪽을 넘는 표의 나눔, 사선 옆 제목, 속 빈 테두리, 사진 위 테두리·막, 표에서 먼 글
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { pdfToHwpx } from '../engine/pdf2/index.js';

/** 쪽 내용 여러 개 → PDF(600×800). F1 = Helvetica, Im1 = 2×2 회색 사진, G1 = 투명도 40% */
function pdfOf(contents) {
  const first = 6, objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${contents.map((_, i) => `${first + 2 * i} 0 R`).join(' ')}] /Count ${contents.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 9 >>\nstream\n406080A0>\nendstream', '<< /Type /ExtGState /ca 0.4 >>'];
  contents.forEach((c, i) => { objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents ${first + 2 * i + 1} 0 R /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> /ExtGState << /G1 5 0 R >> >> >>`, `<< /Length ${Buffer.byteLength(c)} >>\nstream\n${c}\nendstream`); });
  let out = '%PDF-1.5\n'; const at = [];
  objs.forEach((o, i) => { at.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = Buffer.byteLength(out);
  return Buffer.from(out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`, 'latin1');
}
const text = (x, y, s, size = 10) => `0 0 0 rg BT /F1 ${size} Tf ${x} ${y} Td (${s}) Tj ET\n`, line = (a, b, c, d) => `0.5 w 0 0 0 RG ${a} ${b} m ${c} ${d} l S\n`;
const read = async b => { const z = await JSZip.loadAsync(b); return { s: await z.file('Contents/section0.xml').async('string'), h: await z.file('Contents/header.xml').async('string') }; };
const plain = s => (s.match(/<hp:t>[\s\S]*?<\/hp:t>/g) || []).join(' ').replace(/<[^>]+>/g, '');

test('가로줄 없는 통계표는 그림이 아니라 행마다 나뉜 표가 된다', async () => {
  let c = '0.4 0.47 0.72 rg 50 700 500 40 re f\n' + line(50, 740, 550, 740) + line(50, 700, 550, 700) + line(50, 450, 550, 450);
  for (const x of [200, 290, 380, 470]) c += line(x, 450, x, 700);
  ['Name', 'All', 'Young', 'Adult', 'Senior'].forEach((h, k) => { c += text([60, 240, 320, 410, 500][k], 715, h); });
  for (let r = 0; r < 12; r++) [`Region ${r}`, 1000 + r, 200 + r, 700 + r, 90 + r].forEach((v, k) => { c += text([60, 255, 345, 435, 525][k], 685 - 20 * r, v); });
  const { bytes, stats } = await pdfToHwpx(pdfOf([c])), { s } = await read(bytes);
  assert.equal(stats.tables, 1); assert.equal(stats.charts || 0, 0);
  assert.ok(Number(/rowCnt="(\d+)"/.exec(s)[1]) >= 13, '행이 나뉘지 않았다');
  for (const v of ['Region 11', '1011', '211', '711', '101']) assert.ok(plain(s).includes(v), v + ' 이 없다');
});

test('쪽을 넘는 표: 새 행에서 이어지면 행을 나누지 않는 표로', async () => {
  const page = (rows, top, base) => { let c = line(50, top, 550, top); for (let r = 0; r < rows; r++) c += line(50, top - 30 * (r + 1), 550, top - 30 * (r + 1)) + text(60, top - 20 - 30 * r, `Row ${base + r}`) + text(310, top - 20 - 30 * r, `Value ${base + r}`); for (const x of [50, 300, 550]) c += line(x, top, x, top - 30 * rows); return c; };
  const { bytes, stats } = await pdfToHwpx(pdfOf([page(23, 750, 1), page(23, 750, 24)])), { s } = await read(bytes);
  assert.equal(stats.joinedTables, 1);
  assert.match(s, /<hp:tbl [^>]*pageBreak="TABLE"/);
});

test('옆을 지나는 가는 사선 띠가 제목을 지우지 않는다', async () => {
  const { bytes, stats } = await pdfToHwpx(pdfOf([text(60, 600, 'Chapter title stays', 30) + text(60, 120, 'body line of the page') + '0.4 0.2 0.6 rg 20 200 m 580 790 l 582 788 l 22 198 l h f\n']));
  assert.equal(stats.coveredChars || 0, 0);
  assert.match(plain((await read(bytes)).s), /Chapter title stays/);
});

test('네모를 뚫은 채움은 속이 빈 테두리', async () => {
  const { bytes } = await pdfToHwpx(pdfOf([text(60, 700, 'body line of the page') + '0 0 0 rg 100 300 300 200 re 102 302 296 196 re f*\n']));
  assert.doesNotMatch((await read(bytes)).s, /faceColor="#000000"[^>]*\/><\/hc:fillBrush><hp:shadow/);
});

test('사진 위의 테두리·반투명 막이 사진을 덮지 않는다', async () => {
  const photo = 'q 300 0 0 200 100 300 cm /Im1 Do Q\n';
  const a = await pdfToHwpx(pdfOf([text(60, 700, 'body line of the page') + '1 1 1 rg 100 300 300 200 re f\n' + photo + '3 w 0.5 0.2 0.7 RG 98 298 304 204 re S\n']));
  const sa = (await read(a.bytes)).s;
  assert.match(sa, /<hp:pic /);
  const frame = /<hp:rect [\s\S]*?<\/hp:rect>/.exec(sa)?.[0] || '';
  assert.doesNotMatch(frame, /faceColor="#FFFFFF"/, '테두리 안을 흰색으로 칠했다');
  const b = await pdfToHwpx(pdfOf([text(60, 700, 'body line of the page') + photo + 'q /G1 gs 1 1 1 rg 100 300 300 200 re f Q\n']));
  const sb = (await read(b.bytes)).s;
  assert.match(sb, /<hp:pic /); assert.doesNotMatch(sb, /faceColor="#FFFFFF"/);
});

test('표에서 327pt 넘게 떨어진 글은 표 바깥 여백이 아니라 문단 간격으로 띄운다', async () => {
  let c = ''; for (const y of [760, 730, 700]) c += line(50, y, 350, y); for (const x of [50, 200, 350]) c += line(x, 700, x, 760);
  c += text(60, 740, 'A1') + text(210, 740, 'B1') + text(60, 710, 'A2') + text(210, 710, 'B2') + text(60, 200, 'Far away line under the table');
  const { s } = await read((await pdfToHwpx(pdfOf([c]))).bytes);
  for (const m of s.matchAll(/<hp:outMargin [^>]*bottom="(\d+)"/g)) assert.ok(Number(m[1]) <= 32767, `바깥 여백 ${m[1]}`);
});

test('종이 왼쪽 밖에서 시작하는 그림은 종이에서 잘라 놓는다(한/글은 음수 자리를 0 으로 당긴다)', async () => {
  const { bytes } = await pdfToHwpx(pdfOf([text(60, 600, 'Chapter title stays', 30) + text(60, 120, 'body line of the page') + '0.4 0.2 0.6 rg -40 200 m 580 790 l 582 788 l -38 198 l h f\n0.2 0.6 0.4 rg -60 300 m 80 420 l 200 300 l h f\n']));
  const { s } = await read(bytes);
  const pics = [...s.matchAll(/<hp:pic [\s\S]*?<\/hp:pic>/g)].map(m => /<hp:pos [^>]*>/.exec(m[0])[0]);
  assert.ok(pics.length, '그림이 없다');
  for (const p of pics) for (const k of ['horzOffset', 'vertOffset']) { const v = Number(new RegExp(k + '="(-?\\d+)"').exec(p)[1]); assert.ok(v >= -20 && v < 2 ** 31, `${k} ${v}`); }
  const title = [...s.matchAll(/<hp:rect [\s\S]*?<\/hp:rect>/g)].map(m => m[0]).find(r => r.includes('Chapter'));
  if (title) assert.match(title, /textWrap="IN_FRONT_OF_TEXT"/, '제목이 그림 뒤로 내려갔다');
});

test('기운 그림: 보이는 부분만 그린 것이 다 그려 자른 것과 같은 화소다', async () => {
  const { affineInto, crop } = await import('../engine/pdf2/png.js');
  const img = { width: 9, height: 7, rgba: new Uint8Array(9 * 7 * 4).map((_, i) => (i * 37) % 256) };
  const m = [3000, 900, 700, -2600, 100, 2800], full = { x0: 100, x1: 3800, y0: 200, y1: 3700 }, win = { x0: 700, x1: 2100, y0: 900, y1: 2500 }, q = 0.03;
  const a = affineInto(img, m, full, q), b = affineInto(img, m, full, q, win), f = (v, lo, hi, n) => (v - lo) / (hi - lo) * n;
  const c = crop(a, f(win.x0, 100, 3800, a.width), f(win.y0, 200, 3700, a.height), f(win.x1, 100, 3800, a.width), f(win.y1, 200, 3700, a.height));
  assert.deepEqual([b.width, b.height], [c.width, c.height]);
  assert.deepEqual(Buffer.from(b.rgba), Buffer.from(c.rgba));
});
