// [hwpx-cowork] PDF → HWPX 새 엔진 3단계: 벡터 경로 분류.
// PDF 의 경로 하나하나를 그림으로 굽지 않는다. 먼저 무엇인지 가른다:
//   rule  축에 나란한 선(가는 채운 사각 포함)      → 표 칸 테두리 · 문단 선 · 선 개체
//   box   사각형(둥근 모서리 포함, 칠·선)           → 표 칸 배경·테두리 · 글 상자 · 사각형 개체
//   diag  사선 하나                                 → 표 칸 대각선 · 빗금 무늬(여러 줄이면 hatch 하나) · 선 개체
//   ellipse / polygon                               → 타원 · 다각형 개체
//   art   그 밖(곡선 아이콘·로고·삽화)               → 가까운 것끼리 한 덩이 = 그림 한 장
// 좌표는 쪽 HU.

const AX = 30;            // 축 나란함 허용(0.3pt)
const THIN = 300;         // 이보다 가는 채운 사각 = 선(3pt)

const isAxis = g => g.t === 'L' && (Math.abs(g.a[0] - g.b[0]) <= AX || Math.abs(g.a[1] - g.b[1]) <= AX);
const len = g => Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]);

function subBox(s) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const g of s.segs) for (const p of g.t === 'C' ? [g.a, g.b, g.c1, g.c2] : [g.a, g.b]) {
    x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
  }
  return { x0, y0, x1, y1 };
}

// 닫힌 한 줄기가 사각형(모서리 곡선 허용)인가 → { box, radius } | null
function rectOf(s) {
  const segs = s.segs.filter(g => g.t === 'C' || len(g) > 1);
  // [hwpx-cowork] 2026-12-18 한/글 PDF 는 둥근 모서리를 짧은 직선 토막 수십 개로 그린다(시험 문서 장 표지 틀: 직선 4 + 토막 120) — 기운 짧은 토막은 모서리 조각으로 본다
  const b0 = subBox(s), short = Math.min(b0.x1 - b0.x0, b0.y1 - b0.y0) / 4;
  const arcs = segs.filter(g => g.t === 'L' && !isAxis(g) && len(g) <= short);
  const lines = segs.filter(g => g.t === 'L' && !arcs.includes(g)), curves = segs.filter(g => g.t === 'C');
  if (lines.length < 2 || curves.length > 8 || arcs.length > 400 || (arcs.length && curves.length) || lines.some(g => !isAxis(g))) return null;
  const first = segs[0].a, last = segs.at(-1).b;
  if (!s.closed && Math.hypot(first[0] - last[0], first[1] - last[1]) > AX) return null;
  const b = subBox(s);
  const near = (v, e) => Math.abs(v - e) <= AX;
  let hTop = 0, hBot = 0, vL = 0, vR = 0;
  const strays = [];                                           // 모서리 호 안의 축에 나란한 짧은 토막
  for (const g of lines) {
    if (Math.abs(g.a[1] - g.b[1]) <= AX) {
      if (near(g.a[1], b.y0)) hTop += Math.abs(g.a[0] - g.b[0]);
      else if (near(g.a[1], b.y1)) hBot += Math.abs(g.a[0] - g.b[0]);
      else if (arcs.length && len(g) <= short) strays.push(g);
      else return null;
    } else if (near(g.a[0], b.x0)) vL += Math.abs(g.a[1] - g.b[1]);
    else if (near(g.a[0], b.x1)) vR += Math.abs(g.a[1] - g.b[1]);
    else if (arcs.length && len(g) <= short) strays.push(g);
    else return null;
  }
  const w = b.x1 - b.x0, h = b.y1 - b.y0;
  let radius = 0, uneven = false;   // uneven: 네 귀의 둥글기가 크게 다르다(PPTX 만 쓴다 — 한 반지름으로 그리면 수액 주머니가 원이 되었다)
  if (arcs.length) {
    // 모서리 반지름 = 직선 변이 시작하는 자리(네 변 가운데 가장 긴 변에서) — 토막 끝점이 모두 그 원호 위(±12%)여야 둥근 사각형
    const pieces = [...arcs, ...strays];
    // 두 변에 닿는 원호 위의 점(두 변까지 dx·dy)은 (r−dx)² + (r−dy)² = r² → r = dx + dy + √(2·dx·dy). 호 가운데 점들에서 잰 값의 가운데값
    //   (호 끝의 토막은 변과 거의 나란해 변의 일부로 세어진다 — 끝점으로 재면 반지름이 작게 나온다)
    const rs = [];
    for (const g of pieces) for (const p of [g.a, g.b]) {
      const dx = Math.min(Math.abs(p[0] - b.x0), Math.abs(p[0] - b.x1)), dy = Math.min(Math.abs(p[1] - b.y0), Math.abs(p[1] - b.y1));
      if (Math.min(dx, dy) > AX) rs.push(dx + dy + Math.sqrt(2 * dx * dy));
    }
    if (rs.length < 4) return null;
    rs.sort((p, q) => p - q);
    radius = rs[rs.length >> 1];
    if (radius < 30 || radius > Math.min(w, h) / 2 + AX) return null;
    for (const g of pieces) for (const p of [g.a, g.b]) {
      const cx = Math.abs(p[0] - b.x0) < Math.abs(p[0] - b.x1) ? b.x0 + radius : b.x1 - radius, cy = Math.abs(p[1] - b.y0) < Math.abs(p[1] - b.y1) ? b.y0 + radius : b.y1 - radius;
      const inCorner = (cx > p[0]) === (cx === b.x0 + radius) && (cy > p[1]) === (cy === b.y0 + radius);
      if (!inCorner) { if (Math.min(Math.abs(p[0] - b.x0), Math.abs(p[0] - b.x1), Math.abs(p[1] - b.y0), Math.abs(p[1] - b.y1)) > AX) return null; continue; }
      if (Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - radius) > Math.max(30, 0.12 * radius)) return null;
    }
    if (hTop + 2 * radius < w * 0.9 || vL + 2 * radius < h * 0.9) return null;
  } else if (curves.length) {
    const half = Math.min(w, h) / 2 + AX, corner = new Map();
    for (const g of curves) {
      const cx = Math.abs(g.a[0] - b.x0) < Math.abs(g.a[0] - b.x1) ? b.x0 : b.x1;
      const cy = Math.abs(g.a[1] - b.y0) < Math.abs(g.a[1] - b.y1) ? b.y0 : b.y1;
      const r = Math.max(Math.abs(g.a[0] - cx), Math.abs(g.a[1] - cy), Math.abs(g.b[0] - cx), Math.abs(g.b[1] - cy));
      if (r > half) return null;
      radius = Math.max(radius, r); corner.set(cx + ',' + cy, Math.max(corner.get(cx + ',' + cy) || 0, r));
    }
    uneven = corner.size === 4 && Math.min(...corner.values()) < 0.7 * radius && radius > 300;
    if (hTop + 2 * radius < w * 0.9 && radius < Math.min(w, h) * 0.49) return null;
  } else if (hTop < w * 0.9 || hBot < w * 0.9 || vL < h * 0.9 || vR < h * 0.9) return null;
  return { box: b, radius, round: arcs.length > 0, uneven };
}

// 닫힌 곡선 넷 = 타원
function ellipseOf(s) {
  if (s.segs.length < 4 || s.segs.length > 5 || s.segs.filter(g => g.t === 'C').length !== 4) return null;
  if (s.segs.some(g => g.t === 'L' && len(g) > AX)) return null;
  const b = subBox(s);
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, rx = (b.x1 - b.x0) / 2, ry = (b.y1 - b.y0) / 2;
  if (rx < 50 || ry < 50) return null;
  // 곡선 끝점이 타원 위(축 끝)인가
  let loose = false;
  for (const g of s.segs) if (g.t === 'C') {
    const e = ((g.b[0] - cx) / rx) ** 2 + ((g.b[1] - cy) / ry) ** 2;
    if (Math.abs(e - 1) > 0.08) return null;
    // [hwpx-cowork] 2026-12-30 곡선의 끝점만 보면 물방울·둥근 주머니 꼴도 타원이 된다(인포그래픽) — 가운데 점도 타원 위여야 한다. loose 표시만 단다(PPTX 가 경로 그대로 그린다 — HWPX 변환은 예전 그대로)
    const mx = (g.a[0] + 3 * g.c1[0] + 3 * g.c2[0] + g.b[0]) / 8, my = (g.a[1] + 3 * g.c1[1] + 3 * g.c2[1] + g.b[1]) / 8;
    if (Math.abs(((mx - cx) / rx) ** 2 + ((my - cy) / ry) ** 2 - 1) > 0.12) loose = true;
  }
  return loose ? { ...b, loose } : b;
}

