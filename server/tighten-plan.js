// [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기 계획(사용자 지시 — 글·문장은 그대로 두고 줄 간격·장평·자간을 허용 범위 안에서 줄여 넘친 쪽을 당긴다).
// 같은 날 2차 사양(사용자 '위험 점수'): 문단마다 양자 단위 — 줄 간격 5%p(걸음 위험 1/6, 스타일 값에서 −30%p 까지)·장평·자간 1%(걸음 위험 0.1, 스타일 값의 −10% 까지) —
// 가 줄이는 높이(HU)를 문단별로 세고, 없앨 높이를 위험량(아래) 합이 가장 작은 조합으로 채운다(같으면 줄 간격을 쓴 쪽). 먼저 여유(새 마지막 쪽 본문 끝에 100 HU 넘게 남김 — '거의 찼다' 알림이 뜨지 않는 채움)까지 채우는 안,
// 허용 범위로 닿지 않으면 쪽만 없애는 안. 빈 문단은 바꾸지 않는다(engine/formatting.js — 쪽을 넘기려고 넣은 빈 줄일 수 있다): 쪽 끝에서 다음 글을 새 쪽으로 미는
// 빈 문단 줄(쪽 넘김)은 서식이 정한 새 쪽처럼 덩이를 나누고, 덩이 끝에 글 없이 남은 빈 문단(끝 빈 문단)은 따로 센다.
// 순수 함수: 조판 작업자의 측정(server/layout-worker.js tightenAnalysis)을 받는다. 어림은 엔진 조판(편집기 — 한/글과 다를 수 있다)이고, 고른 안은 작업자가 다시 조판해 확인한다.
// [hwpx-cowork] 2026-12-11 위험량(사용자 지시 — '위험 점수가 문단마다인가 줄마다인가, HU 를 곱해 정량 평가'): 위 걸음 위험은 문단 하나의 바꿈 정도이고,
// 계획·확인·영수증·읽기 보기는 위험량 = 걸음 위험 × 바뀌는 높이(그 문단·표가 지금 차지하는 높이, HU) ÷ 1,000 하나로 센다.
// 20줄 문단 하나를 줄 간격 −5%p 내린 것과 1줄 문단 20개를 −5%p 내린 것은 바뀐 높이가 같아 위험량이 같다(예전 셈은 문단마다 1/6 — 0.17 대 3.33).
import { TIGHTEN_LIMITS } from '../engine/formatting.js';

/**
 * '거의 찼다' = 쪽 본문 끝에 남은 높이(본문 높이 − 마지막 글·개체 아래)가 FULL_LEFT_HU 이하 — HU 정수로 견준다(백분율로 반올림하지 않는다).
 * server/page-estimate.js 의 '마지막 쪽이 거의 찼다' 알림과 쪽 맞추기의 여유 목표(새 마지막 쪽 끝에 이보다 많이 남김)가 이 문턱 하나를 읽는다(nearlyFull — 여유 안은 알림이 뜨지 않는다).
 * 2026-12-10 사용자 결정(4차): 99%(백분율 정수 반올림 — 실제로는 98.5% 미만이어야 알림이 없었다) → 본문 100% 높이 − 100 HU. 그 전: 같은 날 3차 90% → 99%(둘째 목표 95% 없앰).
 * 근거였던 실측은 엔진 0.99 → 한/글 한 쪽 넘침(X08)·엔진 0.52 / 한/글 0.60(P1) — 이제 끝에 100 HU 넘게 남은 쪽은 알리지 않는다(예시 2 의 99.16%·555 HU 남음 안은 한/글 2022 도 같은 쪽 수).
 */
export const FULL_LEFT_HU = 100;
export const PX_HU = 7200 / 96;
/** 남은 높이(HU 정수)가 '거의 찼다'인가 — 알림·여유 목표 공통 */
export const nearlyFull = (roomHu) => roomHu != null && Number.isFinite(roomHu) && roomHu <= FULL_LEFT_HU;
const PX_MM = 25.4 / 96;
const mm = (px) => Math.round(px * PX_MM * 10) / 10;
export const hu = (px) => Math.round(px * PX_HU);
const huText = (px) => `${hu(px).toLocaleString('en-US')} HU`;
const r2 = (x) => Math.round(x * 100) / 100;
const LINE_STEPS = TIGHTEN_LIMITS.lineDownMax / TIGHTEN_LIMITS.lineStep;
const lineRisk = (from, to) => ((from - to) / TIGHTEN_LIMITS.lineStep) * TIGHTEN_LIMITS.riskLineStep;
const condRisk = (from, to) => Math.max(0, from - to) * TIGHTEN_LIMITS.riskCondenseStep;
/** 위험량의 높이 단위(HU) — 위험량 = 걸음 위험 × 높이(HU) ÷ RISK_PER_HU */
export const RISK_PER_HU = 1000;
/** 위험량: step = 걸음 위험(줄 간격 5%p 1/6 · 장평·자간 1% 0.1 의 합), h = 바뀌는 높이(HU) */
export const riskAmount = (step, h) => (step * h) / RISK_PER_HU;
// 비용(정수): 걸음 위험 × 600(줄 간격 5%p = 100, 장평·자간 1% = 60) × 높이(HU) × 1000 + 걸음 수의 제곱 합(위험량이 같으면 — 줄 간격을 쓴 안, 문단마다 고르게 나눈 안)
// (2026-12-11 높이를 곱함 — 그 전에는 문단마다 걸음 위험만 세어 긴 문단 하나를 몰아 조이는 안이 짧은 문단 여럿보다 늘 싸 보였다)
const costOf = (rl, rc, h, lineSteps, condSteps) => (Math.round(rl * 600) + Math.round(rc * 600)) * h * 1000 + lineSteps * lineSteps + condSteps * condSteps;
// 문단·표가 지금 차지하는 높이(px → HU 정수, 1 HU 이상)
const heightHu = (px) => Math.max(1, Math.round(px * PX_HU));

