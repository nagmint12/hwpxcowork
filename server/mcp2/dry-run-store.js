// [hwpx-cowork] 2026-12-10 dry_run 결과 기억 및 부분 수정(patch) — dry_run 으로 확인한 ops 를 그대로 저장하거나 일부만 고쳐 다시 확인·저장한다.
// 운영 실측(mxgxfrahebcb07): 5쪽 보고서 1회 작성(13~17KB)이 1.7~2.2분 걸리는데, 1차 스키마 실패·쪽 수 조정·최종 저장마다 전체 JSON 을 5회 반복 출력해 10분 38초·9.2만 토큰을 썼다.
// 메모리에만 둔다(서버를 다시 켜면 사라진다 — preview_figure 의 _rememberFigurePreview 와 같은 수명·문서·사람·요청 경계).
import crypto from 'node:crypto';
import { walkBodyRefs } from '../para-trail.js';
import { parseTsv, textRef } from './edit-texts.js';

export const DRY_RUN_LIMITS = {
  ttlMs: 2 * 60 * 60 * 1000,   // 2시간
  maxCount: 200,
  maxChars: 16_000_000,
  maxEntryChars: 4_000_000,
  maxBytes: 64 * 1024 * 1024,      // 사본 HWPX(미리보기·점검 캐시) 총합 64MB
  maxEntryBytes: 8 * 1024 * 1024,  // 항목당 최대 8MB
};

export const DR_ID_RE = /^dr[0-9a-f]{6,16}$/;

function storeOf(service) {
  return (service._dryRunStore ||= { map: new Map(), chars: 0, bytes: 0 });
}

function prune(store, now) {
  const { ttlMs, maxCount, maxChars, maxBytes } = DRY_RUN_LIMITS;
  for (const [key, e] of store.map) {
    if (now - e.at < ttlMs && store.map.size <= maxCount && store.chars <= maxChars && store.bytes <= maxBytes) break;
    store.map.delete(key);
    store.chars = Math.max(0, store.chars - e.chars);
    store.bytes = Math.max(0, store.bytes - (e.appliedBytes?.length || 0));
  }
}

/**
 * dry_run(또는 저장 전 실패한 edit)의 ops 를 메모리에 기억하고 dry_run_id('dr…')를 돌려준다.
 * 크기가 한도를 넘거나 비어 있으면 null.
 */
// [hwpx-cowork] 2026-12-22 readAts = op 마다 그 본문 주소가 기대는 판(그 op 를 쓸 때 AI 가 읽은 판) — 나중에 이 번호로 저장할 때 그 판에서 지금으로 옮긴다(server/collab-safety.js _trailRemapBy).
// redo = 이미 저장한 dry_run 을 patch 로 고친 것이면 { id: 처음 dry_run, from: [op 마다 그 dry_run 의 op 차례 | null], pulls: [거둘 제안] } — 이 번호로 저장해도 처음 것의 op ↔ 제안 짝이 이어진다
export function rememberDryRun(service, docId, { rid = null, by = null, ops, bundle = null, docVersion = null, readAts = null, redo = null } = {}) {
  if (!Array.isArray(ops) || !ops.length) return null;
  let cloned; let serialized;
  try {
    cloned = structuredClone(ops);
    serialized = JSON.stringify(cloned);
  } catch { return null; }
  if (!serialized || serialized.length > DRY_RUN_LIMITS.maxEntryChars) return null;

  const store = storeOf(service);
  const now = Date.now();
  prune(store, now);

  let id;
  do id = `dr${crypto.randomBytes(3).toString('hex')}`; while (store.map.has(id));
  store.map.set(id, {
    id,
    docId: String(docId),
    rid: rid != null ? Number(rid) : null,
    by: by ?? null,
    ops: cloned,
    bundle: bundle ?? null,
    docVersion: docVersion ?? null,
    readAts: Array.isArray(readAts) && readAts.some((v) => v != null) ? [...readAts] : null,
    redo: redo || null,
    chars: serialized.length,
    at: now,
    committedAt: null,
    appliedBytes: null,
    formatCheck: null,
    pages: null,
    applied: null,
    applyFailed: null,
    reuse: null,
    simStop: null,
  });
  store.chars += serialized.length;
  prune(store, now);
  return id;
}

/** [hwpx-cowork] 2026-12-24 이 문서·요청·사람의 아직 저장하지 않은 가장 새 초안(읽기만) — 없으면 null */
export function latestDraftOf(service, docId, { rid = null, by = null } = {}) {
  const now = Date.now(); let last = null;
  for (const e of storeOf(service).map.values()) {
    if (e.docId !== String(docId) || e.rid !== (rid != null ? Number(rid) : null) || e.by !== (by ?? null) || e.committedAt != null || now - e.at >= DRY_RUN_LIMITS.ttlMs) continue;
    last = e;   // Map 은 넣은 차례 — 마지막이 가장 새것
  }
  return last;
}

/**
 * dry_run 실행 중 이미 계산한 사본 HWPX 바이트·서식 점검 결과를 항목에 붙인다.
 * read(view='preview'|'check', dry_run_id)가 다시 시뮬레이션하지 않고 바로 쓸 수 있다.
 */
export function attachDryRunArtifacts(service, dryRunId, { appliedBytes = null, formatCheck = null, pages = null, applied = null, applyFailed = null, reuse = undefined, simStop = undefined, fixPlan = undefined } = {}) {
  const store = storeOf(service);
  const e = store.map.get(String(dryRunId ?? ''));
  if (!e) return;
  if (e.appliedBytes) {
    store.bytes = Math.max(0, store.bytes - e.appliedBytes.length);
    e.appliedBytes = null;
  }
  if (appliedBytes && appliedBytes.length <= DRY_RUN_LIMITS.maxEntryBytes) {
    const buf = Buffer.from(appliedBytes);
    e.appliedBytes = buf;
    store.bytes += buf.length;
  }
  if (formatCheck != null) e.formatCheck = formatCheck;
  if (pages != null) e.pages = pages;
  if (applied != null) e.applied = applied;
  if (applyFailed != null) e.applyFailed = applyFailed;
  if (reuse !== undefined) e.reuse = reuse;   // [hwpx-cowork] 2026-12-12 저장 때 다시 쓸 반영 흉내 결과(server/page-estimate.js _reusedEstimate) — dry_run 만 붙인다
  // [hwpx-cowork] 2026-12-21 P3 simStop = { version, why, budgetMs } — 이 항목의 반영 흉내가 시간 한도로 멈춘 판·까닭·그때 한도(server/mcp2/service.js _simulateDryRun 이
  // 같은 판에서 한도가 더 크지 않으면 다시 흉내하지 않고 곧바로 답한다 — 12-21 운영: 멈춘 dry_run 의 read(view='pages')가 같은 흉내를 75초 다시 해 PREVIEW_FAILED). null = 지움
  if (simStop !== undefined) e.simStop = simStop;
  if (fixPlan !== undefined) e.fixPlan = fixPlan;   // [hwpx-cowork] 2026-12-22 서식 점검의 확인된 고침(server/check-fix.js) — read(view='check', dry_run_id)·저장 영수증이 다시 쓴다
  e.at = Date.now();
  prune(store, e.at);
}

