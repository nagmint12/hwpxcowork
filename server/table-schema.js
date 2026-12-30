// 표 고치기(propose_table_edit · 서버 AI tableEdits) 입력 — 엔진 engine/table-edit.js 의 ops 와 같은 꼴. null 은 '지정 안 함'.
// 한 객체에 op 와 그 op 가 쓰는 칸만 준다(엄격 구조화 출력이 쓰기 쉽게 평평한 객체 하나). 칸 번호(row·col)는 0부터 — get_request 의 tables[].cells 와 같다.
import { z } from 'zod';
import { TABLE_OPS, LINE_TYPES, BORDER_SIDES } from '../engine/table-edit.js';
import { agencySkillOn } from './agency-flag.js';

const n0 = z.number().int().min(0);
const opt = (s) => s.nullish();
export const TableRangeSchema = z.object({
  row_from: opt(n0), row_to: opt(n0), col_from: opt(n0), col_to: opt(n0),
}).strict().describe('칸 범위(포함, 0부터). 생략한 쪽은 표 끝까지 — 범위 전체를 생략하면 표 전체');
export const TableOpSchema = z.object({
  op: z.enum(TABLE_OPS).describe('delete_rows 줄 지우기 · delete_cols 칸 지우기 · insert_rows 줄 넣기 · insert_cols 칸 넣기 · merge 셀 합치기 · unmerge 합친 셀 나누기 · border 테두리 · fill 배경색 · col_widths 칸 너비 · row_height 줄 높이 · cell_align 셀 세로 정렬 · table 표 속성'),
  rows: opt(z.array(n0).max(200)).describe('delete_rows: 지울 줄 번호들 / row_height: 높이를 바꿀 줄(생략하면 모두)'),
  cols: opt(z.array(n0).max(60)).describe('delete_cols: 지울 칸 번호들'),
  row: opt(n0).describe('insert_rows: 기준 줄 / unmerge: 나눌 셀의 줄'),
  col: opt(n0).describe('insert_cols: 기준 칸 / unmerge: 나눌 셀의 칸'),
  count: opt(z.number().int().min(1).max(50)).describe('insert_*: 넣을 개수(기본 1 — values 를 주면 그 줄·칸 수)'),
  position: opt(z.enum(['above', 'below', 'left', 'right'])).describe('insert_rows: below(기본)·above / insert_cols: right(기본)·left'),
  keep_width: opt(z.boolean()).describe('delete_cols·insert_cols: 표 전체 폭 유지(기본 true — 남은 칸 너비를 비율대로 늘리거나 줄임)'),
  values: opt(z.array(z.array(z.string().max(500)).max(60)).max(50)).describe('insert_rows·insert_cols: 넣는 줄(칸)의 칸 글 — values[j][k] = j 번째 새 줄의 k 번째 칸(새 칸이면 k 번째 줄), 번호는 이 op 를 적용한 뒤의 표 칸 번호(0부터). 합계 줄처럼 새 줄과 그 글을 한 번에 넣는다(새 줄의 칸은 같은 호출의 replace 로 채울 수 없다)'),   // [hwpx-cowork] 2026-12-11 오류 자리: 옛 도구 이름 → v3 길
  range: opt(TableRangeSchema).describe('merge·border·fill·cell_align 의 칸 범위'),
  sides: opt(z.array(z.enum(BORDER_SIDES)).max(9)).describe('border: top·bottom·left·right = 범위 바깥 위·아래·왼쪽·오른쪽 선, inner_h 안쪽 가로선, inner_v 안쪽 세로선, outer = 바깥 넷, inner = 안쪽 모두, all = 모두(기본)'),
  line: opt(z.object({
    type: opt(z.enum(LINE_TYPES)).describe('선 종류(NONE = 선 없앰, SOLID 실선, DOUBLE_SLIM 이중선 …). 생략하면 지금 종류(선이 없던 곳은 실선)'),
    width_mm: opt(z.number().min(0.1).max(5)).describe('선 굵기 mm(한/글 목록 0.1·0.12·0.15·0.2·0.25·0.3·0.4·0.5·0.6·0.7·1.0 … 가운데 가까운 값). 생략하면 지금 굵기'),
    color: opt(z.string().regex(/^#[0-9a-fA-F]{6}$/)).describe('선 색 #RRGGBB. 생략하면 지금 색'),
  }).strict()).describe('border: 바꿀 선 모양(준 것만 바뀐다)'),
  color: opt(z.string().regex(/^(#[0-9a-fA-F]{6}|none)$/)).describe('fill: 배경색 #RRGGBB, none = 배경 없앰'),
  widths: opt(z.array(z.number().positive()).max(60)).describe('col_widths: 칸마다 너비 비율(칸 수만큼, 예: [1,2,4])'),
  total_mm: opt(z.number().min(10).max(600)).describe('col_widths: 표 전체 폭 mm(생략하면 지금 폭)'),
  height_mm: opt(z.number().min(1).max(300)).describe('row_height: 줄 높이 mm(최소 높이 — 글이 많으면 한/글이 늘린다)'),
  vert_align: opt(z.enum(['TOP', 'CENTER', 'BOTTOM'])).describe('cell_align: 셀 안 세로 정렬'),
  header_rows: opt(z.number().int().min(0).max(20)).describe('table: 제목 줄(머리행) 수 — 그 줄 셀을 제목 셀로'),
  repeat_header: opt(z.boolean()).describe('table: 쪽이 넘어가면 제목 줄 반복'),
  width_mm: opt(z.number().min(10).max(600)).describe('table: 표 전체 폭 mm(칸 너비는 비율대로)'),
  align: opt(z.enum(['LEFT', 'CENTER', 'RIGHT'])).describe('table: 표 가로 위치(본문 기준). 글자처럼 표는 표를 품은 문단 정렬도 함께 변경'),
  treat_as_char: opt(z.boolean()).describe('table: 글자처럼 취급'),
  page_break: opt(z.enum(['CELL', 'TABLE', 'NONE'])).describe('table: 쪽 경계에서 CELL 셀 단위로 나눔 · TABLE 나눔 · NONE 나누지 않음'),
}).strict();

/**
 * [hwpx-cowork] 2026-11-27 캡션 자리(v3 실험 연결의 table_edit 만 — 예전 연결·v2 의 도구 꼴 TableOpSchema 는 그대로). engine/table-edit.js 의 table op 가 받는다.
 * 서비스 검사(normalizeTableOps)는 이 꼴로 받는다 — v1·v2 도구 꼴이 먼저 거절하므로 그 연결에서는 들어오지 않는다
 */
export const TableOpSchemaV3 = TableOpSchema.extend({
  // [hwpx-cowork] 2026-11-28 캡션 넣기(§26 — engine/table-edit.js 의 table op caption, 꼴은 engine/doc.js _tableCaptionFactory)
  caption: opt(z.string().min(1).max(500)).describe("table: 캡션 글(제목만 — 번호 '[표 N]' 은 자동). 캡션 없는 표에 새로 넣는다(칸 안 표도) — 자리는 같은 op 의 caption_position(생략하면 문서 표 캡션 꼴, 보통 위). 있는 캡션의 글은 그 캡션 문단 [주소]의 replace"),
  caption_position: opt(z.enum(['TOP', 'BOTTOM', 'LEFT', 'RIGHT'])).describe("table: 캡션 자리 — TOP 위 · BOTTOM 아래 · LEFT 왼쪽 · RIGHT 오른쪽(그 표 자신의 캡션, 칸 안 표도 그 표 열쇠로). read 의 '캡션(위치: …)'이 지금 자리 — 캡션이 없는 표는 caption 을 함께 주면 새 캡션을 그 자리에"),
  caption_align: opt(z.enum(['TOP', 'CENTER', 'BOTTOM'])).describe('table: 왼쪽·오른쪽 캡션의 세로 맞춤(왼쪽 위·오른쪽 아래 등). 생략하면 지금 맞춤, 위·아래에서 옆으로 옮기면 TOP'),
  caption_width_mm: opt(z.number().min(5).max(200)).describe('table: 왼쪽·오른쪽 캡션의 폭 mm(생략하면 지금 폭 — 보통 30). 옆 캡션이 자리를 넘으면 서버가 표 폭을 줄여 맞춘다'),
}).strict();

/**
 * [hwpx-cowork] 2026-12-03 기관 서식 skill(켬일 때만 — 꺼지면 도구 꼴·검사 글이 기능 전과 같다): fill 의 그러데이션(engine/table-edit.js gradientSpec).
 * 제목 상자·장 머리 띠처럼 색이 이어지는 칸(한/글 hc:gradation)
 */
// [hwpx-cowork] 2026-12-04 배경을 읽고 쓰는 두 v3 경로에서 단계·중심·투명도까지 같은 꼴로 보존한다.
export const GradientSchema = z.object({
  type: opt(z.enum(['LINEAR', 'RADIAL', 'CONICAL', 'SQUARE'])), angle: opt(z.number().min(0).max(359)),
  colors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).min(2).max(8),
  center_x: opt(z.number().min(0).max(100)), center_y: opt(z.number().min(0).max(100)),
  step: opt(z.number().int().min(1).max(255)), step_center: opt(z.number().int().min(0).max(100)), alpha: opt(z.number().int().min(0).max(255)),
}).strict();
export const TableOpSchemaAgency = TableOpSchemaV3.extend({
  gradient: opt(GradientSchema).describe("fill: 그러데이션 {colors:['#3057B9','#A0B4E6'], type?, angle?}"),
  // [hwpx-cowork] 2026-12-04 있는 표에 꼴 입히기(줄·칸·글 그대로) — {name}·{skeleton}(skill 첨부 — 문서에 지정한 skill 이면 attachment_id 생략) 또는 꼴 JSON. 서버가 꼴 JSON 으로 풀어 둔다
  op: z.enum([...TABLE_OPS, 'look']).describe('… · look 있는 표에 꼴 입히기'),
  look: opt(z.record(z.string(), z.unknown())).describe("look: {attachment_id?, name:'표 꼴 이름'} | {attachment_id?, skeleton:'뼈대 이름'} | 꼴 JSON(read view='guide' id='look')"),
  // [hwpx-cowork] 2026-12-10 배치용 표(표지·결재란 — 캡션 없음)가 표 번호를 차지하지 않게(engine/table-edit.js table op numbering)
  numbering: opt(z.enum(['none', 'table', 'picture'])).describe("table: 번호 종류 — none 번호를 세지 않는 배치용 표(캡션 없는 표만) · table 표 번호 · picture 표 자체를 그림 번호로(그림을 담은 표를 '그림 n' 으로 셀 때)"),
}).strict();

/**
 * [hwpx-cowork] 칸 문단 다시 짜기(2026-11-19 — engine/table-edit.js CELL_OPS·rebuildCell, docs/MCP_REDESIGN_2026-11-16.md §17).
 * 새 MCP 연결(server/mcp2/ops.js)이 칸 통째로 다시 쓰기·칸 안 문단 넣기·지우기를 이 op 로 풀어 표 고치기 제안으로 낸다. 도구 입력 꼴(TableOpSchema)에는 싣지 않는다 —
 * 예전 연결의 propose_table_edit·새 연결의 table_edit 도구 꼴은 그대로다(모델은 replace·insert·delete_paragraphs 를 쓴다).
 * count = 제안할 때 그 칸의 문단 수, paragraphs = 새 문단 차례({keep:k} 지금 k 번째 문단 그대로 · {text, like?, near?} 새 문단 — like = 모양을 따를 문단,
 * near = 같은 글머리의 문단을 고를 때 가까움을 재는 자리), expect = 사라질 문단의 글 지문(제안할 때 서버가 적는다)
 */
// [hwpx-cowork] 2026-12-02 칸 문단도 본문 문단과 같은 일(사용자 지시): 서식 글(format·runs — 본문 넣기와 같은 꼴)·단위 줄·주석 문단(attach), 칸 안 새 그림
// (figure — 문서 첨부 그림, svg 는 MCP 가 PNG 첨부로 바꿔 둔다)·차트(chart — 서버가 정리한 차트 명세)와 표·그림·차트 주석(notes). objects = 개체가 든 문단도 지운다(v3)
const anyObject = z.record(z.string(), z.unknown());
const noteText = opt(z.string().max(20000));
export const CellParagraphsOpSchema = z.object({
  op: z.literal('cell_paragraphs'), row: n0, col: n0, count: z.number().int().min(1).max(5000),
  paragraphs: z.array(z.union([z.object({ keep: n0 }).strict(),
    z.object({ text: z.string().max(20000), like: opt(n0), near: opt(n0), format: opt(anyObject), styleName: opt(z.string().max(160)), runs: opt(z.array(anyObject).max(1000)), attach: opt(z.enum(['unit', 'notes'])) }).strict(),   // styleName: 2026-12-22 늦은 스타일(server/service.js _lateCellOps 가 번호로 바꿔 엔진에 넘긴다)
    // 칸 안 새 표(2026-11-20 §22 — engine/doc.js _cellTableFactory): 표만 든 문단. near = 문단·글자 모양을 따를 칸 문단(넣을 자리)
    z.object({ table: z.object({ rows: z.array(z.array(z.string().max(2000)).min(1).max(30)).min(1).max(200), headerRows: opt(z.number().int().min(0).max(200)),
      merges: opt(z.array(z.string().regex(/^r\d+c\d+:r\d+c\d+$/)).max(500)), like: opt(z.string().min(1).max(200)),
      caption: opt(z.string().max(500)),
      // [hwpx-cowork] 2026-12-15 칸 안 새 표도 본문 새 표처럼 꼴(look — 풀린 꼴 JSON, 도식 표 포함)·합계 줄·뒤 고치기(edits)·꼴 그림 첨부(pictureAids) — engine/doc.js editTable 의 cellLooks
      look: opt(anyObject), totalRow: opt(z.boolean()), edits: opt(z.array(anyObject).min(1).max(2000)), pictureAids: opt(z.record(z.string(), z.string().max(200))) }).strict(), near: opt(n0), notes: noteText }).strict(),   // caption: 2026-11-27 칸 안 새 표의 캡션(v3 — 꼴은 like 표 그대로)
    // 칸 안 새 그림·차트(2026-12-02 — engine/doc.js _cellObjectMakers)
    z.object({ figure: z.object({ aid: z.string().min(1).max(200), caption: opt(z.string().max(500)), widthMm: opt(z.number().min(5).max(300)), fit: opt(z.boolean()), svgAid: opt(z.string().max(200)) }).strict(),
      near: opt(n0), notes: noteText }).strict(),
    z.object({ chart: z.object({ spec: anyObject, sourceTable: opt(anyObject), sourceHash: opt(z.string().max(128)), caption: opt(z.string().max(500)),
      widthMm: opt(z.number().min(5).max(300)), heightMm: opt(z.number().min(5).max(300)) }).strict(), near: opt(n0), notes: noteText }).strict()])).min(1).max(500),
  objects: opt(z.boolean()),
  expect: opt(z.array(z.string().max(64)).max(5000)),
}).strict();

/** null·빈 값을 뺀 ops(엔진에 넘길 꼴) */
// [hwpx-cowork] 2026-12-30 줄·칸을 가리키는 인자는 op 마다 다르다(row_height·delete_rows 는 rows, insert_rows 는 row, fill·border·cell_align 은 range). 다른 op 의 것을 주면
// 조용히 버려 row_height {row:1} 이 표의 모든 줄을 늘렸다(클라우드 실험) → 뜻이 하나로 정해지면 맞춰 받고, 아니면 어떤 인자를 쓰는지 알리며 거절한다
const WHERE = { delete_rows: ['rows'], delete_cols: ['cols'], insert_rows: ['row'], insert_cols: ['col'], merge: ['range'], unmerge: ['row', 'col'], border: ['range'], fill: ['range'], cell_align: ['range'], row_height: ['rows'], col_widths: [], table: [], look: [] };
export function fitTableOp(o, i = 0) {
  const uses = o && typeof o === 'object' ? WHERE[o.op] : null; if (!uses) return o;
  // 빈 배열·값이 모두 null 인 범위는 '지정 안 함'. 숫자·배열·범위의 꼴이 틀린 값은 맞추지 않고 그대로 두어 스키마가 거절하게 한다(rows:2 를 맞추다 표 전체가 칠해질 뻔했다)
  const has = (k) => o[k] != null && !(Array.isArray(o[k]) && !o[k].length) && !(k === 'range' && typeof o[k] === 'object' && Object.values(o[k]).every((v) => v == null));
  const int = Number.isInteger; const ok = { row: int, col: int, rows: (v) => Array.isArray(v) && v.every(int), cols: (v) => Array.isArray(v) && v.every(int), range: (v) => typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => x == null || int(x)) };
  const given = Object.keys(ok).filter(has); const stray = given.filter((k) => !uses.includes(k)); if (!stray.length || given.some((k) => !ok[k](o[k]))) return o;
  const refuse = (why = '') => { throw new z.ZodError([{ code: 'custom', path: [i, stray[0]], message: `${o.op} 는 ${stray.join('·')} 를 쓰지 않습니다${why ? `(${why})` : ''} — ${uses.length ? `줄·칸은 ${uses.join('·')} 로 줍니다` : '줄·칸을 가리키지 않는 op 입니다'}`, input: undefined }]); };
  const out = { ...o }; for (const k of stray) delete out[k];
  // 가리킨 줄(또는 칸)을 처음·끝으로 — 여러 인자가 서로 다르면 false, 이어지지 않은 번호면 null, 없으면 undefined
  const span = (keys, one, many) => {
    const g = keys.includes('range') && has('range') ? o.range : null; const got = [];
    if (keys.includes(one) && has(one)) got.push([o[one], o[one]]);
    if (keys.includes(many) && has(many)) { const l = [...new Set(o[many])].sort((x, y) => x - y); if (l.at(-1) - l[0] !== l.length - 1) return null; got.push([l[0], l.at(-1)]); }
    const a = g?.[`${one}_from`] ?? g?.[`${one}_to`], b = g?.[`${one}_to`] ?? a; if (a != null) { if (a > b) refuse(`범위의 처음이 끝보다 큽니다: ${one} ${a}~${b}`); got.push([a, b]); }
    return got.length ? (got.every((x) => x[0] === got[0][0] && x[1] === got[0][1]) ? got[0] : false) : undefined;
  };
  const row = span(given, 'row', 'rows'), col = span(given, 'col', 'cols'); if (row === false || col === false) refuse('가리킨 줄·칸이 서로 다릅니다');
  if (uses.every(has) && uses.length) {   // 제 인자도 있다: 어긋나지 않으면(위에서 봄) 더 준 것만 뺀다. 줄 op 에 칸을, 칸 op 에 줄을 더해 좁히려 한 지우기는 거절
    const extra = /_rows$/.test(o.op) ? col : /_cols$/.test(o.op) ? row : undefined; if (/^delete/.test(o.op) && extra !== undefined) refuse('줄·칸을 통째로 지웁니다'); if (uses[0] === 'range' && ((row !== undefined && o.range.row_from == null && o.range.row_to == null) || (col !== undefined && o.range.col_from == null && o.range.col_to == null))) refuse();
    if (row === null || col === null) refuse('이어지지 않은 번호'); return out;
  }
  if (uses[0] === 'range' && o.op !== 'merge' && row !== null && col !== null && (row || col)) return { ...out, range: { ...(row ? { row_from: row[0], row_to: row[1] } : {}), ...(col ? { col_from: col[0], col_to: col[1] } : {}) } };
  const list = ([a, b]) => (b - a < 1000 ? Array.from({ length: b - a + 1 }, (_, k) => a + k) : refuse('범위가 너무 큽니다'));
  if (uses[0] === 'rows' && row && col === undefined) return { ...out, rows: list(row) };
  if (uses[0] === 'cols' && col && row === undefined) return { ...out, cols: list(col) };
  if (o.op === 'insert_rows' && row && row[0] === row[1] && col === undefined) return { ...out, row: row[0] };
  if (o.op === 'insert_cols' && col && col[0] === col[1] && row === undefined) return { ...out, col: col[0] };
  return refuse();
}

export function normalizeTableOps(ops) {
  if (Array.isArray(ops)) ops = ops.map(fitTableOp);
  const clean = (v) => {
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v)) { if (x == null) continue; const c = clean(x); if (c && typeof c === 'object' && !Array.isArray(c) && !Object.keys(c).length) continue; out[k] = c; }
      return out;
    }
    return v;
  };
  // 칸 문단 다시 짜기가 든 목록만 그 꼴을 함께 받는다(그 밖의 입력은 예전 그대로 — 오류 글도 같다)
  const one = agencySkillOn() ? TableOpSchemaAgency : TableOpSchemaV3;   // [hwpx-cowork] 2026-12-03 그러데이션은 기관 서식 skill 이 켜졌을 때만
  // [hwpx-cowork] 2026-12-08 사용자 지시: 표 고치기 상한 40 → 2000
  if (Array.isArray(ops) && ops.some((o) => o && typeof o === 'object' && o.op === 'cell_paragraphs')) {
    return z.array(z.union([CellParagraphsOpSchema, one])).min(1).max(2000).parse(ops).map(clean);
  }
  return z.array(one).min(1).max(2000).parse(ops).map(clean);
}
