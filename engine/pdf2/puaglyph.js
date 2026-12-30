// [hwpx-cowork] 2026-12-17 사용자 결정 — 한/글 PDF 는 평면 15 사용자 영역 글자(네모 번호 U+F02B1 등)의 ToUnicode 를 모두 U+F000 으로 적는다.
// 편집기 엔진(rhwp)은 네모 번호 U+F02B0~F02C4(네모 안 0~20)를 글꼴 없이 '네모 테두리 + 안의 보통 숫자'로 그린다(renderer/mod.rs boxed_pua_number).
// 여기서는 그 반대로, PDF 에 넣힌 글자 윤곽이 '네모 테두리 + 안의 숫자'이면 그 코드로 되살린다. 한컴 글꼴 자료는 쓰지 않는다 —
// 숫자는 공개 글꼴(나눔고딕·나눔명조, OFL)로 만든 표(digitrefs.js — 생성기 scripts/gen-pdf-digit-refs.mjs)와 견준다.
import { DIGIT_REFS, REF_W, REF_H } from './digitrefs.js';
import { PUA_TABLE_B64 } from './puatable.js';

const u16 = (d, o) => (d[o] << 8) | d[o + 1];
const i16 = (d, o) => { const v = u16(d, o); return v & 0x8000 ? v - 0x10000 : v; };
const u32 = (d, o) => ((d[o] << 24) >>> 0) + (d[o + 1] << 16) + (d[o + 2] << 8) + d[o + 3];

// TrueType(glyf) 글꼴 하나: 글자 코드 → 글리프 번호, 글리프 번호 → 윤곽(점 목록들)
export function parseTTF(data) {
  const d = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (d.length < 12) return null;
  const n = u16(d, 4), tables = {};
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    if (o + 16 > d.length) return null;
    tables[String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3])] = { off: u32(d, o + 8), len: u32(d, o + 12) };
  }
  const { head, loca, glyf, maxp, cmap } = tables;
  if (!head || !loca || !glyf || !maxp) return null;
  const longLoca = i16(d, head.off + 50) === 1, numGlyphs = u16(d, maxp.off + 4), upem = u16(d, head.off + 18) || 1000;
  const locaAt = g => longLoca ? u32(d, loca.off + g * 4) : u16(d, loca.off + g * 2) * 2;
  const codeMap = new Map();
  if (cmap) {
    const cn = u16(d, cmap.off + 2);
    let best = null;
    for (let i = 0; i < cn; i++) {
      const sub = cmap.off + u32(d, cmap.off + 4 + i * 8 + 4), fmt = u16(d, sub);
      if (fmt === 12 || (fmt === 4 && !best)) best = sub;
    }
    if (best != null) {
      const fmt = u16(d, best);
      if (fmt === 4) {
        const segX2 = u16(d, best + 6), ends = best + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
        for (let s = 0; s < segX2 / 2; s++) {
          const end = u16(d, ends + s * 2), start = u16(d, starts + s * 2), delta = i16(d, deltas + s * 2), ro = u16(d, ranges + s * 2);
          for (let c = start; c <= end && c !== 0xFFFF; c++) {
            let g;
            if (!ro) g = (c + delta) & 0xFFFF;
            else { const at = ranges + s * 2 + ro + (c - start) * 2; g = at + 1 < d.length ? u16(d, at) : 0; if (g) g = (g + delta) & 0xFFFF; }
            if (g) codeMap.set(c, g);
          }
        }
      } else {
        const groups = u32(d, best + 12);
        for (let i = 0; i < groups; i++) {
          const o = best + 16 + i * 12, s = u32(d, o), e = u32(d, o + 4), g0 = u32(d, o + 8);
          for (let c = s; c <= e && c - s < 65536; c++) codeMap.set(c, g0 + c - s);
        }
      }
    }
  }
  const contoursOf = (g, depth = 0) => {
    if (g < 0 || g >= numGlyphs || depth > 6) return [];
    const a = locaAt(g), b = locaAt(g + 1);
    if (b <= a) return [];
    const o = glyf.off + a, nc = i16(d, o);
    if (nc >= 0) {
      const endPts = []; for (let i = 0; i < nc; i++) endPts.push(u16(d, o + 10 + i * 2));
      const np = nc ? endPts[nc - 1] + 1 : 0;
      let p = o + 10 + nc * 2; p += 2 + u16(d, p);
      const flags = [];
      while (flags.length < np) { const f = d[p++]; flags.push(f); if (f & 8) { let r = d[p++]; while (r-- > 0) flags.push(f); } }
      const xs = [], ys = [];
      let v = 0;
      for (const f of flags) { if (f & 2) { const dx = d[p++]; v += f & 16 ? dx : -dx; } else if (!(f & 16)) { v += i16(d, p); p += 2; } xs.push(v); }
      v = 0;
      for (const f of flags) { if (f & 4) { const dy = d[p++]; v += f & 32 ? dy : -dy; } else if (!(f & 32)) { v += i16(d, p); p += 2; } ys.push(v); }
      const out = []; let s = 0;
      for (const e of endPts) { const c = []; for (let i = s; i <= e; i++) c.push([xs[i], ys[i], flags[i] & 1]); out.push(c); s = e + 1; }
      return out;
    }
    // 합친 글리프
    const out = []; let p = o + 10, more = true;
    while (more) {
      const f = u16(d, p), cg = u16(d, p + 2); p += 4;
      let dx, dy;
      if (f & 1) { dx = i16(d, p); dy = i16(d, p + 2); p += 4; } else { dx = (d[p] << 24) >> 24; dy = (d[p + 1] << 24) >> 24; p += 2; }
      let m = [1, 0, 0, 1];
      const f2 = v => i16(d, v) / 16384;
      if (f & 8) { const s = f2(p); m = [s, 0, 0, s]; p += 2; } else if (f & 0x40) { m = [f2(p), 0, 0, f2(p + 2)]; p += 4; } else if (f & 0x80) { m = [f2(p), f2(p + 2), f2(p + 4), f2(p + 6)]; p += 8; }
      for (const c of contoursOf(cg, depth + 1)) out.push(c.map(([x, y, on]) => [x * m[0] + y * m[2] + dx, x * m[1] + y * m[3] + dy, on]));
      more = !!(f & 0x20);
    }
    return out;
  };
  return { upem, glyphOf: code => codeMap.get(code) ?? null, contoursOf };
}

