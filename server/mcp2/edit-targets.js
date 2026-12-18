// Only final, engine-indexed text paragraphs are replace targets. A picture or table
// identifier selects an object; it is never substituted for its caption paragraph.
import { listFields } from '../../engine/fields.js';
import { tagSafeJson } from '../editor-instructions.js';

const labels = {
  table_caption: '표 캡션', figure_caption: '그림 캡션', cell: '표 셀', footnote: '각주',
  endnote: '미주', textbox: '글상자', header: '머리말', footer: '꼬리말', other: '개체 문단', field: '누름틀',
  chart_caption: '차트 캡션', shape_caption: '도형 캡션',
  table: '표 개체', figure: '그림 개체',
};
export const targetKinds = Object.keys(labels);
// [hwpx-cowork] 2026-12-13 kinds 의 다른 꼴(복수형·table_cell·picture 등 — 실험 e2-cx·e3pdf-cx 의 'table_cell')을 그 종류로. 모르는 이름은 그대로 두어 꼴 오류가 받는 이름 목록을 보인다
const KIND_ALIAS = { table_cell: 'cell', table_cells: 'cell', cells: 'cell', tables: 'table', figures: 'figure', image: 'figure', images: 'figure', picture: 'figure', pictures: 'figure',
  footnotes: 'footnote', endnotes: 'endnote', textboxes: 'textbox', text_box: 'textbox', text_boxes: 'textbox', headers: 'header', footers: 'footer', fields: 'field',
  table_captions: 'table_caption', figure_captions: 'figure_caption', chart_captions: 'chart_caption', shape_captions: 'shape_caption' };
export const kindsAlias = (v) => {
  const list = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(list)) return v;
  return [...new Set(list.map((k) => (typeof k === 'string' ? (KIND_ALIAS[k.trim().toLowerCase()] || k.trim()) : k)))];
};
const containers = { 'hp:footNote': 'footnote', 'hp:endNote': 'endnote', 'hp:rect': 'textbox',
  'hp:header': 'header', 'hp:footer': 'footer' };

export function editTargetIndex(doc, paras, tables, figures) {
  const visible = new Set();
  // paragraphs() omits memo bodies. Their descendants must not reappear as cell or caption addresses.
  for (const p of paras) if (!p.parent || visible.has(p.parent)) visible.add(p.ref);
  const captions = new Map();
  // [hwpx-cowork] 2026-11-27 캡션 자리: table_edit {op:'table', caption_position, caption_align} 과 같은 값(칸 안 표도 그 표 자신의 것)
  for (const t of tables) for (const p of t.caption?.paragraphs || []) captions.set(p.ref, { kind: 'table_caption', object: t.key, ...captionFields(t.caption) });
  for (const f of figures) for (const p of f.caption?.paragraphs || []) captions.set(p.ref, { kind: 'figure_caption', object: `${f.ref}#${f.n}`, ...captionFields(f.caption) });
  const fields = new Map();
  for (const f of listFields(doc)) {
    if (!visible.has(f.ref)) continue;
    const row = { kind: 'field', host: f.ref, text: f.isGuide ? f.guide : f.value };
    if (f.name && f.editable && f.closed !== false) row.fill = { name: f.name, occurrence: f.occurrence };
    else { row.name = f.name; row.readOnly = true; }
    if (!fields.has(f.ref)) fields.set(f.ref, []);
    fields.get(f.ref).push(row);
  }
  const target = p => {
    if (!p.parent || !visible.has(p.ref)) return null;
    const cap = captions.get(p.ref);
    if (cap) return { ...cap, at: p.ref, text: p.text };
    if (p.cell) {
      const { table, row, col } = p.cell;
      const cell = Number.isInteger(row) && row >= 0 && Number.isInteger(col) && col >= 0 ? { table, row, col } : null;
      return { kind: 'cell', at: p.ref, ...(cell ? { cell } : {}), text: p.text };
    }
    return { kind: p.textRole || containers[p.container] || 'other', at: p.ref, text: p.text };
  };
  return { visible, target, fields };
}

/** 캡션 자리 → { caption_position, caption_align? }(캡션이 없으면 {}) */
function captionFields(cap) {
  return cap?.side ? { caption_position: cap.side, ...(cap.align ? { caption_align: cap.align } : {}) } : {};
}

