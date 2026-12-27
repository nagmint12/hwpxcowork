//! [hwpx-cowork] 2026-12-26 글·줄바꿈·필드·다른 글자처럼 개체와 한 문단인 새 길 글자처럼 표(11단계 `lane::SHARED`, `list_layout::rows_hold_tables`).
//!
//! 한/글에는 이런 표를 놓는 규칙이 따로 없다. 표는 줄의 글자 하나이고, 줄 고리가 줄마다 이 단에 받을지 정한다. 그래서 여기서
//! 하는 일은 문단의 줄을 지금 단의 틀로 지어 `place_host_lines` 에 넘기는 것뿐이다. 한 줄에 드는 표가 쪽을 넘치면 그 줄부터 다음 쪽이고, 쪽보다 큰 표는 새 쪽 맨 위에
//! 넘친 채 놓인다. 글 앞·글 뒤 개체는 줄을 막지 않으므로 제 줄이 놓인 단에 항목만 남긴다.
//!
//! 옛 길은 문단의 꼴마다 갈라져 있었다(저장 줄 셈, 한 줄짜리 계획, 표를 하나씩 쌓는 고리). 갈래마다 줄의 높이를 다르게 어림해 뒤 글이 어긋나고, 표가 자라면 옆 표와 겹쳤다.
use super::lines::{ RowHost};
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::float_placement::overflow_para_object_next_page_placement;
use crate::renderer::inline_flow::InlineFlowPlan;
use crate::renderer::list_layout::{layer_object, stacked_object};
use crate::renderer::pagination::PageItem;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::inline_flow::row_top;
use crate::renderer::typeset::{DeferredStoredFrameControl, DeferredStoredFrameKind, TypesetEngine, TypesetState};
use crate::storage::Storage;

/// 떠 있는 표와 한 문단인 개체 가운데 쪽 항목이 있어야 그려지는 것: 글 앞·글 뒤 개체, 자리차지 그림·도형과 글자처럼 도형. 글자처럼 그림·수식·양식은 줄 그리기가 그린다.
pub(super) fn shown_by_an_item(object: &Control) -> bool {
    layer_object(object) || stacked_object(object) || matches!(object, Control::Shape(shape) if shape.common().treat_as_char)
}

impl TypesetEngine {
    /// 줄 `row` 에 기대는 개체의 원점(단 위끝 기준 px): 줄의 위끝. 첫 줄이면 거기서 앞 간격을 뺀 자리다 — 그 줄이 표에 밀려 내려갔어도 그렇다(한/글 2022 시험지 `m4_gap` sb-fp: 앞 간격
    /// 1,000 · 밀린 줄 9,940 → 원점 8,940).
    pub(super) fn row_anchor(&self, plan: &InlineFlowPlan, row: usize, before: f64) -> f64 {
        row_top(plan, row, before, self.dpi) - if row == 0 { before } else { 0.0 }
    }

    /// 줄도 흐름도 막지 않는 글 앞·글 뒤 그림·도형 하나를 `anchor`(단 위끝 기준 px)에 기대어 이 단에 놓는다. 본문 제한 개체가 쪽 아래를 넘으면 다음 쪽 맨 위다(
    /// 한/글 2022 시험지 `m2_layer` low).
    pub(super) fn place_layer_object<S: Storage>(
        &self,
        st: &mut TypesetState,
        (para_index, para): (usize, &Paragraph),
        control_index: usize,
        anchor: f64,
        styles: &ResolvedStyleSet,
        storage: &S,
    ) -> Result<(), S::Error> {
        let object = &para.controls[control_index];
        let next_page = overflow_para_object_next_page_placement(object, anchor, st.object_room(styles), self.dpi).filter(|_| st.col_count == 1);
        if let Some(placement) = next_page {
            let kind = DeferredStoredFrameKind::Picture;
            st.defer_stored_frame(DeferredStoredFrameControl { kind, para_index, control_index, placement, following_body_para_index: None, side: None });
            return Ok(());
        }
        st.seat_layer_object((para_index, control_index), anchor);
        st.append_item_with_storage(PageItem::Shape { para_index, control_index }, storage)
    }

    /// 이 단에 놓인 줄의 개체 항목(`objects` = 부호와 기대는 자리). 줄을 막지 않으므로 흐름은 그대로다. 글자처럼 도형의 자리는 그리기가 줄에서 읽는다.
    pub(super) fn place_row_objects<S: Storage>(&self, st: &mut TypesetState, host: RowHost<'_>, objects: Vec<(usize, f64)>, storage: &S) -> Result<(), S::Error> {
        for (control, top) in objects {
            let object = &host.para.controls[control];
            if layer_object(object) {
                self.place_layer_object(st, (host.para_idx, host.para), control, top, host.styles, storage)?;
                continue;
            }
            // [hwpx-cowork] 2026-12-26 글자처럼 도형: 줄은 계획이 이미 놓았으므로 항목만 남긴다. 가로·세로 자리는 줄 그리기가 적고, 흐름은 그대로다.
            if host.beside_floats {
                st.seat_layer_object((host.para_idx, control), top);
            }
            st.append_item_with_storage(PageItem::Shape { para_index: host.para_idx, control_index: control }, storage)?;
        }
        Ok(())
    }
}