/**
 * dry_run_id 조회 → { entry } | { error: 'UNKNOWN'|'OTHER_DOC'|'OTHER_REQUEST'|'COMMITTED' }
 * allowCommitted:true = 읽기 전용(preview·check)에서 이미 저장된 dry_run_id 도 조회 허용
 */
export function lookupDryRun(service, docId, dryRunId, { rid = null, by = null, allowCommitted = false } = {}) {
  const id = String(dryRunId ?? '');
  if (!DR_ID_RE.test(id)) return { error: 'UNKNOWN' };
  const store = storeOf(service);
  const now = Date.now();
  prune(store, now);
  const e = store.map.get(id);
  if (!e || (e.by ?? null) !== (by ?? null)) return { error: 'UNKNOWN' };
  if (e.docId !== String(docId)) return { error: 'OTHER_DOC' };
  if (e.rid != null && rid != null && Number(rid) !== e.rid) return { error: 'OTHER_REQUEST' };
  if (!allowCommitted && e.committedAt != null) return { error: 'COMMITTED' };
  e.at = now;
  store.map.delete(id);
  store.map.set(id, e);
  return { entry: e };
}

/** [hwpx-cowork] 2026-12-28 앞 호출에서 비어 있던 글({t:번호})을 채운 ops 로 바꿔 둔다 — 저장한 뒤 이 번호로 다시 고칠 때 채운 글이 빠지거나 다른 글로 덮이지 않게(server/mcp2/edit-texts.js) */
export function fillDryRunOps(service, dryRunId, ops) {
  const store = storeOf(service); const e = store.map.get(String(dryRunId ?? '')); if (!e) return;
  const chars = JSON.stringify(ops).length; e.ops = structuredClone(ops); store.chars += chars - e.chars; e.chars = chars;
}

/** 실제 저장에 성공한 dry_run_id 는 다시 커밋되지 않게 표시한다(중복 제안 방지) */
// [hwpx-cowork] 2026-12-13 pids = 그 저장이 만든 제안 번호(이미 저장한 dry_run 에 patch 를 주면 그 제안을 거두고 고친 op 로 다시 낸다 — service.js agentEdit)
// [hwpx-cowork] 2026-12-22 opOf = [[제안 번호, op 차례]…] — 저장한 뒤에도 서식 점검의 고침을 그 op 의 patch 로 내게(server/check-fix.js committedOpOf)
// owned = [[제안 번호, op 차례]…] 이 제안이 담은 op 모두(여러 op 가 한 제안으로 묶이면 op 마다 한 짝), spent = 제안 없이 이미 끝난 op(메모·답글·거두기), missed = 저장하지 못한 op — 다시 낼 때 무엇을 뺄지(redoPlan).
// 이미 저장한 dry_run 을 고쳐 만든 항목이면(e.redo) 처음 dry_run 에도 그 op 차례로 적는다
export function markDryRunCommitted(service, dryRunId, pids = [], opOf = [], { owned = [], spent = [], missed = [] } = {}) {
  const e = storeOf(service).map.get(String(dryRunId ?? ''));
  if (!e) return;
  e.committedAt = Date.now();
  if (pids.length) e.committedPids = [...new Set([...(e.committedPids || []), ...pids])];
  for (const [pid, op] of opOf) (e.committedOps ??= new Map()).set(pid, op);
  for (const [pid, op] of owned) { const m = (e.opPids ??= new Map()); if (!m.has(op)) m.set(op, new Set()); m.get(op).add(pid); }
  for (const op of spent) (e.opSpent ??= new Set()).add(op);
  for (const op of missed) (e.opMissed ??= new Set()).add(op);
  if (!e.redo) return;
  const first = (op) => e.redo.from[op] ?? null;
  markDryRunCommitted(service, e.redo.id, pids, [], { owned: owned.flatMap(([pid, op]) => (first(op) != null ? [[pid, first(op)]] : [])), spent: spent.map(first).filter((op) => op != null), missed: missed.map(first).filter((op) => op != null) });
}

/** [hwpx-cowork] 2026-12-22 저장한 제안 pid 가 어느 dry_run 의 몇째 op 인가 → { id, ops, op, entry } | null(기억에 없음) */
export function committedOpOf(service, docId, pid) {
  for (const e of storeOf(service).map.values()) if (e.docId === String(docId) && e.committedOps?.has(pid)) return { id: e.id, ops: e.ops, op: e.committedOps.get(pid), entry: e };
  return null;
}

/** [hwpx-cowork] 2026-12-22 이 문서의 기억해 둔 dry_run 이 기대는 판들 — 문단 변화 이력이 그 판을 남겨 둔다(server/collab-safety.js _trailAfterCommit) */
export function dryRunReadVersions(service, docId) {
  const out = new Set(); const id = String(docId);
  for (const e of [...(service?._dryRunStore?.map.values() || [])].reverse()) {
    if (e.docId !== id) continue;
    for (const v of new Set(e.readAts || [])) { if (v == null) continue; out.add(v); if (out.size >= READ_VERSIONS_MAX) return out; }   // 이력 하나 = 문단 수만큼의 번호 목록(meta 에 든다) — 최근 것만
  }
  return out;
}
/** 한 문서에서 dry_run 때문에 남겨 두는 판의 수(그보다 오래된 dry_run 은 예전처럼 지금 문서 기준으로 다시 검사한다) */
const READ_VERSIONS_MAX = 8;

const SETTLED = { applied: '반영', rejected: '거절', undone: '되돌림', superseded: '다른 안으로 대체' };
const INSERTS = new Set(['insert', 'table', 'figure', 'chart', 'insert_document', 'skeleton', 'table_like', 'toc']);
const anchorOf = (o) => (INSERTS.has(o?.op) && !o.replace ? /^s\d+\/p\d+/.exec(String(o.after ?? ''))?.[0] ?? null : null);

/** [hwpx-cowork] 2026-12-22 그 저장의 요청이 아직 열려 있는가(닫힌 요청의 저장은 patch 로 다시 내지 못한다 — REQUEST_CLOSED) */
export const redoOpen = (meta, entry) => entry.rid == null || ['pending', 'working'].includes((meta?.requests || []).find((r) => r.rid === entry.rid)?.status);

