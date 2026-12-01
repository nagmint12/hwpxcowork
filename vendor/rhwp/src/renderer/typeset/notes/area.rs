//! [hwpx-cowork] 2026-11-28 주석 K13a(구조 정리 2단계 ⓟ — 기록만, 아무도 안 읽음 → 결과 그대로 K13a):
//! 각주 영역 기록 `NoteArea` — 사이 몫·영역 합계·각주 몫의 생산자 하나.
//! 각주 몫은 단 폭 각주와 쪽 폭 각주의 영역을 더한 값이고(구분선 여백 포함),
//! 사이 몫은 영역이 비었으면 구분선 위 + 아래 여백, 아니면 각주 사이 간격이다.
//! 기록은 지금 조판 상태(`current_footnote_height` 등 — 각주를 넣을 때마다 `add_footnote_fragment_height` 가 쌓는 값)에서
//! 한 번에 읽어 HU 정수로 만든다. 상태 필드를 새로 더하지 않으므로 체크포인트·조판 기억 열쇠에 닿지 않는다.
//! 소비자(본문 한도 `available_height`·표 예산·그리기 영역)가 이 기록을 읽게 바꾸는 것은 K13b(ⓒ).

use crate::model::footnote::FootnotePlacement;
use crate::renderer::px_to_hwpunit;
use crate::renderer::typeset::TypesetState;

/// 지금 쪽(단마다 각주면 지금 단)의 각주 영역 기록. 값은 HU `i32`.
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(in crate::renderer::typeset) struct NoteArea {
    /// — 영역 합계(사이 몫·각주 높이 모두 — 구분선 굵기 없음, 조각 1).
    pub(in crate::renderer::typeset) total_hu: i32,
    /// — 첫 각주의 사이 몫(구분선 위 + 아래 여백).
    pub(in crate::renderer::typeset) first_spacing_hu: i32,
    /// — 뒤 각주의 사이 몫(각주 사이 간격).
    pub(in crate::renderer::typeset) between_hu: i32,
    /// 이 쪽(단)에 각주가 이미 들었는가(영역 ≠ 0).
    pub(in crate::renderer::typeset) has_notes: bool,
    /// 이 쪽에 구분선 몫(첫 각주 사이 몫)을 이미 넣었는가.
    pub(in crate::renderer::typeset) separator_reserved: bool,
    /// 단마다 영역인가(배치가 통단이 아님 — 단 영역), 아니면 쪽 영역.
    pub(in crate::renderer::typeset) per_column: bool,
}

#[allow(dead_code)]
impl NoteArea {
    /// 지금 조판 상태에서 기록을 채운다(생산자 하나).
    pub(in crate::renderer::typeset) fn of(st: &TypesetState) -> Self {
        let dpi = st.layout.dpi;
        Self {
            total_hu: px_to_hwpunit(st.current_footnote_height.max(0.0), dpi),
            first_spacing_hu: px_to_hwpunit(st.footnote_separator_overhead, dpi),
            between_hu: px_to_hwpunit(st.footnote_between_notes_margin, dpi),
            has_notes: !st.is_first_footnote_on_page,
            separator_reserved: st.current_page_has_footnote_separator,
            per_column: st.footnote_frame_policy().placement != FootnotePlacement::BelowText,
        }
    }

    /// — 다음 각주를 넣을 때의 사이 몫.
    pub(in crate::renderer::typeset) fn spacing_hu(&self) -> i32 {
        if self.has_notes { self.between_hu } else { self.first_spacing_hu }
    }

    /// — 영역 합계(엔진은 넣을 때마다 쌓으므로 쌓은 값 그대로).
    pub(in crate::renderer::typeset) fn recount(&self) -> i32 {
        self.total_hu
    }

    /// — 본문(단)이 쓸 수 있는 높이에서 빼는 각주 몫(엔진은 지금 영역 하나만 둔다).
    pub(in crate::renderer::typeset) fn share_hu(&self) -> i32 {
        self.total_hu
    }
}

#[cfg(test)]
mod tests {
    use super::NoteArea;

    #[test]
    fn spacing_follows_area() {
        // 영역이 비었으면 위 + 아래 여백(850 + 567), 아니면 각주 사이(283).
        let empty = NoteArea { first_spacing_hu: 1417, between_hu: 283, ..NoteArea::default() };
        assert_eq!(empty.spacing_hu(), 1417);
        let used = NoteArea { has_notes: true, total_hu: 4717, ..empty };
        assert_eq!(used.spacing_hu(), 283);
        assert_eq!(used.share_hu(), 4717);
        assert_eq!(used.recount(), 4717);
    }
}
