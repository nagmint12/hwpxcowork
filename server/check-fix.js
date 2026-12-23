// [hwpx-cowork] 2026-12-22 서식 점검의 고침을 그대로 낼 수 있는 꼴(edit 의 patch·ops)로 — 근거: 기관 서식 작성 기록에서 바로 낼 patch 가 함께 온 알림
// (쪽 끝에 홀로 남은 제목)은 대부분 고쳐졌고, 글로만 온 알림(좁은 칸 줄 바뀜·배경 그림 칸)은 대부분 남았다.
// 차례: 점검 항목(모두 반영한 사본의 주소) → 그 표의 출처(이번 호출의 새 표 · 예시에서 넣은 표 · 문서에 있던 표) → 조판 작업자가 후보를 재고 한데 모아 확인
// (server/check-fix-layout.js) → 확인된 것만 출처의 주소로 옮겨 patch 하나(또는 지금 문서의 op)로.
//  · 이번 호출의 새 표(table op)      {op:i, append:{edits:[표 고치기 op…]}} — 칸 너비만(새 표의 칸 글 모양은 그 op 로 줄 길이 없다)
//    도식 표(diagram)면              {op:i, merge:{'diagram.cols_mm':[…]}}
//  · 예시에서 넣은 표(insert_document·skeleton)  {op:i, append:{fill:[{op:'tighten'|'table_edit', 예시 주소}…]}}
//  · 문서에 있던 표                    {add:[{op:'tighten'|'table_edit', 지금 문서 주소}…]}
// 고침은 받아도 되고 안 받아도 되는 사실이다(저장·완료를 막지 않는다). 확인하지 못한 것은 내지 않고 항목 글에 사실(한 줄에 몇 자까지)만 더한다.
// 끄기: 환경 HWPX_COWORK_CHECK_FIX=0
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync } from '../engine/toc.js';
import { scanTables } from '../engine/table.js';
import { tableGeometry } from '../engine/table-edit.js';
import { layoutChecker } from './layout-check.js';
import { committedOpOf, redoOpen, redoPlan } from './mcp2/dry-run-store.js';
import { agencySkillOn } from './agency-flag.js';

export const checkFixOn = () => process.env.HWPX_COWORK_CHECK_FIX !== '0';
const BUDGET_MS = 3000;            // 작업자의 재기·확인 예산(config.verify.pages.checkFixBudgetMs)
const RECEIPT = { items: 12, chars: 3000 };   // 영수증에 싣는 patch(항목 = 표 하나의 고침 하나) — 넘치면 앞의 것만, 모두는 read(view='check')
const VIEW = { items: 80, chars: 16000 };
const GIVEN = { table_width: (w) => [{ op: 'table', width_mm: w }], tall_inline: () => [{ op: 'table', treat_as_char: false, page_break: 'CELL' }] };
const bodyOf = (ref) => /^s\d+\/p\d+/.exec(String(ref || ''))?.[0] || null;
const K = 1e6;
const NEW = new Set(['new', 'diagram']);   // 이번 호출이 만든 표 — 칸 글의 장평·자간은 고침으로 내지 않는다

/** 반영 흉내의 시작에 부른다: 지금 문서의 본문 주소가 반영마다 옮겨진 자리를 사본 meta 의 문단 변화 이력(server/para-trail.js trailRemap)에 함께 적게 한다 */
export function startTrail(meta, sizes) {
  const secs = {}; (sizes || []).forEach((n, s) => { secs[s] = Array.from({ length: n }, (_, i) => s * K + i); });
  const point = { v: 'check-fix', at: new Date().toISOString(), secs };
  meta.paraTrail = { ...(meta.paraTrail || {}), points: [...(meta.paraTrail?.points || []), point] };
  return point;
}
/** 반영 흉내의 끝에 부른다 → { items:[반영한 제안의 출처], now: Map(사본 본문 주소 → 지금 문서 본문 주소) } */
export function takeOrigins(todo, made, point) {
  const now = new Map();
  for (const [s, arr] of Object.entries(point?.secs || {})) arr.forEach((n, i) => { if (n >= 0) now.set(`s${Math.floor(n / K)}/p${n % K}`, `s${s}/p${i}`); });
  const items = todo.filter((p) => p.status === 'applied').map((p) => ({
    pid: p.pid, op: made.get(p.pid) ?? null, type: p.type,
    ...(p.type === 'table' && p.tableKey ? { tableKey: p.tableKey } : {}), ...(p.type === 'table_edit' ? { edits: true } : {}),
    ...(p.type === 'insert' ? { refs: [p.insertedRef, ...(p.extraRefs || [])].filter(Boolean) } : {}),
    ...(p.type === 'page_layout' && p.layoutInsertions?.length ? { inserted: p.layoutInsertions.map((b) => b.refs), layoutOps: p.pageLayout?.ops || [] } : {}),
  }));
  return { items, now };
}

