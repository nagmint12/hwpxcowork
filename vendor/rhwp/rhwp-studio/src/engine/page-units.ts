// [hwpx-cowork] 2026-11-30 K15 E-7( 지휘 결정 2): 편집 입력의 쪽 px(96 DPI) ↔ HWPUNIT 바꾸기를 소비 끝
// 이 한 자리로 모은다. 1 쪽 px = 75 HU(7200 HU/inch ÷ 96 px/inch). 조판 값은 엔진이 HU 정수로 내고, 편집기는 끌기 증감·미리보기
// 선 자리처럼 포인터 입력을 바꿀 때만 이 함수들을 쓴다. 셈 차례(곱한 뒤 나누기·반올림 자리)는 예전 각 자리의 식 그대로다.

/** 쪽 px 하나의 HWPUNIT. */
export const HU_PER_PAGE_PX = 75;

/** 쪽 px 길이 → HWPUNIT(반올림). */
export function pagePxToHu(px: number): number {
  return Math.round(px * HU_PER_PAGE_PX);
}

/** HWPUNIT → 쪽 px 길이. */
export function huToPagePx(hu: number): number {
  return hu / HU_PER_PAGE_PX;
}

/** 화면 px 길이(배율 `zoom` 이 곱해진 값) → HWPUNIT(반올림). */
export function screenPxToHu(px: number, zoom: number): number {
  return Math.round(px * HU_PER_PAGE_PX / zoom);
}
