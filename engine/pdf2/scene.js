// [hwpx-cowork] PDF → HWPX 새 엔진(2026-12-16 다시 설계) 1단계: PDF 쪽 → 장면(scene).
// PDF 를 읽는 곳은 여기 하나다(pdf.js — unpdf 묶음). Rust 빌드가 필요 없다.
// 장면 = 쪽에 그려진 것 그대로: 글자(chars)·벡터 경로(paths)·그림(images). 손실 없이 모으고 해석은 다음 단계가 한다.
// 좌표는 쪽 왼쪽 위가 원점인 HWPUNIT(1pt = 100HU, y 는 아래로).
import { recoverPua, blankGlyph } from './puaglyph.js';
import { nameVariableFonts } from './varfont.js';
import { joinStrips, joinHairlines } from './strips.js';
import { cutSubs } from './vector.js';
import { plainFax } from './ccitt.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { fontDescriptors, weightOf, embeddedNames } from './pdfdesc.js';
import { CMAPS } from './cmaps.js';
import { lazyObjects } from './pdfobj.js';   // [hwpx-cowork] 2026-12-30 pdf.js 가 주지 않는 것을 PDF 에서 직접: 못 푸는 JPEG 2000 그림(jpx.js) · 유니코드 표에 빠진 글자(cidtext.js)
import { jpxReader } from './jpx.js';
import { cidText } from './cidtext.js';
import { structTexts, applyTagText } from './tagtext.js';   // [hwpx-cowork] 2026-12-29 그림·윤곽으로 찍힌 글자 → 구조 태그의 원문

// [hwpx-cowork] 2026-12-28 한국어 CID 글꼴의 글자 대응표(cMap — cmaps.js). 유니코드 표(ToUnicode)가 없는 Adobe-Korea1 글꼴(카드뉴스 제목 글꼴)은 이것이 없으면
//   pdf.js 가 글자를 돌려주지 않아 제목이 통째로 빠졌다. 파일 경로가 아니라 모듈로 넘겨 설치 앱·Pages 에서도 같다.
class KoreanCMaps {
  async fetch({ kind, filename }) {
    const b64 = kind === 'cMapUrl' ? CMAPS[String(filename).replace(/\.bcmap$/, '')] : null;
    if (!b64) throw new Error(`no data: ${kind} ${filename}`);
    return typeof Buffer !== 'undefined' ? new Uint8Array(Buffer.from(b64, 'base64')) : Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  }
}
const CMAP_OPTIONS = { cMapPacked: true, useWorkerFetch: false, BinaryDataFactory: KoreanCMaps };

const MOVE = 0, LINE = 1, CURVE = 2, QUAD = 3, CLOSE = 4;
const ID = [1, 0, 0, 1, 0, 0];
// 열 벡터 행렬 [a,b,c,d,e,f]: (x,y) → (a·x + c·y + e, b·x + d·y + f).  mul(m, n) = m ∘ n (n 먼저)
export const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
export const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

let pdfjsPromise = null;
async function pdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const here = path.dirname(fileURLToPath(import.meta.url));
      let mod;
      try { mod = await import('unpdf'); }
      catch { mod = await import(pathToFileURL(path.resolve(here, '..', '..', 'node_modules', 'unpdf', 'dist', 'index.mjs')).href); }
      const lib = await mod.getResolvedPDFJS();
      return { getDocumentProxy: mod.getDocumentProxy, OPS: lib.OPS };
    })();
  }
  return pdfjsPromise;
}

const hex = v => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : null);

// 경로 자료(Float32Array: 연산 번호 + 좌표)를 쪽 좌표 선분 목록으로. 곡선은 제어점을 그대로 둔다.
const TILE_NO = new WeakMap(); let tileNo = 0;   // 무늬 자료마다 번호 하나
function pathSegments(data, m) {
  const subs = [];
  let cur = null, cx = 0, cy = 0, sx = 0, sy = 0;
  const P = (x, y) => apply(m, x, y);
  for (let i = 0; i < data.length;) {
    const op = data[i++];
    if (op === MOVE) {
      cx = sx = data[i++]; cy = sy = data[i++];
      cur = { pts: [P(cx, cy)], segs: [], closed: false };
      subs.push(cur);
    } else if (op === LINE) {
      const x = data[i++], y = data[i++];
      if (!cur) { cur = { pts: [P(cx, cy)], segs: [], closed: false }; subs.push(cur); }
      cur.segs.push({ t: 'L', a: P(cx, cy), b: P(x, y) });
      cx = x; cy = y;
    } else if (op === CURVE) {
      const c1 = [data[i++], data[i++]], c2 = [data[i++], data[i++]], e = [data[i++], data[i++]];
      if (!cur) { cur = { pts: [P(cx, cy)], segs: [], closed: false }; subs.push(cur); }
      cur.segs.push({ t: 'C', a: P(cx, cy), c1: P(...c1), c2: P(...c2), b: P(...e) });
      cx = e[0]; cy = e[1];
    } else if (op === QUAD) {
      const q = [data[i++], data[i++]], e = [data[i++], data[i++]];
      if (!cur) { cur = { pts: [P(cx, cy)], segs: [], closed: false }; subs.push(cur); }
      const c1 = [cx + 2 / 3 * (q[0] - cx), cy + 2 / 3 * (q[1] - cy)], c2 = [e[0] + 2 / 3 * (q[0] - e[0]), e[1] + 2 / 3 * (q[1] - e[1])];
      cur.segs.push({ t: 'C', a: P(cx, cy), c1: P(...c1), c2: P(...c2), b: P(...e) });
      cx = e[0]; cy = e[1];
    } else if (op === CLOSE) {
      if (cur) {
        if (cx !== sx || cy !== sy) cur.segs.push({ t: 'L', a: P(cx, cy), b: P(sx, sy) });
        cur.closed = true;
      }
      cx = sx; cy = sy; cur = null;
    } else break;
  }
  return subs.filter(s => s.segs.length);
}

function bboxOf(subs) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const put = p => { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); };
  for (const s of subs) for (const g of s.segs) { put(g.a); put(g.b); if (g.t === 'C') { put(g.c1); put(g.c2); } }
  return x0 === Infinity ? null : { x0, y0, x1, y1 };
}
const meet = (a, b) => (!a ? b : !b ? a : { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });

