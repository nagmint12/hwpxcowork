// [hwpx-cowork] 2026-12-16 PDF 의 글 상자(채우기·선 사각)는 상자 경계를 칸 경계로 한 납작한 표 하나로.
// artifacts/pdf-panel-grid-20261216/README.md — 대조 문서처럼 이웃한 카드 줄은 한 표(사이 빈 틈 = 테두리
// 없는 칸), 다른 상자를 품은 틀은 그 안 상자까지 한 표(표 안 표 없음), 상자 안 나란한 글(번호 | 제목)은 칸을 나눈다.
// 상자 채우기·선은 칸 채우기·테두리, 구운 상자 그림은 지운다.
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

function onePagePdf(stream) {
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const at = [];
  parts.forEach((o, i) => { at.push(Buffer.byteLength(body, 'latin1')); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${at.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}` +
    `trailer\n<< /Size ${parts.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

// 카드 색 #EFF6FF / 선 #DBEAFE 0.75pt, 틀 흰색 / 선 #E5E7EB 1pt (255 단계 값 그대로)
const CARD = '0.937255 0.964706 1 rg 0.858824 0.917647 0.996078 RG 0.75 w';
const FRAME = '1 1 1 rg 0.898039 0.905882 0.921569 RG 1 w';

test('글 상자 → 상자 경계 칸 표: 카드 줄 하나·틀과 안 상자 하나, 나란한 글은 칸 나눔', { skip, timeout: 120000 }, async () => {
  const pdf = onePagePdf(`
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
  `);
  const { pdfToHwpx } = await import('../server/pdf-convert.js');
  const { bytes, flow } = await pdfToHwpx(pdf);
  assert.equal(flow.boxTables, 2, JSON.stringify(flow));
  const zip = await JSZip.loadAsync(bytes);
  const parse = async n => new DOMParser().parseFromString(await zip.file(n).async('string'), 'application/xml');
  const sec = await parse('Contents/section0.xml'), head = await parse('Contents/header.xml');
  const find = (n, tag) => [...n.getElementsByTagName(tag)];
  const one = (n, tag) => find(n, tag)[0];
  const num = (n, k) => Number(n.getAttribute(k));
  const text = n => find(n, 'hp:t').map(t => t.textContent).join(' ');
  const frames = new Map(find(head, 'hh:borderFill').map(b => [b.getAttribute('id'), b]));
  const look = tc => {
    const b = frames.get(tc.getAttribute('borderFillIDRef'));
    const side = s => { const e = one(b, `hh:${s}Border`); return e && e.getAttribute('type') !== 'NONE' ? e.getAttribute('color') : null; };
    return { fill: one(b, 'hc:winBrush')?.getAttribute('faceColor') ?? null,
      left: side('left'), right: side('right'), top: side('top'), bottom: side('bottom') };
  };
  const tables = find(sec, 'hp:tbl');
  assert.equal(tables.filter(t => find(t, 'hp:tbl').length).length, 0, '표 안 표 없음');
  const cells = t => find(t, 'hp:tc').map(tc => ({ tc, addr: one(tc, 'hp:cellAddr'), span: one(tc, 'hp:cellSpan'), text: text(tc), look: look(tc) }));

  // 카드 줄: 카드 A | 빈 틈 | 카드 B 번호 | 카드 B 제목 — 한 줄 네 칸
  const row = tables.find(t => text(t).includes('Card A'));
  assert.ok(row, '카드 줄 표');
  assert.deepEqual([num(row, 'rowCnt'), num(row, 'colCnt')], [1, 4]);
  const [a, gap, n2, title] = cells(row);
  assert.equal(a.text, 'Card A Line one');
  assert.equal(gap.text.trim(), '');
  assert.equal(n2.text, '2');
  assert.equal(title.text, 'Title Sub text');
  assert.deepEqual(a.look, { fill: '#EFF6FF', left: '#DBEAFE', right: '#DBEAFE', top: '#DBEAFE', bottom: '#DBEAFE' });
  assert.deepEqual(n2.look, { fill: '#EFF6FF', left: '#DBEAFE', right: null, top: '#DBEAFE', bottom: '#DBEAFE' }, '번호 칸은 카드 바깥 변만');
  assert.deepEqual(title.look, { fill: '#EFF6FF', left: null, right: '#DBEAFE', top: '#DBEAFE', bottom: '#DBEAFE' });
  assert.equal(gap.look.fill, null);
  // 칸 경계 = 카드 경계(60·260·280·480 pt), 번호|제목 경계는 제목 글 바로 앞(320 pt − 0.5 pt)
  const widths = cells(row).map(c => num(one(c.tc, 'hp:cellSz'), 'width'));
  assert.deepEqual(widths, [20000, 2000, 3950, 16050]);

  // 틀: 제목 줄 / 안 상자 둘과 그 사이 화살표 / 아래 빈 줄 — 3 × 5, 틀 안 빈 칸은 틀 선만(흰 채우기 = 투명)
  const frame = tables.find(t => text(t).includes('Path title'));
  assert.ok(frame, '틀 표');
  assert.deepEqual([num(frame, 'rowCnt'), num(frame, 'colCnt')], [3, 5]);
  const fc = cells(frame);
  const at = (r, c) => fc.find(x => num(x.addr, 'rowAddr') === r && num(x.addr, 'colAddr') === c);
  assert.equal(at(0, 1).text, 'Path title');
  assert.equal(at(1, 1).text, 'Kid one');
  assert.equal(at(1, 2).text, '->');
  assert.equal(at(1, 3).text, 'Kid two');
  assert.equal(at(1, 1).look.fill, '#EFF6FF');
  assert.deepEqual(at(0, 0).look, { fill: null, left: '#E5E7EB', right: null, top: '#E5E7EB', bottom: null });
  assert.deepEqual(at(2, 4).look, { fill: null, left: null, right: '#E5E7EB', top: null, bottom: '#E5E7EB' });

  // 구운 상자 그림은 지웠고, 상자 밖 글은 본문 그대로
  assert.equal(find(sec, 'hp:pic').length + find(sec, 'hp:rect').length, 0, '상자 그림이 남지 않는다');
  assert.ok(find(sec, 'hp:p').some(p => p.textContent === 'Body line'));
});

// [hwpx-cowork] 2026-12-16 상자 줄을 잇는 연결선(체계도) — 대조군 2쪽 비전 체계도(11×25)처럼 이어진 줄을 모두 한 표로,
// 선은 빈 칸 테두리로. 선이 상자 안으로 들어가 그려진 끝(나중에 그린 상자에 가려진 부분)은 칸 경계로 넣지 않는다.
test('연결선으로 이은 상자 줄 → 한 표, 선은 빈 칸 테두리', { skip, timeout: 120000 }, async () => {
  const GRAY = '0.851 0.851 0.851 RG 1 w';
  const pdf = onePagePdf(`
    0 g BT /F1 12 Tf 70 790 Td (Body line) Tj ET
    ${GRAY}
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
  `);
  const { pdfToHwpx } = await import('../server/pdf-convert.js');
  const { bytes, flow } = await pdfToHwpx(pdf);
  assert.equal(flow.boxTables, 1, JSON.stringify(flow));
  const zip = await JSZip.loadAsync(bytes);
  const parse = async n => new DOMParser().parseFromString(await zip.file(n).async('string'), 'application/xml');
  const sec = await parse('Contents/section0.xml'), head = await parse('Contents/header.xml');
  const find = (n, tag) => [...n.getElementsByTagName(tag)];
  const one = (n, tag) => find(n, tag)[0];
  const tables = find(sec, 'hp:tbl');
  assert.equal(tables.length, 1);
  const t = tables[0];
  const all = find(t, 'hp:t').map(x => x.textContent).join(' ');
  for (const w of ['Vision', 'Goal one', 'Goal two', 'Task one', 'Task two']) assert.ok(all.includes(w), w);
  const frames = new Map(find(head, 'hh:borderFill').map(b => [b.getAttribute('id'), b]));
  const gray = find(t, 'hp:tc').map(tc => {
    const b = frames.get(tc.getAttribute('borderFillIDRef'));
    return ['left', 'right', 'top', 'bottom'].filter(s => {
      const e = one(b, `hh:${s}Border`);
      return e && e.getAttribute('type') !== 'NONE' && e.getAttribute('color') === '#D9D9D9';
    });
  });
  assert.ok(gray.some(s => s.includes('right')) && gray.some(s => s.includes('left')), '세로 연결선 = 칸 왼·오른 변');
  assert.ok(gray.some(s => s.includes('top')) && gray.some(s => s.includes('bottom')), '가로 연결선 = 칸 위·아래 변');
  // 막대는 한 줄(줄기 끝이 막대 안으로 들어간 3 pt 는 칸 경계가 아니다): 'Vision' 칸의 rowSpan 1
  const vision = find(t, 'hp:tc').find(tc => tc.textContent.includes('Vision'));
  assert.equal(Number(one(vision, 'hp:cellSpan').getAttribute('rowSpan')), 1);
  assert.equal(find(sec, 'hp:pic').length + find(sec, 'hp:rect').length + find(sec, 'hp:line').length, 0, '상자·연결선 그림이 남지 않는다');
  assert.ok(find(sec, 'hp:p').some(p => p.textContent === 'Body line'));
});
