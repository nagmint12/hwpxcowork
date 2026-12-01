// [hwpx-cowork] 표·그림 캡션 자리(2026-11-27 — docs/MCP_REDESIGN_2026-11-16.md §23).
// HWPX 저장값: <hp:caption side="LEFT|RIGHT|TOP|BOTTOM" fullSz width gap lastWidth> 와 그 안 <hp:subList vertAlign>.
// 옆(왼쪽·오른쪽) 캡션의 세로 맞춤 = 캡션 목록의 vertAlign — 편집기 표 속성의 캡션 9칸(왼쪽 위·위·오른쪽 위 / 왼쪽 가운데·없음·오른쪽 가운데 /
// 왼쪽 아래·아래·오른쪽 아래)과 같은 뜻이다(vendor/rhwp/rhwp-studio/src/ui/table-cell-props-dialog.ts — dir = side, sub = vertAlign).
// 위·아래 캡션: 한/글 2022 가 다시 저장한 표(운영 문서 mwuel3wt1692f9 판 68)는 width 8503·gap 850·lastWidth = 표 폭, 목록 vertAlign TOP.
// 옆 캡션의 width 는 캡션 상자 폭이고 표 오른쪽(왼쪽)에 gap 만큼 떨어져 놓인다(편집기 엔진 renderer/layout/picture_footnote.rs — Right: x = 표 오른쪽 끝).
export const CAPTION_SIDES = Object.freeze(['TOP', 'BOTTOM', 'LEFT', 'RIGHT']);
export const CAPTION_ALIGNS = Object.freeze(['TOP', 'CENTER', 'BOTTOM']);
const SIDE_KO = { TOP: '위', BOTTOM: '아래', LEFT: '왼쪽', RIGHT: '오른쪽' };
const ALIGN_KO = { TOP: '위', CENTER: '가운데', BOTTOM: '아래' };

const tagAttr = (tag, k) => (new RegExp(`\\s${k}="([^"]*)"`).exec(tag || '') || [])[1];
export const isSideCaption = (side) => side === 'LEFT' || side === 'RIGHT';

/**
 * 캡션 여는 태그(hp:caption)와 캡션 목록 vertAlign → { side, align?(옆 캡션만), width, gap } | null(캡션 없음).
 * side 가 없거나 모르는 값이면 BOTTOM(한/글·편집기 엔진 파서 — vendor/rhwp/src/parser/hwpx/section.rs 캡션 side 기본값과 같다)
 */
export function captionPlacement(tag, vertAlign) {
  if (!tag) return null;
  const s = String(tagAttr(tag, 'side') || '').toUpperCase();
  const side = CAPTION_SIDES.includes(s) ? s : 'BOTTOM';
  const out = { side };
  if (isSideCaption(side)) { const v = String(vertAlign || '').toUpperCase(); out.align = CAPTION_ALIGNS.includes(v) ? v : 'TOP'; }
  const w = parseInt(tagAttr(tag, 'width'), 10); const g = parseInt(tagAttr(tag, 'gap'), 10);
  out.width = Number.isFinite(w) ? w : 8503; out.gap = Number.isFinite(g) ? g : 850;
  return out;
}

/**
 * 캡션 lastWidth(글 줄 폭): 위·아래 캡션 = 개체 폭, 왼쪽·오른쪽 캡션 = 캡션 폭(width).
 * 한/글 2022(COM 12.0.0.3146) 실측 2026-11-27: 옆 캡션 표·그림을 열어 다시 저장하면 lastWidth="8503"(= width), 위·아래는 표·그림 폭
 * (artifacts/caption-position-20261127/hangul-result·hangul-fig 의 saved.hwpx)
 */
export function captionLastWidth(side, objectWidth, captionWidth) {
  return isSideCaption(side) ? captionWidth : objectWidth;
}

/** 캡션 여는 태그 tag 의 lastWidth 를 그 자리(side)와 개체 폭에 맞춘다(captionLastWidth) */
export function fitCaptionLastWidth(tag, objectWidth) {
  const p = captionPlacement(tag, null); if (!p) return tag;
  const v = captionLastWidth(p.side, objectWidth, p.width);
  return /\slastWidth="/.test(tag) ? tag.replace(/(\slastWidth=")[^"]*"/, `$1${v}"`) : tag.replace(/\s*>$/, ` lastWidth="${v}">`);
}

/** 캡션 자리의 한국어 이름: 위 · 아래 · 왼쪽 위 · 오른쪽 아래 … (편집기 캡션 9칸과 같은 이름) */
export function captionPlaceText(p) {
  if (!p) return '';
  return p.align ? `${SIDE_KO[p.side]} ${ALIGN_KO[p.align]}` : SIDE_KO[p.side] || '';
}

/** 개체 XML 머리(캡션이 든 부분)에서 그 개체 자신의 첫 캡션 → { tag, subList, placement } | null */
export function captionIn(head) {
  const m = /<hp:caption\b[^>]*>\s*(<hp:subList\b[^>]*>)?/.exec(head || '');
  if (!m) return null;
  const tag = /^<hp:caption\b[^>]*>/.exec(m[0])[0];
  return { tag, subList: m[1] || null, placement: captionPlacement(tag, tagAttr(m[1], 'vertAlign')) };
}
