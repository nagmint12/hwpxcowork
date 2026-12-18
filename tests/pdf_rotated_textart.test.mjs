// [hwpx-cowork] 2026-12-16 PDF 의 90°·270° 돌린 글줄 → 한/글 글맵시(직사각형). artifacts/pdf-rotated-tab-20261216/README.md
// 한/글 2022 실측: 돌린 글상자·세로쓰기는 한글을 세운다. 글자를 눕힌 채 두는 개체는 글맵시뿐이고,
// 글맵시는 글자 윤곽의 잉크 상자를 개체 상자에 꽉 맞춘다 → 상자 = 원본 글자의 잉크 상자여야 원본 크기로 그려진다.
// 기대 잉크 상자는 구현과 따로 fontTools 로 잰 값이다(아래 EXPECT 주석).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const pdfPkg = path.resolve(root, process.env.HWPX_COWORK_PDF_ENGINE_PKG || path.join('vendor', 'rhwp-pdf', 'pkg'));
const skip = fs.existsSync(path.join(pdfPkg, 'rhwp_bg.wasm')) ? false : 'PDF 변환 엔진 없음 — 미검증';
// [hwpx-cowork] 2026-12-17 변환 엔진이 둘이 됐다(server/pdf-convert-worker.js — 기본 = 새 엔진 engine/pdf2, 실패 때의 뒷길 = 예전 길).
// 이 파일은 예전 길의 조립(engine/pdf-flow*.js)이 내는 통계·꼴을 보므로 예전 길로 고정한다. 새 엔진의 같은 사례는 tests/pdf2hwpx.test.mjs.
process.env.HWPX_COWORK_PDF_ENGINE = 'legacy';
// OFL 시험 글꼴(Source 계열에서 뽑은 Latin 글리프, 저장소에 이미 있음 — RHWPEquationFonts.LICENSE.md)
const fontFile = path.resolve(root, 'vendor/rhwp/tests/fixtures/fonts/RHWPEquationLatinOnly.ttf');

