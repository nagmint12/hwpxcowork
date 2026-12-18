// PDF 를 끝내 글로 바꾸지 못할 때의 두 길(2026-12-08 오후 — 사용자 지시 '적어도 PDF 모양 그대로(그림처럼이라도) 열리게')
// ① server/pdf-convert.js: 편집 우선(editable)이 실패하면 쪽 모양 우선(fidelity)으로 한 번 더(새 작업자)
// ② server/pdf-pages.js: 브라우저가 그린 쪽 그림 묶음(x-convert: pages)으로 '쪽마다 그림 한 장' HWPX
// ①은 실제 변환 엔진 대신 가짜 엔진 묶음(이 시험이 임시 폴더에 만든다 — 꼴별로 성공·실패를 정한다)으로 다시 시도 차례만 본다.
// ②는 편집기 엔진(vendor/rhwp/pkg)으로 만든 문서를 같은 엔진으로 다시 열어 쪽 수·용지·그림을 본다. 쪽 그림은 이 파일이 만든 단색 PNG(개인 자료 없음).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import { startServer, root } from './helpers/server.mjs';
import { tinyPdf } from './helpers/tiny-pdf.mjs';

// ── 작은 PNG ──
const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (w * 3 + 1) + 1 + x * 3);
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** web 판 폴더 pdf-open-choice.js renderPdfPages 와 같은 묶음 꼴 */
function pack(pages) {
  const head = Buffer.from(JSON.stringify({ v: 1, pages: pages.map((p) => ({ w: p.w, h: p.h, px: p.px, type: 'png', len: p.bytes.length })) }));
  const len = Buffer.alloc(4); len.writeUInt32BE(head.length);
  return Buffer.concat([len, head, ...pages.map((p) => p.bytes)]);
}

async function reopen(bytes) {
  const { editorEngine } = await import('../server/toc-engine.js');
  const m = editorEngine();
  const d = new m.HwpDocument(new Uint8Array(bytes));
  try {
    const n = d.pageCount();
    const info = Array.from({ length: n }, (_, i) => JSON.parse(d.getPageInfo(i)));
    return { n, info, def: JSON.parse(d.getPageDef(0)) };
  } finally { d.free?.(); }
}

