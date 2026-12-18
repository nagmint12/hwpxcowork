// [hwpx-cowork] 2026-12-16 PDF 의 사각·둥근 사각 상자(글을 품은 채우기·선)를 표 칸으로 옮긴다.
// 지금까지는 상자를 그림(쪽 기준·글 뒤)으로 두고 그 위의 글만 줄마다 작은 표(1×2·1×3)로 세웠다 — 상자와 글이
// 따로 놀고, 카드 넷이 표 넷이 되었다. 대조 문서처럼 이웃한 상자 묶음·다른 상자를 품은 바깥 틀은
// 상자 경계를 칸 경계로 한 납작한 큰 표 하나로 만든다(표 안 표를 두지 않는다 — 대조군도 그렇다). 상자 사이·틀 안
// 빈 자리는 테두리 없는 칸(틀 안이면 틀 채우기), 상자 안 나란한 글(번호 | 제목)은 그 사이에서 칸을 나눈다.
// 상자 채우기·선은 칸 채우기·테두리가 된다(모서리 둥긂은 표 칸에 없어 버린다). 색·선 굵기·경계는 PDF 벡터
// (pdf-flow-ink.js boxes)에서 읽는다 — WASM 이 상자를 구운 그림은 그 상자를 칸으로 칠할 때만 지운다.
// 상자 줄을 잇는 연결선(체계도의 가지 선, pdf-flow-ink.js rules)이 있으면 이어진 줄을 모두 한 표로 묶고, 선 자리를
// 칸 경계로 넣어 빈 칸 테두리로 그린다 — 대조군 2쪽 비전 체계도(11×25)와 같은 짜임. 선을 구운 그림은 그때 지운다.
import { child, remove, set } from './pdf-flow-styles.js';
import { makeTable } from './pdf-flow-tables.js';

const SNAP = 100;           // 1 pt 안의 경계는 같은 칸 경계로 본다
const ROW_GAP = 4000;       // 한 줄에 놓인 상자 사이 40 pt 까지 한 표
const STACK_GAP = 2400;     // 위아래 상자 줄 사이 24 pt 까지(사이에 글이 없을 때) 한 표
const MIN_SIDE = 2000;      // 20 pt 보다 작은 상자는 글머리 아이콘·번호 상자 — 그대로 둔다
const MAX_CELLS = 600;      // 칸 자리(행 × 열)가 이보다 많으면 표로 만들지 않는다
const PAD = 50;
const SIDES = ['left', 'right', 'top', 'bottom'];
const FACING = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
const readingOrder = (a, b) => a.y - b.y || a.x - b.x;

const rectOf = b => ({ x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 });
const lineRect = l => ({ x: l.x, y: l.y, w: l.end - l.x, h: l.h });
const within = (r, b, pad = PAD) => r.x >= b.x0 - pad && r.y >= b.y0 - pad && r.x + r.w <= b.x1 + pad && r.y + r.h <= b.y1 + pad;
const meets = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const same = (a, b) => Math.abs(a - b) <= SNAP;
const contains = (a, b) => a !== b && b.x0 >= a.x0 - PAD && b.y0 >= a.y0 - PAD && b.x1 <= a.x1 + PAD && b.y1 <= a.y1 + PAD &&
  (b.x1 - b.x0) * (b.y1 - b.y0) < (a.x1 - a.x0) * (a.y1 - a.y0);
const family = boxes => boxes.flatMap(b => [b, ...family(b.kids ?? [])]);
const sameEdge = (a, b) => a.color === b.color && a.width === b.width;

// 같은 자리의 채우기 경로와 선 경로(PDF 는 둘을 따로 그리기도 한다)를 상자 하나로.
function mergeBoxes(boxes) {
  const out = [];
  for (const b of boxes) {
    const twin = out.find(o => same(o.x0, b.x0) && same(o.y0, b.y0) && same(o.x1, b.x1) && same(o.y1, b.y1));
    if (!twin) { out.push({ ...b }); continue; }
    if (b.fill) twin.fill = b.fill;           // 나중에 그린 채우기가 보인다
    if (b.stroke) { twin.stroke = b.stroke; twin.width = b.width; }
    twin.opaque &&= b.opaque;
    twin.order = Math.max(twin.order ?? 0, b.order ?? 0);
  }
  return out;
}