export function targetLine(target) {
  if (target.kind === 'field') return { text: `누름틀 ${target.fill ? 'fill.fields 대상 ' + JSON.stringify(target.fill) : JSON.stringify(target.name) + ' (읽기 전용)'} ${JSON.stringify(target.text)}` };
  return { ref: target.at, text: ` [${target.at}] (${labels[target.kind]}) ${target.text.replace(/\n/g, ' ⏎ ')}` };
}

/** One targeted lookup can discover unknown refs by kind/word, or group known owners, table IDs and picture IDs. */
// [hwpx-cowork] 2026-12-07 caption: 캡션 문단 보기(views.js captionFormatter). 캡션 줄·표/그림 개체 줄에 shown(〔스타일〕·⟪자동 글머리⟫·⟪번호 n⟫·캡션 안 ⟪수식⟫·⟪그림⟫)을
// 더한다 — text 는 고칠 때 쓰는 원래 글 그대로(find 에 넣는 글)
export function editTargetLines(doc, { at: scopes, kinds, find, rangePicker, caption = null }) {
  const paras = doc.paragraphs({ editTargets: true });
  const tables = doc.tables({ captionParagraphs: true, captionPlace: true });
  const figures = doc.figures({ captionParagraphs: true, captionPlace: true });
  const index = editTargetIndex(doc, paras, tables, figures);
  const allowed = new Set(kinds || []);
  const needle = find?.toLowerCase();
  const owners = new Map();
  function addObject(row) {
    if (!index.visible.has(row.host) || (allowed.size && !allowed.has(row.kind))) return;
    if (!owners.has(row.host)) owners.set(row.host, []);
    owners.get(row.host).push(row);
  }
  const shownTitle = (cap) => {
    if (!caption || !cap?.paragraphs) return {};
    const title = cap.paragraphs.map((p) => caption(p).title).join(' ⏎ ');
    return title && title !== cap.text.replace(/\n/g, ' ⏎ ') ? { shown: title } : {};
  };
  for (const t of tables) addObject({ kind: 'table', host: t.ref, object: t.key, text: t.caption?.text || '', ...shownTitle(t.caption),
    rows: t.rows, cols: t.cols, ...captionFields(t.caption), table_edit: { table: t.key } });
  for (const f of figures) {
    const object = `${f.ref}#${f.n}`;
    addObject({ kind: 'figure', host: f.ref, object, text: f.caption?.text || '', ...shownTitle(f.caption), ...captionFields(f.caption), figure: { replace: object } });
  }
  // Normalize covered positions of a merged cell to the same real paragraphs as read/edit.
  // Including their descendants also finds fields, notes and nested tables inside a selected cell.
  const refs = new Set(), objects = new Set(), ranges = [];
  for (const scope of scopes) {
    if (typeof scope === 'string') {
      if (scope.includes('..')) ranges.push(rangePicker(scope));
      else if (scope.includes('#')) objects.add(scope);
      else refs.add(scope);
    }
    const t = tables.find(t => t.key === (typeof scope === 'string' ? scope : scope.table));
    for (const c of t?.cells || []) {
      if (typeof scope !== 'string' && !(scope.row >= c.row && scope.row < c.row + c.rowSpan && scope.col >= c.col && scope.col < c.col + c.colSpan)) continue;
      for (const ref of c.refs) refs.add(ref);
    }
  }
  function matches(row, p) {
    const ref = row.at || row.host;
    if (objects.has(row.object)) return true;
    if (ranges.length && ranges.some(pick => pick(p.section, Number(ref.split('/')[1].slice(1))))) return true;
    return ref.split('/').some((_, i, parts) => refs.has(parts.slice(0, i + 1).join('/')));
  }
  const lines = [];
  for (const p of paras) {
    let target = index.target(p);
    if (target && caption && /_caption$/.test(target.kind)) {
      const line = caption(p).line;
      if (line !== target.text) target = { ...target, shown: line };
    }
    const rows = [...(owners.get(p.ref) || []), ...(index.fields.get(p.ref) || [])];
    if (target) rows.unshift(target);
    for (const row of rows) {
      if (allowed.size && !allowed.has(row.kind)) continue;
      if (scopes.length && !matches(row, p)) continue;
      if (needle && !row.text.toLowerCase().includes(needle) && !(row.shown || '').toLowerCase().includes(needle) && !(row.fill?.name || row.name || '').toLowerCase().includes(needle)) continue;
      lines.push({ ref: row.at, text: tagSafeJson(JSON.stringify(row)) });
    }
  }
  return lines;
}
