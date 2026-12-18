// [hwpx-cowork] 2026-12-10 서식 작업 1단계(docs/FORMAT_WORK_PLAN_2026-12-09.md §5.1 — 설계 docs/MCP_REDESIGN_2026-11-16.md §39.1) — 모델이 낸 op 를
// 지금 있는 op 꼴로 푸는 몸통. 공유 파일(server/mcp2/ops.js·service.js)에는 부르는 한 줄만 둔다.
//  · 같은 꼴 선택자 format {at:{same_as, in?}} → 그 문단과 꼴(스타일 + 문단 모양 + 글이 가장 많은 글자 모양 — style_profile 의 꼴 묶음 열쇠)이 같은 문단 주소 목록
import { profileShapeKey } from '../../engine/agency/profile.js';
import { Section } from '../../engine/section.js';

const SCOPE = /^(?:\*|s(\d+)|s(\d+)\/p(\d+)\.\.(?:s(\d+)\/)?p(\d+))$/u;
export const SAME_AS_SCOPE = SCOPE;
const SAMPLE = 6;

/** 범위 글('*' · 's1' · 's0/p3..p9' · 's0/p3..s1/p2') → (구역, 본문 문단 차례) 를 받는 판정 | null(틀린 꼴) */
function scopeTest(scope) {
  if (scope == null || scope === '*') return () => true;
  const m = SCOPE.exec(String(scope));
  if (!m) return null;
  if (m[1] != null) { const s = Number(m[1]); return (si) => si === s; }
  const a = [Number(m[2]), Number(m[3])], b = [Number(m[4] ?? m[2]), Number(m[5])];
  const key = (si, pi) => si * 1e7 + pi;
  return (si, pi) => key(si, pi) >= key(...a) && key(si, pi) <= key(...b);
}

/** 문단 주소 → 그 문단(구역·문단 객체) | null */
function paragraphAt(doc, ref) {
  try { const { sec, p } = doc.resolve(String(ref)); return sec && p ? { sec, p } : null; } catch { return null; }
}

/**
 * 같은 꼴 문단: from 과 꼴 열쇠가 같은 보이는 문단(메모 안 문단은 뺀다 — style_profile 과 같은 셈). scope = in(구역·범위 — 칸·글상자 안 문단은 그 본문 문단의 자리로 본다)
 * → { refs, key } | { error }
 */
export function sameShapeRefs(doc, from, scope) {
  const hit = paragraphAt(doc, from);
  if (!hit) return { error: `same_as 의 문단 ${from} 을 찾지 못했습니다 — read 가 보인 문단 주소('s0/p12' · 칸 안 's0/p3/n2')를 준다` };   // [hwpx-cowork] 2026-12-11 오류 자리: 맞는 꼴
  const key = profileShapeKey(hit.sec, hit.p);
  if (key == null) return { error: `same_as 의 문단 ${from} 에는 글이 없습니다 — 꼴은 글이 든 문단으로 고른다(빈 문단·개체만 든 문단은 꼴이 없다)` };
  const inScope = scopeTest(scope);
  if (!inScope) return { error: `in 은 '*'·'s1'·'s0/p3..p9' 꼴입니다: ${scope}` };
  const refs = [];
  for (const x of shapeIndex(doc).get(key) || []) if (inScope(x.si, x.pi)) refs.push(x.ref);
  return { refs, key };
}

// [hwpx-cowork] 2026-12-10 꼴 열쇠 → 문단 목록을 문서 상태마다 한 번만 만든다(한 호출의 same_as 여럿·format.writing 이 같은 문서를 거듭 훑지 않게 — 검토 2026-12-10).
// 구역 XML 이 하나라도 바뀌면 다시 만든다(같은 문서 객체를 편집한 뒤)
const SHAPES = new WeakMap();
function shapeIndex(doc) {
  const xmls = doc.sections.map((sec) => sec.xml);
  const hit = SHAPES.get(doc);
  if (hit && hit.xmls.length === xmls.length && hit.xmls.every((x, i) => x === xmls[i])) return hit.index;
  const index = new Map();
  for (const sec of doc.sections) {
    const excluded = new Set();
    for (const p of sec.paras) {
      if (p.container === 'hp:fieldBegin' || excluded.has(p.parent) || !Section.visibleParagraph(p)) { excluded.add(p); continue; }
      const m = /^s(\d+)\/p(\d+)/u.exec(p.ref || '');
      if (!m) continue;
      const k = profileShapeKey(sec, p);
      if (k == null) continue;
      if (!index.has(k)) index.set(k, []);
      index.get(k).push({ ref: p.ref, si: Number(m[1]), pi: Number(m[2]) });
    }
  }
  SHAPES.set(doc, { xmls, index });
  return index;
}

/**
 * format 의 at 에 든 {same_as, in?} 를 문단 주소 목록으로 푼다(op 를 고친다). 영수증 notes 에 고른 수, 오류는 errors 에.
 * → 바꾼 op 수
 */
export function expandSameAs(doc, parsed, { errors, notes, fail }) {
  let n = 0;
  for (const x of parsed) {
    if (x.name !== 'format') continue;
    const list = Array.isArray(x.op.at) ? x.op.at : [x.op.at];
    if (!list.some((a) => a && typeof a === 'object' && a.same_as != null)) continue;
    const out = []; let bad = false; const said = [];
    for (const a of list) {
      if (!(a && typeof a === 'object' && a.same_as != null)) { out.push(a); continue; }
      const r = sameShapeRefs(doc, a.same_as, a.in);
      if (r.error) { errors.push(fail(x.index, 'format', r.error)); bad = true; break; }
      // [hwpx-cowork] 2026-12-10 고른 문단이 없으면 op 오류(조용히 아무것도 안 바꾼 영수증이 되지 않게 — 검토 2026-12-10)
      if (!r.refs.length) { errors.push(fail(x.index, 'format', `same_as ${a.same_as}${a.in ? `(in ${a.in})` : ''} 과 꼴이 같은 문단이 없습니다 — in 범위를 넓히거나 at 에 문단 주소를 적는다`)); bad = true; break; }
      out.push(...r.refs);
      const shown = r.refs.slice(0, SAMPLE).join(' · ') + (r.refs.length > SAMPLE ? ' …' : '');
      said.push(`same_as ${a.same_as}${a.in ? `(in ${a.in})` : ''} = 꼴이 같은 문단 ${r.refs.length}개(${shown})`);
    }
    if (bad) continue;
    const uniq = [...new Set(out.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))))].map((s) => (s.startsWith('{') ? JSON.parse(s) : s));
    x.op.at = uniq.length === 1 ? uniq[0] : uniq;
    if (x.op.find != null && uniq.length > 1) { errors.push(fail(x.index, 'format', 'find(글 일부)는 문단 하나에만 줍니다 — same_as 는 문단 전체 서식(find 없이)에 쓴다')); continue; }
    notes.push({ op: x.index, note: `ops[${x.index}] format: ${said.join(' · ')}` });
    n++;
  }
  return n;
}