// 장평·자간 단계 t 에서 문단의 줄 수 — 잰 단계 가운데 t 이상인 가장 작은 단계(재지 않은 단계는 덜 조인 쪽으로 — 어림을 넉넉하게)
const measured = (data) => [100, ...(data.steps || []).map((s) => s.t)].sort((a, b) => a - b);
function linesAt(p, t, steps) { if (t >= 100) return p.lines; const s = steps.find((x) => x >= t) ?? 100; return s >= 100 ? p.lines : (p.at[s] ?? p.lines); }
function tableAt(tb, t, steps) { if (t >= 100) return tb.h; const s = steps.find((x) => x >= t) ?? 100; return s >= 100 ? tb.h : (tb.at[s] ?? tb.h); }

/** 표 하나를 (줄 간격 내림 k %p, 장평·자간 t)로 조였을 때 줄어드는 높이(px) — 장평·자간은 잰 높이, 줄 간격은 칸 문단을 모두 하한으로 내린 높이를 걸음 비율로 나눈 어림 */
export function tableSaving(tb, k, t, steps) {
  if (tb.h == null) return 0;
  const cond = tb.h - tableAt(tb, t, steps);
  const line = tb.lineMin != null ? Math.max(0, tb.h - tb.lineMin) * Math.min(1, k / TIGHTEN_LIMITS.lineDownMax) : 0;
  return Math.max(0, cond + line * (tableAt(tb, t, steps) / tb.h));
}

function pareto(options) {
  options.sort((a, b) => a.cost - b.cost || b.saving - a.saving);
  const out = []; let best = 0;
  for (const o of options) if (o.saving > best + 1e-6) { out.push(o); best = o.saving; }
  return out;
}

/**
 * 문단 하나의 양자 단위 조합(파레토 — 위험량이 더 큰 조합은 더 많이 줄일 때만): [{ k(줄 간격 내림 %p — 스타일 값에서), v(줄 간격 %), t(장평·자간 단계), n(그때 줄 수), saving(px),
 * rl·rc(걸음 위험 — 줄 간격·장평 자간), step(rl + rc), h(바뀌는 높이 HU = 그 문단이 지금 차지하는 높이), risk(위험량 = step × h ÷ 1,000), cost }]
 * 줄 간격은 스타일 값에서 5%p 걸음(하한까지, 지금 값보다 좁은 것만 — 넓히지 않는다), 장평·자간은 잰 단계 가운데 지금 단계보다 좁은 것만. 걸음 위험은 지금 값에서 실제로 내린 만큼.
 */
export function paraOptions(p, steps) {
  const info = p.info || {}; if (!p.lines || !p.lineH || info.empty) return [];
  const pct = info.type === 'PERCENT' && !info.fixed ? info.cur : null;
  const H0 = (p.lines * p.lineH * (pct ?? 100)) / 100; const h = heightHu(H0);
  const vs = [{ v: pct, k: 0, rl: 0 }];
  if (pct != null) for (let j = 1; j <= LINE_STEPS; j++) { const v = info.base - j * TIGHTEN_LIMITS.lineStep; if (v < info.min) break; if (v < pct) vs.push({ v, k: info.base - v, rl: lineRisk(pct, v) }); }
  const cond = Math.min(100, info.cond ?? 100);
  const ts = [{ t: 100, rc: 0, n: p.lines, s: 0 }, ...steps.filter((t) => t < cond).map((t) => ({ t, rc: condRisk(cond, t), n: linesAt(p, t, steps), s: cond - t }))];
  const options = [];
  for (const a of vs) for (const c of ts) {
    if (!a.k && c.t === 100) continue;
    const saving = H0 - (c.n * p.lineH * (a.v ?? pct ?? 100)) / 100;
    if (saving > 0.05) options.push({ k: a.k, v: a.v, t: c.t, n: c.n, saving, rl: a.rl, rc: c.rc, step: a.rl + c.rc, h, risk: riskAmount(a.rl + c.rc, h), cost: costOf(a.rl, c.rc, h, a.v != null ? Math.round((pct - a.v) / TIGHTEN_LIMITS.lineStep) : 0, c.s) });
  }
  return pareto(options);
}
/** 표 하나(칸 문단을 한 덩어리로 — 걸음 위험은 문단 하나처럼, 바뀌는 높이는 표 높이) */
export function tableOptions(tb, steps) {
  if (tb.h == null) return [];
  const options = []; const h = heightHu(tb.h);
  for (let j = 0; j <= LINE_STEPS; j++) for (const t of [100, ...steps.filter((x) => x < 100)]) {
    if (!j && t === 100) continue;
    const k = j * TIGHTEN_LIMITS.lineStep; const saving = tableSaving(tb, k, t, steps); const rl = j * TIGHTEN_LIMITS.riskLineStep; const rc = condRisk(100, t);
    if (saving > 0.05) options.push({ k, v: null, t, n: null, saving, rl, rc, step: rl + rc, h, risk: riskAmount(rl + rc, h), cost: costOf(rl, rc, h, j, 100 - t) });
  }
  return pareto(options);
}
// 고른 조합 하나 → 안의 한 줄(picks 의 꼴)
const pickOf = (u, o) => ({ ref: u.ref, ...(u.table ? { table: true } : {}), lines: u.lines, cur: u.cur, cond: u.cond, k: o.k, v: o.v, t: o.t, n: o.n, saving: o.saving, step: o.step ?? (o.rl + o.rc), h: o.h ?? null, risk: o.risk ?? (o.rl + o.rc) });

