//! 전체 문단 수용과 저장 경계 근거의 조정. 상태 변경은 원래 순서를 유지한다.
use super::*;

/// 저장 근거 조회 → 진단 → 빈 문단 spill 기록 → 전체 fit 선택 순서를 보존한다.
#[allow(clippy::too_many_arguments)]
/// [hwpx-cowork] 2026-11-28 단 sk20(지휘 1안 — x2notegrid 16 하위 시험 'following body fit decision'): 문단을 이 단에 통째로
/// 받을지 판단한 자리의 결정 기록 `wholeFit` 하나. 옛 문단 흐름(`decide_whole_fit`)과 계획 길 수용(줄 조각
/// `typeset/inline_flow.rs` — p2a 의 `exceeds_row_budget` 자리)이 **같은 이름·같은 앞 칸**(`total contentFit pageEndFit available
/// trueAvailable body`)으로 남긴다 — `trueAvailable` = 각주 몫을 뺀 남은 높이, `body` = 각주를 빼기 전 본문 높이(시험이 둘의 차로
/// 각주 예약을 잰다). 뒤 칸(`extra` — 앞에 빈칸)은 그 길만의 값. 기록 창이 켜졌을 때만, 자리(at)는 부른 곳(`#[track_caller]`).
#[track_caller]
pub(in crate::renderer::typeset) fn record_whole_fit(
    st: &TypesetState,
    total: f64,
    content_fit: f64,
    page_end_fit: f64,
    available: f64,
    extra: impl FnOnce() -> String,
) {
    if crate::renderer::layout_trace_log::enabled() {
        crate::renderer::layout_trace_log::record(
            st.pages.len(),
            "wholeFit",
            st.current_height,
            st.current_height,
            format!(
                "total={} contentFit={} pageEndFit={} available={} trueAvailable={} body={}{}",
                total,
                content_fit,
                page_end_fit,
                available,
                st.available_height(),
                st.base_available_height(),
                extra(),
            ),
            std::panic::Location::caller(),
        );
    }
}

