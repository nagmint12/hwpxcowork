// [hwpx-cowork] 2026-12-10 개체 관례(docs/MCP_REDESIGN_2026-11-16.md §39.2 — 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.2).
// 표·그림의 캡션 자리·번호 꼴·배치·정렬·폭·앞뒤 빈 문단·단위 줄·주석 머리 글을 글 관례(engine/agency/profile.js)와 같은 꼴
// (관찰 수 observations · 종류 수 distinct · 값마다 횟수 count · 근거 주소 from)로 센다. 각주·미주·수식·글상자는 수와 꼴만.
// 쓰는 곳: 새 표·그림의 기본값(engine/doc.js _tableModel·_pictureStyle — 다수 꼴 묶음의 대표), 앞뒤 빈 문단·영수증(server/object-defaults.js),
// 기관 서식 학습의 관찰(engine/agency/profile.js object_conventions → manifest · SKILL.md), 문서를 본뜨는 법(server/format-guide.js).
// 원칙(계획 §4): 지시·op 가 값을 주지 않은 항목만 다수를 따르고 몇 개 가운데 몇 개인지 알린다. 다수가 없으면(갈림) 예전 본보기 하나.
import { sectionTextWidth } from './table.js';
import { scanPictures } from './picture.js';
import { captionPlacement, captionIn, captionPlaceText } from './caption-place.js';
import { blanksAfter, blanksBefore, blankParagraph, blankShape } from './agency/spacing.js';
import { forcedPageBreak } from './formatting.js';
import { Section } from './section.js';
import { attr, decodeEntities } from './xmlscan.js';

const ITEMS = 6;
/** 다수로 볼 최소 관찰 수 — 표 하나는 관례가 아니다 */
export const MAJORITY_MIN = 2;
const UNIT = /^\s*[(（[]?\s*단위\s*[:：]/u;
const NOTE_HEAD = /^\s*(※|\*+|주\s*\d*\s*[)）:：]|자료\s*[:：]|출처\s*[:：]|source\s*[:：]|note\s*s?\s*[:：])/iu;

function observe(map, value, from, extra) {
  const prior = map.get(value);
  if (prior) prior.count++;
  else map.set(value, { value, count: 1, from, ...(extra ? { extra } : {}) });
}
function summary(map) {
  let observations = 0;
  for (const row of map.values()) observations += row.count;
  const items = [...map.values()].sort((a, b) => b.count - a.count).slice(0, ITEMS).map(({ extra, ...x }) => x);
  return { observations, distinct: map.size, items };
}

/** 관찰 요약 → 다수 { value, count, of, from, agree } | null — agree = 관찰 MAJORITY_MIN 이상 · 절반 넘게 한 값 */
export function majorityOf(s, { min = MAJORITY_MIN } = {}) {
  const top = s?.items?.[0];
  if (!top) return null;
  return { value: top.value, count: top.count, of: s.observations, from: top.from, agree: s.observations >= min && top.count * 2 > s.observations };
}

const tagAttr = (tag, k) => (new RegExp(`\\s${k}="([^"]*)"`).exec(tag || '') || [])[1];
// 최종본에 보이는 글만: 메모 본문(hp:subList — 메모·글상자 안 문단)과 변경 추적으로 지운 글(hp:deleteBegin~hp:deleteEnd)은 뺀다(검토 6 — 메모 글이 번호 꼴에 섞였다)
const visibleXml = (s) => s.replace(/<hp:subList\b[\s\S]*?<\/hp:subList>/g, '').replace(/<hp:deleteBegin\b[^>]*\/>[\s\S]*?<hp:deleteEnd\b[^>]*\/>/g, '');
const textOfXml = (s) => decodeEntities([...visibleXml(s).matchAll(/<hp:t>([\s\S]*?)<\/hp:t>/g)].map((x) => x[1].replace(/<[^>]*>/g, '')).join(''));
const mm = (hu) => Math.round((Number(hu) * 25.4) / 7200 * 10) / 10;

/** 캡션 자리 꼴: 'none' · 'TOP' · 'BOTTOM' · 'LEFT:TOP' … */
export function placeCode(pl) { return !pl ? 'none' : pl.align ? `${pl.side}:${pl.align}` : pl.side; }
/** 꼴 → 읽는 글: '왼쪽 위' · '위' · '캡션 없음' */
export function placeText(code) {
  if (!code || code === 'none') return '캡션 없음';
  const [side, align] = String(code).split(':');
  return captionPlaceText({ side, ...(align ? { align } : {}) });
}

/**
 * 캡션 문단의 번호 꼴: 자동 번호(numType)면 번호 앞 글 + '#' + 뒤 구두점('[표 #]'·'<표 #>'·'표 #.'), 사람이 적은 번호면 같은 꼴에 '(글)',
 * 번호가 없으면 'none'
 */
function numberForm(sec, capP, numType) {
  if (!capP) return 'none';
  const pxml = sec.xml.slice(capP.start, capP.end);
  const m = new RegExp(`<hp:autoNum\\b[^>]*\\bnumType="${numType}"`).exec(pxml);
  const word = numType === 'TABLE' ? '표' : '그림';
  if (m) {
    const ctrlAt = pxml.lastIndexOf('<hp:ctrl', m.index);
    const before = textOfXml(pxml.slice(0, ctrlAt >= 0 ? ctrlAt : m.index));
    const close = pxml.indexOf('</hp:ctrl>', m.index);
    const after = textOfXml(close >= 0 ? pxml.slice(close) : '');
    const suffix = (/^[\])>〉》】）.:：]*/u.exec(after) || [''])[0];
    return `${before.slice(-12)}#${suffix}`.trim() || '#';
  }
  const text = Section.text(capP, 'final');
  const typed = new RegExp(`^\\s*([\\[<〈(（]?\\s*(?:${word}|Table|Figure|Fig\\.)\\s*)(\\d+(?:[-.]\\d+)?)(\\s*[\\]>〉)）.:：]?)`, 'iu').exec(text);
  return typed ? `${typed[1].trim()}#${typed[3].trim()}(글)` : 'none';
}

