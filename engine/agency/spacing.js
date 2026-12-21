// [hwpx-cowork] 2026-12-09 기관 서식 skill — 역할 문단의 세로 간격(앞뒤 빈 문단·새 쪽)과 글 속 공백 꼴(번호 제목 띄어쓰기·글자 벌림)을 예시에서 센다.
// 한/글 문서는 문단 간격 값 대신 빈 문단(글자 크기·줄 간격까지 맞춘)을 일부러 넣어 세로 간격을 잡는 일이 흔하고, 기관마다 꼴이 달라 지침 글에 못 박지 않고
// 예시에서 관찰한 횟수(관찰 수·종류 수·최빈값·근거 주소 from — engine/agency/profile.js 의 관례 셈과 같은 틀)로 남긴다. 쓰는 쪽은 server/agency-writing.js·agency-spacing.js.
import { formattingCatalogReadOnly, forcedPageBreak, inspectFormatting } from '../formatting.js';
import { Section } from '../section.js';
import { attr } from '../xmlscan.js';

const ITEM_LIMIT = 6;
// blank_fill(2026-12-11 사용자 지시) = 쪽 나눔 없이 빈 문단을 채워 다음 쪽에서 시작한 문단(그 빈 문단 덩이에 쪽 경계가 걸리고 덩이가 빈 문단 둘 이상·그 역할의 보통 빈 문단 수보다 길다 —
// 조판한 쪽 배치로 가린다, spacingCounter 의 pages). 새 쪽 시작이다 — 그 빈 문단 수는 앞뒤 빈 문단으로 세지 않는다
export const NEW_PAGE_VALUES = ['page_break', 'blank_page_break', 'blank_fill', 'section', 'none'];
export const SPACING_KEYS = ['new_page', 'blank_before', 'blank_after', 'blank_before_shape', 'blank_after_shape', 'number_spacing', 'letter_spread', 'style'];
const SPACE = '[\\t \\u3000\\u2007\\u00A0]';   // [hwpx-cowork] 2026-12-15 고정폭·묶음 빈칸도(engine/section.js INLINE_CHAR)
// 번호 표지(글 머리, 앞 공백 뒤). 제 N 장·절·조… 꼴과 1. 가. (1) 1) Ⅰ. ① 꼴. 숫자·차례 글자는 자리(#)로, 공백은 문자 그대로 남긴다
const CHAPTER = new RegExp(`^제(${SPACE}*)(\\d{1,4}|[一二三四五六七八九十百]{1,4}|[Ⅰ-Ⅻ]|[ⅰ-ⅻ])(${SPACE}*)(장|절|조|항|관|편|부|과|회|차|강)(${SPACE}*)`, 'u');
const MARK = new RegExp(`^(\\(?)(\\d{1,3}|[가-힣]|[A-Za-z]|[Ⅰ-Ⅻ]|[ⅰ-ⅻ])([.)])(?!\\d)(${SPACE}*)`, 'u');
const CIRCLED = new RegExp(`^([①-⑳])(${SPACE}*)`, 'u');

/** 차례 글자의 종류 — 같은 종류끼리만 꼴을 맞춘다(1. 과 가. 는 다른 단계) */
function numberClass(ch) {
  if (/^\d+$/u.test(ch)) return 'N';
  if (/^[一二三四五六七八九十百]+$/u.test(ch)) return '一';
  if (/^[가-힣]$/u.test(ch)) return '가';
  if (/^[A-Z]$/u.test(ch)) return 'A';
  if (/^[a-z]$/u.test(ch)) return 'a';
  if (/^[Ⅰ-Ⅻ]$/u.test(ch)) return 'Ⅰ';
  if (/^[ⅰ-ⅻ]$/u.test(ch)) return 'ⅰ';
  return '①';
}

/**
 * 글 머리(앞 공백 뒤)의 번호 표지 → { class, shape('제 # 장 '), kind(공백 뺀 꼴 + 종류), number, start, end } | null.
 * start·end 는 text 안 자리(앞 공백 포함 셈), end 는 표지 뒤 공백까지. 표지 뒤에 글이 없으면 null(번호만 든 문단은 꼴을 셀 수 없다)
 */
