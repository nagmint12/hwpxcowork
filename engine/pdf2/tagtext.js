// [hwpx-cowork] 2026-12-29 그림·윤곽선으로 찍힌 글자를 PDF 구조 태그의 원문으로 되살린다.
// PowerPoint·Word 는 넣을 수 없는 글꼴(굵기만 다른 OTF 등)·투명한 테두리가 걸린 글을 글자가 아니라 그림(색 2×2 + 투명 가림)이나 채운 윤곽으로 PDF 에 찍지만, 구조 태그의 Span 에 원문을
// 남긴다: << /S /Span /ActualText (글) /K [MCID] /Pg 쪽 >> — 그 MCID 의 그리기 명령(BDC … EMC)이 그 글이다. 예전에는 글자마다 그림이 되어(인포그래픽 5쪽에 그림 1,390개) 글이 빠지고 한/글 인쇄가 7분 걸렸다.
// 자리·크기는 잉크에서 잰다. 잉크 위·아래 끝(em, Pretendard·KoPub 실측): 한글 −0.09~0.81, 숫자·대문자 0~0.71, 소문자 0~0.53(윗획 0.74·아랫획 −0.2), 괄호 −0.2~0.74.
import zlib from 'node:zlib';
import { naturalAdvance } from './pptflow.js';
import { resolveFont } from './fonts.js';
import { toRgba } from './png.js';
import { pathPolys } from './glyphtext.js';
import { decide, maskOf, synthAdvance, twinOf } from './otfmatch.js';   // [hwpx-cowork] 2026-12-30 글자 그림의 글꼴 알아내기