// WASM 이 이 상자를 구운 그림·채운 사각(상자와 같은 자리, 바깥으로 선·번짐 6 pt 까지).
function paintsOf(box, objects) {
  return objects.filter(o => (o.node.tagName === 'hp:pic' || o.node.tagName === 'hp:rect') &&
    !child(o.node, 'hp:drawText') &&
    o.x <= box.x0 + PAD && o.y <= box.y0 + PAD && o.x + o.w >= box.x1 - PAD && o.y + o.h >= box.y1 - PAD &&
    o.x >= box.x0 - 600 && o.y >= box.y0 - 600 && o.x + o.w <= box.x1 + 600 && o.y + o.h <= box.y1 + 600);
}

// 연결선에서 나중에 그린 채운 상자에 가려진 부분을 뺀다(선 끝이 상자 안으로 조금 들어가 그려진 것 — 보이는 끝은 상자 변).
function clipRule(rule, boxes) {
  let parts = rule.segs.map(s => ({ ...s }));
  for (const b of boxes) {
    if (!b.fill || !b.opaque || (b.order ?? 0) < rule.order) continue;
    parts = parts.flatMap(s => {
      const upright = s.x0 === s.x1;
      const [a, z, at, lo, hi] = upright ? [s.y0, s.y1, s.x0, b.x0, b.x1] : [s.x0, s.x1, s.y0, b.y0, b.y1];
      const [c0, c1] = upright ? [b.y0, b.y1] : [b.x0, b.x1];
      if (at <= lo + PAD || at >= hi - PAD || c1 <= a || c0 >= z) return [s];
      const keep = [[a, Math.min(z, c0)], [Math.max(a, c1), z]].filter(([p, q]) => q - p > SNAP);
      return keep.map(([p, q]) => upright ? { x0: at, x1: at, y0: p, y1: q } : { y0: at, y1: at, x0: p, x1: q });
    });
  }
  return parts;
}
const onSeg = (x, y, s) => s.x0 === s.x1
  ? Math.abs(x - s.x0) <= PAD && y >= s.y0 - PAD && y <= s.y1 + PAD
  : Math.abs(y - s.y0) <= PAD && x >= s.x0 - PAD && x <= s.x1 + PAD;
const ends = s => [[s.x0, s.y0], [s.x1, s.y1]];
const touchBox = (s, b) => ends(s).some(([x, y]) => x >= b.x0 - PAD && x <= b.x1 + PAD && y >= b.y0 - PAD && y <= b.y1 + PAD);
// 끝이 다른 선 위에 있거나, 가로·세로가 엇갈린다(+ 꼴 — 두 목표 사이 가로선을 지나는 세로 줄기).
const crosses = (v, h) => v.x0 === v.x1 && h.y0 === h.y1 && v.x0 >= h.x0 - PAD && v.x0 <= h.x1 + PAD && h.y0 >= v.y0 - PAD && h.y0 <= v.y1 + PAD;
const segsTouch = (a, b) => ends(a).some(([x, y]) => onSeg(x, y, b)) || ends(b).some(([x, y]) => onSeg(x, y, a)) ||
  crosses(a, b) || crosses(b, a);

function snapEdges(values) {
  const out = [];
  for (const v of [...values].sort((a, b) => a - b)) if (!out.length || v - out.at(-1) > SNAP) out.push(v);
  return out;
}

// 상자 안 글의 단(가로로 겹치지 않는 글 묶음) 사이 경계. 단이 하나면 없음. 경계는 다음 단 글 바로 앞 —
// 앞 단(카드 번호 등)에 틈을 다 준다: 바꾼 글꼴이 PDF 보다 넓으면 한/글·편집기 모두 들여쓰기를 버리고 칸 왼쪽에 붙인다.
function columnCuts(lines) {
  const cols = [];
  for (const l of [...lines].sort((a, b) => a.x - b.x)) {
    const last = cols.at(-1);
    if (last && l.x < last.end) last.end = Math.max(last.end, l.end);
    else cols.push({ x: l.x, end: l.end });
  }
  return cols.slice(1).map((c, i) => Math.max(Math.round((cols[i].end + c.x) / 2), c.x - PAD));
}

// 칸 안 글줄이 위아래로만 쌓였는지(나란한 글 없음).
function stacked(lines) {
  const sorted = [...lines].sort(readingOrder);
  return sorted.every((l, i) => !i || l.y >= sorted[i - 1].y + sorted[i - 1].h - 1);
}

