// [hwpx-cowork] PDF → HWPX 새 엔진(2026-12-16 다시 설계) — 들머리.
// PDF 바이트 → 편집할 수 있는 HWPX. 순수 JS(pdf.js)로만 돈다: Rust·WASM 빌드가 필요 없다.
//   장면(scene.js) → 쪽 해석(page.js: 표·문단·그리기 개체) → 문서 조립(여기: 반복 배경 = 바탕쪽·머리말·꼬리말, 여백, 본문 흐름) → HWPX(hwpx.js)
// 본문은 떠 있는 글상자가 아니라 흐르는 문단이다. 문단 자리는 한/글 줄 규칙으로 정확히 맞춘다:
//   줄 위 = 기준선 − round(0.85 × 글자 크기), 다음 줄 위 = 이 줄 위 + 줄 간격, 다음 문단 위 = 마지막 줄 위 + 줄 간격 + 문단 아래 간격.
import { openPdf, openGlyphs } from './scene.js';
import { rawPage, isSpread, isSpreadDoc, splitSpread, structure, paragraphs, topOf, lineOf } from './page.js';
import { foldCopies } from './overprint.js';
import { isSlideDoc, isCardDoc, cardSheet, isPosterPage, rawCopy, isDesignDoc, isDesignPage, hasCover, paperTable, designStructure, boxOutside, boxAbove } from './design.js';   // [hwpx-cowork] 2026-12-28 디자인 쪽
import { resolveFont, setFontAliases } from './fonts.js';
import { learnFontAliases, outlineStyle } from './docfonts.js';
import { ocrImages } from './winocr.js';   // [hwpx-cowork] 2026-12-18 고침 AF-OCR: 윤곽으로 그린 한글 글자 줄 → Windows 내장 OCR   // [hwpx-cowork] 2026-12-18 고침 AF-굵기: 이름 없는 글꼴의 글꼴·굵기를 윤곽으로
import { fontFit, targetAdvance, slotOf, SLOTS } from './fontfit.js';
import { artSvg, washGroups } from './vector.js';
import { isHancomPdf, markDrawOrder } from './drawlayer.js';
import { vocabulary, spaceBetween, wrapEvidence, wrapEdges, wrapGuard, orphanMark, fitCondense } from './wrapjoin.js';
import { naturalAdvance } from './pptflow.js';
import { relLookup } from './text.js';   // [hwpx-cowork] 2026-12-18 relsz
import { recoverOutlineText, pathPolys } from './glyphtext.js';
import { ocrOutlineText } from './ocrrows.js';   // [hwpx-cowork] 2026-12-21 OCR 을 고른 변환: 윤곽 글자 줄 → PaddleOCR(paddleocr.js)
import { paddleAvailable, recognize as paddleRecognize } from './paddleocr.js';   // [hwpx-cowork] 2026-12-18 고침 AD-글자윤곽: 채운 윤곽으로 그린 글자 → 글자
// 반투명 채움 = 흰 바탕과 섞은 색(한/글 칸·도형 채움에는 투명도를 쓰지 않는다). 거의 안 보이는 채움(2% 아래)만 없는 것으로.
const tone = (fill, alpha = 1) => {
  if (!fill || alpha <= 0.02) return null;
  if (alpha >= 0.99 || !/^#[0-9A-Fa-f]{6}$/.test(fill)) return fill;
  const v = i => Math.round(255 - (255 - parseInt(fill.slice(i, i + 2), 16)) * alpha).toString(16).padStart(2, '0').toUpperCase();
  return '#' + v(1) + v(3) + v(5);
};
// 도안의 잉크가 경로 상자 밖으로 나가는 폭: 선 굵기의 반(선이 있는 경로만)
const tinted = c => !!c && !/^#F{6}$/i.test(c);   // 흰색이 아닌 바탕색
const inkPad = paths => Math.ceil(Math.max(0, ...paths.map(p => (p.stroke ? (p.lw || 0) / 2 : 0))));
import { toRgba, shrink, flip, crop, encodePng, encodeBmp, svgToPng, transpose, affineInto, resvgClass } from './png.js';
import * as X from './hwpx.js';
import crypto from 'node:crypto';

const R = Math.round;
const q = (v, s = 50) => R(v / s);

// ---------- 그림 ----------
const IMAGE_PX_PER_PT = 300 / 72, IMAGE_PX_PER_PT_BIG = 2.2, IMAGE_KEEP_PX = 1.5e6;
// 그림에서 도형(쪽 HU 경로) 밖의 화소를 투명하게 — 줄마다 경로와 만나는 자리로 안팎을 가른다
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
async function imageBin(im, doc, cache, stats = {}) {
  // 쪽에 놓인 크기(HU) 기준 300dpi(4.17px/pt)까지 원본 화소 그대로 — 다만 그림 한 장이 150만 화소를 넘으면 그 안으로 줄인다(예전 한도 2.2px/pt 아래로는 줄이지 않는다).
  // [hwpx-cowork] 2026-12-18 예전에는 모든 그림을 2.2px/pt(158dpi)로 줄여 도표 그림이 원본보다 흐렸다(시험 문서 52쪽 조직도: 원본 1394×575 = 208dpi → 1060×437).
  //   모든 그림을 300dpi 로 두면 사진이 많은 문서가 2~3배 커진다(시험 문서 21.7 → 64MB) — 큰 사진은 예전 한도 그대로 둔다
  // [hwpx-cowork] 2026-12-28 보이는 부분이 없는 그림(오림 밖)은 풀지 않는다. 여러 쪽이 함께 쓰는 그림을 같은 자리·같은 모습으로 놓으면 앞에서 만든 것을 쓴다
  const seen = { x0: Math.max(0, im.box.x0), y0: Math.max(0, im.box.y0), x1: im.box.x1, y1: im.box.y1 };
  for (const b of [im.clip, im.cut && { x0: im.cut.lo + im.cut.dx, x1: im.cut.hi + im.cut.dx, y0: -1e9, y1: 1e9 }]) if (b) { seen.x0 = Math.max(seen.x0, b.x0); seen.y0 = Math.max(seen.y0, b.y0); seen.x1 = Math.min(seen.x1, b.x1); seen.y1 = Math.min(seen.y1, b.y1); }
  if (seen.x1 - seen.x0 < 20 || seen.y1 - seen.y0 < 20) { im.empty = true; return null; }
  const same = !im.inline && /^g_/.test(im.id || '') && !im.getMask && !im.shape ? 'im:' + JSON.stringify([im.id, im.m, im.clip, im.cut, im.gray, im.alpha, im.veil]) : null;
  if (same && cache.has(same)) return { ...cache.get(same) };
  const obj = await im.get();
  let img = toRgba(obj);
  if (!img) return null;
  // [hwpx-cowork] 2026-12-28 '광도' 섞기로 얹은 사진은 흰 바탕에서 회색조로 보인다(카드뉴스 4쪽 배경 사진)
  if (im.gray) { const d = Uint8ClampedArray.from(img.rgba); for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = Math.round(0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]); img = { ...img, rgba: d }; }
  // [hwpx-cowork] 2026-12-18 고침 AD-마스크: 칠한 칸이 하나도 없는 그림(빈 마스크)은 안 보이는 그림이다 — 싣지 않는다(실패로 세지 않는다)
  if (obj?.mask && !img.rgba.some((v, i) => (i & 3) === 3 && v)) { im.empty = true; return null; }
  // [hwpx-cowork] 2026-12-28 반투명으로 얹은 그림(그림자 6% 등)은 그만큼 옅게
  if (im.veil) {
    const d = Uint8ClampedArray.from(img.rgba);
    for (const v of im.veil) { const c = [1, 3, 5].map(i => parseInt(v.color.slice(i, i + 2), 16)), k = v.alpha; for (let i = 0; i < d.length; i += 4) { d[i] += (c[0] - d[i]) * k; d[i + 1] += (c[1] - d[i + 1]) * k; d[i + 2] += (c[2] - d[i + 2]) * k; } }
    img = { ...img, rgba: d };
  }
  //   가림 그림(SMask — 같은 자리·같은 화소 수)의 밝기를 투명도에 곱한다(시험 문서 54쪽 덮개 무늬)
  if (im.getMask) {
    let k = null;
    try { k = toRgba(await im.getMask()); } catch { k = null; }
    if (k && k.width === img.width && k.height === img.height) {
      const d = Uint8ClampedArray.from(img.rgba);
      for (let i = 0; i < d.length; i += 4) d[i + 3] = Math.round(d[i + 3] * (0.3 * k.rgba[i] + 0.59 * k.rgba[i + 1] + 0.11 * k.rgba[i + 2]) / 255);
      img = { ...img, rgba: d };
    }
  }
  //   옅은 사진(20% 넘게 보이고 제 투명도가 없는 것)은 흰 종이와 섞은 불투명 그림으로 — 한/글은 반투명 그림을 점무늬로 인쇄한다(시험 문서 53쪽 배경)
  if (im.alpha < 0.99) {
    const d = Uint8ClampedArray.from(img.rgba), k = im.alpha;
    let solid = k >= 0.2;
    for (let i = 3; solid && i < d.length; i += 4) if (d[i] !== 255) solid = false;
    if (solid) for (let i = 0; i < d.length; i += 4) { d[i] = 255 - (255 - d[i]) * k; d[i + 1] = 255 - (255 - d[i + 1]) * k; d[i + 2] = 255 - (255 - d[i + 2]) * k; }
    else for (let i = 3; i < d.length; i += 4) d[i] = Math.round(d[i] * k);
    img = { ...img, rgba: d };
  }
  const m = im.m;
  // 단위 정사각 → 쪽(X = m0·u + m2·v + m4, Y = m1·u + m3·v + m5 — u 그림 가로, v 그림 세로(위가 1))
  // [hwpx-cowork] 2026-12-18 고침 AG-회전: 예전에는 대각(m0·m3)만 보아 90°·270° 로 놓인 그림은 넓이가 0 이 되어 빠졌다(시험 문서 사진 4장,
  //   artifacts/pdf2-review-20261218 평가보고서 ①). 이제 ① 축에 나란함(기울기 1° 안) — 예전 그대로 뒤집기만 ② 직각 — 화소를 전치·뒤집어 쪽 방향으로
  //   ③ 그 밖에 기운 그림 — 네 모서리 상자에 다시 그린다(상자 안 그림 밖은 투명). 끄기 PDF2_IMAGE_ROTATE=0(예전 길)
  const ax = Math.abs(m[0]) + Math.abs(m[3]), rot = Math.abs(m[1]) + Math.abs(m[2]), rotOn = process.env.PDF2_IMAGE_ROTATE !== '0';
  let full;
  if (!rotOn || rot <= 0.02 * ax) {
    const fx = m[0] < 0, fy = m[3] > 0;      // 보통 m[3] < 0 (그림 위가 쪽 위)
    img = flip(img, fx, fy);
    full = { x0: Math.min(m[4], m[4] + m[0]), x1: Math.max(m[4], m[4] + m[0]), y0: Math.min(m[5], m[5] + m[3]), y1: Math.max(m[5], m[5] + m[3]) };
  } else if (ax <= 0.02 * rot) {
    // 그림 가로(u)가 쪽 세로(m1), 그림 세로(v)가 쪽 가로(m2). 전치하면 열 = 그림 행(v 가 줄어드는 쪽), 행 = 그림 열(u 가 느는 쪽)
    img = flip(transpose(img), m[2] > 0, m[1] < 0);
    full = { x0: Math.min(m[4], m[4] + m[2]), x1: Math.max(m[4], m[4] + m[2]), y0: Math.min(m[5], m[5] + m[1]), y1: Math.max(m[5], m[5] + m[1]) };
    stats.imagesRotated = (stats.imagesRotated || 0) + 1;
  } else {
    const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]], ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
    full = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    // 원본 화소 밀도(두 축 가운데 촘촘한 쪽) — 300dpi 를 넘지 않게
    const px = Math.min(IMAGE_PX_PER_PT / 100, Math.max(img.width / Math.hypot(m[0], m[1]), img.height / Math.hypot(m[2], m[3])));
    img = affineInto(img, m, full, px, im.shape ? null : seen);
    if (!img) return null;
    stats.imagesRotated = (stats.imagesRotated || 0) + 1;
  }
  let box = { ...full };
  const cut = b => { if (b) { box.x0 = Math.max(box.x0, b.x0); box.y0 = Math.max(box.y0, b.y0); box.x1 = Math.min(box.x1, b.x1); box.y1 = Math.min(box.y1, b.y1); } };
  cut(im.clip);
  cut({ x0: 0, y0: 0, x1: 1e9, y1: 1e9 });   // 종이 왼쪽·위 밖은 자른다(위 floatXml 과 같은 까닭)
  if (im.cut) cut({ x0: im.cut.lo + im.cut.dx, x1: im.cut.hi + im.cut.dx, y0: -1e9, y1: 1e9 });
  if (box.x1 - box.x0 < 20 || box.y1 - box.y0 < 20) return null;
  const fw = full.x1 - full.x0, fh = full.y1 - full.y0;
  if (im.shape) img = maskToShape(img, full, im.shape);   // [hwpx-cowork] 2026-12-28 도형 모양으로 오린 무늬 사진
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
  const png = encodePng(img.rgba, img.width, img.height);
  const hash = crypto.createHash('sha1').update(png).digest('hex');
  if (!cache.has(hash)) cache.set(hash, doc.bin(png));
  // 불투명 그림은 칸 그림 채우기에 쓸 때 BMP 로도 낸다(bmp() — 처음 부를 때 한 번 넣는다).
  // 한/글 2022 실측: 칸 그림 채우기가 PNG 면 PDF 로 인쇄할 때 밝은 색이 3% 쯤 밝아지고(225 → 233), BMP 면 그대로다
  let opaque = true;
  for (let i = 3; i < img.rgba.length; i += 4) if (img.rgba[i] !== 255) { opaque = false; break; }
  const keep = opaque && img.width * img.height <= 6e6 ? img : null;
  const bmp = keep ? () => { const k = 'bmp:' + hash; if (!cache.has(k)) cache.set(k, doc.bin(encodeBmp(keep.rgba, keep.width, keep.height), 'bmp')); return cache.get(k); } : null;
  // [hwpx-cowork] 2026-12-30 투명한 그림(아이콘·로고)을 바탕색과 섞은 불투명 그림 — 한/글은 투명 그림을 점무늬로 인쇄한다(인포그래픽의 옅은 집·자동차가 부서져 보였다). 밑이 단색일 때만 solidArt 가 색을 정한다
  //   흰색이 아닌 바탕은 BMP 를 '그림 채우기 사각형'으로 낸다(floatXml) — 한/글은 그림 개체를 PDF 로 낼 때 JPEG 로 바꾸며 밝힌다(PNG·BMP 모두 237·240·250 → 245·250·254, 색 바탕 슬라이드의 삽화 둘레에 옅은 네모). 채우기는 그대로다(237·241·252)
  const see = !opaque && img.width * img.height <= 3e6 ? img : null;
  const ground = see ? color => { const k = 'ground:' + hash + color; if (!cache.has(k)) { const c = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)), d = Uint8ClampedArray.from(see.rgba); for (let i = 0; i < d.length; i += 4) { const a = d[i + 3] / 255; for (let j = 0; j < 3; j++) d[i + j] = c[j] + (d[i + j] - c[j]) * a; d[i + 3] = 255; } cache.set(k, !tinted(color) ? doc.bin(encodePng(d, see.width, see.height)) : doc.bin(encodeBmp(d, see.width, see.height), 'bmp')); } return cache.get(k); } : null;
  const res = { bin: cache.get(hash), box, hash, opaque, bmp, ground };
  if (same && !obj?.mask) cache.set(same, { ...res });
  return res;
}

// ---------- 쪽 꾸밈(머리말·꼬리말·바탕쪽) 가르기 ----------
// 규칙(artifacts/pdf2hwpx-ref7-20261217/README.md '쪽 꾸밈 규칙'). 판정에 쓰는 사실은 둘뿐이다 — ① 이웃 쪽으로 이어지는가 ② 그 쪽 본문의 위·아래·옆 어디에 있는가.
// 몇 % 의 쪽에 나오는가(쪽 비율)·여백 비율은 쓰지 않는다(6개 PDF 실측: 같은 종류의 개체가 문턱 양쪽에 갈리고, 긴 문서는 장마다 바뀌어 문턱을 넘는 것이 거의 없다).
// 같은 자리 = 좌표가 0.15pt 안에서 같다. PDF 를 만든 프로그램이 같은 선을 쪽에 따라 0.05~0.1pt 다르게 적는 일이 있어(대조 문서 본문 옆 세로선: 51.45 / 51.40)
// 묶음 경계로 가르지 않고, 먼저 본 값을 대표로 삼아 0.15pt 안의 값을 그 대표로 읽는다(눈에 보이지 않는 차이 — 0.05mm).
const SAME = 15;
function snapper() {
  const cells = new Map();
  return v => {
    const k = Math.round(v / SAME);
    for (const c of [k, k - 1, k + 1]) { const r = cells.get(c); if (r != null && Math.abs(r - v) <= SAME) return r; }
    cells.set(k, v);
    return v;
  };
}
const NUM = /^(\D*)(\d{1,4})(\D[\s\S]*)?$/;                         // 앞 글 + 숫자 + 뒤 글('12' · '- 12 -' · '01 / 13')
function pageItems(p, sx, sy) {
  const out = [];
  const q5 = v => Math.round(v);
  const geoBox = b => `${Math.round(sx(b.x0))},${Math.round(sy(b.y0))},${Math.round(sx(b.x1))},${Math.round(sy(b.y1))}`;
  const add = (kind, o, box, geo, look) => out.push({ kind, o, box, geo, sig: geo + '|' + look });
  const span = d => ({ x0: Math.min(d.x0, d.x1), x1: Math.max(d.x0, d.x1), y0: Math.min(d.y0, d.y1), y1: Math.max(d.y0, d.y1) });
  for (const r of p.rules) add('rules', r, span(r), 'R|' + geoBox(span(r)), `${r.color}|${q5(r.lw || 0)}`);
  for (const x of p.boxes) add('boxes', x, x, 'B|' + geoBox(x), `${x.fill}|${x.stroke}`);
  for (const d of p.diags) add('diags', d, span(d), `D|${Math.round(sx(d.x0))},${Math.round(sy(d.y0))},${Math.round(sx(d.x1))},${Math.round(sy(d.y1))}`, String(d.color));
  for (const h of p.hatches) add('hatches', h, h, 'H|' + geoBox(h), `${h.style}|${h.color}`);
  for (const x of p.shapes) add('shapes', x, x.box, `S|${x.kind}|` + geoBox(x.box), `${x.fill}|${x.stroke}`);
  for (const x of p.arts) add('arts', x, x.box, 'A|' + geoBox(x.box), `${x.fill}|${x.stroke}|${x.subs.reduce((n, u) => n + u.segs.length, 0)}`);
  for (const im of p.images) add('images', im, im.box, 'I|' + geoBox(im.box), String(im.hash || im.id));
  for (const r of p.rot) add('rot', r, r, `T|${r.angle}|` + geoBox(r), `${r.text}|${r.color}`);
  for (const l of p.textLines) for (const x of l.segs) {
    const text = x.text.trim();
    if (!text) continue;
    // 글의 자리 = 제 기준선·글자 크기 + 맞춤 기준(왼쪽 끝·오른쪽 끝·가운데 가운데 하나가 같으면 같은 자리)
    const one = lineOf(l, [x]);
    out.push({ kind: 'seg', o: x, line: l, text, box: { x0: x.x0, x1: x.x1, y0: topOf(one), y1: one.y + Math.round(0.2 * one.size) },
      base: `${Math.round(sy(one.y))}|${one.size}`, L: x.x0, R: x.x1, C: (x.x0 + x.x1) / 2, Lk: Math.round(sx(x.x0)) });
  }
  return out;
}

/**
 * 쪽 묶음(같은 종이 크기)에서 쪽 꾸밈을 찾아 쪽에서 떼어 낸다. 쪽마다 p.furn = [{ band:'top'|'bottom'|'back', kind, o, seg, line, sig, slot, box, root }].
 *  1) 확인: 색·글까지 똑같은 것이 이웃한 쪽(홀짝 문서는 한 쪽 건너)의 같은 자리에 있다. 글은 쪽 번호(쪽이 d 늘 때 숫자도 d 늚)도 확인이다.
 *  2) 같은 자리의 다른 모습(장마다 색이 다른 배지)·한 쪽짜리 장의 글(그 쪽의 확인된 꾸밈과 같은 줄에 나란할 때만)도 쪽 꾸밈이다.
 *  3) 본문과 맞닿은 것(표의 되풀이되는 머리줄처럼 본문 도형과 붙은 것)·본문 글 사이에 낀 글은 본문이다.
 *  4) 나오는 모든 쪽에서 그 쪽 본문보다 위에만 있으면 top(머리말), 아래에만 있으면 bottom(꼬리말), 그 밖은 back(바탕쪽 쪽).
 *     채운 상자 안에 든 것(배지 안의 번호)은 그 상자를 따른다.
 */
export function splitFurniture(pages, lines, { drawOrder = false, own = null } = {}) {
  const N = pages.length;
  const sx = snapper(), sy = snapper();
  // drawOrder(한/글이 인쇄한 PDF): 그리기 차례로 한 쪽 안에서도 가를 수 있다(drawlayer.js) — 한 쪽짜리 묶음도 본다
  pages.forEach((p, i) => { p.textLines = lines[i]; p.furn = []; p.items = (N >= 2 || drawOrder) && !own?.has(p) ? pageItems(p, sx, sy) : []; });
  if (N < 2 && !drawOrder) return;
  // 글: 같은 글이면 왼쪽 끝이 같다(첫 글자 원점은 쪽마다 정확히 같다). 글이 다른 것끼리(쪽 번호, 장마다 다른 제목)는 왼쪽 끝·오른쪽 끝·가운데 가운데
  // 하나가 0.1pt 안에서 같으면 같은 자리다 — 오른쪽 끝·가운데는 글자 폭을 더한 값이라 쪽마다 0.0x pt 씩 다를 수 있어 묶음 경계로 가르지 않는다.
  const NEAR_X = 10, TYPES = ['L', 'R', 'C'];
  const exact = pages.map(p => { const m = new Set(); for (const it of p.items) m.add(it.kind === 'seg' ? `X|${it.base}|${it.Lk}|${it.text}` : it.sig); return m; });
  const rowAt = pages.map(p => { const m = new Map(); for (const it of p.items) if (it.kind === 'seg') { if (!m.has(it.base)) m.set(it.base, []); m.get(it.base).push(it); } return m; });
  const reps = new Map();                                         // 쪽 꾸밈 글 자리: '맞춤|기준선|크기' → 대표 좌표들
  const slotKey = (type, base, v) => {
    const k = type + '|' + base;
    if (!reps.has(k)) reps.set(k, []);
    let r = reps.get(k).find(x => Math.abs(x - v) <= NEAR_X);
    if (r == null) { r = v; reps.get(k).push(r); }
    return `X${type}|${base}|${Math.round(r)}`;
  };
  const knownSlot = it => { for (const t of TYPES) { const r = (reps.get(t + '|' + it.base) || []).find(x => Math.abs(x - it[t]) <= NEAR_X); if (r != null) return `X${t}|${it.base}|${Math.round(r)}`; } return null; };
  const STEPS = [-1, 1, -2, 2];
  const near = (i, key) => STEPS.some(d => exact[i + d]?.has(key));
  // 쪽 번호: 이웃 쪽 같은 줄에 숫자만 그만큼 다른 글. 맞춤 기준은 문서의 그 줄 숫자 글이 가장 많이 모이는 것(자릿수가 달라도 맞는 쪽)
  const counting = (i, it) => {
    const m = NUM.exec(it.text);
    if (!m) return null;
    const ok = TYPES.filter(t => STEPS.some(d => (rowAt[i + d]?.get(it.base) || []).some(o => { const n = NUM.exec(o.text); return n && n[1] === m[1] && (n[3] || '') === (m[3] || '') && Number(n[2]) - Number(m[2]) === d && Math.abs(o[t] - it[t]) <= NEAR_X; })));
    if (!ok.length) return null;
    const crowd = t => rowAt.reduce((n, row) => n + (row.get(it.base) || []).filter(o => NUM.test(o.text) && Math.abs(o[t] - it[t]) <= NEAR_X).length, 0);
    return ok.map(t => [t, crowd(t)]).sort((x, y) => y[1] - x[1])[0][0];
  };
  const furnGeo = new Set();
  // 되풀이 쪽 수(같은 자리·같은 모습). 글은 세 쪽 이상 되풀이될 때만 쪽 꾸밈이다 — 이웃한 두 쪽의 같은 자리에 우연히 같은 본문 제목이 오는 일이 있다
  // (시험 문서 21·22쪽 '(3) 예산 규모 …' — 프로그램마다 새 쪽에서 같은 제목으로 시작). 쪽 번호(숫자만 쪽만큼 다른 글)는 두 쪽이어도 꾸밈.
  const seen = new Map();
  for (const m of exact) for (const k of m) seen.set(k, (seen.get(k) || 0) + 1);
  const MIN_REPEAT = Math.min(3, N);
  const demoted = pages.map(() => []);
  const countSlots = new Set();                                   // 쪽 번호로 확인된 자리
  pages.forEach((p, i) => {
    for (const it of p.items) {
      if (it.kind === 'seg') {
        const key = `X|${it.base}|${it.Lk}|${it.text}`;
        let t = near(i, key) ? 'L' : null;
        if (t && seen.get(key) < MIN_REPEAT) { demoted[i].push(it); t = null; }
        t ||= counting(i, it);
        if (t) { it.slot = slotKey(t, it.base, it[t]); it.state = 'sure'; if (!near(i, key)) countSlots.add(it.slot); }
      } else if (near(i, it.sig)) { it.state = 'sure'; furnGeo.add(it.geo); }
    }
  });
  // 본문으로 돌린 제목에 붙은 꾸밈(제목 막대·밑줄 — 그 제목과 함께 두 쪽에만 되풀이된 것)도 본문
  const GAP = 1000;
  pages.forEach((p, i) => {
    if (!demoted[i].length) return;
    for (const it of p.items) {
      if (it.kind === 'seg' || it.state !== 'sure' || seen.get(it.sig) >= MIN_REPEAT) continue;
      if (demoted[i].some(d => it.box.x0 <= d.box.x1 + GAP && d.box.x0 <= it.box.x1 + GAP && it.box.y0 <= d.box.y1 + GAP && d.box.y0 <= it.box.y1 + GAP)) it.state = null;
    }
  });
  for (const p of pages) for (const it of p.items) {
    if (it.state) continue;
    // 쪽 번호 자리에 같은 꼴로 놓인 숫자 글은 번호가 새로 시작한 쪽 번호다(별첨의 '- 1 -' — 이웃 쪽과 숫자가 이어지지 않는다)
    if (it.kind === 'seg') { const k = knownSlot(it); if (k) { it.slot = k; it.state = countSlots.has(k) && NUM.test(it.text) ? 'sure' : 'maybe'; } }
    else if (furnGeo.has(it.geo)) it.state = 'sure';
  }
  // 그리기 차례(한/글 PDF 만 — drawlayer.js): 본문 흐름보다 먼저 그린 흐르는 글·머리말 층 개체는 쪽 꾸밈, 본문 흐름 뒤에 본문 자리에 그린 것은 본문.
  // 되풀이 판정을 고친다. 차례로 쪽 꾸밈이 된 것은 아래 '본문과 맞닿음·본문 범위 안' 판정에서 빼지 않는다(forced).
  if (drawOrder) for (const p of pages) {
    const r = markDrawOrder(p, p.items, { known: it => !!it.state });
    p.drawOrder = r ? { bodyZ: r.bodyZ, hfZ: Number.isFinite(r.hfZ) ? r.hfZ : null, runs: r.runs, bodyRuns: r.bodyRuns, furn: r.furn, body: r.bodyItems } : null;
    for (const it of p.items) {
      if (it.order === 'body') it.state = null;
      else if (it.order === 'furn') { it.state = 'sure'; it.forced = true; }
    }
  }
  const T = 50;                                                   // 맞닿음 판정의 선 굵기 여유(0.5pt)
  const hit = (u, v) => u.x0 <= v.x1 + T && v.x0 <= u.x1 + T && u.y0 <= v.y1 + T && v.y0 <= u.y1 + T;
  const holds = (u, v) => u.x0 <= v.x0 + T && u.y0 <= v.y0 + T && u.x1 >= v.x1 - T && u.y1 >= v.y1 - T;      // u 가 v 를 품는다
  const mid = u => (u.y0 + u.y1) / 2;
  const sameRow = (u, v) => mid(u) >= v.y0 && mid(u) <= v.y1 && mid(v) >= u.y0 && mid(v) <= u.y1;          // 서로의 가운데가 서로의 높이 안
  // [hwpx-cowork] 2026-12-30 제목 위에 그은 선(소제목마다 같은 길이·색의 선)이 쪽 맨 위 제목에서 이웃 쪽과 같은 높이에 오면 머리말로 갔다 — 제목을 옮기거나 지워도 선이 남고, 높이가 0.24pt 다른 쪽끼리 홀·짝 머리말로 갈렸다.
  //   좌우 끝·색·굵기가 같은 선이 다른 높이에서 본문에 나오고(머리말 선은 한 높이뿐이다), 바로 아래 같은 자리에서 시작하는 본문 글이 위쪽 꾸밈 글보다 훨씬 가까우면 본문의 선이다
  const T0 = 50, lookOf = it => { const q = it.sig.split('|'), c = q[1].split(','); return `${c[0]},${c[2]}|${q[2]}|${q[3]}`; }, flatRule = it => it.kind === 'rules' && it.box.y1 - it.box.y0 <= 300 && it.box.x1 - it.box.x0 > 3000;
  const bodyLooks = new Set(); for (const p of pages) for (const it of p.items) if (flatRule(it) && !it.state) bodyLooks.add(lookOf(it));
  if (bodyLooks.size) for (const p of pages) for (const it of p.items) if (it.state === 'sure' && flatRule(it) && it.box.y0 < p.height * 0.5 && bodyLooks.has(lookOf(it))) {
    const under = Math.min(...p.items.filter(q => q.kind === 'seg' && q.state !== 'sure' && Math.abs(q.box.x0 - it.box.x0) <= 100 && q.box.y0 >= it.box.y1 - T0 && q.box.x1 <= it.box.x1 + 100).map(q => (q.box.y0 - it.box.y1 <= 1.5 * (q.box.y1 - q.box.y0) ? q.box.y0 - it.box.y1 : Infinity)));
    const above = Math.min(...p.items.filter(q => q.kind === 'seg' && q.state === 'sure' && q.box.y1 <= it.box.y0 + T0).map(q => it.box.y0 - q.box.y1));
    // 위에 머리말 글이 있고 그 글이 선에서 15pt 넘게 떨어져 있을 때만 — 머리말의 선은 머리말 글에 붙어 있다. 글이 없는 머리말(선만·로고 그림과 선)의 선은 그대로 둔다(선이 본문으로 가면 본문 문단이 두 선 사이 표 한 칸이 된다)
    if (under < Infinity && above < Infinity && above >= 1500 && above > 2 * Math.max(0, under)) { it.state = null; it.forced = false; }
  }
  for (const p of pages) {
    const cand = new Set(p.items.filter(it => it.state === 'sure'));
    // [hwpx-cowork] 2026-12-29 본문 글을 위에 둔 가로선은 머리말이 아니다(머리말 선 위에는 머리말 글뿐이다). 그리기 차례로 정해졌어도(forced) 본문으로 — 그 글을 사이에 두고 양 끝이 같은 위 선도 함께.
    //   시험 문서 25·26·29쪽 '참고 n' 제목 띠의 위·아래 선: 같은 자리에 되풀이되고 글보다 먼저 그려져 머리말이 되었고, 뒤따르는 가로쪽까지 그 선이 나왔다
    {
      // 양 끝이 본문 세로선에 닿는 가로선은 상자의 변이다(시험 문서 14·15쪽: 두 쪽 상자의 아래 변이 우연히 같은 자리라 꼬리말이 되고, 변 하나를 잃은 상자는 표가 되지 못했다)
      const walls = p.items.filter(it => it.kind === 'rules' && !cand.has(it) && it.box.y1 - it.box.y0 > 1000 && it.box.x1 - it.box.x0 <= 300), at = (x, y) => walls.some(w => Math.abs((w.box.x0 + w.box.x1) / 2 - x) <= 200 && (Math.abs(w.box.y0 - y) <= 200 || Math.abs(w.box.y1 - y) <= 200));
      if (walls.length) for (const it of [...cand]) if (it.kind === 'rules' && it.box.y1 - it.box.y0 <= 300 && at(it.box.x0, (it.box.y0 + it.box.y1) / 2) && at(it.box.x1, (it.box.y0 + it.box.y1) / 2)) { cand.delete(it); it.forced = false; }
      const seg = p.items.filter(it => it.kind === 'seg' && !cand.has(it) && it.state !== 'maybe'), low = p.height * 0.5;
      const flat = [...cand].filter(it => it.kind === 'rules' && it.box.y1 - it.box.y0 <= 300 && it.box.x1 - it.box.x0 > 3000 && it.box.y0 < low);
      for (const it of flat) {
        const up = seg.filter(q => q.box.y1 <= it.box.y0 + 300 && (q.box.y0 + q.box.y1) / 2 < it.box.y0 && q.box.x0 >= it.box.x0 - T && q.box.x1 <= it.box.x1 + T);
        if (!up.length) continue;
        cand.delete(it); it.forced = false;
        for (const o of flat) if (o !== it && o.box.y0 < it.box.y0 && Math.abs(o.box.x0 - it.box.x0) <= T && Math.abs(o.box.x1 - it.box.x1) <= T && up.some(q => (q.box.y0 + q.box.y1) / 2 > o.box.y0)) { cand.delete(o); o.forced = false; }
      }
    }
    // 3) 본문 도형과 맞닿은 것은 본문(품고 있는 틀·배경은 맞닿음이 아니다). 본문이 된 것과 맞닿은 것도 본문 — 더 바뀌지 않을 때까지
    for (let changed = true; changed;) {
      changed = false;
      const body = p.items.filter(it => it.kind !== 'seg' && !cand.has(it));
      for (const it of [...cand]) if (!it.forced && body.some(o => hit(it.box, o.box) && !holds(it.box, o.box))) { cand.delete(it); changed = true; }
    }
    const sure = [...cand];
    for (const it of p.items) if (it.state === 'maybe' && sure.some(c => sameRow(it.box, c.box))) cand.add(it);
    const boxOf = list => (list.length ? { x0: Math.min(...list.map(it => it.box.x0)), y0: Math.min(...list.map(it => it.box.y0)), x1: Math.max(...list.map(it => it.box.x1)), y1: Math.max(...list.map(it => it.box.y1)) } : null);
    // [hwpx-cowork] 2026-12-29 종이 폭·높이 절반을 넘게 덮는 상자는 배지가 아니라 바탕이다 — 그릇으로 보면 그 쪽 내용 전체가 쪽 꾸밈(머리말)이 된다(시험 문서: 되풀이되는 흰 바탕이 15쪽을 모두 품었다)
    const backdrop = c => c.box.x1 - c.box.x0 >= 0.9 * p.width && c.box.y1 - c.box.y0 >= 0.5 * p.height;
    for (const c of cand) if (c.kind === 'boxes' && c.o.fill && backdrop(c)) c.o.backdrop = true;   // 본문에 남으면 표가 아니라 글 뒤 사각형으로(시험 문서 4~7쪽 하늘색 바탕)
    const fills = [...cand].filter(c => c.kind === 'boxes' && c.o.fill && !c.o.backdrop);
    // 쪽 꾸밈인 채운 상자 안에 든 것(배지 안의 번호 — 장마다 글이 달라 되풀이로는 확인되지 않는다)은 그 상자를 따른다.
    // 다만 그 상자가 본문 밖(나머지 본문과 겹치지 않는 자리)에 있을 때만 — 본문 자리의 되풀이 상자 안 글은 본문이다.
    for (const h of fills) {
      const rest0 = p.items.filter(it => !cand.has(it));
      const inside = rest0.filter(it => holds(h.box, it.box));
      if (!inside.length) continue;
      const others = boxOf(rest0.filter(it => !inside.includes(it)));
      if (!others || h.box.y1 <= others.y0 || h.box.y0 >= others.y1 || h.box.x1 <= others.x0 || h.box.x0 >= others.x1) for (const it of inside) cand.add(it);
    }
    // 본문 범위 안에 있는 것은 되풀이돼도 본문이다(쪽마다 같은 자리에 오는 리드문 막대·소제목 꾸밈). 쪽 꾸밈은 그 쪽 본문의 위·아래·옆에 있거나
    // 본문을 통째로 품는 것(쪽 테두리·배경)뿐이다. 쪽 꾸밈 상자 안에 든 것은 그 상자와 함께 본다. 본문이 늘면 다시 본다(더 바뀌지 않을 때까지).
    const where = (u, bb) => (!bb ? 'any' : u.y1 <= bb.y0 ? 'top' : u.y0 >= bb.y1 ? 'bottom' : u.x1 <= bb.x0 || u.x0 >= bb.x1 ? 'side' : holds(u, bb) ? 'frame' : 'inside');
    let bb = boxOf(p.items.filter(it => !cand.has(it)));
    // [hwpx-cowork] 2026-12-18 고침 AE-테두리: 본문 범위 안이라 본문이 된 도형과 맞닿은 꾸밈 후보도 본문이다(3) 의 맞닿음 규칙을 그 뒤에도 — 더 바뀌지 않을 때까지).
    //   시험 문서 붙임 제목 상자(3·6·8쪽 같은 자리): 네 변이 모두 되풀이되는데 윗변만 본문 글보다 위라 머리말이 되어, 표가 '윗줄 그림 + 표'로 갈렸다.
    //   끄기: PDF2_FURN_TOUCH=0
    const touchAgain = process.env.PDF2_FURN_TOUCH !== '0';
    for (let again = true, n = 0; again && n < 8; n++) {
      again = false;
      for (let changed = true; changed;) {
        changed = false;
        const shells = [...cand].filter(c => c.kind === 'boxes' && c.o.fill && where(c.box, bb) !== 'frame');
        for (const it of [...cand]) {
          if (!cand.has(it) || shells.some(h => h !== it && cand.has(h) && holds(h.box, it.box))) continue;      // 상자 안의 것은 상자가 정한다
          if (it.forced || where(it.box, bb) !== 'inside') continue;
          cand.delete(it);
          if (it.kind === 'boxes' && it.o.fill) for (const o of [...cand]) if (holds(it.box, o.box)) cand.delete(o);
          changed = true;
        }
        if (changed) bb = boxOf(p.items.filter(it => !cand.has(it)));
      }
      const body = p.items.filter(it => it.kind !== 'seg' && !cand.has(it));
      if (touchAgain) for (const it of [...cand]) if (!it.forced && body.some(o => hit(it.box, o.box) && !holds(it.box, o.box))) { cand.delete(it); again = true; }
      if (again) bb = boxOf(p.items.filter(it => !cand.has(it)));
    }
    // 그리기 차례가 정한 띠(머리말 층 = 위·꼬리말 층 = 아래)가 있으면 그것을 쓴다 — 본문 범위를 넓힌 본문 글 뒤 개체에 흔들리지 않게
    for (const it of cand) it.rel = it.orderBand ? (it.orderBand === 'back' ? 'side' : it.orderBand) : where(it.box, bb);
    if (process.env.PDF2_FURN_DEBUG != null && pages.indexOf(p) === Number(process.env.PDF2_FURN_DEBUG)) {
      const f = v => (v / 100).toFixed(1);
      console.error('쪽', pages.indexOf(p) + 1, '본문 범위', bb && [f(bb.x0), f(bb.y0), f(bb.x1), f(bb.y1)]);
      for (const it of p.items) if (it.box.y1 < 7000) console.error('  ', it.kind, it.state || '-', cand.has(it) ? '꾸밈' : '본문', 'x', f(it.box.x0), f(it.box.x1), 'y', f(it.box.y0), f(it.box.y1), it.text || it.sig.slice(-24));
    }
    p.cand = cand; p.bodyBox = bb;
  }
  // 4) 띠: 그 자리의 것이 나오는 모든 쪽에서 그 쪽 본문과 견준다
  const groupOf = it => (it.kind === 'seg' ? it.slot || `XL|${it.base}|${Math.round(it.L)}` : it.geo);
  const rels = new Map();
  for (const p of pages) for (const it of p.cand) {
    if (!rels.has(groupOf(it))) rels.set(groupOf(it), new Set());
    rels.get(groupOf(it)).add(it.rel);
  }
  const bandOf = k => { const r = rels.get(k), only = v => [...r].every(x => x === v || x === 'any'); return r.has('top') && only('top') ? 'top' : r.has('bottom') && only('bottom') ? 'bottom' : 'back'; };
  const area = u => (u.x1 - u.x0) * (u.y1 - u.y0);
  for (const p of pages) {
    const list = [...p.cand].map(it => ({ kind: it.kind, o: it.o, seg: it.kind === 'seg' ? it.o : null, line: it.line || null, sig: it.sig, slot: it.kind === 'seg' ? groupOf(it) : null, geo: it.geo || null, box: it.box, band: bandOf(groupOf(it)), parent: null }));
    // 채운 상자 안에 든 것은 그 상자를 따른다(쪽 전체를 덮는 배경 상자는 그릇이 아니다)
    const hosts = list.filter(e => e.kind === 'boxes' && e.o.fill && !(p.bodyBox ? holds(e.box, p.bodyBox) : list.every(o => o === e || holds(e.box, o.box))));
    for (const e of list) e.parent = hosts.filter(h => h !== e && holds(h.box, e.box) && area(h.box) > area(e.box)).sort((x, y) => area(x.box) - area(y.box))[0] || null;
    for (const e of list) { let r = e, n = 0; while (r.parent && n++ < 20) r = r.parent; e.root = r; e.band = r.band; }
    p.furn = list;
    const gone = new Set(list.map(e => e.o));
    for (const k of ['rules', 'boxes', 'diags', 'hatches', 'shapes', 'arts', 'images', 'rot']) p[k] = p[k].filter(o => !gone.has(o));
    p.bgSegs = new Set(list.filter(e => e.kind === 'seg').map(e => e.o));
    delete p.items; delete p.cand;
  }
}