const tableMemo = new WeakMap();
const tablesOf = (doc) => { let m = tableMemo.get(doc); if (!m) { m = doc.sections.map((sec) => scanTables(sec).tables.filter((t) => !t.hidden)); tableMemo.set(doc, m); } return m; };
const tableAt = (doc, key) => tablesOf(doc)[Number(/^s(\d+)/.exec(key)?.[1])]?.find((t) => t.key === key) || null;
const cellOf = (t, row, col) => t?.cells.find((c) => c.row === row && c.col === col) || null;
const shape = (t) => `${t.rows}x${t.cols}|${t.cells.map((c) => `${c.row},${c.col},${c.rowSpan},${c.colSpan}`).join(';')}`;
const inRange = (t, from, to) => { const m = /^s(\d+)\/p(\d+)/.exec(t.key); const at = Number(m[1]) * K + Number(m[2]); return at >= from && at <= to; };
const posOf = (ref) => { const m = /^s(\d+)\/p(\d+)/.exec(String(ref || '')); return m ? Number(m[1]) * K + Number(m[2]) : null; };

/** 예시에서 넣은 덩이의 표들 ↔ 예시 문서의 표들: 차례대로 짝(수와 칸 구성이 모두 같을 때), 아니면 칸 구성이 양쪽에 하나뿐인 표만 → Map(사본 표 열쇠 → 예시 표) */
function pairExample(after, refs, exDoc, layoutOp) {
  const set = new Set(refs); const mine = tablesOf(after).flat().filter((t) => set.has(bodyOf(t.key)));
  const from = posOf(layoutOp.from) ?? 0; const to = posOf(layoutOp.to) ?? Infinity;
  const theirs = tablesOf(exDoc).flat().filter((t) => inRange(t, from, to));
  const a = mine.map(shape); const b = theirs.map(shape); const out = new Map();
  if (a.length === b.length && a.every((s, i) => s === b[i])) mine.forEach((t, i) => out.set(t.key, theirs[i]));
  else mine.forEach((t, i) => { if (a.filter((s) => s === a[i]).length === 1 && b.filter((s) => s === a[i]).length === 1) out.set(t.key, theirs[b.indexOf(a[i])]); });
  return out;
}

/**
 * 표마다 출처: { kind:'new'|'example'|'now', group(고침을 모을 자리), key(그 자리에서 쓰는 표 열쇠), table?(그 자리의 표 — 칸 문단 주소를 옮길 때), op?, call? } | null(고칠 길이 없음 — 글로만)
 * call = { ops, id() } — 그 op 가 든 dry_run(이번 호출이거나 앞서 저장한 호출)
 */
