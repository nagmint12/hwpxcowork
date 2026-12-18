// [hwpx-cowork] 2026-12-11 밖에서 들어온 파일을 여는 작업자(server/attach-parse.js 가 띄운다). 서버 본 프로세스와 떨어져 있어
// 이상한 파일이 메모리를 다 쓰거나 엔진(WASM)을 망가뜨려도 이 작업자만 끝난다. 하는 일: 글 뽑기 · HWP(한/글 5) → HWPX 바꾸기.
import { parentPort } from 'node:worker_threads';
import { extractText } from './attachments.js';

const isOle = (b) => b.length >= 8 && b.readUInt32BE(0) === 0xd0cf11e0 && b.readUInt32BE(4) === 0xa1b11ae1;

async function hwpToHwpx(buf) {
  const { hwpToHwpxInEngine } = await import('./toc-engine.js');   // 이 작업자만의 WASM 인스턴스
  return hwpToHwpxInEngine(buf);
}

parentPort.on('message', async ({ id, kind, bytes, ext, name, maxChars }) => {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (kind === 'hwp') { parentPort.postMessage({ id, ok: true, hwpx: await hwpToHwpx(buf) }); return; }
    // 글 뽑기 — HWP 는 HWPX 로 바꾼 것에서 뽑고 바꾼 것도 돌려준다(본 프로세스가 곁 파일로 두어 다시 바꾸지 않게)
    if (ext === '.hwp' && isOle(buf)) {
      let hwpx;
      try { hwpx = await hwpToHwpx(buf); }
      catch (e) { parentPort.postMessage({ id, ok: true, out: { text: null, error: `HWP 를 읽지 못했습니다: ${String(e?.message || e).slice(0, 160)}` }, convertFailed: true }); return; }
      parentPort.postMessage({ id, ok: true, out: await extractText(hwpx, '.hwpx', { name, maxChars }), hwpx });
      return;
    }
    parentPort.postMessage({ id, ok: true, out: await extractText(buf, ext, { name, maxChars }) });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: String(e?.message || e).slice(0, 300), code: e?.code || null });
  }
});
