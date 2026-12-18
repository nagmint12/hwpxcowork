// [hwpx-cowork] 2026-12-10 있는 문단에 역할 간격 입히기 — format {at, style?, writing:{role}} (docs/FORMAT_WORK_PLAN_2026-12-09.md §5.1-5, 설계 §39.1).
// 새 문단(insert 의 writing — server/agency-spacing.js)과 같은 근거·같은 원칙: 역할은 AI 가 정하고, 서버는 예시에서 센 수(engine/agency/spacing.js — 문서를 읽은 뒤)로
//  · 새 쪽: 근거가 '앞 쪽 나눔'으로 일치하면 그 문단(예시가 빈 문단에 걸었으면 앞 빈 문단)에 쪽 나눔 — format {paragraph:{pageBreakBefore:true}} 하나로
//  · 앞뒤 빈 문단: 모자란 수만 insert(빈 문단 꼴은 예시 빈 문단의 크기·줄 간격) — 남는 빈 문단은 지우지 않고 알린다
//  · 번호 꼴·글자 벌림: 글의 공백만 바꾸는 replace(글자는 그대로)
// 근거가 갈리거나 없으면 그대로 두고 영수증 notes 로 알린다(writing.fields 에 적은 항목만 근거가 모자라면 오류 — insert 의 writing 과 같게).
// 엔진이 기계적으로 문단 역할을 정하지 않는다(사용자 지시) — 이 길은 AI 가 at 과 role 을 준 문단에만 쓴다.
import { blanksAfter, blanksBefore, paragraphBox } from '../engine/agency/spacing.js';
import { forcedPageBreak } from '../engine/formatting.js';
import { restyleRefs } from '../engine/page-layout.js';
import { blankOf } from './agency-spacing.js';
import { respaceWritingText, writingNoEvidence } from './agency-writing.js';
import { sameShapeRefs } from './mcp2/format-stage1.js';

const evid = (x) => `${x.label}${x.single ? ' — 근거 1건' : ''}`;

/** format 의 at → 문단 주소 목록(same_as 는 꼴이 같은 문단으로) */
function targetRefs(doc, at) {
  const flat = (Array.isArray(at) ? at : [at]).flatMap((a) => {
    if (a && typeof a === 'object' && a.same_as != null) { const r = sameShapeRefs(doc, a.same_as, a.in); if (r.error) throw Object.assign(new Error(r.error), { code: 'NO_PARAGRAPH' }); return r.refs; }
    return [a];
  });
  return restyleRefs(doc, flat);
}

/** 글의 다른 구간 하나 → replace op(찾을 글이 빈 글이면 왼쪽(없으면 오른쪽) 한 글자를 함께) | null */
function replaceOf(ref, before, after) {
  if (before === after) return null;
  let p = 0; while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let q = 0; while (q < before.length - p && q < after.length - p && before[before.length - 1 - q] === after[after.length - 1 - q]) q++;
  if (p + q === before.length) { if (p > 0) p--; else q--; }
  const find = before.slice(p, before.length - q), withText = after.slice(p, after.length - q);
  let occurrence = 1; for (let k = before.indexOf(find); k >= 0 && k < p; k = before.indexOf(find, k + 1)) if (k < p) occurrence++;
  return { op: 'replace', at: ref, find, with: withText, ...(occurrence > 1 ? { occurrence } : {}) };
}

/**
 * plans = resolveWritingOps 의 formatPlans. parsed(ops 목록 {index, name, op})를 고친다: 서버가 푼 op 를 그 format op 바로 뒤에(같은 index) 넣고,
 * writing 말고 줄 것이 없던 format op 는 뺀다. → { notes:[{op, note}], errors:[{index, error}] }
 */