async function originsOf(service, id, meta, { after, keys, origins, callOf, nowDoc, lap }) {
  const out = new Map(); const pairs = new Map(); let now = null;
  for (const key of keys) {
    const body = bodyOf(key); const t = tableAt(after, key); if (!t) continue;
    const own = origins?.items.find((x) => bodyOf(x.tableKey) === body && x.tableKey);
    if (own) {
      const c = own.tableKey === key ? callOf(own) : null; const raw = c?.ops?.[c.op];
      // 도식 표(diagram)는 edits 를 받지 않는다 — 너비는 그 diagram 의 cols_mm 으로(열 수가 같을 때)
      if (raw?.op === 'table' && raw.diagram) { if (Array.isArray(raw.diagram.cols_mm) && raw.diagram.cols_mm.length === t.cols) out.set(key, { kind: 'diagram', group: `${c.id}|${c.op}`, op: c.op, call: c, key, cols: raw.diagram.cols_mm.map(Number), sized: raw.diagram.width_mm != null }); }
      else if (raw?.op === 'table' && agencySkillOn()) out.set(key, { kind: 'new', group: `${c.id}|${c.op}`, op: c.op, call: c, key });
      continue;
    }
    const ins = origins?.items.find((x) => x.inserted?.some((l) => l.includes(body)));
    if (ins) {
      const c = callOf(ins); const raw = c?.ops?.[c.op]; const at = ins.inserted.findIndex((l) => l.includes(body));
      const src = ins.layoutOps.filter((o) => ['insert_document', 'skeleton'].includes(o.op) && o.attachment_id != null);
      if (raw && ['insert_document', 'skeleton'].includes(raw.op) && src.length === 1 && ins.inserted.length === 1 && !raw.xml) {
        const pk = `${ins.pid}|${at}`;
        if (!pairs.has(pk)) { let m = null; try { m = pairExample(after, ins.inserted[at], (lap('origins0'), service._layoutDocument({ id, meta }, String(src[0].attachment_id), src[0], { readOnly: true })), src[0]); lap(`example${pairs.size}`); } catch (e) { if (!e?.code) throw e; } pairs.set(pk, m); }
        const ex = pairs.get(pk)?.get(key); if (ex) out.set(key, { kind: 'example', group: `${c.id}|${c.op}`, op: c.op, call: c, key: ex.key, table: ex });
      }
      continue;
    }
    const from = origins ? origins.now.get(body) : body; if (!from) continue;
    if (!now) { lap('origins1'); now = nowDoc ? await nowDoc() : after; lap('nowDoc'); } if (!now) continue;
    const nk = from + key.slice(body.length); const nt = tableAt(now, nk);
    if (nt && shape(nt) === shape(t)) {
      // 이번 호출이 그 표를 고치면(table_edit) 고침도 그 op 의 ops 끝에
      out.set(key, { kind: 'now', group: 'now', key: nk, table: nt });
    }
  }
  return out;
}

/** 자동 글머리와 겹치는 글 앞 기호 하나를 지우는 고침 — 이번 호출 insert 의 문단(글이 같은 문단이 하나일 때) 또는 지금 문서의 문단(글이 그대로일 때) → { o, f } | null */
function bulletFix(after, ref, origins, callOf, nowText) {
  let text = ''; try { text = after.text(ref, 'final'); } catch { return null; }
  const m = /^\s*(\S)\s*/u.exec(text); if (!m || !text.slice(m[0].length).trim()) return null;
  const own = origins?.items.find((x) => x.refs?.includes(ref));
  if (own) {
    const c = callOf(own); const raw = c?.ops?.[c.op]; if (raw?.op !== 'insert') return null;
    const list = Array.isArray(raw.paragraphs) ? raw.paragraphs : [raw]; const hit = list.flatMap((p, j) => (typeof p?.text === 'string' && !p.runs && p.text.trim() === text.trim() ? [j] : []));
    return hit.length === 1 ? { o: { kind: 'insert', group: `${c.id}|${c.op}`, op: c.op, call: c, key: ref }, f: { paragraph: hit[0], text: list[hit[0]].text.replace(/^\s*\S\s*/u, '') } } : null;
  }
  const now = origins ? origins.now.get(ref) : ref; if (!now || origins?.items.some((x) => x.inserted?.some((l) => l.includes(ref)))) return null;
  if (nowText(now) !== text) return null;   // 이번 호출이 쓴 글이면 그 op 의 글을 고칠 일이다(지금 문서에 없는 글은 replace 로 찾지 못한다)
  return { o: { kind: 'now', group: 'now', key: now }, f: { find: m[0], occurrence: text.split(m[0]).length > 2 ? 1 : null } };
}

/** 's0/p5/n3','…/n4','…/n5' → 's0/p5/n3..n5' */
function packRefs(refs) {
  const out = []; let run = null;
  const flush = () => { if (run) out.push(run.n > run.a ? (run.n - run.a > 1 ? [`${run.p}/n${run.a}..n${run.n}`] : [`${run.p}/n${run.a}`, `${run.p}/n${run.n}`]) : [`${run.p}/n${run.a}`]); run = null; };
  for (const ref of refs) {
    const m = /^(.*)\/n(\d+)$/.exec(ref); if (!m) { flush(); out.push([ref]); continue; }
    if (run && run.p === m[1] && Number(m[2]) === run.n + 1) { run.n++; continue; }
    flush(); run = { p: m[1], a: Number(m[2]), n: Number(m[2]) };
  }
  flush(); return out.flat();
}

