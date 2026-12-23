// [hwpx-cowork] 2026-12-10 서식 묶음 — edit {bundle:'format'} (docs/FORMAT_WORK_PLAN_2026-12-09.md §5.4-4, 사용자 결정 3 '예').
// 한 edit 호출이 만든 제안들을 묶음 하나로 둔다: 반영·거절·되돌리기·다시 열기는 묶음째(낱개 반영 대신 통째 — 결정 3).
//   · 구성원은 보통 제안 그대로다(p.formatBundle = 묶음 열쇠, p.bundle = 같은 열쇠 — 화면·셈의 항목 하나, server/memotext.js requestItems).
//     그래서 다른 제안을 반영할 때 대기 주소 옮기기(_remapRefs)·[모두 반영]의 자리 따라가기(_orderedApplier)가 구성원에도 그대로 닿는다.
//   · 열쇠는 만들 때 단다(입력의 FORMAT_BUNDLE — 글자 열쇠가 아니라 REST 본문으로는 줄 수 없다). 한 호출이 여러 거래로 저장되는 동안은
//     bundleOpen(저장 시작 시각)이 붙어 반영·거절을 받지 않는다(반쯤 저장된 묶음을 정하지 않게) — 마지막 거래(_bundleClose)가 떼고,
//     요청 없는 저장이면 그 거래에서 자동 반영도 묶음째 한다.
//   · 반영 차례는 [모두 반영]과 같다(차례 새로 고침은 맨 뒤, 그 밖은 제안 번호 차례 — 저장할 때 미리 해 본 차례, server/page-estimate.js _simulateAll).
//   · 한 구성원이라도 반영하지 못하면 묶음 전체를 반영하지 않는다: 하나만 반영할 때는 그 거래(_tx)가 통째로 버려지고, 여럿을 정하는 길
//     ([모두 반영]·자동 반영)은 먼저 사본에서 묶음을 반영해 보고(_bundleCheck — 바깥 applier 와 같은 자리 기록으로) 안 되면 묶음째 실패로 적는다.
//   · 되돌리기: 반영 뒤 문서가 그대로면(같은 기록 번호·같은 주소) 반영 직전 사본으로 통째로, 아니면 반영한 반대 차례로 구성원마다 _undoCore —
//     먼저 사본에서 해 보고 안 되면 아무것도 바꾸지 않는다(묶음이 반쯤 되돌아간 채 남지 않게).
//   · 사람이 내 수정본에 반영(adopt)해 두는 길은 받지 않는다(묶음째 문서에 바로 적용만) — 낱개 반영이 되기 때문.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { writeZipSync } from '../engine/zip-sync.js';
import { HwpxDoc, EngineError } from '../engine/doc.js';
import { docBytesSync, containerFromBytesSync, cloneContainerSync } from '../engine/toc.js';
import { ServiceError } from './service.js';
import { sandbox, estimateLimits } from './page-estimate.js';
import { PROPOSAL_STATE, select, putState } from './edit-workspace-service.js';
import { bundleOrder } from './memotext.js';

export { bundleOrder };
const deflateRaw = promisify(zlib.deflateRaw);
/** 사본 파일(undo/b<key>.z) → 무압축 ZIP 바이트 */
const unpack = (z) => zlib.inflateRawSync(z);
export const BUNDLE_KINDS = ['format'];
/** 제안 입력에 묶음 열쇠를 싣는 자리(server/mcp2/service.js agentEdit 만 — 기호라 JSON 본문으로는 들어오지 않는다) */
export const FORMAT_BUNDLE = Symbol('formatBundle');
/**
 * [hwpx-cowork] 2026-12-14 요청 없는 제안의 '같은 호출' 열쇠 — 넣을 자리 형제(server/service.js _insertAfterRef)를 그 호출 안으로 좁힌다.
 * 열쇠는 만들 때 단다(기호 자리 — REST 본문으로는 줄 수 없다). 요청이 있는 제안은 쓰지 않는다(같은 요청이 형제)
 */