class Panels {
  constructor(page, objects, blockers) {
    this.page = page; this.objects = objects; this.blockers = blockers;
    this.removed = new Set();
    this.taken = new Set();
  }

  // 칸 모양: 채우기(종이와 같은 흰색은 투명) + 네 변 선.
  paint(box) {
    const fill = box.fill && box.fill !== '#FFFFFF' ? box.fill : null;
    const edges = box.stroke && box.width > 0
      ? Object.fromEntries(SIDES.map(s => [s, { color: box.stroke, width: box.width }]))
      : {};
    return { fill, edges };
  }

  borderFill(fill, edges) {
    const styles = this.page.styles;
    const list = SIDES.filter(s => edges[s]).map(s => ({ tag: 'hh:' + s + 'Border', ...edges[s] }));
    let id = 1;
    if (list.length) id = styles.cellFrame(1, list) ?? 1;
    if (fill) id = styles.cellFill(id, fill);
    return id;
  }

  // 상자를 칸으로 칠할 수 있는지 보고, 칠하면 구운 그림을 지우고 상자 안 장식(아이콘)을 글 앞으로 옮긴다.
  // 칸 안 그림이 글과 겹치면(차트 등) 칸으로 칠하지 않는다(그림을 글 앞에 둘 수 없다) — 구운 그림을 그대로 둔다.
  claim(box) {
    const paints = paintsOf(box, this.objects);
    const look = this.paint(box);
    const none = { fill: null, edges: {} };
    if (!look.fill && !Object.keys(look.edges).length) return none;
    // 구운 그림을 못 찾으면 원래 그림이 따로 남는다 — 칸으로 다시 칠하지 않는다.
    if (!paints.length) return none;
    const inner = this.objects.filter(o => !paints.includes(o) && !this.removed.has(o) && within(o, box) &&
      o.node.tagName !== 'hp:tbl');
    if (look.fill && inner.some(o => box.allLines.some(l => meets(o, lineRect(l))))) return none;
    for (const o of paints) { this.removed.add(o); remove(o.node); }
    if (look.fill) for (const o of inner) set(o.node, { textWrap: 'IN_FRONT_OF_TEXT' });
    return look;
  }

