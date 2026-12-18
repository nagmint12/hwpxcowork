// [hwpx-cowork] 2026-12-11 skeleton·insert_document 의 fill 에 edit 의 op 를 그대로(사용자 지시 — 'fill 을 유지하되 기존 작업을 모두 적용할 수 있게.
// fill 이라서 다른 방법이 있어서는 안 된다'). fill 항목이 op 이름(op)을 가지면 edit.ops 의 항목과 같은 JSON 이고 주소는 원본(뼈대·예시 HWPX —
// read_skill_resource·read(view='text', id=aid) 가 보인 주소) 기준이다. 엔진은 넣기 전 원본 사본에 그 op 들을 부르기만 하고(options.fillOps —
// 서버가 같은 제안·반영 길 _proposeCore·_orderedApplier 로 반영한다, server/fill-ops.js), 아래를 맡는다:
//  ① 원본에 등록한 자리(agencySlots — 문단 주소·누름틀 주소)는 op 가 문단을 늘리거나 지워도 따라가게 표지로 옮긴다(remapSlots)
//  ② 예시 범위(from~to)는 범위 바로 앞·뒤 문단에 표지를 달아 op 뒤의 새 범위를 찾는다(rangeAfter)
//  ③ fill 이 단 메모: 넣기는 원본 메모를 지운다(engine/doc.js insertDocumentAfter — 검토 의견이지 넣을 글이 아니다) → 메모 자리 문단에 표지를 달고
//     지운 뒤, 넣은 다음 그 문단에 같은 글·작성자로 다시 단다(takeFillMemos → placeFillMemos)
// 표지는 <hp:p> 의 임시 속성이다(prepareSkeleton 의 coworkSkeletonRef 와 같은 길 — 문단을 나누면 앞 반에 남고, 옮기면 함께 옮겨 간다). 끝나면 모두 걷는다.
import { EngineError, quote, someOf } from '../errors.js';
import { applyEdits } from '../doc.js';
import { attr } from '../xmlscan.js';
import { paragraphCodeList, resolveCode } from '../codes.js';

/** fill 항목이 edit 의 op 인가(op 이름이 있다 — 글 바꾸기 {find, with} 꼴은 op 가 없다) */
export const isFillOp = (x) => !!x && typeof x === 'object' && typeof x.op === 'string';
/** fill 목록의 op 항목들 → [{ k(fill 의 원래 차례), op }] */
export const fillOpItems = (fill) => (Array.isArray(fill) ? fill : []).flatMap((x, k) => (isFillOp(x) ? [{ k, op: x }] : []));

export const uniqueName = (doc, base) => { let n = base; while (doc.sections.some((s) => s.xml.includes(n))) n += '_'; return n; };
/** 문단들의 <hp:p> 에 표지 속성 name="id …" 를 단다(같은 문단의 여러 id 는 빈칸으로) */
export function markParagraphs(doc, name, targets) {
  const bySec = new Map();
  for (const { ref, id } of targets) {
    let hit; try { hit = doc.resolve(ref); } catch { continue; }
    const { sec, p } = hit; const pos = sec.tokens[p.openTok]?.attrStart;
    if (pos == null) continue;
    if (!bySec.has(sec)) bySec.set(sec, new Map());
    const m = bySec.get(sec); m.set(pos, [...(m.get(pos) || []), id]);
  }
  for (const [sec, m] of bySec) sec.load(applyEdits(sec.xml, [...m].map(([pos, ids]) => ({ pos, insert: ` ${name}="${ids.join(' ')}"` }))));
}
/** 표지 → { id → [{ si, ref, body, start }] } (문서 차례) */
export function readMarks(doc, name) {
  const out = new Map();
  for (const [si, sec] of doc.sections.entries()) {
    if (!sec.xml.includes(` ${name}="`)) continue;
    for (const p of sec.paras) {
      const v = attr(sec.xml, sec.tokens[p.openTok], name);
      if (v == null) continue;
      for (const id of String(v).split(' ').filter(Boolean)) {
        if (!out.has(id)) out.set(id, []);
        out.get(id).push({ si, ref: p.ref, body: p.parent ? null : p.body, start: p.start });
      }
    }
  }
  return out;
}
export function stripMarks(doc, name) {
  const re = new RegExp(` ${name}="[^"]*"`, 'gu');
  for (const sec of doc.sections) if (sec.xml.includes(` ${name}="`)) sec.load(sec.xml.replace(re, ''));
}

