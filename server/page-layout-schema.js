import { z } from 'zod';
import { CharFormatSchema, ParagraphFormatSchema, RunsSchema, FormatSchemaV2 } from './format-schema.js';
import { CODE_KINDS, READ_ONLY_KINDS, NUM_TYPES, NUMBER_FORMATS, PAGE_NUMBER_POSITIONS, HIDE_ITEMS } from '../engine/codes.js';
import { styleParagraphFields } from '../engine/style-properties.js';
import { normalizeTableOps } from './table-schema.js';
const section = z.number().int().min(0);
const apply = z.enum(['BOTH', 'EVEN', 'ODD']);
const text = z.string().max(10000);
const style = z.string().max(100).optional().describe("문단 스타일 이름 또는 ID(read(view='styles')의 이름)");   // [hwpx-cowork] 2026-12-11 오류 자리: 옛 도구 이름 → v3 길
export const SectionOpSchema = z.object({ op: z.literal('section'), section, page_start: z.number().int().min(0).max(65535).optional(), starts_on: apply.optional(), hide_first_header: z.boolean().optional(), hide_first_footer: z.boolean().optional(), hide_first_master: z.boolean().optional(), hide_first_number: z.boolean().optional() }).strict();
const fit = z.boolean().optional().describe('기본 true = 쪽 설정이 바뀐 구역에서 본문 폭을 넘는 표·그림을 본문 폭으로 줄인다(표는 칸 너비 비율 그대로, 칸 글 장평도 같은 비율로 — 줄 바꿈 그대로, 그림은 비율 그대로). false = 그대로');   // [hwpx-cowork] 2026-12-10 engine/fit-body.js
const sourceSection = z.object({ attachment_id: z.string().min(1).max(64), resource: z.string().min(1).max(300).optional(), section }).strict();
export const SectionOpSchemaV3 = SectionOpSchema.extend({
  outline_from: sourceSection.optional()
    .describe('HWPX 첨부 또는 기관 서식 묶음의 예시 구역에서 개요 번호 정의를 가져온다. 안쪽 section은 원본, 바깥 section은 대상이다. 둘 다 0부터 센다.'),
  page_parts_from: sourceSection.extend({
    parts: z.array(z.enum(['header', 'footer', 'master_page'])).min(1).max(3).optional(),
    anchors: z.array(z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }).strict()).min(1).max(100).optional()
      .describe('머리말·꼬리말의 시작 문단을 원본 from에서 대상 to로 옮긴다. 구역 안 문단 번호는 0부터, 생략 시 같은 문단 번호를 쓴다.'),
  }).optional().describe('HWPX 첨부 또는 묶음의 예시 구역에서 머리말·꼬리말·바탕쪽을 옮긴다. parts 생략 시 세 종류 모두 대상 구역에서 교체한다. 안쪽 section은 원본, 바깥은 대상이다.'),
  // [hwpx-cowork] 2026-12-10 쪽 설정 한 번에(§39.1 — engine/page-layout.js sectionSetupFrom)
  fit,
  setup_from: sourceSection.optional().describe('예시 구역(HWP·HWPX 첨부 또는 묶음)의 용지·여백·쪽 번호 시작·머리말·꼬리말·바탕쪽·쪽 번호를 대상 구역에 한 번에 입힌다. 안쪽 section은 원본, 바깥은 대상이다.'),
});
// [hwpx-cowork] 2026-12-25 구역 나눔의 자리 — 문서에 있는 문단, 또는 이 요청이 넣는 문단(넣기를 모두 반영한 사본의 주소). 운영 실험 E4 여섯 건 가운데 다섯이 새로 쓴 부록 앞에서
// 나누려고 사본 주소를 냈다가 거절됐다(기관 서식 지침도 '그 구역에 들 내용을 넣은 뒤 split_section' 이라고 한다). 설명은 read(view='guide', id='page') 의 꼴에 그대로 실린다
export const SplitSectionOpSchema = z.object({ op: z.literal('split_section'), before_ref: z.string().regex(/^s\d+\/p[1-9]\d*$/)
  .describe("이 문단부터 새 구역(그 구역의 용지·머리말은 뒤 op 의 section 번호로). 문서에 있는 본문 문단 주소, 또는 이 요청이 새로 넣는 문단이면 그 넣기를 모두 반영한 사본의 주소(read(view='text'|'pages', dry_run_id) 가 보여 준 주소) — 그때는 앞 제안들이 반영된 뒤에 나뉜다") }).strict();
