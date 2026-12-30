// [hwpx-cowork] PDF → HWPX 새 엔진 5단계: 쪽 해석.
// 장면(글자·경로·그림) → 쪽 구조: 표(격자)·문단·떠 있는 개체(도형·그림·글상자·글맵시).
//  · 펼침쪽(두 쪽을 나란히 찍은 PDF 쪽)은 논리 쪽 둘로 나눈다.
//  · 글 줄은 영역(본문·칸) 안에서 문단으로 묶는다: 줄 간격·들여쓰기·내어쓰기·정렬·탭 자리.
//  · 표로 못 가는 벡터는 한/글 그리기 개체(선·사각형·타원·다각형)로, 복잡한 덩이만 그림 한 장으로.
import { splitByImages, joinWords, classify, findHatches, clusters, touches } from './vector.js';
import { buildLines, stretchedAfter, rotatedLines, angleOf } from './text.js';
import { buildGrid } from './grid.js';

export const topOf = l => l.y - Math.round(0.85 * l.size);     // 한/글: 줄 기준선 = 줄 위 + round(0.85 × 글자 크기)
/** 줄에서 조각 일부만 남긴 줄: 자리와 글자 크기(남은 조각의 가장 큰 본문 글자)를 다시 잰다 */
export function lineOf(l, segs) {
  const sizes = segs.flatMap(s => s.runs.filter(r => !r.script).map(r => r.size));
  const size = sizes.length ? Math.max(...sizes) : l.size;
  // 기준선도 이 조각의 글자에서(한 줄로 묶인 크기 다른 조각은 기준선이 1pt 쯤 다를 수 있다): 가장 큰 글자의 기준선
  const cs = segs.flatMap(s => (s.chars || []).filter(c => !c.script && !c.space));
  const big = cs.length ? cs.reduce((a, c) => (c.size > a.size + 1 ? c : a)) : null;
  return { ...l, x0: segs[0].x0, x1: segs.at(-1).x1, segs, size, y: big ? big.y : l.y };
}

// 한/글 글머리표로 옮기는 기호(한 글자). 번호('1.'·'①'·'가.')는 글로 둔다.
const SYMBOL_MARK = /^[•◦▪▫■□●○◆◇▶▷►▸‣∙·❍❏▣◈✓✔\-–—]$/u;
const SYMBOL_FONT = /wingding|webding|dingbat|^symbol|[+]symbol/i;   // 기호 글꼴(글자 코드가 유니코드 기호가 아니다)
/** 줄 첫 조각 앞의 글자 n개와 뒤따르는 빈칸을 뺀 줄 */
function stripLead(line, n) {
  const seg = line.segs[0];
  let left = n, trimming = true;
  const runs = [];
  for (const r of seg.runs) {
    if (!trimming) { runs.push(r); continue; }
    const cs = [...r.text];
    while (left > 0 && cs.length) { if (cs.shift() !== ' ') left--; }
    if (left > 0) continue;
    while (cs.length && cs[0] === ' ') cs.shift();
    if (cs.length) { trimming = false; runs.push({ ...r, text: cs.join('') }); }
  }
  const chars = seg.chars.slice(n);
  if (!runs.length || !chars.length) return null;
  const s2 = { ...seg, runs, chars, x0: chars[0].x, text: runs.map(r => r.text).join('') };
  return { ...line, x0: s2.x0, segs: [s2, ...line.segs.slice(1)] };
}
const BULLET = /^([ㅇ•◦▪▫■□●○◆◇▶▷►▸‣∙·※❍❏➊-➓①-⑳㉠-㉻▣◈☞→⇒✓✔\-–—*]|\(?\d{1,2}[.)]|\(?[가-힣A-Za-z][.)]|[ⅰ-ⅹⅠ-Ⅹ][.)]?)$/u;

/** 장면 → 날 쪽: 벡터를 가르고 글자를 가로·돌린 글로 나눈다. */
export function rawPage(scene) {
  const v = classify(scene.paths, scene);
  const { hatches, rest } = findHatches(v.diags);
  const horiz = [], other = [];
  for (const c of scene.chars) (angleOf(c.dir) === 0 ? horiz : other).push(c);
  return { index: scene.index, width: scene.width, height: scene.height, chars: horiz, rot: rotatedLines(other),
    rules: v.rules, boxes: v.boxes, diags: rest, hatches, shapes: v.shapes, arts: v.arts, images: scene.images };
}

// ---------- 펼침쪽 나누기 ----------
const boxOf = o => o.box || o;
/** 가운데 세로줄(±6pt)을 건너는 글자·선·상자가 없어 둘로 나눌 수 있는 쪽. 문서가 펼침쪽인지는 isSpreadDoc 이 정한다 */
export function isSpread(p) {
  if (p.width < p.height * 1.25) return false;
  const mid = p.width / 2;
  if (p.chars.some(c => c.x < mid - 100 && c.x + c.w > mid + 100)) return false;
  // 가운데를 건너는 가로선·상자(쪽 전체 바탕은 빼고)가 있으면 한 쪽이다 — 가로 문서의 넓은 표를 반으로 자르지 않는다
  const across = o => o.x0 < mid - 500 && o.x1 > mid + 500;
  if (p.rules.some(r => r.h && across(r))) return false;
  if (p.boxes.some(b => across(b) && !(b.x1 - b.x0 >= 0.9 * p.width && b.y1 - b.y0 >= 0.9 * p.height))) return false;
  const left = p.chars.filter(c => c.x + c.w <= mid).length, right = p.chars.filter(c => c.x >= mid).length;
  return left > 0 || right > 0;
}
/** 가로 쪽들이 두 쪽을 한 장에 놓은 것인가 — 나눌 수 있고 **양쪽에** 글이 있는 쪽이 글 있는 가로 쪽의 60% 이상일 때만.
 *  [hwpx-cowork] 2026-12-30: 글이 왼쪽에만 있는 발표자료 3쪽이 5쪽(빈 반쪽 둘)이 됐다 — 한쪽에만 글이 있는 장까지 세었다. 가로 쪽이 있는 PDF 33개에서
 *  펼침쪽 4개는 97~100%, 나머지는 33% 까지다. 16:9 는 화면 비율이라 두 단으로 채운 발표자료여도 나누지 않는다(책의 반쪽이 8:9 인 일은 없다). */
export function isSpreadDoc(pages) {
  const wide = pages.filter(p => p.width > p.height * 1.25 && Math.abs(p.width / p.height - 16 / 9) > 0.02 && p.chars.length);
  const on = (p, right) => { const mid = p.width / 2; return p.chars.some(c => (right ? c.x >= mid : c.x + c.w <= mid)); };
  const both = wide.filter(p => isSpread(p) && on(p, false) && on(p, true));
  // 표지(오른쪽만)로 시작하고 뒤표지(왼쪽만)로 끝나는 것은 책의 꼴이라 세지 않는다 — 표지와 펼침 한 장뿐인 짧은 책자가 나뉘지 않았다
  const cover = wide.length > 1 && !on(wide[0], false) ? 1 : 0, back = cover && wide.length > 2 && !on(wide.at(-1), true) ? 1 : 0;
  return both.length > 0 && both.length >= 0.6 * (wide.length - cover - back);
}
/** 펼침쪽 → 왼쪽·오른쪽 논리 쪽. 가운데를 건너는 것은 양쪽으로 잘라 넣는다(오림 상자로). */
export function splitSpread(p) {
  const mid = p.width / 2;
  const half = (side) => {
    const dx = side ? -mid : 0, lo = side ? mid : 0, hi = side ? p.width : mid;
    const inSide = b => b.x1 > lo + 1 && b.x0 < hi - 1;
    const mv = b => ({ ...b, x0: Math.max(b.x0, lo) + dx, x1: Math.min(b.x1, hi) + dx });
    const mvPath = a => ({ ...a, subs: a.subs.map(s => ({ ...s, segs: s.segs.map(g => ({ ...g, a: [g.a[0] + dx, g.a[1]], b: [g.b[0] + dx, g.b[1]], ...(g.t === 'C' ? { c1: [g.c1[0] + dx, g.c1[1]], c2: [g.c2[0] + dx, g.c2[1]] } : {}) })) })),
      box: { x0: a.box.x0 + dx, y0: a.box.y0, x1: a.box.x1 + dx, y1: a.box.y1 },
      clip: (() => { const c = a.clip || { x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 }; return { x0: Math.max(c.x0, lo) + dx, y0: c.y0, x1: Math.min(c.x1, hi) + dx, y1: c.y1 }; })() });
    return {
      index: p.index, part: side, width: mid, height: p.height,
      chars: p.chars.filter(c => (c.x + c.w / 2 >= mid) === !!side).map(c => ({ ...c, x: c.x + dx })),
      rot: p.rot.filter(l => ((l.x0 + l.x1) / 2 >= mid) === !!side).map(l => ({ ...l, x0: l.x0 + dx, x1: l.x1 + dx })),
      rules: p.rules.filter(inSide).map(r => (r.h ? mv(r) : { ...r, x0: r.x0 + dx, x1: r.x1 + dx })),
      boxes: p.boxes.filter(inSide).map(mv),
      diags: p.diags.filter(d => ((d.x0 + d.x1) / 2 >= mid) === !!side).map(d => ({ ...d, x0: d.x0 + dx, x1: d.x1 + dx })),
      hatches: p.hatches.filter(inSide).map(mv),
      shapes: p.shapes.filter(s => ((s.box.x0 + s.box.x1) / 2 >= mid) === !!side).map(s => ({ ...s, box: { ...s.box, x0: s.box.x0 + dx, x1: s.box.x1 + dx }, pts: s.pts?.map(q => [q[0] + dx, q[1]]) })),
      arts: p.arts.filter(a => inSide(a.box)).map(mvPath),
      // 그림 파일의 놓는 자리(bin.box)도 이 반쪽 좌표로 옮긴다. 가운데를 걸친 그림은 미리 잘라 둔 반쪽 조각(binL·binR)을 쓴다.
      images: p.images.filter(im => inSide(im.box)).map(im => {
        const across = im.bin && im.bin.box.x0 < mid - 100 && im.bin.box.x1 > mid + 100;
        const src = across ? (side ? im.binR : im.binL) : im.bin;
        const bin = src && { ...src, box: { ...src.box, x0: Math.max(src.box.x0, lo) + dx, x1: Math.min(src.box.x1, hi) + dx } };
        return { ...im, bin, hash: bin?.hash, binL: undefined, binR: undefined, box: { ...im.box, x0: im.box.x0 + dx, x1: im.box.x1 + dx }, cut: { lo, hi, dx }, m: [im.m[0], im.m[1], im.m[2], im.m[3], im.m[4] + dx, im.m[5]] };
      }).filter(im => im.bin && im.bin.box.x1 - im.bin.box.x0 >= 20),
    };
  };
  return [half(0), half(1)];
}

/** [hwpx-cowork] 2026-12-30 글자가 아니라 그림으로 그린 글머리 점(웹 화면을 PDF 로 저장한 목록)이 바로 왼쪽에 있는 조각의 시작 x 를 줄에 적는다 — 그 줄은 새 항목이다.
 *  점을 모르면 가장 긴 항목이 '줄 끝까지 찬 줄'로 보여 다음 항목이 한 문단으로 붙었다. 무늬·그래프의 점과 가르려고 같은 세로줄(같은 크기·색)에
 *  둘 이상 있고 그 줄의 점 절반 이상이 글줄과 짝일 때만(실제 목록은 3/3·5/6·8/9, 카드뉴스의 바탕 점무늬는 37개 가운데 1~4개) */
const DOTS = new WeakMap();   // 쪽의 도형 목록 → 점 후보(표 칸마다 불러도 한 번만 고른다)
function dotsOf(page) {
  const was = DOTS.get(page.shapes); if (was && was.arts === page.arts && was.n === page.arts.length && was.m === page.shapes.length) return was.dots;
  const dots = [...page.arts, ...page.shapes].filter(o => o.fill && o.box).map(o => ({ ...o.box, fill: String(o.fill) })).filter(b => { const w = b.x1 - b.x0, h = b.y1 - b.y0; return w > 0 && h > 0 && w <= 2400 && w / h > 0.7 && w / h < 1.4; });
  DOTS.set(page.shapes, { arts: page.arts, n: page.arts.length, m: page.shapes.length, dots }); return dots;
}
export function drawnDots(lines, page) {
  const dots = dotsOf(page);
  if (dots.length < 2) return;
  const hits = [];
  for (const l of lines) l.segs.forEach((s, i) => {
    const e = l.size, left = i ? l.segs[i - 1].x1 : -Infinity;
    const b = dots.find(q => { const w = q.x1 - q.x0, cy = (q.y0 + q.y1) / 2; return w >= 0.12 * e && w <= 0.6 * e && q.x1 <= s.x0 && s.x0 - q.x1 <= 2 * e && q.x0 >= left && cy > l.y - 0.75 * e && cy < l.y - 0.05 * e; });
    if (b) hits.push({ l, x: s.x0, b, e });
  });
  const alike = (p, q, e) => p.fill === q.fill && Math.abs(p.x0 + p.x1 - q.x0 - q.x1) <= 0.2 * e && Math.abs(p.x1 - p.x0 - q.x1 + q.x0) <= 0.2 * (p.x1 - p.x0);
  for (const h of hits) { const n = new Set(hits.filter(o => alike(h.b, o.b, h.e)).map(o => o.b)).size; if (n >= 2 && 2 * n >= dots.filter(q => alike(h.b, q, h.e)).length) (h.l.dots ||= []).push(h.x); }
}

// ---------- 문단 묶기 ----------
const firstWordWidth = l => {
  const cs = l.segs[0].chars; let i = 1;
  while (i < cs.length && cs[i].x - (cs[i - 1].x + cs[i - 1].w) < 0.12 * cs[i].size) i++;
  return cs[Math.min(i, cs.length) - 1].x + cs[Math.min(i, cs.length) - 1].w - cs[0].x;
};
/**
 * 한 영역(x0..x1) 안의 줄들(위→아래) → 문단 목록.
 * 문단: { lines, top, pitch(줄 간격 HU), size, left(왼쪽 여백), indent(첫 줄 +들여·−내어), align, wrap(자동 줄바꿈으로 이은 문단인가), tabs }
 */
