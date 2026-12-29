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
  let radius = 0;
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
    const half = Math.min(w, h) / 2 + AX;
    for (const g of curves) {
      const cx = Math.abs(g.a[0] - b.x0) < Math.abs(g.a[0] - b.x1) ? b.x0 : b.x1;
      const cy = Math.abs(g.a[1] - b.y0) < Math.abs(g.a[1] - b.y1) ? b.y0 : b.y1;
      const r = Math.max(Math.abs(g.a[0] - cx), Math.abs(g.a[1] - cy), Math.abs(g.b[0] - cx), Math.abs(g.b[1] - cy));
      if (r > half) return null;
      radius = Math.max(radius, r);
    }
    if (hTop + 2 * radius < w * 0.9 && radius < Math.min(w, h) * 0.49) return null;
  } else if (hTop < w * 0.9 || hBot < w * 0.9 || vL < h * 0.9 || vR < h * 0.9) return null;
  return { box: b, radius, round: arcs.length > 0 };
}

// 닫힌 곡선 넷 = 타원
function ellipseOf(s) {
  if (s.segs.length < 4 || s.segs.length > 5 || s.segs.filter(g => g.t === 'C').length !== 4) return null;
  if (s.segs.some(g => g.t === 'L' && len(g) > AX)) return null;
  const b = subBox(s);
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, rx = (b.x1 - b.x0) / 2, ry = (b.y1 - b.y0) / 2;
  if (rx < 50 || ry < 50) return null;
  // 곡선 끝점이 타원 위(축 끝)인가
  for (const g of s.segs) if (g.t === 'C') {
    const e = ((g.b[0] - cx) / rx) ** 2 + ((g.b[1] - cy) / ry) ** 2;
    if (Math.abs(e - 1) > 0.08) return null;
  }
  return b;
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
          boxes.push({ x0: (o.x0 + i.x0) / 2, y0: (o.y0 + i.y0) / 2, x1: (o.x1 + i.x1) / 2, y1: (o.y1 + i.y1) / 2, fill: null, stroke: p.fill, lw: Math.max(wide, p.stroke ? p.lw : 0, 10), dash: null, radius: 0, round: false, alpha: p.alpha, z: p.z, clip: p.clip, src: p });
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
          out.boxes.push({ ...box, fill: p.fill, stroke: p.stroke, lw: p.stroke ? p.lw : 0, dash: p.dash, radius, round, alpha: p.alpha });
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
            out.diags.push({ x0: a[0], y0: a[1], x1: b[0], y1: b[1], lw: (p.stroke ? p.lw : 0) + thick, thick, color: p.stroke || p.fill, dash: p.stroke ? p.dash : null });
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
      if (e && p.subs.length === 1) { out.shapes.push({ kind: 'ellipse', box: e, fill: p.fill, stroke: p.stroke, lw: p.stroke ? p.lw : 0 }); continue; }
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

/** 경로 묶음(그린 차례대로) → 그 상자 크기의 SVG 글(pt 단위). 무늬·음영은 옅은 회색으로 대신한다. */
export function artSvg(paths, box, extra = '') {
  const w = Math.max(1, n(box.x1 - box.x0)), h = Math.max(1, n(box.y1 - box.y0));
  let body = '', defs = '', k = 0;
  // [hwpx-cowork] 2026-12-28 그러데이션 정의 — 자리 행렬(쪽 HU)을 이 그림의 pt 로
  const gradDef = g => {
    const id = 'g' + (k++), m = g.m, t = [m[0] / 100, m[1] / 100, m[2] / 100, m[3] / 100, (m[4] - box.x0) / 100, (m[5] - box.y0) / 100].map(v => +v.toFixed(5)).join(' ');
    let { p0, p1, r0, r1, stops } = g;
    if (g.kind === 'radial' && r0 > r1) { [p0, p1, r0, r1] = [p1, p0, r1, r0]; stops = stops.map(([o, c]) => [1 - o, c]).reverse(); }
    const st = stops.map(([o, c]) => `<stop offset="${+(g.kind === 'radial' && r1 > 0 ? (r0 + (r1 - r0) * o) / r1 : o).toFixed(4)}" stop-color="${c}"/>`).join('');
    defs += g.kind === 'radial'
      ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${p1[0]}" cy="${p1[1]}" r="${r1}" fx="${p0[0]}" fy="${p0[1]}" gradientTransform="matrix(${t})">${st}</radialGradient>`
      : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${p0[0]}" y1="${p0[1]}" x2="${p1[0]}" y2="${p1[1]}" gradientTransform="matrix(${t})">${st}</linearGradient>`;
    return `url(#${id})`;
  };
  const rectAt = b => `x="${n(b.x0 - box.x0)}" y="${n(b.y0 - box.y0)}" width="${n(b.x1 - b.x0)}" height="${n(b.y1 - b.y0)}"`;
  for (const p of [...paths].sort((a, b) => a.z - b.z)) {
    const wrap = s => {                                                      // 네모가 아닌 오림 모양(그러데이션·디자인 쪽 그림만)
      if (p.clipSubs && (p.grad || p.clipOn)) for (const c of p.clipSubs) { const id = 'c' + (k++); defs += `<clipPath id="${id}"><path d="${pathData(c, box.x0, box.y0)}"${c.even ? ' clip-rule="evenodd"' : ''}/></clipPath>`; s = `<g clip-path="url(#${id})">${s}</g>`; }
      return s;
    };
    if (!p.subs.length) {
      if (!p.grad) continue;
      let at = '';
      if (p.grad.mask) { const id = 'm' + (k++), f = gradDef(p.grad.mask); defs += `<mask id="${id}" maskUnits="userSpaceOnUse" ${rectAt(p.box)}><rect ${rectAt(p.box)} fill="${f}"/></mask>`; at = ` mask="url(#${id})"`; }
      body += wrap(`<rect ${rectAt(p.box)} fill="${gradDef(p.grad)}"${p.alpha < 1 ? ` opacity="${+p.alpha.toFixed(3)}"` : ''}${at}/>`);
      continue;
    }
    const fill = p.grad ? gradDef(p.grad) : p.fill || (p.pattern ? '#DDDDDD' : 'none');
    const stroke = p.stroke ? ` stroke="${p.stroke}" stroke-width="${Math.max(0.1, n(p.lw))}"${p.dash ? ` stroke-dasharray="${p.dash.map(n).join(' ')}"` : ''}` : '';
    const op = p.alpha < 1 ? ` opacity="${+p.alpha.toFixed(3)}"` : '';
    let clip = '';
    if (p.clip && (p.clip.x0 > p.box.x0 + 1 || p.clip.y0 > p.box.y0 + 1 || p.clip.x1 < p.box.x1 - 1 || p.clip.y1 < p.box.y1 - 1)) {
      const id = 'c' + (k++);
      defs += `<clipPath id="${id}"><rect x="${n(p.clip.x0 - box.x0)}" y="${n(p.clip.y0 - box.y0)}" width="${n(p.clip.x1 - p.clip.x0)}" height="${n(p.clip.y1 - p.clip.y0)}"/></clipPath>`;
      clip = ` clip-path="url(#${id})"`;
    }
    let veil = '';   // 투명 가림(그러데이션)을 가진 도형
    if (p.grad?.mask) { const id = 'm' + (k++), f = gradDef(p.grad.mask); defs += `<mask id="${id}" maskUnits="userSpaceOnUse" ${rectAt(p.box)}><rect ${rectAt(p.box)} fill="${f}"/></mask>`; veil = ` mask="url(#${id})"`; }
    body += wrap(`<path d="${pathData(p, box.x0, box.y0)}" fill="${fill}"${p.even ? ' fill-rule="evenodd"' : ''}${stroke}${op}${clip}${veil}/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${defs ? `<defs>${defs}</defs>` : ''}${body}${extra}</svg>`;
}
