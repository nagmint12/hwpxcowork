// [hwpx-cowork] 2026-12-18 고침 AF-굵기: 이름으로 알 수 없는 글꼴의 글꼴·굵기를 PDF 에 실린 글자 윤곽으로 가린다.
// cairo 는 굵게 만든 글꼴(원래 글꼴 윤곽을 FreeType 으로 두껍게 한 것)을 원래 이름 대신 'CairoFont-1-1' 같은 이름으로 싣는다 — 시험 문서의
// 소제목·'○○부 공고 제…호'(휴먼명조 굵게)·'중앙행정기관의 장'(한컴돋움 굵게). 이름으로는 아무것도 알 수 없어 굴림체 보통으로 나왔다.
// PDF 에 있는 것만 쓴다:
//   1) 글꼴: 같은 문서의 이름 있는 글꼴 가운데 같은 한글 글자의 모양(굵기 차를 맞춘 겹침 비)이 가장 닮은 것. 셋 넘는 글자가 겹치고 평균 0.7 넘을 때만.
//      둘째와 0.05 안으로 붙으면 둘이 같은 계열(바탕·돋움)일 때만 첫째를 쓴다. 0.05 안의 후보끼리는 글자 진행 폭(빈칸·라틴 — 같은 cairo 글꼴 조각 포함)이
//      맞는 것을 앞세운다('중앙행정기관의 장': 돋움체 0.864·한컴돋움 0.862 — 빈칸 폭 0.333em 은 한컴돋움, 돋움체는 0.5em).
//   2) 굵기: 획 굵기(윤곽 넓이 × 2 / 둘레, 1000 em) 가운데값이 닮은 글꼴의 같은 글자보다 1.3 배 넘으면 굵게. 닮은 글꼴이 없으면 85 넘으면 굵게
//      (이 문서 보통 글꼴 50~66, CairoFont 88·96).
//   3) cairo 는 한 글꼴을 'CairoFont-N-0'(라틴·빈칸)과 'CairoFont-N-1'(CID) 로 나눠 싣는다 — 같은 N 은 같은 글꼴로 본다.
// 결과는 fonts.js setFontAliases 로 넘긴다(이름 풀이보다 먼저). 끄기: PDF2_FONT_SHAPE=0
import { serifFace } from './fonts.js';

