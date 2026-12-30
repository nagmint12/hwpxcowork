// [hwpx-cowork] 2026-12-04 직접 낸 꼴과 첨부에서 읽은 꼴을 같은 계약으로 검사한다.
import { z } from 'zod';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { GradientSchema } from './table-schema.js';
import { CharFormatSchema, ParagraphFormatSchema } from './format-schema.js';
import { openSkillArchive } from './skill-archive.js';
import { validateImage } from './image-integrity.js';
import { fontSpaceHabits } from '../engine/formatting.js';

const invalid = (message) => Object.assign(new Error(message), { code: 'SKILL_RESOURCE' });
// [hwpx-cowork] 2026-12-13 wmf·emf 도 — 예시 문서가 그대로 담은 메타파일 그림을 skill 묶음에 그대로 싣는다(실험 agency5 e5-cx-2, server/image-integrity.js validateImage metafile)
export const imageFileName = (file) => typeof file === 'string' && /^[^/\\:\x00-\x1f]+\.(png|jpe?g|gif|bmp|wmf|emf)$/i.test(file) && !file.startsWith('.');
// [hwpx-cowork] 2026-12-04 MCP 미리보기와 실제 반영 모두 같은 이름 하나가 지정한 파일만 연다.
export function namedSkeleton(skeletons, name) {
  const matches = skeletons.filter(k => k?.name === name);
  if (!matches.length) throw invalid(`선택한 skill 에 그 이름의 뼈대가 없습니다 — 있는 뼈대: ${skeletons.map(k => k?.name).filter(Boolean).slice(0, 30).join(' · ') || '(없음)'}`);
  if (matches.length !== 1 || !/^skeleton-\d+\.hwpx$/.test(matches[0].file)) throw invalid('뼈대의 이름과 파일을 하나로 정할 수 없습니다');
  return { meta: matches[0], resource: 'agency/skeletons/' + matches[0].file };
}

// [hwpx-cowork] 2026-12-04 SKILL.md와 같은 루트의 자료만 읽는다. 같은 그림을 여러 칸·제안이 쓰면 한 번만 푼다.
const lookCells = (look) => [...(look?.cells || []), ...[...(look?.header || []), look?.body, look?.total, ...(look?.band?.rows || [])].map((r) => r?.cells || [])].flat().filter(Boolean);
/**
 * [hwpx-cowork] 2026-12-22 예전에 배운 표 꼴에는 '글꼴에 어울리는 빈칸'(char.fontSpace) 값이 없다 — 묶음의 예시 문서가 그 글꼴에 쓰는 값으로 채운다(묶음은 고쳐 쓰지 않는다).
 * 예시에서 값이 갈리는 글꼴·예시를 읽지 못하는 묶음은 비워 둔다(엔진이 문서의 같은 글꼴 값을 따른다 — engine/formatting.js charVariant). tables = manifest.tables(표마다 몇째 예시인지)
 */
const HABITS = new Map();   // 묶음 열쇠|예시 경로 → 글꼴마다 값(작은 표) — 같은 묶음을 edit 마다 다시 풀지 않게(큰 예시는 0.1초)
export async function fillLookFontSpace(archive, looks, tables = [], keyOf = null) {
  const habits = new Map(); let key = null;
  for (const [name, look] of Object.entries(looks || {})) {
    const todo = lookCells(look).filter((c) => c.char?.font && c.char.fontSpace == null);
    if (!todo.length) continue;
    const n = Number(tables.find((t) => t?.name === name)?.example) || 1; const path = n > 1 ? `agency/example-${n}.hwpx` : 'agency/example.hwpx';
    if (!habits.has(path) && keyOf) key ??= keyOf();
    if (!habits.has(path) && key && HABITS.has(`${key}|${path}`)) habits.set(path, HABITS.get(`${key}|${path}`));
    if (!habits.has(path)) {
      let map = null;
      try { if (archive.resources.some((r) => r.path === path)) map = fontSpaceHabits(await (await JSZip.loadAsync((await archive.read(path)).bytes)).file('Contents/header.xml').async('string')); } catch { map = null; }
      habits.set(path, map);
      if (key) { HABITS.set(`${key}|${path}`, map); if (HABITS.size > 64) HABITS.delete(HABITS.keys().next().value); }
    }
    for (const c of todo) { const v = habits.get(path)?.get(c.char.font); if (v !== undefined) c.char.fontSpace = v; }
  }
  return looks;
}

