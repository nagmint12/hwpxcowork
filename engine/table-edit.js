// [hwpx-cowork] 있는 표(hp:tbl) 고치기 — 한/글 표 명령을 서버가 XML 로 그대로 한다(2026-10-30).
//   줄·칸 지우기(delete_rows·delete_cols), 줄·칸 넣기(insert_rows·insert_cols), 셀 합치기·나누기(merge·unmerge),
//   테두리(border)·배경(fill), 칸 너비(col_widths)·줄 높이(row_height), 셀 세로 정렬(cell_align), 표 속성(table).
// 한/글 2022 는 이런 표 구조·모양 바꾸기를 변경 추적하지 않는다(줄·칸·합치기·너비·선·채우기 — 실측 scratchpad/track_hangul) — 여기서도 바로 고치고
// 되돌리기는 고치기 전 표 XML 로 한다(서비스 _undoCore). 칸 주소(row·col)는 0부터, doc.tables() 의 cells.row·col 과 같다.
// 셀 XML 은 원문을 살리고 바뀐 것(셀 주소·합침·크기·테두리 번호·세로 정렬)만 고친다. 합친 칸의 글은 차례대로 한 칸에 모은다(빈 칸은 뺀다).
// 2026-11-19: 칸 안 문단을 넣고·지우고·통째로 다시 쓰는 cell_paragraphs(CELL_OPS — 새 MCP 연결이 안에서 쓰는 op, 아래 '칸 문단 다시 짜기').
import { createHash } from 'node:crypto';
import { scan, attrs, attr, escapeAttr, escapeText, escapeTextTabs, hpInlineXml, decodeEntities } from './xmlscan.js';
import { EngineError, quote, someOf, withWhere } from './errors.js';
import { CAPTION_SIDES, CAPTION_ALIGNS, captionIn, captionPlaceText, isSideCaption, fitCaptionLastWidth } from './caption-place.js';

import { cellParagraphs as cellTextParas } from './table.js';   // [hwpx-cowork] 2026-12-21 칸 글의 뜻 한 곳(blankCell — '\n' = 칸 안 문단, 줄 구분자 = 문단 안 줄바꿈)

/** 표 XML 지문(되돌리기 전에 그새 바뀌지 않았는지 본다) */
export const tableHash = (xml) => createHash('sha256').update(String(xml)).digest('hex');

const MM = 7200 / 25.4;
const fail = (code, message) => { throw new EngineError(code, message); };
// [hwpx-cowork] 2026-12-11 오류 자리: 받은 값을 짧게(JSON — 글은 「…」)
const got = (v) => (typeof v === 'string' ? quote(v) : v === undefined ? '없음' : typeof v === 'number' || typeof v === 'boolean' || v === null ? String(v) : quote(JSON.stringify(v), 60));
// 한/글 선 굵기 목록(표/셀 속성 — 테두리) — 다른 값은 가장 가까운 것으로
const WIDTHS = ['0.1', '0.12', '0.15', '0.2', '0.25', '0.3', '0.4', '0.5', '0.6', '0.7', '1.0', '1.5', '2.0', '3.0', '4.0', '5.0'];
export const LINE_TYPES = ['NONE', 'SOLID', 'DASH', 'DOT', 'DASH_DOT', 'DASH_DOT_DOT', 'LONG_DASH', 'CIRCLE', 'DOUBLE_SLIM', 'SLIM_THICK', 'THICK_SLIM', 'SLIM_THICK_SLIM'];
export const TABLE_OPS = ['delete_rows', 'delete_cols', 'insert_rows', 'insert_cols', 'merge', 'unmerge', 'border', 'fill', 'col_widths', 'row_height', 'cell_align', 'table'];
// [hwpx-cowork] 2026-11-19 칸 문단 다시 짜기(cell_paragraphs — 아래 rebuildCell). 새 MCP 연결(server/mcp2/ops.js)이 칸 통째로 다시 쓰기·칸 안 문단 넣기·지우기를
// 이 op 로 푼다. 도구가 받는 표 고치기 목록(TABLE_OPS — server/table-schema.js TableOpSchema 의 op 이름)에는 싣지 않는다(예전 연결의 도구 꼴은 그대로).
export const CELL_OPS = ['cell_paragraphs'];
export const CELL_PARAGRAPHS_MAX = 500;
// [hwpx-cowork] 2026-12-03 표 꼴(look — engine/agency/table-look.js): 칸마다 네 변·배경(단색·그러데이션)·세로 정렬을 한 번에 입히는 안쪽 op.
// 도구 꼴(TABLE_OPS)에는 싣지 않는다 — 새 표를 만들 때 서버가 꼴에서 푼다
// [hwpx-cowork] 2026-12-04 table_box = 표 자체의 안 여백(hp:inMargin)·바깥 여백(hp:outMargin)·테두리(표 borderFillIDRef) — 표 꼴의 table_box(예시 표 그대로)
export const LOOK_OPS = ['cell_looks', 'table_box'];
export const GRADIENT_TYPES = ['LINEAR', 'RADIAL', 'CONICAL', 'SQUARE'];
export const BORDER_SIDES = ['all', 'outer', 'inner', 'top', 'bottom', 'left', 'right', 'inner_h', 'inner_v'];
const SIDES = ['left', 'right', 'top', 'bottom'];

const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const isInt = (v) => Number.isSafeInteger(v) && v >= 0;
const setAttr = (tag, k, v) => {
  const re = new RegExp(`(\\s${k}=)"[^"]*"`);
  return re.test(tag) ? tag.replace(re, `$1"${escapeAttr(String(v))}"`) : tag.replace(/\s*(\/?)>$/, ` ${k}="${escapeAttr(String(v))}"$1>`);
};
const getAttr = (tag, k) => (new RegExp(`\\s${k}="([^"]*)"`).exec(tag) || [])[1];

/** 표 XML(<hp:tbl>…</hp:tbl>) → 모형 { open, head, tail, rows, cols, cells: [{ open, kids: [{name, xml}], row, col, rowSpan, colSpan, width, height }] } */
export function parseTable(xml) {
  const toks = scan(xml);
  const root = toks.find((t) => t.type === 'open' && t.name === 'hp:tbl');
  if (!root || root.start !== 0) fail('TABLE_XML', '표 XML 이 아닙니다');
  const model = { open: xml.slice(0, root.end), head: '', tail: '', cells: [], trCount: 0 };
  let depth = 0; let headEnd = null; let lastTrEnd = null; let tr = null; let tc = null; let kid = null;
  for (const t of toks) {
    if (t === root) { depth = 1; continue; }
    if (t.type === 'open') depth++;
    const d = t.type === 'selfclose' ? depth : depth - 1;   // 이 토큰의 깊이(표 바로 아래 = 1)
    if (d === 1 && t.name === 'hp:tr' && t.type !== 'close') {
      if (headEnd == null) headEnd = t.start;
      tr = { start: t.start }; model.trCount++;
      if (t.type === 'selfclose') { lastTrEnd = t.end; tr = null; }
    } else if (d === 1 && t.name === 'hp:tr' && t.type === 'close') { lastTrEnd = t.end; tr = null; }
    else if (d === 2 && tr && t.name === 'hp:tc' && t.type === 'open') tc = { open: xml.slice(t.start, t.end), kids: [], start: t.start };
    else if (d === 2 && tc && t.name === 'hp:tc' && t.type === 'close') {
      const c = tc; tc = null;
      const kidAttrs = (name) => { const k = c.kids.find((x) => x.name === name); return k ? attrs(k.xml, scan(k.xml)[0]) : new Map(); };
      const a = kidAttrs('hp:cellAddr'); const s = kidAttrs('hp:cellSpan'); const z = kidAttrs('hp:cellSz');
      Object.assign(c, { row: int(a.get('rowAddr')), col: int(a.get('colAddr')), rowSpan: Math.max(1, int(s.get('rowSpan'), 1)), colSpan: Math.max(1, int(s.get('colSpan'), 1)), width: int(z.get('width')), height: int(z.get('height')) });
      delete c.start; model.cells.push(c);
    } else if (d === 3 && tc && t.type !== 'close') {
      if (t.type === 'selfclose') tc.kids.push({ name: t.name, xml: xml.slice(t.start, t.end) });
      else kid = { name: t.name, start: t.start, depth };
    } else if (kid && t.type === 'close' && depth === kid.depth && t.name === kid.name) {
      tc.kids.push({ name: kid.name, xml: xml.slice(kid.start, t.end) }); kid = null;
    }
    if (t.type === 'close') depth--;
  }
  if (headEnd == null) fail('TABLE_XML', '표에 줄(hp:tr)이 없습니다');
  model.head = xml.slice(root.end, headEnd);
  model.tail = xml.slice(lastTrEnd);
  const ta = attrs(xml, root);
  model.rows = Math.max(int(ta.get('rowCnt')), ...model.cells.map((c) => c.row + c.rowSpan));
  model.cols = Math.max(int(ta.get('colCnt')), ...model.cells.map((c) => c.col + c.colSpan));
  return model;
}

/** 칸 길이(열 너비·줄 높이): 하나짜리 칸에서, 합친 칸만 덮는 자리는 합친 칸에서 남은 몫을 나눠 */
function lengths(cells, n, pos, span, size) {
  const out = new Array(n).fill(null);
  const sorted = [...cells].sort((a, b) => a[span] - b[span]);
  for (let round = 0; round < 3; round++) {
    for (const c of sorted) {
      const idx = []; for (let i = c[pos]; i < c[pos] + c[span] && i < n; i++) idx.push(i);
      const unknown = idx.filter((i) => out[i] == null);
      if (!unknown.length) continue;
      if (c[span] === 1) { out[idx[0]] = c[size]; continue; }
      if (round === 0 && unknown.length > 1) continue;
      const rest = c[size] - idx.filter((i) => out[i] != null).reduce((s, i) => s + out[i], 0);
      for (const i of unknown) out[i] = Math.max(1, Math.round(rest / unknown.length));
    }
  }
  const known = out.filter((v) => v != null);
  const avg = known.length ? Math.round(known.reduce((s, v) => s + v, 0) / known.length) : 1000;
  return out.map((v) => (v == null ? avg : v));
}

/** [hwpx-cowork] 2026-12-03 표 XML → { rows, cols, colW, rowH(HWPUNIT), cells(모형 칸 — open·kids·row·col·span) }(표 꼴 뽑기 — table-look.js) */
export function tableGeometry(xml) {
  const m = parseTable(xml);
  return { rows: m.rows, cols: m.cols, colW: lengths(m.cells, m.cols, 'col', 'colSpan', 'width'), rowH: lengths(m.cells, m.rows, 'row', 'rowSpan', 'height'), cells: m.cells,
    vertAlign: (c) => getAttr(subListOpen(c), 'vertAlign') || 'TOP', borderFillOf: (c) => borderFillOf(c), open: m.open, head: m.head };
}

/** 칸 → 덮는 자리 격자 grid[r][c] = 셀 */
function gridOf(m) {
  const g = Array.from({ length: m.rows }, () => new Array(m.cols).fill(null));
  for (const c of m.cells) for (let r = c.row; r < c.row + c.rowSpan && r < m.rows; r++) for (let k = c.col; k < c.col + c.colSpan && k < m.cols; k++) g[r][k] = c;
  return g;
}

const kid = (c, name) => c.kids.find((x) => x.name === name) || null;
const borderFillOf = (c) => getAttr(c.open, 'borderFillIDRef') || '1';
const subListOpen = (c) => { const s = kid(c, 'hp:subList'); return s ? (/^<hp:subList\b[^>]*>/.exec(s.xml) || [''])[0] : ''; };
const subListInner = (c) => { const s = kid(c, 'hp:subList'); if (!s) return ''; const o = subListOpen(c); return s.xml.slice(o.length, s.xml.length - '</hp:subList>'.length); };
const setSubListInner = (c, inner) => { const s = kid(c, 'hp:subList'); if (s) s.xml = `${subListOpen(c)}${inner}</hp:subList>`; };
/** 칸에 글·개체가 있는가(빈 칸은 합칠 때 뺀다) */
const cellHasContent = (c) => { const x = subListInner(c); return /<hp:t>[^<]*\S/.test(x) || /<hp:t\b[^>]*>[^<]*\S/.test(x) || /<hp:(tbl|pic|rect|ellipse|line|polygon|curve|arc|container|equation|ole|chart|ctrl)\b/.test(x); };

/** 같은 모양의 빈 칸(스타일 = 본보기 칸 첫 문단의 문단·글자 모양) */
function blankCell(model, src, row, col, rowSpan = 1, colSpan = 1, text = '') {
  const inner = subListInner(src);
  const p = /<hp:p\b[^>]*>/.exec(inner);
  const run = /<hp:run\b[^>]*\bcharPrIDRef="(\d+)"/.exec(inner);
  const pOpen = p ? setAttr(setAttr(setAttr(setAttr(p[0], 'id', '0'), 'pageBreak', '0'), 'columnBreak', '0'), 'merged', '0') : '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">';
  // [hwpx-cowork] 넣는 줄·칸의 글(values — 합계 줄처럼 새 줄과 그 칸 글을 한 번에): 옆 칸의 문단·글자 모양 그대로
  // [hwpx-cowork] 2026-12-21 칸 글의 '\n'(과 문단 구분자) = 칸 안 문단 나눔(문단마다 옆 칸의 같은 모양), 줄 구분자 = 문단 안 줄바꿈(hp:lineBreak — hpInlineXml).
  // 새 표 칸 글과 같은 뜻(engine/table.js cellParagraphs — 12-20 까지는 줄바꿈을 빈칸으로 접었다: 그때 저장된 제안은 서버가 옮긴다 server/service.js _migrateCellBreaks)
  const charPr = run ? run[1] : '0';
  const para = cellTextParas(text)
    .map((t) => `${pOpen}<hp:run charPrIDRef="${charPr}"${t ? `><hp:t>${hpInlineXml(t)}</hp:t></hp:run>` : '/>'}</hp:p>`).join('');
  const kids = src.kids.filter((k) => k.name !== 'hp:subList').map((k) => ({ ...k }));
  const sub = kid(src, 'hp:subList');
  const subXml = sub ? `${subListOpen(src)}${para}</hp:subList>` : `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para}</hp:subList>`;
  return { open: src.open, kids: [{ name: 'hp:subList', xml: subXml }, ...kids], row, col, rowSpan, colSpan, width: 0, height: 0 };
}