/**
 * 없앨 높이 target(px)을 위험량 합이 가장 작은 조합으로(문단마다 조합 하나 — 여러 고름 배낭 문제). 높이는 칸(target/B, B = 문단 수 × 50 을 1000~4000 으로)으로
 * 내림해 센다 — 실제 합은 늘 target 이상이고, 칸이 잘아 문단마다 잃는 몫이 작다(고르게 나눈 안을 놓치지 않게).
 * → { target, saving, risk(위험량 합), picks:[{ ref, table?, k, v, t, n, lines, cur, cond, saving, step(걸음 위험), h(높이 HU), risk(위험량) }] } 또는 닿지 않으면 null
 */
export function solvePlan(units, target) {
  if (!(target > 0)) return { target: 0, saving: 0, risk: 0, picks: [] };
  const max = units.reduce((a, u) => a + Math.max(0, ...u.options.map((o) => o.saving)), 0);
  if (max < target - 1e-6) return null;
  const sol = solveBins(units, target, Math.min(4000, Math.max(1000, units.length * 50)));
  return sol && evenOut(units, sol);
}

/**
 * 같은 꼴 문단(조합 목록이 같다 — 줄 수·글자 높이·지금 값·스타일 값이 같다) 사이에서 줄 간격 걸음을 고르게: 줄 간격만 고른 문단끼리 걸음 차가 둘 이상이면 하나씩 옮긴다
 * (줄 간격 걸음의 높이·위험은 걸음 수에 비례하니 합은 그대로 — 칸 내림 때문에 한쪽에 몰린 안을 편다)
 */
function evenOut(units, sol) {
  const byRef = new Map(sol.picks.map((x) => [x.ref, x]));
  const sig = (u) => JSON.stringify(u.options.map((o) => [o.k, o.t, Math.round(o.saving * 100)]));
  const groups = new Map();
  for (const u of units) { if (u.table) continue; const k = sig(u); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(u); }
  const lineOpt = (u, j) => u.options.find((o) => o.t === 100 && o.v != null && o.k && Math.round((u.cur - o.v) / TIGHTEN_LIMITS.lineStep) === j);
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const free = list.filter((u) => { const x = byRef.get(u.ref); return !x || x.t === 100; });
    const stepOf = (u) => { const x = byRef.get(u.ref); return x ? Math.round((u.cur - x.v) / TIGHTEN_LIMITS.lineStep) : 0; };
    for (let guard = 0; free.length > 1 && guard < 1000; guard++) {
      free.sort((a, b) => stepOf(a) - stepOf(b));
      const lo = free[0], hi = free[free.length - 1]; const jl = stepOf(lo), jh = stepOf(hi);
      if (jh - jl < 2) break;
      const up = lineOpt(lo, jl + 1); const down = jh - 1 ? lineOpt(hi, jh - 1) : null;
      if (!up || (jh - 1 && !down)) break;
      const put = (u, o) => { if (!o) { byRef.delete(u.ref); return; } byRef.set(u.ref, pickOf(u, o)); };
      put(lo, up); put(hi, down);
    }
  }
  const order = new Map(units.map((u, i) => [u.ref, i]));
  const picks = [...byRef.values()].sort((a, b) => order.get(a.ref) - order.get(b.ref));
  return { ...sol, saving: picks.reduce((a, x) => a + x.saving, 0), risk: r2(picks.reduce((a, x) => a + x.risk, 0)), picks };
}
function solveBins(units, target, B) {
  const bin = target / B;
  let dp = new Float64Array(B + 1).fill(Infinity); dp[0] = 0;
  const trace = [];
  for (const u of units) {
    const nd = dp.slice(); const ch = new Int16Array(B + 1).fill(-1); const from = new Int32Array(B + 1);
    const steps = u.options.map((o) => Math.floor(o.saving / bin + 1e-9));
    for (let b = 0; b <= B; b++) {
      if (dp[b] === Infinity) continue;
      for (let oi = 0; oi < u.options.length; oi++) {
        const nb = Math.min(B, b + steps[oi]); const c = dp[b] + u.options[oi].cost;
        if (c < nd[nb]) { nd[nb] = c; ch[nb] = oi; from[nb] = b; }
      }
    }
    dp = nd; trace.push({ ch, from });
  }
  if (dp[B] === Infinity) return null;
  const picks = []; let b = B;
  for (let i = units.length - 1; i >= 0; i--) {
    const { ch, from } = trace[i];
    if (ch[b] >= 0) { const u = units[i]; picks.push(pickOf(u, u.options[ch[b]])); b = from[b]; }
  }
  picks.reverse();
  return { target, saving: picks.reduce((a, x) => a + x.saving, 0), risk: r2(picks.reduce((a, x) => a + x.risk, 0)), picks };
}

/**
 * 빈 문단 줄 가운데 쪽 넘김(한 쪽 끝에 몰려 있고, 다음 글이 다음 쪽 첫머리에서 시작하며, 그 빈 문단이 없었다면 다음 글 첫 줄이 그 쪽에 들어갔다) — 사람이 다음 쪽으로
 * 넘기려고 넣은 빈 줄로 본다. → [{ page(0부터), refs, next, h(px) }]
 */
