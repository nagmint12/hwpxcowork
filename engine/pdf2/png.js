// [hwpx-cowork] PDF → HWPX 새 엔진: 그림 자료 → PNG.
// pdf.js 가 푼 그림(1비트·RGB·RGBA)과 SVG 로 그린 벡터 덩이(resvg)를 PNG 로 쓴다. 쪽에 놓인 크기보다 지나치게 큰 그림은 줄인다.
import zlib from 'node:zlib';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** RGBA(Uint8) → PNG. 모두 불투명이면 RGB 로 쓴다. */
/** RGBA → 24비트 BMP(불투명 그림용 — 알파는 버린다). 줄은 아래에서 위로, 4바이트 맞춤 */
export function encodeBmp(rgba, w, h) {
  const stride = (w * 3 + 3) & ~3, size = 54 + stride * h;
  const out = Buffer.alloc(size);
  out.write('BM', 0, 'latin1'); out.writeUInt32LE(size, 2); out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14); out.writeInt32LE(w, 18); out.writeInt32LE(h, 22); out.writeUInt16LE(1, 26); out.writeUInt16LE(24, 28);
  out.writeUInt32LE(stride * h, 34); out.writeInt32LE(3780, 38); out.writeInt32LE(3780, 42);
  for (let y = 0; y < h; y++) {
    let d = 54 + (h - 1 - y) * stride, s = y * w * 4;
    for (let x = 0; x < w; x++, s += 4) { out[d++] = rgba[s + 2]; out[d++] = rgba[s + 1]; out[d++] = rgba[s]; }
  }
  return out;
}
export function encodePng(rgba, w, h) {
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
  const bpp = opaque ? 3 : 4, stride = w * bpp;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const at = y * (stride + 1);
    raw[at] = 1;                                     // Sub 거르개
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4, d = at + 1 + x * bpp;
      for (let k = 0; k < bpp; k++) raw[d + k] = (rgba[s + k] - (x ? rgba[s - 4 + k] : 0)) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = opaque ? 2 : 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/** pdf.js 그림 객체 → { width, height, rgba } | null. mask 면 st 채우기 색으로 칠한다. */
export function toRgba(obj) {
  if (!obj?.width || !obj?.height) return null;
  const { width: w, height: h } = obj;
  const src = obj.data;
  if (!src) return null;
  const out = new Uint8Array(w * h * 4);
  if (obj.mask) {
    const col = /^#[0-9a-f]{6}$/i.test(obj.color || '') ? [1, 3, 5].map(i => parseInt(obj.color.slice(i, i + 2), 16)) : [0, 0, 0];
    const row = (w + 7) >> 3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const bit = (src[y * row + (x >> 3)] >> (7 - (x & 7))) & 1;
      const o = (y * w + x) * 4;
      out[o] = col[0]; out[o + 1] = col[1]; out[o + 2] = col[2]; out[o + 3] = bit ? 0 : 255;    // 마스크: 0 = 칠함
    }
    return { width: w, height: h, rgba: out };
  }
  const kind = obj.kind ?? (src.length === w * h * 4 ? 3 : src.length === w * h * 3 ? 2 : 1);
  if (kind === 3) out.set(src.subarray(0, w * h * 4));
  else if (kind === 2) { for (let i = 0, o = 0; i < w * h; i++, o += 4) { out[o] = src[i * 3]; out[o + 1] = src[i * 3 + 1]; out[o + 2] = src[i * 3 + 2]; out[o + 3] = 255; } }
  else {
    const row = (w + 7) >> 3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = (src[y * row + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
      const o = (y * w + x) * 4;
      out[o] = out[o + 1] = out[o + 2] = v; out[o + 3] = 255;
    }
  }
  return { width: w, height: h, rgba: out };
}

/** 상자 거르개로 줄이기(가로·세로 같은 배율) */
export function shrink(img, maxW, maxH) {
  const k = Math.max(img.width / Math.max(1, maxW), img.height / Math.max(1, maxH));
  if (k <= 1.15) return img;
  const w = Math.max(1, Math.round(img.width / k)), h = Math.max(1, Math.round(img.height / k));
  const out = new Uint8Array(w * h * 4), src = img.rgba;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * k), y1 = Math.min(img.height, Math.max(y0 + 1, Math.floor((y + 1) * k)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * k), x1 = Math.min(img.width, Math.max(x0 + 1, Math.floor((x + 1) * k)));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const s = (yy * img.width + xx) * 4; const al = src[s + 3]; r += src[s] * al; g += src[s + 1] * al; b += src[s + 2] * al; a += al; n++; }
      const o = (y * w + x) * 4;
      if (a) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; }
      out[o + 3] = a / n;
    }
  }
  return { width: w, height: h, rgba: out };
}