export function formatWritingOps(doc, parsed, plans, { hasStyle = () => false } = {}) {
  const notes = [], errors = [];
  for (const plan of plans || []) {
    const { index, op, role, strict, fields, exp } = plan;
    const at = parsed.findIndex((x) => x.op === op);
    if (at < 0) continue;
    const said = [], other = [], extra = [];
    try {
      if (!exp) { const asked = ['page_break', 'blank_lines', 'number_spacing', 'letter_spread'].find((f) => strict.has(f)); if (asked) throw writingNoEvidence(role, asked); }
      const refs = targetRefs(doc, op.at);
      op.at = refs.length === 1 ? refs[0] : refs;
      const boxes = refs.map((ref) => { const { sec, p } = doc.resolve(ref); return { ref, box: paragraphBox(doc, sec, p) }; });
      // ① 새 쪽
      const breakRefs = [], selfBreak = new Set();
      const page = exp && fields.has('page_break') ? exp.page : null;
      if (page && !page.agree) { if (strict.has('page_break')) throw writingNoEvidence(role, 'page_break'); other.push(`새 쪽 — 예시마다 다릅니다(${page.split}), 그대로 두었습니다`); }
      else if (page?.want) {
        let first = 0, cell = 0, already = 0;
        for (const { ref, box } of boxes) {
          if (!box || box.kind !== 'body') { cell++; continue; }
          const before = blanksBefore(doc, box);
          if (forcedPageBreak(doc, ref) || before.breakBlank) { already++; selfBreak.add(ref); continue; }
          if (before.edge) { first++; continue; }
          const target = page.placement === 'blank' && before.count ? before.blanks.at(-1).ref : ref;
          breakRefs.push(target); selfBreak.add(ref);
        }
        if (breakRefs.length) said.push(`앞 쪽 나눔 ${breakRefs.length}곳(${evid(page)}${page.placement === 'blank' ? ', 빈 문단에서' : ''})`);
        if (already) said.push(`이미 새 쪽 ${already}곳`);
        if (first) other.push(`앞 쪽 나눔 — 구역 첫 문단 ${first}곳은 넣지 않았습니다`);
        if (cell) other.push(`앞 쪽 나눔 — 표 칸·글상자 안 ${cell}곳은 넣지 않았습니다`);
        if (page.section) other.push(`예시 ${page.section}건은 구역 시작으로 새 쪽 — 쪽 나눔으로 넣었습니다`);
        if (page.fill) other.push(`예시 ${page.fill}건은 빈 문단을 채워 새 쪽으로 넘겼다 — 빈 문단 대신 쪽 나눔으로 넣었습니다`);
      }
      if (breakRefs.length) extra.push({ op: 'format', at: breakRefs.length === 1 ? breakRefs[0] : breakRefs, paragraph: { pageBreakBefore: true } });
      // ② 앞뒤 빈 문단 — 틈(그 자리 바로 앞 문단 주소)마다 필요한 수 = 양쪽 요구의 큰 값, 모자란 만큼만
      const gaps = new Map();
      const want = (anchor, existing, req, side) => {
        const g = gaps.get(anchor);
        if (!g || req.n > g.req.n) gaps.set(anchor, { existing, req, side });
      };
      if (exp && fields.has('blank_lines')) {
        const split = [exp.blankBefore, exp.blankAfter].filter((x) => x && !x.agree);
        if (split.length && !exp.blankBefore?.agree && !exp.blankAfter?.agree && strict.has('blank_lines')) throw writingNoEvidence(role, 'blank_lines');
        for (const x of split) other.push(`${x === exp.blankBefore ? '앞' : '뒤'} 빈 문단 — 예시마다 다릅니다(${x.split}), 그대로 두었습니다`);
        for (const { ref, box } of boxes) {
          if (!box) continue;
          if (exp.blankBefore?.agree && !selfBreak.has(ref)) {
            const b = blanksBefore(doc, box);
            if (!b.edge && !b.breakBlank && box.index > 0) want(box.items[box.index - 1].ref, b.count, exp.blankBefore, '앞');
          }
          if (exp.blankAfter?.agree) {
            const a = blanksAfter(doc, box);
            if (!(a.edge && box.kind === 'cell')) want(box.items[box.index + a.count].ref, a.count, exp.blankAfter, '뒤');
          }
        }
      }
      let added = 0, extraBlank = 0; const addSides = new Set();
      for (const [anchor, g] of gaps) {
        const need = g.req.n - g.existing;
        if (need > 0) {
          extra.push({ op: 'insert', after: anchor, paragraphs: Array.from({ length: need }, () => blankOf(g.req.shape, hasStyle)) });
          added += need; addSides.add(`${g.side} 빈 문단 ${g.req.n}개(${evid(g.req)}${g.req.shapeText ? `, ${g.req.shapeText}` : ''})`);
        } else if (need < 0) extraBlank++;
      }
      if (added) said.push(`${[...addSides].join('·')} — ${added}개 더함`);
      if (extraBlank) other.push(`빈 문단이 예시보다 많은 틈 ${extraBlank}곳(있는 빈 문단은 그대로)`);   // [hwpx-cowork] 2026-12-11 레인 W: 짧게
      // ③ 번호 꼴·글자 벌림(글의 공백만)
      const number = fields.has('number_spacing'), spread = fields.has('letter_spread');
      if (exp && (number || spread)) {
        const phrases = new Map(); let changed = 0;
        for (const { ref } of boxes) {
          const before = doc.text(ref, 'final');
          const r = respaceWritingText({ text: before }, exp, { role, number, spread, strict });
          for (const ph of r.phrases) phrases.set(ph, (phrases.get(ph) || 0) + 1);
          const rep = replaceOf(ref, before, r.paragraph.text);
          if (rep) { extra.push(rep); changed++; }
        }
        for (const [ph, n] of phrases) (/바꿈$/.test(ph) ? said : other).push(`${ph}${n > 1 ? ` ${n}곳` : ''}`);
      }
    } catch (e) {
      if (!e?.code) throw e;
      errors.push({ index, error: `ops[${index}] format: 오류(${e.code}) ${e.message}` });
      continue;
    }
    const keep = op.style != null || op.char || op.paragraph;
    const entries = extra.map((o) => ({ index, name: o.op, op: o }));
    parsed.splice(at, 1, ...(keep ? [parsed[at]] : []), ...entries);
    const text = [said.length ? `${said.join(' · ')} 적용` : '', ...other].filter(Boolean).join(' · ');
    notes.push({ op: index, note: `ops[${index}] 참고(서식 「${role}」, 문단 ${(Array.isArray(op.at) ? op.at : [op.at]).length}개): ${text || (exp ? '예시와 같아 바꿀 간격이 없습니다' : '이 skill 에는 간격 근거가 없습니다')}` });
  }
  return { notes, errors };
}