export function pushRuns(data) {
  const ps = data.paras || []; const info = data.pageInfo || []; const forced = new Set(data.starts || []);
  const out = [];
  for (let i = 0; i < ps.length; i++) {
    if (!ps[i].info?.empty) continue;
    let j = i; while (j + 1 < ps.length && ps[j + 1].info?.empty) j++;
    const run = ps.slice(i, j + 1); const next = ps[j + 1]; i = j;
    const page = run[0].page; const end = run.at(-1).end ?? run.at(-1).page;
    if (run.length < 2 || !next || page == null || end !== page || next.page !== page + 1 || forced.has(page + 1) || !info[page] || info[page + 1]?.sec !== info[page].sec) continue;
    const pitch = next.lineH ? (next.lineH * (next.info?.type === 'PERCENT' && !next.info.fixed ? next.info.cur : 160)) / 100 : 20;
    if (run[0].y0 != null && run[0].y0 + pitch <= info[page].body + 0.5) out.push({ page, refs: run.map((x) => x.ref), next: next.ref, h: Math.max(0, (info[page].used ?? 0) - run[0].y0) });
  }
  return out;
}

/** 덩이: [{ from, to, push? }](쪽 0부터) — 서식이 정한 새 쪽(starts)과 쪽 넘김 빈 문단 뒤에서 나눈다 */
export function tightenBlocks(data, pushes = pushRuns(data)) {
  const byPage = new Map(pushes.map((x) => [x.page, x]));
  const starts = [...new Set([0, ...(data.starts || []), ...pushes.map((x) => x.page + 1)])].filter((p) => p < data.pages).sort((a, b) => a - b);
  return starts.map((from, i) => { const to = (starts[i + 1] ?? data.pages) - 1; return { from, to, ...(byPage.has(to) && to < data.pages - 1 ? { push: byPage.get(to) } : {}) }; });
}

/** 문단 주소 → at(잇닿은 것은 's0/p3..p9' — 사이에 건너뛰는 문단(빈 문단 — 엔진이 바꾸지 않는다)만 있으면 이어 붙인다) */
export function unitsAt(refs, skip = new Set()) {
  const list = refs.map((ref) => /^s(\d+)\/p(\d+)$/.exec(ref)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2])]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const at = []; let run = null;
  const flush = () => { if (run) at.push(run.a === run.b ? `s${run.s}/p${run.a}` : `s${run.s}/p${run.a}..p${run.b}`); run = null; };
  for (const [s, p] of list) {
    let joins = run && run.s === s;
    if (joins) for (let q = run.b + 1; q < p; q++) if (!skip.has(`s${s}/p${q}`)) { joins = false; break; }
    if (joins) run.b = p; else { flush(); run = { s, a: p, b: p }; }
  }
  flush();
  return at;
}

/** 안 → edit 의 op 들((줄 간격 내림, 장평·자간 단계)가 같은 문단·표끼리 op 하나) */
export function planOps(sol, { skip = new Set(), sections = null } = {}) {
  if (!sol) return [];
  if (sections) return sol.uniform ? [{ op: 'tighten', at: sections, ...(sol.uniform.k ? { line_down: sol.uniform.k } : {}), ...(sol.uniform.t < 100 ? { condense: sol.uniform.t } : {}) }] : [];
  const groups = new Map();
  for (const x of sol.picks) {
    const key = `${x.k}|${x.t}`;
    if (!groups.has(key)) groups.set(key, { k: x.k, t: x.t, paras: [], tables: [] });
    (x.table ? groups.get(key).tables : groups.get(key).paras).push(x.ref);
  }
  return [...groups.values()].sort((a, b) => b.k - a.k || a.t - b.t)
    .map((g) => ({ op: 'tighten', at: [...unitsAt(g.paras, skip), ...g.tables], ...(g.k ? { line_down: g.k } : {}), ...(g.t < 100 ? { condense: g.t } : {}) }));
}

/** 같은 (k, t)를 덩이 전체에 — 모두 반영한 사본(주소가 지금 문서와 다르다)을 잴 때만: 위험량 합이 가장 작은 고른 꼴 하나 */
function solveUniform(units, target, steps) {
  let best = null;
  for (let j = 0; j <= LINE_STEPS; j++) for (const t of [100, ...steps.filter((x) => x < 100)]) {
    if (!j && t === 100) continue;
    const k = j * TIGHTEN_LIMITS.lineStep; let saving = 0, risk = 0;
    for (const u of units) {
      const o = u.table ? u.options.find((x) => x.k === k && x.t === t) : u.options.filter((x) => (x.k ? x.k <= k : true) && x.t >= t).sort((a, b) => b.saving - a.saving)[0];
      if (o) { saving += o.saving; risk += o.risk ?? (o.rl + o.rc); }
    }
    if (saving >= target && (!best || risk < best.risk - 1e-9)) best = { target, saving, risk: r2(risk), picks: [], uniform: { k, t } };
  }
  return best;
}

/**
 * 계획: data(작업자 측정) → { pages, used, lastFill, blocks, multi, pushes, target, need, marginNeed, maxSaving, units, plans:{ margin, need }, trailing, ladder }
 * target(덩이) = page 를 주면 그 쪽(1부터)을 품은 덩이, 아니면 여러 쪽 덩이 가운데(쪽 넘김 빈 문단으로 끝나는 덩이는 빼고 — 줄이면 넘기던 글이 올라온다) 마지막 쪽을 가장 적게 쓴 덩이
 */
