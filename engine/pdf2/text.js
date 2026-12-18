// [hwpx-cowork] PDF → HWPX 새 엔진 2단계: 글자 → 줄.
// PDF 에는 '빈칸'이 없을 수 있다(글자를 하나씩 놓거나 낱말마다 자리를 옮긴다). 빈칸은 글자 사이 간격으로 판정한다:
//   글자 사이 간격의 흔한 값(= 자간) 보다 글자 크기의 0.12배 넘게 벌어지면 낱말 사이다.
// 줄 = 같은 기준선의 글자들. 위·아래 첨자는 본줄에 붙인다. 줄 안의 큰 틈(1.2em 넘음)은 조각(seg) 경계로 남긴다
// (탭·표 칸·나란한 단의 근거 — 해석은 다음 단계).

const LEADER = /^[·.‥…∙‧・⋯]$/u;
const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
// 자간 표본용 가운데값(짝수 개면 가운데 둘의 평균 — 표본 둘에서 튄 값 하나가 고르는 일을 막는다)
const median2 = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
// 글자 크기는 0.5pt(50 HU) 걸음으로 — PDF 는 크기를 9.96 처럼 근사해 적는다(사용자 원칙: 0.5 단위)
export const snapSize = hu => Math.max(50, Math.round(hu / 50) * 50);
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
const lookKey = c => `${c.font}|${snapSize(c.lookSize ?? c.size)}|${c.color}|${c.bold}|${Math.round(c.hscale)}|${c.script || 0}`;

/**
 * 가로 글자들 → 줄 목록. 줄: { x0, x1, y(기준선), size(가장 큰 본문 글자 크기), chars[], segs[] }
 * seg: { x0, x1, text, runs:[{text, font, size, color, bold, hscale, script, x0, x1}], gap(앞 조각과의 틈) }
 */