/** 문단 모양의 가로 정렬(JUSTIFY·CENTER …) */
function paraAlign(doc, sec, p) {
  const id = attr(sec.xml, sec.tokens[p.openTok], 'paraPrIDRef') ?? '0';
  return (/<hh:align horizontal="(\w+)"/.exec(doc.header.block('paraPr', id) || '') || [])[1] || 'JUSTIFY';
}
function styleName(doc, sec, p) {
  const id = attr(sec.xml, sec.tokens[p.openTok], 'styleIDRef') ?? '0';
  return (tagAttr(doc.header.block('style', id) || '', 'name') || '').slice(0, 80) || null;
}

/** 배치: 글자처럼 'inline', 아니면 글 감싸기 꼴(top_and_bottom·square·behind_text·in_front_of_text) */
function placement(posTag, wrap) {
  if (/\btreatAsChar="(?:1|true)"/.test(posTag || '')) return 'inline';
  return String(wrap || 'TOP_AND_BOTTOM').toLowerCase();
}
/** 가로 정렬: 글자처럼이면 품은 문단 정렬, 아니면 hp:pos 의 horzAlign(기준) */
function alignOf(doc, sec, owner, posTag) {
  if (/\btreatAsChar="(?:1|true)"/.test(posTag || '')) return paraAlign(doc, sec, owner);
  const a = tagAttr(posTag, 'horzAlign') || 'LEFT'; const rel = tagAttr(posTag, 'horzRelTo') || 'COLUMN';
  return `${a}@${rel}`;
}
/** 폭 → 본문 폭 대비 백분율(5% 단위) */
const widthPct = (w, textWidth) => (w > 0 && textWidth > 0 ? Math.round((w / textWidth) * 20) * 5 : null);

/** 구역의 보이는 본문 문단 목록과 자리(구역마다 한 번 — engine/agency/spacing.js paragraphBox 의 본문 그릇과 같다) */
function bodyBoxes(sec) {
  const items = sec.bodyParas.filter((q) => Section.visibleParagraph(q));
  return { items, index: new Map(items.map((q, i) => [q, i])), section: sec.index };
}