// [hwpx-cowork] 2026-12-18 한/글 PDF 는 채운 타원을 '가로 띠 사각형 여러 개로 된 오림 영역 + 그 상자를 덮는 사각형 채움'으로 그린다
// (시험 문서 장 표지 연결선 끝의 둥근 점 — 오림 상자만 보면 네모가 된다). 오림 줄기들이 타원을 채우는 가로 띠인가 → 타원 상자 | null
function regionEllipse(subs, b) {
  if (subs.length < 6) return null;
  const rx = (b.x1 - b.x0) / 2, ry = (b.y1 - b.y0) / 2, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  if (rx < 50 || ry < 50) return null;
  const tol = Math.max(30, 0.15 * Math.min(rx, ry));
  let covered = 0;
  for (const s of subs) {
    if (s.segs.length < 3 || s.segs.length > 5 || s.segs.some(g => g.t !== 'L' || (Math.abs(g.a[0] - g.b[0]) > 1 && Math.abs(g.a[1] - g.b[1]) > 1))) return null;
    const r = bboxOf([s]);
    const t = ((r.y0 + r.y1) / 2 - cy) / ry, hw = Math.abs(t) >= 1 ? 0 : rx * Math.sqrt(1 - t * t);
    // 띠의 위·아래 끝에서 타원 폭이 다르다 — 띠 가운데 폭 ± (띠 높이만큼의 폭 변화 + 허용)
    const t0 = Math.min(1, Math.abs((r.y0 - cy) / ry)), t1 = Math.min(1, Math.abs((r.y1 - cy) / ry));
    const span = Math.abs(rx * Math.sqrt(1 - t0 * t0) - rx * Math.sqrt(1 - t1 * t1));
    if (Math.abs(r.x0 - (cx - hw)) > tol + span || Math.abs(r.x1 - (cx + hw)) > tol + span) return null;
    covered += r.y1 - r.y0;
  }
  return covered >= 1.6 * ry ? { ...b } : null;
}
function ellipseSubs(b) {
  const rx = (b.x1 - b.x0) / 2, ry = (b.y1 - b.y0) / 2, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, k = 0.5522847498;
  const P = [[cx + rx, cy], [cx, cy + ry], [cx - rx, cy], [cx, cy - ry]];
  const C = [[[cx + rx, cy + k * ry], [cx + k * rx, cy + ry]], [[cx - k * rx, cy + ry], [cx - rx, cy + k * ry]], [[cx - rx, cy - k * ry], [cx - k * rx, cy - ry]], [[cx + k * rx, cy - ry], [cx + rx, cy - k * ry]]];
  return [{ pts: [P[0]], segs: P.map((p, i) => ({ t: 'C', a: p, c1: C[i][0], c2: C[i][1], b: P[(i + 1) % 4] })), closed: true }];
}

/**
 * PDF 바이트 → 문서 읽개. pages = 쪽 수, page(i) = 그 쪽의 장면.
 * 장면: { index, width, height(HU), chars[], paths[], images[] } — 모두 그린 차례 z 를 가진다.
 *  chars:  { c(글자), x, y(기준선), w(진행 폭), size(HU), font(이름), fontId, color, dir:[dx,dy](글 방향 단위벡터), hscale(장평 %), bold?, space?, clip(box|null — 그린 때의 오림), z }
 *  paths:  { subs:[{segs,closed}], box:{x0,y0,x1,y1}, fill(#색|null), stroke(#색|null), lw(HU), dash, alpha, clip(box|null), pattern?, z }
 *  images: { box, m(단위 정사각 → 쪽 HU 행렬), id, clip, z, get() → {width,height,rgba} }
 */
/**
 * 글리프 윤곽(글자를 그림으로 그릴 때만 — 차트 한 장). 본 읽기(openPdf)는 윤곽을 만들지 않으므로(힙) 필요한 쪽만 따로 읽는다.
 * page(index) → { path(글꼴 이름, 글리프 열쇠) → { path: Float32Array(연산 0 M·1 L·2 C·3 Q·4 Z + 좌표, 글리프 단위), fm: fontMatrix } | null, release() }
 * 쪽을 많이 읽으면 문서 단위로 윤곽이 쌓이므로 20쪽마다 문서를 새로 연다.
 */
export async function openGlyphs(bytes) {
  const { getDocumentProxy, OPS } = await pdfjs();
  let doc = null, used = 0, real; try { real = process.env.PDF2_FONT_REAL === '0' ? new Map() : embeddedNames(new Uint8Array(bytes)); } catch { real = new Map(); }
  const open = async () => { doc = await getDocumentProxy(new Uint8Array(bytes).slice(), { isEvalSupported: false, useSystemFonts: false, disableFontFace: true, fontExtraProperties: true, verbosity: 0, ...CMAP_OPTIONS }); used = 0; };
  const shut = async () => { if (doc) { try { await doc.loadingTask.destroy(); } catch { /* 무시 */ } doc = null; } };
  return {
    async page(index) {
      if (!doc || used >= 20) { await shut(); await open(); }
      used++;
      const pg = await doc.getPage(index + 1);
      const list = await pg.getOperatorList();
      const fonts = new Map();
      list.fnArray.forEach((fn, i) => {
        if (fn !== OPS.setFont) return;
        try { const f = pg.commonObjs.get(list.argsArray[i][0]); const nm = f?.name && (real.get(f.name) || f.name); if (nm && !fonts.has(nm)) fonts.set(nm, f); } catch { /* 무시 */ }
      });
      return {
        path(fontName, glyph) {
          const f = fonts.get(fontName);
          if (!f || glyph == null) return null;
          const key = `${f.loadedName}_path_${glyph}`;
          try { const p = pg.commonObjs.has(key) ? pg.commonObjs.get(key)?.path : null; return p ? { path: p, fm: f.fontMatrix || [0.001, 0, 0, 0.001, 0, 0] } : null; } catch { return null; }
        },
        release() { try { pg.cleanup(); } catch { /* 무시 */ } },
      };
    },
    close: shut,
  };
}