/** 차트 한 장: 도형 경로 + 글자(글리프 윤곽)를 SVG 로 그려 PNG 로. 윤곽을 못 얻는 글자가 있으면 null(도형 + 글상자로 낸다). */
async function chartBin(ctx, f) {
  if (f.bin !== undefined) return f.bin;
  f.bin = null;
  if (f.page == null || !ctx.glyphs) return null;
  const paths = [];
  for (const d of f.items) { const q = d.kind === 'art' ? d.path : d.src; if (!q) return null; if (!paths.includes(q)) paths.push(q); }
  let pg;
  try { pg = await ctx.glyphs.page(f.page); } catch { return null; }
  const n = v => +(v / 100).toFixed(3);
  let extra = '';
  try {
    for (const c of f.chars) {
      if (c.space) continue;
      if (c.vertical || Math.abs(c.dir?.[0] ?? 1) < 0.999) return null;          // 돌린 글자는 다루지 않는다
      const gp = pg.path(c.font, c.g);
      if (!gp) return null;
      const p = gp.path;
      let d = '';
      for (let i = 0; i < p.length;) {
        const op = p[i++];
        if (op === 0) d += `M${p[i++]} ${p[i++]}`;
        else if (op === 1) d += `L${p[i++]} ${p[i++]}`;
        else if (op === 2) d += `C${p[i++]} ${p[i++]} ${p[i++]} ${p[i++]} ${p[i++]} ${p[i++]}`;
        else if (op === 3) d += `Q${p[i++]} ${p[i++]} ${p[i++]} ${p[i++]}`;
        else if (op === 4) d += 'Z';
        else return null;
      }
      if (!d) continue;
      // pdf.js 의 글리프 윤곽은 em 단위(글꼴 행렬을 이미 곱한 값)다 → 쪽: x = 원점 + gx × 크기 × 장평, y = 기준선 − gy × 크기
      const sx = c.size / 100 * (c.hscale || 100) / 100, sy = c.size / 100;
      extra += `<path transform="translate(${n(c.x - f.x0)} ${n(c.y - f.y0)}) scale(${+sx.toFixed(6)} ${+(-sy).toFixed(6)})" d="${d}" fill="${c.color || '#000000'}"${c.alpha < 1 ? ` opacity="${+c.alpha.toFixed(3)}"` : ''}/>`;
    }
  } finally { pg.release(); }
  try { f.bin = ctx.doc.bin((await svgToPng(artSvg(paths, f, extra), Math.min(2400, Math.max(64, R((f.x1 - f.x0) / 100 * 4))))).png); } catch { f.bin = null; }
  return f.bin;
}

// ---------- 글 → run ----------
// 기호 글꼴의 글자: 한/글은 Wingdings·Symbol 글자를 U+F000+바이트(사용자 영역)로 적는다(정답지 HWPX 실측: U+F09E·U+F0A7).
// PDF 의 ToUnicode 는 그 바이트를 Latin-1·cp1252 로 풀어 준다(0xA7 → '§', 0x6C → 'l', 0x9E → 'ž', 0x9F → 'Ÿ').
// [hwpx-cowork] 2026-12-17 사용자 지시 '원본 문자대로 맵핑' — 빈칸을 뺀 모든 바이트(0x21~0xFF, cp1252 의 0x80~0x9F 칸 포함)를 U+F000+바이트로 되돌린다.
// 예전에는 0x20~0xFF 를 그대로 두었다(한/글이 Wingdings '§' 를 ▪ 로 그려 보이는 모양은 같지만, 저장 코드가 '§' 라 글꼴을 바꾸거나 복사하면 '§' 가 된다).
const CP1252_HI = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const SYMBOL_FACE = /^(Wingdings|Wingdings 2|Wingdings 3|Symbol|Webdings)$/;
// [hwpx-cowork] 2026-12-17 사용자 지적: 원본 HWPX 는 Wingdings 글자(U+F0A7 ▪·U+F09E ·)에 기호 글꼴을 지정하지 않는다 — 앞뒤 글과 같은
// '맑은 고딕' run 안에 두고, 그 글꼴에 없는 글자를 한/글이 인쇄할 때 Wingdings 로 대신 그려 PDF 에 'Wingdings' 로 남는다(시험 문서 원본 실측 170자 모두).
// 그래서 Wingdings 글자는 U+F000+바이트로 되돌리고 글꼴은 같은 줄의 보통 글꼴을 따른다. Symbol·Webdings 등은 한/글의 대신 그리기가 Wingdings 라 글꼴을 그대로 둔다.
const SELF_FALLBACK_FACE = /^Wingdings$/;
const TYPE3 = f => /^(Type3|g_d\d+_f\d+)$/i.test(String(f).replace(/^[A-Z]{6}\+/, ''));
// [hwpx-cowork] 2026-12-18 한/글 HFT 영문 글꼴 알아보기: 한/글 PDF 는 HFT 글꼴을 이름 없는 Type3 로 싣는다. 시험 문서 정답 HWPX 1·2쪽
//   숫자·'-'·'~'·'/'·'.' = 영문 'HCI Poppy'(type HFT, 한글 칸은 휴먼명조) — 문서 전체에서 Type3 글꼴 개체(fontId)의 글자 진행 폭(em)이 그 글꼴 값과 맞으면(90% 넘게)
//   그 개체의 영문만 든 run 을 HCI Poppy 로 쓴다(장 표지 19pt '.' 0.223em 은 장평으로 좁아진 것).
const HFT_LATIN = [['HCI Poppy', { '0': 0.498, '1': 0.498, '2': 0.498, '3': 0.498, '4': 0.498, '5': 0.498, '6': 0.498, '7': 0.498, '8': 0.498, '9': 0.498, '-': 0.332, '~': 0.605, '/': 0.605, '.': 0.248 }]];
// 글꼴 개체(fontId)마다: 표에 있는 Type3 글자 3개 이상이 그 글꼴 진행 폭(±0.015em)이고 어긋난 것이 10% 아래면 그 HFT 글꼴. 한/글 PDF 만(isHancomPdf).
// [hwpx-cowork] 2026-12-30 가운뎃점 '·'(U+00B7 — 한/글의 영문 칸): HFT 의 것은 0.384em 이고 숫자와 다른 글꼴 개체로 실린다. 이웃 한글 글꼴(휴먼명조 '·' = 1em)로 적으면 줄이 하나 늘어
//   쪽이 넘쳤다(시험 문서 53 → 58쪽). 폭이 맞는(장평을 뺀 값 ±0.015em, 90% 넘게) 개체를 out.dot 에 모은다 — 한/글 2022 인쇄로 잰 값: HCI Poppy·Tulip 등 영문 HFT 와 신명조가
//   모두 0.383, 함초롬바탕 0.319, 한컴바탕 0.335, 휴먼명조 0.999
const HFT_DOT = 0.384;
function learnHft(pages) {
  const acc = new Map(), dots = new Map();   // fontId → 글꼴 이름 → [맞음, 다름]
  for (const p of pages) for (const c of p.chars || []) {
    if (!c.fontId || !TYPE3(c.font) || c.space || !c.c || !(c.size > 0)) continue;
    if (c.c === '·') { const n = dots.get(c.fontId) || [0, 0]; n[Math.abs(c.w / c.size / ((c.hscale || 100) / 100) - HFT_DOT) <= 0.015 ? 0 : 1]++; dots.set(c.fontId, n); }
    const a = acc.get(c.fontId) || new Map();
    acc.set(c.fontId, a);
    for (const [face, tbl] of HFT_LATIN) {
      if (tbl[c.c] == null) continue;
      const n = a.get(face) || [0, 0];
      n[Math.abs(c.w / c.size - tbl[c.c]) <= 0.015 ? 0 : 1]++;
      a.set(face, n);
    }
  }
  const out = new Map();
  for (const [id, a] of acc) {
    const best = [...a].filter(([, [ok, bad]]) => ok >= 3 && bad <= 0.1 * ok).sort((x, y) => y[1][0] - x[1][0])[0];
    if (best) out.set(id, best[0]);
  }
  out.dot = new Set([...dots].filter(([, [ok, bad]]) => ok && bad <= 0.1 * ok).map(([id]) => id));
  return out;
}
export function symbolPua(text) {
  return [...text].map(ch => {
    const c = ch.codePointAt(0);
    if (c > 0x20 && c <= 0xff) return String.fromCharCode(0xf000 + c);
    const k = c > 0xff ? CP1252_HI.indexOf(ch) : -1;
    return k >= 0 ? String.fromCharCode(0xf080 + k) : ch;
  }).join('');
}
function makeText(doc, fonts, stats, fit = null, hft = new Map()) {
  const hftOf = r => (r && TYPE3(r.font) && r.fontId && ((/^[\x20-\x7e‘’“”]+$/.test(r.text || '') && hft.get(r.fontId)) || (/^ *·[· ]*$/.test(r.text || '') && hft.dot?.has(r.fontId) && 'HCI Poppy'))) || null;   // HFT 영문 글꼴(learnHft). 굽은 따옴표도 영문 칸이다(2026-12-30 한/글 2022 인쇄: HCI Poppy ‘ 0.28 · “ 0.50em, 휴먼명조는 1em)
  const type3Learned = new Map();   // Type3 fontId → 같은 줄에서 배운 { font, bold }
  const opt = { fontSpace: 1, spaceBy: null };       // 빈칸 폭 꼴 — 글꼴·크기마다(spaceBy), 표가 없으면 문서 전체 다수결(pdfToHwpx 가 쪽 구조를 만든 뒤 고친다)
  // [hwpx-cowork] 2026-12-29 '글꼴에 어울리는 빈칸'(useFontSpace)은 원본 글자 모양마다의 값이다 — 본문은 절반 빈칸, 제목은 글꼴 빈칸인 문서(논문 예시)에서 문서 하나로 정하면
  //   제목 빈칸이 넓어져 한 줄이 두 줄이 되고 쪽 전체가 밀렸다
  const spaceKey = r => r.font + '|' + r.size;
  const fontSpaceOf = r => r.fontSpace ?? opt.spaceBy?.get(spaceKey(r)) ?? opt.fontSpace;
  // 자간: run 마다 원본에서 잰 글자 폭 비례 값(run.sp) — 없으면 예전처럼 줄 값(track, em 기준)
  // [hwpx-cowork] 2026-12-18 relsz: 라틴 상대 크기·위치 — 줄에서 잰 값(relLatin) 또는 문서가 같은 글꼴·크기에서 배운 값(relKey → text.js relDoc), 모든 언어 상대 크기(relAll)
  const relOfRun = r => {
    const lr = r.relLatin ? { rel: r.relLatin, off: r.offLatin || 0 } : relLookup(r.relMap, r.relKey, r.relK, r.relO);
    return { relLatin: lr ? lr.rel : 100, offLatin: lr ? lr.off : 0, relAll: r.relAll || 100 };
  };
  const cpOf = (r, track) => {
    const f0 = resolveFont(r.font, fonts.get(r.font) || {});
    const f = r.latinFace ? { ...f0, face: r.latinFace, known: true } : f0;   // HFT 영문 글꼴(learnHft) — 글자는 모두 영문 칸
    if (!f.known) stats.unknownFonts.add(String(r.font).replace(/^[A-Z]{6}\+/, ''));
    const sp = r.sp != null ? r.sp : track;
    // [hwpx-cowork] 2026-12-18 고침 AF-첨자: 한/글은 위·아래첨자 글자를 글자 크기의 0.65 배로 그린다(실측: 7.5pt 위첨자 → 4.92pt, 시험 문서 정답 위첨자 '1)'·'2)'
    //   = 10pt — PDF 에는 6.5pt). PDF 에서 잰 첨자 크기를 0.65 로 나눠 적는다(0.5pt 칸에 20 HU 안이면 그 칸, 아니면 10 HU). 예전: 두 번 작아졌다. 끄기: PDF2_SCRIPT_SIZE=0
    const size = r.script && process.env.PDF2_SCRIPT_SIZE !== '0' ? (v => (Math.abs(v - Math.round(v / 50) * 50) <= 20 ? Math.round(v / 50) * 50 : Math.round(v / 10) * 10))(r.size / 0.65) : r.size;
    return doc.cp({ size, color: r.color || '#000000', bold: f.bold || !!r.bold, italic: f.italic || !!r.italic, font: f.face,
      spacing: Math.abs(sp) >= 0.01 ? Math.round(sp * 100) : 0, ratio: fit ? fit.ratios(r.font, f.face, r.hscale || 100) : (r.hscale || 100), underline: r.underline || null, script: r.script || 0, shade: r.shade || 'none', fontSpace: fontSpaceOf(r), offset: r.offset || 0, shadow: r.shadow || null, ...relOfRun(r) });
  };
  /** 줄 하나의 run XML 들. 조각 사이는 탭(tabs 가 있을 때) 또는 빈칸. lead = 줄 앞에 붙일 글('\n' 등) */
  // [hwpx-cowork] 2026-12-18 relsz: 대체 글꼴로 찍힌 기호(함초롬돋움 「」 등)는 줄 본 글꼴의 라틴 상대 크기·위치를 따른다(한 글자 모양)
  const relCopy = n => ({ relLatin: n.relLatin, offLatin: n.offLatin, relKey: n.relKey, relMap: n.relMap, relK: n.relK, relO: n.relO, relAll: n.relAll });
  /** 내보내는 값(글꼴 파일 폭·정수 장평·정수 자간)으로 잰 한 줄의 글자 폭(HU). 폭을 모르는 글꼴·첨자·탭이 있으면 null */
  const measure = (l, more = 0) => {
    const out = [], odd = new Set(); let slot = 0;   // odd: 글꼴 폭 표에 없는 기호 — 줄에 두 가지까지는 원본 PDF 의 폭으로 잰다(같은 기호의 되풀이는 하나로 — '▴ … ▴ …')
    const runs = l.segs.flatMap(s => s.runs || []), host = runs.some(r => TYPE3(r.font)) ? runs.filter(r => !TYPE3(r.font) && !SYMBOL_FACE.test(resolveFont(r.font, fonts.get(r.font) || {}).face)).sort((p, q) => q.text.trim().length - p.text.trim().length)[0] : null;
    for (const r0 of runs) {
      let r = r0; if (r.script) return null;
      // [hwpx-cowork] 2026-12-30 한/글 HFT 글자(Type3): 결과도 같은 글꼴이라 PDF 에 적힌 폭이 곧 제 폭이다. 그 밖의 Type3 는 lineRuns 와 같이 줄의 이름 있는 글꼴로 잰다.
      //   예전에는 Type3 가 하나라도 든 줄은 재지 않아, 숫자·쉼표가 HFT 인 문서(휴먼명조 + HCI Poppy 공문 꼴)는 줄 끝 맞추기도 최소 공백 배우기도 되지 않았다
      const hf = hftOf(r); if (!hf && TYPE3(r.font)) { const as = host || type3Learned.get(r.fontId); if (!as || r.bold) return null; r = { ...r, font: as.font }; }
      if (hf) {
        const cw = r.cs || r.uc, sp0 = r.sp != null ? r.sp : (l.track || 0), sp = (Math.abs(sp0) >= 0.01 ? Math.round(sp0 * 100) / 100 : 0) + more, hs = (r.hscale || 100) / 100, own = fontSpaceOf(r); if (!cw) return null; let k = 0; slot = 1;
        for (const ch of r.text) {
          if (ch === '\t' || ch === '\n') return null;
          if (/\s/.test(ch)) { if (own) return null; out.push({ ch: ' ', w: 0.5 * r.size * hs * (1 + sp) }); continue; }
          while (k < cw.length && cw[k].c !== ch) k++; const c = cw[k++]; if (!c || !(c.w > 0)) return null;
          out.push({ ch, w: (c.lw ?? c.w) / c.size * r.size * (1 + sp) });
        }
        continue;
      }
      const f = resolveFont(r.font, fonts.get(r.font) || {}); if (!f.known) return null;
      const sp0 = r.sp != null ? r.sp : (l.track || 0), sp = (Math.abs(sp0) >= 0.01 ? Math.round(sp0 * 100) / 100 : 0) + more, rat = fit ? fit.ratios(r.font, f.face, r.hscale || 100) : (r.hscale || 100), rel = relOfRun(r), own = fontSpaceOf(r);
      const ratio = k => Math.round(typeof rat === 'object' ? (rat[SLOTS[k]] ?? 100) : rat) / 100, scale = k => r.size * rel.relAll / 100 * (k === 1 ? rel.relLatin / 100 : 1) * ratio(k) * (1 + sp);
      for (const ch of r.text) {
        if (ch === '\t' || ch === '\n') return null;
        if (/\s/.test(ch)) { const a = own ? naturalAdvance(f.face, f.bold || !!r.bold, ' ') : 500; if (a == null) return null; out.push({ ch: ' ', w: a / 1000 * scale(1) / (ratio(1) || 1) * ratio(own ? slot : 0) }); continue; }   // 빈칸의 장평은 영문 칸이 아니라 앞 글자의 언어 칸(한/글 2022 실측 — 한글 98·영문 124%: 한글 뒤 0.293em, 영문 뒤 0.371em), 0.5em 빈칸은 한글 칸
        slot = slotOf(ch) ?? slot; const a = naturalAdvance(f.face, f.bold || !!r.bold, ch); let v = a; if (v == null) { if (odd.add(ch).size > 2) return null; const c = (r.cs || r.uc || []).find(q => q.c === ch); if (!c || !(c.w > 0)) return null; v = (c.lw ?? c.w) / (c.size * (c.hscale || 100) / 100) * 1000; } out.push({ ch, w: v / 1000 * scale(slot) });
      }
    }
    return out;
  };
  const lineRuns = (l, { tabs = false, lead = '', extra = '', track = null, more = 0 } = {}) => {
    const out = [];
    // Type3(글자 윤곽만 든 글꼴)는 이름이 없다 — 같은 줄의 이름 있는 글꼴을 따른다
    const faceOf = r => resolveFont(r.font, fonts.get(r.font) || {}).face;
    // 이름 있는 글꼴 = 같은 줄에서 글자가 가장 많은 것(『 한 글자의 다른 글꼴보다 줄의 본 글꼴 — 시험 문서 1쪽 제목: 정답 = 휴먼명조 굵게)
    const named = l.segs.flatMap(s => s.runs).filter(r => !TYPE3(r.font) && !SYMBOL_FACE.test(faceOf(r))).sort((p, q) => q.text.trim().length - p.text.trim().length)[0];
    // [hwpx-cowork] 2026-12-18 같은 Type3 글꼴 개체(fontId)는 같은 글꼴·굵기다 — 이름 있는 글꼴이 같은 줄에 있으면 배우고, 없는 줄(1쪽 '2024. 9.' — 정답 휴먼명조 굵게)은 배운 것을 쓴다
    for (const r of l.segs.flatMap(s => s.runs)) if (named && TYPE3(r.font) && r.fontId && !type3Learned.has(r.fontId)) type3Learned.set(r.fontId, { font: named.font, bold: r.bold || named.bold });
    l.segs.forEach((s, i) => {
      if (s.pageNum) {
        const cp = cpOf(s.runs[0], 0), head = i ? (tabs ? '\t' : ' ') : lead;
        out.push(X.run(head + s.pageNum.before, cp, !i ? extra : ''), X.run(null, cp, X.pageNumber(s.pageNum.pad)));
        if (s.pageNum.after) out.push(X.run(s.pageNum.after, cp));
        return;
      }
      s.runs.forEach((r0, k) => {
      // [hwpx-cowork] 2026-12-18 시험 문서 1쪽(정답 HWPX: '- 2024년 …' 한 글자 모양 = 휴먼명조 굵게, 영문 HCI Poppy(HFT)): 한/글 PDF 는 HFT 글자를 이름 없는 Type3 로,
      //   굵게를 글리프 자체에 그려 찍는다(채우기+외곽선 표시 없음) — 같은 줄 보통 글꼴 글자의 글꼴과 굵게를 따른다(예전: 글꼴만 따라 숫자가 가늘었다)
      const learned = !named && TYPE3(r0.font) && r0.fontId ? type3Learned.get(r0.fontId) : null;
      if (more) r0 = { ...r0, sp: Math.round(((r0.sp ?? (l.track || 0)) + more) * 100) / 100 };   // −0.02 + 0.03 = 0.0099… 가 '1% 미만은 0' 에 걸리지 않게 합친 뒤 반올림
      let r = named && TYPE3(r0.font) ? { ...r0, font: named.font, bold: r0.bold || named.bold } : learned ? { ...r0, font: learned.font, bold: r0.bold || learned.bold } : r0;
      const hf = hftOf(r0);
      if (hf) r = { ...r, latinFace: hf };
      let text = r.text;
      // [hwpx-cowork] 2026-12-18 X-char: 한/글은 본문 글꼴에 없는 기호(▸ 등)를 함초롬돋움(HCRDotum)으로 대신 그린다 — PDF 에는 HCRDotum 으로 찍혀도
      //   원본 글자 모양은 둘레 글의 글꼴이다(시험 문서 2쪽 '▸' 정답 = 맑은 고딕). 같은 크기 기호 한 글자 run 이 함초롬돋움이고 줄의 본 글꼴이 다르면 본 글꼴로 쓴다(굵기는 제 것).
      if (named && named !== r && /^함초롬돋움$/.test(faceOf(r)) && faceOf(named) !== faceOf(r) && named.size === r.size && [...r.text.trim()].length === 1 && slotOf(r.text.trim()) === 5)
        r = { ...r, font: named.font, ...relCopy(named) };
      if (SYMBOL_FACE.test(faceOf(r))) {
        text = symbolPua(text);
        if (named && SELF_FALLBACK_FACE.test(faceOf(r))) r = { ...r, font: named.font, bold: r.bold || named.bold, ...relCopy(named) };
      }
      if (i && !k) text = (tabs ? '\t' : ' ') + text;
      if (!i && !k) text = lead + text;
      out.push(X.run(text, cpOf(r, track ?? (l.track || 0)), !i && !k ? extra : ''));
      });
    });
    return out;
  };
  // [hwpx-cowork] 2026-12-29 Type3 글꼴은 글을 내보내기 전에 문서 전체에서 먼저 배운다 — 줄을 내보내며 배우면 배우기 전 줄은 돋움, 뒤 줄은 바탕으로 한 문서에 섞였다. 같은 줄에 이름 있는 글꼴이
  //   한 번도 없던 Type3 는 이 문서에서 글자가 가장 많은 이름 있는 글꼴로 본다
  const learnType3 = lines => {
    const votes = new Map(), all = new Map(), ids = new Set();
    for (const l of lines) {
      const runs = l.segs.flatMap(s => s.runs || []), named = runs.filter(r => !TYPE3(r.font) && !SYMBOL_FACE.test(resolveFont(r.font, fonts.get(r.font) || {}).face)).sort((p, q) => q.text.trim().length - p.text.trim().length)[0];
      for (const r of runs) {
        if (!TYPE3(r.font)) { if (/[가-힣ㄱ-ㆎ㎀-㏿A-Za-z0-9]/.test(r.text) && !SYMBOL_FACE.test(resolveFont(r.font, fonts.get(r.font) || {}).face)) { const k = r.font + '|' + (r.bold ? 1 : 0), v = all.get(k) || { font: r.font, bold: false, n: 0 }; v.n += r.text.trim().length; all.set(k, v); } continue; }
        if (!r.fontId) continue; ids.add(r.fontId); if (!named) continue;
        const m = votes.get(r.fontId) || votes.set(r.fontId, new Map()).get(r.fontId), k = named.font + '|' + (r.bold || named.bold ? 1 : 0), v = m.get(k) || { font: named.font, bold: r.bold || named.bold, n: 0 }; v.n += named.text.trim().length; m.set(k, v);
      }
    }
    for (const [id, m] of votes) if (!type3Learned.has(id)) type3Learned.set(id, [...m.values()].sort((a, b) => b.n - a.n)[0]);
    const top = [...all.values()].sort((a, b) => b.n - a.n)[0]; if (top) for (const id of ids) if (!type3Learned.has(id)) type3Learned.set(id, { font: top.font, bold: false });
  };
  return { cpOf, lineRuns, learnType3, measure, opt, hftOf, spaceKey, fontSpaceOf };
}

// ---------- 흐름 배치 ----------
/**
 * 영역 안 블록들(문단·표)을 위→아래 흐름으로 쓴다.
 *  region: { x0, x1, y0(영역 위), y1(영역 아래) },  blocks: [{ top, bottom, kind:'para'|'table', … }]
 * 돌려줌 문단 XML 목록. firstExtra = 첫 문단 첫 run 에 넣을 조판 부호·개체.
 */