/**
 * 그 문단 앞뒤 빈 문단(단위 줄·주석 줄은 건너서 센다) → { before, after, beforeRef, afterRef } — 그릇 처음·끝이면 null,
 * 뒤 빈 문단이 쪽 나눔 문단에서 멈췄으면 뒤도 null(쪽 끝 빈 문단은 관례가 아니다)
 */
function blankAround(doc, boxes, owner, { unitBefore, notesAfter }) {
  const i = boxes.index.get(owner);
  if (i == null) return { before: null, after: null };
  const box = { kind: 'body', section: boxes.section, items: boxes.items, index: i };
  const head = unitBefore && i > 0 ? { ...box, index: i - 1 } : box;
  const tail = notesAfter && i + 1 < box.items.length ? { ...box, index: i + 1 } : box;
  const bb = blanksBefore(doc, head); const ba = blanksAfter(doc, tail);
  const stop = box.items[tail.index + 1 + ba.count];
  const pageEnd = !!stop && forcedPageBreak(doc, stop.ref);
  return {
    before: bb.edge ? null : bb.count, beforeRef: bb.blanks[0]?.ref ?? null,
    after: ba.edge || pageEnd ? null : ba.count, afterRef: ba.blanks[0]?.ref ?? null,
  };
}

function neighbors(boxes, owner) {
  const i = boxes.index.get(owner);
  if (i == null) return { prev: null, next: null };
  return { prev: boxes.items[i - 1] || null, next: boxes.items[i + 1] || null };
}

/** 표의 첫 행(머리행) 바탕색 */
function headerFill(doc, t) {
  const c = t.cells.find((x) => x.row === 0);
  const id = c?.attrs?.get('borderFillIDRef');
  if (!id) return 'none';
  const b = doc.header.block('borderFill', id) || '';
  const face = /<hc:winBrush\b[^>]*\bfaceColor="([^"]+)"/.exec(b)?.[1];
  return face && face.toLowerCase() !== 'none' ? face.toUpperCase() : 'none';
}

const eligible = (t) => !t.hidden && t.cells.length && !t.cells.some((c) => c.row == null || !c.paras.length);
/** 예전 본보기 점수(engine/doc.js _tableModel 과 같다) — 같은 꼴 묶음 안에서 대표를 고를 때 */
export const tableScore = (t) => (t.attrs.get('numberingType') === 'TABLE' ? 8 : 0) + (t.cells.every((c) => c.rowSpan === 1 && c.colSpan === 1) ? 4 : 0)
  + (t.rows >= 4 && t.cols >= 3 ? 2 : 0) + (t.rows >= 2 && t.cols >= 2 ? 1 : 0);

/** 본문 표 하나의 관찰 → 행 */
function tableRow(doc, sec, t, boxes) {
  const owner = t.owner;
  const capP = t.captionParas.find((p) => p.container !== 'hp:fieldBegin' && Section.visibleParagraph(p, 'final')) || null;
  const pl = capP ? captionPlacement(t.captionTag, t.captionSubList?.get('vertAlign')) : null;
  const pos = t.parts['hp:pos'] || '';
  const { prev, next } = neighbors(boxes, owner);
  const unitBefore = !!prev && UNIT.test(Section.text(prev, 'final'));
  const ownText = Section.text(owner, 'final').trim();
  const nextText = next ? Section.text(next, 'final') : '';
  const noteHead = (NOTE_HEAD.exec(ownText) || NOTE_HEAD.exec(nextText) || [])[1];
  const notesAfter = !!next && NOTE_HEAD.test(nextText);
  const sz = t.parts['hp:sz'] || '';
  const w = /\bwidthRelTo="ABSOLUTE"/.test(sz) || !/\bwidthRelTo=/.test(sz) ? Number((/\bwidth="(\d+)"/.exec(sz) || [])[1]) : 0;
  const inMargin = t.parts['hp:inMargin'];
  const blanks = blankAround(doc, boxes, owner, { unitBefore, notesAfter });
  const row = {
    key: t.key, ref: owner.ref, t, sec,
    numbered: !!capP && numberForm(sec, capP, 'TABLE') !== 'none' && !/\(글\)$/.test(numberForm(sec, capP, 'TABLE')),
    caption: placeCode(pl), number_form: numberForm(sec, capP, 'TABLE'), caption_style: capP ? styleName(doc, sec, capP) || '(이름 없음)' : 'none',
    placement: placement(pos, t.attrs.get('textWrap')), align: alignOf(doc, sec, owner, pos), width: widthPct(w, sectionTextWidth(sec)),
    page_break: t.attrs.get('pageBreak') || 'CELL', repeat_header: t.attrs.get('repeatHeader') === '1' ? 'yes' : 'no',
    cell_margin: inMargin ? ['left', 'right', 'top', 'bottom'].map((k) => mm(tagAttr(inMargin, k) || 0)).join('/') + 'mm' : 'none',
    header_fill: headerFill(doc, t),
    unit_line: unitBefore ? 'before' : 'none', notes: noteHead ? noteHead.replace(/\s+/g, '') : 'none',
    blank_before: blanks.before, blank_after: blanks.after, blankBeforeRef: blanks.beforeRef, blankAfterRef: blanks.afterRef,
  };
  row.signature = [row.caption, row.number_form, row.placement, row.align].join(' | ');
  return row;
}

