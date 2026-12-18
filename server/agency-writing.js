import { z } from 'zod';
import { analyzeWritingSample, compareAgencyProfiles, terminalWritingPunctuation, WRITING_INDENT, WRITING_PUNCTUATION } from '../engine/agency/profile.js';
import { combineDateFormats, isDateFormat, renderAgencyDate } from '../engine/agency/date-format.js';
import { agencySlotParagraphRefs } from '../engine/agency/field-slots.js';
import { letterSpread, NEW_PAGE_VALUES, numberHead, numberKind, shownNumber, shownShape, shownSpread, visibleSpace } from '../engine/agency/spacing.js';
import { normNotes } from '../engine/captions-notes.js';
import { DateValue, selectAgencyExample, slotsForExample } from './agency-example.js';
import { openSkillArchive } from './skill-archive.js';
import { ServiceError } from './service-error.js';
import { quote, someOf, withWhere } from '../engine/errors.js';

const roleName = z.string().trim().min(1).max(60).regex(/^[^{}<>\x00-\x1f]+$/u);
const example = z.number().int().min(1).max(5);
const ref = z.string().regex(/^s\d+\/p\d+(?:\/n\d+)*$/u);
const sample = z.object({ example: example.optional(), at: z.array(ref).min(1).max(50) }).strict();
// [hwpx-cowork] 2026-12-11 레인 W: 작성 관례 역할 20 → 200(역할 스타일 한도와 같게 — server/agency-skill.js STYLES_MAX, 30쪽 공고문 학습에서 23~28개)
export const WRITING_ROLES_MAX = 200;
export const WritingRolesArg = z.array(z.object({ name: roleName, samples: z.array(sample).min(1).max(5) }).strict()).max(WRITING_ROLES_MAX).optional();
// [hwpx-cowork] 2026-12-09 새 항목: 새 쪽(page_break)·앞뒤 빈 문단(blank_lines)·번호 꼴(number_spacing)·글자 벌림(letter_spread) — engine/agency/spacing.js 가 센 근거로
const TEXT_FIELDS = ['leading_whitespace', 'terminal_punctuation'];
const SPACING_FIELDS = ['page_break', 'blank_lines', 'number_spacing', 'letter_spread'];
const selectable = [...TEXT_FIELDS, ...SPACING_FIELDS];
const subject = { leading_whitespace: '앞 공백', terminal_punctuation: '끝 문장부호', literal_start: '글머리',
  automatic_heading: '자동 번호', sentence_endings: '문장 끝맺음', date_formats: '날짜 표기' };
const fieldLabel = { ...subject, page_break: '새 쪽', blank_lines: '앞뒤 빈 문단', number_spacing: '번호 꼴', letter_spread: '글자 벌림' };
export const WritingNoteRef = z.object({ attachment_id: z.string().min(1).max(64), role: roleName, example: example.optional() }).strict();
const dateMarker = z.object({ find: z.string().regex(/^\{\{[^{}<>\x00-\x1f]{1,30}\}\}$/u), date: DateValue }).strict();
// [hwpx-cowork] 2026-12-09 insert 문단의 writing 은 attachment_id 를 생략할 수 있다(문서에 지정한 기관 서식 skill 첨부로 채운다 — 표 꼴 look 과 같은 규칙)
export const WritingRef = WritingNoteRef.extend({
  attachment_id: z.string().min(1).max(64).optional(),
  fields: z.array(z.enum(selectable)).min(1).max(selectable.length).optional(),
  dates: z.array(dateMarker).min(1).max(30).optional(),
});

// [hwpx-cowork] 2026-12-11 pagesOf(예시 번호) = 그 예시의 쪽 배치(server/agency-pages.js examplePages — 없으면 null, 예전처럼 빈 문단 수로 센다)
export function learnWritingRoles(primary, extras, specs, slots, pagesOf = () => null) {
  const names = new Set();
  // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 역할·어느 samples 항목인지
  return specs.map(({ name, samples }) => {
    if (names.has(name)) throw new ServiceError('DUPLICATE_NAME', `작성 관례 역할 이름이 겹칩니다 — writing_roles 의 ${quote(name)} 이 두 번 있습니다`);
    names.add(name);
    const numbers = new Set();
    const observed = samples.map(({ example = 1, at }, j) => {
      if (numbers.has(example)) throw new ServiceError('BAD_ARGS', `한 작성 관례 역할의 같은 예시 문단들은 at 하나에 모으세요 — writing_roles ${quote(name)} 의 samples[${j}] 가 앞 항목과 같은 예시 ${example}`);
      numbers.add(example);
      try {
        const doc = selectAgencyExample(primary, extras, { example });
        const slotRefs = agencySlotParagraphRefs(doc, slotsForExample(slots, example));
        return { example, ...analyzeWritingSample(doc, at, { slotRefs, pages: pagesOf(example) }) };
      } catch (e) { throw withWhere(e, `writing_roles ${quote(name)} samples[${j}](예시 ${example})`); }
    });
    return { name, samples: observed, comparison: compareAgencyProfiles(observed.map(s => ({ n: s.example, conventions: s.conventions }))).conventions };
  });
}

// ── 간격·공백 근거(묶음의 선택 칸 samples[].spacing — 없는 옛 묶음은 이 기능이 꺼진 것처럼 조용하다) ──
const count = z.number().int().min(0).max(100000);
const modeOf = value => z.object({ observations: count, distinct: count, items: z.array(z.object({ value, count: count.min(1), from: ref })).max(6) });
const shapeValue = z.object({
  size_pt: z.number().positive().max(4096).optional(),
  line_spacing: z.object({ type: z.string().max(20), value: z.number().finite() }).strict().optional(),
  style: z.string().max(160).optional(),
}).strict();
const SPACING_SCHEMA = {
  new_page: modeOf(z.enum(NEW_PAGE_VALUES)),
  blank_before: modeOf(z.number().int().min(0).max(10000)),
  blank_after: modeOf(z.number().int().min(0).max(10000)),
  blank_before_shape: modeOf(shapeValue),
  blank_after_shape: modeOf(shapeValue),
  number_spacing: modeOf(z.object({ class: z.string().min(1).max(4), shape: z.string().max(40).refine(s => s.split('#').length === 2) }).strict()),
  letter_spread: modeOf(z.object({ letters: z.number().int().min(2).max(8), gap: z.string().max(40).regex(/^[\t 　\u2007\u00A0]*$/u) }).strict()),
  style: modeOf(z.string().max(160)),
};
const valueKey = value => (value && typeof value === 'object' ? JSON.stringify(value) : String(value));