test('쪽 그림 묶음(x-convert: pages) → 쪽마다 그림 한 장인 한글 문서', { timeout: 120000 }, async () => {
  const srv = await startServer();
  try {
    const A = srv.api('a');
    assert.equal((await A('/api/config')).features.pdfPages, 1, '화면이 쪽 그림 길을 쓰는 표시');
    const colors = [[230, 40, 40], [40, 160, 60], [40, 60, 220]];
    // 1·2쪽 A4 세로, 3쪽은 크기가 다른 쪽(정사각) — 첫 쪽 용지 안에 비율을 지켜 가운데
    const pages = [
      { w: 595.28, h: 841.89, px: [60, 85], bytes: png(60, 85, colors[0]) },
      { w: 595.28, h: 841.89, px: [60, 85], bytes: png(60, 85, colors[1]) },
      { w: 400, h: 400, px: [50, 50], bytes: png(50, 50, colors[2]) },
    ];
    const doc = await A('/api/docs', { method: 'POST', body: pack(pages), headers: { 'x-file-name': encodeURIComponent('스캔본.pdf'), 'x-convert': 'pages' } });
    assert.equal(doc.title, '스캔본');
    const file = Buffer.from(await A(`/api/docs/${doc.id}/file?kind=working`));
    const zip = await JSZip.loadAsync(file);
    const sec = await zip.file('Contents/section0.xml').async('string');
    assert.equal((sec.match(/<hp:pic /g) || []).length, 3, '그림 3장');
    assert.equal((sec.match(/textWrap="BEHIND_TEXT"/g) || []).length, 3, '그림은 글 뒤로');
    assert.equal((sec.match(/pageBreak="1"/g) || []).length, 2, '2·3쪽 문단은 쪽 나누기');
    assert.equal(Object.keys(zip.files).filter((n) => /^BinData\/.+\.png$/.test(n)).length, 3, '그림 파일 3개');
    const r = await reopen(file);
    assert.equal(r.n, 3, '3쪽');
    assert.deepEqual([r.def.marginLeft, r.def.marginTop, r.def.marginRight, r.def.marginBottom], [0, 0, 0, 0], '여백 0');
    assert.equal(r.def.width, 59528); assert.equal(r.def.height, 84189);
    // 정사각 쪽: 용지 폭에 맞춰 59528 × 59528, 세로 가운데
    const pos = [...sec.matchAll(/<hp:sz width="(\d+)"[^>]*height="(\d+)"[^>]*\/>[\s\S]*?<hp:pos [^>]*vertOffset="(\d+)" horzOffset="(\d+)"/g)].map((m) => m.slice(1).map(Number));
    assert.deepEqual(pos[2], [59528, 59528, Math.round((84189 - 59528) / 2), 0], '다른 크기 쪽은 비율 맞춤·가운데');
    const versions = await A(`/api/docs/${doc.id}/versions`).catch(() => null);
    if (versions) assert.match(JSON.stringify(versions), /PDF 쪽 그림으로 바꿈\(3쪽\)/, '첫 판 설명');

    // 가로 쪽으로 시작하는 PDF 는 가로 용지
    const land = await A('/api/docs', { method: 'POST', body: pack([{ w: 841.89, h: 595.28, px: [85, 60], bytes: png(85, 60, colors[0]) }]), headers: { 'x-file-name': encodeURIComponent('가로.pdf'), 'x-convert': 'pages' } });
    const lr = await reopen(Buffer.from(await A(`/api/docs/${land.id}/file?kind=working`)));
    assert.equal(lr.def.landscape, true);
    assert.ok(lr.info[0].width > lr.info[0].height, `가로 쪽(${lr.info[0].width}×${lr.info[0].height})`);

    // 잘못된 묶음은 BAD_FILE, 문서가 생기지 않는다
    const before = (await A('/api/docs')).length;
    for (const body of [Buffer.from('zz'), Buffer.concat([Buffer.from([0, 0, 0, 2]), Buffer.from('{}')]), pack([{ w: 10, h: 10, px: [1, 1], bytes: Buffer.from('not an image') }]),
      Buffer.concat([pack(pages), Buffer.from('extra')])]) {
      const res = await A.res('/api/docs', { method: 'POST', body, headers: { 'x-file-name': encodeURIComponent('잘못.pdf'), 'x-convert': 'pages' } });
      assert.equal(res.status, 400, JSON.stringify(res.data)); assert.equal(res.data.error, 'BAD_FILE');
    }
    assert.equal((await A('/api/docs')).length, before);
    // .pdf 이름이 아니면 쪽 그림 길을 타지 않는다(지금처럼 NOT_HWPX)
    const notPdf = await A.res('/api/docs', { method: 'POST', body: pack(pages), headers: { 'x-file-name': encodeURIComponent('x.bin'), 'x-convert': 'pages' } });
    assert.equal(notPdf.data.error, 'NOT_HWPX');
    // 브라우저가 쪽을 그릴 pdf.js 를 내준다
    const js = await fetch(`${srv.base}/vendor/pdfjs/pdfjs.mjs`);
    assert.equal(js.status, 200); assert.match(js.headers.get('content-type') || '', /javascript/);
  } finally { await srv.stop(); }
});

