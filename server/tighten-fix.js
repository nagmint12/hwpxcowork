// [hwpx-cowork] 2026-12-11 쪽 맞추기 안 → dry_run 의 patch(사용자 지시 — dry_run 영수증에 새로 생긴 거의 빈 쪽을 앞 쪽으로 당기는 위험량이 가장 작은 안을,
// 그대로 쓸 수 있는 꼴로). 안은 모두 반영한 사본(dry_run 의 사본)의 주소로 나온다 — 이번 호출이 넣은 문단은 지금 문서에 주소가 없고, 있던 문단도 넣기만큼 밀려 있다.
// 사본의 본문 글과 지금 문서의 본문 글을 맞대어(diffArrays) 사본 문단마다
//   · 같은 글 → 지금 문서 주소 → patch {add:{op:'tighten', at, line_down?, condense?}}(구조 op restyle — 대기 제안의 주소 옮기기를 받는다)
//   · 이번 호출 insert 의 문단 줄과 같은 글 → 그 op 의 그 문단 → patch {op, paragraph, merge:{format}}(줄 간격·장평·자간 값 — 스타일 값에서 내린 값)
//   · 바뀐 문단(지운 수 = 넣은 수인 덩이) → 지금 문서 주소
//   · 그 밖(뼈대·insert_document·새 표의 칸 등) → unmapped(그 몫은 저장 뒤 read(view='tighten'))
// 순수 함수(시험 tests/tighten_fix.test.mjs) — 글은 빈칸을 뺀 꼴로 견준다.
import { diffArrays } from 'diff';
import { unitsAt, PX_HU } from './tighten-plan.js';

const norm = (t) => String(t ?? '').replace(/\s+/g, '');

/** 엔진 문서의 본문 문단 글(구역마다) — server/layout-worker.js bodyTexts 와 같은 셈 */
export const docBodyTexts = (doc) => doc.sections.map((S, i) => S.bodyParas.map((_, k) => { try { return doc.text(`s${i}/p${k}`, 'final'); } catch { return ''; } }));

/** 이번 호출 insert op 의 문단 줄 → [{ op, paragraph, key }] (줄바꿈이 든 글은 반영할 때 문단이 갈린다 — 줄마다 같은 op 문단) */
export function insertLines(ops) {
  const out = [];
  (Array.isArray(ops) ? ops : []).forEach((o, i) => {
    if (!o || o.op !== 'insert' || /\/n\d+/.test(String(o.after ?? ''))) return;   // 표 칸 안 넣기는 본문 문단이 아니다
    const list = Array.isArray(o.paragraphs) ? o.paragraphs : [{ text: o.text ?? '' }];
    list.forEach((p, j) => {
      const text = Array.isArray(p?.runs) ? p.runs.map((r) => r?.text ?? '').join('') : (p?.text ?? '');
      for (const line of String(text).split('\n')) out.push({ op: i, paragraph: j, key: norm(line) });
    });
  });
  return out;
}

/**
 * 사본(모두 반영) 주소 → 출처. nowTexts·afterTexts = 구역마다 본문 문단 글, ops = 이번 호출의 원래 ops(dry_run 이 기억한 것 — patch 번호의 기준)
 * → Map('s0/p12' → { now:'s0/p9' } | { op, paragraph })
 */
export function mapAfterRefs(nowTexts, afterTexts, ops) {
  const flat = (texts) => texts.flatMap((list, si) => list.map((t, k) => ({ ref: `s${si}/p${k}`, key: norm(t) })));
  const A = flat(nowTexts); const B = flat(afterTexts);
  const pool = new Map();
  for (const x of insertLines(ops)) { if (!pool.has(x.key)) pool.set(x.key, []); pool.get(x.key).push(x); }
  const out = new Map(); let ia = 0; let ib = 0;
  const parts = diffArrays(A.map((x) => x.key), B.map((x) => x.key));
  for (let n = 0; n < parts.length; n++) {
    const part = parts[n];
    if (!part.added && !part.removed) { for (let c = 0; c < part.count; c++) out.set(B[ib + c].ref, { now: A[ia + c].ref }); ia += part.count; ib += part.count; continue; }
    // 바뀐 덩이: 지운 것(removed)과 넣은 것(added)을 함께 본다
    let removed = 0; let added = 0;
    if (part.removed) { removed = part.count; if (parts[n + 1]?.added) added = parts[++n].count; }
    else { added = part.count; if (parts[n + 1]?.removed) removed = parts[++n].count; }
    const left = [];
    for (let c = 0; c < added; c++) {
      const b = B[ib + c]; const q = pool.get(b.key);
      if (q?.length) { const x = q.shift(); out.set(b.ref, { op: x.op, paragraph: x.paragraph }); } else left.push(b);
    }
    if (left.length && left.length === removed) left.forEach((b, c) => out.set(b.ref, { now: A[ia + c].ref }));
    ia += removed; ib += added;
  }
  return out;
}