export function planTighten(data, { page = null, uniform = false, amount = null } = {}) {
  const pushes = pushRuns(data); const blocks = tightenBlocks(data, pushes); const steps = measured(data);
  const info = data.pageInfo || [];
  const used = Math.round(((data.pages - 1) + (data.lastFill || 0)) * 100) / 100;
  const stat = blocks.map((b) => ({ from: b.from + 1, to: b.to + 1, last_px: info[b.to]?.used ?? 0, fill: info[b.to]?.body ? r2((info[b.to].used || 0) / info[b.to].body) : null, ...(b.push ? { push: true } : {}) }));
  const multi = blocks.map((b, i) => i).filter((i) => blocks[i].to > blocks[i].from);
  const auto = multi.filter((i) => !blocks[i].push);
  const pool = auto.length ? auto : multi;
  const bi = page != null ? blocks.findIndex((b) => b.from <= page - 1 && page - 1 <= b.to)
    : pool.length ? pool.reduce((a, i) => ((info[blocks[i].to]?.used ?? 0) < (info[blocks[a].to]?.used ?? 0) ? i : a), pool[0]) : blocks.length - 1;
  const block = blocks[bi] || null;
  const res = { pages: data.pages, used, lastFill: data.lastFill || 0, blocks: stat, multi: multi.map((i) => stat[i]), pushes: pushes.map((x) => ({ page: x.page + 1, refs: x.refs, next: x.next, h_px: x.h })), target: null, plans: {}, ladder: [] };
  if (!block) { if (page != null) res.missingPage = page; return res; }
  const lastUsed = info[block.to]?.used ?? 0; const body = info[block.to]?.body ?? 0;
  const target = { from: block.from + 1, to: block.to + 1, last_px: lastUsed, body_px: body, fill: body ? r2(lastUsed / body) : null, ...(block.push ? { push: { refs: block.push.refs, next: block.push.next } } : {}) };
  res.target = target;
  const wanted = amount && (amount.lines > 0 || amount.hu > 0);
  if (block.to === block.from) { target.single = true; if (!wanted) return res; }
  const inBlock = (x) => x.inScope && x.page != null && x.page >= block.from && x.page <= block.to;
  const paras = data.paras.filter(inBlock); const tables = data.tables.filter(inBlock);
  const hosts = new Set(data.tables.map((t) => t.key.slice(0, t.key.indexOf('#'))));
  // 1줄 높이(본문 줄 피치 가운데값) — 사람이 말하는 'n줄'과 HU 를 잇는다
  const pitches = paras.filter((p) => p.lines && !p.info?.empty && p.info?.type === 'PERCENT').map((p) => (p.lineH * p.info.cur) / 100).sort((a, b) => a - b);
  target.pitch_px = pitches.length ? pitches[Math.floor(pitches.length / 2)] : 25;
  // 끝 빈 문단: 덩이의 마지막 글(표 포함) 뒤에 남은 빈 문단 — 마지막 쪽에 있는 만큼의 높이
  let li = paras.length - 1; while (li >= 0 && paras[li].info?.empty) li--;
  const tail = paras.slice(li + 1); const tailOnLast = tail.filter((x) => x.page === block.to);
  if (tailOnLast.length && tailOnLast[0].y0 != null) {
    const h = Math.max(0, lastUsed - tailOnLast[0].y0);
    res.trailing = { refs: tail.map((x) => x.ref), on_last: tailOnLast.length, h_px: h, text_px: Math.max(0, lastUsed - h) };
  }
  const units = [
    ...paras.filter((p) => !hosts.has(p.ref)).map((p) => ({ ref: p.ref, lines: p.lines, cur: p.info?.cur ?? null, cond: Math.min(100, p.info?.cond ?? 100), options: paraOptions(p, steps) })),
    ...tables.map((tb) => ({ ref: tb.key, table: true, lines: null, cur: null, cond: 100, options: tableOptions(tb, steps) })),
  ].filter((u) => u.options.length);
  res.units = units;
  res.skip = paras.filter((p) => p.info?.empty).map((p) => p.ref);
  res.maxSaving = units.reduce((a, u) => a + Math.max(0, ...u.options.map((o) => o.saving)), 0);
  const solve = uniform ? (x) => solveUniform(units, x, steps) : (x) => solvePlan(units, x);
  if (wanted) {
    // 줄일 양을 정했으면(read id 'l<줄 수>'·'h<HU>' — 사람이 'n줄 줄여'라고 할 때) 그 양만: 1줄 = 본문 줄 피치
    res.amount = { ...amount, px: amount.lines > 0 ? amount.lines * target.pitch_px : amount.hu / PX_HU };
    res.plans = { amount: solve(res.amount.px) };
  } else {
    res.need = lastUsed + 1;
    // 여유: 새 마지막 쪽 끝에 FULL_LEFT_HU 넘게 남기려면 쪽 없애기 높이에 그만큼(+ 1px) 더 — 앞 쪽이 꽉 찼다고 보는 어림(조판으로 확인하고 모자라면 다시 푼다)
    res.marginNeed = res.need + FULL_LEFT_HU / PX_HU + 1;
    res.plans = { margin: solve(res.marginNeed), need: solve(res.need) };
  }
  if (res.trailing && !uniform && !wanted) { const left = res.need - res.trailing.h_px; res.trailing.plan = left > 1 ? solvePlan(units, left) : { saving: 0, risk: 0, picks: [] }; }
  // 차례(위험량이 낮은 양자 단위부터): 문단마다 줄 간격 첫 걸음·장평·자간으로 줄이 주는 첫 단계
  res.ladder = units.flatMap((u) => {
    const line = u.options.find((o) => o.k && o.t === 100); const cond = u.options.find((o) => !o.k && o.t < 100 && o.n != null && o.n < u.lines);
    return [line, cond].filter(Boolean).map((o) => ({ ...pickOf(u, o), cost: o.cost }));
  }).filter((x) => x.saving >= 0.5).sort((a, b) => a.cost - b.cost || b.saving - a.saving).slice(0, 10);
  return res;
}

