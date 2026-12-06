// [hwpx-cowork] 기관 서식 skill — 핵심판(2026-12-03, artifacts/agency-skill-macro-20261203 · tracks/format/CORE.md).
// AI 가 예시 문서를 '학습'해 skill 을 저장하고(skill_save), 사용자의 말로 고친다(skill_update) — MCP v3 edit 의 op(문서는 고치지 않는다).
// 원칙: 수치는 AI 가 내지 않는다 = 예시에서 복사. AI 는 역할 스타일의 이름과 예시 문단 주소(from)만 내고, 서버가 그 문단의 실제 문단·글자 모양으로
// 스타일은 역할 이름으로 들이고, 표와 그림은 꼴과 그림 이름으로 새로 만든다.
// 저장 = 요청자의 내 skill(server/chat.js putSkillVersion — 같은 이름이면 새 판, 앞 판은 history 에 남김).
import { z } from 'zod';
import JSZip from 'jszip';
import zlib from 'node:zlib';
import { HwpxDoc, applyEdits } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { attr, decodeEntities, escapeAttr, escapeText, scan } from '../engine/xmlscan.js';
import { cloneContainerSync, containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { extractTableLook, lookSummary } from '../engine/agency/table-look.js';
import { buildSkeleton, recoverSkeletonSlots, skeletonTexts, stripSkeletonSection } from '../engine/agency/skeleton.js';
import { namedStyle, styleHeading } from '../engine/formatting.js';
import { skillMarkdown, SKILL_LIMITS, AGENCY_FINISH_LINE, AGENCY_LAYOUT_LINE } from './chat-skills.js';
import { MACRO_SET, MacroList, compileMacros, deriveMacros, loadMacros, macroButtons, mergeMacroSpecs, pageNumberLabel, pageNumberValue, pageSetupLabel, pageSetupValue, writeMacros } from './agency-macros.js';
import { openSkillArchive } from './skill-archive.js';
import { imageFileName, TableLookSchema } from './agency-look.js';
import { validateImage } from './image-integrity.js';
import { checkRetainedExampleSources, exampleNumber, exampleResource, EXAMPLE_RESOURCE, learnAgencyRoles, learnDateSlot, loadAgencyAttachment, selectAgencyExample, slotsForExample } from './agency-example.js';
import { analyzeAgencyProfile, compareAgencyProfiles } from '../engine/agency/profile.js';
import { AGENCY_SLOT_AT, agencyFieldSlot, agencySlotParagraphRefs, fillAgencyFieldSlots, isAgencyFieldSlot } from '../engine/agency/field-slots.js';
import { learnWritingRoles, retainedWritingSpecs, WritingRolesArg, writingRoleLines } from './agency-writing.js';

export const SKILL_OPS = Object.freeze(['skill_save', 'skill_update']);
export { exampleResource, EXAMPLE_RESOURCE };
const RESOURCE_MAX = 8 * 1048576;
const ARCHIVE_MAX = 16 * 1048576;
const PARA_REF = /^s\d+\/p\d+(?:\/n\d+)*$/;
// [hwpx-cowork] 2026-12-04 같은 기호를 다른 역할에도 쓰면 지정한 대표 문단만 선택할 수 있다.
const exampleArg = z.number().int().min(1).max(5).optional();
const styleItem = z.object({ name: z.string().trim().min(1).max(60), from: z.string().regex(PARA_REF), peers: z.boolean().optional(), example: exampleArg }).strict();
const lines = z.array(z.string().trim().min(1).max(500)).min(1).max(50);
// [hwpx-cowork] 2026-12-03(사용자 지시 — 개인정보·칸 채우기): slots = 회차마다 바뀌는 칸·문단(그 글을 {{이름}} 자리로 바꿔 저장), mask = 가릴 개인정보 글(사람 이름 등)
const slotItem = z.object({ name: z.string().trim().min(1).max(30).regex(/^[^{}<>\x00-\x1f]+$/), at: z.string().regex(AGENCY_SLOT_AT), example: exampleArg, type: z.literal('date').optional() }).strict();
const slotsArg = z.array(slotItem).max(200).optional();
const maskArg = z.array(z.string().trim().min(2).max(100)).max(300).optional();
// [hwpx-cowork] 2026-12-03(사용자 지시 — 신뢰): examples = 함께 배울 예시 HWPX 첨부(이 문서 첨부의 aid, 4개까지 — 묶음에 example-2.hwpx… 로 들어간다),
// prompts = 사람이 [예시 만들기]로 시험할 예시 요청(1쪽·3쪽·5쪽처럼 쪽 수·구성을 밝힌 글)
const examplesArg = z.array(z.string().trim().min(1).max(64)).max(4).optional();
const promptItem = z.object({ label: z.string().trim().min(1).max(30), text: z.string().trim().min(1).max(1000) }).strict();
const promptsArg = z.array(promptItem).max(8).optional();
// [hwpx-cowork] 2026-12-03(사용자 지시 — '장 끼워 넣기를 쓰지 않는다, 표·그림 서식을 정확히 묘사해 AI 가 그리게'): tables = 예시 표 → 표 꼴(서버가 JSON 으로 뽑는다),
// images = 예시 그림(로고 등) → 묶음 그림. 둘 다 이름은 역할(「예산 표」·「장 머리」·「로고」), 값은 서버가 예시에서 읽는다
const tableItem = z.object({ name: z.string().trim().min(1).max(40).regex(/^[^{}<>]+$/), from: z.string().regex(/^s\d+\/p\d+(?:\/n\d+)*(?:#t\d+)?$/), kind: z.enum(['grid', 'fixed']).optional(),
  header_rows: z.number().int().min(0).max(10).optional(), total_row: z.boolean().optional(), note: z.string().trim().max(200).optional(), example: exampleArg }).strict();
const imageItem = z.object({ name: z.string().trim().min(1).max(40).regex(/^[^{}<>]+$/), from: z.string().regex(/^s\d+\/p\d+(?:\/n\d+)*(?:#\d+)?$/), note: z.string().trim().max(200).optional(), example: exampleArg }).strict();
const tablesArg = z.array(tableItem).max(30).optional();
const imagesArg = z.array(imageItem).max(10).optional();
// [hwpx-cowork] 2026-12-04(사용자 지시 — XML 뼈대): skeletons = 예시에서 그대로 쓸 개체·범위(제목 상자·장 머리 띠·표지·결론 상자 등 — 무엇을 뼈대로 둘지·서식을 남길지는 AI 가 판단).
// use = 언제 쓰는지(필수 — 쓰는 AI 가 고르는 근거). 서버가 그 범위를 독립 HWPX 로 떼고, 반복해 넣으면 안 되는 조판 부호(새 번호로 시작 등)는 뺀다(engine/agency/skeleton.js)
const skeletonItem = z.object({ name: z.string().trim().min(1).max(40).regex(/^[^{}<>]+$/), from: z.string().regex(/^s\d+\/p\d+$/), to: z.string().regex(/^s\d+\/p\d+$/).optional(),
  use: z.string().trim().min(4).max(300), example: exampleArg }).strict();
const skeletonsArg = z.array(skeletonItem).max(20).optional();
// [hwpx-cowork] 2026-12-06(사용자 지시 — '실제 문장을 저장하는 옵션, skill 을 쓸 때 켜고 끌 수 있게, 기존 토큰에 부담 없게'): 문장 본보기.
// AI 는 역할 이름과 예시 문단 주소만 고르고, 글은 서버가 가린 예시 사본에서 읽는다. SKILL.md 본문에는 싣지 않는다 —
// 쓸 때 문서 설정(문장 본보기 켬)일 때만 server/chat.js 가 요청 지침 끝에 짧게(SENTENCE_BUDGET 자 안) 붙인다.
export { SENTENCE_BUDGET, sentencesBlock } from './agency-sentences.js';
const SENTENCE_MAX = 200;
const sentenceItem = z.object({ role: z.string().trim().min(1).max(30).regex(/^[^{}<>]+$/), at: z.array(z.string().regex(PARA_REF)).min(1).max(4), example: exampleArg,
  note: z.string().trim().max(120).optional() }).strict();
const sentencesArg = z.array(sentenceItem).max(8).optional();
// 숫자 칸 없음 — 모양 값은 서버가 예시 문단에서 읽는다
export const SkillSaveSchema = z.object({
  op: z.literal('skill_save'), name: z.string().trim().min(1).max(SKILL_LIMITS.name), command: z.string().trim().max(SKILL_LIMITS.command).optional(),
  description: z.string().max(SKILL_LIMITS.description).optional(), instructions: z.string().trim().min(1).max(SKILL_LIMITS.instructions).optional(),
  macros: MacroList.optional(),
  styles: z.array(styleItem).max(30).optional(), source: z.string().min(1).max(64).optional(), reason: z.string().max(500).optional(),
  slots: slotsArg, mask: maskArg, examples: examplesArg, prompts: promptsArg, tables: tablesArg, images: imagesArg, skeletons: skeletonsArg, writing_roles: WritingRolesArg,
  sentences: sentencesArg,
  // [hwpx-cowork] 2026-12-04 매크로만 담은 묶음(지침 없이 뼈대·표 꼴만 — skill 고르기·/명령에는 보이지 않고 매크로 메뉴·문서 지정에만)
  macros_only: z.boolean().optional(),
}).strict().refine((o) => o.instructions || o.macros_only, { message: 'instructions 가 필요합니다(매크로만 담는 묶음은 macros_only:true)' })
  .refine((o) => !o.macros_only || o.skeletons?.length || o.tables?.length || o.macros?.length, { message: 'macros_only 묶음에는 skeletons·tables 가운데 하나가 필요합니다' })
  .refine((o) => !o.macros_only || !o.writing_roles?.length, { message: 'writing_roles에는 매크로 전용이 아닌 기관 서식 묶음이 필요합니다' });
export const SkillUpdateSchema = z.object({
  op: z.literal('skill_update'), skill: z.string().trim().min(1).max(60),
  instructions: z.string().trim().min(1).max(SKILL_LIMITS.instructions).optional(),
  append: z.object({ section: z.string().trim().min(1).max(60), lines }).strict().optional(),
  remove: z.object({ section: z.string().trim().min(1).max(60).optional(), lines }).strict().optional(),
  description: z.string().max(SKILL_LIMITS.description).optional(),
  macros: MacroList.optional(),
  styles: z.array(styleItem).max(30).optional(), source: z.string().min(1).max(64).optional(), reason: z.string().max(500).optional(),
  slots: slotsArg, mask: maskArg, examples: examplesArg, prompts: promptsArg, tables: tablesArg, images: imagesArg, skeletons: skeletonsArg, writing_roles: WritingRolesArg,
  // [hwpx-cowork] 2026-12-06 문장 본보기만 더하기 — 기본은 저장된 예시에서 읽고, sentences_source 를 주면 지금 문서('document') 또는 그 HWPX 첨부에서 읽는다(다른 항목은 그대로)
  sentences: sentencesArg, sentences_source: z.string().min(1).max(64).optional(),
// [hwpx-cowork] 2026-12-03 저장된 예시의 자리나 가릴 이름만 고치는 요청도 한 판이다(예시 요청·함께 배울 예시만 바꾸는 것도).
}).strict().refine((o) => o.instructions || o.append || o.remove || o.styles || o.slots?.length || o.mask?.length || o.description != null || o.examples || o.prompts || o.macros?.length || o.tables || o.images || o.skeletons || o.writing_roles || o.sentences, { message: '지침·설명·스타일·작성 관례·뼈대·표 꼴·그림·칸 자리·가릴 이름·예시·예시 요청·매크로·문장 본보기 가운데 고칠 항목이 필요합니다' })
  .refine((o) => !o.sentences_source || o.sentences, { message: 'sentences_source 는 sentences 와 함께 줍니다' });

export const SKILL_BRIEF = [
  // [hwpx-cowork] 2026-12-04 늘 보이는 글은 진입점만 싣고 예시와 선택 인자는 요청할 때 읽는다.
  "{op:'skill_save', name, instructions, skeletons?} — 예시로 기관 서식 skill 저장. read(view='guide', id='skill')",
  "{op:'skill_update', skill, …} — 기관 서식 skill 고치기. read(view='guide', id='skill')",
  "{op:'skeleton', after, attachment_id, name, fill?, edits?, codes?} — skill의 XML 뼈대 넣기. read(view='guide', id='skill')",
];

// 2026-12-03 실제 Codex 실행: 모델이 예시를 내려받아 파이썬으로 문단 XML 을 고친 HWPX 를 올려 끼웠다 → 로고·그림·스타일 이름이 빠졌다(역할 스타일 쓰임 0/7)
// [hwpx-cowork] 2026-12-03 기본계획처럼 본문과 붙임이 긴 요청에서도 생성과 완료를 같은 경로로 안내한다.
// [hwpx-cowork] 2026-12-03(사용자 지시 — skill 재설계) → 2026-12-04 학습은 XML 뼈대 중심, 예시 범위 끼워 넣기도 현행대로 허용. 표·상자 = table {rows, look}, 그림 = figure {image}, 글 = insert {style}
// [hwpx-cowork] 2026-12-04 대기 중 같은 제안에서 고치는 법과 반영 뒤의 일반 편집을 모두 안내한다.
// [hwpx-cowork] 2026-12-04(운영 실측 — 동대문·영등포·문체부·교육부·아산 작성본 비교 private/compare-20261204/SUMMARY.md) 쓰는 원칙 세 가지: 빌려쓰기·표 만들기 네 길·원문 보존
export const BORROW_LINE = "빌려쓰기 원칙(기본): 글자·문단 모양은 역할 스타일 이름(style)으로 빌려 쓴다 — 예시와 같은 모양이면 insert 문단에 format·char·paragraph 를 덧붙이지 않고, 표 꼴 칸도 style 만 준다. 예시와 다르게 하려는 곳(일부 굵게·기울임·크기 변화 등)만 runs 나 format 으로 자세히 정한다 — 적은 값은 그대로 반영된다(스타일 위에 덧붙이면 영수증에 참고로 알린다). 새 쪽은 format:{paragraph:{pageBreakBefore:true}}.";
export const TABLE_WAYS_LINE = "표 만들기(네 길): ① 예시와 같은 구조의 표·상자(줄·칸 수가 같다) = {op:'table', after, like:{attachment_id:<이 skill 첨부>, resource:'agency/example.hwpx', table:'<표 꼴 줄의 예시 표 주소>'}, rows} — 칸 너비·높이·병합까지 예시 그대로, rows 만 새 글 ② 고정 글·로고가 든 띠·상자 = {op:'skeleton', name, fill}(뼈대) ③ 줄 수가 바뀌는 자료 표 = {op:'table', rows, header_rows, look:{attachment_id, name:'<grid 꼴 이름>'}} ④ 여러 쪽 붙임처럼 큰 범위 = {op:'insert_document', attachment_id, resource:'agency/example.hwpx', from, to, fill}. 고정 꼴(fixed)의 rows 에 적힌 글(예: '문화체육관광부')은 고정 글이라 그대로 쓰고 '…' 칸만 새 글로 채운다.";
export const SOURCE_KEEP_LINE = "원문 보존: 작성용 원문(평문)이 주어지면 문장·순서·구두점을 그대로 옮긴다(오타도 고치지 않는다) — 톤앤매너 규칙은 원문에 없는 새 글에만 쓴다. 요약·항목 수도 원문을 따른다: 뼈대·꼴의 자리가 원문보다 많으면 남는 자리는 지운다(뼈대 안 표 줄은 edits 의 delete_rows, 문단은 반영 뒤 delete_paragraphs) — 자리를 채우려고 글을 지어내지 않는다.";
const FILL_LINE = '넣은 대기 제안(뼈대·표·그림) 안 주소는 아직 문서에 없다. 한 제안에서 고치려면 skeleton의 fill·edits 또는 table의 rows·look·edits를 함께 보낸다. 반영한 뒤에는 read로 실제 주소를 확인해 replace·table_edit로 후속 편집할 수 있다.';
const NO_FILE_LINE = "이 skill 로 쓸 때 HWPX 파일을 새로 만들지 않는다 — 뼈대는 skeleton {after, attachment_id:<이 skill 첨부>, name, fill}, 표·상자는 table {rows, look:{attachment_id:<이 skill 첨부>, name}}, 그림은 figure {attachment_id:<이 skill 첨부>, image}, 글은 insert {style}(핵심어 굵게는 runs). 뼈대로 다루기 비효율적인 예시 범위(여러 쪽 붙임 등)는 insert_document {attachment_id:<이 skill 첨부>, resource:'agency/example.hwpx', from, to, fill} 로 그대로 넣을 수 있다.";
export const SKILL_GUIDE = [
  "■ 예시 서식 분석: read(view='style_profile', id?:<HWP·HWPX 첨부 aid>, at?:'s0/p2..p20') — 생략하면 현재 문서 전체. 구조·서식·조판 부호와 작성 관례의 관찰 횟수 및 근거 주소를 준다. 구역이나 본문 범위를 지정할 수 있다.",
  "· 여러 예시의 관례를 대조하려면 comparison_ids:[첨부 aid,…]를 준다. 예시별 최빈값과 근거 주소, 관찰 누락·동률·최빈값 차이를 알려 준다. 동일 최빈값도 관찰된 공통 경향으로 기록하고, 꼭 지킬 규칙인지는 문맥과 지시로 확인한다.",
  "· 표 칸·캡션·글상자·각주 등 안쪽 문단의 작성 관례는 style_profile의 nested_conventions.items에서 본다. 관찰 횟수와 근거 주소로 같은 쓰임의 문단을 골라 writing_roles에 넣는다.",
  "· 같은 용도의 문단을 골라 skill_save·skill_update의 writing_roles:[{name:'본문',samples:[{at:['s0/p2','s0/p5']},{example:2,at:['s0/p3','s0/p7']}]}로 기록한다. 제목·본문·주석처럼 쓰임이 다르면 역할을 나눈다. 등록한 입력 자리와 빈 문단은 근거에서 제외한다.",
  "· style_profile.form_fields에 쓰기 가능한 누름틀 주소가 있다. slots:[{name:'접수일',at:'s0/p2#c0'}]로 등록하면 값만 가리고 안내문과 주변 글을 살린다. 양식 복제의 fields:{접수일:'새 값'} 또는 insert_document.fill:[{find:'{{접수일}}',with:'새 값'}]로 채운다.",
  "· 여러 문단에 걸친 누름틀의 끝은 style_profile.form_fields.items[].to에 있다. 범위 재현에서는 누름틀 시작부터 끝까지 선택한다. 누름틀 값의 줄바꿈은 새 문단이 된다.",
  "· 새로 쓰는 문단에 insert.paragraphs[].writing:{attachment_id:<묶음 첨부>, role:'본문', example?, fields?}을 주면 앞 공백과 비어 있는 끝 문장부호를 적용한다. fields:['leading_whitespace','terminal_punctuation']에서 고를 수 있다. 새 표 주석은 notes와 notes_writing:{attachment_id,role,example?}으로 끝 문장부호를 배운다. 일치하는 근거 문단은 두 개 이상이어야 한다. 제공된 원문과 입력된 끝 문장부호를 보존한다.",
  "· 새 문장의 날짜는 {{날짜}} 표시를 둔 뒤 writing.dates:[{find:'{{날짜}}',date:'2028-02-29'}]로 넣는다. 월 단위 값은 YYYY-MM이다. 예시의 구분자·공백·앞자리 0·요일 표기를 따르며, 이미 적은 날짜는 그대로 둔다. 양식 복제의 날짜 자리는 slots:[{name:'작성일',at:'s0/p3',type:'date'}]로 배우고 fields:{작성일:{date:'2028-02-29'}}로 채운다.",
  "· 예시 2–5는 examples:[첨부 aid,…] 순서다. styles·tables·images·skeletons 항목의 example에 번호를 쓰면 그 예시의 from을 읽는다. 각 예시에서 배운 역할 스타일은 SKILL.md에 적힌 그 예시 자료에서 들인다. 묶음의 agency/manifest.json에는 가린 사본별 서식 관찰이 있다.",
  "· 구역의 개요 번호 정의는 style_profile의 sections.items[].outline_numbering에서 확인한다. 역할이 구역의 개요 번호를 따르고 그 꼴도 재현하려면 {op:'section', section:<대상 구역>, outline_from:{attachment_id, resource?, section:<예시 구역>}}를 쓴다. 두 구역 번호는 0부터 센다.",
  "· 예시 구역의 머리말·꼬리말·바탕쪽은 {op:'section', section:<대상 구역>, page_parts_from:{attachment_id, resource?, section:<예시 구역>, parts?}}로 옮긴다. parts:['header','footer','master_page']에서 바꿀 종류만 고를 수 있다. 생략하면 세 종류 모두 바꾸며, 번호는 0부터 센다.",
  "· 머리말·꼬리말 시작 문단은 style_profile의 sections.items[].page_parts.anchors에서 확인한다. 손볼 문서의 문단 순서가 다르면 page_parts_from에 anchors:[{from:2,to:3}]처럼 원본·대상 구역 안의 문단 번호를 지정한다. 생략하면 같은 번호의 문단에 둔다.",
  // [hwpx-cowork] 2026-12-04(사용자 지시 — 'XML 뼈대별로 매크로를 생성, skill 하위 또는 skill 없이 매크로만')
  "■ 매크로 = XML 뼈대와 표 꼴. skill 의 뼈대(skeletons)마다 편집기 매크로 메뉴에 단추가 저절로 생긴다(누르면 그 뼈대를 커서 자리에 넣는다). 표 하나만 든 뼈대와 배운 표 꼴(tables)은 '꼴 입히기' 단추도 생긴다(선택한 있는 표에 선·배경·안여백·칸 너비·줄 높이를 입히고 줄·칸·글은 그대로).",
  "· 기존 skill 에 더하기: {op:'skill_update', skill, skeletons?:[…], tables?:[…]} — 목록을 주면 그 목록으로 바꾸므로 앞 판 항목도 함께 준다. skill 없이 단추만: {op:'skill_save', name, macros_only:true, skeletons?, tables?}(instructions 생략 가능 — skill 고르기·/명령에는 보이지 않고 매크로 메뉴·문서 지정에만).",
  "· 사용자가 셀 크기·안여백·선·배경 값을 직접 말하면: 그 값의 꼴 JSON(read(view='guide', id='look') — 칸 꼴의 padding_mm:{left,right,top,bottom} = 칸 안 여백 mm)으로 있는 표를 table_edit {op:'look', look:<꼴 JSON>} 로 고치고, 반영된 표를 tables 로 배워 단추로 남긴다.",
  "· 문서에 기관 서식 skill 이 지정되어 있으면 skeleton·table 의 look·table_edit look 의 attachment_id 를 생략해도 된다(서버가 그 skill 첨부로 채운다). 있는 표에 꼴: table_edit {table, ops:[{op:'look', look:{name:'표 꼴 이름'}|{skeleton:'뼈대 이름'}}]}.",
  "· 아래 kind 단추(table·toc·fit_table·picture_width)는 예전 꼴이다 — 새 매크로는 뼈대·표 꼴로 만든다.",
  '■ 매크로 만들기. 요청이 표 1·이 차례·이 그림을 가리키면 선택 범위와 tables·figures·본문을 먼저 대조한다. 후보가 여럿이고 구별할 수 없으면 어떤 것인지 묻는다. 지금 문서를 바꾸지 않고 skill_save.macros 또는 기존 skill_update.macros에 아래 정의를 넣는다. skill_save에는 name과 instructions도 필요하다.',
  "· 표 1 같은 빈 표 → {kind:'table', name:'기관 현황표', table:'s0/p8#t0', keep_rows:1}. 원본 병합·선·여백·글자 모양·그림을 살린다. keep_rows는 고정할 맨 위 행 수, keep_cells:[[행,열],…]는 추가 고정 글(0부터, 병합 칸은 왼쪽 위). 생략하면 머리행 표시를 쓰고 표시가 없으면 첫 행을 남긴다. 실적·성명 같은 예시 값을 남기지 않게 원본을 확인한다.",
  "· 예시 차례 → {kind:'toc', name:'보고서 차례', from:'s0/p2', to:'s0/p7', fill:[{find:'원래 항목', with:'사업 개요'}]}. 글상자·표 속 차례는 그것을 품은 본문 문단을 고른다. fill은 선택 사항이다. 예시가 쪽 나눔으로 시작하면 원본 용지·여백을 자신의 구역에 사용한다. page:'source' 또는 'destination'으로 명시할 수 있다. 예시의 쪽 번호는 편집 가능한 글이다.",
  "· 표의 좌우 폭을 바꾸어 한 줄 맞춤 → {kind:'fit_table', name:'표 한 줄 맞춤'}. 실행할 때 선택한 표의 전체 폭 안에서 열을 재배분한다.",
  "· 선택한 그림을 본보기 너비로 조정 → {kind:'picture_width', name:'기관 그림 너비', figure:'s0/p4/n0#1'}. figures의 ref와 n(1부터)을 쓴다. 실행할 그림의 가로세로 비율을 유지한다.",
  '· 저장하면 편집기 매크로 메뉴에 단추가 생긴다. 같은 skill에 단추를 더하거나 수정할 때는 skill_update를 쓴다. 새로 지정한 단추는 지금 열린 문서 또는 source 첨부에서 학습한다. 한 skill에 여러 문서에서 배운 단추를 모을 수 있다.',
  '',
  '기관 서식 skill(실험 — v3): 예시 문서를 배워 skill 로 저장하고, 그 skill 로 같은 서식의 문서를 쓴다. skill = XML 뼈대(예시에서 그대로 쓸 개체 — 제목 상자·장 머리 띠·표지 등, AI 가 고른다) + 서식의 묘사(역할 스타일·표 꼴·그림·용지 — 값은 서버가 예시에서 읽어 JSON 으로) + 톤앤매너(지침 글). 글은 AI 가 새로 쓰고, 뼈대에 든 예시 글도 fill 로 바꾼다. 학습은 뼈대 중심이고, 뼈대로 다루기 비효율적인 큰 범위는 예시 범위 끼워 넣기(insert_document {resource, from, to, fill})도 쓸 수 있다.',
  '',
  '■ 저장 {op:\'skill_save\', name, command?, description?, instructions, styles?, skeletons?, tables?, images?, source?}',
  "· styles:[{name:'기관 1수준', from:'s0/p5', peers?:false}] — 같은 본문 글머리·기존 스타일·들여쓰기에서 글자 모양을 배운다. 같은 기호의 쓰임이 여럿이면 peers:false로 대표 문단만 고른다. 문단 모양은 같은 글머리 문단들의 최빈값(같으면 대표 문단 값), 언어별 글꼴은 대표 문단의 짝이 그 한글 글꼴 글자의 절반을 넘거나 예시 전체에서 95% 이상 짝인 값이다.",
  "· 선택된 문단의 원본 정의를 쓴다. 번호 시작값과 번호 꼴, 탭, 문단 테두리와 배경도 역할 스타일에 들어가며 들여올 때 그 정의가 참조하는 그림 파일도 함께 옮긴다.",
  "· skeletons:[{name:'장 머리', from:'s0/p16', to?:'s0/p16', use:'본문의 장(Ⅰ·Ⅱ…)을 시작할 때 — 장 번호와 장 제목을 바꿔 쓴다', example?:2}] — 반복할 제목 상자·장 머리 띠·표지 등의 본문 문단 범위. AI가 뼈대와 남길 서식을 고르고, use에 언제 쓸지 적는다. 문서 머리 뼈대는 구역 첫 줄(구역 정의·쪽 번호 같은 조판 부호만 든 줄)부터 잡는다 — 그 줄의 문단 모양(공문서는 흔히 줄 간격 0%)이 새 문서 첫 줄로 간다(첫 줄 다음 문단부터 잡아도 서버가 첫 줄을 붙인다). 서버는 원본의 새 번호·쪽 번호 위치·쪽 시작·감추기·머리말·꼬리말·책갈피와 원본 문서를 가리키는 필드를 뺀다. SKILL.md의 '뺀 조판 부호'에서 필요한 항목을 확인한다. 예를 들어 본문 첫 장에만 code로 시작 번호를 넣고, 새 차례는 toc로 만든다. 예시 2의 범위면 example:2.",
  "· tables:[{name:'예산 표', from:'s0/p13', header_rows?, total_row?, kind?}] — 예시의 표·상자마다 이름(역할)과 그 표 문단(또는 표 열쇠 's0/p13#t0'). 서버가 칸 너비·선(종류·굵기·색)·배경(그러데이션 포함)·줄 높이·세로 정렬·칸 글 모양을 꼴(JSON)로 뽑는다. kind: grid = 줄 수가 바뀌는 자료 표(머리행·본문·합계 줄 — 합계는 끝 줄이 '합계'로 시작하면 저절로), fixed = 장 머리 띠·제목 상자·요약 상자·참고 상자처럼 모양이 정해진 장식 표(생략하면 서버가 고른다). 같은 꼴의 표는 하나만 고른다.",
  // [hwpx-cowork] 2026-12-04 운영 실측(문체부 머리띠): 고정 글·로고가 든 띠를 표 꼴로만 저장해 글이 전달되지 않았다
  "· 고정 글('문화체육관광부'·'보도자료' 같은 기관명·문서 종류)이나 로고가 든 띠·상자는 skeletons(XML 뼈대)로 저장한다 — 표 꼴(tables)은 모양만 담고 글은 담지 않는다. 표 꼴은 줄 수가 바뀌는 자료 표와 글 없는 장식 상자에 쓴다.",
  "· images:[{name:'로고', from:'s0/p2'}] — 서식에 늘 들어가는 그림(기관 로고·상징). 그 그림이 든 문단(여럿이면 's0/p2#2' — 문단 안 n번째). 보도 사진처럼 회차마다 바뀌는 사진은 고르지 않는다.",
  // [hwpx-cowork] 2026-12-04 그림 학습: 고정 그림을 고르기 전에 그림 목록·모음과 다른 예시 대조를 본다(server/mcp2/pictures.js)
  "· 그림을 고르기 전에 read(view='images')(id 없으면 이 문서, id=HWPX 첨부 aid)로 그림 목록·번호 붙은 그림 모음과 다른 예시의 같은 그림(모양·크기 대조 — 문서 길이와 무관)을 본다. 모든 예시에 든 그림이 든 표는 tables(고정 꼴 — 칸 그림째)·skeletons 로 저장한다.",
  '· source: 예시가 이 문서가 아니라 첨부 HWPX 면 그 aid(없으면 지금 문서). styles 의 from 은 그 예시의 주소다.',
  "· slots:[{name:'보도일시', at:'s0/p0/n3', example?:2}] — 지정한 예시에서 회차별 글을 자리 표시로 가린다. 같은 예시에서 같은 자리 이름을 여러 문단에 등록하면 양식 복제 때 그 값을 모두 채운다.",
  "· examples:['a3', …] — 함께 배울 HWP·HWPX를 예시 2–5로 저장한다. styles·tables·images·skeletons·slots에서 example을 생략하면 예시 1이다.",
  "· prompts:[{label:'1쪽 보도자료', text:'1쪽 분량으로 ○○ 행사 보도자료를 써 줘'}, …] — 사람이 [예시 만들기]로 이 skill 을 시험할 예시 요청 2~4개(쪽 수·구성 요소를 밝힌다: 1쪽 · 3쪽 표 포함 · 5쪽 붙임까지). 실제 기관·사람·수치는 쓰지 않는다.",
  "· sentences:[{role:'본문', at:['s0/p5','s0/p9'], example?, note?}] — 문장 본보기(선택, 8역할·역할마다 문단 4개까지): 문체가 잘 드러나는 예시 문단 주소만 고른다. 글은 서버가 가린 예시 사본에서 읽어 묶음에 두고, SKILL.md 에는 싣지 않는다(문서 설정에서 켠 때만 요청에 짧게 붙는다). 사람이 문장(문체)만 배우라고 하면 styles·skeletons·tables·images 없이 {op:'skill_save', name, instructions:<톤앤매너만>, sentences} — 서식 자료 절 없이 저장된다. 있는 skill 에 더하기는 {op:'skill_update', skill, sentences, sentences_source?:'document'|<HWPX 첨부 aid>}(생략하면 저장된 예시에서 읽는다, []는 지움).",
  "· mask:['홍길동', …] — 예시 속 사람 이름 등 개인정보 글. 서버가 묶음의 예시 사본과 지침 글에서 ○ 로 가린다(전화·이메일·주민번호 꼴과 문서 작성자 정보는 서버가 알아서).",
  // [hwpx-cowork] 2026-12-04 운영 실측(문체부·교육부·동대문): 학습이 놓친 관례
  "· 예시의 관례를 SKILL.md 에 적는다: 문단 앞 공백 들여쓰기(예: 본문 문단 앞 빈칸 두 칸 — 글에 그대로 쓴다)·블록(장·항목 묶음) 사이 빈 문단·자동 글머리가 있는 역할(그 역할은 글에 기호를 쓰지 않는다 — 서버가 역할 줄에 '자동 글머리'를 적는다)·쪽 번호 감추기(어느 쪽에서 — 표지 등).",
  "· 예시마다 고유한 역할(날짜·서명·수신처·붙임 머리 등)도 역할 스타일로 저장한다. 예시 2의 문단이면 styles에 example:2와 그 예시의 주소를 준다.",
  '· instructions: SKILL.md 본문 = 톤앤매너(서버가 붙이는 서식 자료를 합쳐 20,000자 이내). 예시 글을 옮겨 적지 않는다 — 쓰는 법을 적는다. 절 제목은 \'## \'. 권하는 절: ## 톤앤매너(문체·끝맺음·글머리 단계별 쓰임·핵심어 굵게·한 문장 길이·숫자·날짜 꼴) · ## 역할과 스타일(역할 ↔ 스타일 ↔ 글머리) · ## 표와 상자(어떤 내용에 어떤 꼴 — 이름은 tables 의 이름) · ## 반드시 쓰는 문구 · ## 문서 뼈대(장 차례·장마다 대략 분량·새 쪽) · ## 쓰는 절차.',
  '· 서버가 SKILL.md 끝에 \'## 예시 자료(서버가 적음)\' 절(용지·쪽 번호·역할 스타일 값 요약·표 꼴·그림 — 쓰는 op 꼴째)을 붙이고 묶음에 agency/looks.json(표 꼴)·agency/images/(그림)·agency/example.hwpx(역할 스타일을 들이는 데 쓰는 예시 사본 — 확인용)를 넣어 요청자의 내 skill 로 저장한다. 같은 이름이 있으면 새 판(앞 판은 남는다). 결과 .skill 은 이 요청의 결과 파일로도 붙는다.',
  '',
  '■ 고치기 {op:\'skill_update\', skill:\'이름\'|\'/명령\'|\'k…\', instructions?(새 본문) | append?:{section:\'반드시 쓰는 문구\', lines:[\'문서 끝에 「끝.」\']} | remove?:{section?, lines[]}, styles?, skeletons?, tables?, images?, source?, slots?, mask?}',
  '· skeletons·tables·images 를 주면 그 목록으로 바꾼다(예시 = 저장된 예시, styles·source 를 함께 주면 그 문서). 주지 않으면 앞 판 그대로.',
  '· 요청자의 내 skill 만(공용·기본 제공은 거절). 새 판으로 저장, 앞 판은 남는다. styles 를 주면 예시를 다시 뜬다(source 또는 지금 문서).',
  '· slots 또는 mask만 주면 저장된 예시 사본에 적용한다. 원본에서 다시 학습할 때는 그 원본에 적용할 slots와 mask도 함께 준다.',
  '· 고쳐 배우기(사람이 고칠 점을 말로 줄 때): 처음부터 다시 배우지 않는다 — 말한 곳만 append·remove·instructions·styles(그 역할만 다시 고르면 전체 styles 를 새로 준다)·prompts 로 고치고 나머지는 앞 판 그대로. examples 를 주면 함께 배울 예시를 그것으로 바꾼다(주지 않으면 앞 판 예시 그대로).',
  '',
  '■ 쓰기(이 skill 이 대화에 쓰이면 .skill 이 문서 첨부로 붙는다 — read(view=\'attachments\')의 aid)',
  '1. 첫 호출: {op:\'styles\', import:{attachment_id:<.skill aid>, resource:\'agency/example.hwpx\'}, apply_now:true}(역할 스타일 정의만 바로 들인다 — 본문은 그대로. 같은 이름이 이미 있으면 그대로 두고 다른 값을 영수증에 알린다 — 묶음 값으로 바꾸려면 import 에 replace:true. 역할 스타일을 define 으로 새로 짓지 않는다 — 값은 묶음에 있다) + SKILL.md \'예시 자료\' 절의 {op:\'paper\', …}·{op:\'page_number\', …} 그대로. insert 의 style 은 다음 호출부터 쓴다.',
  "2. 다음 호출부터 문서 차례대로: 뼈대 = {op:'skeleton', after, attachment_id:<.skill aid>, name:'장 머리', fill:[{find:'뼈대의 예시 글', with:'새 글'}…], edits?:[{table:0, ops:[{op:'insert_rows', row:1, values:[[…]]}]}]} — SKILL.md '뼈대' 절의 이름과 '언제 쓰는지'로 고른다. 뼈대 안 글은 그 절의 글 조각(또는 read_skill_resource 로 뼈대 HWPX 를 읽어)을 find 로 모두 새 글로 바꾼다(글자 모양 그대로 — 바꾸지 않은 글은 예시 글로 남는다). 넣은 뼈대 안 표의 줄·칸·배경은 edits(table_edit 의 ops, table = 뼈대 안 표 차례 0부터 또는 뼈대 표 열쇠)로 같은 제안 안에서 고친다. 뼈대에서 뺀 조판 부호가 필요하면 그 뼈대 안이면 skeleton 의 codes(SKILL.md 에 적힌 꼴 그대로 — 예: 본문 1장 장 머리에만 새 번호로 시작), 다른 자리면 code op 로 넣는다(꼴은 read(view='guide', id='code')).",
  "   표·상자 = {op:'table', after, rows:[[칸 글…]…], look:{attachment_id:<.skill aid>, name:'꼴 이름'}} — 꼴(칸 너비·선·배경·칸 글 모양·새 쪽)은 서버가 입힌다. 고정 꼴(fixed)은 SKILL.md 에 적힌 줄×칸 그대로(덮이는 칸·빈 칸은 ''), 자료 표 꼴(grid)은 줄·열 수를 바꿀 수 있다. header_rows 생략 시 학습한 머리행 수, total_row:true|false로 마지막 줄의 합계 여부를 지정한다. 합칠 칸은 merges(꼴의 합계 줄 병합은 서버가 한다). 단위 줄·표 아래 주석은 unit·notes.",
  "   그림 = {op:'figure', after, attachment_id:<.skill aid>, image:'로고'}(폭·정렬은 예시 그대로). 글 = {op:'insert', after, paragraphs:[{text, style:'<기관> 1수준'}]} — 핵심어 굵게인 역할은 runs:[{text:'□ '}, {text:'핵심어', char:{bold:true}}, {text:' 나머지'}] 와 style 을 함께.",
  '   자리: 같은 after 로 낸 넣기(insert·skeleton·table·figure)는 낸 차례대로 그 뒤에 쌓인다 — 빈 새 문서면 모두 after:\'s0/p0\' 로 문서 차례대로 내면 된다(한 호출에 여러 장을 내도 차례가 지켜진다).',
  "   모르는 모양의 표는 look 을 꼴 JSON 으로 직접 묘사한다(read(view='guide', id='look')). 이미 들어간 표는 table_edit(선·배경 그러데이션·너비·높이)·format(칸 글 모양)으로 고친다.",
  // [hwpx-cowork] 2026-12-04 차례 수준({style, level})·표 칸 안 문단은 모이지 않음(편집기 엔진 규칙 — 실측, 예전 글 '표 칸 안에 있어도 모은다'는 틀렸다)
  "3. 차례(목차)가 서식에 있으면 다른 작업을 다 낸 뒤 {op:'toc', create_if_missing:true, after:<표지 뒤 문단>, collect_styles:['<기관> 장 제목', {style:'<기관> 절 제목', level:2}, …], styles:{title?, level1?, level2?}} — 본문 문단만 모은다(표 칸 안 장 머리 띠의 글은 모이지 않는다). 자세히 read(view='guide', id='toc').",
  '4. SKILL.md 의 \'반드시 쓰는 문구\'·톤앤매너를 확인한다(끝 표시·붙임 꼴·날짜 꼴 등).',
  BORROW_LINE,
  TABLE_WAYS_LINE,
  SOURCE_KEEP_LINE,
  AGENCY_FINISH_LINE,
  AGENCY_LAYOUT_LINE,
  '',
  '로고 그림은 AI 가 바이트를 다루지 않는다 — 묶음의 agency/images 에 있고 figure 의 image 이름으로 서버가 넣는다(첨부 id 와 이름만 쓴다).',
  NO_FILE_LINE,
].join('\n');

const folderOf = (k) => (k.command || k.name || 'skill').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'skill';
const AUTO_HEAD = '## 예시 자료(서버가 적음)';
const stripAuto = (text) => { const t = String(text || ''); const i = t.indexOf(AUTO_HEAD); return (i < 0 ? t : t.slice(0, i)).trimEnd(); };
/**
 * 2026-12-03(2차 실제 실행 뒤): 구성 요소 범위마다 그 범위의 글과 쓰는 꼴 한 줄 — 지침 글에 적힌 범위('s0/p1..s0/p1'·'s0/p13')를 예시 사본에서 읽는다.
 * 모델이 넣은 상자 안 글을 나중에 replace 로 고치려다(대기 제안 안 주소는 아직 문서에 없다) 상자를 버리고 새로 그린 일이 있어, 넣을 때 fill 로 바꾸는 꼴을 적는다
 */
export function partLines(doc, instructions, styles, extras = []) {
  // [hwpx-cowork] 2026-12-03 여러 예시: 범위 앞 '예시2:' 는 extras[0](agency/example-2.hwpx) 의 범위
  const docOf = (n) => (n <= 1 ? doc : extras[n - 2] || null);
  const styleRefs = new Set((styles || []).map((s) => s.from).filter((r) => /^s\d+\/p\d+$/.test(r)));   // 본문 글 문단만(칸 문단 's0/p13/n0' 의 표는 구성 요소다)
  const seen = new Set(); const out = [];
  // 빈칸 수는 그대로(fill 의 find 로 쓴다 — 2026-12-03 강원도: 「▪ 폐  회」 를 한 칸으로 줄여 적어 FILL_NOT_FOUND), 줄바꿈만 빈칸으로
  const parasOf = new Map(); const parasFor = (d) => { if (!parasOf.has(d)) parasOf.set(d, d.paragraphs({ nested: true })); return parasOf.get(d); };
  // [hwpx-cowork] 2026-12-03 표 열쇠('s0/p1#t0')·칸 문단('s0/p0/n1')은 범위가 아니다 — 강원도 실행에서 같은 범위가 두 번씩 적혔다
  for (const m of String(instructions || '').matchAll(/s(\d+)\/p(\d+)(?:\s*(?:\.\.|~|–|-)\s*(?:s(\d+)\/)?p(\d+))?(?![#/\d])/g)) {
    const si = Number(m[1]); const a = Number(m[2]); const b = m[4] != null && (m[3] == null || Number(m[3]) === si) ? Number(m[4]) : a;
    const lo = Math.min(a, b); const hi = Math.max(a, b);
    const exN = Number(/예시\s*(\d+)\s*[:：]?\s*$/.exec(String(instructions).slice(Math.max(0, m.index - 10), m.index))?.[1] || 1);
    const exDoc = docOf(exN); if (!exDoc) continue;
    const resource = exN <= 1 ? EXAMPLE_RESOURCE : exampleResource(exN); const tag = exN <= 1 ? '' : `예시${exN} `;
    // 2026-12-03 상한은 범위 수(예전 줄 수 30 — 교육부 기본계획 skill 은 구성 요소 11개째에서 끊겨 절 요약·참고 머리·자료 표가 빠졌다)
    const key = `${exN}/${si}/${lo}/${hi}`; if (seen.has(key) || seen.size >= 60) continue;
    if (exN <= 1 && lo === hi && styleRefs.has(`s${si}/p${lo}`)) continue;   // 역할 스타일의 예시 문단(글 문단)은 구성 요소가 아니다
    const sec = exDoc.sections[si]; if (!sec || !sec.bodyParas[hi]) continue;
    seen.add(key);   // [hwpx-cowork] 2026-12-03 실제로 소개하는 범위만 센다.
    const xml = sec.xml.slice(sec.bodyParas[lo].start, sec.bodyParas[hi].end);
    const tables = (xml.match(/<hp:tbl\b/g) || []).length; const pictures = (xml.match(/<hp:pic\b/g) || []).length;
    const inRange = (ref) => { const mm = /^s(\d+)\/p(\d+)/.exec(ref); return mm && Number(mm[1]) === si && Number(mm[2]) >= lo && Number(mm[2]) <= hi; };
    // [hwpx-cowork] 2026-12-03 범위 안 글을 모두(fill 의 find 로 그대로 쓰게 — 60개·글마다 60자까지). 강원도 실행에서 모델이 칸 글을 보려고 7.8MB 예시를 문서 첨부로 내보냈다
    const all = [...new Set(parasFor(exDoc).filter((p) => inRange(p.ref) && p.text.trim()).map((p) => p.text.trim()))];
    // [hwpx-cowork] 2026-12-03 find를 원문 일부로 만들면 바꾼 뒤 나머지 예시 글이 남는다. 완전한 칸 글만 예로 싣는다.
    const texts = all.filter(t => !/[\r\n]/.test(t) && [...t].length <= 60).slice(0, 60);
    const range = `from:'s${si}/p${lo}', to:'s${si}/p${hi}'`;
    const first = texts[0] ? `, fill:[{find:'${texts[0].replace(/['\\]/g, ch => '\\' + ch)}', with:'<새 글>'}]` : '';
    const examples = texts.map(t => `「${t}」`).join(' ');
    const omitted = all.length - texts.length;
    const detail = [examples, omitted ? `긴 글·추가 문단 ${omitted}개는 예시에서 확인` : ''].filter(Boolean).join(' · ');
    out.push(`- ${tag}s${si}/p${lo}..s${si}/p${hi}(${[tables ? `표 ${tables}` : '', pictures ? `그림 ${pictures}` : ''].filter(Boolean).join(' · ') || '글'}): ${detail || '(글 없음)'}`);
    out.push(`  → 그대로 넣기: insert_document {after, attachment_id:<이 skill 첨부>, resource:'${resource}', ${range}${first}}`);
    if (lo === hi && tables === 1 && !pictures) out.push(`  → 같은 모양 새 표: table {after, like:{attachment_id:<이 skill 첨부>, resource:'${resource}', table:'s${si}/p${lo}'}, rows:[[…]…]}`);
  }
  return out;
}

/**
 * [hwpx-cowork] 2026-12-03 예시의 용지·여백(구역마다) → paper op 꼴. 운영 실험(경기도 보도자료)에서 새 문서 기본 여백(좌우 30mm)이 남아 168mm 머리 표가
 * 150mm 글 폭을 넘었다 — 값은 서버가 예시에서 읽어 적고 AI 는 이 op 를 그대로 낸다(paper op 는 mm → HWPUNIT 반올림, 소수 셋째 자리면 같은 값으로 돌아온다)
 */
const HU_MM = 7200 / 25.4;
const mmOf = (hu) => Math.round(Number(hu) / HU_MM * 1000) / 1000;
export function paperOf(doc) {
  const attrs = (xml, tag) => { const m = new RegExp(`<${tag}\\b[^>]*>`).exec(xml); return m ? Object.fromEntries([...m[0].matchAll(/\s([\w:]+)="([^"]*)"/g)].map((x) => [x[1], x[2]])) : null; };
  return doc.sections.map((sec, section) => {
    // [hwpx-cowork] 2026-12-03 용지의 margin만 읽고 명시한 0도 옮겨 대상 문서의 제본 여백을 지운다.
    const pageXml = /<hp:pagePr\b[\s\S]*?<\/hp:pagePr>/.exec(sec.xml)?.[0] || '';
    const page = attrs(pageXml, 'hp:pagePr'); const margin = attrs(pageXml, 'hp:margin');
    if (!page || !margin) return null;
    const op = { op: 'paper', section, width_mm: mmOf(page.width), height_mm: mmOf(page.height), orientation: page.landscape === 'NARROWLY' ? 'landscape' : 'portrait',
      margins: Object.fromEntries(['left', 'right', 'top', 'bottom', 'header', 'footer', 'gutter'].filter((k) => margin[k] != null).map((k) => [k, mmOf(margin[k])])) };
    return op;
  }).filter(Boolean);
}
/** [hwpx-cowork] 2026-12-03 예시의 쪽 번호(구역마다 hp:pageNum) → page_number op 꼴(교육부 기본계획: 아래 가운데 '- 1 -') */
export function pageNumbersOf(doc) {
  const POS = new Set(['NONE', 'TOP_LEFT', 'TOP_CENTER', 'TOP_RIGHT', 'BOTTOM_LEFT', 'BOTTOM_CENTER', 'BOTTOM_RIGHT', 'OUTSIDE_TOP', 'OUTSIDE_BOTTOM', 'INSIDE_TOP', 'INSIDE_BOTTOM']);
  const FMT = new Set(['DIGIT', 'CIRCLED_DIGIT', 'ROMAN_CAPITAL', 'ROMAN_SMALL', 'LATIN_CAPITAL', 'LATIN_SMALL']);
  return doc.sections.map((sec, section) => {
    const m = /<hp:pageNum\b[^>]*>/.exec(sec.xml); if (!m) return null;
    const a = (k) => (new RegExp(`\\s${k}="([^"]*)"`).exec(m[0]) || [])[1];
    const pos = a('pos'); const fmt = a('formatType'); const side = a('sideChar');
    if (!POS.has(pos)) return null;
    // [hwpx-cowork] 2026-12-03 구역마다 이어 매기기(0)와 시작 번호, 빈 장식 문자도 원본에서 읽는다.
    const start = /<hp:startNum\b[^>]*\spage="(\d+)"/.exec(sec.xml)?.[1];
    const sideChar = side == null ? null : decodeEntities(side);
    return { op: 'page_number', section, position: pos, ...(FMT.has(fmt) ? { format: fmt } : {}), ...(sideChar != null && sideChar.length <= 1 ? { side_char: sideChar } : {}), ...(start != null && Number(start) <= 65535 ? { start: Number(start) } : {}) };
  }).filter(Boolean);
}
const pageNumberLine = (op) => `{op:'page_number', section:${op.section}, position:'${op.position}'${op.format ? `, format:'${op.format}'` : ''}${op.side_char != null ? `, side_char:${JSON.stringify(op.side_char)}` : ''}${op.start != null ? `, start:${op.start}` : ''}}`;
const paperShown = (p) => { const v = pageSetupValue(p); return v ? pageSetupLabel(v) : '예시 값'; };
const paperLine = (op) => `{op:'paper', section:${op.section}, width_mm:${op.width_mm}, height_mm:${op.height_mm}, orientation:'${op.orientation}', margins:{${Object.entries(op.margins).map(([k, v]) => `${k}:${v}`).join(', ')}}}`;

/**
 * 고정 꼴의 rows 뼈대 — SKILL.md 의 쓰는 꼴 예. 글 칸은 예시(가린 사본)의 짧은 고정 글(기관명·문서 종류 — 20자 이하, 숫자 없음)을 그대로, 회차마다 바뀔 글은 '…', 나머지 ''.
 * [hwpx-cowork] 2026-12-04 문체부 머리띠 실측: rows 힌트가 ['…','…',''] 라 고정 글('문화체육관광부')이 전달되지 않았다 → 고정 글은 실제 글을 적는다(textAt = 'r0c0' → 예시 칸 글)
 */
const FIXED_TEXT_MAX = 20;
function fixedRows(look, textAt = () => null) {
  const text = new Set((look.text_cells || []).map((x) => x.at));
  const shown = (at) => {
    const t = String(textAt(at) ?? '').replace(/\s+/g, ' ').trim();
    return t && [...t].length <= FIXED_TEXT_MAX && !/\d/.test(t) ? t : '…';
  };
  return '[' + Array.from({ length: look.rows }, (_, r) => '[' + Array.from({ length: look.cols }, (_, c) => {
    const v = look.cells?.[r]?.[c] && text.has(`r${r}c${c}`) ? shown(`r${r}c${c}`) : '';
    return `'${v.replace(/['\\]/g, (ch) => '\\' + ch)}'`;
  }).join(',') + ']').join(',') + ']';
}
/** [hwpx-cowork] 2026-12-04 역할 스타일의 자동 글머리·번호(문단 모양 heading) → SKILL.md 역할 줄의 꼬리 — 그 역할은 글에 기호·번호를 쓰지 않는다(교육부 실측 '- -') */
function headingNote(h) {
  if (!h || !h.type || h.type === 'NONE') return '';
  if (h.type === 'BULLET') return h.char && !h.image ? `자동 글머리 '${h.char}' — 글에 쓰지 않는다` : '자동 글머리(그림) — 글에 기호를 쓰지 않는다';
  if (h.type === 'NUMBER') return `자동 번호${h.format ? `(${h.format})` : ''} — 글에 번호를 쓰지 않는다`;
  return `개요 번호 ${h.level || 1}수준 — 글에 번호를 쓰지 않는다`;
}
export function roleHeading(doc, name) {
  try { const st = namedStyle(doc, name); return st ? headingNote(styleHeading(doc, st)) : ''; } catch { return ''; }
}
function styleLine(s) {
  const bits = [s.font && s.sizePt ? `${s.font} ${s.sizePt}pt` : '', s.bold ? '굵게' : '', s.emphasis === 'bold' ? '핵심어 굵게(runs)' : '', s.peers > 1 ? `같은 글머리 ${s.peers}문단에서` : '', s.heading || ''].filter(Boolean);
  return `「${s.name}」 ← ${s.example > 1 ? `예시 ${s.example} ` : ''}${s.from}${bits.length ? `(${bits.join(' · ')})` : ''}`;
}
function autoSection(styles, example, { paper = [], shrunk = 0, pageNums = [], extras = [], analyzed = [], writingRoles = [], slots = [], prompts = [], macros = [], tables = [], images = [], skeletons = [] } = {}) {
  const out = [AUTO_HEAD, `- 묶음 안 예시: \`${EXAMPLE_RESOURCE}\`(${Math.round(example.length / 1024)}KB) — 역할 스타일을 들이는 데(styles import)·사람의 확인·뼈대로 두지 않은 범위를 그대로 넣을 때(insert_document {resource, from, to, fill}) 쓴다.`];
  if (extras.length) out.push(`- 함께 배운 예시 ${extras.length}개: ${extras.map((x) => `\`${exampleResource(x.n)}\`(예시 ${x.n})`).join(' · ')}. 용지·쪽 번호는 예시 1 기준. 예시별 관찰: \`agency/manifest.json\`의 analysis.`);
  if (paper.length) {
    // [hwpx-cowork] 2026-12-04 사람에게는 한/글 화면 값(20·15·10mm, A4), op 는 예시 HWPUNIT 이 그대로 돌아오는 소수 셋째 자리 mm(사용자 질문 '19.999 로 학습해야 할 이유')
    out.push(`- 용지·여백(예시 그대로 — 한/글 표시 ${paperShown(paper[0])}). 새 문서에 쓸 때 첫 edit 호출에 스타일 들여오기와 함께 아래 op 를 그대로 낸다 — mm 소수 셋째 자리는 예시의 HWPUNIT(1/7200인치)을 그대로 되살리는 값이라 20·15·10 으로 바꾸지 않는다(15mm·10mm 로 셈하면 1HWPUNIT 어긋난다): ${paperLine(paper[0])}`);
    for (const p of paper.slice(1)) out.push(`  · 구역 ${p.section + 1}(문서에 그 구역이 있을 때만 — 한/글 표시 ${paperShown(p)}): ${paperLine(p)}`);
    // 2026-12-03 구역이 여럿(교육부 기본계획: 본문 세로 + 참고 가로)이면 나누는 법도 — 구역 나누기는 그 앞 문단 주소로
    if (paper.length > 1) out.push(`  · 예시는 구역 ${paper.length}개다 — 그 구역에 들 내용을 넣은 뒤 {op:'split_section', before_ref:'<그 구역 첫 문단>'} 로 나누고 위 구역 용지를 낸다(가로 쪽 등).`);
  }
  for (const n of pageNums) { const v = pageNumberValue(n); out.push(`- 쪽 번호(예시 구역 ${n.section + 1} 그대로${v ? ' — ' + pageNumberLabel(v) : ''}): ${pageNumberLine(n)}`); }
  for (const example of analyzed) {
    const sections = example.sections.items.filter(s => s.headers || s.footers || s.master_pages).map(s => s.section);
    if (!sections.length) continue;
    const from = sections.length === 1 ? sections[0] : '<예시 구역>';
    out.push(`- 예시 ${example.n}의 머리말·꼬리말·바탕쪽(구역 ${sections.join('·')})을 쓸 때: {op:'section', section:<대상 구역>, page_parts_from:{attachment_id:<이 skill 첨부>, resource:'${exampleResource(example.n)}', section:${from}}}. 구역은 0부터 센다.`);
  }
  if (styles.length) out.push(`- 역할 스타일(styles import 로 들인다 — 값은 서버가 예시에서 읽었다): ${styles.map(styleLine).join(' · ')}`);
  const outlines = new Set();
  for (const s of styles) {
    const from = /^s(\d+)\//.exec(s.from);
    if (!from || !s.heading?.startsWith('개요 번호 ')) continue;
    outlines.add(`{op:'section', section:<대상 구역>, outline_from:{attachment_id:<이 skill 첨부>, resource:'${exampleResource(s.example || 1)}', section:${Number(from[1])}}}`);
  }
  if (outlines.size) out.push(`- 역할이 구역의 개요 번호를 따를 때 해당 예시 구역의 번호 꼴도 함께 가져온다. 대상 구역은 0부터 센다. ${[...outlines].join(' · ')}`);
  for (const n of new Set(styles.map(s => s.example || 1))) {
    if (n <= 1) continue;
    out.push(`- 예시 ${n}의 역할 스타일 들이기: {op:'styles', import:{attachment_id:<이 skill 첨부>, resource:'${exampleResource(n)}'}, apply_now:true}`);
  }
  // [hwpx-cowork] 2026-12-03 언어별 글꼴(사용자 결정 — 예시 전체에서 늘 같은 짝일 때만 따로)
  // [hwpx-cowork] 2026-12-04 판정된 언어 슬롯을 모두 설명한다.
  const langs = { latin: '영문', hanja: '한자', japanese: '일어', other: '외국어', symbol: '기호', user: '사용자' };
  const pairs = new Set();
  for (const s of styles) for (const [lang, v] of Object.entries(s.languages || {})) pairs.add(`${s.font} 글자의 ${langs[lang] || lang}은 ${v.face}(예시 전체 ${Math.round(v.share * 100)}%)`);
  if (pairs.size) out.push(`- 언어별 글꼴: ${[...pairs].join(' · ')}`);
  out.push(`- ${BORROW_LINE}`, `- ${TABLE_WAYS_LINE}`, `- ${SOURCE_KEEP_LINE}`);
  if (writingRoles.length) out.push('- 역할별 작성 관례(예시별 관찰과 근거 주소). 새 글의 앞 공백·끝 문장부호는 insert 문단의 writing:{attachment_id:<이 skill 첨부>, role, example?, fields?}, 새 표 주석의 끝 문장부호는 table의 notes_writing:{attachment_id, role, example?}으로 적용한다. 명시한 날짜에 writing.dates:[{find:"{{날짜}}",date:"2028-02-29"}]를 쓸 수 있다. 글머리와 끝맺음은 새 글을 쓸 때 문맥과 함께 참고한다.', ...writingRoleLines(writingRoles));
  if (slots.some(slot => slot?.type === 'date')) out.push('- 날짜 자리의 배운 표기는 agency/manifest.json에 있다. 양식 복제에서 그 자리에 {date:"2028-02-29"} 또는 월 단위 {date:"2028-02"}를 주면 예시의 표기로 채운다. 문자열을 주면 입력한 글을 그대로 쓴다.');
  if (slots.some(slot => isAgencyFieldSlot(slot?.at))) out.push('- 누름틀 주소와 등록 이름은 agency/manifest.json의 slots에서 확인한다. 양식 복제의 fields 또는 insert_document의 fill에서 등록 이름을 사용한다.');
  // [hwpx-cowork] 2026-12-04 XML 뼈대(사용자 지시): 이름·언제 쓰는지·구성·글 조각(fill 의 find)·뺀 조판 부호(반복해 넣으면 안 되는 것 — code op 로 필요한 곳에만)
  if (skeletons.length) {
    out.push("- 뼈대(XML — 서버가 그대로 끼운다. 글은 fill 로 바꾼다):");
    for (const k of skeletons) {
      const parts = [`문단 ${k.paragraphs}`, ...(k.tables ? [`표 ${k.tables}`] : []), ...(k.pictures ? [`그림 ${k.pictures}`] : [])].join(' · ');
      out.push(`  · 「${k.name}」 — ${k.use} (${parts}${k.example > 1 ? ` · 예시 ${k.example}` : ''}${k.lead ? ` · 구역 첫 줄(조판 부호 줄, 줄 간격 ${k.lead}) 포함 — 문서·구역 맨 앞에 넣는다` : ''}) → {op:'skeleton', after, attachment_id:<이 skill 첨부>, name:'${k.name}', fill:[{find, with}…]}`);
      if (k.slots?.length) out.push(`    등록 자리: ${[...new Set(k.slots.map(s => `{{${s.name}}}`))].join(' · ')}. 묶음의 agency/manifest.json에서 뼈대 안 주소를 확인한다.`);
      if (k.texts?.length) out.push(`    글 조각(find 로 바꾼다): ${k.texts.map((t) => `「${t}」`).join(' ')}`);
      // [hwpx-cowork] 2026-12-04 이름·머리말에 따옴표가 있어도 복사할 수 있는 JSON을 싣는다. 출처에 묶인 필드에는 복원을 안내하지 않는다.
      if (k.stripped?.length) out.push(`    뺀 조판 부호: ${k.stripped.join(' · ')}${k.restore?.length ? ` → 필요한 곳에만 복원. 이 뼈대 안 같은 자리는 skeleton 의 codes:${JSON.stringify(k.restore)}, 다른 자리는 code op` : ''}`);
    }
  }
  if (tables.length) {
    out.push("- 표 꼴(look — 서버가 예시 표에서 뽑은 JSON: 칸 너비·선·배경·줄 높이·칸 글 모양. 표·상자는 이것으로 새로 그린다):");
    for (const t of tables) {
      const how = t.kind === 'fixed' ? `rows:${t.rows || '[[…]]'}` : `rows:[[머리행…], [칸 글…]…], header_rows:${t.header_rows ?? 1}`;
      // [hwpx-cowork] 2026-12-04 예시 표 주소 — 같은 구조면 like:{…, table:'<이 주소>'}(표 만들기 ①)
      out.push(`  · 「${t.name}」 ${t.summary} · 예시 표 ${t.from}${t.example > 1 ? ` (예시 ${t.example}, like.resource:'${exampleResource(t.example)}')` : ''}${t.note ? ` — ${t.note}` : ''} → {op:'table', after, ${how}, look:{attachment_id:<이 skill 첨부>, name:'${t.name}'}}`);
    }
  }
  if (images.length) {
    out.push('- 그림(묶음 agency/images — 서버가 넣는다):');
    for (const im of images) {
      const where = im.align ? ` · ${im.align === 'CENTER' ? '가운데' : im.align === 'RIGHT' ? '오른쪽' : '왼쪽'}` : '';
      const inTable = tables.filter((t) => (t.pictures || []).includes(im.name)).map((t) => t.name);
      out.push(`  · 「${im.name}」 ${im.width_mm}×${im.height_mm}mm${where}${im.note ? ` — ${im.note}` : ''}${inTable.length ? ` — 「${inTable.join('」·「')}」 꼴의 칸 안에 있다(그 꼴로 표를 넣으면 서버가 함께 넣는다)` : ` → {op:'figure', after, attachment_id:<이 skill 첨부>, image:'${im.name}'}`}`);
    }
  }
  if (macros.length) out.push('- 편집기 매크로 메뉴의 단추', ...macros.map(m => '  - ' + m.name));
  out.push(`- ${FILL_LINE}`);
  out.push(`- ${AGENCY_FINISH_LINE}`, `- ${AGENCY_LAYOUT_LINE}`);
  out.push('- 차례: 같은 after 로 낸 넣기(insert·skeleton·table·figure)는 낸 차례대로 쌓인다 — 문서 차례대로 낸다(한 호출에 여러 장을 내도 된다).');
  out.push("- 보고 고치기: 마지막 edit 뒤 read(view='preview') 로 첫 쪽·표가 든 쪽을 보고(대기 중이면 status:'pending') 예시와 다른 곳(겹친 글머리 '- -'·줄바꿈·빠진 로고)을 고친다. 글머리 겹침은 read(view='text') 의 ⟪자동 …⟫ 표지로도 보인다.");   // [hwpx-cowork] 2026-12-04 검토 보기
  out.push(`- ${NO_FILE_LINE}`);
  // [hwpx-cowork] 2026-12-03 예시 요청 — 사람이 [예시 만들기]로 이 skill 을 시험하는 글(쪽 수·구성 요소를 밝힘)
  if (prompts.length) out.push('', '## 예시 요청(사람이 [예시 만들기]로 시험)', ...prompts.map((p) => `- ${p.label}: ${p.text}`));
  return out.join('\n');
}

/** 섹션(## 제목) 안에 줄 더하기 / 줄 지우기 */
export function editSections(text, { append, remove } = {}) {
  let t = String(text || '').replace(/\r\n/g, '\n');
  const find = (sec) => { const lines_ = t.split('\n'); const i = lines_.findIndex((l) => l.replace(/^#+\s*/, '').trim() === sec && /^##\s/.test(l)); return { lines_, i }; };
  if (append) {
    const { lines_, i } = find(append.section);
    const add = append.lines.map((l) => (/^\s*[-*·]/.test(l) ? l : `- ${l}`));
    if (i < 0) t = `${t.trimEnd()}\n\n## ${append.section}\n${add.join('\n')}`;
    else {
      let j = i + 1; while (j < lines_.length && !/^##\s/.test(lines_[j])) j++;
      while (j > i + 1 && !lines_[j - 1].trim()) j--;
      lines_.splice(j, 0, ...add); t = lines_.join('\n');
    }
  }
  if (remove) {
    const norm = (l) => l.replace(/^\s*[-*·]\s*/, '').trim();
    const drop = new Set(remove.lines.map(norm));
    const { lines_, i } = remove.section ? find(remove.section) : { lines_: t.split('\n'), i: -1 };
    let end = lines_.length; let start = 0;
    if (remove.section) { if (i < 0) throw Object.assign(new Error(`절 「${remove.section}」 이 없습니다`), { code: 'NO_SECTION' }); start = i + 1; end = i + 1; while (end < lines_.length && !/^##\s/.test(lines_[end])) end++; }
    t = lines_.filter((l, k) => !(k >= start && k < end && drop.has(norm(l)))).join('\n');
  }
  return t;
}

/** 남길 본문 문단(구역·차례): 역할 스타일의 예시 문단 + 지침 글에 적힌 범위 's0/p1..s0/p3'·'s0/p1..p3'·'s0/p5' */
export function keepParagraphs(styles, instructions) {
  const keep = new Set();
  for (const s of styles) { const m = /^s(\d+)\/p(\d+)/.exec(s.from); if (m) keep.add(`${m[1]}/${m[2]}`); }
  for (const m of String(instructions || '').matchAll(/s(\d+)\/p(\d+)(?:\s*(?:\.\.|~|–|-)\s*(?:s(\d+)\/)?p(\d+))?/g)) {
    const si = m[1]; const a = Number(m[2]); const b = m[4] != null && (m[3] == null || m[3] === si) ? Number(m[4]) : a;
    for (let i = Math.min(a, b); i <= Math.max(a, b) && i - Math.min(a, b) < 500; i++) keep.add(`${si}/${i}`);
  }
  return keep;
}
/** keep 밖 본문 문단의 그림(<hp:pic>)을 걷고 안 쓰는 그림 파일을 거둔다 → 걷은 그림 수 */
export function dropPicturesOutside(doc, keep) {
  let n = 0;
  doc.sections.forEach((sec, si) => {
    const paras = sec.bodyParas; let xml = ''; let last = 0;
    paras.forEach((p, i) => {
      if (keep.has(`${si}/${i}`)) return;
      const body = sec.xml.slice(p.start, p.end);
      const next = body.replace(/<hp:pic\b[\s\S]*?<\/hp:pic>/g, () => { n++; return ''; });
      if (next !== body) { xml += sec.xml.slice(last, p.start) + next.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, ''); last = p.end; }
    });
    if (last) sec.load(xml + sec.xml.slice(last));
  });
  const hpf = doc.container.getText('Contents/content.hpf') || '';
  for (const m of hpf.matchAll(/<opf:item\b[^>]*\bid="([^"]+)"[^>]*\bhref="BinData\/[^"]+"/g)) doc.removeUnusedBinary(m[1]);
  return n;
}

/** 회색 자리 그림(PNG 8×8) — 사진 자리·크기는 그대로 두고 무게만 던다 */
function placeholderPng() {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'ascii'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(8, 0); ihdr.writeUInt32BE(8, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array(8).fill(0xd9)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/**
 * [hwpx-cowork] 2026-12-03(서울시 보도자료 — 사진 붙임까지 구성 요소로 고르니 범위 밖 그림을 걷어도 21MB): 그래도 한도를 넘으면 큰 그림(사진, minBytes 넘는 것)의
 * 그림 파일만 회색 자리 그림으로 바꾼다 — 그림 개체(자리·크기·캡션)는 그대로라 넣으면 같은 모양, 로고 같은 작은 그림은 그대로. 사진은 서식이 아니라 내용이다
 * → 바꾼 그림 수
 */
export function shrinkLargePictures(doc, minBytes = 256 * 1024) {
  // [hwpx-cowork] 2026-12-03 BinData에는 OLE도 있다. 기존 PNG나 같은 파일을 가리키는 다른 매니페스트 항목을 덮어쓰지 않는다.
  const name = 'Contents/content.hpf', hpf = doc.container.getText(name) || '';
  const items = scan(hpf).filter(t => t.name === 'opf:item' && t.attrStart != null);
  const converted = new Map(), keep = new Set(), edits = [];
  const png = placeholderPng();
  for (const t of items) {
    const href = attr(hpf, t, 'href') || '', mime = attr(hpf, t, 'media-type') || '';
    if (!href.startsWith('BinData/') || !/^image\/(?:png|jpe?g|bmp|gif|tiff?|webp)$/i.test(mime) || (doc.container.getBytes(href)?.length || 0) <= minBytes) {
      keep.add(href); continue;
    }
    if (!converted.has(href)) {
      let i = 0, next;
      do { next = href + '.preview' + (i++ || '') + '.png'; } while (doc.container.has(next));
      doc.container.setBytes(next, png);
      converted.set(href, next);
    }
    edits.push({ start: t.start, end: t.end, insert: hpf.slice(t.start, t.end)
      .replace(/(\shref=)(["'])[^"']*\2/, (_, prefix) => prefix + '"' + escapeAttr(converted.get(href)) + '"')
      .replace(/(\smedia-type=)(["'])[^"']*\2/, '$1"image/png"') });
  }
  if (edits.length) doc.container.setText(name, applyEdits(hpf, edits));
  for (const href of converted.keys()) if (!keep.has(href)) doc.container.remove(href);
  return converted.size;
}

/**
 * [hwpx-cowork] 2026-12-03 칸 자리(slots): 그 문단의 글을 {{이름}} 하나로(첫 글 덩어리 모양, 나머지 덩어리는 비움). 쓸 때 fill:[{find:'{{이름}}', with}] 로 채운다.
 * 회차마다 바뀌는 칸(제목·날짜·담당·연락처·요약)의 예시 글이 묶음에 남지 않고, 글 찾기(빈칸·글자 모양 나뉨)에 기대지 않는다 → 넣은 자리 수
 */
export function setSlots(doc, slots = []) {
  let n = 0;
  for (const s of slots) {
    let r; try { r = doc.resolve(s.at); } catch { throw Object.assign(new Error(`칸 자리 ${s.name} 의 문단 ${s.at} 이 예시에 없습니다`), { code: 'NO_PARAGRAPH' }); }
    const { sec, p } = r; const body = sec.xml.slice(p.start, p.end);
    if ((body.match(/<hp:p\b/g) || []).length !== 1) throw Object.assign(new Error(`칸 자리 ${s.name}(${s.at}) 는 글 문단이어야 합니다 — 표·상자를 든 문단이 아니라 그 칸 안 문단(s0/p0/n3 꼴)`), { code: 'BAD_SLOT' });
    // [hwpx-cowork] 2026-12-03 자리 이름의 &와 빈 run도 유효한 HWPX 글 요소로 저장한다.
    const placeholder = `{{${s.name}}}`;
    if (Section.text(p) === placeholder) continue;
    const mark = escapeText(placeholder); let first = true;
    let next = body.replace(/<hp:t\b[^>]*\/>|<hp:t\b[^>]*>([\s\S]*?)<\/hp:t>/g, (whole, inner) => { if (first) { first = false; return `<hp:t>${mark}</hp:t>`; } return inner == null || !inner.length ? whole : '<hp:t></hp:t>'; });
    if (first) {
      const run = p.runs.at(-1);
      if (!run) next = next.replace(/<\/hp:p>$/, () => `<hp:run charPrIDRef="0"><hp:t>${mark}</hp:t></hp:run></hp:p>`);
      else if (run.selfclose) next = body.slice(0, run.start - p.start) + body.slice(run.start - p.start, run.end - p.start - 2) + `><hp:t>${mark}</hp:t></hp:run>` + body.slice(run.end - p.start);
      else next = body.slice(0, run.end - p.start - '</hp:run>'.length) + `<hp:t>${mark}</hp:t>` + body.slice(run.end - p.start - '</hp:run>'.length);
    }
    if (next === body) continue;
    sec.load(sec.xml.slice(0, p.start) + next.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '') + sec.xml.slice(p.end));
    n++;
  }
  return n;
}
const PHONE_RE = /(?<![\d-])0\d{1,2}[-)\s.]?\d{3,4}[-\s.]\d{4}(?![\d-])/g;
// [hwpx-cowork] 2026-12-04 구분 기호 없는 국내 휴대전화도 연락처다. 다른 긴 숫자의 일부를 고르지 않는다.
const MOBILE_RE = /(?<!\d)01[016789]\d{7,8}(?!\d)/g;
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const RRN_RE = /(?<!\d)\d{6}-[1-4]\d{6}(?!\d)/g;
// [hwpx-cowork] 2026-12-03 지침과 문단에 같은 규칙을 쓴다. 문단에서는 일치한 위치만 고쳐 나뉜 run의 서식을 지킨다.
function personalMatches(text, names) {
  const hits = [];
  const add = (start, value, masked) => hits.push({ start, end: start + value.length, insert: masked });
  for (const m of text.matchAll(RRN_RE)) add(m.index, m[0], '000000-0000000');
  for (const m of text.matchAll(PHONE_RE)) add(m.index, m[0], m[0].replace(/\d/g, '0'));
  for (const m of text.matchAll(MOBILE_RE)) add(m.index, m[0], '0'.repeat(m[0].length));
  for (const m of text.matchAll(EMAIL_RE)) add(m.index, m[0], '○○○@○○○');
  for (const name of new Set(names.filter(Boolean))) {
    for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + name.length)) add(i, name, '○'.repeat([...name].length));
  }
  const spans = [];
  for (const hit of hits.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const prev = spans.at(-1);
    if (!prev || prev.end <= hit.start) spans.push(hit);
    else if (hit.end > prev.end) { prev.end = hit.end; prev.insert = '○'.repeat([...text.slice(prev.start, prev.end)].length); }
  }
  return spans;
}
export function maskText(text, names = []) {
  return applyEdits(String(text), personalMatches(String(text), names));
}

function maskParagraphs(sec, names) {
  const edits = [], changedTexts = new Set();
  for (const p of sec.paras) {
    const text = p.chars.map(c => c.ch).join('');
    const hits = personalMatches(text, names);
    let offset = 0, ci = 0;
    for (const hit of hits) {
      while (offset < hit.start) offset += p.chars[ci++].ch.length;
      const masked = [...hit.insert];
      for (let i = 0; offset < hit.end; i++) {
        const c = p.chars[ci++]; offset += c.ch.length;
        const replacement = offset === hit.end ? masked.slice(i).join('') : masked[i] || '';
        if (replacement !== c.ch) {
          edits.push({ start: c.raw[0], end: c.raw[1], insert: escapeText(replacement) });
          changedTexts.add(c.t);
        }
      }
    }
  }
  if (edits.length) sec.load(applyEdits(sec.xml, edits));
  return changedTexts.size;
}

// [hwpx-cowork] 2026-12-04 책갈피 이름·링크의 Path/Command·도형 설명은 hp:t 밖에 있다.
// 필드 Command의 wstring 길이(UTF-16)를 보존하고, 같은 이름을 참조하는 다른 필드에도 같은 가리기를 적용한다.
export function maskFixedLength(value, names) {
  return applyEdits(value, personalMatches(value, names).map(h => ({
    ...h, insert: h.insert.slice(0, h.end - h.start).padEnd(h.end - h.start, '○'),
  })));
}
function maskControlData(sec, names) {
  const xml = sec.xml, edits = [], stack = [];
  const masked = value => maskFixedLength(value, names);
  for (const t of sec.tokens) {
    if (t.type === 'close') { stack.pop(); continue; }
    if (t.type === 'text' && ['hp:stringParam', 'hp:shapeComment'].includes(stack.at(-1))) {
      const value = decodeEntities(xml.slice(t.start, t.end)), safe = masked(value);
      if (safe !== value) edits.push({ start: t.start, end: t.end, insert: escapeText(safe) });
    }
    if (t.type !== 'open' && t.type !== 'selfclose') continue;
    if (t.type === 'open') stack.push(t.name);
    const tag = xml.slice(t.start, t.end);
    const next = tag.replace(/(\s(name|href|metaTag|sideChar|userChar|prefixChar|suffixChar)\s*=\s*)(["'])([\s\S]*?)\3/g, (all, key, name, quote, raw) => {
      if (name === 'name' && !['hp:bookmark', 'hp:fieldBegin'].includes(t.name)) return all;
      const value = decodeEntities(raw), safe = masked(value);
      return safe === value ? all : key + '"' + escapeAttr(safe) + '"';
    });
    if (next !== tag) edits.push({ start: t.start, end: t.end, insert: next });
  }
  if (edits.length) sec.load(applyEdits(xml, edits));
  return edits.length;
}

// [hwpx-cowork] 2026-12-04 예시 사본에는 본문 밖의 부가 XML도 남는다. 글·주석·연락처 속성만 가려 패키지 참조를 지킨다.
function maskAuxiliaryXml(doc, file, names) {
  const xml = doc.container.getText(file);
  if (!xml || xml.includes('\0') || /^\uFEFF?<\?xml\s+[^?]*encoding\s*=\s*["'](?!utf-?8["'])/i.test(xml)) return 0;
  const edits = [];
  for (const t of scan(xml)) {
    const raw = xml.slice(t.start, t.end);
    let next = raw;
    if (t.cdata || (t.type === 'other' && raw.startsWith('<!--'))) {
      const start = t.cdata ? 9 : 4, end = raw.length - 3;
      next = raw.slice(0, start) + maskFixedLength(raw.slice(start, end), names) + raw.slice(end);
    } else if (t.type === 'text') {
      const value = decodeEntities(raw), safe = maskFixedLength(value, names);
      if (safe !== value) next = escapeText(safe);
    } else if (t.type === 'open' || t.type === 'selfclose') {
      next = raw.replace(/(\s(?:[\w.-]+:)?(?:title|description|creator|author|email|phone|contact)\s*=\s*)(["'])([\s\S]*?)\2/gi,
        (all, prefix, quote, body) => {
          const value = decodeEntities(body), safe = maskFixedLength(value, names);
          return safe === value ? all : prefix + '"' + escapeAttr(safe) + '"';
        });
    }
    if (next !== raw) edits.push({ start: t.start, end: t.end, insert: next });
  }
  if (edits.length) doc.container.setText(file, applyEdits(xml, edits));
  return edits.length;
}

// [hwpx-cowork] 2026-12-04 앞 판에서 보관한 복원 예에도 이번 이름 가리기를 적용한다.
function maskRestore(spec, masks) {
  const out = { ...spec };
  for (const key of ['name', 'text', 'side_char']) if (typeof out[key] === 'string') out[key] = maskText(out[key], masks);
  return out;
}

// [hwpx-cowork] 2026-12-03 원본 첫 쪽이 보이는 미리보기는 자리 그림으로 바꾼다. 다른 확장자를 쓰는 묶음의 미리보기 참조도 함께 바꾼다.
function maskPreview(doc, file) {
  const dest = file.replace(/\.[^./]+$/, '.png');
  doc.container.setBytes(dest, placeholderPng());
  if (file === dest) return;
  doc.container.remove(file);
  for (const part of ['Contents/content.hpf', 'META-INF/container.xml', 'META-INF/manifest.xml', 'META-INF/container.rdf']) {
    const xml = doc.container.getText(part);
    if (!xml?.includes(file)) continue;
    const edits = [];
    for (const tag of scan(xml)) {
      if (tag.type !== 'open' && tag.type !== 'selfclose') continue;
      const original = xml.slice(tag.start, tag.end);
      const changed = original.replace(/(\s(?:[\w.-]+:)?(?:full-path|href|resource|about)\s*=\s*)(["'])([^"']*)\2/g,
        (all, key, q, v) => [file, './' + file, '../' + file, '/' + file].includes(v) ? key + q + v.slice(0, -file.length) + dest + q : all);
      if (changed !== original) edits.push({ start: tag.start, end: tag.end, insert: changed.replace(/(\s(?:[\w.-]+:)?media-type\s*=\s*)(["'])[^"']*\2/g, '$1"image/png"') });
    }
    if (edits.length) doc.container.setText(part, applyEdits(xml, edits));
  }
}
/**
 * [hwpx-cowork] 2026-12-03(사용자 지시 '예시 문서의 개인정보가 서버에 그대로 저장되는지'): 묶음에 넣을 예시 사본의 개인정보를 가린다 — 본문·표 칸·글상자 글(<hp:t>)의
 * 전화·이메일·주민번호 꼴, 학습 AI 가 적은 이름(mask), 문서 정보의 작성자(creator·lastsaveby). 글자 수는 그대로(○·0)라 줄 나눔이 거의 같다 → { texts, meta }
 */
export function maskPersonal(doc, names = []) {
  const n = { texts: 0, meta: 0 };
  for (const sec of doc.sections) { n.texts += maskParagraphs(sec, names); n.meta += maskControlData(sec, names); }
  // [hwpx-cowork] 2026-12-03 바탕쪽도 문단을 담고, 미리보기 글과 그림은 자리 교체 전 원본 전체를 드러낼 수 있다.
  for (const file of [...doc.container.files.keys()]) {
    if (/^Contents\/masterpage\d+\.xml$/i.test(file)) {
      const master = new Section(doc.container.getText(file), 0);
      const count = maskParagraphs(master, names) + maskControlData(master, names);
      if (count) { doc.container.setText(file, master.xml); n.texts += count; }
    } else if (/^Contents\/.*\.xml$/i.test(file) && !/^Contents\/(?:header|section\d+)\.xml$/i.test(file)) {
      n.meta += maskAuxiliaryXml(doc, file, names);
    } else if (/^Preview\/Prv(?:Text\.txt|Image\.[^/]+)$/i.test(file)) {
      if (/PrvText\.txt$/i.test(file)) doc.container.setText(file, '');
      else maskPreview(doc, file);
    }
  }
  doc.header.xml = doc.header.xml.replace(/(<hh:trackChangeAuthor\b[^>]*\sname=")[^"]*(")/g, '$1○○○$2');
  // [hwpx-cowork] 2026-12-04 사용하지 않는 원본 스타일 이름도 뼈대의 header.xml에 실린다. 필드 명령의 스타일 참조와 같은 길이로 가린다.
  doc.header.xml = doc.header.xml.replace(/<hh:style\b[^>]*>/g, tag => tag.replace(/(\s(?:name|engName)\s*=\s*)(["'])([\s\S]*?)\2/g, (all, prefix, quote, raw) => {
    const value = decodeEntities(raw), safe = maskFixedLength(value, names);
    if (safe === value) return all;
    n.meta++;
    return prefix + '"' + escapeAttr(safe) + '"';
  }));
  const name = 'Contents/content.hpf'; const hpf = doc.container.getText(name);
  if (hpf) {
    const next = hpf.replace(/(<opf:meta\b[^>]*\bname="(?:creator|lastsaveby|subject|description|keyword)"[^>]*>)([^<]*)(<\/opf:meta>)/gi, (m, a, v, b) => { if (!v) return m; n.meta++; return a + b; })
      .replace(/(<opf:title\b[^>]*>)([^<]+)(<\/opf:title>)/g, (_, a, t, b) => a + escapeText(maskText(decodeEntities(t), names)) + b);
    if (next !== hpf) doc.container.setText(name, next);
  }
  return n;
}

/** 예시 사본(변경 추적 수락·메모 지움) — source = 첨부 aid 면 그 HWPX, 아니면 지금 문서 */
/**
 * [hwpx-cowork] 2026-12-03 예시 그림(로고 등) → 묶음 그림 [{ name, from, file, ext, width_mm, height_mm, align, bytes }].
 * from = 그림이 든 문단('s0/p14' — 문단 안 n번째는 's0/p14#2'). 정렬은 그 그림을 품은 본문 문단의 정렬
 */
export function skillImages(doc, list) {
  const figs = doc.figures();
  return (list || []).map((it, i) => {
    const [ref, nth] = String(it.from).split('#');
    // [hwpx-cowork] 2026-12-04 figures의 번호는 소유 문단 기준이다. 번호 없는 본문 주소만 안쪽 그림도 찾는다.
    const own = figs.filter((f) => f.ref === ref);
    const f = nth ? own.find((f) => Number(f.n) === Number(nth)) : own[0] || figs.find((f) => f.ref.startsWith(ref + '/'));
    if (!f) throw Object.assign(new Error(`그림 「${it.name}」: ${it.from} 에 그림이 없습니다(read(view='figures') 의 주소)`), { code: 'NO_FIGURE' });
    const item = doc.binaryItem(f.binId);
    if (!item?.bytes?.length) throw Object.assign(new Error(`그림 「${it.name}」: 그림 파일을 읽지 못했습니다`), { code: 'NO_FIGURE' });
    const ext = checkedImage(item.bytes);
    let align = null; try { align = doc.inspectFormatting(f.ref).paragraph.align; } catch { /* 정렬 모름 */ }
    const mm = (hu) => Math.round((Number(hu) / HU_MM) * 1000) / 1000;   // 셋째 자리(되돌리면 같은 HWPUNIT)
    return { name: it.name, from: it.from, file: `image-${i + 1}.${ext}`, ext, width_mm: mm(f.width), height_mm: mm(f.height), ...(['LEFT', 'CENTER', 'RIGHT'].includes(align) ? { align } : {}), ...(it.note ? { note: it.note } : {}), bytes: Buffer.from(item.bytes), bin: f.binId };
  });
}

function checkedImage(bytes) {
  // [hwpx-cowork] 2026-12-04 다운받아 읽을 수 있는 크기·그림 종류만 저장한다.
  if (!bytes?.length || bytes.length > RESOURCE_MAX) throw Object.assign(new Error('묶음 그림 하나는 8MB 이하여야 합니다'), { code: 'SKILL_RESOURCE' });
  return validateImage(bytes).ext;
}

function cleanExample(doc) {
  // [hwpx-cowork] 2026-12-03 삭제 실패한 메모에는 의견과 작성자가 남는다. 새 묶음을 발행하기 전에 확인한다.
  if (doc.changes().length) doc.acceptAll();
  for (const memo of doc.memos().filter(m => !m.hidden)) doc.deleteMemo(memo.id);
  if (doc.sections.some(s => /<hp:fieldBegin\b[^>]*\btype="MEMO"/.test(s.xml)))
    throw Object.assign(new Error('예시 사본의 메모를 정리하지 못했습니다.'), { code: 'EXAMPLE_MEMO' });
  return doc;
}
async function exampleDoc(service, docId, source) {
  if (source) {
    const { doc, label } = await loadAgencyAttachment(service, docId, source);
    return { doc: cleanExample(doc), label };
  }
  return service._read(docId, async () => {
    const { doc, meta } = await service._load(docId);
    const c = new HwpxDoc(cloneContainerSync(doc));
    return { doc: cleanExample(c), label: meta.title || docId };
  });
}

/**
 * [hwpx-cowork] 2026-12-06 문장 본보기: 역할마다 예시(가린 사본)의 문단 글을 그대로 읽는다(한 줄 SENTENCE_MAX 자, 빈칸 하나로).
 * sentences 를 주지 않으면 앞 판 것을 다시 가려 그대로. 자리 표시({{칸}})만 남은 문단은 뺀다 → [{role, example?, note?, lines}]
 */
async function learnSentences(service, docId, op, { doc, extraDocs, old, masks }) {
  const clipLine = (t) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return [...s].length > SENTENCE_MAX ? `${[...s].slice(0, SENTENCE_MAX - 1).join('')}…` : s; };
  const keep = (lines) => [...new Set(lines.map(l => clipLine(maskText(l, masks))).filter(l => l && l.replace(/\{\{[^{}]*\}\}/g, '').trim()))];
  if (!op.sentences) {
    return (Array.isArray(old.sentences) ? old.sentences : []).map(s => ({ ...s, note: s.note ? maskText(s.note, masks) : undefined, lines: keep(s.lines || []) }))
      .map(({ note, ...s }) => (note ? { ...s, note } : s)).filter(s => s.lines.length);
  }
  if (new Set(op.sentences.map(s => s.role)).size !== op.sentences.length) throw Object.assign(new Error('문장 본보기의 역할 이름이 겹칩니다'), { code: 'DUPLICATE_NAME' });
  let fromSource = null;
  if (op.sentences_source) {
    fromSource = (await exampleDoc(service, docId, op.sentences_source === 'document' ? null : op.sentences_source)).doc;
    service._engine(() => maskPersonal(fromSource, masks));
  }
  return op.sentences.map((s) => {
    const src = fromSource || selectAgencyExample(doc, extraDocs, s);
    const lines = keep(s.at.map((at) => service._engine(() => {
      let r; try { r = src.resolve(at); } catch { throw Object.assign(new Error(`문장 본보기 ${s.role} 의 문단 ${at} 이 예시에 없습니다`), { code: 'NO_PARAGRAPH' }); }
      return Section.text(r.p);
    })));
    if (!lines.length) throw Object.assign(new Error(`문장 본보기 ${s.role}: 고른 문단에 글이 없습니다`), { code: 'NO_TEXT' });
    return { role: s.role, ...(s.example > 1 && !fromSource ? { example: s.example } : {}), ...(s.note ? { note: maskText(s.note, masks) } : {}), lines };
  });
}

async function buildArchive(k, instructions, exampleBytes, manifest, extras, macros, looks = {}, images = [], skeletons = []) {
  const zip = new JSZip(); const folder = folderOf(k);
  zip.file(`${folder}/SKILL.md`, skillMarkdown({ ...k, instructions }));
  zip.file(`${folder}/${EXAMPLE_RESOURCE}`, exampleBytes);
  // [hwpx-cowork] 2026-12-03 표 꼴(JSON)·그림 — 쓰기는 이것으로(table look·figure image)
  if (Object.keys(looks).length) zip.file(`${folder}/agency/looks.json`, JSON.stringify(looks, null, 1));
  for (const im of images) zip.file(`${folder}/agency/images/${im.file}`, im.bytes);
  // [hwpx-cowork] 2026-12-04 XML 뼈대(engine/agency/skeleton.js — 반복해 넣으면 안 되는 조판 부호를 뺀 독립 HWPX)
  for (const sk of skeletons) zip.file(`${folder}/agency/skeletons/${sk.file}`, sk.bytes);
  for (const x of extras) zip.file(`${folder}/${exampleResource(x.n)}`, x.bytes);
  zip.file(`${folder}/agency/manifest.json`, JSON.stringify(manifest, null, 1));
  writeMacros(zip, folder, macros, exampleBytes.length);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** 요청자(요청이 있으면 요청한 사람, 없으면 부른 사람) — skill 은 그 사람의 내 skill 로 저장된다 */
function ownerOf(service, docId, rid, user) {
  let name = user.name;
  if (rid != null) { try { name = service._req(service._metaView(docId), rid)?.by || name; } catch { /* 요청을 못 읽으면 부른 사람 */ } }
  const u = (service.config?.users || []).find((x) => x.name === name);
  return { name, role: u?.role || (name === user.name ? user.role : 'editor') };
}

/**
 * skill op 하나를 처리한다. dryRun 이면 검사·스타일 값 읽기까지만(저장하지 않는다).
 * → { op, skill:{id,name,command,version,previous?}, styles:[{name, from, sizePt?, font?}], example_bytes, archive_bytes, file?:{aid}, dry_run? }
 */
export async function runSkillOp(service, docId, { op, rid = null, dryRun = false }, user, agent) {
  const chat = service.chat;
  if (!chat?.putSkillVersion) throw Object.assign(new Error('이 서버에는 skill 저장소가 없습니다'), { code: 'NO_SKILL_STORE' });
  const owner = ownerOf(service, docId, rid, user);
  const found = op.op === 'skill_update' ? chat.findOwnSkill(owner, op.skill) : chat.findOwnSkill?.(owner, op.name, { exactName: true });
  const base = found?.skill, archiveOld = found?.archive;
  // [hwpx-cowork] 2026-12-04 주소 검사나 오류 응답에 역할 이름이 들어가기 전에 새 이름부터 검사한다.
  const masks = op.mask || [];
  const privateLabel = () => Object.assign(new Error('skill·명령·스타일·칸 자리·매크로·표 꼴·그림 이름에 개인정보가 있습니다. 역할 이름으로 바꿔 주세요.'), { code: 'PRIVATE_LABEL' });
  // [hwpx-cowork] 2026-12-04 뼈대 역할 이름도 원본 파일을 읽거나 오류에 쓰기 전에 가리기와 대조한다.
  const newNames = [op.name, op.command, ...['styles','tables','images','slots','macros','skeletons','writing_roles'].flatMap(k => (op[k] || []).map(x => x.name)), ...(op.sentences || []).map(x => x.role)];
  if (newNames.some(n => n && maskText(n, masks) !== n)) throw privateLabel();
  let instructions = op.op === 'skill_save' ? (op.instructions || `매크로 묶음 「${op.name}」 — 편집기 매크로 메뉴와 문서에 지정한 기관 서식으로 XML 뼈대·표 꼴을 넣는다.`) : (op.instructions ?? stripAuto(base.instructions));
  if (op.op === 'skill_update' && (op.append || op.remove)) instructions = editSections(stripAuto(instructions), { append: op.append, remove: op.remove });
  instructions = stripAuto(instructions);
  // 지침 글에 옮겨 적힌 개인정보도 같은 규칙으로 가린다(전화·이메일·주민번호 꼴, mask 이름)
  instructions = maskText(instructions, op.mask || []);
  // [hwpx-cowork] 2026-12-03 새 예시와 이전 판 사본 모두 같은 저장 단계를 거친다. 다른 문서에서 mask·slots만 고쳐도 그 문서를 예시로 바꾸지 않는다.
  let doc, styles, source, marked = 0, shrunk = 0, dropped = 0;
  let old = {}; let zOld = null;   // 앞 판 manifest·묶음(고치기 — 예시 요청·함께 배운 예시를 이어 받는다)
  // [hwpx-cowork] 2026-12-04 예전 판도 SKILL.md 루트 기준으로 경로와 해제 크기를 확인한다.
  if (archiveOld) {
    zOld = await openSkillArchive(archiveOld, { bounded: true });
    if (zOld.resources.some(r => r.path === 'agency/manifest.json')) old = JSON.parse((await zOld.read('agency/manifest.json')).text);
  }
  const previous = zOld ? await loadMacros(archiveOld, { fragments: true, archive: zOld }) : [];
  const rebuild = op.op === 'skill_save' || op.styles || op.source;
  if (rebuild) {
    const ex = await exampleDoc(service, docId, op.source);
    doc = ex.doc;
    source = { doc: docId, attachment: op.source || null, label: ex.label };
  } else {
    if (!archiveOld) throw Object.assign(new Error('이 skill 에는 예시 묶음이 없습니다 — styles 와 source(또는 지금 문서)를 함께 주세요'), { code: 'NO_EXAMPLE' });
    if (!zOld.resources.some(r => r.path === EXAMPLE_RESOURCE)) throw Object.assign(new Error('앞 판 묶음에 example.hwpx 가 없습니다'), { code: 'NO_EXAMPLE' });
    doc = cleanExample(new HwpxDoc(containerFromBytesSync((await zOld.read(EXAMPLE_RESOURCE)).bytes)));
    styles = old.styles || []; source = old.source || null; shrunk = old.pictures_placeholder || 0;
  }
  const extraDocs = [];
  const readPriorExample = async (path) => cleanExample(new HwpxDoc(containerFromBytesSync((await zOld.read(path)).bytes)));
  if (op.examples) {
    for (const aid of [...new Set(op.examples)].filter(a => a !== (source?.doc === docId ? source.attachment : null))) {
      const n = extraDocs.length + 2;
      const prior = (old.examples || []).find(e => e.n === n && e.attachment === aid && e.doc === docId);
      const archived = prior && !op.styles && zOld?.resources.some(r => r.path === exampleResource(n));
      const ex = archived ? { doc: await readPriorExample(exampleResource(n)), label: prior.label } : await exampleDoc(service, docId, aid);
      extraDocs.push({ n, doc: ex.doc, label: ex.label, sourceDoc: docId, attachment: aid });
    }
  } else if (zOld) {
    for (const { path } of zOld.resources) {
      const n = exampleNumber(path);
      if (!(n > 1)) continue;
      const saved = (old.examples || []).find(e => Number(e.n) === n);
      const example = await readPriorExample(path);
      extraDocs.push({ n, doc: example, label: saved?.label || '', sourceDoc: saved?.doc, attachment: saved?.attachment });
    }
    extraDocs.sort((a, b) => a.n - b.n);
  }
  const priorWriting = op.op === 'skill_update' && !op.writing_roles ? retainedWritingSpecs(old.writing_roles) : [];
  const changedExamples = checkRetainedExampleSources(op, { ...old, writing_roles: priorWriting }, extraDocs);
  if (rebuild && !op.writing_roles && priorWriting.some(role => role.samples.some(s => s.example === 1))) {
    throw Object.assign(new Error('예시 1을 다시 읽습니다. 해당 예시를 사용하는 writing_roles 목록도 함께 지정하세요'), { code: 'EXAMPLE_CHANGED' });
  }
  const writingSpecs = op.writing_roles ?? priorWriting;
  if (op.op === 'skill_update' && rebuild && !op.slots && Array.isArray(old.slots) && old.slots.some(s => (s?.type === 'date' || isAgencyFieldSlot(s?.at)) && (s.example || 1) === 1)) {
    throw Object.assign(new Error('예시 1을 다시 읽습니다. 해당 예시의 날짜·누름틀 자리를 slots에 지정하세요'), { code: 'EXAMPLE_CHANGED' });
  }
  if (op.op === 'skill_update' && base?.macrosOnly && writingSpecs.length) throw Object.assign(new Error('작성 관례를 저장하려면 일반 기관 서식 묶음을 사용하세요'), { code: 'BAD_ARGS' });
  const retainedSlots = (Array.isArray(old.slots) ? old.slots : []).filter(s => {
    const example = Number(s?.example) || 1;
    return example === 1 ? !rebuild : !changedExamples.has(example);
  });
  const slotKey = s => typeof s === 'string' ? s : JSON.stringify([s.example || 1, s.at]);
  const priorSlots = new Map(retainedSlots.map(s => [slotKey(s), s]));
  const slots = [...new Map([...priorSlots, ...(op.slots || []).map(s => [slotKey(s), s])]).values()];
  if (rebuild) ({ styles, marked } = service._engine(() => learnAgencyRoles(doc, extraDocs, op.styles || [])));
  // 찾을 글과 대체 글도 묶음에 들어가므로 예시 사본과 같은 가리기를 적용한다.
  const safeSpec = spec => spec.fill ? { ...spec, fill: spec.fill.map(f => ({ ...f, find: maskText(f.find, masks), with: maskText(f.with, masks) })) } : spec;
  const updates = (op.macros || []).map(safeSpec);
  const specs = mergeMacroSpecs(previous.map(m => safeSpec(m.spec)), updates);
  // 식별자만 조용히 바꾸면 호출용 스타일·자리 이름이 문서와 달라진다. 개인정보가 든 새 이름은 저장 전에 다시 고르게 한다.
  const identifyingNames = [op.name ?? base?.name, op.command ?? base?.command, ...(op.tables || old.tables || []).map(t => t.name), ...(op.images || old.images || []).map(i => i.name), ...(op.skeletons || old.skeletons || []).map(k => k.name), ...styles.map(s => s.name), ...specs.map(s => s.name), ...slots.map(s => s.name), ...(op.slots || []).map(s => s.name), ...writingSpecs.map(role => role.name), ...(op.sentences || old.sentences || []).map(s => s.role)];
  if (identifyingNames.some(label => label && maskText(label, masks) !== label))
    throw privateLabel();
  if (source?.label) source = { ...source, label: maskText(source.label, masks) };
  const paragraphSlots = service._engine(() => new Set(slots.filter(slot => slot?.at && !isAgencyFieldSlot(slot.at)).map(slot => {
    const example = selectAgencyExample(doc, extraDocs, slot);
    return JSON.stringify([slot.example || 1, example.resolve(slot.at).p.ref]);
  })));
  const nativeSlots = new Map();
  const ordinarySlots = [];
  let slotCount = 0;
  for (const slot of slots) {
    if (!slot?.at) continue;
    const example = selectAgencyExample(doc, extraDocs, slot);
    service._engine(() => {
      const native = isAgencyFieldSlot(slot.at) ? agencyFieldSlot(example, slot.at) : null;
      if (slot.type === 'date') slot.date_format = learnDateSlot(example, slot, priorSlots.get(slotKey(slot)), native?.field.value);
      if (native) {
        if (native.paragraphs.some(p => paragraphSlots.has(JSON.stringify([slot.example || 1, p.ref]))))
          throw Object.assign(new Error(`${native.p.ref} 문단 전체와 그 안 누름틀을 동시에 등록할 수 없습니다`), { code: 'BAD_SLOT' });
        if (!nativeSlots.has(example)) nativeSlots.set(example, []);
        nativeSlots.get(example).push({ ...native, with: `{{${slot.name}}}` });
        return;
      }
      ordinarySlots.push([example, slot]);
    });
  }
  for (const [example, slot] of ordinarySlots) slotCount += service._engine(() => setSlots(example, [slot]));
  for (const [example, edits] of nativeSlots) slotCount += service._engine(() => fillAgencyFieldSlots(example, edits, { keepParagraphs: true }));
  let masked = service._engine(() => maskPersonal(doc, masks));
  let additions = [];
  if (updates.length) {
    const macroDoc = rebuild ? doc : (await exampleDoc(service, docId)).doc;
    if (!rebuild) service._engine(() => maskPersonal(macroDoc, masks));
    additions = service._engine(() => compileMacros(macroDoc, updates));
  }
  const byName = new Map([...previous, ...additions].map(m => [m.spec.name, m]));
  const macros = specs.map(spec => {
    const entry = byName.get(spec.name);
    // [hwpx-cowork] 2026-12-04 이름을 새로 주지 않아도 앞 판 조각의 이메일·전화는 이번 판에서 다시 가린다.
    if (entry.bytes && !additions.includes(entry)) {
      const fragment = new HwpxDoc(containerFromBytesSync(entry.bytes));
      service._engine(() => maskPersonal(fragment, masks));
      return { ...entry, spec, bytes: Buffer.from(docBytesSync(fragment)) };
    }
    return { ...entry, spec };
  });
  for (const x of extraDocs) {
    const m = service._engine(() => maskPersonal(x.doc, masks));
    masked = { texts: (masked.texts || 0) + (m.texts || 0), meta: (masked.meta || 0) + (m.meta || 0) };
    x.label = maskText(x.label, masks);
  }
  // 저장된 예시만 고칠 때는 앞서 가린 수도 이어 센다(화면의 '가린 개인정보')
  if (!rebuild && old.masked) masked = { texts: (masked.texts || 0) + (old.masked.texts || 0), meta: (masked.meta || 0) + (old.masked.meta || 0) };
  const prompts = (op.prompts || old.prompts || []).map((p) => ({ label: maskText(p.label, masks), text: maskText(p.text, masks) }));
  // [hwpx-cowork] 2026-12-06 문장 본보기(가린 예시 사본에서 읽는다 — SKILL.md 에는 싣지 않는다)
  const sentences = await learnSentences(service, docId, op, { doc, extraDocs, old, masks });
  // [hwpx-cowork] 2026-12-03(사용자 지시 — skill 재설계) 표 꼴·그림: 새로 주면 예시(지금 예시 사본 — 가린 뒤)에서 뽑고, 아니면 앞 판 그대로
  // [hwpx-cowork] 2026-12-04 등록·재저장·응답은 같은 요약을 쓴다. 예전 판의 열 원문·글자 수·캐시한 설명을 새 판으로 옮기지 않는다.
  const looks = Object.create(null), tables = [];
  let images = [];
  const unique = list => {
    if (new Set(list.map(x => x.name)).size !== list.length) throw Object.assign(new Error('같은 목록의 역할 이름이 겹칩니다'), { code: 'DUPLICATE_NAME' });
  };
  // [hwpx-cowork] 2026-12-04 고정 꼴의 rows 힌트에 예시(가린 사본)의 고정 글을 — 칸 글 → fixedRows (예시마다 tables() 한 번만 계산)
  const tablesOf = new Map();
  const cellTextOf = (example, from) => {
    const key = /#t\d+$/.test(from) ? from : `${from}#t0`;
    if (!tablesOf.has(example)) { let list; try { list = example.tables(); } catch { list = []; } tablesOf.set(example, list); }
    const t = tablesOf.get(example).find((x) => x.key === key) || null;
    return (at) => { const m = /^r(\d+)c(\d+)$/.exec(at); const c = m && t?.cells.find((x) => x.row === Number(m[1]) && x.col === Number(m[2])); return c ? maskText(String(c.text || ''), masks) : null; };
  };
  const remember = (t, look) => {
    const example = selectAgencyExample(doc, extraDocs, t);
    delete look.columns;
    if (look.text_cells) look.text_cells = look.text_cells.map(({ at, style }) => ({ at, ...(style ? { style } : {}) }));
    looks[t.name] = look;
    tables.push({ name: t.name, from: t.from, ...(t.example > 1 ? { example: t.example } : {}), kind: look.kind, summary: lookSummary(look),
      ...(look.kind === 'fixed' ? { rows: fixedRows(look, cellTextOf(example, t.from)) } : { header_rows: look.header_rows }), ...(t.note ? { note: maskText(t.note, masks) } : {}) });
  };
  unique(op.tables || old.tables || []);
  unique(op.images || old.images || []);
  if (op.tables) {
    for (const t of op.tables) {
      const key = /#t\d+$/.test(t.from) ? t.from : `${t.from}#t0`;
      const example = selectAgencyExample(doc, extraDocs, t);
      const roleNames = styles.filter(s => (s.example || 1) === (t.example || 1)).map(s => s.name);
      const look = service._engine(() => extractTableLook(example, key, { ...t, roleNames }));
      remember(t, look);
    }
  } else if (zOld && old.tables?.length) {
    const stored = JSON.parse((await zOld.read('agency/looks.json')).text);
    for (const t of old.tables) {
      const parsed = Object.hasOwn(stored, t.name) && TableLookSchema.safeParse(stored[t.name]);
      if (!parsed?.success) throw Object.assign(new Error('앞 판의 표 꼴을 읽지 못했습니다'), { code: 'TABLE_LOOK' });
      remember(t, parsed.data);
    }
  }
  if (op.images) images = service._engine(() => op.images.flatMap(x => skillImages(selectAgencyExample(doc, extraDocs, x), [
    { ...x, note: maskText(x.note || '', masks) },
  ]).map(im => ({ ...im, ...(x.example > 1 ? { example: x.example } : {}) }))));
  // 그림 목록만 고쳐도 유지하는 고정 꼴의 그림은 다시 열 수 있어야 한다.
  const used = new Set(Object.values(looks).flatMap(l => (l.cells || []).flatMap(row => row.flatMap(c => (c?.pictures || []).map(p => p.image).filter(Boolean)))));
  for (const im of zOld ? old.images || [] : []) {
    if (op.images && (!used.has(im.name) || images.some(x => x.name === im.name))) continue;
    if (!imageFileName(im.file) || maskText(im.name, masks) !== im.name) throw Object.assign(new Error('앞 판 그림의 파일 또는 역할 이름을 확인하세요'), { code: 'SKILL_RESOURCE' });
    const { bytes } = await zOld.read('agency/images/' + im.file);
    // [hwpx-cowork] 2026-12-04 앞 판의 임의 메타데이터와 옛 표 이름을 새 그림 설명으로 옮기지 않는다.
    images.push({ name: im.name, from: im.from, ...(im.example > 1 ? { example: im.example } : {}), width_mm: im.width_mm, height_mm: im.height_mm,
      ...(['LEFT', 'CENTER', 'RIGHT'].includes(im.align) ? { align: im.align } : {}), ...(im.note ? { note: maskText(im.note, masks) } : {}), ext: checkedImage(bytes), bytes });
  }
  for (const t of tables) {
    const example = selectAgencyExample(doc, extraDocs, t);
    for (const row of looks[t.name].cells || []) for (const cell of row) for (const pic of cell?.pictures || []) {
      let im;
      if (pic.bin) {
        const bytes = Buffer.from(example.binaryItem(pic.bin)?.bytes || []);
        const ext = checkedImage(bytes);
        im = images.find(x => x.bytes.equals(bytes));
        if (!im) {
          let n = 1;
          while (images.some(x => x.name === `${t.name} 그림${n}`)) n++;
          im = { name: `${t.name} 그림${n}`, from: t.from, ...(t.example ? { example: t.example } : {}), ext, width_mm: pic.width_mm, height_mm: pic.height_mm, bytes };
          images.push(im);
        }
        pic.image = im.name;
        delete pic.bin;
      } else im = images.find(x => x.name === pic.image);
      if (!im) throw Object.assign(new Error('고정 표 꼴에 필요한 그림이 묶음에 없습니다'), { code: 'SKILL_RESOURCE' });
      if (!(t.pictures ||= []).includes(im.name)) t.pictures.push(im.name);
    }
  }
  images.forEach((im, i) => { im.file = `image-${i + 1}.${im.ext}`; });
  // [hwpx-cowork] 2026-12-04 XML 뼈대: 새로 주면 가린 예시 사본(예시 1 = doc, 예시 n = extras)에서 떼고, 아니면 앞 판 뼈대 파일 그대로(새 가리기는 다시 적용)
  const skeletons = [];
  unique(op.skeletons || old.skeletons || []);
  if (op.skeletons) {
    for (const k of op.skeletons) {
      const n = k.example || 1;
      const src = selectAgencyExample(doc, extraDocs, k);
      const sk = service._engine(() => buildSkeleton(src, { from: k.from, to: k.to, slots: slotsForExample(slots, n) }));
      skeletons.push({ name: k.name, use: maskText(k.use, masks), example: n, from: k.from, ...(k.to && k.to !== k.from ? { to: k.to } : {}),
        paragraphs: sk.report.paragraphs, tables: sk.report.tables, pictures: sk.report.pictures, texts: sk.texts.map((t) => maskText(t, masks)), stripped: sk.stripped.map((x) => (x.at ? `${maskText(x.label, masks)} @${x.at}` : maskText(x.label, masks))),
        ...(sk.stripped.some((x) => x.spec) ? { restore: sk.stripped.filter((x) => x.spec).map((x) => maskRestore({ at: x.at, ...x.spec }, masks)) } : {}), ...(sk.lead ? { lead: sk.lead } : {}), slots: sk.slots, bytes: sk.bytes });
    }
  } else if (zOld && old.skeletons?.length) {
    for (const k of old.skeletons) {
      if (!/^skeleton-\d+\.hwpx$/.test(String(k.file)) || maskText(k.name, masks) !== k.name) throw Object.assign(new Error('앞 판 뼈대의 파일 또는 이름을 확인하세요'), { code: 'SKILL_RESOURCE' });
      let { bytes } = await zOld.read('agency/skeletons/' + k.file);
      let bindings = k.slots;
      if (!Array.isArray(bindings)) {
        const n = Number(k.example) || 1;
        const priorSlots = slotsForExample(old.slots, n), path = exampleResource(n);
        if (priorSlots.length && zOld.resources.some(r => r.path === path)) {
          const source = (await zOld.read(path)).bytes;
          const recovered = service._engine(() => recoverSkeletonSlots(source, bytes, k, priorSlots));
          if (recovered.length) bindings = recovered;
        }
      }
      // [hwpx-cowork] 2026-12-04 앞 판에서 놓친 전화·메일은 새 mask가 없어도 XML·글 조각·복원 예에서 다시 가린다.
      const d = new HwpxDoc(containerFromBytesSync(bytes));
      service._engine(() => maskPersonal(d, masks));
      // [hwpx-cowork] 2026-12-04 이전 판의 뼈대도 새 판을 저장할 때 원본 참조 필드와 내부 링크를 거둔다.
      const removed = d.sections.flatMap(stripSkeletonSection);
      bytes = Buffer.from(docBytesSync(d));
      skeletons.push({ name: k.name, use: maskText(String(k.use || ''), masks), example: Number(k.example) || 1, from: k.from, ...(k.to ? { to: k.to } : {}),
        paragraphs: k.paragraphs, tables: d.tables().length, pictures: d.figures().length, texts: skeletonTexts(d),
        stripped: [...(k.stripped || []).map(t => maskText(String(t), masks)), ...removed.map(r => maskText(r.label, masks) + ' @' + r.at)],
        ...(Array.isArray(k.restore) ? { restore: k.restore.map(s => maskRestore(s, masks)) } : {}), ...(typeof k.lead === 'string' ? { lead: k.lead } : {}),
        ...(Array.isArray(bindings) ? { slots: bindings } : {}), bytes });
    }
  }
  skeletons.forEach((k, i) => {
    k.file = `skeleton-${i + 1}.hwpx`;
    if (k.bytes.length > RESOURCE_MAX) throw Object.assign(new Error(`뼈대 「${k.name}」 가 ${Math.round(k.bytes.length / 1048576)}MB 로 skill 자료 한도 8MB 를 넘습니다 — 범위를 줄이세요`), { code: 'TOO_LARGE' });
  });
  for (const look of Object.values(looks)) if (!TableLookSchema.safeParse(look).success)
    throw Object.assign(new Error('이 예시 표의 속성은 현재 표 꼴로 저장할 수 없습니다'), { code: 'TABLE_LOOK' });
  let exampleBytes = Buffer.from(docBytesSync(doc));
  if (exampleBytes.length > RESOURCE_MAX) {
    dropped = service._engine(() => dropPicturesOutside(doc, keepParagraphs(styles, [instructions, ...updates.flatMap(m => [m.table, m.figure, m.from && (m.from + '..' + (m.to || m.from))])].filter(Boolean).join(' '))));
    exampleBytes = Buffer.from(docBytesSync(doc));
    if (exampleBytes.length > RESOURCE_MAX) {
      shrunk += service._engine(() => shrinkLargePictures(doc)); exampleBytes = Buffer.from(docBytesSync(doc));
    }
  }
  if (exampleBytes.length > RESOURCE_MAX) throw Object.assign(new Error(`예시 문서가 ${Math.round(exampleBytes.length / 1048576)}MB 로 skill 자료 한도 8MB 를 넘습니다 — 쪽 수를 줄인 예시를 쓰세요`), { code: 'TOO_LARGE' });
  const extras = extraDocs.map(x => {
    let bytes = Buffer.from(docBytesSync(x.doc));
    if (bytes.length > RESOURCE_MAX) { shrunk += service._engine(() => shrinkLargePictures(x.doc)); bytes = Buffer.from(docBytesSync(x.doc)); }
    if (bytes.length > RESOURCE_MAX) throw Object.assign(new Error(`예시 ${x.n}(${x.label || '첨부'})가 skill 자료 한도 8MB를 넘습니다 — 쪽 수를 줄인 예시를 쓰세요`), { code: 'TOO_LARGE' });
    return { ...x, bytes };
  });
  // [hwpx-cowork] 2026-12-04 역할 스타일의 자동 글머리(예시 사본에 정의된 그 스타일의 문단 모양 heading) — SKILL.md 역할 줄에 '글에 쓰지 않는다'(교육부 실측 '- -')
  styles = styles.map(({ heading, ...s }) => { const h = service._engine(() => roleHeading(selectAgencyExample(doc, extras, s), s.name)); return h ? { ...s, heading: h } : s; });
  const paper = service._engine(() => paperOf(doc));
  const pageNums = service._engine(() => pageNumbersOf(doc));
  // [hwpx-cowork] 2026-12-03(사용자 지시 '장 끼워 넣기를 쓰지 않는다'): 구성 요소 범위(insert_document 꼴)는 적지 않는다 — 표 꼴·그림·역할 스타일 값
  // [hwpx-cowork] 2026-12-04 설명·가리기만 고친 구판의 위치 정보는 보존한다. 예시 문구는 재발행하지 않는다.
  const legacyParts = !rebuild && !op.tables ? (old.parts || []).flatMap(line => {
    const m = /^(- (?:예시\s*\d+\s*:?\s*)?s\d+\/p\d+\.\.s\d+\/p\d+\([^)]{1,120}\))/.exec(line);
    return m ? [maskText(m[1], masks)] : [];
  }) : [];
  const analyzed = op.macros_only || base?.macrosOnly ? [] : [{ n: 1, doc }, ...extras].map(x => ({
    n: x.n, ...service._engine(() => analyzeAgencyProfile(x.doc, {
      slotRefs: agencySlotParagraphRefs(x.doc, slotsForExample(slots, x.n)),
    })),
  }));
  const writingRoles = service._engine(() => learnWritingRoles(doc, extras, writingSpecs, slots));
  // [hwpx-cowork] 2026-12-06(사용자 지시 '서식학습에 문장학습만') 문장 본보기만 든 skill — 서식 자료 절(용지·스타일·op 안내)을 싣지 않는다(문서 서식은 그대로, 요청마다 드는 지침도 짧게)
  const sentencesOnly = sentences.length > 0 && !styles.length && !skeletons.length && !tables.length && !images.length && !specs.length && !writingRoles.length && !slots.length && !extras.length && !legacyParts.length;
  const auto = sentencesOnly
    ? [AUTO_HEAD, `- 이 skill 은 문체(톤앤매너)만 담는다 — 문서의 서식·용지·스타일은 바꾸지 않고, 글만 이 문체로 쓴다. 역할별 문장 본보기 ${sentences.length}개는 문서 설정에서 켜면 요청에 함께 간다.`, ...(prompts.length ? ['', '## 예시 요청(사람이 [예시 만들기]로 시험)', ...prompts.map((p) => `- ${p.label}: ${p.text}`)] : [])].join('\n')
    : autoSection(styles, exampleBytes, { paper, shrunk, pageNums, extras, analyzed, writingRoles, slots, prompts, macros: specs, tables, images, skeletons });
  const full = `${instructions}\n\n${auto}${legacyParts.length ? "\n- 예전 판의 구성 요소가 있습니다. /서식고치기에 tables·images를 주어 표 꼴과 그림 역할을 선택하세요." : ""}`;
  if ([...full].length > SKILL_LIMITS.instructions) throw Object.assign(new Error(`지침이 ${SKILL_LIMITS.instructions}자를 넘습니다 — 톤앤매너를 줄이세요(예시 글을 옮겨 적지 않는다)`), { code: 'TOO_LONG' });
  const fields = { name: op.op === 'skill_save' ? op.name : base.name, command: op.op === 'skill_save' ? (op.command || null) : base.command, description: maskText(op.description ?? base?.description ?? '', masks), instructions: full, mode: 'edit', tags: ['기관 서식'] };
  const docStats = (d) => {
    let paragraphs = 0, tables = 0, pictures = 0;
    for (const sec of d.sections) {
      paragraphs += sec.bodyParas.length;
      tables += (sec.xml.match(/<hp:tbl\b/g) || []).length;
      pictures += (sec.xml.match(/<hp:pic\b/g) || []).length;
    }
    return { paragraphs, tables, pictures, sections: d.sections.length };
  };
  const manifest = { schema: legacyParts.length ? 1 : 2, kind: 'agency', styles, source, parts: legacyParts, skeletons: skeletons.map(({ bytes, ...k }) => k), tables, images: images.map(({ bytes, bin, ...im }) => im), paper, pageNumbers: pageNums, slots, masked, ...(shrunk ? { pictures_placeholder: shrunk } : {}), savedAt: new Date().toISOString(),
    examples: [{ n: 1, label: source?.label || '', stats: docStats(doc) }, ...extras.map(x => ({ n: x.n, label: x.label, stats: docStats(x.doc),
      ...(x.attachment ? { doc: x.sourceDoc, attachment: x.attachment } : {}) }))], prompts };
  if (analyzed.length) {
    manifest.analysis = { schema: 1, examples: analyzed, ...(analyzed.length > 1 ? { comparison: compareAgencyProfiles(analyzed) } : {}) };
  }
  if (writingRoles.length) manifest.writing_roles = writingRoles;
  if (sentences.length) manifest.sentences = sentences;
  const archive = await buildArchive(fields, full, exampleBytes, manifest, extras, macros, looks, images, skeletons);
  if (archive.length > ARCHIVE_MAX) throw Object.assign(new Error('skill 묶음이 16MB 를 넘습니다'), { code: 'TOO_LARGE' });
  // [hwpx-cowork] 2026-12-04 발행 전에 읽기 쪽과 같은 파일 수·해제 용량 한도를 확인한다.
  const built = await openSkillArchive(archive, { bounded: true });
  if (built.resources.some(r => r.size > RESOURCE_MAX)) throw Object.assign(new Error('skill 자료 하나가 8MB를 넘습니다'), { code: 'TOO_LARGE' });
  const out = { op: op.op, styles, ...(skeletons.length ? { skeletons: skeletons.map((k) => ({ name: k.name, paragraphs: k.paragraphs, tables: k.tables, pictures: k.pictures, ...(k.stripped.length ? { stripped: k.stripped } : {}) })) } : {}), ...(tables.length ? { tables: tables.map((t) => ({ name: t.name, kind: t.kind, summary: t.summary })) } : {}), ...(images.length ? { images: images.map((im) => ({ name: im.name, size_mm: [im.width_mm, im.height_mm], ...(im.align ? { align: im.align } : {}) })) } : {}), example_bytes: exampleBytes.length, archive_bytes: archive.length, ...(extras.length ? { examples: 1 + extras.length } : {}), ...(prompts.length ? { prompts: prompts.length } : {}), ...(dropped ? { pictures_dropped: dropped } : {}), ...(shrunk ? { pictures_placeholder: shrunk } : {}), ...(slotCount ? { slots: slotCount } : {}), ...(masked && (masked.texts || masked.meta) ? { masked } : {}), ...(marked ? { styled_paragraphs: marked } : {}) };
  if (writingRoles.length) out.writing_roles = writingRoles;
  if (sentences.length) out.sentences = sentences.map(s => ({ role: s.role, lines: s.lines.length }));
  // [hwpx-cowork] 2026-12-04 매크로 단추 = 뼈대마다 하나 + 꼴 단추 + 예전 매크로(server/agency-macros.js deriveMacros — 화면·실행 경로가 같은 차례를 쓴다)
  const buttons = (await deriveMacros(archive, { archive: built, needArchive: false })).buttons;
  if (buttons.length) out.macros = buttons;
  const macrosOnly = op.op === 'skill_save' ? !!op.macros_only : !!base?.macrosOnly;
  if (macrosOnly) out.macros_only = true;
  if (dryRun) return { ...out, dry_run: true, skill: { name: fields.name, command: fields.command } };
  // 화면 요약(server/chat.js skillView — 예시 수·예시 요청·칸 자리)
  const saved = chat.putSkillVersion(owner, fields, { archive, sid: base?.id || null, expectedVersion: base?.version ?? 0, macros: buttons, extra: { macroSet: MACRO_SET, macrosOnly }, agency: { examples: 1 + extras.length, prompts, slots: slots.map((x) => x.name), skeletons: skeletons.length, tables: tables.length, images: images.length, ...(sentences.length ? { sentences } : {}) } });
  out.skill = { id: saved.id, name: saved.name, command: saved.command, version: saved.version, ...(saved.previous ? { previous: saved.previous } : {}), owner: maskText(owner.name, masks) };
  if (rid != null) {
    try {
      const f = await service.addRequestFile(docId, { rid, name: `${folderOf(fields)}.skill`, bytes: archive, sourceFileId: `skill:${saved.id}:v${saved.version}` }, user, agent);
      out.file = { aid: String(f.aid) };
    } catch (e) { out.file_error = String(e?.message || e).slice(0, 200); }
    // [hwpx-cowork] 2026-12-03 이 요청이 저장한 skill — 대화 차례에 [확인·예시 만들기] 를 보인다(web chat.js ChatTurn r.agencySkill)
    try { await noteRequestSkill(service, docId, rid, { id: saved.id, name: saved.name, version: saved.version }); } catch { /* 표시만 — 저장은 끝났다 */ }
  }
  return out;
}

/** 요청 기록에 저장한 skill 을 적는다(요청 보기 _reqView 가 그대로 싣는다) */
async function noteRequestSkill(service, docId, rid, skill) {
  await service._tx(docId, async () => {
    const meta = service._meta(docId);
    const r = (meta.requests || []).find((x) => x.rid === Number(rid));
    if (!r) return;
    r.agencySkill = skill;
    service.store.saveMeta(meta);
  });
  service.hub?.broadcast?.(docId, { type: 'request', action: 'update', rid: Number(rid) });
}