/**
 * [hwpx-cowork] 2026-12-22 이미 저장한 dry_run 을 patch 로 다시 낼 때 op 마다 어떻게 할까. 그 저장의 제안이 모두 대기 중이면 예전처럼 모두 거두고 통째로 다시 낸다.
 * 사람이 그 사이 정한 것(반영·거절)이 있으면 그 op 는 다시 내지 않는다 — 예전에는 그 op 까지 다시 내 같은 글이 두 번 들어가거나 거절한 글이 되살아났다(12-22 독립 검증).
 * 이미 적은 메모·답글과 AI 가 스스로 거둔 op 도 patch 가 고치지 않으면 다시 내지 않는다.
 * touched = patch 가 고치는 op 차례, removed = patch 가 통째로 빼는 op 차례(patchTouches).
 * → { withdraw:[거둘 대기 제안], drop:Set(다시 내지 않을 op), settled:[그대로 둘 정해진 제안] } | { error:{ op, text } }
 */
export function redoPlan(entry, proposals, { touched = new Set(), removed = new Set() } = {}) {
  const status = new Map((proposals || []).map((p) => [p.pid, p.status])); const st = (pid) => status.get(pid) || 'withdrawn';
  const all = entry.committedPids || []; const own = entry.opPids || new Map(); const ops = entry.ops || [];
  // 차례 새로 고침은 저장 때 바로 반영되고 다시 해도 같다 — 정해진 것으로 세지 않는다(예전처럼 다시 낸다)
  const again = new Set([...own].flatMap(([i, pids]) => (ops[i]?.op === 'toc' ? [...pids].filter((x) => st(x) === 'applied') : [])));
  const isSettled = (x) => !!SETTLED[st(x)] && !again.has(x); const isOpen = (x) => st(x) === 'pending';
  const settled = all.filter(isSettled); const names = (list) => list.map((x) => `#${x}(${SETTLED[st(x)] || '대기'})`).join('·');
  const rest = () => { const open = all.filter(isOpen); return open.length ? `남은 대기 제안(#${open.join('·#')})을 고치려면 그것만 withdraw 하고 고친 op 를 ops 로 낸다` : '고칠 것은 지금 문서를 읽고 ops 로 낸다'; };
  const list = ops.map((_, i) => [...(own.get(i) || [])]);
  // 그대로 둘 op: 사람이 정한 제안을 가진 op, 그리고 그 op 의 남은 대기 제안과 한 제안으로 묶인 op
  const keep = new Set(list.flatMap((pids, i) => (pids.some(isSettled) ? [i] : []))); const left = new Set();
  for (let grew = keep.size > 0; grew;) { grew = false; for (const i of keep) for (const x of list[i]) if (isOpen(x)) left.add(x); list.forEach((pids, i) => { if (!keep.has(i) && pids.some((x) => left.has(x))) { keep.add(i); grew = true; } }); }
  const drop = new Set(keep);
  for (let i = 0; i < ops.length; i++) {
    const pids = list[i];
    if (keep.has(i)) {
      if (!touched.has(i)) continue;
      const done = pids.filter(isSettled);
      return { error: { op: i, text: done.length ? `ops[${i}] 의 제안 ${names(done)}은 그 사이 정해졌다 — ${done.some((x) => st(x) === 'applied') ? "지금 문서의 그 자리를 고치는 op 를 ops 로 낸다(서식 점검의 고침은 read(view='check') 의 check_fix)" : '거절된 것을 다시 내려면 새 op 로 낸다'}`
        : `ops[${i}] 은 그 사이 정해진 op 와 한 제안(${names(pids.filter((x) => left.has(x)))})으로 묶여 있어 따로 다시 내지 못한다 — ${rest()}` } };
    }
    if (!pids.length) {
      if (entry.opSpent?.has(i)) { if (!touched.has(i)) drop.add(i); }
      else if (settled.length && !entry.opMissed?.has(i) && !removed.has(i)) return { error: { op: i, text: `그 저장의 제안 ${names(settled)}이 그 사이 정해졌고 ops[${i}] 이 어느 제안에 들었는지 가를 수 없어 나눠 다시 내지 못한다 — ${rest()}` } };
    } else if (pids.every((x) => st(x) === 'withdrawn') && !touched.has(i)) drop.add(i);
  }
  // 같은 자리 뒤에 넣는 것은 제안 번호 차례로 놓인다(server/service.js _insertAfterRef): 다시 내면 번호가 커지므로, 그대로 둘 뒤 op 보다 앞에 와야 할 op 는 자리가 바뀐다.
  // 요청 없는 저장은 이미 반영된 앞 호출의 글을 형제로 보지 않아 반대다(그 글 앞에 놓인다)
  for (const k of keep) {
    const at = anchorOf(ops[k]); const waits = list[k].some((x) => left.has(x)); if (at == null || !(waits || list[k].some((x) => st(x) === 'applied'))) continue;
    for (let i = 0; i < ops.length; i++) {
      if (drop.has(i) || removed.has(i) || anchorOf(ops[i]) !== at) continue;
      if (!waits && entry.rid == null ? k < i : k > i) return { error: { op: i, text: `ops[${i}] 이 들어갈 자리(${at}) 뒤에 ops[${k}] 의 제안(${names(list[k])})이 이미 있어 다시 내면 차례가 바뀐다 — ${rest()}` } };
    }
  }
  return { withdraw: all.filter((x) => isOpen(x) && !left.has(x)), drop, settled };
}

/** patch 가 고치는 op 차례 touched 와 통째로 빼는 op 차례 removed — redoPlan 에 넘긴다 */
export function patchTouches(patch) {
  const list = (Array.isArray(patch) ? patch : []).filter((x) => isObj(x) && isInt(x.op));
  const whole = (x) => x.remove === true && x.paragraph === undefined && x.paragraphs === undefined && x.row === undefined && x.rows === undefined;
  return { touched: new Set(list.filter((x) => !whole(x)).map((x) => x.op)), removed: new Set(list.filter(whole).map((x) => x.op)) };
}

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);