// 굵기 꼬리를 뗀 계열 이름('KoPub돋움체 Light' → 'KoPub돋움체')
const familyOf = face => String(face || '').replace(/[\s_-]*(Thin|(Extra|Ultra)?\s*Light|Regular|Medium|(Semi|Demi|Extra|Ultra)?\s*Bold|Heavy|Black|EB|[BLM])$/i, '').replace(/ \d$/, '');   // '페이퍼로지 7 Bold' 처럼 굵기 앞에 차례 번호를 붙인 계열도
const N = 40;
// 글리프 윤곽(pdf.js 경로: 0 M·1 L·2 C·3 Q·4 Z, em, y 위로) → 다각형
export function glyphPolys(p) {
  const out = []; let cur = null, x = 0, y = 0;
  for (let i = 0; i < p.length;) {
    const op = p[i++];
    if (op === 0) { cur = [[p[i], p[i + 1]]]; out.push(cur); x = p[i]; y = p[i + 1]; i += 2; }
    else if (op === 1) { x = p[i]; y = p[i + 1]; if (cur) cur.push([x, y]); i += 2; }
    else if (op === 2) {
      const a = p[i], b = p[i + 1], c = p[i + 2], e = p[i + 3], f = p[i + 4], g = p[i + 5]; i += 6;
      for (let t = 1; t <= 6; t++) { const u = t / 6, v = 1 - u; if (cur) cur.push([v * v * v * x + 3 * v * v * u * a + 3 * v * u * u * c + u * u * u * f, v * v * v * y + 3 * v * v * u * b + 3 * v * u * u * e + u * u * u * g]); }
      x = f; y = g;
    } else if (op === 3) {
      const a = p[i], b = p[i + 1], c = p[i + 2], e = p[i + 3]; i += 4;
      for (let t = 1; t <= 6; t++) { const u = t / 6, v = 1 - u; if (cur) cur.push([v * v * x + 2 * v * u * a + u * u * c, v * v * y + 2 * v * u * b + u * u * e]); }
      x = c; y = e;
    } else if (op !== 4) break;
  }
  return out.filter(q => q.length > 2);
}
// 다각형 → 상자에 맞춘 N×N 칠함(감김 수) + 가로세로 비
export function shapeOf(polys) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const q of polys) for (const [x, y] of q) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (!(x1 > x0) || !(y1 > y0)) return null;
  const B = new Uint8Array(N * N), sx = N / (x1 - x0), sy = N / (y1 - y0);
  for (let r = 0; r < N; r++) {
    const yy = y0 + (r + 0.5) / sy, xs = [];
    for (const q of polys) for (let k = 0, j = q.length - 1; k < q.length; j = k++) {
      const [ax, ay] = q[j], [bx, by] = q[k];
      if ((ay > yy) !== (by > yy)) xs.push([ax + (yy - ay) / (by - ay) * (bx - ax), ay < by ? 1 : -1]);
    }
    xs.sort((a, b) => a[0] - b[0]);
    let w = 0;
    for (let i = 0; i < xs.length - 1; i++) {
      w += xs[i][1];
      if (!w) continue;
      const c0 = Math.max(0, Math.ceil((xs[i][0] - x0) * sx - 0.5)), c1 = Math.min(N - 1, Math.floor((xs[i + 1][0] - x0) * sx - 0.5));
      for (let c = c0; c <= c1; c++) B[r * N + c] = 1;
    }
  }
  let ink = 0; for (let i = 0; i < N * N; i++) ink += B[i];
  return { B, ink, ar: (x1 - x0) / (y1 - y0) };
}
// 획 굵기(1000 em): 넓이 × 2 / 둘레
export function strokeOf(polys) {
  let A = 0, P = 0;
  for (const q of polys) {
    let a = 0;
    for (let k = 0, j = q.length - 1; k < q.length; j = k++) { a += q[j][0] * q[k][1] - q[k][0] * q[j][1]; P += Math.hypot(q[k][0] - q[j][0], q[k][1] - q[j][1]); }
    A += a / 2;
  }
  return P > 0 ? 2 * Math.abs(A) / P * 1000 : 0;
}
function dil(B) {
  const O = new Uint8Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) { const i = r * N + c; O[i] = B[i] || (c && B[i - 1]) || (c < N - 1 && B[i + 1]) || (r && B[i - N]) || (r < N - 1 && B[i + N]) ? 1 : 0; }
  return O;
}
const inkOf = B => { let n = 0; for (let i = 0; i < N * N; i++) n += B[i]; return n; };
// 모양 닮음: 가는 쪽을 넓혀 잉크를 맞춘 뒤(굵게 만든 글꼴과 원래 글꼴) 둘 다 한 칸 넓혀 겹침 비, 가로세로 비 차이만큼 깎는다
export function shapeSim(a, b) {
  let A = a.B, B = b.B, ia = a.ink, ib = b.ink;
  for (let t = 0; t < 4 && ia < ib * 0.85; t++) { A = dil(A); ia = inkOf(A); }
  for (let t = 0; t < 4 && ib < ia * 0.85; t++) { B = dil(B); ib = inkOf(B); }
  A = dil(A); B = dil(B);
  let I = 0, U = 0;
  for (let i = 0; i < N * N; i++) { I += A[i] & B[i]; U += A[i] | B[i]; }
  return U ? I / U * (1 - Math.min(0.5, Math.abs(Math.log(a.ar / b.ar)))) : 0;
}
const median = v => { const s = [...v].sort((p, q) => p - q); return s.length ? s[s.length >> 1] : 0; };
const HANGUL = /^[가-힣]$/;
const cairoKey = name => { const m = /^(?:[A-Z]{6}\+)?CairoFont-(\d+)-\d+$/.exec(String(name)); return m ? 'cairo' + m[1] : null; };

/**
 * raws(쪽: chars = {c, font, g, ...}, index) · glyphs(scene.openGlyphs) · resolve(이름 → {face, known}) · isType3(이름)
 * → Map(PDF 글꼴 이름 → { face, bold, from, sim, ratio })
 */
