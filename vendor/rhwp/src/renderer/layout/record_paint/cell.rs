//! 칸 조각 하나 — 상자·배경·내용·대각선과 셀 영역의 배경·대각선.
use super::super::table_layout::border_style_has_diagonal;
use super::super::table_layout::cell_piece_shift::piece_shift_hu;
use super::super::*;
use super::borders::Grid;
use super::{border_style, note_split_fill, PieceHost};
use crate::model::style::CenterLine;
use crate::model::table::{Cell, Table};
use crate::renderer::layout::border_rendering::render_cell_diagonal;
use crate::renderer::list_layout::{cell_padding, Hu, ListPiece, Slot, TablePieceRecord, CONTINUES, EMPTY, RESUMED};
use crate::renderer::style_resolver::ResolvedBorderStyle;

/// 셀 영역이 그린 것 — 대각선 마디와, 그 대각선이 대신하는 시작 칸 자리.
#[derive(Default)]
pub(super) struct ZonePaint {
    pub diagonals: Vec<RenderNode>,
    origins: Vec<(u16, u16)>,
}

/// 칸 안쪽 위끝에서 내용 위끝까지의 거리(칸 상자 기준, HU). 통째 칸과 나뉜 칸이 같은 규칙이고, 조각마다 그 조각의 내용으로 정한다.
pub(super) fn content_top(cell: &Cell, table: &Table, slot: &Slot, used: Hu) -> Hu {
    let pad = cell_padding(cell, table);
    let (top, bottom) = (Hu::from(pad.top), Hu::from(pad.bottom));
    top + piece_shift_hu(cell.vertical_align, slot.h - top - bottom, used)
}

/// 칸·캡션을 그리는 동안 비워 두는 엔진 상태. 앞 칸·본문 문단의 값이 칸 글줄에 새지 않게 하고, 끝나면 되돌린다.
pub(super) struct RecordCellScope<'a> {
    engine: &'a LayoutEngine,
    square_float: bool,
    float_frame: Option<crate::renderer::float_placement::NestedFloatFrame>,
    rowbreak_table: Option<usize>,
    collect_borders: bool,
    border_box: Option<(f64, f64)>,
    keep_top_spacing: bool,
    reapply_snap: bool,
    confirmed_spacing: Option<(usize, f64)>,
    content_bottom: f64,
    flow_line_bottom: f64,
    ranges: Vec<BorderRange>,
}
type BorderRange = (
    u16, f64, f64, f64, f64, f64, f64, bool, bool, usize, Vec<fill_background::ParagraphFillBand>,
);
impl<'a> RecordCellScope<'a> {
    pub(super) fn enter(engine: &'a LayoutEngine) -> Self {
        Self {
            engine,
            square_float: engine.cell_has_square_float.replace(false),
            float_frame: engine.nested_float_frame.replace(None),
            rowbreak_table: engine.fixed_cell_rowbreak_table.replace(None),
            // 문단 테두리는 이 칸 안에서만 잇는다.
            collect_borders: engine.collect_cell_para_borders.replace(true),
            border_box: engine.border_box_override.replace(None),
            keep_top_spacing: engine.keep_continuation_column_top_spacing_before.replace(false),
            reapply_snap: engine.reapply_snap_anchored_spacing_before.replace(false),
            confirmed_spacing: engine.confirmed_paragraph_spacing.replace(None),
            content_bottom: engine.last_item_content_bottom.get(),
            flow_line_bottom: engine.last_item_flow_line_bottom.get(),
            ranges: std::mem::take(&mut *engine.para_border_ranges.borrow_mut()),
        }
    }
}
impl Drop for RecordCellScope<'_> {
    fn drop(&mut self) {
        let e = self.engine;
        e.cell_has_square_float.set(self.square_float);
        e.nested_float_frame.set(self.float_frame);
        e.fixed_cell_rowbreak_table.set(self.rowbreak_table);
        e.collect_cell_para_borders.set(self.collect_borders);
        e.border_box_override.set(self.border_box);
        e.keep_continuation_column_top_spacing_before.set(self.keep_top_spacing);
        e.reapply_snap_anchored_spacing_before.set(self.reapply_snap);
        e.confirmed_paragraph_spacing.set(self.confirmed_spacing);
        e.last_item_content_bottom.set(self.content_bottom);
        e.last_item_flow_line_bottom.set(self.flow_line_bottom);
        *e.para_border_ranges.borrow_mut() = std::mem::take(&mut self.ranges);
    }
}

