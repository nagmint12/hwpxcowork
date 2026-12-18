// [hwpx-cowork] PDF → HWPX 새 엔진(engine/pdf2) 회귀 시험 — Rust 빌드·한/글 없이 Node 만으로 돈다.
// 손으로 지은 작은 PDF(선으로 그린 표·칸 대각선·빗금 무늬 상자·채운 글 상자·본문 글)를 바꿔, 그림으로 굽지 않고
// 한/글 기능(표·칸 대각선·빗금 무늬·문단)으로 옮기는지 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { pdfToHwpx } from '../engine/pdf2/index.js';
import { buildLines } from '../engine/pdf2/text.js';
import { resolveFont } from '../engine/pdf2/fonts.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 내용 스트림 하나짜리 PDF(쪽 595×842, 글꼴 Helvetica) */
function tinyPdf(content) {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const text = (x, y, s, size = 10) => `BT /F1 ${size} Tf ${x} ${y} Td (${s}) Tj ET\n`;
const line = (x1, y1, x2, y2) => `${x1} ${y1} m ${x2} ${y2} l S\n`;

function samplePdf() {
  let c = '0.5 w 0 0 0 RG 0 0 0 rg\n';
  c += text(100, 760, 'Report title line', 14);
  c += text(100, 735, 'First body paragraph of the page.');
  // 2×2 표(선) — 오른쪽 위 칸에 대각선(／)
  for (const y of [700, 650, 600]) c += line(100, y, 300, y);
  for (const x of [100, 200, 300]) c += line(x, 600, x, 700);
  c += line(200, 650, 300, 700);
  c += text(110, 670, 'A1') + text(110, 620, 'A2') + text(210, 620, 'B2');
  // 빗금 무늬 상자(오림 안에 나란한 사선 여러 줄) + 그 안의 글
  c += '100 500 200 60 re S\n';
  c += 'q 100 500 200 60 re W n 1 0 0 RG\n';
  for (let k = -4; k <= 10; k++) c += line(100 + k * 20, 500, 160 + k * 20, 560);
  c += 'Q\n';
  c += text(110, 525, 'H1');
  // 채운 글 상자(1칸 표)
  c += '0.9 0.95 1 rg 100 400 300 50 re f 0 0 0 rg\n';
  c += text(110, 420, 'Boxed note text');
  c += text(100, 360, 'Label') + text(300, 360, 'Value far right');
  return tinyPdf(c);
}

async function xmlOf(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  return { header: await zip.file('Contents/header.xml').async('string'), section: await zip.file('Contents/section0.xml').async('string'), files: Object.keys(zip.files) };
}

test('선으로 그린 표·대각선·빗금·글 상자를 그림이 아니라 한/글 표 기능으로 옮긴다', async () => {
  const { bytes, stats } = await pdfToHwpx(samplePdf());
  assert.equal(stats.pages, 1);
  assert.ok(stats.tables >= 3, `표 ${stats.tables}`);                       // 2×2 표 · 빗금 상자 · 글 상자
  assert.equal(stats.diagonals, 1, '칸 대각선 하나');
  assert.ok(stats.hatchCells >= 1, '빗금 무늬 칸');
  assert.equal(stats.pictures, 0, '그림으로 구운 것이 없다');
  assert.equal(stats.bins, 0, '그림 파일이 없다');
  const { header, section, files } = await xmlOf(bytes);
  assert.equal(files[0], 'mimetype');
  assert.match(header, /<hh:slash type="CENTER"/, '／ 대각선은 칸 테두리의 slash');
  assert.match(header, /hatchStyle="BACK_SLASH"/, '／ 빗금은 한/글 이름으로 BACK_SLASH(한/글 2022 실측)');
  assert.match(header, /faceColor="#E6F2FF"/, '글 상자 배경 = 칸 채우기');
  for (const t of ['Report title line', 'First body paragraph of the page.', 'A1', 'A2', 'B2', 'H1', 'Boxed note text']) assert.ok(section.includes(`>${t}<`) || section.includes(t), t);
  assert.ok(!section.includes('<hp:drawText'), '본문 글은 글상자가 아니라 문단·칸');
  assert.ok(!section.includes('<hp:pic'), '그림 개체 없음');
  assert.match(section, /<hp:tab /, '벌어진 같은 줄 글(Label … Value)은 탭');
});

test('글자 사이 간격으로 빈칸을 판정한다(PDF 에 빈칸 글자가 없어도)', () => {
  const mk = (s, gaps) => { let x = 0; return [...s].map((c, i) => { const o = { c, x, y: 1000, w: 500, size: 1000, font: 'F', color: '#000000', bold: 0, hscale: 100, dir: [1, 0], z: i }; x += 500 + (gaps[i] || 0); return o; }); };
  // '가나' 와 '다라' 사이만 0.3em 벌어짐
  const lines = buildLines(mk('가나다라', [0, 300, 0, 0]));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].segs.map(s => s.text).join('|'), '가나 다라');
  // 자간을 고르게 벌린 글(0.1em)은 빈칸이 아니다
  const tracked = buildLines(mk('가나다라마바사아', [100, 100, 100, 100, 100, 100, 100, 100]));
  assert.equal(tracked[0].segs[0].text, '가나다라마바사아');
  assert.ok(Math.abs(tracked[0].track - 0.1) < 0.01, '자간 0.1em');
  // 점 채움선은 글이 아니라 탭 채움
  const toc = buildLines(mk('목차' + '·'.repeat(10) + '12', []));
  assert.equal(toc[0].segs.map(s => s.text).join('|'), '목차|12');
  // 한/글 2022 실측(2026-12-17, artifacts/pdf2hwpx-ref7-20261217/probe/mk-L.mjs): 탭 채움선 DASH 가 '·' 줄로, DOT 은 줄표로 인쇄된다 — 점 채움 = DASH
  assert.equal(toc[0].segs[1].leader, 'DASH');
});

