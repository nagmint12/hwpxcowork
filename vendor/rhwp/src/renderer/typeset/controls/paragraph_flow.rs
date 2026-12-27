//! 표를 소유한 문단의 진입·컨트롤 순회·후처리 조정.
//! 개별 경로의 조회/배치 담당자를 순서대로 연결하며 새 조판 규칙은 정의하지 않는다.

use crate::model::paragraph::Paragraph;
use crate::renderer::{
    composer::ComposedParagraph, height_measurer::MeasuredTable,
    style_resolver::ResolvedStyleSet,
};

#[derive(Clone, Copy)]
pub(in crate::renderer::typeset) struct TableParagraphInput<'a> {
    /// 통단 각주를 다시 채우는 표지 문단인가.
    pub note_marker: bool,
    pub para_idx: usize,
    pub para: &'a Paragraph,
    pub composed: Option<&'a ComposedParagraph>,
    pub styles: &'a ResolvedStyleSet,
    pub measured_tables: &'a [MeasuredTable],
    pub paragraphs_all: &'a [Paragraph],
    pub composed_all: &'a [ComposedParagraph],
}
