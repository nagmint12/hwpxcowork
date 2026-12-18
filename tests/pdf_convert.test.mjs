// PDF → HWPX 바꿔 올리기(2026-12-08 — server/pdf-convert.js, server/service.js createDocument convertPdf, 머리글 x-convert: hwpx)
// 변환 엔진은 PDF 가져오기를 켠 따로 빌드한 엔진(HWPX_COWORK_PDF_ENGINE_PKG, 기본 vendor/rhwp-pdf/pkg). 없으면 이 시험은 미검증(skip)이다.
// 시험 PDF는 이 파일이 만든다(Helvetica와 좌표가 알려진 도형, 개인 자료 없음).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { startServer, root } from './helpers/server.mjs';
import { tinyPdf, tinyPdfFromStream } from './helpers/tiny-pdf.mjs';
import { DOMParser } from '@xmldom/xmldom';

const pdfPkg = path.resolve(root, process.env.HWPX_COWORK_PDF_ENGINE_PKG || path.join('vendor', 'rhwp-pdf', 'pkg'));
const ready = fs.existsSync(path.join(pdfPkg, 'rhwp_bg.wasm'));
const skip = ready ? false : `PDF 변환 엔진 없음(${path.relative(root, pdfPkg)}) — 미검증`;

test('PDF 를 x-convert: hwpx 로 올리면 편집 우선 HWPX 문서가 된다', { skip, timeout: 180000 }, async () => {
  const srv = await startServer({ env: { HWPX_COWORK_PDF_ENGINE_PKG: pdfPkg } });
  try {
    const A = srv.api('a');
    assert.equal((await A('/api/config')).features.pdfConvert, 'hwpx', '화면이 PDF 바꾸기 선택을 여는 표시');
    const pdf = tinyPdf(['Quarterly report draft', 'Second line of body text']);
    const doc = await A('/api/docs', { method: 'POST', body: pdf, headers: { 'x-file-name': encodeURIComponent('보고서 초안.pdf'), 'x-convert': 'hwpx' } });
    assert.equal(doc.title, '보고서 초안', '제목에 확장자가 남지 않는다');
    const paras = await A(`/api/docs/${doc.id}/paragraphs`);
    const list = Array.isArray(paras) ? paras : paras.paragraphs;
    const text = list.map((p) => p.text || '').join('\n');
    assert.match(text, /Quarterly report draft/, '첫 줄 글이 본문 문단에 있다');
    assert.match(text, /Second line of body text/, '둘째 줄 글');
    const zip = await JSZip.loadAsync(await A(`/api/docs/${doc.id}/file?kind=working`));
    assert.ok(zip.file('Contents/section0.xml'), '보관본은 HWPX(zip)');
    const xml = await zip.file('Contents/section0.xml').async('string');
    const sec = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
    assert.equal(sec.getElementsByTagName('hp:drawText').length, 0, '글상자 없이 편집 가능한 문단으로 저장');
    const body = [...sec.childNodes].filter(n => n.tagName === 'hp:p');
    const direct = body.flatMap(p => [...p.childNodes].filter(n => n.tagName === 'hp:run')
      .flatMap(r => [...r.childNodes].filter(n => n.tagName === 'hp:t').map(n => n.textContent)));
    // 2026-12-17: 새 엔진(engine/pdf2)은 낱말 경계에서 꺾인 줄을 한 문단으로 이을 때 빈칸을 되살린다('draft Second') — 줄 사이 빈칸 유무는 보지 않는다
    assert.equal(direct.join('').replace(/\s+/g, ''), 'Quarterly report draftSecond line of body text'.replace(/\s+/g, ''), '두 줄이 순서대로 본문에 한 번씩만 있다');
    assert.equal(sec.getElementsByTagName('hp:tbl').length, 0, '일반 문장을 표로 대체하지 않는다');
    const { editorEngine } = await import('../server/toc-engine.js');
    const { HwpDocument } = editorEngine();
    const work = new HwpDocument(new Uint8Array(await A(`/api/docs/${doc.id}/file?kind=working`)));
    try {
      const i = body.findIndex(p => p.textContent.includes('Quarterly'));
      assert.ok(i >= 0);
      work.insertText(0, i, 0, 'Edited ');
      assert.match(work.getTextRange(0, i, 0, 16), /Edited Quarterly/);
      const edited = new HwpDocument(work.exportHwpx());
      try {
        assert.equal(edited.pageCount(), 1);
        assert.match(edited.getTextRange(0, i, 0, 16), /Edited Quarterly/);
      } finally { edited.free(); }
    } finally { work.free(); }
    const versions = await A(`/api/docs/${doc.id}/versions`).catch(() => null);
    if (Array.isArray(versions?.versions || versions)) assert.match(JSON.stringify(versions), /PDF 에서 바꿈\(1쪽\)/, '첫 판 설명');
    // x-convert 없이 올린 PDF 는 지금처럼 거절(office 가 받는 길은 /api/office)
    const plain = await A.res('/api/docs', { method: 'POST', body: pdf, headers: { 'x-file-name': encodeURIComponent('그냥.pdf') } });
    assert.equal(plain.status, 400); assert.equal(plain.data.error, 'NOT_HWPX');
    // PDF 가 아닌 것은 BAD_FILE
    const bad = await A.res('/api/docs', { method: 'POST', body: Buffer.from('not a pdf'), headers: { 'x-file-name': encodeURIComponent('가짜.pdf'), 'x-convert': 'hwpx' } });
    assert.equal(bad.status, 400); assert.equal(bad.data.error, 'BAD_FILE');
    // 머리는 PDF 인데 몸이 깨진 것도 BAD_FILE·CONVERT_FAILED 중 하나(서버는 살아 있어야 한다)
    const broken = await A.res('/api/docs', { method: 'POST', body: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\n%%EOF'), headers: { 'x-file-name': encodeURIComponent('깨짐.pdf'), 'x-convert': 'hwpx' } });
    assert.equal(broken.status, 400, `깨진 PDF 는 BAD_FILE(${broken.status} ${broken.data?.error} ${broken.data?.message})`); assert.equal(broken.data.error, 'BAD_FILE');
    assert.equal((await A('/api/config')).features.pdfConvert, 'hwpx', '깨진 PDF 뒤에도 서버가 답한다');
  } finally { await srv.stop(); }
});

test('PDF의 두 선으로 그린 표지, 리드문 선, 가운데·왼쪽 칸을 구분한다', { skip, timeout: 60000 }, async () => {
  // 14pt 제목 앞의 체크와 11pt 본문 옆의 세로선. 100×30pt 칸 네 개에
  // 10pt 글자(Helvetica A,B 폭 6.67pt)를 배치한다. 같은 높이여도 오른쪽 열은 왼쪽 정렬이다.
  const pdf = tinyPdfFromStream(`
    0 0.2 0.6 RG 1 w 52 765 m 56 761 l S 56 761 m 63 770 l S
    BT /F1 14 Tf 70 760 Td (Test title) Tj ET
    0 0.2 0.6 rg 52 730 1.5 18 re f
    0 0 0 rg BT /F1 11 Tf 59 735 Td (Lead text) Tj ET
    50 640 1 61 re f 150 640 1 61 re f 250 640 1 61 re f
    50 640 201 1 re f 50 670 201 1 re f 50 700 201 1 re f
    BT /F1 10 Tf 97.165 682 Td (A) Tj ET
    BT /F1 10 Tf 155 682 Td (Left) Tj ET
    BT /F1 10 Tf 97.165 652 Td (B) Tj ET
    BT /F1 10 Tf 155 652 Td (More) Tj ET
  `);
  const { pdfToHwpx } = await import('../server/pdf-convert.js');
  // [hwpx-cowork] 2026-12-17 이 시험은 예전 길(뒷길)의 조립 꼴(글머리표 정의·문단 테두리)을 본다 — 그 길로 고정한다.
  // 새 엔진(기본)은 글머리를 글자 + 내어쓰기로, 선을 칸 테두리·선 개체로 옮긴다(tests/pdf2hwpx.test.mjs).
  const engineWas = process.env.HWPX_COWORK_PDF_ENGINE;
  process.env.HWPX_COWORK_PDF_ENGINE = 'legacy';
  let converted;
  try { converted = await pdfToHwpx(pdf); }
  finally { if (engineWas == null) delete process.env.HWPX_COWORK_PDF_ENGINE; else process.env.HWPX_COWORK_PDF_ENGINE = engineWas; }
  const { bytes, pages } = converted;
  assert.equal(pages, 1);
  const zip = await JSZip.loadAsync(bytes);
  const xml = async name => new DOMParser().parseFromString(await zip.file('Contents/' + name).async('string'), 'application/xml');
  const sec = await xml('section0.xml'), head = await xml('header.xml');
  const find = (n, tag) => [...n.getElementsByTagName(tag)];
  const ref = (tag, id) => find(head, tag).find(n => n.getAttribute('id') === id);
  const props = p => ref('hh:paraPr', p.getAttribute('paraPrIDRef'));
  const para = text => find(sec, 'hp:p').find(p => p.textContent === text);
  assert.equal(find(sec, 'hp:drawText').length, 0);
  const heading = find(props(para('Test title')), 'hh:heading')[0];
  assert.equal(heading.getAttribute('type'), 'BULLET');
  const bullet = ref('hh:bullet', heading.getAttribute('idRef'));
  assert.equal(bullet.getAttribute('useImage'), '1');
  const imageId = find(bullet, 'hc:img')[0].getAttribute('binaryItemIDRef');
  const item = find(await xml('content.hpf'), 'opf:item').find(n => n.getAttribute('id') === imageId);
  const png = await zip.file(item.getAttribute('href')).async('nodebuffer');
  assert.equal(png.readUInt32BE(0), 0x89504e47);
  assert.equal(png[25], 6, '도안을 RGBA로 보관한다');
  const lead = props(para('Lead text'));
  assert.equal(find(lead, 'hh:heading')[0].getAttribute('type'), 'NONE');
  const border = ref('hh:borderFill', find(lead, 'hh:border')[0].getAttribute('borderFillIDRef'));
  assert.equal(find(border, 'hh:leftBorder')[0].getAttribute('type'), 'SOLID');
  assert.equal(find(sec, 'hp:tbl').length, 1);
  assert.equal(find(sec, 'hp:tc').length, 4);
  for (const cell of find(sec, 'hp:tc')) {
    // 한/글 인쇄에서 셀 높이만큼의 사각형을 남기면 CENTER여도 10pt 위에 인쇄된다.
    assert.equal(find(cell, 'hp:rect').length, 0, '테두리가 내용 높이를 차지하지 않는다');
    const edges = ref('hh:borderFill', cell.getAttribute('borderFillIDRef'));
    for (const side of ['left', 'right', 'top', 'bottom']) {
      assert.equal(find(edges, 'hh:' + side + 'Border')[0].getAttribute('type'), 'SOLID');
    }
  }
  for (const [text, horizontal] of [['A', 'CENTER'], ['Left', 'LEFT'], ['B', 'CENTER'], ['More', 'LEFT']]) {
    const p = para(text);
    assert.equal(p.parentNode.getAttribute('vertAlign'), 'CENTER', text);
    assert.equal(find(props(p), 'hh:align')[0].getAttribute('horizontal'), horizontal, text);
  }
});

// 2026-12-18: 새 엔진(engine/pdf2)만 있어도 변환이 켜진다 — '엔진 없음'은 예전 길만 고른 설정(HWPX_COWORK_PDF_ENGINE=legacy)에 예전 길이 없을 때다
test('예전 길만 고르고 그 엔진이 없으면 features.pdfConvert 가 없고 x-convert 는 NOT_READY', { timeout: 120000 }, async () => {
  const srv = await startServer({ env: { HWPX_COWORK_PDF_ENGINE_PKG: path.join(root, 'tests', 'fixtures', '__no_pdf_engine__'), HWPX_COWORK_PDF_ENGINE: 'legacy' } });
  try {
    const A = srv.api('a');
    assert.equal((await A('/api/config')).features.pdfConvert, undefined);
    const r = await A.res('/api/docs', { method: 'POST', body: tinyPdf(['x']), headers: { 'x-file-name': encodeURIComponent('가.pdf'), 'x-convert': 'hwpx' } });
    assert.equal(r.status, 503); assert.equal(r.data.error, 'NOT_READY');
  } finally { await srv.stop(); }
});

// 2026-12-18 (사용자 지시 '0.8.5 APK … 새로 바뀐 pdf 변환기능 포함해서 가능해야') — 설치 앱·APK 처럼 예전 길의 PDF 전용 WASM 이 없어도
// 새 엔진으로 바꾸고, 새 엔진이 못 읽은 PDF 는 다시 시도 없이 예전 길과 같은 오류 부호를 낸다(웹은 그 뒤 쪽 그림 길로 연다).
test('PDF 전용 WASM 이 없어도 새 엔진으로 바꾸고, 못 읽은 PDF 는 다시 시도 없이 끝낸다', { timeout: 120000 }, async () => {
  const srv = await startServer({ env: { HWPX_COWORK_PDF_ENGINE_PKG: path.join(root, 'tests', 'fixtures', '__no_pdf_engine__') } });
  try {
    const A = srv.api('a');
    assert.equal((await A('/api/config')).features.pdfConvert, 'hwpx', '새 엔진만으로 PDF 바꾸기 선택을 연다');
    const doc = await A('/api/docs', { method: 'POST', body: tinyPdf(['Quarterly report draft', 'Second line of body text']), headers: { 'x-file-name': encodeURIComponent('새 엔진.pdf'), 'x-convert': 'hwpx' } });
    assert.equal(doc.title, '새 엔진');
    const paras = await A(`/api/docs/${doc.id}/paragraphs`);
    const text = (Array.isArray(paras) ? paras : paras.paragraphs).map((p) => p.text || '').join('\n');
    assert.match(text, /Quarterly report draft/);
    assert.match(text, /Second line of body text/);
    const t0 = Date.now();
    const broken = await A.res('/api/docs', { method: 'POST', body: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\n%%EOF'), headers: { 'x-file-name': encodeURIComponent('깨짐.pdf'), 'x-convert': 'hwpx' } });
    assert.equal(broken.status, 400, `깨진 PDF 는 BAD_FILE(${broken.status} ${broken.data?.error} ${broken.data?.message})`);
    assert.equal(broken.data.error, 'BAD_FILE');
    assert.ok(Date.now() - t0 < 60000, '예전 길 없이 다시 시도하지 않는다');
    assert.equal((await A('/api/config')).features.pdfConvert, 'hwpx', '깨진 PDF 뒤에도 서버가 답한다');
  } finally { await srv.stop(); }
});

test('시간 제한을 넘으면 작업자를 끝내고(TIMEOUT 504) 다음 변환은 된다', { skip, timeout: 120000 }, async () => {
  process.env.HWPX_COWORK_PDF_ENGINE_PKG = pdfPkg;
  const { pdfToHwpx, pdfConvertStats } = await import('../server/pdf-convert.js');
  await assert.rejects(pdfToHwpx(tinyPdf(['timeout case']), { timeoutMs: 1 }), (e) => e.code === 'TIMEOUT' && e.status === 504);
  const r = await pdfToHwpx(tinyPdf(['after timeout']));
  assert.equal(r.pages, 1); assert.equal(r.bytes.subarray(0, 2).toString('latin1'), 'PK');
  assert.ok(pdfConvertStats.timeouts >= 1 && pdfConvertStats.done >= 1);
});