/** /F1 Helvetica(글꼴 파일 없음) + /F2 TrueType 글꼴 파일을 넣은 한 쪽 PDF */
function pdfWithFont(stream, ttf, widths) {
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 6 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    `<< /Type /Font /Subtype /TrueType /BaseFont /RHWPEquationLatinOnly /FirstChar 72 /LastChar 73 /Widths [${widths.join(' ')}] /FontDescriptor 7 0 R /Encoding /WinAnsiEncoding >>`,
    '<< /Type /FontDescriptor /FontName /RHWPEquationLatinOnly /Flags 32 /FontBBox [-44 -279 889 888] /ItalicAngle 0 /Ascent 888 /Descent -279 /CapHeight 733 /StemV 80 /FontFile2 8 0 R >>',
    null,
  ];
  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const at = [];
  let size = chunks[0].length;
  parts.forEach((o, i) => {
    at.push(size);
    const body = o === null
      ? Buffer.concat([Buffer.from(`${i + 1} 0 obj\n<< /Length ${ttf.length} /Length1 ${ttf.length} >>\nstream\n`, 'latin1'), ttf, Buffer.from('\nendstream\nendobj\n', 'latin1')])
      : Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1');
    chunks.push(body); size += body.length;
  });
  const xref = size;
  chunks.push(Buffer.from(`xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${at.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}` +
    `trailer\n<< /Size ${parts.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(chunks);
}

test('돌린 글줄은 세로쓰기 표가 아니라 돌린 글맵시 — 상자는 글자 잉크, 각도는 원본 방향', { skip, timeout: 120000 }, async () => {
  // 20pt 'HI' 를 시계 방향 90°(Tm 0 -1 1 0 500 700)로, 'Up' 은 반시계(Helvetica — 글꼴 파일 없음)로 둔다.
  // EXPECT(fontTools BoundsPen, upm 1000): H 윤곽 (101,0)-(628,733) 전진 728, I (101,0)-(193,733)
  //   → 쪽 HU x = 500·100 + [0, 733]·20/1000·100 = 50000..51466
  //          y = (842−700)·100 + [101, 728+193]·20/1000·100 = 14200 + [202, 1842] = 14402..16042
  const pdf = pdfWithFont(`
    BT /F1 14 Tf 70 760 Td (Body line) Tj ET
    0 0.34 0.7 rg BT /F2 20 Tf 0 -1 1 0 500 700 Tm (HI) Tj ET
    0 0 0 rg BT /F1 10 Tf 0 1 -1 0 40 500 Tm (Up) Tj ET
  `, fs.readFileSync(fontFile), [728, 293]);
  const { pdfToHwpx } = await import('../server/pdf-convert.js');
  const { bytes, flow } = await pdfToHwpx(pdf);
  assert.equal(flow.textart, 2, JSON.stringify(flow));
  assert.equal(flow.textartApprox, 1, '글꼴 파일이 없는 Helvetica 만 글줄 상자로');
  const zip = await JSZip.loadAsync(bytes);
  const sec = new DOMParser().parseFromString(await zip.file('Contents/section0.xml').async('string'), 'application/xml');
  const find = (n, tag) => [...n.getElementsByTagName(tag)];
  const one = (n, tag) => find(n, tag)[0];
  const num = (n, k) => Number(n.getAttribute(k));
  assert.equal(find(sec, 'hp:drawText').length, 0);
  assert.equal(find(sec, 'hp:subList').filter(s => s.getAttribute('textDirection') !== 'HORIZONTAL').length, 0, '세로쓰기 표가 남지 않는다');
  const arts = find(sec, 'hp:textart');
  const hi = arts.find(a => a.getAttribute('text') === 'HI');
  const up = arts.find(a => a.getAttribute('text') === 'Up');
  assert.ok(hi && up, arts.map(a => a.getAttribute('text')).join(','));
  // 시계 방향 = 한/글 [오른쪽으로 90도 회전] 저장본의 꼴
  assert.equal(num(one(hi, 'hp:rotationInfo'), 'angle'), 90);
  assert.equal(num(one(up, 'hp:rotationInfo'), 'angle'), 270);
  const pos = one(hi, 'hp:pos'), sz = one(hi, 'hp:sz'), cur = one(hi, 'hp:curSz');
  const box = [num(pos, 'horzOffset'), num(pos, 'vertOffset'), num(pos, 'horzOffset') + num(sz, 'width'), num(pos, 'vertOffset') + num(sz, 'height')];
  const want = [50000, 14402, 51466, 16042];
  box.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 2, `잉크 상자 ${box} ≈ ${want}`));
  assert.deepEqual([num(cur, 'width'), num(cur, 'height')], [num(sz, 'height'), num(sz, 'width')], '돌리기 전 크기 = 글 방향 길이 × 두께');
  // 한/글이 만든 글맵시: 원래 크기 14173 정사각 + 비율 행렬, 직사각형 꼴, 글자 색 = 채우기
  assert.deepEqual([num(one(hi, 'hp:orgSz'), 'width'), num(one(hi, 'hp:orgSz'), 'height')], [14173, 14173]);
  assert.equal(one(hi, 'hp:textartPr').getAttribute('textShape'), 'RECTANGLE');
  // 글꼴 = 본문 글과 같은 글꼴 이름(전용 WASM 이 글꼴 파일의 family 이름 — fontTools name ID 1 로 씀)
  assert.equal(one(hi, 'hp:textartPr').getAttribute('fontName'), 'RHWP Equation Contract');
  assert.equal(one(hi, 'hc:winBrush').getAttribute('faceColor'), '#0057B3');
  const rot = one(hi, 'hc:rotMatrix');
  assert.deepEqual(['e1', 'e2', 'e4', 'e5'].map(k => num(rot, k)), [0, -1, 1, 0]);
  // 가로 글은 그대로 본문 문단
  assert.ok(find(sec, 'hp:p').some(p => p.textContent === 'Body line'));
});
