import { listCodes } from '../codes.js';
import { formattingCatalogReadOnly, styleHeading } from '../formatting.js';
import { getPageLayout } from '../page-layout.js';
import { anchorTag, Section } from '../section.js';
import { paraMarker } from '../table-edit.js';
import { attr } from '../xmlscan.js';
import { observedDateFormats } from './date-format.js';
import { agencyFieldSlot } from './field-slots.js';

const SAMPLE_LIMIT = 12;
const SECTION_LIMIT = 8;
const BLOCK_LIMIT = 24;
const CONTEXT_REFS = 6;
const NESTED_CONTEXTS = new Map([
  ['hp:header', 'header'], ['hp:footer', 'footer'], ['hp:footNote', 'footnote'], ['hp:endNote', 'endnote'],
]);
const DATE_PATTERNS = [
  ['YYYY. M. D.', /\b\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.(?!\d)/u],
  ['YYYY-MM-DD', /\b\d{4}-\d{1,2}-\d{1,2}\b/u],
  ['YYYY/M/D', /\b\d{4}\/\d{1,2}\/\d{1,2}\b/u],
  ['YYYY년 M월 D일', /\b\d{4}\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일/u],
];
const TYPED_NUMBER = /^(\(?)(\d+|[가-힣A-Za-zⅠ-Ⅻⅰ-ⅻ])([.)])(?=[\t \u3000]|$)/u;
const CONVENTIONS = ['leading_whitespace', 'terminal_punctuation', 'automatic_heading', 'literal_start', 'sentence_endings', 'date_patterns', 'date_formats'];
export const WRITING_INDENT = /^[\t \u3000]*/u;
export const WRITING_PUNCTUATION = /^[.!?。！？…:：;；]?$/u;

