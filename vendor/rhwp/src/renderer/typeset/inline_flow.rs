//! 본문 inline의 측정·fit·배치 결과 소유자.

use super::{TypesetEngine, TypesetState};
use crate::renderer::inline_flow;

impl TypesetEngine {
    /// 앞 단에서 넘어온 줄 `[start_row, …)` 을 이 단에 앉힌다: 흐름 y 에서 시작하고, 이 단의 띠에 걸리면 그 아래로 민다.
    pub(in crate::renderer::typeset) fn seat_rows_in_column(
        &self,
        st: &TypesetState,
        current: &mut inline_flow::InlineFlowPlan,
        start_row: usize,
        before: f64,
    ) {
        // 남은 줄을 이 단 흐름 y 로 옮긴다: 줄 start_row 의 위끝 = 지금 흐름 y.
        let shift = st.current_height - row_top(current, start_row, before, self.dpi);
        current.start += shift;
        current.end += shift;
        // 이 단의 띠(쪽 배치 목록 기록 + 쪽 기준 띠)에 걸린 줄은 띠 아래끝으로 — 그 뒤 줄도 함께 민다.
        let column = st.inline_flow_column();
        let dpi = self.dpi;
        let bands: Vec<(f64, f64)> = st
            .placement_list
            .line_exclusions()
            .map(|e| {
                (
                    crate::renderer::hwpunit_to_px(e.vertical.start, dpi) - column.y,
                    crate::renderer::hwpunit_to_px(e.vertical.end, dpi) - column.y,
                )
            })
            .chain(st.page_anchored_bands.iter().map(|zone| (zone.top, zone.bottom)))
            .collect();
        if let Some(rows) = current.text_rows.as_mut() {
            for index in start_row..rows.len() {
                let top = current.start + before + crate::renderer::hwpunit_to_px(rows[index].vertical_pos, dpi);
                let bottom = top + crate::renderer::hwpunit_to_px(rows[index].line_height, dpi);
                let push = bands
                    .iter()
                    .filter(|(band_top, band_bottom)| top < *band_bottom - 0.01 && *band_top + 0.01 < bottom)
                    .map(|(_, band_bottom)| band_bottom - top)
                    .fold(0.0_f64, f64::max);
                if push > 0.0 {
                    let push_hu = crate::renderer::px_to_hwpunit(push, dpi);
                    for row in rows.iter_mut().skip(index) {
                        row.vertical_pos = row.vertical_pos.saturating_add(push_hu);
                    }
                    current.end += crate::renderer::hwpunit_to_px(push_hu, dpi);
                }
            }
        }
    }

}

/// [hwpx-cowork] 2026-12-01 K9e 줄 범위: 계획 줄 i 의 위끝(단 상대 px) — 그리기(`layout_composed_paragraph_in_frame` physical rows)와 같은 식.
pub(in crate::renderer::typeset) fn row_top(plan: &inline_flow::InlineFlowPlan, index: usize, before: f64, dpi: f64) -> f64 {
    let vpos = plan.text_rows.as_ref().and_then(|rows| rows.get(index)).map_or(0, |row| row.vertical_pos);
    plan.start + before + crate::renderer::hwpunit_to_px(vpos, dpi)
}

/// 계획 줄 i 의 본체 아래끝(단 상대 px — `LineCell.body`, `InlineFlowPlan::page_fit_end` 와 같은 값).
pub(in crate::renderer::typeset) fn row_bottom(plan: &inline_flow::InlineFlowPlan, index: usize, before: f64, dpi: f64) -> f64 {
    let Some(row) = plan.text_rows.as_ref().and_then(|rows| rows.get(index)) else {
        return plan.start;
    };
    let body = plan.text_line_body.get(index).copied().unwrap_or(row.line_height);
    plan.start + before + crate::renderer::hwpunit_to_px(row.vertical_pos.saturating_add(body), dpi)
}