// late = 서버만 다는 표지(server/mcp2/ops.js prepareOps): before_ref 가 이 요청의 앞 제안들을 반영한 뒤의 주소다 — 제안이 기대는 상태(구역 구성·문단 수)를 그 시점의 것으로 적는다(engine/page-layout.js layoutOpsRefs)
// via = 그 문단의 닻(2026-12-25(3) — engine/page-layout.js anchorLateSplits): anchor = 그 문단 앞쪽에서 가장 가까운, 지금 문서에 이미 있는 문단 · skip = 닻에서 그 문단까지의 거리 · near = 그 사이 글의 지문.
// 닻은 대기 중에 보통 주소처럼 따라 옮겨지고(remapLayoutOps) 반영할 때 닻 + 거리로 그 문단을 다시 찾는다(resolveLateSplits) — 이것도 서버만 단다
const SplitSectionStoredSchema = SplitSectionOpSchema.extend({ late: z.literal(true).optional(), via: z.object({ anchor: z.string().regex(/^s\d+\/p\d+$/), skip: z.number().int().min(0).max(1000000), near: z.string().max(64) }).strict().optional() }).strict();
export const PageLayoutOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('paper'), section, fit, width_mm: z.number().min(40).max(1200).optional(), height_mm: z.number().min(40).max(1200).optional(), orientation: z.enum(['portrait', 'landscape']).optional(), margins: z.object(Object.fromEntries(['left', 'right', 'top', 'bottom', 'header', 'footer', 'gutter'].map(k => [k, z.number().min(0).max(300).optional()]))).strict().optional() }).strict(),
  SectionOpSchema,
  SplitSectionOpSchema,
  z.object({ op: z.literal('merge_section'), section }).strict().describe('이 구역 뒤의 구역을 합친다. 앞 구역의 쪽 설정을 사용하며 뒤 구역의 머리말·꼬리말·쪽 번호 정의를 제거한다'),
  z.object({ op: z.enum(['header', 'footer']), section, apply_to: apply.optional(), text: text.optional(), style, clear: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('page_number'), section, position: z.enum(['NONE', 'TOP_LEFT', 'TOP_CENTER', 'TOP_RIGHT', 'BOTTOM_LEFT', 'BOTTOM_CENTER', 'BOTTOM_RIGHT', 'OUTSIDE_TOP', 'OUTSIDE_BOTTOM', 'INSIDE_TOP', 'INSIDE_BOTTOM']).optional(), format: z.enum(['DIGIT', 'CIRCLED_DIGIT', 'ROMAN_CAPITAL', 'ROMAN_SMALL', 'LATIN_CAPITAL', 'LATIN_SMALL']).optional(), side_char: z.string().max(1).optional(), start: z.number().int().min(0).max(65535).optional(), clear: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('master_page'), section, apply_to: apply.optional(), text: text.optional(), style, attachment_id: z.string().optional().describe('배경 그림 첨부 aid. 용지 전체에 맞춘다'), clear: z.boolean().optional() }).strict(),
]);
// 개체 → 본문(2026-11-16, engine/flow.js): 쪽 좌표에 놓인 글상자·괘선을 진짜 문단·표로 옮긴다. 쪽 구성 제안과 같은 길(고치기 전 사본으로 되돌림)을 쓴다.
// 옛 MCP 도구(propose_page_layout)의 입력 스키마는 PageLayoutOpSchema 그대로다 — 이 op 는 새 연결(server/mcp2.js edit)과 REST 가 쓴다.
const marginMm = z.number().min(0).max(300).optional();
const REST_KINDS = ['table', 'figure', 'shape', 'chart'];   // 개체 지우기(delete_objects)의 종류와 같다
export const ObjectsToBodyOpSchema = z.object({
  op: z.literal('objects_to_body'),
  at: z.union([z.string().regex(/^(\*|s\d+|s\d+\/p\d+)$/), z.array(z.string().regex(/^s\d+\/p\d+$/)).min(1).max(1000)]).optional()
    .describe("대상: 생략·'*' = 문서 전체, 's3' = 구역, 's3/p0' 또는 그 목록 = 그 본문 문단의 개체"),
  join_pages: z.boolean().optional().describe("쪽마다 끊긴 같은 표(열 구조 같음)를 하나로 잇는다(기본 true — 되풀이된 머리행은 넣지 않고 버린 줄 '되풀이 머리행'으로 알린다). false = 쪽마다 따로 표"),
  keep_page_numbers: z.boolean().optional().describe('쪽 번호로 보이는 줄도 본문으로 옮긴다(기본 false — 버린다)'),
  drop: z.array(z.string().regex(/^s\d+\/p\d+:L\d+$/)).max(1000).optional().describe("옮기지 않고 버릴 줄(read view=layout 의 줄 번호 — 's0/p0:L3')"),
  header_rows: z.number().int().min(0).max(20).optional().describe('표 머리행 수(기본: 배경색이 칠해진 첫 줄들)'),
  wrap: z.enum(['auto', 'keep']).optional().describe('표 밖 줄: auto = 이어지는 줄을 한 문단으로, keep = 줄마다 문단'),
  margins: z.union([z.enum(['auto', 'keep']), z.object({ left: marginMm, right: marginMm, top: marginMm, bottom: marginMm, header: marginMm, footer: marginMm }).strict()]).optional()
    .describe('쪽 여백 mm: auto(기본) = 여백이 모두 0 인 구역만 조각 위치로 추정해 넣는다, keep = 그대로'),
  merge_sections: z.boolean().optional().describe('비게 된 구역 첫 문단을 지워 앞 구역에 합친다(기본 true — 용지가 같은 구역만)'),
  // 옮긴 글상자·선은 언제나 지운다. 이 옵션은 옮기지 못해 그 문단에 남는 개체까지 같은 제안 안에서 지울 때 — 같은 호출의 delete_objects 도 서버가 이 꼴로 합친다(server/mcp2/ops.js)
  remove_rest: z.union([z.boolean(), z.array(z.enum(REST_KINDS)).min(1).max(REST_KINDS.length),
    z.array(z.object({ kinds: z.array(z.enum(REST_KINDS)).min(1).max(REST_KINDS.length).optional(), at: z.array(z.string().regex(/^s\d+\/p\d+$/)).min(1).max(1000).optional() }).strict()).min(1).max(50)]).optional()
    .describe("옮긴 문단에 남는 개체(옮기지 못한 그림·표·차트·회전한 도형·안에 개체가 든 글상자)도 지운다: true = 모두, ['shape','figure','table','chart'] 가운데 = 그 종류만, [{kinds?, at?}] = 문단마다 따로(기본: 남긴다). 안에 든 글도 함께 지워지고 그 글자 수가 결과에 적힌다"),
  // 쪽 배경 그림(2026-11-17 — engine/flow.js pageBackgrounds: 옮길 글상자 밑에 깔린, 용지의 80% 넘게 덮는 종이·쪽 기준 그림). 글이 본문으로 내려오면 글 앞 그림은 글을 덮는다
  background: z.enum(['remove', 'behind']).optional()
    .describe("쪽 배경 그림(옮길 글상자 밑에 깔린 쪽 크기 그림): remove(기본) = 지운다(내용으로 보이는 그림은 지우지 않고 글 뒤로), behind = 모두 글 뒤로 보내 남긴다(그 구역은 앞 구역에 합치지 않아 원래 쪽마다 새 쪽에서 시작)"),
}).strict();
// 스타일 들여오기·정의와 여러 문단 서식(2026-11-18 — docs/MCP_REDESIGN_2026-11-16.md §15, engine/page-layout.js). 쪽 구성 제안과 같은 길(제안 하나·고치기 전 사본으로 되돌림)을 쓴다.
// 근거: 실제 Codex 실행이 '표준서식에 맞추기'를 칸마다 format op 3,141개로 냈다(스타일을 들여올 길·표 전체 대상이 없어서) — 한도·120초 시간 초과.
//  · styles: import 'standard' = 표준서식 스타일 세트(server/templates/blank.hwpx 의 '&본문 1.'·'&표내용__' …)에서 문서에 없는 이름만 들여온다, define = 새 스타일(기준 스타일 + 글자·문단 모양)
//  · restyle: 여러 문단(문단 전체)에 스타일·글자 모양·문단 모양을 한 번에. at 항목: 문단 주소 's0/p3'·'s0/p3/n2' · 범위 's0/p3..p9'(본문 문단만) · 구역 's1' · '*'(모든 본문 문단) ·
//    표 's0/p3#t0'(모든 칸) · { table, row_from?, row_to?, col_from?, col_to? }(칸 범위, 0부터). style 은 이름 — 같은 묶음의 styles 가 들여온·정의한 이름도 된다(차례대로 반영).
//    새 연결(server/mcp2/ops.js)이 format op 의 여러 문단 대상을 이 꼴로 푼다 — 모델에게 보이는 이름은 format 이다
const styleName = z.string().trim().min(1).max(160);
export const styleTarget = z.object({ style: styleName }).strict();
const styleFormat = { char: CharFormatSchema.optional(), paragraph: ParagraphFormatSchema.extend(styleParagraphFields).strict().optional() };
const tableTarget = z.object({ table: z.string().min(1).max(200), row_from: z.number().int().min(0).optional(), row_to: z.number().int().min(0).optional(), col_from: z.number().int().min(0).optional(), col_to: z.number().int().min(0).optional() }).strict();
const defineItem = z.object({ name: styleName, base: z.string().max(160).optional().describe('기준 스타일 이름(없으면 바탕글)'), type: z.enum(['PARA', 'CHAR']).optional(),
    ...styleFormat, applyToBase: z.boolean().optional() }).strict();
