// [hwpx-cowork] PDF → HWPX 새 엔진 4단계: 선·상자 → 격자(표).
// 표와 도식(상자·연결선)을 같은 규칙 하나로 복원한다:
//   1) 한 덩이의 모든 상자 변·선 자리를 칸 경계 좌표로 모은다(가까운 값은 하나로).
//   2) 가장 작은 칸(바탕 칸)마다 주인 상자(그 자리를 덮는 맨 위 상자)를 정한다.
//   3) 이웃 바탕 칸은 주인이 같고 사이에 선이 없으면 한 칸으로 합친다(직사각형으로만).
//   4) 칸의 채우기 = 주인 상자의 채우기, 칸 변의 선 = 그 변을 지나는 선·상자 테두리.
//   5) 칸 모서리를 잇는 사선 = 칸 대각선, 칸을 덮는 빗금 = 칸 무늬.
// 좌표는 쪽 HU. 돌려주는 표는 납작한 표 하나(표 안 표 없음).

const TOL = 220;        // 같은 경계로 보는 거리(2.2pt)
const MIN_COL = 280;    // 이보다 좁은 열·낮은 행은 만들지 않는다(한/글은 아주 좁은 칸을 최소 크기로 넓힌다)

function cluster(values, tol) {
  const s = [...values].sort((a, b) => a.v - b.v);
  const out = [];
  for (const it of s) {
    const g = out.at(-1);
    if (g && it.v - g.max <= tol) { g.items.push(it); g.max = it.v; }
    else out.push({ items: [it], max: it.v });
  }
  // 대표 값: 우선 높은 것들의 평균
  return out.map(g => {
    const top = Math.max(...g.items.map(i => i.p));
    const best = g.items.filter(i => i.p === top);
    return Math.round(best.reduce((n, i) => n + i.v, 0) / best.length);
  });
}
function thin(coords, min) {
  const out = [coords[0]];
  for (let i = 1; i < coords.length; i++) {
    if (coords[i] - out.at(-1) < min) { if (i === coords.length - 1) out[out.length - 1] = coords[i]; continue; }
    out.push(coords[i]);
  }
  return out;
}
const idx = (coords, v) => { let best = 0; for (let i = 1; i < coords.length; i++) if (Math.abs(coords[i] - v) < Math.abs(coords[best] - v)) best = i; return best; };

/**
 * 한 덩이(상자들·선들·그 안 글 조각) → 표 모형 | null.
 *  boxes: [{x0,y0,x1,y1, fill, stroke, lw, dash, z}]  rules: [{h, x0,y0,x1,y1, lw, color, dash}]
 *  texts: [{x0,x1,y,size}] (글 조각 — 칸 배정과 칸 나눔에 쓴다)   diags·hatches: 칸에 맞으면 칸 속성으로
 * 표: { x0,y0,x1,y1, xs, ys, cells:[{r,c,rs,cs, x0,y0,x1,y1, fill, hatch, borders:{l,r,t,b}, slash, backSlash, texts:[]}], used:{diags:Set, hatches:Set} }
 */