export async function openPdf(bytes, { maxPathsPerPage = 200000, otfNames = false } = {}   /* [hwpx-cowork] 2026-12-30 otfNames: 글자 그림에서 알아낸 OTF 의 이름을 그대로 쓴다(PPTX). 아니면 한/글이 PDF 로 내도 보이는 짝 글꼴로(otfmatch.js twinOf) */) {
  const { getDocumentProxy, OPS } = await pdfjs();
  const data = new Uint8Array(bytes).slice();
  // 글꼴 설명의 굵기 단서(pdf.js 가 주지 않는다) — pdf.js 에 넘기기 전에 읽는다(넘기면 바이트가 떼어진다)
  let descs;
  try { descs = fontDescriptors(data); } catch { descs = new Map(); }
  let real; try { real = process.env.PDF2_FONT_REAL === '0' ? new Map() : embeddedNames(data); } catch { real = new Map(); }
  const nameOf = f => real.get(f?.name) || f?.name;
  let tags; try { tags = process.env.PDF2_TAG_TEXT === '0' ? new Map() : structTexts(data); } catch { tags = new Map(); }
  const raw = Buffer.from(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength), hasJpx = process.env.PDF2_JPX !== '0' && raw.includes('JPXDecode'), hasCid = process.env.PDF2_CID_TEXT !== '0' && raw.includes('/FontFile2');
  const objects = hasJpx || hasCid ? lazyObjects(bytes) : null, jpx = hasJpx ? jpxReader(objects) : null, cidChar = hasCid ? cidText(objects) : null;   // pdf.js 에 넘긴 바이트는 떼어진다 — 따로 한 벌 든다
  const tagStat = { spans: 0, made: 0, left: 0 }, hanUse = new Map(), seenOtf = new Map();   // seenOtf: 글자 그림에서 확실히 알아낸 글꼴(otfmatch.js)
  // 글리프 윤곽은 쓰지 않는다. pdf.js 는 Node 에서 기본으로 글꼴 얼굴을 끄고(disableFontFace) 그 대신 쓰인 글자마다 윤곽을 만들어
  // 넘기는데, 글꼴이 많은 문서에서는 그것만으로 힙이 수 GB 가 된다(150쪽 자료집 4.2GB → 아래처럼 하면 0.13GB, 실측 2026-12-17).
  // 글꼴 얼굴을 켠 채 받아 주는 빈 받침(FontFace·document.fonts)을 주면 윤곽을 만들지 않는다 — 글자·폭·글꼴 정보는 같다.
  globalThis.FontFace ??= class { constructor(family) { this.family = family; this.loaded = Promise.resolve(this); } };
  // [hwpx-cowork] 2026-12-30 팩스 부호 그림은 미리 풀어 넘긴다(ccitt.js)
  let input = data; try { if (process.env.PDF2_FAX !== '0') input = plainFax(data); } catch { /* 받은 그대로 */ }
  const doc = await getDocumentProxy(input, {
    isEvalSupported: false, useSystemFonts: false, disableFontFace: false, fontExtraProperties: true, verbosity: 0, ...CMAP_OPTIONS,
    ownerDocument: { fonts: { add() {}, delete() {} } },
  });
  const FILLS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const STROKES = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  // 무늬 안에 있어도 칠한 모양을 바꾸지 않는 명령(선의 꼴·표시·글자 상태 — 글자를 찍는 것은 아니다)
  const TILE_IDLE = new Set(['dependency', 'setLineWidth', 'setLineCap', 'setLineJoin', 'setMiterLimit', 'setDash', 'setRenderingIntent', 'setFlatness', 'setStrokeRGBColor', 'setStrokeColorN', 'setStrokeTransparent', 'beginText', 'endText', 'setFont', 'setCharSpacing', 'setWordSpacing', 'setHScale', 'setLeading', 'setTextRise', 'setTextRenderingMode', 'setTextMatrix', 'moveText', 'setLeadingMoveText', 'nextLine', 'markPoint', 'markPointProps', 'beginMarkedContent', 'beginMarkedContentProps', 'endMarkedContent', 'beginCompat', 'endCompat'].map(k => OPS[k]).filter(v => v != null));
  const fontInfo = new Map(), varSeen = new Map();   // varSeen: 가변 글꼴 객체의 폭(varfont.js)
  let layers = null; try { layers = await doc.getOptionalContentConfig?.(); } catch { /* 층 정보 없음 */ }   // 꺼진 층은 off 표시만 단다(PPTX 가 버린다 — HWPX 변환은 예전 그대로)

  async function page(index) {
    const pg = await doc.getPage(index + 1);
    try {
      const vp = pg.getViewport({ scale: 100 });         // 사용자 공간 → 쪽 HU(회전·보기 상자 반영, y 아래로)
      const base = vp.transform.slice();
      const list = await pg.getOperatorList();
      const { fnArray, argsArray } = list;
      const chars = [], paths = [], images = [], seq = [];   // seq: 그림을 부른 차례(못 푼 그림을 PDF 객체와 잇는다 — jpx.js)
      let z = 0, tob = 0;   // tob: 글자 객체(BT·Tm) 번호 — text.js 굵은 글자 자리(AB)
      let ctm = base.slice();
      let clip = null, pendingClip = false, clipEllipse = null;
      let clipSubs = [], clipEven = false, maskGrad = null, maskImage = null, maskParts = null, maskDone = null; const maskStack = [];   // maskParts: 지금 그리는 가림의 내용 · maskDone: 다 그린 가림(가림 안의 가림은 끝나면 바깥 것으로 돌아간다)
      let off = false; const offs = [];   // 꺼진 층(OCG) 안   // [hwpx-cowork] 2026-12-28 네모가 아닌 오림 경로들(그러데이션·디자인 쪽 그림을 그 모양으로 오린다) · 투명 가림(SMask)으로 쓴 그러데이션
      let st = { font: null, fontId: '', size: 0, fontMatrix: [0.001, 0, 0, 0.001, 0, 0], dir: 1, h: 1, cs: 0, ws: 0, rise: 0, leading: 0,
        tm: ID.slice(), x: 0, y: 0, lx: 0, ly: 0, fill: '#000000', stroke: '#000000', lw: 1, fa: 1, sa: 1, mode: 0, dash: null, fillPattern: false, fillGrad: null, fillTile: null, bm: null, groupBm: null, inMask: false, smask: null, smaskImage: null, ga: 1, veil: null, veils: null, pf: 1, ps: 1, pg: 1, cap: 0, grp: null, pm: null, fillPat: null };   // pf·ps·pg: 규격대로 센 투명도(칠·선·묶음 — 묶음에 들어가면 칠·선은 1 부터). PPTX 는 이 값(alphaAll)을 쓴다. fa·sa·ga 는 HWPX 변환이 쓰는 예전 값
      let mc = null; const mcs = [];                             // 표시된 내용(BDC … EMC)의 번호 — 구조 태그의 원문과 잇는다
      const stack = [];
      const push = () => stack.push({ ctm: ctm.slice(), clip, clipEllipse, clipSubs, st: { ...st, tm: st.tm.slice() } });
      const pop = () => { const s = stack.pop(); if (s) { ctm = s.ctm; clip = s.clip; clipEllipse = s.clipEllipse; clipSubs = s.clipSubs; st = s.st; } };
      // [hwpx-cowork] 2026-12-28 그러데이션(축·원) → { kind, stops, p0, p1, r0, r1, m(그러데이션 자리 → 쪽 HU) }. 그물 꼴 등 그 밖은 null(예전대로)
      const gradOf = (id, m) => {
        let ir = null;
        try { ir = (String(id).startsWith('g_') ? pg.commonObjs : pg.objs).get(id); } catch { return null; }
        if (!Array.isArray(ir) || ir[0] !== 'RadialAxial' || !ir[3]?.length) return null;
        return { kind: ir[1], stops: ir[3].map(q => [q[0], q[1]]), p0: Array.from(ir[4]), p1: Array.from(ir[5]), r0: ir[6] || 0, r1: ir[7] || 0, m: m.slice() };
      };
      // [hwpx-cowork] 2026-12-28 무늬(타일) 채우기 안에 사진 한 장만 든 것 = 그 사진을 도형 모양으로 오려 놓은 것(파워포인트 '그림 채우기' — 시험 문서 96·101쪽. 예전엔 회색으로 칠했다)
      // [hwpx-cowork] 2026-12-30 그물 꼴 그러데이션(세모마다 꼭짓점 색 — Illustrator 의 그러데이션 망): { xy, rgba, m }. PPTX 가 화소로 칠한다(vector.js meshImage)
      const meshOf = (id, m) => { let ir = null; try { ir = (String(id).startsWith('g_') ? pg.commonObjs : pg.objs).get(id); } catch { return null; } return Array.isArray(ir) && ir[0] === 'Mesh' && ir[2]?.length >= 6 && ir[3]?.length === ir[2].length * 2 && ir[2].length % 6 === 0 ? { xy: ir[2], rgba: ir[3], m: m.slice() } : null; };
      const tileOf = a => {
        const l = a[2], m0 = a[3];
        if (!l?.fnArray || !m0) return null;
        let m = mul(base, Array.from(m0)), found = null;
        const keep = [];
        for (let i = 0; i < l.fnArray.length; i++) {
          const fn = l.fnArray[i], v = l.argsArray[i];
          if (fn === OPS.save) keep.push(m); else if (fn === OPS.restore) m = keep.pop() || m;
          else if (fn === OPS.transform) m = mul(m, v.length === 6 ? v : v[0]);
          else if (fn === OPS.paintImageXObject) { if (found) return null; found = { id: v[0], m, pm: mul(base, Array.from(m0)), xs: Math.abs(a[5]) || 0, ys: Math.abs(a[6]) || 0 }; }
          else if (fn !== OPS.setGState && fn !== OPS.dependency && fn !== OPS.setRenderingIntent) return null;
        }
        return found;
      };
      // [hwpx-cowork] 2026-12-30 되풀이 무늬(타일) 채우기 가운데 칠한 경로로만 된 것 → { m(무늬 자리 → 쪽 HU), box, xs, ys, paths } | null. PPTX 만 쓴다(vector.js 가 SVG 무늬로) — 예전엔 회색(#DDDDDD)으로 칠했다(인포그래픽의 물방울 무늬 옷)
      const tileMemo = new Map();
      const tileArt = a => {
        const l = a[2], m0 = a[3], bb = a[4], xs = Math.abs(a[5]), ys = Math.abs(a[6]); if (!l?.fnArray || !m0 || !bb || !(xs > 0) || !(ys > 0) || l.fnArray.length > 4000) return null;
        // 찌그러진 무늬 · 한 화소도 안 되게 촘촘한 무늬는 읽지 않는다(예전처럼 회색)
        const tm = mul(base, Array.from(m0)); if (!(Math.abs(tm[0] * tm[3] - tm[1] * tm[2]) > 1e-9) || !(xs * Math.hypot(tm[0], tm[1]) >= 25) || !(ys * Math.hypot(tm[2], tm[3]) >= 25)) return null;
        if (!TILE_NO.has(l)) TILE_NO.set(l, ++tileNo); const key = `${TILE_NO.get(l)}|${a[7] === 2 ? JSON.stringify(a[1]) : ''}|${xs}|${ys}|${Array.from(bb)}`; let t = tileMemo.get(key);   // 색 없는 무늬는 쓸 때마다 색이 다르다
        if (t === undefined) {
          let m = ID.slice(), fill = a[7] === 2 && typeof a[1] === 'string' ? hex(a[1]) || '#000000' : '#000000', fa = 1, ok = true, cut = false, forms = 0; const keep = [], out = [], bx = [Math.min(bb[0], bb[2]), Math.min(bb[1], bb[3]), Math.max(bb[0], bb[2]), Math.max(bb[1], bb[3])], tol = Math.max(bx[2] - bx[0], bx[3] - bx[1]) / 4000, quad = (r, q) => [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]].map(p => apply(q, ...p));
          // [hwpx-cowork] 2026-12-30 무늬 안의 오림: 무늬 상자(BBox)·묶음의 상자·볼록한 다각형으로 오린 것은 도형을 그만큼 잘라 낸다. 그 밖의 오림(곡선·여러 조각)과 아래에 적지 않은 명령이 있으면 무늬를 읽지 않는다(회색)
          let cuts = [quad(bx, ID)];
          const convex = subs => { const s = subs.length === 1 ? subs[0].segs : null; if (!s || s.length < 3 || s.some(g => g.t !== 'L')) return null; const p = s.map(g => g.a); if (Math.hypot(s.at(-1).b[0] - p[0][0], s.at(-1).b[1] - p[0][1]) > tol) p.push(s.at(-1).b); let sg = 0, turn = 0; for (let j = 0; j < p.length; j++) { const u = p[j], w = p[(j + 1) % p.length], x = p[(j + 2) % p.length], d1 = [w[0] - u[0], w[1] - u[1]], d2 = [x[0] - w[0], x[1] - w[1]], c = d1[0] * d2[1] - d1[1] * d2[0]; turn += Math.atan2(c, d1[0] * d2[0] + d1[1] * d2[1]); if (Math.abs(c) < 1e-9) continue; if (sg && Math.sign(c) !== sg) return null; sg = Math.sign(c); } return sg && Math.abs(turn) < 6.3 ? p : null; };
          for (let i = 0; i < l.fnArray.length && ok; i++) {
            const fn = l.fnArray[i], v = l.argsArray[i];
            if (fn === OPS.save) keep.push([m, fill, fa, cuts]); else if (fn === OPS.restore) [m, fill, fa, cuts] = keep.pop() || [m, fill, fa, cuts];
            else if (fn === OPS.paintFormXObjectBegin) { keep.push([m, fill, fa, cuts]); if (v[0]?.length === 6) m = mul(m, v[0]); if (v[1]?.length === 4) cuts = [...cuts, quad(v[1], m)]; } else if (fn === OPS.paintFormXObjectEnd) [m, fill, fa, cuts] = keep.pop() || [m, fill, fa, cuts];
            else if (fn === OPS.transform) m = mul(m, v.length === 6 ? v : v[0]);
            else if (fn === OPS.setFillRGBColor) fill = hex(v[0]) || fill;
            else if (fn === OPS.setGState) { for (const [k, q] of v[0] || []) { if (k === 'ca') fa = q; else if ((k === 'SMask' && q) || (k === 'BM' && q && q !== 'source-over')) ok = false; } }
            else if (fn === OPS.clip || fn === OPS.eoClip) cut = true;
            else if (fn === OPS.constructPath) {
              const d = v[1]?.[0], subs = d?.length ? pathSegments(d, m).filter(s => s.segs.length) : [];
              if (STROKES.has(v[0])) ok = false; else if (FILLS.has(v[0]) && subs.length) { let l = subs; for (const c of cuts) l = cutSubs(l, c, tol); if (l.length) out.push({ subs: l, fill, alpha: fa, even: v[0] === OPS.eoFill }); }
              if (cut) { const c = convex(subs); if (c) cuts = [...cuts, c]; else ok = false; cut = false; }
            } else if (fn === OPS.endPath) cut = false;
            else if (!TILE_IDLE.has(fn)) ok = false;
          }
          // 상자가 간격보다 큰 무늬: 이웃 조각이 넘어오는 자리(at)까지. 너무 많으면 읽지 않는다
          const at = []; if (ok && out.length) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0; for (const o of out) for (const s of o.subs) for (const g of s.segs) { n++; for (const q of g.t === 'C' ? [g.a, g.c1, g.c2, g.b] : [g.a, g.b]) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); } }
            const span = (lo, hi, o, s) => { const l = []; for (let i = Math.max(0, Math.floor((lo - o) / s + 1e-6)); i < Math.max(1, Math.ceil((hi - o) / s - 1e-6)) && l.length < 200; i++) l.push(-i * s); return l; }, X = span(x0, x1, bx[0], xs), Y = span(y0, y1, bx[1], ys); if (X.length * Y.length > 400 || X.length * Y.length * n > 60000) ok = false; else for (const y of Y) for (const x of X) at.push([x, y]); }
          t = ok && out.length ? { box: bx, xs, ys, paths: out, at } : null; tileMemo.set(key, t);
        }
        return t ? { ...t, m: tm } : null;
      };
      const fontOf = id => {
        let f = null;
        try { f = pg.commonObjs.get(id); } catch { f = null; }
        if (f && !fontInfo.has(nameOf(f) || id)) {
          fontInfo.set(nameOf(f) || id, { name: nameOf(f) || id, serif: !!f.isSerifFont, mono: !!f.isMonospace, symbolic: !!f.isSymbolicFont,
            bold: !!f.bold, italic: !!f.italic, black: !!f.black, ascent: f.ascent, descent: f.descent, type: f.type, type3: !!f.isType3Font,
            fallback: f.fallbackName || '', missing: !!f.missingFile, weight: weightOf(descs.get(String(f.name || '').replace(/^[A-Z]{6}\+/, ''))) });
        }
        return f;
      };
      const show = glyphs => {
        const font = st.font;
        if (st.inMask && maskParts) maskParts.unsure = true;
        if (!font || !st.size) return;
        const vertical = !!font.vertical;
        const d = st.h * st.dir, adv = st.size * st.fontMatrix[0];
        const tmAll = mul(mul(ctm, st.tm), [1, 0, 0, 1, st.x, st.y + st.rise]);
        // 글 방향·크기: 글자 공간의 단위 벡터가 쪽에서 얼마가 되나
        const o0 = apply(tmAll, 0, 0), ex = apply(tmAll, 1, 0), ey = apply(tmAll, 0, 1);
        const sxLen = Math.hypot(ex[0] - o0[0], ex[1] - o0[1]), syLen = Math.hypot(ey[0] - o0[0], ey[1] - o0[1]);
        if (!sxLen || !syLen) return;
        const dir = [(ex[0] - o0[0]) / sxLen * Math.sign(d || 1), (ex[1] - o0[1]) / sxLen * Math.sign(d || 1)];
        const size = st.size * syLen;                              // HU
        const hscale = Math.abs(st.h) * sxLen / syLen * 100;       // 장평 %
        // [hwpx-cowork] 2026-12-29 글자 행렬로 눕힌 글(글꼴에 기울임꼴이 없을 때 — 한/글의 기울임): 가로·세로 축이 직각에서 4° 넘게 벗어난다
        const lean = ((ex[0] - o0[0]) * (ey[0] - o0[0]) + (ex[1] - o0[1]) * (ey[1] - o0[1])) / (sxLen * syLen), slanted = lean > 0.07 && lean < 0.6;
        let w = 0;
        for (const g of glyphs) {
          if (typeof g === 'number') { w += (vertical ? 1 : -1) * g * st.size / 1000; continue; }
          const spacing = (g.isSpace ? st.ws : 0) + st.cs;
          const gw = g.width * adv;                                // 글자 공간 진행(자간 빼고)
          const p = apply(tmAll, vertical ? 0 : d * w, vertical ? -w : 0);
          let text = g.unicode ?? '';
          if (cidChar && text.length === 1 && text < ' ' && font.composite) text = cidChar(font.name, g.originalCharCode, pg.ref?.num) || text;
          // [hwpx-cowork] 2026-12-17 한/글 PDF 는 평면 15 사용자 영역 글자를 U+F000 으로 적는다 — 윤곽이 '네모 + 숫자'면 rhwp 와 같은 네모 번호 코드로(puaglyph.js)
          if (text === '\uF000') text = recoverPua(font, g.fontChar) || text;
          // [hwpx-cowork] 2026-12-30 폭은 있는데 그림이 없는 제어 문자 = 빈칸(나눔고딕 + Chrome 인쇄 — 빈칸이 U+0001 로 적혀 띄어쓰기가 모두 사라졌다). 그림이 있는 글자는 건드리지 않는다
          if (g.width > 0 && /^[\u0000-\u001f]$/.test(text) && !/\s/.test(text) && blankGlyph(font, g.fontChar)) text = ' ';
          // [hwpx-cowork] 2026-12-28 Adobe-Korea1 표준(0~18351) 밖의 번호를 글꼴이 제 글자에 쓴 것: 표는 한자를 돌려주지만 폭이 반 칸이다(한자는 늘 온 칸) — 카드뉴스 제목의 가운뎃점
          if (/^\p{Script=Han}$/u.test(text) && g.width > 0 && g.width * adv < 0.5 * st.size && (g.originalCharCode ?? 0) >= 18352) text = '·';
          const visible = st.mode !== 3 && (clip ? p[0] >= clip.x0 - size && p[0] <= clip.x1 + size && p[1] >= clip.y0 - size && p[1] <= clip.y1 + size : true);
          if (visible && text) {
            chars.push({ mc, ...(slanted ? { italic: 1 } : {}), ...(off ? { off: 1 } : {}), ...(ey[1] > o0[1] ? { flip: 1 } : {}), c: text, x: p[0], y: p[1], w: Math.abs(gw * d) * sxLen, size, font: nameOf(font) || st.fontId, fontId: st.fontId, g: g.fontChar,
              color: st.mode === 1 ? (st.stroke || '#000000') : (st.fill || '#000000'), dir, hscale, cs: st.cs * Math.abs(st.h) * sxLen,
              tf: st.size * Math.hypot(st.tm[2], st.tm[3]), devx: Math.hypot(ctm[0], ctm[1]), tob, bold: st.mode === 2 ? 1 : 0, sw: st.mode === 2 ? st.lw * Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])) / size : 0, space: /^\s+$/.test(text) || (g.isSpace && !/\S/.test(text)) ? 1 : 0, vertical, alpha: st.fa, alphaAll: (st.mode === 1 ? st.ps : st.pf) * st.pg, clip, z: z++ });
          }
          w += vertical ? gw - spacing * st.dir : gw + spacing * st.dir;
        }
        if (vertical) st.y -= w; else st.x += w * d;
      };
      const veilNow = () => { const l = st.veil ? [...(st.veils || []), st.veil] : st.veils; return l?.length ? { veils: l } : {}; };
      const addPath = (paint, a) => {
        const dataArr = a[1]?.[0];
        if (!dataArr?.length) return;
        const fill = FILLS.has(paint), stroke = STROKES.has(paint);
        if (pendingClip) {
          const subs = pathSegments(dataArr, ctm);
          const b = bboxOf(subs);
          if (b) clip = meet(clip, b);
          clipEllipse = b ? regionEllipse(subs, b) : null;
          if (b && !(subs.length === 1 && subs[0].segs.length <= 5 && subs[0].segs.every(q => q.t === 'L' && (Math.abs(q.a[0] - q.b[0]) < 1 || Math.abs(q.a[1] - q.b[1]) < 1)))) clipSubs = [...clipSubs, { subs, even: clipEven }];
          pendingClip = false;
        }
        if (!fill && !stroke) return;
        // [hwpx-cowork] 2026-12-29 투명 가림(SMask) 안을 그러데이션 '무늬 채우기'로 칠한 것(파워포인트 PDF)도 가림 값이다 — 예전엔 음영 명령(sh)만 읽어 투명한 막이 불투명한 검정이 되었다(소개 슬라이드 장 표지)
        if (st.inMask) {
          if (fill && st.fillPattern && st.fillGrad) maskGrad = st.fillGrad;
          if (maskParts && (stroke || (fill && st.fillPattern && !st.fillGrad))) maskParts.unsure = true;   // 값을 다 알 수 없는 가림은 걸지 않는다(readVeils)
          if (fill && maskParts && (st.fillGrad || !st.fillPattern)) { const subs = pathSegments(dataArr, ctm); if (subs.length) maskParts.push({ subs, even: paint === OPS.eoFill, fill: st.fillPattern ? null : st.fill, grad: st.fillPattern ? st.fillGrad : null, alpha: st.pf * st.pg, clip, ...veilNow() }); }
          return;
        }
        if (paths.length >= maxPathsPerPage) return;
        let subs = pathSegments(dataArr, ctm);
        let box = bboxOf(subs);
        if (!box) return;
        // 타원 오림 영역을 덮는 사각형 채움 = 채운 타원
        if (fill && !stroke && clipEllipse && subs.length === 1 && subs[0].segs.every(g => g.t === 'L') &&
          box.x0 <= clipEllipse.x0 + 40 && box.y0 <= clipEllipse.y0 + 40 && box.x1 >= clipEllipse.x1 - 40 && box.y1 >= clipEllipse.y1 - 40) {
          subs = ellipseSubs(clipEllipse); box = { ...clipEllipse };
        }
        if (fill && st.fillPattern && st.fillTile && !st.inMask) {
          const { id, pm, xs, ys } = st.fillTile, v = meet(box, clip);
          // 무늬는 걸음(xs, ys)마다 되풀이된다 — 도형을 가장 많이 덮는 한 장을 고른다
          let m = st.fillTile.m, ib = null, best = -1;
          for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) {
            const dx = pm[0] * i * xs + pm[2] * j * ys, dy = pm[1] * i * xs + pm[3] * j * ys, t = st.fillTile.m, q = [t[0], t[1], t[2], t[3], t[4] + dx, t[5] + dy];
            const c = [apply(q, 0, 0), apply(q, 1, 0), apply(q, 0, 1), apply(q, 1, 1)];
            const b = { x0: Math.min(...c.map(u => u[0])), y0: Math.min(...c.map(u => u[1])), x1: Math.max(...c.map(u => u[0])), y1: Math.max(...c.map(u => u[1])) };
            const got = Math.max(0, Math.min(b.x1, v.x1) - Math.max(b.x0, v.x0)) * Math.max(0, Math.min(b.y1, v.y1) - Math.max(b.y0, v.y0));
            if (got > best + 1) { best = got; m = q; ib = b; }
          }
          // 사진 한 장이 도형을 다 덮을 때만(되풀이되는 무늬는 예전대로)
          if (ib && best >= 0.95 * (v.x1 - v.x0) * (v.y1 - v.y0)) {
            const plain = subs.length === 1 && subs[0].segs.length <= 5 && subs[0].segs.every(q => q.t === 'L' && (Math.abs(q.a[0] - q.b[0]) < 20 || Math.abs(q.a[1] - q.b[1]) < 20));
            images.push({ mc, box: ib, m, id, inline: null, clip: v, alpha: st.fa * st.ga, z: z++, ...(plain ? {} : { shape: { subs, even: paint === OPS.eoFill || paint === OPS.eoFillStroke } }) });
            if (!stroke) return;
            const sc = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
            paths.push({ mc, subs, box, fill: null, pattern: 0, stroke: st.stroke, lw: st.lw * sc, dash: st.dash?.length ? st.dash.map(q => q * sc) : null, alpha: st.sa * st.ga, clip, even: false, z: z++ });
            return;
          }
        }
        const scale = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
        const lw = stroke ? Math.max(st.lw * scale, 0) : 0;
        if (clip && (box.x0 - lw > clip.x1 || box.x1 + lw < clip.x0 || box.y0 - lw > clip.y1 || box.y1 + lw < clip.y0)) return;   // 오림 밖
        paths.push({ mc, subs, box, fill: fill ? (st.fillPattern ? null : st.fill) : null, pattern: fill && st.fillPattern ? 1 : 0,
          stroke: stroke ? st.stroke : null, lw, dash: stroke && st.dash?.length ? st.dash.map(v => v * scale) : null,
          alpha: (fill ? st.fa : st.sa) * st.ga, alphaAll: (fill ? st.pf : st.ps) * st.pg, ...((st.bm && st.bm !== 'source-over') || st.groupBm ? { blend: 1 } : {}), ...(st.cap ? { cap: st.cap } : {}), ...(st.pm ? { mix: st.pm } : {}), ...(fill && st.fillPattern && st.fillPat ? { tile: st.fillPat } : {}), ...(st.grp ? { grp: st.grp } : {}), ...(off ? { off: 1 } : {}), clip, even: paint === OPS.eoFill || paint === OPS.eoFillStroke || paint === OPS.closeEOFillStroke, z: z++,
          ...(fill && st.fillPattern && st.fillGrad ? { grad: st.smask ? { ...st.fillGrad, mask: st.smask } : st.fillGrad } : {}), ...(clipSubs.length ? { clipSubs } : {}), ...veilNow() });
      };
      const addImage = (id, inline, pw, ph) => {   // pw·ph: 그림 화소 수(띠 잇기 — strips.js)
        const m = ctm.slice();
        // 그림은 단위 정사각 (0,0)-(1,1) 에 그려진다(위가 y=1)
        const c = [apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)];
        const box = { x0: Math.min(...c.map(p => p[0])), y0: Math.min(...c.map(p => p[1])), x1: Math.max(...c.map(p => p[0])), y1: Math.max(...c.map(p => p[1])) };
        if (clip && (box.x0 > clip.x1 || box.x1 < clip.x0 || box.y0 > clip.y1 || box.y1 < clip.y0)) return;
        if (st.inMask) { maskImage = { id, inline, m }; maskParts?.push({ image: maskImage, alpha: st.pf * st.pg, ...veilNow() }); return; }   // [hwpx-cowork] 2026-12-28 투명 가림(SMask)의 내용은 보이는 그림이 아니다(카드뉴스 9쪽 상자 그림자가 검은 네모로)
        images.push({ mc, box, m, id, inline, clip, alpha: st.fa * st.ga, alphaAll: st.pf * st.pg, ...(st.pm ? { mix: st.pm } : {}), ...(st.grp ? { grp: st.grp } : {}), ...(off ? { off: 1 } : {}), z: z++, ...(pw && ph ? { pw, ph } : {}), ...(clipSubs.length ? { clipSubs } : {}), ...(st.bm === 'luminosity' || st.groupBm === 'luminosity' ? { gray: true } : {}),
          ...(st.smaskImage && st.smaskImage.m.every((v, k) => Math.abs(v - m[k]) < 100) ? { mask: st.smaskImage } : {}), ...veilNow() });   // 같은 자리에 놓인 가림 그림
      };

      for (let i = 0; i < fnArray.length; i++) {
        const fn = fnArray[i], a = argsArray[i];
        switch (fn) {
          case OPS.beginMarkedContentProps: offs.push(off); if (a?.[0] === 'OC' && layers && a[1]) { try { if (!layers.isVisible(a[1])) off = true; } catch { /* 모르는 층은 보이는 것으로 */ } } mcs.push(mc); if (Number.isInteger(a?.[1])) mc = a[1]; break;
          case OPS.beginMarkedContent: offs.push(off); mcs.push(mc); break;
          case OPS.endMarkedContent: off = offs.pop() ?? false; mc = mcs.pop() ?? null; break;
          case OPS.save: push(); break;
          case OPS.restore: pop(); break;
          case OPS.transform: ctm = mul(ctm, a.length === 6 ? a : a[0]); break;
          case OPS.paintFormXObjectBegin:
            push();
            if (a?.[0]?.length === 6) ctm = mul(ctm, a[0]);
            if (a?.[1]?.length === 4) {
              const [x0, y0, x1, y1] = a[1];
              const c = [apply(ctm, x0, y0), apply(ctm, x1, y0), apply(ctm, x0, y1), apply(ctm, x1, y1)];
              clip = meet(clip, { x0: Math.min(...c.map(p => p[0])), y0: Math.min(...c.map(p => p[1])), x1: Math.max(...c.map(p => p[0])), y1: Math.max(...c.map(p => p[1])) });
            }
            break;
          case OPS.paintFormXObjectEnd: pop(); break;
          case OPS.beginGroup: push(); if (st.bm && st.bm !== 'source-over') st.groupBm = st.bm; st.ga *= st.fa; if (a?.[0]?.smask) { st.inMask = true; maskGrad = null; maskImage = null; maskStack.push(maskParts); maskParts = Object.assign([], { kind: a[0].smask.subtype, back: a[0].smask.backdrop || null }); st.veil = null; st.veils = null; st.pf = st.ps = st.pg = 1; st.grp = null; st.pm = null; }
            // [hwpx-cowork] 2026-12-30 가림을 켠 뒤 그린 묶음은 안의 모든 것이 그 가림을 받는다(안에서 가림을 꺼도 바깥 가림은 남는다) — 예전엔 그림자가 회색 네모로, 옅어지는 바탕이 민색으로 나왔다(인포그래픽)
            // grp: 투명도를 가진 묶음(안의 것을 다 그린 뒤 한꺼번에 옅게 — PPTX 만 쓴다)
            else { if (st.pf < 0.995 || st.pm || a?.[0]?.knockout || st.grp?.some(g => g.ko)) st.grp = [...(st.grp || []), { a: st.pf, mix: st.pm, ko: !!a?.[0]?.knockout, list: [] }]; st.pm = null; st.pg *= st.pf; st.pf = st.ps = 1; if (st.veil) { st.veils = [...(st.veils || []), st.veil]; st.veil = null; } } if (Array.isArray(a?.[0]?.matrix)) ctm = mul(ctm, a[0].matrix); break;
          case OPS.endGroup: pop(); if (a?.[0]?.smask) { maskDone = maskParts; maskParts = maskStack.pop() ?? null; } break;
          case OPS.clip: case OPS.eoClip: pendingClip = true; clipEven = fn === OPS.eoClip; break;
          case OPS.constructPath: addPath(a[0], a); break;
          case OPS.endPath: pendingClip = false; break;
          case OPS.beginText: st.tm = ID.slice(); st.x = st.y = st.lx = st.ly = 0; tob++; break;
          case OPS.setFont: {
            st.fontId = a[0];
            st.font = fontOf(a[0]);
            st.dir = a[1] < 0 ? -1 : 1;
            st.size = Math.abs(a[1]);
            st.fontMatrix = st.font?.fontMatrix || [0.001, 0, 0, 0.001, 0, 0];
            break;
          }
          case OPS.setTextMatrix: st.tm = Array.from(a.length === 6 ? a : a[0]); st.x = st.y = st.lx = st.ly = 0; tob++; break;
          case OPS.moveText: st.x = st.lx += a[0]; st.y = st.ly += a[1]; break;
          case OPS.setLeadingMoveText: st.leading = a[1]; st.x = st.lx += a[0]; st.y = st.ly += a[1]; break;
          case OPS.nextLine: st.x = st.lx; st.y = st.ly += st.leading; break;
          case OPS.setLeading: st.leading = -a[0]; break;
          case OPS.setCharSpacing: st.cs = a[0]; break;
          case OPS.setWordSpacing: st.ws = a[0]; break;
          case OPS.setHScale: st.h = a[0] / 100; break;
          case OPS.setTextRise: st.rise = a[0]; break;
          case OPS.setTextRenderingMode: st.mode = a[0]; break;
          case OPS.showText: case OPS.showSpacedText: show(a[0]); break;
          case OPS.nextLineShowText: st.x = st.lx; st.y = st.ly += st.leading; show(a[0]); break;
          case OPS.setFillRGBColor: st.fill = hex(a[0]); st.fillPattern = false; break;
          case OPS.setStrokeRGBColor: st.stroke = hex(a[0]); break;
          case OPS.setFillColorN: st.fill = null; st.fillPattern = true; st.fillTile = a[0] === 'TilingPattern' ? tileOf(a) : null; st.fillPat = a[0] === 'TilingPattern' && !st.fillTile ? tileArt(a) : null; st.fillGrad = a[0] === 'Shading' ? gradOf(a[1], Array.isArray(a[2]) ? mul(base, a[2]) : base) : null; break;       // 무늬·음영 채우기
          case OPS.setStrokeColorN: st.stroke = null; break;
          case OPS.setFillGray: case OPS.setFillColor: case OPS.setFillCMYKColor: st.fillPattern = false; break;
          case OPS.setLineWidth: st.lw = a[0]; break;
          case OPS.setLineCap: st.cap = a[0] | 0; break;
          case OPS.setDash: st.dash = Array.isArray(a[0]) && a[0].length ? Array.from(a[0]) : null; break;
          case OPS.setGState:
            for (const [k, v] of a[0] || []) {
              if (k === 'ca') st.fa = st.pf = v;
              else if (k === 'CA') st.sa = st.ps = v;
              else if (k === 'BM') { st.bm = v; st.pm = v && v !== 'source-over' ? v : null; }
              else if (k === 'SMask') { st.veil = v && maskDone ? (maskDone.veil ||= { parts: maskDone, kind: maskDone.kind, back: maskDone.back, unsure: !maskDone.length || !!maskDone.unsure }) : null; st.smask = v ? maskGrad : null; if (v) st.smaskImage = maskImage; else if (v === false && !(a[0].length === 1 && fnArray[i + 1] === OPS.paintImageXObject)) st.smaskImage = null; }
              else if (k === 'LW') st.lw = v;
              else if (k === 'LC') st.cap = v | 0;
              else if (k === 'D') st.dash = Array.isArray(v?.[0]) && v[0].length ? Array.from(v[0]) : null;
              else if (k === 'Font') { st.fontId = v[0]; st.font = fontOf(v[0]); st.size = Math.abs(v[1]); st.dir = v[1] < 0 ? -1 : 1; st.fontMatrix = st.font?.fontMatrix || st.fontMatrix; }
            }
            break;
          case OPS.paintImageXObject: seq.push({ id: a[0], w: a[1], h: a[2] }); addImage(a[0], null, a[1], a[2]); break;
          case OPS.paintInlineImageXObject: addImage(null, a[0]); break;
          case OPS.paintImageMaskXObject: addImage(null, a[0]?.data ? { ...a[0], mask: true, color: st.fill } : null); break;
          case OPS.paintImageXObjectRepeat: addImage(a[0], null); break;
          case OPS.shadingFill: {
            // 음영(그러데이션)으로 오림 영역을 칠한다 — 영역은 오림 상자
            const grad = gradOf(a[0], ctm);
            if (st.inMask) { maskGrad = grad; if (grad) maskParts?.push({ grad, clip, alpha: st.pf * st.pg, ...veilNow() }); else if (maskParts) maskParts.unsure = true; break; }                       // 보이는 것이 아니라 다음 개체의 가림 값
            if (clip) paths.push({ subs: [], box: { ...clip }, fill: null, pattern: 2, stroke: null, lw: 0, dash: null, alpha: st.fa, alphaAll: st.pf * st.pg, ...(st.pm ? { mix: st.pm } : {}), ...(st.grp ? { grp: st.grp } : {}), ...(off ? { off: 1 } : {}), clip, z: z++, ...(grad ? {} : (q => (q ? { mesh: q } : {}))(meshOf(a[0], ctm))),
              ...(grad ? { grad: st.smask ? { ...grad, mask: st.smask } : grad } : {}), ...(clipSubs.length ? { clipSubs } : {}), ...veilNow() });
            break;
          }
          default: break;
        }
      }
      const getImage = async im => {
        let obj = im.inline;
        if (!obj && im.id) {
          obj = await new Promise(resolve => {
            try {
              const store = im.id.startsWith('g_') ? pg.commonObjs : pg.objs;
              store.get(im.id, resolve);
            } catch { resolve(null); }
          });
        }
        if (!obj && im.id && jpx && pg.ref) { try { obj = await jpx(pg.ref.num, seq, im.id); } catch { obj = null; } }
        // [hwpx-cowork] 2026-12-18 고침 AD-마스크: pdf.js 는 그림 마스크(ImageMask)의 비트를 인자에 싣지 않고 'mask_N' 이름으로 쪽 개체에 따로 보낸다 —
        //   예전엔 그 이름(글자열)을 비트로 읽어 모든 칸이 '칠함'이 되어 검은 네모가 나왔다(시험 문서 1쪽 '<주무부처>' 앞: 안 보이는 32×21 빈 마스크).
        if (obj && typeof obj.data === 'string') {
          const real = await new Promise(resolve => { try { pg.objs.get(obj.data, resolve); } catch { resolve(null); } });
          obj = real?.data && typeof real.data !== 'string' ? { ...obj, data: real.data, width: real.width || obj.width, height: real.height || obj.height } : null;
        }
        return obj || null;
      };
      const lend = v => { for (const q of v.parts) { if (q.image && !q.image.get) { const w = q.image; w.get = () => getImage(w); } for (const u of q.veils || []) lend(u); } };
      for (const v of new Set([...paths, ...images].flatMap(o => o.veils || []))) lend(v);
      for (const im of images) { im.get = () => getImage(im); if (im.mask) { const q = im.mask; im.getMask = () => getImage(q); } }
      // 그림 자료는 쪽을 정리하면 사라진다 — 쓰는 쪽이 끝낼 때 release 를 부른다.
      // [hwpx-cowork] 2026-12-30 잘게 썰린 그림 띠·실선으로 칠한 글자를 묶는다(strips.js)
      const scene = { index, width: vp.width, height: vp.height, chars, paths: process.env.PDF2_HAIR_TEXT === '0' ? paths : joinHairlines(paths), images: process.env.PDF2_JOIN_STRIPS === '0' ? images : joinStrips(images), release: () => { try { pg.cleanup(); } catch { /* 이미 정리됨 */ } } };
      nameVariableFonts(chars, varSeen, fontInfo);
      // [hwpx-cowork] 2026-12-30 크롬·엣지(Skia)는 굵은체가 없는 글꼴의 굵게를 같은 이름의 Type3 로 넣는다(굵기 표시 없음). 같은 이름의 보통 글꼴이 함께 있으면 그 Type3 는 굵게다.
      //   가변 글꼴(Noto Sans KR)의 굵게는 이름이 '-Thin' 인데 획이 굵다 — 이름과 획이 어긋난 Type3 도 굵게
      const bare = n => String(n).replace(/^[A-Z]{6}\+/, ''), solid = new Set([...fontInfo.values()].filter(i => !i.type3).map(i => bare(i.name)));
      for (const i of fontInfo.values()) if (i.type3 && !i.bold && /^[A-Z]{6}\+[A-Za-z가-힣]/.test(i.name) && (solid.has(bare(i.name)) || (/-Thin$/.test(i.name) && i.weight >= 600))) i.bold = true;
      const own = tags.get(pg.ref?.num);
      if (own) {
        for (const c of chars) if (!c.space && /[가-힣]/.test(c.c)) hanUse.set(c.font, (hanUse.get(c.font) || 0) + 1);
        try { const r = await applyTagText(scene, own, { fonts: fontInfo, getImage, seenOtf, otfNames, docFont: [...hanUse].sort((x, y) => y[1] - x[1])[0]?.[0] }); for (const k in r) if (k !== 'fonts') tagStat[k] += r[k]; for (const k in r.fonts) { tagStat.fonts ||= {}; tagStat.fonts[k] = (tagStat.fonts[k] || 0) + r.fonts[k]; } } catch (e) { tagStat.error = String(e?.message || e).slice(0, 200); }
      }
      return scene;
    } catch (e) {
      try { pg.cleanup(); } catch { /* 무시 */ }
      throw e;
    }
  }
  return {
    pages: doc.numPages,
    page,
    fonts: fontInfo,
    tagText: tagStat,
    async meta() { try { return (await doc.getMetadata())?.info || {}; } catch { return {}; } },
    async close() { try { await doc.loadingTask.destroy(); } catch { /* 무시 */ } },
  };
}