export const StylesOpSchema = z.object({
  op: z.literal('styles'),
  import: z.literal('standard').optional().describe("표준서식 스타일 세트를 문서에 들여온다(문서에 없는 이름만 — 있는 스타일은 그대로)"),
  define: z.array(defineItem).min(1).max(50).optional().describe('새 스타일. applyToBase:true면 base를 쓰는 문단 전체에 함께 적용'),
  update: z.array(z.object({ name: styleName, ...styleFormat }).strict()).min(1).max(50).optional().describe('기존 문단 스타일과 사용 문단 전체에서 지정한 속성만 수정'),
}).strict();
// [hwpx-cowork] 2026-12-03 기관 서식 skill(v3 실험): 들여오기 원본을 첨부 HWPX·skill 묶음 안 HWPX(resource)로도(copyStyleDefinitionsFromSync 그대로),
// apply_now = 스타일 정의만 바로 반영(다음 호출의 insert {style} 이 쓰게). v1·v2 의 꼴·안내 글(read view='guide' id='page')은 위 StylesOpSchema 그대로 —
// 꼴 검사(StructureOpSchema)는 이 v3 꼴로 하고 v1·v2 에서는 server/mcp2/ops.js parseOps 가 import 객체·apply_now 를 거절한다
export const StylesOpSchemaV3 = StylesOpSchema.extend({
  import: z.union([z.literal('standard'), z.object({ attachment_id: z.string().min(1).max(64).optional(), resource: z.string().min(1).max(300).optional(), only: z.array(z.string().trim().min(1).max(160)).min(1).max(60).optional(), replace: z.boolean().optional() }).strict()]).optional().describe("표준서식 스타일 세트 또는 {attachment_id, resource?, only?, replace?} 의 첨부(HWPX·HWP — 서버가 바꿔 읽는다)·skill 묶음 HWPX 의 스타일을 들여온다. only = 그 이름만. 같은 이름에 값이 다를 때: replace:true(skill 묶음의 기본) = 문서의 것은 「이름_이전」으로 이름을 바꿔 남기고 원본을 그 이름으로 들인다(옛 스타일을 쓰던 문단은 모양 그대로), replace:false(일반 첨부·다른 기관 서식이 지정된 문서의 기본) = 문서 것 그대로 두고 영수증에 다른 값"),
  apply_now: z.boolean().optional().describe('이 스타일 op 만 바로 반영한다(권한이 없으면 제안). 다음 호출의 insert 의 style 이 그 이름을 쓴다'),
  // [hwpx-cowork] 2026-12-10 예시 문단으로 짓기(engine/agency/style-define-from.js) — from 의 at 은 이 문서 또는 첨부(attachment_id)의 문단 주소
  // [hwpx-cowork] 2026-12-21 from 에 주소 글자만 주면 {at} 으로 받는다(모델이 흔히 내는 꼴 — 차례 안내의 예를 그렇게 읽은 일)
  define: z.array(defineItem.extend({ from: z.preprocess((v) => (typeof v === 'string' ? { at: v } : v), z.object({ at: z.string().regex(/^s\d+\/p\d+(?:\/[nd]\d+)*$/), attachment_id: z.string().min(1).max(64).optional(), resource: z.string().min(1).max(300).optional() }).strict()).optional()
    .describe('예시 문단(문단 모양·글자 모양·언어별 글꼴·탭·문단 머리 번호)으로 짓는다') }).strict()).min(1).max(50).optional().describe('새 스타일. applyToBase:true면 base를 쓰는 문단 전체에 함께 적용'),
}).strict();
export const RestyleOpSchema = z.object({
  op: z.literal('restyle'),
  at: z.array(z.union([z.string().min(1).max(200), tableTarget, styleTarget])).min(1).max(5000),
  style: styleName.optional(), char: CharFormatSchema.optional(), paragraph: ParagraphFormatSchema.extend({ tabs: styleParagraphFields.tabs, pageBreakBefore: z.boolean().optional() }).strict().optional(),   // [hwpx-cowork] 2026-12-10 문단 서식의 탭·쪽 나눔(본문 문단 — formatParagraphs) — server/format-schema.js ParagraphFormatSchemaV2 와 같은 칸(한쪽에만 더하면 범위 대상의 저장이 꼴 오류로 멈춘다)
  // [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기(v3 op tighten 의 안쪽 꼴 — engine/formatting.js tightenParagraphs): 문단마다 기준에서 허용 범위 안으로
  tighten: z.object({ line: z.number().min(1).max(500).optional(), lineDown: z.number().min(0).max(100).optional(), condense: z.number().int().min(90).max(100).optional() }).strict().optional(),
  keepLook: z.boolean().optional(),   // [hwpx-cowork] 2026-12-21 스타일 이름만(v3 format keep_look — engine/formatting.js formatParagraphs)
}).strict();
// 문서 끼워 넣기(MCP v3 실험 — 2026-11-20, docs/MCP_REDESIGN_2026-11-16.md §21): 이 문서의 빈 서식(download_attachment_file 'template')에 쓴 HWPX 를
// upload_result_file 로 올린 첨부(attachment_id)의 본문을 after 문단 뒤에 — 제안 하나(쪽 구성 제안과 같은 길: 사본으로 되돌림·주소 옮기기)
// [hwpx-cowork] 2026-12-11 fill 항목 두 꼴(사용자 지시 — 'fill 이라서 다른 방법이 있어서는 안 된다'): 글 바꾸기 · edit 의 op 하나(op 이름이 있으면 op — 꼴은 parseOps 가 본다)
export const FillTextSchema = z.object({ find: z.string().min(1).max(500), with: z.string().max(5000), occurrence: z.number().int().min(0).optional() }).strict();
export const FillOpItemSchema = z.object({ op: z.string().min(1).max(40) }).passthrough();
export const InsertDocumentOpSchema = z.object({
  op: z.literal('insert_document'),
  after: z.string().regex(/^s\d+\/p\d+$/).describe('넣을 자리 앞 본문 문단 주소'),
  attachment_id: z.string().min(1).max(64).describe('끼워 넣을 HWPX 첨부 aid(upload_result_file 의 결과) 또는 .skill 첨부 aid(resource 와 함께)'),
  // [hwpx-cowork] 2026-12-03 기관 서식 skill: skill 묶음 안 HWPX(resource)와 그 원본의 본문 문단 범위(from·to — 그 범위만, 그림·표 그대로)
  resource: z.string().min(1).max(300).optional().describe(".skill 첨부 안 HWPX 경로(예: 'agency/example.hwpx')"),
  from: z.string().regex(/^s\d+\/p\d+$/).optional().describe('원본에서 넣을 첫 본문 문단 주소(없으면 본문 전체)'),
  to: z.string().regex(/^s\d+\/p\d+$/).optional().describe('원본에서 넣을 끝 본문 문단 주소(포함, 없으면 from 하나)'),
  // [hwpx-cowork] 2026-12-03 넣기 전에 사본 안 글 바꾸기(제목 상자 칸 글 등 — 글자 모양 그대로)
  // [hwpx-cowork] 2026-12-11 긴 예시(30쪽 공고문 — 제안요청서 뼈대 글 문단 357개)를 새 주제로 채우게 항목 50 → 300, with 2000 → 5000자, with 의 줄바꿈 = 문단 늘리기(engine/agency/snippet.js applyFill)
  // [hwpx-cowork] 2026-12-11 fill 항목 = 글 바꾸기 {find, with} 또는 edit 의 op 하나(같은 JSON — 주소는 원본 HWPX 의 주소, server/fill-ops.js 가 같은 제안·반영 길로 원본 사본에 반영).
  // 빈 목록 [] 도 받는다(바꿀 것 없음). op 항목의 꼴은 server/mcp2/ops.js parseOps 가 ops[i].fill[k] 자리로 검사한다
  // [hwpx-cowork] 2026-12-13 항목 300 → 3000(실험 e3-cx — 30쪽 서식 표 칸 글을 새 주제로 바꾸는 fill 이 300 을 넘어 두 번 꼴 오류. 대기 제안 한도 maxPending 3000 과 같게 — 글 바꾸기는 찾는 글마다 한 번 훑어 3000 개도 1초 안)
  fill: z.array(z.union([FillTextSchema, FillOpItemSchema])).max(3000).optional()
    .describe("넣기 전에 원본 사본을 고친다 — 항목은 글 바꾸기 {find:'예시 글', with:'새 글', occurrence?(예시 안 차례 1부터)} 또는 edit 의 op 하나(replace·replace_all·insert·delete_paragraphs·move_paragraphs·format·tighten·table_edit·table·memo·alternatives·fill … — edit 과 같은 JSON, 주소는 원본 HWPX 의 주소). 글 바꾸기는 넣을 범위 사본 안(표 칸·글상자 포함)에서 글자 모양 그대로. find 가 문단 글 전체면 with 의 줄바꿈(\\n)마다 같은 모양의 문단을 그 뒤에 늘리고, 문단 일부면 replace 처럼 그 뒤에서 문단을 나눈다"),
  // [hwpx-cowork] 2026-12-13 XML 원문 넣기(engine/agency/xml-insert.js — 사용자 지시): 원본(resource)의 문단 XML 을 고친 것을 그대로 — from·to 범위 대신. 번호(글자·문단 모양·스타일·테두리·그림)는 원본의 것
  xml: z.string().min(8).max(2000000).optional().describe("원본 문단 XML 원문(<hp:p>…</hp:p> 하나 이상 — read(view='frame', id, detail:true) 가 보인 것을 고쳐서). from·to 범위 대신 이 XML 을 넣는다: 번호(charPrIDRef·paraPrIDRef·styleIDRef·borderFillIDRef·binaryItemIDRef)는 원본의 것을 그대로 두고 글·줄·칸만 고친다(그림 파일은 서버가 함께 옮긴다). from 을 함께 주면 그 문단의 구역이 new_section 의 쪽 설정 원본. fill·to 와 함께 쓰지 않는다"),
  // [hwpx-cowork] 2026-12-09 서식의 첫 내용을 쪽 맨 위에서(engine/page-layout.js startPart)
  new_section: z.boolean().optional().describe('true = 넣은 첫 문단부터 새 구역(새 쪽). 용지·여백은 넣은 원본 구역의 것, 머리말·꼬리말·쪽 번호는 그 범위 시작에 유효한 것(범위 안의 부호는 제자리로 옮긴다). 빈 새 문서의 맨 앞(s0/p0)이면 나누지 않고 첫 구역에 입힌다'),   // [hwpx-cowork] 2026-12-19 L1
  // [hwpx-cowork] 2026-12-21 세 값의 뜻을 insert_document·skeleton·표에 같게(검토 — false 가 뼈대는 끄고 예시 범위 넣기는 무시했다)
  page_break_before: z.boolean().optional().describe('넣은 첫 문단의 쪽 나눔: true = 새 쪽에서 시작(같은 구역 — 용지·머리말은 그대로), false = 쪽 나눔을 끈다(원본에 있어도), 안 줌 = 원본대로(뼈대는 서버가 예시 조판으로 판정). new_section 과 함께면 new_section 이 이긴다'),
  // [hwpx-cowork] 2026-12-19 L10 W5 — 뼈대(skeleton)와 같은 칸: 예시 범위의 목록 줄이 새 글보다 많을 때 fill 로 비운 줄을 지운다(engine/page-layout.js emptiedInSnippet)
  drop_emptied_lines: z.boolean().optional().describe("true = fill 의 글 바꾸기로 글이 모두 없어진 줄(문단)을 지운다 — 목차·목록처럼 예시보다 줄이 적을 때(칸의 마지막 줄·조판 부호·개체가 든 줄은 남긴다). 예시 범위(from·to)를 넣을 때"),
  fit,
  page_setup: z.boolean().optional().describe('true = 구역은 나누지 않고 넣은 곳의 구역에 new_section 과 같은 쪽 설정(용지·여백·바탕쪽, 그 범위 시작에 유효한 머리말·꼬리말·쪽 번호)을 입힌다 — 쓴 문서를 그 서식으로 바꿀 때. false = 빈 문서에 처음 넣는 예시 범위의 쪽 설정 기본을 끈다'),   // [hwpx-cowork] 2026-12-19 L1
}).strict();
// [hwpx-cowork] 2026-12-03 새 표의 외부 본보기(v3 — table 의 like 가 {attachment_id, resource?, table} 일 때 server/mcp2/ops.js 가 이 안쪽 op 로 푼다, 모델에게는 table 로 보인다)
export const TableLikeOpSchema = z.object({
  op: z.literal('table_like'),
  after: z.string().regex(/^s\d+\/p\d+$/),
  like: z.object({ attachment_id: z.string().min(1).max(64), resource: z.string().min(1).max(300).optional(), table: z.string().regex(/^s\d+\/p\d+(?:#t\d+)?$/) }).strict(),
  // [hwpx-cowork] 2026-12-08 표 고치기 상한 40 → 2000
  edits: z.array(z.record(z.string(), z.unknown())).min(1).max(2000).optional(),
  rows: z.array(z.array(z.string().max(20000)).min(1).max(60)).min(1).max(1000),
  header_rows: z.number().int().min(0).max(20).optional(),
  total_row: z.boolean().optional(),   // [hwpx-cowork] 2026-12-30 끝 줄이 합계 줄인지 — 글로 알 수 있는 것과 다를 때만 싣는다(server/mcp2/ops.js totalRowSaid)
  caption: z.string().max(500).optional(),
  // [hwpx-cowork] 2026-12-10 보통 표 op 와 같은 단위 줄·주석·병합(server/mcp2/ops.js 가 table 의 것을 그대로 옮긴다)
  unit: z.string().max(200).optional(), notes: z.union([z.string().max(5000), z.array(z.string().max(2000)).max(50)]).optional(),
  merges: z.array(z.string().regex(/^r\d+c\d+:r\d+c\d+$/)).min(1).max(2000).optional(),
  blanks: z.object({ before: z.array(z.record(z.string(), z.unknown())).max(20).optional(), after: z.array(z.record(z.string(), z.unknown())).max(20).optional() }).strict().optional(),   // [hwpx-cowork] 2026-12-30 개체 관례로 더하는 앞뒤 빈 문단(서버가 싣는다)
  page_break_before: z.boolean().optional(),   // [hwpx-cowork] 2026-12-11 표 문단(단위 줄이 있으면 그 줄)을 새 쪽에서 · 2026-12-21 false = 표 꼴(look)의 새 쪽도 끈다(넣기 op 와 같은 뜻)
}).strict();
// 그림 캡션 자리(MCP v3 — 2026-11-27, docs/MCP_REDESIGN_2026-11-16.md §25): 있는 그림의 캡션 자리만(engine/doc.js setFigureCaption). 그림 주소는 read 의 그림 주소 그대로.
// 쪽 구성 제안과 같은 길(제안 하나·고치기 전 사본으로 되돌림·주소 옮기기 — engine/page-layout.js)
export const FigureEditOpSchema = z.object({
  op: z.literal('figure_edit'),
  figure: z.string().regex(/^s\d+\/p\d+(?:\/[nd]\d+)*#\d+$/).describe("그림 주소(read 의 그림 — 예: 's0/p12#1', 칸 안 그림 's0/p3/n2#1')"),
  // [hwpx-cowork] 2026-11-28 캡션 넣기(§26 — engine/doc.js setFigureCaption caption)
  caption: z.string().min(1).max(500).optional().describe("캡션 글(제목만 — 번호 '[그림 N]' 은 자동). 캡션 없는 그림에 새로 넣는다 — 자리는 caption_position(생략하면 문서 그림 캡션 꼴, 보통 아래)"),
  caption_position: z.enum(['TOP', 'BOTTOM', 'LEFT', 'RIGHT']).optional().describe('캡션 자리 — TOP 위 · BOTTOM 아래 · LEFT 왼쪽 · RIGHT 오른쪽'),
  caption_align: z.enum(['TOP', 'CENTER', 'BOTTOM']).optional().describe('왼쪽·오른쪽 캡션의 세로 맞춤(생략하면 지금 맞춤, 위·아래에서 옆으로 옮기면 TOP)'),
  caption_width_mm: z.number().min(5).max(200).optional().describe('왼쪽·오른쪽 캡션 폭 mm(생략하면 지금 폭). 옆 캡션이 자리를 넘으면 서버가 그림을 줄여 맞춘다'),
  // [hwpx-cowork] 2026-12-21 번호 종류(사용자 지시 — 그림 번호로 센 표 안의 그림처럼 번호를 먹지 않을 그림은 none)
  numbering: z.enum(['none', 'picture']).optional().describe("번호 종류 — none 그림 번호를 세지 않음(캡션 없는 그림만 — 표를 그림으로 센 표 안 그림 등) · picture 그림 번호를 셈"),
}).strict();
// [hwpx-cowork] 2026-12-04 조판 부호 op(MCP v3 — engine/codes.js, docs/MCP_REDESIGN_2026-11-16.md §31): 문단 자리의 조판 부호 넣기·고치기·지우기.
// 쪽 구성 묶음 제안과 같은 길(제안 하나·고치기 전 사본으로 되돌림). 종류마다 받는 값·자리 규칙은 엔진 검사(validateCodeSpec·checkCodeOp)가 고쳐 쓰는 법과 함께 알린다
const codeParagraph = z.object({ text: z.string().max(5000).optional(), runs: RunsSchema.optional(), style: z.string().max(160).optional() }).strict();
const codeValues = {
  num_type: z.enum(NUM_TYPES).optional(), num: z.number().int().min(0).max(65535).optional(),
  position: z.enum(PAGE_NUMBER_POSITIONS).optional(), format: z.enum(NUMBER_FORMATS).optional(), side_char: z.string().max(1).optional(),
  hide: z.array(z.enum(HIDE_ITEMS)).max(HIDE_ITEMS.length).optional(), apply_to: apply.optional(),
  paragraphs: z.array(codeParagraph).min(1).max(50).optional(), text: z.string().max(5000).optional(),
  count: z.number().int().min(1).max(255).optional(), type: z.enum(['NEWSPAPER', 'BALANCED', 'PARALLEL']).optional(), gap_mm: z.number().min(0).max(200).optional(),
  line: z.boolean().optional(), layout: z.enum(['LEFT', 'RIGHT', 'MIRROR']).optional(),
  name: z.string().trim().min(1).max(100).optional(), url: z.string().trim().min(1).max(2000).optional(), exclude: z.boolean().optional(), on: apply.optional(),
};
const codePlace = { find: z.string().max(1000).optional(), occurrence: z.number().int().min(1).optional(), side: z.enum(['before', 'after']).optional() };
export const CodeSpecSchema = z.object({ kind: z.enum(CODE_KINDS), ...codePlace, ...codeValues }).strict();
export const CodeOpSchema = z.object({
  op: z.literal('code'), action: z.enum(['insert', 'update', 'delete']), kind: z.enum([...CODE_KINDS, ...READ_ONLY_KINDS]).optional(),
  at: z.string().regex(/^s\d+\/p\d+(?:\/[nd]\d+)*$/).optional(), code: z.string().regex(/^s\d+\/p\d+(?:\/[nd]\d+)*#c\d+$/).optional(),
  ...codePlace, ...codeValues,
}).strict();
// insert 의 paragraphs[].codes(새 문단에 부호까지) — server/mcp2/ops.js 가 그 insert 를 이 숨긴 구조 op 로 푼다(넣기와 부호가 한 제안: 거절·되돌리기하면 함께 사라진다)
export const InsertCodedOpSchema = z.object({
  op: z.literal('insert_coded'), after: z.string().regex(/^s\d+\/p\d+$/),
  paragraphs: z.array(z.object({ text: z.string().max(200000).optional(), style: z.string().max(160).optional(), format: FormatSchemaV2.optional(), runs: RunsSchema.optional(),
    codes: z.array(CodeSpecSchema).max(20).optional() }).strict()).min(1).max(500),
}).strict();
// [hwpx-cowork] 2026-12-04 XML 뼈대 넣기(기관 서식 skill — engine/agency/skeleton.js·engine/page-layout.js skeleton). 모델에게는 {op:'skeleton', after, attachment_id, name, fill?, edits?}
// 로 보이고 resource(묶음 안 뼈대 HWPX 경로)는 서버가 이름으로 채운다(server/mcp2/service.js _resolveSkillRefs). 한 호출의 다른 구조 op 와 묶지 않고 op 하나가 제안 하나(같은 after 의 넣기와 낸 차례대로)
export const SkeletonOpSchema = z.object({
  op: z.literal('skeleton'),
  after: z.string().regex(/^s\d+\/p\d+$/).describe('넣을 자리 앞 본문 문단 주소'),
  attachment_id: z.string().min(1).max(64).optional().describe('.skill 첨부 aid(문서에 지정한 기관 서식 skill 이면 생략)'),
  name: z.string().trim().min(1).max(40).describe("SKILL.md '뼈대' 절의 이름"),
  resource: z.string().regex(/^agency\/skeletons\/skeleton-\d+\.hwpx$/).optional(),
  // [hwpx-cowork] 2026-12-19 서버가 채운다(server/skeleton-lead.js — 모델이 낸 값은 서버가 지우고 다시 정한다): 뼈대 첫 문단의 쪽 나눔을 빼고 넣을지와 예시 근거
  lead_break: z.object({ drop: z.literal(true), starts: z.number().int().min(0), of: z.number().int().min(1) }).strict().optional(),
  fill: InsertDocumentOpSchema.shape.fill.describe("넣기 전에 뼈대 사본을 고친다 — 항목은 글 바꾸기 {find:'뼈대의 글', with:'새 글', occurrence?(뼈대 안 차례 1부터)} 또는 edit 의 op 하나(edit 과 같은 JSON, 주소는 read_skill_resource 가 보인 뼈대 HWPX 의 주소). 글 바꾸기는 글자 모양 그대로(표 칸·글상자 포함). find 가 문단 글 전체면 with 의 줄바꿈(\\n)마다 같은 모양의 문단을 그 뒤에 늘린다(목록 줄이 예시보다 많을 때 — 적을 때는 with:'' + drop_emptied_lines)"),
  edits: z.array(z.object({
    table: z.union([z.number().int().min(0).max(200), z.string().regex(/^s0\/p[1-9]\d*(?:\/[nd]\d+)*#t\d+$/)]).describe("뼈대 안 표: 차례(0부터) 또는 뼈대 HWPX 의 표 열쇠('s0/p2#t0')"),
    ops: z.array(z.record(z.string(), z.unknown())).min(1).max(2000).describe('table_edit 의 ops 항목들'),
  }).strict()).min(1).max(20).optional().describe('넣은 뼈대 안 표를 같은 제안 안에서 고친다(줄·칸 넣기·지우기·합치기·배경·선 등)'),
  // [hwpx-cowork] 2026-12-04 넣은 뼈대 안에 조판 부호(engine/codes.js — 뼈대에서 뺀 새 번호로 시작 등을 이 자리에만 다시): at = 뼈대 HWPX 의 문단 주소
  codes: z.array(CodeSpecSchema.extend({ at: z.string().regex(/^s0\/p[1-9]\d*(?:\/[nd]\d+)*$/).describe("뼈대 HWPX 의 문단 주소('s0/p1/n1')") })).min(1).max(20).optional()
    .describe("넣은 뼈대 안 문단에 조판 부호 [{at:'s0/p1', kind:'new_number', num_type:'PAGE', num:1}] — 꼴은 code op 의 insert 와 같다"),
  new_section: InsertDocumentOpSchema.shape.new_section,
  page_break_before: InsertDocumentOpSchema.shape.page_break_before,
  page_setup: InsertDocumentOpSchema.shape.page_setup,
  // [hwpx-cowork] 2026-12-11 검증예시5: 목차 상자의 남는 줄 8개를 fill 의 빈 글(with:'')로 비워 빈 줄로 남았다 — 줄째 지우는 길
  drop_emptied_lines: z.boolean().optional().describe("true = fill 로 글이 모두 없어진 줄(문단)을 지운다 — 목차·목록처럼 예시보다 줄이 적을 때(칸의 마지막 줄·조판 부호·개체가 든 줄은 남긴다)"),
  fit,
  source_from: z.string().regex(/^s\d+\/p\d+$/).optional(),   // [hwpx-cowork] 2026-12-19 L1 — 서버가 싣는 뼈대의 예시 범위 시작(manifest skeletons[].from — new_section·page_setup 이 그 자리의 쪽 설정을 세운다)
}).strict();
// [hwpx-cowork] 2026-12-19 L1 영역 표지의 쪽 설정 기본 — 서버(server/mcp2/ops.js prepareOps)만 내는 안쪽 op(모델 입력으로는 받지 않는다 — parseOps). engine/page-layout.js page_default
const PageDefaultOpSchema = z.object({ op: z.literal('page_default'), section: z.literal(0).optional(), attachment_id: z.string().min(1).max(100), resource: z.string().max(200).optional(),
  from: z.string().regex(/^s\d+\/p\d+$/), region: z.number().int().min(1).optional(), fit }).strict();
export const StructureOpSchema = z.discriminatedUnion('op', [...PageLayoutOpSchema.options.map(o => o === SectionOpSchema ? SectionOpSchemaV3 : o === SplitSectionOpSchema ? SplitSectionStoredSchema : o), ObjectsToBodyOpSchema, StylesOpSchemaV3, RestyleOpSchema, InsertDocumentOpSchema, FigureEditOpSchema, TableLikeOpSchema, CodeOpSchema, InsertCodedOpSchema, SkeletonOpSchema, PageDefaultOpSchema]);
// [hwpx-cowork] 2026-12-03 기관 서식 skill 이 꺼졌을 때(기본 — server/agency-flag.js) 모델 입력의 꼴 검사(server/mcp2/ops.js parseOps) = 기능 전 꼴 그대로:
// styles 의 import 는 'standard' 만·apply_now 없음, insert_document 는 after·attachment_id 만, table_like 없음
const InsertDocumentOpSchemaBase = z.object({
  op: z.literal('insert_document'),
  after: z.string().regex(/^s\d+\/p\d+$/).describe('넣을 자리 앞 본문 문단 주소'),
  attachment_id: z.string().min(1).max(64).describe('끼워 넣을 HWPX 첨부 aid(upload_result_file 의 결과)'),
}).strict();
export { SplitSectionStoredSchema };
export const StructureOpSchemaBase = z.discriminatedUnion('op', [...PageLayoutOpSchema.options.map(o => o === SplitSectionOpSchema ? SplitSectionStoredSchema : o), ObjectsToBodyOpSchema, StylesOpSchema, RestyleOpSchema, InsertDocumentOpSchemaBase, FigureEditOpSchema, CodeOpSchema, InsertCodedOpSchema]);
// [hwpx-cowork] 2026-12-04 직접 제안에서도 뼈대·외부 본보기 표의 후속 편집을 v3 표 편집과 같은 명세로 검사한다.
export const normalizePageLayoutOps = ops => z.array(StructureOpSchema).min(1).max(200).parse(ops).map(op => {
  if (op.op === 'skeleton' && op.edits) return { ...op, edits: op.edits.map(e => ({ ...e, ops: normalizeTableOps(e.ops) })) };
  if (op.op === 'table_like' && op.edits) return { ...op, edits: normalizeTableOps(op.edits) };
  return op;
});
