//! [hwpx-cowork] 2026-12-26 저장 줄이 있는 문단의 어울림 그림·도형 — 6종 표와 나란히 설 때 줄 고리가 함께 비킨다.
//!
//! 그런 그림은 쪽 배치 목록에 끼우지 않는다: 옆 글의 자리는 저장 줄이 말하고, 옛 길은 그 줄을 그대로 쓴다. 줄 고리는 저장 줄을 지금 놓인 개체로 깎은 조각과 견주므로, 그림을 모르면
//! 바르게 비킨 저장 줄까지 버리고 단 왼끝에서 새로 지어 글이 그림을 덮었다(한/글이 저장한 시험지 `z2_beside` pictb-text: 왼쪽 그림 폭 9,000 과 오른쪽 어울림 표).
use super::super::TypesetState;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::float_placement::ObjectPlacementFrame;
use crate::renderer::layout_frame::FrameExclusion;
use crate::renderer::page_layout::LayoutRect;
use crate::renderer::page_placement_list::{control_common, PlacementCandidate};
use crate::renderer::style_resolver::ResolvedStyleSet;

/// 쪽·단과 그 단에서 줄을 막는 상자(쪽 절대 HU).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(in crate::renderer::typeset) struct SavedSide {
    page: usize,
    column: u16,
    exclusion: FrameExclusion,
}

impl TypesetState {
    /// 문단이 들어서기 앞의 위끝.
    pub(in crate::renderer::typeset) fn note_paragraph_top(&mut self, para_index: usize) {
        self.data.paragraph_top = Some((para_index, self.current_height));
    }

    /// [hwpx-cowork] 2026-12-27 저장 줄이 있는 문단의 본문 제한 그림·도형이 앞에 놓인 새 길 표와 겹쳐 그 아래로 밀리고, 밀린 자리가 이 단에 안 드는가. 그러면 개체만 다음 단으로 간다 — 옛 길은 표를 보지
    /// 않아 표 위에 겹쳐 놓고 뒤 글을 그 높이만큼 밀었다(한/글이 저장한 시험지 `v2_all` 문단 19: 쪽 끝까지 이어지는 어울림 표 옆의 폭 40,000 글상자, 뒤 글 55,280 ↔ 62,283, 18 → 19쪽).
    pub(in crate::renderer::typeset) fn a_table_pushes_it_out(&self, para_index: usize, control_index: usize, para: &Paragraph, styles: &ResolvedStyleSet) -> bool {
        let Some(own) = self.meets_a_table(para_index, control_index, para, styles) else { return false };
        let top = self.data.placement_list.push_below_earlier(&own, styles.flow_options.require_both_overlap);
        let limit = crate::renderer::px_to_hwpunit(self.inline_flow_column().y + self.available_height(), self.data.layout.dpi);
        top > own.vertical.start && top + (own.vertical.end - own.vertical.start) >= limit
    }

    /// 아직 목록에 없는 이 개체의 차지 상자가 이 단에 놓인 새 길 표와 겹치면 그 상자.
    pub(super) fn meets_a_table(&self, para_index: usize, control_index: usize, para: &Paragraph, styles: &ResolvedStyleSet) -> Option<PlacementCandidate> {
        if self.data.table_pieces.is_empty() || self.data.placement_list.get(para_index, control_index).is_some() {
            return None;
        }
        let occupied = self.occupied_here(para_index, control_index, para, styles)?;
        let own = PlacementCandidate::from_common(para_index, control_index, control_common(&para.controls[control_index])?, occupied.horizontal, occupied.vertical);
        let meets = |a: &std::ops::Range<i32>, b: &std::ops::Range<i32>| a.start < b.end && b.start < a.end;
        let mut entries = self.data.placement_list.entries().iter();
        entries.any(|e| self.data.table_pieces.contains_key(&(e.para_index, e.control_index)) && meets(&e.horizontal, &own.horizontal) && meets(&e.vertical, &own.vertical)).then_some(own)
    }

    /// 이 문단에 기댄 떠 있는 그림·도형의 차지 상자(쪽 절대 HU, 밀리기 전).
    pub(in crate::renderer::typeset) fn occupied_here(&self, para_index: usize, control_index: usize, para: &Paragraph, styles: &ResolvedStyleSet) -> Option<FrameExclusion> {
        self.in_object_frame(para_index, para, styles, |frame| match &para.controls[control_index] {
            Control::Picture(picture) => frame.picture_occupied_natural(picture, para, control_index, styles),
            Control::Shape(shape) => frame.shape_occupied(shape),
            _ => None,
        })
    }

    /// 이 문단이 시작한 자리에서 개체를 재는 틀.
    fn in_object_frame<T>(&self, para_index: usize, para: &Paragraph, styles: &ResolvedStyleSet, ask: impl FnOnce(&ObjectPlacementFrame<'_>) -> Option<T>) -> Option<T> {
        let (_, top) = self.data.paragraph_top.filter(|(own, _)| *own == para_index)?;
        let column = self.inline_flow_column();
        let style = styles.para_styles.get(usize::from(para.para_shape_id));
        let (left, right) = style.map_or((0.0, 0.0), |s| (s.margin_left, s.margin_right));
        let container = LayoutRect { x: column.x + left, width: (column.width - left - right).max(0.0), ..column };
        let (body, paper) = self.object_sheets();
        let frame = ObjectPlacementFrame {
            container: &container,
            column: &column,
            body: &body,
            paper: &paper,
            paragraph_y: column.y + top,
            alignment: style.map_or(crate::model::style::Alignment::Left, |s| s.alignment),
            dpi: self.data.layout.dpi,
            extend_vert_limit: styles.flow_options.extend_vert_limit,
        };
        ask(&frame)
    }

    /// 지금 단에서 줄을 막는 저장 문단의 어울림 개체.
    pub(in crate::renderer::typeset) fn saved_side_exclusions(&self) -> impl Iterator<Item = FrameExclusion> + '_ {
        let here = (self.data.pages.len(), self.data.current_column);
        self.data.saved_sides.iter().filter(move |side| (side.page, side.column) == here).map(|side| side.exclusion.clone())
    }
}
