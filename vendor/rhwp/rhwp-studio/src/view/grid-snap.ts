/**
 * [hwpx-cowork] 2026-12-03 보기 > 격자 > 격자 설정의 '격자 방식'을 개체 끌기에 쓴다(한/글 메뉴 대조 감사 D7).
 *
 * 종전에는 '상관 없이 / 자석 효과 / 격자에만 붙이기'를 골라도 저장만 되고 아무 데서도 읽지 않았다.
 * 한/글 격자 설정 창의 세 갈래 뜻(창 이름표 그대로):
 * - 상관 없이: 격자와 관계없이 놓는다.
 * - 격자에만 붙이기: 개체의 왼쪽 위 꼭짓점을 가장 가까운 격자점에 붙인다(가로·세로 모두).
 * - 자석 효과: 꼭짓점이 격자선에 가까우면(축마다) 그 선에 붙고, 멀면 놓은 자리 그대로.
 * 끌어당기는 거리는 한/글 값을 재지 못해(미확인) 격자 간격의 1/4 로 둔다. 격자를 보이지 않게 끈 동안은 붙이지 않는다
 * (보이지 않는 격자에 붙으면 끌기가 까닭 없이 튀어 보인다 — 한/글이 숨은 격자에도 붙는지는 미확인).
 * 격자 원점·간격은 그리기(`grid-overlay.ts`)와 같은 셈을 쓴다.
 */
import type { GridViewSettings } from './grid-settings';

const MM_TO_PX = 96 / 25.4;

/** 쪽 안 격자 원점(px, 쪽 왼쪽 위 기준) — grid-overlay 의 원점 + 사용자 어긋남 */
export function gridOriginPx(
  page: { bodyLeft: number; marginTop: number; marginHeader: number },
  settings: Pick<GridViewSettings, 'origin' | 'offsetXmm' | 'offsetYmm'>,
): { x: number; y: number } {
  const base = settings.origin === 'paper' ? { x: 0, y: 0 } : { x: page.bodyLeft, y: page.marginTop + page.marginHeader };
  return { x: base.x + settings.offsetXmm * MM_TO_PX, y: base.y + settings.offsetYmm * MM_TO_PX };
}

function snapAxis(value: number, origin: number, step: number, mode: GridViewSettings['snapMode']): number {
  if (!(step > 0)) return value;
  const nearest = origin + Math.round((value - origin) / step) * step;
  if (mode === 'gridOnly') return nearest;
  if (mode === 'magnetic') return Math.abs(nearest - value) <= step / 4 ? nearest : value;
  return value;
}

/**
 * 개체 왼쪽 위 꼭짓점(쪽 px)을 격자 방식대로 맞춘 자리. 붙이지 않는 경우(상관 없이·격자 숨김)면 그대로.
 */
export function snapObjectCorner(
  settings: GridViewSettings,
  page: { bodyLeft: number; marginTop: number; marginHeader: number },
  x: number,
  y: number,
): { x: number; y: number } {
  if (!settings.visible || settings.snapMode === 'free') return { x, y };
  const o = gridOriginPx(page, settings);
  return {
    x: snapAxis(x, o.x, settings.horizontalMm * MM_TO_PX, settings.snapMode),
    y: snapAxis(y, o.y, settings.verticalMm * MM_TO_PX, settings.snapMode),
  };
}
