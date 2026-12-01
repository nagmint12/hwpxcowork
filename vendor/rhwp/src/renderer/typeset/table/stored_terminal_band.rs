//! [hwpx-cowork]·. 한/글 2022가 첫 표 조각과 바로 뒤 문단에 기록한 행 공간.

use crate::model::{
    paragraph::Paragraph,
    table::{Table, TablePageBreak},
};
use crate::renderer::typeset::{
    is_synthetic_line_seg, para_has_visible_text, TypesetEngine, TypesetState,
};
use crate::renderer::{float_placement, hwpunit_to_px, px_to_hwpunit};

#[derive(Clone, Copy)]
pub(in crate::renderer::typeset) struct StoredTerminalRowBand {
    pub(super) rows_height: f64,
    pub(super) opening: f64,
    pub(super) remaining: Option<f64>,
}

impl TypesetEngine {
    // [hwpx-cowork]. 같은 표의 저장 첫 조각 10221/6261HU에 다음 글 0/4121HU.
    // 바깥 간격을 포함한 첫 조각과 독립적으로 기록된 다음 글이 같은 분할을 가리켜야 한다.
    pub(in crate::renderer::typeset) fn stored_terminal_row_band(
        &self,
        st: &TypesetState,
        host: &Paragraph,
        next: &Paragraph,
        table: &Table,
        measured_rows: &[f64],
    ) -> Option<StoredTerminalRowBand> {
        let [host_line] = host.line_segs.as_slice() else {
            return None;
        };
        let successor = next.line_segs.first()?;
        let cols = usize::from(table.col_count);
        if !st.profile.hwpx_stored_layout()
            || st.profile.session_edited()
            || table.layout_page_break() != TablePageBreak::RowBreak
            || !float_placement::is_para_topbottom_float(&table.common)
            || table.common.treat_as_char
            || table.common.size_protect
            || table.caption.is_some()
            || table.common.vertical_offset != 0
            || table.cell_spacing < 0
            || table.outer_margin_top != 0
            || table.outer_margin_bottom != 0
            // [hwpx-cowork] 2026-11-30 주석 K13b: 각주 몫은 각주 영역 기록(`NoteArea::share_hu`)을 읽는다(`note_share_px`) — 이 파일의 다른 자리도 같다.
            || st.note_share_px() > 0.0
            || self.render_normalization.table_text_reflowed(table)
            || st.vpos_ladder_dirty
            || (hwpunit_to_px(host_line.vertical_pos, self.dpi) - st.current_height).abs() > 0.5
            || host.controls.len() != 1
            || para_has_visible_text(host)
            || !next.controls.is_empty()
            || !para_has_visible_text(next)
            || next.column_type != crate::model::paragraph::ColumnBreakType::None
            || host.stored_text_partition_is_dirty()
            || host.cell_format_vpos_dirty
            || next.stored_text_partition_is_dirty()
            || next.cell_format_vpos_dirty
            || is_synthetic_line_seg(host_line)
            || is_synthetic_line_seg(successor)
            || successor.vertical_pos >= host_line.vertical_pos
            || successor.vertical_pos < 0
            || cols == 0
            || table.row_count < 2
            || measured_rows.len() != usize::from(table.row_count)
            || table.cells.len() != measured_rows.len() * cols
        {
            return None;
        }
        let first = i32::try_from(table.common.height).ok()?;
        let inset = float_placement::rowbreak_fragment_bottom_inset_hu(table);
        let body = px_to_hwpunit(st.layout.body_area.height, self.dpi);
        if inset <= 0
            || host_line.vertical_pos.checked_add(first)? != body.checked_sub(inset + 1)?
        {
            return None;
        }
        let gap = i32::from(table.cell_spacing);
        let rows_height = first.checked_sub(2 * gap)?;
        let mut opening = rows_height;
        let last = measured_rows.len() - 1;
        for (r, row) in table.cells.chunks_exact(cols).enumerate() {
            let mut ink_height = 0;
            let mut row_height = 0;
            for (c, cell) in row.iter().enumerate() {
                let [p] = cell.paragraphs.as_slice() else {
                    return None;
                };
                let [line] = p.line_segs.as_slice() else {
                    return None;
                };
                if usize::from(cell.row) != r
                    || usize::from(cell.col) != c
                    || cell.is_header
                    || cell.col_span != 1
                    || cell.row_span != 1
                    || line.text_start != 0
                    || line.baseline_distance <= 0
                    || line.baseline_distance > line.line_height
                {
                    return None;
                }
                let ink = float_placement::stored_plain_cell_ink_height(cell)?
                    .checked_add(cell.effective_vertical_padding_hu(&table.padding))?;
                ink_height = ink_height.max(ink);
                row_height = row_height.max(ink).max(i32::try_from(cell.height).ok()?);
            }
            // [hwpx-cowork]. 선언에 맞춘 측정이 끝 행만 첫 조각 높이로 이미
            // 닫은 경우도 있다(4행, 원래 4000HU·첫 조각 1701HU·다음 글 2299HU).
            let matches_height = |hu| {
                let height = hwpunit_to_px(hu, self.dpi);
                let roundoff = f64::EPSILON * (first as f64 + 1.0) * self.dpi / 7200.0
                    * (measured_rows.len() + 2) as f64;
                (measured_rows[r] - height).abs() <= roundoff
            };
            if !matches_height(row_height) && !(r == last && matches_height(opening)) {
                return None;
            }
            if r < last {
                opening = opening.checked_sub(row_height)?.checked_sub(gap)?;
                continue;
            }
            let tail = row_height.checked_sub(opening)?;
            if opening < ink_height || tail <= 0 {
                return None;
            }
            let remaining = if successor.vertical_pos == tail.checked_add(2 * gap)? {
                Some(hwpunit_to_px(tail, self.dpi))
            } else if successor.vertical_pos == 0
                && tail <= crate::renderer::layout::table_layout::COMPLETE_ROW_BLANK_TAIL_ABSORB_HU
            {
                None
            } else {
                return None;
            };
            return Some(StoredTerminalRowBand {
                rows_height: hwpunit_to_px(rows_height, self.dpi),
                opening: hwpunit_to_px(opening, self.dpi),
                remaining,
            });
        }
        None
    }
}
