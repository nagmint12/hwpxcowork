//! [hwpx-cowork] 2026-11-28 칸 K10b: 칸 조각 세로 정렬 옮김·사용 높이 셈 — 표 조각 기록(표 조각 K10a-2)의 칸 조각을 그리기가 읽을 때 쓴다.
//!
//! 규칙: 옮김은 확정 조각의 안쪽 높이(조각 높이 − 고른 위·아래 여백)와 그 조각에 놓인 내용 높이로
//! 한 번 정하고, 글 줄·개체에 같은 값을 쓴다. 조각 높이·컷에는 더하지 않는다. 판단은 i32 HU, px 는 경계에서만.
//! 표 조각 조판(측정·배치)은 칸 세로 정렬을 쓰지 않는다 — 이 옮김을 읽지 않는다.

use crate::model::table::VerticalAlign;

/// [hwpx-cowork] 2026-11-27: 규칙 — 여유(안쪽 − 사용)가 양수일 때 TOP 0·CENTER 정수 절반·BOTTOM 전부,
/// 여유가 0 이하이면 0 — 칸 조각 세로 정렬. 그 밖의 정렬 값은 엔진 모델에 없다(HWPX 세 값만 읽음).
pub(crate) fn piece_shift_hu(align: VerticalAlign, inner_hu: i32, used_hu: i32) -> i32 {
    let free = inner_hu - used_hu;
    if free <= 0 {
        return 0;
    }
    match align {
        VerticalAlign::Top => 0,
        VerticalAlign::Center => free / 2,
        VerticalAlign::Bottom => free,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shift_follows_free_space_only() {
        // cell-align-odd(probe_objects_cell_s2): 안쪽 4719·사용 1100 → 가운데 1809, 아래 3619.
        assert_eq!(piece_shift_hu(VerticalAlign::Top, 4719, 1100), 0);
        assert_eq!(piece_shift_hu(VerticalAlign::Center, 4719, 1100), 1809);
        assert_eq!(piece_shift_hu(VerticalAlign::Bottom, 4719, 1100), 3619);
        // 여유 1·0·음수(cell-align-free-1, cell-window-empty).
        assert_eq!(piece_shift_hu(VerticalAlign::Center, 1101, 1100), 0);
        assert_eq!(piece_shift_hu(VerticalAlign::Bottom, 1101, 1100), 1);
        assert_eq!(piece_shift_hu(VerticalAlign::Bottom, 1100, 1100), 0);
        assert_eq!(piece_shift_hu(VerticalAlign::Center, 900, 1100), 0);
    }
}