/** 고른 예시들의 간격 근거를 합친다 → { [칸]: { observations, complete(잘린 것 없음), items(값·수·근거 — 많은 차례) } } | null(근거 칸이 없는 예시가 있다 — 옛 묶음) */
export function spacingEvidence(samples) {
  if (!samples.length || samples.some(s => !s.spacing || typeof s.spacing !== 'object')) return null;
  return Object.fromEntries(Object.entries(SPACING_SCHEMA).map(([key, schema]) => {
    const merged = new Map();
    let observations = 0, complete = true;
    for (const s of samples) {
      const data = schema.safeParse(s.spacing[key]);
      if (!data.success) { complete = false; continue; }
      observations += data.data.observations;
      if (data.data.distinct !== data.data.items.length || data.data.items.reduce((n, x) => n + x.count, 0) !== data.data.observations) complete = false;
      for (const item of data.data.items) {
        const k = valueKey(item.value);
        if (merged.has(k)) merged.get(k).count += item.count;
        else merged.set(k, { ...item });
      }
    }
    return [key, { observations, complete, items: [...merged.values()].sort((a, b) => b.count - a.count) }];
  }));
}

const ratio = (item, ev) => `${item.count}/${ev.observations}`;
const pageWord = { page_break: '쪽 나눔', blank_page_break: '빈 문단에서 쪽 나눔', blank_fill: '빈 문단을 채워 쪽 넘김', section: '구역 시작', none: '새 쪽 아님' };
const shapeOf = ev => ev?.items[0] ? shownShape(ev.items[0].value) : '';
const blankShapeValue = ev => ev?.items[0]?.value ?? null;

/**
 * [hwpx-cowork] 2026-12-11 빈 문단 꼴을 글자 크기로 묶는다 — 예시는 빈 줄의 높이를 글자 크기로 정하고 줄 간격은 문단마다 조금씩 다르다(150%·157%…).
 * 꼴째(크기·줄 간격·스타일) 세면 근거가 갈려 보였다(30쪽 공고문 실험: 「- 세부」 앞 빈 문단 4pt 가 꼴째로는 4/15, 크기로는 20/28).
 * 값 = 가장 많은 크기와 그 크기 안에서 가장 많은 꼴(줄 간격·스타일), agree = 그 크기가 관찰의 2/3 이상. → { size_pt, line_spacing?, style?, count, observations, agree } | null
 */
export function blankSize(ev) {
  if (!ev?.observations) return null;
  const by = new Map();
  for (const item of ev.items || []) {
    const size = item.value?.size_pt;
    if (size == null) continue;
    const g = by.get(size) || { size, count: 0, top: null };
    g.count += item.count;
    if (!g.top || item.count > g.top.count) g.top = item;
    by.set(size, g);
  }
  const best = [...by.values()].sort((a, b) => b.count - a.count)[0];
  if (!best) return null;
  const { line_spacing, style } = best.top.value;
  return { size_pt: best.size, ...(line_spacing ? { line_spacing } : {}), ...(style ? { style } : {}), count: best.count, observations: ev.observations, agree: best.count * 3 >= ev.observations * 2 };
}
// [hwpx-cowork] 2026-12-11 레인 W: SKILL.md 의 횟수는 'N번 중 M번' 으로 — 예전 '2pt 2/3' 은 2⅔pt 로 읽힐 수 있었다(실험 8 점검 A3)
const timesText = (count, observations) => (count >= observations ? `${observations}번 모두` : `${observations}번 중 ${count}번`);
/** 빈 문단 꼴 근거(크기별) → [{ size, count }] 많은 차례 */
function sizeGroups(ev) {
  const by = new Map();
  for (const item of ev?.items || []) { const size = item.value?.size_pt; if (size != null) by.set(size, (by.get(size) || 0) + item.count); }
  return [...by].map(([size, count]) => ({ size, count })).sort((a, b) => b.count - a.count || a.size - b.size);
}

/**
 * 한 역할(고른 예시들)의 간격 기대 — 근거가 일치하는 것(관찰 1건 이상·값 하나)만 값으로, 갈리면 split 에 그 목록.
 * → { page, blankBefore, blankAfter, number(text), spread(text), style } | null(옛 묶음)
 */
