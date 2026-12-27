//! [hwpx-cowork] 2026-12-27 칸의 목록 조판이 줄을 내지 않는 두 가지를 그린다 — 칸에 들었지만 본문이 놓는 개체와 세로쓰기 칸의 글.
use super::super::*;
use super::cell::RecordCellScope;
use super::text_box::body_places;
use super::PieceHost;
use crate::model::shape::{CommonObjAttr, VertRelTo};
use crate::model::table::Table;
use crate::renderer::composer::compose_paragraph_in_context;
use crate::renderer::float_placement::nested_page_float_origin;
use crate::renderer::list_layout::{cell_padding, ListCx, TablePieceRecord, EMPTY};
use crate::renderer::page_placement_list::control_common;

impl LayoutEngine {
    /// 칸에 들었지만 본문이 놓는 개체(쪽·종이 기준이거나 본문 제한을 끔). 칸의 줄·높이에 들지 않으므로 칸 밖, 표 마디에 그린다. 문단이 여러 조각에 걸치면 첫 줄이 든 조각에서 한 번만 그린다.
    pub(super) fn paint_body_placed_objects(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        table: &Table,
        record: &TablePieceRecord,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        for (index, slot) in record.piece.slots.iter().enumerate().filter(|(_, slot)| slot.owned() && !slot.has(EMPTY)) {
            let Some(cell) = table.cells.get(slot.cell as usize) else { continue };
            let placed = |object: &Control| control_common(object).is_some_and(body_places);
            if !cell.paragraphs.iter().flat_map(|para| &para.controls).any(placed) {
                continue;
            }
            let Some((setup, memo)) = self.list_setup.borrow().clone() else { return };
            let cx = ListCx { memo: Some(&memo), ..setup.cx(styles, self.dpi) };
            let list = record.contents.iter().find(|own| own.slot as usize == index).map(|own| &own.list.paras);
            let begins = |para: usize| cell.text_direction != 0 || list.is_some_and(|parts| parts.iter().any(|part| part.para as usize == para && part.first_seg == 0));
            for (at, para) in cell.paragraphs.iter().enumerate() {
                for (control, object) in para.controls.iter().enumerate() {
                    let Some(common) = control_common(object).filter(|common| body_places(common)) else { continue };
                    // 쪽 나눔이 어느 쪽에 둘지 판정한 개체는 그 쪽의 조각이 그린다 — 앵커 문단이 뒤 조각으로 갔어도 개체는 판정한 쪽에 남는다(한/글 2022 regression-20261103 A-94879205c407).
                    let owner = host.at.filter(|_| host.cell_ctx.is_none()).and_then(|own| self.nested_page_owner(true, own.0, own.1, table, common));
                    // 판정 기록이 없는 쪽·종이 기준 개체는 본문 표라면 칸 첫머리가 있는 쪽에 선다 — 한/글은 표를 놓기 전에 자리를 정한다(표 회귀 splitCell 14사례,
                    // `paper_square_split`: 앵커 문단은 둘째 쪽, 개체는 첫 쪽).
                    let first = if host.cell_ctx.is_none() && common.vert_rel_to != VertRelTo::Para { 0 } else { at };
                    if owner.unwrap_or_else(|| begins(first)) {
                        let ctx = self.cell_context(host, slot.cell as usize, at, cell.text_direction);
                        self.paint_escaped(tree, node, object, control, &ctx, &cx, host);
                    }
                }
            }
        }
    }

    /// 본문이 놓는 개체의 왼쪽 위(쪽 px, 개체 상자). 글상자 안이면 그 글상자를 놓은 자리의 쪽 틀을 읽는다.
    ///
    /// 쪽·종이 기준은 본문 영역·용지에 놓는다. 문단 기준이면서 본문 제한을 끈 개체는 칸이 아니라 **표를 품은 본문 문단**과 본문 단을 기준으로 놓는다(한/글 2022: 칸을 옮겨도 사각형은 본문 왼끝에 그대로).
    pub(super) fn escaped_origin(&self, common: &CommonObjAttr, (width, height): (f64, f64), at: (&CellContext, usize), host: &PieceHost<'_>) -> Option<(f64, f64)> {
        if let Some(origin) = self.hc_page_escaped_origin(common, width, height) {
            return Some(origin);
        }
        // 표를 제 아래로 민 개체는 밀리기 전의 문단 위끝에 선다 — 쪽 나눔이 정한 자리(`fixed_cell_tac_object_for_item`).
        if let Some(origin) = self.fixed_cell_body_origin(Some(at.0), at.1) {
            return Some(origin);
        }
        let (column, top) = host.anchor?;
        let (x, y, w, h) = self.current_body_area.get();
        let body = LayoutRect { x, y, width: w, height: h };
        let paper = LayoutRect { x: 0.0, y: 0.0, width: self.current_paper_width.get(), height: self.current_page_height.get() };
        if h <= 0.0 || paper.width <= 0.0 || paper.height <= 0.0 {
            return None;
        }
        if common.vert_rel_to != VertRelTo::Para {
            return Some(nested_page_float_origin(common, width, height, &body, &paper, self.dpi));
        }
        let margin = |hu: i16| hwpunit_to_px(i32::from(hu), self.dpi);
        let outer = (width + margin(common.margin.left) + margin(common.margin.right), height + margin(common.margin.top) + margin(common.margin.bottom));
        let (x, y) = self.compute_object_position(common, outer.0, outer.1, &column, &column, &body, &paper, top, Alignment::Left);
        Some((x + margin(common.margin.left), y + margin(common.margin.top)))
    }

    /// 세로쓰기 칸의 글. 칸 상자는 행 고리가 정했고, 그 안쪽 높이가 줄 폭이다.
    pub(super) fn paint_vertical_cell(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        table: &Table,
        index: usize,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let Some(cell) = table.cells.get(index) else { return };
        let pad = cell_padding(cell, table);
        let [left, right, top, bottom] = [pad.left, pad.right, pad.top, pad.bottom].map(|hu| hwpunit_to_px(i32::from(hu), self.dpi));
        let bounds = node.bbox;
        let inner = LayoutRect {
            x: bounds.x + left,
            y: bounds.y + top,
            width: (bounds.width - left - right).max(0.0),
            height: (bounds.height - top - bottom).max(0.0),
        };
        let composed: Vec<ComposedParagraph> = cell.paragraphs.iter().map(|para| compose_paragraph_in_context(para, styles)).collect();
        let _state = RecordCellScope::enter(self);
        self.layout_vertical_cell_text(
            tree, node, &composed, &cell.paragraphs, styles, &inner, cell.vertical_align, cell.text_direction, host.section, host.at, index,
            table.cells.len(), host.cell_ctx.clone(),
        );
        for para in &cell.paragraphs {
            self.add_footnote_superscripts(tree, node, para, styles);
        }
    }
}