/** 고른 조합들을 사람 말로 — 같은 바꿈(줄 간격 값·장평·자간 단계·줄 수 변화·높이)끼리 묶어 위험량이 낮은 차례로: 's0/p9·s0/p13 장평·자간 97(−3) 2→1줄 −1,764 HU씩(위험량 1.06씩 = 걸음 0.3 × 3,528 HU)' */
export function groupPicks(picks) {
  const groups = new Map();
  for (const x of picks) {
    const key = [x.table ? 'T' : 'P', x.cur, x.v, x.k, x.t, x.cond, x.lines, x.n, x.h].join('|');
    if (!groups.has(key)) groups.set(key, { ...x, refs: [], savings: [] });
    const g = groups.get(key); g.refs.push(x.ref); g.savings.push(x.saving);
  }
  return [...groups.values()].sort((a, b) => a.risk - b.risk || b.saving - a.saving);
}
function groupText(g) {
  const parts = [];
  if (g.k && g.v != null) parts.push(`줄 간격 ${g.cur}→${g.v}%`); else if (g.k) parts.push(`줄 간격 −${g.k}%p`);
  if (g.t < 100) parts.push(`장평·자간 ${g.t}(−${Math.max(0, (g.cond ?? 100) - g.t)})`);
  const lines = g.n != null && g.lines != null && g.n !== g.lines ? ` ${g.lines}→${g.n}줄` : '';
  const many = g.refs.length > 1;
  const where = g.refs[0].includes('#') ? g.refs.join('·') : unitsAt(g.refs).join('·');
  const sv = many && Math.max(...g.savings) - Math.min(...g.savings) < 1 ? `−${huText(g.savings[0])}씩` : `−${huText(g.savings.reduce((a, x) => a + x, 0))}`;
  const each = many ? '씩' : '';
  return `${where}${many ? `(${g.refs.length}곳)` : ''} ${parts.join('+')}${lines} ${sv}(위험량 ${r2(g.risk)}${each}${g.h ? ` = 걸음 ${r2(g.step ?? 0)} × ${g.h.toLocaleString('en-US')} HU` : ''})`;
}
const list = (picks, n) => { const gs = groupPicks(picks); return gs.slice(0, n).map(groupText).join(' · ') + (gs.length > n ? ` 외 ${gs.length - n}묶음` : ''); };