export function paragraphs(lines, x0, x1, opt = {}) {
  const out = [];
  // [hwpx-cowork] 2026-12-18 고침 X-para: 한/글 PDF(opt.grid — 글자 x 를 600dpi 장치 칸 12 HU 로 '버려' 찍는다: 실측 ▸ 참값 5669+1000=6669 → 6660,
  //   이어지는 줄 6669+1080=7749 → 7740, 빈칸 둘 5669+1008=6677 → 6672)에서 잰 거리 d 의 참값은 [d, d+12) 안이다. 그 창 안에서 사람이 넣었을 값을 고른다:
  //   1pt(100 HU) 배수 > 문단 글자 한 자 폭(크기 × 장평 × (100+자간)%)의 정수 배 > 0.5pt 배수 > 0.1pt 배수(창 12 HU 라 늘 있다).
  //   정답지 2쪽: 왼쪽 9.91 → 10.0, 내어쓰기 2016(= 2 × 12pt × 84%) · 2160(= 2 × 1080) · 1080.
  const G = opt.grid ? 12 : 0;
  const nice = (d, units = []) => {
    if (!G) return d;
    const lo = d, hi = d + G, at = step => { const v = Math.ceil(lo / step - 1e-9) * step; return v < hi - 1e-9 ? v : null; };
    let v = at(100); if (v != null) return v;
    for (let k = 1; k <= 6; k++) for (const u of units) { const w = Math.round(u * k); if (w >= lo && w < hi) return w; }
    return at(50) ?? at(10) ?? Math.round(lo);
  };
  // 문단 글자 한 자 폭 후보(run 마다: 크기 × 장평 × (100 + 정수 자간)%)
  const unitsOf = p => [...new Set(p.lines.flatMap(l => l.segs.flatMap(s => s.runs || [])).map(r => Math.round(r.size * (r.hscale || 100) / 100 * (100 + Math.round((r.sp || 0) * 100))) / 100))];
  const em = l => l.size;
  const isMid = l => opt.cell && (Math.abs((l.x0 + l.x1) / 2 - (opt.cx0 + opt.cx1) / 2) <= 18 || (!!opt.midOff && Math.abs((l.x0 + l.x1) / 2 - (opt.cx0 + opt.cx1) / 2 - opt.midOff) <= 18));
  const midShift = l => (opt.midOff && Math.abs((l.x0 + l.x1) / 2 - (opt.cx0 + opt.cx1) / 2 - opt.midOff) <= 18 ? Math.round(2 * opt.midOff) : 0);
  const wrapEdge = lines.length ? Math.min(x1, Math.max(...lines.map(l => l.x1))) : x1;
  // [hwpx-cowork] 2026-12-30 흔한 오른쪽 끝(0.3pt 안에 넷 넘는 줄이 끝나는 자리) — 양쪽 맞춤 글의 줄 끝은 여기에 정확히 모인다. 두 줄 문단도 첫 줄이 거기서 끝나면 양쪽 맞춤이다(한/글이 아닌 PDF 도)
  const flushEdge = (() => { const v = lines.map(l => l.x1).sort((a, b) => a - b); let best = null, n = 3; for (let i = 0, j = 0; i < v.length; i++) { while (v[i] - v[j] > 30) j++; if (i - j + 1 > n) { n = i - j + 1; best = (v[i] + v[j]) / 2; } } return best; })();
  let cur = null;
  // 글머리 기호 한 글자가 글과 떨어진 조각으로 읽힌 줄(기호 글꼴 글머리 뒤 넓은 틈 — 시험 문서 53쪽 표 칸): 기호 + 글 한 조각으로 본다
  const markSeg = l => l.segs.length === 2 && [...l.segs[0].text.trim()].length === 1 && l.segs[1].x0 - l.segs[0].x1 < 3 * l.size &&
    (SYMBOL_MARK.test(l.segs[0].text.trim()) || /wingding|webding|symbol/i.test(l.segs[0].runs?.[0]?.font || ''));
  const single = l => l.segs.length === 1 || markSeg(l);
  const bulletOf = l => {
    if (/^[-–—]\s*\d{1,4}\s*[-–—]$/.test(l.segs.map(g => g.text.trim()).join(' '))) return null;   // [hwpx-cowork] 2026-12-29 '- 7 -' 꼴 쪽 번호의 앞 줄표는 글머리가 아니다
    if (markSeg(l)) return { textX: (l.segs[1].chars || []).find(c => !c.space && String(c.c).trim())?.x ?? l.segs[1].x0, mark: l.segs[0].text.trim(), count: 1, first: l.segs[0].chars[0], split: true };
    const t = l.segs[0].text, m = /^(\S{1,4})\s/u.exec(t);
    // [hwpx-cowork] 2026-12-17 기호 글꼴 한 글자(Wingdings 0xA1 ○ 가 '¡' 로 읽힌 것 — text.js 2b 가 줄에 붙인 앞 기호)도 글머리다
    const sym = !!m && [...m[1]].length === 1 && SYMBOL_FONT.test(l.segs[0].chars[0]?.font || '');
    if (!m || !(BULLET.test(m[1]) || sym)) return null;
    // 글머리 뒤 글 시작 x
    let n = [...m[1]].length, k = 0;
    const cs = l.segs[0].chars;
    while (k < cs.length && n > 0) { n -= [...cs[k].c].length; k++; }
    // [hwpx-cowork] 2026-12-18 시험 문서 27쪽 '· 거주 공간': 한/글 PDF 는 빈칸도 글자로 찍는다 — 글 시작 = 글머리 뒤 첫 빈칸 아닌 글자(예전: 빈칸 자리를 글 시작으로 잡아
    //   글머리 뒤 틈 864 HU 를 264 로 읽고 글이 글머리에 붙었다)
    let t0 = k; while (cs[t0] && (cs[t0].space || !String(cs[t0].c).trim())) t0++;
    return cs[k] ? { textX: (cs[t0] || cs[k]).x, mark: m[1], count: k, first: cs[0], sym } : null;
  };
  const start = l => {
    cur = { lines: [l], top: topOf(l), size: l.size, pitch: 0, x: l.x0, contX: null, right: l.x1, bullet: bulletOf(l) };
    out.push(cur);
  };
  for (const l of lines) {
    if (!cur) { start(l); continue; }
    const prev = cur.lines.at(-1);
    const pitch = l.y - prev.y;
    const sameLook = Math.abs(l.size - cur.size) <= Math.max(30, cur.size * 0.06) && l.segs[0].runs[0].font === prev.segs[0].runs[0].font || l.size === cur.size;
    const pitchOk = pitch > 0.6 * em(l) && pitch < 2.6 * em(l) && (cur.lines.length < 2 || Math.abs(pitch - cur.pitch) <= Math.max(40, cur.pitch * 0.04));
    const contX = cur.contX ?? (cur.bullet ? cur.bullet.textX : null);
    const xOk = contX == null ? Math.abs(l.x0 - cur.x) <= 6 * em(l) && l.x0 >= x0 - 50 : Math.abs(l.x0 - contX) <= 0.35 * em(l);
    const room = wrapEdge - prev.x1;
    const full = room < firstWordWidth(l) + 0.25 * em(l);
    // 글머리로 시작하는 줄은 새 문단이다: 같은 들여쓰기의 다음 항목, 또는 기호 글머리(•·- 등)로 시작하는 아래 수준 항목.
    // (아래 수준 '- …' 줄을 위 항목의 이어지는 줄로 묶으면 한/글이 두 항목을 한 문단으로 다시 흘려 줄이 는다 — 시험 문서 61쪽)
    const lb = bulletOf(l);
    // [hwpx-cowork] 2026-12-18 고침 W-indent: 기호 글꼴(Wingdings 등) 한 글자 글머리도 새 문단이다 — 53쪽 거버넌스 표 3행 '• 사업비 집행 관리 …'가
    //   위 '- 사업계획의 …' 줄과 가운데 정렬 한 문단으로 묶여 글머리가 4pt 오른쪽, 글이 2pt 왼쪽에 찍혔다
    // [hwpx-cowork] 2026-12-30 표 아래 주석 '주1) …' 다음 줄의 '2) …'(앞 항목 번호 + 1, 같은 부호)는 안쪽에서 시작해도 새 항목이다 — 이으면 '2)' 가 앞 줄 끝에 붙었다(시험 문서 56쪽)
    const no = lb && /^(\d{1,2})([.)])$/.exec(lb.mark), no0 = no && /^.{0,2}?(\d{1,2})([.)])/u.exec(cur.lines[0].segs[0].text), nextNo = !!no0 && +no[1] === +no0[1] + 1 && no[2] === no0[2];
    const isBullet = !!l.dots?.some(x => Math.abs(x - l.x0) < 1) || !!lb && (nextNo || Math.abs(l.x0 - cur.x) <= 0.5 * em(l) || SYMBOL_MARK.test(lb.mark) || lb.sym || SYMBOL_FONT.test(lb.first?.font || ''));
    // 가운데 정렬 여러 줄(제목): 줄마다 가운데가 같다
    const centered = Math.abs((l.x0 + l.x1) / 2 - (prev.x0 + prev.x1) / 2) <= 0.5 * em(l) && Math.abs(l.x0 - prev.x0) > 0.5 * em(l) && !cur.wrap;
    // 글머리 문단의 다음 줄이 글머리 뒤 글 시작에 맞춰 있으면 이어지는 줄이다(가운데가 우연히 같아도 가운데 정렬이 아니다)
    const hangs = !!cur.bullet && Math.abs(l.x0 - cur.bullet.textX) <= 0.25 * em(l);
    // 앞 줄이 줄바꿈 끝까지 차 있고(0.5em 안) 이 줄이 3em 안쪽으로 들여 시작하면 내어쓴 문단의 이어지는 줄이다 — 양쪽 맞춤 글머리 문단의
    // 둘째 줄 끝이 우연히 들여쓴 만큼 짧으면 두 줄의 가운데가 같아져 가운데 정렬로 잘못 보였다(시험 문서 7쪽 ▸ 문단 6곳)
    const wraps = wrapEdge - prev.x1 < 0.5 * em(l) && l.x0 > prev.x0 && l.x0 - prev.x0 <= 3 * em(l);
    // [hwpx-cowork] 2026-12-18 고침 W-indent: 두 줄 끝이 모두 줄바꿈 끝(0.5em 안)에 같이 닿으면 들여쓴 양쪽 맞춤 문단이다 — 첫 줄 들여쓰기가 1em 쯤이면
    //   두 줄 가운데가 0.5em 안으로 같아져 가운데 정렬로 잘못 보였다(시험 문서 2쪽 '아울러 … 서약합니다' — 둘째 줄이 8.6pt 오른쪽에서 시작)
    const flush = Math.abs(l.x1 - prev.x1) <= 0.25 * em(l) && wrapEdge - prev.x1 < 0.5 * em(l);
    // [hwpx-cowork] 2026-12-18 고침 cell-HU: 표 칸(한/글 PDF)은 줄 가운데가 칸 가운데(칸 선 자리, ±18 HU)와 같은 줄들을 가운데 맞춤으로 — 칸을 거의 채운 첫 줄('국가연구자번호' /
    //   '(숫자 8자리)')·폭이 같은 두 줄('…' / '…')도(정답지 CENTER 495 곳이 양쪽·왼쪽 맞춤이었다). 글머리 내어쓰기 줄은 빼고.
    const cellMid = opt.cell && !hangs && isMid(l) && isMid(prev) && cur.lines.every(isMid) && (cur.lines.length === 1 || cur.centered) &&
      [l, ...cur.lines].some(q => q.x0 - x0 > 0.5 * em(q));
    const asCenter = (cellMid || (centered && !hangs && !wraps && !flush)) && pitch < 1.9 * em(l) && cur.lines.every(single) && (cur.lines.length === 1 || cur.centered);
    // [hwpx-cowork] 2026-12-29 글머리 기호에 빈칸 없이 글이 붙은 줄('·시험 문서 …')도, 앞 문단의 첫 줄과 같은 기호로 같은 자리에서 시작하면 새 문단이다 — 이으면 앞 줄 끝 글자가 넘어가 쪽이 늘었다
    const mark0 = q => [...(q.segs[0].text.trim())][0], twinMark = /[·･‧∙•◦∘▪■□○●◇◆▷▶※]/u.test(mark0(l) || '') && mark0(l) === mark0(cur.lines[0]) && Math.abs(l.x0 - cur.lines[0].x0) <= 100;
    if (single(l) && single(prev) && sameLook && pitchOk && !isBullet && !twinMark && (asCenter || (!cur.centered && xOk && full))) {
      if (cur.lines.length === 1) { cur.pitch = pitch; if (!asCenter) cur.contX = l.x0; }
      if (asCenter) cur.centered = true; else cur.wrap = true;
      cur.lines.push(l);
      cur.right = Math.max(cur.right, l.x1);
      continue;
    }
    start(l);
  }
  for (const p of out) {
    if (G) p.hwpGrid = true;
    if (opt.cell) p.cell = true;
    const f = p.lines[0], w = x1 - x0;
    const a = f.x0 - x0, b = x1 - f.x1;
    p.tabs = [];
    if (p.centered) {
      p.align = 'CENTER'; p.left = 0; p.indent = 0;
      const mid = (f.x0 + f.x1) / 2, off = mid - (x0 + x1) / 2;
      if (opt.cell && isMid(f)) { const sh = midShift(f); if (sh > 0) p.left = sh; else if (sh < 0) p.rightGap = -sh; }
      else if (Math.abs(off) > Math.max(120, 0.3 * f.size)) { if (off > 0) p.left = Math.round(2 * off); else p.rightGap = Math.round(-2 * off); }
      continue;
    }
    if (p.lines.length > 1) {
      const cont = p.contX ?? f.x0;
      p.indent = f.x0 - cont;
      p.left = Math.max(0, (p.indent < 0 ? f.x0 : cont) - x0);
      if (G) {
        // 왼쪽 = 왼쪽에 더 가까운 줄의 창에서, 첫 줄 들여/내어쓰기 = 다른 줄 창에서 왼쪽을 뺀 창에서(두 줄 자리가 모두 원본 칸에 든다)
        const u = unitsOf(p), hang = p.indent < 0;
        p.left = Math.max(0, nice((hang ? f.x0 : cont) - x0, u));
        const o = nice((hang ? cont : f.x0) - x0 - p.left, u);
        p.indent = hang ? -o : o;
      }
      const rights = p.lines.slice(0, -1).map(l => l.x1), r = Math.max(...rights);
      p.align = rights.every(v => r - v <= 0.35 * f.size) && p.lines.length > 2 ? 'JUSTIFY' : 'LEFT';
      // [hwpx-cowork] 2026-12-18 고침 X-para: 두 줄 문단도 첫 줄이 줄바꿈 끝(0.35em 안)까지 차 있으면 양쪽 맞춤(한/글 기본값 — 정답지 2쪽 두 줄 ▸ 문단 셋)
      if ((G || opt.hangul) && p.align === 'LEFT' && p.lines.length === 2 && wrapEdge - f.x1 <= 0.35 * f.size) p.align = 'JUSTIFY';
      if (p.align === 'LEFT' && p.lines.length === 2 && flushEdge != null && Math.abs(f.x1 - flushEdge) <= 30 && f.stretched !== undefined) p.align = 'JUSTIFY';
      // [hwpx-cowork] 2026-12-30 왼쪽 맞춤 글의 빈칸은 늘어나지 않는다 — 꺾인 줄 다섯에 셋 넘게 빈칸이 늘어나 있으면 양쪽 맞춤이다(좌우 여백이 있는 두 줄 그림 제목: 빈칸 0.5 → 1.3em)
      if (p.align === 'LEFT') { const w = p.lines.slice(0, -1); if (w.filter(l => l.stretched || l.wide).length >= 0.6 * w.length) p.align = 'JUSTIFY'; }
      p.rightEdge = r;
      // 자동 줄바꿈으로 되살릴 수 있는 문단: PDF 가 빈칸을 글자로 실어 줄 끝이 낱말 경계인지 알 수 있을 때
      p.natural = !!p.wrap && p.lines.some(l => l.spaces > 0 || (opt.cell && l.cellSpaces > 0));
      // 문단의 자간 = 줄마다 잰 값 가운데 가장 흔한 것(양쪽 맞춤으로 늘거나 줄어든 줄을 뺀다)
      const tally = new Map();
      for (const l of p.lines) { const k = Math.round((l.track || 0) * 200) / 200; tally.set(k, (tally.get(k) || 0) + 1); }
      p.track = [...tally].sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]))[0][0];
      continue;
    }
    if (f.segs.length > 1) {
      // 한 줄에 조각 여러 개 = 탭으로 벌린 줄
      p.align = 'LEFT'; p.left = Math.max(0, nice(a)); p.indent = 0;
      p.tabs = f.segs.slice(1).map(s => (s.leader ? { pos: Math.max(1, Math.round(s.x1 - x0)), type: 'RIGHT', leader: s.leader } : { pos: Math.max(1, Math.round(s.x0 - x0)), type: 'LEFT' }));
      continue;
    }
    // [hwpx-cowork] 2026-12-18 고침 Y-para: 한/글 쪽 한 줄 문단은 첫 줄 보통(내어쓰기 0) — 번호 글머리 내어쓰기는 여러 줄 문단에서만(정답지 7쪽 '(1) 추진내용'·'2) 24년 세부 추진계획')
    if (p.bullet) { p.align = 'LEFT'; p.left = Math.max(0, nice(a, unitsOf(p))); p.indent = G ? (p.lines.length > 1 ? -nice(p.bullet.textX - x0 - p.left, unitsOf(p)) : 0) : f.x0 - p.bullet.textX; continue; }
    // [hwpx-cowork] 2026-12-30 빈칸이 모두 고르게 넓은 한 줄 = 양쪽 맞춤 문단에서 떨어져 나온 줄(그림 옆 캡션의 첫 줄). '나눔 정렬'(빈칸만 고르게 늘림)로 원본 폭을 지킨다 — 예전엔 낱말마다 탭으로 벌렸다
    if (f.wide && !p.bullet) { p.align = 'DISTRIBUTE_SPACE'; p.left = Math.max(0, nice(a, unitsOf(p))); p.indent = 0; p.rightGap = Math.max(0, Math.round(b)); continue; }
    const tol = Math.max(120, 0.3 * f.size);
    // [hwpx-cowork] 2026-12-18 고침 cell-HU: 표 칸(한/글 PDF)은 양쪽 틈이 장치 칸 둘(24 HU) 안에서 같으면 가운데 맞춤(좁은 칸을 거의 채운 숫자·낱말 — 정답지 CENTER 701 곳이 LEFT 였다)
    if (((a > 0.6 * f.size || (opt.cell && a > -G)) && Math.abs(a - b) <= (opt.cell ? Math.max(2 * G, tol) : tol) && w > 0) || (isMid(f) && a > -G)) { p.align = 'CENTER'; p.left = 0; p.indent = 0; const sh = isMid(f) ? midShift(f) : 0; if (sh > 0) p.left = sh; else if (sh < 0) p.rightGap = -sh; }
    else if (b <= Math.max(150, 0.5 * f.size) && a > Math.max(3 * f.size, 0.3 * w)) { p.align = 'RIGHT'; p.left = 0; p.indent = 0; p.rightGap = Math.max(0, opt.cell ? (b < 2 * G ? 0 : nice(b)) : b); }
    // [hwpx-cowork] 2026-12-18 고침 cell-HU: 표 칸 한 줄 글 끝이 칸 안 오른쪽 끝(장치 칸 둘 안)에 닿고 왼쪽은 0.5em 넘게 비면 오른쪽 맞춤(좁은 칸의 숫자 — 정답지 RIGHT 23 곳)
    else if (opt.cell && Math.abs(b) < 2 * G && a > 0.5 * f.size) { p.align = 'RIGHT'; p.left = 0; p.indent = 0; p.rightGap = 0; }
    else { p.align = 'LEFT'; p.left = Math.max(0, nice(a, unitsOf(p))); p.indent = 0; }
  }
  // [hwpx-cowork] 2026-12-18 고침 X-para: 첫 줄이 영역 왼쪽 끝(12 HU 안)의 빈칸 글자로 시작하면 원본은 빈칸을 친 문단이다(왼쪽 여백 0, 정답지 2쪽 '  ▸…' 다섯 문단) —
  //   빈칸을 제 run 으로 되살리고(글꼴 = 빈칸 글자의 글꼴, 자간 = 빈칸 n 개 폭(참값 = 다음 글자 칸 − 영역 왼쪽, 12 HU 창)이 n × 반 em × (100+s)% 에 드는 정수 s —
  //   정답지 2쪽 '  ▸' 자간 −16·−10 과 같다) 왼쪽 0, 이어지는 줄 자리 = 내어쓰기. 글머리표로 바꾸지 않는다.
  for (const p of out) {
    const f = p.lines[0], ld = f.lead;
    // [hwpx-cowork] 2026-12-18 고침 Y-para: 빈칸 글자로 시작하는 문단은 자리와 상관없이 빈칸을 친 문단이다(정답지 7쪽 '(1)' 빈칸 1 · '■' 2 · '-' 2 · '안전에…' 4).
    //   첫 줄 시작 F = 첫 빈칸 자리, 이어지는 줄 C: F <= C -> 왼쪽 nice(F), 내어쓰기 C - 왼쪽 / F > C -> 왼쪽 nice(C), 들여쓰기 F - 왼쪽 / 한 줄 -> 왼쪽 nice(F).
    if (!G || !ld || p.centered || p.align === 'CENTER' || p.align === 'RIGHT' || f.segs.length > 1 || ld.x < x0 - G) continue;
    p.leadText = ' '.repeat(ld.n);
    const u = unitsOf(p), F = Math.max(0, ld.x - x0), C = p.lines.length > 1 ? Math.max(0, (p.contX ?? f.x0) - x0) : null;
    if (C == null) { p.left = nice(F, u); p.indent = 0; }
    else if (F <= C) { p.left = nice(F, u); p.indent = -Math.max(0, nice(C - p.left, u)); }
    else { p.left = nice(C, u); p.indent = Math.max(0, nice(F - p.left, u)); }
    const start = x0 + p.left + Math.max(0, p.indent);
    const half = ld.size / 2 * ld.hscale / 100, lo = ld.next - start, hi = lo + G;
    let s = Math.round(((lo + hi) / 2 / ld.n / half - 1) * 100);
    for (let t = -50; t <= 50; t++) { const v = ld.n * half * (100 + t) / 100; if (v >= lo && v < hi) { s = t; break; } }
    const s0 = f.segs[0], run = { text: p.leadText, font: ld.font, fontId: ld.fontId, size: ld.size, color: ld.color, bold: ld.bold, hscale: ld.hscale, script: 0, sp: s / 100, x0: ld.x, x1: ld.next };
    // 빈칸 뒤 친 기호 + 빈칸('- ', '■ ')은 제 run: 자간 = 기호 뒤 빈칸 한 칸 폭(빈칸 글자 → 글 시작, 12 HU 창)에 맞는 정수(정답지 7쪽 '- ' −12 · −10)
    let runs = s0.runs;
    const b = p.bullet, r0 = runs[0], c = b?.first;
    if (b && b.count === 1 && c?.w > 0 && r0 && r0.text.startsWith(b.mark + ' ')) {
      const h2 = r0.size / 2 * (r0.hscale || 100) / 100, d = b.textX - c.x, s2 = Math.round((d / (c.w + h2) - 1) * 100);
      const rest = r0.text.slice(b.mark.length + 1);
      if (Math.abs(s2) <= 50 && (rest || b.sym)) runs = [{ ...r0, text: b.mark + ' ', sp: s2 / 100, x1: b.textX }, ...(rest ? [{ ...r0, text: rest, x0: b.textX }] : []), ...runs.slice(1)];
    }
    p.lines = [{ ...f, segs: [{ ...s0, runs: [run, ...runs], text: p.leadText + s0.text }, ...f.segs.slice(1)] }, ...p.lines.slice(1)];
  }
  // 기호 글머리 한 글자(•·▪ 등)로 시작하는 문단 = 한/글 글머리표 문단: 기호는 문단 머리로, 글은 그 뒤부터. 글 시작 자리(기호와 글 사이 틈)는 글머리표 정의가 맞춘다.
  for (const p of out) {
    const b = p.bullet, f = p.lines[0];
    if (!b || p.leadText || !(SYMBOL_MARK.test(b.mark) || b.split || b.sym) || b.count !== 1 || p.centered || p.align === 'CENTER' || p.align === 'RIGHT' || f.segs.length > (b.split ? 2 : 1)) continue;
    // 한/글 글머리표 문단의 이어지는 줄은 늘 글 시작에 맞춰진다. 원본의 이어지는 줄이 거기서 0.3pt 넘게 벗어나 있으면(내어쓰기 값이 따로 정해진 문서)
    // 글머리표로 바꾸지 않는다 — 줄마다 폭이 달라져 자동 줄바꿈 자리가 바뀌고 줄이 늘어난다(시험 문서 61·63쪽에서 두 줄씩 늘어 쪽이 넘쳤다).
    if (p.lines.length > 1 && Math.abs((p.contX ?? b.textX) - b.textX) > Math.max(30, 0.02 * f.size)) continue;
    const body = b.split ? { ...f, x0: f.segs[1].x0, segs: f.segs.slice(1) } : stripLead(f, b.count);
    if (!body) continue;
    const c = b.first;
    // 기호 높이: 원본 기호 기준선이 글 줄 기준선보다 위/아래면 글자 위치(offset %, 음수 = 위 — 한/글 실측)로
    const rise = f.y - c.y, offset = Math.abs(rise) > 0.05 * c.size ? Math.max(-50, Math.min(50, -Math.round(rise / c.size * 100))) : 0;
    p.head = { char: b.mark, gap: b.textX - c.x, size: c.size, run: { font: c.font, fontId: c.fontId, size: c.size, color: c.color, bold: !!c.bold, hscale: 100, script: 0, text: b.mark, offset } };
    p.left = Math.max(0, nice(c.x - x0)); p.indent = 0;
    p.lines = [body, ...p.lines.slice(1)];
  }
  // 가운데로 본 한 줄 문단이 다른 문단과 왼쪽 끝이 같고 가운데는 다르면 왼쪽 맞춤이다
  for (const p of out) {
    if (p.align !== 'CENTER' || p.lines.length > 1) continue;
    const f = p.lines[0], mid = (f.x0 + f.x1) / 2;
    if (out.some(o => o !== p && Math.abs(o.lines[0].x0 - f.x0) <= 0.3 * f.size && Math.abs((o.lines[0].x0 + o.lines[0].x1) / 2 - mid) > f.size)) { p.align = 'LEFT'; p.left = Math.max(0, nice(f.x0 - x0, unitsOf(p))); }
  }
  // [hwpx-cowork] 2026-12-30 큰 글자는 가운데 허용폭(0.3em)이 15pt 나 되어, 칸 가운데에서 4pt 비킨 왼쪽 맞춤 제목 두 줄(36pt '데이터로 읽는' / 51pt '대학과 AI')이 가운데 맞춤이 되고 둘째 줄이 4pt 오른쪽으로 갔다.
  //   같은 칸의 다른 줄과 왼쪽 끝은 맞는데(0.02em) 가운데는 칸 가운데와도 그 줄의 가운데와도 그 세 배 넘게 비켜 있으면 왼쪽 맞춤이다. 그렇게 정한 줄과 왼쪽 끝이 같은 줄도 함께
  if (opt.cell) {
    const one = out.filter(p => p.lines.length === 1 && p.lines[0].segs.length === 1), near = (p, o) => Math.abs(p.lines[0].x0 - o.lines[0].x0) <= 0.02 * Math.max(p.lines[0].size, o.lines[0].size) + 12;
    const mid = p => (p.lines[0].x0 + p.lines[0].x1) / 2, loose = p => p.align === 'CENTER' && !isMid(p.lines[0]) && !p.left && !p.rightGap;
    const off = (p, o) => { const d = 3 * Math.abs(p.lines[0].x0 - o.lines[0].x0) + 36; return Math.abs(mid(p) - (opt.cx0 + opt.cx1) / 2) > d && Math.abs(mid(p) - mid(o)) > d; };
    const toLeft = p => { const f = p.lines[0]; p.align = 'LEFT'; p.left = Math.max(0, nice(f.x0 - x0, unitsOf(p))); p.indent = 0; };
    const sure = one.filter(p => loose(p) && one.some(o => o !== p && near(p, o) && off(p, o)));
    for (const p of [...sure, ...one.filter(o => !sure.includes(o) && loose(o) && sure.some(q => near(o, q)))]) toLeft(p);
  }
  return out;
}

