// [hwpx-cowork] 2026-12-13 fill 의 op 항목 주소 도우미(server/fill-ops.js) — 실험 10회(artifacts/agency5-20261213) 오류 뒤 고침:
//  ① carrierShift: 뼈대 HWPX 의 s0/p0 은 구역 정의만 든 빈 문단이고 내용은 s0/p1 부터다. 모델이 내용 첫 문단을 s0/p0 으로 센 주소(e1-cx 's0/p0/n3',
//     e1-cc 's0/p9#t0' — 표는 s0/p10#t0)를 한 문단 뒤로 옮긴다. 근거는 문서에서만 센다: 그 주소가 없고 한 칸 뒤 주소는 있음, find 글이 한 칸 뒤 문단에만 있음.
//     반대 근거(그대로는 있고 한 칸 뒤는 없음·find 가 그 문단에만 있음)가 하나도 없으면 모든 op 를, 섞이면 근거가 있는 op 만 옮긴다.
//  ② stageMarks·stageRemap: fill 의 op 를 나눠 차례대로 반영할 때(앞 덩이가 문단을 늘리고 지운다) 뒤 덩이 op 의 주소를 표지 문단으로 따라가게 한다 —
//     주소는 fill 을 낸 때(원본)의 주소 그대로 받는다(edit 의 ops 와 같다)
import { walkRefs } from './mcp2/nested-refs.js';
import { uniqueName, markParagraphs, readMarks, stripMarks } from '../engine/agency/fill-ops.js';