export async function agencyBundle(entry, bytes) {
  if (!/\.skill$/i.test(entry.name) || bytes.length > 16 * 1048576) throw invalid('16MB 이하의 .skill 첨부를 선택하세요');
  const archive = await openSkillArchive(bytes, { bounded: true });
  const json = async (path) => {
    if (!archive.resources.some((r) => r.path === path)) return {};
    const resource = await archive.read(path);
    let value;
    try { value = JSON.parse(resource.text); } catch { throw invalid('묶음의 서식 자료를 읽지 못했습니다'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('묶음에 서식 자료 객체가 필요합니다');
    return value;
  };
  const looks = await json('agency/looks.json');
  const manifest = await json('agency/manifest.json');
  await fillLookFontSpace(archive, looks, Array.isArray(manifest.tables) ? manifest.tables : [], () => createHash('sha256').update(bytes).digest('hex'));
  const cache = new Map();
  const images = Array.isArray(manifest.images) ? manifest.images : [];
  const byName = new Map();
  for (const im of images) {
    if (!im || typeof im.name !== 'string' || byName.has(im.name)) throw invalid('묶음 그림에 서로 다른 역할 이름이 필요합니다');
    byName.set(im.name, im);
  }
  // [hwpx-cowork] 2026-12-04 XML 뼈대(agency/skeletons/skeleton-N.hwpx — manifest.skeletons 의 이름 → 묶음 안 경로). 파일 이름은 서버가 정한 꼴만 받는다
  const skeletons = Array.isArray(manifest.skeletons) ? manifest.skeletons.filter((k) => k && typeof k.name === 'string') : [];
  const skeleton = (name) => {
    const { meta, resource } = namedSkeleton(skeletons, name);
    if (!archive.resources.some(r => r.path === resource)) throw invalid('묶음에 그 뼈대 파일이 없습니다');
    return { meta, resource };
  };
  return { looks, skeleton, skeletons: skeletons.map((k) => k.name), async bytes(resource) { return (await archive.read(resource)).bytes; }, async image(name) {
    const meta = byName.get(name);
    if (!meta || !imageFileName(meta.file)) throw invalid('묶음에 해당 이름의 그림 파일이 하나 있어야 합니다');
    if (!cache.has(meta.file)) {
      const { bytes: data } = await archive.read(`agency/images/${meta.file}`);
      const info = validateImage(data, { metafile: true });   // [hwpx-cowork] 2026-12-13 묶음의 wmf·emf 그림(e5-cx-2)
      if (!info || info.ext !== meta.file.split('.').at(-1).toLowerCase().replace('jpeg', 'jpg')) throw invalid('묶음 그림의 종류와 파일 내용이 맞지 않습니다');
      // [hwpx-cowork] 2026-12-04 외부 묶음의 원래 파일 이름을 문서의 공개 첨부 이름으로 전파하지 않는다.
      cache.set(meta.file, { bytes: data, file: `서식 그림.${info.ext}`, ext: info.ext });
    }
    return { meta, asset: cache.get(meta.file) };
  } };
}

// [hwpx-cowork] 2026-12-04 제안에는 문서 첨부 번호만 보관한다. 미리 보기에서는 동일한 자리에 임시 첨부 번호를 준다.
export async function tablePictureInput(item, cache, put) {
  const aids = [];
  for (const [name, asset] of item.lookPictures) {
    if (!cache.has(asset)) cache.set(asset, (await put(asset)).aid);
    aids.push([name, cache.get(asset)]);
  }
  // [hwpx-cowork] 2026-12-15 칸 안 새 표(표 고치기 cell_paragraphs 의 {table})의 꼴 그림 — 꼴이 든 칸 표마다 같은 첨부 목록(이름으로 고른다)
  if (item.input?.type === 'table_edit') {
    const map = Object.fromEntries(aids);
    const ops = (item.input.tableEdit?.ops || []).map((o) => (o?.op !== 'cell_paragraphs' ? o : { ...o, paragraphs: o.paragraphs.map((e) => (e?.table?.look ? { ...e, table: { ...e.table, pictureAids: map } } : e)) }));
    return { ...item.input, tableEdit: { ...item.input.tableEdit, ops } };
  }
  return { ...item.input, table: { ...item.input.table, pictureAids: Object.fromEntries(aids) } };
}

const lineV = z.union([z.string().trim().min(1).max(40), z.object({ type: z.string().max(20), width_mm: z.number().min(0.1).max(5).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }).strict()]);
const fillV = z.union([z.string().regex(/^(#[0-9a-fA-F]{6}|none)$/), z.object({ gradient: GradientSchema }).strict()]).nullable();
const marginV = z.object({ left: z.number().min(0).max(50), right: z.number().min(0).max(50), top: z.number().min(0).max(50), bottom: z.number().min(0).max(50) }).strict();
// [hwpx-cowork] 2026-12-04 꼴 칸 그림의 떠 있는 배치(engine/agency/table-look.js pictureLook — 예시가 떠 있는 그림이면 떠 있게)
const PlaceSchema = z.object({
  treat_as_char: z.literal(false), text_wrap: z.enum(['SQUARE', 'TIGHT', 'THROUGH', 'TOP_AND_BOTTOM', 'BEHIND_TEXT', 'IN_FRONT_OF_TEXT']).optional(),
  text_flow: z.enum(['BOTH_SIDES', 'LEFT_ONLY', 'RIGHT_ONLY', 'LARGEST_ONLY']).optional(), vert_rel_to: z.enum(['PAPER', 'PAGE', 'PARA']).optional(),
  horz_rel_to: z.enum(['PAPER', 'PAGE', 'COLUMN', 'PARA']).optional(), vert_align: z.enum(['TOP', 'CENTER', 'BOTTOM', 'INSIDE', 'OUTSIDE']).optional(),
  horz_align: z.enum(['LEFT', 'CENTER', 'RIGHT', 'INSIDE', 'OUTSIDE']).optional(), vert_offset_mm: z.number().min(-2000).max(2000).optional(), horz_offset_mm: z.number().min(-2000).max(2000).optional(),
  flow_with_text: z.boolean().optional(), allow_overlap: z.boolean().optional(), out_margin_mm: marginV.optional(),
}).strict();
const CellLookSchema = z.object({
  lines: z.object({ left: lineV.optional(), right: lineV.optional(), top: lineV.optional(), bottom: lineV.optional() }).strict().optional(),
  fill: fillV.optional(), valign: z.enum(['TOP', 'CENTER', 'BOTTOM']).optional(), height_mm: z.number().min(0).max(300).optional(), style: z.string().max(60).optional(),
  char: CharFormatSchema.extend({ fontSpace: z.boolean().nullish() }).strict().optional(), paragraph: ParagraphFormatSchema.optional(),   // fontSpace = 글꼴에 어울리는 빈칸(2026-12-22)
  // [hwpx-cowork] 2026-12-04 칸 안 여백(mm — 칸 자기 여백 hp:cellMargin)
  padding_mm: marginV.optional(),
  // [hwpx-cowork] 2026-12-04 crop = 그림 파일의 보이는 부분(비율 0~1 — 한/글 자르기), para = 칸 안 몇째 문단(같은 문단의 그림은 나란히)
  pictures: z.array(z.object({ image: z.string().min(1).max(60), width_mm: z.number().positive().optional(), height_mm: z.number().positive().optional(), place: PlaceSchema.optional(),
    crop: z.object({ left: z.number().min(0).max(1), right: z.number().min(0).max(1), top: z.number().min(0).max(1), bottom: z.number().min(0).max(1), org_w: z.number().min(0).max(1).optional(), org_h: z.number().min(0).max(1).optional() }).strict().optional(),
    para: z.number().int().min(0).max(50).optional() }).strict()).optional(),
}).strict();
const rowLook = z.object({ height_mm: z.number().min(0).max(300).optional(), cells: z.array(CellLookSchema.nullable()).min(1).max(60), merges: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])).max(30).optional() }).strict();
export const TableLookSchema = z.object({
  kind: z.enum(['grid', 'fixed']), width_mm: z.number().min(10).max(600).optional(), col_widths_mm: z.array(z.number().positive()).max(60).optional(), align: z.enum(['LEFT', 'RIGHT', 'CENTER', 'JUSTIFY', 'DISTRIBUTE', 'DISTRIBUTE_SPACE']).optional(), page_break_before: z.boolean().optional(),
  rows: z.number().int().min(1).max(1000).optional(), cols: z.number().int().min(1).max(60).optional(), merges: z.array(z.string().regex(/^r\d+c\d+:r\d+c\d+$/)).max(2000).optional(),
  cells: z.array(z.array(CellLookSchema.nullable()).max(60)).max(1000).optional(), row_heights_mm: z.array(z.number().min(0).max(300)).max(1000).optional(),
  header_rows: z.number().int().min(0).max(20).optional(), header: z.array(rowLook).max(20).optional(), body: rowLook.optional(), total: rowLook.optional(),
  foot: rowLook.optional(),   // [hwpx-cowork] 2026-12-30 끝 주석 줄
  header_merges: z.array(z.string().regex(/^r\d+c\d+:r\d+c\d+$/)).max(2000).optional(),
  bottom_lines: z.array(lineV.nullable()).max(60).optional(),
  // [hwpx-cowork] 2026-12-15 본문 줄 묶음 — k줄(2~4)마다 되풀이되는 본문 꼴과 묶음 안 병합(engine/agency/table-look.js bodyBand)
  band: z.object({ rows: z.array(rowLook).min(2).max(4), merges: z.array(z.string().regex(/^r\d+c\d+:r\d+c\d+$/)).max(60).optional() }).strict().optional(),
  treat_as_char: z.boolean().optional(), page_break: z.enum(['CELL', 'TABLE', 'NONE']).optional(), repeat_header: z.boolean().optional(),
  // [hwpx-cowork] 2026-12-04 표 자체의 안 여백·바깥 여백·테두리·배경(engine/agency/table-look.js tableBox)
  table_box: z.object({ in_margin_mm: marginV.optional(), out_margin_mm: marginV.optional(),
    lines: z.object({ left: lineV.optional(), right: lineV.optional(), top: lineV.optional(), bottom: lineV.optional() }).strict().optional(), fill: fillV.optional() }).strict().optional(),
  caption_position: z.enum(['LEFT', 'RIGHT', 'TOP', 'BOTTOM']).optional(), caption_align: z.enum(['TOP', 'CENTER', 'BOTTOM']).optional(), caption_width_mm: z.number().min(5).max(200).optional(),
  // [hwpx-cowork] 2026-12-04 구판의 글 칸도 실제 좌표만 요약에 쓴다. 열 원문과 글 길이는 읽은 뒤 버린다.
  columns: z.array(z.string().max(60)).max(60).optional(), text_cells: z.array(z.object({ at: z.string().regex(/^r\d{1,4}c\d{1,2}$/), style: z.string().max(60).optional(), chars: z.number().optional() }).strict()).max(60000).optional(),
}).strict();