/** 본문 그림 하나의 관찰 → 행 */
function figureRow(doc, sec, pic, boxes) {
  const owner = pic.owner;
  const xml = sec.xml.slice(pic.start, pic.end);
  const cap = pic.cap && Section.visibleParagraph(pic.cap, 'final') ? pic.cap : null;
  const c = cap ? captionIn(xml.slice(pic.head.length)) : null;
  const pos = (/<hp:pos\b[^>]*\/>/.exec(pic.head) || [''])[0];
  const cur = /<hp:curSz width="(\d+)"/.exec(pic.head);
  const blanks = blankAround(doc, boxes, owner, {});
  const form = numberForm(sec, cap, 'PICTURE');
  const row = {
    key: `${owner.ref}#pic`, ref: owner.ref, pic, sec, numbered: form !== 'none' && !/\(글\)$/.test(form),
    caption: placeCode(c?.placement || null), number_form: form, caption_style: cap ? styleName(doc, sec, cap) || '(이름 없음)' : 'none',
    placement: placement(pos, tagAttr(pic.open, 'textWrap')), align: alignOf(doc, sec, owner, pos), width: widthPct(cur ? Number(cur[1]) : 0, sectionTextWidth(sec)),
    blank_before: blanks.before, blank_after: blanks.after, blankBeforeRef: blanks.beforeRef, blankAfterRef: blanks.afterRef,
  };
  row.signature = [row.caption, row.number_form, row.placement, row.align].join(' | ');
  return row;
}

const TABLE_KEYS = ['caption', 'number_form', 'caption_style', 'placement', 'align', 'width', 'page_break', 'repeat_header', 'cell_margin', 'header_fill', 'blank_before', 'blank_after', 'unit_line', 'notes'];
const FIGURE_KEYS = ['caption', 'number_form', 'caption_style', 'placement', 'align', 'width', 'blank_before', 'blank_after'];

/** 행 목록 → 항목별 관찰 요약 + 꼴 묶음(groups) */
function summarize(rows, keys) {
  const out = { count: rows.length };
  for (const k of keys) {
    const m = new Map();
    for (const r of rows) if (r[k] != null) observe(m, typeof r[k] === 'number' ? r[k] : String(r[k]), r.ref);
    out[k] = summary(m);
  }
  const g = new Map();
  for (const r of rows) observe(g, r.signature, r.key);
  out.groups = summary(g);
  return out;
}

/** 표·그림 행 모으기(본문 문단이 품은 것만 — 칸 안 표·그림은 따로 센다) — 문서 판(stamp)마다 한 번 */
const memoKey = (doc) => `${doc.sections.map((s) => s.stamp).join(',')}|${doc.header?.xml?.length ?? 0}`;   // 머리(정렬·스타일 이름)가 바뀌어도 다시 센다