// 2차 곡선 윤곽 → 다각형(곡선마다 6조각)
const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 1];
export function polygons(contours) {
  const out = [];
  for (const c of contours) {
    const n = c.length;
    if (n < 2) continue;
    const s = c.findIndex(p => p[2]);
    let start, seq;
    if (s < 0) { start = mid(c[n - 1], c[0]); seq = c.slice(); }
    else { start = c[s]; seq = c.slice(s + 1).concat(c.slice(0, s)); }
    seq.push([start[0], start[1], 1]);
    const pts = [[start[0], start[1]]];
    let cur = start, ctrl = null;
    const quad = (a, k, b) => { for (let t = 1; t <= 6; t++) { const u = t / 6, w0 = (1 - u) * (1 - u), w1 = 2 * (1 - u) * u, w2 = u * u; pts.push([w0 * a[0] + w1 * k[0] + w2 * b[0], w0 * a[1] + w1 * k[1] + w2 * b[1]]); } };
    for (const p of seq) {
      if (p[2]) { if (ctrl) quad(cur, ctrl, p); else pts.push([p[0], p[1]]); cur = p; ctrl = null; }
      else if (ctrl) { const m = mid(ctrl, p); quad(cur, ctrl, m); cur = m; ctrl = p; }
      else ctrl = p;
    }
    pts.pop();   // 마지막 = 시작점
    if (pts.length > 2) out.push(pts);
  }
  return out;
}

const bboxOf = pts => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 }; };
const areaOf = pts => { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };

// 0이 아닌 감김 규칙으로 W×H 격자에 칠한다. box = 그릴 영역(글꼴 단위)
export function rasterize(polys, box, W, H) {
  const out = new Uint8Array(W * H);
  const edges = [];
  for (const p of polys) for (let i = 0; i < p.length; i++) edges.push([p[i], p[(i + 1) % p.length]]);
  for (let r = 0; r < H; r++) {
    const y = box.y1 - (r + 0.5) * box.h / H;
    const xs = [];
    for (const [a, b] of edges) {
      if ((a[1] <= y) === (b[1] <= y)) continue;
      xs.push([a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]), b[1] > a[1] ? 1 : -1]);
    }
    xs.sort((m, n) => m[0] - n[0]);
    let wind = 0;
    for (let i = 0; i < xs.length - 1; i++) {
      wind += xs[i][1];
      if (!wind) continue;
      const c0 = Math.max(0, Math.ceil((xs[i][0] - box.x0) * W / box.w - 0.5)), c1 = Math.min(W - 1, Math.floor((xs[i + 1][0] - box.x0) * W / box.w - 0.5));
      for (let c = c0; c <= c1; c++) out[r * W + c] = 1;
    }
  }
  return out;
}

