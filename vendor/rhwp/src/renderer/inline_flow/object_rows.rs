//! [hwpx-cowork] 2026-12-26 글과 글자처럼 개체(표·그림·도형·수식·양식)가 한 문단에 든 줄을 6종 표가 있는 단에서 짓는다.
//!
//! 본문의 토큰 채움은 글 끝에 달린 개체를 줄로 세지 않고, 그래서 이런 문단은 옛 문단 길이 단 폭 그대로 놓았다. 그 길은 놓인 표의 띠를 묻지 않아 글이 표를 덮었다(공개 문서
//! `issue9673`: 쪽을 채운 자리차지 표 다음의 '글 + 글자처럼 표' 문단 여섯 줄이 표 조각 위에 겹침, 한/글은 다음 쪽 맨 위). 한/글은 글과 개체를 가리지 않고 같은 줄 고리로 짓는다
//! (개체는 넘치면 줄째 내려가는 항목 하나다). 칸 안 문단이 이미 쓰는 그 채움(`build_line::fill_rows`)을 그대로 부른다.
use super::*;
use crate::model::paragraph::LineSeg;
use crate::renderer::composer::build_line::{fill_rows, FillFrom, FillOptions, FillStep, RowsEnd};
use crate::renderer::layout_frame::LayoutFrame;

/// 줄에 앉는 개체가 있는 문단인가.
pub(crate) fn holds_objects(para: &Paragraph) -> bool {
    para.controls.iter().any(Control::is_treat_as_char_object)
}

/// 줄에 앉는 표의 (부호 번호, 폭, 높이) HU — 바깥 여백과 캡션까지.
pub(crate) type TableBox = (u16, i32, i32);

/// 이 문단의 글자처럼 표마다의 차지 상자. 쪽 나눔과 그리기가 같은 측정을 읽는다.
pub(crate) fn table_boxes((para_index, para): (usize, &Paragraph), styles: &ResolvedStyleSet, measured: &[MeasuredTable], dpi: f64) -> Vec<TableBox> {
    let own = |(index, control): (usize, &Control)| {
        let Control::Table(table) = control else { return None };
        if !table.common.treat_as_char {
            return None;
        }
        let whole = |m: &MeasuredTable| {
            let across = i32::from(table.outer_margin_left) + i32::from(table.outer_margin_right) + crate::renderer::composer::tac_caption_extra_width_hu(table.caption.as_ref());
            let down = i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom);
            // 펼쳐 잰 1×1 틀은 바깥 틀째 줄을 차지한다.
            let height = crate::renderer::composer::measured_inline_table_whole_height(table, m, styles, dpi);
            (table.flow_width_hu() as i32 + across, (height * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i32 + down)
        };
        let found = measured.iter().find(|m| (m.para_index, m.control_index) == (para_index, index)).map(whole);
        let (width, height) = found.or_else(|| {
            crate::renderer::composer::inline_control_occupied_size_hwp_with_storage(control, styles, dpi, &crate::storage::Unbounded)
                .unwrap_or_else(|never| match never {})
        })?;
        Some((u16::try_from(index).ok()?, width, height))
    };
    para.controls.iter().enumerate().filter_map(own).collect()
}

/// 원시 자리 `utf16` 부터 문단 끝까지(또는 밀림 상태 2 에서 멈춘 자리까지) 지은 줄. `head` = 문단의 0번째 줄부터인가.
pub(crate) fn fill(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    (utf16, head): (u32, bool),
    tables: &[TableBox],
) -> Option<Vec<LineSeg>> {
    let first = frame.row_count();
    let mut next = utf16;
    let options = FillOptions { no_soft_wrap: false, column: None, inline: tables };
    let end = fill_rows(para, frame, styles, dpi, FillFrom { utf16, head }, options, &mut |frame, row, _| {
        next = frame.row(row).and_then(|row| row.segments().last()).map_or(next, |last| last.text_range.end);
        FillStep::Next
    });
    match end {
        RowsEnd::Finished => {}
        RowsEnd::Pushed => frame.stopped_at = Some(next as usize),
        RowsEnd::Stopped | RowsEnd::Unusable => return None,
    }
    Some(frame.project_line_segs_since(first))
}
