// [hwpx-cowork] PDF → HWPX 새 엔진 2단계: 글자 → 줄.
// PDF 에는 '빈칸'이 없을 수 있다(글자를 하나씩 놓거나 낱말마다 자리를 옮긴다). 빈칸은 글자 사이 간격으로 판정한다:
//   글자 사이 간격의 흔한 값(= 자간) 보다 글자 크기의 0.12배 넘게 벌어지면 낱말 사이다.
// 줄 = 같은 기준선의 글자들. 위·아래 첨자는 본줄에 붙인다. 줄 안의 큰 틈(1.2em 넘음)은 조각(seg) 경계로 남긴다
// (탭·표 칸·나란한 단의 근거 — 해석은 다음 단계).

const DOT = /^[·ㆍ・‧]$/u, tightDot = process.env.PDF2_TIGHT_DOT !== '0';
const LEADER = /^[·.‥…∙‧・⋯]$/u;
const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
// 자간 표본용 가운데값(짝수 개면 가운데 둘의 평균 — 표본 둘에서 튄 값 하나가 고르는 일을 막는다)
const median2 = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
// 글자 크기는 0.5pt(50 HU) 걸음으로 — PDF 는 크기를 9.96 처럼 근사해 적는다(사용자 원칙: 0.5 단위)
export const snapSize = hu => Math.max(50, Math.round(hu / 50) * 50);
// [hwpx-cowork] 2026-12-18 AB 글자 크기 0.1pt: 0.1pt 크기를 쓰는 한/글 PDF(index.js fineSize)면 글자의 Tf 칸 후보에서 고른 c.hsz(참 HU), 아니면 예전대로 0.5pt 칸.
//   relsz 로 한글 크기를 받은 라틴(lookSize)은 그 값. 크기 후보가 둘인 run(r.szc)은 solveLooks 가 글자 자리로 고른다.
const sizeOf = c => c.hsz != null ? (c.lookSize ?? c.hsz) : snapSize(c.lookSize ?? c.size);
const niceSize = v => (v % 100 === 0 ? 0 : v % 50 === 0 ? 1 : 2);
// [hwpx-cowork] 2026-12-18 relsz: 문서 전체에서 배운 라틴 상대 크기·글자 위치 — (글꼴|한글 크기) → {rel|off: 표 수}. pdfToHwpx 가 문서마다 새로 연다(relDoc.reset),
//   run 은 그때의 표(map)를 쥔다(relMap) — 줄에 근거가 모자란 run(10pt 표 칸, 영문 2자 미만 줄)은 내보낼 때(index.js cpOf) 다수 값을 쓴다
export const relDoc = {
  cur: new Map(),
  reset() { this.cur = new Map(); return this.cur; },
  vote(key, rel, off) { const m = this.cur; for (const kk of [key, '*']) { if (!m.has(kk)) m.set(kk, new Map()); const v = m.get(kk), k = rel + '|' + off; v.set(k, (v.get(k) || 0) + 1); } },   // '*' = 문서 전체(동점 가르기)
};
// 줄 후보(K 라틴 상대 크기, O 글자 위치 — null = 근거 없음)와 맞는 값 가운데 문서 표가 가장 많은 것. 표가 없거나 맞는 것이 없으면 100/0(줄이 100 을 못 받으면 줄 후보 하나일 때 그 값)
export const relLookup = (map, key, K, O) => {
  // 줄에 라틴 글자가 없으면(K = null) 라틴 상대 크기는 PDF 에 흔적이 없다 — 100 그대로(정답 '■ …' 굵게 = 100, 같은 글꼴 12pt 다른 줄은 98)
  if (!K) return null;
  const v = map && key ? map.get(key) : null;
  let best = null;
  if (v) for (const [kk, n] of v) {
    const [rel, off] = kk.split('|').map(Number);
    if ((K && !K.includes(rel)) || (O && !O.includes(off))) continue;
    const g = n + (map.get('*')?.get(kk) || 0) / 1e4;   // 같은 글꼴·크기 표가 같으면 문서 전체 표가 많은 값(10pt 근거 한 줄: dy −24 → −3·−2 동점 → 12pt 줄들의 −3)
    if (!best || g > best.n) best = { rel, off, n: g };
  }
  if (best) return best;
  if (K && !K.includes(100) && K.length === 1) return { rel: K[0], off: O && O.length === 1 ? O[0] : O ? O[O.length >> 1] : 0 };
  return null;
};

/** 글자 방향 갈래: 0 = 가로, 90/180/270 = 돌린 글(시계 방향 도), null = 그 밖의 각도 */
export function angleOf(dir) {
  const a = Math.atan2(dir[1], dir[0]) * 180 / Math.PI;      // y 아래로: 시계 방향이 +
  for (const t of [0, 90, 180, -90, -180]) if (Math.abs(a - t) < 2) return ((t % 360) + 360) % 360;
  return null;
}

// 글자 모양 열쇠(같은 열쇠 = 같은 run)
const lookKey = c => `${c.font}|${sizeOf(c)}|${c.szc && c.lookSize == null ? c.szc.join('/') : ''}|${c.color}|${c.bold}|${Math.round(c.hscale)}|${c.script || 0}${c.italic ? '|i' : ''}${c.ul || c.sh || c.shd ? `|${c.ul || ''}|${c.sh || ''}|${c.shd || ''}` : ''}`;

/**
 * 가로 글자들 → 줄 목록. 줄: { x0, x1, y(기준선), size(가장 큰 본문 글자 크기), chars[], segs[] }
 * seg: { x0, x1, text, runs:[{text, font, size, color, bold, hscale, script, x0, x1}], gap(앞 조각과의 틈) }
 */
