// [hwpx-cowork] 기관 서식 skill — 핵심판(2026-12-03, artifacts/agency-skill-macro-20261203 · tracks/format/CORE.md).
// AI 가 예시 문서를 '학습'해 skill 을 저장하고(skill_save), 사용자의 말로 고친다(skill_update) — MCP v3 edit 의 op(문서는 고치지 않는다).
// 원칙: 수치는 AI 가 내지 않는다 = 예시에서 복사. AI 는 역할 스타일의 이름과 예시 문단 주소(from)만 내고, 서버가 그 문단의 실제 문단·글자 모양으로
// 스타일은 역할 이름으로 들이고, 표와 그림은 꼴과 그림 이름으로 새로 만든다.
// 저장 = 요청자의 내 skill(server/chat.js putSkillVersion — 같은 이름이면 새 판, 앞 판은 history 에 남김).
import { z } from 'zod';
import { conventionLine } from '../engine/object-conventions.js';   // [hwpx-cowork] 2026-12-10 개체 관례 §39.2
import JSZip from 'jszip';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { HwpxDoc, applyEdits } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { attr, decodeEntities, escapeAttr, escapeText, escapeTextTabs, scan } from '../engine/xmlscan.js';
import { slimPictures } from './picture-slim.js';   // [hwpx-cowork] 2026-12-18 BMP→PNG · PNG 1MB
import { cloneContainerSync, containerFromBytesSync, docBytesSync, docBytesPackedSync, packHwpxSync } from '../engine/toc.js';
import { contentPicture, extractTableLook, lookSummary, lookLostObjects } from '../engine/agency/table-look.js';
import { roleSampleSplits, styleMinorityShapes, roleShapeNotes } from '../engine/agency/role-shapes.js';
import { charBreakNote } from '../engine/agency/style-from.js';   // [hwpx-cowork] 2026-12-19 L10 글자 단위 줄 나눔 알림
import { buildSkeleton, recoverSkeletonSlots, skeletonTexts, stripSkeletonSection } from '../engine/agency/skeleton.js';
import { baseCharPr } from '../engine/agency/snippet.js';
import { namedStyle, styleHeading, addStyleLeftMargin } from '../engine/formatting.js';
import { skillMarkdown, SKILL_LIMITS, AGENCY_FINISH_LINE, AGENCY_LAYOUT_LINE, AGENCY_VIEW_LINE, AGENCY_GOAL_LINE, AGENCY_ADAPT_LINE, AGENCY_REVIEW_LINE, normCommand, AGENCY_TAGS } from './chat-skills.js';
import { MACRO_SET, MacroList, compileMacros, deriveMacros, loadMacros, macroButtons, mergeMacroSpecs, pageNumberLabel, pageNumberValue, pageSetupLabel, pageSetupValue, writeMacros } from './agency-macros.js';
import { openSkillArchive } from './skill-archive.js';
import { imageFileName, TableLookSchema } from './agency-look.js';
import { validateImage } from './image-integrity.js';
import { learnTocPlan, finishTocPlan, tocSkillLine } from '../engine/agency/toc-learn.js';   // [hwpx-cowork] 2026-12-21 예시 차례의 수준별 스타일 학습
import { checkRetainedExampleSources, exampleNumber, exampleResource, EXAMPLE_RESOURCE, learnAgencyRoles, learnDateSlot, pruneExampleStyles, keepTocStyles, loadAgencyAttachment, selectAgencyExample, slotsForExample } from './agency-example.js';
import { analyzeAgencyProfile, compareAgencyProfiles } from '../engine/agency/profile.js';
import { AGENCY_SLOT_AT, agencyFieldSlot, agencySlotParagraphRefs, fillAgencyFieldSlots, isAgencyFieldSlot } from '../engine/agency/field-slots.js';
import { examplePages } from './agency-pages.js';
import { hasPageFill, hasSpacingLines, learnWritingRoles, retainedWritingSpecs, WritingRolesArg, writingRoleLines, blankSizeLine, rolesWithoutStyle, evenRefs, WRITING_AT_MAX } from './agency-writing.js';
import { quote, someOf, withWhere } from '../engine/errors.js';
import { buildFrame, frameSummary, frameLines, FRAME_RESOURCE, FRAME_REGION_MAX } from '../engine/agency/frame.js';   // [hwpx-cowork] 2026-12-13 문서 틀

// [hwpx-cowork] 2026-12-09 skill_assign = 기관 서식 skill 을 문서의 서식으로 지정(사용자 지시 — 대화에서 고른 skill 을 AI 가 지정한다). 문서 내용은 바꾸지 않는 설정이라 skill_save 처럼 바로 적용
export const SKILL_OPS = Object.freeze(['skill_save', 'skill_update', 'skill_assign']);
export { exampleResource, EXAMPLE_RESOURCE };
const RESOURCE_MAX = 8 * 1048576;
/** 목록에서 두 번 이상 나온 값(차례대로 한 번씩) — 오류 글에 겹친 이름을 싣는다(2026-12-11) */
const twice = (list) => [...new Set(list.filter((x, i) => list.indexOf(x) !== i))];
const ARCHIVE_MAX = 16 * 1048576;
const PARA_REF = /^s\d+\/p\d+(?:\/n\d+)*$/;
// [hwpx-cowork] 2026-12-04 같은 기호를 다른 역할에도 쓰면 지정한 대표 문단만 선택할 수 있다.
const exampleArg = z.number().int().min(1).max(5).optional();
// [hwpx-cowork] 2026-12-14 peers 목록 = 이 역할의 다른 예시 문단('s0/p6' · 범위 's0/p11..s0/p12' — 같은 꼴을 여러 역할이 쓸 때 문단마다 역할을 정한다, engine/agency/same-look.js)
// [hwpx-cowork] 2026-12-18 칸·글상자 안 범위 's0/p3/n1..n6' 도(engine/agency/same-look.js expandPeerRefs) · 빈 목록 [] 은 peers 를 주지 않은 것으로(샘플 30개 평가: 17·24 거절)
const PEER_REF = /^s\d{1,4}\/p\d{1,6}(?:\/n\d{1,6})*$|^s\d{1,4}\/p\d{1,6}\s*\.\.\s*(?:s\d{1,4}\/)?p\d{1,6}$|^s\d{1,4}\/p\d{1,6}(?:\/n\d{1,6})*\/n\d{1,6}\s*\.\.\s*(?:s\d{1,4}\/p\d{1,6}(?:\/n\d{1,6})*\/)?n\d{1,6}$/;
const emptyAsNone = (v) => (Array.isArray(v) && !v.length ? undefined : v);
// [hwpx-cowork] 2026-12-14 사람이 옮기라고 한 예시 스타일(예시에 쓰인 문단이 없어도 남겨 함께 들인다 — server/agency-example.js pruneExampleStyles)
const keepStylesArg = z.array(z.object({ style: z.string().trim().min(1).max(60), example: exampleArg }).strict()).max(20).optional();
const styleItem = z.object({ name: z.string().trim().min(1).max(60), from: z.string().regex(PARA_REF), peers: z.preprocess(emptyAsNone, z.union([z.boolean(), z.array(z.string().regex(PEER_REF)).min(1).max(400)]).optional()), example: exampleArg }).strict();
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
// [hwpx-cowork] 2026-12-10 안내 문구(§5.4 학습 초안 — 예시 양식에 글로 적힌 작성 안내 '(16pt)'·'줄간격 170이상'): 묶음 manifest 의 guide_phrases 로 남아 서식 점검(engine/agency/leftover.js known)이 '남은 안내 글'로 알아본다
const guidePhrasesArg = z.array(z.string().trim().min(1).max(200)).max(60).optional();
// [hwpx-cowork] 2026-12-11 레인 W: 서식 점검의 '남은 틀 글' 설정 — check:false 면 그 갈래를 세지 않고, keep 의 글(자리 표시·안내 문장)은 남은 틀 글로 세지 않는다(manifest.leftover → server/format-check-service.js)
// [hwpx-cowork] 2026-12-18 서식 점검의 '남은 틀 글' 갈래를 뺐다(server/format-check.js) — 앞 판 안내대로 주는 호출이 거절되지 않게 받기만 한다(효과 없음, 안내에서 뺌)
const leftoverArg = z.object({ check: z.boolean().optional(), keep: z.array(z.string().trim().min(1).max(120)).max(50).optional() }).strict().optional();
// [hwpx-cowork] 2026-12-13 문서 틀(사용자 지시 — 0수준 영역 + 영역 안 수준 + 예시 답변 ops, engine/agency/frame.js): AI 는 예시를 위에서 아래로 자른 0수준 영역의 시작 문단(from)과
// 이름만 낸다(다음 영역의 from 앞까지가 그 영역). optional = 새 문서에 그 내용이 없으면 빼는 영역(부록 등), varies = 주제에 따라 이름·수가 바뀌는 영역(분석 방법 장 등),
// repeat = 같은 틀로 되풀이할 수 있는 영역, note = 그 영역에 무엇을 쓰는지·안에서 늘 지키는 하위 틀(끝의 요약 표 등). 영역 안 수준과 ops 는 서버가 예시에서 만든다
const frameRegion = z.object({ from: z.string().regex(/^s\d+\/p\d+$/), name: z.string().trim().min(1).max(40).regex(/^[^{}<>\x00-\x1f]+$/), note: z.string().trim().max(300).optional(),
  optional: z.boolean().optional(), varies: z.boolean().optional(), repeat: z.boolean().optional() }).strict();
const joinLines = (v) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.map((x) => x.trim()).filter(Boolean).join(' ') : v);
const basisArg = z.object({
  kind: z.enum(['form', 'example', 'mixed']).optional(),
  // [hwpx-cowork] 2026-12-18 글 배열로 줘도 받는다(이어 붙임) — 샘플 30개 평가: 12건이 observed·suggested 를 배열로 줘 거절됐다
  observed: z.preprocess(joinLines, z.string().trim().max(500)).optional(), suggested: z.preprocess(joinLines, z.string().trim().max(500)).optional(),
}).strict();
const frameArg = z.object({ regions: z.array(frameRegion).min(1).max(FRAME_REGION_MAX), basis: basisArg.optional() }).strict().optional();
const GUIDE_HEAD = '## 양식의 작성 안내';
const GUIDE_SECTION = /\n*## 양식의 작성 안내\n[\s\S]*?(?=\n## |$)/u;
// 숫자 칸 없음 — 모양 값은 서버가 예시 문단에서 읽는다
// [hwpx-cowork] 2026-12-11 레인 W: 역할 스타일 30 → 200(30쪽 공고문 학습 실험 3회 — AI 가 36~38개를 냈다가 30개로 줄여 다시 내며 목차 제목·목차 항목 같은 실제 역할을 버렸다).
// 한 문서의 스타일 번호는 한/글 HWP 에서 한 바이트라 들인 뒤 문서 스타일이 255 를 넘지 않게 — 기본 세트 20여 개 + 200
const STYLES_MAX = 200;
// [hwpx-cowork] 2026-12-12 표 꼴이 담지 못한 칸 안 개체의 이름 글('묶음 도형 2개·수식 1개')
const lostNames = (lost) => lost.names.slice(0, 4).map(([label, n]) => `${label} ${n}개`).join('·') + (lost.names.length > 4 ? ' 등' : '');
/**
 * [hwpx-cowork] 2026-12-22 학습 이름의 기호 — 스타일 이름의 < > 는 문서에 쓰지 못하고(engine/formatting.js defineStyle), 이름의 { } 는 {{이름}} 자리 표기와 겹친다.
 * 예전에는 이름 하나로 skill_save 전체가 거절됐다(운영 12-19 「… <> 도표 제목」). 모델이 흔히 내는 꼴을 거절하지 않게 닮은 글자(〈 〉 ( ))로 바꿔 받고 영수증 notes 로 알린다.
 * 같은 이름은 어느 칸·어느 판에서든 늘 같은 이름이 된다 — 칸마다 다르게 두거나 겹칠 때 번호를 붙이면 스타일·역할·지침·다음 판이 서로 다른 이름을 부른다.
 * 서로 다른 두 이름이 같아지면 목록마다 있는 겹침 검사(DUPLICATE_NAME)가 알린다. 저장된 묶음의 이름은 고쳐 쓰지 않는다.
 */
const NAME_LISTS = [['styles', 'name'], ['writing_roles', 'name'], ['sentences', 'role'], ['slots', 'name'], ['tables', 'name'], ['images', 'name'], ['skeletons', 'name']];
const NAME_SWAP = { '<': '〈', '>': '〉', '{': '(', '}': ')' };
const WRAPPED_NAME = /^\{+\s*([^{}]*[^{}\s][^{}]*?)\s*\}+$/u;   // 이름 전체를 감싼 {{이름}} = 자리 표기를 이름째 준 것 — 괄호를 벗긴다
const cleanName = (n) => (WRAPPED_NAME.exec(n)?.[1] ?? n).replace(/[<>{}]/g, (c) => NAME_SWAP[c]).replace(/[\x00-\x1f]+/g, ' ').trim();
/** 이름 칸의 모든 이름 — 학습 입력에도 묶음 manifest 에도 쓴다 */
const namesOf = (x) => [...NAME_LISTS.flatMap(([key, field]) => (Array.isArray(x?.[key]) ? x[key] : []).map((y) => y?.[field])), ...(Array.isArray(x?.frame?.regions) ? x.frame.regions : []).map((r) => r?.name)]
  .filter((n) => typeof n === 'string').map((n) => n.trim());
/** 학습 입력의 이름 칸을 고친다 → { op, renamed: [[준 이름, 저장하는 이름]] }(고칠 것이 없으면 op 그대로). 지침 글은 앞 판의 이름을 읽은 뒤 savedNames 가 고친다 */
export function tidySkillNames(op) {
  const names = new Map(op && typeof op === 'object' && !Array.isArray(op) ? namesOf(op).filter((n) => /[<>{}\x00-\x1f]/.test(n) && cleanName(n)).map((n) => [n, cleanName(n)]) : []);
  if (!names.size) return { op, renamed: [] };
  const list = (items, field) => items.map((x) => (typeof x?.[field] === 'string' && names.has(x[field].trim()) ? { ...x, [field]: names.get(x[field].trim()) } : x));
  const out = { ...op };
  for (const [key, field] of NAME_LISTS) if (Array.isArray(op[key])) out[key] = list(op[key], field);
  if (Array.isArray(op.frame?.regions)) out.frame = { ...op.frame, regions: list(op.frame.regions, 'name') };
  return { op: out, renamed: [...names] };
}
/**
 * [hwpx-cowork] 2026-12-22 지침 글(instructions·append·remove)이 바꾸기 전 이름으로 부른 것 → 저장하는 이름 — 쓰는 AI 는 지침의 이름으로 스타일을 찾는다.
 * 이번에 바꾼 이름(renamed)과 앞 판을 저장할 때 바꾼 이름(old.renamed) 가운데 지금 쓰는 이름의 것만 본다: 처음부터 괄호가 든 이름은 건드리지 않는다.
 * 가져온 묶음의 표는 믿지 않는다 — cleanName 이 만드는 짝이 아니면 버린다(보통 글을 다른 이름으로 바꾸는 표를 막는다).
 *  - {{이름}} 은 지침 글에서 자리 표기라 그대로 둔다
 *  - 세 글자 이하거나 이름 전체가 <…> 인 이름(<표>·<표 제목>)은 문서에 쓸 글을 적은 것일 수 있어 「…」로 부른 것만
 * → { op, renamed: 묶음 manifest.renamed 에 적을 것, fix: 글 하나를 고치는 함수 }(고칠 글이 없으면 op 그대로)
 */
export function savedNames(op, old, renamed = []) {
  const now = new Set(namesOf({ ...old, ...op })); const known = Array.isArray(old?.renamed) ? old.renamed : [];
  const pairs = [...new Map([...known, ...renamed].filter((x) => Array.isArray(x) && typeof x[0] === 'string' && x[0].length <= 160 && x[0] !== x[1] && cleanName(x[0]) === x[1]))]
    .filter(([a, b]) => now.has(b) && !now.has(a) && !WRAPPED_NAME.test(a) && /[\p{L}\p{N}]/u.test(a));
  const words = [...pairs].sort((a, b) => b[0].length - a[0].length).map(([a, b]) => (a.length < 4 || /^<[^<>]*>$/u.test(a) ? [`「${a}」`, `「${b}」`] : [a, b]));
  let hit = false; const fix = (v) => { const t = typeof v === 'string' ? words.reduce((s, [a, b]) => s.split(a).join(b), v) : v; if (t !== v) hit = true; return t; };
  const lines = (x) => ({ ...x, ...(x.section != null ? { section: fix(x.section) } : {}), lines: x.lines.map(fix) });
  const out = { ...op, ...(op.instructions != null ? { instructions: fix(op.instructions) } : {}), ...(op.append ? { append: lines(op.append) } : {}), ...(op.remove ? { remove: lines(op.remove) } : {}) };
  return { op: hit ? out : op, renamed: pairs, fix };
}
export const SkillSaveSchema = z.object({
  op: z.literal('skill_save'), name: z.string().trim().min(1).max(SKILL_LIMITS.name), command: z.string().trim().max(SKILL_LIMITS.command).optional(),
  description: z.string().max(SKILL_LIMITS.description).optional(), instructions: z.string().trim().min(1).max(SKILL_LIMITS.agencyOwn).optional(),
  macros: MacroList.optional(),
  styles: z.array(styleItem).max(STYLES_MAX).optional(), source: z.string().min(1).max(64).optional(), reason: z.string().max(500).optional(),
  slots: slotsArg, mask: maskArg, examples: examplesArg, prompts: promptsArg, tables: tablesArg, images: imagesArg, skeletons: skeletonsArg, writing_roles: WritingRolesArg,
  sentences: sentencesArg, guide_phrases: guidePhrasesArg, leftover: leftoverArg, frame: frameArg, keep_styles: keepStylesArg,
  // [hwpx-cowork] 2026-12-04 매크로만 담은 묶음(지침 없이 뼈대·표 꼴만 — skill 고르기·/명령에는 보이지 않고 매크로 메뉴·문서 지정에만)
  macros_only: z.boolean().optional(),
}).strict().refine((o) => o.instructions || o.macros_only, { message: 'instructions 가 필요합니다(매크로만 담는 묶음은 macros_only:true)' })
  .refine((o) => !o.macros_only || o.skeletons?.length || o.tables?.length || o.macros?.length, { message: 'macros_only 묶음에는 skeletons·tables 가운데 하나가 필요합니다' })
  .refine((o) => !o.macros_only || !o.writing_roles?.length, { message: 'writing_roles에는 매크로 전용이 아닌 기관 서식 묶음이 필요합니다' });
export const SkillUpdateSchema = z.object({
  op: z.literal('skill_update'), skill: z.string().trim().min(1).max(60),
  instructions: z.string().trim().min(1).max(SKILL_LIMITS.agencyOwn).optional(),
  append: z.object({ section: z.string().trim().min(1).max(60), lines }).strict().optional(),
  remove: z.object({ section: z.string().trim().min(1).max(60).optional(), lines }).strict().optional(),
  description: z.string().max(SKILL_LIMITS.description).optional(),
  macros: MacroList.optional(),
  styles: z.array(styleItem).max(STYLES_MAX).optional(), source: z.string().min(1).max(64).optional(), reason: z.string().max(500).optional(),
  slots: slotsArg, mask: maskArg, examples: examplesArg, prompts: promptsArg, tables: tablesArg, images: imagesArg, skeletons: skeletonsArg, writing_roles: WritingRolesArg,
  // [hwpx-cowork] 2026-12-06 문장 본보기만 더하기 — 기본은 저장된 예시에서 읽고, sentences_source 를 주면 지금 문서('document') 또는 그 HWPX 첨부에서 읽는다(다른 항목은 그대로)
  sentences: sentencesArg, sentences_source: z.string().min(1).max(64).optional(), guide_phrases: guidePhrasesArg, leftover: leftoverArg, frame: frameArg, keep_styles: keepStylesArg,
// [hwpx-cowork] 2026-12-03 저장된 예시의 자리나 가릴 이름만 고치는 요청도 한 판이다(예시 요청·함께 배울 예시만 바꾸는 것도).
}).strict().refine((o) => o.instructions || o.append || o.remove || o.styles || o.slots?.length || o.mask?.length || o.description != null || o.examples || o.prompts || o.macros?.length || o.tables || o.images || o.skeletons || o.writing_roles || o.sentences || o.guide_phrases || o.leftover || o.frame || o.keep_styles, { message: '지침·설명·스타일·작성 관례·뼈대·표 꼴·그림·칸 자리·가릴 이름·예시·예시 요청·매크로·문장 본보기·문서 틀 가운데 고칠 항목이 필요합니다' })
  .refine((o) => !o.sentences_source || o.sentences, { message: 'sentences_source 는 sentences 와 함께 줍니다' })
  .refine((o) => !o.keep_styles || o.styles, { message: 'keep_styles 는 styles 와 함께 줍니다 — 예시를 다시 읽어 쓰는 스타일과 옮길 스타일을 함께 정한다' });

export const SkillAssignSchema = z.object({ op: z.literal('skill_assign'), skill: z.string().trim().min(1).max(80).nullable(), version: z.number().int().min(1).max(9999).optional(), reason: z.string().max(500).optional() }).strict();

export const SKILL_BRIEF = [
  // [hwpx-cowork] 2026-12-04 늘 보이는 글은 진입점만 싣고 예시와 선택 인자는 요청할 때 읽는다.
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 안내는 통째(id='skill' — 2만여 자) 대신 그 op 를 쓰는 장면 절(SKILL_SCENES — 각 절 머리에 장면 차례가 있다)
  "{op:'skill_save', name, instructions, skeletons?} — 예시로 기관 서식 skill 저장. read(view='guide', id='skill:learn'(매크로만이면 'skill:macro'))",
  "{op:'skill_update', skill, …} — 기관 서식 skill 고치기. read(view='guide', id='skill:learn'(매크로만이면 'skill:macro'))",
  "{op:'skeleton', after, attachment_id, name, fill?, edits?, codes?, new_section?, page_break_before?, page_setup?, drop_emptied_lines?} — skill의 XML 뼈대 넣기(fill 항목 = {find, with} 또는 edit 의 op 하나 — 주소는 뼈대 HWPX 의 주소). read(view='guide', id='skill:write'(쓴 문서 바꾸기면 'skill:convert'))",
  "{op:'skill_assign', skill:'이름'|null} — 기관 서식 skill 을 이 문서의 서식으로 지정(문서 전체를 그 서식으로 쓰거나 바꿀 때 — 뒤 요청의 format 이 그 skill, 묶음이 문서 첨부로 붙는다. null = 지정 풀기). read(view='guide', id='skill:write'(쓴 문서 바꾸기 'skill:convert' · 다른 skill 의 표·스타일 몇 개만 'skill:borrow'))",
];

