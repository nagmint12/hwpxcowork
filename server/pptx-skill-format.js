import { createHash } from 'node:crypto';
import { z } from 'zod';
import JSZip from 'jszip';
import { openSkillArchive, readBounded } from './skill-archive.js';

// [hwpx-cowork] 2026-12-05 검증된 PPTX .skill 아카이브(sha256) 단위 LRU 캐시 — read(view='agency')·다중 agency_macro 의 반복 ZIP/checkExample 제거
const pptxSkillCache = new Map();
const PPTX_CACHE_MAX = 16;
const pptxSha = bytes => createHash('sha256').update(bytes).digest('hex');

const label = z.string().trim().min(1).max(80);
const slide = z.union([z.number().int().nonnegative(), z.string().regex(/^s_[\w-]{1,100}$/)]);
const elements = z.array(z.string().regex(/^e_[\w-]{1,40}$/)).min(1).max(50);
const example = z.number().int().min(1).max(8);
const source = z.union([z.literal('document'), z.string().regex(/^a\d+$/)]);
const macro = z.object({ name: label, slide, elements: elements.optional(), example: example.optional(), source: source.optional() }).strict();
// [hwpx-cowork 2026-12-15] 문서 틀(HWPX skill_save {frame} 과 같은 꼴) — 대표 예시(예시 1)의 영역 시작 슬라이드·이름·뜻만 AI 가 준다(범위·예시 답변은 서버)
const slideId = z.string().regex(/^s_[\w-]{1,100}$/);
const frameRegion = z.object({ from: slideId, to: slideId.optional(), name: label, note: z.string().trim().max(300).optional(),
  optional: z.boolean().optional(), varies: z.boolean().optional(), repeat: z.boolean().optional() }).strict();
const frameSchema = z.object({ regions: z.array(frameRegion).min(1).max(60),
  basis: z.object({ kind: z.enum(['form', 'example', 'mixed']), observed: z.string().max(500).optional(), suggested: z.string().max(500).optional() }).strict().optional() }).strict();
