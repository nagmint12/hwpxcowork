// [hwpx-cowork] 2026-12-18 고침 AD-글자윤곽: PDF 가 글자를 글자가 아니라 '채운 윤곽 경로'로 그린 것(cairo 1.15 — 시험 문서: 숫자·영문·문장부호 188자 넘게)을
// 글자로 되살린다. 예전에는 그 경로가 떠 있는 그림·다각형이 되어 '2026년 12월 14일' 이 '년 월 일' 로 나오고 줄이 바뀌어 쪽이 하나 늘었다.
// PDF 에 있는 것만 쓴다: 경로의 모양·크기·자리, 같은 줄 글자(기준선·크기·글꼴·굵기·색). 모양 견줌은 공개 글꼴(나눔명조·나눔고딕, OFL)로 만든
// 격자표(glyphrefs.js — 생성기 gen-pdf-glyph-refs.mjs)와 한다. 견줌이 모호하면 되살리지 않는다(경로 그대로 — 예전 결과).
// 글자로 보는 경로(모두 만족):
//   1) 채우기만(선 없음·무늬 없음·불투명), 닫힌 윤곽, 축에 나란한 사각형 하나가 아님(선·칸·밑줄)
//   2) 같은 줄 글자(기준선 ±)의 글자 상자 안: 위 끝 ≥ 기준선 − 1.1em, 아래 끝 ≤ 기준선 + 0.45em, 크기 ≤ 1.3em(폭)·1.4em(높이)
//   3) 그 줄의 글자나 이미 글자로 본 윤곽에서 가로로 2.5em 안(사슬로 이어짐)
//   4) 견줌표와 모양(격자 상관)·자리(기준선에서 위·아래 끝, 폭 — em)가 맞고(점수 ≥ 0.55) 다른 글자보다 뚜렷이 낫다(차 ≥ 0.06)
//   5) 단순 도형(삼각·사각·원 꼴)은 앞뒤 0.35em 안에 글자가 붙어 있을 때만(낱말 안) — 글머리표로 그린 도형은 도형으로 둔다
import { GLYPH_REFS, GLYPH_GRID } from './glyphrefs.js';
import { shapeOf, shapeSim, strokeOf } from './docfonts.js';   // [hwpx-cowork] 2026-12-18 고침 AF-첨자: 문서 안에서 이미 읽은 윤곽 글자와 모양 견줌

export const GRID = 10;
const R = GRID * 4;

// 윤곽(다각형 목록, y 위로 +) → 격자 농도 + 구멍 수 + 덩이 수 + 상자. 가로·세로를 따로 격자에 채운다(가로세로 비·자리는 상자로 따로 견준다 —
// 글꼴마다 다른 비례에 덜 흔들리게). 너무 가는 쪽(긴 변의 1/4 아래)은 그 변 가운데만 채운다('l'·'-'·'.' 의 꼴이 부풀지 않게)
export function glyphFeature(polys, even = false) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of polys) for (const [x, y] of p) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (!(x1 > x0) || !(y1 > y0)) return null;
  const w = x1 - x0, h = y1 - y0, side = Math.max(w, h) / 4, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const bw = Math.max(w, side), bh = Math.max(h, side);
  const box = { x0: cx - bw / 2, x1: cx + bw / 2, y0: cy - bh / 2, y1: cy + bh / 2 };
  const bm = raster(polys, box, R, even), grid = new Array(GRID * GRID).fill(0);
  for (let r = 0; r < R; r++) for (let c = 0; c < R; c++) if (bm[r * R + c]) grid[(r >> 2) * GRID + (c >> 2)]++;
  // 구멍·덩이: 윤곽으로 센 것과 칠한 그림으로 센 것(한 윤곽에 구멍을 틈으로 이어 그린 글꼴 — 'R' 이 윤곽 하나)을 함께 본다
  // 구멍 수는 [가장 적게, 가장 많이]: 그대로 센 것 ~ 한 칸 넓혀 센 것(팔라티노 꼴 'R'·'P' 처럼 고리가 줄기에 닿지 않는 글꼴 — 고리 틈이 4칸(격자 40칸 중) 안이면 닫힌 것으로도 본다)
  const h0 = Math.max(holesOf(polys), rasterHoles(bm, R)), h1 = Math.max(h0, rasterHoles(dilate(dilate(bm, R), R), R));
  const holes = [h0, h1];
  return { grid, holes, parts: rasterParts(bm, R), box: { x0, y0, x1, y1 } };
}
// 칠한 그림의 구멍 = 가장자리에 닿지 않는 빈 칸 덩이(4방향)
function rasterHoles(bm, N) {
  const seen = new Uint8Array(N * N); let n = 0;
  for (let s = 0; s < N * N; s++) {
    if (bm[s] || seen[s]) continue;
    let edge = false, size = 0; const st = [s]; seen[s] = 1;
    while (st.length) {
      const i = st.pop(), r = (i / N) | 0, c = i % N; size++;
      if (!r || !c || r === N - 1 || c === N - 1) edge = true;
      for (const j of [r ? i - N : -1, r < N - 1 ? i + N : -1, c ? i - 1 : -1, c < N - 1 ? i + 1 : -1]) if (j >= 0 && !bm[j] && !seen[j]) { seen[j] = 1; st.push(j); }
    }
    if (!edge && size >= 2) n++;
  }
  return n;
}
// 덩이 = 칠한 칸의 8방향 덩이(한 칸 넓혀 가는 획의 끊김을 잇는다)
function rasterParts(bm, N) {
  const fat = new Uint8Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (bm[r * N + c]) for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const rr = r + dr, cc = c + dc; if (rr >= 0 && cc >= 0 && rr < N && cc < N) fat[rr * N + cc] = 1; }
  const seen = new Uint8Array(N * N); let n = 0;
  for (let s = 0; s < N * N; s++) {
    if (!fat[s] || seen[s]) continue;
    n++; const st = [s]; seen[s] = 1;
    while (st.length) {
      const i = st.pop(), r = (i / N) | 0, c = i % N;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const rr = r + dr, cc = c + dc, j = rr * N + cc; if (rr >= 0 && cc >= 0 && rr < N && cc < N && fat[j] && !seen[j]) { seen[j] = 1; st.push(j); } }
    }
  }
  return n;
}
// 견줄 때는 격자를 3×3 로 흐리게 한다(굵기·조금 어긋난 자리에 덜 흔들리게)
function blur(g) {
  const out = new Array(GRID * GRID).fill(0);
  for (let r = 0; r < GRID; r++) for (let c = 0; c < GRID; c++) {
    let s = 0;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr < 0 || cc < 0 || rr >= GRID || cc >= GRID) continue;
      s += g[rr * GRID + cc] * (dr ? 1 : 2) * (dc ? 1 : 2);
    }
    out[r * GRID + c] = s;
  }
  return out;
}