  // 상자 묶음(안쪽 상자까지) → 납작한 표 하나. 칸 경계 = 모든 상자 경계 + 상자 안 글 단 경계.
  // 먼저 칸 짜임을 다 맞춰 보고(맞지 않으면 아무것도 바꾸지 않고 null), 그다음 상자를 칠한다.
  table(group, loose = [], rules = []) {
    const boxes = family(group);
    const leaves = boxes.filter(b => !b.kids?.length);
    const parts = rules.flatMap(r => r.parts.map(s => ({ ...s, edge: { color: r.stroke, width: r.width } })));
    const xs = snapEdges([...boxes.flatMap(b => [b.x0, b.x1]), ...leaves.flatMap(b => columnCuts(b.lines)), ...parts.flatMap(s => [s.x0, s.x1])]);
    const ys = snapEdges([...boxes.flatMap(b => [b.y0, b.y1]), ...parts.flatMap(s => [s.y0, s.y1])]);
    const R = ys.length - 1, C = xs.length - 1;
    if (R < 1 || C < 1 || R * C > MAX_CELLS) return null;
    const col = v => xs.findIndex(e => same(e, v)), row = v => ys.findIndex(e => same(e, v));
    const at = new Map();
    for (const b of boxes) {
      const g = { c0: col(b.x0), c1: col(b.x1), r0: row(b.y0), r1: row(b.y1) };
      if (g.c0 < 0 || g.c1 <= g.c0 || g.r0 < 0 || g.r1 <= g.r0) return null;
      at.set(b, g);
    }
    // 칸 자리마다 가장 안쪽 상자.
    const owner = Array.from({ length: R }, () => Array(C).fill(null));
    for (const b of [...boxes].sort((p, q) => p.depth - q.depth)) {
      const g = at.get(b);
      for (let r = g.r0; r < g.r1; r++) for (let c = g.c0; c < g.c1; c++) owner[r][c] = b;
    }
    const grid = Array.from({ length: R }, () => Array(C).fill(null));
    const unit = (r0, r1, c0, c1, extra) => ({ row: r0, col: c0, span: r1 - r0, colSpan: c1 - c0,
      x: xs[c0], y: ys[r0], w: xs[c1] - xs[c0], h: ys[r1] - ys[r0], lines: [], ...extra });
    const put = cell => {
      for (let r = cell.row; r < cell.row + cell.span; r++) for (let c = cell.col; c < cell.col + cell.colSpan; c++) grid[r][c] = cell;
    };
    // 맨 안 상자: 상자 하나 = 칸 하나, 나란한 글이 있으면 단마다 칸(바깥 변만 상자 선).
    for (const b of leaves) {
      const g = at.get(b);
      for (let r = g.r0; r < g.r1; r++) for (let c = g.c0; c < g.c1; c++) if (owner[r][c] !== b) return null;
      const bounds = [...new Set([g.c0, ...columnCuts(b.lines).map(col).filter(i => i > g.c0 && i < g.c1), g.c1])].sort((p, q) => p - q);
      const parts = bounds.slice(1).map((c1, k) => unit(g.r0, g.r1, bounds[k], c1, { box: b,
        sides: { left: k === 0, right: k === bounds.length - 2, top: true, bottom: true } }));
      for (const l of b.lines) {
        const home = parts.find(p => l.x >= p.x - PAD && l.end <= p.x + p.w + PAD);
        if (!home) return null;
        home.lines.push(l);
      }
      parts.forEach(put);
    }
    // 빈 자리(틀 안·상자 사이): 한 칸씩, 그 안 글이 걸친 빈 칸은 한 칸으로 합친다(같은 틀 안 빈 칸끼리만).
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
      if (!grid[r][c]) put(unit(r, r + 1, c, c + 1, { box: owner[r][c], free: true }));
    }
    const freeLines = [...boxes.filter(b => b.kids?.length).flatMap(b => b.lines), ...loose];
    const lastAtMost = (edges, v) => edges.findLastIndex(e => e <= v + SNAP);
    const firstAtLeast = (edges, v) => edges.findIndex(e => e >= v - SNAP);
    for (const l of freeLines) {
      let g = { r0: lastAtMost(ys, l.y), r1: firstAtLeast(ys, l.y + l.h), c0: lastAtMost(xs, l.x), c1: firstAtLeast(xs, l.end) };
      if (g.r0 < 0 || g.c0 < 0 || g.r1 <= g.r0 || g.c1 <= g.c0) return null;
      let hit;
      for (;;) {
        hit = new Set();
        for (let r = g.r0; r < g.r1; r++) for (let c = g.c0; c < g.c1; c++) hit.add(grid[r][c]);
        const list = [...hit];
        if (list.some(x => !x.free || x.box !== list[0].box)) return null;
        const n = { r0: Math.min(...list.map(x => x.row)), r1: Math.max(...list.map(x => x.row + x.span)),
          c0: Math.min(...list.map(x => x.col)), c1: Math.max(...list.map(x => x.col + x.colSpan)) };
        if (n.r0 === g.r0 && n.r1 === g.r1 && n.c0 === g.c0 && n.c1 === g.c1) break;
        g = n;
      }
      const list = [...hit];
      const merged = unit(g.r0, g.r1, g.c0, g.c1, { box: list[0].box, free: true });
      merged.lines = [...list.flatMap(x => x.lines), l];
      put(merged);
    }
    const cells = [...new Set(grid.flat())];
    if (cells.some(c => c.lines.length > 1 && !stacked(c.lines))) return null;
    // 연결선 → 선 양쪽 칸의 변. 선이 칸 가운데를 지나면(합친 칸) 표로 만들지 않는다. 상자 칸은 바깥 변에만 받는다.
    const ruled = new Map();
    const mark = (cell, side, edge) => {
      if (!cell || (!cell.free && !cell.sides?.[side])) return;
      if (!ruled.has(cell)) ruled.set(cell, {});
      ruled.get(cell)[side] = edge;
    };
    for (const s of parts) {
      const upright = s.x0 === s.x1;
      const k = upright ? col(s.x0) : row(s.y0);
      const a = upright ? row(s.y0) : col(s.x0), z = upright ? row(s.y1) : col(s.x1);
      if (k < 0 || a < 0 || z <= a) return null;
      for (let i = a; i < z; i++) {
        const before = k > 0 ? (upright ? grid[i][k - 1] : grid[k - 1][i]) : null;
        const after = k < (upright ? C : R) ? (upright ? grid[i][k] : grid[k][i]) : null;
        if (before && before === after) return null;
        mark(before, upright ? 'right' : 'bottom', s.edge);
        mark(after, upright ? 'left' : 'top', s.edge);
      }
    }

