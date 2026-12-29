// [hwpx-cowork] 2026-12-28 디자인 쪽(카드뉴스·포스터·보고서 표지): 종이 전체를 덮는 바탕 위에 도형·그림·글을 얹은 쪽.
//   보통 쪽 해석(page.js structure)은 맞닿은 상자를 한 표로 묶는다 — 카드뉴스는 바탕 상자까지 묶여 쪽 크기 표가 되고, 그 표가 다음 쪽 표와 이어져
//   126행 × 112열(5쪽 높이) 표 하나가 되면서 떠 있는 개체가 한 쪽에 몰렸다. 여기서는 바탕·상자·도형을 PDF 그리기 차례 그대로 그리기 개체로 두고,
//   줄·칸이 고르게 찬 것만 표로, 옆에 다른 글이 없는 글 줄은 본문 문단으로, 나머지 글은 글상자로 만든다.
import { clusters, touches } from './vector.js';
import { buildLines } from './text.js';
import { structure, tidy, topOf, lineOf } from './page.js';

const width = b => b.x1 - b.x0, height = b => b.y1 - b.y0;
const meet = (a, b) => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
const bbox = l => ({ x0: Math.min(...l.map(o => o.x0)), y0: Math.min(...l.map(o => o.y0)), x1: Math.max(...l.map(o => o.x1)), y1: Math.max(...l.map(o => o.y1)) });
const isWhite = c => /^#F[EF]F[EF]F[EF]$/i.test(c || '');
const plain = s => [...String(s || '').replace(/\s/g, '')].length;

/** 종이를 통째로 덮는 색 상자·그러데이션·그림이 있나(흰 상자는 세지 않는다 — 여러 프로그램이 흰 종이를 먼저 칠한다) */
export function hasCover(p) {
  const big = b => width(b) >= 0.97 * p.width && height(b) >= 0.97 * p.height;
  const paper = { x0: 0, y0: 0, x1: p.width, y1: p.height };
  return p.boxes.some(b => b.fill && !isWhite(b.fill) && (b.alpha ?? 1) >= 0.5 && big(meet(b, paper))) ||
    p.arts.some(a => a.grad && !a.grad.mask && big(meet(a.box, paper)));
}
/** 종이 왼쪽 끝에서 오른쪽 끝까지 닿고 위나 아래 끝에 붙은 색 띠 */
const hasBleed = p => p.boxes.some(b => b.fill && !isWhite(b.fill) && b.x0 <= 50 && b.x1 >= p.width - 50 && (b.y0 <= 50 || b.y1 >= p.height - 50) && height(b) >= 0.08 * p.height);
/** 디자인 문서: 쪽 절반 이상이 종이를 덮는 바탕을 가진 묶음 */
export function isDesignDoc(pages) { return pages.length > 0 && pages.filter(hasCover).length >= 0.5 * pages.length; }
/** [hwpx-cowork] 2026-12-29 발표 프로그램이 만든 PDF 인가(만든 프로그램 이름) — 슬라이드는 모든 것이 제자리인 매체라 흰 바탕이어도 디자인 문서로 푼다. 본문으로 흘리면 옆에 놓인 표·상자가 아래로 쌓여
 *  쪽이 넘치고(만족도 보고 16장 → 18쪽) 쪽을 두르는 둥근 틀이 내용 전체를 담은 표가 되어 옆으로 밀렸다(카드뉴스 11·15쪽) */
export const isSlideDoc = meta => /power\s?point|keynote|impress|google slides|한쇼|hanshow|\bcanva\b/i.test(`${meta?.Creator || ''} ${meta?.Producer || ''}`);
export const isDesignPage = p => hasCover(p) || hasBleed(p);
/** 보통 해석이 쪽 크기 표를 만들었나 — 표지처럼 바탕까지 칸이 된 쪽 */
export function paperTable(s, W, H) { return s.tables.some(t => t.x1 - t.x0 >= 0.97 * W && t.y1 - t.y0 >= 0.97 * H); }

/**
 * 디자인 쪽 → { tables, lines, floats }(page.js structure 와 같은 꼴). flowText=false 면 본문 문단을 만들지 않는다(보통 문서에 낀 표지).
 */