/** 얕은 병합: 값이 null 인 키는 삭제한다(예: 잘못 넣은 키 제거) */
// [hwpx-cowork] 2026-12-22 op 의 merge 키가 점으로 이은 자리('diagram.cols_mm'·'diagram.boxes.3.text')이면 그 안쪽 칸만 바꾼다 — 도식 표의 칸 너비 하나를 고치려고
// diagram 전체를 다시 내지 않게(서식 점검의 고침 check_fix 가 이 꼴). 자리의 앞부분이 없으면 예전처럼 그 이름의 키로 두어 꼴 검사가 알린다
function setPath(base, key, v) {
  const path = key.split('.'); const copy = (x) => (Array.isArray(x) ? [...x] : { ...x });
  // 목록 안은 있는 자리나 바로 다음 자리만 — 'diagram.cols_mm.4000000000' 하나가 빈 칸 40억 개짜리 목록을 만들어 서버를 멈추게 하지 않게
  const fits = (at, k) => (Array.isArray(at) ? /^\d{1,9}$/.test(k) && Number(k) <= at.length : k !== '__proto__');
  const root = copy(base); let at = root;
  for (const k of path.slice(0, -1)) { if (!fits(at, k) || !Object.hasOwn(at, k) || at[k] == null || typeof at[k] !== 'object') return null; at[k] = copy(at[k]); at = at[k]; }
  const last = path.at(-1); if (!fits(at, last)) return null;
  if (v === null && !Array.isArray(at)) delete at[last]; else at[last] = structuredClone(v);
  if (v !== null) dropStaleReplaceTwin(at, last);   // 'fill.3.with' 처럼 안쪽 replace 항목의 한쪽만 바꾼 때
  return root;
}
// [hwpx-cowork] 2026-12-25 replace 의 with·runs 는 같은 글의 두 꼴이다(runs 만 주면 서버가 이어 with 로 쓴다 — server/mcp2/ops.js parseOps).
// 한쪽만 바꾸면 옛 다른 쪽이 남아 저장 단계가 'runs 의 글 ≠ 제안한 글'로 거절한다 — 문단의 text·runs(아래 paragraphMode)와 같이 바꾸지 않은 쪽을 걷는다
function dropStaleReplaceTwin(obj, changed, delta = null) {
  if (!isObj(obj) || obj.op !== 'replace') return;
  const twin = changed === 'with' ? 'runs' : changed === 'runs' ? 'with' : null;
  if (twin && !(delta && Object.hasOwn(delta, twin))) delete obj[twin];
}
function mergeObject(base, delta, { paragraphMode = false } = {}) {
  let out = { ...base };
  for (const [k, v] of Object.entries(delta)) {
    if (!paragraphMode && k.includes('.') && !Object.hasOwn(base, k)) { const got = setPath(out, k, v); if (got) { out = got; continue; } }
    if (v === null) delete out[k];
    else out[k] = structuredClone(v);
  }
  // 문단 merge 에서 text 만 바꿨을 때 기존 runs 가 남으면 text/runs 불일치 오류가 나므로 정리(반대도 마찬가지)
  if (paragraphMode) {
    if (Object.hasOwn(delta, 'text') && delta.text !== null && !Object.hasOwn(delta, 'runs')) delete out.runs;
    if (Object.hasOwn(delta, 'runs') && delta.runs !== null && !Object.hasOwn(delta, 'text')) delete out.text;
  } else {
    for (const k of ['with', 'runs']) if (Object.hasOwn(delta, k) && delta[k] !== null) dropStaleReplaceTwin(out, k, delta);
    // [hwpx-cowork] 2026-12-25(5) figure 의 그림 원본(preview·svg·attachment_id)은 하나만 받는다 — patch 가 그 가운데 하나를 주면 저장해 둔 다른 것은 걷는다(새 그림이 옛 그림을 대신한다).
    // 저장해 둔 dry_run 의 figure op 는 미리보기 id 를 svg 로 푼 꼴이라(server/mcp2/service.js resolveFigurePreviews), 다시 미리 본 id 로 바꾸는 {merge:{preview}} 가 옛 svg 와 겹쳐
    // 'preview·svg·attachment_id 가운데 하나만'으로 거절됐다(운영 5차 E2 서버 AI). caption 같은 다른 칸은 그대로 둔다(바꾸려면 함께 준다)
    // [hwpx-cowork] 2026-12-25(6 — 사용자 지시 '그림 크기를 강제하지 않는다') 폭: AI 가 적지 않아 옛 미리보기에서 가져온 폭(width_from_preview)은 옛 그림의 것이라 원본을 바꾸면 걷는다 —
    // 새 그림은 제 폭(새 미리보기의 폭 · svg 의 폭)으로 들어간다. AI 가 직접 적은 폭은 그대로 남고(merge 의 뜻 그대로), patch 가 width_mm 을 주면 그 값이다
    if (isObj(out) && out.op === 'figure') {
      const given = FIGURE_SOURCES.filter((k) => Object.hasOwn(delta, k) && delta[k] !== null);
      if (given.length === 1) for (const k of FIGURE_SOURCES) if (k !== given[0]) delete out[k];
      if (Object.hasOwn(delta, 'width_mm')) delete out.width_from_preview;
      else if (given.length === 1 && out.width_from_preview) { delete out.width_mm; delete out.width_from_preview; }
    }
  }
  return out;
}
const FIGURE_SOURCES = ['preview', 'svg', 'attachment_id'];

const ALLOWED_PATCH_KEYS = new Set([
  'op', 'after_op', 'set', 'merge', 'remove', 'add',
  'append',   // [hwpx-cowork] 2026-12-22 목록 칸(fill·edits 등) 끝에 더하기 — merge 는 목록을 통째로 바꿔 긴 fill 을 다시 내야 했다(서식 점검의 고침 check_fix 가 이 꼴)
  'paragraph', 'paragraphs', 'after_paragraph',
  'row', 'rows', 'after_row',
]);

/**
 * 저장된 dry_run ops 사본에 patch 배열을 적용한다(원본 ops 는 건드리지 않는다).
 * 같은 patch 호출 안의 모든 인덱스(op·paragraph·row·after_*)는 패치 전(원본) 번호 기준이라
 * 삭제가 섞여 있어도 뒤 번호가 밀리지 않는다.
 * → { ops, from } | { errors: [{ index, error }] }
 */
