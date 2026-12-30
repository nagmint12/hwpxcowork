// 새 MCP 연결의 고치기(edit) 동작 — 한 도구에 ops 배열로 낸다(docs/MCP_REDESIGN_2026-11-16.md §3.3).
// 도구 정의에는 op 이름만 싣고(가볍게) 인자는 여기서 op 마다 검사한다 — 틀리면 그 op 의 꼴을 오류 글로 돌려줘 모델이 고친다.
// 동작은 모두 지금 있는 제안 종류(바꿈·넣기·표·표 고치기·서식·개체 지우기·차례·쪽 구성…)로 풀린다(server/service.js _proposeCore) —
// 권한·선점·변경 추적·되돌리기는 그 길 그대로다. 문서 구조를 바꾸는 op(쪽 구성·objects_to_body)는 한 호출의 것을 묶어 쪽 구성 제안 하나로 낸다.
import { looseFind } from '../../engine/xmlscan.js';   // [hwpx-cowork] 2026-12-15 고정폭·묶음 빈칸·줄바꿈 표지 찾기
import { expandFieldFill, pickField } from '../../engine/fields.js';
import { planNestedHeal, remapNested } from './nested-refs.js';
import { expandSameAs, SAME_AS_SCOPE } from './format-stage1.js';   // [hwpx-cowork] 2026-12-10 서식 작업 1단계(§39.1)   // [hwpx-cowork] 2026-12-09 낡은 칸 문단 주소(메모 밀림) 바로잡기
import { z } from 'zod';
// 새 연결은 문단 앞 쪽 나눔(paragraph.pageBreakBefore)을 더 받는 꼴(2026-11-17 작업 P — Y05 는 그 키가 없어 장 제목을 지우고 다시 넣었다). 예전 연결의 꼴은 그대로
import { FormatSchemaV2 as FormatSchema, RunsSchema, CharFormatSchema, ParagraphFormatSchemaV2 as ParagraphFormatSchema } from '../format-schema.js';
import { TableOpSchema, TableOpSchemaV3, TableOpSchemaAgency, GradientSchema, normalizeTableOps } from '../table-schema.js';
import { TableLookSchema } from '../agency-look.js';
import { captionPlacement, captionPlaceText } from '../../engine/caption-place.js';
import { StructureOpSchema, StructureOpSchemaBase, StylesOpSchema, StylesOpSchemaV3, SectionOpSchema, SectionOpSchemaV3, SplitSectionOpSchema, SplitSectionStoredSchema, styleTarget, CodeSpecSchema } from '../page-layout-schema.js';
import { checkCodeOp, validateCodeSpec, CODE_KINDS, NUMBER_FORMATS, PAGE_NUMBER_POSITIONS, HIDE_ITEMS, NUM_TYPES } from '../../engine/codes.js';
import { SKILL_BRIEF } from '../agency-skill.js';
import { agencySkillOn } from '../agency-flag.js';
import { NativeChartSchema, ChartTableSourceSchema } from '../native-chart.js';
import { SVG_MAX_CHARS } from '../figure-svg.js';
import { convertibleHosts } from '../../engine/layout.js';
import { structureRefs, restyleRefs, standardStyleNames, isBlankNewDocument } from '../../engine/page-layout.js';   // [hwpx-cowork] 2026-12-19 L1 isBlankNewDocument — 영역 표지의 쪽 설정 기본
import { styleDefinitions, isTitleStyleName } from '../../engine/formatting.js';   // [hwpx-cowork] 2026-12-11 prepareOps 의 스타일 목록 · 2026-12-25(6) 제목 스타일 이름 판정
import { planParagraphs, paragraphsPreview, paragraphLabel } from '../../engine/para-move.js';
import { tocRegions } from '../../engine/toc.js';   // [hwpx-cowork] 2026-12-21 toc replace — 차례가 이미 있으면 받지 않는다
import { rangePicker } from './views.js';
import { replaceRange, rangeConflicts, foldReplaceAll, shortText } from './apply-check.js';
import { styleKey } from '../../engine/style-properties.js';
import { normUnit, normNotes } from '../../engine/captions-notes.js';
import { quote, someOf } from '../../engine/errors.js';   // [hwpx-cowork] 2026-12-11 오류 자리
import { diagramTable } from '../../engine/agency/diagram-table.js';
import { totalRows } from '../../engine/table.js';   // [hwpx-cowork] 2026-12-30 합계 줄 판정은 엔진과 한 곳
import { tableGeometry, plainParagraphXml } from '../../engine/table-edit.js';   // [hwpx-cowork] 2026-12-15 칸 안 새 표의 칸 안쪽 폭(꼴 폭이 넘을 때 영수증 알림)   // [hwpx-cowork] 2026-12-14 도식 표(table {diagram})

/** 합계 줄 첫 칸 글(engine/agency/table-look.js totalLabel 과 같은 판정) */
// [hwpx-cowork] 2026-12-30 look 없는 표의 total_row: 끝 줄 글로 알 수 있는 것과 같으면 싣지 않고, 다를 때만 엔진에 넘긴다(engine/table.js totalRows 의 lastIs — 본보기의 합계 줄 꼴을 쓸지)
const totalRowSaid = (op) => (op.total_row != null && !op.look && totalRows(op.rows, op.header_rows ?? 1).at(-1) !== op.total_row ? op.total_row : null);
const REF = /^s\d+\/p\d+(?:\/[nd]\d+)*$/;
const BODY_REF = /^s\d+\/p\d+$/;
const ref = z.string().regex(REF);
const cellAt = z.object({ table: z.string().min(1), row: z.number().int().min(0), col: z.number().int().min(0), para: z.number().int().min(0).optional() }).strict();
const at = z.union([ref, cellAt]);
const reason = z.string().max(2000).optional();
const text = z.string().max(200000);
// 표·그림·차트의 주석 줄(2026-11-17, docs/MCP_REDESIGN_2026-11-16.md §10.4 나-8 — 놓는 꼴은 engine/captions-notes.js): 한 줄 글(줄 바꿈으로 여러 줄) 또는 줄 배열
const notes = z.union([z.string().max(5000), z.array(z.string().max(1000)).min(1).max(20)]).optional();
const KINDS = ['table', 'figure', 'shape', 'chart'];
// 쪽 구성 묶음의 op 이름들(literal 은 values, enum(header·footer)은 options)
const STRUCTURE_OPS = StructureOpSchema.options.flatMap((o) => { const s = o.shape.op; return s.options ?? [...(s.values || [])]; });

// [hwpx-cowork] 2026-12-04 codes = 그 새 문단에 넣을 조판 부호(새 장 제목의 새 번호 등 — 넣기와 한 제안, engine/codes.js)
// [hwpx-cowork] 2026-12-10 reason = 문단별 제안 사유(AI_작성지침 빈 줄 reason 안내로 paragraphs[] 항목에 reason 을 넣어 strict 거절되던 것 — 없으면 op.reason)
const paragraph = z.object({ text: text.optional(), style: z.string().max(160).optional(), format: FormatSchema.optional(), runs: RunsSchema.optional(), codes: z.array(CodeSpecSchema).min(1).max(20).optional(), reason }).strict();
// [hwpx-cowork] 2026-12-18 writing:{role} 을 없앴다(사용자 지시 — 샘플 30개 평가에서 한 번도 쓰이지 않음). 역할 스타일로 넣은 새 문단은 서버가 그 역할의 새 쪽·앞뒤 빈 줄을
// 예시대로 맞춘다(server/agency-spacing.js). 앞 판 SKILL.md·안내를 따라 주는 writing·notes_writing 은 거절하지 않고 받아 버린다(영수증 notes — server/agency-writing.js)
const paragraphsWithWriting = z.array(paragraph.extend({ writing: z.unknown().optional() })).min(1).max(500);
// [hwpx-cowork] format 의 여러 문단 대상(2026-11-18 — docs/MCP_REDESIGN_2026-11-16.md §15): 범위 's0/p3..p9'·구역 's1'·'*'(본문 문단), 표 's0/p3#t0'(모든 칸),
// { table, row_from?, row_to?, col_from?, col_to? }(칸 범위). 실제 Codex 실행이 표 칸마다 format op 를 내 3,141개(한도 2,000)가 됐다 — 표·범위를 한 op 로 받는다
const RANGE_AT = /^(?:\*|s\d+|s\d+\/p\d+\.\.(?:s\d+\/)?p\d+|s\d+\/p\d+(?:\/[nd]\d+)*#t\d+.*)$/;
const tableAt = z.object({ table: z.string().min(1).max(200), row_from: z.number().int().min(0).optional(), row_to: z.number().int().min(0).optional(), col_from: z.number().int().min(0).optional(), col_to: z.number().int().min(0).optional() }).strict();
// [hwpx-cowork] 2026-12-10 같은 꼴 선택자 {same_as:'s0/p12', in?:'s1'} — 그 문단과 꼴이 같은 문단 전체(server/mcp2/format-stage1.js 가 주소 목록으로 푼다)
const sameAsAt = z.object({ same_as: ref, in: z.string().regex(SAME_AS_SCOPE).optional() }).strict();
const formatAt = z.union([ref, cellAt, z.string().regex(RANGE_AT), tableAt, styleTarget, sameAsAt]);
// [hwpx-cowork] 2026-12-11 칸·글상자 안 문단 범위 's0/p1/n2..n18'(같은 문단 아래 n 차례 — 끝은 'n18'·'18'·'s0/p1/n18') = 그 주소들의 목록.
// 본문 범위 's0/p3..p9' 처럼 쓰는 꼴인데 받지 않아, 실험 9(긴 기관 서식 쓰기)에서 모델이 tighten 의 at 에 이 꼴을 내 꼴 오류로 한 번 더 불렀다.
// 꼴 검사 앞에서 주소 목록으로 푼다 — 뒤 길(주소 다시 맞추기 nested-refs·서식 묶음·쪽 맞추기)은 주소 목록을 받은 것과 같다
const NESTED_RANGE = /^(s\d+\/p\d+(?:\/[nd]\d+)*)\/n(\d+)\.\.(?:\1\/n|n)?(\d+)$/;
const expandNested = (v) => {
  const m = typeof v === 'string' ? NESTED_RANGE.exec(v) : null; if (!m) return [v];
  const a = Number(m[2]); const b = Number(m[3]);
  return b < a || b - a >= 2000 ? [v] : Array.from({ length: b - a + 1 }, (_, i) => `${m[1]}/n${a + i}`);
};
const nestedAt = (v) => (Array.isArray(v) ? (v.some((x) => typeof x === 'string' && NESTED_RANGE.test(x)) ? v.flatMap(expandNested) : v)
  : typeof v === 'string' && NESTED_RANGE.test(v) ? expandNested(v) : v);
// [hwpx-cowork] 2026-12-13 tighten 의 at 에 칸 하나 {table,row,col}(replace·format 과 같은 꼴 — 실험 e5-cc 가 fill 의 tighten 에 이 꼴을 내 'Unrecognized keys row, col')
// = 그 칸 범위 {table, row_from:row, row_to:row, col_from:col, col_to:col}. para(칸의 한 문단)가 있으면 그대로 두어 꼴 오류가 받는 꼴을 보인다
const cellToRange = (x) => (x && typeof x === 'object' && !Array.isArray(x) && x.table != null && Number.isInteger(x.row) && Number.isInteger(x.col) && Object.keys(x).every((k) => k === 'table' || k === 'row' || k === 'col')
  ? { table: x.table, row_from: x.row, row_to: x.row, col_from: x.col, col_to: x.col } : x);
const tightenAt = (v) => { const w = nestedAt(v); return Array.isArray(w) ? w.map(cellToRange) : cellToRange(w); };
// 한 호출의 서식 대상 문단이 이 수를 넘으면(또는 범위·표 꼴을 쓰거나 같은 호출에 styles 가 있으면) 문단마다 제안하지 않고 제안 하나(서식 일괄)로 낸다:
// 문단마다의 제안은 제안 하나에 메모 하나·사전 검사 한 번이 따라 큰 문서에서 하나에 0.1초가 넘는다(칸 200개 저장 32초 — 같은 문서 §15.2)
const BULK_FORMAT_MIN = 20;

/** op 이름 → { schema, sig(한 줄 꼴 — 도구 설명·오류 글에 싣는다) } */
export const OPS = {
  // 2026-11-19(§17): 표 칸 주소 = 그 칸의 문단 전체(find 는 칸의 문단을 차례로 찾고 whole:true 는 칸을 통째로 다시 쓴다), 문단 전체를 바꾸는 with 의 줄바꿈 = 문단 나눔(칸 안에서도)
  replace: { sig: "{op:'replace', at, find, with|runs, occurrence?, reason?} — at 문단의 find 글을 with 로(지우기는 with:''). 새 글의 일부만 굵게 등은 with 대신 runs:[{text, char:{bold…}}, {text}](이은 글이 새 글 — insert 문단의 runs 와 같은 꼴, with 를 함께 주면 같은 글). 같은 글이 여럿이면 occurrence 번째(1부터, 없으면 첫 번째). 문단 글 전체를 바꾸려면 find 대신 whole:true. 빈 문단·빈 표 칸에 넣기는 find:''(그 문단의 스타일도 함께 주려면 style:'스타일 이름'). 글을 다 지워도 빈 문단은 남는다(문단째 지우기는 delete_paragraphs). with 의 줄바꿈: 본문 문단과 문단 전체를 바꾸는 표 칸 문단(whole:true)에서는 줄마다 한 문단으로 나뉜다(표 칸 문단의 글 일부만 바꿀 때는 같은 문단 안 줄 나눔). at 이 표 칸 {table,row,col} 이면 그 칸의 문단 전체가 대상이다 — find 는 칸의 문단을 차례로 찾고, whole:true 는 칸을 통째로 with 의 줄마다 한 문단으로 다시 쓴다(남는 문단은 지워지고 모자라면 생긴다. 새 문단의 모양은 같은 글머리(□·ㅇ·- …)로 시작하는 가까운 문단을 따른다). 칸 안 한 문단만은 그 문단 주소('s0/p3/n9') 또는 {table,row,col,para:k}. 칸 안 문단 수를 바꾸는 것(통째로 다시 쓰기·문단 나눔·칸 안 insert·delete_paragraphs)은 칸마다 모아 표 고치기 제안 하나로 나오고 변경 추적 없이 바로 고친다(문단 수를 그대로 두는 문단별 replace 는 예전처럼 문단마다의 바꿈 제안)",
    schema: z.object({ op: z.literal('replace'), at, find: z.string().optional(), whole: z.boolean().optional(), with: text, occurrence: z.number().int().min(1).optional(), style: z.string().max(160).optional(), format: FormatSchema.optional(), runs: RunsSchema.optional(), reason }).strict() },
  insert: { sig: "{op:'insert', after, paragraphs:[{text, style?, runs?}], reason?} — after 문단 뒤에 문단들을 차례대로(빈 줄은 text:''). 한 문단이면 text 만 줘도 된다. style = 문단 스타일 이름(생략하면 앞 문단의 꼴을 잇는다 — 같은 요청이 앞 문단에만 준 format 은 잇지 않고, 앞이 제목이면 그 문서의 본문 꼴). 글 일부만 굵게 등은 text 대신 runs:[{text, char:{bold…}}, {text}]. 같은 after 에 낸 넣기(insert·table·figure)는 함께 반영하면 낸 차례대로 놓인다. after 가 표 칸 문단('s0/p3/n9')이면 그 칸 안, 그 문단 뒤에 넣는다 — 글만 받고(style·format·runs 는 쓰지 않는다) 모양은 같은 글머리로 시작하는 가까운 칸 문단을 따른다",
    schema: z.object({ op: z.literal('insert'), after: ref, text: text.optional(), style: z.string().max(160).optional(), paragraphs: z.array(paragraph).min(1).max(500).optional(), reason }).strict() },
  table: { sig: "{op:'table', after, rows:[[칸 글…]…], header_rows?, caption?, unit?, notes?, reason?} — 새 표(caption 은 제목만 — 번호는 자동). unit:'명, %' → 표 앞 '(단위: 명, %)', notes:'주: …'|['주: …','자료: …'] → 표 아래 주석(문서 서식대로 서버가 문단으로 붙인다)",
    schema: z.object({ op: z.literal('table'), after: ref, rows: z.array(z.array(z.string().max(5000)).min(1).max(60)).min(1).max(1000), header_rows: z.number().int().min(0).max(20).optional(), caption: z.string().max(500).optional(), unit: z.string().max(200).optional(), notes, merges: z.array(z.string().max(40)).max(2000).optional(), like: z.string().max(200).optional(), reason }).strict() },
  table_edit: { sig: "{op:'table_edit', table, ops:[{op:'delete_rows'|'insert_rows'|'delete_cols'|'insert_cols'|'merge'|'unmerge'|'border'|'fill'|'col_widths'|'row_height'|'cell_align'|'table', …}], reason?} — 있는 표의 줄·칸·합치기·테두리·너비. 줄 넣기 {op:'insert_rows', row, position:'below'|'above', values:[[칸 글…]]}(합계 줄처럼 새 줄과 글을 한 번에), 배경 {op:'fill', range:{row_from,row_to,col_from?,col_to?}, color:'#RRGGBB'}, 그 밖의 인자는 read view='guide' id='table_edit'",
    schema: z.object({ op: z.literal('table_edit'), table: z.string().min(1), ops: z.array(TableOpSchema).min(1).max(2000), reason }).strict() },
  format: { sig: "{op:'format', at, find?, style?, char?, paragraph?, keep_look?, reason?} — 글은 그대로 서식만(keep_look:true = 스타일 이름만 달고 보이는 꼴은 그대로 — 차례에 모을 제목 표시 등). at 은 문단 하나나 목록, find 를 주면 그 글만(문단 하나일 때). 여러 문단은 한 op 로: 범위 's0/p3..p9'·칸·글상자 안 범위 's0/p3/n2..n9'·구역 's1'·'*'(본문 문단만 — 표 칸은 들지 않는다), 표 's0/p3#t0'(그 표의 모든 칸), {table, row_from?, row_to?, col_from?, col_to?}(칸 범위 — 머리행은 row_from:0,row_to:0, 0부터), {style:'기존 이름'}(해당 문단 스타일 전체), {same_as:'s0/p12', in?:'s1'}(그 문단과 꼴 — 스타일·문단 모양·주된 글자 모양 — 이 같은 문단 전체, 고른 수는 영수증), 이들의 목록. 여러 칸·문단은 한 op 로 낸다 — 대상 문단이 20개를 넘거나 범위·표 꼴이면 문단마다의 제안 대신 제안 하나(서식 일괄 — 영수증의 structure)로 묶인다(뒤 op 가 앞 op 를 덮는다: 표 전체 → 머리행 차례로). style = 스타일 이름(같은 호출의 styles 가 들여온·정의한 이름도 된다), char {bold, italic, underline, sizePt, font, color:'#RRGGBB'…}, paragraph {align, lineSpacing, indentPt…, tabs:{stops:[{posPt, type?, leader?}]}, pageBreakBefore:true|false(이 문단 앞에서 새 쪽 — 쪽 나누기 켜기·끄기, 본문 문단만)}",
    schema: z.object({ op: z.literal('format'), at: z.preprocess(nestedAt, z.union([formatAt, z.array(formatAt).min(1).max(2000)])), find: z.string().optional(), occurrence: z.number().int().min(1).optional(), start: z.number().int().min(0).optional(), end: z.number().int().min(0).optional(),
      style: z.string().max(160).optional(), char: CharFormatSchema.optional(), paragraph: ParagraphFormatSchema.optional(),
      // [hwpx-cowork] 2026-12-21 keep_look = 스타일 이름만 달고 보이는 꼴(문단·글자 모양)은 그대로 — 차례에 모을 제목 표시 등(그 스타일의 꼴로 바꾸지 않는다)
      keep_look: z.boolean().optional(), reason }).strict() },
  // [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기(사용자 지시 — 글은 그대로, 허용 범위 안의 줄 간격·장평·자간): 구조 묶음의 restyle {tighten} 으로 푼다(engine/formatting.js tightenParagraphs)
  tighten: { sig: "{op:'tighten', at, line_down?|line?, condense?, reason?} — 쪽 맞추기: 글은 그대로 두고 문단마다 줄 간격·장평·자간을 허용 범위 안에서 줄인다. line_down = 문단 스타일 값에서 내릴 %p(5 단위 — 하한 스타일 값 −30%p, 100% 아래로는 내리지 않음), line = 목표 %(하한에서 멈춘다), condense = 90~100(장평·자간을 스타일 값의 그 비율로 — 95 면 장평 100 → 95·자간 −5%p, 장평 200 → 190·자간 −10%p). 지금 값이 이미 더 좁은 문단과 빈 문단은 그대로(넓히지 않는다 — 되돌리기는 제안 되돌리기로). at 은 format 과 같은 꼴(문단·범위 's0/p3..p9'·칸·글상자 안 범위 's0/p3/n2..n9'·구역·'*'·표 's0/p3#t0'·{style}). 넘친 분량·단계별 어림·고른 안은 read(view='tighten')",
    schema: z.object({ op: z.literal('tighten'), at: z.preprocess(tightenAt, z.union([ref, z.string().regex(RANGE_AT), tableAt, styleTarget, z.array(z.union([ref, z.string().regex(RANGE_AT), tableAt, styleTarget])).min(1).max(2000)])),
      line: z.number().min(1).max(500).optional(), line_down: z.number().min(0).max(100).optional(), condense: z.number().int().min(90).max(100).optional(), reason }).strict() },
  delete_objects: { sig: "{op:'delete_objects', at, kinds?, reason?} — 표·그림·도형(글상자·선)·차트를 개체째 지운다(안의 글도 사라진다). at: 본문 문단 's0/p3' · 목록 · 범위 's0/p3..p9' · 구역 's2' · 문서 전체 '*'. kinds: ['table','figure','shape','chart'] 가운데(없으면 모두). objects_to_body 로 옮기는 문단의 글상자·선은 그 op 가 지운다(함께 내면 서버가 그 op 에 합친다)",
    schema: z.object({ op: z.literal('delete_objects'), at: z.union([z.string().min(1).max(200), z.array(z.string().regex(BODY_REF)).min(1).max(1000)]), kinds: z.array(z.enum(KINDS)).min(1).optional(), reason }).strict() },
  // [hwpx-cowork] 문단 통째로 지우기·옮기기(2026-11-17 — docs/MCP_REDESIGN_2026-11-16.md §10.4 나-1: T10 은 글만 지워 빈 문단 6개, T09 는 다시 만들어 표가 새 표)
  // → 제안 para_delete·para_move 하나(server/paragraph-ops.js). 범위는 한 구역 안의 이어진 본문 문단(engine/para-move.js paragraphRange 가 막는 것: 구역 첫 문단·구역 나누기·걸친 필드)
  // 2026-11-19(§17): 표 칸 안 문단도 받는다(한 칸의 문단들 — 글만 든 문단). 실제 Codex 실행이 칸 문단 목록을 냈다가 꼴 오류를 받고 글만 비워 빈 문단 17개를 남겼다
  delete_paragraphs: { sig: "{op:'delete_paragraphs', at, reason?} — 본문 문단을 통째로(안의 표·그림까지, 빈 줄 없이) 지운다. at: 's1/p8' · 's1/p8..p13' · 이어진 목록(한 구역, p0 제외). 표 칸 안 문단도 통째로 지운다: at 에 칸 문단 's0/p3/n9' · 범위 's0/p3/n9..n12' · 목록(한 칸의 문단들 — 떨어져 있어도 된다. 표·그림·메모가 든 문단은 지우지 못한다, 칸의 문단을 모두 지우면 빈 문단 하나가 남는다)",
    schema: z.object({ op: z.literal('delete_paragraphs'), at: z.union([z.string().min(1).max(200), z.array(z.string().regex(REF)).min(1).max(500)]), reason }).strict() },
  move_paragraphs: { sig: "{op:'move_paragraphs', at, after|before, reason?} — 그 문단들을 원본 그대로(표·서식째) after 뒤·before 앞으로 옮긴다(같은 구역, 옮기기 전 주소)",
    schema: z.object({ op: z.literal('move_paragraphs'), at: z.union([z.string().min(1).max(200), z.array(z.string().regex(BODY_REF)).min(1).max(500)]), after: z.string().regex(BODY_REF).optional(), before: z.string().regex(BODY_REF).optional(), reason }).strict() },
  alternatives: { sig: "{op:'alternatives', at, find, options:[{text, reason?}…]} — 같은 글의 여러 안(비교를 요청받았을 때만)",
    schema: z.object({ op: z.literal('alternatives'), at, find: z.string().min(1), occurrence: z.number().int().min(1).optional(), options: z.array(z.object({ text, reason, format: FormatSchema.optional(), runs: RunsSchema.optional() }).strict()).min(1).max(10) }).strict() },
  memo: { sig: "{op:'memo', at, text, find?} — 의견 메모(find 를 주면 그 글에). 답글은 {op:'memo', reply_to:'memo3', text}",
    schema: z.object({ op: z.literal('memo'), at: at.optional(), text: z.string().min(1).max(20000), find: z.string().optional(), occurrence: z.number().int().min(1).optional(), reply_to: z.string().max(100).optional() }).strict() },
  fill: { sig: "{op:'fill', fields:[{name, value, occurrence?}…], reason?} — 누름틀 채우기(칸마다 제안 하나). 한/글 PutFieldText 와 같다: name 만 주면 그 이름의 칸 모두, 한 칸만은 occurrence(0부터 — read view='fields' 의 차례). 값은 한 줄 글",
    schema: z.object({ op: z.literal('fill'), fields: z.array(z.object({ name: z.string().min(1), value: z.string(), occurrence: z.number().int().min(0).optional(), reason }).strict()).min(1).max(200), reason }).strict() },
  toc: { sig: "{op:'toc', apply_now?, apply_styles?, styles?:{title?, level1?…level9?}, one_line?, create_if_missing?, replace?:'s0/p15..p20', lists?:['title','table','picture','equation'], after?, at?, collect_styles?, reason?} — 차례 새로 고침·만들기(항목은 반영할 때 — 같은 요청의 다른 제안을 반영한 뒤 — 문서에서 모은다). 제목·표·그림 차례를 지금 문서로 다시 뽑는다. at = 고칠 차례 안 문단(없으면 첫 차례), create_if_missing = 차례가 없으면 after 뒤에 새로 만든다(같은 호출의 같은 after 넣기와는 낸 차례대로), apply_styles = 차례 스타일을 다시 준다, one_line = 긴 항목을 한 줄로, apply_now = 지금 바로 반영(그렇게 지시받았을 때만), collect_styles = 그 스타일 문단(표 칸 안 포함)도 모으기·수준, styles = 차례 제목·수준별 항목 스타일(자세히 read(view='guide', id='toc'))",
    schema: z.object({ op: z.literal('toc'), at: ref.optional(), after: ref.optional(), apply_now: z.boolean().optional(), apply_styles: z.boolean().optional(), one_line: z.boolean().optional(), create_if_missing: z.boolean().optional(),
      // [hwpx-cowork] 2026-12-21 수준 1~9 마다 차례 항목 스타일(예전 1~3 — 사용자 지시: 수준별 서식이 다른 기관 차례)
      styles: z.object({ title: z.string().optional(), ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`level${i + 1}`, z.string().optional()])), captions: z.string().optional() }).strict().optional(),
      // [hwpx-cowork] 2026-12-04 차례 수준: 스타일 이름(수준 1) 또는 {style, level}(1~9 — 엔진의 '차례 N' 규칙이 9까지). 자세히 read(view='guide', id='toc')
      heading: z.string().trim().min(1).max(60).optional(),   // [hwpx-cowork] 2026-12-30 차례 제목 글
      collect_styles: z.array(z.union([z.string(), z.object({ style: z.string().min(1), level: z.number().int().min(1).max(9) }).strict()])).optional(),
      // [hwpx-cowork] 2026-12-21 새 차례에 넣을 목록(한/글 차례 만들기 창의 제목·표·그림·수식 차례) — 없으면 예전처럼 제목·표·그림
      lists: z.array(z.enum(['title', 'table', 'picture', 'equation'])).min(1).max(4).optional(),
      // [hwpx-cowork] 2026-12-21 새 차례로 바꿀 본문 문단(직접 쓴 목차 — delete_paragraphs 의 at 꼴). 지우기는 차례를 반영한 뒤(맨 뒤)에 — 같은 호출의 스타일 정의가 그 목차 줄을 본보기로 읽은 뒤
      replace: z.string().min(1).max(200).optional(), reason }).strict() },
  // [hwpx-cowork] 숨긴 op(2026-11-18 사용자 결정 — 아래 HIDDEN_OPS): 도구 설명·op 목록에는 싣지 않고, 사용자가 한/글 차트 개체를 명시해 요청했을 때만 쓴다
  chart: { sig: "{op:'chart', after, chart:{type, title?, categories?, series?…}, source_table?:{table, header_row, category_col, value_cols, data_rows}, width_mm?, height_mm?, caption?, notes?} — 한/글에서 편집되는 차트 개체(사용자가 그것을 명시해 요청했을 때만 — 그 밖의 차트·그래프는 figure 로 직접 그린다). caption = 아래 '[그림 N] 제목'(번호 자동), notes = table 과 같음(자세히: read view='guide' id='chart')",
    schema: z.object({ op: z.literal('chart'), after: ref, chart: NativeChartSchema.partial({ categories: true, series: true }), source_table: ChartTableSourceSchema.optional(), width_mm: z.number().min(10).max(300).optional(), height_mm: z.number().min(10).max(300).optional(), caption: z.string().max(500).optional(), notes, reason }).strict() },
  figure: { sig: "{op:'figure', after | replace, svg | attachment_id | preview, caption?, notes?, width_mm?} — 그림 넣기·바꾸기. 차트·그래프·도식 등 시각화는 직접 그린다: svg(<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 W H\">…</svg> — 서버가 300dpi PNG 로 그린다. viewBox 로 비율, 글자는 viewBox 단위로 충분히 크게(본문 폭 160mm 에 viewBox 폭 1600 이면 글자 28~36), font-family 는 생략(서버의 한글 글꼴), 바탕 흰색, 외부 파일·주소·스크립트 없이) 또는 직접 만든 그림 파일의 attachment_id(PNG·JPEG·GIF·BMP·SVG). 값은 지시·문서·첨부에 있는 것을 쓰고, 색·글꼴·꼴은 문서의 기존 그림에 맞춘다. 내기 전에 preview_figure(같은 svg·width_mm)로 글자 겹침·잘림을 본다(그림마다 두 번까지). 미리 본 그림 그대로 넣을 때는 svg 대신 preview = preview_figure 가 준 id(예: 'pv1a2b3c' — svg 를 다시 쓸 필요가 없다, width_mm 을 생략하면 미리 볼 때의 width_mm, 이 문서에서 2시간). width_mm = 문서에 보일 폭(본문 폭 이하, 생략하면 SVG 의 폭), caption = 그림 아래 '[그림 N] 제목'(제목 글만 — 번호 자동, 제목은 캡션이 맡는다), notes = table 과 같음(새 그림만)",
    schema: z.object({ op: z.literal('figure'), after: ref.optional(), replace: z.string().max(200).optional(), svg: z.string().max(SVG_MAX_CHARS).optional(), attachment_id: z.string().max(100).optional(), caption: z.string().max(500).optional(), notes, width_mm: z.number().min(10).max(300).optional(), reason }).strict() },
  // 일괄 바꾸기(2026-11-17 — docs/MCP_REDESIGN_2026-11-16.md §10.4 나-6: T16 은 낱말 하나에 op 61개를 두 번 썼다). 일치마다 바꿈 제안(같은 문단 여럿은 occurrence) — 아래 findAll
  replace_all: { sig: "{op:'replace_all', find, with, at?, word?, ignore_case?, reason?} — at 범위(기본 문서 전체 '*' · 's1' · 's0/p3..p9')의 본문·표 칸·표와 그림 캡션·글상자·머리말·꼬리말·각주에서 find 를 모두 with 로(일치마다 제안). word:true = 앞뒤가 글자·숫자가 아닌 곳만(조사가 붙은 곳은 빠진다). 미리 보기는 read(view='text', find)",
    schema: z.object({ op: z.literal('replace_all'), find: z.string().min(1).max(1000), with: z.string().max(5000), at: z.union([z.string().min(1).max(200), z.array(z.string().regex(BODY_REF)).min(1).max(2000)]).optional(), word: z.boolean().optional(), ignore_case: z.boolean().optional(), reason }).strict() },
  // 자기 대기 제안 거두기(2026-11-17 — 같은 문서 §10.4 나-4: 2차 T09 는 고쳐 다시 내며 중복 제안 4건을 남겼다 — 거절은 사람만). server/proposal-withdraw.js
  withdraw: { sig: "{op:'withdraw', pids:[12,13] | all:true} — 이 요청에서 내가 낸 대기 제안을 거둔다(고쳐 다시 낼 때 — 같은 호출의 다른 op 보다 먼저). 반영·거절된 것·남의 것은 오류",
    schema: z.object({ op: z.literal('withdraw'), pids: z.array(z.number().int().min(1)).min(1).max(2000).optional(), all: z.boolean().optional(), reason }).strict() },
};
const STRUCTURE_SIG = {
  styles: "{op:'styles', import?:'standard', define?:[{name, base?, type?:'PARA'|'CHAR', char?, paragraph?, applyToBase?}], update?:[{name,char?,paragraph?}]} — 표준서식 들여오기·새 스타일 정의·기존 문단 스타일 수정. applyToBase:true는 기준 스타일을 쓰는 모든 문단을 새 스타일로 옮긴다. update는 기존 스타일과 사용 문단에서 준 속성만 바꾼다. 이미 만든 스타일로 전체 서식을 다시 입히기는 format(at:{style:'기존 이름'},style:'새 이름'). 이름·사용 수는 read view='styles', 자세한 예는 guide id='styles'.",
  objects_to_body: "{op:'objects_to_body', at?, join_pages?, keep_page_numbers?, drop?, header_rows?, margins?, remove_rest?, background?} — 떠 있는 글상자·괘선으로 그려진 쪽을 진짜 본문 문단·표로 옮기고 그 글상자·선을 지운다(좌표로 줄·칸·합친 칸·쪽을 넘는 표를 읽는다 — 글은 서버가 그대로 옮긴다). 이 op 하나로 옮기기와 지우기가 끝난다(같은 문단의 delete_objects 를 함께 내면 서버가 이 op 에 합친다). join_pages(기본 true): 다음 쪽의 첫 내용이 열 구조가 같은 표면 앞 쪽 표에 이어 한 표로 만든다 — 쪽마다 되풀이된 머리행은 넣지 않고 버린 줄(why '되풀이 머리행')로 알린다(글자 검사는 버린 글자로 센다). false = 쪽마다 따로 표. 옮길 글상자 밑에 깔린 쪽 크기 그림(쪽 배경)은 background:'remove'(기본)면 지운다(내용으로 보이는 그림은 지우지 않고 글 뒤로), 'behind' 면 모두 글 뒤로 남긴다(그 구역은 앞 구역에 합치지 않아 원래 쪽마다 새 쪽에서 시작). 옮긴 표는 쪽에서 나뉘고, 비게 된 구역은 앞 구역에 합친다(merge_sections 기본 true). 옮기지 못해 남는 개체(그림·표·회전한 도형 등)까지 지우려면 remove_rest:true(또는 종류 목록). 글자·숫자가 원문과 어긋나면(숫자가 붙거나 갈라짐) 적용하지 않는다. at 생략 = 문서 전체. 구조는 요청 내용의 배치 요약이나 read view='layout' 로 확인하고, 결과(쪽 수 pages.all_applied, 글 앞 그림에 가려진 쪽 pages.covered)를 미리 보려면 dry_run",
  paper: "{op:'paper', section, margins?:{left,right,top,bottom,header,footer}, width_mm?, height_mm?, orientation?:'portrait'|'landscape', fit?} — 용지·여백(mm). 본문 폭을 넘게 된 표·그림은 본문 폭으로 줄인다(fit:false = 그대로). section 은 0부터(화면의 '구역 2' = section 1 — read view='page')",
  section: "{op:'section', section, page_start?, hide_first_header?…}", split_section: "{op:'split_section', before_ref} — before_ref 문단부터 새 구역(그 구역의 용지·머리말은 뒤 op 의 section 번호로). 문서에 있는 문단, 또는 이 요청이 새로 넣는 문단이면 넣기를 반영한 사본의 주소(read(view='pages'|'text', dry_run_id)) — 그때는 앞 제안들이 반영된 뒤에 나뉜다", merge_section: "{op:'merge_section', section} — 다음 구역을 합침",
  header: "{op:'header'|'footer', section, text?|clear?, apply_to?, style?} — 머리말·꼬리말 글(쪽 번호는 page_number 로)",
  // [hwpx-cowork] 2026-12-04 조판 부호(§31) — 자세한 꼴은 물을 때만(read view='guide' id='code')
  code: "{op:'code', action:'insert'|'update'|'delete', kind, at?|code?, find?, occurrence?, side?, …값} — 문단 자리의 조판 부호(새 번호·쪽 번호 위치·감추기·머리말·꼬리말·단·책갈피·하이퍼링크·각주·미주·제목 차례 표시·번호 넣기·홀짝 쪽 시작) 넣기·고치기·지우기. insert 는 at(문단)·find(글 자리), update·delete 는 code(부호 주소 — read(view='codes')). 종류별 값: read view='guide' id='code'", footer: "{op:'footer', …}", page_number: "{op:'page_number', section, position?:'BOTTOM_CENTER'|'BOTTOM_LEFT'|'BOTTOM_RIGHT'|'TOP_CENTER'|'TOP_LEFT'|'TOP_RIGHT'|'NONE'…, format?:'DIGIT'…, start?|clear?} — 쪽 번호", master_page: "{op:'master_page', section, text?|attachment_id?|clear?}",
};

export const OP_NAMES = [...Object.keys(OPS), ...STRUCTURE_OPS.filter((n) => n !== 'page_default')];   // [hwpx-cowork] 2026-12-19 L1 page_default = 서버만 내는 안쪽 op(모델이 쓰는 op 목록 밖)
/**
 * [hwpx-cowork] 숨긴 op(2026-11-18 사용자 결정): 차트·그래프 등 시각화는 AI 가 직접 그린 그림(figure — svg·그림 파일)이 기본이고, 한/글 차트 개체(chart)는
 * 사용자가 그것을 명시해 요청했을 때만 쓴다(한/글 차트의 모양이 좋지 않다). 그래서 chart 는 없는 것처럼 둔다 — 도구 설명의 op 목록(OPS_BRIEF)·Codex 첫 입력·
 * 모르는 op 오류의 이름 목록·read view='guide' id='ops' 의 목록에 싣지 않는다. 꼴 검사·저장은 그대로다(내면 받는다).
 * 안내는 두 길뿐: AI 가 물을 때(read view='guide' id='chart', id='ops' 끝의 한 줄)와 지시가 한/글 차트 개체를 명시했을 때(요청 내용 todo — nativeChartAsked).
 * 근거: 2026-11-18 실제 Codex 실행('…통계를 작성하여 차트를 제시해줘')이 op 목록의 '한/글 차트'를 골라 한/글 차트 2개를 냈다. 기록 docs/MCP_REDESIGN_2026-11-16.md §14
 */
// 'restyle' 은 여러 문단 서식의 안쪽 이름이다(구조 op — server/page-layout-schema.js). 모델에게 보이는 꼴은 format 의 범위·표 대상이고, 서버가 restyle 로 푼다(직접 내도 받는다)
export const HIDDEN_OPS = Object.freeze(['chart', 'restyle', 'table_like', 'insert_coded', 'skeleton', 'page_default']);   // page_default: 2026-12-19 L1 서버만 내는 안쪽 op(영역 표지의 쪽 설정)   // skeleton: 2026-12-04 기관 서식 skill 의 XML 뼈대 — 켬일 때 SKILL_BRIEF 줄로만 알린다   // insert_coded: 2026-12-04 부호를 든 새 문단(insert 의 paragraphs[].codes 를 서버가 푸는 안쪽 이름)   // table_like: 2026-12-03 table 의 외부 like 를 서버가 푸는 안쪽 이름(기관 서식 skill)
// 2026-11-20 v3 에 더한 op(문서 끼워 넣기 §21·그림 캡션 자리·기관 서식 skill 의 table_like). MCP 는 v3 하나다(2026-12-03) — 늘 받는다(table_like 는 기관 서식 skill 이 켜졌을 때만).
// 이 이름 묶음은 op 목록 끝에 따로 싣는 데만 쓴다
/** [hwpx-cowork] 2026-12-25(9) table op 의 col_widths(열마다 너비 비율) → 만든 표에 먼저 입히는 표 고치기 — 같은 op 의 edits(점검의 고침 patch 도 여기 쌓인다)는 그 뒤 */
const withColWidths = (op) => [...(op.col_widths ? [{ op: 'col_widths', widths: op.col_widths }] : []), ...(op.edits || [])];
const colWidthsError = (op) => { if (!op.col_widths) return null; const n = Math.max(...op.rows.map((r) => r.length)); return op.col_widths.length === n ? null : `col_widths 는 열마다 하나씩입니다(이 표는 ${n}열인데 ${op.col_widths.length}개)`; };
export const V3_ONLY_OPS = Object.freeze(['insert_document', 'figure_edit', 'table_like', 'code', 'skeleton']);   // code: 2026-12-04 조판 부호(§31 — 목록 끝 CODE_BRIEF 한 줄)
export const VISIBLE_OP_NAMES = OP_NAMES.filter((name) => !HIDDEN_OPS.includes(name) && !V3_ONLY_OPS.includes(name));
// 지시가 한/글 차트 개체를 가리켜 말했는가(요청 내용 todo 에 꼴 안내 한 줄을 더할지). 그냥 '차트·그래프·시각화'는 아니다 — 한/글·편집 가능·개체·기능을 함께 말했을 때만.
// 맞아도 고르는 것은 AI 다(안내 글이 조건을 다시 적는다): 놓치면 figure 로 그려지고(기본), 잘못 맞으면 안내 한 줄이 더 실릴 뿐이다
const HANGUL = '(?:한\\s*\\/?\\s*글|한컴|hwpx?)';
const NATIVE_CHART_ASK = new RegExp([
  `${HANGUL}\\s*(?:의|에서\\s*쓰는|용|문서의?|프로그램의?)?\\s*(?:자체|고유|기본|내장|전용)?\\s*(?:의\\s*)?(?:차트|chart)`,
  '(?:차트|chart)\\s*(?:개체|객체|도구|object|기능(?!별))',
  '(?:편집|수정)\\s*(?:이\\s*)?(?:가능한|할\\s*수\\s*있는|되는)\\s*(?:차트|그래프)',
  '(?:네이티브|native|고유|내장|자체)\\s*(?:차트|chart)',
  `${HANGUL}에서\\s*(?:다시\\s*|직접\\s*|바로\\s*)?(?:편집|수정|고칠)[^.\\n]{0,24}(?:차트|그래프)`,
  `(?:차트|그래프)[^.\\n]{0,24}${HANGUL}에서\\s*(?:다시\\s*|직접\\s*|바로\\s*)?(?:편집|수정|고칠)`,
].join('|'), 'i');
export const nativeChartAsked = (instruction) => NATIVE_CHART_ASK.test(String(instruction ?? ''));
export const NATIVE_CHART_TODO = "한/글 차트 개체(한/글에서 값·모양을 다시 편집하는 차트)를 새로 만들라는 지시면 edit 의 chart op 로 만든다 — 꼴은 read(view='guide', id='chart'). 그런 지시가 아니면 차트·그래프는 figure 로 직접 그린다.";
export const isStructureOp = (name) => STRUCTURE_OPS.includes(name);
const sigOf = (name) => OPS[name]?.sig || STRUCTURE_SIG[name] || '';

/**
 * 도구 설명에 싣는 op 목록(한 줄씩). 2026-11-16 밤 하위 에이전트 실험(docs/MCP_REDESIGN_2026-11-16.md §10)에서 18건 가운데 13건이 op 꼴만 보려고
 * read view='guide' id='ops'(3,019자 + 응답 한 번)를 더 불렀다 — 자주 쓰는 여덟 개만 싣던 것을 모두 싣는다(설명 +1,400자쯤, 부를 때마다 드는 읽기 한 번을 없앤다).
 * 2026-11-17(작업 I): 갈래 C·D·F 가 op 를 더해 4,389자가 됐다(모델 호출마다 실리는 고정 글). 도구 설명에는 op 마다 짧은 꼴(BRIEF — 인자 이름·필수 여부와
 * 모델이 틀리기 쉬운 규칙만)을 싣고, 자세한 뜻은 sig(read view='guide' id='ops' · 꼴 오류 글)에 둔다. BRIEF 를 고치면 그 op 의 schema·prepareOps 와 대조한다
 * (틀린 꼴 한 줄이 중복 제안을 남긴 일이 있다 — §10.4 2차 T09). 시험: tests/mcp_v2_flow.test.mjs 의 크기 한도·꼴 대조
 */
const BRIEF = {
  tighten: "{op:'tighten', at, line_down?|line?, condense?:90~100, reason?} — 쪽 맞추기: 글은 그대로 줄 간격·장평·자간을 허용 범위 안에서(분량·어림·op 는 read(view='tighten'))",
  // 2026-11-19(+136자 — §17): 칸 주소 = 칸의 문단 전체, whole 의 줄바꿈 = 문단 나눔, 칸 안에 넣기. 실제 Codex 실행 3건이 문단 21개인 칸을 다시 쓰지 못했다
  // (칸 주소의 whole:true 가 첫 문단만 바꿨고, 칸 문단 뒤 insert 는 표 밖 본문으로 갔다 — 설명에 칸 안 문단을 다루는 길이 없었다)
  replace: "{op:'replace', at, find|whole:true, with, occurrence?, style?, reason?} — find(그 문단에 그대로 있는 글)를 with 로. 같은 글이 여럿이면 occurrence 번째(1부터). 빈 문단·빈 칸에 넣기는 find:''. whole:true 의 with 줄바꿈은 문단 나눔. at 이 칸({table,row,col})이면 find 는 칸 전체에서 찾고 whole:true 는 칸의 문단 전체를 with 의 줄들로 다시 쓴다. 글을 다 지워도 빈 문단은 남는다(문단째 지우기는 delete_paragraphs)",
  insert: "{op:'insert', after, paragraphs:[{text|runs, style?, format?}…] | text, reason?} — after 뒤에 차례대로(빈 줄 text:''. after 가 표 칸 문단이면 그 칸 안에 — 글만). 글 일부 서식은 runs:[{text, char:{bold:true}}, {text}]. 새 쪽 시작은 format:{paragraph:{pageBreakBefore:true}}. 같은 after 의 넣기(insert·table·figure)는 낸 차례대로 놓인다",
  table: "{op:'table', after, rows:[[칸 글…]…], header_rows?(기본 1), caption?, unit?, notes?, reason?} — caption 은 제목만(번호 자동). unit:'명, %' → 표 앞 단위 줄, notes:'주: …'|[…] → 표 아래 주석(서버가 문단으로 붙인다)",
  table_edit: "{op:'table_edit', table, ops:[…], reason?} — 있는 표 고치기. ops 항목: {op:'insert_rows', row, position?:'below'|'above', values?:[[칸 글…]]} · {op:'delete_rows', rows:[…]} · {op:'fill', range:{row_from,row_to,col_from?,col_to?}, color:'#RRGGBB'} · delete_cols·insert_cols·merge·unmerge·border·col_widths·row_height·cell_align·table(인자는 read view='guide' id='table_edit')",
  // 2026-11-18(+190자): 범위·표 대상 — 실제 Codex 실행이 칸마다 op 3,141개를 냈다(한도 초과·120초 시간 초과, §15)
  format: "{op:'format', at, find?, style?, char?:{bold,italic,underline,sizePt,font,color:'#RRGGBB'…}, paragraph?:{align,lineSpacing:{type:'PERCENT',value},indentPt…,tabs,pageBreakBefore:true|false}, reason?} — 내어쓰기 = indentPt 음수(첫 줄은 leftMarginPt 자리에서 시작하고 둘째 줄부터 그만큼 들어간다). at: 문단·칸 | 목록 | 범위 's0/p3..p9'·구역 's1'·'*'(본문 문단) | 표 's0/p3#t0'(모든 칸) | {table, row_from?, row_to?, col_from?, col_to?} | {style:'기존 스타일'} | {same_as:'s0/p12'}(같은 꼴 전체). find는 글 일부. 여러 칸·문단은 범위·표 꼴 한 op 로",
  // 2026-11-18(+215자): 스타일 들여오기 — 같은 실행이 '새 스타일을 만들 도구가 없다'며 문단·칸마다 직접 서식을 줬다(§15)
  styles: "{op:'styles', import?:'standard', define?:[{name,base?,char?,paragraph?,applyToBase?}], update?:[{name,char?,paragraph?}]} — 표준서식 들여오기·생성. applyToBase:true 또는 update로 동일 스타일 전체 적용. 글머리표 등은 read(view='guide',id='styles'), 이름은 read(view='styles')",
  delete_objects: "{op:'delete_objects', at, kinds?:['table'|'figure'|'shape'|'chart'], reason?} — 개체째 지운다(안의 글도). at: 's0/p3'·목록·'s0/p3..p9'·'s2'·'*'",
  // 2026-11-19(+45자 — §17): 표 칸 안 문단. 실제 Codex 실행이 칸 문단 20개를 지우려다 꼴 오류를 받고 글만 비워 빈 문단을 남겼다
  delete_paragraphs: "{op:'delete_paragraphs', at, reason?} — 본문 문단을 통째로(안의 표·그림까지, 빈 줄 없이). at: 's1/p8'·'s1/p8..p13'·이어진 목록(한 구역, p0 제외) | 표 칸 안 문단 's0/p3/n9'·'s0/p3/n9..n12'·목록(한 칸)",
  move_paragraphs: "{op:'move_paragraphs', at, after|before, reason?} — 원본 그대로(표·서식째) 옮긴다. 같은 구역, 옮기기 전 주소",
  // 2026-11-17(안전장치): 쪽 배경 그림도 지운다는 것과 background(+29자 — 실제 24쪽 문서에서 배경이 글을 덮었다), 쪽을 넘는 표 잇기(join_pages)와 되풀이 머리행을
  // 버린 줄로 알린다는 것(+59자 — 같은 실행에서 모델이 join_pages:false 로 표 24개를 냈다. 되풀이 머리행은 engine/layout.js analyzeLayout dropped). 'drop?' 은 sig·guide 에만
  objects_to_body: "{op:'objects_to_body', at?, join_pages?, remove_rest?, background?, …} — 글상자·괘선으로 그린 쪽을 본문 문단·표로 옮기고(글은 서버가 그대로 옮긴다) 그 글상자·선·쪽 배경 그림을 지운다('behind' = 배경을 글 뒤로). 쪽을 넘는 표는 열 구조가 같으면 한 표로 잇는다(되풀이 머리행은 버린 줄로 알림, join_pages:false = 쪽마다 따로). 남는 개체까지 지우려면 remove_rest:true(같은 문단의 delete_objects 는 이 op 에 합쳐진다). at 생략 = 전체",
  memo: "{op:'memo', at, text, find?} — 의견 메모. 답글은 {op:'memo', reply_to:'memo3', text}",
  alternatives: "{op:'alternatives', at, find, options:[{text, reason?}…]} — 여러 안(비교 요청 때만)",
  fill: "{op:'fill', fields:[{name, value, occurrence?}…], reason?} — 누름틀. name 만 주면 그 이름의 칸 모두, 한 칸만은 occurrence(0부터 — read view='fields' 차례). 값은 한 줄",
  toc: "{op:'toc', at?, after?, create_if_missing?, collect_styles?, styles?, lists?, replace?, apply_styles?, one_line?, apply_now?} — 차례 새로 고침(없으면 create_if_missing:true + after). 항목은 반영 때 모은다. apply_now 는 지시받았을 때만. 수준: read guide id='toc'",
  // 숨긴 op(HIDDEN_OPS) — OPS_BRIEF 에는 싣지 않는다. read view='guide' id='chart' 가 이 줄을 앞에 보인다
  chart: "{op:'chart', after, chart:{type:'bar'|'line'|'pie'…, title?, categories?, series?:[{name, values}]}, source_table?:{table, header_row, category_col, value_cols, data_rows}, width_mm?, height_mm?, caption?, notes?} — 한/글 차트(값은 categories·series 또는 source_table). caption = 아래 [그림 N] 제목(번호 자동)",
  // 2026-11-18: 차트·그래프도 여기로 온다(chart 줄을 뺀 290자 가운데 +215자) — 직접 그리는 법(svg 의 비율·글자·글꼴, 미리보기)과 문서에 맞추기. 자세한 것은 sig(guide id='ops')
  figure: "{op:'figure', after|replace, svg|attachment_id|preview, caption?, notes?, width_mm?} — 그림 넣기·바꾸기. 차트·그래프·도식 등 시각화는 직접 그린다: svg(viewBox 로 비율, 글자는 viewBox 단위로 크게, font-family 생략 — 서버가 한글 글꼴 PNG 로 그린다) 또는 만든 그림 파일의 attachment_id. 값은 지시·문서·첨부의 것, 색·글꼴은 문서의 기존 그림에 맞추고 preview_figure 로 겹침·잘림을 보고 본 그대로면 svg 대신 preview:id. caption = 아래 [그림 N] 제목(번호 자동 — 제목은 캡션이 맡는다), notes 는 새 그림만",
  replace_all: "{op:'replace_all', find, with, at?, word?, ignore_case?, reason?} — 범위(기본 '*')의 본문·표 칸·캡션·글상자·머리말·꼬리말·각주에서 모두 바꾼다(바탕쪽·메모 제외). word:true = 낱말 단위(조사가 붙은 곳은 빠진다)",
  withdraw: "{op:'withdraw', pids:[12,13] | all:true} — 이 요청에서 낸 내 대기 제안을 거둔다(고쳐 다시 낼 때)",
};
const BRIEF_STRUCTURE = "쪽 구성(section 은 0부터 — 화면의 '구역 2' = 1): {op:'paper', section, margins?:{left,right,top,bottom,header,footer}, width_mm?, height_mm?, orientation?:'portrait'|'landscape'} · {op:'header'|'footer', section, text?|clear?} · {op:'page_number', section, position?:'BOTTOM_CENTER'…, start?|clear?} · section·split_section·merge_section·master_page — 인자는 read view='guide' id='ops'|'page'";
export const OPS_BRIEF = ['replace', 'insert', 'table', 'table_edit', 'format', 'tighten', 'styles', 'delete_objects', 'delete_paragraphs', 'move_paragraphs', 'objects_to_body', 'memo', 'alternatives', 'fill', 'toc', 'figure', 'replace_all', 'withdraw'].map((k) => `· ${BRIEF[k]}`).join('\n')
  + `\n· ${BRIEF_STRUCTURE}`;

// v3(실험 연결) 표 op 안내(2026-11-20 — docs/MCP_REDESIGN_2026-11-16.md §20): 병합(merges)·본보기 표(like)·칸 안 줄바꿈(2026-12-20 부터 칸 글의 줄바꿈 = 칸 안 문단 나눔, ⏎ = 문단 안 줄바꿈)·적은 그대로의 단위 문구.
// 단위·주석을 둘지, 어디에(표 안 행·표 밖 문단·왼쪽·오른쪽) 둘지는 정하지 않는다 — 문서마다 다르므로 모델이 문서의 기존 표를 보고 고른다(사용자 결정).
// v2 의 BRIEF.table·OPS.table.sig 는 그대로(v2 기본 연결의 계약)
const TABLE_V3 = {
  sig: "{op:'table', after, rows:[[칸 글…]…], header_rows?, caption?, merges?, like?, unit?, notes?, reason?} — 새 표(caption 은 제목만 — 번호는 자동). 칸 글의 줄바꿈은 칸 안 문단 나눔, 문단 안 줄바꿈은 ⏎. merges:['r0c0:r0c5',…] = 합칠 칸(read 의 병합 표기와 같다 — 0부터, 왼쪽 위 칸 글이 남으니 덮이는 칸은 빈 글로). like:'s0/p3#t0' = 그 표의 모양(칸 테두리·글자·정렬·열 폭, 캡션을 주면 캡션 자리까지 — 오른쪽 캡션 표는 오른쪽·그 폭)을 따른다 — 행·열 수가 같으면 칸마다 그대로이고, merges 를 주지 않으면 그 표의 병합도 따른다. unit·notes 는 고를 수 있는 인자 — 표 앞 단위 줄·표 아래 주석 문단을 붙인다(unit 은 적은 글 그대로 — 괄호로 감쌌거나 '단위:'가 든 글은 그대로, 단위 낱말만 주면 '(단위: …)'). 단위·주석을 둘지, 표 안 행과 표 밖 문단 가운데 어디에 둘지는 문서의 기존 표를 보고 정한다(표 안이면 rows 에 넣고 merges). after 가 표 칸 문단이면 그 칸 안에 새 표(칸 폭에 맞춘 글자처럼 취급 표 — unit·notes 도 본문 표와 같이).",
  brief: "{op:'table', after, rows:[[칸 글…]…], header_rows?(꼴의 머리행 수, 일반 표는 1), total_row?(look 의 합계 꼴), caption?, col_widths?:[열마다 비율](없으면 서버가 글 길이로), merges?:['r0c0:r0c5'…], like?:'표 열쇠'|{attachment_id, resource?, table}, unit?, notes?, reason?} — caption 은 제목만(번호 자동). 칸 글 줄바꿈 = 칸 안 문단(⏎ = 문단 안 줄바꿈). merges = read 의 병합 표기(덮이는 칸은 빈 글). like = 그 표 모양 따르기({attachment_id, resource?, table:'s0/p13'} = 첨부·skill 예시의 표, 크기가 같으면 칸·열 폭·병합까지, 캡션 자리도). look = 표 꼴(칸 너비·선·배경·높이·칸 글 모양 — 서버가 입힌다): {attachment_id:<.skill 첨부>, name:'꼴 이름'}(skill 의 꼴 — SKILL.md '표 꼴') 또는 꼴 JSON(read(view='guide', id='look')). 도식 표(칸 테두리로 그린 상자·연결선 — 체계도·관계도·절차도)는 {op:'table', after, diagram:{cols_mm, rows_mm, boxes:[{at, text, …}], lines?, frames?}} 로 — rows·merges·look 은 서버가 만든다(꼴: read(view='guide', id='diagram'), 문서에 있는 표의 도식 꼴: read(view='diagram', id=표)). page_break_before:true = 표 문단을 새 쪽에서, edits = 이 새 표를 더 고칠 table_edit 의 ops(배경·선·줄 넣기 등 — 반영 전이라 table_edit 로는 못 고친다). unit·notes = 표 앞 단위 줄·표 아래 주석 문단(unit 은 적은 글 그대로). 단위·주석을 둘지, 표 안 행·밖 문단 어디에 둘지는 문서의 기존 표를 보고 정한다. after 가 표 칸 문단이면 그 칸 안에 새 표(칸 폭에 맞춘 글자처럼 취급 표).",
};
// v3 표 고치기(2026-11-27 — docs/MCP_REDESIGN_2026-11-16.md §23): 표 속성 {op:'table'} 에 캡션 자리(caption_position·caption_align·caption_width_mm).
// 칸 안 표(표 안의 표 안의 표…)도 그 표 열쇠로 고친다. v2 의 table_edit 꼴(OPS.table_edit·BRIEF.table_edit)은 그대로
TABLE_V3.briefBase = "{op:'table', after, rows:[[칸 글…]…], header_rows?(기본 1), caption?, merges?:['r0c0:r0c5'…], like?:'표 열쇠', unit?, notes?, reason?} — caption 은 제목만(번호 자동). 칸 글 줄바꿈 = 칸 안 문단(⏎ = 문단 안 줄바꿈). merges = read 의 병합 표기(덮이는 칸은 빈 글). like = 그 표 모양 따르기(크기가 같으면 칸·열 폭·병합까지, 캡션 자리도). unit·notes = 표 앞 단위 줄·표 아래 주석 문단(unit 은 적은 글 그대로). 단위·주석을 둘지, 표 안 행·밖 문단 어디에 둘지는 문서의 기존 표를 보고 정한다. after 가 표 칸 문단이면 그 칸 안에 새 표(칸 폭에 맞춘 글자처럼 취급 표).";   // 기관 서식 skill 꺼짐 = 기능 전 글
// [hwpx-cowork] 2026-12-03 기관 서식 skill: v3 table 의 like 는 문서 안 표 열쇠 또는 {attachment_id, resource?, table}(예시·조각의 표 — 서버가 table_like 로 푼다)
// [hwpx-cowork] 2026-12-03(사용자 지시 — skill 재설계: 끼워 넣기 없이 서식을 묘사해 그린다) 표 꼴(look) — engine/agency/table-look.js 의 JSON.
// 이름으로 고를 때 {attachment_id:<.skill 첨부>, name:'예산 표'}(서버가 묶음의 agency/looks.json 에서 푼다), 직접 묘사할 때 꼴 JSON 그대로
// [hwpx-cowork] 2026-12-04 묶음과 직접 입력의 검증 규칙은 같다.
export { TableLookSchema, GradientSchema };
const LookRefSchema = z.object({ attachment_id: z.string().min(1).max(64).optional(), name: z.string().trim().min(1).max(60), pictures: z.boolean().optional() }).strict();   // [hwpx-cowork] 2026-12-04 문서에 지정한 skill 이면 attachment_id 생략
TABLE_V3.schema = OPS.table.schema.extend({ like: z.union([z.string().min(1).max(200), z.object({ attachment_id: z.string().min(1).max(64), resource: z.string().min(1).max(300).optional(), table: z.string().regex(/^s\d+\/p\d+(?:#t\d+)?$/) }).strict()]).optional(),
  look: z.union([LookRefSchema, TableLookSchema]).optional(), total_row: z.boolean().optional(), page_break_before: z.boolean().optional(), col_widths: z.array(z.number().positive()).min(1).max(60).optional(),   // [hwpx-cowork] 2026-12-25(9) 열마다 너비 비율(table_edit col_widths 의 widths 와 같은 뜻) — 없으면 서버가 글 길이로
  notes_writing: z.unknown().optional(),
  // [hwpx-cowork] 2026-12-04 같은 호출에서 만든 표의 후속 고치기(새 표는 반영 전이라 table_edit 로 따로 고칠 수 없다 — 그 표 제안 안에서 반영 때 한다)
  edits: z.array(z.record(z.string(), z.unknown())).min(1).max(2000).optional() }).strict();
const TABLE_EDIT_V3 = {
  sig: "{op:'table_edit', table, ops:[{op:'delete_rows'|'insert_rows'|'delete_cols'|'insert_cols'|'merge'|'unmerge'|'border'|'fill'|'col_widths'|'row_height'|'cell_align'|'table', …}], reason?} — 있는 표의 줄·칸·합치기·테두리·너비·캡션 자리. 줄 넣기 {op:'insert_rows', row, position:'below'|'above', values:[[칸 글…]]}(합계 줄처럼 새 줄과 글을 한 번에), 배경 {op:'fill', range:{row_from,row_to,col_from?,col_to?}, color:'#RRGGBB'}, 줄 높이 {op:'row_height', rows:[0], height_mm}(rows 를 빼면 모든 줄), 캡션 자리 {op:'table', caption_position:'TOP'|'BOTTOM'|'LEFT'|'RIGHT', caption_align?:'TOP'|'CENTER'|'BOTTOM'(옆 캡션의 세로 맞춤 — 예: 오른쪽 아래 = RIGHT+BOTTOM), caption_width_mm?} — 캡션이 없는 표는 caption:'제목'(번호 자동)을 함께 주면 새 캡션을 그 자리에 넣는다. table 은 그 표 열쇠(칸 안 표도 read 의 ▦ 열쇠 그대로, 지금 자리는 read 의 '캡션(위치: …)'), 그 밖의 인자는 read view='guide' id='table_edit'",
  brief: "{op:'table_edit', table, ops:[…], reason?} — 있는 표 고치기. ops 항목: {op:'insert_rows', row, position?:'below'|'above', values?:[[칸 글…]]} · {op:'delete_rows', rows:[…]} · {op:'fill', range:{row_from,row_to,col_from?,col_to?}, color:'#RRGGBB'} · 캡션 자리 {op:'table', caption_position:'TOP'|'BOTTOM'|'LEFT'|'RIGHT', caption_align?:'TOP'|'CENTER'|'BOTTOM'(옆 캡션 세로 맞춤), caption?:'제목'(캡션 없는 표에 새로 — 번호 자동)} · delete_cols·insert_cols·merge·unmerge·border·col_widths·row_height·cell_align·table(인자는 read view='guide' id='table_edit'). 칸 안 표도 그 ▦ 표 열쇠로",
  schema: z.object({ op: z.literal('table_edit'), table: z.string().min(1), ops: z.array(TableOpSchemaV3).min(1).max(2000), reason }).strict(),
};
// [hwpx-cowork] 2026-12-03 기관 서식 skill(켬): 차례를 스타일로 모으기(collect_styles — 표 칸 안 제목 띠도)·차례 문단 스타일(styles)
// 2026-12-04 차례 수준({style, level})·항목은 반영 때 모음. 2026-12-21 표 칸 안 문단(칸 안 표까지)도 모은다 — 한/글 2022 실측(엔진 toc.rs toc_cell_titles), replace·lists 더함
const TOC_AGENCY_BRIEF = "{op:'toc', at?, after?, create_if_missing?, collect_styles?:['장 제목 스타일', {style:'절 제목 스타일', level:2}, …], styles?:{title?, level1?, level2?, level3? … level9?}, replace?:'s0/p15..p20', lists?, apply_styles?, one_line?, apply_now?} — 차례 새로 고침(없으면 create_if_missing:true + after). 항목은 반영 때 모은다. collect_styles = 그 스타일의 본문 문단을 차례 항목으로 모은다(문자열 = 수준 1, {style, level} = 그 수준 — 표 칸 안 문단도 모은다; 있는 차례에 다른 목록을 주면 모을 스타일을 그 목록으로 바꿔 새로 고친다), styles = 차례 제목·수준마다 항목에 입힐 스타일 이름(차례 스타일이 없는 문서는 표준서식 기본 차례 스타일을 들여 쓴다), replace = 손으로 쓴 목차 문단 범위를 이 차례로 바꾼다(차례 반영 뒤 지움 — 제목 스타일 입히기 format keep_look·차례 줄 스타일 정의와 한 호출로). apply_now 는 지시받았을 때만. 자세히: read(view='guide', id='toc')";

// [hwpx-cowork] 2026-12-04 차례 자세한 안내(게으른 안내 — read(view='guide', id='toc') 로 물을 때만). 늘 보이는 op 목록에는 한 줄만 둔다
export const TOC_GUIDE = [
  "차례(toc op) — 자세히",
  "· 꼴: {op:'toc', at?, after?, create_if_missing?, replace?, lists?, heading?, collect_styles?, styles?:{title?, level1? … level9?, captions?}, apply_styles?, one_line?, apply_now?, reason?}",
  "· 차례가 없으면 create_if_missing:true + after(차례를 넣을 자리 바로 앞 문단). 있으면 at(차례 안 문단 — 없으면 첫 차례)을 새로 고친다.",
  "· lists = 새 차례에 넣을 목록(기본 ['title','table','picture'] — 한/글처럼 목록마다 머리 줄 <제목 차례>·<표 차례>…). 제목 차례만이면 lists:['title']. 머리 줄 글은 한/글이 새로 고칠 때마다 다시 쓰므로 바꾸지 않는다.",
  "· 항목은 반영할 때 그때 문서에서 모은다 — 같은 요청의 다른 제안을 먼저 반영하고 차례는 맨 뒤에 만든다(사람이 [모두 반영]할 때도). 그래서 빈 새 문서에서 제목 insert 들과 toc 를 한 edit 호출에 함께 내도 된다.",
  "· 자리: 같은 호출에서 같은 after 의 넣기(insert·table·figure)와 함께 내면 낸 차례대로 놓인다 — 표지 뒤·1장 앞이면 ops 를 [표지 insert, toc, 1장 insert …] 차례로. 따로 낸 호출의 차례는 after 바로 뒤.",
  "· heading:'목 차' = 차례 첫 줄 글(없으면 '<제목 차례>'). 서버가 새로 고칠 때는 바꿔 쓴 제목을 남긴다. 한/글에서 직접 새로 고치면 '<제목 차례>' 로 돌아간다.",
  "· 모으는 것: 개요 문단(개요 1~3)과 표·그림 캡션은 늘 모은다. collect_styles = 그 스타일의 본문 문단도 모은다 — 문자열은 수준 1, {style, level} 은 그 수준(1~9): collect_styles:['장 제목', {style:'절 제목', level:2}, {style:'항 제목', level:3}]. 수준 N 항목은 문서의 '차례 N' 스타일 꼴(없으면 그보다 얕은 가장 깊은 차례 스타일)로 들어간다 — styles 의 levelN 을 주면 그 수준 항목은 그 스타일(주지 않은 수준은 바로 위 수준의 것). 한/글 차례 만들기는 스타일로 모은 항목을 모두 1수준 한 스타일로 넣는다 — 수준마다 꼴이 다른 차례는 collect_styles 의 level 과 styles 의 levelN 으로 낸다. 스타일 이름은 read(view='styles').",
  "· 차례 스타일이 없는 문서(차례제목·차례1 이 없다)에 차례를 만들면 표준서식 기본 차례 스타일(차례제목·차례1·차례2)을 들여 쓴다(있는 차례 스타일은 그대로). 모을 제목에 스타일이 없는 문서(제목을 직접 서식으로만 꾸민 문서)는 수준마다 제목 스타일을 정해 입히고({op:'styles', define:[{name, from:{at:<그 수준 제목 문단>}}]} + {op:'format', at:[…], style}) 차례를 낸다 — 셋을 한 edit 호출에 함께 내도 된다(차례는 맨 뒤에 반영된다).",
  "· 직접 쓴 목차(손 차례)를 한/글 차례로 바꾸기(한 호출): ① 제목 스타일 정의·입히기(위 — 이미 꾸민 제목은 {op:'format', at:[…], style, keep_look:true} 로 보이는 꼴은 그대로 스타일 이름만 단다) ② 손 차례 줄의 꼴을 수준 스타일로 정의 {op:'styles', define:[{name:'차례 장', from:{at:<손 차례의 장 줄>}}, {name:'차례 절', from:{at:<절 줄>}, paragraph:{leftMarginPt:<들여쓰기>}}]}(손 차례가 줄 앞 빈칸으로 들여 쓴 줄이면 빈칸은 스타일에 담기지 않으므로 그만큼을 leftMarginPt 로 — 빈칸 하나 ≈ 글자 크기의 반) ③ {op:'toc', replace:<손 차례 문단(범위 's0/p15..p20')>, lists:['title'], collect_styles:['장 제목', {style:'절 제목', level:2}], styles:{level1:'차례 장', level2:'차례 절'}} — 차례는 그 앞 문단 뒤에 생기고 손 차례 문단은 차례를 반영한 뒤에 지워진다(같은 호출의 스타일 정의가 손 차례 줄을 본보기로 읽은 뒤).",
  "· 있는 차례에 그 차례가 모으지 않는 스타일을 collect_styles 로 주면 모을 스타일을 그 목록으로 바꿔 새로 고친다(개요·표·그림 모으기·탭·채움은 그대로).",
  "· 표·그림 차례는 번호 종류가 표·그림인 캡션 개체를 모은다 — 캡션 없이 번호 종류만 있는 개체도 번호를 먹어 뒤 번호가 밀린다. 차례를 만들기 전에 read(view='numbering') 으로 번호 종류·캡션을 보고, 고칠 것은 번호 종류 op(표 {op:'table_edit', table, ops:[{op:'table', numbering:'none'|'table'|'picture'}]} · 그림 {op:'figure_edit', figure, numbering:'none'|'picture'})로 고친다.",
  "· 표 칸 안 문단(칸 안 표까지)도 그 스타일이나 제목 차례 표시 부호면 모은다(한/글 차례와 같다 — 쪽 번호는 그 칸이 놓인 쪽). 장 제목이 제목 표의 칸 안에 있는 문서는 그 칸 문단에 제목 스타일을 달아 모은다(format at:['s0/p16/n0', …], style, keep_look:true — 칸 문단 주소, 꼴은 그대로). 글상자 안 문단은 모으지 않는다.",
  "· 수준은 기억된다: 나중에 collect_styles 없이 {op:'toc', at} 로 새로 고쳐도 같은 수준. 편집기·한/글에서 직접 새로 고치면 스타일 항목이 모두 수준 1 이 되고, 다음 toc op 새로 고침에서 되살아난다. 수준을 바꾸려면 새로 고침에 collect_styles 로 다시 적는다(모으는 스타일 자체는 차례를 만들 때 정해진다).",
  "· apply_styles/styles = 차례 제목·항목에 스타일을 다시 준다(수준을 정한 항목은 그 수준의 스타일), one_line = 긴 항목을 한 줄로, apply_now = 지금 바로 반영(그렇게 지시받았을 때만).",
  "· 예(빈 새 문서, 한 호출): ops:[{op:'insert', after:'s0/p0', paragraphs:[{text:'2026 사업 계획', style:'표지 제목'}]}, {op:'toc', create_if_missing:true, after:'s0/p0', collect_styles:['장 제목', {style:'절 제목', level:2}]}, {op:'insert', after:'s0/p0', paragraphs:[{text:'1. 개요', style:'장 제목'}, {text:'1.1 배경', style:'절 제목'}, {text:'본문 …'}]}] → s0/p0 · 표지 · 차례(1. 개요 / 　1.1 배경) · 1장 …",
].join('\n');
TABLE_EDIT_V3.briefAgency = TABLE_EDIT_V3.brief.replace("{op:'fill', range:{row_from,row_to,col_from?,col_to?}, color:'#RRGGBB'}", "{op:'fill', range:{row_from,row_to,col_from?,col_to?}, color:'#RRGGBB' | gradient:{colors:['#3057B9','#A0B4E6'], angle?:90}} · 꼴 입히기 {op:'look', look:{name}|{skeleton}|꼴 JSON}(줄·칸·글 그대로) · 번호 종류 {op:'table', numbering:'none'|'table'|'picture'}(none = 캡션 없는 배치용 표, picture = 표 자체를 그림 번호로)");
// [hwpx-cowork] 2026-12-03 기관 서식 skill(켬): fill 에 그러데이션 {op:'fill', range, gradient:{colors:['#3057B9','#A0B4E6'], type?:'LINEAR', angle?:90}}
TABLE_EDIT_V3.schemaAgency = z.object({ op: z.literal('table_edit'), table: z.string().min(1), ops: z.array(TableOpSchemaAgency).min(1).max(2000), reason }).strict();
// [hwpx-cowork] 2026-12-03 기관 서식 skill(켬): skill 묶음의 그림(로고 등 — agency/images) {op:'figure', after, attachment_id:<.skill 첨부>, image:'로고', width_mm?}
const FIGURE_AGENCY_SCHEMA = OPS.figure.schema.extend({ image: z.string().trim().min(1).max(60).optional(), align: z.enum(['LEFT', 'CENTER', 'RIGHT']).optional() }).strict();
// 문서 끼워 넣기(v3 실험 — 2026-11-20 §21). 사용자 결정(같은 날 밤): 도구 설명(sig·brief — edit 설명·Codex 첫 입력·guide 'ops' 목록)에는 '이런 op 가 있다'만 싣는다 —
// 이 길로 문서를 만들라는 권유·효율 비교 문구를 넣지 않는다. 쓰는 법은 모델이 물을 때만(read view='guide' id='document' — 중립적 꼴 설명)
// [hwpx-cowork] 2026-12-03 기관 서식 skill 이 켜졌을 때의 꼴(resource·from·to·fill) — 꺼지면 아래 INSERT_DOCUMENT_V3_BASE(기능 전 글 그대로)
const INSERT_DOCUMENT_V3_AGENCY = {
  sig: "{op:'insert_document', after, attachment_id, resource?, from?, to?, fill?, new_section?, page_break_before?, page_setup?} — (실험) HWPX·HWP 첨부(또는 .skill 첨부 안 resource)의 본문(from~to 원본 문단 범위만)을 after 문단 뒤에 넣는다(제안 하나). new_section:true = 넣은 첫 문단부터 새 구역(새 쪽 — 용지·여백은 원본 구역의 것, 머리말·꼬리말·쪽 번호는 그 범위 시작에 유효한 것 · 범위 안의 부호는 제자리), page_break_before:true = 같은 구역에서 새 쪽, page_setup:true = 구역은 그대로 두고 그 구역에 원본의 쪽 설정(false = 빈 문서에 처음 넣는 예시 범위의 쪽 설정 기본을 끈다). fill 항목 = 글 바꾸기 {find, with} 또는 edit 의 op 하나(주소는 원본의 주소 — 넣기 전 원본 사본에 반영). 꼴: read(view='guide', id='document')",
  brief: "{op:'insert_document', after, attachment_id, resource?, from?, to?, fill?, new_section?, page_break_before?, page_setup?} — (실험) HWPX 첨부 본문(from~to)을 after 뒤에(new_section = 새 구역·새 쪽부터, page_setup = 그 구역에 원본 쪽 설정). 꼴: read(view='guide', id='document')",
  guide: [
    "문서 끼워 넣기(실험 — insert_document): HWPX 첨부(upload_result_file 로 올린 aid)의 본문 문단을 after 문단 뒤에 넣는다 — 넣은 문단 전체가 제안 하나.",
    "1. download_attachment_file({doc_id, attachment_id:'template'}) → 작업 폴더 in/ 에 '…-빈 서식.hwpx': 이 문서의 Contents/header.xml(스타일·글자·문단 모양·테두리)·바탕쪽·쪽 설정 그대로이고 본문은 구역마다 구역 정의 문단 하나. 제목·표를 이 문서와 똑같은 꼴로 하려면 attachment_id:'document'(이 문서 사본)도 받아 그 XML 을 본뜬다.",
    "2. 파이썬 등으로 zip 을 열어 Contents/section0.xml 의 첫 <hp:p>(hp:secPr 를 든 구역 정의 문단 — 그대로 둔다) 뒤에 <hp:p> 문단을 차례로 쓴다. 문단 꼴: <hp:p id=\"0\" paraPrIDRef=\"…\" styleIDRef=\"…\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\"><hp:run charPrIDRef=\"…\"><hp:t>글</hp:t></hp:run></hp:p> — 번호는 header.xml 의 hh:style(name·paraPrIDRef·charPrIDRef)에서 이름으로 고르거나 사본의 같은 꼴 문단에서 그대로 가져온다. 표는 사본의 표 문단(<hp:tbl> 포함)을 복사해 칸 글(hp:t)을 고친다(행을 늘리거나 줄이면 hp:tr 과 rowCnt·cellAddr rowAddr·cellSpan 을 맞춘다). 줄 정보(hp:linesegarray)는 빼도 된다. 개체·누름틀 id 는 서버가 새로 매긴다. zip 은 mimetype 을 맨 앞·무압축으로 다시 묶는다.",
    "3. upload_result_file({doc_id, request_id, path}) → aid. 4. edit 의 {op:'insert_document', after:'s0/p12', attachment_id:aid} — 넣은 문단 전체가 제안 하나(되돌리기 한 번). 다른 op 와 한 호출에 낼 수 있다(주소는 읽은 그대로). 먼저 dry_run 으로 문단·표 수를 볼 수 있다.",
    // [hwpx-cowork] 2026-12-25 새 내용을 쪽 설정이 다른 새 구역에 — 빈 서식을 파일 없이 원본으로(server/mcp2/service.js _templateSources)
    "새로 쓰는 내용을 쪽 설정이 다른 새 구역에 두기(가로 쪽 부록 등) — 길은 둘이다. ① 내용을 보통 op(insert·table·figure)로 넣고 같은 호출에 {op:'split_section', before_ref:'<그 내용의 첫 문단>'} + {op:'paper', section:<새 구역 번호>, orientation:'landscape'}(머리말·쪽 번호도 그 section 으로) — before_ref 는 넣기를 반영한 사본의 주소(read(view='pages'|'text', dry_run_id)), 그 구역 나눔은 앞 제안들이 반영된 뒤에 반영되는 제안 하나다. ② 그 내용을 제안 하나로 넣기: {op:'insert_document', after, attachment_id:'template', new_section:true, fill:[{op:'paper', section:0, orientation:'landscape'}, {op:'insert', after:'s0/p0', paragraphs:[…]}, {op:'table', after:'s0/p0', rows:[…], caption}]} — attachment_id:'template' 은 이 문서의 빈 서식(1의 그 파일에서 첫 쪽의 감추기·새 번호 부호만 뺀 것)을 서버가 붙여 원본으로 쓴다(맡은 요청에서). fill 의 op 는 그 빈 서식에 차례대로 반영되고(주소는 빈 서식의 것 — s0/p0 이 구역 정의 문단, 같은 after 의 넣기는 낸 차례대로), 넣은 첫 문단부터 새 구역이 되어 fill 의 paper 가 그 구역의 용지다. 머리말·쪽 번호는 앞 구역 것이 이어진다.",
    "skill 묶음 안 예시(기관 서식 skill): 뼈대가 있으면 {op:'skeleton', …}(SKILL.md '뼈대' 절)이 먼저다. 뼈대로 다루기 비효율적인 범위(여러 쪽 붙임 등)는 {op:'insert_document', after, attachment_id:<.skill 첨부>, resource:'agency/example.hwpx', from:'s0/p1', to:'s0/p9', fill?:[{find, with}]} — 그 예시의 문단 범위를 그대로(그림·표 모양째) 넣고 글은 fill 로 바꾼다. fill 항목은 edit 의 op 하나(같은 JSON — 주소는 예시의 주소, 예: {op:'replace', at:'s0/p4', whole:true, with}·{op:'delete_paragraphs', at:['s0/p7']}·{op:'table_edit', table:'s0/p5#t0', ops:[…]})도 된다 — 넣기 전 예시 사본에 차례대로 반영된다. 자세히는 read(view='guide', id='skill:write').",
    "범위와 뼈대 안의 한/글 차트는 원본 데이터와 대체 OLE가 함께 옮겨져 편집할 수 있다. 메모는 부호를 지우고 글을 옮긴다. 쪽 설정·머리말·꼬리말은 대상 구역의 설정을 따른다 — 범위 안의 머리말·꼬리말·쪽 번호·감추기·새 번호는 제자리로 옮겨지고, new_section:true 면 넣은 첫 문단부터 새 구역(새 쪽)이 되어 그 구역에 원본 구역의 용지·여백·바탕쪽과 그 범위 시작에 유효한 머리말·꼬리말·쪽 번호(skill 묶음이면 그 예시의 것)가 든다. 빈 새 문서의 맨 앞(s0/p0)이면 구역을 나누지 않고 첫 구역에 입힌다. page_setup:true 면 구역은 나누지 않고 넣은 곳의 구역에 같은 쪽 설정을 입힌다(쓴 문서를 그 서식으로 바꿀 때 — 따로 낸 paper·section 제안과 달리 같은 요청의 문단 수 변경과 부딪치지 않는다).",
  ].join('\n'),
};
const INSERT_DOCUMENT_V3_BASE = {
  sig: "{op:'insert_document', after, attachment_id} — (실험) HWPX 첨부의 본문을 after 문단 뒤에 넣는다(제안 하나). 꼴: read(view='guide', id='document')",
  brief: "{op:'insert_document', after, attachment_id} — (실험) HWPX 첨부의 본문을 after 문단 뒤에 넣는다. 꼴: read(view='guide', id='document')",
  guide: [
    "문서 끼워 넣기(실험 — insert_document): HWPX 첨부(upload_result_file 로 올린 aid)의 본문 문단을 after 문단 뒤에 넣는다 — 넣은 문단 전체가 제안 하나.",
    "1. download_attachment_file({doc_id, attachment_id:'template'}) → 작업 폴더 in/ 에 '…-빈 서식.hwpx': 이 문서의 Contents/header.xml(스타일·글자·문단 모양·테두리)·바탕쪽·쪽 설정 그대로이고 본문은 구역마다 구역 정의 문단 하나. 제목·표를 이 문서와 똑같은 꼴로 하려면 attachment_id:'document'(이 문서 사본)도 받아 그 XML 을 본뜬다.",
    "2. 파이썬 등으로 zip 을 열어 Contents/section0.xml 의 첫 <hp:p>(hp:secPr 를 든 구역 정의 문단 — 그대로 둔다) 뒤에 <hp:p> 문단을 차례로 쓴다. 문단 꼴: <hp:p id=\"0\" paraPrIDRef=\"…\" styleIDRef=\"…\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\"><hp:run charPrIDRef=\"…\"><hp:t>글</hp:t></hp:run></hp:p> — 번호는 header.xml 의 hh:style(name·paraPrIDRef·charPrIDRef)에서 이름으로 고르거나 사본의 같은 꼴 문단에서 그대로 가져온다. 표는 사본의 표 문단(<hp:tbl> 포함)을 복사해 칸 글(hp:t)을 고친다(행을 늘리거나 줄이면 hp:tr 과 rowCnt·cellAddr rowAddr·cellSpan 을 맞춘다). 줄 정보(hp:linesegarray)는 빼도 된다. 개체·누름틀 id 는 서버가 새로 매긴다. zip 은 mimetype 을 맨 앞·무압축으로 다시 묶는다.",
    "3. upload_result_file({doc_id, request_id, path}) → aid. 4. edit 의 {op:'insert_document', after:'s0/p12', attachment_id:aid} — 넣은 문단 전체가 제안 하나(되돌리기 한 번). 다른 op 와 한 호출에 낼 수 있다(주소는 읽은 그대로). 먼저 dry_run 으로 문단·표 수를 볼 수 있다.",
    "받지 않는 것: 차트(그림 figure 로). 메모는 부호를 지우고 글만 넣는다. 빈 서식의 구역 정의 문단(쪽 설정·머리말·꼬리말)은 넣지 않는다 — 이 문서 것을 쓴다(그 문단에 쓴 글만 보통 문단으로 넣는다).",
  ].join('\n'),
};
const insDoc = (agency = agencySkillOn()) => (agency ? INSERT_DOCUMENT_V3_AGENCY : INSERT_DOCUMENT_V3_BASE);
/** [hwpx-cowork] 2026-12-03 read(view='guide', id='look') — 표 꼴 JSON(기관 서식 skill 이 켜졌을 때만) */
// [hwpx-cowork] 2026-12-14 도식 표 꼴 안내(read(view='guide', id='diagram') — 기관 서식 켬). engine/agency/diagram-table.js diagramTable 이 푼다
export function diagramGuide() {
  return [
    "도식 표 — 칸 테두리로 그린 상자·연결선(추진 체계·관계도·절차도). 상자 글은 사람이 한/글에서 바로 고칠 수 있다. 그림(figure svg)으로 내도 된다 — 상자·연결이 격자에 맞추기 어려운 구조면 그림이 깔끔하다.",
    "꼴: {op:'table', after, diagram:{cols_mm:[열 너비…], rows_mm:[줄 높이…], line?:'SOLID 0.12 #000000'(상자 선 기본), boxes:[상자…], lines?:[연결선…], frames?:[틀…]}, caption?, page_break_before?, edits?} — rows·merges·look 은 주지 않는다(서버가 만든다).",
    // [hwpx-cowork] 2026-12-25 도식을 그림 번호로(운영 실험 12-24 — 두 실행기 모두 이 꼴을 냈다): 방금 만든 표의 캡션을 그림 캡션 꼴로 다시 짓는다(engine/table-edit.js)
    "· 캡션: caption 은 제목만 — 기본은 표 번호 '[표 n]'. 도식을 그림으로 세려면 edits:[{op:'table', numbering:'picture'}] — 캡션이 문서의 그림 캡션 꼴('[그림 n] 제목', 그림 캡션 자리)이 된다. 자리만 바꾸기는 edits:[{op:'table', caption_position:'BOTTOM'}]. edits 는 이 표 속성 항목만 받는다.",
    "· 격자: 열 cols_mm 개 × 줄 rows_mm 개, 칸 주소 r<줄>c<칸>(0부터). 열 너비 합 = 표 폭(본문 폭 안). 줄 높이는 최소 — 글이 많으면 늘어난다. 연결선만 지나는 줄·칸은 좁게(2~6mm).",
    "· 상자 {at:'r0c0' 또는 'r0c0:r1c3'(합친 칸 — 상자끼리 겹치지 않게), text(칸 안 문단 나눔 \\n · 문단 안 줄바꿈 ⏎), fill?:'#DFE6F7', line?:'SOLID 0.5 #000000'|'NONE'(네 변 같게) 또는 lines?:{top,bottom,left,right}, align?:'CENTER'(기본)|'LEFT'|'JUSTIFY', valign?:'CENTER'(기본)|'TOP', char?:{font, sizePt, bold, color, spacingPct}, paragraph?:{indentPt(내어쓰기는 음수), leftMarginPt}} — 화살표는 선 없는 상자 {at, text:'▼', line:'NONE'}, 선 없는 글(기관 이름 괄호 등)도 line:'NONE'.",
    "· 연결선(상자 밖 칸 경계의 선 토막): 세로 {v:<세로 경계 번호 — 0 = 맨 왼쪽, k = 칸 k 의 왼쪽 변>, rows:[첫 줄, 끝 줄]} · 가로 {h:<가로 경계 번호 — 0 = 맨 위, k = 줄 k 의 윗변>, cols:[첫 칸, 끝 칸]}, line? — 예: 줄 3~4 의 칸 2와 칸 3 사이 세로선 = {v:3, rows:[3,4]}. 상자 안을 지나면 거절.",
    "· 틀 {at:'r3c0:r14c13', line?|lines?} = 칸 범위를 두르는 선(단계 묶음 등). 상자가 아닌 칸은 선 없는 빈 자리다.",
    "· 빈 줄(상자 없는 줄)은 위아래 상자를 띄우는 간격이다 — 읽은 꼴의 gaps 가 그 자리·높이·위아래 상자를 준다. 상자를 빼거나 옮기면 그 둘레 빈 줄도 rows_mm 에서 함께 고치거나 뺀다(남은 빈 줄 아래 상자의 윗선은 따로 한 줄로 보인다).",
    // [hwpx-cowork] 2026-12-15 칸 안 새 도식 표(사용자 지시 — 표 안의 표 안의 표에서도)
    "· 자리: after 가 표 칸 문단이면 그 칸 안에 그린다 — 칸 안 표의 칸(표 안의 표 안의 표)도 같다. 칸 안 도식 표는 칸 흐름에 놓여 page_break_before 를 쓰지 않는다. 열 너비 합이 그 칸 안쪽 폭보다 넓으면 칸 밖으로 나온다(영수증 notes 가 안쪽 폭을 알린다).",
    "· 예(위 1 · 아래 3 조직도, 폭 150mm — 상자 가운데에서 선을 내리려고 상자를 두 칸에 걸친다): diagram:{cols_mm:[22.5,22.5,7.5,22.5,22.5,7.5,22.5,22.5], rows_mm:[10,4,4,10], boxes:[{at:'r0c3:r0c4', text:'총괄 기관', fill:'#DFE6F7'}, {at:'r3c0:r3c1', text:'참여 기관 1'}, {at:'r3c3:r3c4', text:'참여 기관 2'}, {at:'r3c6:r3c7', text:'참여 기관 3'}], lines:[{v:4, rows:[1,1]}, {h:2, cols:[1,6]}, {v:1, rows:[2,2]}, {v:4, rows:[2,2]}, {v:7, rows:[2,2]}]}",
    "· 기관 서식의 도식 표는 read(view='frame', id='<영역 번호>') 의 diagrams[].diagram 에 이 꼴로 있다 — 그대로 내면 예시 도식이 다시 그려진다. 상자를 더하고 빼고 글을 바꿔 새 구조로 낸다. 내기 전에 edit 의 dry_run 과 read(view='preview', dry_run_id) 로 모양을 본다.",
    "· 문서에 이미 있는 도식 표: read(view='diagram') = 도식 표 목록, read(view='diagram', id='<표 열쇠>') = 그 표의 이 꼴과 고치는 길. 상자를 넣고 옮기고 지울 때는 받은 꼴을 고쳐 한 호출에 {op:'table', after:'<그 표 문단>', diagram} 과 {op:'delete_paragraphs', at:'<그 표 문단>'} — 옛 표 자리에 새 도식 표가 놓인다. 첨부 문서의 표는 id='<첨부 aid>', at='<표 열쇠>'.",
  ].join('\n');
}

export function lookGuide() {
  return [
    "표 꼴(look) — 새 표의 모양을 서버가 입힌다(AI 는 칸 글과 꼴만 낸다): table {after, rows, header_rows?, total_row?, look}.",
    "· header_rows를 생략하면 학습한 머리행 수를 쓴다. 새 표 끝 첫 칸이 합계·소계·총계·계면 합계 꼴을 쓴다. total_row:true 또는 false로 직접 정할 수 있다.",
    "· skill 의 꼴: look:{attachment_id:<.skill 첨부>, name:'예산 표'} — SKILL.md '표 꼴' 절의 이름. 꼴 갈래 grid(자료 표 — 줄 수 자유: 머리행·본문·합계 줄 × 열마다 한 모양, 열 수가 달라도 첫·끝 열의 선·배경은 그 꼴 — 열 너비는 칸 글 길이로) / fixed(장식 표 — rows·cols 가 꼴과 같아야 한다, 덮이는 칸·빈 칸은 '').",
    "· 직접 묘사: look:{kind:'grid', col_widths_mm:[15,90,32,32], header_rows:1, header:[{height_mm:9.4, cells:[칸 꼴…]}], body:{height_mm:8, cells:[칸 꼴…]}, total?:{cells:[…], merges:[[0,1]]}}(cells 는 열마다 하나, 하나만 적으면 그 줄의 모든 열에 같은 꼴) 또는 {kind:'fixed', rows, cols, cells:[[칸 꼴…]…], merges?:['r0c1:r1c1'], row_heights_mm?}.",
    "· 칸 꼴: {lines:{left,right,top,bottom: 'SOLID 0.12 #000000'|'DOUBLE_SLIM 0.5 #000000'|'DASH 0.2 #1C3D62'|'NONE'}, fill?:'#E6EEF7'|{gradient:{colors:['#3057B9','#A0B4E6'], angle?:90}}, valign?:'CENTER', style?:'스타일 이름', char?:{font, sizePt, bold?, color?}, paragraph?:{align:'CENTER'}}.",
    "· 칸 안 여백: 칸 꼴의 padding_mm:{left,right,top,bottom}(mm). 있는 표에 입히기(줄·칸·글 그대로): table_edit {table, ops:[{op:'look', look:{name}|{skeleton:'뼈대 이름'}|꼴 JSON}]} — 문서에 지정한 skill 이면 attachment_id 생략.",
    "· 맞닿은 변은 서버가 한 값으로 맞춘다(머리행 아래 선 = 머리행의 bottom, 합계 줄 위 선 = 합계 줄의 top). page_break_before:true = 표 문단을 새 쪽에서(장 머리 띠).",
    // [hwpx-cowork] 2026-12-10 §5.1-9 되풀이 줄이기: 여러 번 쓰이는 꼴(칸 꼴·선 꼴 …)은 $defs 에 한 번(32,478 → 9,028자 — 받는 값은 같다)
    `JSON Schema($ref = 아래 $defs 의 같은 꼴):\n${JSON.stringify(z.toJSONSchema(TableLookSchema, { reused: 'ref' }))}`,
  ].join('\n');
}
// 그림 고치기(v3 — 2026-11-27 §25): 있는 그림의 캡션 자리. 구조 op(server/page-layout-schema.js FigureEditOpSchema — 쪽 구성 묶음 제안과 같은 길)
const FIGURE_EDIT_V3 = {
  sig: "{op:'figure_edit', figure, caption_position:'TOP'|'BOTTOM'|'LEFT'|'RIGHT', caption_align?:'TOP'|'CENTER'|'BOTTOM'(옆 캡션의 세로 맞춤 — 예: 오른쪽 아래 = RIGHT+BOTTOM), caption_width_mm?, caption?, numbering?:'none'|'picture'} — 있는 그림의 캡션 자리(캡션 글·그림은 그대로, 옆 캡션이 자리를 넘으면 그림을 줄여 맞춘다). 캡션이 없는 그림은 caption:'제목'(번호 자동)을 함께 주면 새 캡션을 그 자리에(생략하면 아래). numbering = 번호 종류(none 은 캡션 없는 그림만 — 그림 번호를 먹지 않게). figure = read 의 그림 주소('s0/p12#1' — 칸 안 그림도), 지금 자리는 read 의 그림 줄 '캡션(위치: …)'",
  brief: "{op:'figure_edit', figure:'s0/p12#1', caption_position:'TOP'|'BOTTOM'|'LEFT'|'RIGHT', caption_align?:'TOP'|'CENTER'|'BOTTOM', caption?:'제목'(캡션 없는 그림에 새로 — 번호 자동)} — 있는 그림의 캡션 자리(칸 안 그림도 그 그림 주소로)",
};
// [hwpx-cowork] 2026-12-02 v3: 표 칸 안 문단도 본문과 같은 op 로(사용자 지시 '표 안의 편집 = 본문 편집' — docs/MCP_REDESIGN_2026-11-16.md §29): 칸 문단 뒤 insert 의 서식,
// figure·(숨긴) chart 를 칸 안에, 개체가 든 칸 문단 지우기, 칸 안 문단 옮기기, 칸 문단의 개체 지우기. 칸 주소를 받는 꼴(schema)과 설명(sig·brief). v2 의 꼴·설명은 그대로
const CELL_V3 = {
  schema: {
    delete_objects: z.object({ op: z.literal('delete_objects'), at: z.union([z.string().min(1).max(200), z.array(z.string().regex(REF)).min(1).max(1000)]), kinds: z.array(z.enum(KINDS)).min(1).optional(), reason }).strict(),
    move_paragraphs: z.object({ op: z.literal('move_paragraphs'), at: z.union([z.string().min(1).max(200), z.array(z.string().regex(REF)).min(1).max(500)]), after: ref.optional(), before: ref.optional(), reason }).strict(),
  },
  sig: {
    insert: "{op:'insert', after, paragraphs:[{text, style?, runs?, format?}], reason?} — after 문단 뒤에 문단들을 차례대로(빈 줄은 text:''). 한 문단이면 text 만 줘도 된다. style = 문단 스타일 이름 — 빼면 앞 문단의 꼴을 잇는다(같은 요청이 앞 문단에만 준 format 은 잇지 않는다, 앞이 제목이면 그 문서의 본문 꼴). 앞과 다른 꼴인데 맞는 스타일이 없으면 '바탕글' 이나 styles.define 으로 만든 이름을 준다. 글 일부만 굵게 등은 text 대신 runs:[{text, char:{bold…}}, {text}]. 같은 after 에 낸 넣기(insert·table·figure)는 함께 반영하면 낸 차례대로 놓인다. after 가 표 칸 문단('s0/p3/n9')이면 그 칸 안, 그 문단 뒤에 넣는다 — style·format·runs 는 본문과 같이 입히고(쪽 나누기는 빼고), 글만 주면 모양은 같은 글머리로 시작하는 가까운 칸 문단을 따른다",
    figure: `${OPS.figure.sig}. after 가 표 칸 문단이면 그 칸 안에(글자처럼 취급·가운데, 폭은 칸 안쪽 폭 안 — width_mm 을 생략하면 칸 폭에 맞춘다)`,
    delete_paragraphs: "{op:'delete_paragraphs', at, reason?} — 본문 문단을 통째로(안의 표·그림까지, 빈 줄 없이) 지운다. at: 's1/p8' · 's1/p8..p13' · 이어진 목록(한 구역, p0 제외). 표 칸 안 문단도 통째로(안의 표·그림까지) 지운다: at 에 칸 문단 's0/p3/n9' · 범위 's0/p3/n9..n12' · 목록(한 칸의 문단들 — 떨어져 있어도 된다. 메모·처리하지 않은 변경 추적이 든 문단은 지우지 못한다, 칸의 문단을 모두 지우면 빈 문단 하나가 남는다)",
    move_paragraphs: "{op:'move_paragraphs', at, after|before, reason?} — 그 문단들을 원본 그대로(표·서식째) after 뒤·before 앞으로 옮긴다(같은 구역, 옮기기 전 주소). 표 칸 안 문단('s0/p3/n9'·범위·목록)은 같은 칸 안으로",
    delete_objects: "{op:'delete_objects', at, kinds?, reason?} — 표·그림·도형(글상자·선)·차트를 개체째 지운다(안의 글도 사라진다). at: 본문 문단 's0/p3' · 목록 · 범위 's0/p3..p9' · 구역 's2' · 문서 전체 '*' · 표 칸 안 문단 's0/p3/n2'(또는 그 목록). kinds: ['table','figure','shape','chart'] 가운데(없으면 모두). objects_to_body 로 옮기는 문단의 글상자·선은 그 op 가 지운다(함께 내면 서버가 그 op 에 합친다)",
  },
  brief: {
    insert: "{op:'insert', after, paragraphs:[{text|runs, style?(빼면 앞 문단 꼴), format?}…] | text, reason?} — after 뒤에 차례대로(빈 줄 text:''. after 가 표 칸 문단이면 그 칸 안에 — 서식도 본문처럼). 글 일부 서식은 runs:[{text, char:{bold:true}}, {text}]. 새 쪽 시작은 format:{paragraph:{pageBreakBefore:true}}. 같은 after 의 넣기(insert·table·figure)는 낸 차례대로",
    figure: `${BRIEF.figure}. after 가 표 칸 문단이면 그 칸 안에(칸 폭 안)`,
    delete_paragraphs: "{op:'delete_paragraphs', at, reason?} — 본문 문단을 통째로(안의 표·그림까지, 빈 줄 없이). at: 's1/p8'·'s1/p8..p13'·이어진 목록(한 구역, p0 제외) | 표 칸 안 문단 's0/p3/n9'·'s0/p3/n9..n12'·목록(한 칸 — 표·그림이 든 문단도)",
    move_paragraphs: "{op:'move_paragraphs', at, after|before, reason?} — 원본 그대로(표·서식째) 옮긴다. 같은 구역(표 칸 문단은 같은 칸 안), 옮기기 전 주소",
    delete_objects: "{op:'delete_objects', at, kinds?:['table'|'figure'|'shape'|'chart'], reason?} — 개체째 지운다(안의 글도). at: 's0/p3'·목록·'s0/p3..p9'·'s2'·'*'·칸 문단 's0/p3/n2'",
  },
};
const INSERT_AGENCY_SCHEMA = OPS.insert.schema.extend({ paragraphs: paragraphsWithWriting.optional() });
// [hwpx-cowork] 2026-12-10 있는 문단에 역할 간격 — 2026-12-18 writing 을 없앴다(받아 버림, 위 paragraphsWithWriting 참고)
const FORMAT_AGENCY_SCHEMA = OPS.format.schema.extend({ writing: z.unknown().optional() }).strict();
// [hwpx-cowork] 2026-12-04 조판 부호 op 는 늘 보이는 목록에 한 줄만(사용자 지시 — 자주 쓰지 않는 기능의 자세한 쓰는 법은 물을 때만: 기존 MCP·AI 편집 성능을 방해하지 않게).
// 종류별 값·예는 read(view='guide', id='code'), 지금 부호와 그 주소는 read(view='codes'). 시험 tests/mcp_codes.test.mjs 가 늘 보이는 도구 목록이 +400자 안인지 잰다
export const CODE_BRIEF = "{op:'code', action:'insert'|'update'|'delete', kind, at|code} — 조판 부호(새 번호·쪽 번호·머리말·각주 등). 꼴 read(view='guide',id='code'), 지금 부호 read(view='codes')";
const opsBriefV3 = (agency) => Object.keys(CELL_V3.brief).reduce((s, k) => s.replace(`· ${BRIEF[k]}`, `· ${CELL_V3.brief[k]}`),
  OPS_BRIEF.replace(`· ${BRIEF.table}`, `· ${agency ? TABLE_V3.brief : TABLE_V3.briefBase}`).replace(`· ${BRIEF.table_edit}`, `· ${agency ? TABLE_EDIT_V3.briefAgency : TABLE_EDIT_V3.brief}`).replace(`· ${BRIEF.toc}`, `· ${agency ? TOC_AGENCY_BRIEF : BRIEF.toc}`)) + `\n· ${FIGURE_EDIT_V3.brief}\n· ${insDoc(agency).brief}\n· ${CODE_BRIEF}`
  + (agency ? SKILL_BRIEF.map((l) => `\n· ${l}`).join('') : '');   // [hwpx-cowork] 2026-12-03 기관 서식 skill(v3 실험 — server/agency-skill.js, 켬일 때만)
// 꺼짐(기본) = 기관 서식 skill 을 넣기 전 글 그대로, 켬 = 새 줄까지(server/agency-flag.js)
export const OPS_BRIEF_V3_BASE = opsBriefV3(false);
export const OPS_BRIEF_V3_AGENCY = opsBriefV3(true);
export const OPS_BRIEF_V3 = OPS_BRIEF_V3_BASE;   // 예전 이름(시험·다른 모듈) = 기본(꺼짐) 글
/** 연결별 op 꼴 목록(edit 도구 설명·Codex 첫 입력) — v3 는 표 줄·칸 안 문단 줄이 다르다 */
/** edit 도구 설명의 op 꼴(MCP v3 — 첫 인자는 예전 surface 자리, 늘 v3). 기관 서식 skill(server/agency-flag.js)이 켜졌으면 그 줄까지 */
export const opsBrief = (_surface, { agencySkill = agencySkillOn() } = {}) => (agencySkill ? OPS_BRIEF_V3_AGENCY : OPS_BRIEF_V3_BASE);
// [hwpx-cowork] 2026-12-04 켜진 v3 안내에는 실제로 받는 꼴·그림·차례 인자를 표시한다.
function sigOf2(k) {
  if (k === 'table') return agencySkillOn() ? TABLE_V3.brief : TABLE_V3.sig;
  if (k === 'table_edit') return TABLE_EDIT_V3.sig;
  if (agencySkillOn() && k === 'figure') return CELL_V3.sig.figure + " · 묶음 로고는 {op:'figure', after, attachment_id, image:'그림 역할', align?}";
  if (agencySkillOn() && k === 'toc') return TOC_AGENCY_BRIEF;
  if (agencySkillOn() && k === 'insert') return CELL_V3.sig.insert + " 지정한 기관 서식의 역할 스타일(style)로 넣은 새 문단은 서버가 그 역할의 새 쪽·앞뒤 빈 줄을 예시대로 맞춘다(영수증 notes).";
  return CELL_V3.sig[k] || OPS[k].sig;
}

/**
 * [hwpx-cowork] 2026-12-04 조판 부호 op 의 자세한 꼴(read view='guide' id='code' — 늘 보이는 목록에는 CODE_BRIEF 한 줄만). 종류·값 이름은 engine/codes.js 의 표 그대로
 */
export function codeGuide() {
  return [
    "조판 부호 op(code) — 문단 자리의 조판 부호를 넣고(insert)·값을 바꾸고(update)·지운다(delete). 같은 호출의 쪽 구성 op 와 묶여 제안 하나(반영·거절·되돌리기는 사람). 지금 부호: read(view='codes', at?) → 줄마다 '[부호 주소] 이름(값) @글자 자리'.",
    "· insert: {op:'code', action:'insert', kind, at:'s0/p12'(본문)|'s0/p16/n0'(표 칸·글상자 안 문단), find?, occurrence?, side?:'before'|'after', …값}. 자리: find 가 없으면 문단 머리(각주·미주는 문단 끝), find 가 있으면 그 글 앞(각주·미주는 뒤 — side 로 바꿈), 하이퍼링크는 find 글 둘레, 단 정의는 늘 문단 머리.",
    "· update: {op:'code', action:'update', code:'s0/p12#c0', …바꿀 값}(kind 를 주면 그 종류인지 확인) · delete: {op:'code', action:'delete', code:'s0/p12#c0'} — 하이퍼링크·필드는 글을 남기고 부호만, 각주·미주는 안 글째. 구역 정의·덧말은 지우지 못한다(구역의 단 정의는 update 만).",
    `· new_number(새 번호로 시작) {num, num_type?:${NUM_TYPES.join('|')}(기본 PAGE)} — 예: 본문 1장 첫 문단에서 쪽 번호를 1부터 {op:'code', action:'insert', kind:'new_number', at:'s0/p30', num:1}`,
    `· page_number(쪽 번호 위치 — 그 문단 쪽부터) {position?:${PAGE_NUMBER_POSITIONS.join('|')}(기본 BOTTOM_CENTER), format?:${NUMBER_FORMATS.join('|')}(기본 DIGIT), side_char?:'-'(줄표, 기본 없음)} — 로마자는 format:'ROMAN_SMALL'. 구역 전체 설정은 page_number op`,
    `· page_hiding(감추기 — 그 쪽만) {hide:[${HIDE_ITEMS.join(', ')}]}(update 는 감출 것 전체를 다시 준다)`,
    "· header·footer(머리말·꼬리말 — 그 문단 쪽부터) {text | paragraphs:[{text|runs, style?}], apply_to?:'BOTH'|'EVEN'|'ODD'} — 안 문단 스타일 기본 '머리말'. 구역 첫 문단에 넣는 것은 header·footer op",
    "· columns(단 정의 — 그 문단부터) {count, type?:'NEWSPAPER'|'BALANCED'|'PARALLEL', gap_mm?(2단 이상 기본 8), line?:true(구분선), layout?:'LEFT'|'RIGHT'|'MIRROR'} — 한 단으로 되돌리기는 count:1",
    "· bookmark(책갈피) {name} — find 글 앞(없으면 문단 머리) · hyperlink {url} — find 글 둘레(find 필요), update 는 url",
    "· footnote·endnote(각주·미주) {text | paragraphs:[{text|runs, style?}]} — find 글 뒤(없으면 문단 끝), 번호는 자동(문서 차례로 다시 매김), 안 문단 스타일 기본 '각주'·'미주'",
    `· title_mark(제목 차례 표시 — 문단 글 머리) {exclude?:true(차례 숨김)} · auto_number(번호 넣기) {num_type?, format?} · page_start(홀짝 쪽 시작) {on:'ODD'|'EVEN'|'BOTH'}`,
    "· 새로 넣는 문단에 함께: insert 의 paragraphs:[{text, style?, codes:[{kind, …값, find?, side?}]}] — 넣기와 부호가 한 제안(본문 문단 뒤에만, 변경 추적 없이 들어가고 거절·되돌리기하면 함께 사라진다). 예: {op:'insert', after:'s0/p29', paragraphs:[{text:'제1장 서론', style:'개요 1', codes:[{kind:'new_number', num:1}]}]}",
    "· 주소는 read 가 보여 준 그대로(같은 호출 안의 앞 op 와 관계없이 반영 전 주소). 같은 본문 문단과 그 안(표 칸·머리말 등) 문단의 부호를 한 호출에서 함께 고치지 않는다. 쓰지 않는 값을 주면 받는 값 목록과 함께 오류가 난다.",
  ].join('\n');
}

/**
 * 모든 op 의 꼴(read view='guide' id='ops'). 숨긴 op(HIDDEN_OPS — chart)는 목록에 싣지 않고 끝에 한 줄로만 알린다(AI 가 op 를 찾아 물었을 때의 안내),
 * id='chart' 는 쓰는 조건·꼴·JSON Schema 를 준다
 */
export function opsGuide(topic = 'ops') {
  if (topic === 'document') return insDoc().guide;
  if (topic === 'code') return codeGuide();
  // [hwpx-cowork] 2026-12-04 기관 서식이 켜졌으면 이 안내에도 묶음 들여오기 꼴 — round5 문체부 AI 는 이 안내를 먼저 읽고 'standard' 꼴만 보아 역할 스타일을 추측해 정의했다
  if (topic === 'styles') return [
    ...(agencySkillOn() ? [STYLES_AGENCY_SIG, "기관 서식 skill 의 역할 스타일은 define 으로 새로 짓지 않고 묶음에서 들여온다: {op:'styles', import:{attachment_id:<.skill 첨부>, resource:'agency/example.hwpx'}, apply_now:true}. 같은 이름에 값이 다르면 서버가 문서의 것을 「이름_이전」으로 남기고 묶음 값으로 들인다(문서에 다른 기관 서식이 지정돼 있으면 문서 것 그대로가 기본 — 영수증에 다른 값). 몇 개만이면 import 의 only."] : [STRUCTURE_SIG.styles]),
    "read(view='styles')에서 사용 수와 실제 글머리표를 본다. 표준서식의 빈 네모는 read(view='styles',id='&□')로 찾을 수 있다. 후보가 여럿이면 표시된 실제 이름이나 ID 문자열을 쓴다.",
    "빈 네모 글머리표를 채운 네모로: {op:'styles',define:[{name:'채운 네모',base:'기존 이름',applyToBase:true,paragraph:{heading:{type:'BULLET',char:'■'}}}]}. 같은 이름 유지: {op:'styles',update:[{name:'기존 이름',paragraph:{heading:{type:'BULLET',char:'■'}}}]}. 한 제안에 사용 문단 수가 나온다.",
    "paragraph.heading은 하나를 고른다. {type:'BULLET',char:'■',color?:'#RRGGBB',sizePt?:12}, {type:'NUMBER',level:1,format:'HANGUL_SYLLABLE',pattern:'(^1)',start:3}, {type:'OUTLINE',level:2}(구역 개요 번호 사용), {type:'NONE'}. 수준은 1~10. 번호 모양은 DIGIT·ROMAN_CAPITAL·LATIN_SMALL 등. 글에 직접 입력한 □는 글 바꾸기로 다룬다.",
    "paragraph.tabs:{stops:[{posPt:72,type:'RIGHT',leader:'DOT'}],autoLeft?,autoRight?}. stops는 새 탭 위치 전체, []은 지정 탭 지우기. 종류 LEFT·RIGHT·CENTER·DECIMAL.",
    "paragraph.border:{bottom:{type:'SOLID',widthMm:0.5,color:'#23547B'},fill?:'#RRGGBB'|'none',offsetMm?:{left?,right?,top?,bottom?},connect?,ignoreMargin?}. all 또는 각 변을 지정한다. 표 셀 테두리는 table_edit. 문단별 굵게·들여쓰기 등 나머지 속성은 define(applyToBase)·update에서 유지한다.",
    "대상은 최종본 구역의 본문·표 칸·글상자·캡션·머리말·꼬리말·각주 등의 문단이다. 메모·삭제 개체·바탕쪽은 범위 밖이다. 글자 스타일(CHAR)은 정의 후 원하는 범위에 format으로 적용한다.",
  ].join('\n');
  // [hwpx-cowork] 2026-12-04 안내에도 현재 v3에서 실제로 검사하는 그러데이션 꼴을 보여 준다.
  if (topic === 'table_edit') return `table_edit 의 ops 항목(JSON Schema):\n${JSON.stringify(z.toJSONSchema(agencySkillOn() ? TableOpSchemaAgency : TableOpSchemaV3))}`;
  if (topic === 'chart') return ["chart op — 한/글에서 값·모양을 다시 편집하는 차트 개체. 사용자가 한/글 차트 개체를 명시해 요청했을 때만 쓴다. 그 밖의 차트·그래프·시각화는 figure 로 직접 그린다(기본).",
    `· ${BRIEF.chart}`, `JSON Schema:\n${JSON.stringify(z.toJSONSchema(OPS.chart.schema))}`].join('\n');
  // 숨긴 구조 op(restyle — 여러 문단 서식의 안쪽 이름)는 꼴에서 뺀다(모델에게 보이는 이름은 format 이다 — 2026-11-18 검증에서 이 JSON Schema 에 드러난 것을 고쳤다)
  if (topic === 'page') {
    const legacy = new Map([[StylesOpSchemaV3, StylesOpSchema], [SectionOpSchemaV3, SectionOpSchema]]);
    const shown = (o) => (o === SplitSectionStoredSchema ? SplitSectionOpSchema : o);   // [hwpx-cowork] 2026-12-25 late = 서버만 다는 표지(늦은 구역 나눔) — 모델이 읽는 꼴에는 싣지 않는다
    const options = StructureOpSchema.options.filter(o => {
      const v = o.shape.op;
      return !(v.options ?? [...(v.values || [])]).some(name => HIDDEN_OPS.includes(name) || V3_ONLY_OPS.includes(name) || name === 'code');
    });
    return `쪽 구성 op(JSON Schema):\n${JSON.stringify(z.toJSONSchema(z.union((agencySkillOn() ? options : options.map(o => legacy.get(o) ?? o)).map(shown)), { reused: 'ref' }))}`;
  }
  return ['edit 의 ops — 주소(at·after)는 read 가 보여 준 그대로 쓴다. 표 칸은 at:{table:\'s0/p3#t0\', row, col}(0부터).',
    ...Object.keys(OPS).filter((k) => !HIDDEN_OPS.includes(k)).map((k) => `· ${sigOf2(k)}`), ...Object.keys(STRUCTURE_SIG).filter((k) => k !== 'footer').map((k) => `· ${k === 'styles' && agencySkillOn() ? STYLES_AGENCY_SIG : STRUCTURE_SIG[k]}`), `· ${FIGURE_EDIT_V3.sig}`, `· ${insDoc().sig}`, ...(agencySkillOn() ? SKILL_BRIEF.map((l) => `· ${l}`) : []),
    '쪽 구성 op(paper·section·header·footer·page_number·master_page·split_section·merge_section)와 objects_to_body, styles 와 여러 문단 format, code 는 한 호출의 것을 묶어 제안 하나(되돌리기 한 번)로 낸다 — 그 안에서는 styles → 여러 문단 format → 나머지 차례로 반영된다.',
    "더 자세한 인자: read view='guide' id='table_edit' | 'page' | 'code'",
    "목록에 없는 op: 한/글 차트 개체(한/글에서 다시 편집하는 차트)는 사용자가 그것을 명시해 요청했을 때만 — read view='guide' id='chart'. 그 밖의 차트·그래프는 figure 로 직접 그린다."].join('\n');
}

/**
 * op 이름 하나의 자세한 꼴(read view='guide' id='replace' 처럼 op 이름으로 물었을 때 — 2026-11-19: 실제 Codex 실행이 그렇게 물었다가 표준서식 작성 지침을 받았다)
 * → 글 | null(op 이름이 아니거나 숨긴 op — 숨긴 op 는 드러내지 않는다)
 */
export function opGuide(name) {
  const key = String(name ?? '');
  if (key === 'toc') return `${TOC_GUIDE}\n모든 op 의 꼴: read view='guide' id='ops'`;   // [hwpx-cowork] 2026-12-04
  const sig = HIDDEN_OPS.includes(key) ? null : key === 'insert_document' ? insDoc().sig : key === 'figure_edit' ? FIGURE_EDIT_V3.sig : (Object.hasOwn(OPS, key) ? sigOf2(key) : key === 'styles' && agencySkillOn() ? STYLES_AGENCY_SIG : Object.hasOwn(STRUCTURE_SIG, key) ? STRUCTURE_SIG[key] : null);
  return sig ? `· ${sig}\n모든 op 의 꼴: read view='guide' id='ops'` : null;
}

// 꼴 오류 글. 모르는 키(unrecognized_keys)면 그 자리 객체가 받는 키를 덧붙인다(2026-11-17 문제 4:
// X05 의 chart.y_label·y_min 이 거절되자 모델이 축 제목을 빼고 다시 냈다 — 맞는 키 x_title·y_title 은 guide id='chart' 에만 있었다). 별칭으로 몰래 받지는 않는다
// [hwpx-cowork] 2026-12-11 오류 자리: 자리는 paragraphs[2].style 꼴(base = 앞에 붙일 자리 — 예 edits[1].ops), 받은 값이 짧은 글·수면 함께,
// 문단 주소 꼴이 틀리면 맞는 꼴도, 3건을 넘으면 남은 수(모델이 하나씩 고쳐 다시 내며 찾지 않게)
export const issuePath = (path, base = '') => (path || []).reduce((s, seg) => (typeof seg === 'number' ? `${s}[${seg}]` : `${s}${s ? '.' : ''}${String(seg)}`), base);
const valueAt = (raw, path) => { let v = raw; for (const seg of path || []) { if (v == null || typeof v !== 'object') return undefined; v = v[seg]; } return v; };
/** 받은 값 보이기 — 주소·열쇠처럼 빈칸 없는 짧은 글은 그대로(s0/p9#1), 그 밖의 글은 「」로 */
export const shownValue = (v, max = 40) => (typeof v === 'string' && v.length <= max && /^[\w/#.:\-]+$/u.test(v) ? v : quote(v, max));
const gotText = (v) => (typeof v === 'string' ? ` — 받은 값 ${shownValue(v, 40)}` : typeof v === 'number' || typeof v === 'boolean' || v === null ? ` — 받은 값 ${v}` : '');
const addressHint = (x) => (x.code === 'invalid_format' && String(x.pattern ?? '').includes('s\\d+\\/p') ? " (주소 꼴: 문단 's0/p12' · 표 칸·글상자 안 문단 's0/p3/n2' — read 가 보인 주소)" : '');
// [hwpx-cowork] 2026-12-11 여러 꼴 가운데 하나(z.union)가 맞지 않으면 zod 글은 'Invalid input' 뿐이다 — 검증예시5 실측: table 의 look 에
//   {attachment_id, skeleton} 을 내고 'look Invalid input' 만 받아 한 번 더 돌았다. 받은 값(객체는 JSON 줄임)과 꼴마다 맞지 않은 까닭(앞 2건)을 싣는다
const ROUND = ['①', '②', '③', '④'];
const unionText = (x, raw) => {
  if (x.code !== 'invalid_union' || !Array.isArray(x.errors) || !x.errors.length) return '';
  const v = valueAt(raw, x.path);
  let got = '';
  if (v !== undefined && (typeof v === 'object' && v !== null)) { try { got = ` — 받은 값 ${quote(JSON.stringify(v), 80)}`; } catch { got = ''; } }
  const ways = x.errors.slice(0, ROUND.length).map((issues, k) => `${ROUND[k]} ${(issues || []).slice(0, 2).map((i) => `${issuePath(i.path) ? `${issuePath(i.path)} ` : ''}${i.message}`).join(' · ')}`);
  return `${got} — 받는 꼴마다 맞지 않은 까닭: ${ways.join(' ')}`;
};
// [hwpx-cowork] 2026-12-19 같은 일의 이름이 op 마다 다른 키 — 받는 키 목록만으로는 길을 못 찾는다(2차 작성 평가 16: insert_document 에 새 table op 의 edits 를 주고 거절된 뒤
// guide 를 한 번 더 읽었다). 그 op·키에만 한 줄
const KEY_WAYS = { insert_document: { edits: "넣은 예시 표를 더 고치려면 fill 항목에 {op:'table_edit', table:'<예시 표 열쇠>', ops:[…]}(새 table op 의 edits 와 같은 일 — 주소는 원본 주소)" } };
const keyWay = (x, raw) => {
  if (x.code !== 'unrecognized_keys' || !Array.isArray(x.keys)) return '';
  const ways = KEY_WAYS[valueAt(raw, x.path)?.op];
  const hit = ways ? x.keys.map((k) => ways[k]).filter(Boolean) : [];
  return hit.length ? ` — ${hit.join(' · ')}` : '';
};
export const issueText = (e, schema = null, raw = undefined, { base = '', max = 3 } = {}) => {
  if (!e?.issues) return e?.message || String(e);
  const shown = e.issues.slice(0, max).map((x) => {
    const keys = x.code === 'unrecognized_keys' && schema ? keysAt(schema, x.path, raw) : null;
    const got = x.code === 'unrecognized_keys' ? '' : gotText(valueAt(raw, x.path));
    return `${issuePath(x.path, base) || '(op)'} ${x.message}${got}${unionText(x, raw)}${addressHint(x)}${keys?.length ? ` — 받는 키: ${keys.join(', ')}` : ''}${keyWay(x, raw)}`;
  });
  return `${shown.join('; ')}${e.issues.length > max ? `; 외 ${e.issues.length - max}건` : ''}`;
};
/** insert·table 의 paragraphs[k] 자리 표지('paragraphs[2] ') — paragraphs 없이 text 하나로 낸 op 면 빈 글 */
const paraAt = (op, k) => (Array.isArray(op?.paragraphs) && op.paragraphs.length ? `paragraphs[${k}] ` : '');
/** runs 와 text 가 다를 때의 오류 글 — 몇째 문단인지와 두 글의 앞부분 */
const runsMismatch = (op, k, p) => `${paraAt(op, k)}runs 의 글을 이으면 text 와 같아야 합니다(text 를 빼면 runs 에서 만든다) — runs 를 이은 글 ${quote(p.runs.map((r) => r?.text ?? '').join(''))} · text ${quote(p.text)}`;

// zod(4) 스키마에서 path 자리의 객체가 받는 키. 감싼 것(optional 등)은 벗기고, 갈래(union)는 그 자리 입력의 op 값·아는 키가 가장 많이 맞는 객체를 고른다
const WRAPS = new Set(['optional', 'nullable', 'default', 'prefault', 'catch', 'readonly', 'nonoptional', 'lazy', 'pipe']);
function unwrapSchema(s) {
  for (let i = 0; i < 20 && s?._zod?.def && WRAPS.has(s._zod.def.type); i++) { const d = s._zod.def; s = d.type === 'lazy' ? d.getter() : d.type === 'pipe' ? d.in : d.innerType; }
  return s;
}
function flatSchemas(s) { s = unwrapSchema(s); return s?._zod?.def?.type === 'union' ? s._zod.def.options.flatMap(flatSchemas) : s ? [s] : []; }
function keysAt(schema, path, raw) {
  try {
    let list = flatSchemas(schema); let v = raw;
    for (const seg of path) {
      list = list.flatMap((s) => {
        const d = s._zod.def;
        if (d.type === 'object') return d.shape[seg] ? flatSchemas(d.shape[seg]) : [];
        if (d.type === 'array' && typeof seg === 'number') return flatSchemas(d.element);
        if (d.type === 'record') return flatSchemas(d.valueType);
        return [];
      });
      v = v?.[seg];
    }
    const objs = list.filter((s) => s._zod.def.type === 'object');
    const fits = (s) => { const lit = s._zod.def.shape.op?._zod?.def?.values; return !(lit && v && typeof v === 'object' && !lit.includes(v.op)); };
    const score = (s) => (v && typeof v === 'object' ? Object.keys(v).filter((k) => k in s._zod.def.shape).length : 0);
    const best = objs.filter(fits).sort((a, b) => score(b) - score(a))[0];
    return best ? Object.keys(best._zod.def.shape) : null;
  } catch { return null; }
}
// 오류 글 끝에 그 op 의 꼴을 붙인다 — 연결마다의 꼴(2026-11-20: v3 의 표 오류에 v2 꼴의 '단위·주석은 unit·notes 로(insert 로 따로 넣지 않는다)'가 붙어 v3 안내와 어긋났다)
// [hwpx-cowork] 2026-12-04 기관 서식 skill 이 켜졌으면 styles 꼴에 첨부·묶음 들여오기를 싣는다 — 꼴 오류 글이 'standard' 만 보여 AI 가 묶음 들여오기를 포기하고 역할 스타일을 추측해 정의했다(round5 문체부)
const STYLES_AGENCY_SIG = "{op:'styles', import?:'standard'|{attachment_id?(문서에 지정된 기관 서식이면 생략), resource?:'agency/example.hwpx', only?:['이름'…], replace?:true|false}, define?:[{name, base?, type?:'PARA'|'CHAR', char?, paragraph?, applyToBase?, from?:{at, attachment_id?}(예시 문단으로 짓기)}], update?:[{name,char?,paragraph?}], apply_now?} — import 객체 = 첨부(HWPX·HWP)·skill 묶음 HWPX 의 스타일을 들여온다(skill 묶음이면 역할 스타일만, only = 그 이름만). 같은 이름에 값이 다르면: replace:true(skill 묶음의 기본 — 문서에 다른 기관 서식이 지정돼 있으면 false 가 기본) = 서버가 문서의 것을 「이름_이전」으로 이름만 바꿔 남기고 원본을 그 이름으로 들인다(옛 스타일을 쓰던 문단은 모양 그대로 「…_이전」), replace:false(일반 첨부의 기본) = 문서 것 그대로 두고 영수증에 다른 값. define·update 는 새 스타일·고치기. 이름·값은 read view='styles'";
// [hwpx-cowork] 2026-12-11 기관 서식이 켜졌으면 table 오류 꼬리도 도구 설명(sigOf2 — look·total_row·edits 가 든 꼴)과 같게 — 검증예시5 에서 look 오류 글의 꼬리가 look 없는 꼴이었다
const sigFor = (name) => (name === 'styles' && agencySkillOn() ? STYLES_AGENCY_SIG : name === 'table' ? (agencySkillOn() ? TABLE_V3.brief : TABLE_V3.sig) :name === 'table_edit' ? TABLE_EDIT_V3.sig : CELL_V3.sig[name] ? CELL_V3.sig[name] : name === 'insert_document' ? insDoc().sig : name === 'figure_edit' ? FIGURE_EDIT_V3.sig : sigOf(name));
const failAt = (index, name, message) => { const sig = sigFor(name); return { index, error: `ops[${index}]${name ? ` ${name}` : ''}: ${message}${sig ? ` — 꼴: ${sig}` : ''}` }; };
const fail = (index, name, message) => failAt(index, name, message);
/** 실패 목록에서 같은 ' — 꼴: …' 꼬리는 처음 한 번만 남긴다(뒤 것은 어느 op 와 같은지만) */
export function dedupeSigs(failed) {
  const seen = new Map();
  return failed.map((f) => {
    const text = String(f.error ?? ''); const i = text.indexOf(' — 꼴: ');
    if (i < 0) return f;
    const sig = text.slice(i);
    if (!seen.has(sig)) { seen.set(sig, f.op); return f; }
    return { ...f, error: `${text.slice(0, i)} — 꼴: ops[${seen.get(sig)}] 의 오류 글과 같음` };
  });
}

/**
 * [hwpx-cowork] 2026-11-27 새 표 캡션의 자리 — 엔진이 고르는 꼴과 같다(engine/doc.js _captionModel: like 표는 자리 그대로, 아니면 문서 표 캡션 꼴에서 옆 캡션은 위로)
 * → { side, align? }
 */
function newTableCaptionPlace(doc, like) {
  try {
    const cs = typeof doc._captionModel === 'function' ? doc._captionModel(doc._tableModel(like || null)) : null;
    return captionPlacement(cs?.open, /\svertAlign="([^"]*)"/.exec(cs?.subList || '')?.[1]) || { side: 'TOP' };
  } catch { return { side: 'TOP' }; }
}

/** ops 를 꼴만 검사한다(문서를 보지 않는다) → { ok: [{ index, name, op }], errors: [{ index, error }] } */
// [hwpx-cowork] 2026-12-11 skeleton·insert_document 의 fill 항목은 edit 의 op 도 된다(engine/agency/fill-ops.js·server/fill-ops.js — 원본 주소로 넣기 전 사본에 반영).
// 넣을 사본 안에서 할 일이 아닌 op 와 그 길(fill 꼴 검사·반영이 함께 읽는다)
export const FILL_OP_OFF = Object.freeze({
  skeleton: '넣기는 edit 의 ops 에 따로 낸다(같은 after 의 넣기는 낸 차례대로 이어진다)',
  insert_document: '넣기는 edit 의 ops 에 따로 낸다(같은 after 의 넣기는 낸 차례대로 이어진다)',
  figure: '그림은 넣은 뒤 edit 의 figure op 로 넣는다(그림 파일을 만드는 길이 반영 밖에 있다)',
  chart: '차트는 넣은 뒤 edit 의 op 로 넣는다(차트 부분을 만드는 길이 반영 밖에 있다)',
  withdraw: '거두기는 edit 의 ops 에서 쓴다(대상은 이 요청의 대기 제안)',
  skill_save: 'skill 관리 op 는 edit 의 ops 에서 쓴다', skill_update: 'skill 관리 op 는 edit 의 ops 에서 쓴다', skill_assign: 'skill 관리 op 는 edit 의 ops 에서 쓴다',
});
/** fill 의 op 항목 꼴 검사 → 오류 글 목록(자리 = ops[i].fill[k]). 원본 주소라 문서에는 대지 않는다(반영할 때 서버가 원본에 맞춰 푼다) */
function fillOpErrors(index, name, fill) {
  const items = (Array.isArray(fill) ? fill : []).flatMap((x, k) => (x && typeof x === 'object' && typeof x.op === 'string' ? [{ k, op: x }] : []));
  if (!items.length) return [];
  const at = (k) => `ops[${index}].fill[${k}]`;
  const out = [];
  for (const it of items) if (Object.hasOwn(FILL_OP_OFF, it.op.op)) out.push(`${at(it.k)} ${it.op.op}: ${FILL_OP_OFF[it.op.op]}`);
  if (out.length) return out;
  const r = parseOps(items.map((x) => x.op));
  return r.errors.map((e) => String(e.error).replace(/ops\[(\d+)\]/gu, (m, j) => (items[Number(j)] ? `fill[${items[Number(j)].k}]` : m)).replace(/^fill\[/u, `ops[${index}].fill[`));
}

// [hwpx-cowork] 2026-12-24 skip = 이 호출의 다른 길이 이미 맡은 op 이름들(skill 관리 op — server/mcp2/service.js _agentSkillEdit): 배열에서 빼지 않고 자리를 지킨 채 건너뛴다.
// 예전에는 빼고 넘겨 영수증(notes·apply_failed·structure·saved)의 번호가 patch 가 쓰는 번호보다 하나씩 작았다(운영 my1l7xlh3e43f3 — 그 번호로 낸 patch 25개가 거절)
export function parseOps(ops, { skip = null } = {}) {
  const fail = (index, name, message) => failAt(index, name, message);
  const ok = []; const errors = [];
  if (!Array.isArray(ops) || !ops.length) return { ok, errors: [{ index: 0, error: 'ops(배열)가 필요합니다' }] };
  if (ops.length > 2000) return { ok, errors: [{ index: 0, error: 'ops 는 한 번에 2,000개까지입니다' }] };
  ops.forEach((raw, index) => {
    const name = raw && typeof raw === 'object' ? String(raw.op ?? '') : '';
    if (skip?.includes(name)) return;
    // [hwpx-cowork] 2026-12-03 숨긴 안쪽 이름 table_like 는 기관 서식 skill 이 켜졌을 때만 받는다. 목록 글에는 숨긴 op 를 싣지 않는다
    if (!OP_NAMES.includes(name) || name === 'page_default' || (['table_like', 'skeleton'].includes(name) && !agencySkillOn())) {   // [hwpx-cowork] 2026-12-19 page_default = 서버만 내는 op
      const names = [...VISIBLE_OP_NAMES, ...V3_ONLY_OPS.filter((n) => !HIDDEN_OPS.includes(n))];
      errors.push({ index, error: `ops[${index}]: 모르는 op "${name}" — ${names.join(' · ')} 가운데 하나` });
      return;
    }
    // 쪽 구성 op 는 reason 을 받지 않는다(제안 하나로 묶인다) — 다른 op 처럼 붙여 낸 reason 때문에 전체를 다시 내지 않게 여기서 뺀다(2026-11-16 밤 실험)
    const body = isStructureOp(name) && raw && 'reason' in raw ? (({ reason, ...rest }) => rest)(raw) : raw;
    const agency = agencySkillOn();
    const schema = isStructureOp(name) ? (agency ? StructureOpSchema : StructureOpSchemaBase) : name === 'table' && agency ? TABLE_V3.schema : name === 'insert' && agency ? INSERT_AGENCY_SCHEMA : name === 'format' && agency ? FORMAT_AGENCY_SCHEMA : name === 'table_edit' ? (agency ? TABLE_EDIT_V3.schemaAgency : TABLE_EDIT_V3.schema)
      : name === 'figure' && agency && raw && typeof raw === 'object' && (raw.image != null || raw.align != null) ? FIGURE_AGENCY_SCHEMA : CELL_V3.schema[name] ? CELL_V3.schema[name] : OPS[name].schema;
    // [hwpx-cowork] 2026-12-04(사용자 결정): skill 묶음 예시 범위 끼워 넣기(resource·from·to·fill)는 현행대로 받는다 — 12-03 밤 잠시 거절했던 것을 되돌렸다.
    // 학습은 XML 뼈대(skeleton) 중심이고, 뼈대로 다루기 비효율적인 범위는 이 길로 넣는다
    // [hwpx-cowork] 2026-12-03 insert_document 의 from·to: 같은 구역·차례(from 이 to 보다 앞) — 원본 문단 수는 반영 때 엔진이 본다(RANGE)
    if (agency && name === 'insert_document' && (raw?.from || raw?.to)) {
      const f = /^s(\d+)\/p(\d+)$/.exec(String(raw.from ?? raw.to)); const t = /^s(\d+)\/p(\d+)$/.exec(String(raw.to ?? raw.from));
      // [hwpx-cowork] 2026-12-10 다른 구역에 걸친 범위는 엔진이 구역마다 잘라 잇는다(engine/page-layout.js rangeSegments — 영수증 sections)
      if (f && t && Number(f[1]) > Number(t[1])) { errors.push(fail(index, name, `범위가 거꾸로입니다(from ${raw.from} 이 to ${raw.to} 보다 뒤) — from 이 앞 문단`)); return; }
      if (f && t && f[1] === t[1] && Number(f[2]) > Number(t[2])) { errors.push(fail(index, name, `범위가 거꾸로입니다(from ${raw.from} 이 to ${raw.to} 보다 뒤) — from 이 앞 문단`)); return; }
    }
    // [hwpx-cowork] 2026-12-14 도식 표(기관 서식 — engine/agency/diagram-table.js): table 의 diagram(격자·상자·연결선·틀)을 서버가 칸 글·병합·고정 꼴(look)로 풀어
    // 보통 표 op 로 검사한다 — 그 뒤 길(제안·반영·되돌리기)은 look 을 준 새 표와 같다
    let input = isStructureOp(name) ? body : raw;
    // [hwpx-cowork] 2026-12-25 late 는 서버만 다는 표지다(늦은 구역 나눔 — prepareOps) — 모델이 준 것은 뺀다
    if (name === 'split_section' && input && typeof input === 'object' && ('late' in input || 'via' in input)) { const { late: _late, via: _via, ...rest } = input; input = rest; }   // via(닻)도 서버만 단다
    // [hwpx-cowork] 2026-12-25(6) width_from_preview 도 서버만 다는 표지다(미리보기에서 가져온 폭 — server/mcp2/service.js resolveFigurePreviews, 그림 원본을 바꾸는 patch 가 읽는다)
    if (name === 'figure' && input && typeof input === 'object' && 'width_from_preview' in input) { const { width_from_preview: _w, ...rest } = input; input = rest; }
    // [hwpx-cowork] 2026-12-25 글 조각(runs[])에 그 문단의 style 을 되풀이한 꼴은 받는다 — 같은 말을 두 번 한 것이라 뜻이 갈리지 않는다(2차 운영 실험 E3: insert 의 paragraphs[6].runs[1].style 이
    // 그 문단의 style 과 같았는데 'Unrecognized key' 로 거절돼 patch 를 한 번 더 냈다). 문단 style 과 다른 값·문단 style 이 없는 조각의 style 은 예전대로 거절한다(무엇을 뜻하는지 정할 수 없다)
    if ((name === 'insert' || name === 'replace') && input && typeof input === 'object' && !Array.isArray(input)) {
      const sameStyleRuns = (h) => {
        if (!h || typeof h !== 'object' || typeof h.style !== 'string' || !Array.isArray(h.runs)) return h;
        const has = (r) => r && typeof r === 'object' && !Array.isArray(r) && Object.hasOwn(r, 'style');
        if (!h.runs.some(has) || !h.runs.every((r) => !has(r) || r.style === h.style)) return h;
        return { ...h, runs: h.runs.map((r) => { if (!has(r)) return r; const { style: _same, ...rest } = r; return rest; }) };
      };
      input = sameStyleRuns(input);
      if (name === 'insert' && Array.isArray(input.paragraphs) && input.paragraphs.some((x) => sameStyleRuns(x) !== x)) input = { ...input, paragraphs: input.paragraphs.map(sameStyleRuns) };
    }
    // [hwpx-cowork] 2026-12-19 L1 문서 틀 영역 표지(region — server/agency-frame.js markRegion): op 꼴 검사 앞에 떼어 따로 둔다(prepareOps 가 빈 문서의 첫 내용 op 에 쓴다).
    // 꼴이 다른 표지는 조용히 버린다(표지는 예시 답변이 단 것 — 받지 못해도 op 는 그대로 반영된다)
    let region = null;
    if (agency && input && typeof input === 'object' && Object.hasOwn(input, 'region')) {
      const g = input.region; ({ region: region, ...input } = input); region = null;
      if (g && typeof g === 'object' && Number.isInteger(g.n) && g.n >= 1) region = { n: g.n, ...(/^s\d+\/p\d+$/.test(String(g.at || '')) ? { at: String(g.at) } : {}), ...(g.attachment_id != null ? { attachment_id: String(g.attachment_id) } : {}), ...(g.page_setup === false ? { page_setup: false } : {}) };
    }
    if (agency && name === 'table' && raw && typeof raw === 'object' && raw.diagram != null) {
      // [hwpx-cowork] 2026-12-25 edits 가 표 속성 항목({op:'table', …} — 번호 종류·캡션 자리)뿐이면 받는다. 새 표는 반영 전이라 table_edit 로 따로 고칠 수 없어, 도식을
      // 그림 번호([그림 n])·아래 캡션으로 두는 길이 이것뿐이다(운영 실험 12-24 E3: 두 실행기 모두 이 꼴을 냈다가 거절돼 도식이 [표 n]·위 캡션으로 남았다). 칸·병합·선을 바꾸는 항목은 예전대로
      const propsOnly = Array.isArray(raw.edits) && raw.edits.length > 0 && raw.edits.every((e) => e && typeof e === 'object' && !Array.isArray(e) && e.op === 'table');
      const extra = ['rows', 'merges', 'look', 'like', 'total_row', 'col_widths', 'edits'].filter((k) => raw[k] != null && !(k === 'edits' && propsOnly));
      if (extra.length) { errors.push(fail(index, name, `diagram 을 주면 ${extra.join('·')} 는 주지 않는다 — 칸·병합·선은 diagram 에서 서버가 만든다${extra.includes('col_widths') ? '(열 너비는 diagram.cols_mm)' : ''}${extra.includes('edits') ? "(edits 는 표 속성 항목 {op:'table', numbering·caption_position …} 만 함께 받는다)" : ''}(read(view='guide', id='diagram'))`)); return; }
      let made; try { made = diagramTable(raw.diagram, { where: `ops[${index}].diagram` }); } catch (e) { errors.push(fail(index, name, e.message)); return; }
      // 상자 꼴 값(fill·char·paragraph·padding_mm)은 표 꼴 검사로 보고 그 상자 자리로 알린다(꼴 union 의 긴 글 대신)
      const lk = TableLookSchema.safeParse(made.look);
      if (!lk.success) {
        const is = lk.error.issues[0]; const [k, r, c, ...rest] = is.path;
        const bi = k === 'cells' ? made.owners[`${r},${c}`] : undefined;
        const at = bi != null ? `ops[${index}].diagram.boxes[${bi}]${rest.length ? `.${rest.join('.')}` : ''}` : `ops[${index}].diagram${is.path.length ? ` (look.${is.path.join('.')})` : ''}`;
        errors.push(fail(index, name, `${at}: ${is.message}`)); return;
      }
      const { diagram, ...rest } = input;   // [hwpx-cowork] 2026-12-19 L1 — 표지(region)를 뗀 입력에서
      input = { ...rest, rows: made.rows, ...(made.merges.length ? { merges: made.merges } : {}), look: made.look, header_rows: 0 };
    }
    // [hwpx-cowork] 2026-12-25 replace 에 runs 만 준 꼴(with 없음) = 새 글은 runs 를 이은 것 — insert 문단의 runs 와 같은 뜻.
    // 운영 my1lxnry1972b7(12-24): 통째 바꿈의 글자 모양 알림이 'runs 로 모양별 글을 주라'고 해 그대로 낸 fill 의 replace 8곳이 'with … received undefined'로 거절됐다.
    // fill 의 op 항목도 이 함수로 검사·반영한다(fillOpErrors·server/fill-ops.js) — 여기 한 곳. with 를 함께 주면 받은 그대로 둔다(둘이 다르면 저장 단계가 자리와 함께 알린다)
    if (name === 'replace' && input && typeof input === 'object' && input.with === undefined && Array.isArray(input.runs) && input.runs.length && input.runs.every((r) => r && typeof r === 'object' && typeof r.text === 'string')) {
      input = { ...input, with: input.runs.map((r) => r.text).join('') };
    }
    let parsedOp;
    try { parsedOp = withoutViewMarkers(schema.parse(input)); }
    catch (e) { errors.push(fail(index, name, issueText(e, schema, input))); return; }
    // [hwpx-cowork] 2026-12-11 fill 의 op 항목도 edit 의 op 와 같은 꼴 검사(자리 ops[i].fill[k])
    if (agency && (name === 'skeleton' || name === 'insert_document') && parsedOp.fill?.length) {
      const bad = fillOpErrors(index, name, parsedOp.fill);
      if (bad.length) { errors.push({ index, error: bad.length > 3 ? `${bad.slice(0, 3).join(' / ')} 외 ${bad.length - 3}개` : bad.join(' / ') }); return; }
    }
    ok.push({ index, name, op: parsedOp, ...(region ? { region } : {}) });
  });
  return { ok, errors };
}

/**
 * [hwpx-cowork] 2026-12-07 읽기 보기의 표지를 find 에서 걷는다. 보기는 문단 앞에 〔스타일〕·⟪자동 글머리⟫ 를, 캡션 글자 사이 개체 자리에
 * ⟪번호 n⟫·⟪수식 …⟫·⟪그림 …⟫ 를 넣어 보인다(views.js captionShower). 그 자리는 원문에서 빈자리(개체·자동 번호 부호)라 표지를 걷으면
 * 원문과 같다 — 모델이 보인 글을 그대로 베껴 find 로 내도 찾게. 걷고 나서 빈 글이면 그대로 둔다(빈 find 는 다른 뜻).
 * 바꿀 글(replace·replace_all 의 with, alternatives 의 options[].text)도 걷는다 — 실험(12-07)에서 with 에 베낀 ⟪수식 …⟫ 이
 * 글자로 들어갔다. 걷으면 find 와 같은 빈자리가 남아 개체는 제자리에 그대로 있다(with 는 걷고 빈 글이어도 된다 — 글만 지우기).
 * 걷는 표지는 보기가 만드는 이름뿐(views.js captionShower·headingMarker — 자동·번호·수식·그림·도형 등)이다.
 */
const FIND_OPS = new Set(['replace', 'format', 'alternatives', 'memo', 'replace_all']);
const VIEW_MARK = /⟪(?:번호|수식|그림|차트|표|OLE 개체|묶음 개체|글맵시|동영상|사각형|타원|선|호|다각형|곡선|연결선|도형)(?:[ ·][^⟫\n]*)?⟫/g;
export function stripViewMarkers(text, { allowEmpty = false } = {}) {
  if (typeof text !== 'string' || !/[⟪〔]/.test(text)) return text;
  const out = text.replace(/^(\s*)〔[^〕\n]*〕 ?/, '$1').replace(/⟪자동(?:[ ·][^⟫\n]*)?⟫ ?/g, '').replace(VIEW_MARK, '');
  return out === '' && !allowEmpty ? text : out;
}
// 글 가운데 조각(runs 의 둘째 조각부터)의 표지 — 문단 앞 표지(〔스타일〕)는 첫 조각의 것이라 여기서는 걷지 않는다
const stripInlineMarks = (text) => (typeof text === 'string' && text.includes('⟪') ? text.replace(/⟪자동(?:[ ·][^⟫\n]*)?⟫ ?/g, '').replace(VIEW_MARK, '') : text);
// [hwpx-cowork] 2026-12-15 보기 표지의 줄 나눔: 본문 보기는 문단 안 줄바꿈(hp:lineBreak)을 ' ⏎ ' 로 보인다(views.js oneLine). 2026-12-20 표 칸(TSV)은 칸 안 문단 경계를
// 따옴표 안 줄바꿈, 문단 안 줄바꿈을 ' ⏎ ' 로 보인다(engine/table.js cellShownText — 사용자 결정).
// AI 가 베껴 온 표지를 실제 부호로 푼다 — 찾기(find)는 원문의 '\n'(줄바꿈과 칸 문단 경계 모두 '\n'), 쓰는 글(with·text·options·runs)은 ⏎ → U+2028(문단 안 줄바꿈 —
// engine/xmlscan.js escapeHpText 가 hp:lineBreak 로 쓴다), ¶ → '\n'(문단 나눔).
// 표 칸 글(새 표 rows·줄 넣기 values — 'cell')은 2026-12-20 부터 읽기 보기와 같은 뜻: '\n'·¶ = 칸 안 문단 나눔, ⏎ = 문단 안 줄바꿈.
// 2026-12-21(사용자 결정 — 엔진·REST 도 같은 뜻): 엔진의 칸 글이 본문 글과 같은 뜻('\n' = 문단 나눔, 줄 구분자 = 문단 안 줄바꿈 — engine/table.js cellParagraphs)이 되어,
// 칸 글도 본문 쓰는 글과 같게 푼다(⏎ → 줄 구분자, ¶ → '\n', '\n' 은 그대로) — 표지가 없으면 받은 글 그대로다.
// 예전(12-19까지)에는 '\n' 이 문단 안 줄바꿈이라, 예시 칸(문단 셋)을 TSV 대로 베낀 글이 한 문단 + 줄바꿈 둘로 들어가 내어쓰기 칸에서 둘째 항목부터 밀렸다(운영 문서 mxvuxwgxb5a203)
const MARK_BREAK = /[ \t]*⏎[ \t]*/gu; const MARK_PARA = /[ \t]*¶[ \t]*/gu;
const LINE_SEP = String.fromCharCode(0x2028);   // 줄 구분자(문단 안 줄바꿈)
const cellBreaks = (text) => text.replace(/\r\n?/g, '\n').replace(MARK_BREAK, LINE_SEP).replace(MARK_PARA, '\n');
export const viewBreaks = (text, mode) => (typeof text !== 'string' ? text
  : mode === 'cell' ? cellBreaks(text)
  : !/[⏎¶]/u.test(text) ? text
  : mode === 'find' ? text.replace(MARK_BREAK, '\n').replace(MARK_PARA, '\n')
  : text.replace(MARK_BREAK, LINE_SEP).replace(MARK_PARA, '\n'));
// 표 고치기 ops 의 줄·칸 넣기 values 도 칸 글이다(table_edit.ops · 새 표의 edits)
const cellValues = (ops) => (Array.isArray(ops) ? ops.map((o) => (o && Array.isArray(o.values) && /^insert_(rows|cols)$/.test(o.op) ? { ...o, values: o.values.map((v) => (Array.isArray(v) ? v.map((x) => viewBreaks(x, 'cell')) : v)) } : o)) : ops);
const INSERT_TEXT_OPS = new Set(['insert']);
function withoutViewMarkers(op) {
  if (!op) return op;
  if (INSERT_TEXT_OPS.has(op.op) && Array.isArray(op.paragraphs)) {
    let changed = false;
    const paragraphs = op.paragraphs.map((q) => {
      if (!q || typeof q !== 'object') return q;
      const next = { ...q };
      if (typeof q.text === 'string') next.text = viewBreaks(q.text, 'with');
      if (Array.isArray(q.runs)) next.runs = q.runs.map((r) => (typeof r?.text === 'string' ? { ...r, text: viewBreaks(r.text, 'with') } : r));
      const same = next.text === q.text && (next.runs === q.runs || next.runs.every((r, i) => r === q.runs[i] || r.text === q.runs[i].text));
      if (!same) changed = true;
      return same ? q : next;
    });
    return changed ? { ...op, paragraphs } : op;
  }
  // [hwpx-cowork] 2026-12-20 표 칸 글은 늘 칸 뜻으로 푼다('\n' = 칸 안 문단 — 표지가 없어도)
  if (op.op === 'table') {
    const next = { ...op };
    if (Array.isArray(op.rows)) next.rows = op.rows.map((r) => (Array.isArray(r) ? r.map((c) => viewBreaks(c, 'cell')) : r));
    if (Array.isArray(op.edits)) next.edits = cellValues(op.edits);
    return next;
  }
  if (op.op === 'table_edit' && Array.isArray(op.ops)) return { ...op, ops: cellValues(op.ops) };
  if (!FIND_OPS.has(op.op)) return op;
  const next = { ...op };
  if (typeof op.find === 'string') next.find = viewBreaks(stripViewMarkers(op.find), 'find');
  if ((op.op === 'replace' || op.op === 'replace_all') && typeof op.with === 'string') next.with = viewBreaks(stripViewMarkers(op.with, { allowEmpty: true }), 'with');
  if (op.op === 'alternatives' && Array.isArray(op.options)) next.options = op.options.map((o) => (typeof o?.text === 'string' ? { ...o, text: viewBreaks(stripViewMarkers(o.text, { allowEmpty: true }), 'with') } : o));
  // [hwpx-cowork] 2026-12-25 replace 의 runs 글도 with 와 같은 뜻으로 푼다(⏎·¶·보기 표지 — insert 문단의 runs 와 같게). with 만 풀면 둘이 달라져 저장 단계가 거절한다(FORMAT_RUNS).
  // 문단 앞 표지(〔스타일〕)는 첫 조각에서만 걷고, 조각 경계에 걸친 표지 둘레 빈칸 때문에 둘이 어긋나지 않게 처음에 같던 둘은 푼 runs 를 이은 글로 맞춘다
  if (op.op === 'replace' && Array.isArray(op.runs) && typeof op.with === 'string') {
    const joined = (list) => list.map((r) => r?.text ?? '').join('');
    const consistent = joined(op.runs) === op.with;
    const conv = op.runs.map((r, i) => (typeof r?.text === 'string' ? { ...r, text: viewBreaks(i === 0 ? stripViewMarkers(r.text, { allowEmpty: true }) : stripInlineMarks(r.text), 'with') } : r));
    if (conv.some((r, i) => r.text !== op.runs[i].text)) {
      const kept = conv.filter((r, i) => r.text !== '' || op.runs[i].text === '');   // 표지만 들었던 조각은 뺀다
      next.runs = kept.length ? kept : conv;
    }
    if (consistent) next.with = joined(next.runs);
  }
  const same = next.find === op.find && next.with === op.with && next.runs === op.runs && (next.options === op.options || next.options.every((o, i) => o === op.options[i] || o.text === op.options[i].text));
  return same ? op : next;
}

// 문서에 없는 스타일 이름 오류에 붙이는 길잡이(2026-11-18): 실제 Codex 실행이 '&본문제목 이 문서에 없습니다'를 받고 스타일을 포기했다 — 들여오는 길을 알린다
// [hwpx-cowork] 2026-12-22 같은 호출의 styles 가 더할 이름은 format 뿐 아니라 새로 넣는 문단·바꾸는 글(insert·replace)의 style 에도 쓴다 — 반영할 때 이름으로 찾는다(아래 styleOf)
const STANDARD_HINT = (name) => {
  const how = String(name).trim().startsWith('&') ? "표준서식 스타일은 {op:'styles', import:'standard'} 로 들여옵니다" : "새 스타일은 {op:'styles', define:[{name, base?, char?, paragraph?}]} 로 만듭니다";
  return ` — ${how}(같은 호출의 insert·replace·format 이 그 이름을 style 로 쓸 수 있다)`;
};

/**
 * 꼴 검사를 지난 ops 를 문서에 맞춰 서비스 입력으로 푼다(스타일 이름 → 번호, 표 칸 → 칸 문단 주소, 개체 지우기 범위 → 본문 문단들).
 * → { steps: [{ kind: 'proposals', items: [{ index, input }] } | { kind: 'structure', indexes, ops } | { kind: 'alternatives'|'memo'|'reply'|'chart'|'figure', index, input }], errors, notes: [{ op, note }] }
 *   steps 는 ops 차례를 따른다(잇닿은 제안은 한 묶음으로, 구조 op 는 모두 모아 첫 자리에 한 묶음).
 *   notes: 서버가 op 를 다르게 푼 자리(같은 호출의 objects_to_body 에 합친 delete_objects, 앞선 호출의 objects_to_body 제안과 겹쳐 내지 않은 delete_objects) — 영수증에 싣는다.
 * earlier: 이 요청이 앞선 호출에서 낸, 아직 대기 중인 objects_to_body 제안들 [{ pid, at }] — 그 문단의 개체 지우기를 뒤에 따로 제안하지 않게(아래)
 * textRanges: 같은 호출 바꿈끼리 글 범위 검사·replace_all 합치기(checkTextRanges — v3 실험 연결만, 2026-11-20 §19)
 * previews: [{ op, preview }] — 문단 지우기·옮기기가 지울·옮길 문단 수와 첫 글·결과 차례(미리 해 보기 응답에 싣는다 — 2026-11-17 §10.4 나-1·나-9)
 */
export function prepareOps(doc, parsed, { earlier = [], textRanges = false, incomingStyles = [], pendingStyles = [], pending = 0 } = {}) {   // [hwpx-cowork] 2026-12-19 L1 pending = 문서의 대기 제안 수(영역 표지의 쪽 설정) · 2026-12-22 pendingStyles = 이 요청의 앞선 대기 제안이 더할 스타일
  const fail = (index, name, message) => failAt(index, name, message);
  const steps = []; const errors = []; const notes = []; const previews = [];
  // summaries: replace_all 의 개수 요약(영수증 한 줄 — 2026-11-17 §10.4 나-6), withdraw: 거두기 단계(맨 앞 하나)
  const summaries = []; let withdraw = null;
  // ── 표 칸 안 문단(2026-11-19 — docs/MCP_REDESIGN_2026-11-16.md §17) ──
  // 실제 Codex 실행 3건: 회의록 서식(내용이 표 칸 하나에 문단 21개)에서 칸 주소의 whole:true 가 칸의 첫 문단만 바꿨고(새 글이 줄바꿈으로 한 문단에 몰리고 옛 문단 20개가
  // 남았다), 칸 문단 뒤 insert 는 표 밖 본문으로 갔고, delete_paragraphs 는 칸 문단을 받지 않았다. 칸 주소 = 그 칸의 문단 전체로 풀고, 칸 안 문단을 넣고·지우고·나누는 것은
  // 칸마다 모아(cellPlans) 표 고치기 제안(engine/table-edit.js cell_paragraphs)으로 낸다 — 대기 제안은 문서를 바꾸지 않으므로 한 호출의 같은 칸 op 는 모두 읽은 주소
  // 그대로 받아 한 번에 푼다(칸마다 따로 내면 앞 제안을 반영한 뒤 뒤 제안의 문단 차례가 어긋난다)
  let allTables = null; let cellIndex = null;
  const tablesOf = () => (allTables ??= doc.tables());
  /** 칸 주소 {table,row,col} → { t(표), c(칸) } | null */
  const cellOfAddr = (a) => { const t = tablesOf().find((x) => x.key === a.table); const c = t?.cells.find((x) => a.row >= x.row && a.row < x.row + x.rowSpan && a.col >= x.col && a.col < x.col + x.colSpan); return c ? { t, c } : null; };
  /** 문단 주소 → { t, c, k(칸 안 차례 — 0부터) } | null(표 칸 문단이 아님) */
  const cellOfRef = (r) => {
    if (BODY_REF.test(r)) return null;
    if (!cellIndex) { cellIndex = new Map(); for (const t of tablesOf()) for (const c of t.cells) c.refs.forEach((x, k) => cellIndex.set(x, { t, c, k })); }
    return cellIndex.get(r) || null;
  };
  const cellName = (c) => `칸(${c.row}, ${c.col})`;
  const short = (s, max = 30) => { const t = [...String(s ?? '')]; return t.length > max ? `${t.slice(0, max).join('')}…` : t.join(''); };
  /** with·text 의 줄들(끝의 빈 줄은 뺀다 — 가운데 빈 줄은 빈 문단) */
  const linesOf = (s) => { const L = String(s ?? '').replace(/\r\n?/g, '\n').split('\n'); while (L.length > 1 && !L[L.length - 1].trim()) L.pop(); return L; };
  /** 칸의 문단을 차례로 훑어 find 의 occurrence 번째(1부터 — 칸 전체에서 센다, doc.find 처럼 겹치는 자리도 센다)가 든 문단 → { ref, occurrence(그 문단 안에서) } | null */
  const findInCell = (c, texts, find, occurrence = 1) => {
    let left = occurrence;
    for (let k = 0; k < texts.length; k++) {
      let n = 0; for (let at = texts[k].indexOf(find); at >= 0; at = texts[k].indexOf(find, at + 1)) n++;
      // [hwpx-cowork] 2026-12-15 doc.find 처럼: 글 그대로 맞는 자리가 없는 문단은 느슨하게(빈칸 종류·줄바꿈 앞뒤 빈칸) 센다
      if (!n) n = looseFind(texts[k], find).length;
      if (left <= n) return { ref: c.refs[k], occurrence: left };
      left -= n;
    }
    return null;
  };
  /** 문단 글(cur)에서 find 의 n 번째(1부터 — 겹치는 자리도 센다, 글 그대로 맞는 자리가 없으면 느슨하게: findInCell 과 같은 셈) → { at, len } | null */
  const nthIn = (cur, find, n = 1) => {
    if (typeof find !== 'string' || !find) return null;
    const hits = []; for (let at = cur.indexOf(find); at >= 0; at = cur.indexOf(find, at + 1)) hits.push({ at, len: find.length });
    const list = hits.length ? hits : looseFind(cur, find);
    return list[n - 1] || null;
  };
  // 칸마다의 문단 구조 바꾸기: 열쇠 '표 열쇠@줄,칸' → { t, c, list(새 문단 차례 — {keep:k} | {text, near?}), indexes(이 칸을 고친 op 번호), whole(통째로 다시 씀), reason }
  const cellPlans = new Map();
  const planOf = ({ t, c }) => {
    const key = `${t.key}@${c.row},${c.col}`;
    if (!cellPlans.has(key)) cellPlans.set(key, { t, c, list: c.refs.map((_, k) => ({ keep: k })), indexes: [], whole: false, reason: null });
    return cellPlans.get(key);
  };
  const planTouch = (plan, index, reason) => { if (!plan.indexes.includes(index)) plan.indexes.push(index); plan.reason ??= reason || null; };
  const WHOLE_MIX = (c) => `${cellName(c)}을 통째로 다시 쓰는 op 와 그 칸의 문단을 넣거나 지우는 op 를 한 호출에 함께 낼 수 없습니다 — 통째로 다시 쓰는 op 하나로 모으세요`;
  const BUSY_PARA = (ref) => `${ref} 문단은 같은 호출의 다른 op 가 이미 지우거나 여러 문단으로 바꿉니다`;
  /** 칸을 통째로 줄들로 다시 쓰기 → 오류 글 | null */
  const planWhole = (hit, index, lines, reason) => {
    const plan = planOf(hit);
    if (plan.indexes.length) return WHOLE_MIX(hit.c);
    plan.list = lines.map((text) => ({ text })); plan.whole = true; planTouch(plan, index, reason);
    return null;
  };
  /** 칸 문단 하나(hit.k)를 줄들로 바꾸기(문단 나눔) */
  const planSplit = (hit, index, lines, reason) => {
    const plan = planOf(hit);
    if (plan.whole) return WHOLE_MIX(hit.c);
    const i = plan.list.findIndex((e) => e.keep === hit.k);
    if (i < 0) return BUSY_PARA(hit.c.refs[hit.k]);
    plan.list.splice(i, 1, ...lines.map((text) => ({ text, near: hit.k })));
    planTouch(plan, index, reason);
    return null;
  };
  /** 칸 문단(hit.k) 뒤에 줄들을 넣기 — 같은 문단 뒤에 여러 번 넣으면 낸 차례대로 놓인다. 줄은 글(문자열) 또는 칸 문단 항목({text, format?, runs?} — 2026-12-02 서식 글) */
  const planInsert = (hit, index, lines, reason) => {
    const plan = planOf(hit);
    if (plan.whole) return WHOLE_MIX(hit.c);
    let i = plan.list.findIndex((e) => e.keep === hit.k || e.replaced === hit.k);
    if (i < 0) return `넣을 자리(after ${hit.c.refs[hit.k]})의 문단을 같은 호출의 다른 op 가 지우거나 여러 문단으로 바꿉니다 — 그 op 의 글에 함께 넣으세요`;
    while (i + 1 < plan.list.length && plan.list[i + 1].after === hit.k) i++;
    plan.list.splice(i + 1, 0, ...lines.map((x) => ({ ...(typeof x === 'string' ? { text: x } : x), near: hit.k, after: hit.k })));
    planTouch(plan, index, reason);
    return null;
  };
  /**
   * [hwpx-cowork] 2026-12-02 칸 문단(hit.k) 뒤에 개체 문단(그림·차트·표 — entry)을 넣기(v3 — 본문과 같은 op 를 칸 주소에도). 그 자리 문단이 빈 글 문단이면 그 자리에
   * (한/글이 빈 문단에 개체를 넣는 것과 같다). before = 개체 앞에 둘 항목(표의 단위 줄), blankAfter = 개체 뒤 빈 문단(칸 안 표 — 한/글 칸 안 표 만들기 규칙)
   */
  const planObject = (hit, index, entry, reason, { before = [], blankAfter = false } = {}) => {
    const plan = planOf(hit);
    if (plan.whole) return WHOLE_MIX(hit.c);
    let i = plan.list.findIndex((e) => e.keep === hit.k || e.replaced === hit.k);
    if (i < 0) return `넣을 자리(after ${hit.c.refs[hit.k]})의 문단을 같은 호출의 다른 op 가 지우거나 여러 문단으로 바꿉니다`;
    const replace = plan.list[i].keep === hit.k && !plan.list.some((e) => e.after === hit.k) && emptyCellPara(hit);
    while (i + 1 < plan.list.length && plan.list[i + 1].after === hit.k) i++;
    const entries = [...before, entry, ...(blankAfter ? [{ text: '' }] : [])].map((e) => ({ ...e, near: hit.k, after: hit.k }));
    if (replace) entries[0].replaced = hit.k;
    if (replace) plan.list.splice(i, 1, ...entries); else plan.list.splice(i + 1, 0, ...entries);
    planTouch(plan, index, reason);
    return null;
  };
  /** [hwpx-cowork] 2026-12-02 칸 문단들(ks)을 같은 칸의 문단 to 뒤(before 면 앞)로 옮기기(v3 — move_paragraphs 를 칸 주소에도) */
  const planMove = (hit, index, ks, to, before, reason) => {
    const plan = planOf(hit);
    if (plan.whole) return WHOLE_MIX(hit.c);
    if (ks.includes(to)) return `옮길 자리(${hit.c.refs[to]})가 옮길 문단 안입니다`;
    const moved = [];
    for (const k of ks) { const i = plan.list.findIndex((e) => e.keep === k); if (i < 0) return BUSY_PARA(hit.c.refs[k]); moved.push(plan.list.splice(i, 1)[0]); }
    let i = plan.list.findIndex((e) => e.keep === to || e.replaced === to);
    if (i < 0) return `옮길 자리(${hit.c.refs[to]})의 문단을 같은 호출의 다른 op 가 지우거나 여러 문단으로 바꿉니다`;
    if (before) plan.list.splice(i, 0, ...moved);
    else { while (i + 1 < plan.list.length && plan.list[i + 1].after === to) i++; plan.list.splice(i + 1, 0, ...moved); }
    planTouch(plan, index, reason);
    return null;
  };
  /** 주석 줄(문자열·줄 배열) → 줄바꿈으로 이은 글 | null, 꼴이 틀리면 오류 글 { error } */
  const notesText = (v) => { try { const l = normNotes(v); return l ? l.join('\n') : null; } catch (e) { return { error: e.message }; } };
  /** [hwpx-cowork] 2026-12-15 칸(hit)에 새 표가 차지할 수 있는 폭(mm — 칸 너비 − 칸 안 여백 − 새 칸 안 표의 바깥 여백 2×283, engine/doc.js _cellTableFactory 와 같은 셈) | null */
  const cellRoomMm = (hit) => {
    try {
      const { sec, t } = doc._tableTarget(hit.t.key);
      const xml = sec.xml.slice(t.start, t.end);
      const g = tableGeometry(xml);
      const c = g.cells.find((x) => x.row === hit.c.row && x.col === hit.c.col);
      if (!c?.width) return null;
      const tblIn = /<hp:inMargin\b[^>]*\/>/.exec(xml.slice(0, xml.indexOf('<hp:tr')))?.[0] || '';
      const own = /\bhasMargin="1"/.test(c.open || '') ? /<hp:cellMargin\b[^>]*\/>/.exec(c.xml || '')?.[0] : null;
      const m = own || tblIn;
      const side = (k) => { const v = new RegExp(`\\b${k}="(\\d+)"`).exec(m); return v ? Number(v[1]) : 510; };
      return Math.round((c.width - side('left') - side('right') - 2 * 283) / 283.465 * 10) / 10;
    } catch { return null; }
  };
  /** 칸 문단(hit.k)이 빈 글만 든 문단인가(표·그림 같은 개체 없음) */
  const emptyCellPara = (hit) => {
    const r = hit.c.refs[hit.k];
    try { if (doc.text(r, 'final') !== '') return false; } catch { return false; }
    if (tablesOf().some((t) => t.ref === r)) return false;
    try { return !(typeof doc.ownObjects === 'function' && doc.ownObjects(r).length); } catch { return false; }
  };
  // 칸 안 새 표는 planObject(아래) — 한/글·편집기 엔진이 칸 안에 표를 만드는 규칙(vendor/rhwp create_table_in_cell_by_path_native, 한/글 2020 표본):
  // 캐럿(그 문단 끝)에서 문단을 가른다 — 앞이 비면 그 문단이 표 문단이 되고, 뒤는 비어도 새 문단. 표 문단에는 표만 있다
  /** 칸 문단들(ks — 칸 안 차례)을 지우기 */
  // objects(v3 — 2026-12-02): 표·그림·차트 같은 개체가 든 문단도 지운다(본문 delete_paragraphs 와 같게 — 엔진이 메모·변경 추적·밖으로 이어지는 누름틀이 든 문단은 거절)
  const planDelete = (hit, index, ks, reason, { objects = false } = {}) => {
    const plan = planOf(hit);
    if (plan.whole) return WHOLE_MIX(hit.c);
    for (const k of ks) { const i = plan.list.findIndex((e) => e.keep === k); if (i < 0) return BUSY_PARA(hit.c.refs[k]); plan.list.splice(i, 1); }
    if (objects) plan.objects = true;
    planTouch(plan, index, reason);
    return null;
  };
  // 앞선 호출의 objects_to_body 제안이 옮길 문단(필요할 때만 한 번 읽는다). 그 제안이 대기 중인데 같은 문단의 개체 지우기를 따로 제안하면,
  // 사람이 그것을 먼저 반영했을 때 옮길 글이 사라지고 objects_to_body 제안은 반영되지 않는다 — 그 문단 몫은 내지 않고 영수증에 알린다
  let earlierHosts = null;
  const pendingMove = (r) => {
    earlierHosts ??= earlier.map((e) => { try { return { pid: e.pid, hosts: new Set(convertibleHosts(doc, structureRefs(doc, e.at))) }; } catch { return { pid: e.pid, hosts: new Set() }; } });
    return earlierHosts.find((e) => e.hosts.has(r)) || null;
  };
  // 같은 호출의 objects_to_body 가 옮길 문단(옮길 글상자·괘선을 가진 문단). delete_objects 가 그 문단을 가리키면 따로 제안하지 않고 그 op 의 remove_rest 로 합친다 —
  // 옮긴 글상자·선은 objects_to_body 가 지우고, 그 문단에 남는 개체만 같은 제안 안에서 지운다. 따로 제안하면 '개체 지우기'를 먼저 반영했을 때 옮길 글이 사라지고,
  // 나중에 반영하면 대상이 이미 없어 반영되지 않는다(2026-11-16 실제 Codex 실행에서 그렇게 남은 제안이 20건 — docs/MCP_REDESIGN_2026-11-16.md §8)
  // [hwpx-cowork] 2026-12-09 앞선 읽기의 낡은 칸 문단 주소(메모 밀림 — server/mcp2/nested-refs.js planNestedHeal): 이 호출의 바꿈들이 메모 덩이의 문단 수 변화 하나로
  // 설명될 때만 그 본문 문단 안 주소(모든 op 의 at·after·code …)를 지금 번호로 옮기고 알린다. 설명되지 않는 낡은 바꿈은 옮기지 않고 그 글이 든 문단을 후보로 알린다
  // (op 마다 가까운 칸으로 옮기지 않는다 — 모델이 find 를 잘못 적었을 때 이웃 칸을 고치게 된다. 칸 좌표 {table,row,col} 로 준 op 는 밀리지 않으므로 대상이 아니다)
  const heal = planNestedHeal(doc, parsed);
  if (heal.before.size) {
    for (const x of parsed) remapNested(x.op, heal.before, heal.now);
    for (const s of heal.shifts) notes.push({ op: s.first, note: `참고(주소): 본문 문단 ${s.host} 안 칸 문단 주소가 그 문단의 메모 문단 수가 달라지기 전 번호(${s.shift > 0 ? `${s.shift}개 앞` : `${-s.shift}개 뒤`})여서 이 호출의 그 문단 안 주소를 지금 번호로 옮겼습니다(옮긴 자리에서 찾는 글 ${s.evidence}건을 확인) — 지금 주소는 read(view='targets', at:'${s.host}'), 칸 좌표 {table,row,col} 는 밀리지 않는다` });
  }
  const staleRefs = new Map(heal.errors.map((e) => [e.index, e]));
  expandSameAs(doc, parsed, { errors, notes, fail });   // [hwpx-cowork] 2026-12-10 format 의 {same_as, in?} → 꼴이 같은 문단 주소 목록
  // [hwpx-cowork] 2026-12-13 같은 호출이 글을 새로 쓰거나(replace — 빈 글로 지우는 것은 빼고) 옮긴(move_paragraphs) 문단 → 그 op 번호. 문단 지우기의 범위에
  // 이 문단이 들면 지우지 않고 영수증에 알린다 — 직접 고친 문단이 범위 지우기보다 앞선다(실험 e3-cc: 한 칸의 n4 를 옮기고 n4..n7 을 지워 옮긴 문단이 지워질 뻔했고,
  // 그 칸의 글 바꾸기와 문단 구조 제안이 엇갈려 STALE). 지우려면 그 문단을 고치거나 옮기는 op 를 빼면 된다
  const keptRefs = new Map();
  for (const x of parsed) {
    if (x.name === 'replace' && typeof x.op.at === 'string' && !x.op.at.includes('..') && String(x.op.with ?? '') !== '') keptRefs.set(x.op.at.trim(), x.index);
    else if (x.name === 'move_paragraphs') {
      const nsp = nestedSpan(x.op.at); if (nsp?.refs) { for (const r of nsp.refs) keptRefs.set(r, x.index); continue; }
      const sp = paragraphSpan(x.op.at); const a = /^s(\d+)\/p(\d+)$/.exec(sp.from || ''); const b = /^s(\d+)\/p(\d+)$/.exec(sp.to || '');
      if (a && b && a[1] === b[1]) for (let k = Number(a[2]); k <= Number(b[2]) && k - Number(a[2]) < 500; k++) keptRefs.set(`s${a[1]}/p${k}`, x.index);
    }
  }
  const keepNote = (index, name, list) => notes.push({ op: index, note: `ops[${index}] ${name}: 같은 호출이 글을 새로 쓰거나 옮기는 문단 ${someOf(list.map(([r, j]) => `${r}(ops[${j}])`), 6)} 은(는) 지우지 않았다 — 그 문단도 지우려면 그 op 를 뺀다` });
  const movers = [];
  for (const x of parsed) {
    if (x.name !== 'objects_to_body') continue;
    try { movers.push({ index: x.index, op: x.op, hosts: new Set(convertibleHosts(doc, structureRefs(doc, x.op.at))), rest: [] }); }
    catch (e) { errors.push({ index: x.index, error: `ops[${x.index}] objects_to_body: ${e.message}` }); }
  }
  // [hwpx-cowork] 2026-12-11 스타일 목록만 읽는다(formattingCatalog().styles 와 같은 목록 — 글자·문단 모양 전체를 세고 통째 베끼던 것이 뼈대·예시 fill 마다 825KB 머리에서 0.1~0.3초)
  const styles = doc.header ? styleDefinitions(doc) : doc.formattingCatalog().styles;
  // [hwpx-cowork] 이 호출의 styles op 가 더할 스타일 이름(들여오기 = 표준서식 세트에서 문서에 없는 이름, define = 새 이름) — 여러 문단 format 의 style 이 쓸 수 있다
  const stylesOps = parsed.filter((x) => x.name === 'styles');
  const coming = [];
  if (stylesOps.some((x) => x.op.import === 'standard')) { try { for (const st of standardStyleNames(doc)) if (!styles.some((x) => x.name === st.name)) coming.push(st); } catch { /* 원본을 못 읽으면 반영 때 오류로 알린다 */ } }
  for (const x of stylesOps) for (const d of x.op.define || []) coming.push({ name: d.name, type: d.type || 'PARA' });
  // [hwpx-cowork] 2026-12-09 같은 호출의 styles import(첨부·skill 묶음)가 들일 이름 — 서버가 준비할 때 원본에서 읽어 준다(server/mcp2/service.js _incomingStyles).
  // 운영 실측: import 와 같은 호출의 format {style} 이 '스타일이 문서에 없습니다'로 거절돼 호출을 한 번 더 썼다
  for (const st of incomingStyles) if (!styles.some((x) => x.name === st.name) && !coming.some((x) => x.name === st.name)) coming.push(st);
  // [hwpx-cowork] 2026-12-22 이 요청의 앞선 대기 제안(styles)이 더할 이름도(server/mcp2/service.js _pendingStyles). 첨부에서 들이는 이름은 문서에 같은 이름이 있어도
  // 반영할 때 이름으로 찾는다 — 값이 다르면 문서의 것이 「이름_이전」이 되고 그 이름은 새 스타일의 것이라, 지금 번호를 적으면 옛 스타일을 가리킨다
  for (const st of pendingStyles) if (!styles.some((x) => x.name === st.name) && !coming.some((x) => x.name === st.name)) coming.push(st);
  const incomingNames = new Set([...incomingStyles, ...pendingStyles.filter((x) => x.incoming)].map((x) => x.name));
  const lateUsers = new Set();   // 늦은 스타일(번호가 반영할 때 정해지는)을 쓴 op 번호 — 스타일 제안이 앞 번호가 되게(아래 hoist)
  // 여러 문단 서식(bulk): 문단 전체에 주는 format(find·범위 없음)을 모아 — 범위·표 꼴이 있거나, 같은 호출에 styles 가 있거나, 대상 문단이 BULK_FORMAT_MIN 을 넘으면
  // 모두 구조 묶음의 restyle 로 낸다(제안 하나). 아니면 예전처럼 문단마다 서식 제안. bulk: op 번호 → { at(restyle 의 at) }
  const bulk = new Map();
  {
    const whole = parsed.filter((x) => x.name === 'format' && x.op.find == null && x.op.start == null && x.op.end == null && x.op.occurrence == null);
    const items = (x) => (Array.isArray(x.op.at) ? x.op.at : [x.op.at]);
    const ranged = (v) => (typeof v === 'string' ? RANGE_AT.test(v) : !(v && 'row' in v));
    // 칸 하나({table,row,col,para?})는 문단별 길(아래 formatTargets)과 같은 문단 — para 를 주면 그 칸의 para 번째 문단, 없으면 그 칸의 문단 전체
    // (2026-11-19 — 예전에는 첫 문단만이라 문단이 여럿인 칸은 첫 문단만 서식이 바뀌었다). 못 찾으면 없는 주소를 두어 아래에서 오류가 난다
    const normal = (v) => {
      if (typeof v === 'string' || !('row' in v)) return [v];
      const cell = cellOfAddr(v)?.c; const none = `${v.table}@없는 칸(${v.row},${v.col})`;
      if (!cell) return [none];
      return v.para != null ? [cell.refs[v.para] ?? none] : [...cell.refs];
    };
    let count = 0; const expanded = new Map(); let bad = false;
    for (const x of whole) {
      // 사용 문단은 앞의 스타일 정의·적용 뒤에 정해진다. 준비 단계에서 옛 문서에 고정하지 않는다.
      if (items(x).some(a => a?.style)) { expanded.set(x.index, []); continue; }
      try { const refs = restyleRefs(doc, items(x).flatMap(normal)); expanded.set(x.index, refs); count += refs.length; }
      catch (e) { if (!e?.code) throw e; bad = true; if (items(x).some(ranged)) errors.push(fail(x.index, 'format', e.message)); }
    }
    const want = whole.some((x) => items(x).some(ranged) || x.op.keep_look) || (stylesOps.length > 0 && whole.length > 0) || count > BULK_FORMAT_MIN;   // [hwpx-cowork] 2026-12-21 keep_look 은 서식 일괄(restyle)에만 있다
    if (want) for (const x of whole) { if (expanded.has(x.index)) bulk.set(x.index, { at: items(x).flatMap(normal) }); else if (!items(x).some(ranged) && !bad) bulk.set(x.index, { at: items(x).flatMap(normal) }); }
    // 대상을 못 푼 op(없는 문단·표)는 범위 꼴이면 위에서, 문단·칸 꼴이면 아래 문단별 길(refOf)에서 오류가 난다
  }
  const fuzzyNoted = new Set();
  /**
   * 스타일 이름 → { styleId }(문서에 있는 스타일) | { styleName, styleType? }(이 호출의 styles·이 요청의 대기 스타일 제안이 더할 이름 — 번호는 반영할 때 server/service.js _bindLateStyle 이 찾는다)
   * | null(오류를 적었다). [hwpx-cowork] 2026-12-22 — 예전에는 styles{define} 과 그 스타일을 쓰는 insert·replace 를 한 호출에 내면 '문서에 없습니다'로 호출 전체가 거절돼
   * AI 가 스타일 정의를 버리고 다시 냈다(운영 12-15~12-21 호출 7번). format 은 전부터 이름으로 싣는다(아래 styleName)
   */
  // [hwpx-cowork] 2026-12-29 없는 스타일 이름의 오류 글 — 앞 글자가 길게 같은 이름부터(이 호출의 styles 가 들일 이름도). 예전에는 문서 차례로 앞 20개만 적어, 기관 서식의
  // '… 빈 줄 12pt' 를 찾는 AI 가 있는 '빈 줄 10pt·15pt' 를 보지 못하고 같은 이름을 한 번 더 냈다(네 경로 실험 1라운드)
  const nearStyles = (name) => {
    const want = String(name).trim(); const names = [...new Set([...styles, ...coming].filter((x) => x.type !== 'CHAR').map((x) => x.name))];
    const same = (x) => { let i = 0; while (i < want.length && want[i] === x[i]) i++; return i; };
    const near = names.map((x, i) => ({ x, i, n: same(x) })).filter((y) => y.n >= 3).sort((a, b) => b.n - a.n || a.i - b.i).map((y) => y.x);
    return [...near, ...names.filter((x) => !near.includes(x))].slice(0, 20).join(' · ');
  };
  const styleOf = (name, index, opName) => {
    const late = (list) => list.find((x) => x.name === name && x.type !== 'CHAR') || list.find((x) => x.name === name) || list.find((x) => x.name.trim() === String(name).trim());
    const byName = (x) => { lateUsers.add(index); return { styleName: x.name, ...(x.type === 'CHAR' ? { styleType: 'CHAR' } : {}) }; };
    let hit = late(styles);
    if (!hit) { const add = late(coming); if (add) return byName(add); }
    if (!hit) {
      // 기호 자리를 같은 자리표로 보고 견준다(2026-11-17 — REPORT.md 문제 3, §10.4 나-12): 지침은 '&■ …' 로 쓰는데 문서 스타일 이름은 사설 영역 글자 '&󰋪 …' 라
      // 모델이 첫 시도에 맞히지 못했다. 하나만 맞으면 그것을 쓰고 영수증 notes 에 알린다, 둘 이상이면 아래 오류에 후보를 보인다
      const key = styleKey(name);
      const same = (list) => list.filter((s) => styleKey(s.name) === key);
      const cands = same(styles.filter((s) => s.type !== 'CHAR')).length ? same(styles.filter((s) => s.type !== 'CHAR')) : same(styles);
      if (cands.length > 1) { errors.push(fail(index, opName, `스타일 「${name}」 이 문서에 없고 기호만 다른 이름이 여럿입니다: ${cands.map((s) => `「${s.name}」`).join(' · ')}`)); return null; }
      hit = cands[0];
      if (hit && !fuzzyNoted.has(name)) { fuzzyNoted.add(name); notes.push({ op: index, note: `스타일 「${name}」 → 문서의 「${hit.name}」` }); }
      if (!hit) {
        const adds = [...new Map(same(coming).map((x) => [x.name, x])).values()];
        if (adds.length === 1) {
          if (!fuzzyNoted.has(name)) { fuzzyNoted.add(name); notes.push({ op: index, note: `스타일 「${name}」 → 「${adds[0].name}」` }); }
          return byName(adds[0]);
        }
      }
    }
    if (!hit) { errors.push(fail(index, opName, `스타일 「${name}」 이 문서에 없습니다(있는 스타일: ${nearStyles(name)})${STANDARD_HINT(name)}`)); return null; }
    if (incomingNames.has(hit.name)) return byName(hit);
    return { styleId: String(hit.id) };
  };
  // 이름으로만 싣는 자리(부호를 든 넣기)에는 맞춘 이름 — 기호나 앞뒤 빈칸만 다른 이름은 엔진이 못 찾는다(engine/codes.js styleRefs 는 똑같은 이름만)
  const exactStyle = (name, index, opName) => { const s = styleOf(name, index, opName); return s && (s.styleName ?? styles.find((x) => String(x.id) === s.styleId).name); };
  // 여러 문단 서식의 스타일 이름 → 정확한 이름(문서의 스타일 + 이 호출의 styles 가 더할 이름). 번호는 반영 때 엔진이 찾는다(들여온 뒤에 정해진다)
  const styleName = (name, index, opName) => {
    const all = [...styles.filter((x) => x.type !== 'CHAR'), ...coming.filter((x) => x.type !== 'CHAR'), ...styles.filter((x) => x.type === 'CHAR'), ...coming.filter((x) => x.type === 'CHAR')];
    let hit = all.find((x) => x.name === name) || all.find((x) => x.name.trim() === String(name).trim());
    if (!hit) {
      const key = styleKey(name); const cands = [...new Map(all.filter((x) => styleKey(x.name) === key).map((x) => [x.name, x])).values()];
      if (cands.length > 1) { errors.push(fail(index, opName, `스타일 「${name}」 이 없고 기호만 다른 이름이 여럿입니다: ${cands.map((x) => `「${x.name}」`).join(' · ')}`)); return null; }
      hit = cands[0];
      if (hit && !fuzzyNoted.has(name)) { fuzzyNoted.add(name); notes.push({ op: index, note: `스타일 「${name}」 → 「${hit.name}」` }); }
    }
    if (!hit) { errors.push(fail(index, opName, `스타일 「${name}」 이 문서에 없습니다(있는 스타일: ${nearStyles(name)})${STANDARD_HINT(name)}`)); return null; }
    if (coming.includes(hit)) lateUsers.add(index);
    return hit.name;
  };
  const refOf = (a, index, opName) => {
    if (typeof a === 'string') return a;
    const t = tablesOf().find((x) => x.key === a.table);
    const cell = t?.cells.find((c) => a.row >= c.row && a.row < c.row + c.rowSpan && a.col >= c.col && a.col < c.col + c.colSpan);
    const r = cell?.refs?.[a.para ?? 0];
    // [hwpx-cowork] 2026-12-11 오류 자리: 칸은 있는데 para 가 넘치면 그 칸의 문단 수, 표가 없으면 있는 표 열쇠
    if (!r) { errors.push(fail(index, opName, t ? (cell && a.para != null ? `표 ${a.table} 의 (${a.row}, ${a.col}) 칸에 ${a.para}번째 문단이 없습니다(그 칸 문단 ${cell.refs.length}개 — para 는 0부터)` : `표 ${a.table} 에 (${a.row}, ${a.col}) 칸이 없습니다(${t.rows}×${t.cols}, 0부터)`) : tableMissing(a.table))); return null; }
    return r;
  };
  /** 없는 표 열쇠 오류 글 — 문서에 있는 표 열쇠 몇 개를 함께 */
  const tableMissing = (key) => { const keys = tablesOf().map((x) => x.key); return `표를 찾지 못했습니다: ${typeof key === 'string' ? key : JSON.stringify(key)} — ${keys.length ? `문서의 표 열쇠: ${someOf(keys, 8)}` : '문서에 표가 없습니다'}(read view='tables')`; };
  /**
   * 글(find)이 있는 op(서식·메모·여러 안)의 대상: 칸 주소({table,row,col} — para 없음)이고 그 칸의 문단이 여럿이면 find 가 든 칸 문단(칸 전체에서 occurrence 번째)
   * → { ref, occurrence } | null(오류를 적었다). 그 밖에는 refOf 와 같다
   */
  const refForFind = (a, index, opName, find, occurrence) => {
    const hit = typeof a !== 'string' && a.para == null && find != null && find !== '' ? cellOfAddr(a) : null;
    if (hit && hit.c.refs.length > 1) {
      let texts; try { texts = hit.c.refs.map((x) => doc.text(x, 'final')); } catch (e) { errors.push(fail(index, opName, e.message)); return null; }
      const at = findInCell(hit.c, texts, find, occurrence || 1);
      if (!at) { errors.push({ ...fail(index, opName, `표 ${hit.t.key} 의 ${cellName(hit.c)}의 문단 ${hit.c.refs.length}개 어디에도 「${short(find)}」 이 없습니다 — 그 칸 글: ${quote(texts.join(' ⏎ '), 60)}(read(at:{table,row,col}) 가 칸의 문단을 보인다)`), notFound: true }); return null; }   // [hwpx-cowork] 2026-12-11 오류 자리 · 2026-12-19 notFound 표지(fill 나눠 반영 — server/fill-ops.js)
      return at;
    }
    const r = refOf(a, index, opName);
    return r ? { ref: r, occurrence } : null;
  };
  const bodyOf = (r) => (/^s\d+\/p\d+/.exec(r) || [r])[0];
  // [hwpx-cowork] 2026-12-25(6) 제목 뒤 스타일 없는 넣기 알림의 받침: 이 호출이 이미 넣은 자리 · 지금 문서에서 그 문단의 스타일 이름(풀지 못하면 null — 알리지 않는다)
  const insertAnchors = new Set();
  const styleNameAt = (ref) => { try { const { sec, p } = doc.resolve(ref); const id = /\bstyleIDRef="(\d+)"/.exec(sec.xml.slice(p.start, sec.xml.indexOf('>', p.start) + 1))?.[1] ?? '0'; return styles.find((s) => String(s.id) === id)?.name ?? null; } catch { return null; } };
  const proposals = () => { const last = steps[steps.length - 1]; if (last?.kind === 'proposals') return last.items; const s = { kind: 'proposals', items: [] }; steps.push(s); return s.items; };
  let structure = null;
  // [hwpx-cowork] 2026-12-25 늦은 구역 나눔 — split_section 의 before_ref 가 지금 문서에 없는 주소이고(그 구역의 문단 수를 넘는다) 이 호출이나 이 문서의 대기 제안이 내용을 넣으면,
  // 그 주소를 '넣기를 모두 반영한 사본의 주소'로 받는다(dry_run 사본 보기가 보여 준 주소). 운영 실험 12-24·25 E4 여섯 건 가운데 다섯이 새로 쓴 부록 앞에서 나누려고 이 꼴을 냈다가 거절됐다
  // (기관 서식 지침도 '그 구역에 들 내용을 넣은 뒤 split_section'). 그 나눔과 뒤따르는 쪽 구성 op(새 구역의 용지·머리말·쪽 번호 — 아직 없는 구역 번호를 쓰는 것 포함)는 내용 단계 뒤의
  // 묶음 하나(late)로 떼고, 제안이 기대는 상태는 앞 제안들을 반영해 본 시점의 것으로 적는다(server/mcp2/service.js _lateStructure — 반영할 때 그 상태와 다르면 STALE).
  // 한 구역에 여럿이면 뒤 문단부터 나눈다(앞 주소가 밀리지 않게). 넣을 내용이 없는 호출·없는 구역의 주소는 예전대로 범위 오류
  const LATE_CONTENT = new Set(['insert', 'insert_document', 'skeleton', 'table', 'figure', 'chart', 'table_like', 'toc']);
  const LATE_PARTS = new Set(['paper', 'section', 'header', 'footer', 'page_number', 'master_page', 'merge_section']);
  const lateSplitAt = (op) => { const m = /^s(\d+)\/p(\d+)$/.exec(String(op?.before_ref ?? '')); const sec = m ? doc.sections[Number(m[1])] : null; return sec && Number(m[2]) >= sec.bodyParas.length ? [Number(m[1]), Number(m[2])] : null; };
  const lateSplits = parsed.some((x) => LATE_CONTENT.has(x.name)) || pending > 0 ? parsed.filter((x) => x.name === 'split_section' && lateSplitAt(x.op)) : [];
  const lateFirst = lateSplits.length ? Math.min(...lateSplits.map((x) => x.index)) : Infinity;
  const lateStep = lateSplits.length ? { kind: 'structure', late: true, extra: true, indexes: [], ops: [] } : null;
  const goesLate = (index, name, op) => !!lateStep && (lateSplits.some((x) => x.index === index) || (LATE_PARTS.has(name) && (index > lateFirst || (Number.isInteger(op.section) && !doc.sections[op.section]))));
  // 이 호출에서 문단 글 전체(빈 문단에 넣기 포함)를 바꾸는 replace — 같은 문단에 스타일만 주는 format 이 뒤따르면 그 replace 에 합친다(아래)
  const wholeReplace = new Map();
  // 표·그림·차트를 표 칸 안 문단 뒤에 넣으라는 꼴(2026-11-20 v3 TSV 검증 — docs/MCP_REDESIGN_2026-11-16.md §22): 실제 Codex 가 '칸 안에 표를 만들어'를
  // {op:'table', after:칸 문단} 으로 냈고, 서버는 본문 문단(bodyOf)으로 바꿔 바깥 표 뒤에 조용히 놓았다 — 모델은 '칸에 넣었다'고 보고했다. 칸 안 새 표·그림은 아직 없으므로 오류로 알린다
  // (캡션·글상자 문단처럼 표 칸이 아닌 중첩 문단은 예전처럼 그 본문 문단 뒤)
  const TOPIC = { 표: '표는', 그림: '그림은', 차트: '차트는' };
  const cellAfter = (after, index, opName, what) => {
    const hit = after ? cellOfRef(String(after)) : null;
    if (!hit) return false;
    errors.push(fail(index, opName, `after(${after})는 표 ${hit.t.key} 의 ${cellName(hit.c)} 안 문단입니다 — ${TOPIC[what] || what} 본문 문단 뒤에만 넣을 수 있다(칸 안에 새 ${what} 넣기는 아직 없다; 칸에는 글만 — replace·insert). 그 표 뒤 본문에 두려면 after:'${bodyOf(after)}'`));
    return true;
  };
  // 병합으로 덮인 자리의 칸 주소({table,row,col}): 예전처럼 그 병합 칸으로 받되 영수증에 알린다(같은 검증 — TSV·표 줄에서 덮인 자리는 빈칸과 같아 보여 잘못 센 자리와 구별되지 않는다)
  for (const { index, op } of parsed) {
    for (const a of [op?.at].flat()) {
      if (!a || typeof a !== 'object' || a.table == null || !Number.isInteger(a.row) || !Number.isInteger(a.col)) continue;
      const hit = cellOfAddr(a); if (!hit) continue;
      const { c } = hit;
      if (c.row !== a.row || c.col !== a.col) notes.push({ op: index, note: `ops[${index}]: 칸 (${a.row}, ${a.col})은 병합 칸 r${c.row}c${c.col}:r${c.row + c.rowSpan - 1}c${c.col + c.colSpan - 1} 에 덮인 자리라 그 병합 칸(row ${c.row}, col ${c.col})에 반영한다` });
    }
  }
  // [hwpx-cowork] 2026-11-27 그림 고치기(figure_edit): 그림 주소·캡션이 있는지 지금 알린다(묶음 제안을 만들다 실패하면 같은 호출의 쪽 구성 op 도 함께 못 낸다)
  let figuresNow = null;
  const codeTargets = new Map();   // [hwpx-cowork] 2026-12-04 조판 부호 op 가 고치는 본문 문단 → 그 안 주소(같은 문단과 안 문단을 한 호출에 섞지 않게)
  // [hwpx-cowork] 2026-12-04 일반 넣기와 번갈아 낸 부호 문단은 op 자리에 제안한다.
  const mixedInserts = parsed.some(({ name, op }) => name === 'insert' ? !op.paragraphs?.some(p => p.codes?.length)
    : ['skeleton', 'table', 'figure', 'toc', 'insert_document'].includes(name));
  for (const { index, name, op } of parsed) {
    if (staleRefs.has(index)) {   // 낡았지만 메모 밀림으로 설명되지 않는 바꿈 — 옮기지 않고 후보를 알린다(주소 오류라 op 꼴 설명은 붙이지 않는다)
      const e = staleRefs.get(index);
      errors.push({ index, notFound: true, error: `ops[${index}] replace: 문단 ${e.at} 에 「${short(e.find)}」 이 없습니다 — 같은 본문 문단 안에서 그 글이 든 문단: ${e.hits.slice(0, 6).join(' · ')}${e.hits.length > 6 ? ' …' : ''}(주소나 find 를 확인한다 — read(view='targets', at:'${e.host}', find), 칸 좌표 {table,row,col} 는 밀리지 않는다)` });
      continue;
    }
    // [hwpx-cowork] 2026-12-04 XML 뼈대(기관 서식 skill): 다른 구조 op 와 묶지 않고 op 하나 = 제안 하나 — 같은 after 의 넣기 제안과 낸 차례대로 놓인다
    // (한 묶음이면 묶음 안 넣기 모두가 본문 넣기보다 앞이나 뒤로 몰렸다 — 2026-12-03 운영 문서 mx7m400be4fb6c). edits 의 표 고치기 꼴은 지금 검사한다
    if (name === 'skeleton') {
      let edits;
      // [hwpx-cowork] 2026-12-11 오류 자리: 몇째 edits 의 어느 ops 항목인지(edits[1].ops[0].range …)와 그 표 열쇠
      let k = 0;
      try { edits = op.edits?.map((e, i) => { k = i; return { table: e.table, ops: normalizeTableOps(e.ops) }; }); }
      catch (e) { errors.push(fail(index, name, `edits 의 표 고치기가 올바르지 않습니다(edits[${k}] 표 ${op.edits[k]?.table ?? '?'}): ${issueText(e, null, op.edits[k]?.ops, { base: `edits[${k}].ops` })}`)); continue; }
      steps.push({ kind: 'solo_layout', index, ops: [{ ...op, ...(edits ? { edits } : {}) }] });
      continue;
    }
    if (isStructureOp(name) && goesLate(index, name, op)) { lateStep.indexes.push(index); lateStep.ops.push(name === 'split_section' ? { ...op, late: true } : op); continue; }
    if (isStructureOp(name)) {
      // [hwpx-cowork] 2026-12-11 30쪽 공고문 실측: 같은 호출의 new_section 이 만들 구역(반영 전이라 아직 없다)의 쪽 설정을 section op 로 따로 내 호출 전체가 NO_SECTION 으로
      // 끝났다 — 그 op 만 실패로 알리고 까닭과 길을 함께(new_section 이 예시 구역의 쪽 설정을 이미 넣는다)
      if ((name === 'section' || name === 'merge_section') && Number.isInteger(op.section) && !doc.sections[op.section]) {
        const opens = parsed.some((x) => x.op?.new_section);
        errors.push(fail(index, name, `구역 section ${op.section} 이 문서에 아직 없습니다(지금 구역 s0~s${doc.sections.length - 1} — 대기 제안은 반영 전이라 구역을 만들지 않았다). ${opens ? '이 호출의 new_section 이 만들 구역이면 그 넣기가 반영될 때 예시 구역의 용지·여백·머리말·꼬리말·쪽 번호가 함께 든다 — 같은 값이면 이 op 를 빼고, 다른 값으로 바꾸려면 반영된 뒤 다음 요청에서 section op 로.' : '새 구역은 skeleton·insert_document 의 new_section 으로 만든다(예시 구역의 쪽 설정이 함께 든다).'}`));
        continue;
      }
      if (name === 'figure_edit') {
        figuresNow ??= typeof doc.figures === 'function' ? doc.figures({ captionPlace: true }) : [];
        const f = figuresNow.find((x) => `${x.ref}#${x.n}` === op.figure);
        if (!f) { const ids = figuresNow.map((x) => `${x.ref}#${x.n}`); errors.push(fail(index, name, `그림을 찾지 못했습니다: ${op.figure} — ${ids.length ? `문서의 그림 주소: ${someOf(ids, 8)}` : '문서에 그림이 없습니다'}(read view='figures')`)); continue; }   // [hwpx-cowork] 2026-12-11 있는 그림 주소를 함께
        // [hwpx-cowork] 2026-11-28 캡션 넣기(caption — §26): 캡션 없는 그림은 caption 을 함께 주면 새 캡션(자리를 주지 않으면 아래 — engine/doc.js _figureCaptionXml)
        if (!f.caption && op.caption == null && (op.numbering == null || op.caption_position != null || op.caption_align != null || op.caption_width_mm != null)) { errors.push(fail(index, name, `이 그림에는 캡션이 없습니다(${op.figure}) — 캡션을 새로 넣으려면 caption:'제목'(번호는 자동)을 함께 줍니다`)); continue; }
        if (f.caption && op.caption != null) { errors.push(fail(index, name, `이 그림에는 이미 캡션이 있습니다(${op.figure}) — 캡션 글은 그 캡션 문단 주소의 replace 로, 자리는 caption_position 으로 고칩니다`)); continue; }
        if (op.caption_position == null && op.caption_align == null && op.caption_width_mm == null && op.caption == null && op.numbering == null) { errors.push(fail(index, name, '바꿀 것(caption·caption_position·caption_align·caption_width_mm·numbering)이 없습니다')); continue; }
        // [hwpx-cowork] 2026-12-21 번호 종류 none 은 캡션 없는 그림만(캡션의 [그림 n] 이 이 셈이다 — 표 numbering 과 같은 규칙)
        if (op.numbering === 'none' && (f.caption || op.caption != null)) { errors.push(fail(index, name, `캡션이 있는 그림은 번호 셈을 뺄 수 없습니다(${op.figure} — 캡션의 [그림 n] 이 이 셈이다) — 캡션 없는 그림에 준다`)); continue; }
        if (op.caption_align != null && !['LEFT', 'RIGHT'].includes(op.caption_position ?? f.caption?.side ?? 'BOTTOM')) { errors.push(fail(index, name, 'caption_align(세로 맞춤)은 왼쪽·오른쪽 캡션에만 씁니다')); continue; }
      }
      // [hwpx-cowork] 2026-12-04 조판 부호 op: 문단·부호·글 자리·종류별 값을 지금 알린다(묶음 제안을 만들다 실패하면 같은 호출의 쪽 구성 op 도 함께 못 낸다)
      if (name === 'code') {
        let codeChk; try { codeChk = checkCodeOp(doc, op); } catch (e) { errors.push(fail(index, name, e.message)); continue; }
        // [hwpx-cowork] 2026-12-14 update·delete 를 at + kind 로 가리킨 꼴(그 문단에 그 종류가 하나뿐) — 부호 주소로 바꿔 뒤 단계가 예전 꼴로 다룬다
        if (codeChk?.byKind) { notes.push({ op: index, note: `code ${op.action}: ${op.at} 문단의 ${op.kind} 부호가 하나뿐이라 ${codeChk.byKind} 로 받았다` }); op.code = codeChk.byKind; delete op.at; }
        const where = op.at ?? String(op.code).replace(/#c\d+$/, '');
        const root = /^s\d+\/p\d+/.exec(where)[0];
        const seen = codeTargets.get(root);
        if (seen && seen.where !== where) { errors.push(fail(index, name, `같은 본문 문단(${root})과 그 안 문단(${seen.where} · ${where})의 조판 부호를 한 호출에서 함께 고칠 수 없습니다 — 나눠 내세요(앞 op 가 안 문단 주소를 바꾼다)`)); continue; }
        if (op.code && codeTargets.get(`#${op.code}`)) { errors.push(fail(index, name, `같은 부호(${op.code})를 한 호출에서 두 번 고치거나 지울 수 없습니다 — 바꿀 값을 한 op 에 모으세요`)); continue; }
        codeTargets.set(root, { where }); if (op.code) codeTargets.set(`#${op.code}`, true);
      }
      // [hwpx-cowork] 2026-12-13 예시 범위 넣기(insert_document {resource|from|to|fill} — 기관 서식)도 뼈대처럼 op 하나 = 제안 하나: 같은 after 의 넣기 제안과 낸 차례대로 놓인다.
      // 한 묶음이면 묶음 안 넣기가 모두 첫 구조 op 자리로 몰렸다(정답 12-12 문제 4 — 그래서 호출마다 하나씩 22호출로 나눴다. 문서 틀의 예시 답변은 글 넣기와 번갈아 낸다)
      if (name === 'insert_document' && agencySkillOn() && (op.resource || op.from || op.to || op.fill || op.xml)) {
        if (op.xml != null && (op.fill?.length || op.to)) { errors.push(fail(index, name, 'xml 은 fill·to 와 함께 쓰지 않습니다 — XML 안의 글을 직접 고쳐 내거나, from·to 범위 + fill 로 냅니다')); continue; }
        steps.push({ kind: 'solo_layout', index, ops: [op] }); continue;
      }
      if (!structure) { structure = { kind: 'structure', indexes: [], ops: [] }; steps.push(structure); }
      structure.indexes.push(index); structure.ops.push(op);
      continue;
    }
    if (name === 'replace') {
      // 서식을 함께 주는 바꿈(style·format·runs)은 예전 길 그대로(문단 하나의 바꿈 제안 — 칸 안에서는 줄바꿈이 줄 나눔)
      const rich = op.style != null || op.format != null || op.runs != null;
      const multi = /[\r\n]/.test(op.with);
      let r = null; let find = op.find; let occurrence = op.occurrence;
      // (가) 칸 주소({table,row,col} — para 없음) = 그 칸의 문단 전체(2026-11-19 §17). 문단이 하나뿐이고 줄바꿈도 없으면 아래 예전 길(그 문단의 바꿈 제안)
      const cellHit = typeof op.at !== 'string' && op.at.para == null ? cellOfAddr(op.at) : null;
      if (cellHit && (cellHit.c.refs.length > 1 || (multi && !rich))) {
        const { c } = cellHit;
        let texts; try { texts = c.refs.map((x) => doc.text(x, 'final')); } catch (e) { errors.push(fail(index, name, e.message)); continue; }
        const joined = texts.join('\n');
        // 칸 전체가 대상인가: whole:true · find 가 칸 글 전체(문단마다 줄바꿈) · 빈 칸에 넣기(find:'')
        const whole = op.whole === true || (find != null && find !== '' && find === joined) || (find === '' && !joined.trim());
        if (whole && !rich) {
          const bad = planWhole(cellHit, index, linesOf(op.with), op.reason);
          if (bad) errors.push(fail(index, name, bad));
          continue;
        }
        // 문단이 여럿인 칸을 서식과 함께 통째로 바꾸라는 꼴: 첫 문단만 바뀌는 조용한 부분 반영을 막는다
        if (whole && c.refs.length > 1) { errors.push(fail(index, name, `${cellName(c)}에는 문단이 ${c.refs.length}개 있습니다 — 서식(style·format·runs)을 함께 주는 바꿈은 문단 하나에만 씁니다. 칸을 통째로 다시 쓰려면 서식 없이 whole:true(모양은 그 칸의 문단을 따른다), 서식은 format 으로 따로 주세요`)); continue; }
        if (!whole && find != null && find !== '' && c.refs.length > 1) {
          const at = findInCell(c, texts, find, occurrence || 1);
          if (!at) {
            // 실제 hp:lineBreak도 find에서는 \n이다. 문단 안에서 먼저 찾고, 경계를 이어야만 일치할 때 문단별 편집을 안내한다.
            const across = find.includes('\n') && joined.includes(find) && !texts.some((text) => text.includes(find));
            const detail = across
              ? `find 가 ${cellName(c)}의 여러 문단에 걸칩니다(그 칸의 문단 ${c.refs.length}개: ${c.refs[0]} ~ ${c.refs[c.refs.length - 1]}) — 문단을 통째로 지우려면 delete_paragraphs(at: 그 문단 주소들), 칸 전체를 다시 쓰려면 whole:true 와 with 에 줄마다 한 문단`
              : `표 ${cellHit.t.key} 의 ${cellName(c)}의 문단 ${c.refs.length}개 어디에도 「${short(find)}」 ${occurrence > 1 ? `의 ${occurrence}번째 일치가` : '이'} 없습니다 — 그 칸 글: ${quote(joined.replace(/\n/g, ' ⏎ '), 60)}(read(at:{table,row,col}) 가 칸의 문단을 보인다)`;   // [hwpx-cowork] 2026-12-11 오류 자리
            errors.push(across ? fail(index, name, detail) : { ...fail(index, name, detail), notFound: true });   // [hwpx-cowork] 2026-12-19 찾기 실패 표지(fill 나눠 반영 — server/fill-ops.js)
            continue;
          }
          r = at.ref; occurrence = at.occurrence;
        }
      }
      if (r == null) { r = refOf(op.at, index, name); if (!r) continue; }
      if (op.whole) { try { find = doc.text(r, 'final'); } catch (e) { errors.push(fail(index, name, e.message)); continue; } }
      if (find == null) { errors.push(fail(index, name, 'find(바꿀 글) 또는 whole:true 가 필요합니다')); continue; }
      // [hwpx-cowork] 2026-12-09 find:'' 는 빈 문단·빈 칸에 넣기다 — 글이 있는 문단이면 끝에 덧붙어 버린다(실제 실행: 글머리 '□ ' 를 앞에 붙이려던 바꿈이 '사업 개요□ ' 로).
      // 저장 전에 멈추고 앞·뒤에 붙이는 꼴을 알린다
      if (find === '' && !op.whole) {
        let cur = null; try { cur = doc.text(r, 'final'); } catch { cur = null; }
        if (cur != null && cur.trim()) {
          const head = [...cur].slice(0, 12).join('');
          errors.push(fail(index, name, `find:'' 는 빈 문단·빈 칸에 글을 넣을 때 쓴다 — ${r} 에는 글 「${short(cur)}」 이 있다. 앞에 붙이기 = {op:'replace', at:'${r}', find:'${head}', with:'<붙일 글>${head}'}, 뒤에 붙이기 = find 에 끝 글, 전체를 바꾸기 = whole:true`));
          continue;
        }
      }
      // (나) 표 칸 문단 하나의 글 전체를 여러 줄로 바꾸기 = 그 문단을 줄마다 한 문단으로(본문 문단의 여러 문단 바꿈 — server/service.js _paraLines — 과 같은 뜻).
      // 칸 안에서는 문단을 가르는 변경 추적 길이 없어 표 고치기 제안으로 낸다.
      // [hwpx-cowork] 2026-12-21(사용자 결정 — 칸 글의 줄바꿈 = 칸 안 문단 나눔을 글 일부 바꾸기에도): 글 일부만 바꾸는 줄바꿈도 칸 안 문단을 나눈다(아래 hit 길).
      // 12-20 까지는 늘 줄 나눔이라, ▪ 항목을 덧붙이는 부분 바꿈이 한 문단 + 줄바꿈으로 들어가 내어쓰기 칸에서 둘째 항목부터 밀렸다
      if (multi) {
        const inCell = cellOfRef(r);
        if (inCell) {
          let cur = null; try { cur = doc.text(r, 'final'); } catch { cur = null; }
          if (!rich && cur != null && (op.whole || find === cur)) {
            const bad = planSplit(inCell, index, linesOf(op.with), op.reason);
            if (bad) errors.push(fail(index, name, bad));
            continue;
          }
          // 첫 줄은 그 문단의 보통 글 바꿈(변경 추적 — 그 문단의 부분 강조·개체·다른 글 바꿈과 함께 간다), 줄바꿈 뒤 줄은 그 문단 뒤의 새 칸 문단(칸 안 넣기와 같은 길).
          // 바꾼 자리 뒤에 글이 남아 있으면(post) 그 글은 마지막 새 문단으로 옮긴다 — 글만 든 문단일 때만(개체·부호·변경 추적이 든 문단의 뒤 글은 옮기면 잃는다: 예전처럼 줄 나눔 + 알림).
          // (12-21 첫 판은 그 문단을 통째로 다시 썼다 — 같은 호출의 다른 글 바꿈과 부딪혀 호출이 거절되고 부분 강조를 잃었다: 독립 검증 D-1·D-2)
          const hit = !rich && cur != null ? nthIn(cur, find, occurrence || 1) : null;
          const post = hit ? cur.slice(hit.at + hit.len) : '';
          let movable = !post;
          if (hit && post) { try { const { sec, p } = doc.resolve(r); movable = plainParagraphXml(sec.xml.slice(p.start, p.end)); } catch { movable = false; } }
          if (hit && movable) {
            const keep = (t) => t.replaceAll('\n', LINE_SEP);   // 그 문단에 이미 있던 문단 안 줄바꿈(뒤 글을 새 문단으로 옮길 때 줄바꿈으로 남긴다)
            const [first, ...rest] = linesOf(op.with + keep(post));
            const from = cur.slice(hit.at);   // 바꿀 글 = 찾은 자리부터 문단 끝까지
            // tail = 새 칸 문단 항목과 아래 글 바꿈 제안을 잇는 표지(계획용 — 저장 꼴에서는 뗀다): 같은 호출의 replace_all 이 바꾼 범위 안의 글을 고치면 옮긴 글에도 접어 넣는다(checkTextRanges)
            const tail = { item: null };
            if (rest.length) {
              const bad = planInsert(inCell, index, rest.map((text) => ({ text, tail })), op.reason);
              if (bad) { errors.push(fail(index, name, bad)); continue; }
              notes.push({ op: index, note: `ops[${index}] replace: with 의 줄바꿈 뒤 글은 표 칸 문단(${r}) 뒤의 새 칸 문단 ${rest.length}개로 넣었습니다(첫 줄은 그 문단의 글 바꿈, 새 문단은 표 고치기 제안 — 변경 추적 없이, 모양은 그 문단을 따름${post ? ' · 바꾼 자리 뒤의 글은 마지막 새 문단으로 옮김' : ''}). 같은 문단 안 줄바꿈은 ⏎ 로 씁니다` });
            }
            if (first !== keep(from)) {
              let nth = 0; for (let at = cur.indexOf(from); at >= 0 && at <= hit.at; at = cur.indexOf(from, at + 1)) nth++;
              tail.item = { index, input: { type: 'replace', ref: r, find: from, replace: first, occurrence: nth || 1, reason: op.reason } };
              proposals().push(tail.item);
            }
            continue;
          }
          notes.push({ op: index, note: `ops[${index}] replace: 표 칸 문단(${r})의 ${rich ? '서식을 함께 주는 바꿈' : hit ? '개체·부호·변경 추적이 든 문단에서 뒤에 글이 남는 자리의 바꿈' : '글 일부를 바꾸는 바꿈'}이라 with 의 줄바꿈은 줄 나눔(같은 문단)으로 들어갑니다 — 문단으로 나누려면 그 문단 전체를 whole:true 로(서식 없이) 바꾸세요` });
        }
      }
      let rformat = op.format; let rlate = null;
      if (op.style != null) { const s = styleOf(op.style, index, name); if (s == null) continue; if (s.styleId) rformat = { ...(rformat || {}), styleId: s.styleId }; else rlate = s; }
      const item = { index, input: { type: 'replace', ref: r, find, replace: op.with, occurrence, format: rformat, ...rlate, runs: op.runs, reason: op.reason } };
      proposals().push(item);
      if (find === '' || op.whole) wholeReplace.set(r, item);
    } else if (name === 'insert') {
      const list = op.paragraphs?.length ? op.paragraphs : [{ text: op.text ?? '', style: op.style }];
      // [hwpx-cowork] 2026-12-04 부호를 든 새 문단(paragraphs[].codes): 넣기와 부호를 한 제안으로 — 구조 묶음의 숨긴 op insert_coded(engine/codes.js insertCodedParagraphs).
      // 본문 문단 뒤에만(칸 안 새 문단은 넣은 뒤 code op 로), 스타일은 문서에 있는 이름, 부호의 find 는 그 새 문단 글 안
      if (list.some((p) => p.codes?.length)) {
        if (!BODY_REF.test(String(op.after)) || cellOfRef(op.after)) { errors.push(fail(index, name, `조판 부호(codes)를 든 새 문단은 본문 문단 뒤에만 넣습니다(after ${op.after}) — 칸·글상자 안에는 글을 넣은 뒤 {op:'code', action:'insert', at} 로`)); continue; }
        try { doc.resolve(op.after); } catch (e) { errors.push(fail(index, name, `after: ${e.message}`)); continue; }
        const paras = []; let bad = false;
        for (const [k, p] of list.entries()) {
          const t = p.text ?? (Array.isArray(p.runs) ? p.runs.map((r) => r?.text ?? '').join('') : '');
          if (Array.isArray(p.runs) && p.text != null && p.runs.map((r) => r?.text ?? '').join('') !== p.text) { errors.push(fail(index, name, runsMismatch(op, k, p))); bad = true; break; }
          let style = p.style ?? op.style;
          if (style != null) { style = exactStyle(style, index, name); if (style == null) { bad = true; break; } }
          let codes = p.codes;
          for (const [j, c] of (p.codes || []).entries()) {
            // [hwpx-cowork] 2026-12-11 오류 자리: 몇째 문단의 몇째 부호인지
            const where = `${paraAt(op, k)}codes[${j}] ${c.kind}`;
            try { validateCodeSpec(c, 'insert'); } catch (e) { errors.push(fail(index, name, `${where}: ${e.message}`)); bad = true; break; }
            if (c.find != null && !t.includes(c.find)) { errors.push(fail(index, name, `${where}: find 「${short(c.find)}」 가 그 새 문단 글(「${short(t)}」)에 없습니다`)); bad = true; break; }
            for (const [m, x] of (c.paragraphs || []).entries()) {
              if (x.style == null) continue;
              const own = exactStyle(x.style, index, name); if (own == null) { bad = true; break; }
              if (own !== x.style) codes = codes.map((y, q) => (q !== j ? y : { ...y, paragraphs: y.paragraphs.map((z, i) => (i === m ? { ...z, style: own } : z)) }));
            }
            if (bad) break;
          }
          if (bad) break;
          paras.push({ text: t, ...(style != null ? { style } : {}), ...(p.format ? { format: p.format } : {}), ...(p.runs ? { runs: p.runs } : {}), ...(codes?.length ? { codes } : {}) });
        }
        if (bad) continue;
        if (mixedInserts) {
          steps.push({ kind: 'solo_layout', index, ops: [{ op: 'insert_coded', after: op.after, paragraphs: paras }] });
          continue;
        }
        if (!structure) { structure = { kind: 'structure', indexes: [], ops: [] }; steps.push(structure); }
        structure.indexes.push(index); structure.ops.push({ op: 'insert_coded', after: op.after, paragraphs: paras });
        continue;
      }
      // 표 칸 문단 뒤에 넣기 = 그 칸 안에(2026-11-19 §17 — 예전에는 표를 품은 본문 문단 뒤, 곧 표 밖으로 갔다). 글만 받는다: 모양은 엔진이 같은 글머리의 가까운 칸 문단에서 고른다
      const inCell = cellOfRef(op.after);
      if (inCell) {
        const lines = []; let styled = false; let bad = false;
        for (const [k, p] of list.entries()) {
          const t = p.text ?? (Array.isArray(p.runs) ? p.runs.map((x) => x?.text ?? '').join('') : '');
          const style = p.style ?? op.style;
          // [hwpx-cowork] 2026-12-02 v3: 서식(style·format·runs)을 준 문단은 본문 넣기와 같은 뜻 — 문단 하나(줄바꿈은 줄 나눔), 서식을 그대로 입힌다(칸 고치기라 변경 추적 없이)
          if (style != null || p.format != null || p.runs != null) {
            if (Array.isArray(p.runs) && p.text != null && p.runs.map((r) => r?.text ?? '').join('') !== p.text) { errors.push(fail(index, name, runsMismatch(op, k, p))); bad = true; break; }
            let format = p.format;
            if (format?.paragraph?.pageBreakBefore) { errors.push(fail(index, name, `${paraAt(op, k)}표 칸 안 문단에는 쪽 나누기(pageBreakBefore)를 줄 수 없습니다(after ${op.after} 는 칸 안 문단) — 본문 문단에만`)); bad = true; break; }
            let late = null;
            if (style != null) { const s = styleOf(style, index, name); if (s == null) { bad = true; break; } if (s.styleId) format = { ...(format || {}), styleId: s.styleId }; else late = { styleName: s.styleName }; }
            lines.push({ text: t, ...(format ? { format } : {}), ...late, ...(p.runs != null ? { runs: p.runs } : {}) });
            continue;
          }
          lines.push(...linesOf(t));
          if (style != null || p.format != null || p.runs != null) styled = true;
        }
        if (bad) continue;
        const why = planInsert(inCell, index, lines, op.reason ?? list.map((p) => p.reason).find(Boolean));
        if (why) { errors.push(fail(index, name, why)); continue; }
        if (styled) notes.push({ op: index, note: `ops[${index}] insert: 표 칸 안에 넣는 문단은 글만 받습니다 — style·format·runs 는 쓰지 않았고, 모양은 같은 글머리로 시작하는 가까운 칸 문단(없으면 after 문단)을 따릅니다` });
        continue;
      }
      const after = bodyOf(op.after); let bad = false; const items = [];
      // [hwpx-cowork] 2026-12-25(6) 제목 뒤의 스타일 없는 문단은 제목 꼴을 잇지 않고 본문 꼴로 넣는다(engine/doc.js _shapeAfterHeading) — 서버가 고른 기본이라 영수증 한 줄로 알린다
      // (개체 관례 알림과 같은 길). 앞 = 같은 목록의 앞 항목(준 스타일), 첫 항목은 기준 문단의 스타일(이 호출의 앞 넣기가 같은 자리에 없을 때만 — 있으면 그 꼬리가 앞이다)
      let ahead = insertAnchors.has(after) ? '' : (styleNameAt(after) ?? ''); insertAnchors.add(after); const afterTitle = [];
      for (const [k, p] of list.entries()) {
        let format = p.format; let late = null;
        const style = p.style ?? op.style;
        if (style == null) { if (isTitleStyleName(ahead) && String(p.text ?? (Array.isArray(p.runs) ? p.runs.map((r) => r?.text ?? '').join('') : '')).trim()) afterTitle.push({ k, title: ahead }); if (String(p.text ?? '').trim() || p.runs) ahead = ''; }
        else ahead = String(style);
        if (style != null) { const s = styleOf(style, index, name); if (s == null) { bad = true; break; } if (s.styleId) format = { ...(format || {}), styleId: s.styleId }; else late = s; }
        // runs 만 주면 글은 그 조각들을 이은 것(서비스는 text 와 runs 의 글이 같아야 받는다 — 2026-11-16 밤 실험: runs 만 내고 실패)
        const t = p.text ?? (Array.isArray(p.runs) ? p.runs.map((r) => r?.text ?? '').join('') : '');
        // text 와 runs 를 함께 줬는데 글이 다르면 여기서 막는다 — 저장 단계에서 그 문단만 실패하면 같은 op 의 다른 문단은 이미 저장돼 차례가 어긋난 제안이 남는다(2026-11-16 밤 실험 T09)
        if (Array.isArray(p.runs) && p.text != null && p.runs.map((r) => r?.text ?? '').join('') !== p.text) { errors.push(fail(index, name, runsMismatch(op, k, p))); bad = true; break; }
        items.push({ index, input: { type: 'insert', afterRef: after, text: t, blank: !t.trim(), format, ...late, runs: p.runs, reason: p.reason ?? op.reason } });
      }
      if (!bad) proposals().push(...items);
      if (!bad && afterTitle.length) notes.push({ op: index, note: `ops[${index}] insert: ${Array.isArray(op.paragraphs) ? `paragraphs[${afterTitle[0].k}]${afterTitle.length > 1 ? ` 등 ${afterTitle.length}곳` : ''}` : '이 문단'} — 제목(「${afterTitle[0].title}」) 바로 뒤의 스타일 없는 문단은 제목 꼴을 잇는 대신 이 문서의 본문 꼴(제목 뒤 글이 주로 쓰는 스타일, 그런 본보기가 없으면 바탕글)로 넣는다. 다른 꼴이 맞으면 그 문단에 style 을 준다` });
    } else if (name === 'table' && op.like && typeof op.like === 'object') {
      // [hwpx-cowork] 2026-12-03 외부 본보기(예시·조각의 표 — v3): 구조 묶음의 table_like 로(서버가 원본을 읽어 그 표 모양으로 새 표). 본문 문단 뒤에만, 단위·주석·병합·칸 안은 아직
      if (op.look) { errors.push(fail(index, name, 'like 와 look 은 함께 쓰지 않습니다 — skill 의 표는 look 하나로')); continue; }
      // [hwpx-cowork] 2026-12-10 측정 S5: look 없는 total_row 는 받아 빼고(합계 줄 꼴은 look 이 입힌다) 영수증에 알린다
      if (op.total_row != null) notes.push({ op: index, note: `ops[${index}] table: total_row — ${op.total_row ? '예시 표에 합계 줄이 있으면 끝 줄은 그 꼴을 따른다' : '끝 줄은 예시 표의 합계 줄 꼴이 아니라 보통 줄 꼴로 넣는다'}` });
      if (/\/n\d/.test(String(op.after))) { errors.push(fail(index, name, '예시 표를 본보기로 쓴 새 표는 본문 문단 뒤에만 넣습니다(칸 안은 아직)')); continue; }
      // [hwpx-cowork] 2026-12-04 외부 본보기로 만든 표도 후속 편집을 같은 제안에 전달한다.
      let edits; const widthErr = colWidthsError(op); if (widthErr) { errors.push(fail(index, name, widthErr)); continue; }
      try { if (op.edits || op.col_widths) edits = normalizeTableOps(withColWidths(op)); } catch (e) { errors.push(fail(index, name, `edits 의 표 고치기가 올바르지 않습니다: ${issueText(e, null, op.edits, { base: 'edits' })}`)); continue; }   // [hwpx-cowork] 2026-12-11 오류 자리(전에는 zod 오류 JSON 통째)
      const likeOp = { op: 'table_like', after: bodyOf(op.after), like: op.like, rows: op.rows, ...(op.header_rows != null ? { header_rows: op.header_rows } : {}), ...(totalRowSaid(op) != null ? { total_row: op.total_row } : {}), ...(op.caption ? { caption: op.caption } : {}), ...(edits ? { edits } : {}),
        ...(op.unit ? { unit: op.unit } : {}), ...(op.notes ? { notes: op.notes } : {}), ...(op.merges?.length ? { merges: op.merges } : {}),   // [hwpx-cowork] 2026-12-10 단위 줄·주석·병합도
        ...(op._objectDefaults?.blanks ? { blanks: op._objectDefaults.blanks } : {}),   // [hwpx-cowork] 2026-12-30 영수증에 '빈 문단 더함'이라 적고 넣지 않던 것
        ...(op.page_break_before ? { page_break_before: true } : {}) };   // [hwpx-cowork] 2026-12-11 새 쪽에서(30쪽 공고문 실측 — 제안요청서 둘째 과제의 머리표가 거절됐다; 보통 표 op 와 같게)
      // [hwpx-cowork] 2026-12-13 글 넣기와 번갈아 낸 본보기 표도 op 자리에(op 하나 = 제안 하나 — 뼈대·예시 범위 넣기와 같게)
      if (mixedInserts) { steps.push({ kind: 'solo_layout', index, ops: [likeOp] }); continue; }
      if (!structure) { structure = { kind: 'structure', indexes: [], ops: [] }; steps.push(structure); }
      structure.indexes.push(index); structure.ops.push(likeOp);
    } else if (name === 'table') {
      // [hwpx-cowork] 2026-12-04 이름·문서 내부 참조 모두 한 표에 한 꼴을 쓴다. 합계 여부는 새 표가 정한다.
      if (op.like && op.look) { errors.push(fail(index, name, 'like와 look 가운데 하나를 선택하세요')); continue; }
      // [hwpx-cowork] 2026-12-10 측정 S5(4/4 첫 쓰기가 여기서 거절): look 없는 total_row 는 받아 빼고 영수증에 알린다(합계 줄 꼴은 look 이 입힌다).
      // like 가 있으면 새 표 끝 줄은 본보기 표의 끝 줄 꼴을 따른다(engine/doc.js 새 표 모양 — 행 종류 '끝 행') — 본보기 끝 줄이 합계 줄이면 그 꼴
      const lookless = op.total_row != null && !op.look;
      // [hwpx-cowork] 2026-12-30 본보기의 합계 줄 꼴은 새 표의 합계 줄에만 — 끝 줄이 합계인지는 엔진과 같은 판정(engine/table.js totalRows, total_row 가 있으면 그것)
      const totals = op.like && typeof doc.likeTotals === 'function' ? doc.likeTotals(op.like, op.rows, op.header_rows ?? 1, op.look ? null : op.total_row ?? null) : null;
      const plainEnd = !!totals?.model && totals.fresh === false;
      if (lookless && !plainEnd) {
        const lt0 = op.like ? tablesOf().find((x) => x.key === op.like) : null;
        const last0 = lt0 ? (lt0.cells.find((c) => c.row === lt0.rows - 1 && c.col === 0)?.text ?? '') : '';
        notes.push({ op: index, note: op.total_row && lt0 && totals?.model
          ? `ops[${index}] table: total_row — 끝 줄은 like 표(${op.like})의 끝 줄(합계 줄 「${String(last0).trim().slice(0, 10)}」) 꼴을 따른다`
          : `ops[${index}] table: total_row 는 look 이 있을 때만 꼴을 입힌다 — 마지막 줄을 보통 줄로 넣음${lt0 ? `(like 표 ${op.like} 의 끝 줄 꼴)` : ''}` });
      }
      // like(본보기 표)·merges(병합 — 2026-11-20 §20): 본보기가 없으면 오류, 크기가 같은지(칸마다 본뜨고 병합도 따름)·다른지(행 종류별 모양만)를 영수증 notes 로
      if (op.like) {
        const lt = tablesOf().find((x) => x.key === op.like);
        if (!lt) { errors.push(fail(index, name, `like 의 ${tableMissing(op.like)}`)); continue; }   // [hwpx-cowork] 2026-12-11 있는 표 열쇠를 함께
        if (typeof doc._tableModel === 'function' && !doc._tableModel(op.like)?.picked) { errors.push(fail(index, name, `like 표(${op.like})는 본보기로 쓸 수 없습니다(문단이 없는 칸이 있다) — 다른 표를 고르세요`)); continue; }
        const nc = Math.max(...op.rows.map((r) => r.length));
        notes.push({ op: index, note: lt.rows === op.rows.length && lt.cols === nc
          ? `ops[${index}] table: like 표(${op.like})와 크기가 같아 칸마다 그 표의 모양·열 폭${op.merges ? '' : '·병합'}을 따른다`
          : `ops[${index}] table: like 표(${op.like} ${lt.rows}×${lt.cols})와 크기가 달라(새 표 ${op.rows.length}×${nc}) 행 종류별 모양만 따른다${op.merges ? '' : ' — 병합은 merges 로 준다'}` });
        if (plainEnd) notes.push({ op: index, note: `ops[${index}] table: 새 표의 끝 줄은 합계 줄이 아니라서 like 표의 합계 줄 꼴(배경·굵기·맞춤·병합) 대신 보통 줄 꼴로 넣는다${op.total_row == null && agencySkillOn() ? ' — 합계 줄이면 total_row:true' : ''}` });
      }
      // 표 칸 문단 뒤 = 그 칸 안에 새 표(2026-11-20 §22 — 사용자 요청). 칸 문단 구조 바꾸기(cellPlans → 표 고치기 제안 cell_paragraphs 의 {table})로 낸다
      const inCellT = cellOfRef(op.after);
      // [hwpx-cowork] 2026-11-27 새 표의 캡션 자리를 영수증에 — like 표를 본뜨면 그 표의 자리 그대로(오른쪽 캡션이면 오른쪽), 아니면 문서 표 캡션 꼴(옆 캡션은 위로)
      const capPlace = op.caption && !op._objectDefaults?.noted ? (op._objectDefaults?.conv?.caption || newTableCaptionPlace(doc, op.like)) : null;   // 2026-12-10 개체 관례 알림(server/object-defaults.js)에 캡션 자리가 들었으면 거듭 내지 않는다
      // [hwpx-cowork] 2026-12-25 같은 op 의 edits 가 캡션 자리·그림 번호를 정했으면 이 알림을 내지 않는다(AI 가 정한 자리와 다른 '위'를 알리던 것 — 검증 지적)
      const editsPlace = Array.isArray(op.edits) && op.edits.some((e) => e && e.op === 'table' && (e.caption_position != null || e.numbering === 'picture'));
      if (capPlace && !editsPlace) notes.push({ op: index, note: `ops[${index}] table: 캡션 자리 = ${captionPlaceText(capPlace)}${op.like ? `(like 표 ${op.like} 그대로)` : ''} — 바꾸려면 만든 뒤 table_edit 의 {op:'table', caption_position}` });
      // [hwpx-cowork] 2026-12-15 칸 안 새 표도 look·edits(도식 표 diagram 포함)를 받는다(사용자 지시 '칸 안에 새 도식 표를 거절할 이유는 없다 — 표 안의 표 안의 표에서도').
      // 쪽 나눔만 사실대로 알린다 — 칸 안 문단은 쪽을 나누지 않는다(본문 format 의 pageBreakBefore 와 같은 까닭)
      if (inCellT && op.page_break_before) { errors.push(fail(index, name, 'page_break_before 는 본문 문단 뒤에 넣는 표에만 — 표 칸 안 문단은 쪽을 나누지 않는다(칸 안 표는 칸 흐름에 놓인다)')); continue; }
      let edits = null; const widthErr = colWidthsError(op); if (widthErr) { errors.push(fail(index, name, widthErr)); continue; }
      if (op.edits || op.col_widths) { try { edits = normalizeTableOps(withColWidths(op)); } catch (e) { errors.push(fail(index, name, `edits 의 표 고치기가 올바르지 않습니다: ${issueText(e, null, op.edits, { base: 'edits' })}`)); continue; } }
      if (inCellT) {
        // 칸 안 표도 캡션은 받는다(v3 — 2026-11-27, 꼴은 like 표 그대로).
        // [hwpx-cowork] 2026-12-02 단위 줄·주석도 본문 표와 같게(사용자 지시 — 표 안 편집 = 본문 편집): 단위 줄은 표 앞 칸 문단, 주석은 본문 표 주석과 같은 꼴(표준서식은 표 문단 안 [표][줄 바꿈][주석])
        const unit = op.unit ? normUnit(op.unit) : '';
        const nt = op.notes ? notesText(op.notes) : null;
        if (nt?.error) { errors.push(fail(index, name, nt.error)); continue; }
        const empty = emptyCellPara(inCellT);
        const bad = planObject(inCellT, index, { table: { rows: op.rows, ...(op.header_rows != null || !op.look ? { headerRows: op.header_rows ?? 1 } : {}), ...(op.merges?.length || (op.merges && op.look) ? { merges: op.merges } : {}), ...(op.like ? { like: op.like } : {}), ...(op.caption ? { caption: op.caption } : {}),
          ...(op.look ? { look: op.look } : {}), ...(op.total_row != null && (!lookless || totalRowSaid(op) != null) ? { totalRow: op.total_row } : {}), ...(edits ? { edits } : {}) }, ...(nt ? { notes: nt } : {}) },
          op.reason, { before: unit ? [{ text: unit, attach: 'unit' }] : [], blankAfter: true });
        if (bad) { errors.push(fail(index, name, bad)); continue; }
        // [hwpx-cowork] 2026-12-15 꼴 폭(도식 표 cols_mm 합·look 열 너비)이 칸 안쪽 폭보다 넓으면 알린다(막지 않는다 — 칸 밖으로 나온다)
        if (op.look && typeof op.look === 'object' && Array.isArray(op.look.col_widths_mm)) {
          const want = op.look.col_widths_mm.reduce((a, v) => a + (Number(v) || 0), 0);
          const room = cellRoomMm(inCellT);
          if (room != null && want > room + 0.5) notes.push({ op: index, note: `ops[${index}] table: 꼴 폭 ${Math.round(want * 10) / 10}mm 가 ${cellName(inCellT.c)} 안쪽 폭 약 ${room}mm(표 바깥 여백을 뺀 몫)보다 넓다 — 칸 밖으로 나온다(열 너비를 줄이면 칸 안에 든다)` });
        }
        notes.push({ op: index, note: `ops[${index}] table: 표 ${inCellT.t.key} 의 ${cellName(inCellT.c)} 안에 넣는다 — 칸 안쪽 폭에 맞춘 글자처럼 취급 표(한/글이 칸 안에 만든 표와 같은 꼴: 표만 든 문단과 그 뒤 빈 문단${empty ? ', 빈 문단 자리에' : ''}), ${op.like ? '칸 모양은 like 표' : op.look ? '칸 모양·너비는 꼴(look)' : '네 변 실선'}${edits ? `, 뒤 고치기 ${edits.length}개` : ''}${unit ? ', 표 앞에 단위 줄' : ''}${nt ? ', 주석은 본문 표 주석 꼴' : ''}` });
        continue;
      }
      proposals().push({ index, input: { type: 'table', afterRef: bodyOf(op.after), table: { rows: op.rows, ...(op.header_rows != null || !op.look ? { headerRows: op.header_rows ?? 1 } : {}), ...(op.total_row != null && (!lookless || totalRowSaid(op) != null) ? { totalRow: op.total_row } : {}), caption: op.caption || '', ...(op.unit ? { unit: op.unit } : {}), ...(op.notes ? { notes: op.notes } : {}), ...(op.merges?.length || (op.merges && op.look) ? { merges: op.merges } : {}), ...(op.like ? { like: op.like } : {}),
        ...(op.look ? { look: op.look } : {}), ...(op.page_break_before != null ? { pageBreakBefore: op.page_break_before } : {}), ...(edits ? { edits } : {}), ...(op._objectDefaults?.numberForm ? { numberForm: op._objectDefaults.numberForm } : {}), ...(op._objectDefaults?.conv ? { conv: op._objectDefaults.conv } : {}), ...(op._objectDefaults?.blanks ? { blanks: op._objectDefaults.blanks } : {}) }, reason: op.reason } });   // [hwpx-cowork] 2026-12-03 표 꼴(서버가 묶음 꼴을 저장 전에 푼다 — server/mcp2/service.js _resolveSkillRefs)
    } else if (name === 'tighten') {
      // [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기 → 구조 묶음의 restyle {tighten}(engine/page-layout.js 가 engine/formatting.js tightenParagraphs 로 — 문단마다 기준에서 허용 범위 안으로)
      if (op.line == null && op.line_down == null && op.condense == null) { errors.push(fail(index, name, 'line_down·line·condense 가운데 하나가 필요합니다')); continue; }
      if (op.line != null && op.line_down != null) { errors.push(fail(index, name, 'line(목표 %)과 line_down(내릴 %p)은 하나만 줍니다')); continue; }
      const at = Array.isArray(op.at) ? op.at : [op.at];
      try { restyleRefs(doc, at); } catch (e) { if (!e?.code) throw e; errors.push(fail(index, name, e.message)); continue; }
      if (!structure) { structure = { kind: 'structure', indexes: [], ops: [] }; steps.push(structure); }
      structure.indexes.push(index);
      structure.ops.push({ op: 'restyle', at: [...at], tighten: { ...(op.line != null ? { line: op.line } : {}), ...(op.line_down != null ? { lineDown: op.line_down } : {}), ...(op.condense != null ? { condense: op.condense } : {}) } });
      continue;
    } else if (name === 'table_edit') {
      // [hwpx-cowork] 2026-12-30 번호 종류만 바꾸면 캡션에 사람이 읽는 글('<표 -')은 그대로다 — 어긋나면 고칠 길을 영수증에(클라우드 실험: 그림으로 바꾼 뒤에도 '<표 -1>')
      const kind = (Array.isArray(op.ops) ? op.ops : []).findLast((o) => o?.op === 'table' && ['table', 'picture'].includes(o.numbering))?.numbering;
      if (kind) { const cap = tablesOf().find((x) => x.key === op.table)?.caption; const word = /^\s*[[<(〈【]?\s*(표|그림)/u.exec(cap?.text || '')?.[1]; const want = kind === 'picture' ? '그림' : '표';
        if (word && word !== want) notes.push({ op: index, note: `ops[${index}] table_edit: 번호 종류만 바꾼다 — 캡션 글의 「${word}」는 그대로다. 「${want}」로 하려면 replace {at:'${cap.ref}', find:'${word}', with:'${want}'}` }); }
      proposals().push({ index, input: { type: 'table_edit', tableEdit: { table: op.table, ops: op.ops }, reason: op.reason } });
    } else if (name === 'format') {
      // 여러 문단 서식(위 bulk): 구조 묶음의 restyle 로 — 스타일은 이름으로 싣는다(같은 호출의 styles 가 들여올 이름일 수 있다)
      const bulkAt = bulk.get(index);
      if (bulkAt) {
        if (!op.char && !op.paragraph && op.style == null) { errors.push(fail(index, name, 'style·char·paragraph 가운데 하나가 필요합니다')); continue; }
        if (op.keep_look && (op.style == null || op.char || op.paragraph)) { errors.push(fail(index, name, 'keep_look 은 style 하나만 함께 줍니다(꼴을 바꾸지 않고 스타일 이름만 단다 — char·paragraph 를 주려면 keep_look 없이)')); continue; }
        // [hwpx-cowork] 2026-12-10 쪽 나눔도 서식 일괄로(engine/formatting.js formatParagraphs) — 표 칸 대상만 거절
        if (op.paragraph?.pageBreakBefore != null && bulkAt.at.some((a) => typeof a !== 'string' || /#t|\/n\d/.test(a))) { errors.push(fail(index, name, '쪽 나눔(pageBreakBefore)은 본문 문단에만 줍니다(표 칸·글상자 안 문단은 안 됨)')); continue; }
        let style;
        if (op.style != null) { style = styleName(op.style, index, name); if (style == null) continue; }
        if (!structure) { structure = { kind: 'structure', indexes: [], ops: [] }; steps.push(structure); }
        structure.indexes.push(index);
        structure.ops.push({ op: 'restyle', at: bulkAt.at, ...(style != null ? { style } : {}), ...(op.char ? { char: op.char } : {}), ...(op.paragraph ? { paragraph: op.paragraph } : {}), ...(op.keep_look ? { keepLook: true } : {}) });
        continue;
      }
      const format = { ...(op.char ? { char: op.char } : {}), ...(op.paragraph ? { paragraph: op.paragraph } : {}) };
      let late = null;
      if (op.style != null) { const s = styleOf(op.style, index, name); if (s == null) continue; if (s.styleId) format.styleId = s.styleId; else late = s; }
      if (!Object.keys(format).length && !late) { errors.push(fail(index, name, 'style·char·paragraph 가운데 하나가 필요합니다')); continue; }
      // 여기는 문단마다의 서식 제안(글 일부 find·부분 범위 포함). 범위·표 꼴은 문단 전체 서식(위 bulk)에만 쓴다
      if ((Array.isArray(op.at) ? op.at : [op.at]).some((x) => (typeof x === 'string' ? RANGE_AT.test(x) : !('row' in x)))) { errors.push(fail(index, name, "find(글 일부)·부분 범위는 문단·칸 하나(또는 그 목록)에만 줍니다 — 범위 's0/p3..p9'·표 's0/p3#t0' 대상은 문단 전체 서식(find 없이)에 씁니다")); continue; }
      // 대상 문단들: 칸 주소(para 없음)는 그 칸의 문단 전체(2026-11-19 §17 — 예전에는 첫 문단만 바뀌었다). find 가 있으면 그 글이 든 칸 문단, 부분 범위(start·end)는 예전처럼 첫 문단
      const targets = []; let lostTarget = false;
      for (const x of (Array.isArray(op.at) ? op.at : [op.at])) {
        if (typeof x !== 'string' && x.para == null && op.find != null && op.find !== '') { const at = refForFind(x, index, name, op.find, op.occurrence); if (!at) lostTarget = true; else targets.push(at); continue; }
        const hit = typeof x !== 'string' && x.para == null && op.start == null && op.end == null ? cellOfAddr(x) : null;
        if (hit && hit.c.refs.length > 1) { for (const ref of hit.c.refs) targets.push({ ref, occurrence: op.occurrence }); continue; }
        const one = refOf(x, index, name);
        if (!one) lostTarget = true; else targets.push({ ref: one, occurrence: op.occurrence });
      }
      if (lostTarget) continue;
      for (const { ref: r, occurrence } of targets) {
        // 같은 호출에서 그 문단의 글 전체를 바꾸는(빈 문단에 넣는) replace 뒤에 스타일만 주는 서식: 따로 제안하면 글이 들어간 뒤 서식의 범위가 어긋나 반영되지 않는다
        // (FORMAT_PARAGRAPH_RANGE — 2026-11-16 밤 논문 실험 2건 모두). 그 replace 에 스타일을 합쳐 제안 하나로 낸다
        const whole = wholeReplace.get(r);
        if (whole && op.find == null && op.start == null && op.end == null && (late ? !Object.keys(format).length : format.styleId != null && Object.keys(format).length === 1) && whole.input.format?.styleId == null && whole.input.styleName == null) {
          if (late) Object.assign(whole.input, late); else whole.input.format = { ...(whole.input.format || {}), styleId: format.styleId };
          notes.push({ op: index, note: `ops[${index}] format 의 스타일은 같은 문단(${r})의 글을 넣는 ops[${whole.index}] replace 에 합쳤습니다(따로 제안하지 않음 — 글과 스타일이 한 제안으로 반영됩니다)` });
          continue;
        }
        const range = op.find != null && op.find !== '' ? { find: op.find, occurrence } : op.start != null || op.end != null ? { start: op.start, end: op.end }
          : (() => { try { return { start: 0, end: [...doc.text(r, 'final')].length }; } catch { return { start: 0 }; } })();
        proposals().push({ index, input: { type: 'format', ref: r, ...range, ...(Object.keys(format).length ? { format } : {}), ...late, reason: op.reason } });
      }
    } else if (name === 'delete_objects') {
      let refs;
      // [hwpx-cowork] 2026-12-02 v3: 표 칸 안 문단('s0/p3/n2' · 범위 's0/p3/n2..n5' · 목록)의 개체도 지운다(본문 문단과 같은 op)
      const inner = nestedSpan(op.at);
      if (inner?.error) { errors.push(fail(index, name, inner.error)); continue; }
      if (inner) refs = inner.refs;
      else if (Array.isArray(op.at)) refs = op.at;
      else {
        let pick; try { pick = rangePicker(op.at); } catch (e) { errors.push(fail(index, name, e.message)); continue; }
        refs = doc.sections.flatMap((s) => s.bodyParas.filter((p) => !pick || pick(s.index, p.body)).map((p) => p.ref));
      }
      const hosts = refs.filter((r) => { try { return doc.ownObjects(r).some((o) => !op.kinds || op.kinds.includes(o.kind)); } catch { return false; } });
      if (!hosts.length) { errors.push(fail(index, name, `그 범위(${Array.isArray(op.at) ? `${op.at.length}개 문단` : op.at})에 지울 개체${op.kinds ? `(${op.kinds.join('·')})` : ''}가 없습니다${Array.isArray(op.at) ? ` — 받은 문단: ${someOf(op.at, 6)}` : ''}`)); continue; }
      // 같은 호출의 objects_to_body 가 옮기는 문단은 그 op 에 합친다(위 movers)
      const left = []; const into = new Map();
      for (const r of hosts) { const m = movers.find((x) => x.hosts.has(r)); if (!m) { left.push(r); continue; } if (!into.has(m)) into.set(m, []); into.get(m).push(r); }
      for (const [m, list] of into) {
        m.rest.push({ kinds: op.kinds || null, at: list });
        notes.push({ op: index, note: `ops[${m.index}] objects_to_body 가 옮기는 문단 ${list.length}개의 개체 지우기는 그 제안에 합쳤습니다(따로 제안하지 않음) — 옮긴 글상자·선은 objects_to_body 가 지우고, 그 문단에 남는 개체${op.kinds ? `(${op.kinds.join('·')})` : ''}만 함께 지웁니다` });
      }
      // 이 요청이 앞선 호출에서 낸 objects_to_body 제안(대기 중)이 옮길 문단: 따로 제안하지 않는다
      const free = []; const held = new Map();
      for (const r of left) { const e = earlier.length ? pendingMove(r) : null; if (!e) { free.push(r); continue; } held.set(e.pid, (held.get(e.pid) || 0) + 1); }
      for (const [pid, count] of held) notes.push({ op: index, note: `이 요청이 앞서 낸 objects_to_body 제안(#${pid})이 그 문단 ${count}개의 글상자·선을 옮기고 지웁니다 — 개체 지우기를 따로 제안하지 않았습니다(먼저 반영되면 옮길 글이 사라집니다)` });
      if (free.length > 500) { errors.push(fail(index, name, `개체를 가진 문단이 ${free.length}개입니다 — 한 번에 500개까지(범위를 나누세요). 글상자·선을 본문으로 옮기는 일이면 objects_to_body 를 쓰세요`)); continue; }
      // [hwpx-cowork] 2026-12-02 v3: 표 칸 안 문단의 개체도 그 문단 주소로 지운다(nested — 예전 연결은 본문 문단만)
      for (const r of free) proposals().push({ index, input: { type: 'delete', ref: r, delete: { kinds: op.kinds }, ...(!BODY_REF.test(r) ? { nested: true } : {}), reason: op.reason } });
    } else if (name === 'delete_paragraphs' || name === 'move_paragraphs') {
      // 문단 통째로 지우기·옮기기(2026-11-17 §10.4 나-1) → 제안 하나. 범위·옮길 자리를 지금 문서로 검사해 틀리면 저장 전에 고치는 법과 함께 돌려준다
      const move = name === 'move_paragraphs';
      if (move && !op.after === !op.before) { errors.push(fail(index, name, 'after(그 문단 뒤) 또는 before(그 문단 앞) 가운데 하나가 필요합니다')); continue; }
      // 표 칸 안 문단 지우기(2026-11-19 §17): 한 칸의 문단들(떨어져 있어도 된다) → 그 칸의 문단 구조 바꾸기(cellPlans — 표 고치기 제안)
      // [hwpx-cowork] 2026-12-02 v3: 칸 안 문단 옮기기(같은 칸 안)도, 칸 문단 지우기는 개체가 든 문단도(본문 문단 지우기와 같게)
      const inner = nestedSpan(op.at);
      if (inner) {
        if (inner.error) { errors.push(fail(index, name, inner.error)); continue; }
        const hits = inner.refs.map((x) => cellOfRef(x));
        const lost = inner.refs.find((x, i) => !hits[i]);
        if (lost) { errors.push(fail(index, name, `${lost} 은(는) 표 칸 문단이 아닙니다 — 표 칸 안 문단만 이렇게 ${move ? '옮길' : '지울'} 수 있습니다(글상자·캡션 안 문단은 replace 로 글을 고친다)`)); continue; }
        if (hits.some((h) => h.c !== hits[0].c)) {
          // [hwpx-cowork] 2026-12-11 오류 자리: 어느 칸들이 섞였는지(칸마다 든 주소)
          const byCell = new Map(); inner.refs.forEach((x, i) => { const key = `표 ${hits[i].t.key} 의 ${cellName(hits[i].c)}`; if (!byCell.has(key)) byCell.set(key, []); byCell.get(key).push(x); });
          errors.push(fail(index, name, `여러 칸의 문단이 섞였습니다 — ${someOf([...byCell].map(([k, l]) => `${k}: ${someOf(l, 3)}`), 4)} — 칸마다 op 를 나누세요`)); continue;
        }
        let ks = [...new Set(hits.map((h) => h.k))].sort((a, b) => a - b);
        if (!move) {
          const kept = ks.map((k) => [hits[0].c.refs[k], keptRefs.get(hits[0].c.refs[k])]).filter(([, j]) => j != null && j !== index);
          if (kept.length) { keepNote(index, name, kept); const out = new Set(kept.map(([r]) => r)); ks = ks.filter((k) => !out.has(hits[0].c.refs[k])); if (!ks.length) continue; }
        }
        if (move) {
          const dest = String(op.after ?? op.before);
          const to = cellOfRef(dest);
          if (!to || to.c !== hits[0].c) { errors.push(fail(index, name, `칸 문단은 같은 칸 안으로만 옮깁니다(${dest} 는 ${to ? '다른 칸' : '그 칸'}의 문단이 아닙니다) — 다른 칸·본문으로 옮기려면 그 자리에 insert 하고 원래 문단을 delete_paragraphs 하세요`)); continue; }
          const bad = planMove(hits[0], index, ks, to.k, !!op.before, op.reason);
          if (bad) errors.push(fail(index, name, bad));
          continue;
        }
        const bad = planDelete(hits[0], index, ks, op.reason, { objects: true });
        if (bad) errors.push(fail(index, name, bad));
        continue;
      }
      const span = paragraphSpan(op.at);
      if (span.error) { errors.push(fail(index, name, span.error)); continue; }
      if (!move) {
        // [hwpx-cowork] 2026-12-13 범위가 구역 첫 문단(p0 — 구역 정의를 품어 통째로 지울 수 없다)에서 시작하면 p0 은 남기고 나머지를 지운다. p0 에 글만 있으면 글을 비우는
        // 바꿈을 함께 낸다(개체가 있으면 예전처럼 오류). 실험 e4-cc: 뼈대의 빈 첫 문단(구역 정의만 든 문단)부터 고른 범위 s0/p0..p2 가 FIRST_PARAGRAPH 로 거절됐다
        const first = /^s(\d+)\/p0$/.exec(span.from);
        if (first) {
          const p0 = span.from; let txt = null; let objs = true;
          try { txt = doc.text(p0, 'final'); objs = tablesOf().some((t) => t.ref === p0) || !!(typeof doc.ownObjects === 'function' && doc.ownObjects(p0).length); } catch { txt = null; }
          if (txt != null && !objs) {
            if (txt !== '') proposals().push({ index, input: { type: 'replace', ref: p0, find: txt, occurrence: 1, replace: '', reason: op.reason } });
            notes.push({ op: index, note: `ops[${index}] ${name}: ${p0} 은 구역 첫 문단(구역 정의)이라 문단은 남기고 ${txt !== '' ? '글을 비웠다' : '(빈 문단이라 그대로 두었다)'} — 지운 것은 ${span.to === p0 ? '없다' : `s${first[1]}/p1~${span.to}`}` });
            if (span.to === p0) continue;
            span.from = `s${first[1]}/p1`;
          }
        }
        // 범위 안에서 같은 호출이 고치거나 옮기는 문단을 빼고, 남은 이어진 덩이마다 지우기 제안 하나(덩이가 둘 이상이면 같은 op 번호로 여럿)
        const a = /^s(\d+)\/p(\d+)$/.exec(span.from); const b = /^s(\d+)\/p(\d+)$/.exec(span.to);
        const kept = []; const runs = []; let run = null;
        if (a && b) for (let k = Number(a[2]); k <= Number(b[2]); k++) {
          const r = `s${a[1]}/p${k}`; const j = keptRefs.get(r);
          if (j != null && j !== index) { kept.push([r, j]); run = null; continue; }
          if (!run) { run = { from: r, to: r }; runs.push(run); } else run.to = r;
        }
        if (kept.length) {
          keepNote(index, name, kept);
          for (const rn of runs) {
            let pl; try { pl = planParagraphs(doc, { ref: rn.from, toRef: rn.to }, { move: false }); } catch (e) { errors.push(fail(index, name, e.message)); continue; }
            proposals().push({ index, input: { type: 'para_delete', ref: rn.from, toRef: rn.to, reason: op.reason } });
            previews.push({ op: index, preview: paragraphsPreview(doc, pl, { move: false }) });
          }
          continue;
        }
      }
      let plan; try { plan = planParagraphs(doc, { ref: span.from, toRef: span.to, afterRef: op.after, beforeRef: op.before }, { move }); } catch (e) { errors.push(fail(index, name, e.message)); continue; }
      proposals().push({ index, input: { type: move ? 'para_move' : 'para_delete', ref: span.from, toRef: span.to, ...(move ? (op.before ? { beforeRef: op.before } : { afterRef: op.after }) : {}), reason: op.reason } });
      previews.push({ op: index, preview: paragraphsPreview(doc, plan, { move }) });
      // 지운(옮긴) 자리 앞뒤가 모두 빈 줄이면 빈 줄 둘이 이어진다(2026-11-17 작업 Q — REPORT-G3.md 문제 3: Z01 은 「표 → 빈 줄 → 그림 → 빈 줄」에서 그림 문단만 지워
      // 빈 줄 둘이 연달아 남았다. dry_run preview 에 「(빈 줄) 다음에 (빈 줄)」이 보였지만 모델이 놓쳤다). 알리기만 하고 더 지우지는 않는다 —
      // 뒤 빈 줄을 범위에 넣으라고 권한다(앞 빈 줄은 그 앞 표·그림 뒤의 빈 줄일 수 있다 — 표준서식은 표·그림 뒤에 빈 줄 하나를 둔다)
      const blank = (i) => i >= 0 && i < doc.sections[plan.sec].bodyParas.length && paragraphLabel(doc, `s${plan.sec}/p${i}`) === '(빈 줄)';
      if (blank(plan.from - 1) && blank(plan.to + 1)) notes.push({ op: index, note: `ops[${index}] ${name}: ${move ? '옮긴 원래 자리' : '지운 자리'} 앞뒤(s${plan.sec}/p${plan.from - 1}·p${plan.to + 1})가 모두 빈 줄이라 빈 줄 둘이 이어진다 — 하나만 남기려면 뒤 빈 줄 s${plan.sec}/p${plan.to + 1} 을 범위에 넣는다` });
    } else if (name === 'fill') {
      // 이름만 준 누름틀은 이름이 같은 칸 모두로 나뉜다(한/글 PutFieldText — engine/fields.js). 여기서 미리 나눠 저장 결과와 op 번호를 1:1 로 맞춘다 —
      // 저장 단계(proposeMany)가 나누면 결과가 입력보다 많아져 영수증을 만들다 예외가 났다(2026-11-16 밤 실험: 제안은 저장됐는데 오류 응답이 가고 done 이 처리되지 않음)
      for (const f of op.fields) for (const it of expandFieldFill(doc, { type: 'replace', fieldFill: { name: f.name, occurrence: f.occurrence ?? null }, replace: f.value, reason: f.reason ?? op.reason })) proposals().push({ index, input: it });
    } else if (name === 'toc') {
      if (op.heading && op.lists?.length && !op.lists.includes('title')) notes.push({ op: index, note: `ops[${index}] toc: heading 은 제목 차례의 첫 줄 글이다 — 이 차례(${op.lists.join('·')})에는 쓰지 않았다` });
      // [hwpx-cowork] 2026-12-21 replace = 새 차례로 바꿀 문단(직접 쓴 목차): 차례는 그 앞 문단 뒤에 만들고(after 를 주지 않았으면) 범위는 차례 뒤에 지운다(afterToc — server/memotext.js applyRank)
      let repl = null;
      if (op.replace) {
        const span = paragraphSpan(op.replace);
        if (span.error) { errors.push(fail(index, name, `replace: ${span.error}`)); continue; }
        let pl; try { pl = planParagraphs(doc, { ref: span.from, toRef: span.to }, { move: false }); } catch (e) { errors.push(fail(index, name, `replace: ${e.message}`)); continue; }
        const head = /^s(\d+)\/p(\d+)$/.exec(span.from);
        if (!op.after && head && Number(head[2]) === 0) { errors.push(fail(index, name, `replace 가 구역 첫 문단(${span.from})부터라 차례를 넣을 앞 문단이 없습니다 — after 를 주세요`)); continue; }
        if (!op.at && tocRegions(doc).length) { errors.push(fail(index, name, '문서에 이미 차례 필드가 있어 replace(새 차례로 바꾸기)를 쓰지 않습니다 — 있는 차례는 {op:\'toc\', at} 로 새로 고친다')); continue; }
        repl = { from: span.from, to: span.to, after: op.after || `s${head[1]}/p${Number(head[2]) - 1}`, count: pl.count };
      }
      proposals().push({ index, input: { type: 'toc', toc: { at: op.at, ...(op.apply_styles || op.styles ? { styles: op.styles || true } : {}), ...(op.one_line ? { oneLine: true } : {}), ...(op.create_if_missing ? { createIfMissing: true } : {}),
        ...(op.after || repl ? { afterRef: op.after || repl.after } : {}), ...(repl ? { createIfMissing: true, replaceFirst: repl.from } : {}), ...(op.collect_styles ? { collectStyles: op.collect_styles } : {}), ...(op.heading ? { heading: op.heading } : {}), ...(op.lists ? { lists: op.lists } : {}),
        // [hwpx-cowork] 2026-12-21 같은 호출의 styles(define·import)가 들일 이름 — 차례는 맨 뒤에 반영되므로 그때는 있다(운영 실측: 같은 호출에서 정의한 제목 스타일로
        // 차례를 내자 NO_STYLE 로 거절돼 AI 가 숨은 제목 문단을 따로 만들었다 — 문서 mxwlurr266af15)
        ...(coming.length ? { comingStyles: coming.map((x) => x.name) } : {}) }, reason: op.reason, ...(op.apply_now ? { applyNow: true } : {}) } });
      if (repl) {
        proposals().push({ index, input: { type: 'para_delete', ref: repl.from, toRef: repl.to, afterToc: true, reason: op.reason } });
        notes.push({ op: index, note: `ops[${index}] toc: ${repl.from}${repl.to !== repl.from ? `~${repl.to}` : ''}(문단 ${repl.count}개)를 새 차례로 바꾼다 — 차례를 ${repl.after} 뒤에 만들고 그 문단들은 차례를 반영한 뒤에 지운다` });
      }
    } else if (name === 'alternatives') {
      // 칸 주소면 find 가 든 칸 문단(위 refForFind — 2026-11-19 §17)
      const at = refForFind(op.at, index, name, op.find, op.occurrence); if (!at) continue;
      steps.push({ kind: 'alternatives', index, input: { ref: at.ref, find: op.find, occurrence: at.occurrence, options: op.options } });
    } else if (name === 'memo') {
      if (op.reply_to) { steps.push({ kind: 'reply', index, input: { memoId: op.reply_to, text: op.text } }); continue; }
      if (op.at == null) { errors.push(fail(index, name, 'at(문단 주소) 또는 reply_to(메모 id)가 필요합니다')); continue; }
      const at = refForFind(op.at, index, name, op.find, op.occurrence); if (!at) continue;
      steps.push({ kind: 'memo', index, input: { ref: at.ref, find: op.find, occurrence: at.occurrence, text: op.text } });
    } else if (name === 'chart') {
      // [hwpx-cowork] 2026-12-02 v3: 칸 문단 뒤 = 그 칸 안에 차트(본문과 같은 op — 칸 고치기 제안으로, 폭은 칸 안쪽 폭 안)
      const inCellC = op.after ? cellOfRef(String(op.after)) : null;
      if (inCellC) {
        const nt = op.notes ? notesText(op.notes) : null;
        if (nt?.error) { errors.push(fail(index, name, nt.error)); continue; }
        const chart = { spec: op.chart || {}, ...(op.source_table ? { sourceTable: op.source_table } : {}), ...(op.caption ? { caption: op.caption } : {}),
          ...(op.width_mm != null ? { widthMm: op.width_mm } : {}), ...(op.height_mm != null ? { heightMm: op.height_mm } : {}) };
        const bad = planObject(inCellC, index, { chart, ...(nt ? { notes: nt } : {}) }, op.reason);
        if (bad) { errors.push(fail(index, name, bad)); continue; }
        notes.push({ op: index, note: `ops[${index}] chart: 표 ${inCellC.t.key} 의 ${cellName(inCellC.c)} 안에 넣는다(글자처럼 취급, 폭은 칸 안쪽 폭 안 — 표 고치기 제안이라 변경 추적 없이)` });
        continue;
      }
      if (cellAfter(op.after, index, name, '차트')) continue;
      steps.push({ kind: 'chart', index, input: { afterRef: bodyOf(op.after), chart: op.chart, sourceTable: op.source_table, widthMm: op.width_mm, heightMm: op.height_mm, ...(op.caption ? { caption: op.caption } : {}), ...(op.notes ? { notes: op.notes } : {}), reason: op.reason } });
    } else if (name === 'figure') {
      if (!op.after && !op.replace) { errors.push(fail(index, name, 'after(넣을 자리) 또는 replace(바꿀 그림 주소)가 필요합니다')); continue; }
      if (op.replace && op.notes) { errors.push(fail(index, name, '그림 바꾸기(replace)에는 notes 를 줄 수 없습니다(그림 문단의 글은 그대로 둔다)')); continue; }
      // [hwpx-cowork] 2026-12-02 v3: 칸 문단 뒤 = 그 칸 안에 그림(사용자 지시 — 표 안 편집 = 본문 편집). svg 는 저장할 때 서버가 PNG 첨부로 그린다(server/mcp2/service.js)
      const inCellF = op.after && !op.replace ? cellOfRef(String(op.after)) : null;
      // [hwpx-cowork] 2026-12-04 그림 정렬을 무시하지 않고 실제로 정렬할 수 있는 본문 넣기에서만 받는다.
      if (op.align && (op.replace || inCellF)) { errors.push(fail(index, name, 'align은 본문 그림을 넣을 때 지정하세요')); continue; }
      // [hwpx-cowork] 2026-12-03 skill 묶음 그림(image — 로고 등): attachment_id = .skill 첨부. 본문 문단 뒤에만, svg 와 함께 쓰지 않는다
      if (op.image != null) {
        if (op.svg != null || op.attachment_id == null || op.replace) { errors.push(fail(index, name, "skill 그림은 {op:'figure', after, attachment_id:<.skill 첨부>, image:'이름', width_mm?} 로 줍니다(svg·replace 와 함께 쓰지 않는다)")); continue; }
        if (inCellF) { errors.push(fail(index, name, 'skill 그림(image)은 본문 문단 뒤에만 넣습니다(칸 안은 아직)')); continue; }
      }
      if (inCellF) {
        if ((op.svg == null) === (op.attachment_id == null)) { errors.push(fail(index, name, '칸 안 그림은 svg 또는 attachment_id 가운데 하나로 줍니다')); continue; }
        const nt = op.notes ? notesText(op.notes) : null;
        if (nt?.error) { errors.push(fail(index, name, nt.error)); continue; }
        const figure = { ...(op.svg != null ? { svg: op.svg } : { aid: String(op.attachment_id) }), ...(op.caption ? { caption: op.caption } : {}), ...(op.width_mm != null ? { widthMm: op.width_mm } : {}) };
        const bad = planObject(inCellF, index, { figure, ...(nt ? { notes: nt } : {}) }, op.reason);
        if (bad) { errors.push(fail(index, name, bad)); continue; }
        notes.push({ op: index, note: `ops[${index}] figure: 표 ${inCellF.t.key} 의 ${cellName(inCellF.c)} 안에 넣는다(글자처럼 취급·가운데, 폭은 칸 안쪽 폭 안${emptyCellPara(inCellF) ? ', 빈 문단 자리에' : ''} — 표 고치기 제안이라 변경 추적 없이)` });
        continue;
      }
      if (op.after && cellAfter(op.after, index, name, '그림')) continue;
      steps.push({ kind: 'figure', index, input: { afterRef: op.after ? bodyOf(op.after) : undefined, replaceRef: op.replace, caption: op.caption || '', svg: op.svg, aid: op.image != null ? undefined : op.attachment_id, widthMm: op.width_mm, ...(op.image != null ? { skillImage: { aid: String(op.attachment_id), name: op.image } } : {}), ...(op.align ? { align: op.align } : {}), ...(op.notes ? { notes: op.notes } : {}), ...(op._objectDefaults?.conv ? { conv: op._objectDefaults.conv } : {}), ...(op._objectDefaults?.blanks ? { blanks: op._objectDefaults.blanks } : {}), reason: op.reason } });   // 2026-12-10 §39.2 개체 관례(server/object-defaults.js)
    } else if (name === 'replace_all') {
      // 일괄 바꾸기(2026-11-17 §10.4 나-6) → 일치마다 바꿈 제안(같은 op 라 한 묶음·영수증 한 줄). 같은 문단 여럿은 occurrence(doc.find 의 셈) — [모두 반영]은 _orderedApplier 가 자리를 지킨다
      const r = findAll(doc, op);
      if (r.error) { errors.push(fail(index, name, r.error)); continue; }
      // all: 같은 호출의 replace 와 겹치는 일치를 접어 넣을 때 쓴다(아래 checkTextRanges — 2026-11-20 §19)
      for (const m of r.matches) proposals().push({ index, all: op, input: { type: 'replace', ref: m.ref, find: m.find, replace: op.with, occurrence: m.occurrence, reason: op.reason } });
      summaries.push({ op: index, replaced: r.matches.length, paragraphs: r.paragraphs, where: r.where, not_searched: FIND_ALL_SKIPS });
    } else if (name === 'withdraw') {
      // 거두기(2026-11-17 §10.4 나-4)는 한 단계로 모아 맨 앞에 둔다 — 고쳐 다시 낸 제안이 거둘 제안과 겹쳐(같은 개체 지우기 등) 막히지 않게.
      // 대상(같은 요청·같은 작성자·대기)은 meta 를 보는 agentEdit 가 검사한다(server/proposal-withdraw.js _withdrawTargets)
      if (!op.pids?.length === !op.all) { errors.push(fail(index, name, 'pids(거둘 제안 번호들) 또는 all:true 가운데 하나가 필요합니다')); continue; }
      if (!withdraw) { withdraw = { kind: 'withdraw', indexes: [], pids: [], all: false }; steps.unshift(withdraw); }
      withdraw.indexes.push(index); if (op.all) withdraw.all = true; else withdraw.pids.push(...op.pids);
    }
  }
  // 합친 개체 지우기를 objects_to_body 의 remove_rest 에 싣는다: 모델이 준 remove_rest(옮긴 문단 모두에 적용)는 그대로 두고, 합친 것은 문단(at)마다 —
  // 같은 종류끼리 모아 한 항목으로(항목마다 문단 1,000개까지 — 쪽 구성 op 꼴 server/page-layout-schema.js)
  for (const m of movers) {
    if (!m.rest.length) continue;
    const given = m.op.remove_rest;
    const own = given === true ? [{}] : Array.isArray(given) && given.length ? (typeof given[0] === 'string' ? [{ kinds: given }] : given) : [];
    const byKinds = new Map();
    for (const r of m.rest) { const key = r.kinds ? [...r.kinds].sort().join(',') : '*'; if (!byKinds.has(key)) byKinds.set(key, { kinds: r.kinds, at: new Set() }); for (const x of r.at) byKinds.get(key).at.add(x); }
    const folded = [];
    for (const { kinds, at } of byKinds.values()) { const list = [...at]; for (let i = 0; i < list.length; i += 1000) folded.push({ ...(kinds ? { kinds } : {}), at: list.slice(i, i + 1000) }); }
    m.op.remove_rest = [...own, ...folded];
  }
  // [hwpx-cowork] 구조 묶음 안의 차례(2026-11-18): styles → 여러 문단 서식(restyle) → 나머지(준 차례). 서식은 주소를 옮기지 않으니 주소를 옮기는 op(objects_to_body·구역 나누기)보다
  // 먼저 해야 읽은 주소 그대로 맞고, 스타일은 그것을 쓰는 서식보다 먼저 있어야 한다. 서식 값이 같은 restyle 은 합친다 — 한 문단에 서로 다른 서식이 겹치지 않으면 떨어져 있어도
  // (칸마다 낸 op 수천 개가 값 종류만큼의 op 로), 겹치면(표 전체 → 머리행처럼 뒤가 앞을 덮는 꼴) 잇닿은 것끼리만(차례를 지킨다)
  if (structure && structure.ops.some((op) => op.op === 'styles' || op.op === 'restyle')) {
    // 쪽 맞추기 조이기(restyle {tighten})는 서식 뒤(기준 = 그 서식이 정한 스타일 값), 주소를 옮기는 op 앞
    const rank = (op) => (op.op === 'styles' ? 0 : op.op === 'restyle' ? (op.tighten ? 1.5 : 1) : 2);
    const order = structure.ops.map((op, i) => ({ op, i })).sort((a, b) => rank(a.op) - rank(b.op) || a.i - b.i).map((x) => x.op);
    const restyles = order.filter((op) => op.op === 'restyle');
    const merged = [];
    let fixed = [];
    for (const op of restyles) {
      if (op.at.some(a => a?.style)) {
        merged.push(...mergeFixedFormats(doc, fixed), op);
        fixed = [];
      } else fixed.push(op);
    }
    merged.push(...mergeFixedFormats(doc, fixed));
    structure.ops = [...order.filter((op) => op.op === 'styles'), ...merged, ...order.filter((op) => rank(op) === 2)];
    structure.indexes = [...structure.indexes].sort((a, b) => a - b);
    if (structure.ops.length > 200) errors.push({ index: structure.indexes[0], error: `ops[${structure.indexes[0]}]: 서식 종류가 너무 많습니다(${structure.ops.length}가지 — 200가지까지). 같은 서식은 표·범위 대상으로 한 op 에 모아 주세요` });
  }
  // [hwpx-cowork] 칸마다 모은 문단 구조 바꾸기(위 cellPlans — 2026-11-19 §17) → 표마다 표 고치기 제안 하나(칸 2000개까지 — 넘으면 나눈다). 다른 제안들 뒤에 둔다:
  // [모두 반영]이 글 제안을 먼저 반영한 뒤 칸의 문단 구조를 바꾼다(어느 쪽이 먼저여도 서버가 칸 문단 주소를 옮겨 준다 — server/service.js _remapCellMoves).
  // 같은 표의 줄·칸을 바꾸는 표 고치기(table_edit)가 같은 호출에 있으면 그것은 이 제안보다도 뒤로 간다(아래 cellTextBeforeGridEdits — 2026-12-01:
  // 칸 자리(줄, 칸)는 읽은 주소라 줄·칸이 먼저 바뀌면 어긋난다).
  // 꼴·대상이 틀린 것(표·그림이 든 문단을 지우려 함 등)은 저장 전 검사(사본에서 제안 만들어 보기)가 그 op 번호로 알린다
  if (cellPlans.size && !errors.length) {
    const byTable = new Map();
    for (const plan of cellPlans.values()) { if (!byTable.has(plan.t.key)) byTable.set(plan.t.key, []); byTable.get(plan.t.key).push(plan); }
    const items = [];
    for (const [key, plans] of byTable) {
      for (let i = 0; i < plans.length; i += 2000) {
        const chunk = plans.slice(i, i + 2000);
        const indexes = [...new Set(chunk.flatMap((p) => p.indexes))].sort((a, b) => a - b);
        const cells = chunk.map((p) => {
          // 칸의 문단을 모두 지웠으면 빈 문단 하나를 남긴다(칸에는 문단이 하나는 있어야 한다)
          const list = p.list.length ? p.list : [{ text: '', near: 0 }];
          // 칸 문단 항목(engine/table-edit.js rebuildCell — 2026-12-02 그림·차트·서식 글·단위 줄·주석): 계획용 표지(after·replaced)만 뗀다
          return { op: 'cell_paragraphs', row: p.c.row, col: p.c.col, count: p.c.refs.length,
            paragraphs: list.map((e) => {
              if (e.keep != null) return { keep: e.keep };
              const { after, replaced, near, tail, ...rest } = e;
              const out = { ...rest, ...(near != null ? { near } : {}) };
              if (tail?.item) (tail.item.tails ||= []).push(out);   // [hwpx-cowork] 2026-12-21 칸 일부 바꿈이 옮긴 글(위 tail) — checkTextRanges 가 이 항목의 글도 고친다
              return out;
            }),
            ...(p.objects ? { objects: true } : {}) };
        });
        items.push({ index: indexes[0], indexes, input: { type: 'table_edit', tableEdit: { table: key, ops: cells }, reason: chunk.map((p) => p.reason).find(Boolean) } });
        notes.push({ op: indexes[0], note: `ops[${indexes.join(', ')}]: 표 ${key} 의 칸 문단 수를 바꾸는 것(${chunk.map((p) => `${cellName(p.c)} 문단 ${p.c.refs.length} → ${Math.max(1, p.list.length)}개`).join(' · ')})은 표 고치기 제안 하나로 냈습니다(영수증의 op ${indexes[0]}) — 변경 추적 없이 바로 고칩니다` });
      }
    }
    steps.push({ kind: 'proposals', items });
  }
  // textRanges: v3(실험 연결)에서만 — 2026-11-20 §19. v2 기본 연결의 계약은 그대로 둔다
  if (textRanges) checkTextRanges(doc, steps, errors, notes, summaries);
  textBeforeMoves(doc, steps, notes);
  cellTextBeforeGridEdits(steps, notes);
  // [hwpx-cowork] 2026-12-22 늦은 스타일을 쓰는 단계가 그 스타일을 더하는 구조 묶음(styles)보다 앞이면 스타일 정의를 그 앞으로 — [모두 반영]은 제안 번호 차례라 스타일이 먼저 있어야 한다.
  // 같은 묶음의 다른 구조 op(부호를 든 넣기·본보기 표·쪽 구성)는 낸 자리에 둔다(앞으로 옮기면 놓이는 차례가 바뀐다) — 스타일 정의만 떼어 앞 단계(lead) 하나로
  if (lateUsers.size && structure?.ops.some((op) => op.op === 'styles')) {
    const uses = (s) => (s.items ? s.items.some((x) => lateUsers.has(x.index)) : lateUsers.has(s.index));
    const own = steps.indexOf(structure); const first = steps.findIndex((s) => s !== structure && uses(s));
    if (first >= 0 && first < own) {
      const defs = structure.ops.filter((op) => op.op === 'styles');
      if (defs.length === structure.ops.length) { steps.splice(own, 1); steps.splice(first, 0, structure); }
      else {
        const at = new Set(stylesOps.map((x) => x.index));
        steps.splice(first, 0, { kind: 'structure', lead: true, indexes: structure.indexes.filter((i) => at.has(i)), ops: defs });
        structure.ops = structure.ops.filter((op) => op.op !== 'styles'); structure.indexes = structure.indexes.filter((i) => !at.has(i));
      }
    }
  }
  // [hwpx-cowork] 2026-12-22 직접 적은 쪽 설정은 그 구역을 세우는 넣기 뒤로 — 빈 문서에 처음 넣는 예시 범위·뼈대(new_section 이 아니어도)와 page_setup 넣기는 그 구역의 용지·머리말·쪽 번호를
  // 새로 세운다. 구조 묶음은 첫 구조 op 자리(대개 맨 앞 styles)에 놓여, 함께 낸 쪽 번호가 조용히 사라지고 머리말·꼬리말은 STALE 로 막혔다(12-22 재시험 04 — 12-14 뒤 운영 호출에서 문서 8개).
  // 머리말·꼬리말·쪽 번호·바탕쪽은 어디에 적었든 뒤로(AI 는 대개 넣기 앞에 적는다). 용지·구역은 쪽 설정을 갈아 끼우는 넣기(new_section·page_setup) 뒤에 적은 것만 — 앞에 적은 것은 예전처럼
  // 예시의 쪽 설정이 이기고(영역마다 여백이 다르다), 보통 첫 넣기는 적은 용지를 지킨다. follow = 앞 넣기가 구역 구성을 바꿔도 따라간다(server/service.js — 없으면 STALE), extra = 앞 묶음도 남아 있다(영수증)
  // 쓴 문서에 새 구역을 끼우는 넣기는 있던 구역을 바꾸지 않고 구역 번호를 민다 — 옮기지 않는다
  if (structure) {
    const blank = isBlankNewDocument(doc); const contents = steps.filter((st) => st.kind === 'solo_layout' && ['insert_document', 'skeleton'].includes(st.ops[0]?.op)); const firstIn = blank ? contents[0] : null;
    const sets = (st) => contents.includes(st) && st.ops.some((o) => o.page_setup === true || (blank && (o.new_section === true || st === firstIn)));
    const swaps = contents.some((st) => st.ops.some((o) => o.page_setup === true || (st === firstIn && o.new_section === true)));
    const last = steps.findLastIndex(sets); const own = steps.indexOf(structure);
    const LATE = new Set(['header', 'footer', 'page_number', 'master_page']);
    // [hwpx-cowork] 2026-12-25 조판 부호(code) op 가 섞여도 따라간다 — 부호 넣기·고치기는 구역 구성에 기대지 않는다(부호만 든 제안은 구역 구성이 바뀌어도 반영된다 — engine/page-layout.js localCodes).
    // 2차 운영 실험 E4 두 건: 표지 쪽 감추기(code page_hiding)를 머리말·쪽 번호 op 와 함께 넣기 뒤에 냈더니 이 묶음이 새 구역 넣기 뒤 STALE('구역 수 1 → 2')이라 부호를 첫 문단의 codes 로 옮겨 다시 냈다
    if (last >= 0 && own > last && structure.ops.every((op) => LATE.has(op.op) || ['paper', 'section', 'code'].includes(op.op))) structure.follow = true;   // 이미 넣기 뒤에 있다 — 따라가기만
    // [hwpx-cowork] 2026-12-25(3) 쓴 문서에 새 구역을 끼우는 넣기(new_section) 뒤에 낸 쪽 설정 묶음 — 그 op 가 모두 넣는 자리의 구역이나 그 앞 구역을 가리키면 따라간다. 새 구역은 넣는 자리 뒤에
    // 생기므로(engine/page-layout.js startPart — 넣은 첫 문단부터 새 구역) 그 구역들의 번호는 밀리지 않는다. 뒤 구역을 가리킨 op 는 번호가 밀려 엉뚱한 구역에 걸리므로 전처럼 STALE 로 멈춘다.
    // 검증 재현: 글이 있는 문서에 [부록을 새 구역으로 넣기, page_number {section:0}] 를 내면 쪽 번호 제안이 '구역 수 1 → 2' 로 막혔다 — 그 STALE 글은 'page_number 만 든 제안은 따라간다'고 알리고 있었다
    if (!structure.follow && !blank) {
      const secOf = (ref) => { const m = /^s(\d+)\//.exec(String(ref ?? '')); return m ? Number(m[1]) : -1; };
      // 넣는 자리가 그 구역의 마지막 문단일 때만(검증 지적 — 구역 가운데에 끼우면 그 구역의 뒤쪽 문단이 새 구역으로 넘어가 '구역 0 의 머리말'이 앞 조각에만 걸린다: 그 경우는 전처럼 멈춘다)
      const atEnd = (ref) => { const m = /^s(\d+)\/p(\d+)$/.exec(String(ref ?? '')); const sec = m ? doc.sections[Number(m[1])] : null; return !!sec && Number(m[2]) === sec.bodyParas.length - 1; };
      const news = contents.filter((st) => steps.indexOf(st) < own).flatMap((st) => st.ops.filter((o) => o.new_section === true).map((o) => (atEnd(o.after) ? secOf(o.after) : -1)));
      const upTo = news.length && news.every((n) => n >= 0) ? Math.min(...news) : -1;
      if (upTo >= 0 && structure.ops.every((op) => op.op === 'code' || ((LATE.has(op.op) || ['paper', 'section'].includes(op.op)) && Number(op.section ?? 0) <= upTo))) structure.follow = true;
    }
    if (last > own) {
      const lastAt = steps[last].index; const at = new Map(parsed.map((x) => [x.op, x.index]));
      const late = structure.ops.filter((op) => at.has(op) && (LATE.has(op.op) || (['paper', 'section'].includes(op.op) && swaps && at.get(op) > lastAt)));
      if (late.length) {
        const gone = new Set(late.map((op) => at.get(op))); structure.ops = structure.ops.filter((op) => !late.includes(op)); structure.indexes = structure.indexes.filter((i) => !gone.has(i));
        steps.splice(last + 1, 0, { kind: 'structure', follow: true, ...(structure.ops.length ? { extra: true } : {}), indexes: [...gone].sort((x, y) => x - y), ops: late }); if (!structure.ops.length) steps.splice(own, 1);
      }
    }
  }
  // [hwpx-cowork] 2026-12-19 L1 영역 표지의 쪽 설정 기본 — 빈 문서에서 이 호출의 첫 내용 op 가 문서 틀의 영역 표지(region — 예시 답변의 영역 첫 op)를 달고 있고 그 영역이
  // 예시 첫 문단(s0/p0 — 그 자리의 부호는 범위 넣기가 제자리로 옮긴다)에서 시작하지 않으면, 그 op 앞에 그 영역 시작에 유효한 쪽 설정을 세우는 제안(엔진 op page_default —
  // 용지·여백·바탕쪽·머리말·꼬리말·쪽 번호, 더하기만)을 낸다. 첫 영역을 건너뛰고 둘째 영역부터 쓴 문서(14: 둘째 영역이 글 넣기로 시작)에 쪽 번호·머리말이 서지 않던 것.
  // 반영할 때 문서가 이미 비어 있지 않으면 엔진이 건너뛴다. 표지를 빼거나 region.page_setup:false · 그 op 의 new_section·page_setup 이 있으면 내지 않는다
  const CONTENT_OPS = new Set(['insert', 'insert_document', 'skeleton', 'table', 'figure', 'chart', 'table_like', 'toc']);
  const firstContent = parsed.find((x) => CONTENT_OPS.has(x.name));
  const regionDefault = agencySkillOn() && firstContent?.region?.at && firstContent.region.at !== 's0/p0' && firstContent.region.attachment_id && firstContent.region.page_setup !== false
    && !firstContent.op.new_section && firstContent.op.page_setup == null && !(pending > 0) && isBlankNewDocument(doc)
    ? { index: firstContent.index, op: { op: 'page_default', section: 0, attachment_id: firstContent.region.attachment_id, resource: 'agency/example.hwpx', from: firstContent.region.at, region: firstContent.region.n } } : null;
  if (regionDefault) {
    const has = (st) => st.index === regionDefault.index || st.indexes?.includes(regionDefault.index) || st.items?.some((it) => it.index === regionDefault.index);
    const at = steps.findIndex(has);
    steps.splice(at < 0 ? steps.length : at, 0, { kind: 'solo_layout', index: regionDefault.index, ops: [regionDefault.op] });
  }
  if (lateStep?.ops.length) {
    const pairs = lateStep.ops.map((op, i) => ({ op, index: lateStep.indexes[i] }));
    const at = (x) => lateSplitAt(x.op) || [0, 0];
    const splits = pairs.filter((x) => x.op.op === 'split_section').sort((a, b) => (at(b)[0] - at(a)[0]) || (at(b)[1] - at(a)[1]));
    const rest = pairs.filter((x) => x.op.op !== 'split_section');
    lateStep.ops = [...splits, ...rest].map((x) => x.op); lateStep.order = [...splits, ...rest].map((x) => x.index); lateStep.indexes = [...lateStep.indexes].sort((a, b) => a - b);
    steps.push(lateStep);
    for (const x of splits) notes.push({ op: x.index, note: `ops[${x.index}] split_section: before_ref ${x.op.before_ref} 는 지금 문서에 없는 주소라 이 요청의 넣기를 모두 반영한 뒤의 문단으로 받았다 — 이 구역 나눔(과 뒤따르는 쪽 구성 op)은 제안 하나로, 앞 제안들이 반영된 뒤(차례 새로 고침보다는 먼저)에 반영된다([모두 반영]의 차례 그대로). 어느 문단 앞인지는 structure·saved 의 labels 에 그 문단의 글로 적힌다` });
  }
  markBundles(steps);
  return { steps, errors, notes, previews, summaries };
}

/**
 * [hwpx-cowork 2026-12-01] 표의 줄·칸을 바꾸는 표 고치기(table_edit 의 줄·칸 넣기·지우기, 칸 합치기·나누기)는 같은 호출에서 그 표 안의 글을 고치는 제안들 뒤에 제안한다.
 * 모델은 지침대로 한 호출의 op 를 모두 읽은 주소로 낸다. 그런데 [모두 반영]은 제안 번호 차례로 반영하고 번호는 여기 제안 입력 차례로 매겨지므로, 표의 줄·칸이
 * 먼저 바뀌면 그 표 칸 문단의 주소('s0/p3/n9')와 칸 자리(줄, 칸)가 밀려 뒤의 글 제안이 STALE 이 된다. 운영 실행 3건에서 이 때문에 모델 호출을 4번 더 썼다(다른 두 호출에도 거두고 다시 내기가 섞였다)
 * (artifacts/mcp-token-perf-20261201/REPORT.md — 한 건은 서버가 맨 뒤로 보낸 '칸 문단 수 바꾸기'(위 cellPlans)가, 두 건은 모델이 줄·칸 바꾸기를 먼저 적은 것이 걸렸다).
 * 글 제안(칸 문단의 바꿈·서식, 칸 문단 구조 바꾸기)은 줄·칸의 수를 바꾸지 않으므로 먼저 반영돼도 뒤의 줄·칸 바꾸기는 읽은 주소 그대로 맞는다.
 * 규칙: 줄·칸 바꾸기 제안 뒤에(제안 입력 차례) 같은 표 안 글 제안이 있으면, 그 표의 줄·칸 바꾸기들을 서로의 차례 그대로 그 가운데 마지막 것 바로 뒤로 옮긴다.
 *   표 문단을 통째로 지우거나 옮기는 제안(문단 지우기·옮기기, 개체 지우기), 그 표를 품은 바깥 표의 줄·칸 바꾸기를 만나면 거기서 멈춘다(그것과의 차례는 결과를 바꾼다).
 *   앞선 호출에서 이미 낸 줄·칸 바꾸기는 여기서 옮길 수 없다 — 반영 검사가 apply_failed 로 알리고 모델이 거두어 다시 낸다(server/mcp2/service.js).
 */
export const GRID_OPS = new Set(['insert_rows', 'delete_rows', 'insert_cols', 'delete_cols', 'merge', 'unmerge']);
function cellTextBeforeGridEdits(steps, notes) {
  const BODY = /^s(\d+)\/p(\d+)/;
  const hostOf = (key) => { const s = String(key ?? ''); const i = s.indexOf('#'); return i > 0 ? s.slice(0, i) : null; };
  const isGrid = (x) => x?.type === 'table_edit' && !x.applyNow && Array.isArray(x.tableEdit?.ops) && x.tableEdit.ops.some((o) => GRID_OPS.has(o?.op));
  const inside = (host, ref) => typeof ref === 'string' && ref.startsWith(`${host}/n`);
  // 그 표 안의 글을 고치는 제안: 칸 문단의 바꿈·서식, 칸 문단 구조 바꾸기(cell_paragraphs — 그 표나 그 표 칸 안의 표)
  const cellText = (host, x) => {
    if (!x || x.applyNow) return false;
    if (x.type === 'replace' || x.type === 'format') return inside(host, x.ref);
    if (x.type !== 'table_edit' || !Array.isArray(x.tableEdit?.ops) || !x.tableEdit.ops.length || !x.tableEdit.ops.every((o) => o?.op === 'cell_paragraphs')) return false;
    const h = hostOf(x.tableEdit.table);
    return h === host || inside(host, h);
  };
  // 표 문단을 통째로 없애거나 옮기는 제안, 그 표를 품은 바깥 표의 줄·칸 바꾸기 — 넘지 않는다
  const takesHost = (host, x) => {
    const m = BODY.exec(host); if (!m || !x) return false;
    if (x.type === 'para_delete' || x.type === 'para_move') {
      const a = BODY.exec(x.ref || ''); const b = BODY.exec(x.toRef || x.ref || '');
      return !!a && !!b && a[1] === m[1] && Number(a[2]) <= Number(m[2]) && Number(m[2]) <= Number(b[2]);
    }
    if (x.type === 'delete') return x.ref === m[0];
    if (isGrid(x)) { const h = hostOf(x.tableEdit.table); return !!h && h !== host && inside(h, host); }
    return false;
  };
  const flat = () => steps.flatMap((s) => (s.kind === 'proposals' ? s.items.map((item) => ({ s, item })) : []));
  const seen = new Set();
  for (;;) {
    const list = flat();
    const at = list.findIndex(({ item }) => isGrid(item.input) && !seen.has(item));
    if (at < 0) break;
    const host = hostOf(list[at].item.input.tableEdit.table);
    const grids = list.filter(({ item }) => isGrid(item.input) && hostOf(item.input.tableEdit.table) === host);
    for (const g of grids) seen.add(g.item);
    if (!host) continue;
    let last = -1; const hit = [];
    for (let k = at + 1; k < list.length; k++) {
      const x = list[k].item.input;
      if (takesHost(host, x)) break;
      if (cellText(host, x)) { last = k; if (!hit.includes(list[k].item.index)) hit.push(list[k].item.index); }
    }
    if (last < 0) continue;
    // op 하나의 제안 덩어리를 가르지 않는다
    while (last + 1 < list.length && list[last + 1].s === list[last].s && list[last + 1].item.index === list[last].item.index && !isGrid(list[last + 1].item.input)) last++;
    const anchor = list[last];
    const moving = grids.filter((g) => list.indexOf(g) < last).map((g) => g.item);
    if (!moving.length) continue;
    for (const item of moving) { const s = steps.find((st) => st.kind === 'proposals' && st.items.includes(item)); s.items.splice(s.items.indexOf(item), 1); }
    anchor.s.items.splice(anchor.s.items.indexOf(anchor.item) + 1, 0, ...moving);
    for (let i = steps.length - 1; i >= 0; i--) if (steps[i].kind === 'proposals' && !steps[i].items.length) steps.splice(i, 1);
    hit.sort((a, b) => a - b);
    for (const item of moving) notes.push({ op: item.index, note: `ops[${item.index}] table_edit: 줄·칸을 바꾸는 표 고치기는 같은 표의 글을 고치는 ops[${hit.join(', ')}] 뒤에 제안했습니다([모두 반영]이 칸 글을 먼저 고친 뒤 줄·칸을 바꾼다)` });
  }
}

/**
 * 표 칸 안 문단 지우기의 at(2026-11-19): 중첩 문단 주소 하나 's0/p3/n9' · 범위 's0/p3/n9..n12'('s0/p3/n9..s0/p3/n12') · 목록 → { refs } | { error } | null(본문 문단 꼴 — paragraphSpan 이 본다)
 */
function nestedSpan(at) {
  const ONE = /^(s\d+\/p\d+(?:\/n\d+)*)\/n(\d+)$/;
  if (Array.isArray(at)) {
    const list = at.map((x) => String(x).trim());
    if (!list.some((x) => ONE.test(x))) return null;
    // [hwpx-cowork] 2026-12-11 오류 자리: 섞인 두 쪽의 주소를 함께
    if (!list.every((x) => ONE.test(x))) return { error: `본문 문단과 표 칸 안 문단을 한 op 에 섞을 수 없습니다 — 본문 쪽: ${someOf(list.filter((x) => !ONE.test(x)), 4)} · 칸 안 쪽: ${someOf(list.filter((x) => ONE.test(x)), 4)} — op 를 나누세요` };
    return { refs: [...new Set(list)] };
  }
  const parts = String(at ?? '').trim().split('..').map((x) => x.trim());
  const a = ONE.exec(parts[0]);
  if (!a) return null;
  if (parts.length === 1) return { refs: [parts[0]] };
  const short = /^n(\d+)$/.exec(parts[1] || ''); const b = short ? [null, a[1], short[1]] : ONE.exec(parts[1] || '');
  if (parts.length > 2 || !b || b[1] !== a[1] || Number(b[2]) < Number(a[2])) return { error: `범위가 올바르지 않습니다: ${at} — 표 칸 안 문단은 's0/p3/n9..n12' 꼴(같은 칸 안, 앞에서 뒤로)` };
  if (Number(b[2]) - Number(a[2]) >= 500) return { error: `범위가 너무 넓습니다: ${at}(한 번에 문단 500개까지)` };
  const refs = []; for (let k = Number(a[2]); k <= Number(b[2]); k++) refs.push(`${a[1]}/n${k}`);
  return { refs };
}

// 스타일을 고르는 op의 앞뒤에서 각각 합친다. 앞 op가 다음 op의 사용 문단을 바꿀 수 있다.
function mergeFixedFormats(doc, group) {
  if (group.length < 2) return group;
  // [hwpx-cowork] 2026-12-25(6) keepLook(이름만 달기)도 열쇠에 — 같은 스타일의 보통 format 과 합쳐지면 먼저 온 쪽의 뜻으로 뭉쳐졌다(이름만 달라던 문단의 꼴까지 바뀌거나, 꼴을 입히라던 문단이 이름만 달렸다)
  const key = op => JSON.stringify([op.style ?? null, op.char ?? null, op.paragraph ?? null, op.tighten ?? null, op.keepLook ?? null]);
  const owner = new Map();
  let disjoint;
  try {
    disjoint = group.every(op => {
      const k = key(op);
      return restyleRefs(doc, op.at).every(ref => {
        if (owner.has(ref) && owner.get(ref) !== k) return false;
        owner.set(ref, k); return true;
      });
    });
  } catch (e) { if (!e?.code) throw e; disjoint = false; }
  const merged = [];
  for (const op of group) {
    const k = key(op);
    const fits = other => other && key(other) === k && other.at.length + op.at.length <= 5000;
    const into = disjoint ? merged.find(fits) : fits(merged.at(-1)) && merged.at(-1);
    if (into) into.at.push(...op.at);
    else merged.push({ ...op, at: [...op.at] });
  }
  return merged;
}

/**
 * 옮기기보다 범위 안 글 제안을 먼저(2026-11-17 L3 — 실제 Codex 실험 X07 은 한 edit 에 move_paragraphs 를 그 절 제목 번호 replace 보다 먼저 적었다,
 * artifacts/mcp-round3-20261117/codex/X07/edit-calls.json). [모두 반영]은 pid 차례로 반영하고 pid 는 여기 제안 입력 차례로 매겨진다(service.agentEdit·proposeMany).
 * 승인 방식 문서에서 옮기기가 먼저 반영되면 범위 안 글 제안은 사본(처리 전 '넣음') 안을 고치게 되어 승인 방식의 규칙(처리 안 된 변경 추적 안 글은 고치지 않는다)으로
 * OVERLAP 이 된다. 글 제안이 먼저면 옮기기는 지문 넘기기(server/paragraph-ops.js ①)로 STALE 이 되지 않아 세 문서 모드 모두 된다.
 * 규칙: 제안 입력에서 para_move 뒤에 그 범위 안 문단(중첩 주소 /nK 등은 그 본문 문단)을 가리키는 글 제안 — replace(fill·replace_all 의 몫 포함, 줄바꿈 없는 것)·format —
 *  이 있으면 para_move 를 그 가운데 마지막 것(그 op 의 제안 덩어리 끝) 바로 뒤로 옮긴다. 글 제안끼리의 차례·op 번호(영수증)는 그대로다.
 *  넘는 것은 문단 구조를 바꾸지 않는 replace·format 과 메모·답글 단계(저장은 어차피 맨 뒤 — agentEdit late)뿐이고, 다른 제안(넣기·표·문단 지우기·옮기기·줄바꿈 바꿈·
 *  개체 지우기·표 고치기·차례·'지금 적용')·여러 안·그림·차트 단계에서 멈춘다 — 그것과 옮기기의 차례는 결과를 바꾼다(범위 안 넣기·문단 가르기가 먼저면 범위가 갈라져
 *  옮기기가 STALE, 옮길 자리 뒤 넣기는 놓이는 차례가 바뀐다). 쪽 구성(structure)·거두기는 원래 맨 앞 단계라 상관없다.
 * 지우기(para_delete)는 옮기지 않는다: 범위 안 글 제안이 먼저면 고친 문단째 지우고(지문 넘기기), 지우기가 먼저면 그 제안이 lost 로 남을 뿐 문서 결과가 같다
 *  (tests/paragraph_delete_move.test.mjs '지우기 꼴' — 세 모드 × [모두 반영]·pid 차례·지우기 먼저 모두 같은 글). 영수증 notes 에 한 줄 남긴다.
 */
function textBeforeMoves(doc, steps, notes) {
  const HEAD = /^s(\d+)\/p(\d+)/;
  const hasBreak = (x) => /[\r\n]/.test(String(x.replace ?? '')) || (Array.isArray(x.runs) && x.runs.some((r) => /[\r\n]/.test(String(r?.text ?? ''))));
  const refOf = (x) => { if (x.ref) return x.ref; if (x.fieldFill) { try { return pickField(doc, x.fieldFill).ref; } catch { return null; } } return null; };
  // 넘을 수 있는 글 제안이면 그 본문 문단 { sec, body }, 아니면 null(여기서 멈춘다)
  const textAt = (x) => {
    if (x.applyNow || !(x.type === 'replace' || x.type === 'format') || (x.type === 'replace' && hasBreak(x))) return null;
    const m = HEAD.exec(refOf(x) || '');
    return m ? { sec: Number(m[1]), body: Number(m[2]) } : null;
  };
  const moves = steps.flatMap((s) => (s.kind === 'proposals' ? s.items.filter((it) => it.input.type === 'para_move' && !it.input.applyNow) : []));
  for (const mv of moves) {
    const a = HEAD.exec(mv.input.ref || ''); const b = HEAD.exec(mv.input.toRef || mv.input.ref || '');
    if (!a || !b) continue;
    const sec = Number(a[1]); const from = Number(a[2]); const to = Number(b[2]);
    const si = steps.findIndex((s) => s.kind === 'proposals' && s.items.includes(mv));
    const start = steps[si].items.indexOf(mv);
    let target = null; const hit = [];
    scan: for (let k = si; k < steps.length; k++) {
      const s = steps[k];
      if (s.kind === 'memo' || s.kind === 'reply') continue;
      if (s.kind !== 'proposals') break;
      for (let j = k === si ? start + 1 : 0; j < s.items.length; j++) {
        const t = textAt(s.items[j].input);
        if (!t) break scan;
        if (t.sec === sec && t.body >= from && t.body <= to) { target = { k, j }; if (!hit.includes(s.items[j].index)) hit.push(s.items[j].index); }
      }
    }
    if (!target) continue;
    const dest = steps[target.k].items;
    let j = target.j; while (j + 1 < dest.length && dest[j + 1].index === dest[j].index) j++;   // op 하나의 제안 덩어리를 가르지 않는다
    steps[si].items.splice(start, 1);
    if (target.k === si) j--;
    dest.splice(j + 1, 0, mv);
    if (!steps[si].items.length) steps.splice(si, 1);
    notes.push({ op: mv.index, note: `ops[${mv.index}] move_paragraphs 는 그 범위 안을 고치는 ops[${hit.join(', ')}] 뒤에 제안했습니다([모두 반영]이 글을 먼저 고친 뒤 옮긴다)` });
  }
}

/**
 * 묶음 달기(2026-11-17, docs/MCP_REDESIGN_2026-11-16.md §10.4 나-11): 5쪽 논문(edit 한 번, ops 8개)이 제안 54건 = 카드 54개가 됐다.
 * 제안은 지금처럼 하나씩 저장하고(반영·충돌·되돌리기 규칙 그대로) 한 덩어리에 같은 bundle 을 달아 화면·셈에서 항목 하나로 본다
 * (server/memotext.js requestItems · web/util.js requestProgress · docs/UI_TERMS.md §9).
 *  (a) 제안 여럿으로 풀린 op 하나(insert paragraphs·목록 at 의 format·이름으로 여러 칸을 채우는 fill·범위 delete_objects·replace_all 등) = 한 묶음
 *  (b) 같은 after 에 잇달아 넣는 넣기 op(insert·table·figure·chart — 반영하면 pid 차례로 이어 놓인다, server/service.js _insertAfterRef)는 op 가 달라도 한 묶음
 *  (c) 제안 하나뿐이면 묶음 없음. 여러 안(alternatives — gid)·메모·쪽 구성·'지금 적용' 차례는 묶지 않고 잇달음을 끊는다.
 *  (d) 한 호출 안의 같은 종류 제안(바꿈끼리·서식끼리·문단 지우기끼리·개체 지우기끼리)은 op 가 달라도 한 묶음(2026-11-17). 그림 바꾸기·표 고치기·차례·문단 옮기기는 (a) 만
 * op 갈래가 어떻게 풀리든(다른 작업이 고치는 중) 풀린 steps 만 보고 한 번 훑는다. 입력(input.bundle)에 싣고 _proposeCore 가 p.bundle 로 저장한다.
 */
export function newBundleId() {
  return `b${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}
const INSERT_TYPES = new Set(['insert', 'table']);
// (d) 의 종류(2026-11-17 — REPORT.md 문제 5: X06 '8쪽으로 줄이기'가 delete_paragraphs op 여럿 + replace 여럿으로 제안 24 = 카드 24)
const KIND_BUNDLE = new Set(['replace', 'format', 'para_delete', 'delete']);
function markBundles(steps) {
  // 단위 = op 하나가 낸 제안 입력들(같은 step 안에서 index 가 같은 잇닿은 항목). 끊는 step 은 null
  const units = [];
  for (const s of steps) {
    if (s.kind === 'proposals') {
      for (const it of s.items) {
        if (it.input.applyNow) { units.push(null); continue; }
        const last = units[units.length - 1];
        if (last && last.step === s && last.index === it.index) last.inputs.push(it.input);
        else units.push({ step: s, index: it.index, inputs: [it.input] });
      }
    } else if (s.kind === 'figure' || s.kind === 'chart') units.push({ step: s, index: s.index, inputs: [s.input] });
    else units.push(null);
  }
  // 넣기 단위의 자리: 모든 입력이 같은 자리 뒤에 새로 넣는 것일 때만(그림 바꾸기는 넣기가 아니다)
  const insertAt = (u) => {
    const at = u.inputs.map((x) => (u.step.kind === 'proposals' ? (INSERT_TYPES.has(x.type) ? x.afterRef : null) : x.replaceRef ? null : x.afterRef));
    return at.every((a) => a && a === at[0]) ? at[0] : null;
  };
  // (d) 같은 종류 묶음: 바꿈·서식·문단 지우기·개체 지우기는 이 호출 안의 같은 종류끼리 op 가 달라도(떨어져 있어도) 한 묶음 — 넣기 잇달음(b)과는 겹치지 않는다
  const byType = new Map();
  const typeOf = (u) => { if (u.step.kind !== 'proposals') return null; const t = u.inputs[0].type; return KIND_BUNDLE.has(t) && u.inputs.every((x) => x.type === t) ? t : null; };
  const groups = []; let chain = null;
  for (const u of units) {
    const at = u ? insertAt(u) : null;
    if (u && at && chain?.at === at) { chain.inputs.push(...u.inputs); continue; }
    const t = u && !at ? typeOf(u) : null;
    if (t) {
      if (byType.has(t)) byType.get(t).inputs.push(...u.inputs); else { const g = { at: null, inputs: [...u.inputs] }; byType.set(t, g); groups.push(g); }
      chain = null; continue;
    }
    chain = u ? { at, inputs: [...u.inputs] } : null;
    if (chain) groups.push(chain);
    if (chain && !at) chain = null;   // 넣기가 아닌 단위는 뒤와 잇지 않는다
  }
  for (const g of groups) {
    if (g.inputs.length < 2) continue;
    const id = newBundleId();
    for (const x of g.inputs) x.bundle = id;
  }
}

/**
 * 같은 호출의 바꿈 제안끼리 글 범위 검사(2026-11-20 — docs/MCP_REDESIGN_2026-11-16.md §19, 규칙 server/mcp2/apply-check.js).
 * 대기 제안은 문서를 바꾸지 않으므로 한 호출의 바꿈은 모두 읽은 글 기준이고, [모두 반영]은 그것을 차례로 반영하며 앞 제안과 범위가 겹치는 뒤 제안을 STALE 로 실패시킨다.
 * 11-20 실제 Codex 실행: 문단마다 고칠 곳을 긴 replace 하나로 묶고 replace_all('입학년도' → '입학 연도' 등)을 함께 냈는데, 그 일치가 replace 범위 안에 들어
 * 반영에서 실패할 제안이 생겼다. 사본 반영 흉내는 시간 한도로 멈춰 알리지 못했고, 모델이 dry_run 을 거듭하며 손으로 합쳤다(모델 호출 7번).
 *  ① replace_all 의 일치가 같은 호출 replace 가 고치는 범위 안 → 그 replace 의 with 에도 같은 바꿈을 넣고 일치는 따로 제안하지 않는다(notes·영수증 merged)
 *  ② 일치가 replace 범위 경계에 걸침 · replace 끼리 겹침 · replace_all 끼리 겹침 → 오류(아무것도 저장하지 않는다)
 * 찾지 못한 바꿈(범위 없음)은 여기서 보지 않는다 — 저장 전 검사(제안 만들어 보기)가 그 op 를 알린다.
 */
function checkTextRanges(doc, steps, errors, notes, summaries) {
  const reps = [];
  for (const s of steps) {
    if (s.kind !== 'proposals') continue;
    for (const x of s.items) {
      if (x.input?.type !== 'replace' || !x.input.ref) continue;
      const r = replaceRange(doc, x.input);
      if (r) reps.push({ x, s, ref: x.input.ref, start: r.start, end: r.end });
    }
  }
  if (reps.length < 2) return;
  const overlap = (a, b) => a.ref === b.ref && a.start < b.end && b.start < a.end;
  // ① 접어 넣기 — replace 하나에 같은 replace_all op 는 한 번만 적용한다(with 안의 같은 글을 모두 바꾼다)
  const hosts = reps.filter((e) => !e.x.all && e.end > e.start);
  const dropped = new Set(); const applied = new Set(); const merged = new Map();
  for (const m of reps) {
    if (!m.x.all) continue;
    const host = hosts.find((e) => overlap(e, m));
    if (!host) continue;
    if (m.start < host.start || m.end > host.end) continue;   // 경계에 걸침 → ②에서 오류
    if (host.x.input.runs != null) {
      errors.push({ index: m.x.index, error: `ops[${m.x.index}] replace_all: ${m.ref} 의 「${shortText(m.x.input.find)}」 는 같은 호출 ops[${host.x.index}] replace(runs — 글자 서식을 함께 주는 바꿈)가 고치는 글 안에 있습니다 — 그 replace 의 runs 글을 직접 고치고 replace_all 의 at 에서 그 문단을 빼세요` });
      dropped.add(m);
      continue;
    }
    const key = `${reps.indexOf(host)}:${m.x.index}`;
    if (!applied.has(key)) {
      applied.add(key); host.x.input.replace = foldReplaceAll(host.x.input.replace, m.x.all);
      // [hwpx-cowork] 2026-12-21 칸 일부 바꿈: 이 replace 가 문단 끝까지 걷어 새 칸 문단으로 옮긴 글(tails)에도 같은 바꿈을 넣는다(빼면 옮긴 글의 일치가 조용히 빠진다)
      for (const e of host.x.tails || []) if (typeof e.text === 'string') e.text = foldReplaceAll(e.text, m.x.all);
    }
    dropped.add(m);
    if (!merged.has(m.x.index)) merged.set(m.x.index, { n: 0, into: new Set() });
    const g = merged.get(m.x.index); g.n++; g.into.add(host.x.index);
  }
  if (dropped.size) { const gone = new Set([...dropped].map((d) => d.x)); for (const s of steps) if (s.kind === 'proposals') s.items = s.items.filter((x) => !gone.has(x)); }
  for (const [index, g] of merged) {
    const sum = summaries.find((x) => x.op === index); if (sum) sum.merged = g.n;
    notes.push({ op: index, note: `ops[${index}] replace_all: 일치 ${g.n}곳은 같은 호출 ops[${[...g.into].sort((a, b) => a - b).join(', ')}] replace 가 고치는 글 안이라 그 바꿀 글(with)에 같은 바꿈을 넣었습니다(따로 제안하지 않음 — 따로 내면 [모두 반영]에서 실패한다)` });
  }
  // ② 남은 겹침 — 반영 차례(= 만드는 차례 = items 차례)대로
  const rest = reps.filter((e) => !dropped.has(e));
  for (const { first, later } of rangeConflicts(rest)) {
    const a = first.x; const b = later.x;
    const where = `${later.ref} 의 「${shortText(b.input.find || a.input.find)}」`;
    let error;
    if (a.all && b.all) error = `ops[${a.index}]·ops[${b.index}] replace_all 의 일치가 ${later.ref} 에서 겹칩니다(「${shortText(a.input.find)}」·「${shortText(b.input.find)}」) — [모두 반영]에서 뒤 것이 실패합니다. 한쪽 find 를 바꾸거나 그 문단은 replace 하나로 고치세요`;
    else if (a.all || b.all) { const all = a.all ? a : b; const one = a.all ? b : a; error = `ops[${all.index}] replace_all 의 일치(${later.ref} 「${shortText(all.input.find)}」)가 ops[${one.index}] replace 가 고치는 글의 경계에 걸칩니다 — ops[${one.index}] 의 find 를 그 낱말까지 넓히거나 줄이세요`; }
    else if (a.index === b.index) error = `ops[${a.index}] replace: ${where} 가 같은 op 의 다른 바꿈과 겹칩니다`;
    else error = `ops[${a.index}]·ops[${b.index}] replace 가 ${where} 를 함께 고칩니다 — [모두 반영]에서 뒤 것이 실패합니다. 한 op 로 합치세요(한 문단의 떨어진 여러 곳은 겹치지 않는 replace 여러 개로 낼 수 있다)`;
    errors.push({ index: Math.max(a.index, b.index), error });
  }
}

// replace_all 이 찾지 않는 곳(영수증에 적는다): 바탕쪽 글은 문단 목록(engine HwpxDoc.paragraphs)에 없고, 메모 글은 의견이라 바꾸지 않는다
const FIND_ALL_SKIPS = '바탕쪽·메모';
const FIND_ALL_MAX = 1000;
const regexEscape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 문단 종류 이름(영수증의 어디서 바꿨는지) */
const whereOf = (p) => (!p.parent ? '본문' : p.where === '표' ? (p.cell ? '표 칸' : '표 캡션') : p.where === '그림' ? '그림 캡션' : p.where);

/**
 * replace_all 의 일치 찾기 → { matches: [{ ref, find(문서에 있는 그대로), occurrence(doc.find 의 셈 — 1부터, 겹치는 자리도 센다) }], paragraphs, where } | { error }.
 * 범위 안 모든 문단(본문·표 칸·캡션·글상자·머리말·꼬리말·각주·미주 — 최종본 보기, 지운 개체 안 문단 제외)을 훑는다. 한 문단 안 일치는 겹치지 않게 앞에서부터.
 */
function findAll(doc, op) {
  let pick = null;
  if (Array.isArray(op.at)) { const set = new Set(op.at); pick = (ref) => set.has((/^s\d+\/p\d+/.exec(ref) || [ref])[0]); }
  else {
    let rp; try { rp = rangePicker(op.at); } catch (e) { return { error: e.message }; }
    if (rp) pick = (ref) => { const m = /^s(\d+)\/p(\d+)/.exec(ref); return !!m && rp(Number(m[1]), Number(m[2])); };
  }
  if (!op.ignore_case && op.find === op.with) return { error: `find 와 with 가 같습니다(둘 다 ${quote(op.find)}) — 바뀌는 것이 없다` };
  const edge = op.word ? ['(?<![\\p{L}\\p{N}])', '(?![\\p{L}\\p{N}])'] : ['', ''];
  const re = new RegExp(`${edge[0]}${regexEscape(op.find)}${edge[1]}`, `gu${op.ignore_case ? 'i' : ''}`);
  const matches = []; const where = new Map(); let paragraphs = 0;
  for (const p of doc.paragraphs({ view: 'final', nested: true })) {
    if (p.hidden || (pick && !pick(p.ref)) || !p.text) continue;
    const t = p.text; let hit = 0;
    re.lastIndex = 0;
    for (let m = re.exec(t); m; m = re.exec(t)) {
      const s = m[0]; if (!s) { re.lastIndex++; continue; }
      if (op.ignore_case && s === op.with) continue;   // 이미 바꿀 글 그대로인 곳(대소문자만 다른 찾기)
      // doc.find(ref, s, n) 은 한 글자씩 옮기며 센다 — 이 자리까지의 같은 글 개수가 그 셈의 n
      let n = 0; for (let at = t.indexOf(s); at >= 0 && at <= m.index; at = t.indexOf(s, at + 1)) n++;
      matches.push({ ref: p.ref, find: s, occurrence: n }); hit++;
    }
    if (hit) { paragraphs++; const w = whereOf(p); where.set(w, (where.get(w) || 0) + hit); }
  }
  const scope = op.at == null || op.at === '*' ? '문서 전체' : Array.isArray(op.at) ? `문단 ${op.at.length}개` : op.at;
  if (!matches.length) return { error: `${quote(op.find)} 을 찾지 못했습니다 — 찾은 곳: ${scope}의 본문·표 칸·캡션·글상자·머리말·꼬리말·각주${op.word ? '(낱말 단위)' : ''}${op.ignore_case ? '(대소문자 무시)' : ''}, 찾지 않은 곳: ${FIND_ALL_SKIPS}. read(view='text', find) 로 글을 확인하세요` };
  if (matches.length > FIND_ALL_MAX) return { error: `일치가 ${matches.length}곳입니다 — 한 op 에 ${FIND_ALL_MAX}곳까지(at 범위를 나누세요)` };
  return { matches, paragraphs, where: [...where].map(([k, c]) => `${k} ${c}`).join('·') };
}

/**
 * 문단 지우기·옮기기의 at → { from, to }(본문 문단 주소) | { error }. 's1/p8' · 's1/p8..p13' · 's1/p8..s1/p13' · 이어진 본문 문단 목록(차례는 상관없음, 한 구역)
 */
function paragraphSpan(at) {
  const how = "'s1/p8' · 범위 's1/p8..p13' · 이어진 문단 목록 꼴";
  if (Array.isArray(at)) {
    const list = [...new Set(at)].map((r) => /^s(\d+)\/p(\d+)$/.exec(r)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2])]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (!list.length) return { error: `본문 문단 주소가 필요합니다(${how}) — 받은 목록: ${someOf(at.map((x) => shownValue(String(x), 30)), 4)}` };   // [hwpx-cowork] 2026-12-11 오류 자리
    if (list.some((x) => x[0] !== list[0][0])) return { error: `여러 구역에 걸친 목록입니다(구역 ${[...new Set(list.map((x) => `s${x[0]}`))].join(' · ')}) — 구역마다 op 를 나누세요` };
    if (list.some((x, k) => x[1] !== list[0][1] + k)) { const k = list.findIndex((x, i) => x[1] !== list[0][1] + i); return { error: `떨어진 문단이 섞인 목록입니다(s${list[k - 1][0]}/p${list[k - 1][1]} 다음이 s${list[k][0]}/p${list[k][1]}) — 이어진 문단끼리 op 를 나누세요` }; }
    return { from: `s${list[0][0]}/p${list[0][1]}`, to: `s${list[0][0]}/p${list[list.length - 1][1]}` };
  }
  const m = /^\s*s(\d+)\/p(\d+)\s*(?:\.\.\s*(?:s(\d+)\/)?p(\d+)\s*)?$/.exec(String(at ?? ''));
  if (!m) return { error: /^\s*s\d+\s*$/.test(String(at)) ? `구역 전체(${at})는 고를 수 없습니다(구역 첫 문단은 구역 정의라 지울 수 없다) — 's1/p1..p73' 처럼 범위로` : /\/[nd]\d|#/.test(String(at)) ? `본문 문단만 고를 수 있습니다(표 칸·글상자 안 문단은 replace 로): ${at}` : `범위가 올바르지 않습니다: ${at} — ${how}` };
  const sec = Number(m[1]);
  if (m[3] != null && Number(m[3]) !== sec) return { error: `범위가 구역을 넘습니다(${at}) — 구역마다 op 를 나누세요` };
  return { from: `s${sec}/p${m[2]}`, to: `s${sec}/p${m[4] ?? m[2]}` };
}

// ── 스타일 빌려쓰기(2026-12-04 사용자 원칙 — 기관 서식 skill) ──
// 기본은 역할 스타일 이름(style)으로 모양을 빌려 쓰는 것이고, 그 길로 이끄는 것은 skill 안내(server/agency-skill.js BORROW_LINE)다.
// 서버는 AI 가 적은 서식을 빼거나 바꾸지 않는다(2026-12-04 사용자 지시 '서버가 기계적으로 관여하면 안 된다' — 굵게·기울임·크기 변화 등은 AI 가 정한 대로 반영).
// 여기서는 style 위에 따로 적은 모양 항목의 수만 세어 영수증 notes 에 참고로 알린다 — AI 가 의도한 것인지 스스로 보게.
// 근거(운영 실측 artifacts/agency-skill-macro-20261203/private/compare-20261204): 동대문구 작성본은 insert 50문단 모두 style 위에 format 을 덧붙여 스타일 값을 덮었다.
const BORROW_KEEP_PARAGRAPH = new Set(['pageBreakBefore', 'oneLine']);   // 쪽 나누기·한 줄로 입력 = 문단 배치 동작(모양 값이 아니라 세지 않는다)
const presentKeys = (o) => Object.entries(o || {}).filter(([, v]) => v != null).map(([k]) => k);
/** style 위에 따로 적은 format → { dropped(모양 항목 수), format(배치 동작만 남긴 꼴 — 셈 확인용) }. 받은 format 은 고치지 않는다 */
export function borrowFormat(format) {
  if (!format || typeof format !== 'object') return { format, dropped: 0 };
  let dropped = 0; const out = {};
  for (const [k, v] of Object.entries(format)) {
    if (v == null) continue;
    if (k === 'char') { dropped += presentKeys(v).length; continue; }
    if (k === 'charPrId' || k === 'paraPrId') { dropped++; continue; }
    if (k === 'paragraph') {
      const keep = Object.fromEntries(Object.entries(v).filter(([pk, pv]) => pv != null && BORROW_KEEP_PARAGRAPH.has(pk)));
      dropped += presentKeys(v).length - Object.keys(keep).length;
      if (Object.keys(keep).length) out.paragraph = keep;
      continue;
    }
    out[k] = v;
  }
  return { format: Object.keys(out).length ? out : undefined, dropped };
}
const borrowNoteOne = (index, names, n, where = '') => ({ op: index, note: `ops[${index}] 참고(빌려쓰기): 역할 스타일 ${[...names].map((s) => `「${s}」`).join('·')} 위에 서식 ${n}개를 따로 적었습니다${where} — 적은 대로 반영합니다(스타일 값 그대로면 style 만으로 된다)` });
// [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 알림마다 센 값(묶어 한 줄로 낼 때 쓴다 — 영수증 JSON 에는 싣지 않는다)
const BORROW_COUNT = new WeakMap();
const borrowNote = (index, names, n, where = '') => { const o = borrowNoteOne(index, names, n, where); BORROW_COUNT.set(o, { index, names: [...names], n }); return o; };
/**
 * [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 빌려쓰기 알림이 넷 이상이면 한 줄로 묶는다. 문서 틀 예시 답변(frame)의 넣기는 예시 문단의 글자 모양 차이를
 * format 에 싣고 오므로 예시를 그대로 내도 넣기마다 한 줄씩 나왔다(행안부 틀 42개 중 30개). 셈·반영은 그대로이고 알림 글만 줄인다.
 */
export function groupBorrowNotes(notes, max = 3) {
  if (!Array.isArray(notes) || notes.length <= max) return notes;
  const info = notes.map((o) => BORROW_COUNT.get(o));
  if (info.some((x) => !x)) return notes;
  const ops = info.map((x) => `ops[${x.index}]`);
  const shown = ops.length > 8 ? `${ops.slice(0, 8).join('·')} 외 ${ops.length - 8}곳` : ops.join('·');
  const names = [...new Set(info.flatMap((x) => x.names))];
  const nameText = names.length > 6 ? `${names.slice(0, 6).map((s) => `「${s}」`).join('·')} 외 ${names.length - 6}개` : names.map((s) => `「${s}」`).join('·');
  const total = info.reduce((a, x) => a + x.n, 0);
  return [{ op: info[0].index, note: `${shown} 참고(빌려쓰기): 역할 스타일 ${nameText} 위에 서식 ${total}개를 따로 적었습니다(${info.length}곳) — 적은 대로 반영합니다(스타일 값 그대로면 style 만으로 된다). 문서 틀 예시 답변의 format 은 예시 문단에서 옮긴 값이다` }];
}
/**
 * 표 꼴(look JSON)의 칸 가운데 style 이 있고 hasStyle(style) 인 칸에 따로 적은 char·paragraph 모양 항목을 센다(꼴은 고치지 않는다). → { dropped, names }
 * hasStyle 이 거짓이면(문서에 아직 그 스타일이 없다) 세지 않는다 — 그 값이 칸 글 모양의 유일한 출처라서
 */
export function borrowLook(look, hasStyle = () => true) {
  let dropped = 0; const names = new Set();
  const cell = (c) => {
    if (!c || typeof c !== 'object' || typeof c.style !== 'string' || !c.style || !hasStyle(c.style)) return;
    const n = borrowFormat({ char: c.char, paragraph: c.paragraph }).dropped;
    if (n) { dropped += n; names.add(c.style); }
  };
  if (!look || typeof look !== 'object') return { dropped, names };
  for (const row of Array.isArray(look.cells) ? look.cells : []) for (const c of Array.isArray(row) ? row : []) cell(c);
  for (const r of [...(Array.isArray(look.header) ? look.header : []), look.body, look.total]) for (const c of Array.isArray(r?.cells) ? r.cells : []) cell(c);
  return { dropped, names };
}
/**
 * 꼴 검사를 지난 ops(parseOps 의 ok)에서 역할 스타일 style 위에 따로 적은 서식을 센다 — insert(본문·칸 안·부호를 든 새 문단)의 format,
 * 표 꼴 JSON(table.look·table.edits·table_edit·skeleton.edits 의 {op:'look', look:<꼴 JSON>})의 style 칸. 이름으로 준 표 꼴(묶음의 학습 꼴)은 세지 않는다.
 * ops 는 고치지 않는다. → { ok(받은 그대로), notes(영수증 참고) }
 */
export function borrowStyles(ok, { hasStyle = () => true } = {}) {
  const notes = [];
  const lookCount = (look, index, where) => {
    if (!look || typeof look !== 'object' || !look.kind) return;
    const r = borrowLook(look, hasStyle);
    if (r.dropped) notes.push(borrowNote(index, r.names, r.dropped, where));
  };
  const lookOps = (list, index, where) => { for (const o of Array.isArray(list) ? list : []) if (o?.op === 'look') lookCount(o.look, index, where); };
  for (const { index, name, op } of ok) {
    if (name === 'insert') {
      let n = 0; const names = new Set();
      for (const p of Array.isArray(op.paragraphs) ? op.paragraphs : []) {
        const style = p.style ?? op.style;
        if (style == null || !p.format) continue;
        // [hwpx-cowork] 2026-12-11 레인 W(실험 8 점검 B14): 빈 줄(글 없는 문단)의 글자 크기·줄 간격은 빈 줄 높이를 정하는 값이다 — 빌려쓰기 알림에 세지 않는다(빈 줄을 넣는 길은 자유)
        if ((p.text == null || p.text === '') && !(Array.isArray(p.runs) && p.runs.some((r) => r?.text))) continue;
        const d = borrowFormat(p.format).dropped;
        if (d) { n += d; names.add(style); }
      }
      if (n) notes.push(borrowNote(index, names, n));
    } else if (name === 'table') {
      lookCount(op.look, index, '(표 꼴 칸)');
      lookOps(op.edits, index, '(edits 의 표 꼴 칸)');
    } else if (name === 'table_edit') lookOps(op.ops, index, '(표 꼴 칸)');
    else if (name === 'skeleton' && Array.isArray(op.edits)) for (const e of op.edits) lookOps(e?.ops, index, '(뼈대 edits 의 표 꼴 칸)');
  }
  return { ok, notes };
}