export function spacingExpectations(samples) {
  const ev = spacingEvidence(samples);
  if (!ev) return null;
  const one = e => e.complete && e.items.length === 1 && e.observations >= 1 ? e.items[0] : null;
  const split = (e, word) => e.items.map(x => `${word(x.value)} ${ratio(x, e)}`).join(' · ');
  let page = null;
  if (ev.new_page.observations) {
    const newPage = new Set(ev.new_page.items.map(x => x.value !== 'none'));
    if (ev.new_page.complete && newPage.size === 1) {
      const want = [...newPage][0];
      const n = ev.new_page.items.reduce((s, x) => s + x.count, 0);
      page = { agree: true, want, label: `${n}/${ev.new_page.observations}`, single: ev.new_page.observations === 1,
        placement: ev.new_page.items.every(x => x.value === 'blank_page_break') ? 'blank' : 'self',
        section: ev.new_page.items.find(x => x.value === 'section')?.count ?? 0,
        // [hwpx-cowork] 2026-12-11 빈 문단을 채워 새 쪽으로 넘긴 예시 수 — 쓸 때는 쪽 나눔으로 넣는다(빈 문단을 채우지 않는다)
        fill: ev.new_page.items.find(x => x.value === 'blank_fill')?.count ?? 0,
        words: ev.new_page.items.map(x => `${pageWord[x.value]} ${x.count}`).join(' · ') };
    } else page = { agree: false, split: split(ev.new_page, v => pageWord[v]) };
  }
  const blanks = (key, shapeKey) => {
    const e = ev[key];
    if (!e.observations) return null;
    const hit = one(e);
    if (!hit) return { agree: false, split: split(e, v => `${v}개`) };
    const shapes = ev[shapeKey].observations ? ev[shapeKey] : ev[key === 'blank_before' ? 'blank_after_shape' : 'blank_before_shape'];
    // [hwpx-cowork] 2026-12-11 더할 빈 문단·맞출 빈 문단의 크기 = 크기로 묶은 근거(blankSize) — 꼴째 최빈값이 다른 크기면 그 크기의 꼴로
    const size = blankSize(shapes);
    const mode = blankShapeValue(shapes);
    const shape = size?.agree && mode?.size_pt !== size.size_pt ? { size_pt: size.size_pt, ...(size.line_spacing ? { line_spacing: size.line_spacing } : {}), ...(size.style ? { style: size.style } : {}) } : mode;
    return { agree: true, n: hit.value, label: ratio(hit, e), single: e.observations === 1, shape, shapeText: shape ? shownShape(shape) : shapeOf(shapes), size };
  };
  const number = text => {
    const head = numberHead(text);
    if (!head || !ev.number_spacing.observations) return head ? { head, none: true } : null;
    const same = ev.number_spacing.items.filter(x => numberKind(x.value) === head.kind);
    const total = same.reduce((s, x) => s + x.count, 0);
    if (!same.length) return { head, none: true };
    if (!ev.number_spacing.complete || same.length !== 1) {
      return { head, agree: false, split: same.map(x => `'${shownNumber(x.value)}' ${x.count}/${total}`).join(' · ') };
    }
    return { head, agree: true, value: same[0].value, label: `${same[0].count}/${total}`, single: total === 1 };
  };
  const spreads = ev.letter_spread.items.some(x => x.value.gap);
  const spread = text => {
    const cand = letterSpread(text);
    if (!cand || !ev.letter_spread.observations) return null;
    const same = ev.letter_spread.items.filter(x => x.value.letters === cand.letters);
    const total = same.reduce((s, x) => s + x.count, 0);
    // 벌리는 역할이 아니면(관찰이 모두 '벌림 없음') 이 글자 수의 근거가 없어도 알리지 않는다
    if (!same.length) return spreads ? { cand, none: true } : null;
    if (!ev.letter_spread.complete || same.length !== 1) return { cand, agree: false, split: same.map(x => `'${shownSpread(x.value)}' ${x.count}/${total}`).join(' · ') };
    return { cand, agree: true, value: same[0].value, label: `${same[0].count}/${total}`, single: total === 1 };
  };
  const style = one(ev.style)?.value ?? null;
  return { page, blankBefore: blanks('blank_before', 'blank_before_shape'), blankAfter: blanks('blank_after', 'blank_after_shape'), number, spread, style };
}

/** SKILL.md 역할 줄 꼬리 — 예시들을 합친 간격·공백 관찰(근거가 갈리면 갈린 대로). 없으면 '' */
function spacingLine(samples) {
  const ev = spacingEvidence(samples);
  if (!ev) return '';
  const bits = [];
  const np = ev.new_page;
  const fresh = np.items.filter(x => x.value !== 'none');
  if (fresh.length) {
    const n = fresh.reduce((s, x) => s + x.count, 0);
    const none = np.items.find(x => x.value === 'none');
    bits.push(`새 쪽 시작 ${n}/${np.observations}(${fresh.map(x => `${pageWord[x.value]} ${x.count}`).join(' · ')})${none ? ` · 새 쪽 아님 ${none.count}/${np.observations}` : ''}`);
  }
  for (const [key, shapeKey, word] of [['blank_before', 'blank_before_shape', '앞'], ['blank_after', 'blank_after_shape', '뒤']]) {
    const e = ev[key];
    if (!e.items.length || e.items.every(x => x.value === 0)) continue;
    const shapes = ev[shapeKey];
    // [hwpx-cowork] 2026-12-11 빈 문단 꼴은 크기로 묶어 보인다(blankSize — 줄 간격만 다른 꼴을 갈린 근거로 보이지 않게)
    const size = blankSize(shapes);
    const shape = size ? `(빈 문단 ${shownShape({ size_pt: size.size_pt, ...(size.line_spacing ? { line_spacing: size.line_spacing } : {}) })}${size.count < size.observations ? ` — ${timesText(size.count, size.observations)}` : ''})`
      : shapes.items[0] ? `(빈 문단 ${shownShape(shapes.items[0].value)}${shapes.items.length > 1 ? ` — ${timesText(shapes.items[0].count, shapes.observations)}` : ''})` : '';
    bits.push(`${word} 빈 문단 ${e.items.map((x, i) => `${x.value}개 ${ratio(x, e)}${i === 0 ? shape : ''}`).join(' · ')}`);
  }
  const ns = ev.number_spacing;
  if (ns.items.length) bits.push(`번호 꼴 ${ns.items.map(x => `'${shownNumber(x.value)}' ${ratio(x, ns)}`).join(' · ')}`);
  const ls = ev.letter_spread;
  if (ls.items.some(x => x.value.gap)) bits.push(`글자 벌림 ${ls.items.map(x => `${x.value.letters}글자 '${shownSpread(x.value)}' ${ratio(x, ls)}`).join(' · ')}`);
  return bits.join(' · ');
}

export function writingRoleLines(roles) {
  return roles.map(({ name, samples }) => {
    const evidence = samples.map(({ example, paragraphs, conventions }) => {
      const details = Object.entries(subject).flatMap(([key, label]) => {
        const { observations, items } = conventions[key];
        if (!items.length) return [];
        const [mode, next] = items;
        return [next?.count === mode.count ? `${label} 동률` : `${label} ${JSON.stringify(mode.value)} ${mode.count}/${observations}(${mode.from})`];
      });
      return `예시 ${example}(${paragraphs}문단)${details.length ? ' ' + details.join(' · ') : ''}`;
    });
    const spacing = spacingLine(samples);
    return `  · 「${name}」 ${evidence.join(' / ')}${spacing ? ` — 간격·공백(예시 합): ${spacing}` : ''}`;
  });
}
/**
 * [hwpx-cowork] 2026-12-11 SKILL.md 의 '빈 줄 크기' 줄 — 역할마다 그 앞 빈 줄의 크기. 예시의 빈 줄 높이는 다음 줄의 역할로 정해진다
 * (30쪽 공고문: ○ 앞 8pt 32/32 · ① 앞 4pt 33/33 · ※ 앞 1pt 15/16 — 쓰는 AI 가 8pt 빈 줄 하나로 모두 채워 쪽이 늘었다).
 * 레인 W(같은 날 실험 8 점검 A3): 크기가 하나뿐이어도·근거가 갈려도 늘 적는다 — 갈리면 다수 크기를 'N번 중 M번' 과 나머지 크기로(예전에는 일치한 역할만 적어
 * 「본문 하위 설명」(4pt 2·15pt 2)이 빠졌고 쓰는 AI 가 다른 역할의 8pt 를 넓혀 썼다). 적히지 않은 역할 앞 빈 줄의 기본(바탕글 빈 문단)과 빈 줄을 두지 않는 자리
 * (engine/agency/spacing.js 가 세지 않은 자리 — 새 쪽 맨 위·표 칸·글상자의 첫 줄), 쪽 채우기 대신 쪽 나눔을 함께 적는다. → 글(여러 줄) | ''(앞 빈 줄 관찰이 없다)
 */
