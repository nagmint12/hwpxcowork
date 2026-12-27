//! [hwpx-cowork] 2026-12-27 깨진 표와 깨진 글자 자리를 문서에 들이는 자리에서 한 번 바르게 고친다 — 뒤의 조판·그리기·편집·저장은 칸이 격자를 빈틈없이
//! 한 번씩 덮는 표와, 글자마다 자리가 하나씩 늘어나는 문단만 본다.
//!
//! 한/글 2022 에 깨진 표 열셋을 열어 보았다. 네 가지만 열린다: 빠진 칸은 왼쪽 칸이 그 자리까지 차지하고, 겹친 칸과 같은 자리의 칸은
//! 뒤 칸의 글이 사라지고, 스무 겹 안쪽 표는 그대로 그린다. 문단 없는 칸은 한/글이 죽고, 격자 밖으로 넘친 칸은 멈추고, 행·열 수가 칸과 안 맞으면 열기를 거부한다. 그래서 빠진 칸만 한/글을
//! 따르고, 나머지는 글을 하나도 버리지 않는 쪽으로 고친다. 견본 문서 2,422개의 본문 표 16,334개에는 깨진 표가 없다.
use crate::model::control::Control;
use crate::model::document::Section;
use crate::model::identity::walk::{walk, Node};
use crate::model::paragraph::Paragraph;
use crate::model::table::{Cell, Table};
use crate::renderer::composer::build_line::list_fill_supported;
use crate::renderer::list_layout::{most_slots, sound_grid};
use std::collections::BTreeSet;

/// 파일·붙여넣기에서 온 구역을 문서에 들이기 전에 부른다.
pub(crate) fn settle(sections: &mut [Section]) -> Result<(), crate::error::HwpError> {
    let mut mend = |node: &mut Node<'_>| {
        match node {
            Node::Control(Control::Table(table)) => settle_table(table),
            // 자리가 글자 수와 다르거나 늘어나지 않으면 버린다 — 줄 짓기가 글자 폭으로 센다.
            Node::Paragraph(para) if !list_fill_supported(para) => para.char_offsets.clear(),
            _ => {}
        }
        Ok(())
    };
    for section in sections {
        walk(&mut section.paragraphs, &mut mend)?;
        for master in &mut section.section_def.master_pages {
            walk(&mut master.paragraphs, &mut mend)?;
        }
    }
    Ok(())
}

pub(crate) fn settle_table(table: &mut Table) {
    for cell in table.cells.iter_mut().filter(|cell| cell.paragraphs.is_empty()) {
        cell.paragraphs.push(Paragraph::new_empty());
    }
    if !sound_grid(table) {
        mend(table);
    }
}

fn mend(table: &mut Table) {
    table.cell_spacing = table.cell_spacing.max(0);
    if table.cells.is_empty() {
        table.cells.push(Cell::new_empty(0, 0, table.common.width, table.common.height, table.border_fill_id));
    }
    let mut cells = std::mem::take(&mut table.cells);
    cells.sort_by_key(|cell| (cell.row, cell.col));
    // 어느 칸도 시작하거나 끝나지 않는 행·열은 자리만 늘린다(칸 하나가 3,000 × 3,000 을 덮는 파일).
    let edges = |at: fn(&Cell) -> (u16, u16)| -> BTreeSet<u32> {
        cells.iter().map(at).flat_map(|(from, span)| [u32::from(from), u32::from(from) + u32::from(span.max(1))]).collect()
    };
    let (rows, cols) = (edges(|cell| (cell.row, cell.row_span)), edges(|cell| (cell.col, cell.col_span)));
    let rank = |edges: &BTreeSet<u32>, at: u32| edges.range(..at).count();
    let (mut height, mut width) = (rows.len() - 1, cols.len() - 1);
    // 그래도 자리만 많은 격자는 칸마다 한 행으로 편다.
    let spread = height.saturating_mul(width) > most_slots(cells.len()) || height + cells.len() > usize::from(u16::MAX);
    if spread {
        (height, width) = (0, 1);
    }
    let mut owner = vec![None::<usize>; height * width];
    let mut late = Vec::new();
    for (index, cell) in cells.iter_mut().enumerate() {
        let (row, col) = (rank(&rows, u32::from(cell.row)), rank(&cols, u32::from(cell.col)));
        let (down, across) = (
            rank(&rows, u32::from(cell.row) + u32::from(cell.row_span.max(1))) - row,
            rank(&cols, u32::from(cell.col) + u32::from(cell.col_span.max(1))) - col,
        );
        // 앞 칸이 이미 차지한 자리면 그 행의 오른쪽 빈자리로, 없으면 맨 아래 새 행으로.
        let free = if spread { None } else { (col..width).find(|at| owner[row * width + at].is_none()) };
        let Some(col) = free else {
            late.push(index);
            continue;
        };
        let across = (col..(col + across).min(width)).take_while(|at| owner[row * width + at].is_none()).count();
        let down = (row..(row + down).min(height)).take_while(|own| (col..col + across).all(|at| owner[own * width + at].is_none())).count();
        for own in row..row + down {
            owner[own * width + col..own * width + col + across].fill(Some(index));
        }
        (cell.row, cell.col, cell.row_span, cell.col_span) = (row as u16, col as u16, down as u16, across as u16);
    }
    for index in late {
        let cell = &mut cells[index];
        (cell.row, cell.col, cell.row_span, cell.col_span) = (height as u16, 0, 1, width as u16);
        owner.extend(std::iter::repeat_n(Some(index), width));
        height += 1;
    }
    fill_gaps(&mut cells, &mut owner, width, table.border_fill_id);
    cells.sort_by_key(|cell| (cell.row, cell.col));
    (table.row_count, table.col_count) = (height as u16, width as u16);
    table.cells = cells;
    table.zones.retain(|zone| usize::from(zone.end_row) < height && usize::from(zone.end_col) < width);
    table.rebuild_row_sizes();
    table.rebuild_grid();
}

