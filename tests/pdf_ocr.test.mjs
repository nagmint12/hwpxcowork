// PDF 변환 + OCR 선택(2026-12-21 — 머리글 x-pdf-ocr: 1, features.pdfOcr, engine/pdf2/ocrrows.js·paddleocr.js)
// 시험 PDF: 성능테스트/OCR테스트/HWPX Cowork.pdf(글자를 모두 윤곽 경로로 그린 한/글 PDF — 글꼴·글자 0). 없으면 미검증(skip).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, root } from './helpers/server.mjs';

// 저장소 바로 아래 성능테스트/(이 PC 에만 있다 — 공개 사본·다른 PC 는 미검증)
const pdfFile = process.env.OCR_TEST_PDF || [path.join(root, '성능테스트', 'OCR테스트', 'HWPX Cowork.pdf'), path.resolve(root, '..', '..', '..', '성능테스트', 'OCR테스트', 'HWPX Cowork.pdf')].find((f) => fs.existsSync(f)) || '성능테스트/OCR테스트/HWPX Cowork.pdf';
const skip = fs.existsSync(pdfFile) ? false : `시험 PDF 없음(${pdfFile}) — 미검증`;

test('OCR 을 고르면 윤곽 글자 PDF 의 글이 본문 글로 들어오고, 고르지 않으면 지금 그대로', { skip, timeout: 600000 }, async () => {
  const srv = await startServer();
  try {
    const A = srv.api('a');
    const f = (await A('/api/config')).features;
    assert.equal(f.pdfConvert, 'hwpx');
    assert.equal(f.pdfOcr, 'paddle', '모델·런타임이 있으면 화면에 OCR 칸을 여는 표시');
    const pdf = fs.readFileSync(pdfFile);
    const textOf = async (id) => { const r = await A(`/api/docs/${id}/paragraphs`); return (Array.isArray(r) ? r : r.paragraphs).map((p) => p.text || '').join('\n'); };
    const t0 = Date.now();
    const plain = await A('/api/docs', { method: 'POST', body: pdf, headers: { 'x-file-name': encodeURIComponent('윤곽.pdf'), 'x-convert': 'hwpx' } });
    const t1 = Date.now();
    const withOcr = await A('/api/docs', { method: 'POST', body: pdf, headers: { 'x-file-name': encodeURIComponent('윤곽 OCR.pdf'), 'x-convert': 'hwpx', 'x-pdf-ocr': '1' } });
    const t2 = Date.now();
    console.log(`변환 시간: OCR 끔 ${t1 - t0}ms · OCR 켬 ${t2 - t1}ms`);
    const a = await textOf(plain.id), b = await textOf(withOcr.id);
    assert.doesNotMatch(a, /평생학습역량/, 'OCR 을 고르지 않으면 윤곽 글자는 그림으로 남는다(지금 그대로)');
    for (const s of ['AI와 평생학습역량', '평생학습역량은 필요한 것을 스스로 배우고', '교육기관이 마련할 다섯 가지 지원', '감사합니다.']) assert.ok(b.includes(s), `OCR 결과에 「${s}」`);
    const vs = JSON.stringify(await A(`/api/docs/${withOcr.id}/history`).catch(() => null));
    assert.match(vs, /PDF 에서 바꿈\(10쪽, OCR \d+글자\)/, '첫 판 설명에 OCR 글자 수');
    // x-pdf-ocr 은 PDF 변환(x-convert: hwpx)에서만 — 다른 꼴 값은 무시
    const odd = await A('/api/docs', { method: 'POST', body: pdf, headers: { 'x-file-name': encodeURIComponent('윤곽2.pdf'), 'x-convert': 'hwpx', 'x-pdf-ocr': 'yes' } });
    assert.doesNotMatch(await textOf(odd.id), /평생학습역량/);
  } finally { await srv.stop(); }
});

test('모델이 없으면 features.pdfOcr 가 없고 머리글을 줘도 그냥 바꾼다', { skip, timeout: 300000 }, async () => {
  const srv = await startServer({ env: { HWPX_COWORK_OCR_MODEL_DIR: path.join(root, 'no-such-model') } });
  try {
    const A = srv.api('a');
    const f = (await A('/api/config')).features;
    assert.equal(f.pdfConvert, 'hwpx');
    assert.equal(f.pdfOcr, undefined);
    const pdf = fs.readFileSync(pdfFile);
    const doc = await A('/api/docs', { method: 'POST', body: pdf, headers: { 'x-file-name': encodeURIComponent('윤곽.pdf'), 'x-convert': 'hwpx', 'x-pdf-ocr': '1' } });
    assert.ok(doc.id);
  } finally { await srv.stop(); }
});