// 숫자 하나의 윤곽 → 견줌 자료: 높이로 맞춰 가로 가운데 둔 32×40 칠하기를 4×4 칸마다 센 농도(8×10, 0~16) + 구멍 수
const RW = REF_W * 4, RH = REF_H * 4;
export function digitFeature(polys) {
  const pts = polys.flat(), b = bboxOf(pts);
  if (!(b.h > 0)) return null;
  const scale = RH / b.h, w = b.w * scale;
  if (w > RW * 1.1) return null;                                                    // 숫자 하나로는 너무 넓다
  const box = { x0: b.x0 - (RW - w) / 2 / scale, y0: b.y0, y1: b.y1, w: RW / scale, h: b.h };
  const bm = rasterize(polys, box, RW, RH), feat = new Array(REF_W * REF_H).fill(0);
  for (let r = 0; r < RH; r++) for (let c = 0; c < RW; c++) if (bm[r * RW + c]) feat[(r >> 2) * REF_W + (c >> 2)]++;
  // 구멍: 가장 큰 윤곽과 감김이 반대인 윤곽
  let big = polys[0], ba = 0;
  for (const p of polys) { const a = Math.abs(areaOf(p)); if (a > ba) { ba = a; big = p; } }
  const sgn = Math.sign(areaOf(big)), holes = polys.filter(p => Math.sign(areaOf(p)) === -sgn).length;
  return { feat, holes };
}

const corr = (a, b) => {
  const n = a.length; let sa = 0, sb = 0;
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; }
  const ma = sa / n, mb = sb / n; let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da && db ? num / Math.sqrt(da * db) : 0;
};
const unpack = s => Array.from(s, ch => parseInt(ch, 36));
let REFS = null;
function bestDigit(f) {
  REFS ??= DIGIT_REFS.map(([digit, list]) => [digit, list.map(([holes, s]) => ({ holes, feat: unpack(s) }))]);
  const per = [];
  for (const [digit, list] of REFS) {
    let s = -1;
    for (const r of list) if (r.holes === f.holes) s = Math.max(s, corr(f.feat, r.feat));   // 구멍 수가 같은 견줌 글자만
    per.push([digit, s]);
  }
  per.sort((x, y) => y[1] - x[1]);
  return { digit: per[0][0], score: per[0][1], second: per[1][1] };
}

// 윤곽이 '네모 테두리 + 안의 숫자'이면 그 수(0~20), 아니면 null
export function boxedNumber(contours) {
  const polys = polygons(contours);
  if (polys.length < 3) return null;
  const info = polys.map(p => ({ p, b: bboxOf(p), a: Math.abs(areaOf(p)) }));
  const all = bboxOf(polys.flat());
  info.sort((m, n) => n.b.w * n.b.h - m.b.w * m.b.h);
  const outer = info[0], inner = info[1];
  const ob = outer.b, ib = inner.b;
  if (ob.w < all.w * 0.97 || ob.h < all.h * 0.97) return null;                      // 테두리가 글자 전체를 감싼다
  if (ob.w / ob.h < 0.7 || ob.w / ob.h > 1.4) return null;                          // 네모꼴
  if (outer.a < ob.w * ob.h * 0.9 || inner.a < ib.w * ib.h * 0.9) return null;      // 두 윤곽 모두 꽉 찬 사각형(모서리만 조금 둥근 것까지)
  if (!(ib.x0 > ob.x0 && ib.x1 < ob.x1 && ib.y0 > ob.y0 && ib.y1 < ob.y1)) return null;
  const t = Math.max(ib.x0 - ob.x0, ob.x1 - ib.x1, ib.y0 - ob.y0, ob.y1 - ib.y1);
  if (t > Math.min(ob.w, ob.h) * 0.2) return null;                                  // 테두리는 가는 선
  if (Math.sign(areaOf(outer.p)) === Math.sign(areaOf(inner.p))) return null;        // 안쪽은 구멍
  const rest = info.slice(2);
  if (!rest.length || rest.some(r => !(r.b.x0 >= ib.x0 && r.b.x1 <= ib.x1 && r.b.y0 >= ib.y0 && r.b.y1 <= ib.y1))) return null;
  // 숫자 묶기: 가로로 겹치는 윤곽끼리(구멍은 그 바깥 윤곽에)
  const groups = [];
  for (const r of rest.sort((m, n) => m.b.x0 - n.b.x0)) {
    const g = groups.find(q => r.b.x0 < q.x1 - 1 && r.b.x1 > q.x0 + 1);
    if (g) { g.polys.push(r.p); g.x0 = Math.min(g.x0, r.b.x0); g.x1 = Math.max(g.x1, r.b.x1); } else groups.push({ polys: [r.p], x0: r.b.x0, x1: r.b.x1 });
  }
  if (groups.length > 2) return null;
  // 숫자다운 자리: 안쪽 네모 높이의 40~90%, 두 자리면 높이·위아래가 서로 같다(네모 안 한글 자모를 두 자리로 읽지 않게)
  for (const g of groups) { const b = bboxOf(g.polys.flat()); g.b = b; if (b.h < ib.h * 0.4 || b.h > ib.h * 0.9 || b.w > b.h * 0.9) return null; }
  if (groups.length === 2) {
    const [a, c] = groups.map(g => g.b), h = Math.max(a.h, c.h);
    if (Math.abs(a.h - c.h) > h * 0.08 || Math.abs(a.y0 - c.y0) > h * 0.08) return null;
  }
  let n = 0;
  for (const g of groups) {
    const f = digitFeature(g.polys);
    if (!f) return null;
    const m = bestDigit(f);
    if (m.score < 0.65 || m.score - m.second < 0.1) return null;                    // 모호하면 되살리지 않는다
    n = n * 10 + m.digit;
  }
  return n <= 20 ? n : null;
}