// ───────── 칸 문단 다시 짜기(cell_paragraphs — 2026-11-19, docs/MCP_REDESIGN_2026-11-16.md §17) ─────────
// 회의록 서식처럼 내용이 표 칸 하나에 문단 여럿으로 든 문서에서 칸 안 문단을 넣고 지울 길이 없었다(2026-11-19 실제 Codex 실행 3건이 그 칸을 다시 쓰지 못했다 —
// 새 글을 줄바꿈으로 한 문단에 몰아 넣거나 빈 문단을 남겼다). 다른 표 고치기처럼 변경 추적 없이 바로 고치고, 되돌리기는 고치기 전 표 XML 로 한다.
//   op: { op:'cell_paragraphs', row, col, count(제안할 때 그 칸의 문단 수), paragraphs:[항목…], objects?, expect?(사라질 문단의 지문 — 제안할 때 엔진이 적는다) }
//   · {keep:k} = 지금 k 번째(0부터) 문단을 원문 그대로 둔다(한 번씩 — 2026-12-02 부터 차례는 자유: 칸 안 옮기기). {text} = 새 문단 — 문단·글자 모양은 like 번째 문단을 따른다
//     (없으면 같은 글머리(□·ㅇ·- …)로 시작하는 문단 가운데 near 에 가장 가까운 것 — near 가 없으면 바로 앞에 남긴 문단·그 자리 — 그런 문단이 없으면 near 자리 문단)
//   · 2026-12-02(§29 — 표 칸 안 편집 = 본문 편집): {text, format?, runs?}(서식 글 — 문서 쪽이 넣은 뒤 입힌다), {text, attach:'unit'|'notes'}(단위 줄·주석 꼴),
//     {table, notes?}·{figure, notes?}·{chart, notes?}(개체 XML 은 문서 쪽 make 가 만든다 — 아래 rebuildCell 머리)
//   · 남기지 않는 문단은 사라진다 — 글만 든 문단만(표·그림·메모·각주 같은 개체·조판 부호나 처리 안 된 변경 추적이 있으면 거절: 그 문단은 keep 으로 남긴다).
//     objects:true 면 개체가 든 문단도 지운다(메모·처리 안 된 변경 추적·구역 정의·문단 밖으로 이어지는 필드가 든 문단은 그래도 거절 — removableObjectParagraph)
const LINESEG = /<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>|<hp:linesegarray\/>/g;
// 칸 문단에 든 단 정의(hp:colPr — 본문 첫 문단에서 옮겨 붙인 글에 딸려 온다)는 글만 든 문단으로 본다(첫 문단의 것은 새 첫 문단으로 옮긴다)
const COLPR = /<hp:ctrl\b[^>]*>\s*<hp:colPr\b[^>]*\/>\s*<\/hp:ctrl>/g;
const NOT_PLAIN = /<hp:(?:ctrl|secPr|tbl|pic|rect|ellipse|line|polygon|curve|arc|container|equation|ole|chart|textart|connectLine|video|compose|dutmal|switch|form|insertBegin|insertEnd|deleteBegin|deleteEnd)\b/;
// [hwpx-cowork] 2026-12-11 오류 자리: 지울 수 없는 칸 문단의 막는 것 이름(NOT_PLAIN 의 요소)
const BLOCK_NAMES = { ctrl: '조판 부호(필드·메모·각주 등)', secPr: '구역 정의', tbl: '표', pic: '그림', rect: '사각형', ellipse: '타원', line: '선', polygon: '다각형', curve: '곡선', arc: '호',
  container: '묶음 개체', equation: '수식', ole: 'OLE 개체', chart: '차트', textart: '글맵시', connectLine: '연결선', video: '동영상', compose: '글자 겹치기', dutmal: '덧말', switch: '호환 개체', form: '양식 개체',
  insertBegin: '처리하지 않은 변경 추적', insertEnd: '처리하지 않은 변경 추적', deleteBegin: '처리하지 않은 변경 추적', deleteEnd: '처리하지 않은 변경 추적' };
const inlineXml = (text) => hpInlineXml(text);   // [hwpx-cowork] 2026-12-15 고정폭·묶음 빈칸·하이픈도 요소로(xmlscan.js)
const shortHash = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
const clipText = (s, max) => { const t = [...String(s ?? '')]; return t.length > max ? `${t.slice(0, max).join('')}…` : t.join(''); };

/** 칸 subList 안 XML → 가장 바깥 문단(hp:p)들의 XML(문단 안 표·글상자의 문단은 그 문단 XML 에 든다) | null(문단 밖에 다른 것이 있어 다시 짤 수 없음) */
function cellParagraphs(inner) {
  const out = []; let depth = 0; let start = -1;
  for (const t of scan(inner)) {
    if (t.type === 'open') { if (depth === 0) { if (t.name !== 'hp:p') return null; start = t.start; } depth++; }
    else if (t.type === 'close') { depth--; if (depth < 0) return null; if (depth === 0) out.push(inner.slice(start, t.end)); }
    else if (t.type === 'selfclose') { if (depth === 0) { if (t.name !== 'hp:p') return null; out.push(inner.slice(t.start, t.end)); } }
    else if (depth === 0 && inner.slice(t.start, t.end).trim()) return null;
  }
  return depth === 0 ? out : null;
}

/** [hwpx-cowork] 2026-12-21 칸 문단 XML 이 글만 든 문단인가(개체·부호·변경 추적 없음 — 통째로 다시 써도 잃는 것이 없다: server/mcp2/ops.js 의 칸 문단 가르기가 미리 본다) */
export const plainParagraphXml = (xml) => !NOT_PLAIN.test(String(xml ?? '').replace(COLPR, ''));

/** 칸 문단 하나(가장 바깥 hp:p XML) → { open(여는 태그), runs: [{ charPr, text }](가장 바깥 run 의 글 — 문단 안 개체의 글은 세지 않는다), text, plain(글만 든 문단인가), colPr(단 정의 XML | null) } */
function paraInfo(xml) {
  const runs = []; let depth = 0; let run = null; let inT = false; let columnCharPr = null;
  for (const t of scan(xml)) {
    // 이 문단의 run/ctrl 바로 아래 단 정의만 따른다. 칸 안의 중첩 표·글상자는 자체 단 정의를 가질 수 있다.
    if (depth === 3 && run && t.name === 'hp:colPr' && (t.type === 'open' || t.type === 'selfclose')) columnCharPr ??= run.charPr;
    if (t.type === 'open') {
      depth++;
      if (depth === 2 && t.name === 'hp:run') { run = { charPr: attr(xml, t, 'charPrIDRef') ?? '0', text: '' }; runs.push(run); }
      else if (depth === 3 && run && t.name === 'hp:t') inT = true;
    } else if (t.type === 'close') {
      if (depth === 3 && t.name === 'hp:t') inT = false;
      if (depth === 2 && t.name === 'hp:run') run = null;
      depth--;
    } else if (t.type === 'selfclose') {
      if (depth === 1 && t.name === 'hp:run') runs.push({ charPr: attr(xml, t, 'charPrIDRef') ?? '0', text: '' });
      else if (inT && depth === 3 && run) { if (t.name === 'hp:lineBreak') run.text += '\n'; else if (t.name === 'hp:tab') run.text += '\t'; }
    } else if (t.type === 'text' && inT && depth === 3 && run) run.text += t.cdata ? xml.slice(t.start + 9, t.end - 3) : decodeEntities(xml.slice(t.start, t.end));
  }
  const open = (/^<hp:p\b[^>]*>/.exec(xml) || [''])[0].replace(/\s*\/>$/, '>');
  return { open, runs, text: runs.map((r) => r.text).join(''), plain: !NOT_PLAIN.test(xml.replace(COLPR, '')), colPr: (xml.match(COLPR) || [null])[0], columnCharPr };
}

/**
 * 문단 글머리 갈래: 빈 줄 'blank', 기호(□·ㅇ·-·※ …)는 그 글자, 번호 꼴('1.'·'(1)'·'가.'·'(가)'·'①'), 그 밖의 글 'text'.
 * 새 칸 문단이 따를 모양(같은 갈래의 가까운 문단)을 고르는 데만 쓴다 — 서식 문서의 칸은 제목 줄(□)과 항목 줄(ㅇ)의 문단 모양이 다를 수 있다
 */
export function paraMarker(text) {
  const t = String(text ?? '').trim();
  if (!t) return 'blank';
  if (/^\d+[.)]/.test(t)) return '1.';
  if (/^\(\d+\)/.test(t)) return '(1)';
  if (/^[가-힣][.)]\s/.test(t)) return '가.';
  if (/^\([가-힣]\)/.test(t)) return '(가)';
  if (/^[①-⑳㉠-㉻]/.test(t)) return '①';
  const ch = [...t][0];
  // 낱자(ㅇ·ㅁ — 공문서 글머리로 쓴다)는 기호로 본다
  return /[\p{L}\p{N}]/u.test(ch) && !/[ㄱ-ㆎ]/.test(ch) ? 'text' : ch;
}

/** 새 칸 문단 XML: like(paraInfo)의 문단 모양·스타일과 글이 가장 많은 run 의 글자 모양 */
function freshParagraph(like, text) {
  let open = like?.open || '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">';
  for (const [k, v] of [['id', '0'], ['pageBreak', '0'], ['columnBreak', '0'], ['merged', '0']]) open = setAttr(open, k, v);
  let main = like?.runs[0] || null;
  for (const r of like?.runs || []) if ([...r.text].length > [...main.text].length) main = r;
  const cp = escapeAttr(String(main?.charPr ?? '0'));
  const t = String(text ?? '');
  return `${open}<hp:run charPrIDRef="${cp}"${t ? `><hp:t>${inlineXml(t)}</hp:t></hp:run>` : '/>'}</hp:p>`;
}

/** 표 하나만 든 칸 문단(like 의 문단 모양·스타일, 글이 가장 많은 run 의 글자 모양) — 한/글이 칸 안에 만든 표 문단과 같은 꼴(표 뒤 빈 hp:t) */
function tableParagraph(like, tblXml) {
  let open = like?.open || '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">';
  for (const [k, v] of [['id', '0'], ['pageBreak', '0'], ['columnBreak', '0'], ['merged', '0']]) open = setAttr(open, k, v);
  let main = like?.runs[0] || null;
  for (const r of like?.runs || []) if ([...r.text].length > [...main.text].length) main = r;
  return `${open}<hp:run charPrIDRef="${escapeAttr(String(main?.charPr ?? '0'))}">${tblXml}<hp:t/></hp:run></hp:p>`;
}

/**
 * [hwpx-cowork] 2026-12-02 개체 하나가 든 칸 문단(그림·차트 — 본문 그림 문단과 같은 꼴: 개체 런 끝 빈 hp:t). notes 를 주면 본문 주석과 같은 꼴
 * (engine/captions-notes.js attachNotes): 표준서식(inline)은 같은 문단 [개체][줄 바꿈][주석] — 문단은 주석 문단 모양, 개체 런은 앵커 글자 모양,
 * 그 밖은 개체 문단 뒤 주석 문단 하나. → 문단 XML 목록
 */
function objectParagraphs({ paraPr, styleId, charPr }, objXml, notes) {
  const open = (pp, st) => `<hp:p id="0" paraPrIDRef="${escapeAttr(String(pp))}" styleIDRef="${escapeAttr(String(st))}" pageBreak="0" columnBreak="0" merged="0">`;
  if (notes?.inline) {
    return [`${open(notes.paraPr, notes.styleId)}<hp:run charPrIDRef="${escapeAttr(String(notes.anchorCharPr))}">${objXml}<hp:t><hp:lineBreak/></hp:t></hp:run>`
      + `<hp:run charPrIDRef="${escapeAttr(String(notes.noteCharPr))}"><hp:t>${inlineXml(notes.text)}</hp:t></hp:run></hp:p>`];
  }
  const out = [`${open(paraPr, styleId)}<hp:run charPrIDRef="${escapeAttr(String(charPr))}">${objXml}<hp:t/></hp:run></hp:p>`];
  if (notes) out.push(`${open(notes.paraPr, notes.styleId)}<hp:run charPrIDRef="${escapeAttr(String(notes.charPr))}"><hp:t>${inlineXml(notes.text)}</hp:t></hp:run></hp:p>`);
  return out;
}

/** 지울 수 있는 개체 문단인가(칸 문단 지우기의 objects — v3): 구역 정의·처리 안 된 변경 추적·메모가 없고, 누름틀 같은 필드의 시작·끝이 그 문단 안에서 짝을 이룬다 */
function removableObjectParagraph(xml) {
  if (/<hp:(?:secPr|insertBegin|insertEnd|deleteBegin|deleteEnd)\b/.test(xml)) return false;
  if (/<hp:fieldBegin\b[^>]*\btype="MEMO"/.test(xml)) return false;
  return (xml.match(/<hp:fieldBegin\b/g) || []).length === (xml.match(/<hp:fieldEnd\b/g) || []).length;
}

/** 칸 안쪽 폭(HWPUNIT) = 칸 폭 − 왼·오른 안 여백(칸 여백 hasMargin=1 이면 그 칸의 hp:cellMargin, 아니면 표의 hp:inMargin) */
function cellInnerWidth(c, inMargin) {
  const own = getAttr(c.open, 'hasMargin') === '1' ? kid(c, 'hp:cellMargin')?.xml : null;
  const m = own || inMargin || '';
  const side = (k) => { const v = new RegExp(`\\b${k}="(\\d+)"`).exec(m); return v ? Number(v[1]) : 510; };
  return Math.max(0, (c.width || 0) - side('left') - side('right'));
}

/** 칸 글 지문(되돌리기 전에 그새 그 칸이 바뀌지 않았는지): 문단마다 문단 모양·스타일과 같은 글자 모양끼리 이은 글. 줄 정보·run 나뉨은 보지 않는다 */
function cellSignature(c) {
  const ps = (kid(c, 'hp:subList') ? cellParagraphs(subListInner(c)) : null) || [];
  return shortHash(JSON.stringify(ps.map((x) => {
    const i = paraInfo(x); const runs = [];
    for (const r of i.runs) { if (!r.text) continue; const p = runs[runs.length - 1]; if (p && p[0] === r.charPr) p[1] += r.text; else runs.push([r.charPr, r.text]); }
    return [getAttr(i.open, 'paraPrIDRef') ?? '', getAttr(i.open, 'styleIDRef') ?? '', runs, i.plain];
  })));
}

/**
 * 칸 c 의 문단을 o.paragraphs 대로 다시 짠다(c 의 subList 를 고친다) → { map(옛 문단 k → 새 차례 | null = 사라짐), count(새 문단 수), expect(사라진 문단의 글 지문), label }.
 * 던짐: TABLE_SPEC·TABLE_RANGE(꼴·범위), TABLE_CELL_SHAPE(문단 수가 읽은 주소와 다름), TABLE_CELL_OBJECT(글만 든 문단이 아닌 것을 지우려 함), STALE(제안 뒤 그 칸이 바뀜)
 */