export async function learnFontAliases(raws, glyphs, resolve, isType3, { debug = false, maxPages = 8 } = {}) {
  const out = new Map();
  if (process.env.PDF2_FONT_SHAPE === '0' || !glyphs) return out;
  const unknown = new Map(), named = new Map();   // 글꼴 → Map(글자 → [{page, g}])
  const allFonts = new Set(), adv = new Map();   // adv: 글꼴 → Map(글자 → 진행 폭 em)
  for (const p of raws) for (const c of p.chars || []) {
    if (!c.font) continue;
    allFonts.add(c.font);
    if (c.c && [...c.c].length === 1 && c.w > 0 && c.size > 0 && !c.outline) { let a = adv.get(c.font); if (!a) adv.set(c.font, a = new Map()); if (!a.has(c.c)) a.set(c.c, c.w / (c.size * (c.hscale || 100) / 100)); }
    if (!HANGUL.test(c.c || '') || c.g == null || c.outline || isType3(c.font)) continue;
    const f = resolve(c.font);
    const m = f.known ? named : unknown;
    let byCh = m.get(c.font); if (!byCh) m.set(c.font, byCh = new Map());
    let l = byCh.get(c.c); if (!l) byCh.set(c.c, l = []);
    if (l.length < 2) l.push({ page: p.index, g: c.g });
  }
  if (!unknown.size) return out;
  // 읽을 쪽: 모르는 글꼴 글자가 든 쪽과 이름 있는 글꼴의 같은 글자가 든 쪽(글자 많이 덮는 차례로 maxPages 쪽까지)
  const want = [];   // { font, ch, page, g }
  for (const [f, byCh] of unknown) for (const [ch, l] of [...byCh].slice(0, 40)) want.push({ font: f, ch, ...l[0] });
  const chars = new Set(want.map(w => w.ch));
  for (const [f, byCh] of named) for (const ch of chars) { const l = byCh.get(ch); if (l) want.push({ font: f, ch, ...l[0] }); }
  const byPage = new Map();
  for (const w of want) { if (!byPage.has(w.page)) byPage.set(w.page, []); byPage.get(w.page).push(w); }
  const pages = [...byPage].sort((a, b) => b[1].length - a[1].length).slice(0, maxPages).map(([p]) => p);
  const shapes = new Map();   // font → Map(ch → {shape, stroke})
  for (const pi of pages) {
    let pg = null;
    try { pg = await glyphs.page(pi); } catch { pg = null; }
    if (!pg) continue;
    for (const w of byPage.get(pi)) {
      let m = shapes.get(w.font); if (!m) shapes.set(w.font, m = new Map());
      if (m.has(w.ch)) continue;
      const gp = pg.path(w.font, w.g);
      if (!gp?.path) continue;
      const polys = glyphPolys(gp.path), sh = shapeOf(polys);
      if (sh) m.set(w.ch, { sh, stroke: strokeOf(polys) });
    }
    try { pg.release(); } catch { /* 무시 */ }
  }
  for (const f of unknown.keys()) {
    const mine = shapes.get(f);
    if (!mine || mine.size < 3) continue;
    const scores = [];
    for (const g of named.keys()) {
      const theirs = shapes.get(g);
      if (!theirs) continue;
      const sims = [], ratios = [];
      for (const [ch, a] of mine) { const b = theirs.get(ch); if (b) { sims.push(shapeSim(a.sh, b.sh)); if (b.stroke > 0) ratios.push(a.stroke / b.stroke); } }
      if (sims.length >= 3) scores.push({ font: g, face: resolve(g).face, sim: sims.reduce((s, v) => s + v, 0) / sims.length, n: sims.length, ratio: median(ratios) });
    }
    scores.sort((a, b) => b.sim - a.sim);
    // 진행 폭 맞춤(0.05 안의 후보끼리): 이 글꼴과 같은 cairo 글꼴 조각의 글자 폭이 후보 글꼴(같은 이름 풀이 얼굴의 모든 PDF 글꼴)의 같은 글자 폭과 0.02em 안이면 +1, 넘으면 −1
    if (scores.length > 1 && scores[1].sim >= scores[0].sim - 0.05) {
      const fam = [...allFonts].filter(g => g === f || (cairoKey(f) && cairoKey(g) === cairoKey(f)));
      const widthScore = face => { let s = 0; const theirs = [...allFonts].filter(g => named.has(g) || resolve(g).face === face).filter(g => resolve(g).face === face);
        for (const g of fam) for (const [ch, w] of adv.get(g) || []) { if (HANGUL.test(ch)) continue; const o = theirs.map(t => adv.get(t)?.get(ch)).find(v => v != null); if (o != null) s += Math.abs(o - w) <= 0.02 ? 1 : -1; }
        return s; };
      const top = scores[0].sim, near = scores.filter(s => s.sim >= top - 0.05);
      for (const s of near) s.wfit = widthScore(s.face);
      near.sort((a, b) => b.wfit - a.wfit || b.sim - a.sim);
      scores.splice(0, near.length, ...near);
    }
    // [hwpx-cowork] 2026-12-30 같은 계열의 굵기 형제(KoPub돋움체 Light·Bold) 가운데서는 획 굵기가 가까운 쪽을 쓴다 — 굵은 글꼴은 획이 상자를 더 채워 모양 점수가 늘 조금 높다. 시험 문서 표의
    //   NanumSquareNeo Regular(획 비 Bold 의 0.67 · Light 의 1.17)가 Bold 로 가서 표 글이 모두 굵어졌다. 계열은 모양이 정하고(점수 0.1 안), 다른 계열로는 옮기지 않는다. 끄기: PDF2_FONT_WEIGHT=0
    if (process.env.PDF2_FONT_WEIGHT !== '0' && scores.length && scores[0].ratio > 0) {
      // 같은 글자가 셋이 안 되어 모양을 견주지 못한 형제도 굵기는 같은 글자 하나로 잴 수 있다 — 몇 자뿐인 표지 제목(공고딕 Bold: 페이퍼로지 5 Medium 의 1.77 배 · 7 Bold 의 1.35 배)
      if (scores[0].sim >= 0.7) for (const g of named.keys()) {
        const theirs = shapes.get(g); if (!theirs || scores.some(s => s.font === g) || familyOf(resolve(g).face) !== familyOf(scores[0].face)) continue;
        const r = []; for (const [ch, a] of mine) { const b = theirs.get(ch); if (b?.stroke > 0) r.push(a.stroke / b.stroke); }
        if (r.length) scores.push({ font: g, face: resolve(g).face, sim: scores[0].sim - 0.05, n: r.length, ratio: median(r) });
      }
      const far = s => Math.abs(Math.log(s.ratio)), kin = scores.filter(s => s.ratio > 0 && s.sim >= scores[0].sim - 0.1 && familyOf(s.face) === familyOf(scores[0].face)).sort((a, b) => far(a) - far(b) || b.sim - a.sim)[0];
      if (kin && kin !== scores[0] && far(kin) < far(scores[0]) - 0.1) { scores.splice(scores.indexOf(kin), 1); scores.unshift({ ...kin, sim: scores[0].sim, wfit: scores[0].wfit }); }
    }
    const top = scores[0], second = scores.find(s => s.face !== top?.face && (process.env.PDF2_FONT_WEIGHT === '0' || familyOf(s.face) !== familyOf(top.face)));
    const ok = top && top.sim >= 0.7 && (!second || Math.abs(top.sim - second.sim) >= 0.05 || (top.wfit ?? 0) > (second.wfit ?? 0) || serifFace(second.face) === serifFace(top.face));
    const stroke = median([...mine.values()].map(v => v.stroke));
    if (ok) out.set(f, { face: top.face, bold: top.ratio >= 1.3 || (process.env.PDF2_FONT_WEIGHT !== '0' && !!resolve(top.font).bold && top.ratio >= 0.8), from: top.font, sim: +top.sim.toFixed(3), ratio: +top.ratio.toFixed(2), stroke: Math.round(stroke) });
    else if (stroke >= 85) out.set(f, { face: resolve(f).face, bold: true, from: null, sim: top ? +top.sim.toFixed(3) : 0, ratio: 0, stroke: Math.round(stroke) });
    if (debug) console.error('[글꼴모양]', f, JSON.stringify(out.get(f) || null), scores.slice(0, 12).map(s => `${s.face}:${s.sim.toFixed(3)}/${s.n}/${s.ratio.toFixed(2)}/w${s.wfit ?? ''}`).join(' '));
  }
  // cairo 한 글꼴의 다른 조각(라틴·빈칸 'CairoFont-N-0')은 같은 것으로
  for (const f of allFonts) {
    if (out.has(f)) continue;
    const k = cairoKey(f);
    if (!k) continue;
    const sib = [...out].find(([g]) => cairoKey(g) === k);
    if (sib) out.set(f, { ...sib[1], via: sib[0] });
  }
  return out;
}