function collect(doc, within = null) {
  const stamp = memoKey(doc);
  if (!within && doc._objectRows?.stamp === stamp) return doc._objectRows.data;
  const tables = []; const figures = []; let nestedTables = 0; let nestedFigures = 0;
  for (const sec of doc.sections) {
    const body = new Set(sec.bodyParas);
    const boxes = bodyBoxes(sec);
    for (const t of doc._tableIndex(sec).tables) {
      if (t.hidden || !t.owner) continue;
      if (within && !within(t.owner.ref)) continue;
      if (!body.has(t.owner) || !Section.visibleParagraph(t.owner)) { nestedTables++; continue; }
      tables.push(tableRow(doc, sec, t, boxes));
    }
    for (const pic of scanPictures(sec)) {
      if (!pic.owner || doc._hiddenPicture?.(pic)) continue;
      if (within && !within(pic.owner.ref)) continue;
      if (!pic.body) { nestedFigures++; continue; }
      figures.push(figureRow(doc, sec, pic, boxes));
    }
  }
  const data = { tables, figures, nestedTables, nestedFigures };
  if (!within) doc._objectRows = { stamp, data };
  return data;
}

/** 자료 표·그림(번호 캡션이 있는 것 — 있으면 그것만, 없으면 모두): 배치용 표(표지·결재란)의 꼴이 새 자료 표의 기본이 되지 않게 */
const dataRows = (rows) => (rows.some((r) => r.numbered) ? rows.filter((r) => r.numbered) : rows);

/**
 * 문서(또는 범위 within(ref))의 개체 관례 — 저장·보기용(행 객체 없이 요약만).
 * → { schema, tables:{count, data_basis, caption…, groups}, figures:{…}, nested:{tables, figures}, footnotes, endnotes, equations, textboxes }
 */
export function objectConventions(doc, { within = null } = {}) {
  const { tables, figures, nestedTables, nestedFigures } = collect(doc, within);
  const dt = dataRows(tables); const df = dataRows(figures);
  const count = (re) => doc.sections.reduce((n, s) => n + (s.xml.match(re) || []).length, 0);
  const eq = count(/<hp:equation\b/g); const eqInline = doc.sections.reduce((n, s) => n + [...s.xml.matchAll(/<hp:equation\b[\s\S]*?<hp:pos\b[^>]*>/g)].filter((m) => /treatAsChar="(?:1|true)"/.test(m[0].slice(m[0].lastIndexOf('<hp:pos')))).length, 0);
  return {
    schema: 1,
    tables: { ...summarize(dt, TABLE_KEYS), all: tables.length, data_basis: dt.length === tables.length ? 'all' : 'numbered' },
    figures: { ...summarize(df, FIGURE_KEYS), all: figures.length, data_basis: df.length === figures.length ? 'all' : 'numbered' },
    nested: { tables: nestedTables, figures: nestedFigures },
    ...(within ? {} : { typical: { table: typicalOf(objectMajority(doc, 'table')), figure: typicalOf(objectMajority(doc, 'figure')) } }),
    footnotes: { count: count(/<hp:footNote\b/g) }, endnotes: { count: count(/<hp:endNote\b/g) },
    equations: { count: eq, inline: eqInline }, textboxes: { count: count(/<hp:drawText\b/g) },
  };
}

/**
 * 새 표·그림의 다수 꼴(문서 판마다 기억) → { kind, of(센 개체 수), group:{signature,count,agree}, rep(대표 행), caption, number_form, placement, align, width,
 * blank_before, blank_after, blankShape:{before, after} } | null(셀 개체가 없다). 꼴 묶음이 다수(MAJORITY_MIN 이상 · 절반 넘게)일 때만 rep 가 있다.
 * 대표 = 그 묶음 안에서 예전 본보기 점수가 가장 높은 것(같으면 문서 앞쪽)
 */
