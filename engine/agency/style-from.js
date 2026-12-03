// [hwpx-cowork] 예시 문단의 실제 모양 → 스타일 정의 값(2026-12-03 — 기관 서식 skill 핵심판, artifacts/agency-skill-macro-20261203).
// 원칙: 수치는 AI 가 내지 않는다 — AI 는 '이 역할 = 예시의 이 문단(s0/p3)'만 고르고, 글꼴·크기·장평·자간·줄 간격·들여쓰기·글머리는 서버가 그 문단에서 읽는다.
// 글자 모양은 글자 수가 가장 많은 모양(자간은 그 모양 안의 최빈값 — 줄 맞춤으로 run 마다 손댄 자간을 규칙으로 삼지 않는다).
import { inspectFormatting, defineStyle, formattingCatalog } from '../formatting.js';

/** 문단 모양의 엔진 글머리(paraPr heading) → defineStyle 의 heading | undefined */
function headingOf(doc, paraPrId) {
  const block = doc.header.block('paraPr', paraPrId) || '';
  const h = /<hh:heading\b([^>]*)\/>/.exec(block)?.[1]; if (!h) return undefined;
  const g = (k) => (new RegExp(`\\s${k}="([^"]*)"`).exec(h) || [])[1];
  const type = g('type'); if (!type || type === 'NONE') return undefined;
  const level = Number(g('level') || 0) + 1;
  if (type === 'BULLET') { const b = doc.header.block('bullet', g('idRef')) || ''; const ch = (/\schar="([^"]*)"/.exec(b) || [])[1]; return ch ? { type, char: ch } : undefined; }
  if (type === 'NUMBER') { const n = doc.header.block('numbering', g('idRef')) || ''; const head = new RegExp(`<hh:paraHead\\b[^>]*\\slevel="${level}"[^>]*>`).exec(n)?.[0] || ''; const fmt = (/\snumFormat="([^"]*)"/.exec(head) || [])[1]; return { type, level, ...(fmt ? { format: fmt } : {}) }; }
  if (type === 'OUTLINE') return { type, level };
  return undefined;
}

/** 예시 문단 ref → { format: defineStyle 의 format, source: { text 길이, runs } } */
export function paragraphStyleFormat(doc, ref) {
  const f = inspectFormatting(doc, ref);
  const groups = new Map();
  for (const r of f.runs) {
    const c = r.char; const key = JSON.stringify([c.font, c.sizePt, !!c.bold, !!c.italic, !!c.underline, c.ratioPct, c.color]);
    const g = groups.get(key) || { char: c, n: 0, spacing: new Map() };
    const n = Math.max(1, r.end - r.start); g.n += n; g.spacing.set(c.spacingPct ?? 0, (g.spacing.get(c.spacingPct ?? 0) || 0) + n);
    groups.set(key, g);
  }
  const top = [...groups.values()].sort((a, b) => b.n - a.n)[0];
  const spacing = top ? Number([...top.spacing].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0]) : 0;
  const c = top?.char || null;
  const p = f.paragraph; const heading = headingOf(doc, f.paraPrId);
  const format = {
    ...(c ? { char: { font: c.font, sizePt: c.sizePt, bold: !!c.bold, italic: !!c.italic, underline: !!c.underline, ratioPct: c.ratioPct, spacingPct: spacing, color: c.color } } : {}),
    paragraph: { align: p.align, lineSpacing: p.lineSpacing, spaceBeforePt: p.spaceBeforePt || 0, spaceAfterPt: p.spaceAfterPt || 0, indentPt: p.indentPt || 0, leftMarginPt: p.leftMarginPt || 0, rightMarginPt: p.rightMarginPt || 0, ...(heading ? { heading } : {}) },
  };
  return { format, text: f.text, empty: !c };
}

/** 문단의 (문단 모양 id, 글자 수가 가장 많은 글자 모양 id) */
function shapeKey(doc, ref) {
  const f = inspectFormatting(doc, ref);
  const n = new Map(); for (const r of f.runs) n.set(r.charPrId, (n.get(r.charPrId) || 0) + Math.max(1, r.end - r.start));
  const cp = [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
  return cp == null ? null : `${f.paraPrId}|${cp}`;
}

/**
 * [hwpx-cowork] 2026-12-03(실제 Codex 실행 뒤 — 지휘자 지시): 예시 사본의 역할 문단과, 그와 문단 모양·주된 글자 모양 id 가 같은 문단에
 * 그 역할 스타일을 입혀 둔다 — 모양 id 는 그대로 두고 styleIDRef 만. 범위를 그대로 끼우든 모델이 XML 을 복사하든 스타일 이름이 따라간다.
 * roles = [{ name, from, id(스타일 id) }] → 바꾼 문단 수
 */
export function markRoleParagraphs(doc, roles) {
  const want = new Map();
  for (const r of roles) { const k = shapeKey(doc, r.from); if (k && !want.has(k)) want.set(k, String(r.id)); }
  if (!want.size) return 0;
  const edits = new Map(); let n = 0;
  for (const p of doc.paragraphs({ nested: true })) {
    if (p.hidden) continue;
    let k; try { k = shapeKey(doc, p.ref); } catch { continue; }
    const sid = k && want.get(k); if (sid == null) continue;
    const { sec, p: para } = doc.resolve(p.ref);
    const open = sec.xml.slice(para.start, sec.xml.indexOf('>', para.start) + 1);
    if (!/^<hp:p\b/.test(open)) continue;
    const next = /\sstyleIDRef="[^"]*"/.test(open) ? open.replace(/(\sstyleIDRef=")[^"]*(")/, `$1${sid}$2`) : open.replace(/^<hp:p\b/, `<hp:p styleIDRef="${sid}"`);
    if (next === open) continue;
    if (!edits.has(sec)) edits.set(sec, []);
    edits.get(sec).push({ start: para.start, end: para.start + open.length, text: next }); n++;
  }
  for (const [sec, list] of edits) {
    let xml = sec.xml;
    for (const e of list.sort((a, b) => b.start - a.start)) xml = xml.slice(0, e.start) + e.text + xml.slice(e.end);
    sec.load(xml);
  }
  return n;
}

/**
 * 역할 스타일을 문서(doc — 예시 사본)에 정의한다. styles = [{ name, from }] — 이미 같은 이름이 있으면 그 정의를 예시 문단 값으로 고친다(update).
 * → [{ name, from, id, values: format }]
 */
export function defineRoleStyles(doc, styles) {
  const out = [];
  for (const s of styles || []) {
    const { format, empty } = paragraphStyleFormat(doc, s.from);
    if (empty) throw new Error(`스타일 「${s.name}」 의 예시 문단 ${s.from} 에 글자가 없습니다 — 글이 있는 문단을 고르세요`);
    const exists = formattingCatalog(doc).styles.some((x) => x.name === s.name);
    const r = defineStyle(doc, { name: s.name, baseStyle: '바탕글', type: 'PARA', format, update: exists });
    out.push({ name: s.name, from: s.from, id: r.id, values: format });
  }
  return out;
}
