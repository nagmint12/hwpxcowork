//! 부동 개체의 흐름 예약과 실제 배치가 함께 쓰는 프레임.

mod column_frame;
mod column_ole;
mod computed_host_origin;
mod first_line;
mod nested_wrap_flow;
mod split_host;
mod visible_host_successor;
pub use column_frame::StoredColumnFrame;
pub use first_line::FloatPushedFirstLine;
pub(crate) use nested_wrap_flow::stored_nested_wrap_anchor_height_hu;
pub(crate) use visible_host_successor::shared_spacing as stored_visible_host_successor_spacing;
pub(crate) mod restarted_tac;
mod stored_column_spacing;
mod stored_opening_row_frame;
mod stored_row_grid;
pub(crate) use column_ole::column_ole_placement;
pub(crate) use stored_opening_row_frame::{stored_plain_opening_row_frame, StoredOpeningRowFrame};
mod overlay_outer_frame;
pub(crate) use overlay_outer_frame::overlay_table_outer_margin_left_hu;
pub(crate) use stored_column_spacing::stored_column_top_spacing_before;
pub(crate) use stored_column_spacing::stored_opening_object_line_top_spacing;
pub use stored_column_spacing::StoredColumnTopSpacing;

mod picture_box;
mod stored_cell_flow_picture;
pub(crate) use picture_box::{
    paragraph_picture_band, picture_host_follows_cell_content, picture_outer_box,
};
pub(crate) use stored_cell_flow_picture::{
    stored_cell_flow_picture_frame,
};
// [hwpx-cowork] 2026-11-28 칸 K5f: 칸 정렬 자리와 원료는 칸 파일로 옮김(결과 그대로) — 옛 이름은 다시 내보냄.
#[path = "layout/table_layout/cell_piece_align.rs"]
mod cell_piece_align;
pub(crate) use cell_piece_align::{StoredEmptyPictureCellFrame, stored_empty_picture_cell_frame, stored_cell_block_align_shift, stored_cell_picture_pushed_line_origin_hu, stored_cell_flow_picture_extent_hu};
mod reflow_block_cell;
mod reflow_block_lines;
pub(crate) use reflow_block_lines::{
    reflow_block_cell_flow_in_width, reflow_block_cell_flow_in_width_with_storage,
    reflow_block_cell_flow_with_composed, reflow_block_cell_flow_with_composed_with_storage,
};
mod stored_closed_cell_frame;
pub(crate) use reflow_block_cell::{
    empty_block_host_owns_cell_metrics, has_reflow_block_cell_host, reflow_block_cell_flow,
    reflow_external_table_flow, reflow_external_table_flow_with_storage, reflow_host_line_height,
    supports_reflow_external_table_frame, ReflowBlockCellFlow, ReflowBlockOrigin, ReflowExternalTableFlow,
};
pub(crate) mod stored_empty_host_frame;
mod stored_nested_before_host;
mod stored_nested_closing_host;
mod stored_nested_terminal_line;
mod stored_padded_line;
mod stored_row_picture_frame;
pub(crate) use stored_nested_before_host::{
    stored_nested_before_host_placement, stored_opening_table_before_host_frame,
    stored_table_before_host_frame,
};
pub(crate) use stored_nested_closing_host::stored_nested_host_closes_after_previous_line;
pub(crate) use stored_nested_terminal_line::stored_nested_terminal_host_line_height_hu;
mod stored_cut_outer_frame;
mod stored_header_frame;
pub(crate) use stored_cut_outer_frame::stored_hwpx_cut_owns_outer_frame;
pub(crate) use stored_header_frame::{
    stored_independent_table_frame_host, stored_repeated_header_rowbreak_outer_frame,
    stored_rowbreak_fragment_opens_outer_top, stored_rowbreak_opening_uses_host_budget,
    stored_rowbreak_outer_frame_host, stored_whole_header_next_page_placement,
};
mod stored_span_opening;
pub(crate) use stored_span_opening::{restarts_after_first_line, stored_span_opening_frame, StoredSpanOpeningFrame};
mod stored_span_content_frame;
pub(crate) use stored_span_content_frame::stored_continuous_span_prefixes_hu;
mod picture_anchor;
mod square_lane;
pub(crate) use picture_anchor::stored_picture_anchor_delta;
pub(crate) use square_lane::{
    flanking_successor_host_advance_hu, square_successor_starts_beside_table,
    stored_line_lane_probe, stored_rows_flank_square_table, StoredLineLaneProbe,
};
mod stored_text_page_frame;
pub(crate) use stored_text_page_frame::{stored_text_page_frame, StoredTextPageFrame};

use std::ops::Range;

use crate::model::control::Control;
use crate::model::image::Picture;
use crate::model::paragraph::Paragraph;
use crate::model::shape::{
    CommonObjAttr, HorzAlign, HorzRelTo, TextFlow, TextWrap, VertAlign, VertRelTo,
};
use crate::model::style::Alignment;
use crate::model::table::{Table, TablePageBreak};
use crate::model::HwpUnit;

use super::hwpunit_to_px;
use super::layout::picture_flow_frame_size_hu;
use super::layout_frame::{FrameExclusion, FrameExclusionPolicy, LayoutFrame};
use super::page_layout::LayoutRect;

mod stored_editor_tail_frame;
pub(crate) use stored_editor_tail_frame::{stored_editor_tail_frame, StoredEditorTailFrame};

mod stored_square_top_band;
mod page_band_table;
pub(crate) use page_band_table::{page_band_table, page_band_table_box_px, page_band_table_height_px, page_band_table_splits};
pub(crate) use stored_square_top_band::{
    stored_empty_line_has_closed_source_box, stored_square_top_band, table_reserved_height_hu,
};

/// 다음 저장 줄이 증명한 호스트 줄 상자의 끝이다.
/// 줄간격은 다음 원점을 증명하지만 현재 줄 상자에는 포함하지 않는다.
/// 별도 개체의 바깥여백은 이 저장 텍스트 축을 이동시킬 수 없다.
/// 호출자가 확정한 저장/배치 경로에서 측정과 paint가 같은 값을 소비한다.
pub(crate) fn stored_host_line_end_hu(
    para: &Paragraph,
    next_para: Option<&Paragraph>,
) -> Option<i32> {
    let first = para.line_segs.first()?;
    let next = next_para?.line_segs.first()?;
    let synthetic = crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY;
    let end = first.vertical_pos.saturating_add(first.line_height);
    (first.tag & synthetic == 0
        && next.tag & synthetic == 0
        && next.vertical_pos == end.saturating_add(first.line_spacing))
    .then_some(end)
}

/// Required box for saved text in a cell. The declaration already owns its
/// padding when the saved line box fills it; otherwise actual text plus active
/// padding must fit, independently of the number of rows in the table.
pub(crate) fn stored_text_cell_required_height(content: f64, declared: f64, padding: f64) -> f64 {
    // 높이가 없는 셀 선언은 안 여백을 담은 물리 상자를 입증하지 못한다.
    // 작은 저장 글줄도 유효한 점유이므로 양수 프레임의 허용치로 여백을 생략하지 않는다.
    if declared <= 0.0
        || content > declared + 1.5
        || (content + 0.5 < declared && content + padding > declared)
    {
        content + padding
    } else {
        content
    }
}

/// 저장 텍스트 줄과 그 줄 안의 수식은 셀 전체 프레임이 아니라 줄의 점유다.
/// 실제 문자가 있는 줄은 활성 안 여백도 수용해야 한다. 그림·자식 표의 저장
/// 줄과 빈 셀은 별도의 물리 프레임 계약을 유지한다.
pub(crate) fn stored_text_line_cell_minimum(
    cell: &crate::model::table::Cell,
    content: f64,
    padding: f64,
) -> Option<f64> {
    if cell.dirty_flag
        || !cell
            .paragraphs
            .iter()
            .any(|paragraph| !paragraph.text.is_empty())
        || cell.paragraphs.iter().any(|paragraph| {
            paragraph.stored_text_partition_is_dirty()
                || paragraph.cell_format_vpos_dirty
                || paragraph.controls.iter().any(|control| {
                    !matches!(control, Control::Equation(equation) if equation.common.treat_as_char)
                })
                || paragraph.line_segs.is_empty()
                || paragraph.line_segs.iter().any(|line| {
                    line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                        || line.line_height <= 0
                })
        })
    {
        return None;
    }
    Some(content + padding)
}

/// A natural, progressing saved text frame closes at its last line's ink
/// plus active padding. The final line spacing advances a successor outside
/// this closed cell; it is not another line or a physical blank band.
pub(crate) fn stored_plain_closed_cell_ink_height(
    cell: &crate::model::table::Cell,
    table: &Table,
) -> Option<i32> {
    let ink_end = stored_plain_cell_ink_height(cell)?;
    let padding = cell.effective_vertical_padding_hu(&table.padding);
    ((i64::from(ink_end) + i64::from(padding) - i64::from(cell.height)).abs() <= 1)
        .then_some(ink_end)
        .or_else(|| stored_padded_line::closed_content_height_hu(cell, padding))
}

/// Complete original line boxes, including intentional empty lines, in one
/// natural cell frame. Its last advance does not enlarge the closing ink box.
pub(crate) fn stored_plain_cell_ink_height(cell: &crate::model::table::Cell) -> Option<i32> {
    use crate::model::paragraph::LineSeg;
    if cell.dirty_flag || cell.text_direction != 0 || cell.height >= 0x8000_0000 {
        return None;
    }
    let mut ink_end = 0_i32;
    let mut first = true;
    for para in &cell.paragraphs {
        if !para.controls.is_empty()
            || para.column_type != crate::model::paragraph::ColumnBreakType::None
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || para.line_segs.is_empty()
        {
            return None;
        }
        for line in &para.line_segs {
            if line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || line.line_height <= 0
                || line.line_spacing < 0
                || line.vertical_pos < ink_end
                || (first && line.vertical_pos != 0)
            {
                return None;
            }
            ink_end = line.vertical_pos.checked_add(line.line_height)?;
            first = false;
        }
    }
    (!first).then_some(ink_end)
}

/// Every saved row closes at the same declared horizontal table boundary.
/// A nested table may extend beyond its parent's content area; shrinking a
/// complete source grid invalidates its line metrics and cell boundaries.
/// 호출자는 실제 표의 재조판 여부를 확인한다. 다른 문단의 편집 여부는
/// 이 표의 완전한 열 구획을 무효화하는 근거가 아니다.
pub(crate) fn stored_complete_column_frame(table: &Table) -> bool {
    // [hwpx-cowork] 2026-11-27 열기 시간: 두 조건 모두 부작용 없는 판정이라 값싼 '저장 줄 있음'을 먼저 본다.
    // 저장 줄 없는 칸이 하나라도 있으면 첫 칸에서 끝난다 — 열 격자 검사(칸 전체 + 행마다 할당)는 쪽 나눔에서
    // 조각마다 불려 1,000쪽 단일 표(칸 17,996개, 저장 줄 없음) 열기 17초 가운데 5.9초를 썼다. 결과는 같다.
    table.cells.iter().all(|cell| {
        cell.paragraphs
            .iter()
            .all(|paragraph| !super::para_has_no_stored_line_segs(paragraph))
    }) && complete_declared_column_grid(table)
}

/// 원본 셀의 열 소속과 선언 폭이 모든 행에서 같은 그리드를 닫는가.
/// 글줄 캐시는 문자 배치의 근거이며, 그 결측은 원본 열 너비를 축소할 명령이 아니다.
/// 저장 글줄까지 필요한 세로 프레임 소비자는 위의 별도 인증을 유지한다.
pub(crate) fn complete_declared_column_grid(table: &Table) -> bool {
    let rows = usize::from(table.row_count);
    let cols = usize::from(table.col_count);
    if rows == 0 || cols == 0 || table.common.width == 0 {
        return false;
    }
    let mut widths = vec![0_i64; rows];
    let mut ownership = vec![vec![false; cols]; rows];
    for cell in &table.cells {
        let r = usize::from(cell.row);
        let c = usize::from(cell.col);
        let rs = usize::from(cell.row_span);
        let cs = usize::from(cell.col_span);
        if rs == 0
            || cs == 0
            || r + rs > rows
            || c + cs > cols
            || cell.dirty_flag
            || cell.paragraphs.is_empty()
            || cell
                .paragraphs
                .iter()
                .any(|p| p.stored_text_partition_is_dirty() || p.cell_format_vpos_dirty)
        {
            return false;
        }
        for row in r..r + rs {
            if ownership[row][c..c + cs].iter().any(|owned| *owned) {
                return false;
            }
            ownership[row][c..c + cs].fill(true);
            widths[row] +=
                i64::from(cell.width) - i64::from(table.cell_spacing) * cs.saturating_sub(1) as i64;
        }
    }
    widths.iter().zip(&ownership).all(|(width, owned)| {
        owned.iter().all(|owned| *owned)
            && *width + table.inner_cell_spacing_hu(cols) + i64::from(table.outer_cell_spacing_hu())
                == i64::from(table.common.width)
    })
}

/// A rewinding successor can close a terminal table fragment independently of
/// measured text. Its source origin must equal the original suffix row boxes,
/// repeated leading headers and outer margins. The preceding fragment cannot
/// consume those rows even when its current page has spare content capacity.
pub(crate) fn stored_table_terminal_suffix_start(
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
) -> Option<usize> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    if !host.text.is_empty()
        || !matches!(host.controls.as_slice(), [Control::Table(_)])
        || host.column_type != ColumnBreakType::None
        || successor.column_type != ColumnBreakType::None
        || host.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || host.cell_format_vpos_dirty
        || successor.cell_format_vpos_dirty
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || table.common.vert_rel_to != VertRelTo::Para
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || table.layout_page_break() != TablePageBreak::RowBreak
        || !table.repeat_header
        || !stored_complete_column_frame(table)
    {
        return None;
    }
    let [anchor] = host.line_segs.as_slice() else {
        return None;
    };
    let next = successor.line_segs.first()?;
    if anchor.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || next.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || next.vertical_pos <= 0
        || next.vertical_pos >= anchor.vertical_pos
    {
        return None;
    }
    let rows = usize::from(table.row_count);
    let headers = table.leading_header_rows();
    if headers.is_empty() {
        return None;
    }
    let mut heights = vec![0_i64; rows];
    for cell in &table.cells {
        if cell.row_span == 1 && cell.height < 0x8000_0000 {
            let row = usize::from(cell.row);
            heights[row] = heights[row].max(i64::from(cell.height));
        }
    }
    if headers.iter().any(|&row| heights[row] <= 0) {
        return None;
    }
    let spacing = i64::from(table.cell_spacing);
    let repeated = headers
        .iter()
        .map(|&row| heights[row] + spacing)
        .sum::<i64>();
    let mut suffix =
        repeated + i64::from(table.outer_margin_top) + i64::from(table.outer_margin_bottom);
    for row in (headers.len()..rows).rev() {
        if heights[row] <= 0 {
            return None;
        }
        suffix += heights[row];
        if row + 1 < rows {
            suffix += spacing;
        }
        // Source values are integer HWP units; no pixel fit tolerance is used.
        if suffix == i64::from(next.vertical_pos) {
            return Some(row);
        }
        if suffix > i64::from(next.vertical_pos) {
            break;
        }
    }
    None
}

/// [hwpx-cowork] 2026-12-22: 같은 문단의 글자처럼 표가 이룬 마지막 줄 뒤에 놓는 문단 기준 자리차지 표의 시작 — 오프셋 자리가 그 줄의 상자(줄 간격 제외)
/// 아래이고 지금 흐름(줄 간격 포함)보다 위일 때만. 그 밖(줄과 겹치는 오프셋·이미 아래인 오프셋)은 `None` — 부르는 쪽의 자리를 그대로 쓴다.
pub(crate) fn float_origin_below_own_table_line(
    para: &Paragraph,
    ctrl_idx: usize,
    para_start: f64,
    current: f64,
    dpi: f64,
) -> Option<f64> {
    let Control::Table(table) = para.controls.get(ctrl_idx)? else {
        return None;
    };
    let offset = table.common.vertical_offset as i32;
    if !is_para_topbottom_float(&table.common) || offset <= 0 {
        return None;
    }
    let line = para
        .controls
        .iter()
        .enumerate()
        .filter(|(_, control)| matches!(control, Control::Table(t) if t.common.treat_as_char))
        .filter_map(|(index, _)| crate::renderer::composer::control_slot_line_index(para, index))
        .filter_map(|line| para.line_segs.get(line))
        .last()?;
    let origin = para_start + crate::renderer::hwpunit_to_px(offset, dpi);
    let box_end = current - crate::renderer::hwpunit_to_px(line.line_spacing.max(0), dpi);
    (origin + 0.5 >= box_end && origin < current).then_some(origin)
}

mod empty_successor;
pub(crate) use empty_successor::{
    stored_empty_host_line_after_band, stored_empty_successor_advance,
    stored_empty_successor_geometry,
};

/// Inline picture ink can contain subsequent empty lines through signed saved
/// spacing. A closed source boundary owns advance independently of picture ink.
pub(crate) fn stored_inline_picture_successor_advance(
    current: &Paragraph,
    next: &Paragraph,
    styles: &super::style_resolver::ResolvedStyleSet,
    dpi: f64,
) -> Option<f64> {
    use crate::model::paragraph::LineSeg;
    let [Control::Picture(picture)] = current.controls.as_slice() else {
        return None;
    };
    let [line] = current.line_segs.as_slice() else {
        return None;
    };
    let successor = next.line_segs.first()?;
    let height = i64::from(picture.common.height)
        + i64::from(picture.common.margin.top)
        + i64::from(picture.common.margin.bottom);
    if !picture.common.treat_as_char
        || picture.caption.is_some()
        || !current.text.trim().is_empty()
        || !next.controls.is_empty()
        || current.stored_text_partition_is_dirty()
        || next.stored_text_partition_is_dirty()
        || current.cell_format_vpos_dirty
        || next.cell_format_vpos_dirty
        || (line.tag | successor.tag) & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.line_spacing >= 0
        || i64::from(line.line_height) != height
    {
        return None;
    }
    let after = styles
        .para_styles
        .get(current.para_shape_id as usize)?
        .spacing_after;
    let before = styles
        .para_styles
        .get(next.para_shape_id as usize)?
        .spacing_before;
    let advance = i64::from(line.line_height) + i64::from(line.line_spacing);
    let delta = i64::from(successor.vertical_pos) - i64::from(line.vertical_pos);
    (advance >= 0 && delta == advance + i64::from(super::px_to_hwpunit(after + before, dpi)))
        .then_some(hwpunit_to_px(advance as i32, dpi) + after)
}

/// A complete stored row grid closes at the declared table boundary. In this
/// contract the saved line origins (including paragraph-before) and padding
/// own the row boxes; auxiliary cell heights must not move the surplus into
/// the last row. A reset, edited line, merged row or unclosed grid cannot use
/// this certificate. Callers additionally exclude reflowed/edit-session tables.
pub(crate) fn stored_complete_row_frame_heights(table: &Table) -> Option<Vec<i32>> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};

    let row_count = usize::from(table.row_count);
    if row_count < 2 || table.common.height > i32::MAX as u32 {
        return None;
    }
    let mut rows = vec![0_i32; row_count];
    let mut constrained_rows = vec![0_i32; row_count];
    let mut declarations_valid = true;
    let mut nonnegative_spacing = true;
    let mut columns = vec![0_usize; row_count];
    for cell in &table.cells {
        let row = usize::from(cell.row);
        if row >= row_count
            || cell.row_span != 1
            || cell.dirty_flag
            || cell.text_direction != 0
            || cell.paragraphs.is_empty()
        {
            return None;
        }
        let padding = cell.effective_padding(&table.padding);
        if padding.top < 0 || padding.bottom < 0 {
            return None;
        }
        let mut last_end = None;
        for para in &cell.paragraphs {
            let contents_valid = if para.controls.is_empty() {
                para.column_type == ColumnBreakType::None
            } else {
                stored_row_picture_frame::controls_preserve_stored_picture_lines(para)
            };
            if !contents_valid
                || para.stored_text_partition_is_dirty()
                || para.cell_format_vpos_dirty
                || super::para_has_no_stored_line_segs(para)
            {
                return None;
            }
            for line in &para.line_segs {
                if line.vertical_pos < 0
                    || line.line_height <= 0
                    || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                    || last_end.is_some_and(|end| line.vertical_pos < end)
                {
                    return None;
                }
                nonnegative_spacing &= line.line_spacing >= 0;
                last_end = Some(line.vertical_pos.checked_add(line.line_height)?);
            }
        }
        let physical_height = last_end?
            .checked_add(i32::from(padding.top))?
            .checked_add(i32::from(padding.bottom))?;
        rows[row] = rows[row].max(physical_height);
        if let Ok(declared) = i32::try_from(cell.height) {
            constrained_rows[row] = constrained_rows[row].max(physical_height).max(declared);
        } else {
            declarations_valid = false;
        }
        columns[row] = columns[row].checked_add(usize::from(cell.col_span))?;
    }
    if rows.iter().any(|height| *height <= 0)
        || columns
            .iter()
            .any(|count| *count != usize::from(table.col_count))
    {
        return None;
    }
    let total = rows.iter().map(|height| i64::from(*height)).sum::<i64>()
        + table.inner_cell_spacing_hu(row_count)
        + i64::from(table.outer_cell_spacing_hu());
    if nonnegative_spacing && total == i64::from(table.common.height) {
        return Some(rows);
    }
    // 선언이 내용보다 작은 행은 실제 줄과 안 여백을 담아야 한다. 다른 행의
    // 선언 여유는 보존하며, 그 하한들이 원래 개체 전체 프레임을 정확히 닫는
    // 경우만 채택한다. 부족분을 마지막 행에 주면 앞선 행 원점이 틀어진다.
    // 마지막 줄의 후행 spacing은 이 닫힌 내용 상자에 더하지 않는다.
    let constrained_total = constrained_rows
        .iter()
        .map(|height| i64::from(*height))
        .sum::<i64>()
        + table.inner_cell_spacing_hu(row_count)
        + i64::from(table.outer_cell_spacing_hu());
    (declarations_valid && constrained_total == i64::from(table.common.height))
        .then_some(constrained_rows)
}

/// An original plain grid can close its final cell's unused band at the
/// object boundary while preserving every preceding saved row boundary.
/// Certify all ink and active padding before shortening that final band.
/// A frame ending before the last row, a rewind, or a nested object belongs
/// to fragment composition instead. Callers exclude edited/reflow profiles.
pub(crate) fn stored_plain_object_row_frame_heights(table: &Table) -> Option<Vec<i32>> {
    let row_count = usize::from(table.row_count);
    if row_count < 2
        || table.common.treat_as_char
        || table.layout_page_break() != TablePageBreak::RowBreak
        || !is_para_topbottom_float(&table.common)
        || table.common.height > i32::MAX as u32
        || table.cells.iter().any(|cell| cell.row_span != 1)
        || !stored_complete_column_frame(table)
    {
        return None;
    }
    let mut rows = table
        .get_raw_row_heights()
        .into_iter()
        .map(|height| i32::try_from(height).ok())
        .collect::<Option<Vec<_>>>()?;
    if rows.len() != row_count || rows.iter().any(|height| *height <= 0) {
        return None;
    }
    let prefix = rows[..row_count - 1]
        .iter()
        .map(|height| i64::from(*height))
        .sum::<i64>()
        + table.inner_cell_spacing_hu(row_count)
        + i64::from(table.outer_cell_spacing_hu());
    let closing = i32::try_from(i64::from(table.common.height) - prefix).ok()?;
    if closing <= 0 || closing >= rows[row_count - 1] {
        return None;
    }
    rows[row_count - 1] = closing;
    for cell in &table.cells {
        let ink = stored_plain_cell_ink_height(cell)?;
        let required = ink.checked_add(cell.effective_vertical_padding_hu(&table.padding))?;
        if required > *rows.get(usize::from(cell.row))? {
            return None;
        }
    }
    Some(rows)
}

/// An initial empty paragraph and the next text line can share a saved slot.
/// The auxiliary cell height then includes its advance once too many. Require
/// that exact surplus and a natural complete source frame before using its box.
pub(crate) fn stored_coincident_empty_cell_height(
    cell: &crate::model::table::Cell,
    table: &Table,
) -> Option<i32> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    if cell.row_span != 1 || cell.dirty_flag || cell.text_direction != 0 {
        return None;
    }
    let initial = cell.paragraphs.first()?;
    let [first] = initial.line_segs.as_slice() else {
        return None;
    };
    let next = cell.paragraphs.get(1)?;
    if !initial.text.trim().is_empty()
        || !initial.controls.is_empty()
        || next.text.trim().is_empty()
        || first.vertical_pos != 0
        || next.line_segs.first()?.vertical_pos != 0
    {
        return None;
    }
    let mut previous = None;
    let mut end = 0_i32;
    for (index, para) in cell.paragraphs.iter().enumerate() {
        if !para.controls.is_empty()
            || para.column_type != ColumnBreakType::None
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || para.line_segs.is_empty()
        {
            return None;
        }
        for (li, line) in para.line_segs.iter().enumerate() {
            if line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || line.vertical_pos < 0
                || line.line_height <= 0
                || line.line_spacing < 0
                || previous.is_some_and(|origin| {
                    line.vertical_pos < origin
                        || (line.vertical_pos == origin && !(index == 1 && li == 0))
                })
            {
                return None;
            }
            end = end.max(line.vertical_pos.checked_add(line.line_height)?);
            previous = Some(line.vertical_pos);
        }
    }
    let padding = cell.effective_padding(&table.padding);
    let physical = end
        .checked_add(i32::from(padding.top))?
        .checked_add(i32::from(padding.bottom))?;
    let duplicate = first.line_height.checked_add(first.line_spacing)?;
    (duplicate > 0 && i64::from(physical) + i64::from(duplicate) == i64::from(cell.height))
        .then_some(physical)
}

/// [#6032] 직전 문단에서 저장 vpos가 **되감기면** 이 빈-host 자리차지 표는 한글이
/// 새 쪽 첫 흐름 anchor로 배치한 개체다 (직전 쪽 말미 anchor의 표가 다음 쪽으로
/// 흘러넘친 뒤). 한글은 넘친 표 아래 흐름을 outer margin만큼만 전진시키는 반면
/// rhwp 흐름은 host 줄 간격까지 계상해 소폭 아래로 표류하고, 그 위에
/// `vertical_offset`이 다시 얹혀 표 하단 괘선이 다음 문단 글줄을 관통한다
/// (2912695 p2 "작성요령" 표 +6.1pt). 흐름이 저장 anchor 근방일 때만 저장 vpos로
/// host y를 되감는다 — 큰 격차는 pagination 자체가 다른 경우라 손대지 않는다.
pub(crate) fn native_empty_topbottom_rewind_anchor_saved_para_y(
    native_hwp5_layout: bool,
    prev_para: Option<&Paragraph>,
    para: &Paragraph,
    next_para: Option<&Paragraph>,
    table: &crate::model::table::Table,
    flow_para_y: f64,
    col_area: &LayoutRect,
    dpi: f64,
) -> Option<f64> {
    const MAX_REWIND_DRIFT_PX: f64 = 24.0;
    if !native_hwp5_layout
        || para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}')
        || !is_para_topbottom_float(&table.common)
        || !matches!(
            table.common.vert_rel_to,
            crate::model::shape::VertRelTo::Para
        )
        || para
            .controls
            .iter()
            .filter(|control| matches!(control, Control::Table(_)))
            .count()
            != 1
    {
        return None;
    }
    let stored_vpos = |paragraph: &Paragraph| {
        paragraph
            .line_segs
            .iter()
            .rev()
            .find(|seg| {
                seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            })
            .map(|seg| seg.vertical_pos)
    };
    let host_vpos = stored_vpos(para)?;
    let prev_vpos = stored_vpos(prev_para?)?;
    let next_vpos = stored_vpos(next_para?)?;
    // 되감김(쪽 경계 신호) + 다음 문단이 같은 쪽에서 host 아래로 이어지는지 확인 —
    // 이 두 조건이 host vpos가 새 쪽의 page-relative 좌표임을 뒷받침한다.
    if host_vpos <= 0 || host_vpos >= prev_vpos || next_vpos <= host_vpos {
        return None;
    }
    let saved_para_y = col_area.y + hwpunit_to_px(host_vpos, dpi);
    let drift = flow_para_y - saved_para_y;
    if !(0.0 < drift && drift <= MAX_REWIND_DRIFT_PX) {
        return None;
    }
    let v_off = hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi).max(0.0);
    let bottom = saved_para_y + v_off + hwpunit_to_px(table.common.height as i32, dpi);
    (bottom <= col_area.y + col_area.height + 0.5).then_some(saved_para_y)
}

/// 통째로 이월한 표의 전량 측정 상자를 후속 원본 줄이 닫는 경우의 새 쪽 원점.
/// 이전 쪽의 호스트 줄 높이는 새 쪽에서 수용한 개체의 뒤 간격을 대신하지 않는다.
pub(crate) fn stored_relocated_measured_table_successor_origin(
    stored_layout: bool,
    host: &Paragraph,
    table: &Table,
    successor: Option<&Paragraph>,
    measured_height: f64,
    dpi: f64,
) -> Option<f64> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    let next = successor?;
    let [anchor] = host.line_segs.as_slice() else {
        return None;
    };
    let line = next.line_segs.first()?;
    if !stored_layout
        || !host.text.trim().is_empty()
        || !matches!(host.controls.as_slice(), [Control::Table(_)])
        || host.stored_text_partition_is_dirty()
        || host.cell_format_vpos_dirty
        || next.stored_text_partition_is_dirty()
        || next.cell_format_vpos_dirty
        || next.column_type != ColumnBreakType::None
        || anchor.line_height <= 0
        || line.line_height <= 0
        || anchor.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || table.cells.iter().any(|cell| cell.dirty_flag)
        || !is_para_topbottom_float(&table.common)
        || !table.common.flow_with_text
        || table.common.allow_overlap
        || table.caption.is_some()
        || table.layout_page_break() != TablePageBreak::RowBreak
        || !measured_height.is_finite()
        || measured_height <= 0.0
        || !dpi.is_finite()
        || dpi <= 0.0
    {
        return None;
    }
    let host_vpos = ladder_vpos(host, 0, anchor.vertical_pos);
    let next_vpos = ladder_vpos(next, 0, line.vertical_pos);
    let extent = (measured_height * 7200.0 / dpi).round() as i64
        + i64::from(table.outer_margin_top)
        + i64::from(table.outer_margin_bottom);
    (next_vpos > 0 && host_vpos > next_vpos && extent == i64::from(next_vpos))
        .then(|| hwpunit_to_px(next_vpos, dpi))
}

/// 원본 HWP5·HWPX에서 새 쪽으로 이월한 빈 그림 표는 저장 셀 프레임이
/// 실제 그림·아래 캡션보다 클 수 있다. 표 프레임을 보존하면서 흐름만 다음
/// 저장 글줄 원점에서 재개하는 형상을 확인한다. 반환값은 본문 상대 좌표다.
pub(crate) fn stored_relocated_picture_successor_origin(
    stored_layout: bool,
    host_para: &Paragraph,
    table: &crate::model::table::Table,
    next_para: Option<&Paragraph>,
    dpi: f64,
) -> Option<f64> {
    if !stored_layout
        || host_para.stored_text_partition_is_dirty()
        || host_para.cell_format_vpos_dirty
        || host_para
            .text
            .chars()
            .any(|c| c > '\u{001F}' && c != '\u{FFFC}')
        || host_para.controls.len() != 1
        || table.row_count != 1
        || table.col_count != 1
        || table.cells.len() != 1
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || !is_para_topbottom_float(&table.common)
        || !matches!(table.common.vert_rel_to, VertRelTo::Para)
    {
        return None;
    }
    let host_seg = host_para
        .line_segs
        .iter()
        .find(|seg| seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)?;
    let next_para = next_para?;
    if next_para.stored_text_partition_is_dirty() || next_para.cell_format_vpos_dirty {
        return None;
    }
    let next_seg = next_para
        .line_segs
        .iter()
        .find(|seg| seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)?;
    if host_seg.vertical_pos <= 0
        || next_seg.vertical_pos <= 0
        || next_seg.vertical_pos >= host_seg.vertical_pos
    {
        return None;
    }

    let cell = table.cells.first()?;
    if cell.row != 0
        || cell.col != 0
        || cell.row_span != 1
        || cell.col_span != 1
        || cell.height <= table.common.height
        || cell.paragraphs.len() != 1
    {
        return None;
    }
    let cell_para = cell.paragraphs.first()?;
    let cell_seg = cell_para
        .line_segs
        .iter()
        .find(|seg| seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)?;
    let Control::Picture(picture) = cell_para.controls.first()? else {
        return None;
    };
    if !cell_para.text.trim().is_empty()
        || cell_para.controls.len() != 1
        || cell_para.line_segs.len() != 1
        || cell_seg.vertical_pos != 0
        || picture.common.treat_as_char
        || !picture.common.flow_with_text
        || !matches!(picture.common.text_wrap, TextWrap::TopAndBottom)
        || !matches!(picture.common.vert_rel_to, VertRelTo::Para)
        || !picture.caption.as_ref().is_some_and(|caption| {
            matches!(
                caption.direction,
                crate::model::shape::CaptionDirection::Bottom
            ) && !caption.paragraphs.is_empty()
        })
    {
        return None;
    }

    let boundary_sum = i64::from(host_seg.vertical_pos)
        + i64::from(signed_hwpunit(table.common.vertical_offset))
        + i64::from(signed_hwpunit(picture.common.vertical_offset));
    if boundary_sum.abs() > 8 {
        return None;
    }

    Some(hwpunit_to_px(next_seg.vertical_pos, dpi))
}

/// 글자 없는 셀 문단의 흐름 그림과 오버레이 도형은 하나의 문단 원점을 공유한다.
/// 셀 콘텐츠 측정은 이미 이 개체들의 끝점을 함께 사용한다. 그림 하나만 다시
/// 셀 가운데/아래로 정렬하면 함께 저장된 그림 틀에서 분리된다.
pub(crate) fn cell_paragraph_has_mixed_object_frame(para: &Paragraph) -> bool {
    if !para.text.trim().is_empty() || para.text.contains(['\r', '\n']) {
        return false;
    }
    let mut has_flow_picture = false;
    let mut has_overlay_shape = false;
    for control in &para.controls {
        let common = match control {
            Control::Picture(picture) => {
                has_flow_picture |= picture.common.flow_with_text
                    && picture.common.text_wrap == TextWrap::TopAndBottom;
                &picture.common
            }
            Control::Shape(shape) => {
                has_overlay_shape |= matches!(
                    shape.common().text_wrap,
                    TextWrap::InFrontOfText | TextWrap::BehindText
                );
                shape.common()
            }
            _ => return false,
        };
        if common.treat_as_char
            || common.vert_rel_to != VertRelTo::Para
            || common.layout_vert_align() != VertAlign::Top
        {
            return false;
        }
    }
    has_flow_picture && has_overlay_shape
}

/// Paragraph-relative floats whose signed vertical intervals overlap occupy
/// one band. Negative offsets do not remove the object's flow height: when
/// its owner moves to another fragment the paragraph origin moves with it.
pub(crate) fn parallel_cell_float_band_height(controls: &[Control], dpi: f64) -> Option<f64> {
    if controls.len() < 2 {
        return None;
    }
    let mut latest_start = f64::NEG_INFINITY;
    let mut earliest_end = f64::INFINITY;
    let mut bottom = 0.0f64;
    for control in controls {
        let common = match control {
            Control::Picture(picture) => &picture.common,
            Control::Shape(shape) => shape.common(),
            _ => return None,
        };
        if common.treat_as_char
            || !matches!(
                common.text_wrap,
                TextWrap::Square | TextWrap::Tight | TextWrap::Through
            )
            || common.vert_rel_to != VertRelTo::Para
        {
            return None;
        }
        let start = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
        let height = hwpunit_to_px(signed_hwpunit(common.height), dpi)
            + hwpunit_to_px(i32::from(common.margin.top), dpi)
            + hwpunit_to_px(i32::from(common.margin.bottom), dpi);
        if height <= 0.5 {
            return None;
        }
        latest_start = latest_start.max(start);
        earliest_end = earliest_end.min(start + height);
        bottom = bottom.max(start.max(0.0) + height);
    }
    (latest_start + 0.5 < earliest_end).then_some(bottom)
}

/// Physical TopAndBottom picture band shared by saved-fragment reservation
/// and a reflowed host's published successor origin. The host-relative offset
/// is applied by the caller: a deferred band has already consumed that offset.
fn topbottom_picture_band_height(picture: &Picture, dpi: f64) -> Option<f64> {
    use crate::model::shape::CaptionDirection;
    let common = &picture.common;
    if common.treat_as_char
        || !common.flow_with_text
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || picture
            .caption
            .as_ref()
            .is_some_and(|caption| caption.direction != CaptionDirection::Bottom)
    {
        return None;
    }
    // [hwpx-cowork] 2026-11-30 K11b: 띠 높이 = 차지 상자 기록의 흐름 높이(몸 + 바깥 여백(음수 → 0,) + 아래 캡션 + 간격).
    // 종전에는 여기서 몸·여백(음수 그대로)·캡션을 따로 더했다.
    let record = super::object_alignment::picture_box_hu(picture, None, false);
    if record.body_height <= 0 {
        return None;
    }
    Some(record.occupied_px(dpi).outer_height())
}

/// [hwpx-cowork] 2026-12-22 rhwp 0.9.3 9dd36c8dd1에서 옮김.
/// 글줄 하나뿐인 글 문단에서 문단 기준 자리차지 그림이 그 줄 글자 상자 아래에서 시작하면
/// 줄과 그림은 각자 문단 위를 원점으로 자리를 잡는다. 문단 점유는 `max(줄 전진, 오프셋 + 그림 띠)`
/// 이므로 둘을 더한 합산이 두 번 센 몫(px)을 돌려준다. 그림이 줄 상자와 겹치면 줄이 그림 띠
/// 아래로 밀리므로 합산이 맞고 0 이다.
///
/// 1191000 307쪽 1×1 칸 p5: 줄 vpos 14960·lh 1100·ls 1100, 그림 오프셋 1752·높이 28132 →
/// 한/글 저장 조각 끝 14960 + 1752 + 28132 = 44844(+ 안 여백 282 = 표 선언 45126). 합산은
/// 줄 전진 2200 을 더 세어 첫 조각이 쪽 예산을 넘었다.
pub(crate) fn text_host_topbottom_picture_overlap_px(para: &Paragraph, dpi: f64) -> f64 {
    use crate::model::paragraph::LineSeg;
    let [line] = para.line_segs.as_slice() else {
        return 0.0;
    };
    if para.text.trim().is_empty()
        || para.controls.is_empty()
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.line_height <= 0
    {
        return 0.0;
    }
    let mut band_bottom = 0_i64;
    for control in &para.controls {
        let Control::Picture(picture) = control else {
            return 0.0;
        };
        let common = &picture.common;
        if common.treat_as_char
            || common.text_wrap != TextWrap::TopAndBottom
            || common.vert_rel_to != VertRelTo::Para
            || !common.flow_with_text
            || picture.caption.is_some()
        {
            return 0.0;
        }
        let offset = topbottom_flow_vertical_offset_hu(common);
        if offset < line.line_height {
            return 0.0;
        }
        band_bottom = band_bottom.max(
            i64::from(offset)
                + i64::from(signed_hwpunit(common.height))
                + i64::from(common.margin.top)
                + i64::from(common.margin.bottom),
        );
    }
    let advance = i64::from(line.line_height) + i64::from(line.line_spacing.max(0));
    hwpunit_to_px(advance.min(band_bottom).max(0) as i32, dpi)
}


/// An empty reflowed anchor keeps the complete block's physical advance even
/// though its text line is short. Parallel pictures share a band, not a sum.
/// Absolute/upward anchors and visible host text retain their separate paths.
pub(crate) fn reflow_picture_host_advance(para: &Paragraph, dpi: f64) -> Option<f64> {
    if !para.text.trim().is_empty() || para.line_segs.len() != 1 || para.controls.is_empty() {
        return None;
    }
    let mut advance = 0.0f64;
    for control in &para.controls {
        let Control::Picture(picture) = control else {
            return None;
        };
        let offset = signed_hwpunit(picture.common.vertical_offset);
        if offset < 0 {
            return None;
        }
        advance =
            advance.max(hwpunit_to_px(offset, dpi) + topbottom_picture_band_height(picture, dpi)?);
    }
    Some(advance)
}

/// A saved empty anchor may remain on the preceding page while its indivisible
/// picture band moves to the next one. That band opens at the new fragment
/// origin: the old page's paragraph offset is consumed, but object margins and
/// captions still belong to its physical reservation.
pub(crate) fn deferred_picture_band_height(para: &Paragraph, dpi: f64) -> Option<f64> {
    use crate::model::paragraph::LineSeg;
    let [line] = para.line_segs.as_slice() else {
        return None;
    };
    if !para.text.trim().is_empty()
        || para.text.contains(['\r', '\n'])
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || line.line_height <= 0
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || para.controls.is_empty()
    {
        return None;
    }
    let mut band = 0.0_f64;
    for control in &para.controls {
        let Control::Picture(picture) = control else {
            return None;
        };
        band = band.max(topbottom_picture_band_height(picture, dpi)?);
    }
    Some(band)
}

/// The saved object line and the successor independently close an inline
/// table's complete flow slot, including trailing line and paragraph spacing.
/// The returned advance starts at the line origin (after paragraph-before).
pub(crate) fn stored_inline_table_successor_advance(
    host: &Paragraph,
    next: &Paragraph,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    dpi: f64,
) -> Option<f64> {
    if !matches!(host.controls.as_slice(), [Control::Table(_)]) {
        return None;
    }
    stored_tac_line_successor_advance(host, 0, next, styles, dpi)
}

/// A sole inline table may share its source slot with metadata and wrapping
/// floats. Those floats reserve their clearance separately; another inline or
/// paragraph TopAndBottom object has an independent flow owner and is excluded.
pub(crate) fn stored_tac_line_successor_advance(
    host: &Paragraph,
    control_index: usize,
    next: &Paragraph,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    dpi: f64,
) -> Option<f64> {
    use crate::model::paragraph::LineSeg;
    let Control::Table(table) = host.controls.get(control_index)? else {
        return None;
    };
    let [line] = host.line_segs.as_slice() else {
        return None;
    };
    if host.controls.iter().enumerate().any(|(index, control)| {
        index != control_index
            && match control {
                Control::Table(other) => {
                    other.common.treat_as_char || is_para_topbottom_float(&other.common)
                }
                Control::Picture(picture) => {
                    picture.common.treat_as_char || is_para_topbottom_float(&picture.common)
                }
                Control::Shape(shape) => {
                    shape.common().treat_as_char || is_para_topbottom_float(shape.common())
                }
                Control::Equation(_) => true,
                _ => false,
            }
    }) {
        return None;
    }
    let successor = next.line_segs.first()?;
    if !table.common.treat_as_char
        || table.seat_height() == 0
        || host
            .text
            .chars()
            .any(|ch| !ch.is_whitespace() && !ch.is_control() && ch != '\u{FFFC}')
        || host.stored_text_partition_is_dirty()
        || next.stored_text_partition_is_dirty()
        || host.cell_format_vpos_dirty
        || next.cell_format_vpos_dirty
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || successor.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.line_height <= 0
        // [hwpx-cowork] upstream v0.9.2 #9524: 음수 줄간격 줄도 같은 저장 전진이다(거절 지움) — 한/글 2022 
        // customs_trade_first_tac_spacing pi1: 맞는 값 = 앞 간격 500 + 15566 + 500(거절하면 바깥 위 283 + 15566 + 501, −216).
        || i64::from(line.line_height)
            != i64::from(table.seat_height())
                + i64::from(table.outer_margin_top)
                + i64::from(table.outer_margin_bottom)
    {
        return None;
    }
    let after = styles
        .para_styles
        .get(host.para_shape_id as usize)?
        .spacing_after;
    let before = styles
        .para_styles
        .get(next.para_shape_id as usize)?
        .spacing_before;
    let advance = line.line_height.checked_add(line.line_spacing)?;
    let delta = crate::renderer::composer::stored_tac_successor_delta_hu(
        host,
        line,
        successor,
        super::px_to_hwpunit(after + before, dpi),
    )?;
    (delta == advance.checked_add(super::px_to_hwpunit(after + before, dpi))?)
        .then(|| hwpunit_to_px(advance, dpi) + after)
}

/// 칸 문단의 '겹침 허용 안 함' 어울림 그림을 쌓은 결과.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct CellNoOverlapSquareStack {
    /// (control 번호, 원래 자리에서 아래로 내린 거리 px). 내리지 않은 그림은 없다.
    pub shifts: Vec<(usize, f64)>,
    /// 문단 원점부터 쌓인 그림 중 가장 아래 그림의 시각 바닥 px.
    pub bottom: f64,
    /// 쌓기에 든 그림의 control 번호.
    pub members: Vec<usize>,
}

/// 쌓기에 든 그림을 실제 배치 자리에서 차례로 놓는다. 뒤 그림 상자(바깥 여백 포함)가
/// 이미 놓인 그림 상자와 겹치면 그 아래로 내리고 다시 확인한다. 오프셋만으로 자리가
/// 정해진 그림이면 `cell_no_overlap_square_stack` 의 이동량과 같고, 배치 경로가 문단
/// 흐름으로 그림을 이미 내려 놓았으면 더 내리지 않는다.
#[derive(Debug, Default)]
pub(crate) struct NoOverlapSquarePlacer {
    /// (x0, x1, y0, y1) px. 바깥 여백 포함.
    placed: Vec<(f64, f64, f64, f64)>,
}

impl NoOverlapSquarePlacer {
    /// `x`, `y` 는 바깥 여백을 더하기 전 상자 원점이다. 내린 `y` 를 돌려준다.
    pub(crate) fn place(
        &mut self,
        stack: Option<&CellNoOverlapSquareStack>,
        control_idx: usize,
        common: &CommonObjAttr,
        x: f64,
        y: f64,
        dpi: f64,
    ) -> f64 {
        if !stack.is_some_and(|stack| stack.members.contains(&control_idx)) {
            return y;
        }
        const EPS: f64 = 0.01;
        let px = |hu: i64| hwpunit_to_px(hu as i32, dpi);
        let outer_w = px(i64::from(signed_hwpunit(common.width))
            + i64::from(common.margin.left)
            + i64::from(common.margin.right));
        let outer_h = px(i64::from(signed_hwpunit(common.height))
            + i64::from(common.margin.top)
            + i64::from(common.margin.bottom));
        let (x0, x1) = (x, x + outer_w);
        let mut y0 = y;
        while let Some(lower) = self
            .placed
            .iter()
            .filter(|&&(px0, px1, py0, py1)| {
                x0 < px1 - EPS && px0 < x1 - EPS && y0 < py1 - EPS && py0 < y0 + outer_h - EPS
            })
            .map(|&(_, _, _, py1)| py1)
            .reduce(f64::max)
        {
            y0 = lower;
        }
        self.placed.push((x0, x1, y0, y0 + outer_h));
        y0
    }
}

/// 칸 문단 `para_idx` 의 쌓기 결과. 쌓기는 그림 자리를 오프셋만으로 정하는
/// 형상의 계약이라, 호스트 문단에 보이는 글자가 있으면 기존 경로에 남긴다(None).
/// 그 문단의 그림은 글줄 흐름을 따라 놓이고(좁은 칸에서는 이미 차례로 아래에
/// 놓인다), 높이 측정도 글줄과 그림 흐름으로 한다. 쌓기를 더하면 같은 이동을
/// 두 번 하거나 행을 이중으로 키운다.
pub(crate) fn cell_paragraph_no_overlap_square_stack(
    paragraphs: &[Paragraph],
    para_idx: usize,
    dpi: f64,
) -> Option<CellNoOverlapSquareStack> {
    let host = paragraphs.get(para_idx)?;
    if !host.text.trim().is_empty() {
        return None;
    }
    cell_no_overlap_square_stack(&host.controls, dpi)
}

/// 칸 한 문단의 어울림(Square) 그림이 '겹침 허용 안 함'이면 한컴은 뒤 그림을
/// 앞 그림과 겹치지 않게 그 아래로 내려 놓는다(그림 높이 간격으로 쌓이고,
/// 모자라면 칸이 늘어난다). 그림 배치·칸 세로 정렬·칸 높이 측정이 이 한 결과를
/// 같이 써야 쌓인 범위가 장부마다 갈리지 않는다.
///
/// 범위는 좁게 둔다: 글자처럼 취급 아님 + Square + 겹침 허용 안 함 그림만 쌓고,
/// 그 그림이 문단 기준 위쪽 정렬·문단/단 기준 왼쪽 정렬(오프셋만으로 자리가
/// 정해지는 형상)이 아니면 기존 경로에 남긴다(None). 실제로 내려간 그림이
/// 없어도 None 이다. 음수 세로 오프셋은 문단 원점 위로 나가지 않는다(배치가
/// 칸 안으로 묶는 것과 같다). 상자는 바깥 여백을 포함한다.
pub(crate) fn cell_no_overlap_square_stack(
    controls: &[Control],
    dpi: f64,
) -> Option<CellNoOverlapSquareStack> {
    struct StackBox {
        control_idx: usize,
        x0: i64,
        x1: i64,
        y: i64,
        outer_h: i64,
        visual_h: i64,
    }
    let mut boxes: Vec<StackBox> = Vec::new();
    let mut horz_rel_to = None;
    for (control_idx, control) in controls.iter().enumerate() {
        let Control::Picture(picture) = control else {
            continue;
        };
        let common = &picture.common;
        if common.treat_as_char
            || common.allow_overlap
            || !matches!(common.text_wrap, TextWrap::Square)
        {
            continue;
        }
        if !matches!(common.vert_rel_to, VertRelTo::Para)
            || !matches!(common.layout_vert_align(), VertAlign::Top)
            || !matches!(common.horz_rel_to, HorzRelTo::Para | HorzRelTo::Column)
            || !matches!(common.horz_align, HorzAlign::Left)
            || *horz_rel_to.get_or_insert(common.horz_rel_to) != common.horz_rel_to
        {
            return None;
        }
        let x0 = i64::from(signed_hwpunit(common.horizontal_offset));
        let outer_w = i64::from(signed_hwpunit(common.width))
            + i64::from(common.margin.left)
            + i64::from(common.margin.right);
        let visual_h = i64::from(signed_hwpunit(common.height));
        let outer_h = visual_h + i64::from(common.margin.top) + i64::from(common.margin.bottom);
        if outer_w <= 0 || visual_h <= 0 {
            return None;
        }
        boxes.push(StackBox {
            control_idx,
            x0,
            x1: x0 + outer_w,
            y: i64::from(signed_hwpunit(common.vertical_offset).max(0)),
            outer_h,
            visual_h: visual_h + i64::from(common.margin.top),
        });
    }
    if boxes.len() < 2 {
        return None;
    }
    let mut shifts = Vec::new();
    let mut bottom = 0i64;
    for index in 0..boxes.len() {
        let (placed, rest) = boxes.split_at_mut(index);
        let current = &mut rest[0];
        let original_y = current.y;
        // 앞 그림과 겹치면 그 그림 아래로 내리고, 내린 자리에서 다시 확인한다.
        while let Some(lower) = placed
            .iter()
            .filter(|prev| {
                current.x0 < prev.x1
                    && prev.x0 < current.x1
                    && current.y < prev.y + prev.outer_h
                    && prev.y < current.y + current.outer_h
            })
            .map(|prev| prev.y + prev.outer_h)
            .max()
        {
            current.y = lower;
        }
        if current.y > original_y {
            shifts.push((
                current.control_idx,
                hwpunit_to_px((current.y - original_y) as i32, dpi),
            ));
        }
        bottom = bottom.max(current.y + current.visual_h);
    }
    (!shifts.is_empty()).then(|| CellNoOverlapSquareStack {
        members: boxes.iter().map(|b| b.control_idx).collect(),
        shifts,
        bottom: hwpunit_to_px(bottom as i32, dpi),
    })
}

/// A single whitespace host line and its parallel flow pictures share an
/// origin, but the line and the picture band have separate fragment owners.
/// Explicit newlines, visible text, inline objects and distinct bands keep
/// their own line/anchor contracts.
pub(crate) fn parallel_cell_picture_band_height(para: &Paragraph, dpi: f64) -> Option<f64> {
    if !para.text.trim().is_empty()
        || para.text.contains(['\r', '\n'])
        || para.line_segs.len() > 1
        || !para.controls.iter().all(|control| {
            matches!(control,
                Control::Picture(picture) if picture.common.flow_with_text
                    && picture.common.text_wrap == TextWrap::Square
                    && picture.common.layout_vert_align() == VertAlign::Top
            )
        })
    {
        return None;
    }
    parallel_cell_float_band_height(&para.controls, dpi)
}

/// A reflowed empty block-table host shares its line origin with its tables.
/// Column definitions configure that flow; they do not create an extra line.
/// A following empty paragraph remains a separate line, as do text, fields,
/// TAC objects and stored line boxes.
///
/// [hwpx-cowork] 2026-12-01 K9e (mwu2xx 구역 3 표 114·136): 다음 문단 위끝 = max(줄 + 문단 아래 간격, 세로 오프셋 + 표)(줄 간격 계산 —
/// 본문 틀 길 host 뒤 흐름과 같은 규칙). 양수 세로 오프셋도 받는다(띠 = 오프셋 + 표). 반환은 아래 간격을 뺀 몫 — 부르는 쪽이 아래 간격을 따로
/// 더한다. 한/글 2022 칸 줄 기록: 표 114 칸 문단 0(안쪽 표 오프셋 1088·높이 13078, 아래 간격 1000) 다음 문단 = 14166.
/// 음수 오프셋은 실측이 없어 종전대로 받지 않는다.
pub(crate) fn reflow_block_table_host_occupied_height(
    para: &Paragraph,
    line_height: f64,
    table_height: f64,
    spacing_after: f64,
    dpi: f64,
) -> Option<f64> {
    if !crate::renderer::para_has_no_stored_line_segs(para) || !para.text.is_empty() {
        return None;
    }
    let mut offset_hu: Option<i32> = None;
    for control in &para.controls {
        match control {
            Control::Table(table)
                if !table.common.treat_as_char
                    && table.common.flow_with_text
                    && table.common.text_wrap == TextWrap::TopAndBottom
                    && table.common.vert_rel_to == VertRelTo::Para
                    && table.common.layout_vert_align() == VertAlign::Top
                    && signed_hwpunit(table.common.vertical_offset) >= 0 =>
            {
                let offset = signed_hwpunit(table.common.vertical_offset);
                offset_hu = Some(offset_hu.map_or(offset, |known: i32| known.min(offset)));
            }
            Control::ColumnDef(_) => {}
            _ => return None,
        }
    }
    let offset = crate::renderer::hwpunit_to_px(offset_hu?, dpi);
    Some(block_table_host_band_share(line_height, offset + table_height, spacing_after))
}

/// [hwpx-cowork] 2026-12-01 K9e: 자리차지 표 host 문단의 몫 = max(줄 + 문단 아래 간격, 띠 끝) − 아래 간격(부르는 쪽이 아래
/// 간격을 따로 더한다). `band_end` = 문단 위에서 잰 표 띠 끝(세로 오프셋 + 표 차지 높이). 측정(`height_measurer`)·칸 유닛(`cut.rs`)·칸 문단 원점
/// (`reflow_block_cell.rs` → 그리기 `sequential_nested_cell_layout`)이 이 셈 하나를 읽는다 — 한/글 2022 재저장 칸 줄 기록
/// mwu2xx 구역 3 표 114: 문단 1 = 14166 = 1088 + 13078(줄 800 + 간격 500 보다 띠가 큼), 표 136: 문단 2 = 22481.
pub(crate) fn block_table_host_band_share(line_height: f64, band_end: f64, spacing_after: f64) -> f64 {
    (line_height + spacing_after).max(band_end) - spacing_after
}

/// Literal whitespace after a paragraph-relative block object still owns a
/// text line. Its saved line slot follows the object's outer box; a zero-text
/// anchor owns only the object band. Inline, wrapping and multiple-object hosts
/// require their own composed text/object ordering.
pub(crate) fn block_table_trailing_whitespace_line_hu(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
) -> Option<i32> {
    if para.text.is_empty()
        || !para.text.chars().all(char::is_whitespace)
        || para.controls.len() != 1
        || !table.common.flow_with_text
        || !is_para_topbottom_float(&table.common)
        || table.common.layout_vert_align() != VertAlign::Top
        || signed_hwpunit(table.common.vertical_offset) != 0
        || para.control_text_positions().get(control_index).copied()? >= para.text.chars().count()
        || para.line_segs.len() != 1
    {
        return None;
    }
    let line = &para.line_segs[0];
    // 음수 줄간격도 원본 호스트의 다음 줄 전진에 포함된다.
    // 100% 미만 간격을 0으로 올리면 표 뒤 본문을 불필요하게 밀어낸다.
    let advance = line.line_height.checked_add(line.line_spacing)?;
    (line.line_height > 0
        && advance > 0
        && line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)
        .then_some(advance)
}

/// 첫 개체 뒤의 한 줄 공백도 실제 글줄이다. 빈 개체 앵커와 달리
/// 자리차지 표 뒤에서 자신의 줄 상자를 소비한다. 여러 줄·캡션·별도 앵커는
/// 각각의 기존 줄 구성과 개체 상자 계약을 유지한다.
pub(crate) fn whitespace_follows_block_table(para: &Paragraph) -> bool {
    let [Control::Table(table)] = para.controls.as_slice() else {
        return false;
    };
    !para.text.is_empty()
        && para.text.chars().all(char::is_whitespace)
        && !para.text.contains(['\r', '\n'])
        && para.char_offsets.len() == para.text.chars().count()
        && para.control_text_positions().first() == Some(&0)
        && is_para_topbottom_float(&table.common)
        && table.common.flow_with_text
        && table.common.layout_vert_align() == VertAlign::Top
        && table.common.vertical_offset == 0
        && table.caption.is_none()
}

/// 제한 없는 문단 기준 자리차지 개체는 셀 내용 clip 밖에서도 그린다.
/// 실제 개체 주소는 CellContext로 보존하며 부모 글줄의 clip은 유지한다.
pub(crate) fn unrestricted_cell_float(common: &CommonObjAttr) -> bool {
    !common.treat_as_char
        && !common.flow_with_text
        && common.text_wrap == TextWrap::TopAndBottom
        && common.vert_rel_to == VertRelTo::Para
}

/// The renderer defers visible TopAndBottom host text unless the saved lines
/// independently place that text above the object. A Square host remains an
/// opening text fragment. Reuse this ownership when converting a line origin
/// to the paragraph origin before leading space.
pub(crate) fn partial_table_defers_visible_host(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
) -> bool {
    !table.common.treat_as_char
        // [hwpx-cowork] 2026-11-26 R8T: 옆 줄 조각이 없는 어울림 표도 앵커 줄을 끝 조각 뒤로 미룬다(`para_table_pushes_host_line`).
        && para_table_pushes_host_line(para, table)
        && table.layout_page_break() == TablePageBreak::RowBreak
        // [hwpx-cowork] 2026-11-24 저장 줄 없는 공백뿐 host 도 글 있는 host(`para_float_host_has_text`).
        // [hwpx-cowork] 2026-11-26 R8T: 옆 줄 조각이 없는 어울림 표는 공백 줄도 글줄로 민다(끝 조각 뒤) — 한/글 2022 는 공백 줄도
        // 글줄과 같게 놓는다(회귀 W 본문·다단 tbl SQUARE straddle 공백 host: 공백 줄 17799, 다음 문단 19779). 통째로 놓인 표의 공백
        // host 는 이 술어를 쓰지 않는다(그 줄은 표 항목이 이미 센다 — `para_float_host_has_text` 는 그대로).
        && (para_float_host_has_text(para)
            || (square_float_leaves_no_line_slice(para, table)
                && para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}')))
        && !super::layout::stored_host_lines_precede_float(para, table, control_index)
}

pub(crate) fn partial_table_opening_host_owns_lead(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
    host_was_emitted: bool,
) -> bool {
    !host_was_emitted
        && !table.common.treat_as_char
        && !partial_table_defers_visible_host(para, table, control_index)
        && para.text.chars().any(|c| c > '\u{001f}' && c != '\u{fffc}')
}

/// 조정 가능한 재조판 표는 셀의 선언 최소 높이와 현재 내용으로 행을 구성한다.
/// 단일 행도 개체의 이전 바깥 높이를 최소값으로 다시 받으면 줄 수가 줄어든 뒤
/// 빈 공간과 Center 이동이 남는다. 보호·noAdjust·저장 줄 표는 원래 프레임을 쓴다.
pub(crate) fn reflow_table_uses_row_height_constraints(table: &Table) -> bool {
    !table.common.treat_as_char
        && !table.common.size_protect
        && table.raw_table_record_attr & 0x08 == 0
        && table.row_count > 0
        && !table.cells.is_empty()
        && table.cells.iter().all(|cell| {
            !cell.paragraphs.is_empty()
                && cell
                    .paragraphs
                    .iter()
                    .all(crate::renderer::para_has_no_stored_line_segs)
        })
}

/// 부모의 중첩 표 예약도 자식 행 배치와 같은 최소 높이 소유자를 사용한다.
/// 재조판 행이 이미 셀 선언과 내용을 담았다면 옛 개체 상자로 다시 늘리지 않는다.
pub(crate) fn table_body_height_with_declared_floor(table: &Table, measured: f64, dpi: f64) -> f64 {
    // [hwpx-cowork]. 한/글 2022 크기 보호 격자의 9300HU는 행 자체가 소유한다.
    if reflow_table_uses_row_height_constraints(table) || table.protected_plain_grid_rows().is_some() {
        measured
    } else {
        measured.max(crate::renderer::hwpunit_to_px(
            table.common.height as i32,
            dpi,
        ))
    }
}


/// 자리차지 개체가 흐름에 추가하는 문단 기준 앞 공간.
/// 음수 오프셋은 앞 공간을 만들지 않는다. 셀의 가운데 정렬도 이 점유 프레임을
/// 소비하므로 음수 저장값을 별도의 정렬 이동으로 다시 적용하지 않는다.
pub(crate) fn topbottom_flow_vertical_offset_hu(common: &CommonObjAttr) -> i32 {
    signed_hwpunit(common.vertical_offset).max(0)
}

/// [hwpx-cowork] 2026-11-26 R8C-2: 칸·글상자 목록의 문단 기준 개체가 걸리는 줄을 위아래 개체처럼 **아래로 미는가**.
/// 위아래(`TopAndBottom`)는 늘, 어울림(Square·Tight·Through)은 글이 흐를 쪽(`text_flow`)에 남은 폭이 최소 줄 조각
/// 1440HU 보다 작을 때. `reference_width_hu` = 목록(칸·글상자) 안쪽 폭, 가로 자리는
/// `HeightMeasurer::object_horizontal_band`(단·문단 기준이 아니면 자리를 모름 — 막는다고 본다).
/// 한/글 2022 값 r8csq: 옆 자리 없는 어울림 그림(폭 = 안쪽 폭) 오프셋 3000 은 칸·글상자 모두 줄 0·7000·8980(위아래와 같음),
/// 옆 자리 있는 어울림(남은 폭 22000)은 걸린 줄이 옆(x 20000)으로.
pub(crate) fn list_object_blocks_lines(common: &CommonObjAttr, reference_width_hu: i64) -> bool {
    if common.treat_as_char || !common.flow_with_text || common.vert_rel_to != VertRelTo::Para {
        return false;
    }
    match common.text_wrap {
        TextWrap::TopAndBottom => true,
        TextWrap::Square | TextWrap::Tight | TextWrap::Through => {
            const MIN_SIDE_HU: i64 = 1440;
            let (left, right, _) =
                crate::renderer::height_measurer::HeightMeasurer::object_horizontal_band(common, reference_width_hu, 0.0);
            let room_left = left.max(0);
            let room_right = (reference_width_hu - right).max(0);
            let room = match common.text_flow {
                crate::model::shape::TextFlow::LeftOnly => room_left,
                crate::model::shape::TextFlow::RightOnly => room_right,
                crate::model::shape::TextFlow::BothSides | crate::model::shape::TextFlow::LargestOnly => {
                    room_left.max(room_right)
                }
            };
            room < MIN_SIDE_HU
        }
        _ => false,
    }
}

/// A non-overlapping, paragraph-flow table's top caption belongs to the
/// occupied outer box. A negative offset cannot move that caption before
/// the accepted flow origin while only the table body is checked for overlap.
pub(crate) fn captioned_table_flow_vertical_offset_hu(table: &Table) -> i32 {
    let common = &table.common;
    if !common.treat_as_char
        && common.flow_with_text
        && !common.allow_overlap
        && common.text_wrap == TextWrap::TopAndBottom
        && common.vert_rel_to == VertRelTo::Para
        && common.layout_vert_align() == VertAlign::Top
        && table
            .caption
            .as_ref()
            .is_some_and(|caption| caption.direction == crate::model::shape::CaptionDirection::Top)
    {
        topbottom_flow_vertical_offset_hu(common)
    } else {
        signed_hwpunit(common.vertical_offset)
    }
}

/// A saved empty line after co-anchored, non-overlapping pictures closes the
/// continuation band. Pictures that fit the opening frame stay there even if
/// an earlier sibling was deferred. The original control indices remain owners.
#[derive(Debug, Clone)]
pub(crate) struct StoredPartitionedPictureCellFlow {
    pub controls: Vec<(usize, i32)>,
    pub opening_count: usize,
    pub opening_slack_hu: i32,
    pub closing_line_height_hu: i32,
}

impl StoredPartitionedPictureCellFlow {
    pub fn content_height_hu(&self) -> i32 {
        self.controls.iter().map(|(_, height)| height).sum::<i32>()
            + self.opening_slack_hu
            + self.closing_line_height_hu
    }
}

pub(crate) fn stored_partitioned_picture_cell_flow(
    cell: &crate::model::table::Cell,
    table: &Table,
) -> Option<StoredPartitionedPictureCellFlow> {
    use crate::model::paragraph::LineSeg;
    if table.common.treat_as_char
        || table.layout_page_break() == TablePageBreak::None
        || table.cell_spacing != 0
        || table.col_count != 1
        || cell.row_span != 1
        || cell.row + 1 != table.row_count
        || cell.dirty_flag
        || cell.text_direction != 0
    {
        return None;
    }
    let [para] = cell.paragraphs.as_slice() else {
        return None;
    };
    let [line] = para.line_segs.as_slice() else {
        return None;
    };
    if !para.text.is_empty()
        || para.empty_control_stream_position(0).is_none()
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || para.column_type != crate::model::paragraph::ColumnBreakType::None
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.vertical_pos <= 0
        || line.line_height <= 0
        || line.segment_width <= 0
        || para.controls.len() < 2
    {
        return None;
    }
    let mut pictures = Vec::new();
    let mut intersection_left = i32::MIN;
    let mut intersection_right = i32::MAX;
    let mut total = 0_i32;
    for (index, control) in para.controls.iter().enumerate() {
        let Control::Picture(picture) = control else {
            return None;
        };
        let common = &picture.common;
        let height = signed_hwpunit(common.height);
        let width = signed_hwpunit(common.width);
        if common.treat_as_char
            || !common.flow_with_text
            || common.allow_overlap
            || common.text_wrap != TextWrap::TopAndBottom
            || common.vert_rel_to != VertRelTo::Para
            || common.layout_vert_align() != VertAlign::Top
            || common.horz_rel_to != HorzRelTo::Column
            || common.horz_align != HorzAlign::Left
            || signed_hwpunit(common.vertical_offset) > 0
            || common.margin.top != 0
            || common.margin.bottom != 0
            || picture.caption.is_some()
            || picture.shape_attr.rotation_angle.rem_euclid(360) != 0
            || height <= 0
            || width <= 0
        {
            return None;
        }
        let x = signed_hwpunit(common.horizontal_offset);
        intersection_left = intersection_left.max(x);
        intersection_right = intersection_right.min(x.checked_add(width)?);
        total = total.checked_add(height)?;
        pictures.push((index, height));
    }
    if intersection_left >= intersection_right {
        return None;
    }
    let consumed = total.checked_sub(line.vertical_pos)?;
    if consumed <= 0 {
        return None;
    }
    let previous_rows: i32 = table
        .cells
        .iter()
        .filter(|other| other.row < cell.row)
        .try_fold(0_i32, |sum, other| {
            (other.row_span == 1 && signed_hwpunit(other.height) > 0)
                .then(|| sum.checked_add(signed_hwpunit(other.height)))
                .flatten()
        })?;
    let opening_content = signed_hwpunit(table.common.height)
        .checked_sub(previous_rows)?
        .checked_sub(cell.effective_vertical_padding_hu(&table.padding))?;
    if opening_content < consumed {
        return None;
    }
    let mut remaining = opening_content;
    let mut opening = Vec::new();
    let mut deferred = Vec::new();
    for picture in pictures {
        if picture.1 <= remaining {
            remaining -= picture.1;
            opening.push(picture);
        } else {
            deferred.push(picture);
        }
    }
    // Authenticate the packing with the independently stored closing-line
    // origin. A stale declaration or manually edited source must not invent
    // a page owner merely because one picture happens to fit.
    if opening.is_empty()
        || deferred.is_empty()
        || opening.iter().map(|(_, height)| height).sum::<i32>() != consumed
        || deferred.iter().map(|(_, height)| height).sum::<i32>() != line.vertical_pos
    {
        return None;
    }
    let opening_count = opening.len();
    opening.extend(deferred);
    opening_content
        .checked_add(line.vertical_pos)?
        .checked_add(line.line_height)?;
    Some(StoredPartitionedPictureCellFlow {
        controls: opening,
        opening_count,
        opening_slack_hu: remaining,
        closing_line_height_hu: line.line_height,
    })
}

/// 셀의 문단 기준 어울림 개체가 만드는 흐름 프레임의 앞 공간.
/// 흐름과 함께 이동하는 그림의 음수 오프셋은 앞 공간을 만들지 않는다.
/// 측정에서 양수 부분만 예약한 뒤 출력에서 음수 변위를 다시 적용하면
/// 세로 정렬한 프레임과 그림 원점이 갈라진다. 배경·절대배치 개체의
/// 의도된 음수 변위는 그대로 보존한다.
pub(crate) fn cell_wrap_vertical_offset_hu(common: &CommonObjAttr) -> i32 {
    let offset = signed_hwpunit(common.vertical_offset);
    if !common.treat_as_char
        && common.flow_with_text
        && matches!(common.vert_rel_to, VertRelTo::Para)
        && matches!(
            common.text_wrap,
            TextWrap::Square | TextWrap::Tight | TextWrap::Through
        )
    {
        offset.max(0)
    } else {
        offset
    }
}

/// 위쪽 정렬 자리차지 도형의 잉크는 바깥 상자의 위 여백 안쪽에서 시작한다.
/// 조판의 점유 높이와 실제 도형·후속 본문 배치가 같은 값을 소비한다.
pub(crate) fn topbottom_shape_top_margin_hu(common: &CommonObjAttr) -> i32 {
    if !common.treat_as_char
        && common.text_wrap == TextWrap::TopAndBottom
        && matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
    {
        i32::from(common.margin.top)
    } else {
        0
    }
}

/// [#8399] 본문 줄 옆에 흐르는(어울림·Tight·Through) 비-TAC 도형.
///
/// 한/글은 이 도형의 위치 오프셋을 **바깥 여백 상자의 원점**으로 읽는다. 잉크는 여백만큼
/// 안쪽에서 시작하고(가로 #5808), 본문 줄은 바깥 상자 전체로 깎인다. 한/글 2024 실측
/// (60×20mm 글상자, 바깥 여백 283):
///
/// ```text
///   오프셋(용지)     잉크 왼쪽·위        깎인 줄
///   8504 · 13000    8787 · 13283       cs=17574 (= 0 + 283+17008+283)
///   36000 · 9922    36283 · 10205      sw=27496 (= 36000 − 본문 왼쪽 8504)
/// ```
///
/// Tight·Through 글상자도 한/글은 Square 로 저장하고 같은 자리에 그린다. 그림은 오프셋이
/// 잉크 원점이다(#3821) — 이 규칙은 도형에만 적용한다.
pub(crate) fn shape_wraps_beside_text(common: &CommonObjAttr) -> bool {
    !common.treat_as_char
        && matches!(
            common.text_wrap,
            TextWrap::Square | TextWrap::Tight | TextWrap::Through
        )
}

/// [#8399] 위쪽 정렬 어울림 도형의 잉크는 바깥 상자의 위 여백 안쪽에서 시작한다.
pub(crate) fn beside_shape_top_margin_hu(common: &CommonObjAttr) -> i32 {
    if shape_wraps_beside_text(common)
        && matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
    {
        i32::from(common.margin.top)
    } else {
        0
    }
}

/// 글 앞/뒤 도형도 위치 오프셋은 바깥 상자를 지정한다. 흐름을 깎지 않는
/// 것과 잉크 원점의 안쪽 여백은 독립적이다 (한컴 Print container-charts).
pub(crate) fn overlay_shape_margin_origin_hu(common: &CommonObjAttr) -> (i32, i32) {
    if common.treat_as_char
        || !matches!(
            common.text_wrap,
            TextWrap::InFrontOfText | TextWrap::BehindText
        )
    {
        return (0, 0);
    }
    (
        if matches!(common.horz_align, HorzAlign::Left | HorzAlign::Inside) {
            i32::from(common.margin.left)
        } else {
            0
        },
        if matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside) {
            i32::from(common.margin.top)
        } else {
            0
        },
    )
}

/// 원본 HWPX noAdjust 셀의 완전한 저장 줄 프레임이 점유하는 끝점.
/// 여백을 이미 계상하는 중첩/TAC의 relaxed-pad 경로에서 줄 사이 저장 공간을
/// 재사용한다. noAdjust 자체는 본문 표의 안 여백을 지울 근거가 아니다.
/// 빈 줄도 포함하며, 편집·재조판·개체·되감김은 이 계약의 입력으로 받지 않는다.
pub(crate) fn stored_hwpx_no_adjust_cell_content_end(
    cell: &crate::model::table::Cell,
    table: &Table,
    dpi: f64,
    hwpx_stored: bool,
    session_edited: bool,
    text_reflowed: bool,
    padding_in_stored_frame: bool,
) -> Option<f64> {
    if !padding_in_stored_frame
        || !hwpx_stored
        || session_edited
        || text_reflowed
        || table.raw_table_record_attr & 0x08 == 0
        || cell.text_direction != 0
        || cell.paragraphs.is_empty()
    {
        return None;
    }
    let mut previous = None;
    let mut end = 0i64;
    for (pi, para) in cell.paragraphs.iter().enumerate() {
        if !para.controls.is_empty() || para.line_segs.is_empty() {
            return None;
        }
        for (li, seg) in para.line_segs.iter().enumerate() {
            if seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || seg.vertical_pos < 0
                || seg.line_height <= 0
                || (previous.is_none() && seg.vertical_pos != 0)
                || (previous.is_some()
                    && (seg.is_first_line_of_page() || seg.is_first_line_of_column()))
                || previous.is_some_and(|pos| {
                    seg.vertical_pos < pos || (pi > 0 && li == 0 && seg.vertical_pos == pos)
                })
            {
                return None;
            }
            previous = Some(seg.vertical_pos);
            end = end.max(i64::from(seg.vertical_pos) + i64::from(seg.line_height));
        }
    }
    i32::try_from(end).ok().map(|hu| hwpunit_to_px(hu, dpi))
}

/// A complete inline cell can contain overlapping stored line boxes: a floating
/// decoration and an inline picture retain separate control owners without
/// occupying two successive picture-height bands. The enclosing object and the
/// final stored line must independently close the same padded frame.
#[derive(Debug, Clone, Copy)]
pub(crate) struct StoredInlineContentFrame {
    pub content_height_hu: i32,
    pub body_height_hu: i32,
}

pub(crate) fn stored_inline_content_frame(
    cell: &crate::model::table::Cell,
    table: &Table,
) -> Option<StoredInlineContentFrame> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    use crate::model::shape::SizeCriterion;
    if !table.common.treat_as_char
        || table.row_count != 1
        || table.col_count != 1
        || table.cells.len() != 1
        || table.caption.is_some()
        || table.common.width_criterion != SizeCriterion::Absolute
        || table.common.height_criterion != SizeCriterion::Absolute
        || cell.row_span != 1
        || cell.col_span != 1
        || cell.text_direction != 0
        || cell.paragraphs.is_empty()
        || !crate::renderer::cell_vpos_ladder_is_intact(&cell.paragraphs)
    {
        return None;
    }
    let pad = cell.effective_padding(&table.padding);
    if pad.top < 0 || pad.bottom < 0 {
        return None;
    }
    let mut previous_position = None;
    let mut content_end = 0_i32;
    for para in &cell.paragraphs {
        if para.column_type != ColumnBreakType::None
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || crate::renderer::para_has_no_stored_line_segs(para)
        {
            return None;
        }
        for line in &para.line_segs {
            if line.vertical_pos < 0
                || line.line_height <= 0
                || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || previous_position.is_some_and(|previous| line.vertical_pos < previous)
            {
                return None;
            }
            previous_position = Some(line.vertical_pos);
            content_end = content_end.max(line.vertical_pos.checked_add(line.line_height)?);
        }
    }
    let body_height = content_end
        .checked_add(i32::from(pad.top))?
        .checked_add(i32::from(pad.bottom))?;
    if body_height <= 0 || body_height != signed_hwpunit(table.common.height) {
        return None;
    }
    let mut has_inline_picture = false;
    for para in &cell.paragraphs {
        let owners = stored_control_line_indices(para)?;
        for (control, owner) in para.controls.iter().zip(owners) {
            let (common, height) = match control {
                Control::Picture(picture) if picture.caption.is_none() => {
                    let (_, height) = picture_flow_frame_size_hu(picture);
                    has_inline_picture |= picture.common.treat_as_char;
                    (&picture.common, height)
                }
                Control::Shape(shape) if !shape.common().treat_as_char => {
                    (shape.common(), signed_hwpunit(shape.common().height))
                }
                _ => return None,
            };
            if height <= 0
                || signed_hwpunit(common.width) <= 0
                || common.width_criterion != SizeCriterion::Absolute
                || common.height_criterion != SizeCriterion::Absolute
            {
                return None;
            }
            let object_end = if common.treat_as_char {
                let owner = para.line_segs.get(owner)?;
                let occupied_height = height
                    .checked_add(i32::from(common.margin.top))?
                    .checked_add(i32::from(common.margin.bottom))?;
                if occupied_height > owner.line_height {
                    return None;
                }
                owner.vertical_pos.checked_add(occupied_height)?
            } else {
                if common.vert_rel_to != VertRelTo::Para
                    || common.layout_vert_align() != VertAlign::Top
                    || !matches!(
                        common.text_wrap,
                        TextWrap::BehindText | TextWrap::InFrontOfText
                    )
                {
                    return None;
                }
                let top = para
                    .line_segs
                    .first()?
                    .vertical_pos
                    .checked_add(signed_hwpunit(common.vertical_offset))?;
                if top < 0 {
                    return None;
                }
                top.checked_add(height)?
            };
            if object_end > content_end {
                return None;
            }
        }
    }
    has_inline_picture.then_some(StoredInlineContentFrame {
        content_height_hu: content_end,
        body_height_hu: body_height,
    })
}

/// A paragraph-relative Square float starts at the empty paragraph's origin,
/// not after its anchor line. Center/Bottom alignment consumes the union of
/// that line and the picture boxes, including their negative top extents.
fn stored_empty_square_picture_cell_frame(
    cell: &crate::model::table::Cell,
) -> Option<StoredEmptyPictureCellFrame> {
    use crate::model::paragraph::LineSeg;
    use crate::model::table::VerticalAlign;
    if cell.dirty_flag
        || cell.text_direction != 0
        || !matches!(
            cell.vertical_align,
            VerticalAlign::Center | VerticalAlign::Bottom
        )
    {
        return None;
    }
    let [para] = cell.paragraphs.as_slice() else {
        return None;
    };
    let [line] = para.line_segs.as_slice() else {
        return None;
    };
    // HWPX colPr also sets MultiColumn in the HWP5-compatible IR header.
    // It configures this stored anchor; explicit page/column/section breaks
    // still prevent one uninterrupted picture frame.
    if !para.text.is_empty()
        || !matches!(
            para.column_type,
            crate::model::paragraph::ColumnBreakType::None
                | crate::model::paragraph::ColumnBreakType::MultiColumn
        )
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || para.controls.is_empty()
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.vertical_pos != 0
        || line.line_height <= 0
    {
        return None;
    }
    let mut top = 0_i32;
    let mut bottom = line.line_height;
    let mut has_picture = false;
    for control in &para.controls {
        // Frame settings do not occupy a line or a picture box. Keep them
        // outside the occupied union, as for an object-only table anchor.
        if matches!(control, Control::SectionDef(_) | Control::ColumnDef(_)) {
            continue;
        }
        let Control::Picture(picture) = control else {
            return None;
        };
        let common = &picture.common;
        let height = signed_hwpunit(common.height);
        if common.treat_as_char
            || !common.flow_with_text
            || common.text_wrap != TextWrap::Square
            || common.vert_rel_to != VertRelTo::Para
            || common.layout_vert_align() != VertAlign::Top
            || common.margin.top != 0
            || common.margin.bottom != 0
            || picture.caption.is_some()
            || picture.shape_attr.rotation_angle.rem_euclid(360) != 0
            || height <= 0
        {
            return None;
        }
        let offset = signed_hwpunit(common.vertical_offset);
        top = top.min(offset);
        bottom = bottom.max(offset.checked_add(height)?);
        has_picture = true;
    }
    if !has_picture {
        return None;
    }
    let origin = top.checked_neg()?;
    Some(StoredEmptyPictureCellFrame {
        line_offset_hu: origin,
        picture_band_origin_hu: origin,
        content_height_hu: bottom.checked_sub(top)?,
    })
}

/// 빈 그림 앵커와 뒤 문단의 저장 위치가 함께 증명하는 셀 내용 끝점.
/// 다음 문단이 그림 바닥 뒤에서 시작하면 그 전진량에 그림이 이미 포함된다.
/// 편집·합성 줄·겹침 허용 그림·다른 개체가 있으면 이 원본 흐름을 사용하지 않는다.
pub(crate) fn stored_picture_cell_content_end_hu(cell: &crate::model::table::Cell) -> Option<i32> {
    stored_picture_cell_flow(cell).map(|flow| flow.content_end_hu)
}

pub(crate) struct StoredPictureCellFlow {
    pub paragraph_origins_hu: Vec<i32>,
    pub control_offsets_hu: Vec<Vec<i32>>,
    pub initial_offset_hu: i32,
    pub content_end_hu: i32,
}

impl StoredPictureCellFlow {
    pub fn picture_start_hu(&self, paragraph: usize, control: usize) -> i32 {
        self.paragraph_origins_hu[paragraph]
            + if paragraph == 0 {
                0
            } else {
                self.initial_offset_hu
            }
            + self.control_offsets_hu[paragraph][control]
    }

    pub fn line_start_hu(&self, paragraph: usize, stored_position: i32) -> i32 {
        stored_position
            + if paragraph == 0 {
                0
            } else {
                self.initial_offset_hu
            }
    }
}

pub(crate) fn stored_picture_cell_flow(
    cell: &crate::model::table::Cell,
) -> Option<StoredPictureCellFlow> {
    use crate::model::paragraph::LineSeg;
    if cell.text_direction != 0 || cell.dirty_flag || cell.paragraphs.is_empty() {
        return None;
    }
    let mut end = 0;
    let mut has_picture = false;
    let mut origins = Vec::new();
    let mut offsets = Vec::new();
    let mut initial_offset = 0;
    for (index, para) in cell.paragraphs.iter().enumerate() {
        let [line] = para.line_segs.as_slice() else {
            return None;
        };
        if !para.text.trim().is_empty()
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || para.column_type != crate::model::paragraph::ColumnBreakType::None
            || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || line.line_height <= 0
            || line.vertical_pos < end
            || (index == 0 && line.vertical_pos != 0)
        {
            return None;
        }
        // 저장 줄이 직전 그림 끝에서 첫 그림의 전체 띠만큼 전진했다면
        // 그 줄은 첫 그림 뒤의 앵커다. 그림에 그 전진량을 다시 얹지 않는다.
        let first_band = para.controls.first().and_then(|control| {
            let Control::Picture(picture) = control else {
                return None;
            };
            signed_hwpunit(picture.common.vertical_offset)
                .checked_add(signed_hwpunit(picture.common.height))
        });
        let origin = if index > 0
            && first_band
                .is_some_and(|band| band > 0 && end.checked_add(band) == Some(line.vertical_pos))
        {
            end
        } else {
            line.vertical_pos
        };
        origins.push(origin);
        end = line.vertical_pos.checked_add(line.line_height)?;
        let mut control_offsets = Vec::new();
        let mut picture_end = i32::MIN;
        for (control_index, control) in para.controls.iter().enumerate() {
            let Control::Picture(picture) = control else {
                return None;
            };
            let common = &picture.common;
            if !is_para_topbottom_float(common)
                || !common.flow_with_text
                || common.allow_overlap
                || common.layout_vert_align() != VertAlign::Top
                || picture.caption.is_some()
                || common.margin.top != 0
                || common.margin.bottom != 0
                || signed_hwpunit(common.height) <= 0
            {
                return None;
            }
            let offset = signed_hwpunit(common.vertical_offset).max(picture_end);
            if index == 0 && control_index == 0 {
                initial_offset = offset.min(0);
            }
            control_offsets.push(offset);
            picture_end = offset.checked_add(signed_hwpunit(common.height))?;
            // 칸 위로 완전히 이탈한 저장 오프셋은 정상 그림 사다리의 근거가 아니다.
            // 기존 배치의 이탈 오프셋 판정을 그대로 사용한다.
            if origin.checked_add(picture_end)? <= 0 {
                return None;
            }
            has_picture = true;
            end = end.max(origin.checked_add(picture_end)?);
        }
        offsets.push(control_offsets);
    }
    has_picture.then_some(StoredPictureCellFlow {
        paragraph_origins_hu: origins,
        control_offsets_hu: offsets,
        initial_offset_hu: initial_offset,
        content_end_hu: end,
    })
}

/// 내용 유닛을 소비하지 않는 시작 행의 물리 공간과 이어받는 행의 요구 높이.
#[derive(Debug, Clone, Copy)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct StoredEmptyOpeningRowFrame {
    pub opening_height: f64,
    pub continuation_height: f64,
}

/// 앞 내용이 모두 끝난 행도 두 저장 상자 사이에 빈 물리 잔여를 남길 수 있다.
/// 내용 컷과 첫·다음 행 높이를 같은 원본 계획으로 보존한다.
#[derive(Debug, Clone)]
pub(crate) struct StoredCompletePrefixFrame {
    pub end_row: usize,
    pub opening_height: f64,
    pub last_row_height: f64,
    pub closing_row_height: f64,
    pub end_cut: Vec<usize>,
}

/// A source cut and the physical boxes on either side, closed independently
/// by the following paragraph's stored origin.
#[derive(Debug, Clone, Copy)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct StoredSingleCellRowFrames {
    pub opening_anchor_hu: i32,
    pub opening_table_top_hu: i32,
    pub opening_end: usize,
    pub opening_height: f64,
    pub closing_height: f64,
}

/// 빈 문단의 원본 어울림 형제 표가 공유하는 저장 호스트 프레임.
/// 음수 세로 오프셋은 같은 저장 줄에 놓인 형제의 별도 상단이 아니다.
/// 한컴 단일 속성 대조군에서 이를 0으로 바꿔도 전체 텍스트/그림 배치는 같다.
pub(crate) fn stored_square_sibling_outer_frame(para: &Paragraph) -> bool {
    if !para.text.trim().is_empty()
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || para.controls.len() < 2
        || !matches!(para.line_segs.as_slice(), [line]
            if line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                && line.vertical_pos > 0 && line.line_height > 0)
    {
        return false;
    }
    para.controls.iter().all(|control| {
        matches!(control, Control::Table(t)
        if !t.common.treat_as_char && t.common.flow_with_text
            && t.caption.is_none()
            && signed_hwpunit(t.common.width) > 0 && signed_hwpunit(t.common.height) > 0
            && t.layout_text_wrap() == TextWrap::Square // [hwpx-cowork] 2026-11-04 표 TIGHT/THROUGH = SQUARE
            && t.common.vert_rel_to == VertRelTo::Para
            && t.common.layout_vert_align() == VertAlign::Top
            && t.common.horz_rel_to == HorzRelTo::Column
            && t.common.horz_align == HorzAlign::Left
            && signed_hwpunit(t.common.horizontal_offset) >= 0
            && t.cells.iter().all(|cell| cell.paragraphs.iter().all(|p|
                !p.stored_text_partition_is_dirty() && !p.cell_format_vpos_dirty)))
    })
}

/// 빈 개체 앵커의 줄·흐름에 아무것도 더하지 않는 제어인가.
///
/// 구역·단 설정과, 쪽·종이 기준으로 떠 있는 그림·도형은 앵커 줄을 차지하지도
/// 그 줄 위치에 기대지도 않는다. 표 셀에 그림을 넣으면 그림이 표 문단의 형제
/// 제어로 붙는데(#1151), 이것 때문에 문단이 표 하나만 든 앵커가 아니게 되면
/// 표 바깥 여백 상자가 흐름에서 빠져 표와 뒤 문단이 여백만큼 올라간다.
pub(crate) fn control_leaves_table_anchor_empty(control: &Control) -> bool {
    match control {
        Control::SectionDef(_) | Control::ColumnDef(_) => true,
        Control::Picture(picture) => detached_from_anchor_line(&picture.common),
        Control::Shape(shape) => detached_from_anchor_line(shape.common()),
        _ => false,
    }
}

fn detached_from_anchor_line(common: &crate::model::shape::CommonObjAttr) -> bool {
    !common.treat_as_char && matches!(common.vert_rel_to, VertRelTo::Paper | VertRelTo::Page)
}

/// 자리차지하지 않는 표 하나만 든 폭0 저장 줄은 그 개체의 앵커다.
/// 이 문단의 줄 간격을 개체의 캡션 간격으로 사용하지 않는다.
pub(crate) fn object_only_saved_table_anchor(para: &Paragraph, table: &Table) -> bool {
    // Section and column settings do not add a visible object or a text line.
    // A natural zero-width anchor keeps that ownership at a positive source
    // before-space as well; its paragraph spacing is resolved separately.
    let allow_frame_settings = !para.stored_text_partition_is_dirty()
        && !para.cell_format_vpos_dirty
        && matches!(para.line_segs.as_slice(), [line]
            if line.vertical_pos >= 0
                && line.segment_width == 0
                && line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0);
    let mut objects = para.controls.iter().filter(|control| {
        !(allow_frame_settings
            && (matches!(control, Control::PageNumberPos(_))
                || control_leaves_table_anchor_empty(control)))
    });
    let only_table = matches!(objects.next(), Some(Control::Table(_))) && objects.next().is_none();
    !table.common.treat_as_char
        && is_para_topbottom_float(&table.common)
        && para.text.is_empty()
        && only_table
        && matches!(para.line_segs.as_slice(), [line] if line.segment_width == 0 && line.tag & 0x8000_0000 == 0)
}

pub(crate) fn block_table_caption_host_spacing_px(
    para: &Paragraph,
    table: &Table,
    dpi: f64,
) -> f64 {
    if object_only_saved_table_anchor(para, table)
        || textless_single_float_host(para, table)
        || saved_inline_sibling_owns_caption_host_line(para, table, dpi)
    {
        0.0
    } else {
        para.line_segs
            .first()
            .map_or(0.0, |line| hwpunit_to_px(line.line_spacing, dpi))
    }
}

/// [#8149] 글자 없이 문단 기준 자리차지 표 하나만 든 host 는 캡션 아래에 둘 글줄이 없다.
/// 저장 줄의 폭(`segment_width`)이 0 이 아니어도 같다 — 한글문서파일형식 30쪽 표 185 는 host
/// 줄 폭이 39628 인데 저장 사다리가 다음 host 줄을 `위 + 표 + 캡션 + 아래` 바닥(187.9px)에
/// 둔다. host 줄간격(600HU)을 캡션에 더하면 상자가 8.0px 길어져 뒤 표가 그만큼 내려갔다.
pub(crate) fn textless_single_float_host(para: &Paragraph, table: &Table) -> bool {
    !table.common.treat_as_char
        && is_para_topbottom_float(&table.common)
        && para.text.is_empty()
        && para
            .controls
            .iter()
            .filter(|control| !matches!(control, Control::SectionDef(_) | Control::ColumnDef(_)))
            .all(|control| matches!(control, Control::Table(t) if std::ptr::eq(t.as_ref(), table)))
}

/// 글 없는 host 에 자리차지 표 하나와 글자처럼 취급한 표만 있는지 본다. 앞의 표는 host 줄 위에
/// 상자를 차지하고 뒤의 표는 host 줄 안에 놓인다.
fn textless_float_host_ignoring_inline_tables(para: &Paragraph, table: &Table) -> bool {
    !table.common.treat_as_char
        && is_para_topbottom_float(&table.common)
        && para.text.is_empty()
        && para.controls.iter().all(|control| match control {
            Control::SectionDef(_) | Control::ColumnDef(_) | Control::Field(_) => true,
            Control::Table(t) => t.common.treat_as_char || std::ptr::eq(t.as_ref(), table),
            _ => false,
        })
}

/// 원본 한 줄의 높이와 캡션·여백이 인라인 형제의 상자를 정확히 닫으면
/// 그 줄의 후행 간격은 형제의 흐름에 속한다. 같은 앵커의 부동 캡션에 다시 붙이지 않는다.
fn saved_inline_sibling_owns_caption_host_line(para: &Paragraph, table: &Table, dpi: f64) -> bool {
    if table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || !para.text.is_empty()
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
    {
        return false;
    }
    let [line] = para.line_segs.as_slice() else {
        return false;
    };
    if line.line_height <= 0
        || line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
    {
        return false;
    }
    let Some(owner) = para.controls.iter().position(|control| {
        matches!(control, Control::Table(candidate) if std::ptr::eq(candidate.as_ref(), table))
    }) else { return false; };
    let Some(owner_line) = crate::renderer::layout::control_line_seg_index(para, owner) else {
        return false;
    };
    para.controls.iter().enumerate().any(|(index, control)| {
        let Control::Table(sibling) = control else {
            return false;
        };
        if !sibling.common.treat_as_char
            || crate::renderer::layout::control_line_seg_index(para, index) != Some(owner_line)
        {
            return false;
        }
        // [hwpx-cowork] 2026-12-23 새 길로 짠 표는 잰 캡션 높이를 읽는다.
        let seated = sibling.seat.get().map(|(_, extra)| i64::from(extra));
        let caption_hu = seated.unwrap_or_else(|| sibling.caption.as_ref().map_or(0_i64, |caption| {
            i64::from(crate::renderer::px_to_hwpunit(
                crate::renderer::composer::caption_height_px(&sibling.caption, dpi),
                dpi,
            )) + i64::from(caption.spacing)
        }));
        i64::from(line.line_height)
            == i64::from(sibling.seat_height())
                + caption_hu
                + i64::from(sibling.outer_margin_top)
                + i64::from(sibling.outer_margin_bottom)
    })
}

/// 선언 개체 높이와 바깥 위·아래 여백이 본문을 닫는 원본 표 프레임.
/// 폭0 앵커 줄은 표를 가리킬 뿐 위여백을 대신 점유하는 본문 글줄이 아니다.
/// 구역·단·쪽번호 설정은 이 앵커의 가시 내용을 늘리지 않는다.
pub(crate) fn stored_body_filling_rowbreak_frame(
    para: &Paragraph,
    table: &Table,
    body_height: f64,
    dpi: f64,
    hwpx_stored: bool,
    session_edited: bool,
) -> bool {
    if !hwpx_stored
        || session_edited
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.common.vert_rel_to != VertRelTo::Para
        || table.common.layout_vert_align() != VertAlign::Top
        || signed_hwpunit(table.common.vertical_offset) != 0
        || table.common.height == 0
        || table.common.height >= 0x8000_0000
        || table.outer_margin_top == 0
        || body_height <= 0.0
        || !para.text.is_empty()
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
    {
        return false;
    }
    let [line] = para.line_segs.as_slice() else {
        return false;
    };
    if line.vertical_pos != 0
        || line.segment_width != 0
        || line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || para
            .controls
            .iter()
            .filter(|ctrl| matches!(ctrl, Control::Table(_)))
            .count()
            != 1
        || para.controls.iter().any(|ctrl| {
            !matches!(
                ctrl,
                Control::Table(_)
                    | Control::SectionDef(_)
                    | Control::ColumnDef(_)
                    | Control::PageNumberPos(_)
            )
        })
    {
        return false;
    }
    let frame_hu = i64::from(table.common.height)
        + i64::from(table.outer_margin_top)
        + i64::from(table.outer_margin_bottom);
    // 용지 정규화와 단위 변환의 끝자리 차이는 원본 정수 단위에서 비교한다.
    // px 변환 뒤 2HU를 다시 비교하면 경계의 부동소수 오차로 동일성이 깨진다.
    let body_hu = (body_height * 7200.0 / dpi).round() as i64;
    (frame_hu - body_hu).abs() <= 2
}

/// 저장 TAC 줄과 그 줄 아래의 부동 표는 각각 별도의 바깥 프레임을 소유한다.
/// 빈 문자열만으로 줄이 비었다고 판단하지 않고 TAC의 외곽 band를 확인한다.
pub(crate) fn stored_inline_host_has_separate_float_frame(para: &Paragraph, table: &Table) -> bool {
    let [line] = para.line_segs.as_slice() else {
        return false;
    };
    if !para.text.is_empty()
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || line.vertical_pos < 0
        || line.line_height <= 0
        || line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || signed_hwpunit(table.common.vertical_offset) < line.line_height
    {
        return false;
    }
    let mut float_count = 0;
    let mut inline_band = None;
    for (index, control) in para.controls.iter().enumerate() {
        match control {
            Control::Table(inline) if inline.common.treat_as_char => {
                if crate::renderer::layout::control_line_seg_index(para, index) != Some(0) {
                    return false;
                }
                let band = i64::from(inline.seat_height())
                    + i64::from(inline.outer_margin_top)
                    + i64::from(inline.outer_margin_bottom);
                inline_band = Some(inline_band.map_or(band, |previous: i64| previous.max(band)));
            }
            Control::Table(_) => float_count += 1,
            Control::SectionDef(_) | Control::ColumnDef(_) | Control::PageNumberPos(_) => {}
            _ => return false,
        }
    }
    float_count == 1 && inline_band == Some(i64::from(line.line_height))
}

/// 바깥 여백은 셀 열 수와 무관하게 개체 프레임에 속한다.
/// 이미 결정된 배치 원점과 중첩 프레임은 호출자가 처리한다.
pub(crate) fn column_rowbreak_fragment_opens_outer_top(
    hwpx_stored: bool,
    native_host: Option<&Paragraph>,
    table: &Table,
    is_continuation: bool,
    start_row: usize,
    start_cut: &[usize],
    starts_at_column_top: bool,
) -> bool {
    let native_inline_frame =
        native_host.is_some_and(|para| stored_inline_host_has_separate_float_frame(para, table));
    // 빈 저장 앵커와 표제 아래에 열리는 표는 같은 개체 프레임이다.
    // 표제의 쪽나눔 유무는 Para 앵커가 소유하는 바깥 여백을 바꾸지 않는다.
    // 표제의 글줄 잉크와 표의 바깥 여백은 별도로 소유하며 캡션 간격도 별도로 계산한다.
    let native_object_frame =
        native_host.is_some_and(|para| stored_independent_table_frame_host(para, table));
    // 저장 앵커가 첫 글줄 안에서 시작하면 그 글줄이 표 위 여백을 이미 소유한다.
    // 독립된 본문 밴드 뒤에서 시작하는 앵커만 첫 조각과 다음 쪽에 여백을 연다.
    // [#5585] 이어받은 조각의 이 계약은 저장 HWPX 와 저장 쪽 나눔을 쓰는 HWP5 에 같다 —
    // 한글 2020 PDF 는 HWP5 문단 기준 표(148776468 pi=169·pi=121)의 이어받은 조각도 쪽
    // 머리에서 바깥 위 여백(140HU)만큼 내려 그리고, 다음 문단은 저장 vpos 그대로 그 아래에
    // 둔다. HWP5 의 첫 조각은 호스트 간격이 이미 위 여백을 소유하므로 넓히지 않는다
    // (넓히면 hwpspec 178→180쪽). [#7531] 위 행에서 내려온 병합 칸 한가운데서 이어지는
    // 조각도 같다 — 정본 코퍼스의 그런 조각 29건이 모두 여백을 열고(80168·86712·aift·
    // hwpx_sample2·deferred_takeplace 등), 한글 2020 으로 다시 뽑은 1371000-201200057
    // 정본도 병합 칸 안에서 이어지는 10·14·15쪽과 그렇지 않은 8쪽의 표 윗변이 같은 자리다.
    let para_anchor_below_first_line = native_inline_frame
        || native_host.is_some_and(|host| {
            object_only_saved_table_anchor(host, table)
                && host
                    .line_segs
                    .first()
                    .is_some_and(|line| line.vertical_pos >= line.line_height)
        });
    // [#7531] 글이 있는 한 줄 호스트에서 표가 그 글줄 아래(세로 오프셋 ≥ 줄 높이)에서
    // 시작하면 그 글줄은 표 위 여백을 소유하지 않는다 — 독립 밴드 뒤 앵커와 같다.
    // 한/글 2024 PDF(deferred_takeplace_fill_ahead 4·5쪽, 문단 기준 표)는 첫 조각과
    // 이어받는 조각 모두 바깥 위 여백 283HU 아래에 괘선을 그린다.
    // 1×1 RowBreak 쪽 조각은 #7095 의 별도 상자 계약이 여백을 소유하므로 제외한다
    // (1382000 16쪽 1×1 표: 정본은 여기서 여백을 다시 열지 않는다).
    let single_cell_frame = table.row_count == 1 && table.col_count == 1;
    let para_anchor_below_text_line = !single_cell_frame
        && native_host.is_some_and(|host| {
            let [line] = host.line_segs.as_slice() else {
                return false;
            };
            para_has_non_whitespace_text(host)
                && !host.stored_text_partition_is_dirty()
                && !host.cell_format_vpos_dirty
                && line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                && line.vertical_pos >= 0
                && line.line_height > 0
                && matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
                && signed_hwpunit(table.common.vertical_offset) >= line.line_height
        });
    (hwpx_stored || native_object_frame || native_inline_frame)
        && !table.common.treat_as_char
        // [hwpx-cowork] 2026-11-26 R8T3: 문단 기준 어울림 표의 조각도 같은 차지 상자(바깥 위 여백을 연 자리)에 놓인다 — 배치
        // 방식과 무관하게 바깥 여백을 차지 상자에 넣는다. 한/글 2022 회귀
        // 20261104 W 본문 tbl margin(여백 283) straddle: 자리차지(W-157c7187e754)와 어울림(W-622841c8b35c·W-f5e6f158a7b0)의 기대값이
        // 같다 — 0쪽 조각 위끝 849, 1쪽 136, 앵커 줄 18931, 다음 문단 20911(종전 어울림 845·132·18182·20163).
        // 옆 줄 조각이 남는 어울림 표는 저장 조각 규칙들이 이미 여백을 열어(회귀 B margin straddle 빈 host 재저장본 136)
        // 여기서 다시 열면 두 번이 된다 — 옆 조각 없는 꼴(`square_float_leaves_no_line_slice`)만 넣는다.
        && (is_para_topbottom_float(&table.common)
            || native_host.is_some_and(|host| {
                // [hwpx-cowork] 2026-11-27 R8T6: 옆 줄 조각이 남는 어울림 표도 같은 차지 상자다(R8T3 은 옆 조각 없는 꼴만 넣었다).
                square_para_float_frame(host, table)
                    && !empty_square_host_owns_fragment_outer_top(host, table)
            }))
        && (table.common.horz_rel_to == HorzRelTo::Column
            || (table.common.horz_rel_to == HorzRelTo::Para
                && table.common.vert_rel_to == VertRelTo::Para
                && (native_host.is_some_and(|host| object_only_saved_table_anchor(host, table))
                    || para_anchor_below_text_line
                    || ((hwpx_stored || is_continuation) && para_anchor_below_first_line))))
        && table.layout_page_break() == TablePageBreak::RowBreak
        && table.outer_margin_top > 0
        && ((!is_continuation && start_row == 0 && start_cut.is_empty())
            || (is_continuation
                && starts_at_column_top
                && (table.common.horz_rel_to == HorzRelTo::Column
                    || (native_host.is_some_and(|host| {
                        !host.stored_text_partition_is_dirty()
                            && !host.cell_format_vpos_dirty
                            && !host.line_segs.is_empty()
                    })))))
}

/// A paragraph-following front overlay still owns a physical RowBreak frame.
/// Its text wrapping policy does not remove the frame margins when its source
/// cells continue on another page. Fixed overlays and behind-text backgrounds
/// keep their separate placement contract.
pub(crate) fn paragraph_following_overlay_rowbreak_frame(table: &Table) -> bool {
    !table.common.treat_as_char
        && table.common.flow_with_text
        && table.common.vert_rel_to == VertRelTo::Para
        && table.common.text_wrap == TextWrap::InFrontOfText
        && table.layout_page_break() == TablePageBreak::RowBreak
}

/// A grid fragment closes its border frame before the column bottom. A text
/// slice inside one ordinary row does not reopen that lower physical band.
/// A captioned object's lower margin belongs after its terminal caption.
/// Footer/footnote capacity may already be narrower than the frame boundary.
pub(crate) fn column_rowbreak_grid_bottom_margin_px(
    opens_outer_frame: bool,
    table: &Table,
    is_continuation: bool,
    has_grid_boundary: bool,
    is_nonterminal: bool,
    dpi: f64,
) -> f64 {
    if opens_outer_frame
        && is_continuation
        && has_grid_boundary
        && is_nonterminal
        && table.caption.is_none()
    {
        hwpunit_to_px(table.outer_margin_bottom as i32, dpi)
    } else {
        0.0
    }
}

pub(crate) fn column_rowbreak_caption_outer_spacing_px(
    fragment_opens_outer_margin: bool,
    para: &Paragraph,
    table: &Table,
    dpi: f64,
) -> f64 {
    if fragment_opens_outer_margin
        && object_only_saved_table_anchor(para, table)
        && table.caption.as_ref().is_some_and(|caption| {
            matches!(
                caption.direction,
                crate::model::shape::CaptionDirection::Top
                    | crate::model::shape::CaptionDirection::Bottom
            )
        })
    {
        hwpunit_to_px(table.outer_margin_bottom as i32, dpi)
    } else {
        0.0
    }
}

/// 종료 표 조각 바로 뒤의 저장 문단은 조각의 물리 하단에서 시작할 수 있다.
/// 그 문단의 spacing_before는 이미 공유 경계에 반영되어 있으므로
/// 쪽 나눔과 실제 배치가 같은 값을 재사용해 중복 예약하지 않는다
/// (#7406, 39–40쪽; RowBreak 대조군 5쪽의 가시 본문도 같은 경계를 공유한다).
pub(crate) fn stored_after_partial_table_shared_spacing_px(
    stored_layout: bool,
    previous_is_partial_table: bool,
    para: &Paragraph,
    spacing_before: f64,
    flow_from_body_top: f64,
    dpi: f64,
) -> f64 {
    if !stored_layout
        || !previous_is_partial_table
        || spacing_before <= 0.0
        || !para.controls.is_empty()
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
    {
        return 0.0;
    }
    let Some(first) = para.line_segs.first() else {
        return 0.0;
    };
    if first.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0 {
        return 0.0;
    }
    let saved_top = hwpunit_to_px(first.vertical_pos, dpi);
    if saved_top > 0.0 && (saved_top - flow_from_body_top).abs() <= 1.0 {
        spacing_before
    } else {
        0.0
    }
}

/// 캡션이 있는 떠 있는 그림의 끝과 다음 저장 글줄의 시작이 일치할 수 있다.
/// 이 경우 다음 문단의 앞 간격은 그림·캡션 배치 경계에 이미 포함되어 있으므로
/// 다시 더하지 않는다.
pub(crate) fn stored_after_picture_caption_shared_spacing_px(
    stored_layout: bool,
    previous: Option<&Paragraph>,
    para: &Paragraph,
    spacing_before: f64,
    flow_from_body_top: f64,
    dpi: f64,
) -> f64 {
    if !stored_layout || spacing_before <= 0.0 {
        return 0.0;
    }
    let has_bottom_caption = previous.is_some_and(|previous| {
        previous.controls.iter().any(|control| {
            matches!(control,
                Control::Picture(picture)
                    if !picture.common.treat_as_char
                        && picture.common.text_wrap == TextWrap::TopAndBottom
                        && picture.caption.as_ref().is_some_and(|caption|
                            caption.direction == crate::model::shape::CaptionDirection::Bottom))
        })
    });
    if !has_bottom_caption {
        return 0.0;
    }
    let Some(first) = para.line_segs.first() else {
        return 0.0;
    };
    if first.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0 {
        return 0.0;
    }
    let saved_top = hwpunit_to_px(first.vertical_pos, dpi);
    if saved_top > 0.0 && (saved_top - flow_from_body_top).abs() <= 1.0 {
        spacing_before
    } else {
        0.0
    }
}

/// 다시 시작하는 뒤 문단이 선언된 개체 바깥 상자를 정확히 닫는다.
/// 사이의 저장된 빈 줄 사다리는 이 프레임에 속하며 별도 문단 전진이 아니다.
/// 이 원본 관계는 새 단의 개체 원점도 결정한다.
/// 원래 문단 기준 오프셋은 이월 전에 이미 소비됐다.
#[derive(Debug, Clone)]
pub(crate) struct StoredTableFrameWithGuides {
    pub guide_range: Range<usize>,
    pub top_hu: i32,
    pub bottom_hu: i32,
}

pub(crate) fn stored_table_frame_with_guides(
    paragraphs: &[Paragraph],
    host_index: usize,
    table: &Table,
) -> Option<StoredTableFrameWithGuides> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    let host = paragraphs.get(host_index)?;
    if !host.text.is_empty()
        || !matches!(host.controls.as_slice(), [Control::Table(_)])
        || host.column_type != ColumnBreakType::None
        || host.stored_text_partition_is_dirty()
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || table.common.vert_rel_to != VertRelTo::Para
        || table.common.horz_rel_to != HorzRelTo::Column
        || table.layout_page_break() != TablePageBreak::RowBreak
        || signed_hwpunit(table.common.vertical_offset) <= 0
        || table.common.height == 0
        || table.common.height > i32::MAX as u32
    {
        return None;
    }
    let [anchor] = host.line_segs.as_slice() else {
        return None;
    };
    if anchor.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0 || anchor.vertical_pos <= 0 {
        return None;
    }
    let top_hu = i32::from(table.outer_margin_top);
    let bottom_hu = i32::try_from(
        i64::from(top_hu) + i64::from(table.common.height) + i64::from(table.outer_margin_bottom),
    )
    .ok()?;
    let mut end = host_index + 1;
    let mut previous = anchor;
    while let Some(guide) = paragraphs.get(end) {
        if guide.para_shape_id != host.para_shape_id
            || !guide.text.is_empty()
            || !guide.controls.is_empty()
            || guide.column_type != ColumnBreakType::None
            || guide.stored_text_partition_is_dirty()
        {
            break;
        }
        let [line] = guide.line_segs.as_slice() else {
            return None;
        };
        if line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || previous.line_height.saturating_add(previous.line_spacing) <= 0
            || line.vertical_pos
                != previous
                    .vertical_pos
                    .checked_add(previous.line_height)?
                    .checked_add(previous.line_spacing)?
        {
            return None;
        }
        previous = line;
        end += 1;
    }
    if end == host_index + 1 {
        return None;
    }
    let successor = paragraphs.get(end)?;
    if successor.stored_text_partition_is_dirty() || successor.column_type != ColumnBreakType::None
    {
        return None;
    }
    let first = successor.line_segs.first()?;
    if first.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || first.vertical_pos != bottom_hu
        || first.vertical_pos >= anchor.vertical_pos
    {
        return None;
    }
    Some(StoredTableFrameWithGuides {
        guide_range: host_index + 1..end,
        top_hu,
        bottom_hu,
    })
}

/// [hwpx-cowork] A vertical caption belongs to the same saved object frame.
/// Automatic-number markers occupy the caption's text line, not another box.
fn stored_table_caption_extent_hu(table: &Table, dpi: f64) -> Option<f64> {
    use crate::model::{paragraph::LineSeg, shape::CaptionDirection};
    let Some(caption) = &table.caption else {
        return Some(0.0);
    };
    if !matches!(caption.direction, CaptionDirection::Top | CaptionDirection::Bottom)
        || caption.spacing < 0
        || caption.paragraphs.is_empty()
        || caption.paragraphs.iter().any(|para| {
            para.stored_text_partition_is_dirty()
                || para.cell_format_vpos_dirty
                || !para.controls.iter().all(super::composer::control_is_width_neutral_marker)
                || para.line_segs.is_empty()
                || para.line_segs.iter().any(|line| {
                    line.line_height <= 0 || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                })
        })
    {
        return None;
    }
    let height = super::composer::caption_height_px(&table.caption, dpi);
    (height > 0.0 && height.is_finite() && dpi.is_finite() && dpi > 0.0)
        .then_some(height * 7200.0 / dpi + f64::from(caption.spacing))
}

/// 글줄의 컨트롤은 그 원시 UTF-16 위치가 속한 저장 줄을 앵커로 사용한다.
/// 전체 표 높이와 바깥여백이 뒤 문단의 저장 원점을 정확히 닫는 경우만
/// 원점을 확정한다. 편집·재조판은 호출자가 분리한다.
pub(crate) fn stored_visible_control_table_frame(
    host: &Paragraph,
    successor: &Paragraph,
    control_index: usize,
    table: &Table,
    measured_height: f64,
    frame_vpos: i32,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    use crate::model::paragraph::LineSeg;
    // A full-width Square table cannot leave a side text lane. Its saved
    // successor may authenticate the same closed vertical frame as a
    // TopAndBottom table, while narrow wrapping tables keep their lanes.
    let full_width_square = !table.common.treat_as_char
        && table.layout_text_wrap() == TextWrap::Square
        && table.common.vert_rel_to == VertRelTo::Para
        && table.layout_page_break() == TablePageBreak::RowBreak
        && matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
        && signed_hwpunit(table.common.horizontal_offset) == 0
        && table.caption.is_none()
        && !host.line_segs.is_empty()
        && host.line_segs.iter().all(|line| {
            line.segment_width > 0 && i64::from(table.common.width) >= i64::from(line.segment_width)
        });
    let valid = |para: &Paragraph| {
        !para.stored_text_partition_is_dirty()
            && !para.line_segs.is_empty()
            && para
                .line_segs
                .iter()
                .all(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)
            && para.line_segs.windows(2).all(|pair| {
                pair[1].text_start > pair[0].text_start
                    && pair[1].vertical_pos > pair[0].vertical_pos
            })
    };
    if !valid(host)
        || !valid(successor)
        || host.cell_format_vpos_dirty
        || successor.cell_format_vpos_dirty
        || host.text.trim().is_empty()
        || host.controls.len() != 1
        || !matches!(host.controls.first(), Some(Control::Table(_)))
        || !table.common.flow_with_text
        || !(is_para_topbottom_float(&table.common) || full_width_square)
        // [hwpx-cowork] Horizontal paragraph/column anchoring does not alter
        // this exact vertical closure. A whole unbreakable table also owns it,
        // including when the preceding paragraph continued from another page.
        || !matches!(table.common.horz_rel_to, HorzRelTo::Column | HorzRelTo::Para)
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || signed_hwpunit(table.common.vertical_offset) <= 0
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak | TablePageBreak::None)
        || table.common.height == 0
        || table.common.height > i32::MAX as u32
        || !measured_height.is_finite()
        || !dpi.is_finite()
        || dpi <= 0.0
    {
        return None;
    }
    let measured_extent = (measured_height * 7200.0 / dpi).round();
    let declared_extent = f64::from(table.common.height) + stored_table_caption_extent_hu(table, dpi)?;
    if measured_extent != declared_extent.round() {
        return None;
    }
    let line_index = *stored_control_line_indices(host)?.get(control_index)?;
    let anchor = host.line_segs.get(line_index)?.vertical_pos;
    let top = i64::from(anchor)
        + i64::from(signed_hwpunit(table.common.vertical_offset))
        + i64::from(table.outer_margin_top);
    let bottom = top + measured_extent as i64 + i64::from(table.outer_margin_bottom);
    let host_end = host
        .line_segs
        .iter()
        .map(|line| i64::from(line.vertical_pos) + i64::from(line.line_height))
        .max()?;
    // 남은 호스트 글줄과 표가 겹치지 않는 독립 저장 프레임이어야 한다.
    if anchor < frame_vpos
        || top < host_end
        || bottom != i64::from(successor.line_segs.first()?.vertical_pos)
    {
        return None;
    }
    let px = |value: i64| (value - i64::from(frame_vpos)) as f64 * dpi / 7200.0;
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::NextLine,
        anchor_y: px(i64::from(anchor)),
        // [hwpx-cowork] Text, table and its successor consume the same closed
        // frame. Trimming an earlier blank paragraph cannot move only the table;
        // the full successor origin already includes the host's after-spacing.
        stored_host_origin: Some(px(i64::from(host.line_segs.first()?.vertical_pos))),
        stored_successor_line_origin: Some(px(bottom)),
        table_left: None,
        table_top: px(top),
        occupied_bottom: px(bottom),
    })
}

/// A saved TAC line can close the preceding float's complete outer frame
/// at the column origin inside the same control-only host. Its height belongs
/// to the TAC, while its start closes the zero-offset float's full outer box.
/// A float offset after the TAC is a different ordering, not this frame.
pub(crate) fn stored_float_frame_before_tac_line(
    host: &Paragraph,
    control_index: usize,
    table: &Table,
    measured_height: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    use crate::model::paragraph::LineSeg;
    host.empty_control_stream_position(control_index)?;
    let [line] = host.line_segs.as_slice() else {
        return None;
    };
    let [Control::Table(a), Control::Table(b)] = host.controls.as_slice() else {
        return None;
    };
    let tac = if std::ptr::eq(a.as_ref(), table) {
        b
    } else if std::ptr::eq(b.as_ref(), table) {
        a
    } else {
        return None;
    };
    let offset = signed_hwpunit(table.common.vertical_offset);
    if host.stored_text_partition_is_dirty()
        || host.cell_format_vpos_dirty
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || table.common.treat_as_char
        || !tac.common.treat_as_char
        || !table.common.flow_with_text
        || !is_para_topbottom_float(&table.common)
        || table.common.vert_rel_to != VertRelTo::Para
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || table.caption.is_some()
        || tac.caption.is_some()
        || offset != 0
        || table.common.height == 0
        || table.common.height > i32::MAX as u32
        || !measured_height.is_finite()
        || !dpi.is_finite()
        || dpi <= 0.0
        || (measured_height * 7200.0 / dpi).round() != f64::from(table.common.height)
        || i64::from(line.line_height)
            != i64::from(tac.seat_height())
                + i64::from(tac.outer_margin_top)
                + i64::from(tac.outer_margin_bottom)
    {
        return None;
    }
    let bottom = i64::from(ladder_vpos(host, 0, line.vertical_pos));
    let top = bottom - i64::from(table.common.height) - i64::from(table.outer_margin_bottom);
    let anchor = top - i64::from(offset) - i64::from(table.outer_margin_top);
    if anchor != 0 {
        return None;
    }
    let px = |hu: i64| hu as f64 * dpi / 7200.0;
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::NextLine,
        anchor_y: px(anchor),
        stored_host_origin: None,
        stored_successor_line_origin: None,
        table_left: None,
        table_top: px(top),
        occupied_bottom: px(bottom),
    })
}

/// 편집 세션에서도 원본 일반 셀의 저장 줄을 재사용할 자격만 확인한다.
/// 원점·높이·분할 경계의 인증은 각 배치 계획이 별도로 수행한다.
pub(crate) fn stored_plain_table_source_is_current(table: &Table) -> bool {
    table
        .raw_ctrl_seal
        .is_some_and(|sealed| sealed == crate::model::raw_provenance::record_digest(&table.common))
        && table.caption.is_none()
        && !table.cells.is_empty()
        && table.cells.iter().all(|cell| {
            !cell.dirty_flag
                && !cell.paragraphs.is_empty()
                && cell.paragraphs.iter().all(|para| {
                    !para.stored_text_partition_is_dirty()
                        && !para.cell_format_vpos_dirty
                        // 하이퍼링크 필드는 본문 글줄을 꾸미며 별도 배치 상자를 만들지 않는다.
                        && para.controls.iter().all(|control| matches!(control,
                            Control::Field(field) if field.field_type == crate::model::control::FieldType::Hyperlink))
                        && !para.line_segs.is_empty()
                        && para.line_segs.iter().all(|line| {
                            line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                == 0
                                && line.vertical_pos >= 0
                                && line.line_height > 0
                                && line.line_spacing >= 0
                        })
                        && para
                            .source_line_seg_vertical_pos
                            .as_ref()
                            .is_none_or(|source| {
                                source
                                    .iter()
                                    .copied()
                                    .eq(para.line_segs.iter().map(|line| line.vertical_pos))
                            })
                })
        })
}

/// 빈 호스트와 다음 저장 줄이 전체 개체 바깥 상자를 정확히 닫는다.
/// 실측 본체·수직 캡션이 전체 선언 프레임과 같을 때 오프셋·양쪽 여백을 한 번 소비한다.
/// 분할 조각의 선언 높이, 편집 뒤 캐시, 합성 줄은 이 원점의 증거가 아니다.
#[allow(clippy::too_many_arguments)]
pub(crate) fn stored_empty_control_table_frame(
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
    measured_height: f64,
    host_spacing_before: f64,
    frame_vpos: i32,
    dpi: f64,
    hwpx_object_frame: bool,
) -> Option<ParagraphFloatPlacement> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    let [anchor] = host.line_segs.as_slice() else {
        return None;
    };
    let next = successor.line_segs.first()?;
    let offset = signed_hwpunit(table.common.vertical_offset);
    // 구역 재계산이 만든 누적 vpos와 원본 쪽 상대 프레임을 섞지 않는다.
    // 실제 저장본 스냅샷이 있으면 호스트와 후속 닫힘을 같은 원본 축으로 읽는다.
    let anchor_vpos = ladder_vpos(host, 0, anchor.vertical_pos);
    let next_vpos = ladder_vpos(successor, 0, next.vertical_pos);
    // 한 단 선언은 좌표계를 소유하며 별도 물리 높이를 만들지 않는다.
    // 다른 개체와 다단 선언은 순수한 단일 표 상자로 해석하지 않는다.
    let single_column = host
        .controls
        .iter()
        .any(|control| matches!(control, Control::ColumnDef(column) if column.column_count == 1));
    let single_table_host = host
        .controls
        .iter()
        .filter(|control| matches!(control, Control::Table(_)))
        .count()
        == 1
        && host.controls.iter().all(|control| {
            matches!(control, Control::Table(_) | Control::SectionDef(_))
                || matches!(control, Control::ColumnDef(column) if column.column_count == 1)
                // [hwpx-cowork] 2026-12-22 ups093: 쪽 번호·감추기·새 번호 부호는 줄에도 띠에도 자리를 차지하지 않는다
                // (issue9817 79536 첫 문단: 구역·단·쪽 번호 + 표 하나).
                || matches!(control, Control::PageNumberPos(_) | Control::PageHide(_) | Control::NewNumber(_))
        });
    if !host.text.trim().is_empty()
        || !single_table_host
        || host.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || host.cell_format_vpos_dirty
        || successor.cell_format_vpos_dirty
        || !(matches!(
            host.column_type,
            ColumnBreakType::None | ColumnBreakType::Page | ColumnBreakType::Section
        ) || (host.column_type == ColumnBreakType::MultiColumn && single_column))
        || successor.column_type != ColumnBreakType::None
        || anchor.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || next.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || anchor.line_height <= 0
        || next.line_height <= 0
        || anchor_vpos < frame_vpos
        || !table.common.flow_with_text
        || !is_para_topbottom_float(&table.common)
        || !matches!(
            table.common.horz_rel_to,
            HorzRelTo::Column | HorzRelTo::Para
        )
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || offset < 0
        || table.common.height == 0
        || table.common.height > i32::MAX as u32
        || !measured_height.is_finite()
        || !host_spacing_before.is_finite()
        || !dpi.is_finite()
        || dpi <= 0.0
    {
        return None;
    }
    // 위/아래 캡션은 본체와 같은 수직 개체 상자를 소유한다. 측정·배치가
    // 공유하는 캡션 높이와 저장 후속 줄이 모두 일치할 때만 원점을 재사용한다.
    let caption_extent = stored_table_caption_extent_hu(table, dpi)?;
    let measured_extent = (measured_height * 7200.0 / dpi).round();
    if measured_extent != (f64::from(table.common.height) + caption_extent).round() {
        return None;
    }
    let unpositioned_extent = i64::from(table.outer_margin_top)
        + measured_extent as i64
        + i64::from(table.outer_margin_bottom);
    // 앞 쪽 문단에 고정된 개체가 새 쪽의 전체 프레임을 소유하면 이전
    // 문단 오프셋은 소진됐다. 본체·캡션·양쪽 여백과 뒤 원본 줄의 정확한
    // 종료식으로 새 쪽 기준을 확인하며 되감김만으로 오프셋을 버리지 않는다.
    let offset_consumed = frame_vpos == 0
        && next_vpos > 0
        && next_vpos < anchor_vpos
        && unpositioned_extent == i64::from(next_vpos);
    let positioned_offset = if offset_consumed {
        0
    } else {
        i64::from(offset)
    };
    let object_extent = positioned_offset + unpositioned_extent;
    // 명시적 쪽 나눔이나 양수 되감김이 전체 실측 바깥 상자를 정확히 닫으면
    // 새 쪽 원점을 공유한다. 되감김 자체나 첫 조각의 선언 높이만으로 판단하지 않는다.
    let leading_band = (host_spacing_before * 7200.0 / dpi).round() as i64;
    let complete_rewound_frame = frame_vpos == 0
        && next_vpos > 0
        && next_vpos < anchor_vpos
        && object_extent == i64::from(next_vpos);
    let anchor_origin = if (host.column_type == ColumnBreakType::Page || complete_rewound_frame)
        && object_extent == i64::from(next_vpos)
    {
        0
    } else if leading_band > 0
        // 캡션 없는 표는 호출자가 이 호스트 줄을 원점으로 줄 때(현재 흐름에 평행 이동)만 — 쪽 절대 좌표로 부르는 경로에서는 쪽 첫 문단의
        // 상자(issue8732 문단 887: 줄 1000, 앞 간격 1000)가 앞 쪽 바닥에 든다는 증거로 읽힌다.
        // 쪽·구역을 새로 여는 문단은 쪽 원점이 확정돼 있어 절대 좌표 그대로다(issue9817 79536 첫 문단).
        && (table.caption.is_some()
            || frame_vpos == anchor_vpos
            || host.column_type != ColumnBreakType::None)
        // [hwpx-cowork] 2026-12-22 ups093: 캡션 유무와 무관하다 — 표 띠의 원점은 문단 윗변(저장 줄 − 앞 간격)이다. 한/글 2022 줄 기록에서
        // 글 없는 문단의 자리차지 표 하나 뒤 줄 = max(띠 아래끝, 자연 흐름) 2264/2296건. issue9817 79536: 앞 간격 300, 줄 300,
        // 283 + 5894 + 283 = 다음 줄 6460(종전 7058).
        && leading_band <= i64::from(anchor_vpos)
        && i64::from(anchor_vpos) - leading_band + object_extent == i64::from(next_vpos)
    {
        // 저장 호스트 줄이 앞 간격을 포함하는 경우도 전체 실측 바깥 상자가
        // 원본 후속 줄을 정확히 닫을 때만 그 간격 앞의 개체 원점을 재사용한다.
        i64::from(anchor_vpos) - leading_band
    } else {
        i64::from(anchor_vpos)
    };
    // 원본 사다리가 전체 바깥 상자를 닫으면 예약과 paint가 같은 상자를
    // 소비한다. 동일 저장 출처의 위여백 원점 계약을 적용하며 후속 줄의
    // occupied bottom은 유지한다.
    let paint_inset = if table.caption.is_none()
        && anchor_origin == i64::from(anchor_vpos)
        && positioned_offset == 0
        && crate::renderer::stored_float_anchor::stored_topbottom_flow_advance_hu(
            host,
            Some(successor),
            table,
        ) == Some(object_extent)
    {
        crate::renderer::stored_float_anchor::stored_topbottom_object_span(
            host,
            Some(successor),
            table,
            hwpx_object_frame,
        )
        .0
    } else {
        i64::from(table.outer_margin_top)
    };
    let top = anchor_origin + positioned_offset + paint_inset;
    let bottom = anchor_origin + object_extent;
    if bottom != i64::from(next_vpos) {
        return None;
    }
    let px = |value: i64| (value - i64::from(frame_vpos)) as f64 * dpi / 7200.0;
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::NextLine,
        anchor_y: px(anchor_origin),
        stored_host_origin: None,
        stored_successor_line_origin: Some(px(bottom)),
        table_left: None,
        table_top: px(top),
        occupied_bottom: px(bottom),
    })
}

/// 셀 캐시보다 큰 저장 글줄 상자는 여백 판정 높이의 독립적인 하한이다.
/// 판정할 여백 자체를 하한에 더하면 과도한 여백도 항상 정상으로 판정된다.
/// 측정·컷·paint는 여백을 제외한 같은 글줄 높이로 기존 방어 가드를 판단한다.
pub(crate) fn stored_text_cell_padding_height_hu(
    cell: &crate::model::table::Cell,
    table: &Table,
) -> Option<i32> {
    use crate::model::paragraph::LineSeg;
    if table.common.treat_as_char
        || table.layout_page_break() != crate::model::table::TablePageBreak::RowBreak
        || cell.dirty_flag
        || cell.text_direction != 0
        || cell.height == 0
        || cell.height >= 0x8000_0000
        // 이미 원본 개체 상자가 높이를 소유한 셀은 그 기존 계획을 유지한다.
        || cell.vertical_padding_guard_height_hu(table) != cell.height
        || cell.paragraphs.is_empty()
    {
        return None;
    }
    let mut minimum_line = i32::MAX;
    for para in &cell.paragraphs {
        if para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || para.line_segs.is_empty()
            || !para.controls.iter().all(
                |control| matches!(control, Control::ColumnDef(column) if column.column_count == 1),
            )
        {
            return None;
        }
        for line in &para.line_segs {
            if line.line_height <= 0
                || line.vertical_pos < 0
                || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            {
                return None;
            }
            minimum_line = minimum_line.min(line.line_height);
        }
    }
    if minimum_line <= i32::try_from(cell.height).ok()? {
        return None;
    }
    Some(minimum_line)
}

/// 작은 자식 표가 두 부모 viewport를 소유함을 닫힌 원본 상자로 확인한 결과.
#[derive(Clone, Debug)]
pub(crate) struct StoredNestedRowFrames {
    pub lines: Vec<(usize, usize, i32)>,
    pub reset: usize,
    pub opening_height_hu: i32,
    pub closing_height_hu: i32,
    pub parent_row_height_hu: i32,
}

/// 앞 온전한 행과 자식 첫 상자가 부모 선언을 닫고, 뒤 줄이 자식 마지막 상자를 닫는다.
/// 되감김이나 표의 크기만으로 페이지 소유를 추측하지 않는다.
pub(crate) fn stored_nested_row_frames(
    parent: &Table,
    cell: &crate::model::table::Cell,
    child: &Table,
) -> Option<StoredNestedRowFrames> {
    match stored_nested_row_frames_with_storage(parent, cell, child, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn stored_nested_row_frames_with_storage<S: crate::storage::Storage>(
    parent: &Table,
    cell: &crate::model::table::Cell,
    child: &Table,
    storage: &S,
) -> Result<Option<StoredNestedRowFrames>, S::Error> {
    crate::storage::with_optional(|failure| {
        use crate::model::paragraph::{ColumnBreakType, LineSeg};
        let structural = |para: &Paragraph| {
            !para.stored_text_partition_is_dirty()
            && !para.cell_format_vpos_dirty
            && !para.line_segs.is_empty()
            && para.controls.iter().all(
                |control| matches!(control, Control::ColumnDef(column) if column.column_count == 1),
            )
            && para.line_segs.iter().all(|line| {
                line.line_height > 0 && line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            })
        };
        let text_end = |text_cell: &crate::model::table::Cell, table: &Table| {
            if text_cell.dirty_flag || text_cell.text_direction != 0 {
                return None;
            }
            let mut previous = None;
            let mut end = 0i64;
            for para in &text_cell.paragraphs {
                if !structural(para) {
                    return None;
                }
                for (index, line) in para.line_segs.iter().enumerate() {
                    let top = ladder_vpos(para, index, line.vertical_pos);
                    if top < 0 || previous.is_some_and(|before| top < before) {
                        return None;
                    }
                    previous = Some(top);
                    end = end.max(i64::from(top) + i64::from(line.line_height));
                }
            }
            let padding = text_cell.effective_padding(&table.padding);
            Some(end + i64::from(padding.top) + i64::from(padding.bottom))
        };
        let last_row = usize::from(parent.row_count).checked_sub(1)?;
        let host = cell.paragraphs.first()?;
        let successor = cell.paragraphs.get(1)?;
        let [anchor] = host.line_segs.as_slice() else {
            return None;
        };
        let [child_cell] = child.cells.as_slice() else {
            return None;
        };
        // 이 계획은 같은 셀 원점에서 시작한 본체의 두 프레임이다. 오프셋이나
        // 바깥여백을 가진 개체는 별도 위치 상자의 증거가 필요하다.
        if last_row == 0
            || usize::from(cell.row) != last_row
            || cell.row_span != 1
            || cell.dirty_flag
            || parent.layout_page_break() != crate::model::table::TablePageBreak::RowBreak
            || !is_para_topbottom_float(&parent.common)
            || !is_para_topbottom_float(&child.common)
            || !child.common.flow_with_text
            || child.common.allow_overlap
            || child.common.vertical_offset != 0
            || child.outer_margin_top != 0
            || child.outer_margin_bottom != 0
            || child.caption.is_some()
            || child.row_count != 1
            || child.col_count != 1
            || child_cell.dirty_flag
            || child_cell.text_direction != 0
            || host.stored_text_partition_is_dirty()
            || host.cell_format_vpos_dirty
            || !host.text.trim().is_empty()
            || anchor.line_height <= 0
            || anchor.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || ladder_vpos(host, 0, anchor.vertical_pos) != 0
            || !matches!(
                host.column_type,
                ColumnBreakType::None | ColumnBreakType::MultiColumn
            )
            || host
                .controls
                .iter()
                .filter(|control| matches!(control, Control::Table(_)))
                .count()
                != 1
            || !host.controls.iter().all(|control| {
                matches!(control, Control::Table(table) if std::ptr::eq(table.as_ref(), child))
                    || matches!(control, Control::ColumnDef(column) if column.column_count == 1)
            })
            || !structural(successor)
            || parent.common.height == 0
            || child.common.height == 0
        {
            return None;
        }
        let mut lines = Vec::new();
        let mut reset = None;
        for (pi, para) in child_cell.paragraphs.iter().enumerate() {
            if !structural(para) {
                return None;
            }
            for (li, line) in para.line_segs.iter().enumerate() {
                if super::height_measurer::stored_seg_is_row_fragment(para, li) {
                    continue;
                }
                let top = ladder_vpos(para, li, line.vertical_pos);
                if top < 0 || (lines.is_empty() && top != 0) {
                    return None;
                }
                if lines.last().is_some_and(|&(_, _, before)| top <= before) {
                    if top != 0 || reset.replace(lines.len()).is_some() {
                        return None;
                    }
                }
                crate::storage::optional(storage.push(&mut lines, (pi, li, top)), failure)?;
            }
        }
        let reset = reset?;
        let padding = child_cell.effective_padding(&child.padding);
        let (pi, li, top) = *lines.get(reset.checked_sub(1)?)?;
        let first_ink_end = i64::from(top)
            + i64::from(child_cell.paragraphs[pi].line_segs[li].line_height)
            + i64::from(padding.top)
            + i64::from(padding.bottom);
        if first_ink_end > i64::from(child.common.height) {
            return None;
        }
        let (pi, li, top) = *lines.last()?;
        let closing = i64::from(top)
            + i64::from(child_cell.paragraphs[pi].line_segs[li].line_height)
            + i64::from(padding.top)
            + i64::from(padding.bottom);
        let next = successor.line_segs.first()?;
        if i64::from(ladder_vpos(successor, 0, next.vertical_pos)) != closing {
            return None;
        }
        let mut row_heights = crate::storage::optional(storage.filled(last_row, None), failure)?;
        for other in &parent.cells {
            if other.row_span != 1 {
                return None;
            }
            if usize::from(other.row) < last_row {
                let height = text_end(other, parent)?;
                let slot = &mut row_heights[usize::from(other.row)];
                *slot = Some(slot.unwrap_or(0i64).max(height));
            }
        }
        let prefix = row_heights
            .into_iter()
            .try_fold(0i64, |sum, height| Some(sum + height?))?
            + i64::from(parent.cell_spacing) * last_row as i64;
        let parent_padding = cell.effective_padding(&parent.padding);
        let parent_pad = i64::from(parent_padding.top) + i64::from(parent_padding.bottom);
        let opening = i64::from(child.common.height) + parent_pad;
        if prefix + opening != i64::from(parent.common.height) {
            return None;
        }
        for other in parent
            .cells
            .iter()
            .filter(|other| usize::from(other.row) == last_row)
        {
            if !std::ptr::eq(other, cell) && text_end(other, parent)? > opening {
                return None;
            }
        }
        let mut final_end = closing;
        for para in cell.paragraphs.iter().skip(1) {
            if !structural(para) {
                return None;
            }
            for (index, line) in para.line_segs.iter().enumerate() {
                let top = i64::from(ladder_vpos(para, index, line.vertical_pos));
                if top < closing {
                    return None;
                }
                final_end = final_end.max(top + i64::from(line.line_height));
            }
        }
        Some(StoredNestedRowFrames {
            lines,
            reset,
            opening_height_hu: i32::try_from(child.common.height).ok()?,
            closing_height_hu: i32::try_from(closing).ok()?,
            parent_row_height_hu: i32::try_from(opening + final_end + parent_pad).ok()?,
        })
    })
}

/// 공백 호스트의 저장 줄이 float 뒤에 있을 때, 앞 본문과 그 줄이 닫는 개체 상자.
/// 공백 줄을 개체 앞에 다시 예약하지 않고 원래 뒤 줄과 후속 문단을 보존한다.
pub(crate) fn stored_float_before_whitespace_line_frame(
    previous: &Paragraph,
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
    measured_height: f64,
    successor_spacing_before: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    use crate::model::{
        control::Control,
        paragraph::{ColumnBreakType, LineSeg},
    };
    let [anchor] = host.line_segs.as_slice() else {
        return None;
    };
    let before = previous.line_segs.last()?;
    let after = successor.line_segs.first()?;
    if host.text.is_empty()
        || !host.text.chars().all(char::is_whitespace)
        || !matches!(host.controls.as_slice(), [Control::Table(_)])
        || !previous.controls.is_empty()
        || host.column_type != ColumnBreakType::None
        || successor.column_type != ColumnBreakType::None
        || [previous, host, successor].iter().any(|para| {
            para.stored_text_partition_is_dirty()
                || para.cell_format_vpos_dirty
                || para.source_line_seg_vertical_pos.is_some()
                || para
                    .line_segs
                    .iter()
                    .any(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0)
        })
        || before.line_height <= 0
        || anchor.line_height <= 0
        || i64::from(anchor.line_height) + i64::from(anchor.line_spacing) <= 0
        || table.common.treat_as_char
        || !table.common.flow_with_text
        || !is_para_topbottom_float(&table.common)
        || table.caption.is_some()
        || signed_hwpunit(table.common.vertical_offset) < 0
        || !measured_height.is_finite()
        || !successor_spacing_before.is_finite()
        || successor_spacing_before < 0.0
        || !dpi.is_finite()
        || dpi <= 0.0
        || (measured_height * 7200.0 / dpi).round() != f64::from(table.common.height)
    {
        return None;
    }
    let start = i64::from(before.vertical_pos)
        + i64::from(before.line_height)
        + i64::from(before.line_spacing);
    let top = start
        + i64::from(signed_hwpunit(table.common.vertical_offset))
        + i64::from(table.outer_margin_top);
    let end = top + i64::from(table.common.height) + i64::from(table.outer_margin_bottom);
    let host_line_end = end + i64::from(anchor.line_height) + i64::from(anchor.line_spacing);
    let next_before = (successor_spacing_before * 7200.0 / dpi).round() as i64;
    if start < 0
        || end != i64::from(anchor.vertical_pos)
        || !(host_line_end == i64::from(after.vertical_pos)
            || host_line_end.checked_add(next_before) == Some(i64::from(after.vertical_pos)))
    {
        return None;
    }
    let px = |hu: i64| hu as f64 * dpi / 7200.0;
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::NextLine,
        anchor_y: px(start),
        stored_host_origin: Some(px(end)),
        stored_successor_line_origin: Some(px(i64::from(after.vertical_pos))),
        table_left: None,
        table_top: px(top),
        // 호스트의 공백 줄은 표 뒤에서 실제 줄 상자와 간격을 점유한다.
        // 표 끝만 예약하면 뒤 가시 호스트의 표가 자기 제목 위로 되감긴다.
        occupied_bottom: px(i64::from(after.vertical_pos)),
    })
}

/// 앞 글줄의 전진 끝과 다음 쪽의 본문 재시작이 닫는 저장 표 상자다.
/// 표가 원래 줄 폭을 가진 빈 호스트에 저장되어도 개체 원점은 같은 바깥 상자다.
/// 빈 호스트 줄은 상자 앞이나 뒤에 저장될 수 있다. 앞 줄 끝과 실측 본체·여백으로
/// 그 소속을 확인하고 호스트 줄 높이를 별도로 더하지 않는다.
pub(crate) fn stored_adjacent_line_table_frame(
    previous: &Paragraph,
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
    measured_height: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    let [anchor] = host.line_segs.as_slice() else {
        return None;
    };
    let before = previous.line_segs.last()?;
    let after = successor.line_segs.first()?;
    // 문단 재구성으로 바뀐 누적 좌표가 아니라 세 원본 줄의 같은 쪽 축을 쓴다.
    // 뒤 원점만 복원하고 앞 두 줄을 누적 축에서 읽으면 앞 표까지 새 쪽으로 밀린다.
    let anchor_vpos = ladder_vpos(host, 0, anchor.vertical_pos);
    let before_vpos = ladder_vpos(previous, previous.line_segs.len() - 1, before.vertical_pos);
    let after_vpos = ladder_vpos(successor, 0, after.vertical_pos);
    let valid = |para: &Paragraph| {
        !para.stored_text_partition_is_dirty()
            && !para.cell_format_vpos_dirty
            && !para.line_segs.is_empty()
            && para.line_segs.iter().all(|line| {
                line.line_height > 0 && line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            })
    };
    if !valid(previous)
        || !valid(host)
        || !valid(successor)
        // 이전 제목의 쪽 시작과 후속 본문의 쪽 시작은 이 호스트가 속한
        // 현재 프레임을 무효로 만들지 않는다. 호스트 자체의 전환은 별개다.
        || !matches!(previous.column_type, ColumnBreakType::None | ColumnBreakType::Page)
        || host.column_type != ColumnBreakType::None
        || !matches!(successor.column_type, ColumnBreakType::None | ColumnBreakType::Page)
        || !previous.controls.is_empty()
        || !successor.controls.is_empty()
        || para_has_non_whitespace_text(host)
        || !matches!(host.controls.as_slice(), [Control::Table(_)])
        || anchor_vpos <= 0
        || before_vpos < 0
        || after_vpos != 0
        || table.common.treat_as_char
        || !table.common.flow_with_text
        || !is_para_topbottom_float(&table.common)
        // 가로 문단·단 기준은 별도로 계산한다. 같은 저장 세로 앵커의
        // 위 여백과 점유 끝은 가로 기준에 따라 달라지지 않는다.
        || !matches!(table.common.horz_rel_to, HorzRelTo::Column | HorzRelTo::Para)
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.caption.is_some()
        || signed_hwpunit(table.common.vertical_offset) < 0
        || table.common.height == 0
        || !measured_height.is_finite()
        || dpi <= 0.0
        || (measured_height * 7200.0 / dpi).round() != f64::from(table.common.height)
    {
        return None;
    }
    let frame_start_hu =
        i64::from(before_vpos) + i64::from(before.line_height) + i64::from(before.line_spacing);
    let frame_end_hu = frame_start_hu
        + i64::from(signed_hwpunit(table.common.vertical_offset))
        + i64::from(table.outer_margin_top)
        + i64::from(table.common.height)
        + i64::from(table.outer_margin_bottom);
    // 앞에 저장된 앵커와 바깥 상자 뒤에 저장된 빈 줄을 구분한다.
    // 두 경계 어느 쪽도 닫지 않는 vpos를 표의 원점으로 추정하지 않는다.
    if ![frame_start_hu, frame_end_hu].contains(&i64::from(anchor_vpos))
        // 공백 호스트는 자체 줄 상자를 소비한다. 뒤 경계에 저장된 위치만으로
        // 그 줄을 빈 개체 앵커로 바꾸지 않으며, 기존 앞 경계 계약은 보존한다.
        || (i64::from(anchor_vpos) != frame_start_hu && !host.text.is_empty())
    {
        return None;
    }
    let anchor_y = hwpunit_to_px(i32::try_from(frame_start_hu).ok()?, dpi);
    let table_top = anchor_y
        + hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi)
        + hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::NextLine,
        anchor_y,
        stored_host_origin: Some(anchor_y),
        stored_successor_line_origin: None,
        table_left: None,
        table_top,
        occupied_bottom: table_top
            + measured_height
            + hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi),
    })
}

/// 마지막 행이 이어지는 저장 표에서 전체 행 프레임과 첫 개체 프레임의
/// 차이가 뒤 문단의 저장 원점을 정확히 닫으면 종료 조각의 물리 높이이다.
/// 내용 유닛에 없는 빈 밴드도 보존하며, 편집·로컬 재시작은 증거로 쓰지 않는다.
pub(crate) fn stored_rowbreak_closing_frame_height(
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
    dpi: f64,
) -> Option<f64> {
    use crate::model::paragraph::LineSeg;
    let before = host.line_segs.first()?;
    let after = successor.line_segs.first()?;
    if host.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || host
            .line_segs
            .iter()
            .chain(&successor.line_segs)
            .any(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0)
        || !successor.controls.is_empty()
        || after.vertical_pos <= 0
        || before.vertical_pos <= after.vertical_pos
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.row_count <= 1
        || table.common.height == 0
        || table.caption.is_some()
    {
        return None;
    }
    let rows = table.get_raw_row_heights();
    if rows.len() != usize::from(table.row_count) || rows.contains(&0) {
        return None;
    }
    let whole = rows.iter().map(|height| i64::from(*height)).sum::<i64>()
        + i64::from(table.cell_spacing) * (rows.len() - 1) as i64;
    let remaining = whole - i64::from(table.common.height);
    // 뒤 문단 원점은 표 상자와 바깥 여백을 함께 닫는다. 반환 높이는
    // 표 상자만 소유하고 여백은 기존 조각 배치가 별도로 예약한다.
    let margins = i64::from(table.outer_margin_top) + i64::from(table.outer_margin_bottom);
    (remaining > 0 && remaining + margins == i64::from(after.vertical_pos))
        .then(|| remaining as f64 * dpi / 7200.0)
}

/// 원본 쪽 프레임에서 재개한 단일 셀 뒤 빈 문단의 저장 원점이다.
/// 셀 선언 높이에는 여러 앞 조각이 들어갈 수 있으므로 첫 상자 하나만
/// 빼서 마지막 상자를 추측하지 않는다. 호출자가 실제 재개 컷의 출처를
/// 확인하고 이 하단과 현재 조각 원점의 차이를 예약·배치에 함께 전달한다.
/// 후속 문단 원점에는 아래 바깥여백도 들어 있다. 표 상자의 하단에서는
/// 이를 제외하여 예약과 배치가 같은 여백을 다시 내용 높이로 소비하지 않는다.
pub(crate) fn stored_single_cell_closing_frame_bottom(
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
    dpi: f64,
) -> Option<f64> {
    use crate::model::paragraph::LineSeg;
    let [cell] = table.cells.as_slice() else {
        return None;
    };
    let [next] = successor.line_segs.as_slice() else {
        return None;
    };
    if table.row_count != 1
        || table.col_count != 1
        || cell.row_span != 1
        || cell.col_span != 1
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.caption.is_some()
        || table.common.height == 0
        || table.common.height >= cell.height
        || cell.height > i32::MAX as u32
        || !host.text.is_empty()
        || !matches!(host.controls.as_slice(), [Control::Table(_)])
        || !successor.text.is_empty()
        || !successor.controls.is_empty()
        || host.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || host.cell_format_vpos_dirty
        || successor.cell_format_vpos_dirty
        || next.vertical_pos <= 0
        || host.line_segs.is_empty()
        || host
            .line_segs
            .iter()
            .chain(&successor.line_segs)
            .any(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0)
    {
        return None;
    }
    if table.outer_margin_bottom == 0 {
        return Some(hwpunit_to_px(next.vertical_pos, dpi));
    }
    stored_closed_cell_frame::terminal_cell_border_before_successor_hu(table, successor)
        .map(|bottom| hwpunit_to_px(bottom, dpi))
        .or_else(|| {
            // 잉크 끝과 독립 두 프레임의 빈 종료 띠는 서로 다른 소유다.
            // 실제 한 번의 저장 재시작과 셀 총높이/후속 원점 종료식을 함께 인증한다.
            stored_two_frame_successor_origin_hu(table, successor)?;
            stored_single_cell_closing_frame_height(host, successor, table, dpi)
        })
}

/// 독립 두 프레임 종료식으로 입증된 종료 조각 본체 높이.
/// 바깥 여백은 기존 예약·배치 경로에서 별도로 소유한다.
pub(crate) fn stored_single_cell_closing_frame_height(
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
    dpi: f64,
) -> Option<f64> {
    use crate::model::paragraph::LineSeg;
    let [cell] = table.cells.as_slice() else {
        return None;
    };
    let [next] = successor.line_segs.as_slice() else {
        return None;
    };
    if table.row_count != 1
        || table.col_count != 1
        || cell.row_span != 1
        || cell.col_span != 1
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.caption.is_some()
        || table.common.height == 0
        || table.common.height >= cell.height
        || cell.height > i32::MAX as u32
        || !host.text.trim().is_empty()
        || !matches!(host.controls.as_slice(), [Control::Table(_)])
        || !successor.text.trim().is_empty()
        || !successor.controls.is_empty()
        || cell.dirty_flag
        || host.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || host.cell_format_vpos_dirty
        || successor.cell_format_vpos_dirty
        || next.vertical_pos <= 0
        || host.line_segs.is_empty()
        || host
            .line_segs
            .iter()
            .chain(&successor.line_segs)
            .any(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0)
    {
        return None;
    }
    if table.outer_margin_bottom > 0 {
        // A resumed source viewport can own a blank closing band. The
        // independently stored successor closes the remaining cell frame,
        // including both fragment margins. Do not infer it from ink height.
        let remaining = i64::from(cell.height) - i64::from(table.common.height);
        let outer = i64::from(table.outer_margin_top) + i64::from(table.outer_margin_bottom);
        if remaining + outer != i64::from(next.vertical_pos) {
            return None;
        }
        Some(hwpunit_to_px(
            next.vertical_pos
                .checked_sub(i32::from(table.outer_margin_bottom))?,
            dpi,
        ))
    } else {
        Some(hwpunit_to_px(next.vertical_pos, dpi))
    }
}

/// 다음 빈 문단이 누적 저장 원점과 개체 프레임의 끝을 정확히 잇는 경우,
/// 선언 높이를 첫 RowBreak 조각의 물리 높이로 반환한다.
pub(crate) fn stored_cumulative_rowbreak_opening_frame_height(
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
    dpi: f64,
) -> Option<f64> {
    let first = host.line_segs.first()?;
    let next = successor.line_segs.first()?;
    if host.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || !para_has_non_whitespace_text(host)
        || !matches!(host.controls.as_slice(), [Control::Table(_)])
        || !successor.text.is_empty()
        || !successor.controls.is_empty()
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.row_count <= 1
        || table.common.height == 0
        || table.common.height > i32::MAX as u32
    {
        return None;
    }
    let offset = signed_hwpunit(table.common.vertical_offset);
    let expected =
        i64::from(first.vertical_pos) + i64::from(offset) + i64::from(table.common.height);
    (offset > 0 && expected == i64::from(next.vertical_pos))
        .then(|| hwpunit_to_px(table.common.height as i32, dpi))
}

/// 종료 조각의 실제 하단과 뒤 원본 줄 사이에 저장된 바깥 아래 여백이다.
/// 원본 줄의 시작점과 프레임의 종료식이 맞는 경우만 반환한다.
pub(crate) fn stored_terminal_rowbreak_outer_margin_px(
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
    fragment_bottom: f64,
    dpi: f64,
) -> Option<f64> {
    stored_terminal_rowbreak_outer_margin_with_consumed_host_px(
        host,
        successor,
        table,
        fragment_bottom,
        false,
        dpi,
    )
}

/// 앞 프레임에서 이미 소비한 제목·주석은 이어받기 프레임의 공간을 다시 차지하지 않는다.
/// 다른 개체가 없고 뒤 저장 줄이 종료 여백을 정확히 닫는 경우에만 이 계약을 확장한다.
pub(crate) fn stored_terminal_rowbreak_outer_margin_with_consumed_host_px(
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
    fragment_bottom: f64,
    host_consumed_in_previous_frame: bool,
    dpi: f64,
) -> Option<f64> {
    use crate::model::paragraph::LineSeg;
    let line = successor.line_segs.first()?;
    let consumed_host = host_consumed_in_previous_frame
        && host
            .controls
            .iter()
            .filter(|c| matches!(c, Control::Table(_)))
            .count()
            == 1
        && host.controls.iter().all(|c| {
            matches!(
                c,
                Control::Table(_) | Control::Footnote(_) | Control::Endnote(_)
            )
        })
        && successor.text.is_empty()
        && successor.controls.is_empty();
    if (!consumed_host
        && (para_has_non_whitespace_text(host)
            || !matches!(host.controls.as_slice(), [Control::Table(_)])))
        || host.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || host
            .line_segs
            .iter()
            .any(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0)
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.vertical_pos <= 0
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.outer_margin_bottom == 0
    {
        return None;
    }
    let margin = hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    ((fragment_bottom + margin - hwpunit_to_px(line.vertical_pos, dpi)).abs() <= 0.5)
        .then_some(margin)
}

/// 표 앞에서 선행 소비한 줄 다음의 저장 원점이 종료 조각의 바깥 상자를 닫는다.
/// 다음 쪽 첫 줄은 문단 첫 줄과 다르므로 실제 소유 컷을 받아 판정한다.
pub(crate) fn stored_terminal_rowbreak_outer_margin_after_prefix_px(
    host: &Paragraph,
    successor: &Paragraph,
    table: &Table,
    successor_start_line: usize,
    fragment_bottom: f64,
    dpi: f64,
) -> Option<f64> {
    let previous = successor
        .line_segs
        .get(successor_start_line.checked_sub(1)?)?;
    let line = successor.line_segs.get(successor_start_line)?;
    if !ParagraphFloatPlacement::stored_head_host_lines_are_valid(host, table, 0)
        || !matches!(host.controls.as_slice(), [Control::Table(_)])
        || !successor.controls.is_empty()
        || successor.stored_text_partition_is_dirty()
        || successor.cell_format_vpos_dirty
        || line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.vertical_pos <= 0
        || line.vertical_pos >= previous.vertical_pos
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.outer_margin_bottom == 0
    {
        return None;
    }
    let margin = hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    ((fragment_bottom + margin - hwpunit_to_px(line.vertical_pos, dpi)).abs() <= dpi / 7200.0)
        .then_some(margin)
}

/// 문단 상대 떠 있는 개체의 확정된 배치. 모든 값은 단 상대 px다.
/// 예약과 출력이 같은 결과를 사용하므로 renderer에서 원점을 다시 더하지 않는다.
#[derive(Debug, Clone, Copy, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct ParagraphFloatPlacement {
    /// 기하만으로 문단 흐름을 소비하지 않는다. 떠 있는 배제 영역 위에
    /// 후속 텍스트가 들어갈 공간이 남을 수 있다.
    pub flow: ParagraphFloatFlow,
    pub anchor_y: f64,
    /// 텍스트 생성과 공유하는 유효 저장 줄 또는 현재 재조판 호스트 원점.
    /// None이면 이어받기를 포함한 기존 흐름 호스트 계약을 유지한다.
    pub stored_host_origin: Option<f64>,
    /// 전체 저장 프레임이 닫는 후속 첫 글줄 원점. 후속 문단의 앞 간격도 이 경계에 포함된다.
    pub stored_successor_line_origin: Option<f64>,
    /// 바깥여백을 이미 소비한 표 왼쪽 원점. None이면 기존 가로 배치 계약이다.
    pub table_left: Option<f64>,
    /// 표와 캡션을 함께 담는 배치 상자의 상단. 위 캡션은 이 상자 안에서 배치한다.
    pub table_top: f64,
    pub occupied_bottom: f64,
}
crate::storage::clone_copy!(ParagraphFloatPlacement);

/// 본문 제한을 켠 빈 호스트의 세로 캡션 표는 완전한 흐름 상자를 공유한다.
/// 원점은 호출자가 확정한 lane이며 표와 캡션을 다시 독립 이동하지 않는다.
pub(crate) fn captioned_para_table_frame(
    table: &Table,
    outer_top: f64,
    before: f64,
    measured_height: f64,
    after: f64,
) -> Option<ParagraphFloatPlacement> {
    let caption = table.caption.as_ref()?;
    if !is_para_topbottom_float(&table.common)
        || !table.common.flow_with_text
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || !matches!(
            caption.direction,
            crate::model::shape::CaptionDirection::Top
                | crate::model::shape::CaptionDirection::Bottom
        )
        || caption.paragraphs.is_empty()
        || ![outer_top, before, measured_height, after]
            .iter()
            .all(|value| value.is_finite())
        || measured_height <= 0.0
    {
        return None;
    }
    let table_top = outer_top + before;
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::NextLine,
        anchor_y: outer_top,
        stored_host_origin: None,
        stored_successor_line_origin: None,
        table_left: None,
        table_top,
        occupied_bottom: table_top + measured_height + after,
    })
}

/// A following flow table must preserve the accepted end of earlier flow
/// frames, including their outer margins and a stored inline line's trailing
/// advance. Painted borders alone do not carry that reservation. Exclusion-only
/// overlays and inline boxes without an accepted advance do not establish a floor.
pub(crate) fn preceding_control_flow_bottom_px(
    placements: &std::collections::HashMap<(usize, usize), ParagraphFloatPlacement>,
    inline_placements: &std::collections::HashMap<(usize, usize), InlineBoxPlacement>,
    para_index: usize,
) -> Option<f64> {
    placements
        .iter()
        .filter(|((index, _), placement)| {
            *index < para_index && placement.advances_paragraph_flow()
        })
        .map(|(_, placement)| placement.occupied_bottom)
        .chain(
            inline_placements
                .iter()
                .filter(|((index, _), _)| *index < para_index)
                .filter_map(|(_, placement)| placement.advance_end),
        )
        .filter(|bottom| bottom.is_finite())
        .reduce(f64::max)
}

#[derive(Debug, Clone, Copy, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub enum ParagraphFloatFlow {
    Exclusion,
    /// 같은 문단의 앞 글줄과 뒤 글줄 사이에 놓인 자리차지 표다.
    SplitHost {
        prefix_lines: usize,
    },
    /// A valid saved successor strip participates in the object's side flow.
    /// The host advances independently; leaving the strip closes the accepted
    /// outer box. An exclusion without that strip retains its prior flow owner.
    StoredSquareWrap,
    /// A control-only anchor consumes the formatted object box, including its
    /// after-space. It has no separate host text line to emit on a budget miss.
    EmptyHost,
    /// 계산한 빈 글줄은 표와 독립적으로 흐름을 전진한다. 표의 실제 상자는
    /// 배제 영역으로 남겨 다음 줄이 그 위의 빈 공간을 사용할 수 있게 한다.
    ComputedEmptyHost {
        line_advance: f64,
        /// 괘선 앞의 바깥 위 여백도 점유한다. 세로 오프셋의 실제 빈 공간과 구별한다.
        outer_box_top: f64,
        /// [hwpx-cowork] 2026-12-01 — 뒤 문단 줄이 피하는 띠의 아래끝. host 줄이 앵커 자리에 남으면 표 바깥 상자 아래끝(차지 상자 —
        /// 문단 아래 간격은 앵커 줄 끝 뒤 흐름에만), host 줄이 표 아래로 내려가 표 뒤 몫(`HostSpacing::after`)에 들었으면 `occupied_bottom`(그 줄 + 아래 간격).
        band_bottom: f64,
        /// [hwpx-cowork] 2026-11-27 R8T compatlimit 원인 1: 빈 앵커 줄이 표 바깥 상자에 걸려 그 아래로 내려간 거리(px, 0 = 제자리).
        /// 호환 doNotAdjustEmptyAnchorLine(`keep_empty_anchor_line`)이면 한/글은 빈 앵커 흡수 특례를 하지 않고
        /// 앵커 줄을 보통 줄처럼 개체 아래로 민다(표 칸 안 목록만 예외). 조판 흐름 끝·그리기 앵커 줄 자리가 같이 쓴다.
        host_line_drop: f64,
    },
    /// The trailing object cannot fit in the host line's remaining inline space.
    NextLine,
    /// 같은 계산 줄의 형제 표 본체가 호스트 글줄보다 먼저 흐름을 차지한다.
    /// 글 뒤 개체의 폭 부족으로 생긴 NextLine과 글줄 소유를 혼동하지 않는다.
    CoanchoredTable,
    /// [hwpx-cowork] 한/글 2022의 같은 빈 본문 줄에 붙은 자리차지 표·그림.
    /// 각 개체의 배치 상자와 그 사이에 들어갈 수 있는 다음 글줄 원점은 다르다.
    SiblingObjects { next_flow_y: f64 },
    /// The saved successor line starts at the picture's occupied bottom. Its
    /// spacing-before is already inside that reservation, not an extra gap.
    StoredPicture {
        next_flow_y: f64,
    },
    /// [hwpx-cowork] A source table band ends before its own trailing host.
    /// Completing that host consumes its formatted line advance exactly once.
    StoredBeforeHost {
        next_flow_y: f64,
    },
    /// 같은 호스트의 복수 그림은 합집합 상자와 호스트 줄을 한 번 소유한다.
    StoredPictureGroup {
        next_flow_y: f64,
    },
    /// TAC 줄과 함께 수용한 그림이다. 호스트 줄은 다른 쪽에 남을 수도
    /// 있으며, 문단 끝은 표의 흐름과 그림의 점유를 합쳐 닫는다.
    InlineHostPicture {
        next_flow_y: f64,
    },
    /// 용지 기준 프레임은 쪽 시작 본문을 예약하되 뒤 호스트 글줄을 되감지 않는다.
    AbsolutePageFrame,
    /// [hwpx-cowork] 2026-11-25 R4A: 쪽 배치 목록의 겹침 피하기가 문서 순서로 앞인 개체 아래로
    /// 내린 문단 기준·본문 제한 개체 — 자리식이 낸 자리에서 `dy`(px)만큼 아래. 흐름은 바꾸지 않는다(어울림).
    PageListPushed { dy: f64 },
}

/// 뒤 호스트의 용지 기준 자리차지 도형과 본문 재시작이 같은 상자를 닫는 경우.
/// 문단 기준 이동이나 로컬 되감김을 쪽 소유로 추정하지 않는다.
pub(crate) fn stored_future_paper_shape_frame(
    following: &[Paragraph],
    reset_line: &crate::model::paragraph::LineSeg,
    body: &LayoutRect,
    paper_width: f64,
    dpi: f64,
) -> Option<(usize, usize, ParagraphFloatPlacement)> {
    use crate::model::paragraph::LineSeg;
    let reset_vpos = reset_line.vertical_pos;
    if reset_vpos <= 0 || !dpi.is_finite() || dpi <= 0.0 {
        return None;
    }
    let valid_line = |line: &LineSeg| {
        line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0 && line.line_height > 0
    };
    let origin = hwpunit_to_px(reset_vpos, dpi);
    if origin >= body.height {
        return None;
    }
    let mut result = None;
    for (owner, para) in following.iter().enumerate() {
        if para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || para.line_segs.is_empty()
            || !para.line_segs.iter().all(valid_line)
        {
            continue;
        }
        for (ci, control) in para.controls.iter().enumerate() {
            let Control::Shape(shape) = control else {
                continue;
            };
            let common = shape.common();
            if common.treat_as_char
                || !matches!(common.text_wrap, TextWrap::TopAndBottom | TextWrap::Square)
                || common.vert_rel_to != VertRelTo::Paper
                || common.layout_vert_align() != VertAlign::Top
                || common.height == 0
                || common.height > i32::MAX as u32
                || common.width == 0
                || common.width > i32::MAX as u32
            {
                continue;
            }
            // 어울림 개체도 원본의 전폭 줄이 완전 프레임 뒤에서 재개할 수 있다.
            // 옆 차선의 줄이나 로컬 되감김을 자리차지 프레임으로 바꾸지 않는다.
            let square_frame = common.text_wrap == TextWrap::Square;
            if square_frame {
                let full_width = |line: &LineSeg| {
                    line.column_start == 0
                        && (hwpunit_to_px(line.segment_width as i32, dpi) - body.width).abs()
                            <= dpi / 7200.0
                };
                if !valid_line(reset_line)
                    || !full_width(reset_line)
                    || !para
                        .line_segs
                        .iter()
                        .all(|line| line.vertical_pos >= reset_vpos && full_width(line))
                    || !para.line_segs.windows(2).all(|lines| {
                        lines[1].vertical_pos >= lines[0].vertical_pos
                            && lines[1].text_start >= lines[0].text_start
                    })
                {
                    continue;
                }
            }
            let caption = super::composer::shape_caption_for_layout(shape);
            if caption.as_ref().is_some_and(|caption| {
                caption.paragraphs.iter().any(|p| {
                    p.stored_text_partition_is_dirty()
                        || p.cell_format_vpos_dirty
                        || p.line_segs.is_empty()
                        || !p.line_segs.iter().all(valid_line)
                        || !p.controls.iter().all(|c| {
                            matches!(
                                c,
                                Control::AutoNumber(_) | Control::Field(_) | Control::Hyperlink(_)
                            )
                        })
                })
            }) {
                continue;
            }
            let frame_height = super::composer::captioned_shape_height_px(
                hwpunit_to_px(common.height as i32, dpi),
                &caption,
                dpi,
            );
            let top_margin = if square_frame {
                i32::from(common.margin.top)
            } else {
                topbottom_shape_top_margin_hu(common)
            };
            let top = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi)
                + hwpunit_to_px(top_margin, dpi);
            let bottom = top + frame_height + hwpunit_to_px(i32::from(common.margin.bottom), dpi);
            if top < 0.0 || !bottom.is_finite() || (bottom - body.y - origin).abs() > dpi / 7200.0 {
                continue;
            }
            let width = hwpunit_to_px(common.width as i32, dpi);
            let offset = hwpunit_to_px(signed_hwpunit(common.horizontal_offset), dpi);
            let (ref_x, ref_width) = if common.horz_rel_to == HorzRelTo::Paper {
                (0.0, paper_width)
            } else {
                (body.x, body.width)
            };
            let mut left = match common.horz_align {
                HorzAlign::Left | HorzAlign::Inside => ref_x + offset,
                HorzAlign::Center => ref_x + (ref_width - width) / 2.0 + offset,
                HorzAlign::Right | HorzAlign::Outside => ref_x + ref_width - width - offset,
            };
            if square_frame && matches!(common.horz_align, HorzAlign::Left | HorzAlign::Inside) {
                left += hwpunit_to_px(i32::from(common.margin.left), dpi);
            }
            if left + width < body.x || left > body.x + body.width {
                continue;
            }
            // 둘 이상의 원본 개체가 같은 원점을 닫으면 소유를 임의로 선택하지 않는다.
            if result.is_some() {
                return None;
            }
            result = Some((
                owner,
                ci,
                ParagraphFloatPlacement {
                    flow: ParagraphFloatFlow::AbsolutePageFrame,
                    anchor_y: 0.0,
                    stored_host_origin: None,
                    stored_successor_line_origin: None,
                    table_left: square_frame.then_some(left),
                    table_top: top - body.y,
                    occupied_bottom: origin,
                },
            ));
        }
    }
    result
}

/// 확정 개체 프레임의 후속 줄은 이미 앞 간격을 포함한 저장 원점을 소유한다.
/// 실제 커서가 그 경계에 있을 때만 측정과 배치가 같은 앞 간격을 한 번 소비한다.
pub(crate) fn stored_frame_successor_shared_spacing_px(
    placements: &std::collections::HashMap<(usize, usize), ParagraphFloatPlacement>,
    para_index: usize,
    spacing_before: f64,
    current_y: f64,
) -> f64 {
    if spacing_before <= 0.0 {
        return 0.0;
    }
    placements
        .iter()
        .find_map(|(&(owner, _), placement)| {
            // [hwpx-cowork] 2026-12-22 ups093: 앞 쪽 앵커에서 그림만 넘어와 쪽 맨 위를 차지한 띠(`computed_picture_next_page_placement`) 뒤 첫 문단은
            // 앵커와 몇 문단 떨어져 있어도 앞 간격이 띠에 묻혀 띠 아래끝에서 시작한다(`max(쪽 위 + 앞 간격, 띠 끝)`). 한/글 2022 줄
            // 기록: issue8732 문단 265(앞 간격 1000, 띠 끝 16285 = 첫 줄), issue5941 문단 144, issue9698 문단 20.
            if placement.stored_successor_line_origin.is_none()
                && placement.stored_host_origin.is_none()
                && placement.table_top == 0.0
                && owner < para_index
                && spacing_before <= placement.occupied_bottom
                && matches!(placement.flow, ParagraphFloatFlow::StoredPicture { next_flow_y }
                    if next_flow_y == placement.occupied_bottom && (next_flow_y - current_y).abs() <= 0.5)
            {
                return Some(spacing_before);
            }
            let origin = placement.stored_successor_line_origin?;
            (owner.checked_add(1) == Some(para_index) && (origin - current_y).abs() <= 0.5)
                .then_some(spacing_before)
        })
        .unwrap_or(0.0)
}

/// [#8149] 글 없는 host 의 문단 기준 자리차지 표 상자 바로 뒤 문단은 한/글이 앞 간격을 그
/// 표의 바깥 아래 여백 안에서 소비한다 — 다음 글줄이 상자 바닥에 놓인다. 저장 사다리가 상자를
/// 인증하면 `stored_frame_successor_shared_spacing_px` 가 같은 일을 하므로, 이 함수는 인증
/// 배치가 없을 때(다음 문단에 저장 줄이 없는 「4.3.x」 제목 등)만 쓴다. 한글문서파일형식 50쪽:
/// 표 317·321 뒤 제목 318·322 가 앞 간격 13.3px 만큼 내려가 표 323 마지막 행이 넘어갔다.
///
/// 앞 간격이 바깥 아래 여백 띠 안에 다 들어갈 때만 앞 간격 전부를 띠가 흡수한다. 앞 간격이
/// 띠보다 크면 한/글은 흡수하지 않는다 — 한/글 Print 는 float_fragment_frames split-rows-60
/// (앞 간격 40.0px > 여백 3.8px) 2쪽 "다음 문단"을 조각 끝 + 여백 + 앞 간격 전부(310.72px)에
/// 둔다. 일부만 빼면 정책연구용역 175쪽(4.0 > 1.9)·1341000 연구보고서 55쪽(7.6 > 1.9)이 어긋난다.
/// 조판과 배치가 같은 직전 항목으로 판정한다.
///
/// 저장 조판에서 다음 문단의 저장 첫 줄이 있으면 그 줄이 증언하는 앞 간격 소비량(커서 + 앞
/// 간격 − 저장 위치)을 쓴다. samples 의 흡수 사례 118곳 중 117곳은 저장 줄이 위 규칙의 흡수량을
/// 증언한다. hwpspec 54쪽 pi=341(이어지는 마지막 조각 뒤 테두리 문단)은 소비 0(저장 vpos 141.8px =
/// 상자 끝 128.4 + 앞 간격 13.3), rowbreak-problem-pages 5쪽 pi=12 는 앞 간격 전부를 증언한다 —
/// 이 경우 흡수량만 빼면 devel 의 `stored_after_partial_table_shared_spacing_px` 가 저장 줄과
/// 맞추던 커서가 어긋나 문단이 내려간다.
pub(crate) fn empty_host_float_successor_absorbed_spacing_px(
    previous_item: Option<&crate::renderer::pagination::PageItem>,
    paragraphs: &[Paragraph],
    para_index: usize,
    spacing_before: f64,
    stored_layout: bool,
    hwpx_container: bool,
    hwp5_origin_hwpx: bool,
    flow_from_body_top: f64,
    dpi: f64,
) -> f64 {
    use crate::renderer::pagination::PageItem;
    if spacing_before <= 0.0 {
        return 0.0;
    }
    let para_idx_of_successor = para_index;
    let (owner, control_index) = match previous_item {
        Some(PageItem::Table {
            para_index,
            control_index,
        }) => (*para_index, *control_index),
        Some(PageItem::PartialTable {
            para_index,
            control_index,
            end_row,
            is_continuation,
            ..
        }) => {
            let complete = paragraphs
                .get(*para_index)
                .and_then(|host| host.controls.get(*control_index))
                .is_some_and(|control| matches!(control, Control::Table(t) if *end_row >= t.row_count as usize));
            if !complete {
                return 0.0;
            }
            // [hwpx-cowork] 2026-12-22 ups093: 앞 쪽에서 이어진 표의 끝 조각 뒤 문단은 띠 아래끝에서 시작한다 — 이 쪽의 글 흐름은 쪽 맨 위라 앞 간격이
            // 띠 안에 묻힌다(`max(글 끝 + 앞 간격, 띠 끝)`). 한/글 2022 줄 기록(upstream 2,361개)에서 앞 간격이 있는 82건(자리차지 80 ·
            // 어울림 2, host 글 유무와 저장 줄 유무 무관) 모두 끝 조각 아래끝 + 바깥 아래 여백이고, 앞 간격을 더한 예는 없다.
            if *is_continuation
                && para_index.checked_add(1) == Some(para_idx_of_successor)
                && flow_from_body_top >= spacing_before
                && paragraphs
                    .get(*para_index)
                    .and_then(|host| host.controls.get(*control_index))
                    .is_some_and(|control| {
                        matches!(control, Control::Table(t)
                            if !t.common.treat_as_char
                                && matches!(t.common.vert_rel_to, crate::model::shape::VertRelTo::Para)
                                && matches!(t.common.text_wrap,
                                    crate::model::shape::TextWrap::TopAndBottom
                                        | crate::model::shape::TextWrap::Square))
                    })
            {
                // 다음 문단의 저장 첫 줄이 이 쪽 커서에서 앞 간격의 일부만 묻혔다고 증언하면(조각 끝 몇 HU 차이) 그 자리를 따른다.
                let witnessed = stored_layout
                    .then(|| paragraphs.get(para_idx_of_successor))
                    .flatten()
                    .filter(|para| {
                        !para.stored_text_partition_is_dirty() && !para.cell_format_vpos_dirty
                    })
                    .and_then(|para| para.line_segs.first())
                    .filter(|line| {
                        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                            == 0
                    })
                    .map(|line| {
                        flow_from_body_top + spacing_before
                            - hwpunit_to_px(line.vertical_pos, dpi)
                    })
                    .filter(|consumed| (-1.0..=spacing_before + 1.0).contains(consumed));
                return witnessed.map_or(spacing_before, |consumed| {
                    consumed.clamp(0.0, spacing_before)
                });
            }
            // 저장 줄이 없는 HWPX 표 호스트와 후속 문단은 여백을 공유한다는
            // 원본 증거가 없다. HWP5 유래 HWPX라도 호스트 저장 줄이 없는 경우에는
            // 이 규칙을 적용한다. 호스트 저장 줄이 보존된 HWP5 유래 사양서의
            // 줄 없는 제목은 원본 HWP의 앞 간격 흡수 계약을 유지한다.
            let missing_line_needs_spacing = hwpx_container
                && (!hwp5_origin_hwpx
                    || paragraphs
                        .get(*para_index)
                        .is_none_or(|host| host.line_segs.is_empty()));
            if *is_continuation
                && paragraphs
                    .get(para_index.saturating_add(1))
                    .and_then(|next| next.line_segs.first())
                    .map_or(missing_line_needs_spacing, |line| {
                        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                            != 0
                    })
            {
                return 0.0;
            }
            (*para_index, *control_index)
        }
        _ => return 0.0,
    };
    if owner.checked_add(1) != Some(para_index) {
        return 0.0;
    }
    let Some(host) = paragraphs.get(owner) else {
        return 0.0;
    };
    if host
        .text
        .chars()
        .any(|c| !c.is_whitespace() && c > '\u{001F}' && c != '\u{FFFC}')
    {
        return 0.0;
    }
    let Some(Control::Table(table)) = host.controls.get(control_index) else {
        return 0.0;
    };
    if !is_para_topbottom_float(&table.common) {
        return 0.0;
    }
    // 다음 문단의 저장 첫 줄이 이 쪽 커서 기준으로 앞 간격 소비량(0..=앞 간격)을 증언하면 그
    // 값을 쓴다. 증언 범위 밖의 vpos(구역·쪽 경계 되감기 등)면 아래 규칙을 그대로 쓴다.
    // [hwpx-cowork] 2026-12-19 E1: 증언은 바깥 아래 여백·세로 오프셋 판정보다 먼저 읽는다 — 여백 규칙은 증언이 없을 때(저장 줄 없는
    // 다음 문단)의 대안이다. 한/글 2022 재저장 HWPX: 여백 0 인 빈 host 표 뒤 문단의 저장 줄이 띠 끝에 있다(18-2 p129 = 33817 =
    // 앞 문단 위 4952 + 표 28865, 앞 간격 700 소비 · p911 = 47824 = 1440 + 46384, 앞 간격 1000 소비 · p131 오프셋 1283 표 뒤 46351) —
    //(paraflow20)의 `max(앵커 글 끝 + 뒤 앞 간격, 앵커 시작 + 개체)` 와 같다. 종전에는 여백(0) < 앞 간격이라 증언을 보기 전에 0 을
    // 돌려줘 띠 끝 위에 앞 간격을 더 얹었다.
    let stored_consumption = stored_layout
        .then(|| paragraphs.get(para_index))
        .flatten()
        .filter(|para| !para.stored_text_partition_is_dirty() && !para.cell_format_vpos_dirty)
        .and_then(|para| para.line_segs.first())
        .filter(|line| {
            line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
        })
        .map(|line| hwpunit_to_px(line.vertical_pos, dpi))
        .filter(|saved_top| *saved_top > 0.0)
        .map(|saved_top| flow_from_body_top + spacing_before - saved_top)
        .filter(|consumed| (-1.0..=spacing_before + 1.0).contains(consumed));
    if let Some(consumed) = stored_consumption {
        return if consumed.abs() <= 1.0 {
            0.0
        } else if (consumed - spacing_before).abs() <= 1.0 {
            spacing_before
        } else {
            consumed.clamp(0.0, spacing_before)
        };
    }
    if signed_hwpunit(table.common.vertical_offset) != 0 {
        return 0.0;
    }
    let outer_bottom = hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi).max(0.0);
    if spacing_before > outer_bottom {
        return 0.0;
    }
    spacing_before
}

/// A genuine source ladder and its independently stored successor close the
/// paragraph's trailing space. This is an endpoint,
/// not a height to add to a cursor that may already include leading spacing.
#[derive(Clone, Copy, Debug)]
pub(crate) struct StoredParagraphSuccessorFlow {
    flow_origin_hu: i32,
    content_bottom_hu: i32,
    flow_end_hu: i32,
}

/// 로컬 전진의 끝은 측정 커서에 속한다. 확정된 출력 축이 있을 때만
/// 같은 값을 paint의 절대 끝점으로 발행할 수 있다.
#[derive(Clone, Copy, Debug)]
pub(crate) struct StoredParagraphFlowProjection {
    pub content_bottom: f64,
    pub advance_end: f64,
    pub paint_end: Option<f64>,
}

impl StoredParagraphSuccessorFlow {
    /// Page bases use the column anchor; lazy bases use the body origin.
    /// Without a column base, preserve the certified local interval at the
    /// accepted cursor. This does not establish an absolute source axis or
    /// move the cursor back to a guessed page origin.
    pub(crate) fn project(
        self,
        current_y: f64,
        base_hu: Option<i32>,
        anchor_y: f64,
        dpi: f64,
    ) -> Option<StoredParagraphFlowProjection> {
        let (flow_origin, content_bottom, flow_end) = if let Some(base) = base_hu {
            (
                anchor_y + hwpunit_to_px(self.flow_origin_hu.checked_sub(base)?, dpi),
                anchor_y + hwpunit_to_px(self.content_bottom_hu.checked_sub(base)?, dpi),
                anchor_y + hwpunit_to_px(self.flow_end_hu.checked_sub(base)?, dpi),
            )
        } else {
            (
                current_y,
                current_y
                    + hwpunit_to_px(
                        self.content_bottom_hu.checked_sub(self.flow_origin_hu)?,
                        dpi,
                    ),
                current_y + hwpunit_to_px(self.flow_end_hu.checked_sub(self.flow_origin_hu)?, dpi),
            )
        };
        // 앞 개체의 실제 점유가 저장 시작을 넘겼으면 같은 저장 축이 아니다.
        // 내용 하단만 검사하면 짧은 제목을 이미 지난 저장 끝으로 되감게 된다.
        (current_y.is_finite()
            && current_y <= flow_origin + hwpunit_to_px(1, dpi)
            && flow_origin <= content_bottom
            && content_bottom <= flow_end)
            .then_some(StoredParagraphFlowProjection {
                content_bottom,
                advance_end: flow_end,
                paint_end: base_hu.map(|_| flow_end),
            })
    }
}

/// 끝 조각 뒤 빈 글줄의 원본 시작이 표 아래 바깥여백을 독립적으로 증언한다.
/// 이미 여백을 소비했거나 저장 축이 현재 쪽과 다르면 등식이 닫히지 않는다.
pub(crate) fn stored_terminal_empty_line_gap(
    next: &Paragraph,
    table: &Table,
    styles: &super::style_resolver::ResolvedStyleSet,
    profile: crate::model::provenance::LayoutCompatibilityProfile,
    flow_end: f64,
    dpi: f64,
) -> Option<f64> {
    use crate::model::paragraph::LineSeg;
    let [line] = next.line_segs.as_slice() else {
        return None;
    };
    if profile.session_edited()
        || !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
        || !is_para_topbottom_float(&table.common)
        || table.outer_margin_bottom <= 0
        || !next.text.trim().is_empty()
        || !next.controls.is_empty()
        || next.stored_text_partition_is_dirty()
        || next.cell_format_vpos_dirty
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.line_height <= 0
        || !flow_end.is_finite()
        || flow_end < 0.0
    {
        return None;
    }
    let source_top = match &next.source_line_seg_vertical_pos {
        Some(source) if source.len() == 1 => source[0],
        Some(_) => return None,
        None => line.vertical_pos,
    };
    let before = styles
        .para_styles
        .get(next.para_shape_id as usize)?
        .spacing_before;
    if source_top < 0 || !before.is_finite() || before < 0.0 {
        return None;
    }
    let before_hu = super::px_to_hwpunit(before, dpi);
    let cursor_hu = super::px_to_hwpunit(flow_end, dpi);
    let margin_hu = i32::from(table.outer_margin_bottom);
    let delta =
        i64::from(source_top) - i64::from(before_hu) - i64::from(cursor_hu) - i64::from(margin_hu);
    (delta.abs() <= 1).then(|| hwpunit_to_px(margin_hu, dpi))
}

/// The first whole table and any host line share one stored column origin.
/// Source coordinates remain separate from the accepted relative placement.
pub(crate) fn stored_table_column_origin(
    para: &Paragraph,
    next: Option<&Paragraph>,
    has_host_line: bool,
    placement: Option<&ParagraphFloatPlacement>,
    dpi: f64,
) -> Option<i32> {
    let source = para.line_segs.first()?.vertical_pos;
    if has_host_line && super::composer::stored_tac_host_frame(para).is_none() {
        placement
            .and_then(|placement| placement.stored_host_origin)
            .map(|origin| source.saturating_sub(super::px_to_hwpunit(origin, dpi)))
    } else {
        Some(stored_textless_float_box_origin(para, next, source).unwrap_or(source))
    }
}

/// 단을 여는 host 에서 저장 줄이 자리차지 표 상자 바로 아래에 있고 그 줄에 글자처럼 취급한 표가
/// 있으면, 그 줄의 단 원점 기준 위끝(HU)을 돌려준다. 줄은 표 상자의 바깥 아래 여백까지 지난 뒤에
/// 시작하므로 표가 전진시킨 높이가 아니라 이 저장 위치가 줄 위끝이다.
pub(crate) fn stored_inline_host_line_top_below_float(
    para: &Paragraph,
    next: Option<&Paragraph>,
) -> Option<i32> {
    para.controls
        .iter()
        .any(|control| matches!(control, Control::Table(t) if t.common.treat_as_char))
        .then_some(())?;
    let source = para.line_segs.first()?.vertical_pos;
    let origin = stored_textless_float_box_origin(para, next, source)?;
    Some(source - origin)
}

/// [#8149] 단 첫머리의 글 없는 host 문단 기준 자리차지 표: 저장 host 줄은 문단 앞 간격 뒤에
/// 있지만 표 상자는 문단 위끝(단 원점)에서 바깥 위 여백만큼 내려 시작한다. 저장 사다리가 다음
/// 줄을 `원점 + 오프셋 + 위 여백 + 높이 + 아래 캡션 + 아래 여백` 에 두면 그 원점이 단의 저장
/// 원점이다. 첫 줄 vpos 를 원점으로 쓰면 그 쪽의 저장 앵커가 모두 앞 간격만큼 위로 읽혀 저장
/// 첫 조각 프레임을 버린다(한글문서파일형식 42쪽: 표 270 줄 500, 다음 줄 18828 =
/// 0 + 566 + 14476 + 1802 + 1984 → 원점 0, 표 273 첫 조각 234.3px).
fn stored_textless_float_box_origin(
    para: &Paragraph,
    next: Option<&Paragraph>,
    source: i32,
) -> Option<i32> {
    // 글자처럼 취급한 표는 host 줄 안의 내용이다. 줄 높이에 이미 들어 있어 표 상자 등식에 끼지 않는다.
    let mut floats = para.controls.iter().filter_map(|control| match control {
        Control::Table(table) if !table.common.treat_as_char => Some(table),
        _ => None,
    });
    let (Some(table), None) = (floats.next(), floats.next()) else {
        return None;
    };
    let line_owns_inline_table = para
        .controls
        .iter()
        .any(|control| matches!(control, Control::Table(t) if t.common.treat_as_char));
    if !textless_float_host_ignoring_inline_tables(para, table)
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        // 쪽을 넘긴 양수 오프셋 표는 오프셋을 버린다(#4068) — 저장 등식이 이 쪽의 상자가 아니다.
        || table.common.vertical_offset != 0
        || table.common.height >= 0x8000_0000
    {
        return None;
    }
    let next = next?;
    let next_line = next.line_segs.first().filter(|line| {
        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
    })?;
    if next.stored_text_partition_is_dirty() || next.cell_format_vpos_dirty {
        return None;
    }
    let frame = i64::from(table.common.vertical_offset)
        + i64::from(table.outer_margin_top)
        + i64::from(table.common.height)
        + stored_empty_host_frame::stored_bottom_caption_hu(table)?
        + i64::from(table.outer_margin_bottom);
    let origin = i64::from(next_line.vertical_pos) - frame;
    // 저장 host 줄이 앞 간격 뒤, 표 위 바깥 여백 띠 안에서 시작하는 형상. 다음 줄만으로 원점을
    // 정하므로 표 아래에 놓인 host 줄은 이 갈래의 증거가 아니다(issue7198 첫 쪽).
    if !line_owns_inline_table
        && (0..i64::from(source)).contains(&origin)
        && i64::from(source) < origin + i64::from(table.outer_margin_top)
    {
        return i32::try_from(origin).ok();
    }
    // host 줄이 표 상자 바로 아래(`원점 + 상자`)에 있고 다음 줄이 그 한 줄 전진 뒤에 있으면
    // 그 원점도 같은 등식의 해다(36388005: 0 + 140 + 16653 + 852 = host 17645, 다음 줄
    // 17645 + 1200 + 240 = 19085). 위 갈래가 쓰는 "다음 줄 − 상자" 는 host 줄 전진을 빼지 않아
    // 이 형상에서 1440 으로 어긋나므로 host 줄에서 상자를 뺀다.
    let [host] = para.line_segs.as_slice() else {
        return None;
    };
    if host.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0 {
        return None;
    }
    let below_origin = i64::from(source) - frame;
    let host_advance = i64::from(host.line_height) + i64::from(host.line_spacing);
    (below_origin >= 0 && i64::from(next_line.vertical_pos) == i64::from(source) + host_advance)
        .then(|| i32::try_from(below_origin).ok())
        .flatten()
}

/// A saved restart at the current paragraph's own before-margin is a page
/// origin when both the prior accepted flow end and the new ladder agree.
/// Unlike a near-top threshold, the margin can have any valid source size.
pub(crate) fn stored_margin_page_restart(
    previous: &Paragraph,
    current: &Paragraph,
    next: Option<&Paragraph>,
    styles: &super::style_resolver::ResolvedStyleSet,
    frame_origin_hu: i32,
    actual_previous_end: f64,
    dpi: f64,
) -> bool {
    use crate::model::paragraph::LineSeg;
    let Some(last) = previous.line_segs.last() else {
        return false;
    };
    let Some(first) = current.line_segs.first() else {
        return false;
    };
    // Rebasing a paragraph that already moved to a new physical page does
    // not establish another page break at the following saved restart. This
    // certificate requires both ladders in the original page-relative frame.
    if frame_origin_hu != 0
        || previous.stored_text_partition_is_dirty()
        || previous.cell_format_vpos_dirty
        || current.stored_text_partition_is_dirty()
        || current.cell_format_vpos_dirty
        || !previous.controls.is_empty()
        || !current.controls.is_empty()
        || current.text.trim().is_empty()
        || last.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || last.line_height <= 0
        || last.line_spacing < 0
        || first.vertical_pos <= 0
        || first.vertical_pos >= last.vertical_pos
        || !super::layout::stored_first_margin_is_page_relative(current, next, styles, dpi)
    {
        return false;
    }
    let after = styles
        .para_styles
        .get(previous.para_shape_id as usize)
        .map_or(0.0, |style| style.spacing_after);
    let source_end =
        i64::from(last.vertical_pos) + i64::from(last.line_height) + i64::from(last.line_spacing)
            - i64::from(frame_origin_hu);
    source_end >= 0
        && source_end <= i64::from(i32::MAX)
        && actual_previous_end.is_finite()
        && after.is_finite()
        && after >= 0.0
        && (hwpunit_to_px(source_end as i32, dpi) + after - actual_previous_end).abs()
            <= hwpunit_to_px(1, dpi)
}

pub(crate) fn stored_paragraph_successor_flow(
    para: &Paragraph,
    next: &Paragraph,
    styles: &super::style_resolver::ResolvedStyleSet,
    profile: crate::model::provenance::LayoutCompatibilityProfile,
    dpi: f64,
) -> Option<StoredParagraphSuccessorFlow> {
    use crate::model::paragraph::LineSeg;
    use stored_column_spacing::source_line_position;

    let text_before_flow_table = para.controls.is_empty()
        && !para.text.trim().is_empty()
        && next.text.trim().is_empty()
        && next.controls.iter().any(|control| {
            // TAC의 저장 줄이 실제 표 바깥 상자 전체를 소유할 때만 같은
            // 후속 원점이다. 캡션 등 다른 점유가 섞인 줄을 표 원점으로 대체하지 않는다.
            matches!(control, Control::Table(table)
                if is_para_topbottom_float(&table.common)
                    || (table.common.treat_as_char
                        && super::layout::LayoutEngine::tac_stored_band_is_outer_box(next, table)))
        });
    // A single TAC shape owns its saved line box. A plain successor can prove
    // that the trailing band is real even when paint collapses the empty text
    // run and subsequently reserves the shape's box separately.
    let inline_shape_before_text = matches!(para.controls.as_slice(), [Control::Shape(_)])
        && stored_column_spacing::closed_inline_object_line(para)
        && next.controls.is_empty()
        && !next.text.trim().is_empty()
        && next.column_type == crate::model::paragraph::ColumnBreakType::None;

    if profile.session_edited()
        || !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
        || !(text_before_flow_table || inline_shape_before_text)
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || next.stored_text_partition_is_dirty()
        || next.cell_format_vpos_dirty
        || para.line_segs.iter().any(|line| {
            line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || line.vertical_pos < 0
                || line.line_height <= 0
                || line.line_spacing < 0
        })
        || para.line_segs.windows(2).any(|pair| {
            pair[0]
                .vertical_pos
                .checked_add(pair[0].line_height)
                .is_none_or(|bottom| bottom > pair[1].vertical_pos)
        })
    {
        return None;
    }
    let last = para.line_segs.last()?;
    let after = next.line_segs.first()?;
    if after.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0 {
        return None;
    }
    let own_style = styles.para_styles.get(para.para_shape_id as usize)?;
    let spacing_before = own_style.spacing_before;
    let spacing_after = own_style.spacing_after;
    let next_before = styles
        .para_styles
        .get(next.para_shape_id as usize)?
        .spacing_before;
    let hu_per_px = 1.0 / hwpunit_to_px(1, dpi);
    let flow_origin_hu =
        source_line_position(para, 0)?.checked_sub((spacing_before * hu_per_px).round() as i32)?;
    let content_bottom_hu = source_line_position(para, para.line_segs.len().checked_sub(1)?)?
        .checked_add(last.line_height)?;
    let flow_end_hu = content_bottom_hu
        .checked_add(last.line_spacing)?
        .checked_add((spacing_after * hu_per_px).round() as i32)?;
    (spacing_before.is_finite()
        && spacing_before >= 0.0
        && spacing_after.is_finite()
        && spacing_after >= 0.0
        && next_before.is_finite()
        && next_before >= 0.0
        && flow_end_hu.checked_add((next_before * hu_per_px).round() as i32)
            == Some(source_line_position(next, 0)?))
    .then_some(StoredParagraphSuccessorFlow {
        flow_origin_hu,
        content_bottom_hu,
        flow_end_hu,
    })
}

/// 두 프레임 셀의 선언 총높이와 후속 글줄이 독립적으로 첫 상자의 끝을 정한다.
/// 여러 쪽에 걸친 셀의 저장 사다리는 이 계약에 해당하지 않는다.
pub(crate) fn stored_two_frame_successor_origin_hu(
    table: &Table,
    successor: &Paragraph,
) -> Option<i32> {
    let [cell] = table.cells.as_slice() else {
        return None;
    };
    let [line] = successor.line_segs.as_slice() else {
        return None;
    };
    if cell.dirty_flag
        || table.row_count != 1
        || table.col_count != 1
        || table.common.height == 0
        || cell.height > i32::MAX as u32
        || successor.stored_text_partition_is_dirty()
        || successor.cell_format_vpos_dirty
        || !successor.controls.is_empty()
        || !successor.text.trim().is_empty()
        || line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.vertical_pos <= 0
    {
        return None;
    }
    let mut previous = None;
    let mut resets = 0;
    let mut flat_index = 0;
    for para in &cell.paragraphs {
        if para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || para.line_segs.is_empty()
        {
            return None;
        }
        for (index, seg) in para.line_segs.iter().enumerate() {
            if seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || seg.vertical_pos < 0
                || seg.line_height <= 0
            {
                return None;
            }
            // The first line on each side of a page may both have origin zero.
            // Only a same-paragraph restart followed by the next complete
            // stored line advance distinguishes this from local paragraph axes.
            let zero_restart = index == 1
                && para.line_segs[0].vertical_pos == 0
                && seg.vertical_pos == 0
                && para.line_segs.get(2).is_some_and(|next| {
                    next.vertical_pos == seg.line_height.saturating_add(seg.line_spacing.max(0))
                });
            if previous.is_some_and(|pos| seg.vertical_pos < pos)
                || zero_restart
                || previous.is_some_and(|pos| flat_index == 1 && pos == 0 && seg.vertical_pos == 0)
            {
                if seg.vertical_pos != 0 {
                    return None;
                }
                resets += 1;
            }
            previous = Some(seg.vertical_pos);
            flat_index += 1;
        }
    }
    let extent = i64::from(table.common.height) + i64::from(line.vertical_pos)
        - i64::from(table.outer_margin_top)
        - i64::from(table.outer_margin_bottom);
    (resets == 1 && extent == i64::from(cell.height)).then_some(line.vertical_pos)
}

/// 실제 재조판에서 확정한 호스트 줄. 문자 위치는 `Paragraph.text`의 scalar 축,
/// 세로 위치는 spacing-before를 제외한 첫 텍스트 줄 상대 px다.
#[derive(Debug, Clone, Copy)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct ParagraphHostLine {
    pub char_start: usize,
    pub top: f64,
    pub height: f64,
}

/// [hwpx-cowork] 2026-12-18 계산 줄(저장 줄 없는 문단)에서 글자 위치 `char_pos` 에 있는 0폭 제어문자(문단 기준 개체)가 속한 줄.
///
/// 글자 없는 개체 줄 — 줄 폭을 채우는 블록 글자처럼 표의 줄(composer `block_tac_split_pos`) — 은 뒤 글줄과 같은 `char_start` 를
/// 가진다. 한/글은 폭 없는 제어문자와 그 뒤 빈칸을 앞 줄 끝에 남기고 첫 보이는 글자 앞에서 줄을 바꾼다: 한/글 2022 다시 저장본
/// (기관 서식 실험 2026-12-18 샘플 01 결과 문단 4 = [문단 기준 자리차지 표][글자처럼 띠 표]"  □ 직위 주요 업무")의 둘째 줄
/// textpos 18 = 제어 둘 16 + 빈칸 2 — 두 제어 모두 첫 줄이고, 자리차지 표는 문단 위끝 + 세로 오프셋(26252 + 6527)에 놓여 뒤 문단이
/// 51876 에서 시작한다. 그래서 같은 시작 위치의 줄이 여럿이고 제어문자가 바로 그 위치에 있으면 그 무리의 **첫 줄**(개체 줄)
/// 소속이다. 그 위치보다 뒤(앞 글자가 같은 줄에 있는 자리)의 제어문자는 종전대로 그 위치를 덮는 마지막 줄. 줄 시작이 하나뿐인
/// 경계(앞 줄이 그 위치에서 끝나는 글 줄 바꿈)도 종전과 같다 — 이 함수는 같은 시작 줄 무리의 고르기만 바꾼다.
/// 저장 줄은 UTF-16 경계로 따로 정한다(`stored_control_line_indices`).
pub(crate) fn computed_control_line_index<T>(
    lines: &[T],
    char_start: impl Fn(&T) -> usize,
    char_pos: usize,
) -> Option<usize> {
    let last = lines.iter().rposition(|line| char_start(line) <= char_pos)?;
    let start = char_start(&lines[last]);
    if start != char_pos {
        return Some(last);
    }
    let mut first = last;
    while first > 0 && char_start(&lines[first - 1]) == start {
        first -= 1;
    }
    Some(first)
}

/// 양수 앞 간격을 가진 빈 후속 줄의 기존 저장 프레임 계약.
/// 다음 문단/실제 앞 커서를 받지 않는 호출은 0앞간격으로 흐름을 되감지 않는다.
pub fn stored_picture_successor_placement(
    para: &Paragraph,
    successor: &Paragraph,
    spacing_before: f64,
    successor_spacing_before: f64,
    frame_vpos: i32,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    stored_picture_successor_with_following_placement(
        para,
        successor,
        None,
        spacing_before,
        0.0,
        successor_spacing_before,
        frame_vpos,
        f64::NAN,
        None,
        dpi,
    )
}

/// 그림 호스트의 저장 프레임 끝과 후속 줄이 같은 흐름을 소유하는지 확인한다.
/// 양수 앞 간격이 없거나 글자를 가진 후속 줄은 다음 저장 줄까지의 전진(그 줄의 앞 간격
/// 포함)과 실제 앞 커서도 일치해야 한다. 그림과 줄이 기하적으로 닿는다는 사실만으로
/// 흐름을 되감지 않는다 — 글자 있는 후속 줄은 세 독립 기록(그림 하단 = 후속 저장 줄,
/// 후속 줄 끝 + 다음 앞 간격 = 다음 저장 줄, 스냅된 실제 커서 = 그림 앵커)이 모두 맞을 때만
/// 이 프레임을 따른다.
/// 호스트의 0폭 줄은 그림이 소유하며, 후속 빈 줄은 자신의 음수 간격도 보존한다.
/// 독립 글줄을 가진 호스트는 실제 조판한 끝까지 그림 앞에 들어가야 한다.
/// 편집/합성·명시 경계는 호출자와 이 함수의 저장 계약에서 제외한다.
/// 아래 캡션이 전체 개체 프레임을 닫은 경우도 같은 후속 앞 간격 계약을 쓴다.
#[allow(clippy::too_many_arguments)]
pub(crate) fn stored_picture_successor_with_following_placement(
    para: &Paragraph,
    successor: &Paragraph,
    following: Option<(&Paragraph, f64)>,
    spacing_before: f64,
    spacing_after: f64,
    successor_spacing_before: f64,
    frame_vpos: i32,
    actual_host_flow_y: f64,
    actual_host_flow_end: Option<f64>,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    if let Some(placement) = stored_captioned_picture_successor_placement(
        para,
        successor,
        spacing_before,
        successor_spacing_before,
        frame_vpos,
        actual_host_flow_y,
        dpi,
    ) {
        return Some(placement);
    }
    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return None;
    };
    let [host] = para.line_segs.as_slice() else {
        return None;
    };
    let next = successor.line_segs.first()?;
    let common = &picture.common;
    let independent_host_line = host.segment_width > 0;
    if (host.segment_width == 0 && para.text.chars().any(|c| c > '\u{001f}' && c != '\u{fffc}'))
        || host.segment_width < 0
        || para.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || !successor.controls.is_empty()
        || successor.column_type != crate::model::paragraph::ColumnBreakType::None
        || host.tag & 0x8000_0000 != 0
        || next.tag & 0x8000_0000 != 0
        || host.line_height <= 0
        || next.line_height <= 0
        || common.treat_as_char
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || common.margin.top != 0
        || picture.caption.is_some()
        || !dpi.is_finite()
        || dpi <= 0.0
        || !spacing_before.is_finite()
        || !spacing_after.is_finite()
        || spacing_after < 0.0
        || !successor_spacing_before.is_finite()
        || successor_spacing_before < 0.0
    {
        return None;
    }
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let anchor_y = host_y - spacing_before;
    let top = anchor_y + hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let (_, height) = picture_flow_frame_size_hu(picture);
    let bottom =
        top + hwpunit_to_px(height, dpi) + hwpunit_to_px(i32::from(common.margin.bottom), dpi);
    if independent_host_line
        && (!actual_host_flow_y.is_finite()
            || (actual_host_flow_y - anchor_y).abs() > dpi / 7200.0
            || !actual_host_flow_end
                .is_some_and(|end| end.is_finite() && end <= top + dpi / 7200.0))
    {
        return None;
    }
    let next_y = hwpunit_to_px(next.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let successor_has_text = !successor.text.is_empty();
    if successor_spacing_before == 0.0 || successor_has_text || independent_host_line {
        let (following, following_spacing_before) = following?;
        let after = following.line_segs.first()?;
        let advance = next.line_height.checked_add(next.line_spacing)?;
        let advance_px = hwpunit_to_px(advance, dpi) + following_spacing_before;
        let after_px = hwpunit_to_px(after.vertical_pos.checked_sub(next.vertical_pos)?, dpi);
        // 가시 후속 줄도 자신의 앞 간격을 가질 수 있다. 그림 끝·뒤 줄의
        // 실제 전진·스냅 호스트가 같은 저장 프레임을 증명하면 이미 포함된
        // 앞 간격을 논리 원점에서 빼고 실제 글줄이 한 번만 소비하게 한다.
        if successor.line_segs.len() != 1
            || following.column_type != crate::model::paragraph::ColumnBreakType::None
            || after.tag & 0x8000_0000 != 0
            || advance <= 0
            || !following_spacing_before.is_finite()
            || following_spacing_before < 0.0
            || (after_px - advance_px).abs() > dpi / 7200.0
            || !actual_host_flow_y.is_finite()
            || (actual_host_flow_y - anchor_y).abs() > dpi / 7200.0
        {
            return None;
        }
    }
    // 정수 HWPUNIT의 반올림 1단위만 허용하며 픽셀 여유를 더하지 않는다.
    if anchor_y < 0.0 || height <= 0 || (bottom + spacing_after - next_y).abs() > dpi / 7200.0 {
        return None;
    }
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::StoredPicture {
            next_flow_y: next_y - successor_spacing_before,
        },
        anchor_y,
        stored_host_origin: Some(host_y),
        stored_successor_line_origin: None,
        table_left: None,
        table_top: top,
        occupied_bottom: bottom,
    })
}

/// 같은 저장 호스트의 그림·아래 캡션 상자를 합집합으로 예약한다.
/// 다음 저장 원점 또는 명시 쪽 경계가 같은 프레임을 닫아야 한다.
#[allow(clippy::too_many_arguments)]
pub(crate) fn stored_picture_group_frame_placement(
    para: &Paragraph,
    successor: &Paragraph,
    spacing_before: f64,
    successor_spacing_before: f64,
    frame_vpos: i32,
    actual_host_flow_y: f64,
    dpi: f64,
) -> Option<Vec<ParagraphFloatPlacement>> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};

    let [host] = para.line_segs.as_slice() else {
        return None;
    };
    let next = successor.line_segs.first()?;
    if para.controls.len() < 2
        || para.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || [host, next].iter().any(|line| {
            line.line_height <= 0 || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        })
        || !matches!(
            successor.column_type,
            ColumnBreakType::None | ColumnBreakType::Page
        )
        || ![
            dpi,
            spacing_before,
            successor_spacing_before,
            actual_host_flow_y,
        ]
        .iter()
        .all(|value| value.is_finite())
        || dpi <= 0.0
        || spacing_before < 0.0
        || successor_spacing_before < 0.0
    {
        return None;
    }
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let anchor_y = host_y - spacing_before;
    let unit = dpi / 7200.0;
    if anchor_y < 0.0 || (actual_host_flow_y - anchor_y).abs() > unit {
        return None;
    }
    let mut bottom = host_y + hwpunit_to_px(host.line_height, dpi);
    let mut tops = Vec::with_capacity(para.controls.len());
    for control in &para.controls {
        let Control::Picture(picture) = control else {
            return None;
        };
        let (height, caption_space) = stored_group_picture_height(picture, dpi)?;
        let top = anchor_y + hwpunit_to_px(signed_hwpunit(picture.common.vertical_offset), dpi);
        let text_bottom = host_y + hwpunit_to_px(host.line_height, dpi);
        if top < anchor_y || (para_has_non_whitespace_text(para) && top < text_bottom) {
            return None;
        }
        let picture_bottom = top + height + caption_space;
        bottom = bottom.max(picture_bottom);
        tops.push(top);
    }
    let successor_origin = if successor.column_type == ColumnBreakType::None {
        let next_y = hwpunit_to_px(next.vertical_pos.checked_sub(frame_vpos)?, dpi);
        if (bottom - next_y).abs() > unit {
            return None;
        }
        Some(next_y)
    } else {
        None
    };
    Some(
        tops.into_iter()
            .map(|top| ParagraphFloatPlacement {
                flow: ParagraphFloatFlow::StoredPictureGroup {
                    next_flow_y: bottom
                        - successor_origin.map_or(0.0, |_| successor_spacing_before),
                },
                anchor_y,
                stored_host_origin: Some(host_y),
                stored_successor_line_origin: successor_origin,
                table_left: None,
                table_top: top,
                occupied_bottom: bottom,
            })
            .collect(),
    )
}

/// 원본 그림과 아래 캡션의 같은 물리 상자를 두 저장 프레임 경로가 사용한다.
fn stored_group_picture_height(picture: &Picture, dpi: f64) -> Option<(f64, f64)> {
    use crate::model::paragraph::LineSeg;
    use crate::model::shape::CaptionDirection;
    let common = &picture.common;
    if common.treat_as_char
        || !common.flow_with_text
        || common.allow_overlap
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || common.margin.top != 0
    {
        return None;
    }
    let caption_spacing = if let Some(caption) = &picture.caption {
        if caption.direction != CaptionDirection::Bottom
            || caption.spacing < 0
            || caption.paragraphs.is_empty()
            || caption.paragraphs.iter().any(|p| {
                p.stored_text_partition_is_dirty()
                    || p.cell_format_vpos_dirty
                    || p.line_segs.is_empty()
                    || !p
                        .controls
                        .iter()
                        .all(|c| matches!(c, Control::AutoNumber(_)))
                    || p.line_segs.iter().any(|line| {
                        line.line_height <= 0
                            || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                    })
            })
        {
            return None;
        }
        hwpunit_to_px(i32::from(caption.spacing), dpi)
    } else {
        0.0
    };
    let (width, height) = picture_flow_frame_size_hu(picture);
    let caption_height = super::composer::caption_height_px(&picture.caption, dpi);
    if width <= 0 || height <= 0 || !caption_height.is_finite() {
        return None;
    }
    Some((
        hwpunit_to_px(height, dpi) + hwpunit_to_px(i32::from(common.margin.bottom), dpi),
        caption_spacing + caption_height,
    ))
}

/// 앞 저장 줄 끝과 뒤 빈 호스트 사이를 가로로 나란한 그림 행이 정확히 소유한다.
/// 음수 오프셋을 가진 개별 앵커는 그 행의 공통 위끝으로 투영하며,
/// 호스트 줄과 다음 본문까지 닫히는 경우에만 이미 소비한 그림 높이를 다시 빼지 않는다.
#[allow(clippy::too_many_arguments)]
pub(crate) fn stored_picture_group_before_host_placement(
    previous: &Paragraph,
    para: &Paragraph,
    successor: &Paragraph,
    spacing_after: f64,
    successor_spacing_before: f64,
    frame_vpos: i32,
    actual_host_flow_y: f64,
    dpi: f64,
) -> Option<Vec<ParagraphFloatPlacement>> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    let [host] = para.line_segs.as_slice() else {
        return None;
    };
    let prev = previous.line_segs.last()?;
    let next = successor.line_segs.first()?;
    if para.controls.len() < 2
        || para_has_non_whitespace_text(para)
        || [previous, para, successor]
            .iter()
            .any(|p| p.stored_text_partition_is_dirty())
        || para.column_type != ColumnBreakType::None
        || successor.column_type != ColumnBreakType::None
        || [prev, host, next].iter().any(|line| {
            line.line_height <= 0 || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        })
        || ![
            dpi,
            spacing_after,
            successor_spacing_before,
            actual_host_flow_y,
        ]
        .iter()
        .all(|value| value.is_finite())
        || dpi <= 0.0
        || spacing_after < 0.0
        || successor_spacing_before < 0.0
    {
        return None;
    }
    let prev_end = prev
        .vertical_pos
        .checked_add(prev.line_height)?
        .checked_add(prev.line_spacing)?;
    let top = hwpunit_to_px(prev_end.checked_sub(frame_vpos)?, dpi);
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let next_y = hwpunit_to_px(next.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let next_flow_y = next_y - successor_spacing_before;
    let host_end = host_y
        + hwpunit_to_px(host.line_height.checked_add(host.line_spacing)?, dpi)
        + spacing_after;
    let unit = dpi / 7200.0;
    if top < 0.0 || (top - actual_host_flow_y).abs() > unit || (host_end - next_flow_y).abs() > unit
    {
        return None;
    }
    let (max_height, offsets) = stored_parallel_picture_row(para, dpi)?;
    if offsets.iter().any(|offset| *offset >= 0) || (top + max_height - host_y).abs() > unit {
        return None;
    }
    Some(
        offsets
            .into_iter()
            .map(|offset| ParagraphFloatPlacement {
                flow: ParagraphFloatFlow::StoredPictureGroup { next_flow_y },
                anchor_y: top - hwpunit_to_px(offset, dpi),
                stored_host_origin: Some(host_y),
                stored_successor_line_origin: Some(next_y),
                table_left: None,
                table_top: top,
                occupied_bottom: host_y,
            })
            .collect(),
    )
}

/// 같은 가로 기준의 겹치지 않는 그림 행에서 공통 높이와 원래 오프셋을 구한다.
fn stored_parallel_picture_row(para: &Paragraph, dpi: f64) -> Option<(f64, Vec<i32>)> {
    if para.controls.len() < 2 {
        return None;
    }
    let mut max_height = 0.0f64;
    let mut offsets = Vec::with_capacity(para.controls.len());
    let mut intervals = Vec::with_capacity(para.controls.len());
    let mut horizontal_reference = None;
    for control in &para.controls {
        let Control::Picture(picture) = control else {
            return None;
        };
        let common = &picture.common;
        let (height, caption_space) = stored_group_picture_height(picture, dpi)?;
        let offset = signed_hwpunit(common.vertical_offset);
        if common.horz_align != HorzAlign::Left {
            return None;
        }
        if horizontal_reference.is_some_and(|reference| reference != common.horz_rel_to) {
            return None;
        }
        horizontal_reference = Some(common.horz_rel_to);
        let (width, _) = picture_flow_frame_size_hu(picture);
        let left =
            i64::from(signed_hwpunit(common.horizontal_offset)) - i64::from(common.margin.left);
        let right = left
            + i64::from(width)
            + i64::from(common.margin.left)
            + i64::from(common.margin.right);
        intervals.push((left, right));
        offsets.push(offset);
        max_height = max_height.max(height + caption_space);
    }
    intervals.sort_unstable();
    if intervals.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return None;
    }
    Some((max_height, offsets))
}

/// 그림과 아래 캡션의 실측 끝이 뒤 저장 줄을 닫으면 그 줄의 앞 간격은
/// 이미 개체 프레임에 포함된다. 빈 호스트의 실제 원점도 같아야 한다.
#[allow(clippy::too_many_arguments)]
fn stored_captioned_picture_successor_placement(
    para: &Paragraph,
    successor: &Paragraph,
    spacing_before: f64,
    successor_spacing_before: f64,
    frame_vpos: i32,
    actual_host_flow_y: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    use crate::model::shape::CaptionDirection;

    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return None;
    };
    // 같은 저장 시각 줄의 좌우 조각도 하나의 그림 호스트 원점을 공유한다.
    let host = super::layout::stored_single_visual_line(para)?;
    let next = successor.line_segs.first()?;
    let caption = picture.caption.as_ref()?;
    let common = &picture.common;
    if para_has_non_whitespace_text(para)
        || para.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || !successor.controls.is_empty()
        || successor.column_type != ColumnBreakType::None
        || para.cell_format_vpos_dirty
        || successor.cell_format_vpos_dirty
        || para.line_segs.iter().any(|line| {
            line.line_height <= 0 || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        })
        || successor.line_segs.iter().any(|line| {
            line.line_height <= 0 || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        })
        || common.treat_as_char
        || !common.flow_with_text
        || common.allow_overlap
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || common.margin.top != 0
        || !matches!(
            caption.direction,
            CaptionDirection::Top | CaptionDirection::Bottom
        )
        || caption.spacing < 0
        || caption.paragraphs.is_empty()
        || caption.paragraphs.iter().any(|p| {
            p.stored_text_partition_is_dirty()
                || p.cell_format_vpos_dirty
                || p.line_segs.is_empty()
                || !p
                    .controls
                    .iter()
                    .all(|c| matches!(c, Control::AutoNumber(_)))
                || p.line_segs.iter().any(|line| {
                    line.line_height <= 0 || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                })
        })
        || ![
            dpi,
            spacing_before,
            successor_spacing_before,
            actual_host_flow_y,
        ]
        .iter()
        .all(|value| value.is_finite())
        || dpi <= 0.0
        || spacing_before < 0.0
        || successor_spacing_before < 0.0
    {
        return None;
    }
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let anchor_y = host_y - spacing_before;
    let top = anchor_y + hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let (_, height) = picture_flow_frame_size_hu(picture);
    let caption_height = super::composer::caption_height_px(&picture.caption, dpi);
    let bottom = top
        + hwpunit_to_px(height, dpi)
        + hwpunit_to_px(
            i32::from(common.margin.bottom) + i32::from(caption.spacing),
            dpi,
        )
        + caption_height;
    let next_y = hwpunit_to_px(next.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let unit = dpi / 7200.0;
    if anchor_y < 0.0
        || height <= 0
        || caption_height <= 0.0
        || !caption_height.is_finite()
        || (actual_host_flow_y - anchor_y).abs() > unit
        || (bottom - next_y).abs() > unit
    {
        return None;
    }
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::StoredPicture {
            next_flow_y: next_y - successor_spacing_before,
        },
        anchor_y,
        stored_host_origin: Some(host_y),
        stored_successor_line_origin: Some(next_y),
        table_left: None,
        table_top: top,
        occupied_bottom: bottom,
    })
}

/// 본문 끝 그림의 소유 줄과 뒤 문단의 저장 어울림 경계가 같은 프레임을 증명한다.
/// 첫 줄 기준 추정 대신 컨트롤의 UTF-16 소유 줄을 배치와 예약에 함께 전달한다.
pub(crate) fn stored_tail_square_picture_placement(
    para: &Paragraph,
    successor: &Paragraph,
    control_index: usize,
    actual_host_flow_y: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    use crate::model::paragraph::LineSeg;
    let Control::Picture(picture) = para.controls.get(control_index)? else {
        return None;
    };
    let common = &picture.common;
    let valid = |para: &Paragraph| {
        !para.stored_text_partition_is_dirty()
            && !para.line_segs.is_empty()
            && para.line_segs.iter().all(|line| {
                line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0 && line.line_height > 0
            })
            && para.line_segs.windows(2).all(|pair| {
                pair[1].vertical_pos >= pair[0].vertical_pos
                    && pair[1].text_start >= pair[0].text_start
            })
    };
    if !valid(para)
        || !valid(successor)
        || para.text.trim().is_empty()
        || common.treat_as_char
        || common.text_wrap != TextWrap::Square
        || common.vert_rel_to != VertRelTo::Para
        || common.horz_rel_to != HorzRelTo::Column
        || common.layout_vert_align() != VertAlign::Top
        || common.horz_align != HorzAlign::Left
        || !common.flow_with_text
        || !actual_host_flow_y.is_finite()
        || !dpi.is_finite()
        || dpi <= 0.0
    {
        return None;
    }
    let owner = *stored_control_line_indices(para)?.get(control_index)?;
    if owner == 0 || owner + 1 != para.line_segs.len() {
        return None;
    }
    let first = para.line_segs.first()?;
    let line = para.line_segs.get(owner)?;
    let top = i64::from(line.vertical_pos) + i64::from(signed_hwpunit(common.vertical_offset));
    let left = signed_hwpunit(common.horizontal_offset);
    let (width, height) = picture_flow_frame_size_hu(picture);
    let right = left.checked_add(width)?;
    // 마지막 본문 줄은 그림 위에서 완결되고, 뒤 저장 줄의 양쪽 경계는
    // 같은 그림의 좌우를 정확히 가리켜야 한다. 줄 위치만으로는 인정하지 않는다.
    if width <= 0
        || height <= 0
        || line.vertical_pos <= first.vertical_pos
        || top < i64::from(line.vertical_pos) + i64::from(line.line_height)
        || !successor.line_segs.iter().any(|before| {
            let end = i64::from(before.vertical_pos) + i64::from(before.line_height);
            i64::from(before.vertical_pos) <= top
                && top < end
                && before.column_start + before.segment_width as i32 == left
                && successor.line_segs.iter().any(|after| {
                    after.vertical_pos == before.vertical_pos && after.column_start == right
                })
        })
    {
        return None;
    }
    let anchor_y = actual_host_flow_y + hwpunit_to_px(line.vertical_pos - first.vertical_pos, dpi);
    let top = anchor_y + hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::Exclusion,
        anchor_y,
        stored_host_origin: Some(actual_host_flow_y),
        stored_successor_line_origin: None,
        table_left: None,
        table_top: top,
        occupied_bottom: top + hwpunit_to_px(height, dpi),
    })
}

/// 그림 앞의 저장 줄 끝, 그림 프레임, 뒤쪽 호스트 줄과 후속 줄이 모두
/// 같은 저장 축에서 닫힐 때만 그림이 호스트 텍스트 앞의 공간을 소유한다.
/// 실제 앞 흐름도 그 경계에 있어야 하므로 편집되거나 누락된 공간을 되감지 않는다.
#[allow(clippy::too_many_arguments)]
pub(crate) fn stored_picture_before_host_placement(
    previous: &Paragraph,
    para: &Paragraph,
    successor: &Paragraph,
    spacing_after: f64,
    successor_spacing_before: f64,
    frame_vpos: i32,
    actual_host_flow_y: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return None;
    };
    let [host] = para.line_segs.as_slice() else {
        return None;
    };
    let prev = previous.line_segs.last()?;
    let next = successor.line_segs.first()?;
    let common = &picture.common;
    if para.column_type != crate::model::paragraph::ColumnBreakType::None
        || successor.column_type != crate::model::paragraph::ColumnBreakType::None
        || [prev, host, next]
            .iter()
            .any(|line| line.tag & 0x8000_0000 != 0 || line.line_height <= 0)
        || common.treat_as_char
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || !dpi.is_finite()
        || dpi <= 0.0
        || !actual_host_flow_y.is_finite()
        || !spacing_after.is_finite()
        || !successor_spacing_before.is_finite()
    {
        return None;
    }
    let prev_end = prev
        .vertical_pos
        .checked_add(prev.line_height)?
        .checked_add(prev.line_spacing)?;
    let anchor_y = hwpunit_to_px(prev_end.checked_sub(frame_vpos)?, dpi);
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let top = anchor_y + hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let (_, height) = picture_flow_frame_size_hu(picture);
    // 글자 표시 여부와 별개로 저장 호스트 줄은 그림·캡션 뒤의 공간을 소유한다.
    let bottom = top
        + super::composer::captioned_picture_height_px(picture, dpi)
        + hwpunit_to_px(
            i32::from(common.margin.top) + i32::from(common.margin.bottom),
            dpi,
        );
    let host_end = host_y
        + hwpunit_to_px(host.line_height.checked_add(host.line_spacing)?, dpi)
        + spacing_after;
    let next_y = hwpunit_to_px(next.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let next_flow_y = next_y - successor_spacing_before;
    let unit = dpi / 7200.0;
    if anchor_y < 0.0
        || top < anchor_y
        || height <= 0
        || (actual_host_flow_y - anchor_y).abs() > unit
        || (bottom - host_y).abs() > unit
        || (host_end - next_flow_y).abs() > unit
    {
        return None;
    }
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::StoredPicture { next_flow_y },
        anchor_y,
        stored_host_origin: Some(host_y),
        stored_successor_line_origin: Some(next_y),
        table_left: None,
        table_top: top,
        occupied_bottom: bottom,
    })
}

/// [hwpx-cowork] 2026-12-03 글 없는 문단 하나가 문단 기준 자리차지(위아래) 그림 하나만 든 저장 줄 한 개 문단인가 —
/// [`stored_picture_empty_host_placement`] 가 잇달은 빈 앵커 그림의 앞 문단을 알아볼 때 쓴다.
fn is_empty_topbottom_picture_host(para: &Paragraph) -> bool {
    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return false;
    };
    let common = &picture.common;
    para.line_segs.len() == 1
        && !para.text.chars().any(|c| c > '\u{001f}' && c != '\u{fffc}')
        && !common.treat_as_char
        && common.text_wrap == TextWrap::TopAndBottom
        && common.vert_rel_to == VertRelTo::Para
}

/// 빈 개체 호스트 줄이 그림 프레임을 소유하고 후속 줄이 그 하단에서 시작하는
/// 완전한 저장 흐름. 앞 줄 끝과 현재 커서까지 일치해야 글줄 점유를 중복하지 않는다.
#[allow(clippy::too_many_arguments)]
pub(crate) fn stored_picture_empty_host_placement(
    previous: &Paragraph,
    para: &Paragraph,
    successor: &Paragraph,
    successor_spacing_before: f64,
    frame_vpos: i32,
    actual_host_flow_y: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return None;
    };
    let [host] = para.line_segs.as_slice() else {
        return None;
    };
    let prev = previous.line_segs.last()?;
    let next = successor.line_segs.first()?;
    let common = &picture.common;
    if para.text.chars().any(|c| c > '\u{001f}' && c != '\u{fffc}')
        || para.column_type != crate::model::paragraph::ColumnBreakType::None
        || successor.column_type != crate::model::paragraph::ColumnBreakType::None
        || [prev, host, next]
            .iter()
            .any(|line| line.tag & 0x8000_0000 != 0 || line.line_height <= 0)
        || common.treat_as_char
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || !dpi.is_finite()
        || dpi <= 0.0
        || !actual_host_flow_y.is_finite()
        || !successor_spacing_before.is_finite()
    {
        return None;
    }
    let prev_end = prev
        .vertical_pos
        .checked_add(prev.line_height)?
        .checked_add(prev.line_spacing)?;
    // [hwpx-cowork] 2026-12-03 앞 문단도 빈 앵커 자리차지 그림이면 그 흐름 끝은 앞 줄 끝이 아니라 앞 그림의 차지 상자
    // 아래끝(= 이 앵커 줄 저장 vpos)이다 — 앞 줄 끝 대조 대신 아래의 실제 커서 대조(같은 저장 줄)만으로 받는다.
    // 한/글 2022 재저장(시험지 `scripts/layout-probe-sets/layoutrest.mjs` e-pic-bottom-2): 첫 앵커 줄 1980, 둘째 앵커 줄 10396
    // (= 1980 + 차지 8416), 뒤 글 18812 — 종전엔 둘째 그림이 첫째 자리에 겹쳐 그려지고 뒤 글 14070.
    if prev_end != host.vertical_pos && !is_empty_topbottom_picture_host(previous) {
        return None;
    }
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let top = host_y + hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let (_, height) = picture_flow_frame_size_hu(picture);
    // [hwpx-cowork] 2026-12-03 M9: 저장 흐름의 아래끝 = 앵커 + 세로 오프셋 + 차지 상자(occupied_box — 바깥 위·아래 여백 + 위/아래 캡션
    // 간격·줄, 옆 캡션은 폭에만; `picture_occupied_box` 가 측정·그리기와 같은 기록). 종전엔 캡션 있는 그림을 이 증언에서 빼
    // 옛 길(앵커 줄 뒤에 그림 높이를 더 쌓음)로 갔다. 한/글 2022 재저장(layoutrest e-pic-*, 그림 20000×6000·여백 283):
    // 아래·위 캡션 뒤 글 10396 = 1980 + 283 + 6000 + 850 + 1000 + 283, 왼 캡션 8546, 오프셋 1500 + 아래 캡션 11896
    // (엔진 종전 12090·12090·10237·12090), 캡션 없음 8546 = 종전 셈과 같은 값.
    let bottom = top + picture_occupied_box(picture, dpi)?.outer_height();
    let next_y = hwpunit_to_px(next.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let unit = dpi / 7200.0;
    if host_y < 0.0
        || top < host_y
        || height <= 0
        || (actual_host_flow_y - host_y).abs() > unit
        || (bottom - next_y).abs() > unit
    {
        return None;
    }
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::StoredPicture {
            next_flow_y: next_y - successor_spacing_before,
        },
        anchor_y: host_y,
        stored_host_origin: Some(host_y),
        stored_successor_line_origin: Some(next_y),
        table_left: None,
        table_top: top,
        occupied_bottom: bottom,
    })
}

/// [hwpx-cowork] 2026-12-22 ups093: 문단 간격이 있는 빈 호스트의 문단 기준 자리차지 그림 — 띠의 원점은 문단 윗변(저장 줄 − 앞 간격)이고,
/// 다음 문단 첫 줄은 띠 아래끝에 바로 선다(이 문단의 뒤 간격과 다음 문단의 앞 간격은 띠에 묻힌다). 한/글 2022 줄 기록: 문단 기준
/// 자리차지 개체 하나를 가진 문단 뒤 줄 = max(띠 아래끝, 자연 흐름) 2,600여 건, 띠 아래끝에 앞 간격을 더한 것 0건.
/// 종전에는 두 간격을 더 쌓았다(issue8759 문단 781 → 782: 32964 ↔ 33562). [`stored_picture_empty_host_placement`] 는 간격 0 의 짝이다.
/// 실제 흐름이 저장 문단 윗변에 있고 다음 저장 줄이 띠 아래끝과 같을 때만 받는다.
pub(crate) fn stored_spaced_picture_empty_host_placement(
    para: &Paragraph,
    successor: &Paragraph,
    host_spacing_before: f64,
    successor_spacing_before: f64,
    frame_vpos: i32,
    actual_host_flow_y: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return None;
    };
    let [host] = para.line_segs.as_slice() else {
        return None;
    };
    let next = successor.line_segs.first()?;
    let common = &picture.common;
    if para.text.chars().any(|c| c > '\u{001f}' && c != '\u{fffc}')
        || para.column_type != crate::model::paragraph::ColumnBreakType::None
        || successor.column_type != crate::model::paragraph::ColumnBreakType::None
        || para.stored_text_partition_is_dirty()
        || successor.stored_text_partition_is_dirty()
        || [host, next]
            .iter()
            .any(|line| line.tag & 0x8000_0000 != 0 || line.line_height <= 0)
        || common.treat_as_char
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || !dpi.is_finite()
        || dpi <= 0.0
        || !actual_host_flow_y.is_finite()
        || !(host_spacing_before.is_finite() && host_spacing_before >= 0.0)
        || !(successor_spacing_before.is_finite() && successor_spacing_before >= 0.0)
        || host_spacing_before + successor_spacing_before <= 0.0
    {
        return None;
    }
    // 저장 좌표는 문단 간격의 반올림(HU 1)과 상자 반올림(HU 1)을 담는다.
    let tolerance = 3.0 * dpi / 7200.0;
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let para_top = host_y - host_spacing_before;
    let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let (_, height) = picture_flow_frame_size_hu(picture);
    let bottom = para_top + offset + picture_occupied_box(picture, dpi)?.outer_height();
    let next_y = hwpunit_to_px(next.vertical_pos.checked_sub(frame_vpos)?, dpi);
    if offset < 0.0
        || height <= 0
        || para_top < -tolerance
        || (actual_host_flow_y - para_top).abs() > tolerance
        || (bottom - next_y).abs() > tolerance
    {
        return None;
    }
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::StoredPicture {
            next_flow_y: next_y - successor_spacing_before,
        },
        anchor_y: para_top,
        stored_host_origin: Some(host_y),
        stored_successor_line_origin: Some(next_y),
        table_left: None,
        table_top: para_top + offset,
        occupied_bottom: bottom,
    })
}

/// 앞 쪽의 호스트는 남고 그림만 다음 쪽 상단을 소유하는 저장 경계.
/// 현재 프레임의 물리 초과와 다음 본문 원점의 전체 그림 높이가 함께 이를 입증한다.
/// [hwpx-cowork] 저장 줄이 없는(합성 줄) 문단의 자리차지 그림이 쪽 끝에 걸리면 — 한/글은 **그림만** 다음 쪽 맨 위로 보내고
/// 앵커 줄과 뒤 글은 현재 쪽에 그대로 흘린다. 다음 쪽 글은 그림 띠(높이+위·아래 여백) 아래에서 다시 시작한다
/// (tests/fixtures/layout/probe_objects `topbottom-near-end-*`: 앵커 줄 55440·뒤 글 57420… 은 그 쪽, 그림은 다음 쪽
/// 132.17px, 다음 쪽 첫 글 vertpos 12283 = 12000+283). 저장 증거로 같은 일을 하는 [`stored_picture_next_page_placement`]
/// 의 합성 짝 — 저장 사다리를 확인하는 대신 남은 높이만 본다. 캡션 있는 그림·쪽 첫 항목은 대상이 아니다.
/// [hwpx-cowork] 한/글 재저장본(회귀 B straddle, 2026-11-03 한/글 2022 실측)도 같다 — 어울림(Square) 그림, 음수 세로 오프셋,
/// 다단(다음 **단** 맨 위)도 그림만 넘기고 오프셋은 버린다(그림 위 = 단 위 + 바깥 위 여백). 저장 줄이 있으면 그 저장 줄도
/// 넘침을 증언할 때(`stored_host_y`)만 — 엔진 흐름 드리프트로 한/글이 담은 그림을 넘기지 않게. 어울림 그림의 다음 쪽 글은
/// 한/글이 그림 옆(horzpos = 그림 폭)에 흘리지만 여기서는 띠 아래로 둔다(남은 차이).
pub(crate) fn computed_picture_next_page_placement(
    para: &Paragraph,
    actual_host_flow_y: f64,
    available_height: f64,
    has_prior_items: bool,
    stored_host_y: Option<f64>,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return None;
    };
    let common = &picture.common;
    let stored = para.line_segs.iter().any(|s| s.tag & 0x8000_0000 == 0);
    // 합성 줄의 vertpos 는 증언이 아니다.
    let stored_host_y = stored_host_y.filter(|_| stored);
    if para.line_segs.is_empty()
        || (stored && stored_host_y.is_none())
        || !has_prior_items
        || common.treat_as_char
        || !matches!(common.text_wrap, TextWrap::TopAndBottom | TextWrap::Square)
        || common.allow_overlap
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        // [hwpx-cowork] 2026-12-22 ups093: 위·아래 캡션이 있는 자리차지 그림도 같다 — 그림과 캡션이 함께 다음 쪽 맨 위로 가고 다음 쪽 첫 글은
        // 그림 + 캡션 간격 + 캡션 아래끝에서 시작한다. 한/글 2022 줄 기록: issue8732 문단 262(아래 14335 + 850 + 1100 = 16285),
        // issue5941 구역 8 문단 142(17192), issue9698 구역 1 문단 16(위 캡션 — 그림 위 1950, 첫 글 27330). 옆 캡션은 재지 않아 뺀다.
        || picture.caption.as_ref().is_some_and(|caption| {
            common.text_wrap != TextWrap::TopAndBottom
                || !matches!(
                    caption.direction,
                    crate::model::shape::CaptionDirection::Top
                        | crate::model::shape::CaptionDirection::Bottom
                )
        })
        || !dpi.is_finite()
        || dpi <= 0.0
        || !available_height.is_finite()
        || !actual_host_flow_y.is_finite()
    {
        return None;
    }
    let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let (_, height) = picture_flow_frame_size_hu(picture);
    let frame_height = height
        .checked_add(i32::from(common.margin.top))?
        .checked_add(i32::from(common.margin.bottom))?;
    let bottom = hwpunit_to_px(frame_height, dpi)
        + if picture.caption.is_some() {
            crate::renderer::composer::captioned_picture_height_px(picture, dpi)
                - hwpunit_to_px(height, dpi)
        } else {
            0.0
        };
    // 저장 줄 문단은 한/글 저장 자리로 판정한다(다단 저장 흐름은 줄간격을 빼고 세어 실제 자리보다 위다).
    let host_y = stored_host_y.unwrap_or(actual_host_flow_y);
    if frame_height <= 0
        || bottom > available_height
        || host_y + offset + bottom <= available_height
    {
        return None;
    }
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::StoredPicture { next_flow_y: bottom },
        // [hwpx-cowork] `position` 이 음수 세로 오프셋을 0 으로 두므로 상쇄도 0 이상만(B SQUARE straddle
        // `offset-negative`: 한/글 다음 쪽 맨 위 133px).
        anchor_y: -offset.max(0.0),
        stored_host_origin: None,
        stored_successor_line_origin: None,
        table_left: None,
        table_top: 0.0,
        occupied_bottom: bottom,
    })
}

/// [hwpx-cowork] 어울림 개체를 다음 쪽(단)으로 넘겼을 때 한/글은 그 쪽 글을 개체 **옆**(horzpos = 개체 폭)에 흘린다. 계산 이월은
/// 띠 아래로만 흘릴 수 있으므로, 뒤 문단 저장 줄이 다음 쪽(단) 첫 줄을 옆 자리로 증언하면 이월하지 않는다(종전 경로를 따른다 —
/// tests/layout_pagesplit C078 2단 재저장본: 뒤 글 y 0).
pub(crate) fn stored_successor_wraps_beside_after_reset(para: &Paragraph, following: &[Paragraph]) -> bool {
    let mut previous: Option<i32> = para.line_segs.last().map(|s| s.vertical_pos);
    for para in following.iter().take(64) {
        for seg in &para.line_segs {
            if seg.tag & 0x8000_0000 != 0 {
                return false;
            }
            if previous.is_some_and(|p| seg.vertical_pos < p) {
                return seg.column_start > 0;
            }
            previous = Some(seg.vertical_pos);
        }
    }
    false
}

/// [hwpx-cowork] 계산 이월(`computed_*_next_page_placement`)의 저장 증언 — 앵커 자리(저장 vertpos, 쪽 기준 이전).
/// 한/글은 글 있는 자리차지 앵커 줄을 개체 **아래**에 저장하므로(개체가 이 쪽에 들어간 경우) 앵커 줄 vertpos 만으로는
/// 개체 위를 알 수 없다 — 앞 문단 저장 끝(vertpos+줄높이+줄간격)이 앵커 줄보다 앞이면 그것이 개체가 붙는 자리다.
pub(crate) fn stored_float_anchor_vpos(para: &Paragraph, previous: Option<&Paragraph>) -> Option<i32> {
    let host = para.line_segs.first()?;
    let prev_end = previous
        .and_then(|p| p.line_segs.last())
        .filter(|s| s.tag & 0x8000_0000 == 0)
        .map(|s| s.vertical_pos + s.line_height + s.line_spacing.max(0));
    Some(match prev_end {
        Some(end) if end <= host.vertical_pos => end,
        _ => host.vertical_pos,
    })
}

/// [hwpx-cowork] 나누지 않는 문단 기준 자리차지·어울림 표가 이 쪽(단) 남은 자리에 들어가지 않으면 — 한/글은 **표만** 다음 쪽(다단은
/// 다음 단) 맨 위(+바깥 위 여백, 세로 오프셋은 버림)로 보내고 앵커 줄과 뒤 글은 이 쪽에 계속 흘린다. 다음 쪽 글은 표 띠 아래에서
/// 다시 시작한다(자리차지: vertpos = 표 높이 + 위·아래 여백, 회귀 B straddle 재저장본 2026-11-03 한/글 2022: 30000 / 30566).
/// 저장 증거판 [`stored_table_next_page_placement`] 의 계산 짝 — 저장 줄이 있으면 그 줄(`stored_host_y`)도 넘침을 증언해야 한다.
/// 어울림 표의 다음 쪽 글은 한/글이 표 옆(horzpos = 표 폭)에 흘리지만 여기서는 띠 아래로 둔다(남은 차이).
#[allow(clippy::too_many_arguments)]
pub(crate) fn computed_table_next_page_placement(
    para: &Paragraph,
    table: &Table,
    measured_height: f64,
    actual_host_line_y: f64,
    available_height: f64,
    has_prior_items: bool,
    stored_host_y: Option<f64>,
    first_unit_px: Option<f64>,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let common = &table.common;
    let stored = para.line_segs.iter().any(|s| s.tag & 0x8000_0000 == 0);
    // 합성 줄의 vertpos 는 증언이 아니다.
    let stored_host_y = stored_host_y.filter(|_| stored);
    if !matches!(para.controls.as_slice(), [Control::Table(_)])
        || para.line_segs.is_empty()
        || (stored && stored_host_y.is_none())
        || !has_prior_items
        // 나누는 표는 첫 나눔 단위(값 1 «셀 단위로 나눔» = 첫 행, 값 2 «나눔» = 첫 행 칸들의 첫 줄)를 호출부가 잰다 —
        // 그 단위도 남은 자리에 안 들어갈 때만 통째 이월이다(한/글 2022 실측, 아래 함수 설명).
        || (table.layout_page_break() != TablePageBreak::None && first_unit_px.is_none())
        || common.treat_as_char
        || common.allow_overlap
        || !common.flow_with_text
        || !matches!(table.layout_text_wrap(), TextWrap::TopAndBottom | TextWrap::Square) // [hwpx-cowork] 2026-11-04 표 TIGHT/THROUGH = SQUARE
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || table.caption.is_some()
        || !measured_height.is_finite()
        || measured_height <= 0.0
        || !dpi.is_finite()
        || dpi <= 0.0
        || !available_height.is_finite()
        || !actual_host_line_y.is_finite()
    {
        return None;
    }
    let top = hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
    let bottom = top + measured_height + hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    // 저장 줄 문단은 한/글 저장 자리로 판정한다(다단 저장 흐름은 줄간격을 빼고 세어 실제 자리보다 위다).
    let host_y = stored_host_y.unwrap_or(actual_host_line_y);
    // [hwpx-cowork] Hancom M03/M43/M49: an oversized, atomic single row
    // floats to the next page while its host and following paragraph remain.
    // The fresh-page oversized-object policy owns its clipping; no artificial
    // horizontal content cut is introduced. Multirow flow keeps its split plan.
    let oversized_atomic_row = table.row_count == 1
        && (table.layout_page_break() != TablePageBreak::RowBreak
            || table.cells.iter().any(|cell| cell.text_direction != 0));
    if (bottom > available_height && !oversized_atomic_row)
        || host_y + offset + bottom <= available_height {
        return None;
    }
    if !oversized_atomic_row
        && first_unit_px.is_some_and(|unit| host_y + offset + top + unit <= available_height) {
        return None;
    }
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::NextLine,
        anchor_y: 0.0,
        stored_host_origin: None,
        stored_successor_line_origin: None,
        table_left: None,
        table_top: top,
        occupied_bottom: bottom,
    })
}

pub(crate) fn stored_picture_next_page_placement(
    para: &Paragraph,
    following: &[Paragraph],
    frame_vpos: i32,
    actual_host_flow_y: f64,
    available_height: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return None;
    };
    let [host] = para.line_segs.as_slice() else {
        return None;
    };
    let common = &picture.common;
    if para.text.chars().any(|c| c > '\u{001f}' && c != '\u{fffc}')
        || host.tag & 0x8000_0000 != 0
        || host.line_height <= 0
        || common.treat_as_char
        || common.allow_overlap
        || !common.flow_with_text
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || picture.caption.is_some()
        || !dpi.is_finite()
        || dpi <= 0.0
        || !available_height.is_finite()
        || !actual_host_flow_y.is_finite()
    {
        return None;
    }
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let (_, height) = picture_flow_frame_size_hu(picture);
    let frame_height = height
        .checked_add(i32::from(common.margin.top))?
        .checked_add(i32::from(common.margin.bottom))?;
    let bottom = hwpunit_to_px(frame_height, dpi);
    if host_y < 0.0
        || offset < 0.0
        || frame_height <= 0
        || bottom > available_height
        || (actual_host_flow_y - host_y).abs() > dpi / 7200.0
        || host_y + offset + bottom <= available_height
    {
        return None;
    }
    let mut previous_end = host.vertical_pos;
    for next in following {
        if !next.controls.is_empty() {
            return None;
        }
        let first = next.line_segs.first()?;
        if next
            .line_segs
            .iter()
            .any(|line| line.tag & 0x8000_0000 != 0 || line.line_height <= 0)
        {
            return None;
        }
        if first.vertical_pos < previous_end {
            if first.vertical_pos != frame_height
                || !next.text.chars().any(|c| c > '\u{001f}' && c != '\u{fffc}')
            {
                return None;
            }
            return Some(ParagraphFloatPlacement {
                flow: ParagraphFloatFlow::StoredPicture {
                    next_flow_y: bottom,
                },
                anchor_y: -offset,
                stored_host_origin: None,
                stored_successor_line_origin: None,
                table_left: None,
                table_top: 0.0,
                occupied_bottom: bottom,
            });
        }
        previous_end = next.line_segs.last()?.vertical_pos;
    }
    None
}

/// 쪽 영역 안으로 제한한 본문 문단 기준 개체가 본문 아래 끝을 넘으면 다음 쪽 본문 맨 위에 놓는다.
///
/// 웹한글기안기 인쇄 실측: 문단 기준(`vert=Para`, 위 정렬)·`쪽 영역 안으로 제한`
/// (`flow_with_text`)인 그림·사각형의 아래 끝이 본문 아래 끝을 1px 이라도 넘으면, 배치 속성
/// (글앞·글뒤·어울림·자리차지)과 겹침 허용에 상관없이 개체만 다음 쪽 본문 위 끝에 그린다.
/// 기준 문단과 뒤 글줄은 원래 쪽에 남고, 다음 쪽이 없으면 쪽을 새로 만든다. 다음 쪽에서
/// 자리차지 개체는 뒤 글을 개체 아래로 밀고, 글앞 개체는 밀지 않는다.
/// 제한을 끈 개체(`flow_with_text = false`)는 같은 쪽에서 삐져나가므로 대상이 아니다.
/// 표 칸 안 개체는 본문 조판 경로를 지나지 않으므로 영향이 없다.
pub(crate) fn overflow_para_object_next_page_placement(
    control: &Control,
    host_flow_y: f64,
    available_height: f64,
    limit_extension: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let (_, overflows) =
        restricted_para_object_overflows(control, host_flow_y, available_height, limit_extension, dpi)?;
    if !overflows {
        return None;
    }
    next_page_top_placement(control, false, dpi)
}

///
/// 줄 짓기 계획의 들어감 검사 실패가 같은 자리를 쓴다 — 자리차지는 뒤 글을 개체 아래로 밀고(흐름 = 차지 높이), 그 밖은 밀지 않는다.
/// `hold_offset` 이면 시험지(한/글 2022 floats fl-push-overflow-offset·-hold — 겹침 피하기·들어감 검사가 넘긴 개체)의 오프셋 규칙: 세로 오프셋은
/// 버리고 앵커와 개체 붙들기(`prevent_page_break`) + 자리차지면 쓴다. #8660 넘김(밀리지 않고 넘친 개체)은 종전대로 버린다(`false`).
pub(crate) fn next_page_top_placement(control: &Control, hold_offset: bool, dpi: f64) -> Option<ParagraphFloatPlacement> {
    let common = match control {
        Control::Picture(picture) => &picture.common,
        Control::Shape(shape) => shape.common(),
        Control::Equation(equation) => &equation.common,
        _ => return None,
    };
    let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let height = restricted_para_object_frame_height_px(control, dpi)?;
    let topbottom = common.text_wrap == TextWrap::TopAndBottom;
    let keeps_offset = hold_offset && topbottom && common.prevent_page_break != 0;
    let next_flow_y = if topbottom {
        (if keeps_offset { offset } else { 0.0 }) + height
    } else {
        0.0
    };
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::StoredPicture { next_flow_y },
        anchor_y: if keeps_offset { 0.0 } else { -offset },
        stored_host_origin: None,
        stored_successor_line_origin: None,
        table_left: None,
        table_top: 0.0,
        occupied_bottom: next_flow_y,
    })
}

/// [hwpx-cowork] 2026-11-30 구조 정리 K11b: 들어감 검사·다음 쪽 흐름 높이 = 차지 상자 기록의 흐름 높이(몸 + 바깥 여백(음수 → 0)
/// + 위·아래 캡션 + 간격 + 도형 평행 그림자). 종전에는 몸 + 바깥 여백 위·아래만 다시 셌다(캡션·그림자 빠짐).
fn restricted_para_object_frame_height_px(control: &Control, dpi: f64) -> Option<f64> {
    if !matches!(control, Control::Picture(_) | Control::Shape(_) | Control::Equation(_)) {
        return None;
    }
    let record = super::object_alignment::object_box_any_hu(control, None, None, false)?;
    Some(hwpunit_to_px(record.height, dpi))
}

/// [hwpx-cowork] 2026-11-27 R8T compatlimit 원인 2: '문단 기준 + 본문 제한(flowWithText)' 개체의 세로 들어감 검사
///
/// 부른 쪽이 아래 여백을 넘긴다(이 검사는 개체 배치에만 쓰고 글줄의 쪽 끝 검사에는 쓰지 않는다). 대상이 아니면 None,
/// 아니면 (개체 공통 속성, 넘치는가).
pub(crate) fn restricted_para_object_overflows(
    control: &Control,
    host_flow_y: f64,
    available_height: f64,
    limit_extension: f64,
    dpi: f64,
) -> Option<(&CommonObjAttr, bool)> {
    let common = match control {
        Control::Picture(picture) if picture.caption.is_none() => &picture.common,
        Control::Shape(shape)
            if crate::renderer::composer::shape_caption_for_layout(shape).is_none() =>
        {
            shape.common()
        }
        Control::Equation(equation) => &equation.common,
        _ => return None,
    };
    if common.treat_as_char
        || !common.flow_with_text
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || !dpi.is_finite()
        || dpi <= 0.0
        || !available_height.is_finite()
        || !host_flow_y.is_finite()
    {
        return None;
    }
    let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    // [hwpx-cowork] 2026-11-30 구조 정리 K11b: 넘침 판정 높이 = 차지 상자 기록의 흐름 높이(몸 + 바깥 여백(음수 → 0) + 도형 평행
    // 그림자 — 캡션 든 개체는 위에서 거름). 종전에는 몸 + 바깥 여백(음수 그대로)만 다시 셌다.
    let record = super::object_alignment::object_box_any_hu(control, None, None, false)?;
    let frame_height = if record.body_height > 0 { record.height } else { 0 };
    let height = hwpunit_to_px(frame_height, dpi);
    // 위로 당긴 개체는 실측하지 않았다.
    // [hwpx-cowork] 2026-11-26 R6A: 한 쪽보다 큰 개체도 앞에 글이 놓인 자리에서는 같은 길 — 들어가지 않는 개체는 다음 쪽으로 간다(회귀
    //
    // A-0093c08d7785·A-51af0f50049f: 글이 넘쳐 97132HU 로 늘어난 글상자가 앵커 3960 에서 넘쳐 둘째 쪽 y 0, 뒤 글은 첫 쪽 5940).
    // 빈 쪽 맨 위 앵커는 실측이 없어 종전대로 둔다.
    if offset < 0.0 || frame_height <= 0 || (height > available_height && host_flow_y <= 0.5) {
        return None;
    }
    let limit = available_height + limit_extension.max(0.0);
    Some((common, host_flow_y + offset + height > limit + 0.5))
}

/// 앞 쪽의 빈 호스트와 본문 줄은 남고 완전한 병렬 그림 행만 다음 쪽을 소유한다.
/// 실제 앞 커서·물리 초과·연속 저장 줄의 재시작이 모두 같은 행 높이를 증명한다.
pub(crate) fn stored_picture_group_next_page_placements(
    para: &Paragraph,
    following: &[Paragraph],
    frame_vpos: i32,
    actual_host_flow_y: f64,
    available_height: f64,
    dpi: f64,
) -> Option<Vec<ParagraphFloatPlacement>> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    let [host] = para.line_segs.as_slice() else {
        return None;
    };
    if para_has_non_whitespace_text(para)
        || para.stored_text_partition_is_dirty()
        || host.line_height <= 0
        || host.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || ![dpi, actual_host_flow_y, available_height]
            .iter()
            .all(|v| v.is_finite())
        || dpi <= 0.0
    {
        return None;
    }
    let (height, offsets) = stored_parallel_picture_row(para, dpi)?;
    // 현재 쪽에 붙인 첫 그림의 원점과 같은 행을 다음 쪽 상단에서 재개한다.
    // 가로 형제의 음수 오프셋은 별도 높이 차감이나 다른 쪽 소유의 근거가 아니다.
    if offsets.iter().copied().max() != Some(0) {
        return None;
    }
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let unit = dpi / 7200.0;
    if host_y < 0.0
        || height > available_height
        || host_y + height <= available_height
        || (actual_host_flow_y - host_y).abs() > unit
    {
        return None;
    }
    let mut previous = host;
    for next in following {
        if !next.controls.is_empty()
            || next.stored_text_partition_is_dirty()
            || next.column_type != ColumnBreakType::None
            || next.line_segs.is_empty()
            || next.line_segs.iter().any(|line| {
                line.line_height <= 0 || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            })
        {
            return None;
        }
        let first = &next.line_segs[0];
        if first.vertical_pos < previous.vertical_pos {
            if (hwpunit_to_px(first.vertical_pos, dpi) - height).abs() > unit {
                return None;
            }
            return Some(
                offsets
                    .into_iter()
                    .map(|offset| ParagraphFloatPlacement {
                        flow: ParagraphFloatFlow::StoredPictureGroup {
                            next_flow_y: height,
                        },
                        anchor_y: -hwpunit_to_px(offset, dpi),
                        stored_host_origin: None,
                        stored_successor_line_origin: Some(height),
                        table_left: None,
                        table_top: 0.0,
                        occupied_bottom: height,
                    })
                    .collect(),
            );
        }
        for line in &next.line_segs {
            let end = previous
                .vertical_pos
                .checked_add(previous.line_height)?
                .checked_add(previous.line_spacing)?;
            if line.vertical_pos != end {
                return None;
            }
            previous = line;
        }
    }
    None
}

/// 앞쪽에서 프레임이 넘친 배경 그림은 다음 원점의 겹침 허용 레이블과 같은
/// 쪽을 소유한다. 배경은 보이지만 글줄을 전진시키지 않으므로 예약 높이는 0이다.
pub(crate) fn stored_background_picture_next_page_placement(
    para: &Paragraph,
    following: &[Paragraph],
    frame_vpos: i32,
    actual_host_flow_y: f64,
    available_height: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    use crate::model::paragraph::LineSeg;
    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return None;
    };
    let [host] = para.line_segs.as_slice() else {
        return None;
    };
    let common = &picture.common;
    if para_has_non_whitespace_text(para)
        || para.stored_text_partition_is_dirty()
        || host.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || host.line_height <= 0
        || common.treat_as_char
        || !common.allow_overlap
        || !common.flow_with_text
        || common.text_wrap != TextWrap::BehindText
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || picture.caption.is_some()
        || !dpi.is_finite()
        || dpi <= 0.0
        || !actual_host_flow_y.is_finite()
        || !available_height.is_finite()
    {
        return None;
    }
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let (_, height) = picture_flow_frame_size_hu(picture);
    let picture_height = hwpunit_to_px(height, dpi);
    if host_y < 0.0
        || offset < 0.0
        || height <= 0
        || offset + picture_height > available_height
        || (actual_host_flow_y - host_y).abs() > dpi / 7200.0
        || host_y + offset + picture_height <= available_height
    {
        return None;
    }
    let mut previous = host;
    for next in following {
        let [line] = next.line_segs.as_slice() else {
            return None;
        };
        if next.stored_text_partition_is_dirty()
            || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || line.line_height <= 0
            || para_has_non_whitespace_text(next)
        {
            return None;
        }
        if line.vertical_pos < previous.vertical_pos {
            if line.vertical_pos != 0
                || next.controls.is_empty()
                || !next.controls.iter().all(|control| {
                    matches!(control, Control::Table(table)
                    if !table.common.treat_as_char && table.common.allow_overlap
                        && table.common.vert_rel_to == VertRelTo::Para
                        && table.common.horz_rel_to == HorzRelTo::Column
                        && signed_hwpunit(table.common.vertical_offset) >= 0
                        && i64::from(signed_hwpunit(table.common.vertical_offset))
                            + i64::from(table.common.height) <= i64::from(height))
                })
            {
                return None;
            }
            return Some(ParagraphFloatPlacement {
                flow: ParagraphFloatFlow::StoredPicture { next_flow_y: 0.0 },
                // 이월된 프레임은 새 쪽 원점에서 시작한다. 출력에서 원본
                // 호스트 오프셋을 다시 더하므로 같은 계획에 역변환을 기록한다.
                anchor_y: -offset,
                stored_host_origin: None,
                stored_successor_line_origin: None,
                table_left: None,
                table_top: 0.0,
                occupied_bottom: picture_height,
            });
        }
        if i64::from(line.vertical_pos)
            != i64::from(previous.vertical_pos)
                + i64::from(previous.line_height)
                + i64::from(previous.line_spacing)
        {
            return None;
        }
        previous = line;
    }
    None
}

/// 나누지 않는 표의 캡션 포함 바깥 상자와 뒤 본문의 저장 재시작 원점이 일치하면
/// 표만 다음 쪽을 소유한다. 재시작 전 본문/빈 줄은 원래 쪽에 보존한다.
pub(crate) fn stored_table_next_page_placement(
    para: &Paragraph,
    following: &[Paragraph],
    table: &Table,
    styles: &super::style_resolver::ResolvedStyleSet,
    measured_height: f64,
    frame_vpos: i32,
    actual_host_flow_y: f64,
    available_height: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    use crate::model::paragraph::LineSeg;
    let host = para.line_segs.first()?;
    let visible_host = para_has_non_whitespace_text(para);
    let valid_saved_line = |line: &LineSeg| {
        line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0 && line.line_height > 0
    };
    // 필드는 호스트 글줄에 속한 표시 정보이며 별도 흐름 상자가 아니다.
    // 표 외에 높이를 소비하는 개체가 있으면 이 계획으로 대체하지 않는다.
    let tables: Vec<&Table> = para
        .controls
        .iter()
        .filter_map(|control| match control {
            Control::Table(table) => Some(table.as_ref()),
            _ => None,
        })
        .collect();
    // [#8770] 공백 host 에 나란히 앵커한 문단 기준 표 묶음은 함께 다음 쪽으로 간다.
    // 각 표가 자기 자리에서 쪽에 들어가지 않아야 하고, 뒤 본문의 저장 재시작이 묶음의
    // 바깥 상자 최댓값과 정확히 같아야 한다(4680000-202100038 1쪽 pi22: 어울림·자리차지
    // 4×2 표 둘, 2쪽 첫 줄 8466 = 141 + 8184 + 141). 넘어간 표는 세로 오프셋을 버리고
    // 바깥 위 여백 아래에 놓인다(한/글 Print 2쪽 두 표 위끝 모두 본문 위 + 1.9px).
    let group = tables.len() > 1;
    let group_member = |member: &Table| {
        member.layout_page_break() == TablePageBreak::None
            && !member.common.treat_as_char
            && member.common.vert_rel_to == VertRelTo::Para
            && matches!(
                member.common.text_wrap,
                TextWrap::TopAndBottom | TextWrap::Square
            )
            && member.common.flow_with_text
            && member.common.vert_align == VertAlign::Top
            && matches!(
                member.common.horz_rel_to,
                HorzRelTo::Column | HorzRelTo::Para
            )
            && member.caption.is_none()
            && member.common.height > 0
    };
    if tables.is_empty()
        || (group
            && (visible_host
                || !tables.iter().any(|member| std::ptr::eq(*member, table))
                || !tables.iter().all(|member| group_member(member))))
        || !para.controls.iter().all(|control| {
            matches!(
                control,
                Control::Table(_) | Control::Field(_) | Control::Hyperlink(_)
            )
        })
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || !para.line_segs.iter().all(valid_saved_line)
        || !para.line_segs.windows(2).all(|lines| {
            i64::from(lines[1].vertical_pos)
                == i64::from(lines[0].vertical_pos)
                    + i64::from(lines[0].line_height)
                    + i64::from(lines[0].line_spacing)
        })
        || table.layout_page_break() != TablePageBreak::None
        || table.common.treat_as_char
        || (!group && !is_para_topbottom_float(&table.common))
        || !table.common.flow_with_text
        || table.common.layout_vert_align() != VertAlign::Top
        || !matches!(
            table.common.horz_rel_to,
            HorzRelTo::Column | HorzRelTo::Para
        )
        || !measured_height.is_finite()
        || !dpi.is_finite()
        || dpi <= 0.0
        || !available_height.is_finite()
        || !actual_host_flow_y.is_finite()
    {
        return None;
    }
    // 측정된 세로 캡션과 원본 글줄 상자를 같은 전체 표 프레임에 포함한다.
    // 캡션에 자체 흐름 개체가 있거나 저장 줄이 무효이면 추정하지 않는다.
    let caption_extent_hu = if let Some(caption) = &table.caption {
        use crate::model::shape::CaptionDirection;
        if !matches!(
            caption.direction,
            CaptionDirection::Top | CaptionDirection::Bottom
        ) || caption.spacing < 0
            || caption.paragraphs.is_empty()
            || caption.paragraphs.iter().any(|paragraph| {
                paragraph.stored_text_partition_is_dirty()
                    || paragraph.cell_format_vpos_dirty
                    || paragraph.line_segs.is_empty()
                    || !paragraph.line_segs.iter().all(valid_saved_line)
                    || !paragraph.controls.iter().all(|control| {
                        matches!(
                            control,
                            Control::AutoNumber(_) | Control::Field(_) | Control::Hyperlink(_)
                        )
                    })
            })
        {
            return None;
        }
        let height = super::composer::caption_height_px(&table.caption, dpi);
        if !height.is_finite() || height <= 0.0 {
            return None;
        }
        (height * 7200.0 / dpi).round() as i64 + i64::from(caption.spacing)
    } else {
        0
    };
    let measured_extent_hu = (measured_height * 7200.0 / dpi).round() as i64;
    if measured_extent_hu != i64::from(table.common.height) + caption_extent_hu {
        return None;
    }
    let top = hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
    let frame_height_hu = measured_extent_hu
        + i64::from(table.outer_margin_top)
        + i64::from(table.outer_margin_bottom);
    let bottom = frame_height_hu as f64 * dpi / 7200.0;
    let host_y = hwpunit_to_px(host.vertical_pos.checked_sub(frame_vpos)?, dpi);
    let offset = hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi);
    // 묶음의 각 표는 선언 높이로 바깥 상자를 잰다(지금 표는 위에서 측정 높이와 대조했다).
    let member_frame_hu = |member: &Table| {
        i64::from(member.common.height)
            + i64::from(member.outer_margin_top)
            + i64::from(member.outer_margin_bottom)
    };
    let member_overflows = |member: &Table| {
        let frame = member_frame_hu(member) as f64 * dpi / 7200.0;
        frame <= available_height
            && host_y + hwpunit_to_px(signed_hwpunit(member.common.vertical_offset), dpi) + frame
                > available_height
    };
    let frame_height_hu = if group {
        tables.iter().map(|member| member_frame_hu(member)).max()?
    } else {
        frame_height_hu
    };
    let group_bottom = frame_height_hu as f64 * dpi / 7200.0;
    if host_y <= 0.0
        || (!group && offset < 0.0)
        || bottom > available_height
        || (group && !tables.iter().all(|member| member_overflows(member)))
        || (!visible_host && (actual_host_flow_y - host_y).abs() > dpi / 7200.0)
        || (visible_host && actual_host_flow_y + offset + bottom <= available_height)
        || host_y + offset + bottom <= available_height
    {
        return None;
    }
    let bottom = group_bottom;
    let mut previous = para.line_segs.last()?;
    let mut previous_para = para;
    for (next_index, next) in following.iter().enumerate() {
        if next.stored_text_partition_is_dirty() || next.line_segs.is_empty() {
            return None;
        }
        for (line_index, line) in next.line_segs.iter().enumerate() {
            if line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0 || line.line_height <= 0 {
                return None;
            }
            if line.vertical_pos < previous.vertical_pos {
                // 문서 끝의 빈 줄도 표 아래에서 재시작하는 저장 프레임이다.
                // 뒤에 다른 개체나 본문이 있으면 그 본문의 직접 재시작만 수용한다.
                let terminal_blank_tail = following[next_index..].iter().all(|p| {
                    !para_has_non_whitespace_text(p)
                        && p.controls.is_empty()
                        && !p.stored_text_partition_is_dirty()
                        && !p.line_segs.is_empty()
                        && p.line_segs.iter().all(|s| {
                            s.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0 && s.line_height > 0
                        })
                });
                if i64::from(line.vertical_pos) != frame_height_hu
                    || !(para_has_non_whitespace_text(next) || terminal_blank_tail || group)
                {
                    return None;
                }
                return Some(ParagraphFloatPlacement {
                    flow: ParagraphFloatFlow::NextLine,
                    anchor_y: 0.0,
                    stored_host_origin: None,
                    stored_successor_line_origin: None,
                    table_left: None,
                    table_top: top,
                    occupied_bottom: bottom,
                });
            }
            // 문단 경계의 저장 사다리는 줄간격 외에 앞뒤 문단 간격도 소비한다.
            // 조판과 같은 해석된 스타일을 사용하며 문단 안쪽 줄에는 더하지 않는다.
            let paragraph_gap_hu = if line_index == 0 {
                let after = styles
                    .para_styles
                    .get(previous_para.para_shape_id as usize)?
                    .spacing_after;
                let before = styles
                    .para_styles
                    .get(next.para_shape_id as usize)?
                    .spacing_before;
                i64::from(super::px_to_hwpunit(after + before, dpi))
            } else {
                0
            };
            if i64::from(line.vertical_pos)
                != i64::from(previous.vertical_pos)
                    + i64::from(previous.line_height)
                    + i64::from(previous.line_spacing)
                    + paragraph_gap_hu
            {
                return None;
            }
            previous = line;
        }
        previous_para = next;
    }
    None
}

/// A saved CellBreak table can store its first fragment height in common.height.
/// Accept that boundary only when BOTH fragments close in source units: a whole
/// row prefix equals the frame, and the remaining rows plus repeated header end
/// at the following paragraph's reset LINESEG. This is not a page-height clamp.
pub fn stored_cellbreak_fragment_row_end(
    table: &Table,
    host: &Paragraph,
    successor: &Paragraph,
) -> Option<usize> {
    let [line] = host.line_segs.as_slice() else {
        return None;
    };
    let next = successor.line_segs.first()?;
    if table.layout_page_break() != TablePageBreak::CellBreak
        || table.common.treat_as_char
        || table.common.text_wrap != TextWrap::TopAndBottom
        || table.common.vert_rel_to != VertRelTo::Para
        || table.caption.is_some()
        || table.cell_spacing != 0
        || table.outer_margin_top != 0
        || table.outer_margin_bottom != 0
        || host.text.chars().any(|c| c > '\u{001f}' && c != '\u{fffc}')
        || line.segment_width != 0
        || line.tag & 0x8000_0000 != 0
        || next.tag & 0x8000_0000 != 0
        || next.vertical_pos <= 0
        || next.vertical_pos >= line.vertical_pos
        || !successor.controls.is_empty()
    {
        return None;
    }
    let heights = (0..table.row_count)
        .map(|row| {
            table
                .cells
                .iter()
                .filter(|cell| cell.row == row && cell.row_span == 1)
                .map(|cell| i64::from(cell.height))
                .max()
                .filter(|h| *h > 0 && *h <= i64::from(i32::MAX))
        })
        .collect::<Option<Vec<_>>>()?;
    let mut prefix = 0_i64;
    let end = heights.iter().position(|height| {
        prefix += height;
        prefix == i64::from(table.common.height)
    })? + 1;
    if end >= heights.len()
        || table.cells.iter().any(|cell| {
            usize::from(cell.row) < end && usize::from(cell.row) + usize::from(cell.row_span) > end
        })
    {
        return None;
    }
    let header_height: i64 = if table.repeat_header {
        table
            .leading_header_rows()
            .iter()
            .map(|&row| heights[row])
            .sum()
    } else {
        0
    };
    let tail: i64 = heights[end..].iter().sum::<i64>() + header_height;
    (tail == i64::from(next.vertical_pos)).then_some(end)
}

impl ParagraphFloatPlacement {
    /// [hwpx-cowork] A closed source frame already owns the following line's full origin.
    /// Its host's after-spacing cannot be appended past that same boundary.
    pub(crate) fn paragraph_spacing_after(self, spacing_after: f64) -> f64 {
        if self.flow == ParagraphFloatFlow::NextLine
            && self.stored_successor_line_origin.is_some()
        {
            0.0
        } else {
            spacing_after
        }
    }

    /// An independently accepted float anchor also owns its horizontal
    /// column reference. Unauthenticated stored offsets keep the normal
    /// cell-flow alignment contract.
    pub(crate) fn with_cell_column_anchor(
        mut self,
        table: &Table,
        area: &LayoutRect,
        table_width: f64,
        dpi: f64,
    ) -> Self {
        if !table.common.treat_as_char
            && table.common.text_wrap == TextWrap::TopAndBottom
            && table.common.horz_rel_to == HorzRelTo::Column
        {
            let left = area.x + hwpunit_to_px(table.outer_margin_left as i32, dpi);
            let right = topbottom_float_outer_margin_right_hu(table)
                .map_or(0.0, |hu| hwpunit_to_px(hu, dpi));
            let width = area.width - hwpunit_to_px(table.outer_margin_left as i32, dpi) - right;
            let offset = hwpunit_to_px(signed_hwpunit(table.common.horizontal_offset), dpi);
            self.table_left = Some(match table.common.horz_align {
                HorzAlign::Left | HorzAlign::Inside => left + offset,
                HorzAlign::Center => left + (width - table_width) / 2.0 + offset,
                HorzAlign::Right | HorzAlign::Outside => left + width - table_width - offset,
            });
        }
        self
    }

    /// 빈 호스트의 형제 표는 앞 형제가 확정한 흐름 원점에서 바깥 상자를 점유한다.
    /// lane과 일반 block이 같은 앞·본체·뒤 상자를 예약하고 paint에 전달한다.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn from_empty_sibling_box(
        para: &Paragraph,
        table: &Table,
        flow_top: f64,
        host_origin: f64,
        table_height: f64,
        before: f64,
        after: f64,
        dpi: f64,
    ) -> Option<Self> {
        if !empty_topbottom_sibling_host(para, table)
            || ![flow_top, host_origin, table_height, before, after, dpi]
                .iter()
                .all(|value| value.is_finite())
            || dpi <= 0.0
            || table_height <= 0.0
        {
            return None;
        }
        let table_top = flow_top + before;
        let coanchored = is_textless_coanchored_float_host(para);
        // 공동 앵커의 호스트 줄은 별도로 진행하므로 문단 뒤 간격과 줄 꼬리는
        // 개체 배제 띠의 일부가 아니다. 표는 본체와 아래 바깥여백만 점유한다.
        let occupied_after = if coanchored {
            hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi)
        } else {
            after
        };
        Some(Self {
            // 공동 앵커의 양수 오프셋 표는 표 사이 본문을 위한 배제 띠다.
            // 문단 종료의 합집합이 이 표의 하단까지 흐름을 밀지 않도록,
            // 수용과 배치가 같은 흐름 소유를 전달한다.
            flow: if coanchored && signed_hwpunit(table.common.vertical_offset) > 0 {
                ParagraphFloatFlow::Exclusion
            } else {
                ParagraphFloatFlow::NextLine
            },
            anchor_y: host_origin,
            stored_host_origin: None,
            stored_successor_line_origin: None,
            table_left: None,
            table_top,
            occupied_bottom: table_top + table_height + occupied_after,
        })
    }

    /// 실제 앞 글줄 끝에 도착한 빈 저장 호스트의 바깥 상자를 확정한다.
    /// 호스트 앞 간격은 글줄 사다리의 간격이며, 괘선 위 바깥 여백과 다르다.
    /// 오프셋0도 바깥 상자의 원점이다. 앞 글줄·저장 사다리·실제 흐름 끝이
    /// 닫히면 위 여백을 한 번 소비하며, 음수 오프셋은 별도 배치 계약을 유지한다.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn from_stored_empty_host_after_line(
        previous: &Paragraph,
        host: &Paragraph,
        table: &Table,
        styles: &super::style_resolver::ResolvedStyleSet,
        page_base: i32,
        column_anchor: f64,
        flow_start: f64,
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        if !dpi.is_finite()
            || dpi <= 0.0
            || !flow_start.is_finite()
            || !table_height.is_finite()
            || table_height <= 0.0
            || para_has_non_whitespace_text(host)
            || host.controls.len() != 1
            || !matches!(host.controls.first(), Some(Control::Table(_)))
            || !is_para_topbottom_float(&table.common)
            || table.common.layout_vert_align() != VertAlign::Top
            || signed_hwpunit(table.common.vertical_offset) < 0
            || table.outer_margin_top == 0
            || table.caption.is_some()
            || previous.stored_text_partition_is_dirty()
            || host.stored_text_partition_is_dirty()
            || !previous
                .controls
                .iter()
                .all(super::composer::control_is_width_neutral_marker)
        {
            return None;
        }
        let last = previous.line_segs.last()?;
        let first = host.line_segs.first()?;
        if [last, first].iter().any(|line| {
            line.line_height <= 0
                || line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        }) {
            return None;
        }
        let after = styles
            .para_styles
            .get(previous.para_shape_id as usize)?
            .spacing_after;
        let before = styles
            .para_styles
            .get(host.para_shape_id as usize)?
            .spacing_before;
        let line_end = last
            .vertical_pos
            .checked_add(last.line_height)?
            .checked_add(last.line_spacing)?;
        let gap = hwpunit_to_px(first.vertical_pos.checked_sub(line_end)?, dpi);
        let expected_flow =
            column_anchor + hwpunit_to_px(line_end.checked_sub(page_base)?, dpi) + after;
        // 저장 간격식과 실제 소비 끝이 함께 닫혀야 여백을 아직 쓰지 않은 상자다.
        if (gap - after - before).abs() > dpi / 7200.0
            || (flow_start - expected_flow).abs() > dpi / 7200.0
        {
            return None;
        }
        let table_top = flow_start
            + hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi)
            + hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
        Some(Self {
            // 폭0의 원본 개체 앵커는 별도 글줄이 아니라 표 상자의 원점이다.
            // 첫 조각도 이 소유를 받아야 가상의 호스트 줄을 먼저 예약하지 않는다.
            // 실제 공백·텍스트 줄은 기존 배제 흐름을 유지한다.
            flow: if object_only_saved_table_anchor(host, table) {
                ParagraphFloatFlow::EmptyHost
            } else {
                ParagraphFloatFlow::Exclusion
            },
            anchor_y: flow_start,
            stored_host_origin: None,
            stored_successor_line_origin: None,
            table_left: None,
            table_top,
            occupied_bottom: table_top
                + table_height
                + hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi),
        })
    }

    /// Close a paragraph only after its text and logically trailing objects have
    /// been placed. The object reservation already includes its outer margins;
    /// paragraph spacing-after belongs after the resulting occupied line box.
    /// Repeated consumers must not add that reservation a second time.
    pub fn paragraph_end(self, text_flow_end: f64, spacing_after: f64) -> f64 {
        match self.flow {
            ParagraphFloatFlow::Exclusion | ParagraphFloatFlow::StoredSquareWrap => text_flow_end,
            ParagraphFloatFlow::EmptyHost => self.occupied_bottom,
            ParagraphFloatFlow::ComputedEmptyHost { line_advance, host_line_drop, .. } => {
                self.anchor_y + host_line_drop + line_advance
            }
            ParagraphFloatFlow::NextLine
            | ParagraphFloatFlow::CoanchoredTable
            | ParagraphFloatFlow::SplitHost { .. } => {
                // A certified successor line at or below the accepted frame
                // bottom already closes this paragraph. Adding the host's
                // trailing space again would move that same successor beyond
                // its source line; the successor consumes its own before-space
                // at that origin once.
                // [hwpx-cowork] 우리 paragraph_spacing_after(닫힌 원본 프레임은 뒤 간격 0)와
                // 같은 목적 — 0.9.0 규칙을 쓴다.
                match self
                    .stored_successor_line_origin
                    .filter(|origin| origin.is_finite() && *origin >= self.occupied_bottom - 0.5)
                {
                    Some(origin) => text_flow_end.max(origin.max(self.occupied_bottom)),
                    None => text_flow_end.max(self.occupied_bottom + spacing_after),
                }
            }
            ParagraphFloatFlow::InlineHostPicture { next_flow_y } => text_flow_end.max(next_flow_y),
            ParagraphFloatFlow::SiblingObjects { next_flow_y }
            | ParagraphFloatFlow::StoredPicture { next_flow_y }
            | ParagraphFloatFlow::StoredPictureGroup { next_flow_y }
            | ParagraphFloatFlow::StoredBeforeHost { next_flow_y } => next_flow_y,
            ParagraphFloatFlow::AbsolutePageFrame => text_flow_end.max(self.occupied_bottom),
            ParagraphFloatFlow::PageListPushed { .. } => text_flow_end,
        }
    }

    /// 남은 폭이 부족하면 배제 프레임을 흐름으로 전환한다. 이미 다른 소유
    /// 규칙이 확정한 흐름은 폭이 남는다는 이유로 배제 프레임으로 되돌리지 않는다.
    pub fn with_tail_line_space(
        mut self,
        remaining_width: Option<f64>,
        table: &Table,
        dpi: f64,
    ) -> Self {
        if self.flow != ParagraphFloatFlow::Exclusion {
            return self;
        }
        let width = hwpunit_to_px(table.common.width as i32, dpi)
            + hwpunit_to_px(i32::from(table.outer_margin_left), dpi)
            + hwpunit_to_px(i32::from(table.outer_margin_right), dpi);
        self.flow = if remaining_width.is_some_and(|remaining| {
            dpi.is_finite()
                && dpi > 0.0
                && remaining.is_finite()
                && width.is_finite()
                && width > 0.0
                && width > remaining
        }) {
            ParagraphFloatFlow::NextLine
        } else {
            ParagraphFloatFlow::Exclusion
        };
        self
    }

    /// First fragments use the paragraph reference before spacing-before, not
    /// the whole-object outer-margin box. Keep the text anchor unchanged, and
    /// place the border (or top caption) below the actual last host line.
    /// Call before resolving preceding-object exclusions: converting an already
    /// constrained box could move it back into an occupied band.
    pub fn for_first_fragment(
        mut self,
        table: &Table,
        paragraph_top: f64,
        applied_spacing_before: f64,
        host_line_height: f64,
        dpi: f64,
    ) -> Self {
        // 부분 조각은 전체 저장 프레임의 후속 줄 원점을 증명하지 않는다.
        self.stored_successor_line_origin = None;
        let box_tail = self.occupied_bottom - self.table_top;
        // 문단 기준 오프셋은 문단 윗변(위 간격 앞)에서 센다. 생성 경로마다 앵커가 저장 줄 윗변
        // (`from_stored_host`)이거나 이미 문단 윗변(`from_stored_head_host` 등)이라, 앵커가 호출자의
        // 문단 시작과 같으면 위 간격을 다시 빼지 않고 호스트 줄 하한은 그 줄 윗변(문단 시작 + 위
        // 간격, 저장 원점이 있으면 그 원점)에서 센다. 한/글 정본: 1613000 185쪽 29×3 표(문단 윗변
        // 94.03 + 오프셋 86.47 + 바깥 위 3.77), issue1880 1·4쪽 자리차지 표(문단 윗변 + 오프셋).
        let anchor_is_paragraph_top =
            applied_spacing_before > 0.5 && (self.anchor_y - paragraph_top).abs() <= 0.5;
        let (paragraph_anchor, host_origin) = if anchor_is_paragraph_top {
            (
                self.anchor_y,
                self.stored_host_origin
                    .filter(|origin| (origin - applied_spacing_before - self.anchor_y).abs() <= 0.5)
                    .unwrap_or(self.anchor_y + applied_spacing_before),
            )
        } else {
            (self.anchor_y - applied_spacing_before, self.anchor_y)
        };
        let positioned_top =
            paragraph_anchor + hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi);
        self.table_top = positioned_top.max(host_origin + host_line_height);
        self.occupied_bottom = self.table_top + box_tail;
        self
    }

    /// Recover a stored host only when the next source row accounts for exactly
    /// this measured band. A raw vpos by itself is not a page-layout oracle.
    /// The caller supplies a continuous, unedited column source frame; no painted
    /// node or successor's rendered position participates in this decision.
    pub fn with_stored_band_origin(
        mut self,
        para: &Paragraph,
        next: &Paragraph,
        frame_vpos: i32,
        frame_origin: f64,
        dpi: f64,
    ) -> Self {
        use crate::model::paragraph::LineSeg;
        let ([host], Some(successor)) = (para.line_segs.as_slice(), next.line_segs.first()) else {
            return self;
        };
        if para.controls.len() != 1
            || para.stored_text_partition_is_dirty()
            || next.stored_text_partition_is_dirty()
            || [host, successor]
                .iter()
                .any(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0)
            || successor.vertical_pos <= host.vertical_pos
            || host.vertical_pos < frame_vpos
            || !next.controls.is_empty()
            || !frame_origin.is_finite()
            || !dpi.is_finite()
            || dpi <= 0.0
        {
            return self;
        }
        let source_advance =
            (i64::from(successor.vertical_pos) - i64::from(host.vertical_pos)) as f64 * dpi
                / 7200.0;
        let measured_advance = self.occupied_bottom - self.anchor_y;
        // One HWPUNIT permits integer source rounding, not a visual tolerance.
        if (source_advance - measured_advance).abs() > dpi / 7200.0 {
            return self;
        }
        let origin = frame_origin
            + (i64::from(host.vertical_pos) - i64::from(frame_vpos)) as f64 * dpi / 7200.0;
        if !origin.is_finite() || origin < self.anchor_y {
            return self; // Never rewind already consumed flow into an earlier band.
        }
        let shift = origin - self.anchor_y;
        self.anchor_y = origin;
        self.stored_host_origin = Some(origin);
        self.table_top += shift;
        self.occupied_bottom += shift;
        self
    }

    /// This result owns a control following text on the paragraph's last logical
    /// line, not every paragraph-relative object drawn below some stored rows.
    /// Paragraph boundaries already live in the IR; an internal hard break ends
    /// the preceding text line even when the control has the same scalar offset.
    /// Missing character mapping is not evidence of a tail attachment.
    /// 표 제어문자가 글 맨 앞(첫 줄 시작)에 있고 뒤에 보이는 글이 있을 때의 위치(0).
    fn text_head_control_position(para: &Paragraph, control_index: usize) -> Option<usize> {
        let text_len = para.text.chars().count();
        if text_len == 0 || para.char_offsets.len() != text_len {
            return None;
        }
        let position = *para.control_text_positions().get(control_index)?;
        (position == 0
            && !para.text.contains('\n')
            && para
                .text
                .chars()
                .any(|ch| !ch.is_whitespace() && !ch.is_control() && ch != '\u{FFFC}'))
        .then_some(position)
    }

    fn text_tail_control_position(para: &Paragraph, control_index: usize) -> Option<usize> {
        let text_len = para.text.chars().count();
        if text_len == 0 || para.char_offsets.len() != text_len {
            return None;
        }
        let position = *para.control_text_positions().get(control_index)?;
        (position == text_len
            && para.text.rsplit('\n').next().is_some_and(|line| {
                line.chars()
                    .any(|ch| !ch.is_whitespace() && !ch.is_control() && ch != '\u{FFFC}')
            }))
        .then_some(position)
    }

    /// 저장 TAC 줄 뒤의 별도 부동 상자는 같은 호스트의 원점을 유지한다.
    /// 이미 소비한 TAC 끝에 문단 오프셋을 다시 더하지 않는다. 호출부가
    /// 인증한 연속 단 원점과 이 호스트의 실제 줄 밴드를 함께 요구한다.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn from_stored_inline_host(
        para: &Paragraph,
        table: &Table,
        stored_origin: Option<f64>,
        table_height: f64,
        before: f64,
        after: f64,
        dpi: f64,
    ) -> Option<Self> {
        let origin = stored_origin?;
        if !stored_inline_host_has_separate_float_frame(para, table)
            || ![origin, table_height, before, after, dpi]
                .iter()
                .all(|value| value.is_finite())
            || dpi <= 0.0
            || table_height < 0.0
        {
            return None;
        }
        let table_top =
            origin + before + hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi);
        Some(Self {
            flow: ParagraphFloatFlow::Exclusion,
            anchor_y: origin,
            stored_host_origin: Some(origin),
            stored_successor_line_origin: None,
            table_left: None,
            table_top,
            occupied_bottom: table_top + table_height + after,
        })
    }

    /// Preserve the same formatted before/body/after box in whole fit and paint.
    /// No text line is inferred from an empty control-only host.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn from_empty_reflow_host(
        para: &Paragraph,
        table: &Table,
        origin: f64,
        stored_origin: Option<f64>,
        applied_spacing_before: f64,
        table_height: f64,
        before: f64,
        after: f64,
        dpi: f64,
    ) -> Option<Self> {
        // 동일 단의 실제 원점0·연속 저장 사다리를 확인한 경우만 저장 원점을 쓴다.
        // 폭0 자체는 현재 흐름과 저장/paint 원점이 같다는 증거가 아니다.
        let stored_origin = stored_origin.filter(|_| saved_whole_empty_table_anchor(para, table));
        if !(empty_table_host_uses_formatted_box(para, table) || stored_origin.is_some()) {
            return None;
        }
        // [#8149] 저장 원점은 host 줄 위치(문단 앞 간격 뒤)다. 한/글은 문단 기준 표를 그보다
        // 위인 문단 윗변에 두므로(`from_saved_whole_empty_host` 와 같은 #7620 규칙) 상자는 적용한
        // 앞 간격을 뺀 자리에서 세운다(한글문서파일형식 13쪽 표 51: 종전 +6.7px).
        Self::empty_host_box(
            table,
            stored_origin.map_or(origin, |stored| stored - applied_spacing_before),
            stored_origin,
            table_height,
            before,
            after,
            dpi,
        )
    }

    /// [#7620] 쪽 경계 나눔이 켜졌지만 통째로 들어가는 빈 개체 앵커 표의 배치.
    ///
    /// 저장 첫 줄 원점은 문단 위 간격이 적용된 뒤의 좌표다(앞 줄 끝 + 앞 문단 아래 간격 +
    /// 이 문단 위 간격). 한글은 문단 기준 표를 그보다 위인 문단 윗변에 두고, 다음 줄은
    /// `문단 윗변 + 바깥 여백 위 + 표 높이 + 바깥 여백 아래`에서 시작한다. 그래서 상자는
    /// 문단 윗변에서 세우고 `tail` 에는 문단 아래 간격을 넣지 않는다. 분할 조각의
    /// 컷·높이는 소유하지 않으므로 호출자는 whole-fit 이 확정된 경우에만 이 배치를 기록한다.
    pub(crate) fn from_saved_whole_empty_host(
        para: &Paragraph,
        table: &Table,
        stored_origin: Option<f64>,
        applied_spacing_before: f64,
        table_height: f64,
        tail: f64,
        dpi: f64,
    ) -> Option<Self> {
        let origin = stored_origin.filter(|_| saved_empty_table_anchor_props(para, table))?;
        let mut placement = Self::empty_host_box(
            table,
            origin - applied_spacing_before,
            Some(origin),
            table_height,
            hwpunit_to_px(i32::from(table.outer_margin_top), dpi),
            tail,
            dpi,
        )?;
        // 앵커는 저장 줄 원점이다(`for_first_fragment` 가 여기서 위 간격을 뺀다).
        placement.anchor_y = origin;
        Some(placement)
    }

    /// A validated complete-row prefix owns its first physical fragment box.
    /// The empty anchor line does not precede this box as an extra text line.
    pub(crate) fn from_saved_prefix_empty_host(
        para: &Paragraph,
        table: &Table,
        origin: f64,
        prefix_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        if !saved_empty_table_anchor_props(para, table) {
            return None;
        }
        Self::empty_host_box(
            table,
            origin,
            Some(origin),
            prefix_height,
            hwpunit_to_px(i32::from(table.outer_margin_top), dpi),
            0.0,
            dpi,
        )
    }

    fn empty_host_box(
        table: &Table,
        origin: f64,
        stored_origin: Option<f64>,
        table_height: f64,
        before: f64,
        after: f64,
        dpi: f64,
    ) -> Option<Self> {
        if ![origin, table_height, before, after]
            .iter()
            .all(|value| value.is_finite())
            || table_height < 0.0
        {
            return None;
        }
        // A positive paragraph offset is physical space before the flow
        // object even though it has no content unit or saved host line.
        let table_top =
            origin + before + hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi);
        Some(Self {
            flow: ParagraphFloatFlow::Exclusion,
            anchor_y: origin,
            stored_host_origin: stored_origin,
            stored_successor_line_origin: None,
            table_left: None,
            table_top,
            occupied_bottom: table_top + table_height + after,
        })
    }

    /// 저장 사다리가 증언하는 빈 host 자리차지 표의 상자.
    ///
    /// 글자 없는 host 문단의 문단 기준 자리차지 표는 host 의 문단 앞 간격·줄 상자·
    /// 문단 뒤 간격을 흐름에 싣지 않는다. 표는 문단 위끝(앞 간격 이전)에서 시작하고,
    /// 다음 문단은 `표 + 위·아래 바깥여백` 바로 뒤에서 시작한다. 한/글 저장 사다리가
    /// 이를 그대로 적는다 — `다음.vpos − host.vpos = 세로오프셋 + 위여백 + 선언높이 +
    /// 아래여백 − 문단 앞 간격`(host vpos 는 앞 간격 뒤의 줄 위치다).
    /// `2025 행정업무운영 편람(최종).hwp` 구역 10 pi=73(앞 간격 20px): 저장 델타 278.8 =
    /// 291.3 + 7.5 − 20.0, 한/글 정본 299쪽 표 안 괘선 326.5(rhwp 종전 328.3, 앞 간격만큼
    /// 아래 앉고 흐름은 앞·뒤 간격과 줄 상자 43.3px 를 더 예약해 다음 표 pi=74 를 다음
    /// 쪽으로 넘겼다). pi=74(앞 간격 0): 327.3 = 319.8 + 7.5.
    ///
    /// 문단 단위 저장 증거로만 발동한다 — 등식이 ±2HU 안에서 맞지 않으면(쪽 경계 되감기,
    /// 다른 개체·글자가 섞인 host, 합성 줄) `None`. 측정한 표 높이가 선언과 1px 넘게
    /// 다르면 그 선언 상자가 그려지는 표가 아니므로 역시 `None`.
    pub(crate) fn from_empty_stored_ladder_host(
        para: &Paragraph,
        next: &Paragraph,
        table: &Table,
        origin: f64,
        spacing_before: f64,
        measured_table_height: f64,
        origin_closes_float_frame: bool,
        dpi: f64,
    ) -> Option<Self> {
        stored_empty_host_frame::from_stored_ladder(
            para,
            next,
            table,
            origin,
            spacing_before,
            measured_table_height,
            origin_closes_float_frame,
            dpi,
        )
    }

    /// 저장 사다리의 로컬 간격 계약을 인증하고 본체만 현재 재조판 높이로 갱신한다.
    /// 호출자는 해당 자식 표의 물리 프레임을 갱신했다는 출처를 확인한다.
    pub(crate) fn from_reflowed_empty_ladder_host(
        para: &Paragraph,
        next: &Paragraph,
        table: &Table,
        origin: f64,
        spacing_before: f64,
        measured_table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        stored_empty_host_frame::from_reflowed_ladder(
            para,
            next,
            table,
            origin,
            spacing_before,
            measured_table_height,
            dpi,
        )
    }

    /// 저장 LineSeg 대신 현재 frame에서 계산된 줄로 앵커를 결정한다.
    /// 모든 호스트 줄이 표보다 앞서는 계약만 소유하며, 혼합 배치를 임의로
    /// 본문 뒤 배치로 바꾸지 않는다. source의 UTF-16 위치/높이는 읽지 않는다.
    pub fn from_computed_host(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
        text_origin: f64,
        lines: &[ParagraphHostLine],
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        Self::from_computed_host_in(para, table, control_index, text_origin, text_origin, lines, table_height, dpi)
    }

    /// [hwpx-cowork] 2026-11-09 K4: `from_computed_host` + 문단 위끝(`paragraph_origin`, 앞 간격 전). 첫 줄 앵커의 문단 기준
    /// 양수 세로 오프셋은 문단 위끝에서 잰다(아래 `from_computed_host_at`).
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn from_computed_host_in(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
        paragraph_origin: f64,
        text_origin: f64,
        lines: &[ParagraphHostLine],
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        let char_pos = Self::text_tail_control_position(para, control_index)?;
        Self::from_computed_host_at(char_pos, para, table, paragraph_origin, text_origin, lines, table_height, dpi)
    }

    /// [#7418] 표 제어문자가 글 **앞**에 있는 host 의 계산 줄 배치.
    ///
    /// 글 끝 앵커 모델(`from_computed_host`, #6950 이 논리 순서를 지킨다)과 따로 둔다. 같은
    /// 기하 검사 — «모든 host 줄이 문단 기준 오프셋 위끝 전에 끝난다» — 를 통과할 때만 글이
    /// 표 위에 선다(한/글 자리차지: 오프셋 안에 자리가 있으면 글을 위에 둔다). 70833 pi=83
    /// (`- 규제 차등화…`, 줄 20px ≤ 오프셋 23.8)·21298295 pi=4(16 ≤ 20.2)·156403546 pi=22
    /// (20 ≤ 26.4)가 정본에서 표 위 제목이다. 오프셋이 줄보다 작으면(pr-1674: 0) None — 글은
    /// 표 아래로 간다.
    pub fn from_computed_head_host(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
        text_origin: f64,
        lines: &[ParagraphHostLine],
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        Self::from_computed_head_host_in(para, table, control_index, text_origin, text_origin, lines, table_height, dpi)
    }

    /// [hwpx-cowork] 2026-11-09 K4: `from_computed_head_host` + 문단 위끝(`paragraph_origin`).
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn from_computed_head_host_in(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
        paragraph_origin: f64,
        text_origin: f64,
        lines: &[ParagraphHostLine],
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        let char_pos = Self::text_head_control_position(para, control_index)?;
        Self::from_computed_host_at(char_pos, para, table, paragraph_origin, text_origin, lines, table_height, dpi)
    }

    /// 공백 호스트도 실제 재조판 줄을 점유한다. 줄이 양수 표 오프셋 안에
    /// 들어가면 그 줄 원점과 바깥여백을 같은 예약/배치 프레임으로 보존한다.
    /// 개행·저장 줄·다른 개체가 있으면 별도 소유 계약을 유지한다.
    pub(crate) fn from_computed_whitespace_host(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
        paragraph_origin: f64,
        text_origin: f64,
        lines: &[ParagraphHostLine],
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        let text_len = para.text.chars().count();
        if text_len == 0
            || !para.text.chars().all(|ch| matches!(ch, ' ' | '\t'))
            // [hwpx-cowork] 저장 줄 없는 HWPX도 열 때 합성 줄을 얻는다. 한/글 2022의
            // 공백 줄은 계산된 높이가 개체 위에 들어가면 그 자리에서 한 번만 전진한다.
            || !crate::renderer::para_has_no_stored_line_segs(para)
            || para.char_offsets.len() != text_len
            || !matches!(para.controls.as_slice(), [Control::Table(_)])
        {
            return None;
        }
        let char_pos = *para.control_text_positions().get(control_index)?;
        Self::from_computed_host_at(
            char_pos, para, table, paragraph_origin, text_origin, lines, table_height, dpi,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn from_computed_host_at(
        char_pos: usize,
        para: &Paragraph,
        table: &Table,
        paragraph_origin: f64,
        text_origin: f64,
        lines: &[ParagraphHostLine],
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        if !dpi.is_finite()
            || dpi <= 0.0
            || !table_height.is_finite()
            || table_height < 0.0
            || !is_para_topbottom_float(&table.common)
            || !matches!(table.common.layout_vert_align(), VertAlign::Top)
            || lines
                .first()
                .is_none_or(|line| line.char_start != 0 || line.top != 0.0)
        {
            return None;
        }
        let text_len = para.text.chars().count();
        if lines.iter().any(|line| {
            line.char_start > text_len
                || !line.top.is_finite()
                || !line.height.is_finite()
                || line.height < 0.0
        }) || lines
            .windows(2)
            .any(|pair| pair[1].char_start < pair[0].char_start || pair[1].top < pair[0].top)
        {
            return None;
        }
        // [hwpx-cowork] 2026-12-18 같은 시작 위치의 개체 줄·글줄 무리에서 그 위치의 제어문자는 첫 줄(개체 줄) 소속 —
        // `computed_control_line_index`. 종전 `rev().find(char_start <= char_pos)` 는 무리의 마지막 글줄을 골라 문단 기준
        // 표를 둘째 줄 위끝에서 재었다(샘플 01: 표·뒤 문단 4206HU 아래, 뒤 두 문단이 표 위 빈자리로 들어가 상자가 겹침).
        let anchor = &lines[computed_control_line_index(lines, |line| line.char_start, char_pos)?];
        if signed_hwpunit(table.common.vertical_offset) <= 0 {
            return computed_host_origin::stacked_frame(
                para,
                table,
                char_pos,
                text_origin,
                lines,
                table_height,
                dpi,
            );
        }
        // [hwpx-cowork] 2026-11-09 K4: 첫 줄 앵커의 문단 기준 양수 오프셋은 문단 위끝(앞 간격 전)에서 잰다 —
        // [#8156] 의 «문단 기준 세로 오프셋은 문단 원점에서 잰다»와 같은 규칙. 한/글 2022 회귀 20261104 W 본문 tbl
        // TOP_AND_BOTTOM mid 생성본(textPrev, 오프셋 2000, 앞 간격 830): 앵커 글 24590 = 문단 위 23760 + 830, 표 윗변
        // 25760 = 문단 위 + 2000, 뒤 문단 55760. 글줄 원점(앞 간격 뒤)에서 재면 표·뒤 문단이 830HU 내려간다.
        // 둘째 줄 이후 앵커는 종전대로 그 줄 위끝([#6879]). `paragraph_origin` 을 모르는 호출은 글줄 원점을 넘긴다.
        let offset_base = if std::ptr::eq(anchor, &lines[0]) {
            (paragraph_origin - text_origin).min(0.0)
        } else {
            anchor.top
        };
        let offset_top =
            offset_base + hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi);
        if lines.iter().any(|line| line.top + line.height > offset_top) {
            return None;
        }
        let anchor_y = text_origin + anchor.top;
        let table_top =
            text_origin + offset_top + hwpunit_to_px(table.outer_margin_top as i32, dpi);
        let occupied_bottom =
            table_top + table_height + hwpunit_to_px(table.outer_margin_bottom as i32, dpi);
        [anchor_y, table_top, occupied_bottom]
            .iter()
            .all(|v| v.is_finite())
            .then_some(Self {
                flow: ParagraphFloatFlow::Exclusion,
                anchor_y,
                // 단독 앵커는 표 예약에 쓴 글줄 원점도 소유한다. 같은 위치의
                // 형제 표가 있으면 모든 표를 소비한 흐름이 글줄 원점을 정한다.
                // 표 하나의 빈 공간만 보고 전체 호스트를 되감지 않는다.
                stored_host_origin: (!computed_host_origin::shares_float_anchor(para, char_pos))
                    .then_some(text_origin),
                stored_successor_line_origin: None,
                table_left: None,
                table_top,
                occupied_bottom,
            })
    }

    /// 선행 개체의 점유 구간을 지나도록 표 상자만 전진시킨다.
    /// 앵커 줄은 움직이지 않으며, 정렬된 구간을 한 번씩만 방문한다.
    pub fn clear_occupied_bands(mut self, bands: impl IntoIterator<Item = Range<f64>>) -> Self {
        let mut bands: Vec<_> = bands
            .into_iter()
            .filter(|band| band.start.is_finite() && band.end.is_finite() && band.start < band.end)
            .collect();
        bands.sort_by(|a, b| a.start.total_cmp(&b.start));
        for band in bands {
            if self.table_top < band.end && self.occupied_bottom > band.start {
                let shift = band.end - self.table_top;
                self.table_top = band.end;
                self.occupied_bottom += shift;
                // [hwpx-cowork] 2026-12-21 E-next(E-4 연쇄 갈래 3): 계산 빈 호스트의 바깥 상자·띠(`ComputedEmptyHost`)도 같은 표 상자다 —
                // 앞 띠 아래로 내린 표의 띠를 옛 자리에 두면 다음 빈 앵커 줄(`push_empty_anchor_line_below_computed_bands`)이 내려간 표를
                // 못 보고 옛 띠 끝에 놓인다. 한/글 2022 e3chain(앞 간격 0·오프셋 3409/1543/1545): 첫 host 표가 앞 글 문단 표 띠 아래
                // 9812 로 내려가고 다음 host 줄 13953 = 그 내려간 표 바깥 아래끝(엔진 종전 9780 = 옛 띠 끝).
                if let ParagraphFloatFlow::ComputedEmptyHost { outer_box_top, band_bottom, .. } = &mut self.flow {
                    *outer_box_top += shift;
                    *band_bottom += shift;
                }
            }
        }
        self
    }

    /// 저장 줄이 호스트 텍스트 전부를 표 앞에 배치하는 계약일 때 사용한다.
    /// `text_origin`은 spacing-before가 반영된 첫 텍스트 줄의 단 상대 원점이다.
    /// 원본이 아닌 합성/재조판 줄은 저장 좌표의 증거로 사용하지 않는다.
    pub fn from_stored_host(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
        text_origin: f64,
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        Self::text_tail_control_position(para, control_index)?;
        Self::from_stored_host_at(para, table, control_index, text_origin, table_height, dpi)
    }

    /// A natural empty host still has an explicit paragraph-relative anchor.
    /// When its line ends above the declared offset, it is the same preceding
    /// line frame as a text host, even if the successor starts on another page.
    pub(crate) fn from_empty_stored_offset_host(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
        text_origin: f64,
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        if !matches!(para.controls.as_slice(), [Control::Table(_)])
            || para
                .text
                .chars()
                .any(|ch| !ch.is_whitespace() && !ch.is_control() && ch != '\u{FFFC}')
            || para.cell_format_vpos_dirty
        {
            return None;
        }
        Self::from_stored_host_at(para, table, control_index, text_origin, table_height, dpi)
    }

    /// 글 앞 개체도 저장 호스트 줄이 양수 오프셋 안에서 모두 끝나면
    /// 같은 앵커 상자를 예약한다. 계산 줄과 저장 줄의 제어문자 소유를 구분한다.
    /// 원점은 글줄 앞 간격을 더하기 전의 문단 시작이다.
    pub fn from_stored_head_host(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
        text_origin: f64,
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        Self::text_head_control_position(para, control_index)?;
        Self::from_stored_host_at(para, table, control_index, text_origin, table_height, dpi)
    }

    /// [hwpx-cowork] #8686: the cell's stored control can sit between real
    /// text characters. The same stored line proof supplies the table origin.
    pub(crate) fn from_stored_inner_host(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
        text_origin: f64,
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        let text_len = para.text.chars().count();
        if para.char_offsets.len() != text_len || para.text.contains('\n')
            || !para_has_non_whitespace_text(para)
        {
            return None;
        }
        let position = *para.control_text_positions().get(control_index)?;
        if position == 0 || position >= text_len {
            return None;
        }
        Self::from_stored_host_at(para, table, control_index, text_origin, table_height, dpi)
    }

    /// 저장 글 앞 제어문자와 선행 호스트 줄이 동일한 앵커 계약에 속하는지 확인한다.
    pub(crate) fn stored_head_host_lines_are_valid(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
    ) -> bool {
        Self::text_head_control_position(para, control_index).is_some()
            && Self::stored_host_lines_are_valid(para, table, control_index)
    }

    fn from_stored_host_at(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
        text_origin: f64,
        table_height: f64,
        dpi: f64,
    ) -> Option<Self> {
        if !dpi.is_finite()
            || dpi <= 0.0
            || !table_height.is_finite()
            || table_height < 0.0
            || !is_para_topbottom_float(&table.common)
            || !matches!(table.common.layout_vert_align(), VertAlign::Top)
            || !Self::stored_host_lines_are_valid(para, table, control_index)
        {
            return None;
        }
        let anchor_y = text_origin
            + super::layout::stored_float_anchor_offset_px(para, table, control_index, dpi);
        let table_top = anchor_y
            + hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi)
            + hwpunit_to_px(table.outer_margin_top as i32, dpi);
        let occupied_bottom =
            table_top + table_height + hwpunit_to_px(table.outer_margin_bottom as i32, dpi);
        [anchor_y, table_top, occupied_bottom]
            .iter()
            .all(|v| v.is_finite())
            .then_some(Self {
                flow: ParagraphFloatFlow::Exclusion,
                anchor_y,
                stored_host_origin: None,
                stored_successor_line_origin: None,
                table_left: None,
                table_top,
                occupied_bottom,
            })
    }

    /// 저장 앵커의 줄 소유를 판정하는 공통 근거. 개체 바깥여백도 이 판정을 소비한다.
    pub(crate) fn stored_host_lines_are_valid(
        para: &Paragraph,
        table: &Table,
        control_index: usize,
    ) -> bool {
        is_para_topbottom_float(&table.common)
            && table.common.layout_vert_align() == VertAlign::Top
            && super::layout::stored_host_lines_precede_float(para, table, control_index)
            && !para.stored_text_partition_is_dirty()
            && !para.line_segs.is_empty()
            && para.line_segs.iter().all(|line| {
                line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            })
            && para.line_segs.windows(2).all(|pair| {
                pair[1].vertical_pos >= pair[0].vertical_pos
                    && pair[1].text_start >= pair[0].text_start
            })
    }
}

/// [hwpx-cowork] 2026-11-26 R5A: 그림·도형의 차지 상자(occupied_box). 쪽 나눔(흐름 띠·줄 조각 배제·겹침 피하기)과 그리기
/// (`picture_outer_box`·도형 배치)가 이 한 함수를 쓴다.
/// [hwpx-cowork] 2026-11-30 구조 정리 K11b: 상자는 차지 상자 기록(`object_alignment::object_box_any_hu` —
/// 생산자 하나)의 px 투영이다. 종전에는 여기서 몸·여백·캡션(`caption_height_px`)·그림자를 다시 골라 셌다.
pub(crate) fn occupied_box(control: &Control, dpi: f64) -> Option<super::object_alignment::OccupiedBox> {
    match control {
        Control::Picture(picture) => picture_occupied_box(picture, dpi),
        Control::Shape(shape) => Some(shape_occupied_box(shape, dpi)),
        Control::Equation(equation) => Some(super::object_alignment::equation_box_hu(equation, false).occupied_px(dpi)),
        _ => None,
    }
}

/// 그림의 차지 상자 — 기록(표시 틀 + 바깥 여백 + 캡션)의 px 투영. 틀이 비면 `None`.
pub(crate) fn picture_occupied_box(picture: &Picture, dpi: f64) -> Option<super::object_alignment::OccupiedBox> {
    let record = super::object_alignment::picture_box_hu(picture, None, false);
    if record.body_width <= 0 || record.body_height <= 0 {
        return None;
    }
    Some(record.occupied_px(dpi))
}

/// 도형의 차지 상자 — 기록(sz + 바깥 여백 + 평행 그림자 + 캡션)의 px 투영.
pub(crate) fn shape_occupied_box(
    shape: &crate::model::shape::ShapeObject,
    dpi: f64,
) -> super::object_alignment::OccupiedBox {
    super::object_alignment::shape_box_hu(shape, None, false).occupied_px(dpi)
}

/// 개체 배치에 쓰이는 실제 좌표계. Paper와 Page(본문 영역)를 구분하며,
/// 셀/문단의 container를 종이나 단으로 대체하지 않는다.
///
/// #6812: 점유 영역도 paint와 같은 원점·정렬 해석을 사용할 수 있도록
/// 렌더 노드 생성과 무관한 계산으로 분리한다. 크기는 호출자가 캡션과
/// 바깥 여백까지 포함해 해석한 개체 상자의 크기다.
pub(crate) struct ObjectPlacementFrame<'a> {
    pub(crate) container: &'a LayoutRect,
    pub(crate) column: &'a LayoutRect,
    pub(crate) body: &'a LayoutRect,
    pub(crate) paper: &'a LayoutRect,
    pub(crate) paragraph_y: f64,
    pub(crate) alignment: Alignment,
    pub(crate) dpi: f64,
    ///
    /// 문단 기준 개체만 쓴다 — 쪽·종이 기준 개체만 다루는 틀은 `false` 로 둔다.
    pub(crate) extend_vert_limit: bool,
}

impl ObjectPlacementFrame<'_> {
    /// 기준 영역 → 정렬 → signed offset. 저장 LineSeg나 paint 목록은 읽지 않는다.
    ///
    /// [hwpx-cowork] 2026-11-26 R5A: 자리 식 하나 — 세로 오프셋은 `object_alignment::vertical_offset_hu`, 정렬은 개체 정렬
    /// (`object_alignment::aligned_origin`)을 쓴다. `width`·`height` 는 부른 쪽이 낸 차지 상자(occupied_box)다.
    pub(crate) fn position(&self, common: &CommonObjAttr, width: f64, height: f64) -> (f64, f64) {
        use super::object_alignment::{aligned_origin, vertical_offset_hu, Edge};
        let h_offset = hwpunit_to_px(signed_hwpunit(common.horizontal_offset), self.dpi);
        // [hwpx-cowork] 2026-11-26 R5A: 음수 세로 오프셋은 '문단 기준 + 본문 제한'일 때만 0(배치 방식과 무관).
        // 종전: 문단 기준 자리차지·어울림 계열이면 본문 제한과 무관하게 0 — 조판 회귀 A `v-offset--1000`(빼기 기호 글자 →
        // 파서가 0)·B `offset-negative` 는 본문 제한 켠 개체라 같은 값. 본문 제한 끈 개체는 한/글이 음수 그대로(
        // import-voff-neg-para-free: −3000 → 그림 y −1020).
        let v_offset = hwpunit_to_px(vertical_offset_hu(common, self.extend_vert_limit), self.dpi);
        // [hwpx-cowork] 2026-11-04 음수 가로 오프셋은 자르지 않는다 — 한/글은 부호 없는 표기의 음수
        // (4294962296 = −5000)를 그대로 써서 개체를 단 왼끝 밖(왼쪽 여백)으로 보낸다(개체 변수 검정 그림·표·차트
        // horzOffset). 예전에 0 으로 자르던 근거(조판 회귀 A `h-offset--1500`)는 빼기 기호 글자였고, 한/글은 그
        // 글자를 0 으로 읽는다 — 이제 파서(`parse_pos_offset`)가 0 으로 읽는다.
        let x = if common.treat_as_char {
            match self.alignment {
                Alignment::Center | Alignment::Distribute => {
                    self.container.x + (self.container.width - width).max(0.0) / 2.0
                }
                Alignment::Right => self.container.x + (self.container.width - width).max(0.0),
                _ => self.container.x,
            }
        } else {
            let reference = match common.horz_rel_to {
                HorzRelTo::Paper => self.paper,
                HorzRelTo::Page => self.body,
                HorzRelTo::Column => self.column,
                HorzRelTo::Para => self.container,
            };
            aligned_origin(
                reference.x,
                reference.width,
                width,
                Edge::horizontal(effective_horz_align(common.horz_align)),
                h_offset,
            )
        };
        let y = if common.treat_as_char {
            self.paragraph_y
        } else {
            let (reference_y, reference_height) = match common.vert_rel_to {
                VertRelTo::Paper => (self.paper.y, self.paper.height),
                VertRelTo::Page => (self.body.y, self.body.height),
                VertRelTo::Para => (self.paragraph_y, self.container.height),
            };
            aligned_origin(
                reference_y,
                reference_height,
                height,
                Edge::vertical(effective_vert_align(common.vert_rel_to, common.layout_vert_align())),
                v_offset,
            )
        };
        (x, y)
    }

    /// [hwpx-cowork] 2026-11-26 R5A: 차지 상자(occupied_box)를 자리 식(vertical_offset)으로 놓은 상자 원점 — `position` 과 같다.
    pub(crate) fn place_box(&self, common: &CommonObjAttr, occupied: &super::object_alignment::OccupiedBox) -> (f64, f64) {
        self.position(common, occupied.outer_width(), occupied.outer_height())
    }

    /// [#7696] 쪽·종이 기준 자리차지(TopAndBottom) 그림·도형의 바깥 여백 포함 세로 밴드
    /// `(top, bottom)` (절대 y px). 자리차지 개체는 그 세로 구간에서 본문을 받지 않는다.
    /// 조판(흐름 배제 구간)과 배치(문단 시작 점프)가 이 한 계산을 공유한다.
    /// 단과 가로로 겹치지 않거나 문단 기준·글자처럼 취급 개체면 `None`.
    pub(crate) fn page_anchored_topbottom_band(&self, control: &Control) -> Option<(f64, f64)> {
        let common = match control {
            Control::Picture(picture) => &picture.common,
            Control::Shape(shape) => shape.common(),
            Control::Equation(equation) => &equation.common,
            _ => return None,
        };
        if common.treat_as_char
            || common.text_wrap != TextWrap::TopAndBottom
            || !matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
            || common.width == 0
            || common.height == 0
        {
            return None;
        }
        // [hwpx-cowork] 2026-11-25: 도형의 평행 그림자 몫도 띠(차지 상자).
        // [hwpx-cowork] 2026-11-26 R5A: 차지 상자는 공통 `occupied_box` — 그리기(`picture_outer_box`·도형 배치)와 같은 상자.
        let occupied = occupied_box(control, self.dpi)?;
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        let (x, y) = self.position(common, width, height);
        if ![x, y].iter().all(|v| v.is_finite())
            || x + width <= self.column.x + 0.5
            || x >= self.column.x + self.column.width - 0.5
        {
            return None;
        }
        Some((y, y + height))
    }

    /// 자리차지 개체의 완전한 바깥 상자 뒤에 저장된 빈 호스트 줄의 원점.
    /// 첫 저장 vpos가 개체 뒤의 줄이면 그 값을 쪽 원점으로 빼지 않는다.
    /// 개체·캡션·바깥 여백과 원본 줄이 같은 경계를 닫을 때만 인증한다.
    pub(crate) fn stored_topbottom_host_line_origin(&self, para: &Paragraph) -> Option<f64> {
        use crate::model::paragraph::LineSeg;
        let [line] = para.line_segs.as_slice() else {
            return None;
        };
        if para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || line.vertical_pos <= 0
            || line.line_height <= 0
            || para
                .text
                .chars()
                .any(|ch| !ch.is_whitespace() && !ch.is_control() && ch != '\u{fffc}')
        {
            return None;
        }
        let origin = hwpunit_to_px(line.vertical_pos, self.dpi);
        let mut witnessed = false;
        for control in &para.controls {
            match control {
                Control::SectionDef(_) => continue,
                Control::ColumnDef(columns) if columns.column_count == 1 => continue,
                _ => {}
            }
            let (_, bottom) = self.page_anchored_topbottom_band(control)?;
            if (bottom - self.column.y - origin).abs() > self.dpi / 7200.0 {
                return None;
            }
            witnessed = true;
        }
        witnessed.then_some(origin)
    }

    /// 실제 출력과 같은 여백·캡션 포함 상자. 흐름에 영향을 주는 Square 그림만 등록한다.
    /// `allow_overlap`은 floating 개체 간 허용이며 TAC 줄의 어울림을 취소하지 않는다.
    pub(crate) fn picture_exclusion(
        &self,
        picture: &Picture,
        paragraph: &Paragraph,
        control_index: usize,
        styles: &super::style_resolver::ResolvedStyleSet,
    ) -> Option<FrameExclusion> {
        // [hwpx-cowork] 2026-12-02 개체 속성 감사: 빈틈·통과도 어울림 배제다 — 한/글 가져오기가 TIGHT·THROUGH 를 어울림(0)으로 둔다
        // (`PlacedWrap::from_text_wrap`, 한/글 2022 objprops wrap-kinds WR2 빈틈 그림 옆 글 x 286.7px = 어울림 WR1).
        if !wraps_as_square(picture.common.text_wrap) {
            return None;
        }
        self.picture_occupied(picture, paragraph, control_index, styles)
    }

    /// [hwpx-cowork] 2026-11-25 R4A: 배치 방식과 무관한 그림 차지 상자(크기 + 캡션 + 바깥 여백, 쪽 절대
    /// HU). 어울림이면 줄 조각 배제와 같은 값이고, 자리차지는 쪽 배치 목록의 겹침 피하기가 이 상자로 잰다.
    pub(crate) fn picture_occupied(
        &self,
        picture: &Picture,
        paragraph: &Paragraph,
        control_index: usize,
        styles: &super::style_resolver::ResolvedStyleSet,
    ) -> Option<FrameExclusion> {
        self.picture_occupied_at(picture, paragraph, control_index, styles, true)
    }

    /// [hwpx-cowork] 2026-11-30 rewind (b): 들어감 검사는 개체의 **원래 자리**(문단 위 + 줄 오프셋 + 세로 오프셋)로
    /// 한다. 본문 제한 그림을 단 아래끝 안으로 끌어올리는 것(#8660 그리기 자리)은 검사를 통과한 뒤의 일이다 — 끌어올린 자리로 재면
    /// 넘치는 그림이 검사를 통과해 이 쪽에 남는다(한/글 2022 값 probe_objects_object-s2_reflow object-r-rewind-*: 문단 394 셋째 줄 그림
    /// 63380..68380 > 한계 → 넘쳐 다음 쪽 맨 위 0..5000·뒤 문단 5000).
    pub(crate) fn picture_occupied_natural(
        &self,
        picture: &Picture,
        paragraph: &Paragraph,
        control_index: usize,
        styles: &super::style_resolver::ResolvedStyleSet,
    ) -> Option<FrameExclusion> {
        self.picture_occupied_at(picture, paragraph, control_index, styles, false)
    }

    fn picture_occupied_at(
        &self,
        picture: &Picture,
        paragraph: &Paragraph,
        control_index: usize,
        styles: &super::style_resolver::ResolvedStyleSet,
        pull_inside: bool,
    ) -> Option<FrameExclusion> {
        let common = &picture.common;
        if common.treat_as_char {
            return None;
        }
        // [hwpx-cowork] 2026-11-26 R5A: 공통 차지 상자(`occupied_box`).
        let occupied = picture_occupied_box(picture, self.dpi)?;
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        let (x, mut y) = self.position(common, width, height);
        // paint와 같은 control 소유 줄을 문단 상대 앵커로 소비한다.
        y += stored_picture_anchor_delta(
            paragraph,
            control_index,
            self.column.width,
            styles,
            self.dpi,
        )
        .unwrap_or(0.0);
        if pull_inside && common.flow_with_text && common.vert_rel_to == VertRelTo::Para {
            y = y.min((self.column.y + self.column.height - height).max(self.column.y));
        }
        if width <= 0.0
            || height <= 0.0
            || ![x, y, width, height].iter().all(|value| value.is_finite())
        {
            return None;
        }
        let hu = |px| super::px_to_hwpunit(px, self.dpi);
        Some(FrameExclusion {
            horizontal: self.exclusion_horizontal_hu(x, width),
            vertical: hu(y)..hu(y + height),
            policy: frame_exclusion_policy(common.text_flow),
        })
    }

    /// [hwpx-cowork] 2026-11-25: 줄 조각의 개체 가로 범위를 HU 정수로 — 단 왼쪽(HU)에서 개체 왼끝까지의
    /// 거리와 차지 폭을 각각 반올림한 정수로 더한다. px 끝점을 따로 내림하면 왼끝·오른끝이 1HU 어긋나 '큰 쪽만'의
    /// 같은 폭이 갈린다(한/글 2022 floats fl-largest-tie: 왼쪽 12000 = 오른쪽 12000 → 왼쪽, 엔진은 오른쪽이었다).
    fn exclusion_horizontal_hu(&self, x: f64, width: f64) -> std::ops::Range<i32> {
        let round_hu = |px: f64| (px * 7200.0 / self.dpi).round() as i32;
        let start = super::px_to_hwpunit(self.column.x, self.dpi)
            .saturating_add(round_hu(x - self.column.x));
        start..start.saturating_add(round_hu(width))
    }

    /// [#8282] 어울림 도형의 바깥 여백 포함 상자. 그림과 같은 흐름 배제 계약이다.
    /// 캡션 도형은 캡션 상자를 따로 가지므로 기존 경로에 남긴다.
    pub(crate) fn shape_exclusion(
        &self,
        shape: &crate::model::shape::ShapeObject,
    ) -> Option<FrameExclusion> {
        // [hwpx-cowork] 2026-12-02 개체 속성 감사: 빈틈·통과 = 어울림(`picture_exclusion` 과 같은 판정).
        if !wraps_as_square(shape.common().text_wrap) {
            return None;
        }
        self.shape_occupied(shape)
    }

    /// [hwpx-cowork] 2026-11-25 R4A: 배치 방식과 무관한 도형 차지 상자(바깥 여백·평행 그림자 포함, 쪽 절대 HU) —
    /// `picture_occupied` 와 같은 계약. 캡션 도형은 캡션 상자를 따로 가지므로 기존 경로에 남긴다.
    pub(crate) fn shape_occupied(
        &self,
        shape: &crate::model::shape::ShapeObject,
    ) -> Option<FrameExclusion> {
        let common = shape.common();
        if common.treat_as_char || super::composer::shape_caption_for_layout(shape).is_some() {
            return None;
        }
        // [hwpx-cowork] 2026-11-25: 평행 그림자 몫도 차지 상자 — 줄 조각이 그 상자를 피한다.
        // [hwpx-cowork] 2026-11-26 R5A: 공통 차지 상자(`occupied_box`).
        let occupied = shape_occupied_box(shape, self.dpi);
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        let (x, y) = self.position(common, width, height);
        if width <= 0.0
            || height <= 0.0
            || ![x, y, width, height].iter().all(|value| value.is_finite())
        {
            return None;
        }
        let hu = |px| super::px_to_hwpunit(px, self.dpi);
        Some(FrameExclusion {
            horizontal: self.exclusion_horizontal_hu(x, width),
            vertical: hu(y)..hu(y + height),
            policy: frame_exclusion_policy(common.text_flow),
        })
    }

    /// [hwpx-cowork] 2026-12-22 떠 있는 수식의 차지 상자(쪽 절대 HU) — `shape_occupied` 와 같은 계약.
    pub(crate) fn equation_occupied(&self, equation: &crate::model::control::Equation) -> Option<FrameExclusion> {
        let common = &equation.common;
        if common.treat_as_char || common.width == 0 || common.height == 0 {
            return None;
        }
        let occupied = super::object_alignment::equation_box_hu(equation, false).occupied_px(self.dpi);
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        let (x, y) = self.position(common, width, height);
        if width <= 0.0 || height <= 0.0 || ![x, y, width, height].iter().all(|value| value.is_finite()) {
            return None;
        }
        let hu = |px| super::px_to_hwpunit(px, self.dpi);
        Some(FrameExclusion {
            horizontal: self.exclusion_horizontal_hu(x, width),
            vertical: hu(y)..hu(y + height),
            policy: frame_exclusion_policy(common.text_flow),
        })
    }

    /// 어울림 수식의 줄 배제 상자 — `shape_exclusion` 과 같은 계약.
    pub(crate) fn equation_exclusion(&self, equation: &crate::model::control::Equation) -> Option<FrameExclusion> {
        if !wraps_as_square(equation.common.text_wrap) {
            return None;
        }
        self.equation_occupied(equation)
    }

    /// [#7548] 쪽·종이 기준 어울림(Square) 표의 바깥 여백 포함 상자.
    ///
    /// 문단 기준 표는 host 문단 frame(`plan_square_table_host`)이 같은 상자를 만든다.
    /// 쪽·종이 기준 표는 host 흐름 밖의 절대 위치라 host 와 무관하게 뒤 재조판 문단이
    /// 이 상자를 피한다 — 옆 공간이 있으면 그 줄만 좁히고, 쓸 수 있는 폭이 없으면
    /// `LayoutFrame` 이 상자 바닥으로 줄을 넘긴다. `allow_overlap` 은 개체끼리의 겹침
    /// 허용이라 글 배제를 취소하지 않는다(그림과 같은 계약). 옆 캡션은 둘째 가로 상자를
    /// 가지므로 기존 경로에 남긴다.
    pub(crate) fn page_anchored_square_table_exclusion(
        &self,
        table: &Table,
    ) -> Option<FrameExclusion> {
        let common = &table.common;
        if common.treat_as_char
            || common.text_wrap != TextWrap::Square
            || !matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
            || table.caption.is_some()
        {
            return None;
        }
        // [hwpx-cowork] 2026-11-26 R5A: 공통 차지 상자(occupied_box, 캡션 없는 표).
        // [hwpx-cowork] 2026-11-30 K11b: 차지 상자 기록(`table_box_hu` — 몸 폭 = 흐름 폭 열 경계 셈, 높이 = 선언 높이)의 px 투영.
        let occupied =
            super::object_alignment::table_box_hu(table, Some(common.height as i32), None, false).occupied_px(self.dpi);
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        if width <= 0.0 || height <= 0.0 {
            return None;
        }
        let (x, y) = self.position(common, width, height);
        if ![x, y].iter().all(|value| value.is_finite()) {
            return None;
        }
        let hu = |px| super::px_to_hwpunit(px, self.dpi);
        Some(FrameExclusion {
            horizontal: hu(x)..hu(x + width),
            vertical: hu(y)..hu(y + height),
            policy: frame_exclusion_policy(common.text_flow),
        })
    }
}

/// [hwpx-cowork] 2026-12-02 개체 속성 감사: 줄 조각이 옆으로 피하는 배치 방식 — 어울림·빈틈·통과(한/글 가져오기가 TIGHT·THROUGH 를
/// 어울림 0 으로 둔다 — `page_placement_list::PlacedWrap::from_text_wrap` 과 같은 판정 하나).
pub(crate) fn wraps_as_square(wrap: TextWrap) -> bool {
    super::page_placement_list::PlacedWrap::from_text_wrap(wrap) == super::page_placement_list::PlacedWrap::Square
}

fn frame_exclusion_policy(flow: TextFlow) -> FrameExclusionPolicy {
    match flow {
        TextFlow::BothSides => FrameExclusionPolicy::BothSides,
        TextFlow::LargestOnly => FrameExclusionPolicy::LargestSide,
        TextFlow::LeftOnly => FrameExclusionPolicy::LeftSide,
        TextFlow::RightOnly => FrameExclusionPolicy::RightSide,
    }
}

/// 분할기가 확정한 TAC 줄의 배치. x/y는 해당 단 원점 기준(px), 여백 포함 pen 좌표다.
/// 렌더는 이 결과를 소비하며 별도의 그림 회피 판정을 반복하지 않는다.
#[derive(Debug, Clone, Copy, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct InlineBoxPlacement {
    pub x: f64,
    pub y: f64,
    pub clearance: f64,
    /// 회피 프레임이 x도 확정했는가. 저장 줄의 수직 끝점과 독립된 소유권이다.
    pub resolved_x: bool,
    /// 저장 TAC 줄이 확정한 다음 흐름 위치(단 상대). 이 경우 x는 기존 표 정렬이 담당한다.
    pub advance_end: Option<f64>,
    /// 원본 개체 줄이 확정한 가로 펜. 없으면 기존 표 정렬을 소비한다.
    /// advance_end가 없으면 가로 소유만 인증하며 y·세로 전진을 덮어쓰지 않는다.
    pub stored_horizontal_pen: Option<f64>,
    /// 수용한 저장 TAC 줄의 기준값과 단 앵커. 뒤 글줄도 같은 쌍을 소비한다.
    pub stored_column_frame: Option<StoredColumnFrame>,
}
crate::storage::clone_copy!(InlineBoxPlacement);

impl InlineBoxPlacement {
    /// 회피 배치나 명시적인 줄 끝은 세로 프레임도 소유한다.
    /// 저장 가로 펜만 인증한 결과는 원본 줄의 세로 배치에 관여하지 않는다.
    pub(crate) fn owns_vertical_frame(&self) -> bool {
        self.stored_horizontal_pen.is_none() || self.advance_end.is_some()
    }
}

/// 가로 구간에서 원자적 inline 상자가 들어갈 첫 줄을 찾는다.
/// 그림 경계에서만 이동하는 LayoutFrame을 사용하며 저장 vpos는 입력받지 않는다.
/// 원래 프레임보다 넓은 상자는 축소하지 않고, 배제 영역이 없는 전폭 줄까지 기다린다.
pub(crate) fn place_inline_box(
    horizontal: Range<f64>,
    top: f64,
    width: f64,
    height: f64,
    alignment: Alignment,
    exclusions: &[FrameExclusion],
    dpi: f64,
) -> Option<InlineBoxPlacement> {
    if exclusions.is_empty()
        || ![horizontal.start, horizontal.end, top, width, height, dpi]
            .iter()
            .all(|v| v.is_finite())
        || horizontal.end <= horizontal.start
        || width <= 0.0
        || height <= 0.0
        || dpi <= 0.0
    {
        return None;
    }
    let hu = |px| super::px_to_hwpunit(px, dpi);
    let base = hu(horizontal.start)..hu(horizontal.end);
    let base_width = base
        .end
        .checked_sub(base.start)
        .filter(|width| *width > 0)?;
    let start = hu(top);
    let band_height = hu(height).max(1);
    // 다른 세로/가로 영역의 그림 때문에 기존 정렬·leading 경로를 대체하지 않는다.
    if !exclusions.iter().any(|e| {
        e.horizontal.start < base.end
            && base.start < e.horizontal.end
            && e.vertical.start < start.saturating_add(band_height)
            && start < e.vertical.end
    }) {
        return None;
    }
    let mut frame = LayoutFrame::new(base.clone(), start, exclusions.to_vec());
    frame.minimum_width = hu(width).max(1).min(base_width);
    let intervals = frame.carve(band_height);
    let lane = match alignment {
        Alignment::Right => intervals.last(),
        _ => intervals.first(),
    }?;
    let left = hwpunit_to_px(lane.start, dpi);
    let right = hwpunit_to_px(lane.end, dpi);
    let x = match alignment {
        Alignment::Right => (right - width).max(left),
        Alignment::Center => (left + (right - left - width) / 2.0).max(left),
        _ => left,
    };
    let y = hwpunit_to_px(frame.top, dpi).max(top);
    Some(InlineBoxPlacement {
        x,
        y,
        clearance: y - top,
        resolved_x: true,
        advance_end: None,
        stored_horizontal_pen: None,
        stored_column_frame: None,
    })
}

/// A paper/page-anchored side-wrap float that can explain a stored body row's
/// missing right-side width.
///
/// Width alone is deliberately insufficient: a same-width object on another
/// vertical band must not make an unrelated paragraph keep stale narrow rows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FloatCarveEvidence {
    pub(crate) width: i32,
    pub(crate) vertical: Range<i32>,
}

impl FloatCarveEvidence {
    /// A stored row may use this evidence only when its missing width matches
    /// and at least one of the paragraph's stored vertical bands intersects the
    /// float. A same-width object elsewhere is not an exclusion provenance.
    pub(crate) fn matches_stored_rows(
        &self,
        missing_width: i32,
        rows: &[crate::model::paragraph::LineSeg],
        tolerance: i32,
    ) -> bool {
        (missing_width - self.width).abs() <= tolerance
            && rows.iter().any(|segment| {
                let top = segment.vertical_pos;
                let bottom = top.saturating_add(segment.line_height.max(1));
                top < self.vertical.end && self.vertical.start < bottom
            })
    }
}

// [hwpx-cowork] 2026-11-04 안쪽·바깥쪽 가로 정렬(INSIDE/OUTSIDE)은 쪽 번호에 따라 뒤집힌다 — 한/글 2022 실측
// (개체 변수 검정: 홀수 쪽 INSIDE=왼쪽·OUTSIDE=오른쪽, 짝수 쪽 INSIDE=오른쪽·OUTSIDE=왼쪽. 그림 8쪽 OUTSIDE→왼쪽,
// 차트 5쪽 INSIDE→왼쪽·6쪽 OUTSIDE→왼쪽, 표 14쪽 INSIDE→오른쪽·15쪽 OUTSIDE→오른쪽, 조판 회귀 A 1쪽 문서는 모든
// 개체 INSIDE=왼쪽·OUTSIDE=오른쪽). 배치 함수 대부분이 쪽 번호를 받지 않으므로 그리기 진입점
// (`build_render_tree`)이 지금 쪽 색인을 스레드 지역 값으로 정하고 정렬을 풀 때 읽는다. 정하지 않은 경로
// (조판 높이 셈 등)는 홀수 쪽(옛 동작)으로 본다.
/// [hwpx-cowork] 2026-12-22 ups093: 한 문단이 가진 개체의 흐름 기록을 문서 차례(조판 부호 번호)로 준다. 문단 끝을 정하는 두 곳(쪽 나눔
/// `close_paragraph_float_flow`, 그리기 `layout.rs`)이 해시맵을 그대로 돌며 끝을 덮어써서, 빈 문단 하나에 자리차지 표가 여럿이면 끝이
/// 해시 차례로 정해졌다 — 같은 문서를 두 번째로 열면 3쪽 표가 다르게 놓였다(rnote labnote-001-cp-02 문단 1, 표 셋: 끝 94.6 또는 1019.3px).
/// 빈 문단에 표가 여럿이면 문단 끝은 가장 아래 표 끝이므로 `EmptyHost` 는 가장 아래 끝을 가진 하나만 준다.
pub(crate) fn paragraph_flow_placements(
    placements: &std::collections::HashMap<(usize, usize), ParagraphFloatPlacement>,
    para_index: usize,
) -> Vec<ParagraphFloatPlacement> {
    let mut own: Vec<(usize, ParagraphFloatPlacement)> = placements
        .iter()
        .filter(|(&(owner, _), _)| owner == para_index)
        .map(|(&(_, control), placement)| (control, *placement))
        .collect();
    own.sort_unstable_by_key(|(control, _)| *control);
    let lowest = own
        .iter()
        .filter(|(_, placement)| placement.flow == ParagraphFloatFlow::EmptyHost)
        .max_by(|(_, a), (_, b)| a.occupied_bottom.total_cmp(&b.occupied_bottom))
        .map(|(control, _)| *control);
    own.into_iter()
        .filter(|(control, placement)| {
            placement.flow != ParagraphFloatFlow::EmptyHost || Some(*control) == lowest
        })
        .map(|(_, placement)| placement)
        .collect()
}

thread_local! {
    static LAYOUT_PAGE_INDEX: std::cell::Cell<Option<u32>> = const { std::cell::Cell::new(None) };
}

/// 그리기 쪽 색인을 정한다. 돌려준 값이 사라지면 앞 값으로 되돌린다.
pub(crate) struct LayoutPageIndexScope(Option<u32>);

impl Drop for LayoutPageIndexScope {
    fn drop(&mut self) {
        let prev = self.0;
        LAYOUT_PAGE_INDEX.with(|c| c.set(prev));
    }
}

pub(crate) fn layout_page_index_scope(page_index: u32) -> LayoutPageIndexScope {
    LayoutPageIndexScope(LAYOUT_PAGE_INDEX.with(|c| c.replace(Some(page_index))))
}

// 표 칸 안 개체는 뒤집지 않는다 — 조판 회귀 A `splitCell` × INSIDE/OUTSIDE(칸이 2쪽으로 이어진 표의 2쪽 칸 안
// 개체: 한/글 INSIDE=왼쪽·OUTSIDE=오른쪽 그대로). 표 그리기 깊이를 세어 칸 안(깊이 ≥ 1)이면 홀수 쪽 규칙을 쓴다.
thread_local! {
    static TABLE_LAYOUT_DEPTH: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}

pub(crate) struct TableLayoutDepthScope;

impl Drop for TableLayoutDepthScope {
    fn drop(&mut self) {
        TABLE_LAYOUT_DEPTH.with(|c| c.set(c.get().saturating_sub(1)));
    }
}

/// 표 하나를 그리는 동안 깊이를 하나 올린다.
pub(crate) fn table_layout_depth_scope() -> TableLayoutDepthScope {
    TABLE_LAYOUT_DEPTH.with(|c| c.set(c.get() + 1));
    TableLayoutDepthScope
}

fn resolve_inside_outside(align: HorzAlign, max_depth: u32) -> HorzAlign {
    let nested = TABLE_LAYOUT_DEPTH.with(|c| c.get()) > max_depth;
    let even_page =
        !nested && LAYOUT_PAGE_INDEX.with(|c| c.get()).map_or(false, |i| i % 2 == 1);
    match align {
        HorzAlign::Inside if even_page => HorzAlign::Right,
        HorzAlign::Outside if even_page => HorzAlign::Left,
        other => other,
    }
}

/// 표 자신의 가로 정렬(그 표를 그리는 중이라 깊이가 하나 올라가 있다).
pub(crate) fn effective_table_horz_align(align: HorzAlign) -> HorzAlign {
    resolve_inside_outside(align, 1)
}

/// INSIDE/OUTSIDE 를 지금 쪽의 왼쪽/오른쪽으로 푼다(쪽 색인 0 = 1쪽 = 홀수 쪽).
pub(crate) fn effective_horz_align(align: HorzAlign) -> HorzAlign {
    resolve_inside_outside(align, 0)
}

#[allow(dead_code)]
fn effective_horz_align_unused(align: HorzAlign) -> HorzAlign {
    let even_page = LAYOUT_PAGE_INDEX.with(|c| c.get()).map_or(false, |i| i % 2 == 1);
    match align {
        HorzAlign::Inside if even_page => HorzAlign::Right,
        HorzAlign::Outside if even_page => HorzAlign::Left,
        other => other,
    }
}

/// [hwpx-cowork] 2026-11-04 문단 기준(vertRelTo=PARA) 개체의 세로 정렬은 한/글이 늘 위(TOP)로 본다 —
/// CENTER/BOTTOM 을 주어도 개체가 문단 위에서 오프셋만큼 내려온 자리에 놓인다(개체 변수 검정 그림·표
/// `vertAlign (vertRelTo PARA)`: 한/글 상자·다음 글 = TOP 과 같음, 엔진은 쪽 가운데·바닥으로 옮겼다).
pub(crate) fn effective_vert_align(rel: VertRelTo, align: VertAlign) -> VertAlign {
    if rel == VertRelTo::Para {
        VertAlign::Top
    } else {
        align
    }
}

/// [hwpx-cowork] 2026-12-22 ups093: 문단 기준 어울림 표가 단 폭을 채워 앵커 줄이 표 아래로 내려간 저장 줄인가 — 글 없는 앵커의
/// 저장 줄이 단 왼끝에서 시작해 표 폭 이상이고, 표 띠가 그 줄 자리(문단 위끝)와 세로로 겹칠 때.
pub(crate) fn square_table_leaves_no_side_lane(
    para: &crate::model::paragraph::Paragraph,
    table: &crate::model::table::Table,
) -> bool {
    let common = &table.common;
    let [line] = para.line_segs.as_slice() else {
        return false;
    };
    !common.treat_as_char
        && common.text_wrap == crate::model::shape::TextWrap::Square
        && common.vert_rel_to == crate::model::shape::VertRelTo::Para
        && !para_has_real_text(para)
        && line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
        && line.column_start == 0
        && (common.vertical_offset as i32) < line.line_height
        && {
            // 남은 폭이 최소 줄 조각 1440HU(겹침 피하기 — `list_object_blocks_lines` 와 같은 값)보다 작을 때만 옆에 틈이 없다.
            // 가로 정렬과 상관없이 표 바깥 상자를 뺀 폭을 다 합쳐도 모자라면 어느 쪽에도 줄을 놓지 못한다.
            const MIN_SIDE_HU: i64 = 1440;
            let outer = i64::from(common.width)
                + i64::from(table.outer_margin_left)
                + i64::from(table.outer_margin_right);
            let free = i64::from(line.segment_width) - outer;
            i64::from(line.segment_width) >= i64::from(common.width) && free < MIN_SIDE_HU
        }
}

/// [hwpx-cowork] 2026-12-22 ups093: '쪽 영역 안으로 제한'이 꺼진 문단 기준 위 정렬 자리차지 개체가 음수 세로
/// 오프셋으로 문단 위끝보다 위로 올라간 몫(px). 한/글은 그 몫을 앞 흐름 위에 겹쳐 놓고 본문은
/// `오프셋 + 높이 + 아래 여백` 만큼만 민다. 한/글 2022 줄 기록(upstream 2,361문서)의 해당 개체 5건 모두:
/// 그림 −5668·6074 → 같은 문단 줄 406, 그림 −7085·6877 → 뒤 문단 300(띠 끝 음수 = 0), 표 −2968·5244·아래 1417
/// → 뒤 문단 3693. 제한이 켜진 개체는 위로 올라가지 않으므로 0(rhwp 0.9.3 2781755881 과 같은 규칙).
pub(crate) fn topbottom_overhang_above_para_px(common: &CommonObjAttr, dpi: f64) -> f64 {
    if common.treat_as_char
        || common.flow_with_text
        || common.vert_rel_to != VertRelTo::Para
        || common.text_wrap != TextWrap::TopAndBottom
        || common.layout_vert_align() != VertAlign::Top
    {
        return 0.0;
    }
    hwpunit_to_px((-signed_hwpunit(common.vertical_offset)).max(0), dpi)
}

/// Interpret an HWPUNIT value that may have been stored through a signed field.
pub(crate) fn signed_hwpunit(value: HwpUnit) -> i32 {
    value as i32
}

/// [hwpx-cowork] 머리말·꼬리말·바탕쪽·캡션처럼 본문 흐름 밖의 "영역 틀" 안에 떠 있는 개체의 배치 틀.
///
/// 한/글 2022 실측(조판 회귀 2026-11-03 A 묶음, 머리말·꼬리말·바탕쪽·캡션 × 55배치 × 8개체):
/// - 머리말·꼬리말: 가로 문단·단·쪽·종이, 세로 쪽·종이가 모두 머리말(꼬리말) 틀(본문 폭 ×
///   선언 높이)이다. 세로 문단은 그 문단 위.
/// - 바탕쪽: 가로 문단·단·쪽과 세로 쪽은 본문 영역, 종이는 종이, 세로 문단은 바탕쪽 문단 위
///   (첫 문단 = 본문 위).
/// - 캡션: 가로는 모두 캡션 틀(캡션 폭), 세로 쪽·종이는 캡션 위(높이 0 — 아래 정렬이면 개체
///   바닥이 캡션 위에 붙는다), 세로 문단은 그 캡션 문단 위.
/// - 문단·단 기준의 음수 오프셋은 0 으로 본다(가로 -1500·세로 -1000 이 모두 오프셋 0 자리).
/// - 바깥 여백은 상자의 일부 — 상자를 놓고 잉크는 (왼쪽, 위) 여백만큼 안쪽(본문 #6596 과 같다).
/// - 틀을 넘어도 당기지 않는다(세로 90000·가로 70000 은 쪽 밖으로 나가 보이지 않는다).
///   본문의 쪽 영역 제한(flowWithText) 끌어올림은 이 영역에 없다.
#[derive(Debug, Clone, Copy)]
pub(crate) struct RegionFloatFrame {
    /// 가로 문단·단 기준
    pub horz: LayoutRect,
    /// 쪽 기준(가로·세로)
    pub page: LayoutRect,
    /// 종이 기준(가로·세로)
    pub paper: LayoutRect,
    /// 세로 문단 기준의 위
    pub para_y: f64,
    pub dpi: f64,
}

impl RegionFloatFrame {
    /// 개체 잉크 원점(바깥 여백 안쪽, px). `width`·`height` 는 여백을 뺀 개체 크기.
    /// 글자처럼 취급 개체는 문단 위·가로 틀 왼쪽(문단 정렬은 호출자 몫)에 둔다.
    pub(crate) fn ink_origin(&self, common: &CommonObjAttr, width: f64, height: f64) -> (f64, f64) {
        if common.treat_as_char {
            return (self.horz.x, self.para_y);
        }
        let px = |hu: i32| hwpunit_to_px(hu, self.dpi);
        let (ml, mr) = (px(i32::from(common.margin.left)), px(i32::from(common.margin.right)));
        let (mt, mb) = (px(i32::from(common.margin.top)), px(i32::from(common.margin.bottom)));
        let box_w = width + ml + mr;
        let box_h = height + mt + mb;
        // 음수 → 0 은 문단·단 기준에서만 쟀다. 쪽·종이 기준 음수(틀 밖으로 내민 배경 등)는
        // 재지 않았으므로 그대로 둔다.
        let h_raw = signed_hwpunit(common.horizontal_offset);
        let v_raw = signed_hwpunit(common.vertical_offset);
        let h_offset = px(if matches!(common.horz_rel_to, HorzRelTo::Para | HorzRelTo::Column) {
            h_raw.max(0)
        } else {
            h_raw
        });
        let v_offset = px(if matches!(common.vert_rel_to, VertRelTo::Para) {
            v_raw.max(0)
        } else {
            v_raw
        });
        let reference = match common.horz_rel_to {
            HorzRelTo::Paper => &self.paper,
            HorzRelTo::Page => &self.page,
            HorzRelTo::Column | HorzRelTo::Para => &self.horz,
        };
        let box_x = match effective_horz_align(common.horz_align) {
            HorzAlign::Left | HorzAlign::Inside => reference.x + h_offset,
            HorzAlign::Center => reference.x + (reference.width - box_w) / 2.0 + h_offset,
            HorzAlign::Right | HorzAlign::Outside => {
                reference.x + reference.width - box_w - h_offset
            }
        };
        let box_y = match common.vert_rel_to {
            VertRelTo::Para => self.para_y + v_offset,
            VertRelTo::Page | VertRelTo::Paper => {
                let r = if matches!(common.vert_rel_to, VertRelTo::Page) {
                    &self.page
                } else {
                    &self.paper
                };
                match effective_vert_align(common.vert_rel_to, common.layout_vert_align()) {
                    VertAlign::Top | VertAlign::Inside => r.y + v_offset,
                    VertAlign::Center => r.y + (r.height - box_h) / 2.0 + v_offset,
                    VertAlign::Bottom | VertAlign::Outside => r.y + r.height - box_h - v_offset,
                }
            }
        };
        (box_x + ml, box_y + mt)
    }
}

/// [hwpx-cowork] 영역 틀 개체를 이미 정한 잉크 원점에 그리게 배치 속성을 바꾼 사본.
/// 종이 기준·왼쪽·위·오프셋 = 원점, 바깥 여백 0, 쪽 영역 제한 끔 — 각 개체 경로의 여백·끌어올림
/// 규칙이 다시 끼어들지 않는다.
pub(crate) fn region_positioned_common(common: &CommonObjAttr, x: f64, y: f64, dpi: f64) -> CommonObjAttr {
    let mut c = common.clone();
    let hu = |px: f64| super::px_to_hwpunit(px, dpi) as i32 as HwpUnit;
    c.treat_as_char = false;
    c.horz_rel_to = HorzRelTo::Paper;
    c.vert_rel_to = VertRelTo::Paper;
    c.horz_align = HorzAlign::Left;
    c.vert_align = VertAlign::Top;
    c.horizontal_offset = hu(x);
    c.vertical_offset = hu(y);
    c.margin.left = 0;
    c.margin.right = 0;
    c.margin.top = 0;
    c.margin.bottom = 0;
    c.flow_with_text = false;
    c
}

/// [hwpx-cowork] 그릇(표 칸·글상자) 안에 떠 있는 개체의 가로 기준 영역.
/// `text` 는 그릇의 글 영역(안 여백 안쪽), `box_*` 는 안 여백까지 포함한 그릇 상자.
#[derive(Debug, Clone, Copy)]
pub(crate) struct NestedFloatFrame {
    pub text_x: f64,
    pub text_w: f64,
    pub box_x: f64,
    pub box_w: f64,
    pub para_margin_left: f64,
    pub para_margin_right: f64,
}

/// [hwpx-cowork] 그릇 안 떠 있는 개체(글자처럼 취급 아님)의 가로 원점(개체 왼끝, px).
///
/// 한/글 2022 실측(바깥 1×1 표 칸·글상자 × 자리차지/어울림/글 앞/글 뒤 × 문단/단/쪽/종이 ×
/// 왼쪽/가운데/오른쪽 × 오프셋, 글 좌표로 잰 456사례):
/// - 기준 영역 — 문단: 글 영역에서 문단 왼·오른 여백을 뺀 곳, 단·쪽: 그릇 글 영역,
///   종이: 그릇 상자(칸 안 여백·글상자 안 여백 포함). 배치 방식과 무관하다.
/// - 왼쪽 = 기준 왼끝 + 바깥 왼여백 + 오프셋, 가운데 = 기준 가운데 + 오프셋,
///   오른쪽 = 기준 오른끝 − 폭 − 바깥 오른여백 − 오프셋.
/// - 그릇을 넘어도 당기지 않는다(넘친 부분은 그릇에서 잘린다).
///
/// 세로 기준이 쪽·종이이면 한/글은 그릇을 벗어나 쪽 좌표(단·쪽·종이)로 놓는다 — 이 함수는
/// 그 경우를 다루지 않는다(`None`, 호출자는 `nested_page_float_origin` 을 쓴다).
pub(crate) fn nested_float_origin_x(
    common: &CommonObjAttr,
    width: f64,
    outer_margin_left: f64,
    outer_margin_right: f64,
    frame: &NestedFloatFrame,
    dpi: f64,
) -> Option<f64> {
    if common.treat_as_char || !matches!(common.vert_rel_to, VertRelTo::Para) {
        return None;
    }
    let (ref_x, ref_w) = match common.horz_rel_to {
        HorzRelTo::Paper => (frame.box_x, frame.box_w),
        HorzRelTo::Para => (
            frame.text_x + frame.para_margin_left,
            (frame.text_w - frame.para_margin_left - frame.para_margin_right).max(0.0),
        ),
        _ => (frame.text_x, frame.text_w),
    };
    let offset = hwpunit_to_px(signed_hwpunit(common.horizontal_offset), dpi);
    // [hwpx-cowork] 2026-11-26 R5A: 자리 식 하나(개체 정렬 `aligned_horizontal_origin`) — 바깥 여백을 넣은 차지 상자를 정렬하고 개체는
    // 왼 여백만큼 안쪽. 왼·오른 정렬은 종전 식과 같고, 가운데는 좌우 여백이 다를 때 상자 기준(본문 표·그림과 같은 규칙).
    let x = super::object_alignment::aligned_horizontal_origin(
        ref_x,
        ref_w,
        outer_margin_left + width + outer_margin_right,
        effective_horz_align(common.horz_align),
        offset,
    ) + outer_margin_left;
    // [hwpx-cowork] 왼쪽으로는 그릇을 넘지 않는다 — 음수 오프셋(왼쪽 −1500)은 기준 왼끝 +
    // 바깥 왼여백에서 멈춘다(조판 회귀 2026-11-03: 칸·글상자의 표·그림·도형이 모두 오프셋 0
    // 자리, 개체는 잘리지 않고 통째로). 오른쪽으로 넘치는 큰 오프셋은 종전처럼 그대로 둔다.
    let pulls_left = offset < 0.0
        && matches!(
            common.horz_align,
            HorzAlign::Left | HorzAlign::Inside | HorzAlign::Center
        );
    Some(if pulls_left {
        x.max((ref_x + outer_margin_left).min(x - offset))
    } else {
        x
    })
}

/// [hwpx-cowork] 그릇(표 칸) 안 개체가 그릇을 벗어나 쪽 좌표로 놓이는가.
///
/// 한/글 2022 실측(회귀 시험 cell·splitCell × v-PAGE/v-PAPER × 그림·도형·글상자·묶음·표):
/// 세로 기준이 쪽·종이인 칸 안 개체는 칸이 아니라 본문 영역(쪽)·용지(종이)를 기준으로 놓이고
/// (가로 단·쪽 = 본문, 종이 = 용지), 칸 글 흐름을 밀지 않는다(앵커 문단 글은 칸 위에 그대로).
pub(crate) fn nested_float_escapes_to_page(common: &CommonObjAttr) -> bool {
    !common.treat_as_char && matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
}

/// [hwpx-cowork] 2026-11-10 S1: 칸 글 흐름에서 띠를 차지할 수 있는 개체의 공통 속성 — 그림·도형과
/// **자리차지(TopAndBottom) 수식**. 한/글 2022 회귀 시험(regression-20261103 cell·splitCell equation):
/// 문단 기준 자리차지 수식은 그림과 같은 띠를 만든다. 온전한 칸은 앵커 글이 수식 아래(재저장 줄 앵커 6000,
/// 뒤 7980 — 같은 자리 그림과 같다), 나뉜 칸은 들지 않는 수식 띠만 다음 조각 맨 위로 가고 앵커·뒤 두 줄은
/// 앞 조각에 남는다(뒤 2 vpos 6000, 다음 문단 31426 = 같은 자리 그림 31426).
/// 2026-11-10 b4: 어울림(Square·Tight·Through) 수식도 그림과 같은 칸 어울림 띠다 — 나뉜 칸 어울림 띠 미룸
/// (`split_cell_wrap_band_start`)과 같은 경로. 한/글 2022 splitCell equation 어울림 × 4 흐름: BOTH·LARGEST·RIGHT 는
/// 다음 문단 28299(= 같은 자리 그림, 개체 옆에 글), LEFT_ONLY(개체가 왼끝)는 31426(= 그림, 개체 아래부터).
/// 글 앞·글 뒤 수식은 넣지 않는다(흐름을 밀지 않고, 나뉜 칸 넘침 미룸 경로는 그림·도형만 실측).
pub(crate) fn cell_flow_object_common(control: &Control) -> Option<&CommonObjAttr> {
    match control {
        Control::Picture(picture) => Some(&picture.common),
        Control::Shape(shape) => Some(shape.common()),
        Control::Equation(equation)
            if !equation.common.treat_as_char
                && matches!(
                    equation.common.text_wrap,
                    TextWrap::TopAndBottom | TextWrap::Square | TextWrap::Tight | TextWrap::Through
                ) =>
        {
            Some(&equation.common)
        }
        _ => None,
    }
}

/// [hwpx-cowork] 2026-11-10 S1: 칸(폭 `cell_width_hu`) 오른쪽 끝 밖에서 시작하는 문단 기준 개체 — 한/글은
/// 칸 글 흐름에 자리를 주지 않는다. 한/글 2022 회귀 시험(regression-20261103, 단·칸 기준 왼쪽 정렬 가로 오프셋
/// 70000 > 칸 42000): cell·textbox 그림·수식은 앵커 줄 0·뒤 1980(오프셋 4000 이면 6000·7980), splitCell 은
/// 다음 문단 28299 = 개체 없는 칸(오프셋 4000 이면 31426). 본문의 같은 규칙은 `generated_para_float_push_bands`
/// (단과 가로로 겹칠 때만 민다), 나뉜 칸 쪽 상자의 같은 판정은 typeset `emit.rs` 의 «칸 밖에서 시작».
/// 왼쪽·안쪽 정렬만 본다(가운데·오른쪽 정렬은 오프셋이 칸 안쪽으로 당겨 이 판정에 들지 않는다).
pub(crate) fn cell_float_starts_beyond_cell(common: &CommonObjAttr, cell_width_hu: u32) -> bool {
    !common.treat_as_char
        && matches!(common.vert_rel_to, VertRelTo::Para)
        && matches!(common.horz_rel_to, HorzRelTo::Para | HorzRelTo::Column)
        && matches!(
            effective_horz_align(common.horz_align),
            HorzAlign::Left | HorzAlign::Inside
        )
        && i64::from(signed_hwpunit(common.horizontal_offset)) >= i64::from(cell_width_hu)
}

/// [hwpx-cowork] 2026-11-10 S1: 폭 `cell_width_hu` 칸 안에서 글 흐름 띠를 차지하는 개체(`cell_flow_object_common`
/// 중 칸 밖에서 시작하지 않는 것, `cell_float_starts_beyond_cell`). 칸을 모르면(`None`) 종전대로 모두.
pub(crate) fn cell_flow_object_common_within(
    control: &Control,
    cell_width_hu: Option<u32>,
) -> Option<&CommonObjAttr> {
    cell_flow_object_common(control).filter(|common| {
        cell_width_hu.is_none_or(|width| !cell_float_starts_beyond_cell(common, width))
    })
}

/// [hwpx-cowork] 그릇을 벗어난 쪽·종이 기준 개체의 원점(잉크 상자 왼쪽 위, px).
/// `body` = 본문 영역, `paper` = 용지. 바깥 여백은 가장자리 정렬에서 안쪽으로 든다.
pub(crate) fn nested_page_float_origin(
    common: &CommonObjAttr,
    width: f64,
    height: f64,
    body: &LayoutRect,
    paper: &LayoutRect,
    dpi: f64,
) -> (f64, f64) {
    let m = &common.margin;
    let (ml, mr, mt, mb) = (
        hwpunit_to_px(i32::from(m.left), dpi),
        hwpunit_to_px(i32::from(m.right), dpi),
        hwpunit_to_px(i32::from(m.top), dpi),
        hwpunit_to_px(i32::from(m.bottom), dpi),
    );
    let h_off = hwpunit_to_px(signed_hwpunit(common.horizontal_offset), dpi);
    let v_off = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let hr = if matches!(common.horz_rel_to, HorzRelTo::Paper) { paper } else { body };
    let x = match effective_horz_align(common.horz_align) {
        HorzAlign::Left | HorzAlign::Inside => hr.x + ml + h_off,
        HorzAlign::Center => hr.x + (hr.width - width) / 2.0 + h_off,
        HorzAlign::Right | HorzAlign::Outside => hr.x + hr.width - width - mr - h_off,
    };
    let vr = if matches!(common.vert_rel_to, VertRelTo::Paper) { paper } else { body };
    let y = match effective_vert_align(common.vert_rel_to, common.layout_vert_align()) {
        VertAlign::Top | VertAlign::Inside => vr.y + mt + v_off,
        VertAlign::Center => vr.y + (vr.height - height) / 2.0 + v_off,
        VertAlign::Bottom | VertAlign::Outside => vr.y + vr.height - height - mb - v_off,
    };
    (x, y)
}

/// [hwpx-cowork] 2026-11-26 R6A: 개체가 단과 가로로 겹치는가 — 그리기 `check_horizontal_overlap` 과 쪽 나눔(그릇 밖 쪽 기준
/// 띠)이 같은 식을 쓴다(가로 기준 영역 → 개체 정렬 정렬 → 오프셋, 개체 폭).
pub(crate) fn object_overlaps_column_horizontally(
    common: &CommonObjAttr,
    col_area: &LayoutRect,
    body_area: &LayoutRect,
    dpi: f64,
) -> bool {
    let h_offset = hwpunit_to_px(common.horizontal_offset as i32, dpi);
    let shape_w = hwpunit_to_px(common.width as i32, dpi);
    let (ref_x, ref_w) = match common.horz_rel_to {
        HorzRelTo::Paper => (0.0_f64, body_area.x + body_area.width + body_area.x),
        HorzRelTo::Page => (body_area.x, body_area.width),
        _ => (col_area.x, col_area.width),
    };
    let shape_x = super::object_alignment::aligned_origin(
        ref_x,
        ref_w,
        shape_w,
        super::object_alignment::Edge::horizontal(effective_horz_align(common.horz_align)),
        h_offset,
    );
    shape_x + shape_w >= col_area.x && shape_x <= col_area.x + col_area.width
}

/// [hwpx-cowork] 2026-11-26 R6A: 그릇(글상자 글·표 칸, 네 겹까지) 안에서 쪽·종이 기준으로 그릇을 벗어난 자리차지 개체 — 문서
/// 차례(그릇 안 문단 → 조판 부호). 자리(가로 겹침·세로 띠)는 `nested_escaped_page_band` 가 낸다(번호는 이 목록 차례라 쪽 나눔의
/// 기록 열쇠로 쓴다).
///
/// 한/글: 글상자·칸 안 글은 본문과 같은 규칙으로 조판한다. 그 안의 쪽·종이 기준 개체는 기준 영역이
/// 그릇이 아니라 쪽(본문)·종이이고, 본문 개체처럼 글 흐름에 띠를 만든다 — 한/글 2022 실측(
///
/// 첫 줄 vpos 6000 · 글상자 9960 / A-680bb8940414 글상자 칸 안 글상자 7606 · A-c114688b1e62 글상자 안 글상자 7606).
pub(crate) fn nested_escaped_page_objects(control: &Control) -> Vec<&CommonObjAttr> {
    let mut out = Vec::new();
    collect_nested_escaped(control, 0, false, &mut out);
    out
}

/// [hwpx-cowork] 2026-11-26 R6A: 본문 표(조판 부호 `Control::Table`)의 `nested_escaped_page_objects` 와 같은 목록·차례 — 나뉜 칸
/// 그리기가 표 값만 쥐고 있을 때 쓴다(번호 = 쪽 나눔 기록 열쇠 `PageBandRecord.nested` − 1).
pub(crate) fn nested_escaped_page_objects_in_table(table: &Table) -> Vec<&CommonObjAttr> {
    let mut out = Vec::new();
    for cell in &table.cells {
        for p in &cell.paragraphs {
            for c in &p.controls {
                collect_nested_escaped(c, 1, true, &mut out);
            }
        }
    }
    out
}

fn collect_nested_escaped<'a>(ctrl: &'a Control, depth: usize, nested: bool, out: &mut Vec<&'a CommonObjAttr>) {
    if depth > 4 {
        return;
    }
    if nested {
        let common = match ctrl {
            Control::Picture(p) => Some(&p.common),
            Control::Shape(s) => Some(s.common()),
            Control::Table(t) => Some(&t.common),
            Control::Equation(e) => Some(&e.common),
            _ => None,
        };
        if let Some(c) = common {
            if !c.treat_as_char && c.text_wrap == TextWrap::TopAndBottom && nested_float_escapes_to_page(c) {
                out.push(c);
            }
        }
    }
    match ctrl {
        Control::Shape(s) => {
            if let Some(tb) = s.drawing().and_then(|d| d.text_box.as_ref()) {
                for p in &tb.paragraphs {
                    for c in &p.controls {
                        collect_nested_escaped(c, depth + 1, true, out);
                    }
                }
            }
        }
        Control::Table(t) => {
            for cell in &t.cells {
                for p in &cell.paragraphs {
                    for c in &p.controls {
                        collect_nested_escaped(c, depth + 1, true, out);
                    }
                }
            }
        }
        _ => {}
    }
}

/// [hwpx-cowork] 2026-11-26 R6A: 그릇 밖 쪽·종이 기준 자리차지 개체(`nested_escaped_page_objects`)의 세로 띠(절대 y px, 위·아래
/// 바깥 여백 포함). 단과 가로로 겹치지 않으면 `None`. 자리는 칸·글상자 탈출과 같은 셈(`nested_page_float_origin`, 용지 = 실제 쪽
/// 크기). 그리기(본문 줄을 띠 아래로)와 쪽 나눔(글 침범·붙들기 판정의 띠)이 이 한 셈을 쓴다.
pub(crate) fn nested_escaped_page_band(
    common: &CommonObjAttr,
    column: &LayoutRect,
    body: &LayoutRect,
    paper: &LayoutRect,
    dpi: f64,
) -> Option<(f64, f64)> {
    if paper.width <= 0.0
        || paper.height <= 0.0
        || !object_overlaps_column_horizontally(common, column, body, dpi)
    {
        return None;
    }
    let h = hwpunit_to_px(common.height as i32, dpi);
    let w = hwpunit_to_px(common.width as i32, dpi);
    let (_, y) = nested_page_float_origin(common, w, h, body, paper, dpi);
    let top = y - hwpunit_to_px(i32::from(common.margin.top), dpi);
    let bottom = y + h + hwpunit_to_px(i32::from(common.margin.bottom), dpi);
    [top, bottom].iter().all(|v| v.is_finite()).then_some((top, bottom))
}

/// [hwpx-cowork] X2 flow0: 고정 칸 개체의 본문 단 차지 상자.
/// 실측 범위는 위·왼쪽 정렬, 음이 아닌 오프셋, 바깥 여백 없음이다. 세로는 단 상대.
pub(crate) fn fixed_cell_body_band(
    common: &CommonObjAttr,
    column: &LayoutRect,
    anchor: f64,
    dpi: f64,
) -> Option<LayoutRect> {
    if !unrestricted_cell_float(common)
        || common.horz_rel_to != HorzRelTo::Column
        || common.horz_align != HorzAlign::Left
        || common.vert_align != VertAlign::Top
        || common.margin.left != 0
        || common.margin.right != 0
        || common.margin.top != 0
        || common.margin.bottom != 0
    {
        return None;
    }
    let x = hwpunit_to_px(signed_hwpunit(common.horizontal_offset), dpi);
    let y = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let width = hwpunit_to_px(common.width as i32, dpi);
    let height = hwpunit_to_px(common.height as i32, dpi);
    if x < 0.0 || y < 0.0 || width <= 0.0 || height <= 0.0 || x + width > column.width {
        return None;
    }
    Some(LayoutRect { x: column.x + x, y: anchor + y, width, height })
}

/// [hwpx-cowork] X2 flow0: 배치 근거가 있는 칸 소유 개체의 차지 상자 입력.
fn fixed_cell_body_common(control: &Control) -> Option<&CommonObjAttr> {
    use crate::model::shape::ShapeObject;

    match control {
        Control::Table(table)
            if table.caption.is_none()
                && table.outer_margin_top == 0
                && table.outer_margin_bottom == 0 =>
        {
            Some(&table.common)
        }
        Control::Picture(picture) if picture.caption.is_none() => Some(&picture.common),
        Control::Shape(shape)
            if matches!(shape.as_ref(), ShapeObject::Rectangle(_) | ShapeObject::Group(_))
                && shape.caption().is_none()
                && shape.shadow_extent_hu() == (0, 0, 0, 0) =>
        {
            Some(shape.common())
        }
        Control::Equation(equation) => Some(&equation.common),
        _ => None,
    }
}

/// [hwpx-cowork] X2 flow0: 본문으로 나오는 칸 개체의 원본 주소.
/// 여러 자식의 겹침과 캡션을 포함한 경우는 별도 조판 조건이다.
pub(crate) fn fixed_cell_tac_object(table: &Table) -> Option<(usize, usize, usize, &CommonObjAttr)> {
    if !table.common.treat_as_char || table.caption.is_some() {
        return None;
    }
    let mut children = table.cells.iter().enumerate().flat_map(|(ci, cell)| {
        cell.paragraphs.iter().enumerate().flat_map(move |(pi, para)| {
            para.controls.iter().enumerate().filter_map(move |(oi, ctrl)| {
                let common = fixed_cell_body_common(ctrl)?;
                (unrestricted_cell_float(common) && common.horz_rel_to == HorzRelTo::Column)
                    .then_some((ci, pi, oi, common))
            })
        })
    });
    let child = children.next()?;
    children.next().is_none().then_some(child)
}

/// [hwpx-cowork] X2 flow0: CELL로 나뉘는 바깥 한 칸 표의 고정 자식.
/// 본문 높이보다 큰 바깥 표와 한 칸의 직접 자식 한 개를 실측했다.
pub(crate) fn fixed_cell_rowbreak_child<'a>(
    table: &'a Table,
    body: &LayoutRect,
    dpi: f64,
) -> Option<(usize, &'a Control, &'a CommonObjAttr)> {
    let [cell] = table.cells.as_slice() else { return None; };
    if !is_para_topbottom_float(&table.common)
        || !table.common.flow_with_text
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.caption.is_some()
        || table.common.vertical_offset != 0
        || table.outer_margin_top != 0
        || body.height <= 0.0
        // 재저장 표 개체의 높이는 첫 조각만 가리킬 수 있다. 칸의 선언 높이는 전체다.
        || hwpunit_to_px(table.common.height.max(cell.height) as i32, dpi) <= body.height
    {
        return None;
    }
    let mut children = cell.paragraphs.iter().enumerate().filter_map(|(pi, para)| {
        let [child] = para.controls.as_slice() else { return None; };
        let common = fixed_cell_body_common(child)?;
        let band = fixed_cell_body_band(common, body, 0.0, dpi)?;
        (band.y + band.height < body.height).then_some((pi, child, common))
    });
    let child = children.next()?;
    children.next().is_none().then_some(child)
}

/// [hwpx-cowork] 그릇 안 문단 기준 떠 있는 개체의 세로 오프셋(px). 한/글은 배치 방식과
/// 세로 정렬에 관계없이 문단 위 + 오프셋 + 바깥 위여백에 놓는다(위 실측). 음수 오프셋은
/// 재지 않았으므로 종전 `para_relative_float_table_lead` 처럼 0 으로 둔다.
pub(crate) fn nested_float_vertical_offset(common: &CommonObjAttr, dpi: f64) -> f64 {
    if common.treat_as_char || !matches!(common.vert_rel_to, VertRelTo::Para) {
        return 0.0;
    }
    hwpunit_to_px(signed_hwpunit(common.vertical_offset).max(0), dpi)
}

/// [#7008] 문단의 중첩 표가 **어느 줄에 속하는가** — `para.controls` 와 같은 길이로,
/// 표가 아닌 컨트롤 자리는 `None`.
///
/// 줄 소속을 추측하지 않는다. 저장 `LINE_SEG` 사다리가 있으면 **그 소속을 보존**하고
/// (컨트롤 시작과 줄 시작을 같은 원시 UTF-16 축으로 정규화한다),
/// 사다리가 없는 문단은 `None` 을 돌려 호출자가 재조판 경로로 가게 한다.
///
/// 이 매핑이 있으면 문단 높이는 "줄별 점유 높이의 합" 으로 계산된다 — 같은 줄의 표를
/// 세로로 합산하지 않고, 여러 줄이면 각 줄이 제 몫을 낸다.
pub(crate) fn para_nested_table_line_indices(para: &Paragraph) -> Option<Vec<Option<usize>>> {
    match para_nested_table_line_indices_with_storage(para, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn para_nested_table_line_indices_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    storage: &S,
) -> Result<Option<Vec<Option<usize>>>, S::Error> {
    let Some(lines) = stored_control_line_indices_with_storage(para, storage)? else {
        return Ok(None);
    };
    Ok(Some(
        storage.collect(
            para.controls
                .iter()
                .zip(lines)
                .map(|(ctrl, line)| matches!(ctrl, Control::Table(_)).then_some(line)),
        )?,
    ))
}

/// 저장 줄과 컨트롤은 모두 PARA_TEXT UTF-16 축에서 비교한다.
/// visible character 위치로 투영하면 한 갭 안의 서로 다른 컨트롤 시작이 소실된다.
pub(crate) fn stored_control_line_indices(para: &Paragraph) -> Option<Vec<usize>> {
    match stored_control_line_indices_with_storage(para, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn stored_control_line_indices_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    storage: &S,
) -> Result<Option<Vec<usize>>, S::Error> {
    if para.line_segs.is_empty() || crate::renderer::para_has_no_stored_line_segs(para) {
        return Ok(None);
    }
    Ok(Some(
        storage.collect(
            para.control_utf16_positions_with_storage(storage)?
                .into_iter()
                .map(|pos| {
                    (0..para.line_segs.len())
                        .rfind(|&li| para.line_seg_text_start(li) <= pos)
                        .unwrap_or(0)
                }),
        )?,
    ))
}

/// 측정과 셀 배치가 함께 소비하는 중첩 표의 저장 줄 그룹.
/// 저장 줄이 없으면 TAC의 같은 줄 소속을 가정하지 않고 종전 적층 폴백을 유지한다.
pub(crate) struct NestedTableGroup {
    pub(crate) line: Option<usize>,
    pub(crate) controls: Vec<usize>,
    pub(crate) side_by_side: bool,
}

/// A saved parent ladder can describe an anchor line without including its
/// block table's physical height. In that case subsequent paragraphs belong
/// after the block, including paragraphs with no visible text. Keep that flow
/// composition separate from page-local saved coordinates.
pub(crate) struct StoredBlockCellFlow {
    pub(crate) paragraph_origins: Vec<f64>,
    pub(crate) origins: Vec<Vec<Option<f64>>>,
    pub(crate) bottom: f64,
    /// 온전한 저장 프레임은 CellUnit 합으로 물리 빈 밴드를 다시 추측하지 않는다.
    pub(crate) closed_before_host: bool,
}

/// Stored text rows in successive single-column bands share a cell frame.
/// A new band starts after the preceding occupied line box plus the section's
/// inter-band space, rather than that line's ordinary trailing line spacing.
/// Object rows, explicit page/column breaks and incomplete saved ladders keep
/// their existing composition and fragment contracts.
pub(crate) struct StoredSingleColumnCellFlow {
    pub(crate) line_origins_hu: Vec<Vec<i32>>,
    pub(crate) content_end_hu: i32,
}

impl StoredSingleColumnCellFlow {
    pub(crate) fn line_advances_hu(&self) -> Vec<(usize, usize, i32)> {
        let lines: Vec<_> = self
            .line_origins_hu
            .iter()
            .enumerate()
            .flat_map(|(pi, lines)| {
                lines
                    .iter()
                    .enumerate()
                    .map(move |(li, &top)| (pi, li, top))
            })
            .collect();
        lines
            .iter()
            .enumerate()
            .map(|(index, &(pi, li, top))| {
                let next = lines
                    .get(index + 1)
                    .map_or(self.content_end_hu, |line| line.2);
                (pi, li, next - top + if index == 0 { top } else { 0 })
            })
            .collect()
    }
}

pub(crate) fn stored_single_column_cell_flow(
    paragraphs: &[Paragraph],
    section_column_spacing_hu: i32,
) -> Option<StoredSingleColumnCellFlow> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    if section_column_spacing_hu < 0
        || !paragraphs.iter().skip(1).any(|para| {
            para.controls
                .iter()
                .any(|control| matches!(control, Control::ColumnDef(_)))
        })
    {
        return None;
    }
    let mut band_origin = 0_i64;
    let mut occupied_end = 0_i64;
    let mut previous_top = None;
    let mut has_transition = false;
    let mut origins = Vec::with_capacity(paragraphs.len());
    for (pi, para) in paragraphs.iter().enumerate() {
        if para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || para.line_segs.is_empty()
            || !matches!(
                para.column_type,
                ColumnBreakType::None | ColumnBreakType::MultiColumn
            )
        {
            return None;
        }
        let positions = para.control_utf16_positions();
        let mut defines_band = false;
        for (ci, control) in para.controls.iter().enumerate() {
            let Control::ColumnDef(columns) = control else {
                return None;
            };
            if defines_band || columns.column_count != 1 || positions.get(ci).copied() != Some(0) {
                return None;
            }
            defines_band = true;
        }
        if defines_band && pi > 0 {
            band_origin = occupied_end.checked_add(i64::from(section_column_spacing_hu))?;
            has_transition = true;
        }
        let mut lines = Vec::with_capacity(para.line_segs.len());
        for line in &para.line_segs {
            if line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || line.vertical_pos < 0
                || line.line_height <= 0
            {
                return None;
            }
            let top = band_origin.checked_add(i64::from(line.vertical_pos))?;
            if previous_top.is_some_and(|previous| top <= previous) {
                return None;
            }
            occupied_end = occupied_end.max(top.checked_add(i64::from(line.line_height))?);
            previous_top = Some(top);
            lines.push(i32::try_from(top).ok()?);
        }
        origins.push(lines);
    }
    if !has_transition {
        return None;
    }
    Some(StoredSingleColumnCellFlow {
        line_origins_hu: origins,
        content_end_hu: i32::try_from(occupied_end).ok()?,
    })
}

pub(crate) fn stored_block_cell_flow(
    paragraphs: &[Paragraph],
    styles: &super::style_resolver::ResolvedStyleSet,
    dpi: f64,
    mut table_height: impl FnMut(&Table) -> f64,
) -> Option<StoredBlockCellFlow> {
    match stored_block_cell_flow_with_storage(
        paragraphs,
        styles,
        dpi,
        |table| Ok(table_height(table)),
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn stored_block_cell_flow_with_storage<S: crate::storage::Storage>(
    paragraphs: &[Paragraph],
    styles: &super::style_resolver::ResolvedStyleSet,
    dpi: f64,
    mut table_height: impl FnMut(&Table) -> Result<f64, S::Error>,
    storage: &S,
) -> Result<Option<StoredBlockCellFlow>, S::Error> {
    // Mixed inline/wrapping/absolute objects have their own line composition.
    // This plan covers saved text lines and empty hosts of paragraph-relative
    // block tables. NO_LS and collapsed ladders retain their existing paths.
    if !super::cell_vpos_ladder_is_intact(paragraphs)
        || paragraphs.iter().any(|p| {
            p.stored_text_partition_is_dirty()
                || p.cell_format_vpos_dirty
                || p.line_segs.is_empty()
                || p.line_segs.iter().any(|s| {
                    s.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                })
                || p.controls.iter().any(|c| match c {
                    Control::Table(t) => {
                        !p.text.trim().is_empty()
                            // Only a single object anchor line is replaced by
                            // this block. Other host lines need line-level
                            // text/object composition, not paragraph omission.
                            || p.line_segs.len() != 1
                            || t.common.treat_as_char
                            || t.common.text_wrap != TextWrap::TopAndBottom
                            || t.common.vert_rel_to != VertRelTo::Para
                            // This plan advances from the host's top. An
                            // upward or non-top anchor has a signed placement
                            // interval, not a block starting at that cursor;
                            // preserve its stored anchor/extent path instead.
                            || t.common.layout_vert_align() != VertAlign::Top
                            // [hwpx-cowork] 2026-12-22 ups093: '쪽 영역 안으로 제한'이 켜진 표는 음수 오프셋이 문단
                            // 위(0)로 잘리므로 여느 표 띠다 — 빈 앵커 줄(저장 줄 y 0·폭 0)을 표 아래에 더하지 않는다.
                            // 저장 1×1 틀(빈 문단 + 표) 87칸 가운데 앵커 줄만큼 큰 칸 0(딱 맞는 칸 46). issue7826
                            // 머리 표 7593 = 안쪽 7311(오프셋 −847) + 안 여백 282, 종전 8593.
                            || (signed_hwpunit(t.common.vertical_offset) < 0
                                && !t.common.flow_with_text)
                            || t.caption.is_some()
                    }
                    Control::Field(_) => false,
                    // A single-column definition sets the host context and
                    // owns no additional line or object box.
                    Control::ColumnDef(columns) => columns.column_count > 1,
                    _ => true,
                })
        })
    {
        return Ok(None);
    }
    let mut heights: Vec<Vec<f64>> = storage.vec(paragraphs.len())?;
    let mut unabsorbed_block = false;
    for (pi, para) in paragraphs.iter().enumerate() {
        let h: Vec<f64> = storage.try_collect(para.controls.iter().map(|c| match c {
            Control::Table(t) => table_height(t),
            _ => Ok(0.0),
        }))?;
        let block_height: f64 = nested_table_groups_with_storage(para, false, storage)?
            .iter()
            .map(|group| nested_group_occupied_height(para, group, &h, 0.0, dpi))
            .sum();
        if block_height > 0.0 {
            // 표 뒤에 있는 저장 호스트 줄은 뒤 줄까지의 간격에 표 높이를 다시 담지
            // 않는다. 앞 줄 끝·표 바깥 상자·호스트·뒤 줄이 같은 프레임을 닫으면
            // 짧은 뒤 간격은 저장 정보 누락의 근거가 아니다. 실제 배치와 같은
            // 원본 프레임을 대조해 완전한 저장 사다리를 합산 흐름으로 바꾸지 않는다.
            let before_host_frame = para.controls.iter().enumerate().any(|(ci, control)| {
                let Control::Table(table) = control else {
                    return false;
                };
                let body = h[ci]
                    - hwpunit_to_px(
                        i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom),
                        dpi,
                    );
                stored_nested_before_host::stored_table_before_host_frame(
                    paragraphs, pi, table, ci, 0.0, body, styles, dpi,
                )
                .is_some()
            });
            if before_host_frame {
                storage.push(&mut heights, h)?;
                continue;
            }
            if let Some(next) = paragraphs.get(pi + 1) {
                let saved_gap = hwpunit_to_px(
                    next.line_segs[0]
                        .vertical_pos
                        .saturating_sub(para.line_segs[0].vertical_pos),
                    dpi,
                );
                // The successor is not positioned after the physical block.
                // Its stored coordinate cannot be the complete parent extent.
                unabsorbed_block |= saved_gap < block_height;
            } else {
                // The last host has no successor that can witness the block's
                // extent. Its saved anchor line can be shorter than the block;
                // both begin at the same paragraph origin, rather than stacking
                // the anchor line before the table.
                unabsorbed_block |=
                    hwpunit_to_px(para.line_segs[0].line_height, dpi) < block_height;
            }
        }
        storage.push(&mut heights, h)?;
    }
    if !unabsorbed_block {
        // 호스트 앞에서 닫힌 표는 저장 위치를 재사용할 수 있다. 이 결과를
        // 반환하지 않으면 fallback이 호스트 아래에 같은 표 높이를 다시 더한다.
        return Ok(stored_closed_cell_frame::closed_before_host_flow(
            paragraphs, styles, &heights, dpi,
        ));
    }
    let mut result = StoredBlockCellFlow {
        paragraph_origins: storage.vec(paragraphs.len())?,
        origins: {
            let mut origins = storage.vec(paragraphs.len())?;
            for p in paragraphs {
                origins.push(storage.filled(p.controls.len(), None)?);
            }
            origins
        },
        bottom: 0.0,
        closed_before_host: false,
    };
    // [hwpx-cowork] 칸 첫 문단의 저장 첫 줄이 그 문단 첫머리 자리차지 표에 밀려 내려간 자리면
    // 칸 흐름의 시작은 그 줄이 아니라 문단 위다(fork `stored_head_float_pushdown_hu` 와 같은 계약,
    // 표판). 한/글 2022 재저장 줄: regression-20261103 B-d0f792129c87 칸 첫 문단(공백 host)의 줄
    // 30000 = 표 높이 30000, 뒤 문단 31980 — 표 위는 칸 글 위(0). 종전에는 30000 에서 흐름을 열어
    // 표가 400px 아래에 놓이고 칸 아래 끝에서 잘렸다.
    let first_vpos = paragraphs[0].line_segs[0].vertical_pos;
    let head_pushdown = stored_head_block_table_pushdown_hu(&paragraphs[0]);
    // [hwpx-cowork] 2026-12-19 E3: 칸 첫 문단의 저장 첫 줄 vpos 는 그 문단의 앞 간격을 품는다(문단 위 0 + 앞 간격).
    // 문단 기준 자리차지 표의 원점은 문단 위다 — 둘째 문단부터 앞 간격을 더하지 않는 것(`before = 0`)과 같다.
    // 한/글 2022 12.0.0.3146 재저장(시험지 e3nest, 칸 첫 문단 빈 host 줄 vpos = 앞 간격 700·2000): 겉 1×1 표 높이는
    // 앞 간격 0·700·2000 모두 6564(= 칸 안 여백 282 + 안쪽 표 6000 + 바깥 여백 282) · 세로 오프셋 1000 이면 7564 ·
    // 표 뒤 칸 글 한 줄이면 7664(앞 간격과 무관). 종전에는 줄 vpos 에서 흐름을 열어 앞 간격만큼 겉 표가 컸다
    // (18-2 p491 쪽 끝 표가 700 커져 둘로 나뉨). 줄이 표 띠 아래로 밀린 꼴(head_pushdown)은 그대로다.
    let first_lead = if head_pushdown.is_none()
        && paragraphs[0]
            .controls
            .iter()
            .any(|c| matches!(c, Control::Table(_)))
    {
        super::cell_first_para_stored_lead(
            &paragraphs[0],
            styles
                .para_styles
                .get(paragraphs[0].para_shape_id as usize)
                .map_or(0.0, |s| s.spacing_before),
            dpi,
        )
    } else {
        0.0
    };
    let mut cursor =
        hwpunit_to_px(first_vpos.saturating_sub(head_pushdown.unwrap_or(0)), dpi) - first_lead;
    for (pi, para) in paragraphs.iter().enumerate() {
        let style = styles.para_styles.get(para.para_shape_id as usize);
        let has_block = para.controls.iter().any(|c| matches!(c, Control::Table(_)));
        let before = if has_block {
            0.0
        } else {
            super::cell_paragraph_spacing_before(para, pi, style.map_or(0.0, |s| s.spacing_before))
        };
        cursor += before;
        storage.push(&mut result.paragraph_origins, cursor)?;
        if has_block {
            for group in nested_table_groups_with_storage(para, false, storage)? {
                let group_top = cursor;
                let mut advance = 0.0_f64;
                for ci in group.controls {
                    let Control::Table(table) = &para.controls[ci] else {
                        continue;
                    };
                    // Table origins exclude its top margin; the occupied span
                    // includes both outer margins and the explicit lead.
                    let lead =
                        super::layout::table_layout::para_relative_float_table_lead(table, dpi);
                    result.origins[pi][ci] =
                        Some(group_top + if group.side_by_side { 0.0 } else { advance });
                    advance = if group.side_by_side {
                        advance.max(lead + heights[pi][ci])
                    } else {
                        advance + lead + heights[pi][ci]
                    };
                }
                cursor += advance;
            }
            for (ci, control) in para.controls.iter().enumerate() {
                if let Control::Table(table) = control {
                    if let Some(advance) = block_table_trailing_whitespace_line_hu(para, table, ci)
                    {
                        cursor += hwpunit_to_px(advance, dpi);
                    }
                }
            }
        } else {
            for (li, seg) in para.line_segs.iter().enumerate() {
                if super::height_measurer::stored_seg_is_row_fragment(para, li) {
                    continue;
                }
                cursor += hwpunit_to_px(seg.line_height, dpi);
                if pi + 1 != paragraphs.len() || li + 1 != para.line_segs.len() {
                    cursor += hwpunit_to_px(seg.line_spacing, dpi);
                }
            }
        }
        if pi + 1 < paragraphs.len() {
            cursor += style.map_or(0.0, |s| s.spacing_after);
        }
        result.bottom = cursor;
    }
    Ok(Some(result))
}

/// [hwpx-cowork] 문단 첫머리 문단 기준 자리차지 표가 저장 첫 줄을 밀어 내린 거리(HWPUNIT).
///
/// 한/글 2022 는 표 띠(max(오프셋, 0) + 바깥 위 여백 + 높이 + 바깥 아래 여백)가 문단 첫 줄과 겹치면
/// 그 줄(공백·글 host)을 띠 아래로 내려 저장한다(vendor/README 72, 칸: 첫 줄 30000 = 표 30000).
/// 저장 사다리가 그 거리를 **정확히**(±2HU) 증명할 때만 돌려준다 — 그림·도형판
/// `layout::stored_head_float_pushdown_hu` 와 같은 계약이다.
fn stored_head_block_table_pushdown_hu(para: &Paragraph) -> Option<i32> {
    let first = para.line_segs.first()?.vertical_pos;
    if first <= 0 {
        return None;
    }
    let band = para
        .controls
        .iter()
        .filter_map(|control| match control {
            Control::Table(table)
                if !table.common.treat_as_char
                    && table.common.text_wrap == TextWrap::TopAndBottom
                    && table.common.vert_rel_to == VertRelTo::Para
                    && table.common.layout_vert_align() == VertAlign::Top =>
            {
                Some(
                    i64::from(signed_hwpunit(table.common.vertical_offset).max(0))
                        + i64::from(table.outer_margin_top)
                        + i64::from(table.common.height.min(i32::MAX as u32))
                        + i64::from(table.outer_margin_bottom),
                )
            }
            _ => None,
        })
        .max()?;
    ((i64::from(first) - band).abs() <= 2).then_some(first)
}

/// 문단 기준 글 앞/뒤 표는 같은 앵커에 겹치는 개체이며 별도의 흐름 띠가 아니다.
/// HWP5의 직인 표와 HWPX의 배경 표 모두 이 계약을 소비한다. TAC는 글줄에 참여한다.
pub(crate) fn nested_table_is_overlay(table: &Table) -> bool {
    !table.common.treat_as_char
        && matches!(
            table.common.text_wrap,
            TextWrap::BehindText | TextWrap::InFrontOfText
        )
        && table.common.vert_rel_to == VertRelTo::Para
        && matches!(
            table.common.horz_rel_to,
            HorzRelTo::Column | HorzRelTo::Para
        )
}

/// [hwpx-cowork] 2026-12-22 ups093b: 칸 글줄을 밀지 않으면서 칸을 제 끝까지 키우는 중첩 표 — 나눌 수 있는 문단 기준 글 앞/
/// 글 뒤 표. 칸 높이 재기와 나눔 유닛이 함께 읽는다.
pub(crate) fn overlay_table_grows_cell(host: &Paragraph, table: &Table) -> bool {
    nested_table_is_overlay(table)
        && (crate::renderer::para_has_no_stored_line_segs(host)
            // 저장 줄이 있어도 같다(쪽 영역 안으로 제한한 표) — 한/글 2022 task2097 문단 527: 칸 선언 10587, 글 앞 표 51122(실제 두 쪽)인 바깥
            // 표가 56321 + 55866 으로 나뉜다. 종전에는 선언 높이로 재어 나누지 않고 쪽 아래로 넘쳐 그렸다.
            || table.common.flow_with_text)
        && !crate::renderer::layout::LayoutEngine::split_cell_nested_table_is_atomic(table)
}

fn stored_empty_flow_lines(para: &Paragraph) -> Option<&[crate::model::paragraph::LineSeg]> {
    use crate::model::paragraph::LineSeg;
    if para_has_non_whitespace_text(para)
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
    {
        return None;
    }
    let lines = para.line_segs.as_slice();
    (!lines.is_empty()
        && lines.iter().all(|line| {
            line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                && line.vertical_pos >= 0
                && line.line_height > 0
                && line.text_height > 0
                && line.text_height <= line.line_height
                && line.baseline_distance >= 0
                && line.baseline_distance <= line.line_height
                && line.line_spacing >= 0
                && line.segment_width > 0
        }))
    .then_some(lines)
}

fn stored_empty_flow_line(para: &Paragraph) -> Option<&crate::model::paragraph::LineSeg> {
    let [line] = stored_empty_flow_lines(para)? else {
        return None;
    };
    Some(line)
}

/// 비자리차지 부동 개체나 표지는 호스트의 저장 글줄을 지우지 않는다.
/// 다음 독립 저장 줄이 줄 상자와 후행 간격을 정확히 닫아야 한다.
/// 개체 높이나 쪽 제한 속성은 호스트 줄의 소유 근거가 아니다.
pub(crate) fn stored_overlay_host_flow_line<'a>(
    para: &'a Paragraph,
    successor: Option<&Paragraph>,
) -> Option<&'a crate::model::paragraph::LineSeg> {
    if para.controls.is_empty() || !crate::renderer::empty_host_controls_are_flow_neutral(para) {
        return None;
    }
    let line = stored_empty_flow_line(para)?;
    let successor = successor?;
    if successor.column_type != crate::model::paragraph::ColumnBreakType::None {
        return None;
    }
    let next = stored_empty_flow_line(successor)?;
    let end = line
        .vertical_pos
        .checked_add(line.line_height)?
        .checked_add(line.line_spacing)?;
    (end == next.vertical_pos).then_some(line)
}

/// Empty source lines after a floating table remain real flow when the original
/// source ladder is continuous. A guide without this independent closure keeps
/// the existing non-flow treatment; edited and synthetic inputs cannot certify it.
pub(crate) fn stored_overlay_guide_owns_flow(paragraphs: &[Paragraph], index: usize) -> bool {
    let Some(current) = paragraphs.get(index) else {
        return false;
    };
    if !current.controls.is_empty()
        || current.column_type != crate::model::paragraph::ColumnBreakType::None
        || stored_empty_flow_line(current).is_none()
    {
        return false;
    }
    let Some(owner) = (0..index).rev().find(|&previous| {
        !paragraphs[previous].controls.is_empty()
            || para_has_non_whitespace_text(&paragraphs[previous])
    }) else {
        return false;
    };
    if stored_overlay_host_flow_line(&paragraphs[owner], paragraphs.get(owner + 1)).is_none() {
        return false;
    }
    for cursor in owner + 1..=index {
        let previous = stored_empty_flow_line(&paragraphs[cursor - 1]);
        let next = stored_empty_flow_line(&paragraphs[cursor]);
        let (Some(previous), Some(next)) = (previous, next) else {
            return false;
        };
        if paragraphs[cursor].column_type != crate::model::paragraph::ColumnBreakType::None
            || previous
                .vertical_pos
                .checked_add(previous.line_height)
                .and_then(|end| end.checked_add(previous.line_spacing))
                != Some(next.vertical_pos)
        {
            return false;
        }
    }
    true
}

/// The paragraph origin precedes its leading space. Overlay offsets are signed,
/// and the supplied height already contains both outer margins. Measurement and
/// painting consume this same outer frame, independently of cursor advance.
pub(crate) fn nested_overlay_outer_frame(
    table: &Table,
    paragraph_origin: f64,
    outer_height: f64,
    dpi: f64,
) -> Option<Range<f64>> {
    if !nested_table_is_overlay(table)
        || !matches!(table.common.layout_vert_align(), VertAlign::Top)
        || !paragraph_origin.is_finite()
        || !outer_height.is_finite()
        || outer_height < 0.0
    {
        return None;
    }
    let top = paragraph_origin + hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi);
    Some(top..top + outer_height)
}

/// Original stored cell positions describe the first line, after leading space.
/// Reflow has no stored line origin to subtract from. The first cell paragraph
/// uses the same saved-leading-space result as text measurement and painting.
pub(crate) fn nested_overlay_stored_line_lead(
    para: &Paragraph,
    para_index: usize,
    spacing_before: f64,
    dpi: f64,
) -> f64 {
    if crate::renderer::para_has_no_stored_line_segs(para)
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
    {
        return 0.0;
    }
    if para_index == 0 {
        crate::renderer::cell_first_para_stored_lead(para, spacing_before, dpi)
    } else {
        spacing_before
    }
}

/// [#8686] 저장 호스트 줄이 인증한 자리차지 표의 배제 띠 끝(문단 원점 기준 좌표계).
/// 배치가 흐름을 전진시키지 않는 같은 프레임이므로, 측정은 뒤 문단이 오프셋 위
/// 공간에 들어가도 칸 내용이 이 띠 끝까지 닿는다고 센다.
///
/// 띠 위 오프셋 공간에 들어가지 않는 첫 뒤 문단부터는 배치가 띠 끝 아래로 보내므로,
/// 그 문단부터 같은 저장 프레임 끝(vpos 되감김 전)까지의 저장 줄 높이를 띠 끝 뒤에 더한다.
#[allow(clippy::too_many_arguments)]
pub(crate) fn stored_host_exclusion_bottom(
    para: &Paragraph,
    following: &[Paragraph],
    table: &Table,
    control_index: usize,
    paragraph_origin: f64,
    host_line_top: f64,
    body_height: f64,
    dpi: f64,
) -> Option<f64> {
    let frame = stored_host_exclusion_frame(
        para,
        table,
        control_index,
        paragraph_origin,
        body_height,
        dpi,
    )?;
    let host_top = para.line_segs.first()?.vertical_pos;
    let band_start = frame.table_top - hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
    let mut previous = para.line_segs.last()?.vertical_pos;
    let mut tail: Option<(i32, i32)> = None;
    for next in following {
        let Some(first) = next.line_segs.first() else {
            break;
        };
        if first.vertical_pos < previous {
            break;
        }
        previous = first.vertical_pos;
        let end = next
            .line_segs
            .iter()
            .map(|line| line.vertical_pos.saturating_add(line.line_height))
            .max()
            .unwrap_or(first.vertical_pos);
        if let Some((_, tail_end)) = tail.as_mut() {
            *tail_end = (*tail_end).max(end);
            continue;
        }
        let top = host_line_top + hwpunit_to_px(first.vertical_pos - host_top, dpi);
        if top + hwpunit_to_px(first.line_height, dpi) <= band_start {
            // 띠 위 오프셋 공간에 든다.
            continue;
        }
        if top > frame.occupied_bottom + 1.0 {
            // 띠 끝보다 아래에 저장된 문단은 띠에 밀린 것이 아니라 제 저장 위치에 있다.
            // 그 위치는 문단 자신의 측정이 센다.
            break;
        }
        tail = Some((first.vertical_pos, end));
    }
    Some(
        frame.occupied_bottom
            + tail.map_or(0.0, |(start, end)| {
                hwpunit_to_px(end.saturating_sub(start), dpi)
            }),
    )
}

fn stored_host_exclusion_frame(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
    paragraph_origin: f64,
    body_height: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    if para.cell_format_vpos_dirty
        || para
            .controls
            .iter()
            .filter(|control| matches!(control, Control::Table(_)))
            .count()
            != 1
    {
        return None;
    }
    ParagraphFloatPlacement::from_stored_host(
        para,
        table,
        control_index,
        paragraph_origin,
        body_height,
        dpi,
    )
    .or_else(|| {
        ParagraphFloatPlacement::from_stored_head_host(
            para,
            table,
            control_index,
            paragraph_origin,
            body_height,
            dpi,
        )
    })
    .filter(|frame| frame.flow == ParagraphFloatFlow::Exclusion)
}

/// [#8686] 흐름을 전진시키지 않은 자리차지 표의 바깥 상자 띠에는 글줄이 들어갈 수 없다.
/// 문단 첫 줄(`origin + spacing_before`부터 `line_height`)이 띠와 겹치면 문단 원점을
/// 띠 끝으로 옮긴다. 띠 위 오프셋 공간에 들어가는 줄은 그 자리에 둔다.
pub(crate) fn clear_topbottom_bands(
    bands: &[Range<f64>],
    origin: f64,
    spacing_before: f64,
    line_height: f64,
) -> f64 {
    let mut origin = origin;
    let mut sorted: Vec<&Range<f64>> = bands
        .iter()
        .filter(|band| band.start.is_finite() && band.end.is_finite() && band.start < band.end)
        .collect();
    sorted.sort_by(|a, b| a.start.total_cmp(&b.start));
    for band in sorted {
        let top = origin + spacing_before;
        if top < band.end && top + line_height.max(0.0) > band.start {
            origin = band.end;
        }
    }
    origin
}

/// 흐름 표는 나란함/적층을 따르지만 배경의 시각 높이는 같은 앵커에서 최댓값으로 합친다.
/// 측정과 셀 정렬이 같은 결과를 소비하며 배경을 뒤에 놓인 새 흐름으로 더하지 않는다.
pub(crate) fn nested_group_occupied_height(
    para: &Paragraph,
    group: &NestedTableGroup,
    heights: &[f64],
    stored_line_lead: f64,
    dpi: f64,
) -> f64 {
    let mut flow_height = 0.0_f64;
    let mut overlay_height = 0.0_f64;
    for &ci in &group.controls {
        let Control::Table(table) = &para.controls[ci] else {
            continue;
        };
        if nested_table_is_overlay(table) {
            let bottom = nested_overlay_outer_frame(table, -stored_line_lead, heights[ci], dpi)
                .map_or(heights[ci], |frame| frame.end);
            overlay_height = overlay_height.max(bottom);
        } else if group.side_by_side {
            flow_height = flow_height.max(heights[ci]);
        } else {
            flow_height += heights[ci];
        }
    }
    flow_height.max(overlay_height)
}

/// [#4533] 절대배치 캡이 증거로 쓰는 호스트 위 저장 갭의 시작점이다.
/// 앞 문단의 흐름 중첩 표가 그 갭을 채웠으면 갭은 이 표가 예약한 공간이 아니다.
/// 저장 줄 끝만 보면 앞 표가 차지한 띠를 이 표의 절대배치 증거로 오인한다.
pub(crate) fn nested_host_gap_start(
    paragraphs: &[Paragraph],
    pidx: usize,
    para_top: f64,
    prior_nested_end: f64,
    dpi: f64,
) -> f64 {
    let line_end = paragraphs
        .iter()
        .take(pidx)
        .flat_map(|prev| prev.line_segs.iter())
        .map(|s| crate::renderer::hwpunit_to_px(s.vertical_pos.saturating_add(s.line_height), dpi))
        .filter(|&e| e <= para_top + 0.5)
        .fold(f64::NEG_INFINITY, f64::max);
    if prior_nested_end > 0.0 {
        line_end.max(prior_nested_end.min(para_top))
    } else {
        line_end
    }
}

pub(crate) fn nested_table_groups(para: &Paragraph, _hwpx_stored: bool) -> Vec<NestedTableGroup> {
    match nested_table_groups_with_storage(para, _hwpx_stored, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn nested_table_groups_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    _hwpx_stored: bool,
    storage: &S,
) -> Result<Vec<NestedTableGroup>, S::Error> {
    let lines = para_nested_table_line_indices_with_storage(para, storage)?;
    let mut groups: Vec<NestedTableGroup> = Vec::new();
    for (ci, ctrl) in para.controls.iter().enumerate() {
        if !matches!(ctrl, Control::Table(_)) {
            continue;
        }
        let line = lines.as_ref().and_then(|v| v[ci]);
        if let Some(group) = groups.iter_mut().find(|g| g.line == line) {
            storage.push(&mut group.controls, ci)?;
        } else {
            storage.push(
                &mut groups,
                NestedTableGroup {
                    line,
                    controls: storage.collect([ci])?,
                    side_by_side: false,
                },
            )?;
        }
    }
    for group in &mut groups {
        let tables: Vec<&Table> =
            storage.collect(
                group
                    .controls
                    .iter()
                    .filter_map(|&ci| match &para.controls[ci] {
                        Control::Table(t) if !nested_table_is_overlay(t) => Some(t.as_ref()),
                        _ => None,
                    }),
            )?;
        group.side_by_side = if group.line.is_some() {
            line_nested_table_group_is_side_by_side_with_storage(&tables, storage)?
        } else {
            para_float_group_is_side_by_side_with_storage(para, storage)?
        };
    }
    Ok(groups)
}

/// [#6787] 한 **줄**에 놓인 중첩 표들이 나란히 놓이는 무리인가 — 즉 그 줄이 예약해야 할
/// 높이가 합이 아니라 **최댓값**인가.
///
/// 나란히 놓이는 길은 둘이다.
///
/// - **글줄 안 순서**(`#7008`) — 글자처럼 취급되는 표는 글줄 흐름에 참여하므로, 같은
///   줄에 있다는 것 자체가 나란함이다. 오프셋을 쓰지 않는다.
/// - **가로 오프셋**(`#6787`) — 문단-기준(`VertRelTo::Para`) 자리차지(`TopAndBottom`)
///   비-TAC 표들이 각자 `horzOffset` 을 갖고 **가로로 겹치지 않으면** 한/글은 같은 y 에
///   놓는다(`#6494` 의 칸 안 짝). 하나라도 조건을 벗어나면 세로 적층으로 본다.
///
/// ⭐ **측정(`height_measurer`)과 배치(`table_layout`)가 이 하나의 판정을 함께 쓴다** —
/// 두 축이 문자 그대로 같은 함수를 부르므로 발동 조건이 갈리는 일이 구조적으로 없다.
/// (그 비대칭이 `#6787` 의 실제 결함이었다.)
pub(crate) fn line_nested_table_group_is_side_by_side(tables: &[&Table]) -> bool {
    match line_nested_table_group_is_side_by_side_with_storage(tables, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn line_nested_table_group_is_side_by_side_with_storage<S: crate::storage::Storage>(
    tables: &[&Table],
    storage: &S,
) -> Result<bool, S::Error> {
    if tables.len() < 2 {
        return Ok(false);
    }
    // 글자처럼 취급되는 표들은 같은 줄에 있다는 사실만으로 나란하다.
    if tables.iter().all(|table| table.common.treat_as_char) {
        return Ok(true);
    }
    let mut spans: Vec<(i32, i32)> = Vec::new();
    for table in tables {
        if !para_float_group_member_is_eligible(table) {
            return Ok(false);
        }
        let start = signed_hwpunit(table.common.horizontal_offset);
        let width = table.common.width.min(i32::MAX as u32) as i32;
        storage.push(&mut spans, (start, start.saturating_add(width)))?;
    }
    spans.sort_unstable();
    Ok(
        // 가로 구간이 하나라도 겹치면 나란히 놓을 수 없다.
        spans.windows(2).all(|w| w[0].1 <= w[1].0 + 1),
    )
}

/// 저장 사다리가 없어 줄 소속을 모르는 문단의 폴백 — 문단 전체를 한 무리로 본다.
pub(crate) fn para_float_group_is_side_by_side(para: &Paragraph) -> bool {
    match para_float_group_is_side_by_side_with_storage(para, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn para_float_group_is_side_by_side_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    storage: &S,
) -> Result<bool, S::Error> {
    let tables: Vec<&Table> =
        storage.collect(para.controls.iter().filter_map(|ctrl| match ctrl {
            Control::Table(table) => Some(table.as_ref()),
            _ => None,
        }))?;
    Ok(tables.iter().all(|t| !t.common.treat_as_char)
        && line_nested_table_group_is_side_by_side_with_storage(&tables, storage)?)
}

/// 나란히 무리의 자격 — 무리 판정과 레인 배치가 **같은 술어**를 쓴다.
pub(crate) fn para_float_group_member_is_eligible(table: &Table) -> bool {
    !table.common.treat_as_char
        && matches!(table.common.text_wrap, TextWrap::TopAndBottom)
        && matches!(table.common.vert_rel_to, VertRelTo::Para)
        && matches!(table.common.horz_rel_to, HorzRelTo::Para)
        && signed_hwpunit(table.common.horizontal_offset) >= 0
}

/// Resolve the deliberately small Picture/Square side-wrap subset used by a
/// caller-owned `LayoutFrame`.
///
/// The caller owns both the paragraph-relative anchor and the exclusion's
/// lifetime. This function intentionally has no fallback policy: only an
/// uncaptained, non-TAC Picture with `Square` and the two recovered side-wrap
/// flows has a physical-row representation. Every other object shape remains
/// with its existing owner.
/// [#6175] 용지/쪽 기준 어울림 개체의 흐름 폭과 세로 band(HWPUNIT, 바깥 여백 포함).
///
/// `stored_rows_require_external_geometry` 가 저장 행의 결손 폭과 같은 **세로 band**의
/// 이 값을 함께 대조해, 균일하게 좁은 저장 행의 좁음이 문단 자신의 테두리 inset에서
/// 온 것인지 외부 개체에서 온 것인지 가른다. 셀에서는 #5818 이 같은 혼동을 같은 셀의
/// Square float 실재로 갈랐고, 이것은 그 계약의 본문 판이다.
///
/// 문단 기준 개체는 `resolve_picture_exclusion`의 caller-owned frame이 직접 소유한다.
/// 여기서는 그 frame이 지원하지 않는 용지/쪽 기준 개체만 수집한다.
pub(crate) fn paper_or_page_float_carve_evidence(
    paragraphs: &[crate::model::paragraph::Paragraph],
) -> Vec<FloatCarveEvidence> {
    match paper_or_page_float_carve_evidence_with_storage(paragraphs, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn paper_or_page_float_carve_evidence_with_storage<S: crate::storage::Storage>(
    paragraphs: &[crate::model::paragraph::Paragraph],
    storage: &S,
) -> Result<Vec<FloatCarveEvidence>, S::Error> {
    use crate::model::control::Control;
    let mut evidence = Vec::new();
    for para in paragraphs {
        for control in &para.controls {
            let common = match control {
                Control::Picture(picture) => &picture.common,
                Control::Shape(shape) => shape.common(),
                Control::Table(table) => &table.common,
                _ => continue,
            };
            if common.treat_as_char
                || !matches!(
                    common.text_wrap,
                    TextWrap::Square | TextWrap::Tight | TextWrap::Through
                )
            {
                continue;
            }
            if !matches!(common.vert_rel_to, VertRelTo::Paper | VertRelTo::Page)
                || !matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
            {
                continue;
            }
            let width = (common.width as i32)
                .saturating_add(i32::from(common.margin.left))
                .saturating_add(i32::from(common.margin.right));
            let height = (common.height as i32)
                .saturating_add(i32::from(common.margin.top))
                .saturating_add(i32::from(common.margin.bottom));
            let top = signed_hwpunit(common.vertical_offset);
            let vertical = top..top.saturating_add(height);
            let candidate = FloatCarveEvidence { width, vertical };
            if width > 0 && height > 0 && !evidence.contains(&candidate) {
                storage.push(&mut evidence, candidate)?;
            }
        }
    }
    Ok(evidence)
}

/// [#6202] 용지 기준(`Paper`/`Page`) 어울림 개체를 재는 데 필요한 쪽 원점.
///
/// `Column`/`Para` 기준은 문단 밴드 안에서 끝나지만, 용지 기준은 본문 상자가 용지 안
/// 어디에 있는지를 알아야 한다. 그 값 **두 개**면 공식은 같다 — 기준점만 바뀐다.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct PaperOrigin {
    /// 본문 상자의 용지 기준 왼쪽 (HWPUNIT).
    pub(crate) body_left: i32,
    /// 본문 상자의 용지 기준 위쪽 (HWPUNIT).
    pub(crate) body_top: i32,
    /// 이 밴드가 시작하는 문단의 **본문 절대** 세로 위치 (HWPUNIT).
    ///
    /// `Para` 기준은 `paragraph_top`(밴드-로컬)에 오프셋을 더하면 되지만, 용지 기준은
    /// 절대 좌표로 나오므로 밴드-로컬로 옮겨야 한다. 두 좌표계를 섞으면 밴드 끝이
    /// 어긋나 배제 루프가 밴드 밖 문단까지 훑는다(#6202 실측: pi=8 까지 가서 bail).
    pub(crate) band_abs_top: i32,
}

pub(crate) fn resolve_picture_exclusion(
    picture: &Picture,
    column_horizontal: Range<i32>,
    paragraph_horizontal: Range<i32>,
    paragraph_top: i32,
    paper: PaperOrigin,
) -> Option<FrameExclusion> {
    // [hwpx-cowork] 어울림 그림의 위치 오프셋도 도형처럼 바깥 여백 상자의 원점이다 — 잉크는 위·(왼쪽 정렬이면)
    // 왼쪽 여백만큼 안쪽, 띠는 오프셋부터 위 여백+높이+아래 여백. 한/글 2022 쪽 그림·재저장 줄(조판 회귀
    // regression-20261104 W pic SQUARE top margin 283): 본문 그림 상자 (117,190) = 앵커 (113.4,185.1)+3.8,
    // 빈 host 뒤 문단 = 앵커 + 283+20000+283(24526), 칸도 뒤 문단 vpos 20566. 종전 밴드는 오프셋을 잉크
    // 원점으로 보아 위 여백만큼 위로 올라간 띠(−283..20283)를 냈다. 어울림이 아닌 그림은 종전대로 밴드 없음.
    if picture.common.text_wrap != TextWrap::Square {
        return None;
    }
    resolve_float_exclusion(
        &picture.common,
        picture_flow_frame_size_hu(picture),
        true,
        column_horizontal,
        paragraph_horizontal,
        paragraph_top,
        paper,
    )
}

/// [#8399] 어울림 비-TAC 도형의 배제 밴드. 오프셋이 바깥 여백 상자의 원점이다
/// ([`shape_wraps_beside_text`]) — 밴드는 그 상자 전체, 잉크는 여백만큼 안쪽이다.
pub(crate) fn resolve_shape_exclusion(
    common: &CommonObjAttr,
    column_horizontal: Range<i32>,
    paragraph_horizontal: Range<i32>,
    paragraph_top: i32,
    paper: PaperOrigin,
) -> Option<FrameExclusion> {
    if !shape_wraps_beside_text(common) {
        return None;
    }
    resolve_float_exclusion(
        common,
        (
            i32::try_from(common.width).ok()?,
            i32::try_from(common.height).ok()?,
        ),
        true,
        column_horizontal,
        paragraph_horizontal,
        paragraph_top,
        paper,
    )
}

/// `size` 는 개체 잉크 크기(HWPUNIT). `offset_is_outer_origin` 이면 위치 오프셋이 바깥 여백
/// 상자를 가리키므로 잉크를 왼쪽·위 여백만큼 안쪽으로 옮긴 뒤 같은 공식으로 밴드를 잰다.
fn resolve_float_exclusion(
    common: &CommonObjAttr,
    (width, height): (i32, i32),
    offset_is_outer_origin: bool,
    column_horizontal: Range<i32>,
    paragraph_horizontal: Range<i32>,
    paragraph_top: i32,
    paper: PaperOrigin,
) -> Option<FrameExclusion> {
    // [#6202] 용지 기준 개체도 잰다. 코퍼스 1,997건 표본에서 Square float 개체를
    // 막는 관문은 사실상 `horz_rel`/`vert_rel` 의 `Paper|Page` 뿐이었다(각 57건).
    //
    // 156483689 실측 — 계산이 저장 사다리를 **1 HU 오차로 재현**한다:
    //
    // ```text
    //   그림  w=12482 h=9366  vert=Paper(36844) horz=Paper(42333)
    //   본문  왼쪽 5670 HU · 폭 48188 HU
    //   가로  깎인 줄 오른끝 5670+36664 = 42334   vs  그림 왼쪽 42333   (1 HU)
    //   세로  밴드 36844−5670 .. +9366 = 31174..40540
    //         pi=5 29631..32031 깎임 · pi=6 34431 깎임 · pi=7 에서 40540 지나 전폭 복귀
    // ```
    let paper_relative_horz = matches!(common.horz_rel_to, HorzRelTo::Paper | HorzRelTo::Page);
    let paper_relative_vert = matches!(common.vert_rel_to, VertRelTo::Paper | VertRelTo::Page);
    if common.treat_as_char
        // [#6202] 캡션이 붙은 개체도 잰다 — 156483689 실측에서 밴드 높이는 캡션을 뺀
        // 그림 높이(9366 HU) 그대로이고, 저장 사다리의 깎임 끝(40540 HU)과 일치한다.
        || (common.text_wrap != TextWrap::Square && !offset_is_outer_origin)
        || !matches!(
            common.horz_rel_to,
            HorzRelTo::Column | HorzRelTo::Para | HorzRelTo::Paper | HorzRelTo::Page
        )
        || !matches!(
            common.vert_rel_to,
            VertRelTo::Para | VertRelTo::Paper | VertRelTo::Page
        )
        || !matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
    {
        return None;
    }
    let policy = match common.text_flow {
        TextFlow::BothSides => FrameExclusionPolicy::BothSides,
        TextFlow::LargestOnly => FrameExclusionPolicy::LargestSide,
        TextFlow::LeftOnly | TextFlow::RightOnly => return None,
    };

    if column_horizontal.is_empty() || paragraph_horizontal.is_empty() || width <= 0 || height <= 0
    {
        return None;
    }

    let horizontal_offset = signed_hwpunit(common.horizontal_offset);
    let column_end = column_horizontal.end;
    let reference = match common.horz_rel_to {
        HorzRelTo::Column => column_horizontal,
        HorzRelTo::Para => paragraph_horizontal,
        // 용지 기준은 본문 왼쪽을 빼 컬럼 좌표로 옮긴다 — 이후 공식은 동일하다.
        HorzRelTo::Paper | HorzRelTo::Page => {
            (-paper.body_left)..(column_end.saturating_sub(paper.body_left))
        }
    };
    let reference_width = reference.end.saturating_sub(reference.start);
    let visible_left = match effective_horz_align(common.horz_align) {
        HorzAlign::Left | HorzAlign::Inside => reference.start.saturating_add(horizontal_offset),
        HorzAlign::Center => reference
            .start
            .saturating_add(
                reference_width
                    .saturating_sub(width)
                    .max(0)
                    .saturating_div(2),
            )
            .saturating_add(horizontal_offset),
        HorzAlign::Right | HorzAlign::Outside => reference
            .end
            .saturating_sub(width)
            .saturating_sub(horizontal_offset),
    };
    let visible_top = if paper_relative_vert {
        // 용지 기준 세로 = (용지 오프셋 − 본문 위쪽) − 밴드 시작 문단의 절대 위치.
        signed_hwpunit(common.vertical_offset)
            .saturating_sub(paper.body_top)
            .saturating_sub(paper.band_abs_top)
    } else {
        paragraph_top.saturating_add(signed_hwpunit(common.vertical_offset))
    };
    let _ = paper_relative_horz;
    let (visible_left, visible_top) = if offset_is_outer_origin {
        (
            // 도형 렌더(#5808)와 같이 왼쪽 정렬만 여백만큼 안쪽으로 옮긴다.
            if matches!(common.horz_align, HorzAlign::Left | HorzAlign::Inside) {
                visible_left.saturating_add(i32::from(common.margin.left))
            } else {
                visible_left
            },
            visible_top.saturating_add(beside_shape_top_margin_hu(common)),
        )
    } else {
        (visible_left, visible_top)
    };
    let horizontal = visible_left.saturating_sub(i32::from(common.margin.left))
        ..visible_left
            .saturating_add(width)
            .saturating_add(i32::from(common.margin.right));
    let vertical = visible_top.saturating_sub(i32::from(common.margin.top))
        ..visible_top
            .saturating_add(height)
            .saturating_add(i32::from(common.margin.bottom));

    (!horizontal.is_empty() && !vertical.is_empty()).then_some(FrameExclusion {
        horizontal,
        vertical,
        policy,
    })
}

/// A non-TAC `TopAndBottom` object positioned from its host paragraph.
/// [#7687] 글자 없는(빈·공백뿐인) host 문단에 문단 기준 자리차지(TopAndBottom) 표가 둘 이상
/// 매달리고 그중 양수 세로 오프셋 표가 있는 **다중 자리차지 host** 인가.
///
/// 한/글 2020 규칙(정본 실측 — `samples/한글문서파일형식_5.0_revision1.3.hwp` 구역 3 pi=130 의
/// 저장 사다리 10810/12910/28197 과 합성 H1~H6 Print PDF): 오프셋 0 표는 흐름을 자기 띠 끝까지
/// 전진시키고 host 줄 상자는 그 띠 **아래**에 놓인다. 양수 오프셋 표는 흐름을 전진시키지 않는
/// 배제 띠일 뿐이다. 뒤 문단은 평범한 줄로 표 사이 틈을 채우다가 줄 상자가 띠에 걸리면 그 줄만
/// 띠 아래로 간다(앞 간격은 띠 안에서 흡수). 곧 글이 있는 host 의 공동 앵커 모델과 같은 규칙이라
/// 조판·배치 모두 그 경로로 보낸다.
///
/// 범위는 정본이 있는 형상 — 자리차지 표가 **정확히 둘**이고 첫 표(컨트롤 순서)가 오프셋 0,
/// 둘째 표가 양수 오프셋 — 으로 한정한다. 첫 표부터 양수 오프셋이거나(정책연구 pi=515 95HU,
/// `issue1639_empty_host_positive_only_float` 200/50/800HU) 표가 셋 이상인 빈 host 는 한/글이
/// 표끼리 어떻게 쌓는지 독립 근거가 없어 종전 lane 적층 경로를 유지한다(samples A/B 에서
/// 넓은 술어가 그 문서들의 표를 겹쳤다).
pub(crate) fn is_textless_coanchored_float_host(para: &Paragraph) -> bool {
    if para_has_non_whitespace_text(para) {
        return false;
    }
    let mut offsets = para.controls.iter().filter_map(|control| match control {
        Control::Table(table) if is_para_topbottom_float(&table.common) => {
            Some(signed_hwpunit(table.common.vertical_offset))
        }
        _ => None,
    });
    let first = offsets.next();
    let second = offsets.next();
    let third = offsets.next();
    matches!((first, second, third), (Some(0), Some(offset), None) if offset > 0)
}

/// [hwpx-cowork] 2026-11-24 문단 기준 자리차지 개체의 host 를 '글 있는 host'(host 줄이 개체 띠를 피해 그 위나 아래에
/// 놓이고, 개체는 문단 위 + 세로 오프셋 + 바깥 위 여백에 선다)로 다루는가.
///
/// 한/글 2022에서 저장 줄 없는 HWPX의 빈칸은 표 앞·뒤 어느 쪽에 있어도 한 줄을 차지했다.
/// 글줄 높이가 표 위 여백에 들어가면 본문은 그 틈에서 이어지고, 겹치는 줄부터 표 아래로 간다.
/// 개행 등 다른 공백 제어문자는 첫 줄이 개체와 겹칠 때의 기존 배치 규칙을 따른다.
/// 저장 줄이 있는 호스트의 위치는 저장 좌표가 결정한다(#5871·#7687).
pub(crate) fn para_float_host_has_text(para: &Paragraph) -> bool {
    if para_has_non_whitespace_text(para) {
        return true;
    }
    if !crate::renderer::para_has_no_stored_line_segs(para)
        || !para.text.chars().any(char::is_whitespace)
    {
        return false;
    }
    let Some(first_offset) = para.controls.iter().find_map(|control| match control {
        Control::Table(table) if is_para_topbottom_float(&table.common) => {
            Some(signed_hwpunit(table.common.vertical_offset))
        }
        _ => None,
    }) else {
        return false;
    };
    // [hwpx-cowork] 공백만 있는 글줄도 실제 줄이다. 표 위에 들어가는 줄은
    // from_computed_whitespace_host의 원점으로 한 번만 내고 뒤 글줄은 같은 배제 띠를 쓴다.
    para.line_segs.first().is_some_and(|line| {
        line.line_height > 0
            && (first_offset < line.line_height || para.text.chars().all(|c| matches!(c, ' ' | '\t')))
    })
}

/// 문단 기준 자리차지 표 가운데 **마지막**(컨트롤 순서) 표인가 — host 줄 상자는 그 표 뒤에서 한 번
/// 계상한다.
pub(crate) fn is_last_para_topbottom_float(para: &Paragraph, control_index: usize) -> bool {
    para.controls
        .iter()
        .enumerate()
        .rfind(|(_, control)| {
            matches!(control, Control::Table(table) if is_para_topbottom_float(&table.common))
        })
        .is_some_and(|(index, _)| index == control_index)
}

pub(crate) fn is_para_topbottom_float(common: &CommonObjAttr) -> bool {
    !common.treat_as_char
        && matches!(common.text_wrap, TextWrap::TopAndBottom)
        && matches!(common.vert_rel_to, VertRelTo::Para)
}

/// [hwpx-cowork] 2026-12-21 E-next(E-4 연쇄 갈래 1): HWPX 의 빈 앵커 문단 기준 자리차지 표 뒤에 또 빈 앵커 문단 기준 자리차지 표가
/// 이어지는 꼴(빈 앵커 스택). 한/글 2022 12.0.0.3146 은 이 스택의 앞 host 표도 홀로 선 빈 앵커와 같게 놓는다 — 표 위 = 문단 위(앞 간격
/// 전) + 바깥 위 여백 + 세로 오프셋, 띠 끝 = 표 바깥 상자 아래끝(그 사이에 host 줄 간격을 두지 않음). 실측: 합성 시험지 e3chain
/// (E3-tables/probe-sets/e3chain.mjs — 빈 host 둘, 앞 간격 0·700, 오프셋 0/1543/1000, 바깥 여백 141·0), 저장 줄 없는 원본과 한/글 재저장본
/// 모두: 앞 간격 700·오프셋 0 첫 host 표 위 8383 = 문단 위 8242 + 141(엔진 종전 + 700), 다음 host 줄 12524 = 그 표 바깥 아래끝(종전 + 700),
/// 오프셋 1543 첫 host 표 위 10655 = 밀린 줄 9671 − 700 + 141 + 1543. 앞 간격·줄 간격을 보존하는 #1133·#1863·#1880 스택 규칙은 HWP5
/// 계보(원본 HWP5·HWP5 에서 온 HWPX)의 실측이라 그대로 둔다. 뒤가 빈 글자처럼 표 앵커인 꼴은 재지 않아 넣지 않는다.
/// 조판(`host_spacing.rs` 앞 간격·host 줄 간격)과 그리기(빈 앵커 줄 표지 자리)가 이 한 술어를 함께 쓴다.
pub(crate) fn hwpx_empty_para_float_anchor_stack(
    profile: crate::model::provenance::LayoutCompatibilityProfile,
    para: &Paragraph,
    table: &Table,
    next_para: Option<&Paragraph>,
) -> bool {
    let empty_text = |p: &Paragraph| !p.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}');
    profile.hwpx_stored_layout()
        && !profile.hwp5_stored_pagination_layout()
        && para.text.is_empty()
        && is_para_topbottom_float(&table.common)
        && next_para.is_some_and(|next| {
            empty_text(next)
                && next.controls.iter().any(|control| {
                    matches!(control, Control::Table(t) if is_para_topbottom_float(&t.common))
                })
        })
}

/// [hwpx-cowork] 2026-11-26 R8T: 옆에 줄 조각을 둘 자리가 없는 문단 기준 어울림 표 — 한/글 2022 는
/// 개체를 뺀 조각이 하나도 최소 폭(1440HU) 이상이 아니면 줄을 가장 가까운 개체 아래끝으로 옮긴다(실측
/// 옆 폭 1440 → 옆, 1439 → 아래). 그러면 앵커 줄은 자리차지 표처럼 표 아래에 놓이고, 표가 쪽을 넘기면 끝 조각 뒤에 온다
/// (한/글 2022 회귀 regression-20261104 W 본문·다단 tbl SQUARE straddle 글·공백·위간격 host: 앵커 줄 = 끝 조각 끝 17799,
/// 다음 문단 19779 — 자리차지 같은 축과 같은 값). 줄의 가로 범위는 이 문단 첫 줄(저장 줄 또는 합성 줄)의 조각이다.
/// [hwpx-cowork] 2026-11-27 R8T6: 문단을 따르는 문단 기준 어울림 표(쪽을 넘겨 나뉠 수 있는 꼴) — 옆 줄 조각 유무와 무관하게
/// 나뉜 조각마다 같은 차지 상자(바깥 위·아래 여백 포함)에 놓인다. 한/글 2022 회귀 20261103 B 본문·다단
/// tbl margin(283) SQUARE straddle text·textPrev·space(표 폭 357·515 — 옆 조각 남음): 이어진 조각 위끝 136(엔진 132.3), 첫 조각
/// 위끝 849(845.1).
pub(crate) fn square_para_float_frame(_para: &Paragraph, table: &Table) -> bool {
    let common = &table.common;
    !common.treat_as_char
        && table.layout_text_wrap() == TextWrap::Square
        && common.vert_rel_to == VertRelTo::Para
        && common.flow_with_text
        && matches!(common.horz_rel_to, HorzRelTo::Column | HorzRelTo::Para)
}

/// [hwpx-cowork] 2026-12-08 rel-square r11: 옆 줄 조각(1440HU 이상)이 남지 않는 쪽·종이 기준 어울림 나뉘는 표(가로 단 기준) — host 줄을
/// 줄마다 판정해 앞 몫만 제자리에 두고 나머지를 이어진 조각 뒤로 보내는 꼴(`prepare.rs` 의 공통 대기열 꼬리). 쪽 나눔과 그리기
/// (`layout.rs` 의 어울림 host 글 항목 그리기)가 이 판정 하나를 쓴다. 문단 기준(R8T `square_float_leaves_no_line_slice`)과는 따로다.
/// 한/글 2022 실측 fl_rel c-page-split-full-w42000(폭 42000 + 여백 566 > 단 42520 − 1440).
pub(crate) fn page_square_split_leaves_no_line_slice(table: &Table, column_width_hu: i64) -> bool {
    const MIN_SLICE_HU: i64 = 1440;
    let common = &table.common;
    if common.treat_as_char
        || table.layout_text_wrap() != TextWrap::Square
        || !matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
        || !matches!(common.horz_rel_to, HorzRelTo::Column)
        || table.layout_page_break() == TablePageBreak::None
        || column_width_hu <= 0
    {
        return false;
    }
    let (left, right, _) =
        crate::renderer::height_measurer::HeightMeasurer::object_horizontal_band(common, column_width_hu, 0.0);
    let left = left - i64::from(table.outer_margin_left) + i64::from(common.margin.left as i32);
    let right = right + i64::from(table.outer_margin_right) - i64::from(common.margin.right as i32);
    let (left_gap, right_gap) = (left.max(0), (column_width_hu - right).max(0));
    let has_slice = match common.text_flow {
        TextFlow::LeftOnly => left_gap >= MIN_SLICE_HU,
        TextFlow::RightOnly => right_gap >= MIN_SLICE_HU,
        _ => left_gap >= MIN_SLICE_HU || right_gap >= MIN_SLICE_HU,
    };
    !has_slice
}

/// [hwpx-cowork] 2026-12-19 ENG C4(저장 줄): 글 없는 host 의 저장 줄이 하나이고 폭이 0 이면 — 한/글이 그 어울림(Square) 그림 옆에
/// 글 자리가 남지 않았다고 적은 것이다 — 그 그림은 뒤 문단을 막는 띠로 쪽 배치 목록에 든다(저장 줄 없는 길이 이미 하는 일).
/// 한/글 2022 시험지 e5sq_saved: 빈 host 줄 = vpos 0·폭 0, 뒤 문단 = 그림 아래끝(본문 폭·넘는 폭·600 남김·단 기준·LARGEST_ONLY 같음,
/// 바깥 아래 여백 1000 이면 +1000). 폭이 남은 꼴(2000 남김 — 한/글은 그 자리에 글을 흘림)·글 있는 host·세로 오프셋으로 host 줄이 그림
/// 위에 든 꼴(줄 폭 > 0)은 이 판정 밖이다(저장 줄 증언이 다르다).
pub(crate) fn stored_no_room_square_picture_host(para: &Paragraph, ctrl: &Control) -> bool {
    let Control::Picture(picture) = ctrl else {
        return false;
    };
    let common = &picture.common;
    !common.treat_as_char
        && common.flow_with_text
        && common.text_wrap == TextWrap::Square
        && common.vert_rel_to == VertRelTo::Para
        && common.width > 0
        && common.height > 0
        && para.text.trim().is_empty()
        && !para.stored_text_partition_is_dirty()
        && para.controls.len() == 1
        && para.line_segs.len() == 1
        && para.line_segs[0].line_height > 0
        // [hwpx-cowork] 2026-12-22: 세로 오프셋으로 host 줄이 그림 위에 든 꼴(줄 폭 > 0)도 그림이 단 폭을 채우면 뒤 문단을 막는 띠다 — 옆 틈이 최소
        // 줄 조각(1440HU)보다 작은지는 저장 줄의 폭에서 그림 차지 폭을 빼서 본다. 한/글 2022 regression-20261104 W-082a15ef634b 재저장본(전폭
        // 그림, 오프셋 2000): host 줄 1980·뒤 문단 23980 = 그림 아래끝, 종전 3961(그림과 겹침).
        && (para.line_segs[0].segment_width == 0
            || (signed_hwpunit(common.vertical_offset) >= para.line_segs[0].line_height
                && object_fills_line_lane(common, &para.line_segs[0])))
}

/// 개체의 차지 폭(몸 + 바깥 여백)을 빼면 이 저장 줄의 양옆 어디에도 최소 줄 조각(1440HU — 겹침 피하기)이 남지 않는가.
pub(crate) fn object_fills_line_lane(common: &CommonObjAttr, line: &crate::model::paragraph::LineSeg) -> bool {
    const MIN_SLICE_HU: i64 = 1440;
    let start = i64::from(line.column_start);
    let end = start + i64::from(line.segment_width);
    if !matches!(common.horz_rel_to, HorzRelTo::Column | HorzRelTo::Para) {
        return false;
    }
    let (left, right, _) =
        crate::renderer::height_measurer::HeightMeasurer::object_horizontal_band(common, end, 0.0);
    left - start < MIN_SLICE_HU && end - right < MIN_SLICE_HU
}

pub(crate) fn square_float_leaves_no_line_slice(para: &Paragraph, table: &Table) -> bool {
    const MIN_SLICE_HU: i64 = 1440;
    let common = &table.common;
    if common.treat_as_char
        || table.layout_text_wrap() != TextWrap::Square
        || common.vert_rel_to != VertRelTo::Para
        || !common.flow_with_text
        || !matches!(common.horz_rel_to, HorzRelTo::Column | HorzRelTo::Para)
    {
        return false;
    }
    let Some(line) = para.line_segs.first() else {
        return false;
    };
    if line.segment_width <= 0 {
        return false;
    }
    let slice_left = i64::from(line.column_start);
    let slice_right = slice_left + i64::from(line.segment_width);
    let (left, right, _) = crate::renderer::height_measurer::HeightMeasurer::object_horizontal_band(
        common,
        slice_right,
        0.0,
    );
    let left = left - i64::from(table.outer_margin_left) + i64::from(common.margin.left as i32);
    let right = right + i64::from(table.outer_margin_right) - i64::from(common.margin.right as i32);
    if left - slice_left >= MIN_SLICE_HU || slice_right - right >= MIN_SLICE_HU {
        return false;
    }
    // [hwpx-cowork] 2026-11-26 R8T: 줄 조각은 그 줄의 세로 띠와 겹치는 개체만 뺀다— 첫 줄이 개체 위끝
    // (문단 위 + 양수 세로 오프셋) 위에서 끝나면 그 줄은 개체와 겹치지 않아 제자리(표 앞)에 놓인다. 한/글 2022 회귀 W 본문·다단
    // tbl SQUARE straddle offset-positive(오프셋 2000 ≥ 줄 1100): 앵커 줄 53460·54290 = 표 앞, 다음 문단만 끝 조각 뒤(19799)
    // — 자리차지 같은 축(`synthetic_rowbreak_host_text_after_px` 의 오프셋 조건)과 같은 값.
    let offset = signed_hwpunit(common.vertical_offset);
    !(offset > 0 && line.line_height > 0 && line.line_height <= offset)
}

/// [hwpx-cowork] 2026-11-26 R8T2: 이 문단의 첫 저장 줄(`first_vpos`)이 문단 첫머리 행 단위 표의 **끝 조각 뒤** 앵커 줄인가 —
/// 한/글은 나뉜 표의 앵커 줄을 끝 조각 끝 + 아래 바깥 여백에 저장해(다음 단·쪽의 vpos) 앞 문단보다 되감긴다. 그 줄이 표 행
/// 높이 합(+ 바깥 여백)보다 위면 표는 앞 단에서 시작해 나뉜 것이다 — 단·쪽 경계의 증거가 아니다(`prepare.rs` K4 의 같은
/// 등식, 한/글 2022 회귀 regression-20261104 W 다단 tbl 자리차지·어울림 straddle 재저장본: 앵커 줄 17799·18931). 표 전체가 다음
/// 단에서 시작했다면 그 줄은 표 높이 아래다.
pub(crate) fn stored_host_line_follows_split_table(para: &Paragraph, first_vpos: i32) -> bool {
    para.controls.iter().enumerate().any(|(ci, control)| {
        let Control::Table(table) = control else {
            return false;
        };
        !table.common.treat_as_char
            && table.common.vert_rel_to == VertRelTo::Para
            && matches!(table.layout_text_wrap(), TextWrap::TopAndBottom | TextWrap::Square)
            && table.layout_page_break() == TablePageBreak::RowBreak
            && para.control_text_positions().get(ci).copied() == Some(0)
            && (para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}')
                || stored_empty_host_line_position(None, para, table) == Some(StoredEmptyHostLine::AfterTable))
            && i64::from(first_vpos)
                < table.get_raw_row_heights().iter().map(|h| i64::from(*h)).sum::<i64>()
                    + i64::from(table.cell_spacing) * i64::from(table.row_count.saturating_sub(1))
                    + i64::from(table.outer_margin_top)
                    + i64::from(table.outer_margin_bottom)
    })
}

/// [hwpx-cowork] 2026-11-26 R8T: 앵커 줄을 개체 아래(쪽을 넘기면 끝 조각 뒤)로 미는 문단 기준 표 — 자리차지, 또는 옆 줄 조각이
/// 없는 어울림(`square_float_leaves_no_line_slice`).
pub(crate) fn para_table_pushes_host_line(para: &Paragraph, table: &Table) -> bool {
    is_para_topbottom_float(&table.common) || square_float_leaves_no_line_slice(para, table)
}

/// [hwpx-cowork] 2026-11-04 글 없는 host 문단의 **저장된** 앵커 줄이 표의 어디에 놓였나(한/글이 저장한 줄 정보로만 판단).
/// 한/글은 표에 덮인 앵커 줄을 줄 너비(horzsize) 0 으로 저장한다 → 너비 0 이면 표 위에 겹친 줄(`AtTableTop`),
/// 너비가 있으면 표 뒤 줄(`AfterTable`). (앞 문단 끝 vertpos 와 견주는 방법은 표가 쪽을 넘기면 vertpos 가 쪽마다 새로
/// 시작해 틀린다 — 실문서A 74→75쪽 pi276.)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StoredEmptyHostLine {
    AtTableTop,
    AfterTable,
}

/// 조건: 세로 오프셋 0 인 문단 기준 자리차지 표 하나뿐인 글 없는 host, host·앞 문단 모두 한/글이 저장한 줄(구현 편의 비트 없음),
/// host 줄 1개. 한/글 2022 PDF 실측(실문서A REAL-police 구역3):
/// - 표 위에 겹친 줄(pi171·pi217·pi276·pi297·pi301·pi485·pi495 — 너비 0): 표 뒤 다음 문단은 표 아래끝 + 아래 바깥 여백
///   + 다음 줄 기준선에 놓인다(한/글 PDF 표 끝→다음 줄 기준선 간격 11.68·14.18·11.70·15.64·12.36px = 11.33 + 바깥 여백) —
///   host 의 문단 아래 간격은 겹친 줄 뒤에서 이미 쓰였다.
/// - 표 뒤 줄(pi254 — 쪽을 넘긴 표, 앵커 줄 vertpos 17271 = 65쪽 표 끝 + 아래 바깥 여백): 마지막 조각 뒤에 아래 바깥 여백 +
///   앵커 줄(1600+480)이 오고 다음 캡션 문단이 그 뒤(19351)에 온다(엔진은 이 줄을 빼 31.6px 위에 그림).
pub(crate) fn stored_empty_host_line_position(
    _prev: Option<&Paragraph>,
    para: &Paragraph,
    table: &Table,
) -> Option<StoredEmptyHostLine> {
    use crate::model::paragraph::LineSeg;
    if !is_para_topbottom_float(&table.common)
        || table.common.vertical_offset != 0
        || para_has_non_whitespace_text(para)
        || para
            .controls
            .iter()
            .filter(|c| matches!(c, Control::Table(_) | Control::Picture(_) | Control::Shape(_)))
            .count()
            != 1
        || para.line_segs.len() != 1
    {
        return None;
    }
    let seg = para.line_segs.first()?;
    if seg.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0 {
        return None;
    }
    Some(if seg.segment_width == 0 {
        StoredEmptyHostLine::AtTableTop
    } else {
        StoredEmptyHostLine::AfterTable
    })
}

/// [hwpx-cowork] 한/글 2022 실측: 줄 정보가 없는 빈 문단에서 문단 아래 간격은
/// 글줄 하나의 몫이다. 나란한 표·쌓인 표 및 표 위 틈에서도 각 개체의 여백에는 들어가지 않는다.
pub(crate) fn computed_empty_float_line_owns_spacing(para: &Paragraph) -> bool {
    para.text.is_empty()
        && !para.layout_object_projection
        && crate::renderer::para_has_no_stored_line_segs(para)
        && !para.controls.is_empty()
        && para.controls.iter().all(|control| matches!(control, Control::Table(table)
            if is_para_topbottom_float(&table.common)
                && matches!(table.common.layout_vert_align(), VertAlign::Top)
                && !table.common.allow_overlap
                && signed_hwpunit(table.common.vertical_offset) >= 0))
}

/// 저장 앵커 줄이 표 위에 겹치면(`AtTableTop`) 그 문단 뒤 간격은 이미 소비됐다.
/// 표의 아래 바깥 여백은 별도의 물리 프레임이므로 문단 간격을 다시 만들지 않는다.
pub(crate) fn empty_host_skips_spacing_after(prev: Option<&Paragraph>, para: &Paragraph, table: &Table) -> bool {
    // [hwpx-cowork] 한/글 2022: 저장 줄 없는 단일 표가 빈 앵커 줄과 겹칠 때
    // 문단 뒤 간격은 그 줄에서 소비된다. 한 쪽에 든 표와 나뉜 표의 마지막 조각에 공통이다.
    if computed_empty_float_line_owns_spacing(para) {
        return true;
    }
    // An anchor line over the table has already spent its paragraph spacing
    // at that line. Outer bottom padding belongs to the table's physical frame
    // and cannot create a second paragraph-spacing owner after its last part.
    stored_empty_host_line_position(prev, para, table) == Some(StoredEmptyHostLine::AtTableTop)
}

/// [hwpx-cowork] 2026-11-04 쪽을 넘긴 표의 마지막 조각 뒤 저장 앵커 줄 전진(px) = 아래 바깥 여백 + 줄높이 + 줄간격 —
/// `stored_empty_host_line_position` 이 `AfterTable` 일 때(머리 유무 무관). 쪽 나눔·그리기가 같은 값을 쓴다.
pub(crate) fn stored_after_table_host_line_px(
    prev: Option<&Paragraph>,
    para: &Paragraph,
    table: &Table,
    dpi: f64,
) -> Option<f64> {
    if stored_empty_host_line_position(prev, para, table)? != StoredEmptyHostLine::AfterTable {
        return None;
    }
    let seg = para.line_segs.first()?;
    Some(hwpunit_to_px(
        i32::from(table.outer_margin_bottom)
            .saturating_add(seg.line_height)
            .saturating_add(seg.line_spacing),
        dpi,
    ))
}

/// [hwpx-cowork] A saved empty host line after a block table is the end of
/// the table's outer frame, rather than its top. The preceding flow has
/// reserved that frame already; paint must consume its top inset without
/// advancing the following host line a second time.
pub(crate) fn stored_after_table_host_outer_top_hu(
    hwpx_stored_layout: bool,
    para: &Paragraph,
    table: &Table,
) -> Option<i32> {
    if !hwpx_stored_layout
        || para.stored_text_partition_is_dirty()
        || stored_empty_host_line_position(None, para, table)
            != Some(StoredEmptyHostLine::AfterTable)
    {
        return None;
    }
    Some(i32::from(table.outer_margin_top))
}

/// [hwpx-cowork] 글이 없는 host 문단의 앵커 줄(줄높이+줄간격, px) — 그 문단의 개체가 세로 오프셋 0 인 문단 기준 자리차지
/// 표 하나뿐이고 문단 머리(글머리표·번호)가 있을 때. 한/글은 머리가 그려지는 빈 앵커 줄을 표 **아래**에 두어 한 줄을
/// 차지하고, 머리 없는 빈 앵커 줄은 표 위쪽에 겹쳐 두어 자리를 차지하지 않는다
/// (tests/fixtures/layout/probe_objects `empty-anchor-tables`: 글머리표 앵커 = 표 끝 vertpos, 다음 글 +1100+772 /
/// 머리 없음 = 표 시작 vertpos, 다음 글 = +표 높이. 표 나눔 CELL·NONE 무관). 쪽을 넘긴 표는 마지막 조각 뒤에 이 줄이 온다
/// (testdata/매크로테스트용_저장: 문단 11 의 표가 2→3쪽, 앵커 줄 vertpos 14472 = 3쪽 표 끝, 다음 문단 16344).
/// 쪽 나눔(`emit_table_fragment`)·그리기(`layout` 의 PartialTable)·흐름 간격(`stored_empty_anchor_band_host_line_advance_hu`)이 같은 값을 쓴다.
pub(crate) fn empty_host_trailing_line_px(
    para: &Paragraph,
    table: &Table,
    has_head: bool,
    dpi: f64,
) -> Option<f64> {
    if !has_head
        || !is_para_topbottom_float(&table.common)
        || table.common.vertical_offset != 0
        || para
            .text
            .chars()
            .any(|c| c > '\u{001F}' && c != '\u{FFFC}' && !c.is_whitespace())
        || para
            .controls
            .iter()
            .filter(|c| matches!(c, Control::Table(_) | Control::Picture(_) | Control::Shape(_)))
            .count()
            != 1
    {
        return None;
    }
    let seg = para.line_segs.first()?;
    Some(hwpunit_to_px(seg.line_height.saturating_add(seg.line_spacing), dpi))
}

/// [hwpx-cowork] 쪽을 넘긴(행 단위로 나뉜) 문단 기준 자리차지 표 뒤에 오는 host 글줄 — 저장 줄 없는 문단, 표가 문단 첫머리일 때.
/// 반환 (표 아래 바깥 여백 px, host 줄 전체 전진 px). 한/글은 표가 쪽을 넘겨도 끝 조각 뒤에 아래 여백을 두고 앵커 줄
/// (표 + 줄 바꿈, 1pt 면 100+12)·글줄을 차례로 놓는다(재수강 분석보고서 표 4: 끝 조각 끝 12232 → 앵커 줄 12289 → '주1:' 12401).
/// 쪽 나눔(`emit_table_fragment` 의 끝 조각)과 그리기(`layout_partial_table_item`)가 같은 값을 쓴다 — 종전에는 쪽 나눔이 이
/// 줄들을 세지 않아(그리기만 함) 뒤 문단의 흐름이 50px 남짓 어긋나 쪽 끝을 넘겨 그렸다.
pub(crate) fn synthetic_rowbreak_host_text_after_px(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
    dpi: f64,
) -> Option<(f64, f64)> {
    // [hwpx-cowork] 2026-11-04 한/글 재저장본도 같은 규칙이다 — 저장 줄 있는 문단·공백뿐인 host 도 앵커 줄을 끝 조각 뒤
    // (아래 여백 다음)에 둔다(회귀 20261103 B·20261104 W 본문 tbl straddle 재저장본: 앵커 줄 vertpos = 끝 조각 끝 + 아래 여백
    // 17799·18931, 다음 문단 +1980). 그래서 저장 줄 태그(구현 속성) 조건을 빼고, 글 판정은 공백도 글로 센다.
    // 단 앵커 줄이 표 윗변(문단 위 + 세로 오프셋, 바깥 위 여백 바로 위) 위에 다 들어가면 한/글은 그 줄을 표 앞 그 자리에 둔다
    // (같은 회귀 offset-positive: 오프셋 2000 ≥ 줄 1100(+위 간격 830) → 앵커 줄 54290 = 표 앞, 다음 문단만 끝 조각 뒤).
    // [hwpx-cowork] 2026-11-26 R8T: 옆 줄 조각이 없는 어울림 표도 같은 규칙(`para_table_pushes_host_line`).
    if !para_table_pushes_host_line(para, table)
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || !para
            .text
            .chars()
            .any(|c| c > '\u{001F}' && c != '\u{FFFC}')
        || para.line_segs.is_empty()
        || para.control_text_positions().get(control_index).copied() != Some(0)
        || para
            .line_segs
            .first()
            .is_some_and(|seg| seg.line_height > 0 && seg.line_height <= signed_hwpunit(table.common.vertical_offset))
    {
        return None;
    }
    let lines: i32 = para
        .line_segs
        .iter()
        .map(|seg| seg.line_height.saturating_add(seg.line_spacing))
        .sum();
    Some((
        hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi),
        hwpunit_to_px(lines, dpi),
    ))
}

/// [hwpx-cowork] 2026-11-04 저장 줄 **있는** host(표 + 글)의 쪽을 넘긴 문단 기준 자리차지 표(행 단위) — 끝 조각 뒤 (아래 바깥 여백,
/// host 글줄 높이 합)(px). 그리기는 이 글줄을 끝 조각 뒤에 그린다(`layout_partial_table_item` 의 지연 host 글). 한/글 2022 실문서A
/// 발전방안 `<표 17>`(pi198): 이어진 표 끝 + 140 에 '출처' 줄(vpos 11668), 다음 문단 13868 = + 1000 + 300 + 뒤 간격 900.
/// 종전 조판 셈은 이 글줄과 여백을 빼고 쪽을 채워(19px) 그리기·한/글보다 본문을 더 넣었다.
pub(crate) fn stored_rowbreak_host_text_after_px(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
    dpi: f64,
) -> Option<(f64, f64)> {
    if table.common.treat_as_char
        // [hwpx-cowork] 2026-11-26 R8T: 어울림 표는 넣지 않는다 — 통째로 놓인 어울림 표의 저장 줄 host 글은 어울림 띠 경로가
        // 그린다(넣으면 `host_text_after_table` 과 띠 경로가 같은 글을 두 번 그렸다 — layout_square_trailing_host). 쪽을 넘긴
        // 어울림 표의 끝 조각 뒤 host 글은 `synthetic_rowbreak_host_text_after_px`(저장 줄도 받는다)가 맡는다.
        || !is_para_topbottom_float(&table.common)
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || !para_has_non_whitespace_text(para)
        || para.line_segs.is_empty()
        || para
            .line_segs
            .iter()
            .any(|seg| seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0)
        || crate::renderer::layout::stored_host_lines_precede_float(para, table, control_index)
    {
        return None;
    }
    let composed = crate::renderer::composer::compose_paragraph(para);
    let has_text = |line: &crate::renderer::composer::ComposedLine| {
        line.runs
            .iter()
            .any(|r| r.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}'))
    };
    let start = composed.lines.iter().position(has_text)?;
    let end = composed.lines.iter().rposition(has_text)? + 1;
    let lines: i32 = composed.lines[start..end]
        .iter()
        .map(|line| line.line_height.saturating_add(line.line_spacing))
        .sum();
    Some((
        hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi),
        hwpunit_to_px(lines, dpi),
    ))
}

/// [hwpx-cowork] 2026-11-04 합친 판: **쪽을 넘긴 표의 끝 조각** 자리의 host 글줄. 저장 줄 있는 글 host 를
/// `stored_rowbreak_host_text_after_px`(police-flow, 실문서A pi195·pi198 재저장 vpos = 끝 조각 + 아래 여백 + 글줄)가 받으면
/// 그쪽이 쪽 나눔·그리기를 맡는다 — 둘 다 받으면 '출처' 줄이 12px 내려갔다(실문서A 54·55쪽). 통째로 놓인 표(쪽 첫머리 등)는
/// 종전대로 `synthetic_rowbreak_host_text_after_px`(pagesplit).
pub(crate) fn split_rowbreak_host_text_after_px(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
    dpi: f64,
) -> Option<(f64, f64)> {
    if para
        .line_segs
        .iter()
        .all(|seg| seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)
        && stored_rowbreak_host_text_after_px(para, table, control_index, dpi).is_some()
    {
        return None;
    }
    synthetic_rowbreak_host_text_after_px(para, table, control_index, dpi)
}

/// [hwpx-cowork] 2026-11-04 합친 판: 표 뒤로 밀린 host 글줄(저장 줄 없는 host·공백 host = `synthetic_…`, 저장 줄 글 host =
/// `stored_…`) — 앞 간격을 두지 않는 규칙(`host_spacing::resolve`·`paragraph_layout`)이 둘을 함께 본다.
pub(crate) fn rowbreak_host_text_after_any_px(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
    dpi: f64,
) -> Option<(f64, f64)> {
    synthetic_rowbreak_host_text_after_px(para, table, control_index, dpi)
        .or_else(|| stored_rowbreak_host_text_after_px(para, table, control_index, dpi))
}

/// [hwpx-cowork] 저장 줄 없는 host 의 쪽을 넘긴 문단 기준 자리차지 표(행 단위) — 끝 조각 뒤 아래 바깥 여백(px). 글이 없는
/// host 도 한/글은 끝 조각 뒤에 여백을 둔다(재수강 분석보고서 표 5: 끝 조각 끝 9960 → 다음 문단 10017 = +57).
pub(crate) fn synthetic_rowbreak_terminal_margin_px(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
    dpi: f64,
) -> Option<f64> {
    if !is_para_topbottom_float(&table.common)
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || para.line_segs.is_empty()
        || !para
            .line_segs
            .iter()
            .all(|seg| seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0)
        || para.control_text_positions().get(control_index).copied() != Some(0)
        || table.outer_margin_bottom == 0
    {
        return None;
    }
    Some(hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi))
}

/// [hwpx-cowork] 2026-12-01 ③ T-tb-margin: 통째로 놓인 글 없는 host 표의 아래 바깥 여백을 typeset 표 배치 끝 갈래
/// (`place_table_with_text` — `synthetic_rowbreak_terminal_margin_px`)가 흐름에 더하는가. 참이면 그 여백의 주인은 그 갈래 하나이고,
/// 표 블록 들머리(`entry.rs` 통째 배치)의 흐름 전용 아래 여백(`unreserved_flow_tail`)은 같은 몫이라 다시 넘기지 않는다.
/// 한/글 2022 줄 기록(mwoip342183149 구역 3 문단 729 → 730 = 283 + 5891 + 283, 804 → 805 = 283 + 2798 + 283): 아래 여백은 한 번.
/// 갈래 조건은 그 끝 갈래와 같다 — 보이는 글도 함께 앵커된 표도 없는 host(`is_visible_para_float` 거짓).
pub(crate) fn synthetic_rowbreak_terminal_margin_owned(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
    dpi: f64,
) -> bool {
    !para_float_host_has_text(para)
        && !is_textless_coanchored_float_host(para)
        && synthetic_rowbreak_terminal_margin_px(para, table, control_index, dpi).is_some()
}

/// [hwpx-cowork] 2026-11-04 쪽을 넘긴 문단 기준 자리차지 행 단위 표의 **끝 조각** 뒤 아래 바깥 여백 — 저장 줄 있는 host 도.
/// 한/글 재저장본(회귀 W/B 본문 tbl straddle, 빈 host·바깥 여백 283): 다음 문단 vertpos 18931 = 위 여백 283 + 끝 조각 18365
/// + 아래 여백 283. 통째로 놓인 표는 저장 줄이 이미 여백을 품으므로(같은 회귀 top·mid·next) 종전 함수
/// (`synthetic_rowbreak_terminal_margin_px`, 저장 줄 없는 host 만)를 그대로 쓰고, 이 함수는 끝 조각 자리에서만 쓴다.
pub(crate) fn split_rowbreak_terminal_margin_px(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
    dpi: f64,
) -> Option<f64> {
    // [hwpx-cowork] 2026-11-04 합친 판: 저장 줄 글 host 는 `stored_rowbreak_host_text_after_px` 가 아래 여백까지 센다(한 번만).
    if stored_rowbreak_host_text_after_px(para, table, control_index, dpi).is_some() {
        return None;
    }
    if !is_para_topbottom_float(&table.common)
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || para.line_segs.is_empty()
        || para.control_text_positions().get(control_index).copied() != Some(0)
        || table.outer_margin_bottom == 0
    {
        return None;
    }
    Some(hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi))
}

// [hwpx-cowork] 2026-11-28 표 조각 K5e: 쪽 끝 여유 묶음은 표 조각 파일로 옮김(결과 그대로) — 옛 이름은 다시 내보냄.
#[path = "typeset/table/piece/budget.rs"]
mod piece_budget;
pub(crate) use piece_budget::{paper_frame_split_table, rowbreak_cut_reserves_outer_bottom, synthetic_rowbreak_row_guard_px, rowbreak_content_guard_px, rowbreak_page_end_guard_applies, rowbreak_square_frame_guard_applies, SINGLE_CELL_PAGE_FRAGMENT_BOTTOM_INSET_HU, rowbreak_fragment_bottom_inset_hu, native_single_cell_rowbreak_page_fragment, native_multirow_rowbreak_reopens_outer_top, single_cell_page_fragment_bottom};

/// [#7330] 같은 문단의 문단 기준 자리차지 개체가 host 첫 글줄을 `pushed_line_top` 까지
/// 밀었을 때, 그 글줄이 그 위에 더 소비할 문단 앞 간격(0 이상).
///
/// 앞 간격은 문단 상단에서 재는 거리라 글줄 원점은 `max(문단 상단 + 앞 간격, 개체 점유 끝)`
/// 이다 — 두 거리를 더하지 않는다(한/글 저장 vpos: 점유가 앞 간격보다 크면 점유 끝, 작으면
/// 문단 상단 + 앞 간격). 측정이 이 값을 확정해 단 결과에 남기고 배치가 같은 값을 소비한다.
pub(crate) fn float_pushed_line_spacing_before(
    paragraph_top: f64,
    spacing_before: f64,
    pushed_line_top: f64,
) -> f64 {
    let spacing = (paragraph_top + spacing_before.max(0.0) - pushed_line_top).max(0.0);
    if spacing.is_finite() {
        spacing
    } else {
        0.0
    }
}

/// 빈 문단에서 문단 기준 자리차지 표가 형제의 흐름 밴드를 함께 소비한다.
pub(crate) fn empty_topbottom_sibling_host(para: &Paragraph, table: &Table) -> bool {
    is_para_topbottom_float(&table.common)
        && matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        && !para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}')
        && para.controls.iter().filter(|control| {
            matches!(control, Control::Table(t) if is_para_topbottom_float(&t.common))
        }).take(2).count() >= 2
}

/// 글앞·글뒤의 비-TAC 그림·도형은 보이지만 흐름을 전진시키지 않는 장식이다.
pub(crate) fn is_non_flow_decoration(control: &Control) -> bool {
    let common = match control {
        Control::Shape(shape) => shape.common(),
        Control::Picture(picture) => &picture.common,
        _ => return false,
    };
    !common.treat_as_char
        && matches!(
            common.text_wrap,
            TextWrap::BehindText | TextWrap::InFrontOfText
        )
}

/// 분할된 문단 기준 자리차지 표의 이어지는 조각 바로 뒤 문단이 소비할 앞 간격.
///
/// 이어지는 조각은 단 위끝에서 시작하고, 뒤 문단의 상단도 그 단 위끝이다. 앞 간격은 문단
/// 상단에서 재므로 글줄 원점은 `max(단 위끝 + 앞 간격, 조각 점유 끝)` 이다
/// ([`float_pushed_line_spacing_before`] 와 같은 규칙). 저장 사다리가 뒤 문단 첫 줄을
/// 표 바깥 상자 바로 뒤(host 줄 + 오프셋 + 바깥 여백 + 높이)에 둘 때만 적용한다 — 교육부
/// 보도자료 2쪽은 그 자리에 첫 줄을 두지만, 쪽마다 vpos 를 되감는 저장본(rowbreak-problem-
/// pages 14쪽)은 앞 간격을 더한 자리를 적는다. 조판·출력·저장 사다리 기준이 같은 값을 쓴다.
pub(crate) fn split_float_successor_spacing_before(
    fragment_host: &Paragraph,
    successor: &Paragraph,
    column_top: f64,
    spacing_before: f64,
    fragment_bottom: f64,
) -> Option<f64> {
    let table = fragment_host
        .controls
        .iter()
        .find_map(|control| match control {
            Control::Table(table) if is_para_topbottom_float(&table.common) => Some(table),
            _ => None,
        })?;
    // 계산한 빈 호스트는 이어받기 조각의 점유 끝이 앞 간격의 하한을 소유한다.
    // 구현 태그가 있는 옛 줄 위치를 저장 사다리 증거로 사용하지 않는다.
    if computed_empty_table_host(fragment_host, table) {
        return Some(float_pushed_line_spacing_before(
            column_top,
            spacing_before,
            fragment_bottom,
        ));
    }
    let stored = |seg: &&crate::model::paragraph::LineSeg| seg.tag & 0x8000_0000 == 0;
    let host_line = fragment_host.line_segs.first().filter(stored)?;
    let successor_line = successor.line_segs.first().filter(stored)?;
    let box_end = i64::from(host_line.vertical_pos)
        + i64::from(signed_hwpunit(table.common.vertical_offset))
        + i64::from(table.outer_margin_top)
        + i64::from(table.common.height)
        + i64::from(table.outer_margin_bottom);
    (i64::from(successor_line.vertical_pos) == box_end)
        .then(|| float_pushed_line_spacing_before(column_top, spacing_before, fragment_bottom))
}

/// With no line box, an empty block host places its sole flow table
/// inside the before/after space already reserved by table formatting. Text and
/// whitespace hosts retain their own line boxes; negative/absolute positions
/// and saved frames have different origins.
pub(crate) fn reflow_empty_table_host(para: &Paragraph, table: &Table) -> bool {
    para.line_segs.is_empty() && computed_empty_table_host(para, table)
}

/// 계산 줄은 현재 글자·문단 모양에서 구성한다. 캐시에 남은 옛 줄 높이는
/// 독립 저장 사다리가 아니며, 줄 부재와 같은 재조판 계약으로 처리한다.
pub(crate) fn computed_empty_table_host(para: &Paragraph, table: &Table) -> bool {
    // 구역·단 설정은 표 앵커와 함께 저장되지만 가시 글줄이나 개체가 아니다.
    // 글앞·글뒤 장식도 흐름을 점유하지 않는다.
    // 실제 표 하나만 이 빈 호스트의 포맷 상자를 소유한다.
    let mut objects = para.controls.iter().filter(|control| {
        !control_leaves_table_anchor_empty(control) && !is_non_flow_decoration(control)
    });
    let only_table = matches!(objects.next(), Some(Control::Table(_))) && objects.next().is_none();
    para.text.is_empty()
        // An implementation-tagged LineSeg still describes a computed line.
        // Lack of a trustworthy saved anchor does not erase that line box.
        // 개체 흐름이 확정한 투영 줄은 별도 원점 소유자가 있다. 저장 줄의
        // 좌표 이동에 붙인 구현 태그를 새 빈 줄로 해석하지 않는다.
        && !para.layout_object_projection
        && para.line_segs.iter().all(|line| {
            line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        })
        && only_table
        && is_para_topbottom_float(&table.common)
        && matches!(table.common.layout_vert_align(), VertAlign::Top)
        && signed_hwpunit(table.common.vertical_offset) >= 0
}

/// 재조판한 빈 호스트에는 표 바깥 상자를 대신 소유하는 저장 줄이 없다.
/// 새 행에서 시작한 조각은 바깥여백을 소유한다. 행 내부 컷은 그 행의 원래
/// 상단이 아니므로 NO_LS만으로 같은 여백을 반복하지 않는다.
pub(crate) fn computed_rowbreak_owns_outer_frame(
    para: &Paragraph,
    table: &Table,
    start_cut: &[usize],
) -> bool {
    table.layout_page_break() == TablePageBreak::RowBreak
        && start_cut.iter().all(|&cut| cut == 0)
        && computed_empty_table_host(para, table)
}

/// 선언이 실제 저장 행 점유의 비끝 prefix를 소유하면, 전체 표 높이가 아니다.
pub(crate) fn stored_rowbreak_owns_fragment_outer_frame(para: &Paragraph, table: &Table) -> bool {
    stored_row_grid::owns_fragment_outer_frame(para, table)
}

/// 빈 개체 앵커는 글줄을 점유하지 않고 표 포맷의 앞/뒤 간격을 소비한다.
/// 폭 0 저장 줄의 vpos는 이전 흐름 위치일 수 있으므로 새 단의 원점을 덮지 않는다.
/// 이 전환은 명시적 쪽·단 나누기로 새 프레임을 여는 통째 표에 적용한다.
/// 같은 프레임 안의 저장 표는 폭 0이어도 원본 줄 원점을 계속 소유한다.
/// 분할 표의 저장 앵커는 원본 조각의 컷·높이·단을 소유하므로 통째 표 상자로
/// 치환하지 않는다. 일반 저장 글줄·음수 오프셋·절대 좌표도 기존 계약을 유지한다.
pub(crate) fn empty_table_host_uses_formatted_box(para: &Paragraph, table: &Table) -> bool {
    reflow_empty_table_host(para, table)
        || (table.layout_page_break() == TablePageBreak::None
            && matches!(
                para.column_type,
                crate::model::paragraph::ColumnBreakType::Page
                    | crate::model::paragraph::ColumnBreakType::Column
            )
            && object_only_saved_table_anchor(para, table)
            && !para.stored_text_partition_is_dirty()
            && !para.cell_format_vpos_dirty
            && para.line_segs.iter().all(|line| {
                line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            })
            && table.common.layout_vert_align() == VertAlign::Top
            && signed_hwpunit(table.common.vertical_offset) >= 0)
}

/// 저장 원점이 별도로 입증되어야 하는 통째 빈 개체 앵커의 속성 계약.
fn saved_whole_empty_table_anchor(para: &Paragraph, table: &Table) -> bool {
    table.layout_page_break() == TablePageBreak::None && saved_empty_table_anchor_props(para, table)
}

/// [#7620] 쪽 나눔 속성을 뺀 빈 개체 앵커의 저장 계약. 쪽 경계 나눔은 분할을 허용할 뿐
/// 그 표가 실제로 나뉜다는 뜻이 아니다 — 통째 수용 여부는 호출자의 whole-fit 판정이 정한다.
fn saved_empty_table_anchor_props(para: &Paragraph, table: &Table) -> bool {
    object_only_saved_table_anchor(para, table)
        && !para.stored_text_partition_is_dirty()
        && !para.cell_format_vpos_dirty
        && para.line_segs.iter().all(|line| {
            line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
        })
        && table.common.layout_vert_align() == VertAlign::Top
        && signed_hwpunit(table.common.vertical_offset) >= 0
}

/// 빈 개체 앵커 문단의 저장 사다리가 표 바깥 여백 상자를 담지 않는다.
///
/// 한컴 저장본은 다음 문단을 바깥 여백 상자(위 여백 + 표 + 아래 여백) 아래에 두거나 새 쪽
/// 원점으로 되감는다. 편집 vpos 재계산(`recalculate_section_vpos`)은 이 앵커를 한 줄
/// (`lh + ls`)로만 잇는다. 단 맨 위 폴백은 사다리가 상자를 담는다고 보고 위 여백을 그림
/// 위치에만 더하므로(#4068), 이 사다리에서는 다음 문단이 표 아랫부분과 겹친다.
pub(crate) fn empty_table_anchor_ladder_lacks_outer_box(
    para: &Paragraph,
    table: &Table,
    next: Option<&Paragraph>,
) -> bool {
    let stored_vpos = |para: &Paragraph| {
        para.line_segs
            .first()
            .filter(|line| {
                line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            })
            .map(|line| line.vertical_pos)
    };
    let (Some(host), Some(next)) = (stored_vpos(para), next.and_then(stored_vpos)) else {
        return false;
    };
    // 구역·단 설정은 앵커 줄에 내용을 더하지 않는다.
    let mut objects = para
        .controls
        .iter()
        .filter(|control| !control_leaves_table_anchor_empty(control));
    let only_table = matches!(objects.next(), Some(Control::Table(_))) && objects.next().is_none();
    let outer_box = i32::from(table.outer_margin_top)
        .saturating_add(signed_hwpunit(table.common.height))
        .saturating_add(i32::from(table.outer_margin_bottom));
    only_table
        && para.text.is_empty()
        && para.line_segs.len() == 1
        && table.layout_page_break() == TablePageBreak::None
        && is_para_topbottom_float(&table.common)
        && table.common.layout_vert_align() == VertAlign::Top
        && signed_hwpunit(table.common.vertical_offset) >= 0
        && (host..host.saturating_add(outer_box)).contains(&next)
}

/// 실제 예약에서 선택한 저장 원점 증거를 첫 조각도 그대로 소비한다.
pub(crate) fn empty_table_host_uses_shared_formatted_box(
    para: &Paragraph,
    table: &Table,
    placement: Option<&ParagraphFloatPlacement>,
) -> bool {
    placement.is_some_and(|plan| {
        matches!(
            plan.flow,
            ParagraphFloatFlow::EmptyHost | ParagraphFloatFlow::ComputedEmptyHost { .. }
        )
    }) || empty_table_host_uses_formatted_box(para, table)
        || (saved_whole_empty_table_anchor(para, table)
            && placement.is_some_and(|plan| {
                plan.flow == ParagraphFloatFlow::Exclusion && plan.stored_host_origin.is_some()
            }))
}

/// 쪽·종이 기준 표의 외곽 여백을 포함한 가시 원점과 흐름 하단.
/// 예약과 paint가 같은 가장자리 정렬 결과를 소비한다.
pub(crate) fn absolute_table_vertical_geometry(
    table: &Table,
    ref_y: f64,
    ref_h: f64,
    height: f64,
    dpi: f64,
) -> (f64, f64) {
    let offset = hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi);
    let top_margin = hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
    let bottom_margin = hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    // [hwpx-cowork] 2026-11-26 R5A: 자리 식 하나(개체 정렬 `aligned_origin`) — 바깥 여백을 넣은 차지 상자를 정렬하고 표는 위 여백만큼
    // 안쪽. 위·아래 정렬은 종전 식과 같고, 가운데는 위·아래 여백이 다를 때 상자 기준(`compute_table_y_position` 의 쪽·종이 가운데
    // 정렬 — 한/글 2022 probe_objects_capvalign 실측 — 과 같은 규칙).
    let top = super::object_alignment::aligned_origin(
        ref_y,
        ref_h,
        top_margin + height + bottom_margin,
        super::object_alignment::Edge::vertical(effective_vert_align(
            table.common.vert_rel_to,
            table.common.layout_vert_align(),
        )),
        offset,
    ) + top_margin;
    (top, top + height + bottom_margin)
}

/// [#8859] 뒤 문단의 저장 첫 줄이 빈 host 의 저장 줄 끝(`vpos + 줄 높이 + 줄간격`)에서
/// 바로 시작하는가. 저장 사다리가 뒤 글을 host 줄 바로 아래 — 양수 오프셋 표 위 틈 — 에
/// 두었다는 증거다.
fn stored_following_starts_at_host_row_end(host: &Paragraph, following: &Paragraph) -> bool {
    let synthetic = crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY;
    let Some(host_row) = host
        .line_segs
        .iter()
        .find(|segment| segment.tag & synthetic == 0)
    else {
        return false;
    };
    let Some(first) = following
        .line_segs
        .first()
        .filter(|segment| segment.tag & synthetic == 0)
    else {
        return false;
    };
    let host_end = i64::from(host_row.vertical_pos)
        + i64::from(
            host_row
                .line_height
                .saturating_add(host_row.line_spacing)
                .max(0),
        );
    !following.stored_text_partition_is_dirty() && i64::from(first.vertical_pos) == host_end
}

/// A positive-offset empty host float whose next body paragraph is generated, or
/// whose stored first row starts right at the host row end. Hancom consumes the empty host's physical row,
/// lays that body paragraph in the remaining gap above the float, then resumes
/// ordinary flow below the float.
///
/// Returns the stored host row's `(vertical_pos, line_height + line_spacing)`.
/// The first coordinate anchors the float; their sum anchors the generated text.
pub(crate) fn empty_offset_float_deferred_text_ladder_hu(
    host: &Paragraph,
    table: &Table,
    following: &Paragraph,
) -> Option<(i32, i32)> {
    let has_non_whitespace_text = |paragraph: &Paragraph| {
        paragraph
            .text
            .chars()
            .any(|ch| !ch.is_whitespace() && ch != '\u{FFFC}')
    };

    let qualifies = is_para_topbottom_float(&table.common)
        && table.common.flow_with_text
        && signed_hwpunit(table.common.vertical_offset) > 0
        && host.controls.len() == 1
        && !has_non_whitespace_text(host)
        && has_non_whitespace_text(following)
        // HWPX 원본에 linesegarray가 없어도 parser가 계산 segment를 보충한다.
        // 저장 segment 가 있으면 그 위치가 우선한다 — 저장 첫 줄이 host 줄 끝에서 바로
        // 시작할 때만 이 규칙과 같은 자리(표 위 틈)를 말한다([#8859], 결재문서 36379333
        // 2쪽: host vpos 0·줄 1400HU, 제목 저장 vpos 1400, 표 위끝 3629HU — 한/글 PDF 도
        // 제목을 표 위 틈에 둔다). 다른 자리를 가리키는 저장 줄은 종전대로 제외한다.
        && (following.line_segs.iter().all(|segment| {
            segment.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        }) || stored_following_starts_at_host_row_end(host, following));
    let first_line_height = following.line_segs.first()?.line_height;
    let table_top =
        i64::from(signed_hwpunit(table.common.vertical_offset)) + i64::from(table.outer_margin_top);
    qualifies.then(|| {
        host.line_segs
            .iter()
            .find(|segment| {
                segment.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            })
            // 첫 계산 줄조차 표 위에 들어가지 않으면 표 뒤의 정상 흐름을 쓴다.
            // 양수 오프셋이라는 이유만으로 본문을 앞으로 보내면 작은 틈에서 겹친다.
            .filter(|segment| {
                first_line_height > 0
                    && i64::from(
                        segment
                            .line_height
                            .saturating_add(segment.line_spacing)
                            .max(0),
                    ) + i64::from(first_line_height)
                        <= table_top
            })
            .map(|segment| {
                (
                    segment.vertical_pos,
                    segment
                        .line_height
                        .saturating_add(segment.line_spacing)
                        .max(0),
                )
            })
    })?
}

/// [#6366] 원본 HWPX 문단 기준 글앞으로 다행·다열 표가 `flowWithText` 이면
/// 데코레이션 Shape 단축에서 빼 쪽 분할에 참여한다.
///
/// 모든 `flowWithText` 글앞으로/글뒤로 표에 열면 #5918 쪽수가 늘고
/// text-overlap 기준선이 커진다. 한글 6쪽 정합 픽스처
/// (`2700727_animal_facility_standards.hwpx` pi=9)만 연다: 원본 HWPX,
/// 비-TAC, IN_FRONT_OF_TEXT, vert=문단, horz=문단, 40행 이상 6열 이상.
/// #5918 의 4×5·31×7 글앞으로 표는 데코레이션으로 남긴다.
pub(crate) fn original_hwpx_infront_para_flow_paginates(
    original_hwpx: bool,
    table: &Table,
) -> bool {
    original_hwpx
        && !table.common.treat_as_char
        && table.common.flow_with_text
        && matches!(table.common.text_wrap, TextWrap::InFrontOfText)
        && matches!(table.common.vert_rel_to, VertRelTo::Para)
        && matches!(table.common.horz_rel_to, HorzRelTo::Para)
        && table.row_count >= 40
        && table.col_count >= 6
}

/// Stored host-line evidence for the narrow native-HWP RowBreak flow contract (#2439).
///
/// The returned value is the non-synthetic stored line advance in HWPUNIT.  Callers may combine
/// it with the positive object offset for pagination, or with the painted lane bottom and outer
/// bottom for layout.  Keeping the structural predicate here prevents typeset/full/partial layout
/// from drifting apart.  A broad empty-host outer-margin rule is disproven by #2097.
pub(crate) fn native_empty_host_rowbreak_line_advance_hu(
    native_hwp5_layout: bool,
    para: &Paragraph,
    table: &Table,
    next_para: Option<&Paragraph>,
) -> Option<i32> {
    let has_non_whitespace_text = |paragraph: &Paragraph| {
        paragraph
            .text
            .chars()
            .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace())
    };
    if !native_hwp5_layout
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || has_non_whitespace_text(para)
        || !matches!(table.common.vert_rel_to, VertRelTo::Para)
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || signed_hwpunit(table.common.vertical_offset) <= 0
        || para
            .controls
            .iter()
            .filter(|control| matches!(control, Control::Table(_)))
            .count()
            != 1
        || para
            .controls
            .iter()
            .filter(|control| {
                matches!(control, Control::Table(candidate)
                    if is_para_topbottom_float(&candidate.common))
            })
            .count()
            != 1
        || !next_para.is_some_and(|next| has_non_whitespace_text(next) && next.controls.is_empty())
    {
        return None;
    }

    let host_seg = para
        .line_segs
        .iter()
        .find(|seg| seg.tag & 0x80000000 == 0 && seg.line_height > 0)?;
    // [#7198] 저장 사다리는 줄간격을 **부호 그대로** 담는다. 음수 줄간격을 0 으로 깎으면
    // `next - host == lh + ls` 인 사다리가 등식에서 떨어져, host 줄 전진과 양수 offset 이
    // 흐름에서 빠진다(156467175 1쪽: 448 != 1500, 제목이 한글보다 11.7px 위).
    let advance = host_seg.line_height + host_seg.line_spacing;
    if advance <= 0 {
        return None;
    }
    // [#2808] 저장 vpos ladder 로 한컴이 host 줄 advance 를 실제 흐름에 계상했는지
    // 검증한다. #2439 재현 문서(기계 반복 양식)는 ladder 가 표 높이를 접고
    // `next.vpos - host.vpos == advance` 로 저장되는 반면(= advance 가 실 흐름 증거),
    // 일반 물리 ladder 문서는 델타가 표 높이+offset 을 이미 포함하므로 advance 를
    // 다시 더하면 이중 계상되어 쪽 경계 한 줄이 +1 로 밀린다 (10k r19 회귀 4건).
    let next_vpos = next_para
        .and_then(|next| {
            next.line_segs
                .iter()
                .find(|seg| seg.tag & 0x80000000 == 0 && seg.line_height > 0)
        })
        .map(|seg| seg.vertical_pos)?;
    if (next_vpos - host_seg.vertical_pos - advance).abs() > 1 {
        return None;
    }
    Some(advance)
}

/// [#6147] 저장 사다리가 "빈 앵커 문단의 줄 하나"만 증언하는 자리차지 밴드의 host 줄 계약.
///
/// 한글은 자리차지(TopAndBottom) 개체를 매단 **빈 앵커 문단**도 개체 아래에 자기 줄
/// 상자(`lh + ls`)를 차지한다. rhwp 는 #1147 이래 이 줄을 일괄 억제해 왔고(빈 앵커 vpos 가
/// 이미 갭을 인코딩한다는 전제), 그래서 밴드 바로 아래 첫 본문 문단이 개체에 딱 붙는다.
///
/// 억제가 옳은 문단과 아닌 문단은 **저장 사다리가 가른다** — `next.vpos - host.vpos` 가
/// 정확히 `lh + ls`(줄간격 부호 그대로, #7198) 이면 한글이 개체 높이를 접고 host 줄 advance 만 흐름에
/// 계상했다는 뜻이라, 그 줄은 별도로 더해야 할 실 흐름이다(= #1147 의 "vpos 가 이미
/// 갭을 인코딩" 전제가 성립하지 않는 문단). 델타가 개체 높이를 품은 일반 물리 사다리는
/// 등식이 깨져 자연 배제된다 — #2439 의 [#2808] 판별자와 같은 축이다.
///
/// #2439(`native_empty_host_rowbreak_line_advance_hu`)는 이 계약의 **단일 표·양수 offset·
/// RowBreak·native HWP5** 특수형이고, 이 함수는 같은 증거를 HWPX 저장 레이아웃과 다중
/// 자리차지 개체(보도자료 서식의 머리표 2~3개)로 넓힌다. 개체가 여럿이면 마지막 자리차지
/// 개체에서만 계상해 밴드마다 중복 가산되지 않게 한다.
pub(crate) fn stored_empty_anchor_band_host_line_advance_hu(
    stored_layout: bool,
    para: &Paragraph,
    control_index: usize,
    next_para: Option<&Paragraph>,
    has_head: bool,
) -> Option<i32> {
    // host 글자가 **한 자도 없어야** 한다. 공백 한 칸이라도 있으면 #1147 억제가
    // 애초에 걸리지 않아 조판이 이미 host 줄을 계상하고 있고(156272593 pi=44:
    // `text=" "` → `PartialParagraph` 항목 존재), 여기서 또 더하면 이중 계상이라
    // 쪽이 하나 늘어난다(코퍼스 4,000 표본 유일 회귀). 판정을 #1147 의 조판 술어
    // (`para.text.is_empty()`)와 정확히 같은 축에 둔다.
    // [hwpx-cowork] 저장 근거가 없는 host 줄(줄이 없어 우리가 합성했거나, 앞에 끼운 문단 때문에 낡은 저장 줄 — 둘 다
    // 합성 표시)은 사다리 증언 대신 한/글 규칙을 쓴다: 글 없는 host 의 앵커 줄은 문단 기준 자리차지 개체 **아래**에 한 줄
    // (lh + ls) 을 차지한다(testdata/매크로테스트용_저장: 표 문단 5·19 의 앵커 줄 vertpos = 표 끝, 다음 문단 = +1100+772).
    if para.text.is_empty()
        && !para.line_segs.is_empty()
        && para
            .line_segs
            .iter()
            .all(|s| s.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0)
    {
        if let Some(Control::Table(table)) = para.controls.get(control_index) {
            if empty_host_trailing_line_px(para, table, has_head, 96.0).is_some() {
                let seg = &para.line_segs[0];
                return Some(seg.line_height.saturating_add(seg.line_spacing));
            }
        }
        return None;
    }
    if !stored_layout || !para.text.is_empty() {
        return None;
    }
    // 편집으로 무효화된 저장 시작점은 문단 종료 진행량의 증거가 아니다.
    // 그런 문단은 현재 재조판 흐름을 사용하고 원본 사다리를 다시 더하지 않는다.
    if para.stored_text_partition_is_dirty()
        || next_para.is_some_and(Paragraph::stored_text_partition_is_dirty)
    {
        return None;
    }
    // [#7621] 폭 0 host 줄이 오프셋 0 띠의 시작에 있으면 그 줄은 띠에 흡수된다(#7470).
    // 한글은 그런 줄을 띠와 별도로 전진하지 않으므로(다음 vpos − 현 vpos = 개체 높이),
    // 사다리 `lh + ls` 는 띠 아래 host 줄의 증거가 될 수 없다.
    if para.controls.iter().any(|control| match control {
        Control::Table(table) => {
            crate::renderer::empty_host_line_absorbed_by_topbottom_float(para, &table.common)
        }
        Control::Picture(picture) => {
            crate::renderer::empty_host_line_absorbed_by_topbottom_float(para, &picture.common)
        }
        Control::Shape(shape) => {
            crate::renderer::empty_host_line_absorbed_by_topbottom_float(para, shape.common())
        }
        _ => false,
    }) {
        return None;
    }
    // 다음 본문 줄의 저장 시작점이 표 밴드 아래 호스트 진행량을 증명해야 한다.
    // 빈 후속 문단은 자체 줄 상자를 소유하지만, 종료/편집용 사다리만으로
    // 앞 개체 아래 별도 호스트 줄을 추가 예약할 근거는 되지 않는다.
    // 후속 본문에 표가 있어도 같은 글줄 증거와 마지막 개체의 단일 종료를 따른다.
    stored_anchor_band_host_line_from_ladder(
        para,
        control_index,
        next_text_paragraph_vpos(next_para),
    )
}

/// [#6312] 글이 있는 자리차지 host 문단의 저장 사다리가 host 줄만 증언하면
/// 표 밴드 아래에 그 줄 상자(`lh + ls`)를 계상한다.
///
/// #6147 은 빈 앵커(`text.is_empty()`)에만 발동한다. 글이 있으면 #1147 억제가
/// 꺼져 조판이 host 줄을 이미 계상한다고 가정했는데, `is_current_visible_para_float`
/// 경로는 표 뒤에 줄 높이/줄간격을 건너뛰어 다음 문단이 표에 붙는다
/// (156721992 1쪽: 한글 27.0pt 자리, rhwp 0). 같은 사다리 등식
/// `next.vpos - host.vpos == lh+ls` 가 표 높이를 접었다는 뜻이라 표 높이를
/// 다시 더하지 않는다(#4090 이중 계상 차단과 같은 축).
/// 양수 오프셋 자리차지(vert=문단) 표 위에 host 글줄이 들어갈 자리가 없으면 글은 표
/// 아래에서 시작한다(#7418 계약: 줄이 오프셋 안에 들어가면 표 위 제목, 아니면 표 아래).
/// 저장 사다리도 같은 말을 해야 한다 — 다음 문단이 host 마지막 줄 바로 뒤(lh+ls)에서
/// 시작하면 표 밴드는 그 줄 앞에 있다(학교 급식 안내문: 줄 69438 = 문단 상단 + 오프셋 +
/// 표 높이, 다음 문단 71014 = 줄 + 1576). 조판과 출력이 같은 판정을 쓴다.
pub(crate) fn visible_host_text_flows_below_offset_float(
    para: &Paragraph,
    table: &Table,
    next_vpos: Option<i32>,
) -> bool {
    let offset = signed_hwpunit(table.common.vertical_offset);
    let stored = |seg: &&crate::model::paragraph::LineSeg| seg.tag & 0x8000_0000 == 0;
    offset > 0
        && is_para_topbottom_float(&table.common)
        && para
            .line_segs
            .first()
            .filter(stored)
            .is_some_and(|first| first.line_height > offset)
        && para
            .line_segs
            .last()
            .filter(stored)
            .zip(next_vpos)
            .is_some_and(|(last, next)| {
                i64::from(next) - i64::from(last.vertical_pos)
                    == i64::from(last.line_height) + i64::from(last.line_spacing)
            })
}

pub(crate) fn stored_visible_anchor_band_host_line_advance_hu(
    stored_layout: bool,
    para: &Paragraph,
    control_index: usize,
    next_para: Option<&Paragraph>,
) -> Option<i32> {
    stored_visible_anchor_band_host_line_advance_from_vpos(
        stored_layout,
        para,
        control_index,
        next_plain_text_vpos(next_para),
    )
}

pub(crate) fn stored_visible_anchor_band_host_line_advance_from_vpos(
    stored_layout: bool,
    para: &Paragraph,
    control_index: usize,
    next_plain_text_vpos: Option<i32>,
) -> Option<i32> {
    if !stored_layout || !para_has_non_whitespace_text(para) {
        return None;
    }
    stored_anchor_band_host_line_from_ladder(para, control_index, next_plain_text_vpos)
}

fn next_plain_text_vpos(next_para: Option<&Paragraph>) -> Option<i32> {
    let next = next_para?;
    if !next.controls.is_empty() {
        return None;
    }
    next_text_paragraph_vpos(Some(next))
}

fn next_text_paragraph_vpos(next_para: Option<&Paragraph>) -> Option<i32> {
    let next = next_para?;
    if !para_has_non_whitespace_text(next) {
        return None;
    }
    next_stored_paragraph_vpos(Some(next))
}

fn next_stored_paragraph_vpos(next_para: Option<&Paragraph>) -> Option<i32> {
    let next = next_para?;
    // 가시 글자가 없는 표 호스트도 원본 줄 상자와 종료 진행량을 소유한다.
    // 합성 줄은 제외하고, 편집으로 무효화된 저장 정보는 호출부에서 제외한다.
    next.line_segs
        .iter()
        .enumerate()
        .find(|(_, seg)| seg.tag & 0x8000_0000 == 0 && seg.line_height > 0)
        .map(|(index, seg)| ladder_vpos(next, index, seg.vertical_pos))
}

fn ladder_vpos(paragraph: &Paragraph, index: usize, fallback: i32) -> i32 {
    paragraph
        .source_line_seg_vertical_pos
        .as_ref()
        .and_then(|source| source.get(index).copied())
        .unwrap_or(fallback)
}

fn stored_anchor_band_host_line_from_ladder(
    para: &Paragraph,
    control_index: usize,
    next_plain_text_vpos: Option<i32>,
) -> Option<i32> {
    // 문단의 가시 개체가 전부 비-TAC 자리차지(vert=문단) float 이어야 한다 — 인라인
    // 내용이 섞이면 host 줄이 그 내용의 줄이지 앵커 줄이 아니다.
    let mut last_float = None;
    for (index, control) in para.controls.iter().enumerate() {
        let common = match control {
            Control::Table(table) => &table.common,
            Control::Picture(picture) => &picture.common,
            Control::Shape(shape) => shape.common(),
            _ => continue,
        };
        if !is_para_topbottom_float(common) {
            return None;
        }
        last_float = Some(index);
    }
    if last_float != Some(control_index) {
        return None;
    }
    // 다음 문단의 저장 시작점과 현재 문단의 종료 진행량을 대조한다.
    // 앵커 스택에서 별도로 보존하던 줄간격도 이 전체 진행량에 포함되어 있으므로
    // 소비 지점에서 중복 가산하지 않는다.
    let next_vpos = next_plain_text_vpos?;

    // [#6312] 사다리 등식은 재조판 좌표가 아니라 원본 저장 vpos 로 본다.
    let (host_index, host_seg) = para
        .line_segs
        .iter()
        .enumerate()
        .find(|(_, seg)| seg.tag & 0x8000_0000 == 0 && seg.line_height > 0)?;
    // [#7198] 줄간격은 부호 그대로 — `native_empty_host_rowbreak_line_advance_hu` 와 같은 축.
    let advance = host_seg.line_height + host_seg.line_spacing;
    if advance <= 0 {
        return None;
    }
    let host_vpos = ladder_vpos(para, host_index, host_seg.vertical_pos);
    ((next_vpos - host_vpos - advance).abs() <= 1).then_some(advance)
}

/// [hwpx-cowork] `para_has_non_whitespace_text` 의 crate 공개 이름(쪽 나눔 표 조각에서 쓴다).
/// [hwpx-cowork] 2026-12-22 공백 글자만 든 host 의 하나뿐인 줄이 문단 기준 자리차지 표의 띠 위(세로 오프셋 안)에 통째로 드는가.
pub(crate) fn blank_host_line_above_offset_float(para: &Paragraph, table: &Table) -> bool {
    let [line] = para.line_segs.as_slice() else {
        return false;
    };
    is_para_topbottom_float(&table.common)
        && !para_has_real_text(para)
        && para.text.chars().any(char::is_whitespace)
        && line.line_height > 0
        && signed_hwpunit(table.common.vertical_offset) >= line.line_height
}

pub(crate) fn para_has_real_text(para: &Paragraph) -> bool {
    para_has_non_whitespace_text(para)
}

/// 문단에 공백·개체 마커가 아닌 실제 글자가 있는가.
fn para_has_non_whitespace_text(para: &Paragraph) -> bool {
    para.text
        .chars()
        .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace())
}

/// A saved empty line that ends before a paragraph-relative table offset
/// does not own the table's outer frame. Continuations reopen that frame too.
///
/// 저장 줄이 같은 문단의 글자처럼 표를 싣는 경우도 같다 — 그 표는 줄 안에 있고 오프셋 표의
/// 바깥 틀을 소유하지 않는다(#4599, 1790387 21쪽: 이어받기 조각 괘선 = 본문 상단 + 위 여백).
pub(crate) fn stored_empty_offset_rowbreak_fragment_repeats_outer_margin(
    stored_layout: bool,
    para: &Paragraph,
    table: &Table,
) -> bool {
    let float_then_inline_tables =
        match para.controls.split_first() {
            Some((Control::Table(first), rest)) => rest.is_empty()
                || (std::ptr::eq(first.as_ref(), table)
                    && rest.iter().all(
                        |control| matches!(control, Control::Table(t) if t.common.treat_as_char),
                    )),
            _ => false,
        };
    stored_layout
        && table.layout_page_break() == TablePageBreak::RowBreak
        && !para_has_non_whitespace_text(para)
        && float_then_inline_tables
        && !para.cell_format_vpos_dirty
        && para
            .line_segs
            .first()
            .is_some_and(|line| line.segment_width > 0)
        && ParagraphFloatPlacement::stored_host_lines_are_valid(para, table, 0)
}

/// [#5922] native HWP5 CellBreak 자리차지 표의 연속 조각 바깥 여백 재개방 계약.
///
/// 한글은 다쪽으로 이어지는 CellBreak 조각을 쪽마다 표 바깥 여백(상·하)을 다시
/// 열어 그린다(화성시 별표2 실측: 본문 상단 42.52pt + 0.5mm 여백 = 괘선 44pt).
/// RowBreak 의 #2439 계약과 달리 저장 ladder 증거를 요구할 수 없다 — 거대 표의
/// 저장 vpos ladder 는 표 높이를 접기 때문이다. 대신 구조를 좁힌다: native HWP5,
/// 비-TAC TopAndBottom(vert=문단), 쪽나눔=CellBreak, 빈 host 문단(표 전용).
/// 바깥 여백이 0 이면 더해질 값이 없어 no-op다.
pub(crate) fn empty_host_cellbreak_fragment_repeats_outer_margin(
    stored_layout: bool,
    para: &Paragraph,
    table: &Table,
) -> bool {
    let has_non_whitespace_text = |paragraph: &Paragraph| {
        paragraph
            .text
            .chars()
            .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace())
    };
    stored_layout
        && !table.common.treat_as_char
        && is_para_topbottom_float(&table.common)
        && matches!(table.layout_page_break(), TablePageBreak::CellBreak)
        && !has_non_whitespace_text(para)
}

mod rowbreak_frame;
pub(crate) use rowbreak_frame::{rowbreak_fragment_bounds, rowbreak_fragment_frame_bottom};

/// [#6887] 문단 기준 왼쪽 정렬 어울림 표가 원점에 싣는 바깥 왼쪽 여백 (HU).
///
/// 한글은 `horzRelTo="PARA"` + `horzAlign="LEFT"` 인 float 의 저장 `horzOffset` 을
/// **바깥 여백 상자의 왼끝** 기준으로 읽는다 — 표 자신의 왼끝은 거기서
/// `outMargin.left` 만큼 더 안쪽이다. 같은 좌표를 다루는 개체 경로
/// (`shape_layout::form_object_origin`)는 이미 `ref_x + m_left + h_offset` 로
/// 이 여백을 싣고 있고, 표 경로만 빠져 있었다 (156492236: 선언 outMargin.left
/// 1417HU=18.89px 만큼 그림이 17쪽 전부에서 왼쪽으로 치우침).
///
/// `#6378` 이 연 `HorzRelTo::Column` 형상과 겹치지 않게 `Para` 기준으로만 열고,
/// 오른쪽·가운데 정렬은 `ref_w` 산식이 달라 건드리지 않는다. 여백이 0 이면
/// 더해질 값이 없어 no-op 다.
pub(crate) fn para_relative_left_aligned_outer_margin_left_hu(table: &Table) -> Option<i32> {
    if table.common.treat_as_char
        || !matches!(table.common.horz_rel_to, HorzRelTo::Para)
        || !matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
        || table.outer_margin_left <= 0
    {
        return None;
    }
    Some(i32::from(table.outer_margin_left))
}

/// [#7063] 왼쪽 정렬 **자리차지(TopAndBottom)** 표의 왼쪽 바깥여백 (HU).
///
/// 위 [`para_relative_left_aligned_outer_margin_left_hu`] 와 같은 규칙이지만 **다른
/// 갈래**다. 그쪽은 어울림(Square) 표의 `#6887` 계약이고 `layout.rs` 의 Square 전용
/// 분기 하나만 소비한다. 그 술어를 넓히면 Square 표가 이 조건에서 탈락해
/// `#6887` 이 깨지므로(`left_and_inside_apply_the_declared_margin_once`), 자리차지
/// 갈래는 여기서 따로 판정한다.
///
/// 정본 실측(`hwpx_sample2` engine 2020, 자리차지 표 20여 개): 좌단 차가 선언
/// `outMargin.left` 와 같다 — 141HU→1.86px · 283HU→3.78px · 0HU→0. 같은 쪽에서
/// 글줄 참여 표는 이미 이 여백을 받아 형제끼리 갈렸다(19쪽 표1 39.70 / 표2 37.80,
/// 정본은 둘 다 39.66).
///
/// 범위를 자리차지로 묶는 이유: 흐름 표(block)의 바깥여백은 `HostSpacing`
/// (`spacing_before`)이 이미 흐름에 싣고 있어 여기서 또 실으면 두 번 든다
/// (`byeolpyo1` 의 이미 맞던 표가 1.9px 내려간다 — 실측).
/// 오른쪽·가운데 정렬은 `ref_w` 산식이 달라 열지 않는다.
/// [#7287] **어울림(Square) 자리차지** 표의 위쪽 바깥여백 (HU).
///
/// 가로 [`para_relative_left_aligned_outer_margin_left_hu`](`#6887`) 의 세로판이다.
///
/// 이 갈래는 종전에 `layout.rs` 의 `table_y_start` 체인에서 **전용 분기가 없어**
/// 마지막 폴백(`y_offset` = 흐름 위치)으로 떨어졌다. 저장 앵커 경로(`stored_top` ·
/// 빈 host lane)는 모두 `is_para_topbottom_float` 를 요구해 어울림은 타지 않고,
/// `compute_table_y_position` 의 절대 배치 분기도 `TopAndBottom | BehindText |
/// InFrontOfText` 만 받는다. 그래서 위쪽 바깥여백을 아무도 내지 않았다.
///
/// 정본 실측(`pdf/hwpctl_API_v2.4-hwp-2020.pdf`): 이 형상 5건이 전부 정본보다
/// `+2.88 .. +3.67px` 위였고, 선언 `outMargin.top` 283HU(3.77px)에서 괘선
/// stroke/2(0.32px)를 뺀 값과 같다.
///
/// 오른쪽·가운데 정렬과 글줄 참여(`treat_as_char`) 표는 실측 근거가 없어 열지 않는다.
/// [hwpx-cowork] 2026-11-27 R8T4: 글 없는 host 의 전폭 어울림 표는 조각마다 바깥 위 여백을 이미 연다 — 예산은
/// `budget.rs` 의 `empty_square_outer_top`(이어진 조각 host 간격)·host 간격(`host_spacing::resolve`, 첫 조각), 그리기는 빈 host
/// 어울림 자리(`empty_square_host_geometry`·#7287 폴백). R8T3 의 옆 조각 없는 어울림 갈래(`column_rowbreak_fragment_opens_outer_top`·
/// `partial_rowbreak_fragment_spacing_px`)가 그 위에 한 번 더 열어 이어진 조각 표 상자가 +283 내려갔다 — 한/글 2022 회귀 20261104
/// W 본문·다단 tbl margin SQUARE straddle empty 생성본(W-016b2c73e273·W-921d35197894·W-c7e48afe01aa·W-ffa9426f95d6): 1쪽 조각
/// 위끝 136(엔진 139.8)·아래끝 381(384.7). 차지 상자의 여백은 한 번 — 그 두 갈래는 이 꼴의 위 여백을 빼고 맡는다(이어진 조각의 아래
/// 여백은 `partial_rowbreak_fragment_spacing_px` 가 남겨 다음 문단 18931 — 종전에는 위 여백 두 번으로 우연히 맞았다).
pub(crate) fn empty_square_host_owns_fragment_outer_top(host: &Paragraph, table: &Table) -> bool {
    square_float_outer_margin_top_hu(table).is_some()
        && !host.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}')
}

pub(crate) fn square_float_outer_margin_top_hu(table: &Table) -> Option<i32> {
    if !matches!(table.layout_text_wrap(), TextWrap::Square) // [hwpx-cowork] 2026-11-04 표 TIGHT/THROUGH = SQUARE
        || table.common.treat_as_char
        || !matches!(table.common.vert_rel_to, VertRelTo::Para)
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || !matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
        || table.outer_margin_top <= 0
    {
        return None;
    }
    Some(i32::from(table.outer_margin_top))
}

/// [hwpx-cowork] A zero-width saved Square host is covered by its table.
/// Admit the physical frame only when its saved successor independently closes
/// offset + outer margins + declared table height in the same source frame.
/// Hancom offset/margin probes each move the border by their own delta; the
/// invisible host's paragraph-after/line-spacing are not a second trailing band.
pub(crate) fn stored_square_absorbed_host_insets_hu(
    stored_layout: bool,
    para: &Paragraph,
    table: &Table,
    next: Option<&Paragraph>,
    has_heading: bool,
) -> Option<(i32, i32)> {
    use crate::model::paragraph::{ColumnBreakType, LineSeg};
    if !stored_layout || has_heading || para.stored_text_partition_is_dirty()
        || para_has_non_whitespace_text(para) || para.controls.len() != 1
        || para.line_segs.len() != 1 || table.common.treat_as_char
        || !matches!(table.layout_text_wrap(), TextWrap::Square)
        || !matches!(table.common.vert_rel_to, VertRelTo::Para)
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || table.caption.is_some() || signed_hwpunit(table.common.vertical_offset) < 0
    { return None; }
    let host = &para.line_segs[0];
    let next = next?;
    let successor = next.line_segs.first()?;
    if host.segment_width != 0 || !matches!(next.column_type, ColumnBreakType::None)
        || next.stored_text_partition_is_dirty()
        || [host, successor].iter().any(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0)
    { return None; }
    let before = signed_hwpunit(table.common.vertical_offset)
        .checked_add(i32::from(table.outer_margin_top))?;
    let after = i32::from(table.outer_margin_bottom);
    let physical = i64::from(before) + i64::from(table.common.height) + i64::from(after);
    (i64::from(successor.vertical_pos) - i64::from(host.vertical_pos) == physical)
        .then_some((before, after))
}

pub(crate) fn topbottom_float_outer_margin_left_hu(table: &Table) -> Option<i32> {
    if !matches!(table.common.text_wrap, TextWrap::TopAndBottom)
        || table.common.treat_as_char
        || !matches!(
            table.common.horz_rel_to,
            HorzRelTo::Para | HorzRelTo::Column
        )
        || !matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
        || table.outer_margin_left <= 0
    {
        return None;
    }
    Some(i32::from(table.outer_margin_left))
}

/// [hwpx-cowork] 단 기준 왼쪽 정렬 **어울림(Square·Tight·Through)** 표의 왼쪽 바깥 여백 (HU).
///
/// 자리차지 표(`topbottom_float_outer_margin_left_hu`)와 같이 한/글은 단 왼끝 + 바깥 왼쪽 여백 +
/// 오프셋에 표를 둔다 — 배치 방식과 무관한 같은 식이다(vendor/README 72 의 칸·글상자 실측과 같은 규칙).
/// 한/글 2022 쪽 그림: 조판 회귀 B 본문 어울림 표 바깥 여백 283 사례(빈·공백 앵커 문단) 표 왼끝 117px
/// = 113.4 + 3.8, 실문서A `<표 10>`(단·왼쪽, 바깥 여백 283) 155px = 151.2 + 3.8.
/// 문단 기준은 `para_relative_left_aligned_outer_margin_left_hu` 가 맡는다.
pub(crate) fn square_column_left_outer_margin_left_hu(table: &Table) -> Option<i32> {
    if !matches!(
        table.common.text_wrap,
        TextWrap::Square | TextWrap::Tight | TextWrap::Through
    ) || table.common.treat_as_char
        || !matches!(table.common.horz_rel_to, HorzRelTo::Column)
        || !matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
        || table.outer_margin_left <= 0
    {
        return None;
    }
    Some(i32::from(table.outer_margin_left))
}

/// 오른쪽 정렬 자리차지 표는 기준 영역의 오른끝에서 바깥여백 상자를 닫는다.
/// 본문/단 기준의 동일 정렬 계약이며 글줄 참여·어울림·가운데 정렬은 별도다.
pub(crate) fn topbottom_float_outer_margin_right_hu(table: &Table) -> Option<i32> {
    if table.common.treat_as_char
        || table.common.text_wrap != TextWrap::TopAndBottom
        || !matches!(
            table.common.horz_rel_to,
            HorzRelTo::Para | HorzRelTo::Column
        )
        || !matches!(
            table.common.horz_align,
            HorzAlign::Right | HorzAlign::Outside
        )
        || table.outer_margin_right <= 0
    {
        return None;
    }
    Some(i32::from(table.outer_margin_right))
}

/// [#6378] 원본 HWPX 단 기준 RowBreak 자리차지 표의 사방 균등 outMargin (HU).
///
/// `hwp5_stored_pagination_layout` 이 꺼진 원본 HWPX 는 native HWP5 빈-host
/// RowBreak helper(`native_empty_host_physical_outer_box_paint_inset`)가 표
/// 원점에 싣는 바깥 여백을 주지 않는다. 같은 문서 HWP 경로(`tac-img-02`)는
/// 1mm(283HU) 안쪽에 둔다. HWPX XML `pageBreak="CELL"` 도 이 픽스처에서는
/// IR `RowBreak` 로 들어온다. 모든 원본 HWPX 표·연속 block 표(#1133)에
/// 더하면 간격이 3.8px 줄고 글자 겹침 기준선이 커지므로, native helper 와
/// 같은 형상만 연다: 비-TAC TopAndBottom(vert=문단), 단·왼쪽, RowBreak,
/// 하나 이상의 행·1열, 사방 균등 양의 outMargin, 오프셋 0. 단일 셀도
/// 같은 바깥 상자를 쓰므로 행 수는 상단 여백을 없앨 근거가 아니다.
/// [hwpx-cowork] 2026-12-01 ③ T-tb-margin: `vertical_offset_hu` = 조판이 쓰는 세로 오프셋(vertical_offset — `object_alignment::vertical_offset_hu`).
/// 문단 기준·본문 제한 표의 음수 저장값은 0 으로 읽힌 값이라 오프셋 0 표와 같은 갈래다(한/글 2022 개체 기록 mwoip342183149 구역 3
/// 표 804: vertOffset −99 → 상자 위끝 = 문단 위 + 바깥 위 여백 283, 오프셋 0 인 표 729 와 같음).
pub(crate) fn original_hwpx_column_rowbreak_equal_outer_margin_hu(
    original_hwpx: bool,
    table: &Table,
    vertical_offset_hu: i32,
) -> Option<i32> {
    let declared_height = signed_hwpunit(table.common.height);
    if !original_hwpx
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || !matches!(table.common.horz_rel_to, HorzRelTo::Column)
        || !matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
        || signed_hwpunit(table.common.horizontal_offset) != 0
        || vertical_offset_hu != 0
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || table.row_count == 0
        || table.col_count != 1
        || table.cells.len() != usize::from(table.row_count)
        || !table.cells.iter().enumerate().all(|(row, cell)| {
            cell.row == row as u16 && cell.col == 0 && cell.row_span == 1 && cell.col_span == 1
        })
        || signed_hwpunit(table.common.width) <= 0
        || declared_height <= 0
        || table.outer_margin_left <= 0
        || table.outer_margin_right <= 0
        || table.outer_margin_top <= 0
        || table.outer_margin_bottom <= 0
        || table.outer_margin_left != table.outer_margin_right
        || table.outer_margin_left != table.outer_margin_top
        || table.outer_margin_left != table.outer_margin_bottom
        || table.caption.is_some()
    {
        return None;
    }
    Some(i32::from(table.outer_margin_left))
}

/// [#5870] 빈 host 자리차지 float 의 저장 사다리가 **물리 공식과 정확히 일치**하는지 —
/// `next.vpos - host.vpos == v_off + outer_top + 선언높이 + outer_bottom` (±2HU) — 를
/// 검증하고, 일치하면 흐름에 더 계상해야 할 여분(`v_off + outer_top + outer_bottom`, HU)을
/// 돌려준다. 한글은 이 형상의 흐름을 그 합만큼 전진시키는데(10645 [별지 제11호서식]
/// 40쪽: 저장 델타 8413 = 1840+140+6293+140 정확 일치), rhwp 의 일반 빈-앵커 계약은
/// 표 높이만 전진시켜 다음 float 가 위로 올라와 겹쳤다(19.7px). 광역 "빈 host 에
/// v_off+outer 가산"은 #2097 이 반증했으므로(82802 pi75 는 outer 를 한 번만 담아 저장 —
/// 이 등식에 걸리지 않는다) 문단 단위 저장 증거를 게이트로 쓴다.
///
/// 추가 조임 두 겹 — ① RowBreak 표 제외: 빈-host RowBreak 는 별도 저장 계약군
/// (#2439·#3931·#3820 rowbreak tail 등)이 흐름·조각을 이미 다뤄 이중 계상이 된다
/// (r 게이트 실측: 3931×3·3930·3820·5699·5801·3565 회귀). ② 호출부는 **다음 문단도
/// 빈 float 표 앵커**일 때만 발동한다 — 이 결함의 실증상이 float 뒤 float 겹침이고,
/// 후속이 텍스트면 저장 vpos 재고정으로 어차피 무결하다. 나머지 구조 조건(빈 host·
/// 단일 표·비합성 lineseg·프로파일)도 호출부가 확인한다.
pub(crate) fn empty_host_physical_ladder_extras_hu(
    table: &Table,
    host_vpos: i32,
    next_vpos: i32,
) -> Option<i64> {
    if matches!(table.layout_page_break(), TablePageBreak::RowBreak) {
        return None;
    }
    let extras = i64::from(signed_hwpunit(table.common.vertical_offset).max(0))
        + i64::from(table.outer_margin_top)
        + i64::from(table.outer_margin_bottom);
    if extras <= 0 {
        return None;
    }
    let stored_delta = i64::from(next_vpos) - i64::from(host_vpos);
    let physical_delta = extras + i64::from(table.common.height.min(i32::MAX as u32));
    ((stored_delta - physical_delta).abs() <= 2).then_some(extras)
}

/// [#3931] native HWP5 다행 RowBreak 표가 cell 내부 저장 page reset을 갖고,
/// 후속 source 문단도 host anchor 위로 되감기는 빈-host 형상인지 판별한다.
///
/// 반환값은 host의 저장 line advance다. 첫 fragment를 앞선 표 바로 뒤에 그릴 때
/// layout cursor에 남은 이전 host trailing margin이 이 advance 이내면 회수할 수
/// 있다는 구조 증거로 사용한다.
pub(crate) fn native_multirow_internal_reset_rowbreak_anchor_advance_hu(
    native_hwp5_layout: bool,
    para: &Paragraph,
    table: &Table,
    next_para: Option<&Paragraph>,
) -> Option<i32> {
    let has_non_whitespace_text = |paragraph: &Paragraph| {
        paragraph
            .text
            .chars()
            .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace())
    };
    if !native_hwp5_layout
        || table.row_count <= 1
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || has_non_whitespace_text(para)
        || para
            .controls
            .iter()
            .filter(|control| matches!(control, Control::Table(_)))
            .count()
            != 1
    {
        return None;
    }

    let host_seg = para.line_segs.iter().find(|seg| {
        seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            && seg.line_height > 0
    })?;
    let next_seg = next_para?
        .line_segs
        .iter()
        .find(|seg| seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)?;
    if next_seg.vertical_pos >= host_seg.vertical_pos {
        return None;
    }

    let has_internal_reset = table.cells.iter().any(|cell| {
        let mut previous_vpos = None;
        for cell_para in &cell.paragraphs {
            for seg in cell_para.line_segs.iter().filter(|seg| {
                seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            }) {
                if previous_vpos.is_some_and(|previous| previous > 0 && seg.vertical_pos <= 0) {
                    return true;
                }
                previous_vpos = Some(seg.vertical_pos);
            }
        }
        false
    });
    if !has_internal_reset {
        return None;
    }

    let advance = host_seg.line_height + host_seg.line_spacing.max(0);
    (advance > 0).then_some(advance)
}

/// Native HWP5가 빈 host의 저장 LINE_SEG 사다리에 표의 outer box 전체를 기록한
/// 경우만 paint origin에 outer-left/top을 복원한다.
///
/// 모든 empty-host 표에 outer margin을 더하는 규칙은 #2097 실물과 충돌한다. 이
/// helper는 표 높이와 위·아래 outer margin의 합이 다음 실제 저장 vpos와 정확히
/// 일치하는 단일 whole-table 형상만 식별한다. Pagination/flow는 이미 이 outer box를
/// 예약하므로 caller는 paint subtree만 이동해야 한다.
pub(crate) fn native_empty_host_physical_outer_box_paint_inset(
    native_hwp5_layout: bool,
    para: &Paragraph,
    table: &Table,
    next_para: Option<&Paragraph>,
) -> bool {
    let has_non_whitespace_text = |paragraph: &Paragraph| {
        paragraph
            .text
            .chars()
            .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace())
    };
    let declared_height = signed_hwpunit(table.common.height);
    if !native_hwp5_layout
        || has_non_whitespace_text(para)
        || para.controls.len() != 1
        || !matches!(para.controls.first(), Some(Control::Table(_)))
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || !matches!(table.common.horz_rel_to, HorzRelTo::Column)
        || !matches!(table.common.horz_align, HorzAlign::Left)
        || signed_hwpunit(table.common.horizontal_offset) != 0
        || signed_hwpunit(table.common.vertical_offset) != 0
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || table.row_count <= 1
        || table.col_count != 1
        || table.cells.len() != usize::from(table.row_count)
        || !table.cells.iter().enumerate().all(|(row, cell)| {
            cell.row == row as u16
                && cell.col == 0
                && cell.row_span == 1
                && cell.col_span == 1
        })
        || signed_hwpunit(table.common.width) <= 0
        || declared_height <= 0
        || table.outer_margin_left <= 0
        || table.outer_margin_right <= 0
        || table.outer_margin_top <= 0
        || table.outer_margin_bottom <= 0
        // 저장 vpos 사다리는 세로 outer box만 직접 증명한다. p120처럼 네 방향
        // margin이 같은 경우에만 그 증거를 수평 paint inset까지 확장한다.
        || table.outer_margin_left != table.outer_margin_right
        || table.outer_margin_left != table.outer_margin_top
        || table.outer_margin_left != table.outer_margin_bottom
        || table.caption.is_some()
        || next_para.is_some_and(|next| has_non_whitespace_text(next) || !next.controls.is_empty())
    {
        return false;
    }

    fn stored_seg(paragraph: &Paragraph) -> Option<&crate::model::paragraph::LineSeg> {
        paragraph.line_segs.iter().find(|seg| {
            seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                && seg.line_height > 0
        })
    }
    let Some(host_seg) = stored_seg(para) else {
        return false;
    };
    let Some(next_seg) = next_para.and_then(stored_seg) else {
        return false;
    };
    let stored_advance = i64::from(next_seg.vertical_pos) - i64::from(host_seg.vertical_pos);
    let physical_outer_height = i64::from(declared_height)
        + i64::from(table.outer_margin_top)
        + i64::from(table.outer_margin_bottom);
    stored_advance > 0 && (stored_advance - physical_outer_height).abs() <= 1
}

/// Paint-only geometry for the narrow native-HWP5 stored-reset table fragment contract.
///
/// These 1x1 RowBreak tables store the first physical fragment height in
/// `CommonObjAttr::height`, then restart the cell LINE_SEG ladder at `vpos=0` in the next
/// paragraph.  The paginator deliberately keeps its composed trailing line spacing for flow
/// ownership, but the painted first-fragment frame must stop at the stored height.  Both physical
/// fragments also paint inside the equal four-way outer margin already reserved by flow.
///
/// Callers must use this result only to change the paint subtree.  It is not a pagination or flow
/// height contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct NativeStoredResetFragmentPaintGeometry {
    pub(crate) outer_top_hu: i32,
    /// `Some` only for the first fragment.  A successor receives the same origin inset but keeps
    /// its measured fragment height.
    pub(crate) first_fragment_height_hu: Option<i32>,
}

/// Recognize one physical fragment of a native-HWP5 1x1 stored-reset RowBreak table.
///
/// The predicate intentionally contains no paragraph, table, or fixture identifier.  In
/// particular, the declared head height must be independently proven by the last stored line
/// before the cross-paragraph rewind plus the effective vertical cell padding.  The fragment cut
/// must then meet that exact rewind boundary.
pub(crate) fn native_hwp5_stored_reset_fragment_paint_geometry(
    native_hwp5_layout: bool,
    host_para: &Paragraph,
    table: &Table,
    is_continuation: bool,
    start_cut: &[usize],
    end_cut: &[usize],
) -> Option<NativeStoredResetFragmentPaintGeometry> {
    let has_non_whitespace_text = |paragraph: &Paragraph| {
        paragraph
            .text
            .chars()
            .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace())
    };
    let cell = table.cells.first()?;
    let declared_height_hu = signed_hwpunit(table.common.height);
    if !native_hwp5_layout
        || has_non_whitespace_text(host_para)
        || host_para.controls.len() != 1
        || !matches!(host_para.controls.first(), Some(Control::Table(_)))
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || !matches!(table.common.layout_vert_align(), VertAlign::Top)
        || !matches!(table.common.horz_rel_to, HorzRelTo::Column)
        || !matches!(table.common.horz_align, HorzAlign::Left)
        || signed_hwpunit(table.common.horizontal_offset) != 0
        || signed_hwpunit(table.common.vertical_offset) != 0
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || table.row_count != 1
        || table.col_count != 1
        || table.cells.len() != 1
        || cell.row != 0
        || cell.col != 0
        || cell.row_span != 1
        || cell.col_span != 1
        || signed_hwpunit(table.common.width) <= 0
        || declared_height_hu <= 0
        || table.caption.is_some()
        || table.outer_margin_left <= 0
        || table.outer_margin_right <= 0
        || table.outer_margin_top <= 0
        || table.outer_margin_bottom <= 0
        || table.outer_margin_left != table.outer_margin_right
        || table.outer_margin_left != table.outer_margin_top
        || table.outer_margin_left != table.outer_margin_bottom
    {
        return None;
    }

    let effective_padding = cell.effective_padding(&table.padding);
    if effective_padding.top < 0 || effective_padding.bottom < 0 {
        return None;
    }

    // Count only real stored text lines.  A composed atom/spacer makes the count diverge from the
    // RowCut and is therefore rejected by the exact fragment-boundary check below.
    let mut previous: Option<(usize, &crate::model::paragraph::LineSeg)> = None;
    let mut stored_lines_before = 0usize;
    let mut reset_witness = None;
    'paragraphs: for (para_index, paragraph) in cell.paragraphs.iter().enumerate() {
        for seg in paragraph.line_segs.iter().filter(|seg| {
            seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                && seg.text_height > 0
        }) {
            if let Some((previous_para_index, previous_seg)) = previous {
                if previous_para_index != para_index
                    && previous_seg.vertical_pos > 0
                    && seg.vertical_pos == 0
                {
                    reset_witness = Some((stored_lines_before, previous_seg));
                    break 'paragraphs;
                }
            }
            stored_lines_before += 1;
            previous = Some((para_index, seg));
        }
    }
    let (reset_unit_end, previous_seg) = reset_witness?;
    let stored_head_height_hu = i64::from(previous_seg.vertical_pos)
        + i64::from(previous_seg.text_height)
        + i64::from(effective_padding.top)
        + i64::from(effective_padding.bottom);
    if (stored_head_height_hu - i64::from(declared_height_hu)).abs() > 1 {
        return None;
    }

    let is_first_fragment = !is_continuation
        && start_cut.is_empty()
        && end_cut.len() == 1
        && end_cut[0] == reset_unit_end;
    let is_final_successor = is_continuation
        && start_cut.len() == 1
        && start_cut[0] == reset_unit_end
        && end_cut.is_empty();
    if !is_first_fragment && !is_final_successor {
        return None;
    }

    Some(NativeStoredResetFragmentPaintGeometry {
        outer_top_hu: i32::from(table.outer_margin_top),
        first_fragment_height_hu: is_first_fragment.then_some(declared_height_hu),
    })
}

/// [Task #1658 v3] 페이지 하단 고정(vert=쪽·valign=Bottom) 자리차지 개체 (결재/서명 틀).
/// 한글은 이를 본문 하단에 절대배치(겹침 허용)하고 본문 텍스트를 그 위까지만 흐르게
/// 한다(하단 배타 영역) — 문서순 flow 소비 대상이 아니다. #1653 RCA 패턴 B.
pub(crate) fn is_page_bottom_fixed_float(common: &CommonObjAttr) -> bool {
    !common.treat_as_char
        && matches!(common.text_wrap, TextWrap::TopAndBottom)
        && matches!(common.vert_rel_to, VertRelTo::Page)
        && matches!(common.layout_vert_align(), VertAlign::Bottom)
}

/// Horizontal reference data used by float placement and table layout.
#[derive(Debug, Clone, Copy)]
pub(crate) struct FloatPlacementContext {
    pub col_area: LayoutRect,
    pub body_area: Option<LayoutRect>,
    pub paper_width: Option<f64>,
    pub host_margin_left: f64,
    pub host_margin_right: f64,
}

impl FloatPlacementContext {
    pub(crate) fn new(col_area: LayoutRect) -> Self {
        Self {
            col_area,
            body_area: None,
            paper_width: None,
            host_margin_left: 0.0,
            host_margin_right: 0.0,
        }
    }

    pub(crate) fn with_body_area(mut self, body_area: LayoutRect) -> Self {
        self.body_area = Some(body_area);
        self
    }

    pub(crate) fn with_paper_width(mut self, paper_width: f64) -> Self {
        self.paper_width = Some(paper_width);
        self
    }

    pub(crate) fn with_host_margins(mut self, left: f64, right: f64) -> Self {
        self.host_margin_left = left;
        self.host_margin_right = right;
        self
    }
}

/// Compute the same depth-0 horizontal range used by table layout.
pub(crate) fn horizontal_range(
    common: &CommonObjAttr,
    width_px: f64,
    ctx: FloatPlacementContext,
    dpi: f64,
) -> (f64, f64) {
    let h_offset = hwpunit_to_px(signed_hwpunit(common.horizontal_offset), dpi);
    let col_area = ctx.col_area;
    let (ref_x, ref_w) = match common.horz_rel_to {
        HorzRelTo::Paper => {
            let fallback_paper_w = if width_px > col_area.width {
                col_area.x * 2.0 + width_px
            } else {
                col_area.x * 2.0 + col_area.width
            };
            let paper_w = ctx.paper_width.unwrap_or(fallback_paper_w);
            (0.0, paper_w)
        }
        HorzRelTo::Page => ctx
            .body_area
            .filter(|body| body.width > 0.0)
            .map(|body| (body.x, body.width))
            .unwrap_or((col_area.x, col_area.width)),
        HorzRelTo::Para => (
            col_area.x + ctx.host_margin_left,
            col_area.width - ctx.host_margin_left,
        ),
        HorzRelTo::Column => (col_area.x, col_area.width),
    };

    // [hwpx-cowork] INSIDE/OUTSIDE 는 지금 쪽(홀짝)의 왼쪽/오른쪽으로 푼 뒤 0.9.0 정렬식에 넘긴다.
    let x = crate::renderer::object_alignment::aligned_horizontal_origin(
        ref_x,
        ref_w,
        width_px,
        effective_horz_align(common.horz_align),
        h_offset,
    ) + overlay_outer_frame::overlay_outer_margin_left_hu(common)
        .map(|margin| hwpunit_to_px(margin, dpi))
        .unwrap_or(0.0);
    (x, x + width_px.max(0.0))
}

/// A placed float lane in page/column-relative coordinates.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct FloatLane {
    /// Control identity within the paragraph owning this lane set.
    pub control_index: Option<usize>,
    pub x_start: f64,
    pub x_end: f64,
    pub bottom: f64,
}

impl FloatLane {
    fn overlaps_x(&self, x_start: f64, x_end: f64) -> bool {
        ranges_overlap(self.x_start, self.x_end, x_start, x_end)
    }
}

/// Tracks bottom reservations for horizontally independent float lanes.
#[derive(Debug, Default, Clone)]
pub(crate) struct FloatLaneSet {
    lanes: Vec<FloatLane>,
}

impl FloatLaneSet {
    pub(crate) fn new() -> Self {
        Self { lanes: Vec::new() }
    }

    pub(crate) fn clear(&mut self) {
        self.lanes.clear();
    }

    pub(crate) fn lanes(&self) -> &[FloatLane] {
        &self.lanes
    }

    pub(crate) fn pushed_top(&self, x_start: f64, x_end: f64, raw_top: f64) -> f64 {
        self.lanes
            .iter()
            .filter(|lane| lane.overlaps_x(x_start, x_end))
            .fold(raw_top, |top, lane| top.max(lane.bottom))
    }

    pub(crate) fn place(
        &mut self,
        control_index: Option<usize>,
        x_start: f64,
        x_end: f64,
        raw_top: f64,
        height: f64,
    ) -> FloatLane {
        let top = self.pushed_top(x_start, x_end, raw_top);
        let lane = FloatLane {
            control_index,
            x_start,
            x_end,
            bottom: top + height.max(0.0),
        };
        self.lanes.push(lane);
        lane
    }

    pub(crate) fn max_bottom(&self) -> f64 {
        self.lanes
            .iter()
            .map(|lane| lane.bottom)
            .fold(0.0, f64::max)
    }
}

pub(crate) fn ranges_overlap(a_start: f64, a_end: f64, b_start: f64, b_end: f64) -> bool {
    let a0 = a_start.min(a_end);
    let a1 = a_start.max(a_end);
    let b0 = b_start.min(b_end);
    let b1 = b_start.max(b_end);
    a0 < b1 && b0 < a1
}

/// [#6143] 문단 기준 양수 오프셋이 **쪽 경계에서 이미 소진**됐는지 판정한다.
///
/// 오프셋의 기준점은 앵커 문단이 놓인 자리다. 저장 사다리가 준 앵커 자리에 오프셋을
/// 얹었을 때 표 상단이 이 쪽 바닥에서 최소 조각(`MIN_FRAGMENT_KEEP_PX`)도 남기지 못하는
/// 자리에 떨어진다면, 그 자리는 **앞 쪽 바닥**이고 오프셋은 거기서 이미 쓰였다. 그런
/// 조각을 이 쪽 최상단에서 다시 오프셋만큼 밀면 쪽 상단에 빈 띠가 생기고, 그만큼 조각이
/// 짧아져 표가 한 쪽 더 갈라진다(156555538 9쪽: 앵커 vpos=32514(433.5px) + off=41592
/// (554.6px) = 988.1px 로 가용 990.3px 의 바닥. 한글 17쪽 ↔ rhwp 18쪽).
///
/// 반대로 앵커 자리 + 오프셋이 쪽 안에 여유 있게 들어가면 그 오프셋은 이 쪽에서 유효한
/// 통상적인 미세 이동이므로 그대로 둔다(1342000 교육부 맵 p25: 200.0 + 10.0 ≪ 585.9).
///
/// [#8105] 첫 조각이 시작하려면 최소 조각(25px)뿐 아니라 나눌 수 없는 0행 전체가 들어가야
/// 한다. `hwpx_sample2.hwp` 표 `pi=69` 는 앵커 1016.48 + 오프셋 4.0 뒤에 26.4px 가 남지만
/// 0행(한 줄, 선언 28.41px)이 들어가지 않아 한/글 2024 는 표를 6쪽에서 오프셋 없이 연다 —
/// 저장 첫 프레임 1038.01px 와 PDF 첫 조각 1037.88px 가 본문 아래 닫는 선 − (본문 위 + 바깥
/// 위 여백) 이다. 오프셋을 그대로 물면 첫 조각이 4px 짧아져 그 몫이 다음 조각으로 넘어간다.
pub(crate) fn para_offset_consumed_by_page_break(
    para: &Paragraph,
    table: &Table,
    available_height: f64,
    dpi: f64,
) -> bool {
    /// 오프셋을 적용한 자리에 이만큼도 안 남으면 그 자리에서는 조각이 시작될 수 없다.
    const MIN_FRAGMENT_KEEP_PX: f64 = 25.0;

    let common = &table.common;
    if common.treat_as_char || !matches!(common.vert_rel_to, VertRelTo::Para) {
        return false;
    }
    let offset = signed_hwpunit(common.vertical_offset);
    if offset <= 0 {
        return false;
    }
    if !available_height.is_finite() || available_height <= 0.0 {
        return false;
    }
    // [hwpx-cowork] 2026-12-07: 이 판정은 원본 파일의 저장 사다리(`vertical_pos`)가 앞 쪽 바닥을 증언할 때만
    // 유효하다. 합성 `line_segs`(`TAG_IMPLEMENTATION_PROPERTY`)는 구역 전체 누적 vpos 를 담아 쪽 나누기 뒤
    // 문단에서 `anchor_top >= available_height` 로 오판해 첫 조각의 양수 `vertOffset` 을 예산·그리기 모두에서
    //
    if crate::renderer::para_has_no_stored_line_segs(para) {
        return false;
    }
    let anchor_top = para
        .line_segs
        .first()
        .map(|seg| hwpunit_to_px(seg.vertical_pos, dpi))
        .unwrap_or(0.0);
    // 0행 칸이 모두 한 줄 이하면 그 행은 가를 수 없다 — 첫 조각은 행 전체를 담아야 한다.
    let first_row_cells = || {
        table
            .cells
            .iter()
            .filter(|cell| cell.row == 0 && cell.row_span <= 1)
    };
    let unsplittable_first_row = first_row_cells().next().is_some()
        && first_row_cells().all(|cell| {
            cell.paragraphs.len() <= 1
                && cell.paragraphs.iter().all(|para| para.line_segs.len() <= 1)
        });
    let entry_need = if unsplittable_first_row {
        first_row_cells()
            .map(|cell| hwpunit_to_px(cell.height as i32, dpi))
            .fold(MIN_FRAGMENT_KEEP_PX, f64::max)
    } else {
        MIN_FRAGMENT_KEEP_PX
    };
    anchor_top + hwpunit_to_px(offset, dpi) + entry_need >= available_height
}

// [hwpx-cowork] upstream v0.9.2 #9412·#9365: 저장 줄 없는 칸의 그림 여러 개.
// 한/글 (cell_negative_offset_stack grid2x2·row3-mixed): 그런 칸은 #7333 처럼 그림 흐름 높이를
// 모두 더하지 않는다 — 그림 띠 + 그 아래 빈 앵커 줄(문단 글자 크기) + 안 여백이 행 높이다
// (grid2x2 표 높이 한/글 34016, 더하면 45638; row3-mixed 한/글 29628 = 그림 2단 + 앵커 줄 1000 + 여백 282).
// 저장 줄이 있는 같은 꼴은 #7333(한컴이 보존한 줄 차례)을 그대로 쓴다.
/// 글자처럼 취급한 쪽 나눔(RowBreak) 표에서 저장 줄 없는 빈 문단 하나가 문단 기준 자리차지
/// 그림을 둘 이상 앵커한 칸. 행 높이 측정과 칸 세로 정렬이 같은 판정을 쓴다.
pub(crate) fn unstored_multi_flow_picture_cell(
    table: &Table,
    cell: &crate::model::table::Cell,
) -> bool {
    table.common.treat_as_char
        && matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        && cell.paragraphs.len() == 1
        && cell.paragraphs[0].text.trim().is_empty()
        && crate::renderer::para_has_no_stored_line_segs(&cell.paragraphs[0])
        && cell.paragraphs[0]
            .controls
            .iter()
            .filter(|control| {
                matches!(control, Control::Picture(picture)
                    if !picture.common.treat_as_char
                        && picture.common.flow_with_text
                        && matches!(picture.common.text_wrap, TextWrap::TopAndBottom)
                        && matches!(picture.common.vert_rel_to, VertRelTo::Para))
            })
            .count()
            >= 2
}

/// 그림 띠 아래 빈 앵커 줄 높이(px): 400HU 자리 줄이 아니라 그 문단 글자 크기의 줄이다.
pub(crate) fn unstored_anchor_line_px(
    para: &Paragraph,
    styles: &super::style_resolver::ResolvedStyleSet,
) -> Option<f64> {
    para.char_shape_id_at(0)
        .or_else(|| para.char_shapes.first().map(|shape| shape.char_shape_id))
        .and_then(|id| styles.char_styles.get(id as usize))
        .map(|style| style.font_size)
        .filter(|size| *size > 0.0)
}

/// [#8737] 셀 내용의 저장 끝(마지막 문단 마지막 줄의 vpos + 줄 높이, HWPUNIT).
/// 한/글은 셀 세로 정렬을 이 내용 묶음(자리차지 그림 + 그에 밀린 줄 포함)에 적용한다.
pub(crate) fn stored_cell_content_extent_hu(paragraphs: &[Paragraph]) -> Option<i32> {
    let last = paragraphs.last()?.line_segs.last()?;
    last.vertical_pos.checked_add(last.line_height)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::paragraph::LineSeg;
    use crate::model::shape::{HorzAlign, HorzRelTo, VertAlign};
    use crate::model::table::Cell;
    use crate::renderer::layout_frame::FrameExclusionPolicy;

    fn base_common() -> CommonObjAttr {
        CommonObjAttr {
            text_wrap: TextWrap::TopAndBottom,
            vert_rel_to: VertRelTo::Para,
            horz_rel_to: HorzRelTo::Column,
            horz_align: HorzAlign::Left,
            ..Default::default()
        }
    }

    fn supported_picture(flow: TextFlow) -> Picture {
        Picture {
            common: CommonObjAttr {
                width: 300,
                height: 200,
                text_wrap: TextWrap::Square,
                text_flow: flow,
                vert_rel_to: VertRelTo::Para,
                vert_align: VertAlign::Top,
                horz_rel_to: HorzRelTo::Column,
                horz_align: HorzAlign::Left,
                ..Default::default()
            },
            ..Default::default()
        }
    }

    /// [hwpx-cowork] 2026-11-26 R6A: 그릇(표 칸) 안 쪽·종이 기준 자리차지 개체만 고르고(문단 기준·글자처럼·어울림은 빠짐, 네 겹까지),
    /// 띠는 본문 위 + 높이 + 바깥 위·아래 여백 — 한/글 2022 기록 regression-20261103 A-149b4b3521b2(칸 안 쪽 위 그림 12000×6000 → 본문
    /// 첫 줄 6000).
    #[test]
    fn nested_escaped_page_objects_pick_only_page_topbottom_and_band_from_body_top() {
        use crate::model::paragraph::Paragraph;
        use crate::model::table::Table;
        let picture = |vert: VertRelTo, wrap: TextWrap, tac: bool| {
            Control::Picture(Box::new(Picture {
                common: CommonObjAttr {
                    width: 12000,
                    height: 6000,
                    text_wrap: wrap,
                    vert_rel_to: vert,
                    vert_align: VertAlign::Top,
                    horz_rel_to: HorzRelTo::Column,
                    horz_align: HorzAlign::Left,
                    treat_as_char: tac,
                    ..Default::default()
                },
                ..Default::default()
            }))
        };
        let table_with = |controls: Vec<Control>| {
            Control::Table(Box::new(Table {
                cells: vec![Cell {
                    paragraphs: vec![Paragraph { controls, ..Default::default() }],
                    ..Default::default()
                }],
                ..Default::default()
            }))
        };
        let table = table_with(vec![
            picture(VertRelTo::Page, TextWrap::TopAndBottom, false),
            picture(VertRelTo::Para, TextWrap::TopAndBottom, false),
            picture(VertRelTo::Page, TextWrap::TopAndBottom, true),
            picture(VertRelTo::Paper, TextWrap::Square, false),
            picture(VertRelTo::Paper, TextWrap::TopAndBottom, false),
        ]);
        let found = nested_escaped_page_objects(&table);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].vert_rel_to, VertRelTo::Page);
        assert_eq!(found[1].vert_rel_to, VertRelTo::Paper);
        // 그릇 자신(최상위)은 고르지 않는다.
        assert!(nested_escaped_page_objects(&picture(VertRelTo::Page, TextWrap::TopAndBottom, false)).is_empty());
        // 다섯 겹째부터는 보지 않는다(네 겹까지).
        let mut deep = picture(VertRelTo::Page, TextWrap::TopAndBottom, false);
        for _ in 0..5 {
            deep = table_with(vec![deep]);
        }
        assert!(nested_escaped_page_objects(&deep).is_empty());

        let dpi = 96.0;
        let px = |hu: i32| hwpunit_to_px(hu, dpi);
        let body = LayoutRect { x: px(8504), y: px(9920), width: px(42520), height: px(65762) };
        let paper = LayoutRect { x: 0.0, y: 0.0, width: px(59528), height: px(84186) };
        let (top, bottom) = nested_escaped_page_band(found[0], &body, &body, &paper, dpi).expect("단과 가로로 겹침");
        assert!((top - body.y).abs() < 1e-6 && (bottom - (body.y + px(6000))).abs() < 1e-6);
        // 단과 가로로 겹치지 않으면 띠가 없다(가로 오프셋 70000 → 본문 오른쪽 밖).
        let mut far = found[0].clone();
        far.horizontal_offset = 70000;
        assert!(nested_escaped_page_band(&far, &body, &body, &paper, dpi).is_none());
    }

    #[test]
    fn picture_exclusion_maps_only_recovered_side_wrap_flows() {
        let both_sides = resolve_picture_exclusion(
            &supported_picture(TextFlow::BothSides),
            0..1_000,
            0..1_000,
            50,
            PaperOrigin::default(),
        )
        .expect("BothSides is represented by the physical row frame");
        assert_eq!(both_sides.policy, FrameExclusionPolicy::BothSides);

        let largest_only = resolve_picture_exclusion(
            &supported_picture(TextFlow::LargestOnly),
            0..1_000,
            0..1_000,
            50,
            PaperOrigin::default(),
        )
        .expect("LargestOnly has a recovered frame policy");
        assert_eq!(largest_only.policy, FrameExclusionPolicy::LargestSide);

        assert!(resolve_picture_exclusion(
            &supported_picture(TextFlow::LeftOnly),
            0..1_000,
            0..1_000,
            50,
            PaperOrigin::default(),
        )
        .is_none());
        assert!(resolve_picture_exclusion(
            &supported_picture(TextFlow::RightOnly),
            0..1_000,
            0..1_000,
            50,
            PaperOrigin::default(),
        )
        .is_none());
    }

    #[test]
    fn picture_exclusion_uses_flow_frame_for_oversized_current_square_float() {
        let mut picture = supported_picture(TextFlow::BothSides);
        picture.shape_attr.current_width = 900;
        picture.shape_attr.current_height = 800;

        let exclusion =
            resolve_picture_exclusion(&picture, 0..1_000, 0..1_000, 50, PaperOrigin::default())
                .expect("Square side-wrap float has a physical row frame");

        assert_eq!(exclusion.horizontal, 0..300);
        assert_eq!(exclusion.vertical, 50..250);
    }

    #[test]
    fn picture_exclusion_rejects_non_square_or_inline_hosts() {
        let mut picture = supported_picture(TextFlow::BothSides);
        picture.common.treat_as_char = true;
        assert!(
            resolve_picture_exclusion(&picture, 0..1_000, 0..1_000, 0, PaperOrigin::default())
                .is_none()
        );

        picture.common.treat_as_char = false;
        picture.common.text_wrap = TextWrap::TopAndBottom;
        assert!(
            resolve_picture_exclusion(&picture, 0..1_000, 0..1_000, 0, PaperOrigin::default())
                .is_none()
        );
    }

    #[test]
    fn signed_hwpunit_preserves_negative_offsets() {
        assert_eq!(signed_hwpunit((-43892i32) as u32), -43892);
        assert_eq!(signed_hwpunit(51100), 51100);
    }

    #[test]
    fn para_topbottom_float_predicate_requires_non_tac_para_topbottom() {
        let mut common = base_common();
        assert!(is_para_topbottom_float(&common));

        common.treat_as_char = true;
        assert!(!is_para_topbottom_float(&common));

        common.treat_as_char = false;
        common.text_wrap = TextWrap::Square;
        assert!(!is_para_topbottom_float(&common));

        common.text_wrap = TextWrap::TopAndBottom;
        common.vert_rel_to = VertRelTo::Page;
        assert!(!is_para_topbottom_float(&common));
    }

    #[test]
    fn lane_set_does_not_push_non_overlapping_ranges() {
        let mut lanes = FloatLaneSet::new();
        let first = lanes.place(None, 0.0, 100.0, 10.0, 40.0);
        let second = lanes.place(None, 120.0, 200.0, 10.0, 20.0);

        assert_eq!(first.bottom, 50.0);
        assert_eq!(second.bottom, 30.0);
        assert_eq!(lanes.max_bottom(), 50.0);
    }

    #[test]
    fn lane_set_pushes_overlapping_ranges() {
        let mut lanes = FloatLaneSet::new();
        lanes.place(None, 0.0, 100.0, 10.0, 40.0);
        let second = lanes.place(None, 90.0, 160.0, 10.0, 20.0);

        assert_eq!(second.bottom, 70.0);
        assert_eq!(lanes.max_bottom(), 70.0);
    }

    #[test]
    fn horizontal_range_matches_column_right_offset_rule() {
        let mut common = base_common();
        common.horz_align = HorzAlign::Right;
        common.horizontal_offset = 10;

        let ctx = FloatPlacementContext::new(LayoutRect {
            x: 20.0,
            y: 0.0,
            width: 200.0,
            height: 100.0,
        });
        let (x0, x1) = horizontal_range(&common, 50.0, ctx, 7200.0);

        assert_eq!(x0, 160.0);
        assert_eq!(x1, 210.0);
    }

    #[test]
    fn horizontal_range_uses_body_area_for_page_relative_objects() {
        let mut common = base_common();
        common.horz_rel_to = HorzRelTo::Page;
        common.horz_align = HorzAlign::Center;

        let ctx = FloatPlacementContext::new(LayoutRect {
            x: 20.0,
            y: 0.0,
            width: 200.0,
            height: 100.0,
        })
        .with_body_area(LayoutRect {
            x: 40.0,
            y: 0.0,
            width: 300.0,
            height: 100.0,
        });
        let (x0, x1) = horizontal_range(&common, 100.0, ctx, 7200.0);

        assert_eq!(x0, 140.0);
        assert_eq!(x1, 240.0);
    }

    fn stored_reset_fragment_candidate() -> (Paragraph, Table) {
        let mut cell = Cell::new_empty(0, 0, 41_954, 2_282, 1);
        cell.paragraphs = vec![
            Paragraph {
                line_segs: vec![
                    LineSeg {
                        vertical_pos: 0,
                        line_height: 2_000,
                        text_height: 1_000,
                        line_spacing: 1_000,
                        ..Default::default()
                    },
                    LineSeg {
                        vertical_pos: 1_000,
                        line_height: 2_000,
                        text_height: 1_000,
                        line_spacing: 1_000,
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            Paragraph {
                line_segs: vec![LineSeg {
                    vertical_pos: 0,
                    line_height: 2_000,
                    text_height: 1_000,
                    line_spacing: 1_000,
                    ..Default::default()
                }],
                ..Default::default()
            },
        ];
        let table = Table {
            row_count: 1,
            col_count: 1,
            page_break: TablePageBreak::RowBreak,
            padding: crate::model::Padding {
                top: 141,
                bottom: 141,
                ..Default::default()
            },
            common: CommonObjAttr {
                width: 41_954,
                height: 2_282,
                treat_as_char: false,
                text_wrap: TextWrap::TopAndBottom,
                vert_rel_to: VertRelTo::Para,
                vert_align: VertAlign::Top,
                horz_rel_to: HorzRelTo::Column,
                horz_align: HorzAlign::Left,
                ..Default::default()
            },
            outer_margin_left: 283,
            outer_margin_right: 283,
            outer_margin_top: 283,
            outer_margin_bottom: 283,
            cells: vec![cell],
            ..Default::default()
        };
        let host = Paragraph {
            controls: vec![Control::Table(Box::new(table.clone()))],
            ..Default::default()
        };
        (host, table)
    }

    #[test]
    fn stored_reset_fragment_geometry_separates_first_paint_height_from_successor_origin() {
        // 저장 상자가 닫히는 추가 경계와 닫히지 않는 반례를 함께 확인한다.
        {
            let table = Table {
                common: CommonObjAttr {
                    height: 50,
                    flow_with_text: true,
                    ..base_common()
                },
                outer_margin_top: 2,
                outer_margin_bottom: 2,
                ..Default::default()
            };
            let previous = Paragraph {
                line_segs: vec![LineSeg {
                    vertical_pos: 100,
                    line_height: 20,
                    line_spacing: 10,
                    ..Default::default()
                }],
                ..Default::default()
            };
            let host = Paragraph {
                text: " ".into(),
                controls: vec![Control::Table(Box::new(table.clone()))],
                line_segs: vec![LineSeg {
                    vertical_pos: 184,
                    line_height: 15,
                    line_spacing: -7,
                    ..Default::default()
                }],
                ..Default::default()
            };
            let mut next = Paragraph {
                line_segs: vec![LineSeg {
                    vertical_pos: 195,
                    line_height: 10,
                    ..Default::default()
                }],
                ..Default::default()
            };
            let frame = stored_float_before_whitespace_line_frame(
                &previous, &host, &next, &table, 50.0, 3.0, 7200.0,
            )
            .expect("저장 상자와 후속 줄의 간격이 닫힌다");
            assert_eq!(frame.table_top, 132.0);
            assert_eq!(frame.stored_successor_line_origin, Some(195.0));
            next.line_segs[0].vertical_pos += 1;
            assert!(stored_float_before_whitespace_line_frame(
                &previous, &host, &next, &table, 50.0, 3.0, 7200.0,
            )
            .is_none());
        }
        let (host, table) = stored_reset_fragment_candidate();

        assert_eq!(
            native_hwp5_stored_reset_fragment_paint_geometry(true, &host, &table, false, &[], &[2],),
            Some(NativeStoredResetFragmentPaintGeometry {
                outer_top_hu: 283,
                first_fragment_height_hu: Some(2_282),
            })
        );
        assert_eq!(
            native_hwp5_stored_reset_fragment_paint_geometry(true, &host, &table, true, &[2], &[],),
            Some(NativeStoredResetFragmentPaintGeometry {
                outer_top_hu: 283,
                first_fragment_height_hu: None,
            })
        );

        // A neighboring cut is not the stored reset boundary.
        assert!(native_hwp5_stored_reset_fragment_paint_geometry(
            true,
            &host,
            &table,
            false,
            &[],
            &[1],
        )
        .is_none());
    }

    #[test]
    fn stored_reset_fragment_geometry_rejects_unproven_neighboring_shapes() {
        let (host, table) = stored_reset_fragment_candidate();

        assert!(native_hwp5_stored_reset_fragment_paint_geometry(
            false,
            &host,
            &table,
            false,
            &[],
            &[2],
        )
        .is_none());

        let mut visible_host = host.clone();
        visible_host.text = "표 제목".to_string();
        assert!(native_hwp5_stored_reset_fragment_paint_geometry(
            true,
            &visible_host,
            &table,
            false,
            &[],
            &[2],
        )
        .is_none());

        let mut wrong_declared_height = table.clone();
        wrong_declared_height.common.height += 1_000;
        assert!(native_hwp5_stored_reset_fragment_paint_geometry(
            true,
            &host,
            &wrong_declared_height,
            false,
            &[],
            &[2],
        )
        .is_none());

        let mut asymmetric_margin = table.clone();
        asymmetric_margin.outer_margin_right += 1;
        assert!(native_hwp5_stored_reset_fragment_paint_geometry(
            true,
            &host,
            &asymmetric_margin,
            false,
            &[],
            &[2],
        )
        .is_none());

        let mut same_paragraph_rewind = table.clone();
        let reset = same_paragraph_rewind.cells[0].paragraphs.remove(1);
        same_paragraph_rewind.cells[0].paragraphs[0]
            .line_segs
            .extend(reset.line_segs);
        assert!(native_hwp5_stored_reset_fragment_paint_geometry(
            true,
            &host,
            &same_paragraph_rewind,
            false,
            &[],
            &[2],
        )
        .is_none());
    }

    fn physical_outer_box_candidate() -> (Paragraph, Table, Paragraph) {
        let table = Table {
            row_count: 6,
            col_count: 1,
            page_break: TablePageBreak::RowBreak,
            common: CommonObjAttr {
                width: 41_954,
                height: 23_790,
                treat_as_char: false,
                text_wrap: TextWrap::TopAndBottom,
                vert_rel_to: VertRelTo::Para,
                vert_align: VertAlign::Top,
                horz_rel_to: HorzRelTo::Column,
                horz_align: HorzAlign::Left,
                ..Default::default()
            },
            outer_margin_left: 283,
            outer_margin_right: 283,
            outer_margin_top: 283,
            outer_margin_bottom: 283,
            cells: (0..6)
                .map(|row| Cell::new_empty(0, row, 41_954, 3_965, 1))
                .collect(),
            ..Default::default()
        };
        let host = Paragraph {
            line_segs: vec![LineSeg {
                vertical_pos: 0,
                line_height: 1,
                ..Default::default()
            }],
            controls: vec![Control::Table(Box::new(table.clone()))],
            ..Default::default()
        };
        let next = Paragraph {
            line_segs: vec![LineSeg {
                vertical_pos: 24_356,
                line_height: 1_000,
                ..Default::default()
            }],
            ..Default::default()
        };
        (host, table, next)
    }

    #[test]
    fn physical_outer_box_paint_inset_requires_exact_native_stored_ladder() {
        let (host, table, next) = physical_outer_box_candidate();
        assert!(native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &table,
            Some(&next),
        ));
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            false,
            &host,
            &table,
            Some(&next),
        ));

        let mut short = next.clone();
        short.line_segs[0].vertical_pos = 23_790;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &table,
            Some(&short),
        ));

        let mut mismatched = next.clone();
        mismatched.line_segs[0].vertical_pos += 2;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &table,
            Some(&mismatched),
        ));

        let mut synthetic_host = host.clone();
        synthetic_host.line_segs[0].tag = LineSeg::TAG_IMPLEMENTATION_PROPERTY;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &synthetic_host,
            &table,
            Some(&next),
        ));

        let mut synthetic_next = next.clone();
        synthetic_next.line_segs[0].tag = LineSeg::TAG_IMPLEMENTATION_PROPERTY;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &table,
            Some(&synthetic_next),
        ));
    }

    #[test]
    fn physical_outer_box_paint_inset_rejects_neighboring_float_contracts() {
        let (host, table, next) = physical_outer_box_candidate();

        let mut positive_offset = table.clone();
        positive_offset.common.vertical_offset = 350;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &positive_offset,
            Some(&next),
        ));

        let mut horizontal_offset = table.clone();
        horizontal_offset.common.horizontal_offset = 350;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &horizontal_offset,
            Some(&next),
        ));

        let mut visible_host = host.clone();
        visible_host.text = "표 제목".to_string();
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &visible_host,
            &table,
            Some(&next),
        ));

        let mut two_tables = host.clone();
        two_tables
            .controls
            .push(Control::Table(Box::new(table.clone())));
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &two_tables,
            &table,
            Some(&next),
        ));

        let mut next_object_host = next.clone();
        next_object_host
            .controls
            .push(Control::Table(Box::new(table.clone())));
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &table,
            Some(&next_object_host),
        ));

        let mut next_visible = next.clone();
        next_visible.text = "다음 본문".to_string();
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &table,
            Some(&next_visible),
        ));

        let mut tac = table.clone();
        tac.common.treat_as_char = true;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &tac,
            Some(&next),
        ));

        let mut square = table.clone();
        square.common.text_wrap = TextWrap::Square;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &square,
            Some(&next),
        ));

        let mut page_relative = table.clone();
        page_relative.common.vert_rel_to = VertRelTo::Page;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &page_relative,
            Some(&next),
        ));

        let mut right_aligned = table.clone();
        right_aligned.common.horz_align = HorzAlign::Right;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &right_aligned,
            Some(&next),
        ));

        let mut missing_margin = table.clone();
        missing_margin.outer_margin_left = 0;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &missing_margin,
            Some(&next),
        ));

        let mut asymmetric_margin = table.clone();
        asymmetric_margin.outer_margin_right += 1;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &asymmetric_margin,
            Some(&next),
        ));

        let mut one_by_one = table.clone();
        one_by_one.row_count = 1;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &one_by_one,
            Some(&next),
        ));

        let mut two_columns = table.clone();
        two_columns.col_count = 2;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &two_columns,
            Some(&next),
        ));

        let mut missing_cells = table.clone();
        missing_cells.cells.clear();
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &missing_cells,
            Some(&next),
        ));

        let mut duplicate_row = table.clone();
        duplicate_row.cells[1].row = 0;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &duplicate_row,
            Some(&next),
        ));

        let mut spanning_row = table.clone();
        spanning_row.cells[0].row_span = 2;
        assert!(!native_empty_host_physical_outer_box_paint_inset(
            true,
            &host,
            &spanning_row,
            Some(&next),
        ));
    }
}


/// [hwpx-cowork] A full-width Square object pushes its own trailing text below
/// the object. The saved host line is therefore the end of the occupied band,
/// not the paragraph-relative object's origin. The preceding source line and
/// both outer margins independently close that band; a large gap alone is not
/// evidence. Callers accept only an unchanged, whole source frame.
pub(crate) fn stored_square_table_before_host(
    host: &Paragraph,
    previous: &Paragraph,
    table: &Table,
    host_origin: f64,
    measured_height: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    use crate::model::paragraph::LineSeg;
    let [line] = host.line_segs.as_slice() else {
        return None;
    };
    let previous_line = previous.line_segs.last()?;
    if table.common.treat_as_char
        || table.layout_text_wrap() != TextWrap::Square // [hwpx-cowork] 2026-11-04 표 TIGHT/THROUGH = SQUARE
        || !table.common.flow_with_text
        || table.common.vert_rel_to != VertRelTo::Para
        || table.common.layout_vert_align() != VertAlign::Top
        || table.common.horz_rel_to != HorzRelTo::Column
        || table.common.horz_align != HorzAlign::Left
        || table.caption.is_some()
        || host.controls.len() != 1
        // [hwpx-cowork] 2026-11-10 공백만 있는 host 줄도 글줄 상자를 점유한다(fork «공백도 글로 셈»,
        // `synthetic_rowbreak_host_text_after_px`). 한/글 2022 재저장본 W 본문 tbl SQUARE top·mid·next 공백 host:
        // 공백 줄 vpos = 앞 줄 끝 + 표 30000(표 윗변 = 앞 줄 끝), 글 host 와 같은 닫힌 띠. 판정은 아래 저장 등식이 한다.
        || host.text.is_empty()
        || host.control_text_positions().first().copied() != Some(0)
        || host.stored_text_partition_is_dirty()
        || previous.stored_text_partition_is_dirty()
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || previous_line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || previous_line.line_spacing < 0
        || signed_hwpunit(table.common.vertical_offset) < 0
        || line.segment_width <= 0
    {
        return None;
    }
    let left = i64::from(signed_hwpunit(table.common.horizontal_offset));
    let right = left + i64::from(table.common.width)
        + i64::from(table.outer_margin_left) + i64::from(table.outer_margin_right);
    if left > i64::from(line.column_start)
        || right < i64::from(line.column_start) + i64::from(line.segment_width)
    {
        return None; // A side lane does not establish a trailing host line.
    }
    let height = hwpunit_to_px(signed_hwpunit(table.common.height), dpi);
    if height <= 0.0 || (height - measured_height).abs() > hwpunit_to_px(1, dpi) {
        return None; // Reflowed/grown cells no longer own this saved band.
    }
    let source_top = i64::from(previous_line.vertical_pos)
        + i64::from(previous_line.line_height)
        + i64::from(previous_line.line_spacing)
        + i64::from(signed_hwpunit(table.common.vertical_offset))
        + i64::from(table.outer_margin_top);
    let source_bottom = source_top + i64::from(table.common.height)
        + i64::from(table.outer_margin_bottom);
    if (source_bottom - i64::from(line.vertical_pos)).abs() > 1 {
        return None;
    }
    let top = host_origin - height - hwpunit_to_px(table.outer_margin_bottom as i32, dpi);
    (top >= 0.0).then_some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::Exclusion,
        anchor_y: host_origin,
        stored_host_origin: Some(host_origin),
        stored_successor_line_origin: None,
        table_left: Some(hwpunit_to_px(signed_hwpunit(table.common.horizontal_offset), dpi)
            + hwpunit_to_px(table.outer_margin_left as i32, dpi)),
        table_top: top,
        occupied_bottom: host_origin,
    })
}

/// [hwpx-cowork] 2026-12-22 ups093: 빈 문단에 문단 기준 자리차지 그림 하나 — 문단 위끝(앞 간격 앞)에서 다음 문단 첫 줄까지의 거리.
/// 저장 줄 둘이 '다음 줄 = 그림 차지 상자 아래끝'을 증언할 때만 값을 준다(캡션·쪽 나눔·보이는 글이 있으면 종전 길).
pub(crate) fn stored_picture_successor_advance_hu(
    para: &Paragraph,
    next: &Paragraph,
    spacing_before_hu: i32,
) -> Option<i32> {
    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return None;
    };
    let common = &picture.common;
    let real = |line: &&crate::model::paragraph::LineSeg| {
        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
    };
    if common.treat_as_char
        || common.text_wrap != crate::model::shape::TextWrap::TopAndBottom
        || common.vert_rel_to != crate::model::shape::VertRelTo::Para
        || picture.caption.is_some()
        || para_has_non_whitespace_text(para)
        || next.column_type != crate::model::paragraph::ColumnBreakType::None
    {
        return None;
    }
    let line = para.line_segs.first().filter(real)?;
    let following = next.line_segs.first().filter(real)?;
    let advance = signed_hwpunit(common.vertical_offset).max(0)
        + i32::from(common.margin.top)
        + common.height as i32
        + i32::from(common.margin.bottom);
    let stored = following.vertical_pos - line.vertical_pos + spacing_before_hu;
    ((stored - advance).abs() <= 3 && advance > line.line_height).then_some(advance)
}