// 2026-12-03 실제 Codex 실행: 모델이 예시를 내려받아 파이썬으로 문단 XML 을 고친 HWPX 를 올려 끼웠다 → 로고·그림·스타일 이름이 빠졌다(역할 스타일 쓰임 0/7)
// [hwpx-cowork] 2026-12-03 기본계획처럼 본문과 붙임이 긴 요청에서도 생성과 완료를 같은 경로로 안내한다.
// [hwpx-cowork] 2026-12-03(사용자 지시 — skill 재설계) → 2026-12-04 학습은 XML 뼈대 중심, 예시 범위 끼워 넣기도 현행대로 허용. 표·상자 = table {rows, look}, 그림 = figure {image}, 글 = insert {style}
// [hwpx-cowork] 2026-12-04 대기 중 같은 제안에서 고치는 법과 반영 뒤의 일반 편집을 모두 안내한다.
// [hwpx-cowork] 2026-12-04(운영 실측 — 동대문·영등포·문체부·시험 문서·아산 작성본 비교 private/compare-20261204/SUMMARY.md) 쓰는 원칙 세 가지: 빌려쓰기·표 만들기 네 길·원문 보존
export const BORROW_LINE = "빌려쓰기 원칙(기본): 글자·문단 모양은 역할 스타일 이름(style)으로 빌려 쓴다 — 예시와 같은 모양이면 insert 문단에 format·char·paragraph 를 덧붙이지 않고, 표 꼴 칸도 style 만 준다. 예시와 다르게 하려는 곳(일부 굵게·기울임·크기 변화 등)만 runs 나 format 으로 자세히 정한다 — 적은 값은 그대로 반영된다(스타일 위에 덧붙이면 영수증에 참고로 알린다). 새 쪽은 format:{paragraph:{pageBreakBefore:true}}.";
export const TABLE_WAYS_LINE = "표 만들기(네 길): ① 예시와 같은 구조의 표·상자(줄·칸 수가 같다) = {op:'table', after, like:{attachment_id:<이 skill 첨부>, resource:'agency/example.hwpx', table:'<표 꼴 줄의 예시 표 주소>'}, rows} — 칸 너비·높이·병합까지 예시 그대로, rows 만 새 글 ② 고정 글·로고가 든 띠·상자 = {op:'skeleton', name, fill}(뼈대) ③ 줄 수가 바뀌는 자료 표 = {op:'table', rows, header_rows, look:{attachment_id, name:'<grid 꼴 이름>'}} ④ 여러 쪽 붙임처럼 큰 범위 = {op:'insert_document', attachment_id, resource:'agency/example.hwpx', from, to, fill}. 고정 꼴(fixed)의 rows 에 적힌 글(예: '문화체육관광부')은 고정 글이라 그대로 쓰고 '…' 칸만 새 글로 채운다. 칸 안 여러 줄(□·· 글머리 줄의 내어쓰기·굵게)은 ②·④ 에서 칸 문단마다 예시 꼴 그대로 오고(글은 fill), ③ 으로 지은 표의 칸 문단은 칸 꼴의 스타일 하나다. 도식 표(칸 테두리로 그린 상자·연결선 — '문서 틀'의 「도식 표」)는 구조가 같으면 ①·④ 로 예시를 옮기고, 구조가 다르면 새 도식 표 {op:'table', after, diagram}(read(view='guide', id='diagram')) 또는 그림(figure svg)으로 그린다.";
export const SOURCE_KEEP_LINE = "원문 보존: 작성용 원문(평문)이 주어지면 문장·순서·구두점을 그대로 옮긴다(오타도 고치지 않는다) — 톤앤매너 규칙은 원문에 없는 새 글에만 쓴다. 요약·항목 수도 원문을 따른다: 뼈대·꼴의 자리가 원문보다 많으면 남는 자리는 지운다(뼈대 안 표 줄은 edits 의 delete_rows, 문단은 반영 뒤 delete_paragraphs) — 자리를 채우려고 글을 지어내지 않는다.";
const FILL_LINE = '넣은 대기 제안(뼈대·표·그림) 안 주소는 아직 문서에 없다. 한 제안에서 고치려면 skeleton의 fill·edits 또는 table의 rows·look·edits를 함께 보낸다. 반영한 뒤에는 read로 실제 주소를 확인해 replace·table_edit로 후속 편집할 수 있다.';
const NO_FILE_LINE = "이 skill 로 쓸 때 HWPX 파일을 새로 만들지 않는다 — 뼈대는 skeleton {after, attachment_id:<이 skill 첨부>, name, fill}, 표·상자는 table {rows, look:{attachment_id:<이 skill 첨부>, name}}, 그림은 figure {attachment_id:<이 skill 첨부>, image}, 글은 insert {style}(핵심어 굵게는 runs). 뼈대로 다루기 비효율적인 예시 범위(여러 쪽 붙임 등)는 insert_document {attachment_id:<이 skill 첨부>, resource:'agency/example.hwpx', from, to, fill} 로 그대로 넣을 수 있다.";
// [hwpx-cowork] 2026-12-10 §5.1-9 skill 안내를 장면별 절로(read(view='guide', id='skill:<장면>') — 필요한 절만 읽게, id='skill' 은 모두).
// 줄 글은 예전 SKILL_GUIDE 그대로 같은 차례로 나눠 두고(되풀이만 걷음), 장면은 그 조각을 모은다(skillGuide). 새 줄은 쓰임에 맞는 조각에 더한다
export const SKILL_SCENES = { learn: '예시로 배우기·고치기', write: '빈 문서·새 내용 쓰기', convert: '이미 쓴 문서를 이 서식으로 바꾸기', borrow: '다른 skill 의 표 꼴·스타일 몇 개만', macro: '매크로' };
const SCENE_INDEX = `장면별 안내: ${Object.entries(SKILL_SCENES).map(([k, v]) => `id='skill:${k}'(${v})`).join(' · ')} — read(view='guide', id='skill') 은 모두.`;
const PROFILE_LINES = [   // 예시 서식 분석(배우기)
  // [hwpx-cowork] 2026-12-10 학습 초안(§5.4-2 — server/agency-draft.js)
  "■ 학습 초안: read(view='skill_draft', id?:<HWP·HWPX 첨부 aid>) — 서버가 예시에서 센 역할(꼴 묶음·쓰인 수)·뼈대 후보·표 꼴·작성 관례 근거·칸 자리·안내 문구(guide_phrases)로 그대로 낼 수 있는 skill_save 인자와 후보별 근거(candidates)를 준다. 이름·use·뺄 항목·톤앤매너를 고쳐 skill_save 로 낸다.",
  // [hwpx-cowork] 2026-12-11 사용자 지시 — 검증예시5: 초안의 writing_roles 를 빼고 저장해 빈 줄의 크기·수가 skill 에 남지 않았다(빈 줄 64개가 본문 크기로)
  "· 초안의 writing_roles 는 빼지 않는다 — 서버가 그 역할 문단 앞뒤 빈 줄의 수·크기·줄 간격과 새 쪽 시작을 세어 skill 에 남기고, 쓸 때 그 역할 스타일로 넣은 문단에 그대로 더한다(역할 ↔ 스타일은 samples 문단의 스타일로 잇는다). 대표 문단을 바꾸면 samples 에 그 역할 스타일의 글 문단을 넣는다.",
  "■ 예시 서식 분석: read(view='style_profile', id?:<HWP·HWPX 첨부 aid>, at?:'s0/p2..p20') — 생략하면 현재 문서 전체. 구조·서식·조판 부호와 작성 관례의 관찰 횟수 및 근거 주소를 준다. 구역이나 본문 범위를 지정할 수 있다.",
  "· 여러 예시의 관례를 대조하려면 comparison_ids:[첨부 aid,…]를 준다. 예시별 최빈값과 근거 주소, 관찰 누락·동률·최빈값 차이를 알려 준다. 동일 최빈값도 관찰된 공통 경향으로 기록하고, 꼭 지킬 규칙인지는 문맥과 지시로 확인한다.",
  "· 표 칸·캡션·글상자·각주 등 안쪽 문단의 작성 관례는 style_profile의 nested_conventions.items에서 본다. 관찰 횟수와 근거 주소로 같은 쓰임의 문단을 골라 writing_roles에 넣는다.",
  "· 같은 용도의 문단을 골라 skill_save·skill_update의 writing_roles:[{name:'본문',samples:[{at:['s0/p2','s0/p5']},{example:2,at:['s0/p3','s0/p7']}]}로 기록한다. 제목·본문·주석처럼 쓰임이 다르면 역할을 나눈다. 등록한 입력 자리와 빈 문단은 근거에서 제외한다. 서버는 그 문단들의 앞뒤 빈 문단 수·모양, 새 쪽 시작(쪽 나눔·구역), 번호 꼴의 띄어쓰기('제 1 장'·'1. ')와 글자 벌림('목     차')도 센다.",
  "· style_profile.form_fields에 쓰기 가능한 누름틀 주소가 있다. slots:[{name:'접수일',at:'s0/p2#c0'}]로 등록하면 값만 가리고 안내문과 주변 글을 살린다. 양식 복제의 fields:{접수일:'새 값'} 또는 insert_document.fill:[{find:'{{접수일}}',with:'새 값'}]로 채운다.",
  "· 여러 문단에 걸친 누름틀의 끝은 style_profile.form_fields.items[].to에 있다. 범위 재현에서는 누름틀 시작부터 끝까지 선택한다. 누름틀 값의 줄바꿈은 새 문단이 된다.",
];
// [hwpx-cowork] 2026-12-18 writing:{role}·format.writing·notes_writing·writing.dates 를 없앴다(사용자 지시 — 샘플 30개 평가에서 쓰이지 않음). 새 쪽·앞뒤 빈 줄은
// 역할 스타일로 넣은 문단에 서버가 기본으로 맞춘다(server/agency-spacing.js layoutWritingOps), 글 관례(앞 공백·끝 문장부호·번호 꼴·글자 벌림·날짜 표기)는 AI 가 글에 쓴다
const WRITING_LINES = [   // 새 문단의 작성 관례(쓰기·바꾸기)
  "· 지정한 기관 서식의 역할 스타일(style)로 넣은 새 문단은 서버가 그 역할의 예시 근거(writing_roles)에 맞춰 새 쪽(쪽 나눔)과 앞뒤 빈 줄(수·크기 — 같은 호출의 이웃 빈 문단을 세어 모자란 만큼만)을 더하고 영수증 notes 로 알린다. 근거가 예시마다 갈리면 그대로 둔다. 그 쪽 나눔을 빼려면 그 문단에 format:{paragraph:{pageBreakBefore:false}} 를 준다.",
  "· 앞 공백·끝 문장부호·번호 꼴 띄어쓰기('제 1 장'·'1. ')·글자 벌림('목     차')·날짜 표기(구분자·앞자리 0·요일)는 예시 꼴대로 글에 쓴다 — 서버는 글을 바꾸지 않고, 번호 꼴·글자 벌림이 예시와 다르면 영수증 notes 로 알린다.",
  // [hwpx-cowork] 2026-12-11 사용자 지시 — 쪽 채우기 빈 문단을 따라 하지 않게(글 분량이 바뀌면 채운 빈 문단이 다음 쪽 머리에 남는다)
  "· 새 쪽에서 시작할 글은 쪽 나눔(insert 문단의 format:{paragraph:{pageBreakBefore:true}}·역할 스타일의 새 쪽·skeleton·insert_document 의 new_section·page_break_before)으로 낸다 — 빈 문단을 채워 쪽을 넘기지 않는다(글 분량이 바뀌면 남은 빈 문단이 다음 쪽 머리에 온다). 빈 줄은 SKILL.md 의 '빈 줄 크기'(다음 줄의 역할마다)대로 한 줄씩 — 역할 스타일 문단 앞뒤는 서버가 더하고, 직접 넣을 때는 {text:'', style:<빈 줄 스타일>}. 적히지 않은 역할 앞 빈 줄의 기본은 바탕글 빈 문단.",   // [hwpx-cowork] 2026-12-11 레인 W(실험 8 점검 A3·B14)
  "· 이미 있는 문단을 이 서식으로 바꿀 때는 format {at, style} 로 역할 스타일을 입히고(at 은 문단 목록·범위·{same_as:'s0/p12'}), 새 쪽은 format:{paragraph:{pageBreakBefore:true}}, 빈 줄은 insert 의 빈 문단으로 낸다.",
  "· 양식 복제의 날짜 자리는 slots:[{name:'작성일',at:'s0/p3',type:'date'}]로 배우고 fields:{작성일:{date:'2028-02-29'}}로 채운다(월 단위 값은 YYYY-MM).",
];
const SECTION_COPY_LINES = [   // 예시 구역의 개요 번호·머리말 옮기기(바꾸기)
  "· 구역의 개요 번호 정의는 style_profile의 sections.items[].outline_numbering에서 확인한다. 역할이 구역의 개요 번호를 따르고 그 꼴도 재현하려면 {op:'section', section:<대상 구역>, outline_from:{attachment_id, resource?, section:<예시 구역>}}를 쓴다. 두 구역 번호는 0부터 센다.",
  "· 예시 구역의 머리말·꼬리말·바탕쪽은 {op:'section', section:<대상 구역>, page_parts_from:{attachment_id, resource?, section:<예시 구역>, parts?}}로 옮긴다. parts:['header','footer','master_page']에서 바꿀 종류만 고를 수 있다. 생략하면 세 종류 모두 바꾸며, 번호는 0부터 센다.",
  // [hwpx-cowork] 2026-12-10 쪽 설정 한 번에(engine/page-layout.js sectionSetupFrom)·예시 문단으로 스타일 짓기(engine/agency/style-define-from.js)
  "· 예시 구역의 용지·여백·쪽 번호 시작·머리말·꼬리말·바탕쪽·쪽 번호를 한 번에: {op:'section', section:<대상 구역>, setup_from:{attachment_id, resource?, section:<예시 구역>}}. 용지가 바뀌면 본문 폭을 넘는 표·그림은 본문 폭으로 줄인다(fit — 영수증에 목록, 끄려면 fit:false).",
  "· 예시 문단 하나로 스타일 짓기: {op:'styles', define:[{name:'장 제목', from:{at:'s2/p6', attachment_id?}}]} — 문단 모양(탭·문단 머리 번호)·글자 모양·언어별 글꼴을 그 문단(같은 역할 문단의 대표 값)에서. 같은 호출의 insert·replace·format 이 그 이름을 style 로 쓴다.",
  "· 머리말·꼬리말 시작 문단은 style_profile의 sections.items[].page_parts.anchors에서 확인한다. 손볼 문서의 문단 순서가 다르면 page_parts_from에 anchors:[{from:2,to:3}]처럼 원본·대상 구역 안의 문단 번호를 지정한다. 생략하면 같은 번호의 문단에 둔다.",
];
const MACRO_LINES = [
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
];
// [hwpx-cowork] 2026-12-21 사용자 지시 — 이름을 다시 '기관 서식'으로(12-20 에 머리에 밝힌 '서식묶음' 이름을 걷음 — 12-20 전 글)
const INTRO_LINE = '기관 서식 skill(실험 — v3): 예시 문서를 배워 skill 로 저장하고, 그 skill 로 같은 서식의 문서를 쓴다. skill = 문서 틀(예시를 위에서 아래로 본 0수준 영역 → 영역 안 수준 + 영역마다 그대로 내면 예시가 다시 지어지는 예시 답변 ops — 서버가 만든다) + XML 뼈대(예시에서 그대로 쓸 개체 — 제목 상자·장 머리 띠·표지 등, AI 가 고른다) + 서식의 묘사(역할 스타일·표 꼴·그림·용지 — 값은 서버가 예시에서 읽어 JSON 으로) + 톤앤매너(지침 글). 글은 AI 가 새로 쓰고, 뼈대에 든 예시 글도 fill 로 바꾼다. 학습은 뼈대 중심이고, 뼈대로 다루기 비효율적인 큰 범위는 예시 범위 끼워 넣기(insert_document {resource, from, to, fill})도 쓸 수 있다.';
const SAVE_LINES = [
  '■ 저장 {op:\'skill_save\', name, command?, description?, instructions, frame?, styles?, skeletons?, tables?, images?, source?}',
  // [hwpx-cowork] 2026-12-13 문서 틀(engine/agency/frame.js — 사용자 지시: 위에서 아래로 0수준 영역 → 영역 안 수준, 예시를 다시 짓는 예시 답변)
  "· frame:{regions:[{from:'s0/p0', name:'표지', note?, optional?, varies?, repeat?}, {from:'s0/p10', name:'본문 1 개요'}, …]} — 문서 틀의 0수준 영역: 예시를 위에서 아래로 차례대로 자른 큰 덩어리. from = 영역의 첫 본문 문단(표 칸이 아니라 그 표를 품은 본문 문단), 다음 영역의 from 앞까지가 그 영역이다(문서의 첫 문단부터 — 구역이 바뀌는 곳은 서버가 늘 나눈다). optional = 새 문서에 그 내용이 없으면 빼는 영역, varies = 주제에 따라 이름·수가 바뀌는 영역, repeat = 같은 틀로 되풀이할 수 있는 영역, note = 그 영역에서 관찰한 배치·역할과 활용 예. 영역 안의 수준(0수준 제목·머리 개체 → 1수준 → 2수준 …: 글이 시작하는 자리가 깊을수록 아래 수준, 개체는 바로 앞 글의 아래)과 영역마다의 예시 답변(그대로 내고 모두 반영하면 예시의 그 영역이 다시 지어지는 edit ops)은 서버가 예시에서 만들어 묶음의 agency/frame.json 에 담는다. 주지 않으면 서버가 영역을 나눈다(구역 시작·맨 위 제목 꼴·되풀이하는 머리 개체 — 영수증 frame.names 로 확인).",
  // [hwpx-cowork] 2026-12-14 도식 표(사용자 지시 — 학습 때부터 도식임을 알린다)
  "· 초안·문서 틀의 「도식 표 R×C」 = 칸 테두리로 그린 상자·연결선(체계도·관계도·절차도 — 서버가 빈 칸·선 없는 변·화살표로 가린다). 그 영역 note 에 도식이 담는 내용(단계·기관·절차와 그 관계)과 새 주제에서 바뀌는 것(상자 수·이름)을 적는다 — 쓰는 AI 는 그 영역을 읽으면 도식의 꼴(diagram)을 받아 예시를 옮기거나, 새 도식 표·그림으로 그린다.",
  "· 예시 답변의 글 문단은 그 문단의 역할 스타일로 적힌다(스타일과 다른 값만 format 으로) — 역할이 없는 글 문단은 예시 문단을 통째로 옮기는 op 가 되므로(영수증 notes 가 그 문단을 알린다) 쓰인 꼴마다 styles 에 역할을 둔다.",
  // [hwpx-cowork] 2026-12-14 같은 꼴의 역할(사용자 지시 — 꼴이 같아도 역할은 따로 스타일, 차례는 스타일로 모은다: engine/agency/same-look.js)
  // [hwpx-cowork] 2026-12-21 예시 차례 학습 — 서버가 수준·항목 꼴을 센다(engine/agency/toc-learn.js)
  "· 예시에 차례가 있으면 서버가 항목마다 본문 제목과 맞춰 수준(들여쓰기)과 수준별 항목 꼴을 센다 — 여러 수준이 한 스타일 + 직접 서식이면 수준마다 차례 스타일 역할('차례 n수준')을 더해 입히고, SKILL.md '차례' 줄에 수준마다 모을 제목 스타일·항목 스타일을 담은 toc op 를 적는다(영수증 toc·notes). 차례 항목이 가리키는 본문 제목은 역할 스타일로 둔다(그래야 차례가 그 수준으로 모은다).",
  "· styles:[{name:'기관 1수준', from:'s0/p5', peers?:false|['s0/p9','s0/p20..s0/p22','s0/p3/n1..n6']}] — 같은 본문 글머리·기존 스타일·들여쓰기에서 글자 모양을 배운다. 같은 기호의 쓰임이 여럿이면 peers:false로 대표 문단만 고른다. 역할은 꼴과 따로 센다 — 제목·장 제목·본문·주석이 모두 같은 글꼴·크기·문단 모양이어도 역할마다 스타일을 하나씩 둔다(차례·서식 점검은 스타일로 모은다). 같은 꼴을 여러 역할이 쓰면 peers 목록에 그 역할의 다른 예시 문단(주소·범위)을 적는다 — 적은 문단이 먼저고, 적지 않은 문단은 서버가 글머리·영역 머리(frame.regions)·글의 생김(짧은 제목 꼴/문장)으로 가르고 영수증 notes 에 알린다(초안은 꼴이 같은 역할에 peers 를 적어 둔다). 문단 모양은 같은 글머리 문단들의 최빈값(같으면 대표 문단 값), 언어별 글꼴은 대표 문단의 짝이 그 한글 글꼴 글자의 절반을 넘거나 예시 전체에서 95% 이상 짝인 값이다.",
  "· 선택된 문단의 원본 정의를 쓴다. 번호 시작값과 번호 꼴, 탭, 문단 테두리와 배경도 역할 스타일에 들어가며 들여올 때 그 정의가 참조하는 그림 파일도 함께 옮긴다.",
  // [hwpx-cowork] 2026-12-14 예시를 스타일로 적용해 저장(사용자 지시 — engine/agency/style-from.js applyRoleStyles·server/agency-example.js pruneExampleStyles)
  "· 저장되는 예시는 역할 스타일이 적용된 문서다: 서버가 역할 문단마다 그 스타일의 문단 모양·글자 모양을 입히고, 문단 일부의 굵게·밑줄·색 같은 강조는 조각의 글자 모양으로 남긴다(강조는 스타일이 아니다). 예시 작성자가 같은 스타일로 묶은 문단은 그 스타일 문단 대부분이 든 역할로 넓힌다. 역할이 없는 본문 글 문단은 영수증 notes 에 예시 스타일별로 알린다 — 같은 역할이면 peers 에, 다른 꼴·뜻이면 역할을 더한다(표 칸·글상자 안 문단은 표·상자째 옮겨진다). 정렬·여백·들여쓰기·문단 머리·쪽 나눔·글자 크기·글꼴이 스타일과 다른 문단은 그 꼴을 남기고 영수증 notes 에 알린다 — 그 꼴에 뜻이 있으면(양식 안 번호 항목 등) 그 문단을 peers 로 묶은 다른 역할로 나눈다. 예시에서 쓰이지 않는 스타일은 묶음에서 빠진다 — 사람이 옮기라고 한 예시 스타일(예: '이 참고문헌 스타일을 이 서식의 참고문헌으로')은 그 스타일이 쓰인 문단이 있으면 styles 의 역할로, 쓰인 문단이 없으면 keep_styles:[{style:'<예시의 스타일 이름>', example?}]로 남긴다(역할 스타일과 함께 들인다).",
  // [hwpx-cowork] 2026-12-11 빈 줄 역할 스타일(사용자 지시 — AI 는 빈 줄을 스타일로 배우는 길을 고른다, engine/agency/style-from.js paragraphStyleFormat)
  // 같은 날 30쪽 공고문 실험: 학습 AI 가 '빈 줄 8pt 한 줄'로 적어 ①(4pt)·※(1pt) 앞까지 8pt 가 되었다 — 크기는 다음 줄 역할로
  "· 빈 줄 스타일: 역할 스타일은 글자가 있는 문단에서 글자 모양을 배운다. 예외로 from 에 빈 문단(글 없는 줄)을 주면 그 빈 줄의 글자 크기·줄 간격을 그대로 가진 빈 줄 스타일이 된다 — 항목 사이 작은 빈 줄(1~8pt)처럼 크기가 정해진 빈 줄은 이렇게 저장하고(크기가 여럿이면 크기마다 하나), SKILL.md 에 '어느 역할 앞에 「이름」 빈 줄 한 줄'로 적는다 — 빈 줄의 크기는 흔히 다음 줄의 역할로 정해진다(서버가 센 값은 SKILL.md 의 '빈 줄 크기' 줄). 역할마다 그 크기로 적는다. 쓸 때는 {text:'', style:'그 이름'}. 빈 줄을 '앞 항목과 같은 스타일의 빈 문단'으로 적지 않는다 — 그 스타일의 글자 크기(본문 크기)가 되어 예시보다 큰 빈 줄이 된다.",
  "· skeletons:[{name:'장 머리', from:'s0/p16', to?:'s0/p16', use:'본문의 장(Ⅰ·Ⅱ…)을 시작할 때 — 장 번호와 장 제목을 바꿔 쓴다', example?:2}] — 반복할 제목 상자·장 머리 띠·표지 등의 본문 문단 범위. AI가 뼈대와 남길 서식을 고르고, use에 언제 쓸지 적는다. 문서 머리 뼈대는 구역 첫 줄(구역 정의·쪽 번호 같은 조판 부호만 든 줄)부터 잡는다 — 그 줄의 문단 모양(공문서는 흔히 줄 간격 0%)이 새 문서 첫 줄로 간다(첫 줄 다음 문단부터 잡아도 서버가 첫 줄을 붙인다). 서버는 원본의 새 번호·쪽 번호 위치·쪽 시작·감추기·머리말·꼬리말·책갈피와 원본 문서를 가리키는 필드를 뺀다. SKILL.md의 '뺀 조판 부호'에서 필요한 항목을 확인한다. 예시 2의 범위면 example:2.",
  "· tables:[{name:'예산 표', from:'s0/p13', header_rows?, total_row?, kind?}] — 예시의 표·상자마다 이름(역할)과 그 표 문단(또는 표 열쇠 's0/p13#t0'). 서버가 칸 너비·선(종류·굵기·색)·배경(그러데이션 포함)·줄 높이·세로 정렬·칸 글 모양을 꼴(JSON)로 뽑는다. kind: grid = 줄 수가 바뀌는 자료 표(머리행·본문·합계 줄 — 합계는 끝 줄이 '합계'로 시작하면 저절로), fixed = 장 머리 띠·제목 상자·요약 상자·참고 상자처럼 모양이 정해진 장식 표(생략하면 서버가 고른다). 같은 꼴의 표는 하나만 고른다.",
  // [hwpx-cowork] 2026-12-04 운영 실측(문체부 머리띠): 고정 글·로고가 든 띠를 표 꼴로만 저장해 글이 전달되지 않았다
  "· 고정 글('문화체육관광부'·'보도자료' 같은 기관명·문서 종류)이나 로고가 든 띠·상자는 skeletons(XML 뼈대)로 저장한다 — 표 꼴(tables)은 모양만 담고 글은 담지 않는다. 표 꼴은 줄 수가 바뀌는 자료 표와 글 없는 장식 상자에 쓴다.",
  "· images:[{name:'로고', from:'s0/p2'}] — 서식에 늘 들어가는 그림(기관 로고·상징). 그 그림이 든 문단(여럿이면 's0/p2#2' — 문단 안 n번째). 보도 사진처럼 회차마다 바뀌는 사진은 고르지 않는다.",
  // [hwpx-cowork] 2026-12-04 그림 학습: 고정 그림을 고르기 전에 그림 목록·모음과 다른 예시 대조를 본다(server/mcp2/pictures.js)
  "· 그림을 고르기 전에 read(view='images')(id 없으면 이 문서, id=HWPX 첨부 aid)로 그림 목록·번호 붙은 그림 모음과 다른 예시의 같은 그림(모양·크기 대조 — 문서 길이와 무관)을 본다. 모든 예시에 든 그림이 든 표는 tables(고정 꼴 — 칸 그림째)·skeletons 로 저장한다.",
  '· source: 예시가 이 문서가 아니라 첨부 HWPX 면 그 aid(없으면 지금 문서). styles 의 from 은 그 예시의 주소다.',
  "· slots:[{name:'보도일시', at:'s0/p0/n3', example?:2}] — 지정한 예시에서 회차별 글을 자리 표시로 가린다. 같은 예시에서 같은 자리 이름을 여러 문단에 등록하면 양식 복제 때 그 값을 모두 채운다.",
  "· examples:['a3', …] — 함께 배울 HWP·HWPX를 예시 2–5로(그 차례대로) 저장한다. styles·tables·images·skeletons·slots 항목의 example 번호가 그 예시의 from 을 읽게 한다(생략하면 예시 1). 각 예시에서 배운 역할 스타일은 SKILL.md에 적힌 그 예시 자료에서 들인다. 묶음의 agency/manifest.json에는 가린 사본별 서식 관찰이 있다.",
  "· prompts:[{label:'1쪽 보도자료', text:'1쪽 분량으로 ○○ 행사 보도자료를 써 줘'}, …] — 사람이 [예시 만들기]로 이 skill 을 시험할 예시 요청 2~4개(쪽 수·구성 요소를 밝힌다: 1쪽 · 3쪽 표 포함 · 5쪽 붙임까지). 실제 기관·사람·수치는 쓰지 않는다.",
  "· sentences:[{role:'본문', at:['s0/p5','s0/p9'], example?, note?}] — 문장 본보기(선택, 8역할·역할마다 문단 4개까지): 문체가 잘 드러나는 예시 문단 주소만 고른다. 글은 서버가 가린 예시 사본에서 읽어 묶음에 두고, SKILL.md 에는 싣지 않는다(문서 설정에서 켠 때만 요청에 짧게 붙는다). 사람이 문장(문체)만 배우라고 하면 styles·skeletons·tables·images 없이 {op:'skill_save', name, instructions:<톤앤매너만>, sentences} — 서식 자료 절 없이 저장된다. 있는 skill 에 더하기는 {op:'skill_update', skill, sentences, sentences_source?:'document'|<HWPX 첨부 aid>}(생략하면 저장된 예시에서 읽는다, []는 지움).",
  "· mask:['홍길동', …] — 예시 속 사람 이름 등 개인정보 글. 서버가 묶음의 예시 사본과 지침 글에서 ○ 로 가린다(전화·이메일·주민번호 꼴과 문서 작성자 정보는 서버가 알아서).",
  // [hwpx-cowork] 2026-12-04 운영 실측(문체부·시험 문서·동대문): 학습이 놓친 관례
  "· 예시의 관례를 SKILL.md 에 적는다: 문단 앞 공백 들여쓰기(예: 본문 문단 앞 빈칸 두 칸 — 글에 그대로 쓴다)·블록(장·항목 묶음) 사이 빈 문단(역할로 기록한 문단의 앞뒤 빈 문단·새 쪽·번호 꼴·글자 벌림은 서버가 역할 줄에 관찰 수로 적는다)·자동 글머리가 있는 역할(그 역할은 글에 기호를 쓰지 않는다 — 서버가 역할 줄에 '자동 글머리'를 적는다)·쪽 번호 감추기(어느 쪽에서 — 표지 등).",
  // [hwpx-cowork] 2026-12-11 사용자 지시 — 쪽 나누기(Ctrl+Enter) 대신 빈 문단을 채워 다음 글을 새 쪽으로 넘긴 문서가 많다: 그 수를 서식으로 배우지 않게
  "· 쪽 채우기 빈 문단: 한/글 문서를 쓰는 사람은 다음 장·제목을 새 쪽에서 시작하려고 쪽 나누기 대신 쪽 끝에 빈 문단을 여러 개 채우기도 한다 — 그 빈 문단의 목적은 새 쪽 시작이고 빈 문단의 수는 서식이 아니다. 서버가 예시를 조판해 가린다: writing_roles 역할 문단 앞의 빈 문단 덩이(둘 이상, 그 역할의 보통 빈 문단 수보다 많음)에 쪽 경계가 걸리면 그 역할의 새 쪽 시작('빈 문단을 채워 쪽 넘김')으로 세고 그 빈 문단 수는 앞뒤 빈 문단으로 세지 않는다 — 그 장·제목을 writing_roles 에 넣으면 쓸 때 그 역할 스타일로 넣은 문단에 서버가 쪽 나눔을 넣는다(2026-12-19 — writing 칸은 없앴다). '장 끝에 빈 문단 10개' 같은 규칙으로 적지 않고 그 빈 문단을 빈 줄 스타일로 저장하지 않는다 — SKILL.md 에는 '그 제목은 새 쪽에서 시작'으로 적는다.",
  "· 예시마다 고유한 역할(날짜·서명·수신처·붙임 머리 등)도 역할 스타일로 저장한다. 예시 2의 문단이면 styles에 example:2와 그 예시의 주소를 준다.",
  '· instructions: SKILL.md 본문 = 쓰는 법(100,000자까지 — 서버가 붙이는 서식 자료는 따로 센다). 예시 글을 옮겨 적지 않는다 — 쓰는 법을 적는다. 절 제목은 \'## \'. 권하는 절: ## 톤앤매너(문체·끝맺음·수준별 쓰임새 예·핵심어 굵게·한 문장 길이·숫자·날짜 꼴) · ## 내용과 서식(영역마다 주제가 바뀌어도 남는 것과 바뀌는 것 — 고정 문구, 새 문서의 것으로 한결같이 바꿀 기관·사업·연도 낱말, 근거가 확인된 공통 규정) · ## 표와 상자(관찰한 꼴과 활용 예 — 이름은 tables·skeletons 의 이름) · ## 반드시 쓰는 문구(명시된 경우에만). 영역 차례·영역 안 수준·분량·넣는 op 는 서버가 문서 틀(frame)과 예시 답변으로 싣는다 — 지침에 다시 적지 않는다.',
];
const UPDATE_LINES = [
  '■ 고치기 {op:\'skill_update\', skill:\'이름\'|\'/명령\'|\'k…\', instructions?(새 본문) | append?:{section:\'반드시 쓰는 문구\', lines:[\'문서 끝에 「끝.」\']} | remove?:{section?, lines[]}, styles?, skeletons?, tables?, images?, source?, slots?, mask?}',
  '· skeletons·tables·images 를 주면 그 목록으로 바꾼다(예시 = 저장된 예시, styles·source 를 함께 주면 그 문서). 주지 않으면 앞 판 그대로.',
  '· 요청자의 내 skill을 고쳐 새 판으로 저장한다. 고칠 수 있는 skill 은 이 요청이 만든 skill, 또는 사용자가 지시에 적었거나(「이름」·/명령·id) 요청에 고른 skill 이다. /서식학습 요청에서 기존 skill 의 판을 올리려면 먼저 ask 로 묻는다 — options 는 [\'기존 서식 「<그 skill 이름>」의 새 판으로 올림\', \'새 서식으로 따로 만듦\'] 그대로(사용자가 첫 보기를 고른 답만 판 올림으로 받는다). 문서에는 최신판이 적용되고 이전 판은 비교용이다. styles를 주면 source 또는 지금 문서에서 예시를 다시 읽는다. 같은 예시의 스타일만 고치면 기존 영역·학습 메모를 이어받는다. 영역을 다시 정하려면 frame.regions를 준다.',
  '· slots 또는 mask만 주면 저장된 예시 사본에 적용한다. 원본을 다시 읽을 때는 가릴 값(mask)을 함께 준다. 학습 자료를 바꾸면 새 자료에 맞는 자리와 작성 관례를 확인하고 필요에 따라 slots·writing_roles·frame.basis를 정한다.',
  '· 고쳐 배우기(사람이 고칠 점을 말로 줄 때): 처음부터 다시 배우지 않는다 — 말한 곳만 append·remove·instructions·styles(그 역할만 다시 고르면 전체 styles 를 새로 준다)·prompts 로 고치고 나머지는 앞 판 그대로. examples 를 주면 함께 배울 예시를 그것으로 바꾼다(주지 않으면 앞 판 예시 그대로).',
];
const WRITE_HEAD = '■ 쓰기(이 skill 이 대화에 쓰이면 .skill 이 문서 첨부로 붙는다 — read(view=\'attachments\')의 aid. 문서에 지정된 skill 이면 attachment_id 를 생략할 수 있다)';
const WRITE_START = [   // 0 지정 · 1 역할 스타일 들이기(쓰기·바꾸기 공통)
  // [hwpx-cowork] 2026-12-09(사용자 지시) 지정(skill_assign)·이름을 바꿔 들이기·새 구역에서 시작 — 빈 문서·의미 없는 글이 든 문서·다른 서식으로 쓴 문서 모두
  '0. 문서 전체를 이 서식으로 쓰거나 바꾸는 지시이고 task 의 format 이 이 skill 이 아니면: 첫 호출에 {op:\'skill_assign\', skill:\'<이 skill 이름>\'} — 문서의 서식이 이 skill 이 되고(뒤 요청의 format) 묶음이 문서 첨부로 붙는다. 다른 skill 의 표 꼴·스타일 몇 개만 가져오는 지시면 지정은 그대로 두고 read(view=\'guide\', id=\'skill:borrow\').',
  '1. 첫 호출: {op:\'styles\', import:{attachment_id:<.skill aid>, resource:\'agency/example.hwpx\'}, apply_now:true}(역할 스타일 정의만 바로 들인다 — 본문은 그대로. 같은 이름에 값이 다르면 서버가 문서의 것을 「이름_이전」으로 이름만 바꿔 남기고 묶음 값으로 들인다 — 옛 스타일을 쓰던 문단은 모양 그대로이고, 이 서식으로 바꿀 문단은 format 의 style 로 준다. 역할 스타일 값은 묶음에서 온다 — define 은 묶음에 없는 새 역할에만) + 빈 문서면 SKILL.md \'예시 자료\' 절의 {op:\'paper\', …}·{op:\'page_number\', …} 그대로(아래 2의 new_section 이면 그 구역에 서버가 입힌다). 그 스타일로 쓰는 insert 를 같은 호출에 함께 내도 된다(서버가 들이기를 먼저 반영하고 영수증 notes 로 알린다).',
];
// [hwpx-cowork] 2026-12-11 fill 항목 = 글 바꾸기 또는 edit 의 op(engine/agency/fill-ops.js·server/fill-ops.js — 사용자 지시 'fill 이라서 다른 방법이 있어서는 안 된다'). 쓰기·바꾸기 장면 함께
const FILL_OPS_LINE = "   fill 항목(skeleton·insert_document)은 글 바꾸기 {find, with, occurrence?} 또는 edit 의 op 하나(edit.ops 와 같은 JSON — replace {at, find|whole:true, with}·replace_all·insert·delete_paragraphs·move_paragraphs·format·tighten·table_edit·table·memo·alternatives·fill(누름틀 이름)). op 의 주소는 read_skill_resource 가 보인 뼈대 HWPX(s0/p0 = 구역 정의만 든 빈 문단, 내용은 s0/p1 부터 — insert_document 는 그 원본, from·to 도 원본 주소)의 주소이고, 서버가 넣기 전 사본에 fill 의 op 를 차례대로 반영한 뒤 글 바꾸기 항목을 그 사본에서 찾는다. 같은 글이 여러 곳이면 주소 op(replace {at:'s0/p4', whole:true, with})로 한 곳씩 고르거나 replace_all 로 모두 바꾼다(occurrence 없는 글 바꾸기는 첫 곳만 바꾸고 영수증 fill_notes 가 남은 자리를 알린다). fill 의 memo·alternatives 의 다른 안은 넣은 문단의 메모로 남는다.";
// [hwpx-cowork] 2026-12-13 문서 틀(예시 답변)에서 시작하기 — 쓰기·바꾸기 장면이 함께 싣는다
const FRAME_WRITE_LINES = [
  AGENCY_ADAPT_LINE,
  "★ 문서 틀이 있는 skill(SKILL.md '문서 틀' 줄 · 요청 내용의 frame)이면 예시 답변을 참고한다: read(view='frame') = 0수준 영역 차례와 준비 ops(역할 스타일 들이기 — 첫 호출에 한 번), read(view='frame', id='<영역 번호>') = 그 영역의 예시 답변 ops(그대로 내고 모두 반영하면 예시의 그 영역이 다시 지어진다 — 글 문단은 역할 스타일의 insert, 표·상자·그림·조판 부호가 든 문단은 예시 XML 을 옮기는 insert_document + 안 글마다 fill 한 줄). 같은 구성을 재현해 달라는 요청이면 해당 ops 의 글만 새 내용으로 바꿔 낸다: text·runs 의 text·fill 의 with. style·format·runs 의 char·from·to·at·find 는 그대로 둔다.",
  "   · 새 내용의 문단 수가 예시와 다르면: 더할 문단은 같은 수준의 항목을 본떠 같은 style 로 그 자리에 더하고(그 문단에만 있던 format 은 빼도 된다), 없는 문단은 그 앞 빈 줄과 함께 뺀다. 표의 줄 수가 다르면 그 insert_document 의 fill 에 {op:'table_edit', table:'<예시 표 열쇠>', ops:[{op:'insert_rows', row, values:[[…]]}|{op:'delete_rows', rows:[…]}]} 를 더한다. 예시에 없는 새 표·그림은 아래 3 의 길(table look·like · figure)로 더한다.",
  "   · 영역을 응용하는 예로, optional 영역은 새 문서에 그 내용이 없으면 통째로 빼고, varies는 주제에 맞춰 이름·수를 바꾸고, repeat는 같은 꼴을 여러 번 쓴다. 표시가 없는 영역도 바꿀 수 있다. 새 장에는 알맞은 수준의 역할 스타일을 재사용한다. 예시의 기관·사업·연도·로고가 새 문서에도 맞는지 살핀다.",
  "   · 문서에 이미 글이 있으면(메모·핵심 문구·개요만 쓴 문서): 그 글을 읽고 내용마다 맞는 영역·수준의 자리를 정해 그 자리 문단의 글로 쓴다(나머지 자리는 지시·자료·웹 검색에 근거해 채우고, 근거 없는 수치·이름은 [[시행일]] 꼴의 자리 표시). 옮겨 쓴 원래 문단은 지시가 남기라고 하지 않으면 delete_paragraphs 로 정리한다. 거의 다 쓴 문서를 이 서식으로 바꾸는 일은 read(view='guide', id='skill:convert').",
  "   · 목차의 쪽 번호·분량: 예시 답변의 목차 줄은 예시의 쪽 번호다 — 다 낸 뒤 영수증 pages·read(view='pages')로 새 문서의 쪽을 보고 맞춘다. 분량은 예시가 참고다(지시가 쪽 수를 정했으면 그 수).",
];
const WRITE_STEPS = [
  "2. 시작 자리: 빈 새 문서(빈 첫 문단 하나)면 after:'s0/p0' 에 바로. 문서에 이미 글·빈 문단이 있으면(의미 없는 글·공백 문단 포함) 그대로 두고 — 지울지는 지시가 정한다 — 서식의 첫 내용(표지·로고 띠·첫 쪽 고정 표·제목)은 새 쪽 맨 위에서 시작한다: 그 첫 뼈대(또는 insert_document)에 new_section:true → 넣은 첫 문단부터 새 구역(새 쪽)이 되고 그 구역에 예시의 용지·여백·머리말·꼬리말·바탕쪽·쪽 번호가 든다(그래서 paper·section page_parts_from 을 따로 낼 일이 없다). 뒤 내용은 같은 after 로 이어 내면 낸 차례대로 그 새 구역의 뼈대 뒤에 놓인다. 같은 용지·머리말로 이어 쓰면 page_break_before:true(새 쪽만). 쪽 맨 위에서 시작해야 하는지 애매하면 new_section — 앞 글에 밀리면 첫 쪽 고정 표가 두 쪽에 걸치거나 로고가 쪽 중간에 온다.",
  "3. 다음 호출부터 문서 차례대로: 뼈대 = {op:'skeleton', after, attachment_id:<.skill aid>, name:'장 머리', fill:[{find:'뼈대의 예시 글', with:'새 글'}…], edits?:[{table:0, ops:[{op:'insert_rows', row:1, values:[[…]]}]}]} — SKILL.md '뼈대' 절의 이름과 '언제 쓰는지'로 고른다. 뼈대 안 글은 그 절의 글 조각(또는 read_skill_resource 로 뼈대 HWPX 를 읽어)을 find 로 모두 새 글로 바꾼다(글자 모양 그대로 — 바꾸지 않은 글은 예시 글로 남는다). 목차·목록처럼 새 글의 줄이 예시보다 적으면 남는 줄을 with:'' 로 비우고 drop_emptied_lines:true 로 그 줄을 지운다(빼면 빈 줄로 남고 영수증 emptied_lines 가 알린다 — 상자 높이는 그대로이니 줄이려면 edits 의 row_height). 줄이 예시보다 많으면 find 를 그 줄(문단) 글 전체로 주고 with 에 줄바꿈(\n) — 그 줄 뒤에 같은 모양의 문단으로 늘린다(insert_document 의 fill 도 같다 — 남는 줄 지우기 drop_emptied_lines:true 도 insert_document 에 준다, 2026-12-19). 그래서 긴 예시 범위(제안요청서·붙임 서식)도 새 주제의 내용으로 바꿔 넣을 수 있다 — 예시 글이 남지 않게 범위 안 글 문단을 모두 fill 로 바꾼다. 넣은 뼈대 안 표의 줄·칸·배경은 edits(table_edit 의 ops, table = 뼈대 안 표 차례 0부터 또는 뼈대 표 열쇠)로 같은 제안 안에서 고친다. 뼈대 첫 문단의 쪽 나눔: 예시에서 그 꼴이 늘 새 쪽에서 시작하면 뼈대에 실려 오고, 쪽 중간에서도 시작하면 빼고 넣는다(영수증 lead_break) — 새 쪽에서 시작할 자리는 page_break_before:true, 빼려면 false. 뼈대에서 뺀 조판 부호가 필요하면 그 뼈대 안이면 skeleton 의 codes(SKILL.md 에 적힌 꼴 그대로 — 예: 본문 1장 장 머리에만 새 번호로 시작), 다른 자리면 code op 로 넣는다(꼴은 read(view='guide', id='code')).",
  FILL_OPS_LINE,
  "   표·상자 = {op:'table', after, rows:[[칸 글…]…], look:{attachment_id:<.skill aid>, name:'꼴 이름'}} — 꼴(칸 너비·선·배경·칸 글 모양·새 쪽)은 서버가 입힌다. 고정 꼴(fixed)은 SKILL.md 에 적힌 줄×칸 그대로(덮이는 칸·빈 칸은 ''), 자료 표 꼴(grid)은 줄·열 수를 바꿀 수 있다(열 수를 바꾸면 열 너비는 서버가 칸 글 길이로 정한다 — 정하려면 col_widths). header_rows 생략 시 학습한 머리행 수, total_row:true|false로 마지막 줄의 합계 여부를 지정한다. 합칠 칸은 merges(꼴의 합계 줄 병합은 서버가 한다). 단위 줄·표 아래 주석은 unit·notes.",
  "   그림 = {op:'figure', after, attachment_id:<.skill aid>, image:'로고'}(폭·정렬은 예시 그대로 — 그림 바이트는 묶음의 agency/images 에 있고 서버가 image 이름으로 넣는다, AI 는 첨부 id 와 이름만 쓴다). 글 = {op:'insert', after, paragraphs:[{text, style:'<기관> 1수준'}]} — 핵심어 굵게인 역할은 runs:[{text:'□ '}, {text:'핵심어', char:{bold:true}}, {text:' 나머지'}] 와 style 을 함께.",
  // [hwpx-cowork] 2026-12-19 L10 A5(기관서식 샘플 30 평가 04·07·08·10·21·29 — 기관이 달라 AI 가 로고를 지우고 자리를 비움): 쓰기 장면의 기본 한 줄(늘 실리는 글이 아니다)
  '   기본: 기관이 바뀌어 예시의 로고·표장을 그대로 쓸 수 없으면 그 그림 자리를 남기고(같은 크기의 빈 상자 또는 자리 글 \'[[기관 로고]]\') 끝낼 때 요약(done)에 그 자리를 알린다.',
  '   자리: 같은 after 로 낸 넣기(insert·skeleton·table·figure)는 낸 차례대로 그 뒤에 쌓인다 — 빈 새 문서면 모두 after:\'s0/p0\' 로 문서 차례대로 내면 된다(한 호출에 여러 장을 내도 차례가 지켜진다).',
  "   모르는 모양의 표는 look 을 꼴 JSON 으로 직접 묘사한다(read(view='guide', id='look')). 이미 들어간 표는 table_edit(선·배경 그러데이션·너비·높이)·format(칸 글 모양)으로 고친다.",
  // [hwpx-cowork] 2026-12-04 차례 수준({style, level}). 2026-12-21 부터 표 칸 안 문단(칸 안 표까지)도 모은다(엔진 toc.rs toc_cell_titles — 한/글 2022 실측, 아래 op 안내 server/mcp2/ops.js TOC_GUIDE 와 같게)
  // [hwpx-cowork] 2026-12-21 수준별 차례 스타일(사용자 지시 — 한/글 차례 만들기는 모든 수준을 한 스타일로 넣는다): skill 이 예시 차례에서 배운 toc op(SKILL.md '차례' 줄)를 그대로
  "4. 차례(목차)가 서식에 있으면 다른 작업을 다 낸 뒤 SKILL.md '차례' 줄의 toc op 를 after 만 바꿔 낸다(수준마다 모을 제목 스타일과 입힐 항목 스타일을 예시 차례에서 배웠다 — 한/글 차례 만들기는 모든 수준을 한 스타일로 넣는다). 그 줄이 없으면 {op:'toc', create_if_missing:true, after:<표지 뒤 문단>, collect_styles:['<기관> 장 제목', {style:'<기관> 절 제목', level:2}, …], styles:{title?, level1?, level2?, …level9?}}. 본문 문단과 표 칸 안 문단(제목 표·장 머리 띠의 글, 칸 안 표까지)을 그 스타일로 모은다(글상자 안 글은 빠진다). 표·그림 차례가 함께 생기므로 표 안에 그림을 넣은 문서는 먼저 read(view='numbering') 로 번호 종류를 본다. 자세히 read(view='guide', id='toc').",
  '5. SKILL.md 의 \'반드시 쓰는 문구\'·톤앤매너를 확인한다(끝 표시·붙임 꼴·날짜 꼴 등).',
];
// [hwpx-cowork] 2026-12-10 §5.4-3 서식 파일·이름만 있는 지시(서식을 찾아·첨부한 서식으로 … 고쳐/써)의 첫 걸음 — 바꾸기·쓰기 장면이 함께 싣는다
const LEARN_FIRST = "· 이 서식의 skill 이 아직 없으면(서식 파일·예시만 있거나 지시가 서식 이름만 댈 때): 먼저 그 파일 — 없으면 웹 검색으로 찾아 save_result_file {url} 로 받은 공식 서식·예시 — 을 배워 skill 로 저장하고(skill_save 의 source = 그 첨부 aid — read(view='guide', id='skill:learn')), 저장한 skill 을 0 의 skill_assign 으로 지정한다.";
const CONVERT_LINES = [
  '■ 쓴 문서를 이 서식으로 바꾸기(다른 서식으로 잘 쓴 문서·스타일이 없는 문서)',
  LEARN_FIRST,
  AGENCY_ADAPT_LINE,
  "· 서식 변환에서는 원문의 내용·흐름을 보존하고 역할에 맞는 모양을 고른다. 문서에 없는 영역(표지·차례·고정 상자처럼 예시에 늘 있는 것)은 요청에 필요한 경우에 read(view='frame', id=n)의 예시 답변 ops를 응용한다. 원문을 예시 항목 수에 맞춰 줄이지 않는다.",
  "· 0·1 로 지정하고 역할 스타일을 들인다. 글은 그 자리에서 고친다: 문단마다 내용과 자리(제목·장·절·본문·표 주석·붙임 …)를 읽고 SKILL.md '역할과 스타일'의 어느 역할인지 정해 format 의 style 로 입힌다(같은 역할 여러 문단은 at 목록·범위·{same_as:'<그 역할의 한 문단>', in?:'s1'}(꼴이 같은 문단 전체) 한 op). 옛 스타일 이름과 역할의 대응은 AI 가 내용으로 정한다 — 스타일이 없는 문서·이름이 다른 문서도 같다.",
  "· 관례 맞추기: SKILL.md·예시(read_skill_resource)와 견주어 번호 꼴·띄어쓰기(예: '제1장' → '제 1 장')·글머리 기호·끝 문장부호·반드시 쓰는 문구는 replace·replace_all 로(앞에 붙일 글은 find 에 그 문단의 첫 글, with 에 붙일 글 + 첫 글 — find:'' 는 빈 문단에 넣기다), 간격(장 사이 빈 문단 수와 그 빈 문단의 스타일·크기, 새 쪽)은 SKILL.md 역할 줄의 관찰 수대로 insert(text:'', style)·delete_paragraphs·format(pageBreakBefore)으로 맞춘다. 탭 위치(차례 쪽 번호·서명 줄)는 format paragraph.tabs:{stops:[{posPt, type?, leader?}]}.",
  "· 표는 배운 표 꼴로 table_edit {table, ops:[{op:'look', look:{name}}]}, 캡션 없는 배치용 표는 table_edit {table, ops:[{op:'table', numbering:'none'}]} 로 표 번호를 세지 않는다. 표지·결재란·장 머리 띠처럼 예시에서 그대로 쓰는 부분은 skeleton(옛 것은 지시대로 남기거나 delete_paragraphs). 쪽 설정(용지·여백·머리말·꼬리말·바탕쪽·쪽 번호)은 맨 앞 뼈대에 page_setup:true — 그 구역에 예시의 것이 뼈대와 한 제안으로 든다(따로 낸 paper·section 제안은 같은 요청의 문단 넣기·지우기 뒤 STALE 이 된다).",
  "· 옛 서식의 스타일(「이름_이전」 포함)은 문서에 남는다 — 정리는 지시가 있을 때 한다.",
];
const BORROW_PART = [
  '■ 다른 skill 의 일부만 가져오기(표 꼴·스타일 몇 개)',
  "· 문서의 서식(지정된 skill)은 그대로 둔다. 스타일은 {op:'styles', import:{attachment_id:<그 skill 첨부>, resource:'agency/example.hwpx', only:['이름'…]}, apply_now:true} — 문서에 다른 기관 서식이 지정돼 있으면 같은 이름은 문서 것 그대로가 기본(영수증에 다른 값 — 그 skill 값으로 들이려면 replace:true, 문서 것은 「이름_이전」으로 남는다). 표는 {op:'table', rows, look:{attachment_id:<그 skill 첨부>, name}} 또는 있는 표에 table_edit look.",
];
const RULE_LINES = [BORROW_LINE, TABLE_WAYS_LINE, SOURCE_KEEP_LINE, AGENCY_REVIEW_LINE, AGENCY_FINISH_LINE];
// [hwpx-cowork] 2026-12-19 L6 엔진 평가(server/agency-eval-service.js) — 영수증 사실 한 줄 · 고치기 장면(skill:learn)의 사실 한 줄(엔진 평가를 쓰는 서버에서만)
const EVAL_RECEIPT_NOTE = "엔진 평가(예시 답변을 되살린 문서 ↔ 예시)를 뒤에서 돌린다 — read(view='skill_eval') 로 본다";
const EVAL_LEARN_LINE = "· 엔진 평가(판단 자료): skill_save·skill_update 로 묶음이 바뀌면 서버가 뒤에서 문서 틀의 예시 답변을 그대로 반영해 되살린 문서를 예시와 0수준 영역마다 견준다(글·스타일·모양·표·개체·조판 부호·머리말·꼬리말·쪽 번호 — 쪽 수는 기준 밖). 결과와 사용자가 남긴 영역 평가는 read(view='skill_eval'[, id=<skill id>]) — 큰 차이가 난 영역은 그 영역의 frame.regions·styles·예시 범위를 고쳐 배울 단서다.";
// 경계(까닭과 함께): 2026-12-03 실제 Codex 실행이 예시를 내려받아 고친 HWPX 를 끼웠다 → 로고·그림·역할 스타일 이름이 빠졌다
const NO_FILE_GUIDE = "경계: 이 skill 로 쓸 때 HWPX 파일을 새로 만들지 않는다 — 직접 만든 파일에는 로고·그림·역할 스타일 이름이 빠진다. 넣는 길은 skeleton·table·figure·insert, 뼈대로 다루기 비효율적인 큰 범위(여러 쪽 붙임 등)는 insert_document {attachment_id:<이 skill 첨부>, resource:'agency/example.hwpx', from, to, fill}.";
const join = (...parts) => parts.flat(Infinity).join('\n');
export const SKILL_GUIDE = join(SCENE_INDEX, PROFILE_LINES, WRITING_LINES, SECTION_COPY_LINES, MACRO_LINES, '', INTRO_LINE, '', SAVE_LINES, '', UPDATE_LINES, '', WRITE_HEAD, FRAME_WRITE_LINES, WRITE_START, WRITE_STEPS, '',
  CONVERT_LINES, '', BORROW_PART, '', RULE_LINES, AGENCY_LAYOUT_LINE, '', NO_FILE_GUIDE);