// 점선·파선 = 같은 줄 위에 고른 틈으로 늘어선 짧은 토막들(한/글 PDF 는 점선 테두리를 토막마다 따로 그린다 — 대시 배열 없음).
// 1pt 보다 짧은 선을 버리기 전에 합친다(한/글 DASH 0.12mm 토막은 0.48pt). 자세한 조건은 아래 주석.
// 토막 6pt 이하(한/글 점선 꼴 가운데 가장 긴 LONG_DASH 토막 4.8pt — probe/mk-L.mjs 실측), 틈 0.3pt 넘게(그보다 좁으면 tidy 의 '잇기'가 한 선으로),
// 틈은 서로 비슷해야(가운데값의 ±35%, 0.4pt 여유 — 칸 모서리에서 무늬가 다시 시작해 틈이 달라지면 거기서 끊는다), 6개 넘게 이어질 때만.
// 합친 선의 dash = [토막 길이, 틈](가운데값) — 칸 테두리 종류는 hwpx.js borderOf 가 토막/굵기 비로 고른다.
function mergeDashes(rs) {
  {
    const SHORT = 600, GAP0 = 30, key = r => [r.h ? 'h' : 'v', r.color, Math.round(r.lw / 10), r.dash ? 1 : 0].join('|');
    const groups = new Map();
    for (const r of rs) {
      const L = r.h ? r.x1 - r.x0 : r.y1 - r.y0;
      if (r.dash || L > SHORT || L <= 0) continue;
      const k = key(r);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    const drop = new Set(), made = [];
    for (const list of groups.values()) {
      // 같은 자리(0.3pt 안) 줄끼리
      list.sort((a, b) => (a.h ? a.y0 - b.y0 : a.x0 - b.x0) || (a.h ? a.x0 - b.x0 : a.y0 - b.y0));
      const lanes = [];
      for (const r of list) {
        const c = r.h ? r.y0 : r.x0;
        const lane = lanes.find(l => Math.abs(l.c - c) <= 30);
        if (lane) lane.items.push(r); else lanes.push({ c, items: [r] });
      }
      for (const lane of lanes) {
        const it = lane.items.sort((a, b) => (a.h ? a.x0 - b.x0 : a.y0 - b.y0));
        const s0 = r => (r.h ? r.x0 : r.y0), s1 = r => (r.h ? r.x1 : r.y1);
        let chain = [], dups = [];
        const flush = () => {
          if (chain.length >= 6) {
            const lens = chain.map(r => s1(r) - s0(r)).sort((a, b) => a - b), gaps = chain.slice(1).map((r, i) => s0(r) - s1(chain[i])).sort((a, b) => a - b);
            const f = chain[0], last = chain.at(-1), mid = chain.reduce((n, r) => n + (r.h ? r.y0 : r.x0), 0) / chain.length;
            const dash = [lens[lens.length >> 1], gaps[gaps.length >> 1]];
            made.push(f.h ? { ...f, x0: f.x0, x1: last.x1, y0: mid, y1: mid, dash, z: Math.max(...chain.map(r => r.z)) }
              : { ...f, y0: f.y0, y1: last.y1, x0: mid, x1: mid, dash, z: Math.max(...chain.map(r => r.z)) });
            for (const r of chain) drop.add(r);
            for (const r of dups) drop.add(r);
          }
          chain = []; dups = [];
        };
        for (const r of it) {
          if (!chain.length) { chain.push(r); continue; }
          const prev = chain.at(-1), gap = s0(r) - s1(prev);
          // 같은 토막을 두 번 그린 것(이웃한 두 칸이 같은 변을 따로 그린다)은 하나로
          if (Math.abs(s0(r) - s0(prev)) <= 10 && Math.abs(s1(r) - s1(prev)) <= 10) { dups.push(r); continue; }
          const gaps = chain.slice(1).map((q, i) => s0(q) - s1(chain[i]));
          const ref = gaps.length ? gaps.slice().sort((a, b) => a - b)[gaps.length >> 1] : null;
          const ok = gap > GAP0 && gap <= Math.max(3 * (s1(prev) - s0(prev)), 400) && (ref == null || Math.abs(gap - ref) <= Math.max(40, 0.35 * ref));
          if (ok) chain.push(r); else { flush(); chain.push(r); }
        }
        flush();
      }
    }
    if (drop.size) { for (let i = rs.length - 1; i >= 0; i--) if (drop.has(rs[i])) rs.splice(i, 1); rs.push(...made); }
  }
  return rs;
}

/**
 * 경로 목록 → { rules, boxes, diags, shapes, arts }.
 *  rules:  { h:true|false, x0,y0,x1,y1(중심선), lw, color, dash, z, src }
 *  boxes:  { x0,y0,x1,y1, fill, stroke, lw, radius, alpha, z, src }
 *  diags:  { x0,y0,x1,y1, lw, color, z, src }
 *  shapes: { kind:'ellipse'|'polygon', box, pts?, fill, stroke, lw, z, src }
 *  arts:   경로 그대로(src)
 */
export function classify(paths, page) {
  const rules = [], boxes = [], diags = [], shapes = [], arts = [];
  for (const p of paths) {
    if (p.alpha === 0) continue;
    if (p.pattern === 2 || (p.pattern === 1 && !p.stroke)) { arts.push(p); continue; }     // 음영·무늬 칠
    if (!p.subs.length) continue;
    const out = { rules: [], boxes: [], diags: [], shapes: [] };
    let ok = true;
    // [hwpx-cowork] 2026-12-28 네모 안에 네모를 뚫은 채움(짝홀 규칙 또는 반대로 감은 두 네모) = 속이 빈 테두리 — 둘을 따로 상자로 보면 속까지 칠한 네모가 되어 그림을 덮는다(시험 문서 68쪽 도식 테두리)
    if (p.fill && p.subs.length === 2) {
      const [u, v] = p.subs.map(rectOf), turn = s => s.segs.reduce((t, g) => t + g.a[0] * g.b[1] - g.b[0] * g.a[1], 0);
      if (u && v) {
        const [o, i] = u.box.x1 - u.box.x0 >= v.box.x1 - v.box.x0 ? [u.box, v.box] : [v.box, u.box];
        const gaps = [i.x0 - o.x0, i.y0 - o.y0, o.x1 - i.x1, o.y1 - i.y1], wide = Math.max(...gaps);
        if (Math.min(...gaps) >= -5 && wide > 0 && wide <= 600 && i.x1 - i.x0 > 3 * wide && i.y1 - i.y0 > 3 * wide && (p.even || turn(p.subs[0]) * turn(p.subs[1]) < 0)) {
          boxes.push({ x0: (o.x0 + i.x0) / 2, y0: (o.y0 + i.y0) / 2, x1: (o.x1 + i.x1) / 2, y1: (o.y1 + i.y1) / 2, fill: null, stroke: p.fill, lw: Math.max(wide, p.stroke ? p.lw : 0, 10), dash: null, radius: 0, round: false, ...((o === u.box ? u : v).radius ? { ring: Math.max(1, (o === u.box ? u : v).radius - wide / 2) } : {}), alpha: p.alpha, z: p.z, clip: p.clip, src: p });   // ring: 고리의 둥근 모서리(PPTX 만 쓴다 — HWPX 는 예전 그대로 네모)
          continue;
        }
      }
    }
    // [hwpx-cowork] 2026-12-29 네모로만 된 글자 윤곽('므'·'미' — ㅁ 의 안쪽 네모는 반대로 감은 구멍): 낱낱의 상자로 보면 구멍까지 칠한 검은 네모가 된다 — 경로 그대로 그린다
    if (p.fill && p.subs.length >= 2) {
      const rs = p.subs.map(rectOf), turn = s => s.segs.reduce((t, g) => t + g.a[0] * g.b[1] - g.b[0] * g.a[1], 0);
      const hole = rs.some((u, i) => u && rs.some((v, j) => v && j !== i && u.box.x0 > v.box.x0 + 5 && u.box.y0 > v.box.y0 + 5 && u.box.x1 < v.box.x1 - 5 && u.box.y1 < v.box.y1 - 5 && (p.even || turn(p.subs[i]) * turn(p.subs[j]) < 0)));
      if (hole) { arts.push(p); continue; }
    }
    for (const s of p.subs) {
      const r = rectOf(s);
      if (r) {
        const { box, radius, round } = r, w = box.x1 - box.x0, h = box.y1 - box.y0;
        if (p.fill && !p.stroke && Math.min(w, h) <= THIN && Math.max(w, h) >= 2.5 * Math.min(w, h) && !radius) {
          // 가는 채운 사각 = 선
          if (w >= h) out.rules.push({ h: true, x0: box.x0, x1: box.x1, y0: (box.y0 + box.y1) / 2, y1: (box.y0 + box.y1) / 2, lw: h, color: p.fill, dash: null });
          else out.rules.push({ h: false, y0: box.y0, y1: box.y1, x0: (box.x0 + box.x1) / 2, x1: (box.x0 + box.x1) / 2, lw: w, color: p.fill, dash: null });
        } else if (Math.min(w, h) <= AX && p.stroke) {
          // 납작한 선 사각 = 선
          if (w >= h) out.rules.push({ h: true, x0: box.x0, x1: box.x1, y0: box.y0, y1: box.y0, lw: p.lw, color: p.stroke, dash: p.dash });
          else out.rules.push({ h: false, y0: box.y0, y1: box.y1, x0: box.x0, x1: box.x0, lw: p.lw, color: p.stroke, dash: p.dash });
        } else if (p.fill || p.stroke) {
          // sq: 둥근 상자의 네 귀(왼위·오위·오아래·왼아래) 가운데 각진 귀 — 오른쪽만 둥근 탭(PPTX 만 쓴다)
          const sq = radius ? [[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1]].map(([x, y]) => s.segs.some(g => [g.a, g.b].some(q => Math.abs(q[0] - x) <= AX && Math.abs(q[1] - y) <= AX))) : [];
          out.boxes.push({ ...box, fill: p.fill, stroke: p.stroke, lw: p.stroke ? p.lw : 0, dash: p.dash, radius, round, ...(sq.includes(true) ? { sq } : {}), ...(r.uneven ? { uneven: true } : {}), alpha: p.alpha });
        }
        continue;
      }
      // 열린 꺾은선(축 나란한 마디만) = 선 여러 개, 사선 한 마디 = 대각선
      if (p.stroke && !p.fill && s.segs.every(g => g.t === 'L')) {
        const segs = s.segs.filter(g => len(g) > 1);
        if (segs.length && segs.every(isAxis)) {
          for (const g of segs) {
            const horiz = Math.abs(g.a[1] - g.b[1]) <= AX;
            if (horiz) out.rules.push({ h: true, x0: Math.min(g.a[0], g.b[0]), x1: Math.max(g.a[0], g.b[0]), y0: (g.a[1] + g.b[1]) / 2, y1: (g.a[1] + g.b[1]) / 2, lw: p.lw, color: p.stroke, dash: p.dash });
            else out.rules.push({ h: false, y0: Math.min(g.a[1], g.b[1]), y1: Math.max(g.a[1], g.b[1]), x0: (g.a[0] + g.b[0]) / 2, x1: (g.a[0] + g.b[0]) / 2, lw: p.lw, color: p.stroke, dash: p.dash });
          }
          continue;
        }
        if (segs.length === 1) { const g = segs[0]; out.diags.push({ x0: g.a[0], y0: g.a[1], x1: g.b[0], y1: g.b[1], lw: p.lw, color: p.stroke, dash: p.dash }); continue; }
      }
      // 가는 닫힌 사각(평행사변형)을 선으로 그린 사선 = 대각선 하나(한/글 PDF 의 칸 대각선 — 시험 문서 3·47쪽: 두께 0.14pt 평행사변형 둘)
      if ((p.stroke || p.fill) && s.segs.every(g => g.t === 'L') && s.segs.length >= 3 && s.segs.length <= 5) {
        const vs = [s.segs[0].a, ...s.segs.map(g => g.b)];
        let A = vs[0], B = vs[0], far = 0;
        for (const u of vs) for (const v of vs) { const d = Math.hypot(u[0] - v[0], u[1] - v[1]); if (d > far) { far = d; A = u; B = v; } }
        const ux = (B[0] - A[0]) / (far || 1), uy = (B[1] - A[1]) / (far || 1);
        const thick = Math.max(...vs.map(v => Math.abs((v[0] - A[0]) * uy - (v[1] - A[1]) * ux)));
        if (far >= 1000 && thick <= 100 && Math.abs(ux) > 0.05 && Math.abs(uy) > 0.05) {
          const ends = [[], []];
          for (const v of vs) ends[((v[0] - A[0]) * ux + (v[1] - A[1]) * uy) < far / 2 ? 0 : 1].push(v);
          const avg = l => [l.reduce((n, v) => n + v[0], 0) / l.length, l.reduce((n, v) => n + v[1], 0) / l.length];
          const [a, b] = ends.map(avg);
          const twin = out.diags.find(d => Math.hypot(d.x0 - a[0], d.y0 - a[1]) < 60 && Math.hypot(d.x1 - b[0], d.y1 - b[1]) < 60);
          if (!twin)
            // bent: 닫히지 않은 꺾은선(거의 곧은 그래프 선)은 사각형이 아니다 — 두 끝의 평균을 이은 곧은 선이 되어 그래프의 첫·끝 마디가 사라졌다(대학도서관 통계 '소장 책 수의 변화'). PPTX 만 경로 그대로 그린다
            out.diags.push({ x0: a[0], y0: a[1], x1: b[0], y1: b[1], ...(!s.closed && !p.fill && s.segs.length > 1 ? { bent: true } : {}), lw: (p.stroke ? p.lw : 0) + thick, thick, color: p.stroke || p.fill, dash: p.stroke ? p.dash : null });
          else if (!twin.double && twin.thick != null) {
            // [hwpx-cowork] 2026-12-18 나란한 가는 평행사변형 둘 = 한/글 '얇은 이중선' 대각선(시험 문서 3쪽 정답 DOUBLE_SLIM 0.12 mm) —
            //   두 가운데 줄 사이가 선 두께보다 벌어져 있으면 이중선, 굵기 = 채운 두 평행사변형 바깥 가장자리 사이(가는 외곽선 빼고 — 3쪽 22.8 + 13 HU = 0.126 mm → 0.12 mm)
            const tl = Math.hypot(twin.x1 - twin.x0, twin.y1 - twin.y0) || 1;
            const sep = Math.abs((twin.x1 - twin.x0) * ((a[1] + b[1]) / 2 - (twin.y0 + twin.y1) / 2) - (twin.y1 - twin.y0) * ((a[0] + b[0]) / 2 - (twin.x0 + twin.x1) / 2)) / tl;
            if (sep > 0.5 * twin.lw && sep <= 4 * twin.lw) { twin.lw = sep + (thick + twin.thick) / 2; twin.double = true; }
          }
          continue;
        }
      }
      const e = ellipseOf(s);
      if (e && p.subs.length === 1) { out.shapes.push({ kind: 'ellipse', ...(e.loose ? { loose: true } : {}), box: { x0: e.x0, y0: e.y0, x1: e.x1, y1: e.y1 }, fill: p.fill, stroke: p.stroke, lw: p.stroke ? p.lw : 0 }); continue; }
      if (p.subs.length === 1 && s.segs.every(g => g.t === 'L') && s.segs.length >= 3 && s.segs.length <= 16 && (s.closed || p.fill)) {
        out.shapes.push({ kind: 'polygon', box: subBox(s), pts: [s.segs[0].a, ...s.segs.map(g => g.b)], fill: p.fill, stroke: p.stroke, lw: p.stroke ? p.lw : 0 });
        continue;
      }
      ok = false; break;
    }
    // [hwpx-cowork] 2026-12-28 오림으로 1/10 넘게 잘린 타원·다각형은 그 모양 개체로 내면 오림 밖까지 보인다 — 오린 그림으로(통계표 소제목 띠의 동심원 그러데이션). vis = 보이는 상자
    if (ok && p.clip && out.shapes.length) {
      const c = p.clip, b = p.box, v = { x0: Math.max(b.x0, c.x0), y0: Math.max(b.y0, c.y0), x1: Math.min(b.x1, c.x1), y1: Math.min(b.y1, c.y1) };
      if ((b.x1 - b.x0) * (b.y1 - b.y0) > 0 && Math.max(0, v.x1 - v.x0) * Math.max(0, v.y1 - v.y0) < 0.9 * (b.x1 - b.x0) * (b.y1 - b.y0)) { if (v.x1 > v.x0 && v.y1 > v.y0) arts.push({ ...p, vis: v }); continue; }
    }
    if (!ok) { arts.push(p); continue; }
    for (const [k, list] of Object.entries(out)) for (const o of list) ({ rules, boxes, diags, shapes })[k].push({ ...o, z: p.z, clip: p.clip, src: p });
  }
  // 오림 밖으로 나간 선·상자는 오림 안으로 줄인다
  const cut = (o, c) => {
    if (!c) return true;
    const x0 = Math.max(o.x0, c.x0), x1 = Math.min(o.x1, c.x1), y0 = Math.max(o.y0, c.y0), y1 = Math.min(o.y1, c.y1);
    if (x1 < x0 - 1 || y1 < y0 - 1) return false;
    o.x0 = x0; o.x1 = Math.max(x0, x1); o.y0 = y0; o.y1 = Math.max(y0, y1);
    return true;
  };
  const keep = list => list.filter(o => cut(o, o.clip));
  // 쪽 전체를 덮는 흰 바탕은 종이다
  const paper = b => b.fill === '#FFFFFF' && !b.stroke && b.x0 <= 100 && b.y0 <= 100 && b.x1 >= page.width - 100 && b.y1 >= page.height - 100;
  return { rules: mergeDashes(keep(rules)).filter(r => (r.h ? r.x1 - r.x0 : r.y1 - r.y0) >= 100), boxes: keep(boxes).filter(b => !paper(b)), diags, shapes, arts };
}

/**
 * 사선 묶음에서 빗금 무늬를 찾는다: 같은 색·같은 기울기의 나란한 사선이 고르게 4줄 넘게 = 빗금 하나.
 * 돌려줌 { hatches:[{x0,y0,x1,y1, style:'SLASH'|'BACK_SLASH'|'CROSS_DIAGONAL', color, z, members}], rest:[남은 사선] }
 */
export function findHatches(diags) {
  const groups = new Map();
  for (const d of diags) {
    const dx = d.x1 - d.x0, dy = d.y1 - d.y0;
    const ang = Math.round(Math.atan2(dy, dx) * 180 / Math.PI);
    const a = ((ang % 180) + 180) % 180;                       // 0..179
    if (Math.abs(a - 45) > 12 && Math.abs(a - 135) > 12) continue;
    const c = d.clip ? `${Math.round(d.clip.x0 / 50)},${Math.round(d.clip.y0 / 50)},${Math.round(d.clip.x1 / 50)},${Math.round(d.clip.y1 / 50)}` : '';
    const key = `${d.color}|${a < 90 ? 'B' : 'S'}|${c}`;       // y 아래로: 45° = ＼(BACK_SLASH), 135° = ／(SLASH)
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  const hatches = [], used = new Set();
  for (const [key, list] of groups) {
    if (list.length < 4) continue;
    // 서로 가까운 것끼리(오림이 없을 때 여러 빗금 영역이 한 열쇠에 섞인다)
    const sorted = [...list].sort((p, q) => (p.x0 + p.x1 + p.y0 + p.y1) - (q.x0 + q.x1 + q.y0 + q.y1));
    let cur = [];
    const flush = () => {
      if (cur.length >= 4) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const d of cur) { x0 = Math.min(x0, d.x0, d.x1); x1 = Math.max(x1, d.x0, d.x1); y0 = Math.min(y0, d.y0, d.y1); y1 = Math.max(y1, d.y0, d.y1); }
        const c = cur[0].clip;
        if (c) { x0 = Math.max(x0, c.x0); y0 = Math.max(y0, c.y0); x1 = Math.min(x1, c.x1); y1 = Math.min(y1, c.y1); }
        hatches.push({ x0, y0, x1, y1, style: key.split('|')[1] === 'B' ? 'SLASH' : 'BACK_SLASH', color: cur[0].color, z: cur[0].z, members: cur });
        for (const d of cur) used.add(d);
      }
      cur = [];
    };
    for (const d of sorted) {
      const last = cur.at(-1);
      if (last && Math.abs((d.x0 + d.x1 + d.y0 + d.y1) - (last.x0 + last.x1 + last.y0 + last.y1)) > 6000) flush();
      cur.push(d);
    }
    flush();
  }
  // 같은 자리의 ／ 와 ＼ = 교차 빗금
  for (let i = 0; i < hatches.length; i++) for (let j = i + 1; j < hatches.length; j++) {
    const a = hatches[i], b = hatches[j];
    if (a.style !== b.style && !a.gone && !b.gone && Math.abs(a.x0 - b.x0) < 300 && Math.abs(a.y0 - b.y0) < 300 && Math.abs(a.x1 - b.x1) < 300 && Math.abs(a.y1 - b.y1) < 300) {
      a.style = 'CROSS_DIAGONAL'; a.members.push(...b.members); b.gone = true;
    }
  }
  return { hatches: hatches.filter(h => !h.gone), rest: diags.filter(d => !used.has(d)) };
}