const refRe = /^(s\d+\/p\d+)(.*)$/;
const PATCH_PARAS = 400;   // 문단 고침 항목이 이보다 많으면 op 째로(patch 한도 500 — add 몫을 남긴다)

/**
 * 고른 안(사본 주소의 picks) → { patch, mapped:{ insert, existing }, unmapped:[사본 주소], approx(줄바꿈으로 갈린 문단을 한 op 문단으로 묶음) }.
 * charOf: 사본 주소 → { ratioPct, spacingPct }(장평·자간 단계 t 의 값 — server/layout-worker.js withChars)
 */
export function planPatch(picks, map, ops, { charOf = new Map(), reason = '쪽 맞추기' } = {}) {
  const groups = new Map(); const byPara = new Map(); const unmapped = []; let approx = false;
  for (const x of picks || []) {
    const m = refRe.exec(String(x.ref)); const src = m ? map.get(m[1]) : null;
    if (!src) { unmapped.push(x.ref); continue; }
    if (src.now) {
      const key = `${x.k}|${x.t}`;
      if (!groups.has(key)) groups.set(key, { k: x.k, t: x.t, paras: [], tables: [] });
      if (m[2]) groups.get(key).tables.push(src.now + m[2]); else groups.get(key).paras.push(src.now);
      continue;
    }
    if (m[2]) { unmapped.push(x.ref); continue; }   // 이번 호출이 넣은 문단의 표 — 새 표는 op 의 칸 꼴로만 고친다
    const key = `${src.op}|${src.paragraph}`; const prev = byPara.get(key);
    const char = x.t < 100 ? (charOf.get?.(x.ref) || x.char || null) : null;
    if (prev) {
      approx = true;
      // 한 op 문단이 여러 문단으로 갈렸다 — 더 많이 내린 값 하나로(그 문단 줄 모두에 든다)
      if ((x.v ?? Infinity) < (prev.v ?? Infinity)) prev.v = x.v;
      if (char && (!prev.char || char.ratioPct < prev.char.ratioPct)) prev.char = char;
      continue;
    }
    byPara.set(key, { op: src.op, paragraph: src.paragraph, v: x.k ? x.v : null, char });
  }
  const patch = [];
  for (const g of [...byPara.values()].sort((a, b) => a.op - b.op || a.paragraph - b.paragraph)) {
    const o = ops[g.op]; const base = Array.isArray(o?.paragraphs) ? o.paragraphs[g.paragraph] : { text: o?.text ?? '', ...(o?.style ? { style: o.style } : {}) };
    const f = base?.format && typeof base.format === 'object' ? base.format : {};
    const format = { ...f };
    if (g.v != null) format.paragraph = { ...(f.paragraph || {}), lineSpacing: { type: 'PERCENT', value: g.v } };
    if (g.char) format.char = { ...(f.char || {}), ratioPct: g.char.ratioPct, spacingPct: g.char.spacingPct };
    if (g.v == null && !g.char) continue;
    patch.push({ op: g.op, paragraph: g.paragraph, merge: { format } });
  }
  // patch 는 한 번에 500 항목까지(server/mcp2/dry-run-store.js) — 넘치면 문단 고침이 많은 op 는 op 째 바꾼다({op, set:고친 op})
  if (patch.length > PATCH_PARAS) {
    const per = new Map(); for (const x of patch) per.set(x.op, [...(per.get(x.op) || []), x]);
    const whole = [...per.entries()].sort((a, b) => b[1].length - a[1].length);
    let n = patch.length; const swap = new Set();
    for (const [oi, list] of whole) { if (n <= PATCH_PARAS) break; swap.add(oi); n -= list.length - 1; }
    const next = [];
    for (const [oi, list] of per) {
      if (!swap.has(oi)) { next.push(...list); continue; }
      const o = structuredClone(ops[oi]); const paras = Array.isArray(o.paragraphs) ? o.paragraphs : [{ text: o.text ?? '', ...(o.style ? { style: o.style } : {}) }];
      for (const x of list) paras[x.paragraph] = { ...paras[x.paragraph], format: x.merge.format };
      delete o.text; delete o.style; o.paragraphs = paras;
      next.push({ op: oi, set: o });
    }
    patch.length = 0; patch.push(...next.sort((a, b) => a.op - b.op));
  }
  const adds = [...groups.values()].sort((a, b) => b.k - a.k || a.t - b.t)
    .map((g) => ({ op: 'tighten', at: [...unitsAt(g.paras), ...g.tables], ...(g.k ? { line_down: g.k } : {}), ...(g.t < 100 ? { condense: g.t } : {}), reason }));
  if (adds.length) patch.push({ add: adds });
  return { patch, mapped: { insert: byPara.size, existing: [...groups.values()].reduce((n, g) => n + g.paras.length + g.tables.length, 0) }, unmapped, approx };
}

