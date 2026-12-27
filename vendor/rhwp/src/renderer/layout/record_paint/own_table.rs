//! [hwpx-cowork] 2026-12-27 본문 표의 기록이 없는 표 — 머리말·꼬리말·바탕쪽·주석·개체 캡션·묶음 안 글상자의 표와 글 앞·글 뒤 표.
//!
//! 한/글은 이 목록들도 칸과 같은 목록 조판으로 짜고, 표 하나는 어디에 들었든 같은 고리가 짠다. 그래서 표의 크기·칸·변·캡션은 모두 새 길이고, 여기는 그 표를 품은
//! 목록이 정해 준 자리에 놓을 뿐이다. 지금 글로 통째 짜므로(안쪽 칸은 `ListMemo` 가 기억한다) 남겨 두는 기록이 없다.
use super::super::*;
use super::{PieceAt, PieceHost};
use crate::model::shape::{CaptionDirection, TextWrap};
use crate::model::table::Table;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::list_layout::{measure, Hu, ListCx, ListSetup, Measured, NestedTable, Seating};

/// 표를 품은 목록이 정한 것. `layout_table` 이 받는 값 그대로다.
pub(in crate::renderer::layout) struct OwnAt<'a> {
    pub area: &'a LayoutRect,
    pub y: f64,
    /// 칸·글상자 안이면 1 이상.
    pub depth: usize,
    pub align: Alignment,
    pub host_margins: (f64, f64),
    pub inline_x: Option<f64>,
    pub para_y: Option<f64>,
    pub stored_anchor: Option<i32>,
    pub top_bleed: bool,
    /// 저장된 바깥 상자의 위 여백 몫.
    pub inset: f64,
    /// 확정된 원점(왼쪽 끝, 위 캡션까지 든 위끝).
    pub resolved: Option<(Option<f64>, f64)>,
}

/// 새 길로 짠 표 하나의 크기(px).
struct Sizes {
    width: f64,
    height: f64,
    /// 캡션 상자의 높이와 간격.
    caption: (f64, f64),
}

impl LayoutEngine {
    /// 이 표를 지금 글로 짠다.
    pub(in crate::renderer::layout) fn own_table(&self, table: &Table, styles: &ResolvedStyleSet) -> Measured {
        let kept = self.list_setup.borrow().clone();
        let setup = kept.as_ref().map_or_else(
            || ListSetup { line_grid: self.section_line_grid_hu(), space_columns: self.section_column_spacing_hu.get().unwrap_or(0), stored_lines: true },
            |(setup, _)| *setup,
        );
        let styles = &*self.list_styles(styles);
        let cx = ListCx { memo: kept.as_ref().map(|(_, memo)| &**memo), ..setup.cx(styles, self.dpi) };
        measure(&cx, table)
    }

    /// 그 표의 높이들 — 표를 품은 목록이 읽는다.
    pub(in crate::renderer::layout) fn own_measured(&self, table: &Table, styles: &ResolvedStyleSet) -> MeasuredTable {
        match MeasuredTable::from_record(&self.own_table(table, styles), table, (0, 0, Seating::of(table, 1)), self.dpi, &crate::storage::Unbounded) {
            Ok(measured) => measured,
            Err(never) => match never {},
        }
    }

    fn own_sizes(&self, table: &Table, made: &NestedTable) -> Sizes {
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let height = made.caption.map_or(0.0, |caption| px(caption[3]));
        let gap = table.caption.as_ref().map_or(0.0, |caption| px(i32::from(caption.spacing)));
        Sizes { width: px(made.record.piece.w), height: px(made.record.piece.h), caption: (height, gap) }
    }