export function blankSizeLine(roles, styles = []) {
  const roleStyles = new Set((styles || []).map(x => x?.name).filter(Boolean));
  const rows = [];
  for (const { name, samples } of roles) {
    const ev = spacingEvidence(samples);
    if (!ev || !ev.blank_before.items.some(x => x.value > 0)) continue;
    const groups = sizeGroups(ev.blank_before_shape);
    // 역할 이름과 스타일 이름이 다르면 스타일 이름도(쓰는 AI 는 「이름」을 스타일로 찾는다)
    const style = ev.style.items[0]?.value;
    if (groups.length) rows.push({ name, style: style && style !== name && roleStyles.has(style) ? style : null, groups, observations: groups.reduce((n, g) => n + g.count, 0) });
  }
  if (!rows.length) return '';
  const rowText = ({ name, style, groups: [top, ...rest], observations }) => `「${name}」${style ? `(스타일 「${style}」)` : ''} 앞 ${top.size}pt(${timesText(top.count, observations)}${rest.length ? ` — 그 밖 ${rest.map(g => `${g.size}pt ${g.count}번`).join(' · ')}` : ''})`;
  return [
    `- 빈 줄 크기(예시에서 센 값 — 빈 줄의 높이는 다음 줄의 역할로 정해진다): ${rows.map(rowText).join(' · ')}. 근거가 갈린 역할은 앞의 다수 크기로 쓴다. 여기 없는 역할 앞 빈 줄은 기본이 바탕글 빈 문단이다.`,
    "  · 넣는 길: {text:'', style:<그 크기의 빈 줄 스타일>} 또는 {text:'', format:{char:{sizePt:n}}} 로 직접 넣어도 되고, 역할 문단에 writing:{role} 을 주면 서버가 모자란 수만큼 그 크기로 더한다 — 어느 길이든 결과는 같다.",
    '  · 앞 빈 줄 없이 시작하는 자리: 새 쪽 맨 위(쪽 나눔·구역 시작 바로 뒤)와 표 칸·글상자의 첫 줄 — 예시도 그 자리의 빈 줄은 세지 않았다. 글 흐름으로 쪽 경계에 걸린 빈 줄은 보통 간격 그대로 둔다(쪽 나눔이 아니다). 다음 글을 새 쪽에서 시작하려면 빈 줄을 채우는 대신 쪽 나눔(format:{paragraph:{pageBreakBefore:true}})을 쓴다.',
  ].join('\n');
}
/**
 * [hwpx-cowork] 2026-12-11 레인 W — 예시 문단(다수)의 스타일이 이번 skill 의 역할 스타일(styles 이름)이 아닌 작성 관례 역할 → [{ name, style }]
 * (실험 8: 한도 때문에 스타일 8개를 빼고 저장해 역할 3개가 짝 스타일 없이 남았고, 쓰는 AI 는 그 셋을 0번 썼다). 간격 근거가 없는 옛 꼴은 세지 않는다
 */
export function rolesWithoutStyle(roles, styles = []) {
  const names = new Set((styles || []).map(x => x?.name).filter(Boolean));
  // [hwpx-cowork] 2026-12-12 표본 문단이 어느 스타일의 정의 문단(styles[].from — 같은 예시)이면 그 역할의 스타일이 있다: 스타일 이름에 skill 이름을 붙인 학습
  // (역할 「사업개요 항목」 ↔ 스타일 「행안부예시8 사업개요 항목」 — 실험 8 저장 호출을 다시 내 보니 역할 20개 가운데 17개가 '고를 스타일이 없다'로 잘못 알려졌다)
  const defined = new Set((styles || []).filter(x => typeof x?.from === 'string').map(x => `${Number(x.example) || 1}\u0000${x.from}`));
  const out = [];
  for (const role of roles || []) {
    const ev = spacingEvidence(role.samples || []);
    if (!ev?.style?.observations) continue;
    const top = ev.style.items[0]?.value;
    if (names.has(top) || names.has(role.name)) continue;
    if ((role.samples || []).some(s => (s.at || []).some(ref => defined.has(`${Number(s.example) || 1}\u0000${ref}`)))) continue;
    out.push({ name: role.name, style: top || null });
  }
  return out;
}
/** [hwpx-cowork] 2026-12-11 빈 문단을 채워 쪽을 넘긴 새 쪽 시작(blank_fill)을 본 역할이 있는가(SKILL.md 의 안내 줄) */
export const hasPageFill = roles => roles.some(role => role.samples.some(s => s.spacing?.new_page?.items?.some?.(x => x.value === 'blank_fill')));
/** 역할들 가운데 간격·공백 관찰이 하나라도 있는가(SKILL.md 의 안내 줄을 붙일지) */
export const hasSpacingLines = roles => roles.some(role => spacingLine(role.samples));

const sampleCount = z.number().int().min(0).max(50);
// [hwpx-cowork] 2026-12-09 spacing = 간격·공백 관찰(선택 칸 — 옛 묶음에는 없다. 쓸 때 칸마다 따로 검사한다)
const storedSample = z.object({ example, at: z.array(ref).min(1).max(50), paragraphs: sampleCount, dated_paragraphs: sampleCount.optional(), conventions: z.object({
  leading_whitespace: z.unknown(), terminal_punctuation: z.unknown(), date_formats: z.unknown(),
}), spacing: z.record(z.string(), z.unknown()).optional() }).refine(s => new Set(s.at).size === s.at.length && s.paragraphs <= s.at.length && (s.dated_paragraphs ?? 0) <= s.paragraphs);
const storedRoles = z.array(z.object({ name: roleName, samples: z.array(storedSample).min(1).max(5) })
  .refine(role => new Set(role.samples.map(s => s.example)).size === role.samples.length)).max(WRITING_ROLES_MAX)
  .refine(roles => new Set(roles.map(role => role.name)).size === roles.length);
