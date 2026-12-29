// [hwpx-cowork] 2026-12-21 윤곽 글자 줄 → PaddleOCR 로 글자(사용자 지시 — PDF 불러올 때 개인이 OCR 을 고르면, opts.ocr === 'paddle').
// 글자를 글꼴 글자가 아니라 채운 윤곽 경로로 그린 PDF(한/글 PDF 의 '글자를 그림으로' — HWPX Cowork.pdf 는 쪽마다 글자 0, 윤곽 경로 수백)를 글로 되살린다.
// 1) 글자처럼 생긴 채움 경로(닫힌 윤곽, 선·무늬 없음, 축에 나란한 네모 하나가 아님, 크기 1.5pt~60pt)를 고른다.
// 2) 키 큰 것부터 줄 띠를 만들고, 띠와 위아래가 겹치는 것(문장부호·작은 글자 포함)을 그 줄에 넣는다. 줄 안에서 글자 높이 1.5배 넘게 떨어지면 다른 덩이.
// 3) 덩이마다 그 경로만 흰 바탕 검은 글로 그려(높이 48px) 인식하고, 인식한 글자의 x 를 윤곽 상자에 짝짓는다(시간 칸 → 상자).
//    상자 하나에 글자 하나 = 그 글자, 여럿 = 상자를 나눠, 없음 = 그 윤곽만 따로 한 번 더 읽는다(그래도 없으면 경로 그대로).
// 4) 글자 자리 = 윤곽 왼쪽, 기준선·크기 = 줄의 한글 윤곽 아래 끝·높이에서(한글 글자 높이 ≈ 0.9em), 진행 = 다음 윤곽까지(붙은 글자) 또는 제 폭.
//    빈칸은 만들지 않는다 — 글자 사이 틈이 넓으면 문단 조립(text.js)이 빈칸으로 넣는다(glyphtext.js 와 같다).
// 지키는 것: 인식 확률 평균 0.6 아래 덩이·글자가 하나도 짝지어지지 않은 덩이는 건드리지 않는다(경로 그대로 — 예전 결과).
import { artSvg } from './vector.js';
import { pathPolys } from './glyphtext.js';

const SVG_H = 48;
const BOLD_INK = 0.35;
const MIN_SCORE = 0.6;
const FALLBACK = { font: 'HCRDotum', fontId: null, color: '#000000', dir: [1, 0], hscale: 100, cs: 0, bold: 0, sw: 0, space: 0, vertical: false, alpha: 1 };

function axisRect(p) {
  if (p.subs.length !== 1) return false;
  const segs = p.subs[0].segs;
  if (segs.some(g => g.t === 'C')) return false;
  const pts = segs.map(g => g.a);
  if (pts.length < 4 || pts.length > 5) return false;
  return pts.every(([x, y]) => (Math.abs(x - p.box.x0) < 3 || Math.abs(x - p.box.x1) < 3) && (Math.abs(y - p.box.y0) < 3 || Math.abs(y - p.box.y1) < 3));
}

/** 경로 넓이 ÷ 상자 넓이(짝수-홀수 규칙 없이 부분 경로 넓이 합의 절댓값) */
function fillRatio(p) {
  let a = 0;
  for (const q of pathPolys(p)) { let s = 0; for (let i = 0; i < q.length; i++) { const [x0, y0] = q[i], [x1, y1] = q[(i + 1) % q.length]; s += x0 * y1 - x1 * y0; } a += s / 2; }
  const box = (p.box.x1 - p.box.x0) * (p.box.y1 - p.box.y0);
  return box > 0 ? Math.abs(a) / box : 0;
}

