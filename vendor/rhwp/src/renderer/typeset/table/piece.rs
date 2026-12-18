//! [hwpx-cowork] 2026-11-27 표 조각: 표 조각 조판 노드(행 기록·칸 조판·행 아래끝 확정)
//! 의 판단을 한 곳에 모은다. 책임: 표 하나를 남은 높이 A 안에서 행 기록과 칸 조각으로 쪼개고, 칸마다 다음 조각으로
//! 이어질지를 정하며, 행·조각의 아래끝을 HU 로 확정한다.
//!
//!
//! 행 고리·행 기록·아래끝 확정은 아직 옛 scan(`typeset/table/scan/**`)이 하고, 그 경로는 이 모듈의 규칙만 부른다
//! (남은 차례는 끝 문단).
//!
//! 판단은 `i32` HU 로 한다. px 는 이 모듈의 경계(인자)에서만 받는다.

use crate::renderer::HWPUNIT_PER_INCH;

/// [hwpx-cowork] 2026-11-27 : 빈 꼬리 이월 문턱 — 전역 빈 꼬리 넘김 한도 ( 전역 값).
/// 칸 내용이 끝나는 행에서 H − U 가 이 값 이상이면 꼬리를 다음 조각으로 넘기고, 작으면 이 조각에서 흡수한다.
/// 한/글 2022 실측: 모든 실행에서 1,283(tables15 style-0-tail 1282 흡수 · 1283 이월).
pub(crate) const HANGUL_BLANK_TAIL_CARRY_HU: i32 = 1283;

/// HU 격자의 내림(1e-6 HU 의 부동소수 잡음은 정수로 본다). 남은 높이·예산 쪽에 쓴다 — 엔진의 쪽 끝 예산은 한/글
/// (remaining_height 본문 − 1 − y, 표 조각 하나 하단 여유 100HU)보다 반 HU 크게 잡히는 일이 있어(`synthetic_rowbreak_row_guard_px` = 100.5HU)
/// 내림이 그 반 HU 를 버린다(tables20 원값: 엔진 1382.5 = 한/글 1382).
#[inline]
pub(crate) fn px_to_hu_floor(px: f64, dpi: f64) -> i32 {
    (px * HWPUNIT_PER_INCH / dpi + 1e-6).floor() as i32
}

/// [hwpx-cowork] 2026-11-27 : 칸 줄 수용 — 줄(들)의 아래끝 `need` 가 칸 안쪽 예산 `budget` 에 드는가
///
/// 이 비교로 내용 끝·다음 조각으로 이어짐·첫 줄도 못 둠을 가른다.
///
/// **저장 줄 유무·문단 종류·개체 유무와 무관한 한 규칙이다**(원칙 6). 한/글 2022 실측: 사용자 문서 B v1·v11 표 2 행 1
/// (칸 안쪽 예산 3,997HU 에 둘째 줄 아래끝 4,000 — 3HU 넘침 → 거절, 다음 조각으로 이어짐), tables18·tables20(A = K 수용, A = K − 1 이월).
/// 이 규칙이 대신한 옛 판단: 저장 줄 문단에만 준 0.1px(7.5HU) 여유 `ROW_CUT_CAPACITY_FP_EPSILON_PX`·`capacity_tolerance::for_next_unit`
/// 과 끝 줄 다듬기의 0.5px 여유 — 둘 다 HU 정수 비교의 3HU 넘침을 받아 E2(행 1 을 통째로 넘김)를 냈다( 'E2').
#[inline]
pub(crate) fn cell_line_fits_hu(need: f64, budget: f64, dpi: f64) -> bool {
    if !(need.is_finite() && budget.is_finite() && dpi > 0.0) {
        return false;
    }
    // [hwpx-cowork] 2026-11-27 H-4(임시 수정 — 원칙 6 반사성 보정): 같은 값 비교는 늘 든다 — 양쪽을 같은 내림으로 견준다. 엔진의 예산·높이는 noAdjust 1.5HU·일반
    // 100.5HU 쪽 끝 여유 같은 px 셈에서 .5HU 소수를 가지며, `nearest(need) <= floor(budget)` 은 그런 x 에서 x 대 x 를 거절했다. 이 보정이 바꾼 사용자 문서 결과는 아직
    // 없다(mwmovzmt6fa5d2 27쪽의 원인은 각주 영역 예약 35.5HU — 주석). 내림-내림은 1HU 미만 넘침(need 4,000.9 대 예산 4,000)도 받는다 — 엔진 값이 정수 HU 가 될
    // 때까지의 임시 폭이다. 지울 조건: 차례 3 정수화로 .5HU 출처가 사라지면 정수 비교로 되돌린다.
    px_to_hu_floor(need, dpi) <= px_to_hu_floor(budget, dpi)
}

