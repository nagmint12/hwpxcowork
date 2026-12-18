// [hwpx-cowork] 2026-12-13 문서 틀(frame) — 사용자 지시('기관 서식 프롬프트·skill 재설계'):
//   한/글 문서는 위에서 아래로 이어진 한 장의 긴 종이다. ① 그 종이를 차례대로 자른 큰 덩어리가 0수준 영역(표지·목차·서론 …)이고
//   ② 영역 안의 글은 1수준·2수준 … 으로 겹쳐 놓인다(상위 틀 아래의 하위 틀). 수준은 '장·절' 같은 특정 서식의 말이 아니라 숫자로만 부른다.
//   ③ skill 은 이 틀과 함께 '예시 답변' — 그대로 내고 모두 반영하면 예시 문서가 위에서 아래로 다시 지어지는 edit ops — 을 담는다.
//      쓰는 AI 는 그 ops 에서 시작해 글(text·runs·fill 의 with)만 새 내용으로 바꾼다.
// 이 모듈은 예시 문서(역할 스타일을 표시해 둔 사본 — server/agency-skill.js 가 skill_save 때 만든 agency/example.hwpx)에서 그 틀과 ops 를 만든다.
//   · 글만 든 문단   → insert 의 paragraphs 항목 {text|runs, style(역할 스타일), format?(그 문단이 스타일과 다르게 준 값)}
//   · 빈 문단        → {text:'', style:<그 크기의 빈 줄 스타일>} 또는 크기·줄 간격을 직접
//   · 표·그림·도형·조판 부호가 든 문단, 구역 첫 문단 → insert_document {resource, from, to, fill}(예시 XML 그대로 + 안 글마다 fill 한 줄)
// 순수 함수 — 문서를 읽기만 한다. 값(크기·간격)은 모두 예시에서 읽는다. 시험 tests/agency_frame.test.mjs
import { Section } from '../section.js';
import { inspectFormatting, formattingCatalogReadOnly, styleHeading } from '../formatting.js';
import { EngineError, quote } from '../errors.js';
import { roleMark } from './draft.js';
import { roleEvidence, paragraphEvidence, pickSameLook, textKind } from './same-look.js';
import { diagramTables, diagramOf, diagramOutline } from './diagram-table.js';   // [hwpx-cowork] 2026-12-14 도식 표

export const FRAME_VERSION = 1;
export const FRAME_RESOURCE = 'agency/frame.json';
const EXAMPLE = 'agency/example.hwpx';
const AFTER = 's0/p0';
export const FRAME_REGION_MAX = 200;
const NAME_MAX = 40;
const HEAD_TEXT_MAX = 40;

const clip = (s, n) => { const a = [...String(s ?? '').replace(/\s+/g, ' ').trim()]; return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join(''); };
const round = (v) => Math.round(Number(v) * 100) / 100;
const near = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.06;
const refNo = (ref) => { const m = /^s(\d+)\/p(\d+)$/.exec(String(ref ?? '')); return m ? [Number(m[1]), Number(m[2])] : null; };
const order = (ref) => { const r = refNo(ref); return r ? r[0] * 1e7 + r[1] : -1; };

// 글머리 갈래(engine/agency/draft.js roleMark — 학습 초안과 같은 갈래)
export const markOf = roleMark;
const leadSpaces = (text) => /^[ \t　]*/u.exec(String(text ?? ''))[0].length;