// [hwpx-cowork] 2026-12-02 칸 문단도 본문 문단과 같은 일을 하게(사용자 지시 — 표 안 본문 편집): 새 문단 항목에 그림·차트·서식 글·단위 줄·주석을 더하고,
// 남길 문단(keep)은 차례를 바꿀 수 있고(칸 안 옮기기), op.objects 면 개체가 든 문단도 지운다(지울 수 없는 것: removableObjectParagraph).
// 개체 XML 은 문서 쪽(engine/doc.js editTable 의 make — 머리·그림 파일·차트 부분·번호가 필요하다)이 만든다:
//   make.table({spec,width,paraPr,styleId,charPr}) → { xml, rows, cols } · make.figure / make.chart({spec,width,paraPr,styleId,charPr}) → { xml(개체 XML), label }
//   make.attach(role 'unit'|'notes', kind) → 단위 줄 { paraPr, styleId, charPr } | 주석 꼴(captions-notes attachmentLayout 의 notes)
const ENTRY_HELP = "{keep:k} · {text:'글', like?, near?, format?, runs?} · {table:{rows…}, near?, notes?} · {figure:{aid…}, near?, notes?} · {chart:{spec…}, near?, notes?}";
function rebuildCell(c, o, nm, { make = {}, inMargin = null } = {}) {
  const olds = kid(c, 'hp:subList') ? cellParagraphs(subListInner(c)) : null;
  if (!olds?.length) fail('TABLE_XML', `${nm}: 칸의 문단을 읽지 못했습니다`);
  const M = olds.length; const list = o.paragraphs;
  if (o.count != null && o.count !== M) {
    if (o.expect) fail('STALE', `${nm}: 제안한 뒤 그 칸의 문단 수가 바뀌었습니다(${o.count} → ${M}개) — 다시 읽고 제안하세요`);
    fail('TABLE_CELL_SHAPE', `${nm}: 칸의 문단 수(${M})가 읽은 주소의 수(${o.count})와 다릅니다 — 그 칸에 처리하지 않은 변경 추적이 있으면 먼저 수락·거절하세요`);
  }
  if (!Array.isArray(list) || !list.length || list.length > CELL_PARAGRAPHS_MAX) fail('TABLE_SPEC', `${nm}: 새 문단 목록(paragraphs — {keep:k} 또는 {text})이 필요합니다(1~${CELL_PARAGRAPHS_MAX}개 — 받은 ${Array.isArray(list) ? `${list.length}개` : got(list)})`);
  const info = olds.map(paraInfo);
  const used = new Set(); let ordered = true; let lastKeep = -1;
  // [hwpx-cowork] 2026-12-11 오류 자리: 칸의 몇째 새 문단 항목인지(글이 있으면 그 글 앞머리 — 같은 칸에 여러 op 를 모았을 때 어느 것인지 짚게)
  const entryAt = (e, j) => `새 문단 ${j + 1}번째${typeof e?.text === 'string' ? ` ${quote(e.text, 30)}` : e?.keep != null ? `(keep ${e.keep})` : ''}`;
  const nearOk = (e, what, j) => { if (e.near != null && (!isInt(e.near) || e.near >= M)) fail('TABLE_RANGE', `${nm}: ${entryAt(e, j)} — ${what}을 넣을 자리 문단 ${e.near} — 칸에 문단이 ${M}개뿐입니다(0부터)`); };
  list.forEach((e, j) => {
    if (!e || typeof e !== 'object') fail('TABLE_SPEC', `${nm}: ${entryAt(e, j)} — paragraphs 항목은 ${ENTRY_HELP} 입니다(받은 ${got(e)})`);
    const objects = ['table', 'figure', 'chart'].filter((k) => e[k] != null);
    if (e.keep != null) {
      if (!isInt(e.keep) || e.keep >= M) fail('TABLE_RANGE', `${nm}: ${entryAt(e, j)} — 남길 문단 ${e.keep} — 칸에 문단이 ${M}개뿐입니다(0부터)`);
      if (used.has(e.keep)) fail('TABLE_SPEC', `${nm}: ${entryAt(e, j)} — 남길 문단(keep ${e.keep})은 한 번씩만 씁니다(앞 항목이 이미 keep ${e.keep})`);
      used.add(e.keep); if (e.keep < lastKeep) ordered = false; lastKeep = e.keep;
    } else if (objects.length > 1) fail('TABLE_SPEC', `${nm}: ${entryAt(e, j)} — 항목 하나에는 표·그림·차트 가운데 하나만 둡니다(받은 ${objects.join('·')})`);
    else if (objects.length) {
      const k = objects[0]; const what = { table: '표', figure: '그림', chart: '차트' }[k];
      if (typeof e[k] !== 'object' || (Array.isArray(e[k]) && (k !== 'figure' || !e[k].length || e[k].length > 8 || e[k].some((x) => !x || typeof x !== 'object' || Array.isArray(x))))) fail('TABLE_SPEC', `${nm}: ${entryAt(e, j)} — ${k} 항목이 올바르지 않습니다(받은 ${got(e[k])}${Array.isArray(e[k]) && k === 'figure' ? ' — 그림 여럿은 객체 1~8개 배열' : ''})`);
      // 칸 안 새 표(2026-11-20 §22)·그림·차트(2026-12-02): 개체 XML 은 문서 쪽이 만든다
      if (!make[k]) fail('TABLE_SPEC', `${nm}: ${entryAt(e, j)} — 칸 안 새 ${what}은 문서 편집(HwpxDoc.editTable)에서만 만들 수 있습니다`);
      nearOk(e, what, j);
      if (e.notes != null && (typeof e.notes !== 'string' || !make.attach)) fail('TABLE_SPEC', `${nm}: ${entryAt(e, j)} — ${what} 주석(notes)은 글이고 문서 편집에서만 답니다(받은 ${got(e.notes)})`);
    } else if (typeof e.text !== 'string') fail('TABLE_SPEC', `${nm}: ${entryAt(e, j)} — paragraphs 항목은 ${ENTRY_HELP} 입니다(받은 ${got(e)})`);
    else {
      if (e.like != null && (!isInt(e.like) || e.like >= M)) fail('TABLE_RANGE', `${nm}: ${entryAt(e, j)} — 모양을 따를 문단 ${e.like} — 칸에 문단이 ${M}개뿐입니다(0부터)`);
      nearOk(e, '글', j);
      if (e.attach != null && (!['unit', 'notes'].includes(e.attach) || !make.attach)) fail('TABLE_SPEC', `${nm}: ${entryAt(e, j)} — attach 는 'unit'(단위 줄)·'notes'(주석)이고 문서 편집에서만 씁니다(받은 ${got(e.attach)})`);
      if (e.attach != null && (e.format != null || e.runs != null)) fail('TABLE_SPEC', `${nm}: ${entryAt(e, j)} — 단위 줄·주석 문단에는 format·runs 를 함께 줄 수 없습니다`);
    }
  });
  const gone = []; for (let k = 0; k < M; k++) if (!used.has(k)) gone.push(k);
  const removable = (k) => info[k].plain || (o.objects === true && removableObjectParagraph(olds[k]));
  const bad = gone.filter((k) => !removable(k));
  if (bad.length) {
    // [hwpx-cowork] 2026-12-11 오류 자리: 몇째 문단인지에 그 문단의 글 앞머리와 막는 것(첫 개체·부호 이름)을 붙인다
    const what = (k) => {
      const x = olds[k];
      if (o.objects === true) {
        if (/<hp:secPr\b/.test(x)) return '구역 정의';
        if (/<hp:(?:insertBegin|insertEnd|deleteBegin|deleteEnd)\b/.test(x)) return '처리하지 않은 변경 추적';
        if (/<hp:fieldBegin\b[^>]*\btype="MEMO"/.test(x)) return '메모';
        return '문단 밖으로 이어지는 필드';
      }
      const t = NOT_PLAIN.exec(x.replace(COLPR, ''))?.[0]?.slice(4);
      return t ? (BLOCK_NAMES[t] || `hp:${t}`) : '';
    };
    const which = bad.map((k) => `${k + 1}번째 문단 ${quote(info[k].text.trim() || '(글 없음)', 20)}${what(k) ? `(${what(k)})` : ''}`).join(' · ');
    fail('TABLE_CELL_OBJECT', o.objects === true
      ? `${nm}: ${which}에 메모·구역 정의·처리하지 않은 변경 추적(또는 문단 밖으로 이어지는 누름틀)이 있어 지울 수 없습니다 — 메모·변경 추적을 먼저 처리하세요`
      : `${nm}: ${which}에 표·그림·메모·각주 같은 개체나 조판 부호(또는 처리하지 않은 변경 추적)가 있어 지우거나 통째로 바꿀 수 없습니다 — 그 문단은 남기고 글만 고치세요`);
  }
  // 사라질 문단의 지문: 글만 든 문단은 글, 개체가 든 문단(objects)은 문단 XML(줄 정보 뺌) — 개체가 바뀌었어도 지우지 않는다
  const stampOf = (k) => (info[k].plain ? shortHash(info[k].text) : shortHash(`obj:${olds[k].replace(LINESEG, '')}`));
  const expect = gone.map(stampOf);
  // 반영(제안 때 적어 둔 지문이 있다): 사라질 문단의 글이 제안 때 그대로이거나 그새 비워졌을 때만 — 사람이 그 뒤 고친 글을 지우지 않는다
  if (o.expect && (o.expect.length !== gone.length || gone.some((k, i) => (!info[k].plain || info[k].text !== '') && o.expect[i] !== expect[i]))) {
    const changed = o.expect.length !== gone.length ? [] : gone.filter((k, i) => (!info[k].plain || info[k].text !== '') && o.expect[i] !== expect[i]);
    fail('STALE', `${nm}: 제안한 뒤 지울 문단의 글이 바뀌었습니다${changed.length ? `(지금 ${changed.map((k) => `${k + 1}번째 ${quote(info[k].text.trim() || '(글 없음)', 20)}`).join(' · ')})` : `(지울 문단 수 ${o.expect.length} → ${gone.length}개)`} — 다시 읽고 제안하세요`);
  }
  // 새 문단이 따를 모양: 같은 글머리 갈래의 가장 가까운 옛 문단(hint = 바로 앞에 남긴 문단, 없으면 그 자리)
  const marks = info.map((x) => paraMarker(x.text));
  const likeOf = (text, hint) => {
    const mk = paraMarker(text); let best = -1;
    for (let k = 0; k < M; k++) if (marks[k] === mk && (best < 0 || Math.abs(k - hint) < Math.abs(best - hint))) best = k;
    return best >= 0 ? best : Math.max(0, Math.min(M - 1, hint));
  };
  const shapeOf = (like) => ({ paraPr: getAttr(like.open, 'paraPrIDRef') ?? '0', styleId: getAttr(like.open, 'styleIDRef') ?? '0', charPr: (like.runs.find((r) => r.text) || like.runs[0])?.charPr ?? '0' });
  const notesOf = (e, kind) => {
    const t = typeof e.notes === 'string' ? e.notes.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join('\n') : '';
    return t ? { ...make.attach('notes', kind), text: t } : null;
  };
  let anchor = -1; const fresh = []; const parts = []; const map = new Array(M).fill(null); const formats = [];
  // [hwpx-cowork] 2026-12-11 오류 자리: 칸 안 새 표·그림·차트·단위 줄을 짓는 문서 쪽 오류에 어느 칸의 몇째 새 문단인지 붙인다
  const withWhere2 = (k, build) => { try { return build(); } catch (err) { throw withWhere(err, `그림 ${k + 1}번째`); } };
  const made = (e, j, build) => { try { return build(); } catch (err) { throw withWhere(err, `${nm}: ${entryAt(e, j)}`); } };
  const counts = { table: 0, figure: 0, chart: 0 };
  list.forEach((e, j) => {
    if (e.keep != null) { anchor = e.keep; map[e.keep] = parts.length; parts.push(olds[e.keep].replace(LINESEG, '')); return; }
    const like = info[Math.max(0, Math.min(M - 1, isInt(e.near) ? e.near : anchor >= 0 ? anchor : 0))];
    if (e.table) {
      // 칸 안 새 표: 표만 든 문단(한/글·편집기 엔진이 칸 안에 만든 표와 같은 꼴 — vendor/rhwp create_table_in_cell_by_path_native).
      // 문단 모양·스타일·글자 모양은 넣을 자리 문단(near — 없으면 바로 앞에 남긴 문단)의 것, 표 폭은 칸 안쪽 폭(칸 폭 − 칸 안 여백)에서 문서 쪽이 정한다
      const tbl = made(e, j, () => make.table({ spec: e.table, width: cellInnerWidth(c, inMargin), ...shapeOf(like) }));
      fresh.push(`[표 ${tbl.rows}×${tbl.cols}]`); counts.table++;
      const notes = notesOf(e, 'table');
      if (notes) parts.push(...objectParagraphs(shapeOf(like), tbl.xml, notes)); else parts.push(tableParagraph(like, tbl.xml));
      return;
    }
    if (Array.isArray(e.figure)) {
      // [hwpx-cowork] 2026-12-04 그림 여럿이 든 문단 하나(표 꼴 — 예시에서 한 문단에 나란히 놓인 그림: 문체부 끝 로고 띠의 공공누리 표시 둘). 종전엔 그림마다 문단 하나라 위아래로 쌓였다
      const objs = e.figure.map((spec, k) => made(e, j, () => withWhere2(k, () => make.figure({ spec, width: cellInnerWidth(c, inMargin), ...shapeOf(like) }))));
      for (const o of objs) { fresh.push(o.label || '[그림]'); counts.figure++; }
      parts.push(...objectParagraphs({ ...shapeOf(like), ...(objs[0]?.para || {}) }, objs.map((o) => o.xml).join(''), notesOf(e, 'figure')));
      return;
    }
    if (e.figure || e.chart) {
      // 칸 안 새 그림·차트(2026-12-02): 개체 하나가 든 문단 — 폭은 칸 안쪽 폭 안(문서 쪽이 정한다), 문단 모양은 문서 쪽이 준 것(가운데) 또는 near 문단
      const kind = e.figure ? 'figure' : 'chart';
      const obj = made(e, j, () => make[kind]({ spec: e[kind], width: cellInnerWidth(c, inMargin), ...shapeOf(like) }));
      fresh.push(obj.label || (kind === 'figure' ? '[그림]' : '[차트]')); counts[kind]++;
      parts.push(...objectParagraphs({ ...shapeOf(like), ...(obj.para || {}) }, obj.xml, notesOf(e, kind)));
      return;
    }
    fresh.push(e.text);
    if (e.attach) {
      // 단위 줄·주석 문단(본문 표의 unit·notes 와 같은 모양 — captions-notes attachmentLayout)
      const a = made(e, j, () => make.attach(e.attach, 'table'));
      const s = e.attach === 'unit' ? a : a.inline ? { paraPr: a.paraPr, styleId: a.styleId, charPr: a.noteCharPr } : a;
      const t = String(e.text);
      parts.push(`<hp:p id="0" paraPrIDRef="${escapeAttr(String(s.paraPr))}" styleIDRef="${escapeAttr(String(s.styleId))}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${escapeAttr(String(s.charPr))}"${t ? `><hp:t>${inlineXml(t)}</hp:t></hp:run>` : '/>'}</hp:p>`);
      return;
    }
    const hint = isInt(e.near) ? e.near : anchor >= 0 ? anchor : j;
    // 서식 글(format·runs — 본문 넣기와 같은 뜻): 문단을 만든 뒤 문서 쪽이 그 글에 서식을 입힌다(formats — 새 차례 at)
    if (e.format != null || e.runs != null) formats.push({ at: parts.length, text: e.text, ...(e.format != null ? { format: e.format } : {}), ...(e.runs != null ? { runs: e.runs } : {}) });
    parts.push(freshParagraph(info[e.like ?? likeOf(e.text, hint)], e.text));
  });
  // 첫 문단이 없어져도 칸의 단 정의는 새 첫 문단에 둔다. 기존 문단이 그 자리에 오면 그 문단의 자체 단 정의가 우선한다.
  const firstKeep = list[0].keep;
  if (map[0] !== 0 && info[0].colPr && !(firstKeep != null && info[firstKeep]?.columnCharPr != null)) {
    const xml = parts[0]; const tag = scan(xml)[0];
    const open = xml.slice(0, tag.end).replace(/\s*\/>$/, '>');
    const rest = tag.type === 'selfclose' ? '</hp:p>' : xml.slice(tag.end);
    const cp = escapeAttr(info[0].columnCharPr ?? '0');
    parts[0] = `${open}<hp:run charPrIDRef="${cp}">${info[0].colPr}</hp:run>${rest}`;
    // 옛 첫 문단이 남아 뒤로 갔으면(칸 안 옮기기) 그 문단의 단 정의는 지운다(한 칸에 단 정의 둘이 되지 않게)
    if (map[0] != null) parts[map[0]] = parts[map[0]].replace(COLPR, '').replace(/<hp:run\b[^>]*>\s*<\/hp:run>/, '');
  }
  setSubListInner(c, parts.join(''));
  // 카드에 보일 글(표 고치기 제안의 labels): 무엇을 몇 문단, 그리고 새 글
  const where = `${c.row + 1}번째 줄 ${c.col + 1}번째 칸`;
  const show = (texts, max) => { const s = clipText(texts.map((x) => String(x).replace(/\s*\n\s*/g, ' ')).join(' ⏎ '), max); return s.trim() ? `: ${s}` : ''; };
  let label;
  const objs = [['표', counts.table], ['그림', counts.figure], ['차트', counts.chart]].filter(([, n]) => n).map(([w, n]) => `${w} ${n}개`).join('·');
  const goneText = () => show(gone.map((k) => clipText(info[k].plain ? info[k].text.trim() : `[개체] ${info[k].text.trim()}`.trim(), 40)).filter(Boolean), 400);
  // 칸 안 새 개체(빈 문단 자리에 든 경우 포함 — 사라진 문단이 모두 빈 글 문단이면 '넣기')
  if (objs && gone.every((k) => info[k].plain && !info[k].text.trim())) label = `셀(${where})에 ${objs} 넣기${show(fresh, 1500)}`;
  else if (!gone.length && !fresh.length) label = `셀(${where})의 문단 차례 바꾸기${show(list.map((e) => clipText(info[e.keep].text.trim() || '(빈 줄)', 30)), 400)}`;
  else if (gone.length === M) label = `셀(${where}) 글 다시 쓰기 — 문단 ${M} → ${parts.length}개${show(fresh, 1500)}`;
  else if (!gone.length) label = `셀(${where})에 문단 ${fresh.length}개 넣기${show(fresh, 1500)}`;
  else if (!fresh.length) label = `셀(${where})의 문단 ${gone.length}개 지우기${goneText()}`;
  else label = `셀(${where})의 문단 ${gone.length}개를 ${fresh.length}개로 바꾸기${show(fresh, 1500)}`;
  if (!ordered && (gone.length || fresh.length)) label += ' (문단 차례도 바꿈)';
  return { map, count: parts.length, expect, label, ...(formats.length ? { formats } : {}) };
}

