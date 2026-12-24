//! 칸 변 — 조각 안의 행(되풀이하는 제목 띠의 행 + 이 조각의 행)으로 격자를 세워 옛 그리기의 선 함수로 긋는다.
//!
//! 나뉜 변의 규칙(한/글 2022 실측 `n1-header-split-edge`·`n1-spacing`): 이어받은 칸의 윗변과 이어지는 칸의 아랫변은
//! 칸의 보통 변이다. 표 테두리의 '분리선'이 켜졌으면 대신 표 테두리의 **대각선** 선으로 긋는다(선 종류가 없으면 안 그린다). 되풀이한 제목 띠 바로
//! 아래 행의 윗변은 칸 간격이 0 일 때만 긋지 않는다.
use super::super::border_rendering::{
    apply_cellzone_border_fill, apply_table_outer_border_fill, border_line_type_from_code, collect_cell_borders,
    create_border_line_nodes, mark_cell_span_interior_covered, render_edge_borders, render_transparent_borders,
    BorderEdge,
};
use super::super::table_layout::render_spaced_table_outer_frame;
use super::super::*;
use super::{border_style, PieceHost};
use crate::model::table::{Cell, Table, TableZone};
use crate::renderer::list_layout::{Hu, Slot, TablePieceRecord, CONTINUES, NO_CELL, RESUMED};
use std::collections::HashMap;
use std::ops::Range;

const TOP: usize = 2;
const BOTTOM: usize = 3;

/// 셀 영역. 끝 주소의 칸이 병합됐으면 그 끝까지가 영역이다.
pub(super) struct Zone {
    pub border_fill_id: u16,
    /// 원본 행·열.
    pub rows: Range<u16>,
    pub cols: Range<u16>,
    /// 이 조각 안의 행.
    at: Range<usize>,
}
impl Zone {
    pub(super) fn touches(&self, cell: &Cell) -> bool {
        cell.row < self.rows.end
            && self.rows.start < cell.row + cell.row_span
            && cell.col < self.cols.end
            && self.cols.start < cell.col + cell.col_span
    }
}

/// 이 조각에 놓인 칸 하나 — 칸 조각과, 그 칸이 차지하는 조각 안의 행.
pub(super) struct Placed {
    pub slot: Slot,
    pub rows: Range<usize>,
}

/// 조각 안의 행 격자.
pub(super) struct Grid {
    /// 앞에 놓인 제목 띠의 행 수(되풀이하지 않는 조각은 0).
    pub header_rows: usize,
    /// (원본 행, 위끝).
    rows: Vec<(u16, Hu)>,
    pub cells: Vec<Placed>,
    pub zones: Vec<Zone>,
    cols: Vec<Hu>,
    height: Hu,
    spacing: Hu,
}

impl Grid {
    pub(super) fn new(table: &Table, record: &TablePieceRecord) -> Self {
        let header = record.header.as_deref();
        let mut grid = Grid {
            header_rows: header.map_or(0, |h| h.piece.rows.len()),
            rows: Vec::new(),
            cells: Vec::new(),
            zones: Vec::new(),
            cols: record.col_edges.clone(),
            height: record.piece.h,
            spacing: Hu::from(table.cell_spacing),
        };
        for part in header.into_iter().chain([record]) {
            let (first_row, first_cell) = (grid.rows.len(), grid.cells.len());
            grid.rows.extend(part.piece.rows.iter().map(|row| (row.row, row.y)));
            let cols = usize::from(part.piece.cols).max(1);
            let mut at: HashMap<u32, usize> = HashMap::new();
            for (index, slot) in part.piece.slots.iter().enumerate().filter(|(_, s)| s.cell != NO_CELL) {
                let row = first_row + index / cols;
                if slot.owned() {
                    at.insert(slot.cell, grid.cells.len() - first_cell);
                    grid.cells.push(Placed { slot: *slot, rows: row..row + 1 });
                } else if let Some(cell) = at.get(&slot.cell) {
                    // 그림자 — 주인 칸이 이 행까지 내려와 있다.
                    grid.cells[first_cell + cell].rows.end = row + 1;
                }
            }
        }
        grid.zones = table.zones.iter().filter_map(|zone| grid.zone(table, zone)).collect();
        grid
    }

