//! 장식 표도 행 내부의 내용 컷과 물리 높이를 같은 셀 유닛 결과로 전달한다.

use crate::model::table::{Table, TablePageBreak};
use crate::renderer::{
    layout::LayoutEngine,
    pagination::OverlayRowFragment,
    style_resolver::ResolvedStyleSet,
    typeset::{FormattedTable, TypesetEngine, TypesetState},
};

pub(super) fn query(
    engine: &TypesetEngine,
    state: &TypesetState,
    table: &Table,
    formatted: &FormattedTable,
    styles: &ResolvedStyleSet,
    row: usize,
    available: f64,
) -> Option<OverlayRowFragment> {
    if !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || table.cells.iter().any(|cell| {
            usize::from(cell.row) <= row
                && row < usize::from(cell.row) + usize::from(cell.row_span)
                && cell.row_span > 1
        })
        || available <= 0.0
    {
        return None;
    }
    let layout = LayoutEngine::new(engine.dpi);
    engine.prime_section_cell_context(&layout);
    layout.set_layout_profile(state.profile);
    layout.prime_column_layout_env(&state.layout);
    layout.set_render_normalization_overlay(std::sync::Arc::clone(&engine.render_normalization));
    layout.remember_stored_frame_rows(table, &formatted.row_heights);
    // [hwpx-cowork] 2026-12-22 ups093b: 남은 높이에서 칸 안 위아래 여백을 뺀 자리로 자른다 — 아래 `opening_height`(여백 포함)와 같은 예산. 빼지
    // 않으면 여백이 큰 칸은 고른 컷이 넘쳐 '나눌 수 없음'이 되고 행이 통째로 다음 쪽에서 용지 밖까지 그려진다(한/글 2022 pr9349
    // grow-inner-top900·grow-parent-padding300: 첫 조각 67751 + 24830·24531).
    let (cut, _) = layout.advance_row_cut_for_physical_band(table, row, &[], available, styles);
    if cut.fully_consumed || cut.end_cut.iter().all(|end| *end == 0) {
        return None;
    }
    // 강제 진행으로 얻은 컷은 실제 패딩까지 예산 안에 들 때만 수용한다.
    let content_height = layout.row_cut_content_height(table, row, &[], &cut.end_cut, styles);
    let source_frame = layout
        .stored_inline_opening_row_frame(table, row, &cut.end_cut, &formatted.row_heights, styles)
        .filter(|height| *height <= available);
    let opening_height = source_frame.unwrap_or(content_height);
    if opening_height <= 0.0 || opening_height > available {
        return None;
    }
    let remaining_height = layout.row_cut_content_height(table, row, &cut.end_cut, &[], styles);
    Some(OverlayRowFragment {
        end_cut: cut.end_cut,
        opening_height,
        remaining_height,
        owns_stored_frame: source_frame.is_some(),
    })
}