/** 글자 후보 경로 — seed(줄을 세우는 글자: 곡선·여러 획 꼴, 높이 3pt 넘음) · attach(줄에 붙기만: 네모 하나('I'·'-'·'▪')·작은 점('.'·',')) */
function candidates(scene) {
  const out = [];
  for (const p of scene.paths) {
    if (!p.fill || p.stroke || p.pattern || (p.alpha ?? 1) < 0.99 || !p.subs?.length) continue;
    const w = p.box.x1 - p.box.x0, h = p.box.y1 - p.box.y0;
    if (h < 40 && w < 40) continue;                 // 0.4pt 밑(티끌)
    if (h > 6000 || w > 6000) continue;             // 60pt 넘는 것(장식 도형)
    const thin = w > 2.5 * Math.max(h, 300);         // 가로로 긴 띠 — 화살표 줄기·줄표면 줄 가운데에만 붙인다(밑줄은 빼려고 — 아래)
    if (thin && w > 3000) continue;
    if (p.subs.some(s => !s.closed && Math.hypot(s.segs[0].a[0] - s.segs.at(-1).b[0], s.segs[0].a[1] - s.segs.at(-1).b[1]) > 5)) continue;
    const rect = axisRect(p);
    // 세로 막대('I'·'l'·'|'): 좁고(폭 < 0.3 × 높이) 상자를 거의 채운 꼴 — 꼭짓점이 더 찍힌 네모도(axisRect 가 못 잡는 것)
    const bar = w < 0.3 * h && fillRatio(p) > 0.85;
    out.push({ p, box: p.box, h, w, thin, bar, seed: !rect && !bar && !thin && h >= 300 });
  }
  return out;
}

/** 줄 덩이: [{ items:[cand], top, bottom, H, color }] — 붙은(겹친) 윤곽은 한 글자 덩이(clusters)로 묶어 둔다 */
function rows(cands) {
  const tall = cands.filter(k => k.seed).sort((a, b) => b.h - a.h);
  const lines = [];
  for (const k of tall) {
    let best = null;
    for (const r of lines) {
      if (k.h > 1.3 * r.H) continue;
      const ov = Math.min(k.box.y1, r.bottom + 0.35 * r.H) - Math.max(k.box.y0, r.top - 0.15 * r.H);
      if (ov < 0.6 * k.h) continue;
      const gap = Math.max(0, r.x0 - k.box.x1, k.box.x0 - r.x1);
      if (gap > 1.5 * r.H) continue;
      if (!best || gap < best.gap) best = { r, gap };
    }
    if (best) { const r = best.r; r.items.push(k); r.x0 = Math.min(r.x0, k.box.x0); r.x1 = Math.max(r.x1, k.box.x1); r.colors.set(k.p.fill, (r.colors.get(k.p.fill) || 0) + 1); }
    else lines.push({ items: [k], top: k.box.y0, bottom: k.box.y1, H: k.h, x0: k.box.x0, x1: k.box.x1, colors: new Map([[k.p.fill, 1]]) });
  }
  // 한 줄이 여러 띠로 갈렸으면(키 큰 글자부터 세워 서로 멀리 떨어진 곳에서 띠가 따로 생김) 합친다: 위아래가 절반 넘게 겹치고 높이가 비슷하면
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < lines.length && !changed; i++) for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i], b = lines[j];
      const ov = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ov < 0.5 * Math.min(a.H, b.H) || Math.max(a.H, b.H) > 1.3 * Math.min(a.H, b.H)) continue;
      a.items.push(...b.items); a.x0 = Math.min(a.x0, b.x0); a.x1 = Math.max(a.x1, b.x1);
      for (const [c, n] of b.colors) a.colors.set(c, (a.colors.get(c) || 0) + n);
      if (b.H > a.H) { a.H = b.H; a.top = b.top; a.bottom = b.bottom; }
      lines.splice(j, 1); changed = true; break;
    }
  }
  for (const r of lines) r.color = [...r.colors].sort((a, b) => b[1] - a[1])[0][0];
  // 붙기만 하는 것: 줄 띠 안에 들고, 줄 글자와 같은 색, 줄 높이보다 크지 않고, 줄 끝에서 1 × 높이 안
  for (const k of cands) {
    if (k.seed) continue;
    let best = null;
    for (const r of lines) {
      // 색: 가로로 가장 가까운 줄 글자와 같아야 한다(한 띠에 다른 색 단이 나란할 수 있다 — 다수결 색이면 옆 단 색에 밀려 'I' 가 빠졌다)
      let near = null, nd = Infinity;
      for (const q of r.items) { if (!q.seed) continue; const d = Math.max(0, q.box.x0 - k.box.x1, k.box.x0 - q.box.x1); if (d < nd) { nd = d; near = q; } }
      if (!near) continue;
      // 위아래·크기는 그 가까운 글자로 잰다(한 띠에 높이가 다른 단이 합쳐질 수 있다)
      const nh = near.h, top = near.box.y0, bottom = near.box.y1;
      if (k.p.fill !== near.p.fill || k.h > 1.25 * nh || k.w > (k.thin ? 2.5 : 1.5) * nh) continue;
      if (k.thin) { const cy = (k.box.y0 + k.box.y1) / 2; if (cy < top + 0.25 * nh || cy > bottom - 0.15 * nh) continue; }   // 줄 가운데(화살표·줄표) — 밑줄(아래 끝 밖)은 아니다
      if (k.box.y0 < top - 0.25 * nh || k.box.y1 > bottom + 0.4 * nh) continue;
      if (nd > 1.0 * nh) continue;   // 가장 가까운 줄 글자에서 1 × 높이 안
      if (!best || nd < best.gap) best = { r, gap: nd };
    }
    if (best) best.r.items.push(k);
  }
  if (process.env.PDF2_OCR_ROWS) for (const r of lines) console.error(`[줄] y=${r.top}-${r.bottom} H=${r.H} ` + r.items.map(k => `${Math.round(k.box.x0)}${k.seed ? '' : '*'}(${Math.round(k.w)}x${Math.round(k.h)})`).join(' '));
  // 줄 안에서 큰 틈(1.5 × 높이)으로 덩이를 나눈다(단·표 칸이 나란한 쪽), 덩이 안의 겹친 윤곽은 한 글자로
  const segs = [];
  for (const r of lines) {
    r.items.sort((a, b) => a.box.x0 - b.box.x0);
    let cur = [r.items[0]], right = r.items[0].box.x1;
    const flush = () => { if (cur.length) segs.push({ ...r, items: clusters(cur, r.H) }); };
    for (const k of r.items.slice(1)) {
      if (k.box.x0 - right > 1.5 * r.H) { flush(); cur = []; right = -Infinity; }
      cur.push(k); right = Math.max(right, k.box.x1);
    }
    flush();
  }
  return segs;
}