/** 두 글자 사이에 빈칸 글자가 있었나(굵게 겹쳐 찍은 글자는 둘 중 어느 쪽이 남아도 같게) */
const after = (c, p) => !!c?.spcPrev && !!p && (c.spcPrev === p || c.spcPrev.twin === p || c.spcPrev === p.twin);
// [hwpx-cowork] 2026-12-30 한 칸의 글줄들(rows = 줄마다 글자 — 빈칸 글자 없이, 위에서 아래로)에서 양쪽 맞춤으로 벌어진 빈칸 뒤의 글자들. 빈칸 하나가 0.8em 넘게 벌어지면 탭이나 숨은 열로 보아
//   한 칸이 둘로 갈리고 글 차례가 바뀌었다('산책로  운영기준 / 수립 가능' → '산책로 / 수립 가능' + '운영기준' — 시험 문서 44·146쪽). 벌어진 것이 줄 맞춤 때문이라는 증거가 모두 있을 때만:
//   틈마다 빈칸 글자가 꼭 하나이고 고르다 · 줄 끝이 칸 글의 오른쪽 끝이다 · 다음 줄이 왼쪽 끝에서 이어진다 · 늘어난 만큼의 자리에 다음 줄 첫 낱말이 들어가지 않는다 · 숫자 줄이 아니고 위아래 줄과 낱말 자리가 맞지 않는다(열)
//   칸(box)을 알면 줄 끝이 칸 안쪽 여백까지 닿아야 한다. 벌어진 줄 가운데 하나라도 줄 맞춤으로 설명되지 않으면(문단 마지막 줄은 벌어지지 않는다) 가운데·오른쪽 맞춤 열일 수 있으므로 그 칸은 모두 예전대로 둔다.
//   OCR 로 읽은 글자는 빈칸이 몇 개인지 모르므로 보지 않는다
export function stretchedAfter(rows, box = null) {
  const out = new Set(); if (rows.length < 2 || rows.some(r => !r.length || r[0].ocr)) return out;
  const x1 = r => Math.max(...r.map(c => c.x + c.w)), left = Math.min(...rows.map(r => r[0].x)), right = Math.max(...rows.map(x1));
  const heads = r => r.filter((c, i) => i && after(c, r[i - 1])), gapOf = (r, c) => { const p = r[r.indexOf(c) - 1]; return c.x - p.x - p.w; };
  const open = r => { const z = Math.max(...r.map(c => c.size)); return r.some((c, i) => i && c.x - r[i - 1].x - r[i - 1].w > 0.8 * z); }, need = new Set(rows.filter(open)); if (!need.size || need.has(rows.at(-1))) return out;
  for (let k = 0; k + 1 < rows.length; k++) {
    const r = rows[k], n = rows[k + 1], size = Math.max(...r.map(c => c.size)), hs = heads(r); if (!hs.length || !need.has(r)) continue;
    if (box && box.x1 - x1(r) > Math.max(0.6 * size, left - box.x0 + 0.3 * size)) continue;
    const gs = hs.map(c => gapOf(r, c)), max = Math.max(...gs); if (max <= 0.8 * size || max > 2 * size || Math.min(...gs) < 0.75 * max || hs.some(c => c.spcMany)) continue;
    if (r.some((c, i) => i && !hs.includes(c) && c.x - r[i - 1].x - r[i - 1].w > 0.5 * size)) continue;                    // 빈칸 글자가 없는 넓은 틈 = 탭
    if (x1(r) < right - 0.15 * size || r[0].x > left + 2 * size || n[0].x > left + 0.3 * size || n[0].x > r[0].x + 0.3 * size) continue;
    if (Math.abs(n[0].size - r[0].size) > 0.05 * size || n[0].y - r.at(-1).y > 2.5 * size) continue;
    const words = [[]]; for (const c of r) { if (hs.includes(c)) words.push([]); words.at(-1).push(c.c); } if (words.filter(w => /^[\d.,()%+\-–−~:/]+$/.test(w.join(''))).length * 2 >= words.length) continue;
    const e = n.findIndex((c, i) => i && after(c, n[i - 1])), next = (e < 0 ? n : n.slice(0, e)), room = next.at(-1).x + next.at(-1).w - next[0].x + 0.3 * size; if (gs.reduce((a, g) => a + g - 0.3 * size, 0) >= room) continue;
    if ([rows[k - 1], n].some(o => o && heads(o).some(c => gapOf(o, c) > 0.35 * size && hs.some(h => Math.abs(h.x - c.x) < 0.2 * size)))) continue;
    for (const c of hs) out.add(c);
    need.delete(r);
  }
  if (need.size) out.clear();
  return out;
}
export function buildLines(chars, { splitGap = 0.8, ownSize = false, cell = false } = {}) {
  const items = chars.filter(c => c.size >= 150).sort((a, b) => a.y - b.y || a.x - b.x);
  // 1) 기준선 묶음
  const rows = [];
  for (const c of items) {
    const row = rows.at(-1);
    if (row && Math.abs(c.y - row.y) <= Math.max(20, 0.12 * Math.min(c.size, row.size))) {
      row.chars.push(c);
      if (!c.space && c.size > row.size) { row.size = c.size; row.y = c.y; }
    } else rows.push({ y: c.y, size: c.size, chars: [c] });
  }
  // [hwpx-cowork] 2026-12-30 가운뎃점은 좁은 글자라 앞뒤가 0.08~0.1em 떠 있다 — 자간을 좁힌 줄에서 그 틈이 0.12em 을 넘어 '학과·전공' 이 '학과 ·전공' 이 됐다. 이 글을 빈칸 글자로 띄어 쓴 PDF 라면(빈칸이 글자의 4% 넘음)
  //   가운뎃점 앞뒤에 빈칸 글자가 없을 때는 0.2em 까지 빈칸으로 보지 않는다. 표 칸은 빈칸 글자를 뺀 채 다시 짓으므로 처음 읽을 때 글자에 적어 둔다(c.tightTo = 앞 글자). 끄기: PDF2_TIGHT_DOT=0
  if (tightDot && items.some(c => DOT.test(c.c))) {
    const sp = items.reduce((n, c) => n + (c.space ? 1 : 0), 0);
    if (sp >= 3 && sp > 0.04 * items.length) for (const r of rows) {
      if (!r.chars.some(c => DOT.test(c.c))) continue;
      const cs = [...r.chars].sort((a, b) => a.x - b.x);
      // 앞뒤 모두 글자에 붙은 점만 — 줄 머리의 글머리 점('· 상품 구입')과 한쪽을 띄어 쓴 점은 예전대로
      const near = (a, b) => !a.space && !b.space && b.x - a.x - a.w <= 0.25 * Math.max(a.size, b.size);
      for (let i = 1; i + 1 < cs.length; i++) if (DOT.test(cs[i].c) && !DOT.test(cs[i - 1].c) && near(cs[i - 1], cs[i]) && near(cs[i], cs[i + 1])) { cs[i].tightTo = cs[i - 1]; cs[i + 1].tightTo = cs[i]; }
    }
  }
  for (const r of rows) {
    const ink = r.chars.filter(c => !c.space);
    r.size = ink.length ? Math.max(...ink.map(c => c.size)) : r.size;
    r.x0 = Math.min(...r.chars.map(c => c.x)); r.x1 = Math.max(...r.chars.map(c => c.x + c.w));
  }
  // 2) 첨자: 작은 글자 묶음이 큰 줄에 바로 붙어 있으면 그 줄에 넣는다
  const used = new Set();
  for (const small of rows) {
    if (small.chars.filter(c => !c.space).length > 8) continue;                 // 첨자는 짧다(큰 숫자 옆의 작은 글 줄은 첨자가 아니다)
    const cands = rows.filter(big => big !== small && !used.has(big) && small.size <= big.size * 0.8 &&
      small.y > big.y - big.size * 0.75 && small.y < big.y + big.size * 0.35 &&
      small.x0 <= big.x1 + big.size * 0.6 && small.x1 >= big.x0 - big.size * 0.6);
    if (!cands.length) continue;
    // 가로로 실제로 맞닿은 글자가 있어야 한다
    const first = small.chars.reduce((a, c) => (c.x < a.x ? c : a));
    // [hwpx-cowork] 2026-12-30 ownSize(PPTX 의 디자인 쪽): 맞닿은 그 글자보다도 작아야 첨자다 — 같은 높이 멀리에 큰 숫자가 있으면 줄 크기가 커져, 말풍선의 윗줄이 아랫줄의 위첨자로 섞였다(인포그래픽 '소비자불만 / 및 피해 경험률')
    const big = cands.find(b => b.chars.some(c => !c.space && (!ownSize || small.size <= 0.85 * c.size) && Math.abs(c.x + c.w - first.x) < b.size * 0.25));
    if (!big) continue;
    // 첨자는 옆에 붙는다 — 큰 글자들과 가로로 겹쳐 놓인 작은 줄은 위·아래의 다른 줄이다('WITH YOU' 밑의 'WHEN' — 포스터)
    if (ownSize) { const w = small.x1 - small.x0, lap = big.chars.filter(c => !c.space && !c.script).reduce((n, c) => n + Math.max(0, Math.min(c.x + c.w, small.x1) - Math.max(c.x, small.x0)), 0); if (lap > 0.3 * w) continue; }
    const script = small.y < big.y - big.size * 0.15 ? 1 : small.y > big.y + big.size * 0.05 ? 2 : 0;
    if (!script) continue;
    for (const c of small.chars) { c.script = script; big.chars.push(c); }
    used.add(small);
  }
  // 2b) 앞 기호: 작은 기호 한 글자 줄이 큰 줄의 바로 왼쪽(틈 1.5em 안)에 있고 세로로 그 줄 글자 상자 안이면 그 줄에 넣는다 —
  //     글머리표가 된다(한/글은 글머리표 글자 모양을 따로 줄 수 있다: 크기·색·굵기 실측). 기준선은 큰 줄의 것(한/글 글머리표는 문단 기준선).
  const LEAD_MARK = /^[•◦▪▫■□●○◆◇▶▷►▸‣∙❍❏▣◈✓✔]$/u;
  // [hwpx-cowork] 2026-12-17 기호 글꼴(Wingdings 등) 글자는 유니코드 표가 없어 글자 코드가 다른 글자로 읽힌다(Wingdings 0xA1 ○ → '¡',
  //   0x9F → 'Ÿ', 0x6E ■ → 'n' — 시험 문서). 기호 글꼴의 한 글자도 앞 기호 후보로 본다(자리 조건은 같다). 따로 문단이 되면 본문이 원본보다 한 줄씩 길어진다.
  const DINGBAT_FONT = /wingdings|webdings|dingbats|^symbol|[+]symbol/i;
  for (const small of rows) {
    if (used.has(small)) continue;
    const ink = small.chars.filter(c => !c.space && c.c.trim());
    if (ink.length !== 1 || !(LEAD_MARK.test(ink[0].c) || DINGBAT_FONT.test(ink[0].font || ''))) continue;
    const m = ink[0], mx1 = m.x + m.w;
    const big = rows.find(b => b !== small && !used.has(b) && m.size <= b.size * 0.8 &&
      m.y <= b.y + 0.15 * b.size && m.y - m.size >= b.y - b.size &&            // 기호 글자 상자가 큰 줄 글자 상자(기준선 위 1em) 안
      b.chars.some(c => !c.space && c.x >= mx1 - 20 && c.x - mx1 <= 1.5 * b.size) &&
      !b.chars.some(c => !c.space && c.x + c.w <= m.x + 10));                   // 기호가 그 줄의 맨 앞
    if (!big) continue;
    for (const c of small.chars) big.chars.push(c);
    big.x0 = Math.min(big.x0, small.x0);
    used.add(small);
  }
  const lines = []; let wide = null;
  // 빈칸으로 벌어진 줄이 글이 아니라 표의 열인가(위 evenGap)
  const wordsOf = row => row.words ??= (() => { const w = []; let p = null; for (const c of row.chars) { if (c.space) { p = null; continue; } if (!p || c.x - p.x1 > 0.4 * c.size) w.push(p = { x0: c.x, x1: c.x + c.w, t: c.c }); else { p.x1 = Math.max(p.x1, c.x + c.w); p.t += c.c; } } return w; })();
  const columnar = (row, gap) => {
    const w = wordsOf(row), e = 0.2 * row.size; if (gap > 1.5 * row.size || w.filter(q => /^[\d.,()%+\-–−~:/]+$/.test(q.t)).length * 2 >= w.length) return true;
    return rows.some(o => o !== row && !used.has(o) && o.chars.length && Math.abs(o.y - row.y) > 0.5 * row.size && Math.abs(o.y - row.y) < 5 * row.size && (() => {
      const u = wordsOf(o), hit = f => w.filter(q => u.some(z => Math.abs(f(z) - f(q)) < e)).length; return u.length >= 3 && Math.max(hit(q => q.x0), hit(q => q.x1), hit(q => (q.x0 + q.x1) / 2)) >= Math.max(3, 0.5 * w.length); })());
  };
  // 3) 자간(낱말 안 글자 사이의 흔한 간격): 줄마다, 표본이 적으면 같은 글꼴·크기의 쪽 전체 값
  const intra = cs => {
    const gaps = [];
    for (let i = 1; i < cs.length; i++) {
      const p = cs[i - 1], c = cs[i];
      if (p.space || c.space || p.font !== c.font) continue;
      const g = (c.x - (p.x + p.w)) / Math.max(p.size, 1);
      if (g < 0.13 && g > -0.2) gaps.push(g);            // 낱말 사이(0.14em 넘음)는 뺀다
    }
    return gaps;
  };
  const pool = new Map();
  for (const row of rows) {
    if (used.has(row)) continue;
    row.chars.sort((a, b) => a.x - b.x || a.z - b.z);
    row.gaps = intra(row.chars);
    const key = row.chars[0].font + '|' + snapSize(row.size);
    if (!pool.has(key)) pool.set(key, []);
    pool.get(key).push(...row.gaps);
  }
  for (const row of rows) {
    if (used.has(row)) continue;
    const cs = row.chars;
    const shared = pool.get(cs[0].font + '|' + snapSize(row.size)) || [];
    let track = row.gaps.length >= 6 ? median(row.gaps) : shared.length >= 6 ? median(shared) : 0;
    track = Math.max(-0.12, Math.min(0.12, track));
    // 자간 비(글자 폭 비례 — 한/글 실측: 진행 = 원래 진행 × (1 + 자간)) — 글자마다: (다음 글자 자리 − 이 글자 자리) / 이 글자 원래 진행 − 1.
    // c.w 는 장평까지 곱한 원래 진행이다(scene.js). 아주 좁은 글자(0.15em 아래)는 자리 반올림(한/글 PDF 0.12pt 격자) 탓에 흔들려 재지 않는다.
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i]; c.sp = undefined;
      const cw = c.lw ?? c.w;   // 한/글 PDF 알려진 글꼴: 한/글의 진행 폭(index.js — 굵은 글꼴 W 표가 아니라)
      if (c.space || !(cw > 0.15 * c.size)) continue;
      let j = i + 1;
      while (j < cs.length && !cs[j].space && cs[j].c === c.c && Math.abs(cs[j].x - c.x) < c.size * 0.08) j++;   // 겹쳐 찍은 굵게
      const n = cs[j];
      if (!n || n.x <= c.x) continue;
      if (after(n, c) && !n.space) { if (c.spAt != null) c.sp = c.spAt; continue; }   // [hwpx-cowork] 2026-12-18 고침 AF-빈칸: 다시 짓는 칸 줄 — 사이에 빈칸 글자가 있던 자리는 자간 표본이 아니다
      const r = (n.x - c.x) / cw - 1;
      if (r > -0.5 && r < 0.5) { c.sp = r; if (n.space) c.spAt = r; }   // spAt: 빈칸 글자까지 잰 값 — 빈칸 없이 다시 짓는 칸 줄이 쓴다
    }
    // 줄의 흔한 자간: 글꼴마다(표본 셋 넘게) — 차례의 채움 점(·)은 빼고(점이 많아 줄 값을 끌고 간다: 시험 문서 4쪽 -25% → 글자마다 가짜 빈칸)
    const spPool = new Map(), allSp = [];
    cs.forEach((c, i) => { if (c.sp === undefined || cs[i + 1]?.space || after(cs[i + 1], c) || LEADER.test(c.c)) return; allSp.push(c.sp); if (!spPool.has(c.font)) spPool.set(c.font, []); spPool.get(c.font).push(c.sp); });
    // [hwpx-cowork] 2026-12-30 빈칸 글자가 없는 줄에서 낱말이 한두 자씩이면('1기 패널 2차 연도') 낱말 사이 틈이 표본의 절반이라 가운데값이 틈 쪽으로 쏠려 빈칸이 모두 사라졌다 — 한글 줄의 자간이 두 무리로 뚜렷이
    //   갈리면(가장 큰 빈 데가 0.12 넘고 좁은 무리가 셋·35% 이상) 좁은 무리를 자간으로 본다
    const bare = !cs.some(c => c.space || c.spcPrev) && cs.filter(c => /[가-힣]/.test(c.c)).length >= 0.5 * cs.length;
    const usual = v => { if (!bare || v.length < 5) return median2(v); const s = [...v].sort((a, b) => a - b); let at = -1, big = 0.12; for (let i = 0; i + 1 < s.length; i++) if (s[i + 1] - s[i] > big) { big = s[i + 1] - s[i]; at = i; } return at + 1 >= Math.max(3, 0.35 * s.length) ? median2(s.slice(0, at + 1)) : median2(v); };
    const rowSp = allSp.length >= 3 ? usual(allSp) : 0;
    const fontSp = new Map([...spPool].filter(([, v]) => v.length >= 3).map(([k, v]) => [k, usual(v)]));
    const usualSp = c => fontSp.get(c.font) ?? rowSp;
    // [hwpx-cowork] 2026-12-30 글자끼리 실제로 떨어져 있지 않으면(앞 글자의 원래 폭 안에서 다음 글자가 시작) 자간이 덜 좁은 것일 뿐 빈칸이 아니다 — 자간이 −5%·−16% 로 갈린 줄에서 '선발인원' 이 '선 발인원' 이 됐다
    // 빈칸 글자가 없는 PDF 에서 낱말 사이(흔한 자간보다 0.12em 넘게 벌어짐)로 본 자리의 앞 글자는 자간 표본이 아니다
    for (let i = 0; i + 1 < cs.length; i++) {
      const c = cs[i], n = cs[i + 1];
      const cw = c.lw ?? c.w;
      if (c.sp !== undefined && !n.space && !after(n, c) && n.x - (c.x + cw) - usualSp(c) * cw > (n.tightTo === c ? 0.2 : 0.12) * Math.max(c.size, n.size) && n.x > c.x + cw) c.sp = undefined;
    }
    // [hwpx-cowork] 2026-12-29 자리를 거친 칸으로 반올림한 PDF(브라우저 인쇄 — 같은 줄의 글자가 1.000·0.909em 으로 번갈아 찍힘)는 가운데값이 한쪽으로 쏠려 줄이 5% 길어지고 낱말마다 자간이 갈렸다.
    //   폭이 같은 이웃 글자끼리 넷에 하나 넘게 5% 이상 튀면 그 줄·글꼴의 자간은 잰 폭의 합으로 하나만 둔다(한/글 PDF 의 아는 글꼴 — lw 가 있는 글자 — 는 자리가 정확해 빼 둔다). 낱말 사이 틈을 뺀 뒤에 센다. 폭이 다른 글자끼리는 보지 않는다 —
    //   PowerPoint 의 자간은 pt 로 고정이라 좁은 글자에서 비가 크다. 크기도 이 PDF 는 반올림돼 있으므로(13 → 12.8pt) 우리가 쓸 크기(0.5pt 칸)로 환산한다
    for (const f of new Set(cs.map(c => c.font))) {
      const q = cs.filter(c => c.font === f && c.sp !== undefined && c.lw == null && !LEADER.test(c.c) && Math.abs(c.sp) < 0.25); if (q.length < 10) continue;
      let near = 0, jump = 0; for (let i = 1; i < q.length; i++) if (cs.indexOf(q[i]) - cs.indexOf(q[i - 1]) === 1 && Math.abs(q[i].w - q[i - 1].w) < 0.01 * q[i].size) { near++; if (Math.abs(q[i].sp - q[i - 1].sp) > 0.05) jump++; }
      if (near < 8 || jump < 0.25 * near) continue;
      const B = q.reduce((a, c) => a + c.w, 0), t = q.reduce((a, c) => a + c.w * c.sp, 0) / B, z = q[0].size; for (const c of q) c.sp = (1 + t) * z / snapSize(z) - 1;
      fontSp.set(f, (1 + t) * z / snapSize(z) - 1);
    }
    // 빈칸 폭 표(useFontSpace): 빈칸 글자의 진행을 '글자 크기 절반'(한/글 기본 빈칸)과 '글꼴 빈칸 폭' 두 꼴과 견준다(두 꼴이 0.06em 넘게 다를 때만,
    // 양쪽 맞춤으로 늘어난 빈칸은 빼고)
    const spaceVotes = [0, 0];
    for (let i = 1; i + 1 < cs.length; i++) {
      const c = cs[i], n = cs[i + 1];
      if (!c.space || n.space || !(c.w > 0) || n.x <= c.x) continue;
      const s = cs[i - 1].sp ?? rowSp, adv = n.x - c.x;
      const half = 0.5 * c.size * (c.hscale || 100) / 100 * (1 + s), own = c.w * (1 + s);
      if (Math.abs(half - own) < 0.06 * c.size || adv > 1.1 * Math.max(half, own)) continue;
      spaceVotes[Math.abs(adv - half) <= Math.abs(adv - own) ? 0 : 1]++;
    }
    // [hwpx-cowork] 2026-12-18 Y-char: 라틴 상대 크기·글자 위치(원본 charPr relSz/offset latin). 한/글은 한 글자 모양 안에서 라틴 칸 글자(빈칸 포함)를
    //   기준 크기 × 상대 크기로 찍는다(시험 문서 12쪽 한 줄: 한글 12pt, 라틴·빈칸 11.76pt = 98%, 정답 relSz latin 98 offset latin −3).
    //   같은 글꼴의 한글 글자와 라틴 글자 크기가 줄 안에서 한결같이 다르면 크기 = 한글 크기, 라틴 상대 크기 = 비, 위치 = 기준선 차이 / 크기. run 은 나누지 않는다.
    {
      const by = new Map();
      for (const c of cs) {
        if (c.script) continue;
        const cls = /[\uac00-\ud7a3\u3131-\u318e]/.test(c.c) ? 'h' : (c.space || /^[\x21-\x7e\u00b7\u2018-\u201f]$/.test(c.c)) ? 'l' : null;   // '·'(U+00B7)도 한/글 라틴 칸
        if (!cls) continue;
        if (!by.has(c.font)) by.set(c.font, { h: [], l: [] });
        by.get(c.font)[cls].push(c);
      }
      for (const [font, { h, l }] of by) {
        // [hwpx-cowork] 2026-12-18 relsz: HU 먼저. 한/글 PDF 는 글자 크기·자리를 12 HU 칸에 반올림해 적는다(10pt = 996, 10pt×98% = 980 → 984, 12pt×98% = 1176, 11pt = 1104).
        //   한글 참 크기 Ht = 0.5pt 칸 값(잰 값과 6 HU 안), 라틴 상대 크기 후보 k = 칸 반올림이 잰 라틴 크기와 맞는 정수 %(|Ht·k/100 − L| ≤ 6),
        //   글자 위치 후보 o = |o·Ht/100 − dy| < 12 인 정수 %(기준선도 12 HU 칸). 한 줄로 못 정하는 값(10pt −3% 는 dy −24 또는 −36)은 문서 전체 표로 고른다
        //   (relDoc: 근거 줄이 후보마다 한 표). 내보낼 때(index.js cpOf) 줄 후보와 맞는 것 가운데 표가 가장 많은 값. 라틴 크기가 한글과 같은 칸이면 100 이 후보에 든다(= 모순 검사).
        //   99% 처럼 칸 반올림으로 한글 크기와 같아지는 값(10pt×99% = 990 → 996)은 PDF 로 알 수 없다 — 100 으로 둔다.
        const ln = l.filter(c => !c.space);
        if (!h.length) {
          // 라틴만 있는 줄(표 칸에서 접힌 영문 줄 '(An intellectual …)'): 크기 칸 값 Ht = snapSize(L) 에서 상대 크기 후보만 — 100 이 아니면 문서 값(같은 글꼴·크기)을 쓴다
          if (ln.length < 2) continue;
          const L = median2(ln.map(c => c.size)), Ht = snapSize(L);
          if (ln.some(c => Math.abs(c.size - L) > 6)) continue;
          const K = [];
          for (let k = 80; k <= 100; k++) if (Math.abs(Ht * k / 100 - L) < 6) K.push(k);
          if (!K.length || K.includes(100)) continue;
          for (const c of cs) if (c.font === font && !c.script) { c.relKey = font + '|' + Ht; c.relK = K; c.relO = null; c.lookSize = Ht; }
          continue;
        }
        const H = median2(h.map(c => c.size));
        if (h.some(c => Math.abs(c.size - H) > 6)) continue;
        const Ht = h[0].hsz != null && h.every(c => c.hsz === h[0].hsz) ? h[0].hsz : Math.abs(snapSize(H) - H) <= 6 ? snapSize(H) : H;   // AB: 0.1pt 문서는 Tf 칸 크기
        const fcs = cs.filter(c => c.font === font && !c.script);
        const dkey = font + '|' + Ht;
        let K = null, O = null;
        if (ln.length) {
          const L = median2(ln.map(c => c.size));
          if (ln.some(c => Math.abs(c.size - L) > 6) || L > H + 6 || L < 0.8 * Ht - 6) continue;   // 크기가 갈린 라틴(다른 글자 모양) — 손대지 않는다
          K = [];
          for (let k = 80; k <= 100; k++) if (Math.abs(Ht * k / 100 - L) < 6) K.push(k);   // 반 칸(6)은 반올림이 위로 — 10pt×99% = 990 → 996
          const ly = ln.filter(c => c.y != null).map(c => c.y), hy = h.filter(c => c.y != null).map(c => c.y);
          if (ly.length && hy.length) {
            const dy = median2(ly) - median2(hy);   // y 아래로: 라틴이 위면 음수 = 한/글 글자 위치 음수(정답 −3)
            if (Math.abs(dy) > 0.1 * Ht + 12) continue;
            O = [];
            for (let o = -10; o <= 10; o++) if (Math.abs(o * Ht / 100 - dy) < 12) O.push(o);
          }
          if (!K.length || (O && !O.length)) continue;
          // 근거 줄: 한글 3자 넘게·라틴 2자 넘게, 라틴이 한글 사이(대조 문서 장 표지 'III …' 15pt ↔ 머리말 'AI…' 10pt 가 한 줄로 잡힌 것 막기), 100 이 후보가 아님
          const hx0 = Math.min(...h.map(c => c.x)), hx1 = Math.max(...h.map(c => c.x));
          if (h.length >= 3 && ln.length >= 2 && !K.includes(100) && ln.filter(c => c.x > hx0 && c.x < hx1).length * 2 >= ln.length)
            for (const k of K) for (const o of (O || [0])) relDoc.vote(dkey, k, o);
        }
        for (const c of fcs) { c.relKey = dkey; c.relK = K; c.relO = O; }
        if (K && !K.includes(100)) for (const c of l) c.lookSize = Ht;   // 라틴·빈칸은 한글 크기의 run(라틴 칸 크기 = 크기 × 상대 크기)
      }
    }
    // 4) 조각·빈칸
    let seg = null;
    const segs = [];
    // [hwpx-cowork] 2026-12-30 양쪽 맞춤으로 빈칸이 모두 넓게 늘어난 줄은 탭으로 벌린 줄이 아니다: 빈칸이 넷 넘고 고르면(가장 좁은 것이 가운데값의 0.75 배 넘음) 가운데값의 1.3 배까지는 가르지 않는다.
    //   숫자표의 열도 고르게 벌어져 있다(만족도 표 열다섯 칸이 한 칸이 됐다) — 틈이 1.5em 넘거나, 낱말 절반이 숫자이거나, 낱말의 시작·끝이 위아래 줄과 절반 넘게 맞으면(열) 예전대로 가른다
    let evenGap = 0; { const v = []; for (let i = 1; i + 1 < cs.length; i++) if (cs[i].space && !cs[i - 1].space && !cs[i + 1].space) v.push(cs[i + 1].x - cs[i - 1].x - cs[i - 1].w); if (v.length >= 4) { const m = median(v); if (m > 0 && Math.min(...v) > 0.75 * m && !(m > splitGap * row.size && columnar(row, m))) evenGap = 1.3 * m; } }
    let prev = null, pendingSpace = false, leaderNext = false, pendN = 0, pendX = 0, pendW = 0; if (cell && !wide) wide = stretchedAfter(rows.filter(r => !used.has(r) && r.chars.length).map(r => r.chars.filter(c => !c.space)), cell.x1 != null ? cell : null);
    for (let ci = 0; ci < cs.length; ci++) {
      const c = cs[ci];
      if (c.space) { if (prev) { if (!pendingSpace) { pendN = 0; pendX = c.x; pendW = 0; } pendingSpace = true; pendN++; pendW += c.w || 0; } continue; }
      // 채움선: 같은 점 글자가 6개 넘게 이어지면 글이 아니라 탭의 채움 모양이다(차례의 '제목 ······ 12') — 점은 버리고 뒤 조각에 표시한다
      if (LEADER.test(c.c)) {
        let j = ci, n = 0;
        while (j < cs.length && (cs[j].space || LEADER.test(cs[j].c))) { if (!cs[j].space) n++; j++; }
        // 뒤에 글(쪽 번호)이 없는 채움점은 탭 채움으로 나타낼 끝이 없다 — 점 글자 그대로 둔다(시험 문서 4쪽 '[별첨 1] … ·····')
        if (n >= 6 && j < cs.length) { leaderNext = true; ci = j - 1; pendingSpace = false; continue; }
      }
      if (prev && c.x < prev.x + prev.w * 0.3 && c.c === prev.c && Math.abs(c.x - prev.x) < prev.size * 0.08) { c.twin = prev; if (prev.spcPrev && !c.spcPrev) c.spcPrev = prev.spcPrev; continue; }   // 겹쳐 찍은 굵게(같은 글자 두 번)
      const gap = prev ? c.x - (prev.x + prev.w) : 0;
      const em = prev ? Math.max(prev.size, c.size) : c.size;
      // [hwpx-cowork] 2026-12-29 빈칸 글자의 수와 폭: 이어 친 빈칸 둘·셋이 틈을 그대로 설명하면 조각을 가르지 않고 그 수만큼 둔다(예전: 하나로 줄거나 탭이 되어 줄이 짧아졌다). 빈칸이 '글자 크기 절반'인 줄에서
      //   0.25em 쯤인 빈칸 하나는 한/글의 고정폭 빈칸이다(U+2007 로 적어 두고 hwpx.js 가 <hp:fwSpace/> 로 쓴다 — '’25.3 → ’24.12' 의 화살표 옆). 보통 빈칸으로 두면 줄이 길어져 넘친다
      const adv = pendingSpace ? c.x - pendX : 0, hs = (c.hscale || 100) / 100, multi = pendingSpace && pendN >= 2 && pendN <= 3 && (Math.abs(adv - pendN * 0.5 * em * hs) < 0.2 * em || Math.abs(adv - pendW) < 0.2 * em);
      // [hwpx-cowork] 2026-12-30 빈칸 글자 앞에서 글 없이 건너뛴 자리(조판 프로그램 의 '여기까지 들여쓰기' 등)는 빈칸 몇 칸만큼이다 — 빼먹으면 뒤 글이 그만큼 왼쪽에 찍혀 '표 1' 배지가 제목 첫 글자를 덮었다. 0.4em 넘게 건너뛴 때만. 끄기: PDF2_SKIP_GAP=0
      const skip = multi && prev && process.env.PDF2_SKIP_GAP !== '0' ? pendX - prev.x - prev.w : 0, more = skip > 0.4 * em && pendW > 0 ? Math.min(6, Math.round(skip / (pendW / pendN))) : 0;
      const gapText = multi ? ' '.repeat(pendN + more) : pendingSpace && pendN === 1 && spaceVotes[0] >= 2 && spaceVotes[0] > spaceVotes[1] && adv > 0.17 * em * hs && adv < 0.3 * em * hs ? '\u2007' : ' ';
      if (!seg || (gap > Math.max(splitGap * em, pendingSpace && pendN === 1 ? evenGap : 0) && !multi && !wide?.has(c)) || leaderNext) {
        seg = { x0: c.x, x1: c.x + c.w, parts: [], gap: seg ? gap : 0, ...(leaderNext && seg ? { leader: 'DASH' } : {}) };   // 채움 = DASH: 한/글 2022 실측(probe/mk-L.mjs) DASH 는 '·' 글자 줄, DOT 은 2.4pt 줄표로 인쇄
        segs.push(seg);
        leaderNext = false;
      } else if (pendingSpace || after(c, prev) || (!(c.told && prev.told && c.tob === prev.tob) && gap - usualSp(prev) * prev.w > (c.told && prev.told && /^[.,)\]}!?:;%]$/.test(c.c) ? 0.45 : c.tightTo === prev ? 0.2 : 0.12) * em && gap > 0)) seg.parts.push({ space: true, t: gapText });   // 흔한 자간은 글자 폭 비례(라틴 가짜 빈칸 막기)
      // told: 글 층에서 낱말째 되살린 조각(tagtext.js) — 글을 정확히 알므로 그 안의 틈은 빈칸이 아니다('3.3.' 이 '3 . 3 .' 이 됐다)
      // [hwpx-cowork] 2026-12-18 고침 AF-빈칸: 빈칸 글자가 있던 자리를 글자에 적어 둔다(c.spcPrev = 앞 글자). 표 칸 안 줄은 빈칸 글자 없이 글자만으로 다시 짓는데
      //   (page.js — 칸마다 줄 다시 짓기), 그때 틈만으로 빈칸을 다시 가리면 자간이 고르지 않은 줄('(2쪽 중 2쪽)' — 자간 −9%·+45%)에서 빈칸이 빠졌다.
      if (pendingSpace && prev) { c.spcPrev = prev; if (pendN > 1) c.spcMany = pendN; }
      seg.parts.push(c);
      seg.x1 = Math.max(seg.x1, c.x + c.w);
      prev = c; pendingSpace = false;
    }
    if (!segs.length) continue;
    for (const s of segs) {
      // 낱말(빈칸 사이)마다 자간 비 가운데값 → 이웃 낱말과 3% 넘게 다르면(그리고 그 낱말에 잰 글자가 둘 넘으면) 자간 묶음을 새로 연다.
      // 원본이 한 구절만 더 좁힌 문서(정답지: -10% 문단 안의 -22% 구절)를 그대로 옮긴다.
      const words = [[]];
      for (const p of s.parts) { if (p.space) { if (words.at(-1).length) words.push([]); } else words.at(-1).push(p); }
      let gid = 0, gsp = null; const spaced = cs.some(c => c.space || c.spcPrev), longSp = (ws, w) => { for (const q of ws.slice(ws.indexOf(w) + 1)) { const v = q.map(c => c.sp).filter(x => x !== undefined); if (v.length >= 3) return median2(v); } return null; };
      for (const c of s.parts) if (c.spOwn != null) c.spOwn = undefined;
      for (const w of words) {
        const v = w.map(c => c.sp).filter(x => x !== undefined);
        if (v.length >= 3) {
          // [hwpx-cowork] 2026-12-30 영문 낱말은 글자가 좁아 자리 반올림(0.1pt)만으로 비가 3% 넘게 흔들린다('are' +8%) — 자리가 정확한 한/글 PDF(lw)가 아니면 잰 폭의 합으로 재고 6% 넘게 다를 때만 가른다
          const loose = w.every(c => c.lw == null && /[\x21-\x7e]/.test(c.c)), q = loose ? w.filter(c => c.sp !== undefined) : null, B = q?.reduce((a, c) => a + c.w, 0), thr = loose ? 0.06 : 0.03;
          const m = loose && B > 0 ? q.reduce((a, c) => a + c.w * c.sp, 0) / B : median2(v);
          if (gsp != null && Math.abs(m - gsp) > thr) gid++;
          if (gsp == null || Math.abs(m - gsp) > thr) gsp = m;
        }
        // [hwpx-cowork] 2026-12-29 잰 글자가 한둘인 낱말(줄 머리 기호 '◦ '·'⇒ ', '및')도 넓은 글자에서 뚜렷이(6% 넘게) 다르면 제 자간을 갖는다 — 본문 −18% 를 물려받은 기호 탓에 뒤 글이 통째로 8pt 왼쪽에 찍혔다.
        //   첫 낱말은 뒤 첫 긴 낱말과 견준다. 빈칸 앞 글자의 표본도 쓴다(빈칸 글자가 있는 PDF 는 자리가 정확하다)
        else if (v.length && spaced && w.every(c => (c.lw ?? c.w) > 0.4 * c.size)) {
          const m = median2(v), ref = gsp ?? longSp(words, w);
          if (ref != null && Math.max(...v) - Math.min(...v) < 0.03 && Math.abs(m - ref) > 0.06 && Math.abs(m) <= 0.25) { for (const c of w) { c.spg = gid + 0.5; c.spOwn = m; } continue; }
        }
        for (const c of w) c.spg = gid;
      }
      s.runs = [];
      let run = null;
      for (const p of s.parts) {
        if (p.space) { if (run) run.text += p.t || ' '; continue; }
        const key = lookKey(p) + '|' + p.spg;
        if (!run || run.key !== key) {
          run = { key, text: '', font: p.font, fontId: p.fontId, size: sizeOf(p), ...(p.szc && p.lookSize == null ? { szc: p.szc } : {}), ...(p.relKey ? { relKey: p.relKey, relMap: relDoc.cur, relK: p.relK, relO: p.relO } : {}), color: p.color, bold: p.bold, ...(p.italic ? { italic: 1 } : {}), ...(p.ul ? { underline: p.ul } : {}), ...(p.sh ? { shade: p.sh } : {}), ...(p.shd ? { shadow: p.shd } : {}), hscale: Math.round(p.hscale), script: p.script || 0, x0: p.x, x1: p.x + p.w };
          s.runs.push(run);
        }
        (run.ci ||= []).push(run.text.length); (run.uc ||= []).push(p);   // [hwpx-cowork] 2026-12-18 고침 AF-밑줄: 글자와 run 글 안 자리(page.js 가 밑줄 끝에서 run 을 나눈다)
        run.text += p.c;
        run.x1 = p.x + p.w;
        (run.sps ||= []).push(p.sp);
        (run.cs ||= []).push(p);
      }
      for (const r of s.runs) {
        const v = (r.sps || []).filter(x => x !== undefined);
        r.sp = v.length >= 3 ? Math.round(median2(v) * 100) / 100 : r.cs?.[0]?.spOwn != null ? (r.own = 1, Math.round(r.cs[0].spOwn * 100) / 100) : null;   // 표본 셋 아래면 아래 줄 값으로
        delete r.sps;
      }
      // 잰 글자가 없는 run(한두 글자)은 같은 줄의 같은 모양 run 의 자간을 따른다
      // [hwpx-cowork] 2026-12-18 고침 W-indent: 채움 점(·)만 든 run 의 자간은 빌려 주지 않는다 — 차례 4쪽 '[별첨 1]'의 '['·'1] '이 점 run 의 −25% 를 받아
      //   글자가 0.75 배로 좁아지고 줄 시작이 2pt 밀렸다(점은 제 폭보다 촘촘히 찍혀 −25% 로 재인다)
      const leaderOnly = q => [...q.text].every(ch => LEADER.test(ch) || ch === ' ');
      for (const r of s.runs) if (r.sp == null) r.sp = s.runs.find(q => q.sp != null && q.font === r.font && q.size === r.size && !leaderOnly(q) && !q.own)?.sp ?? (Math.abs(rowSp) >= 0.01 ? Math.round(rowSp * 100) / 100 : 0);
      // [hwpx-cowork] 2026-12-30 굵은 영문: 한/글은 보통 폭과 굵은 폭의 가운데쯤으로 놓는다(Times New Roman 실측 n 500·556 → 519, r 333·444 → 377, h 500·556 → 520). 한/글이 아닌 PDF 는 굵은 폭 그대로라 제목이 5% 좁아졌다 — bw = 한/글 폭 ÷ 원본 폭(index.js)만큼 자간으로 되돌린다
      for (const r of s.runs) { const q = (r.uc || []).filter(c => c.w > 0), B = q.reduce((a, c) => a + c.w, 0), t = B ? q.reduce((a, c) => a + c.w * (c.bw || 1), 0) / B : 1; if (Math.abs(t - 1) > 0.012) r.sp = Math.round(((1 + r.sp) / t - 1) * 100) / 100; }
      s.text = s.runs.map(r => r.text).join('');
      s.chars = s.parts.filter(p => !p.space);
      delete s.parts;
    }
    const body = cs.filter(c => !c.space && !c.script);
    const size = body.length ? Math.max(...body.map(c => c.size)) : row.size;
    const lsize = body.length && body.some(c => c.hsz != null) ? Math.max(...body.map(c => c.hsz ?? snapSize(c.size))) : snapSize(size);   // AB
    // endSpace = 줄 끝에 빈칸 글자가 있었나(낱말 경계에서 꺾인 줄), spaces = 이 줄의 빈칸 글자 수(PDF 가 빈칸을 글자로 싣는가)
    // 줄 안 빈칸이 늘어나 있나(양쪽 맞춤): 빈칸 진행의 가운데값이 '절반 빈칸'·'글꼴 빈칸' 어느 쪽보다도 15% 넘게 넓으면
    const advs = [], spaceFit = [];
    for (let i = 1; i + 1 < cs.length; i++) if (cs[i].space && !cs[i + 1].space && cs[i + 1].x > cs[i].x) {
      const s = cs[i - 1].sp ?? rowSp, adv = cs[i + 1].x - cs[i].x;
      const half = 0.5 * cs[i].size * (cs[i].hscale || 100) / 100 * (1 + s), own = cs[i].w * (1 + s);
      advs.push(adv / Math.max(1, Math.max(half, own)));
      cs[i + 1].spcFit = [adv, half, own];
      spaceFit.push([adv, half, own]);   // 최소 공백(condense) 판정용 — 빈칸 폭 꼴(절반·글꼴)은 문서 전체로 정해진 뒤 고른다(index.js)
    }
    // [hwpx-cowork] 2026-12-29 빈칸 글자 없이 다시 짓는 칸 줄: 첫 읽기에서 글자에 적어 둔 빈칸 폭·줄 끝 빈칸을 되살린다(칸 안 문단도 자연 흐름으로 낼 수 있는지 셈하려고)
    let cellSpaces = 0; if (!cs.some(c => c.space)) for (let i = 1; i < cs.length; i++) if (after(cs[i], cs[i - 1])) { cellSpaces++; if (cs[i].spcFit) spaceFit.push(cs[i].spcFit); }
    for (let i = 0; i + 1 < cs.length; i++) if (!cs[i].space && cs[i + 1].space) { cs[i].spcNext = true; if (cs[i].twin) cs[i].twin.spcNext = true; }
    for (const c of cs) if (c.twin?.spcFit && !c.spcFit) c.spcFit = c.twin.spcFit;
    // 칸 줄도 되살린 빈칸 폭으로 '늘어난 줄'인지 안다
    if (cellSpaces) for (const [adv, half, own] of spaceFit) advs.push(adv / Math.max(1, Math.max(half, own)));
    const stretched = advs.length >= 2 && median(advs) > 1.15;
    fitChains(cs, segs, stretched);
    lines.push({ x0: segs[0].x0, x1: segs.at(-1).x1, y: row.y, size: lsize, track, sp: rowSp, segs, ...(evenGap / 1.3 > splitGap * lsize && segs.length === 1 ? { wide: 1 } : {}), ...(cellSpaces ? { cellSpaces } : {}), endSpace: pendingSpace || (!!cellSpaces && !!cs.at(-1).spcNext), spaces: cs.filter(c => c.space).length, spaceVotes, stretched, spaceFit });
    // [hwpx-cowork] 2026-12-18 고침 X-para: 줄 앞 빈칸 글자(한/글 PDF 는 빈칸도 글자로 찍는다 — 위 4) 에서 버림)를 기억한다. 영역 왼쪽 끝에서 시작하면
    //   원본은 빈칸을 친 문단(왼쪽 여백 0) — page.js paragraphs() 가 빈칸을 글로 되살린다(시험 문서 2쪽 '  ▸…' 다섯 문단)
    { let n = 0; while (n < cs.length && cs[n].space) n++; if (n && n < cs.length) lines.at(-1).lead = { n, x: cs[0].x, next: cs[n].x, font: cs[0].font, fontId: cs[0].fontId, size: cs[0].hsz ?? snapSize(cs[0].size), color: cs[0].color, bold: !!cs[0].bold, hscale: Math.round(cs[0].hscale || 100) }; }
  }
  solveLooks(lines);
  return lines.sort((a, b) => a.y - b.y || a.x0 - b.x0);
}