    fn zone(&self, table: &Table, zone: &TableZone) -> Option<Zone> {
        // 끝 주소는 격자 자리가 아니라 칸 주소다(#6619).
        let last = table.cells.iter().find(|c| (c.row, c.col) == (zone.end_row, zone.end_col));
        let (row_span, col_span) = last.map_or((1, 1), |c| (c.row_span.max(1), c.col_span.max(1)));
        let rows = zone.start_row..zone.end_row.saturating_add(row_span).min(table.row_count);
        let cols = zone.start_col..zone.end_col.saturating_add(col_span).min(table.col_count);
        let first = self.rows.iter().position(|(row, _)| rows.contains(row))?;
        let last = self.rows.iter().rposition(|(row, _)| rows.contains(row))?;
        (zone.border_fill_id != 0 && !cols.is_empty()).then_some(Zone {
            border_fill_id: zone.border_fill_id,
            rows,
            cols,
            at: first..last + 1,
        })
    }

    /// 조각 안 행의 아래끝: 다음 행의 위끝 − 칸 간격, 마지막 행은 거기서 끝나는 칸들의 아래끝. 칸 조각의 `y + h` 를 행마다 모으면 세로 병합한 칸이
    /// 제 끝 행의 값을 첫 행에 준다.
    fn row_bottom(&self, row: usize) -> Hu {
        match self.rows.get(row + 1) {
            Some((_, next)) => next - self.spacing,
            None => {
                let ends = self.cells.iter().filter(|cell| cell.rows.end == self.rows.len());
                ends.map(|cell| cell.slot.y + cell.slot.h).max().unwrap_or(self.height)
            }
        }
    }

    /// 영역이 이 조각에서 차지하는 상자 `[왼, 위, 오른, 아래]`(표 조각 왼쪽 위 기준).
    pub(super) fn zone_box(&self, zone: &Zone) -> [Hu; 4] {
        let col = |index: u16| self.cols.get(usize::from(index)).copied().unwrap_or(0);
        [
            col(zone.cols.start),
            self.rows[zone.at.start].1,
            col(zone.cols.end) - self.spacing,
            self.row_bottom(zone.at.end - 1),
        ]
    }

    /// 제목 띠 바로 아래 행인가.
    fn under_header(&self, row: usize) -> bool {
        self.header_rows > 0 && row == self.header_rows
    }
}

/// 한 변에 그을 것.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Edge {
    /// 칸(또는 셀 영역)의 보통 변.
    Own,
    /// 표 테두리의 대각선 선.
    Split,
    /// 이 칸은 긋지 않는다(이웃 칸의 변은 그대로 그어진다).
    Open,
}

/// 칸 조각의 윗변과 아랫변. `under_header` = 제목 띠 바로 아래 행에서 시작하는가.
pub(super) fn split_edges(flags: u16, separate_line: bool, under_header: bool, spacing: Hu) -> (Edge, Edge) {
    let split = |flag: u16| if separate_line && flags & flag != 0 { Edge::Split } else { Edge::Own };
    let top = if under_header && spacing == 0 { Edge::Open } else { split(RESUMED) };
    (top, split(CONTINUES))
}

type Edges = Vec<Vec<Option<BorderEdge>>>;
/// 간격이 0 인 표의 변 격자. `h[행 경계][열]`, `v[열 경계][행]`.
pub(super) struct EdgeGrid {
    pub h: Edges,
    pub v: Edges,
    h_covered: Vec<Vec<bool>>,
    v_covered: Vec<Vec<bool>>,
}

fn none() -> BorderLine {
    BorderLine { line_type: BorderLineType::None, ..Default::default() }
}
/// 분리선 = 표 테두리의 대각선 선. 꺼졌으면 `None`.
fn separate_line(table: &Table, styles: &ResolvedStyleSet) -> Option<BorderLine> {
    let style = border_style(styles, table.border_fill_id).filter(|s| s.break_cell_separate_line)?;
    let diagonal = &style.diagonal;
    Some(BorderLine {
        line_type: border_line_type_from_code(diagonal.diagonal_type),
        width: diagonal.width,
        color: diagonal.color,
    })
}

