//! 첫 분할 조각이 소유한 선언 행 상자와 그 상자 안의 정렬 계약.



#[cfg(test)]
mod tests {
    use crate::renderer::layout::table_layout::TablePageBreak;
    use crate::doclang::ir::Table;
    use crate::renderer::hwpunit_to_px;
    use crate::renderer::layout::LayoutEngine;
    use crate::renderer::style_resolver::ResolvedStyleSet;
    use super::*;
    use crate::model::{
        paragraph::{LineSeg, Paragraph},
        provenance::LayoutCompatibilityProfile,
        table::Cell,
    };

    fn make_stored_cell(row: u16, col: u16, height: u32, lines: usize) -> Cell {
        let mut para = Paragraph::default();
        para.text = (0..lines).map(|i| format!("L{i}")).collect::<Vec<_>>().join(" ");
        for i in 0..lines {
            para.line_segs.push(LineSeg {
                text_start: (i * 3) as u32,
                vertical_pos: (i as i32) * 1440,
                line_height: 900,
                text_height: 900,
                baseline_distance: 765,
                line_spacing: 540,
                column_start: 0,
                segment_width: 10000,
                tag: 0,
            });
        }
        let mut cell = Cell::default();
        cell.row = row;
        cell.col = col;
        cell.row_span = 1;
        cell.col_span = 1;
        cell.width = 12000;
        cell.height = height;
        cell.paragraphs = vec![para];
        cell
    }

}