function raster(polys, box, N, even) {
  const out = new Uint8Array(N * N), edges = [];
  for (const p of polys) for (let i = 0; i < p.length; i++) edges.push([p[i], p[(i + 1) % p.length]]);
  const h = box.y1 - box.y0, w = box.x1 - box.x0;
  for (let r = 0; r < N; r++) {
    const y = box.y1 - (r + 0.5) * h / N, xs = [];
    for (const [a, b] of edges) {
      if ((a[1] <= y) === (b[1] <= y)) continue;
      xs.push([a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]), b[1] > a[1] ? 1 : -1]);
    }
    xs.sort((m, n) => m[0] - n[0]);
    let wind = 0;
    for (let i = 0; i < xs.length - 1; i++) {
      wind = even ? wind ^ 1 : wind + xs[i][1];
      if (!wind) continue;
      const c0 = Math.max(0, Math.ceil((xs[i][0] - box.x0) * N / w - 0.5)), c1 = Math.min(N - 1, Math.floor((xs[i + 1][0] - box.x0) * N / w - 0.5));
      for (let c = c0; c <= c1; c++) out[r * N + c] = 1;
    }
  }
  return out;
}
const inside = (pt, poly) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
};
// 구멍 = 다른 윤곽 홀수 개 안에 든 윤곽(감김 방향과 무관 — 짝홀 채움에도 맞다)
function holesOf(polys) {
  let n = 0;
  for (const p of polys) { let d = 0; for (const q of polys) if (q !== p && inside(p[0], q)) d++; if (d % 2) n++; }
  return n;
}

// 쪽 경로의 줄기(선분·3차 곡선, 쪽 HU y 아래로) → 다각형
export function pathPolys(path) {
  const out = [];
  for (const s of path.subs) {
    const pts = [s.segs[0].a];
    for (const g of s.segs) {
      if (g.t === 'C') for (let k = 1; k <= 6; k++) {
        const t = k / 6, u = 1 - t;
        pts.push([u * u * u * g.a[0] + 3 * u * u * t * g.c1[0] + 3 * u * t * t * g.c2[0] + t * t * t * g.b[0], u * u * u * g.a[1] + 3 * u * u * t * g.c1[1] + 3 * u * t * t * g.c2[1] + t * t * t * g.b[1]]);
      } else pts.push(g.b);
    }
    if (pts.length > 2) out.push(pts);
  }
  return out;
}

const corr = (a, b) => {
  const n = a.length; let sa = 0, sb = 0;
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; }
  const ma = sa / n, mb = sb / n; let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da && db ? num / Math.sqrt(da * db) : (!da && !db ? 1 : 0);
};
let REFS = null;
function refs() {
  if (REFS) return REFS;
  REFS = GLYPH_GRID === GRID ? GLYPH_REFS.map(([ch, font, holes, x0, y0, x1, y1, adv, g, parts]) => ({ ch, font, holes, parts, x0: x0 / 1000, y0: y0 / 1000, x1: x1 / 1000, y1: y1 / 1000, adv: adv / 1000, grid: blur(Array.from(g, v => parseInt(v, 36))) })) : [];
  return REFS;
}

/** 윤곽 하나(em, 기준선 y=0 위로 +)의 견줌: [{ch, score, ref}] 점수 차례(글자마다 가장 좋은 것) */
// 자리 차이는 글꼴마다 다른 몫(0.05em)을 빼고 센다
const soft = v => Math.max(0, Math.abs(v) - 0.05);
export function matchGlyph(ft) {
  const best = new Map();
  const w = ft.box.x1 - ft.box.x0, t = ft.box.y1, b = ft.box.y0, g = blur(ft.grid);
  for (const r of refs()) {
    const sh = corr(g, r.grid);
    const geo = 2 * (soft(t - r.y1) + soft(b - r.y0)) + soft(w - (r.x1 - r.x0));
    const s = sh - geo - (ft.holes[1] < r.holes[0] || ft.holes[0] > r.holes[1] ? 0.3 : 0) - (ft.parts !== r.parts ? 0.3 : 0);
    const o = best.get(r.ch);
    if (!o || s > o.score) best.set(r.ch, { ch: r.ch, score: s, ref: r, sh, geo, topo: s + geo - sh });
  }
  const list = [...best.values()];
  // 모양이 뚜렷한 글자(모양 상관 0.95 넘고 다른 글자 모두 0.15 넘게 낮음 — '<'·'>')는 자리 차이를 1/4 만 센다: 견줌 글꼴(한글 글꼴)의 '<' 는 전각 비례라
  // 자리가 영문 글꼴과 크게 다르다. 모양이 같고 자리만 다른 글자('.'·'·', ','·''', '-'·'_')는 모양 상관이 같아 이 길로 가지 않는다.
  const bySh = [...list].sort((p, q) => q.sh - p.sh);
  if (bySh[0] && bySh[0].sh >= 0.95 && (!bySh[1] || bySh[1].sh < bySh[0].sh - 0.15)) {
    const u = bySh[0];
    u.score = Math.max(u.score, u.sh - u.geo / 4 + u.topo);
  }
  return list.sort((p, q) => q.score - p.score);
}
// 숫자·영문 꼴이 같은 짝(서체마다 'l'·'1'·'I', 'O'·'0', 'S'·'5' 가 거의 같다) — 둘레 글자로 가른다
const DIGIT = /^[0-9]$/, LATIN = /^[A-Za-z]$/;

