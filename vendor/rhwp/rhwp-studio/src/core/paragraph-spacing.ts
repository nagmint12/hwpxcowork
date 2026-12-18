// [hwpx-cowork] upstream v0.9.2 #9447: 문단 여백·들여쓰기 저장값(HWPUNIT×2)의 최하위 비트는
// CHAR(글자) 단위 표지다. px·pt 를 저장값으로 바꿀 때 round(px*150)·round(pt*200) 이 홀수가 되면
// 엔진이 그 값을 글자 단위로 풀어(style_resolver.rs para_margin_hwpunit) 길이가 몇 배로 바뀌고
// HWPX 에 unit="CHAR" 로 나간다. 절대 길이는 먼저 정수 HWPUNIT 으로 반올림한 뒤 2배 한다(늘 짝수).
// 업스트림 rhwp-studio/src/core/paragraph-spacing.ts 의 세 함수만 들여왔다(문단 간격 쪽 #7938 선행 변경은 옮기지 않음).

/** 절대 길이(HWPUNIT, 소수 허용) → 문단 길이 저장값(정수 HWPUNIT × 2, 짝수). 부호는 그대로 둔다. */
export function paragraphLengthFromHwpunit(hu: number): number {
  const magnitude = Math.round(Math.abs(hu)) * 2;
  return hu < 0 && magnitude > 0 ? -magnitude : magnitude;
}

/** pt → 문단 길이 저장값. */
export function paragraphLengthFromPt(pt: number): number {
  // 십진수 1.005pt는 정확히 100.5 HWPUNIT이다. 이진 부동소수 곱으로 경계값을 잃지 않는다.
  const [coefficient, exponent = '0'] = String(pt).split('e');
  return paragraphLengthFromHwpunit(Number(coefficient + 'e' + (Number(exponent) + 2)));
}

/** px(96dpi, zoom=1) → 문단 길이 저장값. 1px = 75 HWPUNIT. */
export function paragraphLengthFromPx(px: number): number {
  return paragraphLengthFromHwpunit(px * 75);
}
