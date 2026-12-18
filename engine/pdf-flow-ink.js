// [hwpx-cowork] 2026-12-16 PDF 글자의 잉크 상자(글리프 윤곽의 실제 범위)를 구한다.
// 한/글 2022 글맵시(직사각형)는 글자 윤곽의 잉크 상자를 개체 상자에 꽉 맞춘다(실측: 상자 4463×756 HU → 잉크 4452×756,
// 돌린 상자도 같다 — artifacts/pdf-rotated-tab-20261216). 돌린 글줄을 글맵시로 옮길 때 상자를 원본 잉크로 잡아야
// 원본과 같은 크기로 그려진다. 글꼴 크기 상자(em)로 잡으면 한글 획이 12% 넘게 굵고 길어진다.
// pdf.js 의 글자 그리기(canvas showText·paintChar)와 같은 계산으로 글자 원점을 놓고, disableFontFace 로 받은
// 글리프 윤곽(FontPath, em 단위 — fontMatrix 반영)의 범위를 쪽 좌표(HU, 위가 0)로 옮긴다.
// [hwpx-cowork] 2026-12-16 같은 걸음에서 사각·둥근 사각 상자(채우기·선)도 모은다 — PDF 전용 WASM 은 둥근 상자를
// 그림으로 굽기 때문에 칸 채우기·테두리로 옮길 원래 색·선 굵기·경계를 PDF 벡터에서 읽는다(pdf-flow-panels.js).
// [hwpx-cowork] 2026-12-16 상자 사이 연결선(체계도의 가지 선 — 축에 나란한 열린 선)도 모은다. 대조군(대조 문서
// 2쪽 비전 체계도 11×25)은 이 선을 빈 칸 테두리로 그린 한 표다.

const MOVE = 0, LINE = 1, CURVE = 2, QUAD = 3, CLOSE = 4;

// 열 벡터 행렬 [a,b,c,d,e,f]: (x,y) → (a·x + c·y + e, b·x + d·y + f)
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const ID = [1, 0, 0, 1, 0, 0];

// 3차·2차 곡선의 극값(t)까지 넣어 윤곽 범위를 정확히 잰다(제어점 상자는 실제보다 크다).
function curveExtrema(p0, p1, p2, p3, out) {
  const a = -p0 + 3 * p1 - 3 * p2 + p3, b = 2 * (p0 - 2 * p1 + p2), c = p1 - p0;
  if (Math.abs(a) < 1e-12) { if (Math.abs(b) > 1e-12) out.push(-c / b); return; }
  const disc = b * b - 4 * a * c;
  if (disc < 0) return;
  const r = Math.sqrt(disc);
  out.push((-b + r) / (2 * a), (-b - r) / (2 * a));
}
const cubicAt = (p0, p1, p2, p3, t) => {
  const s = 1 - t;
  return s * s * s * p0 + 3 * s * s * t * p1 + 3 * s * t * t * p2 + t * t * t * p3;
};

// 한 번 이어진 닫힌 경로가 축에 나란한 직선 변과 모서리 곡선뿐이면 상자(사각·둥근 사각)다.
// 다른 꼴(원·화살표·다각형·여러 경로)은 상자가 아니다. 좌표는 쪽 HU.
function boxOf(path, m, toPage) {
  const segs = [];
  let moves = 0, closed = false, cx = 0, cy = 0, sx = 0, sy = 0;
  for (let i = 0; i < path.length;) {
    const op = path[i++];
    if (op === MOVE) {
      if (++moves > 1) return null;
      cx = sx = path[i++]; cy = sy = path[i++];
    } else if (op === LINE) {
      const x = path[i++], y = path[i++];
      segs.push({ curve: false, a: [cx, cy], b: [x, y] }); cx = x; cy = y;
    } else if (op === CURVE || op === QUAD) {
      i += op === CURVE ? 4 : 2;
      const x = path[i++], y = path[i++];
      segs.push({ curve: true, a: [cx, cy], b: [x, y] }); cx = x; cy = y;
    } else if (op === CLOSE) {
      closed = true;
      if (cx !== sx || cy !== sy) segs.push({ curve: false, a: [cx, cy], b: [sx, sy] });
      cx = sx; cy = sy;
    } else return null;
  }
  if (moves !== 1 || segs.length < 4 || segs.filter(s => s.curve).length > 8) return null;
  if (!closed && Math.hypot(cx - sx, cy - sy) > 0.01) return null;
  const pts = glyphPoints(path, m)?.map(toPage);
  if (!pts?.length) return null;
  const x0 = Math.min(...pts.map(p => p[0])), x1 = Math.max(...pts.map(p => p[0]));
  const y0 = Math.min(...pts.map(p => p[1])), y1 = Math.max(...pts.map(p => p[1]));
  const eps = 30, near = (v, e) => Math.abs(v - e) <= eps;
  const half = Math.min(x1 - x0, y1 - y0) / 2 + eps;
  let radius = 0;
  for (const s of segs) {
    const a = toPage(apply(m, ...s.a)), b = toPage(apply(m, ...s.b));
    if (!s.curve) {
      if (near(a[1], b[1]) && (near(a[1], y0) || near(a[1], y1))) continue;   // 위·아래 변
      if (near(a[0], b[0]) && (near(a[0], x0) || near(a[0], x1))) continue;   // 왼·오른 변
      if (near(a[0], b[0]) && near(a[1], b[1])) continue;                     // 길이 0
      return null;
    }
    // 모서리 곡선: 두 끝이 한 모서리 가까이(반지름 안)
    const corner = [near(a[0], x0) || Math.abs(a[0] - x0) < half ? x0 : x1, Math.abs(a[1] - y0) < half ? y0 : y1];
    const r = Math.max(Math.abs(a[0] - corner[0]), Math.abs(a[1] - corner[1]), Math.abs(b[0] - corner[0]), Math.abs(b[1] - corner[1]));
    if (r > half) return null;
    radius = Math.max(radius, r);
  }
  return { x0, y0, x1, y1, radius };
}