export function objectMajority(doc, kind = 'table') {
  const stamp = memoKey(doc);
  const memo = doc._objectMajority?.stamp === stamp ? doc._objectMajority : (doc._objectMajority = { stamp });
  if (memo[kind] !== undefined) return memo[kind];
  const data = collect(doc);
  const all = kind === 'table' ? data.tables : data.figures;
  const numbered = all.some((r) => r.numbered);
  const rows = dataRows(all).filter((r) => (kind === 'table' ? eligible(r.t) : true));
  if (!rows.length) return (memo[kind] = null);
  const keys = kind === 'table' ? TABLE_KEYS : FIGURE_KEYS;
  const s = summarize(rows, keys);
  const group = majorityOf(s.groups);
  let rep = null;
  if (group?.agree && numbered) {
    const members = rows.filter((r) => r.signature === group.value);
    rep = kind === 'table' ? members.reduce((a, b) => (tableScore(b.t) > tableScore(a.t) ? b : a)) : members[0];
  }
  const out = { kind, of: rows.length, group, groupItems: s.groups.items.slice(0, 3), rep };
  for (const k of keys) if (k !== 'caption_style') out[k] = majorityOf(s[k]);
  // 번호 캡션 개체가 없는 문서(표지·결재란 같은 배치용 표뿐): 캡션 자리·빈 문단·단위 줄·주석 관례만 — 본보기·폭·배치·정렬·번호 꼴은 예전 규칙
  out.basis = numbered ? 'numbered' : 'all';
  if (!numbered) for (const k of ['number_form', 'placement', 'align', 'width', 'page_break', 'repeat_header', 'cell_margin', 'header_fill']) out[k] = null;
  // 빈 문단의 꼴(글자 크기·줄 간격·스타일) — 다수 수와 같은 수를 둔 첫 개체의 빈 문단에서
  const shapeOf = (side) => {
    const m = out[`blank_${side}`];
    if (!m?.agree || !(m.value > 0)) return null;
    const r = rows.find((x) => x[`blank_${side}`] === m.value && x[side === 'before' ? 'blankBeforeRef' : 'blankAfterRef']);
    if (!r) return null;
    try { return blankShape(doc, r[side === 'before' ? 'blankBeforeRef' : 'blankAfterRef']); } catch { return null; }
  };
  out.blankShape = { before: shapeOf('before'), after: shapeOf('after') };
  return (memo[kind] = out);
}

/**
 * 다수 꼴 → 새 개체 기본값(저장·전달용 — 행 객체 없이): { of, count, agree, caption:{side,align?}|null, number_form, placement, align, width_pct, blank_before, blank_after, blank_shape:{before,after} }
 * 항목마다 다수(agree)일 때만 값이 있다. 꼴 묶음이 갈리면 agree:false(그래도 항목별 다수는 싣는다)
 */
export function typicalOf(m) {
  if (!m) return null;
  const v = (x) => (x?.agree ? x.value : null);
  const cap = v(m.caption);
  const [side, align] = cap && cap !== 'none' ? String(cap).split(':') : [];
  return {
    of: m.of, count: m.group?.count ?? 0, agree: !!m.group?.agree, ...(m.group?.agree ? {} : { split: (m.groupItems || []).map((x) => `${x.value} ${x.count}`).join(' · ') }),
    ...(m.basis === 'all' ? { basis: 'all' } : {}),   // 번호 캡션 개체가 없어 본보기·폭·배치를 다수에서 뺐다
    caption: cap == null ? null : cap === 'none' ? 'none' : { side, ...(align ? { align } : {}) },
    number_form: v(m.number_form), placement: v(m.placement), align: v(m.align), width_pct: v(m.width),
    blank_before: v(m.blank_before), blank_after: v(m.blank_after), blank_shape: m.blankShape || { before: null, after: null },
  };
}

/** 다수 대표 표 → engine/doc.js _tableModel 의 본보기 꼴 { sec, t, majority } | null */
export function majorityTableModel(doc) {
  const m = objectMajority(doc, 'table');
  return m?.rep ? { sec: m.rep.sec, t: m.rep.t, majority: m } : null;
}
/** 다수 대표 그림 → { sec, pic, majority } | null(번호 캡션 그림만 본보기가 된다 — _pictureStyle 과 같은 조건) */
export function majorityFigureModel(doc) {
  const m = objectMajority(doc, 'figure');
  return m?.rep && m.rep.numbered ? { sec: m.rep.sec, pic: m.rep.pic, majority: m } : null;
}

