// [hwpx-cowork] 2026-12-29 겹쳐 찍은 글자 접기 — 한/글·PowerPoint 는 글자 그림자를 '같은 글자를 조금씩 밀어 여러 번 찍고 마지막에 본 글자'로 낸다(한/글 연속 그림자: 0.12pt 걸음으로 스무 벌).
//   그대로 읽으면 사본이 한 줄로 합쳐져 글이 두 번 나오거나 그림자 색이 글 색이 되었다(시험 문서·업무추진계획 표지 제목). 맨 나중에 찍은 글자만 남기고, 색이 다른 사본은 그 글자의 그림자로 적는다.
//   c.shd = '<CONTINUOUS|DROP>|<색>|<가로 %>|<세로 %>' (글자 크기에 견준 실제 거리 — 한/글은 '그림자 간격' 값의 2.08 배 거리로 찍는다(한/글 2022 실측: 비연속·연속 모두 10 → 20.8%, 20 → 41.6%), hwpx.js 가 나눠 적는다)
export function foldCopies(raw, { same = false } = {}) {
  const by = new Map();
  for (const c of raw.chars) { if (c.z == null || !c.c) continue; const k = c.c + '|' + c.font + '|' + Math.round(c.size / 20); if (!by.has(k)) by.set(k, []); by.get(k).push(c); }
  const gone = new Set();
  for (const list of by.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => b.z - a.z);
    // 사본은 0.3em 안에 있다 — 1em 높이 칸으로 나눠 이웃 칸만 본다(점선 차례처럼 같은 글자가 많은 쪽에서 제곱으로 느려지지 않게)
    const row = c => Math.floor(c.y / Math.max(1, list[0].size)), rows = new Map(), rank = new Map(); list.forEach((c, i) => { rank.set(c, i); const k = row(c); if (!rows.has(k)) rows.set(k, []); rows.get(k).push(c); }); for (const r of rows.values()) r.sort((a, b) => a.x - b.x);
    const from = (r, x) => { let lo = 0, hi = r.length; while (lo < hi) { const m = (lo + hi) >> 1; if (r[m].x < x) lo = m + 1; else hi = m; } return lo; };
    for (let i = 0; i < list.length; i++) {
      const top = list[i], s = top.size; if (gone.has(top)) continue;
      const lows = [], close = [];
      for (let k = row(top) - 1; k <= row(top) + 1; k++) { const r = rows.get(k); if (r) for (let j = from(r, top.x - 0.3 * s); j < r.length && r[j].x <= top.x + 0.3 * s; j++) if (rank.get(r[j]) > i) close.push(r[j]); }
      close.sort((a, b) => rank.get(a) - rank.get(b));
      for (const q of close) {
        if (gone.has(q)) continue;
        const dx = Math.abs(q.x - top.x), dy = Math.abs(q.y - top.y);
        // 가까운 사본(0.08em) 이거나, 색이 다르고 비스듬히 민 그림자(0.3em — 한/글 기본 간격 10 이 0.21em; 나란한 같은 글자 '11'은 높이가 같다)
        if ((dx <= 0.08 * s && dy <= 0.08 * s) || (q.color !== top.color && dx <= 0.3 * s && dy <= 0.3 * s && dy >= 0.02 * s)) lows.push(q);
      }
      const shade = lows.filter(q => q.color !== top.color), twin = lows.filter(q => q.color === top.color);
      if (shade.length) {
        const X = shade.map(q => q.x - top.x), Y = shade.map(q => q.y - top.y), far = v => v.reduce((m, x) => (Math.abs(x) > Math.abs(m) ? x : m), 0), both = v => Math.min(...v) < -0.01 * s && Math.max(...v) > 0.01 * s;
        const px = Math.round(far(X) / s * 100), py = Math.round(far(Y) / s * 100);
        for (const q of shade) gone.add(q);
        if (!top.space && String(top.c).trim() && !both(X) && !both(Y) && (px || py)) top.shd = `${shade.length > 2 ? 'CONTINUOUS' : 'DROP'}|${shade[0].color}|${px}|${py}`;   // 양쪽으로 민 것은 테두리 흉내 — 그림자가 아니다
      }
      if (same && twin.length) { for (const q of twin) gone.add(q); if (twin.some(q => Math.abs(q.x - top.x) > 1 || Math.abs(q.y - top.y) > 1)) top.bold = 1; }
    }
  }
  if (gone.size) raw.chars = raw.chars.filter(c => !gone.has(c));
  return gone.size;
}