// ── ① editable → fidelity 다시 시도: 가짜 엔진 묶음 ──
function fakeEngine(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rhwp_bg.wasm'), 'fake');
  const blank = path.join(root, 'server', 'templates', 'blank.hwpx').replace(/\\/g, '/');
  // PDF 안 글 'MODE:<editable 동작>/<fidelity 동작>' 으로 꼴마다 결과를 고른다: ok | panic(WASM 패닉 꼴 'unreachable') | text(PDF_TEXT_UNSUPPORTED) | lock(PDF_PASSWORD_REQUIRED)
  fs.writeFileSync(path.join(dir, 'rhwp.js'), `
import fs from 'node:fs';
const log = (s) => fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls.log').replace(/\\/g, '/'))}, s + '\\n');
export function initSync() {}
export class HwpDocument {
  static supportsPdfImport() { return true; }
  static importPdf(bytes, { layout }) {
    const m = /MODE:(\\w+)\\/(\\w+)/.exec(Buffer.from(bytes).toString('latin1'));
    const act = m ? (layout === 'editable' ? m[1] : m[2]) : 'ok';
    log(layout + ':' + act);
    if (act === 'panic') throw new Error('unreachable');
    if (act === 'text') throw new Error('유효하지 않은 파일: PDF 오류: PDF_TEXT_UNSUPPORTED: PDF text paint is unsupported or invalid');
    if (act === 'lock') throw new Error('유효하지 않은 파일: PDF 오류: PDF_PASSWORD_REQUIRED: password');
    const d = new HwpDocument(); d.layout = layout; return d;
  }
  pageCount() { return 1; }
  getPdfImportDiagnostics() { return JSON.stringify({ sourcePageCount: 1, warnings: [] }); }
  exportHwpx() { return new Uint8Array(fs.readFileSync(${JSON.stringify(blank)})); }
  free() {}
}
`);
  return path.join(dir, 'calls.log');
}

test('편집 우선 꼴이 실패하면 쪽 모양 우선 꼴로 한 번 더 바꾼다', { timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-fake-engine-'));
  const calls = fakeEngine(dir);
  // [hwpx-cowork] 2026-12-17 이 시험은 예전 길(뒷길)의 다시 시도 사슬(editable → fidelity)을 가짜 엔진으로 본다 — 예전 길로 고정한다.
  // 기본 엔진(새 엔진 engine/pdf2)은 읽을 수 있는 PDF 를 첫 시도에 바꾸므로 가짜 엔진이 불리지 않는다(tests/pdf2hwpx.test.mjs).
  const srv = await startServer({ env: { HWPX_COWORK_PDF_ENGINE_PKG: dir, HWPX_COWORK_PDF_ENGINE: 'legacy' } });
  const run = async (mode) => {
    fs.rmSync(calls, { force: true });
    const res = await srv.api('a').res('/api/docs', { method: 'POST', body: tinyPdf([`MODE:${mode}`]), headers: { 'x-file-name': encodeURIComponent(`${mode.replace('/', '-')}.pdf`), 'x-convert': 'hwpx' } });
    return { res, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [] };
  };
  try {
    assert.equal((await srv.api('a')('/api/config')).features.pdfConvert, 'hwpx');
    // 엔진 패닉(ActionObject.pdf 꼴) → fidelity 로 열림, 판 설명에 '쪽 모양 그대로'
    let r = await run('panic/ok');
    assert.equal(r.res.status, 200, JSON.stringify(r.res.data)); assert.deepEqual(r.calls, ['editable:panic', 'fidelity:ok']);
    const versions = await srv.api('a')(`/api/docs/${r.res.data.id}/versions`).catch(() => null);
    if (versions) assert.match(JSON.stringify(versions), /PDF 에서 바꿈\(1쪽, 쪽 모양 그대로\)/);
    // 처음부터 되면 한 번만
    r = await run('ok/ok'); assert.equal(r.res.status, 200); assert.deepEqual(r.calls, ['editable:ok']);
    // 둘 다 실패하면 422 CONVERT_FAILED + 시도한 꼴(화면이 쪽 그림으로 넘어간다)
    r = await run('text/text'); assert.equal(r.res.status, 422); assert.equal(r.res.data.error, 'CONVERT_FAILED');
    assert.deepEqual(r.res.data.tried, ['editable', 'fidelity']); assert.deepEqual(r.calls, ['editable:text', 'fidelity:text']);
    // 암호는 꼴을 바꿔도 같으니 다시 하지 않는다
    r = await run('lock/ok'); assert.equal(r.res.status, 400); assert.equal(r.res.data.error, 'PDF_LOCKED'); assert.deepEqual(r.calls, ['editable:lock']);
  } finally { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