/**
 * 점검 항목의 고침을 찾아 확인한다 → null(고칠 항목 없음·꺼짐) | { fixes:[{ ids, origin, op꼴 재료 }], facts, targets, after, ms }.
 * bytes = 점검한 사본, wraps·imgs = 쪽 수 어림의 cellWraps·imgBoxes(고칠 것만), items = 점검 항목(폭 넘침 등), all = 새로 생긴 것만이 아니라 모두(read(view='check'))
 */
export async function planCheckFixes(service, id, { bytes, meta, wraps = [], imgs = [], items = [], known = [], shown, origins = null, call = null, nowDoc = null, leftMs = Infinity, waitMs, sparseBelow, all = false, viewer = null, version = null } = {}) {
  if (!checkFixOn() || !bytes) return null;
  const pick = (list) => (list || []).filter((x) => all || x.fresh);
  const given = pick(items).filter((x) => GIVEN[x.kind] && x.ref && (x.kind !== 'table_width' || x.limitMm > 0));
  const ws = pick(wraps).filter((x) => x.at); const is = pick(imgs).slice(0, 4); const bullets = pick(items).filter((x) => x.kind === 'bullet_overlap' && x.ref);
  if (!ws.length && !is.length && !given.length && !bullets.length) return null;
  const budgetMs = Math.min(Number(service.cfg?.verify?.pages?.checkFixBudgetMs) || BUDGET_MS, leftMs - 1500);
  if (!(budgetMs >= 500)) return null;
  const t0 = Date.now(); const main = {}; let at = performance.now(); const lap = (k) => { const n = performance.now(); main[k] = Math.round((n - at) * 10) / 10; at = n; };
  // 본 프로세스에서 사본을 다시 열지 않는다: 반영 흉내가 만든 그 사본(bytes 를 낸 문서 — 읽기만 한다)이 있으면 그것을 쓴다
  const after = origins?.doc || new HwpxDoc(containerFromBytesSync(new Uint8Array(bytes))); lap('open');
  // 앞서 저장한 제안의 op(같은 문서의 dry_run 기록 — 그 저장을 patch 로 다시 내는 길). 이 고침을 받을 사람(viewer)이 그대로 낼 수 있는 것만: 그 사람이 낸 저장이고 요청이 열려 있고,
  // 사람이 그 사이 정한 것이 있어도 나눠 다시 낼 수 있을 때(redoPlan). 아니면 글로만 — 받아서 내면 거절되는 patch 를 권하지 않는다
  const live = service._metaView(id);
  const savedOp = (pid) => { const s = committedOpOf(service, id, pid); return s && (s.entry.by ?? null) === (viewer ?? null) && redoOpen(live, s.entry) && !redoPlan(s.entry, live.proposals, { touched: new Set([s.op]) }).error ? { id: s.id, ops: s.ops, op: s.op } : null; };
  const callOf = (o) => (o.op != null && call ? { ...call, op: o.op } : (() => { const c = call?.byPid?.get(o.pid); return c != null ? { ...call, op: c } : savedOp(o.pid); })());
  const keys = new Set([...ws, ...is, ...given].map((x) => x.ref));
  let nd = null; const nowOnce = nowDoc ? async () => (nd ??= await nowDoc()) : null;
  for (const k of keys) tableAt(after, k); lap('tables');
  const from = await originsOf(service, id, meta, { after, keys, origins, callOf, nowDoc: nowOnce, lap }); lap('origins');
  const targets = new Map(); const job = { wraps: [], imgs: [], given: [] };
  // 칸 문단(사본) → 그 출처의 주소: 같은 칸의 같은 차례 문단(그 칸의 문단 수가 같을 때)
  const refIn = (o, key, row, col, at) => { const c = cellOf(tableAt(after, key), row, col); const d = cellOf(o.table, row, col); const pi = c?.paras.findIndex((p) => p.ref === at) ?? -1; return pi >= 0 && d && d.paras.length === c.paras.length ? d.paras[pi].ref : null; };
  ws.forEach((x, i) => { const o = from.get(x.ref) || null; const ref = o && !NEW.has(o.kind) ? refIn(o, x.ref, x.row, x.col, x.at) : null; targets.set(`w${i}`, { kind: 'cell_wrap', x, o, ref }); job.wraps.push({ id: `w${i}`, ref: x.ref, row: x.row, col: x.col, at: x.at, condense: !!ref, widths: !!o }); });
  is.forEach((x, i) => {
    const o = from.get(x.ref) || null; const c = cellOf(tableAt(after, x.ref), x.row, x.col); const ok = o && !NEW.has(o.kind) && !!cellOf(o.table, x.row, x.col) && !c?.paras.some((p) => p.members?.length > 1);
    targets.set(`i${i}`, { kind: 'img_box', x, o }); job.imgs.push({ id: `i${i}`, ref: x.ref, row: x.row, col: x.col, need: Math.ceil(x.example / 4), textHu: x.textHu, lines: x.lines, condense: ok });
  });
  given.forEach((x, i) => { const o = from.get(x.ref) || null; if (!o || (o.kind === 'diagram' && x.kind !== 'table_width')) return; targets.set(`g${i}`, { kind: x.kind, x, o }); job.given.push({ id: `g${i}`, table: x.ref, ops: GIVEN[x.kind](x.limitMm) }); });
  const nowD = bullets.length ? (nowOnce ? await nowOnce() : origins ? null : after) : null; const nowText = (ref) => { try { return nowD ? nowD.text(ref, 'final') : null; } catch { return null; } };
  const direct = bullets.slice(0, 20).flatMap((x, i) => { const g = bulletFix(after, x.ref, origins, callOf, nowText); if (!g) return []; targets.set(`b${i}`, { kind: 'bullet_overlap', x, o: g.o }); return [{ ids: [`b${i}`], op: 'text', ...g.f }]; });
  if (!job.wraps.length && !job.imgs.length && !job.given.length && !direct.length) return null;
  lap('job');
  const r = !job.wraps.length && !job.imgs.length && !job.given.length ? { ok: true, data: { fixes: [], facts: {}, tries: 0, ms: 0 } } : await layoutChecker().tighten({ bytes, ...job, before: { wraps: known, pages: shown?.pages }, budgetMs, sparseBelow }, { kind: 'checkFix', waitMs, timeoutMs: Math.max(20000, budgetMs * 4) });
  if (process.env.HWPX_COWORK_CHECK_FIX === 'log') console.error('[check_fix]', JSON.stringify({ ms: Date.now() - t0, main, ok: r?.ok, reason: r?.reason || r?.error, marks: r?.data?.marks, job: [job.wraps.length, job.imgs.length, job.given.length], fixes: r?.data?.fixes?.length, left: [...targets].filter(([k]) => !r?.data?.fixes?.some((f) => f.ids.includes(k))).map(([k, t]) => [k, t.x.ref, t.o?.kind ?? null, !!t.ref, r?.data?.facts?.[k]?.why ?? null]) }));
  if (!r?.ok) return null;
  const d = r.data; d.fixes.push(...direct);
  // 항목 글에 더할 사실(고침이 없는 칸 — 한 줄에 몇 자까지)
  const fixed = new Set(d.fixes.flatMap((f) => f.ids));
  for (const [k, t] of targets) { const f = d.facts[k]; if (!f || fixed.has(k)) continue; if (t.kind === 'cell_wrap' && f.fits) Object.assign(t.x, { fits: f.fits, ...(f.fits90 > f.fits ? { fits90: f.fits90 } : {}) }); if (t.kind === 'img_box' && f.cut) Object.assign(t.x, { cut: f.cut, cutChars: f.cutChars }); }
  // 기억에 남는 것(dry_run 항목)은 표·문서를 붙잡지 않게 출처의 이름만
  for (const [k, t] of targets) targets.set(k, { kind: t.kind, ref: t.ref ?? null, o: t.o ? { kind: t.o.kind, group: t.o.group, op: t.o.op ?? null, key: t.o.key, ...(t.o.cols ? { cols: t.o.cols, sized: t.o.sized } : {}), call: t.o.call ? { id: t.o.call.id } : null } : null });
  const heads = new Set((shown?.heads || []).map((h) => h.text)); const thin = new Set((shown?.sparseSig || []).map(([, g]) => g));
  return { version, fixes: d.fixes, facts: d.facts, targets, pages: d.after?.pages ?? null, newHeads: (d.after?.heads || []).filter((h) => !heads.has(h.text)), newSparse: (d.after?.sparse || []).filter(([, g]) => !thin.has(g)).map(([p]) => p), partial: !!d.after?.partial, tries: d.tries, ms: Date.now() - t0, layoutMs: d.ms };
}

