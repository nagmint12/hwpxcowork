// 목적: 바탕(색·사진·막)이 있는 PDF 가 머리말로 새어 나가 밀리거나 앞뒤가 뒤집히지 않는지 본다(2026-12-29 — 소개 슬라이드 셋에서 나온 결함).
//   보통 문서에 낀 바탕 쪽 · 쪽을 품는 흰 상자 · 종이 끝에서 시작하는 띠 · 무늬로 칠한 투명 가림 · 구멍 뚫린 네모 글자 · 옅은 원 · 합친 칸 바탕 · 사진 앞뒤
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import { pdfToHwpx } from '../engine/pdf2/index.js';
import { openPdf } from '../engine/pdf2/scene.js';
import { classify, splitByImages } from '../engine/pdf2/vector.js';

/** 쪽 내용 여러 개 → PDF(600×600). G1 = 무늬로 칠한 투명 가림(30%), G2 = 5% 투명도, P1 = 검은 그러데이션 무늬 */
function pdfOf(contents) {
  const stream = (dict, s) => `<< ${dict} /Length ${Buffer.byteLength(s)} >>\nstream\n${s}\nendstream`, first = 13;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${contents.map((_, i) => `${first + 2 * i} 0 R`).join(' ')}] /Count ${contents.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /ExtGState /ca 1 /SMask << /Type /Mask /S /Luminosity /G 6 0 R >> >>',
    '<< /Type /ExtGState /ca 0.05 >>',
    stream('/Type /XObject /Subtype /Form /BBox [0 0 600 600] /Group << /S /Transparency /CS /DeviceRGB >> /Resources << /Pattern << /P2 8 0 R >> >>', '/Pattern cs /P2 scn 0 0 600 600 re f'),
    '<< /Type /Pattern /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 600 0] /Function 9 0 R /Extend [true true] >> >>',
    '<< /Type /Pattern /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 600 0] /Function 10 0 R /Extend [true true] >> >>',
    '<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0] /C1 [0 0 0] /N 1 >>',
    '<< /FunctionType 2 /Domain [0 1] /C0 [0.3 0.3 0.3] /C1 [0.3 0.3 0.3] /N 1 >>',
    '<< /Type /ExtGState /ca 1 /SMask /None >>',
    'null',
  ];
  contents.forEach((c, i) => {
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 600] /Contents ${first + 2 * i + 1} 0 R /Resources << /Font << /F1 3 0 R >> /ExtGState << /G1 4 0 R /G2 5 0 R /G0 11 0 R >> /Pattern << /P1 7 0 R >> >> >>`);
    objs.push(stream('', c));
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
const circle = (x, y, r, op = 'f') => { const k = 0.5523 * r; return `${x + r} ${y} m ${x + r} ${y + k} ${x + k} ${y + r} ${x} ${y + r} c ${x - k} ${y + r} ${x - r} ${y + k} ${x - r} ${y} c ${x - r} ${y - k} ${x - k} ${y - r} ${x} ${y - r} c ${x + k} ${y - r} ${x + r} ${y - k} ${x + r} ${y} c h ${op}\n`; };
// 쪽마다 다른 낱말로 — 숫자만 다른 줄은 쪽 번호로 읽힌다(splitFurniture counting)
const WORD = ['', 'Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'];
const plain = k => [500, 470, 440, 410].map((y, i) => text(60, y, `${WORD[k]} body line ${'abcd'[i]} has its own words`)).join('');
async function read(bytes) {
  const z = await JSZip.loadAsync(bytes), all = Object.keys(z.files), join = async re => (await Promise.all(all.filter(n => re.test(n)).map(n => z.files[n].async('string')))).join('');
  const s = await join(/section\d+\.xml$/);
  return { z, s, master: await join(/masterpage/i), heads: [...s.matchAll(/<hp:(?:header|footer) id[\s\S]*?<\/hp:(?:header|footer)>/g)].map(m => m[0]).join('') };
}
const noShift = s => assert.equal((s.match(/horzOffset="-\d+/g) || []).length, 0, '음수 가로 자리는 한/글이 0 으로 당겨 여백만큼 밀린다');
/** 8비트 PNG(팔레트 아님) → { w, h, at(x, y) } */
function png(buf) {
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), n = { 0: 1, 2: 3, 4: 2, 6: 4 }[buf[25]], idat = [];
  for (let p = 8; p < buf.length;) { const len = buf.readUInt32BE(p); if (buf.toString('latin1', p + 4, p + 8) === 'IDAT') idat.push(buf.subarray(p + 8, p + 8 + len)); p += 12 + len; }
  const raw = zlib.inflateSync(Buffer.concat(idat)), row = w * n, out = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) for (let i = 0; i < row; i++) {
    const f = raw[y * (row + 1)], v = raw[y * (row + 1) + 1 + i], a = i >= n ? out[y * row + i - n] : 0, b = y ? out[(y - 1) * row + i] : 0, c = y && i >= n ? out[(y - 1) * row + i - n] : 0;
    const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
    out[y * row + i] = v + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
  }
  return { w, h, at: (x, y) => [...out.subarray((Math.floor(y * h) * w + Math.floor(x * w)) * n, (Math.floor(y * h) * w + Math.floor(x * w)) * n + n)] };
}

test('보통 문서에 낀 바탕 쪽은 머리말이 아니라 그 쪽 개체다 — 바탕은 종이 왼쪽 위에서 시작한다', async () => {
  const cover = t => rect(0, 0, 600, 600, '0.15 0.17 0.39') + rect(320, 200, 200, 200, '0.9 0.7 0.3') + text(60, 450, t, 30, '1 1 1');
  const { bytes, stats } = await pdfToHwpx(pdfOf([cover('First cover title'), plain(2), cover('Second cover title'), plain(4), plain(5)]));
  const { s, heads } = await read(bytes);
  assert.equal(stats.pages, 5);
  assert.ok(!/cover title/.test(heads), '바탕 위의 글이 머리말로 갔다');
  assert.match(s, /First cover title/); assert.match(s, /Second cover title/);
  noShift(s);
  const back = [...s.matchAll(/<hp:rect [\s\S]*?<\/hp:rect>/g)].map(m => m[0]).filter(r => /faceColor="#262B63"/i.test(r));
  assert.equal(back.length, 2, '쪽마다 바탕 하나');
  for (const r of back) assert.match(r, /vertOffset="0" horzOffset="0"/);
});

test('쪽을 품는 되풀이 상자는 그릇이 아니다 — 안의 글은 본문이다', async () => {
  const page = k => rect(0, 40, 600, 500, '0.97 0.97 0.95') + plain(k);
  const { bytes } = await pdfToHwpx(pdfOf([1, 2, 3, 4].map(page)));
  const { s, heads } = await read(bytes);
  assert.ok(!/body line/.test(heads), '쪽 내용이 머리말·꼬리말로 갔다');
  for (const k of [1, 2, 3, 4]) assert.match(s, new RegExp(`${WORD[k]} body line d`));
  noShift(s);
});

test('종이 끝에서 시작하는 되풀이 띠: 모든 쪽이면 바탕쪽, 일부 쪽이면 그 쪽 본문', async () => {
  const bar = rect(0, 560, 400, 20, '0.8 0.3 0.1');
  const every = await read((await pdfToHwpx(pdfOf([1, 2, 3, 4].map(k => bar + plain(k))))).bytes);
  noShift(every.s); noShift(every.master);
  assert.match(every.master, /faceColor="#CC4C1A"/i);
  const some = await read((await pdfToHwpx(pdfOf([plain(1), bar + plain(2), bar + plain(3), bar + plain(4), plain(5)]))).bytes);
  noShift(some.s);
  assert.equal((some.s.match(/faceColor="#CC4C1A"/gi) || []).length, 3);
  assert.ok(!/#CC4C1A/i.test(some.heads));
});

test('무늬로 칠한 투명 가림: 검은 막이 불투명한 검정이 되지 않는다', async () => {
  const pdf = pdfOf(['q /G1 gs /Pattern cs /P1 scn 0 0 600 600 re f Q /G0 gs ' + plain(1)]);
  const doc = await openPdf(new Uint8Array(pdf)), page = await doc.page(0);
  assert.ok(page.paths.some(p => p.grad?.mask), '가림 값을 읽지 못했다');
  page.release(); await doc.close();
  const { z } = await read((await pdfToHwpx(pdf)).bytes);
  const veil = png(await z.file(Object.keys(z.files).find(n => /BinData\/.*png$/.test(n))).async('nodebuffer')), [r, , , a = 255] = veil.at(0.5, 0.05);
  assert.ok(a < 120 || r > 150, `막이 너무 진하다: ${veil.at(0.5, 0.05)}`);
});

test('구멍 뚫린 네모 글자(ㅁ)는 메우지 않고, 옅은 원은 옅게 칠한다', async () => {
  const ring = (x0, y0, x1, y1, back) => { const p = back ? [[x0, y0], [x0, y1], [x1, y1], [x1, y0]] : [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; return { closed: true, segs: p.map((a, i) => ({ t: 'L', a, b: p[(i + 1) % 4] })) }; };
  const glyph = { subs: [ring(1000, 1000, 2000, 1600), ring(1200, 1200, 1800, 1400, true), ring(800, 1800, 2200, 2000)], box: { x0: 800, y0: 1000, x1: 2200, y1: 2000 }, fill: '#000000', stroke: null, lw: 0, alpha: 1, z: 1, pattern: 0 };
  const v = classify([glyph], { width: 60000, height: 60000 });
  assert.equal(v.boxes.length, 0); assert.equal(v.arts.length, 1);
  const { s } = await read((await pdfToHwpx(pdfOf(['q /G2 gs 0.16 0.32 0.82 rg ' + circle(300, 200, 30) + ' Q ' + plain(1)]))).bytes);
  const fill = /<hp:ellipse [\s\S]*?faceColor="#([0-9A-F]{6})"/i.exec(s)?.[1];
  assert.ok(fill && parseInt(fill.slice(0, 2), 16) > 230, `5% 원의 색 ${fill}`);
});

test('맞닿은 같은 색 칸은 그림 덩이에서도 끝까지 칠한다', async () => {
  const cells = [0, 1, 2, 3].map(i => rect(100 + 60 * i, 200, 60, 30, '0.35 0.35 0.35')).join('');
  const { z } = await read((await pdfToHwpx(pdfOf([cells + '1 1 1 rg 110 205 m 118 225 l 130 205 l 124 210 116 212 110 205 c h f\n' + plain(1)]))).bytes);
  const pics = await Promise.all(Object.keys(z.files).filter(n => /BinData\/.*png$/.test(n)).map(async n => png(await z.file(n).async('nodebuffer'))));
  const band = pics.sort((a, b) => b.w - a.w)[0];
  assert.ok(band && band.w > 3 * band.h, '칸 띠 그림');
  assert.ok(band.at(0.9, 0.5)[0] < 120, `넷째 칸의 색 ${band.at(0.9, 0.5)}`);
});

test('사진 앞뒤로 그린 도형은 한 덩이로 묶지 않는다', () => {
  const item = (z, x0, x1) => ({ x0, y0: 0, x1, y1: 1000, d: { z } }), photo = { z: 5, bin: {}, box: { x0: 0, y0: 0, x1: 9000, y1: 9000 } };
  assert.deepEqual(splitByImages([item(1, 0, 1000), item(9, 900, 2000)], [photo]).map(l => l.map(i => i.d.z)), [[1], [9]]);
  assert.equal(splitByImages([item(1, 0, 1000), item(2, 900, 2000)], [photo]).length, 1, '사진이 사이에 없으면 그대로');
  assert.equal(splitByImages([item(1, 0, 1000), item(9, 20000, 21000)], [photo]).length, 1, '사진 위에 놓인 것이 없으면 그대로');
});
