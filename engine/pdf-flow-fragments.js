// 한 줄 상자에서 높이가 다른 글을 첨자로 잘못 합쳤거나, 같은 줄의 조각이 교차한 경우만
// 원본의 PDF.js 글자 순서를 대조한다. 좌표·문자·글자 모양을 모두 대응시킨 묶음만 쓴다.
import { add, child, children, num, set } from './pdf-flow-styles.js';

const compact = s => s.replace(/\s/gu, '');
const chars = s => [...compact(s)].sort().join('');

export function pdfWitness(bytes) {
  let document;
  return {
    async lines(index) {
      if (!bytes) return [];
      const { getDocumentProxy } = await import('unpdf');
      document ??= await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
      const pg = await document.getPage(index + 1);
      try {
        if (pg.rotate || pg.userUnit !== 1) return [];
        const { items } = await pg.getTextContent({ disableNormalization: true });
        return items.filter(i => i.str?.trim() && i.dir === 'ltr' && i.transform[0] > 0 &&
          i.transform[1] === 0 && i.transform[2] === 0).map(i => ({
          x: Math.round((i.transform[4] - pg.view[0]) * 100),
          baseY: Math.round((pg.view[3] - i.transform[5]) * 100),
          h: Math.round(i.height * 100), w: Math.round(i.width * 100), text: i.str,
        }));
      } finally { pg.cleanup(); }
    },
    async close() { await document?.loadingTask?.destroy(); },
  };
}

function resolveGroup(group, refs, styles) {
  const old = group.map(l => l.p.textContent).join('');
  const fresh = refs.map(i => i.text).join('');
  if (!refs.length || chars(old) !== chars(fresh) || old.length > 8192) return;
  if (group.length === refs.length && group.every((l, i) => compact(l.p.textContent) === compact(refs[i].text))) return;
  // 같은 글자가 여러 서식에 걸치면 일치하는 크기·원본 run 순서로만 연결한다.
  const glyphs = new Map();
  for (const line of group) {
    for (const r of children(line.p, 'hp:run')) {
      if (children(r).some(t => t.tagName !== 'hp:t' || children(t).length)) return;
      const id = num(r, 'charPrIDRef'), h = num(styles.chars.get(id), 'height');
      for (const c of compact(r.textContent)) {
        if (!glyphs.has(c)) glyphs.set(c, []);
        glyphs.get(c).push({ id, h, line });
      }
    }
  }
  const plans = [];
  for (const item of refs) {
    const spans = [];
    for (const c of item.text.trim()) {
      if (/\s/u.test(c)) { spans.at(-1).text += c; continue; }
      const list = glyphs.get(c);
      const idx = list.findIndex(g => Math.abs(g.h - item.h) <= 1);
      if (idx < 0) return;
      const [g] = list.splice(idx, 1);
      if (spans.at(-1)?.id === g.id) spans.at(-1).text += c;
      else spans.push({ ...g, text: c });
    }
    plans.push({ item, spans });
  }
  return plans.map(({ item, spans }) => {
    const { x, baseY, h, w } = item;
    const p = spans[0].line.p.cloneNode(false);
    set(p, { id: 0 });
    for (const span of spans) {
      const run = add(p, 'hp:run', { charPrIDRef: styles.onBaseline(span.id) });
      add(run, 'hp:t').textContent = span.text;
    }
    return { p, x, baseY, h, y: baseY - Math.round(h * 0.85), end: x + w };
  });
}

export async function reconcileFragments(lines, page) {
  if (lines.length < 2 || lines.length > 2000) return lines;
  const suspect = new Set();
  for (const line of lines) {
    if (children(line.p, 'hp:run').some(r => {
      const cp = page.styles.chars.get(num(r, 'charPrIDRef'));
      return num(child(cp, 'hh:offset'), 'hangul') !== 0;
    })) suspect.add(line);
  }
  // 한 조각의 도중에 다음 조각이 시작하면 원래 글 순서가 서로 교차할 수 있다.
  const byRow = new Map();
  for (const l of lines) {
    if (!byRow.has(l.baseY)) byRow.set(l.baseY, []);
    byRow.get(l.baseY).push(l);
  }
  for (const row of byRow.values()) {
    row.sort((a, b) => a.x - b.x);
    for (let i = 1; i < row.length; i++) {
      const prev = row[i - 1], cur = row[i];
      const last = page.measure(prev.x, prev.baseY, cur.x).at(-1);
      if (last && last.end - cur.x > prev.h / 4) suspect.add(prev);
    }
  }
  if (!suspect.size) return lines;
  let refs;
  try { refs = await page.witness.lines(page.index); }
  catch { page.stats.unverifiedPages++; return lines; }
  if (!refs.length || refs.length * suspect.size > 1000000) return lines;
  const used = new Set(), replaced = [];
  for (const seed of suspect) {
    if (used.has(seed)) continue;
    const inside = l => l.baseY >= seed.baseY - seed.h * 1.5 && l.baseY <= seed.baseY + seed.h * 1.5;
    const group = lines.filter(l => !used.has(l) && inside(l) &&
      (l.baseY === seed.baseY || Math.abs(l.baseY - seed.baseY) < seed.h || suspect.has(l)));
    if (group.length > 64) continue;
    const candidates = refs.filter(i => inside(i) && group.some(l =>
      Math.abs(l.baseY - i.baseY) <= 1 || (suspect.has(l) && Math.abs(l.baseY - i.baseY) <= l.h * 1.5)));
    const rebuilt = resolveGroup(group, candidates, page.styles);
    if (!rebuilt) continue;
    page.stats.reconciledGroups++;
    for (const l of group) used.add(l);
    replaced.push(...rebuilt);
  }
  return [...lines.filter(l => !used.has(l)), ...replaced];
}

