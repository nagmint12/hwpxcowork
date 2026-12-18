import { Section } from './section.js';
import { attrs } from './xmlscan.js';

export function* controlChildren(sec, p) {
  for (const a of p.anchors) {
    if (a.name !== 'hp:ctrl' || !a.inner) { yield a; continue; }
    let i = a.innerTok;
    while (i < a.closeTok) {
      const open = sec.tokens[i++];
      if (open.type !== 'open' && open.type !== 'selfclose') continue;
      let depth = open.type === 'open' ? 1 : 0, end = open.end;
      while (depth && i < a.closeTok) {
        const t = sec.tokens[i++];
        if (t.type === 'close') depth--; else if (t.type === 'open') depth++;
        end = t.end;
      }
      yield { ...a, inner: open.name, innerAttrs: open.start === a.innerStart ? a.innerAttrs : attrs(sec.xml, open),
        innerStart: open.start, innerEnd: open.end, elementEnd: end };
    }
  }
}

export function controlRemovalSpans(sec, select) {
  const groups = new Map();
  for (const p of sec.paras) for (const a of controlChildren(sec, p)) if (a.elementEnd != null) {
    if (!groups.has(a.start)) groups.set(a.start, []);
    groups.get(a.start).push(a);
  }
  const spans = [];
  for (const group of groups.values()) {
    const removed = group.filter(select);
    if (removed.length === group.length) spans.push({ start: group[0].start, end: group[0].end });
    else spans.push(...removed.map(a => ({ start: a.innerStart, end: a.elementEnd })));
  }
  const edits = [];
  for (const span of spans.sort((a,b) => a.start - b.start || b.end - a.end))
    if (!edits.length || span.start >= edits.at(-1).end) edits.push(span);
  return edits;
}

const SECTION_SETUP = new Set(['hp:secPr', 'hp:colPr', 'hp:pageNum', 'hp:pageNumCtrl', 'hp:pageHiding', 'hp:newNum', 'hp:header', 'hp:footer']);
const isSetup = a => SECTION_SETUP.has(a.name === 'hp:ctrl' ? a.inner : a.name);

export function detachSectionSetup(xml) {
  const sec = new Section(xml, 0);
  const p = sec.bodyParas[0];
  if (!p) return { xml, hasContent: false };
  const hasContent = !!Section.text(p, 'final').trim() || [...controlChildren(sec, p)].some(a => a.kind === 'ctrl' && !a.del && !isSetup(a));
  const direct = sec.paras.flatMap(p => p.anchors.filter(a => a.name === 'hp:secPr' && a.end != null));
  const spans = [...direct, ...controlRemovalSpans(sec, isSetup)].sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  let cursor = 0;
  for (const { start, end } of spans) {
    if (start < cursor) continue;
    kept.push(xml.slice(cursor, start));
    cursor = end;
  }
  kept.push(xml.slice(cursor));
  return { xml: kept.join(''), hasContent };
}