export function numberHead(text) {
  const lead = /^[\t 　\u2007\u00A0]*/u.exec(text)[0].length;
  const rest = text.slice(lead);
  let m = CHAPTER.exec(rest);
  let number, shape;
  if (m) { number = m[2]; shape = `제${m[1]}#${m[3]}${m[4]}${m[5]}`; }
  else if ((m = MARK.exec(rest)) && (!m[1] || m[3] === ')')) { number = m[2]; shape = `${m[1]}#${m[3]}${m[4]}`; }
  else if ((m = CIRCLED.exec(rest))) { number = m[1]; shape = `#${m[2]}`; }
  else return null;
  if (!rest.slice(m[0].length).trim()) return null;
  const cls = numberClass(number);
  return { class: cls, shape, kind: `${cls}|${shape.replace(/[\t 　\u2007\u00A0]/gu, '')}`, number, start: lead, end: lead + m[0].length };
}
/**
 * [hwpx-cowork] 2026-12-19 '제N조 중 …'·'제3항 및 …' 처럼 조·항 번호를 글 속에서 가리키는 문구인가(번호 제목이 아니다 — 2차 작성 평가 13번: 정상 문구 '제7조 중'을
 * 번호 꼴 어긋남으로 알렸다). 제 N 장·조… 표지 뒤에 빈칸이 있고 그 뒤가 가리키는 말(중·및·에·의·을·를·와·과·부터·까지·단서·본문·전단·후단·제 N·쉼표)이면 참.
 * 번호 꼴 알림(server/agency-spacing.js ④)만 쓴다 — 학습의 셈은 그대로
 */
const CHAPTER_REF = new RegExp(`^(?:중|및|또는|에서|에|의|을|를|은|는|이|가|와|과|부터|까지|단서|본문|전단|후단|각${SPACE}*호|제${SPACE}*\\d|[,·ㆍ「『"'])`, 'u');
export function chapterReference(text) {
  const lead = /^[\t 　\u2007\u00A0]*/u.exec(text)[0].length;
  const m = CHAPTER.exec(text.slice(lead));
  if (!m || !m[5]) return false;   // 표지 뒤 빈칸이 없으면(제7조(목적)) 제목 꼴
  return CHAPTER_REF.test(text.slice(lead + m[0].length));
}
export const numberKind = (value) => `${value.class}|${String(value.shape).replace(/[\t 　\u2007\u00A0]/gu, '')}`;

/**
 * 글자 벌림 후보: 앞뒤 공백을 뺀 글이 낱글자를 같은 공백으로 벌린 것('목     차')이면 { letters, gap }, 공백 없는 2~8 글자(문자만)면 { letters, gap:'' }, 아니면 null.
 * letters 자리는 → positions(글자의 text 안 자리)도 준다(바꿀 때 쓴다)
 */
export function letterSpread(text) {
  const start = /^[\t 　\u2007\u00A0]*/u.exec(text)[0].length;
  const end = text.trimEnd().length;
  if (end <= start) return null;
  const body = text.slice(start, end);
  const chars = [...body];
  const letter = (ch) => /^\p{L}$/u.test(ch);
  if (!/[\t 　\u2007\u00A0]/u.test(body)) {
    if (chars.length < 2 || chars.length > 8 || !chars.every(letter)) return null;
    const positions = []; let at = start;
    for (const ch of chars) { positions.push(at); at += ch.length; }
    return { letters: chars.length, gap: '', positions };
  }
  const parts = body.split(/([\t 　\u2007\u00A0]+)/u);
  const tokens = parts.filter((_, i) => i % 2 === 0); const gaps = parts.filter((_, i) => i % 2 === 1);
  if (tokens.length < 2 || tokens.length > 8 || !tokens.every((t) => [...t].length === 1 && letter(t)) || new Set(gaps).size !== 1) return null;
  const positions = []; let at = start;
  for (let i = 0; i < tokens.length; i++) { positions.push(at); at += tokens[i].length + (gaps[i]?.length ?? 0); }
  return { letters: tokens.length, gap: gaps[0], positions };
}