// [hwpx-cowork] 2026-12-18 줄 간격 비율 고르기(한/글 2022 PDF 실측 — 줄 기준선은 600dpi 장치 칸 = 12 HU 로 반올림해 찍힌다): 원래 줄 간격 = 글자 크기 × 비율 이
//   'PDF 줄 사이 간격 ± 12 HU' 안에 있다. 모든 간격이 그 안에 드는 비율 가운데 10 의 배수 → 5 의 배수 → 정수 차례, 같은 차례면 평균에 가까운 것.
const LINE_Q = 12;
function pickPct(size, gaps, lo, hi, step = 1) {
  const ok = v => gaps.every(g => Math.abs(size * v / 100 - g) <= LINE_Q);
  const cands = []; for (let v = lo; v <= hi; v++) if (v % step === 0 && ok(v)) cands.push(v);
  if (!cands.length) return null;
  const mean = gaps.reduce((a, g) => a + g, 0) / gaps.length / size * 100;
  const best = list => list.length ? list.sort((a, c) => Math.abs(a - mean) - Math.abs(c - mean))[0] : null;
  return best(cands.filter(v => v % 10 === 0)) ?? best(cands.filter(v => v % 5 === 0)) ?? best(cands);
}

function flow(ctx, region, blocks, { firstExtra = '', pageBreak = 0, docPct = 160, squeeze = false, tailFill = false, cellPrior = null } = {}) {
  const { doc, text } = ctx;
  const out = [];
  // [hwpx-cowork] 2026-12-28 사용자 지시 '빈 문단도 10pt 로': 빈 간격은 10pt 글자 + 고정 줄 간격(필요한 높이). 한/글 2022 실측: 다음 글 자리가 1pt 글자 방식과 0.01pt 까지 같다.
  //   10pt 는 쪽을 넘치게 할 수 없는 자리에만 쓴다(시험 문서 1058 → 1059쪽, 시험 문서 57 → 59쪽이 되던 것): 간격 문단 = 제 줄 높이에 들어가는 크기,
  //   표를 붙잡는 1pt 줄 = 같은 쪽 바로 뒤에 내용이 있고 다음 쪽으로 이어지는 표가 아닐 때(그 내용이 더 큰 자리를 쓴다). 그 밖은 1pt.
  const emptyCp = h => doc.cp({ size: Math.max(100, Math.min(1000, Math.floor(h / 100) * 100)) });
  blocks = [...blocks].sort((a, b) => a.top - b.top || a.x0 - b.x0);
  let cursor = region.y0, first = true;
  const lead = () => { const e = first ? firstExtra : ''; const pb = first ? pageBreak : 0; first = false; return { e, pb }; };
  if (!blocks.length) {
    const { e, pb } = lead();
    out.push(X.para([X.run(null, emptyCp(region.y1 - region.y0), e)], doc.pp({ line: 100, lineType: 'FIXED' }), { pageBreak: pb }));
    return out;
  }
  // 첫 블록 위의 빈 자리 = 받침 문단 한 줄(고정 줄 간격)
  const gap0 = blocks[0].top - cursor;
  if (gap0 >= 30) {
    const { e, pb } = lead();
    out.push(X.para([X.run(null, emptyCp(gap0), e)], doc.pp({ line: gap0, lineType: 'FIXED' }), { pageBreak: pb }));
    cursor += gap0;
  }
  // 떠 있는 표(make)는 바로 뒤 글 문단에 붙인다 — 그 문단 자리에 표를 두고(세로 = 표끼리의 차이), 문단 글은 표 아래로 밀린다.
  // 표 아래와 글 사이 = 표의 바깥 아래 여백. 한/글 2022 실측: 붙인 문단의 글은 표가 그 글보다 아래에 있어도 표 아래로 밀린다 — 그래서 앞 문단에는 붙이지 않는다.
  // 뒤에 글 문단이 없으면 표 자리에 받침 문단(1pt 고정 줄)을 두고 붙인다 — 그 줄은 표 아래로 밀린다.
  const hosts = new Map();
  for (let i = 0; i < blocks.length; i++) {
    if (!blocks[i].make) continue;
    let j = i; while (j < blocks.length && blocks[j].make) j++;
    // 묶음의 마지막 표만 옆 글과 나란하면(앞 표들은 그 글보다 위에서 끝남) 그 표를 떼어 어울림으로 — 앞 표들은 따로 묶는다(시험 문서 7쪽 사업목표 표 · 기타 표)
    if (j - i > 1 && j < blocks.length && blocks[j].kind === 'para' && !blocks[j].make && blocks[j].top < blocks[j - 1].top + blocks[j - 1].height - 50 &&
        blocks.slice(i, j - 1).every(t => t.top + t.height <= blocks[j].top - 50) && blocks[j - 1].top > Math.max(...blocks.slice(i, j - 1).map(t => t.top + t.height)) + 300) j--;
    // [hwpx-cowork] 2026-12-29 위아래로 떨어진 표들은 한 문단에 묶지 않는다: 한/글은 붙인 문단의 글을 '표들 아래'가 아니라 처음 들어갈 수 있는 틈에 놓는다 — 표 둘 사이가 한 줄보다 넓자 소제목이
    //   제목 띠 위로 올라갔다(시험 문서 35쪽). 글을 붙이는 묶음은 글 높이의 0.8 배를 넘는 마지막 틈에서 나누고, 떼어 낸 앞 표들은 받침 줄(1pt)이 들어갈 틈마다 나눈다(뒤에 글이 없는 묶음은 그대로 — 나누면 뒤 표가 3~6pt 내려갔다)
    const gapAt = (from, to, room, first) => { let low = -Infinity, m = -1; for (let q = from; q < to; q++) { if (q > from && blocks[q].top - low >= room) { m = q; if (first) break; } low = Math.max(low, blocks[q].top + blocks[q].height); } return m; };
    { const t = j < blocks.length && blocks[j].kind === 'para' && !blocks[j].make ? blocks[j] : null, m = t ? gapAt(i, j, 0.8 * t.para.size) : -1; if (m > 0) { j = m; const q = gapAt(i, j, 100, true); if (q > 0) j = q; } }
    const group = blocks.slice(i, j);
    const top0 = Math.min(...group.map(t => t.top)), low = Math.max(...group.map(t => t.top + t.height));
    // 표 옆에 나란한 글(표 세로 범위 안에서 시작하는 다음 블록)이 있으면 위아래 배치가 그 글을 표 아래로 민다 — 그 표들은 글자처럼 둔다
    // 표 하나 옆에 글 문단이 나란하면(가로로 겹치지 않음) 어울림 — 원본 한/글 문서의 꼴. 표 위에서 시작한 바로 앞 글 문단에 붙이고(세로 = 표 위 − 문단 위),
    // 글은 제자리에 흐른다(어울림은 붙인 문단 글을 밀지 않는다). 한/글 2022 실측: 문단 기준 세로 자리가 음수면 0 으로 놓는다 — 뒤 문단에는 붙이지 않는다.
    if (j < blocks.length && blocks[j].top < low - 50 && group.length === 1 && blocks[j].kind === 'para' && !blocks[j].make) {
      const t = group[0], s = blocks[j], sx1 = Math.max(...s.para.lines.map(l => l.x1)), sx0 = Math.min(...s.para.lines.map(l => l.x0));
      const gap = Math.max(t.x0 - sx1, sx0 - (t.x0 + t.width));
      let k = i - 1; while (k >= 0 && blocks[k].hosted) k--;
      const h = k >= 0 && blocks[k].kind === 'para' && !hosts.has(blocks[k]) ? blocks[k] : null;
      if (gap > 100 && t.width != null && h && t.top - h.top >= 0 && t.top - h.top < 20000) {
        t.hosted = 'square'; (h.squares ||= []).push({ t, vo: t.top - h.top, gap });
        i = j - 1; continue;
      }
      // 앞에 붙일 글 문단이 없으면 표 자리에 제 받침 문단(1pt 고정 줄) — 어울림이라 그 줄은 밀리지 않고 표 옆에 선다
      if (gap > 100 && t.width != null) {
        t.squareOwn = gap; ctx.stats.squareTables = (ctx.stats.squareTables || 0) + 1;
        hosts.set(t, { tables: [t], top: t.top, low: t.top, own: true, square: true });   // 받침 줄은 표 위에 그대로
        i = j - 1; continue;
      }
    }
    if (j < blocks.length && blocks[j].top < low - 50) { i = j - 1; continue; }
    // [hwpx-cowork] 2026-12-28 한/글 2022 실측: 개체 바깥 여백은 32767 HU(327pt)까지만 따르고 넘으면 0 으로 놓는다 — 그보다 먼 글은 받침 문단의 간격으로(시험 문서 38쪽 한 줄이 표 바로 밑으로 올라갔다)
    const host = j < blocks.length && blocks[j].kind === 'para' && blocks[j].top - low <= 32000 ? blocks[j] : group[0];
    const own = host === group[0];
    if (group.length > 1) ctx.stats.tableGroups = (ctx.stats.tableGroups || 0) + 1;
    for (const t of group) { t.hosted = t !== host; t.vo = t.top - top0; t.below = own ? 0 : Math.max(0, host.top - low); }
    hosts.set(host, { tables: group, top: top0, low, own });
    i = j - 1;
  }
  blocks.forEach((b, i) => {
    const lastOne = !blocks.slice(i + 1).some(x => x.hosted !== 'square');
    const nb = blocks.slice(i + 1).find(x => x.hosted !== 'square');    // 어울림 표는 흐름에 자리를 차지하지 않는다
    let nextTop = !nb ? Math.max(region.y1, b.top + 1) : nb.top;
    if (lastOne && !tailFill) {
      // 마지막 블록 뒤는 비워 둔다: 표는 제 높이, 문단은 제 줄 간격만큼만
      const own = b.kind === 'table' ? b.height : (b.para.lines.length > 1 ? b.para.top + b.para.pitch * b.para.lines.length : b.para.top + Math.round(b.para.size * 1.0)) - b.top;
      nextTop = Math.min(nextTop, b.top + own);
    }
    if (b.hosted) return;                              // 다른 문단에 붙인 떠 있는 표
    const host = hosts.get(b);
    // 표가 앞에 붙은 문단: 문단 시작 = 표 위(앞 블록이 거기까지 채웠다), 글은 표 아래 + 바깥 여백 = 원래 자리
    if (host && !host.own) cursor = b.top + (cursor - host.top);
    const lead0 = lead();
    const hostXml = (host ? host.tables.map(t => t.make(t.squareOwn ? { vo: 0, ho: t.x0 - region.x0, wrap: 'SQUARE', side: Math.min(t.squareOwn - 50, 300) } : { vo: t.vo, ho: t.x0 - region.x0, below: t.below })).join('') : '') +
      (b.squares || []).map(q => q.t.make({ vo: q.vo, ho: q.t.x0 - region.x0, wrap: 'SQUARE', side: Math.min(q.gap - 50, 300) })).join('');
    if (b.squares) ctx.stats.squareTables = (ctx.stats.squareTables || 0) + b.squares.length;
    const e = lead0.e + hostXml, pb = lead0.pb;
    if (host) ctx.stats.floatTables = (ctx.stats.floatTables || 0) + host.tables.length;
    const drift = cursor - b.top;                      // 앞에서 못 맞춘 만큼(보통 0)
    if (host?.own) {
      // 받침 문단: 시작 = 표 위, 1pt 줄은 표 아래로 밀린다 → 다음 블록까지 남은 만큼은 문단 뒤 간격
      const after = blocks.slice(i + 1).find(x => x.hosted !== 'square' && !host.tables.includes(x));
      const end = after ? after.top : host.low + 100;
      out.push(X.para([X.run(null, emptyCp(after && !host.tables.some(t => t.split) ? 1000 : 0), e)], doc.pp({ line: 100, lineType: 'FIXED', next: Math.max(0, end - (host.low + drift) - 100) }), { pageBreak: pb }));
      cursor = Math.max(host.low + drift + 100, end + drift);
      return;
    }
    if (b.kind === 'table') {
      const h = b.height, avail = nextTop - (b.top + drift);
      const pp = doc.pp({ align: 'LEFT', left: Math.max(0, b.x0 - region.x0), line: 100, lineType: 'PERCENT', next: Math.max(0, avail - h) });
      out.push(X.para([X.run(null, emptyCp(h), e + (b.xml || b.make({ inline: true })))], pp, { pageBreak: pb }));
      cursor += h + Math.max(0, avail - h);
      return;
    }
    const p = b.para, n = p.lines.length, size = p.size;
    // [hwpx-cowork] 2026-12-18 사용자 지시 '줄 간격 변환 공식을 글자 크기와 이어 HU 까지' — 한/글 2022 PDF 실측: 줄 기준선은 600dpi 장치 칸(12 HU)으로
    //   반올림해 찍힌다(10pt 130% = 1300 HU → 1296, 11pt 150% = 1650 → 1644·1656, 8pt 100% = 800 → 804·792). 그래서 원래 줄 간격(= 글자 크기 × 비율)은
    //   'PDF 줄 사이 간격 ± 12 HU' 안에 있다 — 모든 줄 사이가 그 안에 드는 비율을 10 의 배수 → 5 의 배수 → 정수 차례로 고른다(예전: 첫 간격만 재고 0.4% 안만 받아
    //   1296·1644 를 고정 줄 간격으로 넣었다). 한 줄 문단은 다음 블록 위까지가 그 줄 간격(+ 문단 아래 간격)이다: 같은 방식으로 100~200% 안에서 고르고,
    //   남는 나머지(12 HU 안)는 문단 아래 간격으로 둔다(예전: 160·130·100% 가운데 드는 것 + 나머지는 아래 간격 — 150% 가 130% + 240 이 되었다).
    // 표 칸 안(squeeze)은 예전 길 그대로(사용자 결정 2026-12-18 — 표 크기가 같으면 칸 안 줄 간격은 합격): 칸 글 높이가 바뀌면 한/글이 행 높이를 다시 맞춰 표 아래 본문이 움직인다
    const exact = !squeeze;
    const lastTop = (n > 1 ? (exact ? topOf(p.lines[n - 1]) : p.top + p.pitch * (n - 1)) : p.top) + drift;
    const avail = nextTop - lastTop;                   // 마지막 줄이 쓸 수 있는 높이
    let lineType = 'FIXED', line, slot, byFormula = false;
    const plainNext = nb && nb.kind === 'para' && !nb.make && !hosts.has(nb) && !nb.squares;
    if (n > 1) {
      const gaps = p.lines.slice(1).map((l, k) => l.y - p.lines[k].y);
      const same = p.lines.every(l => l.size === size);
      // [hwpx-cowork] 2026-12-18 표 칸 안도 같은 공식(사용자 지시 '문서 전체'): 칸 줄 사이 간격 ± 12 HU 안의 비율(예전: 평균 간격 / 크기가 정수 ± 0.4% 안일 때만 — 1296 → 고정 1296, 1310 → 131%)
      const pct = exact || ctx.hwpGrid ? (same ? pickPct(size, gaps, 50, 300) : null) : (same && Math.abs(p.pitch / size * 100 - R(p.pitch / size * 100)) <= 0.4 && p.pitch / size >= 1 && p.pitch / size <= 3 ? R(p.pitch / size * 100) : null);
      if (pct && squeeze) { const m = (ctx.cellPcts ||= new Map()); const k = m.get(size) || new Map(); k.set(pct, (k.get(pct) || 0) + n); m.set(size, k); }
      if (pct) { lineType = 'PERCENT'; line = pct; slot = size * line / 100; byFormula = exact; }
      else { line = R(exact ? gaps.reduce((a, g) => a + g, 0) / gaps.length : p.pitch); slot = line; }
    } else {
      // [hwpx-cowork] 2026-12-30 한 줄 문단 안의 빈칸이 글보다 크면(14pt 글 앞의 16pt 빈칸 — 시험 문서 9쪽) 한/글의 줄 높이는 큰 쪽 × 비율이다.
      //   글 크기로 비율을 고르면(180%) 줄마다 1.8pt 씩 커져 쪽이 넘쳤다 — 큰 쪽으로 고른다(160%)
      const blank = exact ? Math.max(0, ...p.lines[0].segs.flatMap(q => q.runs || []).filter(r => r.text && !r.text.trim() && !r.script).map(r => r.size)) : 0, size = blank > p.size * 1.02 ? blank : p.size;
      // 다음 블록이 글 문단일 때만(표·표를 붙인 문단이면 PDF 의 다음 위 = 표 테두리라 줄 간격 밖의 여백이 섞인다 — 예전 길)
      // 다음이 표 등이면 간격에 그 개체의 바깥 여백이 섞여 비율을 잴 수 없다 — 예전 길. 같은 글자 모양 문단의 비율을 빌리는 길은 시험했다가 뺐다
      //   (이 문서는 같은 모양의 제목이 150·160·170% 로 갈린다 — 맞는 문단 2 늘고 틀린 문단 19 생김)
      let pct = exact && plainNext ? pickPct(size, [avail], 100, 200, 5) : null;   // 한 줄 문단은 근거가 간격 하나뿐 — 5 의 배수만(158% 같은 값은 다음 줄의 글자 크기 차이가 섞인 것)
      // [hwpx-cowork] 2026-12-18 표 칸 안 한 줄 문단: 같은 칸 다음 문단까지 간격 ± 12 HU 로 비율을 고르고(70~200%, 5 의 배수), 간격이 없으면(칸 마지막 문단)
      //   이 문서 칸 문단에서 PDF 로 잰 같은 크기 비율의 최빈값 — 그 줄이 칸 안 남은 높이에 들어갈 때만(행이 늘지 않게). 예전: 늘 100%
      // [hwpx-cowork] 2026-12-18 다음이 표(또는 표를 붙인 문단)면 간격 = 줄 간격 + 표 바깥 위 여백(한/글 기본 0.5mm = 141 HU — 정답지 '1) …' 12pt 150%: PDF 1944 = 1800 + 144)
      if (exact && ctx.hwpGrid && !pct && nb && !plainNext && process.env.PDF2_LS_TBL !== '0') pct = pickPct(size, [avail - 141], 100, 200, 5);
      let prior = null;
      if (squeeze && ctx.hwpGrid && !pct) {
        if (plainNext && !lastOne) pct = pickPct(size, [avail], 70, 200, 5);
        if (pct) { const m = (ctx.cellPcts ||= new Map()); const k = m.get(size) || new Map(); k.set(pct, (k.get(pct) || 0) + 1); m.set(size, k); }
        else prior = cellPrior?.(size) ?? null;
      }
      byFormula = pct != null && exact;
      // 칸 마지막 문단의 마지막 줄 간격은 칸 높이·가운데 맞춤에 들지 않는다(위 실측 — 다시 인쇄에서 y·쪽 그대로) → 남은 높이와 무관하게 빌린다
      const room = squeeze && lastOne && ctx.hwpGrid ? Infinity : avail + 1;
      const fit = pct ?? (prior != null && size * prior / 100 <= room ? prior : null) ?? [docPct, 130, 100].find(v => size * v / 100 <= avail + 1);
      if (fit) { lineType = 'PERCENT'; line = fit; slot = size * fit / 100; }
      else { line = Math.max(1, R(avail)); slot = line; }
    }
    const tabs = p.tabs?.length ? doc.tabPr(p.tabs) : 0;
    // [hwpx-cowork] 2026-12-17 한/글 2022 실측(시험 문서 95쪽 인쇄): 글머리 글자 폭 = Latin-1 코드(U+00A1 등) 반각 · 사용자 영역 U+F0xx 1em. 기호 글꼴 글머리는 이제 symbolPua 로 U+F0xx(원본 코드)라 1em
    const headSym = !!p.head && SYMBOL_FACE.test(resolveFont(p.head.run.font, ctx.fonts.get(p.head.run.font) || {}).face);
    const headChar = p.head && (headSym ? symbolPua(p.head.char) : p.head.char);
    const hc = headChar ? headChar.codePointAt(0) : 0;
    // 2026-12-18 시험 문서 27쪽 '·'(U+00B7, 맑은 고딕): 한/글은 0.5em 으로 잡는다(widthAdjust −336 이 글 시작을 글머리 + 264 로 — 다시 인쇄로 확인) — Latin-1 까지 반각
    const halfHead = !!headChar && hc < 0x100;   // 기호 글꼴 글머리는 symbolPua 로 사용자 영역 U+F0xx — 1em(시험 문서 51쪽 'Ÿ' 실측, 원본 U+F0A7 와 같은 꼴)
    // 글머리 글자도 원본처럼 문단 글꼴(첫 보통 글자의 글꼴)로 — Wingdings 글머리를 한/글이 스스로 대신 그린다
    const plainRun = headSym && SELF_FALLBACK_FACE.test(resolveFont(p.head.run.font, ctx.fonts.get(p.head.run.font) || {}).face)
      && p.lines.flatMap(l => l.segs.flatMap(s => s.runs)).find(r => !TYPE3(r.font) && !SYMBOL_FACE.test(resolveFont(r.font, ctx.fonts.get(r.font) || {}).face));
    // [hwpx-cowork] 2026-12-18 Type3 글머리(1쪽 '- 2024년 …' 의 '-' — 정답 휴먼명조 굵게·영문 HCI Poppy): 문단 첫 이름 있는 글꼴·굵게 + HFT 영문 글꼴(예전: 이름 없는 글꼴 → 함초롬돋움)
    const t3Named = p.head && TYPE3(p.head.run.font) && p.lines.flatMap(l => l.segs.flatMap(s => s.runs)).find(r => !TYPE3(r.font) && !SYMBOL_FACE.test(resolveFont(r.font, ctx.fonts.get(r.font) || {}).face));
    const headRun = p.head && (t3Named ? { ...p.head.run, font: t3Named.font, bold: p.head.run.bold || t3Named.bold, latinFace: text.hftOf(p.head.run) } : p.head.run);
    const bullet = p.head ? doc.bullet({ char: headChar, cp: text.cpOf(plainRun ? { ...headRun, font: plainRun.font } : headRun, 0), widthAdjust: p.head.gap - (halfHead ? p.head.size / 2 : p.head.size) })   // 한/글 2022 실측: 반각 글머리는 0.5em
      : p.icon ? doc.bullet({ image: p.icon.bin, textOffset: p.icon.off }) : 0;
    if (bullet) ctx.stats.bullets = (ctx.stats.bullets || 0) + 1;
    const runs = [];
    let pp;
    // 왼쪽 세로 막대 = 문단 왼쪽 테두리(자리 공식은 위 '문단 꾸밈' 주석)
    let nextGap = Math.max(0, avail - slot);   // 12 HU 안 나머지도 남긴다 — 다음 블록이 PDF 에서 잰 자리에 놓인다(지우면 본문 줄 y 같음 401 → 368)
    // [hwpx-cowork] 2026-12-18 문단 아래 간격이 이 문단 줄 간격의 정수 배(± 12 HU)면 원본은 같은 모양의 빈 문단이다(정답지: next 0 → 1800 = 12pt 150% 빈 줄) — 빈 문단으로 쓴다
    // [hwpx-cowork] 2026-12-18 칸 안 문단 아래 간격: 한/글 줄 높이 공식(정답지 lineseg 실측 — 줄 높이 = 크기 + (비율 − 100)% × 크기 를 4 HU 로 반올림: 11pt 150% → 1652,
    //   10pt 135% → 1352, 9pt 135% → 1216)으로 이 문단 끝을 셈하고, 다음 문단 위까지 나머지가 12 HU(PDF 기준선 칸) 안이면 0(정답지 칸 문단 next 0)
    if (squeeze && ctx.hwpGrid && lineType === 'PERCENT') {
      const hp = size + Math.round(size * (line - 100) / 400) * 4;
      const r = nextTop - (p.top + drift + hp * n);
      if (Math.abs(r) <= LINE_Q) nextGap = 0;
    }
    let blank = 0;
    if (exact && ctx.hwpGrid && process.env.PDF2_LS_BLANK !== '0' && lineType === 'PERCENT' && !p.bar && nextGap >= slot - LINE_Q) {
      const k = Math.round(nextGap / slot);
      if (k >= 1 && k <= 3 && Math.abs(nextGap - k * slot) <= LINE_Q) { blank = k; nextGap = Math.max(0, nextGap - k * slot); }
    }
    const edge = p.bar ? { border: doc.bf({ left: ['SOLID', X.borderWidth(p.bar.w), p.bar.color] }),
      boff: [R(region.x0 - p.bar.x), 0, R(b.top + drift - p.bar.y0), R(p.bar.y1 - (lastTop + slot + nextGap))] } : {};
    if (p.bar) ctx.stats.leadBars = (ctx.stats.leadBars || 0) + 1;
    // [hwpx-cowork] 2026-12-29 표 칸 안 양쪽 맞춤 문단도, 모든 줄이 원본과 같은 자리에서 나뉜다고 계산되면(wrapGuard.sure) 자연 흐름으로 낸다. 예전엔 늘 강제 줄 나눔이었는데, 한/글은 강제로 나눈 줄을
    //   양쪽으로 늘리지 않아 줄 가운데 글자가 12pt 까지 왼쪽에 찍혔고 고쳐 쓰기도 나빴다. 계산이 서지 않으면(폭을 모르는 글꼴 등) 예전대로 줄이 늘 위험이 없는 강제 줄 나눔이다
    const flowing = p.natural && ctx.wrap !== 'keep' && (!squeeze || (p.align === 'JUSTIFY' && process.env.PDF2_CELL_FLOW !== '0')) ? (() => {
      // 자동 줄바꿈 문단: 줄을 이어 한 문단으로(줄 끝이 낱말 경계면 빈칸, 낱말 가운데면 그대로). 폭·여백·자간이 원본과 같으면 한/글이 같은 자리에서 꺾는다.
      // 줄 잇기 빈칸: 한/글 PDF 는 줄 끝 빈칸을 싣지 않는다. 남은 자리가 다음 줄 첫 글자보다 넓으면 낱말 단위로 꺾인 줄(빈칸).
      // 남은 자리가 한 글자보다 좁으면 낱말 단위·글자 단위 어느 쪽인지 그 줄만으로는 모른다 — 문단의 다른 꺾임에 낱말 단위 증거가 있거나,
      // 꺾임이 하나뿐이면 낱말 단위로 본다(정답지: 본문의 긴 문단 121개 중 107개가 어절 단위 KEEP_WORD). 꺾임이 둘 넘는데 모두 한 글자보다
      // 좁고 빈칸이 늘어나 있지 않으면 글자 단위(BREAK_WORD) 문단이다.
      // [hwpx-cowork] 2026-12-29 줄 나눔(wrapjoin.js): 줄 끝에 다음 글자가 들어갈 자리가 남았으면 어절 단위, 아니면 글자 단위(한/글 기본). 문단에 증거가 없으면 문서의 흔한 꼴을 따른다
      const spaceOf = l => ctx.text.fontSpaceOf(l.segs.flatMap(q => q.runs).sort((u, v) => v.text.length - u.text.length)[0] || {}), ev = wrapEvidence(p, region.x1, ctx.wrapEdges || [], spaceOf);
      const wordWrap = ev.word > 0 ? ev.word >= 0.25 * ev.seen : !!ctx.docWordWrap && ev.seen < 3;
      const tokens = l => l.segs.map(q => q.text).join(' ').trim().split(/\s+/);
      const joinSpace = p.lines.map((l, k) => (!k ? '' : orphanMark(l, p.lines[k - 1]) ? '\n' : p.lines[k - 1].endSpace || wordWrap || ev.spaces.has(k) || spaceBetween(tokens(p.lines[k - 1]).at(-1), tokens(l)[0], ctx.vocab) ? ' ' : ''));
      // 글머리표 문단은 글 시작이 원본과 정확히 같아 여유가 없다 — 한/글의 글자 폭이 원본보다 조금만 넓어도 줄 끝 낱말이 넘어가 줄이 는다(시험 문서 61쪽).
      // 오른쪽으로 5pt 여유를 준다(한글 한 글자 폭보다 작아 낱말이 더 들어오지는 않는다). 음수 오른쪽 여백도 한/글이 받는다.
      // 오른쪽 여백: 가장 긴 줄 끝이 영역 끝에서 1em 안이면 원본은 영역 끝에서 꺾였다 → 0 (예전: 그 줄 끝 + 0.2pt 로 빠듯해 끝 낱말이 넘어갔다)
      const gapR = region.x1 - Math.max(p.rightEdge, ...p.lines.map(l => l.x1));
      const right = p.head ? (wordWrap ? gapR - 500 : gapR < size ? -60 : gapR - 60) : (gapR < size ? 0 : Math.max(0, gapR - 20));
      // [hwpx-cowork] 2026-12-17 최소 공백(문단 condense): 한/글은 양쪽 맞춤 줄의 빈칸을 늘리기만 한다 — 원본의 꺾인 줄(마지막 줄 빼고) 빈칸이 제 폭보다
      //   좁으면 원본 문단에 최소 공백이 있었다(그만큼 빈칸을 줄여 낱말을 더 넣었다). 그 비를 문단 condense 로(한/글 2022 실측: 시험 문서 95쪽 —
      //   condense 0 이면 '경기'가 다음 줄로 넘어가 줄이 하나 늘고 쪽이 넘쳤다). 관찰한 만큼만 준다(더 주면 원본보다 낱말이 더 들어갈 수 있다).
      let condense = 0;
      if (p.align === 'JUSTIFY') {
        const fs = ctx.text.fontSpaceOf(p.lines[0].segs.flatMap(q => q.runs).sort((a, b) => b.text.length - a.text.length)[0] || {});
        const rs = p.lines.slice(0, -1).flatMap(l => (l.spaceFit || []).map(([adv, half, own]) => adv / Math.max(1, fs ? own : half)));
        const shared = !p.cell && ctx.condenseBy?.get(ctx.spaceKeyOf(p.lines[0]));
        if (shared != null && shared !== false) condense = shared; else if (rs.length >= 2) { const shrink = 1 - Math.min(...rs); if (shrink > 0.02) condense = Math.min(75, Math.ceil(shrink * 100) + 1); }
      }
      const guard = (p.align === 'JUSTIFY' || p.align === 'LEFT' && process.env.PDF2_WRAP_GUARD_LEFT !== '0') && process.env.PDF2_WRAP_GUARD !== '0' ?   // 2026-12-30 왼쪽 맞춤도 — 줄 끝 낱말이 0.5pt 차이로 다음 줄로 넘어갔다(시험 문서 3쪽 ※ 주석)
        wrapGuard(p.lines, { end: region.x1 - right, starts: p.head ? null : p.lines.map((_, k) => region.x0 + p.left + (k ? Math.max(0, -(p.indent || 0)) : Math.max(0, p.indent || 0))), joins: joinSpace, wordWrap, tight: condense / 100, measure: text.measure, ragged: p.align === 'LEFT' }) : null;
      return { wordWrap, joinSpace, right, condense, guard };
    })() : null;
    if (flowing && (!squeeze || flowing.guard?.sure)) {
      const { wordWrap, joinSpace, right, condense, guard } = flowing;
      pp = doc.pp({ align: p.align, left: p.left, indent: p.indent || 0, right, line, lineType, next: nextGap, wordWrap, bullet, condense, ...edge });
      if (condense) ctx.stats.condensed = (ctx.stats.condensed || 0) + 1;
      if (squeeze) ctx.stats.cellFlow = (ctx.stats.cellFlow || 0) + 1;
      if (guard?.more.some(Boolean)) ctx.stats.wrapGuard = (ctx.stats.wrapGuard || 0) + guard.more.filter(Boolean).length;
      p.lines.forEach((l, k) => runs.push(...text.lineRuns(l, { lead: joinSpace[k], extra: k ? '' : e, more: guard?.more[k] || 0 })));
      ctx.stats.naturalParas++;
    } else {
      // [hwpx-cowork] 2026-12-18 고침 cell-HU: 표 칸(한/글 PDF) 여러 줄 문단은 줄 끝이 칸 끝에 닿으면 양쪽 맞춤 그대로(정답지 JUSTIFY 89 곳이 LEFT 였다)
      let align = p.align === 'JUSTIFY' && !(p.cell && p.hwpGrid) ? 'LEFT' : p.align;      // 줄을 PDF 자리에서 나눴으므로 왼쪽 맞춤(양쪽 맞춤은 자동 줄바꿈일 때만)
      // [hwpx-cowork] 2026-12-18 고침 X-para: 한 줄 왼쪽 맞춤 문단은 양쪽 맞춤으로(한/글 기본값 — 정답지 2쪽 '□ …' 한 줄 문단 넷. 한 줄은 마지막 줄이라 찍힌 꼴은 같다)
      if (n === 1 && align === 'LEFT' && !p.tabs?.length && p.hwpGrid) align = 'JUSTIFY';
      pp = doc.pp({ align, left: p.left, indent: p.indent || 0, right: p.rightGap || 0, line, lineType, next: nextGap, tab: tabs, squeeze: squeeze || !!(p.centered && (p.left || p.rightGap)) || (n === 1 && !p.tabs?.length), bullet, ...edge });
      // [hwpx-cowork] 2026-12-30 제자리에 놓는 슬라이드 글: 낱말 사이가 글꼴 빈칸과 다르면(0.23em ↔ 0.35em) 뒤 글자가 6pt 까지 밀렸다 — 줄의 폭이 원본과 같도록 자간을 고르게 나눠 준다(±6% 안, 폭을 아는 글꼴만)
      const fitted = l => { if (!ctx.slides || p.tabs?.length || l.segs.length !== 1) return 0; const m = text.measure(l, 0); if (!m || m.length < 4) return 0; const W = m.reduce((a, q) => a + q.w, 0), d = Math.round(((l.x1 - l.x0) / W - 1) * 100) / 100; return Math.abs(d) <= 0.06 ? d : 0; };
      // [hwpx-cowork] 2026-12-30 줄마다 강제로 나눈 본문 문단: 자간은 run 마다 정수 % 라 꽉 찬 줄이 끝 글자 하나만큼 넘치면 그 글자만 든 줄이 생긴다(시험 문서 2쪽 — 줄 셋이 늘어 쪽이 넘쳤다).
      //   넘칠 줄만 자간을 4% 안에서 줄인다(wrapGuard 의 강제 줄 규칙과 같은 여유). 폭을 모르는 글꼴·탭 줄은 그대로
      const held = l => {
        if (ctx.slides || squeeze || n < 2 || p.tabs?.length || p.centered || !/^(LEFT|JUSTIFY)$/.test(align) || l.segs.length !== 1) return 0;
        const room = d => { const m = text.measure(l, d); if (!m) return null; const i = m.findIndex(q => q.ch !== ' '); return region.x1 - (p.rightGap || 0) - l.x0 - m.slice(Math.max(0, i)).reduce((a, q) => a + q.w, 0); }, r = room(0), need = 0.12 * l.size;
        if (r == null || r >= need || r < -1.5 * l.size) return 0;
        const d = [-0.01, -0.02, -0.03, -0.04].find(q => room(q) >= need) || 0; if (d) ctx.stats.lineHeld = (ctx.stats.lineHeld || 0) + 1; return d;
      };
      p.lines.forEach((l, k) => runs.push(...text.lineRuns(l, { tabs: !!p.tabs?.length, lead: k ? '\n' : '', extra: k ? '' : e, more: fitted(l) || held(l) })));
    }
    out.push(X.para(runs, pp, { pageBreak: pb }));
    for (let k = 0; k < blank; k++) out.push(X.para([X.run(null, doc.cp({ size: R(size) }))], doc.pp({ align: 'JUSTIFY', left: p.left, line, lineType })));
    if (blank) ctx.stats.blankParas = (ctx.stats.blankParas || 0) + blank;
    cursor = lastTop + slot + Math.max(0, avail - slot);
  });
  return out;
}