/** 상자 묶기: 상자 a 를 얼마간 넓혀 b 와 겹치는가 */
export const touches = (a, b, pad = 0) => a.x0 - pad <= b.x1 && b.x0 - pad <= a.x1 && a.y0 - pad <= b.y1 && b.y0 - pad <= a.y1;

/** 가까운 것끼리 덩이로(union-find) — items 는 { x0,y0,x1,y1 } */
export function clusters(items, pad) {
  const parent = items.map((_, i) => i);
  const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const order = items.map((_, i) => i).sort((a, b) => items[a].x0 - items[b].x0);
  for (let i = 0; i < order.length; i++) {
    const a = items[order[i]];
    for (let j = i + 1; j < order.length; j++) {
      const b = items[order[j]];
      if (b.x0 - pad > a.x1) break;
      if (touches(a, b, pad)) parent[find(order[i])] = find(order[j]);
    }
  }
  const out = new Map();
  items.forEach((it, i) => { const r = find(i); if (!out.has(r)) out.set(r, []); out.get(r).push(it); });
  return [...out.values()];
}

/**
 * [hwpx-cowork] 2026-12-29 덩이 가운데 그린 사진: 사진 뒤에 그려 사진 위에 놓인 것이 있으면 사진 앞뒤로 덩이를 나눈다 — 한 덩이는 맨 먼저 그린 차례에 놓여
 * 사진 위의 판·글자가 사진 밑으로 들어갔다(소개 슬라이드 차례·장 표지의 흰 판, 4쪽 그림자가 화면을 덮음). zOf(i) = 조각의 그리기 차례
 */
