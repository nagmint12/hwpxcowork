export type BorderHitBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * 페이지 좌표의 점이 클릭으로 표를 고르는 외곽 띠 안인지 판정한다.
 *
 * [hwpx-cowork] E1 e: 한/글 2022 정지 클릭 실측(한/글 2022 화면, 116%·200%,
 * hangul-right-e1d left-click-*, hangul-scope-scan·-scan-small·-scan-nested2·-scan-page2g): 왼쪽·위 바깥선은
 * 선 ±1 화면 px(446–448, 713–715, 이어지는 쪽 조각 위선 80–82), 오른쪽·아래 바깥선은 선 바깥 1~3 px
 * (641–643·585–587, 822–824)에서만 표를 고른다. 선 ±2 px 밖(444·449)과 오른쪽·아래 선 위(639–640·821)는 고르지 않는다.
 * 띠는 배율과 무관한 화면 px 라 쪽 좌표로는 배율로 나눈다. 예전 5 쪽 px 사방 띠는 한/글보다 넓었다.
 */
export function isPointNearBoxBorder(
  pageX: number,
  pageY: number,
  bbox: BorderHitBox,
  zoom = 1,
): boolean {
  const scale = zoom > 0 ? zoom : 1;
  const grab = 1.5 / scale;
  const outside = (d: number) => d * scale > 0.5 && d * scale <= 3.5;
  const right = bbox.x + bbox.width;
  const bottom = bbox.y + bbox.height;
  const inVertRange = pageY >= bbox.y - grab && pageY <= bottom + 3.5 / scale;
  const inHorzRange = pageX >= bbox.x - grab && pageX <= right + 3.5 / scale;
  const nearLeft = Math.abs(pageX - bbox.x) <= grab;
  const nearTop = Math.abs(pageY - bbox.y) <= grab;
  return (nearLeft && inVertRange) || (nearTop && inHorzRange) ||
         (outside(pageX - right) && inVertRange) || (outside(pageY - bottom) && inHorzRange);
}
