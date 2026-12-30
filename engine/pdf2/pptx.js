// [hwpx-cowork] 2026-12-29 PDF → PPTX(사용자 지시 'pdf 를 불러왔을 때 pptx 로' — 첫 판).
// PDF 읽기·쪽 해석은 HWPX 변환과 같은 것을 쓴다(scene.js → page.js structure · design.js designStructure).
// 여기서는 그 결과를 슬라이드에 놓기만 한다: PDF 한 쪽 = 슬라이드 한 장(크기 = 쪽 크기), 모든 것이 제자리 개체.
//   · 표          → 표(a:tbl — 칸 병합·테두리·채움·칸 글)
//   · 상자·선·원  → 도형(반투명·둥근 모서리 그대로 — HWPX 처럼 흰 바탕과 섞지 않는다)
//   · 곡선 도안   → 그림 한 장(vector.js artSvg — HWPX 변환과 같다)
//   · 그림        → 그림
//   · 글          → 글상자. 자동 줄바꿈으로 이어진 여러 줄 문단은 글상자 하나(줄바꿈 켬), 나머지는 글 조각마다 한 줄 글상자.
//   · 돌린 글     → 돌린 글상자(HWPX 는 글맵시)
// 자리 규칙: 글상자 안 여백 0, 줄 간격은 '고정'(spcPts) — 그러면 글꼴과 상관없이 첫 줄 기준선 = 상자 위 + base(줄 간격)(아래 실측).
// 단위: 엔진 좌표는 HU(1/100 pt), PPTX 는 EMU(1 pt = 12700) → × 127. 글자 크기·줄 간격(1/100 pt)은 HU 그대로.
// index.js(HWPX 조립)는 고치지 않았다 — 그림 풀기(imageBin)만 여기에 옮겨 적었다(운영 반영 때 한 곳으로 합친다).
import crypto from 'node:crypto';
import JSZip from 'jszip';
import { openPdf, openGlyphs } from './scene.js';
import { rawPage, structure, paragraphs } from './page.js';
import { foldCopies } from './overprint.js';
import { splitFurniture } from './index.js';
import { buildLines } from './text.js';
import { isDesignPage, isInfographic, paperTable, designStructure } from './design.js';
import { resolveFont, setFontAliases } from './fonts.js';
import { learnFontAliases } from './docfonts.js';
import { fontFit, targetAdvance, slotOf } from './fontfit.js';
import { stack, pptAdvance as naturalAdvance, latinAdvance, flowsAs, boldKnown } from './pptflow.js';
import { artSvg, meshPixels, layerRuns } from './vector.js';
import { isHancomPdf } from './drawlayer.js';
import { recoverOutlineText, pathPolys } from './glyphtext.js';
import { toRgba, shrink, flip, crop, encodePng, svgToPng, transpose, affineInto, resvgClass } from './png.js';
import { encodeJpeg } from './jpeg.js';
import { ocrOutlineText } from './ocrrows.js';
import { paddleAvailable, recognize as paddleRecognize } from './paddleocr.js';

const R = Math.round;
// 고정 줄 간격 L(HU)에서 줄 위 ~ 기준선 거리(HU). PowerPoint 실측(2026-12-29·baseline_measure.py, 'H' 아래 끝을 5px/pt 그림에서 잼):
//   L(pt) 12 → 9.8 · 14 → 10.6 · 14.4 → 11.3 · 16.8 → 13.0 · 21.6 → 16.7 · 28 → 21.0 · 28.8 → 21.8 · 57.6 → 43.7 — Arial·맑은 고딕·함초롬바탕·Pretendard 가 같다(글꼴과 무관).
//   96dpi 화소(0.75pt)로 보면 모두 정수(13·14·15·17·22·28·29·58) ≈ 0.75 × L + 반 화소. 처음 쓴 어림 0.8 × L 은 큰 글자에서 어긋났다(57.6pt 줄에서 2.4pt).
//   맞지 않는 한 점: L 43.2pt(36pt 글자)는 34.8pt 로 재져 이 식보다 2pt 아래다(네 글꼴 모두 — 까닭 모름, 그대로 둔다). 굴림(비트맵 글꼴)은 작은 크기에서 1pt 쯤 아래.
const base = L => 0.75 * L + 37.5;
const LINE = 1.2;            // 한 줄 글상자의 줄 간격 = 글자 크기 × 1.2
const esc = s => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hex = c => (/^#[0-9A-Fa-f]{6}$/.test(c || '') ? c.slice(1).toUpperCase() : '000000');

// ---------- 그림(index.js imageBin 을 옮겨 적음 — 반투명은 섞지 않고 투명도 그대로) ----------
const IMAGE_PX_PER_PT = 300 / 72, IMAGE_PX_PER_PT_BIG = 2.2, IMAGE_KEEP_PX = 1.5e6;
function maskToShape(img, full, shape) {
  const { width: W, height: H } = img, d = Uint8ClampedArray.from(img.rgba), sx = W / (full.x1 - full.x0), sy = H / (full.y1 - full.y0);
  const polys = pathPolys(shape).map(q => q.map(([x, y]) => [(x - full.x0) * sx, (y - full.y0) * sy]));
  for (let r = 0; r < H; r++) {
    const y = r + 0.5, hits = [];
    for (const q of polys) for (let i = 0; i < q.length; i++) {
      const [ax, ay] = q[i], [bx, by] = q[(i + 1) % q.length];
      if ((ay <= y) !== (by <= y)) hits.push([ax + (y - ay) / (by - ay) * (bx - ax), by > ay ? 1 : -1]);
    }
    hits.sort((a, b) => a[0] - b[0]);
    let w = 0, k = 0;
    for (let c = 0; c < W; c++) {
      while (k < hits.length && hits[k][0] <= c + 0.5) w += shape.even ? 1 : hits[k][1], k++;
      if (shape.even ? !(w & 1) : !w) d[(r * W + c) * 4 + 3] = 0;
    }
  }
  return { ...img, rgba: d };
}
// [hwpx-cowork] 2026-12-30 네모가 아닌 오림(둥글게 자른 사진 등 — scene.js clipSubs)을 그림의 투명도로. 가장자리는 화소를 4×4 로 나눠 덮인 만큼 부드럽게.
//   오림이 그림의 보이는 상자를 통째로 품으면 null(그림 그대로 — JPEG 로도 담을 수 있다). 화소가 성긴 그림은 가장자리가 계단지지 않게 상자 짧은 쪽 300화소까지 키운다
function clipMask(img, box, subs) {
  const w = box.x1 - box.x0, h = box.y1 - box.y0, up = Math.min(4, Math.max(1, Math.ceil(300 / Math.max(1, Math.min(img.width, img.height))))), W = img.width * up, H = img.height * up, N = 4;
  const keep = new Float32Array(W * H).fill(1); let cut = 0;
  for (const c of subs) {
    const polys = pathPolys(c).map(q => q.map(([x, y]) => [(x - box.x0) / w * W, (y - box.y0) / h * H])), cov = new Uint8Array(W * H);
    for (let r = 0; r < H * N; r++) {
      const y = (r + 0.5) / N, hits = [];
      for (const q of polys) for (let i = 0; i < q.length; i++) { const [ax, ay] = q[i], [bx, by] = q[(i + 1) % q.length]; if ((ay <= y) !== (by <= y)) hits.push([ax + (y - ay) / (by - ay) * (bx - ax), by > ay ? 1 : -1]); }
      hits.sort((a, b) => a[0] - b[0]); let n = 0; const row = Math.floor(r / N) * W;
      for (let k = 0; k + 1 < hits.length; k++) {
        n += c.even ? 1 : hits[k][1]; if (c.even ? !(n & 1) : !n) continue;
        const a = Math.max(0, Math.round(hits[k][0] * N)), b = Math.min(W * N, Math.round(hits[k + 1][0] * N));
        for (let x = a; x < b;) { const px = Math.floor(x / N), e = Math.min(b, (px + 1) * N); cov[row + px] += e - x; x = e; }
      }
    }
    for (let i = 0; i < keep.length; i++) keep[i] *= Math.min(1, cov[i] / (N * N));
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x > 0 && y > 0 && x < W - 1 && y < H - 1 && keep[y * W + x] < 0.5) cut++;   // 가장자리 한 줄은 반올림 몫
  if (cut < 0.002 * W * H) return null;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, q = (Math.floor(y / up) * img.width + Math.floor(x / up)) * 4; d[i] = img.rgba[q]; d[i + 1] = img.rgba[q + 1]; d[i + 2] = img.rgba[q + 2]; d[i + 3] = img.rgba[q + 3] * keep[y * W + x]; }
  return { ...img, width: W, height: H, rgba: d };
}
// [hwpx-cowork] 2026-12-30 물려받은 가림(scene.js veils) — 상자 box 를 W×H 화소로 볼 때 화소마다 남는 비율(0~255)
const rectPath = b => ({ subs: [{ closed: true, segs: [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]].map((p, i, l) => ({ t: 'L', a: p, b: l[(i + 1) % 4] })) }], box: b });
//   아주 얇은 상자(높이 1pt 아래의 줄무늬)는 한 화소 높이로 그려져 값이 엉뚱했다 — 짧은 쪽도 8화소는 되게 그리고, SVG 의 최소 크기(1pt)로 늘어난 몫은 뺀다
async function veilMap(veils, box, W) {
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0; W = Math.min(4000, Math.max(W, Math.ceil(8 * Math.max(100, bw) / Math.min(Math.max(100, bh), Math.max(100, bw)))));
  const Resvg = await resvgClass(), r = new Resvg(artSvg([{ ...rectPath(box), fill: '#FFFFFF', alpha: 1, z: 0, veils }], box, '', { group: true }), { fitTo: { mode: 'width', value: Math.max(2, W) } }), img = r.render(), px = img.pixels, w = Math.max(1, Math.floor(img.width * Math.min(1, bw / 100) + 0.01)), h = Math.max(1, Math.floor(img.height * Math.min(1, bh / 100) + 0.01)), out = { w, h, a: new Uint8Array(w * h) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.a[y * w + x] = px[(y * img.width + x) * 4 + 3];
  img.free(); r.free(); return out;
}
// [hwpx-cowork] 2026-12-30 섞기(BM) → 보통 칠. PPTX 에는 섞기가 없다. 회색 g 를 곱하는 것은 검정을 (1 − g) 만큼 덮는 것과 정확히 같다(bd × g = bd × (1 − α), α = 1 − g). 색이 있으면 흰 바탕에서 같은 색이 되게 나눈다. 밝게 하기(screen)는 그 반대
//   예전엔 보통 칠로 그려 그림자가 짙고(시험 문서 8 Keys) 곱한 회색이 옷 위에 띠로 보이고 구름이 하얗게 떴다(시험 문서)
// color-burn 은 밝은 바탕에서는 거의 변화가 없다 — 곱하기의 0.3 만큼만
const DARK = new Set(['multiply', 'color-burn']), LIGHT = new Set(['screen', 'color-dodge']);
const mixRgb = (r, g, b, mode) => { if (DARK.has(mode)) { const k = Math.min(r, g, b), a = 1 - k; return a < 0.004 ? [0, 0, 0, 0] : [(r - k) / a, (g - k) / a, (b - k) / a, mode === 'multiply' ? a : 0.3 * a]; } if (LIGHT.has(mode)) { const a = Math.max(r, g, b); return a < 0.004 ? [0, 0, 0, 0] : [r / a, g / a, b / a, a]; } return [r, g, b, 1]; };
const mixHex = (c, mode) => { const v = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255), m = mixRgb(...v, mode); return { c: '#' + m.slice(0, 3).map(x => R(Math.min(1, x) * 255).toString(16).padStart(2, '0')).join('').toUpperCase(), a: m[3] }; };
const canMix = mode => DARK.has(mode) || LIGHT.has(mode);
/** 화소(곧은 투명도 RGBA)를 섞기에 맞게 바꾼다 — 제자리 */
const mixPixels = (d, mode) => { for (let i = 0; i < d.length; i += 4) { if (!d[i + 3]) continue; const m = mixRgb(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, mode); d[i] = R(m[0] * 255); d[i + 1] = R(m[1] * 255); d[i + 2] = R(m[2] * 255); d[i + 3] = R(d[i + 3] * m[3]); } return d; };
/** [hwpx-cowork] 2026-12-30 획을 준 글자(Illustrator)는 글자를 찍고 같은 색의 가는 테두리를 글자마다 하나씩 더 그린다. 글은 글로 살리므로 그 테두리는 지운다 — 글꼴이 바뀌면 원래 글자 모양이 유령처럼 남는다(시험 문서 'STOP VIOLENCE').
 *  글자와 테두리가 하나씩 짝이 맞을 때만: 같은 색 · 채움 없음 · 그 글자 바로 뒤에 그림 · 글자 자리 한가운데 · 글자만 한 크기. 이어 찍은 글자들의 짝이 모두 있어야 지운다 */
function dropGlyphRims(paths, chars) {
  const rims = paths.filter(p => p.stroke && !p.fill && !p.grad && !p.dash && p.lw > 0 && p.subs.reduce((n, s) => n + s.segs.length, 0) >= 3); if (!rims.length || rims.length > 5000) return paths;
  const cs = chars.filter(c => !c.space && c.z != null).sort((a, b) => a.z - b.z), out = new Set(); let run = [];
  const mate = (c, used) => { const [dx, dy] = c.dir || [1, 0], x = c.x + dx * c.w / 2 + dy * 0.36 * c.size, y = c.y + dy * c.w / 2 - dx * 0.36 * c.size; return rims.find(p => !used.has(p) && p.stroke === c.color && p.z > c.z && p.z - c.z <= 2 * run.length + 2 && p.lw <= 0.2 * c.size && Math.max(p.box.x1 - p.box.x0, p.box.y1 - p.box.y0) <= 1.2 * c.size && Math.max(p.box.x1 - p.box.x0, p.box.y1 - p.box.y0) >= 0.3 * c.size && Math.hypot((p.box.x0 + p.box.x1) / 2 - x, (p.box.y0 + p.box.y1) / 2 - y) <= 0.3 * c.size); };
  const flush = () => { if (run.length > 1) { const used = new Set(); if (run.every(c => { const p = mate(c, used); if (p) used.add(p); return !!p; })) for (const p of used) out.add(p); } run = []; };
  const zs = rims.map(p => p.z).sort((a, b) => a - b), lo = zs[0], hi = zs.at(-1);
  for (const c of cs) { if (c.z > hi || c.z < lo - 400) continue; const q = run.at(-1); if (q && (c.color !== q.color || c.font !== q.font || Math.abs(c.size - q.size) > 0.05 * q.size || Math.hypot(c.x - q.x, c.y - q.y) > 2 * q.size)) flush(); run.push(c); } flush();
  return out.size ? paths.filter(p => !out.has(p)) : paths;
}
/** 길이가 0 인 부분 경로인가 · 그 자리의 점(원 또는 네모) */
const isDot = s => s.segs.length > 0 && s.segs.every(g => Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]) < 0.5 && (g.t !== 'C' || Math.hypot(g.c1[0] - g.a[0], g.c1[1] - g.a[1]) + Math.hypot(g.c2[0] - g.a[0], g.c2[1] - g.a[1]) < 1));
const dotSub = ([x, y], h, round) => { const u = round ? 0.5523 * h : 0, pts = round ? [[x + h, y], [x, y + h], [x - h, y], [x, y - h]] : [[x + h, y - h], [x + h, y + h], [x - h, y + h], [x - h, y - h]]; return { closed: true, segs: pts.map((a, i) => { const b = pts[(i + 1) % 4]; if (!round) return { t: 'L', a, b }; const t = [[0, u], [-u, 0], [0, -u], [u, 0]]; return { t: 'C', a, c1: [a[0] + t[i][0], a[1] + t[i][1]], c2: [b[0] - t[(i + 1) % 4][0], b[1] - t[(i + 1) % 4][1]], b }; }) }; };
/** 섞기를 보통 칠로 바꾼 도형들. 칠과 테두리는 투명도가 따로다 — 흰 카드에 곱하기를 주면 칠은 사라지고 테두리는 남는다. 둘이 다르면 칠만·선만의 두 도형으로 가른다(예전엔 칠의 투명도를 테두리에도 곱해 테두리가 사라졌다)
 *  무늬로 칠하고 테두리를 두른 것도 둘로 — 한 도형으로 두면 테두리만 남는다 */
