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
export const learnPptxSchema = z.object({
  op: z.enum(['skill_save', 'skill_update']), name: z.string().trim().min(1).max(40).optional(),
  skill: z.string().trim().min(1).max(100).optional(), instructions: z.string().trim().max(18000).optional(),
  command: z.string().max(20).optional(), description: z.string().max(300).optional(),
  source: source.optional(), examples: z.array(source).max(7).optional(), macros: z.array(macro).max(80).optional(),
  macros_only: z.boolean().optional(), remove_macros: z.array(label).max(80).optional(), mask: z.array(label).max(100).optional(),
  expected_version: z.number().int().nonnegative().optional(),
}).strict();
const manifestSchema = z.object({
  format: z.literal('pptx'), version: z.literal(1), macrosOnly: z.boolean(),
  examples: z.array(z.object({ label, slides: z.number().int().nonnegative(), layouts: z.array(z.string().max(255)).max(1000),
    macroSource: z.literal(true).optional(),
    themes: z.array(z.object({ name: z.string().max(100), titleFont: z.string().max(100), bodyFont: z.string().max(100), accents: z.array(z.string().regex(/^#[\dA-F]{6}$/i)).max(6) })).max(1000).optional(),
    masked: z.number().int().nonnegative() })).min(1).max(8),
  macros: z.array(macro.omit({ source: true }).extend({ example, slide: z.string().regex(/^s_[\w-]{1,100}$/), tableLook: z.literal(true).optional() })).max(80),
});
export const pptxResource = n => `pptx/example-${n}.pptx`;
export const pptxManifestPath = 'pptx/manifest.json';
export const pptxButtons = m => m.macros.map(k => ({ name: k.name, kind: k.elements ? 'pptx_elements' : 'pptx_slide', ...(k.tableLook ? { tableLook: true } : {}) }));
export const pptxAgencyInfo = m => ({ format: 'pptx', examples: m.examples.length, prompts: [
  { label: '발표자료 만들기', text: '이 기관 서식의 테마와 레이아웃을 적용하고 새 발표자료를 구성해 줘.' },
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

// [hwpx-cowork 2026-12-04] 실제 Codex 실측(artifacts/pptx-agency-20261204/verify): 매크로만 넣고 예시 글을 그대로 둔 채 끝내던 것 —
// 매크로로 넣은 장은 반영 전 제안이라 다음 edit 에서는 보이지 않는다. 같은 ops 안에서 이어 채우면 같은 사본에 차례로 적용된다(office-store _applyPackageOps).
// [hwpx-cowork 2026-12-05] 복사 도형(#2·#3)·다중 중첩 묶음(children 안 children)·표 안 글까지 모두 fill 로 직접 채운다.
export const PPTX_FILL_RULE = '새 발표자료는 edit 한 번의 ops 에 차례로 모은다: applyTemplate → agency_macro 마다 새 내용을 fill 로 함께 준다 — {op:"agency_macro", name, target:{slide:N}, fill:[{el:"e_…", text:"새 글(줄바꿈 \\n)"}, {el:"e_…(표)", cells:[{row:0,col:0,text:"…"}]}, {el:"e_…", delete:true}]}(delete = 쓰지 않을 예시 요소 — 가린 ○○○ 연락처·불필요한 그림/상자 등). el 은 read(view="agency") 의 macro_contents 에 있는 예시 요소 ID 다(복사 도형의 e_…#2·#3 과 여러 겹 묶음 children 속 요소도 그 el 그대로 fill 에 주면 서버가 원본 서식을 유지해 직접 채운다 — setText 로 따로 고치지 않는다). 매크로는 두 가지다 — kind:"slide"(장 전체)는 target 장 바로 다음에 새 장으로 들어가고(target:{slide:0} 이면 새 장은 1, 그다음은 target:{slide:1}), kind:"elements"(요소)는 새 장을 만들지 않고 target 장 위에 요소만 놓는다 — 요소 매크로로 새 장을 꾸밀 때는 같은 ops 에서 먼저 addSlideWithLayout {target:{slide:N}, layout:<그 매크로의 macro_contents.layout>}(N 장 바로 다음, 예시와 같은 레이아웃 — applyTemplate 뒤에 쓴다)로 장을 만들고 그 새 장(N+1)을 target 으로 준다(addBlankSlide 는 앞 장 레이아웃을 따라 표지 바탕에 본문 글이 놓일 수 있다). 매크로로 넣은 장은 반영 전 제안이라 다음 edit 에서는 보이지 않는다. 예시의 글·수치·기관명이 하나도 남지 않게 macro_contents 의 모든 글 요소(중첩 묶음 children·표 칸 포함)를 빠짐없이 fill 로 바꾸거나 delete 한다(영수증에 미채움 경고가 있으면 빠진 요소다). 새 덱의 빈 첫 장(slide 0)은 표지 매크로의 target 으로 쓰되(applyTemplate 에 slides:[{slide:0, layout:<표지 매크로의 macro_contents.layout>}]), 슬라이드 매크로(kind:"slide")로 표지를 새 장(slide 1)에 넣었다면 빈 첫 장이 남지 않게 반드시 ops 맨 끝에 deleteSlide {target:{slide:0}} 를 둔다(덱의 마지막 한 장은 지울 수 없다).';
export const pptxSkillGuide = [
  'PPT 기관 서식 학습은 원본을 고치지 않고 맡은 편집 요청에서 edit의 skill_save 또는 skill_update 하나로 저장한다. 저장하기 전에 read(view="slides"|"layouts", attachment?)로 예시의 실제 슬라이드·글·요소 ID를 읽고 다시 쓸 장·요소를 고른다.',
  'skill_save {name, instructions, command?, source?, examples?, macros?, macros_only?, mask?}. source는 현재 PPT("document", 기본) 또는 PPTX 첨부 aid다. examples는 추가 PPTX 첨부 aid 목록이다. 예시에서 반복되는 제목·색·배치·서체와 용도를 instructions에 쓴다. mask 에는 예시에 실제로 보이는 글자를 그대로 준다("작성자"·"날짜" 같은 분류 이름이 아니다 — 예시에 없는 글자를 주면 저장하지 않는다). 전화·메일·주민번호는 서버가 스스로 가리지만 사람 이름은 못 알아보므로, 표지·끝 장·머리말 등에 보이는 발표자·작성자·담당자·연구원 이름은 빠짐없이 mask 에 넣는다(예: "선임연구원 홍길동" 이면 "홍길동").',
  'macros:[{name, slide:"s_1", elements:["e_2","e_3"], example?:1}]. elements를 빼면 슬라이드 전체, 주면 해당 요소만 편집 가능한 개체로 저장한다. source:"document"|첨부 aid를 매크로에 주면 그 예시를 추가해 배운다. macros_only:true로 독립 매크로 묶음을 만들 수 있다.',
  'skill_update {skill:스킬 id 또는 이름, instructions?, macros?, remove_macros?, source?, expected_version?}. 같은 이름의 매크로는 교체하고 나머지는 유지한다. source는 대표 예시를 갱신하며 이전 매크로는 배우던 예시를 유지한다.',
  '이미 배운 서식은 read(view="agency", attachment?:스킬 첨부 aid)로 예시와 매크로를 확인한다. edit {ops:[{op:"applyTemplate",attachment:스킬 첨부 aid,example?:1}]}로 테마·마스터·레이아웃을 적용한다. {op:"agency_macro",attachment:스킬 첨부 aid,name, target:{slide:"s_1"}}로 요소는 그 장에, 슬라이드는 그 장 다음에 넣는다. 문서 지정 스킬은 attachment 생략 가능.',
  PPTX_FILL_RULE,
  '표 하나에서 배운 매크로(tableLook)는 target.el에 기존 표 ID를 주면 그 표의 글과 행·열을 유지하면서 셀 배경·선·안여백과 표 스타일을 입힌다.',
].join('\n');
export const pptxBuiltin = (k) => {
  const hints = {
    'b:agency-learn': '예시 PPTX의 기관 서식을 학습하여',
    'b:agency-relearn': '지정한 PPT 기관 서식의 변경을 skill_update로',
    'b:agency-macro': '선택한 슬라이드·요소를 재사용할 매크로로',
  };
  return Object.hasOwn(hints, k.id) ? { ...k, instructions: hints[k.id] + ' 저장한다.\n' + pptxSkillGuide } : k;
};