export function splitByImages(grp, images, zOf = i => i.d.z ?? 0, gap = 250) {
  const zs = grp.map(zOf), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const cuts = images.filter(im => im.bin && im.z > z0 && im.z < z1 && grp.some((i, k) => {
    const b = im.clip ? { x0: Math.max(im.box.x0, im.clip.x0), y0: Math.max(im.box.y0, im.clip.y0), x1: Math.min(im.box.x1, im.clip.x1), y1: Math.min(im.box.y1, im.clip.y1) } : im.box;
    return zs[k] > im.z && Math.min(i.x1, b.x1) - Math.max(i.x0, b.x0) > 50 && Math.min(i.y1, b.y1) - Math.max(i.y0, b.y0) > 50; })).map(im => im.z);
  if (!cuts.length) return [grp];
  const at = i => cuts.filter(z => z < zOf(i)).length;
  return [...Array(cuts.length + 1).keys()].map(k => grp.filter(i => at(i) === k)).filter(l => l.length).flatMap(l => clusters(l, gap));
}

/**
 * [hwpx-cowork] 2026-12-30 윤곽으로 그린 글(글자가 하나도 없는 PDF)은 낱말마다 한 덩이라, 15쪽 발표 자료가 그림 1,114개가 되어 한/글 인쇄에 5분이 걸렸다. 한 쪽에 글 같은 덩이가 열 넘으면 줄로, 줄은 문단으로 묶는다.
 *   묶은 자리 안에 다른 덩이·사진·글줄이 사이 차례로 끼면 묶지 않는다(겹침이 바뀐다). groups = 덩이([{ x0, y0, x1, y1, d }])의 목록, homeOf(상자) = 들어 있는 표(없으면 null)
 */
export function joinWords(groups, { images = [], lines = [], homeOf = () => null } = {}) {
  const info = g => { const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity }; for (const i of g) { b.x0 = Math.min(b.x0, i.x0); b.y0 = Math.min(b.y0, i.y0); b.x1 = Math.max(b.x1, i.x1); b.y1 = Math.max(b.y1, i.y1); const z = i.d.z ?? 0; b.z0 = Math.min(b.z0, z); b.z1 = Math.max(b.z1, z); } return b; };
  const wordy = (g, b) => b.y1 - b.y0 <= 4000 && b.x1 - b.x0 <= 45000 && g.every(i => i.d.kind === 'art' && i.d.path?.fill && !i.d.path.stroke && !i.d.path.grad && !i.d.path.pattern);
  const all = groups.map(g => { const b = info(g); return { g, b, word: wordy(g, b), h: b.y1 - b.y0 }; }); if (all.filter(o => o.word).length <= 10) return groups;
  const lap = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 20 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 20;
  const pics = images.map(im => ({ ...(im.clip || im.box), z0: im.z, z1: im.z })), text = lines.map(l => ({ x0: l.x0, x1: l.x1, y0: l.y - 0.8 * l.size, y1: l.y + 0.2 * l.size }));
  let live = all.filter(o => o.word).sort((a, b) => a.b.y0 - b.b.y0 || a.b.x0 - b.b.x0); const rest = all.filter(o => !o.word);
  const pass = (near, wide) => {
    for (let again = true; again;) {
      again = false;
      for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
        const a = live[i], c = live[j]; if (c.b.y0 > a.b.y1 + 4000) break; if (!near(a, c)) continue;
        const u = { x0: Math.min(a.b.x0, c.b.x0), y0: Math.min(a.b.y0, c.b.y0), x1: Math.max(a.b.x1, c.b.x1), y1: Math.max(a.b.y1, c.b.y1), z0: Math.min(a.b.z0, c.b.z0), z1: Math.max(a.b.z1, c.b.z1) };
        if (u.x1 - u.x0 > 60000 || u.y1 - u.y0 > wide || homeOf(a.b) !== homeOf(c.b)) continue;
        const between = q => q.z1 > u.z0 && q.z0 < u.z1 && lap(u, q); if ([...rest, ...live].some(o => o !== a && o !== c && between(o.b)) || pics.some(between) || text.some(q => lap(u, q))) continue;
        live[i] = { g: [...a.g, ...c.g], b: u, word: true, h: Math.max(a.h, c.h), rows: true }; live.splice(j, 1); again = true; j--;
      }
    }
  };
  pass((a, c) => { const v = Math.min(a.b.y1, c.b.y1) - Math.max(a.b.y0, c.b.y0), gap = Math.max(a.b.x0, c.b.x0) - Math.min(a.b.x1, c.b.x1); return v >= 0.4 * Math.min(a.h, c.h) && gap <= 1.5 * Math.max(a.h, c.h, 700) && Math.max(a.h, c.h) <= 4 * Math.min(a.h, c.h) + 400; }, 4500);
  for (const o of live) o.h = o.b.y1 - o.b.y0;
  pass((a, c) => { const gap = Math.max(a.b.y0, c.b.y0) - Math.min(a.b.y1, c.b.y1), over = Math.min(a.b.x1, c.b.x1) - Math.max(a.b.x0, c.b.x0); return gap <= 1.3 * Math.min(a.h, c.h) && over >= 0.5 * Math.min(a.b.x1 - a.b.x0, c.b.x1 - c.b.x0); }, 30000);
  return [...rest, ...live].map(o => { if (o.rows) o.g.words = true; return o.g; });
}