// [hwpx-cowork] 2026-12-22 from = 결과 op 마다 { op: 원래 차례 | null(더한 op), given: 본문 주소가 원래와 다른가(= 이 patch 가 준 주소) } — 다시 낼 때 뺄 op 와 주소가 기대는 판을 가른다
export function applyDryRunPatch(baseOps, patch) {
  if (!Array.isArray(patch) || !patch.length) {
    return { errors: [{ index: 0, error: `patch 는 1개 이상의 수정 항목 배열이어야 합니다(받은 patch: ${Array.isArray(patch) ? '빈 배열' : patch === null ? 'null' : typeof patch})` }] };   // [hwpx-cowork] 2026-12-11 오류 자리
  }
  if (patch.length > 500) {
    return { errors: [{ index: 0, error: `patch 는 한 번에 500개까지입니다(받은 ${patch.length}개)` }] };
  }

  const orig = structuredClone(baseOps);
  const n = orig.length;
  const errors = [];
  const fail = (pi, msg) => errors.push({ index: pi, error: `patch[${pi}]: ${msg}` });

  // op 단위 슬롯 상태
  const opRemoved = new Set();
  const opReplaced = new Map();     // opIdx -> newOp
  const opMerges = new Map();       // opIdx -> delta[]
  const opAppends = new Map();      // opIdx -> [{ pi, delta }] — { 목록 칸: [더할 항목…] }
  const opAddsAfter = new Map();    // afterIdx (-1 .. n-1, 또는 n = 맨 끝) -> op[]
  const subPatches = new Map();     // opIdx -> { kind: 'para'|'row', items: [{ pi, item }] }
  // [hwpx-cowork] 2026-12-11 오류 자리: op 마다 그 op 를 고친 patch 항목 번호(충돌 오류에 어느 항목끼리인지 적는다)
  const touchedBy = new Map();      // opIdx -> [`patch[pi](동작)`]
  const touch = (oi, pi, what) => { const l = touchedBy.get(oi) || []; l.push(`patch[${pi}](${what})`); touchedBy.set(oi, l); };
  const whoTouched = (oi) => (touchedBy.get(oi) || []).join(' · ');

  for (let pi = 0; pi < patch.length; pi++) {
    const item = patch[pi];
    if (!isObj(item)) { fail(pi, '각 항목은 객체여야 합니다'); continue; }
    const badKeys = Object.keys(item).filter((k) => !ALLOWED_PATCH_KEYS.has(k));
    if (badKeys.length) {
      fail(pi, `모르는 키: ${badKeys.join(', ')} — 받는 키: op, after_op, set, merge, append, remove, add, paragraph, paragraphs, after_paragraph, row, rows, after_row`);
      continue;
    }

    const hasPara = item.paragraph !== undefined || item.paragraphs !== undefined || item.after_paragraph !== undefined;
    const hasRow = item.row !== undefined || item.rows !== undefined || item.after_row !== undefined;
    if (hasPara && hasRow) { fail(pi, 'paragraph 수정과 row 수정은 항목을 나눠 적습니다'); continue; }

    // 1) op 추가 ({ add, after_op? }) — op/paragraph/row 없이
    if (item.op === undefined) {
      if (hasPara || hasRow) { fail(pi, 'paragraph·row 를 고치려면 대상 op 번호(op: 0부터)가 필요합니다'); continue; }
      if (item.add === undefined) { fail(pi, 'op 번호 또는 add(새 op 추가)가 필요합니다'); continue; }
      if (item.set !== undefined || item.merge !== undefined || item.remove !== undefined) {
        fail(pi, 'add 는 set·merge·remove 와 함께 쓰지 않습니다'); continue;
      }
      const list = Array.isArray(item.add) ? item.add : [item.add];
      if (!list.length || list.some((x) => !isObj(x) || typeof x.op !== 'string')) {
        const bad = list.findIndex((x) => !isObj(x) || typeof x.op !== 'string');
        fail(pi, `add 는 op 객체(또는 op 객체 배열)여야 합니다${!list.length ? '(빈 배열)' : Array.isArray(item.add) ? `(add[${bad}] 에 op 이름 글이 없다)` : '(op 이름 글이 없다)'}`); continue;
      }
      let after = n; // 생략 시 맨 끝
      if (item.after_op !== undefined) {
        if (!isInt(item.after_op) || item.after_op < -1 || item.after_op >= n) {
          fail(pi, `after_op(${item.after_op}) 가 범위 밖입니다(-1 ~ ${n - 1})`); continue;
        }
        after = item.after_op;
      }
      const bucket = opAddsAfter.get(after) || [];
      for (const x of list) bucket.push(structuredClone(x));
      opAddsAfter.set(after, bucket);
      continue;
    }

    // op 번호 확인
    if (!isInt(item.op) || item.op < 0 || item.op >= n) {
      fail(pi, `op(${item.op}) 가 범위 밖입니다(0 ~ ${n - 1})`); continue;
    }
    const oi = item.op;

    // 2) insert.paragraphs[] 또는 table.rows[] 내부 수정
    if (hasPara || hasRow) {
      if (item.after_op !== undefined) { fail(pi, 'after_op 는 op 추가에만 씁니다'); continue; }
      const kind = hasPara ? 'para' : 'row';
      const expectedOp = kind === 'para' ? 'insert' : 'table';
      if (orig[oi]?.op !== expectedOp) {
        fail(pi, `ops[${oi}] 는 ${orig[oi]?.op ?? '(없음)'} 입니다 — ${kind === 'para' ? 'paragraph' : 'row'} 수정은 ${expectedOp} op 에만 씁니다`);
        continue;
      }
      let entry = subPatches.get(oi);
      if (!entry) { entry = { kind, items: [] }; subPatches.set(oi, entry); }
      else if (entry.kind !== kind) { fail(pi, `ops[${oi}] 에 paragraph 와 row 수정을 섞을 수 없습니다`); continue; }
      entry.items.push({ pi, item });
      touch(oi, pi, kind === 'para' ? 'paragraph' : 'row');
      continue;
    }

    // 3) op 단위 수정 (set / merge / remove)
    const actions = [item.set !== undefined, item.merge !== undefined, item.append !== undefined, item.remove !== undefined, item.add !== undefined].filter(Boolean).length;
    if (actions !== 1) { fail(pi, 'set · merge · append · remove 가운데 하나를 적습니다'); continue; }
    if (item.add !== undefined) { fail(pi, '새 op 추가는 op 없이 { after_op?, add } 로 적습니다'); continue; }
    if (item.remove !== undefined) {
      if (item.remove !== true) { fail(pi, 'remove 는 true 만 받습니다'); continue; }
      opRemoved.add(oi); touch(oi, pi, 'remove');
    } else if (item.set !== undefined) {
      if (!isObj(item.set) || typeof item.set.op !== 'string') { fail(pi, isObj(item.set) ? `set 은 ops[${oi}] 를 통째로 바꾸는 op 객체다(op 이름이 빠짐 — 받은 키 ${Object.keys(item.set).slice(0, 6).join(', ') || '없음'}). 키 일부만 바꾸려면 {op:${oi}, merge:{…}}` : 'set 은 op 객체여야 합니다'); continue; } // [hwpx-cowork] 2026-12-11 키 일부만 바꾸려던 set(30쪽 공고문 실험) — 빠진 것과 merge 길을 함께
      if (opReplaced.has(oi)) { fail(pi, `ops[${oi}] 를 두 번 set 했습니다(앞서 ${whoTouched(oi)})`); continue; }
      opReplaced.set(oi, structuredClone(item.set)); touch(oi, pi, 'set');
    } else if (item.merge !== undefined) {
      if (!isObj(item.merge)) { fail(pi, 'merge 는 객체여야 합니다'); continue; }
      const list = opMerges.get(oi) || [];
      list.push(item.merge);
      opMerges.set(oi, list); touch(oi, pi, 'merge');
    } else if (item.append !== undefined) {
      const bad = isObj(item.append) ? Object.entries(item.append).find(([, v]) => !Array.isArray(v) || !v.length) : null;
      if (!isObj(item.append) || !Object.keys(item.append).length || bad) { fail(pi, `append 는 { 목록 칸: [더할 항목…] } 객체입니다(예: {op:${oi}, append:{fill:[…]}})${bad ? ` — ${bad[0]} 에 받은 값: ${Array.isArray(bad[1]) ? '빈 배열' : typeof bad[1]}` : ''}`); continue; }
      const list = opAppends.get(oi) || [];
      list.push({ pi, delta: item.append }); opAppends.set(oi, list); touch(oi, pi, 'append');
    }
  }

  // op 단위 충돌 검사
  for (const oi of opRemoved) {
    if (opReplaced.has(oi) || opMerges.has(oi) || opAppends.has(oi) || subPatches.has(oi)) {
      errors.push({ index: 0, error: `ops[${oi}] 를 remove 하면서 동시에 수정할 수 없습니다 — ${whoTouched(oi)}` });
    }
  }
  for (const [oi] of subPatches) {
    if (opReplaced.has(oi)) {
      errors.push({ index: 0, error: `ops[${oi}] 를 set 으로 교체하면서 동시에 내부(paragraph·row)를 수정할 수 없습니다 — ${whoTouched(oi)}` });
    }
  }
  if (errors.length) return { errors };

  // op 재조립
  const out = []; const from = [];
  const adds = (list) => { for (const x of list) { out.push(x); from.push({ op: null, given: true }); } };
  const refsOf = (o) => { const list = []; walkBodyRefs(o, (ref) => { list.push(ref); return ref; }); return list.join(' '); };
  if (opAddsAfter.has(-1)) adds(opAddsAfter.get(-1));

  // [hwpx-cowork] 2026-12-11 레인 W(실험 r02: merge:{look:{treat_as_char:false}} 가 look 을 통째로 바꿔 kind 가 빠진 표 꼴로 10개 항목이 거절됨) —
  // merge 는 맨 윗 키 단위(도구 설명 그대로 — 바꾸지 않는다). 객체 값을 객체로 바꿔 원래 키가 빠지면 그 사실을 돌려준다(service 가 failed 글·notes 에 싣는다)
  const lost = [];
  for (let oi = 0; oi < n; oi++) {
    if (!opRemoved.has(oi)) {
      let cur = opReplaced.has(oi) ? opReplaced.get(oi) : orig[oi];
      if (opMerges.has(oi)) {
        for (const delta of opMerges.get(oi)) {
          for (const [k, v] of Object.entries(delta)) {
            if (!isObj(v) || !isObj(cur?.[k])) continue;
            const gone = Object.keys(cur[k]).filter((x) => !Object.hasOwn(v, x));
            if (gone.length) lost.push({ op: oi, key: k, gone });
          }
          cur = mergeObject(cur, delta);
        }
      }
      // [hwpx-cowork] 2026-12-22 append 는 set·merge 뒤에: 그 칸의 목록 끝에 더한다(칸이 없으면 새 목록)
      for (const { pi, delta } of opAppends.get(oi) || []) {
        const wrong = Object.keys(delta).find((k) => cur[k] != null && !Array.isArray(cur[k]));
        if (wrong) { fail(pi, `ops[${oi}] 의 ${wrong} 는 목록이 아니라 ${typeof cur[wrong]} 이라 append 하지 못합니다 — merge 로 바꿉니다`); continue; }
        cur = { ...cur, ...Object.fromEntries(Object.entries(delta).map(([k, v]) => [k, [...(cur[k] || []), ...structuredClone(v)]])) };
      }
      if (subPatches.has(oi)) {
        const sub = subPatches.get(oi);
        const res = sub.kind === 'para' ? applyParagraphPatches(oi, cur, sub.items) : applyRowPatches(oi, cur, sub.items);
        if (res.errors) errors.push(...res.errors);
        else cur = res.op;
      }
      out.push(cur); from.push({ op: oi, given: refsOf(cur) !== refsOf(orig[oi]) });
    }
    if (opAddsAfter.has(oi)) adds(opAddsAfter.get(oi));
  }
  if (opAddsAfter.has(n)) adds(opAddsAfter.get(n));

  if (errors.length) return { errors };
  if (!out.length) return { errors: [{ index: 0, error: 'patch 적용 뒤 남은 op 가 없습니다 — ops 가 1개 이상 남아야 합니다' }] };
  return lost.length ? { ops: out, from, lost } : { ops: out, from };
}