export const EDIT_CALL = Symbol('editCall');
/** 저장 중 표시(bundleOpen)를 믿는 시간 — 저장하던 호출이 죽어 남은 표시는 이만큼 지나면 무시한다 */
export const BUNDLE_OPEN_MS = 2 * 60 * 1000;
const docSig = (doc) => [doc.header?.xml, ...doc.sections.map((s) => s.xml)];
const sameDoc = (doc, sig) => doc.sections.length === sig.length - 1 && doc.header?.xml === sig[0] && doc.sections.every((s, i) => s.xml === sig[i + 1]);
const isolated = (e) => e instanceof ServiceError || e instanceof EngineError;
// 묶음째 되돌리기 사본(반영 직전 문서 + 다른 제안·요청의 주소 — store.writeBundleUndo 파일, meta 에는 열쇠·판·주소 지문만):
// 반영한 거래의 기록 번호와 주소가 지금과 같으면(그 뒤 아무것도 바뀌지 않음) 사본으로 통째로 되돌린다.
// 쪽 구성 제안은 같은 거래에서 뒤에 다른 반영이 있으면 따로 되돌릴 수 없다(server/service.js _finish layoutLater) — 묶음 안 쪽 구성 뒤의 바꿈이 그 경우다
const REF_KEYS = [...PROPOSAL_STATE, 'status', 'pageLayout', 'tableEdit', 'toc', 'extraRefs', 'layoutInsertions', 'paras'];
const REQ_KEYS = ['ref', 'target', 'memoId', 'comments'];
const SHARED_KEYS = ['memoThreads', 'locks', 'liveTouch'];
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
function refState(meta, skip) {
  return { seq: { proposal: meta.seq?.proposal, request: meta.seq?.request },
    proposals: meta.proposals.filter((p) => !skip.has(p.pid)).map((p) => ({ pid: p.pid, values: select(p, REF_KEYS) })),
    requests: meta.requests.map((r) => ({ rid: r.rid, values: select(r, REQ_KEYS) })),
    shared: select(meta, SHARED_KEYS) };
}
// 묶음 밖 제안의 상태(반영·거절·수정본 반영) — 묶음 반영 뒤 같은 거래에서 바뀌었으면 사본을 남기지 않는다(되돌리면 그것까지 되돌아가므로 — 독립 검토 5번)
const statusSig = (meta, skip) => sha(JSON.stringify(meta.proposals.filter((p) => !skip.has(p.pid)).map((p) => [p.pid, p.status, p.adopted ?? null, p.adoptedBy ?? null])));
/** 되돌릴 차례(반영한 반대 차례) */
const undoOrder = (a, b) => (Number(b.appliedVersion) || 0) - (Number(a.appliedVersion) || 0) || String(b.appliedAt || '').localeCompare(String(a.appliedAt || '')) || b.pid - a.pid;
const openAt = (q) => { const t = Date.parse(q.bundleOpen || ''); return Number.isFinite(t) && Date.now() - t < BUNDLE_OPEN_MS; };
const TYPE_WORD = { page_layout: '쪽 구성·스타일', replace: '글 바꾸기', format: '서식', insert: '문단 넣기', table: '표', table_edit: '표 고치기', figure: '그림', toc: '차례', delete: '개체 지우기', para_delete: '문단 지우기', para_move: '문단 옮기기' };

// 검토 그림 기억(같은 문서 판·같은 구성원·같은 쪽이면 다시 그리지 않는다)과 문서마다 한 번에 하나만 그리기(독립 검토 6번)
const previewCache = new Map();
const previewChains = new Map();
const rememberPreview = (k, v) => { previewCache.set(k, v); while (previewCache.size > 32) previewCache.delete(previewCache.keys().next().value); };
// [hwpx-cowork] 2026-12-14 평가 뒤 고침 — '뒤' 그림의 반영 흉내 결과(사본 바이트·실패 목록)를 판·구성원 열쇠로 기억한다: 쪽을 넘길 때마다 묶음 전체를 사본에 다시 반영하지 않게.
// 열쇠에 문서 판이 들어 있어 문서·제안이 바뀌면 새로 흉내낸다. 문서 셋까지(사본 바이트가 커서)
const afterCache = new Map();
const rememberAfter = (k, v) => { afterCache.delete(k); afterCache.set(k, v); while (afterCache.size > 3) afterCache.delete(afterCache.keys().next().value); };
function oneAtATime(id, fn) {
  const prev = previewChains.get(id) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  previewChains.set(id, tail);
  tail.then(() => { if (previewChains.get(id) === tail) previewChains.delete(id); });
  return run;
}

