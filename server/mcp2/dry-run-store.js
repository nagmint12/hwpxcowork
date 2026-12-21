// [hwpx-cowork] 2026-12-10 dry_run 결과 기억 및 부분 수정(patch) — dry_run 으로 확인한 ops 를 그대로 저장하거나 일부만 고쳐 다시 확인·저장한다.
// 운영 실측(mxgxfrahebcb07): 5쪽 보고서 1회 작성(13~17KB)이 1.7~2.2분 걸리는데, 1차 스키마 실패·쪽 수 조정·최종 저장마다 전체 JSON 을 5회 반복 출력해 10분 38초·9.2만 토큰을 썼다.
// 메모리에만 둔다(서버를 다시 켜면 사라진다 — preview_figure 의 _rememberFigurePreview 와 같은 수명·문서·사람·요청 경계).
import crypto from 'node:crypto';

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
export function rememberDryRun(service, docId, { rid = null, by = null, ops, bundle = null, docVersion = null } = {}) {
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

/**
 * dry_run 실행 중 이미 계산한 사본 HWPX 바이트·서식 점검 결과를 항목에 붙인다.
 * read(view='preview'|'check', dry_run_id)가 다시 시뮬레이션하지 않고 바로 쓸 수 있다.
 */
export function attachDryRunArtifacts(service, dryRunId, { appliedBytes = null, formatCheck = null, pages = null, applied = null, applyFailed = null, reuse = undefined, simStop = undefined } = {}) {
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

/** 실제 저장에 성공한 dry_run_id 는 다시 커밋되지 않게 표시한다(중복 제안 방지) */
// [hwpx-cowork] 2026-12-13 pids = 그 저장이 만든 제안 번호(이미 저장한 dry_run 에 patch 를 주면 그 제안을 거두고 고친 op 로 다시 낸다 — service.js agentEdit)
export function markDryRunCommitted(service, dryRunId, pids = []) {
  const store = storeOf(service);
  const e = store.map.get(String(dryRunId ?? ''));
  if (e) { e.committedAt = Date.now(); if (pids.length) e.committedPids = [...new Set([...(e.committedPids || []), ...pids])]; }
}

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);

/** 얕은 병합: 값이 null 인 키는 삭제한다(예: 잘못 넣은 키 제거) */
function mergeObject(base, delta, { paragraphMode = false } = {}) {
  const out = { ...base };
  for (const [k, v] of Object.entries(delta)) {
    if (v === null) delete out[k];
    else out[k] = structuredClone(v);
  }
  // 문단 merge 에서 text 만 바꿨을 때 기존 runs 가 남으면 text/runs 불일치 오류가 나므로 정리(반대도 마찬가지)
  if (paragraphMode) {
    if (Object.hasOwn(delta, 'text') && delta.text !== null && !Object.hasOwn(delta, 'runs')) delete out.runs;
    if (Object.hasOwn(delta, 'runs') && delta.runs !== null && !Object.hasOwn(delta, 'text')) delete out.text;
  }
  return out;
}

const ALLOWED_PATCH_KEYS = new Set([
  'op', 'after_op', 'set', 'merge', 'remove', 'add',
  'paragraph', 'paragraphs', 'after_paragraph',
  'row', 'rows', 'after_row',
]);

/**
 * 저장된 dry_run ops 사본에 patch 배열을 적용한다(원본 ops 는 건드리지 않는다).
 * 같은 patch 호출 안의 모든 인덱스(op·paragraph·row·after_*)는 패치 전(원본) 번호 기준이라
 * 삭제가 섞여 있어도 뒤 번호가 밀리지 않는다.
 * → { ops } | { errors: [{ index, error }] }
 */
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
      fail(pi, `모르는 키: ${badKeys.join(', ')} — 받는 키: op, after_op, set, merge, remove, add, paragraph, paragraphs, after_paragraph, row, rows, after_row`);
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
    const actions = [item.set !== undefined, item.merge !== undefined, item.remove !== undefined, item.add !== undefined].filter(Boolean).length;
    if (actions !== 1) { fail(pi, 'set · merge · remove 가운데 하나를 적습니다'); continue; }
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
    }
  }

  // op 단위 충돌 검사
  for (const oi of opRemoved) {
    if (opReplaced.has(oi) || opMerges.has(oi) || subPatches.has(oi)) {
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
  const out = [];
  if (opAddsAfter.has(-1)) out.push(...opAddsAfter.get(-1));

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
      if (subPatches.has(oi)) {
        const sub = subPatches.get(oi);
        const res = sub.kind === 'para' ? applyParagraphPatches(oi, cur, sub.items) : applyRowPatches(oi, cur, sub.items);
        if (res.errors) errors.push(...res.errors);
        else cur = res.op;
      }
      out.push(cur);
    }
    if (opAddsAfter.has(oi)) out.push(...opAddsAfter.get(oi));
  }
  if (opAddsAfter.has(n)) out.push(...opAddsAfter.get(n));

  if (errors.length) return { errors };
  if (!out.length) return { errors: [{ index: 0, error: 'patch 적용 뒤 남은 op 가 없습니다 — ops 가 1개 이상 남아야 합니다' }] };
  return lost.length ? { ops: out, lost } : { ops: out };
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
      if (Array.isArray(item.add) && item.add.length && item.add.every((r) => Array.isArray(r))) list = item.add;
      else if (Array.isArray(item.add) && item.add.length && item.add.every((c) => typeof c === 'string')) list = [item.add];
      else { fail(pi, 'add 는 문자열 배열(한 행) 또는 그 배열(여러 행)이어야 합니다'); continue; }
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
      if (!Array.isArray(item.set) || !item.set.length || item.set.some((c) => typeof c !== 'string')) {
        const bad = Array.isArray(item.set) ? item.set.findIndex((c) => typeof c !== 'string') : -1;
        fail(pi, `row 의 set 은 문자열 배열(칸 글 목록)이어야 합니다${!Array.isArray(item.set) ? '(배열이 아니다)' : !item.set.length ? '(빈 배열)' : `(set[${bad}] 가 글이 아니다 — 받은 ${JSON.stringify(item.set[bad])?.slice(0, 40)})`}`); continue;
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
