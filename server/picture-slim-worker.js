// [hwpx-cowork] 2026-12-18 그림 줄이기 작업 스레드(server/picture-slim.js 가 띄우고, 시간이 넘으면 끝낸다).
//   받는 것: workerData { jobs: [{ key, bytes, bmp }], maxBytes }
//   보내는 것: 그림마다 { key, bytes(PNG)|null, how: 'bmp'|'scaled'|'bmp+scaled'|null, width?, height? } → 끝에 { done: true }
//   ① BMP 는 PNG 로(무손실 — server/image-convert.js bmpToPng) ② 그래도(또는 원래) maxBytes 를 넘는 그림은 해상도를 줄인 PNG 로(resvg 가 그림을
//   읽어 작게 다시 그린다 — PNG·JPEG·GIF·WebP). 읽지 못하는 그림은 null(부르는 쪽이 원래 그림을 그대로 둔다)
// resvg(WASM)는 파일·네트워크에 닿지 않는다 — data: 주소로 넘긴 그림만 읽는다.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { bmpToPng } from './image-convert.js';
import { imageInfo } from '../engine/picture.js';

const require = createRequire(import.meta.url);
const MIME = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/** 그림을 w×h 로 다시 그린 PNG(가로세로를 그대로 채운다 — 비율은 부르는 쪽이 맞춘다) */
function redraw(bytes, mime, w, h) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image href="data:${mime};base64,${Buffer.from(bytes).toString('base64')}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none"/></svg>`;
  const r = new Resvg(svg, { imageRendering: 0 });
  try { const img = r.render(); try { return { png: Buffer.from(img.asPng()), width: img.width, height: img.height }; } finally { img.free(); } } finally { r.free(); }
}

/** 해상도를 줄여 maxBytes 안의 PNG 로 → { png, width, height } | null */
function scaleDown(bytes, maxBytes) {
  const info = imageInfo(bytes);
  const mime = info && MIME[info.ext];
  if (!mime || !(info.width > 0 && info.height > 0)) return null;
  // PNG 크기는 화소 수에 대략 비례한다 — 첫 걸음은 그 비율로, 넘치면 0.8 배씩(여덟 번까지)
  let f = Math.min(0.95, Math.sqrt(maxBytes / bytes.length) * 0.95);
  for (let i = 0; i < 8; i++) {
    const w = Math.max(1, Math.round(info.width * f)); const h = Math.max(1, Math.round(info.height * f));
    const out = redraw(bytes, mime, w, h);
    if (out.png.length <= maxBytes) return out;
    if (w === 1 && h === 1) return null;
    f *= 0.8;
  }
  return null;
}

// [2026-12-23] 최상위 await 를 쓰지 않는다: 답을 받은 쪽이 바로 terminate() 하는 순간 모듈 평가가 끝나면 Node 24 가 통째로 죽는다(V8 "Check failed: (location_) != nullptr" — 앱 묶음에서 그림 25장에 거의 늘 재현, 이 꼴로 바꾼 뒤 360장에 0번)
(async () => { try {
  const { jobs = [], maxBytes } = workerData;
  let ready = false;
  for (const job of jobs) {
    let bytes = Buffer.from(job.bytes); let how = null; let size = null;
    try {
      if (job.bmp) { bytes = bmpToPng(bytes); how = 'bmp'; }
      if (bytes.length > maxBytes) {
        if (!ready) { await initWasm(fs.readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm'))); ready = true; }
        const out = scaleDown(bytes, maxBytes);
        if (out) { bytes = out.png; how = how ? 'bmp+scaled' : 'scaled'; size = [out.width, out.height]; }
      }
    } catch { /* 읽지 못한 그림 — 바꾼 데까지만(BMP 를 PNG 로 바꿨으면 그것) */ }
    parentPort.postMessage(how ? { key: job.key, bytes, how, ...(size ? { width: size[0], height: size[1] } : {}) } : { key: job.key, bytes: null, how: null });
  }
  parentPort.postMessage({ done: true });
} catch (e) {
  parentPort.postMessage({ done: true, error: String(e?.message || e) });
} })();