    // 칠하기: 안쪽 상자부터(그 구운 그림이 지워진 뒤에 바깥 틀을 칠할 수 있는지 본다).
    const looks = new Map();
    for (const b of [...boxes].sort((p, q) => q.depth - p.depth)) looks.set(b, this.claim(b));
    for (const r of rules) for (const o of r.paints) if (!this.removed.has(o)) { this.removed.add(o); remove(o.node); }
    const own = new Map();
    for (const cell of cells) {
      const look = cell.box ? looks.get(cell.box) : null;
      const edges = {};
      if (look && cell.sides) for (const s of SIDES) if (cell.sides[s] && look.edges[s]) edges[s] = look.edges[s];
      if (look && cell.free) {
        const g = at.get(cell.box);
        const on = { left: cell.col === g.c0, right: cell.col + cell.colSpan === g.c1, top: cell.row === g.r0, bottom: cell.row + cell.span === g.r1 };
        for (const s of SIDES) if (on[s] && look.edges[s]) edges[s] = look.edges[s];
      }
      for (const [s, e] of Object.entries(ruled.get(cell) ?? {})) edges[s] ??= e;
      own.set(cell, edges);
    }
    // 맞닿은 칸의 선을 이 칸 변에도 — 그 변의 이웃이 모두 같은 선일 때만(한/글·편집기 모두 칸마다 제 테두리를 그린다).
    for (const cell of cells) {
      const edges = { ...own.get(cell) };
      for (const s of SIDES) {
        if (edges[s]) continue;
        const across = [];
        if (s === 'left' || s === 'right') {
          const c = s === 'left' ? cell.col - 1 : cell.col + cell.colSpan;
          if (c < 0 || c >= C) continue;
          for (let r = cell.row; r < cell.row + cell.span; r++) across.push(grid[r][c]);
        } else {
          const r = s === 'top' ? cell.row - 1 : cell.row + cell.span;
          if (r < 0 || r >= R) continue;
          for (let c = cell.col; c < cell.col + cell.colSpan; c++) across.push(grid[r][c]);
        }
        const facing = across.map(n => own.get(n)[FACING[s]]);
        if (facing.every(e => e && sameEdge(e, facing[0]))) edges[s] = facing[0];
      }
      const look = cell.box ? looks.get(cell.box) : null;
      cell.borderFill = this.borderFill(look?.fill ?? null, edges);
      cell.lines.sort(readingOrder);
    }
    cells.sort((a, b) => a.row - b.row || a.col - b.col);
    for (const l of [...boxes.flatMap(b => b.lines), ...loose]) this.taken.add(l);
    return makeTable(this.page, { x: xs[0], y: ys[0], w: xs[C] - xs[0], h: ys[R] - ys[0] }, R, C, cells);
  }

  // 뿌리 상자들을 표 묶음으로: 같은 줄(위·아래 끝 같음)에 놓인 상자는 한 줄, 바깥 끝과 칸 경계가 맞는 줄끼리는
  // 쌓는다(한쪽이 상자 하나뿐이어도). 다른 상자를 품은 틀은 혼자 표. 묶음 사이 글은 본문으로 남는다.
  // 글 없는 상자(blanks — 표 머리 줄의 빈 칸 바탕 등)는 이웃 상자에 맞닿을 때만 그 줄에 든다.
  // 연결선(rules — 가려진 부분을 뺀 parts)이 둘 넘는 묶음을 이으면 그 묶음들을 한 표로(선은 빈 칸 테두리). 그 표가
  // 안 되면 묶음마다 따로 표.
  arrange(roots, blanks, lines, rules = [], all = []) {
    const tables = [];
    const leaves = [...roots.filter(b => !b.kids?.length), ...blanks].sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0);
    const rows = [];
    for (const b of leaves) {
      const row = rows.find(r => same(r[0].y0, b.y0) && same(r[0].y1, b.y1) && b.x0 >= r.at(-1).x1 - PAD &&
        b.x0 - r.at(-1).x1 <= (b.blank || r.at(-1).blank ? SNAP : ROW_GAP));
      if (row) row.push(b); else rows.push([b]);
    }
    for (const row of rows) while (row.length && row.at(-1).blank) row.pop();
    for (let i = rows.length - 1; i >= 0; i--) {
      while (rows[i].length && rows[i][0].blank) rows[i].shift();
      if (!rows[i].length) rows.splice(i, 1);
    }
    const edges = row => snapEdges(row.flatMap(b => [b.x0, b.x1]));
    // 바깥 양 끝이 맞는 줄끼리 쌓는다(안쪽 나눔은 달라도 된다 — 대조군은 4칸 줄 아래 3칸 줄도 한 표).
    const fits = (a, b) => {
      const ea = edges(a), eb = edges(b);
      return same(ea[0], eb[0]) && same(ea.at(-1), eb.at(-1));
    };
    const stacks = [];
    for (const row of rows.sort((a, b) => a[0].y0 - b[0].y0)) {
      const last = stacks.at(-1), above = last?.at(-1);
      const gapTop = above?.[0].y1, gapBottom = row[0].y0;
      const between = above && lines.some(l => l.y < gapBottom && l.y + l.h > gapTop &&
        l.end > edges(row)[0] && l.x < edges(row).at(-1));
      if (above && gapBottom - gapTop >= 0 && gapBottom - gapTop <= STACK_GAP && !between && fits(above, row)) last.push(row);
      else stacks.push([row]);
    }
    // 연결선으로 이어진 쌓음 묶음. 선 끝이 쌓음 밖 상자(틀·안쪽 상자·떨어진 빈 상자)에 닿으면 그 선은 쓰지 않는다.
    const stackOf = new Map();
    stacks.forEach((stack, i) => { for (const b of stack.flat()) stackOf.set(b, i); });
    const used = rules.filter(r => r.parts.length && r.parts.every(seg => all.every(b => !touchBox(seg, b) || stackOf.has(b))));
    const up = [...stacks.keys(), ...used.map((_, i) => stacks.length + i)];
    const find = i => (up[i] === i ? i : (up[i] = find(up[i])));
    const join = (i, j) => { up[find(i)] = find(j); };
    used.forEach((r, i) => {
      for (const seg of r.parts) for (const [b, k] of stackOf) if (touchBox(seg, b)) join(stacks.length + i, k);
      used.forEach((o, j) => { if (j > i && r.parts.some(a => o.parts.some(b => segsTouch(a, b)))) join(stacks.length + i, stacks.length + j); });
    });
    const comps = new Map();
    for (let i = 0; i < up.length; i++) {
      const c = find(i);
      if (!comps.has(c)) comps.set(c, { stacks: [], rules: [] });
      if (i < stacks.length) comps.get(c).stacks.push(stacks[i]); else comps.get(c).rules.push(used[i - stacks.length]);
    }
    const build = (group, ruleList = [], parts = null) => {
      const x0 = Math.min(...group.map(b => b.x0)), x1 = Math.max(...group.map(b => b.x1));
      const y0 = Math.min(...group.map(b => b.y0)), y1 = Math.max(...group.map(b => b.y1));
      const owned = new Set(group.flatMap(b => b.allLines));
      const loose = lines.filter(l => !owned.has(l) && within(lineRect(l), { x0, y0, x1, y1 }));
      return { group, rules: ruleList, parts, x0, y0, x1, y1, owned, loose };
    };
    const groups = [];
    for (const c of comps.values()) {
      if (c.stacks.length > 1) groups.push(build(c.stacks.flat(2), c.rules, c.stacks.map(stack => stack.flat())));
      else for (const stack of c.stacks) groups.push(build(stack.flat()));
    }
    for (const b of roots.filter(b => b.kids?.length)) groups.push(build([b]));
    // 본문은 위에서 아래로 쌓인다 — 표와 같은 높이 띠에 다른 글·표·상자 묶음이 나란히 있으면 둘이 위아래로 밀린다.
    // 그런 묶음은 표로 만들지 않는다(상자는 그림 그대로, 글은 본문 규칙 그대로).
    const band = (a, y0, y1) => a.y0 < y1 - PAD && y0 < a.y1 - PAD;
    const alone = (g, pool) => !pool.some(o => o !== g && band(g, o.y0, o.y1)) &&
      !this.blockers.some(t => band(g, t.y, t.y + t.h)) &&
      !lines.some(l => !g.owned.has(l) && !g.loose.includes(l) && band(g, l.y, l.y + l.h));
    const place = (g, pool) => {
      const t = alone(g, pool) ? this.table(g.group, g.loose, g.rules) : null;
      if (t) { tables.push(t); return; }
      if (!g.parts) return;
      // 이은 표가 안 되면 묶음마다(연결선은 그림 그대로).
      const split = g.parts.map(part => build(part));
      const rest = [...pool.filter(o => o !== g), ...split];
      for (const part of split) place(part, rest);
    };
    for (const g of groups) place(g, groups);
    return tables;
  }
}

