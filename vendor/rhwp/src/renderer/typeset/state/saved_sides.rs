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