/// 간격이 0 인 표의 변. 칸 변을 모으고, 셀 영역이 바깥 변을 덮고, 나뉜 변을 놓고, 칸이 덮지 않는 바깥 변을 표 테두리로 메운다.
pub(super) fn edge_grid(table: &Table, grid: &Grid, styles: &ResolvedStyleSet) -> EdgeGrid {
    let (rows, cols) = (grid.rows.len(), usize::from(table.col_count));
    let mut edges = EdgeGrid {
        h: vec![vec![None; cols]; rows + 1],
        v: vec![vec![None; rows]; cols + 1],
        h_covered: vec![vec![false; cols]; rows + 1],
        v_covered: vec![vec![false; rows]; cols + 1],
    };
    let separate = separate_line(table, styles);
    let mut local = Vec::with_capacity(grid.cells.len());
    let mut split = Vec::new();
    for placed in &grid.cells {
        let cell = &table.cells[placed.slot.cell as usize];
        let (col, span) = (usize::from(cell.col), usize::from(cell.col_span));
        let (row, height) = (placed.rows.start, placed.rows.len());
        mark_cell_span_interior_covered(&mut edges.h_covered, &mut edges.v_covered, col, row, span, height);
        // 칸이 덮는 자리만 남긴 사본 — 바깥 변 메우기가 조각 안의 행으로 읽는다.
        local.push(Cell {
            row: row as u16,
            col: cell.col,
            row_span: height as u16,
            col_span: cell.col_span,
            ..Default::default()
        });
        let (top, bottom) =
            split_edges(placed.slot.flags, separate.is_some(), grid.under_header(row), grid.spacing);
        for (edge, boundary) in [(top, row), (bottom, placed.rows.end)] {
            if edge == Edge::Split {
                split.push((boundary, col..(col + span).min(cols)));
            }
        }
        if let Some(style) = border_style(styles, cell.border_fill_id) {
            let mut borders = style.borders;
            for (edge, side) in [(top, TOP), (bottom, BOTTOM)] {
                if edge != Edge::Own {
                    borders[side] = none();
                }
            }
            collect_cell_borders(&mut edges.h, &mut edges.v, col, row, span, height, &borders);
        }
    }
    for zone in &grid.zones {
        let Some(style) = border_style(styles, zone.border_fill_id) else { continue };
        let mut borders = style.borders;
        // 영역의 위·아래 변은 영역이 실제로 시작하고 끝나는 행에만 있다. 나뉜 자리의 변은 칸의 것이다.
        if grid.rows[zone.at.start].0 != zone.rows.start || grid.under_header(zone.at.start) {
            borders[TOP] = none();
        }
        if grid.rows[zone.at.end - 1].0 + 1 != zone.rows.end {
            borders[BOTTOM] = none();
        }
        let address = TableZone {
            start_col: zone.cols.start,
            start_row: zone.at.start as u16,
            end_col: zone.cols.end - 1,
            end_row: zone.at.end as u16 - 1,
            border_fill_id: zone.border_fill_id,
        };
        apply_cellzone_border_fill(&mut edges.h, &mut edges.v, &borders, &address, &[]);
    }
    if let Some(line) = separate {
        let line = Some(line).filter(|l| l.line_type != BorderLineType::None).map(BorderEdge::from);
        for (boundary, columns) in split {
            edges.h[boundary][columns].fill(line);
        }
    }
    if let Some(style) = border_style(styles, table.border_fill_id) {
        apply_table_outer_border_fill(&mut edges.h, &mut edges.v, &style.borders, &local);
    }
    edges
}

