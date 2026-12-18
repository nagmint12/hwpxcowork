// 자동 번호는 hp:t의 글자가 아니다. 정확한 find/서식 오프셋은 그대로 두고 읽기 자료에 별도로 싣는다.
// @num은 저장된 값이며 한/글이 다시 계산하는 최종 조판 번호라고 단정하지 않는다.
import { Section } from '../engine/section.js';
import { attrs } from '../engine/xmlscan.js';
import { formattingCatalogReadOnly } from '../engine/formatting.js';
export { automaticNumberReadNote } from './editor-instructions.js';

export function automaticNumberFields(doc, ref, view = 'final') {
  const { sec, p } = doc.resolve(ref);
  const automaticNumbers = [];
  for (const a of p.anchors) {
    if (a.kind !== 'ctrl' || a.inner !== 'hp:autoNum' || !Section.visibleObject(a, view)) continue;
    let format;
    for (let i = a.innerTok + 1; i < sec.tokens.length && sec.tokens[i].start < a.end; i++) {
      const t = sec.tokens[i];
      if (t.name === 'hp:autoNumFormat' && (t.type === 'open' || t.type === 'selfclose')) { format = Object.fromEntries(attrs(sec.xml, t)); break; }
    }
    const offset = Section.visibleChars({ chars: p.chars.slice(0, a.pos) }, view).length;
    automaticNumbers.push({ ...(view === 'final' ? { offset } : {}),
      type: a.innerAttrs.get('numType') ?? null, storedNumber: a.innerAttrs.get('num') ?? null,
      ...(format ? { format } : {}) });
  }
  return automaticNumbers.length ? { automaticNumbers } : {};
}

export function tableAutomaticNumbers(doc, table) {
  if (!table.caption) return table;
  const fields = automaticNumberFields(doc, table.caption.ref);
  return Object.keys(fields).length ? { ...table, caption: { ...table.caption, ...fields } } : table;
}

/**
 * [hwpx-cowork] 2026-12-10 서식 보기(read view='format')의 사실 한 줄: 자동 번호의 글자 모양(numbers — server/service.js _formatIds)이
 * 문단 글의 주된 모양과 다르면 { numberNote }. 운영 문서 mxh3b0yea94bd3 — 캡션 글은 10pt, 번호 run 만 15pt 굵게였는데 runs 에는 글만 있어 AI 가 몰랐다.
 */
export function numberNote(doc, ids) {
  const nums = ids?.numbers; if (!nums?.length || !ids.runs?.length) return {};
  const tally = new Map();
  for (const r of ids.runs) tally.set(String(r.charPrId), (tally.get(String(r.charPrId)) || 0) + (r.end - r.start));
  const main = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0];
  const odd = nums.filter((n) => String(n.charPrId) !== main);
  if (!odd.length) return {};
  let props = new Map();
  try { props = new Map(formattingCatalogReadOnly(doc).charProperties.map((x) => [String(x.id), x.props])); } catch { /* 모양 이름 없이 번호만 */ }
  const look = (id) => { const c = props.get(String(id)); return c ? `${id}: ${c.font ?? ''} ${c.sizePt}pt${c.bold ? ' 굵게' : ''}`.replace(/\s+/g, ' ') : String(id); };
  return { numberNote: `자동 번호의 글자 모양(${odd.map((n) => look(n.charPrId)).join(' · ')})이 글의 주된 모양(${look(main)})과 다르다 — 한/글은 번호를 이 모양으로 그린다. 문단 전체에 주는 format(style·char)은 번호까지 함께 바꾼다` };
}