const lineOnly = p => ({ ...p, fill: null, grad: undefined, pattern: 0, tile: undefined, part: 1, z: p.z + 0.5 });
function mixPath(p) {
  if (p.tile && p.stroke) return [{ ...p, stroke: null, lw: 0, dash: null }, lineOnly(p)].flatMap(mixPath);
  const mode = p.mix; if (!canMix(mode)) return [p];
  if (p.grad || p.fill) if (p.stroke) { const f = p.grad ? null : mixHex(p.fill, mode), s = mixHex(p.stroke, mode); if (f && Math.abs(f.a - s.a) < 0.01) { p.fill = f.c; p.stroke = s.c; p.alpha = (p.alpha ?? 1) * f.a; return p.alpha > 0.01 ? [p] : []; } return [{ ...p, stroke: null, lw: 0, dash: null }, lineOnly(p)].flatMap(mixPath); }
  return mixOne(p) ? [p] : [];
}
function mixOne(p) {
  const mode = p.mix, col = p.fill || p.stroke;
  // 멈춤 색만 바꾸면 그 사이가 탁해진다(빨강 → 흰색을 곱하면 가운데가 회색) — 사이를 여섯으로 나눠 저마다 바꾼다
  if (p.grad) { const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)), fine = p.grad.stops.flatMap(([o, c], i, l) => { const q = l[i + 1]; if (!q || q[1] === c || q[0] - o < 0.02 || l.length > 40) return [[o, c]]; const u = rgb(c), v = rgb(q[1]); return Array.from({ length: 6 }, (_, k) => [o + (q[0] - o) * k / 6, '#' + u.map((x, j) => R(x + (v[j] - x) * k / 6).toString(16).padStart(2, '0')).join('').toUpperCase()]); }); p.grad = { ...p.grad, stops: fine.map(([o, c]) => { const m = mixHex(c, mode); return [o, m.c, m.a]; }) }; return true; }
  if (p.mesh || p.tile || !col) return true;
  const m = mixHex(col, mode); if (p.fill) p.fill = m.c; else p.stroke = m.c; p.alpha = (p.alpha ?? 1) * m.a; return p.alpha > 0.01;
}
// 가림이 곧게 놓인 그림 한 장이면(그림자 — 거의 모두 이 꼴) 그 그림의 화소에서 바로 읽는다. SVG 로 그리면 개체마다 가림 그림을 다시 풀어 조각 1,000개에 21초가 걸렸다(2026-12-30 검증)
const flatVeil = v => { const q = v.parts[0]; return v.parts.length === 1 && !!q.image?.px && !q.veils && Math.abs(q.image.m[1]) + Math.abs(q.image.m[2]) < 1e-3 * (Math.abs(q.image.m[0]) + Math.abs(q.image.m[3])); };
const lumOf = c => { const n = parseInt(String(c || '').slice(1), 16) || 0, v = (0.3 * (n >> 16) + 0.59 * ((n >> 8) & 255) + 0.11 * (n & 255)) / 255; return v > 0.1 ? v : 0; };
/** 상자 box 를 W×H 화소로 볼 때 화소마다 남는 비율(0~255) */
async function veilAlpha(veils, box, W, H) {
  const out = new Uint8Array(W * H);
  if (!veils.every(flatVeil)) { const m = await veilMap(veils, box, W); for (let y = 0; y < H; y++) { const q = Math.min(m.h - 1, Math.floor((y + 0.5) / H * m.h)) * m.w; for (let x = 0; x < W; x++) out[y * W + x] = m.a[q + Math.min(m.w - 1, Math.floor((x + 0.5) / W * m.w))]; } return out; }
  const keep = new Float32Array(W * H).fill(255);
  for (const v of veils) {
    const q = v.parts[0], { px, m } = q.image, { width: w, height: h } = px, back = v.kind === 'Alpha' ? 0 : lumOf(v.back), xs = new Float32Array(W);
    for (let x = 0; x < W; x++) xs[x] = (box.x0 + (x + 0.5) * (box.x1 - box.x0) / W - m[4]) / m[0];
    for (let y = 0; y < H; y++) {
      const t = 1 - (box.y0 + (y + 0.5) * (box.y1 - box.y0) / H - m[5]) / m[3], fy = Math.min(h - 1, Math.max(0, t * h - 0.5)), y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), ay = fy - y0;
      for (let x = 0; x < W; x++) {
        const s = xs[x]; if (s < 0 || s > 1 || t < 0 || t > 1) { keep[y * W + x] *= back; continue; }
        const fx = Math.min(w - 1, Math.max(0, s * w - 0.5)), x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), ax = fx - x0;
        const val = (px.v[y0 * w + x0] * (1 - ax) + px.v[y0 * w + x1] * ax) * (1 - ay) + (px.v[y1 * w + x0] * (1 - ax) + px.v[y1 * w + x1] * ax) * ay, cov = (px.c[y0 * w + x0] * (1 - ax) + px.c[y0 * w + x1] * ax) * (1 - ay) + (px.c[y1 * w + x0] * (1 - ax) + px.c[y1 * w + x1] * ax) * ay;
        keep[y * W + x] *= v.kind === 'Alpha' ? cov * q.alpha : val * q.alpha + back * (1 - cov * q.alpha);
      }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = R(keep[i]);
  return out;
}
/** (온통 검은 가림 그림은 자료가 모자라 0 으로 채워진 것으로 본다 — 아무것도 안 보이는 개체를 일부러 그리지는 않는다)
 *  물려받은 가림을 읽는다 — 쪽 자료를 놓기(release) 전에. 읽지 못했거나 값을 다 알 수 없는 가림(깨진 그림·글자나 선이 든 가림·빈 가림)은 걸지 않는다: 걸면 개체가 말없이 사라진다. 같은 가림은 하나로 모은다 */
async function readVeils(scene, stats) {
  const objs = [...scene.paths, ...scene.images].filter(o => o.veils), pics = new Map(), known = new Map(), lists = new Map(), good = new Map(); let serial = 0;
  const load = async im => {
    const key = im.id ?? im.inline ?? im; if (!pics.has(key)) { let r = null; try { const g = toRgba(await im.get()); if (g) { const s = shrink(g, 1200, 1200), n = s.width * s.height, v = new Float32Array(n), c = new Float32Array(n); for (let i = 0; i < n; i++) { c[i] = s.rgba[i * 4 + 3] / 255; v[i] = (0.3 * s.rgba[i * 4] + 0.59 * s.rgba[i * 4 + 1] + 0.11 * s.rgba[i * 4 + 2]) / 255 * c[i]; } let uri = null; if (v.some(q => q > 0.02) || (c.some(q => q > 0.02) && c.some(q => q < 0.98))) r = { no: ++serial, width: s.width, height: s.height, v, c, get uri() { if (!uri) { const t = shrink(s, 800, 800); uri = 'data:image/png;base64,' + Buffer.from(encodePng(t.rgba, t.width, t.height)).toString('base64'); } return uri; } }; } } catch { r = null; } if (!r) stats.masksFailed = (stats.masksFailed || 0) + 1; pics.set(key, r); }
    const px = pics.get(key); if (px && !im.px) { im.px = px; Object.defineProperty(im, 'uri', { get: () => px.uri, configurable: true }); } return px;
  };
  // 가림 → 쓸 수 있는 가림(같은 것은 같은 물건) 또는 null
  const settle = async v => {
    if (known.has(v)) return known.get(v); known.set(v, null); if (v.unsure) return null;
    const sig = [v.kind, lumOf(v.back)]; for (const q of v.parts) {
      if (q.image && !(await load(q.image))) return null;
      if (q.veils) { const l = []; for (const u of q.veils) { const w = await settle(u); if (!w) return null; l.push(w); } q.veils = l; }
      sig.push([q.alpha, q.clip || 0, q.image ? [q.image.px.no, q.image.m.map(R)] : 0, q.subs ? [q.subs.map(s => s.segs.map(g => [g.a, g.b, g.c1 || 0, g.c2 || 0].flat().map(R))), !!q.even, q.fill] : 0, q.grad || 0, (q.veils || []).map(u => u.sig)]);
    }
    const key = crypto.createHash('sha1').update(JSON.stringify(sig)).digest('hex'); if (!good.has(key)) { v.sig = key; good.set(key, v); } known.set(v, good.get(key)); return good.get(key);
  };
  for (const o of objs) {
    const l = []; for (const v of o.veils) { const w = await settle(v); if (w) l.push(w); else o.veilLost = 1; }
    const key = l.map(v => v.sig).join(); if (!lists.has(key)) lists.set(key, l); o.veils = l.length ? lists.get(key) : undefined;
  }
  // 투명도를 가진 묶음: 안의 도형이 둘 넘게 서로 겹칠 때만 한꺼번에 옅게 그린다(그림으로). 겹치지 않으면 도형마다 투명도를 주어도 같다 — 고칠 수 있는 도형으로 남긴다
  for (const p of scene.paths) for (const g of p.grp || []) g.list.push(p);
  // 겹침 지우기 묶음 안의 묶음은 저마다 한 덩이다: 도형 하나뿐이거나(Illustrator 의 번지는 그림자: 겹마다 묶음 하나) 그 안의 것이 모두 불투명할 때만 도형마다 지워도 같다. own = 묶음들의 몫을 뺀 도형 제 투명도
  const own = new Map(); if (scene.paths.some(p => p.grp?.some(g => g.ko))) for (const p of scene.paths) if (p.grp) own.set(p, (p.alpha ?? 1) / Math.max(0.001, p.grp.reduce((a, g) => a * g.a, 1)));
  const inner = (p, g) => p.grp.slice(p.grp.indexOf(g) + 1);
  for (const g of new Set(scene.paths.flatMap(p => p.grp || []))) {
    const l = g.list, hit = (a, b) => Math.min(a.box.x1, b.box.x1) - Math.max(a.box.x0, b.box.x0) > 30 && Math.min(a.box.y1, b.box.y1) - Math.max(a.box.y0, b.box.y0) > 30;
    if (l.length < 2 || (l.length <= 300 && !l.some((a, i) => l.slice(i + 1).some(b => hit(a, b))))) { if (g.mix) for (const p of l) p.mix ||= g.mix; continue; }
    if (g.mix && !canMix(g.mix)) g.mix = null; g.ko &&= l.length > 3 && l.every(p => p.fill && !p.grad && !p.stroke && !p.veils && !p.tile && inner(p, g).every((q, i, a) => a[0].list.length === 1 || (own.get(p) >= 0.99 && !q.mix && !q.ko))) && l.some(p => own.get(p) * inner(p, g).reduce((a, q) => a * q.a, 1) < 0.99);   // 모두 불투명하면 쌓아 그린 것과 같다 — 도형으로 남긴다
    if (g.a >= 0.995 && !g.mix && !g.ko) continue;
    for (const p of l) { (p.fades ||= []).push(g); p.alpha = (p.alpha ?? 1) / Math.max(g.a, 0.001); }
  }
  for (const im of scene.images) im.mix ||= im.grp?.find(g => g.mix)?.mix;
  if (scene.paths.some(p => p.mix || (p.tile && p.stroke))) scene.paths = scene.paths.flatMap(p => (p.mix || (p.tile && p.stroke) ? mixPath(p) : [p]));
  let slow = 0;
  // 가림이 그 자리에서 고르면(전부 보임·고른 투명) 도형 그대로 두고 투명도만 준다 — 고칠 수 있는 도형을 그림으로 굳히지 않는다
  for (const p of scene.paths) {
    if (p.mesh) { try { const g = meshPixels(p.mesh, p.box); if (canMix(p.mix)) mixPixels(g.rgba, p.mix); p.meshUri = 'data:image/png;base64,' + encodePng(g.rgba, g.width, g.height).toString('base64'); } catch { /* 칠하지 못한 그물은 예전대로 빠진다 */ } p.mesh = null; }
    if (!p.veils) continue;
    if (p.grad?.mask) p.grad = { ...p.grad, mask: null };
    const b = p.clip ? { x0: Math.max(p.box.x0, p.clip.x0), y0: Math.max(p.box.y0, p.clip.y0), x1: Math.min(p.box.x1, p.clip.x1), y1: Math.min(p.box.y1, p.clip.y1) } : p.box;
    if (!(b.x1 - b.x0 > 20) || !(b.y1 - b.y0 > 20)) continue;
    if (!p.veils.every(flatVeil) && ++slow > 400) continue;
    try { const w = b.x1 - b.x0, h = b.y1 - b.y0, m = await veilAlpha(p.veils, b, w >= h ? 48 : Math.max(2, R(48 * w / h)), w >= h ? Math.max(2, R(48 * h / w)) : 48); let lo = 255, hi = 0; for (const x of m) { if (x < lo) lo = x; if (x > hi) hi = x; } if (hi - lo <= 12) { p.alpha = (p.alpha ?? 1) * (lo + hi) / 510; p.veils = undefined; } } catch { p.veils = undefined; }
  }
}
/** (섞기 방식이 있는 칠 — 형광펜의 곱하기 — 은 밑의 글이 비치므로 덮은 것으로 보지 않는다)
 *  나중에 그린 불투명한 도형에 통째로 덮인 글자는 원본에서 보이지 않는다 — PPTX 는 글을 맨 위에 두므로 버린다(인포그래픽: 화살표 상자 밑의 '*') */
function dropCovered(scene) {
  const tops = scene.paths.filter(p => p.fill && !p.blend && !p.pattern && !p.veils && !p.veilLost && !p.fades && !p.clipSubs && (p.alpha ?? 1) >= 0.99 && p.box.x1 - p.box.x0 > 200 && p.box.y1 - p.box.y0 > 200); if (!tops.length) return 0;
  // 글자 가운데가 드는 칸의 도형만 본다(글자 1만 × 상자 2만)
  const cell = Math.max(500, Math.max(scene.width, scene.height) / 40), grid = new Map(), big = [];
  for (const p of tops) { const x0 = Math.floor(p.box.x0 / cell), x1 = Math.floor(p.box.x1 / cell), y0 = Math.floor(p.box.y0 / cell), y1 = Math.floor(p.box.y1 / cell); if ((x1 - x0 + 1) * (y1 - y0 + 1) > 60) { big.push(p); continue; } for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const q = x + ',' + y; if (!grid.has(q)) grid.set(q, []); grid.get(q).push(p); } }
  const n0 = scene.chars.length, polys = new Map();
  const has = (p, x, y) => { if (!polys.has(p)) polys.set(p, pathPolys(p)); let w = 0; for (const q of polys.get(p)) for (let i = 0; i < q.length; i++) { const [ax, ay] = q[i], [bx, by] = q[(i + 1) % q.length]; if ((ay <= y) !== (by <= y) && ax + (y - ay) / (by - ay) * (bx - ax) > x) w += p.even ? 1 : by > ay ? 1 : -1; } return p.even ? w & 1 : w; };
  scene.chars = scene.chars.filter(c => {
    if (c.space || c.outline || c.flip || !((c.dir?.[0] ?? 1) > 0.999)) return true;   // 바로 선 글만(뒤집힌 글·돌린 글은 차지하는 자리가 다르다)
    const x0 = c.x + 0.1 * c.w, x1 = c.x + 0.9 * c.w, y0 = c.y - 0.7 * c.size, y1 = c.y;
    const g = grid.get(Math.floor((x0 + x1) / 2 / cell) + ',' + Math.floor((y0 + y1) / 2 / cell));
    return ![big, g || []].some(l => l.some(p => p.z > c.z && p.box.x0 <= x0 && p.box.x1 >= x1 && p.box.y0 <= y0 && p.box.y1 >= y1 && (!p.clip || (p.clip.x0 <= x0 && p.clip.x1 >= x1 && p.clip.y0 <= y0 && p.clip.y1 >= y1)) && [[x0, y0], [x1, y0], [x0, y1], [x1, y1], [(x0 + x1) / 2, (y0 + y1) / 2]].every(([x, y]) => has(p, x, y))));
  });
  return n0 - scene.chars.length;
}
/** 윤곽을 글자로 되살린 것 가운데 삽화를 잘못 읽은 것은 윤곽으로 되돌린다: 점·따옴표만 잔뜩(점무늬 — 데이터로 읽는 우리 교육 뒤표지), 글자 크기에 견줘 너무 작은 영문·숫자(옆 제목의 크기를 받은 작은 글 — 시험 문서) */
function undoOutline(scene, chars0, paths0) {
  const made = scene.chars.filter(c => c.outline); if (!made.length) return 0;
  const dots = made.filter(c => !/[A-Za-z0-9가-힣]/.test(c.c)).length;
  if (made.length >= 20 && dots > 0.7 * made.length) { scene.chars = chars0; scene.paths = paths0; return made.length; }
  // 속이 꽉 찬 상자는 별표가 아니다(인포그래픽의 화살표 글머리 상자가 '*' 로 읽혔다)
  const solid = p => Math.abs(pathPolys(p).reduce((n, q) => n + q.reduce((m, v, i) => { const w = q[(i + 1) % q.length]; return m + v[0] * w[1] - w[0] * v[1]; }, 0) / 2, 0)) / Math.max(1, (p.box.x1 - p.box.x0) * (p.box.y1 - p.box.y0));
  const byZ = new Map(paths0.map(p => [p.z, p])), bad = new Set();
  for (const c of made) { const p = byZ.get(c.z); if (p && /[A-Za-z0-9]/.test(c.c) && (p.box.y1 - p.box.y0) / c.size < (/[acemnorsuvwxz]/.test(c.c) ? 0.38 : 0.5)) bad.add(c); else if (p && c.c === '*' && solid(p) > 0.72) bad.add(c); }
  if (bad.size) { const zs = new Set([...bad].map(c => c.z)); scene.chars = scene.chars.filter(c => !bad.has(c)); scene.paths = [...scene.paths, ...paths0.filter(p => zs.has(p.z))].sort((a, b) => a.z - b.z); }
  return bad.size;
}
async function imageBin(im, pkg, cache) {
  const seen = { x0: im.box.x0, y0: im.box.y0, x1: im.box.x1, y1: im.box.y1 };
  if (im.clip) { seen.x0 = Math.max(seen.x0, im.clip.x0); seen.y0 = Math.max(seen.y0, im.clip.y0); seen.x1 = Math.min(seen.x1, im.clip.x1); seen.y1 = Math.min(seen.y1, im.clip.y1); }
  if (seen.x1 - seen.x0 < 20 || seen.y1 - seen.y0 < 20) { im.empty = true; return null; }
  const same = !im.inline && /^g_/.test(im.id || '') && !im.getMask && !im.shape && !im.clipSubs && !im.veils ? 'im:' + JSON.stringify([im.id, im.m, im.clip, im.gray, im.alpha, im.mix || 0]) : null;   // 섞기도 열쇠에 — 묶음 안의 사진을 캐시에서 빼면 쪽마다 같은 바탕 사진을 다시 굽는다(시험 문서: 68초 → 99초)
  if (same && cache.has(same)) return { ...cache.get(same) };
  const obj = await im.get();
  let img = toRgba(obj);
  if (!img) return null;
  if (im.gray) { const d = Uint8ClampedArray.from(img.rgba); for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = R(0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]); img = { ...img, rgba: d }; }
  if (obj?.mask && !img.rgba.some((v, i) => (i & 3) === 3 && v)) { im.empty = true; return null; }
  if (im.getMask) {
    let k = null;
    try { k = toRgba(await im.getMask()); } catch { k = null; }
    if (k && k.width === img.width && k.height === img.height) {
      const d = Uint8ClampedArray.from(img.rgba);
      for (let i = 0; i < d.length; i += 4) d[i + 3] = R(d[i + 3] * (0.3 * k.rgba[i] + 0.59 * k.rgba[i + 1] + 0.11 * k.rgba[i + 2]) / 255);
      img = { ...img, rgba: d };
    }
  }
  if ((im.alpha ?? 1) < 0.99) { const d = Uint8ClampedArray.from(img.rgba), k = im.alpha; for (let i = 3; i < d.length; i += 4) d[i] = R(d[i] * k); img = { ...img, rgba: d }; }
  const m = im.m;
  const ax = Math.abs(m[0]) + Math.abs(m[3]), rot = Math.abs(m[1]) + Math.abs(m[2]);
  let full;
  if (rot <= 0.02 * ax) {
    img = flip(img, m[0] < 0, m[3] > 0);
    full = { x0: Math.min(m[4], m[4] + m[0]), x1: Math.max(m[4], m[4] + m[0]), y0: Math.min(m[5], m[5] + m[3]), y1: Math.max(m[5], m[5] + m[3]) };
  } else if (ax <= 0.02 * rot) {
    img = flip(transpose(img), m[2] > 0, m[1] < 0);
    full = { x0: Math.min(m[4], m[4] + m[2]), x1: Math.max(m[4], m[4] + m[2]), y0: Math.min(m[5], m[5] + m[1]), y1: Math.max(m[5], m[5] + m[1]) };
  } else {
    const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]], ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
    full = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    const px = Math.min(IMAGE_PX_PER_PT / 100, Math.max(img.width / Math.hypot(m[0], m[1]), img.height / Math.hypot(m[2], m[3])));
    img = affineInto(img, m, full, px, im.shape ? null : seen);
    if (!img) return null;
  }
  const box = { ...full };
  if (im.clip) { box.x0 = Math.max(box.x0, im.clip.x0); box.y0 = Math.max(box.y0, im.clip.y0); box.x1 = Math.min(box.x1, im.clip.x1); box.y1 = Math.min(box.y1, im.clip.y1); }
  if (box.x1 - box.x0 < 20 || box.y1 - box.y0 < 20) return null;
  const fw = full.x1 - full.x0, fh = full.y1 - full.y0;
  if (im.shape) img = maskToShape(img, full, im.shape);
  if (!img.part && fw > 0 && fh > 0 && (box.x1 - box.x0 < fw - 20 || box.y1 - box.y0 < fh - 20)) {
    img = crop(img, (box.x0 - full.x0) / fw * img.width, (box.y0 - full.y0) / fh * img.height, (box.x1 - full.x0) / fw * img.width, (box.y1 - full.y0) / fh * img.height);
  }
  {
    const wpt = (box.x1 - box.x0) / 100, hpt = (box.y1 - box.y0) / 100;
    let dens = IMAGE_PX_PER_PT;
    const n = Math.min(img.width, wpt * dens) * Math.min(img.height, hpt * dens);
    if (n > IMAGE_KEEP_PX) dens = Math.max(IMAGE_PX_PER_PT_BIG, dens * Math.sqrt(IMAGE_KEEP_PX / n));
    img = shrink(img, wpt * dens, hpt * dens);
  }
  if (im.clipSubs && !im.shape && process.env.PDF2_PPTX_CLIP !== '0') img = clipMask(img, box, im.clipSubs) || img;
  // 물려받은 가림. 그림과 같은 자리의 가림 그림 하나(im.mask)는 위에서 이미 곱했다
  const veils = (im.veils || []).filter(v => !(im.getMask && v.parts.length === 1 && v.parts[0].image === im.mask));
  if (veils.length) { try { const m = await veilAlpha(veils, box, img.width, img.height), d = Uint8ClampedArray.from(img.rgba); for (let i = 0; i < m.length; i++) d[i * 4 + 3] = R(d[i * 4 + 3] * m[i] / 255); img = { ...img, rgba: d }; } catch { /* 가림 없이 */ } }
  if (canMix(im.mix)) img = { ...img, rgba: mixPixels(Uint8ClampedArray.from(img.rgba), im.mix) };
  // 불투명한 사진은 JPEG 로: PNG 로만 담으니 119쪽 사례집(PDF 28MB)의 PPTX 가 133MB 였다. PNG 가 150KB 를 넘고 JPEG(품질 88)가 그 60% 아래일 때만 —
  //   납작한 그림(도표·글자 그림)은 PNG 가 작고 또렷하다. 투명한 화소가 있으면 PNG 그대로.
  const png = encodePng(img.rgba, img.width, img.height);
  let bin = null;
  if (png.length > 150 * 1024) {
    let opaque = true;
    for (let i = 3; i < img.rgba.length; i += 4) if (img.rgba[i] !== 255) { opaque = false; break; }
    if (opaque) { const jpg = encodeJpeg(img.rgba, img.width, img.height, 88); if (jpg.length < 0.6 * png.length) bin = pkg.media(jpg, 'jpg'); }
  }
  const res = { bin: bin || pkg.media(png), box };
  if (same && !obj?.mask) cache.set(same, { ...res });
  return res;
}

