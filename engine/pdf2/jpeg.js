// [hwpx-cowork] 2026-12-29 기본(baseline) JPEG 쓰기 — PDF → PPTX 에서 불투명한 사진을 PNG 대신 JPEG 로 담으려고(순수 JS, 의존 없음).
// 까닭: 사진을 PNG 로 담으니 119쪽 사례집(PDF 28MB)의 PPTX 가 133MB 가 되었다(그림 381장 가운데 500KB 넘는 것 129장이 87MB).
// 꼴: 8비트 YCbCr 4:4:4(색 줄임 없음), 표준 양자화 표(품질로 눈금)·표준 허프만 표(ITU T.81 부속서 K), 가장자리 블록은 끝 화소를 되풀이.
const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const QY = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const QC = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...new Array(32).fill(99)];
const hex = s => s.trim().split(/\s+/).map(v => parseInt(v, 16));
const DC_Y = { bits: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const DC_C = { bits: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const AC_Y = { bits: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d], vals: hex(`01 02 03 00 04 11 05 12 21 31 41 06 13 51 61 07 22 71 14 32 81 91 a1 08 23 42 b1 c1 15 52 d1 f0 24 33 62 72 82 09 0a 16 17 18 19 1a 25 26 27 28 29 2a 34 35 36 37 38 39 3a 43 44 45 46 47 48 49 4a 53 54 55 56 57 58 59 5a 63 64 65 66 67 68 69 6a 73 74 75 76 77 78 79 7a 83 84 85 86 87 88 89 8a 92 93 94 95 96 97 98 99 9a a2 a3 a4 a5 a6 a7 a8 a9 aa b2 b3 b4 b5 b6 b7 b8 b9 ba c2 c3 c4 c5 c6 c7 c8 c9 ca d2 d3 d4 d5 d6 d7 d8 d9 da e1 e2 e3 e4 e5 e6 e7 e8 e9 ea f1 f2 f3 f4 f5 f6 f7 f8 f9 fa`) };
const AC_C = { bits: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77], vals: hex(`00 01 02 03 11 04 05 21 31 06 12 41 51 07 61 71 13 22 32 81 08 14 42 91 a1 b1 c1 09 23 33 52 f0 15 62 72 d1 0a 16 24 34 e1 25 f1 17 18 19 1a 26 27 28 29 2a 35 36 37 38 39 3a 43 44 45 46 47 48 49 4a 53 54 55 56 57 58 59 5a 63 64 65 66 67 68 69 6a 73 74 75 76 77 78 79 7a 82 83 84 85 86 87 88 89 8a 92 93 94 95 96 97 98 99 9a a2 a3 a4 a5 a6 a7 a8 a9 aa b2 b3 b4 b5 b6 b7 b8 b9 ba c2 c3 c4 c5 c6 c7 c8 c9 ca d2 d3 d4 d5 d6 d7 d8 d9 da e2 e3 e4 e5 e6 e7 e8 e9 ea f2 f3 f4 f5 f6 f7 f8 f9 fa`) };
// 허프만 표 → 기호마다 [부호, 길이]
function codes(t) {
  const out = new Array(256); let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) { for (let i = 0; i < t.bits[len - 1]; i++) out[t.vals[k++]] = [code++, len]; code <<= 1; }
  return out;
}
const H = { dcY: codes(DC_Y), dcC: codes(DC_C), acY: codes(AC_Y), acC: codes(AC_C) };
const COS = new Float64Array(64);
for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) COS[u * 8 + x] = (u ? 0.5 : Math.SQRT1_2 / 2) * Math.cos((2 * x + 1) * u * Math.PI / 16);

/** RGBA(불투명으로 본다) → JPEG 바이트. quality 1~100 */
export function encodeJpeg(rgba, width, height, quality = 88) {
  const q = Math.max(1, Math.min(100, quality)), s = q < 50 ? 5000 / q : 200 - 2 * q;
  const scale = t => t.map(v => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100))));
  const qy = scale(QY), qc = scale(QC);
  const out = []; let acc = 0, nb = 0;
  const put = (code, len) => {
    acc = (acc << len) | code; nb += len;
    while (nb >= 8) { const b = (acc >>> (nb - 8)) & 0xff; out.push(b); if (b === 0xff) out.push(0); nb -= 8; }
    acc &= (1 << nb) - 1;
  };
  const u16 = v => [v >> 8 & 0xff, v & 0xff];
  const seg = (marker, body) => out.push(0xff, marker, ...u16(body.length + 2), ...body);
  out.push(0xff, 0xd8);
  seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  seg(0xdb, [0, ...ZZ.map(i => qy[i])]);
  seg(0xdb, [1, ...ZZ.map(i => qc[i])]);
  seg(0xc0, [8, ...u16(height), ...u16(width), 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  for (const [id, t] of [[0x00, DC_Y], [0x10, AC_Y], [0x01, DC_C], [0x11, AC_C]]) seg(0xc4, [id, ...t.bits, ...t.vals]);
  seg(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
  const blk = [new Float64Array(64), new Float64Array(64), new Float64Array(64)], tmp = new Float64Array(64), zz = new Int32Array(64);
  const pred = [0, 0, 0];
  const bitsOf = v => { let a = v < 0 ? -v : v, n = 0; while (a) { n++; a >>= 1; } return n; };
  const emit = (b, c, qt, dc, ac) => {
    // 2차원 DCT(행 → 열)
    for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let t = 0; for (let x = 0; x < 8; x++) t += b[y * 8 + x] * COS[u * 8 + x]; tmp[y * 8 + u] = t; }
    for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) { let t = 0; for (let y = 0; y < 8; y++) t += tmp[y * 8 + u] * COS[v * 8 + y]; b[v * 8 + u] = t; }
    for (let i = 0; i < 64; i++) zz[i] = Math.round(b[ZZ[i]] / qt[ZZ[i]]);
    const d = zz[0] - pred[c]; pred[c] = zz[0];
    let n = bitsOf(d); put(dc[n][0], dc[n][1]); if (n) put(d < 0 ? d + (1 << n) - 1 : d, n);
    let run = 0;
    for (let i = 1; i < 64; i++) {
      const v = zz[i];
      if (!v) { run++; continue; }
      while (run > 15) { put(ac[0xf0][0], ac[0xf0][1]); run -= 16; }
      n = bitsOf(v); const sym = (run << 4) | n; put(ac[sym][0], ac[sym][1]); put(v < 0 ? v + (1 << n) - 1 : v, n); run = 0;
    }
    if (run) put(ac[0][0], ac[0][1]);
  };
  for (let by = 0; by < height; by += 8) for (let bx = 0; bx < width; bx += 8) {
    for (let y = 0; y < 8; y++) {
      const row = Math.min(height - 1, by + y) * width;
      for (let x = 0; x < 8; x++) {
        const p = (row + Math.min(width - 1, bx + x)) * 4, r = rgba[p], g = rgba[p + 1], b = rgba[p + 2], i = y * 8 + x;
        blk[0][i] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
        blk[1][i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
        blk[2][i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
      }
    }
    emit(blk[0], 0, qy, H.dcY, H.acY); emit(blk[1], 1, qc, H.dcC, H.acC); emit(blk[2], 2, qc, H.dcC, H.acC);
  }
  if (nb) put((1 << (8 - nb)) - 1, 8 - nb);
  out.push(0xff, 0xd9);
  return Uint8Array.from(out);
}
