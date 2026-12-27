//! 표를 소유한 문단의 진입·컨트롤 순회·후처리 조정.
//! 개별 경로의 조회/배치 담당자를 순서대로 연결하며 새 조판 규칙은 정의하지 않는다.

use super::super::{TypesetEngine, TypesetState};
use crate::model::paragraph::Paragraph;
use crate::renderer::{
    composer::ComposedParagraph, height_measurer::MeasuredTable,
    style_resolver::ResolvedStyleSet,
};

/// 표 문단의 앵커 줄이 앞 개체의 띠와 견주는 (흡수할 앞 간격, 줄 높이). 까닭은 부르는 자리의 E-next 주석.
pub(in crate::renderer::typeset) fn anchor_line_reach(para: &Paragraph, styles: &ResolvedStyleSet, dpi: f64) -> (f64, f64) {
    let absorbed_spacing_before = if super::super::para_is_empty_topbottom_table_anchor(para)
    {
        styles
            .para_styles
            .get(para.para_shape_id as usize)
            .map_or(0.0, |style| style.spacing_before.max(0.0))
    } else {
        0.0
    };
    let anchor_line_height = para
        .line_segs
        .first()
        .map_or(0.0, |line| crate::renderer::hwpunit_to_px(line.line_height.max(0), dpi));
    (absorbed_spacing_before, anchor_line_height)
}

#[derive(Clone, Copy)]
pub(in crate::renderer::typeset) struct TableParagraphInput<'a> {
    pub para_idx: usize,
    pub para: &'a Paragraph,
    pub composed: Option<&'a ComposedParagraph>,
    pub styles: &'a ResolvedStyleSet,
    pub measured_tables: &'a [MeasuredTable],
    pub paragraphs_all: &'a [Paragraph],
    pub composed_all: &'a [ComposedParagraph],
}

pub(in crate::renderer::typeset) fn place_with_storage<S: crate::storage::Storage>(
    engine: &TypesetEngine,
    st: &mut TypesetState,
    input: TableParagraphInput<'_>,
    storage: &S,
) -> Result<(), S::Error> {
    engine.place_record_paragraph(st, input, storage)
}