const hu = (px) => Math.round(px * PX_HU).toLocaleString('en-US');
const SKIP_TEXT = {
  flow: '다음 쪽이 흐름으로 이어진다(서식이 정한 새 쪽 앞이 아니다 — 밀린 표·그림 등) — 당기는 안을 재지 않았다',
  long: '앞 새 쪽부터 덩이가 길어 이 영수증에서는 재지 않았다',
  time: '시간 한도로 이 영수증에서는 재지 않았다',
  later: '이 영수증은 앞 2쪽만 잰다',
};
/**
 * 작업자의 sparsePlans 한 건 + 매핑 → 영수증 sparse[].fix(사람 말 text 와 patch). dryRunId 가 있으면 다시 확인하는 호출을 적는다
 */
export function sparseFix(plan, { map = null, ops = [], dryRunId = null } = {}) {
  const page = plan.page + 1; const readCall = `read(view='tighten', id='p${page}'${dryRunId ? `, dry_run_id='${dryRunId}'` : ''})`;
  if (plan.later || plan.skip) {
    const why = SKIP_TEXT[plan.later ? 'later' : plan.skip] || '이 쪽만 떼어 잰 조판이 원래와 달라 안을 내지 않았다';
    return { text: `${why} — ${readCall}` };
  }
  if (plan.none) return { text: `${page}쪽 글(${hu(plan.need_px)} HU)을 앞 쪽으로 당기기에는 허용 범위(줄 간격 −30%p·장평·자간 −10%)로 ${hu(plan.max_px ?? 0)} HU 까지만 줄어든다 — 글을 줄이거나 쪽 나눔 자리를 옮긴다` };
  const c = plan.chosen; const pp = map ? planPatch(c.picks, map, ops) : { patch: [], mapped: { insert: 0, existing: 0 }, unmapped: c.picks.map((x) => x.ref), approx: false };
  const ok = c.pages != null && plan.page > 0;
  const where = `${plan.from + 1}~${page}쪽`;
  const res = ok ? `조판으로 확인 — ${page}쪽이 없어지고 ${page - 1}쪽 끝에 ${c.room_hu != null ? `${c.room_hu.toLocaleString('en-US')} HU` : '자리가'} 남음` : '확인 조판 없음';
  const parts = [`${page}쪽 글 ${hu(plan.need_px)} HU 를 앞 쪽으로: ${where}에서 ${hu(plan.margin_px)} HU(여유 100 HU 포함) 줄이는 위험량이 가장 작은 안(${res}) · 위험량 합 ${c.risk} · ${c.picks.length}곳`];
  if (pp.mapped.insert) parts.push(`이번 호출의 넣기 문단 ${pp.mapped.insert}개는 {op, paragraph, merge:{format}}`);
  if (pp.mapped.existing) parts.push(`있던 문단·표 ${pp.mapped.existing}곳은 {add:{op:'tighten', at}}`);
  if (pp.unmapped.length) parts.push(`op 로 잇지 못한 ${pp.unmapped.length}곳(${pp.unmapped.slice(0, 3).join('·')}${pp.unmapped.length > 3 ? ' …' : ''})은 저장 뒤 read(view='tighten', id='p${page}')`);
  if (pp.approx) parts.push('줄바꿈으로 갈린 op 문단은 더 많이 내린 값 하나로');
  const usable = pp.patch.length && !pp.unmapped.length;
  if (pp.patch.length) parts.push(`${dryRunId ? `edit({dry_run_id:'${dryRunId}', patch, dry_run:true})` : 'edit({dry_run_id, patch, dry_run:true})'} 로 다시 확인한다`);
  return { text: parts.join(' · '), risk: c.risk, hu: Math.round(plan.margin_px * PX_HU), ...(c.room_hu != null ? { room_hu: c.room_hu } : {}), ...(pp.patch.length ? { patch: pp.patch } : {}), ...(usable ? {} : { partial: true }) };
}