/// 두 px 높이가 HU 격자에서 같은가 — 차가 반 HU 안(같은 값은 늘 같음). 칸 조각의 그린 높이와 컷 높이를 견줄 때 쓴다.
/// [hwpx-cowork] 2026-11-27 H-4(원칙 6 반사성 보정): 종전 '가까운 정수끼리 같음'은 .5HU 를 사이에 둔 두 값(4,617.4 · 4,617.6)을
/// 다르다고 했다 — 엔진 값의 .5HU 소수(쪽 끝 여유 100.5·1.5HU) 때문이다. 차례 3 정수화로 그 출처가 사라지면 정수 같음으로 되돌린다.
#[inline]
pub(crate) fn same_hu(a: f64, b: f64, dpi: f64) -> bool {
    a.is_finite() && b.is_finite() && dpi > 0.0 && ((a - b) * HWPUNIT_PER_INCH / dpi).abs() <= 0.5 + 1e-6
}

/// [hwpx-cowork] 2026-11-27 표 조각 원칙 6(HU 통일): `a ≤ b` 를 HU 정수로(양쪽 같은 내림, H-4 와 같은 셈) — **노드 규칙이 아니다**.
/// 옛 쪽 나눔 scan·그리기 경로가 '≤ + 0.1px'(`ROW_CUT_CAPACITY_FP_EPSILON_PX`)로 견주던 자리 가운데 칸 줄 수용이 아닌 것
/// — 자기 값 되비교·중첩 표 자리·저장 줄 프레임·행 단위 예산 — 을 여기로 모았다. 자리마다 주인 노드·차례를 주석에 적었고, 그 옛 경로가
/// 지워지면 이 함수도 함께 지운다( 끝 '남은 자리').
#[inline]
pub(crate) fn engine_hu_le(a: f64, b: f64, dpi: f64) -> bool {
    a.is_finite() && b.is_finite() && dpi > 0.0 && px_to_hu_floor(a, dpi) <= px_to_hu_floor(b, dpi)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DPI: f64 = 96.0;

    fn px(hu: f64) -> f64 {
        hu * DPI / HWPUNIT_PER_INCH
    }

    #[test]
    fn e2_second_line_three_hu_over_is_rejected() {
        // 사용자 문서 B v11 행 1: 칸 한도 4,339(엔진 4,339.5) − 안 여백 342, 둘째 줄 아래끝 4,000.
        assert!(!cell_line_fits_hu(px(4000.0), px(3997.5), DPI));
        assert!(!cell_line_fits_hu(px(4000.0), px(3997.0), DPI));
    }

    #[test]
    fn equal_fits_and_one_hu_short_does_not() {
        // tables18·tables20: A = K 수용, A = K − 1 이월.
        assert!(cell_line_fits_hu(px(1382.0), px(1382.0), DPI));
        assert!(cell_line_fits_hu(px(1382.0), px(1382.5), DPI));
        assert!(!cell_line_fits_hu(px(1382.0), px(1381.0), DPI));
    }

    #[test]
    fn equal_half_hu_values_fit() {
        // H-4: 같은 값 비교는 .5HU 소수여도 든다(반사성 — 원칙 6). 값은 noAdjust 1.5HU 여유로 생기는 .5HU 꼴의 예.
        assert!(cell_line_fits_hu(px(4617.5), px(4617.5), DPI));
        assert!(cell_line_fits_hu(px(50651.5), px(50651.5), DPI));
        assert!(!cell_line_fits_hu(px(4618.0), px(4617.5), DPI));
    }

    #[test]
    fn same_hu_is_reflexive_and_half_hu_wide() {
        assert!(same_hu(px(4617.5), px(4617.5), DPI));
        assert!(same_hu(px(4617.4), px(4617.6), DPI));
        assert!(!same_hu(px(4617.0), px(4618.0), DPI));
        assert!(engine_hu_le(px(4617.5), px(4617.5), DPI));
        assert!(!engine_hu_le(px(4618.0), px(4617.5), DPI));
    }

    #[test]
    fn float_sum_noise_is_an_exact_fit() {
        let need = px(3000.0) + px(1000.0);
        assert!(cell_line_fits_hu(need, px(4000.0), DPI));
        assert!(cell_line_fits_hu(px(4000.0), px(3000.0) + px(1000.0), DPI));
    }
}

// [hwpx-cowork] 2026-11-28 표 조각 K5n( K5): 표 조각 자리 함수 `table_piece` — 1단계는 지금 블록 표 경로를 그대로 부른다.
// (파일 끝에 두어 이 파일의 기존 줄 번호를 밀지 않는다. 같은 폴더의 `cut.rs`·`budget.rs` 는 table_layout·float_placement 의 하위 모듈이라 여기서 선언하지 않는다.)
pub(crate) mod records; // [hwpx-cowork] K10a-2: 기록 꼴은 pagination.rs 가 다시 내보낸다
pub(in crate::renderer::typeset) mod row_loop;
#[allow(unused_imports)]
pub(in crate::renderer::typeset) use row_loop::{table_piece, TablePiece, TablePieceInput};
