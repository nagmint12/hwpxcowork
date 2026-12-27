//! 셀의 단 설정 메타데이터와 실제 줄·개체 점유를 구분한다.

use crate::model::paragraph::Paragraph;

impl super::LayoutEngine {
    // [hwpx-cowork]. 한/글 2022 각주·글상자의 빈 표 문단에서
    // 기록 1/20000HU 모두 실제 3행을 쓴다. 여백 283×2면 줄 높이 9566HU.
    pub(in crate::renderer::layout) fn sole_fresh_nested_inline_table(
        para: &Paragraph,
    ) -> Option<&crate::model::table::Table> {
        let [crate::model::control::Control::Table(table)] = para.controls.as_slice() else {
            return None;
        };
        (para.text.is_empty()
            && crate::renderer::para_has_no_stored_line_segs(para)
            && table.common.hwpx_size_rule
            && table.common.treat_as_char
            && !table.common.size_protect
            && table.caption.is_none()
            && crate::renderer::composer::table_cells_have_no_stored_lines(table)
            && table.cells.iter().all(|cell| {
                    cell.text_direction == 0 && cell.row_span == 1 && cell.col_span == 1
                    && cell.paragraphs.iter().all(|p| p.controls.is_empty())
            }))
        .then_some(table)
    }

}

