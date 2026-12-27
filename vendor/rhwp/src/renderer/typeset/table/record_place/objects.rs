//! [hwpx-cowork] 2026-12-26 6종 표 옆·뒤의 문단에 글자처럼 놓인 개체 — 줄은 `inline_flow/object_rows.rs` 가 짓고, 여기는 어느 문단을 받는지와 놓인 개체가 어느 단에 있는지.
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::shape::TextWrap;
use crate::renderer::inline_flow::{line_content_control, skipped_by_line_pieces, InlineFlowPlan};
use crate::renderer::page_placement_list::control_common;
use crate::renderer::typeset::TypesetState;

/// 줄 고리가 받는 문단인가: 개체가 모두 글자처럼이다. 글자처럼 표 하나만 든 문단(빈칸도 없음)은 표 혼자 줄을 갖는 옛 길(1종)이 맡는다.
///
/// [hwpx-cowork] 2026-12-26 떠 있는 그림·도형도 그 문단의 줄을 새로 밀지 않으면 받는다 — 글 앞·글 뒤(줄 짓기가 건너뛴다)와, 쪽을 다시 조판하며 이 쪽에 이미 남겨 둔 쪽 기준 개체(띠는 앞
/// 글과 똑같이 이미 놓여 있다). 안 받으면 옛 길이 단 폭으로 놓아 그 문단만 표를 덮었다(시험지 `s5_near` b-carry-6: 한/글 x 16,000 ↔ 0).
pub(in crate::renderer::typeset) fn lines_hold_all(st: &TypesetState, para_idx: usize, para: &Paragraph) -> bool {
    let mut objects = para.controls.iter().filter(|control| control.is_treat_as_char_object());
    let lone_table = matches!((objects.next(), objects.next()), (Some(Control::Table(_)), None));
    // 글 앞·글 뒤로 놓인 표도 줄을 막지 않는다 — 그 항목은 줄 고리가 제 줄과 함께 남긴다(시험지 `u3_pics` f-ftab: 안 받으면 글이 쪽 맨 위에 서서 넘어온 조각을 덮었다, 한/글 21,000 ↔ 0).
    let still = |index: usize, control: &Control| match control {
        Control::Table(table) => matches!(table.layout_text_wrap(), TextWrap::BehindText | TextWrap::InFrontOfText),
        // [hwpx-cowork] 2026-12-27 글자처럼 표와 섞인 자리차지 그림·도형은 줄 고리가 표처럼 놓는다(`stacked.rs`).
        _ => skipped_by_line_pieces(control)
            || st.reflow_kept_page(para_idx, index).is_some()
            || crate::renderer::list_layout::stacked_object(control) && crate::renderer::list_layout::rows_hold_tables(para),
    };
    para.controls.iter().enumerate().all(|(index, control)| match control_common(control) {
        Some(common) => common.treat_as_char || still(index, control),
        None => line_content_control(control),
    }) && (!lone_table || !para.text.is_empty() || crate::renderer::list_layout::rows_hold_tables(para))
}

/// 줄 고리가 앉힌 글자처럼 개체 `control` 이 든 (쪽, 단) — 지금 단이면 안쪽이 `None`. 줄 고리가 지은 문단이 아니면 바깥이 `None` 이다(저장 줄 번호로 찾는 옛 셈이 맡는다).
pub(in crate::renderer::typeset) fn seated_column(st: &TypesetState, para_idx: usize, para: &Paragraph, control: usize) -> Option<Option<(usize, usize)>> {
    if !para.controls.get(control).is_some_and(Control::is_treat_as_char_object) {
        return None;
    }
    // 마지막 몫은 지금 단에 있다.
    let last = st.inline_flow_plans.get(&para_idx).filter(|plan| plan.seats_objects)?;
    let mark = *crate::renderer::composer::build_line::control_marks(para).get(control)?;
    let begins = |plan: &InlineFlowPlan| plan.line_range.map_or(0, |range| range.0);
    let holds = |plan: &InlineFlowPlan| {
        let rows = plan.text_rows.as_deref().unwrap_or_default();
        let (from, to) = plan.line_range.unwrap_or((0, rows.len()));
        rows.iter().rposition(|row| row.text_start <= mark).is_some_and(|line| (from..to).contains(&line))
    };
    let mut left = begins(last) > 0 && !holds(last);
    for (page, content) in st.pages.iter().enumerate().rev() {
        for (column, content) in content.column_contents.iter().enumerate().rev() {
            if !left {
                return Some(None);
            }
            let Some(plan) = content.inline_flow_plans.get(&para_idx).filter(|plan| plan.seats_objects) else { continue };
            if holds(plan) {
                return Some(Some((page, column)));
            }
            left = begins(plan) > 0;
        }
    }
    Some(None)
}
