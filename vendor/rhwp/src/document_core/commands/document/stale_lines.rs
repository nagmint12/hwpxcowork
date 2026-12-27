//! [hwpx-cowork] 2026-12-27 문서를 여는 자리에서 알 수 있는 낡은 저장 줄.
//!
//! 한/글 2022 는 저장 줄의 가로 시작·폭이 지금 단에서 깎아 본 조각과 다르면 그 줄부터 버리고 새로 짓는다(허용치 없음). 줄은 옆에 선 개체에 깎여 좁아지기만 하므로
//! 단보다 넓은 줄은 늘 낡았고, 옆에 서는 개체가 없는 구역이면 폭이 다른 줄도 낡았다. 생성기는 문단마다 같은 가짜 줄(높이 1000·간격 600)을 채워 넣는데, 그것을 남기면
//! 줄 고리가 끝까지 맡지 않는 문단만 가짜 높이로 놓인다(공개 문서 `end-run-two-lines`: 13pt 빈 줄이 앞 쪽에 들어감). 여기서 모르는 줄은 조판이 줄마다 견준다.
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::shape::TextWrap;
use crate::renderer::layout_frame::ParagraphBox;
use crate::renderer::page_placement_list::control_common;
use crate::renderer::style_resolver::ResolvedStyleSet;

pub(super) struct StaleLines {
    column_width: f64,
    /// 줄 옆에 서는 개체가 있는 구역 — 좁은 줄이 낡았는지는 놓아 봐야 안다.
    lanes: bool,
}

impl StaleLines {
    /// 단이 하나뿐인 구역의 판정. 뒤에서 단을 다시 정하면 문단마다 단 폭이 달라 여기서는 모른다.
    pub(super) fn of(paragraphs: &[Paragraph], column_width: f64) -> Option<Self> {
        let controls = || paragraphs.iter().flat_map(|para| &para.controls);
        if paragraphs.iter().skip(1).any(|para| para.controls.iter().any(|control| matches!(control, Control::ColumnDef(_)))) {
            return None;
        }
        let beside = |control: &Control| {
            control_common(control).is_some_and(|common| !common.treat_as_char && matches!(common.text_wrap, TextWrap::Square | TextWrap::Tight | TextWrap::Through))
        };
        Some(Self { column_width, lanes: controls().any(beside) })
    }

    /// 첫 줄부터 버릴 문단인가. 폭을 가진 개체가 든 줄은 조판이 새로 짓는다.
    pub(super) fn holds(&self, para: &Paragraph, styles: &ResolvedStyleSet, dpi: f64) -> bool {
        let Some(line) = para.line_segs.first().filter(|line| !line.is_built() && line.line_height > 0) else { return false };
        if !para.controls.iter().all(crate::renderer::inline_flow::takes_no_width) {
            return false;
        }
        let frame = ParagraphBox::body_for_style(self.column_width, styles.para_styles.get(usize::from(para.para_shape_id)), dpi);
        frame.is_usable() && (line.segment_width > frame.width_hwp() || !self.lanes && line.segment_width != frame.width_hwp())
    }
}
