import { z } from 'zod';
import { analyzeWritingSample, compareAgencyProfiles } from '../engine/agency/profile.js';
import { agencySlotParagraphRefs } from '../engine/agency/field-slots.js';
import { letterSpread, NEW_PAGE_VALUES, numberHead, numberKind, shownNumber, shownShape, shownSpread } from '../engine/agency/spacing.js';
import { selectAgencyExample, slotsForExample } from './agency-example.js';
import { openSkillArchive } from './skill-archive.js';
import { ServiceError } from './service-error.js';
import { quote, withWhere } from '../engine/errors.js';

const roleName = z.string().trim().min(1).max(60).regex(/^[^{}<>\x00-\x1f]+$/u);
const example = z.number().int().min(1).max(5);
const ref = z.string().regex(/^s\d+\/p\d+(?:\/n\d+)*$/u);
// [hwpx-cowork] 2026-12-22 근거 문단은 예시마다 50개까지 센다(묶음 manifest 의 꼴 — 아래 storedSample, 앞 판 앱도 같은 한도로 읽는다). 더 많이 주면 거절하지 않고 처음부터 끝까지 고르게
// 50개를 골라 센다(WRITING_AT_MAX·evenRefs — server/agency-skill.js 가 고르고 영수증 notes 로 알린다). 운영 12-15~12-19 학습 저장 3번이 52·55·88개로 통째로 거절됐다
export const WRITING_AT_MAX = 50;
export function evenRefs(refs, max = WRITING_AT_MAX) {
  const list = [...new Set(refs)];
  return list.length <= max ? list : Array.from({ length: max }, (_, i) => list[Math.round((i * (list.length - 1)) / (max - 1))]);
}
const sample = z.object({ example: example.optional(), at: z.array(ref).min(1).max(1000) }).strict();
// [hwpx-cowork] 2026-12-11 레인 W: 작성 관례 역할 20 → 200(역할 스타일 한도와 같게 — server/agency-skill.js STYLES_MAX, 30쪽 공고문 학습에서 23~28개)
export const WRITING_ROLES_MAX = 200;
const subject = { leading_whitespace: '앞 공백', terminal_punctuation: '끝 문장부호', literal_start: '글머리',
  automatic_heading: '자동 번호', sentence_endings: '문장 끝맺음', date_formats: '날짜 표기' };
export const WritingRolesArg = z.array(z.object({ name: roleName, samples: z.array(sample).min(1).max(5) }).strict()).max(WRITING_ROLES_MAX).optional();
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
    "  · 넣는 길: 역할 스타일로 넣은 문단 앞뒤는 서버가 모자란 수만큼 그 크기로 더한다(2026-12-18 — writing 없이). 직접 넣을 때는 {text:'', style:<그 크기의 빈 줄 스타일>} 또는 {text:'', format:{char:{sizePt:n}}}.",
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
  // [hwpx-cowork] 2026-12-18 역할 스타일 이름도 — 새 쪽·빈 줄 기본은 이 skill 의 역할 스타일에만(바탕글처럼 두루 쓰는 스타일로 넣은 문단에 걸지 않게)
  return { roles: validatedRoles(manifest.writing_roles), styles: new Set((Array.isArray(manifest.styles) ? manifest.styles : []).map(x => x?.name).filter(n => typeof n === 'string')) };
}

/**
 * [hwpx-cowork] 2026-12-18 writing:{role}·format.writing·table.notes_writing 을 없앴다(사용자 지시 — 샘플 30개 평가: 작성 30건에서 한 번도 쓰이지 않았고,
 * AI 가 이미 준 역할 스타일(style)과 다른 이름(writing_roles 의 name)으로 같은 역할을 한 번 더 말하게 했다). 이제 이 함수는 둘만 한다:
 *  ① 앞 판 SKILL.md·안내를 따라 준 writing·notes_writing 은 거절하지 않고 받아 버리고 알린다(legacy). writing 의 역할만 주고 style 이 없으면 그 역할의 스타일로
 *  ② 역할 스타일로 넣은 새 문단 → 문서에 지정한 skill 의 작성 관례 역할(예시 문단의 스타일이 그 skill 의 역할 스타일인 역할 — 같은 스타일 역할이 둘이면 잇지 않는다)과 잇는다(check.roleOf).
 *     새 쪽·앞뒤 빈 줄은 server/agency-spacing.js layoutWritingOps 가 기본으로 맞추고, 글을 바꾸는 관례(번호 꼴·글자 벌림)는 다른 점만 알린다
 * → { errors:[], plans: 빈 Map(예전 꼴 — layoutWritingOps 가 받는다), check: null | { roleOf(style) }, formatPlans: [], legacy: [{op, note}] }
 * assignedAid(): 문서에 지정한 기관 서식 skill 의 첨부 aid(없으면 null)
 */