/** 지금 문서의 주소를 받을 AI 가 읽은 판의 주소로 바꾼 계획(그 판에 없던 문단의 고침은 뺀다 — server/format-check-service.js _refsBack). 기억해 둔 계획은 그대로 둔다 */
function inReaderRefs(plan, back) {
  const targets = new Map([...plan.targets].map(([k, t]) => {
    if (t.o?.kind !== 'now') return [k, t];
    const key = back(t.o.key); const ref = t.ref ? back(t.ref) : null;
    return [k, key == null || (t.ref && ref == null) ? { ...t, o: null } : { ...t, ref, o: { ...t.o, key } }];
  }));
  return { ...plan, targets, fixes: plan.fixes.filter((f) => f.ids.every((x) => targets.get(x)?.o)) };
}

/** 확인된 고침 → { patch, id } | { ops } (limits 안에서 앞의 것부터) + 셈. 한 patch 는 dry_run 하나의 것이다 */
export function fixPatch(plan, limits = RECEIPT) {
  if (!plan?.fixes?.length) return null;
  // 어느 dry_run 의 patch 인가: 고침이 가장 많은 호출(문서에 있던 표의 고침은 어느 patch 에나 add 로 든다)
  const per = new Map(); for (const f of plan.fixes) { const o = plan.targets.get(f.ids[0])?.o; if (o?.call) per.set(o.call.id, (per.get(o.call.id) || 0) + f.ids.length); }
  const id = [...per].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const groups = new Map(); let items = 0; const done = [];
  const build = () => {
    const patch = [];
    for (const g of groups.values()) {
      if (g.kind === 'insert') { patch.push(...g.texts.map((x) => ({ op: g.op, paragraph: x.paragraph, merge: { text: x.text } }))); continue; }
      if (g.kind === 'diagram') { const sum = g.cols.reduce((a, b) => a + b, 0); const cols = g.limit ? g.cols.map((w) => Math.floor((w * g.limit * 100) / sum) / 100) : g.cols; patch.push({ op: g.op, merge: { 'diagram.cols_mm': cols, ...(g.limit && g.sized ? { 'diagram.width_mm': g.limit } : {}) } }); continue; }
      const list = [...g.texts.map((x) => ({ op: 'replace', at: x.at, find: x.find, with: '', ...(x.occurrence ? { occurrence: x.occurrence } : {}) })), ...g.edits.map(([table, ops]) => (g.kind === 'new' ? ops : [{ op: 'table_edit', table, ops }])).flat(), ...[...g.tight.values()].map((x) => ({ op: 'tighten', at: x.at.length === 1 ? x.at[0] : x.at, ...x.s }))];
      patch.push(g.kind === 'now' ? { add: list } : { op: g.op, append: { [g.kind === 'new' ? 'edits' : 'fill']: list } });
    }
    return patch.sort((a, b) => (a.op ?? Infinity) - (b.op ?? Infinity));
  };
  for (const f of plan.fixes) {
    const t0 = plan.targets.get(f.ids[0]); const o = t0?.o; if (!o || (o.call && o.call.id !== id) || items >= limits.items) continue;
    const back = structuredClone([...groups]);
    if (!groups.has(o.group)) groups.set(o.group, { kind: o.kind, op: o.op, edits: [], tight: new Map(), texts: [] });
    const g = groups.get(o.group);
    if (f.op === 'text') g.texts.push(o.kind === 'insert' ? { paragraph: f.paragraph, text: f.text } : { at: o.key, find: f.find, occurrence: f.occurrence });
    else if (o.kind === 'diagram') {
      g.cols ??= o.cols; g.sized = o.sized;
      if (f.op === 'given') g.limit = f.ops[0].width_mm; else { const sum = (l) => l.reduce((a, b) => a + b, 0); const k = sum(o.cols) / sum(f.widths); g.cols = f.widths.map((w) => Math.round(w * k * 100) / 100); }
    }
    else if (f.op === 'tighten') {
      const s = { ...(f.lineDown ? { line_down: f.lineDown } : {}), ...(f.condense ? { condense: f.condense } : {}) }; const k = JSON.stringify(s);
      const at = f.cell ? [{ table: o.key, row: f.cell[0], col: f.cell[1] }] : packRefs(f.ids.map((x) => plan.targets.get(x).ref));
      if (!g.tight.has(k)) g.tight.set(k, { s, at: [] }); g.tight.get(k).at.push(...at);
    } else { const ops = f.op === 'widths' ? [{ op: 'col_widths', widths: f.widths }] : f.ops; const e = g.edits.find(([key]) => key === o.key); if (e) e[1].push(...ops); else g.edits.push([o.key, [...ops]]); }
    if (JSON.stringify(build()).length > limits.chars) { groups.clear(); for (const [k, v] of back) groups.set(k, v); continue; }
    items++; done.push(...f.ids);
  }
  if (!done.length) return null;
  const patch = build(); const total = plan.fixes.reduce((n, f) => n + f.ids.length, 0);
  const nowOnly = [...groups.values()].every((g) => g.kind === 'now');
  return { ids: done, more: total - done.length, patch, id, ...(nowOnly ? { ops: patch.flatMap((x) => x.add) } : {}) };
}