// [hwpx-cowork] 2026-12-18 X-char: 장평·자간을 run 마다 함께 푼다(한/글 PDF 의 알려진 글꼴 — c.lw = 한/글 진행 폭이 있을 때만).
// 근거(시험 문서 2쪽 = PDF 7쪽, 정답 HWPX 대조):
//  ① 한/글은 장평을 PDF 글자 행렬(Tz)에 정수 폭 비로 적는다 — Tz = round(A × 장평) / A (A = 글꼴 평균 폭 정수, 맑은 고딕 12pt A = 46):
//     장평 95·96 → 95.652(44/46), 97·98 → 97.826(45/46), 99·100·101 → 100(Tz 없음). 행렬 장평은 ±1.1% 안에서만 믿는다.
//     굵은 글꼴은 분자를 보통 글꼴 A 로 셈해 Tz 가 더 작다(맑은 고딕 굵게 99 → 46/49 = 93.88, 97 → 45/49 = 91.84) — 굵게는 위로 8% 까지 본다.
//  ② 글자 자리는 600dpi 장치 칸(12 HU)으로 반올림된다 — 낱말 안 글자 자리 차이(양쪽 맞춤 빈칸 제외)의 합이 '한/글 진행 폭 × 장평 × (1 + 자간)'과
//     ±12 HU(+글자당 0.3) 안에서 맞는 (장평, 자간) 정수 쌍만 남긴다. 진행 폭 = c.lw(보통 글꼴 표 — 굵게도 같은 폭, fix W).
//  ③ 남은 쌍이 여럿이면(장평 1% ↔ 자간 1% 맞바꿈) 줄의 '공통 자간'을 고른다: 그 자간으로 맞는 글자가 가장 많은 값 → 위·아래 이웃 줄(같은 크기)에서도 맞는 값
//     → 행렬 장평에 가까운 값. 줄의 본 글꼴 묶음(굵게 포함 같은 이름 갈래) run 은 공통 자간을 먼저, 다른 갈래 글꼴(한/글 대체 글꼴로 찍힌 ▸ 등)은 행렬 장평을 먼저 따른다.
//  ④ 이웃 run 과 (장평, 자간)이 같아지면 한 run 으로 합친다(±1 잡음으로 run 이 갈리지 않게).
const famOf = f => String(f || '').replace(/^[A-Z]{6}\+/, '').replace(/[-,]?(Bold|Italic|Oblique|Regular|Black|Heavy|Light|Medium|SemiBold|DemiBold|ExtraBold|Bd|It)+$/i, '').toLowerCase();
// [hwpx-cowork] 2026-12-18 AB: 글자 자리를 한/글 HU 로 — 한/글은 600dpi 장치 단위(12 HU)로 찍고, PDF 쪽 행렬이 그 단위를 c.dev HU 로 그린다
//   (시험 문서 0.120 → 12, 크기 시험지 가로 0.119935 → 11.994·세로 0.119869 → 11.987). 가로 잰 거리 × 12 / 가로 단위(c.devx) = 한/글 거리.
const devK = c => (c.dev > 11.8 && c.dev < 12.2 && c.devx > 11.8 && c.devx < 12.2 ? 12 / c.devx : 1);
// [hwpx-cowork] 2026-12-18 AB: 한/글은 글자 진행을 4 HU 로 버린 크기로 셈한다 — 진행 = 4⌊크기/4⌋ × 글자 폭(크기 시험지 10.0~30.0pt 5 글꼴: 한글·숫자 평균 오차 0.0 HU,
//   10.3pt 한글 1028·10.5pt 1048; 크기 그대로 재면 한글 7자에서 평균 −6 HU). 시험 문서 10.5pt 1048·11.5pt 1148 도 같은 규칙.
const q4 = v => 4 * Math.floor(v / 4);
// [hwpx-cowork] 2026-12-18 AC 한/글 글자 진행 정확식(1000문단 시험지 맑은 고딕 — 10.1~11.0pt × 장평 90~110 × 자간 −10~+10, 글자 객체 시작 자리로 잼):
//   b = 4⌊S/4⌋ × 글자 폭(em), 글자 g = 장평 100 이면 4 × 반올림(b/4), 아니면 4⌊b × 장평/100 / 4⌋, 진행 = g + 4 × 반올림(g × 자간/400)(.5 는 0 에서 먼 쪽).
//   한글·숫자 객체 1000/1000 줄, '(0123)ABC' 객체까지 923/1000 줄이 장치 단위로 정확히 맞음(나머지는 4~16 HU 차 — 영문 허용을 글자당 2 HU 넓힘).
const r4a = v => 4 * Math.sign(v) * Math.floor(Math.abs(v) / 4 + 0.5);
const hwpAdv = (b, r, s) => { b = Math.round(b * 1e4) / 1e4; const g = r === 100 ? r4a(b) : q4(Math.round(b * r * 1e4) / 1e6); return g + r4a(Math.round(g * s * 1e4) / 1e6); };   // 1200 이 1199.9999… 로 와 내림이 한 칸 덜 되던 것을 막는다
const isHan1 = (c, b, S4) => /[가-힣]/.test(c.c || '') && Math.abs(b - S4) < 0.5;
// [hwpx-cowork] 2026-12-18 AB 굵은 글자 자리: 한/글은 굵은 글꼴 글자(PDF 폭 = 굵은 파일 폭)를 보통 글꼴 진행 칸 가운데에 놓되, 글자 객체(Tm)의 첫 글자를 기준으로 민다 —
//   PDF x = 배치 x + (δ(글자) − δ(객체 첫 글자)) / 2, δ = 보통 진행(c.lw) − PDF 폭(c.w). 맑은 고딕 굵게 실측(10~30pt): '(0' 317.2·'3)' 538.5·')A' 308.6·'BC' 608.3·'C가' 610.0
//   (em/1000) = 이 식 316.9·538.6·308.6·608.4·610.2. 배치 x 로 되돌려 잰다(굵은 글꼴 이름·진하게 글자만).
const boldF = c => /bold|black|heavy/i.test(String(c.font)) || !!c.bold;
function fitChains(cs, segs, stretched = false) {
  const idx = new Map(cs.map((c, i) => [c, i]));
  const del = c => (c.lw != null && c.w > 0 && boldF(c) && /^[\x21-\x7e]$/.test(c.c) && Math.abs(c.lw - c.w) <= 0.08 * c.size ? c.lw - c.w : 0);   // 영문·숫자만(실측 범위), 폭 차 8% 안
  const tobFirst = new Map();
  for (const c of cs) if (c.tob != null && !tobFirst.has(c.tob)) tobFirst.set(c.tob, c);
  const shOf = c => { const f = c.tob != null ? tobFirst.get(c.tob) : null; return f && boldF(c) ? (del(c) - del(f)) / 2 : 0; };
  const asc = c => /^[\x21-\x7e]$/.test(c.c || '');
  // 고치는 쌍: 굵은 영문·숫자 → 같은 객체의 영문·숫자, 또는 → 새 객체의 첫 글자(밀림 0). 빈칸·한글로 가는 같은 객체 안 쌍은 그대로(실측 밖)
  const dOf = (c, n) => { let k = 0; if (boldF(c) && asc(c)) { if (n.tob === c.tob) { if (asc(n)) k = shOf(n) - shOf(c); } else if (tobFirst.get(n.tob) === n) k = -shOf(c); } return n.x - c.x - k; };
  const lead = [];
  for (const c of cs) { if (!c.space) break; lead.push(c); }
  let first = true;
  for (const s of segs) for (const r of s.runs) {
    const rcs = r.cs || [];
    delete r.cs;
    if (!rcs.length || rcs.some(c => c.lw == null && !c.space)) { first = false; continue; }
    const chains = [];
    let cur = null, last = null;
    if (first && lead.length && rcs[0] === cs[lead.length]) {
      // 줄 앞 빈칸(글머리 앞 들여 쓴 빈칸): 한/글 기본 빈칸 = 글자 크기 절반 × 장평 × (1 + 자간) — 맞지 않으면 아래에서 뺀다
      cur = { B: 0, D: 0, n: 0, lead: true, bs: [], nO: 0, ex: false };   // AC: 줄 앞 빈칸 사슬은 정확식 밖
      for (const c of lead) { const n = cs[idx.get(c) + 1]; if (!n || n.x <= c.x) { cur = null; break; } cur.B += 0.5 * c.size; cur.D += (n.x - c.x) * devK(c); cur.n++; }
      last = cur ? rcs[0] : null;
    }
    first = false;
    // [hwpx-cowork] 2026-12-18 고침 HU-solver(크기): 진행 폭은 한/글이 적은 글자 크기(HU — run 크기, 0.5pt 칸)로 셈한다. PDF 글꼴 행렬의 크기는
    //   반올림돼 조금 작다(시험 문서 표 10pt → 9.96pt = 996 HU). 그 크기로 재면 진행이 0.4% 짧게 예측돼 장평·자간이 0.4% 넓은 쌍(99/−9, 101/−11 …)으로
    //   풀렸다(정답 100/−10). 글자 크기 비 k = run 크기 / 행렬 크기(±2% 안)로 고친다.
    const kOf = c => { const k = r.size / (c.lookSize ?? c.size); return Math.abs(k - 1) < 0.02 ? k * q4(r.size) / r.size : 1; };   // AB: 4 HU 크기
    if (cur?.lead) cur.B *= kOf(lead[0]);
    // 잰 글자 쌍(글자 → 다음 글자 자리). 줄 끝 빈칸으로 가는 쌍(양쪽 맞춤 줄 끝은 자리가 밀린다)과 run 가운데값에서 24 HU 넘게 벗어난 쌍은 뺀다
    const pairs = [];
    for (const c of rcs) {
      if (c.sp === undefined || c.space) continue;
      let j = idx.get(c) + 1;
      while (j < cs.length && !cs[j].space && cs[j].c === c.c && Math.abs(cs[j].x - c.x) < c.size * 0.08) j++;
      let n = cs[j];
      if (n && !n.space && after(n, c)) { if (c.spAt == null) continue; n = { space: true, tob: null, x: c.x + (c.lw ?? c.w) * (1 + c.spAt) }; }   // 빈칸 없이 다시 지은 칸 줄: 다음 글자가 아니라 빈칸 자리까지
      else if (!n || (n.space && !cs.slice(j + 1).some(q => !q.space))) continue;
      const b = c.lw / ((c.hscale || 100) / 100) * kOf(c);
      pairs.push({ c, n, b, d: dOf(c, n) * devK(c) });
    }
    const km = median(pairs.map(q => q.d / q.b));
    // [hwpx-cowork] 2026-12-18 AC 글자 객체 사슬: 한/글 PDF 는 글자 객체(Tm) 시작만 배치 자리(장치 단위 반올림)이고, 객체 안 글자는 Tz 폭으로 찍고 TJ 보정을
    //   빼먹기도 한다(1000문단 시험지 104/−4: 한글 객체 안 1060 HU 간격, 객체 길이는 7 × 1008). 객체 첫 글자부터 다음 객체 첫 글자까지 이어진 쌍은 가운데 자리가
    //   어떻든 합이 정확하므로 한 사슬로 묶고 쌍 하나하나의 벗어남(24 HU)으로 빼지 않는다(합이 진행 비 km 의 3% 안일 때).
    const objUsed = new Set();
    for (let i = 0; i < pairs.length; i++) {
      const p0 = pairs[i], T = p0.c.tob;
      if (T == null || tobFirst.get(T) !== p0.c) continue;
      let j = i;
      while (j < pairs.length && pairs[j].c.tob === T && pairs[j].n.tob === T && pairs[j + 1]?.c === pairs[j].n) j++;
      const pj = pairs[j];
      if (!pj || pj.c.tob !== T || pj.n.tob === T || pj.n.tob == null || tobFirst.get(pj.n.tob) !== pj.n || pj.n.space || j === i) continue;
      const seg = pairs.slice(i, j + 1), B = seg.reduce((a, q) => a + q.b, 0), D = seg.reduce((a, q) => a + q.d, 0);
      if (seg.some(q => boldF(q.c) && !isHan1(q.c, q.b, q4(r.size)))) { i = j; continue; }   // 굵은 영문 객체는 진행이 보통 폭 식과 수십 HU 달라(17.2pt '(0123)ABC' +44) 예전 쌍 사슬로
      if (Math.abs(D - km * B) > 0.03 * B + 24) continue;
      if (cur?.n) chains.push(cur);
      // 이어진 객체 사슬(앞 사슬 끝 글자 = 이 사슬 첫 글자)은 한 묶음 g — 풀이에서 객체 시작들이 한 장치 칸 안 시작점으로 함께 맞는지 본다
      const prev = chains.at(-1), g = prev?.obj && prev.p1 + 1 === i ? prev.g : i;
      cur = { B: 0, D: 0, n: 0, obj: true, bs: [], nO: 0, ex: seg.every(q => q.c.dev != null), p0: i, p1: j, g };
      for (const q of seg) { cur.B += q.b; cur.D += q.d; cur.n++; cur.bs.push(q.b); if (!isHan1(q.c, q.b, q4(r.size))) cur.nO++; objUsed.add(q); }
      chains.push(cur); cur = null; i = j;
    }
    for (const q of pairs) {
      if (objUsed.has(q)) continue;
      if (Math.abs(q.d - km * q.b) > 24) continue;
      if (!cur || last !== q.c) { if (cur?.n) chains.push(cur); cur = { B: 0, D: 0, n: 0, bs: [], nO: 0, ex: true }; }
      cur.B += q.b; cur.D += q.d; cur.n++; cur.bs.push(q.b); if (!isHan1(q.c, q.b, q4(r.size))) { cur.nO++; if (boldF(q.c)) cur.ex = false; } if (q.c.dev == null) cur.ex = false;
      last = q.n;
    }
    if (cur?.n) chains.push(cur);
    const c0 = rcs.find(c => !c.space);
    // AC: 행렬 장평 = Tz × (가로 단위 / 세로 단위) — 크기 시험지 0.119935/0.119869 → Tz 100 이 100.055. 한/글 PDF 장치 단위면 세로/가로로 되돌린다
    const H = (c0?.hscale || r.hscale || 100) * (c0?.dev > 11.8 && c0?.dev < 12.2 && c0?.devx > 11.8 && c0?.devx < 12.2 ? c0.dev / c0.devx : 1);
    const bold = /bold|black|heavy/i.test(String(r.font)) || !!r.bold;
    // [hwpx-cowork] 2026-12-18 AA 진하게(채우고 테두리, 2 Tr): 한/글은 테두리 두께(크기의 2%)만큼 넓어진 글자 폭으로 Tz 를 셈해 Tz 가 작다 —
    //   시험 문서 장 표지 휴먼명조 20pt 장평 90: Tz 88.235(= 90 × 167/(167+3.34)), 글자 사이는 TJ −18 로 채워 진행 = 90%. Tz 가 있을 때(≠100)만
    //   장평 거리(dr)를 Tz × (1 + 두께/크기)에서 잰다(Tz 100 인 진하게 글자는 그대로 100 — 한/글이 장평 100 이면 Tz 를 안 적는다).
    const sw = rcs.find(c => !c.space)?.sw || 0;
    const Hd = sw > 0 && Math.abs(H - 100) > 0.05 ? H * (1 + sw) : H;
    // AB: 0.1pt 문서(c.hsz)는 영문 글자 객체 안 자리 반올림이 큰 크기에서 1.5 장치 단위(18 HU)까지 쌓인다(크기 시험지 14.5pt) — 허용을 진행의 0.12% 더 넓힌다
    if (rcs.some(c => c.hsz != null)) for (const q of chains) q.tx = 0.0012 * q.B;
    // AC: Tz 칸 — 한/글은 Tz = round(A × 장평/100)/A, A = round(Tf × 글꼴 평균 폭)(GDI lfWidth; 맑은 고딕 Tf 84 → 39). 평균 폭을 0.40em 으로 잡아
    //   칸 반폭 = 50/(0.40·Tf) 안의 장평은 Tz 로 가를 수 없다 → 정확식 사슬만 있는 run 은 이 칸 안에서 오차로 고른다(ex)
    // AC: 양쪽 맞춤으로 늘어난 줄(빈칸이 15% 넘게 넓음)은 늘린 몫이 글자 사이에도 들어 정확식이 맞지 않는다 — 예전 근사·장평 100 끌기 그대로
    if (stretched) for (const q of chains) q.ex = false;
    const ex = chains.length > 0 && chains.every(q => q.ex && q.bs) && c0?.tf > 20;
    r.fit = { chains, H, Hd, ex, half: ex ? 125 / Math.round(c0.tf) : 0, szc: r.szc, size0: r.size, bold, fam: famOf(r.font), w: chains.filter(q => !q.lead).reduce((a, q) => a + q.n, 0) };
  }
}
const SL2 = 3;   // AC: 기본값 쪽 쌍을 함께 남길 때 영문 글자당 여유(HU) — 2: 크기 시험지 20pt 100/0 이 99/1 로, 4: 1000문단 −1
const SNAP_REL = +(process.env.SNAP_REL ?? 0.003);
function solveLooks(lines) {
  const tolOf = q => (q.ex && q.bs ? 13 + 0.3 * q.n + 2 * q.nO : 13 + 0.3 * q.n + (q.tx || 0));
  const errOf = (q, r, s) => q.D - (q.ex && q.bs ? q.bs.reduce((a, b) => a + hwpAdv(b, r, s), 0) : q.B * r / 100 * (1 + s / 100));   // AC: 한/글 PDF 는 정확식
  const ok = (chains, r, s) => chains.every(q => Math.abs(errOf(q, r, s)) <= tolOf(q));
  // AC: 이어진 객체 시작들이 함께 맞는가 — 참 시작점 T0 이 첫 객체의 장치 칸(12 HU) 안 어디든, 뒤 객체 시작이 모두 제 장치 칸에 떨어지려면
  //   누적 오차(첫 객체 0 포함)의 폭이 12 HU 보다 작아야 한다(영문 객체는 8% 가 4~16 HU 어긋나지만 여유를 주면 가를 수 있는 쌍이 섞여 더 나빴다 — 여유 0. 어긋난 줄은 맞는 쌍이 없어 예전 근사로 간다)
  const grpOk = (chains, r, s, sl = 0) => {
    const by = new Map();
    for (const q of chains) if (q.obj && q.ex && q.bs && q.g != null) { const a = by.get(q.g) || []; a.push(q); by.set(q.g, a); }
    for (const a of by.values()) { if (a.length < 2) continue; let e = 0, lo = 0, hi = 0, nO = 0; for (const q of a) { e += errOf(q, r, s); nO += q.nO; lo = Math.min(lo, e); hi = Math.max(hi, e); } if (hi - lo >= 12.5 + sl * nO) return false; }
    return true;
  };
  const costOf = (chains, r, s) => chains.reduce((a, q) => a + errOf(q, r, s) ** 2, 0);
  // [hwpx-cowork] 2026-12-18 고침 HU-solver: 행렬에 Tz 가 없으면(H = 100) 장평 99·100·101 이 같은 칸이다. 한/글 사용자가 치는 값은 100 —
  //   맞는 쌍에 장평 100 이 없고(99/−9, 101/−11, 98/−8 처럼 장평·자간이 맞바뀐 쌍만 남음) 장평 100 + 자간 s 가 run 진행 합의 0.3% 안에서 맞으면
  //   장평 100 을 쓴다(그 0.3% 는 양쪽 맞춤이 글자 사이에 나눠 준 폭 — 인쇄 결과일 뿐 원본 값이 아니다: 시험 문서 표 100/−10 → 99/−9 4354 글자).
  const snap100 = (f, out) => {
    if (Math.abs(f.H - 100) > 0.05 || out.some(c => c.r === 100)) return out;
    // AC: 정확식으로 장치 단위 안(사슬마다 12 HU + 영문 글자당 2 HU)에 드는 쌍이 있으면 양쪽 맞춤 몫이 아니다 — 장평 100 으로 끌지 않는다
    if (f.ex && out.some(c => c.tightEx)) return out;
    const ch = f.chains.filter(q => !q.lead);
    if (!ch.length) return out;
    const rel = [];
    for (let s = -50; s <= 50; s++) if (ch.every(q => Math.abs(errOf(q, 100, s)) <= tolOf(q) + SNAP_REL * q.B)) rel.push({ r: 100, s, cost: costOf(ch, 100, s), dr: 0, tight: false, snapped: true });
    return rel.length ? rel : out;
  };
  // run 의 맞는 (장평, 자간) 쌍: 행렬 장평 ±1.1(굵게는 위로 8%) → 없으면 ±3 → 줄 앞 빈칸 근거를 빼고 다시
  const cands = f => {
    for (const wide of [1.1, 3]) for (const useLead of [true, false]) {
      const ch = useLead ? f.chains : f.chains.filter(q => !q.lead);
      if (!ch.length) return [];
      const wd = f.ex ? Math.max(wide, f.half + 0.1) : wide;
      const lo = Math.ceil(f.H - wd), hi = Math.floor((f.bold && f.H < 99.5 ? f.H * 1.08 : f.H) + wd);
      const out = [];
      const drOfR = r => (f.ex ? Math.max(0, Math.abs(r - (f.Hd ?? f.H)) - f.half) : Math.abs(r - (f.Hd ?? f.H)));
      for (let r = Math.max(50, lo); r <= Math.min(200, hi); r++) for (let s = -50; s <= 50; s++) if (!(f.bold && f.H < 99.5 && r === 100) && ok(ch, r, s)) out.push({ r, s, cost: costOf(ch, r, s), dr: drOfR(r), tight: ch.every(q => Math.abs(errOf(q, r, s)) <= tolOf(q) - 4), tightEx: f.ex && ch.every(q => Math.abs(errOf(q, r, s)) <= 12) && grpOk(ch, r, s), tightEx2: f.ex && ch.every(q => Math.abs(errOf(q, r, s)) <= 12 + SL2 * q.nO) && grpOk(ch, r, s, SL2) });
      // AC: 정확식 run 은 장치 단위 안에 드는 쌍만 남긴다(그 쌍들은 PDF 로 가를 수 없음 — 고르기는 기본값 → 오차)
      //   영문 객체는 보통 폭 식이 4~16 HU 어긋나는 일이 있어(8%) 영문 글자당 2 HU 여유로만 맞는 쌍은, 기본값에서 벗어난 수가 더 적을 때만 함께 남긴다
      //   (크기 시험지 100/0 줄이 여유 없이는 99/1 로 풀리던 것 — 여유를 모두 주면 1000문단에서 가를 수 있는 쌍이 섞여 663 → 616)
      if (f.ex && out.some(c => c.tightEx)) {
        const nd0 = Math.min(...out.filter(c => c.tightEx).map(c => (c.r !== 100) + (c.s !== 0)));
        return out.filter(c => c.tightEx || (c.tightEx2 && (c.r !== 100) + (c.s !== 0) < nd0)).map(c => ({ ...c, tightEx: true }));
      }
      if (out.length) return snap100(f, out);
    }
    return [];
  };
  // [hwpx-cowork] 2026-12-18 AB 글자 크기 0.1pt: Tf 칸 하나에 0.1pt 크기가 둘 들 때(10.5·10.6 → Tf 88) run 의 글자 자리로 고른다 — 크기마다 맞는 (장평, 자간)을 풀고
  //   ① 기본값(장평 100·자간 0)에서 벗어난 개수가 적은 크기 → ② 쉬운 크기(1pt → 0.5pt → 0.1pt) → ③ 행렬 장평 거리 → ④ 오차. 진행 = 크기 × 장평 × (1+자간)이라
  //   10.6pt 100/0 과 10.5pt 101/0 은 자리로 갈리지 않는다(PDF 로 알 수 없음) — 그때 기본값 쪽.
  const candsSz = f => {
    if (!f.szc || f.szc.length < 2) return cands(f);
    let best = null;
    for (const S of f.szc) {
      const k = q4(S) / q4(f.size0);
      const out = cands({ ...f, chains: f.chains.map(q => ({ ...q, B: q.B * k, ...(q.bs ? { bs: q.bs.map(b => b * k) } : {}) })) });
      if (!out.length) continue;
      const nd = Math.min(...out.map(c => (c.r !== 100) + (c.s !== 0)));
      const top = out.filter(c => (c.r !== 100) + (c.s !== 0) === nd);
      // AC: 정확식 run 은 장치 단위 안에 드는 크기를 먼저(10.6pt 줄이 10.5pt + 자간으로 풀리던 것)
      //   (여유로만 맞는 크기는 기본값 100/0 일 때만 같은 줄에 선다 — 크기 시험지 바탕 14.2pt 100/0 이 14.1pt 101/0 으로 가던 것)
      const score = [f.ex && !out.some(c => c.tightEx || (c.tightEx2 && c.r === 100 && c.s === 0)) ? 1 : 0, nd, niceSize(S), Math.min(...top.map(c => Math.round(c.dr))), Math.min(...top.map(c => c.cost))];
      const i = best ? score.findIndex((v, j) => v !== best.score[j]) : -1;
      if (!best || (i >= 0 && score[i] < best.score[i])) best = { S, out, score };
    }
    if (!best) return [];
    f.S = best.S;
    return best.out;
  };
  const runsOf = l => l.segs.flatMap(s => s.runs).filter(r => r.fit);
  for (const l of lines) {
    for (const r of runsOf(l)) r.fit.cands = candsSz(r.fit);
    const rs = runsOf(l).filter(r => r.fit.cands.length);
    const wsum = new Map();
    for (const r of rs) for (const fam of [r.fit.fam]) wsum.set(fam, (wsum.get(fam) || 0) + r.fit.w);
    l.mainFam = [...wsum].sort((a, b) => b[1] - a[1])[0]?.[0];
    l.votes = new Map();
    for (const r of rs) if (r.fit.fam === l.mainFam) for (const s of new Set(r.fit.cands.map(c => c.s))) l.votes.set(s, (l.votes.get(s) || 0) + r.fit.w);
  }
  // 공통 자간: 1차 = 맞는 글자 수 → 행렬 장평에 가까움, 2차 = 맞는 글자 수 → 이웃 줄(같은 크기, 위·아래 2.2em 안)의 1차 값과 같음 → 행렬 장평에 가까움
  const drOf = (l, s) => runsOf(l).filter(r => r.fit.fam === l.mainFam && r.fit.cands.length).reduce((a, r) => a + Math.min(99, ...r.fit.cands.filter(c => c.s === s).map(c => c.dr)), 0);
  // AC: 정확식 run 들의 그 자간 최소 오차 합(정확식이 아닌 run 은 0 — 예전 차례 그대로)
  // 기본값에서 벗어난 정도: 장평을 바꾼 것이 자간을 바꾼 것보다 드물다(한/글 문서는 줄 맞춤에 자간을 쓴다) — 장평 100 + 자간 −1 이 장평 99 + 자간 0 보다 앞
  const ndOf = c => 1.5 * (c.r !== 100) + (c.s !== 0);
  //   정확식으로 장치 칸 안에 드는 쌍이 하나도 없는 run(긴 영문·기호 객체처럼 식이 맞지 않는 줄)은 넣지 않는다 — 예전 차례 그대로(자율 표 '(A×0.25)+…' 100/−10)
  const exCost = (l, s) => runsOf(l).filter(r => r.fit.fam === l.mainFam && r.fit.ex && r.fit.cands.some(c => c.tightEx)).reduce((a, r) => a + Math.min(1e9, ...r.fit.cands.filter(c => c.s === s).map(c => (c.tightEx ? ndOf(c) * 1e6 : 3e6) + c.cost)), 0);
  const tail = (l, a, b) => drOf(l, a) - drOf(l, b) || Math.abs(a / 100 - l.sp) - Math.abs(b / 100 - l.sp);
  for (const l of lines) l.S1 = l.votes.size ? [...l.votes.keys()].sort((a, b) => l.votes.get(b) - l.votes.get(a) || tail(l, a, b))[0] : null;
  for (const l of lines) {
    const rs = runsOf(l);
    if (!rs.length) continue;
    const nb = lines.filter(m => m !== l && m.S1 != null && m.size === l.size && Math.abs(m.y - l.y) <= 2.2 * l.size && m.x0 < l.x1 && m.x1 > l.x0);
    const nbVote = s => nb.filter(m => m.S1 === s).length;
    let S = null;
    // AC: 정확식 오차까지 같으면(PDF 로 가를 수 없음 — 109/−9 와 110/−10 은 글자 진행·Tz 가 똑같다) 기본값(자간 0)에 가까운 쪽
    const exTie = (a, b) => (rs.some(r => r.fit.ex && r.fit.cands.some(c => c.tightEx)) ? Math.abs(a) - Math.abs(b) : 0);
    if (l.votes.size) S = [...l.votes.keys()].sort((a, b) => l.votes.get(b) - l.votes.get(a) || drOf(l, a) - drOf(l, b) || exCost(l, a) - exCost(l, b) || exTie(a, b) || nbVote(b) - nbVote(a) || tail(l, a, b))[0];
    for (const r of rs) {
      const cs0 = r.fit.cands;
      if (!cs0.length) continue;
      let best;
      if (r.fit.fam === l.mainFam && S != null && cs0.some(c => c.s === S)) best = cs0.filter(c => c.s === S).sort((a, b) => a.dr - b.dr || (r.fit.ex && cs0.some(c => c.tightEx) ? ndOf(a) - ndOf(b) : 0) || a.cost - b.cost)[0];
      else {
        const minDr = Math.min(...cs0.map(c => Math.round(c.dr)));
        // 공통 자간으로 안 맞는 run: 장칸 오차 안쪽(±9 HU)에 드는 쌍 가운데 공통 자간에 가까운 것(▸ −10 ↔ 줄 −11, □ −15 ↔ 줄 −10)
        let pool = cs0.filter(c => Math.round(c.dr) === minDr);
        if (pool.some(c => c.tight)) pool = pool.filter(c => c.tight);
        best = pool.sort((a, b) => (S == null ? 0 : Math.abs(a.s - S) - Math.abs(b.s - S)) || a.dr - b.dr || a.cost - b.cost)[0];
      }
      r.hscale = best.r; r.sp = best.s / 100;
      if (r.fit.S) { if (l.size === r.size) l.size = r.fit.S; r.size = r.fit.S; }   // AB: 고른 크기
    }
    for (const r of rs) { delete r.fit; delete r.szc; }
    // 이웃 run 이 같은 모양이 되면 합친다
    for (const s of l.segs) {
      // [hwpx-cowork] 2026-12-30 기울임·밑줄·글자 바탕(형광펜)·그림자도 같아야 합친다 — 빠져 있어서 줄 일부에만 그은 밑줄·형광펜이 칸 글에서 앞 글 모양에 묻혀 사라졌다
      for (const r of s.runs) r.key = `${r.font}|${r.size}|${r.color}|${r.bold}|${r.hscale}|${r.script || 0}|${r.sp}|${r.italic || ''}|${r.underline || ''}|${r.shade || ''}|${r.shadow || ''}`;
      const out = [];
      for (const r of s.runs) {
        const q = out.at(-1);
        if (q && q.key === r.key) {
          if (q.ci && r.ci && q.uc && r.uc) { q.ci = [...q.ci, ...r.ci.map(v => v + q.text.length)]; q.uc = [...q.uc, ...r.uc]; } else { delete q.ci; delete q.uc; }   // AF-밑줄
          q.text += r.text; q.x1 = r.x1;
        } else out.push(r);
      }
      s.runs = out;
    }
  }
  for (const l of lines) { delete l.votes; delete l.mainFam; delete l.S1; }
}