const mode = value => z.object({ observations: sampleCount, distinct: sampleCount, items: z.array(z.object({ value, count: sampleCount, from: ref })).max(6) });
const modeSchema = {
  leading_whitespace: mode(z.string().max(32).refine(value => WRITING_INDENT.exec(value)[0] === value)),
  terminal_punctuation: mode(z.string().max(1).refine(value => WRITING_PUNCTUATION.exec(value)?.[0] === value)),
};
const storedDates = z.object({
  observations: z.number().int().min(1).max(300), distinct: z.number().int().min(1).max(6),
  items: z.array(z.object({ value: z.string().refine(isDateFormat), count: sampleCount.min(1), from: ref })).min(1).max(6),
});

function validatedRoles(input) {
  const roles = storedRoles.safeParse(input ?? []);
  if (!roles.success) {
    const issue = roles.error.issues[0];
    throw new ServiceError('SKILL_RESOURCE', `기관 서식 묶음의 작성 관례 자료가 올바르지 않습니다 — manifest writing_roles${issue?.path?.length ? `.${issue.path.join('.')}` : ''}: ${issue?.message || '꼴이 다릅니다'} (skill_update 에 writing_roles 를 주어 다시 배우면 새로 적힌다)`);
  }
  return roles.data;
}

export function retainedWritingSpecs(input) {
  return validatedRoles(input).map(({ name, samples }) => ({ name, samples: samples.map(({ example, at }) => ({ example, at })) }));
}

function selectedSamples(roles, { role, example }) {
  const spec = roles.find(x => x.name === role);
  // [hwpx-cowork] 2026-12-11 오류 자리 — 받은 역할·예시와 있는 것
  if (!spec) throw new ServiceError('NO_WRITING_ROLE', `첨부 묶음에 지정한 작성 관례 역할이 없습니다 — 받은 role ${quote(role)} · 있는 역할: ${someOf(roles.map(x => x.name), 12, n => quote(n)) || '(없음)'}`);
  const samples = example == null ? spec.samples : spec.samples.filter(x => x.example === example);
  if (!samples.length) throw new ServiceError('NO_EXAMPLE', `그 작성 역할의 지정된 예시가 없습니다 — ${quote(role)} 에 example:${example} 이 없습니다(있는 예시: ${spec.samples.map(x => x.example).join(', ')})`);
  return samples;
}

// [hwpx-cowork] 2026-12-11 오류 자리 — 무엇이 모자랐는지(어느 예시의 관찰이 어떻게 갈렸는지)를 detail 로 함께 싣는다(선택 — 옛 부르는 곳은 그대로)
function noEvidence(role, field, detail = '') {
  return new ServiceError('WRITING_EVIDENCE', '「' + role + '」의 ' + fieldLabel[field] + '는 일치하는 근거가 부족합니다. 근거가 있는 예시 또는 항목을 지정하세요' + (detail ? ` — ${detail}` : ''));
}
const shownValue = v => JSON.stringify(v);
/** 한 예시의 관찰이 왜 근거가 되지 못했는지(selectedRules·selectedDateFormat 의 조건과 같은 차례) */
function sampleWhy(s, data) {
  const head = `예시 ${s.example}(${s.paragraphs ?? 0}문단)`;
  if (!data?.success) return `${head}: 이 항목의 관찰 기록이 없습니다`;
  if (!s.paragraphs) return `${head}: 근거 문단이 없습니다`;
  const { observations, distinct, items } = data.data;
  if (distinct !== 1 || items.length !== 1) return `${head}: 값이 ${distinct}가지로 갈립니다(${items.map(x => `${shownValue(x.value)} ${x.count}문단 ${x.from}`).join(' · ')})`;
  if (observations !== s.paragraphs) return `${head}: ${observations}문단에서만 관찰됩니다`;
  if (items[0].count === s.paragraphs) return `${head}: 관찰 근거 문단 ${items[0].from} 이 그 예시의 at 밖입니다(다시 배우면 새로 센다)`;
  return `${head}: ${items[0].count}문단만 ${shownValue(items[0].value)}`;
}

function selectedRules(samples, { role, fields = TEXT_FIELDS }) {
  return Object.fromEntries([...new Set(fields)].map(field => {
    const values = new Set();
    let count = 0;
    for (const s of samples) {
      const data = modeSchema[field].safeParse(s.conventions[field]);
      if (!data.success || !s.paragraphs || data.data.observations !== s.paragraphs || data.data.distinct !== 1 || data.data.items.length !== 1) throw noEvidence(role, field, sampleWhy(s, data));
      const [mode] = data.data.items;
      if (mode.count !== s.paragraphs || !s.at.includes(mode.from)) throw noEvidence(role, field, sampleWhy(s, data));
      values.add(mode.value);
      count += s.paragraphs;
    }
    if (values.size !== 1) throw noEvidence(role, field, `예시마다 값이 다릅니다(${[...values].map(shownValue).join(' · ')})`);
    if (count < 2) throw noEvidence(role, field, `근거 문단이 ${count}개뿐입니다(2개 이상일 때 적용)`);
    return [field, values.values().next().value];
  }));
}

function selectedDateFormat(samples, role) {
  const shapes = [];
  let count = 0;
  for (const sample of samples) {
    const evidence = storedDates.safeParse(sample.conventions.date_formats);
    if (!evidence.success || !sample.dated_paragraphs) throw noEvidence(role, 'date_formats', `예시 ${sample.example}: 날짜가 든 근거 문단이 없습니다`);
    const { distinct, items, observations } = evidence.data;
    if (distinct !== items.length || observations < sample.dated_paragraphs || observations !== items.reduce((n, item) => n + item.count, 0)
      || items.some(item => item.count > sample.dated_paragraphs || !sample.at.includes(item.from))) throw noEvidence(role, 'date_formats', `예시 ${sample.example}: 날짜 관찰 기록이 맞지 않습니다(다시 배우면 새로 센다)`);
    shapes.push(...items.map(item => item.value));
    count += sample.dated_paragraphs;
  }
  const format = combineDateFormats(shapes);
  if (!format) throw noEvidence(role, 'date_formats', `날짜 꼴이 갈립니다(${[...new Set(shapes)].map(shownValue).join(' · ')})`);
  if (count < 2) throw noEvidence(role, 'date_formats', `날짜가 든 근거 문단이 ${count}개뿐입니다(2개 이상일 때 적용)`);
  return format;
}