/// 칸이 없는 자리: 왼쪽 칸이 차지한다(한/글 2022). 왼쪽 칸이 없거나 그 칸이 여러 행인데 모두 비지 않았으면 빈 칸을 둔다.
fn fill_gaps(cells: &mut Vec<Cell>, owner: &mut [Option<usize>], width: usize, border: u16) {
    let column = |cells: &[Cell], col: usize| cells.iter().filter(|cell| cell.col_span == 1 && usize::from(cell.col) == col).map(|cell| cell.width).max().unwrap_or(0);
    let mut at = 0;
    while at < owner.len() {
        if owner[at].is_some() {
            at += 1;
            continue;
        }
        let (row, col) = (at / width, at % width);
        let run = (col..width).take_while(|col| owner[row * width + col].is_none()).count();
        let added: u32 = (col..col + run).map(|col| column(cells, col)).sum();
        let left = col.checked_sub(1).and_then(|left| owner[row * width + left]).filter(|&left| {
            let cell = &cells[left];
            let (top, bottom) = (usize::from(cell.row), usize::from(cell.row) + usize::from(cell.row_span));
            top == row && (top..bottom).all(|own| (col..col + run).all(|col| owner[own * width + col].is_none()))
        });
        let index = match left {
            Some(left) => {
                cells[left].col_span += run as u16;
                cells[left].width = cells[left].width.saturating_add(added);
                left
            }
            None => {
                let height = cells.iter().filter(|cell| usize::from(cell.row) == row && cell.row_span == 1).map(|cell| cell.height).max().unwrap_or(0);
                cells.push(Cell { col_span: run as u16, ..Cell::new_empty(col as u16, row as u16, added, height, border) });
                cells.len() - 1
            }
        };
        let down = usize::from(cells[index].row_span);
        for own in row..row + down {
            owner[own * width + col..own * width + col + run].fill(Some(index));
        }
        at += run;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cell(row: u16, col: u16, down: u16, across: u16, text: &str) -> Cell {
        let mut own = Cell { row_span: down, col_span: across, ..Cell::new_empty(col, row, 1_000, 500, 1) };
        own.paragraphs[0].text = text.into();
        own
    }
    fn mended(rows: u16, cols: u16, cells: Vec<Cell>) -> Vec<(u16, u16, u16, u16, String)> {
        let mut table = Table { row_count: rows, col_count: cols, cells, ..Default::default() };
        settle_table(&mut table);
        assert!(sound_grid(&table), "{:?}", (table.row_count, table.col_count));
        table.cells.iter().map(|c| (c.row, c.col, c.row_span, c.col_span, c.paragraphs[0].text.clone())).collect()
    }
    fn at(row: u16, col: u16, down: u16, across: u16, text: &str) -> (u16, u16, u16, u16, String) {
        (row, col, down, across, text.into())
    }

    /// 한/글 2022: 빠진 칸의 자리는 왼쪽 칸의 것이다.
    #[test]
    fn a_missing_cell_belongs_to_the_one_on_its_left() {
        let own = mended(3, 2, vec![cell(0, 0, 1, 1, "가"), cell(0, 1, 1, 1, "나"), cell(1, 0, 1, 1, "다"), cell(2, 0, 1, 1, "마"), cell(2, 1, 1, 1, "바")]);
        assert_eq!(own, [at(0, 0, 1, 1, "가"), at(0, 1, 1, 1, "나"), at(1, 0, 1, 2, "다"), at(2, 0, 1, 1, "마"), at(2, 1, 1, 1, "바")]);
        let first = mended(2, 2, vec![cell(0, 0, 1, 1, "가"), cell(0, 1, 1, 1, "나"), cell(1, 1, 1, 1, "라")]);
        assert_eq!(first[2], at(1, 0, 1, 1, ""));
    }

    /// 글은 하나도 버리지 않는다.
    #[test]
    fn overlapping_and_outlying_cells_keep_their_text() {
        let texts = |own: Vec<(u16, u16, u16, u16, String)>| {
            let mut texts: Vec<String> = own.into_iter().map(|c| c.4).filter(|text| !text.is_empty()).collect();
            texts.sort();
            texts.concat()
        };
        let four = |a: Cell| vec![a, cell(0, 1, 1, 1, "나"), cell(1, 0, 1, 1, "다"), cell(1, 1, 1, 1, "라")];
        assert_eq!(texts(mended(2, 2, four(cell(0, 0, 2, 1, "가")))), "가나다라");
        assert_eq!(texts(mended(2, 2, four(cell(0, 0, 9, 9, "가")))), "가나다라");
        assert_eq!(texts(mended(2, 2, four(cell(1, 1, 1, 1, "가")))), "가나다라");
        assert_eq!(texts(mended(1, 1, four(cell(0, 0, 0, 0, "가")))), "가나다라");
        assert_eq!(texts(mended(7, 9, four(cell(0, 0, 1, 1, "가")))), "가나다라");
        assert_eq!(texts(mended(3_000, 3_000, vec![cell(0, 0, 3_000, 3_000, "가")])), "가");
        assert_eq!(texts(mended(0, 0, Vec::new())), "");
    }

    #[test]
    fn a_sound_table_is_left_alone() {
        let own = vec![cell(0, 0, 2, 1, "가"), cell(0, 1, 1, 1, "나"), cell(1, 1, 1, 1, "라")];
        assert_eq!(mended(2, 2, own), [at(0, 0, 2, 1, "가"), at(0, 1, 1, 1, "나"), at(1, 1, 1, 1, "라")]);
    }
}
