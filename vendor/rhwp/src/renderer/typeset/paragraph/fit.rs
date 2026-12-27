//! 문단이 단에 드는가 — 한/글은 줄의 아래끝이 본문 아래끝보다 1HU 라도 위여야 그 단에 둔다(실측 `probe_objects` tac-fit·empty-fill −1·0·+1).

use super::metrics::FormattedParagraph;
use crate::renderer::typeset::TypesetState;

/// 엄격 비교(`아래끝 < 본문 끝`)의 1HU(px).
pub(in crate::renderer::typeset) const SEAT_PX: f64 = 1.0 / 75.0;

/// 이 단에 줄을 더 둘 수 있는 높이(각주 몫·띠의 위끝·쪽 아래 고정 개체를 뺀 것).
pub(super) fn column_room(st: &TypesetState) -> f64 {
    (st.available_height() - SEAT_PX - st.current_height).max(0.0)
}

pub(in crate::renderer::typeset) fn exclusion_probe_height(fmt: &FormattedParagraph) -> f64 {
    // 배제 영역은 첫 글줄의 실제 높이로 짚는다. 뒤 줄간격은 다음 흐름이 소비할 공간이며, 표 위에 들어가는 잉크를 표 아래로 밀 근거가 아니다.
    // [#7687] 한/글은 줄 상자가 띠에 걸리면 띠 아래로 보낸다.
    fmt.line_heights.first().copied().unwrap_or(fmt.height_for_fit)
}

/// [hwpx-cowork] 2026-11-28 N4 sk20(지휘 1안 — x2notegrid 16 하위 시험 'following body fit decision'): 문단을 이 단에 통째로
/// 받을지 판단한 자리의 결정 기록 `wholeFit` 하나. 문단 흐름과 계획 길 수용이 같은 이름·같은 앞 칸(`total contentFit pageEndFit
/// available trueAvailable body`)으로 남긴다 — `trueAvailable` = 각주 몫을 뺀 남은 높이, `body` = 각주를 빼기 전 본문 높이(시험이 `body − trueAvailable` 로
/// 각주 예약을 잰다). 뒤 칸(`extra` — 앞에 빈칸)은 그 길만의 값. 기록 창이 켜졌을 때만.
#[track_caller]
pub(in crate::renderer::typeset) fn record_whole_fit(
    st: &TypesetState,
    total: f64,
    content_fit: f64,
    page_end_fit: f64,
    available: f64,
    extra: impl FnOnce() -> String,
) {
    if crate::renderer::layout_trace_log::enabled() {
        crate::renderer::layout_trace_log::record(
            st.pages.len(),
            "wholeFit",
            st.current_height,
            st.current_height,
            format!(
                "total={} contentFit={} pageEndFit={} available={} trueAvailable={} body={}{}",
                total,
                content_fit,
                page_end_fit,
                available,
                st.available_height(),
                st.base_available_height(),
                extra(),
            ),
            std::panic::Location::caller(),
        );
    }
}