/** 사람이 읽는 공백 표기(SKILL.md·영수증): ␣ 반각, ⍽ 전각, ⇥ 탭, ⌴ 고정폭 빈칸(U+2007 — 한/글 hp:fwSpace), ⎵ 묶음 빈칸(U+00A0 — hp:nbSpace) */
export const visibleSpace = (s) => String(s).replace(/ /gu, '␣').replace(/　/gu, '⍽').replace(/\t/gu, '⇥').replace(/\u2007/gu, '⌴').replace(/\u00A0/gu, '⎵');
export const shownNumber = (value) => visibleSpace(String(value.shape).replace('#', value.class));
export const shownSpread = (value) => value.gap ? Array.from({ length: value.letters }, () => '○').join(visibleSpace(value.gap)) : '○'.repeat(value.letters);
export function shownShape(value) {
  if (!value) return '';
  const ls = value.line_spacing;
  const line = !ls ? '' : ls.type === 'PERCENT' ? `${ls.value}%` : `줄 간격 ${ls.type} ${ls.value}`;
  return [value.size_pt != null ? `${value.size_pt}pt` : '', line].filter(Boolean).join('·');
}

/** 빈 문단: 글이 없거나 공백뿐이고 개체·조판 부호(구역 정의·메모 등)가 없다 */
export function blankParagraph(p) {
  if (!p || !Section.visibleParagraph(p)) return false;
  if (p.chars.some((c) => !c.del && c.ch.trim())) return false;
  return !p.anchors.some((a) => a.kind === 'ctrl' && Section.visibleObject(a));
}
/** 글 없이 조판 부호만 든 줄(구역 첫 줄의 구역 정의 등 — 표·그림 같은 개체는 없다) */
export function leadLine(p) {
  if (!p || p.chars.some((c) => !c.del && c.ch.trim())) return false;
  const ctrls = p.anchors.filter((a) => a.kind === 'ctrl' && Section.visibleObject(a));
  return ctrls.length > 0 && !ctrls.some((a) => Section.isObject(a));
}

/**
 * 문단의 그릇(같은 구역의 본문 문단 · 그 표 칸의 문단) → { kind:'body'|'cell', section, items(보이는 문단 차례), index } | null(글상자·각주 등 — 세지 않는다)
 */
export function paragraphBox(doc, sec, p) {
  if (!p.parent) {
    // 변경 추적으로 지운 문단(최종본에 없다)은 건너뛰고 센다
    const items = sec.bodyParas.filter((q) => q === p || Section.visibleParagraph(q));
    const index = items.indexOf(p);
    return index < 0 ? null : { kind: 'body', section: sec.index, items, index };
  }
  const cell = doc._tableIndex?.(sec)?.cellOf.get(p);
  if (!cell) return null;
  const items = cell.paras.filter((q) => Section.visibleParagraph(q) && q.container !== 'hp:fieldBegin');
  const index = items.indexOf(p);
  return index < 0 ? null : { kind: 'cell', items, index };
}

/** 본문 문단 앞에서 쪽이 나뉘는가(문단 태그·문단 모양) */
const breaks = (doc, kind, q) => kind === 'body' && forcedPageBreak(doc, q.ref);

/**
 * 그 문단 앞쪽 빈 문단 → { count, blanks, edge(그릇 맨 처음까지 빈 문단·조판 부호 줄뿐 — 셀 수 없다), breakBlank(빈 문단에 걸린 쪽 나눔에서 멈춤) }
 * 쪽 나눔이 걸린 빈 문단을 만나면 그 빈 문단까지 세고 멈춘다(그 빈 문단이 새 쪽의 첫 줄)
 */
export function blanksBefore(doc, box) {
  const { items, index, kind } = box;
  const blanks = []; let k = index - 1; let breakBlank = false;
  while (k >= 0 && blankParagraph(items[k])) {
    blanks.push(items[k]);
    if (breaks(doc, kind, items[k])) { breakBlank = true; k--; break; }
    k--;
  }
  const edge = !breakBlank && (k < 0 || (k === 0 && kind === 'body' && leadLine(items[0])));
  return { count: blanks.length, blanks, edge, breakBlank };
}
/** 그 문단 뒤쪽 빈 문단 → { count, blanks, edge(그릇 끝까지 빈 문단뿐) } — 쪽 나눔이 걸린 빈 문단은 다음 쪽 첫 줄이라 세지 않고 멈춘다 */
export function blanksAfter(doc, box) {
  const { items, index, kind } = box;
  const blanks = []; let k = index + 1;
  while (k < items.length && blankParagraph(items[k]) && !breaks(doc, kind, items[k])) { blanks.push(items[k]); k++; }
  return { count: blanks.length, blanks, edge: k >= items.length };
}