/// 간격이 있는 표에서 칸 하나의 네 변. 이웃 칸과 변을 나누지 않으므로 칸마다 따로 긋는다. 셀 영역의 바깥 변에 닿은 변은 영역의 것이다.
pub(super) fn spaced_cell_borders(
    table: &Table,
    grid: &Grid,
    placed: &Placed,
    styles: &ResolvedStyleSet,
) -> [BorderLine; 4] {
    let cell = &table.cells[placed.slot.cell as usize];
    let mut borders = border_style(styles, cell.border_fill_id).map_or([none(); 4], |style| style.borders);
    let (row_end, col_end) = (cell.row + cell.row_span, cell.col + cell.col_span);
    for zone in &grid.zones {
        let Some(style) = border_style(styles, zone.border_fill_id) else { continue };
        let inside = zone.rows.start <= cell.row
            && row_end <= zone.rows.end
            && zone.cols.start <= cell.col
            && col_end <= zone.cols.end;
        let sides = [
            cell.col == zone.cols.start,
            col_end == zone.cols.end,
            cell.row == zone.rows.start,
            row_end == zone.rows.end,
        ];
        for (side, _) in sides.iter().enumerate().filter(|(_, on)| inside && **on) {
            if style.borders[side].line_type != BorderLineType::None {
                borders[side] = style.borders[side];
            }
        }
    }
    let separate = separate_line(table, styles);
    let (top, bottom) = split_edges(
        placed.slot.flags,
        separate.is_some(),
        grid.under_header(placed.rows.start),
        grid.spacing,
    );
    for (edge, side) in [(top, TOP), (bottom, BOTTOM)] {
        match edge {
            Edge::Own => {}
            Edge::Split => borders[side] = separate.unwrap_or_else(none),
            Edge::Open => borders[side] = none(),
        }
    }
    borders
}

impl LayoutEngine {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_edges(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        table: &Table,
        grid: &Grid,
        origin: (f64, f64),
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let guides = self.show_transparent_borders.get();
        if grid.spacing != 0 {
            for placed in &grid.cells {
                let borders = spaced_cell_borders(table, grid, placed, styles);
                let slot = &placed.slot;
                let (left, top) = (origin.0 + px(slot.x), origin.1 + px(slot.y));
                let (width, height) = (px(slot.w), px(slot.h));
                let (right, bottom) = (left + width, top + height);
                for (border, (x1, y1, x2, y2)) in borders.iter().zip([
                    (left, top, left, bottom),
                    (right, top, right, bottom),
                    (left, top, right, top),
                    (left, bottom, right, bottom),
                ]) {
                    node.children.extend(create_border_line_nodes(tree, border, x1, y1, x2, y2));
                }
                if guides {
                    let edge = |side: usize| {
                        Some(borders[side]).filter(|b| b.line_type != BorderLineType::None).map(BorderEdge::from)
                    };
                    node.children.extend(render_transparent_borders(
                        tree,
                        &[vec![edge(TOP)], vec![edge(BOTTOM)]],
                        &[vec![edge(0)], vec![edge(1)]],
                        &[],
                        &[],
                        &[vec![0.0, width]],
                        &[0.0, height],
                        left,
                        top,
                    ));
                }
            }
            let frame = node.bbox;
            node.children.extend(render_spaced_table_outer_frame(tree, table, styles, frame, false));
            return;
        }
        let edges = edge_grid(table, grid, styles);
        let cols: Vec<f64> = grid.cols.iter().map(|x| px(*x)).collect();
        let cols = vec![cols; grid.rows.len()];
        let mut rows: Vec<f64> = grid.rows.iter().map(|(_, y)| px(*y)).collect();
        rows.push(px(grid.height));
        let clip = host.body_top.filter(|top| (origin.1 - top).abs() <= 0.5);
        node.children.extend(render_edge_borders(
            tree, &edges.h, &edges.v, &cols, &rows, origin.0, origin.1, clip,
        ));
        if guides {
            node.children.extend(render_transparent_borders(
                tree,
                &edges.h,
                &edges.v,
                &edges.h_covered,
                &edges.v_covered,
                &cols,
                &rows,
                origin.0,
                origin.1,
            ));
        }
    }
}
