//! [hwpx-cowork] 2026-11-28 단 K9c(구조 정리 2단계 ⓒ): 문단 흐름이 쓰는 줄 전진은 줄 기록
//! (`line_pieces::LineRecord` — 줄 조각 K9a 의 `project`)에서 읽는다. 지금까지 흐름 자리마다 `LineSeg` 조각을 하나씩
//! `line_height + line_spacing` 으로 더했다 — 한 물리 줄이 조각 여럿(어울림 개체 옆 줄 — FIRST·LAST 조각)이면 그 줄의
//! 전진을 조각 수만큼 거듭 셌다. 한/글은 물리 줄마다
//! 한 번 전진한다(전체 H + 간격 S) — 줄 기록 하나 = 물리 줄 하나다. 1단계 값은 `total_h` = 그 줄 첫 조각의 `line_height`,
//! `spacing` = `line_spacing`(K9a — 상자 높이와 전진 높이를 가르는 것은 3단계).
//!
//! 옛 다시 셈(조각마다 더함)은 이 파일로 옮긴 자리에서 지웠다 — 남기지 않는다(사용자 지시 11-28: fork 와 이중 금지).

use crate::model::paragraph::LineSeg;
use crate::renderer::hwpunit_to_px;
use crate::renderer::line_pieces::LineRecord;

/// 줄 기록 하나의 전진(HU) — 전체 H + 간격 S.
pub(crate) fn advance_hu(line: &LineRecord) -> i32 {
    line.total_h.saturating_add(line.spacing)
}

/// 문단(또는 그 앞부분 `rows`)의 줄 전진 합(HU) — 물리 줄마다 한 번.
pub(crate) fn rows_advance_hu(rows: &[LineSeg]) -> i32 {
    LineRecord::project(rows)
        .iter()
        .fold(0i32, |sum, line| sum.saturating_add(advance_hu(line)))
}

/// 문단(또는 그 앞부분 `rows`)의 줄 전진 합(px) — 물리 줄마다 px 로 바꿔 더한다(줄마다 바꾸던 옛 셈과 같은 반올림 차례).
pub(crate) fn rows_advance_px(rows: &[LineSeg], dpi: f64) -> f64 {
    LineRecord::project(rows)
        .iter()
        .map(|line| hwpunit_to_px(advance_hu(line), dpi))
        .sum()
}

/// 첫 물리 줄의 기록(첫 조각 하나로 만든다 — 줄 기록은 그 줄 첫 조각의 높이·간격을 싣는다).
pub(crate) fn first_line(rows: &[LineSeg]) -> Option<LineRecord> {
    rows.first().and_then(|first| LineRecord::project(std::slice::from_ref(first)).pop())
}

/// 첫 물리 줄의 전진(HU).
pub(crate) fn first_line_advance_hu(rows: &[LineSeg]) -> Option<i32> {
    first_line(rows).map(|line| advance_hu(&line))
}