// ---------- 용지 ----------
// 한/글 용지 크기(HWPUNIT). 한/글 2022 실측: PDF 로 인쇄하면 MediaBox 를 pt 정수로 버려 적는다(A4 59528×84188 → [0 0 595 841]).
// 그래서 PDF 크기가 표준 용지보다 작고 1pt 안이면 그 용지의 정확한 HU 로 둔다(가로 놓기도).
const PAPERS = { A3: [84188, 119055], A4: [59528, 84188], A5: [41952, 59528], B4: [72852, 103180], B5: [51592, 72852], Letter: [61200, 79200], Legal: [61200, 100800] };
export function paperHU(w, h) {
  for (const [name, [pw, ph]] of Object.entries(PAPERS)) for (const [a, b] of [[pw, ph], [ph, pw]]) {
    if (w <= a + 5 && a - w < 100 && h <= b + 5 && b - h < 100) return { W: a, H: b, paper: name };
  }
  return { W: R(w), H: R(h), paper: null };
}

// [hwpx-cowork] 2026-12-18 한/글 2022 PDF 실측(시험 문서 원본 HWPX ↔ 원본 PDF, 사용자 지시 '표 크기가 비례해 잘못 그려지는 것은 변환 버그 — 다 고쳐'):
//   한/글은 용지(A4 59528×84188 HU)를 pt 정수로 버린 MediaBox(595×841) 안에 600dpi 장치 칸(12 HU) 수 = 내림(MediaBox HU / 12) 로 줄여 그린다 —
//   선·상자·그림(그리기)은 그 축척이 걸린 자리(쪽 왼쪽 위가 원점: 표 위 선 29412 → 29379.9, 아래 선 47820 → 47767.7 = × 0.99891 = 84096/84188),
//   글자는 걸리지 않은 자리(정답 문단 기준선과 PDF 기준선 차이가 쪽 위·아래 모두 −5~−6 HU 로 같다)에 찍는다. 그래서 그리기 좌표만 용지 HU 로 되돌린다
//   (예전: 표 폭 −25~−34 · 높이 −0.1% 로 작아지고 다시 인쇄하면 또 줄어 쪽 아래로 갈수록 표 선이 −84 HU 까지 올라갔다). 표준 용지 크기 PDF 에만.
function unscaleDrawings(scene, stats) {
  const { W, H, paper } = paperHU(scene.width, scene.height);
  if (!paper) return;
  const dw = Math.floor(scene.width / 12) * 12, dh = Math.floor(scene.height / 12) * 12;
  const sx = W / dw, sy = H / dh;
  if (Math.abs(sx - 1) > 0.003 || Math.abs(sy - 1) > 0.003 || (sx === 1 && sy === 1)) return;
  // 글자가 12 HU 칸 위에 있어야(한/글 2022: 글자는 축척 없이 장치 칸에 찍음) — 한/글 2014 PDF 처럼 쪽 전체(글자까지)에 축척 행렬이 걸린 PDF 는
  //   글자도 같은 축척이라 그리기만 되돌리면 둘이 어긋난다(시험 문서: 1pt 86.0 → 82.7%) — 그대로 둔다
  const ys = scene.chars.filter(c => c.c && c.c.trim() && !c.ocr).map(c => c.y);   // OCR 로 읽은 글자(윤곽에서 — 그리기 좌표)는 세지 않는다(2026-12-21)
  if (ys.length < 5 || ys.filter(y => Math.abs(y / 12 - Math.round(y / 12)) < 0.02).length < 0.9 * ys.length) return;
  const pt = q => { q[0] *= sx; q[1] *= sy; };
  const bx = b => { if (b) { b.x0 *= sx; b.x1 *= sx; b.y0 *= sy; b.y1 *= sy; } };
  const seen = new Set();
  const once = (o, f) => { if (o && !seen.has(o)) { seen.add(o); f(o); } };
  for (const p of scene.paths) {
    for (const sub of p.subs || []) {
      for (const q of sub.pts || []) once(q, pt);
      for (const g of sub.segs || []) for (const k of ['a', 'b', 'c1', 'c2']) once(g[k], pt);
    }
    once(p.box, bx); once(p.clip, bx);
    if (p.lw) p.lw *= Math.sqrt(sx * sy);
  }
  for (const im of scene.images) {
    once(im.box, bx); once(im.clip, bx);
    if (im.m) im.m = [im.m[0] * sx, im.m[1] * sy, im.m[2] * sx, im.m[3] * sy, im.m[4] * sx, im.m[5] * sy];
  }
  (stats.unscale ||= { sx, sy, pages: 0 }).pages++;
}

// [hwpx-cowork] 2026-12-18 나중에 그린 불투명 채움에 덮인 글자는 보이지 않는 글자다 — 뺀다(시험 문서 장 표지: 그림자 사각형에 든 'Ⅰ' 이 흰 사각형에 덮여 있다.
//   예전엔 그 글자가 본문 글로 나와 틀 안 왼쪽에 작은 'Ⅰ' 이 보였다). 무늬·반투명 채움과 작은 조각(3pt 아래)은 덮개로 보지 않는다.
function dropCoveredChars(scene, stats) {
  const covers = scene.paths.filter(p => p.fill && !p.pattern && (p.alpha ?? 1) >= 0.999 && p.box.x1 - p.box.x0 >= 300 && p.box.y1 - p.box.y0 >= 300);
  if (!covers.length) return;
  // [hwpx-cowork] 2026-12-28 네모가 아닌 도형은 바깥 네모가 아니라 실제 모양으로 본다 — 가는 사선 띠의 바깥 네모가 쪽 절반을 덮어 제목이 통째로 지워졌다(시험 문서 21쪽)
  const within = (p, x0, y0, x1, y1) => shapeHas(p, [[(x0 + x1) / 2, (y0 + y1) / 2], [x0, y0], [x1, y0], [x0, y1], [x1, y1]]);
  const inBox = (b, x0, y0, x1, y1) => !b || (b.x0 <= x0 + 1 && b.x1 >= x1 - 1 && b.y0 <= y0 + 1 && b.y1 >= y1 - 1);
  const before = scene.chars.length;
  scene.chars = scene.chars.filter(c => {
    if (c.z == null || c.vertical) return true;
    const x0 = Math.min(c.x, c.x + (c.w || 0)), x1 = Math.max(c.x, c.x + (c.w || 0)), y0 = c.y - 0.7 * c.size, y1 = c.y;
    return !covers.some(p => p.z > c.z && inBox(p.box, x0, y0, x1, y1) && inBox(p.clip, x0, y0, x1, y1) && within(p, x0, y0, x1, y1));
  });
  if (scene.chars.length < before) stats.coveredChars = (stats.coveredChars || 0) + before - scene.chars.length;
}

// ---------- 표 ----------
function tableXml(ctx, g, mt = 0, mb = mt) {   // mt·mb: 쪽을 넘는 표의 바깥 위·아래 여백
  const { doc } = ctx;
  const colW = g.xs.slice(1).map((v, i) => v - g.xs[i]), rowH = g.ys.slice(1).map((v, i) => v - g.ys[i]);
  const rows = rowH.map(() => []);
  const tiny = doc.cp({ size: 100 });
  // [hwpx-cowork] 2026-12-18 칸 문단 줄 간격 비율의 이웃 근거: 칸마다·표마다 PDF 로 잰 비율(여러 줄 문단의 줄 사이, 같은 칸 다음 문단까지의 간격 ± 12 HU) 최빈값.
  //   칸 마지막 한 줄 문단은 줄 간격이 PDF 에 보이지 않는다(한/글은 칸 안 가운데 맞춤에 마지막 줄 간격을 넣지 않는다 — 이 PDF 칸 2773 개 below − above 가 ±20 HU 안)
  //   → 같은 칸 → 같은 표 → 문서 칸 문단 차례로 같은 크기의 잰 비율을 빌린다.
  const tally = (m, size, v, n) => { const k = m.get(size) || new Map(); k.set(v, (k.get(v) || 0) + n); m.set(size, k); };
  const modeOf = (m, size) => { const k = m?.get(size); return k ? [...k].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0] : null; };
  const tPcts = new Map(), cPcts = new Map();
  if (ctx.hwpGrid) for (const c of g.cells) {
    const m = new Map(); cPcts.set(c, m);
    (c.paras || []).forEach((q, i) => {
      const n = q.lines.length;
      if (n > 1 && q.lines.every(l => l.size === q.size)) { const v = pickPct(q.size, q.lines.slice(1).map((l, k) => l.y - q.lines[k].y), 50, 300); if (v) { tally(m, q.size, v, n); tally(tPcts, q.size, v, n); } }
      const nx = c.paras[i + 1];
      if (n === 1 && nx) { const v = pickPct(q.size, [nx.top - q.top], 70, 200, 5); if (v) { tally(m, q.size, v, 1); tally(tPcts, q.size, v, 1); } }
    });
  }
  for (const c of [...g.cells].sort((a, b) => a.r - b.r || a.c - b.c)) {
    const cellPrior = size => modeOf(cPcts.get(c), size) ?? modeOf(tPcts, size) ?? modeOf(ctx.cellPcts, size);
    const B = c.borders;
    const bf = doc.bf({ left: X.borderOf(B.l), right: X.borderOf(B.r), top: X.borderOf(B.t), bottom: X.borderOf(B.b),
      fill: tone(c.fill, c.alpha), hatch: c.hatch || null, image: (c.imageBmp && c.imageBmp()) || c.image || null,
      slash: c.slash ? [c.slash.double ? 'DOUBLE_SLIM' : 'SOLID', X.borderWidth(c.slash.lw), c.slash.color] : null, backSlash: c.backSlash ? [c.backSlash.double ? 'DOUBLE_SLIM' : 'SOLID', X.borderWidth(c.backSlash.lw), c.backSlash.color] : null });
    const w = c.x1 - c.x0, h = c.y1 - c.y0;
    const sd = c.side || 0, sl = c.sideL ?? sd;   // 왼쪽 여백 sl 은 칸 왼쪽에 붙은 글의 시작까지(page.js cell-HU)
    let paras, valign = 'CENTER', margin = [sl, sd, 0, 0];
    if (c.paras?.length) {
      const blocks = c.paras.map(p => ({ kind: 'para', para: p, top: p.top, x0: p.lines[0].x0 }));
      const firstTop = c.paras[0].top, last = c.paras.at(-1), lastLine = last.lines.at(-1);
      const contentBottom = topOf(lastLine) + lastLine.size;
      const above = firstTop - c.y0, below = c.y1 - contentBottom;
      const centered = Math.abs(above - below) <= Math.max(150, 0.45 * c.paras[0].size) || above < 0;
      if (centered) {
        // 가운데 맞춤: 내용 높이 = 첫 줄 위 ~ 마지막 줄 글자 아래. 마지막 줄 자리는 글자 높이만큼만.
        // [hwpx-cowork] 2026-12-18 시험 문서 38→39쪽: 위아래 안 여백 = 남는 높이 안에서 한/글 기본 0.5mm(141 HU)까지 — 가운데 맞춤이라 글 자리는 그대로다.
        //   한/글은 쪽 끝에서 행을 나눌 때 '위 여백 + 첫 줄'이 들어가야 나눈다: 여백이 0 이면 원본이 행째 다음 쪽으로 넘긴 행을 쪽 끝에서 나눴다
        //   36 = 한/글이 잡는 내용 높이와 어림의 차이 여유(여백이 행을 늘리지 않게 — 26·39·46쪽 실측)
        if (c.cs >= 1 && !c.image) { const vm = Math.max(0, Math.min(141, Math.floor((h - (contentBottom - firstTop)) / 2) - 36)); margin = [sl, sd, vm, vm]; }
        paras = flow(ctx, { x0: c.x0 + sl, x1: c.x1 - sd, y0: firstTop, y1: contentBottom }, blocks, { docPct: 100, squeeze: true, tailFill: true, cellPrior });
      } else {
        valign = 'TOP';
        margin = [sl, sd, Math.max(0, above), 0];
        paras = flow(ctx, { x0: c.x0 + sl, x1: c.x1 - sd, y0: firstTop, y1: Math.min(c.y1, contentBottom) }, blocks, { docPct: 100, squeeze: true, tailFill: true, cellPrior });
      }
    } else {
      // [hwpx-cowork] 2026-12-28 빈 칸: 칸 높이에 들어가는 가장 큰 글자(10pt 까지, 1pt 단위) — 더 크면 행이 커진다
      const fit10 = Math.max(100, Math.min(1000, Math.floor(h / 100) * 100));
      paras = [X.para([X.run(null, doc.cp({ size: fit10 }))], doc.pp({ line: 100, lineType: fit10 >= 1000 ? 'PERCENT' : 'FIXED' }))];
    }
    // [hwpx-cowork] 2026-12-29 안 여백의 합이 칸 폭보다 크면 한/글이 그 열을 넓혀 표 전체가 밀린다(사업계획서 8쪽: 3pt 막대 칸이 10pt 로, 카드 사이 8pt 틈도 넓어졌다) — 빈 칸은 0, 글이 든 칸은 폭 안으로 줄인다
    if (margin[0] + margin[1] > 0.6 * w) { const f = paras.length && c.lines?.length ? 0.6 * w / (margin[0] + margin[1]) : 0; margin = [Math.floor(margin[0] * f), Math.floor(margin[1] * f), margin[2], margin[3]]; }
    rows[c.r].push(X.cell(paras, c.c, c.r, w, h, bf, { cs: c.cs, rs: c.rs, valign, margin, header: c.r < (g.headerRows || 0) }));
  }
  ctx.stats.tables++;
  ctx.stats.cells += g.cells.length;
  ctx.stats.diagonals += g.cells.filter(c => c.slash || c.backSlash).length;
  ctx.stats.hatchCells += g.cells.filter(c => c.hatch).length;
  // 떠 있는 표(원본 한/글 문서의 꼴: 위아래 배치·세로는 문단 기준·가로는 단 기준) — 자리는 흐름이 정한다
  return ({ vo = 0, ho = 0, below = 0, inline = false, wrap = 'TOP_AND_BOTTOM', side = 0, paper = null } = {}) => paper ? X.table(doc, rows, colW, rowH, { wrap: 'IN_FRONT_OF_TEXT', pageBreak: 'NONE', p: X.paperPos(paper.x, paper.y) }).replace('zOrder="1"', `zOrder="${paper.z}"`) : X.table(doc, rows, colW, rowH, inline ? { repeatHeader: !!g.headerRows } : { wrap, repeatHeader: !!g.headerRows, pageBreak: g.joinedTo != null && (g.rowsKept || !g.rowsRun) ? 'TABLE' : 'CELL',
    // 겹침 허용: 한/글 2022 실측 — 허용하지 않으면 칸 위에 얹힌 그림(아이콘)을 피해 표를 아래로 옮긴다(대조 문서 2쪽 20pt). PDF 는 이미 겹친 그대로다.
    //   표가 본문 왼쪽 여백보다 왼쪽이면 가로는 종이 기준으로([hwpx-cowork] 2026-12-28 디자인 쪽 → 2026-12-29 모든 쪽): 한/글 2022 실측 — COLUMN·PAGE·PARA 의 음수 자리는 flowWithText 가 0 이어도 0 으로
    //   당겨지고(설문지 표 14개가 2.1pt 씩 오른쪽), PAPER 만 제자리에 서면서 쪽을 넘는 나눔도 같다
    p: X.pos({ treat: 0, vrel: 'PARA', hrel: ho < -10 ? 'PAPER' : 'COLUMN', vo, ho: ho < -10 ? g.x0 : Math.max(0, ho), flow: 1, overlap: 1 }), margin: [side, side, inline ? 0 : mt, inline ? below : Math.max(below, mb)] });
}

