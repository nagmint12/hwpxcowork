//! [hwpx-cowork] 2026-12-26 글·줄바꿈·필드·다른 글자처럼 개체와 한 문단인 새 길 글자처럼 표(11단계 `lane::SHARED`)의 그리기.
//!
//! 한/글은 이런 문단을 따로 다루지 않는다. 줄 하나가 글자와 개체를 함께 담고, 개체는 그 줄의 기준선에 앉는다: 위끝 = 줄 위끝 + 줄 덧붙임 + 줄 기준선 − 개체의
//! 기준점. 기준점은 차지 높이(바깥 여백과 위·아래 캡션 포함)의 85% 이고, 문단 세로 정렬이 위·가운데·아래면 0·절반·전부다. 공개 문서 기록의 글자처럼 개체 6,749개가 1HU 안에서
//! 이 식이다(`runs/s11/cells/base.mjs`). 줄은 쪽 나눔이 단마다 목록 채움으로 지어 계획의 줄로 넘긴다
//! (`typeset/table/record_place/shared.rs`).
use super::*;
use crate::model::table::Table;
use crate::renderer::typeset::paragraph::grid::mul_div;

/// 문단의 글자처럼 개체마다 (부호 차례, 줄 번호) — 줄의 원시 글자 범위로 정한다.
pub(super) fn object_lines(para: &Paragraph) -> Vec<(usize, usize)> {
    let objects = para.controls.iter().enumerate().filter(|(_, control)| control.is_treat_as_char_object());
    objects.filter_map(|(index, _)| Some((index, crate::renderer::composer::control_slot_line_index(para, index)?))).collect()
}

/// 구성은 개체만 든 줄의 높이와 기준선을 개체 크기로 다시 적는다. 줄 기록의 값으로 돌려놓는다.
pub(super) fn keep_row_metrics(composed: &mut ComposedParagraph, para: &Paragraph) {
    if composed.lines.len() != para.line_segs.len() || !crate::renderer::list_layout::rows_hold_tables(para) {
        return;
    }
    for (line, row) in composed.lines.iter_mut().zip(&para.line_segs) {
        (line.line_height, line.baseline_distance, line.line_spacing) = (row.line_height, row.baseline_distance, row.line_spacing);
    }
}

/// 문단 세로 정렬이 위·가운데·아래인 줄의 글자를 줄의 정렬점에 맞춘다 — 칸 목록의 줄과 같은 규칙이다(`record_paint::list::align_runs_to`). `drawn` = 방금 그린 이 문단의 마디들.
pub(super) fn align_row_letters(drawn: &mut [RenderNode], composed: &ComposedParagraph, para: &Paragraph, styles: &ResolvedStyleSet, dpi: f64) {
    let align = styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0, |style| style.vertical_alignment);
    if align == 0 || !crate::renderer::list_layout::rows_hold_tables(para) {
        return;
    }
    for node in drawn {
        let RenderNodeType::TextLine(line) = &node.node_type else { continue };
        let Some(index) = line.line_index.map(|index| index as usize) else { continue };
        let Some(row) = para.line_segs.get(index) else { continue };
        let extra = composed.line_top_extra.get(index).copied().unwrap_or(0);
        super::record_paint::align_runs_to(node, hwpunit_to_px(row.baseline_distance + extra, dpi), align, styles, dpi);
    }
}

impl LayoutEngine {
    /// 표 틀의 위끝(표가 앉은 줄의 위끝에서 px). 줄 격자에 맞춘 줄이면 줄 위 덧붙임만큼 더 아래다(한/글 2022 시험지 `b2_grid` 격자1800_T: 338px ↔ 328px).
    pub(super) fn table_top_in_row(&self, para: &Paragraph, control: usize, table: &Table, styles: &ResolvedStyleSet, composed: &ComposedParagraph) -> f64 {
        let (body, extra) = table.seat.get().unwrap_or((table.seat_height() as i32, 0));
        let top = i32::from(table.outer_margin_top);
        let occupied = body + extra + top + i32::from(table.outer_margin_bottom);
        let line = crate::renderer::composer::control_slot_line_index(para, control);
        let row = line.and_then(|row| para.line_segs.get(row));
        let shift = line.filter(|_| composed.grid_spacing.is_some()).and_then(|line| composed.line_top_extra.get(line)).copied().unwrap_or(0);
        let align = styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0, |style| style.vertical_alignment);
        let own = match align {
            1 => 0,
            2 => occupied / 2,
            3 => occupied,
            _ if styles.flow_options.bottom_object_baseline => occupied,
            _ => mul_div(occupied, 85, 100),
        };
        hwpunit_to_px(row.map_or(0, |row| (row.baseline_distance - own).max(0)) + shift + top, self.dpi)
    }
}
