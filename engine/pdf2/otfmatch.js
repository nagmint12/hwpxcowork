// [hwpx-cowork] 2026-12-30 글자 그림의 글꼴 알아내기 — Word·PowerPoint 는 넣을 수 없는 OTF(CFF) 글꼴의 글을 낱말마다 그림(600dpi 1비트 가림)으로 넣고 글꼴 이름을 남기지 않는다.
// 글은 구조 태그에서 안다(tagtext.js). 그 글을 표(otfshapes.js — 생성물)의 글꼴로 놓았을 때의 잉크와 실제 가림을 견준다. PC 의 글꼴 파일은 읽지 않는다(웹판에서도 돈다).
// 실측(이 PC 의 OTF 15개 × Word·PowerPoint):
//  · 그림 높이 = 그 글꼴의 줄 높이(OS/2 winAscent + winDescent) × 글자 크기, 1px 안 → 글꼴마다 글자 크기가 하나로 정해진다. 기준선은 위에서 winAscent, 첫 글자의 펜 자리는 그림의 왼쪽 끝.
//  · 굵은체가 없는 글꼴의 굵게는 가로로만 0.013~0.036em 번지고 글자마다 0.015~0.024em 넓어진다. 기울임 흉내는 기준선에서 SLANT 만큼 눕는다.
// 낱말 하나로 정하지 않는다: 같은 크기의 그림을 모아 함께 정하고, 거리·2등과의 차이·글자 수가 모자라면 정하지 않는다(예전 그대로).
import { SHAPE_CHARS, SHAPE_FACES } from './otfshapes.js';

