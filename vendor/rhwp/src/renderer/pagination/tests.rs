use super::*;
use crate::model::page::{ColumnDef, PageDef};
use crate::model::paragraph::{LineSeg, Paragraph};

fn a4_page_def() -> PageDef {
    PageDef {
        width: 59528,
        height: 84188,
        margin_left: 8504,
        margin_right: 8504,
        margin_top: 5669,
        margin_bottom: 4252,
        margin_header: 4252,
        margin_footer: 4252,
        margin_gutter: 0,
        ..Default::default()
    }
}

fn make_paragraph_with_height(line_height: i32) -> Paragraph {
    Paragraph {
        line_segs: vec![LineSeg {
            line_height,
            ..Default::default()
        }],
        ..Default::default()
    }
}

/// 여러 줄로 구성된 문단 생성 (줄 수, 줄당 높이 HWPUNIT)
fn make_multiline_paragraph(line_count: usize, line_height: i32) -> Paragraph {
    let line_segs: Vec<LineSeg> = (0..line_count)
        .map(|_| LineSeg {
            line_height,
            ..Default::default()
        })
        .collect();
    Paragraph {
        line_segs,
        ..Default::default()
    }
}

/// 셀 내용이 포함된 CellBreak 표 생성 헬퍼
fn make_cellbreak_table(
    row_count: u16,
    col_count: u16,
    cell_height: u32,
) -> crate::model::table::Table {
    use crate::model::paragraph::LineSeg;
    use crate::model::table::{Cell, Table, TablePageBreak};

    let mut cells = Vec::new();
    for r in 0..row_count {
        for c in 0..col_count {
            // 각 셀에 여러 줄의 문단을 넣어 높이를 키움
            let line_count = (cell_height / 1000) as usize;
            let line_segs: Vec<LineSeg> = (0..line_count.max(1))
                .map(|_| LineSeg {
                    line_height: 1000,
                    ..Default::default()
                })
                .collect();
            let para = Paragraph {
                line_segs,
                ..Default::default()
            };
            cells.push(Cell {
                row: r,
                col: c,
                row_span: 1,
                col_span: 1,
                height: cell_height,
                width: 5000,
                paragraphs: vec![para],
                ..Default::default()
            });
        }
    }
    Table {
        row_count,
        col_count,
        cells,
        page_break: TablePageBreak::CellBreak,
        ..Default::default()
    }
}

// ─── 타스크 198: 표 페이지 경계 분할 검증 테스트 ───

use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::composer::ComposedParagraph;