const latin1 = b => Buffer.from(b).toString('latin1');
function pdfText(s) {
  let buf;
  if (s[0] === '<') buf = Buffer.from(s.slice(1, -1).replace(/\s+/g, ''), 'hex');
  else buf = Buffer.from(s.slice(1, -1).replace(/\\(?:([0-7]{1,3})|\r?\n|([\s\S]))/g, (_, o, c) => (o ? String.fromCharCode(parseInt(o, 8)) : c ? ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' })[c] ?? c : '')), 'latin1');
  return buf[0] === 0xFE && buf[1] === 0xFF ? Buffer.from(buf.subarray(2, 2 + ((buf.length - 2) & ~1))).swap16().toString('utf16le') : buf.toString('latin1');
}
function scan(text, out) {
  const re = /\/ActualText\s*(<[0-9A-Fa-f\s]*>|\((?:\\[\s\S]|[^\\()])*\))/g; let m;
  while ((m = re.exec(text))) {
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 220), before = text.slice(Math.max(0, m.index - 160), m.index);
    const k = /^[^>]*?\/K\s*\[?\s*(\d+)\s*(?:\]|\/|>)/.exec(after), pg = /^[^>]*?\/Pg\s+(\d+)\s+\d+\s+R/.exec(after) || /\/Pg\s+(\d+)\s+\d+\s+R[^<]*$/.exec(before);
    if (!k || !pg) continue;
    const t = pdfText(m[1]); if (!t) continue;
    if (!out.has(+pg[1])) out.set(+pg[1], new Map());
    out.get(+pg[1]).set(+k[1], t);
  }
}
/** PDF 바이트 → Map(쪽 객체 번호 → Map(MCID → 원문)). 태그가 없으면 빈 Map */
export function structTexts(bytes) {
  const out = new Map(), text = latin1(bytes);
  if (!text.includes('/StructTreeRoot') && !text.includes('/MarkInfo') && !text.includes('/ObjStm')) return out;
  scan(text, out);
  const re = /\/Type\s*\/ObjStm[\s\S]{0,400}?stream\r?\n/g; let m;
  while ((m = re.exec(text))) {
    const head = text.slice(text.lastIndexOf('<<', m.index), m.index + m[0].length); if (!/FlateDecode/.test(head)) continue;
    const start = m.index + m[0].length, len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(head), end = len ? start + Number(len[1]) : text.indexOf('endstream', start);
    try { const t = latin1(zlib.inflateSync(bytes.subarray(start, end))); if (t.includes('/ActualText')) scan(t, out); } catch { /* 이 묶음은 건너뛴다 */ }
  }
  return out;
}

const HAN = /[가-힣一-鿿ㄱ-ㅎ「」『』]/, STRONG = /[가-힣一-鿿0-9A-Za-z%()「」『』&?!#$/]/;
const ext = c => (HAN.test(c) ? [-.09, .806] : /[()[\]{}|/\\]/.test(c) ? [-.2, .74] : /[0-9A-Z&?!#$%]/.test(c) ? [0, .709] : /[gpqy]/.test(c) ? [-.2, .53] : /[bdfhklt]/.test(c) ? [0, .74] : c === 'j' ? [-.2, .74] : c === 'i' ? [0, .72] : /[a-z]/.test(c) ? [0, .53]
  : /[,;]/.test(c) ? [-.13, .1] : c === '.' ? [0, .11] : /[-–—~∼+=<>→←]/.test(c) ? [.2, .42] : /['"’‘“”*]/.test(c) ? [.45, .74] : c === ':' ? [0, .5] : /[·ㆍ・･•▪■□○●◦]/.test(c) ? [.15, .6] : [0, .7]);
const side = c => (HAN.test(c) ? .045 : /[0-9A-Za-z]/.test(c) ? .05 : .06);

/** 그림의 잉크: 단위 정사각 안 상자(u0,v0,u1,v1 — v 는 위에서 아래), 색, 획 굵기 재료 */
function inkOf(obj) {
  const im = obj && toRgba(obj); if (!im) return null;
  const { width: W, height: H, rgba: d } = im; let x0 = W, y0 = H, x1 = -1, y1 = -1, A = 0, P = 0, r = 0, g = 0, b = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, a = d[i + 3];
    if (a > 60) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    P += Math.abs(a - (x + 1 < W ? d[i + 7] : 0)) + Math.abs(a - (y + 1 < H ? d[i + W * 4 + 3] : 0));
    if (a) { A += a; r += d[i] * a; g += d[i + 1] * a; b += d[i + 2] * a; }
  }
  if (x1 < 0 || A >= 250 * W * H) return null;                            // 투명 가림이 없는 보통 그림이면 글자 그림이 아니다
  const hx = v => Math.round(v / A).toString(16).padStart(2, '0').toUpperCase();
  // [hwpx-cowork] 2026-12-30 글자만의 가림(글꼴 알아내기) — 색 그림보다 가림이 큰 것(Word·PowerPoint 의 글자 그림은 단색이다)
  const mask = () => maskOf(W, H, (x, y) => d[(y * W + x) * 4 + 3] > 127);
  return { mask, u0: x0 / W, v0: y0 / H, u1: (x1 + 1) / W, v1: (y1 + 1) / H, W, H, A: A / 255, P: P / 255 * 0.785, color: '#' + hx(r) + hx(g) + hx(b) };
}

/**
 * 쪽 장면에 되살린 글자를 넣고 그 그림·윤곽을 뺀다. tags = Map(MCID → 원문), fonts = 글꼴 정보, docFont = 앞 쪽들에서 많이 쓴 글꼴 이름
 * 돌려줌 { spans, made, left }
 */
export async function applyTagText(scene, tags, { fonts, getImage, docFont = null, seenOtf, otfNames = false } = {}) {
  const stat = { spans: 0, made: 0, left: 0 }; if (!tags?.size) return stat;
  const live = new Set(scene.chars.filter(c => !c.space).map(c => c.mc)), by = new Map();
  for (const k of ['paths', 'images']) for (const o of scene[k]) { if (o.mc == null || live.has(o.mc) || !tags.get(o.mc)?.trim()) continue; if (!by.has(o.mc)) by.set(o.mc, { paths: [], images: [] }); by.get(o.mc)[k].push(o); }
  if (!by.size) return stat;
  const use = new Map(); for (const c of scene.chars) if (!c.space && /[가-힣]/.test(c.c)) use.set(c.font, (use.get(c.font) || 0) + 1);
  // 한글 글자가 하나도 없는 쪽(글이 모두 윤곽·그림): 그 쪽 영문·숫자에 가장 많이 쓴 아는 글꼴, 그것도 없으면 맑은 고딕
  if (!use.size && !docFont) for (const c of scene.chars) if (!c.space && resolveFont(c.font, fonts.get(c.font) || {}).known) use.set(c.font, (use.get(c.font) || 0) + 1);
  const font = [...use].sort((a, b) => b[1] - a[1])[0]?.[0] || docFont || 'MalgunGothic', face = resolveFont(font, fonts.get(font) || {}).face;
  const spans = [];
  for (const [mc, g] of [...by].sort((a, b) => a[0] - b[0])) {
    const t = tags.get(mc).replace(/[\r\n\u200b]+/g, ' ').trim(); let q = null;
    if (g.images.length === 1 && !g.paths.length) {
      const im = g.images[0]; let ink = null; try { ink = inkOf(await getImage(im)); } catch { ink = null; } if (!ink) continue;
      const m = im.m, at = (u, v) => [m[0] * u + m[2] * (1 - v) + m[4], m[1] * u + m[3] * (1 - v) + m[5]], wu = Math.hypot(m[0], m[1]), hv = Math.hypot(m[2], m[3]); if (!wu || !hv) continue;
      q = { ink, at, hv, o: at(ink.u0, ink.v1), dir: [m[0] / wu, m[1] / wu], down: [-m[2] / hv, -m[3] / hv], w: (ink.u1 - ink.u0) * wu, h: (ink.v1 - ink.v0) * hv, color: ink.color, stem: ink.P ? 2 * ink.A / ink.P * (wu / ink.W + hv / ink.H) / 2 : 0, z: im.z, clip: im.clip };
    } else if (g.paths.length && !g.images.length) {
      const fs = g.paths.filter(p => p.fill); if (!fs.length) continue;
      const b = { x0: Math.min(...fs.map(p => p.box.x0)), y0: Math.min(...fs.map(p => p.box.y0)), x1: Math.max(...fs.map(p => p.box.x1)), y1: Math.max(...fs.map(p => p.box.y1)) }; let A = 0, P = 0;
      for (const p of fs) { let a = 0; for (const s of pathPolys(p)) for (let i = 0; i < s.length; i++) { const [x0, y0] = s[i], [x1, y1] = s[(i + 1) % s.length]; a += (x0 * y1 - x1 * y0) / 2; P += Math.hypot(x1 - x0, y1 - y0); } A += Math.abs(a); }
      // 세로로 긴 상자에 글자가 셋 넘으면 눕힌 글(차트 이름표) — 아래에서 위로 읽는 것으로 본다
      const up = [...t].length >= 3 && b.y1 - b.y0 > 1.4 * (b.x1 - b.x0);
      q = { o: up ? [b.x1, b.y1] : [b.x0, b.y1], dir: up ? [0, -1] : [1, 0], down: up ? [1, 0] : [0, 1], w: up ? b.y1 - b.y0 : b.x1 - b.x0, h: up ? b.x1 - b.x0 : b.y1 - b.y0, color: fs[0].fill, stem: P ? 2 * A / P : 0, z: Math.min(...g.paths.map(p => p.z)), clip: fs[0].clip };
    } else continue;
    const cs = [...t], e = cs.filter(c => c !== ' ').map(ext), hi = Math.max(...e.map(v => v[1])), lo = Math.min(...e.map(v => v[0]));
    spans.push({ mc, g, t, cs, hi, lo, strong: cs.some(c => STRONG.test(c)), size: q.h / (hi - lo), ...q });
  }
  // [hwpx-cowork] 2026-12-30 글자 그림(이름이 사라진 OTF)의 글꼴: 같은 크기의 그림을 모아 표의 글꼴과 견준다(otfmatch.js). 정하면 그 글꼴의 크기·기준선·폭으로 놓고, 못 정하면 아래 예전 길 그대로.
  const pics = process.env.PDF2_OTF_MATCH === '0' ? [] : spans.filter(s => s.ink);
  if (pics.length > 1) {
    const dbg = process.env.PDF2_OTF_DEBUG ? m => console.error('글꼴', scene.index + 1, m) : null, got = decide(pics.map(s => ({ m: s.ink.mask(), t: s.t, hv: s.hv, line: s.at(0, 0)[0] * s.down[0] + s.at(0, 0)[1] * s.down[1] })), { debug: dbg, seen: seenOtf });
    pics.forEach((s, i) => { s.otf = got[i]; s.hpx = s.ink.H; });
    // 표에 없는 글자(→·※ 등)가 든 그림은 같은 줄의 옆 그림(같은 높이·같은 색)의 글꼴을 따른다
    for (const s of pics) if (!s.otf && !got.known[pics.indexOf(s)]) { const n = pics.filter(q => q.otf && !q.otf.lent && q.hpx === s.hpx && Math.abs(q.hv - s.hv) < 6 && q.color === s.color && Math.abs(q.mc - s.mc) <= 6 && Math.abs((q.at(0, 0)[0] - s.at(0, 0)[0]) * s.down[0] + (q.at(0, 0)[1] - s.at(0, 0)[1]) * s.down[1]) < 0.3 * s.hv).sort((a, b) => Math.abs(a.mc - s.mc) - Math.abs(b.mc - s.mc))[0]; if (n) { const o = n.otf, sp = o.bold ? synthAdvance(o.face) : 0, more = Math.abs(o.gap - sp) > 0.012 ? o.gap : sp; let x = 0; s.otf = { ...o, lent: 1, pens: s.cs.flatMap(c => { const p = x; x += (c === ' ' ? o.face.space / 1000 : o.face.get(c)?.adv ?? (naturalAdvance(o.face.name, 0, c) ?? 900) / 1000) + more; return c === ' ' ? [] : [p]; }) }; } }
    if (!otfNames) for (const s of pics) if (s.otf && !twinOf(s.otf.face)) s.otf = null;
    for (const s of pics) if (s.otf) { const o = s.otf, f = o.face; s.size = o.size; s.strong = true; const w = otfNames ? { face: f.name, bold: f.bold } : twinOf(f); s.bold = o.bold || w.bold ? 1 : 0; s.fname = f.ps; s.pen0 = s.at(0, o.base / s.ink.H); if (!fonts.has(f.ps)) fonts.set(f.ps, { name: f.ps, bold: w.bold, italic: false, face: w.face }); stat.fonts ||= {}; const k = f.name + (o.bold ? ' 굵게' : '') + (o.slant ? ' 기울임' : ''); stat.fonts[k] = (stat.fonts[k] || 0) + 1; }
  }
  const across = (a, b) => (b.o[0] - a.o[0]) * a.down[0] + (b.o[1] - a.o[1]) * a.down[1], along = (a, b) => (b.o[0] - a.o[0]) * a.dir[0] + (b.o[1] - a.o[1]) * a.dir[1];
  const sameDir = (a, b) => a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] > 0.99, strong = spans.filter(s => s.strong);
  for (const s of spans) s.b = s.otf ? across(s, { o: s.pen0 }) : s.lo * s.size;                              // 잉크 아래 끝 ~ 기준선(아래가 +) — 한글은 기준선이 잉크 아래 끝보다 위
  // 글자·숫자가 없는 조각('-'·'·' 등)의 크기는 잉크로 알 수 없다 — 같은 줄의 이웃 조각을 따른다
  for (const s of spans) if (!s.strong) { const n = strong.filter(q => sameDir(q, s) && Math.abs(q.mc - s.mc) <= 6 && Math.abs(across(q, s)) < q.size).sort((a, b) => Math.abs(a.mc - s.mc) - Math.abs(b.mc - s.mc))[0]; if (n) { s.size = n.size; s.strong = true; s.b = n.b - across(n, s); } }
  // 같은 줄·같은 색의 이웃 조각은 크기를 하나로(잉크로 잰 값은 글자에 따라 ±3% 흔들린다): 글자가 많은 쪽의 값
  const groups = [];
  for (const s of spans.filter(q => q.strong && !q.otf)) { const g = groups.findLast(v => { const p = v.at(-1); return sameDir(p, s) && p.color === s.color && Math.abs(p.size - s.size) < 0.09 * p.size && Math.abs(across(p, s) + s.b - p.b) < 0.12 * p.size && Math.abs(along(p, s)) < p.w + 6 * p.size; }); if (g) g.push(s); else groups.push([s]); }
  for (const g of groups) {
    const v = g.flatMap(s => s.cs.filter(c => STRONG.test(c)).map(c => [s.size, HAN.test(c) ? 2 : 1])).sort((a, b) => a[0] - b[0]), half = v.reduce((n, q) => n + q[1], 0) / 2;
    let n = 0, size = g[0].size; for (const [z, k] of v) { n += k; if (n >= half) { size = z; break; } }
    for (const s of g) s.size = Math.round(size / 25) * 25;
  }
  // 굵기: 획 굵기 ÷ 크기 — 작은 글자는 재는 값이 흔들려(8pt 숫자 0.07~0.09) 한 표 안에서 굵고 가는 숫자가 섞였다. 크기·색이 같은 조각들의 가운데값을 함께 보고, 그보다 뚜렷이 굵은 조각만 굵게
  const looks = new Map(); for (const s of spans) if (s.strong && !s.otf) { const k = Math.round(s.size / 50) + s.color; if (!looks.has(k)) looks.set(k, []); looks.get(k).push(s.stem / s.size); }
  for (const s of spans) if (s.strong && !s.otf) { const v = [...looks.get(Math.round(s.size / 50) + s.color)].sort((a, b) => a - b), m = v[v.length >> 1], own = s.stem / s.size; s.bold = m > 0.084 ? (own > 0.074 ? 1 : 0) : own > Math.max(0.098, 1.28 * m) ? 1 : 0; }
  const nat = (s, c) => { const g = s.otf && (c === ' ' ? { adv: s.otf.face.space / 1000 } : s.otf.face.get(c)); return g ? (g.adv + (s.otf.bold ? synthAdvance(s.otf.face) : 0)) * s.size : (naturalAdvance(s.otf ? s.otf.face.name : face, s.bold, c) ?? (HAN.test(c) ? 900 : 560)) / 1000 * s.size; }, made = [], gone = new Set(); let prev = null, tob = 1e6 + (scene.index || 0) * 1e4;
  for (const s of spans) {
    if (!s.strong || !(s.size >= 200 && s.size <= 30000)) { stat.left++; continue; }
    if (process.env.PDF2_TAG_DEBUG) console.error('태그', scene.index + 1, s.t, (s.size / 100).toFixed(2), 'stem', (s.stem / s.size).toFixed(3), s.bold, s.g.images.length ? '그림' : '윤곽');
    if (s.otf?.pens) {   // [hwpx-cowork] 2026-12-30 글꼴을 알아낸 그림: 글자마다 잰 펜 자리
      const o = s.pen0; let k = 0, x = 0; tob++;
      const mk = (c, at, w, space = 0) => ({ c, x: o[0] + s.dir[0] * at, y: o[1] + s.dir[1] * at, w, size: s.size, font: s.fname, fontId: '', color: s.color, dir: s.dir, hscale: 100, cs: 0, tf: s.size, devx: 1, tob, told: 1, bold: s.bold, ...(s.otf.slant ? { italic: 1 } : {}), sw: 0, space, vertical: 0, z: s.z, clip: s.clip, outline: 1, tag: 1, mc: s.mc }), row = [];
      for (const c of s.cs) { const w = nat(s, c); if (c !== ' ') x = s.otf.pens[k++] * s.size * s.otf.k; row.push(mk(c, x, w, c === ' ' ? 1 : 0)); x += w; }
      if (prev && sameDir(prev.s, s) && Math.abs((o[0] - prev.o[0]) * s.down[0] + (o[1] - prev.o[1]) * s.down[1]) < 0.2 * s.size) { const p0 = row[0], gap = (p0.x - prev.end[0]) * s.dir[0] + (p0.y - prev.end[1]) * s.dir[1]; if (gap > (/^[.,)\]}!?:;%]/.test(s.cs[0]) ? 0.45 : 0.12) * s.size && gap < (prev.s.otf ? 0.8 : 1.5) * s.size) made.push({ ...mk(' ', 0, gap, 1), x: prev.end[0], y: prev.end[1], z: prev.s.z }); }
      made.push(...row); prev = { s, o, end: [0, 1].map(i => o[i] + s.dir[i] * x) }; for (const p of s.g.images) gone.add(p); stat.spans++; stat.made += s.cs.length; continue;
    }
    const n = s.cs.length, sum = s.cs.reduce((a, c) => a + nat(s, c), 0), want = s.w + (side(s.cs[0]) + side(s.cs.at(-1))) * s.size, d = n > 1 ? (want - sum) / (n - 1) : 0;
    if (n > 1 && (d < -0.35 * s.size || d > 0.8 * s.size)) { stat.left++; continue; }   // 폭이 글과 맞지 않는다(두 줄·다른 모양) — 예전 길로
    // 잉크 아래 끝 → 기준선, 잉크 왼쪽 끝 → 첫 글자의 펜 자리
    const o = [0, 1].map(i => s.o[i] + s.down[i] * s.b - s.dir[i] * side(s.cs[0]) * s.size); let x = 0; tob++;
    const mk = (c, at, w, space = 0) => ({ c, x: o[0] + s.dir[0] * at, y: o[1] + s.dir[1] * at, w, size: s.size, font: s.fname || font, fontId: '', color: s.color, dir: s.dir, hscale: 100, cs: 0, tf: s.size, devx: 1, tob, told: 1, bold: s.bold, ...(s.otf?.slant ? { italic: 1 } : {}), sw: 0, space, vertical: 0, z: s.z, clip: s.clip, outline: 1, tag: 1, mc: s.mc });
    if (prev && sameDir(prev.s, s) && Math.abs((o[0] - prev.o[0]) * s.down[0] + (o[1] - prev.o[1]) * s.down[1]) < 0.2 * s.size) {   // 앞 조각과의 틈 = 빈칸
      const gap = (o[0] - prev.end[0]) * s.dir[0] + (o[1] - prev.end[1]) * s.dir[1];
      if (gap > (/^[.,)\]}!?:;%]/.test(s.cs[0]) ? 0.45 : 0.12) * s.size && gap < 1.5 * s.size) made.push({ ...mk(' ', -gap, gap, 1), z: prev.s.z });
    }
    for (const c of s.cs) { const w = nat(s, c); made.push(mk(c, x, w, c === ' ' ? 1 : 0)); x += w + d; }
    prev = { s, o, end: [0, 1].map(i => o[i] + s.dir[i] * (x - d)) }; for (const p of [...s.g.paths, ...s.g.images]) gone.add(p); stat.spans++; stat.made += n;
  }
  if (gone.size) { scene.paths = scene.paths.filter(p => !gone.has(p)); scene.images = scene.images.filter(p => !gone.has(p)); scene.chars.push(...made); }
  return stat;
}
