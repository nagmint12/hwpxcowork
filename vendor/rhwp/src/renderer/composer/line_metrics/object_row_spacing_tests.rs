//! [hwpx-cowork] 2026-11-28 줄 메트릭 K3b: `composer/line_breaking.rs` 의 `mod object_row_spacing_tests { … }` 를 옮긴 곳
//! (모듈 자리 그대로 `composer::line_breaking::object_row_spacing_tests` — 안쪽 들여쓰기만 한 단 뺌).

//! 고정형: 한/글 2022(12.0.0.3146) 실측(시험지 tacobj-spacing-types, 2026-11-25 KST) — 글자처럼 그림 3000 + 11pt 줄의 저장 간격.
use super::object_row_line_spacing_hwp;
use crate::model::style::LineSpacingType;

#[test]
fn fixed_and_at_least_spacing_use_object_row_height() {
    let px = |hu: f64| hu / 75.0;
    assert_eq!(object_row_line_spacing_hwp(LineSpacingType::Fixed, px(2000.0), 3000, 96.0), Some(-1000));
    assert_eq!(object_row_line_spacing_hwp(LineSpacingType::Minimum, px(5000.0), 3000, 96.0), Some(2000));
    assert_eq!(object_row_line_spacing_hwp(LineSpacingType::Minimum, px(2000.0), 3000, 96.0), Some(0));
    assert_eq!(object_row_line_spacing_hwp(LineSpacingType::SpaceOnly, px(500.0), 3000, 96.0), None);
    assert_eq!(object_row_line_spacing_hwp(LineSpacingType::Percent, 100.0, 3000, 96.0), None);
}