// PDF 글자의 사용자 영역 되살리기: U+F000 글자의 윤곽 → 코드(없으면 null)
const fontCache = new WeakMap();
const ttfOf = font => {
  let ttf = fontCache.get(font);
  if (ttf === undefined) { try { ttf = parseTTF(font.data); } catch { ttf = null; } fontCache.set(font, ttf); }
  return ttf;
};
export function recoverPua(font, fontChar) {
  if (!font?.data || !fontChar) return null;
  const ttf = ttfOf(font);
  if (!ttf) return null;
  const g = ttf.glyphOf(fontChar.codePointAt(0));
  if (g == null) return null;
  let contours = null;
  try { contours = ttf.contoursOf(g); } catch { return null; }
  // 1) 한/글 2022 PDF 에서 잰 지문 표(puatable.js — 생성기 scripts/gen-pdf-pua-table.mjs) 2) 없으면 네모 번호 모양 판정
  const cp = tableCode(glyphPrint(contours));
  if (cp) return String.fromCodePoint(cp);
  let n = null;
  try { n = boxedNumber(contours); } catch { n = null; }
  return n == null ? null : String.fromCodePoint(0xF02B0 + n);
}
// [hwpx-cowork] 2026-12-30 그림이 없는 글자인가 — 나눔고딕은 빈칸 글리프가 U+0000~U+0020 에 함께 걸려 있어 Chrome 이 만든 PDF 의 유니코드 표에 빈칸이 U+0001 로 적힌다.
// pdf.js 는 윤곽이 없는 글리프를 다시 만든 글꼴의 글자표에 넣지 않는다 — 글자표에 없거나 윤곽이 0 개면 화면에 아무것도 그려지지 않는다. 트루타입(glyf)이 아니면 알 수 없으므로 false
export function blankGlyph(font, fontChar) {
  if (!font?.data || !fontChar) return false;
  const ttf = ttfOf(font);
  if (!ttf) return false;
  const g = ttf.glyphOf(fontChar.codePointAt(0));
  if (g == null) return true;
  try { return !ttf.contoursOf(g).length; } catch { return false; }
}
let TABLE = null;
function tableCode(fp) {
  if (!fp) return null;
  if (!TABLE) {
    TABLE = new Map();
    const b = typeof Buffer !== 'undefined' ? Buffer.from(PUA_TABLE_B64, 'base64') : Uint8Array.from(atob(PUA_TABLE_B64), c => c.charCodeAt(0));
    const hex = x => x.toString(16).padStart(2, '0');
    for (let i = 0; i + 9 <= b.length; i += 9) {
      let k = ''; for (let j = 0; j < 6; j++) k += hex(b[i + j]);
      TABLE.set(k, (b[i + 6] << 16) | (b[i + 7] << 8) | b[i + 8]);
    }
  }
  return TABLE.get(fp) ?? null;
}

// 글자 윤곽 지문: 윤곽 점(x, y, 곡선 위 여부)을 차례대로 FNV-1a 64비트 → 위 48비트 16진 12자리. 크기·장평·기울임·밑줄은 윤곽 밖이라 들지 않는다.
export function glyphPrint(contours) {
  if (!contours?.length) return null;
  let h = 0xcbf29ce484222325n;
  const P = 0x100000001b3n, M = 0xffffffffffffffffn;
  const feed = v => { for (let k = 0; k < 4; k++) { h ^= BigInt((v >>> (k * 8)) & 0xff); h = (h * P) & M; } };
  feed(contours.length);
  for (const c of contours) { feed(c.length); for (const [x, y, on] of c) { feed(x & 0xffff); feed(y & 0xffff); feed(on ? 1 : 0); } }
  return (h >> 16n).toString(16).padStart(12, '0');
}
export function printOf(font, fontChar) {
  if (!font?.data || !fontChar) return null;
  let ttf = fontCache.get(font);
  if (ttf === undefined) { try { ttf = parseTTF(font.data); } catch { ttf = null; } fontCache.set(font, ttf); }
  if (!ttf) return null;
  const g = ttf.glyphOf(fontChar.codePointAt(0));
  if (g == null) return null;
  try { return glyphPrint(ttf.contoursOf(g)); } catch { return null; }
}