function inputParagraph(paragraph) {
  const chunks = paragraph.runs || [{ text: paragraph.text ?? '' }];
  const original = chunks.map(run => run.text).join('');
  if (!original.trim() || /[\r\n]/u.test(original) || (paragraph.text != null && paragraph.text !== original)) {
    // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 조건에 걸렸는지
    const why = !original.trim() ? '글이 비었습니다' : /[\r\n]/u.test(original) ? `글에 줄바꿈이 있습니다(${quote(original)}) — 문단마다 paragraphs 항목 하나`
      : `text ${quote(paragraph.text)} 와 runs 를 이은 글 ${quote(original)} 이 다릅니다`;
    throw new ServiceError('BAD_WRITING_TEXT', `writing에는 한 문단의 새 글을 주세요. text와 runs를 함께 주면 글이 같아야 합니다 — ${why}`);
  }
  return { chunks, original };
}

function fillWritingDates(paragraph, dates, format) {
  const { chunks, original } = inputParagraph(paragraph);
  const values = new Map(dates.map(({ find, date }) => [find, renderAgencyDate(date, format)]));
  if (values.size !== dates.length) {
    const seen = new Set(); const twice = dates.map(d => d.find).filter(f => (seen.has(f) ? true : (seen.add(f), false)));
    throw new ServiceError('BAD_WRITING_TEXT', `같은 날짜 표시는 한 번만 지정하세요 — dates 에 ${someOf([...new Set(twice)], 4, f => quote(f))} 가 두 번 있습니다`);
  }
  const used = new Set(), edits = [];
  for (const match of original.matchAll(/\{\{[^{}\r\n]+\}\}/gu)) {
    if (!values.has(match[0])) continue;
    used.add(match[0]);
    edits.push({ start: match.index, end: match.index + match[0].length, text: values.get(match[0]) });
  }
  if (used.size !== values.size) {
    const lost = [...values.keys()].filter(f => !used.has(f));
    throw new ServiceError('BAD_WRITING_TEXT', `새 글에서 지정한 날짜 표시를 찾지 못했습니다 — dates 의 ${someOf(lost, 4, f => quote(f))} 가 글 ${quote(original, 60)} 에 없습니다(글에 그 표시를 그대로 넣는다)`);
  }
  let offset = 0, position = 0;
  const runs = chunks.map(run => {
    const start = offset;
    offset += run.text.length;
    let cursor = start, text = '';
    while (edits[position]?.start < offset) {
      const edit = edits[position];
      if (edit.start >= start) text += run.text.slice(cursor - start, edit.start - start) + edit.text;
      cursor = Math.min(edit.end, offset);
      if (edit.end > offset) break;
      position++;
    }
    return { ...run, text: text + run.text.slice(cursor - start) };
  });
  return { ...paragraph, text: runs.map(run => run.text).join(''), ...(paragraph.runs ? { runs } : {}) };
}

/**
 * [hwpx-cowork] 2026-12-09 글의 공백만 바꾸는 편집 — text[start,end) 와 target 은 공백 아닌 글자가 차례까지 같고 공백만 다르다(번호 꼴·글자 벌림).
 * 공백 덩어리마다 다르면 그 자리만 바꾼다 → [{ start, end, text }] | null(글자가 다르다). 글자는 건드리지 않으므로 runs 의 글자 모양 경계가 그대로다
 */
function gapEdits(text, start, end, target) {
  const pieces = s => { const out = []; for (const m of s.matchAll(/([\t 　\u2007\u00A0]*)([^\t 　\u2007\u00A0]|$)/gu)) { out.push(m); if (!m[2]) break; } return out; };
  const a = pieces(text.slice(start, end)), b = pieces(target);
  if (a.length !== b.length || a.some((m, i) => m[2] !== b[i][2])) return null;
  return a.flatMap((m, i) => m[1] === b[i][1] ? [] : [{ start: start + m.index, end: start + m.index + m[1].length, text: b[i][1] }]);
}
/** 편집들을 runs 조각 경계를 지키며 넣는다(새 글은 바뀌는 자리의 첫 글자 조각에, 글 끝이면 앞 조각에) */
function editRuns(paragraph, edits) {
  if (!edits.length) return paragraph;
  const { chunks, original } = inputParagraph(paragraph);
  const owner = [];
  chunks.forEach((run, i) => { for (let k = 0; k < run.text.length; k++) owner.push(i); });
  const parts = chunks.map(() => '');
  let pos = 0;
  for (const e of [...edits].sort((x, y) => x.start - y.start)) {
    for (; pos < e.start; pos++) parts[owner[pos]] += original[pos];
    parts[owner[e.start] ?? owner[e.start - 1] ?? 0] += e.text;
    pos = Math.max(pos, e.end);
  }
  for (; pos < original.length; pos++) parts[owner[pos]] += original[pos];
  const runs = chunks.map((run, i) => ({ ...run, text: parts[i] })).filter(run => run.text);
  return { ...paragraph, text: runs.map(run => run.text).join(''), ...(paragraph.runs ? { runs } : {}) };
}

function writeParagraph(paragraph, rules) {
  const { chunks, original } = inputParagraph(paragraph);
  let prefix = rules.leading_whitespace ?? '';
  const trim = rules.leading_whitespace == null ? 0 : WRITING_INDENT.exec(original)[0].length;
  const mark = terminalWritingPunctuation(original) ? '' : rules.terminal_punctuation ?? '';
  const end = original.trimEnd().length;
  let cursor = 0;
  const runs = chunks.flatMap(run => {
    const start = cursor;
    cursor += run.text.length;
    const from = Math.max(0, trim - start);
    const offset = end - start;
    const rest = mark && end > start && end <= cursor ? run.text.slice(from, offset) + mark + run.text.slice(offset) : run.text.slice(from);
    if (!rest) return [];
    const text = prefix + rest;
    prefix = '';
    return [{ ...run, text }];
  });
  const text = runs.map(run => run.text).join('');
  if (text.length > 200000) throw new ServiceError('BAD_WRITING_TEXT', '작성 관례를 적용한 문단이 200,000자를 넘습니다');
  const { writing, ...out } = paragraph;
  return { ...out, text, ...(paragraph.runs ? { runs } : {}) };
}