test('PDF 글꼴 이름을 한/글 글꼴 이름으로 푼다', () => {
  assert.deepEqual(resolveFont('ABCDEF+HCRBatang-Bold'), { face: '함초롬바탕', bold: true, italic: false, known: true });
  assert.equal(resolveFont('INPILL+ÈÞ¸Õ¸íÁ¶').face, '휴먼명조');                  // CP949 바이트가 Latin-1 로 읽힌 이름
  assert.equal(resolveFont('KTECFZ+Pretendard-Regular').face, 'Pretendard');
  assert.equal(resolveFont('XYZABC+ArialMT').face, 'Arial');
  assert.equal(resolveFont('AAAAAA+font0000000028a1b1f4', { serif: true }).face, '함초롬바탕');    // 이름을 알 수 없으면 갈래로
  assert.equal(resolveFont('AAAAAA+font0000000028a1b1f4', { serif: true }).known, false);
});

// ---------- 운영 경로: server/pdf-convert.js 가 띄우는 작업자(server/pdf-convert-worker.js)가 새 엔진을 먼저 쓴다 ----------
const pdfPkg = path.resolve(root, process.env.HWPX_COWORK_PDF_ENGINE_PKG || path.join('vendor', 'rhwp-pdf', 'pkg'));
const noQueue = fs.existsSync(path.join(pdfPkg, 'rhwp_bg.wasm')) ? false : 'PDF 변환 기능이 꺼진 환경(PDF 전용 엔진 폴더 없음) — 미검증';
const CARD = '0.937255 0.964706 1 rg 0.858824 0.917647 0.996078 RG 0.75 w';
const FRAME = '1 1 1 rg 0.898039 0.905882 0.921569 RG 1 w';