// ---------- 벡터 다듬기 ----------
/**
 * 앞에서부터 처음 맞는 짝 (i, j) 를 i 자리에 합치고 j 를 빼기를 더 합칠 짝이 없을 때까지 되풀이한다(join 은 합친 것, 아니면 null).
 * [hwpx-cowork] 2026-12-30 예전에는 하나를 합칠 때마다 맨 앞 짝부터 다시 봐서, 표 선을 토막으로 그린 쪽(시험 문서 48쪽 — 선 8,858개)에서 끝나지 않았다.
 *   i 앞의 것끼리는 이미 맞지 않는 짝임을 알고 있으니, 합쳐져 바뀐 i 만 앞의 것들과 다시 견주면 된다 — 합치는 차례와 결과는 예전과 같다.
 */
function joinPairs(list, join) {
  for (let i = 0; i < list.length;) {
    let at = -1;
    for (let j = i + 1; j < list.length; j++) { const m = join(list[i], list[j]); if (m) { list[i] = m; list.splice(j, 1); at = i; break; } }
    if (at < 0) { i++; continue; }
    // 바뀐 것이 앞의 것과 맞게 되었으면 그 앞자리로 합쳐 들어간다(거기서 또 앞을 본다)
    for (let p = 0; p < i;) { const m = join(list[p], list[i]); if (m) { list[p] = m; list.splice(i, 1); i = p; p = 0; } else p++; }
  }
  return list;
}
/**
 * 그린 차례를 따져 보이는 것만 남긴다(PDF 는 도형을 겹쳐 그린다 — 연결선은 상자 밑으로 들어가 있고, 상자는 칠과 선을 따로 그리기도 한다).
 *  · 같은 자리에 두 번 그린 상자(칠 하나·선 하나) = 한 상자
 *  · 같은 색으로 맞닿은 상자 조각 = 한 상자(합이 직사각형일 때)
 *  · 나중에 그린 불투명 상자에 가려진 선 토막은 뺀다
 */
export function tidy(rules, boxes, images = [], { drawn = null } = {}) {
  const E = 80;
  // [hwpx-cowork] 2026-12-28 두 상자 사이 차례에 그 자리를 절반 넘게 덮는 그림이 있으면 합치지 않는다 — '흰 바탕 → 사진 → 테두리' 를 한 상자로 합치면
  //   흰 채움이 테두리 차례로 올라가 사진을 덮는다(시험 문서 13·37쪽)
  // [hwpx-cowork] 2026-12-30 drawn(PPTX 의 디자인 쪽): 그림뿐 아니라 그 사이에 그린 삽화·도형·상자도 본다. '흰 카드 채움 → 삽화 → 카드 테두리' 를 한 상자로 합치면 흰 채움이 삽화를 덮는다(인포그래픽 2·4쪽: 해변 청소·회의 그림이 사라졌다)
  const crossed = (a, b, u) => { const lo = Math.min(a.z, b.z), hi = Math.max(a.z, b.z); return hi - lo > 1 && drawn.some(o => o.z > lo && o.z < hi && Math.min(o.x1, u.x1) - Math.max(o.x0, u.x0) > 100 && Math.min(o.y1, u.y1) - Math.max(o.y0, u.y0) > 100); };
  const between = (a, b) => (drawn && crossed(a, b, a)) || images.some(im => {
    if (!(im.z > Math.min(a.z, b.z) && im.z < Math.max(a.z, b.z))) return false;
    const q = im.box, w = Math.min(q.x1, a.x1) - Math.max(q.x0, a.x0), h = Math.min(q.y1, a.y1) - Math.max(q.y0, a.y0);
    return w > 0 && h > 0 && w * h >= 0.5 * (a.x1 - a.x0) * (a.y1 - a.y0);
  });
  const bs = boxes.map(b => ({ ...b }));
  // 같은 자리 두 번
  for (let i = 0; i < bs.length; i++) for (let j = bs.length - 1; j > i; j--) {
    const a = bs[i], b = bs[j];
    // [hwpx-cowork] 2026-12-18 한/글은 굵은 테두리 도형을 '채움(바깥 끝까지) + 선(가운데 줄)' 둘로 그린다(시험 문서 장 표지 이름 상자: 회색 채움 + 흰 2mm 선 —
    //   선 가운데 줄이 채움 끝보다 216 HU 안쪽). 선만 있는 상자와 채움만 있는 상자가 선 굵기 절반 안에서 겹치면 한 상자이고, 자리는 선의 가운데 줄이다
    //   (예전: 따로 두어 표 칸이 두 상자의 가운데로 잡히고 흰 테두리가 덮는 만큼 회색이 넓게 보였다)
    const lineOnly = o => o.stroke && !o.fill, fillOnly = o => o.fill && !o.stroke;
    const ring = lineOnly(a) && fillOnly(b) ? a : lineOnly(b) && fillOnly(a) ? b : null;
    const T = E + (ring ? ring.lw / 2 : 0);
    if (Math.abs(a.x0 - b.x0) <= T && Math.abs(a.y0 - b.y0) <= T && Math.abs(a.x1 - b.x1) <= T && Math.abs(a.y1 - b.y1) <= T && !(ring && (a.src?.part || b.src?.part)) && !between(a, b)) {   // part: PPTX 가 투명도가 달라 일부러 가른 칠과 테두리(pptx.js mixPath)
      const top = b.z > a.z ? b : a, low = top === a ? b : a;
      const geo = ring && ring.lw > 2 * E ? { x0: ring.x0, y0: ring.y0, x1: ring.x1, y1: ring.y1 } : {};
      bs[i] = { ...a, ...geo, fill: top.fill || low.fill, stroke: top.stroke || low.stroke, lw: top.stroke ? top.lw : low.lw, dash: top.stroke ? top.dash : low.dash,
        radius: Math.max(a.radius || 0, b.radius || 0), round: a.round || b.round, alpha: top.fill ? top.alpha : low.alpha, z: Math.max(a.z, b.z),
        ...(top.fill && low.fill ? { src: top.src } : {}) };   // 그림으로 구울 때 위 상자의 색으로
      bs.splice(j, 1);
    }
  }
  // 같은 색 조각 잇기
  // [hwpx-cowork] 2026-12-29 두 조각 사이 차례에 그린 그림이 이은 상자와 겹치면 잇지 않는다 — 이으면 차례가 나중 것이 되어 그 그림을 덮는다(사업계획서 5쪽: 흰 바탕 조각들 사이의 도넛 그래프가 사라졌다)
  const betweenAny = (a, b) => { const x0 = Math.min(a.x0, b.x0), y0 = Math.min(a.y0, b.y0), x1 = Math.max(a.x1, b.x1), y1 = Math.max(a.y1, b.y1); if (drawn && crossed(a, b, { x0, y0, x1, y1 })) return true; const lo = Math.min(a.z, b.z), hi = Math.max(a.z, b.z); return images.some(im => im.z > lo && im.z < hi && Math.min(im.box.x1, x1) - Math.max(im.box.x0, x0) > 200 && Math.min(im.box.y1, y1) - Math.max(im.box.y0, y0) > 200); };
  joinPairs(bs, (a, b) => {
      if (!a.fill || a.fill !== b.fill || a.stroke || b.stroke || (a.alpha ?? 1) !== (b.alpha ?? 1)) return null;
      const sameX = Math.abs(a.x0 - b.x0) <= E && Math.abs(a.x1 - b.x1) <= E, sameY = Math.abs(a.y0 - b.y0) <= E && Math.abs(a.y1 - b.y1) <= E;
      const touchY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) >= -E, touchX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) >= -E;
      if (((sameX && touchY) || (sameY && touchX)) && !betweenAny(a, b)) {
        return { ...a, x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), z: Math.max(a.z, b.z), radius: Math.max(a.radius || 0, b.radius || 0), bits: [...(a.bits || [a]), ...(b.bits || [b])] };
      }
      return null;
  });
  // 가려진 선 토막
  const covers = bs.filter(b => b.fill && (b.alpha ?? 1) >= 0.99);
  const rs = [];
  for (const r of rules) {
    let parts = [[r.h ? r.x0 : r.y0, r.h ? r.x1 : r.y1]];
    for (const b of covers) {
      if (!(b.z > r.z)) continue;
      const cross = r.h ? b.y0 < r.y0 - 20 && b.y1 > r.y0 + 20 : b.x0 < r.x0 - 20 && b.x1 > r.x0 + 20;
      if (!cross) continue;
      // [hwpx-cowork] 2026-12-30 이은 상자의 차례는 가장 나중 조각의 것이라, 표의 앞 절반(칸 바탕 → 줄)을 그리고 뒤 절반을 그린 PDF 에서 앞 절반의 줄이 모두 '가려진 줄'이 되어 여러 행이 한 칸으로
      //   뭉쳤다(시험 문서 11·13쪽). 이은 상자는 그 줄보다 나중에 그린 조각만으로 본다 — 줄의 양옆을 모두 나중 조각이 덮는 구간만 가려진 것이다
      let spans = [r.h ? [b.x0, b.x1] : [b.y0, b.y1]];
      if (b.bits && b.bits.some(q => !(q.z > r.z))) {
        const v = r.h ? r.y0 : r.x0, on = d => b.bits.filter(q => q.z > r.z && (r.h ? q.y0 < v + d && q.y1 > v + d : q.x0 < v + d && q.x1 > v + d)).map(q => (r.h ? [q.x0, q.x1] : [q.y0, q.y1])), up = on(-20), dn = on(20);
        spans = up.flatMap(p => dn.map(q => [Math.max(p[0], q[0]), Math.min(p[1], q[1])]).filter(p2 => p2[1] > p2[0]));
      }
      for (const [lo, hi] of spans) parts = parts.flatMap(([a, c]) => (hi <= a || lo >= c ? [[a, c]] : [[a, Math.min(c, lo)], [Math.max(a, hi), c]].filter(p => p[1] - p[0] >= 100)));
    }
    for (const [a, c] of parts) rs.push(r.h ? { ...r, x0: a, x1: c } : { ...r, y0: a, y1: c });
  }
  // 흰 바탕 위의 흰 선(지우개 선)은 보이지 않는다 — 경계로 세지 않는다. 색 채움 위·사이의 흰 선(색 칸 사이 흰 줄)은 그대로 둔다.
  {
    const isWhite = c => /^#F[EF]F[EF]F[EF]$/i.test(c || '');
    const colored = bs.filter(b => b.fill && !isWhite(b.fill) && (b.alpha ?? 1) > 0.05);
    const onColor = r => {
      const h2 = r.lw / 2 + 60, len = r.h ? r.x1 - r.x0 : r.y1 - r.y0;
      return colored.some(b => (r.h
        ? b.y0 <= r.y0 + h2 && b.y1 >= r.y0 - h2 && Math.min(b.x1, r.x1) - Math.max(b.x0, r.x0) >= 0.5 * len
        : b.x0 <= r.x0 + h2 && b.x1 >= r.x0 - h2 && Math.min(b.y1, r.y1) - Math.max(b.y0, r.y0) >= 0.5 * len));
    };
    for (let i = rs.length - 1; i >= 0; i--) if (isWhite(rs[i].color) && !onColor(rs[i])) rs.splice(i, 1);
  }
  // 맞닿은 같은 선 토막 = 한 선(한 직선을 두 번에 나눠 그린 PDF — 짧은 토막이 따로 놀면 칸 변을 다 덮는 선이 없어진다).
  // 같은 방향·같은 자리(0.3pt 안)·같은 색·굵기·점선 꼴이고 끝이 0.3pt 안으로 닿거나 겹칠 때만(가려져 끊긴 토막·점선의 점은 틈이 커서 그대로).
  // 점선은 무늬 종류(토막/굵기 비 — hwpx.js borderOf 와 같은 갈래)로 같은지 본다. 같은 종류 점선은 무늬 한 걸음 × 2 안의 틈도 잇는다(칸 모서리에서 무늬가 다시 시작한다).
  const J = 30, dashOf = r => (r.dash ? (k => (k <= 3 ? 'DASH' : k <= 10 ? 'DOT' : 'LONG'))(r.dash[0] / Math.max(1, r.lw)) : '');
  const reach = (a, b) => (a.dash && b.dash ? Math.max(J, 2 * (a.dash[0] + a.dash[1])) : J);
  joinPairs(rs, (a, b) => {
      if (a.h !== b.h || Math.abs((a.h ? a.y0 : a.x0) - (b.h ? b.y0 : b.x0)) > J) return null;
      if (a.color !== b.color || Math.abs(a.lw - b.lw) > 0.2 * Math.max(a.lw, b.lw) || dashOf(a) !== dashOf(b)) return null;
      const [a0, a1, b0, b1] = a.h ? [a.x0, a.x1, b.x0, b.x1] : [a.y0, a.y1, b.y0, b.y1];
      if (Math.max(a0, b0) - Math.min(a1, b1) > reach(a, b)) return null;
      const lo = Math.min(a0, b0), hi = Math.max(a1, b1), long = a1 - a0 >= b1 - b0 ? a : b;
      return a.h ? { ...long, x0: lo, x1: hi, z: Math.max(a.z, b.z) } : { ...long, y0: lo, y1: hi, z: Math.max(a.z, b.z) };
  });
  // 이중선 = 나란한 같은 굵기 선 두 개(한/글 DOUBLE_SLIM: 중심 간격 = 굵기 × 3 — 0.5mm·0.7mm 실측). 길이가 같고(끝 0.5pt 안) 굵기가 같고
  // 중심 간격이 굵기의 2~4.5배(그리고 3pt 이하)일 때 가운데 선 하나로: lw = 바깥 폭(간격 + 굵기), lw0 = 한 줄 굵기, sep = 중심 간격.
  joinPairs(rs, (a, b) => {
      if (a.h !== b.h || a.double || b.dash || a.dash || b.double || a.color !== b.color || Math.abs(a.lw - b.lw) > 0.15 * Math.max(a.lw, b.lw) || a.lw > 100) return null;
      const sep = Math.abs(a.h ? a.y0 - b.y0 : a.x0 - b.x0);
      if (sep < 2 * a.lw || sep > 4.5 * a.lw || sep > 300) return null;
      const [a0, a1, b0, b1] = a.h ? [a.x0, a.x1, b.x0, b.x1] : [a.y0, a.y1, b.y0, b.y1];
      if (Math.abs(a0 - b0) > 50 || Math.abs(a1 - b1) > 50) return null;
      const m = a.h ? (a.y0 + b.y0) / 2 : (a.x0 + b.x0) / 2;
      return a.h ? { ...a, y0: m, y1: m, lw: sep + a.lw, lw0: a.lw, sep, double: true, z: Math.max(a.z, b.z) }
        : { ...a, x0: m, x1: m, lw: sep + a.lw, lw0: a.lw, sep, double: true, z: Math.max(a.z, b.z) };
  });
  return { rules: rs, boxes: bs };
}