const D64 = new Int16Array(128).fill(-1); [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_'].forEach((c, i) => { D64[c.charCodeAt(0)] = i; });
export const SLANT = 0.178, G = 5;
let AT = null;
class Face {
  constructor([name, ps, bold, space, asc, desc, data]) { Object.assign(this, { name, ps, bold: !!bold, space, asc, desc, data, L: (asc + desc) / 1000, syn: bold || /(ExtraBold|Black)$/.test(ps) ? [1, 0] : /SemiBold$/.test(ps) ? [.005, .02] : /^Pretendard/.test(name) ? [.007, .026] : [.02, .042], at: null, memo: new Map() }); }
  /** 글자의 재기 값(em). 표에 없으면 null */
  get(ch) {
    let g = this.memo.get(ch); if (g !== undefined) return g;
    if (!this.at) { const a = this.at = new Int32Array(AT.size).fill(-1); for (let i = 0, p = 0; i < a.length; i++) if (this.data[p] === '~') p++; else { a[i] = p; p += 14 + G * G; } }
    const i = AT.get(ch), p = i === undefined ? -1 : this.at[i]; g = null;
    if (p >= 0) {
      const n = k => D64[this.data.charCodeAt(p + 2 * k)] * 64 + D64[this.data.charCodeAt(p + 2 * k + 1)], grid = new Float64Array(G * G); let s = 0; for (let k = 0; k < G * G; k++) s += grid[k] = D64[this.data.charCodeAt(p + 14 + k)];
      const area = n(5) / 4000; for (let k = 0; k < G * G; k++) grid[k] *= area / (s || 1);   // 칸마다의 넓이(em²)
      g = { adv: n(0) / 1000, x0: n(1) / 1000 - .5, y0: n(2) / 1000 - .5, x1: n(3) / 1000 - .5, y1: n(4) / 1000 - .5, area, run: n(6) / 800, grid };
    }
    this.memo.set(ch, g); return g;
  }
}
let FACES = null;
export const shapeFaces = () => { if (!FACES) { AT = new Map([...SHAPE_CHARS].map((c, i) => [c, i])); FACES = SHAPE_FACES.map(f => new Face(f)); } return FACES; };

/** 가림(폭·높이·글자인 화소) → 재기 자료: 줄마다 왼쪽부터 쌓은 잉크 수, 잉크 위·아래 */
export function maskOf(W, H, on) {
  const S = W + 1, sum = W < 65536 ? new Uint16Array(S * H) : new Uint32Array(S * H); let y0 = H, y1 = -1, area = 0;
  for (let y = 0; y < H; y++) { let n = 0; for (let x = 0; x < W; x++) { if (on(x, y)) n++; sum[y * S + x + 1] = n; } if (n) { if (y < y0) y0 = y; y1 = y; area += n; } }
  return { W, H, sum, y0, y1: y1 + 1, area, seg: new Map() };
}
/** 가로 번짐(굵은체 흉내) 걷어 내기: 가로로 이어진 잉크마다 오른쪽에서 px 만큼 덜어 낸 가림 */
function thinner(m, px) {
  const memo = m.thin ||= new Map(); let r = memo.get(px); if (r) return r; const S = m.W + 1;
  r = maskOf(m.W, m.H, (x, y) => x + px < m.W && m.sum[y * S + x + px + 1] - m.sum[y * S + x] === px + 1); memo.set(px, r); return r;
}
/** 글자가 놓인 자리 [왼쪽, 오른쪽, 세로로 빈 틈…] — k 만큼 눕힌 글은 세워서 본다(x 는 기준선 줄 base 에서의 자리) */
function spread(m, k, base) {
  const key = k ? base : 'up'; let r = m.seg.get(key); if (r) return r;
  const off = Math.ceil(k * m.H) + 2, n = m.W + 2 * off, col = new Uint8Array(n), S = m.W + 1;
  for (let y = m.y0; y < m.y1; y++) { const sh = off - Math.round(k * (base - y)); for (let x = 0, p = y * S; x < m.W; x++) if (m.sum[p + x + 1] !== m.sum[p + x]) col[x + sh] = 1; }
  let a = 0, b = n; while (a < n && !col[a]) a++; while (b > a && !col[b - 1]) b--;
  const gaps = []; for (let x = a, s = -1; x < b; x++) { if (!col[x]) { if (s < 0) s = x; } else if (s >= 0) { gaps.push([s - off, x - off]); s = -1; } }
  r = { a: a - off, b: b - off, gaps }; m.seg.set(key, r); return r;
}
/** 낱말마다의 자리: 글꼴의 폭으로 어림한 낱말 사이에 가장 가까운 빈 틈으로 가른다('1' 뒤의 틈이 빈칸보다 넓은 글꼴이 있어 넓은 틈부터 고르지 않는다) */
function segments(m, k, base, gs, space) {
  const { a, b, gaps } = spread(m, k, base); if (gs.length === 1) return [[a, b]];
  const ends = []; let x = 0; for (const w of gs) { const s = x + w[0].x0; for (const g of w) x += g.adv; ends.push([s, x - w.at(-1).adv + w.at(-1).x1]); x += space; }
  const z = (b - a) / (ends.at(-1)[1] - ends[0][0]), at = v => a + (v - ends[0][0]) * z, out = []; let left = a, from = 0;
  for (let w = 1; w < gs.length; w++) { const c = (at(ends[w - 1][1]) + at(ends[w][0])) / 2; let q = -1; for (let i = from; i < gaps.length; i++) if (q < 0 || Math.abs((gaps[i][0] + gaps[i][1]) / 2 - c) < Math.abs((gaps[q][0] + gaps[q][1]) / 2 - c)) q = i; if (q < 0) return []; out.push([left, gaps[q][0]]); left = gaps[q][1]; from = q + 1; }
  out.push([left, b]); return out;
}
/** 상자 안의 잉크 수. 칸 경계는 소수 자리까지 나눠 센다 */
const upto = (m, y, x) => { if (x <= 0) return 0; const S = m.W + 1; if (x >= m.W) return m.sum[y * S + m.W]; const i = x | 0, p = y * S + i; return m.sum[p] + (m.sum[p + 1] - m.sum[p]) * (x - i); };

const LATIN = /[!-~‘’“”]/;
/** 글자 하나를 펜 자리 at(em)·기준선 base(줄)에 놓았을 때 5×5 칸 잉크의 차이 ÷ 글자 넓이 */
function shape(m, g, at, base, e, k, ey = e) {
  const x0 = (at + g.x0) * e, wd = (g.x1 - g.x0) * e, yt = base - g.y1 * ey, ht = (g.y1 - g.y0) * ey, got = new Float64Array(G * G), vals = new Float64Array(G);
  for (let y = Math.max(0, Math.floor(yt)), last = Math.min(m.H, Math.ceil(yt + ht)); y < last; y++) {
    const sh = k * (base - y - .5); let p = upto(m, y, x0 + sh); for (let c = 0; c < G; c++) { const q = upto(m, y, x0 + wd * (c + 1) / G + sh); vals[c] = q - p; p = q; }
    for (let r = Math.max(0, Math.floor((y - yt) / ht * G)); r < G && yt + ht * r / G < y + 1; r++) { const f = Math.min(y + 1, yt + ht * (r + 1) / G) - Math.max(y, yt + ht * r / G); if (f > 0) for (let c = 0; c < G; c++) got[r * G + c] += vals[c] * f; }
  }
  let diff = 0; for (let c = 0; c < G * G; c++) diff += Math.abs(got[c] / e / ey - g.grid[c]); return diff / g.area;
}

/** 글 text 를 글꼴 face, 크기 e(px/em) 로 놓은 것과의 거리. 못 놓으면 null. { cost, n, area, gap(글자 사이 더해진 폭 em), base(기준선 줄), pens } */
export function distance(m, text, face, e, { slant = 0, bold = 0, limit = 9 } = {}) {
  const words = text.split(' ').filter(Boolean), gs = words.map(w => [...w].map(c => face.get(c))); if (!words.length || gs.some(w => w.some(g => !g))) return null;
  const all = gs.flat(), top = Math.max(...all.map(g => g.y1)), low = Math.min(...all.map(g => g.y0)), want = face.asc / 1000 * e, slack = 1.6 + 0.012 * e;
  // 기준선: 줄 위에서 winAscent. 잉크의 위·아래가 모두 그 자리와 맞아야 한다
  const d0 = m.y1 - (want - low * e), d1 = m.y0 - (want - top * e); if (Math.abs(d0) > slack || Math.abs(d1) > slack) return null;
  const tall = top - low > 0.5, ey = tall ? (m.y1 - m.y0) / (top - low) : e, base = tall ? m.y1 + low * ey : want + (d0 + d1) / 2, k = slant;   // Word 는 잉크 높이가 1px 까지 낮다 — 위아래를 실제 잉크에 맞춘다
  let run = 0, ref = 0; for (const g of all) { run += g.run; ref += g.area; }
  const b = bold ? (m.area / e / e - ref) / run : 0; if (bold) { if (!(b > face.syn[0] && b < face.syn[1])) return null; m = thinner(m, Math.max(1, Math.round(b * e))); }
  const seg = segments(m, k, Math.round(base), gs, face.space / 1000); if (seg.length !== words.length) return null;
  // 넓이가 20% 넘게 다르면 다른 굵기 — 재 볼 것도 없다
  if (Math.abs(m.area / e / e / ref - 1) > 0.2) return null;
  let cost = 0, n = 0, gap = 0, gaps = 0; const pens = [];
  for (let w = 0; w < gs.length; w++) {
    const list = gs[w], [sx, tx] = seg[w]; let x = 0; const pen = list.map(g => { const p = x; x += g.adv; return p; });
    const left = list[0].x0, right = pen.at(-1) + list.at(-1).x1, d = list.length > 1 ? ((tx - sx) / e - (right - left)) / (list.length - 1) : 0, off = list.length > 1 ? 0 : ((tx - sx) / e - (right - left)) / 2;
    if (d < -0.2 || d > 0.6 || Math.abs(off) > 0.03 + 2 / e) return null; if (list.length > 1) { gap += d * (list.length - 1); gaps += list.length - 1; }
    const o = sx / e + off - left; pens.push(...pen.map((p, i) => o + p + d * i));
    for (let i = 0; i < list.length; i++) {
      let v = shape(m, list[i], o + pen[i] + d * i, base, e, k, ey);
      // 영문은 짝 맞춤(kern)으로 글자 사이가 고르지 않다('Te') — 조금씩 옮겨 가장 맞는 자리
      if (v > 0.05 && LATIN.test(words[w][i])) { let by = 0; for (let s = -8; s <= 8; s++) if (s) { const c = shape(m, list[i], o + pen[i] + d * i + s * .01, base, e, k, ey); if (c < v) { v = c; by = s * .01; } } pens[pens.length - list.length + i] += by; }
      cost += Math.min(1, v); n++; if (cost / all.length > limit) return null;
    }
  }
  // 자간이 없는 글이 대부분이다: 글자 사이가 그 글꼴의 폭에서 벗어난 만큼 조금 멀게 친다(굵기가 이웃한 글꼴을 가른다). 자간을 준 글은 모든 글꼴이 같은 벌(0.03)을 받아 차례가 바뀌지 않는다
  const each = gaps ? gap / gaps : 0, fee = gaps ? Math.min(0.03, 1.5 * Math.abs(each - (bold ? synthAdvance(face) : 0))) : 0;
  return { cost: cost / n + fee, fee, n, area: m.area / e / e / ref, b, gap: each, base, pens };
}

// 한/글 2022 는 OTF(CFF) 글꼴의 글을 화면·쪽 그림에는 그리지만 PDF 로 저장하면 통째로 빠뜨린다(실측 — 15쪽 모두 빈 쪽). 한/글 문서에는 모양이 같은 TrueType 짝을 쓴다. 짝이 없으면 null(예전 그대로)
const TWIN = { 나눔고딕OTF: '나눔고딕', '나눔바른고딕OTF Light': '나눔바른고딕 Light', '나눔바른고딕OTF UltraLight': '나눔바른고딕 UltraLight', 'KoPub돋움체_Pro Medium': 'KoPub돋움체 Medium', 'Tmon몬소리OTF Black': 'Tmon몬소리 Black' };
export const twinOf = f => (/^Pretendard/.test(f.name) ? { face: 'Pretendard', bold: /(Bold|Black)$/.test(f.ps) } : TWIN[f.name] ? { face: TWIN[f.name], bold: f.bold } : null);
// PowerPoint·Word 가 굵은체 없는 글꼴을 굵게 할 때 글자마다 더하는 폭(em, 실측: 1em = 2048 인 Pretendard 0.015, 1000 인 것 0.0225~0.024). 굵은체 면은 0
export const synthAdvance = f => (f.bold ? 0 : /^Pretendard/.test(f.name) ? 0.015 : 0.024);
// 문턱(실측 — tools/probe.mjs, 결과 표는 tools/report): 진짜 글꼴의 거리와 가장 가까운 다른 글꼴의 거리 사이에 둔다
const FIT = 0.17, GOOD = 0.12, APART = 0.025, MIN_GLYPHS = 4, MIN_KINDS = 4, FAR = 0.3;
const letters = t => [...t].reduce((n, c) => n + (c !== ' '), 0);
/**
 * 한 쪽의 글자 그림들의 글꼴을 정한다. items = [{ m(maskOf), t(글), hv(그림 높이, HU), line(줄 자리, HU — 같은 줄 찾기) }] → 같은 차례로 { face, bold(번짐 흉내), slant, size(HU), k, gap(글자 사이 더해진 폭 em), base(기준선 줄), pens } 또는 null
 * seen(글꼴 PDF 이름 → 글자 수)은 문서에서 이미 확실히 정한 글꼴 — 한두 낱말뿐인 크기는 이 문서에 있는 것이 확인된 글꼴일 때만 정한다(쪽을 넘겨 이어 쓴다)
 * out.known[i] = 글자가 모두 표에 있는 그림인가
 */
export function decide(items, { faces = shapeFaces(), debug = null, seen = new Map() } = {}) {
  const out = items.map(() => null), groups = new Map(); out.known = items.map(q => faces.some(f => [...q.t].every(c => c === ' ' || f.get(c))));
  items.forEach((q, i) => { if (!out.known[i] || !(q.m.area > 0) || q.m.y1 - q.m.y0 < 4) return; const k = `${q.m.H}|${Math.round(q.hv / 6)}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
  const late = [], settle = who => {
    if (!who.length) return;
    const f = out[who[0]].face, e = items[who[0]].m.H / f.L, pt = items[who[0]].hv / items[who[0]].m.H * e / 100, band = 1.3 / f.L / e;
    // 따옴표·점이나 한두 글자만 든 그림은 번짐·기울임이 잘 드러나지 않는다 — 거리가 비슷하면 같은 줄의 가까운 그림을 따른다
    const plain = i => out[i].all.length > 1 && letters(items[i].t) <= 3 ? out[i].all.filter(v => v.cost < out[i].cost + 0.03) : [], open = who.filter(i => plain(i).length > 1), firm = who.filter(i => !open.includes(i));
    for (const i of open) { const same = q => items[i].line == null || Math.abs(items[q].line - items[i].line) < 0.3 * items[i].hv, n = firm.filter(same).reduce((a, q) => (a == null || Math.abs(q - i) < Math.abs(a - i) ? q : a), null), v = n != null && Math.abs(n - i) <= 6 && plain(i).find(q => q.bold === out[n].bold && q.slant === out[n].slant); if (v) out[i] = { ...out[i], ...v }; }
    // 한 글자 그림의 번짐은 14pt 에서 1px 남짓이라 놓치기도 한다(Word '큰') — 같은 줄의 앞뒤 낱말이 모두 번졌으면 번진 것으로
    for (const i of who) if (!out[i].bold && !out[i].face.bold && letters(items[i].t) === 1 && items[i].line != null) { const near = who.filter(q => q !== i && letters(items[q].t) > 1 && Math.abs(items[q].line - items[i].line) < 0.3 * items[i].hv), a = near.filter(q => q < i).at(-1), b = near.find(q => q > i); if (a != null && b != null && b - a <= 8 && out[a].bold && out[b].bold && out[a].slant === out[i].slant) out[i] = { ...out[i], bold: 1 }; }
    // 글자 크기: 그림 높이는 1px 까지 흔들린다. 0.5pt 자리에 가까우면 그 값, 아니면 자간이 고른 그림들의 폭으로 다시 잰다
    let size = pt; const half = Math.round(pt * 2) / 2;
    if (Math.abs(half / pt - 1) <= band) size = half;
    else { const v = who.filter(i => letters(items[i].t) > 1 && Math.abs(out[i].gap) < 0.02).map(i => 1 + (out[i].gap - (out[i].bold ? synthAdvance(f) : 0)) * (letters(items[i].t) - 1) / (items[i].m.W / e)).sort((a, b) => a - b); if (v.length) size = pt * Math.max(1 - band, Math.min(1 + band, v[v.length >> 1])); size = Math.round(size * 10) / 10; }
    for (const i of who) { out[i].size = size * 100; out[i].k = pt / size; }
  };
  for (const g of groups.values()) {
    // 그림 하나와 글꼴 하나의 거리 = 보통·번짐·기울임·번짐+기울임 가운데 가장 가까운 것
    const memo = new Map(), at = (i, f) => {
      const key = i * faces.length + f; let r = memo.get(key); if (r !== undefined) return r; r = null; const { m, t } = items[i], all = [];
      for (const slant of [0, SLANT]) for (const bold of [0, 1]) { const v = distance(m, t, faces[f], m.H / faces[f].L, { slant, bold, limit: FAR }); if (v) { all.push({ ...v, slant, bold }); if (!r || v.cost < r.cost) r = all.at(-1); } }
      if (r) r.all = all; memo.set(key, r); return r;
    };
    let rest = g, lost = 0; const done = [];
    for (let round = 0; round < 8 && rest.length; round++) {
      // 표본 60개까지로 고르고, 정한 뒤에는 모든 그림에 견준다. 가장 잘 맞는 글꼴이 저마다 다르면 많이 맞는 것부터 벗겨 간다
      const pick = rest.length > 60 ? rest.filter((_, i) => i % Math.ceil(rest.length / 60) === 0) : rest, near = new Map(); let best = null;
      for (const i of pick) { let c = FIT; for (let f = 0; f < faces.length; f++) { const r = at(i, f); if (r && r.cost < c) c = r.cost; } near.set(i, c); }
      for (let f = 0; f < faces.length; f++) {
        let n = 0, c = 0, s = 0; const kinds = new Set(), who = [];
        for (const i of pick) { const r = at(i, f); if (!r || r.cost > FIT || r.cost > near.get(i) + 0.03) continue; n += r.n; c += r.cost * r.n; s += r.n * (FIT * 1.2 - r.cost); who.push(i); for (const ch of items[i].t) if (ch !== ' ') kinds.add(ch); }
        if (n && (!best || s > best.s)) best = { f, n, cost: c / n, s, who, kinds: kinds.size };
      }
      if (!best) break;
      let second = null; for (let f = 0; f < faces.length; f++) if (f !== best.f) { let c = 0; for (const i of best.who) { const r = at(i, f); c += (r ? Math.min(FAR, r.cost) : FAR) * letters(items[i].t); } c /= best.n; if (!second || c < second.c) second = { c, f }; }
      // 넓이(잉크 양)는 굵기를 가장 잘 가른다: 표에 없는 굵기의 글이 이웃한 굵기로 정해지지 않게 막는다
      const face = faces[best.f], e = items[g[0]].m.H / face.L, area = best.who.reduce((a, i) => a + at(i, best.f).area * at(i, best.f).n, 0) / best.n, gap = best.apart = second ? second.c - best.cost : 1;
      const heavy = Math.abs(area - 1) > 0.025 + 1.6 / e, near1 = best.n < 12 ? 0.085 : !best.who.some(i => /[가-힣]/.test(items[i].t)) ? 0.095 : e < 80 ? GOOD : 0.1;
      // 영문은 글꼴끼리 닮았다(Roboto·Tahoma ↔ Pretendard 0.118) · 큰 글자는 재는 값이 또렷하다(진짜는 0.07 아래). 같은 크기에서 이미 많은 글자가 모자랐으면 나머지 몇 낱말로 정하지 않는다
      const sure = !heavy && best.n > lost && best.cost <= near1 && gap >= Math.max(APART, (best.n < 30 ? 0.4 : 0.2) * best.cost) && best.n >= MIN_GLYPHS && best.kinds >= MIN_KINDS && best.who.length >= 2;
      if (debug) debug(`${items[g[0]].m.H}px ${face.ps} 거리 ${best.cost.toFixed(3)} 2등 ${second ? faces[second.f].ps + ' ' + second.c.toFixed(3) : '-'} 넓이 ${area.toFixed(3)} 틈 ${(best.who.reduce((a, i) => a + at(i, best.f).gap, 0) / best.who.length).toFixed(3)} 그림 ${best.who.length}/${rest.length} 글자 ${best.n}(${best.kinds}가지) ${sure ? '정함' : '모자람'} ${best.who.slice(0, 5).map(i => items[i].t).join('/')}`);
      if (sure) seen.set(face.ps, (seen.get(face.ps) || 0) + best.n); else if (!heavy && best.n > lost && best.n >= 2 && best.cost <= 0.1 && gap >= Math.max(0.018, 0.2 * best.cost)) late.push({ ps: face.ps, who: best.who, get: i => ({ face, ...at(i, best.f) }) });
      const mine = new Set(best.who);
      if (sure) { const who = []; for (const i of rest) { const r = at(i, best.f); if (!r || r.cost > FIT) continue; if (!mine.has(i)) {   // 이미 정한 글꼴과 가까우면 그 글꼴로 본다(굵기가 이웃한 글꼴이 몇 낱말만 가져가지 않게)
        let c = FIT; for (let f = 0; f < faces.length; f++) { const v = at(i, f); if (v && v.cost < c) c = v.cost; } if (r.cost > c + (r.cost <= GOOD ? 0.05 : 0.03)) continue; mine.add(i); } out[i] = { face, ...r }; who.push(i); } done.push(who); }
      if (!sure && best.n >= 8) lost = Math.max(lost, best.n); rest = rest.filter(i => !mine.has(i));
    }
    done.forEach(settle);
  }
  for (const q of late) if ((seen.get(q.ps) || 0) >= 20) { for (const i of q.who) out[i] = q.get(i); settle(q.who); if (debug) debug(`  이 문서에 있는 글꼴로 정함: ${q.ps} ${q.who.slice(0, 5).map(i => items[i].t).join('/')}`); }
  return out;
}
