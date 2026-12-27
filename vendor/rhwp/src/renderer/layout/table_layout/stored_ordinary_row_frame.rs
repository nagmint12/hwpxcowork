//! 원본 일반 행의 저장 내용 컷과 실제 물리 조각 상자를 함께 조회한다.


#[cfg(test)]
mod tests {
    use crate::renderer::layout::LayoutEngine;
    use crate::renderer::style_resolver::ResolvedStyleSet;
    use crate::model::table::Cell;
    use crate::doclang::ir::Table;
    use crate::renderer::hwpunit_to_px;
    use super::*;
    use crate::model::{
        paragraph::{LineSeg, Paragraph},
        provenance::LayoutCompatibilityProfile,
        table::TablePageBreak,
    };

    fn make_rewind_cell(row: u16, col: u16, height: u32, lines: usize, rewind_at: Option<usize>) -> Cell {
        let mut para = Paragraph::default();
        para.text = (0..lines).map(|i| format!("L{i}")).collect::<Vec<_>>().join(" ");
        let mut vpos = 0;
        for i in 0..lines {
            if rewind_at == Some(i) {
                vpos = 0;
            }
            para.line_segs.push(LineSeg {
                text_start: (i * 3) as u32,
                vertical_pos: vpos,
                line_height: 900,
                text_height: 900,
                baseline_distance: 765,
                line_spacing: 540,
                column_start: 0,
                segment_width: 10000,
                tag: 0,
            });
            vpos += 1440;
        }
        let mut cell = Cell::default();
        cell.row = row;
        cell.col = col;
        cell.row_span = 1;
        cell.col_span = 1;
        cell.width = 12000;
        cell.height = height;
        cell.apply_inner_margin = true;
        cell.padding = crate::model::Padding {
            left: 510,
            right: 510,
            top: 141,
            bottom: 141,
        };
        cell.paragraphs = vec![para];
        cell
    }

}
