//! [hwpx-cowork] 2026-11-27 표 조각: 표 조각 조판 노드(행 기록·칸 조판·행 아래끝 확정)
//! 의 판단을 한 곳에 모은다. 책임: 표 하나를 남은 높이 A 안에서 행 기록과 칸 조각으로 쪼개고, 칸마다 다음 조각으로
//! 이어질지를 정하며, 행·조각의 아래끝을 HU 로 확정한다.
//!
//!
//! 행 고리·행 기록·아래끝 확정은 아직 옛 scan(`typeset/table/scan/**`)이 하고, 그 경로는 이 모듈의 규칙만 부른다
//! (남은 차례는 끝 문단).
//!
//! 판단은 `i32` HU 로 한다. px 는 이 모듈의 경계(인자)에서만 받는다.


#[cfg(test)]
mod tests {
    use crate::renderer::HWPUNIT_PER_INCH;
    use super::*;

    const DPI: f64 = 96.0;

    fn px(hu: f64) -> f64 {
        hu * DPI / HWPUNIT_PER_INCH
    }

}

// [hwpx-cowork] 2026-11-28 표 조각 K5n( K5): 표 조각 자리 함수 `table_piece` — 1단계는 지금 블록 표 경로를 그대로 부른다.
// (파일 끝에 두어 이 파일의 기존 줄 번호를 밀지 않는다. 같은 폴더의 `cut.rs`·`budget.rs` 는 table_layout·float_placement 의 하위 모듈이라 여기서 선언하지 않는다.)
pub(crate) mod records; // [hwpx-cowork] K10a-2: 기록 꼴은 pagination.rs 가 다시 내보낸다