// 장면 = 위 조각 모음(차례는 그 장면에서 하는 차례). 바꾸기는 쓰기의 0·1(지정·스타일 들이기)을 함께 싣는다
const SCENE_PARTS = {
  // [hwpx-cowork] 2026-12-13 배우기는 관점·목적에서 시작한다(위에서 아래로 0수준 영역 → 영역 안 수준 — 기본 제공 /서식학습 과 같은 글)
  learn: (o = {}) => [`■ ${AGENCY_VIEW_LINE}`, `· ${AGENCY_GOAL_LINE}`, '', PROFILE_LINES, '', SAVE_LINES, '', UPDATE_LINES, ...(o.evalOn ? [EVAL_LEARN_LINE] : []), '', AGENCY_LAYOUT_LINE],
  write: () => [WRITE_HEAD, LEARN_FIRST, FRAME_WRITE_LINES, WRITE_START, WRITE_STEPS, WRITING_LINES, '', RULE_LINES, '', NO_FILE_GUIDE],
  convert: () => [CONVERT_LINES[0], CONVERT_LINES[1], WRITE_HEAD, WRITE_START, CONVERT_LINES.slice(2), FILL_OPS_LINE, WRITING_LINES, SECTION_COPY_LINES, '', RULE_LINES, '', NO_FILE_GUIDE],
  borrow: () => [BORROW_PART, '', BORROW_LINE, TABLE_WAYS_LINE],
  macro: () => [MACRO_LINES],
};
/** read(view='guide', id='skill' | 'skill:<장면>') 의 글 — 장면이 없거나 모르는 이름이면 모두. opts.evalOn = 이 서버가 엔진 평가를 쓴다(2026-12-19 L6 — 고치기 장면에 한 줄) */
export function skillGuide(id = 'skill', opts = {}) {
  const scene = String(id).startsWith('skill:') ? String(id).slice(6) : '';
  if (!SCENE_PARTS[scene]) return SKILL_GUIDE;
  return join(`기관 서식 skill — ${SKILL_SCENES[scene]}. ${SCENE_INDEX}`, INTRO_LINE, '', SCENE_PARTS[scene](opts));
}