/** 읽기 보기 글(read view='tighten') — 쪽 쓰임, 덩이, 없앨 높이(HU·줄), 고른 안(조판으로 확인)과 op, 빈 문단 */
export function tightenText(res, { basis = '' } = {}) {
  const out = [];
  out.push(`쪽: ${res.pages}쪽 · 쓴 분량 ${res.used.toFixed(2)}쪽(마지막 쪽 ${Math.round(res.lastFill * 100)}% — 편집기 조판 어림${basis ? `, ${basis}` : ''})`);
  if (res.blocks.length > 1) {
    const one = res.blocks.length - res.multi.length;
    out.push(`덩이 ${res.blocks.length}개(서식이 정한 새 쪽·쪽 넘김 빈 문단에서 나눔 — 조이기는 덩이 안에서만 쪽을 당긴다). 여러 쪽 덩이(마지막 쪽에 쓴 높이): ${res.multi.length ? res.multi.slice(0, 12).map((b) => `${b.from}~${b.to}쪽 ${huText(b.last_px)}${b.push ? '(끝에 쪽 넘김)' : ''}`).join(' · ') + (res.multi.length > 12 ? ` 등 ${res.multi.length}개` : '') : '없음'}${one ? ` · 한 쪽 덩이 ${one}개` : ''}`);
  }
  if (res.pushes?.length) out.push(`쪽 넘김 빈 문단(다음 글을 새 쪽으로 민다 — 빈 문단은 조이지 않는다, 그 앞 덩이를 줄이면 다음 글이 올라온다): ${res.pushes.slice(0, 8).map((x) => `${x.page}쪽 끝 ${x.refs[0]}${x.refs.length > 1 ? `~${x.refs.at(-1).split('/').pop()}` : ''}(${x.refs.length}개) → ${x.next}`).join(' · ')}`);
  if (res.missingPage != null) out.push(`${res.missingPage}쪽은 없다 — 이 문서는 1~${res.pages}쪽이다(id 를 빼면 마지막 쪽을 가장 적게 쓴 여러 쪽 덩이를 본다)`);
  const t = res.target;
  if (!t) return out.join('\n');
  const lines = (px) => (t.pitch_px ? Math.round((px / t.pitch_px) * 10) / 10 : '?');
  out.push(`대상 덩이 ${t.from}~${t.to}쪽 · 본문 높이 ${huText(t.body_px)}${t.pitch_px ? ` · 1줄 ≈ ${huText(t.pitch_px)}(본문 줄 피치 가운데값)` : ''}`);
  if (t.push) out.push(`이 덩이 끝의 빈 문단 ${t.push.refs.length}개가 ${t.push.next} 를 새 쪽으로 민다 — 이 덩이를 줄이면 ${t.push.next} 가 앞 쪽으로 올라온다(새 쪽을 지키려면 그 빈 문단 대신 쪽 나누기)`);
  const tr = res.trailing;
  out.push(`마지막 쪽(${t.to}쪽) ${huText(t.last_px)}(본문의 ${Math.round((t.fill || 0) * 100)}%${t.pitch_px ? `, ${lines(t.last_px)}줄쯤` : ''})${tr ? ` = 글 ${huText(tr.text_px)} + 끝 빈 문단 ${tr.on_last}개 ${huText(tr.h_px)}(빈 문단은 조이기가 바꾸지 않는다)` : ''}`);
  const c = res.chosen;
  if (res.amount) {
    const want = `${res.amount.lines > 0 ? `${res.amount.lines}줄 = ` : ''}${huText(res.amount.px)}`;
    if (!res.plans.amount) out.push(`줄일 양 ${want}: 허용 범위를 다 써도 ${huText(res.maxSaving)} 까지라 닿지 않는다(요청자가 범위 밖의 값을 정했으면 그 값을 format 으로)`);
    else if (c) {
      out.push(`줄일 양 ${want}: 고른 안(조판으로 확인) — 줄어든 높이 ${huText(c.saved_px ?? 0)}(${lines(c.saved_px ?? 0)}줄)${c.pages !== res.pages ? ` · ${res.pages}쪽 → ${c.pages}쪽` : ` · 쪽 수 그대로(${t.to}쪽에 ${huText(c.left_px ?? 0)})`} · 위험량 합 ${c.risk} · ${c.picks.length}곳`);
      if (c.picks.length) out.push(`  위험량이 낮은 차례: ${list(c.picks, 10)}`);
    }
    if (res.ops?.length) out.push(`ops: ${JSON.stringify(res.ops)}`);
  } else if (t.single) { out.push('이 덩이는 한 쪽이라 조여서 없앨 쪽이 없다(쪽 안에 자리를 내려면 id 로 줄일 양 — 줄 수 \'l2\' · HU \'h3500\')'); return out.join('\n'); }
  else {
    out.push(`없앨 높이: 쪽을 없애려면 ${huText(res.need)}(${lines(res.need)}줄) · 여유(새 마지막 쪽 끝에 ${FULL_LEFT_HU} HU 넘게 남김)까지 ${huText(res.marginNeed)} · 허용 범위를 다 쓰면 ${huText(res.maxSaving)}`);
    if (c) {
      const how = c.room_hu != null && !nearlyFull(c.room_hu) ? `여유까지(끝에 ${FULL_LEFT_HU} HU 넘게 남음)`
        : `쪽만 — 여유가 없다(${res.plans.margin ? '여유를 둔 안은 확인에서 모자랐다' : `끝에 ${FULL_LEFT_HU} HU 넘게 남기기는 허용 범위로 닿지 않는다`}) — 한/글에서는 넘칠 수 있다`;
      out.push(`고른 안(조판으로 확인 — ${how}): ${t.to}쪽이 없어진다 → ${c.pages}쪽, 그 덩이 마지막 쪽 ${Math.round((c.fill ?? 0) * 100)}%${c.room_hu != null ? `(끝에 ${c.room_hu.toLocaleString('en-US')} HU 남음)` : ''} · 위험량 합 ${c.risk} · ${c.uniform ? `구역 전체에 같은 값(줄 간격 −${c.uniform.k}%p${c.uniform.t < 100 ? `·장평·자간 ${c.uniform.t}` : ''})` : `${c.picks?.length ?? 0}곳`} · 줄이는 높이 어림 ${huText(c.saving)}`);
      if (c.picks?.length) out.push(`  위험량이 낮은 차례: ${list(c.picks, 10)}`);
    } else if (res.verified?.length) {
      out.push(`확인한 안 ${res.verified.map((x) => `위험량 합 ${x.risk} → ${t.to}쪽에 ${x.left_px != null ? huText(x.left_px) : '?'} 남음`).join(' · ')} — 허용 범위 안의 조이기만으로는 이 덩이의 쪽이 줄지 않는다`);
    } else if (!res.plans.need) {
      out.push(`허용 범위를 다 써도 ${huText(Math.max(0, res.need - res.maxSaving))} 모자라다 — 조이기로는 이 덩이의 쪽이 줄지 않는다(분량은 글로, 요청자가 범위 밖의 값을 정했으면 그 값을 format 으로)`);
    }
    if (res.ops?.length) out.push(`ops: ${JSON.stringify(res.ops)}`);
    if (tr) {
      const tp = tr.plan;
      out.push(`끝 빈 문단 ${tr.refs.length}개(${tr.refs[0]}${tr.refs.length > 1 ? `~${tr.refs.at(-1).split('/').pop()}` : ''}) — 뒤에 글이 없다. 지시가 빈 문단 정리를 허락할 때만: 지우면 없앨 높이는 ${huText(Math.max(0, res.need - tr.h_px))}${tp ? (tp.picks.length ? `(위험량 합 ${tp.risk}, 어림)` : '(조이기 없이 쪽이 준다, 어림)') : '(그래도 허용 범위로 닿지 않는다)'}`);
    }
  }
  out.push(`허용 범위(기준 = 문단 스타일 값): 줄 간격 −${TIGHTEN_LIMITS.lineDownMax}%p 까지 ${TIGHTEN_LIMITS.lineStep}%p 걸음(걸음 위험 1/6 — 180 → 150, ${TIGHTEN_LIMITS.lineFloorAbs}% 밑으로는 내리지 않음) · 장평·자간 −10% 까지 1% 걸음(걸음 위험 0.1 — 장평 100 → 90·자간 −10%p) · 위험량 = 걸음 위험 × 바뀌는 문단·표 높이(HU) ÷ ${RISK_PER_HU.toLocaleString('en-US')}. 넓히지 않고 빈 문단은 그대로. op 꼴: {op:'tighten', at, line_down?|line?, condense?}`);
  return out.join('\n');
}