const CHAR_KEYS = ['font', 'sizePt', 'bold', 'italic', 'underline', 'color', 'strikeout', 'superscript', 'subscript', 'ratioPct', 'spacingPct', 'shadeColor'];
const CHAR_DEFAULT = { bold: false, italic: false, underline: false, color: '#000000', strikeout: false, superscript: false, subscript: false, ratioPct: 100, spacingPct: 0, shadeColor: 'none' };
/** 글자 모양 차이(스타일 값 base → 실제 값 c). base 가 없으면 기본값과 다른 것 + 글꼴·크기 */
function charDiff(base, c) {
  const out = {};
  if (!c) return out;
  for (const k of CHAR_KEYS) {
    const b = c[k]; if (b === undefined || b === null) continue;
    const a = base ? base[k] : (k === 'font' || k === 'sizePt' ? undefined : CHAR_DEFAULT[k]);
    const eq = typeof b === 'number' ? (a !== undefined && near(a, b)) : (typeof b === 'string' && typeof a === 'string' ? a.toUpperCase() === b.toUpperCase() : a === b);
    if (eq) continue;
    if (k === 'sizePt' && !(b >= 1 && b <= 1000)) continue;
    if (k === 'ratioPct' && !(b >= 50 && b <= 200)) continue;
    if (k === 'spacingPct' && !(b >= -50 && b <= 50)) continue;
    if (k === 'color' && !/^#[0-9a-fA-F]{6}$/.test(b)) continue;
    if (k === 'shadeColor' && !/^(#[0-9a-fA-F]{6}|none)$/.test(b)) continue;
    out[k] = typeof b === 'number' ? round(b) : b;
  }
  return out;
}
const PARA_KEYS = ['align', 'spaceBeforePt', 'spaceAfterPt', 'indentPt', 'leftMarginPt', 'rightMarginPt'];
const lineEq = (a, b) => !!a && !!b && a.type === b.type && near(a.value, b.value);
/** 문단 모양 차이(스타일 값 base → 실제 값 p). base 가 없으면 모두 */
function paraDiff(base, p) {
  const out = {};
  if (!p) return out;
  for (const k of PARA_KEYS) {
    const b = p[k]; if (b === undefined || b === null) continue;
    const a = base?.[k];
    if (typeof b === 'number' ? (a !== undefined && near(a, b)) : a === b) continue;
    if (!base && typeof b === 'number' && near(b, 0)) continue;
    if (typeof b === 'number' && k !== 'indentPt' && b < 0) continue;   // 꼴(ParagraphFormatSchema)이 받지 않는 값
    out[k] = typeof b === 'number' ? round(b) : b;
  }
  if (p.lineSpacing && !lineEq(base?.lineSpacing, p.lineSpacing)) out.lineSpacing = { type: p.lineSpacing.type, value: round(p.lineSpacing.value) };
  return out;
}

/** 보이는 개체 요약(표 줄×칸·그림·도형·수식 수) — 없으면 null */
function objectsOf(doc, sec, p, tablesByRef, diagramsByTop = new Map()) {
  const an = p.anchors.filter((a) => Section.isObject(a) && Section.visibleObject(a));
  if (!an.length) return null;
  const list = tablesByRef.get(p.ref) || [];
  const tables = list.map((t) => `${t.rows}×${t.cols}`);
  const count = (name) => an.filter((a) => a.name === name).length;
  const pics = count('hp:pic'); const eq = count('hp:equation');
  const shapes = an.length - an.filter((a) => a.name === 'hp:tbl').length - pics - eq;
  // [hwpx-cowork] 2026-12-14 도식 표(칸 테두리로 그린 상자·연결선 — engine/agency/diagram-table.js): 이름표 '도식 표 21×14', 칸 안에 든 것은 '표 1×1(안에 도식 표 8×8)'
  const diagrams = diagramsByTop.get(p.ref) || [];
  const tableBits = list.map((t) => {
    const self = diagrams.find((d) => d.key === t.key);
    if (self) return `도식 표 ${t.rows}×${t.cols}`;
    const inner = diagrams.filter((d) => d.nested && d.ref.startsWith(`${t.ref}/`));
    return `표 ${t.rows}×${t.cols}${inner.length ? `(안에 도식 표 ${inner.map((d) => d.size).join('·')})` : ''}`;
  });
  const bits = [tableBits.join(' · '), pics ? `그림 ${pics}` : '', shapes ? `도형 ${shapes}` : '', eq ? `수식 ${eq}` : ''].filter(Boolean);
  return { label: bits.join(' · ') || '개체', tables: tables.length, pictures: pics, shapes, sig: `${tables.join(',')}|${pics}|${shapes}|${eq}`, ...(diagrams.length ? { diagrams } : {}) };
}

/** 문단 아래의 보이는 문단(표 칸·글상자·캡션·각주 … — 머리말·꼬리말 안은 뺀다: 쪽 설정으로 따로 옮겨진다) */
function nestedOf(p, out = []) {
  for (const c of p.children || []) {
    if (c.container === 'hp:header' || c.container === 'hp:footer') continue;
    if (!Section.visibleParagraph(c)) continue;
    out.push(c);
    nestedOf(c, out);
  }
  return out;
}

/**
 * 글자 모양이 같은 조각으로 나눈다 → [{text, id}]. lookOf(글자 모양 id) = 자간·장평을 뺀 꼴 열쇠 — 줄 길이를 맞추려고 준 자간·장평만 다른 조각은 한 조각이다
 * (새 글에서는 뜻이 없는 값이라 조각을 가르지 않는다)
 */
function shapeSegments(p, lookOf = (id) => id) {
  const segs = [];
  for (const ch of Section.visibleChars(p, 'final')) {
    const id = lookOf(String(ch.run?.charPr ?? '0')); const last = segs.at(-1);
    if (last && last.id === id) last.text += ch.ch; else segs.push({ id, text: ch.ch });
  }
  return segs;
}
const LOOK_KEYS = ['font', 'sizePt', 'bold', 'italic', 'underline', 'color', 'strikeout', 'superscript', 'subscript', 'shadeColor'];
/** 글자 모양 id → 자간·장평을 뺀 꼴 열쇠 */
function lookTable(cat) {
  const m = new Map(cat.charProperties.map((c) => [String(c.id), JSON.stringify(LOOK_KEYS.map((k) => c.props?.[k] ?? null))]));
  return (id) => m.get(id) ?? id;
}
const countOf = (text, piece) => { let n = 0; for (let i = text.indexOf(piece); i >= 0; i = text.indexOf(piece, i + piece.length)) n++; return n; };
/** 겹치지 않게 왼쪽부터 셀 때 pos 에서 시작하는 piece 가 몇째인가(1부터) — 그 자리가 셈에 들지 않으면 0 */
function occurrenceAt(text, piece, pos) {
  let n = 0;
  for (let i = text.indexOf(piece); i >= 0; i = text.indexOf(piece, i + piece.length)) { n++; if (i === pos) return n; if (i > pos) return 0; }
  return 0;
}

/**
 * 개체 문단 안의 글 한 문단 → fill 항목들. 자리 표시({{이름}})는 그 이름으로, 글자 모양이 한 가지인 한 줄 글은 문단 통째로(whole),
 * 모양이 섞였거나 줄바꿈이 든 글은 조각마다(find — 조각의 글자 모양이 남는다)
 */
function fillItems(ref, p, lookOf, missed = null) {
  const text = Section.text(p, 'final');
  const t = text.trim();
  if (!t) return [];
  if (/^\{\{[^{}]+\}\}$/u.test(t)) return [{ find: t, with: t }];
  const segs = shapeSegments(p, lookOf);
  const shapes = new Set(segs.filter((s) => s.text.trim()).map((s) => s.id));
  const whole = [{ op: 'replace', at: ref, whole: true, with: text }];
  if (shapes.size <= 1 && !text.includes('\n')) return whole;
  const out = []; let pos = 0;
  for (const s of segs) {
    let at = pos; pos += s.text.length;
    for (const line of s.text.split('\n')) {
      const piece = line.trim();
      const start = at + (line.length - line.trimStart().length); at += line.length + 1;
      if (!piece) continue;
      const total = countOf(text, piece);
      const occ = total > 1 ? occurrenceAt(text, piece, start) : 1;
      if (!occ) {
        if (!text.includes('\n')) return whole;   // 겹쳐 세어 자리를 못 집으면 통째로(한 줄 글만)
        // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 줄바꿈이 든 글에서 자리를 못 집은 조각 하나만 건너뛰고 뒤 조각은 그대로 적는다(예전: 거기서 멈춰
        // 뒤 조각·다음 줄이 fill 에서 빠졌다 — 그 글은 예시 글 그대로 남는다). 건너뛴 조각은 틀의 notes 로 알린다(바꾸는 방식은 그대로)
        missed?.push(`${ref} ${quote(piece, 20)}`);
        continue;
      }
      out.push({ op: 'replace', at: ref, find: piece, with: piece, ...(total > 1 ? { occurrence: occ } : {}) });
    }
  }
  return out;
}

/**
 * 본문 문단을 차례대로 훑어 항목으로 → [{ si, pi, ref, text, copy, blank, objects, lead, pageBreak, f, style, mark, lead_n }]
 * copy = 예시 XML 을 그대로 옮겨야 하는 문단(개체·조판 부호·글 속 줄바꿈·구역 첫 문단)
 */
function collectItems(doc, cat) {
  const styleName = new Map(cat.styles.map((s) => [String(s.id), s.name]));
  const tablesByRef = new Map();
  const allTables = doc.tables();
  for (const t of allTables) { if (t.hidden) continue; const top = /^s\d+\/p\d+/.exec(t.ref)?.[0]; if (top && t.ref === top) { if (!tablesByRef.has(top)) tablesByRef.set(top, []); tablesByRef.get(top).push(t); } }
  const diagramsByTop = new Map();
  for (const d of diagramTables(doc, { tables: allTables })) { if (!diagramsByTop.has(d.top)) diagramsByTop.set(d.top, []); diagramsByTop.get(d.top).push(d); }
  const items = [];
  const autoHeads = new Map();
  const autoHead = (f) => { if (!f) return false; const pp = String(f.paraPrId); if (!autoHeads.has(pp)) { let h = null; try { h = styleHeading(doc, { paraPrId: f.paraPrId }); } catch { h = null; } autoHeads.set(pp, !!h?.type && h.type !== 'NONE'); } return autoHeads.get(pp); };
  doc.sections.forEach((sec, si) => {
    let first = true;
    for (const p of sec.bodyParas) {
      if (!Section.visibleParagraph(p)) continue;
      const text = Section.text(p, 'final');
      let f; try { f = inspectFormatting(doc, p.ref, { fingerprint: false }); } catch { f = null; }
      const objects = objectsOf(doc, sec, p, tablesByRef, diagramsByTop);
      const lead = first; first = false;
      const copy = lead || p.anchors.length > 0 || text.includes('\n') || !f;
      const pi = refNo(p.ref)?.[1] ?? items.length;
      items.push({ si, pi, ref: p.ref, p, text, copy, blank: !text.trim() && !objects, objects, lead, pageBreak: !!f?.pageBreak, f,
        style: f ? styleName.get(String(f.styleId)) || '' : '', mark: markOf(text), lead_n: leadSpaces(text), ...(autoHead(f) ? { autoHead: true } : {}) });
    }
  });
  return items;
}

/** 글이 가장 많은 조각의 글자 모양 */
function dominantChar(f) {
  let best = null; let n = -1;
  for (const r of f?.runs || []) { if (!String(r.text || '').trim()) continue; const len = r.end - r.start; if (len > n) { n = len; best = r.char; } }
  return best || f?.runs?.[0]?.char || null;
}
const boldShare = (f) => { let b = 0; let n = 0; for (const r of f?.runs || []) { const t = String(r.text || '').replace(/\s/g, '').length; n += t; if (r.char?.bold) b += t; } return n ? b / n : 0; };

/**
 * 역할 스타일 표 — 이름 → { name, blank, char(스타일 글자 모양), para(스타일 문단 모양), mark·lead(그 스타일로 표시된 문단의 다수 글머리·앞 공백 수), count }
 */
function roleTable(doc, cat, roles, items, { heads = null } = {}) {
  const byName = new Map(cat.styles.map((s) => [s.name, s]));
  const chars = new Map(cat.charProperties.map((c) => [String(c.id), c.props]));
  const paras = new Map(cat.paragraphProperties.map((p) => [String(p.id), p.props]));
  const table = new Map();
  for (const r of roles || []) {
    const st = byName.get(r.name); if (!st) continue;
    table.set(r.name, { name: r.name, blank: !!r.blank, char: chars.get(String(st.charPrId)) || null, para: paras.get(String(st.paraPrId)) || null, marks: new Map(), leads: new Map(), sections: new Set(), count: 0, samples: [] });
  }
  for (const it of items) {
    const r = table.get(it.style); if (!r || r.blank || !it.text.trim()) continue;
    r.count++; r.sections.add(it.si); r.marks.set(it.mark, (r.marks.get(it.mark) || 0) + 1); r.leads.set(it.lead_n, (r.leads.get(it.lead_n) || 0) + 1);
    r.samples.push({ ref: it.ref, text: it.text });
  }
  const top = (m) => [...m].sort((a, b) => b[1] - a[1])[0]?.[0];
  // [hwpx-cowork] 2026-12-14 같은 꼴 역할 가르기의 근거(engine/agency/same-look.js) — 표본 = 그 역할 스타일이 표시된 예시 문단
  const firstRef = items.find((it) => !it.blank && it.text.trim())?.ref ?? null;
  for (const r of table.values()) { r.mark = top(r.marks) ?? ''; r.lead = top(r.leads) ?? 0; r.ev = roleEvidence(r.samples, { heads, firstRef }); }
  return { table, chars, paras, heads };
}

/** 역할 스타일이 표시되지 않은 글 문단에 가장 가까운 역할(글머리·글자 모양·앞 공백·정렬이 맞는 것 — 같은 구역에서 쓰인 역할이 먼저) — 없으면 null */
function nearestRole(it, roles) {
  const c = dominantChar(it.f); if (!c) return null;
  let best = null; let bestScore = -Infinity; let tied = [];
  for (const r of roles.table.values()) {
    if (r.blank || !r.char || !r.count) continue;
    let s = 0;
    s += it.mark && r.mark ? (it.mark === r.mark ? 4 : -6) : (!it.mark && !r.mark ? 1 : -3);
    s += c.font === r.char.font ? 2 : -1;
    s += near(c.sizePt, r.char.sizePt) ? 3 : -3;
    s += (boldShare(it.f) > 0.85) === !!r.char.bold ? 1 : -1;
    s += it.lead_n === r.lead ? 2 : -1;
    s += it.f.paragraph?.align === r.para?.align ? 1 : -1;
    s += near(it.f.paragraph?.indentPt, r.para?.indentPt) ? 1 : 0;
    s += r.sections.has(it.si) ? 2 : -2;
    if (s > bestScore) { bestScore = s; best = r; tied = [r]; } else if (s === bestScore) tied.push(r);
  }
  if (bestScore < 10) return null;
  // [hwpx-cowork] 2026-12-14 같은 점수의 역할이 여럿이면(제목·장 제목·본문이 모두 같은 꼴) 먼저 적힌 역할을 고르지 않고 글머리·영역 머리·글의 생김으로 가른다 —
  // 가르지 못하면 역할 없음(예시 문단 그대로). 예전에는 첫 역할('제목')을 골라 본문 문단이 '제목' 스타일로 적혔다(차례가 본문을 제목으로 모은다)
  // 검증 지적: 꼴이 다른 역할끼리 점수만 같은 경우(정렬만 다른 역할 · 굵기만 다른 역할)는 예전처럼 먼저 적힌 역할 — 같은 꼴 역할끼리만 가른다
  const lookOf = (r) => JSON.stringify([r.char?.font, r.char?.sizePt, !!r.char?.bold, r.para?.align, r.para?.leftMarginPt, r.para?.indentPt]);
  const same = tied.filter((r) => lookOf(r) === lookOf(best));
  if (same.length > 1) { const got = pickSameLook(paragraphEvidence(it.ref, it.text, { heads: roles.heads }), same); return got.role || null; }
  return best;
}

/**
 * 글 문단 → insert 의 paragraphs 항목: 역할 스타일 + 그 문단이 스타일과 다르게 준 값만(조각마다 char, 문단 모양은 format.paragraph).
 * 자간·장평(예시 작성자가 줄 길이를 맞추려고 조각마다 준 값)도 그대로 적는다 — 문단 평균으로 고르게 하면 줄 나눔이 달라져 그대로 낸 결과가
 * 예시보다 길어졌다(되살리기 시험: 30쪽 → 32쪽). 새 글에서는 뜻이 없는 값이라 쓰는 AI 는 빼도 된다(server/agency-frame.js FRAME_HOW)
 */
function paragraphItem(it, roles) {
  const role = it.role || null;
  const baseChar = role?.char || null; const basePara = role?.para || null;
  const runs = (it.f.runs || []).filter((r) => r.text !== '').map((r) => ({ text: r.text, d: charDiff(baseChar, r.char) }));
  for (let i = 0; i < runs.length; i++) if (!runs[i].text.trim()) { const to = runs[i + 1] || runs[i - 1]; if (to) runs[i].d = to.d; }   // 빈칸뿐인 조각은 이웃 조각의 모양으로
  const merged = [];
  for (const r of runs) { const last = merged.at(-1); if (last && JSON.stringify(last.d) === JSON.stringify(r.d)) last.text += r.text; else merged.push({ text: r.text, d: r.d }); }
  const out = {};
  if (role) out.style = role.name;
  const format = {};
  if (merged.length <= 1) { out.text = it.text; if (merged[0] && Object.keys(merged[0].d).length) format.char = merged[0].d; }
  else out.runs = merged.map((r) => (Object.keys(r.d).length ? { text: r.text, char: r.d } : { text: r.text }));
  const pd = paraDiff(basePara, it.f.paragraph);
  if (it.pageBreak) pd.pageBreakBefore = true;
  if (Object.keys(pd).length) format.paragraph = pd;
  if (Object.keys(format).length) out.format = format;
  return { item: out, role: role ? role.name : null };
}

/** 빈 문단 → {text:'', style} 또는 크기·줄 간격을 직접 */
function blankItem(it, roles) {
  const tagged = roles.table.get(it.style);
  const cp = roles.chars.get(String(it.f?.emptyCharPrId ?? it.f?.runs?.[0]?.charPrId ?? '')) || null;
  const size = cp?.sizePt; const ls = it.f?.paragraph?.lineSpacing || null;
  const blanks = [...roles.table.values()].filter((r) => r.blank && r.char);
  const hit = (tagged?.blank ? tagged : null) || blanks.find((b) => near(b.char.sizePt, size) && lineEq(b.para?.lineSpacing, ls)) || blanks.find((b) => near(b.char.sizePt, size));
  const out = { text: '' }; const format = {}; const para = {};
  if (hit) { out.style = hit.name; if (ls && !lineEq(hit.para?.lineSpacing, ls)) para.lineSpacing = { type: ls.type, value: round(ls.value) }; }
  else { if (size >= 1) format.char = { sizePt: round(size) }; if (ls) para.lineSpacing = { type: ls.type, value: round(ls.value) }; }
  if (it.pageBreak) para.pageBreakBefore = true;
  if (Object.keys(para).length) format.paragraph = para;
  if (Object.keys(format).length) out.format = format;
  return { item: out, size: Number.isFinite(size) ? round(size) : null, style: hit?.name || null };
}

/** 개체·부호 문단 묶음 → insert_document op(예시 XML 그대로 + 안 글마다 fill) */
function copyOp(group, lookOf, missed = null) {
  const op = { op: 'insert_document', after: AFTER, resource: EXAMPLE, from: group[0].ref, to: group.at(-1).ref };
  if (group[0].lead) op.new_section = true;
  else if (group[0].pageBreak) op.page_break_before = true;
  const fill = [];
  for (const it of group) {
    fill.push(...fillItems(it.ref, it.p, lookOf, missed));
    for (const n of nestedOf(it.p)) fill.push(...fillItems(n.ref, n, lookOf, missed));
  }
  if (fill.length) op.fill = fill;
  return op;
}

/** 제목 꼴인가 — 짧고(40자 안) 굵거나 본문보다 크고 앞 공백이 거의 없는 글 문단 */
function headingLike(it, bodySize) {
  if (it.blank || !it.text.trim() || it.objects) return false;
  const t = it.text.trim(); if ([...t].length > HEAD_TEXT_MAX) return false;
  const c = dominantChar(it.f); if (!c) return false;
  return it.lead_n <= 1 && (boldShare(it.f) > 0.85 || (bodySize != null && c.sizePt > bodySize + 0.5));
}
/** 글 문단의 꼴 열쇠(역할 스타일 이름, 없으면 글머리·크기·굵기·앞 공백) */
function roleKeyOf(it) {
  if (it.role) return it.role.name;
  const c = dominantChar(it.f);
  return `~${it.mark}|${c?.sizePt ?? '?'}|${boldShare(it.f) > 0.85 ? 'b' : ''}|${it.lead_n}`;
}
const roleLabel = (it) => (it.role ? it.role.name : `(역할 없음 ${it.mark || '글'})`);
/** 주석·참고 줄의 글머리(※ · * · ＊ · †) */
const NOTE_MARK = /^(?:※|\*|＊|†)$/u;

/**
 * 글 문단의 깊이 값(작을수록 위) — 글이 시작하는 자리(왼쪽 여백 + 들여쓰기 + 앞 공백 폭, 가운데·오른쪽 정렬은 0)를 반 글자 단위로 세고,
 * 같은 자리면 제목 꼴(굵거나 본문보다 큰 글)이 위다. 주석(※·*)은 깊이 값과 상관없이 바로 앞 글의 아래 수준이다(assignLevels)
 */
function rankOf(it, bodySize) {
  const c = dominantChar(it.f); const size = c?.sizePt || bodySize || 10;
  const p = it.f?.paragraph || {};
  let lead = 0;
  for (const ch of /^[ \t　]*/u.exec(it.text)[0]) lead += ch === ' ' ? 0.5 : ch === '　' ? 1 : 2;
  const start = p.align === 'CENTER' || p.align === 'RIGHT' ? 0 : (Number(p.leftMarginPt) || 0) + Math.max(0, Number(p.indentPt) || 0) + lead * size;
  const unit = Math.round(start / (size * 0.5));
  const big = bodySize != null && size > bodySize + 0.5;
  const heading = big || boldShare(it.f) > 0.85;
  return unit * 4 + (heading ? 0 : 2) - (big ? 1 : 0);
}

/**
 * 0수준 영역 후보(서버가 고른 자를 곳) → [{ index(항목 차례), ref, why }]
 * 구역 시작 · 맨 위 제목 꼴(앞 공백 없는 짧은 굵은 글이 되풀이 — 번호 붙은 것이 먼저) · 되풀이하는 머리 개체(참고 1·참고 2 … 띠) · 쪽 나눔으로 시작하는 개체.
 * 머리 개체로 시작한 영역 안에서는 다음 머리 개체·구역 시작까지 더 자르지 않는다(그 안의 제목은 그 영역의 1수준이다)
 */
function autoCuts(items, bodySize) {
  const headKey = (it) => it.mark || '(글머리 없음)';
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 굵지 않아도 본문보다 큰 제목 꼴 줄(16pt 보통 제목 셋 등)을 맨 위 제목 무리로 받는다(예전: 굵은 줄만 세어 영역이 하나였다).
  // 굵은 제목 무리(되풀이 2번 넘게)가 있으면 예전 그대로 그 무리를 쓰고, 없을 때만 굵지 않은 큰 줄을 글머리·글자 크기마다 무리로 센다(크기가 다른 큰 줄은 다른 수준)
  const boldHead = (it) => headingLike(it, bodySize) && it.lead_n === 0 && boldShare(it.f) > 0.85;
  const bigHead = (it) => headingLike(it, bodySize) && it.lead_n === 0 && boldShare(it.f) <= 0.85;   // headingLike 가 굵지 않은 줄은 본문보다 큰 것만 받는다
  const bigKey = (it) => `${headKey(it)}|${dominantChar(it.f)?.sizePt ?? 0}pt`;
  const pickHead = (accept, keyOf) => {
    const groups = new Map();
    items.forEach((it, i) => {
      if (!accept(it)) return;
      const k = keyOf(it); const g = groups.get(k) || { k, n: 0, first: i, size: dominantChar(it.f)?.sizePt ?? 0, numbered: 0 };
      g.n++; if (/^(?:1\.|제n|Ⅰ\.|A\.|가\.)$/u.test(it.mark)) g.numbered++;
      groups.set(k, g);
    });
    return [...groups.values()].filter((g) => g.n >= 2).sort((a, b) => Math.round(b.numbered / b.n) - Math.round(a.numbered / a.n) || b.size - a.size || a.first - b.first)[0] || null;
  };
  let head = pickHead(boldHead, headKey); let headOf = (it) => boldHead(it) && headKey(it) === head.k;
  if (!head) { head = pickHead(bigHead, bigKey); headOf = (it) => bigHead(it) && bigKey(it) === head.k; }
  // [hwpx-cowork] 2026-12-14 굵거나 큰 제목 꼴이 없는 문서(제목·본문이 모두 같은 꼴): 본문과 같은 꼴의 제목 꼴 줄(앞 공백 없음·글머리 없음 또는 번호 '1.'·40자 이하·
  // 문장 끝 부호 없음·뒤에 문장이나 글머리 줄 — 문서의 첫 글은 빼고, 두 번 넘게)을 0수준 영역의 머리로 고른다(학습 초안 draft.js 의 '장 제목' 가르기와 같은 근거)
  // 본문 꼴 = 글이 가장 많은 [글꼴·크기·굵기·정렬·왼쪽 여백·들여쓰기] — 그 꼴과 같은 줄만(제목 꼴이 따로 있는 문서는 이 길을 타지 않는다)
  const texts = items.map((it, i) => ({ it, i })).filter(({ it }) => !it.blank && it.text.trim() && !it.objects && it.f);
  const lookKey = (it) => { const c = dominantChar(it.f) || {}; const p = it.f.paragraph || {}; return JSON.stringify([c.font, c.sizePt, boldShare(it.f) > 0.85, p.align, p.leftMarginPt, p.indentPt]); };
  const plainHead = new Set();
  // 검증 지적: 굵지 않아도 본문보다 크거나 굵은 제목 꼴 줄이 문서 첫 글 말고 둘 넘게 있으면 그 꼴이 제목이다 — 이 길을 타지 않는다
  const styledHeads = texts.filter(({ it }, k) => k > 0 && headingLike(it, bodySize)).length;
  if (!head && styledHeads < 2 && texts.length) {
    const weight = new Map(); for (const { it } of texts) { const k = lookKey(it); weight.set(k, (weight.get(k) || 0) + [...it.text].length); }
    const bodyLook = [...weight].sort((a, b) => b[1] - a[1])[0][0];
    texts.forEach(({ it, i }, k) => {
      if (it.autoHead) return;   // 자동 글머리·번호 문단은 글머리 있는 줄
      if (k === 0 || it.lead_n > 0 || (it.mark && !/^(?:1\.|제n|Ⅰ\.|A\.|가\.)$/u.test(it.mark)) || textKind(it.text) !== 'head' || lookKey(it) !== bodyLook) return;
      const next = texts[k + 1]?.it;
      if (next && ((next.mark && next.mark !== it.mark) || textKind(next.text) === 'sentence')) plainHead.add(i);
    });
    if (plainHead.size < 2) plainHead.clear();
  }
  const bands = new Map();
  const bandKey = (it) => { const firstText = nestedOf(it.p).map((n) => Section.text(n, 'final').trim()).find(Boolean) || ''; return `${it.objects.sig}|${firstText.replace(/\d+/gu, '#').slice(0, 12)}`; };
  items.forEach((it, i) => { if (!it.objects || it.text.trim()) return; const k = bandKey(it); const g = bands.get(k) || { n: 0, starts: 0, at: [] }; g.n++; if (it.pageBreak || it.lead) g.starts++; g.at.push(i); bands.set(k, g); });
  const bandAt = new Set([...bands.values()].filter((g) => g.n >= 2 && g.starts >= 1).flatMap((g) => g.at));
  const cuts = []; let inBand = false;
  items.forEach((it, i) => {
    let why = null;
    if (it.lead) { why = it.si === 0 ? '문서 시작' : `구역 ${it.si + 1} 시작`; inBand = bandAt.has(i); }
    else if (it.blank) why = null;
    else if (bandAt.has(i)) { why = '되풀이하는 머리 개체'; inBand = true; }
    else if (inBand) why = null;
    else if (head && !it.objects && headOf(it)) why = '맨 위 제목 꼴';   // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 고른 무리(굵은 줄 또는 굵지 않은 큰 줄)와 같은 꼴
    else if (plainHead.has(i)) why = '본문과 같은 꼴의 제목 줄';
    else if (it.pageBreak && it.objects && !it.text.trim()) why = '쪽 나눔으로 시작하는 개체';
    if (why) cuts.push({ index: i, ref: it.ref, why });
  });
  return cuts;
}

/** 영역의 첫 글(이름 후보 — 자리 표시 {{…}} 는 건너뛴다) */
function firstTextOf(list) {
  const ok = (t) => t && !/^\{\{[^{}]+\}\}$/u.test(t);
  for (const it of list) {
    const t = it.text.trim();
    if (ok(t)) return t;
    if (it.objects) { const n = nestedOf(it.p).map((x) => Section.text(x, 'final').trim()).filter(ok).slice(0, 2).join(' '); if (n) return n; }
  }
  return '';
}

/**
 * 영역 안 수준 — 영역의 첫 내용이 0수준(제목 또는 머리 개체 — 첫 글과 같은 꼴의 글이 영역에 다시 나오면 첫 글도 1수준)이고, 그 아래 글은 깊이 값(rankOf)으로 겹친다: 앞선 글보다 깊으면 그 아래 수준,
 * 같거나 얕으면 그만큼 위로 돌아간다. 개체(표·그림)는 바로 앞 글의 아래 수준, 주석(※·*)은 바로 앞 글의 아래 수준(2수준 이상). 빈 줄은 수준이 없다(다음 줄의 앞 간격)
 */
function assignLevels(list) {
  const stack = []; let first = true;
  let lastText = 0;   // 바로 앞 글(주석이 아닌 글 문단)의 수준
  for (const it of list) {
    if (it.blank) { it.level = null; continue; }
    if (it.objects && !it.text.trim()) { if (first) { stack.push(-Infinity); it.level = 0; first = false; } else it.level = Math.max(1, stack.length); continue; }
    if (first) {
      first = false;
      // [hwpx-cowork] 2026-12-14 영역의 첫 글과 같은 꼴(같은 역할·글머리·크기·굵기·앞 공백 — roleKeyOf)의 글이 영역 안에 다시 나오면 첫 글은 영역의 머리(0수준)가
      // 아니라 그 글들과 같은 1수준이다. 예전에는 첫 글을 깊이 값 없이(−∞) 0수준에 두어, 영역이 본문 □ 로 시작하고 □ 가 되풀이되면 둘째 □ 부터 첫 □ 아래 ○ 와
      // 같은 1수준이 됐다(12-14 보도자료 영역 '주요 내용' — □ 0·1, ○ 1·2 로 섞임). 제목처럼 영역에 한 번 나오는 첫 글은 예전대로 0수준
      const key = roleKeyOf(it);
      const again = Number.isFinite(it.rank) && list.some((o) => o !== it && !o.blank && o.text.trim() && !NOTE_MARK.test(o.mark || '') && roleKeyOf(o) === key);
      if (again) { stack.push(-Infinity, it.rank); it.level = 1; lastText = 1; continue; }
      stack.push(-Infinity); it.level = 0; lastText = 0; continue;
    }
    // [hwpx-cowork] 2026-12-14 주석(※·*)은 설명하는 글에 딸린 줄이다 — 깊이 값과 상관없이 바로 앞 글의 아래 수준이고 1수준이 되지 않는다(사용자: '주석은 2수준일 수도 3수준일 수도 있으나 절대 1수준은 아니다').
    // 이어진 주석은 같은 수준이고, 주석은 겹침을 바꾸지 않는다(다음 글은 주석 앞 글과 견준다)
    if (NOTE_MARK.test(it.mark || '')) { it.level = Math.max(2, lastText + 1); continue; }
    while (stack.length > 1 && stack.at(-1) >= it.rank) stack.pop();
    stack.push(it.rank);
    it.level = stack.length - 1;
    lastText = it.level;
  }
}

/** 본문 글자 크기 — 글이 가장 많은 크기 */
function bodySizeOf(items) {
  const sizes = new Map();
  for (const it of items) { if (it.blank || !it.text.trim() || !it.f) continue; const c = dominantChar(it.f); if (c) sizes.set(c.sizePt, (sizes.get(c.sizePt) || 0) + [...it.text].length); }
  return [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/**
 * 본문 글 문단마다 영역 안 수준(서버가 고른 영역 기준) → Map(문단 주소 → 수준). 학습 초안이 역할 이름('1수준'·'2수준' …)을 틀의 수준 번호와 같게 붙이는 데 쓴다
 * (전에는 글머리 꼴의 차례 번호라 30쪽 공고문에서 '27수준' 같은 이름이 나와 틀의 '3수준'과 뜻이 엇갈렸다)
 */
export function paragraphLevels(doc) {
  const out = new Map();
  const items = collectItems(doc, formattingCatalogReadOnly(doc));
  if (!items.length) return out;
  const bodySize = bodySizeOf(items);
  for (const it of items) if (!it.blank && it.text.trim() && it.f) it.rank = rankOf(it, bodySize);
  const cuts = autoCuts(items, bodySize);
  if (!cuts.length || cuts[0].index > 0) cuts.unshift({ index: 0 });
  for (const [k, cut] of cuts.entries()) {
    const list = items.slice(cut.index, cuts[k + 1]?.index ?? items.length);
    assignLevels(list);
    for (const it of list) if (it.level != null && it.text.trim()) out.set(it.ref, it.level);
  }
  return out;
}

/**
 * 문서 틀 만들기.
 * @param doc 예시 문서(역할 스타일을 표시한 사본)
 * @param opts.roles  [{ name, blank? }] — skill 의 역할 스타일(빈 줄 스타일은 blank)
 * @param opts.regions AI 가 정한 0수준 영역 [{ from, name, note?, optional?, varies?, repeat? }] — 없으면 서버가 고른 자를 곳
 * @returns { version, example, sections, setup, regions:[{ n, name, from, to, section, start, note?, optional?, varies?, repeat?, levels, flow, stats, ops }], notes }
 */
export function buildFrame(doc, { roles = [], regions = null } = {}) {
  const cat = formattingCatalogReadOnly(doc);
  const items = collectItems(doc, cat);
  if (!items.length) return { version: FRAME_VERSION, example: EXAMPLE, sections: doc.sections.length, setup: [], regions: [], notes: ['본문 문단이 없습니다'] };
  const rt = roleTable(doc, cat, roles, items, { heads: regions?.length ? new Set(regions.map((r) => r.from)) : null });
  const lookOf = lookTable(cat);
  const bodySize = bodySizeOf(items);
  for (const it of items) {
    if (it.blank || !it.text.trim() || !it.f) continue;
    const tagged = rt.table.get(it.style);
    it.role = tagged && !tagged.blank ? tagged : nearestRole(it, rt);
    it.rank = rankOf(it, bodySize);
    // 역할 스타일이 없는 글 문단은 예시 문단을 그대로 옮긴다(스타일 없이 넣은 새 문단은 앞 문단의 모양을 이어받아 예시와 달라진다 — 되살리기 시험: 밑줄·왼쪽 여백)
    if (!it.role && !it.copy) { it.copy = true; it.noRole = true; }
  }
  const notes = [];
  const indexOfRef = new Map(items.map((it, i) => [it.ref, i]));
  // 자를 곳
  let cuts;
  if (regions?.length) {
    if (regions.length > FRAME_REGION_MAX) throw new EngineError('FRAME', `frame.regions 는 ${FRAME_REGION_MAX}개까지입니다(받은 ${regions.length}개)`);
    let prev = -1; cuts = [];
    for (const [k, r] of regions.entries()) {
      const i = indexOfRef.get(r.from);
      if (i == null) {
        const no = refNo(r.from); const sec = no ? doc.sections[no[0]] : null;
        throw new EngineError('FRAME', `frame.regions[${k}] ${quote(r.name || '')} 의 from ${quote(String(r.from))} 이 예시의 본문 문단이 아닙니다 — ${sec ? `구역 s${no[0]} 의 본문 문단은 s${no[0]}/p0~p${sec.bodyParas.length - 1}` : `예시의 구역은 s0~s${doc.sections.length - 1}`}(표 칸 안 문단이 아니라 그 표를 품은 본문 문단 주소)`);
      }
      if (i <= prev) throw new EngineError('FRAME', `frame.regions[${k}] ${quote(r.name || '')} 의 from ${r.from} 이 앞 영역보다 앞이거나 같습니다 — 영역은 문서 차례대로(위에서 아래로) 적습니다`);
      prev = i; cuts.push({ index: i, ref: r.from, spec: r });
    }
    if (cuts[0].index > 0) { cuts.unshift({ index: 0, ref: items[0].ref, auto: true }); notes.push(`첫 영역이 ${regions[0].from} 에서 시작해 그 앞 문단(${items[0].ref}~)을 영역 하나로 더했습니다 — 문서의 첫 문단부터 영역에 넣으려면 첫 영역의 from 을 ${items[0].ref} 로`); }
    // 구역이 바뀌는 곳은 늘 영역이 바뀐다(쪽 설정이 달라 한 덩어리로 넣을 수 없다)
    const have = new Set(cuts.map((c) => c.index));
    items.forEach((it, i) => { if (it.lead && i > 0 && !have.has(i)) { cuts.push({ index: i, ref: it.ref, auto: true }); notes.push(`구역 ${it.si + 1} 이 시작하는 ${it.ref} 에서 영역을 나눴습니다(구역마다 쪽 설정이 달라 한 영역에 담지 않는다)`); } });
    cuts.sort((a, b) => a.index - b.index);
  } else cuts = autoCuts(items, bodySize);
  if (!cuts.length || cuts[0].index > 0) cuts.unshift({ index: 0, ref: items[0].ref, why: '문서 시작' });

  const out = [];
  let noRole = 0; const noRoleRefs = [];
  const missed = [];   // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — fill 항목으로 자리를 집지 못한 조각(fillItems)
  for (const [k, cut] of cuts.entries()) {
    const list = items.slice(cut.index, cuts[k + 1]?.index ?? items.length);
    assignLevels(list);
    const ops = []; let paras = [];
    const flush = () => { if (paras.length) { for (let i = 0; i < paras.length; i += 400) ops.push({ op: 'insert', after: AFTER, paragraphs: paras.slice(i, i + 400) }); paras = []; } };
    const flow = []; const levels = new Map();
    const stats = { paragraphs: 0, blanks: 0, blocks: 0, tables: 0, figures: 0, letters: 0 };
    const seen = (level, role, mark, sample, at) => { const key = `${level}|${role}`; const g = levels.get(key) || { level, role, at, ...(mark ? { mark } : {}), count: 0, sample: clip(sample, 24) }; g.count++; levels.set(key, g); };
    const push = (e) => { const last = flow.at(-1); if (last && !e.block && !last.block && last.level === e.level && last.role === e.role) last.n++; else flow.push({ ...e, n: 1 }); };
    let group = [];
    const closeGroup = () => { if (!group.length) return; flush(); ops.push(copyOp(group, lookOf, missed)); group = []; };
    for (const it of list) {
      if (it.copy) {
        // 이어진 개체·부호 문단은 한 범위로 — 구역 첫 문단·쪽 나눔 문단은 새 범위의 처음
        if (group.length && (it.lead || it.pageBreak || it.pi !== group.at(-1).pi + 1)) closeGroup();
        group.push(it);
        if (it.objects) { stats.blocks++; stats.tables += it.objects.tables; stats.figures += it.objects.pictures; }
        if (it.blank) stats.blanks++;
        else if (it.objects && !it.text.trim()) { seen(it.level, it.objects.label, '', firstTextOf([it]), it.ref); push({ level: it.level, role: it.objects.label, block: true, at: it.ref, text: clip(firstTextOf([it]), 30) }); }
        else { const name = roleLabel(it); stats.paragraphs++; stats.letters += [...it.text].length; seen(it.level, name, it.mark, it.text, it.ref); push({ level: it.level, role: name }); if (it.noRole) { noRole++; if (noRoleRefs.length < 12) noRoleRefs.push(`${it.ref}(${clip(it.text, 14)})`); } }
        continue;
      }
      closeGroup();
      if (it.blank) { paras.push(blankItem(it, rt).item); stats.blanks++; continue; }
      const made = paragraphItem(it, rt);
      paras.push(made.item);
      stats.paragraphs++; stats.letters += [...it.text].length;
      const name = roleLabel(it);
      seen(it.level, name, it.mark, it.text, it.ref); push({ level: it.level, role: name });
    }
    closeGroup(); flush();
    // [hwpx-cowork] 2026-12-14 영역의 도식 표 — 열쇠·크기·셈·상자 글 차례(짧게). 꼴(diagram)은 읽을 때 예시에서 만든다(server/agency-frame.js)
    const diagrams = list.flatMap((it) => it.objects?.diagrams || []).map((d) => ({ table: d.key, ref: d.ref, size: d.size, ...(d.nested ? { nested: true } : {}),
      summary: `상자 ${d.stats.boxes} · 화살표 ${d.stats.arrows} · 연결선 칸 ${d.stats.connectors}`, outline: diagramOutlineOf(doc, d.key) }));
    const spec = cut.spec || {};
    const auto = firstTextOf(list);
    const first = list[0];
    out.push({
      n: k + 1, name: clip(spec.name || auto || `영역 ${k + 1}`, NAME_MAX), ...(spec.name ? { named: true } : {}), from: first.ref, to: list.at(-1).ref, section: first.si,
      start: first.lead ? 'section' : first.pageBreak ? 'page' : null,
      ...(cut.why ? { why: cut.why } : {}),
      ...(spec.note ? { note: String(spec.note) } : {}), ...(spec.optional ? { optional: true } : {}), ...(spec.varies ? { varies: true } : {}), ...(spec.repeat ? { repeat: true } : {}),
      levels: [...levels.values()].sort((a, b) => a.level - b.level || b.count - a.count),
      flow, stats, ops, ...(diagrams.length ? { diagrams } : {}),
    });
  }
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 같은 글이 겹쳐 있어 fill 항목으로 집지 못한 조각(그 조각은 예시 글 그대로 남는다)
  if (missed.length) notes.push(`같은 글이 겹쳐 있어 fill 항목으로 자리를 집지 못한 조각 ${missed.length}개: ${missed.slice(0, 6).join(' · ')}${missed.length > 6 ? ` 외 ${missed.length - 6}개` : ''} — 그 조각은 예시 글 그대로 남는다(바꾸려면 그 문단 fill 에 앞뒤 글까지 넓힌 find 를 더한다)`);
  if (noRole) notes.push(`역할 스타일이 없는 글 문단 ${noRole}개는 예시 문단을 그대로 옮기는 op(insert_document + fill)로 적었습니다(${noRoleRefs.join(' · ')}${noRole > noRoleRefs.length ? ' …' : ''}) — 그 꼴을 styles 에 역할로 더하면 스타일 이름으로 쓴다`);
  const setup = [{ op: 'styles', import: { resource: EXAMPLE }, apply_now: true }];
  return { version: FRAME_VERSION, example: EXAMPLE, sections: doc.sections.length, setup, regions: out, notes };
}

/** 묶음 manifest·SKILL.md 에 싣는 틀 요약(ops 없이) */
export function frameSummary(frame) {
  return { version: frame.version, ...(frame.basis ? { basis: frame.basis } : {}), regions: frame.regions.map(({ ops, flow, ...r }) => ({ ...r, ops: ops.length, fills: ops.reduce((n, o) => n + (o.fill?.length || 0), 0) })) };
}

/** 역할 스타일 이름들이 함께 가진 앞머리(skill 이름 — 빈칸으로 끝나는 가장 긴 것). 이름이 둘 이상일 때만 */
function commonPrefix(names) {
  const list = [...new Set(names)].filter(Boolean);
  if (list.length < 2) return '';
  let p = list[0];
  for (const n of list) { let i = 0; while (i < p.length && i < n.length && p[i] === n[i]) i++; p = p.slice(0, i); if (!p) return ''; }
  const cut = p.lastIndexOf(' ');
  return cut >= 1 ? p.slice(0, cut + 1) : '';
}
const OBJECT_LABEL = /^(?:표 |도식 표 |그림 |도형 |수식 |개체|\(역할 없음)/u;
/** 틀에 나오는 역할 스타일 이름들이 함께 가진 앞머리(없으면 '') — 보기에서 이름을 짧게 적을 때 */
export function frameRolePrefix(frame) {
  return commonPrefix((frame?.regions || []).flatMap((r) => (r.levels || []).map((l) => l.role)).filter((n) => !OBJECT_LABEL.test(n)));
}
const levelText = (levels, short = (n) => n, max = 6) => {
  const by = new Map();
  for (const l of levels) { if (!by.has(l.level)) by.set(l.level, []); by.get(l.level).push(`「${short(l.role)}」${l.count > 1 ? `×${l.count}` : ''}`); }
  return [...by].sort((a, b) => a[0] - b[0]).map(([lv, list]) => `${lv}수준 ${list.slice(0, max).join('·')}${list.length > max ? ` 외 ${list.length - max}` : ''}`).join(' → ');
};
/** SKILL.md '문서 틀' 절의 줄(영역마다 한 줄). compact = 수준 요약 없이 이름·범위·표지만(SKILL.md 가 한도를 넘을 때) */
export function frameLines(frame, { compact = false } = {}) {
  const prefix = frameRolePrefix(frame);
  const short = (n) => (prefix && n.startsWith(prefix) ? n.slice(prefix.length) : n);
  const lines = frame.regions.map((r) => {
    const tags = [r.start === 'section' ? '새 구역' : r.start === 'page' ? '새 쪽' : '', r.optional ? '해당 없으면 뺌' : '', r.varies ? '주제에 따라 이름·수가 바뀜' : '', r.repeat ? '되풀이할 수 있음' : ''].filter(Boolean).join(' · ');
    const s = r.stats;
    // 이름은 AI 가 붙인 것만 싣는다 — 서버가 붙인 이름(영역의 첫 글)은 예시 글이라 SKILL.md 에 옮기지 않는다(read view='frame' 에서는 보인다)
    const head = `  ${r.n}. ${r.named ? `「${r.name}」` : '(이름 없음)'} ${r.from}${r.to !== r.from ? `~${r.to.replace(/^s\d+\//u, '')}` : ''}${tags ? ` [${tags}]` : ''}`;
    return compact ? `${head}${r.note ? ` — ${r.note}` : ''}` : `${head} — ${levelText(r.levels, short)} (글 ${s.paragraphs} · 빈 줄 ${s.blanks}${s.blocks ? ` · 개체 ${s.blocks}` : ''})${r.note ? ` — ${r.note}` : ''}`;
  });
  if (prefix && !compact) lines.unshift(`  (아래 역할 이름은 스타일 이름의 앞머리 「${prefix.trim()}」 를 떼고 적었다 — 스타일 이름은 「${prefix}<역할>」)`);
  // [hwpx-cowork] 2026-12-14 도식 표 — 칸 테두리로 그린 상자·연결선(추진 체계·관계도·절차도). 그리는 길은 DIAGRAM_WAYS(SKILL.md 의 '표를 만드는 길' 옆)
  const diags = frame.regions.flatMap((r) => (r.diagrams || []).map((d) => ({ n: r.n, d })));
  if (diags.length) lines.push(`  도식 표(칸 테두리로 그린 상자·연결선 — 상자 글은 예시 글): ${diags.slice(0, 6).map(({ n, d }) => `영역 ${n} ${d.ref} ${d.size}${compact ? '' : ` 「${(d.outline || []).slice(0, 4).join(' / ')}${(d.outline || []).length > 4 ? ' …' : ''}」`}`).join(' · ')}${diags.length > 6 ? ` 외 ${diags.length - 6}` : ''}`);
  return lines;
}

/** 학습 초안(read view='skill_draft')의 틀 후보 — 서버가 고른 자를 곳과 까닭. AI 가 이름을 붙이고 합치거나 나눠 skill_save 의 frame.regions 로 낸다 */
/** 도식 표의 상자 글 차례(짧게 — 영역 정보·SKILL.md 용) */
function diagramOutlineOf(doc, key) {
  try { return diagramOutline(diagramOf(doc, key), { max: 24 }).slice(0, 12); } catch { return []; }
}

export function frameDraft(doc, { roles = [] } = {}) {
  const frame = buildFrame(doc, { roles });
  return {
    regions: frame.regions.map((r) => ({ from: r.from, name: r.name, why: r.why || '', to: r.to, items: `글 ${r.stats.paragraphs} · 빈 줄 ${r.stats.blanks}${r.stats.blocks ? ` · 개체 ${r.stats.blocks}` : ''}`, levels: levelText(r.levels),
      ...(r.diagrams?.length ? { diagrams: r.diagrams.map((d) => `도식 표 ${d.ref} ${d.size}${d.nested ? '(칸 안)' : ''} — ${d.summary}`) } : {}) })),
    ...(frame.notes.length ? { notes: frame.notes } : {}),
  };
}

/** 틀의 ops 에 쓸 첨부 id·넣을 자리(after)를 채운 사본 — attachmentId 가 없으면(문서에 지정한 skill) 생략한 채로 */
export function frameOpsFor(ops, { attachmentId = null, after = AFTER } = {}) {
  return ops.map((op) => {
    const o = structuredClone(op);
    if (o.after) o.after = after;
    if (attachmentId) { if (o.op === 'insert_document') o.attachment_id = attachmentId; if (o.op === 'styles' && o.import && typeof o.import === 'object') o.import.attachment_id = attachmentId; }
    return o;
  });
}