/** 빈 문단인가(개체 기본값의 이웃 세기 — engine/agency/spacing.js 와 같은 판정) */
export { blankParagraph };

/** 폭 백분율 → 읽는 글 */
export const widthText = (pct) => (pct == null ? '' : pct >= 100 ? '본문 폭' : `본문 폭의 ${pct}%`);
const PLACEMENT_KO = { inline: '글자처럼', top_and_bottom: '자리 차지', square: '어울림', behind_text: '글 뒤로', in_front_of_text: '글 앞으로' };
export const placementText = (v) => PLACEMENT_KO[v] || v;
const ALIGN_KO = { LEFT: '왼쪽', CENTER: '가운데', RIGHT: '오른쪽', JUSTIFY: '양쪽', DISTRIBUTE: '배분', INSIDE: '안쪽', OUTSIDE: '바깥쪽' };
export const alignText = (v) => { const [a] = String(v || '').split('@'); return ALIGN_KO[a] ? `${ALIGN_KO[a]} 정렬` : ''; };
export const formText = (v) => (!v || v === 'none' ? '번호 없음' : `'${v}'`);

/**
 * 관례 한 줄(SKILL.md·안내·영수증): 개체 관례 요약(objectConventions 의 tables·figures) → "캡션 위 가운데 '<표 #>' · 뒤 빈 문단 1 · 글자처럼 · 본문 폭" | ''(관찰 없음)
 * 다수가 아닌 항목은 뺀다
 */
export function conventionLine(s) {
  if (!s?.count) return '';
  const pick = (k) => { const m = majorityOf(s[k]); return m?.agree ? m.value : null; };
  const cap = pick('caption'); const form = pick('number_form'); const pl = pick('placement'); const al = pick('align');
  const bb = pick('blank_before'); const ba = pick('blank_after'); const w = pick('width');
  return [
    cap != null ? (cap === 'none' ? '캡션 없음' : `캡션 ${placeText(cap)}${form && form !== 'none' ? ` ${formText(form)}` : ''}`) : '',
    bb != null ? `앞 빈 문단 ${bb}` : '', ba != null ? `뒤 빈 문단 ${ba}` : '',
    pl ? placementText(pl) : '', al ? alignText(al) : '', w != null ? widthText(w) : '',
  ].filter(Boolean).join(' · ');
}

const setAttr = (tag, k, v) => (new RegExp(`\\s${k}="[^"]*"`).test(tag) ? tag.replace(new RegExp(`(\\s${k}=")[^"]*"`), `$1${v}"`) : tag.replace(/\s*(\/?)>$/, ` ${k}="${v}"$1>`));

/**
 * 새 본문 표(고른 본보기 like 가 아닐 때)의 폭과 캡션 꼴(engine/doc.js insertTableAfter 가 부른다):
 *  - 캡션 자리: conv.caption({side, align} — 서버가 제안을 만들 때 정한 자리: 기관 서식의 관찰·문서 다수·그때의 본보기)이 있으면 그 자리, 없으면 본보기 꼴(다수 꼴이면 옆 캡션도 그대로 — 사용자 결정 2026-12-10)
 *  - 폭: conv.width_pct(칸이 있으면 — null 이면 다수 폭 없음), 칸이 없으면 지금 다수 꼴의 폭(본문 폭 대비 %, 다수일 때만), 없으면 부르는 쪽이 정한 폭
 *  - 옆 캡션이면 표 + 간격 + 캡션 폭이 본문 폭 안에 들게 표 폭을 줄인다(table_edit caption_position 과 같은 셈 — engine/table-edit.js)
 * → { width, caption }
 */
/**
 * [hwpx-cowork] 2026-12-30 예시에서 본 번호 꼴('<표 -#>'·'[그림 #]'·'표 #.(글)') → 새 캡션에 쓸 수 있는 꼴 | null.
 * 번호 앞에 장 번호('<표 2-#>'·'<표 Ⅱ-#>')가 글로 든 꼴은 그 장에서만 맞으므로 쓰지 않는다
 */