/** 등록한 자리(doc.agencySlots — refs: 문단 주소 → 이름, fields: 누름틀 주소 → 이름)를 fn(문단을 늘리고 지우는 op) 뒤의 주소로 옮긴다 */
function remapSlots(doc, fn) {
  const slots = doc.agencySlots;
  const refs = slots?.refs?.size ? [...slots.refs] : []; const fields = slots?.fields?.size ? [...slots.fields] : [];
  if (!refs.length && !fields.length) return fn();
  const name = uniqueName(doc, 'coworkFillSlot');
  const targets = []; const fieldIds = [];
  refs.forEach(([ref], i) => targets.push({ ref, id: i }));
  fields.forEach(([at], j) => {
    try { const { p, entry } = resolveCode(doc, at); fieldIds[j] = entry.fieldId; targets.push({ ref: p.ref, id: refs.length + j }); } catch { /* 이미 없는 자리 — 옮기지 않는다 */ }
  });
  markParagraphs(doc, name, targets);
  try { return fn(); } finally {
    const found = readMarks(doc, name); stripMarks(doc, name);
    const nrefs = new Map(); const nfields = new Map();
    refs.forEach(([, slot], i) => { const at = found.get(String(i))?.[0]?.ref; if (at) nrefs.set(at, slot); });
    fields.forEach(([, slot], j) => {
      const at = found.get(String(refs.length + j))?.[0]?.ref; if (!at || fieldIds[j] == null) return;
      const { sec, p } = doc.resolve(at);
      const k = paragraphCodeList(doc, sec, p).findIndex((x) => x.fieldId === fieldIds[j]);
      if (k >= 0) nfields.set(`${at}#c${k}`, slot);
    });
    doc.agencySlots = { ...slots, refs: nrefs, fields: nfields };
  }
}

const bodyAt = (ref) => { const m = /^s(\d+)\/p(\d+)$/.exec(String(ref ?? '')); return m ? [Number(m[1]), Number(m[2])] : null; };

/**
 * fill 의 op 항목을 원본 사본 doc 에 반영한다 → { memos: Set(메모 id), count, labels, from?, to? }
 * items = fillOpItems(op.fill), fillOps = 서버가 준 반영 함수(doc, items, info) → { memos, labels }(없는 길 — 쪽 수 어림 작업자 등 — 은 FILL_OPS)
 * range = { from, to }(insert_document 의 예시 범위 — 원본 주소): op 뒤의 새 범위를 돌려준다(범위 바로 앞·뒤 문단의 표지로 찾는다)
 */
export function runFillOps(doc, items, fillOps, { range = null, what = 'fill' } = {}) {
  if (!items?.length) return null;
  if (typeof fillOps !== 'function') {
    const first = items[0];
    throw new EngineError('FILL_OPS', `fill[${first.k}] ${first.op.op}: fill 의 op 항목은 서버의 제안·반영 길에서 원본 사본에 반영된다 — 이 조판 길(${what})에는 그 길이 없다(글 바꾸기 {find, with} 항목만 된다)`);
  }
  const sections = doc.sections.length;
  let edge = null; let from = null; let to = null;
  if (range) {
    from = bodyAt(range.from); to = bodyAt(range.to);
    if (!from || !to) throw new EngineError('RANGE', `예시 범위 주소가 본문 문단 꼴('s0/p3')이 아닙니다: ${range.from}..${range.to}`);
    const fs = doc.sections[from[0]]; const ts = doc.sections[to[0]];
    if (!fs?.bodyParas[from[1]] || !ts?.bodyParas[to[1]]) throw new EngineError('RANGE', `예시 범위가 원본 본문 밖입니다: ${range.from}..${range.to}`);
    edge = uniqueName(doc, 'coworkFillEdge');
    const marks = [];
    if (from[1] > 0) marks.push({ ref: `s${from[0]}/p${from[1] - 1}`, id: 1 });
    if (to[1] + 1 < ts.bodyParas.length) marks.push({ ref: `s${to[0]}/p${to[1] + 1}`, id: 2 });
    markParagraphs(doc, edge, marks);
    edge = { name: edge, before: from[1] > 0, after: to[1] + 1 < ts.bodyParas.length };
  }
  let out;
  try { out = remapSlots(doc, () => fillOps(doc, items, { what })) || {}; }
  finally { if (edge) { edge.found = readMarks(doc, edge.name); stripMarks(doc, edge.name); } }
  if (doc.sections.length !== sections) throw new EngineError('FILL_OPS', `fill 의 op 가 원본의 구역 수를 바꿨습니다(${sections} → ${doc.sections.length}) — 구역 나누기·합치기는 넣은 뒤 edit 의 op 로`);
  const res = { memos: out.memos instanceof Set ? out.memos : new Set(out.memos || []), count: items.length, labels: out.labels || [], notes: Array.isArray(out.notes) ? out.notes : [] };
  if (range) {
    // 새 범위: 앞 표지 문단 다음 ~ 뒤 표지 문단 앞(표지가 없으면 구역 처음·끝). 표지 문단이 지워졌으면 범위를 알 수 없다
    const pick = (id) => (edge.found.get(String(id)) || []).filter((x) => x.body != null);
    const b = pick(1); const e = pick(2);
    if ((edge.before && b.length !== 1) || (edge.after && e.length !== 1)) throw new EngineError('FILL_OPS', `fill 의 op 가 예시 범위(${range.from}~${range.to}) 바로 ${edge.before && b.length !== 1 ? '앞' : '뒤'} 문단을 지우거나 둘로 만들어 넣을 범위를 정할 수 없습니다 — fill 의 op 는 범위 안 문단만 고친다`);
    const nf = edge.before ? b[0].body + 1 : 0;
    const nt = edge.after ? e[0].body - 1 : doc.sections[to[0]].bodyParas.length - 1;
    if (b[0] && b[0].si !== from[0]) throw new EngineError('FILL_OPS', 'fill 의 op 가 예시 범위의 구역을 바꿨습니다');
    if (from[0] === to[0] && nt < nf) throw new EngineError('FILL_OPS', `fill 의 op 가 예시 범위(${range.from}~${range.to})의 문단을 모두 지웠습니다 — 넣을 문단이 없다`);
    res.from = `s${from[0]}/p${nf}`; res.to = `s${to[0]}/p${nt}`;
  }
  return res;
}

