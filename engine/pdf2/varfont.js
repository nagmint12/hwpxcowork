// [hwpx-cowork] 2026-12-30 가변 글꼴(NanumSquareNeo-Variable)은 굵기가 달라도 PDF 이름이 같다 — 한 문서에 굵기가 다른 글꼴 객체 일곱이 같은 이름으로 든다(카드뉴스 둘, 예전엔 모두 함초롬돋움이 되었다).
//   영문·숫자의 진행 폭은 굵기마다 다르다(숫자 0: Light 702 · Regular 713 · Bold 724 · ExtraBold 735 · Heavy 746). 글꼴 객체마다 폭이 같은 굵기별 글꼴을 찾아 그 이름으로 바꾼다.
//   가려지지 않으면(견줄 글자가 둘 아래, 평균 차이 0.002em 넘음, 둘째 후보와 0.003em 안) 손대지 않는다.
import { VARIABLE_FACES, EXTRA_WIDTHS } from './fontnames.js';

const keyOf = name => String(name || '').replace(/^[A-Z]{6}\+/, '').toLowerCase().replace(/[\s_-]+/g, '');
/** widths: Map(글자 → 진행 폭 em) → 굵기별 글꼴의 PDF 이름 | null */
export function variableFace(name, widths) {
  const faces = VARIABLE_FACES[keyOf(name)]; if (!faces) return null;
  const s = faces.map(([stem, face]) => { const t = EXTRA_WIDTHS[face]?.chars || {}; let d = 0, n = 0; for (const [ch, w] of widths) if (ch > ' ' && ch < '\u007f' && t[ch]) { d += Math.abs(w * 1000 - t[ch]); n++; } return { stem, n, d: n >= 2 ? d / n : Infinity }; }).sort((a, b) => a.d - b.d);
  return s[0].d < 2 && s[1].d - s[0].d > 3 ? s[0].stem : null;
}
/** 한 쪽의 글자들에서 가변 글꼴의 이름을 바꾼다. seen(문서 하나 동안): 글꼴 객체 → { widths, stem } · fonts: 이름 → 글꼴 정보 */
export function nameVariableFonts(chars, seen, fonts) {
  const mine = new Map();
  for (const c of chars) { if (!VARIABLE_FACES[keyOf(c.font)]) continue; let v = seen.get(c.fontId); if (!v) seen.set(c.fontId, v = { widths: new Map(), stem: null }); if (!mine.has(c.fontId)) mine.set(c.fontId, []); mine.get(c.fontId).push(c);
    if (c.c?.length === 1 && c.w > 0 && c.size > 0 && !v.widths.has(c.c)) v.widths.set(c.c, c.w / (c.size * (c.hscale || 100) / 100)); }
  for (const [id, l] of mine) {
    const v = seen.get(id), old = l[0].font; v.stem ||= variableFace(old, v.widths); if (!v.stem) continue;
    const name = (/^[A-Z]{6}\+/.exec(old)?.[0] || '') + v.stem; if (!fonts.has(name)) fonts.set(name, { ...fonts.get(old), name, bold: false, black: false, weight: null });   // 굵기는 글꼴 이름에 들었다
    for (const c of l) c.font = name;
  }
}
