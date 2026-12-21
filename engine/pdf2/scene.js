// [hwpx-cowork] PDF → HWPX 새 엔진(2026-12-16 다시 설계) 1단계: PDF 쪽 → 장면(scene).
// PDF 를 읽는 곳은 여기 하나다(pdf.js — unpdf 묶음). Rust 빌드가 필요 없다.
// 장면 = 쪽에 그려진 것 그대로: 글자(chars)·벡터 경로(paths)·그림(images). 손실 없이 모으고 해석은 다음 단계가 한다.
// 좌표는 쪽 왼쪽 위가 원점인 HWPUNIT(1pt = 100HU, y 는 아래로).
import { recoverPua } from './puaglyph.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { fontDescriptors, weightOf } from './pdfdesc.js';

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
  let doc = null, used = 0;
  const open = async () => { doc = await getDocumentProxy(new Uint8Array(bytes).slice(), { isEvalSupported: false, useSystemFonts: false, disableFontFace: true, fontExtraProperties: true, verbosity: 0 }); used = 0; };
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
        try { const f = pg.commonObjs.get(list.argsArray[i][0]); if (f?.name && !fonts.has(f.name)) fonts.set(f.name, f); } catch { /* 무시 */ }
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

export async function openPdf(bytes, { maxPathsPerPage = 60000 } = {}) {
  const { getDocumentProxy, OPS } = await pdfjs();
  const data = new Uint8Array(bytes).slice();
  // 글꼴 설명의 굵기 단서(pdf.js 가 주지 않는다) — pdf.js 에 넘기기 전에 읽는다(넘기면 바이트가 떼어진다)
  let descs;
  try { descs = fontDescriptors(data); } catch { descs = new Map(); }
  // 글리프 윤곽은 쓰지 않는다. pdf.js 는 Node 에서 기본으로 글꼴 얼굴을 끄고(disableFontFace) 그 대신 쓰인 글자마다 윤곽을 만들어
  // 넘기는데, 글꼴이 많은 문서에서는 그것만으로 힙이 수 GB 가 된다(150쪽 자료집 4.2GB → 아래처럼 하면 0.13GB, 실측 2026-12-17).
  // 글꼴 얼굴을 켠 채 받아 주는 빈 받침(FontFace·document.fonts)을 주면 윤곽을 만들지 않는다 — 글자·폭·글꼴 정보는 같다.
  globalThis.FontFace ??= class { constructor(family) { this.family = family; this.loaded = Promise.resolve(this); } };
  const doc = await getDocumentProxy(data, {
    isEvalSupported: false, useSystemFonts: false, disableFontFace: false, fontExtraProperties: true, verbosity: 0,
    ownerDocument: { fonts: { add() {}, delete() {} } },
  });
  const FILLS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const STROKES = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const fontInfo = new Map();

  async function page(index) {
    const pg = await doc.getPage(index + 1);
    try {
      const vp = pg.getViewport({ scale: 100 });         // 사용자 공간 → 쪽 HU(회전·보기 상자 반영, y 아래로)
      const base = vp.transform.slice();
      const list = await pg.getOperatorList();
      const { fnArray, argsArray } = list;
      const chars = [], paths = [], images = [];
      let z = 0, tob = 0;   // tob: 글자 객체(BT·Tm) 번호 — text.js 굵은 글자 자리(AB)
      let ctm = base.slice();
      let clip = null, pendingClip = false, clipEllipse = null;
      let st = { font: null, fontId: '', size: 0, fontMatrix: [0.001, 0, 0, 0.001, 0, 0], dir: 1, h: 1, cs: 0, ws: 0, rise: 0, leading: 0,
        tm: ID.slice(), x: 0, y: 0, lx: 0, ly: 0, fill: '#000000', stroke: '#000000', lw: 1, fa: 1, sa: 1, mode: 0, dash: null, fillPattern: false };
      const stack = [];
      const push = () => stack.push({ ctm: ctm.slice(), clip, clipEllipse, st: { ...st, tm: st.tm.slice() } });
      const pop = () => { const s = stack.pop(); if (s) { ctm = s.ctm; clip = s.clip; clipEllipse = s.clipEllipse; st = s.st; } };
      const fontOf = id => {
        let f = null;
        try { f = pg.commonObjs.get(id); } catch { f = null; }
        if (f && !fontInfo.has(f.name || id)) {
          fontInfo.set(f.name || id, { name: f.name || id, serif: !!f.isSerifFont, mono: !!f.isMonospace, symbolic: !!f.isSymbolicFont,
            bold: !!f.bold, italic: !!f.italic, black: !!f.black, ascent: f.ascent, descent: f.descent, type: f.type, type3: !!f.isType3Font,
            fallback: f.fallbackName || '', missing: !!f.missingFile, weight: weightOf(descs.get(String(f.name || '').replace(/^[A-Z]{6}\+/, ''))) });
        }
        return f;
      };
      const show = glyphs => {
        const font = st.font;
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
        let w = 0;
        for (const g of glyphs) {
          if (typeof g === 'number') { w += (vertical ? 1 : -1) * g * st.size / 1000; continue; }
          const spacing = (g.isSpace ? st.ws : 0) + st.cs;
          const gw = g.width * adv;                                // 글자 공간 진행(자간 빼고)
          const p = apply(tmAll, vertical ? 0 : d * w, vertical ? -w : 0);
          let text = g.unicode ?? '';
          // [hwpx-cowork] 2026-12-17 한/글 PDF 는 평면 15 사용자 영역 글자를 U+F000 으로 적는다 — 윤곽이 '네모 + 숫자'면 rhwp 와 같은 네모 번호 코드로(puaglyph.js)
          if (text === '\uF000') text = recoverPua(font, g.fontChar) || text;
          const visible = st.mode !== 3 && (clip ? p[0] >= clip.x0 - size && p[0] <= clip.x1 + size && p[1] >= clip.y0 - size && p[1] <= clip.y1 + size : true);
          if (visible && text) {
            chars.push({ c: text, x: p[0], y: p[1], w: Math.abs(gw * d) * sxLen, size, font: font.name || st.fontId, fontId: st.fontId, g: g.fontChar,
              color: st.mode === 1 ? (st.stroke || '#000000') : (st.fill || '#000000'), dir, hscale, cs: st.cs * Math.abs(st.h) * sxLen,
              tf: st.size * Math.hypot(st.tm[2], st.tm[3]), devx: Math.hypot(ctm[0], ctm[1]), tob, bold: st.mode === 2 ? 1 : 0, sw: st.mode === 2 ? st.lw * Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])) / size : 0, space: /^\s+$/.test(text) || (g.isSpace && !/\S/.test(text)) ? 1 : 0, vertical, alpha: st.fa, clip, z: z++ });
          }
          w += vertical ? gw - spacing * st.dir : gw + spacing * st.dir;
        }
        if (vertical) st.y -= w; else st.x += w * d;
      };
      const addPath = (paint, a) => {
        const dataArr = a[1]?.[0];
        if (!dataArr?.length) return;
        const fill = FILLS.has(paint), stroke = STROKES.has(paint);
        if (pendingClip) {
          const subs = pathSegments(dataArr, ctm);
          const b = bboxOf(subs);
          if (b) clip = meet(clip, b);
          clipEllipse = b ? regionEllipse(subs, b) : null;
          pendingClip = false;
        }
        if (!fill && !stroke) return;
        if (paths.length >= maxPathsPerPage) return;
        let subs = pathSegments(dataArr, ctm);
        let box = bboxOf(subs);
        if (!box) return;
        // 타원 오림 영역을 덮는 사각형 채움 = 채운 타원
        if (fill && !stroke && clipEllipse && subs.length === 1 && subs[0].segs.every(g => g.t === 'L') &&
          box.x0 <= clipEllipse.x0 + 40 && box.y0 <= clipEllipse.y0 + 40 && box.x1 >= clipEllipse.x1 - 40 && box.y1 >= clipEllipse.y1 - 40) {
          subs = ellipseSubs(clipEllipse); box = { ...clipEllipse };
        }
        const scale = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
        const lw = stroke ? Math.max(st.lw * scale, 0) : 0;
        if (clip && (box.x0 - lw > clip.x1 || box.x1 + lw < clip.x0 || box.y0 - lw > clip.y1 || box.y1 + lw < clip.y0)) return;   // 오림 밖
        paths.push({ subs, box, fill: fill ? (st.fillPattern ? null : st.fill) : null, pattern: fill && st.fillPattern ? 1 : 0,
          stroke: stroke ? st.stroke : null, lw, dash: stroke && st.dash?.length ? st.dash.map(v => v * scale) : null,
          alpha: fill ? st.fa : st.sa, clip, even: paint === OPS.eoFill || paint === OPS.eoFillStroke || paint === OPS.closeEOFillStroke, z: z++ });
      };
      const addImage = (id, inline) => {
        const m = ctm.slice();
        // 그림은 단위 정사각 (0,0)-(1,1) 에 그려진다(위가 y=1)
        const c = [apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)];
        const box = { x0: Math.min(...c.map(p => p[0])), y0: Math.min(...c.map(p => p[1])), x1: Math.max(...c.map(p => p[0])), y1: Math.max(...c.map(p => p[1])) };
        if (clip && (box.x0 > clip.x1 || box.x1 < clip.x0 || box.y0 > clip.y1 || box.y1 < clip.y0)) return;
        images.push({ box, m, id, inline, clip, alpha: st.fa, z: z++ });
      };

      for (let i = 0; i < fnArray.length; i++) {
        const fn = fnArray[i], a = argsArray[i];
        switch (fn) {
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
          case OPS.beginGroup: push(); if (Array.isArray(a?.[0]?.matrix)) ctm = mul(ctm, a[0].matrix); break;
          case OPS.endGroup: pop(); break;
          case OPS.clip: case OPS.eoClip: pendingClip = true; break;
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
          case OPS.setFillColorN: st.fill = null; st.fillPattern = true; break;       // 무늬·음영 채우기
          case OPS.setStrokeColorN: st.stroke = null; break;
          case OPS.setFillGray: case OPS.setFillColor: case OPS.setFillCMYKColor: st.fillPattern = false; break;
          case OPS.setLineWidth: st.lw = a[0]; break;
          case OPS.setDash: st.dash = Array.isArray(a[0]) && a[0].length ? Array.from(a[0]) : null; break;
          case OPS.setGState:
            for (const [k, v] of a[0] || []) {
              if (k === 'ca') st.fa = v;
              else if (k === 'CA') st.sa = v;
              else if (k === 'LW') st.lw = v;
              else if (k === 'D') st.dash = Array.isArray(v?.[0]) && v[0].length ? Array.from(v[0]) : null;
              else if (k === 'Font') { st.fontId = v[0]; st.font = fontOf(v[0]); st.size = Math.abs(v[1]); st.dir = v[1] < 0 ? -1 : 1; st.fontMatrix = st.font?.fontMatrix || st.fontMatrix; }
            }
            break;
          case OPS.paintImageXObject: addImage(a[0], null); break;
          case OPS.paintInlineImageXObject: addImage(null, a[0]); break;
          case OPS.paintImageMaskXObject: addImage(null, a[0]?.data ? { ...a[0], mask: true, color: st.fill } : null); break;
          case OPS.paintImageXObjectRepeat: addImage(a[0], null); break;
          case OPS.shadingFill: {
            // 음영(그러데이션)으로 오림 영역을 칠한다 — 영역은 오림 상자
            if (clip) paths.push({ subs: [], box: { ...clip }, fill: null, pattern: 2, stroke: null, lw: 0, dash: null, alpha: st.fa, clip, z: z++ });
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
        // [hwpx-cowork] 2026-12-18 고침 AD-마스크: pdf.js 는 그림 마스크(ImageMask)의 비트를 인자에 싣지 않고 'mask_N' 이름으로 쪽 개체에 따로 보낸다 —
        //   예전엔 그 이름(글자열)을 비트로 읽어 모든 칸이 '칠함'이 되어 검은 네모가 나왔다(시험 문서 1쪽 '<주무부처>' 앞: 안 보이는 32×21 빈 마스크).
        if (obj && typeof obj.data === 'string') {
          const real = await new Promise(resolve => { try { pg.objs.get(obj.data, resolve); } catch { resolve(null); } });
          obj = real?.data && typeof real.data !== 'string' ? { ...obj, data: real.data, width: real.width || obj.width, height: real.height || obj.height } : null;
        }
        return obj || null;
      };
      for (const im of images) im.get = () => getImage(im);
      // 그림 자료는 쪽을 정리하면 사라진다 — 쓰는 쪽이 끝낼 때 release 를 부른다.
      return { index, width: vp.width, height: vp.height, chars, paths, images, release: () => { try { pg.cleanup(); } catch { /* 이미 정리됨 */ } } };
    } catch (e) {
      try { pg.cleanup(); } catch { /* 무시 */ }
      throw e;
    }
  }
  return {
    pages: doc.numPages,
    page,
    fonts: fontInfo,
    async meta() { try { return (await doc.getMetadata())?.info || {}; } catch { return {}; } },
    async close() { try { await doc.loadingTask.destroy(); } catch { /* 무시 */ } },
  };
}
