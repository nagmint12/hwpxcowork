//! [hwpx-cowork] 2026-11-26 R5C: '줄이 쪽에 드는가' 한 판단 — 글줄의 일반 단 끝 비교와 개체가 들어가는가의 비교는
//! 같은 꼴이다: 줄(또는 글자처럼 개체 줄)의 본체 아래끝이 한계보다 **작아야** 든다(HU 정수, 엄격 — 같으면 다음 쪽).
//! 실측(한/글 2022 12.0.0.3146): 1100HU 글줄의 남은 높이 1099·1100·1101 → 다음·다음·현재 쪽, 뒤 줄 간격은 수용에 안 쓴다.
//! 고정 간격 그림 3000·표 4000 은 남은 3001·4001 부터.
//!
//!
//! 엔진이 줄을 지은 문단(저장 줄 없음)의 경계 판정은 이 함수 하나를 쓴다 — 격자 글줄 진입(`paragraph/flow.rs`), 글자처럼 그림·도형
//! 한 줄 문단(`paragraph/overflow.rs atomic_overflow_fits`), 계획 길의 줄 수용 전체(`inline_flow InlineFlowPlan::exceeds_row_budget` — 2026-11-28 K9d-p2a 부터 줄 종류·허용치 없이, 개체 계획 포함).
//! 통째 수용(`paragraph/whole_decision.rs`)·줄 나눔 고리(`paragraph/scan.rs`)는 같은 경계를 한도에서 1HU(`fit::layout_drift_safety_px`)
//! 를 빼고 '이하'로 견주는 꼴이라 결과가 같다. 한/글 저장 줄(LineSeg)을 증언으로 쓰는 경로(`LADDER_FIT_EPSILON_PX`·
//! `pagination_tolerance_px`·#409 넘침 허용)는 저장 조판 정보가 우선인 계약이라 이 판단을 쓰지 않는다.

/// px 를 HU 정수로(반올림) — 엔진 쪽 나눔 높이는 HU 를 px 로 바꾼 값을 더한 것이라 반올림이 원래 정수를 되찾는다.
pub(crate) fn hu(px: f64, dpi: f64) -> i64 {
    (px * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i64
}

/// 본체 아래끝 `bottom_px` 가 한계 `limit_px` 안에 드는가 — HU 정수로 `아래끝 < 한계`(들어감 검사).
pub(crate) fn body_fits_below(bottom_px: f64, limit_px: f64, dpi: f64) -> bool {
    hu(bottom_px, dpi) < hu(limit_px, dpi)
}

#[cfg(test)]
mod tests {
    use super::body_fits_below;

    /// 1100HU 줄, 남은 1099·1100·1101HU → 안 듦·안 듦·듦.
    #[test]
    fn one_hu_exclusive_boundary() {
        let px = |hu: f64| hu * 96.0 / 7200.0;
        for (remaining, fits) in [(1099.0, false), (1100.0, false), (1101.0, true)] {
            let top = px(65762.0 - remaining);
            assert_eq!(body_fits_below(top + px(1100.0), px(65762.0), 96.0), fits, "남은 {remaining}");
        }
    }
}