// ---------- 쪽 구조 ----------
const inside = (b, x, y, pad = 0) => x >= b.x0 - pad && x <= b.x1 + pad && y >= b.y0 - pad && y <= b.y1 + pad;
const bbox = list => ({ x0: Math.min(...list.map(o => o.x0)), y0: Math.min(...list.map(o => o.y0)), x1: Math.max(...list.map(o => o.x1)), y1: Math.max(...list.map(o => o.y1)) });
const segBox = (l, s) => ({ x0: s.x0, x1: s.x1, y0: topOf(l), y1: l.y + Math.round(0.2 * l.size) });

/**
 * 논리 쪽(배경을 뺀 것) → { tables, lines(본문에 남은 글 줄), floats(떠 있는 개체), figures }
 *  tables: buildGrid 결과 + 칸마다 paras
 *  floats: { kind:'rect'|'line'|'ellipse'|'polygon'|'art'|'image'|'textbox'|'textart', … 쪽 좌표 }
 */
export function structure(page) {
  const lines = buildLines(page.chars); drawnDots(lines, page);
  const charZ = s => { const zs = (s.chars || []).map(c => c.z).filter(z => z != null); return zs.length ? Math.min(...zs) : 9000; };
  page.spaceVotes = lines.reduce((v, l) => [v[0] + (l.spaceVotes?.[0] || 0), v[1] + (l.spaceVotes?.[1] || 0)], [0, 0]);
  // 글 조각 목록(줄·조각 짝)
  const segs = [];
  for (const l of lines) for (const s of l.segs) segs.push({ l, s, x0: s.x0, x1: s.x1, y: l.y, size: l.size, cx: (s.x0 + s.x1) / 2, cy: l.y - 0.35 * l.size });
  const floats = [];
  let { rules, boxes } = tidy(page.rules, page.boxes, page.images);
  const takenSeg = new Set();
  // [hwpx-cowork] 2026-12-18 흰 바탕 위에 홀로 뜬 흰 채움 상자(선 없음)는 보이지 않는다 — 뺀다.
  //   한/글 문단 테두리/배경(흰 채움, 선 없음)은 문단 글 뒤에 흰 사각형으로 찍힌다. 시험 문서 26쪽 한 표: 칸 안 문단마다
  //   흰 상자가 있어 그 변이 칸 경계가 되어 7×3 표가 13×5 로 쪼개지고, 한 줄 칸 글은 글 든 사각형 개체로 빠졌다.
  //   밑에 칠·그림·선이 없어 가리는 것이 없고, 어느 변도 선·다른 상자 변에 닿지 않는 것(칸 채움처럼 바둑판으로 맞닿지 않음)만.
  {
    const isWhite = c => /^#F[EF]F[EF]F[EF]$/i.test(c || '');
    const E = 40;
    const edges = [];
    for (const r of rules) edges.push(r.h ? { h: true, c: r.y0, a: r.x0, b: r.x1, o: r } : { h: false, c: r.x0, a: r.y0, b: r.y1, o: r });
    for (const q of boxes) if (q.fill || q.stroke) edges.push({ h: true, c: q.y0, a: q.x0, b: q.x1, o: q }, { h: true, c: q.y1, a: q.x0, b: q.x1, o: q }, { h: false, c: q.x0, a: q.y0, b: q.y1, o: q }, { h: false, c: q.x1, a: q.y0, b: q.y1, o: q });
    const touch = (b, h, c, a, z) => edges.some(e => e.o !== b && e.h === h && Math.abs(e.c - c) <= E + (e.o.lw || 0) / 2 && Math.min(e.b, z) - Math.max(e.a, a) >= 0.3 * (z - a));
    const over = (b, q, pad = 20) => Math.min(b.x1, q.x1) - Math.max(b.x0, q.x0) > pad && Math.min(b.y1, q.y1) - Math.max(b.y0, q.y0) > pad;
    const hidden = b => !b.stroke && isWhite(b.fill) && (b.alpha ?? 1) >= 0.99 && !b.radius && !b.hatch &&
      !boxes.some(q => q !== b && q.z < b.z && (q.stroke || (q.fill && !isWhite(q.fill))) && over(b, q)) &&
      !rules.some(r => r.z < b.z && (r.h ? r.y0 > b.y0 + 60 && r.y0 < b.y1 - 60 && r.x1 > b.x0 + 60 && r.x0 < b.x1 - 60 : r.x0 > b.x0 + 60 && r.x0 < b.x1 - 60 && r.y1 > b.y0 + 60 && r.y0 < b.y1 - 60)) &&
      !page.images.some(im => im.z < b.z && over(b, im.box)) && !page.shapes.some(s => s.z < b.z && over(b, s.box)) && !page.arts.some(a => a.z < b.z && over(b, a.box)) &&
      !touch(b, true, b.y0, b.x0, b.x1) && !touch(b, true, b.y1, b.x0, b.x1) && !touch(b, false, b.x0, b.y0, b.y1) && !touch(b, false, b.x1, b.y0, b.y1);
    const gone = new Set(boxes.filter(hidden));
    if (gone.size) { boxes = boxes.filter(b => !gone.has(b)); page.blankBoxes = (page.blankBoxes || 0) + gone.size; }
  }
  // [hwpx-cowork] 2026-12-18 나중에 그린 불투명 그림들에 완전히 덮인 채움 상자는 보이지 않는다 — 뺀다.
  //   시험 문서 8쪽 '프로그램 1' 띠: 표의 바탕색(#6182D6) 사각형 위에 그림 세 장이 빈틈없이 덮여 있다. 예전엔 그 사각형이 글을 품은 칸(단색 표)이 되어
  //   그림 띠 규칙이 글을 얻지 못하고, 넓은 그림이 단색 칸 뒤에 가렸다(다른 쪽의 띠에는 이 사각형이 없어 그림 채우기 1×3 표로 맞게 나왔다)
  {
    const seen = im => (im.clip ? { x0: Math.max(im.box.x0, im.clip.x0), y0: Math.max(im.box.y0, im.clip.y0), x1: Math.min(im.box.x1, im.clip.x1), y1: Math.min(im.box.y1, im.clip.y1) } : im.box);
    // 같은 자리에 나중에 그린 불투명 그림에 완전히 덮인 그림도 보이지 않는다 — 뺀다(한/글은 칸 그림 채우기를 크게 한 번, 제 크기로 한 번 그리는 일이 있다:
    //   '프로그램 3' 띠의 넓은 그림 — 먼저 그린 5배 확대본을 띠의 그림으로 잡으면 그러데이션 대신 한 가지 색이 된다)
    {
      const vis = page.images.map(im => ({ im, b: seen(im), top: im.bin?.opaque && (im.alpha ?? 1) >= 0.999 }));
      const gone = new Set(vis.filter(o => vis.some(t => t !== o && t.top && t.im.z > o.im.z && t.b.x0 <= o.b.x0 + 20 && t.b.y0 <= o.b.y0 + 20 && t.b.x1 >= o.b.x1 - 20 && t.b.y1 >= o.b.y1 - 20)).map(o => o.im));
      if (gone.size) { page.images = page.images.filter(im => !gone.has(im)); page.hiddenImages = (page.hiddenImages || 0) + gone.size; }
    }
    const tops = page.images.filter(im => im.bin?.opaque && (im.alpha ?? 1) >= 0.999).map(im => ({ z: im.z, ...seen(im) }));
    // [hwpx-cowork] 2026-12-28 네모를 채운 불투명 그러데이션도 덮는 것으로 본다. 흰 상자는 90% 넘게 덮이면 뺀다 — 남기면 칸 바탕이 되어 그 위에 그린 사진·그러데이션을 가린다
    //   밑에 그린 것이 없는 흰 상자는 종이색이라 빼도 같으므로 절반 넘게 덮였으면 뺀다(시험 문서 54쪽: 슬라이드 흰 바탕의 오른쪽 78% 에 사진)
    for (const a of page.arts) if (a.grad && !a.grad.mask && !a.subs?.length && !a.clipSubs && (a.alpha ?? 1) >= 0.999) tops.push({ z: a.z, ...a.box });
    const white = c => /^#F[EF]F[EF]F[EF]$/i.test(c || '');
    const lap = (b, q) => Math.min(b.x1, q.x1) - Math.max(b.x0, q.x0) > 100 && Math.min(b.y1, q.y1) - Math.max(b.y0, q.y0) > 100;
    const onPaper = b => !page.boxes.some(q => q !== b && q.z < b.z && q.fill && !white(q.fill) && lap(b, q)) && !page.images.some(q => q.z < b.z && lap(b, seen(q))) &&
      !page.shapes.some(q => q.z < b.z && lap(b, q.box)) && !page.arts.some(q => q.z < b.z && lap(b, q.box));
    //   다른 선·상자와 변이 맞닿은 흰 상자는 표의 칸이다 — 그대로 둔다(시험 문서 11쪽 사진 표 4×3 이 둘로 갈라지던 것)
    const side = (c, d, a0, a1, b0, b1) => Math.abs(c - d) <= 60 && Math.min(a1, b1) - Math.max(a0, b0) >= 0.3 * Math.min(a1 - a0, b1 - b0);
    const alone = b => !boxes.some(q => q !== b && !(Math.abs(q.x0 - b.x0) <= 60 && Math.abs(q.y0 - b.y0) <= 60 && Math.abs(q.x1 - b.x1) <= 60 && Math.abs(q.y1 - b.y1) <= 60) &&
        ([q.y0, q.y1].some(v => side(v, b.y0, q.x0, q.x1, b.x0, b.x1) || side(v, b.y1, q.x0, q.x1, b.x0, b.x1)) ||
          [q.x0, q.x1].some(v => side(v, b.x0, q.y0, q.y1, b.y0, b.y1) || side(v, b.x1, q.y0, q.y1, b.y0, b.y1)))) &&
      !rules.some(q => (q.h ? side(q.y0, b.y0, q.x0, q.x1, b.x0, b.x1) || side(q.y0, b.y1, q.x0, q.x1, b.x0, b.x1) : side(q.x0, b.x0, q.y0, q.y1, b.y0, b.y1) || side(q.x0, b.x1, q.y0, q.y1, b.y0, b.y1)));
    if (tops.length) boxes = boxes.filter(b => {
      if (!b.fill || b.stroke || b.x1 - b.x0 < 200 || b.y1 - b.y0 < 200) return true;
      const over = tops.filter(t => t.z > b.z);
      if (!over.length) return true;
      let bare = 0;
      const room = white(b.fill) && alone(b) ? (onPaper(b) ? 32 : 6) : 0;          // 65점 가운데 덮이지 않아도 되는 점
      for (let i = 0; i < 13; i++) for (let j = 0; j < 5; j++) {
        const x = b.x0 + 20 + (b.x1 - b.x0 - 40) * i / 12, y = b.y0 + 20 + (b.y1 - b.y0 - 40) * j / 4;
        if (!over.some(t => x >= t.x0 - 100 && x <= t.x1 + 100 && y >= t.y0 - 100 && y <= t.y1 + 100) && ++bare > room) return true;   // 그림이 1pt 까지 작아도 덮은 것으로
      }
      page.hiddenBoxes = (page.hiddenBoxes || 0) + 1;
      return false;
    });
  }

  // [hwpx-cowork] 2026-12-28 그림·도형 위에 얹은 반투명 채움 상자(글 읽기 좋게 깐 막)는 칸이 아니라 투명 사각형 개체로 — 칸 채움에는 투명도가 없어 밑의 사진을 가린다
  {
    const lap = (p, q) => { const w = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0), h = Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0); return w > 0 && h > 0 ? w * h : 0; };
    const under = [...page.images.map(o => ({ z: o.z, b: o.clip || o.box })), ...page.arts.map(o => ({ z: o.z, b: o.vis || o.box }))];
    for (const b of [...boxes]) {
      if (!b.fill || b.stroke || !((b.alpha ?? 1) < 0.95 && b.alpha > 0.02)) continue;
      if (!under.some(o => o.z < b.z && lap(o.b, b) >= 0.3 * (b.x1 - b.x0) * (b.y1 - b.y0))) continue;
      b.veil = true;                                             // 칸 모양은 그대로 두고 칠만 뗀다(아래에서 그 칸의 바탕을 비운다)
      floats.push({ kind: 'rect', ...b, seeThrough: true });
    }
  }
  // 0) 글자 바탕(형광펜)·밑줄: 한 줄짜리 낮은 상자, 글 바로 아래의 가는 선
  for (const b of [...boxes]) {
    if (b.stroke || !b.fill || b.radius) continue;
    const hit = segs.filter(t => inside(b, t.cx, t.cy));
    if (!hit.length || new Set(hit.map(t => t.l)).size !== 1) continue;
    const l = hit[0].l, h = b.y1 - b.y0;
    if (h > 1.45 * l.size || b.x1 - b.x0 > (l.x1 - l.x0) * 1.02 + 2 * l.size) continue;
    // 글을 바짝 두른 상자만 글자 바탕(형광펜)이다. 글 둘레에 여백을 둔 상자(번호 배지 등)는 글이 든 상자로 그린다 —
    // 글자 바탕은 글자 폭·줄 높이만 칠해서 상자의 여백이 빈다(2026-12-17 사용자 지시 '빈 여백까지 채우는 방식').
    if (hit.length === 1 && hit[0].x0 >= b.x0 && hit[0].x1 <= b.x1 && Math.max(hit[0].x0 - b.x0, b.x1 - hit[0].x1) > 0.25 * l.size) {
      floats.push({ kind: 'rect', ...b, text: lineOf(l, [hit[0].s]) });
      takenSeg.add(hit[0]);
      boxes.splice(boxes.indexOf(b), 1);
      continue;
    }
    for (const t of hit) for (const r of t.s.runs) if ((r.x0 + r.x1) / 2 >= b.x0 && (r.x0 + r.x1) / 2 <= b.x1) r.shade = b.fill;
    for (const t of hit) for (const c of t.s.chars) if (c.x + c.w / 2 >= b.x0 && c.x + c.w / 2 <= b.x1) c.sh = b.fill;   // [hwpx-cowork] 2026-12-29 글자에도 적는다: 칸 글은 글자에서 줄을 다시 묶는다
    boxes.splice(boxes.indexOf(b), 1);
  }
  for (const r of [...rules]) {
    if (!r.h) continue;
    // [hwpx-cowork] 2026-12-30 줄 끝 빈칸까지 그은 밑줄은 글보다 한 칸쯤 길다(시험 문서 6쪽) — 글 안(또는 글 시작)에서 시작한 실선이고, 그 줄이 정말 빈칸 글자로 끝나며, 세로줄과 닿지 않을 때만 오른쪽으로 0.85em 까지 밑줄로 본다.
    //   길이만 보면 글 바로 아래의 안쪽 표 윗줄·점선 행 경계를 밑줄로 먹는다(독립 검증에서 찾음)
    const tail = (q, r) => !r.dash && q.l.endSpace && q.s === q.l.segs.at(-1) && !rules.some(v => !v.h && v.y0 < r.y0 + 60 && v.y1 > r.y0 - 60 && v.x0 > r.x0 - 100 && v.x0 < r.x1 + 100) && !rules.some(v => v !== r && v.h && Math.abs(v.y0 - r.y0) < 30 && (Math.abs(v.x0 - r.x1) < 100 || Math.abs(v.x1 - r.x0) < 100));
    const t = segs.find(q => r.y0 > q.y + 0.03 * q.size && r.y0 < q.y + 0.3 * q.size && r.x0 >= q.x0 - 0.4 * q.size && r.x1 <= q.x1 + (r.x0 >= q.x0 - 0.1 * q.size && tail(q, r) ? 0.85 : 0.4) * q.size && r.lw <= 0.12 * q.size);
    if (!t) continue;
    let any = false;
    // [hwpx-cowork] 2026-12-18 고침 AF-밑줄: 선이 run 의 일부 글자 아래에만 있으면 글자 자리에서 run 을 나눠 그 글자들에만 밑줄 — 시험 문서 2쪽
    //   '(주관연구기관 승인 포함) : 2026.12.24.(목)' 이 한 run 이라 밑줄이 ': 2026.12.24.(목)' 까지 이어졌다. 글자 가운데가 선 안(±10 HU)이면 밑줄 글자,
    //   조각 사이 빈칸은 밑줄 없는 쪽에 둔다. 끄기: PDF2_UL_SPLIT=0
    const inR = c => c.x + c.w / 2 >= r.x0 - 10 && c.x + c.w / 2 <= r.x1 + 10;
    for (const run of [...t.s.runs]) if (run.x1 > r.x0 + 20 && run.x0 < r.x1 - 20) {
      const cs = run.uc, ci = run.ci;
      if (process.env.PDF2_UL_SPLIT !== '0' && cs?.length > 1 && ci?.length === cs.length && cs.some(inR) && !cs.every(inR)) {
        const pieces = [];
        for (let a = 0, i = 1; i <= cs.length; i++) if (i === cs.length || inR(cs[i]) !== inR(cs[a])) { pieces.push([a, i]); a = i; }
        const cut = pieces.map(([a, b], k) => (k === pieces.length - 1 ? run.text.length : inR(cs[a]) ? ci[b - 1] + cs[b - 1].c.length : ci[b]));
        const repl = pieces.map(([a, b], k) => ({ ...run, text: run.text.slice(k ? cut[k - 1] : 0, cut[k]), x0: cs[a].x, x1: cs[b - 1].x + cs[b - 1].w, uc: cs.slice(a, b),
          ci: ci.slice(a, b).map(v => v - (k ? cut[k - 1] : 0)), underline: inR(cs[a]) ? r.color : run.underline }));
        t.s.runs.splice(t.s.runs.indexOf(run), 1, ...repl);
        any = true;
        continue;
      }
      if (process.env.PDF2_UL_SPLIT !== '0' && cs?.length && ci?.length === cs.length && !cs.some(inR)) continue;   // 글자가 모두 선 밖(끝에 걸친 ')' 등)
      run.underline = r.color; any = true;
    }
    if (any) rules.splice(rules.indexOf(r), 1);
    // [hwpx-cowork] 2026-12-29 글자에도 적는다: 칸 글은 글자에서 줄을 다시 묶으므로 묶음(run)에만 적은 밑줄은 표 안에서 모두 사라졌다(설문지 1쪽 상자·전자우편 주소)
    if (any) for (const c of t.s.chars) if (inR(c)) c.ul = r.color;
  }

  // 0.5) 점선 틀: 점선 네 변으로 닫힌 사각형 안에 다른 상자·선(장식)이 있으면 표 후보에서 빼고 그린 사각형 하나로(시험 문서 4쪽 차례 틀 —
  //      틀과 장식이 한 표가 되면 장식의 x 자리로 안의 글이 칸마다 잘린다). 장식 없는 점선 틀은 그대로 둔다(칸 하나짜리 표가 된다).
  const frames = [];
  {
    // 변마다 같은 자리(1.5pt 안)의 점선을 한 줄로 모은다 — 틀 변은 제목 상자 자리에서 끊기기도 한다(4쪽 차례 틀 위 변은 제목 양옆 두 토막)
    const E2 = 150, lanes = [];
    for (const r of rules.filter(q => q.dash)) {
      const c = r.h ? r.y0 : r.x0, a0 = r.h ? r.x0 : r.y0, a1 = r.h ? r.x1 : r.y1;
      const lane = lanes.find(l => l.h === r.h && Math.abs(l.c - c) <= E2);
      if (lane) { lane.a0 = Math.min(lane.a0, a0); lane.a1 = Math.max(lane.a1, a1); lane.items.push(r); }
      else lanes.push({ h: r.h, c, a0, a1, items: [r] });
    }
    const near = (a, b) => Math.abs(a - b) <= E2;
    const used = new Set();
    for (const t of lanes.filter(l => l.h)) {
      if (used.has(t)) continue;
      const b = lanes.find(q => q.h && q !== t && !used.has(q) && q.c > t.c + 1000 && near(q.a0, t.a0) && near(q.a1, t.a1));
      if (!b) continue;
      const l = lanes.find(q => !q.h && !used.has(q) && near(q.c, t.a0) && near(q.a0, t.c) && near(q.a1, b.c));
      const r = lanes.find(q => !q.h && !used.has(q) && q !== l && near(q.c, t.a1) && near(q.a0, t.c) && near(q.a1, b.c));
      if (!l || !r) continue;
      const box = { x0: t.a0, y0: t.c, x1: t.a1, y1: b.c };
      const inner = o => o.x0 > box.x0 + E2 && o.x1 < box.x1 - E2 && o.y0 > box.y0 + E2 && o.y1 < box.y1 - E2;
      if (!boxes.some(inner) && !rules.some(q => !q.dash && inner(q))) continue;
      const members = [t, b, l, r].flatMap(q => q.items);
      for (const q of [t, b, l, r]) used.add(q);
      const f0 = t.items[0];
      // 변의 끊긴 자리(제목 상자 양옆 두 토막)는 그대로 — 토막 사이가 6pt 넘게 비면 그 변을 나눠 낸다(이어 그리면 제목을 가로지른다)
      const pieces = [t, b, l, r].flatMap(q => {
        const iv = q.items.map(it => (q.h ? [it.x0, it.x1] : [it.y0, it.y1])).sort((p, s) => p[0] - s[0]);
        const out = [];
        for (const [a, z] of iv) { const last = out.at(-1); if (last && a - last[1] <= 600) last[1] = Math.max(last[1], z); else out.push([a, z]); }
        return out.map(([a, z]) => (q.h ? { h: true, x0: a, x1: z, y0: q.c, y1: q.c } : { h: false, x0: q.c, x1: q.c, y0: a, y1: z }));
      });
      frames.push({ ...box, members, color: f0.color, lw: f0.lw, dash: f0.dash, z: Math.min(...members.map(q => q.z)), pieces: pieces.length > 4 ? pieces : null });
    }
    for (const f of frames) for (const q of f.members) rules.splice(rules.indexOf(q), 1);
  }

  // 1) 상자·선 덩이 — 글이 없는 작은 상자(아이콘 조각)는 칸 경계가 아니다(그리기 개체·그림 덩이로 간다)
  // [hwpx-cowork] 2026-12-18 한/글 PDF 의 둥근 사각형(모서리 = 짧은 직선 토막) = 한/글 '둥근 모서리' 사각형 개체 — 칸 경계가 아니라 그리기 개체로 되살린다
  //   (시험 문서 장 표지 틀: 예전엔 그림 한 장으로 구워 인쇄하면 선이 뭉개졌다. 곡선으로 그린 다른 프로그램의 둥근 상자는 예전대로 칸)
  const roundBoxes = boxes.filter(b => b.round && b.radius >= 100);
  boxes = boxes.filter(b => !roundBoxes.includes(b));
  const tinyBoxes = boxes.filter(b => Math.max(b.x1 - b.x0, b.y1 - b.y0) < 1600 && !segs.some(t => inside(b, t.cx, t.cy)));
  boxes = boxes.filter(b => !tinyBoxes.includes(b));
  // 아주 짧은 선(아이콘 획)도 칸 경계가 아니다
  const tinyRules = rules.filter(r => (r.h ? r.x1 - r.x0 : r.y1 - r.y0) < 700);
  rules = rules.filter(r => !tinyRules.includes(r));
  const items = [...boxes.map(b => ({ ...b, _b: b })), ...rules.map(r => ({ x0: r.x0 - (r.h ? 0 : r.lw / 2), x1: r.x1 + (r.h ? 0 : r.lw / 2), y0: r.y0 - (r.h ? r.lw / 2 : 0), y1: r.y1 + (r.h ? r.lw / 2 : 0), _r: r }))];
  let comps = clusters(items, 160).map(list => ({ boxes: list.filter(i => i._b).map(i => i._b), rules: list.filter(i => i._r).map(i => i._r), ...bbox(list) }));
  // [hwpx-cowork] 2026-12-29 홀로 그은 줄 하나인 덩이 — 한/글은 표를 쪽에 나눠 그릴 때 같은 줄을 두 번 그리기도 한다(시험 문서 25쪽 제목 띠: 두 번 그린 위·아래 줄이 '홀로 그은 줄'이 아니게 되어 칸 테두리에서 빠졌다)
  const mono = c => !c.boxes.length && c.rules.length > 0 && c.rules.every(q => q.h === c.rules[0].h && ['x0', 'y0', 'x1', 'y1'].every(k => Math.abs(q[k] - c.rules[0][k]) <= 12));
  // [hwpx-cowork] 2026-12-28 가로줄 없는 통계표(머리글 칸과 세로줄만 있고 본문은 글줄이 열에 맞춰 늘어섬): 표로 인정받지 못해
  //   짧은 숫자가 많은 '차트' 그림 한 장이 되고 글이 모두 사라졌다. 세로줄이 이어지는 덩이(소제목 띠에서 끊긴 것)를 하나로 묶고, 네 조각 넘는 글줄이 여섯 줄 넘게
  //   이어지는데 가로줄이 그 1/3 도 안 되면 통계표로 본다. 끄기: PDF2_STAT_TABLE=0
  if (process.env.PDF2_STAT_TABLE !== '0') {
    const vx = c => c.rules.filter(r => !r.h).map(r => r.x0);
    const linked = (a, b) => {
      const va = vx(a), vb = vx(b);
      if (!va.length || !vb.length || Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1) > 2500) return false;
      const [s, l] = va.length <= vb.length ? [va, vb] : [vb, va];
      return s.every(x => l.some(y => Math.abs(x - y) <= 40));
    };
    const left = [...comps], groups = [];
    while (left.length) {
      const g = [left.shift()];
      for (let more = true; more;) { more = false; for (const c of [...left]) if (g.some(o => linked(o, c))) { g.push(c); left.splice(left.indexOf(c), 1); more = true; } }
      groups.push(g);
    }
    for (const g of groups) {
      const area = bbox(g), rs = g.flatMap(c => c.rules);
      if (rs.filter(r => !r.h).length < 2 || area.x1 - area.x0 < 15000) continue;
      const inText = segs.filter(t => inside(area, t.cx, t.cy, 0)), byLine = new Map();
      for (const t of inText) { if (!byLine.has(t.l)) byLine.set(t.l, []); byLine.get(t.l).push(t); }
      const data = [...byLine.values()].filter(v => v.length >= 4);
      const hl = new Set(rs.filter(r => r.h && r.x1 - r.x0 >= 0.5 * (area.x1 - area.x0)).map(r => Math.round(r.y0 / 200)));
      if (data.length < 6 || hl.size > data.length / 3 || data.reduce((n, v) => n + v.length, 0) < 0.6 * inText.length) continue;
      comps = comps.filter(c => !g.includes(c));
      comps.push({ boxes: g.flatMap(c => c.boxes), rules: rs, ...area, stat: data });
    }
  }
  // [hwpx-cowork] 2026-12-18 AE 진단: PDF2_STRUCT_DEBUG=<쪽 번호> — 그 쪽의 선·상자·덩이·글 조각과 찾은 열린 상자를 stderr 로
  const DBG = process.env.PDF2_STRUCT_DEBUG && Number(process.env.PDF2_STRUCT_DEBUG) === (page.index ?? -2) + 1;
  if (DBG) {
    const R = v => Math.round(v);
    console.error('쪽', page.index + 1, 'rules', JSON.stringify(rules.map(r => [r.h ? 'H' : 'V', R(r.x0), R(r.y0), R(r.x1), R(r.y1), R(r.lw), r.color, r.dash ? 'd' : '', r.z])));
    console.error('boxes', JSON.stringify(boxes.map(b => [R(b.x0), R(b.y0), R(b.x1), R(b.y1), b.fill, b.stroke, R(b.lw || 0), b.z])));
    console.error('comps', JSON.stringify(comps.map(c => [R(c.x0), R(c.y0), R(c.x1), R(c.y1), c.boxes.length, c.rules.length])));
    console.error('segs', JSON.stringify(segs.map(t => [R(t.x0), R(t.y), R(t.x1), t.s.text?.slice(0, 12)])));
  }
  // [hwpx-cowork] 2026-12-29 가로줄만 있는 표(설문지 척도표 — 세로줄이 없고 줄 사이가 15pt 넘어 한 덩이로 묶이지 않는다): 양 끝이 같은 홀로 그은 가로줄 셋 이상이 이어지고, 줄 사이 60% 넘게에
  //   글 조각이 셋 이상 나란하면 표다. 예전엔 글은 탭으로 벌린 본문, 줄은 떠 있는 선이 되어 앞 문단이 조금만 밀려도 글과 줄이 어긋났다. 첫 줄 위의 머리 글(칸 이름)도 표에 넣는다.
  //   아래 '열린 상자'(두 줄 짝)보다 먼저 본다 — 뒤에 보면 그 규칙이 줄을 둘씩 가져가 한 표가 갈렸다
  if (process.env.PDF2_LADDER !== '0') {
    // 줄 하나짜리 덩이, 또는 칸 바탕(테두리 없는 채움 — 위·아래 끝이 줄에 맞물린다)에 묶인 '양 끝이 같은 가로줄들' 덩이 → 줄마다 하나(src = 그 덩이)
    const blank = (b, c) => !b.stroke && !b.radius && [b.y0, b.y1].every(y => c.rules.some(r => Math.abs(r.y0 - y) <= 100)) && b.x0 >= c.rules[0].x0 - 300 && b.x1 <= c.rules[0].x1 + 300, lone = [];
    for (const c of comps) {
      if (c.band || c.stat || !c.rules.length || !c.boxes.every(b => blank(b, c)) || !c.rules.every(r => r.h && Math.abs(r.x0 - c.rules[0].x0) <= 300 && Math.abs(r.x1 - c.rules[0].x1) <= 300) || c.rules[0].x1 - c.rules[0].x0 < 10000) continue;
      const rows = []; for (const r of [...c.rules].sort((p, q) => p.y0 - q.y0)) { const u = rows.at(-1); if (u && r.y0 - u.y0 <= 60) u.rules.push(r); else rows.push({ src: c, rules: [r], x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y0 }); }
      lone.push(...rows);
    }
    lone.sort((a, b) => a.y0 - b.y0); const seen = new Set();
    const pics = [...page.images.map(im => im.box), ...page.shapes.map(q => q.box), ...page.arts.map(q => q.box)];
    for (const a of lone) {
      if (seen.has(a)) continue;
      const chain = [a];
      for (const b of lone) { const p = chain.at(-1); if (b === p || seen.has(b) || b.y0 <= p.y0 + 500) continue; if (b.y0 - p.y0 > 6000) break; if (Math.abs(b.x0 - a.x0) <= 300 && Math.abs(b.x1 - a.x1) <= 300 && segs.some(t => t.cy > p.y0 && t.cy < b.y0 && t.cx > a.x0 && t.cx < a.x1)) chain.push(b); }
      if (chain.length < 2) continue;
      const from = new Set(chain.map(q => q.src)); if (lone.some(q => from.has(q.src) && !chain.includes(q))) continue;   // 덩이의 줄이 모두 이 표에 들 때만
      const ys = chain.map(c => c.y0), x0 = a.x0, x1 = a.x1, inX = t => t.x0 > x0 - 200 && t.x1 < x1 + 200, bands = ys.slice(1).map((y, i) => segs.filter(t => t.cy > ys[i] && t.cy < y && inX(t)));
      const multi = bands.filter(v => v.length >= 3);
      if (multi.length < 0.6 * bands.length || comps.some(c => !from.has(c) && c.x1 > x0 && c.x0 < x1 && c.y1 > ys[0] && c.y0 < ys.at(-1)) || pics.some(q => q.x1 > x0 && q.x0 < x1 && q.y1 > ys[0] && q.y0 < ys.at(-1))) continue;
      const spans = multi.flat().map(t => [t.x0, t.x1]).sort((p, q) => p[0] - q[0]), cuts = []; let end = spans[0][1];
      const edges = [...from].flatMap(q => q.boxes).flatMap(b => [b.x0, b.x1]);   // 그 틈에 칸 바탕의 끝이 있으면 그곳이 열 경계다
      for (const [s0, s1] of spans) { if (s0 - end > 300) cuts.push(edges.find(e => e > end - 100 && e < s0 + 100) ?? (s0 + end) / 2); end = Math.max(end, s1); }
      if (cuts.length < 2) continue;
      // 글자가 그 자리에 걸칠 때만 가로지른다 — '보통이다 그렇다'처럼 두 칸의 이름이 한 조각으로 읽힌 줄은 사이 빈칸에서 갈린다(칸 글은 글자 자리로 나뉜다). 조각으로 보면 그 윗줄('전혀')이 표 밖에 남았다
      const crosses = (t, x) => t.x0 < x - 60 && t.x1 > x + 60 && (t.s.chars || []).some(q => !q.space && q.x < x - 30 && q.x + q.w > x + 30);
      // 머리 글: 첫 줄 바로 위에서 위로 이어지는 글줄들 가운데 칸 경계를 넘지 않고 칸 둘 넘게에 걸친 것
      let top = ys[0]; const above = segs.filter(t => t.cy < ys[0] && t.cy > ys[0] - 5000 && inX(t)).sort((p, q) => q.cy - p.cy), head = [];
      for (const t of above) { const y0 = topOf(t.l); if (top - (t.y + 0.2 * t.size) > 1.1 * t.size || cuts.some(x => crosses(t, x))) break; head.push(t); top = Math.min(top, y0); }
      const cols = new Set(head.map(t => cuts.filter(x => x < t.cx).length));
      if (cols.size >= 3) top -= 100; else top = ys[0];
      if (chain.length < 3 && (top === ys[0] || bands[0].length < 4)) continue;   // 한 행짜리는 위에 칸 이름이 나란할 때만(두 줄 상자와 가른다)
      const c = { boxes: [...from].flatMap(q => q.boxes), rules: chain.flatMap(q => q.rules), x0, x1, y0: top, y1: ys.at(-1), band: true, ladder: { top, first: ys[0], soft: [...(top < ys[0] ? [[top, ys[0]]] : []), ...ys.slice(1).map((y, i) => [ys[i], y])].flatMap(([p, q]) => cuts.filter(x => !segs.some(t => t.cy > p && t.cy < q && inX(t) && crosses(t, x))).map(x => ({ x, y0: p, y1: q }))) } };
      for (const q of chain) seen.add(q); comps = comps.filter(q => !from.has(q)); comps.push(c);
    }
  }
  // [hwpx-cowork] 2026-12-18 고침 AE-열린상자: 위아래 가로줄만으로 글을 두른 상자(세로줄 없음) = 위·아래 테두리만 있는 1칸 표.
  //   시험 문서 6쪽 양식 아래 '위와 같이 … 귀하'(0.75pt 두 줄), 7쪽 '앞표지 작성 요령'(머리 칸 아래 1.5pt 줄 ~ 맨 아래 1.5pt 줄): 줄과 줄이 멀어
  //   한 덩이로 묶이지 않아 표 후보가 못 되고 떠 있는 선이 되었으며 그 사이 글은 표 밖 본문이었다.
  //   두 줄: 길이 30pt 이상·양 끝이 3pt 안에서 같고, 위 줄 덩이는 그 줄에서 끝나고 아래 줄 덩이는 그 줄에서 시작하며(적어도 하나는 홀로 그은 줄),
  //   사이(높이 300pt 이하)에 글이 있고 글이 줄 끝 밖으로 나가지 않으며 다른 도형·그림이 없다.
  //   끄기: PDF2_OPEN_BOX=0
  if (process.env.PDF2_OPEN_BOX !== '0') {
    const TX = 300, long = rules.filter(r => r.h && r.x1 - r.x0 >= 3000).sort((a, b) => a.y0 - b.y0);
    const compOf = new Map();
    for (const c of comps) for (const r of c.rules) compOf.set(r, c);
    const lone = r => mono(compOf.get(r));
    const pics = [...page.images.map(im => im.box), ...page.shapes.map(s => s.box), ...page.arts.map(a => a.box)];
    const used = new Set();
    const comp0 = new Map(compOf);
    const sameEnds = (p, q) => Math.abs(q.x0 - p.x0) <= TX && Math.abs(q.x1 - p.x1) <= TX;
    const textBetween = (y0, y1, x0, x1) => segs.some(t => t.cy > y0 && t.cy < y1 && t.x1 > x0 && t.x0 < x1);
    // 줄마다 가로줄로 나눈 목록(사다리 — 시험 문서 7쪽 로드맵: 0.36pt 줄 사이마다 글 한 줄)은 열린 상자가 아니다: 두 줄의 바깥쪽 이웃 줄(같은 양 끝)과
    // 그 줄 사이에도 글이 있으면(그 이웃이 같은 덩이의 줄 — 머리 칸 상자의 변 — 이 아니면) 짝짓지 않는다
    const ladder = (r, dir) => {
      const nb = dir < 0 ? long.filter(q => q.y0 < r.y0 - 1 && sameEnds(r, q)).at(-1) : long.find(q => q.y0 > r.y0 + 1 && sameEnds(r, q));
      return !!nb && comp0.get(nb) !== comp0.get(r) && textBetween(Math.min(nb.y0, r.y0), Math.max(nb.y0, r.y0), r.x0, r.x1);
    };
    for (const a of long) {
      if (used.has(a)) continue;
      const b = long.find(q => q.y0 > a.y0 + 400 && sameEnds(a, q));
      if (!b || used.has(b)) continue;
      const ca = compOf.get(a), cb = compOf.get(b);
      if (ca === cb || (!lone(a) && !lone(b)) || ca.y1 > a.y0 + 200 || cb.y0 < b.y0 - 200) continue;
      if (ladder(a, -1) || ladder(b, 1)) continue;
      const band = { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: a.y0, y1: b.y0 };
      if (band.y1 - band.y0 > 30000) continue;
      const inner = o => o.x1 > band.x0 + 60 && o.x0 < band.x1 - 60 && o.y1 > band.y0 + 60 && o.y0 < band.y1 - 60;
      if (comps.some(c => c !== ca && c !== cb && inner(c)) || pics.some(inner) || page.diags.some(d => inner({ x0: Math.min(d.x0, d.x1), x1: Math.max(d.x0, d.x1), y0: Math.min(d.y0, d.y1), y1: Math.max(d.y0, d.y1) }))) continue;
      const txt = segs.filter(t => t.cy > band.y0 && t.cy < band.y1 && t.x1 > band.x0 && t.x0 < band.x1);
      if (!txt.length || txt.some(t => t.x0 < band.x0 - 200 || t.x1 > band.x1 + 200)) continue;
      used.add(a); used.add(b);
      const m = { boxes: [...ca.boxes, ...cb.boxes], rules: [...ca.rules, ...cb.rules], ...bbox([ca, cb]), band: true };
      comps = comps.filter(c => c !== ca && c !== cb);
      comps.push(m);
      for (const r of m.rules) compOf.set(r, m);
      if (DBG) console.error('열린 상자', Math.round(a.y0), Math.round(b.y0), Math.round(band.x0), Math.round(band.x1));
    }
  }
  // 표 후보: 글을 품은 상자가 있거나 가로·세로 선이 얽힌 덩이
  const textIn = c => segs.filter(t => inside(c, t.cx, t.cy, 60));
  const candidate = c => {
    const w = c.x1 - c.x0, h = c.y1 - c.y0;
    if (w < 1500 || h < 800) return false;
    const t = textIn(c);
    if (!t.length) return false;
    if (c.band || c.stat) return true;
    const hr = c.rules.filter(r => r.h).length, vr = c.rules.length - hr;
    if (c.boxes.some(b => (b.fill || b.stroke) && b.y1 - b.y0 >= 900 && t.some(q => inside(b, q.cx, q.cy)))) return true;
    return hr >= 2 && (vr >= 2 || hr >= 3);
  };
  let cands = comps.filter(candidate);
  const others = comps.filter(c => !cands.includes(c));
  // 나란하거나 위아래로 맞닿은 후보는 한 표로(카드 줄·연결선 체계도)
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let i = 0; i < cands.length; i++) for (let j = i + 1; j < cands.length; j++) {
      const a = cands[i], b = cands[j];
      const vo = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0), ho = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const side = vo >= 0.6 * Math.min(a.y1 - a.y0, b.y1 - b.y0) && -ho <= 4000;
      const gapY = -vo;
      // [hwpx-cowork] 2026-12-29 위아래로 띄운(3pt 넘게) 두 덩이의 왼쪽·오른쪽 끝이 조금(0.4~6pt) 어긋나 있으면 서로 다른 표다 — 묶으면 그 폭의 열이 생겨 표 전체가 밀린다(시험 문서 26~30쪽: 제목 띠 표와 본표가 12pt 떨어져 있고 왼쪽 끝이 2.8pt 다르다)
      const off = [Math.abs(a.x0 - b.x0), Math.abs(a.x1 - b.x1)].some(d => d > 40 && d < 600);
      const stack = ho >= 0.6 * Math.min(a.x1 - a.x0, b.x1 - b.x0) && gapY <= 1600 && !(gapY > 300 && off) &&
        !segs.some(t => t.cy > Math.min(a.y1, b.y1) && t.cy < Math.max(a.y0, b.y0) && t.cx > Math.min(a.x0, b.x0) && t.cx < Math.max(a.x1, b.x1));
      if (side || stack) {
        cands[i] = { boxes: [...a.boxes, ...b.boxes], rules: [...a.rules, ...b.rules], ...bbox([a, b]) };
        cands.splice(j, 1); merged = true; break outer;
      }
    }
  }
  // 후보 안에 든 작은 덩이(연결선·작은 상자)는 그 표로
  for (const o of [...others]) {
    const host = cands.find(c => o.x0 >= c.x0 - 200 && o.x1 <= c.x1 + 200 && o.y0 >= c.y0 - 200 && o.y1 <= c.y1 + 200);
    if (host) { host.boxes.push(...o.boxes); host.rules.push(...o.rules); others.splice(others.indexOf(o), 1); }
  }
  const tables = [];
  const usedDiags = new Set(), usedHatches = new Set();
  for (const c of cands) {
    // 표 옆에 나란한 글 덩이는 선 없는 칸으로 넣는다(본문은 위아래로만 쌓인다)
    const beside = segs.filter(t => !takenSeg.has(t) && t.cy > c.y0 && t.cy < c.y1 && !inside(c, t.cx, t.cy, 60));
    const pseudo = [];
    if (beside.length) {
      for (const grp of clusters(beside.map(t => ({ ...segBox(t.l, t.s), t })), 500)) {
        const g = bbox(grp);
        if (g.y0 < c.y0 - 300 || g.y1 > c.y1 + 300) continue;
        pseudo.push({ x0: g.x0 - 100, y0: Math.max(g.y0, c.y0), x1: g.x1 + 100, y1: Math.min(g.y1, c.y1), fill: null, stroke: null, lw: 0, pseudo: true, z: -1 });
      }
    }
    if (c.ladder && c.ladder.top < c.ladder.first) pseudo.push({ x0: c.x0, y0: c.ladder.top, x1: c.x1, y1: c.ladder.first, fill: null, stroke: null, lw: 0, pseudo: true, z: -1 });
    // [hwpx-cowork] 2026-12-29 윗변에 걸친 제목(【 … 】 상자 — 정부 계획서에 흔하다): 윗변이 왼쪽·오른쪽 두 조각이고 그 사이에 글이 선 높이에 걸쳐 있다. 한/글 원본은 3행 × 3열 표다 —
    //   제목 칸이 1·2행을 합치고(테두리 없음) 양옆 칸이 윗변 조각을 그리며 3행이 본문이다. 예전엔 한 칸으로 보아 윗변이 사라지고, 제목이 상자 안으로 들어가 아래가 6pt 씩 밀렸다(시험 문서 30쪽 가운데 11쪽)
    if (process.env.PDF2_EDGE_TITLE !== '0' && !c.ladder && !c.boxes.some(b => b.x0 <= c.x0 + 100 && b.x1 >= c.x1 - 100 && b.y1 - b.y0 > 0.5 * (c.y1 - c.y0))) {
      const hs = c.rules.filter(r => r.h && Math.abs(r.y0 - c.y0) <= 60), L = hs.filter(r => r.x0 <= c.x0 + 100), Rr = hs.filter(r => r.x1 >= c.x1 - 100);
      const a = L.length ? Math.max(...L.map(r => r.x1)) : null, b = Rr.length ? Math.min(...Rr.map(r => r.x0)) : null;
      const sides = [c.x0, c.x1].every(x => c.rules.some(r => !r.h && Math.abs(r.x0 - x) <= 100 && Math.abs(r.y0 - c.y0) <= 100));
      if (a != null && b != null && b - a > 1000 && sides && !hs.some(r => r.x0 < b - 60 && r.x1 > a + 60)) {
        const y = hs[0].y0, on = segs.filter(t => !takenSeg.has(t) && t.x1 > a && t.x0 < b && topOf(t.l) < y - 100 && t.y > y + 100);
        if (on.length && new Set(on.map(t => t.l)).size === 1 && on.every(t => t.x0 >= a - 100 && t.x1 <= b + 100)) {
          const size = Math.max(...on.map(t => t.size)), under = segs.filter(t => !on.includes(t) && t.cy > y && t.cy < c.y1 && t.cx > c.x0 && t.cx < c.x1), over = segs.filter(t => !on.includes(t) && t.cy < y && t.x1 > c.x0 && t.x0 < c.x1);
          const down = under.length ? Math.min(...under.map(t => topOf(t.l))) - y : size, up = over.length ? y - Math.max(...over.map(t => t.y + 0.2 * t.size)) : size;
          const h = Math.round(Math.max(0.35 * size, Math.min(0.65 * size, down, up))), box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1, fill: null, stroke: null, lw: 0, pseudo: true, z: -1 });
          pseudo.push(box(c.x0, y - h, a, y), box(a, y - h, b, y + h), box(b, y - h, c.x1, y), box(c.x0, y + h, c.x1, c.y1));
          c.edgeTitle = true;
        }
      }
    }
    const all = [...c.boxes, ...pseudo];
    const area = bbox([c, ...pseudo]);
    const texts = segs.filter(t => !takenSeg.has(t) && inside(area, t.cx, t.cy, 60));
    const args = { boxes: all, rules: c.rules, texts, diags: page.diags.filter(d => !usedDiags.has(d)), hatches: page.hatches.filter(h => !usedHatches.has(h)) };
    let g = buildGrid(args);
    if (!g) { others.push(c); continue; }
    // 한 칸 안에 글이 나란하면(번호 | 제목) 그 틈으로 칸을 나눈다
    const soft = [];
    for (const cell of g.cells) {
      if (cell.texts.length < 2) continue;
      // [hwpx-cowork] 2026-12-30 옆 칸 글과 맞닿아 한 조각으로 읽힌 줄은 가운데가 든 칸에만 세어져, 다른 칸에서는 그 줄이 없는 것처럼 보였다: 남은 글 사이의 빈칸이 '세로 틈'이 되어 한 칸이 네 토막이 되거나(시험 문서 28쪽 '목표' 칸),
      //   나란한 값 세 열이 한 칸으로 뭉쳤다. 그 줄은 이 칸에 든 글자만 낱말 단위로 본다 — 틈 자리에 글자가 있으면 틈이 아니고, 낱말이 비켜 가면 틈 그대로다
      const words = [], parts = [];                               // 이어 읽힌 줄의 이 칸 몫: 낱말마다 · 통째로
      for (const t of texts) {
        if (!(t.cy > cell.y0 && t.cy < cell.y1 && t.x1 > cell.x0 && t.x0 < cell.x1) || (t.x0 >= cell.x0 - 60 && t.x1 <= cell.x1 + 60)) continue;
        const cs = (t.s.chars || []).filter(c => !c.space && c.x + c.w / 2 > cell.x0 && c.x + c.w / 2 < cell.x1).sort((p, q) => p.x - q.x); if (!cs.length) continue;
        let w = null; for (const c of cs) { if (w && c.x - w.x1 <= 0.25 * t.size) w.x1 = Math.max(w.x1, c.x + c.w); else words.push(w = { home: t, x0: c.x, x1: c.x + c.w }); }
        parts.push({ ...t, home: t, x0: cs[0].x, x1: Math.max(...cs.map(c => c.x + c.w)), s: { text: cs.map(c => c.c).join(''), runs: [{ font: cs[0].font }] } });
      }
      const rowsOf = list => { const m = new Map(); for (const t of list) { if (!m.has(t.l)) m.set(t.l, []); m.get(t.l).push(t); } return [...m.values()]; };
      const gaps = (list, min) => { const v = [], q = [...list].sort((a, b) => a.x0 - b.x0); let end = q[0]?.x1; for (const t of q.slice(1)) { if (t.x0 - end > min) v.push([end, t.x0]); end = Math.max(end, t.x1); } return v; };
      // 틈 왼쪽이 모두 글머리 기호 한 글자(•·▪- 기호 글꼴 글자 등)면 나누지 않는다 — 글머리와 글은 한 칸의 한 문단(시험 문서 53쪽 표)
      const markOnly = list => list.every(t => { const s = [...t.s.text.trim()]; return s.length === 1 && (!/[\p{L}\p{N}]/u.test(s[0]) || /wingding|webding|symbol/i.test(t.s.runs?.[0]?.font || '')); });
      const cut = (x, list) => { if (!markOnly(list.filter(t => (t.x0 + t.x1) / 2 < x))) soft.push({ x, y0: cell.y0, y1: cell.y1 }); };
      // 이 칸에서 시작한 글이 모두 비켜 가는 세로 틈 — 이어 읽힌 줄의 낱말이 좁혀도 2pt 넘게 남아야 한다
      const seen = rowsOf(cell.texts).some(r => r.length > 1) ? gaps(cell.texts, 400) : [], alien = words.filter(w => !cell.texts.includes(w.home));
      // [hwpx-cowork] 2026-12-30 틈 양옆에 글이 있는 줄이 모두 양쪽 맞춤으로 벌어진 줄이면 열이 아니다(text.js stretchedAfter)
      const wide = seen.length ? stretchedAfter(rowsOf(cell.texts).map(r => r.flatMap(t => t.s.chars || []).sort((a, b) => a.x - b.x)).sort((a, b) => (a[0]?.y ?? 0) - (b[0]?.y ?? 0)), cell) : null;
      const loose = (p, q) => { const across = rowsOf(cell.texts).map(r => [...r].sort((a, b) => a.x0 - b.x0)).map(r => [r.findLast(t => t.x1 <= p + 1), r.find(t => t.x0 >= q - 1)]).filter(([a, b]) => a && b); return across.length > 0 && across.every(([, b]) => wide.has(b.s.chars?.[0])); };
      for (const [p, q] of seen) {
        if (wide.size && loose(p, q)) continue;
        const free = gaps([{ x0: p - 1, x1: p }, ...alien.filter(w => w.x1 > p && w.x0 < q).map(w => ({ x0: Math.max(p, w.x0), x1: Math.min(q, w.x1) })), { x0: q, x1: q + 1 }], 200).sort((a, b) => b[1] - b[0] - a[1] + a[0])[0];
        if (free) cut((free[0] + free[1]) / 2, cell.texts);
      }
      // 이어 읽힌 줄까지 보아야 드러나는 틈은 두 줄 넘게 그 양옆에 글이 있거나 한 줄짜리 칸일 때만 — 양쪽 맞춤으로 늘어난 한 줄의 넓은 빈칸은 열이 아니다
      if (parts.length) {
        const all = [...cell.texts.filter(t => !parts.some(w => w.home === t)), ...parts], rows = rowsOf(all);
        for (const [p, q] of gaps(all, 400)) { const x = (p + q) / 2; if (!seen.some(([a, b]) => a < q && b > p) && (rows.length === 1 || rows.filter(r => r.some(t => t.x1 <= x) && r.some(t => t.x0 >= x)).length >= 2)) cut(x, all); }
      }
    }
    if (c.ladder) { g = buildGrid({ ...args, softX: c.ladder.soft }) || g; g.stat = true; g.softTop = c.ladder.top < c.ladder.first; } else if (c.stat) {
      // 통계표: 여러 줄이 든 칸(본문)을 글줄마다 한 행으로, 열은 자료 줄들이 모두 비켜 가는 틈으로 나눈다
      const lineOfT = t => t.l, tall = g.cells.filter(k => new Set(k.texts.map(lineOfT)).size >= 4);
      if (tall.length) {
        const y0 = Math.min(...tall.map(k => k.y0)), y1 = Math.max(...tall.map(k => k.y1));
        const ls = [...new Set(texts.filter(t => t.cy > y0 && t.cy < y1).map(lineOfT))].sort((p, q) => p.y - q.y);
        const softY = [];
        for (let i = 1; i < ls.length; i++) {
          const up = ls[i - 1].y + 0.2 * ls[i - 1].size, dn = topOf(ls[i]);
          if (ls[i].y - ls[i - 1].y > 0.5 * ls[i].size) softY.push({ y: Math.round((up + dn) / 2) });
        }
        const spans = c.stat.flat().filter(t => t.cy > y0 && t.cy < y1).map(t => [t.x0, t.x1]).sort((p, q) => p[0] - q[0]), cuts = [];
        let end = spans[0]?.[1];
        for (const [a, b] of spans) { if (a - end > 200) cuts.push((a + end) / 2); end = Math.max(end, b); }
        // 자료 줄(네 조각 넘는 줄)에서만 열을 나눈다 — 소제목 줄('개 방 교 육 원')은 통째로 한 칸
        const softX = soft.filter(q => q.y1 <= y0 + 100);
        ls.forEach((l, i) => {
          if (!c.stat.some(v => v[0].l === l)) return;
          const a = i ? softY.findLast(q => q.y < l.y)?.y ?? y0 : y0, b = softY.find(q => q.y > l.y)?.y ?? y1;
          for (const x of cuts) softX.push({ x, y0: a, y1: b });
        });
        g = buildGrid({ ...args, softX, softY }) || g;
        g.stat = true;
      }
    } else if (soft.length) g = buildGrid({ ...args, softX: soft }) || g;
    const placed = g.cells.reduce((n, k) => n + k.texts.length, 0);
    const framed = g.cells.filter(k => k.texts.length && (k.owner && !k.owner.pseudo || Object.values(k.borders).filter(Boolean).length >= 2)).reduce((n, k) => n + k.texts.length, 0);
    if (!placed || (framed < 0.5 * placed && !g.stat && !c.edgeTitle) || g.cells.length > 3000) { others.push(c); continue; }
    for (const d of g.used.diags) usedDiags.add(d);
    for (const h of g.used.hatches) usedHatches.add(h);
    for (const cell of g.cells) for (const t of cell.texts) takenSeg.add(t);
    tables.push(g);
  }
  // [hwpx-cowork] 2026-12-28 흰 칸 바탕이 그 위에 나중에 그린 그림·도형을 가리는 것: 밑에 그린 것이 없는 흰 칸은 종이색과 같으므로 바탕을 비운다(시험 문서 89~96쪽 슬라이드의 사진·원그래프)
  {
    const isWhite = c => /^#F[EF]F[EF]F[EF]$/i.test(c || ''), lap = (p, q) => Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) > 300 && Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) > 300;
    const things = [...page.images.map(o => ({ z: o.z, b: o.clip ? { x0: Math.max(o.box.x0, o.clip.x0), y0: Math.max(o.box.y0, o.clip.y0), x1: Math.min(o.box.x1, o.clip.x1), y1: Math.min(o.box.y1, o.clip.y1) } : o.box })),
      ...page.shapes.map(o => ({ z: o.z, b: o.box })), ...page.arts.map(o => ({ z: o.z, b: o.vis || o.box }))];
    if (things.length) for (const g of tables) for (const cell of g.cells) {
      const o = cell.filler;
      if (o?.veil) { cell.fill = null; continue; }
      if (!o || !isWhite(cell.fill) || o.z == null || !things.some(t => t.z > o.z && lap(cell, t.b))) continue;
      if (things.some(t => t.z < o.z && lap(cell, t.b)) || page.boxes.some(q => q.z < o.z && q.fill && !isWhite(q.fill) && lap(cell, q))) continue;
      cell.fill = null;
    }
  }
  // 2) 남은 벡터 = 그리기 개체 / 그림 덩이
  const draw = [];
  for (const b of tinyBoxes) if (!b.veil) draw.push({ kind: 'rect', ...b });
  // 둥근 사각형 틀은 도식 덩이(그림 한 장·차트)에 섞지 않고 제 개체로 둔다 — 안의 글은 본문 글 그대로
  for (const b of roundBoxes) if (!b.veil) floats.push({ kind: 'rect', ...b });
  for (const r of tinyRules) draw.push({ kind: 'line', ...r });
  for (const o of others) {
    for (const b of o.boxes) if (!b.veil) draw.push({ kind: 'rect', ...b });
    for (const r of o.rules) draw.push({ kind: 'line', ...r, x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 });
  }
  for (const d of page.diags) if (!usedDiags.has(d)) draw.push({ kind: 'line', ...d, bx0: Math.min(d.x0, d.x1), bx1: Math.max(d.x0, d.x1), by0: Math.min(d.y0, d.y1), by1: Math.max(d.y0, d.y1) });
  for (const h of page.hatches) if (!usedHatches.has(h)) draw.push({ kind: 'rect', x0: h.x0, y0: h.y0, x1: h.x1, y1: h.y1, fill: null, hatch: { style: h.style, color: h.color }, stroke: null, lw: 0, z: h.z });
  for (const s of page.shapes) draw.push({ kind: s.kind, ...s, x0: s.box.x0, y0: s.box.y0, x1: s.box.x1, y1: s.box.y1 });
  const artItems = page.arts.map(a => ({ kind: 'art', x0: (a.vis || a.box).x0, y0: (a.vis || a.box).y0, x1: (a.vis || a.box).x1, y1: (a.vis || a.box).y1, z: a.z, path: a }));
  const norm = d => (d.kind === 'line' && d.bx0 != null ? { ...d, _x0: d.bx0, _y0: d.by0, _x1: d.bx1, _y1: d.by1 } : { ...d, _x0: d.x0, _y0: d.y0, _x1: d.x1, _y1: d.y1 });
  const pool = [...draw.map(norm), ...artItems.map(norm)].map(d => ({ x0: d._x0, y0: d._y0, x1: d._x1, y1: d._y1, d }));
  const figures = [];
  // [hwpx-cowork] 2026-12-28 투명 막을 사이에 두고 앞뒤로 그린 것은 한 그림으로 묶지 않는다(묶으면 막 위의 원그래프가 막 밑으로 간다)
  const sheets = floats.filter(f => f.seeThrough).map(f => f.z).sort((a, b) => a - b), layer = d => sheets.filter(z => z < (d.z ?? 0)).length;
  const layers = sheets.length ? [...Array(sheets.length + 1).keys()].map(k => pool.filter(i => layer(i.d) === k)).filter(l => l.length) : [pool];
  const homeOf = b => { const x = (b.x0 + b.x1) / 2, y = (b.y0 + b.y1) / 2, t = tables.find(q => x > q.x0 && x < q.x1 && y > q.y0 && y < q.y1); return t ? t.cells.find(c => x >= c.x0 && x < c.x1 && y >= c.y0 && y < c.y1) || t : null; };
  const lumps = layers.map(l => clusters(l, 250).flatMap(q => splitByImages(q, page.images)));
  for (const grp of process.env.PDF2_JOIN_WORDS === '0' ? lumps.flat() : lumps.flatMap(l => joinWords(l, { images: page.images, lines, homeOf }))) {
    const g = bbox(grp), ds = grp.map(i => i.d);
    const hasArt = ds.some(d => d.kind === 'art');
    const small = g.x1 - g.x0 <= 9000 && g.y1 - g.y0 <= 9000;
    const members = [];
    if (hasArt || (ds.length >= 5 && small)) {
      // 한 덩이 = 그림 한 장(아이콘·로고·삽화). 직선 도형도 그 그림에 함께 그린다.
      members.push({ kind: 'art', ...g, z: Math.min(...ds.map(d => d.z ?? 0)), items: grp.words ? [...ds].sort((a, b) => (a.z ?? 0) - (b.z ?? 0)) : ds, ...(grp.words ? { words: true } : {}) });
    } else members.push(...ds);
    floats.push(...members);
    if (!grp.words && ds.length >= 3 && g.x1 - g.x0 >= 3000 && g.y1 - g.y0 >= 3000) figures.push({ ...g, ds, members });
  }
  // 그림 띠: 같은 높이로 맞닿아 나란한 그림 둘 이상 위에 글이 얹혀 있으면 그림 채우기 칸의 1×N 표(원본 한/글 문서의 꼴 — 시험 문서 '프로그램 n' 띠 1×3)
  const bandUsed = new Set(), bandSkip = new Set();
  {
    // [hwpx-cowork] 2026-12-18 시험 문서 14쪽 '프로그램 2' 띠(정답 1×3 표 높이 2550): 한/글은 그림 채우기를 칸보다 크게 그리고 칸으로 오린다(그림 2608 · 오림 2553 HU) —
    //   띠의 크기는 오린 자리(보이는 그림)로 잡는다(예전: 그림 상자로 잡아 띠가 61 HU 높고 칸 글이 36 HU 내려갔다)
    const vis = im => im.clip ? { x0: Math.max(im.box.x0, im.clip.x0), y0: Math.max(im.box.y0, im.clip.y0), x1: Math.min(im.box.x1, im.clip.x1), y1: Math.min(im.box.y1, im.clip.y1) } : im.box;
    const ims = page.images.filter(im => im.bin && vis(im).x1 - vis(im).x0 >= 300 && vis(im).y1 - vis(im).y0 >= 300).map(im => ({ im, box: vis(im) })).sort((a, b) => a.box.x0 - b.box.x0);   // 왼쪽부터 — 띠의 첫 그림부터 잇는다(위 끝은 소수 차이로 갈린다)
    for (const a of ims) {
      if (bandUsed.has(a.im)) continue;
      const chain = [a];
      for (;;) {
        const last = chain.at(-1).box;
        const nx = ims.find(o => !chain.includes(o) && !bandUsed.has(o.im) && Math.abs(o.box.y0 - last.y0) <= 150 && Math.abs(o.box.y1 - last.y1) <= 150 && Math.abs(o.box.x0 - last.x1) <= 150);
        if (!nx) break;
        chain.push(nx);
      }
      if (chain.length < 2) continue;
      const box = { x0: chain[0].box.x0, x1: chain.at(-1).box.x1, y0: Math.min(...chain.map(o => o.box.y0)), y1: Math.max(...chain.map(o => o.box.y1)) };
      const on = segs.filter(t => !takenSeg.has(t) && inside(box, t.cx, t.cy, 0));
      if (!on.length || on.some(t => t.x0 < box.x0 - 100 || t.x1 > box.x1 + 100)) continue;
      // 그 자리의 다른 것(도형·다른 그림)이 있으면 띠가 아니다 — 같은 그림을 겹쳐 그린 것(오림 넓은 같은 그림)만 띠에 넣는다
      const dup = page.images.filter(o => !chain.some(c => c.im === o) && o.hash && chain.some(c => c.im.hash === o.hash) && o.box.y0 >= box.y0 - 150 && o.box.y0 <= box.y1);
      const blocker = floats.find(f => ['rect', 'line', 'art', 'polygon', 'ellipse'].includes(f.kind) && Math.min(f.x0, f.x1) < box.x1 - 100 && Math.max(f.x0, f.x1) > box.x0 + 100 && Math.min(f.y0, f.y1) < box.y1 - 100 && Math.max(f.y0, f.y1) > box.y0 + 100);
      if (blocker) { for (const o of chain) bandUsed.add(o.im); for (const o of chain) bandSkip.add(o.im); continue; }
      const xs = [box.x0, ...chain.slice(1).map((o, k) => Math.round((chain[k].box.x1 + o.box.x0) / 2)), box.x1].map(Math.round), ys = [Math.round(box.y0), Math.round(box.y1)];
      const none = { l: null, r: null, t: null, b: null };
      const cells = chain.map((o, k) => ({ r: 0, c: k, rs: 1, cs: 1, x0: xs[k], x1: xs[k + 1], y0: ys[0], y1: ys[1], fill: null, borders: none, image: o.im.bin.bin, imageBmp: o.im.bin.bmp,
        texts: on.filter(t => t.cx >= xs[k] && t.cx < xs[k + 1]) }));
      for (const t of on) takenSeg.add(t);
      for (const o of [...chain.map(c => c.im), ...dup]) bandUsed.add(o);
      tables.push({ x0: xs[0], x1: xs.at(-1), y0: ys[0], y1: ys[1], xs, ys, cells, band: true });
    }
  }
  for (const im of page.images) if (!bandUsed.has(im) || bandSkip.has(im)) floats.push({ kind: 'image', ...im.box, z: im.z, image: im });
  // 점선 틀은 그림 덩이·차트에 섞지 않고 사각형 개체 하나로
  for (const f of frames) {
    if (f.pieces) for (const q of f.pieces) floats.push({ kind: 'line', h: q.h, x0: q.x0, y0: q.y0, x1: q.x1, y1: q.y1, color: f.color, lw: f.lw, dash: f.dash, z: f.z, frame: true });
    else floats.push({ kind: 'rect', x0: f.x0, y0: f.y0, x1: f.x1, y1: f.y1, fill: null, stroke: f.color, lw: f.lw, dash: f.dash, z: f.z, frame: true });
  }
  // 3) 도식(그림 덩이) 위의 글 = 글상자(본문 흐름에 넣지 않는다). 차트 꼴은 글까지 그림 한 장으로.
  // z = 그 글의 PDF 그리기 차례(가장 이른 글자) — 앞뒤 겹침을 PDF 와 같게 한다
  const textBoxOf = t => { const one = lineOf(t.l, [t.s]); return { kind: 'textbox', x0: t.x0, y0: topOf(one), x1: t.x1, y1: topOf(one) + Math.round(one.size * 1.2), z: charZ(t.s), line: one }; };
  const charts = [];
  for (const f of figures) {
    const over = segs.filter(t => !takenSeg.has(t) && inside(f, t.cx, t.cy, 100));
    if (!over.length) continue;
    for (const t of over) takenSeg.add(t);
    // 차트 꼴 = 짧은 눈금·값·범례 글이 얹힌 도형 덩이
    const lens = over.map(t => [...t.s.text.replace(/\s/g, '')].length).sort((a, b) => a - b);
    if (over.length >= 2 && lens[lens.length >> 1] <= 10 && lens.at(-1) <= 40) {
      const tb = over.map(textBoxOf);
      charts.push({ x0: Math.min(f.x0, ...tb.map(o => o.x0)), y0: Math.min(f.y0, ...tb.map(o => o.y0)), x1: Math.max(f.x1, ...tb.map(o => o.x1)), y1: Math.max(f.y1, ...tb.map(o => o.y1)), ds: [...f.ds], members: [...f.members], over: [...over] });
    } else floats.push(...over.map(textBoxOf));
  }
  // 한 차트가 여러 덩이(꺾은선·축·범례)로 갈려 있으면 합친다: 상자가 겹치거나, 세로 틈이 25pt 이하이고 가로로 절반 넘게 겹칠 때
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let i = 0; i < charts.length; i++) for (let j = i + 1; j < charts.length; j++) {
      const a = charts[i], c = charts[j];
      const ox = Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0), gy = Math.max(a.y0, c.y0) - Math.min(a.y1, c.y1);
      if (ox < 0.5 * Math.min(a.x1 - a.x0, c.x1 - c.x0) || gy > 2500) continue;
      charts[i] = { x0: Math.min(a.x0, c.x0), y0: Math.min(a.y0, c.y0), x1: Math.max(a.x1, c.x1), y1: Math.max(a.y1, c.y1), ds: [...a.ds, ...c.ds], members: [...a.members, ...c.members], over: [...a.over, ...c.over] };
      charts.splice(j, 1); merged = true; break outer;
    }
  }
  for (const c of charts) {
    // 차트에 딸린 조각을 모은다: 상자 안이거나, 세로로 25pt 안에 있고 가로로 절반 넘게 겹치는 도형(다른 꺾은선·축·눈금·범례 표시),
    // 상자 안의 글, 상자 바로 위아래(15pt 안)의 짧은 글 여러 조각이 나란한 줄(축 이름 줄·범례 줄). 더 붙는 것이 없을 때까지 되풀이한다.
    const short = t => [...t.s.text.replace(/\s/g, '')].length <= 12;
    for (let grown = true; grown;) {
      grown = false;
      for (const o of floats) {
        if (!['line', 'rect', 'ellipse', 'polygon', 'art'].includes(o.kind) || c.members.includes(o) || o.text || o.frame) continue;
        const ox0 = Math.min(o.x0, o.x1), ox1 = Math.max(o.x0, o.x1), oy0 = Math.min(o.y0, o.y1), oy1 = Math.max(o.y0, o.y1);
        const within = ox0 >= c.x0 - 300 && ox1 <= c.x1 + 300 && oy0 >= c.y0 - 300 && oy1 <= c.y1 + 300;
        const lap = Math.min(ox1, c.x1) - Math.max(ox0, c.x0), gap = Math.max(oy0 - c.y1, c.y0 - oy1);
        const near = lap >= 0.5 * Math.min(ox1 - ox0, c.x1 - c.x0) && lap >= 0 && gap <= 2500 && oy1 - oy0 <= 3 * Math.max(3000, c.y1 - c.y0);
        if (!within && !near) continue;
        c.members.push(o);
        if (o.kind === 'art') c.ds.push(...o.items); else c.ds.push(o);
        c.x0 = Math.min(c.x0, ox0); c.x1 = Math.max(c.x1, ox1); c.y0 = Math.min(c.y0, oy0); c.y1 = Math.max(c.y1, oy1);
        grown = true;
      }
      for (const t of segs) {
        if (takenSeg.has(t)) continue;
        const tb = textBoxOf(t);
        const row = t.l.segs.length >= 2 && segs.filter(u => u.l === t.l).every(short);
        const gap = Math.max(tb.y0 - c.y1, c.y0 - tb.y1);
        // 상자 바로 위아래의 값 표시(숫자·단위뿐인 짧은 글 — 맨 위 점·막대의 값)도 차트의 글이다
        const value = /^[\d.,%+\-~△▲▽▼]+[가-힣a-zA-Z%]{0,3}$/.test(t.s.text.replace(/\s/g, '')) && short(t);
        if (!(inside(c, t.cx, t.cy, 0) || ((row || value) && t.cx >= c.x0 - 300 && t.cx <= c.x1 + 300 && gap <= 1500))) continue;
        takenSeg.add(t); c.over.push(t);
        c.x0 = Math.min(c.x0, tb.x0); c.x1 = Math.max(c.x1, tb.x1); c.y0 = Math.min(c.y0, tb.y0); c.y1 = Math.max(c.y1, tb.y1);
        grown = true;
      }
    }
    for (const m of c.members) { const k = floats.indexOf(m); if (k >= 0) floats.splice(k, 1); }
    const tb = c.over.map(textBoxOf);
    floats.push({ kind: 'chart', x0: Math.min(c.x0, ...tb.map(o => o.x0)), y0: Math.min(c.y0, ...tb.map(o => o.y0)), x1: Math.max(c.x1, ...tb.map(o => o.x1)), y1: Math.max(c.y1, ...tb.map(o => o.y1)),
      z: Math.min(...c.ds.map(d => d.z ?? 0)), items: c.ds, chars: c.over.flatMap(t => t.s.chars), fallback: [...c.members, ...tb] });
  }
  // 4) 돌린 글 = 글맵시
  for (const r of page.rot) floats.push({ kind: 'textart', x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1, z: 9500, rot: r });
  // 5) 본문에 남는 글 줄(표·글상자로 간 조각을 뺀 것)
  const rest = [];
  for (const l of lines) {
    const keep = l.segs.filter(s => !segs.some(t => t.s === s && takenSeg.has(t)));
    if (!keep.length) continue;
    rest.push(keep.length === l.segs.length ? l : lineOf(l, keep));
  }
  // 칸 안 글 → 문단. 글 조각이 칸 경계를 넘을 수 있으므로(좁은 틈으로 나란한 칸) 글자마다 제 칸에 넣고 칸 안에서 줄을 다시 짓는다.
  // [hwpx-cowork] 2026-12-18 고침 cell-HU: 한/글 PDF(글자 x·y 가 600dpi 장치 칸 12 HU 에 찍힌 쪽)면 칸 안 문단도 HU 창으로 잰다 —
  //   글 x = 버림12(칸 x + 칸 안 왼쪽 여백 + 문단 왼쪽(+들여)) 이라 칸 x 에서 잰 거리 d 의 참값은 [d, d+12) (그리기 되돌림 오차 ±3 HU 를 더 둔다).
  //   칸 안 여백은 한/글 값(510 = 1.8mm 기본 · 141 = 0.5mm)에서 고른다: 글 시작 창에 그 값이 들면 문단 왼쪽 0(정답지 표 칸 2410 칸 510 · 768 칸 141).
  const onGrid = v => Math.abs(v / 12 - Math.round(v / 12)) < 0.02;
  const cellGrid = lines.length >= 10 && lines.filter(l => onGrid(l.y) && onGrid(l.x0)).length >= 0.9 * lines.length;
  for (const g of tables) {
    const at = (x, y) => g.cells.find(c => x >= c.x0 - 1 && x < c.x1 + 1 && y >= c.y0 - 1 && y < c.y1 + 1);
    const bucket = new Map();
    for (const cell of g.cells) for (const t of cell.texts) for (const ch of t.s.chars) {
      const home = at(ch.x + ch.w / 2, ch.y - 0.35 * ch.size) || cell;
      if (!bucket.has(home)) bucket.set(home, []);
      bucket.get(home).push(ch);
    }
    // [hwpx-cowork] 2026-12-18 고침 cell-col: 한/글 PDF 표의 열 경계를 HU 로 되찾는다 — 그린 선에서 되돌린 칸 x 는 한/글 칸 x 보다 6~18 HU 왼쪽(열마다 다름).
    //   왼쪽에 붙은 칸 글의 시작 t = 버림12(칸 x + 안 여백(510·283·141·0)) 이므로 칸 x 참값은 [t − 여백, t − 여백 + 12). 열 경계마다 그 창의 가운데(t − 여백 + 6)를 쓴다
    //   (왼쪽 붙은 글은 다시 찍어도 t, 가운데·오른쪽 맞춤 글은 칸 가운데·끝이 참값과 6 HU 안). 경계를 옮기면 그 경계에 닿는 칸의 x·폭이 함께 바뀐다(행끼리 폭 합 그대로).
    const cellLines = new Map();
    const linesOf = cell => { if (!cellLines.has(cell)) cellLines.set(cell, bucket.has(cell) ? buildLines(bucket.get(cell), { cell }) : []), drawnDots(cellLines.get(cell), page); return cellLines.get(cell); };
    //   표 전체가 칸 가운데에서 같은 만큼 비킨 가운데 맞춤 표(아래 midOff)는 가운데 줄 제약을 쓰지 않는다(그 비킴이 문단 왼쪽으로 잡힌다 — 정답지 331)
    const offAll = [];
    if (cellGrid) for (const cell of g.cells) for (const t of cell.texts) offAll.push((t.s.x0 + t.s.x1) / 2 - (cell.x0 + cell.x1) / 2);
    const shifted = offAll.some(o => { const near = offAll.filter(v => Math.abs(v - o) <= 18); const mean = near.reduce((a, b) => a + b, 0) / near.length; return near.length >= 3 && near.length >= 0.3 * offAll.length && Math.abs(mean) > 30; });
    if (cellGrid && g.xs?.length > 1) {
      // 제약: 왼쪽 붙은 줄 — 버림12(경계 + 여백) = 글 시작 / 가운데 맞춤 줄(여백 510 양쪽) — 버림12((왼 경계 + 오른 경계)/2 − 줄 폭/2) = 글 시작.
      //   경계마다 [그린 자리 − 6, + 30] 안에서 맞는 제약이 가장 많은 값들의 가운데를 고른다(두 번 돌려 이웃 경계와 맞춘다)
      const sides = [510, 283, 141, 0], F12 = v => Math.floor(v / 12) * 12, cons = g.xs.map(() => []);
      const idxOf = x => g.xs.findIndex(v => Math.abs(v - x) < 1);
      for (const cell of g.cells) {
        const cl = linesOf(cell);
        if (!cl.length) continue;
        const a = idxOf(cell.x0), b = idxOf(cell.x1);
        if (a < 0 || b < 0) continue;
        const t = Math.min(...cl.map(l => l.x0)), free = t - cell.x0;
        const side = sides.find(v => v <= free + 6);
        if (side != null && free - side <= 30 && (cell.x1 - cell.x0) >= side + 300) { cons[a].push({ ok: xv => F12(xv[a] + side) === t, v: t - side + 6 }); continue; }
        if (!shifted) for (const l of cl) {
          const W = l.x1 - l.x0;
          if (l.x0 - cell.x0 < 100 || cell.x1 - l.x1 < 100 || Math.abs((l.x0 + l.x1) / 2 - (cell.x0 + cell.x1) / 2) > 30) continue;
          const c = { ok: xv => F12((xv[a] + xv[b]) / 2 - W / 2) === l.x0 };
          cons[a].push(c); cons[b].push(c);
        }
      }
      const xv = [...g.xs];
      for (let pass = 0; pass < 3; pass++) for (let k = 0; k < xv.length; k++) {
        if (!cons[k].length) continue;
        let best = -1, run = [];
        for (let v = Math.ceil(g.xs[k]) - 6; v <= g.xs[k] + 30; v++) {
          const keep = xv[k]; xv[k] = v;
          const sc = cons[k].filter(c => c.ok(xv)).length;
          xv[k] = keep;
          if (sc > best) { best = sc; run = [v]; } else if (sc === best) run.push(v);
        }
        const base = cons[k].filter(c => c.ok(xv)).length;
        if (best > 0 && best > base) xv[k] = run[Math.floor(run.length / 2)];
        else if (best > 0 && best === base && run.includes(xv[k]) && pass === 0) xv[k] = run[Math.floor(run.length / 2)];
      }
      //   비킨 가운데 맞춤 표는 경계마다 왼쪽 붙은 글 가운데 가장 왼쪽 것의 창 가운데(들여 쓴 글이 경계를 끌지 않게 — 정답지 문단 왼쪽 331 이 그대로 나온다)
      if (shifted) for (let k = 0; k < xv.length; k++) { const vs = cons[k].filter(c => c.v != null).map(c => c.v); const nv = vs.length ? Math.min(...vs) : g.xs[k]; xv[k] = nv - g.xs[k] >= -6 && nv - g.xs[k] <= 30 ? nv : g.xs[k]; }
      //   비킨 표: 그 경계에서 잰 비킴의 두 배(정수)를 문단 왼쪽 L 로 정하고, 가운데 줄 제약 버림12((왼 + 오른)/2 + L/2 − 줄 폭/2) = 글 시작 으로 경계를 다시 맞춘다(L 은 아래 midOff 로 그대로 쓴다)
      if (shifted) {
        const ofs = [];
        for (const cell of g.cells) { const a = idxOf(cell.x0), b = idxOf(cell.x1); if (a < 0 || b < 0) continue; for (const t of cell.texts) ofs.push((t.s.x0 + t.s.x1) / 2 - (xv[a] + xv[b]) / 2); }
        let near = [];
        for (const o of ofs) { const nn = ofs.filter(v => Math.abs(v - o) <= 18); if (nn.length > near.length) near = nn; }
        const L = Math.round(2 * near.reduce((s, v) => s + v, 0) / near.length);
        for (const cell of g.cells) {
          const a = idxOf(cell.x0), b = idxOf(cell.x1);
          if (a < 0 || b < 0) continue;
          for (const l of linesOf(cell)) {
            const W = l.x1 - l.x0;
            if (l.x0 - cell.x0 < 100 || cell.x1 - l.x1 < 100 || Math.abs((l.x0 + l.x1) / 2 - (cell.x0 + cell.x1) / 2 - L / 2) > 18) continue;
            const c = { ok: x => F12((x[a] + x[b]) / 2 + L / 2 - W / 2) === l.x0 };
            cons[a].push(c); cons[b].push(c);
          }
        }
        for (let pass = 0; pass < 3; pass++) for (let k = 0; k < xv.length; k++) {
          if (!cons[k].length) continue;
          const base = cons[k].filter(c => c.ok(xv)).length;
          let best = -1, run = [];
          for (let v = Math.ceil(g.xs[k]) - 6; v <= g.xs[k] + 30; v++) { const keep = xv[k]; xv[k] = v; const sc = cons[k].filter(c => c.ok(xv)).length; xv[k] = keep; if (sc > best) { best = sc; run = [v]; } else if (sc === best) run.push(v); }
          if (best > base) xv[k] = run.includes(xv[k]) ? xv[k] : run[Math.floor(run.length / 2)];
        }
        g.midL = L;
      }
      const xs = xv;
      if (xs.every((v, k) => !k || v > xs[k - 1] + 100) && xs.some((v, k) => v !== g.xs[k])) {
        const old = g.xs;
        for (const cell of g.cells) {
          const a = old.findIndex(v => Math.abs(v - cell.x0) < 1), b = old.findIndex(v => Math.abs(v - cell.x1) < 1);
          if (a >= 0) cell.x0 = xs[a];
          if (b >= 0) cell.x1 = xs[b];
        }
        g.xs = xs; g.x0 = xs[0]; g.x1 = xs.at(-1);
      }
    }
    // [hwpx-cowork] 2026-12-18 고침 cell-HU: 표 전체의 가운데 맞춤 글이 칸 가운데에서 같은 만큼 비켜 있으면(정답지: 문단 왼쪽 331 인 가운데 맞춤 표 — 줄 가운데 = 칸 가운데 + 165.5)
    //   그 비킴(줄 가운데 − 칸 가운데, 장치 칸 둘 안에서 가장 많이 겹치는 값의 평균)을 표의 가운데 자리로 쓴다. 3 줄 넘게, 칸 안 줄의 30% 넘게 같을 때만.
    let midOff = 0;
    if (cellGrid) {
      const offs = [];
      for (const cell of g.cells) for (const t of cell.texts) offs.push((t.s.x0 + t.s.x1) / 2 - (cell.x0 + cell.x1) / 2);
      let best = [];
      for (const o of offs) { const near = offs.filter(v => Math.abs(v - o) <= 18); if (near.length > best.length) best = near; }
      const mean = best.length ? best.reduce((a, b) => a + b, 0) / best.length : 0;
      if (best.length >= 3 && best.length >= 0.3 * offs.length && Math.abs(mean) > 30) midOff = mean;
      if (midOff && g.midL != null) midOff = g.midL / 2;   // cell-col: 경계를 맞출 때 정한 문단 왼쪽
    }
    for (const cell of g.cells) {
      const cl = linesOf(cell);
      cell.lines = cl;
      // 칸 안 왼쪽·오른쪽 여백 = 한/글 기본 1.8mm(510), 글이 그보다 가까우면 그 거리(양쪽 같은 값 — 가운데 맞춤 글이 치우치지 않게). 글 자리는 그대로다.
      const free = cl.length ? Math.min(...cl.map(l => l.x0)) - cell.x0 : 0, freeR = cl.length ? cell.x1 - Math.max(...cl.map(l => l.x1)) : 0;
      // 글 오른쪽 끝까지 찬 뒤 다음 줄로 접힌 줄들(글머리 + 글도 한 줄 글이다)
      const solid = l => l.segs.length === 1 || (l.segs.length === 2 && [...l.segs[0].text.trim()].length <= 3), edgeR = cell.x1 - freeR;
      const wrapped = cl.slice(0, -1).filter((l, i) => edgeR - l.x1 <= 60 && solid(l) && solid(cl[i + 1]) && cl[i + 1].y - l.y < 2.4 * l.size && cl[i + 1].x0 - l.x0 < 3 * l.size && l.x1 - l.x0 > 12 * l.size);
      const m = Math.min(510, Math.floor(free) - 10, Math.floor(freeR) - 400);   // 오른쪽은 4pt 남긴다(대체 글꼴 폭이 조금 넓어도 줄이 다시 꺾이지 않게)
      // 칸 왼쪽 가까이(여백 + 1pt 안)에서 시작하는 글의 칸에만 여백을 둔다(가운데쯤 놓인 숫자 칸은 그대로) — 한/글 2022 실측(시험 문서 46쪽 비율 칸): 좁은 칸에서 칸 여백과 문단 왼쪽 여백을 함께 주면 문단 여백을 버리고 그려 글이 왼쪽으로 붙었다
      cell.side = m >= 100 && free - m <= 100 ? m : 0;
      if (cellGrid) {
        // 글 시작 창 [free − 3, free + 15) 에 한/글 여백 값이 들면 그 값(문단 왼쪽 0). 안 들면 창보다 작은 가장 큰 값(문단 왼쪽 = 나머지).
        //   오른쪽: 글 끝이 여백 안으로 12 HU 넘게 들어간 칸만 그만큼 줄인다(원본 폭 그대로 — 예전의 4pt 여유는 칸 안 문단 왼쪽을 0 → 516 처럼 틀리게 했다)
        const cand = [510, 283, 141, 0];
        //   칸 x(그린 선에서 되돌린 자리)는 참값과 ±12 HU 쯤 어긋난다(실측 44184 ↔ 글 44700 = 칸 + 510 + 6) — 창을 [free − 20, free + 15) 로 둔다
        cell.side = !cl.length ? 510 : cand.find(v => v >= free - 20 && v < free + 15) ?? cand.find(v => v < free) ?? 0;
        //   [hwpx-cowork] 2026-12-29 접힌 줄이 그 끝에 맞으면 0.45pt 까지는 여백 값 그대로다(양쪽 맞춤 줄의 끝은 글자 폭 반올림만큼 여백을 넘는다 — 시험 문서 13~15쪽: 490 을 283 으로 보아 줄마다 한 자씩 더 들어갔다)
        if (cl.length && freeR + (wrapped.length ? 45 : 15) < cell.side) cell.side = Math.max(0, cand.find(v => v <= freeR + 15) ?? 0);
        cell.hwpGrid = true;
      }
      // 칸 왼쪽에 붙은 글(여백 창 안)이 있으면 그 글 시작을 문단 왼쪽 0 으로 잰다(칸 x 의 어긋남이 문단 왼쪽 0 → 10 으로 새지 않게)
      const ox = cellGrid && cl.length && cell.side >= free - 20 && cell.side < free + 15 ? cell.x0 + free : cell.x0 + cell.side;
      //   칸 왼쪽 여백(쓰는 값) = 그 글 시작까지(칸 x 가 참값과 어긋난 만큼을 여백이 맡는다 — 510 그대로면 다시 찍을 때 글이 12 HU 왼쪽으로: 줄 시작 x 같음 3117 → 2406)
      //   [hwpx-cowork] 2026-12-18 고침 cell-col: 열 경계를 되찾은 칸은 글 시작이 칸 x + 여백 − [0, 12) — 한/글이 버림으로 찍으므로 여백 값 그대로 둔다
      if (cellGrid && cl.length) cell.sideL = cell.side - free >= 0 && cell.side - free < 12 ? cell.side : ox - cell.x0;
      // [hwpx-cowork] 2026-12-29 글 상자의 오른쪽 여백: 접힌 줄들이 칸 끝보다 3pt 넘게 안쪽에서 끝나고, 그 자리가 왼쪽 들임과 같거나(1pt) 두 줄 넘게 같은 곳이면 그곳이 글 오른쪽 끝이다.
      //   예전엔 칸 끝(− 510)까지를 글 폭으로 보아 양쪽 맞춤을 놓치고, 대체 글꼴에서 줄이 상자 밖으로 퍼졌다(설문지 1·5쪽: 왼쪽·오른쪽 28.3·14.1pt)
      if (cl.length > 1 && process.env.PDF2_BOX_RIGHT !== '0') {
        const room = freeR, near = wrapped;
        if (near.length && room > cell.side + 300 && (Math.abs(room - free) <= 100 || near.length >= 2)) { const left = cell.sideL ?? cell.side; cell.side = Math.floor(room); cell.sideL = left; }
      }
      cell.paras = paragraphs(cl, ox, cell.x1 - cell.side, { grid: cellGrid, cell: cellGrid, hangul: page.hancom, cx0: cell.x0, cx1: cell.x1, midOff });
      // 통계표의 숫자: 오른쪽 끝에 더 가까운 한 줄은 오른쪽 맞춤 — 한/글은 좁은 칸에서 큰 왼쪽 여백을 따르지 않아 숫자가 왼쪽에 붙는다
      if (g.stat) for (const p of cell.paras) {
        const l = p.lines[0], a = l.x0 - cell.x0, b = cell.x1 - l.x1;
        if (p.lines.length === 1 && p.align === 'LEFT' && a > b + 100) { p.align = 'RIGHT'; p.left = 0; p.indent = 0; p.rightGap = Math.max(0, Math.round(b - cell.side)); }
      }
    }
  }
  // [hwpx-cowork] 2026-12-30 칸 테두리로 나타낼 수 없는 짧은 선(grid.js)은 선 개체로 — 차트·그림 띠를 가리는 판단에 끼지 않게 맨 나중에(먼저 넣으면 차트 한 장이 낱 개체로 흩어졌다). 차트로 구운 표의 것은 그림에 들어 있다
  for (const t of tables) for (const q of t.parts || []) { const x = (q.x0 + q.x1) / 2, y = (q.y0 + q.y1) / 2; if (!floats.some(f => f.kind === 'chart' && x > f.x0 && x < f.x1 && y > f.y0 && y < f.y1)) floats.push({ kind: 'line', ...q, onTable: true }); }
  return { tables, lines: rest, floats };
}
