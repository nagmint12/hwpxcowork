//! [hwpx-cowork] 2026-11-28: 개체 기록 함수 — 쪽 배치 목록 끼움·
//! 제한 개체 이월 기준(앞 자리)·쪽 띠 다음 쪽 판정. `transition.rs` 에서 몸통 글자 그대로 옮겼다(결과 그대로).
use crate::renderer::typeset::TypesetState;
impl TypesetState {
    /// [hwpx-cowork] 2026-11-27 R8T compatlimit 원인 2: 본문 제한 개체 세로 들어감 검사의 한계 늘림(px). 개체 비트 5
    /// extendVertLimitToPageMargins(Hunmin 0x24·MS_WORD 0x1ec 묶음)이면 한계 = 본문 높이 + 아래 여백(엔진 쪽 배치의 꼬리말 영역 =
    /// 본문 아래끝 ~ 용지 − 꼬리말 여백). 한/글 2022 값 probe_objects_compatlimith picture-edge-*-2000: 그림 61400..69400 이
    /// 본문(65762) + 4252 안이라 이 쪽에 남는다. 글줄 쪽 끝 판정에는 쓰지 않는다. (용지 끝까지인지 — 꼬리말 여백 포함 — 는 이 시험지로
    /// 가르지 못한다: 4252 와 8504 사이 실측 없음.)
    pub(in crate::renderer::typeset) fn restricted_object_limit_extension(
        &self,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> f64 {
        Self::object_limit_extension_px(self.data.layout.footer_area.height, styles)
    }

    /// [hwpx-cowork] 2026-11-30 K9e (A)·개체: 늘림 몫 규칙 하나 — 옛 길(`restricted_object_limit_extension`)과 줄 짓기 계획의 들어감 검사
    /// (`InlineFlowFrame::object_limit_extension_hu`)가 같이 쓴다.
    pub(in crate::renderer::typeset) fn object_limit_extension_px(
        footer_area_height: f64,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> f64 {
        if styles.flow_options.extend_vert_limit {
            footer_area_height.max(0.0)
        } else {
            0.0
        }
    }

    /// [hwpx-cowork] 2026-12-26 새 길로 짠 표와 한 문단인 글 앞·글 뒤 개체가 기대는 자리(단 위끝 기준 px).
    pub(in crate::renderer::typeset) fn seat_layer_object(&mut self, key: (usize, usize), anchor: f64) {
        let placement = crate::renderer::float_placement::ParagraphFloatPlacement {
            flow: crate::renderer::float_placement::ParagraphFloatFlow::OnRow,
            anchor_y: anchor,
            stored_host_origin: None,
            stored_successor_line_origin: None,
            table_left: None,
            table_top: anchor,
            occupied_bottom: anchor,
        };
        self.data.paragraph_float_placements.insert(key, placement);
    }

    /// 넘어온 어울림 개체의 상자를 이 단의 배치 목록에 넣는다.
    pub(in crate::renderer::typeset) fn seat_carried_side(&mut self, frame: &crate::renderer::typeset::DeferredStoredFrameControl) {
        use crate::renderer::page_placement_list::{PlacedObject, PlacedWrap, PlacementCandidate};
        let Some(side) = &frame.side else { return };
        let column = self.inline_flow_column();
        let (left, top) = (crate::renderer::px_to_hwpunit(column.x, self.data.layout.dpi), crate::renderer::px_to_hwpunit(column.y, self.data.layout.dpi));
        let (horizontal, vertical) = (side.horizontal.start + left..side.horizontal.end + left, side.vertical.start + top..side.vertical.end + top);
        let line = crate::renderer::layout_frame::FrameExclusion { horizontal: horizontal.clone(), vertical: vertical.clone(), ..side.clone() };
        let candidate = PlacementCandidate {
            para_index: frame.para_index, control_index: frame.control_index, wrap: PlacedWrap::Square, para_flow: true, allow_overlap: false, horizontal, vertical,
        };
        if let Err(never) = self.data.placement_list.upsert_with_storage(PlacedObject::from_candidate(&candidate, 0, Some(line)), &crate::storage::Unbounded) {
            match never {}
        }
    }

}