// 한 번 이어진 열린 경로가 축에 나란한 직선뿐이면 연결선이다(꺾인 선 포함, 8마디까지). 마디마다 쪽 HU {x0,y0,x1,y1}
// (가로는 y0 = y1, 세로는 x0 = x1, 작은 값이 앞). 닫힌 경로(상자)·곡선·사선·3 pt 보다 짧은 마디가 있으면 null.
function ruleOf(path, m, toPage) {
  const segs = [];
  let moves = 0, cx = 0, cy = 0;
  for (let i = 0; i < path.length;) {
    const op = path[i++];
    if (op === MOVE) {
      if (++moves > 1) return null;
      cx = path[i++]; cy = path[i++];
    } else if (op === LINE) {
      const x = path[i++], y = path[i++];
      const a = toPage(apply(m, cx, cy)), b = toPage(apply(m, x, y));
      cx = x; cy = y;
      if (a[0] === b[0] && a[1] === b[1]) continue;
      const flat = Math.abs(a[1] - b[1]) <= 30, upright = Math.abs(a[0] - b[0]) <= 30;
      if (flat === upright) return null;
      const seg = flat
        ? { x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y0: Math.round((a[1] + b[1]) / 2) }
        : { y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]), x0: Math.round((a[0] + b[0]) / 2) };
      if (flat) seg.y1 = seg.y0; else seg.x1 = seg.x0;
      if (Math.max(seg.x1 - seg.x0, seg.y1 - seg.y0) < 300) return null;
      segs.push(seg);
    } else return null;
  }
  if (moves !== 1 || !segs.length || segs.length > 8) return null;
  return { segs, x0: Math.min(...segs.map(s => s.x0)), y0: Math.min(...segs.map(s => s.y0)),
    x1: Math.max(...segs.map(s => s.x1)), y1: Math.max(...segs.map(s => s.y1)) };
}

function glyphPoints(path, m) {
  const pts = [];
  let cx = 0, cy = 0;
  const push = (x, y) => pts.push(apply(m, x, y));
  for (let i = 0; i < path.length;) {
    const op = path[i++];
    if (op === MOVE || op === LINE) { cx = path[i++]; cy = path[i++]; push(cx, cy); continue; }
    if (op === CLOSE) continue;
    let c1x, c1y, c2x, c2y;
    if (op === CURVE) { c1x = path[i++]; c1y = path[i++]; c2x = path[i++]; c2y = path[i++]; }
    else if (op === QUAD) {
      const qx = path[i++], qy = path[i++];
      c1x = cx + 2 / 3 * (qx - cx); c1y = cy + 2 / 3 * (qy - cy);
      const ex = path[i], ey = path[i + 1];
      c2x = ex + 2 / 3 * (qx - ex); c2y = ey + 2 / 3 * (qy - ey);
    } else return null;
    const ex = path[i++], ey = path[i++];
    // 장치 좌표에서 극값을 구한다(돌린 글자도 정확히).
    const P = [[cx, cy], [c1x, c1y], [c2x, c2y], [ex, ey]].map(([x, y]) => apply(m, x, y));
    const ts = [];
    curveExtrema(P[0][0], P[1][0], P[2][0], P[3][0], ts);
    curveExtrema(P[0][1], P[1][1], P[2][1], P[3][1], ts);
    for (const t of ts) {
      if (t > 0 && t < 1) pts.push([cubicAt(P[0][0], P[1][0], P[2][0], P[3][0], t), cubicAt(P[0][1], P[1][1], P[2][1], P[3][1], t)]);
    }
    pts.push(P[3]);
    cx = ex; cy = ey;
  }
  return pts;
}