export function buildGrid({ boxes, rules, texts = [], diags = [], hatches = [], softX = [], softY = [] }) {
  if (!boxes.length && rules.length < 2) return null;
  const xv = [], yv = [];
  for (const b of boxes) { xv.push({ v: b.x0, p: 2 }, { v: b.x1, p: 2 }); yv.push({ v: b.y0, p: 2 }, { v: b.y1, p: 2 }); }
  for (const r of rules) {
    if (r.h) { yv.push({ v: r.y0, p: 3 }); xv.push({ v: r.x0, p: 1 }, { v: r.x1, p: 1 }); }
    else { xv.push({ v: r.x0, p: 3 }); yv.push({ v: r.y0, p: 1 }, { v: r.y1, p: 1 }); }
  }
  for (const s of softX) xv.push({ v: s.x, p: 0 });
  for (const s of softY) yv.push({ v: s.y, p: 0 });
  let xs = thin(cluster(xv, TOL), MIN_COL), ys = thin(cluster(yv, TOL), MIN_COL);
  if (xs.length < 2 || ys.length < 2) return null;
  const C = xs.length - 1, R = ys.length - 1;
  if (R * C > 6000) return null;
  // 바탕 칸의 주인(맨 위 상자)
  const snapped = boxes.map(b => ({ b, c0: idx(xs, b.x0), c1: idx(xs, b.x1), r0: idx(ys, b.y0), r1: idx(ys, b.y1) })).filter(s => s.c1 > s.c0 && s.r1 > s.r0);
  snapped.sort((p, q) => p.b.z - q.b.z);
  const owner = Array.from({ length: R }, () => new Array(C).fill(null));
  // 칸 채우기는 그 자리를 덮는 맨 위 '칠한' 상자의 것 — 맨 위 상자가 선만 있는 틀이어도 그 밑 칠은 보인다(장 표지 이름표: 진회색 상자 위에 흰 테 상자)
  const filler = Array.from({ length: R }, () => new Array(C).fill(null));
  for (const s of snapped) {
    // 채우기도 선도 없는 상자는 주인이 아니다(오림 등)
    for (let r = s.r0; r < s.r1; r++) for (let c = s.c0; c < s.c1; c++) {
      if (s.b.fill || s.b.stroke || s.b.pseudo) owner[r][c] = s;
      if (s.b.fill) filler[r][c] = s;
    }
  }
  // 선이 지나는 바탕 변: hEdge[r][c] = 행 경계 r(0..R)의 열 c 구간, vEdge[r][c] = 열 경계 c(0..C)의 행 r 구간
  const hEdge = Array.from({ length: R + 1 }, () => new Array(C).fill(null));
  const vEdge = Array.from({ length: R }, () => new Array(C + 1).fill(null));
  // 같은 변에 색 선과 흰 선이 겹치면 색 선이 테두리다(흰 선은 지우개 — 굵어도 이기지 않는다)
  const white = s => /^#F[EF]F[EF]F[EF]$/i.test(s?.color || '');
  const better = (a, b) => (!a ? b : white(a) !== white(b) ? (white(a) ? b : a) : b.lw > a.lw ? b : a);
  const mark = (r) => {
    if (r.h) {
      const row = idx(ys, r.y0);
      if (Math.abs(ys[row] - r.y0) > TOL + r.lw) return;
      for (let c = 0; c < C; c++) {
        const a = Math.max(xs[c], r.x0), b = Math.min(xs[c + 1], r.x1);
        if (b - a >= 0.6 * (xs[c + 1] - xs[c])) hEdge[row][c] = better(hEdge[row][c], r);
      }
    } else {
      const col = idx(xs, r.x0);
      if (Math.abs(xs[col] - r.x0) > TOL + r.lw) return;
      for (let k = 0; k < R; k++) {
        const a = Math.max(ys[k], r.y0), b = Math.min(ys[k + 1], r.y1);
        if (b - a >= 0.6 * (ys[k + 1] - ys[k])) vEdge[k][col] = better(vEdge[k][col], r);
      }
    }
  };
  for (const r of rules) mark(r);
  for (const s of snapped) {
    const b = s.b;
    if (!b.stroke || !(b.lw > 0)) continue;
    const st = { lw: b.lw, color: b.stroke, dash: b.dash, z: b.z };
    for (let c = s.c0; c < s.c1; c++) { hEdge[s.r0][c] = better(hEdge[s.r0][c], st); hEdge[s.r1][c] = better(hEdge[s.r1][c], st); }
    for (let r = s.r0; r < s.r1; r++) { vEdge[r][s.c0] = better(vEdge[r][s.c0], st); vEdge[r][s.c1] = better(vEdge[r][s.c1], st); }
  }
  // 글이 나란한 자리의 무른 나눔(softX: {x, y0, y1}) — 그 상자 안에서만 칸 경계
  const softV = Array.from({ length: R }, () => new Array(C + 1).fill(false));
  for (const s of softX) {
    const col = idx(xs, s.x);
    if (Math.abs(xs[col] - s.x) > TOL) continue;
    for (let r = 0; r < R; r++) if (ys[r] >= s.y0 - TOL && ys[r + 1] <= s.y1 + TOL) softV[r][col] = true;
  }
  // [hwpx-cowork] 2026-12-28 가로줄 없는 통계표의 행 나눔(softY: {y}) — 선 없는 칸 경계
  const softH = new Array(R + 1).fill(false);
  for (const s of softY) { const row = idx(ys, s.y); if (Math.abs(ys[row] - s.y) <= TOL) softH[row] = true; }
  // 바탕 칸을 직사각형 칸으로 합친다
  const cellOf = Array.from({ length: R }, () => new Array(C).fill(-1));
  const cells = [];
  const same = (r, c, r2, c2) => owner[r][c] === owner[r2][c2];
  // [hwpx-cowork] 2026-12-29 위·아래 선이 같은 자리에서 함께 끊기면(한쪽은 둘 다 있고 한쪽은 둘 다 없다) 그곳이 칸 경계다 — 배지와 제목 사이 틈('참고2 | 틈 | 제목')을 제목 칸에 합치면
  //   '변 전체에 선이 있을 때만 테두리' 조건에 걸려 제목의 위·아래 선이 사라졌다(시험 문서 25~30쪽). 글이 그 자리를 가로지르면 나누지 않는다
  const brk = (r, x) => { const on = c => [!!hEdge[r][c], !!hEdge[r + 1][c]], [a, b] = on(x - 1), [p, q] = on(x); return a === b && p === q && a !== p && !texts.some(t => t.x0 < xs[x] - 60 && t.x1 > xs[x] + 60 && t.y > ys[r] && t.y - 0.7 * t.size < ys[r + 1]); };
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    if (cellOf[r][c] >= 0) continue;
    let c1 = c + 1;
    while (c1 < C && cellOf[r][c1] < 0 && same(r, c, r, c1) && !vEdge[r][c1] && !softV[r][c1] && !brk(r, c1)) c1++;
    let r1 = r + 1;
    grow: while (r1 < R) {
      for (let k = c; k < c1; k++) {
        if (cellOf[r1][k] >= 0 || !same(r, c, r1, k) || hEdge[r1][k] || softH[r1]) break grow;
        if (k > c && (vEdge[r1][k] || softV[r1][k])) break grow;
      }
      r1++;
    }
    const id = cells.length;
    for (let i = r; i < r1; i++) for (let k = c; k < c1; k++) cellOf[i][k] = id;
    const o = owner[r][c], fo = o?.b.fill ? o : filler[r][c];
    cells.push({ r, c, rs: r1 - r, cs: c1 - c, x0: xs[c], y0: ys[r], x1: xs[c1], y1: ys[r1], fill: fo?.b.fill || null, alpha: fo?.b.alpha ?? 1, owner: o?.b || null, filler: fo?.b || null, texts: [], borders: {} });
  }
  // 칸 변의 선: 그 변의 바탕 변이 모두 선이면 그 선(가장 굵은 것)
  // [hwpx-cowork] 2026-12-30 변의 일부에만 있는 선: 가는 테두리의 한쪽 끝에 얹은 짧은 굵은 띠(시험 문서 9쪽 참고자료 상자 — 482pt 변 위의 27pt 띠)가 변 전체의 굵은 선이 되었다.
  //   가장 굵은 선이 변의 절반도 못 덮고 나머지보다 1.5배 넘게 굵으면 가장 길게 덮은 선이 테두리이고, 굵은 토막은 g.strokes 로 돌려준다(page.js 가 선 개체로). 끄기: PDF2_PART_EDGE=0
  const partEdge = process.env.PDF2_PART_EDGE !== '0', len = (at, k) => at[k + 1] - at[k];
  const side = (list, at, k0) => {
    if (!list.length || !list.every(Boolean)) return null;
    const top = list.reduce((a, b) => (b.lw > a.lw ? b : a)); if (!partEdge || list.length < 2) return top;
    const by = new Map(); let all = 0, thick = 0;
    list.forEach((e, i) => { const n = len(at, k0 + i), k = Math.round(e.lw / 5) + e.color; all += n; if (e.lw > 0.8 * top.lw) thick += n; const o = by.get(k); if (o) o.n += n; else by.set(k, { e, n }); });
    const base = [...by.values()].filter(o => o.e.lw <= 0.8 * top.lw).sort((a, b) => b.n - a.n)[0];
    return base && thick < 0.5 * all && top.lw > 1.5 * base.e.lw && !white(base.e) ? base.e : top;
  };
  for (const cell of cells) {
    const cols = [], rows = [];
    for (let k = cell.c; k < cell.c + cell.cs; k++) cols.push(k);
    for (let k = cell.r; k < cell.r + cell.rs; k++) rows.push(k);
    cell.borders = {
      t: side(cols.map(k => hEdge[cell.r][k]), xs, cell.c), b: side(cols.map(k => hEdge[cell.r + cell.rs][k]), xs, cell.c),
      l: side(rows.map(k => vEdge[k][cell.c]), ys, cell.r), r: side(rows.map(k => vEdge[k][cell.c + cell.cs]), ys, cell.r),
    };
  }
  // 어느 칸의 테두리로도 나타나지 않은 선(칸보다 짧은 선 — 같은 문서 표지의 제목 아래 가는 선이 사라졌다). 흰 선은 지우개라 두지 않는다(시험 문서 12·42쪽에서 글자 끝을 덮었다)
  const strokes = [];
  if (partEdge) {
    const shown = (e, ...bs) => bs.some(b => b && b.lw >= 0.8 * e.lw), cellAt = (r, c) => (r >= 0 && c >= 0 && r < R && c < C ? cells[cellOf[r][c]] : null);
    const put = (e, h, k, a, b) => { const o = strokes.at(-1); if (o && o.e === e && o.h === h && o.k === k && Math.abs(o.b - a) < 1) o.b = b; else strokes.push({ e, h, k, a, b }); };
    for (let r = 0; r <= R; r++) for (let c = 0; c < C; c++) { const e = hEdge[r][c], u = cellAt(r - 1, c), d = cellAt(r, c); if (e && u !== d && !shown(e, u?.borders.b, d?.borders.t) && !white(e)) put(e, true, r, xs[c], xs[c + 1]); }
    for (let c = 0; c <= C; c++) for (let r = 0; r < R; r++) { const e = vEdge[r][c], u = cellAt(r, c - 1), d = cellAt(r, c); if (e && u !== d && !shown(e, u?.borders.r, d?.borders.l) && !white(e)) put(e, false, c, ys[r], ys[r + 1]); }
  }
  // 글 조각 → 칸
  const at = (x, y) => {
    let c = -1, r = -1;
    for (let i = 0; i < C; i++) if (x >= xs[i] - 1 && x < xs[i + 1] + 1) { c = i; break; }
    for (let i = 0; i < R; i++) if (y >= ys[i] - 1 && y < ys[i + 1] + 1) { r = i; break; }
    return c < 0 || r < 0 ? null : cells[cellOf[r][c]];
  };
  const loose = [];
  for (const t of texts) {
    const cell = at((t.x0 + Math.min(t.x1, t.x0 + 4 * t.size)) / 2, t.y - 0.35 * t.size);
    if (cell) cell.texts.push(t); else loose.push(t);
  }
  // 칸 모서리를 잇는 사선 = 칸 대각선
  const used = { diags: new Set(), hatches: new Set() };
  for (const d of diags) {
    const xa = Math.min(d.x0, d.x1), xb = Math.max(d.x0, d.x1), ya = Math.min(d.y0, d.y1), yb = Math.max(d.y0, d.y1);
    const cell = cells.find(k => Math.abs(k.x0 - xa) <= TOL * 1.5 && Math.abs(k.x1 - xb) <= TOL * 1.5 && Math.abs(k.y0 - ya) <= TOL * 1.5 && Math.abs(k.y1 - yb) <= TOL * 1.5);
    if (!cell) continue;
    // y 아래로: 왼쪽 위 → 오른쪽 아래 = ＼
    const down = (d.x1 - d.x0) * (d.y1 - d.y0) > 0;
    if (down) cell.backSlash = { lw: d.lw, color: d.color, double: !!d.double }; else cell.slash = { lw: d.lw, color: d.color, double: !!d.double };   // double: 얇은 이중선(vector.js)
    used.diags.add(d);
  }
  for (const h of hatches) {
    const cell = cells.find(k => h.x0 >= k.x0 - TOL * 2 && h.x1 <= k.x1 + TOL * 2 && h.y0 >= k.y0 - TOL * 2 && h.y1 <= k.y1 + TOL * 2 &&
      (h.x1 - h.x0) * (h.y1 - h.y0) >= 0.5 * (k.x1 - k.x0) * (k.y1 - k.y0));
    if (!cell) continue;
    cell.hatch = { style: h.style, color: h.color };
    used.hatches.add(h);
  }
  // 어느 칸도 시작하지 않는 줄·열 경계는 걷어 낸다(모든 칸이 그 경계를 건너 합쳐진 것) —
  // 칸이 하나도 없는 <hp:tr> 이 있으면 한/글 2022 가 그 표에서 문서 읽기를 멈춘다(실측).
  for (let r = ys.length - 2; r >= 1; r--) {
    if (cells.some(c => c.r === r)) continue;
    for (const c of cells) { if (c.r > r) c.r--; else if (c.r + c.rs > r) c.rs--; }
    ys.splice(r, 1);
  }
  for (let k = xs.length - 2; k >= 1; k--) {
    if (cells.some(c => c.c === k)) continue;
    for (const c of cells) { if (c.c > k) c.c--; else if (c.c + c.cs > k) c.cs--; }
    xs.splice(k, 1);
  }
  // 선 개체의 자리는 그린 그대로(격자에 맞추기 전). 15pt 보다 짧은 토막은 글머리 네모의 모서리 같은 것이라 두지 않는다
  const parts = strokes.map(({ e, h, a, b }) => {
    const at = e.h != null ? (h ? e.y0 : e.x0) : null, p = e.h != null ? (h ? [e.x0, e.x1] : [e.y0, e.y1]) : null;
    if (at == null) return null;
    const lo = Math.max(p[0], a - TOL), hi = Math.min(p[1], b + TOL);
    return hi - lo > 1500 ? { h, x0: h ? lo : at, x1: h ? hi : at, y0: h ? at : lo, y1: h ? at : hi, lw: e.lw, color: e.color, dash: e.dash, z: e.z } : null;
  }).filter(Boolean);
  return { x0: xs[0], y0: ys[0], x1: xs.at(-1), y1: ys.at(-1), xs, ys, cells, loose, used, ...(parts.length ? { parts } : {}) };
}