// ---------- 그림 덩이 → SVG ----------
const n = v => +(v / 100).toFixed(2);
function pathData(p, ox, oy) {
  let d = '';
  for (const s of p.subs) {
    const a = s.segs[0].a;
    d += `M${n(a[0] - ox)} ${n(a[1] - oy)}`;
    for (const g of s.segs) {
      if (g.t === 'L') d += `L${n(g.b[0] - ox)} ${n(g.b[1] - oy)}`;
      else d += `C${n(g.c1[0] - ox)} ${n(g.c1[1] - oy)} ${n(g.c2[0] - ox)} ${n(g.c2[1] - oy)} ${n(g.b[0] - ox)} ${n(g.b[1] - oy)}`;
    }
    if (s.closed) d += 'Z';
  }
  return d;
}

// 오림 셈(artSvg·layerRuns 가 함께 쓴다). POLYS = 오림 모양 → 꺾은 점들(오림 하나를 도형 수천 개가 함께 받는다 — 도형마다 다시 펴지 않는다)
const POLYS = new WeakMap();
function clipTools(box) {
  //   오림은 같은 모양을 매번 새로 거는 PDF 가 흔하다 — 물건이 아니라 모양(경로 글)으로 견준다
  const shape = new Map(), keyOf = v => { if (!v.subs) return v; if (!shape.has(v)) shape.set(v, (v.even ? 'e' : 'n') + pathData(v, box.x0, box.y0)); return shape.get(v); };
  const same = (a, b) => (a || null) === (b || null) || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i] || keyOf(v) === keyOf(b[i])));
  // 네모 오림: 경로가 그 안에 다 들거나 오림이 그림 상자를 다 품으면 걸 필요가 없다
  const cutOf = p => { const c = p.clip, b = p.box, pad = p.stroke ? (p.lw || 0) / 2 : 0; if (!c || (c.x0 <= b.x0 - pad + 1 && c.y0 <= b.y0 - pad + 1 && c.x1 >= b.x1 + pad - 1 && c.y1 >= b.y1 + pad - 1) || (c.x0 <= box.x0 + 1 && c.y0 <= box.y0 + 1 && c.x1 >= box.x1 - 1 && c.y1 >= box.y1 - 1)) return null; return c; };
  // 경로가 오림 안에 통째로 들면 그 오림은 걸지 않는다 — 걸 때마다 그림 크기의 층을 새로 만든다(시험 문서 태양풍 한 장에 15초)
  const polysOf = c => { if (!POLYS.has(c)) POLYS.set(c, c.subs.map(s => { const o = [s.segs[0].a]; for (const g of s.segs) { if (g.t === 'C') for (let i = 1; i <= 8; i++) { const t = i / 8, u = 1 - t; o.push([u * u * u * g.a[0] + 3 * u * u * t * g.c1[0] + 3 * u * t * t * g.c2[0] + t * t * t * g.b[0], u * u * u * g.a[1] + 3 * u * u * t * g.c1[1] + 3 * u * t * t * g.c2[1] + t * t * t * g.b[1]]); } else o.push(g.b); } return o; })); return POLYS.get(c); };
  const holds = (c, p) => {
    const pad = (p.stroke ? (p.lw || 0) / 2 : 0) + 20, b = p.subs.length ? { x0: p.box.x0 - pad, y0: p.box.y0 - pad, x1: p.box.x1 + pad, y1: p.box.y1 + pad } : p.box, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2; let wind = 0;
    for (const q of polysOf(c)) for (let i = 0; i < q.length; i++) {
      const u = q[i], v = q[(i + 1) % q.length];
      // 변이 상자에 닿으면(Liang–Barsky) 걸어야 한다
      let t0 = 0, t1 = 1; const dx = v[0] - u[0], dy = v[1] - u[1]; let hit = true;
      for (const [d, e] of [[-dx, u[0] - b.x0], [dx, b.x1 - u[0]], [-dy, u[1] - b.y0], [dy, b.y1 - u[1]]]) { if (!d) { if (e < 0) { hit = false; break; } } else { const t = e / d; if (d < 0) { if (t > t1) { hit = false; break; } if (t > t0) t0 = t; } else { if (t < t0) { hit = false; break; } if (t < t1) t1 = t; } } }
      if (hit) return false;
      if ((u[1] <= cy) !== (v[1] <= cy) && u[0] + (cy - u[1]) / (v[1] - u[1]) * dx > cx) wind += c.even ? 1 : v[1] > u[1] ? 1 : -1;
    }
    return c.even ? !!(wind & 1) : wind !== 0;
  };
  return { cutOf, holds, keyOf, same };
}
/** [hwpx-cowork] 2026-12-30 경로를 그린 차례의 토막으로: 층(오림·가림·묶음 투명도)이 드는 토막과 그냥 칠하는 토막. 그림 엔진은 층마다 그림 전체 크기를 새로 만들므로, 토막을 제 자리만큼만 그려 합치면 빠르다(pptx.js rasterArt) */
export function layerRuns(paths, box) {
  const { cutOf, holds, same } = clipTools(box), out = []; let cur = null;
  for (const p of [...paths].sort((a, b) => a.z - b.z)) {
    const l = p.clipSubs && (p.grad || p.clipOn) ? p.clipSubs.filter(c => !holds(c, p)) : [], cs = l.length ? l : null, r = p.subs.length ? cutOf(p) : null, rk = r ? [r.x0, r.y0, r.x1, r.y1].map(Math.round).join() : '', layer = !!(cs || r || p.veils || p.fades || p.grad?.mask);
    if (!cur || cur.rk !== rk || !same(cur.cs, cs) || !same(cur.vs, p.veils) || !same(cur.fs, p.fades)) out.push(cur = { rk, cs, vs: p.veils || null, fs: p.fades || null, layer, paths: [] });
    cur.paths.push(p);
  }
  return out;
}
/** [hwpx-cowork] 2026-12-30 그물 꼴 그러데이션 → RGBA 화소(상자 b 를 pt 마다 px 화소로). 세모마다 꼭짓점 색을 고르게 섞는다 */
export function meshPixels(mesh, b, px = 2) {
  const W = Math.max(1, Math.min(2000, Math.ceil((b.x1 - b.x0) / 100 * px))), H = Math.max(1, Math.min(2000, Math.ceil((b.y1 - b.y0) / 100 * px))), out = new Uint8Array(W * H * 4), { xy, rgba, m } = mesh;
  const sx = W / (b.x1 - b.x0), sy = H / (b.y1 - b.y0), at = i => [(m[0] * xy[i * 2] + m[2] * xy[i * 2 + 1] + m[4] - b.x0) * sx, (m[1] * xy[i * 2] + m[3] * xy[i * 2 + 1] + m[5] - b.y0) * sy];
  for (let t = 0; t + 2 < xy.length / 2; t += 3) {
    const p = at(t), q = at(t + 1), r = at(t + 2), det = (q[1] - r[1]) * (p[0] - r[0]) + (r[0] - q[0]) * (p[1] - r[1]); if (!det) continue;
    const y0 = Math.max(0, Math.floor(Math.min(p[1], q[1], r[1]) - 0.5)), y1 = Math.min(H - 1, Math.ceil(Math.max(p[1], q[1], r[1]))), x0 = Math.max(0, Math.floor(Math.min(p[0], q[0], r[0]) - 0.5)), x1 = Math.min(W - 1, Math.ceil(Math.max(p[0], q[0], r[0])));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const u = ((q[1] - r[1]) * (x + 0.5 - r[0]) + (r[0] - q[0]) * (y + 0.5 - r[1])) / det, v = ((r[1] - p[1]) * (x + 0.5 - r[0]) + (p[0] - r[0]) * (y + 0.5 - r[1])) / det, w = 1 - u - v; if (u < -0.02 || v < -0.02 || w < -0.02) continue;
      const o = (y * W + x) * 4; for (let k = 0; k < 3; k++) out[o + k] = Math.max(0, Math.min(255, rgba[t * 4 + k] * u + rgba[t * 4 + 4 + k] * v + rgba[t * 4 + 8 + k] * w)); out[o + 3] = 255;
    }
  }
  return { width: W, height: H, rgba: out };
}
/** 곡선 → 꺾은 점들(끝점까지, 시작점 빼고). tol = 어긋나도 되는 거리 */
function bend(g, tol) {
  if (g.t !== 'C') return [g.b];
  const d = Math.max(Math.hypot(g.a[0] - 2 * g.c1[0] + g.c2[0], g.a[1] - 2 * g.c1[1] + g.c2[1]), Math.hypot(g.c1[0] - 2 * g.c2[0] + g.b[0], g.c1[1] - 2 * g.c2[1] + g.b[1])), n = Math.max(1, Math.min(400, Math.ceil(Math.sqrt(0.75 * d / tol)))), o = [];
  for (let i = 1; i <= n; i++) { const t = i / n, u = 1 - t; o.push(i === n ? g.b : [u * u * u * g.a[0] + 3 * u * u * t * g.c1[0] + 3 * u * t * t * g.c2[0] + t * t * t * g.b[0], u * u * u * g.a[1] + 3 * u * u * t * g.c1[1] + 3 * u * t * t * g.c2[1] + t * t * t * g.b[1]]); }
  return o;
}
const loop = pts => ({ closed: true, segs: pts.map((a, i) => ({ t: 'L', a, b: pts[(i + 1) % pts.length] })) });
/** [hwpx-cowork] 2026-12-30 칠할 부분 경로들을 볼록한 다각형(poly) 안쪽만 남긴다(Sutherland–Hodgman — 다각형 안의 감은 수는 바뀌지 않아 짝홀·감기 규칙이 그대로다). 다각형에 걸리지 않는 것은 받은 그대로 */
export function cutSubs(subs, poly, tol) {
  let area = 0; poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length]; area += a[0] * b[1] - b[0] * a[1]; }); if (!area) return [];
  const edges = poly.map((a, i) => { const b = poly[(i + 1) % poly.length], s = area > 0 ? 1 : -1; return [a, [-(b[1] - a[1]) * s, (b[0] - a[0]) * s]]; }).filter(([, q]) => q[0] || q[1]), side = ([a, q], p) => (p[0] - a[0]) * q[0] + (p[1] - a[1]) * q[1], out = [];
  for (const s of subs) {
    const all = s.segs.flatMap(g => (g.t === 'C' ? [g.a, g.c1, g.c2, g.b] : [g.a, g.b])); if (!all.length || edges.some(e => all.every(p => side(e, p) < 0))) continue;
    const cross = edges.filter(e => all.some(p => side(e, p) < 0)); if (!cross.length) { out.push(s); continue; }
    let l = [s.segs[0].a, ...s.segs.flatMap(g => bend(g, tol))];
    for (const e of cross) { const o = []; for (let i = 0; i < l.length; i++) { const a = l[i], b = l[(i + 1) % l.length], u = side(e, a), v = side(e, b); if (u >= 0) o.push(a); if ((u >= 0) !== (v >= 0)) { const t = u / (u - v); o.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); } } l = o; if (l.length < 3) break; }
    if (l.length >= 3) out.push(loop(l));
  }
  return out;
}
/** 그은 선을 네모 r 안의 토막들로 → [{ sub, at(그 토막이 시작하는 자리까지의 길이) }] */
function cutLine(s, r, tol) {
  const l = [s.segs[0].a, ...s.segs.flatMap(g => bend(g, tol))], out = []; let cur = null, len = 0, cuts = 0;
  for (let i = 0; i + 1 < l.length; i++) {
    const a = l[i], b = l[i + 1], dx = b[0] - a[0], dy = b[1] - a[1]; let t0 = 0, t1 = 1;
    for (const [d, e] of [[-dx, a[0] - r.x0], [dx, r.x1 - a[0]], [-dy, a[1] - r.y0], [dy, r.y1 - a[1]]]) { if (!d) { if (e < 0) t1 = -1; } else if (d < 0) t0 = Math.max(t0, e / d); else t1 = Math.min(t1, e / d); }
    const size = Math.hypot(dx, dy), at = t => [a[0] + dx * t, a[1] + dy * t];
    if (t0 > t1) { cur = null; cuts++; } else { if (!cur || t0 > 0) { cur = { pts: [t0 > 0 ? at(t0) : a], at: len + size * t0 }; out.push(cur); } cur.pts.push(t1 < 1 ? at(t1) : b); if (t0 > 0) cuts++; if (t1 < 1) { cur = null; cuts++; } }
    len += size;
  }
  if (!cuts) return [{ sub: s, at: 0 }];
  if (s.closed && cur && out.length > 1 && out[0].at === 0) { cur.pts.push(...out[0].pts.slice(1)); out.shift(); }   // 닫힌 선은 처음과 끝이 이어진다
  return out.map(o => ({ sub: { closed: false, segs: o.pts.slice(1).map((b, i) => ({ t: 'L', a: o.pts[i], b })) }, at: o.at }));
}
/** [hwpx-cowork] 2026-12-30 그림 상자 밖으로 멀리 뻗은 경로를 여백(폭·높이의 0.4배, 굵은 선은 그 2.5배)까지만 남긴다. 그림 엔진(resvg)은 층(오림·투명도·가림)이 두 겹일 때 왼쪽·위로 그림의 두 배쯤 벗어난 도형을 통째로 잘라 낸다 —
 *  작은 원 다섯으로 오린 긴 물결, 원 둘로 오린 큰 네모, 시험 문서 201쪽의 배너 바탕이 말없이 사라졌다. 보이는 자리는 바뀌지 않는다. 대부분의 경로는 걸리지 않아 그대로다 */