// ---------- 떠 있는 개체 ----------
// 개체의 위 차례 = 그 개체에서 가장 나중에 그린 조각(그림 덩이는 여러 조각) — 겹친 글과의 앞뒤는 이것으로 본다
const zTop = f => { const zs = (f.items || []).map(d => d.z ?? d.path?.z).filter(z => z != null); return zs.length ? Math.max(f.z ?? 0, ...zs) : (f.z ?? 0); };
// 겹침 차례(zOrder) = PDF 그리기 차례. 글상자는 보통 글 앞 층이지만, PDF 가 그 글보다 나중에 그린 조각(그 글 자리를 덮는 크기)이 있으면
// (장 표지의 흰 상자에 가려진 작은 장 번호) 글상자를 글 뒤 층으로 내리고 덮는 개체를 그 위 차례에 둔다 — 본문 글·다른 글상자는 그대로 위.
// 순위는 1000 걸음(차트가 낱 개체로 돌아갈 때 그 사이에 넣는다).
const partBox = d => d.path?.box || d.box || d;
// [hwpx-cowork] 2026-12-28 점들이 모두 채운 도형의 실제 모양 안인가(가로·세로 네모는 바깥 네모로 충분하다)
const shapePolys = new WeakMap();
function shapeHas(p, points) {
  if (!p.subs?.length && !p.pts?.length) return true;
  if (p.subs?.length === 1 && p.subs[0].segs.length <= 5 && p.subs[0].segs.every(g => g.t === 'L' && (Math.abs(g.a[0] - g.b[0]) < 5 || Math.abs(g.a[1] - g.b[1]) < 5))) return true;
  if (!shapePolys.has(p)) shapePolys.set(p, p.subs?.length ? pathPolys(p) : [p.pts]);
  const polys = shapePolys.get(p);
  return points.every(([x, y]) => {
    let w = 0;
    for (const q of polys) for (let i = 0; i < q.length; i++) { const [ax, ay] = q[i], [bx, by] = q[(i + 1) % q.length]; if ((ay <= y) !== (by <= y) && ax + (y - ay) / (by - ay) * (bx - ax) > x) w += p.even ? 1 : by > ay ? 1 : -1; }
    return p.even ? (w & 1) === 1 : w !== 0;
  });
}
function rankFloats(list, base = 0, step = 1000) {
  list = [...list];
  for (const b of list) {
    if (b.kind !== 'textbox' || b.z == null) continue;
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, area = (b.x1 - b.x0) * (b.y1 - b.y0);
    for (const f of list) {
      if (f === b || f.kind === 'textbox' || f.kind === 'textart' || f.kind === 'parabox' || f.kind === 'tablebox') continue;   // [hwpx-cowork] 2026-12-29 글 문단·표 상자는 가리는 그림이 아니다(카드뉴스 10쪽: 첫 글머리가 제 문단 상자에 '가렸다'고 글 뒤로 내려가 바탕에 묻혔다)
      const parts = f.items?.length ? f.items : [f];
      // [hwpx-cowork] 2026-12-30 카드뉴스·인포그래픽: 가장자리가 스러지는 그림(투명 가림)은 글을 가리지 않는다 — 가린다고 보면 원본에서 읽히던 글이 지도 밑으로 갔다(인포그래픽)
      const cover = parts.filter(d => { const z = d.z ?? d.path?.z, q = partBox(d), e = d.path || d.src || d; if (f.cards && (e.fades?.length || e.veils?.length || (e.alpha ?? 1) < 0.5)) return false;
        return z > b.z && Math.min(q.x0, q.x1) < cx && Math.max(q.x0, q.x1) > cx && Math.min(q.y0, q.y1) < cy && Math.max(q.y0, q.y1) > cy &&
          Math.abs((q.x1 - q.x0) * (q.y1 - q.y0)) >= area && shapeHas(d.path || d, [[cx, cy]]); }).map(d => d.z ?? d.path?.z);
      if (cover.length) { b.back = true; f.zKey = Math.max(f.zKey ?? -Infinity, Math.max(...cover)); }
    }
  }
  // 글 뒤 층으로 내린 글상자 위에 놓이는 그림은 투명 바탕으로 — 불투명 바탕이면 도형이 닿지 않은 글까지 가린다
  for (const f of list) if (f.kind === 'art' && f.ground && list.some(b => b.back && (b.z ?? 0) <= (f.zKey ?? f.z ?? 0) && b.x0 < f.x1 && b.x1 > f.x0 && b.y0 < f.y1 && b.y1 > f.y0)) f.ground = null;
  const order = list.map(f => ({ f, k: f.zKey ?? (f.z ?? 0) })).sort((a, c) => a.k - c.k);
  order.forEach((o, i) => { o.f.rank = base + (i + 1) * step; });
  return order;
}
// [hwpx-cowork] 2026-12-28 한/글은 투명 배경 그림을 점무늬로 인쇄해 가는 글자·선이 흐려진다(시험 문서 — 글자를 도형으로 그린 PDF). 밑에 그린 것이 없는 그림 덩이는 흰 바탕,
//   단색 사각형 하나 위에만 놓인 것은 그 색 바탕의 불투명한 그림으로 낸다. 쪽 꾸밈(머리말·바탕쪽)이나 다른 것이 밑에 있으면 예전대로 투명하게.
function solidArt(floats, furn, { chars = [], tables = [] } = {}) {
  const box = f => ({ x0: Math.min(f.x0, f.x1), y0: Math.min(f.y0, f.y1), x1: Math.max(f.x0, f.x1), y1: Math.max(f.y0, f.y1) });
  const lap = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 5 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 5;
  // 바로 밑에 놓인 것이 다른 그림 덩이면 한 장으로 합친다(차례는 그림 안에서 PDF 차례 그대로)
  for (let again = true; again;) {
    again = false;
    for (const f of floats) {
      if (f.kind !== 'art' || f.front || !f.items || f.cut) continue;
      const b = box(f), t = floats.filter(q => q !== f && q.kind !== 'textbox' && q.kind !== 'parabox' && q.kind !== 'textart' && (q.z ?? 0) <= (f.z ?? 0) && lap(b, box(q))).sort((p, q) => (q.z ?? 0) - (p.z ?? 0))[0];
      if (!t || t.kind !== 'art' || t.front || !t.items || t.cut) continue;
      const c = box(t), top = Math.max(...t.items.map(d => d.z ?? d.path?.z ?? 0));
      // 밑 그림의 조각과 이 그림 사이에 그린 다른 개체가 합친 자리에 걸치면 그대로 둔다
      const u = { x0: Math.min(b.x0, c.x0), y0: Math.min(b.y0, c.y0), x1: Math.max(b.x1, c.x1), y1: Math.max(b.y1, c.y1) };
      if (floats.some(q => q !== f && q !== t && q.kind !== 'art' && (q.z ?? 0) > (t.z ?? 0) && (q.z ?? 0) < Math.max(top, f.z ?? 0) && lap(u, box(q)))) continue;
      t.items = [...t.items, ...f.items]; Object.assign(t, u);
      floats.splice(floats.indexOf(f), 1); again = true; break;
    }
  }
  const flat = floats.flatMap(f => (f.kind === 'chart' && f.fallback ? f.fallback : [f]));
  for (const f of flat) {
    const pic = f.kind === 'image' && !!f.image?.bin?.ground;
    if ((f.kind !== 'art' && !pic) || f.front) continue;
    const b = box(f);
    // [hwpx-cowork] 2026-12-30 차트로 묶어 한 장으로 내는 개체는 통째로 이 그림 밑에 놓인다 — 그 안에 이 그림보다 나중에 그린 것(쪽 아래 띠)이 있으면 바탕을 칠하지 않는다(시험 문서 92쪽: 비스듬한 사진이 띠를 더 가렸다)
    if (floats.some(c => c.kind === 'chart' && c.fallback && !c.fallback.includes(f) && (c.z ?? 0) <= (f.z ?? 0) && c.fallback.some(q => (q.z ?? 0) > (f.z ?? 0) && lap(b, box(q))))) continue;
    // 그림은 밑에 글이나 표가 있으면 그대로 투명하게(바탕을 칠하면 가린다)
    if (pic && (tables.some(t => lap(b, t)) || chars.some(c => !c.space && (c.z ?? 0) < (f.z ?? 0) && c.x + c.w / 2 > b.x0 && c.x + c.w / 2 < b.x1 && c.y - 0.35 * c.size > b.y0 && c.y - 0.35 * c.size < b.y1))) continue;
    // [hwpx-cowork] 2026-12-29 쪽 꾸밈이 이 그림을 통째로 품는 단색 상자들뿐이면(바탕쪽의 흰 바탕 — 시험 문서) 그 색을 바탕으로 쓴다: 투명 그림은 한/글이 점무늬로 그려 '01' 의 가는 획이 사라졌다
    const on = furn.filter(q => lap(b, q.box));
    if (on.some(q => !(q.kind === 'boxes' && q.o.fill && !q.o.stroke && !q.o.radius && (q.o.alpha ?? 1) >= 0.99 && (q.o.z ?? 0) < (f.z ?? 0) && q.box.x0 <= b.x0 && q.box.y0 <= b.y0 && q.box.x1 >= b.x1 && q.box.y1 >= b.y1))) continue;
    const base = on.sort((p, q) => (q.o.z ?? 0) - (p.o.z ?? 0))[0]?.o.fill || '#FFFFFF';
    const under = flat.filter(q => q !== f && q.kind !== 'textbox' && q.kind !== 'parabox' && q.kind !== 'textart' && (q.z ?? 0) <= (f.z ?? 0) && lap(b, box(q))).sort((p, q) => (q.z ?? 0) - (p.z ?? 0));
    if (!under.length) { f.ground = base; continue; }
    const t = under[0], c = box(t);
    if (t.kind === 'rect' && t.fill && !t.seeThrough && !t.hatch && !t.radius && (t.alpha ?? 1) >= 0.99 && c.x0 <= b.x0 && c.y0 <= b.y0 && c.x1 >= b.x1 && c.y1 >= b.y1) f.ground = t.fill;
    // 단색 원·다각형·둥근 상자 안에 네 모서리까지 들어간 것도 그 색으로
    else if (c.x0 <= b.x0 && c.y0 <= b.y0 && c.x1 >= b.x1 && c.y1 >= b.y1 && /^(ellipse|polygon|rect)$/.test(t.kind) && t.fill && t.src?.subs?.length && !t.seeThrough && !t.hatch && (t.alpha ?? t.src.alpha ?? 1) >= 0.99 && shapeHas(t.src, [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]])) f.ground = t.fill;
  }
}
// [hwpx-cowork] 2026-12-28 한/글은 종이 왼쪽·위 밖(음수 자리)의 개체를 0 으로 당겨 놓는다(2022 실측: 시험 문서 21쪽 −35pt 그림이 34pt 오른쪽에 찍혔다) — 종이 밖 부분은 잘라 낸다
async function floatXml(ctx, f, org = null) {
  if (f.x0 < -20 || f.y0 < -20) {
    if (f.kind === 'rect' && !f.radius) { f = { ...f, x0: Math.max(0, f.x0), y0: Math.max(0, f.y0) }; if (f.x1 - f.x0 < 10 || f.y1 - f.y0 < 10) return ''; }
    else if ((f.kind === 'ellipse' || f.kind === 'polygon') && f.src) f = { ...f, kind: 'art', items: [f] };
  }
  const { doc, text, stats } = ctx;
  // 한/글 2022 실측: 머리말 안의 '종이 기준' 개체는 (왼쪽 여백, 위 여백)만큼, 꼬리말 안은 (왼쪽 여백, 꼬리말 영역 위)만큼 밀려 그려진다 — 그만큼 빼서 준다.
  const P = org ? (x, y) => X.paperPos(x - org.x, y - org.y) : X.paperPos;
  const w = f.x1 - f.x0, h = f.y1 - f.y0;
  // 표 위에 놓인 개체(칸 안 아이콘·그림)는 글 앞으로 — 글 뒤로 두면 칸 배경에 가린다
  const o = { z: f.rank ?? Math.min(R(f.z ?? 0), 60000), wrap: f.front ? 'IN_FRONT_OF_TEXT' : 'BEHIND_TEXT' };
  if (f.kind === 'rect') {
    stats.shapes++;
    const ratio = f.radius ? Math.min(50, R(f.radius / Math.max(1, Math.min(w, h)) * 100)) : 0;
    // 작은 상자 안의 글 한 조각(장 번호 배지 등) = 글이 든 상자: 글 자리는 상자 안 여백으로
    const t = f.text;
    // 글 자리는 상자의 안 여백(왼쪽·위)으로 준다 — 한/글 2022 는 글상자 안 '한 줄로 입력' 문단의 왼쪽 여백을 쓰지 않았다(실측: 글이 상자 왼쪽 끝에 붙음)
    const paras = t ? [X.para(text.lineRuns(t), doc.pp({ line: R(t.size * 1.2), lineType: 'FIXED', squeeze: true }))] : undefined;
    if (t) stats.textBoxes++;
    // [hwpx-cowork] 2026-12-30 네 귀 가운데 일부만 둥근 상자(위만 둥근 꼬리말 띠·모니터 화면) — 한/글 사각형은 네 귀의 둥글기가 하나라 모두 둥글어졌다. 귀마다 점을 놓은 다각형으로. 끄기: PDF2_CORNERS=0
    if (process.env.PDF2_CORNERS !== '0' && f.radius && f.sq?.some(Boolean) && !f.sq.every(Boolean) && f.fill && !t && !f.seeThrough && !f.hatch && !f.dash) {
      const m = Math.min(f.radius, w / 2, h / 2), pts = [];
      [[m, m, 180], [w - m, m, 270], [w - m, h - m, 0], [m, h - m, 90]].forEach(([cx, cy, a0], i) => { if (f.sq[i]) pts.push([i === 1 || i === 2 ? w : 0, i > 1 ? h : 0]); else for (let k = 0; k <= 12; k++) { const a = (a0 + 7.5 * k) * Math.PI / 180; pts.push([cx + m * Math.cos(a), cy + m * Math.sin(a)]); } });
      return X.polygon(doc, w, h, pts, { ...o, fill: tone(f.fill, f.alpha), line: f.stroke ? { color: f.stroke, lw: f.lw } : null, p: P(f.x0, f.y0) });
    }
    return X.rect(doc, w, h, { ...o, fill: f.seeThrough ? f.fill : tone(f.fill, f.alpha), clear: f.seeThrough ? R(255 * (1 - f.alpha)) : 0, hatch: f.hatch, line: f.stroke ? { color: f.stroke, lw: f.lw, dash: f.dash } : null, ratio, paras, valign: 'TOP',
      margin: t ? [R(Math.max(0, t.x0 - f.x0)), 0, R(Math.max(0, topOf(t) - f.y0)), 0] : undefined, p: P(f.x0, f.y0) });
  }
  if (f.kind === 'line') {
    stats.shapes++;
    const x0 = Math.min(f.x0, f.x1), y0 = Math.min(f.y0, f.y1);
    // 이중선(표 밖)은 그린 대로 가는 선 두 개
    if (f.double) {
      const d = f.sep / 2, h = Math.abs(f.y1 - f.y0) < Math.abs(f.x1 - f.x0);
      return [-d, d].map(k => (h ? X.line(doc, f.x0, f.y0 + k, f.x1, f.y1 + k, { ...o, color: f.color, lw: f.lw0, p: P(x0, y0 + k) })
        : X.line(doc, f.x0 + k, f.y0, f.x1 + k, f.y1, { ...o, color: f.color, lw: f.lw0, p: P(x0 + k, y0) }))).join('');
    }
    return X.line(doc, f.x0, f.y0, f.x1, f.y1, { ...o, color: f.color, lw: f.lw, dash: f.dash, p: P(x0, y0) });
  }
  if (f.kind === 'ellipse') { stats.shapes++; return X.ellipse(doc, w, h, { ...o, fill: tone(f.fill, f.alpha ?? f.src?.alpha), line: f.stroke ? { color: f.stroke, lw: f.lw } : null, p: P(f.x0, f.y0) }); }
  if (f.kind === 'polygon') {
    stats.shapes++;
    return X.polygon(doc, w, h, f.pts.map(p => [p[0] - f.x0, p[1] - f.y0]), { ...o, fill: tone(f.fill, f.alpha ?? f.src?.alpha), line: f.stroke ? { color: f.stroke, lw: f.lw } : null, p: P(f.x0, f.y0) });   // 2026-12-29 옅은(5%) 동그라미가 제 색으로 칠해지던 것
  }
  if (f.kind === 'art') {
    // 덩이의 경로(와 함께 묶인 직선 도형)를 SVG 한 장으로 그려 그림 하나로
    const paths = [];
    for (const d of f.items) {
      if (d.kind === 'art') paths.push(d.path);
      else if (d.src) {
        // [hwpx-cowork] 2026-12-29 맞닿은 같은 색 칸을 하나로 합친 상자는 첫 칸의 경로만 품고 있다 — 합친 넓이로 그린다(시험 문서 12쪽 표: 둘째 열부터 바탕이 사라졌다)
        const o = d.src.box, wide = d.kind === 'rect' && d.fill && !d.radius && o && (d.x0 < o.x0 - 20 || d.y0 < o.y0 - 20 || d.x1 > o.x1 + 20 || d.y1 > o.y1 + 20);
        if (wide) { const c = [[d.x0, d.y0], [d.x1, d.y0], [d.x1, d.y1], [d.x0, d.y1]]; paths.push({ ...d.src, clip: null, clipSubs: undefined, fill: d.fill, box: { x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1 }, subs: [{ closed: true, segs: c.map((a, i) => ({ t: 'L', a, b: c[(i + 1) % 4] })) }] }); }
        else if (!paths.includes(d.src)) paths.push(d.src);
        // 칠과 선을 따로 그린 것을 합친 상자: 경로는 한쪽(칠)만 품고 있다 — 선을 덧그린다(소개 슬라이드 4쪽 노트북 화면의 검은 테두리)
        if (d.kind === 'rect' && d.stroke && !d.src.stroke && d.src.subs?.length === 1) paths.push({ ...d.src, fill: null, stroke: d.stroke, lw: d.lw, dash: d.dash || null, alpha: 1, z: (d.src.z ?? 0) + 0.5 });
      }
    }
    if (!paths.length || w < 10 || h < 10) return '';
    const key = crypto.createHash('sha1').update(JSON.stringify(paths.map(p => [p.wash ? p.wash.map(g => g.a) : 0, p.grad || 0, p.clipOn && p.clipSubs ? [p.clip, p.clipSubs.length] : 0, p.fill, p.stroke, R(p.lw), p.subs.map(s => s.segs.map(g => [R(g.a[0] - f.x0), R(g.a[1] - f.y0), R(g.b[0] - f.x0), R(g.b[1] - f.y0)]))]))).digest('hex');
    const ground = f.ground || '';
    // [hwpx-cowork] 2026-12-30 곱하기로 섞는 그러데이션(그림자)을 회색 바탕에 그냥 덮으면 흰 가장자리가 흰 타원으로 남는다(시험 문서 10쪽) — 색마다 바탕색을 곱한다
    if (/^#[0-9A-Fa-f]{6}$/.test(ground)) paths.forEach((p, i) => { if (!p.times || !p.grad?.stops) return; const mul = c => '#' + [1, 3, 5].map(k => Math.round(parseInt(c.slice(k, k + 2), 16) * parseInt(ground.slice(k, k + 2), 16) / 255).toString(16).padStart(2, '0')).join('').toUpperCase(); paths[i] = { ...p, grad: { ...p.grad, stops: p.grad.stops.map(([o, c, ...r]) => [o, /^#[0-9A-Fa-f]{6}$/.test(c) ? mul(c) : c, ...r]) } }; });
    let bin = ctx.artCache.get(key + ground);
    const pad = f.cut ? 0 : Math.max(inkPad(paths), f.words && !ground ? 40 : 0);   // 글을 묶은 투명 그림은 0.4pt 여유 — 한/글이 그림 가장자리 한 줄을 버려 글자 끝이 잘렸다. 띠·선·단추에는 주지 않는다(가장자리가 화소에 걸쳐 톱니처럼 인쇄된다)
    if (!f.cut && (f.x0 - pad < -20 || f.y0 - pad < -20)) return floatXml(ctx, { ...f, cut: { x0: 0, y0: 0, x1: 1e9, y1: 1e9 } }, org);
    if (f.cut && !f.trim) {   // 디자인 쪽 그림 덩이: 선 굵기만큼 넓히고 종이로 자른다
      const e = inkPad(paths), b = { x0: Math.max(f.cut.x0, f.x0 - e), y0: Math.max(f.cut.y0, f.y0 - e), x1: Math.min(f.cut.x1, f.x1 + e), y1: Math.min(f.cut.y1, f.y1 + e) };
      return floatXml(ctx, { ...f, ...b, trim: true }, org);
    }
    if (!bin) {
      let svg = artSvg(paths, { x0: f.x0 - pad, y0: f.y0 - pad, x1: f.x1 + pad, y1: f.y1 + pad });
      if (ground) svg = svg.replace(/^(<svg[^>]*>)/, `$1<rect x="0" y="0" width="100%" height="100%" fill="${ground}"/>`);
      const px = Math.min(f.words ? 2700 : 1600, Math.max(8, (w + 2 * pad) / 100 * 3));   // 글을 묶은 그림(joinWords)은 넓어도 3배(216dpi)를 지킨다
      try { const bmp = tinted(ground), r = await svgToPng(svg, px, { bmp }); bin = bmp ? doc.bin(r.bmp, 'bmp') : doc.bin(r.png); } catch { stats.artFailed++; return ''; }
      ctx.artCache.set(key + ground, bin);
      stats.artImages++;
    }
    stats.pictures++;
    return (tinted(ground) ? X.rect(doc, w + 2 * pad, h + 2 * pad, { ...o, image: bin, p: P(f.x0 - pad, f.y0 - pad) }) : X.pic(doc, bin, w + 2 * pad, h + 2 * pad, { ...o, p: P(f.x0 - pad, f.y0 - pad) }));
  }
  if (f.kind === 'image') {
    const r = f.image.bin;
    if (!r) return '';
    stats.pictures++;
    if (r.ground && tinted(f.ground)) return X.rect(doc, r.box.x1 - r.box.x0, r.box.y1 - r.box.y0, { ...o, image: r.ground(f.ground), p: P(r.box.x0, r.box.y0) });
    return X.pic(doc, f.ground && r.ground ? r.ground(f.ground) : r.bin, r.box.x1 - r.box.x0, r.box.y1 - r.box.y0, { ...o, p: P(r.box.x0, r.box.y0) });
  }
  if (f.kind === 'chart') {
    const bin = await chartBin(ctx, f);
    if (!bin) {
      // 차트 그림을 못 지으면 낱 개체로 — 겹침 차례는 그 안에서 다시 PDF 차례로(차트 자리 순위 바로 아래)
      const fb = f.fallback.map(o => ({ ...o, front: f.front || o.front }));
      const order = rankFloats(fb, (f.rank ?? 1000) - 1000, 1);
      return (await Promise.all(order.map(x => floatXml(ctx, x.f, org)))).join('');
    }
    stats.pictures++; stats.charts = (stats.charts || 0) + 1;
    return X.pic(doc, bin, w, h, { ...o, p: P(f.x0, f.y0) });
  }
  if (f.kind === 'textbox') {
    stats.textBoxes++;
    const l = f.line, size = l.size;
    const pp = doc.pp({ line: R(size * 1.2), lineType: 'FIXED', squeeze: true });
    const extra = f.pageNumber ? X.pageNumber() : '';
    const runs = f.pageNumber ? [X.run(null, text.cpOf(l.segs[0].runs[0], 0), extra)] : text.lineRuns(l);
    return X.rect(doc, w + R(size * 0.8), R(size * 1.2), { z: o.z, wrap: f.back && !f.front ? 'BEHIND_TEXT' : 'IN_FRONT_OF_TEXT', paras: [X.para(runs, pp)], valign: 'TOP', p: P(f.x0, f.y0) });
  }
  // [hwpx-cowork] 2026-12-29 슬라이드의 문단·표 = 종이 기준 제자리 개체(slideBoxes)
  if (f.kind === 'tablebox') return f.make({ paper: { x: f.x0, y: f.y0, z: o.z } });
  if (f.kind === 'parabox') { stats.textBoxes++; return X.rect(doc, w, h, { z: o.z, wrap: 'IN_FRONT_OF_TEXT', paras: f.paras(), valign: 'TOP', p: P(f.x0, f.y0) }); }
  if (f.kind === 'textart') {
    stats.textArt++;
    const r = f.rot, font = resolveFont(r.font, ctx.fonts.get(r.font) || {});
    const g = org ? { ...f, x0: f.x0 - org.x, x1: f.x1 - org.x, y0: f.y0 - org.y, y1: f.y1 - org.y } : f;
    // 비스듬한 글: 길이 = 글줄 길이, 높이 = 글자 크기. 반투명(워터마크)은 섞은 색으로 글 뒤에
    if (r.slant) return X.textArt(doc, g, { angle: r.angle, text: r.text, face: font.face, color: tone(r.color, r.alpha) || r.color, z: r.alpha < 0.9 ? 1 : 60002, wrap: r.alpha < 0.9 ? 'BEHIND_TEXT' : 'IN_FRONT_OF_TEXT', len: r.end - r.start, tall: r.size, bold: !!(font.bold || r.bold) });
    return X.textArt(doc, g, { angle: r.angle, text: r.text, face: font.face, color: r.color, z: 60002, bold: !!(font.bold || r.bold) });
  }
  return '';
}

// [hwpx-cowork] 2026-12-30 사용자 지시 '아주 큰 PDF 는 여러 번 나눠서 생성하고 합친다(예: 300쪽씩)': 쪽마다의 글자·선을 모두 들고 있으면 운영 작업자의 힙(1,024MB)에서 700쪽 남짓이 끝이었다.
//   300쪽을 넘으면 고르게 나눠(부분마다 300쪽 안팎) 차례로 바꾸고 다 쓴 쪽은 놓아준다. 글자·문단 모양 표(doc)와 구역 목록은 함께 쓰므로 마지막에 한 번 저장하면 한 문서다(부분마다 새 구역).
//   쪽을 넘는 표 한가운데는 자르지 않는다 — 앞쪽 스무 쪽 안에서 표가 이어지지 않는 자리를 고른다
const PART_PAGES = 300;
async function splitParts(pdf, per) {
  const memo = new Map(), at = async i => { if (!memo.has(i)) { const sc = await pdf.page(i), p = rawPage(sc), s = structure(p); sc.release(); memo.set(i, { h: p.height, t: s.tables.map(t => ({ x0: t.x0, x1: t.x1, y0: t.y0, y1: t.y1 })) }); } return memo.get(i); };
  const runs = async cut => {                                    // 쪽 cut-1 의 맨 아래 표가 쪽 cut 의 맨 위 표로 이어질 수 있나
    const p = await at(cut - 1), q = await at(cut), a = p.t.reduce((m, t) => (!m || t.y1 > m.y1 ? t : m), null), b = q.t.reduce((m, t) => (!m || t.y0 < m.y0 ? t : m), null);
    return !!a && !!b && a.y1 > 0.7 * p.h && b.y0 < 0.3 * q.h && Math.abs(a.x0 - b.x0) <= 100 && Math.abs(a.x1 - b.x1) <= 100;
  };
  const cuts = [0];
  for (let left = Math.ceil(pdf.pages / per); left > 1; left--) {
    const from = cuts.at(-1), want = from + Math.ceil((pdf.pages - from) / left); let cut = want;
    try { while (cut > Math.max(from + 1, want - 20) && await runs(cut)) cut--; if (await runs(cut)) cut = want; } catch { cut = want; }
    cuts.push(cut);
  }
  return cuts.map((c, i) => Array.from({ length: (cuts[i + 1] ?? pdf.pages) - c }, (_, k) => c + k));
}
/**
 * PDF → HWPX.  opts: { pages?: [0부터 쪽 번호], split?: 'auto'|false(펼침쪽 나누기), partPages?: 나누는 쪽 수(기본 300) }
 * 돌려줌 { bytes, stats, model } — model 은 시험용(쪽마다 PDF 에서 잰 글 줄 자리).
 */
export async function pdfToHwpx(bytes, opts = {}) {
  const t0 = Date.now(), per = Math.max(1, Number(opts.partPages || process.env.PDF2_PART_PAGES) || PART_PAGES);
  let pdf = await openPdf(bytes);
  const doc = new X.Doc();
  const stats = { sourcePages: pdf.pages, pages: 0, tables: 0, cells: 0, diagonals: 0, hatchCells: 0, shapes: 0, pictures: 0, artImages: 0, artFailed: 0, textBoxes: 0, textArt: 0,
    paragraphs: 0, naturalParas: 0, headers: 0, footers: 0, master: 0, headerItems: 0, imagesFailed: 0, spreads: 0, unknownFonts: new Set(), ms: {} };
  const S = { doc, stats, sections: [], masters: [], model: [], title: '', layout: new Map() };
  let parts = [null];
  if (!opts.pages && pdf.pages > per) { try { parts = await splitParts(pdf, per); } finally { await pdf.close(); pdf = null; } stats.parts = parts.map(p => p.length); }
  for (const p of parts) { await convertPart(bytes, p ? { ...opts, pages: p } : opts, S, pdf || await openPdf(bytes)); pdf = null; }
  const t1 = Date.now(), hwpx = await doc.save(S.sections, { title: S.title, masters: S.masters });
  stats.ms.build += Date.now() - t1; stats.ms.total = Date.now() - t0;
  stats.unknownFonts = [...stats.unknownFonts];
  stats.fonts = doc.fonts.slice();
  stats.bins = doc.bins.length;
  return { bytes: hwpx, stats, model: S.model };
}
/** 쪽 한 묶음(보통은 문서 전체)을 바꿔 S.sections 에 구역으로 더한다 */
async function convertPart(bytes, opts, S, pdf) {
  const t0 = Date.now(), { doc, stats, sections, masters, model } = S;
  let ctxGlyphs = null;
  const binCache = new Map();
  const inlineCps = [];   // [hwpx-cowork] 2026-12-18 고침 AD-글자그림: 이 변환이 넣은 그림 자리표(끝나면 지운다)
  const raws = [];
  const lonePics = [];      // [hwpx-cowork] 2026-12-18 고침 AF-OCR: 글자 없는 윤곽 글자 줄(한글 제목)의 글자 — 쪽을 다 읽은 뒤 OCR 로 읽어 본다
  // [hwpx-cowork] 2026-12-21 opts.ocr === 'paddle' = 불러온 사람이 OCR 을 골랐다(PDF 열기 창 — 개인 옵션). 윤곽으로 그린 글자를 PaddleOCR 한국어 모델로 읽는다
  //   (ocrrows.js). 이때 아래 Windows OCR 길은 쓰지 않는다. 모델·런타임이 없으면 예전 길 그대로 바꾸고 stats.ocr = { requested, unavailable } 로 알린다.
  const paddleOn = opts.ocr === 'paddle' && paddleAvailable();
  if (opts.ocr === 'paddle') stats.paddle = { requested: true, available: paddleOn, rows: 0, read: 0, made: 0, left: 0, glyphs: 0, ms: 0 };
  const ocrOn = !paddleOn && opts.ocr !== false && opts.ocr !== 'off' && process.env.PDF2_OCR !== '0' && process.platform === 'win32';
  // 읽지 못한 윤곽 글자 = 글자처럼 놓인 그림(AD-글자그림 — 그 자리 글자를 그림 표 글자로)
  const glyphPicture = async c => {
    const g = c.glyphPic, box = { x0: g.box.x0, x1: g.box.x1, y0: g.box.y0, y1: Math.max(g.box.y1, g.base) };
    const w = box.x1 - box.x0, h = box.y1 - box.y0;
    let bin = null;
    try {
      // 흰 종이 위의 실선 낱말은 흰 바탕의 불투명 그림으로 — 한/글은 투명 그림을 점무늬로 옅게 인쇄한다
      const svg = artSvg(g.paths || [g.path], box), png = (await svgToPng(g.white ? svg.replace(/^(<svg[^>]*>)/, '$1<rect x="0" y="0" width="100%" height="100%" fill="#FFFFFF"/>') : svg, Math.min(g.path.hair ? 1200 : 400, Math.max(8, Math.round(w / 100 * 12))))).png;
      if (g.path.hair) { const k = 'hair:' + crypto.createHash('sha1').update(png).digest('hex'); if (!binCache.has(k)) binCache.set(k, doc.bin(png)); bin = binCache.get(k); }   // 2026-12-30 되풀이되는 낱말은 그림 하나
      else bin = doc.bin(png);
    } catch { bin = null; }
    delete c.glyphPic;
    if (!bin) { c.c = ''; return; }
    const cp = X.inlineMark(X.pic(doc, bin, w, h, { p: X.pos({ treat: 1 }) }));
    inlineCps.push(cp);
    c.c = String.fromCodePoint(cp);
    stats.pictures++;
  };
  const outlineMemo = {};   // [hwpx-cowork] 2026-12-18 고침 AF-첨자: 앞 쪽들에서 글자로 읽은 윤곽(glyphtext.js 가 쓰고 읽는다)
  const want = opts.pages ? new Set(opts.pages) : null;
  try {
    const meta = await pdf.meta();
    let slides = process.env.PDF2_SLIDES !== '0' && isSlideDoc(meta);
    const hancom = opts.drawOrder !== false && process.env.PDF2_DRAW_ORDER !== '0' && isHancomPdf(meta);
    for (let i = 0; i < pdf.pages; i++) {
      if (want && !want.has(i)) continue;
      const scene = await pdf.page(i);
      // [hwpx-cowork] 2026-12-18 고침 AD-글자윤곽: 글자를 채운 윤곽 경로로 그린 PDF(cairo — 시험 문서의 숫자·영문·문장부호)는 그 경로를 같은 줄 글자로 되살린다(glyphtext.js).
      //   예전엔 떠 있는 그림·검은 다각형이 되고 글에서 빠져 줄이 바뀌고 쪽이 늘었다. 끄기: opts.outlineText=false · PDF2_OUTLINE_TEXT=0
      if (opts.outlineText !== false && process.env.PDF2_OUTLINE_TEXT !== '0') {
        const o = recoverOutlineText(scene, { debug: !!process.env.PDF2_OUTLINE_DEBUG, outlineDoc: !paddleOn && (stats.outlineText?.made || 0) >= 10, memo: outlineMemo, pics: !paddleOn && !cardSheet(scene) });   // [hwpx-cowork] 2026-12-30 카드뉴스 꼴 종이의 작은 도형은 삽화 조각이다 — 글줄 안의 그림으로 바꾸면 삽화의 사람·아이콘이 아래 글줄로 옮겨 가 흩어졌다(카드뉴스 2쪽)   // memo: AF-첨자 · pics: OCR 을 고르면 못 읽은 윤곽은 아래 PaddleOCR 이 읽는다
        if (o.found) { const s = (stats.outlineText ||= { found: 0, made: 0, left: 0, pics: 0 }); s.found += o.found; s.made += o.made; s.left += o.left; s.pics += o.pics || 0; }
        // [hwpx-cowork] 2026-12-18 고침 AD-글자그림: 읽지 못한 윤곽 글자 = 글자처럼 놓인 그림. 그림 상자는 글자 윗끝 ~ 기준선(기준선 위 첨자는 아래를 비워
        //   기준선에 앉힌다 — 한/글은 글자처럼 놓인 개체의 아래 끝을 기준선에 둔다). 자리표 글자를 그 그림의 표(X.inlineMark) 글자로 바꾼다.
        for (const c of scene.chars) {
          if (!c.glyphPic) continue;
          if (c.glyphPic.path.hair) { const b = c.glyphPic.box, on = o => o.x0 < b.x1 && o.x1 > b.x0 && o.y0 < b.y1 && o.y1 > b.y0; c.glyphPic.white = !scene.images.some(im => on(im.box)) && !scene.paths.some(p => !p.hair && (p.pattern || (p.fill && !/^#F[EF]F[EF]F[EF]$/i.test(p.fill))) && on(p.box)); }
          if (ocrOn && c.glyphPic.row) { lonePics.push(c); continue; }   // AF-OCR: 쪽을 다 읽은 뒤
          await glyphPicture(c);
        }
        scene.chars = scene.chars.filter(c => c.c !== '');
      }
      // [hwpx-cowork] 2026-12-21 OCR 을 고른 변환: 남은 윤곽 글자 줄을 PaddleOCR 로 읽는다(못 읽은 줄은 경로 그대로 — 예전 결과)
      if (paddleOn) {
        try {
          const o = await ocrOutlineText(scene, { recognize: paddleRecognize, Resvg: await resvgClass(), debug: !!process.env.PDF2_OUTLINE_DEBUG });
          for (const k of ['rows', 'read', 'made', 'left', 'glyphs', 'ms']) stats.paddle[k] += o[k] || 0;
        } catch (e) { stats.paddle.error = String(e?.message || e).slice(0, 200); }
      }
      if (hancom && opts.unscale !== false && process.env.PDF2_UNSCALE !== '0') unscaleDrawings(scene, stats);
      if (process.env.PDF2_COVERED !== '0') dropCoveredChars(scene, stats);
      washGroups(scene.paths);
      const raw = rawPage(scene);
      stats.shadowChars = (stats.shadowChars || 0) + foldCopies(raw);
      // [hwpx-cowork] 2026-12-28 사진 위에 얹은 반투명 막(시험 문서 96쪽 흰 막 36%): 칸 채움으로 내면 흰 바탕과 섞은 불투명 색이 되어 사진을 덮는다 — 막을 그 사진의 색에 섞고 상자는 뺀다
      {
        const seen = im => (im.clip ? { x0: Math.max(im.box.x0, im.clip.x0), y0: Math.max(im.box.y0, im.clip.y0), x1: Math.min(im.box.x1, im.clip.x1), y1: Math.min(im.box.y1, im.clip.y1) } : im.box);
        const veils = raw.boxes.filter(b => b.fill && !b.stroke && (b.alpha ?? 1) < 0.95 && (b.alpha ?? 1) > 0.02);
        for (const b of veils) {
          const under = raw.images.filter(im => { const v = seen(im); return im.z < b.z && (im.alpha ?? 1) >= 0.99 && v.x1 - v.x0 > 1000 && v.y1 - v.y0 > 1000 && b.x0 <= v.x0 + 100 && b.y0 <= v.y0 + 100 && b.x1 >= v.x1 - 100 && b.y1 >= v.y1 - 100; });
          const area = under.reduce((n, im) => { const v = seen(im); return Math.max(n, (v.x1 - v.x0) * (v.y1 - v.y0)); }, 0);
          if (area < 0.9 * (b.x1 - b.x0) * (b.y1 - b.y0)) {
            // 같은 자리의 상자 위에 겹친 막은 밑 색과 섞은 색 하나로(시험 문서 21쪽: 보라 띠 위에 흰 60% → 옅은 보라)
            const low = raw.boxes.filter(q => q !== b && q.fill && (q.alpha ?? 1) >= 0.95 && q.z < b.z && ['x0', 'y0', 'x1', 'y1'].every(s => Math.abs(q[s] - b[s]) <= 80)).sort((p, q) => q.z - p.z)[0];
            const between = low && (raw.images.some(o => o.z > low.z && o.z < b.z) && raw.images.some(o => o.z > low.z && o.z < b.z && o.box.x0 < b.x1 && o.box.x1 > b.x0 && o.box.y0 < b.y1 && o.box.y1 > b.y0));
            if (low && !between) { low.fill = '#' + [1, 3, 5].map(q => Math.round(parseInt(low.fill.slice(q, q + 2), 16) * (1 - b.alpha) + parseInt(b.fill.slice(q, q + 2), 16) * b.alpha).toString(16).padStart(2, '0')).join('').toUpperCase(); if (low.src) low.src = { ...low.src, fill: low.fill }; raw.boxes = raw.boxes.filter(q => q !== b); }
            continue;
          }
          for (const im of under) (im.veil ||= []).push({ color: b.fill, alpha: b.alpha });
          raw.boxes = raw.boxes.filter(q => q !== b);
        }
      }
      for (const im of raw.images) {
        try { im.bin = await imageBin(im, doc, binCache, stats); im.hash = im.bin?.hash; } catch { im.bin = null; }
        if (!im.bin && !im.empty) stats.imagesFailed++;   // [hwpx-cowork] 2026-12-18 고침 AD-마스크: 빈 마스크는 실패가 아니다
        // 펼침쪽 가운데를 걸친 그림은 반쪽 조각 둘을 지금 만들어 둔다(쪽을 나눈 뒤에는 그림 자료를 다시 읽지 못한다)
        if (im.bin && raw.width > raw.height * 1.25 && im.bin.box.x0 < raw.width / 2 - 100 && im.bin.box.x1 > raw.width / 2 + 100) {
          try {
            im.binL = await imageBin({ ...im, cut: { lo: 0, hi: raw.width / 2, dx: 0 } }, doc, binCache);
            im.binR = await imageBin({ ...im, cut: { lo: raw.width / 2, hi: raw.width, dx: 0 } }, doc, binCache);
          } catch { im.binL = im.binR = null; }
        }
        // 바탕이 종이를 덮는 쪽의 종이 밖으로 나간 그림: 종이만큼 오린 것을 필요할 때 만든다(design.js)
        if (im.bin && !im.inline && (im.bin.box.x0 < -50 || im.bin.box.y0 < -50 || im.bin.box.x1 > raw.width + 50 || im.bin.box.y1 > raw.height + 50) && isDesignPage(raw)) {
          const obj = await im.get(), c = im.clip, W0 = raw.width, H0 = raw.height;
          im.paper = () => imageBin({ ...im, get: async () => obj, clip: c ? { x0: Math.max(c.x0, 0), y0: Math.max(c.y0, 0), x1: Math.min(c.x1, W0), y1: Math.min(c.y1, H0) } : { x0: 0, y0: 0, x1: W0, y1: H0 } }, doc, binCache);
        }
        delete im.get; delete im.getMask;
      }
      raw.images = raw.images.filter(im => im.bin);
      scene.release();
      raws.push(raw);
    }
    const readMs = Date.now() - t0; stats.ms.read = (stats.ms.read || 0) + readMs;
    // [hwpx-cowork] 2026-12-18 고침 AF-OCR: 글자 없이 윤곽 글자만 늘어선 줄(시험 문서 6쪽 굵은 제목 '이의신청서')을 Windows 내장 OCR(winocr.js)로 읽는다.
    //   줄마다 흰 바탕 그림(글자 높이 64px, 둘레 0.4em)을 한 번에 넘긴다. 읽은 글(빈칸 뺌)의 글자 수가 윤곽 수와 같고 모두 한글·영문·숫자일 때만 글자로 —
    //   글꼴·굵기·크기·기준선·자리는 같은 문서 이름 있는 글꼴의 같은 글자 윤곽과 견줘(docfonts.js outlineStyle), 닮은 글꼴이 없으면 줄 크기·쪽 흔한 글꼴.
    //   OCR 이 없거나(다른 OS·PDF2_OCR=0) 글자 수가 다르면 예전처럼 글자처럼 놓인 그림.
    if (lonePics.length) {
      const rows = new Map();
      for (const c of lonePics) { const r = c.glyphPic.row; if (!rows.has(r)) rows.set(r, []); rows.get(r).push(c); }
      const list = [...rows].map(([row, cs]) => ({ row, cs: cs.sort((a, b) => a.glyphPic.path.box.x0 - b.glyphPic.path.box.x0) }));
      const pngs = [];
      for (const r of list) {
        const bs = r.cs.map(c => c.glyphPic.path.box), h = Math.max(...bs.map(b => b.y1 - b.y0)), pad = 0.4 * h;
        const box = { x0: Math.min(...bs.map(b => b.x0)) - pad, y0: Math.min(...bs.map(b => b.y0)) - pad, x1: Math.max(...bs.map(b => b.x1)) + pad, y1: Math.max(...bs.map(b => b.y1)) + pad };
        const paths = r.cs.map(c => ({ ...c.glyphPic.path, fill: '#000000', clip: null, alpha: 1 }));
        const svg = artSvg(paths, box).replace(/^(<svg[^>]*>)/, `$1<rect x="0" y="0" width="${box.x1 - box.x0}" height="${box.y1 - box.y0}" fill="#ffffff"/>`);
        try { pngs.push((await svgToPng(svg, Math.min(4000, Math.max(32, (box.x1 - box.x0) / h * 64)))).png); } catch { pngs.push(null); }
      }
      const res = await ocrImages(pngs.map(p => p || new Uint8Array(0)));
      const resolve = name => resolveFont(name, pdf.fonts.get(name) || {});
      for (let i = 0; i < list.length; i++) {
        const { cs } = list[i], text = (res?.[i]?.text || '').replace(/\s+/g, ''), chs = [...text];
        const ok = chs.length === cs.length && chs.every(ch => /^[가-힣A-Za-z0-9]$/.test(ch));
        if (process.env.PDF2_OUTLINE_DEBUG) console.error('[OCR]', JSON.stringify(res?.[i]?.text ?? null), cs.length, ok ? '글자로' : '그림으로');
        if (!ok) continue;
        ctxGlyphs ||= await openGlyphs(bytes);
        const items = cs.map((c, k) => ({ ch: chs[k], polys: pathPolys(c.glyphPic.path), box: c.glyphPic.path.box }));
        const st = await outlineStyle(items, raws, ctxGlyphs, resolve, TYPE3, { debug: !!process.env.PDF2_OUTLINE_DEBUG });
        const row = list[i].row;
        cs.forEach((c, k) => {
          const b = c.glyphPic.path.box, S = st ? st.size : row.S;
          c.c = chs[k]; c.outline = 1; c.g = undefined; c.hsz = undefined; c.szc = undefined; c.sp = undefined; c.lw = undefined;
          c.size = S; c.y = st ? st.base : row.y;
          c.x = st ? st.per[k].x : b.x0; c.w = st ? Math.max(st.per[k].w, b.x1 - c.x) : c.glyphPic.box.x1 - b.x0;
          if (st) { c.font = st.font; c.bold = st.bold ? 1 : 0; c.hscale = 100; }
          delete c.glyphPic;
        });
        stats.ocr = (stats.ocr || 0) + cs.length;
      }
      for (const c of lonePics) if (c.glyphPic) await glyphPicture(c);
      for (const p of raws) if (p.chars.some(c => c.c === '')) p.chars = p.chars.filter(c => c.c !== '');
    }
    // [hwpx-cowork] 2026-12-30 숫자 몇 자만 든 글꼴은 폭이 모두 같아 PDF 가 고정폭이라고 적는다 — 이름도 고정폭이 아니고 글자 폭도 0.6em 이 아니면 보통 글꼴로(Paperlogy 쪽 번호 '02' 가 굴림체로 나왔다). PPTX 변환과 같은 규칙. 끄기: PDF2_MONO_CHECK=0
    if (process.env.PDF2_MONO_CHECK !== '0') for (const [name, info] of pdf.fonts) {
      if (!info.mono || /mono|cour|consol|code|typewr|fixed|굴림체|돋움체|바탕체/i.test(name)) continue;
      let w = 0, n = 0; for (const p of raws) { for (const c of p.chars) if (c.font === name && /[!-~]/.test(c.c) && c.size > 0) { w += c.w / c.size / ((c.hscale || 100) / 100); if (++n > 200) break; } if (n > 200) break; }
      if (n && Math.abs(w / n - 0.6) > 0.015) info.mono = false;
    }
    // [hwpx-cowork] 2026-12-18 고침 AF-굵기: 이름으로 알 수 없는 글꼴(cairo 'CairoFont-1-1' — 굵게 만든 휴먼명조)의 글꼴·굵기를 같은 문서 이름 있는 글꼴과
    //   글자 윤곽을 견줘 정한다(docfonts.js). 예전: 굴림체 보통. 장평 맞춤(fontFit)·글자 모양이 모두 이 결과를 쓰도록 그 앞에서.
    setFontAliases(null);
    let fontAl = new Map();
    {
      const resolve = name => resolveFont(name, pdf.fonts.get(name) || {});
      const needs = raws.some(p => (p.chars || []).some(c => c.g != null && !c.outline && /[가-힣]/.test(c.c || '') && !TYPE3(c.font) && !resolve(c.font).known));
      if (needs) {
        ctxGlyphs ||= await openGlyphs(bytes);
        const al = await learnFontAliases(raws, ctxGlyphs, resolve, TYPE3, { debug: !!process.env.PDF2_FONT_DEBUG });
        if (al.size) { setFontAliases(al); stats.fontAliases = Object.fromEntries([...al].map(([k, v]) => [k.replace(/^[A-Z]{6}\+/, ''), `${v.face}${v.bold ? ' 굵게' : ''}`])); }
        fontAl = al;
      }
    }
    // [hwpx-cowork] 2026-12-18 고침 AF-윤곽굵기: 윤곽에서 되살린 글자(숫자·문장부호 — glyphtext.js)의 굵기를 제 획 굵기로 정한다. 글자마다 문서 전체 획 굵기를 줄 세워
    //   가장 크게 벌어진 곳(1.2 배 넘음, 끝과 끝 1.25 배 넘음)을 가름 값으로 — 위는 굵게, 아래는 보통(시험 문서: '2' 65·92, '(' 61·91, '.' 56·77).
    //   한 무리뿐인 글자는 같은 줄 1.5em 안의 정한 윤곽 글자를 따른다. 보통인데 글꼴이 굵게로 풀리면(이름 없는 굵은 글꼴의 둘레 글자에서 받은 글꼴) 그 글꼴이 닮은
    //   이름 있는 글꼴(보통)로. 끄기: PDF2_OUTLINE_WEIGHT=0
    if (process.env.PDF2_OUTLINE_WEIGHT !== '0') {
      const oc = [];
      for (const p of raws) for (const c of p.chars || []) if (c.outline && !c.ocr && c.ostroke > 0) oc.push(c);   // OCR 글자(ocrrows.js)는 굵기를 잉크 농도로 이미 정했다
      const byCh = new Map();
      for (const c of oc) { if (!byCh.has(c.c)) byCh.set(c.c, []); byCh.get(c.c).push(c); }
      const heavy = new Map();
      for (const cs of byCh.values()) {
        const v = [...new Set(cs.map(c => c.ostroke))].sort((a, b) => a - b);
        if (v.length < 2 || v.at(-1) / v[0] < 1.25) continue;
        let k = 0, r = 0;
        for (let i = 1; i < v.length; i++) if (v[i] / v[i - 1] > r) { r = v[i] / v[i - 1]; k = i; }
        if (r < 1.2) continue;
        const thr = Math.sqrt(v[k] * v[k - 1]);
        for (const c of cs) heavy.set(c, c.ostroke > thr);
      }
      for (const c of oc) {
        if (heavy.has(c)) continue;
        let best = null;
        for (const o of oc) { if (!heavy.has(o) || Math.abs(o.y - c.y) > 0.15 * c.size) continue; const d = Math.max(0, o.x - (c.x + c.w), c.x - (o.x + o.w)); if (d <= 1.5 * c.size && (!best || d < best.d)) best = { d, o }; }
        if (best) heavy.set(c, heavy.get(best.o));
      }
      const fromOf = new Map([...fontAl].map(([k, v]) => [k, v.from]));
      let nb = 0, nr = 0;
      for (const [c, h] of heavy) {
        const f = resolveFont(c.font, pdf.fonts.get(c.font) || {});
        if (h && !f.bold && !c.bold) { c.bold = 1; nb++; }
        else if (!h && (f.bold || c.bold)) { c.bold = 0; if (f.bold && fromOf.get(c.font)) c.font = fromOf.get(c.font); nr++; }
      }
      if (nb || nr) stats.outlineWeight = { bold: nb, regular: nr };
    }
    stats.drawOrder = { hancom, pages: 0, furn: 0, body: 0 };
    // 펼침쪽 나누기: 가로 쪽 대부분의 양쪽에 글이 있으면 나눈다(그 문서에서는 한쪽이 빈 펼침쪽도 함께)
    const spread = opts.split !== false && isSpreadDoc(raws);
    let pages = [];
    for (const p of raws) {
      if (spread && p.width > p.height * 1.25 && isSpread(p)) { pages.push(...splitSpread(p)); stats.spreads++; } else pages.push(p);
    }
    const ctx = { doc, stats, fonts: pdf.fonts, artCache: new Map(), wrap: opts.wrap || 'auto' };
    // 대체 글꼴 폭 보정: PDF 글꼴마다·언어 칸마다 정해진 장평 비(fontfit.js — 줄·문단마다 바꾸지 않는다)
    // [hwpx-cowork] 2026-12-18 시험 문서(42쪽 줄 바꿈 → 쪽 밀림): 한/글이 만든 PDF 의 알려진 글꼴(같은 이름의 한/글 글꼴로 되돌아가는 것)은 폭 보정을 하지 않는다 —
    // PDF 의 글자 폭이 곧 한/글이 그 글꼴로 그린 폭이다. 맑은 고딕 굵게의 영문은 한/글이 굵은 글꼴 파일(malgunbd) 폭으로 그려 보통 글꼴 폭 표와 5% 달랐고,
    // 보정이 장평 105% 를 넣어 두 번 넓어졌다(원본 HWPX 는 100%). 대체 글꼴(표에 없는 글꼴 → 함초롬돋움 등)·다른 프로그램의 PDF 는 예전대로 보정한다.
    // [hwpx-cowork] 2026-12-29 표준 용지(A4·B5·Letter)를 세로로 놓은 쪽이면 발표 프로그램으로 만들었어도 보고서다 — 표와 문단으로 고쳐 쓸 문서라 흐르는 본문으로 푼다
    //   (사업계획서: 슬라이드로 보면 표 22개가 7개로 줄고 글상자 414개가 되었다). 세로 인포그래픽·가이드북은 용지 크기가 달라 그대로 제자리 배치다
    if (slides && raws.length && raws.filter(p => p.height > p.width && paperHU(p.width, p.height).paper).length > 0.5 * raws.length) slides = false;
    ctx.slides = slides;
    const fit = opts.fontFit === false ? null : fontFit(raws, name => { const f = resolveFont(name, pdf.fonts.get(name) || {}); return hancom && f.known ? null : f.face; }, opts.design !== false && process.env.PDF2_DESIGN !== '0' && (slides || isDesignDoc(raws)) ? { min: 8, lo: 0.5 } : {});
    if (fit) stats.fontFit = fit.report;
    // [hwpx-cowork] 2026-12-18 W(숫자 폭): 한/글 PDF 의 알려진 글꼴은 한/글이 '보통 글꼴 파일' 폭으로 글자를 늘어놓는다(굵게도 — fontfit.js 머리말 실측).
    // PDF 에 실린 굵은 글꼴의 폭(W 표 — 맑은 고딕 굵게 숫자 0.579em)은 그 진행(0.551em)보다 넓어, 자간을 거기서 재면 -5% 로 읽혀 숫자·괄호가 5% 좁게 다시 찍혔다
    // (정답지 자간 0). 자간을 잴 때의 '원래 진행'(c.lw)을 대상 글꼴 표의 폭 × 크기 × 장평으로 둔다. 글자 자리·폭(c.w)은 그대로.
    const hftMap = isHancomPdf(meta) ? learnHft(raws) : new Map();   // [hwpx-cowork] 2026-12-18 AA: Type3 폭을 쓸 HFT 글꼴 개체(아래)와 makeText 가 함께 쓴다
    // [hwpx-cowork] 2026-12-30 다른 프로그램의 PDF: 굵은 영문의 한/글 진행 폭 ÷ 원본 폭(text.js 가 자간으로 되돌린다). 한/글 2022 실측(Times New Roman 굵게 1,376쌍): 보통 폭과 굵은 폭의 가운데 − 0.012em
    if (!hancom && !slides) {
      const known = new Map();
      for (const p of raws) for (const c of p.chars || []) {
        if (c.space || !/^[\x21-\x7e]$/.test(c.c || '') || !(c.size > 0) || !(c.w > 0) || c.ocr) continue;
        if (!known.has(c.font)) { const f = resolveFont(c.font, pdf.fonts.get(c.font) || {}); known.set(c.font, f.known && f.bold && f.face === 'Times New Roman' ? f.face : null); }   // 잰 글꼴만 — Arial 굵게(22pt)는 굵은 폭 그대로 찍혀, 보정하면 7% 벌어졌다
        const face = known.get(c.font), t = face ? targetAdvance(face, c.c) / 1000 : 0, a = c.w / c.size / ((c.hscale || 100) / 100);
        if (t > 0 && a > 0.1) c.bw = Math.max(0.85, Math.min(1.1, ((a + t) / 2 - 0.012) / a));
      }
    }
    if (hancom && opts.layoutWidth !== false) {
      const known = new Map();
      for (const p of pages) for (const c of p.chars || []) {
        if (c.space || !c.c || [...c.c].length !== 1 || !(c.size > 0) || c.ocr) continue;   // OCR 로 읽은 글자는 한/글이 찍은 글자가 아니다 — 진행 폭은 윤곽 자리 그대로(2026-12-21)
        if (!known.has(c.font)) { const f = resolveFont(c.font, pdf.fonts.get(c.font) || {}); known.set(c.font, f.known && !TYPE3(c.font) ? f.face : null); }
        const face = known.get(c.font);
        const t = face ? targetAdvance(face, c.c) : null;
        if (t > 0) c.lw = t / 1000 * c.size * (c.hscale || 100) / 100;
        // [hwpx-cowork] 2026-12-18 AA Type3: 한/글은 HFT 글꼴(HCI Poppy 등)을 이름 없는 Type3 로 싣고, HFT 파일은 읽을 수 없다 — 그 진행 폭은 PDF 의
        //   Type3 Widths(FontMatrix .001, 1/1000 em 정수: 숫자 498·'-' 332·'.' 248)가 유일한 출처다. 그 폭(c.w = 폭 × 크기 × 장평)을 '원래 진행'으로 두어
        //   장평·자간 풀이(text.js solveLooks)에 넣는다(전에는 c.lw 가 없어 그 run 을 풀이에서 뺐다). 폭이 HFT 영문 글꼴 값과 맞은 개체(learnHft)만 —
        //   기호 Type3(장 표지 Ⅰ·Ⅱ·Ⅲ: Widths 가 모두 1000 인 자리값, 실제 진행 1.047em)는 PDF 폭이 진행이 아니어서 넣지 않는다.
        else if (TYPE3(c.font) && c.w > 0 && hftMap.has(c.fontId)) c.lw = c.w;
      }
    }
    // [hwpx-cowork] 2026-12-18 AB 글자 크기 0.1pt (사용자 지시 '10pt 10.1pt 10.2pt 등을 구분'; 실측 artifacts/pt-sweep-20261218 — 10.0~30.0pt × 5 글꼴):
    //   한/글은 글자 크기를 600dpi 장치 단위(12 HU)의 Tf 정수로 적는다: Tf = rh(크기 HU / 12) (rh = .5 올림 — 10.5pt 87.5 → 88, 10.6pt 88.33 → 88).
    //   그래서 Tf 하나에 든 0.1pt 크기 = [12·Tf − 6, 12·Tf + 6) 안의 10 HU 배수 — 하나(10.1pt → 84 → 1010)거나 둘(Tf 83 → 9.9·10.0, Tf 88 → 10.5·10.6; 10~30pt 에 33쌍).
    //   c.dev = 장치 단위 하나의 PDF HU(쪽 행렬: 시험 문서 12, 크기 시험지 11.987), c.szc = 그 글자의 크기 후보.
    //   문서가 0.1pt 크기를 쓰는가(fine): 후보가 하나뿐인 한글 글자 가운데 0.5pt 칸 밖 크기가 10자 이상·1% 이상이면 — 아니면 예전대로 0.5pt 칸(시험 문서: 모두 0.5pt 칸).
    //   fine 이면 글자 크기 = 후보(하나면 그것, 둘이면 우선 쉬운 크기 — text.js solveLooks 가 글자 자리로 다시 고른다).
    if (hancom && opts.fineSize !== false) {
      const cands = new Map(), candOf = tf => { let out = cands.get(tf); if (out) return out; cands.set(tf, out = []); for (let v = Math.ceil((12 * tf - 6) / 10) * 10; v < 12 * tf + 6; v += 10) out.push(v); return out; };
      const nice = v => (v % 100 === 0 ? 0 : v % 50 === 0 ? 1 : 2);
      let on = 0, off = 0;
      for (const p of pages) for (const c of p.chars || []) {
        const T = Math.round(c.tf || 0);
        if (!(T > 0) || Math.abs(c.tf - T) > 0.01 || !(c.size > 0)) continue;
        const dev = c.size / T;
        if (!(dev > 11.8 && dev < 12.2)) continue;
        c.dev = dev; c.szc = candOf(T);
        if (!c.space && /[가-힣]/.test(c.c || '') && c.szc.length === 1) { if (c.szc[0] % 50) off++; else on++; }
      }
      const fine = off >= 10 && off >= 0.01 * (on + off);
      stats.fineSize = { on, off, fine };
      for (const p of pages) for (const c of p.chars || []) {
        if (!c.szc) continue;
        if (fine && c.szc.length) c.hsz = [...c.szc].sort((a, b) => nice(a) - nice(b))[0];
        // [hwpx-cowork] 2026-12-30 delete 로 지우지 않는다 — 글자 객체가 느린 꼴(사전)로 바뀌어 글자마다 수백 바이트가 더 든다(150쪽 417MB, 운영 작업자 힙은 1,024MB)
        if (!fine || c.szc.length < 2) c.szc = undefined;
      }
    }
    ctx.text = makeText(doc, pdf.fonts, stats, fit, hftMap);
    ctx.glyphs = ctxGlyphs ||= await openGlyphs(bytes);
    const { buildLines, relDoc } = await import('./text.js');
    relDoc.reset();   // [hwpx-cowork] 2026-12-18 relsz: 문서마다 새로 배운다
    // 같은 종이 크기끼리 한 구역
    const groups = [];
    for (const p of pages) {
      const g = groups.at(-1);
      if (g && Math.abs(g.w - p.width) <= 320 && Math.abs(g.h - p.height) <= 320) { g.pages.push(p); g.w = Math.max(g.w, p.width); g.h = Math.max(g.h, p.height); }
      else groups.push({ w: p.width, h: p.height, pages: [p] });
    }
    for (const g of groups) {
      const { W, H } = paperHU(g.w, g.h);
      const lines = g.pages.map(p => buildLines(p.chars));
      // 그리기 차례 근거: 한/글이 인쇄한 PDF 이고 펼침쪽을 나누지 않은 묶음만(끄기 opts.drawOrder=false · PDF2_DRAW_ORDER=0)
      const drawOrder = hancom && !g.pages.some(p => p.part != null);
      // [hwpx-cowork] 2026-12-28 디자인 문서(쪽 절반 이상이 종이를 덮는 바탕)는 되풀이 꾸밈을 머리말·바탕쪽으로 떼지 않는다 — 개체마다 그리기 차례가 있어 앞뒤가 틀어진다
      const cards = !slides && opts.design !== false && process.env.PDF2_DESIGN !== '0' && isCardDoc(g.pages, p => structure(rawCopy(p)));   // [hwpx-cowork] 2026-12-30 카드뉴스는 모든 쪽을 제자리 개체로
      const design = opts.design !== false && process.env.PDF2_DESIGN !== '0' && (slides || cards || isDesignDoc(g.pages));
      // [hwpx-cowork] 2026-12-29 보통 문서에 낀, 종이를 덮는 바탕의 쪽(표지·장 표지 슬라이드): 바탕이 되풀이돼도 머리말로 떼지 않고 그 쪽을 디자인 쪽으로 만든다.
      //   머리말에 넣으면 바탕 안의 글·그림까지 모두 머리말이 되고, 머리말의 개체는 왼쪽 여백보다 왼쪽에 설 수 없어(한/글 2022 실측: 음수 자리는 0) 쪽 전체가 여백만큼 밀린다.
      const own = !design && opts.design !== false && process.env.PDF2_DESIGN !== '0' ? new Set(g.pages.filter(hasCover)) : new Set();
      if (design) g.pages.forEach(p => { p.furn = []; }); else splitFurniture(g.pages, lines, { drawOrder, own });
      // [hwpx-cowork] 2026-12-29 표지·장 표지에만 되풀이되는 종이 크기 사진은 쪽 꾸밈으로 떼지 않고 그 쪽 그림으로 둔다(모든 쪽·홀수 쪽·짝수 쪽에 같으면 바탕쪽 그대로) —
      //   떼면 그 쪽 도형을 묶을 때 사이에 사진이 있는 줄 몰라 사진 위의 어두운 막이 사진 밑으로 갔다(소개 슬라이드 3·8쪽)
      if (!design) {
        const cover = e => e.kind === 'images' && e.box.x0 <= 0.015 * g.w && e.box.y0 <= 0.015 * g.h && e.box.x1 >= 0.985 * g.w && e.box.y1 >= 0.985 * g.h, on = new Map();
        g.pages.forEach((p, i) => { for (const e of p.furn) if (cover(e)) { if (!on.has(e.sig)) on.set(e.sig, new Set()); on.get(e.sig).add(i); } });
        const every = q => { const pick = t => g.pages.map((_, i) => i).filter(t).every(i => q.has(i)); return pick(() => true) || (g.pages.length > 2 && (pick(i => i % 2 === 0) || pick(i => i % 2 === 1))); };
        for (const p of g.pages) {
          const back = p.furn.filter(e => cover(e) && !every(on.get(e.sig)));
          if (back.length) { p.furn = p.furn.filter(e => !back.includes(e)); p.images = [...p.images, ...back.map(e => e.o)].sort((x, y) => x.z - y.z); }
        }
      }
      if (drawOrder) for (const p of g.pages) if (p.drawOrder) {
        stats.drawOrder.pages++; stats.drawOrder.furn += p.drawOrder.furn; stats.drawOrder.body += p.drawOrder.body;
        if (process.env.PDF2_ORDER_DEBUG) console.error('차례', p.index + 1, JSON.stringify(p.drawOrder));
      }
      // 배경으로 간 글 조각을 쪽 글자에서 뺀다
      g.pages.forEach(p => {
        if (!p.bgSegs?.size) return;
        const gone = new Set();
        for (const l of p.textLines) for (const s of l.segs) if (p.bgSegs.has(s)) for (const c of s.chars) gone.add(c);
        p.chars = p.chars.filter(c => !gone.has(c));
      });
      const structs = [];
      for (const p of g.pages) {
        const backs = own.has(p) || design ? [] : p.boxes.filter(b => b.backdrop);
        if (backs.length) p.boxes = p.boxes.filter(b => !b.backdrop);
        p.hancom = hancom;
        let s = own.has(p) ? await designStructure(p, { flowText: false }) : design && (slides || cards || isDesignPage(p)) ? await designStructure(p, { splitPaper: cards, strict: cards, cards }) : structure(p);
        if (!s.design && !backs.length && opts.design !== false && process.env.PDF2_DESIGN !== '0' && isPosterPage(p, s)) s = await designStructure(p, { flowText: false, splitPaper: true, strict: true, cards: true });   // [hwpx-cowork] 2026-12-30
        for (const b of backs) s.floats.push({ kind: 'rect', ...b });
        if (!s.design && opts.design !== false && process.env.PDF2_DESIGN !== '0' && paperTable(s, W, H)) s = await designStructure(p, { flowText: design });
        if (s.design) stats.designPages = (stats.designPages || 0) + 1;
        structs.push(s);
      }
      // 빈칸 폭 꼴(useFontSpace): 원본 빈칸 진행이 '글자 크기 절반'(한/글 기본)에 가까운 쪽이 많으면 0
      { const v = g.pages.reduce((a, p) => [a[0] + (p.spaceVotes?.[0] || 0), a[1] + (p.spaceVotes?.[1] || 0)], [0, 0]);
        ctx.text.opt.fontSpace = v[0] > v[1] ? 0 : 1; stats.spaceVotes = v;
        const by = new Map();
        for (const st of structs) for (const l of [...st.lines, ...st.tables.flatMap(t => t.cells.flatMap(c => c.lines || []))]) {
          if (!l.spaceVotes || !(l.spaceVotes[0] + l.spaceVotes[1])) continue;
          const len = new Map(); for (const r of l.segs.flatMap(q => q.runs)) len.set(ctx.text.spaceKey(r), (len.get(ctx.text.spaceKey(r)) || 0) + r.text.length);
          if (len.size !== 1) { const [a, b] = [...len.values()].sort((x, y) => y - x); if (a < 3 * b) continue; }          // 한 모양이 줄을 거의 다 차지할 때만 표를 준다
          const k = [...len].sort((x, y) => y[1] - x[1])[0][0], t = by.get(k) || [0, 0]; by.set(k, [t[0] + l.spaceVotes[0], t[1] + l.spaceVotes[1]]);
        }
        // 문단 하나에 표가 넷 넘고 한쪽으로 쏠리면 그 문단의 꼴을 쓴다(본문과 같은 글꼴·크기인데 '글꼴 빈칸'을 쓴 참고문헌)
        ctx.voteSpaces = ps => { for (const q of ps) { const t = q.lines.reduce((a, l) => [a[0] + (l.spaceVotes?.[0] || 0), a[1] + (l.spaceVotes?.[1] || 0)], [0, 0]); if (t[0] + t[1] >= 4 && Math.max(...t) >= 4 * Math.min(...t)) for (const l of q.lines) for (const g2 of l.segs) for (const r of g2.runs) r.fontSpace = t[0] > t[1] ? 0 : 1; } };
        ctx.text.opt.spaceBy = new Map([...by].filter(([, t]) => t[0] >= 2 * t[1] || t[1] >= 2 * t[0]).map(([k, t]) => [k, t[0] > t[1] ? 0 : 1])); }
      // 본문 영역: 모든 쪽의 흐름 블록(글 줄·표)이 차지하는 범위
      let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity, lx0 = Infinity, lx1 = -Infinity;
      for (const s of structs) {
        for (const l of s.lines) { bx0 = Math.min(bx0, l.x0); bx1 = Math.max(bx1, l.x1); by0 = Math.min(by0, topOf(l)); by1 = Math.max(by1, l.y + 0.6 * l.size); lx0 = Math.min(lx0, l.x0); lx1 = Math.max(lx1, l.x1); }
        for (const t of s.tables) { bx0 = Math.min(bx0, t.x0); bx1 = Math.max(bx1, t.x1); by0 = Math.min(by0, t.y0); by1 = Math.max(by1, t.y1); }
      }
      // 본문 왼쪽·오른쪽(2026-12-17 사용자 지시 — 여백은 정확히): PDF 에 여백 값이 없다. 잉크 끝(표 테두리·본문 밖으로 나간 표)이 아니라
      // 들여쓰기 없는 글 줄의 시작(가장 왼쪽 무리)·양쪽 맞춤 줄의 끝(가장 오른쪽 무리)으로 정한다. 한/글 PDF 는 좌표를 0.12pt(12 HU) 격자로 내리고
      // 한/글 여백 입력은 0.1mm 단위라, 그 값을 0.1mm 격자에 맞춘다(시험 문서: 5664 → 20.0mm = 5669, 53856 → 5669). 무리가 없으면 예전 잉크 끝.
      const edgeOf = (vals, low) => {
        const v = vals.filter(Number.isFinite).sort((a, b) => (low ? a - b : b - a));
        for (let i = 0; i < v.length; i++) {
          const grp = v.filter(x => Math.abs(x - v[i]) <= 15);
          if (grp.length >= 3) return grp.sort((a, b) => a - b)[grp.length >> 1];
        }
        return null;
      };
      const MM = 7200 / 25.4, snapMM = v => { const s = Math.round(Math.round(v / MM * 10) / 10 * MM); return Math.abs(s - v) <= 30 ? s : null; };
      const allLines = structs.flatMap(s => s.lines);
      const tL = edgeOf(allLines.map(l => l.x0), true), tR = edgeOf(allLines.map(l => l.x1), false);
      // [hwpx-cowork] 2026-12-18 고침 AD-여백: 오른쪽 여백을 0.1mm 칸으로 올려 잡으면 본문 폭이 PDF 의 가장 긴 줄보다 좁아진다(시험 문서 1쪽:
      //   '배 경 훈' 의 '훈' 이 오른쪽 끝 535.5pt 에 딱 닿는데 21.0mm = 5953 HU 로 3 HU 좁아져 '훈' 이 다음 줄로 → 쪽 밀림). 올림이면 내림 칸(20.9mm)을 쓴다.
      const snapDown = v => { const s = snapMM(v); if (s == null || s <= v) return s; const d = Math.round(Math.floor(v / MM * 10) / 10 * MM); return Math.abs(d - v) <= 30 ? d : s; };
      const mL = tL != null ? snapMM(tL) : null, mR = tR != null ? snapDown(W - tR) : null;
      stats.margins = { textLeft: tL, textRight: tR, left: mL, right: mR };
      if (bx0 === Infinity) { bx0 = 0.1 * W; bx1 = 0.9 * W; by0 = 0.1 * H; by1 = 0.9 * H; }
      // [hwpx-cowork] 2026-12-18 고침 AE-여백: 글 줄 끝과 견주는 잉크 끝은 글 줄의 것 — 표는 본문 밖으로 나갈 수 있다(시험 문서 붙임 제목 표:
      //   본문 오른쪽 끝보다 3.75pt 넓어 판정이 깨지고 오른쪽 여백이 잉크 끝으로 잡혀 쪽이 밀렸다). 글 줄이 없으면 예전대로 표까지 넣은 잉크 끝.
      const inkL = Number.isFinite(lx0) ? lx0 : bx0, inkR = Number.isFinite(lx1) ? lx1 : bx1;
      bx0 = Math.max(0, Math.floor(bx0)); by0 = Math.max(0, Math.floor(by0));
      bx1 = Math.min(W, Math.ceil(bx1) + 100); by1 = Math.min(H, Math.ceil(by1) + 200);
      // 글 줄 끝과 잉크 끝이 250 HU 안에서 맞는 쪽만(맞지 않으면 그 쪽 글이 본문 끝까지 가지 않는 문서 — 예전 잉크 끝)
      //   디자인 문서는 글이 여러 자리에서 시작한다 — 세 줄 넘게 시작한 가장 왼쪽 자리를 여백으로 하고, 그보다 왼쪽 글은 글상자로(사용자 지시 '글자 시작 지점을 종이 여백으로')
      if (mL != null && (design || Math.abs(tL - inkL) <= 250) && mL < bx1) bx0 = mL; else stats.margins.left = null;
      if (design) { for (const s of structs) boxOutside(s, bx0); if (stats.margins.right == null) bx1 = Math.min(W, bx1 + R(0.03 * W)); }   // 오른쪽 3%: 대체 글꼴이 조금 넓어도 가장 긴 줄이 꺾이지 않게
      // [hwpx-cowork] 2026-12-30 줄 끝이 한자리에 뚜렷이 모이면(열둘 넘고 모든 줄의 넷에 하나 넘음) 그보다 1em 안쪽으로 튀어나온 몇 줄(마침표가 여백에 걸린 줄)은 보지 않는다 — 한 줄 때문에 본문이 4pt 넓어져 영문 논문의 모든 줄이 벌어졌다
      const flushN = tR != null ? allLines.filter(l => Math.abs(l.x1 - tR) <= 30).length : 0, overN = tR != null ? allLines.filter(l => l.x1 > tR + 30).length : 0;
      const flushSure = flushN >= 12 && flushN >= 0.25 * allLines.length && overN <= Math.max(1, 0.05 * flushN) && inkR - tR <= 1000;
      if (mR != null && !design && (Math.abs(tR - inkR) <= 250 || flushSure) && W - mR > bx0) bx1 = W - mR; else stats.margins.right = null;
      // [hwpx-cowork] 2026-12-30 나눠 바꾸는 큰 PDF: 부분마다 여백을 따로 재면 1~3pt 씩 갈린다 — 앞 부분에서 뚜렷이 잰 본문 좌우를 이 부분의 글이 넘지 않으면(3pt) 그대로 쓴다
      if (stats.parts) {
        const key = `${W}|${H}|${!!design}`, q = S.layout.get(key);
        if (q && inkL >= q.bx0 - 300 && inkR <= q.bx1 + 300) { bx0 = q.bx0; bx1 = q.bx1; } else if (!q && stats.margins.left != null && stats.margins.right != null && allLines.length >= 100) S.layout.set(key, { bx0, bx1 });
      }
      // [hwpx-cowork] 2026-12-18 사용자 지시 '머리글·본문·꼬리글로 용지 여백을 HU 까지 정확히' — 한/글 2022 실측(artifacts/pdf2-margin-20261218, 숨은 한/글 시험지):
      // 한/글 PDF 는 글자를 600dpi 장치 좌표(12 HU 칸)에 찍는다. 쪽 첫 줄(문단 위 간격 없는 첫 줄)의 기준선 칸 = rh((위 여백 + 머리말)/12) + rh(0.85 × 글자 크기/12)
      // (rh = 반올림, .5 는 올림) — 그래서 쪽 첫 줄 칸들의 다수결로 '위 여백 + 머리말'을 12 HU 창 안으로 좁히고, 한/글 여백 입력 단위(mm — 저장은 버림 HU)로 고른다.
      // 머리말 글이 없는 문서는 위 여백·머리말의 나눔이 PDF 에 남지 않는다 — 머리말 10mm 로 둔다(보이는 결과는 합만 정한다).
      const rh = v => Math.floor(v + 0.5), mmHU = mm => Math.floor(mm * MM);
      const grid = hancom && allLines.length >= 10 && allLines.filter(l => Math.abs(l.y / 12 - Math.round(l.y / 12)) < 0.02).length >= 0.9 * allLines.length;
      ctx.hwpGrid = grid;   // 줄 간격 HU 규칙(flow·tableXml)은 한/글 12 HU 칸 PDF 에만 — 다른 PDF(PowerPoint 로 만든 시험 PDF)는 예전 길
      const pickHU = (lo, hi, prefer = []) => {
        for (const v of prefer) if (v >= lo && v <= hi) return v;
        for (let mm = 0; mm <= 1000; mm++) { const v = mmHU(mm / 10); if (v >= lo && v <= hi) return v; }
        return Math.round((lo + hi) / 2);
      };
      let bodyTop = null;
      if (grid) {
        const ks = new Map();
        for (const s of structs) {
          const fl = s.lines.reduce((a, l) => (!a || l.y < a.y ? l : a), null);
          if (!fl || s.tables.some(t => t.y0 < topOf(fl))) continue;
          const k = Math.round(fl.y / 12) - rh(0.85 * Math.round(fl.size / 50) * 50 / 12);
          ks.set(k, (ks.get(k) || 0) + 1);
        }
        const [k] = [...ks].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] || [];
        if (k != null) {
          const lo = 12 * k - 6, hi = 12 * k + 5;
          bodyTop = pickHU(lo, hi, Array.from({ length: 61 }, (_, mm) => mmHU(mm) + mmHU(10)));
          stats.margins.bodyTop = { k, lo, hi, value: bodyTop, pages: ks.get(k) };
        }
      }
      // [hwpx-cowork] 2026-12-29 쪽 맨 위에 선 표는 본문 위 끝(+ 바깥 여백)에서 시작한다 — 글 줄의 다수결보다 위에 있으면 그 줄들은 문단 위 간격만큼 내려온 것이다(시험 문서 25쪽: 다수결 79.2pt, 표 70.7pt
      //   → 표와 그 아래가 모두 8pt 밀렸다). 0.1mm 칸으로 고른다
      if (bodyTop != null) {
        const tops = structs.filter(s => !s.design && s.tables.length).map(s => { const y = Math.min(...s.tables.map(t => t.y0)); return s.lines.some(l => topOf(l) < y) ? null : y; }).filter(y => y != null && y < bodyTop - 100 && y > 2000);
        if (tops.length) { const low = Math.min(...tops); bodyTop = pickHU(low - 24, low, Array.from({ length: 61 }, (_, mm) => mmHU(mm) + mmHU(10))); stats.margins.bodyTop = { ...stats.margins.bodyTop, value: bodyTop, byTable: low }; }
      }
      const region = { x0: bx0, x1: bx1, y0: bodyTop ?? by0, y1: by1 };
      if (bodyTop != null) for (const s of structs) boxAbove(s, bodyTop);   // [hwpx-cowork] 2026-12-28
      // [hwpx-cowork] 2026-12-29 줄 나눔을 되살리는 데 쓰는 문서 낱말 표(표 칸 글까지)
      ctx.text.learnType3(structs.flatMap(q => [...q.lines, ...q.tables.flatMap(t => t.cells.flatMap(c => c.lines || []))]));
      ctx.vocab = vocabulary(structs.flatMap(q => [...q.lines, ...q.tables.flatMap(t => t.cells.flatMap(c => c.lines || []))]));
      // 줄 간격의 흔한 비율(한 줄 문단의 줄 간격으로 쓴다)
      const pcts = new Map();
      const bodyParas = structs.map(s => {
        // 표를 사이에 두고 줄 묶음을 가른다
        const marks = s.tables.map(t => t.y0).sort((a, b) => a - b);
        const chunks = [[]];
        let k = 0;
        for (const l of s.lines) { while (k < marks.length && topOf(l) >= marks[k]) { chunks.push([]); k++; } chunks.at(-1).push(l); }
        // [hwpx-cowork] 2026-12-29 슬라이드: 글상자 하나의 글은 이어서 그린다 — 그리기 차례가 이어지지 않는 줄은 다른 글상자다(카드뉴스의 띠 제목과 그 아래 제목이 한 문단이 되어 띠에 가렸다)
        const zsOf = l => { const v = l.segs.flatMap(q => (q.chars || []).map(c => c.z)).filter(z => z != null); return v.length ? [Math.min(...v), Math.max(...v)] : null; };
        const runsOf = c => { if (!slides) return [c]; const out = []; for (const l of c) { const z = zsOf(l), pz = out.length && zsOf(out.at(-1).at(-1)); if (pz && z && z[0] > pz[1] && z[0] - pz[1] <= 8 && Math.abs(l.x0 - out.at(-1).at(-1).x0) < 40 * l.size) out.at(-1).push(l); else out.push([l]); } return out; };
        // [hwpx-cowork] 2026-12-30 슬라이드: 높이가 같아 한 줄로 읽혔어도, 줄의 한쪽만 담은 상자를 두 글 사이에 그렸으면(색 상자 위의 흰 번호 '3. 2.' + 옆 제목) 따로 놓은 글상자 둘이다
        const apart = l => {
          if (!slides || l.segs.length !== 1) return [l]; const g = l.segs[0], rs = g.runs; if (rs.length < 2 || rs.some(r => !r.uc?.length)) return [l];
          const mid = c => [c.x + c.w / 2, c.y - 0.35 * c.size], has = (f, c) => { const [x, y] = mid(c); return x > f.x0 && x < f.x1 && y > f.y0 && y < f.y1; };
          for (let b = 1; b < rs.length; b++) {
            const L = rs.slice(0, b).flatMap(r => r.uc), Q = rs.slice(b).flatMap(r => r.uc), split = s.floats.some(f => !/^(parabox|textbox|textart|tablebox|line)$/.test(f.kind) && f.z != null && [[L, Q], [Q, L]].some(([a, o]) => a.every(c => has(f, c) && c.z > f.z) && !o.some(c => has(f, c)) && o.every(c => c.z < f.z)));
            if (!split) continue;
            const make = (runs, cs) => { const t = runs.map(r => ({ ...r })); t[t.length - 1].text = t[t.length - 1].text.replace(/\s+$/, ''); const x0 = cs[0].x, x1 = Math.max(...cs.map(c => c.x + c.w)); return { ...l, x0, x1, lead: undefined, segs: [{ ...g, runs: t, text: t.map(r => r.text).join(''), chars: cs, x0, x1 }] }; };
            return [make(rs.slice(0, b), L), ...apart(make(rs.slice(b), Q))];
          }
          return [l];
        };
        const ps = chunks.map(c => c.flatMap(apart)).flatMap(runsOf).flatMap(c => paragraphs(c, bx0, bx1, { grid, hangul: hancom }));
        if (s.design) for (const p of ps) p.natural = false;   // 디자인 쪽: 줄은 디자이너가 끊은 자리 그대로(오른쪽에 그림이 있다)
        return ps;
      });
      for (const ps of bodyParas) for (const p of ps) if (p.lines.length > 1) { const v = R(p.pitch / p.size * 100); if (Math.abs(p.pitch / p.size * 100 - v) <= 0.4) pcts.set(v, (pcts.get(v) || 0) + p.lines.length); }
      const docPct = [...pcts].sort((a, b) => b[1] - a[1])[0]?.[0] || 160;
      // [hwpx-cowork] 2026-12-29 빈칸 꼴은 늘리지도 줄이지도 않은 줄(오른쪽 끝에 못 미친 문단 마지막 줄)로 정한다 — 양쪽 맞춤 줄의 빈칸은 '최소 공백'(문단 condense)만큼 줄어 있을 수 있어, 줄어든 빈칸을
      //   글꼴 빈칸으로 잘못 보았다(42쪽 보고서: 마지막 줄 빈칸 403곳이 모두 0.5em 인데 글꼴 빈칸으로 정해 줄 33곳에 한 자씩 더 들어갔다). 최소 공백은 같은 글자 모양의 문단들에서 가장 많이 줄어든 줄로 정한다
      {
        const keyOf = l => { const n = new Map(); for (const r of l.segs.flatMap(q => q.runs)) n.set(ctx.text.spaceKey(r), (n.get(ctx.text.spaceKey(r)) || 0) + r.text.length); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]; };
        const vote = new Map(), judge = l => { const v = [0, 0]; for (const [adv, half, own] of l.spaceFit || []) { if (Math.abs(half - own) < 0.06 * l.size) continue; if (Math.abs(adv - half) < 0.03 * l.size) v[0]++; else if (Math.abs(adv - own) < 0.03 * l.size) v[1]++; } return v; };
        const free = q => { const l = q.lines.at(-1); return bx1 - l.x1 > 1.5 * l.size && q.align !== 'RIGHT' ? judge(l) : [0, 0]; };
        for (const q of bodyParas.flat()) { const v = free(q), k = keyOf(q.lines.at(-1)); if (!k || !(v[0] + v[1])) continue; const t = vote.get(k) || [0, 0]; vote.set(k, [t[0] + v[0], t[1] + v[1]]); }
        for (const [k, t] of vote) if (t[0] + t[1] >= 5 && Math.max(...t) >= 3 * Math.min(...t)) { ctx.text.opt.spaceBy.set(k, t[0] > t[1] ? 0 : 1); (ctx.spaceSure ??= new Set()).add(k); }
        ctx.voteSpaces?.(bodyParas.flat().filter(q => { if (!ctx.spaceSure?.has(keyOf(q.lines[0]))) return true; const v = free(q); if (v[0] + v[1] >= 3 && Math.max(...v) >= 4 * Math.min(...v)) for (const l of q.lines) for (const g2 of l.segs) for (const r of g2.runs) r.fontSpace = v[0] > v[1] ? 0 : 1; return false; }));
        const tight = new Map();
        for (const q of bodyParas.flat()) if (q.align === 'JUSTIFY' && q.lines.length > 1) for (const l of q.lines.slice(0, -1)) {
          const k = keyOf(l), fs = ctx.text.fontSpaceOf(l.segs.flatMap(z => z.runs).sort((a, b) => b.text.length - a.text.length)[0] || {}), v = (l.spaceFit || []).map(([adv, half, own]) => adv / Math.max(1, fs ? own : half)).sort((a, b) => a - b);
          if (v.length >= 3) { if (!tight.has(k)) tight.set(k, []); tight.get(k).push(v[v.length >> 1]); }
        }
        ctx.condenseBy = new Map(); for (const [k, v] of tight) { const low = v.filter(x => x < 0.97).sort((a, b) => a - b); if (low.length < 3 || low.length < 0.1 * v.length) continue; const c = fitCondense(bodyParas.flat().filter(q => q.align === 'JUSTIFY' && q.natural && q.lines.length > 1 && keyOf(q.lines[0]) === k).map(q => ({ lines: q.lines, end: q.rightEdge })), { measure: ctx.text.measure }); ctx.condenseBy.set(k, c ?? Math.min(75, Math.ceil((1 - low[0]) * 20 - 0.15) * 5)); }
        ctx.spaceKeyOf = keyOf; if (ctx.condenseBy.size) stats.condenseBy = [...ctx.condenseBy].map(([k, v]) => k.replace(/^[A-Z]{6}\+/, '') + '=' + v);
      }
      {
        const spaceOf = l => ctx.text.fontSpaceOf(l.segs.flatMap(q => q.runs).sort((u, v) => v.text.length - u.text.length)[0] || {}); let word = 0, chars = 0; ctx.wrapEdges = wrapEdges(bodyParas.flat());
        for (const q of bodyParas.flat()) if (q.natural) { const e = wrapEvidence(q, bx1, ctx.wrapEdges, spaceOf); if (e.word > 0 && e.word >= 0.25 * e.seen) word++; else if (e.seen) chars++; }
        ctx.docWordWrap = word > chars; stats.wrapMode = `어절 ${word} 글자 ${chars}`;
      }
      // 문단 꾸밈(한/글 2022 실측):
      //  · 문단 바로 왼쪽의 가는 세로 막대 = 문단 왼쪽 테두리. 선 x = 본문 왼쪽 − offsetLeft(문단 왼쪽 여백과 무관), 위 = 문단 위 − offsetTop,
      //    아래 = 문단 위 + 줄 높이 합 + 문단 아래 간격 + offsetBottom.
      //  · 한 줄 제목 바로 왼쪽의 작은 도안 = 그림 글머리표. 그림은 글자 크기(1em) 정사각으로 문단 왼쪽 여백 자리, 위 = 기준선 − 0.85 × 글자 크기에 그려지고
      //    글은 왼쪽 여백 + 1em + textOffset 에서 시작한다.
      for (let i = 0; i < structs.length; i++) {
        const s = structs[i];
        for (const p of bodyParas[i]) {
          if (p.head || p.centered || (p.align !== 'LEFT' && p.align !== 'JUSTIFY') || p.lines[0].segs.length > 1) continue;
          const f = p.lines[0], h = f.size, x = f.x0, top = p.top, last = p.lines.at(-1);
          // 막대: 가는 세로 채움 상자 또는 굵은 세로 선
          const asBar = o => {
            if (o.kind === 'rect' && o.fill && o.fill !== '#FFFFFF' && !o.stroke && !o.hatch && !o.text && o.x1 - o.x0 < h / 3 && o.y1 - o.y0 > 3 * (o.x1 - o.x0))
              return { x: (o.x0 + o.x1) / 2, w: o.x1 - o.x0, y0: o.y0, y1: o.y1, color: o.fill };
            if (o.kind === 'line' && Math.abs(o.x1 - o.x0) < 30 && o.color && o.color !== '#FFFFFF' && !o.dash && (o.lw || 0) >= 50 && o.lw < h / 3)
              return { x: (o.x0 + o.x1) / 2, w: o.lw, y0: Math.min(o.y0, o.y1), y1: Math.max(o.y0, o.y1), color: o.color };
            return null;
          };
          let bar = null;
          const barOf = s.floats.find(o => {
            const c = asBar(o);
            if (!c || !(c.x < x && x - c.x <= 1.5 * h && c.y0 <= top + h / 2 && c.y1 >= last.y - h / 2 && c.y1 - c.y0 < last.y - top + 1.5 * h && c.y1 - c.y0 >= 0.8 * h)) return false;
            bar = c; return true;
          });
          if (barOf) { p.bar = bar; s.floats.splice(s.floats.indexOf(barOf), 1); continue; }
          if (p.lines.length !== 1 || cards) continue;   // [hwpx-cowork] 2026-12-30 카드뉴스에서 글 왼쪽의 작은 조각은 바탕 무늬·아이콘이다 — 글머리표로 묶으면 흰 판에 덮였던 무늬가 글 앞에 찍힌다(카드뉴스 1·2·14쪽)
          // 도안: 글 바로 왼쪽, 줄 높이 안의 작은 조각들(그림 경로·원·다각형·짧은 선)
          const hits = s.floats.filter(o => ['art', 'ellipse', 'polygon', 'line', 'rect'].includes(o.kind) && !o.text && !o.hatch &&
            o.x0 >= x - 2.2 * h && o.x1 <= x && Math.min(o.y0, o.y1) >= top - h / 3 && Math.max(o.y0, o.y1) <= top + h * 4 / 3 &&
            Math.abs(o.x1 - o.x0) <= 1.5 * h && Math.abs(o.y1 - o.y0) <= 1.5 * h);
          if (!hits.length || hits.length > 32) continue;
          const ix0 = Math.min(...hits.map(o => Math.min(o.x0, o.x1))), ix1 = Math.max(...hits.map(o => Math.max(o.x0, o.x1)));
          const iy0 = Math.min(...hits.map(o => Math.min(o.y0, o.y1))), iy1 = Math.max(...hits.map(o => Math.max(o.y0, o.y1)));
          if (ix1 - ix0 < h / 3 || iy1 - iy0 < h / 3 || x - ix0 < 0.8 * h || x - ix1 > h) continue;
          const paths = [];
          let whole = true;
          for (const o of hits) {
            if (o.kind === 'art') { for (const d of o.items) { const q = d.kind === 'art' ? d.path : d.src; if (!q) whole = false; else if (!paths.includes(q)) paths.push(q); } }
            else if (o.src) { if (!paths.includes(o.src)) paths.push(o.src); }
            else whole = false;
          }
          if (!whole || !paths.length) continue;
          // 도안을 글자 크기 정사각(왼쪽 = 도안 왼쪽, 위 = 글 위)에 그린다. 도안이 그 밖으로 나가면 그만큼 넓힌 정사각(한/글이 1em 으로 줄여 그린다)
          // 그림 왼쪽·위는 도안의 잉크(경로 상자 + 선 굵기의 반)에 맞춘다 — 경로 상자에 맞추면 가장자리 획의 반이 잘린다.
          // 문단 왼쪽 여백은 0 아래로 내리지 않으므로 그림 왼쪽은 본문 왼쪽보다 왼쪽으로 가지 않는다.
          const pad = inkPad(paths), kx0 = Math.max(Math.min(bx0, ix0), ix0 - pad);
          const y0 = Math.min(top, iy0 - pad), side = Math.max(h, Math.max(top + h, iy1 + pad) - y0, ix1 + pad - kx0);
          const box = { x0: kx0, y0, x1: kx0 + side, y1: y0 + side };
          let bin;
          try { bin = doc.bin((await svgToPng(artSvg(paths, box), Math.min(256, Math.max(48, R(side / 100 * 6))))).png); } catch { continue; }
          p.icon = { bin, off: (x - kx0) - h };
          p.left = Math.max(0, kx0 - bx0); p.indent = 0;
          for (const o of hits) s.floats.splice(s.floats.indexOf(o), 1);
          stats.iconBullets = (stats.iconBullets || 0) + 1;
        }
      }
      // 바탕쪽·머리말·꼬리말
      // 한/글 2022 실측: 머리말 안 '종이 기준' 개체는 (왼쪽 여백, 위 여백)만큼, 꼬리말 안 개체는 (왼쪽 여백,
      // 꼬리말 영역 위)만큼 밀리고 꼬리말 개체는 그 영역 위로 올라가지 못한다. 바탕쪽·본문은 그대로다. 머리말·꼬리말의 글은 영역 위에서부터 흐른다.
      // → 위 여백 0(머리말 높이 = 본문 위)으로 두고 머리말 개체는 왼쪽 여백만 뺀다.
      const tiny = doc.cp({ size: 100 }), hold = doc.pp({ line: 100, lineType: 'FIXED' });
      const { clusters, splitByImages } = await import('./vector.js');
      const emit = async (list, org) => {
        const order = rankFloats(list);
        if (process.env.PDF2_EMIT_DEBUG) console.error('emit', order.map(o => [o.f.kind, o.k, o.f.front ? 'F' : 'B', Math.round(o.f.x0), Math.round(o.f.y0)].join(':')).join(' '));
        return (await Promise.all(order.map(o => floatXml(ctx, o.f, org)))).join('');
      };
      const HORG = { x: bx0, y: 0 };
      const floatsOf = (b, pics = []) => {
        const fl = [];
        for (const o of b.boxes || []) fl.push({ kind: 'rect', ...o });
        for (const o of b.rules || []) fl.push({ kind: 'line', ...o });
        for (const o of b.diags || []) fl.push({ kind: 'line', ...o });
        for (const o of b.hatches || []) fl.push({ kind: 'rect', x0: o.x0, y0: o.y0, x1: o.x1, y1: o.y1, hatch: { style: o.style, color: o.color }, z: o.z });
        for (const o of b.shapes || []) fl.push({ kind: o.kind, ...o, x0: o.box.x0, y0: o.box.y0, x1: o.box.x1, y1: o.box.y1 });
        if (b.arts?.length) for (const grp of clusters(b.arts.map(a => ({ ...a.box, a })), 250).flatMap(l => splitByImages(l, [...(b.images || []), ...pics], i => i.a.z ?? 0))) {
          fl.push({ kind: 'art', x0: Math.min(...grp.map(i => i.x0)), y0: Math.min(...grp.map(i => i.y0)), x1: Math.max(...grp.map(i => i.x1)), y1: Math.max(...grp.map(i => i.y1)), z: Math.min(...grp.map(i => i.a.z)), items: grp.map(i => ({ kind: 'art', path: i.a })) });
        }
        for (const o of b.images || []) fl.push({ kind: 'image', ...o.box, z: o.z, image: o });
        for (const o of b.rot || []) fl.push({ kind: 'textart', x0: o.x0, y0: o.y0, x1: o.x1, y1: o.y1, rot: o });
        return fl;
      };
      const byKind = items => { const b = {}; for (const e of items) if (e.kind !== 'seg') (b[e.kind] ||= []).push(e.o); return b; };
      const textBox = (seg, line) => { const one = lineOf(line, [seg]); const zs = (seg.chars || []).map(c => c.z).filter(z => z != null); return { kind: 'textbox', x0: seg.x0, y0: topOf(one), x1: seg.x1, y1: topOf(one) + R(one.size * 1.2), z: zs.length ? Math.min(...zs) : 9000, line: one }; };
      // 작은 상자(40pt 이하) 안에 통째로 든 글 조각은 그 상자의 글로 — 남은 조각을 돌려준다
      const withBoxText = (floats, pairs) => pairs.filter(pr => {
        const l = lineOf(pr.line, [pr.seg]), t = topOf(l);
        const box = floats.find(f => f.kind === 'rect' && !f.text && !f.hatch && f.fill && f.x1 - f.x0 <= 4000 && f.y1 - f.y0 <= 4000 &&
          pr.seg.x0 >= f.x0 - 30 && pr.seg.x1 <= f.x1 + 30 && t >= f.y0 - 100 && l.y <= f.y1 + 30);
        if (box) { box.text = l; return false; }
        return true;
      });
      // 쪽 꾸밈 항목 → 떠 있는 개체(도형·그림·글맵시 + 글은 상자 글 또는 글상자)
      const toFloats = (items, skip = null, pics = []) => {
        const fl = floatsOf(byKind(items), pics);
        for (const pr of withBoxText(fl, items.filter(e => e.kind === 'seg' && !(skip && skip.has(e))).map(e => ({ seg: e.seg, line: e.line })))) fl.push(textBox(pr.seg, pr.line));
        return fl;
      };
      const isTop = b => b.y1 <= by0 + 50;
      const inWidth = seg => seg.x0 >= bx0 - 50 && seg.x1 <= bx1 + 50;
      const furn = g.pages.map(p => p.furn || []);
      const nPages = g.pages.length;
      // 쪽 번호: 같은 자리의 글이 쪽이 d 늘 때 숫자도 d 는다(이웃 두 쪽 안에서) → 쪽 번호 필드. pageBase[i] = 그 쪽의 (번호 − i) — 달라지는 쪽에 '새 번호로 시작'.
      // 앞에 0 을 붙인 표기('01')는 번호가 한 자리인 동안만 필드의 앞 글자로 나타낼 수 있다 — 아니면 글로 둔다.
      const pageBase = new Array(nPages).fill(null);
      {
        const bySlot = new Map();
        furn.forEach((list, i) => { for (const e of list) if (e.kind === 'seg') { if (!bySlot.has(e.slot)) bySlot.set(e.slot, []); bySlot.get(e.slot).push({ e, i, m: NUM.exec(e.seg.text.trim()) }); } });
        for (const [slot, list] of bySlot) {
          const nums = list.filter(x => x.m);
          const hit = nums.filter(x => nums.some(y => y !== x && Math.abs(y.i - x.i) <= 2 && y.m[1] === x.m[1] && (y.m[3] || '') === (x.m[3] || '') && Number(y.m[2]) - Number(x.m[2]) === y.i - x.i));
          if (!hit.length) continue;
          // 같은 자리·같은 앞뒤 글의 숫자인데 이웃과 이어지지 않는 것 = 번호를 새로 시작한 쪽
          for (const x of nums) if (!hit.includes(x) && hit.some(y => y.m[1] === x.m[1] && (y.m[3] || '') === (x.m[3] || ''))) hit.push(x);
          const padded = hit.some(x => x.m[2].length > 1 && x.m[2][0] === '0');
          if (padded && !(hit.every(x => x.m[2].length === 2) && Math.max(...hit.map(x => Number(x.m[2]))) <= 9)) continue;
          // [hwpx-cowork] 2026-12-30 나눠 바꾸는 부분의 쪽 번호가 모두 같은 자릿수(301~600쪽)면 왼쪽·가운데·오른쪽이 모두 한자리라 가름할 수 없다 — 본문이나 종이의 가운데에 있으면 가운데 맞춤이다
          const wob = k => Math.max(...hit.map(x => x.e.seg[k])) - Math.min(...hit.map(x => x.e.seg[k])), cx = (hit[0].e.seg.x0 + hit[0].e.seg.x1) / 2;
          const mid = !!stats.parts && !slot.startsWith('XC') && wob('x0') <= 60 && wob('x1') <= 60 && [(bx0 + bx1) / 2, W / 2].some(v => Math.abs(v - cx) <= 300);
          for (const x of hit) { x.e.seg.pageNum = { before: x.m[1], after: x.m[3] || '', pad: padded ? '0' : '' }; x.e.seg.alignRight = slot.startsWith('XR'); x.e.seg.alignCenter = slot.startsWith('XC') || mid; pageBase[x.i] ??= Number(x.m[2]) - x.i; }
        }
      }
      const pageNo = [];
      { let cur = 1; for (let i = 0; i < nPages; i++) { if (pageBase[i] != null && pageBase[i] + i >= 1) cur = pageBase[i]; pageNo.push(cur + i); } }
      const start = pageNo[0] || 1;
      // 가족(채운 상자와 그 안의 것)을 한 단위로 본다. 열쇠 = 모습(색·글)까지 — 쪽 번호 필드가 된 자리는 쪽마다 같은 것
      const keyOf = e => (e.kind === 'seg' ? (e.seg.pageNum ? 'PN|' + e.slot : e.slot + '|' + e.seg.text) : e.sig);
      const families = furn.map(list => {
        const m = new Map();
        for (const e of list) { if (!m.has(e.root)) m.set(e.root, []); m.get(e.root).push(e); }
        return [...m].map(([root, members]) => ({ band: root.band, members, key: [keyOf(root), ...members.filter(e => e !== root).map(keyOf).sort()].join('>') }));
      });
      // 바탕쪽 = 본문 옆·본문 높이에 걸친 꾸밈 가운데 구역의 모든 쪽(또는 모든 홀수 쪽·모든 짝수 쪽)에 똑같이 있는 것. 쪽·장마다 바뀌는 것은 그 쪽 머리말의 개체로.
      // [hwpx-cowork] 2026-12-29 머리말·꼬리말의 개체는 본문 왼쪽 여백보다 왼쪽에 설 수 없다(한/글 2022 실측: 음수 자리는 0 — 여백만큼 오른쪽으로 밀린다).
      //   그런 꾸밈(종이 끝에서 시작하는 바탕 사진·띠)은 모든 쪽에 같으면 바탕쪽으로, 아니면 그 쪽 본문의 개체로 둔다. 바탕쪽·본문은 종이 기준 자리 그대로다.
      for (const l of families) for (const f of l) f.outside = f.members.some(e => e.box.x0 < bx0 - 50);
      const backKeys = families.map(l => new Set(l.filter(f => f.band === 'back' || f.outside).map(f => f.key)));
      const isOdd = i => pageNo[i] % 2 === 1;
      const masterType = f => {
        if (f.band !== 'back' && !f.outside) return null;
        if (backKeys.every(k => k.has(f.key))) return 'BOTH';
        for (const odd of [true, false]) if (backKeys.some((k, i) => isOdd(i) === odd) && backKeys.every((k, i) => (isOdd(i) === odd) === k.has(f.key))) return odd ? 'ODD' : 'EVEN';
        return null;
      };
      const masterIds = [];
      for (const type of ['BOTH', 'ODD', 'EVEN']) {
        const at = families.findIndex(l => l.some(f => masterType(f) === type));
        if (at < 0) continue;
        const fl = toFloats(families[at].filter(f => masterType(f) === type).flatMap(f => f.members));
        if (!fl.length) continue;
        masterIds.push(masters.length);
        masters.push({ type, paras: [X.para([X.run(null, doc.cp({ size: 1000 }), await emit(fl))], hold)] });
        stats.master += fl.length;
      }
      // 머리말·꼬리말의 글: 조각마다 문단 하나 — 왼쪽 여백 = 조각 자리, 고정 줄 간격 = 다음 조각 위까지(같은 줄의 조각은 줄 높이 0 에 가깝게 겹쳐 놓인다).
      // 본문 오른쪽 끝을 넘는 조각은 오른쪽 여백을 음수로 주어 한 줄에 둔다. 줄 위 = 기준선 − 0.85 × 글자 크기(고정 줄 간격이 작아도 같다).
      const bandParas = (pairs, fx, y0, stops = []) => {
        const items = pairs.map(({ seg, line }) => { const l = lineOf(line, [seg]); return { l, top: topOf(l) }; }).sort((a, c) => a.top - c.top || a.l.x0 - c.l.x0);
        const gap0 = Math.max(1, items.length ? items[0].top - y0 : 100);
        const out = [X.para([X.run(null, tiny, fx)], doc.pp({ line: gap0, lineType: 'FIXED' }))];
        let cursor = y0 + gap0;
        items.forEach((it, i) => {
          const next = items[i + 1];
          const h = next ? Math.max(1, next.top - cursor) : R(it.l.size * 1.2);
          // 오른쪽 끝이 같은 쪽 번호, 또는 쪽 가운데보다 오른쪽에 있는 한 조각 글의 끝 바로 오른쪽(−0.5pt ~ 글자 크기 1em — 선은 가운데 좌표라 굵기만큼 여유)에서 세로로 그 줄에 걸친 개체가 시작하면
          // (막대에 붙여 끝을 맞춘 머리말 글) = 오른쪽 맞춤
          const abut = it.l.segs.length === 1 && it.l.x0 > (bx0 + bx1) / 2 &&
            stops.some(b => b.x0 >= it.l.x1 - 50 && b.x0 - it.l.x1 <= Math.max(300, it.l.size) && b.y0 <= it.l.y && b.y1 >= it.top);
          const right = it.l.segs[0].alignRight || abut;
          // 가운데가 같은 쪽 번호('- 7 -' · '- 29 -') = 가운데 맞춤 — 꼬리말 하나로 모든 쪽의 번호가 제자리에 선다
          const cx = (it.l.x0 + it.l.x1) / 2;
          out.push(X.para(ctx.text.lineRuns(it.l), doc.pp(it.l.segs[0].alignCenter ? { align: 'CENTER', left: Math.max(0, 2 * cx - bx0 - bx1), right: Math.max(0, bx0 + bx1 - 2 * cx), line: h, lineType: 'FIXED' }
            : right ? { align: 'RIGHT', right: bx1 - it.l.x1, line: h, lineType: 'FIXED' }
            : { left: Math.max(0, it.l.x0 - bx0), right: Math.min(0, bx1 - it.l.x1 - 500), line: h, lineType: 'FIXED' })));
          cursor += h;
        });
        return out;
      };
      // 머리말 = 본문 위 띠의 꾸밈 + 바탕쪽에 두지 못한(쪽·장마다 바뀌는) 꾸밈
      // 쪽마다 본문 개체로 돌릴 것(own) = 밀리는 것 + 그것과 겹치는 것(앞뒤 차례가 한 층 안에서 지켜지게)
      // [hwpx-cowork] 2026-12-29 머리말·꼬리말의 개체는 본문의 '글 뒤' 개체보다 나중에 그려진다(한/글 2022 실측). 그래서 본문 그림·도형보다 먼저 그린 채운 바탕을 머리말에 두면
      //   그 그림을 덮는다(소개자료 장 표지의 삽화 셋이 인쇄에서 사라졌다) — 그런 바탕은 그 쪽 본문의 개체로
      const bodyOwn = families.map((l, pi) => {
        const over = [...structs[pi].floats.map(o => ({ ...o, z: o.z ?? o.d?.z })), ...(g.pages[pi].images || []).map(im => ({ ...im.box, z: im.z }))].filter(o => o.kind !== 'textbox' && o.x1 != null);
        for (const f of l) if (!f.outside && f.members.some(e => (e.o?.fill || e.kind === 'images') && over.some(o => !(e.o && (o === e.o || o.image === e.o)) && (o.z ?? 1e9) > (e.o?.z ?? -1) && Math.min(o.x1, e.box.x1) - Math.max(o.x0, e.box.x0) > 200 && Math.min(o.y1, e.box.y1) - Math.max(o.y0, e.box.y0) > 200))) f.covers = true;
        const rest = l.filter(f => !masterType(f)), out = new Set(rest.filter(f => f.outside || f.covers));
        const lap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
        for (let grow = out.size > 0; grow;) { grow = false; for (const f of rest) if (!out.has(f) && [...out].some(o => o.members.some(a => f.members.some(b => lap(a.box, b.box))))) { out.add(f); grow = true; } }
        return out;
      });
      const headOf = i => families[i].filter(f => !bodyOwn[i].has(f) && !masterType(f) && f.band !== 'bottom');
      const footOf = i => families[i].filter(f => !bodyOwn[i].has(f) && !masterType(f) && f.band === 'bottom');
      const keysOf = pick => g.pages.map((p, i) => pick(i).map(f => f.key).sort().join('\n'));
      const headKeys = keysOf(headOf), footKeys = keysOf(footOf), footKeys0 = [...footKeys];
      const runHeaders = headKeys.some(Boolean);
      // 홀·짝 쪽으로 번갈아 다르면 홀수·짝수 머리말(꼬리말)로 — 새 것은 같은 쪽 종류의 앞 것과 다를 때만
      const changes = (keys, step) => keys.reduce((n, k, i) => n + (i < step || k !== keys[i - step] ? 1 : 0), 0);
      const headParity = runHeaders && changes(headKeys, 2) < changes(headKeys, 1);
      const headerOf = async (i, type = 'BOTH') => {
        const items = headOf(i).flatMap(f => f.members);
        // 본문 위 띠 안, 본문 폭 안의 글(상자에 든 것이 아닌)은 머리말의 진짜 글, 나머지는 개체
        const flowing = new Set(items.filter(e => e.kind === 'seg' && e.root === e && e.band === 'top' && inWidth(e.seg) && isTop(e.box)));
        stats.headers++;
        return `<hp:ctrl><hp:header id="${doc.nid() % 100000}" applyPageType="${type}">${X.sublist(bandParas([...flowing].map(e => ({ seg: e.seg, line: e.line })), await emit(toFloats(items, flowing), HORG), 0, items.filter(e => e.kind !== 'seg').map(e => e.box)))}</hp:header></hp:ctrl>`;
      };
      // 꼬리말 영역 위 = 아래 띠 꾸밈의 가장 높은 자리 바로 위(= 종이 높이 − 아래 여백 − 꼬리말 높이). 본문과 겹치면 꼬리말을 만들지 않고 그 쪽의 개체로 둔다.
      const bottoms = g.pages.flatMap((p, i) => footOf(i).flatMap(f => f.members));
      let bottomM = Math.min(Math.max(0, H - by1), 1000), footerM = 0, footTop = null;
      if (bottoms.length) {
        const top = Math.min(...bottoms.map(e => e.box.y0)) - 50, last = Math.max(...bottoms.map(e => (e.kind === 'seg' ? e.line.y + R(0.3 * e.line.size) : e.box.y1)));
        if (top >= by1 - 200) { footTop = top; bottomM = Math.max(0, Math.min(1000, H - last - 100)); footerM = H - bottomM - footTop; }
      }
      // [hwpx-cowork] 2026-12-29 행이 쪽 끝에서 잘린 표(다음 쪽 맨 위에 같은 폭의 표가 첫 칸이 빈 행으로 이어진다)가 있으면 그 잘린 자리 + 표 바깥 아래 여백이 본문 아래 끝이다. 쪽 번호 바로 위까지로 두면
      //   한/글이 그 행의 줄을 앞 쪽에 더 넣어 뒤 쪽들이 한 줄씩 밀린다(시험 문서 30~32쪽). 다른 쪽 내용이 그보다 아래까지 있으면 쓰지 않는다
      if (!slides) {
        const bt = bodyTop ?? by0, textOf = c => (c.lines || []).flatMap(l => l.segs.map(q => q.text)).join('').trim(); let edge = null;
        for (let i = 0; i + 1 < structs.length; i++) {
          const ta = structs[i].tables, tb = structs[i + 1].tables; if (!ta.length || !tb.length) continue;
          const u = ta.reduce((m, t) => (t.y1 > m.y1 ? t : m)), v = tb.reduce((m, t) => (t.y0 < m.y0 ? t : m)), row = v.cells.filter(c => c.r === 0).sort((p, q) => p.c - q.c);
          if (Math.abs(u.x0 - v.x0) > 100 || Math.abs(u.x1 - v.x1) > 100 || v.y0 - bt > 600 || v.y0 < bt - 50 || !row.length || textOf(row[0]) || !row.some(textOf)) continue;
          if (structs[i].lines.some(l => l.y > u.y1) || structs[i + 1].lines.some(l => l.y < v.y0)) continue;
          edge = Math.max(edge ?? 0, u.y1 + Math.max(0, v.y0 - bt) + 60);
        }
        const low = Math.max(...structs.map(q => Math.max(0, ...q.lines.map(l => l.y + 0.15 * l.size), ...q.tables.map(t => t.y1))));
        if (edge != null && low <= edge && edge < (footTop ?? H - bottomM)) {
          if (footTop != null) { footTop = Math.round(edge); footerM = H - bottomM - footTop; } else bottomM = Math.round(H - edge);
          stats.margins.bodyBottom = { byCut: Math.round(edge), low: Math.round(low) };
        }
      }
      // [hwpx-cowork] 2026-12-18 쪽 번호만 있는 아래 띠(가운데 '- n -' 또는 'n') = 한/글 '쪽 번호 매기기'(원본 한/글 문서의 꼴 — 꼬리말이 아니다).
      // 한/글 2022 실측: 쪽 번호 기준선 = 용지 높이 − 아래 여백 − (0.24 × 쪽 번호 글자 크기 − 7.5) — 꼬리말 크기와 무관, 가로는 본문 가운데, 글자는 '쪽 번호' 글자 스타일.
      // 그래서 쪽 번호 칸에서 아래 여백을 12 HU 창으로 좁혀 mm 로 고르고, 꼬리말은 모든 본문(글 줄 아래 = 기준선 + 0.15 × 크기)이 드는 가장 큰 mm 로 둔다.
      let pageNumCtrl = null;
      if (grid && bodyTop != null && bottoms.length && bottoms.every(e => e.kind === 'seg' && e.seg.pageNum && e.seg.alignCenter)) {
        const sides = new Set(bottoms.map(e => `${e.seg.pageNum.before.trim()}|${e.seg.pageNum.after.trim()}`));
        const side = sides.size === 1 ? { '-|-': '-', '|': '' }[[...sides][0]] : undefined;
        const ys = new Set(bottoms.map(e => Math.round(e.line.y / 12))), sizes = new Set(bottoms.map(e => Math.round(e.line.size / 50) * 50));
        if (side != null && ys.size === 1 && sizes.size === 1) {
          const dev = [...ys][0], S = [...sizes][0], c = 0.24 * S - 7.5;
          const bottom = pickHU(Math.ceil(H - c - 12 * dev - 6 - 1.5), Math.floor(H - c - 12 * dev + 6 + 1.5));
          let low = 0;
          for (const s of structs) { for (const l of s.lines) low = Math.max(low, l.y + 0.15 * l.size + 6); for (const t of s.tables) low = Math.max(low, t.y1 + 6); }
          let footer = 0;
          for (let mm = 60; mm >= 0; mm--) if (H - bottom - mmHU(mm) >= low) { footer = mmHU(mm); break; }
          const e0 = bottoms[0];
          doc.normalStyle();
          if (!stats.parts || !doc.styles.some(q => q.name === '쪽 번호')) doc.styles.push({ name: '쪽 번호', eng: 'Page Number', type: 'CHAR', pp: 0, cp: ctx.text.cpOf(e0.seg.runs[0], 0) });
          pageNumCtrl = `<hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="${side}"/></hp:ctrl>`;
          footTop = null; bottomM = bottom; footerM = footer;
          stats.margins.pageNum = { dev, size: S, bottom, footer, contentLow: Math.round(low) };
        }
      }
      // 꼬리말이 없는 쪽(표지·장 표지)은 꼬리말을 바꾸지 않고 그 쪽에서 감춘다(원본 한/글 문서의 꼴 — '감추기'). 앞쪽 쪽들이 비었으면 첫 꼬리말을 첫 쪽에 둔다.
      const firstFoot = footKeys.findIndex(Boolean);
      const footHide = footKeys.map(k => footTop != null && firstFoot >= 0 && !k);
      const footSrc = footKeys.map((k, i) => { if (k) return i; let j = i; while (j >= 0 && !footKeys[j]) j--; return j >= 0 ? j : firstFoot; });
      for (let i = 0; i < footKeys.length; i++) if (!footKeys[i] && firstFoot >= 0) footKeys[i] = footKeys[footSrc[i]];
      const footParity = footTop != null && changes(footKeys, 2) < changes(footKeys, 1);
      const footerOf = async (i, type = 'BOTH') => {
        const items = footOf(i).flatMap(f => f.members);
        const flowing = new Set(items.filter(e => e.kind === 'seg' && e.root === e && e.seg.x0 >= bx0 - 50));
        stats.footers++;
        return `<hp:ctrl><hp:footer id="${doc.nid() % 100000}" applyPageType="${type}">${X.sublist(bandParas([...flowing].map(e => ({ seg: e.seg, line: e.line })), await emit(toFloats(items, flowing), { x: bx0, y: footTop }), footTop, items.filter(e => e.kind !== 'seg').map(e => e.box)))}</hp:footer></hp:ctrl>`;
      };
      if (process.env.PDF2_FURN_DEBUG != null) families.forEach((l, i) => console.error('쪽', i + 1, '본문', g.pages[i].bodyBox && [g.pages[i].bodyBox.y0, g.pages[i].bodyBox.y1].map(v => (v / 100).toFixed(1)), 'top', l.filter(f => f.band === 'top').length, 'bottom', l.filter(f => f.band === 'bottom').length, 'back', l.filter(f => f.band === 'back').length, '바탕쪽감', l.filter(f => masterType(f)).length, '| back:', JSON.stringify(l.filter(f => f.band === 'back').map(f => f.key.replace(/\|/g, ' ').slice(0, 46) + ' ×' + backKeys.filter(k => k.has(f.key)).length))));
      if (process.env.PDF2_FURN_DEBUG != null) console.error('꼬리말 열쇠', footKeys.map(k => k.replace(/\n/g, ' ⏎ ')), '홀짝', footParity, '쪽 번호', pageNo);
      const hdrM = bodyTop != null && !runHeaders && bodyTop >= mmHU(10) ? mmHU(10) : 0;
      const sec = X.secPr({ pw: W, ph: H, left: bx0, right: Math.max(0, W - bx1), top: runHeaders ? 0 : (bodyTop ?? by0) - hdrM, header: runHeaders ? (bodyTop ?? by0) : hdrM,
        bottom: bottomM, footer: footerM, masters: masterIds, pageStart: start !== 1 ? start : 0 });
      // 쪽을 넘는 표(사용자 결정 2026-12-17 — 쪽 모양보다 '한 표'라는 정보가 중요하다): 쪽 맨 아래 표(그 아래 글 없음)와 다음 쪽 맨 위 표(그 위 글 없음)가
      // 좌우 끝이 같고, 다음 쪽 표의 첫 행(들)이 앞 표의 제목 행과 칸 자리·글까지 같으면(= 한/글의 제목 줄 되풀이) 한 표로 잇는다.
      // 되풀이된 제목 행은 빼고 제목 칸 표시 + 제목 줄 되풀이로 둔다(원본 한/글 문서의 꼴). 열 경계는 합친다. 다음 쪽은 쪽 나누기 없이 표 다음부터 흐른다 —
      // 한/글이 표를 다시 나누므로 뒤 내용이 앞 쪽으로 올라갈 수 있다(같은 글꼴이 없으면 줄 높이를 HU 까지 맞출 수 없다 — 오류로 세지 않음).
      const cellText = c => (c.paras || []).flatMap(p => p.lines.flatMap(l => l.segs.map(s => s.text))).join('').replace(/\s+/g, '');
      const headerRows = (h, b) => {
        // h 의 위 k 행과 b 의 위 k 행이 같은가(칸 자리 1pt 안·행 높이 1pt 안·글 같음, k 행 경계를 넘는 칸 없음) — 가장 큰 k
        let best = 0;
        for (let k = 1; k <= Math.min(4, h.ys.length - 1, b.ys.length - 2); k++) {
          const ha = h.hdrCells.filter(c => c.r < k), hb = b.cells.filter(c => c.r < k);
          if (!ha.length || ha.length !== hb.length || ha.some(c => c.r + c.rs > k) || hb.some(c => c.r + c.rs > k)) continue;
          // [hwpx-cowork] 2026-12-28 앞 쪽들에서 이미 되풀이가 확인된 제목 행은 높이가 달라도(위 여백만큼 큰 행 — 시험 문서 6쪽) 글·칸이 같으면 제목이다
          if (Math.abs((h.hdrYs[k] - h.hdrYs[0]) - (b.ys[k] - b.ys[0])) > (h.headerRows >= k || (h.softTop && b.softTop) ? 1500 : 100)) continue;
          const same = hb.every(c => ha.some(d => d.r === c.r && d.rs === c.rs && Math.abs(d.x0 - c.x0) <= 100 && Math.abs(d.x1 - c.x1) <= 100 && cellText(d) === cellText(c)));
          if (same && ha.some(c => cellText(c))) best = k;
        }
        return best;
      };
      const allDesign = structs.every(q => q.design), inPlace = q => !!q.design && (allDesign || !!q.cards);   // [hwpx-cowork] 2026-12-30 표까지 제자리에 두는 쪽: 구역 전체가 디자인 쪽이거나, 카드뉴스·인포그래픽 쪽
      const cont = new Array(g.pages.length).fill(null);       // cont[i] = 이 쪽 맨 위 표를 앞 쪽 표에 이었다 → { bottom: 이 쪽에서 표가 끝나는 자리 }
      if (process.env.PDF2_JOIN_TABLES !== '0' && !slides) for (let i = 0; i + 1 < g.pages.length; i++) {
        const sa = structs[i], sb = structs[i + 1];
        const a = sa.tables.length ? sa.tables.reduce((m, t) => (t.y1 > m.y1 ? t : m)) : null, b = sb.tables.length ? sb.tables.reduce((m, t) => (t.y0 < m.y0 ? t : m)) : null;
        if (!a || !b || inPlace(sa) || inPlace(sb)) continue;        // [hwpx-cowork] 2026-12-30 디자인 쪽의 표는 그 쪽의 그림이다 — 다음 쪽 표와 잇지 않는다
        const below = bodyParas[i].some(p => p.top > a.y0) || sa.tables.some(t => t !== a && t.y0 >= a.y1 - 50);
        const above = bodyParas[i + 1].some(p => p.top < b.y0) || sb.tables.some(t => t !== b && t.y0 < b.y0 + 50);
        if (below || above || by1 - a.y1 > 2000 || Math.abs(a.x0 - b.x0) > 100 || Math.abs(a.x1 - b.x1) > 100) continue;
        const head = a.join || a, endA = a.y1;                   // 앞 쪽에서 이미 이어 온 표면 그 맨 앞 표 · endA = 이 쪽에서 표가 끝나는 자리(이으면 a.y1 이 늘어난다)
        head.hdrCells ??= head.cells.map(c => ({ ...c })); head.hdrYs ??= [...head.ys];
        // 제목 줄이 되풀이되지 않아도 위 자리 조건이 맞으면 잇는다(사용자 결정 2026-12-17 '우연히 이어도 괜찮다 한 표로 잇는다') — 되풀이된 제목 행만 뺀다
        // [hwpx-cowork] 2026-12-29 가로줄만 있는 표의 열 경계는 글 사이의 가운데라 쪽마다 다르다(문항 길이) — 열 수가 같고 앞 쪽 경계가 다음 쪽 글을 가르지 않으면 앞 쪽 경계로 맞춘다
        //   (두면 열이 하나 늘고 되풀이된 제목도 못 알아본다)
        if (head.softTop && b.softTop && head.xs.length === b.xs.length) {
          const at = x => b.cells.some(c => (c.paras || []).some(p => p.lines.some(l => l.segs.some(q => q.x0 < x - 60 && q.x1 > x + 60)))), near = (x, j) => x > b.xs[Math.max(0, j - 1)] && x < b.xs[Math.min(b.xs.length - 1, j + 1)];
          if (head.xs.every((x, j) => Math.abs(x - b.xs[j]) <= 100 || (j > 0 && j < b.xs.length - 1 && near(x, j) && !at(x)))) { b.xs = [...head.xs]; for (const c of b.cells) { c.x0 = b.xs[c.c]; c.x1 = b.xs[c.c + c.cs]; } }
        }
        const k = headerRows(head, b);
        // [hwpx-cowork] 2026-12-29 자리만 맞는 다른 표는 잇지 않는다 — 이으면 다음 쪽 표의 첫 행(대개 제목 행)이 앞 쪽 남은 자리로 올라가 그 쪽에서 사라진다(시험 문서 2쪽 '연번…', 시험 문서 28쪽 '구분…').
        //   같은 표의 조각은 열 경계를 나누고, 되풀이된 제목이 아니면 색칠한 제목 행으로 시작하지 않는다. ① 안쪽 열 경계가 한쪽에만 있거나 하나도 같지 않다 ② 제목 되풀이가 아닌데 첫 행만 모두 색칠한 칸이다
        //   ③ 다음 쪽 첫 행이 앞 쪽 표 아래에 들 자리가 있었다(한/글은 들어가는 행을 앞 쪽에 놓는다)
        if (!k) {
          const inner = t => t.xs.filter(x => x > t.xs[0] + 200 && x < t.xs.at(-1) - 200), ia = inner(head), ib = inner(b), tint = c => c.fill && !/^#FFFFFF$/i.test(c.fill);
          const row0 = b.cells.filter(c => c.r === 0), rest = b.cells.filter(c => c.r > 0);
          if (!!ia.length !== !!ib.length || (ia.length && !ib.some(x => ia.some(v => Math.abs(v - x) <= 100)))) continue;
          if (row0.length > 1 && row0.every(tint) && rest.length && !rest.every(tint)) continue;
          if (b.ys.length > 1 && by1 - a.y1 >= b.ys[1] - b.ys[0] + 100) continue;
        }
        // [hwpx-cowork] 2026-12-29 가로줄만 있는 표는 윗변이 없어 제목 행 높이를 글에서 어림했다. 되풀이된 제목이면 두 쪽의 높이가 같아야 하므로 다음 쪽 조각(본문 위 + 한/글 기본 바깥 여백 1mm 에서 시작)에서
        //   진짜 높이를 얻는다 — 앞 쪽 글을 덮지 않을 때만
        if (k && head.softTop && b.softTop && head.joinedTo == null) {
          const hh = b.ys[1] - region.y0 - 283, top = head.ys[1] - hh, was = head.ys[1] - head.ys[0];
          if (hh > was && hh < was + 1500 && !bodyParas[i].some(p => p.lines.some(l => l.y < head.ys[1] && l.y + 0.2 * l.size > top)) && !sa.tables.some(t => t !== a && t.y1 > top)) {
            for (const [t, y] of [[head, top], [b, region.y0 + 283]]) { for (const c of t.cells) if (c.r === 0 && c.y0 != null) c.y0 = y; t.y0 = t.ys[0] = y; }
            head.hdrYs[0] = top;
          }
        }
        if (k) head.headerRows = Math.max(head.headerRows || 0, k);
        const xs = [...head.xs];
        for (const x of b.xs) if (!xs.some(v => Math.abs(v - x) <= 60)) xs.push(x);
        xs.sort((p, q) => p - q);
        const col = x => xs.reduce((k, v, j) => (Math.abs(v - x) < Math.abs(xs[k] - x) ? j : k), 0);
        // [hwpx-cowork] 2026-12-18 시험 문서 47~50쪽(66행 표): 칸 가장자리도 합친 열 경계로 맞춘다 — 칸 폭은 칸 가장자리로 쓰므로, 선 없는 바깥 변을 칠로 잡아
        //   쪽마다 48·60 HU 다른 가장자리가 남으면 이어진 쪽 칸이 열보다 넓어져 한/글이 표 전체를 48 HU 밀어 그렸다
        const remap = c => { const c0 = col(c.x0), c1 = col(c.x1); return { ...c, c: c0, cs: Math.max(1, c1 - c0), x0: xs[c0], x1: xs[Math.max(c1, c0 + 1)] }; };
        const nr = head.ys.length - 1;
        // [hwpx-cowork] 2026-12-28 이어진 쪽의 첫 행 첫 칸이 비었으면 앞 쪽의 행(또는 세로로 합친 칸)이 쪽을 넘어 이어진 것 — 행을 나눠도 되는 표다. 모든 이음이 새 행에서 시작하면
        //   행을 나누지 않는 표(셀 단위로 나눔)로 낸다: '나눔'이면 한/글이 다음 행을 앞 쪽 끝 몇 pt 에 걸쳐 놓아 그 칸의 글이 인쇄에서 사라진다(시험 문서 둘).
        //   첫 칸이 비었어도, 앞 쪽 끝에 그 행의 글 한 줄이 들 자리가 남아 있었다면 나누지 않은 것이다(시험 문서 98쪽: 8.4pt 남음, 글 8pt).
        {
          const row = b.cells.filter(c => c.r === k).sort((p, q) => p.c - q.c), sizes = row.flatMap(c => (c.lines || []).map(l => l.size));
          if (!row.length || !cellText(row[0])) head.rowsRun = true;
          if (sizes.length && by1 - a.y1 >= Math.min(...sizes)) head.rowsKept = true;
        }
        head.joinedTo ??= head.y1;                               // 첫 쪽에 보이는 표 아래 끝
        // [hwpx-cowork] 2026-12-30 이어진 쪽의 표가 그 쪽만 더 아래에서 시작하거나 되풀이된 제목 행의 높이가 다르면(시험 문서 3·6쪽: 15.7pt·8.5pt) 한/글이 다시 그리는 자리(본문 위 + 바깥 여백 + 첫 쪽 제목 높이)와
        //   어긋나 그 쪽 전체가 밀렸다. 차이를 그 쪽 첫 행의 높이로 메운다(칸 글은 제자리 — 칸 위 끝만 옮긴다). 줄일 때는 글 위에 자리가 있을 때만
        const first = b.cells.filter(c => c.r === k), outTop = head.outTop ?? (b.y0 - region.y0 > 0 && b.y0 - region.y0 <= 1500 ? b.y0 - region.y0 : 0);
        let grow = b.ys[k] - (region.y0 + outTop + (k ? head.hdrYs[k] - head.hdrYs[0] : 0));
        if (Math.abs(grow) <= 60 || grow > 6000 || (grow < 0 && first.some(c => (c.lines || []).some(l => topOf(l) - c.y0 + grow < 100)))) grow = 0;
        if (grow) { for (const c of first) c.y0 -= grow; stats.joinShift = (stats.joinShift || 0) + 1; }
        head.cells = head.cells.map(remap).concat(b.cells.filter(c => c.r >= k).map(c => ({ ...remap(c), r: c.r - k + nr })));
        head.ys = [...head.ys, ...b.ys.slice(k + 1).map(y => y - b.ys[k] + grow + head.ys.at(-1))];
        head.xs = xs;
        head.y1 = head.ys.at(-1);
        b.join = head; b.joined = true;
        // [hwpx-cowork] 2026-12-18 한/글 2022 실측(시험 문서 정답 HWPX): 쪽을 넘는 표의 다음 쪽 조각은 본문 위 + 표 바깥 위 여백에 선다(여백 141 HU → 쪽 첫 선 +144, 283 → +288).
        //   PDF 에 여백 값은 없지만 이어진 쪽 맨 위에서는 본문 위와 표 위 선 사이가 그 여백이다 — 표 바깥 위 여백으로 되살린다(예전: 0 이라 이어진 쪽 전체가 144·288 HU 올라갔다).
        // 한/글은 mm 여백을 HU 로 버려 둔다(0.5mm = 141) — 잰 값에 가장 가까운 0.1mm 값이 12 HU 안이면 그것으로
        const gapRaw = b.y0 - region.y0, mm01 = Math.floor(Math.round(gapRaw / (MM / 10)) * MM / 10);
        const gapTop = Math.abs(mm01 - gapRaw) <= 12 ? mm01 : R(gapRaw);
        //   아래 여백도 같은 값(원본은 네 변 같은 여백): 한/글은 쪽 끝 행이 '행 + 아래 여백' 으로 들어가지 않으면 다음 쪽으로 넘긴다(39쪽 첫 행이 38쪽 끝에 남던 것)
        if (gapTop > 0 && gapTop <= 1500 && head.outTop == null) { head.outTop = gapTop; stats.tableTopMargins = (stats.tableTopMargins || 0) + 1; }
        // [hwpx-cowork] 2026-12-30 앞 쪽 끝 행이 본문 끝에 바짝 붙어 있으면 한/글이 그 행을 다음 쪽으로 넘긴다(시험 문서 78쪽·다른 문서의 정류장 11쪽 — 쪽이 하나 늘었다). 한/글 2022 실측: 행 아래로
        //   바깥 아래 여백 + 185 HU 쯤이 남아야 앞 쪽에 둔다(본문 끝을 50 HU 씩 옮겨 잼). 모자라는 만큼만 이 표의 아래 여백에서 뺀다 — 본문 끝을 옮기면 다른 쪽의 줄 수가 바뀔 수 있다
        const spare = H - bottomM - footerM - endA - 240;
        if (head.outTop && spare < head.outTop && spare > -240) head.outBottom = Math.max(0, Math.min(head.outBottom ?? head.outTop, R(spare)));
        cont[i + 1] = { bottom: b.y1, get mb() { return head.outBottom ?? (head.outTop || 0); } };
        stats.joinedTables = (stats.joinedTables || 0) + 1;
      }
      const out = [];
      for (let i = 0; i < g.pages.length; i++) {
        const s = structs[i], p = g.pages[i];
        // 슬라이드: 문단은 글상자, 표는 떠 있는 표로 — 본문 흐름에는 아무것도 두지 않는다(흐르는 내용이 없으면 쪽이 넘치거나 밀릴 수 없다)
        const charZ = ls => { let z = Infinity; for (const l of ls) for (const q of l.segs) for (const c of q.chars || []) if (c.z != null && c.z < z) z = c.z; return z === Infinity ? 9000 : z; };
        // [hwpx-cowork] 2026-12-30 한 글상자에 그린 때가 다른 글이 묶이면(색 상자 위의 흰 번호 + 옆 제목) 먼저 그린 글의 차례로는 그 사이에 그린 상자가 번호를 덮는다 — 제 글자를 받치는 개체들보다는 위로
        const above = (ls, z) => { const cs = ls.flatMap(l => l.segs.flatMap(q => q.chars || [])); for (const f of s.floats) if (f.z > z && !/^(parabox|textbox|textart|tablebox)$/.test(f.kind) && cs.some(c => c.z > f.z && c.x + c.w / 2 > f.x0 && c.x + c.w / 2 < f.x1 && c.y - 0.35 * c.size > f.y0 && c.y - 0.35 * c.size < f.y1)) z = f.z + 0.5; return z; };
        if (slides) {
          for (const q of bodyParas[i]) {
            const hx = q.head && q.bullet?.first ? q.bullet.first.x : Infinity, mid = (bx0 + bx1) / 2, size = Math.max(...q.lines.map(l => l.size)); let x0 = Math.min(bx0 + (q.left || 0) + Math.min(0, q.indent || 0), hx, ...q.lines.map(l => l.x0)), x1 = Math.max(...q.lines.map(l => l.x1)) + size;
            if (q.align === 'CENTER' || q.centered) { const half = Math.max(mid - x0, x1 - mid); x0 = mid - half; x1 = mid + half; } else if (q.align === 'RIGHT') x1 = bx1;
            x0 = Math.max(0, R(x0)); q.left = Math.max(0, (q.left || 0) + bx0 - x0);
            const last = q.lines.at(-1), y1 = topOf(last) + R(1.3 * last.size);
            s.floats.push({ kind: 'parabox', x0, x1, y0: q.top, y1, z: above(q.lines, charZ(q.lines)), design: true, paras: () => flow(ctx, { x0, x1, y0: q.top, y1 }, [{ kind: 'para', para: q, top: q.top, x0: q.lines[0].x0 }], { docPct: 100, squeeze: true, tailFill: true }) });
            stats.paragraphs++;
          }
          for (const t of s.tables) s.floats.push({ kind: 'tablebox', x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1, z: Math.max(t.z ?? 0, ...t.cells.flatMap(c => (c.lines || []).flatMap(l => l.segs.flatMap(q => (q.chars || []).map(ch => ch.z ?? 0))))),   /* 표의 차례 = 칸 글을 마지막으로 그린 때 — 칸 칠 뒤에 칠한 흰 바탕이 표를 덮지 않게 */ design: true, make: tableXml(ctx, t, 0) });
        }
        // [hwpx-cowork] 2026-12-30 디자인 쪽의 표도 종이 기준 제자리에 — 흐르는 표는 대체 글꼴로 행이 조금만 커져도 쪽 끝을 넘어 표가 잘리고 쪽이 하나 는다(카드뉴스 11쪽 막대그래프 표). 차례는 표의 바탕이 그려진 때
        //   (칸 글의 차례로 두면 칸 위에 그린 도형이 표 밑으로 간다). 보통 문서에 낀 표지(시험 문서 2쪽)의 표는 예전대로 흐르는 표
        const placed = !slides && inPlace(s);
        // [hwpx-cowork] 2026-12-30 본문 위 끝보다 3pt 넘게 위에서 시작하는 표(종이 위 끝에 붙은 표지 제목 상자)는 흐르는 표로 만들 수 없다 — 본문 위 끝으로 밀려 그 쪽 전체가 내려가고 아래 상자가 다음 쪽으로 넘어갔다
        //   (앞머리 높이가 90pt 인 보고서의 표지: 11 → 12쪽). 위에 있는 글 줄(boxAbove)처럼 종이 기준 제자리에 둔다. 쪽을 넘어 이어지는 표는 예전대로
        //   그 쪽에 흐르는 글이 없으면(표지) 나머지 표도 함께 — 흐르게 두면 첫 빈 문단이 그 표까지 470pt 짜리 한 줄이 되어 편집기의 커서가 종이를 가로지르고, 대신하는 글꼴로 칸이 조금만 커져도 다시 다음 쪽으로 넘어간다
        const still = t => !t.joined && t.joinedTo == null, high = slides || placed || bodyTop == null ? [] : s.tables.filter(t => still(t) && t.y0 < bodyTop - 300);
        const lifted = high.length && !bodyParas[i].length && !cont[i] && s.tables.every(still) ? s.tables : high;
        if (placed) for (const t of s.tables) s.floats.push({ kind: 'tablebox', x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1, z: t.z ?? 0, design: true, make: tableXml(ctx, t, 0) });
        const blocks = slides ? [] : bodyParas[i].map(para => ({ kind: 'para', para, top: para.top, x0: para.lines[0].x0 }));
        // 이어진 표는 맨 앞 표 자리에 한 번만(높이 = 그 쪽에 보이는 만큼 — 나머지는 다음 쪽으로 넘어간다)
        // 바깥 위 여백이 있는 표: 블록은 여백만큼 위에서 시작하고(붙인 문단 위 = 여백 위), 표는 그 아래에 그려진다(문단 기준 자리 + 위 여백)
        for (const t of slides || placed ? [] : s.tables) if (!t.joined && !lifted.includes(t)) { const mt = t.outTop || 0; blocks.push({ kind: 'table', top: t.y0 - mt, x0: t.x0, height: (t.joinedTo ?? t.y1) - t.y0 + mt, split: t.joinedTo != null, width: t.x1 - t.x0, make: tableXml(ctx, t, mt, t.outBottom ?? mt) }); }
        for (const f of s.floats) {
          const cx = (f.x0 + f.x1) / 2, cy = (f.y0 + f.y1) / 2;
          let over = f.onTable || !slides && s.tables.some(t => cx > t.x0 && cx < t.x1 && cy > t.y0 && cy < t.y1 && !(f.design && f.z != null && f.z < (t.z ?? 0)));   // 디자인 쪽: 표보다 먼저 그린 바탕은 표 뒤
          // [hwpx-cowork] 2026-12-18 굵은 칸 테두리는 칸 밖으로도 굵기 절반만큼 덮는다 — 그 자리에 나중에 그린 개체(시험 문서 장 표지: 흰 2mm 테두리 위의 둥근 점)도 표 위다
          if (!over && !slides && f.z != null) over = s.tables.some(t => {
            const bs = t.cells.flatMap(c => Object.values(c.borders || {})).filter(q => q && q.lw >= 200);
            if (!bs.length) return false;
            const pad = Math.max(...bs.map(q => q.lw)) / 2, zt = Math.max(...bs.map(q => q.z ?? -1));
            return f.z > zt && f.x1 > t.x0 - pad && f.x0 < t.x1 + pad && f.y1 > t.y0 - pad && f.y0 < t.y1 + pad;
          });
          if (!over) continue;
          // PDF 가 이 개체보다 나중에 그린 글이 개체 자리에 있으면 원본에서도 글이 위다 — 글 앞에 두면 글을 가린다(시험 문서 8쪽 '프로그램 1' 띠 그림)
          const textOver = f.z != null && (p.chars || []).some(c => !c.space && c.z > f.z && c.x >= f.x0 && c.x <= f.x1 && c.y >= f.y0 && c.y <= f.y1);
          if (!textOver) f.front = true;
        }
        for (const f of [...s.floats]) {
          if (f.kind !== 'chart' || slides) continue;
          f.page = p.index;
          const alone = !blocks.some(b => { const y0 = b.top, y1 = b.kind === 'table' ? b.top + b.height : b.para.lines.at(-1).y; return y1 > f.y0 + 100 && y0 < f.y1 - 100; });
          if (!alone || f.x0 < bx0 - 50) continue;
          const bin = await chartBin(ctx, f);
          if (!bin) continue;
          stats.pictures++; stats.charts = (stats.charts || 0) + 1;
          blocks.push({ kind: 'table', top: f.y0, x0: f.x0, height: f.y1 - f.y0, xml: X.pic(doc, bin, f.x1 - f.x0, f.y1 - f.y0, { z: 1 }) });
          s.floats.splice(s.floats.indexOf(f), 1);
        }
        // 꼬리말 영역을 잡지 못한 문서의 아래 띠 꾸밈은 그 쪽의 개체·글상자로
        if (footTop == null && !pageNumCtrl) s.floats.push(...toFloats(footOf(i).flatMap(f => f.members)));
        const own = new Set([...bodyOwn[i]].flatMap(f => f.members));
        if (own.size) s.floats.push(...toFloats([...own], null, p.images));
        solidArt(s.floats, (p.furn || []).filter(e => !own.has(e)), { chars: p.chars || [], tables: s.tables });
        for (const t of lifted) s.floats.push({ kind: 'tablebox', x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1, z: t.z ?? -1, make: tableXml(ctx, t, 0) });   // 그림의 바탕을 정한 뒤에(solidArt 가 표를 밑그림으로 보지 않게)
        if (slides) for (const f of s.floats) f.front = true;       // 모두 한 층에 — 앞뒤는 PDF 그리기 차례(zOrder)로만
        const fx = await emit(s.floats);
        let extra = '';
        // [hwpx-cowork] 2026-12-30 쪽 번호 매기기·꼬리말도 다음 구역으로 이어진다 — 이 구역에 없으면 끊는다(두면 꼬리말의 쪽 번호와 겹쳐 두 번 찍힌다)
        if (i === 0) {
          extra += sec + (pageNumCtrl || (doc.pageNumOn ? '<hp:ctrl><hp:pageNum pos="NONE" formatType="DIGIT" sideChar=""/></hp:ctrl>' : ''));
          if (footTop == null && doc.footerOn) extra += `<hp:ctrl><hp:footer id="${doc.nid() % 100000}" applyPageType="BOTH">${X.sublist([X.para([], doc.pp({ line: 100, lineType: 'FIXED' }), { cpEmpty: doc.cp({ size: 100 }) })])}</hp:footer></hp:ctrl>`;
          doc.pageNumOn = !!pageNumCtrl; doc.footerOn = footTop != null;
        }
        if (pageNumCtrl && !footKeys0[i]) extra += '<hp:ctrl><hp:pageHiding hideHeader="0" hideFooter="0" hideMasterPage="0" hideBorder="0" hideFill="0" hidePageNum="1"/></hp:ctrl>';
        // 쪽 번호가 문서 중간에서 새로 시작하면(앞부분은 번호 없음, 번호를 세지 않는 간지 뒤) 그 쪽에 '새 번호로 시작'을 넣는다
        if (i && pageNo[i] - i !== pageNo[i - 1] - (i - 1)) extra += `<hp:ctrl><hp:newNum num="${pageNo[i]}" numType="PAGE"/></hp:ctrl>`;
        const side = isOdd(i) ? 'ODD' : 'EVEN';
        if (runHeaders && headParity) { if (i < 2 || headKeys[i] !== headKeys[i - 2]) extra += await headerOf(i, side); }
        else if (runHeaders && (i === 0 || headKeys[i] !== headKeys[i - 1])) extra += await headerOf(i);
        // [hwpx-cowork] 2026-12-29 한/글은 앞 구역의 머리말을 새 머리말이 나올 때까지 이어 쓴다 — 머리말이 없는 구역은 빈 머리말로 끊는다
        else if (i === 0 && !runHeaders && doc.headerOn) extra += `<hp:ctrl><hp:header id="${doc.nid() % 100000}" applyPageType="BOTH">${X.sublist([X.para([], doc.pp({ line: 100, lineType: 'FIXED' }), { cpEmpty: doc.cp({ size: 100 }) })])}</hp:header></hp:ctrl>`;
        if (i === 0) doc.headerOn = runHeaders;
        if (footTop != null && footParity) { if (i < 2 || footKeys[i] !== footKeys[i - 2]) extra += await footerOf(footSrc[i], side); }
        else if (footTop != null && (i === 0 ? footKeys[i] : footKeys[i] !== footKeys[i - 1])) extra += await footerOf(footSrc[i]);
        if (footHide[i]) extra += '<hp:ctrl><hp:pageHiding hideHeader="0" hideFooter="1" hideMasterPage="0" hideBorder="0" hideFill="0" hidePageNum="0"/></hp:ctrl>';
        extra += fx;
        const here = cont[i] ? { ...region, y0: cont[i].bottom + cont[i].mb + 100 } : region;   // 이어진 쪽: 앞 표의 바깥 아래 여백 + 받침 줄(1pt) 아래부터
        const paras = slides ? [X.para([X.run(null, doc.cp({ size: 100 }), extra)], doc.pp({ line: 100, lineType: 'FIXED' }), { pageBreak: i ? 1 : 0 })] : cont[i] && !blocks.length ? (extra ? [X.para([X.run(null, doc.cp({ size: 100 }), extra)], doc.pp({ line: 100, lineType: 'FIXED' }))] : []) : flow(ctx, here, blocks, { firstExtra: extra, pageBreak: i && !cont[i] ? 1 : 0, docPct });
        out.push(...paras);
        stats.paragraphs += blocks.filter(b => b.kind === 'para').length;
        stats.pages++;
        model.push({ source: p.index, part: p.part ?? null, width: W, height: H,
          lines: [...s.lines, ...s.tables.flatMap(t => t.cells.flatMap(c => c.lines || []))].map(l => ({ x: R(l.x0), y: R(l.y), size: l.size, text: l.segs.map(q2 => q2.text).join(' ') })) });
      }
      sections.push(out.join(''));
    }
    stats.ms.build = (stats.ms.build || 0) + Date.now() - t0 - readMs;
    S.title ||= meta?.Title || '';
    if (pdf.tagText?.spans || pdf.tagText?.error) stats.tagText = `조각 ${pdf.tagText.spans} 글자 ${pdf.tagText.made} 못 읽음 ${pdf.tagText.left}${pdf.tagText.error ? ' 오류 ' + pdf.tagText.error : ''}`;
  } finally { setFontAliases(null); X.inlineDrop(inlineCps); await pdf.close(); try { await ctxGlyphs?.close(); } catch { /* 무시 */ } }   // [hwpx-cowork] 2026-12-18 고침 AD-글자그림: inlineDrop
}