const folderOf = (k) => (k.command || k.name || 'skill').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'skill';
const AUTO_HEAD = '## 예시 자료(서버가 적음)';
// [hwpx-cowork] 2026-12-13 문서 틀 머리 줄(SKILL.md) — 쓰는 AI 가 문서를 보는 관점(위에서 아래로, 0수준 영역 → 영역 안 수준)과 예시 답변을 받는 길
const FRAME_LINE = (n) => `- 문서 틀: 이 서식의 문서는 위에서 아래로 이어진 한 장의 긴 종이다 — 차례대로 자른 0수준 영역 ${n}개와 그 안의 수준별 역할(「」)은 예시에서 관찰한 것이다. [해당 없으면 뺌]·[주제에 따라 이름·수가 바뀜]·반복 표시는 활용 예다. 같은 꼴은 새 장에도 쓸 수 있다. 예시 답변 ops는 read(view='frame', id='<영역 번호>'), 영역 차례·준비 ops는 id 없이 읽는다.`;
const stripAuto = (text) => { const t = String(text || ''); const i = t.indexOf(AUTO_HEAD); return (i < 0 ? t : t.slice(0, i)).trimEnd(); };
/**
 * 2026-12-03(2차 실제 실행 뒤): 구성 요소 범위마다 그 범위의 글과 쓰는 꼴 한 줄 — 지침 글에 적힌 범위('s0/p1..s0/p1'·'s0/p13')를 예시 사본에서 읽는다.
 * 모델이 넣은 상자 안 글을 나중에 replace 로 고치려다(대기 제안 안 주소는 아직 문서에 없다) 상자를 버리고 새로 그린 일이 있어, 넣을 때 fill 로 바꾸는 꼴을 적는다
 */
export function partLines(doc, instructions, styles, extras = []) {
  // [hwpx-cowork] 2026-12-03 여러 예시: 범위 앞 '시험 문서:' 는 extras[0](agency/example-2.hwpx) 의 범위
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
    // 2026-12-03 상한은 범위 수(예전 줄 수 30 — 시험 문서 기본계획 skill 은 구성 요소 11개째에서 끊겨 절 요약·참고 머리·자료 표가 빠졌다)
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
/** [hwpx-cowork] 2026-12-03 예시의 쪽 번호(구역마다 hp:pageNum) → page_number op 꼴(시험 문서 기본계획: 아래 가운데 '- 1 -') */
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
/** [hwpx-cowork] 2026-12-04 역할 스타일의 자동 글머리·번호(문단 모양 heading) → SKILL.md 역할 줄의 꼬리 — 그 역할은 글에 기호·번호를 쓰지 않는다(시험 문서 실측 '- -') */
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
  // [hwpx-cowork] 2026-12-11 빈 줄 역할 스타일 — 크기·줄 간격과 넣는 꼴
  if (s.blank) {
    const ls = s.lineSpacing?.type === 'PERCENT' ? ` · 줄 간격 ${s.lineSpacing.value}%` : s.lineSpacing?.value != null ? ` · 줄 간격 ${s.lineSpacing.value}` : '';
    return `「${s.name}」 ← ${s.example > 1 ? `예시 ${s.example} ` : ''}${s.from}(빈 줄 ${s.sizePt ?? '?'}pt${ls} — 넣을 때 {text:'', style:'${s.name}'})`;
  }
  const bits = [s.font && s.sizePt ? `${s.font} ${s.sizePt}pt` : '', s.bold ? '굵게' : '', s.emphasis === 'bold' ? '핵심어 굵게(runs)' : '', s.peers > 1 ? (s.listed ? `적은 문단 ${s.peers}개에서` : `같은 글머리 ${s.peers}문단에서`) : '', s.heading || ''].filter(Boolean);
  return `「${s.name}」 ← ${s.example > 1 ? `예시 ${s.example} ` : ''}${s.from}${bits.length ? `(${bits.join(' · ')})` : ''}`;
}
/**
 * [hwpx-cowork] 2026-12-11 SKILL.md 가 한도를 넘을 때만 뼈대의 글 조각 목록을 앞 몇 개로 줄인다(나머지는 manifest 의 skeletons[].texts — 30쪽 공고문의 제안요청서 뼈대 한 줄이 1,500자를 넘었다)
 */
const FRAGMENTS_SHORT = 300;
function fragmentList(texts, compact) {
  const all = texts.map((t) => `「${t}」`);
  if (!compact) return all.join(' ');
  let n = 0; let len = 0;
  while (n < all.length && len + [...all[n]].length <= FRAGMENTS_SHORT) { len += [...all[n]].length + 1; n++; }
  n = Math.max(1, n);
  return n >= all.length ? all.join(' ') : `${all.slice(0, n).join(' ')} … 외 ${all.length - n}개(전체는 read_skill_resource resource:'agency/manifest.json' 의 skeletons[].texts)`;
}
function autoSection(styles, example, { paper = [], shrunk = 0, pageNums = [], pageNumberFrom = new Map(), extras = [], analyzed = [], writingRoles = [], slots = [], prompts = [], macros = [], tables = [], images = [], skeletons = [], compact = false, frame = null, keptStyles = [], toc = null } = {}) {
  const out = [AUTO_HEAD, `- 묶음 안 예시: \`${EXAMPLE_RESOURCE}\`(${Math.round(example.length / 1024)}KB) — 역할 스타일을 들이는 데(styles import)·사람의 확인·뼈대로 두지 않은 범위를 그대로 넣을 때(insert_document {resource, from, to, fill}) 쓴다.`];
  // [hwpx-cowork] 2026-12-13 문서 틀 — 예시를 위에서 아래로 본 0수준 영역 차례(영역 안 수준은 한 줄 요약). 예시 답변 ops 는 묶음 agency/frame.json(read view='frame')
  out.push(`- ${AGENCY_ADAPT_LINE}`);
  if (frame?.basis) {
    const { kind, observed, suggested } = frame.basis;
    if (kind) out.push(`- 학습 자료: ${({ form: '양식', example: '작성 사례', mixed: '양식과 작성 사례' })[kind]}`);
    if (observed) out.push(`- 자료에서 확인: ${observed}`);
    if (suggested) out.push(`- 활용 제안(선택): ${suggested}`);
  }
  if (frame?.regions?.length) out.push(FRAME_LINE(frame.regions.length), ...frameLines(frame, { compact }));
  if (extras.length) out.push(`- 함께 배운 예시 ${extras.length}개: ${extras.map((x) => `\`${exampleResource(x.n)}\`(예시 ${x.n})`).join(' · ')}. 용지·쪽 번호는 예시 1 기준. 예시별 관찰: \`agency/manifest.json\`의 analysis.`);
  if (paper.length) {
    // [hwpx-cowork] 2026-12-04 사람에게는 한/글 화면 값(20·15·10mm, A4), op 는 예시 HWPUNIT 이 그대로 돌아오는 소수 셋째 자리 mm(사용자 질문 '19.999 로 학습해야 할 이유')
    out.push(`- 용지·여백(예시 그대로 — 한/글 표시 ${paperShown(paper[0])}). 새 문서에 쓸 때 첫 edit 호출에 스타일 들여오기와 함께 아래 op 를 그대로 낸다(쓴 글 뒤에 뼈대·예시 범위를 new_section:true 로 넣거나 쓴 문서를 바꾸며 맨 앞 뼈대에 page_setup:true 를 주면 그 구역에 이 용지·머리말이 함께 들어온다) — mm 소수 셋째 자리는 예시의 HWPUNIT(1/7200인치)을 그대로 되살리는 값이라 20·15·10 으로 바꾸지 않는다(15mm·10mm 로 셈하면 1HWPUNIT 어긋난다): ${paperLine(paper[0])}`);
    for (const p of paper.slice(1)) out.push(`  · 구역 ${p.section + 1}(문서에 그 구역이 있을 때만 — 한/글 표시 ${paperShown(p)}): ${paperLine(p)}`);
    // 2026-12-03 구역이 여럿(시험 문서 기본계획: 본문 세로 + 참고 가로)이면 나누는 법도 — 구역 나누기는 그 앞 문단 주소로
    if (paper.length > 1) out.push(`  · 예시는 구역 ${paper.length}개다 — 그 구역에 들 내용을 넣은 뒤 {op:'split_section', before_ref:'<그 구역 첫 문단>'} 로 나누고 위 구역 용지를 낸다(가로 쪽 등).`);
  }
  for (const n of pageNums) { const v = pageNumberValue(n); const from = pageNumberFrom.get(n.section); out.push(`- 쪽 번호(예시 구역 ${n.section + 1}${from ? ` — 부호가 ${from} 문단에 있어 그 문단이 든 쪽부터 나온다. 이 op 는 구역 전체에 넣고, 중간 쪽부터 나오게 하려면 그 문단에 code page_number·new_number 를 단다` : ' 그대로'}${v ? ' — ' + pageNumberLabel(v) : ''}): ${pageNumberLine(n)}`); }
  for (const example of analyzed) {
    const sections = example.sections.items.filter(s => s.headers || s.footers || s.master_pages).map(s => s.section);
    if (!sections.length) continue;
    const from = sections.length === 1 ? sections[0] : '<예시 구역>';
    out.push(`- 예시 ${example.n}의 머리말·꼬리말·바탕쪽(구역 ${sections.join('·')})을 쓸 때: {op:'section', section:<대상 구역>, page_parts_from:{attachment_id:<이 skill 첨부>, resource:'${exampleResource(example.n)}', section:${from}}}. 구역은 0부터 센다.`);
  }
  if (styles.length) out.push(`- 역할 스타일(styles import 로 들인다 — 값은 서버가 예시에서 읽었다): ${styles.map(styleLine).join(' · ')}`);
  // [hwpx-cowork] 2026-12-14 keep_styles — 예시에 쓰인 문단은 없지만 사람이 옮기라고 한 스타일
  { const line = tocSkillLine(toc); if (line) out.push(line); }   // [hwpx-cowork] 2026-12-21 차례(수준마다 모을 제목 스타일 → 항목 스타일)
  if (keptStyles.length) out.push(`- 옮겨 둔 스타일(예시에 쓰인 문단은 없다 — styles import 로 역할 스타일과 함께 들어온다): ${keptStyles.map((k) => `「${k.name}」${k.font && k.sizePt ? `(${k.font} ${k.sizePt}pt)` : ''}`).join(' · ')}`);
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
  // [hwpx-cowork] 2026-12-09 간격·공백 관찰(앞뒤 빈 문단·새 쪽·번호 꼴·글자 벌림)이 있는 역할이면 그 적용 길과 공백 표기를 한 문장 더한다(없으면 예전 글 그대로)
  // [hwpx-cowork] 2026-12-18 writing·notes_writing·writing.dates 를 없앴다 — 새 쪽·앞뒤 빈 문단은 역할 스타일 문단에 서버가, 글 관례는 AI 가 글에(server/agency-spacing.js)
  if (writingRoles.length) out.push('- 역할별 작성 관례(예시별 관찰과 근거 주소). 앞 공백·끝 문장부호·날짜 표기·글머리·끝맺음은 새 글을 쓸 때 이 관찰대로 글에 쓴다.'
    + (hasSpacingLines(writingRoles) ? " '간격·공백'(예시 합 관찰 수 — 공백은 ␣ 반각·⍽ 전각·⇥ 탭·⌴ 고정폭 빈칸(글자 U+2007 로 쓰면 한/글 고정폭 빈칸으로 저장)·⎵ 묶음 빈칸(U+00A0))의 새 쪽·앞뒤 빈 문단은 그 역할 스타일로 넣은 문단에 서버가 근거가 일치할 때 맞추고, 번호 꼴·글자 벌림은 이 꼴대로 글에 쓴다." : '')
    // [hwpx-cowork] 2026-12-11 빈 문단을 채워 쪽을 넘긴 예시(server/agency-pages.js) — 쓸 때는 그 빈 문단이 아니라 쪽 나눔
    + (hasPageFill(writingRoles) ? " '빈 문단을 채워 쪽 넘김'은 예시가 빈 문단을 여러 개 채워 새 쪽을 만든 자리다 — 새 쪽 시작으로 세었고 그 빈 문단 수는 앞뒤 빈 문단에 넣지 않았다. 그 역할 스타일로 넣은 문단에는 서버가 쪽 나눔을 넣는다(빈 문단을 채우지 않는다)." : ''), ...writingRoleLines(writingRoles));   // [hwpx-cowork] 2026-12-19 남은 writing 글 고침 — server/retired-writing.js 와 같은 문장
  // [hwpx-cowork] 2026-12-11 빈 줄 크기 = 다음 줄 역할로(blankSizeLine — 앞 빈 줄 관찰이 있으면 늘, 기본·빈 줄 없는 자리 줄과 함께 — 레인 W)
  if (writingRoles.length) { const line = blankSizeLine(writingRoles, styles); if (line) out.push(line); }
  if (slots.some(slot => slot?.type === 'date')) out.push('- 날짜 자리의 배운 표기는 agency/manifest.json에 있다. 양식 복제에서 그 자리에 {date:"2028-02-29"} 또는 월 단위 {date:"2028-02"}를 주면 예시의 표기로 채운다. 문자열을 주면 입력한 글을 그대로 쓴다.');
  if (slots.some(slot => isAgencyFieldSlot(slot?.at))) out.push('- 누름틀 주소와 등록 이름은 agency/manifest.json의 slots에서 확인한다. 양식 복제의 fields 또는 insert_document의 fill에서 등록 이름을 사용한다.');
  // [hwpx-cowork] 2026-12-04 XML 뼈대(사용자 지시): 이름·언제 쓰는지·구성·글 조각(fill 의 find)·뺀 조판 부호(반복해 넣으면 안 되는 것 — code op 로 필요한 곳에만)
  if (skeletons.length) {
    // [hwpx-cowork] 2026-12-13 뼈대 HWPX 의 주소 사실(실험 e1-cx·e1-cc: 내용 첫 문단을 s0/p0 으로 세어 fill 의 op 주소가 한 문단 앞섰다)
    out.push("- 뼈대(XML — 서버가 그대로 끼운다. 글은 fill 로 바꾼다). 뼈대 HWPX 의 s0/p0 은 구역 정의만 든 빈 문단이고 내용은 s0/p1 부터다(문단 N = s0/p1~s0/pN, 첫 표는 s0/p1#t0) — fill 의 op 주소는 이 주소:"
      // [hwpx-cowork] 2026-12-13 문서 틀이 있으면 — 예시 답변이 뼈대 자리의 개체를 이미 싣는다(같은 개체를 두 길로 겹쳐 넣지 않게)
      + (frame?.regions?.length ? ' (문서 틀의 예시 답변은 뼈대 자리의 내용을 예시 범위 넣기 insert_document 로 이미 싣고 있다 — 같은 자리에 뼈대를 또 넣지 않는다. 뼈대는 예시 답변에 없는 자리에 그 개체를 더할 때 쓴다)' : ''));
    for (const k of skeletons) {
      const parts = [`문단 ${k.paragraphs}`, ...(k.tables ? [`표 ${k.tables}`] : []), ...(k.pictures ? [`그림 ${k.pictures}`] : [])].join(' · ');
      out.push(`  · 「${k.name}」 — ${k.use} (${parts}${k.example > 1 ? ` · 예시 ${k.example}` : ''}${k.lead ? ` · 구역 첫 줄(조판 부호 줄, 줄 간격 ${k.lead}) 포함 — 문서·구역 맨 앞에 넣는다` : ''}) → {op:'skeleton', after, attachment_id:<이 skill 첨부>, name:'${k.name}', fill:[{find, with}…]}`);
      if (k.slots?.length) out.push(`    등록 자리: ${[...new Set(k.slots.map(s => `{{${s.name}}}`))].join(' · ')}. 묶음의 agency/manifest.json에서 뼈대 안 주소를 확인한다.`);
      if (k.texts?.length) out.push(`    글 조각(find 로 바꾼다): ${fragmentList(k.texts, compact)}`);
      // [hwpx-cowork] 2026-12-04 이름·머리말에 따옴표가 있어도 복사할 수 있는 JSON을 싣는다. 출처에 묶인 필드에는 복원을 안내하지 않는다.
      if (k.stripped?.length) out.push(`    뺀 조판 부호: ${k.stripped.join(' · ')}${k.restore?.length ? ` → 필요한 곳에만 복원. 이 뼈대 안 같은 자리는 skeleton 의 codes:${JSON.stringify(k.restore)}, 다른 자리는 code op` : ''}`);
    }
  }
  if (tables.length) {
    out.push("- 표 꼴(look — 서버가 예시 표에서 뽑은 JSON: 칸 너비·선·배경·줄 높이·칸 글 모양. 표·상자는 이것으로 새로 그린다):");
    for (const t of tables) {
      // [hwpx-cowork] 2026-12-15 머리행 0 꼴에는 '머리행' 자리 글을 싣지 않는다(AI 가 머리행을 붙여 본문 묶음 위상이 한 줄 밀린다 — 검증 지적)
      const how = t.kind === 'fixed' ? `rows:${t.rows || '[[…]]'}` : `rows:[${(t.header_rows ?? 1) > 0 ? '[머리행…], ' : ''}[칸 글…]…], header_rows:${t.header_rows ?? 1}`;
      // [hwpx-cowork] 2026-12-04 예시 표 주소 — 같은 구조면 like:{…, table:'<이 주소>'}(표 만들기 ①)
      out.push(`  · 「${t.name}」 ${t.summary} · 예시 표 ${t.from}${t.example > 1 ? ` (예시 ${t.example}, like.resource:'${exampleResource(t.example)}')` : ''}${t.note ? ` — ${t.note}` : ''} → {op:'table', after, ${how}, look:{attachment_id:<이 skill 첨부>, name:'${t.name}'}}`);
    }
  }
  if (images.length) {
    out.push('- 그림(묶음 agency/images — 서버가 넣는다):');
    for (const im of images) {
      const where = im.align ? ` · ${im.align === 'CENTER' ? '가운데' : im.align === 'RIGHT' ? '오른쪽' : '왼쪽'}` : '';
      const inTable = tables.filter((t) => (t.pictures || []).includes(im.name)).map((t) => t.name);
      out.push(`  · 「${im.name}」 ${im.width_mm}×${im.height_mm}mm${where}${im.note ? ` — ${im.note}` : ''}${inTable.length ? ` — 「${inTable.join('」·「')}」 꼴의 칸 안에 있다(${contentPicture(im, String(im.file || '').split('.').at(-1)) ? '예시의 그래프·사진으로 보여 그 꼴로 표를 넣어도 자리만 생긴다 — 예시 그림째 넣으려면 look 에 pictures:true' : '그 꼴로 표를 넣으면 서버가 함께 넣는다'})` : ` → {op:'figure', after, attachment_id:<이 skill 첨부>, image:'${im.name}'}`}`);
    }
  }
  if (macros.length) out.push('- 편집기 매크로 메뉴의 단추', ...macros.map(m => '  - ' + m.name));
  // [hwpx-cowork] 2026-12-10 개체 관례(§39.2 — 예시 1에서 센 다수 꼴): 이 skill 을 지정한 문서의 새 표·그림은 값을 주지 않으면 서버가 이 꼴로 낸다(server/object-defaults.js)
  for (const line of objectConventionLines(analyzed[0]?.object_conventions)) out.push(line);
  out.push(`- ${FILL_LINE}`);
  out.push(`- ${AGENCY_REVIEW_LINE}`, `- ${AGENCY_FINISH_LINE}`, `- ${AGENCY_LAYOUT_LINE}`);
  out.push('- 차례: 같은 after 로 낸 넣기(insert·skeleton·table·figure)는 낸 차례대로 쌓인다 — 문서 차례대로 낸다(한 호출에 여러 장을 내도 된다).');
  out.push("- 보고 고치기: 마지막 edit 뒤 read(view='pages') 로 쪽마다 채움·⚠(본문 폭 넘침·짧은 끝 줄)를 보고, 볼 쪽을 read(view='preview', id='3,7-9') 모아 보기로 한 번에 본다(대기 중이면 status:'pending', 글자·겹친 글머리 '- -' 까지는 detail=true). 예시와 다른 곳(줄바꿈·빠진 로고·표 모양)을 고친다. 글머리 겹침은 read(view='text') 의 ⟪자동 …⟫ 표지로도 보인다.");   // [hwpx-cowork] 2026-12-04 검토 보기 · 2026-12-14 쪽 사실표·쪽 범위
  out.push(`- ${NO_FILE_LINE}`);
  // [hwpx-cowork] 2026-12-03 예시 요청 — 사람이 [예시 만들기]로 이 skill 을 시험하는 글(쪽 수·구성 요소를 밝힘)
  if (prompts.length) out.push('', '## 예시 요청(사람이 [예시 만들기]로 시험)', ...prompts.map((p) => `- ${p.label}: ${p.text}`));
  return out.join('\n');
}