function nearBy(p, box) {
  const lw = p.stroke ? Math.max(10, p.lw || 0) : 0, mx = Math.max(0.4 * (box.x1 - box.x0), 2.5 * lw), my = Math.max(0.4 * (box.y1 - box.y0), 2.5 * lw), r = { x0: box.x0 - mx, y0: box.y0 - my, x1: box.x1 + mx, y1: box.y1 + my }; let far = false;
  for (const s of p.subs) for (const g of s.segs) for (const q of g.t === 'C' ? [g.a, g.c1, g.c2, g.b] : [g.a, g.b]) { if (!Number.isFinite(q[0] + q[1])) return [p]; if (q[0] < r.x0 || q[0] > r.x1 || q[1] < r.y0 || q[1] > r.y1) far = true; }
  if (!far) return [p];
  const poly = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]], painted = p.fill || p.grad || p.pattern, out = [], both = painted && p.stroke && p.alpha < 1, own = both ? { alpha: 1, fades: [...(p.fades || []), { a: p.alpha }] } : {};   // 칠과 선을 함께 옅게 하던 것은 둘을 한 묶음으로
  if (painted) { const subs = cutSubs(p.subs, poly, 2); if (subs.length) out.push({ ...p, subs, stroke: null, ...own }); }
  if (p.stroke) {
    const l = p.subs.filter(s => s.segs.length).flatMap(s => cutLine(s, r, 2)), rest = { ...p, fill: null, grad: null, pattern: 0, tile: null, ...own };
    if (!p.dash) { if (l.length) out.push({ ...rest, subs: l.map(o => o.sub) }); } else for (const o of l) out.push({ ...rest, subs: [o.sub], dashAt: o.at });   // 점선은 토막마다 무늬가 이어지게
  }
  return out;
}
/** [hwpx-cowork] 2026-12-30 투명도를 가진 묶음(HWPX): 안의 도형이 서로 겹치면 다 그린 뒤 한 번만 옅게 한다. 도형마다 옅게 하면 겹친 만큼 진해진다 — 시험 문서 표지의 물결 점은 같은 점을 네 번
 *   겹쳐 그린 뒤 묶음 전체를 25% 로 하는데 68% 짙은 남색으로 나왔다. p.wash = 걸린 묶음들. 그림(artSvg)으로 그려질 때만 쓰고 낱 도형 개체는 예전 투명도(p.alpha)를 쓴다. 끄기: PDF2_GROUP_ALPHA=0 */