export async function resolveWritingOps(service, id, ops, user, { assignedAid = () => null } = {}) {
  const errors = [], legacy = [];
  let roles;
  const rolesOnce = async () => {
    if (roles !== undefined) return roles;
    roles = null;
    let aid = null; try { aid = assignedAid() ?? null; } catch { aid = null; }
    if (aid != null) {
      try { roles = await readRoles(service, id, String(aid), user); } catch (error) { if (!error?.code) throw error; roles = null; }
    }
    return roles;
  };
  for (const { name, index, op } of ops) {
    if (name === 'insert' && Array.isArray(op.paragraphs) && op.paragraphs.some(p => p && p.writing !== undefined)) {
      for (const p of op.paragraphs) {
        if (!p || p.writing === undefined) continue;
        const w = p.writing; delete p.writing;
        if (p.style == null && w && typeof w === 'object' && typeof w.role === 'string') {
          const role = (await rolesOnce())?.roles.find(r => r.name === w.role);
          const style = role ? spacingExpectations(role.samples)?.style : null;
          if (style && roles.styles.has(style)) p.style = style;
        }
      }
      legacy.push({ op: index, note: `ops[${index}] 참고: paragraphs[].writing 은 없어진 칸이라 받아 두지 않았다 — 지정한 기관 서식의 역할 스타일(style)로 넣은 새 문단은 서버가 그 역할의 새 쪽·앞뒤 빈 줄을 예시대로 맞춘다` });
    } else if (name === 'format' && op.writing !== undefined) {
      delete op.writing;
      // writing 하나만 준 format 은 할 일이 없다 — 받은 칸과 바꿀 길을 오류로(예전 writing 근거 오류와 같은 길 — 그 호출은 저장하지 않는다)
      if (op.style == null && !op.char && !op.paragraph) { errors.push({ index, error: `ops[${index}] format: writing 은 없어진 칸입니다 — 역할 스타일은 style:'<역할 스타일 이름>', 새 쪽은 paragraph:{pageBreakBefore:true}, 빈 줄은 insert 의 빈 문단({text:'', style:<빈 줄 스타일>})으로 낸다` }); continue; }
      legacy.push({ op: index, note: `ops[${index}] 참고: format 의 writing 은 없어진 칸이라 받아 두지 않았다 — 새 쪽은 format.paragraph.pageBreakBefore, 빈 줄은 insert 의 빈 문단으로 낸다` });
    } else if (name === 'table' && op.notes_writing !== undefined) {
      delete op.notes_writing;
      legacy.push({ op: index, note: `ops[${index}] 참고: notes_writing 은 없어진 칸이라 받아 두지 않았다 — 주석 글은 notes 에 쓴 그대로 넣는다` });
    }
  }
  let check = null;
  const styled = ops.some(({ name, op }) => name === 'insert' && (op.paragraphs?.some(p => p?.style != null) || (!op.paragraphs && op.style != null)));
  if (styled) {
    const found = await rolesOnce();
    if (found?.roles.length) {
      const byStyle = new Map();
      for (const role of found.roles) {
        const exp = spacingExpectations(role.samples);
        if (!exp?.style || !found.styles.has(exp.style)) continue;
        byStyle.set(exp.style, byStyle.has(exp.style) ? null : { name: role.name, exp });
      }
      if ([...byStyle.values()].some(Boolean)) check = { roleOf: style => (style == null ? null : byStyle.get(String(style)) ?? null) };
    }
  }
  return { errors, plans: new Map(), check, formatPlans: [], legacy };
}