/** 가로·세로 뒤집기 */
export function flip(img, fx, fy) {
  if (!fx && !fy) return img;
  const { width: w, height: h, rgba } = img, out = new Uint8Array(rgba.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = ((fy ? h - 1 - y : y) * w + (fx ? w - 1 - x : x)) * 4, o = (y * w + x) * 4;
    out[o] = rgba[s]; out[o + 1] = rgba[s + 1]; out[o + 2] = rgba[s + 2]; out[o + 3] = rgba[s + 3];
  }
  return { width: w, height: h, rgba: out };
}
/** [hwpx-cowork] 2026-12-18 고침 AG-회전: 가로·세로 바꾸기(전치) — 90°·270° 로 놓인 그림을 쪽 방향으로(flip 과 함께) */
export function transpose(img) {
  const { width: w, height: h, rgba } = img, out = new Uint8Array(rgba.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = (y * w + x) * 4, o = (x * h + y) * 4;
    out[o] = rgba[s]; out[o + 1] = rgba[s + 1]; out[o + 2] = rgba[s + 2]; out[o + 3] = rgba[s + 3];
  }
  return { width: h, height: w, rgba: out };
}
/** [hwpx-cowork] 2026-12-18 고침 AG-회전: 기운 그림을 네 모서리 상자(box)에 다시 그린다 — m = 단위 정사각(그림 위가 v=1) → 쪽 HU 행렬,
 *  px = 1 HU 당 화소. 상자 안 그림 밖은 투명. 쌍선형(이웃 네 화소) 보간 */
//  win(쪽 HU 상자)을 주면 그 부분만 그린다 — 다 그린 뒤 crop 으로 자른 것과 같은 화소다(hwpx-cowork] 2026-12-28 시험 문서: 쪽마다 1,400만 화소를 그리고 대부분 버려 변환 4분)
export function affineInto(img, m, box, px, win = null) {
  const W = Math.max(1, Math.round((box.x1 - box.x0) * px)), H = Math.max(1, Math.round((box.y1 - box.y0) * px));
  const det = m[0] * m[3] - m[1] * m[2];
  if (!det) return null;
  const at = (v, a, b, n) => Math.min(n, Math.max(0, Math.round((v - a) / (b - a) * n)));
  let X0 = 0, Y0 = 0, X1 = W, Y1 = H;
  if (win) { X0 = at(win.x0, box.x0, box.x1, W); X1 = at(win.x1, box.x0, box.x1, W); Y0 = at(win.y0, box.y0, box.y1, H); Y1 = at(win.y1, box.y0, box.y1, H); }
  if (X1 <= X0 || Y1 <= Y0) { X0 = Y0 = 0; X1 = W; Y1 = H; win = null; }
  const OW = X1 - X0, { width: sw, height: sh, rgba: src } = img, out = new Uint8Array(OW * (Y1 - Y0) * 4);
  for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) {
    const dx = box.x0 + (x + 0.5) * (box.x1 - box.x0) / W - m[4], dy = box.y0 + (y + 0.5) * (box.y1 - box.y0) / H - m[5];
    const u = (m[3] * dx - m[2] * dy) / det, v = (m[0] * dy - m[1] * dx) / det;
    if (u < 0 || u > 1 || v < 0 || v > 1) continue;
    const fx = Math.min(sw - 1, Math.max(0, u * sw - 0.5)), fy = Math.min(sh - 1, Math.max(0, (1 - v) * sh - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1), ax = fx - x0, ay = fy - y0;
    const a = (y0 * sw + x0) * 4, b = (y0 * sw + x1) * 4, c = (y1 * sw + x0) * 4, d = (y1 * sw + x1) * 4, o = ((y - Y0) * OW + x - X0) * 4;
    for (let k = 0; k < 4; k++) out[o + k] = Math.round((src[a + k] * (1 - ax) + src[b + k] * ax) * (1 - ay) + (src[c + k] * (1 - ax) + src[d + k] * ax) * ay);
  }
  return { width: OW, height: Y1 - Y0, rgba: out, part: !!win };
}
/** 잘라 내기(픽셀) */
export function crop(img, x0, y0, x1, y1) {
  x0 = Math.max(0, Math.round(x0)); y0 = Math.max(0, Math.round(y0)); x1 = Math.min(img.width, Math.round(x1)); y1 = Math.min(img.height, Math.round(y1));
  const w = x1 - x0, h = y1 - y0;
  if (w <= 0 || h <= 0 || (w === img.width && h === img.height)) return img;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) out.set(img.rgba.subarray(((y + y0) * img.width + x0) * 4, ((y + y0) * img.width + x1) * 4), y * w * 4);
  return { width: w, height: h, rgba: out };
}

let resvgPromise = null;
async function resvg() {
  if (!resvgPromise) {
    resvgPromise = (async () => {
      const require = createRequire(import.meta.url);
      const entry = require.resolve('@resvg/resvg-wasm');
      const R = await import(pathToFileURL(entry).href);
      const api = R.initWasm ? R : R.default;
      const wasm = fs.readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm'));
      try { await api.initWasm(wasm); } catch (e) { if (!/already/i.test(String(e?.message))) throw e; }
      return api.Resvg;
    })();
  }
  return resvgPromise;
}
/** Resvg 생성자(@resvg/resvg-wasm — 처음 부를 때 WASM 을 읽는다) — ocrrows.js 가 RGBA 를 바로 얻으려고 쓴다(2026-12-21) */
export const resvgClass = () => resvg();
/** SVG 글 → PNG(투명 바탕). widthPx = 그릴 폭 */
export async function svgToPng(svg, widthPx, { bmp = false } = {}) {
  const Resvg = await resvg();
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: Math.max(2, Math.round(widthPx)) }, shapeRendering: 2 });
  const img = r.render();
  const out = { png: bmp ? null : Buffer.from(img.asPng()), ...(bmp ? { bmp: encodeBmp(img.pixels, img.width, img.height) } : {}), width: img.width, height: img.height };
  img.free(); r.free();
  return out;
}