/** 가로로 겹치거나 맞닿은(0.03 × 높이 안) 윤곽 → 한 덩이 { p(첫 경로), parts:[경로], box, h, w } */
function clusters(items, H) {
  const out = [];
  for (const k of items) {
    const last = out.at(-1);
    // 세로 막대 하나('I'·'l'·'|')는 옆 글자와 맞닿아도 따로 둔다('AI' 의 I 가 A 에 묻혀 읽히지 않던 것)
    if (last && !k.bar && !last.bar && k.box.x0 <= last.box.x1 + 0.03 * H && Math.min(k.box.x1, last.box.x1) - k.box.x0 > -0.03 * H) {
      last.parts.push(k.p);
      last.box = { x0: Math.min(last.box.x0, k.box.x0), y0: Math.min(last.box.y0, k.box.y0), x1: Math.max(last.box.x1, k.box.x1), y1: Math.max(last.box.y1, k.box.y1) };
      last.w = last.box.x1 - last.box.x0; last.h = last.box.y1 - last.box.y0;
    } else out.push({ p: k.p, parts: [k.p], box: { ...k.box }, h: k.h, w: k.w, bar: k.bar });
  }
  return out;
}

function boxOf(items) {
  return { x0: Math.min(...items.map(k => k.box.x0)), y0: Math.min(...items.map(k => k.box.y0)), x1: Math.max(...items.map(k => k.box.x1)), y1: Math.max(...items.map(k => k.box.y1)) };
}

/** 윤곽들 → 흰 바탕 검은 글 RGBA(높이 48px) + 그림 x(px) ↔ 쪽 HU 비 */
async function render(items, H, resvg) {
  const b = boxOf(items), pad = 0.25 * H;
  const box = { x0: b.x0 - pad, x1: b.x1 + pad, y0: Math.min(b.y0, b.y1 - H) - 0.2 * H, y1: b.y1 + 0.2 * H };
  const paths = items.flatMap(k => k.parts).map(p => ({ ...p, fill: '#000000', stroke: null, clip: null, alpha: 1, pattern: null }));
  const svg = artSvg(paths, box).replace(/^(<svg[^>]*>)/, `$1<rect x="0" y="0" width="${box.x1 - box.x0}" height="${box.y1 - box.y0}" fill="#ffffff"/>`);
  const r = new resvg(svg, { fitTo: { mode: 'height', value: SVG_H }, shapeRendering: 2 });
  const img = r.render();
  const out = { rgba: new Uint8Array(img.pixels), width: img.width, height: img.height, box, scale: (box.x1 - box.x0) / img.width };
  img.free(); r.free();
  return out;
}