export function buildLines(chars, { splitGap = 0.8 } = {}) {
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
    const big = cands.find(b => b.chars.some(c => !c.space && Math.abs(c.x + c.w - first.x) < b.size * 0.25));
    if (!big) continue;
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
  const lines = [];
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
      const r = (n.x - c.x) / cw - 1;
      if (r > -0.5 && r < 0.5) c.sp = r;
    }
    // 줄의 흔한 자간: 글꼴마다(표본 셋 넘게) — 차례의 채움 점(·)은 빼고(점이 많아 줄 값을 끌고 간다: 시험 문서 4쪽 -25% → 글자마다 가짜 빈칸)
    const spPool = new Map(), allSp = [];
    cs.forEach((c, i) => { if (c.sp === undefined || cs[i + 1]?.space || LEADER.test(c.c)) return; allSp.push(c.sp); if (!spPool.has(c.font)) spPool.set(c.font, []); spPool.get(c.font).push(c.sp); });
    const rowSp = allSp.length >= 3 ? median2(allSp) : 0;
    const fontSp = new Map([...spPool].filter(([, v]) => v.length >= 3).map(([k, v]) => [k, median2(v)]));
    const usualSp = c => fontSp.get(c.font) ?? rowSp;
    // 빈칸 글자가 없는 PDF 에서 낱말 사이(흔한 자간보다 0.12em 넘게 벌어짐)로 본 자리의 앞 글자는 자간 표본이 아니다
    for (let i = 0; i + 1 < cs.length; i++) {
      const c = cs[i], n = cs[i + 1];
      const cw = c.lw ?? c.w;
      if (c.sp !== undefined && !n.space && n.x - (c.x + cw) - usualSp(c) * cw > 0.12 * Math.max(c.size, n.size)) c.sp = undefined;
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
        const Ht = Math.abs(snapSize(H) - H) <= 6 ? snapSize(H) : H;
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
    let prev = null, pendingSpace = false, leaderNext = false;
    for (let ci = 0; ci < cs.length; ci++) {
      const c = cs[ci];
      if (c.space) { if (prev) pendingSpace = true; continue; }
      // 채움선: 같은 점 글자가 6개 넘게 이어지면 글이 아니라 탭의 채움 모양이다(차례의 '제목 ······ 12') — 점은 버리고 뒤 조각에 표시한다
      if (LEADER.test(c.c)) {
        let j = ci, n = 0;
        while (j < cs.length && (cs[j].space || LEADER.test(cs[j].c))) { if (!cs[j].space) n++; j++; }
        // 뒤에 글(쪽 번호)이 없는 채움점은 탭 채움으로 나타낼 끝이 없다 — 점 글자 그대로 둔다(시험 문서 4쪽 '[별첨 1] … ·····')
        if (n >= 6 && j < cs.length) { leaderNext = true; ci = j - 1; pendingSpace = false; continue; }
      }
      if (prev && c.x < prev.x + prev.w * 0.3 && c.c === prev.c && Math.abs(c.x - prev.x) < prev.size * 0.08) continue;   // 겹쳐 찍은 굵게(같은 글자 두 번)
      const gap = prev ? c.x - (prev.x + prev.w) : 0;
      const em = prev ? Math.max(prev.size, c.size) : c.size;
      if (!seg || gap > splitGap * em || leaderNext) {
        seg = { x0: c.x, x1: c.x + c.w, parts: [], gap: seg ? gap : 0, ...(leaderNext && seg ? { leader: 'DASH' } : {}) };   // 채움 = DASH: 한/글 2022 실측(probe/mk-L.mjs) DASH 는 '·' 글자 줄, DOT 은 2.4pt 줄표로 인쇄
        segs.push(seg);
        leaderNext = false;
      } else if (pendingSpace || gap - usualSp(prev) * prev.w > 0.12 * em) seg.parts.push({ space: true });   // 흔한 자간은 글자 폭 비례(라틴 가짜 빈칸 막기)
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
      let gid = 0, gsp = null;
      for (const w of words) {
        const v = w.map(c => c.sp).filter(x => x !== undefined);
        if (v.length >= 3) {
          const m = median2(v);
          if (gsp != null && Math.abs(m - gsp) > 0.03) gid++;
          if (gsp == null || Math.abs(m - gsp) > 0.03) gsp = m;
        }
        for (const c of w) c.spg = gid;
      }
      s.runs = [];
      let run = null;
      for (const p of s.parts) {
        if (p.space) { if (run) run.text += ' '; continue; }
        const key = lookKey(p) + '|' + p.spg;
        if (!run || run.key !== key) {
          run = { key, text: '', font: p.font, fontId: p.fontId, size: snapSize(p.lookSize ?? p.size), ...(p.relKey ? { relKey: p.relKey, relMap: relDoc.cur, relK: p.relK, relO: p.relO } : {}), color: p.color, bold: p.bold, hscale: Math.round(p.hscale), script: p.script || 0, x0: p.x, x1: p.x + p.w };
          s.runs.push(run);
        }
        run.text += p.c;
        run.x1 = p.x + p.w;
        (run.sps ||= []).push(p.sp);
        (run.cs ||= []).push(p);
      }
      for (const r of s.runs) {
        const v = (r.sps || []).filter(x => x !== undefined);
        r.sp = v.length >= 3 ? Math.round(median2(v) * 100) / 100 : null;   // 표본 셋 아래면 아래 줄 값으로
        delete r.sps;
      }
      // 잰 글자가 없는 run(한두 글자)은 같은 줄의 같은 모양 run 의 자간을 따른다
      // [hwpx-cowork] 2026-12-18 고침 W-indent: 채움 점(·)만 든 run 의 자간은 빌려 주지 않는다 — 차례 4쪽 '[별첨 1]'의 '['·'1] '이 점 run 의 −25% 를 받아
      //   글자가 0.75 배로 좁아지고 줄 시작이 2pt 밀렸다(점은 제 폭보다 촘촘히 찍혀 −25% 로 재인다)
      const leaderOnly = q => [...q.text].every(ch => LEADER.test(ch) || ch === ' ');
      for (const r of s.runs) if (r.sp == null) r.sp = s.runs.find(q => q.sp != null && q.font === r.font && q.size === r.size && !leaderOnly(q))?.sp ?? (Math.abs(rowSp) >= 0.01 ? Math.round(rowSp * 100) / 100 : 0);
      s.text = s.runs.map(r => r.text).join('');
      s.chars = s.parts.filter(p => !p.space);
      delete s.parts;
    }
    const body = cs.filter(c => !c.space && !c.script);
    const size = body.length ? Math.max(...body.map(c => c.size)) : row.size;
    // endSpace = 줄 끝에 빈칸 글자가 있었나(낱말 경계에서 꺾인 줄), spaces = 이 줄의 빈칸 글자 수(PDF 가 빈칸을 글자로 싣는가)
    // 줄 안 빈칸이 늘어나 있나(양쪽 맞춤): 빈칸 진행의 가운데값이 '절반 빈칸'·'글꼴 빈칸' 어느 쪽보다도 15% 넘게 넓으면
    const advs = [], spaceFit = [];
    for (let i = 1; i + 1 < cs.length; i++) if (cs[i].space && !cs[i + 1].space && cs[i + 1].x > cs[i].x) {
      const s = cs[i - 1].sp ?? rowSp, adv = cs[i + 1].x - cs[i].x;
      const half = 0.5 * cs[i].size * (cs[i].hscale || 100) / 100 * (1 + s), own = cs[i].w * (1 + s);
      advs.push(adv / Math.max(1, Math.max(half, own)));
      spaceFit.push([adv, half, own]);   // 최소 공백(condense) 판정용 — 빈칸 폭 꼴(절반·글꼴)은 문서 전체로 정해진 뒤 고른다(index.js)
    }
    const stretched = advs.length >= 2 && median(advs) > 1.15;
    fitChains(cs, segs);
    lines.push({ x0: segs[0].x0, x1: segs.at(-1).x1, y: row.y, size: snapSize(size), track, sp: rowSp, segs, endSpace: pendingSpace, spaces: cs.filter(c => c.space).length, spaceVotes, stretched, spaceFit });
    // [hwpx-cowork] 2026-12-18 고침 X-para: 줄 앞 빈칸 글자(한/글 PDF 는 빈칸도 글자로 찍는다 — 위 4) 에서 버림)를 기억한다. 영역 왼쪽 끝에서 시작하면
    //   원본은 빈칸을 친 문단(왼쪽 여백 0) — page.js paragraphs() 가 빈칸을 글로 되살린다(시험 문서 2쪽 '  ▸…' 다섯 문단)
    { let n = 0; while (n < cs.length && cs[n].space) n++; if (n && n < cs.length) lines.at(-1).lead = { n, x: cs[0].x, next: cs[n].x, font: cs[0].font, fontId: cs[0].fontId, size: snapSize(cs[0].size), color: cs[0].color, bold: !!cs[0].bold, hscale: Math.round(cs[0].hscale || 100) }; }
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
function fitChains(cs, segs) {
  const idx = new Map(cs.map((c, i) => [c, i]));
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
      cur = { B: 0, D: 0, n: 0, lead: true };
      for (const c of lead) { const n = cs[idx.get(c) + 1]; if (!n || n.x <= c.x) { cur = null; break; } cur.B += 0.5 * c.size; cur.D += n.x - c.x; cur.n++; }
      last = cur ? rcs[0] : null;
    }
    first = false;
    // [hwpx-cowork] 2026-12-18 고침 HU-solver(크기): 진행 폭은 한/글이 적은 글자 크기(HU — run 크기, 0.5pt 칸)로 셈한다. PDF 글꼴 행렬의 크기는
    //   반올림돼 조금 작다(시험 문서 표 10pt → 9.96pt = 996 HU). 그 크기로 재면 진행이 0.4% 짧게 예측돼 장평·자간이 0.4% 넓은 쌍(99/−9, 101/−11 …)으로
    //   풀렸다(정답 100/−10). 글자 크기 비 k = run 크기 / 행렬 크기(±2% 안)로 고친다.
    const kOf = c => { const k = r.size / (c.lookSize ?? c.size); return Math.abs(k - 1) < 0.02 ? k : 1; };
    if (cur?.lead) cur.B *= kOf(lead[0]);
    // 잰 글자 쌍(글자 → 다음 글자 자리). 줄 끝 빈칸으로 가는 쌍(양쪽 맞춤 줄 끝은 자리가 밀린다)과 run 가운데값에서 24 HU 넘게 벗어난 쌍은 뺀다
    const pairs = [];
    for (const c of rcs) {
      if (c.sp === undefined || c.space) continue;
      let j = idx.get(c) + 1;
      while (j < cs.length && !cs[j].space && cs[j].c === c.c && Math.abs(cs[j].x - c.x) < c.size * 0.08) j++;
      const n = cs[j];
      if (!n || (n.space && !cs.slice(j + 1).some(q => !q.space))) continue;
      const b = c.lw / ((c.hscale || 100) / 100) * kOf(c);
      pairs.push({ c, n, b, d: n.x - c.x });
    }
    const km = median(pairs.map(q => q.d / q.b));
    for (const q of pairs) {
      if (Math.abs(q.d - km * q.b) > 24) continue;
      if (!cur || last !== q.c) { if (cur?.n) chains.push(cur); cur = { B: 0, D: 0, n: 0 }; }
      cur.B += q.b; cur.D += q.d; cur.n++;
      last = q.n;
    }
    if (cur?.n) chains.push(cur);
    const H = rcs.find(c => !c.space)?.hscale || r.hscale || 100;
    const bold = /bold|black|heavy/i.test(String(r.font)) || !!r.bold;
    r.fit = { chains, H, bold, fam: famOf(r.font), w: chains.filter(q => !q.lead).reduce((a, q) => a + q.n, 0) };
  }
}
const SNAP_REL = +(process.env.SNAP_REL ?? 0.003);
function solveLooks(lines) {
  const tolOf = q => 13 + 0.3 * q.n;
  const errOf = (q, r, s) => q.D - q.B * r / 100 * (1 + s / 100);
  const ok = (chains, r, s) => chains.every(q => Math.abs(errOf(q, r, s)) <= tolOf(q));
  const costOf = (chains, r, s) => chains.reduce((a, q) => a + errOf(q, r, s) ** 2, 0);
  // [hwpx-cowork] 2026-12-18 고침 HU-solver: 행렬에 Tz 가 없으면(H = 100) 장평 99·100·101 이 같은 칸이다. 한/글 사용자가 치는 값은 100 —
  //   맞는 쌍에 장평 100 이 없고(99/−9, 101/−11, 98/−8 처럼 장평·자간이 맞바뀐 쌍만 남음) 장평 100 + 자간 s 가 run 진행 합의 0.3% 안에서 맞으면
  //   장평 100 을 쓴다(그 0.3% 는 양쪽 맞춤이 글자 사이에 나눠 준 폭 — 인쇄 결과일 뿐 원본 값이 아니다: 시험 문서 표 100/−10 → 99/−9 4354 글자).
  const snap100 = (f, out) => {
    if (Math.abs(f.H - 100) > 0.05 || out.some(c => c.r === 100)) return out;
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
      const lo = Math.ceil(f.H - wide), hi = Math.floor((f.bold && f.H < 99.5 ? f.H * 1.08 : f.H) + wide);
      const out = [];
      for (let r = Math.max(50, lo); r <= Math.min(200, hi); r++) for (let s = -50; s <= 50; s++) if (!(f.bold && f.H < 99.5 && r === 100) && ok(ch, r, s)) out.push({ r, s, cost: costOf(ch, r, s), dr: Math.abs(r - f.H), tight: ch.every(q => Math.abs(errOf(q, r, s)) <= tolOf(q) - 4) });
      if (out.length) return snap100(f, out);
    }
    return [];
  };
  const runsOf = l => l.segs.flatMap(s => s.runs).filter(r => r.fit);
  for (const l of lines) {
    for (const r of runsOf(l)) r.fit.cands = cands(r.fit);
    const rs = runsOf(l).filter(r => r.fit.cands.length);
    const wsum = new Map();
    for (const r of rs) for (const fam of [r.fit.fam]) wsum.set(fam, (wsum.get(fam) || 0) + r.fit.w);
    l.mainFam = [...wsum].sort((a, b) => b[1] - a[1])[0]?.[0];
    l.votes = new Map();
    for (const r of rs) if (r.fit.fam === l.mainFam) for (const s of new Set(r.fit.cands.map(c => c.s))) l.votes.set(s, (l.votes.get(s) || 0) + r.fit.w);
  }
  // 공통 자간: 1차 = 맞는 글자 수 → 행렬 장평에 가까움, 2차 = 맞는 글자 수 → 이웃 줄(같은 크기, 위·아래 2.2em 안)의 1차 값과 같음 → 행렬 장평에 가까움
  const drOf = (l, s) => runsOf(l).filter(r => r.fit.fam === l.mainFam && r.fit.cands.length).reduce((a, r) => a + Math.min(99, ...r.fit.cands.filter(c => c.s === s).map(c => c.dr)), 0);
  const tail = (l, a, b) => drOf(l, a) - drOf(l, b) || Math.abs(a / 100 - l.sp) - Math.abs(b / 100 - l.sp);
  for (const l of lines) l.S1 = l.votes.size ? [...l.votes.keys()].sort((a, b) => l.votes.get(b) - l.votes.get(a) || tail(l, a, b))[0] : null;
  for (const l of lines) {
    const rs = runsOf(l);
    if (!rs.length) continue;
    const nb = lines.filter(m => m !== l && m.S1 != null && m.size === l.size && Math.abs(m.y - l.y) <= 2.2 * l.size && m.x0 < l.x1 && m.x1 > l.x0);
    const nbVote = s => nb.filter(m => m.S1 === s).length;
    let S = null;
    if (l.votes.size) S = [...l.votes.keys()].sort((a, b) => l.votes.get(b) - l.votes.get(a) || drOf(l, a) - drOf(l, b) || nbVote(b) - nbVote(a) || tail(l, a, b))[0];
    for (const r of rs) {
      const cs0 = r.fit.cands;
      if (!cs0.length) continue;
      let best;
      if (r.fit.fam === l.mainFam && S != null && cs0.some(c => c.s === S)) best = cs0.filter(c => c.s === S).sort((a, b) => a.dr - b.dr || a.cost - b.cost)[0];
      else {
        const minDr = Math.min(...cs0.map(c => Math.round(c.dr)));
        // 공통 자간으로 안 맞는 run: 장칸 오차 안쪽(±9 HU)에 드는 쌍 가운데 공통 자간에 가까운 것(▸ −10 ↔ 줄 −11, □ −15 ↔ 줄 −10)
        let pool = cs0.filter(c => Math.round(c.dr) === minDr);
        if (pool.some(c => c.tight)) pool = pool.filter(c => c.tight);
        best = pool.sort((a, b) => (S == null ? 0 : Math.abs(a.s - S) - Math.abs(b.s - S)) || a.dr - b.dr || a.cost - b.cost)[0];
      }
      r.hscale = best.r; r.sp = best.s / 100;
    }
    for (const r of rs) delete r.fit;
    // 이웃 run 이 같은 모양이 되면 합친다
    for (const s of l.segs) {
      for (const r of s.runs) r.key = `${r.font}|${r.size}|${r.color}|${r.bold}|${r.hscale}|${r.script || 0}|${r.sp}`;
      const out = [];
      for (const r of s.runs) { const q = out.at(-1); if (q && q.key === r.key) { q.text += r.text; q.x1 = r.x1; } else out.push(r); }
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
    const a = angleOf(c.dir);
    if (!a) continue;
    // 글 방향 축의 자리(u)와 그 직교 축의 자리(v)
    const u = c.x * c.dir[0] + c.y * c.dir[1], v = -c.x * c.dir[1] + c.y * c.dir[0];
    const key = a + '|' + Math.round(v / 30);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...c, u, v, a });
  }
  const out = [];
  for (const g of groups.values()) {
    g.sort((p, q) => p.u - q.u);
    let cur = null;
    for (const c of g) {
      const gap = cur ? c.u - cur.end : 0;
      if (!cur || gap > 1.2 * c.size || cur.font !== c.font || cur.color !== c.color) {
        cur = { angle: c.a, text: '', font: c.font, size: snapSize(c.size), color: c.color, bold: c.bold, dir: c.dir, start: c.u, end: c.u + c.w, v: c.v, pts: [] };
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