// 단순 도형: 직선만으로 된 4변 이하 한 줄기(삼각·사각·마름모) 또는 곡선만으로 된 원·타원 꼴(한두 줄기, 가로세로 비 0.8~1.25)
function simpleShape(path) {
  const subs = path.subs;
  if (subs.length === 1 && subs[0].segs.every(g => g.t === 'L') && subs[0].segs.length <= 4) return true;
  const w = path.box.x1 - path.box.x0, h = path.box.y1 - path.box.y0;
  if (subs.length <= 2 && subs.every(s => s.segs.every(g => g.t === 'C')) && w > 0 && h > 0 && w / h > 0.8 && w / h < 1.25) return true;
  return false;
}
const axisRect = path => path.subs.length === 1 && path.subs[0].segs.length <= 5 && path.subs[0].segs.every(g => g.t === 'L' && (Math.abs(g.a[0] - g.b[0]) < 2 || Math.abs(g.a[1] - g.b[1]) < 2));

/**
 * 장면의 윤곽 글자 경로를 글자로 바꾼다(scene.chars 에 넣고 scene.paths 에서 뺀다). 돌려줌 { found, made, left }
 */
export function recoverOutlineText(scene, { debug = false, outlineDoc = false, memo = null, pics: picsOn = true } = {}) {   // pics:false = 읽지 못한 윤곽을 그림 글자로 바꾸지 않는다(2026-12-21 — OCR 을 고른 변환은 그 윤곽을 ocrrows.js 가 읽는다)
  const stat = { found: 0, made: 0, left: 0 };
  if (!refs().length || !scene.paths.length) return stat;
  const text = scene.chars.filter(c => c.size >= 150 && !c.vertical && Math.abs(c.dir?.[1] || 0) < 0.01 && (c.dir?.[0] ?? 1) > 0);
  if (!text.length) return stat;
  const cands = [], motif = wallColors(scene, text);
  for (const p of scene.paths) {
    if (motif.has(p.fill)) continue;                                      // 바탕 무늬
    if (!p.fill || p.stroke || p.pattern || (p.alpha ?? 1) < 0.99 || !p.subs?.length) continue;
    const w = p.box.x1 - p.box.x0, h = p.box.y1 - p.box.y0;
    if ((w > 3000 && !(p.hair && w <= 20000)) || h > 3000 || (w < 30 && h < 30)) continue;   // hair: 실선으로 칠한 낱말(strips.js) — 폭은 여러 글자
    if (p.subs.some(s => !s.closed && Math.hypot(s.segs[0].a[0] - s.segs.at(-1).b[0], s.segs[0].a[1] - s.segs.at(-1).b[1]) > 5)) continue;
    if (axisRect(p)) continue;
    cands.push({ p, box: p.box, row: null });
  }
  if (!cands.length) return stat;
  // 줄 자리: 글자 상자 안에 드는 글자 중 가로로 가장 가까운 것(빈칸 아닌 글자 먼저)
  const fits = (b, y, S, hair) => b.y0 >= y - 1.1 * S && b.y1 <= y + 0.45 * S && (hair || b.x1 - b.x0 <= 1.3 * S) && b.y1 - b.y0 <= 1.4 * S;
  const hdist = (b, x0, x1) => Math.max(0, x0 - b.x1, b.x0 - x1);
  for (const k of cands) {
    let best = null;
    for (const c of text) {
      if (!fits(k.box, c.y, c.size, k.p.hair)) continue;
      const d = hdist(k.box, c.x, c.x + Math.max(c.w, 0)) / c.size;
      if (d > 2.5) continue;
      const key = d + (c.space ? 0.5 : 0) + Math.abs(k.box.y1 - c.y) / c.size * 0.1;
      if (!best || key < best.key) best = { key, c };
    }
    if (best) k.row = { y: best.c.y, S: best.c.size, tpl: best.c };
  }
  // 사슬: 줄을 얻은 윤곽 옆(2.5em 안)의 윤곽은 같은 줄
  for (let more = true; more;) {
    more = false;
    for (const k of cands) {
      if (k.row) continue;
      for (const o of cands) {
        if (!o.row || !fits(k.box, o.row.y, o.row.S, k.p.hair) || hdist(k.box, o.box.x0, o.box.x1) > 2.5 * o.row.S) continue;
        k.row = o.row; more = true; break;
      }
    }
  }
  // [hwpx-cowork] 2026-12-30 글자가 하나도 없는 줄의 실선 낱말: 이 쪽의 다른 실선 낱말이 얻은 줄에서 글자 크기와 기준선 자리를 빌린다(높이가 비슷한 것끼리 한 줄)
  const hairs = cands.filter(k => k.p.hair), known = hairs.filter(k => k.row);
  if (known.length) for (const k of hairs) {
    if (k.row) continue;
    const mate = hairs.find(o => o.row && o.row.own && Math.min(o.box.y1, k.box.y1) - Math.max(o.box.y0, k.box.y0) > 0.5 * (k.box.y1 - k.box.y0));
    if (mate) { k.row = mate.row; continue; }
    const near = known.reduce((a, b) => (Math.abs(b.box.y0 - k.box.y0) < Math.abs(a.box.y0 - k.box.y0) ? b : a));
    k.row = { y: k.box.y1 + (near.row.y - near.box.y1), S: near.row.S, tpl: near.row.tpl, own: 1 };
  }
  // [hwpx-cowork] 2026-12-18 고침 AD-글자그림: 글자 없이 윤곽 글자만 늘어선 줄(시험 문서 6쪽 굵은 제목 '이의신청서' — 한글 윤곽은 읽지 못한다)도
  //   글 흐름에 든 그림 줄로 둔다. 윤곽 글자를 이미 되살린 문서(outlineDoc)에서만, 곡선 든 비슷한 크기(높이 ±15%, 위아래 끝 ±10%) 윤곽이 셋 넘게
  //   0.5em 안 간격으로 이어질 때만. 글자 크기 = 가장 큰 높이(한글 글자 높이 ≈ 글자 크기), 기준선 = 아래 끝, 글꼴·색 = 쪽에서 가장 흔한 글자 꼴.
  if (outlineDoc) {
    const lone = cands.filter(k => !k.row && !simpleShape(k.p) && k.p.subs.some(s => s.segs.some(g => g.t === 'C')) && k.box.y1 - k.box.y0 >= 500).sort((a, b) => a.box.x0 - b.box.x0);
    const used = new Set();
    for (const k of lone) {
      if (used.has(k)) continue;
      const h = k.box.y1 - k.box.y0, run = [k];
      for (const o of lone) {
        if (used.has(o) || run.includes(o)) continue;
        const last = run.at(-1), oh = o.box.y1 - o.box.y0;
        if (Math.abs(oh - h) <= 0.15 * h && Math.abs(o.box.y0 - k.box.y0) <= 0.1 * h && Math.abs(o.box.y1 - k.box.y1) <= 0.1 * h && o.box.x0 >= last.box.x1 - 0.1 * h && o.box.x0 - last.box.x1 <= 0.5 * h) run.push(o);
      }
      if (run.length < 3) continue;
      const S = Math.max(...run.map(o => o.box.y1 - o.box.y0)), y = Math.max(...run.map(o => o.box.y1));
      const tpl = text.filter(c => !c.space)[0] || text[0];
      const row = { y, S, tpl: { ...tpl, size: S, hscale: 100, bold: 0, sw: 0 }, lone: true };
      for (const o of run) { used.add(o); o.row = row; o.tpl = row.tpl; }
    }
  }
  // 굵기·글꼴은 같은 줄의 빈칸 아닌 글자에서(가장 가까운 것)
  // [hwpx-cowork] 2026-12-18 고침 AF-윤곽굵기: 글자(한글·영문·숫자)를 기호보다 앞세운다 — '※ 12.24.' 의 숫자가 '※'(함초롬바탕 — 휴먼명조에 없는 기호)의 글꼴을 받았다.
  //   3em 안에 글자가 없을 때만 기호에서. 끄기: PDF2_OUTLINE_WORDSTYLE=0
  const WORD = /[가-힣A-Za-z0-9]/, wordFirst = process.env.PDF2_OUTLINE_WORDSTYLE !== '0';
  const styleOf = k => {
    let best = null, word = null;
    for (const c of text) {
      if (c.space || !c.c.trim() || Math.abs(c.y - k.row.y) > 0.15 * k.row.S) continue;
      const d = hdist(k.box, c.x, c.x + Math.max(c.w, 0));
      if (!best || d < best.d) best = { d, c };
      if (wordFirst && WORD.test(c.c) && d <= 3 * k.row.S && (!word || d < word.d)) word = { d, c };
    }
    return word ? word.c : best ? best.c : k.row.tpl;
  };
  const made = [];
  for (const k of cands) {
    if (!k.row) continue;
    if (k.row.lone) { stat.found++; continue; }   // 글자 없는 줄의 윤곽(한글 제목)은 영문 견줌표와 견주지 않는다 — 그림으로
    stat.found++;
    if (k.p.hair) { k.tpl = styleOf(k); continue; }   // 실선 낱말은 한 글자 견줌표와 견주지 않는다('ㅣ' 가 'l' 이 된다) — 글줄 안의 그림으로
    const { y, S } = k.row, tpl = styleOf(k), hs = (tpl.hscale || 100) / 100;
    // [hwpx-cowork] 2026-12-28 위·아래로 선 세모(증감 표시 ▲▼): 글꼴 견줌에 넘기면 'Y' 로 읽혔다(카드뉴스 4쪽 '▼0.01' → 'Y0.01'). 글에 붙은 것만 그 기호 글자로(아래 단순 도형 규칙), 아니면 도형 그대로
    const tri = triangleOf(k.p);
    if (tri) { k.tpl = tpl; k.hs = hs; if (k.box.y1 - k.box.y0 >= 0.3 * S && k.box.x1 - k.box.x0 <= 1.1 * S) { k.ch = tri; k.self = { size: (k.box.x1 - k.box.x0) / hs, y, lb: 0, adv: k.box.x1 - k.box.x0 }; } continue; }
    const polys = pathPolys(k.p).map(pts => pts.map(([x, yy]) => [(x - k.box.x0) / (S * hs), (y - yy) / S]));
    const ft = glyphFeature(polys, !!k.p.even);
    if (!ft) continue;
    const m = matchGlyph(ft);
    k.m = m; k.tpl = tpl; k.hs = hs;
    const top = m[0], second = m[1];
    if (debug) k.dbg = m.slice(0, 3).map(o => `${o.ch}:${o.score.toFixed(2)}(${o.sh.toFixed(2)}/${o.geo.toFixed(2)})`).join(' ');
    if (!top || top.score < 0.55) continue;
    if (second && top.score - second.score < 0.06) {
      // 숫자·영문 짝만 둘레로 가른다(아래). 그 밖의 모호함은 되살리지 않는다
      const pair = m.filter(o => o.score >= top.score - 0.06 && o.score >= 0.55);
      const d = pair.find(o => DIGIT.test(o.ch)), l = pair.find(o => LATIN.test(o.ch));
      if (d && l && pair.length <= 3) k.alt = { d: d.ch, l: l.ch };
      continue;
    }
    k.ch = top.ch;
  }
  const sameRow = (a, b) => Math.abs(a.row.y - b.row.y) <= 0.15 * Math.min(a.row.S, b.row.S);
  // 숫자·영문 짝: 바로 옆(0.6em 안) 글자가 숫자면 숫자, 영문이면 영문, 한글이면 숫자(한글에 붙은 'l'·'I'·'O' 보다 숫자가 흔하다 — '붙임1')
  for (let round = 0; round < 4; round++) {
    let changed = false;
    for (const k of cands) {
      if (!k.alt || k.ch) continue;
      const S = k.row.S, nb = [];
      for (const c of text) if (!c.space && Math.abs(c.y - k.row.y) <= 0.15 * S && hdist(k.box, c.x, c.x + Math.max(c.w, 0)) <= 0.6 * S) nb.push(c.c);
      for (const o of cands) if (o !== k && o.ch && sameRow(o, k) && hdist(k.box, o.box.x0, o.box.x1) <= 0.6 * S) nb.push(o.ch);
      const pick = nb.some(c => DIGIT.test(c)) ? k.alt.d : nb.some(c => LATIN.test(c)) ? k.alt.l : nb.some(c => /[가-힣]/.test(c)) ? k.alt.d : null;
      if (pick) { k.ch = pick; changed = true; }
    }
    if (!changed) break;
  }
  // [hwpx-cowork] 2026-12-18 고침 AF-첨자: 견줌표로 읽지 못한 윤곽(2쪽 위첨자 '*' — 줄 글자 크기의 절반 남짓이라 자리 점수가 크게 깎였다)을 이 문서에서
  //   이미 글자로 읽은 윤곽(이 쪽·앞 쪽들 — memo)과 상자에 맞춘 모양으로 견준다. 닮음 0.8 넘고 다른 글자보다 0.1 넘게 나을 때만 그 글자로 —
  //   크기 = 읽은 글자의 줄 크기 × 높이 비, 기준선·왼쪽 곁·진행도 그 비로(작고 높이 뜬 글자는 text.js 가 위첨자로 묶는다). 끄기: PDF2_OUTLINE_SELF=0
  const selfOn = process.env.PDF2_OUTLINE_SELF !== '0';
  const learn = [];
  if (selfOn) {
    for (const k of cands) {
      const ref = k.ch && k.row && !k.row.lone ? k.m?.find(o => o.ch === k.ch)?.ref : null;
      if (!ref) continue;
      const sh = shapeOf(pathPolys(k.p));
      if (sh) learn.push({ ch: k.ch, sh, h: k.box.y1 - k.box.y0, S: k.row.S, off: k.row.y - k.box.y1, lb: Math.max(0, ref.x0) * k.row.S * k.hs, adv: ref.adv * k.row.S * k.hs });
    }
    const pool = [...learn, ...(memo?.outlines || [])];
    if (pool.length) for (const k of cands) {
      if (!k.row || k.row.lone || k.ch || k.p.hair || simpleShape(k.p)) continue;
      const sh = shapeOf(pathPolys(k.p));
      if (!sh) continue;
      const best = new Map();
      for (const o of pool) { const s = shapeSim(sh, o.sh); if (!best.has(o.ch) || s > best.get(o.ch).s) best.set(o.ch, { s, o }); }
      const l = [...best.values()].sort((a, b) => b.s - a.s);
      if (debug) k.dbg = (k.dbg || '') + ' 자기:' + l.slice(0, 3).map(v => `${v.o.ch}:${v.s.toFixed(2)}`).join(' ');
      if (!l[0] || l[0].s < 0.8 || (l[1] && l[1].s > l[0].s - 0.1)) continue;
      const o = l[0].o, f = (k.box.y1 - k.box.y0) / o.h;
      if (!(f > 0.3 && f < 3)) continue;
      k.ch = o.ch; k.self = { size: o.S * f, y: k.box.y1 + o.off * f, lb: o.lb * f, adv: o.adv * f };
    }
  }
  // 단순 도형은 낱말 안(앞이나 뒤 0.35em 안에 글자·되살린 글자)일 때만
  const ink = k => [...text.filter(c => !c.space && Math.abs(c.y - k.row.y) <= 0.15 * k.row.S).map(c => [c.x, c.x + c.w]), ...cands.filter(o => o !== k && o.ch && sameRow(o, k)).map(o => [o.box.x0, o.box.x1])];
  for (const k of cands) {
    if (!k.ch || !simpleShape(k.p)) continue;
    const near = ink(k).some(([a, b]) => hdist(k.box, a, b) <= 0.35 * k.row.S);
    if (!near) k.ch = null;
  }
  // [hwpx-cowork] 2026-12-30 삽화 조각·글머리 세모가 우연히 글자를 닮은 것: 같은 색 글이 곁에 없으면 글자로 보지 않는다(도형으로 남는다). 윤곽 글자는 둘레 글과 색이 같다 —
  //   카드뉴스의 사람 그림 조각이 글줄 높이에 걸려 '`'·','·'·' 로, 연한 하늘색 ▶ 가 'k' 로 읽혀 제목·본문에 섞였다. 증감 세모(▲▼)는 색이 따로인 것이 보통이라 그대로 둔다. 숫자도 그대로 — 색 배지 속의 흰 숫자는 옆 글과 색이 다르다
  if (process.env.PDF2_OUTLINE_COLOR !== '0') {
    const rgb = c => [1, 3, 5].map(i => parseInt(String(c || '#000000').slice(i, i + 2), 16)), like = (a, b) => { const p = rgb(a), q = rgb(b); return p.every((v, i) => Math.abs(v - q[i]) <= 40); }, LETTER = /[가-힣A-Za-z0-9]/;
    const kept = cands.filter(k => k.ch && k.ch !== '▲' && k.ch !== '▼'), drop = kept.filter(k => !DIGIT.test(k.ch) && !text.some(c => !c.space && Math.abs(c.y - k.row.y) <= 0.15 * k.row.S && hdist(k.box, c.x, c.x + c.w) <= 1.5 * k.row.S && like(c.color, k.p.fill)) &&
      !kept.some(o => o !== k && LETTER.test(o.ch) && sameRow(o, k) && like(o.p.fill, k.p.fill) && hdist(k.box, o.box.x0, o.box.x1) <= k.row.S));
    for (const k of drop) { k.ch = null; k.self = null; k.art = 1; }
    stat.art = drop.length;
  }
  // 글자 만들기: 자리 = 상자 왼쪽 − 견줌 글자의 왼쪽 곁(em), 진행 = 같은 줄 다음 글자까지(0.6em 안) 아니면 견줌 글자의 진행
  const got = cands.filter(k => k.ch && !k.self);
  for (const k of got) { const r = k.m[0].ref; k.x = k.box.x0 - Math.max(0, r.x0) * k.row.S * k.hs; }
  for (const k of got) {
    const r = k.m[0].ref, S = k.row.S;
    let next = Infinity;
    for (const c of text) if (Math.abs(c.y - k.row.y) <= 0.15 * S && c.x > k.box.x1 - 0.2 * S && c.x < next) next = c.x;
    for (const o of got) if (o !== k && sameRow(o, k) && o.x > k.box.x1 - 0.2 * S && o.x < next) next = o.x;
    const own = r.adv * S * k.hs;
    // 다음 글자가 견줌 글자 진행 ± 0.15em 안이면 그 자리까지(붙은 글자), 더 멀면 견줌 진행만(그 사이는 낱말 사이 빈칸으로 남는다 — '<주무부처> 부총리')
    const gap = next - k.x;
    k.w = gap > 0 && Math.abs(gap - Math.max(own, k.box.x1 - k.x)) <= 0.15 * S ? gap : own;
    if (k.w < k.box.x1 - k.x) k.w = k.box.x1 - k.x;
  }
  // [hwpx-cowork] 2026-12-18 고침 AF-윤곽굵기: 되살린 글자마다 윤곽의 획 굵기(1000 em — 넓이 × 2 / 둘레)를 적어 둔다(ostroke). 굵기는 둘레 글자를 따르지 않고
  //   문서 전체 같은 글자의 획 굵기로 가린다(index.js — '※ 12.24.(목) 23:59:59까지'의 숫자는 굵은데 앞 '※'·뒤 '후에는' 이 보통이라 보통으로 나왔다).
  const ostrokeOf = k => { const S = k.row.S; return strokeOf(pathPolys(k.p).map(q => q.map(([x, y]) => [x / S, y / S]))); };
  for (const k of got) {
    const t = k.tpl;
    made.push({ ...t, c: k.ch, x: k.x, y: k.row.y, w: k.w, z: k.p.z, clip: k.p.clip, color: k.p.fill || t.color, space: 0, g: undefined, sp: undefined, lw: undefined, outline: 1, ostroke: ostrokeOf(k) });
  }
  // [hwpx-cowork] 2026-12-18 고침 AF-첨자: 문서 안 윤곽과 견줘 읽은 글자(제 크기·기준선)
  const selfGot = cands.filter(k => k.ch && k.self);
  for (const k of selfGot) {
    const t = k.tpl || styleOf(k), v = k.self;
    made.push({ ...t, c: k.ch, x: k.box.x0 - v.lb, y: v.y, w: Math.max(v.adv, k.box.x1 - k.box.x0 + v.lb), size: v.size, z: k.p.z, clip: k.p.clip, color: k.p.fill || t.color, space: 0, g: undefined, sp: undefined, lw: undefined, hsz: undefined, szc: undefined, outline: 1 });
  }
  if (memo && learn.length) { memo.outlines ||= []; for (const o of learn) if (memo.outlines.length < 400 && !memo.outlines.some(q => q.ch === o.ch && Math.abs(q.S - o.S) < 1)) memo.outlines.push(o); }
  // [hwpx-cowork] 2026-12-18 고침 AD-글자그림: 글자로 읽지 못한 윤곽 글자(첨자 '*' 등)는 줄 안 글자처럼 놓인 그림(treatAsChar)으로 — 떠 있는 그림·다각형이면
  //   글 흐름이 바뀔 때 글에서 떨어지고 다각형은 한/글에서 검은 네모로 그려진다. 단순 도형(글머리표 꼴)·1em 넘는 것·잉크에서 0.6em 넘게 떨어진 것은 예전대로 둔다.
  //   글자 자리에는 그림 자리표 글자(평면 16 사용자 영역 — index.js 가 그림으로 바꾼다)를 둔다. c.glyphPic = { path, box(쪽 HU), base(기준선) }
  const pics = [], glued = new Set();
  // [hwpx-cowork] 2026-12-30 겹쳐 그린 조각들은 아이콘 하나다(고리 + 점 + 부채꼴): 조각마다 글자처럼 놓인 그림으로 두면 옆으로 흩어지고 뒤 글이 밀린다(시험 문서 표지 ⊙ 글머리·9쪽 끝 표시).
  //   글자끼리는 상자가 겹치지 않으므로, 좁은 쪽 폭·높이의 절반 넘게 겹치는 조각만 이어 붙인 그림 하나로 — 한 글자 자리(1.2em) 안에서만. 원·점 같은 단순 도형도 그 상자 안에 들면 함께. 끄기: PDF2_GLUE_ICON=0
  const over = (a, b) => { const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0); return w > 0.5 * Math.min(a.x1 - a.x0, b.x1 - b.x0) && h > 0.5 * Math.min(a.y1 - a.y0, b.y1 - b.y0); };
  const glue = k => {
    if (process.env.PDF2_GLUE_ICON === '0' || k.row.lone || k.p.hair) return null;
    const S = k.row.S, box = { ...k.box }, list = [k.p];
    for (let again = true; again;) {
      again = false;
      for (const p of scene.paths) {
        if (list.includes(p) || glued.has(p) || !p.fill || p.pattern || p.hair || p.grad || !p.subs?.length || p.box.x0 > box.x1 || p.box.x1 < box.x0 || p.box.y0 > box.y1 || p.box.y1 < box.y0 || !over(p.box, box) || cands.some(o => o.p === p && o.ch)) continue;
        const u = { x0: Math.min(box.x0, p.box.x0), y0: Math.min(box.y0, p.box.y0), x1: Math.max(box.x1, p.box.x1), y1: Math.max(box.y1, p.box.y1) };
        if (u.x1 - u.x0 > 1.2 * S || u.y1 - u.y0 > 1.2 * S) continue;
        Object.assign(box, u); list.push(p); again = true;
      }
    }
    // 홀로 선 것만 아이콘이다: 밖으로 삐져나간 다른 도형이 걸쳐 있으면(통째로 받치는 바탕은 빼고) 큰 삽화의 한 토막이다 — 카드뉴스 삽화의 조각 57개가 글줄로 빨려 들어갔다
    if (list.length < 2 || list.length > 12) return null;
    const cut = p => { const w = Math.min(p.box.x1, box.x1) - Math.max(p.box.x0, box.x0), h = Math.min(p.box.y1, box.y1) - Math.max(p.box.y0, box.y0); return w > 10 && h > 10 && (p.box.x0 < box.x0 - 20 || p.box.y0 < box.y0 - 20 || p.box.x1 > box.x1 + 20 || p.box.y1 > box.y1 + 20) && !(p.box.x0 <= box.x0 && p.box.y0 <= box.y0 && p.box.x1 >= box.x1 && p.box.y1 >= box.y1); };
    return scene.paths.some(p => !list.includes(p) && (p.fill || p.stroke) && cut(p)) ? null : { box, list };
  };
  for (const k of cands) {
    if (!picsOn) break;
    if (!k.row || k.ch || k.art || glued.has(k.p) || simpleShape(k.p)) continue;
    const S = k.row.S, b = k.box;
    if ((!k.p.hair && b.x1 - b.x0 > S) || b.y1 - b.y0 > (k.p.hair ? 1.4 : 1) * S) continue;
    if (!k.row.lone && !k.p.hair && !ink(k).some(([a, e]) => hdist(b, a, e) <= 0.6 * S)) continue;
    const t = k.tpl || styleOf(k), icon = glue(k);
    pics.push(k);
    if (icon) {
      for (const p of icon.list) glued.add(p);
      const q = icon.box;
      made.push({ ...t, c: '￼', x: q.x0, y: k.row.y, w: q.x1 - q.x0, z: k.p.z, clip: k.p.clip, color: k.p.fill || t.color, space: 0, g: undefined, sp: undefined, lw: undefined, glyphPic: { path: k.p, paths: icon.list, box: q, base: k.row.y, row: null } });
      continue;
    }
    // 글자 없는 줄의 그림 글자는 다음 그림 글자까지의 틈을 그림 오른쪽 빈자리로 넣는다(글자 사이 간격 — 0.5em 까지)
    let padR = 0;
    if (k.row.lone) for (const o of cands) if (o !== k && o.row === k.row && o.box.x0 >= b.x1 - 10) { const g = o.box.x0 - b.x1; if (g > 0 && g <= 0.5 * S && (!padR || g < padR)) padR = g; }
    // [hwpx-cowork] 2026-12-30 실선 낱말은 둘레에 0.2~0.3pt 여유 — 한/글이 그림 가장자리 한 줄을 버려 맨 위·아래 가로획이 빠졌다
    if (k.p.hair) {
      const q = { x0: b.x0 - 20, x1: b.x1 + 20, y0: b.y0 - 30, y1: b.y1 + 20 };
      made.push({ ...t, c: '￼', x: q.x0, y: k.row.y, w: q.x1 - q.x0, z: k.p.z, clip: k.p.clip, color: k.p.fill || t.color, space: 0, g: undefined, sp: undefined, lw: undefined, glyphPic: { path: k.p, box: q, base: k.row.y, row: null } });
      continue;
    }
    made.push({ ...t, c: '￼', x: b.x0, y: k.row.y, w: b.x1 - b.x0 + padR, z: k.p.z, clip: k.p.clip, color: k.p.fill || t.color, space: 0, g: undefined, sp: undefined, lw: undefined,
      glyphPic: { path: k.p, box: { ...b, x1: b.x1 + padR }, base: k.row.y, row: k.row.lone ? k.row : null } });   // row: AF-OCR(글자 없는 줄 묶음)
  }
  // [hwpx-cowork] 2026-12-30 실선 낱말과 옆 글자 사이의 빈칸: PDF 에는 빈칸 글자가 없고 틈만 있다. 낱말 그림은 폭이 넓어 그 틈이 자간으로 보이므로(폭의 절반 안) 빈칸을 넣는다
  let spaces = 0;
  for (const k of pics) {
    if (!k.p.hair) continue;
    const S = k.row.S, start = k.box.x0 - 20, end = k.box.x1 + 20, row = [...text.filter(c => Math.abs(c.y - k.row.y) <= 0.15 * S), ...made.filter(c => !c.space && Math.abs(c.y - k.row.y) <= 0.15 * S)];
    const put = (x, w, z) => { made.push({ ...(k.tpl || k.row.tpl), c: ' ', x, y: k.row.y, w, z, clip: k.p.clip, space: 1, g: undefined, sp: undefined, lw: undefined }); spaces++; };
    const next = row.filter(c => c.x >= end - 0.1 * S).reduce((m, c) => (!m || c.x < m.x ? c : m), null), prev = row.filter(c => c.x < start && !c.glyphPic).reduce((m, c) => (!m || c.x > m.x ? c : m), null);
    if (next && !next.space && next.x - end > 0.2 * S && next.x - end < 2 * S) put(end, next.x - end, k.p.z + 0.5);
    if (prev && !prev.space && start - prev.x - prev.w > 0.2 * S && start - prev.x - prev.w < 2 * S && !row.some(c => c.glyphPic && c.x > prev.x && c.x < start)) put(prev.x + prev.w, start - prev.x - prev.w, k.p.z - 0.5);
  }
  stat.pics = pics.length;
  if (debug) {
    const rows = new Map();
    for (const k of cands) if (k.row) { if (!rows.has(k.row.y)) rows.set(k.row.y, []); rows.get(k.row.y).push(k); }
    for (const [y, ks] of rows) {
      ks.sort((a, b) => a.box.x0 - b.box.x0);
      console.error(`[윤곽] 쪽${scene.index + 1} y=${(y / 100).toFixed(1)} ` + ks.map(k => k.ch ?? '?').join('') + '\n    ' + ks.map(k => `${k.ch ?? '?'}[${(k.box.x0 / 100).toFixed(1)} ${k.dbg || ''}]`).join('\n    '));
    }
    const lone = cands.filter(k => !k.row);
    if (lone.length) console.error(`[윤곽] 쪽${scene.index + 1} 줄 없음 ${lone.length}: ` + lone.slice(0, 12).map(k => `${((k.box.x1 - k.box.x0) / 100).toFixed(1)}x${((k.box.y1 - k.box.y0) / 100).toFixed(1)}@${(k.box.x0 / 100).toFixed(0)},${(k.box.y0 / 100).toFixed(0)}`).join(' '));
  }
  if (made.length) {
    const gone = new Set([...got, ...selfGot, ...pics].map(k => k.p));
    scene.paths = scene.paths.filter(p => !gone.has(p) && !glued.has(p));
    scene.chars.push(...made);
    scene.chars.sort((a, b) => a.z - b.z);
  }
  stat.made = made.length - pics.length - spaces;
  stat.self = selfGot.length;
  stat.left = stat.found - stat.made;
  return stat;
}
/**
 * [hwpx-cowork] 2026-12-30 쪽을 채운 바탕 무늬의 색: 똑같은 작은 도형 60개 넘게가 가로·세로 격자로 놓여 쪽의 60% 넘게 덮는 것. 글줄 높이에 걸린 조각이 '`'·','·'z' 로 읽혀
 *   글마다 섞였다(카드뉴스 1·14쪽 — 빗금 1,823개). 윤곽 글자도 같은 모양이 거듭되지만 가로 자리가 제각각이라 격자가 아니다. 글자에 쓴 색은 빼지 않는다
 */