const FULL = /^s\d+\/p\d+(?:\/n\d+)*$/;
/** 주소 글 → { ends: [본문·중첩 문단 주소(범위면 두 끝)], tail: '#t0' 같은 꼬리 } | null(주소 꼴이 아님) */
function split(ref) {
  const s = String(ref ?? '').trim();
  const parts = s.split('..').map((x) => x.trim());
  if (parts.length > 2) return null;
  const m = /^(s\d+\/p\d+(?:\/n\d+)*)(#.*)?$/.exec(parts[0]); if (!m) return null;
  if (parts.length === 1) return { ends: [m[1]], tail: m[2] || '' };
  let b = parts[1];
  if (/^p\d+$/.test(b)) b = m[1].replace(/\/p\d+(?:\/n\d+)*$/, `/${b}`);
  else if (/^n\d+$/.test(b)) b = m[1].replace(/\/n\d+$/, `/${b}`);
  else if (/^s\d+\/p\d+$/.test(b) && /\/n\d+$/.test(m[1])) return null;
  if (!FULL.test(b)) return null;
  return { ends: [m[1], b], tail: '' };
}
const join = (ends, tail) => (ends.length === 2 ? `${ends[0]}..${ends[1]}` : `${ends[0]}${tail}`);

function resolves(doc, ref, tables) {
  const sp = split(ref); if (!sp) return null;
  for (const e of sp.ends) { try { doc.resolve(e); } catch { return false; } }
  const t = /^#t\d+$/.exec(sp.tail);
  if (t) return tables().some((x) => x.key === `${sp.ends[0]}${sp.tail}`);
  return true;
}
const shiftOne = (ref) => {
  const sp = split(ref); if (!sp) return ref;
  const ends = sp.ends.map((e) => e.replace(/^s0\/p(\d+)/, (m0, n) => `s0/p${Number(n) + 1}`));
  return join(ends, sp.tail);
};
const textOf = (doc, ref) => { try { return doc.text(ref, 'final'); } catch { return null; } };

/** 뼈대의 s0/p0 이 구역 정의만 든 빈 문단인가(글·표·개체 없음, 뒤에 내용 문단이 있음) */
export function hasCarrier(doc) {
  const sec = doc.sections?.[0]; if (!sec || (sec.bodyParas?.length || 0) < 2) return false;
  if (textOf(doc, 's0/p0') !== '') return false;
  try { if (doc.tables().some((t) => t.ref === 's0/p0')) return false; } catch { return false; }
  try { if (typeof doc.ownObjects === 'function' && doc.ownObjects('s0/p0').length) return false; } catch { return false; }
  try { if ((doc.resolve('s0/p0').p.children || []).some((c) => !c.hidden)) return false; } catch { /* 중첩 문단 없음 */ }
  return true;
}

/**
 * ① items = [{k, op}] → 옮긴 op 로 바꾼 새 목록(받은 것은 고치지 않는다). notes 에 옮긴 주소를 적는다
 */
export function carrierShift(doc, items, notes) {
  if (!items?.length || !hasCarrier(doc)) return items;
  let tbl = null; const tables = () => (tbl ??= doc.tables());
  const per = items.map((it) => {
    const refs = []; walkRefs(structuredClone(it.op), (r) => { if (/^s0\/p\d+/.test(String(r).trim())) refs.push(String(r).trim()); return r; });
    let yes = 0; let no = 0;
    for (const r of refs) {
      const a = resolves(doc, r, tables); const b = resolves(doc, shiftOne(r), tables);
      if (a === false && b === true) yes++; else if (a === true && b === false) no++;
    }
    const at = typeof it.op.at === 'string' ? it.op.at.trim() : null; const find = typeof it.op.find === 'string' ? it.op.find : '';
    if (at && find && /^s0\/p\d+(?:\/n\d+)*$/.test(at)) {
      const a = (textOf(doc, at) || '').includes(find); const b = (textOf(doc, shiftOne(at)) || '').includes(find);
      if (!a && b) yes++; else if (a && !b) no++;
    }
    return { refs, yes, no };
  });
  const anyYes = per.some((x) => x.yes > 0); if (!anyYes) return items;
  const all = !per.some((x) => x.no > 0);
  const moved = [];
  const out = items.map((it, i) => {
    const p = per[i];
    if (!p.refs.length || (all ? false : !(p.yes > 0 && p.no === 0))) return it;
    const op = structuredClone(it.op);
    walkRefs(op, (r) => { const s = String(r).trim(); if (!/^s0\/p\d+/.test(s)) return r; const n = shiftOne(s); if (n !== s) moved.push(`fill[${it.k}] ${s} → ${n}`); return n; });
    return { ...it, op };
  });
  if (moved.length) {
    const shown = moved.length > 4 ? `${moved.slice(0, 4).join(' · ')} 외 ${moved.length - 4}곳` : moved.join(' · ');
    notes.push(`fill 의 op 주소 ${moved.length}곳을 한 문단 뒤로 옮겼다(뼈대 HWPX 의 s0/p0 은 구역 정의만 든 빈 문단이고 내용은 s0/p1 부터 — 그 주소가 없거나 찾는 글이 한 문단 뒤에 있었다): ${shown}`);
  }
  return out;
}

/** ② 뒤 덩이 op 들이 가리키는 문단에 표지를 단다 → 표지 정보(stageRemap 에 넘긴다) */
export function stageMarks(doc, items) {
  const name = uniqueName(doc, 'coworkFillStage');
  const ids = new Map();
  for (const it of items) {
    walkRefs(structuredClone(it.op), (r) => { const sp = split(r); if (sp) for (const e of sp.ends) if (!ids.has(e)) ids.set(e, ids.size); return r; });
  }
  markParagraphs(doc, name, [...ids].map(([ref, id]) => ({ ref, id })));
  return { name, ids };
}

/** 앞 덩이를 반영한 뒤: 표지로 뒤 덩이 op 의 주소를 지금 주소로 바꾼 새 목록(표지는 걷는다). 표지가 사라진 주소는 그대로 둔다(그 op 의 오류가 자리를 말한다) */
export function stageRemap(doc, items, marks) {
  const found = readMarks(doc, marks.name); stripMarks(doc, marks.name);
  const now = (ref) => { const id = marks.ids.get(ref); const hit = id == null ? null : found.get(String(id))?.[0]; return hit?.ref || ref; };
  return items.map((it) => {
    const op = structuredClone(it.op);
    walkRefs(op, (r) => { const sp = split(r); if (!sp) return r; const ends = sp.ends.map(now); return ends.every((e, i) => e === sp.ends[i]) ? r : join(ends, sp.tail); });
    return { ...it, op };
  });
}
