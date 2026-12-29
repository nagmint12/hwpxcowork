import type { EventBus } from '@/core/event-bus';
import type { CursorState } from './cursor';
import { t } from '../i18n/index.ts';

export type HeaderFooterEditingMode = 'header' | 'footer';

export interface HeaderFooterModeState {
  mode: HeaderFooterEditingMode;
  sectionIdx: number;
  applyTo: number;
  previewPage: number;
}

export type HeaderFooterModeChangedPayload = 'none' | HeaderFooterModeState;

/** [hwpx-cowork] 2026-12-29 편집 대상 값(applyTo)의 적용 쪽 — 위 비트는 같은 종류 가운데 몇 번째인지다(엔진 `header_footer_target_value`). */
export const headerFooterPlace = (applyTo: number): number => applyTo & 3;

/**
 * [hwpx-cowork] 2026-12-29 사용자가 고른 종류·위치(0 양쪽·1 짝수·2 홀수)의 머리말/꼬리말. 그 쪽에 그 종류가 보이면 바로 그것이다 —
 * 한 구역에 양 쪽 머리말이 둘 이상이면 고른 위치만으로는 늘 첫째(앞쪽 쪽의 것)를 가리킨다.
 */
export function shownHeaderFooterTarget(
  wasm: { getHeaderFooterEditTarget(page: number, isHeader: boolean): { sectionIndex: number; applyTo: number } },
  page: number, isHeader: boolean, sectionIndex: number, place: number,
): number {
  try {
    const shown = wasm.getHeaderFooterEditTarget(page, isHeader);
    return shown.sectionIndex === sectionIndex && headerFooterPlace(shown.applyTo) === place ? shown.applyTo : place;
  } catch { return place; }
}

export function headerFooterApplyToLabel(target: number): string {
  const applyTo = headerFooterPlace(target);
  if (applyTo === 1) return t('ui.hfApplyTo.even');
  if (applyTo === 2) return t('ui.hfApplyTo.odd');
  return t('ui.hfApplyTo.both');
}

export function headerFooterModeState(cursor: CursorState): HeaderFooterModeChangedPayload {
  if (!cursor.isInHeaderFooter()) return 'none';
  return {
    mode: cursor.headerFooterMode === 'header' ? 'header' : 'footer',
    sectionIdx: cursor.hfSectionIdx,
    applyTo: cursor.hfApplyTo,
    previewPage: cursor.hfPreviewPage,
  };
}

export function emitHeaderFooterModeChanged(eventBus: EventBus, cursor: CursorState): void {
  eventBus.emit('headerFooterModeChanged', headerFooterModeState(cursor));
}

export function parseHeaderFooterModeChanged(
  payload: unknown,
): HeaderFooterModeChangedPayload {
  if (payload === 'none') return 'none';
  if (payload === 'header' || payload === 'footer') {
    return {
      mode: payload,
      sectionIdx: 0,
      applyTo: 0,
      previewPage: 0,
    };
  }
  if (!payload || typeof payload !== 'object') return 'none';
  const value = payload as Partial<HeaderFooterModeState>;
  if (
    (value.mode !== 'header' && value.mode !== 'footer')
    || !Number.isSafeInteger(value.sectionIdx)
    || !Number.isSafeInteger(value.applyTo)
    || !Number.isSafeInteger(value.previewPage)
  ) {
    return 'none';
  }
  return value as HeaderFooterModeState;
}
