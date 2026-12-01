/** [hwpx-cowork] 용지 경계는 실제 화면 픽셀에 맞춘다. 렌더 예산이 고른 DPR은 별도다. */
export function snapToScreenPixel(cssPixels: number, dpr = globalThis.devicePixelRatio || 1): number {
  return Math.round(cssPixels * dpr) / dpr;
}

/** [hwpx-cowork] 용지의 반 픽셀 경계는 한/글 쪽 그림처럼 올린다. 단위 환산·곱셈의 부동소수점 오차만 복원한다. */
export function pageBitmapExtent(pageLength: number, scale: number): number {
  const pixels = pageLength * scale;
  return Math.max(1, Math.round(pixels + pixels * Number.EPSILON));
}

export function pageCssExtent(pageLength: number, zoom: number, dpr = globalThis.devicePixelRatio || 1): number {
  return pageBitmapExtent(pageLength, zoom * dpr) / dpr;
}

/** 한 열의 쪽 묶음을 가운데 놓을 때 화면과 줌 기준점이 공유하는 왼쪽 여백. */
export function centeredPageStripMargin(viewportWidth: number, stripWidth: number): number {
  return snapToScreenPixel(Math.max(0, (viewportWidth - stripWidth) / 2));
}