const NAME = { cell_wrap: '좁은 칸 줄 바뀜', img_box: '배경 그림 칸', table_width: '본문 폭을 넘는 표', tall_inline: '한 쪽보다 긴 글자처럼 표', bullet_overlap: '자동 글머리와 겹친 기호' };
/** 영수증·점검 보기에 싣는 칸 → { patch|ops, note } | null. dryRunId = 이 영수증의 dry_run_id, saved = 이미 저장한 뒤(그 저장의 대기 제안을 거두고 다시 낸다) */
export function checkFixField(plan, { dryRunId = null, saved = false, limits = RECEIPT, view = false, back = null } = {}) {
  if (plan && back) plan = inReaderRefs(plan, back);
  const p = fixPatch(plan, view ? VIEW : limits); if (!p) return null;
  const n = new Map(); for (const k of p.ids) { const t = plan.targets.get(k); n.set(t.kind, (n.get(t.kind) || 0) + 1); }
  const what = [...n].map(([k, c]) => `${NAME[k]} ${c}곳`).join(' · ');
  const used = plan.fixes.filter((f) => f.ids.some((x) => p.ids.includes(x)));
  const cs = used.flatMap((f) => (f.condense ? [f.condense] : [])); const lo = Math.min(...cs); const hi = Math.max(...cs);
  const how = [cs.length ? `장평·자간 ${lo === hi ? lo : `${lo}~${hi}`}%` : null, used.some((f) => f.lineDown) ? `줄 간격 −${Math.max(...used.map((f) => f.lineDown || 0))}%p` : null, used.some((f) => f.op === 'widths') ? '같은 표 안에서 칸 너비 옮김(표 폭 그대로)' : null, used.some((f) => f.op === 'given') ? '표 폭·쪽 나눔' : null, used.some((f) => f.op === 'text') ? '글 앞의 같은 기호 지움' : null].filter(Boolean).join(' · ');
  // 지금 문서의 표만 고치는 것이면 저장 뒤에는 새 op 로 바로 낸다
  const direct = !!p.ops && (saved || !dryRunId); const id = p.id || dryRunId; if (!direct && !id) return null;
  const send = direct ? 'edit({ops})' : `edit({dry_run_id:'${id}', patch})`;
  const redo = saved && !direct ? '(저장한 대기 제안을 거두고 고친 것으로 다시 낸다)' : '';
  const heads = plan.newHeads.length ? ` · 이 고침 뒤 ${plan.newHeads.slice(0, 2).map((h) => `${h.page}쪽 끝에 제목 「${h.text}」이 홀로 남는다`).join(', ')}` : '';
  const thin = plan.newSparse.length ? ` · 이 고침 뒤 ${plan.newSparse.slice(0, 3).join('·')}쪽이 거의 빈다` : '';
  const more = p.more ? ` · ${p.more}곳 더 — 모두는 read(view='check'${id ? `, dry_run_id='${id}'` : ''}) 의 check_fix` : '';
  return { ...(direct ? { ops: p.ops } : { ...(id !== dryRunId || view ? { dry_run_id: id } : {}), patch: p.patch }),
    note: `${what}이 풀리는 고침(${how}${used.some((f) => f.op === 'text') ? '' : ', 글은 그대로'})${used.some((f) => f.op !== 'text') ? ` — 모두 반영한 사본에 넣고 조판해 확인했다${plan.pages != null ? `(${plan.pages}쪽)` : ''}` : ''}. 그대로 내면 된다: ${send}${redo}, 내지 않아도 저장·완료에는 영향이 없다${heads}${thin}${more}` };
}
