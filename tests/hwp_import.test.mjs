// .hwp(한/글 바이너리) 올리기 = 서버가 편집기 엔진으로 HWPX 로 바꿔 보관(2026-11-26 — server/service.js createDocument, server/toc-engine.js hwpToHwpxInEngine)
// 시험 문서 tests/fixtures/hwp_import_min.hwp = vendor/rhwp/samples/hml/exambank_math_equations_min.hwp 사본(rhwp 공개 표본)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import { startServer, fixture } from './helpers/server.mjs';
import { canImportDriveFile } from '../web/drive-explorer-model.js';

test('.hwp 를 올리면 HWPX 문서로 등록되고 다시 내려받으면 HWPX 다', async () => {
  const srv = await startServer();
  try {
    const A = srv.api('a');
    assert.equal((await A('/api/config')).features.hwpImport, true, '화면이 .hwp 선택을 여는 표시');
    const doc = await A('/api/docs', { method: 'POST', body: fs.readFileSync(fixture('hwp_import_min.hwp')), headers: { 'x-file-name': encodeURIComponent('시험 문서.hwp') } });
    assert.equal(doc.title, '시험 문서', '제목에 확장자가 남지 않는다');
    const paras = await A(`/api/docs/${doc.id}/paragraphs`);
    const list = Array.isArray(paras) ? paras : paras.paragraphs;
    assert.ok(Array.isArray(list) && list.length > 0, '문단을 읽는다');
    const file = await A(`/api/docs/${doc.id}/file?kind=working`);
    const zip = await JSZip.loadAsync(file);
    assert.ok(zip.file('Contents/section0.xml'), '보관본은 HWPX(zip)');
    // 깨진 .hwp 는 BAD_FILE
    const bad = await A.res('/api/docs', { method: 'POST', body: Buffer.from('not a hwp file at all'), headers: { 'x-file-name': encodeURIComponent('깨짐.hwp') } });
    assert.equal(bad.status, 400); assert.equal(bad.data.error, 'BAD_FILE');
    // 다른 확장자는 그대로 거절
    const txt = await A.res('/api/docs', { method: 'POST', body: Buffer.from('x'), headers: { 'x-file-name': encodeURIComponent('글.txt') } });
    assert.equal(txt.data.error, 'NOT_HWPX');
  } finally { await srv.stop(); }
});

test('드라이브 가져오기: hwpImport 가 있을 때만 .hwp 를 연다', () => {
  assert.equal(canImportDriveFile({ type: 'file', name: '가.hwp' }), false);
  assert.equal(canImportDriveFile({ type: 'file', name: '가.hwp' }, true), true);
  assert.equal(canImportDriveFile({ type: 'file', name: '가.hwpx' }, true), true);
  assert.equal(canImportDriveFile({ type: 'file', name: '가.hwpml' }, true), false);
});
