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
import { isDesignPage, paperTable, designStructure } from './design.js';
import { resolveFont, setFontAliases } from './fonts.js';
import { learnFontAliases } from './docfonts.js';
import { fontFit, targetAdvance, slotOf } from './fontfit.js';
import { stack, naturalAdvance, latinAdvance, flowsAs } from './pptflow.js';
import { artSvg } from './vector.js';
import { isHancomPdf } from './drawlayer.js';
import { recoverOutlineText, pathPolys } from './glyphtext.js';
import { toRgba, shrink, flip, crop, encodePng, svgToPng, transpose, affineInto, resvgClass } from './png.js';
import { encodeJpeg } from './jpeg.js';
import { ocrOutlineText } from './ocrrows.js';
import { paddleAvailable, recognize as paddleRecognize } from './paddleocr.js';

const R = Math.round;
// 고정 줄 간격 L(HU)에서 줄 위 ~ 기준선 거리(HU). PowerPoint 실측(2026-12-29 — artifacts/pdf2pptx-20261229/baseline_probe.mjs·baseline_measure.py, 'H' 아래 끝을 5px/pt 그림에서 잼):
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
async function imageBin(im, pkg, cache) {
  const seen = { x0: im.box.x0, y0: im.box.y0, x1: im.box.x1, y1: im.box.y1 };
  if (im.clip) { seen.x0 = Math.max(seen.x0, im.clip.x0); seen.y0 = Math.max(seen.y0, im.clip.y0); seen.x1 = Math.min(seen.x1, im.clip.x1); seen.y1 = Math.min(seen.y1, im.clip.y1); }
  if (seen.x1 - seen.x0 < 20 || seen.y1 - seen.y0 < 20) { im.empty = true; return null; }
  const same = !im.inline && /^g_/.test(im.id || '') && !im.getMask && !im.shape ? 'im:' + JSON.stringify([im.id, im.m, im.clip, im.gray, im.alpha]) : null;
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
  const lnOf = (c, lw, { dash = null, alpha = 1, tag = 'a:ln', cmpd = 'sng' } = {}) => (c && lw > 0
    ? `<${tag} w="${Math.max(3175, S(lw))}" cap="flat" cmpd="${cmpd}" algn="ctr"><a:solidFill>${color(c, alpha)}</a:solidFill><a:prstDash val="${dashOf(dash)}"/></${tag}>`
    : `<${tag} w="0"><a:noFill/></${tag}>`);
  const geom = (prst, av = '') => `<a:prstGeom prst="${prst}"><a:avLst>${av}</a:avLst></a:prstGeom>`;

  // ----- 글 -----
  // [hwpx-cowork] 2026-12-29 '한컴바탕'·'한컴돋움'은 한/글 안에만 있는 이름이라 PowerPoint 가 모른다(한컴 전용 문자 네모 숫자가 '?' 로 나왔다) — 같은 글자가 든 함초롬 글꼴로
  const faceOf = r => { const f = resolveFont(r.font, ctx.fonts.get(r.font) || {}); return f.face === '한컴바탕' ? { ...f, face: '함초롬바탕' } : f.face === '한컴돋움' ? { ...f, face: '함초롬돋움' } : f; };
  // 기호 글꼴(Wingdings 등)은 글자 코드로 그림을 고른다. 유니코드 기호로 풀린 글자('▪')에 그 이름을 주면 다른 그림(✦)이 나온다 → 그 기호가 든 함초롬바탕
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
    //   영문 문서의 줄이 한 줄씩 늘고 다음 문단과 겹쳤다(어느 대학 AI Guidelines.pdf). 한글·한자 칸은 풀이한 글꼴 그대로
    const info = ctx.fonts.get(r.font) || {};
    const face = symFace(f.face, text), latin = f.known ? face : info.mono ? 'Courier New' : info.serif ? 'Times New Roman' : 'Arial';
    return `<a:r><a:rPr ${attr}><a:solidFill>${color(r.color || '#000000', r.alpha ?? 1)}</a:solidFill>${shadowXml(r)}<a:latin typeface="${esc(latin)}"/><a:ea typeface="${esc(face)}"/><a:cs typeface="${esc(latin)}"/></a:rPr><a:t>${esc(text)}</a:t></a:r>`;
  };
  // [hwpx-cowork] 2026-12-29 글자 자리 그대로 놓기: 글자와 빈칸의 폭을 PDF 자리에서 읽어 자간을 따로 준다. 예전에는 조각의 대푯값 하나라, 빈칸이 0.5em 인 한/글 문서(글꼴 빈칸은 0.25~0.31em)에서
  //   낱말이 줄마다 왼쪽으로 밀렸다(정답지 문서형 12개: 글자 제자리 0.3~0.6 → 0.95 넘게). 글자 목록과 글이 어긋나면(합자·되살린 글자) null — 예전 길로
  const faceName = r => { const f = faceOf(r); return { f, bold: f.bold || !!r.bold }; };
  const spaceOwn = l => { const v = (l.spaceFit || []).map(q => q[2]).filter(q => q > 0).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
  const segToks = (l, s) => {
    const cs = s.chars || [], out = []; let i = 0;
    for (const r of s.runs || []) for (const ch of r.text) {
      if (/\s/.test(ch)) { out.push({ ch: ' ', r, sp: true }); continue; }
      const c = cs[i++]; if (!c || c.c !== ch || c.x == null) return null;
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
      if (!f.known && !/[\u1100-\uffff]/.test(t.ch)) { const info = ctx.fonts.get(t.r.font) || {}; a = latinAdvance(info.mono ? 'Courier New' : info.serif ? 'Times New Roman' : 'Arial', bold, t.ch); }
      // [hwpx-cowork] 2026-12-30 다른 프로그램의 PDF 에 실린 아는 영문 글꼴(이름표로 알아낸 Times New Roman 등)은 PDF 의 폭이 곧 PowerPoint 의 폭이다 — 폭 표에는 보통 굵기만 있어 굵게·기울임 줄이 벌어졌다
      else if (f.known && !f.alias && !ctx.hancom && (bold || f.italic || t.r.italic) && t.c && /[\x21-\x7e]/.test(t.ch) && t.c.w > 0 && t.c.size > 0) a = t.c.w / t.c.size / hs * 1000;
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
  const vpara = ls => { const m = mainRun(ls); return { y0: P1(ls[0].y), n: ls.length, pitch: ls.length > 1 ? P1((ls.at(-1).y - ls[0].y) / (ls.length - 1)) : 0, size: P1(m.size), face: m.face, even: m.even }; };
  const segRuns = (s, l) => { const t = l && segToks(l, s); return t ? toksXml(t) : (s.runs || []).map(r => runXml(r)).join(''); };
  const lineRuns = (l, sep = ' ') => l.segs.map((s, i) => (i ? runXml({ ...(s.runs?.[0] || l.segs[0].runs[0]), fixed: 0 }, sep) : '') + segRuns(s, l)).join('');
  const pPr = ({ algn = 'l', line, before = 0, marL = 0, marR = 0, indent = 0, tabs = null, spec = null, word = null }) => `<a:pPr algn="${algn}"${word == null ? '' : ` latinLnBrk="${word ? 0 : 1}"`}${marL ? ` marL="${marL}"` : ''}${marR ? ` marR="${marR}"` : ''}${indent ? ` indent="${indent}"` : ''}><a:lnSpc>${spec ? spec.xml : `<a:spcPts val="${pt(line)}"/>`}</a:lnSpc><a:spcBef><a:spcPts val="${spec ? spec.before * 100 : Math.max(0, R(before * k))}"/></a:spcBef><a:spcAft><a:spcPts val="0"/></a:spcAft><a:buNone/>${tabs?.length ? `<a:tabLst>${tabs.map(v => `<a:tab pos="${Math.max(0, S(v))}" algn="l"/>`).join('')}</a:tabLst>` : ''}</a:pPr>`;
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
  //   낱말 전체가 다음 줄로 가고, 양쪽 맞춤인 앞줄은 글자 사이가 줄 폭만큼 벌어졌다(공모전 신청서 4쪽 '-붙임3.스킬공개링크(https://…'). 문단 속성 latinLnBrk="1" 은 PowerPoint 가 따르지 않았다(실측)
  const MID = /[A-Za-z0-9/:._?=&%#~+@-]/;
  const midWord = (l, n) => { if (glue(l, n)) return false; const a = l.segs.at(-1).text || '', b = n.segs[0].text || ''; return !!a && !!b && MID.test(a.at(-1)) && MID.test(b[0]) && /[A-Za-z0-9]/.test(a.slice(-12)) && /[A-Za-z0-9]/.test(b.slice(0, 12)); };
  const joinedRuns = ls => ls.map((l, i) => lineRuns(l) + (i === ls.length - 1 ? '' : glue(l, ls[i + 1]) ? runXml({ ...l.segs.at(-1).runs.at(-1), fixed: 0 }, ' ') : midWord(l, ls[i + 1]) ? breakXml(l.segs.at(-1).runs.at(-1)) : '')).join('');
  const alignOf = (ls, x0, x1) => {
    const body = ls.slice(0, -1), tol = 0.6 * ls[0].size;
    const rightFull = body.every(l => Math.abs(l.x1 - x1) <= tol), leftSame = ls.slice(1).every(l => Math.abs(l.x0 - ls[1].x0) <= tol);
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
    const put = (algn2, runs, wrap, slack, word) => textSp({ x0: tx0, y0: top, x1: x1 + slack, y1: top + v.H * 100 / k }, `<a:p>${pPr({ algn: algn2, spec: v.list[0], marL, indent, tabs, word })}${lead ? lead.xml : ''}${runs}</a:p>`, { wrap, name: '문단' });
    if (!many) { put('l', toksXml(toks[0]), 'none', 0, null); return; }
    if (!toks.every(Boolean)) { put(algn, joinedRuns(ls), 'square', 0.15 * p.size, null); return; }
    // 원본 줄이 한글 낱말 가운데에서 나뉘었나 → latinLnBrk. PowerPoint 가 같은 자리에서 줄을 바꿀 것으로 셈되면 이어 흐르는 문단으로, 아니면 줄 끝마다 줄바꿈을 넣어 원본 줄을 지킨다
    const joins = ls.slice(0, -1).map((l, i) => glue(l, ls[i + 1])), word = !joins.some((g, i) => !g && /[가-힣]$/.test(toks[i].at(-1).ch) && /^[가-힣]/.test(toks[i + 1][0].ch));
    const lone = ts => ts.filter((t, i) => t.sp && !ts[i - 1]?.sp && !ts[i + 1]?.sp).map(t => t.w / t.r.size).sort((a, b) => a - b), lastSp = lone(toks.at(-1)), allSp = toks.flatMap(lone).sort((a, b) => a - b);
    const space = algn !== 'just' ? null : lastSp.length ? lastSp[lastSp.length >> 1] : allSp.length ? allSp[0] : null, slack = 60 / k;
    const gs = toks.map(t => groupsOf(t, { space })), items = [];
    gs.forEach((g, i) => { for (const q of g) for (const ch of q.t) { const { f, bold } = faceName(q.r), a = naturalAdvance(f.face, bold, ch); const t = toks[i].find(z => z.ch === ch && z.r === q.r); items.push({ ch, w: (a != null ? a / 1000 * q.r.size : t?.nat ?? q.r.size) + q.spc }); } if (joins[i]) items.push({ ch: ' ', w: (space ?? 0.3) * p.size }); });
    const bare = t => t.replace(/\s+/g, ''), want = toks.map(t => bare(t.map(z => z.ch).join('')));
    if (flowsAs(items, want, { width: x1 + slack - tx0, marL: cont - tx0, first: ls[0].x0 - tx0, word })) { ctx.stats.flowed = (ctx.stats.flowed || 0) + 1; put(algn, gs.map((g, i) => g.map(q => runXml({ ...q.r, fixed: q.spc }, q.t)).join('') + (joins[i] ? runXml({ ...toks[i].at(-1).r, fixed: 0 }, ' ') : '')).join(''), 'square', slack, word); return; }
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
  async function art(f) {
    const paths = [];
    for (const d of f.items) { if (d.kind === 'art') paths.push(d.path); else if (d.src && !paths.includes(d.src)) paths.push(d.src); }
    let b = { x0: f.x0, y0: f.y0, x1: f.x1, y1: f.y1 };
    const pad = inkPad(paths);
    b = { x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad };
    if (f.cut) b = { x0: Math.max(f.cut.x0, b.x0), y0: Math.max(f.cut.y0, b.y0), x1: Math.min(f.cut.x1, b.x1), y1: Math.min(f.cut.y1, b.y1) };
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (!paths.length || w < 10 || h < 10) return;
    const key = crypto.createHash('sha1').update(JSON.stringify(paths.map(p => [p.grad || 0, p.clipOn && p.clipSubs ? [p.clip, p.clipSubs.length] : 0, p.fill, p.stroke, R(p.lw), p.alpha, p.subs.map(s => s.segs.map(g => [R(g.a[0] - b.x0), R(g.a[1] - b.y0), R(g.b[0] - b.x0), R(g.b[1] - b.y0)]))]))).digest('hex');
    let media = ctx.artCache.get(key);
    if (!media) {
      try { media = pkg.media((await svgToPng(artSvg(paths, b), Math.min(2400, Math.max(8, w / 100 * 4)))).png); } catch { ctx.stats.artFailed++; return; }
      ctx.artCache.set(key, media);
    }
    pic(b, media, '도안');
  }
  async function float(f) {
    const w = f.x1 - f.x0, h = f.y1 - f.y0;
    if (f.kind === 'rect') {
      if (w < 1 && h < 1) return;
      const r = f.radius ? Math.min(0.5, f.radius / Math.max(1, Math.min(w, h))) : 0;
      shape(f, r > 0.01 ? 'roundRect' : 'rect', { fill: f.fill, alpha: f.alpha ?? 1, stroke: f.stroke, lw: f.lw, dash: f.dash, av: r > 0.01 ? `<a:gd name="adj" fmla="val ${R(r * 100000)}"/>` : '', name: '상자' });
      if (f.text) lineBoxes(f.text);
      return;
    }
    if (f.kind === 'line') {
      if (f.double) {
        const d = f.sep / 2, hz = Math.abs(f.y1 - f.y0) < Math.abs(f.x1 - f.x0);
        for (const q of [-d, d]) lineSp(f.x0 + (hz ? 0 : q), f.y0 + (hz ? q : 0), f.x1 + (hz ? 0 : q), f.y1 + (hz ? q : 0), { color: f.color, lw: f.lw0 });
      } else lineSp(f.x0, f.y0, f.x1, f.y1, { color: f.color, lw: f.lw, dash: f.dash, alpha: f.alpha ?? 1 });
      return;
    }
    if (f.kind === 'ellipse') { shape(f, 'ellipse', { fill: f.fill, alpha: f.alpha ?? 1, stroke: f.stroke, lw: f.lw, name: '원' }); return; }
    if (f.kind === 'polygon' && f.pts?.length >= 3) {
      const W = Math.max(1, S(w)), H = Math.max(1, S(h)), P = q => `<a:pt x="${S(q[0] - f.x0)}" y="${S(q[1] - f.y0)}"/>`;
      const custom = `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${W}" h="${H}"><a:moveTo>${P(f.pts[0])}</a:moveTo>${f.pts.slice(1).map(q => `<a:lnTo>${P(q)}</a:lnTo>`).join('')}<a:close/></a:path></a:pathLst></a:custGeom>`;
      shape(f, '', { fill: f.fill, alpha: f.alpha ?? 1, stroke: f.stroke, lw: f.lw, custom, name: '다각형' });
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
      const b = { x0: cx - len / 2, y0: cy - L / 2, x1: cx + len / 2, y1: cy + L / 2 };
      textSp(b, `<a:p>${pPr({ algn: 'ctr', line: L })}${runXml({ font: r.font, size: r.size, color: r.color, bold: r.bold, alpha: r.alpha ?? 1 }, r.text)}</a:p>`, { rot: R(deg * 60000), name: '돌린 글' });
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
    const border = (ln, tag) => (ln && ln.lw > 0 ? lnOf(ln.color, ln.lw, { dash: ln.dash, tag: 'a:' + tag, cmpd: ln.double ? 'dbl' : 'sng' }) : lnOf(null, 0, { tag: 'a:' + tag }));
    const cellXml = c => {
      const B = c.borders || {}, ps = c.paras || [], H = c.y1 - c.y0;
      let body = '', anchor = 'ctr', marT = 0;
      if (ps.length) {
        const lines = ps.flatMap(p => p.lines), size0 = ps[0].size || lines[0].size;
        const natural = p => (p.lines.length > 1 ? p.lines[1].y - p.lines[0].y : R(LINE * (p.size || p.lines[0].size)));
        const x0 = Math.min(...lines.map(l => l.x0)), x1 = Math.max(...lines.map(l => l.x1)), tol = Math.max(120, 0.4 * size0);
        const dl = x0 - c.x0, dr = c.x1 - x1;
        const algn = Math.abs(dl - dr) <= tol && lines.every(l => Math.abs((l.x0 + l.x1) / 2 - (c.x0 + c.x1) / 2) <= tol) ? 'ctr' : dr < dl && lines.every(l => Math.abs(l.x1 - x1) <= tol) && !lines.every(l => Math.abs(l.x0 - x0) <= tol) ? 'r' : 'l';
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
          // 글의 가로 자리는 칸 안 여백이 아니라 문단 여백으로(PowerPoint 는 병합 칸의 안 여백만큼 그 칸의 첫 열을 넓힌다 — 예시2.pdf 12쪽 표가 92pt 넓어져 슬라이드 밖으로 나갔다, `ppt_table.py` 실측)
          if (algn === 'l') {
            const rest = ls.length > 1 ? Math.min(...ls.slice(1).map(q => q.x0)) : l.x0, first = u.hx ?? l.x0;
            marL = Math.max(0, rest - c.x0); indent = R((Math.max(c.x0, first) - Math.max(c.x0, rest)) * k * 127);
            tabs = l.segs.length > 1 ? l.segs.slice(1).map(g => g.x0 - c.x0) : null;
            if (u.hx != null) { tabs = [l.x0 - c.x0, ...(tabs || [])]; lead = runXml({ ...p.head.run, x0: 0, x1: 0 }, p.head.char) + tabXml(l.segs[0].runs[0]); }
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
    // 가려진 칸·빈 칸도 안 여백 0: PowerPoint 는 열을 칸의 좌우 안 여백(기본 0.1인치씩 = 14.4pt)보다 좁게 그리지 않는다 — 4~5pt 열이 든 표(예시2.pdf 12쪽, 열 11개)가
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
  const pdf = await openPdf(bytes);
  const pkg = new Pkg();
  const stats = { sourcePages: pdf.pages, pages: 0, tables: 0, cells: 0, shapes: 0, pictures: 0, textBoxes: 0, paragraphs: 0, artFailed: 0, imagesFailed: 0, designPages: 0, failedPages: 0, unknownFonts: new Set() };
  const ctx = { fonts: pdf.fonts, stats, artCache: new Map(), hancom: false };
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
      // 글자를 윤곽 경로로 그린 PDF 의 글자 되살리기(HWPX 변환과 같다 — 못 읽은 윤곽은 도안 그림으로 남는다)
      try { const o = recoverOutlineText(scene, { outlineDoc: outlineMade >= 10, memo: outlineMemo, pics: false }); outlineMade += o.made || 0; } catch { /* 윤곽 그대로 */ }
      // 글자가 모두 윤곽인 쪽(글자 없는 한컴 PDF 발표 자료 등)은 PaddleOCR 로 읽는다 — opts.ocr 'paddle' = 늘, 'auto' = 글자가 거의 없는 쪽만, 그 밖 = 안 함
      if (paddleOn && (opts.ocr === 'paddle' || scene.chars.filter(c => String(c.c || '').trim()).length < 5)) {
        try {
          const o = await ocrOutlineText(scene, { recognize: paddleRecognize, Resvg: await resvgClass() });
          for (const q of ['rows', 'read', 'made', 'left', 'glyphs', 'ms']) stats.ocr[q] += o[q] || 0;
        } catch (e) { stats.ocr.error = String(e?.message || e).slice(0, 200); }
      }
      const raw = rawPage(scene);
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
    // [hwpx-cowork] 2026-12-29 쪽마다 되풀이되는 머리 선·옆 탭의 선·상자는 표 해석에 넣지 않고 그린 그대로 둘 수 있게 갈라 둔다(HWPX 변환의 쪽 꾸밈 가르기와 같은 판정, 쓰는 쪽은 아래 web) — 쪽마다 따로 읽으면 머리 선과 옆 세로선이
    //   본문의 상자들을 이어 쪽 전체가 19×26 표 하나가 되었다(사업계획서 2·6·8쪽: 제목이 10px 내려가고 머리 선·세로 막대가 사라졌다). 글과 그림은 제자리에 남긴다
    if (opts.furniture !== false && process.env.PDF2_PPTX_FURN !== '0') {
      const groups = new Map();
      for (const raw of raws) { if (isDesignPage(raw) || raw.width > raw.height * 1.05) continue; const q = Math.round(raw.width / 100) + 'x' + Math.round(raw.height / 100); if (!groups.has(q)) groups.set(q, []); groups.get(q).push(raw); }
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
      size ||= { w: raw.width, h: raw.height };
      // 크기가 다른 쪽은 첫 쪽 크기 슬라이드 안에 비율 그대로 맞춰 가운데에(PPTX 는 슬라이드 크기가 하나다)
      const k = Math.min(size.w / raw.width, size.h / raw.height);
      const w = slideWriter(pkg, ctx, { k, ox: (size.w - raw.width * k) / 2, oy: (size.h - raw.height * k) / 2 });
      let s = null;
      try {
        // 가로로 긴 쪽(발표 자료 꼴)과 바탕이 종이를 덮는 쪽은 디자인 쪽 해석으로: 도형은 그린 차례 그대로 도형, 칸이 고르게 찬 것만 표.
        //   보통 해석은 맞닿은 상자·선을 표 하나로 묶는다 — 예시2.pdf 첫 장이 2열 표가 되어 구분선이 사라지고 어두운 판이 칸으로 갈렸다.
        if (isDesignPage(raw) || raw.width > raw.height * 1.05) { s = await designStructure(raw, { flowText: true }); stats.designPages++; } else {
          s = structure(rawCopy(raw));
          // 되풀이되는 머리 선·옆 탭이 본문의 상자들을 엮었나: 꾸밈을 뗀 해석과 견줘 표가 줄지 않으면서 가장 큰 표가 30% 넘게 작아지거나(엮인 것이 풀렸다) 표가 늘 때만 그 해석을 쓴다. 엮인 표는 쪽 대부분을 덮는다(실측 73%) — 쪽 넓이의 40% 를 넘지 않는 표는 그대로 둔다.
          //   늘 떼면 한 쪽에 슬라이드 두 장을 놓은 자료집에서 되풀이되는 틀과 함께 안의 표까지 풀린다(표 181개 → 44개)
          if (raw.deco?.length && s.tables.length) {
            const big = q => Math.max(0, ...q.tables.map(t => (t.x1 - t.x0) * (t.y1 - t.y0))), hold = raw.deco.some(o => s.tables.some(t => o.x0 >= t.x0 - 100 && o.x1 <= t.x1 + 100 && o.y0 >= t.y0 - 100 && o.y1 <= t.y1 + 100));
            const q = hold && big(s) > 0.4 * raw.width * raw.height ? structure({ ...rawCopy(raw), ...raw.plain }) : null;
            if (q && q.tables.length >= s.tables.length && (q.tables.length > s.tables.length || big(q) < 0.7 * big(s))) { s = q; s.floats = [...s.floats, ...raw.deco]; stats.deco = (stats.deco || 0) + raw.deco.length; }
          }
          if (paperTable(s, raw.width, raw.height)) { s = await designStructure(rawCopy(raw), { flowText: false }); stats.designPages++; }
        }
      } catch (e) {
        try { s = await designStructure(raw, { flowText: false }); stats.designPages++; } catch { s = null; stats.failedPages++; stats.lastError = String(e?.message || e).slice(0, 200); }
      }
      if (s) {
        // 그리기 차례: 도형·그림·표는 PDF 가 그린 차례대로, 글은 그 위에(글끼리도 그린 차례대로 — 그림자처럼 겹쳐 찍은 글은 맨 나중 것이 위)
        const text = [], draw = [];
        for (const f of s.floats) (f.kind === 'textbox' || f.kind === 'textart' ? text : draw).push({ z: f.rank ?? f.z ?? 0, f });
        const tz = new Map(s.tables.map(t => [t, tableZ(t)]));
        // 표 칸의 글보다 먼저 그린 개체(칸 글 밑에 깔린 띠·그림)는 표 뒤에 두면 그 글을 덮는다 → 표 앞에 그린다. 그 개체가 덮는 칸에 채움이 있으면
        //   채움이 개체를 가리므로, 그 칸의 채움은 사각형으로 꺼내 개체보다 먼저 그리고 칸은 비운다(따로저장 문제.pdf: 띠 그림 위 '프로그램 n' 글이 사라졌다)
        const hit = (f, c) => Math.min(f.x1, c.x1) - Math.max(f.x0, c.x0) > 0.3 * Math.min(f.x1 - f.x0, c.x1 - c.x0) && Math.min(f.y1, c.y1) - Math.max(f.y0, c.y0) > 0.3 * Math.min(f.y1 - f.y0, c.y1 - c.y0);
        for (const d of draw) {
          const f = d.f; if (!(f.x1 > f.x0) || !(f.y1 > f.y0)) continue;
          for (const t of s.tables) {
            const under = t.cells.filter(c => hit(f, c) && cellTextZ(c) > d.z);
            if (!under.length || d.z <= tz.get(t)) continue;
            // 앞으로 옮기는 개체가 닿는 칸은 글이 없어도 채움을 꺼낸다 — 남겨 두면 그 채움이 옮긴 개체를 덮는다(시험 문서 13쪽: 회색 칸이 화면 그림을 가렸다)
            const touch = t.cells.filter(c => Math.min(f.x1, c.x1) - Math.max(f.x0, c.x0) > 50 && Math.min(f.y1, c.y1) - Math.max(f.y0, c.y0) > 50);
            for (const c of touch) if ((c.fill && (c.alpha ?? 1) > 0.02) && !c.noFill) { draw.push({ z: tz.get(t) - 0.6, f: { kind: 'rect', x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, fill: c.fill, alpha: c.alpha ?? 1, stroke: null, lw: 0 } }); c.noFill = true; }
            d.z = Math.min(d.z, tz.get(t) - 0.5 + 1e-6 * d.z);
          }
        }
        for (const t of s.tables) draw.push({ z: tz.get(t), t });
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
  stats.unknownFonts = [...stats.unknownFonts];
  stats.bins = pkg.mediaByHash.size;
  stats.ms = Date.now() - t0;
  return { bytes: built.bytes, stats };
}
// 한 번 해석한 쪽을 다른 해석에 다시 넘길 때(해석이 선·상자 목록을 고쳐 쓴다)
const rawCopy = raw => ({ ...raw, chars: [...raw.chars], rules: [...raw.rules], boxes: [...raw.boxes], arts: [...raw.arts], images: [...raw.images], rot: [...raw.rot], diags: [...raw.diags], hatches: [...raw.hatches], shapes: [...raw.shapes] });
