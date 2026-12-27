//! [hwpx-cowork] 2026-12-26 6종 표 옆·뒤의 문단에 글자처럼 놓인 개체 — 줄은 `inline_flow/object_rows.rs` 가 짓고, 여기는 어느 문단을 받는지와 놓인 개체가 어느 단에 있는지.
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::inline_flow::InlineFlowPlan;
use crate::renderer::typeset::TypesetState;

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