/** 줄의 조각을 다시 한 줄로(틈은 빈칸 하나) — 한 칸·한 단 안에서 쓴다 */
export function joinSegs(segs) {
  const runs = [];
  for (const [i, s] of segs.entries()) {
    for (const [k, r] of s.runs.entries()) {
      const last = runs.at(-1);
      const lead = i && !k ? ' ' : '';
      if (last && last.key === r.key) { last.text += lead + r.text; last.x1 = r.x1; }
      else { if (lead && last) last.text += ' '; runs.push({ ...r }); }
    }
  }
  return runs;
}

/** 돌린 글자(90·270 등)를 방향마다 글줄로: { angle, x0,y0,x1,y1(쪽 상자), text, font, size, color, bold } */
export function rotatedLines(chars) {
  const groups = new Map();
  for (const c of chars) {
    if (c.space || c.size < 150) continue;
    let a = angleOf(c.dir), slant = false;
    if (a === 0) continue;
    // [hwpx-cowork] 2026-12-28 90° 단위가 아닌 비스듬한 글(카드뉴스 표지 제목 10.5°)도 버리지 않는다 — 기울기는 0.5° 단위로 묶고 글맵시로 낸다
    if (a == null) { a = ((Math.round(Math.atan2(c.dir[1], c.dir[0]) * 360 / Math.PI) / 2) % 360 + 360) % 360; slant = true; }
    // 글 방향 축의 자리(u)와 그 직교 축의 자리(v)
    const u = c.x * c.dir[0] + c.y * c.dir[1], v = -c.x * c.dir[1] + c.y * c.dir[0];
    let key = a + '|' + Math.round(v / 30);
    if (slant) key = [...groups.keys()].find(q => q.startsWith(`s${a}|`) && Math.abs(groups.get(q)[0].v - v) < 0.3 * c.size) || `s${a}|${v}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...c, u, v, a, slant });
  }
  const out = [];
  for (const g of groups.values()) {
    g.sort((p, q) => p.u - q.u);
    let cur = null;
    for (const c of g) {
      const gap = cur ? c.u - cur.end : 0;
      if (!cur || gap > 1.2 * c.size || cur.font !== c.font || cur.color !== c.color) {
        cur = { angle: c.a, ...(c.slant ? { slant: true, alpha: c.alpha ?? 1 } : {}), text: '', font: c.font, size: snapSize(c.size), color: c.color, bold: c.bold, dir: c.dir, start: c.u, end: c.u + c.w, v: c.v, pts: [] };
        out.push(cur);
      } else if (gap > 0.15 * c.size) cur.text += ' ';
      cur.text += c.c;
      cur.end = c.u + c.w;
      cur.pts.push([c.x, c.y], [c.x + c.dir[0] * c.w, c.y + c.dir[1] * c.w]);
    }
  }
  for (const l of out) {
    // 글줄 상자: 기준선에서 글자 높이만큼(오름 0.85·내림 0.15)
    const n = [l.dir[1], -l.dir[0]];   // 글자의 '위' 방향(쪽 좌표)
    const pts = l.pts.flatMap(p => [[p[0] + n[0] * l.size * 0.85, p[1] + n[1] * l.size * 0.85], [p[0] - n[0] * l.size * 0.15, p[1] - n[1] * l.size * 0.15]]);
    l.x0 = Math.min(...pts.map(p => p[0])); l.x1 = Math.max(...pts.map(p => p[0]));
    l.y0 = Math.min(...pts.map(p => p[1])); l.y1 = Math.max(...pts.map(p => p[1]));
    delete l.pts;
  }
  return out;
}