export function usableNumberForm(form) {
  const s = String(form ?? '').replace(/\(글\)$/u, '').trim();
  const m = /^([^#]{1,12})#([\])>〉》】）.:：]{0,3})$/u.exec(s);
  // 낱말(표·그림·Table·Fig.)을 빼고 글자·숫자가 남으면 장을 가리키는 글이다('<표 2-#>'·'<표 가-#>'·'<표 A-#>')
  return m && /표|그림|table|fig/iu.test(m[1]) && !/[\p{L}\p{N}]/u.test(m[1].replace(/표|그림|tables?|figures?|fig/giu, '')) ? s : null;
}
/** 캡션 꼴의 번호 앞뒤 글을 그 번호 꼴로 — 꼴이 없으면 그대로 */
export function captionNumbered(caption, form) {
  const s = caption && usableNumberForm(form);
  if (!s) return caption;
  const [prefix, suffix] = s.split('#');
  return { ...caption, prefix, suffix: `${suffix} ` };
}

/** 캡션 꼴(_captionModel·_pictureStyle 의 caption)을 conv.caption({side, align}) 자리로 — 없으면 그대로 */
export function captionAt(caption, conv) {
  if (conv?.number_form) caption = captionNumbered(caption, conv.number_form);
  if (!conv?.caption?.side || !caption?.open) return caption;
  const side = String(conv.caption.side).toUpperCase();
  const align = side === 'LEFT' || side === 'RIGHT' ? String(conv.caption.align || 'TOP').toUpperCase() : 'TOP';
  return { ...caption, open: setAttr(caption.open, 'side', side), ...(caption.subList != null ? { subList: setAttr(caption.subList, 'vertAlign', align) } : {}) };
}

export function newTableFit(style, { textWidth, width, conv = null, captioned = false }) {
  const caption = captionAt(style.caption, conv);
  // conv 에 width_pct 칸이 있으면(만들 때 정한 값 — null 이면 다수 폭 없음) 그것, 없으면 지금 다수
  const pct = conv && Object.hasOwn(conv, 'width_pct') ? (Number(conv.width_pct) > 0 ? Number(conv.width_pct) : null) : style.majority?.width?.agree ? Number(style.majority.width.value) : null;
  // 좁은 다수 폭(본문 폭의 90% 아래)은 캡션 있는 새 표에만 — 비율은 판정에만 쓰고 값은 대표 표의 실제 폭(같은 비율일 때), 90% 이상이면 예전 규칙(width — 대표 표 폭 또는 본문 폭)
  let w = width;
  if (captioned && pct != null && pct < 90) w = style.width > 0 && widthPct(style.width, textWidth) === pct ? Math.min(style.width, textWidth) : Math.round((textWidth * pct) / 100);
  if (captioned && caption?.open) {
    const pl = captionPlacement(caption.open, tagAttr(caption.subList, 'vertAlign'));
    const om = (k) => Number(tagAttr(style.outMargin, k)) || 0;
    if (pl && (pl.side === 'LEFT' || pl.side === 'RIGHT')) w = Math.max(600, Math.min(w, textWidth - om('left') - om('right') - pl.gap - pl.width));
  }
  return { width: w, caption };
}

/**
 * 새 본문 그림의 옆 캡션 자리(engine/doc.js insertPictureAfter): 그림 + 간격 + 캡션 폭이 본문 폭 안에 들게 비율대로 줄인다(figure_edit 와 같은 셈) → { w, h, side } | null(옆 캡션 아님)
 */
export function sideCaptionFit(captionOpen, { w, h, textWidth, outMargin = '' }) {
  const pl = captionPlacement(captionOpen, null);
  if (!pl || (pl.side !== 'LEFT' && pl.side !== 'RIGHT')) return null;
  const room = textWidth - (Number(tagAttr(outMargin, 'right')) || 0) - pl.gap - pl.width;   // 왼쪽 바깥 여백은 옆 캡션 그림에서 0 으로 둔다(insertPictureAfter)
  if (w <= room || room < 2835) return { w, h, side: pl.side };
  return { w: room, h: Math.max(1, Math.round((h * room) / w)), side: pl.side };
}
