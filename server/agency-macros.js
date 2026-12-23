import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync, docBytesPackedSync } from '../engine/toc.js';
import { applyFill, clearSlotMarks, extractSnippetDoc } from '../engine/agency/snippet.js';
import { indexAgencySlots } from '../engine/agency/field-slots.js';
import { recoverSkeletonSlots } from '../engine/agency/skeleton.js';
import { attr, escapeText, escapeTextTabs, scan } from '../engine/xmlscan.js';
import { editorEngine } from './toc-engine.js';
import { applyTableLook, extractTableLook } from '../engine/agency/table-look.js';
import { tableGeometry } from '../engine/table-edit.js';
import { openSkillArchive } from './skill-archive.js';
import { exampleResource, slotsForExample } from './agency-example.js';
import { fillLookFontSpace } from './agency-look.js';
import { copyStyleDefinitionsFromSync, styleDefinitions } from '../engine/formatting.js';

// [hwpx-cowork] 2026-12-05 불변 .skill 아카이브(sha256) 단위 LRU 캐시 — 매크로 단추 클릭·목록 확인의 반복 ZIP/HWPX 재파싱 제거
function makeLru(limit) {
  const m = new Map();
  return {
    get(k) { if (!m.has(k)) return undefined; const v = m.get(k); m.delete(k); m.set(k, v); return v; },
    set(k, v) { if (m.has(k)) m.delete(k); m.set(k, v); if (m.size > limit) m.delete(m.keys().next().value); return v; },
  };
}
const derivedCache = makeLru(32);
const fragmentCache = makeLru(64);
const lookCache = makeLru(64);
const shaOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
let _blankBytes = null;