impl LayoutEngine {
    /// 표 조각 기록 한 겹(이 조각의 행들, 또는 되풀이하는 제목 띠)의 칸들. 그림자와 빈 자리는 건너뛴다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_cells(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        table: &Table,
        record: &TablePieceRecord,
        origin: (f64, f64),
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
        zones: &ZonePaint,
    ) {
        // `contents` 는 칸 자리의 차례대로다.
        let mut contents = record.contents.iter().peekable();
        for (index, slot) in record.piece.slots.iter().enumerate() {
            while contents.next_if(|c| (c.slot as usize) < index).is_some() {}
            let list = contents.next_if(|c| c.slot as usize == index).map(|c| &*c.list);
            let Some(cell) = table.cells.get(slot.cell as usize).filter(|_| slot.owned()) else {
                continue;
            };
            let painted = self.paint_cell(tree, table, cell, slot, list, origin, styles, host);
            let bounds = painted.bbox;
            node.children.push(painted);
            // 대각선은 내용 위에 놓는다(지금 그리기와 같은 차례 — 한/글은 내용보다 먼저 그린다). 나뉜 칸은 조각 상자마다 그린다.
            let Some(style) = border_style(styles, cell.border_fill_id) else { continue };
            if !zones.replaces_diagonal(cell) || center_line_only(style) {
                node.children.extend(render_cell_diagonal(
                    tree, style, bounds.x, bounds.y, bounds.width, bounds.height,
                ));
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn paint_cell(
        &self,
        tree: &mut PageLayoutContext,
        table: &Table,
        cell: &Cell,
        slot: &Slot,
        list: Option<&ListPiece>,
        origin: (f64, f64),
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) -> RenderNode {
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let pad = cell_padding(cell, table);
        let split = slot.flags & (RESUMED | CONTINUES) != 0;
        let bounds =
            BoundingBox::new(origin.0 + px(slot.x), origin.1 + px(slot.y), px(slot.w), px(slot.h));
        let paras = list.map_or(&[][..], |list| &list.paras);
        let mut node = RenderNode::new(
            tree.next_id(),
            RenderNodeType::TableCell(TableCellNode {
                col: cell.col,
                row: cell.row,
                col_span: cell.col_span,
                row_span: cell.row_span,
                border_fill_id: cell.border_fill_id,
                text_direction: cell.text_direction,
                clip: true,
                closed_reflow_frame: false,
                page_fragment: split,
                model_cell_index: Some(slot.cell),
                model_para_range: paras
                    .first()
                    .zip(paras.last())
                    .filter(|_| split)
                    .map(|(first, last)| (first.para as usize, last.para as usize + 1)),
                clip_bottom_inset: table.common.size_protect.then(|| px(Hu::from(pad.bottom))),
            }),
            bounds,
        );
        let fill = border_style(styles, cell.border_fill_id);
        if split && border_style(styles, table.border_fill_id).is_some_and(|b| b.break_cell_separate_line) {
            note_split_fill(fill);
        }
        self.render_cell_background(
            tree, &mut node, fill, bounds.x, bounds.y, bounds.width, bounds.height, host.bins,
        );
        if cell.text_direction != 0 && slot.flags & EMPTY == 0 {
            self.paint_vertical_cell(tree, &mut node, table, slot.cell as usize, styles, host);
            return node;
        }
        // 내용이 없는 조각(빈 띠)도 칸 마디는 있어야 한다 — 편집기는 표가 걸친 쪽마다 칸 마디가 있다고 본다.
        let Some(list) = list else {
            return node;
        };
        let content = (
            bounds.x + px(Hu::from(pad.left)),
            bounds.y + px(content_top(cell, table, slot, list.used)),
        );
        let _state = RecordCellScope::enter(self);
        self.paint_cell_list(tree, &mut node, table, slot.cell as usize, list, content, slot.w, styles, host);
        node
    }

    /// 셀 영역(cellzone)의 배경과 대각선. 영역이 이 조각에 걸친 만큼만 그린다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_zone_fills(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        table: &Table,
        grid: &Grid,
        origin: (f64, f64),
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) -> ZonePaint {
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let mut out = ZonePaint::default();
        for zone in &grid.zones {
            let Some(style) = border_style(styles, zone.border_fill_id) else { continue };
            let [left, top, right, bottom] = grid.zone_box(zone);
            let (x, y) = (origin.0 + px(left), origin.1 + px(top));
            let (w, h) = (px((right - left).max(0)), px((bottom - top).max(0)));
            self.render_cell_background(tree, node, Some(style), x, y, w, h, host.bins);
            // 영역 안의 칸이 모두 제 대각선을 가지면 영역의 것은 그리지 않는다. 그리면 시작 칸의 것이 겹치지 않게 뺀다.
            let own = |cell: &Cell| {
                cell.border_fill_id != zone.border_fill_id
                    && border_style(styles, cell.border_fill_id).is_some_and(border_style_has_diagonal)
            };
            if border_style_has_diagonal(style) && !table.cells.iter().filter(|c| zone.touches(c)).all(own) {
                out.origins.push((zone.rows.start, zone.cols.start));
                out.diagonals.extend(render_cell_diagonal(tree, style, x, y, w, h));
            }
        }
        out
    }
}

impl ZonePaint {
    fn replaces_diagonal(&self, cell: &Cell) -> bool {
        self.origins.iter().any(|(row, col)| {
            (cell.row..cell.row + cell.row_span).contains(row) && (cell.col..cell.col + cell.col_span).contains(col)
        })
    }
}

/// 중심선만 있는 테두리(꼭짓점 사이 대각선 없음).
fn center_line_only(style: &ResolvedBorderStyle) -> bool {
    style.diagonal.diagonal_type != 0
        && style.center_line != CenterLine::None
        && style.diagonal_attr & 0b1111_1100 == 0
}