/**
 * 넣기 전: fill 이 단 메모(ids)를 표지로 바꾼다 → 기록 [{ n, ref, text, author, anchor, occ }] — 넣기(insertDocumentAfter)가 원본 메모를 지우므로
 * 그 자리 문단에 표지를 달고 메모를 지운다. 넣은 뒤 placeFillMemos 가 같은 글로 다시 단다
 */
export function takeFillMemos(doc, ids, list = []) {
  if (!ids?.size) return list;
  const memos = doc.memos().filter((m) => ids.has(m.id) && !m.hidden);
  if (!memos.length) return list;
  const name = 'coworkFillMemo';
  const marks = [];
  for (const m of memos) {
    const n = list.length + 1;
    let occ = null;
    if (m.anchorText) for (let k = 1; k <= 200; k++) { const r = doc.find(m.ref, m.anchorText, k); if (!r) break; if (r.start === m.start) { occ = k; break; } }
    list.push({ n, id: m.id, text: m.text, author: m.author, anchor: m.anchorText || null, occ });
    marks.push({ ref: m.ref, id: n });
  }
  markParagraphs(doc, name, marks);
  for (const m of memos) doc.deleteMemo(m.id);
  return list;
}

/** 넣은 뒤: 표지 문단에 메모를 다시 단다(문서 뒤쪽 문단부터 — 메모 글 문단이 같은 본문 문단의 뒤 중첩 주소만 민다) → 단 메모 수 */
export function placeFillMemos(doc, list, { author = null } = {}) {
  const name = 'coworkFillMemo';
  if (!doc.sections.some((s) => s.xml.includes(` ${name}="`))) return 0;
  const found = readMarks(doc, name); stripMarks(doc, name);
  const byN = new Map((list || []).map((x) => [String(x.n), x]));
  const todo = [...found].flatMap(([n, at]) => (byN.has(n) && at[0] ? [{ ...byN.get(n), ...at[0] }] : []))
    .sort((a, b) => b.si - a.si || b.start - a.start);
  let placed = 0;
  for (const m of todo) {
    let start; let end;
    if (m.anchor) { const r = doc.find(m.ref, m.anchor, m.occ || 1); if (r) { start = r.start; end = r.end; } }
    try { doc.addMemo(m.ref, { start, end, author: m.author || author || 'AI', text: m.text }); placed += 1; }
    catch (e) { throw new EngineError(e?.code || 'FILL_OPS', `fill 의 메모(${quote(m.text, 30)})를 넣은 문단 ${m.ref} 에 달지 못했습니다: ${e?.message || e}`); }
  }
  return placed;
}

/** 넣기 영수증의 fill 줄(엔진 라벨) */
export const fillOpsLabel = (res) => (res?.count ? `fill 의 op ${res.count}개를 원본 사본에 반영${res.labels?.length ? `(${someOf(res.labels, 4)})` : ''}` : null);