// AI가 고르는 것은 예시 주소와 고정할 칸이다. 실행 시에는 저장한 HWPX 조각이나 측정값만 사용한다.
const name = z.string().trim().min(1).max(60).regex(/^[^\r\n\t]+$/);
const para = z.string().regex(/^s\d+\/p\d+$/);
const cell = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]);
const fill = z.object({ find: z.string().min(1).max(500), with: z.string().max(500).regex(/^[^\r\n]*$/), occurrence: z.number().int().nonnegative().optional() }).strict();
const definition = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('table'), name, table: z.string().regex(/^s\d+\/p\d+(?:\/n\d+)*(?:#t\d+)?$/),
    keep_rows: z.number().int().nonnegative().optional(), keep_cells: z.array(cell).max(500).optional() }).strict(),
  z.object({ kind: z.literal('toc'), name, from: para, to: para.optional(), page: z.enum(['source', 'destination']).optional(), fill: z.array(fill).max(80).optional() }).strict(),
  z.object({ kind: z.literal('fit_table'), name }).strict(),
  z.object({ kind: z.literal('picture_width'), name, figure: z.string().regex(/^s\d+\/p\d+(?:\/n\d+)*#[1-9]\d*$/) }).strict(),
]);
export const MacroList = z.array(definition).max(24).refine(m => new Set(m.map(x => x.name)).size === m.length, '매크로 이름이 겹칩니다.');
const indexPath = 'agency/macros.json';
const fragmentPath = i => 'agency/macros/' + i + '.hwpx';
const sizeLimit = 8 * 1048576;
const isFragment = kind => kind === 'table' || kind === 'toc';
const load = bytes => new HwpxDoc(containerFromBytesSync(bytes));
const blankBytes = () => (_blankBytes ??= fs.readFileSync(new URL('./templates/blank.hwpx', import.meta.url)));
const invalid = message => Object.assign(new Error(message), { code: 'INVALID_MACRO', status: 400 });

function tableParagraph(doc, spec) {
  const { sec, t } = doc._tableTarget(spec.table);
  const keepRows = spec.keep_rows ?? (t.cells.some(c => c.header) ? 0 : 1);
  if (keepRows > t.rows) throw invalid('남길 제목 행 수가 예시 표보다 많습니다.');
  const keep = new Set((spec.keep_cells ?? []).map(([r, c]) => r + '/' + c));
  for (const key of keep) {
    if (!t.cells.some(c => c.row + '/' + c.col === key)) throw invalid('예시 표에서 고정할 칸을 찾을 수 없습니다. ' + key);
  }
  let xml = sec.xml.slice(t.start, t.end);
  for (const c of [...t.cells].reverse()) {
    if (c.row < keepRows || (spec.keep_rows === undefined && c.header) || keep.has(c.row + '/' + c.col)) continue;
    const a = c.start - t.start, b = c.end - t.start;
    // 글자 모양 run·문단·개체·병합은 남기고 가변 칸 안의 글과 탭을 비운다.
    xml = xml.slice(0, a) + xml.slice(a, b).replace(/<hp:t\b(?![^>]*\/>)[^>]*>[\s\S]*?<\/hp:t>/g, '<hp:t/>') + xml.slice(b);
  }
  const p = t.owner;
  return { from: /^s\d+\/p\d+/.exec(t.ref)[0], paragraphXml: sec.xml.slice(p.start, sec.tokens[p.openTok].end) + '<hp:run charPrIDRef="0">' + xml + '</hp:run></hp:p>' };
}

// 고정폭 글상자에서 예시 글만 바꿀 때 예전 줄 시작을 재사용할 수 있는지 실제 글자 모양으로
// 확인한다. 글자별 위치나 사용 글꼴이 달라진 문단은 새로 조판한다.
function sameTextAdvances(header, charPr, before, after) {
  if (before === after) return true;
  if (before.length !== after.length || before.length > 500 || [...before].length !== before.length ||
      [...after].length !== after.length || before.replace(/\S/g, 'x') !== after.replace(/\S/g, 'x')) return false;
  const blank = containerFromBytesSync(blankBytes());
  blank.setText('Contents/header.xml', header);
  const probe = new HwpxDoc(blank), sec = probe.sections[0], p = sec.bodyParas[0];
  const paragraph = text => '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="' + charPr + '"><hp:t>' + escapeTextTabs(text) + '</hp:t></hp:run></hp:p>';
  sec.load(sec.xml.slice(0, p.end) + paragraph(before) + paragraph(after) + sec.xml.slice(p.end));
  const measured = new (editorEngine().HwpDocument)(docBytesSync(probe));
  try {
    const lines = i => JSON.parse(measured.measureWidthDiagnostic(0, i)).lines;
    const [a, b] = [lines(1), lines(2)];
    if (a.length !== 1 || b.length !== 1) return false;
    const runs = line => line.runs.map(r => [r.font, r.lang, r.width_px]);
    if (JSON.stringify(runs(a[0])) !== JSON.stringify(runs(b[0]))) return false;
    for (let i = 0; i <= before.length; i++) {
      if (JSON.parse(measured.getCursorRect(0, 1, i)).x !== JSON.parse(measured.getCursorRect(0, 2, i)).x) return false;
    }
    return true;
  } finally { measured.free(); }
}

function makeFragment(doc, spec) {
  const opts = spec.kind === 'table' ? tableParagraph(doc, spec) : { from: spec.from, to: spec.to };
  const isToc = spec.kind === 'toc';
  const snippet = extractSnippetDoc(doc, { ...opts, retainSourceLines: isToc }).doc;
  return cleanFragment(snippet, { isToc, spec, doc });
}

// 빈 한 구역에 조각을 들이고 빈 문서의 구역 정의 문단을 첫 내용 문단에 합친다(편집기 붙여넣기 꼴)
function cleanFragment(snippet, { isToc = false, spec = {}, doc = null } = {}) {
  // 빈 한 구역으로 실제 참조만 들인다. 원본의 다른 구역·미리보기·무관한 그림을 단추로 끼우지 않는다.
  const clean = load(blankBytes());
  clean.insertDocumentAfter(0, 0, snippet, { preserveDrawingLines: isToc, importBinaries: true });
  const sec = clean.sections[0];
  const [setup, first] = sec.bodyParas;
  const setupRuns = sec.xml.slice(sec.tokens[setup.openTok].end, sec.tokens[setup.closeTok].start);
  const firstOpenEnd = sec.tokens[first.openTok].end;
  const opening = sec.xml.slice(first.start, firstOpenEnd);
  // 쪽 나눔으로 시작한 차례는 원본 종이와 여백을 쓰는 독립 쪽이다. 앞 문서에서 물려받은
  // 첫 나눔은 제거하고, 차례 안쪽에서 저자가 넣은 나눔은 남긴다.
  const page = isToc ? (spec.page ?? (attr(sec.xml, sec.tokens[first.openTok], 'pageBreak') === '1' ? 'source' : 'destination')) : 'destination';
  let xml = sec.xml.slice(0, setup.start) + opening.replace(/\b(pageBreak|columnBreak)="1"/g, '$1="0"') + setupRuns + sec.xml.slice(firstOpenEnd);
  if (page === 'source') {
    const sourceSec = doc.resolve(spec.from).sec;
    const pagePr = /<hp:pagePr\b[^>]*>[\s\S]*?<\/hp:pagePr>/;
    const sourcePage = sourceSec.xml.match(pagePr)?.[0];
    if (!sourcePage) throw invalid('차례 예시의 용지 설정을 읽을 수 없습니다.');
    xml = xml.replace(pagePr, () => sourcePage);
  }
  sec.load(xml);
  if (spec.fill?.length) applyFill(clean, spec.fill, { sameAdvances: (cp, a, b) => sameTextAdvances(clean.header.xml, cp, a, b) });
  // [hwpx-cowork] 2026-12-20 S6 조각도 압축한 HWPX 로(예시·뼈대와 같게 — engine/toc.js docBytesPackedSync). 한도 8MB 는 압축한 크기 = 묶음 안 자료 하나(읽는 쪽
  // server/skill-archive.js SKILL_ARCHIVE_LIMITS.entry·readMacroEntries 의 resource.size 와 같은 값 — 쓰기 한도만 올리지 않는다). 앞 판 묶음의 무압축 조각도 그대로 읽힌다(HWPX 읽기는 두 꼴 모두)
  const bytes = Buffer.from(docBytesPackedSync(clean));
  if (bytes.length > sizeLimit) throw invalid(`매크로 조각이 압축해도 ${(bytes.length / 1048576).toFixed(1)}MB 로 8MB를 넘습니다. 예시 범위를 줄여 주세요.`);
  return { bytes, ...(page === 'source' ? { page } : {}) };
}

export function compileMacros(doc, specs) {
  return specs.map(spec => {
    if (isFragment(spec.kind)) return { spec, ...makeFragment(doc, spec) };
    if (spec.kind === 'picture_width') {
      const fig = doc.figures().find(p => p.ref + '#' + p.n === spec.figure);
      const hit = fig && doc._findPicture(fig.ref, fig.binId, fig.n);
      const xml = hit ? hit.sec.xml.slice(hit.pic.start, hit.pic.end) : '';
      const sz = scan(xml).find(t => t.name === 'hp:sz' && t.type !== 'close');
      const width = sz && attr(xml, sz, 'widthRelTo') === 'ABSOLUTE' && Number(attr(xml, sz, 'width'));
      if (!Number.isInteger(width) || width <= 0) throw invalid('절대 너비를 지정한 예시 그림을 골라 주세요. ' + spec.figure);
      return { spec, width };
    }
    return { spec };
  });
}

// 같은 이름은 제자리에서 고친다. 다른 단추의 이름과 순서는 유지한다.
export function mergeMacroSpecs(previous, updates) {
  return MacroList.parse([...new Map([...previous, ...updates].map(spec => [spec.name, spec])).values()]);
}
export const macroButtons = entries => entries.map(({ spec, page }) => ({ name: spec.name, kind: spec.kind, ...(page ? { page } : {}) }));

export function writeMacros(zip, folder, entries, exampleBytes) {
  if (!entries.length) return;
  const items = entries.map(({ spec, width, page }) => ({ spec, ...(width ? { width } : {}), ...(page ? { page } : {}) }));
  const json = JSON.stringify({ version: 1, items });
  const total = entries.reduce((sum, item) => sum + (item.bytes?.length || 0), exampleBytes + Buffer.byteLength(json));
  if (total > 31 * 1048576) throw invalid('기관서식 묶음이 너무 큽니다. 그림이 많은 매크로는 별도 skill에 저장해 주세요.');
  zip.file(folder + '/' + indexPath, json);
  entries.forEach(({ bytes }, i) => { if (bytes) zip.file(folder + '/' + fragmentPath(i), bytes); });
}

// 가져온 .skill도 같은 선언형 꼴로 검사한다. 파일 이름은 서버가 순번으로 정한다.
async function readMacroEntries(archive, fragments = false) {
  if (!archive.resources.some(r => r.path === indexPath)) return [];
  const index = JSON.parse((await archive.read(indexPath)).text);
  if (index.version !== 1 || !Array.isArray(index.items)) throw invalid('매크로 목록을 읽을 수 없습니다.');
  const specs = MacroList.parse(index.items.map(item => item.spec));
  const entries = [];
  for (const [i, spec] of specs.entries()) {
    const entry = { spec };
    if (index.items[i].page !== undefined) {
      if (spec.kind !== 'toc' || index.items[i].page !== 'source') throw invalid('알 수 없는 매크로 용지 설정입니다.');
      entry.page = 'source';
    }
    if (isFragment(spec.kind)) {
      const path = fragmentPath(i);
      const resource = archive.resources.find(r => r.path === path);
      if (!resource?.size || resource.size > sizeLimit) throw invalid('매크로 조각이 없거나 너무 큽니다. ' + spec.name);
      if (fragments) entry.bytes = (await archive.read(path)).bytes;
    } else if (spec.kind === 'picture_width') {
      entry.width = z.number().int().positive().max(0x7fffffff).parse(index.items[i].width);
    }
    entries.push(entry);
  }
  return entries;
}

export async function loadMacros(bytes, { fragments = false, archive = null } = {}) {
  // [hwpx-cowork] 2026-12-04 기관 서식의 앞 판에서 매크로를 이어 받을 때도 실제 해제 크기를 확인한다.
  return readMacroEntries(archive || await openSkillArchive(bytes, { bounded: true }), fragments);
}

export async function macroPayload(bytes, index) {
  const archive = await openSkillArchive(bytes, { bounded: true });
  const entries = await readMacroEntries(archive);
  const item = entries[index];
  if (!item) throw invalid('저장된 매크로가 없습니다.');
  if (isFragment(item.spec.kind)) return { bytes: (await archive.read(fragmentPath(index))).bytes };
  return { kind: item.spec.kind, ...(item.width ? { width: item.width } : {}) };
}


// ───────── [hwpx-cowork] 2026-12-04 기관 서식 매크로 재설계(사용자 지시 — 'XML 뼈대별로 매크로') ─────────
// 매크로 단추 = skill 의 XML 뼈대마다 하나(kind 'skeleton') + 표 하나만 든 뼈대·배운 표 꼴마다 하나(kind 'table_look' — 있는 표에 꼴 입히기)
// + 예전 매크로(table·toc·fit_table·picture_width) 그대로. 단추의 차례(index)가 실행 경로의 :index 다.
const TOP_TABLE = /^s\d+\/p\d+#t\d+$/;
const KIND_TAG = { skeleton: '뼈대', table_look: '꼴', table: '표', page_setup: '용지', page_number: '쪽 번호' };
const TABLE_USE = '표 안에서 누르면 이 꼴을 입히고, 표 밖에서 누르면 이 표를 새로 만듭니다';
/** 저장한 단추 목록의 판. 단추 구성을 바꾸면 올린다(그보다 낮은 판의 skill 은 목록을 열 때 다시 만든다 — server/chat.js refreshMacroButtons) */
// 4(2026-12-04): 표 단추 하나로 — 표 밖이면 그 표를 만들고 표 안이면 꼴을 입힌다(kind 'table' + source). 표만 든 뼈대는 따로 [넣기] 단추를 두지 않는다
export const MACRO_SET = 4;

// ───────── [hwpx-cowork] 2026-12-04 용지·여백·쪽 번호 매크로(사용자 지시 — '구역 1 용지·여백'·'구역 1 쪽 번호'가 매크로에 있어야 한다, 정확하게) ─────────
// HWPX 는 용지·여백을 HWPUNIT(1/7200 인치)로 적는다. 한/글이 '20mm'로 보여 주는 여백은 5669HU(= 19.9989mm), '15mm' = 4251HU(14.997), '10mm' = 2834HU(9.998).
// 사람에게는 한/글 화면처럼 소수 첫째 자리(끝 .0 없앰 — 20·15·10, A4)로 보이고, 실행 값은 예시의 HWPUNIT 그대로 쓴다.
// 반올림한 mm 로 셈하면 틀린다: round(15 × 7200/25.4) = 4252 ≠ 4251, round(10 × …) = 2835 ≠ 2834(한/글이 15·10mm 를 넣을 때 버림을 쓴 값).
// manifest.paper 의 mm 는 소수 셋째 자리라 round(mm × 7200/25.4) 가 예시의 HU 로 정확히 돌아온다(오차 ≤ 0.0005mm = 0.14HU).
const HU_PER_MM = 7200 / 25.4;
export const huOfMm = (mm) => Math.round(Number(mm) * HU_PER_MM);
/** 사람에게 보일 mm(한/글 표시처럼 소수 첫째 자리, 끝 .0 없음): 5669 → '20' */
export const friendlyMm = (hu) => String(Math.round(Number(hu) / HU_PER_MM * 10) / 10);
// 한/글 편집 용지의 용지 종류(HU — rhwp-studio page-setup-dialog PAPER_PRESETS 와 같은 값, ±3HU)
const PAPERS = [['A4', 59528, 84188], ['A3', 84188, 119055], ['B4', 72850, 103040], ['B5', 51502, 72850], ['Letter', 62208, 80496], ['Legal', 62208, 102816]];
export function paperSizeName(width, height) {
  const near = (a, b) => Math.abs(a - b) <= 3;
  const hit = PAPERS.find(([, w, h]) => (near(width, w) && near(height, h)) || (near(width, h) && near(height, w)));
  return hit ? hit[0] : `${friendlyMm(width)}×${friendlyMm(height)}mm`;
}
const MARGIN_KEYS = ['left', 'right', 'top', 'bottom', 'header', 'footer', 'gutter'];
const MARGIN_NAMES = { left: '왼쪽', right: '오른쪽', top: '위', bottom: '아래', header: '머리말', footer: '꼬리말', gutter: '제본' };
/** manifest.paper 한 구역(mm 소수 셋째 자리) → 정확한 HWPUNIT 값. 읽을 수 없으면 null */
export function pageSetupValue(p) {
  if (!p || !Number.isInteger(p.section) || p.section < 0 || !(Number(p.width_mm) > 0) || !(Number(p.height_mm) > 0)) return null;
  const margins = {};
  for (const k of MARGIN_KEYS) {
    const v = p.margins?.[k];
    if (v == null) continue;
    if (!Number.isFinite(Number(v)) || Number(v) < 0) return null;
    margins[k] = huOfMm(v);
  }
  return { kind: 'page_setup', section: p.section, width: huOfMm(p.width_mm), height: huOfMm(p.height_mm), landscape: p.orientation === 'landscape', margins };
}
/** 사람이 읽는 용지·여백 한 줄: 'A4 세로 · 여백 왼쪽 20 · 오른쪽 20 · 위 15 · 아래 15 · 머리말 10 · 꼬리말 10 · 제본 0 (mm)' */
export function pageSetupLabel(v) {
  const m = MARGIN_KEYS.filter((k) => v.margins[k] != null).map((k, i) => `${i ? '' : '여백 '}${MARGIN_NAMES[k]} ${friendlyMm(v.margins[k])}`);
  return [`${paperSizeName(v.width, v.height)} ${v.landscape ? '가로' : '세로'}`, ...m].join(' · ') + (m.length ? ' (mm)' : '');
}
const POSITION_NAMES = { NONE: '쪽 번호 없음', TOP_LEFT: '왼쪽 위', TOP_CENTER: '가운데 위', TOP_RIGHT: '오른쪽 위', BOTTOM_LEFT: '왼쪽 아래', BOTTOM_CENTER: '가운데 아래', BOTTOM_RIGHT: '오른쪽 아래', OUTSIDE_TOP: '바깥쪽 위', OUTSIDE_BOTTOM: '바깥쪽 아래', INSIDE_TOP: '안쪽 위', INSIDE_BOTTOM: '안쪽 아래' };
const FORMAT_SAMPLES = { DIGIT: '1', CIRCLED_DIGIT: '①', ROMAN_CAPITAL: 'I', ROMAN_SMALL: 'i', LATIN_CAPITAL: 'A', LATIN_SMALL: 'a' };
/** manifest.pageNumbers 한 구역 → 실행 값(위치·모양·장식 문자·시작 번호 — HWPX hp:pageNum·hp:startNum 그대로). 읽을 수 없으면 null */
export function pageNumberValue(n) {
  if (!n || !Number.isInteger(n.section) || n.section < 0 || !Object.hasOwn(POSITION_NAMES, n.position)) return null;
  const format = Object.hasOwn(FORMAT_SAMPLES, n.format) ? n.format : 'DIGIT';
  const start = Number.isInteger(n.start) && n.start >= 0 && n.start <= 65535 ? n.start : 0;
  return { kind: 'page_number', section: n.section, position: n.position, format, side_char: typeof n.side_char === 'string' ? n.side_char : '', start };
}
/** 'BOTTOM_CENTER · DIGIT · -' → '가운데 아래 · 「- 1 -」 · 앞 구역에 이어 매김'(hp:startNum page="0" = 이어서, N = N부터) */
export function pageNumberLabel(v) {
  if (v.position === 'NONE') return POSITION_NAMES.NONE;
  const n = FORMAT_SAMPLES[v.format] || '1';
  const look = `「${v.side_char ? `${v.side_char} ${n} ${v.side_char}` : n}」`;
  return [POSITION_NAMES[v.position], look, v.start ? `${v.start}부터` : '앞 구역에 이어 매김'].join(' · ');
}

/** 묶음 → { buttons(화면용), entries(실행용 — 자리 정보 포함), archive }. 기관 서식 묶음이 아니면 예전 매크로만 */
export async function deriveMacros(bytes, { sha = null, archive: opened = null, needArchive = true } = {}) {
  const key = sha || (bytes ? shaOf(bytes) : null);
  const hit = key ? derivedCache.get(key) : null;
  if (hit) {
    const archive = needArchive ? (opened || await openSkillArchive(bytes, { bounded: true })) : null;
    return { buttons: hit.buttons, entries: hit.entries, archive };
  }
  const archive = opened || await openSkillArchive(bytes, { bounded: true });
  const has = (p) => archive.resources.some((r) => r.path === p);
  let manifest = {};
  if (has('agency/manifest.json')) { try { manifest = JSON.parse((await archive.read('agency/manifest.json')).text) || {}; } catch { manifest = {}; } }
  const entries = []; const names = new Set();
  const unique = (name, kind) => {
    let n = name;
    if (names.has(n)) n = `${name} (${KIND_TAG[kind] || kind})`;
    for (let i = 2; names.has(n); i++) n = `${name} (${KIND_TAG[kind] || kind} ${i})`;
    names.add(n); return n;
  };
  const skeletons = (Array.isArray(manifest.skeletons) ? manifest.skeletons : []).filter((k) => k && typeof k.name === 'string' && /^skeleton-\d+\.hwpx$/.test(String(k.file)) && has('agency/skeletons/' + k.file));
  // [hwpx-cowork] 2026-12-04 표 단추(사용자 지시 '표가 아닌 곳에서 누르면 그 표를 만들고(적용할 대상이 없으면 생성), 표라면 그 서식을 적용'):
  // kind 'table' + source — 표 밖이면 만들기(GET ?create=1 → 붙여넣기 조각, insert = 'skeleton'|'table'), 표 안이면 꼴 입히기(POST …/apply).
  // 표만 든 뼈대는 표 단추 하나(만들기 = 그 뼈대 그대로), 글·그림이 함께 든 뼈대는 [넣기] 단추 + 그 표의 표 단추(만들기 = 그 표만).
  const tableButtons = [];
  for (const k of skeletons) {
    let top = []; let pure = false; let slots = k.slots;
    try {
      const { bytes } = await archive.read('agency/skeletons/' + k.file);
      const d = load(bytes);
      top = d.tables().filter((t) => TOP_TABLE.test(t.key));
      if (top.length === 1) {
        const host = /^s\d+\/p\d+/.exec(top[0].key)[0];
        pure = d.paragraphs({ nested: false }).every((p) => p.ref === host || !String(p.text || '').trim());
      }
      if (!Array.isArray(slots)) {
        const n = Number(k.example) || 1, path = exampleResource(n);
        const prior = slotsForExample(manifest.slots, n);
        if (prior.length && has(path)) slots = recoverSkeletonSlots((await archive.read(path)).bytes, bytes, k, prior);
      }
    } catch { top = []; }
    const use = String(k.use || '');
    if (top.length === 1 && pure) {
      tableButtons.push({ name: k.name, kind: 'table', source: 'skeleton', insert: 'skeleton', file: k.file, table: top[0].key, slots, use: [use, TABLE_USE].filter(Boolean).join(' — '), ...(typeof k.lead === 'string' ? { lead: k.lead } : {}) });
      continue;
    }
    entries.push({ name: unique(k.name, 'skeleton'), kind: 'skeleton', use, ...(typeof k.lead === 'string' ? { lead: k.lead } : {}), file: k.file, slots });
    if (top.length === 1) tableButtons.push({ name: k.name, kind: 'table', source: 'skeleton', insert: 'table', file: k.file, table: top[0].key, slots, use: TABLE_USE });
  }
  for (const t of Array.isArray(manifest.tables) ? manifest.tables : []) {
    if (t && typeof t.name === 'string') {
      const example = Number(t.example) || 1;
      const slots = slotsForExample(manifest.slots, example);
      tableButtons.push({ name: t.name, kind: 'table', source: 'look', insert: 'table', look: t.name, from: typeof t.from === 'string' ? t.from : null, example, slots, lookKind: t.kind, header_rows: Number(t.header_rows) || null, use: TABLE_USE });
    }
  }
  for (const x of tableButtons) entries.push({ ...x, name: unique(x.name, 'table') });
  // 용지·여백·쪽 번호(구역마다 — 예시에서 읽은 값이 있을 때만)
  for (const p of Array.isArray(manifest.paper) ? manifest.paper : []) {
    const value = pageSetupValue(p);
    if (value) entries.push({ name: unique(`구역 ${value.section + 1} 용지·여백`, 'page_setup'), kind: 'page_setup', section: value.section, label: pageSetupLabel(value), value });
  }
  for (const n of Array.isArray(manifest.pageNumbers) ? manifest.pageNumbers : []) {
    const value = pageNumberValue(n);
    if (value) entries.push({ name: unique(`구역 ${value.section + 1} 쪽 번호`, 'page_number'), kind: 'page_number', section: value.section, label: pageNumberLabel(value), value });
  }
  let legacy = [];
  try { legacy = await readMacroEntries(archive); } catch { legacy = []; }
  legacy.forEach((m, i) => entries.push({ name: unique(m.spec.name, m.spec.kind), kind: m.spec.kind, legacy: i, ...(m.page ? { page: m.page } : {}) }));
  const buttons = entries.map(({ name, kind, use, lead, source, insert, page, section, label }) => ({ name, kind, ...(use != null ? { use } : {}), ...(lead ? { lead } : {}), ...(source ? { source } : {}), ...(insert ? { insert } : {}), ...(page ? { page } : {}), ...(section != null ? { section } : {}), ...(label ? { label } : {}) }));
  if (key) derivedCache.set(key, { buttons, entries });
  return { buttons, entries, archive: needArchive ? archive : null };
}

/** [hwpx-cowork] 2026-12-05 매크로 조각·표 꼴 캐시 조회(같은 아카이브 sha·항목이면 재계산 생략) */
export async function cachedMacroFragment(sha, key, compute) {
  const k = sha ? `${sha}:${key}` : null;
  if (k) { const hit = fragmentCache.get(k); if (hit) return { ...hit, bytes: Buffer.from(hit.bytes) }; }
  const out = await compute();
  if (k && out?.bytes) fragmentCache.set(k, { ...out, bytes: Buffer.from(out.bytes) });
  return out;
}
export async function cachedMacroLook(sha, key, compute) {
  const k = sha ? `${sha}:${key}` : null;
  if (k) { const hit = lookCache.get(k); if (hit) return structuredClone(hit); }
  const out = await compute();
  if (k && out) lookCache.set(k, structuredClone(out));
  return out;
}

/** 뼈대 HWPX → 편집기 붙여넣기 조각(예전 table·toc 조각과 같은 꼴 — 빈 문서 + insertDocumentAfter, 구역 정의 문단은 합친다) */
export function skeletonFragment(bytes, items) {
  const doc = load(bytes);
  if (items?.length) clearSlotMarks(doc, [], { slots: indexAgencySlots(items) });
  const out = cleanFragment(doc, { spec: { kind: 'skeleton' } });
  return out.bytes;
}

/**
 * [hwpx-cowork] 2026-12-07 기관 서식 지정 때 편집기가 문서에 들일 역할 스타일(사용자 지시 — 기본 세트 문서면 바탕글 다음 2번째부터, 스타일이 있는 문서면 확인 뒤 2번째부터·취소면 끝에).
 * 역할 스타일 이름 = manifest.styles(예시마다 example 번호 — server/service.js skillResourceSync 의 roleStyles 와 같은 규칙), 바탕글(첫 스타일)은 넣지 않는다.
 * 나르개 = 빈 문서(blank.hwpx)에 예시들에서 그 이름의 스타일 정의만 옮긴 HWPX — 예시 본문·그림은 싣지 않는다. 같은 이름이 빈 문서에 있으면 예시 값으로 바꾼다.
 * 편집기는 엔진 importStyles(나르개, {names, index}) 로 그 이름만, 쓰는 모양만 들인다 → { names(차례), bytes }
 */
export async function roleStyleCarrier(archive) {
  const has = (p) => archive.resources.some((r) => r.path === p);
  let manifest = {};
  if (has('agency/manifest.json')) { try { manifest = JSON.parse((await archive.read('agency/manifest.json')).text) || {}; } catch { manifest = {}; } }
  // [hwpx-cowork] 2026-12-14 keepStyles = 사람이 옮기라고 한 예시 스타일(server/agency-example.js pruneExampleStyles) — 역할 스타일과 함께 들인다
  const list = [...(Array.isArray(manifest.styles) ? manifest.styles : []), ...(Array.isArray(manifest.keepStyles) ? manifest.keepStyles : [])].filter((s) => typeof s?.name === 'string' && s.name.trim() && s.name !== '바탕글');
  const scoped = list.some((s) => Number(s.example) > 1);
  const names = [...new Set(list.map((s) => s.name))];
  if (!names.length) return { names: [], bytes: null };
  const carrier = load(blankBytes());
  const done = new Set();
  for (let n = 1; n <= 9 && done.size < names.length; n++) {
    const file = exampleResource(n);
    if (!has(file)) { if (n > 1) break; continue; }
    const want = (scoped ? list.filter((s) => (Number(s.example) || 1) === n).map((s) => s.name) : names).filter((x) => !done.has(x));
    if (!want.length) continue;
    const source = load((await archive.read(file)).bytes);
    const there = new Set(styleDefinitions(source).map((s) => s.name));
    const take = want.filter((x) => there.has(x));
    if (!take.length) continue;
    copyStyleDefinitionsFromSync(carrier, source, { only: take, replace: true, importBinaries: true });
    for (const x of take) done.add(x);
  }
  const order = names.filter((x) => done.has(x));
  if (!order.length) return { names: [], bytes: null };
  return { names: order, bytes: Buffer.from(docBytesSync(carrier)) };
}

/** 꼴 단추의 꼴(JSON): 뼈대 표에서 뽑거나(kind 자동) 배운 꼴(agency/looks.json) 그대로 */
export async function lookOfEntry(archive, entry, { parse } = {}) {
  if (entry.source === 'skeleton') {
    const d = load((await archive.read('agency/skeletons/' + entry.file)).bytes);
    const look = extractTableLook(d, entry.table, {});
    delete look.columns;
    // 뼈대 표의 칸 그림은 있는 표에 입히지 않는다(bin 번호는 이 문서와 무관)
    for (const row of look.cells || []) for (const c of row) if (c) delete c.pictures;
    return look;
  }
  const looks = archive.resources.some((r) => r.path === 'agency/looks.json') ? JSON.parse((await archive.read('agency/looks.json')).text) : {};
  if (!Object.hasOwn(looks, entry.look)) throw invalid('묶음에 그 표 꼴이 없습니다. ' + entry.look);
  // [hwpx-cowork] 2026-12-22 예전 꼴의 빈칸 폭 꼴은 예시 문서에서(server/agency-look.js)
  const tables = archive.resources.some((r) => r.path === 'agency/manifest.json') ? JSON.parse((await archive.read('agency/manifest.json')).text)?.tables : [];
  await fillLookFontSpace(archive, { [entry.look]: looks[entry.look] }, Array.isArray(tables) ? tables : []);
  const look = parse ? parse(looks[entry.look]) : looks[entry.look];
  delete look.columns;
  for (const row of look.cells || []) for (const c of row) if (c) delete c.pictures;
  return look;
}

/** 문서의 표(key) 하나만 든 붙여넣기 조각 → bytes(표 문단의 다른 글은 빼고 표만) */
function tableOnlyFragment(doc, key) {
  const { sec, t } = doc._tableTarget(key);
  const p = t.owner;
  const paragraphXml = sec.xml.slice(p.start, sec.tokens[p.openTok].end) + '<hp:run charPrIDRef="0">' + sec.xml.slice(t.start, t.end) + '</hp:run></hp:p>';
  const snippet = extractSnippetDoc(doc, { from: /^s\d+\/p\d+/.exec(t.ref)[0], paragraphXml }).doc;
  return cleanFragment(snippet).bytes;
}

function clearTableSlots(doc, key, items, headerRows = null) {
  if (!items?.length) return;
  const { sec, t } = doc._tableTarget(key);
  const ranges = headerRows === null ? [t] : t.cells.filter(c => c.row < headerRows);
  clearSlotMarks(doc, [], {
    slots: indexAgencySlots(items),
    inScope: (section, p) => section === sec && ranges.some(c => p.start >= c.start && p.end <= c.end),
  });
}

/**
 * [hwpx-cowork] 2026-12-04 표 단추의 '만들기'(커서가 표 밖일 때) → { bytes, insert }.
 * 뼈대 표 = 그 뼈대(표만 든 뼈대) 또는 그 표만. 배운 꼴 = 묶음의 예시 사본(가린 사본 — 회차별 글은 자리 이름) 의 그 표: 고정 꼴은 그대로(고정 글·칸 그림째),
 * 자료 표(grid)는 머리행 + 빈 본문 2줄(예시의 지난 수치를 새 문서에 옮기지 않는다 — 줄 넣기·채우기는 사람·AI 가)
 */
export async function tableCreateFragment(archive, entry) {
  if (entry.source === 'skeleton') {
    const bytes = (await archive.read('agency/skeletons/' + entry.file)).bytes;
    if (entry.insert === 'skeleton') return { bytes: skeletonFragment(bytes, entry.slots), insert: 'skeleton' };
    const doc = load(bytes);
    clearTableSlots(doc, entry.table, entry.slots);
    return { bytes: tableOnlyFragment(doc, entry.table), insert: 'table' };
  }
  const has = (p) => archive.resources.some((r) => r.path === p);
  const file = exampleResource(entry.example ?? 1);
  if (!entry.from || !has(file)) throw invalid('묶음에 그 표의 예시가 없습니다. ' + entry.look);
  const doc = load((await archive.read(file)).bytes);
  const key = /#t\d+$/.test(entry.from) ? entry.from : entry.from + '#t0';
  let tbl = null; try { tbl = doc.tables().find((x) => x.key === key) || null; } catch { tbl = null; }
  if (!tbl) throw invalid('예시에서 그 표를 찾을 수 없습니다. ' + entry.from);
  const hr = entry.lookKind === 'grid' ? Math.min(Math.max(1, entry.header_rows || 1), tbl.rows - 1) : null;
  clearTableSlots(doc, key, entry.slots, hr);
  if (hr !== null) {
    // [hwpx-cowork] 2026-12-04 예시 본문 줄 높이는 그 글 양으로 늘어난 값(7~96mm)이다 — 비운 새 줄은 예시 본문 줄 가운데 가장 낮은 높이(한 줄)로.
    // 한/글 칸 높이는 '적어도'라 글을 치면 다시 늘어난다
    let bodyMm = null;
    try {
      const { sec, t } = doc._tableTarget(key);
      const hs = tableGeometry(sec.xml.slice(t.start, t.end)).rowH.slice(hr).filter((h) => h > 0);
      if (hs.length) bodyMm = Math.round(Math.min(...hs) / 283.465 * 100) / 100;
    } catch { bodyMm = null; }
    try {
      const del = []; for (let r = hr + 2; r < tbl.rows; r++) del.push(r);
      if (del.length) doc.editTable(key, [{ op: 'delete_rows', rows: del }]);
    } catch { /* 합친 칸 때문에 줄을 못 지우면 줄 수 그대로 — 글만 비운다 */ }
    try {
      const now = doc.tables().find((x) => x.key === key);
      const ops = now.cells.filter((c) => c.row >= hr).map((c) => ({ op: 'cell_paragraphs', row: c.row, col: c.col, count: Math.max(1, (c.refs || []).length), paragraphs: [{ text: '', like: 0 }] }));
      for (let i = 0; i < ops.length; i += 40) doc.editTable(key, ops.slice(i, i + 40));
    } catch { /* 비우지 못하면 예시 글 그대로(가린 사본) */ }
    try {
      const now = doc.tables().find((x) => x.key === key);
      const rows = []; for (let r = hr; r < now.rows; r++) rows.push(r);
      if (bodyMm >= 1 && rows.length) doc.editTable(key, [{ op: 'row_height', rows, height_mm: Math.min(300, bodyMm) }]);
    } catch { /* 높이를 못 바꾸면 예시 높이 그대로 */ }
  }
  return { bytes: tableOnlyFragment(doc, key), insert: 'table' };
}

/** 문서(바이트)의 표(key)에 꼴을 입혀(줄·칸·병합·글 그대로) 그 표만 든 붙여넣기 조각 하나로 → bytes */
export function restyledTableFragment(docBytes, key, look) {
  if (!/^s\d+\/p\d+(?:\/n\d+)*#t\d+$/.test(String(key || ''))) throw invalid('표 열쇠(s0/p5#t0 꼴)가 필요합니다.');
  const doc = load(docBytes);
  let target;
  try { target = doc._tableTarget(key); } catch (e) { throw invalid('문서에서 그 표를 찾을 수 없습니다. ' + key); }
  if (/\/n\d/.test(target.t.ref)) throw invalid('본문 표만 꼴을 입힐 수 있습니다(칸 안 표는 아직).');
  applyTableLook(doc, key, look, { keepGrid: true });
  return tableOnlyFragment(doc, key);
}
