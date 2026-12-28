//! [hwpx-cowork] 2026-12-26 본문 줄에 앉은 글자처럼 개체 — 줄 고리(`inline_flow/object_rows.rs`)가 지은 계획을 그린다.
//!
//! 줄 그리기에는 개체마다 든 줄을 계획에서 읽어 준다: 글자 번호로는 줄 끝 개체와 다음 줄 첫 글자를 가를 수 없다. 그림·도형·수식은 줄 그리기가 제 폭으로 그리고, 표는 칸 안 줄
//! (`list.rs`)과 같이 껍데기로 바꿔 폭만 띄운 뒤 그 자리에 따로 그린다.
use super::super::*;
use super::objects::Seat;
use crate::model::paragraph::LineSeg;
use crate::model::table::Table;
use crate::renderer::composer::build_line::control_marks;
use crate::renderer::composer::inline_picture_ascent_ratio;
use crate::renderer::inline_flow::object_rows::{relative_boxes, table_boxes, TableBox};

/// 그리는 동안만 줄 그리기에 보인다.
pub(in crate::renderer::layout) struct BodySeatsScope<'a>(&'a LayoutEngine);
impl Drop for BodySeatsScope<'_> {
    fn drop(&mut self) {
        self.0.body_seats.borrow_mut().clear();
    }
}

impl LayoutEngine {
    pub(in crate::renderer::layout) fn body_table_boxes(&self, para_index: usize, para: &Paragraph, styles: &ResolvedStyleSet, measured: &[MeasuredTable], column: &LayoutRect) -> Vec<TableBox> {
        let mut boxes = table_boxes((para_index, para), styles, measured, self.dpi);
        let (_, _, width, height) = self.current_body_area.get();
        let body = if width > 0.0 && height > 0.0 { (width, height) } else { (column.width, column.height) };
        let paper = (self.current_paper_width.get().max(column.width), self.current_page_height.get().max(column.height));
        boxes.extend(relative_boxes(para, styles, (column.width, body, paper), self.dpi));
        boxes
    }

    /// `own`(그릴 사본, 줄은 이미 `rows`)의 글자처럼 표를 껍데기로 바꾸고, 개체마다 든 줄과 표의 차지 폭을 낸다. 구성은 폭과 높이로 '제 줄을 갖는 표'를 가려 줄을 더 나누므로 껍데기의 크기는 1 이다.
    pub(in crate::renderer::layout) fn seat_body_objects(&self, own: &mut Paragraph, rows: &[LineSeg], tables: &[TableBox]) -> Vec<Seat> {
        let marks = control_marks(own);
        let mut seats = Vec::new();
        for (index, (control, mark)) in own.controls.iter_mut().zip(&marks).enumerate() {
            if !control.is_treat_as_char_object() {
                continue;
            }
            let Some(line) = rows.iter().rposition(|row| row.text_start <= *mark) else { continue };
            let width = tables.iter().find(|own| usize::from(own.0) == index).map(|own| own.1);
            let apart = matches!(control, Control::Table(_));
            if let Control::Table(table) = control {
                let mut shell = Table { common: table.common.clone(), ..Default::default() };
                (shell.common.width, shell.common.height, shell.common.hwpx_size_rule) = (1, 1, false);
                **table = shell;
            }
            seats.push(Seat { control: index, line, width, apart });
        }
        // 줄이 여기서 끝나지 않으면(다음 단으로 이어진다) 마지막 줄이 남은 글을 다 갖는다. 구성은 한 줄 안에서 강제 줄바꿈 뒤에 글자처럼 표가 오면 앞 글을 윗줄에 붙이므로(`제목\n<표>`),
        // 줄바꿈마다 끊어 둔다 — 그리지 않는 줄이라 자리는 쓰이지 않는다.
        if let Some(last) = rows.last() {
            let breaks = own.text.chars().zip(&own.char_offsets).filter(|(ch, at)| *ch == '\n' && **at >= last.text_start);
            let starts: Vec<u32> = breaks.map(|(_, at)| at + 1).collect();
            own.line_segs.extend(starts.into_iter().map(|text_start| LineSeg { text_start, ..last.clone() }));
        }
        seats
    }

    /// 구성에 껍데기의 자리를 적고, 줄 그리기가 읽을 것을 건다.
    pub(in crate::renderer::layout) fn show_body_seats(&self, composed: &mut ComposedParagraph, own: &Paragraph, seats: Vec<Seat>) -> BodySeatsScope<'_> {
        let at = own.control_text_positions();
        for seat in &seats {
            let Some(width) = seat.width else { continue };
            match composed.tac_controls.iter_mut().find(|(_, _, control)| *control == seat.control) {
                Some(own) => own.1 = width,
                None => composed.tac_controls.push((at.get(seat.control).copied().unwrap_or(0), width, seat.control)),
            }
        }
        composed.tac_controls.sort_by_key(|(at, _, control)| (*at, *control));
        *self.body_seats.borrow_mut() = seats;
        BodySeatsScope(self)
    }

    /// 이 단에 든 줄(`from..to`)의 글자처럼 표를 그린다. `line_top` = 줄 번호의 위끝(쪽 px, 줄 위 덧붙임까지).
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::layout) fn paint_body_tables(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        para: &Paragraph,
        (section, para_index): (usize, usize),
        (seats, tables): (&[Seat], &[TableBox]),
        rows: &[LineSeg],
        (from, to): (usize, usize),
        line_top: &dyn Fn(usize) -> f64,
        para_top: f64,
        styles: &ResolvedStyleSet,
        area: &LayoutRect,
        measured: &[MeasuredTable],
        bins: &[BinDataContent],
    ) {
        let align = styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0, |style| style.vertical_alignment);
        let px = |hu: i32| hwpunit_to_px(hu, self.dpi);
        for seat in seats.iter().filter(|seat| (from..to).contains(&seat.line)) {
            let Some(Control::Table(table)) = para.controls.get(seat.control) else { continue };
            let (Some(&(_, _, height)), Some(row)) = (tables.iter().find(|own| usize::from(own.0) == seat.control), rows.get(seat.line)) else { continue };
            let Some((x, _)) = tree.get_inline_shape_position(section, para_index, seat.control, None) else {
                super::note("objects");
                continue;
            };
            // 줄의 기준점에 개체의 기준점을 맞춘다. 세로 정렬 문단은 기준점이 줄과 개체의 위·가운데·아래다.
            let ratio = inline_picture_ascent_ratio(align);
            let (line_point, point) = match align {
                0 if styles.flow_options.bottom_object_baseline => (row.baseline_distance, height),
                0 => (row.baseline_distance, (f64::from(height) * ratio).round() as i32),
                _ => ((f64::from(row.line_height) * ratio).round() as i32, (f64::from(height) * ratio).round() as i32),
            };
            let origin = (x + px(i32::from(table.outer_margin_left)), line_top(seat.line) + px(line_point - point) + px(i32::from(table.outer_margin_top)));
            self.layout_table(
                tree, node, table, section, styles, 0, area, origin.1, bins,
                0, Some((para_index, seat.control)), Alignment::Left, None, 0.0, 0.0, Some(origin.0), Some(para_top), None, false, 0.0, None,
                Self::standalone_table_char_border_fill(Some(para), table, styles),
            );
            tree.set_inline_shape_position(section, para_index, seat.control, None, origin.0, origin.1);
        }
    }
}