// [hwpx-cowork] 2026-12-18 고침 AF-OCR: 글자를 알게 된 윤곽 글자 줄(OCR 로 읽은 '이의신청서')의 글꼴·굵기·크기·기준선·글자 자리를
//   같은 문서 이름 있는 글꼴의 같은 글자 윤곽과 견줘 정한다. items = [{ ch, polys(쪽 HU, y 아래로), box }] (왼쪽부터).
//   글꼴 = 겹치는 글자가 절반 넘는 이름 있는 글꼴 가운데 모양 평균이 가장 닮은 것(0.6 넘을 때). 크기 = 쪽 글자 높이 / 그 글꼴 글자 높이(em) 가운데값,
//   기준선 = 쪽 글자 아래 끝 + 글꼴 글자 아래 끝(em) × 크기 가운데값, 굵게 = 획 굵기가 그 글꼴의 1.3 배 넘음. 닮은 글꼴이 없으면 null.
export async function outlineStyle(items, raws, glyphs, resolve, isType3, { debug = false, maxPages = 6 } = {}) {
  if (!glyphs || !items.length) return null;
  const need = new Set(items.map(it => it.ch));
  const occ = new Map(), adv = new Map();   // 글꼴 → Map(글자 → {page, g}) · 글꼴 → Map(글자 → 진행 em)
  for (const p of raws) for (const c of p.chars || []) {
    if (!need.has(c.c) || c.g == null || c.outline || isType3(c.font) || !resolve(c.font).known) continue;
    let m = occ.get(c.font); if (!m) occ.set(c.font, m = new Map());
    if (!m.has(c.c)) m.set(c.c, { page: p.index, g: c.g });
    let a = adv.get(c.font); if (!a) adv.set(c.font, a = new Map());
    if (!a.has(c.c) && c.w > 0 && c.size > 0) a.set(c.c, c.w / (c.size * (c.hscale || 100) / 100));
  }
  const fonts = [...occ].filter(([, m]) => m.size * 2 > need.size);
  if (!fonts.length) return null;
  const byPage = new Map();
  for (const [f, m] of fonts) for (const [ch, o] of m) { if (!byPage.has(o.page)) byPage.set(o.page, []); byPage.get(o.page).push({ f, ch, g: o.g }); }
  const em = new Map();   // 글꼴 → Map(글자 → { sh, stroke, x0, y0, h })
  for (const pi of [...byPage.keys()].sort((a, b) => byPage.get(b).length - byPage.get(a).length).slice(0, maxPages)) {
    let pg = null;
    try { pg = await glyphs.page(pi); } catch { pg = null; }
    if (!pg) continue;
    for (const w of byPage.get(pi)) {
      const gp = pg.path(w.f, w.g);
      if (!gp?.path) continue;
      const polys = glyphPolys(gp.path), sh = shapeOf(polys);
      if (!sh) continue;
      let y0 = Infinity, y1 = -Infinity, x0 = Infinity;
      for (const q of polys) for (const [x, y] of q) { if (y < y0) y0 = y; if (y > y1) y1 = y; if (x < x0) x0 = x; }
      let m = em.get(w.f); if (!m) em.set(w.f, m = new Map());
      m.set(w.ch, { sh, stroke: strokeOf(polys), x0, y0, h: y1 - y0 });
    }
    try { pg.release(); } catch { /* 무시 */ }
  }
  const page = items.map(it => { const up = it.polys.map(q => q.map(([x, y]) => [x, -y])); return { ...it, sh: shapeOf(up), strokeHU: strokeOf(up) / 1000 }; });
  let best = null;
  for (const [f] of fonts) {
    const m = em.get(f);
    if (!m) continue;
    const pairs = page.filter(it => it.sh && m.has(it.ch)).map(it => ({ it, e: m.get(it.ch) }));
    if (pairs.length * 2 <= items.length) continue;
    const sim = pairs.reduce((s, q) => s + shapeSim(q.it.sh, q.e.sh), 0) / pairs.length;
    if (!best || sim > best.sim) best = { f, sim, pairs };
  }
  if (debug) console.error('[윤곽글꼴]', items.map(i => i.ch).join(''), best ? `${best.f} ${best.sim.toFixed(3)} (${best.pairs.length}/${items.length})` : '없음');
  if (!best || best.sim < 0.6) return null;
  const size = median(best.pairs.map(q => (q.it.box.y1 - q.it.box.y0) / q.e.h));
  const base = median(best.pairs.map(q => q.it.box.y1 + q.e.y0 * size));
  const ratio = median(best.pairs.map(q => (q.it.strokeHU / size * 1000) / (q.e.stroke || 1)));
  const lsb = median(best.pairs.map(q => q.e.x0));
  const a = adv.get(best.f) || new Map(), m = em.get(best.f);
  const per = items.map(it => { const e = m.get(it.ch); const x = it.box.x0 - (e ? e.x0 : lsb) * size; return { x, w: (a.get(it.ch) ?? 1) * size }; });
  return { font: best.f, face: resolve(best.f).face, bold: ratio >= 1.3, size, base, per, sim: +best.sim.toFixed(3), ratio: +ratio.toFixed(2) };
}