/** read(view='guide', id='tighten') — 물을 때만 싣는 자세한 쓰는 법 */
export const TIGHTEN_GUIDE = [
  "쪽 맞추기 조이기(tighten) — 글은 그대로 두고 줄 간격·장평·자간을 허용 범위 안에서 줄여 쪽 수를 맞춘다.",
  "· 허용 범위(문단마다, 기준 = 문단 스타일 값 — 이미 조인 문단을 다시 조여도 스타일에서 센다): 줄 간격은 스타일 값 −30%p 까지 5%p 걸음(180% → 150%, 170% → 140%, 100% 밑으로는 내리지 않음), 장평·자간은 스타일 값의 −10% 까지 1% 걸음(condense 95 = 장평 100 → 95·자간 −5%p). 지금 값이 이미 더 좁으면 그대로 두고(넓히지 않는다), 빈 문단은 바꾸지 않는다.",
  "· 위험 점수: 줄 간격 5%p = 1/6(0.17), 장평·자간 1% = 0.1 — 문단 하나에서 실제로 내린 걸음의 '걸음 위험'이다. 계획·확인·영수증은 위험량 = 걸음 위험 × 바뀌는 높이(그 문단·표가 지금 차지하는 높이, HU) ÷ 1,000 으로 센다 — 20줄 문단 하나를 −5%p 내린 것과 1줄 문단 20개를 −5%p 내린 것은 위험량이 같다(바탕글 11pt 180% 면 둘 다 1/6 × 39,600 HU ÷ 1,000 = 6.6). 분석은 없앨 높이(HU)를 위험량 합이 가장 작은 문단별 조합으로 채운다(같으면 줄 간격, 같은 꼴 문단은 고르게). 먼저 여유(새 마지막 쪽 끝에 100 HU 넘게 남김 — dry_run 의 '마지막 쪽이 거의 찼다' 알림이 뜨지 않는 채움)까지, 허용 범위로 닿지 않으면 쪽만 없애는 안.",
  "· 하는 법: read(view='tighten'[, id]) → 없앨 높이(HU·줄)·고른 안(조판으로 확인)과 ops → edit 에 그 ops 그대로(dry_run 이면 pages 의 now·all_applied·used 로 확인). 1줄 ≈ 본문 줄 피치(HU) — 사람이 말하는 'n줄'은 이것으로 바꾼다.",
  "· 허용 범위로 닿지 않으면 분석이 그렇게 알린다 — 그때는 조이기를 시도하지 않는다. 요청자가 범위 밖의 값을 정했으면('장평 80%', '한 줄이 될 때까지 장평을') 그 값을 format 으로 준다(요청자의 지시가 허용 범위보다 앞선다).",
  "· 빈 문단: 쪽 끝에서 다음 글을 새 쪽으로 미는 빈 문단 줄(쪽 넘김)은 서식이 정한 새 쪽처럼 덩이를 나눈다 — 그 앞 덩이를 줄이면 다음 글이 올라온다. 덩이 끝에 글 없이 남은 빈 문단(끝 빈 문단)은 높이를 따로 알린다. 기본: 빈 문단은 그대로 둔다(지시가 허락할 때만 지운다).",
  "· 덩이: 쪽은 서식이 정한 새 쪽(구역·쪽 나누기·문단 앞 쪽 나눔)과 쪽 넘김 빈 문단 사이에서만 당겨진다. 대상 덩이 = 여러 쪽 덩이 가운데 마지막 쪽을 가장 적게 쓴 것(id='p<쪽>' 로 고른다).",
  "· id: '<요청 번호>' = 그 요청의 대기 제안을 모두 반영한 사본(주소가 지금 문서와 달라 ops 는 구역 단위의 고른 꼴 하나) · 'p<쪽>' = 그 쪽을 품은 덩이 · '<요청 번호>/p<쪽>'. 끝에 줄일 양을 붙이면 쪽 대신 그 양을 위험량 합이 가장 작은 조합으로: 'l2' = 2줄(대상 덩이의 본문 줄 피치), 'h3500' = 3,500 HU(예 'p1/l2' — 한 쪽 덩이에도 된다). at = 조일 대상(format 의 at 과 같은 꼴 — 지금 문서 주소).",
  "· op: {op:'tighten', at, line_down?|line?, condense?, reason?} — line_down 은 스타일 값에서 내릴 %p, at 의 문단이 품은 표(칸·캡션 문단)도 함께 조인다. 표는 표 하나를 한 덩어리로 잰다(위험은 문단 하나처럼).",
  "· dry_run_id 를 주면(read(view='tighten', id='p<쪽>', dry_run_id)) 그 dry_run 을 반영한 사본을 잰다 — 고른 안은 ops 대신 patch(이번 호출의 insert 문단은 {op, paragraph, merge:{format}}, 있던 문단·표는 {add:{op:'tighten', at}})로 주고, edit({dry_run_id, patch, dry_run:true}) 로 다시 확인한다.",
  "· dry_run 영수증의 pages.sparse[].fix: 이번 호출로 새로 생긴 거의 빈 쪽(앞 2개까지)을 앞 쪽으로 당기는 위험량이 가장 작은 안 — 그 쪽 글 높이 + 100 HU 를 앞 새 쪽(서식이 정한 쪽 시작)부터 그 쪽까지에서 줄인 것을 조판으로 확인한 값과 patch.",
  "· 되돌리기는 제안 되돌리기로(조이기 op 는 넓히지 않는다).",
  "· 어림·확인은 편집기 조판이라 한/글과 다를 수 있다 — 쪽 수가 꼭 맞아야 하면 여유까지 채운 안을 쓴다.",
].join('\n');
