// [hwpx-cowork] 2026-12-16 공동 작업 안전(사용자 지시 — artifacts/collab-safety-20261216/DESIGN.md):
//  ① AI 바꿈 제안을 반영할 때 그 뒤 사람이 고친 글은 지우지 않는다 — 제안할 때 문단 글(p.base)에서 3-way 로 겹치지 않는 AI 바꿈만 얹고 알린다(_mergeKept)
//  ② 대상 문단을 누가 지우거나 다시 썼으면(예전 문단이 아니다) 반영을 막고, 사람이 [새 문단으로 넣기]를 누르면 문단 변화 이력의 자리에 새 문단으로(_reinsertCore)
import { mergeKeep, renewed } from '../engine/diff.js';
import { ServiceError } from './service-error.js';
import { trailCommit, trailHas, trailLive, trailMark, trailMapper, walkBodyRefs, TRAIL_MS } from './para-trail.js';
import { dryRunReadVersions } from './mcp2/dry-run-store.js';

/** 제안할 때 남기는 문단 글의 상한(코드포인트) — 더 긴 문단은 남기지 않는다(예전처럼 원문을 못 찾으면 STALE) */
export const BASE_TEXT_MAX = 20000;

const cpArr = (s) => Array.from(String(s ?? ''));
const nowIso = () => new Date().toISOString();
const clip = (s, n = 30) => { const a = cpArr(s); return a.length > n ? `${a.slice(0, n).join('')}…` : a.join(''); };

/** 지금 글 cur 를 merged 로 바꾸는 가장 작은 한 구간 → { s, e, rep } (코드포인트) | null(같음) */
function middleOf(cur, merged) {
  const a = cpArr(cur); const b = cpArr(merged);
  if (a.join('') === b.join('')) return null;
  let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length; let eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  return { s, e: ea, rep: b.slice(s, eb).join('') };
}

