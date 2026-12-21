// [hwpx-cowork 2026-12-18] Word(DOCX) 기관 서식 skill 묶음 꼴 — PPT(pptx-skill-format.js)와 같은 생각(사용자 지시 2026-12-18 'Word 도 HWPX 처럼, 기관 서식도 동일하게').
// 묶음 = SKILL.md + docx/manifest.json + docx/example-N.docx(학습 사본 — 메모·개인 부품 빼고, 가린 글, 역할 스타일 입힘)
import { createHash } from 'node:crypto';
import { z } from 'zod';
import JSZip from 'jszip';
import { openSkillArchive, readBounded } from './skill-archive.js';

const docxSkillCache = new Map();
const DOCX_CACHE_MAX = 16;
const docxSha = bytes => createHash('sha256').update(bytes).digest('hex');

const label = z.string().trim().min(1).max(80);
const block = z.union([z.number().int().nonnegative(), z.string().trim().regex(/^\[?\s*(?:b|블록\s*)?\d{1,6}\s*\]?$/i)]);
const range = z.union([block, z.string().trim().regex(/^.{1,20}\.\..{1,20}$/)]);
const example = z.number().int().min(1).max(8);
const source = z.union([z.literal('document'), z.string().regex(/^a\d+$/)]);
const macro = z.object({ name: label, from: block, to: block.optional(), example: example.optional(), source: source.optional() }).strict();
const role = z.object({ name: label, from: block, peers: z.array(range).max(400).optional() }).strict();
const frameRegion = z.object({ from: block, to: block.optional(), name: label, note: z.string().trim().max(300).optional(),
  optional: z.boolean().optional(), varies: z.boolean().optional(), repeat: z.boolean().optional() }).strict();
const frameSchema = z.object({ regions: z.array(frameRegion).min(1).max(60),
  basis: z.object({ kind: z.enum(['form', 'example', 'mixed']), observed: z.string().max(500).optional(), suggested: z.string().max(500).optional() }).strict().optional() }).strict();
export const learnDocxSchema = z.object({
  op: z.enum(['skill_save', 'skill_update']), name: z.string().trim().min(1).max(40).optional(),
  skill: z.string().trim().min(1).max(100).optional(), instructions: z.string().trim().max(18000).optional(),
  command: z.string().max(20).optional(), description: z.string().max(300).optional(),
  source: source.optional(), examples: z.array(source).max(7).optional(), macros: z.array(macro).max(80).optional(),
  macros_only: z.boolean().optional(), remove_macros: z.array(label).max(80).optional(), mask: z.array(label).max(100).optional(),
  styles: z.array(role).max(60).optional(),
  expected_version: z.number().int().nonnegative().optional(), frame: frameSchema.optional(),
}).strict();
const bref = z.string().regex(/^b\d{1,6}$/);
const manifestSchema = z.object({
  format: z.literal('docx'), version: z.literal(1), macrosOnly: z.boolean(),
  examples: z.array(z.object({ label, blocks: z.number().int().nonnegative(), macroSource: z.literal(true).optional(),
    page: z.object({ width_mm: z.number(), height_mm: z.number(), orient: z.string().max(20).optional(), margin_mm: z.record(z.string(), z.number()).optional() }).nullable().optional(),
    masked: z.number().int().nonnegative() })).min(1).max(8),
  roles: z.array(z.object({ name: label, styleId: z.string().max(100), from: bref, count: z.number().int().nonnegative() })).max(60).default([]),
  macros: z.array(z.object({ name: label, example, from: bref, to: bref })).max(80),
  frame: frameSchema.optional(),
});
export const docxResource = n => `docx/example-${n}.docx`;
export const docxManifestPath = 'docx/manifest.json';
export const docxButtons = m => m.macros.map(k => ({ name: k.name, kind: 'docx_range' }));
export const docxAgencyInfo = m => ({ format: 'docx', examples: m.examples.length, prompts: [
  { label: '문서 만들기', text: '이 기관 서식의 스타일과 문서 틀로 새 문서를 구성해 줘.' },   // [hwpx-cowork] 2026-12-21 이름을 다시 '기관 서식'(사용자 지시 — 12-20 전 글)
] });
export function parseDocxManifest(value) {
  const m = manifestSchema.parse(value);
  if (m.macros.some(k => k.example > m.examples.length) || new Set(m.macros.map(k => k.name)).size !== m.macros.length)
    throw new Error('Word 매크로 이름 또는 예시 번호가 올바르지 않습니다.');
  return m;
}
async function checkExample(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const files = Object.values(zip.files).filter(f => !f.dir);
  if (!zip.file('word/document.xml') || !zip.file('[Content_Types].xml') || files.length > 5000)
    throw new Error('예시로 사용할 수 있는 DOCX 파일이 필요합니다.');
  let size = 0;
  for (const f of files) {
    size += f._data.uncompressedSize;
    if (size > 128 * 1048576 || f.unsafeOriginalName !== f.name || /(^\/|\\|:)/.test(f.name)) throw new Error('Word 서식 예시의 크기 또는 내부 경로를 확인하세요.');
  }
  for (const f of files) await readBounded(f);
}
export async function readDocxSkill(bytes, { optional = false, verifyExamples = false } = {}) {
  const sha = docxSha(bytes);
  let entry = docxSkillCache.get(sha);
  if (entry) { docxSkillCache.delete(sha); docxSkillCache.set(sha, entry); }
  if (!entry) {
    const zip = await openSkillArchive(bytes, { bounded: true });
    if (!zip.resources.some(r => r.path === docxManifestPath)) {
      if (optional) return null;
      throw new Error('Word 기관 서식 스킬이 필요합니다.');
    }
    const manifest = parseDocxManifest(JSON.parse((await zip.read(docxManifestPath)).text));
    for (const [i] of manifest.examples.entries()) if (!zip.resources.some(r => r.path === docxResource(i + 1))) throw new Error('Word 서식 예시 파일이 없습니다.');
    entry = { sha, zip, manifest, examples: new Map() };
    docxSkillCache.set(sha, entry);
    if (docxSkillCache.size > DOCX_CACHE_MAX) docxSkillCache.delete(docxSkillCache.keys().next().value);
  }
  const { manifest } = entry;
  const example = async n => {
    if (!Number.isInteger(n) || !manifest.examples[n - 1]) throw new Error('Word 서식에 해당 예시가 없습니다.');
    if (!entry.examples.has(n)) {
      const data = (await entry.zip.read(docxResource(n))).bytes;
      await checkExample(data);
      entry.examples.set(n, data);
    }
    return entry.examples.get(n);
  };
  if (verifyExamples) for (const i of manifest.examples.keys()) await example(i + 1);
  return { sha, manifest, example };
}

