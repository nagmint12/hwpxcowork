//! [hwpx-cowork] 2026-12-24 쪽에 놓인 새 길 표 항목 — 자리·크기·뒤 글의 흐름을 모두 쪽 나눔의 기록(`PlacedPiece`)에서 읽는다.
//!
//! 옛 항목 그리기(`layout_table_item`·`layout_partial_table_item`)는 그리기의 진행 y 에서 자리를 다시 셈하고, 뒤에 앵커 줄을 늦게 그린다. 새 길 표는
//! 그 둘을 타지 않는다: 앵커 줄은 조판이 낸 문단 항목이 그리거나(표 아래로 간 줄·표만 넘긴 줄), 첫 조각 위끝에 폭 0 으로 남은 줄이면 여기서 표지만 둔다.
use super::*;
use crate::renderer::typeset::keeps_anchor_line;

impl LayoutEngine {
    /// 이 항목이 새 길로 놓인 표면 그리고, 뒤 글을 이어 갈 y 를 돌려준다. 옛 길 표면 `None` 이고 마디 번호를 쓰지 않는다.
    pub(in crate::renderer::layout) fn layout_placed_table(
        &self,
        tree: &mut PageLayoutContext,
        col_node: &mut RenderNode,
        (para_index, control_index): (usize, usize),
        ctx: &ColumnItemCtx<'_>,
    ) -> Option<f64> {
        let placed = self.placed_piece((para_index, control_index))?;
        let para = ctx.paragraphs.get(para_index)?;
        let Some(Control::Table(table)) = para.controls.get(control_index) else {
            return None;
        };
        // [hwpx-cowork] 2026-12-24 앞 표의 조각이면 그리지 않는다(`WholeTable::fits` 와 같은 규칙). 통째 조각은 옛 그리기가 지금 표를 스스로 잰다. 나뉜 조각은
        // 옛 그리기에도 넘기지 않는다 — 항목의 행 번호가 앞 표의 것이라 줄어든 표의 행 밖을 읽는다.
        if !placed.fits(table) {
            tally("record_stale");
            let whole = placed.record.piece.k == 0 && !placed.record.piece.more;
            return (!whole).then(|| ctx.col_area.y + self.px(placed.flow_after));
        }
        // 미룬 편집으로 표가 줄어 이 쪽에는 남은 행이 없다(`DocumentCore::relay_placed_table`).
        if placed.record.piece.slots.is_empty() {
            return Some(ctx.col_area.y + self.px(placed.flow_after));
        }
        let section = ctx.page_content.section_index;
        let area = ctx.col_area;
        let top = area.y + self.px(placed.frame.1);
        let host = PieceHost {
            boxed: None,
            anchor: Some((*area, area.y + self.px(placed.anchor_line.unwrap_or(placed.corner.1)))),
            section,
            at: Some((para_index, control_index)),
            cell_ctx: None,
            styles: ctx.styles,
            bins: ctx.bin_data_content,
            outline_numbering_id: ctx.outline_numbering_id,
            body_top: (top - area.y < 0.5).then_some(area.y),
            decorate: None,
        };
        self.paint_placed_piece(tree, col_node, table, &placed, (area.x, area.y), &host);
        self.mark_kept_anchor_line(tree, col_node, para, &placed, (para_index, control_index), ctx);
        Some(ctx.col_area.y + self.px(placed.flow_after))
    }

    /// 흐름에서 거둔 빈 문단의 부호가 설 자리. 조판은 그런 문단에 높이를 주지 않지만 줄은 앞에 놓인 새 길 표의 띠를 피한 자리에 있다(한/글 `task2070` 문단
    /// 972·973: 표 아래끝 54,932). 피하지 않으면 부호와 캐럿이 표 위에 선다.
    pub(in crate::renderer::layout) fn below_record_bands(
        &self,
        page: &crate::renderer::pagination::PageContent,
        paragraphs: &[Paragraph],
        para_index: usize,
        area: &LayoutRect,
        y: f64,
    ) -> f64 {
        let owns = |item: &PageItem| matches!(item, PageItem::FullParagraph { para_index: own } if *own == para_index);
        let Some((column, at)) = page.column_contents.iter().find_map(|c| Some((c, c.items.iter().position(owns)?))) else {
            return y;
        };
        let line = paragraphs.get(para_index).and_then(|p| p.line_segs.first()).map_or(0, |line| line.line_height.max(1));
        let band_of = |item: &PageItem| {
            let (PageItem::Table { para_index, control_index } | PageItem::PartialTable { para_index, control_index, .. }) = item else {
                return None;
            };
            let placed = self.placed_piece((*para_index, *control_index))?;
            let Control::Table(table) = paragraphs.get(*para_index)?.controls.get(*control_index)? else { return None };
            let frame = placed.frame.1 + placed.record.piece.h;
            let caption = placed.caption.map_or(frame, |c| c[1] + c[3]);
            let bottom = frame.max(caption) + i32::from(table.outer_margin_bottom);
            Some((area.y + self.px(placed.corner.1), area.y + self.px(bottom)))
        };
        let bands = column.items[..at].iter().filter_map(band_of);
        bands.fold(y, |y, (top, bottom)| if y < bottom && top < y + self.px(line) { bottom } else { y })
    }

    /// 제 표에 밀리지 않고 문단 위끝에 폭 0 으로 남은 빈 앵커 줄의 문단 부호 — 편집기가 이 문단의 캐럿 자리를 여기서 찾는다.
    #[allow(clippy::too_many_arguments)]
    fn mark_kept_anchor_line(
        &self,
        tree: &mut PageLayoutContext,
        col_node: &mut RenderNode,
        para: &Paragraph,
        placed: &PlacedPiece,
        (para_index, control_index): (usize, usize),
        ctx: &ColumnItemCtx<'_>,
    ) {
        let first = placed.record.piece.k == 0 && !self.pre_emitted_host_paras.borrow().contains(&para_index);
        if !first || !keeps_anchor_line(para, control_index, ctx.styles, placed.record.piece.more) {
            return;
        }
        let style = ctx.styles.para_styles.get(usize::from(para.para_shape_id));
        let left = style.map_or(0.0, |s| s.margin_left + s.indent.max(0.0));
        // 줄 자리는 조판이 적는다. 표 자리에서 거꾸로 셈하면 앞 개체에 밀린 표나 앞 간격이 앞 띠에 묻힌 줄에서 어긋난다(`issue9983` 0/841: 1,800 아래).
        let y = ctx.col_area.y + self.px(placed.anchor_line.unwrap_or(placed.corner.1));
        push_empty_para_end_mark(
            self,
            tree,
            col_node,
            para,
            ctx.styles,
            ctx.page_content.section_index,
            para_index,
            ctx.col_area.x + left,
            y,
            self.dpi,
        );
    }
}