/** 칸 범위 { row_from, row_to, col_from, col_to }(포함, 생략하면 표 끝까지) → { r0, r1, c0, c1 } */
function rangeOf(m, rg, name) {
  const r = rg || {};
  const r0 = r.row_from ?? 0; const r1 = r.row_to ?? m.rows - 1; const c0 = r.col_from ?? 0; const c1 = r.col_to ?? m.cols - 1;
  // [hwpx-cowork] 2026-12-11 오류 자리: 받은 범위(생략한 끝은 표 끝으로 채운 값)를 함께
  const shown = `row_from ${got(r0)}·row_to ${got(r1)}·col_from ${got(c0)}·col_to ${got(c1)}`;
  for (const v of [r0, r1, c0, c1]) if (!isInt(v)) fail('TABLE_RANGE', `${name}: 칸 범위는 0 이상의 정수입니다(받은 ${shown})`);
  if (r0 > r1 || c0 > c1 || r1 >= m.rows || c1 >= m.cols) fail('TABLE_RANGE', `${name}: 칸 범위가 표 밖입니다(표 ${m.rows}행×${m.cols}열, 0부터 — 받은 ${shown}${r0 > r1 || c0 > c1 ? ', from 이 to 보다 뒤' : ''})`);
  return { r0, r1, c0, c1 };
}

// [hwpx-cowork] 2026-12-13 합치기 범위 맞추기(사례 e4-cx-1 — 사용자 규칙 'AI 실수는 엔진·지시 문제: 서버가 받아 맞춘다, 알림은 영수증 한 줄로')
const spanText = (x) => `(${x.r0}, ${x.c0})~(${x.r1}, ${x.c1})`;
const cellRect = (c) => ({ r0: c.row, c0: c.col, r1: c.row + c.rowSpan - 1, c1: c.col + c.colSpan - 1 });
const rectsMeet = (a, b) => a.r0 <= b.r1 && b.r0 <= a.r1 && a.c0 <= b.c1 && b.c0 <= a.c1;
const rectHas = (a, b) => a.r0 <= b.r0 && b.r1 <= a.r1 && a.c0 <= b.c0 && b.c1 <= a.c1;
const rectArea = (a) => (a.r1 - a.r0 + 1) * (a.c1 - a.c0 + 1);
const rectHull = (list) => ({ r0: Math.min(...list.map((x) => x.r0)), c0: Math.min(...list.map((x) => x.c0)), r1: Math.max(...list.map((x) => x.r1)), c1: Math.max(...list.map((x) => x.c1)) });
/** 두 직사각형의 합이 꼭 직사각형인가(둘을 품는 가장 작은 직사각형을 둘이 빈틈없이 채운다) */
function unionIsRect(a, b) {
  const hull = rectHull([a, b]);
  const r0 = Math.max(a.r0, b.r0); const r1 = Math.min(a.r1, b.r1); const c0 = Math.max(a.c0, b.c0); const c1 = Math.min(a.c1, b.c1);
  const both = r0 <= r1 && c0 <= c1 ? (r1 - r0 + 1) * (c1 - c0 + 1) : 0;
  return rectArea(hull) === rectArea(a) + rectArea(b) - both;
}
/** 범위가 품어야 맞는 가장 작은 범위 — 걸치는 합친 칸을 모두 품을 때까지 넓힌다(오류 글의 예) */
function mergeClosure(m, a) {
  let x = { ...a };
  for (;;) {
    const touch = m.cells.filter((c) => rectsMeet(cellRect(c), x)).map(cellRect);
    const next = rectHull([x, ...touch]);
    if (next.r0 === x.r0 && next.c0 === x.c0 && next.r1 === x.r1 && next.c1 === x.c1) return x;
    x = next;
  }
}
/**
 * 합치기 범위가 이미 합친 칸의 가운데를 자를 때: 범위와 잘리는 합친 칸들의 합이 꼭 직사각형이면 그 직사각형(AI 가 겹치게 적은 두 합치기의 뜻),
 * 아니면 TABLE_RANGE(품을 범위 예와 함께). 넓혔으면 labels 에 한 줄. → { r0, r1, c0, c1 }
 */
function widenMergeRange(m, asked, name, labels) {
  let x = { ...asked }; const crossed = [];
  for (;;) {
    const cut = m.cells.filter((c) => rectsMeet(cellRect(c), x) && !rectHas(x, cellRect(c)));
    if (!cut.length) break;
    const hull = rectHull([x, ...cut.map(cellRect)]);
    const pieces = [x, ...cut.map(cellRect)];
    let full = true;
    for (let r = hull.r0; r <= hull.r1 && full; r++) for (let c = hull.c0; c <= hull.c1; c++) if (!pieces.some((p) => r >= p.r0 && r <= p.r1 && c >= p.c0 && c <= p.c1)) { full = false; break; }
    // [hwpx-cowork] 2026-12-11 오류 자리: 잘리는 합친 칸과 받은 범위를 함께(줄, 칸 — 0부터). 2026-12-13 품을 범위의 예를 더함
    if (!full) fail('TABLE_RANGE', `${name}: 범위 ${spanText(asked)} 가 이미 합친 칸 ${someOf(cut.map((c) => spanText(cellRect(c))), 4)} 의 가운데를 자릅니다 — 둘을 합쳐도 직사각형이 아니어서 서버가 맞추지 못했습니다. 합친 칸 전체를 포함하세요(예: ${spanText(mergeClosure(m, asked))})`);
    crossed.push(...cut.map(cellRect)); x = hull;
  }
  if (crossed.length) labels.push(`합칠 범위 ${spanText(asked)} 를 ${spanText(x)} 로 넓힘 — 이미 합친 칸 ${someOf(crossed.map(spanText), 4)} 를 품게`);
  return x;
}

/**
 * [hwpx-cowork] 2026-12-13 새 표의 병합 목록('r0c0:r1c1' — read 의 병합 표기, 0부터) 맞추기(사례 e4-cx-1): 서로 겹치는 범위를 AI 가 뜻한 직사각형 하나로.
 *   같은 범위를 두 번 → 하나 · 한 범위가 다른 범위 안 → 큰 범위 · 두 범위의 합이 꼭 직사각형 → 그 직사각형(차례는 앞 범위 자리)
 * 합이 직사각형이 아닌 겹침은 서버가 고를 수 없다 → conflict(두 범위 번호·글 — 오류는 부르는 쪽이 제 꼴로 낸다). 겹치지 않는 범위는 그대로.
 * → { merges: 'r..c..:r..c..'[], notes: 글[](바꾼 것 한 줄씩), conflict: { i, j, text } | null }
 */
export function planMerges(list) {
  const items = (list || []).map((s, i) => { const [r0, c0, r1, c1] = String(s).match(/\d+/g).map(Number); return { r0, c0, r1, c1, from: [i] }; });
  const label = (k) => `merges[${k}] ${String(list[k]).replace(/\s+/g, '')}`;
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < items.length && !changed; i++) for (let j = i + 1; j < items.length; j++) {
      const a = items[i]; const b = items[j];
      if (!rectsMeet(a, b)) continue;
      if (!unionIsRect(a, b)) {
        const text = `${label(a.from[0])} 와 ${label(b.from[0])} 가 겹칩니다 — 둘의 합이 직사각형이 아니어서 서버가 하나로 맞추지 못했습니다. 합칠 칸(직사각형)마다 범위 하나로, 서로 겹치지 않게 주세요(둘을 품는 범위: r${Math.min(a.r0, b.r0)}c${Math.min(a.c0, b.c0)}:r${Math.max(a.r1, b.r1)}c${Math.max(a.c1, b.c1)})`;
        return { merges: null, notes: [], conflict: { i: a.from[0], j: b.from[0], text } };
      }
      items[i] = { ...rectHull([a, b]), from: [...a.from, ...b.from] }; items.splice(j, 1); changed = true; break;
    }
  }
  const merges = items.map((x) => `r${x.r0}c${x.c0}:r${x.r1}c${x.c1}`);
  const notes = items.filter((x) => x.from.length > 1).map((x) => `${x.from.map(label).join(' + ')} → ${`r${x.r0}c${x.c0}:r${x.r1}c${x.c1}`}(겹치는 범위를 하나로 합침)`);
  return { merges, notes, conflict: null };
}

function snapWidth(mm) {
  let best = WIDTHS[0];
  for (const w of WIDTHS) if (Math.abs(Number(w) - mm) < Math.abs(Number(best) - mm)) best = w;
  return `${best} mm`;
}

/**
 * [hwpx-cowork] 2026-12-03 그러데이션 채우기 꼴 검사 → { type, angle, centerX, centerY, step, stepCenter, colors } — 한/글 2022 가 쓴 꼴 그대로
 * (교육부 기본계획 표지 제목 상자: <hc:gradation type="LINEAR" angle="90" centerX="0" centerY="0" step="255" colorNum="2" stepCenter="50" alpha="0"><hc:color value="#3057B9"/>…)
 */