/** 그린 줄 그림에서 한 글자 덩이 상자의 잉크 농도(0~1 — 검은 정도의 평균). 굵은 글자일수록 크다(크기와 상관없이 — 줄마다 같은 높이로 그린다) */
function inkDensity(img, k) {
  const x0 = Math.max(0, Math.floor((k.box.x0 - img.box.x0) / img.scale)), x1 = Math.min(img.width, Math.ceil((k.box.x1 - img.box.x0) / img.scale));
  const y0 = Math.max(0, Math.floor((k.box.y0 - img.box.y0) / img.scale)), y1 = Math.min(img.height, Math.ceil((k.box.y1 - img.box.y0) / img.scale));
  let sum = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { sum += 1 - img.rgba[(y * img.width + x) * 4] / 255; n++; }
  return n ? sum / n : 0;
}

/** 'Al' → 'AI' (대문자 사이·대문자 뒤 낱말 끝의 l·| 은 I — 이 글꼴들의 I 는 세로 막대 하나다) */
function fixI(chs) {
  for (let i = 0; i < chs.length; i++) {
    if (!/[l|]/.test(chs[i].ch)) continue;
    const a = chs[i - 1]?.ch || '', b = chs[i + 1]?.ch || '';
    if (/[A-Z]/.test(a) && !/[a-z]/.test(b)) chs[i].ch = 'I';
  }
}

/**
 * 장면의 윤곽 글자를 PaddleOCR 로 읽어 글자로 바꾼다. recognize = paddleocr.js recognize, Resvg = @resvg/resvg-wasm 의 Resvg.
 * → { rows, read, made, left, ms }
 */