export const DOCX_FILL_FORMS = 'fill 항목 = HWPX 와 같은 꼴: 글 바꾸기 {find, with, occurrence?}(넣는 범위의 글을 차례대로 — occurrence 를 빼면 첫 곳만, 남은 곳 수는 영수증 fill_notes · op:"replace_all" 이면 모두) · replace {at:"b12", with}(그 예시 블록 글 전체, with 의 줄바꿈 \\n 은 같은 모양의 문단 — 원문과 같은 바꾸기는 그대로 두고 fill_notes 로 알린다) · replace {at, find, with, occurrence?}(그 블록 안 일부 — 글자 모양 그대로) · 표 칸 replace {at, row, col, with}(row·col 은 0부터, col 은 표 격자 열) · delete {at}(쓰지 않을 예시 블록 — 목록·\'b3..b9\' 도) · insert {after:"b12", text|paragraphs, style?}(그 블록 뒤 새 문단 — style 을 빼면 그 블록 꼴) · format {at, style}(역할 스타일). at 은 예시 블록 번호(read(view="frame"|"agency") 가 보인 b12 — 대상 문서 번호가 아니다).';
const DOCX_SCENES = {
  learn: [
    '- 예시(이 Word 문서 또는 DOCX 첨부)에서 스타일·용지·머리말과 문서 구성(영역)·역할 스타일·되풀이하는 범위를 배워 skill 로 저장한다. 원본은 그대로 두고 edit 의 skill_save 하나로 끝낸다. 글꼴·크기·간격 값은 서버가 예시에서 읽는다.',
    '- 사용자가 지정한 문서·첨부가 예시다. 찾아 달라고 하면 대상 기관과 문서 종류에 맞는 공식 DOCX 양식을 웹에서 찾아 save_result_file {url} 로 받은 첨부를 쓴다(출처를 알리고 skill_draft 의 attachment 와 skill_save.source 에 같은 aid). 구하지 못하면 확인한 범위와 필요한 자료를 알려 준다 — 그때 지금 열린 문서를 대신 학습하지 않는다.',
    '- 두 걸음: ① read(view="skill_draft"[, attachment=DOCX 첨부 aid]) — 서버가 예시에서 어림한 영역(앞부분·차례·장)·역할 스타일 후보·영역 매크로·지침 초안이 든 skill_save 인자. ② 그 인자를 고쳐 edit 의 skill_save 하나로 낸다. 초안에 없는 관찰은 read(view="blocks"|"full", attachment?) 로 필요한 만큼만 본다.',
    '- 역할 스타일 styles:[{name, from:"b12", peers?}]: 같은 역할의 문단(제목·장 제목·본문·글머리·주석 …)을 이름 붙은 스타일로 만든다 — from 은 그 역할의 대표 문단 블록, peers 는 같은 역할의 다른 문단(블록 번호·\'b3..b9\'). 서버가 그 문단 꼴로 스타일을 만들어 예시에 입히고(굵게·밑줄 같은 부분 강조는 글자 모양으로 남긴다), peers 를 적지 않은 같은 꼴 문단에도 넓힌다(다른 역할과 꼴이 같으면 넓히지 않고 알린다).',
    '- 문서 틀 frame:{regions:[{from:"b0", name, note?, optional?, varies?, repeat?}]}: from 은 대표 예시에서 그 영역의 첫 블록이고 다음 영역의 from 앞까지가 그 영역이다(처음부터 차례대로). name 은 그 영역이 문서에서 맡는 자리(표지·차례·개요·장·붙임 … — 이 예시만의 주제 낱말은 뺀다), note 는 관찰한 배치와 활용 예 한두 문장. 생략 가능한 영역은 optional, 주제에 따라 수·이름이 바뀌면 varies, 되풀이하면 repeat. 저장하면 서버가 영역마다 예시 답변(그대로 내면 그 영역이 다시 지어지는 insert_document)을 만든다.',
    '- macros:[{name, from, to?}]: 다른 자리·다른 수로 다시 쓸 블록 범위(장 머리·표·붙임 양식)에 이름을 붙인다. 예시 답변이 영역을 통째로 옮기므로 모든 범위를 매크로로 둘 필요는 없다.',
    '- instructions(SKILL.md 본문 = 쓰는 법): 문체·끝맺음, 제목·본문 글의 길이와 수준(글머리), 숫자·날짜 꼴, 영역마다 주제가 바뀌어도 남는 것과 바뀌는 것(고정 문구·기관명). 예시 글(내용·이름·숫자)은 옮겨 적지 않는다. mask 에는 예시에 보이는 사람 이름을 그대로 준다(전화·메일 꼴은 서버가 가린다 — "작성자" 같은 분류 이름이 아니다).',
    '- /서식학습은 새 skill 을 만든다: skill_save 는 늘 새 skill 이다(내 skill 에 같은 이름이 있으면 서버가 「이름 (2)」로 만든다). 사용자가 기존 skill 을 고치거나 새 판으로 올려 달라고 했으면 저장하기 전에 ask 로 묻는다 — options 는 [\'기존 서식 「<그 skill 이름>」의 새 판으로 올림\', \'새 서식으로 따로 만듦\'] 그대로(서버는 사용자가 첫 보기를 고른 답만 판 올림으로 받는다) — 첫 보기를 고르면 skill_update {skill:<그 skill>}, 아니면 skill_save.',
    '- 저장 영수증을 읽는다: skill(id·판), file(이 요청의 .skill 결과 파일 aid), roles(만든 역할 스타일과 입힌 문단 수), notes. 잘못 배운 곳이 있으면 skill_update 로 이번에 저장한 skill 의 그 항목만 고친다. 끝나면 done 에 무엇을 배웠는지 한두 문장.',
  ],
  write: [
    '- 순서: 이 문서에 그 기관 서식이 지정되어 있지 않으면 edit 의 {op:"skill_assign", skill} 로 지정 → read(view="frame") 의 예시 답변(applyTemplate → 영역마다 insert_document — fill 은 예시 글 그대로의 replace)에서 시작해 fill 의 with 를 새 내용으로 바꾼다. 영역의 구성·차례·분량은 지시와 내용에 맞게 고른다(영역을 빼거나 되풀이하고, from~to 를 좁혀 일부만 넣는다). 빈 새 문서면 서버가 빈 문단을 걷고 넣는다.',
    '- ' + DOCX_FILL_FORMS,
    '- 새 문단을 따로 넣을 때는 insert {after, text|paragraphs, style:"역할 이름"} — 역할 스타일은 문서에 없으면 지정한 기관 서식에서 들인다.',
    '- 미리 보기: edit 에 dry_run:true 면 dry_run_id 를 준다 — read(view="check"|"blocks", id=dry_run_id) 로 반영한 사본을 보고, 고칠 op 만 edit({dry_run_id, patch:[{op:번호, set|merge|remove} | {add, after_op?}]}) 로 고쳐 저장한다(ops 전체를 다시 내지 않아도 된다).',
    '- 점검은 판단 자료다(read(view="check") = GenOffice 점검 + 남은 예시 글). 서식 글로 남길 예시 문구는 그대로 둔다. done 에 미채움 예시 글이 있으면 서버가 이 시도에서 한 번 미루고, 같은 done 을 finish 의 summary 로 다시 주면 끝난다.',
    '- 범위 하나만 넣을 때는 agency_macro {name, after?, fill}(read(view="agency") 의 macros — after 를 빼면 문서 끝, fill 꼴은 위와 같다).',
    '- 넣는 범위 안 예시의 구역 나누기(그 구역의 용지·머리말·단)는 그대로 들어오고, 앞 문서 글의 구역은 서버가 그 앞에서 닫는다. insert_document {new_section:true} = 넣은 글을 새 쪽에서 시작한다.',
  ],
  convert: [
    '- 이미 쓴 문서를 기관 서식으로 바꾼다: skill_assign → applyTemplate(예시의 스타일·용지·머리말 — 같은 이름에 값이 다른 문서 스타일은 「이름_이전」으로 남고 예시 것이 들어온다) → format {at, style:"역할 이름"} 로 문단마다 역할 스타일을 입힌다. 구성까지 예시처럼 바꾸라는 지시면 read(view="frame") 의 영역을 insert_document 로 넣고 옛 글을 fill 로 옮긴 뒤 옛 블록을 delete_paragraphs 로 지운다(한 edit 의 ops 차례대로 — 블록 번호는 모두 이 edit 를 내기 전 문서 번호다). 옛 글은 그대로 옮기고, 새 서식에 맞게 다듬을지는 지시를 따른다.',
    '- ' + DOCX_FILL_FORMS,
  ],
  macro: [
    '- 매크로 = 다시 쓸 예시 블록 범위. skill_update {skill, macros:[{name, from, to?, source?}], remove_macros?} — 같은 이름은 바꾸고 나머지는 둔다. macros_only:true 면 독립 매크로 묶음 skill. 사용자가 그 skill 을 지시에 적었을 때 판을 올린다(아니면 새 skill 로 skill_save).',
  ],
};
export const DOCX_SCENE_IDS = Object.keys(DOCX_SCENES);
export const docxSceneGuide = (scene) => (DOCX_SCENES[scene] || []).join('\n');
export const docxSkillGuide = [
  ...DOCX_SCENES.learn,
  'skill_save {name, instructions, command?, source?, examples?, styles?, macros?, macros_only?, mask?, frame?}. source는 현재 Word 문서("document", 기본) 또는 DOCX 첨부 aid다. examples는 추가 DOCX 첨부 aid 목록이다. macros:[{name, from:"b3", to?:"b9", example?:1}] — source:"document"|첨부 aid를 매크로에 주면 그 예시를 추가해 배운다.',
  'skill_update {skill:스킬 id 또는 이름, instructions?, styles?, macros?, remove_macros?, source?, frame?, expected_version?}. 같은 이름의 매크로는 교체하고 나머지는 유지한다. source 는 대표 예시를 갈아 끼운다(그때 frame·styles 를 다시 준다).',
  ...DOCX_SCENES.write,
  ...DOCX_SCENES.convert,
  ...DOCX_SCENES.macro,
  '이미 배운 서식은 read(view="agency", attachment?:스킬 첨부 aid)로 예시·역할 스타일·매크로를 확인한다. 문서 지정 스킬은 attachment 생략 가능.',
].join('\n');
export const docxBuiltin = (k) => {
  const scene = { 'b:agency-learn': 'learn', 'b:agency-relearn': 'macro', 'b:agency-macro': 'macro' }[k.id];
  if (!scene) return k;
  const head = {
    'b:agency-learn': '- 예시 DOCX의 기관 서식을 학습하여 새 skill 로 저장한다.',
    'b:agency-relearn': '- 지정한 Word 기관 서식에서 사람이 말한 곳만 고친 새 판을 skill_update 로 저장한다(처음부터 다시 배우지 않는다 — 고칠 skill 은 지시의 「이름」 또는 이 문서에 붙은 .skill 첨부). 영역을 고치면 유지할 영역을 포함한 frame.regions 를 준다.',
    'b:agency-macro': '- 선택한 블록 범위를 다시 쓸 매크로로 저장한다.',
  }[k.id];
  return { ...k, instructions: [head, docxSceneGuide(scene)].join('\n') };
};