/** [hwpx-cowork] 2026-12-11 레인 W — applyDryRunPatch 의 lost 한 항목 → 짧은 글 */
export const mergeLossText = (x) => `patch 의 merge 는 맨 윗 키 단위라 ${x.key} 가 통째로 바뀌어 ${x.gone.slice(0, 6).join('·')}${x.gone.length > 6 ? ` 외 ${x.gone.length - 6}개` : ''} 가 빠졌다 — 그 키 전체를 merge 에 다시 주거나 set`;

function applyParagraphPatches(oi, op, items) {
  const errors = [];
  const fail = (pi, msg) => errors.push({ index: pi, error: `patch[${pi}] (ops[${oi}]): ${msg}` });
  const nextOp = structuredClone(op);
  // 단일 문단 꼴({ op:'insert', after, text, style? })이면 paragraphs 배열로 정규화
  let paras;
  if (Array.isArray(nextOp.paragraphs)) {
    paras = nextOp.paragraphs;
  } else {
    const single = {};
    if (nextOp.text !== undefined) single.text = nextOp.text;
    if (nextOp.style !== undefined) single.style = nextOp.style;
    paras = [single];
    delete nextOp.text;
    delete nextOp.style;
  }
  const m = paras.length;
  const removed = new Set();
  const replaced = new Map();
  const merges = new Map();
  const addsAfter = new Map();
  const by = new Map();   // [hwpx-cowork] 2026-12-11 문단 번호 -> 그 문단을 고친 patch 항목(충돌 오류에 적는다)
  const touch = (idx, pi, what) => { const l = by.get(idx) || []; l.push(`patch[${pi}](${what})`); by.set(idx, l); };

  for (const { pi, item } of items) {
    // 추가 ({ op, after_paragraph, add })
    if (item.after_paragraph !== undefined) {
      if (item.paragraph !== undefined || item.paragraphs !== undefined || item.set !== undefined || item.merge !== undefined || item.remove !== undefined) {
        fail(pi, 'after_paragraph 는 add 와 함께만 씁니다'); continue;
      }
      if (!isInt(item.after_paragraph) || item.after_paragraph < -1 || item.after_paragraph >= m) {
        fail(pi, `after_paragraph(${item.after_paragraph}) 가 범위 밖입니다(-1 ~ ${m - 1})`); continue;
      }
      const list = Array.isArray(item.add) ? item.add : (item.add !== undefined ? [item.add] : []);
      if (!list.length || list.some((x) => !isObj(x))) { fail(pi, `add 는 문단 객체(또는 배열)여야 합니다${list.length && Array.isArray(item.add) ? `(add[${list.findIndex((x) => !isObj(x))}] 가 객체가 아니다)` : ''}`); continue; }
      const bucket = addsAfter.get(item.after_paragraph) || [];
      for (const x of list) bucket.push(structuredClone(x));
      addsAfter.set(item.after_paragraph, bucket);
      continue;
    }

    // 여러 문단 ({ op, paragraphs: [1, 3], remove: true | merge:{…} | set:{…} })
    // [hwpx-cowork] 2026-12-19 merge·set 도 받는다(문단마다 같은 merge·set) — 2차 작성 평가 20번: {op:24, paragraphs:[9,11,14], merge:{style}} 가
    // 'remove:true 와 함께만'으로 거절돼 문단마다 따로 세 번 다시 냈다
    if (item.paragraphs !== undefined) {
      const acts = [item.remove !== undefined, item.set !== undefined, item.merge !== undefined].filter(Boolean).length;
      if (item.paragraph !== undefined || item.add !== undefined || acts !== 1) {
        fail(pi, 'paragraphs 배열에는 remove:true · merge · set 가운데 하나를 적습니다(문단마다 같은 값)'); continue;
      }
      if (!Array.isArray(item.paragraphs) || !item.paragraphs.length) { fail(pi, 'paragraphs 는 1개 이상의 문단 번호 배열이어야 합니다'); continue; }
      if (item.remove !== undefined && item.remove !== true) { fail(pi, 'remove 는 true 만 받습니다'); continue; }
      if (item.merge !== undefined && !isObj(item.merge)) { fail(pi, 'merge 는 객체여야 합니다'); continue; }
      if (item.set !== undefined && !isObj(item.set)) { fail(pi, 'set 은 문단 객체여야 합니다'); continue; }
      const badIdx = item.paragraphs.find((idx) => !isInt(idx) || idx < 0 || idx >= m);
      if (badIdx !== undefined) { fail(pi, `paragraphs 번호(${badIdx}) 가 범위 밖입니다(0 ~ ${m - 1})`); continue; }
      for (const idx of new Set(item.paragraphs)) {
        if (item.remove) { removed.add(idx); touch(idx, pi, 'remove'); }
        else if (item.set !== undefined) {
          if (replaced.has(idx)) { fail(pi, `paragraphs[${idx}] 를 두 번 set 했습니다(앞서 ${(by.get(idx) || []).join(' · ')})`); break; }
          replaced.set(idx, structuredClone(item.set)); touch(idx, pi, 'set');
        } else { const list = merges.get(idx) || []; list.push(item.merge); merges.set(idx, list); touch(idx, pi, 'merge'); }
      }
      continue;
    }

    // 단일 문단 수정/삭제
    if (!isInt(item.paragraph) || item.paragraph < 0 || item.paragraph >= m) {
      fail(pi, `paragraph(${item.paragraph}) 가 범위 밖입니다(0 ~ ${m - 1})`); continue;
    }
    const idx = item.paragraph;
    const actions = [item.set !== undefined, item.merge !== undefined, item.remove !== undefined].filter(Boolean).length;
    if (actions !== 1 || item.add !== undefined) { fail(pi, 'paragraph 에는 set · merge · remove 가운데 하나를 적습니다'); continue; }
    if (item.remove !== undefined) {
      if (item.remove !== true) { fail(pi, 'remove 는 true 만 받습니다'); continue; }
      removed.add(idx); touch(idx, pi, 'remove');
    } else if (item.set !== undefined) {
      if (!isObj(item.set)) { fail(pi, 'set 은 문단 객체여야 합니다'); continue; }
      if (replaced.has(idx)) { fail(pi, `paragraphs[${idx}] 를 두 번 set 했습니다(앞서 ${(by.get(idx) || []).join(' · ')})`); continue; }
      replaced.set(idx, structuredClone(item.set)); touch(idx, pi, 'set');
    } else if (item.merge !== undefined) {
      if (!isObj(item.merge)) { fail(pi, 'merge 는 객체여야 합니다'); continue; }
      const list = merges.get(idx) || [];
      list.push(item.merge);
      merges.set(idx, list); touch(idx, pi, 'merge');
    }
  }

  for (const idx of removed) {
    if (replaced.has(idx) || merges.has(idx)) {
      errors.push({ index: 0, error: `ops[${oi}].paragraphs[${idx}] 를 remove 하면서 동시에 수정할 수 없습니다 — ${(by.get(idx) || []).join(' · ')}` });
    }
  }
  if (errors.length) return { errors };

  const outParas = [];
  if (addsAfter.has(-1)) outParas.push(...addsAfter.get(-1));
  for (let i = 0; i < m; i++) {
    if (!removed.has(i)) {
      let p = replaced.has(i) ? replaced.get(i) : paras[i];
      if (merges.has(i)) {
        for (const delta of merges.get(i)) p = mergeObject(p, delta, { paragraphMode: true });
      }
      outParas.push(p);
    }
    if (addsAfter.has(i)) outParas.push(...addsAfter.get(i));
  }
  if (!outParas.length) {
    return { errors: [{ index: 0, error: `ops[${oi}] insert 의 모든 문단을 지웠습니다 — op 전체를 지우려면 { op: ${oi}, remove: true } 를 쓰세요` }] };
  }
  nextOp.paragraphs = outParas;
  return { op: nextOp };
}