export const learnPptxSchema = z.object({
  op: z.enum(['skill_save', 'skill_update']), name: z.string().trim().min(1).max(40).optional(),
  skill: z.string().trim().min(1).max(100).optional(), instructions: z.string().trim().max(18000).optional(),
  command: z.string().max(20).optional(), description: z.string().max(300).optional(),
  source: source.optional(), examples: z.array(source).max(7).optional(), macros: z.array(macro).max(80).optional(),
  macros_only: z.boolean().optional(), remove_macros: z.array(label).max(80).optional(), mask: z.array(label).max(100).optional(),
  expected_version: z.number().int().nonnegative().optional(), frame: frameSchema.optional(),
}).strict();
const manifestSchema = z.object({
  format: z.literal('pptx'), version: z.literal(1), macrosOnly: z.boolean(),
  examples: z.array(z.object({ label, slides: z.number().int().nonnegative(), layouts: z.array(z.string().max(255)).max(1000),
    macroSource: z.literal(true).optional(),
    themes: z.array(z.object({ name: z.string().max(100), titleFont: z.string().max(100), bodyFont: z.string().max(100), accents: z.array(z.string().regex(/^#[\dA-F]{6}$/i)).max(6) })).max(1000).optional(),
    masked: z.number().int().nonnegative() })).min(1).max(8),
  macros: z.array(macro.omit({ source: true }).extend({ example, slide: z.string().regex(/^s_[\w-]{1,100}$/), tableLook: z.literal(true).optional() })).max(80),
  frame: frameSchema.optional(),
});
export const pptxResource = n => `pptx/example-${n}.pptx`;
export const pptxManifestPath = 'pptx/manifest.json';
export const pptxButtons = m => m.macros.map(k => ({ name: k.name, kind: k.elements ? 'pptx_elements' : 'pptx_slide', ...(k.tableLook ? { tableLook: true } : {}) }));
export const pptxAgencyInfo = m => ({ format: 'pptx', examples: m.examples.length, prompts: [
  { label: '발표자료 만들기', text: '이 기관 서식의 테마와 레이아웃을 적용하고 새 발표자료를 구성해 줘.' },   // [hwpx-cowork] 2026-12-21 이름을 다시 '기관 서식'(사용자 지시 — 12-20 전 글)
] });
export function parsePptxManifest(value) {
  const m = manifestSchema.parse(value);
  if (m.macros.some(k => k.example > m.examples.length || (k.tableLook && k.elements?.length !== 1)) || new Set(m.macros.map(k => k.name)).size !== m.macros.length)
    throw new Error('PPT 매크로 이름 또는 예시 번호가 올바르지 않습니다.');
  return m;
}
async function checkExample(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const files = Object.values(zip.files).filter(f => !f.dir);
  if (!zip.file('ppt/presentation.xml') || !zip.file('[Content_Types].xml') || files.length > 5000)
    throw new Error('예시로 사용할 수 있는 PPTX 파일이 필요합니다.');
  let size = 0;
  for (const f of files) {
    size += f._data.uncompressedSize;
    if (size > 128 * 1048576 || f.unsafeOriginalName !== f.name || /(^\/|\\|:)/.test(f.name)) throw new Error('PPT 서식 예시의 크기 또는 내부 경로를 확인하세요.');
  }
  for (const f of files) await readBounded(f);
}
export async function readPptxSkill(bytes, { optional = false, verifyExamples = false } = {}) {
  const sha = pptxSha(bytes);
  let entry = pptxSkillCache.get(sha);
  if (entry) {
    pptxSkillCache.delete(sha); pptxSkillCache.set(sha, entry);
  }
  if (!entry) {
    const zip = await openSkillArchive(bytes, { bounded: true });
    if (!zip.resources.some(r => r.path === pptxManifestPath)) {
      if (optional) return null;
      throw new Error('PPT 기관 서식 스킬이 필요합니다.');
    }
    const manifest = parsePptxManifest(JSON.parse((await zip.read(pptxManifestPath)).text));
    for (const [i] of manifest.examples.entries()) {
      if (!zip.resources.some(r => r.path === pptxResource(i + 1))) throw new Error('PPT 서식 예시 파일이 없습니다.');
    }
    entry = { sha, zip, manifest, examples: new Map() };
    pptxSkillCache.set(sha, entry);
    if (pptxSkillCache.size > PPTX_CACHE_MAX) pptxSkillCache.delete(pptxSkillCache.keys().next().value);
  }
  const { manifest } = entry;
  const example = async n => {
    if (!Number.isInteger(n) || !manifest.examples[n - 1]) throw new Error('PPT 서식에 해당 예시가 없습니다.');
    if (!entry.examples.has(n)) {
      const data = (await entry.zip.read(pptxResource(n))).bytes;
      await checkExample(data);
      entry.examples.set(n, data);
    }
    return entry.examples.get(n);
  };
  if (verifyExamples) for (const i of manifest.examples.keys()) await example(i + 1);
  return { sha, manifest, example };
}

// [hwpx-cowork 2026-12-04] 실제 Codex 실측: 매크로만 넣고 예시 글을 그대로 둔 채 끝내던 것 —
// 매크로로 넣은 장은 반영 전 제안이라 다음 edit 에서는 보이지 않는다. 같은 ops 안에서 이어 채우면 같은 사본에 차례로 적용된다(office-store _applyPackageOps).
// [hwpx-cowork 2026-12-05] 복사 도형(#2·#3)·다중 중첩 묶음(children 안 children)·표 안 글까지 모두 fill 로 직접 채운다.
export const PPTX_FILL_RULE = '새 발표자료 전체는 문서 틀의 예시 답변(read(view="frame") — 영역마다 insert_document)이 먼저이고, agency_macro 는 장·요소 하나를 더 넣거나 문서 틀에 맞는 영역이 없을 때 쓴다. 매크로로 넣을 때는 edit 한 번의 ops 에 차례로 모은다: applyTemplate → agency_macro 마다 새 내용을 fill 로 함께 준다 — {op:"agency_macro", name, target:{slide:N}, fill:[{el:"e_…", text:"새 글(줄바꿈 \\n)"}, {el:"e_…(표)", cells:[{row:0,col:0,text:"…"}]}, {el:"e_…", delete:true}]}(delete = 쓰지 않을 예시 요소 — 가린 ○○○ 연락처·불필요한 그림/상자 등). el 은 read(view="agency") 의 macro_contents 에 있는 예시 요소 ID 다(복사 도형의 e_…#2·#3 과 여러 겹 묶음 children 속 요소도 그 el 그대로 fill 에 주면 서버가 원본 서식을 유지해 직접 채운다 — setText 로 따로 고치지 않는다). 매크로는 두 가지다 — kind:"slide"(장 전체)는 target 장 바로 다음에 새 장으로 들어가고(target:{slide:0} 이면 새 장은 1, 그다음은 target:{slide:1}), kind:"elements"(요소)는 새 장을 만들지 않고 target 장 위에 요소만 놓는다 — 요소 매크로로 새 장을 꾸밀 때는 같은 ops 에서 먼저 addSlideWithLayout {target:{slide:N}, layout:<그 매크로의 macro_contents.layout>}(N 장 바로 다음, 예시와 같은 레이아웃 — applyTemplate 뒤에 쓴다)로 장을 만들고 그 새 장(N+1)을 target 으로 준다(addBlankSlide 는 앞 장 레이아웃을 따라 표지 바탕에 본문 글이 놓일 수 있다). 매크로로 넣은 장은 반영 전 제안이라 다음 edit 에서는 보이지 않는다. 예시의 글·수치·기관명이 하나도 남지 않게 macro_contents 의 모든 글 요소(중첩 묶음 children·표 칸 포함)를 빠짐없이 fill 로 바꾸거나 delete 한다(영수증에 미채움 경고가 있으면 빠진 요소다). 새 덱의 빈 첫 장(slide 0)은 표지 매크로의 target 으로 쓰되(applyTemplate 에 slides:[{slide:0, layout:<표지 매크로의 macro_contents.layout>}]), 슬라이드 매크로(kind:"slide")로 표지를 새 장(slide 1)에 넣었다면 빈 첫 장이 남지 않게 반드시 ops 맨 끝에 deleteSlide {target:{slide:0}} 를 둔다(덱의 마지막 한 장은 지울 수 없다).';
// [hwpx-cowork 2026-12-15 사용자 지시 'PPT 기관 서식도 HWPX 와 같게'] 장면별 안내(HWPX read(view='guide', id='skill:learn|write|convert|macro') 와 같은 뜻 — server/agency-skill.js 조각)
export const PPTX_FILL_FORMS = 'fill 항목 = HWPX 와 같은 꼴: 글 바꾸기 {find, with, occurrence?}(넣는 범위의 글을 차례대로 — occurrence 를 빼면 첫 곳만, 남은 곳 수는 영수증 fill_notes) · edit 의 op 하나 — replace {at:"s_n/e_m", with}(그 요소 글 전체, with 의 줄바꿈 \\n 은 같은 모양의 문단 — 원문과 같은 바꾸기는 그대로 두고 fill_notes 로 알린다) · replace {at, find, with, occurrence?}(그 요소 안 일부 — 글자 모양 그대로) · 표 칸 replace {at, row, col, with} · deleteElement {at}(쓰지 않을 예시 요소) · delete_field {at, field?}(필드 지우기 — 쪽 번호·날짜 필드(a:fld)는 글을 바꿔도 남고, 새 글에 그 글이 없으면 글 끝에 둔다) · GenOffice slides op(target:{slide:"s_n", el:"e_m"} = 예시 주소 — 서버가 넣은 자리로 바꾼다). at 은 예시 주소(s_n 은 예시 슬라이드, e_m 은 read(view="agency") macro_contents·read(view="frame") 의 요소)이고 여러 장을 넣을 때는 슬라이드까지 적는다. 예전 꼴 {el, text|paragraphs|cells|delete} 도 받는다.';
const PPTX_SCENES = {
  learn: [
    '- 예시(이 PPT 또는 PPTX 첨부)에서 테마·마스터·레이아웃과 슬라이드 구성(영역)·되풀이하는 장·요소를 배워 skill 로 저장한다. 원본은 그대로 두고 edit 의 skill_save 하나로 끝낸다. 크기·색·글꼴 값은 서버가 예시에서 읽는다.',
    '- 사용자가 지정한 문서·첨부가 예시다. 찾아 달라고 하면 대상 기관과 문서 종류에 맞는 공식 PPTX(발표 양식·템플릿)를 웹에서 찾아 save_result_file {url} 로 받은 첨부를 쓴다(출처를 알리고 skill_draft 의 attachment 와 skill_save.source 에 같은 aid). 구하지 못하면 확인한 범위와 필요한 자료를 알려 준다 — 그때 지금 열린 문서를 대신 학습하지 않는다.',
    '- 두 걸음: ① read(view="skill_draft"[, attachment=PPTX 첨부 aid]) — 서버가 예시에서 어림한 영역(표지·차례·간지·본문·끝 장)·영역 첫 장 매크로·지침 초안이 든 skill_save 인자. ② 그 인자를 고쳐 edit 의 skill_save 하나로 낸다. 초안에 없는 관찰은 read(view="slides"|"layouts"|"full", attachment?) 로 필요한 만큼만 본다.',
    '- 문서 틀 frame:{regions:[{from:"s_n", name, note?, optional?, varies?, repeat?}]}: from 은 대표 예시에서 그 영역의 첫 슬라이드 id 이고 다음 영역의 from 앞까지가 그 영역이다(처음부터 차례대로). name 은 그 영역이 발표자료에서 맡는 자리(표지·차례·간지·본문·요약·끝 장 … — 이 예시만의 주제 낱말은 뺀다), note 는 관찰한 배치와 활용 예 한두 문장. 생략 가능한 영역은 optional, 주제에 따라 수·이름이 바뀌면 varies, 되풀이하면 repeat. 저장하면 서버가 영역마다 예시 답변(그대로 내면 그 영역이 다시 지어지는 insert_document)을 만든다.',
    '- macros:[{name, slide, elements?}]: 다른 자리·다른 수로 다시 쓸 장·요소(영역 첫 장·간지·자주 쓰는 표·도식 상자)에 이름을 붙인다. 예시 답변이 영역을 통째로 옮기므로 모든 장을 매크로로 둘 필요는 없다.',
    '- instructions(SKILL.md 본문 = 쓰는 법): 문체·끝맺음, 제목·본문 글의 길이와 수준(글머리), 숫자·날짜 꼴, 영역마다 주제가 바뀌어도 남는 것과 바뀌는 것(고정 문구·기관명·로고 자리). 예시 글(내용·이름·숫자)은 옮겨 적지 않는다 — 영역 차례와 넣는 op 는 서버가 문서 틀과 예시 답변으로 싣는다. mask 에는 예시에 보이는 사람 이름을 그대로 준다(전화·메일 꼴은 서버가 가린다 — "작성자" 같은 분류 이름이 아니다).',
    '- /서식학습은 새 skill 을 만든다: skill_save 는 늘 새 skill 이다(내 skill 에 같은 이름이 있으면 서버가 「이름 (2)」로 만든다). 사용자가 기존 skill 을 고치거나 새 판으로 올려 달라고 했으면 저장하기 전에 ask 로 묻는다 — options 는 [\'기존 서식 「<그 skill 이름>」의 새 판으로 올림\', \'새 서식으로 따로 만듦\'] 그대로(서버는 사용자가 첫 보기를 고른 답만 판 올림으로 받는다) — 첫 보기를 고르면 skill_update {skill:<그 skill>}, 아니면 skill_save.',
    '- 저장 영수증을 읽는다: skill(id·판), file(이 요청의 .skill 결과 파일 aid), notes. 잘못 배운 곳이 있으면 skill_update 로 이번에 저장한 skill(영수증 skill.id)의 그 항목만 고친다(영역 차례는 read(view="frame", attachment=<영수증 file.aid>)). 끝나면 done 에 무엇을 배웠는지 한두 문장.',
  ],
  write: [
    '- 순서: 이 문서에 그 기관 서식이 지정되어 있지 않으면 edit 의 {op:"skill_assign", skill} 로 지정 → read(view="frame") 의 예시 답변(applyTemplate → 영역마다 insert_document — fill 은 예시 글 그대로의 replace)에서 시작해 fill 의 with 를 새 내용으로 바꾼다. 영역의 구성·차례·장 수는 지시와 내용에 맞게 고른다(영역을 빼거나 되풀이하고, from~to 를 좁혀 몇 장만 넣는다). 빈 새 덱이면 맨 끝 deleteSlide {target:{slide:0}} 로 빈 첫 장을 지운다.',
    '- ' + PPTX_FILL_FORMS,
    '- 미리 보기: edit 에 dry_run:true 면 dry_run_id 를 준다 — read(view="check"|"slides", id=dry_run_id) 로 반영한 사본을 보고(check = GenOffice 점검 + 남은 예시 글), 고칠 op 만 edit({dry_run_id, patch:[{op:번호, set|merge|remove} | {add, after_op?}]}) 로 고쳐 저장한다(ops 전체를 다시 내지 않아도 된다). 저장 뒤 미채움 예시 글이 남았으면 영수증의 dry_run_id 에 patch 를 주면 그 제안을 거두고 고친 ops 로 다시 낸다.',
    '- 점검은 판단 자료다(read(view="check")). 서식 글로 남길 예시 문구는 그대로 둔다. done 에 미채움 예시 글이 있으면 서버가 이 시도에서 한 번 미루고, 같은 done 을 finish 의 summary 로 다시 주면 끝난다.',
    '- 장·요소 하나만 넣을 때는 agency_macro {name, target:{slide:N, place?}, fill}(read(view="agency") 의 macro_contents — fill 꼴은 위와 같다). place 를 빼면 슬라이드 매크로는 N번째 장 다음 새 장에, 요소 매크로는 N번째 장에 · auto = 슬라이드 매크로는 N번째 장이 비었으면 그 장을 바꾸고 아니면 그 다음 장에 · after = 다음 새 장에(요소 매크로도 예시 장의 레이아웃으로 새 장) · replace = 슬라이드 매크로가 N번째 장을 바꾼다 · current = 요소 매크로를 N번째 장에.',
  ],
  convert: [
    '- 이미 쓴 발표자료를 기관 서식으로 바꾼다: skill_assign → applyTemplate(slides:[{slide, layout}] 로 장마다 예시 레이아웃을 고른다 — read(view="guide", id="applyTemplate"))로 테마·마스터·레이아웃을 입힌다. 장 구성까지 예시처럼 바꾸라는 지시면 read(view="frame") 의 영역을 insert_document 로 넣고 옛 장의 글을 fill 로 옮긴 뒤 옛 장을 deleteSlide 로 지운다(한 edit 의 ops 차례대로). 옛 글은 그대로 옮기고, 새 서식에 맞게 다듬을지는 지시를 따른다.',
    '- ' + PPTX_FILL_FORMS,
  ],
  macro: [
    '- 매크로 = 다시 쓸 장(slide 전체) 또는 요소(elements). skill_update {skill, macros:[{name, slide, elements?, source?}], remove_macros?} — 같은 이름은 바꾸고 나머지는 둔다. macros_only:true 면 독립 매크로 묶음 skill. 사용자가 그 skill 을 지시에 적었을 때 판을 올린다(아니면 새 skill 로 skill_save).',
    '- 표 하나에서 배운 매크로(tableLook)는 target.el 에 기존 표 ID 를 주면 그 표의 글과 행·열을 유지하면서 셀 배경·선·안여백과 표 스타일을 입힌다.',
  ],
};
export const PPTX_SCENE_IDS = Object.keys(PPTX_SCENES);
export const pptxSceneGuide = (scene) => (PPTX_SCENES[scene] || []).join('\n');

// [hwpx-cowork 2026-12-04] 실제 Codex 실측: 매크로만 넣고 예시 글을 그대로 둔 채 끝내던 것 —
// 매크로로 넣은 장은 반영 전 제안이라 다음 edit 에서는 보이지 않는다. 같은 ops 안에서 이어 채우면 같은 사본에 차례로 적용된다(office-store _applyPackageOps).
// [hwpx-cowork 2026-12-05] 복사 도형(#2·#3)·다중 중첩 묶음(children 안 children)·표 안 글까지 모두 fill 로 직접 채운다.
export const pptxSkillGuide = [
  '- 새 발표자료를 만드는 차례: ① read(view="frame") 의 예시 답변(applyTemplate → 영역마다 insert_document)을 먼저 쓴다 ② agency_macro 는 그 뒤에 장·요소 하나를 더 넣을 때 쓴다.',   // [hwpx-cowork] 2026-12-30 두 길만 적혀 있어 무엇이 먼저인지 몰랐다
  ...PPTX_SCENES.learn,
  'skill_save {name, instructions, command?, source?, examples?, macros?, macros_only?, mask?, frame?}. source는 현재 PPT("document", 기본) 또는 PPTX 첨부 aid다. examples는 추가 PPTX 첨부 aid 목록이다. macros:[{name, slide:"s_1", elements:["e_2","e_3"], example?:1}] — elements를 빼면 슬라이드 전체, 주면 해당 요소만. source:"document"|첨부 aid를 매크로에 주면 그 예시를 추가해 배운다.',
  'skill_update {skill:스킬 id 또는 이름, instructions?, macros?, remove_macros?, source?, frame?, expected_version?}. 같은 이름의 매크로는 교체하고 나머지는 유지한다. source는 대표 예시를 갱신하며(그때 frame 을 다시 준다) 이전 매크로는 배우던 예시를 유지한다.',
  ...PPTX_SCENES.write,
  ...PPTX_SCENES.convert,
  ...PPTX_SCENES.macro,
  '이미 배운 서식은 read(view="agency", attachment?:스킬 첨부 aid)로 예시와 매크로를 확인한다. 문서 지정 스킬은 attachment 생략 가능.',
  PPTX_FILL_RULE,
].join('\n');
export const pptxBuiltin = (k) => {
  const scene = { 'b:agency-learn': 'learn', 'b:agency-relearn': 'macro', 'b:agency-macro': 'macro' }[k.id];
  if (!scene) return k;
  const head = {
    'b:agency-learn': '- 예시 PPTX의 기관 서식을 학습하여 새 skill 로 저장한다.',
    'b:agency-relearn': '- 지정한 PPT 기관 서식에서 사람이 말한 곳만 고친 새 판을 skill_update 로 저장한다(처음부터 다시 배우지 않는다 — 고칠 skill 은 지시의 「이름」 또는 이 문서에 붙은 .skill 첨부). 영역을 고치면 유지할 영역을 포함한 frame.regions 를 준다.',
    'b:agency-macro': '- 선택한 슬라이드·요소를 다시 쓸 매크로로 저장한다.',
  }[k.id];
  return { ...k, instructions: [head, pptxSceneGuide(scene)].join('\n') };
};