/**
 * 쪽의 상자를 표로. lines = 아직 본문인 가로 글줄, objects = 쪽 기준 개체, boxes = PDF 벡터 상자,
 * blockers = 이미 표인 자리(WASM 표·격자 — 겹치는 상자는 그대로 둔다).
 * 돌려줌: { tables(블록), taken(표로 옮긴 글줄), removed(지운 구운 그림) }.
 */
export function boxTables(page, lines, objects, boxes, blockers, rules = []) {
  const paper = page.paperWidth * page.height;
  const merged = mergeBoxes(boxes);
  let cand = merged.filter(b => b.opaque && (b.fill || b.stroke) &&
    b.x1 - b.x0 >= MIN_SIDE && b.y1 - b.y0 >= MIN_SIDE && (b.x1 - b.x0) * (b.y1 - b.y0) < paper * 0.5 &&
    !blockers.some(t => meets(rectOf(b), t)));
  // 포함도 떨어짐도 아닌 겹침은 어느 쪽도 표로 만들지 않는다.
  const crossing = new Set();
  for (const a of cand) for (const b of cand) {
    if (a !== b && meets(rectOf(a), rectOf(b)) && !contains(a, b) && !contains(b, a)) { crossing.add(a); crossing.add(b); }
  }
  cand = cand.filter(b => !crossing.has(b));
  for (const b of cand) {
    b.parent = cand.filter(o => contains(o, b)).sort((p, q) => (p.x1 - p.x0) * (p.y1 - p.y0) - (q.x1 - q.x0) * (q.y1 - q.y0))[0] || null;
    b.allLines = lines.filter(l => within(lineRect(l), b));
  }
  for (const b of cand) b.kids = cand.filter(k => k.parent === b);
  // 상자 바로 안 글(안쪽 상자 글 제외). 글 줄 높이의 1.6배도 안 되는 상자는 글자 바탕(강조 띠)이라 두지 않는다.
  const keep = b => {
    b.kids = b.kids.filter(keep);
    const nested = new Set(b.kids.flatMap(k => k.allLines));
    b.lines = b.allLines.filter(l => !nested.has(l));
    const tall = Math.max(0, ...b.allLines.map(l => l.h));
    return (b.allLines.length > 0 && b.y1 - b.y0 >= 1.6 * tall) || b.kids.length > 0;
  };
  const roots = cand.filter(b => !b.parent).filter(keep);
  const blanks = cand.filter(b => !b.parent && !b.allLines.length && !b.kids.length).map(b => Object.assign(b, { blank: true, lines: [], depth: 0 }));
  const setDepth = (b, d) => { b.depth = d; for (const k of b.kids) setDepth(k, d + 1); };
  for (const b of roots) setDepth(b, 0);
  if (!roots.length) return { tables: [], taken: new Set(), removed: new Set() };
  // 연결선: 구운 그림(얇은 사각·꺾인 선 그림)을 찾은 것만. 상자의 구운 그림이거나 다른 선과 그림을 나눠 쓰면 쓰지 않는다.
  const boxPaints = new Set(merged.flatMap(b => paintsOf(b, objects)));
  let links = rules.filter(r => r.opaque && !blockers.some(t => meets(rectOf(r), t)))
    .map(r => ({ ...r, parts: clipRule(r, merged), paints: paintsOf(r, objects).filter(o => !boxPaints.has(o)) }))
    .filter(r => r.paints.length);
  links = links.filter(r => !links.some(o => o !== r && o.paints.some(p => r.paints.includes(p))));
  const panels = new Panels(page, objects, blockers);
  const tables = panels.arrange(roots, blanks, lines, links, cand);
  return { tables, taken: panels.taken, removed: panels.removed };
}