pub(in crate::renderer::typeset) fn decide_whole_fit(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    strict_after_empty_host_float: bool,
    forced_page_break_line: Option<usize>,
    current_page_vpos_base: Option<i32>,
    available: f64,
    dpi: f64,
) -> WholeFitDecision {
    let confirmed = spacing::confirmed_format(st, para_idx, fmt, paragraphs);
    let fmt = confirmed.as_ref().unwrap_or(fmt);
    // 같은 확정 placement를 paint도 사용한다. 옛 host 좌표의 경계를
    // 이미 새 쪽에서 소비했다면 뒤 줄에 두 번째 경계를 강제하지 않는다.
    let accepted_opening_owner = (st.current_start_height == 0.0
        && !st.current_endnote_flow
        && !st.profile.session_edited()
        && (st.profile.hwp5_stored_pagination_layout() || st.profile.hwpx_stored_layout()))
    .then(|| {
        crate::renderer::float_placement::restarted_tac::accepted_column_origin(
            &st.current_items,
            &st.inline_placements,
            paragraphs,
            styles,
            dpi,
        )
    })
    .flatten()
    .filter(|(_, origin)| current_page_vpos_base == Some(*origin))
    .map(|(owner, _)| owner);
    let whole_fit::WholeFitEvidence {
        stored_first_line_bottom_outside_body,
        saved_single_line_bottom_fits,
        saved_list_tail_body_vpos_fits,
        page_end_fit_height,
        stored_vpos_rewind_break,
        stored_vpos_rewind_overflow_break,
        hangul2024_rewind_override,
    } = whole_fit::inspect(
        para_idx,
        para,
        fmt,
        paragraphs,
        strict_after_empty_host_float,
        forced_page_break_line,
        current_page_vpos_base,
        accepted_opening_owner,
        stored_lines::stored_frame_prefix_consumed_before_page(st, paragraphs, para_idx, styles),
        available,
        &st.paragraph_whole_fit_page(),
        dpi,
        || st.available_height(),
    );
    // 같은 자동 경계 재판정을 전체 문단 fit에도 전달한다. 앞 단계에서
    // 경계를 무시한 뒤 저장 되감김으로 다시 페이지를 넘기지 않는다.
    let reconsider_synthetic_break = st.col_count == 1
        && crate::renderer::pagination::reconsider_synthetic_text_page_break(
            para,
            &st.current_items,
            &st.hidden_empty_paras,
            st.hide_empty_line,
            st.hidden_line_reflow_active,
            available - st.current_height,
            dpi,
        );
    let stored_vpos_rewind_break = stored_vpos_rewind_break && !reconsider_synthetic_break;
    let stored_vpos_rewind_overflow_break =
        stored_vpos_rewind_overflow_break && !reconsider_synthetic_break;
    if std::env::var("RHWP_DIAG_COMPAT24").is_ok()
        && stored_vpos_rewinds(preceding_stored_vpos(paragraphs, para_idx), para)
    {
        eprintln!(
            "DIAG_COMPAT24 rewind-site pi={para_idx} break={stored_vpos_rewind_break} \
             cur={:.1} fit_h={page_end_fit_height:.1} avail={available:.1} \
             reclaimed={:.1} items={} forced={:?}",
            st.current_height,
            st.hangul2024_reclaimed,
            st.current_items.len(),
            forced_page_break_line,
        );
    }
    // [compat 2024] 저장 신호를 덮은 그 빈 문단만 한글 2024 처럼 쪽 하단
    // 여백으로 흘린다(place 적합 우회). 이웃 빈 문단까지 흘리면 2024 보다
    // 한 문단 과적재된다(idx22 실측). 되감김 덮음도 같은 자격을 준다.
    if hangul2024_rewind_override && !para_has_visible_text(para) && para.controls.is_empty() {
        st.mark_blank_paragraph_spill(para_idx);
    }
    let hangul2024_blank_spill = st.profile.hangul2024_layout()
        && st.hangul2024_spill_para == Some(para_idx)
        && !st.current_items.is_empty();
    if std::env::var("RHWP_DIAG_6031").is_ok()
        && st.current_height + page_end_fit_height > available
    {
        eprintln!(
            "DIAG_6031 pi={para_idx} cur={:.1} fit_h={page_end_fit_height:.1} avail={available:.1} single={saved_single_line_bottom_fits} list_tail={saved_list_tail_body_vpos_fits} base={:?}",
            st.current_height, current_page_vpos_base,
        );
    }
    // [hwpx-cowork] Record the actual fit operands when an explicit layout trace
    // is active. A page transition alone cannot distinguish a painted line
    // overflow from a spacing policy or a saved-frame decision.
    // [hwpx-cowork] 2026-11-28 단 sk20: 기록은 `record_whole_fit` 하나(계획 길 수용도 같은 이름·같은 앞 칸).
    record_whole_fit(st, fmt.total_height, fmt.height_for_fit, page_end_fit_height, available, || {
        format!(
            " strict={} omitted={} savedLast={} savedSingle={} base={:?} rewind={} forced={:?} columns={} lines={:?} spacings={:?} controls={} bounds={:?}",
            strict_after_empty_host_float,
            st.omit_fresh_recalc_doc, super::super::saved_flow_marks_page_last(paragraphs, para_idx),
            saved_single_line_bottom_fits, current_page_vpos_base,
            stored_vpos_rewind_break, forced_page_break_line,
            st.col_count, fmt.line_heights, fmt.line_spacings, para.controls.len(),
            current_page_vpos_base.and_then(|base| super::super::single_line_visible_bounds_px(para, base, dpi)),
        )
    });
    WholeFitDecision {
        fits: forced_page_break_line.is_none()
            && !stored_first_line_bottom_outside_body
            && !stored_vpos_rewind_break
            && (hangul2024_blank_spill
                || st.current_height + page_end_fit_height <= available
                || saved_single_line_bottom_fits
                || saved_list_tail_body_vpos_fits),
        stored_vpos_rewind_break,
        stored_vpos_rewind_overflow_break,
    }
}