/**
 * [hwpx-cowork] 2026-12-09 글 속 공백 꼴(번호 꼴·글자 벌림)을 맞춘다 — 근거가 일치하면 바꾸고, 갈리거나 그 꼴의 근거가 없으면 그대로 두고 알린다.
 * strict(fields 에 적은 항목)면 근거가 모자랄 때 오류. → { paragraph, phrases }
 */
function respaceText(paragraph, exp, { role, number, spread, strict }) {
  const phrases = [];
  let out = paragraph;
  const { original } = inputParagraph(out);
  if (number) {
    const n = exp.number(original);
    if (n && !n.agree) {
      if (strict.has('number_spacing')) throw noEvidence(role, 'number_spacing', n.none ? `이 번호 꼴('${shownNumber({ class: n.head.class, shape: n.head.shape })}')의 관찰이 예시에 없습니다` : `예시마다 다릅니다(${n.split})`);
      phrases.push(n.none ? `번호 꼴 — 이 꼴('${shownNumber({ class: n.head.class, shape: n.head.shape })}')의 근거가 없어 그대로 두었습니다`
        : `번호 꼴 — 예시마다 다릅니다(${n.split}), 그대로 두었습니다`);
    } else if (n) {
      const target = n.value.shape.replace('#', n.head.number);
      const edits = gapEdits(original, n.head.start, n.head.end, target);
      if (edits?.length) { out = editRuns(out, edits); phrases.push(`번호 꼴 '${shownNumber(n.value)}'(${n.label}${n.single ? ' — 근거 1건' : ''})으로 바꿈`); }
    } else if (strict.has('number_spacing') && numberHead(original)) throw noEvidence(role, 'number_spacing', '예시에 번호 꼴 관찰이 없습니다');
  }
  if (spread) {
    const text = inputParagraph(out).original;
    const s = exp.spread(text);
    if (s && !s.agree) {
      if (strict.has('letter_spread')) throw noEvidence(role, 'letter_spread', s.none ? `${s.cand.letters}글자 벌림의 관찰이 예시에 없습니다` : `예시마다 다릅니다(${s.split})`);
      phrases.push(s.none ? `글자 벌림 — ${s.cand.letters}글자의 근거가 없어 그대로 두었습니다` : `글자 벌림 — 예시마다 다릅니다(${s.split}), 그대로 두었습니다`);
    } else if (s) {
      const letters = s.cand.positions.map(p => String.fromCodePoint(text.codePointAt(p)));
      const target = letters.join(s.value.gap);
      const end = s.cand.positions.at(-1) + letters.at(-1).length;
      const edits = gapEdits(text, s.cand.positions[0], end, target);
      if (edits?.length) { out = editRuns(out, edits); phrases.push(`글자 벌림 '${shownSpread(s.value)}'(${s.label}${s.single ? ' — 근거 1건' : ''})으로 바꿈`); }
    } else if (strict.has('letter_spread') && letterSpread(text)) throw noEvidence(role, 'letter_spread', '예시에 글자 벌림 관찰이 없습니다');
  }
  return { paragraph: out, phrases };
}

async function readRoles(service, id, aid, user) {
  service.assertDocRead(id, user);
  const { bytes, entry } = await service.getAttachment(id, aid);
  // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 첨부인지
  if (!/\.skill$/iu.test(entry.name)) throw new ServiceError('SKILL_RESOURCE', `작성 관례가 든 .skill 첨부를 주세요 — attachment_id ${aid} 는 ${quote(entry.name)}`);
  const archive = await openSkillArchive(bytes, { bounded: true });
  let manifest;
  try { manifest = JSON.parse((await archive.read('agency/manifest.json')).text); }
  catch { throw new ServiceError('SKILL_RESOURCE', `기관 서식 묶음의 작성 관례 자료를 읽지 못했습니다 — 첨부 ${aid}(${quote(entry.name)})에 agency/manifest.json 이 없거나 읽을 수 없습니다`); }
  if (manifest?.kind !== 'agency') throw new ServiceError('SKILL_RESOURCE', `기관 서식 묶음이 필요합니다 — 첨부 ${aid}(${quote(entry.name)})는 기관 서식 묶음이 아닙니다`);
  return validatedRoles(manifest.writing_roles);
}

/**
 * insert 문단의 writing·table 의 notes_writing 을 푼다(문서를 보기 전 — 글만). 앞뒤 빈 문단·쪽 나눔은 문서 이웃을 봐야 해서 plans 에 남겨
 * server/agency-spacing.js layoutWritingOps 가 문서를 읽은 뒤 맞춘다.
 * → { errors:[{index,error}], plans: Map(새 문단 객체 → 계획), check: null | { roleOf(style) } — 문서에 지정한 skill 의 역할 ↔ 스타일(writing 없이 넣은 문단 견주기) }
 * assignedAid(): 문서에 지정한 기관 서식 skill 의 첨부 aid(없으면 null)
 */