// ---------- PPTX 꾸러미 ----------
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const THEME = () => {
  const three = s => s + s + s, ph = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const font = '<a:latin typeface="맑은 고딕"/><a:ea typeface="맑은 고딕"/><a:cs typeface=""/>';
  return `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Office"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst>${three(ph)}</a:fillStyleLst><a:lnStyleLst>${[6350, 12700, 19050].map(w => `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr">${ph}<a:prstDash val="solid"/></a:ln>`).join('')}</a:lnStyleLst><a:effectStyleLst>${three('<a:effectStyle><a:effectLst/></a:effectStyle>')}</a:effectStyleLst><a:bgFillStyleLst>${three(ph)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
};
class Pkg {
  constructor() { this.files = new Map(); this.mediaByHash = new Map(); this.slides = []; }
  /** 그림 바이트(PNG, ext 'jpg' 면 JPEG) → 꾸러미 안 이름(같은 그림은 한 번만 싣는다) */
  media(png, ext = 'png') {
    const h = crypto.createHash('sha1').update(png).digest('hex');
    if (!this.mediaByHash.has(h)) { const name = `image${this.mediaByHash.size + 1}.${ext}`; this.mediaByHash.set(h, name); this.files.set(`ppt/media/${name}`, png); }
    return this.mediaByHash.get(h);
  }
  slide(body, medias) { this.slides.push({ body, medias }); }
  async build(cx, cy) {
    const f = this.files, n = this.slides.length;
    const rels = list => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
    f.set('[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${this.slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}</Types>`);
    f.set('_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]));
    f.set('ppt/presentation.xml', `${HEAD}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${this.slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${cx}" cy="${cy}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
    f.set('ppt/_rels/presentation.xml.rels', rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'theme', 'theme/theme1.xml'], ...this.slides.map((_, i) => [`rId${i + 3}`, 'slide', `slides/slide${i + 1}.xml`])]));
    f.set('ppt/theme/theme1.xml', THEME());
    f.set('ppt/slideMasters/slideMaster1.xml', `${HEAD}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`);
    f.set('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]));
    f.set('ppt/slideLayouts/slideLayout1.xml', `${HEAD}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="빈 화면"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
    f.set('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]));
    this.slides.forEach((s, i) => {
      f.set(`ppt/slides/slide${i + 1}.xml`, `${HEAD}<p:sld ${NS}><p:cSld><p:spTree>${GROUP}${s.body}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
      f.set(`ppt/slides/_rels/slide${i + 1}.xml.rels`, rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ...s.medias.map((m, k) => [`rId${k + 2}`, 'image', `../media/${m}`])]));
    });
    const zip = new JSZip();
    // [Content_Types].xml 을 맨 앞에(일부 읽개가 차례를 본다)
    zip.file('[Content_Types].xml', f.get('[Content_Types].xml'));
    for (const [name, data] of f) if (name !== '[Content_Types].xml') zip.file(name, data, /\.(png|jpg)$/.test(name) ? { compression: 'STORE' } : undefined);
    return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } }), slides: n };
  }
}

// ---------- 슬라이드 한 장 ----------
function slideWriter(pkg, ctx, { k, ox, oy }) {
  const out = [], medias = [];
  let id = 1;
  const X = x => R((ox + x * k) * 127), Y = y => R((oy + y * k) * 127), S = v => Math.max(0, R(v * k * 127));
  const pt = v => Math.max(1, R(v * k));                                   // 글자 크기·줄 간격(1/100 pt)
  const rid = name => { let i = medias.indexOf(name); if (i < 0) { medias.push(name); i = medias.length - 1; } return `rId${i + 2}`; };
  const nv = (kind, name, extra = '') => `<p:nv${kind}Pr><p:cNvPr id="${++id}" name="${esc(name)} ${id}"/>${extra}<p:nvPr/></p:nv${kind}Pr>`;
  const xfrm = (b, { rot = 0, flipH = false, flipV = false, tag = 'a' } = {}) => `<${tag}:xfrm${rot ? ` rot="${rot}"` : ''}${flipH ? ' flipH="1"' : ''}${flipV ? ' flipV="1"' : ''}><a:off x="${X(b.x0)}" y="${Y(b.y0)}"/><a:ext cx="${S(b.x1 - b.x0)}" cy="${S(b.y1 - b.y0)}"/></${tag}:xfrm>`;
  const color = (c, alpha = 1) => `<a:srgbClr val="${hex(c)}"${alpha < 0.995 ? `><a:alpha val="${R(Math.max(0, alpha) * 100000)}"/></a:srgbClr>` : '/>'}`;
  const fillOf = (c, alpha = 1) => (c && alpha > 0.02 ? `<a:solidFill>${color(c, alpha)}</a:solidFill>` : '<a:noFill/>');
  const dashOf = d => (Array.isArray(d) && d.length ? (d[0] <= 300 ? 'sysDot' : 'dash') : 'solid');
  // [hwpx-cowork] 2026-12-30 [0 간격] 은 둥근 점선이다(끝을 둥글게 한 길이 0 의 토막 — Illustrator): 원본의 간격으로 둥근 점을 찍는다(PowerPoint 는 둥근 끝의 점을 굵기의 1배로 센다 — 실측 tools/dashcal.py). 점 사이가 0.6pt 도 안 되면 눈에는 옅은 가는 선이라 같은 농도의 실선으로(KERIS 리플릿의 격자선이 굵은 검은 점선이 되었다)
  const dotLn = (c, lw, dash, alpha, tag) => { const w = Math.max(3175, S(lw)), gap = dash[0] + dash[1], fine = gap * k < 60; return `<${tag} w="${w}" cap="${fine ? 'flat' : 'rnd'}" cmpd="sng" algn="ctr"><a:solidFill>${color(c, fine ? alpha * Math.max(0.2, Math.min(1, S(lw) / w) * Math.min(1, 0.785 * lw / gap)) : alpha)}</a:solidFill>${fine ? '<a:prstDash val="solid"/>' : `<a:custDash><a:ds d="100000" sp="${Math.max(10000, R(S(gap) / w * 100000) - 100000)}"/></a:custDash>`}</${tag}>`; };
  const lnOf = (c, lw, { dash = null, alpha = 1, tag = 'a:ln', cmpd = 'sng' } = {}) => (c && lw > 0 && Array.isArray(dash) && dash.length === 2 && dash[0] < 0.05 * lw && dash[1] > 0 ? dotLn(c, lw, dash, alpha, tag) : c && lw > 0
    ? `<${tag} w="${Math.max(3175, S(lw))}" cap="flat" cmpd="${cmpd}" algn="ctr"><a:solidFill>${color(c, alpha)}</a:solidFill><a:prstDash val="${dashOf(dash)}"/></${tag}>`
    : `<${tag} w="0"><a:noFill/></${tag}>`);
  const geom = (prst, av = '') => `<a:prstGeom prst="${prst}"><a:avLst>${av}</a:avLst></a:prstGeom>`;

  // ----- 글 -----
  // [hwpx-cowork] 2026-12-29 '한컴바탕'·'한컴돋움'은 한/글 안에만 있는 이름이라 PowerPoint 가 모른다(한컴 전용 문자 네모 숫자가 '?' 로 나왔다) — 같은 글자가 든 함초롬 글꼴로
  // [hwpx-cowork] 2026-12-30 글머리 '•'·'‣' 는 함초롬바탕의 그림이 한컴바탕의 절반이다(지름 0.20 ↔ 0.37em, 세모 0.17 ↔ 0.39em — 글꼴 파일의 값. 다른 기호는 같다): 한/글이 없는 기호를 한컴바탕으로 찍은 보고서의 글머리가 모두 작아졌다
  //   → 크기가 가장 가까운 Tahoma '•'(0.34)·함초롬돋움 '‣'(0.27 × 0.38)
  const MARK = { '•': 'Tahoma', '‣': '함초롬돋움' };
  const faceOf = r => { const f = resolveFont(r.font, ctx.fonts.get(r.font) || {}); return f.face === '한컴바탕' ? { ...f, face: MARK[String(r.text || '').trim()] || '함초롬바탕' } : f.face === '한컴돋움' ? { ...f, face: '함초롬돋움' } : f; };
  // 기호 글꼴(Wingdings 등)은 글자 코드로 그림을 고른다. 유니코드 기호로 풀린 글자('▪')에 그 이름을 주면 다른 그림(✦)이 나온다 → 그 기호가 든 함초롬바탕
  // [hwpx-cowork] 2026-12-30 폭이 Arial 의 90% 가 안 되는 압축체(Myriad Condensed 등 — ctx.narrow)는 Arial Narrow 로. Arial 을 자간으로 좁히면 글자가 서로 겹쳤다(인포그래픽 제목)
  const latinFace = font => { const info = ctx.fonts.get(font) || {}; const q = ctx.narrow?.get(font); return info.mono ? 'Courier New' : q < 0.7 ? 'Arial Narrow' : info.serif ? 'Times New Roman' : q ? 'Arial Narrow' : 'Arial'; };   // 0.7 아래(손글씨 압축체)는 갈래가 명조라도 좁은 글꼴로
  const CP1252 = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'), SYM = /wingding|webding|^symbol/i, symFace = (face, text) => (SYM.test(face) && [...text].some(c => { const u = c.codePointAt(0); return u > 0xff && !(u >= 0xf000 && u <= 0xf0ff) && !CP1252.has(c); }) ? '함초롬바탕' : face);
  // Wingdings 0x80~0x9F 는 cp1252 글자로 읽힌다(0x9F • = 'Ÿ') — PowerPoint 실측: 그대로 Wingdings 로 주면 같은 그림이 나온다. 글꼴을 바꾸면 'Ÿ' 가 찍혔다
  /** run 하나 → a:r. 장평(PPTX 에 없다)은 글자 사이로 옮긴다: 글자마다 (잰 폭 − 장평 100% 폭) */
  // [hwpx-cowork] 2026-12-29 글자 그림자(overprint.js 가 접은 사본): 흐림 없는 바깥 그림자, 거리·방향 = 사본이 밀린 자리
  const shadowXml = r => {
    if (!r.shadow) return '';
    const [, c, x, y] = r.shadow.split('|'), dx = +x / 100 * r.size, dy = +y / 100 * r.size;
    return `<a:effectLst><a:outerShdw blurRad="0" dist="${R(Math.hypot(dx, dy) * k * 127)}" dir="${R(((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360) * 60000)}" algn="tl" rotWithShape="0">${color(c)}</a:outerShdw></a:effectLst>`;
  };
  const runXml = (r, text = r.text) => {
    if (!text) return '';
    const f = faceOf(r);
    if (!f.known) ctx.stats.unknownFonts.add(String(r.font).replace(/^[A-Z]{6}\+/, ''));
    const n = [...text].length, hs = r.hscale || 100;
    let spc = (r.sp || 0) * r.size;
    if (r.fixed != null) spc = r.fixed; else {
    // 장평(PPTX 에 없다)과 대체 글꼴 폭 차이는 글자 사이로 옮긴다. 폭 비 k = 원본 진행 폭 ÷ 대상 글꼴 진행 폭 — PDF 글꼴·언어 칸마다 값 하나(fontfit.js, HWPX 변환이 장평으로 주는 것과 같은 값 —
    //   줄·문단마다 맞추지 않는다). 글자마다 잰 폭 × (1 − 1/k) 만큼 벌리거나 좁힌다. 이것이 없으면 대체 글꼴이 넓은 문서에서 표 칸 글이 한 줄 더 접혀 행이 커졌다(시험 문서 61쪽)
    if (n > 0 && r.x1 > r.x0) {
      const fr = ctx.fit ? ctx.fit.ratios(r.font, f.face, 100) : 100;
      let sum = 0, slot = 0;
      for (const ch of text) { const q = slotOf(ch); if (q != null) slot = q; const kk = (typeof fr === 'number' ? fr : fr[SLOT_NAMES[slot]] ?? 100) / 100 * hs / 100; sum += 1 - 1 / (!f.known && slot === 1 ? hs / 100 : kk); }
      if (Math.abs(sum / n) >= 0.005) spc += (r.x1 - r.x0) / n * (sum / n);
    }
    // 폭 상한: 대상 글꼴로 놓은 이 조각이 원본 조각보다 넓어지지 않게 한다(대상 글꼴의 진행 폭 표가 있을 때). 위의 값들은 글꼴·줄의 대푯값이라, 빈칸을 늘려 양쪽을 맞춘 줄에서는
    //   늘어난 빈칸이 글자 사이 값으로 읽혀(+0.12em) 조각이 원본보다 13% 넓어졌고, 줄마다 문단인 표 칸에서 낱말 하나가 다음 줄로 넘어가 행이 커졌다(시험 문서 41쪽 '과목 및 마이').
    //   좁아지는 쪽은 그대로 둔다(조각의 오른쪽 끝이 다음 조각의 시작까지 잡힌 때가 있다)
    if (f.known && !r.script && r.x1 > r.x0) {
      const body = [...text.trimEnd()]; let nat = 0, ok = body.length > 1;
      if (ok) for (const ch of body) { const a = targetAdvance(f.face, ch); if (a == null) { ok = false; break; } nat += a / 1000 * r.size; }
      if (ok) spc = Math.min(spc, (r.x1 - r.x0 - nat) / body.length);
    }
    }
    if (r.fixed == null && ctx.tight && r.x1 > r.x0) spc -= ctx.tight;   // 칸을 꽉 채운 줄(cellXml 이 정한다)
    const size = r.script ? r.size / 0.65 : r.size;
    const attr = `lang="ko-KR" altLang="en-US" sz="${Math.max(100, pt(size))}"${f.bold || r.bold ? ' b="1"' : ''}${f.italic || r.italic ? ' i="1"' : ''}${r.underline ? ' u="sng"' : ''}${Math.abs(spc * k) >= 1 ? ` spc="${R(spc * k)}"` : ''}${r.script ? ` baseline="${r.script === 1 ? 30000 : -25000}"` : ''} dirty="0"`;
    // 이름을 모르는 글꼴(이름 없는 묶음 'CIDFont+F1' 등)의 영문·숫자는 PDF 글꼴 설명의 갈래로 고른다 — 한글 대체 글꼴(함초롬바탕)의 영문은 폭이 넓어
    //   영문 문서의 줄이 한 줄씩 늘고 다음 문단과 겹쳤다(영문 안내서). 한글·한자 칸은 풀이한 글꼴 그대로
    const face = symFace(f.face, text), latin = f.known ? face : latinFace(r.font);
    return `<a:r><a:rPr ${attr}><a:solidFill>${color(r.color || '#000000', r.alpha ?? 1)}</a:solidFill>${shadowXml(r)}<a:latin typeface="${esc(latin)}"/><a:ea typeface="${esc(!f.known && !/[^\u0000-\u024f\u2010-\u2026\u20ac\u2122]/.test(text) ? latin : face)}"/><a:cs typeface="${esc(latin)}"/></a:rPr><a:t>${esc(text)}</a:t></a:r>`;
  };
  // [hwpx-cowork] 2026-12-29 글자 자리 그대로 놓기: 글자와 빈칸의 폭을 PDF 자리에서 읽어 자간을 따로 준다. 예전에는 조각의 대푯값 하나라, 빈칸이 0.5em 인 한/글 문서(글꼴 빈칸은 0.25~0.31em)에서
  //   낱말이 줄마다 왼쪽으로 밀렸다(정답지 문서형 12개: 글자 제자리 0.3~0.6 → 0.95 넘게). 글자 목록과 글이 어긋나면(합자·되살린 글자) null — 예전 길로
  const faceName = r => { const f = faceOf(r); return { f, bold: f.bold || !!r.bold }; };
  const spaceOwn = l => { const v = (l.spaceFit || []).map(q => q[2]).filter(q => q > 0).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
  const segToks = (l, s) => {
    const cs = s.chars || [], out = []; let i = 0, lig = 0;
    for (const r of s.runs || []) for (const ch of r.text) {
      if (/\s/.test(ch)) { out.push({ ch: ' ', r, sp: true }); continue; }
      let c = cs[i]; if (!c || c.x == null) return null;
      // [hwpx-cowork] 2026-12-30 두세 글자가 한 글리프인 자리('ff'·'fi'·'ti' 이음 글자): 폭을 글자 수로 나눈다. 예전엔 줄 전체가 자리 맞춤을 잃어 제목이 20% 넓어졌다(인포그래픽)
      const L = [...c.c]; if (L.length > 1) { if (L[lig] !== ch) return null; c = { ...c, c: ch, x: c.x + c.w * lig / L.length, w: c.w / L.length, lw: c.lw != null ? c.lw / L.length : c.lw }; if (++lig === L.length) { lig = 0; i++; } } else { if (c.c !== ch) return null; i++; }
      out.push({ ch, r, c });
    }
    if (i !== cs.length || !out.some(t => t.c)) return null;
    while (out.length && out[0].sp) out.shift(); while (out.length && out.at(-1).sp) out.pop();
    // 기호 글꼴의 빈칸은 글꼴마다 폭이 크게 달라(Wingdings 1em) 옆 글의 글꼴로 놓는다(시험 문서 21쪽: ❖ 뒤 틈이 벌어져 줄이 접혔다)
    { const plain = out.find(t => !t.sp && !SYM.test(faceName(t.r).f.face)); if (plain) for (const t of out) if (t.sp && SYM.test(faceName(t.r).f.face)) t.r = { ...plain.r, size: t.r.size, underline: null }; }
    const own = spaceOwn(l);
    for (let k = 0; k < out.length; k++) {
      const t = out[k], { f, bold } = faceName(t.r), hs = (t.r.hscale || 100) / 100; let a = naturalAdvance(f.face, bold, t.ch);
      // 이름을 모르는 글꼴의 영문·숫자·빈칸은 runXml 이 Times New Roman·Arial·Courier New 로 낸다 — 그 글꼴의 폭으로 잰다(한글 대체 글꼴의 넓은 영문 폭으로 재면 자간이 크게 좁아진다: 영문 지침이 줄마다 15% 짧아졌다)
      if (!f.known && !/[\u1100-\uffff]/.test(t.ch)) { const face = latinFace(t.r.font); a = latinAdvance(face, bold, t.ch); if (a != null && face === 'Arial Narrow') a *= 0.82; }
      // [hwpx-cowork] 2026-12-30 다른 프로그램의 PDF 에 실린 아는 영문 글꼴(이름표로 알아낸 Times New Roman 등)은 PDF 의 폭이 곧 PowerPoint 의 폭이다 — 폭 표에는 보통 굵기만 있어 굵게·기울임 줄이 벌어졌다
      //   다만 보통체 글꼴의 획을 덧그려 굵게 만든 글(PDF 의 폭은 보통체의 것)은 PowerPoint 가 진짜 굵은체로 그려 더 넓다 — 굵은체 폭 표를 쓴다(시험 문서 26쪽: 두 줄 문단이 네 줄이 되어 아래 글과 겹쳤다)
      else if (f.known && !f.alias && !ctx.hancom && (bold || f.italic || t.r.italic) && !(t.r.bold && !f.bold && /^(맑은 고딕|Pretendard)$/.test(f.face)) && t.c && /[\x21-\x7e]/.test(t.ch) && t.c.w > 0 && t.c.size > 0) a = t.c.w / t.c.size / hs * 1000;
      if (t.c) {
        const cw = t.c.lw ?? t.c.w, n = out[k + 1]; t.nat = a != null ? a / 1000 * t.r.size : f.known && cw > 0 ? cw / hs : /[\u2500-\uffff]/.test(t.ch) ? t.r.size : cw;
        t.w = n?.c ? n.c.x - t.c.x : cw * (1 + (t.c.sp ?? t.r.sp ?? 0)); t.cw = cw;
        if (!(t.w > 0) || t.w > 3 * t.r.size) t.w = cw;
      } else {
        t.nat = a != null ? a / 1000 * t.r.size : own ?? 0.3 * t.r.size;
        let e = k; while (out[e + 1].sp) e++; const p = out[k - 1], g = (out[e + 1].c.x - p.c.x - p.w) / (e - k + 1);
        for (let q = k; q <= e; q++) { out[q].w = g > 0 ? g : t.nat; if (q > k) out[q].nat = t.nat; } k = e;
      }
    }
    // [hwpx-cowork] 2026-12-30 인포그래픽: 원본 글꼴이 훨씬 좁아 글자마다 10% 넘게 좁혀야 하면 자간만 줄이지 않고 글자도 함께 줄인다(78% 까지) — 자간만으로는 글자가 포개져 읽을 수 없었다
    if (ctx.info) { const by = new Map(); for (const t of out) { const q = t.r.font + '|' + t.r.size, v = by.get(q) || [0, 0, new Set()]; if (!t.sp) { v[0] += t.w; v[1] += t.nat; } v[2].add(t.r); by.set(q, v); }   // 같은 글꼴·크기는 같은 비율로(커닝으로 갈린 한 글자만 작아지지 않게)
      const to = new Map(); for (const [w, n, rs] of by.values()) if (n > 0 && w / n < 0.9) for (const r of rs) { const q = Math.max(ctx.narrow?.get(r.font) < 0.7 ? 0.58 : 0.78, w / n + 0.05); to.set(r, { r: { ...r, size: r.size * q }, q }); }
      if (to.size) for (const t of out) { const v = to.get(t.r); if (v) { t.r = v.r; t.nat *= v.q; } } }
    return out;
  };
  /** 글자 목록 → 자간 묶음. space = 홑 빈칸의 폭(em, 이어 흐르는 문단), shrink = 글자마다 줄일 폭, end = 줄이 여기서 끝난다(표 칸 — 마지막 글자 뒤 자간은 폭에 넣지 않는다) */
  const groupsOf = (toks, { space = null, shrink = 0, end = false } = {}) => {
    const gs = [];
    toks.forEach((t, i) => {
      const lone = t.sp && !toks[i - 1]?.sp && !toks[i + 1]?.sp, w = lone && space != null ? space * t.r.size : end && i === toks.length - 1 && t.cw ? Math.min(t.w, t.cw) : t.w, p = gs.at(-1), d = w - t.nat;
      if (p && p.r === t.r && p.sp === !!t.sp) { p.t += t.ch; p.sum += d; p.n++; } else gs.push({ r: t.r, sp: !!t.sp, t: t.ch, sum: d, n: 1 });
    });
    const out = [];
    for (const g of gs) { const q = Math.max(g.sum / g.n, -0.25 * g.r.size) - shrink, p = out.at(-1); if (p && p.r === g.r && Math.abs(p.spc - q) <= 0.03 * g.r.size) { p.spc = (p.spc * p.n + q * g.n) / (p.n + g.n); p.t += g.t; p.n += g.n; } else out.push({ r: g.r, t: g.t, n: g.n, spc: q }); }
    return out;
  };
  const toksXml = (toks, o) => groupsOf(toks, o).map(g => runXml({ ...g.r, fixed: g.spc }, g.t)).join('');
  const styled = (r, inner, tag) => runXml({ ...r, fixed: 0 }, 'x').replace('<a:r>', '').replace('</a:r>', '').replace('<a:t>x</a:t>', inner).replace(/^/, `<a:${tag}>`) + `</a:${tag}>`;
  const tabXml = r => runXml({ ...r, fixed: 0, underline: null }, '\t');
  const breakXml = r => styled(r, '', 'br');                             // 줄바꿈에도 그 줄의 글꼴·크기를 준다(없으면 기본 18pt 가 줄 높이·기준선을 바꾼다)
  const mainRun = ls => { const n = new Map(); let best = null; const size = Math.max(...ls.map(l => l.size)); for (const r of ls.flatMap(l => l.segs.flatMap(q => q.runs || []))) { if (r.size < 0.9 * size) continue; const f = faceOf(r).face; n.set(f, (n.get(f) || 0) + r.text.trim().length); if (!best || n.get(f) > n.get(best)) best = f; } return { size, face: best || faceOf(ls[0].segs[0].runs?.[0] || {}).face, even: ls.every(l => Math.abs(l.size - size) < 0.02 * size) }; };
  const P1 = v => v * k / 100;                                            // HU → 슬라이드 pt
  // [hwpx-cowork] 2026-12-30 폭을 맞추려 글자를 줄인 줄(segToks 의 info)은 줄인 크기로 줄 자리를 셈한다 — 원래 크기로 셈하면 큰 제목이 5% 위로 떠 앞줄과 겹쳤다(포스터)
  const shrunk = ls => { if (!ctx.info) return 1; let a = 0, b = 0; for (const l of ls) for (const g of l.segs) { const t = segToks(l, g); if (!t) return 1; for (const q of t) if (!q.r.script) a = Math.max(a, q.r.size); for (const r of g.runs || []) if (!r.script) b = Math.max(b, r.size); } return b > 0 && a > 0 && a < b ? a / b : 1; };
  const vpara = ls => { const m = mainRun(ls); m.size *= shrunk(ls); return { y0: P1(ls[0].y), n: ls.length, pitch: ls.length > 1 ? P1((ls.at(-1).y - ls[0].y) / (ls.length - 1)) : 0, size: P1(m.size), face: m.face, even: m.even }; };
  const segRuns = (s, l) => { const t = l && segToks(l, s); return t ? toksXml(t) : (s.runs || []).map(r => runXml(r)).join(''); };
  const lineRuns = (l, sep = ' ') => l.segs.map((s, i) => (i ? runXml({ ...(s.runs?.[0] || l.segs[0].runs[0]), fixed: 0 }, sep) : '') + segRuns(s, l)).join('');
  // [hwpx-cowork] 2026-12-30 줄 끝 문장 부호를 밖으로 내밀지 않는다(hangingPunct=0): PowerPoint 는 적지 않으면 '.' 을 상자 밖에 걸어 '…수 있 / 다.' 로 나뉜 줄을 '…수 있다.' 로 당겨 올리고 뒤 줄이 모두 바뀌었다
  //   (PowerPoint 실측 — 0 이면 원본 줄 그대로, 1 과 없음은 같다). 줄 나눔 흉내(pptflow.js breakLines)도 내밀지 않는 것으로 센다. 표 칸은 그대로(걸어 두면 행이 커지지 않는다)
  const pPr = ({ algn = 'l', line, before = 0, marL = 0, marR = 0, indent = 0, tabs = null, spec = null, word = null, wraps = false }) => `<a:pPr algn="${algn}"${word == null ? '' : ` latinLnBrk="${word ? 0 : 1}"`}${wraps ? ' hangingPunct="0"' : ''}${marL ? ` marL="${marL}"` : ''}${marR ? ` marR="${marR}"` : ''}${indent ? ` indent="${indent}"` : ''}><a:lnSpc>${spec ? spec.xml : `<a:spcPts val="${pt(line)}"/>`}</a:lnSpc><a:spcBef><a:spcPts val="${spec ? spec.before * 100 : Math.max(0, R(before * k))}"/></a:spcBef><a:spcAft><a:spcPts val="0"/></a:spcAft><a:buNone/>${tabs?.length ? `<a:tabLst>${tabs.map(v => `<a:tab pos="${Math.max(0, S(v))}" algn="l"/>`).join('')}</a:tabLst>` : ''}</a:pPr>`;
  const textSp = (b, paras, { wrap = 'none', rot = 0, anchor = 't', name = '글상자' } = {}) => {
    ctx.stats.textBoxes++;
    out.push(`<p:sp>${nv('Sp', name, '<p:cNvSpPr txBox="1"/>')}<p:spPr>${xfrm(b, { rot })}${geom('rect')}<a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="${wrap}" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}" rtlCol="0"><a:spAutoFit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`);
  };
  /** 글 조각 하나 = 한 줄 글상자(줄바꿈 끔 — 글꼴이 달라도 줄이 바뀌지 않는다) */
  const segBox = (l, s) => {
    if (!String(s.text || '').trim()) return;
    const one = { ...l, segs: [s], size: Math.max(...(s.runs || []).filter(r => !r.script).map(r => r.size), 0) || l.size }, v = stack([vpara([one])]), top = v.top * 100 / k;
    textSp({ x0: s.x0, y0: top, x1: Math.max(s.x1, s.x0 + 10), y1: top + v.H * 100 / k }, `<a:p>${pPr({ spec: v.list[0] })}${segRuns(s, l)}</a:p>`);
  };
  // 채움 점선(차례의 '제목 ······ 쪽'): 문단 조립(text.js)이 점 글자를 걷고 그 조각에 leader 표시를 남긴다 — 앞 조각 끝 ~ 이 조각 앞까지 점선 하나
  const leaders = l => { l.segs.forEach((s, i) => { if (i && s.leader && s.x0 - l.segs[i - 1].x1 > 1.5 * l.size) { const y = l.y - 0.22 * l.size, c = s.runs?.[0]?.color || l.segs[i - 1].runs?.[0]?.color || '#000000'; lineSp(l.segs[i - 1].x1 + 0.3 * l.size, y, s.x0 - 0.3 * l.size, y, { color: c, lw: Math.max(40, 0.06 * l.size), dash: [100] }); } }); };
  const lineBoxes = l => { leaders(l); for (const s of l.segs) segBox(l, s); };
  /** 이어 쓸 수 있는 여러 줄 문단인가: 줄마다 조각 하나, 줄 간격이 고르고, 줄끼리 가로로 겹친다 */
  const joinable = p => {
    const ls = p.lines;
    if (ls.length < 2 || ls.some(l => l.segs.length !== 1)) return false;
    const d = ls.slice(1).map((l, i) => l.y - ls[i].y), pitch = d[0];
    if (!(pitch > 0.6 * p.size) || pitch > 3 * p.size || d.some(v => Math.abs(v - pitch) > 0.08 * pitch)) return false;
    return ls.slice(1).every((l, i) => Math.min(l.x1, ls[i].x1) - Math.max(l.x0, ls[i].x0) > 0.3 * Math.min(l.x1 - l.x0, ls[i].x1 - ls[i].x0));
  };
  /** 줄 끝과 다음 줄 사이에 빈칸을 넣나 — 줄 끝 빈칸이 PDF 에 있으면(한/글 PDF) 그대로, 없으면 낱말 사이에서 나뉜 것으로 본다(한글 한가운데에서 나뉜 줄만 붙인다) */
  const glue = (a, b) => {
    const t = a.segs.at(-1).text || '', u = b.segs[0].text || '';
    if (/\s$/.test(t) || /^\s/.test(u)) return '';
    if (a.endSpace) return ' ';
    if (ctx.hancom) return '';
    return /[\-‐]$/.test(t) ? '' : ' ';
  };
  // 원본이 영문·숫자 낱말 가운데에서 줄을 바꾼 자리(한/글의 '글자 단위' 줄 나눔 — 긴 주소가 흔하다)에는 줄바꿈을 그대로 넣는다. PowerPoint 는 낱말 가운데에서 나누지 않아
  //   낱말 전체가 다음 줄로 가고, 양쪽 맞춤인 앞줄은 글자 사이가 줄 폭만큼 벌어졌다(시험 문서 4쪽 '-붙임3.스킬공개링크(https://…'). 문단 속성 latinLnBrk="1" 은 PowerPoint 가 따르지 않았다(실측)
  const MID = /[A-Za-z0-9/:._?=&%#~+@-]/;
  const midWord = (l, n) => { if (glue(l, n)) return false; const a = l.segs.at(-1).text || '', b = n.segs[0].text || ''; return !!a && !!b && MID.test(a.at(-1)) && MID.test(b[0]) && /[A-Za-z0-9]/.test(a.slice(-12)) && /[A-Za-z0-9]/.test(b.slice(0, 12)); };
  const joinedRuns = ls => ls.map((l, i) => lineRuns(l) + (i === ls.length - 1 ? '' : glue(l, ls[i + 1]) ? runXml({ ...l.segs.at(-1).runs.at(-1), fixed: 0 }, ' ') : midWord(l, ls[i + 1]) ? breakXml(l.segs.at(-1).runs.at(-1)) : '')).join('');
  const alignOf = (ls, x0, x1) => {
    const body = ls.slice(0, -1), tol = 0.6 * ls[0].size;
    const rightFull = body.every(l => Math.abs(l.x1 - x1) <= tol), leftSame = ls.slice(1).every(l => Math.abs(l.x0 - ls[1].x0) <= tol);
    // [hwpx-cowork] 2026-12-30 줄마다 가운데가 같고 폭이 다르면 가운데 맞춤 — 두 줄짜리 말풍선 글이 양쪽 맞춤이 되어 짧은 줄이 벌어졌다
    { const mid = ls.map(l => (l.x0 + l.x1) / 2), wide = ls.map(l => l.x1 - l.x0); if (Math.max(...mid) - Math.min(...mid) <= 0.2 * ls[0].size && Math.max(...ls.map(l => l.x0)) - Math.min(...ls.map(l => l.x0)) > 0.35 * ls[0].size && Math.max(...wide) - Math.min(...wide) > 0.7 * ls[0].size) return 'ctr'; }
    if (leftSame && rightFull) return 'just';
    if (leftSame) return 'l';
    const cx = (x0 + x1) / 2;
    if (ls.every(l => Math.abs((l.x0 + l.x1) / 2 - cx) <= tol)) return 'ctr';
    if (ls.every(l => Math.abs(l.x1 - x1) <= tol)) return 'r';
    return 'l';
  };
  /** 본문 문단 → 글상자 */
  // 글머리(문단 묶기가 떼어 둔 p.head)는 같은 문단 앞에 '기호 + 탭'으로 — 탭 자리 = 글 시작. 기호가 탭 자리를 넘을 만큼 넓으면 예전처럼 따로 둔다
  const headOf = (p, x0) => {
    if (!p.head || !p.bullet?.first) return null;
    const c = p.bullet.first, r = { ...p.head.run }, a = naturalAdvance(faceOf(r).face, faceOf(r).bold, p.head.char), w = a != null ? a / 1000 * c.size : c.size;
    return c.x + w + 0.05 * c.size < p.lines[0].x0 && c.x >= x0 - 1 ? { x: c.x, size: c.size, xml: runXml({ ...r, size: c.size, fixed: 0 }, p.head.char) + tabXml(p.lines[0].segs[0].runs[0]) } : null;
  };
  const paraBox = p => {
    const ls = p.lines, toks = ls.map(l => (l.segs.length === 1 ? segToks(l, l.segs[0]) : null)), many = joinable(p);
    const hx = p.head && p.bullet?.first ? p.bullet.first.x : Infinity, x0 = Math.min(hx, ...ls.map(l => l.x0)), x1 = Math.max(...ls.map(l => l.x1));
    const lead = (many || ls.length === 1) && toks.every(Boolean) ? headOf(p, x0) : null;
    if (p.head && p.bullet?.first && !lead) {
      const c = p.bullet.first, v = stack([{ y0: P1(c.y), n: 1, pitch: 0, size: P1(c.size), face: faceOf(p.head.run).face, even: true }]), top = v.top * 100 / k;
      textSp({ x0: c.x, y0: top, x1: c.x + Math.max(c.w || 0, 0.5 * c.size), y1: top + v.H * 100 / k }, `<a:p>${pPr({ spec: v.list[0] })}${runXml({ ...p.head.run, x0: 0, x1: 0 }, p.head.char)}</a:p>`, { name: '글머리' });
    }
    if (!many && !lead) { for (const l of ls) lineBoxes(l); return; }
    const tx0 = lead ? x0 : Math.min(...ls.map(l => l.x0)), vp = vpara(ls); if (lead && lead.size > 1.02 * ls[0].size) { vp.size = Math.max(vp.size, P1(lead.size)); vp.even = false; }
    const v = stack([vp]), top = v.top * 100 / k, algn = many ? alignOf(ls, Math.min(...ls.map(l => l.x0)), x1) : 'l';
    const cont = many ? Math.min(...ls.slice(1).map(l => l.x0)) : ls[0].x0, first = lead ? lead.x : ls[0].x0, side = algn === 'l' || algn === 'just';
    const marL = side ? S(cont - tx0) : 0, indent = side ? R((first - cont) * k * 127) : 0, tabs = lead ? [ls[0].x0 - tx0] : null;
    ctx.stats.paragraphs++;
    const put = (algn2, runs, wrap, slack, word) => textSp({ x0: tx0, y0: top, x1: x1 + slack, y1: top + v.H * 100 / k }, `<a:p>${pPr({ algn: algn2, spec: v.list[0], marL, indent, tabs, word, wraps: wrap === 'square' })}${lead ? lead.xml : ''}${runs}</a:p>`, { wrap, name: '문단' });
    if (!many) { put('l', toksXml(toks[0]), 'none', 0, null); return; }
    if (!toks.every(Boolean)) { put(algn, joinedRuns(ls), 'square', 0.15 * p.size, null); return; }
    // 원본 줄이 한글 낱말 가운데에서 나뉘었나 → latinLnBrk. PowerPoint 가 같은 자리에서 줄을 바꿀 것으로 셈되면 이어 흐르는 문단으로, 아니면 줄 끝마다 줄바꿈을 넣어 원본 줄을 지킨다
    const joins = ls.slice(0, -1).map((l, i) => glue(l, ls[i + 1])), word = !joins.some((g, i) => !g && /[가-힣]$/.test(toks[i].at(-1).ch) && /^[가-힣]/.test(toks[i + 1][0].ch));
    const lone = ts => ts.filter((t, i) => t.sp && !ts[i - 1]?.sp && !ts[i + 1]?.sp).map(t => t.w / t.r.size).sort((a, b) => a - b), lastSp = lone(toks.at(-1)), allSp = toks.flatMap(lone).sort((a, b) => a - b);
    const space = algn !== 'just' ? null : lastSp.length ? lastSp[lastSp.length >> 1] : allSp.length ? allSp[0] : null, slack = 60 / k;
    const gs = toks.map(t => groupsOf(t, { space })), items = []; let unsure = 0;   // 굵은 영문·숫자의 폭을 모르는 글꼴 — 자연 줄바꿈을 셈할 수 없다(줄 끝마다 줄바꿈)
    gs.forEach((g, i) => { for (const q of g) for (const ch of q.t) { const { f, bold } = faceName(q.r), a = naturalAdvance(f.face, bold, ch); const t = toks[i].find(z => z.ch === ch && z.r === q.r); if (bold && /[A-Za-z0-9]/.test(ch) && !boldKnown(f.face)) unsure++; items.push({ ch, w: (t?.nat ?? (a != null ? a / 1000 * q.r.size : q.r.size)) + q.spc }); } if (joins[i]) items.push({ ch: ' ', w: (space ?? 0.3) * p.size }); });
    const bare = t => t.replace(/\s+/g, ''), want = toks.map(t => bare(t.map(z => z.ch).join('')));
    // [hwpx-cowork] 2026-12-30 그림 글에서 알아낸 Pretendard 굵게(otfmatch.js): Regular 만 TrueType 으로 깔린 PC(이 PC)의 PowerPoint 는 굵은체 파일 대신 보통체를 번지게 그려 글자마다 0.015em 넓다 — 두 폭 모두에서 줄이 지켜질 때만 이어 흐르게 둔다
    const wide = toks.some(t => t.some(z => z.c?.tag && faceName(z.r).bold && faceOf(z.r).face === 'Pretendard')) ? 0.015 * p.size : 0, opt = { width: x1 + slack - tx0, marL: cont - tx0, first: ls[0].x0 - tx0, word };
    if (unsure < 3 && flowsAs(items, want, opt) && (!wide || flowsAs(items.map(t => ({ ...t, w: t.w + wide })), want, opt))) { ctx.stats.flowed = (ctx.stats.flowed || 0) + 1; put(algn, gs.map((g, i) => g.map(q => runXml({ ...q.r, fixed: q.spc }, q.t)).join('') + (joins[i] ? runXml({ ...toks[i].at(-1).r, fixed: 0 }, ' ') : '')).join(''), 'square', slack, word); return; }
    put(algn === 'just' ? 'l' : algn, toks.map((t, i) => toksXml(t) + (i < toks.length - 1 ? breakXml(t.at(-1).r) : '')).join(''), 'none', 0, word);
  };

  // ----- 도형·그림 -----
  const shape = (b, prst, { fill, alpha = 1, stroke, lw, dash, av = '', name = '도형', custom = '' }) => {
    ctx.stats.shapes++;
    out.push(`<p:sp>${nv('Sp', name, '<p:cNvSpPr/>')}<p:spPr>${xfrm(b)}${custom || geom(prst, av)}${fillOf(fill, alpha)}${lnOf(stroke, lw, { dash, alpha })}</p:spPr></p:sp>`);
  };
  const lineSp = (x0, y0, x1, y1, { color: c, lw, dash, alpha = 1 }) => {
    ctx.stats.shapes++;
    const b = { x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) };
    out.push(`<p:cxnSp>${nv('CxnSp', '선', '<p:cNvCxnSpPr/>')}<p:spPr>${xfrm(b, { flipH: x1 < x0, flipV: y1 < y0 })}${geom('line')}${lnOf(c, lw, { dash, alpha })}</p:spPr></p:cxnSp>`);
  };
  const pic = (b, media, name = '그림') => {
    ctx.stats.pictures++;
    out.push(`<p:pic>${nv('Pic', name, '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>')}<p:blipFill><a:blip r:embed="${rid(media)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(b)}${geom('rect')}</p:spPr></p:pic>`);
  };
  const inkPad = paths => Math.ceil(Math.max(0, ...paths.map(p => (p.stroke ? (p.lw || 0) / 2 : 0))));
  const wideLine = (l, q) => { const m = 0.12 * Math.min(q.x1 - q.x0, q.y1 - q.y0); return l.some(p => p.stroke && (p.lw || 0) > m) && layerRuns(l, q).some(r => r.layer); };
  // [hwpx-cowork] 2026-12-30 도안 → 화소(투명도를 곱한 RGBA). 층이 드는 토막이 많으면 토막마다 제 자리만 그려 차례로 합친다(시험 문서 태양풍 한 장: 층 54개에 4초 → 자리만큼만)
  async function rasterArt(paths, b, wide, sparse = false) {
    const Resvg = await resvgClass(), draw = (l, q, w) => {
      // 그림에 견주어 아주 굵은 선은 넉넉한 자리에 그려 가운데만 떼어 낸다 — 층이 겹치면 그림 밖으로 뻗은 굵기 때문에 선이 통째로 잘린다(vector.js nearBy)
      const k = w / (q.x1 - q.x0), m = wideLine(l, q) ? Math.ceil(2.5 * k * Math.max(...l.map(p => (p.stroke ? p.lw || 0 : 0)))) : 0, P = m && (w + 2 * m) * ((q.y1 - q.y0) * k + 2 * m) < 5e7 ? m : 0, r = new Resvg(artSvg(l, P ? { x0: q.x0 - P / k, y0: q.y0 - P / k, x1: q.x1 + P / k, y1: q.y1 + P / k } : q, '', { group: true }), { fitTo: { mode: 'width', value: Math.max(1, w + 2 * P) }, shapeRendering: 2 }), g = r.render(), o = { w: g.width, h: g.height, px: g.pixels }; g.free(); r.free(); if (!P) return o;
      const cw = o.w - 2 * P, ch = Math.max(1, Math.min(o.h - 2 * P, Math.ceil((q.y1 - q.y0) * k - 0.01))), px = new Uint8Array(cw * ch * 4); for (let y = 0; y < ch; y++) px.set(o.px.subarray(((y + P) * o.w + P) * 4, ((y + P) * o.w + P + cw) * 4), y * cw * 4); return { w: cw, h: ch, px };
    };
    const W = Math.max(2, R(wide)), k = W / (b.x1 - b.x0), H = Math.max(1, R((b.y1 - b.y0) * k)), runs = layerRuns(paths, b); if (runs.filter(q => q.layer).length < 4) return draw(paths, b, W);
    // 층의 넓이를 다 더해 6천만 화소를 넘으면 그만큼 성기게(35% 까지) — 큰 층 200개짜리 한 장이 1분을 넘지 않게
    const area = runs.reduce((n, q) => { const u = q.paths.reduce((o, p) => [Math.min(o[0], p.box.x0), Math.min(o[1], p.box.y0), Math.max(o[2], p.box.x1), Math.max(o[3], p.box.y1)], [Infinity, Infinity, -Infinity, -Infinity]), c = q.paths[0].clip, x = Math.min(u[2], b.x1, c?.x1 ?? Infinity) - Math.max(u[0], b.x0, c?.x0 ?? -Infinity), y = Math.min(u[3], b.y1, c?.y1 ?? Infinity) - Math.max(u[1], b.y0, c?.y0 ?? -Infinity); return n + Math.max(0, x) * Math.max(0, y); }, 0) * k * k, thin = Math.max(0.35, Math.sqrt(6e7 / Math.max(1, area))); if (thin < 1 && !sparse) return rasterArt(paths, b, wide * thin, true);
    const out = new Uint8ClampedArray(W * H * 4);
    for (const run of runs) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of run.paths) { const pad = p.stroke ? (p.lw || 0) : 0, c = p.clip; x0 = Math.min(x0, Math.max(p.box.x0 - pad, c ? c.x0 : -Infinity)); y0 = Math.min(y0, Math.max(p.box.y0 - pad, c ? c.y0 : -Infinity)); x1 = Math.max(x1, Math.min(p.box.x1 + pad, c ? c.x1 : Infinity)); y1 = Math.max(y1, Math.min(p.box.y1 + pad, c ? c.y1 : Infinity)); }
      const X0 = Math.max(0, Math.floor((x0 - b.x0) * k) - 1), Y0 = Math.max(0, Math.floor((y0 - b.y0) * k) - 1), X1 = Math.min(W, Math.ceil((x1 - b.x0) * k) + 1), Y1 = Math.min(H, Math.ceil((y1 - b.y0) * k) + 1); if (X1 <= X0 || Y1 <= Y0) continue;
      const g = draw(run.paths, { x0: b.x0 + X0 / k, y0: b.y0 + Y0 / k, x1: b.x0 + X1 / k, y1: b.y0 + Y1 / k }, X1 - X0), w = Math.min(g.w, W - X0), h = Math.min(g.h, H - Y0);
      for (let y = 0; y < h; y++) for (let x = 0, s = y * g.w * 4, d = ((y + Y0) * W + X0) * 4; x < w; x++, s += 4, d += 4) { const a = g.px[s + 3]; if (!a) continue; if (a === 255 || !out[d + 3]) { out[d] = g.px[s]; out[d + 1] = g.px[s + 1]; out[d + 2] = g.px[s + 2]; out[d + 3] = a; } else { const q = 1 - a / 255; out[d] = g.px[s] + out[d] * q; out[d + 1] = g.px[s + 1] + out[d + 1] * q; out[d + 2] = g.px[s + 2] + out[d + 2] * q; out[d + 3] = a + out[d + 3] * q; } }
    }
    return { w: W, h: H, px: out };
  }
  /** 겹침 지우기(knockout) 묶음: 자리마다 맨 위 도형 하나만 보인다 — 도형 번호를 색으로 그려 한 번에 읽는다. 쌓아 그리면 100겹의 옅은 그림자가 검게 된다(시험 문서 8 Keys) */
  async function knockout(paths, b, wide) {
    const l = [...paths].sort((p, q) => p.z - q.z), Resvg = await resvgClass(), id = i => '#' + (i + 1).toString(16).padStart(6, '0'), svg = artSvg(l.map((p, i) => ({ ...p, fill: id(i), alpha: 1, fades: null })), b, '', { group: true }).replaceAll('<path ', '<path shape-rendering="crispEdges" '), r = new Resvg(svg, { fitTo: { mode: 'width', value: Math.max(2, R(wide)) }, shapeRendering: 1 }), g = r.render(), px = g.pixels, d = new Uint8ClampedArray(px.length), c = l.map(p => [1, 3, 5].map(i => parseInt(p.fill.slice(i, i + 2), 16)).concat(p.fades.reduce((a, g) => a * g.a, p.alpha ?? 1)));   // 이 도형이 든 묶음의 투명도를 모두(바깥 묶음·안쪽 묶음)
    for (let i = 0; i < px.length; i += 4) { if (px[i + 3] !== 255) continue; const v = c[(px[i] << 16 | px[i + 1] << 8 | px[i + 2]) - 1]; if (v) { const a = v[3]; d[i] = v[0] * a; d[i + 1] = v[1] * a; d[i + 2] = v[2] * a; d[i + 3] = 255 * a; } }
    const o = { w: g.width, h: g.height, px: d }; g.free(); r.free(); return o;
  }
  async function art(f) {
    const paths = [];
    for (const d of f.items) { if (d.kind === 'art') paths.push(d.path); else if (d.src && !paths.includes(d.src)) paths.push(d.src); }
    let b = { x0: f.x0, y0: f.y0, x1: f.x1, y1: f.y1 };
    const pad = inkPad(paths);
    b = { x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad };
    if (f.cut) b = { x0: Math.max(f.cut.x0, b.x0), y0: Math.max(f.cut.y0, b.y0), x1: Math.min(f.cut.x1, b.x1), y1: Math.min(f.cut.y1, b.y1) };
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (!paths.length || w < 10 || h < 10) return;
    // 그림 캐시의 열쇠는 그릴 SVG 글 그대로 — 낱낱이 적던 때는 무늬의 모양·상자·간격, 곡선의 조절점, 점선, 짝홀, 오림의 모양이 빠져 다른 도안이 같은 그림이 되었다. 가림(veils)은 SVG 에 그림이 통째로 들어가므로 번호와 자리로
    const veiled = paths.some(p => p.veils), svg = artSvg(veiled ? paths.map(p => (p.veils ? { ...p, veils: null } : p)) : paths, b, '', { group: true }), fs = (paths[0].fades || []).filter(g => paths.every(p => p.fades?.includes(g))), mg = fs.find(g => g.mix), kg = fs.find(g => g.ko);
    const key = crypto.createHash('sha1').update(svg).update(JSON.stringify([mg?.mix || 0, !!kg, veiled ? [R(b.x0), R(b.y0), paths.map(p => (p.veils || []).map(v => (v.no ||= ++ctx.veilNo)))] : 0])).digest('hex');
    let media = ctx.artCache.get(key);
    if (!media) {
      try {
        const wide = Math.min(2400, Math.max(8, w / 100 * 4)), vs = paths[0].veils, whole = mg || kg, flatAll = vs && paths.every(p => p.veils === vs) && vs.every(flatVeil);
        if (!whole && !flatAll && layerRuns(paths, b).filter(q => q.layer).length < 4 && !wideLine(paths, b)) media = pkg.media((await svgToPng(veiled ? artSvg(paths, b, '', { group: true }) : svg, wide)).png);   // 보통 도안(층이 거의 없다)
        else {
          // 모두 같은 그림 가림이면 도안을 먼저 그리고 화소로 가린다. 한 섞기 묶음이면 다 그린 뒤 한꺼번에 바꾼다
          const g = kg ? await knockout(paths, b, wide) : await rasterArt(flatAll ? paths.map(p => ({ ...p, veils: null })) : paths, b, wide), px = g.px, m = flatAll ? await veilAlpha(vs, b, g.w, g.h) : null, d = new Uint8ClampedArray(px.length);
          for (let i = 0; i < d.length; i += 4) { const a = px[i + 3]; if (!a) continue; d[i] = px[i] * 255 / a; d[i + 1] = px[i + 1] * 255 / a; d[i + 2] = px[i + 2] * 255 / a; d[i + 3] = m ? R(a * m[i >> 2] / 255) : a; }   // resvg 의 화소는 투명도를 곱한 값이다
          if (mg) mixPixels(d, mg.mix);
          media = pkg.media(encodePng(d, g.w, g.h));
        }
      } catch { ctx.stats.artFailed++; return; }
      ctx.artCache.set(key, media);
    }
    pic(b, media, '도안');
  }
  async function float(f) {
    const w = f.x1 - f.x0, h = f.y1 - f.y0;
    if (f.kind === 'rect') {
      if (w < 1 && h < 1) return;
      const rad = f.radius || f.ring || 0, r = rad ? Math.min(0.5, rad / Math.max(1, Math.min(w, h))) : 0;
      // [hwpx-cowork] 2026-12-30 종이 끝에서 잘린 둥근 상자(왼쪽 끝에 붙은 장 번호 탭)는 잘린 상자에 둥근 모서리를 새로 주지 않고, 온전한 모양을 잘라 낸 다각형으로
      if (rad && (f.whole || f.sq)) {
        const q = f.whole || f, sq = f.sq || [], m = Math.min(rad, (q.x1 - q.x0) / 2, (q.y1 - q.y0) / 2), pts = [];
        for (const [cx, cy, a0, n] of [[q.x0 + m, q.y0 + m, 180, 0], [q.x1 - m, q.y0 + m, 270, 1], [q.x1 - m, q.y1 - m, 0, 2], [q.x0 + m, q.y1 - m, 90, 3]]) for (let i = 0; i <= 12; i++) { const a = (a0 + 7.5 * i) * Math.PI / 180, p = sq[n] ? [n === 1 || n === 2 ? f.x1 : f.x0, n > 1 ? f.y1 : f.y0] : [Math.min(f.x1, Math.max(f.x0, cx + m * Math.cos(a))), Math.min(f.y1, Math.max(f.y0, cy + m * Math.sin(a)))], l = pts.at(-1); if (!l || Math.hypot(p[0] - l[0], p[1] - l[1]) > 1) pts.push(p); }
        await float({ ...f, kind: 'polygon', pts, whole: null, sq: null }); if (f.text) lineBoxes(f.text); return;
      }
      shape(f, r > 0.01 ? 'roundRect' : 'rect', { fill: f.fill, alpha: f.alpha ?? 1, stroke: f.stroke, lw: f.lw, dash: f.dash, av: r > 0.01 ? `<a:gd name="adj" fmla="val ${R(r * 100000)}"/>` : '', name: '상자' });
      if (f.text) lineBoxes(f.text);
      return;
    }
    if (f.kind === 'line') {
      if (f.double) {
        const d = f.sep / 2, hz = Math.abs(f.y1 - f.y0) < Math.abs(f.x1 - f.x0);
        for (const q of [-d, d]) lineSp(f.x0 + (hz ? 0 : q), f.y0 + (hz ? q : 0), f.x1 + (hz ? 0 : q), f.y1 + (hz ? q : 0), { color: f.color, lw: f.lw0, alpha: f.alpha ?? f.src?.alpha ?? 1 });
      } else lineSp(f.x0, f.y0, f.x1, f.y1, { color: f.color, lw: f.lw, dash: f.dash, alpha: f.alpha ?? f.src?.alpha ?? 1 });
      return;
    }
    if (f.kind === 'ellipse') { shape(f, 'ellipse', { fill: f.fill, alpha: f.alpha ?? f.src?.alpha ?? 1, stroke: f.stroke, lw: f.lw, dash: f.stroke ? f.src?.dash : null, name: '원' }); return; }
    if (f.kind === 'polygon' && f.pts?.length >= 3) {
      const W = Math.max(1, S(w)), H = Math.max(1, S(h)), P = q => `<a:pt x="${S(q[0] - f.x0)}" y="${S(q[1] - f.y0)}"/>`;
      const custom = `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${W}" h="${H}"><a:moveTo>${P(f.pts[0])}</a:moveTo>${f.pts.slice(1).map(q => `<a:lnTo>${P(q)}</a:lnTo>`).join('')}<a:close/></a:path></a:pathLst></a:custGeom>`;
      shape(f, '', { fill: f.fill, alpha: f.alpha ?? f.src?.alpha ?? 1, stroke: f.stroke, lw: f.lw, custom, name: '다각형' });
      return;
    }
    if (f.kind === 'art' || ((f.kind === 'ellipse' || f.kind === 'polygon') && f.src)) { await art(f.kind === 'art' ? f : { ...f, kind: 'art', items: [f] }); return; }
    if (f.kind === 'image') { const r = f.image?.bin; if (r) pic(r.box, r.bin); return; }
    if (f.kind === 'chart') {
      // 그래프는 낱 개체 그대로(선·상자·글상자) — PPTX 에서는 낱낱이 고칠 수 있는 편이 낫다
      for (const o of [...(f.fallback || f.items || [])].sort((a, b) => (a.z ?? 0) - (b.z ?? 0))) await float(o);
      return;
    }
    if (f.kind === 'textbox') { lineBoxes(f.line); return; }
    if (f.kind === 'textart') {
      const r = f.rot, dir = r.dir || [1, 0];
      const deg = ((Math.atan2(dir[1], dir[0]) * 180 / Math.PI) % 360 + 360) % 360;
      const len = Math.max(10, (r.end ?? 0) - (r.start ?? 0) || Math.max(w, h)), L = R(LINE * r.size);
      const cx = (f.x0 + f.x1) / 2, cy = (f.y0 + f.y1) / 2;
      // [hwpx-cowork] 2026-12-30 돌린 글도 대신하는 글꼴이 넓으면 자간과 크기를 줄여 원본 길이에 맞춘다(손글씨 압축체 'STOP VIOLENCE' 가 서로 겹쳤다)
      const rf = faceOf(r), lf = latinFace(r.font), cs = [...String(r.text || '')]; let nat = 0; for (const ch of cs) { const a = !rf.known && !/[\u1100-\uffff]/.test(ch) ? latinAdvance(lf, rf.bold || r.bold, ch) : naturalAdvance(rf.face, rf.bold || r.bold, ch); if (a == null) { nat = 0; break; } nat += a * (!rf.known && lf === 'Arial Narrow' ? 0.82 : 1) / 1000 * r.size; }
      const thin = cs.length < 3 ? ctx.narrow?.get(r.font) : 0, span = (r.end ?? 0) - (r.start ?? 0), sq = thin ? Math.max(0.55, Math.min(1, thin + 0.03)) : nat > 0 && span > 0 && nat > 1.06 * span ? Math.max(0.55, span / nat + 0.03) : 1,   // 휘어 놓은 글(글자마다 하나)은 글꼴 전체의 좁은 비율로 — 'I' 만 크게 남지 않게
        fx = nat > 0 && span > 0 && nat > 1.06 * span && cs.length > 1 ? Math.max(-0.12 * r.size * sq, (span - nat * sq) / cs.length) : null;
      const b = { x0: cx - len / 2, y0: cy - L / 2, x1: cx + len / 2, y1: cy + L / 2 };
      textSp(b, `<a:p>${pPr({ algn: 'ctr', line: L })}${runXml({ font: r.font, size: r.size * sq, color: r.color, bold: r.bold, alpha: r.alpha ?? 1, ...(fx != null ? { fixed: fx } : {}) }, r.text)}</a:p>`, { rot: R(deg * 60000), name: '돌린 글' });
    }
  }

  // ----- 표 -----
  function table(t) {
    ctx.stats.tables++; ctx.stats.cells += t.cells.length;
    const cols = t.xs.length - 1, rows = t.ys.length - 1;
    const at = new Map(), cover = new Map();
    for (const c of t.cells) {
      at.set(c.r + ',' + c.c, c);
      for (let r = c.r; r < c.r + c.rs; r++) for (let q = c.c; q < c.c + c.cs; q++) if (r !== c.r || q !== c.c) cover.set(r + ',' + q, c);
    }
    const border = (ln, tag) => (ln && ln.lw > 0 ? lnOf(ln.color, ln.lw, { dash: ln.dash, alpha: ln.alpha ?? ln.src?.alpha ?? 1, tag: 'a:' + tag, cmpd: ln.double ? 'dbl' : 'sng' }) : lnOf(null, 0, { tag: 'a:' + tag }));
    const cellXml = c => {
      const B = c.borders || {}, ps = c.paras || [], H = c.y1 - c.y0;
      let body = '', anchor = 'ctr', marT = 0;
      if (ps.length) {
        const lines = ps.flatMap(p => p.lines), size0 = ps[0].size || lines[0].size;
        const natural = p => (p.lines.length > 1 ? p.lines[1].y - p.lines[0].y : R(LINE * (p.size || p.lines[0].size)));
        const x0 = Math.min(...lines.map(l => l.x0)), x1 = Math.max(...lines.map(l => l.x1)), tol = Math.max(120, 0.4 * size0);
        const dl = x0 - c.x0, dr = c.x1 - x1;
        // [hwpx-cowork] 2026-12-30 큰 글자는 허용폭이 14pt 나 된다 — 왼쪽 끝이 맞고(0.02em) 가운데가 그 세 배 넘게 비킨 줄들은 왼쪽 맞춤이다(표지 제목 두 줄의 둘째 줄이 5pt 오른쪽으로 갔다 — page.js 표 칸의 같은 규칙)
        const mids = lines.map(l => (l.x0 + l.x1) / 2), dx = Math.max(...lines.map(l => l.x0)) - x0, bar = 3 * dx + 36, flush = lines.length > 1 && dx <= 0.02 * Math.max(...lines.map(l => l.size)) + 12 && Math.max(...mids) - Math.min(...mids) > bar && Math.max(...mids.map(m => Math.abs(m - (c.x0 + c.x1) / 2))) > bar;
        const algn = !flush && Math.abs(dl - dr) <= tol && lines.every(l => Math.abs((l.x0 + l.x1) / 2 - (c.x0 + c.x1) / 2) <= tol) ? 'ctr' : dr < dl && lines.every(l => Math.abs(l.x1 - x1) <= tol) && !lines.every(l => Math.abs(l.x0 - x0) <= tol) ? 'r' : 'l';
        // 칸 안의 문단: 줄마다 조각 하나로 읽히는 문단은 문단 하나(줄 끝에 줄바꿈 — 칸 폭에 맞춰 다시 흐르면 행이 커진다), 나머지는 줄마다 문단
        const units = [];
        for (const p of ps) {
          const hx = p.head && p.bullet?.first ? p.bullet.first.x : null, whole = p.lines.length > 1 && joinable(p) && (algn !== 'l' || Math.max(...p.lines.slice(1).map(l => l.x0)) - Math.min(...p.lines.slice(1).map(l => l.x0)) < 0.1 * p.size) && p.lines.every(l => segToks(l, l.segs[0]));
          if (whole) units.push({ p, ls: p.lines, hx }); else p.lines.forEach((l, i) => units.push({ p, ls: [l], hx: i ? null : hx }));
        }
        // [hwpx-cowork] 2026-12-29 넘침은 먼저 자리를 지키며 푼다: ① 그대로 ② 마지막 줄의 아래쪽 남는 간격만 줄임 — 표의 맨 아래 행은 글자의 0.45 배까지 넘쳐도 그대로 둔다(행이 그만큼 커져 아래 변만 내려간다).
        //   그래도 넘칠 때만 모든 줄 간격을 줄인다. 예전엔 마지막 줄이 아래 변에 붙은 상자마다 안의 모든 줄이 2~5pt 씩 올라갔다(시험 문서 3·5·27쪽)
        const vp = units.map(u => vpara(u.ls)), room = 0.995 * P1(H), last = c.r + (c.rs || 1) >= rows, slack = last ? 0.45 * P1(size0) : 0.3, high = q => Math.max(0, q.top - P1(c.y0)) + q.H;
        let v = stack(vp), held = high(v) <= room; if (!held) { const w = stack(vp, { trim: true, room: room - Math.max(0, v.top - P1(c.y0)) }); if (high(w) <= room + slack && !w.squeezed) { v = w; held = true; } else v = stack(vp, { room }); }
        const over = held && Math.max(0, v.top - P1(c.y0)) + v.H > P1(H), free = over ? P1(H) - v.H + slack + 1 : P1(H) - v.H, want = v.top - P1(c.y0);
        // 글 덩이가 칸 가운데면 가운데 맞춤, 아니면 위쪽 자리를 고정 줄 간격의 빈 문단으로: PowerPoint 는 세로로 합친 칸의 위 여백만큼 그 칸의 '첫 행'을 키운다(가로의 첫 열과 같다) — 일곱 행을 합친 칸의
        //   위 여백 196pt 때문에 48pt 행이 198pt 가 되어 표가 150pt 길어졌다(시험 문서 61쪽, `ppt_table.py` 실측)
        if (v.squeezed) anchor = 't'; else if (over || (Math.abs(want - free / 2) >= 1.4 && free > 0)) { anchor = 't'; const m = Math.floor(Math.max(0, Math.min(want + 0.3, free))); if (m >= 1) body += `<a:p><a:pPr><a:lnSpc><a:spcPts val="${m * 100}"/></a:lnSpc><a:spcBef><a:spcPts val="0"/></a:spcBef><a:spcAft><a:spcPts val="0"/></a:spcAft><a:buNone/></a:pPr><a:endParaRPr lang="ko-KR" sz="100" dirty="0"/></a:p>`; }
        units.forEach((u, ui) => {
          const { p, ls } = u, l = ls[0]; let marL = 0, marR = 0, indent = 0, tabs = null, lead = '';
          // 글의 가로 자리는 칸 안 여백이 아니라 문단 여백으로(PowerPoint 는 병합 칸의 안 여백만큼 그 칸의 첫 열을 넓힌다 — 시험 문서 12쪽 표가 92pt 넓어져 슬라이드 밖으로 나갔다, `ppt_table.py` 실측)
          if (algn === 'l') {
            const rest = ls.length > 1 ? Math.min(...ls.slice(1).map(q => q.x0)) : l.x0, first = u.hx ?? l.x0;
            marL = Math.max(0, rest - c.x0); indent = R((Math.max(c.x0, first) - Math.max(c.x0, rest)) * k * 127);
            tabs = l.segs.length > 1 ? l.segs.slice(1).map(g => g.x0 - c.x0) : null;
            if (u.hx != null) {
              // [hwpx-cowork] 2026-12-30 대신하는 글꼴의 기호가 원본의 틈보다 넓으면(MS Gothic '▪' 반 칸 → 함초롬바탕 한 칸) 탭 자리를 이미 지나 글이 다음 기본 탭으로 밀리고 줄이 하나 더 접혔다(시험 문서 4·13쪽)
              //   → 탭 대신 기호 뒤 글자 사이를 줄여 글 시작을 맞춘다
              const hr = p.head.run, hf = faceOf(hr), hs = hr.size || l.size, a = naturalAdvance(symFace(hf.face, p.head.char), hf.bold, p.head.char), w = a / 1000 * hs, gap = l.x0 - u.hx;
              //   폭 표에 없는 기호는 PowerPoint 가 다른 글꼴로 그려 폭을 모른다 — 예전대로 탭(한 칸으로 어림했더니 시험 문서 10·15·16쪽의 '‣' 가 글에 덮였다)
              if (a == null || w + 0.05 * hs < gap) { tabs = [l.x0 - c.x0, ...(tabs || [])]; lead = runXml({ ...hr, x0: 0, x1: 0 }, p.head.char) + tabXml(l.segs[0].runs[0]); }
              else lead = runXml({ ...hr, fixed: Math.max(gap - w, -0.7 * hs) }, p.head.char);
            }
          } else { if (algn === 'r') marR = Math.max(0, c.x1 - x1); if (u.hx != null) lead = runXml({ ...p.head.run, x0: 0, x1: 0 }, p.head.char + ' '); }
          const runs = ls.map((q, i) => {
            // 칸을 꽉 채운 줄은 글자 사이를 조금 좁혀 칸 폭의 98.5% 안에 들게 한다(다시 접히면 행이 커진다)
            const avail = (c.x1 - c.x0) - (algn === 'l' ? Math.max(0, q.x0 - c.x0) : 0) - marR, lw = q.x1 - q.x0, tk = q.segs.map(g => segToks(q, g)), n = tk.every(Boolean) ? tk.reduce((a, t) => a + t.length, 0) : q.segs.reduce((a, g) => a + (g.runs || []).reduce((m, r) => m + [...(r.text || '')].length, 0), 0);
            const shrink = n > 1 && avail > 0 && lw > 0.985 * avail ? Math.min(0.06 * q.size, (lw - 0.985 * avail) / n) : 0; let t;
            if (tk.every(Boolean)) t = tk.map((z, j) => (j ? (tabs && q.segs.length > 1 ? tabXml(z[0].r) : runXml({ ...z[0].r, fixed: Math.max(0, q.segs[j].x0 - q.segs[j - 1].x1 - 0.3 * z[0].r.size) }, ' ')) : '') + toksXml(z, { shrink, end: j === tk.length - 1 })).join('');
            else { ctx.tight = shrink; t = lineRuns(q, tabs && q.segs.length > 1 ? '\t' : ' '); ctx.tight = 0; }
            return t + (i < ls.length - 1 ? breakXml(q.segs.at(-1).runs.at(-1)) : '');
          }).join('');
          body += `<a:p>${pPr({ algn, spec: v.list[ui], tabs, marL: S(marL), marR: S(marR), indent })}${lead}${runs}</a:p>`;
        });
      } else body = '<a:p><a:endParaRPr lang="ko-KR" sz="100" dirty="0"/></a:p>';
      const diag = (d, tag) => (d ? lnOf(d.color, d.lw, { tag: 'a:' + tag, cmpd: d.double ? 'dbl' : 'sng' }) : '');
      const span = `${c.cs > 1 ? ` gridSpan="${c.cs}"` : ''}${c.rs > 1 ? ` rowSpan="${c.rs}"` : ''}`;
      // 칸 바탕 그림(그림 띠를 칸으로 읽은 표 — page.js 의 image): 그림 채우기로
      const fill = c.image && !c.noFill ? `<a:blipFill><a:blip r:embed="${rid(c.image)}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>` : c.noFill ? '<a:noFill/>' : fillOf(c.fill, c.alpha ?? 1);
      return `<a:tc${span}><a:txBody><a:bodyPr/><a:lstStyle/>${body}</a:txBody><a:tcPr marL="0" marR="0" marT="${S(marT)}" marB="0" anchor="${anchor}">${border(B.l, 'lnL')}${border(B.r, 'lnR')}${border(B.t, 'lnT')}${border(B.b, 'lnB')}${diag(c.backSlash, 'lnTlToBr')}${diag(c.slash, 'lnBlToTr')}${fill}</a:tcPr></a:tc>`;
    };
    // 가려진 칸·빈 칸도 안 여백 0: PowerPoint 는 열을 칸의 좌우 안 여백(기본 0.1인치씩 = 14.4pt)보다 좁게 그리지 않는다 — 4~5pt 열이 든 표(시험 문서 12쪽, 열 11개)가
    //   40pt 넘게 넓어져 슬라이드 밖으로 나갔다(PowerPoint 실측)
    const empty = attr => `<a:tc${attr}><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR" sz="100" dirty="0"/></a:p></a:txBody><a:tcPr marL="0" marR="0" marT="0" marB="0"/></a:tc>`;
    let trs = '';
    for (let r = 0; r < rows; r++) {
      let tcs = '';
      for (let q = 0; q < cols; q++) {
        const c = at.get(r + ',' + q), o = cover.get(r + ',' + q);
        if (c) tcs += cellXml(c);
        else if (o) tcs += empty(`${r === o.r ? (o.rs > 1 ? ` rowSpan="${o.rs}"` : '') + ' hMerge="1"' : q === o.c ? (o.cs > 1 ? ` gridSpan="${o.cs}"` : '') + ' vMerge="1"' : ' hMerge="1" vMerge="1"'}`);
        else tcs += empty('');
      }
      trs += `<a:tr h="${Math.max(1, S(t.ys[r + 1] - t.ys[r]))}">${tcs}</a:tr>`;
    }
    const grid = t.xs.slice(1).map((v, i) => `<a:gridCol w="${Math.max(1, S(v - t.xs[i]))}"/>`).join('');
    out.push(`<p:graphicFrame>${nv('GraphicFrame', '표', '<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>')}${xfrm({ x0: t.xs[0], y0: t.ys[0], x1: t.xs.at(-1), y1: t.ys.at(-1) }, { tag: 'p' })}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid>${grid}</a:tblGrid>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
  }
  return { float, table, paraBox, lineBoxes, done: () => ({ body: out.join(''), medias }) };
}

const SLOT_NAMES = ['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user'];
const TYPE3 = f => /^(Type3|g_d\d+_f\d+)$/i.test(String(f).replace(/^[A-Z]{6}\+/, ''));   // index.js 와 같다
// 글 줄·칸 글의 그리기 차례(가장 먼저 그린 글자)
const lineZ = l => { let z = Infinity; for (const g of l.segs) for (const c of g.chars || []) if (c.z != null && c.z < z) z = c.z; return z === Infinity ? 9000 : z; };
const cellTextZ = c => { let z = Infinity; for (const p of c.paras || []) for (const l of p.lines) z = Math.min(z, lineZ(l)); return z === Infinity ? -Infinity : z; };
// 표의 그리기 차례 = 그 표를 이룬 선·채움 가운데 가장 먼저 그린 것
function tableZ(t) {
  if (t.z != null) return t.z;
  const zs = [];
  for (const c of t.cells) { for (const b of Object.values(c.borders || {})) if (b?.z != null) zs.push(b.z); for (const o of [c.owner, c.filler]) if (o?.z != null) zs.push(o.z); }
  return zs.length ? Math.min(...zs) : 0;
}

/**
 * PDF → PPTX.  opts: { pages?: [0부터 쪽 번호] }
 * 돌려줌 { bytes: Uint8Array, stats }
 */
export async function pdfToPptx(bytes, opts = {}) {
  const t0 = Date.now();
  const pdf = await openPdf(bytes, { otfNames: true });
  const pkg = new Pkg();
  const stats = { sourcePages: pdf.pages, pages: 0, tables: 0, cells: 0, shapes: 0, pictures: 0, textBoxes: 0, paragraphs: 0, artFailed: 0, imagesFailed: 0, designPages: 0, failedPages: 0, unknownFonts: new Set() };
  const ctx = { fonts: pdf.fonts, stats, artCache: new Map(), hancom: false, veilNo: 0, narrow: new Map(), info: false };
  const binCache = new Map(), outlineMemo = {}, raws = [];
  const want = opts.pages ? new Set(opts.pages) : null;
  let size = null, outlineMade = 0;
  const paddleOn = (opts.ocr === 'paddle' || opts.ocr === 'auto') && paddleAvailable();
  if (opts.ocr) stats.ocr = { requested: opts.ocr, available: paddleOn, rows: 0, read: 0, made: 0, left: 0, glyphs: 0, ms: 0 };
  setFontAliases(null);
  try {
    try { ctx.hancom = isHancomPdf(await pdf.meta()); } catch { ctx.hancom = false; }
    for (let i = 0; i < pdf.pages; i++) {
      if (want && !want.has(i)) continue;
      const scene = await pdf.page(i);
      for (const l of ['chars', 'paths', 'images']) if (scene[l].some(o => o.off)) scene[l] = scene[l].filter(o => !o.off);   // 꺼진 층은 그리지 않는다
      // 글자를 윤곽 경로로 그린 PDF 의 글자 되살리기(HWPX 변환과 같다 — 못 읽은 윤곽은 도안 그림으로 남는다)
      for (const l of [scene.chars, scene.paths, scene.images]) for (const o of l) if (o.alphaAll != null) o.alpha = o.alphaAll;   // 규격대로 센 투명도(scene.js pf·ps·pg)
      const chars0 = [...scene.chars], paths0 = [...scene.paths];
      try { const o = recoverOutlineText(scene, { outlineDoc: outlineMade >= 10, memo: outlineMemo, pics: false }), bad = undoOutline(scene, chars0, paths0); outlineMade += Math.max(0, (o.made || 0) - bad); } catch { /* 윤곽 그대로 */ }
      await readVeils(scene, stats);
      stats.coveredChars = (stats.coveredChars || 0) + dropCovered(scene);
      // 유니코드 표에 없는 글리프(U+FFFD)가 줄 앞에 있고 뒤에 빈칸이 오면 글머리 점이다(Quartz 가 만든 PDF 의 '•'), 그 밖의 것은 '�' 로 찍지 않는다
      if (scene.chars.some(c => c.c === '\ufffd')) scene.chars = scene.chars.flatMap((c, i, l) => { if (c.c !== '\ufffd') return [c]; const a = l[i - 1], b = l[i + 1], head = !a || Math.abs(a.y - c.y) > 0.3 * c.size || a.x > c.x || c.x - a.x - a.w > 2 * c.size; return head && b && (b.space || b.x - c.x - c.w > 0.15 * c.size) && c.w < 0.75 * c.size ? [{ ...c, c: '•' }] : []; });
      // 글자가 모두 윤곽인 쪽(글자 없는 한컴 PDF 발표 자료 등)은 PaddleOCR 로 읽는다 — opts.ocr 'paddle' = 늘, 'auto' = 글자가 거의 없는 쪽만, 그 밖 = 안 함
      if (paddleOn && (opts.ocr === 'paddle' || scene.chars.filter(c => String(c.c || '').trim()).length < 5)) {
        try {
          const o = await ocrOutlineText(scene, { recognize: paddleRecognize, Resvg: await resvgClass() });
          for (const q of ['rows', 'read', 'made', 'left', 'glyphs', 'ms']) stats.ocr[q] += o[q] || 0;
        } catch (e) { stats.ocr.error = String(e?.message || e).slice(0, 200); }
      }
      scene.paths = dropGlyphRims(scene.paths, scene.chars);
      // [hwpx-cowork] 2026-12-30 길이가 0 인 선은 끝 모양(둥근 점·네모 점)만 찍힌다. 점선의 양 끝에 하나씩 찍은 점 둘을 한 경로로 묶은 것(Illustrator)이 끝에서 끝까지 이은 실선이 되어 점선을 덮었다(인포그래픽 20개 가운데 7개)
      if (scene.paths.some(p => p.stroke && !p.fill && p.subs.length && p.subs.every(isDot))) {
        // 그 점선과 굵기·색이 같은 점만 버린다 — 점선 끝에 따로 찍은 큰 점(연대표의 끝점)은 남긴다
        const ends = new Map(), mine = (p, k) => (ends.get(k) || []).some(q => q.stroke === p.stroke && Math.abs(q.lw - p.lw) <= 0.1 * Math.max(q.lw, p.lw)); for (const p of scene.paths) if (p.dash && p.stroke) for (const s of p.subs) { if (s.segs.length) for (const q of [s.segs[0].a, s.segs.at(-1).b]) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const k = `${R(q[0] / 300) + i},${R(q[1] / 300) + j}`, l = ends.get(k); if (!l) ends.set(k, [p]); else if (!l.includes(p) && l.length < 50) l.push(p); } }
        scene.paths = scene.paths.filter(p => {
          if (!p.stroke || p.fill || !p.subs.length || !p.subs.every(isDot)) return true; if (!p.cap || !(p.lw > 0)) return false;
          const l = p.subs.map(s => s.segs[0].a).filter(q => !mine(p, `${R(q[0] / 300)},${R(q[1] / 300)}`)); if (!l.length) return false;
          const h = p.lw / 2; p.subs = l.map(q => dotSub(q, h, p.cap === 1)); p.box = { x0: Math.min(...l.map(q => q[0])) - h, y0: Math.min(...l.map(q => q[1])) - h, x1: Math.max(...l.map(q => q[0])) + h, y1: Math.max(...l.map(q => q[1])) + h }; p.fill = p.stroke; p.stroke = null; p.lw = 0; p.dash = null; return true;
        });
      }
      for (const p of scene.paths) {
        if (!p.clipSubs || !p.fill || p.stroke || p.grad || p.pattern || p.subs.length !== 1 || p.subs[0].segs.length > 5 || !p.subs[0].segs.every(g => g.t === 'L' && (Math.abs(g.a[0] - g.b[0]) < 2 || Math.abs(g.a[1] - g.b[1]) < 2))) continue;
        // [hwpx-cowork] 2026-12-30 네모를 칠하고 모양으로 오린 것은 그 모양을 칠한 것이다 — 오림을 보지 않아 물결무늬가 큰 네모가 되었다(시험 문서 8 Keys). 오림이 하나면 그 모양으로 바꾸고(둥근 상자·원이면 도형이 된다), 여럿이면 오린 그림으로
        const box = c => { const o = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }; for (const s of c.subs) for (const g of s.segs) for (const q of g.t === 'C' ? [g.a, g.b, g.c1, g.c2] : [g.a, g.b]) { o.x0 = Math.min(o.x0, q[0]); o.y0 = Math.min(o.y0, q[1]); o.x1 = Math.max(o.x1, q[0]); o.y1 = Math.max(o.y1, q[1]); } return o; };
        const l = p.clipSubs.filter(c => !layerRuns([{ ...p, clipOn: 1, clipSubs: [c], clip: null, veils: null, fades: null }], p.box).every(r => !r.cs)); if (!l.length) continue;
        const b = l.length === 1 ? box(l[0]) : null; if (b && b.x0 >= p.box.x0 - 5 && b.y0 >= p.box.y0 - 5 && b.x1 <= p.box.x1 + 5 && b.y1 <= p.box.y1 + 5) { p.subs = l[0].subs.map(s => ({ ...s, closed: true })); p.even = !!l[0].even; p.box = b; p.clipSubs = p.clipSubs.filter(c => c !== l[0]); if (!p.clipSubs.length) p.clipSubs = undefined; } else p.cutArt = 1;
      }
      const veiled = scene.paths.filter(p => p.veils || p.fades || p.cutArt); if (veiled.length) scene.paths = scene.paths.filter(p => !p.veils && !p.fades && !p.cutArt);
      const raw = rawPage(scene); { const odd = raw.boxes.filter(b => b.uneven && b.src?.subs.length === 1); if (odd.length) { raw.boxes = raw.boxes.filter(b => !odd.includes(b)); raw.arts.push(...odd.map(b => b.src)); } const drop = raw.shapes.filter(s => s.loose && s.src?.subs.length === 1); if (drop.length) { raw.shapes = raw.shapes.filter(s => !drop.includes(s)); raw.arts.push(...drop.map(s => s.src)); }
        const bent = new Set(raw.diags.filter(d => d.bent && d.src).map(d => d.src)); if (bent.size) { for (const q of ['diags', 'rules', 'boxes', 'shapes']) raw[q] = raw[q].filter(o => !bent.has(o.src)); raw.arts.push(...bent); } }
      if (veiled.length) { raw.arts.push(...veiled); stats.veiled = (stats.veiled || 0) + veiled.length; }
      stats.shadowChars = (stats.shadowChars || 0) + foldCopies(raw, { same: true });
      for (const im of raw.images) {
        try { im.bin = await imageBin(im, pkg, binCache); } catch { im.bin = null; }
        if (!im.bin && !im.empty) stats.imagesFailed++;
        delete im.get; delete im.getMask;
      }
      raw.images = raw.images.filter(im => im.bin);
      scene.release();
      raws.push(raw);
    }
    // [hwpx-cowork] 2026-12-30 숫자 몇 자만 든 글꼴은 폭이 모두 같아 PDF 가 고정폭이라고 적는다 — 이름도 고정폭이 아니고 폭도 0.6em 이 아니면 보통 글꼴로(시험 문서 의 큰 번호 1~8 이 타자체로 나왔다)
    for (const [name, info] of pdf.fonts) { if (!info.mono || /mono|cour|consol|code|typewr|fixed|굴림체|돋움체|바탕체/i.test(name)) continue; let w = 0, n = 0; for (const p of raws) for (const c of [...p.chars]) if (c.font === name && /[!-~]/.test(c.c) && c.size > 0) { w += c.w / c.size / ((c.hscale || 100) / 100); if (++n > 200) break; } if (n && Math.abs(w / n - 0.6) > 0.015) info.mono = false; }
    // 이름으로 알 수 없는 글꼴(cairo 'CairoFont-1-1' 등)의 글꼴·굵기를 같은 문서의 이름 있는 글꼴과 글자 윤곽을 견줘 정한다(HWPX 변환과 같다 — docfonts.js)
    try {
      const resolve = name => resolveFont(name, pdf.fonts.get(name) || {});
      if (raws.some(p => (p.chars || []).some(c => c.g != null && !c.outline && /[가-힣]/.test(c.c || '') && !TYPE3(c.font) && !resolve(c.font).known))) {
        const al = await learnFontAliases(raws, await openGlyphs(bytes), resolve, TYPE3, {});
        if (al.size) { setFontAliases(al); stats.fontAliases = Object.fromEntries([...al].map(([q, v]) => [q.replace(/^[A-Z]{6}\+/, ''), `${v.face}${v.bold ? ' 굵게' : ''}`])); }
      }
    } catch (e) { stats.fontAliasError = String(e?.message || e).slice(0, 200); }
    // 대체 글꼴 폭 비(글꼴·언어 칸마다 값 하나 — fontfit.js). 한/글 PDF 의 아는 글꼴은 같은 글꼴이라 재지 않는다(HWPX 변환과 같다)
    try { ctx.fit = fontFit(raws, name => { const f = resolveFont(name, pdf.fonts.get(name) || {}); return ctx.hancom && f.known ? null : f.face; }, {}); stats.fontFit = ctx.fit.report.length; } catch { ctx.fit = null; }
    { const by = new Map(); for (const p of raws) for (const c of p.chars) { if (!/[A-Za-z0-9]/.test(c.c) || !(c.w > 0) || !(c.size > 0)) continue; const v = by.get(c.font) || [0, 0, 0]; if (v[2] > 400) continue; const f = resolveFont(c.font, pdf.fonts.get(c.font) || {}), a = latinAdvance('Arial', f.bold, c.c); if (a) { v[0] += c.w / c.size / ((c.hscale || 100) / 100) * 1000; v[1] += a; v[2]++; by.set(c.font, v); } }
      for (const [q, [w, a, n]] of by) if (n >= 8 && w / a < 0.9) ctx.narrow.set(q, w / a); }
    // [hwpx-cowork] 2026-12-29 쪽마다 되풀이되는 머리 선·옆 탭의 선·상자는 표 해석에 넣지 않고 그린 그대로 둘 수 있게 갈라 둔다(HWPX 변환의 쪽 꾸밈 가르기와 같은 판정, 쓰는 쪽은 아래 web) — 쪽마다 따로 읽으면 머리 선과 옆 세로선이
    //   본문의 상자들을 이어 쪽 전체가 19×26 표 하나가 되었다(사업계획서 2·6·8쪽: 제목이 10px 내려가고 머리 선·세로 막대가 사라졌다). 글과 그림은 제자리에 남긴다
    if (opts.furniture !== false && process.env.PDF2_PPTX_FURN !== '0') {
      const groups = new Map();
      for (const raw of raws) { if (isDesignPage(raw) || cardLike(raw)) continue; const q = Math.round(raw.width / 100) + 'x' + Math.round(raw.height / 100); if (!groups.has(q)) groups.set(q, []); groups.get(q).push(raw); }
      for (const g of groups.values()) {
        if (g.length < 3) continue;
        const KEEP = ['rules', 'boxes', 'diags', 'hatches', 'shapes', 'arts', 'images', 'rot'], keep = g.map(p => Object.fromEntries(KEEP.map(q => [q, p[q]])));
        try { splitFurniture(g, g.map(p => buildLines(p.chars)), { drawOrder: ctx.hancom, own: new Set() }); } catch (e) { stats.furnError = String(e?.message || e).slice(0, 200); }
        g.forEach((p, i) => {
          const left = { rules: p.rules, boxes: p.boxes }; Object.assign(p, keep[i]);
          p.plain = left; p.deco = (p.furn || []).filter(e => e.kind === 'rules' || e.kind === 'boxes').map(e => (e.kind === 'rules' ? { kind: 'line', ...e.o } : { kind: 'rect', ...e.o }));
          delete p.furn; delete p.textLines; delete p.bgSegs;
        });
      }
    }
    for (const raw of raws) {
      // [hwpx-cowork] 2026-12-30 PowerPoint 의 슬라이드는 한 변이 56인치(4,032pt)까지다 — 넘는 쪽(1,440 × 4,126pt)은 줄여 담는다. 예전엔 크기만 잘라 아래가 슬라이드 밖으로 나갔다
      if (!size) { const q = Math.min(1, 403200 / Math.max(raw.width, raw.height)); size = { w: raw.width * q, h: raw.height * q }; }
      ctx.info = false;
      // 크기가 다른 쪽은 첫 쪽 크기 슬라이드 안에 비율 그대로 맞춰 가운데에(PPTX 는 슬라이드 크기가 하나다)
      const k = Math.min(size.w / raw.width, size.h / raw.height);
      const w = slideWriter(pkg, ctx, { k, ox: (size.w - raw.width * k) / 2, oy: (size.h - raw.height * k) / 2 });
      let s = null;
      try {
        // 가로로 긴 쪽(발표 자료 꼴)과 바탕이 종이를 덮는 쪽은 디자인 쪽 해석으로: 도형은 그린 차례 그대로 도형, 칸이 고르게 찬 것만 표.
        //   보통 해석은 맞닿은 상자·선을 표 하나로 묶는다 — 시험 문서 첫 장이 2열 표가 되어 구분선이 사라지고 어두운 판이 칸으로 갈렸다.
        if (isDesignPage(raw) || cardLike(raw)) { ctx.info = raw.width > raw.height * 2.2;   /* 접지 리플릿(대학도서관 통계 2,041 × 454pt) — 보통 슬라이드에는 걸지 않는다(발표자료 글이 작아졌다) */ s = await designStructure(raw, { flowText: true, splitPaper: true, strict: true }); stats.designPages++; } else {
          s = structure(rawCopy(raw));
          // 되풀이되는 머리 선·옆 탭이 본문의 상자들을 엮었나: 꾸밈을 뗀 해석과 견줘 표가 줄지 않으면서 가장 큰 표가 30% 넘게 작아지거나(엮인 것이 풀렸다) 표가 늘 때만 그 해석을 쓴다. 엮인 표는 쪽 대부분을 덮는다(실측 73%) — 쪽 넓이의 40% 를 넘지 않는 표는 그대로 둔다.
          //   늘 떼면 한 쪽에 슬라이드 두 장을 놓은 자료집에서 되풀이되는 틀과 함께 안의 표까지 풀린다(표 181개 → 44개)
          if (raw.deco?.length && s.tables.length) {
            const big = q => Math.max(0, ...q.tables.map(t => (t.x1 - t.x0) * (t.y1 - t.y0))), hold = raw.deco.some(o => s.tables.some(t => o.x0 >= t.x0 - 100 && o.x1 <= t.x1 + 100 && o.y0 >= t.y0 - 100 && o.y1 <= t.y1 + 100));
            const q = hold && big(s) > 0.4 * raw.width * raw.height ? structure({ ...rawCopy(raw), ...raw.plain }) : null;
            if (q && q.tables.length >= s.tables.length && (q.tables.length > s.tables.length || big(q) < 0.7 * big(s))) { s = q; s.floats = [...s.floats, ...raw.deco]; stats.deco = (stats.deco || 0) + raw.deco.length; }
          }
          if (process.env.PDF2_PPTX_INFO !== '0' && isInfographic(raw, s)) { ctx.info = true; stats.infoPages = (stats.infoPages || 0) + 1; s = await designStructure(rawCopy(raw), { flowText: true, splitPaper: true, strict: true }); stats.designPages++; } else if (paperTable(s, raw.width, raw.height)) { s = await designStructure(rawCopy(raw), { flowText: false, splitPaper: true, strict: true }); stats.designPages++; }
        }
      } catch (e) {
        try { s = await designStructure(raw, { flowText: false, splitPaper: true, strict: true }); stats.designPages++; } catch { s = null; stats.failedPages++; stats.lastError = String(e?.message || e).slice(0, 200); }
      }
      if (s) {
        // 그리기 차례: 도형·그림·표는 PDF 가 그린 차례대로, 글은 그 위에(글끼리도 그린 차례대로 — 그림자처럼 겹쳐 찍은 글은 맨 나중 것이 위)
        const text = [], draw = [];
        for (const f of s.floats) ((f.kind === 'textbox' && !f.decor) || f.kind === 'textart' ? text : draw).push({ z: f.rank ?? f.z ?? 0, f });
        const tz = new Map(s.tables.map(t => [t, tableZ(t)]));
        // 표 칸의 글보다 먼저 그린 개체(칸 글 밑에 깔린 띠·그림)는 표 뒤에 두면 그 글을 덮는다 → 표 앞에 그린다. 그 개체가 덮는 칸에 채움이 있으면
        //   채움이 개체를 가리므로, 그 칸의 채움은 사각형으로 꺼내 개체보다 먼저 그리고 칸은 비운다(따로저장 문제.pdf: 띠 그림 위 '프로그램 n' 글이 사라졌다)
        const hit = (f, c) => Math.min(f.x1, c.x1) - Math.max(f.x0, c.x0) > 0.3 * Math.min(f.x1 - f.x0, c.x1 - c.x0) && Math.min(f.y1, c.y1) - Math.max(f.y0, c.y0) > 0.3 * Math.min(f.y1 - f.y0, c.y1 - c.y0);
        for (const d of draw) {
          const f = d.f; if (!(f.x1 > f.x0) || !(f.y1 > f.y0)) continue;
          for (const t of s.tables) {
            const under = t.cells.filter(c => hit(f, c) && cellTextZ(c) > d.z);
            if (!under.length || d.z < tz.get(t) + 0.5) continue;   // 표의 바탕 상자·꺼낸 칸 채움은 그대로
            // 앞으로 옮기는 개체가 닿는 칸은 글이 없어도 채움을 꺼낸다 — 남겨 두면 그 채움이 옮긴 개체를 덮는다(시험 문서 13쪽: 회색 칸이 화면 그림을 가렸다)
            const touch = t.cells.filter(c => Math.min(f.x1, c.x1) - Math.max(f.x0, c.x0) > 50 && Math.min(f.y1, c.y1) - Math.max(f.y0, c.y0) > 50);
            // 그 채움이 개체보다 나중에 그려졌으면 개체 위에 남긴다(옮긴 개체와 같은 잣대의 차례) — 판 그림 위의 진한 표 머리·색 칸이 그림에 덮여 흰 제목이 보이지 않았다(시험 문서 9쪽)
            for (const c of touch) if ((c.fill && (c.alpha ?? 1) > 0.02) && !c.noFill) { const fz = (c.filler || c.owner)?.z; draw.push({ z: tz.get(t) + (fz != null ? 0.2 + 1e-7 * fz : 0.1), f: { kind: 'rect', x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, fill: c.fill, alpha: c.alpha ?? 1, stroke: null, lw: 0 } }); c.noFill = true; }
            d.z = Math.min(d.z, tz.get(t) + 0.2 + 1e-7 * d.z);
          }
        }
        //   [hwpx-cowork] 2026-12-30 표의 바탕 상자는 표와 같은 차례(정수)로 따로 남는다 — 예전엔 옮긴 그림을 그보다 앞(−0.5)에 두어 바탕 상자가 그림을 모두 덮었다(시험 문서 9쪽: 머리띠·판 그림). 차례: 바탕 상자(+0) < 꺼낸 칸 채움(+0.1) < 옮긴 개체(+0.2) < 표(+0.4)
        for (const t of s.tables) draw.push({ z: tz.get(t) + 0.4, t });
        draw.sort((a, b) => a.z - b.z);
        for (const d of draw) { if (d.t) w.table(d.t); else await w.float(d.f); }
        if (s.lines.length) {
          // '- 7 -' 꼴 쪽 번호는 앞 줄표가 글머리 기호가 아니다 — 떨어진 조각을 빈칸으로 이어 한 조각으로
          for (const l of s.lines) if (l.segs.length > 1 && l.segs.length < 4 && /^[-–—]\s*\d{1,4}\s*[-–—]$/.test(l.segs.map(g => g.text).join(' ').trim())) {
            const [a] = l.segs, gap = { ...a.runs[0], text: ' ' };
            l.segs = [{ ...a, x1: l.segs.at(-1).x1, text: l.segs.map(g => g.text.trim()).join(' '), runs: l.segs.flatMap((g, i) => (i ? [gap, ...g.runs] : g.runs)), chars: l.segs.flatMap(g => g.chars) }]; l.pageNo = true;
          }
          const ls = [...s.lines].sort((a, b) => a.y - b.y);
          let ps;
          try { ps = paragraphs(ls, Math.min(...ls.map(l => l.x0)), Math.max(...ls.map(l => l.x1)), { grid: ctx.hancom }); } catch { ps = ls.map(l => ({ lines: [l], size: l.size })); }
          // [hwpx-cowork] 2026-12-30 두 줄 사이에 다른 글상자가 끼어 있으면 한 문단이 아니다 — '1. 본 … 그대로 ⏎ 제공합니다. ⏎ 2. 제작자는 …' 에서 가운데 줄만 따로 떨어져 앞뒤가 38pt 줄 간격의 한 문단이 되어 줄이 넘쳤다(시험 문서 3쪽)
          const between = (a, b) => text.some(({ f }) => f && f.kind === 'textbox' && Math.min(f.x1, a.x1, b.x1) - Math.max(f.x0, a.x0, b.x0) > a.size && (f.y0 + f.y1) / 2 > a.y && (f.y0 + f.y1) / 2 < b.y - 0.6 * b.size);
          ps = ps.flatMap(p => { if (p.lines.length < 2 || !p.lines.some((l, i) => i && between(p.lines[i - 1], l))) return [p]; const q = []; p.lines.forEach((l, i) => { if (!i || between(p.lines[i - 1], l)) q.push({ lines: [l], size: l.size }); else q.at(-1).lines.push(l); }); return q; });
          for (const p of ps) text.push({ z: Math.min(...p.lines.map(lineZ)), p });
        }
        for (const d of text.sort((a, b) => a.z - b.z)) { if (d.p) w.paraBox(d.p); else await w.float(d.f); }
      }
      const done = w.done();
      pkg.slide(done.body, done.medias);
      stats.pages++;
    }
  } finally { try { await pdf.close?.(); } catch { /* 이미 닫힘 */ } setFontAliases(null); }
  if (!stats.pages) throw new Error('쪽이 없습니다');
  const EMU = v => Math.min(51206400, Math.max(914400, R(v * 127)));
  const built = await pkg.build(EMU(size.w), EMU(size.h));
  if (pdf.tagText?.spans || pdf.tagText?.error) stats.tagText = `조각 ${pdf.tagText.spans} 글자 ${pdf.tagText.made} 못 읽음 ${pdf.tagText.left}${pdf.tagText.error ? ' 오류 ' + pdf.tagText.error : ''}`;
  // 빠진 것이 있으면 서버가 경고로 알린다(server/pdf-pptx-worker.js 는 이 배열의 길이를 센다 — 예전엔 없어서 사진 41장이 빠져도 0 이었다)
  stats.warnings = [[stats.imagesFailed, '풀지 못한 그림'], [stats.artFailed, '그리지 못한 도안'], [stats.masksFailed, '읽지 못한 투명 가림'], [stats.failedPages, '해석하지 못한 쪽']].filter(([n]) => n > 0).map(([n, t]) => `${t} ${n}개`);
  stats.unknownFonts = [...stats.unknownFonts];
  stats.bins = pkg.mediaByHash.size;
  stats.ms = Date.now() - t0;
  return { bytes: built.bytes, stats };
}
// 한 번 해석한 쪽을 다른 해석에 다시 넘길 때(해석이 선·상자 목록을 고쳐 쓴다)
// [hwpx-cowork] 2026-12-30 발표 자료·카드뉴스 꼴의 쪽: 가로로 긴 쪽, 정사각형(1:1)·4:5 카드. 문서 용지(A4 0.71·레터 0.77)보다 넓적한 쪽은 모두 제자리 도형으로 푼다 —
//   정사각형을 보고서 쪽으로 풀어 본문 상자가 표가 되고 글이 행 높이만큼 밀렸다(카드뉴스)
const cardLike = raw => raw.width > 0.78 * raw.height;
const rawCopy = raw => ({ ...raw, chars: [...raw.chars], rules: [...raw.rules], boxes: [...raw.boxes], arts: [...raw.arts], images: [...raw.images], rot: [...raw.rot], diags: [...raw.diags], hatches: [...raw.hatches], shapes: [...raw.shapes] });