test('운영 변환 길의 기본 엔진은 새 엔진이고, 카드 줄·틀은 표 둘, 연결선 체계도는 표 하나가 된다', { skip: noQueue, timeout: 120000 }, async () => {
  const was = process.env.HWPX_COWORK_PDF_ENGINE;
  delete process.env.HWPX_COWORK_PDF_ENGINE;
  try {
    const { pdfToHwpx: queued } = await import('../server/pdf-convert.js');
    const a = await queued(samplePdf());
    assert.equal(a.flow?.engine, 'pdf2', JSON.stringify(a.flow));
    assert.equal(a.pages, 1);
    assert.equal(a.flow.diagonals, 1);
    // tests/pdf_box_tables.test.mjs 와 같은 그림(예전 길의 기대: 글 상자 표 2)
    const cards = await queued(tinyPdf(`
      0 g BT /F1 12 Tf 70 760 Td (Body line) Tj ET
      ${CARD}
      60 600 200 80 re B
      280 600 200 80 re B
      0 g BT /F1 12 Tf 75 655 Td (Card A) Tj ET
      BT /F1 10 Tf 75 635 Td (Line one) Tj ET
      BT /F1 20 Tf 292 636 Td (2) Tj ET
      BT /F1 12 Tf 320 650 Td (Title) Tj ET
      BT /F1 10 Tf 320 622 Td (Sub text) Tj ET
      ${FRAME}
      60 300 420 260 re B
      ${CARD}
      80 380 160 120 re B
      300 380 160 120 re B
      0 g BT /F1 14 Tf 80 530 Td (Path title) Tj ET
      BT /F1 11 Tf 95 440 Td (Kid one) Tj ET
      BT /F1 11 Tf 315 440 Td (Kid two) Tj ET
      BT /F1 12 Tf 262 436 Td (->) Tj ET
    `));
    assert.equal(cards.flow.engine, 'pdf2');
    assert.equal(cards.flow.tables, 2, JSON.stringify(cards.flow));
    assert.equal(cards.flow.pictures, 0, '상자를 그림으로 굽지 않는다');
    const cx = await xmlOf(cards.bytes);
    assert.ok(!/<hp:tbl\b[^>]*>(?:(?!<\/hp:tbl>)[\s\S])*<hp:tbl\b/.test(cx.section), '표 안 표 없음');
    for (const t of ['Card A', 'Line one', 'Title', 'Sub text', 'Path title', 'Kid one', 'Kid two']) assert.ok(cx.section.includes(t), t);
    assert.match(cx.header, /faceColor="#EFF6FF"/, '카드 색 = 칸 채우기');
    // 연결선으로 이은 상자 줄(예전 길의 기대: 한 표)
    const chart = await queued(tinyPdf(`
      0 g BT /F1 12 Tf 70 790 Td (Body line) Tj ET
      0.851 0.851 0.851 RG 1 w
      300 703 m 300 610 l S
      290 655 m 310 655 l S
      110 590 m 110 610 l 490 610 l 490 590 l S
      0 0.337 0.702 rg 0 0.337 0.702 RG 0.75 w
      160 700 280 30 re B
      0 0.706 0.847 rg 0 0.706 0.847 RG
      60 640 230 30 re B
      310 640 230 30 re B
      0.976 0.98 0.984 rg 0.898039 0.905882 0.921569 RG
      60 550 100 40 re B
      440 550 100 40 re B
      1 g BT /F1 12 Tf 270 711 Td (Vision) Tj ET
      BT /F1 11 Tf 140 651 Td (Goal one) Tj ET
      BT /F1 11 Tf 390 651 Td (Goal two) Tj ET
      0 g BT /F1 11 Tf 80 566 Td (Task one) Tj ET
      BT /F1 11 Tf 460 566 Td (Task two) Tj ET
    `));
    assert.equal(chart.flow.tables, 1, JSON.stringify(chart.flow));
    assert.equal(chart.flow.pictures, 0);
    assert.equal(chart.flow.shapes, 0, '연결선은 떠 있는 선이 아니라 칸 테두리');
  } finally { if (was != null) process.env.HWPX_COWORK_PDF_ENGINE = was; }
});

test('새 엔진이 읽지 못하는 PDF 는 같은 일 안에서 예전 길로 넘어가 예전 오류 부호를 낸다 · 예전 길 고르기', { skip: noQueue, timeout: 120000 }, async () => {
  const was = process.env.HWPX_COWORK_PDF_ENGINE;
  delete process.env.HWPX_COWORK_PDF_ENGINE;
  try {
    const { pdfToHwpx: queued } = await import('../server/pdf-convert.js');
    await assert.rejects(queued(Buffer.from('%PDF-1.4\nthis is not really a pdf\n%%EOF\n')), (e) => ['BAD_FILE', 'CONVERT_FAILED'].includes(e.code));
    process.env.HWPX_COWORK_PDF_ENGINE = 'legacy';
    const old = await queued(samplePdf());
    assert.notEqual(old.flow?.engine, 'pdf2', '예전 길');
    assert.equal(old.pages, 1);
  } finally { if (was == null) delete process.env.HWPX_COWORK_PDF_ENGINE; else process.env.HWPX_COWORK_PDF_ENGINE = was; }
});

test('바꾼 문서가 편집기 엔진에서 한 쪽으로 열린다(엔진 묶음이 있을 때)', async (t) => {
  const pkg = path.join(root, 'vendor', 'rhwp', 'pkg');
  if (!fs.existsSync(path.join(pkg, 'rhwp_bg.wasm'))) { t.skip('편집기 엔진 묶음이 없다'); return; }
  const { bytes } = await pdfToHwpx(samplePdf());
  const E = await import(pathToFileURL(path.join(pkg, 'rhwp.js')).href);
  globalThis.measureTextWidth ??= (font, s) => String(s).length * 10;
  E.initSync({ module: fs.readFileSync(path.join(pkg, 'rhwp_bg.wasm')) });
  const d = new E.HwpDocument(new Uint8Array(bytes));
  assert.equal(d.pageCount(), 1);
  const runs = JSON.parse(d.getPageTextLayout(0)).runs.map(r => r.text).join(' ');
  assert.ok(runs.includes('Report'), '제목 글이 조판됨');
  d.free?.();
});