export const formatBundleMethods = {
  /** 같은 묶음의 구성원(거둔 것 빼고, 제안 번호 차례). 묶음이 아니면 [p] */
  _bundleMembers(meta, p) {
    if (!p?.formatBundle) return [p];
    return meta.proposals.filter((q) => q.formatBundle === p.formatBundle && q.status !== 'withdrawn').sort((a, b) => a.pid - b.pid);
  },

  /** 아직 저장 중인 묶음이면 던진다(반쯤 저장된 묶음을 정하지 않게) */
  _bundleAssertClosed(meta, p) {
    if (p?.formatBundle && this._bundleMembers(meta, p).some(openAt)) throw new ServiceError('BUNDLE_SAVING', '서식 묶음을 아직 저장하는 중입니다 — 잠시 뒤 다시 하세요', 409);
  },

  /** 목록의 pid 에 같은 묶음의 다른 구성원(status 가 맞는 것)을 더한다 — 고른 차례는 지킨다 */
  _bundleExpand(meta, pids, status = 'pending') {
    const out = []; const seen = new Set();
    const put = (pid) => { if (!seen.has(pid)) { seen.add(pid); out.push(pid); } };
    for (const pid of pids) {
      put(pid);
      const p = meta.proposals.find((x) => x.pid === pid);
      if (p?.formatBundle) for (const q of this._bundleMembers(meta, p)) if (q.status === status) put(q.pid);
    }
    return out;
  },

  /**
   * 사본에서 구성원을 차례대로 반영해 본다(문서·meta 는 그대로) → null(모두 됨) | { pid, code, error }.
   * 여럿을 정하는 길이 묶음을 반쯤 반영한 채 거래 전체를 버리지 않게 먼저 본다. ordered(바깥 applier)가 있으면 그 자리 기록(이 거래에서 앞서 반영한
   * 제안이 옮기거나 겹침으로 무효 표시한 범위)을 그대로 이어 받는다 — 실제 반영과 같은 판정으로(독립 검토 '확인 필요')
   */
  _bundleCheck(ctx, list, by, ordered = null) {
    const sim = sandbox(this);
    const doc = new HwpxDoc(containerFromBytesSync(docBytesSync(ctx.doc)));
    const meta = structuredClone(ctx.meta);
    const tctx = sim._ctx(ctx.id, doc, meta, by); tctx.preview = true; tctx.estimate = true;
    const mine = list.map((q) => meta.proposals.find((x) => x.pid === q.pid)).filter(Boolean);
    const ap = sim._orderedApplier(tctx, mine, by, ordered?.seed ? ordered.seed(mine.map((q) => q.pid)) : null);
    for (const q of mine) {
      try { ap.apply(q); }
      catch (e) { if (!isolated(e)) throw e; return { pid: q.pid, code: e.code || 'ERROR', error: e.message }; }
    }
    return null;
  },

  /**
   * 묶음째 반영(ctx 안). ordered = 바깥 applier([모두 반영] — 다른 제안과 자리를 함께 따라간다), 없으면 이 묶음만의 applier.
   * 첫 구성원이 문서를 바꾸기 전에 실패하면 그 오류 그대로(호출자가 건너뛸 수 있다), 그 뒤 실패면 BUNDLE_PARTIAL(거래를 통째로 버린다) → 반영한 구성원
   */
  _bundleApplyCore(ctx, p, by, ordered = null) {
    this._bundleAssertClosed(ctx.meta, p);
    const members = this._bundleMembers(ctx.meta, p);
    const list = members.filter((q) => q.status === 'pending').sort(bundleOrder);
    if (!list.length) throw new ServiceError('STATE', `서식 묶음에 반영할 대기 제안이 없습니다(제안 ${p.pid}: ${p.status})`, 409);
    const own = ordered || this._orderedApplier(ctx, list, by);
    const keys = new Set(list.map((q) => q.pid));
    const all = new Set(members.map((q) => q.pid));
    if (!ordered) for (const q of list) this._assertStylesReady(ctx, q, keys);   // [hwpx-cowork] 2026-12-22 묶음 밖의 대기 스타일 제안을 쓰면 그 제안을 먼저(하나씩 반영과 같게 — [모두 반영]은 바깥에서 본다)
    // 사본(반영 직전 문서)은 거래 안에서는 컨테이너 사본(머리·구역 글만 새로 — 바이트로 묶지 않는다)으로 들고 있다가
    // _finish 가 남길 때만 압축해 파일로 쓴다(_sealBundles) — meta 에 넣지 않는다
    const before = ctx.preview ? null : cloneContainerSync(ctx.doc);
    const state = ctx.preview ? null : { refs: refState(ctx.meta, all), members: list.map((q) => { const { bundleUndo, ...rest } = q; return { pid: q.pid, saved: structuredClone(rest) }; }) };
    const sig = docSig(ctx.doc); let done = 0;
    for (const q of list) {
      try {
        // 하나씩 [반영]과 같게 같은 문단의 다른(묶음 밖) 대기 바꿈 자리를 옮긴다 — 묶음 안 것은 applier 가 옮긴다
        const sib = ordered ? null : this._siblingReplaceTargets(ctx, q);
        if (sib) sib.sibs = sib.sibs.filter((x) => !keys.has(x.q.pid));
        own.apply(q);
        if (sib) this._advanceSiblingReplaces(ctx, q, sib);
        done++;
      } catch (e) {
        if (!isolated(e)) throw e;
        if (!done && q.status === 'pending' && sameDoc(ctx.doc, sig)) throw e;
        throw new ServiceError('BUNDLE_PARTIAL', `서식 묶음의 제안 #${q.pid} 를 반영하지 못해 묶음 전체를 반영하지 않았습니다(${e.code ? `${e.code}: ` : ''}${e.message})`, 409);
      }
    }
    // 앞서 남긴 사본 가리킴은 낡았다(다시 연 묶음을 다시 반영). 새 사본의 자리는 묶음의 첫 구성원
    for (const q of members) if (q.bundleUndo) { (ctx.bundleDrop ||= []).push(q.bundleUndo.key); delete q.bundleUndo; }
    const anchor = [...list].sort((a, b) => a.pid - b.pid)[0];
    if (before) (ctx.bundleSnapshots ||= []).push({ p: anchor, at: ctx.opCount || 0, all, container: before, state, others: statusSig(ctx.meta, all) });
    return list;
  },

  /**
   * _finish 끝(커밋 뒤): 이 거래의 마지막 바꿈이 그 묶음이고 그 뒤 묶음 밖 제안의 상태도 그대로면 사본을 파일로 남기고 meta 에 열쇠·판·주소 지문을 단다.
   * 문서를 바꾼 거래면 그 앞에 남긴 사본은 더는 쓸 수 없다(기록 번호가 바뀜) — 파일째 지운다
   */
  async _sealBundles(ctx) {
    if (ctx.preview) return;
    const { meta } = ctx; const sealed = new Map();
    for (const s of ctx.bundleSnapshots || []) {
      if ((ctx.opCount || 0) !== s.at || s.p.status !== 'applied' || statusSig(meta, s.all) !== s.others || !ctx.dirty) continue;
      const key = s.p.formatBundle;
      let res;
      // 줄여서 쓴다(무압축 ZIP 은 큰 문서에서 원본의 수십 배) — 줄이기는 작업 스레드에서(deflateRaw 비동기, 큐는 기다리지만 서버는 멈추지 않는다)
      try { res = this.store.writeBundleUndo(ctx.id, key, await deflateRaw(writeZipSync(s.container), { level: 6 }), s.state); } catch (e) { console.error('[서식 묶음 사본]', e?.stack || e); continue; }
      if (!res.ok) continue;
      s.p.bundleUndo = { key, version: meta.version, afterRefs: sha(JSON.stringify(refState(meta, s.all))) };
      sealed.set(key, s.p.pid);
      for (const k of res.removed) for (const q of meta.proposals) if (q.bundleUndo?.key === k && sealed.get(k) !== q.pid) delete q.bundleUndo;
    }
    const drop = new Set(ctx.bundleDrop || []);
    if (ctx.dirty) for (const q of meta.proposals) if (q.bundleUndo && sealed.get(q.bundleUndo.key) !== q.pid) { drop.add(q.bundleUndo.key); delete q.bundleUndo; }
    for (const k of drop) if (!sealed.has(k)) { try { this.store.removeBundleUndo(ctx.id, k); } catch { /* 다음 상한 정리에서 */ } }
  },

  /** 사본으로 통째로 되돌릴 수 있으면 되돌린다 → 되돌린 구성원 | null */
  _bundleRestore(ctx, p, by) {
    const members = this._bundleMembers(ctx.meta, p);
    const anchor = members.find((q) => q.bundleUndo?.key);
    const ptr = anchor?.bundleUndo;
    if (!ptr) return null;
    const all = new Set(members.map((q) => q.pid));
    const { meta } = ctx;
    if (ptr.version !== meta.version || ptr.afterRefs !== sha(JSON.stringify(refState(meta, all)))) return null;
    const snap = this.store.bundleUndo(ctx.id, ptr.key);
    if (!snap) return null;   // 상한 정리로 지워진 사본 — 구성원별 길
    Object.assign(ctx.doc, new HwpxDoc(containerFromBytesSync(unpack(snap.bytes))));
    const { refs, members: saved } = snap.state;
    for (const item of refs.proposals) { const q = meta.proposals.find((x) => x.pid === item.pid); if (q) putState(q, item.values, REF_KEYS); }
    for (const item of refs.requests) { const r = meta.requests.find((x) => x.rid === item.rid); if (r) putState(r, item.values, REQ_KEYS); }
    putState(meta, refs.shared, SHARED_KEYS);
    const out = [];
    for (const m of saved) {
      const q = meta.proposals.find((x) => x.pid === m.pid); if (!q) continue;
      const log = q.log;
      for (const k of Object.keys(q)) delete q[k];
      Object.assign(q, structuredClone(m.saved), { log });
      // 반영 앞 대기 상태로 돌린 뒤 '복구'로(_undoCore 의 끝과 같은 표시·기록) — 사본의 판정 기록 '서식 묶음 복구'
      q.status = 'applied';
      this._markUndone(ctx, q, by, '서식 묶음 복구');
      if (q.rid != null) ctx.reqs.add(q.rid);
      if (q.ref) ctx.changed.add(q.ref);
      out.push(q);
    }
    delete anchor.bundleUndo; (ctx.bundleDrop ||= []).push(ptr.key);
    ctx.dirty = true; ctx.formatting = true;
    ctx.opCount = (ctx.opCount || 0) + 1;
    return out;
  },

  /** 묶음째 되돌리기 — 반영한 반대 차례. 첫 것이 바꾸기 전에 막히면 그 오류(건너뛸 수 있다), 그 뒤면 BUNDLE_PARTIAL → 되돌린 구성원 */
  _bundleUndoCore(ctx, p, by) {
    const members = this._bundleMembers(ctx.meta, p);
    const list = members.filter((q) => q.status === 'applied').sort(undoOrder);
    if (!list.length) throw new ServiceError('STATE', `서식 묶음에 되돌릴 반영이 없습니다(제안 ${p.pid}: ${p.status})`, 409);
    const whole = this._bundleRestore(ctx, p, by);
    if (whole) return whole;
    // 그 뒤 문서가 바뀌었으면 구성원마다 반대 차례로 — 먼저 사본에서 해 보고 안 되면 아무것도 바꾸지 않고 STALE(건너뛸 수 있다)
    const bad = this._bundleUndoCheck(ctx, list, by);
    if (bad) throw this._bundleUndoBlocked(ctx.meta, members, list, bad);
    let done = 0;
    for (const q of list) {
      try { this._undoCore(ctx, q, by); done++; }
      catch (e) {
        if (!isolated(e)) throw e;
        if (!done) throw e;
        throw new ServiceError('BUNDLE_PARTIAL', `서식 묶음의 제안 #${q.pid} 를 되돌리지 못해 묶음 전체를 되돌리지 않았습니다(${e.code ? `${e.code}: ` : ''}${e.message})`, 409);
      }
    }
    for (const q of members) if (q.bundleUndo) { (ctx.bundleDrop ||= []).push(q.bundleUndo.key); delete q.bundleUndo; }
    return list;
  },

  /**
   * 묶음째 되돌릴 수 없을 때의 안내(독립 검토 4번 — 지휘자 결정: 전부 아니면 없음 그대로, 막는 구성원·까닭·할 일을 적는다).
   * 쪽 구성·스타일 제안은 반영 직전 문서 사본으로 되돌리는 제안이라 그 뒤 문서가 바뀌거나 새 제안이 생기면 따로 되돌릴 수 없다(server/service.js _undoCore)
   */
  _bundleUndoBlocked(meta, members, list, bad) {
    const q = members.find((x) => x.pid === bad.pid) || {};
    const at = Math.max(...list.map((x) => Number(x.appliedVersion) || 0));
    const all = new Set(members.map((x) => x.pid));
    const later = meta.proposals.filter((x) => !all.has(x.pid) && x.status === 'applied' && (Number(x.appliedVersion) || 0) > at).map((x) => x.pid).sort((a, b) => a - b);
    let why = bad.error;
    if (q.type === 'page_layout') {
      const u = q.layoutUndo;
      why = !u?.after ? '같은 묶음에서 쪽 구성 뒤에 다른 구성원을 반영해 쪽 구성만 따로 되돌릴 수 없다'
        : u.proposalSeq !== meta.seq?.proposal ? '쪽 구성은 반영 직전 문서 사본으로 되돌리는데 그 뒤 새 제안이 생겼다'
          : '쪽 구성은 반영 직전 문서 사본으로 되돌리는데 그 뒤 문서가 바뀌었다';
    }
    const restore = at > 1 ? `이력에서 묶음 반영 전 기록(${at - 1})으로 복구하세요` : '이력에서 복구하세요';
    const todo = later.length && q.type !== 'page_layout' ? `그 뒤 반영한 제안 ${later.map((x) => `#${x}`).join('·')} 를 먼저 되돌린 뒤 다시 하거나 ${restore}` : restore;
    return new ServiceError('STALE', `서식 묶음을 반영한 뒤 문서가 바뀌어 묶음째 되돌릴 수 없습니다 — 막는 구성원 #${bad.pid}(${TYPE_WORD[q.type] || q.type || '제안'}): ${why}. ${todo}`, 409,
      { blocking: bad.pid, reason: why, later, beforeVersion: at > 1 ? at - 1 : null });
  },

  /** 구성원마다 되돌리기를 사본에서 해 본다 → null | { pid, code, error } */
  _bundleUndoCheck(ctx, list, by) {
    const sim = sandbox(this);
    const doc = new HwpxDoc(containerFromBytesSync(docBytesSync(ctx.doc)));
    const meta = structuredClone(ctx.meta);
    const tctx = sim._ctx(ctx.id, doc, meta, by); tctx.preview = true; tctx.estimate = true;
    for (const q0 of list) {
      const q = meta.proposals.find((x) => x.pid === q0.pid);
      try { sim._undoCore(tctx, q, by); }
      catch (e) { if (!isolated(e)) throw e; return { pid: q0.pid, code: e.code || 'ERROR', error: e.message }; }
    }
    return null;
  },

  _bundleRejectCore(ctx, p, by) {
    this._bundleAssertClosed(ctx.meta, p);
    const list = this._bundleMembers(ctx.meta, p).filter((q) => q.status === 'pending');
    if (!list.length) throw new ServiceError('STATE', `서식 묶음에 거절할 대기 제안이 없습니다(제안 ${p.pid}: ${p.status})`, 409);
    for (const q of list) this._rejectCore(ctx, q, by);
    return list;
  },

  _bundleReopenCore(ctx, p, by, at) {
    // 거절·복구, 재검토로 보관된(superseded + supersededByRequest — _reopenCore 가 받는 것) 구성원을 함께 다시 연다
    const list = this._bundleMembers(ctx.meta, p).filter((q) => q.status === 'rejected' || q.status === 'undone' || (q.status === 'superseded' && q.supersededByRequest));
    if (!list.length) throw new ServiceError('STATE', `서식 묶음에 다시 열 제안이 없습니다(제안 ${p.pid}: ${p.status})`, 409);
    for (const q of list) this._reopenCore(ctx, q, by, at);
    return list;
  },

  /**
   * 여럿을 정하는 길([모두 반영]·자동 반영)의 묶음 한 단위: 사본에서 먼저 반영해 보고(_bundleCheck), 되면 바깥 applier 로 반영한다.
   * → { ok: true, list } | { ok: false, code, error, list }(문서·제안 그대로). 반영 중 실패는 던진다(BUNDLE_PARTIAL — 거래째 버림)
   */
  _bundleUnitApply(ctx, p, by, ordered) {
    const list = this._bundleMembers(ctx.meta, p).filter((q) => q.status === 'pending').sort(bundleOrder);
    if (this._bundleMembers(ctx.meta, p).some(openAt)) return { ok: false, list, code: 'BUNDLE_SAVING', error: '서식 묶음을 아직 저장하는 중입니다 — 잠시 뒤 다시 하세요' };
    const bad = list.length ? this._bundleCheck(ctx, list, by, ordered) : { pid: p.pid, code: 'STATE', error: '반영할 대기 제안이 없습니다' };
    if (bad) return { ok: false, list, code: 'BUNDLE_FAILED', error: `서식 묶음 — 제안 #${bad.pid} 를 반영할 수 없어 묶음 전체를 반영하지 않았습니다(${bad.code}: ${bad.error})` };
    this._bundleApplyCore(ctx, p, by, ordered);
    return { ok: true, list };
  },

  /**
   * edit 의 마지막 거래: 이 호출이 만든 묶음의 저장 중 표시를 떼고, 요청 없는 저장(autoApply)이면 자동 반영 문서에서 묶음째 반영한다.
   * → { applied: [pid], failed: { code, message } | null } — 방송: 제안 바뀜(웹이 묶음을 한 번에 다시 그린다)
   */
  async _bundleClose(id, key, { user, agent, autoApply = false }) {
    const by = this.authorName(user, agent);
    const out = await this._tx(id, async () => {
      const { doc, meta } = await this._load(id);
      const ctx = this._ctx(id, doc, meta, by);
      const members = meta.proposals.filter((q) => q.formatBundle === key);
      if (!members.length) return null;
      for (const q of members) delete q.bundleOpen;
      if (autoApply) this._autoApplyProposals(ctx, members.filter((q) => q.rid == null), user, agent);
      const applied = (ctx.autoApplied || []).filter((pid) => members.some((q) => q.pid === pid));
      const version = await this._finish(ctx, applied.length ? `서식 묶음 자동 반영(제안 ${applied.length}건)` : `서식 묶음 저장(제안 ${members.length}건)`);
      const err = members.find((q) => q.autoApplyError)?.autoApplyError || null;
      return { version, applied, failed: autoApply && err ? err : null, count: members.length };
    });
    if (out) this.hub.broadcast(id, { type: 'proposal', action: 'batch', count: out.count, by, version: out.version });
    return out || { applied: [], failed: null };
  },

  /**
   * 검토 화면의 쪽 그림 — 묶음 반영 앞(지금 문서)·뒤(사본에 묶음의 대기 구성원만 반영) → { side, page(1부터), pages, width, height, png(base64), pids, failed }.
   * page 가 없으면 첫 구성원의 문단이 있는 쪽(앞 그림 기준 — 뒤 그림은 화면이 같은 쪽 번호를 준다).
   * 같은 판·같은 구성원·같은 쪽은 기억한 그림, 문서마다 한 번에 하나씩 그린다, 큰 문서(반영 흉내 한도)는 '뒤' 그림 대신 안내(notice)
   */
  async bundlePreview(id, pid, { side = 'after', page = null } = {}, user) {
    if (!['before', 'after'].includes(side)) throw new ServiceError('BAD_ARGS', `side 는 'before'·'after' 입니다(받은 값: ${String(side).slice(0, 40)})`);
    const pageNo = page == null || page === '' ? null : Number(page);
    if (pageNo != null && !(Number.isInteger(pageNo) && pageNo >= 1)) throw new ServiceError('BAD_ARGS', `쪽 번호가 올바르지 않습니다: ${page}`);
    return oneAtATime(id, () => this._bundlePreviewOne(id, pid, side, pageNo, user));
  },

  async _bundlePreviewOne(id, pid, side, pageNo, user) {
    const { positionOf, renderDocPage } = await import('./mcp2/preview.js');
    const lim = estimateLimits(this.cfg);
    const snap = await this._read(id, async () => {
      this.assertDocRead(id, user);
      const { doc, meta } = await this._loadView(id);
      const p = meta.proposals.find((x) => x.pid === Number(pid));
      if (!p) throw new ServiceError('NO_PROPOSAL', `제안 ${pid} 이 없습니다`, 404);
      if (!p.formatBundle) throw new ServiceError('NOT_BUNDLE', `제안 ${pid} 은 서식 묶음이 아닙니다`, 400);
      const members = this._bundleMembers(meta, p);
      const open = members.filter((q) => q.status === 'pending');
      // 반영한 묶음: 반영 뒤 문서가 그대로면(되돌리기 사본의 기록 번호가 지금과 같음) 앞 = 사본, 뒤 = 지금 문서
      const ptr = open.length ? null : members.find((q) => q.bundleUndo?.key)?.bundleUndo;
      const kept = ptr && ptr.version === meta.version && members.every((q) => q.status === 'applied') ? this.store.bundleUndo(id, ptr.key) : null;
      const applied = !!kept;
      if (!open.length && !applied) throw new ServiceError('STATE', '대기 중인 서식 묶음과, 반영한 뒤 문서가 바뀌지 않은 서식 묶음만 그립니다', 409);
      const membersSig = sha(JSON.stringify(members.map((q) => { const { log, bundleUndo, ...rest } = q; return rest; })));
      const key = [this.store.dir, id, meta.version, side, pageNo ?? '', membersSig].join('\u0000');
      const simKey = [this.store.dir, id, meta.version, membersSig].join('\u0000');
      const hit = previewCache.get(key);
      if (hit) return { hit };
      const chars = (doc.header?.xml?.length || 0) + doc.sections.reduce((n, s) => n + s.xml.length, 0);
      const simulate = side === 'after' && !applied;
      if (simulate && chars > lim.maxChars) return { notice: `문서가 커서(XML ${Math.round(chars / 1e4) / 100}MB) 반영 뒤 그림을 그리지 않았습니다 — 반영한 뒤 [검토]에서 앞·뒤를 견줄 수 있습니다`, pids: open.map((q) => q.pid), state: 'pending' };
      const before = applied && side === 'before';
      const view = before ? new HwpxDoc(containerFromBytesSync(unpack(kept.bytes))) : doc;
      // 쪽 찾기 주소: 반영한 묶음의 앞 모습은 반영 전 주소(사본에 둔 구성원)
      const first = before ? kept.state.members[0]?.saved || members[0] : members[0];
      const pos = pageNo == null ? await positionOf(view, first.ref || first.afterRef || 's0/p0') : null;
      return { key, simKey, bytes: Buffer.from(docBytesSync(view)), pids: (applied ? members : open).map((q) => q.pid), simulate,
        meta: simulate ? structuredClone(meta) : null, pos: pos && !pos.error ? pos : null, state: applied ? 'applied' : 'pending' };
    });
    if (snap.hit) return snap.hit;
    if (snap.notice) return { side, state: snap.state, page: pageNo, pages: null, png: null, notice: snap.notice, pids: snap.pids, failed: [] };
    let bytes = snap.bytes; let failed = [];
    if (snap.simulate) {
      const kept = afterCache.get(snap.simKey);
      if (kept) { bytes = kept.bytes; failed = kept.failed; }
      else {
        const sim = await this._simulateAll(id, { bytes, meta: snap.meta, rid: null, pids: snap.pids, steps: null, author: '서버', deadline: Date.now() + Math.max(lim.budgetMs, lim.checkBudgetMs || 0) });
        if (sim.abort || !sim.after) throw new ServiceError('PREVIEW_FAILED', `묶음을 사본에 반영해 보지 못했습니다(${sim.abort || '결과 없음'})`, 500);
        bytes = Buffer.from(sim.after); failed = sim.applyFailed || [];
        rememberAfter(snap.simKey, { bytes, failed });
      }
    }
    const timeoutMs = Number(this.cfg?.preview?.timeoutMs) > 0 ? Number(this.cfg.preview.timeoutMs) : 60000;
    let out;
    try {
      out = await renderDocPage(bytes, { page: pageNo != null ? pageNo - 1 : (snap.pos ? null : 0), pos: pageNo == null && snap.pos ? { sec: snap.pos.sec, para: snap.pos.para } : null, widthPx: 800, cfg: this.cfg, timeoutMs });
    } catch (e) {
      // 뒤 그림이 앞 그림보다 쪽이 적으면 마지막 쪽으로
      if (e.code === 'PAGE_RANGE' && pageNo != null && Number(e.pages) > 0) out = await renderDocPage(bytes, { page: Number(e.pages) - 1, widthPx: 800, cfg: this.cfg, timeoutMs });
      else throw new ServiceError(e.code || 'PREVIEW_FAILED', e.message, e.code === 'PREVIEW_UNAVAILABLE' ? 501 : e.code === 'PAGE_RANGE' ? 400 : 500);
    }
    const res = { side, state: snap.state, page: out.page + 1, pages: out.pages, width: out.width, height: out.height, png: out.png.toString('base64'), pids: snap.pids, failed };
    rememberPreview(snap.key, res);
    return res;
  },
};