/** 개체 관례 → SKILL.md 줄(관찰 없는 옛 분석이면 없음) */
function objectConventionLines(c) {
  const out = [];
  for (const [k, ko] of [['tables', '표'], ['figures', '그림']]) {
    const line = conventionLine(c?.[k]);
    if (line) out.push(`- ${ko}(예시 ${ko} ${c[k].count}개 가운데 다수 — 이 skill 을 지정한 문서의 새 ${ko}는 값을 주지 않으면 이 꼴): ${line}`);
  }
  return out;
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
    // [hwpx-cowork] 2026-12-11 오류 자리 — 있는 절 이름
    if (remove.section) { if (i < 0) throw Object.assign(new Error(`절 「${remove.section}」 이 없습니다 — 지침에 있는 절: ${someOf(lines_.filter((l) => /^##\s/.test(l)).map((l) => quote(l.replace(/^#+\s*/, '').trim())), 12) || '(없음)'}`), { code: 'NO_SECTION' }); start = i + 1; end = i + 1; while (end < lines_.length && !/^##\s/.test(lines_[end])) end++; }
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
    const mark = escapeText(placeholder);
    // [hwpx-cowork] 2026-12-07 자리 표시는 그 문단 글의 바탕 모양 첫 글 덩어리에 넣는다(그 run 의 글자 모양 = 자리의 모양 — 사용자 지시:
    // 칸의 글자 크기는 그 단어·문장이 일관되게 쓰는 크기). 바탕 모양 = engine/agency/snippet.js baseCharPr — 앞뒤 빈칸만 든 run 이나 첫 run 이
    // 아니라 빈칸을 뺀 글자 수가 가장 많은 모양 묶음(글꼴·크기), 그 안에서 굵기는 역할 스타일 학습과 같은 셈. 종전에는 문단의 첫 <hp:t> 에
    // 넣어 글 앞에 빈 run 이 있는 문단(실측: 과기정통부 공고 예시 2 표지 제목 — 17pt 빈칸 run 뒤 24pt 제목)은 자리가 17pt 가 됐다.
    // 글이 든 덩어리가 없으면(빈 문단·조판 부호만) 종전처럼 첫 <hp:t>, <hp:t> 가 없으면 아래에서 마지막 run 에 붙인다.
    const T_RE = /<hp:t\b[^>]*\/>|<hp:t\b[^>]*>([\s\S]*?)<\/hp:t>/g;
    const tMatches = [...body.matchAll(T_RE)];
    const shown = tMatches.map((m) => (m[1] ?? '').replace(/<[^>]*>/g, ''));
    const visible = p.chars.filter((c) => !c.del);
    const base = baseCharPr(doc, visible);
    const lead = base == null ? null : visible.find((c) => !c.inline && String(c.ch ?? '').trim() && String(c.run?.charPr ?? '0') === base && c.t);
    let pick = lead ? tMatches.findIndex((m) => p.start + m.index === lead.t.openStart) : -1;
    if (pick < 0) pick = shown.findIndex((t) => t.trim()); if (pick < 0) pick = shown.findIndex((t) => t.length); if (pick < 0) pick = 0;
    const first = !shown.length; let i = -1;
    let next = body.replace(T_RE, (whole, inner) => { i++; if (i === pick) return `<hp:t>${mark}</hp:t>`; return inner == null || !inner.length ? whole : '<hp:t></hp:t>'; });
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
          edits.push({ start: c.raw[0], end: c.raw[1], insert: escapeTextTabs(replacement) });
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
    // [hwpx-cowork] 2026-12-11 오류 자리 — 그 문단에 든 그림 수·가까운 그림 주소
    if (!f) {
      const near = own.length ? `그 문단의 그림 번호: ${own.map((x) => `${ref}#${x.n}`).join(' · ')}` : `있는 그림 주소: ${someOf([...new Set(figs.map((x) => x.ref))], 8) || '(없음)'}`;
      throw Object.assign(new Error(`그림 「${it.name}」: ${it.from} 에 그림이 없습니다(read(view='figures') 의 주소) — ${near}`), { code: 'NO_FIGURE' });
    }
    const item = doc.binaryItem(f.binId);
    if (!item?.bytes?.length) throw Object.assign(new Error(`그림 「${it.name}」(${it.from}): 그림 파일을 읽지 못했습니다`), { code: 'NO_FIGURE' });
    let ext; try { ext = checkedImage(item.bytes); } catch (e) { throw withWhere(e, `그림 「${it.name}」(${it.from})`); }
    let align = null; try { align = doc.inspectFormatting(f.ref).paragraph.align; } catch { /* 정렬 모름 */ }
    const mm = (hu) => Math.round((Number(hu) / HU_MM) * 1000) / 1000;   // 셋째 자리(되돌리면 같은 HWPUNIT)
    return { name: it.name, from: it.from, file: `image-${i + 1}.${ext}`, ext, width_mm: mm(f.width), height_mm: mm(f.height), ...(['LEFT', 'CENTER', 'RIGHT'].includes(align) ? { align } : {}), ...(it.note ? { note: it.note } : {}), bytes: Buffer.from(item.bytes), bin: f.binId };
  });
}

function checkedImage(bytes) {
  // [hwpx-cowork] 2026-12-04 다운받아 읽을 수 있는 크기·그림 종류만 저장한다.
  if (!bytes?.length || bytes.length > RESOURCE_MAX) throw Object.assign(new Error(`묶음 그림 하나는 8MB 이하여야 합니다(이 그림 ${bytes?.length ? `${Math.ceil(bytes.length / 1048576)}MB` : '0바이트'})`), { code: 'SKILL_RESOURCE' });
  // [hwpx-cowork] 2026-12-13 예시 문서가 그대로 담은 WMF·EMF 그림도 그대로 싣는다(실험 agency5 e5-cx-2 — 표 칸 화살표 image1.wmf 를 '머리 0100090000037c0b' 로 거절).
  // 크기는 파일이 아니라 예시의 그림 요소에서 잰 width_mm·height_mm(표 꼴 그림 pictureLook·skillImages) — 넣을 때 그 크기로 그린다
  return validateImage(bytes, { metafile: true }).ext;
}