/** 빈 문단의 꼴 = { size_pt, line_spacing, style } (빈 문단의 글자 크기로 간격을 맞추는 문서가 많다 — 그 높이를 그대로 옮기려고) */
export function blankShape(doc, ref, catalog = formattingCatalogReadOnly(doc)) {
  const f = inspectFormatting(doc, ref, { fingerprint: false });
  const charId = f.emptyCharPrId ?? f.runs[0]?.charPrId ?? '0';
  const size = catalog.charProperties.find((c) => c.id === String(charId))?.props?.sizePt;
  const style = catalog.styles.find((s) => String(s.id) === String(f.styleId))?.name;
  const ls = f.paragraph?.lineSpacing;
  return { ...(Number.isFinite(size) ? { size_pt: size } : {}), ...(ls?.type && Number.isFinite(ls.value) ? { line_spacing: { type: ls.type, value: ls.value } } : {}),
    ...(style ? { style: style.slice(0, 160) } : {}) };
}

const keyOf = (value) => (value && typeof value === 'object' ? JSON.stringify(value) : String(value));
function observe(map, value, from) {
  const key = keyOf(value);
  const prior = map.get(key);
  if (prior) prior.count++;
  else map.set(key, { value, count: 1, from });
}
function summary(map) {
  let observations = 0;
  for (const row of map.values()) observations += row.count;
  const items = [...map.values()].sort((a, b) => b.count - a.count).slice(0, ITEM_LIMIT);
  return { observations, distinct: map.size, items };
}

const bodyAt = (q) => { const m = /^s(\d+)\/p(\d+)$/u.exec(q?.ref ?? ''); return m ? [Number(m[1]), Number(m[2])] : null; };
const modeValue = (map) => { let best = null; for (const row of map.values()) if (!best || row.count > best.count) best = row; return best ? best.value : null; };

/**
 * 한 예시의 역할 문단들을 셀 그릇 — observeParagraph 를 문단마다, 끝에 result()
 * pages(2026-12-11 — 고를 수 있음) = 그 예시를 조판한 쪽 배치 { first(구역, 문단), last(구역, 문단) }(server/agency-pages.js). 주면 본문 문단의 앞뒤 빈 문단 덩이에
 * 쪽 경계가 걸린 자리(앞 글 문단의 끝 줄 쪽 < 다음 글 문단의 첫 줄 쪽, 쪽 나눔 없음)를 따로 모았다가 result() 에서 가린다:
 *   · 덩이가 빈 문단 둘 이상이고 그 역할의 보통 빈 문단 수(경계가 걸리지 않은 자리의 최빈값)보다 길다 = 빈 문단을 채워 쪽을 넘김 → 새 쪽 'blank_fill', 그 수는 세지 않는다
 *     (빈 문단 하나는 보통 간격과 가를 수 없다 — 본문 사이 빈 줄 하나가 마침 쪽 끝에 온 것을 새 쪽으로 배우지 않게)
 *   · 빈 문단이 없다(흐름으로 쪽 맨 위·맨 아래에 온 문단) → 새 쪽인지·간격이 몇인지 알 수 없다 — 세지 않는다
 *   · 보통 수 안 = 보통 간격이 마침 쪽 경계에 걸림 → 빈 문단 수는 세고, 새 쪽인지는 세지 않는다
 */