export function washGroups(paths) {
  if (process.env.PDF2_GROUP_ALPHA === '0') return;
  const lists = new Map();
  for (const p of paths) for (const g of p.grp || []) { if (!lists.has(g)) lists.set(g, []); lists.get(g).push(p); }
  const hit = (a, b) => Math.min(a.box.x1, b.box.x1) - Math.max(a.box.x0, b.box.x0) > 30 && Math.min(a.box.y1, b.box.y1) - Math.max(a.box.y0, b.box.y0) > 30;
  // 묶음 안의 그러데이션은 묶음 투명도를 받지 못했다. 곱하기로 섞는 것(그림자)은 바탕색을 알 때 그 색에 곱한다(index.js floatXml — p.times)
  for (const p of paths) if (p.grad && p.grp?.length) { if (p.alphaAll != null) p.alpha = p.alphaAll; if (p.grp.some(g => g.mix === 'multiply')) p.times = 1; }
  for (const [g, l] of lists) {
    if (!(g.a < 0.995) || g.mix || g.ko || l.length < 2) continue;
    if (l.length <= 300 && !l.some((a, i) => l.slice(i + 1).some(b => hit(a, b)))) continue;
    for (const p of l) (p.wash ||= []).push(g);
  }
}
/** 경로 묶음(그린 차례대로) → 그 상자 크기의 SVG 글(pt 단위). 무늬·음영은 옅은 회색으로 대신한다. */
export function artSvg(paths, box, extra = '', { group = false } = {}) {
  const w = Math.max(1, n(box.x1 - box.x0)), h = Math.max(1, n(box.y1 - box.y0));
  let body = '', defs = '', k = 0;
  // [hwpx-cowork] 2026-12-28 그러데이션 정의 — 자리 행렬(쪽 HU)을 이 그림의 pt 로
  const gradDef = g => {
    const id = 'g' + (k++), m = g.m, t = [m[0] / 100, m[1] / 100, m[2] / 100, m[3] / 100, (m[4] - box.x0) / 100, (m[5] - box.y0) / 100].map(v => +v.toFixed(5)).join(' ');
    let { p0, p1, r0, r1, stops } = g;
    if (g.kind === 'radial' && r0 > r1) { [p0, p1, r0, r1] = [p1, p0, r1, r0]; stops = stops.map(([o, ...c]) => [1 - o, ...c]).reverse(); }
    const st = stops.map(([o, c, a]) => `<stop offset="${+(g.kind === 'radial' && r1 > 0 ? (r0 + (r1 - r0) * o) / r1 : o).toFixed(4)}" stop-color="${c}"${a != null && a < 0.999 ? ` stop-opacity="${+a.toFixed(3)}"` : ''}/>`).join('');
    defs += g.kind === 'radial'
      ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${p1[0]}" cy="${p1[1]}" r="${r1}" fx="${p0[0]}" fy="${p0[1]}" gradientTransform="matrix(${t})">${st}</radialGradient>`
      : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${p0[0]}" y1="${p0[1]}" x2="${p1[0]}" y2="${p1[1]}" gradientTransform="matrix(${t})">${st}</linearGradient>`;
    return `url(#${id})`;
  };
  // 그림 상자 밖으로 멀리 뻗은 네모·사진도 같은 까닭으로 여백까지만(nearBy). 사진은 무늬로 채운 네모로 바꾼다 — 아주 큰 사진은 그대로
  const nw = 40 * w, nh = 40 * h, nearBox = b => (group ? { x0: Math.max(b.x0, box.x0 - nw), y0: Math.max(b.y0, box.y0 - nh), x1: Math.min(b.x1, box.x1 + nw), y1: Math.min(b.y1, box.y1 + nh) } : b);
  const imageAt = (m, uri, op) => {
    const plain = `<image width="1" height="1" preserveAspectRatio="none" transform="matrix(${m.map(x => +x.toFixed(5)).join(' ')})" xlink:href="${uri}"${op}/>`, at = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]], quad = [at(0, 0), at(1, 0), at(1, 1), at(0, 1)], a = -0.4 * w, b = -0.4 * h, c = 1.4 * w, d = 1.4 * h;
    if (quad.every(q => q[0] >= a && q[0] <= c && q[1] >= b && q[1] <= d) || !m.every(Number.isFinite)) return plain;
    const big = Math.hypot(m[0], m[1]) * Math.hypot(m[2], m[3]), l = cutSubs([loop(quad)], [[a, b], [c, b], [c, d], [a, d]], 1); if (!l.length) return ''; if (big > 1e6) return plain;
    const id = 'p' + (k++); defs += `<pattern id="${id}" patternUnits="userSpaceOnUse" x="0" y="0" width="1" height="1" patternTransform="matrix(${m.map(x => +x.toFixed(5)).join(' ')})"><image width="1" height="1" preserveAspectRatio="none" xlink:href="${uri}"/></pattern>`;
    return `<path d="${l.map(s => 'M' + s.segs.map(g => `${+g.a[0].toFixed(3)} ${+g.a[1].toFixed(3)}`).join('L') + 'Z').join('')}" fill="url(#${id})"${op.replace(' opacity', ' fill-opacity')}/>`;
  };
  const rectAt = b => `x="${n(b.x0 - box.x0)}" y="${n(b.y0 - box.y0)}" width="${n(b.x1 - b.x0)}" height="${n(b.y1 - b.y0)}"`;
  // [hwpx-cowork] 2026-12-30 group(PPTX): 이어진 경로가 같은 오림·가림을 받으면 한 번만 씌운다 — 경로마다 씌우면 그릴 때마다 그림 크기의 층을 새로 만들어 삽화 한 장에 23초가 걸렸다(시험 문서 표지)
  const veilDef = v => {
    if (v.ids?.box === box) return v.ids.id;
    const id = 'v' + (k++), lum = c => { const n = parseInt(String(c || '').slice(1), 16) || 0; return (0.3 * (n >> 16) + 0.59 * ((n >> 8) & 255) + 0.11 * (n & 255)) / 255; };
    let inner = v.kind !== 'Alpha' && lum(v.back) > 0.1 ? `<rect x="-1" y="-1" width="${w + 2}" height="${h + 2}" fill="${v.back}"/>` : '';   // 밝기 가림의 바탕색(BC)
    for (const q of v.parts) {
      const was = inner.length;
      const op = q.alpha < 0.995 ? ` opacity="${+q.alpha.toFixed(3)}"` : '';
      if (q.image) { if (q.image.uri) { const m = q.image.m, t = [m[0] / 100, m[1] / 100, -m[2] / 100, -m[3] / 100, (m[4] + m[2] - box.x0) / 100, (m[5] + m[3] - box.y0) / 100]; inner += imageAt(t, q.image.uri, op); } }
      else if (q.subs) for (const u of nearBy({ subs: q.subs, fill: '#000000' }, box)) inner += `<path d="${pathData(u, box.x0, box.y0)}" fill="${q.grad ? gradDef(q.grad) : q.fill || '#000000'}"${q.even ? ' fill-rule="evenodd"' : ''}${op}/>`;
      else if (q.grad) inner += `<rect ${rectAt(q.clip ? { x0: Math.max(q.clip.x0, box.x0 - 100), y0: Math.max(q.clip.y0, box.y0 - 100), x1: Math.min(q.clip.x1, box.x1 + 100), y1: Math.min(q.clip.y1, box.y1 + 100) } : { x0: box.x0 - 100, y0: box.y0 - 100, x1: box.x1 + 100, y1: box.y1 + 100 })} fill="${gradDef(q.grad)}"${op}/>`;
      let own = inner.slice(was); inner = inner.slice(0, was);
      if (q.subs && q.clip && own) { const c = 'c' + (k++); defs += `<clipPath id="${c}"><rect ${rectAt(nearBox(q.clip))}/></clipPath>`; own = `<g clip-path="url(#${c})">${own}</g>`; }
      for (const u of q.veils || []) own = `<g mask="url(#${veilDef(u)})">${own}</g>`;   // 가림 안의 가림
      inner += own;
    }
    defs += `<mask id="${id}" maskUnits="userSpaceOnUse" x="-1" y="-1" width="${w + 2}" height="${h + 2}"${v.kind === 'Alpha' ? ' mask-type="alpha"' : ''}>${inner}</mask>`;
    v.ids = { box, id }; return id;
  };
  const { cutOf, holds, keyOf, same } = clipTools(box);
  // 조각이 많은 오림(지도 윤곽 등)은 이 그림에 닿는 만큼만 적는다 — 작은 도형 수백 개가 저마다 점 6,000개짜리 오림을 다 적고 그리면 느리다
  const trimClip = c => (c.subs.reduce((a, s) => a + s.segs.length, 0) < 200 ? c : { ...c, subs: cutSubs(c.subs, [[box.x0 - 40 * w, box.y0 - 40 * h], [box.x1 + 40 * w, box.y0 - 40 * h], [box.x1 + 40 * w, box.y1 + 40 * h], [box.x0 - 40 * w, box.y1 + 40 * h]], 2) });
  let open = null, tail = ''; const tiles = [];
  const shut = () => { body += tail; tail = ''; open = null; };
  const enter = p => {
    let cs = p.clipSubs && (p.grad || p.clipOn) ? p.clipSubs.filter(c => !group || !holds(c, p)) : null; if (!cs?.length) cs = null;   // HWPX 쪽(group 없음)은 예전 그대로
    const vs = p.veils || null, fs = p.fades || null, r = p.subs.length ? cutOf(p) : null, rk = r ? [r.x0, r.y0, r.x1, r.y1].map(Math.round).join() : '';
    // 열려 있는 오림이 이 경로를 통째로 품으면 닫지 않고 그 안에 그려도 같다 — 오림이 필요 없는 경로가 사이에 낄 때마다 닫고 다시 여는 것을 막는다
    const has = (l, c) => !!l && l.some(u => u === c || keyOf(u) === keyOf(c));
    if (open && open.rk === rk && same(open.vs, vs) && same(open.fs, fs) && (cs || []).every(c => has(open.cs, c)) && (open.cs || []).every(c => has(cs, c) || group && holds(c, p))) return;
    shut(); open = { cs, vs, rk, fs };
    // 묶음의 투명도는 안의 것을 다 그린 뒤 한 번 — 조각마다 옅게 하면 겹친 곳이 비친다(인포그래픽의 옅은 사람들)
    for (const f of fs || []) { body += `<g opacity="${+f.a.toFixed(3)}">`; tail += '</g>'; }
    if (r) { const id = 'c' + (k++); defs += `<clipPath id="${id}"><rect ${rectAt(r)}/></clipPath>`; body += `<g clip-path="url(#${id})">`; tail += '</g>'; }
    for (const v of vs || []) { body += `<g mask="url(#${veilDef(v)})">`; tail += '</g>'; }
    for (const c of cs || []) { const id = 'c' + (k++); defs += `<clipPath id="${id}"><path d="${pathData(trimClip(c), box.x0, box.y0)}"${c.even ? ' clip-rule="evenodd"' : ''}/></clipPath>`; body += `<g clip-path="url(#${id})">`; tail += '</g>'; }
  };
  let wash = null;   // HWPX: 지금 열려 있는 묶음 투명도(washGroups)
  const rinse = l => { if (wash === l || (wash && l && wash.length === l.length && wash.every((g, i) => g === l[i]))) return; if (wash) body += '</g>'.repeat(wash.length); wash = l; for (const g of l || []) body += `<g opacity="${+g.a.toFixed(3)}">`; };
  for (let p of [...paths].sort((a, b) => a.z - b.z).flatMap(q => (group && q.subs.length ? nearBy(q, box) : [q]))) {
    if (group) enter(p);
    else { rinse(p.wash || null); if (p.wash) p = { ...p, alpha: Math.min(1, (p.alphaAll ?? p.alpha) / Math.max(0.001, p.wash.reduce((v, g) => v * g.a, 1))) }; }
    const wrap = s => {
      if (group) return s;                                                      // 네모가 아닌 오림 모양(그러데이션·디자인 쪽 그림만)
      if (p.clipSubs && (p.grad || p.clipOn)) for (const c of p.clipSubs) { const id = 'c' + (k++); defs += `<clipPath id="${id}"><path d="${pathData(c, box.x0, box.y0)}"${c.even ? ' clip-rule="evenodd"' : ''}/></clipPath>`; s = `<g clip-path="url(#${id})">${s}</g>`; }
      return s;
    };
    if (!p.subs.length) {
      if (p.meshUri && group && (p.box.x0 < box.x0 - nw || p.box.y0 < box.y0 - nh || p.box.x1 > box.x1 + nw || p.box.y1 > box.y1 + nh)) { body += imageAt([(p.box.x1 - p.box.x0) / 100, 0, 0, (p.box.y1 - p.box.y0) / 100, (p.box.x0 - box.x0) / 100, (p.box.y0 - box.y0) / 100], p.meshUri, p.alpha < 1 ? ` opacity="${+p.alpha.toFixed(3)}"` : ''); continue; }
      if (p.meshUri) { body += wrap(`<image ${rectAt(p.box)} preserveAspectRatio="none" xlink:href="${p.meshUri}"${p.alpha < 1 ? ` opacity="${+p.alpha.toFixed(3)}"` : ''}/>`); continue; }
      if (!p.grad) continue;
      let at = '';
      if (p.grad.mask) { const id = 'm' + (k++), f = gradDef(p.grad.mask); defs += `<mask id="${id}" maskUnits="userSpaceOnUse" ${rectAt(p.box)}><rect ${rectAt(p.box)} fill="${f}"/></mask>`; at = ` mask="url(#${id})"`; }
      const nb = nearBox(p.box); if (!(nb.x1 > nb.x0 && nb.y1 > nb.y0)) continue;
      body += wrap(`<rect ${rectAt(nb)} fill="${gradDef(p.grad)}"${p.alpha < 1 ? ` opacity="${+p.alpha.toFixed(3)}"` : ''}${at}/>`);
      continue;
    }
    const tileDef = t => {
      const had = tiles.find(u => u.t.paths === t.paths && u.t.m.every((v, i) => v === t.m[i])); if (had) return had.url;   // 같은 무늬는 한 번만 적는다
      const id = 't' + (k++), m = t.m, q = [m[0] / 100, m[1] / 100, m[2] / 100, m[3] / 100, (m[4] - box.x0) / 100, (m[5] - box.y0) / 100].map(v => +v.toFixed(5)).join(' ');
      // 무늬 조각은 무늬 자리의 단위 그대로(pathData 가 1/100 로 줄이므로 100 배로 되돌린다). at: 상자가 간격보다 큰 무늬는 이웃 조각이 이 칸으로 넘어온다 — 넘어온 만큼 옮겨 더 그린다
      defs += `<pattern id="${id}" patternUnits="userSpaceOnUse" x="${t.box[0]}" y="${t.box[1]}" width="${t.xs}" height="${t.ys}" patternTransform="matrix(${q})">${t.at.map(([ax, ay]) => `<g transform="translate(${ax} ${ay}) scale(100)">${t.paths.map(o => `<path d="${pathData(o, 0, 0)}" fill="${o.fill}"${o.even ? ' fill-rule="evenodd"' : ''}${o.alpha < 0.995 ? ` fill-opacity="${+o.alpha.toFixed(3)}"` : ''}/>`).join('')}</g>`).join('')}</pattern>`; tiles.push({ t, url: `url(#${id})` }); return `url(#${id})`;
    };
    const fill = p.grad ? gradDef(p.grad) : p.fill || (group && p.tile ? tileDef(p.tile) : p.pattern ? '#DDDDDD' : 'none');
    const stroke = p.stroke ? ` stroke="${p.stroke}" stroke-width="${Math.max(0.1, n(p.lw))}"${p.dash ? ` stroke-dasharray="${p.dash.map(n).join(' ')}"${p.dashAt ? ` stroke-dashoffset="${n(p.dashAt)}"` : ''}` : ''}${group && p.cap ? ` stroke-linecap="${p.cap === 1 ? 'round' : 'square'}"` : ''}` : '';
    // 칠이나 선 하나뿐이면 투명도를 그 칠에 준다 — opacity 는 경로마다 그림 크기의 층을 만든다(group)
    const lone = group && (fill === 'none' || !p.stroke), op = p.alpha < 1 ? ` ${lone ? (fill === 'none' ? 'stroke-opacity' : 'fill-opacity') : 'opacity'}="${+p.alpha.toFixed(3)}"` : '';
    let clip = '';
    if (!group && p.clip && (p.clip.x0 > p.box.x0 + 1 || p.clip.y0 > p.box.y0 + 1 || p.clip.x1 < p.box.x1 - 1 || p.clip.y1 < p.box.y1 - 1)) {
      const id = 'c' + (k++);
      defs += `<clipPath id="${id}"><rect x="${n(p.clip.x0 - box.x0)}" y="${n(p.clip.y0 - box.y0)}" width="${n(p.clip.x1 - p.clip.x0)}" height="${n(p.clip.y1 - p.clip.y0)}"/></clipPath>`;
      clip = ` clip-path="url(#${id})"`;
    }
    let veil = '';   // 투명 가림(그러데이션)을 가진 도형
    if (p.grad?.mask) { const id = 'm' + (k++), f = gradDef(p.grad.mask); defs += `<mask id="${id}" maskUnits="userSpaceOnUse" ${rectAt(p.box)}><rect ${rectAt(p.box)} fill="${f}"/></mask>`; veil = ` mask="url(#${id})"`; }
    body += wrap(`<path d="${pathData(p, box.x0, box.y0)}" fill="${fill}"${p.even ? ' fill-rule="evenodd"' : ''}${stroke}${op}${clip}${veil}/>`);
  }
  shut(); rinse(null);
  return `<svg xmlns="http://www.w3.org/2000/svg"${group ? ' xmlns:xlink="http://www.w3.org/1999/xlink"' : ''} width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${defs ? `<defs>${defs}</defs>` : ''}${body}${extra}</svg>`;
}