function cleanExample(doc) {
  // [hwpx-cowork] 2026-12-03 삭제 실패한 메모에는 의견과 작성자가 남는다. 새 묶음을 발행하기 전에 확인한다.
  if (doc.changes().length) doc.acceptAll();
  for (const memo of doc.memos().filter(m => !m.hidden)) doc.deleteMemo(memo.id);
  if (doc.sections.some(s => /<hp:fieldBegin\b[^>]*\btype="MEMO"/.test(s.xml)))
    throw Object.assign(new Error('예시 사본의 메모를 정리하지 못했습니다.'), { code: 'EXAMPLE_MEMO' });
  return doc;
}
// [hwpx-cowork] 2026-12-10 학습 초안(server/agency-draft.js)도 같은 사본(변경 추적 수락·메모 지움)에서 주소를 낸다
export async function exampleDoc(service, docId, source) {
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

// [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 같은 이름 skill_save 가 새 자료로 배울 때 앞 판에서 옮기지 않은 항목(영수증 알림의 이름·수 — 값은 싣지 않는다)
function freshSaveDropped(old, zOld, base) {
  const count = (k) => (Array.isArray(old?.[k]) ? old[k].length : 0);
  const extraN = (zOld?.resources || []).filter((r) => exampleNumber(r.path) > 1).length;
  return [
    extraN && `함께 배운 예시 ${extraN}개`, count('prompts') && `예시 요청 ${count('prompts')}개`, count('sentences') && `문장 본보기 ${count('sentences')}개`,
    count('tables') && `표 꼴 ${count('tables')}개`, count('images') && `그림 ${count('images')}개`, count('skeletons') && `뼈대 ${count('skeletons')}개`,
    count('guide_phrases') && `안내 문구 ${count('guide_phrases')}개`, old?.leftover && '남은 틀 글 설정', base?.description && '설명',
  ].filter(Boolean);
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
  if (new Set(op.sentences.map(s => s.role)).size !== op.sentences.length) throw Object.assign(new Error(`문장 본보기의 역할 이름이 겹칩니다 — sentences 에 ${someOf(twice(op.sentences.map(s => s.role)), 4, (n) => quote(n))} 가 두 번 이상 있습니다`), { code: 'DUPLICATE_NAME' });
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

/**
 * [hwpx-cowork] 2026-12-20 예시가 압축해도 묶음 안 자료 하나의 한도(8MB)를 넘을 때의 거절 — 압축한 바이트에서 글(XML)과 그림 몫을 사실로 적는다
 * (그림을 자리 그림으로 줄이고 쓰지 않는 문단의 그림을 뺀 뒤에도 넘는 경우다). 한도는 묶음을 읽는 쪽(server/skill-archive.js SKILL_ARCHIVE_LIMITS.entry)과 같은 값이라 설정으로 바꾸지 않는다
 */
function tooLargeExample(what, bytes, doc) {
  const mb = (n) => `${(n / 1048576).toFixed(1)}MB`;
  let xml = 0, pics = 0, picN = 0;
  try {
    const c = containerFromBytesSync(bytes);
    for (const [name, data] of c.files) { if (/^BinData\//.test(name)) { picN++; pics += data.length; } else xml += data.length; }
  } catch { /* 나눠 세지 못하면 전체만 */ }
  const share = picN ? ` — 그 가운데 그림 ${picN}장 ${mb(pics)}(그림은 압축해도 거의 줄지 않는다)·글(XML, 풀린 크기) ${mb(xml)}` : '';
  const way = pics > bytes.length / 2 ? '그림이 적은 쪽 범위만 든 예시나 그림을 줄인 예시를 쓰세요' : '쪽 범위를 나눈 예시로 skill 을 둘로 만드세요';
  return Object.assign(new Error(`${what}가 압축해도 ${mb(bytes.length)}로 skill 자료 하나의 한도 8MB 를 넘습니다${share} — ${way}`), { code: 'TOO_LARGE' });
}

async function buildArchive(k, instructions, exampleBytes, manifest, extras, macros, looks = {}, images = [], skeletons = [], frame = null) {
  const zip = new JSZip(); const folder = folderOf(k);
  zip.file(`${folder}/SKILL.md`, skillMarkdown({ ...k, instructions }));
  zip.file(`${folder}/${EXAMPLE_RESOURCE}`, exampleBytes);
  // [hwpx-cowork] 2026-12-03 표 꼴(JSON)·그림 — 쓰기는 이것으로(table look·figure image)
  if (Object.keys(looks).length) zip.file(`${folder}/agency/looks.json`, JSON.stringify(looks, null, 1));
  for (const im of images) zip.file(`${folder}/agency/images/${im.file}`, im.bytes);
  // [hwpx-cowork] 2026-12-04 XML 뼈대(engine/agency/skeleton.js — 반복해 넣으면 안 되는 조판 부호를 뺀 독립 HWPX)
  for (const sk of skeletons) zip.file(`${folder}/agency/skeletons/${sk.file}`, sk.bytes);
  for (const x of extras) zip.file(`${folder}/${exampleResource(x.n)}`, x.bytes);
  if (frame) zip.file(`${folder}/${FRAME_RESOURCE}`, JSON.stringify(frame));   // [hwpx-cowork] 2026-12-13 문서 틀(영역·수준·예시 답변 ops)
  zip.file(`${folder}/agency/manifest.json`, JSON.stringify(manifest, null, 1));
  writeMacros(zip, folder, macros, exampleBytes.length);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** 요청자(요청이 있으면 요청한 사람, 없으면 부른 사람) — skill 은 그 사람의 내 skill 로 저장된다 */
function ownerOf(service, docId, rid, user) {
  let name = user.name;
  if (rid != null) { try { name = service._req(service._metaView(docId), rid)?.by || name; } catch { /* 요청을 못 읽으면 부른 사람 */ } }
  const u = (service.config?.users || []).find((x) => x.name === name);
  const owner = { name, role: u?.role || (name === user.name ? user.role : 'editor') };
  // [hwpx-cowork] 2026-12-15 튜토리얼 연습 문서(tutorialSession)의 권한은 연습을 시작한 토큰으로 가린다(server/tutorial-identity.js ownsTutorial) — 튜토리얼
  // 「기관 서식 기능」의 예시 답변이 요청자 이름으로 skill_assign 을 내면 토큰 없는 owner 라 '고칠 수 있는 사람이 아님'이었다. 토큰은 열거되지 않는 칸으로만(저장·응답에 실리지 않게)
  let session = false; try { session = !!service._metaView(docId)?.tutorialSession; } catch { /* 문서를 못 읽으면 보통 문서 */ }
  const cfgUser = session ? (service.cfg?.users || []).find((x) => x.name === name) : null;   // 서비스 설정은 service.cfg
  if (cfgUser?.token) Object.defineProperty(owner, 'token', { value: cfgUser.token, enumerable: false });
  return owner;
}

/**
 * [hwpx-cowork] 2026-12-09 {op:'skill_assign', skill:'이름'|'/명령'|'k…'|null}: 요청자(요청을 맡은 세션이 부르면 그 요청자)의 이름으로 문서에 기관 서식을 지정한다.
 * 사람이 리본 [기관 서식]에서 고르는 것과 같은 자리(server/chat.js setDocAgencySkill — 그 문서를 고칠 수 있는 사람만)이고, 그 skill 의 묶음(.skill)을 문서 첨부로 붙인다
 * (뒤 op 의 attachment_id 생략 — assignedSkillAid). 편집기의 지정과 달리 역할 스타일은 들이지 않는다 — AI 가 styles import 로 들인다(영수증이 그 길을 알린다).
 * → { op, assigned:{id,name,version}|null, previous?, attachment_id? }
 */
export async function runSkillAssign(service, docId, { op, rid = null, dryRun = false }, user) {
  const chat = service.chat;
  if (!chat?.assignAgencySkill) throw Object.assign(new Error('이 서버에는 기관 서식 지정이 없습니다'), { code: 'NO_SKILL_STORE' });
  const owner = ownerOf(service, docId, rid, user);
  // [hwpx-cowork] 2026-12-21 이 요청에 고른 skill(요청 창·대화 차례)을 같은 이름의 다른 skill 보다 먼저(검토 — 고른 원본 대신 「이름 (2)」 가 지정됐다)
  let prefer = null;
  if (rid != null && chat.chosenAgencySkills) { try { const meta = service._metaView(docId); prefer = chat.chosenAgencySkills(meta, service._req(meta, rid)).map((k) => k.id); } catch { prefer = null; } }
  const out = await chat.assignAgencySkill(docId, owner, op.skill, { dryRun, version: op.version ?? null, prefer });
  return { op: 'skill_assign', ...out, ...(dryRun ? { dry_run: true } : {}) };
}

/**
 * [hwpx-cowork] 2026-12-25(9) dry_run(과 그 사본의 다시 보기)의 ops 에 skill_assign 이 있으면 그 지정이 적용된 것으로 보고 fn 을 돌린다(server/chat.js withPlannedSkill — 문서의 지정은 그대로).
 * assigned = 이미 확인한 지정({id,name}|null — runSkillAssign dryRun 의 답), 주지 않으면 ops 의 마지막 skill_assign 을 여기서 찾는다(찾지 못하면 지금 지정 그대로 — 아직 저장 전인 서식 등).
 * → fn(plan) 의 결과, plan = { id, name, aid, added } | { id:null } | null(지정 op 없음)
 */
export async function withPlannedAssign(service, docId, { ops = [], rid = null, assigned = undefined }, user, fn) {
  const chat = service.chat; if (!chat?.withPlannedSkill) return fn(null);
  if (assigned === undefined) {
    const op = (Array.isArray(ops) ? ops : []).findLast((o) => o?.op === 'skill_assign'); if (!op) return fn(null);
    try { assigned = (await runSkillAssign(service, docId, { op, rid, dryRun: true }, user)).assigned; } catch { return fn(null); }
  }
  return chat.withPlannedSkill(docId, ownerOf(service, docId, rid, user), assigned?.id ?? null, ({ aid, added }) => fn({ id: assigned?.id ?? null, ...(assigned ? { name: assigned.name, aid, added } : {}) }));
}

/**
 * [hwpx-cowork] 2026-12-15 사용자 지시 — '기존 skill 판 올리기는 사용자가 skill 로 명시한 것에만, /서식학습은 새 skill 을 만드는 명령. 업데이트를 요청했어도
 * /서식학습으로 진행했으면 반드시 묻고 판을 올린다, 아니면 skill 2개'. 고칠(판을 올릴) skill 을 정한다:
 *  · 이 요청이 만든 skill(origin — 같은 요청 안의 skill_save 다시 내기·skill_update)은 그대로 고친다
 *  · skill_save 는 늘 새 skill(같은 이름이 있으면 runSkillOp 가 「이름 (2)」로) — 이름으로 기존 skill 을 찾지 않는다
 *  · skill_update 가 기존 skill 을 가리키면: 지시 글에 그 skill(id·/명령·「이름」·이름 전체)이 보이거나 요청 창·대화에서 고른 skill 이어야 하고(SKILL_NOT_NAMED),
 *    /서식학습 요청이면 그 skill 이름·id 를 적은 ask 에 사람이 답한 뒤여야 한다(SKILL_UPDATE_ASK). 요청 없이 직접 부른 MCP 는 예전처럼(사람이 그 자리에서 시킨 것)
 */
async function skillToChange(service, docId, rid, op, owner) {
  const chat = service.chat;
  const key = op.op === 'skill_update' ? op.skill : op.name;
  const mine = chat.requestOwnSkill?.(owner, docId, rid, key) || null;
  if (mine) return mine;
  if (op.op === 'skill_save') return null;
  const found = chat.findOwnSkill(owner, op.skill);
  if (rid == null || !chat.requestSkillUse) return found;
  let meta = null, r = null; try { meta = service._metaView(docId); r = service._req(meta, rid); } catch { r = null; }
  if (!r) return found;
  skillUpdateGate(chat, meta, r, found.skill);
  return found;
}

/**
 * [hwpx-cowork] 2026-12-15 기존 skill 의 판을 올려도 되는지(skillToChange 의 뒤 절 — PPTX 학습 server/pptx-agency.js 도 같은 판정을 쓴다):
 * 지시 글이 가리키거나 요청에 고른 skill 이어야 하고(SKILL_NOT_NAMED), /서식학습 요청이면 그 skill 을 적은 ask 에 답이 있어야 한다(SKILL_UPDATE_ASK)
 */
// [hwpx-cowork] 2026-12-21 판 올림을 묻는 보기 글(검토 artifacts/agency-mcp-review-20261221-123308 — 예전에는 그 skill 을 적은 질문에 답이 있기만 하면 판을 올려,
// '새 서식으로 따로 만듦'을 골라도 기존 skill 이 2판이 됐다). 서버가 보기 글을 정하고, 사용자가 판 올림 보기를 그대로 고른 답만 판 올림으로 받는다
export const skillUpgradeChoices = (k) => [`기존 서식 「${k.name}」의 새 판으로 올림`, '새 서식으로 따로 만듦'];

export function skillUpdateGate(chat, meta, r, k) {
  if (!r || !k || !chat?.requestSkillUse) return;
  const use = chat.requestSkillUse(meta, r);
  const label = `${quote(k.name)}(${k.id})`;
  if (!use.named.has(k.id) && !use.picked.has(k.id)) {
    throw Object.assign(new Error(`skill ${label} 은 이 요청의 지시가 가리킨 skill 이 아닙니다 — 기존 skill 의 판은 사용자가 지시에 그 skill(「이름」·/명령·id)을 적었거나 요청에 골랐을 때만 skill_update 로 올린다. 새로 배운 서식은 skill_save 로 새 skill 을 만든다`), { code: 'SKILL_NOT_NAMED', status: 409 });
  }
  if (use.learn) {
    // 판 올림 = 서버가 정한 판 올림 보기를 사용자가 그대로 고른 답(직접 입력·다른 질문의 답·'따로 만듦'은 아니다). 답한 뒤 그 skill 의 판이 바뀌었으면(updatedAt — 판을 올릴 때만 바뀐다) 다시 묻는다
    const [up, apart] = skillUpgradeChoices(k);
    const answered = (r.clarifications || []).filter((q) => q.answer != null && (q.options || []).includes(up));
    const yes = answered.find((q) => q.answer === up && !(k.updatedAt && q.answeredAt && String(k.updatedAt) > String(q.answeredAt)));
    if (!yes) {
      const chose = answered.at(-1);
      const why = !chose ? '먼저 ask 로 사용자에게 묻는다' : chose.answer === up ? '사용자가 판 올림을 고른 뒤 그 skill 의 판이 바뀌었다 — 다시 묻는다' : `사용자가 「${chose.answer}」을 골랐다 — 판을 올리지 않고 skill_save 로 새 skill 을 만든다`;
      throw Object.assign(new Error(`/서식학습 요청에서는 기존 skill ${label} 의 판을 바로 올리지 않는다 — ${why}(ask 의 options 는 이 둘 그대로: ${JSON.stringify([up, apart])} — 서버는 사용자가 첫 보기를 그대로 고른 답만 판 올림으로 받는다). 판 올림이면 다시 skill_update, 아니면 skill_save 로 새 skill 을 만든다`), { code: 'SKILL_UPDATE_ASK', status: 409 });
    }
  }
}

/**
 * skill op 하나를 처리한다. dryRun 이면 검사·스타일 값 읽기까지만(저장하지 않는다).
 * → { op, skill:{id,name,command,version,previous?}, styles:[{name, from, sizePt?, font?}], example_bytes, archive_bytes, file?:{aid}, dry_run? }
 */
export async function runSkillOp(service, docId, { op, rid = null, dryRun = false, tidied = [] }, user, agent) {   // tidied = tidySkillNames 가 바꾼 이름
  const chat = service.chat;
  if (!chat?.putSkillVersion) throw Object.assign(new Error('이 서버에는 skill 저장소가 없습니다'), { code: 'NO_SKILL_STORE' });
  const owner = ownerOf(service, docId, rid, user);
  const found = await skillToChange(service, docId, rid, op, owner);
  const base = found?.skill, archiveOld = found?.archive;
  const renamed = op.op === 'skill_save' && !base && chat.freeSkillName ? chat.freeSkillName(owner, op.name, op.command || null) : null;
  // [hwpx-cowork] 2026-12-04 주소 검사나 오류 응답에 역할 이름이 들어가기 전에 새 이름부터 검사한다.
  const masks = op.mask || [];
  // [hwpx-cowork] 2026-12-11 오류 자리 — 개인정보가 든 이름의 자리(값은 싣지 않는다 — 그 이름이 곧 개인정보)
  const privateLabel = (where) => Object.assign(new Error(`skill·명령·스타일·칸 자리·매크로·표 꼴·그림 이름에 개인정보가 있습니다. 역할 이름으로 바꿔 주세요.${where ? ` — ${where}` : ''}`), { code: 'PRIVATE_LABEL' });
  const leakAt = (labeled) => labeled.find(([, n]) => n && maskText(n, masks) !== n)?.[0];
  // [hwpx-cowork] 2026-12-04 뼈대 역할 이름도 원본 파일을 읽거나 오류에 쓰기 전에 가리기와 대조한다.
  const newNames = [['name', op.name], ['command', op.command], ...['styles','tables','images','slots','macros','skeletons','writing_roles'].flatMap(k => (op[k] || []).map((x, i) => [`${k}[${i}].name`, x.name])), ...(op.sentences || []).map((x, i) => [`sentences[${i}].role`, x.role])];
  const newLeak = leakAt(newNames);
  if (newLeak) throw privateLabel(newLeak);
  // [hwpx-cowork] 2026-12-03 새 예시와 이전 판 사본 모두 같은 저장 단계를 거친다. 다른 문서에서 mask·slots만 고쳐도 그 문서를 예시로 바꾸지 않는다.
  let doc, styles, source, marked = 0, shrunk = 0, dropped = 0, roleAmbiguous = [], roleDecided = [];
  let tocLearn = null;   // [hwpx-cowork] 2026-12-21 예시 차례 학습 결과(engine/agency/toc-learn.js finishTocPlan — 앞 판 그대로면 manifest.toc)
  let roleApplied = null, roleWidened = [], keptStyles = [], prunedStyles = 0, preShapeNotes = null, roleCharBreak = [];   // [hwpx-cowork] 2026-12-19 L10 roleCharBreak — 글자 단위 줄 나눔 알림   // [hwpx-cowork] 2026-12-14 예시에 입힌 역할 스타일·옮겨 둔 스타일·지운 스타일 수·입히기 전에 센 놓임 꼴 알림
  let old = {}; let zOld = null;   // 앞 판 manifest·묶음(고치기 — 예시 요청·함께 배운 예시를 이어 받는다)
  // [hwpx-cowork] 2026-12-04 예전 판도 SKILL.md 루트 기준으로 경로와 해제 크기를 확인한다.
  if (archiveOld) {
    zOld = await openSkillArchive(archiveOld, { bounded: true });
    if (zOld.resources.some(r => r.path === 'agency/manifest.json')) old = JSON.parse((await zOld.read('agency/manifest.json')).text);
  }
  // [hwpx-cowork] 2026-12-22 지침 글이 바꾸기 전 이름으로 부른 것 → 저장하는 이름(앞 판의 이름을 읽은 뒤라야 안다 — 지침 글도 여기서 짓는다)
  const calls = savedNames(op, old, tidied); const textRenamed = calls.op !== op; op = calls.op;
  let instructions = op.op === 'skill_save' ? (op.instructions || `매크로 묶음 「${op.name}」 — 편집기 매크로 메뉴와 문서에 지정한 기관 서식으로 XML 뼈대·표 꼴을 넣는다.`) : (op.instructions ?? calls.fix(stripAuto(base.instructions)));
  if (op.op === 'skill_update' && (op.append || op.remove)) instructions = editSections(stripAuto(instructions), { append: op.append, remove: op.remove });
  instructions = stripAuto(instructions);
  // 지침 글에 옮겨 적힌 개인정보도 같은 규칙으로 가린다(전화·이메일·주민번호 꼴, mask 이름)
  instructions = maskText(instructions, op.mask || []);
  const previous = zOld ? await loadMacros(archiveOld, { fragments: true, archive: zOld }) : [];
  const rebuild = op.op === 'skill_save' || op.styles || op.source;
  // [hwpx-cowork] 2026-12-21 S-num — 이 판의 예시가 역할 스타일을 입힌 예시인가(learnAgencyRoles 가 늘 입힌다 — rebuild 면 이번에 입힘, 아니면 앞 판 표시를 잇는다).
  // manifest.rolesApplied 로 남겨 문서 틀이 '역할 스타일 없는 글 문단 = 학습이 일부러 남긴 것'으로 읽게 한다(engine/agency/frame.js buildFrame stamped)
  const rolesApplied = rebuild ? true : old.rolesApplied === true;
  if (rebuild) {
    const ex = await exampleDoc(service, docId, op.source);
    doc = ex.doc;
    const digest = createHash('sha256');
    for (const p of doc.paragraphs({ nested: true })) digest.update(JSON.stringify([p.ref, p.text]));
    source = { doc: docId, attachment: op.source || null, label: ex.label, learnedAt: new Date().toISOString(), contentHash: digest.digest('hex') };
  } else {
    if (!archiveOld) throw Object.assign(new Error('이 skill 에는 예시 묶음이 없습니다 — styles 와 source(또는 지금 문서)를 함께 주세요'), { code: 'NO_EXAMPLE' });
    if (!zOld.resources.some(r => r.path === EXAMPLE_RESOURCE)) throw Object.assign(new Error('앞 판 묶음에 example.hwpx 가 없습니다'), { code: 'NO_EXAMPLE' });
    doc = cleanExample(new HwpxDoc(containerFromBytesSync((await zOld.read(EXAMPLE_RESOURCE)).bytes)));
    styles = old.styles || []; source = old.source || null; shrunk = old.pictures_placeholder || 0; keptStyles = Array.isArray(old.keepStyles) ? old.keepStyles : [];
    tocLearn = old.toc && Array.isArray(old.toc.levels) ? old.toc : null;
  }
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 같은 이름 skill_save 가 다른 자료(다른 문서·첨부, 또는 같은 문서의 글이 바뀜)로 배우면 앞 판 묶음의 내용
  // (함께 배운 예시 2..N·예시 요청·문장 본보기·표 꼴·그림·뼈대·안내 문구·남은 틀 글 설정·설명)을 새 판에 옮기지 않는다 — 앞 자료의 사실이 새 자료의 것처럼 남던 결함.
  // id·판 사슬(앞 판은 history 에 남음 — server/chat.js keepVersion)과 매크로 단추(previous — 여러 문서에서 배운 단추를 모은다)는 그대로. 같은 자료면 예전처럼 이어받는다
  const sameMaterial = !!old.source && !!source && old.source.doc === source.doc && (old.source.attachment ?? null) === (source.attachment ?? null)
    && (!old.source.contentHash || old.source.contentHash === source.contentHash);
  const freshSave = op.op === 'skill_save' && !!zOld && !sameMaterial;
  const leftBehind = freshSave ? freshSaveDropped(old, zOld, base) : [];
  if (freshSave) old = {};
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 매크로만 든 묶음인지는 한 곳에서 정한다(저장 = op.macros_only, 고치기 = 앞 판 값). 예전에는 분석·문서 틀은
  // 'op 또는 앞 판'으로, 저장 표시는 skill_save 의 op 만으로 정해 같은 이름 skill_save 가 일반 묶음으로 저장되면서도 문서 틀을 빠뜨렸다
  const macrosOnly = op.op === 'skill_save' ? !!op.macros_only : !!base?.macrosOnly;
  const sameExample = op.op === 'skill_update' && (!rebuild || (old.source?.doc === source.doc &&
    (old.source.attachment ?? null) === source.attachment && (!old.source.contentHash || old.source.contentHash === source.contentHash)));
  const verifiedSource = sameExample && (!rebuild || old.source?.contentHash === source.contentHash);
  const requestedRegions = op.frame?.regions;
  const inherited = sameExample && !requestedRegions ? frameArg.safeParse({ regions: old.frame?.spec }).data : null;
  if (inherited) op = { ...op, frame: { ...op.frame, regions: inherited.regions } };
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
  } else if (zOld && !freshSave) {   // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 새 자료의 skill_save 는 앞 판의 예시 2..N 을 다시 싣지 않는다
    for (const { path } of zOld.resources) {
      const n = exampleNumber(path);
      if (!(n > 1)) continue;
      const saved = (old.examples || []).find(e => Number(e.n) === n);
      const example = await readPriorExample(path);
      extraDocs.push({ n, doc: example, label: saved?.label || '', sourceDoc: saved?.doc, attachment: saved?.attachment });
    }
    extraDocs.sort((a, b) => a.n - b.n);
  }
  // [hwpx-cowork] 2026-12-18 그림 줄이기(사용자 지시 'BMP→PNG 변환부터, PNG 기준 1MB 최대') — 뼈대·표 꼴·예시를 떼기 전에 예시마다 한 번(server/picture-slim.js).
  // 샘플 30개 평가: 큰 BMP 로 예시 8MB·뼈대 8MB·묶음 푼 크기 32MB 에 걸려 거절되거나(18·19·24·25) 회색 자리 그림으로 바뀌었다(19·24)
  const slim = await slimPictures([doc, ...extraDocs.map((x) => x.doc)]);
  const priorWriting = op.op === 'skill_update' && !op.writing_roles ? retainedWritingSpecs(old.writing_roles) : [];
  const changedExamples = checkRetainedExampleSources(op, { ...old, writing_roles: priorWriting }, extraDocs);
  if (rebuild && !verifiedSource && !op.writing_roles && priorWriting.some(role => role.samples.some(s => s.example === 1))) {
    const users = priorWriting.filter(role => role.samples.some(s => s.example === 1)).map(role => role.name);
    throw Object.assign(new Error(`예시 1을 다시 읽습니다. 해당 예시를 사용하는 writing_roles 목록도 함께 지정하세요 — 앞 판에서 예시 1을 쓰는 writing_roles: ${someOf(users, 8, (n) => quote(n))}`), { code: 'EXAMPLE_CHANGED' });
  }
  // [hwpx-cowork] 2026-12-22 근거 문단이 50개를 넘으면 고르게 50개로(server/agency-writing.js evenRefs)
  const manyRefs = [];
  const writingSpecs = (op.writing_roles ?? priorWriting).map((role) => (role.samples.every((s) => s.at.length <= WRITING_AT_MAX) ? role : { ...role, samples: role.samples.map((s) => {
    const at = evenRefs(s.at);
    if (at.length < new Set(s.at).size) manyRefs.push(`${quote(role.name)}${(s.example ?? 1) > 1 ? `(예시 ${s.example})` : ''} ${new Set(s.at).size}개`);
    return { ...s, at };
  }) }));
  if (op.op === 'skill_update' && rebuild && !verifiedSource && !op.slots && Array.isArray(old.slots) && old.slots.some(s => (s?.type === 'date' || isAgencyFieldSlot(s?.at)) && (s.example || 1) === 1)) {
    const kept = old.slots.filter(s => (s?.type === 'date' || isAgencyFieldSlot(s?.at)) && (s.example || 1) === 1).map(s => `${quote(s.name)}(${s.at}${s.type === 'date' ? ' 날짜' : ''})`);
    throw Object.assign(new Error(`예시 1을 다시 읽습니다. 해당 예시의 날짜·누름틀 자리를 slots에 지정하세요 — 앞 판의 그 자리: ${someOf(kept, 8)}`), { code: 'EXAMPLE_CHANGED' });
  }
  if (op.op === 'skill_update' && base?.macrosOnly && writingSpecs.length) throw Object.assign(new Error('작성 관례를 저장하려면 일반 기관 서식 묶음을 사용하세요'), { code: 'BAD_ARGS' });
  const retainedSlots = (Array.isArray(old.slots) ? old.slots : []).filter(s => {
    const example = Number(s?.example) || 1;
    return example === 1 ? verifiedSource : !changedExamples.has(example);
  });
  const slotKey = s => typeof s === 'string' ? s : JSON.stringify([s.example || 1, s.at]);
  const priorSlots = new Map(retainedSlots.map(s => [slotKey(s), s]));
  const slots = [...new Map([...priorSlots, ...(op.slots || []).map(s => [slotKey(s), s])]).values()];
  // [hwpx-cowork] 2026-12-12 표본·정의 문단의 놓임 꼴(앞 공백·내어쓰기) 갈림 — 이번 호출이 준 역할·스타일만 본다(앞 판 것으로 다시 알리지 않는다). 읽지 못하면 알림만 빠진다
  // (engine/agency/role-shapes.js — 실험 8: ※ 주석의 표본에 두 꼴을 섞고 소수 꼴로 스타일을 정의해 쓴 문서의 ※ 19문단이 어긋났다)
  // [hwpx-cowork] 2026-12-14 예시에 역할 스타일을 입히기 전(예시의 원래 꼴)에 센다 — 입힌 뒤에는 역할 문단이 모두 스타일 꼴이라 갈림이 보이지 않는다
  const shapeNotesOf = (exampleList) => service._engine(() => {
    try {
      const docOf = (n) => selectAgencyExample(doc, exampleList, { example: n });
      return roleShapeNotes(op.writing_roles ? roleSampleSplits(docOf, writingSpecs) : [], op.styles ? styleMinorityShapes(docOf, op.styles) : []);
    } catch { return []; }
  });
  // [hwpx-cowork] 2026-12-21 예시 차례(사용자 지시 — 한/글 차례 만들기는 모든 수준을 한 스타일로 넣는다, 기관 서식의 수준별 차례 꼴을 배워 정확히 만든다):
  // 역할 스타일을 입히기 전(원래 꼴)에 수준·항목 꼴을 세고, 스타일만으로 수준이 갈리지 않으면 수준마다 차례 스타일 역할('차례 n수준')을 더한다. 읽지 못하면 차례 학습만 빠진다
  let tocPlan = null;
  let tocMiss = null;
  if (rebuild) { try { tocPlan = service._engine(() => learnTocPlan(doc, op.styles || [])); } catch { tocPlan = null; } }
  if (tocPlan?.miss) { tocMiss = tocPlan.miss; tocPlan = null; }   // [hwpx-cowork] 2026-12-21 차례 줄은 찾았지만 제목과 맞추지 못함 — 영수증 notes 로만
  if (rebuild) {
    ({ styles, marked, ambiguous: roleAmbiguous, decided: roleDecided, applied: roleApplied, widened: roleWidened, charBreak: roleCharBreak } = service._engine(() => learnAgencyRoles(doc, extraDocs, [...(op.styles || []), ...(tocPlan?.autoSpecs || [])], {
      heads: op.frame?.regions?.map((r) => r.from) || null, beforeApply: () => { if (op.writing_roles || op.styles) preShapeNotes = shapeNotesOf(extraDocs); } })));
    // [hwpx-cowork] 2026-12-14 예시에서 쓰는 스타일만 묶음에 — keep_styles(사람이 옮기라고 한 스타일)·역할 스타일은 남긴다
    ({ kept: keptStyles, removed: prunedStyles } = service._engine(() => pruneExampleStyles(doc, extraDocs, op.keep_styles || [], styles.map((x) => x.name))));
    if (tocPlan) { try { tocLearn = service._engine(() => finishTocPlan(doc, tocPlan, styles.map((x) => x.name))); } catch { tocLearn = null; } }
    // [hwpx-cowork] 2026-12-21 앞 빈칸으로만 낸 수준 들여쓰기(손으로 친 차례)는 배운 차례 스타일의 왼쪽 여백으로 — 새 차례 항목에는 그 빈칸이 없다
    if (tocLearn?.levels) { try { service._engine(() => { for (const L of tocLearn.levels) if (L.auto && L.leadPt > 0 && L.entry) addStyleLeftMargin(doc, L.entry, L.leadPt); }); } catch { /* 여백을 못 옮기면 수준 들여쓰기만 빠진다 */ } }
    if (tocLearn?.op) { try { service._engine(() => keepTocStyles(doc, Object.values(tocLearn.op.styles || {}), styles.map((x) => x.name), keptStyles)); } catch { /* 남기지 못하면 쓸 때 STYLE_MISSING 으로 알린다 */ } }
  }
  // 찾을 글과 대체 글도 묶음에 들어가므로 예시 사본과 같은 가리기를 적용한다.
  const safeSpec = spec => spec.fill ? { ...spec, fill: spec.fill.map(f => ({ ...f, find: maskText(f.find, masks), with: maskText(f.with, masks) })) } : spec;
  const updates = (op.macros || []).map(safeSpec);
  const specs = mergeMacroSpecs(previous.map(m => safeSpec(m.spec)), updates);
  // 식별자만 조용히 바꾸면 호출용 스타일·자리 이름이 문서와 달라진다. 개인정보가 든 새 이름은 저장 전에 다시 고르게 한다.
  // [hwpx-cowork] 2026-12-11 오류 자리 — 이름마다 자리 표지(앞 판에서 이어받은 것은 '앞 판 …')
  const listed = (key, mine, prior, field = 'name') => (mine || prior || []).map((x, i) => [`${mine ? '' : '앞 판 '}${key}[${i}].${field}`, x[field]]);
  const identifyingNames = [['name', op.name ?? base?.name], ['command', op.command ?? base?.command], ...listed('tables', op.tables, old.tables), ...listed('images', op.images, old.images), ...listed('skeletons', op.skeletons, old.skeletons),
    ...styles.map((s, i) => [`${op.styles ? '' : '앞 판 '}styles[${i}].name`, s.name]),
    ...specs.map((s, j) => { const i = updates.findIndex((u) => u.name === s.name); return [i >= 0 ? `macros[${i}].name` : `앞 판 매크로 단추 ${j + 1}번째`, s.name]; }),
    ...slots.map((s) => { const i = (op.slots || []).findIndex((x) => x === s); return [i >= 0 ? `slots[${i}].name` : `앞 판 slots(${s.at})`, s.name]; }), ...(op.slots || []).map((s, i) => [`slots[${i}].name`, s.name]),
    ...writingSpecs.map((role, i) => [`${op.writing_roles ? '' : '앞 판 '}writing_roles[${i}].name`, role.name]), ...listed('sentences', op.sentences, old.sentences, 'role')];
  const oldLeak = leakAt(identifyingNames);
  if (oldLeak) throw privateLabel(oldLeak);
  if (source?.label) source = { ...source, label: maskText(source.label, masks) };
  // [hwpx-cowork] 2026-12-11 오류 자리 — 칸 자리마다 이름·주소를 붙인다(엔진은 어느 slots 항목인지 모른다)
  const slotWhere = (slot) => `slots ${quote(slot.name)}(${slot.example > 1 ? `예시 ${slot.example} ` : ''}${slot.at})`;
  const slotErr = (e, slot) => (String(e?.message || '').includes(`「${slot.name}」`) ? e : withWhere(e, slotWhere(slot)));   // 이미 그 자리 이름을 밝힌 글은 그대로
  const paragraphSlots = service._engine(() => new Set(slots.filter(slot => slot?.at && !isAgencyFieldSlot(slot.at)).map(slot => {
    try {
      const example = selectAgencyExample(doc, extraDocs, slot);
      return JSON.stringify([slot.example || 1, example.resolve(slot.at).p.ref]);
    } catch (e) { throw slotErr(e, slot); }
  })));
  const nativeSlots = new Map();
  const ordinarySlots = [];
  const dateAsText = [];   // [hwpx-cowork] 2026-12-18 날짜 표기를 배우지 못해 글 자리로 등록한 날짜 자리(영수증 notes)
  let slotCount = 0;
  for (const slot of slots) {
    if (!slot?.at) continue;
    const example = selectAgencyExample(doc, extraDocs, slot);
    service._engine(() => { try {
      const native = isAgencyFieldSlot(slot.at) ? agencyFieldSlot(example, slot.at) : null;
      // [hwpx-cowork] 2026-12-18 날짜 하나만 든 문단이 아니면 거절하지 않고 글 자리로 등록한다(영수증 notes) — 샘플 30개 평가: 「보도시점: 2026. 3. 5.(목)」 같은
      // 문단을 type:'date' 로 줘 11건이 BAD_DATE_FORMAT 으로 거절됐고, AI 는 모두 type 을 빼고 다시 냈다(같은 결과를 서버가 한 번에)
      if (slot.type === 'date') {
        try { slot.date_format = learnDateSlot(example, slot, priorSlots.get(slotKey(slot)), native?.field.value); } catch (e) {
          if (e?.code !== 'BAD_DATE_FORMAT') throw e;
          delete slot.type; delete slot.date_format; dateAsText.push(`${quote(slot.name)}(${slot.at})`);
        }
      }
      if (native) {
        const whole = native.paragraphs.find(p => paragraphSlots.has(JSON.stringify([slot.example || 1, p.ref])));
        if (whole) {
          const other = slots.find(x => x !== slot && x?.at && !isAgencyFieldSlot(x.at) && (x.example || 1) === (slot.example || 1) && (() => { try { return example.resolve(x.at).p.ref === whole.ref; } catch { return false; } })());
          throw Object.assign(new Error(`${native.p.ref} 문단 전체와 그 안 누름틀을 동시에 등록할 수 없습니다 — 누름틀 자리 ${quote(slot.name)}(${slot.at})와 문단 자리 ${other ? `${quote(other.name)}(${other.at})` : whole.ref} 가운데 하나를 slots 에서 뺀다`), { code: 'BAD_SLOT' });
        }
        if (!nativeSlots.has(example)) nativeSlots.set(example, []);
        nativeSlots.get(example).push({ ...native, with: `{{${slot.name}}}`, slotName: slot.name, slotAt: slot.at });
        return;
      }
      ordinarySlots.push([example, slot]);
    } catch (e) { throw slotErr(e, slot); } });
  }
  for (const [example, slot] of ordinarySlots) slotCount += service._engine(() => setSlots(example, [slot]));
  for (const [example, edits] of nativeSlots) {
    try { slotCount += service._engine(() => fillAgencyFieldSlots(example, edits.map(({ slotName, slotAt, ...x }) => x), { keepParagraphs: true })); }
    catch (e) { throw withWhere(e, `slots 누름틀 자리 ${someOf(edits.map((x) => `${quote(x.slotName)}(${x.slotAt})`), 6)}`); }
  }
  let masked = service._engine(() => maskPersonal(doc, masks));
  let additions = [];
  if (updates.length) {
    const macroDoc = rebuild ? doc : (await exampleDoc(service, docId)).doc;
    if (!rebuild) service._engine(() => maskPersonal(macroDoc, masks));
    // [hwpx-cowork] 2026-12-11 오류 자리 — 매크로마다 따로 엮는다(compileMacros 는 항목마다 독립 — 결과는 한꺼번에 엮은 것과 같다)
    additions = service._engine(() => updates.flatMap((u, i) => { try { return compileMacros(macroDoc, [u]); } catch (e) { throw withWhere(e, `macros[${i}] ${quote(u.name)}`); } }));
  }
  const byName = new Map([...previous, ...additions].map(m => [m.spec.name, m]));
  const macros = specs.map(spec => {
    const entry = byName.get(spec.name);
    // [hwpx-cowork] 2026-12-04 이름을 새로 주지 않아도 앞 판 조각의 이메일·전화는 이번 판에서 다시 가린다.
    if (entry.bytes && !additions.includes(entry)) {
      const fragment = new HwpxDoc(containerFromBytesSync(entry.bytes));
      service._engine(() => maskPersonal(fragment, masks));
      return { ...entry, spec, bytes: Buffer.from(docBytesPackedSync(fragment)) };   // [hwpx-cowork] 2026-12-20 S6 앞 판 조각을 다시 가려 쓸 때도 압축 꼴(server/agency-macros.js cleanFragment 와 같게)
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
  const looks = Object.create(null), tables = [], lookFallbacks = [];
  // 그림 칸은 아래에서 묶음 그림 이름(image)으로 바뀐다 — 저장할 꼴과 같은 꼴로 검사한다
  const lookStorable = (look) => { const probe = structuredClone(look); for (const row of probe.cells || []) for (const cell of row) for (const pic of cell?.pictures || []) if (pic.bin) { pic.image = '그림'; delete pic.bin; } delete probe.columns; if (probe.text_cells) probe.text_cells = probe.text_cells.map(({ at, style }) => ({ at, ...(style ? { style } : {}) })); return TableLookSchema.safeParse(probe).success; };
  let images = [];
  // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 목록의 어느 이름이 겹쳤는지
  const unique = (list, key, mine) => {
    if (new Set(list.map(x => x.name)).size !== list.length) throw Object.assign(new Error(`같은 목록의 역할 이름이 겹칩니다 — ${mine ? '' : '앞 판 '}${key} 에 ${someOf(twice(list.map(x => x.name)), 4, (n) => quote(n))} 가 두 번 이상 있습니다`), { code: 'DUPLICATE_NAME' });
  };
  // [hwpx-cowork] 2026-12-04 고정 꼴의 rows 힌트에 예시(가린 사본)의 고정 글을 — 칸 글 → fixedRows (예시마다 tables() 한 번만 계산)
  const tablesOf = new Map();
  const cellTextOf = (example, from) => {
    const key = /#t\d+$/.test(from) ? from : `${from}#t0`;
    if (!tablesOf.has(example)) { let list; try { list = example.tables(); } catch { list = []; } tablesOf.set(example, list); }
    const t = tablesOf.get(example).find((x) => x.key === key) || null;
    return (at) => { const m = /^r(\d+)c(\d+)$/.exec(at); const c = m && t?.cells.find((x) => x.row === Number(m[1]) && x.col === Number(m[2])); return c ? maskText(String(c.text || ''), masks) : null; };
  };
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — rows = 앞 판에서 이어받은 고정 꼴의 rows 힌트(그 표를 뗀 예시가 바뀌었을 때만 — 새 예시의 같은 주소는 다른 표다)
  const remember = (t, look, rows = null) => {
    const example = selectAgencyExample(doc, extraDocs, t);
    delete look.columns;
    if (look.text_cells) look.text_cells = look.text_cells.map(({ at, style }) => ({ at, ...(style ? { style } : {}) }));
    looks[t.name] = look;
    tables.push({ name: t.name, from: t.from, ...(t.example > 1 ? { example: t.example } : {}), kind: look.kind, summary: lookSummary(look),
      ...(look.kind === 'fixed' ? { rows: rows ?? fixedRows(look, cellTextOf(example, t.from)) } : { header_rows: look.header_rows }), ...(t.note ? { note: maskText(t.note, masks) } : {}) });
  };
  unique(op.tables || old.tables || [], 'tables', !!op.tables);
  unique(op.images || old.images || [], 'images', !!op.images);
  if (op.tables) {
    for (const t of op.tables) {
      const key = /#t\d+$/.test(t.from) ? t.from : `${t.from}#t0`;
      const example = selectAgencyExample(doc, extraDocs, t);
      const roleNames = styles.filter(s => (s.example || 1) === (t.example || 1)).map(s => s.name);
      const look = service._engine(() => { try { return extractTableLook(example, key, { ...t, roleNames }); } catch (e) { throw withWhere(e, `tables ${quote(t.name)}(${t.example > 1 ? `예시 ${t.example} ` : ''}${key})`); } });
      // [hwpx-cowork] 2026-12-10 표 꼴(looks.json)로 담지 못하는 표는 거절하지 않고 그 표 문단을 XML 뼈대로 저장한다(§39.1 — 영수증 notes)
      // [hwpx-cowork] 2026-12-12 꼴이 담지 못하는 칸 안 개체(도형·묶음 개체·수식·칸 안 표, 자료 표 꼴의 그림)가 있는 표도 뼈대로 저장한다 — 꼴로 그리면 그 개체가 말없이 빠진다
      // (30쪽 공고문 실험 8: 접수 절차표의 칸 안 화살표). 무엇이 어느 칸에 있었는지는 영수증 notes 로 알린다
      const lost = service._engine(() => lookLostObjects(example, key, look.kind));
      if (!lookStorable(look) || lost.total) { lookFallbacks.push({ name: t.name, from: key.replace(/#t\d+$/, ''), ...(t.example > 1 ? { example: t.example } : {}), ...(t.note ? { use: t.note } : {}), ...(lost.total ? { lost } : {}) }); continue; }
      remember(t, look);
    }
  } else if (zOld && old.tables?.length) {
    const stored = JSON.parse((await zOld.read('agency/looks.json')).text);
    for (const t of old.tables) {
      const parsed = Object.hasOwn(stored, t.name) && TableLookSchema.safeParse(stored[t.name]);
      if (!parsed?.success) throw Object.assign(new Error(`앞 판의 표 꼴을 읽지 못했습니다 — 표 ${quote(t.name)}(${t.from})${Object.hasOwn(stored, t.name) ? `: ${parsed.error.issues[0]?.path?.join('.') || ''} ${parsed.error.issues[0]?.message || ''}`.trimEnd() : ' 이 looks.json 에 없습니다'} (tables 를 주면 예시에서 다시 뽑는다)`), { code: 'TABLE_LOOK' });
      // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 이어받은 고정 표의 rows 힌트: 그 표를 뗀 예시가 그대로면 예전처럼 다시 읽고, 바뀌었으면(skill_update 가 다른 자료로 다시 배움)
      // 새 예시의 같은 주소(다른 표·다른 글)를 읽지 않고 앞 판에 적힌 rows 를 쓴다(없으면 고정 글 없이 '…')
      const n = Number(t.example) || 1;
      const kept = n > 1 ? !changedExamples.has(n) : (!rebuild || sameMaterial);
      remember(t, parsed.data, kept ? null : (typeof t.rows === 'string' ? maskText(t.rows, masks) : fixedRows(parsed.data)));
    }
  }
  if (op.images) images = service._engine(() => op.images.flatMap(x => skillImages(selectAgencyExample(doc, extraDocs, x), [
    { ...x, note: maskText(x.note || '', masks) },
  ]).map(im => ({ ...im, ...(x.example > 1 ? { example: x.example } : {}) }))));
  // 그림 목록만 고쳐도 유지하는 고정 꼴의 그림은 다시 열 수 있어야 한다.
  const used = new Set(Object.values(looks).flatMap(l => (l.cells || []).flatMap(row => row.flatMap(c => (c?.pictures || []).map(p => p.image).filter(Boolean)))));
  for (const im of zOld ? old.images || [] : []) {
    if (op.images && (!used.has(im.name) || images.some(x => x.name === im.name))) continue;
    // [hwpx-cowork] 2026-12-11 오류 자리 — 파일 이름이 틀렸는지·이름에 가릴 글이 있는지(이름 값은 싣지 않는다)
    if (!imageFileName(im.file)) throw Object.assign(new Error(`앞 판 그림의 파일 또는 역할 이름을 확인하세요 — 앞 판 images 의 그림 파일 ${quote(im.file)} 은 묶음 그림 이름(image-n.png 꼴)이 아닙니다(images 를 주면 예시에서 다시 뽑는다)`), { code: 'SKILL_RESOURCE' });
    if (maskText(im.name, masks) !== im.name) throw Object.assign(new Error(`앞 판 그림의 파일 또는 역할 이름을 확인하세요 — 앞 판 그림(${im.file})의 역할 이름에 가릴 글이 있습니다(images 로 새 이름을 준다)`), { code: 'SKILL_RESOURCE' });
    const { bytes } = await zOld.read('agency/images/' + im.file);
    // [hwpx-cowork] 2026-12-04 앞 판의 임의 메타데이터와 옛 표 이름을 새 그림 설명으로 옮기지 않는다.
    images.push({ name: im.name, from: im.from, ...(im.example > 1 ? { example: im.example } : {}), width_mm: im.width_mm, height_mm: im.height_mm,
      ...(['LEFT', 'CENTER', 'RIGHT'].includes(im.align) ? { align: im.align } : {}), ...(im.note ? { note: maskText(im.note, masks) } : {}), ext: (() => { try { return checkedImage(bytes); } catch (e) { throw withWhere(e, `앞 판 그림 ${quote(im.name)}(${im.file})`); } })(), bytes });
  }
  for (const t of tables) {
    const example = selectAgencyExample(doc, extraDocs, t);
    for (const row of looks[t.name].cells || []) for (const cell of row) for (const pic of cell?.pictures || []) {
      let im;
      if (pic.bin) {
        const bytes = Buffer.from(example.binaryItem(pic.bin)?.bytes || []);
        let ext; try { ext = checkedImage(bytes); } catch (e) { throw withWhere(e, `tables ${quote(t.name)}(${t.from}) 칸 그림`); }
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
      if (!im) throw Object.assign(new Error(`고정 표 꼴에 필요한 그림이 묶음에 없습니다 — 표 ${quote(t.name)} 의 칸 그림 ${quote(pic.image)} · 묶음 그림: ${someOf(images.map((x) => x.name), 8, (n) => quote(n)) || '(없음)'} (images 에 그 이름을 두거나 tables 를 주어 다시 뽑는다)`), { code: 'SKILL_RESOURCE' });
      if (!(t.pictures ||= []).includes(im.name)) t.pictures.push(im.name);
    }
  }
  images.forEach((im, i) => { im.file = `image-${i + 1}.${im.ext}`; });
  // [hwpx-cowork] 2026-12-04 XML 뼈대: 새로 주면 가린 예시 사본(예시 1 = doc, 예시 n = extras)에서 떼고, 아니면 앞 판 뼈대 파일 그대로(새 가리기는 다시 적용)
  const skeletons = [];
  unique(op.skeletons || old.skeletons || [], 'skeletons', !!op.skeletons);
  if (op.skeletons) {
    for (const [ki, k] of op.skeletons.entries()) {
      const n = k.example || 1;
      const src = selectAgencyExample(doc, extraDocs, k);
      // [hwpx-cowork] 2026-12-11 오류 자리 — 엔진은 어느 뼈대인지 모른다(skeletons[k] 이름·범위)
      const sk = service._engine(() => { try { return buildSkeleton(src, { from: k.from, to: k.to, slots: slotsForExample(slots, n) }); } catch (e) { throw withWhere(e, `skeletons[${ki}] ${quote(k.name)}(${n > 1 ? `예시 ${n} ` : ''}${k.from}${k.to && k.to !== k.from ? `–${k.to}` : ''})`); } });
      skeletons.push({ name: k.name, use: maskText(k.use, masks), example: n, from: k.from, ...(k.to && k.to !== k.from ? { to: k.to } : {}),
        paragraphs: sk.report.paragraphs, tables: sk.report.tables, pictures: sk.report.pictures, texts: sk.texts.map((t) => maskText(t, masks)), stripped: sk.stripped.map((x) => (x.at ? `${maskText(x.label, masks)} @${x.at}` : maskText(x.label, masks))),
        ...(sk.stripped.some((x) => x.spec) ? { restore: sk.stripped.filter((x) => x.spec).map((x) => maskRestore({ at: x.at, ...x.spec }, masks)) } : {}), ...(sk.lead ? { lead: sk.lead } : {}), slots: sk.slots, bytes: sk.bytes });
    }
  } else if (zOld && old.skeletons?.length) {
    for (const k of old.skeletons) {
      if (!/^skeleton-\d+\.hwpx$/.test(String(k.file))) throw Object.assign(new Error(`앞 판 뼈대의 파일 또는 이름을 확인하세요 — 앞 판 뼈대 파일 ${quote(k.file)} 은 skeleton-n.hwpx 꼴이 아닙니다(skeletons 를 주면 예시에서 다시 뗀다)`), { code: 'SKILL_RESOURCE' });
      if (maskText(k.name, masks) !== k.name) throw Object.assign(new Error(`앞 판 뼈대의 파일 또는 이름을 확인하세요 — 앞 판 뼈대(${k.file} · ${k.from}${k.to ? `–${k.to}` : ''})의 이름에 가릴 글이 있습니다(skeletons 로 새 이름을 준다)`), { code: 'SKILL_RESOURCE' });
      let { bytes } = await zOld.read('agency/skeletons/' + k.file);
      let bindings = k.slots;
      if (!Array.isArray(bindings)) {
        const n = Number(k.example) || 1;
        const priorSlots = slotsForExample(old.slots, n), path = exampleResource(n);
        if (priorSlots.length && zOld.resources.some(r => r.path === path)) {
          const source = (await zOld.read(path)).bytes;
          const recovered = service._engine(() => { try { return recoverSkeletonSlots(source, bytes, k, priorSlots); } catch (e) { throw withWhere(e, `앞 판 뼈대 ${quote(k.name)}(${k.file})`); } });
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
  for (const fb of lookFallbacks) {
    const n = fb.example || 1;
    // [hwpx-cowork] 2026-12-30 skill_update 가 tables 만 다시 주면 앞 판에서 이어받은 같은 이름의 뼈대를 그 자리에서 바꾼다 — 겹쳐 두면 고칠 때마다 '이름(2)'·'이름(3)'이 늘었다(클라우드 실험).
    // 이번 호출이 skeletons 로 직접 준 같은 이름은 다른 것이므로 예전처럼 (2)
    const prior = op.skeletons ? -1 : skeletons.findIndex((x) => x.name === fb.name && !x.fresh);
    let name = fb.name; if (prior < 0) for (let k = 2; skeletons.some((x) => x.name === name); k++) name = `${fb.name}(${k})`;
    const sk = service._engine(() => { try { return buildSkeleton(selectAgencyExample(doc, extraDocs, fb), { from: fb.from, to: fb.from, slots: slotsForExample(slots, n) }); } catch (e) { throw withWhere(e, `tables ${quote(fb.name)}(${fb.from} — 표 꼴로 담지 못해 뼈대로 저장하는 중)`); } });
    skeletons.splice(prior < 0 ? skeletons.length : prior, prior < 0 ? 0 : 1, { fresh: true, name, use: maskText(fb.lost ? `${fb.use ? `${fb.use} — ` : ''}칸 안 개체(${lostNames(fb.lost)})가 든 표 — 뼈대로 넣는다(글은 fill)` : (fb.use || '표 꼴로 담지 못한 표 — 뼈대로 넣는다'), masks), example: n, from: fb.from, paragraphs: sk.report.paragraphs, tables: sk.report.tables, pictures: sk.report.pictures,
      texts: sk.texts.map((t) => maskText(t, masks)), stripped: sk.stripped.map((x) => (x.at ? `${maskText(x.label, masks)} @${x.at}` : maskText(x.label, masks))), ...(sk.lead ? { lead: sk.lead } : {}), slots: sk.slots, bytes: sk.bytes });
    fb.skeleton = name;
  }
  for (const k of skeletons) delete k.fresh;
  skeletons.forEach((k, i) => {
    k.file = `skeleton-${i + 1}.hwpx`;
    // [hwpx-cowork] 2026-12-20 뼈대도 압축한 HWPX 로 묶는다(뼈대마다 예시의 머리 글 통째 — 18번 시행지침 3MB × 뼈대 수가 묶음 푼 크기 32MB 를 채웠다). 한도는 묶음 안 자료 하나 = 압축한 크기
    k.bytes = service._engine(() => packHwpxSync(k.bytes));
    if (k.bytes.length > RESOURCE_MAX) throw Object.assign(new Error(`뼈대 「${k.name}」 가 압축해도 ${(k.bytes.length / 1048576).toFixed(1)}MB 로 skill 자료 하나의 한도 8MB 를 넘습니다 — 범위를 줄이세요`), { code: 'TOO_LARGE' });
  });
  for (const [lookName, look] of Object.entries(looks)) {
    const checked = TableLookSchema.safeParse(look);
    if (!checked.success) {
      const issue = checked.error.issues[0];
      throw Object.assign(new Error(`이 예시 표의 속성은 현재 표 꼴로 저장할 수 없습니다 — 표 ${quote(lookName)}(${tables.find((x) => x.name === lookName)?.from || '앞 판'}): ${issue?.path?.join('.') || ''} ${issue?.message || ''}`.trimEnd()), { code: 'TABLE_LOOK' });
    }
  }
  // [hwpx-cowork] 2026-12-20 예시 사본은 압축한 HWPX 로 묶고 한도(묶음 안 자료 하나 8MB — 묶음을 읽는 쪽 SKILL_ARCHIVE_LIMITS.entry 와 같다)는 그 크기로 본다.
  // 예전 무압축 사본은 그림을 다 빼도 190쪽 시행지침(18번)의 본문 XML 8.5MB 만으로 한도를 넘어 거절되고, 그 전에 그림을 자리 그림으로 바꾸고 뺐다(압축하면 1.4MB — 그림 그대로)
  let exampleBytes = Buffer.from(docBytesPackedSync(doc));
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 8MB 넘는 예시: 큰 그림(256KB 넘는 것)을 자리 그림으로 먼저 줄이고, 그래도 넘칠 때만 쓰지 않는 문단의 그림을 뺀다.
  // 예전에는 빼기가 먼저라 styles[].from·지침·매크로가 가리키지 않은 작은 그림(로고·틀 그림 — 문서 틀이 예시 그대로 옮기는 개체)까지 사라졌다
  if (exampleBytes.length > RESOURCE_MAX) {
    shrunk += service._engine(() => shrinkLargePictures(doc)); exampleBytes = Buffer.from(docBytesPackedSync(doc));
    if (exampleBytes.length > RESOURCE_MAX) {
      // 남길 문단 = 역할 스타일 정의·지침·매크로가 가리킨 문단 + 예시 1 에서 뗀 표 꼴·그림·뼈대 범위·영역 머리(그 범위를 예시 그대로 넣을 때 그림이 남게)
      const one = (x) => (Number(x?.example) || 1) === 1;
      const learnedRefs = [...tables.filter(one).map((t) => t.from), ...images.filter(one).map((im) => im.from), ...skeletons.filter(one).map((k) => (k.to ? `${k.from}..${k.to}` : k.from)), ...(op.frame?.regions || []).map((r) => r.from)];
      dropped = service._engine(() => dropPicturesOutside(doc, keepParagraphs(styles, [instructions, ...learnedRefs, ...updates.flatMap(m => [m.table, m.figure, m.from && (m.from + '..' + (m.to || m.from))])].filter(Boolean).join(' '))));
      exampleBytes = Buffer.from(docBytesPackedSync(doc));
    }
  }
  if (exampleBytes.length > RESOURCE_MAX) throw tooLargeExample('예시 문서', exampleBytes, doc);
  const extras = extraDocs.map(x => {
    let bytes = Buffer.from(docBytesPackedSync(x.doc));
    if (bytes.length > RESOURCE_MAX) { shrunk += service._engine(() => shrinkLargePictures(x.doc)); bytes = Buffer.from(docBytesPackedSync(x.doc)); }
    if (bytes.length > RESOURCE_MAX) throw tooLargeExample(`예시 ${x.n}(${x.label || '첨부'})`, bytes, x.doc);
    return { ...x, bytes };
  });
  // [hwpx-cowork] 2026-12-04 역할 스타일의 자동 글머리(예시 사본에 정의된 그 스타일의 문단 모양 heading) — SKILL.md 역할 줄에 '글에 쓰지 않는다'(시험 문서 실측 '- -')
  styles = styles.map(({ heading, ...s }) => { const h = service._engine(() => roleHeading(selectAgencyExample(doc, extras, s), s.name)); return h ? { ...s, heading: h } : s; });
  const paper = service._engine(() => paperOf(doc));
  const pageNums = service._engine(() => pageNumbersOf(doc));
  // [hwpx-cowork] 2026-12-30 쪽 번호 부호가 구역 첫머리가 아니라 뒤쪽 문단에 있으면(부록부터 쪽 번호가 나오는 예시) 어디부터인지 — SKILL.md 가 '구역 1 그대로'라고만 적었다(클라우드 실험)
  const pageNumberFrom = new Map(service._engine(() => pageNums.map((n) => { const sec = doc.sections[n.section]; const at = sec.xml.indexOf('<hp:pageNum'); const i = sec.bodyParas.findIndex((p) => p.start <= at && at < p.end); return [n.section, i > 0 ? sec.bodyParas[i].ref : null]; })));
  // [hwpx-cowork] 2026-12-03(사용자 지시 '장 끼워 넣기를 쓰지 않는다'): 구성 요소 범위(insert_document 꼴)는 적지 않는다 — 표 꼴·그림·역할 스타일 값
  // [hwpx-cowork] 2026-12-04 설명·가리기만 고친 구판의 위치 정보는 보존한다. 예시 문구는 재발행하지 않는다.
  const legacyParts = !rebuild && !op.tables ? (old.parts || []).flatMap(line => {
    const m = /^(- (?:예시\s*\d+\s*:?\s*)?s\d+\/p\d+\.\.s\d+\/p\d+\([^)]{1,120}\))/.exec(line);
    return m ? [maskText(m[1], masks)] : [];
  }) : [];
  const analyzed = macrosOnly ? [] : [{ n: 1, doc }, ...extras].map(x => ({   // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 저장 표시와 같은 macrosOnly
    n: x.n, ...service._engine(() => analyzeAgencyProfile(x.doc, {
      slotRefs: agencySlotParagraphRefs(x.doc, slotsForExample(slots, x.n)),
    })),
  }));
  // [hwpx-cowork] 2026-12-11 작성 관례가 쓰는 예시의 쪽 배치(사용자 지시 — 빈 문단을 채워 다음 글을 새 쪽으로 넘긴 자리는 빈 문단 수가 아니라 새 쪽 시작으로 배운다,
  // server/agency-pages.js) — 저장할 예시 바이트를 한 번 조판한다. 읽지 못하면 예전처럼 빈 문단 수로 세고 영수증에 알린다
  const usedExamples = new Set(writingSpecs.flatMap((role) => role.samples.map((s) => s.example ?? 1)));
  const layout = usedExamples.size ? await examplePages(service.cfg, [{ n: 1, bytes: exampleBytes }, ...extras.map((x) => ({ n: x.n, bytes: x.bytes }))].filter((x) => usedExamples.has(x.n))) : null;
  const writingRoles = service._engine(() => learnWritingRoles(doc, extras, writingSpecs, slots, (n) => layout?.of(n) ?? null));
  // [hwpx-cowork] 2026-12-06(사용자 지시 '서식학습에 문장학습만') 문장 본보기만 든 skill — 서식 자료 절(용지·스타일·op 안내)을 싣지 않는다(문서 서식은 그대로, 요청마다 드는 지침도 짧게)
  // [hwpx-cowork] 2026-12-10 안내 문구: 이어받는 앞 판 값도 같은 꼴로 거르고, SKILL.md 의 '## 양식의 작성 안내' 절은 manifest 값에서 서버가 적는다(지침 글에 같은 절이 있으면 걷는다 — skill_update 로 문구를 바꾸면 절도 함께 바뀐다)
  // [hwpx-cowork] 2026-12-13 문서 틀: 저장할 예시 사본(역할 스타일 표시·가리기·칸 자리까지 끝난 것)에서 0수준 영역·영역 안 수준·예시 답변 ops 를 만든다.
  let frame = null; let frameSpec = null; const frameNotes = [];
  if (op.op === 'skill_update' && !sameExample && old.frame && !requestedRegions) {
    frameNotes.push('학습 예시가 바뀌어 앞 판의 영역과 학습 메모를 옮기지 않고 새 예시에서 구조를 읽었다.');
  }
  if (!macrosOnly && (styles.length || skeletons.length || tables.length || slots.length || op.frame || (sameExample && old.frame))) {
    const given = op.frame?.regions;
    frameSpec = given ? given.map((r) => ({ from: r.from, name: maskText(r.name, masks), ...(r.note ? { note: maskText(r.note, masks) } : {}), ...(r.optional ? { optional: true } : {}), ...(r.varies ? { varies: true } : {}), ...(r.repeat ? { repeat: true } : {}) })) : null;
    const roleList = styles.filter((x) => (x.example || 1) === 1).map((x) => ({ name: x.name, blank: !!x.blank }));
    try { frame = service._engine(() => buildFrame(doc, { roles: roleList, regions: frameSpec, stamped: rolesApplied || null })); }
    catch (e) {
      if (requestedRegions || e?.code !== 'FRAME') throw e;
      frameSpec = null; frame = service._engine(() => buildFrame(doc, { roles: roleList, stamped: rolesApplied || null }));
      frameNotes.push('앞 판의 문서 틀 영역이 이 예시와 맞지 않아 서버가 영역을 다시 나눴다 — frame.regions 를 주면 그 영역으로 저장한다');
    }
    if (!frame.regions.length) frame = null;
    const basis = op.frame?.basis ?? (sameExample && (!inherited || frameSpec) ? basisArg.safeParse(old.frame?.basis).data : null);
    if (frame && basis) {
      const safe = Object.fromEntries(Object.entries(basis).filter(([, v]) => v).map(([key, value]) =>
        [key, key === 'kind' ? value : maskText(value, masks).replace(/\s+/gu, ' ')]));
      if (Object.keys(safe).length) frame.basis = safe;
    }
  }
  const guidePhrases = (op.guide_phrases || guidePhrasesArg.safeParse(old.guide_phrases).data || []).map((g) => maskText(g, masks)).filter(Boolean);
  if (guidePhrases.length || op.guide_phrases) instructions = instructions.replace(GUIDE_SECTION, '').trimEnd();
  const guideSec = guidePhrases.length ? `\n\n${GUIDE_HEAD}\n- 예시 양식에 글로 적힌 서식 지정이다 — 새 문서는 이 지정대로 꾸미고, 지정 글 자체는 본문 글이 아니다(서식 점검이 남은 안내 글로 알린다):\n${guidePhrases.slice(0, 20).map((g) => `  - 「${g}」`).join('\n')}` : '';
  const sentencesOnly = sentences.length > 0 && !styles.length && !skeletons.length && !tables.length && !images.length && !specs.length && !writingRoles.length && !slots.length && !extras.length && !legacyParts.length;
  const autoOf = (compact) => sentencesOnly
    ? [AUTO_HEAD, `- 이 skill 은 문체(톤앤매너)만 담는다 — 문서의 서식·용지·스타일은 바꾸지 않고, 글만 이 문체로 쓴다. 역할별 문장 본보기 ${sentences.length}개는 문서 설정에서 켜면 요청에 함께 간다.`, ...(prompts.length ? ['', '## 예시 요청(사람이 [예시 만들기]로 시험)', ...prompts.map((p) => `- ${p.label}: ${p.text}`)] : [])].join('\n')
    : autoSection(styles, exampleBytes, { paper, shrunk, pageNums, pageNumberFrom, extras, analyzed, writingRoles, slots, prompts, macros: specs, tables, images, skeletons, compact, frame, keptStyles, toc: tocLearn });
  const fullOf = (auto) => `${instructions}\n\n${auto}${guideSec}${legacyParts.length ? "\n- 예전 판의 구성 요소가 있습니다. /서식고치기에 tables·images를 주어 표 꼴과 그림 역할을 선택하세요." : ""}`;
  // [hwpx-cowork] 2026-12-11 한도 = 지침(instructions — 스키마가 100,000자 SKILL_LIMITS.agencyOwn) + 서버 서식 자료를 합친 SKILL.md 140,000자(SKILL_LIMITS.agencyInstructions). 넘으면 글 조각 목록을 줄여 다시 적고,
  // 그래도 넘으면 지침이 쓸 수 있는 자리를 알린다(예전 글은 '톤앤매너'를 줄이라고만 해서 서버 자료가 넘친 경우에도 지침 탓으로 읽혀 장별 내용 지도를 지우게 했다)
  const LIMIT = SKILL_LIMITS.agencyInstructions;
  let full = fullOf(autoOf(false));
  if ([...full].length > LIMIT) full = fullOf(autoOf(true));
  if ([...full].length > LIMIT) {
    const own = [...instructions].length; const data = [...full].length - own; const room = Math.max(0, LIMIT - data - 2);
    throw Object.assign(new Error(data + 2 >= LIMIT
      ? `SKILL.md 가 ${LIMIT}자를 넘습니다(지금 ${[...full].length}자) — 서버가 예시에서 적는 서식 자료만 ${data}자입니다(뼈대 ${skeletons.length}개·표 꼴 ${tables.length}개·역할 ${styles.length}개). skeletons·tables 를 덜 고르거나(자주 되풀이되는 꼴 하나씩) 예시 범위를 나눠 skill 을 둘로 만든다`
      : `SKILL.md 가 ${LIMIT}자를 넘습니다(지금 ${[...full].length}자 — instructions ${own}자 + 서버가 예시에서 적는 서식 자료 ${data}자). 서식 자료는 서버 몫이라 instructions 는 ${room}자까지 쓸 수 있다 — 예시 글을 옮겨 적은 문장부터 줄인다(장·참고·첨부마다 무엇을 쓰는지 적은 '## 문서 뼈대'는 다른 주제로 같은 구성을 쓸 때 필요하다)`), { code: 'TOO_LONG' });
  }
  const fields = { name: op.op === 'skill_save' ? (renamed?.name || op.name) : base.name, command: op.op === 'skill_save' ? (renamed ? renamed.command : (op.command || null)) : base.command, description: maskText(op.description ?? (freshSave ? '' : base?.description) ?? '', masks), instructions: full, mode: 'edit', tags: [...AGENCY_TAGS] };   // [hwpx-cowork] 2026-12-21 태그 '기관 서식'(사용자 지시 — 이름을 다시 '기관 서식'으로, 판정은 별칭 넷 그대로)   // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 새 자료의 skill_save 는 앞 판 설명을 옮기지 않는다
  const docStats = (d) => {
    let paragraphs = 0, tables = 0, pictures = 0;
    for (const sec of d.sections) {
      paragraphs += sec.bodyParas.length;
      tables += (sec.xml.match(/<hp:tbl\b/g) || []).length;
      pictures += (sec.xml.match(/<hp:pic\b/g) || []).length;
    }
    return { paragraphs, tables, pictures, sections: d.sections.length };
  };
  const manifest = { schema: legacyParts.length ? 1 : 2, kind: 'agency', styles, source, parts: legacyParts, skeletons: skeletons.map(({ bytes, ...k }) => k), tables, images: images.map(({ bytes, bin, ...im }) => im), paper, pageNumbers: pageNums, slots, masked, ...(shrunk ? { pictures_placeholder: shrunk } : {}), ...(keptStyles.length ? { keepStyles: keptStyles } : {}), ...(tocLearn ? { toc: (({ notes, fixable, ...t }) => t)(tocLearn) } : {}), ...(rolesApplied ? { rolesApplied: true } : {}), savedAt: new Date().toISOString(),
    examples: [{ n: 1, label: source?.label || '', stats: docStats(doc) }, ...extras.map(x => ({ n: x.n, label: x.label, stats: docStats(x.doc),
      ...(x.attachment ? { doc: x.sourceDoc, attachment: x.attachment } : {}) }))], prompts };
  if (analyzed.length) {
    manifest.analysis = { schema: 1, examples: analyzed, ...(analyzed.length > 1 ? { comparison: compareAgencyProfiles(analyzed) } : {}) };
  }
  if (writingRoles.length) manifest.writing_roles = writingRoles;
  if (sentences.length) manifest.sentences = sentences;
  if (guidePhrases.length) manifest.guide_phrases = guidePhrases;
  // [hwpx-cowork] 2026-12-11 레인 W 남은 틀 글 설정 — 주지 않으면 앞 판 값 그대로
  const leftover = op.leftover ?? leftoverArg.safeParse(old.leftover).data;
  if (frame) manifest.frame = { ...frameSummary(frame), spec: frameSpec };   // [hwpx-cowork] 2026-12-13 문서 틀 요약(ops 는 agency/frame.json) · spec = AI 가 정한 영역(고치기 때 이어 쓴다)
  if (calls.renamed.length) manifest.renamed = calls.renamed;   // [hwpx-cowork] 2026-12-22 다음 고치기가 바꾸기 전 이름으로 부르면 이 표로 찾는다(savedNames)
  if (leftover && (leftover.check === false || leftover.keep?.length)) manifest.leftover = { ...(leftover.check === false ? { check: false } : {}), ...(leftover.keep?.length ? { keep: leftover.keep.map((k) => maskText(k, masks)).filter(Boolean) } : {}) };
  const archive = await buildArchive(fields, full, exampleBytes, manifest, extras, macros, looks, images, skeletons, sentencesOnly ? null : frame);
  if (archive.length > ARCHIVE_MAX) throw Object.assign(new Error(`skill 묶음이 16MB 를 넘습니다(${Math.ceil(archive.length / 1048576)}MB — 예시 ${1 + extras.length}개·뼈대 ${skeletons.length}개·그림 ${images.length}개)`), { code: 'TOO_LARGE' });
  // [hwpx-cowork] 2026-12-04 발행 전에 읽기 쪽과 같은 파일 수·해제 용량 한도를 확인한다.
  const built = await openSkillArchive(archive, { bounded: true });
  const tooBig = built.resources.find(r => r.size > RESOURCE_MAX);
  if (tooBig) throw Object.assign(new Error(`skill 자료 하나가 8MB를 넘습니다 — ${quote(tooBig.path, 80)} ${Math.ceil(tooBig.size / 1048576)}MB`), { code: 'TOO_LARGE' });
  const out = { op: op.op, styles, ...(skeletons.length ? { skeletons: skeletons.map((k) => ({ name: k.name, paragraphs: k.paragraphs, tables: k.tables, pictures: k.pictures, ...(k.stripped.length ? { stripped: k.stripped } : {}) })) } : {}), ...(tables.length ? { tables: tables.map((t) => ({ name: t.name, kind: t.kind, summary: t.summary })) } : {}), ...(images.length ? { images: images.map((im) => ({ name: im.name, size_mm: [im.width_mm, im.height_mm], ...(im.align ? { align: im.align } : {}) })) } : {}), example_bytes: exampleBytes.length, archive_bytes: archive.length, ...(extras.length ? { examples: 1 + extras.length } : {}), ...(prompts.length ? { prompts: prompts.length } : {}), ...(slim.bmp ? { pictures_bmp_to_png: slim.bmp } : {}), ...(slim.scaled ? { pictures_scaled: slim.scaled } : {}), ...(dropped ? { pictures_dropped: dropped } : {}), ...(shrunk ? { pictures_placeholder: shrunk } : {}), ...(slotCount ? { slots: slotCount } : {}), ...(masked && (masked.texts || masked.meta) ? { masked } : {}), ...(marked ? { styled_paragraphs: marked } : {}) };
  if (tidied.length) (out.notes ||= []).push(`이름에 쓰지 못하는 기호를 바꿔 저장했다: ${someOf(tidied.map(([a, b]) => `${quote(a)} → ${quote(b)}`), 8)}${textRenamed ? ' — 지침 글의 같은 이름도 바꿨다' : ''}. 부를 때는 바꾼 이름으로 쓴다`);   // [hwpx-cowork] 2026-12-22 tidySkillNames
  if (manyRefs.length) (out.notes ||= []).push(`writing_roles 의 예시 문단은 예시마다 ${WRITING_AT_MAX}개까지 센다 — ${someOf(manyRefs, 8)} 가운데 처음부터 끝까지 고르게 고른 ${WRITING_AT_MAX}개로 셌다`);
  if (dateAsText.length) (out.notes ||= []).push(`날짜 자리 ${someOf(dateAsText, 8)}는 날짜 하나만 든 문단이 아니어서 글 자리로 등록했다(날짜 표기는 배우지 않음 — 채울 때 문단 글째 준다). 날짜만 따로 채우려면 날짜만 든 문단·누름틀을 at 으로 준다`);
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 같은 이름 skill_save 의 새 자료: 앞 판에서 옮기지 않은 것을 알린다(막지 않는다 — 고칠 수 있는 알림 수 fixable_notes 에도 세지 않는다)
  if (leftBehind.length) (out.notes ||= []).push(`같은 이름의 앞 판(판 ${base.version})과 학습 자료가 달라 앞 판의 ${leftBehind.join('·')}은 새 판에 옮기지 않았다${previous.length ? ' — 매크로 단추는 이어 쌓았다' : ''}. 앞 판은 판 기록에 남는다. 이 자료에서도 쓸 항목은 이번 호출의 그 칸(examples·prompts·sentences·tables·images·skeletons·guide_phrases·leftover·description)으로 준다`);
  // [hwpx-cowork] 2026-12-13 문서 틀 — 영역 수·예시 답변 op 수와, 서버가 영역을 골랐는지
  if (frame && !sentencesOnly) {
    out.frame = { ...(frame.basis ? { basis: frame.basis } : {}), regions: frame.regions.length, ops: frame.regions.reduce((n, r) => n + r.ops.length, 0), names: frame.regions.map((r) => `${r.n} ${r.name}`), ...(frameSpec ? {} : { auto: true }) };
    const fn = [...frameNotes, ...(frame.notes || []), ...(frameSpec ? [] : [`문서 틀의 0수준 영역 ${frame.regions.length}개는 서버가 나눴다(구역 시작·맨 위 제목 꼴·되풀이하는 머리 개체) — 영역을 합치거나 나누고 이름·optional·varies·note 를 정하려면 frame:{regions:[{from, name, …}]} 를 준다`])];
    if (fn.length) (out.notes ||= []).push(...fn);
  }
  // [hwpx-cowork] 2026-12-10 표 꼴로 담지 못한 표 · 2026-12-12 칸 안 개체가 있는 표(무엇이 어느 칸에 — lookLostObjects)
  if (lookFallbacks.length) (out.notes ||= []).push(...lookFallbacks.map((fb) => (fb.lost
    ? `표 「${fb.name}」(${fb.from})은 칸 안에 개체가 있다(${lostNames(fb.lost)} — 칸 ${someOf(fb.lost.cells.map((c) => c.at), 6)}) — 표 꼴은 칸 안 개체를 담지 못해 XML 뼈대 「${fb.skeleton}」로 저장했다(그 개체까지 예시 그대로) — {op:'skeleton', after, name:'${fb.skeleton}', fill}로 넣고 줄 수는 edits 로 맞춘다`
    : `표 「${fb.name}」(${fb.from})은 표 꼴로 담지 못하는 속성이 있어 XML 뼈대 「${fb.skeleton}」로 저장했다 — {op:'skeleton', after, name:'${fb.skeleton}'}로 넣는다`)));
  if (writingRoles.length) out.writing_roles = writingRoles;
  // [hwpx-cowork] 2026-12-11 레인 W(실험 8 점검 A2): 예시 문단이 역할 스타일이 아닌 작성 관례 역할 — 쓰는 AI 가 고를 스타일이 없어 그 역할을 한 번도 쓰지 않았다
  const loose = rolesWithoutStyle(writingRoles, styles);
  // [hwpx-cowork] 2026-12-12 고칠 수 있는 알림 수(스타일 없는 역할 1 + 놓임 꼴 갈림 알림 수) — 이 수가 있으면 같은 호출의 done 을 시도마다 한 번 미룬다(server/mcp2/service.js)
  let fixable = loose.length && (op.writing_roles || op.styles) ? 1 : 0;   // 앞 판 역할 그대로인 호출(다른 것만 고친 skill_update)은 세지 않는다
  if (loose.length) (out.notes ||= []).push(`writing_roles ${loose.slice(0, 8).map((x) => `「${x.name}」${x.style ? `(예시 스타일 「${x.style}」)` : ''}`).join(' · ')}${loose.length > 8 ? ` 외 ${loose.length - 8}개` : ''}의 예시 문단은 이 skill 의 역할 스타일이 아니다 — 쓸 때 고를 스타일이 없다. styles 에 그 문단을 from 으로 한 스타일을 더하면(이름은 역할과 같게) 그 스타일로 쓴다`);
  // 놓임 꼴 갈림(위 shapeNotesOf — 예시를 다시 읽은 호출은 역할 스타일을 입히기 전에 센 것)
  if (op.writing_roles || op.styles) {
    const shapeNotes = preShapeNotes ?? shapeNotesOf(extras);
    if (shapeNotes.length) (out.notes ||= []).push(...shapeNotes);
    fixable += shapeNotes.length;
  }
  // [hwpx-cowork] 2026-12-14 같은 꼴 역할(사용자 지시 — 꼴이 같아도 역할은 따로 스타일, 차례는 스타일로 모은다): 서버가 근거로 정한 문단은 알리고(맞는지 보라고),
  // 정하지 못한 문단은 고칠 수 있는 알림 — 그 문단은 예시 답변에서 예시 문단 그대로 옮겨진다(역할 스타일이 없다)
  // [hwpx-cowork] 2026-12-14 peers 목록은 400문단까지 — 넘친 문단은 적지 않은 문단처럼 서버가 가른다(알림)
  // [hwpx-cowork] 2026-12-19 L10 L3 — 줄 나눔 '글자' 인데 예시 저장 줄은 어절에서 끊긴 역할(사실 한 줄 — fixable 로 세지 않는다: done 을 미루지 않는다)
  { const line = charBreakNote(roleCharBreak); if (line) (out.notes ||= []).push(line); }
  const peersCut = (styles || []).filter((s) => s?.peersCut);
  if (peersCut.length) (out.notes ||= []).push(`peers 는 역할마다 400문단까지 받는다 — ${peersCut.map((s) => `「${s.name}」 ${s.peersCut}개`).join(' · ')}는 적지 않은 문단처럼 서버가 글머리·영역 머리·글의 생김으로 갈랐다`);
  if (roleDecided.length) {
    const by = new Map(); for (const x of roleDecided) { if (!by.has(x.role)) by.set(x.role, []); by.get(x.role).push(`${x.example ? `예시 ${x.example} ` : ''}${x.ref}`); }
    (out.notes ||= []).push(`같은 꼴(글꼴·크기·문단 모양)을 여러 역할이 쓴다 — 적지 않은 예시 문단 ${roleDecided.length}개의 역할은 서버가 글머리·영역 머리(frame.regions)·글의 생김(짧은 제목 꼴/문장)으로 정했다: ${[...by].map(([n, refs]) => `「${n}」 ${someOf(refs, 6)}`).join(' · ')} — 다르면 그 역할의 styles[].peers 에 문단 주소를 적는다(예: peers:['s0/p6','s0/p11..s0/p12'] — 적은 문단이 먼저다)`);
  }
  if (roleAmbiguous.length) {
    (out.notes ||= []).push(`같은 꼴(글꼴·크기·문단 모양)을 여러 역할이 써서 역할을 정하지 못한 예시 문단 ${roleAmbiguous.length}개: ${someOf(roleAmbiguous.map((x) => `${x.example ? `예시 ${x.example} ` : ''}${x.ref}(${x.roles.map((n) => `「${n}」`).join('·')}${x.why === 'listed' ? ' 둘 다 peers 에 적음' : x.why === 'excluded' ? ' 첫 글뿐·peers 로 다 적은 역할이라 넓히지 않음' : ''})`), 8)} — 그 문단이 든 역할의 styles[].peers 에 주소를 적는다(예: {name, from, peers:['s0/p6','s0/p11..s0/p12']}). 역할을 정하지 못한 문단은 예시 답변에서 예시 문단을 통째로 옮기는 op 가 된다(역할 스타일 없음 — 차례가 그 문단을 모으지 못한다)`);
    // [hwpx-cowork] 2026-12-14 평가 뒤 고침(B10) — 넓히지 않는 역할만 맞아 비워 둔 문단('excluded' — 예전에는 그 역할 스타일이 잘못 입혀졌다)은 알림만:
    // 이 고침으로 새로 done 을 미루는 길이 생기지 않게 고칠 수 있는 알림 수에는 예전부터 있던 갈래만 센다
    if (roleAmbiguous.some((x) => x.why !== 'excluded')) fixable += 1;
  }
  // [hwpx-cowork] 2026-12-14 예시에 입힌 역할 스타일(사용자 지시 — 예시를 스타일로 적용해 저장) · 스타일과 꼴이 다른 역할 문단(그 꼴을 남김 — 나눌지는 학습한 AI 가 정한다)
  // 작성자가 같은 스타일로 묶은 문단을 그 역할로 적은 것(engine/agency/style-from.js markByExampleStyle) — 맞는지 보라고 알린다
  if (roleWidened.length) (out.notes ||= []).push(`예시의 스타일로 역할을 넓혔다(그 스타일 문단에 적힌 역할 가운데 하나가 대부분): ${roleWidened.slice(0, 8).map((w) => `예시 스타일 「${w.style}」 ${w.refs.length}문단 → 「${w.role}」(${someOf(w.refs.map((r) => `${w.example ? `예시 ${w.example} ` : ''}${r}`), 3)})`).join(' · ')}${roleWidened.length > 8 ? ` 외 ${roleWidened.length - 8}개` : ''} — 다른 역할이면 그 문단을 그 역할의 peers 에 적는다`);
  if (roleApplied) {
    (out.notes ||= []).push(`예시 문단 ${roleApplied.applied}개에 역할 스타일을 입혔다(모양이 바뀐 문단 ${roleApplied.changed}개 — 문단 일부의 굵게·밑줄·색은 조각의 글자 모양으로 남겼다)${prunedStyles ? ` · 예시에서 쓰이지 않는 스타일 ${prunedStyles}개는 묶음에서 뺐다` : ''}${keptStyles.length ? ` · 옮겨 둔 스타일(keep_styles) ${keptStyles.map((k) => `「${k.name}」`).join('·')}` : ''}`);
    // 본문 문단만 고칠 수 있는 알림 — 표 칸·글상자 안 문단(칸마다 정렬이 다른 표 등)은 표·상자째 옮겨지므로 수만 알린다
    const nestedRef = (r) => /\/n\d/.test(r);
    const keptBody = roleApplied.kept.map((k) => ({ ...k, refs: k.refs.filter((r) => !nestedRef(r)) })).filter((k) => k.refs.length);
    const keptNested = roleApplied.kept.reduce((n, k) => n + k.refs.filter(nestedRef).length, 0);
    if (keptBody.length) {
      (out.notes ||= []).push(`스타일과 꼴이 다른 역할 문단은 그 꼴을 남겼다: ${keptBody.slice(0, 8).map((k) => `「${k.name}」 ${k.refs.length}문단(${k.what.join('·')} — ${someOf(k.refs.map((r) => `${k.example ? `예시 ${k.example} ` : ''}${r}`), 4)})`).join(' · ')}${keptBody.length > 8 ? ` 외 ${keptBody.length - 8}역할` : ''} — 그 꼴에 뜻이 있으면(양식 안 번호 항목 등) 그 문단을 peers 로 묶은 다른 역할(styles)로 나눈다. 같은 역할이 맞으면 그대로 둔다(그 역할로 쓰는 글은 스타일의 꼴이 된다)${keptNested ? ` · 표 칸·글상자 안 ${keptNested}문단도 꼴(정렬 등)이 달라 남겼다` : ''}`);
      fixable += 1;
    } else if (keptNested) (out.notes ||= []).push(`표 칸·글상자 안 역할 문단 ${keptNested}개는 꼴(정렬 등)이 스타일과 달라 그 꼴을 남겼다 — 표·상자째 옮겨진다`);
    // 역할 스타일이 없는 본문 글 문단(예시의 원래 스타일마다) — 그 문단은 예시 답변에서 예시 문단을 통째로 옮기는 op 가 되고 쓰는 문서에서 스타일로 모이지 않는다.
    // 같은 역할이면 그 역할의 peers 에, 다른 꼴이면 새 역할로(사용자 지시: 예시가 스타일을 쓰지 않는 구간은 스타일로 바꾼다)
    const loose = roleApplied.roleless || [];
    const looseN = loose.reduce((n, x) => n + x.refs.length, 0);
    if (looseN) {
      (out.notes ||= []).push(`역할 스타일이 없는 본문 글 문단 ${looseN}개: ${loose.slice(0, 6).map((x) => `예시 스타일 「${x.style}」 ${x.refs.length}문단(${someOf(x.refs.map((r) => `${x.example ? `예시 ${x.example} ` : ''}${r}`), 4)})`).join(' · ')}${loose.length > 6 ? ` 외 ${loose.length - 6}스타일` : ''} — 이 문단도 역할로 둔다: 같은 역할이면 그 역할의 styles[].peers 에 주소·범위('s0/p20..s0/p31')를 더하고, 다른 꼴·뜻이면 역할을 더한다(표 칸·글상자 안 문단은 표·상자째 옮겨지므로 세지 않았다)`);
      fixable += 1;
    }
  }
  // [hwpx-cowork] 2026-12-21 예시 차례 학습 — 수준·항목 스타일과 알림(고칠 수 있는 알림 수에는 세지 않는다: 새 done 미루기를 만들지 않게)
  if (rebuild && tocMiss && !tocLearn) (out.notes ||= []).push(tocMiss);
  if (rebuild && tocLearn) {
    out.toc = { rows: tocLearn.rows, matched: tocLearn.matched, levels: tocLearn.levels.map((L) => ({ level: L.level, entry: L.entry, collect: L.collect })) };
    if (tocLearn.auto?.length) (out.notes ||= []).push(`예시 차례의 수준이 스타일만으로 갈리지 않아(여러 수준이 한 스타일 + 직접 서식) 수준마다 차례 스타일 ${tocLearn.auto.map((n) => `「${n}」`).join('·')}을 더해 항목에 입혔다 — 차례를 만들 때 수준마다 이 스타일을 입힌다(SKILL.md '차례' 줄의 toc op)`);
    if (tocLearn.notes?.length) (out.notes ||= []).push(...tocLearn.notes);
  }
  if (fixable) out.fixable_notes = fixable;
  if (layout?.missing.length) (out.notes ||= []).push(...layout.missing.map((m) => `예시 ${m.n} 의 쪽 배치를 읽지 못했다(${m.why}) — 작성 관례의 앞뒤 빈 문단을 쪽 경계와 견주지 않고 셌다(빈 문단을 채워 새 쪽으로 넘긴 자리도 빈 문단 수로 남는다). 다시 저장하면 다시 잰다`));
  if (sentences.length) out.sentences = sentences.map(s => ({ role: s.role, lines: s.lines.length }));
  // [hwpx-cowork] 2026-12-04 매크로 단추 = 뼈대마다 하나 + 꼴 단추 + 예전 매크로(server/agency-macros.js deriveMacros — 화면·실행 경로가 같은 차례를 쓴다)
  const buttons = (await deriveMacros(archive, { archive: built, needArchive: false })).buttons;
  if (buttons.length) out.macros = buttons;
  if (macrosOnly) out.macros_only = true;   // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — macrosOnly 는 위에서 한 번 정했다
  if (renamed && (renamed.name !== op.name || (op.command && renamed.command !== normCommand(op.command)))) (out.notes ||= []).push(`내 skill 에 같은 이름·/명령이 있어 새 skill 을 「${renamed.name}」${renamed.command ? `(/${renamed.command})` : ''} 로 만든다 — skill_save 는 늘 새 skill 이다(기존 skill 의 판은 사용자가 지시에 그 skill 을 적었을 때 skill_update 로만 올린다)`);
  if (dryRun) return { ...out, dry_run: true, skill: { name: fields.name, command: fields.command } };
  // 화면 요약(server/chat.js skillView — 예시 수·예시 요청·칸 자리)
  // [hwpx-cowork] 2026-12-15 새 skill 에는 만든 요청을 적는다(origin) — 같은 요청 안에서만 skill_save 다시 내기·skill_update 가 그 skill 의 판을 올린다(skillToChange)
  const origin = !base && rid != null ? { doc: String(docId), rid, name: op.name } : null;
  const saved = chat.putSkillVersion(owner, fields, { archive, sid: base?.id || null, newOnly: !base, expectedVersion: base?.version ?? 0, macros: buttons, extra: { macroSet: MACRO_SET, macrosOnly, ...(origin ? { origin } : {}) }, agency: { examples: 1 + extras.length, prompts, slots: slots.map((x) => x.name), skeletons: skeletons.length, tables: tables.length, images: images.length, ...(sentences.length ? { sentences } : {}) } });
  out.skill = { id: saved.id, name: saved.name, command: saved.command, version: saved.version, ...(saved.previous ? { previous: saved.previous } : {}), owner: maskText(owner.name, masks) };
  // [hwpx-cowork] 2026-12-19 L6 엔진 평가(server/agency-eval-service.js afterSave): 저장한 묶음을 서버가 뒤에서 평가한다 — 기다리지 않고 막지 않는다(판단 자료 — 12-14).
  // 같은 묶음(sha)의 결과가 있으면 다시 돌리지 않는다(cached). 평가 대기열 오류는 저장과 무관
  try {
    const ev = await service.agencyEval?.afterSave?.({ id: saved.id, version: saved.version, archive, macrosOnly, by: owner.name, name: saved.name });
    if (ev) out.evaluation = { ...ev, ...(ev.status === 'queued' ? { note: EVAL_RECEIPT_NOTE } : {}) };
  } catch { /* 평가는 저장과 무관 */ }
  // [hwpx-cowork] 2026-12-30 이 문서에 지정된 skill 의 새 판이면 새 묶음을 바로 붙인다 — 지정은 새 판인데 첨부(표 꼴·뼈대를 읽는 곳)는 앞 판이라 skill_assign 을 다시 내야 했다(클라우드 실험)
  try {
    if (base && chat.docAgencySkill?.(docId, user)?.skill?.id === saved.id) { const aid = await chat.attachAgencySkill?.(docId, user, saved.id); if (aid) out.attachment_id = aid; }
  } catch { /* 첨부 한도 등 — 저장은 끝났다 */ }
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