export async function ocrOutlineText(scene, { recognize, Resvg, debug = false } = {}) {
  const t0 = Date.now();
  const stat = { rows: 0, read: 0, made: 0, left: 0, glyphs: 0, ms: 0 };
  const cands = candidates(scene);
  if (!cands.length) return stat;
  const segs = rows(cands).filter(s => s.items.length);
  stat.glyphs = cands.length;
  const imgs = [];
  for (const s of segs) imgs.push(await render(s.items, s.H, Resvg));
  const res = await recognize(imgs);
  const text = scene.chars.filter(c => !c.space && !c.vertical && c.size > 0);
  const made = [], gone = new Set(), orphans = [];
  const PUNCT = /^[.,·:;'"“”‘’!?()\[\]\-~…]$/;
  // ① 줄마다 인식한 글자를 윤곽 덩이에 짝짓는다
  const work = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i], img = imgs[i], r = res[i], H = s.H, items = s.items;
    stat.rows++;
    if (debug) console.error(`[OCR] 쪽${scene.index + 1} y=${(s.bottom / 100).toFixed(1)} n=${items.length} ${r.score.toFixed(2)} ${JSON.stringify(r.text)}`);
    if (!r.chars.length || r.score < MIN_SCORE) continue;
    const all = r.chars.map(c => ({ ...c, cx: img.box.x0 + (c.x0 + c.x1) / 2 * img.scale }));
    const chs = all.filter(c => c.ch.trim());
    const spaces = all.filter(c => !c.ch.trim()).map(c => c.cx);
    fixI(chs);
    // 글자·숫자가 하나도 없는 줄(글머리 점·장식 기호만)은 그림으로 둔다 — 글로 바꿀 까닭이 없고 모양만 달라진다
    if (!chs.some(c => /[\p{L}\p{N}]/u.test(c.ch))) continue;
    const per = new Map(items.map(k => [k, []]));
    const mid = k => (k.box.x0 + k.box.x1) / 2;
    for (const c of chs) {
      // 글자 가운데 x 가 든 덩이(0.05 × 높이 여유) 가운데 가운데가 가장 가까운 것, 없으면 0.3 × 높이 안의 가장 가까운 덩이
      let hit = null, bd = Infinity;
      for (const k of items) if (c.cx >= k.box.x0 - 0.05 * H && c.cx <= k.box.x1 + 0.05 * H) { const d = Math.abs(c.cx - mid(k)); if (d < bd) { bd = d; hit = k; } }
      if (!hit) {
        for (const k of items) { const d = Math.max(k.box.x0 - c.cx, c.cx - k.box.x1); if (d < bd) { bd = d; hit = k; } }
        if (bd > 0.3 * H) hit = null;
      }
      if (hit) per.get(hit).push(c);
    }
    // 글자 한 개 크기 덩이에 글자가 둘 넘게 몰리고 옆 덩이가 비었으면 그쪽 끝 글자를 옆으로('AI' 의 I 가 A 쪽에 붙어 읽힌 것)
    for (let j = 0; j < items.length; j++) {
      const k = items[j], l = per.get(k);
      if (l.length < 2 || k.w > 1.3 * H) continue;
      const L = items[j - 1], R = items[j + 1];
      if (R && !per.get(R).length && l.at(-1).cx > mid(k) - 0.1 * H) per.get(R).push(l.pop());
      if (l.length >= 2 && L && !per.get(L).length && l[0].cx < mid(k) + 0.1 * H) per.get(L).push(l.shift());
    }
    if (![...per.values()].some(l => l.length)) continue;
    stat.read++;
    work.push({ s, per, spaces, img });
    for (let j = 0; j < items.length; j++) if (!per.get(items[j]).length) orphans.push({ k: items[j], j, w: work.at(-1) });
  }
  // ② 짝 없는 덩이: 구두점 옆의 작은 조각은 그 구두점의 일부(쉼표의 꼬리 등), 나머지는 그 덩이만 한 번 더 읽는다
  const solo = [];
  for (const o of orphans) {
    const { s, per } = o.w, H = s.H, items = s.items;
    if (o.k.h < 0.35 * H) {
      const nb = [items[o.j - 1], items[o.j + 1]].find(n => n && per.get(n).length === 1 && PUNCT.test(per.get(n)[0].ch)
        && Math.max(n.box.x0 - o.k.box.x1, o.k.box.x0 - n.box.x1) < 0.15 * H);
      if (nb) { nb.parts.push(...o.k.parts); o.done = true; continue; }
    }
    solo.push(o);
  }
  if (solo.length) {
    const pics = [];
    for (const o of solo) pics.push(await render([o.k], o.w.s.H, Resvg));
    const r2 = await recognize(pics);
    solo.forEach((o, n) => {
      const { s, per } = o.w, H = s.H, items = s.items;
      const t = r2[n].chars.filter(c => c.ch.trim());
      let ch = t.length === 1 && r2[n].score >= MIN_SCORE ? t[0].ch : null;
      const L = items[o.j - 1], R = items[o.j + 1];
      const lc = L && per.get(L).at(-1)?.ch, rc = R && per.get(R)[0]?.ch;
      // 세로 막대 하나(폭 < 0.25 높이) 옆이 대문자면 I
      if ((!ch || /[l|1]/.test(ch)) && o.k.w < 0.25 * o.k.h && o.k.h >= 0.6 * H && lc && /[A-Z]/.test(lc)) ch = 'I';
      // 옆 덩이가 글자를 둘 넘게 가졌고 그 끝 글자가 같으면(줄 인식이 이 덩이의 글자를 옆에 붙였다) 옮기기만
      if (ch && L && per.get(L).length >= 2 && lc === ch) { per.get(o.k).push(per.get(L).pop()); return; }
      if (ch && R && per.get(R).length >= 2 && rc === ch) { per.get(o.k).push(per.get(R).shift()); return; }
      if (!ch) { stat.left++; return; }
      per.get(o.k).push({ ch, cx: (o.k.box.x0 + o.k.box.x1) / 2 });
    });
  }
  // ③ 줄마다 크기·기준선·낱말 경계를 정하고 글자를 만든다
  const med = a => { const v = [...a].sort((x, y) => x - y); return v.length ? v[v.length >> 1] : 0; };
  const weights = [];
  const stemOf = list => {
    let A = 0, P = 0;
    for (const k of list) for (const q of k.parts) {
      let a = 0;
      for (const g of pathPolys(q)) { let t = 0; for (let i = 0; i < g.length; i++) { const [x0, y0] = g[i], [x1, y1] = g[(i + 1) % g.length]; t += x0 * y1 - x1 * y0; P += Math.hypot(x1 - x0, y1 - y0); } a += t / 2; }
      A += Math.abs(a);
    }
    return { A, P };
  };
  for (const { s, per, spaces, img } of work) {
    const items = s.items.filter(k => per.get(k).length), H = s.H;
    if (!items.length) continue;
    // 줄 크기·기준선: 한글 덩이 높이 ≈ 0.9em·아래 끝 ≈ 기준선 + 0.07em, 한글이 없으면 대문자·숫자 높이 ≈ 0.72em·아래 끝 = 기준선
    const han = items.filter(k => per.get(k).some(c => /[가-힣]/.test(c.ch)));
    const ref = han.length ? han : items.filter(k => k.h >= 0.6 * H);
    const refs = ref.length ? ref : items;
    // 크기: 붙은 한글 두 글자의 왼쪽 끝 사이(진행 ≈ 1em) — 대체 글꼴(진행 1em)로 그린 줄 폭이 원본과 같다. 표본이 적으면 높이 / 0.9
    const pitch = [];
    for (let j = 0; j + 1 < items.length; j++) {
      const a = items[j], b = items[j + 1];
      if (!han.includes(a) || !han.includes(b) || per.get(a).length !== 1 || per.get(b).length !== 1) continue;
      if (b.box.x0 - a.box.x1 < 0.2 * a.h) pitch.push(b.box.x0 - a.box.x0);
    }
    const hH = med(refs.map(k => k.h));
    let est = han.length ? (pitch.length >= 3 ? med(pitch) : hH / 0.9) : hH / 0.72;
    if (han.length) est = Math.min(hH / 0.75, Math.max(hH / 0.95, est));
    const size = Math.max(200, Math.round(est / 10) * 10);
    const base = han.length ? med(refs.map(k => k.box.y1)) - 0.07 * size : med(refs.map(k => k.box.y1));
    // 낱말 경계: OCR 이 빈칸을 낸 틈 또는 이 줄의 틈 분포에서 크게 벌어진 틈(가장 큰 뜀 — 없으면 0.22em)
    const gaps = items.slice(0, -1).map((k, j) => (items[j + 1].box.x0 - k.box.x1) / size);
    let T = 0.22;
    { const v = [...gaps].sort((a, b) => a - b); let best = 0;
      for (let j = 0; j + 1 < v.length; j++) { const jump = v[j + 1] - v[j]; if (v[j + 1] >= 0.12 && v[j] <= 0.3 && jump > best) { best = jump; T = (v[j] + v[j + 1]) / 2; } }
      if (best < 0.07) T = 0.22;
      T = Math.min(0.32, Math.max(0.17, T)); }   // 낱말 안 틈은 0.17em 을 넘기도 한다('확인할' 0.15)
    // 0.25em 넘는 틈은 늘 경계(HWPX Cowork.pdf: 낱말 안 틈 ≤ 0.21, 낱말 사이 ≥ 0.24 — 큰 제목은 0.28), OCR 이 빈칸을 낸 틈은 0.1em 넘으면 경계,
    // 그 사이(문턱 T 위)는 그 줄에 OCR 빈칸이 하나라도 있을 때만 — 빈칸 없는 한 낱말 줄('감사합니다.' 0.21)의 조금 넓은 틈을 가르지 않는다
    const spaceAt = j => spaces.some(x => x >= items[j].box.x1 - 0.1 * H && x <= items[j + 1].box.x0 + 0.1 * H);
    // [hwpx-cowork] 2026-12-29 숫자 '1' 옆 틈: 숫자 폭이 같은 글꼴에서 '1' 은 잉크가 좁아 양옆 틈이 넓게 재진다(예시2.pdf 실측 — '1' 뒤 0.26~0.30em·앞 0.15~0.21em,
    //   진짜 빈칸은 0.32~0.59em 이고 OCR 도 빈칸을 냈다). '1' 에 닿은 0.4em 아래 틈은 OCR 이 빈칸을 낸 때만 경계로 본다('1 학년'·'201 7'·'8,031 명' 이 붙는다).
    const isOne = k => { const l = per.get(k); return l.length === 1 && l[0].ch === '1'; };
    const byOne = j => (isOne(items[j]) || isOne(items[j + 1])) && !spaceAt(j);
    const boundary = gaps.map((g, j) => (g >= 0.25 && !(byOne(j) && g < 0.4)) || (g > 0.1 && spaceAt(j)) || (g >= T && spaces.length > 0 && !byOne(j)));
    if (process.env.PDF2_OCR_GAPS) console.error(`[틈] T=${T.toFixed(2)} ` + items.map((k, j) => per.get(k).map(c => c.ch).join('') + (j < gaps.length ? `(${gaps[j].toFixed(2)}${boundary[j] ? '|' : ''}${spaceAt(j) ? 's' : ''})` : '')).join(''));
    // 글꼴·색 본: 같은 줄(기준선 ±0.3em)의 진짜 글자 — 없으면 기본(함초롬돋움)
    let tpl = null, bd = Infinity;
    for (const c of text) { if (Math.abs(c.y - base) > 0.3 * size) continue; const d = Math.max(0, c.x - s.x1, s.x0 - c.x); if (d < bd) { bd = d; tpl = c; } }
    tpl = tpl ? { ...tpl } : { ...FALLBACK, tf: size, devx: 1 };
    // 굵기: 한글 글자의 잉크 농도 가운데값 — 보통 글꼴은 0.30 안팎, 굵은 글꼴은 0.39~0.45(HWPX Cowork.pdf 실측, 한/글이 윤곽으로 찍은 함초롬돋움·KoPub). 0.35 를 넘으면 굵게
    const dens = items.filter(k => per.get(k).some(c => /[가-힣]/.test(c.ch))).map(k => inkDensity(img, k)).sort((a, b) => a - b);
    const heavy = dens.length >= 2 ? dens[dens.length >> 1] > BOLD_INK : null;
    // [hwpx-cowork] 2026-12-29 획 굵기 어림 = 2 × 넓이 ÷ 둘레(가늘고 긴 획에서 넓이 ≈ 길이 × 굵기, 둘레 ≈ 2 × 길이) ÷ 글자 크기 — 한글 없는 줄(숫자·영문)의 굵기를 아래에서 정한다
    const ap = stemOf(items);
    const info = { heavy, stem: ap.P > 0 ? 2 * ap.A / ap.P / size : 0, A: ap.A, P: ap.P, size, base, han: han.length, chars: [], x0: items[0].box.x0, x1: items.at(-1).box.x1, fill: items[0].p.fill };
    weights.push(info);
    let prev = null;
    for (let j = 0; j < items.length; j++) {
      const k = items[j], l = per.get(k), next = items[j + 1];
      const end = next && !boundary[j] ? next.box.x0 : k.box.x1;   // 붙은 글자는 다음 덩이까지, 낱말 끝은 제 폭
      const w = (end - k.box.x0) / l.length;
      l.forEach((c, n) => {
        const ch = { ...tpl, c: c.ch, x: k.box.x0 + n * w, y: base, w, size, z: k.p.z, clip: k.p.clip, color: k.p.fill || tpl.color, space: 0,
          g: undefined, sp: undefined, lw: undefined, hsz: undefined, szc: undefined, outline: 1, ocr: 1, hscale: 100, cs: 0 };
        if (heavy !== null) ch.bold = heavy ? 1 : 0;
        if (n === 0 && j > 0 && boundary[j - 1] && prev) ch.spcPrev = prev;   // 낱말 경계(text.js 가 빈칸을 넣는다 — 틈이 좁아도)
        made.push(ch); info.chars.push(ch); prev = ch;
      });
      for (const q of k.parts) gone.add(q);
    }
  }
  // [hwpx-cowork] 2026-12-29 같은 글줄이 두 띠로 갈린 덩이 잇기. rows() 는 키가 1.3배 넘게 다른 띠를 합치지 않는다 — 키 큰 한글(1069)과 숫자(805, 1.33배)가 섞인
  //   표 행(예시2.pdf 12쪽)에서 숫자 띠('1,61'·'1,061'·'+1.3'·'84')와 한글 띠('6건'·'명'·'5점'·'.7%')가 따로 읽혀 그 사이에 빈칸이 들어갔다('1,61 6건').
  //   기준선·크기가 거의 같고(기준선 0.12em·크기 12% 안) 색이 같은 오른쪽 이웃 덩이와의 틈에 덩이 안과 같은 경계 규칙을 쓴다(0.25em, '1' 에 닿으면 0.4em — 위 실측).
  //   이으면: 앞 덩이 끝 글자의 진행을 뒤 덩이 첫 글자까지로, 한글이 있는 쪽의 크기·기준선·굵기를 한글 없는 쪽이 따른다(한글 높이로 잰 값이 더 믿을 만하다).
  {
    const live = weights.filter(q => q.chars.length);
    const groupOf = new Map(live.map(q => [q, [q]]));
    for (const a of live) {
      let best = null;
      for (const b of live) {
        if (b === a || b.fill !== a.fill || b.x0 < a.x1 - 0.05 * a.size) continue;
        const sz = Math.min(a.size, b.size);
        if (Math.abs(a.base - b.base) > 0.12 * sz || Math.max(a.size, b.size) > 1.12 * sz) continue;
        const g = (b.x0 - a.x1) / sz;
        if (!best || g < best.g) best = { b, g };
      }
      if (!best) continue;
      const last = a.chars.at(-1), first = best.b.chars[0];
      if (best.g >= (last.c === '1' || first.c === '1' ? 0.4 : 0.25)) continue;
      last.w = Math.max(last.w, first.x - last.x);
      delete first.spcPrev;
      const ga = groupOf.get(a), gb = groupOf.get(best.b);
      if (ga !== gb) { ga.push(...gb); for (const q of gb) groupOf.set(q, ga); }
    }
    for (const g of new Set(groupOf.values())) {
      if (g.length < 2) continue;
      const ref = g.filter(q => q.han).sort((p, q) => q.han - p.han)[0];
      if (ref) {
        for (const q of g) {
          if (q === ref || q.han) continue;
          for (const ch of q.chars) { ch.size = ref.size; ch.y = ref.base; if (ref.heavy !== null) ch.bold = ref.heavy ? 1 : 0; }
          q.heavy = ref.heavy; q.size = ref.size;
        }
      } else {
        // 한글이 하나도 없는 묶음('84' + '.7%'): 획 굵기를 묶음 전체로 다시 잰다(아래 문턱이 한 번에 정한다)
        //   크기·기준선은 숫자·대문자만으로 된 쪽을 따른다(크기 어림이 '숫자·대문자 높이 ≈ 0.72em' 이라 '%'·문장부호가 낀 쪽보다 믿을 만하다 — 같으면 글자가 많은 쪽)
        const plain = q => q.chars.filter(c => /[0-9A-Z]/.test(c.c)).length / q.chars.length;
        const lead = [...g].sort((p, q) => plain(q) - plain(p) || q.chars.length - p.chars.length)[0];
        const A = g.reduce((n, q) => n + q.A, 0), P = g.reduce((n, q) => n + q.P, 0);
        for (const q of g) { q.stem = P > 0 ? 2 * A / P / lead.size : 0; if (q !== lead) { for (const ch of q.chars) { ch.size = lead.size; ch.y = lead.base; } q.size = lead.size; } }
      }
    }
  }
  // 한글이 없어 굵기를 못 정한 줄(큰 숫자 '55.3%' 등): 같은 쪽 보통 한글 줄의 획 굵기 가운데값보다 12% 넘게 굵으면 굵게(그 쪽에 굵은 줄·보통 줄이 다 있고 15% 넘게 벌어질 때만).
  //   예시2.pdf 실측(획 굵기 ÷ 크기): 한글 보통 0.070~0.074 · 한글 굵게 0.098~0.102 · 숫자 보통 0.065~0.073 · 숫자 굵게 0.084~0.097(숫자 줄은 크기를 높이 ÷ 0.72 로 어림해 한글보다 낮게 나온다)
  {
    const of = v => med(weights.filter(q => q.heavy === v && q.stem > 0).map(q => q.stem));
    const hv = of(true), lt = of(false);
    if (process.env.PDF2_OCR_GAPS) console.error('[굵기] 굵은 ' + hv.toFixed(3) + ' 보통 ' + lt.toFixed(3) + ' | ' + weights.map(q => `${q.chars.map(c => c.c).join('').slice(0, 8)}:${q.heavy === null ? '?' : q.heavy ? 'B' : 'r'}${q.stem.toFixed(3)}`).join(' '));
    if (hv > 0 && lt > 0 && hv > 1.15 * lt) for (const q of weights) if (q.heavy === null && q.stem > 0) for (const ch of q.chars) ch.bold = q.stem > 1.12 * lt ? 1 : 0;
  }
  if (made.length) {
    scene.paths = scene.paths.filter(p => !gone.has(p));
    scene.chars.push(...made);
    scene.chars.sort((a, b) => a.z - b.z);
  }
  stat.made = made.length;
  stat.ms = Date.now() - t0;
  return stat;
}