function wallColors(scene, text) {
  const by = new Map(), out = new Set();
  for (const p of scene.paths) {
    if (!p.fill || p.stroke || !p.subs?.length) continue; const w = p.box.x1 - p.box.x0, h = p.box.y1 - p.box.y0; if (w > 3000 || h > 3000) continue;
    const k = [p.fill, Math.round(w / 10), Math.round(h / 10), p.subs.reduce((a, s) => a + s.segs.length, 0)].join(' '); if (!by.has(k)) by.set(k, []); by.get(k).push(p);
  }
  for (const l of by.values()) {
    if (l.length < 60) continue; const X = new Set(), Y = new Set(); let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const { box: b } of l) { X.add(Math.round(b.x0 / 50)); Y.add(Math.round(b.y0 / 50)); x0 = Math.min(x0, b.x0); x1 = Math.max(x1, b.x1); y0 = Math.min(y0, b.y0); y1 = Math.max(y1, b.y1); }
    if (l.length >= 4 * X.size && l.length >= 4 * Y.size && x1 - x0 > 0.6 * scene.width && y1 - y0 > 0.6 * scene.height && !text.some(c => !c.space && c.color === l[0].fill)) out.add(l[0].fill);
  }
  return out;
}
// 가로 밑변(또는 윗변)이 있는 이등변 세모 → '▲' | '▼' | null
function triangleOf(p) {
  if (p.subs.length !== 1 || p.subs[0].segs.some(g => g.t !== 'L')) return null;
  const pts = [];
  for (const g of p.subs[0].segs) for (const q of [g.a, g.b]) if (!pts.some(o => Math.hypot(o[0] - q[0], o[1] - q[1]) < 5)) pts.push(q);
  if (pts.length !== 3) return null;
  const w = p.box.x1 - p.box.x0, h = p.box.y1 - p.box.y0, [a, b, c] = pts.sort((u, v) => u[1] - v[1]), mid = (p.box.x0 + p.box.x1) / 2;
  if (!(w > 0 && h > 0.4 * w && h < 1.6 * w)) return null;
  if (Math.abs(b[1] - c[1]) < 0.05 * h && Math.abs(a[0] - mid) < 0.08 * w) return '▲';
  if (Math.abs(a[1] - b[1]) < 0.05 * h && Math.abs(c[0] - mid) < 0.08 * w) return '▼';
  return null;
}
function dilate(bm, N) {
  const out = new Uint8Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (bm[r * N + c]) for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const rr = r + dr, cc = c + dc; if (rr >= 0 && cc >= 0 && rr < N && cc < N) out[rr * N + cc] = 1; }
  return out;
}