export const collabSafetyMethods = {
  /** AI 가 이 문서를 읽은 판들(메모리 — docId → Map(읽은 이 열쇠 → { v, at })). 서버를 다시 켜면 비고, 그러면 주소를 옮기지 않는다(예전과 같음) */
  _trailReaderMap(id) {
    const all = (this._trailReaders ??= new Map());
    let m = all.get(id); if (!m) { m = new Map(); all.set(id, m); }
    const old = Date.now() - TRAIL_MS;
    for (const [k, r] of m) if (r.at < old) m.delete(k);
    return m;
  },
  _trailReaderKey(user, session) { return `${user?.name ?? ''}\u0001${session ?? ''}`; },

  /** 커밋 뒤(_finish): 기대는 판만 남기고, AI 가 읽고 있는 문서면 지금 판도 떠 둔다 */
  _trailAfterCommit(ctx, preVersion) {
    try {
      const readers = this._trailReaders?.get(ctx.id);
      const keep = new Set(readers ? [...readers.values()].map((r) => r.v) : []);
      for (const v of dryRunReadVersions(this, ctx.id)) keep.add(v);   // [hwpx-cowork] 2026-12-22 기억해 둔 dry_run 의 op 가 기대는 판
      trailCommit(ctx.meta, preVersion, ctx.doc.sectionSizes(), keep, keep.size > 0);
    } catch { delete ctx.meta.paraTrail; }   // 이력은 보조 — 손질이 실패하면 이력을 버린다(주소를 옮기지 않는다 — 예전과 같음)
  },

  /**
   * AI 가 이 문서를 읽었다(task·read): 읽은 판 v 를 적고 그 판의 체크포인트가 없으면 떠 둔다. vBefore·vAfter = 읽기 앞뒤의 판 —
   * 다르면 어느 판을 읽었는지 모르므로 적은 판을 지운다(그러면 edit 는 주소를 옮기지 않는다 — 예전과 같음)
   */
  async _noteReader(id, user, session, vBefore, vAfter) {
    const m = this._trailReaderMap(id); const key = this._trailReaderKey(user, session);
    if (vBefore == null || vBefore !== vAfter) { m.delete(key); return; }
    m.set(key, { v: vAfter, at: Date.now() });
    const meta = this._metaView(id);
    if (trailLive(meta) && trailHas(meta, vAfter)) return;
    // 읽기는 문서·meta 를 바꾸지 않는다(시험 mcp_figure_read) — 이 판의 문단 수를 메모리 씨앗으로만 두고, 다음 편집의 _load 가 meta 에 심는다
    // (_trailSeed — 그 편집이 저장하면 함께 남는다). 서버를 다시 켜면 씨앗은 사라지고 예전처럼(옮기지 않음)
    if (this._trailSeeds?.get(id)?.v === vAfter) return;
    const doc = await this.store.doc(id);
    if (!doc || this._metaView(id).version !== vAfter) { m.delete(key); return; }
    if (!this._trailSeeds) this._trailSeeds = new Map();
    this._trailSeeds.set(id, { v: vAfter, sizes: doc.sectionSizes() });
  },

  /** _load 가 부른다: 읽기가 남긴 씨앗이 지금 판의 것이고 meta 에 그 판 이력이 없으면 심는다(저장은 그 편집이 한다). 판이 지났으면 씨앗을 버린다 */
  _trailSeed(id, meta) {
    const seed = this._trailSeeds?.get(id);
    if (!seed) return;
    if (seed.v !== meta.version) { this._trailSeeds.delete(id); return; }
    if (trailLive(meta) && trailHas(meta, seed.v)) return;
    trailMark(meta, seed.sizes);
  },

  /**
   * parsed.ok(edit 의 op 들)의 본문 주소를 판 from 의 주소 → meta 의 지금 주소로 옮긴다(제자리). 옮긴 것은 notes 에 한 줄씩,
   * 그 뒤 지워진 문단을 가리키는 op 는 오류 목록으로(→ [{ index, error }]). 이력이 없으면(서버를 다시 켬 등) 아무것도 하지 않는다(예전과 같음)
   */
  _trailRemapOps(meta, from, ops, notes, when) {
    const map = trailMapper(meta, from);
    if (!map) return [];
    const errors = [];
    for (const x of ops) {
      const moved = []; const gone = [];
      walkBodyRefs(x.op, (ref) => { const r = map(ref); if (r.gone) { gone.push(ref); return ref; } if (r.moved) moved.push(`${ref} → ${r.ref}`); return r.ref; });
      if (gone.length) errors.push({ index: x.index, error: `ops[${x.index}] ${x.name}: ${when} 대상 문단(${gone.slice(0, 4).join(', ')})을 다른 사람이 지웠습니다 — 그 문단은 이제 없다(같은 번호는 다른 문단이다). 다시 읽고(read) 내세요` });
      else if (moved.length) notes.push(`ops[${x.index}] 주소를 옮겼습니다: ${moved.slice(0, 4).join(', ')}${moved.length > 4 ? ` 외 ${moved.length - 4}곳` : ''} — ${when} 다른 사람이 문단을 넣거나 지웠다(서버가 문단 변화 이력으로 옮김)`);
    }
    return errors;
  },

  /**
   * [hwpx-cowork] 2026-12-22 op 마다 기대는 판이 다를 때(기억해 둔 dry_run 의 op 는 그 op 를 쓸 때 읽은 판, patch 로 더한 op 는 지금 읽은 판): basis(op 차례) → 판 | null.
   * 예전에는 모두 지금 읽은 판으로 보아, dry_run 뒤 남이 문단을 넣고 AI 가 문서를 다시 읽은 다음 그 dry_run_id 로 저장하면 글이 그만큼 앞 문단에 들어갔다(12-22 재현)
   */
  _trailRemapBy(meta, basis, ops, notes, when) {
    const groups = new Map();
    for (const x of ops) { const v = basis(x.index); if (v == null || v === meta.version) continue; if (!groups.has(v)) groups.set(v, []); groups.get(v).push(x); }
    return [...groups].flatMap(([v, list]) => this._trailRemapOps(meta, v, list, notes, when));
  },

  /** 판 v 의 주소를 지금 주소로 옮길 수 있는가(지금 판이거나 그 판의 이력이 있다). 아니면 서버는 그 주소를 지금 판의 것으로 읽는다 */
  _trailKnows(id, v) { const meta = this._metaView(id); return v != null && (v === meta.version || (trailLive(meta) && trailHas(meta, v))); },

  /** 이 AI(사람·세션)가 기대는 판 | null */
  _readerVersion(id, user, session) { return this._trailReaders?.get(id)?.get(this._trailReaderKey(user, session))?.v ?? null; },

  /**
   * 원문을 못 찾은 바꿈 제안 p 를 지금 문단 글 cur 에 얹는다. → { s, e, rep, note } — 지금 글의 [s,e) 를 rep 로 바꾸면 된다.
   *  - 문단을 다시 썼으면(renewed — 남은 글자가 양쪽 모두 30% 미만, 또는 글을 다 지움): 대상을 잃은 제안으로 표시하고 GONE(e.lostNow — 문서는 그대로)
   *  - AI 바꿈이 모두 사람 고침과 겹치면: STALE(반영할 부분이 없다 — 사람 글은 그대로)
   */
  _mergeKept(ctx, p, ref, cur, rep) {
    const base = p.base;
    const B = cpArr(base.text);
    const mine = B.slice(0, base.start).join('') + rep + B.slice(base.end).join('');
    if (renewed(base.text, cur)) {
      p.lost = true; p.lostWhy = 'renewed'; p.lostAt = nowIso();
      // 다시 쓴 문단은 그 자리에 남아 있다 — 넣을 자리는 그 문단 바로 앞 문단(본문 첫 문단이면 null → 구역 첫 문단 뒤)
      const m = /^s(\d+)\/p(\d+)/.exec(ref);
      p.lostAfter = m && Number(m[2]) > 0 ? `s${m[1]}/p${Number(m[2]) - 1}` : null;
      p.log.push({ at: p.lostAt, by: ctx.by, action: 'lost', detail: '대상 문단을 다시 씀 — 새 문단으로 넣기만 가능' });
      const err = new ServiceError('GONE', `제안 ${p.pid} 의 대상 문단(${ref})을 그 뒤 누가 새로 써서 예전 문단이 아닙니다 — 반영하지 않았습니다. [새 문단으로 넣기]로 그 자리에 새 문단으로 넣을 수 있습니다`, 409);
      err.lostNow = true;
      throw err;
    }
    const k = mergeKeep(base.text, mine, cur);
    const mid = k.applied ? middleOf(cur, k.text) : null;
    if (!mid) {
      throw new ServiceError('STALE', `제안 ${p.pid} 이 고칠 자리를 그 뒤 사람이 고쳐(문단 ${ref} ${JSON.stringify(clip(p.find))}) 반영할 부분이 없습니다 — 사람 글은 그대로 두었습니다. 남은 제안을 다시 요청하세요`, 409);
    }
    const note = {
      kind: 'merged', at: nowIso(),
      text: k.dropped.length
        ? `제안한 뒤 문단이 바뀌어 원문과 다릅니다 — 사람이 고친 글은 그대로 두고 겹치지 않는 부분만 반영했습니다(반영 안 함 ${k.dropped.length}곳: ${k.dropped.slice(0, 3).map((d) => JSON.stringify(clip(d.base, 20))).join(', ')})`
        : '제안한 뒤 문단이 바뀌어 원문과 다릅니다 — 사람이 고친 글은 그대로 두고 AI 바꿈을 얹었습니다',
      dropped: k.dropped.length, total: k.total,
    };
    return { ...mid, note };
  },

  /**
   * [새 문단으로 넣기]: 대상을 잃은 대기 제안 p 를 문단 변화 이력의 자리(p.lostAfter — 지워진 문단 바로 앞에서 살아남은 문단, 없으면 구역 첫 문단)
   * 뒤에 새 문단으로 넣는다. 바꿈 제안은 '제안할 때 문단 글에 바꿈을 얹은 글'(p.base 가 없으면 바꿀 글)을 넣는 문단 넣기 제안이 된다.
   * 넣기·표·그림 제안은 그 자리 뒤에 그대로 넣는다. 그 밖(서식·표 고치기·쪽 구성·개체 지우기·문단 지우기·옮기기)은 넣을 것이 없어 거절
   */
  _reinsertCore(ctx, p, by) {
    const { doc } = ctx;
    if (p.status !== 'pending') throw new ServiceError('STATE', `대기 중인 제안만 새 문단으로 넣을 수 있습니다(지금: ${p.status})`, 409);
    if (!p.lost) throw new ServiceError('STATE', `제안 ${p.pid} 은 대상 문단이 남아 있습니다 — [반영]을 누르세요`, 409);
    if (p.formatBundle) throw new ServiceError('BAD_TYPE', '서식 묶음의 제안은 새 문단으로 넣을 수 없습니다', 409);
    if (!['replace', 'insert', 'table', 'figure'].includes(p.type) || p.field) {
      throw new ServiceError('BAD_TYPE', `제안 ${p.pid}(${p.type}) 은 새 문단으로 넣을 내용이 없습니다 — 거절하거나 다시 요청하세요`, 409);
    }
    // 넣을 자리: 기록한 자리가 지금 문서에 있으면 그 문단, 없으면 그 구역(또는 첫 구역)의 첫 문단
    let after = p.lostAfter || null;
    const exists = (r) => { try { doc.resolve(r); return true; } catch { return false; } };
    if (!after || !exists(after)) {
      const sec = Number(/^s(\d+)/.exec(String(p.lostAfter || p.ref || p.afterRef || ''))?.[1] || 0);
      after = exists(`s${sec}/p0`) ? `s${sec}/p0` : 's0/p0';
    }
    const at = nowIso();
    const from = { type: p.type, ref: p.ref ?? null, afterRef: p.afterRef ?? null, at };
    if (p.type === 'replace') {
      const text = p.base
        ? (() => { const B = cpArr(p.base.text); return B.slice(0, p.base.start).join('') + String(p.replace ?? '') + B.slice(p.base.end).join(''); })()
        : String(p.replace ?? '');
      if (!text.trim()) throw new ServiceError('EMPTY', `제안 ${p.pid} 은 지우기 제안이라 새 문단으로 넣을 글이 없습니다 — 거절하세요`, 409);
      p.type = 'insert'; p.text = text;
      for (const k of ['find', 'replace', 'occurrence', 'offset', 'base', 'runs', 'format', 'styleName', 'styleType', 'formatFingerprint', 'formatSnapshot', 'applyNote']) delete p[k];
    }
    p.afterRef = after; p.ref = after;
    delete p.lost; delete p.lostAfter; delete p.lostWhy; delete p.lostAt;
    p.reinserted = from;
    p.log.push({ at, by, action: 'reinsert', detail: `새 문단으로 넣기(${after} 뒤)` });
    this._assertStylesReady(ctx, p);   // [hwpx-cowork] 2026-12-22 하나씩 반영과 같게
    this._applyCore(ctx, p, by, { afterRef: after });
  },
};