export function spacingCounter(doc, { pages = null } = {}) {
  const maps = Object.fromEntries(SPACING_KEYS.map((k) => [k, new Map()]));
  // page_fill·page_fill_after = 빈 문단을 채워 쪽을 넘긴 자리(앞·뒤 — 그 빈 문단 수는 세지 않았다). 있을 때만 싣는다(옛 묶음·쪽 배치 없는 셈과 꼴이 같게)
  const edges = { new_page: 0, blank_before: 0, blank_after: 0 };
  const fill = { page_fill: 0, page_fill_after: 0 };
  const held = { before: [], after: [] };
  // 두 본문 문단 사이에 쪽 경계가 걸리는가(앞 문단의 끝 줄 쪽 < 뒤 문단의 첫 줄 쪽)
  const crosses = (prev, next) => {
    const a = bodyAt(prev), b = bodyAt(next);
    if (!pages || !a || !b) return false;
    const end = pages.last(...a), start = pages.first(...b);
    return end != null && start != null && start > end;
  };
  const catalog = formattingCatalogReadOnly(doc);
  const shapes = (map, blanks) => { for (const q of blanks) observe(map, blankShape(doc, q.ref, catalog), q.ref); };
  const styleName = (id) => catalog.styles.find((s) => String(s.id) === String(id))?.name;
  return {
    /** sec·p = 역할 문단, text = 그 문단 글(지운 글 뺌) */
    observeParagraph(sec, p, text) {
      const name = styleName(attr(sec.xml, sec.tokens[p.openTok], 'styleIDRef') ?? '0');
      if (name) observe(maps.style, name.slice(0, 160), p.ref);
      const head = numberHead(text);
      if (head) observe(maps.number_spacing, { class: head.class, shape: head.shape }, p.ref);
      const spread = letterSpread(text);
      if (spread) observe(maps.letter_spread, { letters: spread.letters, gap: spread.gap }, p.ref);
      const box = paragraphBox(doc, sec, p);
      if (!box) return;
      const own = breaks(doc, box.kind, p);
      const before = blanksBefore(doc, box);
      // [hwpx-cowork] 2026-12-11 앞 글 문단과 이 문단 사이에 쪽 경계(쪽 나눔 없이) — result() 에서 쪽 채우기인지 가린다
      const crossBefore = box.kind === 'body' && !own && !before.breakBlank && !before.edge && crosses(box.items[box.index - before.count - 1], p);
      // 그 문단에 쪽 나눔이 걸렸으면 앞 빈 문단은 앞 쪽 끝이라 이 문단의 간격이 아니다 — 맨 처음처럼 뺀다
      if (before.edge || own) edges.blank_before++;
      else if (crossBefore) held.before.push({ p, before });
      else {
        observe(maps.blank_before, before.count, p.ref);
        shapes(maps.blank_before_shape, before.blanks);
      }
      if (box.kind === 'body') {
        // 문서 맨 첫 본문(구역 0 의 첫 글 문단)은 새 쪽인지 판단할 수 없다
        if (before.edge && box.section === 0) edges.new_page++;
        else if (!crossBefore) observe(maps.new_page, own ? 'page_break' : before.breakBlank ? 'blank_page_break' : before.edge ? 'section' : 'none', p.ref);
      }
      const after = blanksAfter(doc, box);
      // 뒤 빈 문단 덩이 다음 글 문단(빈 문단에 걸린 쪽 나눔·제 쪽 나눔이면 그 나눔이 새 쪽 — 쪽 채우기가 아니다)
      const next = after.edge ? null : box.items[box.index + after.count + 1];
      const crossAfter = box.kind === 'body' && next && !blankParagraph(next) && !breaks(doc, box.kind, next) && crosses(p, next);
      if (after.edge) edges.blank_after++;
      else if (crossAfter) held.after.push({ p, after });
      else {
        observe(maps.blank_after, after.count, p.ref);
        shapes(maps.blank_after_shape, after.blanks);
      }
    },
    result() {
      // [hwpx-cowork] 2026-12-11 쪽 경계가 걸린 자리 — 보통 빈 문단 수(경계 밖 자리의 최빈값)와 견준다
      const usualBefore = modeValue(maps.blank_before), usualAfter = modeValue(maps.blank_after);
      const filler = (count, usual) => count >= 2 && count > (usual ?? 0);
      for (const { p, before } of held.before) {
        if (filler(before.count, usualBefore)) { observe(maps.new_page, 'blank_fill', p.ref); edges.blank_before++; fill.page_fill++; }
        else {
          edges.new_page++;
          if (!before.count) edges.blank_before++;
          else { observe(maps.blank_before, before.count, p.ref); shapes(maps.blank_before_shape, before.blanks); }
        }
      }
      for (const { p, after } of held.after) {
        if (filler(after.count, usualAfter)) { edges.blank_after++; fill.page_fill_after++; }
        else if (!after.count) edges.blank_after++;
        else { observe(maps.blank_after, after.count, p.ref); shapes(maps.blank_after_shape, after.blanks); }
      }
      held.before.length = 0; held.after.length = 0;
      const filled = Object.fromEntries(Object.entries(fill).filter(([, n]) => n > 0));
      return { ...Object.fromEntries(SPACING_KEYS.map((k) => [k, summary(maps[k])])), edges: { ...edges, ...filled } };
    },
  };
}