export async function resolveWritingOps(service, id, ops, user, { assignedAid = () => null } = {}) {
  const cache = new Map(), errors = [], plans = new Map(), formatPlans = [];
  let assigned;
  const aidOf = value => {
    if (value != null) return String(value);
    if (assigned === undefined) { try { assigned = assignedAid() ?? null; } catch { assigned = null; } }
    if (assigned == null) throw new ServiceError('BAD_ARGS', 'writing 의 attachment_id(.skill 첨부)가 필요합니다 — 이 문서에는 지정한 기관 서식 skill 이 없습니다');
    return String(assigned);
  };
  // 같은 첨부의 읽기 실패는 op 마다 새 오류 객체로 — 문단 자리(withWhere)를 붙여도 다른 op 의 글에 섞이지 않게(2026-12-11)
  const fresh = e => (e && typeof e === 'object' && e.code ? Object.assign(Object.create(Object.getPrototypeOf(e)), e, { message: e.message, name: e.name, stack: e.stack }) : e);
  const rolesOf = aid => {
    if (!cache.has(aid)) cache.set(aid, readRoles(service, id, aid, user));
    return cache.get(aid).catch(e => { throw fresh(e); });
  };
  const samplesOf = async choice => selectedSamples(await rolesOf(aidOf(choice.attachment_id)), choice);
  for (const { name, index, op } of ops) {
    try {
      if (name === 'insert' && op.paragraphs?.some(p => p.writing)) {
        const paragraphs = [];
        for (const [k, paragraph] of op.paragraphs.entries()) {
          const writing = paragraph.writing;
          if (!writing) { paragraphs.push(paragraph); continue; }
          // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 문단(paragraphs[k])의 writing 인지
          try {
            const samples = await samplesOf(writing);
            const withDates = writing.dates ? fillWritingDates(paragraph, writing.dates, selectedDateFormat(samples, writing.role)) : paragraph;
            // fields 를 적으면 그 항목은 엄격하게(근거가 모자라면 오류), 생략하면 근거가 일치하는 항목만 적용하고 나머지는 영수증 notes 로(2026-12-09 — 예전에는 생략해도 오류)
            const strict = new Set(writing.fields ?? []);
            const fields = new Set(writing.fields ?? (writing.dates ? [] : selectable));
            const phrases = [];
            const rules = {};
            for (const field of TEXT_FIELDS.filter(f => fields.has(f))) {
              try { Object.assign(rules, selectedRules(samples, { role: writing.role, fields: [field] })); }
              catch (error) {
                if (error?.code !== 'WRITING_EVIDENCE' || strict.has(field)) throw error;
                phrases.push(`${fieldLabel[field]} — 일치하는 근거가 부족해 그대로 두었습니다`);
              }
            }
            const exp = SPACING_FIELDS.some(f => fields.has(f)) ? spacingExpectations(samples) : null;
            // 옛 묶음(간격 근거 칸이 없다): 생략하면 조용히, 적었으면 근거 없음 오류
            if (!exp) { const asked = SPACING_FIELDS.find(f => strict.has(f)); if (asked) throw noEvidence(writing.role, asked, '이 묶음에는 간격·공백 근거가 없습니다(옛 묶음 — skill_update 로 writing_roles 를 다시 배우면 생긴다)'); }
            let text = withDates;
            if (exp) {
              const r = respaceText(withDates, exp, { role: writing.role, number: fields.has('number_spacing'), spread: fields.has('letter_spread'), strict });
              text = r.paragraph; phrases.push(...r.phrases);
              if (strict.has('page_break') && !exp.page?.agree) throw noEvidence(writing.role, 'page_break', exp.page ? `예시마다 다릅니다(${exp.page.split})` : '예시에 새 쪽 관찰이 없습니다');
              if (strict.has('blank_lines') && !exp.blankBefore?.agree && !exp.blankAfter?.agree) {
                const split = [exp.blankBefore?.split && `앞 ${exp.blankBefore.split}`, exp.blankAfter?.split && `뒤 ${exp.blankAfter.split}`].filter(Boolean);
                throw noEvidence(writing.role, 'blank_lines', split.length ? `예시마다 다릅니다(${split.join(' / ')})` : '예시에 앞뒤 빈 문단 관찰이 없습니다');
              }
            }
            const written = writeParagraph(text, rules);
            paragraphs.push(written);
            plans.set(written, { index, role: writing.role, phrases,
              page: exp && fields.has('page_break') ? exp.page : null,
              blankBefore: exp && fields.has('blank_lines') ? exp.blankBefore : null,
              blankAfter: exp && fields.has('blank_lines') ? exp.blankAfter : null });
          } catch (e) { throw withWhere(e, `paragraphs[${k}]`); }
        }
        op.paragraphs = paragraphs;
      } else if (name === 'format' && op.writing) {
        // [hwpx-cowork] 2026-12-10 있는 문단에 역할 간격(새 쪽·앞뒤 빈 문단·번호 꼴·글자 벌림) — 문서를 보고 푸는 것은 server/agency-format-writing.js(_read 안)
        const writing = op.writing; delete op.writing;
        formatPlans.push({ index, op, role: writing.role, strict: new Set(writing.fields ?? []), fields: new Set(writing.fields ?? SPACING_FIELDS), exp: spacingExpectations(await samplesOf(writing)) });
      } else if (name === 'table' && op.notes_writing) {
        const notes = normNotes(op.notes);
        if (!notes?.length) throw new ServiceError('BAD_NOTES', 'notes_writing에는 새 주석(notes)이 필요합니다');
        const rules = selectedRules(await samplesOf(op.notes_writing), { ...op.notes_writing, fields: ['terminal_punctuation'] });
        const changed = notes.map(text => writeParagraph({ text }, rules).text);
        const long = changed.findIndex(text => text.length > 1000);
        if (long >= 0) throw new ServiceError('BAD_NOTES', `작성 관례를 적용한 주석은 한 줄에 1,000자까지입니다 — notes[${long}] ${changed[long].length}자`);
        op.notes = changed;
        delete op.notes_writing;
      }
    } catch (error) {
      if (!error?.code) throw error;
      errors.push({ index, error: `ops[${index}] ${name}: 오류(${error.code}) ${error.message}` });
    }
  }
  // [hwpx-cowork] 2026-12-09 writing 없이 역할 스타일(style)로 넣은 문단 — 문서에 지정한 skill 의 역할과 견줄 준비(다른 점은 영수증 notes 로만, 저장은 막지 않는다)
  let check = null;
  const styled = ops.some(({ name, op }) => name === 'insert' && (op.paragraphs?.some(p => !p.writing && p.style != null && !plans.has(p)) || (!op.paragraphs && op.style != null)));
  if (styled && !errors.length) {
    try {
      const aid = assignedAid();
      if (aid != null) {
        const roles = await rolesOf(String(aid));
        const byStyle = new Map();
        for (const role of roles) {
          const exp = spacingExpectations(role.samples);
          if (!exp?.style) continue;
          byStyle.set(exp.style, byStyle.has(exp.style) ? null : { name: role.name, exp });
        }
        if ([...byStyle.values()].some(Boolean)) check = { roleOf: style => (style == null ? null : byStyle.get(String(style)) ?? null) };
      }
    } catch (error) { if (!error?.code) throw error; check = null; }
  }
  return { errors, plans, check, formatPlans };
}

export const WRITING_FIELD_LABELS = fieldLabel;
export { respaceText as respaceWritingText, noEvidence as writingNoEvidence };   // [hwpx-cowork] 2026-12-10 있는 문단의 역할 간격(server/agency-format-writing.js)
export const visibleGap = visibleSpace;