export function terminalWritingPunctuation(text) {
  return /([.!?。！？…:：;；])(?:["'”’」』〉》】）)\]}]*)$/u.exec(text.trimEnd())?.[1] ?? '';
}

function observe(map, value, from) {
  const prior = map.get(value);
  if (prior) prior.count++;
  else map.set(value, { value, count: 1, from });
}

function mostUsed(map, limit = SAMPLE_LIMIT) {
  const items = [...map.values()].sort((a, b) => b.count - a.count).slice(0, limit);
  return { distinct: map.size, items };
}

function summarizeObservations(map) {
  let observations = 0;
  for (const row of map.values()) observations += row.count;
  return { observations, ...mostUsed(map, 6) };
}

const conventionCounters = () => Object.fromEntries(CONVENTIONS.map(key => [key, new Map()]));
const conventionSummary = rules => Object.fromEntries(Object.entries(rules).map(([key, value]) => [key, summarizeObservations(value)]));

export function compareAgencyProfiles(examples) {
  const conventions = Object.fromEntries(CONVENTIONS.map(key => {
    const samples = examples.map(({ n, conventions }) => {
      const { observations, distinct, items } = conventions[key] ?? { observations: 0, distinct: 0, items: [] };
      const modeCount = items[0]?.count;
      return { n, observations, modes: items.filter(x => x.count === modeCount), ...(distinct > items.length ? { truncated: true } : {}) };
    });
    const present = samples.filter(x => x.observations);
    let state;
    if (!present.length) state = 'unobserved';
    else if (present.length !== samples.length) state = 'incomplete';
    else if (samples.some(x => x.modes.length !== 1)) state = 'tied_modes';
    else state = new Set(samples.map(x => x.modes[0].value)).size === 1 ? 'same_mode' : 'different_modes';
    return [key, { state, samples }];
  }));
  return { conventions };
}

function paragraphText(p) {
  let text = '';
  let dominant = null;
  let maximum = 0;
  const sizes = new Map();
  for (const c of p.chars) {
    if (c.del) continue;
    text += c.ch;
    const id = String(c.run?.charPr ?? '0');
    if (!c.ch.trim()) continue;
    const count = (sizes.get(id) ?? 0) + 1;
    sizes.set(id, count);
    if (count > maximum) { dominant = id; maximum = count; }
  }
  return { text, dominant };
}

function writingObservations(rules, text, ref, heading) {
  const indent = WRITING_INDENT.exec(text)[0];
  if (indent.length <= 32) observe(rules.leading_whitespace, indent, ref);
  const start = text.trimStart();
  const typed = TYPED_NUMBER.exec(start);
  let literal = paraMarker(text);
  if (typed && (!typed[1] || typed[3] === ')')) {
    const sample = typed[2].replace(/^\d+$/u, '1').replace(/^[가-힣]$/u, '가')
      .replace(/^[A-Z]$/u, 'A').replace(/^[a-z]$/u, 'a').replace(/^[Ⅰ-Ⅻ]$/u, 'Ⅰ').replace(/^[ⅰ-ⅻ]$/u, 'ⅰ');
    literal = typed[1] + sample + typed[3];
  }
  if (heading.type !== 'NONE') observe(rules.automatic_heading, `${heading.type}${heading.level ? `:${heading.level}` : ''}`, ref);
  if (literal !== 'text' && literal !== 'blank') observe(rules.literal_start, literal, ref);
  const tail = text.trimEnd();
  observe(rules.terminal_punctuation, terminalWritingPunctuation(tail), ref);
  const ending = /(?:입니다|습니다|습니까|하였다|했다|한다|된다|이다)(?=[.!?。！？…]?$)/u.exec(tail)?.[0];
  if (ending) observe(rules.sentence_endings, ending, ref);
  for (const [label, pattern] of DATE_PATTERNS) if (pattern.test(text)) observe(rules.date_patterns, label, ref);
  const dateFormats = observedDateFormats(text);
  for (const format of dateFormats) observe(rules.date_formats, format, ref);
  return dateFormats.length > 0;
}

export function analyzeWritingSample(doc, refs, { slotRefs }) {
  const rules = conventionCounters(), seen = new Set(), headings = new Map();
  let paragraphs = 0, excluded_slots = 0, dated_paragraphs = 0;
  for (const ref of refs) {
    const { sec, p } = doc.resolve(ref);
    if (seen.has(p.ref)) continue;
    seen.add(p.ref);
    if (slotRefs.has(p.ref)) { excluded_slots++; continue; }
    let valid = true;
    for (let q = p; q; q = q.parent) if (q.container === 'hp:fieldBegin' || !Section.visibleParagraph(q)) { valid = false; break; }
    if (!valid) continue;
    const { text, dominant } = paragraphText(p);
    if (dominant === null) continue;
    const paraPrId = attr(sec.xml, sec.tokens[p.openTok], 'paraPrIDRef') ?? '0';
    if (!headings.has(paraPrId)) headings.set(paraPrId, styleHeading(doc, { paraPrId }));
    if (writingObservations(rules, text, p.ref, headings.get(paraPrId))) dated_paragraphs++;
    paragraphs++;
  }
  return { at: [...seen], paragraphs, excluded_slots, dated_paragraphs, conventions: conventionSummary(rules) };
}

function sectionSummary({ section, first_ref, paragraphs, paper, headers, footers, master_pages, page_numbers, outline_numbering, visibility, page_part_anchors }) {
  const hidden = attr => ['1', 'true'].includes(visibility[attr]);
  const page_parts = {
    headers: headers.map(h => h.applyPageType ?? 'BOTH'),
    footers: footers.map(f => f.applyPageType ?? 'BOTH'),
    master_pages: master_pages.map(m => ({ type: m.type, page: Number(m.pageNumber || 0), images: m.images.length, ...(m.charts ? { charts: m.charts } : {}) })),
    anchors: page_part_anchors,
    hide_first: { header: hidden('hideFirstHeader'), footer: hidden('hideFirstFooter'), master_page: hidden('hideFirstMasterPage') },
  };
  return { section, from: first_ref, paragraphs, paper, headers: headers.length, footers: footers.length,
    master_pages: master_pages.length, page_numbers: page_numbers.length, outline_numbering, page_parts };
}

function paragraphStyles(doc) {
  const { styles, charProperties, paragraphProperties } = formattingCatalogReadOnly(doc);
  const names = new Map(styles.map(s => [String(s.id), s.name]));
  const chars = new Map(charProperties.map(s => [String(s.id), s.props]));
  const paragraphs = new Map(paragraphProperties.map(s => [String(s.id), s.props]));
  const headings = new Map();
  return (styleId, paraPrId, charPrId) => {
    if (!headings.has(paraPrId)) {
      const { type, level, format, char, image } = styleHeading(doc, { paraPrId });
      headings.set(paraPrId, { type, level, format, char, image });
    }
    const c = chars.get(charPrId);
    const p = paragraphs.get(paraPrId);
    return { name: names.get(styleId)?.slice(0, 80), heading: headings.get(paraPrId),
      ...(c ? { char: { font: c.font?.slice(0, 80), sizePt: c.sizePt, bold: c.bold, italic: c.italic,
        spacingPct: c.spacingPct, ratioPct: c.ratioPct, color: c.color } } : {}),
      ...(p ? { paragraph: { align: p.align, lineSpacing: p.lineSpacing, indentPt: p.indentPt,
        leftMarginPt: p.leftMarginPt, rightMarginPt: p.rightMarginPt } } : {}) };
  };
}

function containsParagraph(ref, scope) {
  const { section, first, last } = scope;
  if (!first) return section === null || ref.startsWith(`s${section}/`);
  const match = /^s(\d+)\/p(\d+)/u.exec(ref);
  if (!match) return false;
  const s = Number(match[1]), p = Number(match[2]);
  return s >= first[0] && s <= last[0] && (s !== first[0] || p >= first[1]) && (s !== last[0] || p <= last[1]);
}

function tableParagraphContexts(tables) {
  const contexts = new Map();
  for (const table of tables) {
    for (const cell of table.cells) for (const ref of cell.refs) contexts.set(ref, 'table_cell');
    for (const paragraph of table.caption?.paragraphs ?? []) contexts.set(paragraph.ref, 'table_caption');
  }
  return contexts;
}

function nestedObservations(groups, context, paragraph, slotRefs) {
  if (!groups.has(context)) groups.set(context, { at: [], paragraphs: 0, dated_paragraphs: 0, excluded_slot_paragraphs: 0, rules: conventionCounters() });
  const group = groups.get(context);
  if (slotRefs?.has(paragraph.ref)) {
    group.excluded_slot_paragraphs++;
    return;
  }
  group.paragraphs++;
  if (group.at.length < CONTEXT_REFS) group.at.push(paragraph.ref);
  if (writingObservations(group.rules, paragraph.text, paragraph.ref, paragraph.heading)) group.dated_paragraphs++;
}

export function analyzeAgencyProfile(doc, scope = {}) {
  const { section = null, first, last, slotRefs } = scope;
  const bounds = { section, first, last };
  const within = ref => containsParagraph(ref, bounds);
  const layout = getPageLayout(doc, { agencyDetails: true }).sections;
  const chosen = first ? doc.sections.slice(first[0], last[0] + 1) : section === null ? doc.sections : [doc.sections[section]];
  const styles = new Map(), objects = new Map(), controls = new Map();
  const tables = doc.tables({ captionParagraphs: true }).filter(t => within(t.ref));
  const tableContexts = tableParagraphContexts(tables);
  const nestedGroups = new Map();
  const rules = conventionCounters();
  const blocks = [];
  const styleAt = paragraphStyles(doc);
  let blockCount = 0, previous = null, bodyText = 0, blankBody = 0, slotBody = 0;
  for (const sec of chosen) {
    const excluded = new Set();
    previous = null;
    for (const p of sec.paras) {
      if (!within(p.ref)) continue;
      if (p.container === 'hp:fieldBegin' || excluded.has(p.parent) || !Section.visibleParagraph(p)) {
        excluded.add(p);
        continue;
      }
      const tags = [...new Set(p.anchors.filter(a => Section.isObject(a) && Section.visibleObject(a)).map(a => {
        const tag = anchorTag(a).replace(/^hp:/u, '');
        observe(objects, tag, p.ref);
        return tag;
      }))];
      const { text, dominant } = paragraphText(p);
      const token = sec.tokens[p.openTok];
      const pp = attr(sec.xml, token, 'paraPrIDRef') ?? '0';
      const st = attr(sec.xml, token, 'styleIDRef') ?? '0';
      const area = p.parent ? p.container || 'nested' : 'body';
      const key = JSON.stringify([area, st, pp, dominant]);
      if (dominant !== null) {
        if (styles.has(key)) styles.get(key).count++;
        else styles.set(key, { from: p.ref, area, count: 1, ...styleAt(st, pp, dominant) });
      }
      if (p.parent) {
        if (dominant !== null || slotRefs?.has(p.ref)) {
          const context = tableContexts.get(p.ref) ?? p.textRole ?? NESTED_CONTEXTS.get(p.container) ?? 'other';
          nestedObservations(nestedGroups, context, { ref: p.ref, text, heading: styles.get(key)?.heading }, slotRefs);
        }
        continue;
      }
      if (slotRefs?.has(p.ref)) slotBody++;
      else if (dominant !== null) {
        bodyText++;
        writingObservations(rules, text, p.ref, styles.get(key).heading);
      } else if (!tags.length && !p.anchors.some(a => a.kind === 'ctrl' && Section.visibleObject(a))) blankBody++;
      const page_break = attr(sec.xml, token, 'pageBreak') === '1';
      if (page_break) observe(controls, 'page_break_before', p.ref);
      const kind = tags.length ? (dominant === null ? 'object' : 'text_and_object') : dominant === null ? 'empty_or_control' : 'text';
      const signature = kind === 'text' ? key : null;
      if (!page_break && signature && previous?.signature === signature) {
        previous.block.to = p.ref;
        previous.block.count++;
        continue;
      }
      const block = { kind, from: p.ref, to: p.ref, count: 1, ...(page_break ? { page_break } : {}), ...(tags.length ? { objects: tags } : {}) };
      if (blocks.length < BLOCK_LIMIT) blocks.push(block);
      previous = { signature, block };
      blockCount++;
    }
  }
  const range = first ? `s${first[0]}/p${first[1]}..s${last[0]}/p${last[1]}` : null;
  const formFields = [];
  let formFieldCount = 0;
  for (const { ref, kind, code, props } of listCodes(doc, range ?? (section === null ? null : `s${section}`))) {
    observe(controls, kind === 'columns' ? 'column_layout' : kind, ref);
    if (props.type !== 'CLICK_HERE') continue;
    formFieldCount++;
    if (formFields.length >= SAMPLE_LIMIT) continue;
    let name = props.name, writable = true, to;
    try {
      const target = agencyFieldSlot(doc, code);
      name = target.field.name;
      if (target.paragraphs.length > 1) to = target.paragraphs.at(-1).ref;
    }
    catch (error) { if (error?.code !== 'BAD_SLOT') throw error; writable = false; }
    formFields.push({ at: code, writable, ...(name ? { name: name.slice(0, 80) } : {}), ...(to ? { to } : {}) });
  }
  const figures = doc.figures().filter(f => within(f.ref));
  const nested_conventions = { count: nestedGroups.size, items: [...nestedGroups].map(([context, { rules, ...group }]) => ({
    context, ...group, conventions: conventionSummary(rules),
  })) };
  return { schema: 1, section, ...(range ? { range } : {}), sections: { count: layout.length,
    items: chosen.slice(0, SECTION_LIMIT).map(sec => sectionSummary(layout[sec.index])) },
  blocks: { count: blockCount, items: blocks }, paragraph_styles: mostUsed(styles), objects: mostUsed(objects), controls: mostUsed(controls),
  form_fields: { count: formFieldCount, items: formFields },
  tables: { count: tables.length, items: tables.slice(0, SAMPLE_LIMIT).map(t => ({
    from: t.key, rows: t.rows, cols: t.cols, merged_cells: t.cells.filter(c => c.rowSpan > 1 || c.colSpan > 1).length,
  })) },
  figures: { count: figures.length, unit: 'HWPUNIT', items: figures.slice(0, SAMPLE_LIMIT).map(f => ({
    from: `${f.ref}#${f.n}`, width: f.width, height: f.height,
  })) },
  nested_conventions, conventions: { body_text_paragraphs: bodyText, blank_body_paragraphs: blankBody, ...(slotBody ? { excluded_slot_paragraphs: slotBody } : {}),
    ...conventionSummary(rules) } };
}