function applyRowPatches(oi, op, items) {
  const errors = [];
  const fail = (pi, msg) => errors.push({ index: pi, error: `patch[${pi}] (ops[${oi}]): ${msg}` });
  const nextOp = structuredClone(op);
  if (!Array.isArray(nextOp.rows)) {
    return { errors: [{ index: 0, error: `ops[${oi}] table 에 rows 배열이 없습니다` }] };
  }
  const rows = nextOp.rows;
  const m = rows.length;
  const removed = new Set();
  const replaced = new Map();
  const addsAfter = new Map();
  const by = new Map();   // [hwpx-cowork] 2026-12-11 행 번호 -> 그 행을 고친 patch 항목(충돌 오류에 적는다)
  const touch = (idx, pi, what) => { const l = by.get(idx) || []; l.push(`patch[${pi}](${what})`); by.set(idx, l); };

  // [hwpx-cowork] 2026-12-29 행을 글 한 덩이로 = TSV(탭 = 칸, 줄바꿈 = 행 — 새 표의 rows:{t:번호} 와 같은 뜻). Claude Code 가 {op, row:1, set:{t:11}} 을 내 '배열이 아니다'로 거절됐다
  // (네 경로 실험 1라운드). 칸 수가 이 표와 다르면 받지 않는다 — 탭이 빠져 칸 글이 알림 없이 밀리거나 비지 않게
  const wide = Math.max(0, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)));
  const missing = (v) => { const n = textRef(v); return n == null ? null : `texts 의 ${n}번 글이 없거나 비어 있거나, 두 번 적혔거나 본문에 '=== 번호' 꼴의 줄이 있습니다 — 이 호출의 texts 에 '=== ${n}' 줄과 그 글(탭으로 나눈 줄)을 적고, 그런 줄이 든 글은 이 자리에 바로 적습니다`; };
  const fromText = (text, pi, what, widths) => {
    const list = parseTsv(text.replace(/(?:\r?\n)+$/, '')); const bad = wide ? list.findIndex((r) => !widths.includes(r.length)) : -1;   // wide 0 = 이 표의 행이 아직 풀리지 않은 글({t})뿐이라 칸 수를 모른다
    if (bad < 0) return list;
    fail(pi, `${what} 글의 ${bad + 1}번째 줄이 ${list[bad].length}칸입니다 — 이 표는 ${widths.at(-1)}칸(칸 사이는 탭, 칸 안 줄바꿈은 ⏎ 또는 그 칸을 큰따옴표로 감싼다)`); return null;
  };

  for (const { pi, item } of items) {
    if (item.after_row !== undefined) {
      if (item.row !== undefined || item.rows !== undefined || item.set !== undefined || item.merge !== undefined || item.remove !== undefined) {
        fail(pi, 'after_row 는 add 와 함께만 씁니다'); continue;
      }
      if (!isInt(item.after_row) || item.after_row < -1 || item.after_row >= m) {
        fail(pi, `after_row(${item.after_row}) 가 범위 밖입니다(-1 ~ ${m - 1})`); continue;
      }
      // add: ["칸1", "칸2"] (한 행) 또는 [["칸1", "칸2"], ...] (여러 행)
      let list;
      if (missing(item.add)) { fail(pi, `add 가 가리키는 ${missing(item.add)}`); continue; }
      if (typeof item.add === 'string') { list = fromText(item.add, pi, 'add', [wide]); if (!list) continue; }
      else if (Array.isArray(item.add) && item.add.length && item.add.every((r) => Array.isArray(r))) list = item.add;
      // 글마다 이 표의 칸 수대로 나뉘면 행마다 글 한 덩이({t:3},{t:4})다 — 칸 글 하나하나가 똑같이 탭으로 나뉜 한 행이 아니라(예전에는 탭이 든 칸 둘로 말없이 들어갔다)
      else if (Array.isArray(item.add) && item.add.length && item.add.every((c) => typeof c === 'string')) { const each = item.add.map((c) => parseTsv(c.replace(/(?:\r?\n)+$/, ''))); list = wide > 1 && each.every((l) => l.every((r) => r.length === wide)) ? each.flat() : [item.add]; }
      else { fail(pi, 'add 는 문자열 배열(한 행) 또는 그 배열(여러 행), 아니면 탭으로 나눈 글이어야 합니다'); continue; }
      const bucket = addsAfter.get(item.after_row) || [];
      for (const r of list) bucket.push(structuredClone(r));
      addsAfter.set(item.after_row, bucket);
      continue;
    }

    if (item.rows !== undefined) {
      if (item.row !== undefined || item.remove !== true || item.set !== undefined || item.merge !== undefined || item.add !== undefined) {
        fail(pi, 'rows 배열은 remove:true 와 함께만 씁니다'); continue;
      }
      if (!Array.isArray(item.rows) || !item.rows.length) { fail(pi, 'rows 는 1개 이상의 행 번호 배열이어야 합니다'); continue; }
      for (const idx of item.rows) {
        if (!isInt(idx) || idx < 0 || idx >= m) { fail(pi, `rows 번호(${idx}) 가 범위 밖입니다(0 ~ ${m - 1})`); break; }
        removed.add(idx); touch(idx, pi, 'remove');
      }
      continue;
    }

    if (!isInt(item.row) || item.row < 0 || item.row >= m) {
      fail(pi, `row(${item.row}) 가 범위 밖입니다(0 ~ ${m - 1})`); continue;
    }
    const idx = item.row;
    const actions = [item.set !== undefined, item.remove !== undefined].filter(Boolean).length;
    if (actions !== 1 || item.merge !== undefined || item.add !== undefined) { fail(pi, 'row 에는 set 또는 remove:true 를 적습니다'); continue; }
    if (item.remove !== undefined) {
      if (item.remove !== true) { fail(pi, 'remove 는 true 만 받습니다'); continue; }
      removed.add(idx); touch(idx, pi, 'remove');
    } else if (item.set !== undefined) {
      if (missing(item.set)) { fail(pi, `row 의 set 이 가리키는 ${missing(item.set)}`); continue; }
      if (typeof item.set === 'string') {
        const list = fromText(item.set, pi, 'row 의 set', [Array.isArray(rows[idx]) ? rows[idx].length : wide, wide]); if (!list) continue;
        if (list.length !== 1) { fail(pi, `row 의 set 글이 ${list.length}줄입니다 — 행 하나는 탭으로 나눈 한 줄입니다(여러 행을 더하려면 after_row 와 add)`); continue; }
        if (replaced.has(idx)) { fail(pi, `rows[${idx}] 를 두 번 set 했습니다(앞서 ${(by.get(idx) || []).join(' · ')})`); continue; }
        replaced.set(idx, list[0]); touch(idx, pi, 'set'); continue;
      }
      if (!Array.isArray(item.set) || !item.set.length || item.set.some((c) => typeof c !== 'string')) {
        const bad = Array.isArray(item.set) ? item.set.findIndex((c) => typeof c !== 'string') : -1;
        fail(pi, `row 의 set 은 문자열 배열(칸 글 목록)이나 탭으로 나눈 글 한 줄이어야 합니다${!Array.isArray(item.set) ? '(배열이 아니다)' : !item.set.length ? '(빈 배열)' : `(set[${bad}] 가 글이 아니다 — 받은 ${JSON.stringify(item.set[bad])?.slice(0, 40)})`}`); continue;
      }
      if (replaced.has(idx)) { fail(pi, `rows[${idx}] 를 두 번 set 했습니다(앞서 ${(by.get(idx) || []).join(' · ')})`); continue; }
      replaced.set(idx, structuredClone(item.set)); touch(idx, pi, 'set');
    }
  }

  for (const idx of removed) {
    if (replaced.has(idx)) errors.push({ index: 0, error: `ops[${oi}].rows[${idx}] 를 remove 하면서 동시에 set 할 수 없습니다 — ${(by.get(idx) || []).join(' · ')}` });
  }
  if (errors.length) return { errors };

  const outRows = [];
  if (addsAfter.has(-1)) outRows.push(...addsAfter.get(-1));
  for (let i = 0; i < m; i++) {
    if (!removed.has(i)) outRows.push(replaced.has(i) ? replaced.get(i) : rows[i]);
    if (addsAfter.has(i)) outRows.push(...addsAfter.get(i));
  }
  if (!outRows.length) {
    return { errors: [{ index: 0, error: `ops[${oi}] table 의 모든 행을 지웠습니다 — 표 전체를 지우려면 { op: ${oi}, remove: true } 를 쓰세요` }] };
  }
  nextOp.rows = outRows;
  return { op: nextOp };
}