/**
 * 쪽의 글자마다 { text, ink:{x0,y0,x1,y1}, origin:[x,y], dir:[dx,dy] } (쪽 HU, 위가 0).
 * 윤곽을 못 얻는 글자(Type3·글꼴 파일 없음)는 ink 가 null 이다.
 */
export function pdfInk(bytes) {
  // pdf.js 는 받은 버퍼를 떼어 가므로(detach) 같은 PDF 를 읽는 pdfWitness 와 버퍼를 나누지 않게 처음에 복사한다.
  const data = bytes ? new Uint8Array(bytes).slice() : null;
  let document, OPS;
  const pages = new Map();
  const walk = index => {
    if (!pages.has(index)) pages.set(index, read(index));
    return pages.get(index);
  };
  const empty = { glyphs: [], boxes: [], rules: [] };
  async function read(index) {
      if (!data) return empty;
      const { getDocumentProxy, getResolvedPDFJS } = await import('unpdf');
      OPS ??= (await getResolvedPDFJS()).OPS;
      document ??= await getDocumentProxy(data, {
        isEvalSupported: false, useSystemFonts: false, disableFontFace: true, fontExtraProperties: true, verbosity: 0,
      });
      const pg = await document.getPage(index + 1);
      try {
        if (pg.rotate || pg.userUnit !== 1) return empty;
        const list = await pg.getOperatorList();
        const [vx0, , , vy1] = pg.view;
        const toPage = ([x, y]) => [Math.round((x - vx0) * 100), Math.round((vy1 - y) * 100)];
        const out = [], boxes = [], rules = [];
        let order = 0;     // 그린 차례(상자·연결선 함께) — 나중에 그린 상자가 그 아래 선을 가린다
        let ctm = ID.slice();
        let st = { font: null, size: 0, fontMatrix: [0.001, 0, 0, 0.001, 0, 0], dir: 1, h: 1, cs: 0, ws: 0, rise: 0, leading: 0,
          tm: ID.slice(), x: 0, y: 0, lx: 0, ly: 0, fill: '#000000', stroke: '#000000', lw: 1, fa: 1, sa: 1 };
        const color = v => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : null);
        const FILLS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
        const STROKES = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
        const stack = [];
        const pathOf = (font, ch) => {
          const key = `${font.loadedName}_path_${ch}`;
          try { return pg.commonObjs.has(key) ? pg.commonObjs.get(key)?.path : null; } catch { return null; }
        };
        const show = glyphs => {
          const font = st.font;
          if (!font || !st.size || font.isType3Font || font.vertical) return;
          const d = st.h * st.dir, h = st.size * st.fontMatrix[0];
          const base = mul(mul(ctm, st.tm), [1, 0, 0, 1, st.x, st.y + st.rise]);
          let w = 0;
          for (const g of glyphs) {
            if (typeof g === 'number') { w += -1 * g * st.size / 1000; continue; }
            // 글자 공간: X = d·(w + gx·크기), Y = gy·크기 (pdf.js showText·paintChar 와 같은 셈)
            const m = mul(base, [d * st.size, 0, 0, st.dir * st.size, d * w, 0]);
            const path = g.isInFont || font.missingFile ? pathOf(font, g.fontChar) : null;
            let ink = null;
            if (path?.length) {
              const pts = glyphPoints(path, m);
              if (pts?.length) {
                const ps = pts.map(toPage);
                ink = { x0: Math.min(...ps.map(p => p[0])), y0: Math.min(...ps.map(p => p[1])),
                  x1: Math.max(...ps.map(p => p[0])), y1: Math.max(...ps.map(p => p[1])) };
              }
            }
            const o = apply(m, 0, 0), e = apply(m, 1, 0);
            out.push({ text: g.unicode || '', ink, origin: toPage(o), dir: [e[0] - o[0], -(e[1] - o[1])] });
            const spacing = (g.isSpace ? st.ws : 0) + st.cs;
            w += g.width * h + spacing * st.dir;
          }
          st.x += w * d;
        };
        const { fnArray, argsArray } = list;
        for (let i = 0; i < fnArray.length; i++) {
          const fn = fnArray[i], a = argsArray[i];
          switch (fn) {
            case OPS.save: stack.push({ ctm: ctm.slice(), st: { ...st, tm: st.tm.slice() } }); break;
            case OPS.restore: { const s = stack.pop(); if (s) { ctm = s.ctm; st = s.st; } break; }
            case OPS.transform: ctm = mul(ctm, a.length === 6 ? a : a[0]); break;
            case OPS.paintFormXObjectBegin:
              stack.push({ ctm: ctm.slice(), st: { ...st, tm: st.tm.slice() } });
              if (Array.isArray(a[0]) && a[0].length === 6) ctm = mul(ctm, a[0]);
              break;
            case OPS.paintFormXObjectEnd: { const s = stack.pop(); if (s) { ctm = s.ctm; st = s.st; } break; }
            case OPS.beginGroup:
              stack.push({ ctm: ctm.slice(), st: { ...st, tm: st.tm.slice() } });
              if (Array.isArray(a[0]?.matrix)) ctm = mul(ctm, a[0].matrix);
              break;
            case OPS.endGroup: { const s = stack.pop(); if (s) { ctm = s.ctm; st = s.st; } break; }
            case OPS.beginText: st.tm = ID.slice(); st.x = st.y = st.lx = st.ly = 0; break;
            case OPS.setFont: {
              let font = null;
              try { font = pg.commonObjs.get(a[0]); } catch { font = null; }
              let size = a[1];
              st.dir = size < 0 ? -1 : 1;
              st.font = font; st.size = Math.abs(size); st.fontMatrix = font?.fontMatrix || [0.001, 0, 0, 0.001, 0, 0];
              break;
            }
            case OPS.setTextMatrix: st.tm = (a.length === 6 ? a : a[0]).slice(); st.x = st.y = st.lx = st.ly = 0; break;
            case OPS.moveText: st.x = st.lx += a[0]; st.y = st.ly += a[1]; break;
            case OPS.setLeadingMoveText: st.leading = a[1]; st.x = st.lx += a[0]; st.y = st.ly += a[1]; break;
            case OPS.nextLine: st.x = st.lx += 0; st.y = st.ly += st.leading; break;
            case OPS.setLeading: st.leading = -a[0]; break;
            case OPS.setCharSpacing: st.cs = a[0]; break;
            case OPS.setWordSpacing: st.ws = a[0]; break;
            case OPS.setHScale: st.h = a[0] / 100; break;
            case OPS.setTextRise: st.rise = a[0]; break;
            case OPS.showText: case OPS.showSpacedText: show(a[0]); break;
            case OPS.setFillRGBColor: st.fill = color(a[0]); break;
            case OPS.setStrokeRGBColor: st.stroke = color(a[0]); break;
            case OPS.setFillColorN: st.fill = null; break;         // 무늬·음영 채우기 — 한 가지 색이 아니다
            case OPS.setStrokeColorN: st.stroke = null; break;
            case OPS.setLineWidth: st.lw = a[0]; break;
            case OPS.setGState:
              for (const [k, v] of a[0] || []) {
                if (k === 'ca') st.fa = v;
                else if (k === 'CA') st.sa = v;
                else if (k === 'LW') st.lw = v;
              }
              break;
            case OPS.constructPath: {
              const [paint, paths] = a, fill = FILLS.has(paint), stroke = STROKES.has(paint);
              const path = paths?.[0];
              if ((!fill && !stroke) || !path?.length || paths.length !== 1) break;
              const box = boxOf(path, ctm, toPage);
              const scale = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
              if (!box) {
                const rule = stroke && !fill && st.stroke ? ruleOf(path, ctm, toPage) : null;
                if (rule) rules.push({ ...rule, stroke: st.stroke, width: Math.round(st.lw * scale * 100), opaque: st.sa >= 1, order: order++ });
                break;
              }
              if (box.x1 - box.x0 < 500 || box.y1 - box.y0 < 500) break;
              boxes.push({ ...box, fill: fill ? st.fill : null, stroke: stroke ? st.stroke : null,
                width: stroke ? Math.round(st.lw * scale * 100) : 0, opaque: (!fill || st.fa >= 1) && (!stroke || st.sa >= 1), order: order++ });
              break;
            }
            default: break;
          }
        }
        return { glyphs: out, boxes, rules };
      } finally { pg.cleanup(); }
  }
  return {
    async glyphs(index) { return (await walk(index)).glyphs; },
    /** 쪽의 상자마다 { x0,y0,x1,y1, radius, fill, stroke, width, opaque } (HU, 위가 0, 그린 차례) */
    async boxes(index) { return (await walk(index)).boxes; },
    /** 쪽의 연결선마다 { segs:[{x0,y0,x1,y1}], x0,y0,x1,y1, stroke, width, opaque, order } (HU, 그린 차례는 boxes 와 같은 셈) */
    async rules(index) { return (await walk(index)).rules; },
    async close() { await document?.loadingTask?.destroy(); },
  };
}