export function gradientSpec(g, name = '배경') {
  if (!g || typeof g !== 'object') fail('TABLE_SPEC', `${name}: gradient 는 {colors:['#RRGGBB', …], type?, angle?} 입니다(받은 ${got(g)})`);
  const colors = g.colors;
  if (!Array.isArray(colors) || colors.length < 2 || colors.length > 8 || !colors.every((c) => /^#[0-9a-fA-F]{6}$/.test(String(c)))) fail('TABLE_SPEC', `${name}: gradient.colors 는 #RRGGBB 2~8개입니다(받은 ${got(colors)})`);
  const type = g.type == null ? 'LINEAR' : String(g.type).toUpperCase();
  if (!GRADIENT_TYPES.includes(type)) fail('TABLE_SPEC', `${name}: gradient.type 은 ${GRADIENT_TYPES.join('·')} 입니다(받은 ${got(g.type)})`);
  const num = (v, d, lo, hi, k) => { if (v == null) return d; if (!(typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi)) fail('TABLE_SPEC', `${name}: gradient.${k} 는 ${lo}~${hi} 입니다(받은 ${got(v)})`); return Math.round(v); };
  return { type, angle: num(g.angle, 90, 0, 359, 'angle'), centerX: num(g.center_x, 0, 0, 100, 'center_x'), centerY: num(g.center_y, 0, 0, 100, 'center_y'),
    step: num(g.step, 255, 1, 255, 'step'), stepCenter: num(g.step_center, 50, 0, 100, 'step_center'), alpha: num(g.alpha, 0, 0, 255, 'alpha'), colors: colors.map((c) => String(c).toUpperCase()) };
}
// [hwpx-cowork] 2026-12-04 입력의 단계·중심·투명도를 유지하며 예시 header.xml의 hc:color 자식 순서로 쓴다.
const gradationXml = (g) => `<hc:fillBrush><hc:gradation type="${g.type}" angle="${g.angle}" centerX="${g.centerX}" centerY="${g.centerY}" step="${g.step}" colorNum="${g.colors.length}" stepCenter="${g.stepCenter}" alpha="${g.alpha}">${g.colors.map((c) => `<hc:color value="${c}"/>`).join('')}</hc:gradation></hc:fillBrush>`;

/**
 * [hwpx-cowork] 2026-12-03 borderFill 항목 → { sides: { left|right|top|bottom: { type, width(mm 수), color } }, fill: '#RRGGBB' | { gradient } | null }(표 꼴 뽑기 — table-look.js)
 */
export function readBorderFill(header, id) {
  const xml = header.block('borderFill', id) || '';
  const sides = {};
  for (const s of SIDES) {
    const tag = (new RegExp(`<hh:${s}Border\\b[^>]*/>`).exec(xml) || [])[0];
    if (tag) sides[s] = { type: getAttr(tag, 'type') || 'NONE', width: parseFloat(getAttr(tag, 'width')) || 0.1, color: (getAttr(tag, 'color') || '#000000').toUpperCase() };
  }
  let fill = null;
  const win = /<hc:winBrush\b[^>]*\/?>/.exec(xml)?.[0];
  if (win) { const fc = getAttr(win, 'faceColor'); if (fc && fc !== 'none' && /^#[0-9a-fA-F]{6}$/.test(fc)) fill = fc.toUpperCase(); }
  const gr = /<hc:gradation\b([^>]*)>([\s\S]*?)<\/hc:gradation>/.exec(xml);
  if (gr) {
    const open = `<x${gr[1]}>`;
    const colors = [...gr[2].matchAll(/<hc:color\b[^>]*\bvalue="(#[0-9a-fA-F]{6})"/g)].map((m) => m[1].toUpperCase());
    if (colors.length >= 2) fill = { gradient: { type: getAttr(open, 'type') || 'LINEAR', angle: int(getAttr(open, 'angle'), 90), colors, ...(int(getAttr(open, 'centerX')) ? { center_x: int(getAttr(open, 'centerX')) } : {}), ...(int(getAttr(open, 'centerY')) ? { center_y: int(getAttr(open, 'centerY')) } : {}) } };
    if (fill?.gradient) for (const [key, tag, base] of [['step','step',255], ['step_center','stepCenter',50], ['alpha','alpha',0]]) {
      const v = int(getAttr(open, tag), base);
      if (v !== base) fill.gradient[key] = v;
    }
  }
  return { sides, fill };
}

/** borderFill 항목을 고친 새 번호(같은 것이 있으면 그 번호): sides = { left|right|top|bottom: { type?, width?, color? } }, fill = '#RRGGBB' | 'none' | { gradient } | undefined */
export function patchBorderFill(header, id, { sides = {}, fill } = {}) {
  const src = header.block('borderFill', id);
  if (!src) fail('TABLE_STYLE', `테두리 모양 ${id} 을 찾지 못했습니다`);
  let xml = src;
  for (const s of SIDES) {
    const want = sides[s]; if (!want) continue;
    const re = new RegExp(`<hh:${s}Border\\b[^>]*/>`);
    let tag = (re.exec(xml) || [`<hh:${s}Border type="NONE" width="0.1 mm" color="#000000"/>`])[0];
    const had = re.test(xml);
    if (want.type) tag = setAttr(tag, 'type', want.type);
    else if (want.width && getAttr(tag, 'type') === 'NONE') tag = setAttr(tag, 'type', 'SOLID');   // 굵기만 주면 없던 선은 실선으로
    if (want.width) tag = setAttr(tag, 'width', want.width);
    if (want.color) tag = setAttr(tag, 'color', want.color);
    if (had) xml = xml.replace(re, tag);
    else xml = xml.replace(/<hh:diagonal\b|<hc:fillBrush\b|<\/hh:borderFill>/, (m) => tag + m);
  }
  if (fill !== undefined) {
    if (fill && typeof fill === 'object') xml = xml.replace(/<(?:hc|hh):fillBrush\b[^>]*\/\s*>/g, '');
    xml = xml.replace(/<hc:fillBrush\b[\s\S]*?<\/hc:fillBrush>|<hh:fillBrush\b[\s\S]*?<\/hh:fillBrush>/, '');
    if (fill && typeof fill === 'object') xml = xml.replace('</hh:borderFill>', `${gradationXml(gradientSpec(fill.gradient))}</hh:borderFill>`);
    else if (fill !== 'none') xml = xml.replace('</hh:borderFill>', `<hc:fillBrush><hc:winBrush faceColor="${fill}" hatchColor="#000000" alpha="0"/></hc:fillBrush></hh:borderFill>`);
  }
  return xml === src ? String(id) : header.addItem('borderFills', 'borderFill', xml);
}

/** 선 하나 { type?, width_mm?, color? } → { type, width, color } 꼴(빈 값은 그대로 둠) */
export function lineSpec(line, name) {
  const l = line || {};
  const out = {};
  if (l.type != null) { if (!LINE_TYPES.includes(l.type)) fail('TABLE_SPEC', `${name}: 선 종류는 ${LINE_TYPES.join('·')} 가운데 하나입니다(받은 type ${got(l.type)})`); out.type = l.type; }
  if (l.width_mm != null) { if (!(typeof l.width_mm === 'number' && l.width_mm > 0 && l.width_mm <= 5)) fail('TABLE_SPEC', `${name}: 선 굵기(width_mm)는 0.1~5 입니다(받은 ${got(l.width_mm)})`); out.width = snapWidth(l.width_mm); }
  if (l.color != null) { if (!/^#[0-9a-fA-F]{6}$/.test(l.color)) fail('TABLE_SPEC', `${name}: 선 색은 #RRGGBB 입니다(받은 color ${got(l.color)})`); out.color = l.color.toUpperCase(); }
  if (!Object.keys(out).length) fail('TABLE_SPEC', `${name}: 선(line)의 type·width_mm·color 가운데 하나는 주세요(받은 ${got(line)})`);
  return out;
}

/** 지울 칸 XML 에 남은 변경 추적·짝 잃는 메모가 있으면 거절 */
function assertRemovable(cells, name) {
  const x = cells.map((c) => c.kids.map((k) => k.xml).join('')).join('');
  // [hwpx-cowork] 2026-12-11 오류 자리: 어느 칸(줄, 칸 — 0부터)인지
  const at = (list) => someOf(list.map((c) => `(${c.row}, ${c.col})`), 8);
  const xmlOf = (c) => c.kids.map((k) => k.xml).join('');
  if (/<hp:(insertBegin|deleteBegin|insertEnd|deleteEnd)\b/.test(x)) fail('TABLE_TRACKED', `${name}: 지울 칸 ${at(cells.filter((c) => /<hp:(insertBegin|deleteBegin|insertEnd|deleteEnd)\b/.test(xmlOf(c))))}에 처리하지 않은 변경 추적이 있습니다 — 먼저 수락·거절하세요`);
  const begins = [...x.matchAll(/<hp:fieldBegin\b[^>]*\bid="(\d+)"/g)].map((m) => m[1]);
  const ends = new Set([...x.matchAll(/<hp:fieldEnd\b[^>]*\bbeginIDRef="(\d+)"/g)].map((m) => m[1]));
  const open = begins.filter((id) => !ends.has(id));
  if (open.length) fail('TABLE_MEMO', `${name}: 지울 칸 ${at(cells.filter((c) => open.some((id) => new RegExp(`<hp:fieldBegin\\b[^>]*\\bid="${id}"`).test(xmlOf(c)))))}의 메모가 다른 칸까지 이어집니다 — 메모를 먼저 지우세요`);
}

/** 쓸 조각 하나 하나의 이름(메모·변경 기록용) */
// [hwpx-cowork] 2026-12-11 넣을 줄·칸 수 — count 를 빼고 values 로 여러 줄(칸)을 주면 그 수(검사·이름표가 함께 쓴다)
const insertCount = (o) => (o.count == null ? (Array.isArray(o.values) && o.values.length > 1 ? o.values.length : 1) : o.count);

function opLabel(o) {
  const n = (a) => (a || []).length;
  switch (o.op) {
    case 'delete_rows': return `줄 ${n(o.rows)}개 지우기`;
    case 'delete_cols': return `칸 ${n(o.cols)}개 지우기`;
    case 'insert_rows': return `줄 ${insertCount(o) || 1}개 ${o.position === 'above' ? '위에' : '아래에'} 넣기`;
    case 'insert_cols': return `칸 ${insertCount(o) || 1}개 ${o.position === 'left' ? '왼쪽에' : '오른쪽에'} 넣기`;
    case 'merge': return '셀 합치기';
    case 'unmerge': return '셀 나누기';
    case 'border': return `테두리(${(o.sides || []).join('·')}${o.line?.width_mm ? ` ${o.line.width_mm}mm` : ''}${o.line?.type ? ` ${o.line.type}` : ''})`;
    case 'fill': return o.gradient ? `배경 그러데이션 ${(o.gradient.colors || []).join('→')}` : o.color && o.color !== 'none' ? `배경 ${o.color}` : '배경 없앰';
    case 'cell_looks': return `칸 모양 ${(o.cells || []).length}칸`;
    case 'table_box': return '표 여백·테두리';
    case 'col_widths': return '칸 너비';
    case 'row_height': return '줄 높이';
    case 'cell_align': return `셀 세로 정렬 ${o.vert_align}`;
    case 'table': {
      // [hwpx-cowork] 2026-11-27 캡션 자리 바꾸기는 그 자리 이름으로(편집기 캡션 9칸과 같은 이름 — engine/caption-place.js)
      const place = o.caption_position ? captionPlaceText({ side: o.caption_position, ...(isSideCaption(o.caption_position) ? { align: o.caption_align || 'TOP' } : {}) }) : '';
      // [hwpx-cowork] 2026-11-28 캡션 넣기(caption — §26): '캡션 넣기(오른쪽 위) 「제목」'
      const added = o.caption != null ? `캡션 넣기${place ? `(${place})` : ''} 「${clipText(String(o.caption).replace(/\s+/g, ' ').trim(), 30)}」` : '';
      const cap = added || (place ? `캡션 ${place}` : o.caption_align ? `캡션 세로 맞춤 ${o.caption_align}` : '');
      const other = ['header_rows', 'repeat_header', 'width_mm', 'treat_as_char', 'align', 'page_break', 'numbering'].some((k) => o[k] != null);
      return cap ? `${cap}${other ? ' · 표 속성' : ''}` : o.caption_width_mm != null && !other ? '캡션 폭' : '표 속성';
    }
    default: return o.op;
  }
}
export function tableOpLabels(ops) { return (ops || []).map(opLabel); }

// [hwpx-cowork] 2026-12-08 사용자 지시: 표 고치기 한 번 호출 상한 40 → 2000
export const MAX_TABLE_EDIT_OPS = 2000;
/** 고치기 목록 검사(모양만 — 표 크기에 맞는지는 적용할 때). 잘못되면 EngineError TABLE_SPEC */
export function validateTableOps(ops) {
  if (!Array.isArray(ops) || !ops.length) fail('TABLE_SPEC', '표 고치기(ops)가 필요합니다');
  if (ops.length > MAX_TABLE_EDIT_OPS) fail('TABLE_SPEC', `표 고치기는 한 번에 ${MAX_TABLE_EDIT_OPS}개까지입니다(받은 ${ops.length}개 — 나눠 주세요)`);
  for (const [i, o] of ops.entries()) {
    // [hwpx-cowork] 2026-12-11 오류 자리: 몇째 표 고치기의 무슨 op 인지
    if (!o || typeof o !== 'object' || !(TABLE_OPS.includes(o.op) || CELL_OPS.includes(o.op) || LOOK_OPS.includes(o.op))) fail('TABLE_SPEC', `${i + 1}번째: 표 고치기 종류(op)는 ${TABLE_OPS.join('·')} 가운데 하나입니다(받은 op ${got(o?.op)})`);
  }
  return ops;
}

/**
 * 표 XML 에 고치기 목록을 차례로 적용한다 → { xml, rows, cols, labels, geometry(크기·구조가 바뀌었는가) }
 * header = 문서 Header(테두리 모양 항목을 더한다 — 미리 보기는 사본을 넘긴다)
 * [hwpx-cowork] 칸 문단 다시 짜기(cell_paragraphs)가 들면 relayout(표를 품은 문단의 줄 정보를 지워 다시 재게 한다), stamps(op 차례 — 그 op 의 사라질 문단 글 지문:
 * 제안할 때 op.expect 로 적어 둔다), cellMoves(모든 op 가 칸 문단 다시 짜기일 때만 — [{ row, col, map, count }], 중첩 주소 옮기기용)를 더 준다
 */
export function editTableXml(xml, ops, { header, cellTable = null, cellMake = null, room = null, captionXml = null, pictureCaption = null }) {
  // [hwpx-cowork] 2026-12-02 cellMake = 칸 안 새 개체를 만드는 함수들(rebuildCell 의 make — table·figure·chart·attach). cellTable 은 예전 꼴(표만)
  const make = cellMake || (cellTable ? { table: cellTable } : {});
  validateTableOps(ops);
  const m = parseTable(xml);
  m.cells.forEach((c, i) => { c.orig = i; });   // 되돌릴 때 글을 옮겨 올 원래 칸(새 칸·합친 칸은 없앤다)
  let colW = lengths(m.cells, m.cols, 'col', 'colSpan', 'width');
  let rowH = lengths(m.cells, m.rows, 'row', 'rowSpan', 'height');
  const total0 = colW.reduce((s, v) => s + v, 0);
  let geometry = false; let tblOpen = m.open; let head = m.head;
  const done = []; const extraLabels = []; let captionTouched = false; let captionAdded = false; let narrowed = false;
  const retexted = new Map(); const stamps = []; const cellMoves = []; const cellFormats = [];   // 칸 문단 다시 짜기를 한 칸 → 결과
  ops.forEach((o, i) => {
    const name = `${i + 1}번째(${o.op})`;
    if (o.op === 'cell_paragraphs') {
      const nm = `칸(${o.row}, ${o.col})`;
      if (!isInt(o.row) || !isInt(o.col) || o.row >= m.rows || o.col >= m.cols) fail('TABLE_RANGE', `${nm}: 표 밖입니다(표 ${m.rows}행×${m.cols}열, 0부터)`);
      const c = gridOf(m)[o.row][o.col];
      if (!c) fail('TABLE_RANGE', `${nm}: 그 자리에 칸이 없습니다`);
      if (retexted.has(c)) fail('TABLE_SPEC', `${nm}: 같은 칸의 문단을 한 번에 두 번 다시 짤 수 없습니다`);
      const res = rebuildCell(c, o, nm, { make, inMargin: (/<hp:inMargin\b[^>]*\/>/.exec(m.head) || [null])[0] });
      retexted.set(c, res); stamps[i] = res.expect; cellMoves.push({ row: o.row, col: o.col, map: res.map, count: res.count });
      for (const f of res.formats || []) cellFormats.push({ row: o.row, col: o.col, ...f });
      done.push(res.label);
      return;
    }
    if (o.op === 'delete_rows' || o.op === 'delete_cols') {
      const rowsOp = o.op === 'delete_rows';
      const list = rowsOp ? o.rows : o.cols; const n = rowsOp ? m.rows : m.cols;
      if (!Array.isArray(list) || !list.length || !list.every(isInt)) fail('TABLE_SPEC', `${name}: 지울 ${rowsOp ? '줄(rows)' : '칸(cols)'} 번호(0부터)가 필요합니다(받은 ${rowsOp ? 'rows' : 'cols'} ${got(list)})`);
      const del = new Set(list);
      if ([...del].some((x) => x >= n)) fail('TABLE_RANGE', `${name}: 표에 ${rowsOp ? `줄이 ${n}개` : `칸이 ${n}개`}뿐입니다(0부터 — 표 밖 번호 ${[...del].filter((x) => x >= n).join('·')}${i > 0 ? ', 앞 표 고치기를 반영한 뒤의 크기' : ''})`);
      if (del.size >= n) fail('TABLE_RANGE', `${name}: ${rowsOp ? '줄' : '칸'}을 모두 지울 수는 없습니다(표 ${rowsOp ? '줄' : '칸'} ${n}개 모두) — 표째 지우려면 글 고치기로 표 문단을 지우세요`);
      const pos = rowsOp ? 'row' : 'col'; const span = rowsOp ? 'rowSpan' : 'colSpan';
      const shift = (x) => x - [...del].filter((d) => d < x).length;
      const gone = []; const keep = [];
      for (const c of m.cells) {
        const left = []; for (let k = c[pos]; k < c[pos] + c[span]; k++) if (!del.has(k)) left.push(k);
        if (!left.length) gone.push(c); else { c[pos] = shift(left[0]); c[span] = left.length; keep.push(c); }
      }
      assertRemovable(gone, name);
      m.cells = keep;
      if (rowsOp) { rowH = rowH.filter((_, k) => !del.has(k)); m.rows -= del.size; }
      else {
        colW = colW.filter((_, k) => !del.has(k)); m.cols -= del.size;
        if (o.keep_width !== false) { const t = colW.reduce((s, v) => s + v, 0); colW = colW.map((w) => Math.round((w * total0) / t)); }
      }
      geometry = true;
    } else if (o.op === 'insert_rows' || o.op === 'insert_cols') {
      const rowsOp = o.op === 'insert_rows';
      const at = rowsOp ? o.row : o.col; const n = rowsOp ? m.rows : m.cols;
      if (!isInt(at) || at >= n) fail('TABLE_RANGE', `${name}: 기준 ${rowsOp ? '줄(row)' : '칸(col)'} 번호가 표 밖입니다(0..${n - 1} — 받은 ${rowsOp ? 'row' : 'col'} ${got(at)}${i > 0 ? ', 앞 표 고치기를 반영한 뒤의 크기' : ''})`);
      // [hwpx-cowork] 2026-12-11 count 를 빼고 values 로 여러 줄(칸)을 주면 그 수만큼(30쪽 공고문 실험 r04 — 도구 설명의 꼴 {op:'insert_rows', row, values?:[[…]]} 에
      // count 가 없어 AI 가 네 줄을 values 로만 주었고 '1개까지 — 받은 4개'로 dry_run 전체가 거절됐다). count 를 준 때는 예전처럼 values 가 그보다 많으면 TABLE_SPEC
      const count = insertCount(o);
      if (!Number.isSafeInteger(count) || count < 1 || count > 50) fail('TABLE_SPEC', o.count == null
        ? `${name}: 한 번에 넣을 수 있는 ${rowsOp ? '줄' : '칸'}은 50개까지입니다(count 를 빼서 values 수로 셈 — 받은 values ${count}개) — 51개째부터는 다음 ${o.op} 로 나눠 주세요`
        : `${name}: 넣을 개수(count)는 1~50 입니다(받은 ${got(count)})`);
      // values[j][k] = j 번째 새 줄(칸)의 k 번째 칸(줄) 글(합친 칸은 그 첫 자리)
      if (o.values != null && (!Array.isArray(o.values) || o.values.length > count || o.values.some((v) => !Array.isArray(v) || v.some((x) => typeof x !== 'string')))) fail('TABLE_SPEC', `${name}: values 는 새 ${rowsOp ? '줄' : '칸'}마다 글 배열입니다(${count}개까지 — 받은 ${Array.isArray(o.values) ? `${o.values.length}개${o.values.findIndex((v) => !Array.isArray(v) || v.some((x) => typeof x !== 'string')) >= 0 ? `, values[${o.values.findIndex((v) => !Array.isArray(v) || v.some((x) => typeof x !== 'string'))}] 이 글 배열이 아님` : ''}` : got(o.values)})`);
      const after = rowsOp ? o.position !== 'above' : o.position !== 'left';
      const ins = after ? at + 1 : at;   // 새 줄·칸이 들어갈 번호
      const pos = rowsOp ? 'row' : 'col'; const span = rowsOp ? 'rowSpan' : 'colSpan';
      const other = rowsOp ? 'col' : 'row'; const otherSpan = rowsOp ? 'colSpan' : 'rowSpan';
      const g = gridOf(m);
      const across = new Set();   // 새 자리를 가로질러 늘어나는 합친 칸
      for (const c of m.cells) if (c[pos] < ins && ins < c[pos] + c[span]) across.add(c);
      const fresh = [];
      const m2 = rowsOp ? m.cols : m.rows;
      for (let k = 0; k < m2; k++) {
        const ref = rowsOp ? g[at][k] : g[k][at];
        if (!ref || across.has(ref)) continue;
        if (ref[other] < k) continue;   // 앞 자리에서 이미 만든 칸(합친 칸 폭)
        let w = 1; while (w < ref[otherSpan] && k + w < m2) { const nx = rowsOp ? g[at][k + w] : g[k + w][at]; if (nx !== ref) break; w++; }
        for (let j = 0; j < count; j++) {
          const text = o.values?.[j]?.[k] ?? '';
          const b = rowsOp ? blankCell(m, ref, 0, k, 1, w, text) : blankCell(m, ref, k, 0, w, 1, text);
          b[pos] = ins + j; fresh.push(b);
        }
      }
      for (const c of m.cells) { if (across.has(c)) c[span] += count; else if (c[pos] >= ins) c[pos] += count; }
      m.cells.push(...fresh);
      if (rowsOp) { rowH.splice(ins, 0, ...new Array(count).fill(rowH[at])); m.rows += count; }
      else {
        colW.splice(ins, 0, ...new Array(count).fill(colW[at])); m.cols += count;
        if (o.keep_width !== false) { const t = colW.reduce((s, v) => s + v, 0); colW = colW.map((w) => Math.round((w * total0) / t)); }
      }
      geometry = true;
    } else if (o.op === 'merge') {
      // [hwpx-cowork] 2026-12-13 사례 e4-cx-1(사용자 규칙 'AI 실수는 엔진·지시 문제 — 서버가 받아 맞춘다'): 범위가 이미 합친 칸의 가운데를 자르면
      // 그 합친 칸과 범위의 합이 꼭 직사각형일 때 그 직사각형으로 넓혀 합치고 이름표에 알린다(widenMergeRange). 합이 직사각형이 아니면 예전처럼 TABLE_RANGE(품을 범위 예와 함께)
      const asked = rangeOf(m, o.range, name);
      if (asked.r0 === asked.r1 && asked.c0 === asked.c1) fail('TABLE_RANGE', `${name}: 합칠 칸이 하나뿐입니다(범위 (${asked.r0}, ${asked.c0}))`);
      const { r0, r1, c0, c1 } = widenMergeRange(m, asked, name, extraLabels);
      const inside = m.cells.filter((c) => c.row <= r1 && c.row + c.rowSpan - 1 >= r0 && c.col <= c1 && c.col + c.colSpan - 1 >= c0);
      const g = gridOf(m);
      const top = g[r0][c0];
      const ordered = [...inside].sort((a, b) => a.row - b.row || a.col - b.col);
      const rest = ordered.filter((c) => c !== top);
      // 글: 왼쪽 위 칸 + 글이 있는 다른 칸의 문단을 차례대로(왼쪽 위 칸이 비면 그 빈 문단은 뺀다)
      const filled = rest.filter(cellHasContent);
      if (filled.length) setSubListInner(top, (cellHasContent(top) ? subListInner(top) : '') + filled.map(subListInner).join(''));
      top.orig = null;
      // 테두리: 왼쪽·위 = 왼쪽 위 칸, 오른쪽 = 오른쪽 위 칸, 아래 = 왼쪽 아래 칸
      const sideFrom = (c, s) => (new RegExp(`<hh:${s}Border\\b[^>]*/>`).exec(header.block('borderFill', borderFillOf(c)) || '') || [])[0];
      const tr = g[r0][c1]; const bl = g[r1][c0];
      const want = {};
      for (const [s, c] of [['right', tr], ['bottom', bl]]) {
        const tag = c && c !== top ? sideFrom(c, s) : null;
        if (tag) want[s] = { type: getAttr(tag, 'type'), width: getAttr(tag, 'width'), color: getAttr(tag, 'color') };
      }
      if (Object.keys(want).length) top.open = setAttr(top.open, 'borderFillIDRef', patchBorderFill(header, borderFillOf(top), { sides: want }));
      assertRemovable(rest.filter((c) => !filled.includes(c)), name);
      m.cells = m.cells.filter((c) => !rest.includes(c));
      top.rowSpan = r1 - r0 + 1; top.colSpan = c1 - c0 + 1;
      geometry = true;
    } else if (o.op === 'unmerge') {
      if (!isInt(o.row) || !isInt(o.col) || o.row >= m.rows || o.col >= m.cols) fail('TABLE_RANGE', `${name}: 나눌 칸(row·col)이 표 밖입니다(표 ${m.rows}행×${m.cols}열, 0부터 — 받은 row ${got(o.row)}·col ${got(o.col)})`);
      const c = gridOf(m)[o.row][o.col];
      if (!c || (c.rowSpan === 1 && c.colSpan === 1)) {
        const merged = m.cells.filter((x) => x.rowSpan > 1 || x.colSpan > 1);
        fail('TABLE_RANGE', `${name}: (${o.row}, ${o.col}) 칸은 합친 칸이 아닙니다(이 표의 합친 칸: ${merged.length ? someOf(merged.map((x) => `(${x.row}, ${x.col})~(${x.row + x.rowSpan - 1}, ${x.col + x.colSpan - 1})`), 6) : '없음'})`);
      }
      for (let r = c.row; r < c.row + c.rowSpan; r++) for (let k = c.col; k < c.col + c.colSpan; k++) if (r !== c.row || k !== c.col) m.cells.push(blankCell(m, c, r, k));
      c.rowSpan = 1; c.colSpan = 1;
      geometry = true;
    } else if (o.op === 'border') {
      const { r0, r1, c0, c1 } = rangeOf(m, o.range, name);
      const sides = Array.isArray(o.sides) && o.sides.length ? o.sides : ['all'];
      if (sides.some((s) => !BORDER_SIDES.includes(s))) fail('TABLE_SPEC', `${name}: sides 는 ${BORDER_SIDES.join('·')} 입니다(받은 ${sides.filter((s) => !BORDER_SIDES.includes(s)).map(got).join('·')})`);
      const has = (k) => sides.includes(k) || sides.includes('all') || (['top', 'bottom', 'left', 'right'].includes(k) && sides.includes('outer')) || (['inner_h', 'inner_v'].includes(k) && sides.includes('inner'));
      const line = lineSpec(o.line, name);
      const g = gridOf(m); const plan = new Map();
      const put = (c, s) => { if (!c) return; if (!plan.has(c)) plan.set(c, {}); plan.get(c)[s] = line; };
      // 가로선 y(줄 y-1 과 y 사이), 세로선 x(칸 x-1 과 x 사이): 맞닿은 두 칸의 그쪽 변을 함께(한/글 셀 테두리처럼). 합친 칸 가운데는 선이 없다
      const hLine = (y) => { for (let k = c0; k <= c1; k++) { const a = y > 0 ? g[y - 1][k] : null; const b = y < m.rows ? g[y][k] : null; if (a && a === b) continue; put(a, 'bottom'); put(b, 'top'); } };
      const vLine = (x) => { for (let r = r0; r <= r1; r++) { const a = x > 0 ? g[r][x - 1] : null; const b = x < m.cols ? g[r][x] : null; if (a && a === b) continue; put(a, 'right'); put(b, 'left'); } };
      if (has('top')) hLine(r0);
      if (has('bottom')) hLine(r1 + 1);
      if (has('inner_h')) for (let y = r0 + 1; y <= r1; y++) hLine(y);
      if (has('left')) vLine(c0);
      if (has('right')) vLine(c1 + 1);
      if (has('inner_v')) for (let x = c0 + 1; x <= c1; x++) vLine(x);
      for (const [c, s] of plan) c.open = setAttr(c.open, 'borderFillIDRef', patchBorderFill(header, borderFillOf(c), { sides: s }));
    } else if (o.op === 'fill') {
      const { r0, r1, c0, c1 } = rangeOf(m, o.range, name);
      // [hwpx-cowork] 2026-12-03 그러데이션(o.gradient — 기관 서식 skill 표 꼴의 제목 상자·장 머리 띠)
      let fillValue;
      if (o.gradient != null) { gradientSpec(o.gradient, name); fillValue = { gradient: o.gradient }; }
      else {
        const color = o.color == null || o.color === 'none' ? 'none' : String(o.color);
        if (color !== 'none' && !/^#[0-9a-fA-F]{6}$/.test(color)) fail('TABLE_SPEC', `${name}: 배경색은 #RRGGBB 또는 none 입니다(받은 color ${got(o.color)})`);
        fillValue = color === 'none' ? 'none' : color.toUpperCase();
      }
      for (const c of m.cells) if (c.row <= r1 && c.row + c.rowSpan - 1 >= r0 && c.col <= c1 && c.col + c.colSpan - 1 >= c0) c.open = setAttr(c.open, 'borderFillIDRef', patchBorderFill(header, borderFillOf(c), { fill: fillValue }));
    } else if (o.op === 'cell_looks') {
      // [hwpx-cowork] 2026-12-03 표 꼴: 칸마다 네 변·배경·세로 정렬(engine/agency/table-look.js 가 맞닿은 변을 미리 맞춰 준다)
      if (!Array.isArray(o.cells) || !o.cells.length) fail('TABLE_SPEC', `${name}: cells 가 필요합니다`);
      const g = gridOf(m);
      for (const [ci, it] of o.cells.entries()) {
        // [hwpx-cowork] 2026-12-11 오류 자리: cells[k] 와 그 칸(줄, 칸)
        const cn = `${name} cells[${ci}] 칸(${it?.row}, ${it?.col})`;
        if (!isInt(it.row) || !isInt(it.col) || it.row >= m.rows || it.col >= m.cols) fail('TABLE_RANGE', `${name}: cells[${ci}] 칸(${it.row}, ${it.col})이 표 밖입니다(표 ${m.rows}행×${m.cols}열)`);
        const c = g[it.row][it.col]; if (!c || c.row !== it.row || c.col !== it.col) continue;   // 합친 칸은 왼쪽 위 자리만
        const sides = {};
        for (const s of SIDES) if (it.sides?.[s]) sides[s] = lineSpec(it.sides[s], `${cn} ${s}`);
        let fillValue;
        if (it.fill !== undefined) {
          if (it.fill && typeof it.fill === 'object') { gradientSpec(it.fill.gradient, cn); fillValue = it.fill; }
          else if (it.fill === null || it.fill === 'none') fillValue = 'none';
          else if (/^#[0-9a-fA-F]{6}$/.test(String(it.fill))) fillValue = String(it.fill).toUpperCase();
          else fail('TABLE_SPEC', `${cn}: 배경은 #RRGGBB·none·{gradient} 입니다(받은 fill ${got(it.fill)})`);
        }
        if (Object.keys(sides).length || fillValue !== undefined) c.open = setAttr(c.open, 'borderFillIDRef', patchBorderFill(header, borderFillOf(c), { sides, ...(fillValue !== undefined ? { fill: fillValue } : {}) }));
        if (it.valign != null) {
          if (!['TOP', 'CENTER', 'BOTTOM'].includes(it.valign)) fail('TABLE_SPEC', `${cn}: valign 은 TOP·CENTER·BOTTOM 입니다(받은 ${got(it.valign)})`);
          const s = kid(c, 'hp:subList'); if (s) { const open = subListOpen(c); s.xml = setAttr(open, 'vertAlign', it.valign) + s.xml.slice(open.length); }
        }
        // [hwpx-cowork] 2026-12-04 칸 안 여백(표 꼴 padding_mm — mm): 칸 자기 여백(hasMargin="1" + hp:cellMargin)
        if (it.padding_mm != null) {
          const p = it.padding_mm;
          if (!SIDES.every((k) => typeof p[k] === 'number' && p[k] >= 0 && p[k] <= 50)) fail('TABLE_SPEC', `${cn}: padding_mm 는 {left,right,top,bottom}(0~50mm) 입니다(받은 ${got(p)})`);
          const xml = `<hp:cellMargin left="${Math.round(p.left * MM)}" right="${Math.round(p.right * MM)}" top="${Math.round(p.top * MM)}" bottom="${Math.round(p.bottom * MM)}"/>`;
          c.open = setAttr(c.open, 'hasMargin', '1');
          const k = kid(c, 'hp:cellMargin');
          if (k) k.xml = xml; else c.kids.push({ name: 'hp:cellMargin', xml });
        }
      }
    } else if (o.op === 'table_box') {
      // [hwpx-cowork] 2026-12-04 표 자체 모양(표 꼴 table_box — 운영 실측: 교육부·문체부 예시 표 안 여백 0.5mm 를 새 표가 기본 1.8mm 로 받아 '보도시/점' 두 줄).
      // 안 여백·바깥 여백은 표 머리의 hp:inMargin·hp:outMargin 을 그 값으로(없으면 넣는다), 테두리·배경은 표의 borderFillIDRef 를 고친 새 항목으로
      const box = (v, what) => {
        if (v == null) return null;
        if (!v || typeof v !== 'object' || !SIDES.every((k) => typeof v[k] === 'number' && v[k] >= 0 && v[k] <= 50)) fail('TABLE_SPEC', `${name}: ${what} 는 {left,right,top,bottom}(0~50mm) 입니다(받은 ${got(v)})`);
        return Object.fromEntries(SIDES.map((k) => [k, Math.round(v[k] * MM)]));
      };
      const putMargin = (tag, v) => {
        const want = `<${tag} left="${v.left}" right="${v.right}" top="${v.top}" bottom="${v.bottom}"/>`;
        const re = (tag === 'hp:inMargin' ? /<hp:inMargin\b[^>]*\/>/ : /<hp:outMargin\b[^>]*\/>/);
        if (re.test(head)) head = head.replace(re, () => want);
        else if (tag === 'hp:outMargin') { const at = /<hp:pos\b[^>]*\/>/.exec(head); head = at ? head.slice(0, at.index + at[0].length) + want + head.slice(at.index + at[0].length) : head + want; }
        else head += want;
      };
      const inM = box(o.in_margin_mm, 'in_margin_mm'); const outM = box(o.out_margin_mm, 'out_margin_mm');
      if (inM) { putMargin('hp:inMargin', inM); geometry = true; }   // 칸 안쪽 폭이 바뀐다 — 줄 정보를 다시 재게
      if (outM) putMargin('hp:outMargin', outM);
      const sides = {};
      for (const s of SIDES) if (o.sides?.[s]) sides[s] = lineSpec(o.sides[s], `${name} sides.${s}`);
      let fillValue;
      if (o.fill !== undefined) {
        if (o.fill && typeof o.fill === 'object') { gradientSpec(o.fill.gradient, name); fillValue = o.fill; }
        else if (o.fill === null || o.fill === 'none') fillValue = 'none';
        else if (/^#[0-9a-fA-F]{6}$/.test(String(o.fill))) fillValue = String(o.fill).toUpperCase();
        else fail('TABLE_SPEC', `${name}: 배경은 #RRGGBB·none·{gradient} 입니다(받은 fill ${got(o.fill)})`);
      }
      if (Object.keys(sides).length || fillValue !== undefined) {
        const cur = getAttr(tblOpen, 'borderFillIDRef') || '1';
        tblOpen = setAttr(tblOpen, 'borderFillIDRef', patchBorderFill(header, header.block('borderFill', cur) ? cur : '1', { sides, ...(fillValue !== undefined ? { fill: fillValue } : {}) }));
      }
    } else if (o.op === 'col_widths') {
      const w = o.widths;
      if (!Array.isArray(w) || w.length !== m.cols || !w.every((x) => typeof x === 'number' && x > 0)) fail('TABLE_SPEC', `${name}: widths 는 칸 ${m.cols}개의 너비 비율(양수) 배열입니다(받은 ${Array.isArray(w) ? `${w.length}개 ${got(w)}` : got(w)}${i > 0 ? ' — 칸 수는 앞 표 고치기 뒤의 것' : ''})`);
      const total = o.total_mm != null ? Math.round(o.total_mm * MM) : colW.reduce((s, v) => s + v, 0);
      if (o.total_mm != null && !(o.total_mm >= 10 && o.total_mm <= 600)) fail('TABLE_SPEC', `${name}: total_mm 는 10~600 입니다(받은 ${got(o.total_mm)})`);
      const sum = w.reduce((s, v) => s + v, 0);
      colW = w.map((x) => Math.max(200, Math.round((x * total) / sum)));
      geometry = true;
    } else if (o.op === 'row_height') {
      const rows = Array.isArray(o.rows) && o.rows.length ? o.rows : rowH.map((_, k) => k);
      if (!rows.every((r) => isInt(r) && r < m.rows)) fail('TABLE_RANGE', `${name}: 줄 번호가 표 밖입니다(0..${m.rows - 1} — 받은 ${rows.filter((r) => !(isInt(r) && r < m.rows)).map(got).join('·')})`);
      if (!(typeof o.height_mm === 'number' && o.height_mm >= 1 && o.height_mm <= 300)) fail('TABLE_SPEC', `${name}: height_mm 는 1~300 입니다(받은 ${got(o.height_mm)})`);
      for (const r of rows) rowH[r] = Math.round(o.height_mm * MM);
      geometry = true;
    } else if (o.op === 'cell_align') {
      const { r0, r1, c0, c1 } = rangeOf(m, o.range, name);
      if (!['TOP', 'CENTER', 'BOTTOM'].includes(o.vert_align)) fail('TABLE_SPEC', `${name}: vert_align 은 TOP·CENTER·BOTTOM 입니다(받은 ${got(o.vert_align)})`);
      for (const c of m.cells) {
        if (!(c.row <= r1 && c.row + c.rowSpan - 1 >= r0 && c.col <= c1 && c.col + c.colSpan - 1 >= c0)) continue;
        const s = kid(c, 'hp:subList'); if (!s) continue;
        const open = subListOpen(c); s.xml = setAttr(open, 'vertAlign', o.vert_align) + s.xml.slice(open.length);
      }
    } else if (o.op === 'table') {
      let any = false;
      if (o.header_rows != null) {
        if (!Number.isSafeInteger(o.header_rows) || o.header_rows < 0 || o.header_rows > m.rows) fail('TABLE_SPEC', `${name}: header_rows 는 0..${m.rows} 입니다(받은 ${got(o.header_rows)})`);
        for (const c of m.cells) c.open = setAttr(c.open, 'header', c.row < o.header_rows ? '1' : '0');
        any = true;
      }
      if (o.repeat_header != null) { tblOpen = setAttr(tblOpen, 'repeatHeader', o.repeat_header ? '1' : '0'); any = true; }
      if (o.width_mm != null) {
        if (!(o.width_mm >= 10 && o.width_mm <= 600)) fail('TABLE_SPEC', `${name}: width_mm 는 10~600 입니다(받은 ${got(o.width_mm)})`);
        const t = colW.reduce((s, v) => s + v, 0); const want = Math.round(o.width_mm * MM);
        colW = colW.map((w) => Math.max(200, Math.round((w * want) / t))); geometry = true; any = true;
        if (want < t) narrowed = true;
      }
      if (o.treat_as_char != null) { head = head.replace(/<hp:pos\b[^>]*\/>/, (p) => setAttr(p, 'treatAsChar', o.treat_as_char ? '1' : '0')); any = true; }
      if (o.align != null) {
        if (!['LEFT', 'CENTER', 'RIGHT'].includes(o.align)) fail('TABLE_SPEC', `${name}: align 은 LEFT·CENTER·RIGHT 입니다(받은 ${got(o.align)})`);
        head = head.replace(/<hp:pos\b[^>]*\/>/, (p) => setAttr(setAttr(p, 'horzAlign', o.align), 'horzOffset', '0')); any = true;
      }
      if (o.page_break != null) {
        if (!['CELL', 'TABLE', 'NONE'].includes(o.page_break)) fail('TABLE_SPEC', `${name}: page_break 는 CELL(셀 단위로 나눔)·TABLE(나눔)·NONE(나누지 않음) 입니다(받은 ${got(o.page_break)})`);
        tblOpen = setAttr(tblOpen, 'pageBreak', o.page_break); any = true;
      }
      // [hwpx-cowork] 2026-11-27 캡션 자리(caption_position TOP·BOTTOM·LEFT·RIGHT, 옆 캡션의 세로 맞춤 caption_align TOP·CENTER·BOTTOM, 옆 캡션 폭 caption_width_mm).
      // 그 표 자신의 hp:caption(표 머리 — 칸 안 표의 캡션은 건드리지 않는다)의 side·width 와 캡션 목록 vertAlign 만 고치고 캡션 글은 그대로.
      // 위·아래로 두면 목록 vertAlign 은 TOP(한/글 2022 가 다시 저장한 위 캡션과 같다). lastWidth = 위·아래는 표 폭, 옆 캡션은 캡션 폭(한/글 2022 실측 — caption-place.js captionLastWidth).
      // 옆으로 둘 때 표 + 간격 + 캡션 폭이 자리(room — 본문 폭 / 칸 안쪽 폭)를 넘으면 표 폭을 줄여 맞춘다(width_mm 을 함께 주면 그 폭 그대로)
      // [hwpx-cowork] 2026-11-28 캡션 넣기(caption — v3 table_edit, docs/MCP_REDESIGN_2026-11-16.md §26): 캡션 없는 표에 새 캡션 '[표 N] 제목'(번호 자동).
      // 캡션 XML(꼴·번호·문단 모양)은 부르는 쪽(doc.editTable 의 captionXml — 새 표 캡션과 같은 규칙)이 만들고, 여기서는 표 머리의 한/글 자리(바깥 여백 뒤·안 여백 앞)에 넣는다.
      // 같은 op 의 caption_position·caption_align·caption_width_mm 은 아래에서 이 새 캡션에 그대로 적용된다(주지 않으면 꼴의 자리 — 문서 표 캡션 꼴, 옆 캡션 꼴이면 위).
      // 번호 종류가 표(TABLE)가 아니면 표로(캡션 번호가 그 표를 센다 — doc._autoNumberAt). 되돌리기(restoreTableXml)는 고치기 전 머리로 — 캡션째 없어진다
      if (o.caption != null) {
        if (captionIn(head)) fail('TABLE_SPEC', `${name}: 이 표에는 이미 캡션이 있습니다 — 캡션 글은 그 캡션 문단 주소(read 의 캡션 [주소])의 replace 로, 자리는 caption_position 으로 고칩니다`);
        if (typeof captionXml !== 'function') fail('TABLE_SPEC', `${name}: 여기서는 캡션을 새로 넣을 수 없습니다`);
        const capXml = captionXml(String(o.caption), colW.reduce((s, v) => s + v, 0));
        if (!capXml) fail('TABLE_SPEC', `${name}: 캡션 글(caption)이 비었습니다 — 제목만 줍니다(번호 '표 N' 은 자동)`);
        head = insertCaptionHead(head, capXml);
        if (getAttr(tblOpen, 'numberingType') !== 'TABLE') tblOpen = setAttr(tblOpen, 'numberingType', 'TABLE');
        captionAdded = true; captionTouched = true; any = true;
      }
      // [hwpx-cowork] 2026-12-10 번호 셈(numbering — none: 표지·결재란 같은 배치용 표가 '[표 n]' 번호를 차지하지 않게, table: 다시 셈). 캡션 있는 표는 그 캡션 번호가 이 셈이라 빼지 않는다
      // [hwpx-cowork] 2026-12-21 picture: 표 자체를 그림 번호로(사용자 지시 — 그림 둘을 넣은 표를 '그림 n' 으로 세는 문서). 한/글 2022 실측(artifacts/toc-levels-20261221/hangul/m2):
      // 번호 종류를 바꾸면 그 개체가 새 종류의 차례로 번호를 받고(캡션 없는 개체도 번호를 먹는다), 캡션 자동 번호의 numType 은 그대로 둔다 — 편집기 엔진이 같은 번호를
      // 보이게 이 표 자신의 캡션 자동 번호 numType 도 새 종류로 맞춘다(캡션 글 '[표' 같은 라벨은 글이라 그대로 — 같은 호출의 replace 로 고친다)
      if (o.numbering != null) {
        if (!['none', 'table', 'picture'].includes(o.numbering)) fail('TABLE_SPEC', `${name}: numbering 은 none·table·picture 입니다(받은 ${got(o.numbering)})`);
        if (o.numbering === 'none' && (captionIn(head) || o.caption != null)) fail('TABLE_SPEC', `${name}: 캡션이 있는 표는 번호 셈을 뺄 수 없습니다(캡션의 [표 n] 이 이 셈이다) — 캡션 없는 배치용 표에 주거나, 표를 그림으로 세려면 numbering:'picture'`);
        const type = o.numbering === 'none' ? 'NONE' : o.numbering === 'picture' ? 'PICTURE' : 'TABLE';
        tblOpen = setAttr(tblOpen, 'numberingType', type); any = true;
        if (type !== 'NONE' && captionIn(head)) head = head.replace(/<hp:caption\b[\s\S]*?<\/hp:caption>/, (seg) => seg.replace(/(<hp:autoNum\b[^>]*\bnumType=")(TABLE|PICTURE)(")/g, `$1${type}$3`));
        // [hwpx-cowork] 2026-12-25 같은 제안에서 방금 만든 표(새 table op 의 edits — pictureCaption 을 준 때만)를 그림 번호로 바꾸면 캡션도 문서의 그림 캡션 꼴('[그림 n] 제목'·그림 캡션
        // 자리·스타일)로 다시 짓는다. 그 캡션은 서버가 방금 표 꼴로 지은 것이라 사람·AI 가 적은 글이 아니다 — 있는 표의 캡션 글은 위 주석대로 그대로 둔다(같은 호출의 replace 로 고친다).
        // 새 표는 반영 전이라 캡션 문단 주소가 없어 replace 로 고칠 수도 없었다(운영 실험 12-24 E3: 두 실행기 모두 도식 표를 그림 번호·아래 캡션으로 두려다 거절됐다)
        if (type === 'PICTURE' && typeof pictureCaption === 'function' && captionIn(head)) {
          const capXml = pictureCaption(colW.reduce((s, v) => s + v, 0));
          if (capXml) { head = head.replace(/<hp:caption\b[\s\S]*?<\/hp:caption>/, () => capXml); captionTouched = true; }
        }
      }
      if (o.caption_position != null || o.caption_align != null || o.caption_width_mm != null) {
        const cap = captionIn(head);
        if (!cap) fail('TABLE_SPEC', `${name}: 이 표에는 캡션이 없습니다 — 캡션을 새로 넣으려면 같은 {op:'table'} 에 caption:'제목'(번호는 자동)을 함께 줍니다`);
        if (o.caption_position != null && !CAPTION_SIDES.includes(o.caption_position)) fail('TABLE_SPEC', `${name}: caption_position 은 ${CAPTION_SIDES.join('·')} 입니다(받은 ${got(o.caption_position)})`);
        if (o.caption_align != null && !CAPTION_ALIGNS.includes(o.caption_align)) fail('TABLE_SPEC', `${name}: caption_align 은 ${CAPTION_ALIGNS.join('·')} 입니다(받은 ${got(o.caption_align)})`);
        const side = o.caption_position ?? cap.placement.side;
        if (o.caption_align != null && !isSideCaption(side)) fail('TABLE_SPEC', `${name}: caption_align(세로 맞춤)은 왼쪽·오른쪽 캡션에만 씁니다(이 표의 캡션 자리 ${side}${o.caption_position == null ? '(지금 자리)' : ''} — 위·아래 캡션의 가로 정렬은 캡션 문단 정렬 — format)`);
        if (o.caption_width_mm != null && !(o.caption_width_mm >= 5 && o.caption_width_mm <= 200)) fail('TABLE_SPEC', `${name}: caption_width_mm 는 5~200 입니다(받은 ${got(o.caption_width_mm)})`);
        const align = isSideCaption(side) ? (o.caption_align ?? (isSideCaption(cap.placement.side) ? cap.placement.align : 'TOP')) : 'TOP';
        const capW = o.caption_width_mm != null ? Math.round(o.caption_width_mm * MM) : cap.placement.width;
        let open = setAttr(cap.tag, 'side', side);
        if (o.caption_width_mm != null) open = setAttr(open, 'width', capW);
        // 머리의 첫 hp:caption 이 이 표 자신의 캡션이다(칸 안 표는 hp:tr 뒤에 있어 머리에 없다)
        const at = head.indexOf(cap.tag); let end = at + cap.tag.length; let seg = open;
        if (cap.subList) { const sAt = head.indexOf(cap.subList, end); seg = open + head.slice(end, sAt) + setAttr(cap.subList, 'vertAlign', align); end = sAt + cap.subList.length; }
        head = head.slice(0, at) + seg + head.slice(end);
        if (isSideCaption(side) && o.width_mm == null && Number.isFinite(room) && room > 0) {
          const t = colW.reduce((s, v) => s + v, 0); const gap = cap.placement.gap;
          if (t + gap + capW > room) {
            const want = room - gap - capW;
            if (want < 200 * m.cols) fail('TABLE_SPEC', `${name}: 캡션(폭 ${(capW / MM).toFixed(1)}mm)을 옆에 두면 표가 들어갈 자리가 없습니다(자리 ${(room / MM).toFixed(1)}mm) — caption_width_mm 로 캡션 폭을 줄이거나 위·아래에 두세요`);
            colW = colW.map((w) => Math.max(200, Math.floor((w * want) / t))); geometry = true; narrowed = true;
            extraLabels.push(`캡션이 들어가게 표 폭 ${(t / MM).toFixed(1)} → ${(colW.reduce((s, v) => s + v, 0) / MM).toFixed(1)}mm`);
          }
        }
        captionTouched = true; any = true;
      }
      if (!any) fail('TABLE_SPEC', `${name}: 바꿀 표 속성(header_rows·repeat_header·width_mm·treat_as_char·align·page_break·caption·numbering·caption_position·caption_align·caption_width_mm)이 없습니다(받은 열쇠: ${Object.keys(o).filter((k) => k !== 'op').join('·') || '없음'})`);
    }
    done.push(opLabel(o));
    if (extraLabels.length) done.push(...extraLabels.splice(0));
  });
  // [hwpx-cowork] 2026-11-04 칸이 하나도 시작하지 않는 줄(줄 전체를 합친 뒤 등)은 없앤다 — 한/글 2022 는 빈 <hp:tr/> 이 든 표를 열지 않고,
  // 한/글 자신은 두 줄 전체를 합치면 그 줄을 없애 rowCnt 를 줄이고 합친 칸 rowSpan 을 줄이며 높이는 두 줄 합으로 둔다(5차 save 실측 hg-merge.py).
  if (compactRows(m, rowH)) geometry = true;
  // 다시 쓰기: 줄마다 그 줄에서 시작하는 칸(칸 차례), 셀 주소·합침·크기를 격자에서
  const total = colW.reduce((s, v) => s + v, 0); const height = rowH.reduce((s, v) => s + v, 0);
  const sum = (arr, a, n) => arr.slice(a, a + n).reduce((s, v) => s + v, 0);
  // [hwpx-cowork] 2026-11-27 표 속성(table op — width_mm·옆 캡션 맞춤)으로 표가 좁아지면 칸 안 표가 줄어든 칸을 넘지 않게 함께 줄인다(그 안의 표도 차례로).
  // 넘지 않는 칸 안 표는 그대로 둔다
  const inMargin = (/<hp:inMargin\b[^>]*\/>/.exec(m.head) || [null])[0];
  let fitted = 0;
  const cellXml = (c) => {
    const kids = c.kids.map((k) => {
      if (k.name === 'hp:cellAddr') return { ...k, xml: setAttr(setAttr(k.xml, 'colAddr', c.col), 'rowAddr', c.row) };
      if (k.name === 'hp:cellSpan') return { ...k, xml: setAttr(setAttr(k.xml, 'colSpan', c.colSpan), 'rowSpan', c.rowSpan) };
      if (k.name === 'hp:cellSz' && geometry) return { ...k, xml: setAttr(setAttr(k.xml, 'width', sum(colW, c.col, c.colSpan)), 'height', sum(rowH, c.row, c.rowSpan)) };
      if (k.name === 'hp:subList' && narrowed && k.xml.includes('<hp:tbl')) {
        const res = fitNestedTables(k.xml, cellInnerWidth({ ...c, width: sum(colW, c.col, c.colSpan) }, inMargin), header);
        fitted += res.count; return { ...k, xml: res.xml };
      }
      return k;
    });
    let body = kids.map((k) => k.xml).join('');
    // 크기가 바뀐 칸의 줄 정보(linesegarray — 옛 폭)는 지워 한/글·편집기가 다시 재게 한다
    if (geometry) body = body.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '').replace(/<hp:linesegarray\/>/g, '');
    return `${c.open}${body}</hp:tc>`;
  };
  const trs = [];
  for (let r = 0; r < m.rows; r++) {
    const row = m.cells.filter((c) => c.row === r).sort((a, b) => a.col - b.col);
    trs.push(row.length ? `<hp:tr>${row.map(cellXml).join('')}</hp:tr>` : '<hp:tr/>');
  }
  if (fitted) done.push(`칸 안 표 ${fitted}개를 줄어든 칸 폭에 맞춤`);
  if (geometry) {
    tblOpen = setAttr(setAttr(tblOpen, 'rowCnt', m.rows), 'colCnt', m.cols);
    head = head.replace(/<hp:sz\b[^>]*\/>/, (s) => setAttr(setAttr(s, 'width', total), 'height', height))
      .replace(/<hp:caption\b[^>]*>/, (c) => fitCaptionLastWidth(c, total));   // [hwpx-cowork] 2026-11-27 옆 캡션은 캡션 폭(한/글 2022 실측)
  } else if (captionTouched) head = head.replace(/<hp:caption\b[^>]*>/, (c) => fitCaptionLastWidth(c, total));
  const out = `${tblOpen}${head}${trs.join('')}${m.tail}`;
  // 되돌리기 기록: 고친 뒤 표 뼈대 지문(칸 글·캡션 글은 뺀다 — 그새 작업 기록 메모·칸 글이 바뀌어도 되돌린다)과 고친 뒤 칸 → 원래 칸 번호
  // [hwpx-cowork] 칸 문단을 다시 짠 칸은 origins 에서 뺀다(그 칸은 고치기 전 글로 되돌린다) — 대신 고친 뒤의 칸 글 지문(cells)을 남겨, 그새 그 칸이 다시 바뀌었으면
  // 되돌리지 않는다(restoreTableXml — 고친 글을 버리지 않게)
  const origins = m.cells.filter((c) => c.orig != null && !retexted.has(c)).map((c) => [c.row, c.col, c.orig]);
  const cells = [...retexted.keys()].filter((c) => m.cells.includes(c)).map((c) => [c.row, c.col, cellSignature(c)]);
  return { xml: out, rows: m.rows, cols: m.cols, labels: done, geometry, ...(captionAdded ? { captionAdded: true } : {}), undo: { skeleton: tableSkeletonHash(out), origins, ...(cells.length ? { cells } : {}) },
    ...(retexted.size ? { relayout: true, stamps, ...(ops.every((o) => CELL_OPS.includes(o.op)) ? { cellMoves } : {}) } : {}),
    ...(cellFormats.length ? { cellFormats } : {}) };
}

/** [hwpx-cowork] 2026-12-02 표 XML 의 칸 글 지문들(되돌리기 기록 undo.cells 를 칸 서식을 입힌 뒤 다시 잴 때) — cells = [[row, col], …] → [[row, col, 지문], …] */
export function tableCellSignatures(xml, cells) {
  const m = parseTable(xml);
  return cells.map(([r, c]) => { const cell = m.cells.find((x) => x.row === r && x.col === c); return [r, c, cell ? cellSignature(cell) : '']; });
}

/**
 * [hwpx-cowork] 2026-11-28 표 머리(여는 태그 뒤 ~ 첫 hp:tr 앞)에 새 캡션(hp:caption)을 넣는다 — 한/글이 저장하는 차례 그대로
 * hp:sz · hp:pos · hp:outMargin · hp:caption · hp:inMargin(한/글 2022 가 다시 저장한 표 — tests/helpers/caption-nested-doc.mjs 의 표와 같은 꼴)
 */
function insertCaptionHead(head, capXml) {
  const om = /<hp:outMargin\b[^>]*\/>/.exec(head);
  if (om) return head.slice(0, om.index + om[0].length) + capXml + head.slice(om.index + om[0].length);
  const im = head.indexOf('<hp:inMargin');
  return im >= 0 ? head.slice(0, im) + capXml + head.slice(im) : head + capXml;
}

/**
 * [hwpx-cowork] 2026-11-27 칸 subList XML 안의 바로 아래 표(칸 문단에 든 표 — 그 표 안의 표는 그 표가 맞춘다)가 칸 안쪽 폭 inner 를 넘으면
 * (표 폭 + 옆 캡션 간격·폭 + 바깥 왼·오른 여백) 표 폭을 줄여 맞춘다(열 폭은 비율대로 — table op width_mm 와 같은 길이라 그 표의 칸 안 표도 차례로 맞는다).
 * → { xml, count(줄인 표 수 — 안쪽 표 포함 안 함) }
 */
function fitNestedTables(xml, inner, header) {
  const spans = []; let depth = 0; let start = null;
  for (const t of scan(xml)) {
    if (t.name !== 'hp:tbl' || t.type === 'selfclose') continue;
    if (t.type === 'open') { if (depth === 0) start = t.start; depth++; } else if (--depth === 0 && start != null) { spans.push([start, t.end]); start = null; }
  }
  let out = ''; let last = 0; let count = 0;
  for (const [s, e] of spans) {
    let tx = xml.slice(s, e);
    const h = tx.slice(0, Math.max(0, tx.indexOf('<hp:tr')));
    const w = int(getAttr((/<hp:sz\b[^>]*>/.exec(h) || [''])[0], 'width'));
    const om = (/<hp:outMargin\b[^>]*>/.exec(h) || [''])[0];
    const cap = captionIn(h); const side = cap && isSideCaption(cap.placement.side) ? cap.placement.gap + cap.placement.width : 0;
    const room = inner - int(getAttr(om, 'left')) - int(getAttr(om, 'right'));
    const want = room - side - 10;   // 열마다 반올림해도 넘지 않게 10HU 남긴다
    if (w > 0 && w + side > room && want >= 10 * MM) {
      try { tx = editTableXml(tx, [{ op: 'table', width_mm: want / MM }], { header, room }).xml; count++; } catch { /* 줄일 수 없는 표는 그대로 */ }
    }
    out += xml.slice(last, s) + tx; last = e;
  }
  return { xml: out + xml.slice(last), count };
}

/** [hwpx-cowork] 2026-11-04 칸이 시작하지 않는 줄을 없앤다(그 줄 높이는 바로 위 남는 줄에 더하고, 그 줄을 지나던 칸의 rowSpan 을 줄인다). 바꿨으면 true */
function compactRows(m, rowH) {
  const used = [...new Set(m.cells.map((c) => c.row))].filter((r) => r < m.rows).sort((a, b) => a - b);
  if (!used.length || used.length === m.rows) return false;
  const h = used.map(() => 0);
  for (let r = 0, k = 0; r < m.rows; r++) { while (k + 1 < used.length && used[k + 1] <= r) k++; h[k] += rowH[r] || 0; }
  for (const c of m.cells) {
    const end = c.row + c.rowSpan;
    c.rowSpan = Math.max(1, used.filter((r) => r >= c.row && r < end).length);
    c.row = used.indexOf(c.row);
  }
  rowH.splice(0, rowH.length, ...h);
  m.rows = used.length;
  return true;
}

/** 표 뼈대 지문: 표·캡션 여는 태그, 표 크기·위치, 칸마다 주소·합침·크기·여는 태그(테두리 번호) — 칸 글·캡션 글은 뺀다 */
export function tableSkeletonHash(xml) {
  return skeletonHashOf(parseTable(xml), true);
}

// [hwpx-cowork] 2026-11-27 정규식 고침(사용자 지시): 예전 코드는 '<hp:caption' 뒤 \b 자리에 백스페이스 글자(U+0008)가 들어 있어 캡션을 한 번도 잡지 못했다 —
// 뼈대 지문에 캡션 글이 섞였고(표를 고친 뒤 캡션 글만 고쳐도 되돌리기가 STALE), 되돌리기는 캡션 전체(글 포함)를 고치기 전으로 돌렸다.
// 이미 저장된 제안의 지문(tableUndo.skeleton)은 예전 셈(캡션 글을 빼지 않은 머리)이므로 되돌리기는 두 셈을 모두 받는다
/** 예전 셈의 뼈대 지문(캡션 글까지 든 머리) — 되돌리기 호환 확인용(tests/mcp_caption_position.test.mjs) */
export function tableSkeletonHashLegacy(xml) { return skeletonHashOf(parseTable(xml), false); }
function skeletonHashOf(m, stripCaption) {
  const head = stripCaption ? m.head.replace(/(<hp:caption\b[^>]*>)[\s\S]*?<\/hp:caption>/, '$1') : m.head;
  const cells = m.cells.map((c) => [c.row, c.col, c.rowSpan, c.colSpan, c.width, c.height, c.open, subListOpen(c)]);
  return tableHash(JSON.stringify([m.open, head, m.rows, m.cols, cells]));
}

/**
 * 표 고치기 되돌리기: 지금 표(current)의 뼈대가 고친 뒤 그대로(undo.skeleton)일 때만 고치기 전 표(before)로 — 원래 칸 글은 지금 칸 글로(그새 고친 글·
 * 메모를 살린다 — 지운 칸·합친 칸은 고치기 전 글), 캡션은 글은 지금 것·모양(여는 태그 side·width·gap·lastWidth 와 목록 vertAlign)은 고치기 전 것. 뼈대가 바뀌었으면 STALE
 */
export function restoreTableXml(current, before, undo) {
  const cur = parseTable(current);
  if (!undo?.skeleton || (skeletonHashOf(cur, true) !== undo.skeleton && skeletonHashOf(cur, false) !== undo.skeleton)) fail('STALE', '표를 고친 뒤 표 구조·모양이 다시 바뀌어 되돌릴 수 없습니다');
  const old = parseTable(before);
  const at = new Map(cur.cells.map((c) => [`${c.row},${c.col}`, c]));
  // [hwpx-cowork] 칸 문단을 다시 짠 칸(undo.cells)은 고치기 전 글로 되돌린다 — 그새 그 칸의 글·모양이 다시 바뀌었으면 되돌리지 않는다(뒤에 고친 글을 버리지 않는다)
  for (const [r, c, sig] of undo.cells || []) {
    const now = at.get(`${r},${c}`);
    if (!now || cellSignature(now) !== sig) fail('STALE', `표 칸(${r}, ${c})의 문단을 고친 뒤 그 칸이 다시 바뀌어 되돌릴 수 없습니다`);
  }
  for (const [r, c, i] of undo.origins || []) {
    const now = at.get(`${r},${c}`); const was = old.cells[i];
    const sub = now && kid(now, 'hp:subList'); const target = was && kid(was, 'hp:subList');
    if (sub && target) target.xml = sub.xml;
  }
  let head = old.head;
  const capNow = /<hp:caption\b[\s\S]*?<\/hp:caption>/.exec(cur.head); const capOld = /<hp:caption\b[^>]*>/.exec(old.head);
  if (capNow && capOld) {
    const oldSub = (/<hp:caption\b[^>]*>\s*(<hp:subList\b[^>]*>)/.exec(old.head) || [])[1];
    let now = capOld[0] + capNow[0].slice(/^<hp:caption\b[^>]*>/.exec(capNow[0])[0].length);
    if (oldSub) now = now.replace(/^(<hp:caption\b[^>]*>\s*)<hp:subList\b[^>]*>/, (w, a) => a + oldSub);
    head = head.replace(/<hp:caption\b[\s\S]*?<\/hp:caption>/, () => now);
  }
  const trs = [];
  for (let r = 0; r < old.rows; r++) {
    const row = old.cells.filter((c) => c.row === r);
    trs.push(row.length ? `<hp:tr>${row.map((c) => `${c.open}${c.kids.map((k) => k.xml).join('')}</hp:tc>`).join('')}</hp:tr>` : '<hp:tr/>');
  }
  return `${old.open}${head}${trs.join('')}${old.tail}`;
}