export async function designStructure(page, { flowText = true } = {}) {
  const W = page.width, H = page.height, paper = { x0: 0, y0: 0, x1: W, y1: H };
  const lines = buildLines(page.chars);
  page.spaceVotes = lines.reduce((v, l) => [v[0] + (l.spaceVotes?.[0] || 0), v[1] + (l.spaceVotes?.[1] || 0)], [0, 0]);
  const segs = lines.flatMap(l => l.segs.map(s => ({ l, s, x0: s.x0, x1: s.x1, y0: topOf(l), y1: l.y + 0.2 * l.size, cx: (s.x0 + s.x1) / 2, cy: l.y - 0.35 * l.size, n: plain(s.text) })));
  const { rules, boxes } = tidy(page.rules, page.boxes, page.images);
  const inside = (b, x, y, pad = 0) => x >= b.x0 - pad && x <= b.x1 + pad && y >= b.y0 - pad && y <= b.y1 + pad;
  // 1) 진짜 표: 종이 폭 상자를 뺀 선·상자 덩이 가운데 칸이 고르게 찬 것(막대그래프·정보 상자는 칸이 거의 비어 표가 아니다)
  const tables = [], used = new Set(), taken = new Set();
  const items = [...boxes.filter(b => width(b) < 0.97 * W).map(b => ({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, o: b, box: true })),
    ...rules.map(r => ({ x0: Math.min(r.x0, r.x1), y0: Math.min(r.y0, r.y1), x1: Math.max(r.x0, r.x1), y1: Math.max(r.y0, r.y1), o: r }))];
  for (const list of clusters(items, 160)) {
    const c = bbox(list), inText = segs.filter(t => inside(c, t.cx, t.cy, 60));
    if (list.length < 6 || inText.length < 6 || page.rot.some(r => inside(c, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2))) continue;
    const chars = new Set(inText.flatMap(t => t.s.chars));
    let s;
    try {
      s = structure({ index: page.index, width: W, height: H, chars: page.chars.filter(q => chars.has(q) || (q.space && inside(c, q.x, q.y))), rot: [], rules: list.filter(i => !i.box).map(i => i.o), boxes: list.filter(i => i.box).map(i => i.o),
        diags: [], hatches: [], shapes: [], arts: [], images: [] });
    } catch { continue; }
    const t = s.tables.length === 1 ? s.tables[0] : null;
    if (!t) continue;
    const full = t.cells.filter(k => k.texts.length).length, rows = t.ys.length - 1, cols = t.xs.length - 1;
    if (rows < 3 || cols < 2 || full < 0.6 * t.cells.length) continue;
    // [hwpx-cowork] 2026-12-29 칸 경계를 넘는 곡선·사선·도형(30pt 넘는 것, 표 전체를 덮는 바탕은 빼고)이 얹혀 있으면 그래프다(눈금선 + 축 글이 표로 보인 것 — 표가 되면 흰 칸이 꺾은선을 덮고 눈금선은 사라졌다: 시험 문서 8쪽)
    const cuts = b => Math.max(b.x1 - b.x0, b.y1 - b.y0) > 3000 && !(b.x0 <= c.x0 + 100 && b.y0 <= c.y0 + 100 && b.x1 >= c.x1 - 100 && b.y1 >= c.y1 - 100) &&
      (t.xs.slice(1, -1).some(x => b.x0 < x - 200 && b.x1 > x + 200) || t.ys.slice(1, -1).some(y => b.y0 < y - 200 && b.y1 > y + 200)) && inside(c, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
    if ([...page.arts.map(a => a.box), ...page.shapes.map(a => a.box), ...page.diags.map(d => ({ x0: Math.min(d.x0, d.x1), y0: Math.min(d.y0, d.y1), x1: Math.max(d.x0, d.x1), y1: Math.max(d.y0, d.y1) }))].some(cuts)) continue;
    t.design = true;
    t.z = Math.min(...list.map(i => i.o.z ?? 0));
    tables.push(t);
    // 표 넓이의 절반을 넘는 바탕 상자는 표 뒤 사각형으로도 둔다(칸 채움은 흰 칸을 빼므로 뒤 그림이 비친다)
    for (const i of list) if (!(i.box && i.o.fill && width(i.o) * height(i.o) >= 0.5 * width(c) * height(c))) used.add(i.o);
    for (const u of inText) taken.add(u);
    for (const l of s.lines) for (const q of l.segs) for (const u of inText) if (q.chars.some(ch => u.s.chars.includes(ch))) taken.delete(u);   // 표가 받지 못한 글
  }
  // 2) 나머지 벡터·그림: PDF 그리기 차례대로. 곡선 경로는 이어 그린 맞닿은 것끼리만 그림 한 장(차례가 바뀌면 앞뒤가 틀어진다)
  const draw = [];
  for (const b of boxes) if (!used.has(b)) draw.push({ kind: 'rect', ...b });
  for (const r of rules) if (!used.has(r)) draw.push({ kind: 'line', ...r });
  for (const d of page.diags) draw.push({ kind: 'line', ...d });
  for (const h of page.hatches) draw.push({ kind: 'rect', x0: h.x0, y0: h.y0, x1: h.x1, y1: h.y1, fill: null, hatch: { style: h.style, color: h.color }, stroke: null, lw: 0, z: h.z });
  for (const s of page.shapes) draw.push({ kind: s.kind, ...s, x0: s.box.x0, y0: s.box.y0, x1: s.box.x1, y1: s.box.y1 });
  for (const a of page.arts) draw.push({ kind: 'art', x0: a.box.x0, y0: a.box.y0, x1: a.box.x1, y1: a.box.y1, z: a.z, path: a });
  for (const im of page.images) draw.push({ kind: 'image', ...im.box, z: im.z, image: im });
  draw.sort((a, b) => a.z - b.z);
  const floats = [];
  let run = [];                                                            // 지금 이어지는 그림 덩이들
  const span = d => ({ x0: Math.min(d.x0, d.x1), y0: Math.min(d.y0, d.y1), x1: Math.max(d.x0, d.x1), y1: Math.max(d.y0, d.y1) });
  for (const d of draw) {
    const b = span(d), out = b.x0 < -50 || b.y0 < -50 || b.x1 > W + 50 || b.y1 > H + 50;
    if (b.x1 < 0 || b.y1 < 0 || b.x0 > W || b.y0 > H || (width(b) < 30 && height(b) < 30)) continue;      // 종이 밖·점
    if (d.kind === 'image') {
      let im = d.image;
      if (im.bin && im.paper && (im.bin.box.x0 < -50 || im.bin.box.y0 < -50 || im.bin.box.x1 > W + 50 || im.bin.box.y1 > H + 50)) { const bin = await im.paper(); if (!bin) continue; im = { ...im, bin }; }
      run = [];
      if (im.bin) floats.push({ kind: 'image', ...im.bin.box, z: d.z, image: im });
      continue;
    }
    const src = d.kind === 'art' ? d.path : d.src, small = width(b) <= 1500 && height(b) <= 1500;
    const near = run.filter(g => touches(g, b, 100));
    // 종이 밖으로 나간 도형은 종이만큼만 그린 그림으로(한/글은 종이 밖 개체를 안으로 밀어 넣는다)
    if (src && (d.kind === 'art' || (out && d.kind !== 'line') || (small && near.length && d.kind !== 'rect'))) {
      const item = { kind: 'art', path: { ...src, clipOn: 1 }, z: d.z };
      const vis = src.clip ? meet(b, src.clip) : b;
      if (width(vis) <= 0 && height(vis) <= 0) continue;
      if (near.length) {
        const g = near[0];
        for (const o of near.slice(1)) { g.items.push(...o.items); Object.assign(g, bbox([g, o])); run.splice(run.indexOf(o), 1); floats.splice(floats.indexOf(o), 1); }
        g.items.push(item); Object.assign(g, bbox([g, vis]));
      } else { const g = { kind: 'art', ...vis, z: d.z, items: [item], cut: paper }; run.push(g); floats.push(g); }
      continue;
    }
    run = [];
    floats.push(out && d.kind === 'rect' ? { ...d, ...meet(b, paper) } : d);
  }
  for (const f of floats) f.design = true;
  // 3) 글: 같은 높이에 다른 글(4자 넘는 것)이나 표가 없고 8자 이상인 조각 = 본문 문단. 나머지(번호·그래프 이름·단추 글)는 글상자
  const rest = [], free = segs.filter(t => !taken.has(t));
  const charZ = s => { const zs = s.chars.map(c => c.z).filter(z => z != null); return zs.length ? Math.min(...zs) : 9000; };
  for (const t of free) {
    const lap = o => Math.min(t.y1, o.y1) - Math.max(t.y0, o.y0) > 0.2 * Math.min(t.y1 - t.y0, o.y1 - o.y0);
    const one = lineOf(t.l, [t.s]);
    if (flowText && t.n >= 8 && !segs.some(o => o !== t && o.n > 4 && lap(o)) && !tables.some(lap)) { rest.push(one); continue; }
    floats.push(textBox(one, charZ(t.s)));
  }
  for (const r of page.rot) floats.push({ kind: 'textart', x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1, z: 9500, rot: r });
  return { tables, lines: rest.sort((a, b) => a.y - b.y), floats, design: true };
}
const textBox = (one, z) => ({ kind: 'textbox', x0: one.x0, y0: topOf(one), x1: one.x1, y1: topOf(one) + Math.round(one.size * 1.2), z, line: one, design: true });
/** 본문 위 끝(쪽들의 다수결)보다 3pt 넘게 위에 있는 글 줄은 제자리 글상자로 — 문단으로 두면 높이 없는 줄에 눌려 다음 글과 겹친다(시험 문서 표지의 맨 윗줄) */
export function boxAbove(s, top) {
  const off = s.lines.filter(l => topOf(l) < top - 300);
  if (!off.length) return;
  s.lines = s.lines.filter(l => !off.includes(l));
  for (const l of off) for (const g of l.segs) s.floats.push({ ...textBox(lineOf(l, [g]), Math.min(...g.chars.map(c => c.z ?? 9000))), design: false });
}
/** 본문 왼쪽 여백보다 왼쪽에서 시작하는 글 줄은 글상자로(문단은 여백 밖으로 나갈 수 없다) */
export function boxOutside(s, left) {
  if (!s.design) return;
  const off = s.lines.filter(l => l.x0 < left - 30);
  s.lines = s.lines.filter(l => !off.includes(l));
  for (const l of off) s.floats.push(textBox(l, Math.min(...l.segs.flatMap(q => q.chars.map(c => c.z ?? 9000)))));
}