    /// 표를 그리고, 목록이 뒤 글을 이어 가는 값을 돌려준다(본문 층의 목록이면 y, 칸 안이면 바깥 여백까지의 높이 — `layout_table` 의 약속). 못 짜는 꼴이면 `None` 이고 아무것도 그리지 않는다.
    pub(in crate::renderer::layout) fn paint_own_table(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        table: &Table,
        host: &PieceHost<'_>,
        at: &OwnAt<'_>,
    ) -> f64 {
        let first = parent.children.is_empty();
        let whole = self.own_table(table, host.styles).whole;
        let made = &whole.table;
        let size = self.own_sizes(table, made);
        let paper = self.current_paper_width.get();
        let mut x = at.resolved.and_then(|(left, _)| left).unwrap_or_else(|| {
            self.compute_table_x_position(
                table, size.width, at.area, at.depth, at.align, at.host_margins.0, at.host_margins.1, at.inline_x, false,
                (paper > 0.0).then_some(paper),
            )
        });
        let side = table.caption.as_ref().map(|caption| caption.direction);
        if let Some(caption) = table.caption.as_ref().filter(|_| side == Some(CaptionDirection::Left)) {
            x += hwpunit_to_px(caption.width as i32, self.dpi) + size.caption.1;
        }
        let stacked = if size.caption.0 > 0.0 { size.caption.0 + size.caption.1 } else { 0.0 };
        let above = if side == Some(CaptionDirection::Top) { stacked } else { 0.0 };
        let below = if side == Some(CaptionDirection::Bottom) { stacked } else { 0.0 };
        let flow = match (at.resolved, at.inline_x) {
            (Some((_, top)), _) => top + above,
            (None, Some(_)) => at.y + above,
            (None, None) => {
                let y = self.compute_table_y_position(
                    table, size.height, at.y, at.area, at.depth, size.caption.0, size.caption.1, at.para_y, at.stored_anchor, at.top_bleed, first,
                );
                y + if at.depth > 0 { above } else { 0.0 }
            }
        };
        let y = flow + at.inset;
        let place = PieceAt { frame: made.frame, caption: made.caption, list: made.caption_list.as_deref() };
        self.paint_piece_with_caption(tree, parent, table, &made.record, &place, (x, y), host);
        self.after_own_table(table, at, &size, y, (above, below))
    }

    fn after_own_table(&self, table: &Table, at: &OwnAt<'_>, size: &Sizes, y: f64, (above, below): (f64, f64)) -> f64 {
        if at.depth > 0 {
            let margins = hwpunit_to_px(i32::from(table.outer_margin_top), self.dpi) + hwpunit_to_px(i32::from(table.outer_margin_bottom), self.dpi);
            return (size.height + above + below + margins).max(0.0);
        }
        match table.common.text_wrap {
            // 글 앞·글 뒤 표는 흐름을 쓰지 않는다.
            TextWrap::BehindText | TextWrap::InFrontOfText if !table.common.treat_as_char => at.y,
            TextWrap::TopAndBottom if !table.common.treat_as_char => (y + size.height + below).max(at.y),
            _ => at.y + size.height + above + below,
        }
    }

    /// 글상자 안 표(새 고리로 짜지 못한 글상자 — 세로쓰기·묶음 안·연결). `ctx` = 구역, 본문 문단, 이 표가 든 글상자 문단까지의 경로, 표의 부호.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::layout) fn paint_embedded_table(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        table: &Table,
        styles: &ResolvedStyleSet,
        container: &LayoutRect,
        y: f64,
        ctx: Option<(usize, usize, &[CellPathEntry], usize)>,
        bins: &[BinDataContent],
        align: Alignment,
        inline_x: Option<f64>,
    ) -> f64 {
        let whole = self.own_table(table, styles).whole;
        let made = &whole.table;
        let size = self.own_sizes(table, made);
        let slack = (container.width - size.width).max(0.0);
        let x = inline_x.unwrap_or(match align {
            Alignment::Center | Alignment::Distribute => container.x + slack / 2.0,
            Alignment::Right => container.x + slack,
            _ => container.x,
        });
        let (section, para, path, control) = ctx.unwrap_or_default();
        let entry = CellPathEntry { control_index: control, cell_index: 0, cell_para_index: 0, text_direction: 0 };
        let host = PieceHost {
            section,
            at: ctx.map(|_| (path.last().map_or(para, |own| own.cell_para_index), control)),
            cell_ctx: Some(CellContext { in_textbox: false, parent_para_index: para, path: path.iter().cloned().chain([entry]).collect() }),
            styles,
            bins,
            outline_numbering_id: 0,
            body_top: None,
            decorate: None,
            boxed: Some(super::text_box::Boxed { owner: path.first().map_or((para, control), |own| (para, own.control_index)), direct: true }),
            anchor: None,
        };
        let place = PieceAt { frame: made.frame, caption: made.caption, list: made.caption_list.as_deref() };
        self.paint_piece_with_caption(tree, parent, table, &made.record, &place, (x, y), &host);
        y + size.height
    }
}
