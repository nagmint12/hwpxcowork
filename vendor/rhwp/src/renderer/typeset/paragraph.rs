//! 문단 조판의 책임 경계.
//!
//! 구성된 줄 조회, 문단 구성 결과의 높이 조회, 저장 줄 간격 판정을 소유한다.
//! 문단 구성은 필요한 관측값을 읽고 결과만 반환한다.
//! fit 예산의 읽기 전용 계산은 fit에, 1회성 보정 소비는 state에 있다.
//! 줄 후보 계산은 scan, 그 뒤의 경계 보정은 split에 있다.
//! 진입 예산과 전체/넘침/빈 구성 결과 배치, 분할 진입·페이지 전환을 조정한다.
//! flow는 일반 문단의 최상위 순서를, controls::paragraph_flow는 표 소유 문단을 조정한다.
//! 강제 경계 후보의 우선순위와 전체 fit 선택·호환성 spill을 조정한다.
//! 하위 Query는 원본 IR이나 페이지 상태를 변경하지 않으며, 확정 조각 적용은 state가 맡는다.

pub(super) mod boundary;
mod columns;
mod content;
pub(super) use content::initialize_first_paragraph_origin;
pub(super) mod context;
pub(super) mod empty;
mod entry;
pub(super) mod fit;
pub(super) mod flow;
mod forced_boundary;
pub(super) use forced_boundary::prepare_forced_page_boundary;
pub(super) mod format;
// [hwpx-cowork] 문단 구성 결과의 기억(열쇠·보관 꼴).
pub(super) mod format_memo;
// [hwpx-cowork] 편집 가능한 본문 일반 글줄의 구역 격자.
pub(crate) mod grid;
pub(super) mod line_queries;
pub(super) mod metrics;
pub(super) mod overflow;
pub(super) mod placement;
pub(super) mod scan;
pub(super) mod spacing;
pub(super) mod split;
pub(super) mod split_entry;
pub(super) mod stored_lines;
mod whole_decision;
// [hwpx-cowork] 2026-11-28 단 sk20: 계획 길 수용(typeset/inline_flow.rs)도 같은 wholeFit 기록을 남기게 내보낸다.
#[allow(unused_imports)] // 줄 조각 작업이 계획 길 수용 자리에서 부르기 전까지
pub(in crate::renderer::typeset) use whole_decision::record_whole_fit;
pub(super) mod whole_fit;
pub(super) use whole_decision::decide_whole_fit;

use super::{
    is_synthetic_line_seg, missing_lineseg_trailing_line_break,
    native_hwp5_existing_footnote_reset_boundary, native_hwp5_first_footnote_overlap_break_line,
    native_hwp5_text_reset_before_large_tac_topbottom_picture_break_line, page_item_vpos_base,
    para_has_non_whitespace_text, para_has_visible_text, para_is_treat_as_char_picture_only,
    preceding_stored_vpos, stored_body_reset_fragment_matches_current_flow, stored_vpos_rewinds,
    TypesetState,
};
use crate::model::paragraph::Paragraph;
use crate::renderer::hwpunit_to_px;
use crate::renderer::pagination::PageItem;
use crate::renderer::style_resolver::ResolvedStyleSet;
use metrics::FormattedParagraph;
use stored_lines::{next_boundary_reverts_spacing_trim, spacing_trim_restorable};

/// 다단 fit은 단별 저장 줄 축에서 후행 간격을 별도로 계상한다.
/// 전역 본문 축이 없다는 이유만으로 그 간격을 다시 더하면 단이 조기에 닫힌다.
/// 실제 dirty 사다리·빈 float lane·후속 스냅 철회는 여전히 복원 불가로 소비한다.
/// [hwpx-cowork] 2026-11-28 단 sk20: 수용한 문단의 흐름 — `TypesetState::apply_full_paragraph_flow` 에 넘기는 넷.
#[derive(Debug, Clone, Copy)]
pub(in crate::renderer::typeset) struct AcceptedFlow {
    /// 이번에 전진할 흐름 높이(px) — 간격 트림 뒤.
    pub advance: f64,
    /// 문단 전체 높이(px) — `total − advance` 가 다음 vpos 스냅이 되돌려 줄 몫(`vpos_prev_flow_trim_px`·`flow_underrun`).
    pub total_height: f64,
    /// 트림한 앞 간격(px) — lazy 기준 역산에 되돌려 줌.
    pub trimmed_spacing_before: f64,
    /// 이 문단 마지막 저장 줄 아래끝(vpos + 높이 + 간격) — 미주 vpos 시드.
    pub body_bottom_vpos: Option<i32>,
}

/// [hwpx-cowork] 2026-11-28 단 sk20: **수용한 문단의 흐름 전진 하나.** 저장 사다리가
/// 문단 간격을 담은 문단(비합성 저장 줄 — HWPX·HWP5)은 마지막 줄 간격·앞 간격을 흐름에서 트림하고(#391·#2279·#6970·#5801), 다음
/// 문단 들머리의 vpos 스냅(`section/vpos.rs` align — 저장 좌표로 앞으로만 맞춤)이 그 몫을 되돌린다. 그래서 트림 몫을
/// `apply_full_paragraph_flow` 가 `vpos_prev_flow_trim_px`·`flow_underrun`·`vpos_prev_trimmed_sb_px` 에 남긴다.
/// 옛 문단 흐름(`place_fitted_paragraph_with_storage`)과 계획 길 확정(`TypesetState::commit_inline_flow_with_storage` — 줄 조각)이
/// 이 함수를 부른다 — 계획 길이 `plan.end` 로 통째 전진하면 다음 스냅이 앞으로만 맞추므로 트림 몫만큼 밀린다
/// (sk18: number-bullet·chemical·europe +660/+720, mwmovzmt +1980 …). 한/글 동작: 줄 수용 뒤 다음 줄 전진(진행 y 는
/// 줄 y + 전진)과 쪽·단 처음의 저장 좌표 받기가 한 짝 — 셈 규칙의 근거는 각 갈래 주석의 한/글 실측.
/// 이 셈의 몸통은 [`metrics::FlowMetrics::advance_height`]·[`metrics::FlowMetrics::trimmed_spacing_before`] 하나다.
#[allow(dead_code)] // 줄 조각 작업이 계획 길 확정에서 부르기 전까지
pub(in crate::renderer::typeset) fn accepted_paragraph_flow(
    st: &TypesetState,
    para: &Paragraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    para_idx: usize,
    dpi: f64,
    flow: metrics::FlowMetrics,
) -> AcceptedFlow {
    let hints = metrics::flow_hints_for(para, flow.spacing_before, paragraphs, para_idx, st.profile, dpi);
    accepted_flow_with_hints(st, para, paragraphs, styles, para_idx, dpi, flow, &hints)
}

/// 같은 셈 — 들머리에서 이미 구한 `ParagraphFlowHints` 를 쓰는 옛 문단 흐름용(앞 간격이 확정 구성으로 바뀌어도 종전처럼 들머리 값).
pub(in crate::renderer::typeset) fn accepted_flow_with_hints(
    st: &TypesetState,
    para: &Paragraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    para_idx: usize,
    dpi: f64,
    flow: metrics::FlowMetrics,
    hints: &metrics::ParagraphFlowHints,
) -> AcceptedFlow {
    let restore_unavailable = spacing_restoration_unavailable(st, paragraphs, styles, para_idx, dpi);
    let lazy_base = st.vpos_page_base.is_none();
    let advance = flow.advance_height(
        para,
        st.col_count,
        hints.trim_spacing_before_for_flow,
        restore_unavailable,
        lazy_base,
    );
    let trimmed_spacing_before = hints.trimmed_sb_gate
        * flow.trimmed_spacing_before(
            para,
            st.col_count,
            hints.trim_spacing_before_for_flow,
            restore_unavailable,
            lazy_base,
        );
    AcceptedFlow {
        advance,
        total_height: flow.total_height,
        trimmed_spacing_before,
        body_bottom_vpos: hints.body_bottom_vpos,
    }
}

fn spacing_restoration_unavailable(
    st: &TypesetState,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    para_idx: usize,
    dpi: f64,
) -> bool {
    st.vpos_ladder_dirty
        || (st.col_count == 1 && st.vpos_page_base.or(st.vpos_lazy_base).is_none())
        || !spacing_trim_restorable(paragraphs, para_idx)
        || next_boundary_reverts_spacing_trim(
            st.profile.hwpx_stored_layout() && !st.profile.hwp3_layout(),
            paragraphs,
            styles,
            para_idx,
            dpi,
        )
        || multicolumn_stored_flow_keeps_trailing_spacing(st, paragraphs, para_idx)
}

/// [hwpx-cowork] 2026-11-10 다단 HWPX 저장 본문 흐름: 다음 문단의 저장 줄이 이 문단 끝 줄간격 아래 같은 단에서
/// 시작하면(한/글이 그 간격을 같은 단 흐름에서 소비) 다단에는 그 간격을 되돌릴 vpos 스냅이 없으므로 흐름이 직접 싣는다.
/// 근거·범위: `stored_lines::multicolumn_successor_ladder_carries_trailing_spacing`. 미주 흐름은 따로 셈하므로 제외.
pub(super) fn multicolumn_stored_flow_keeps_trailing_spacing(
    st: &TypesetState,
    paragraphs: &[Paragraph],
    para_idx: usize,
) -> bool {
    st.col_count > 1
        && !st.current_endnote_flow
        && st.profile.hwpx_stored_layout()
        && !st.profile.hwp3_layout()
        && stored_lines::multicolumn_successor_ladder_carries_trailing_spacing(paragraphs, para_idx)
}

fn record_stored_column_top_spacing(
    st: &mut TypesetState,
    paragraphs: &[Paragraph],
    para_idx: usize,
    fmt: &FormattedParagraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
) {
    match record_stored_column_top_spacing_with_storage(
        st,
        paragraphs,
        para_idx,
        fmt,
        styles,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

fn record_stored_column_top_spacing_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    paragraphs: &[Paragraph],
    para_idx: usize,
    fmt: &FormattedParagraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    if !st.current_items.is_empty()
        || (st.current_height - st.current_start_height).abs() > dpi / 7200.0
        || st.current_start_height.abs() > dpi / 7200.0
        || st.current_endnote_flow
        || st.profile.session_edited()
        || !(st.profile.hwp5_stored_pagination_layout() || st.profile.hwpx_stored_layout())
        || fmt.line_count() != paragraphs[para_idx].line_segs.len()
    {
        return Ok(());
    }
    let _: () = if let Some(before) =
        crate::renderer::float_placement::stored_column_top_spacing_before(
            paragraphs,
            para_idx,
            fmt.spacing_before,
            styles,
            dpi,
        ) {
        st.record_stored_column_top_spacing_with_storage(para_idx, before, storage)?;
    };
    Ok(())
}

/// 진입 fit에서 소비한 여백과 쪽 전환 뒤의 기본 여백을 구분한다.
/// 저장 앵커나 한 번만 적용하는 면제를 다음 쪽까지 이어받지 않는다.
#[derive(Clone, Copy)]
pub(super) struct SplitSafety {
    pub entry: f64,
    pub continuation: f64,
}

/// 진입 fit 판단 뒤의 줄 분할을 조정한다. 쪽 전환 후 후보를 다시 계산하며,
/// 전체 문단 재시도와 조각 배치 후 이월을 구분한다. 진입 시 고정한 기준 예산은 유지한다.
#[allow(clippy::too_many_arguments)]
pub(super) fn place_split_paragraph(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    line_count: usize,
    base_available: f64,
    safety: SplitSafety,
    forced_page_break_line: Option<usize>,
    native_hwp5_existing_footnote_boundary: Option<
        super::notes::footnotes::boundary::NativeHwp5FootnoteBodyBoundary,
    >,
    current_page_vpos_base: Option<i32>,
    is_tac_picture_stack: bool,
    require_full_advance: bool,
    dpi: f64,
) {
    match place_split_paragraph_with_storage(
        st,
        para_idx,
        para,
        fmt,
        paragraphs,
        styles,
        line_count,
        base_available,
        safety,
        forced_page_break_line,
        native_hwp5_existing_footnote_boundary,
        current_page_vpos_base,
        is_tac_picture_stack,
        require_full_advance,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(super) fn place_split_paragraph_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    line_count: usize,
    base_available: f64,
    safety: SplitSafety,
    forced_page_break_line: Option<usize>,
    native_hwp5_existing_footnote_boundary: Option<
        super::notes::footnotes::boundary::NativeHwp5FootnoteBodyBoundary,
    >,
    current_page_vpos_base: Option<i32>,
    is_tac_picture_stack: bool,
    require_full_advance: bool,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    // 줄 단위 분할 루프
    let mut cursor_line = st.take_prefilled_line_prefix(para_idx);
    let column_grid = if st.col_count == 2
        && fmt.computed_paragraph.as_ref().is_some_and(|comp| comp.grid_spacing.is_some())
    {
        grid::paragraphs_line_grid(paragraphs)
    } else {
        0
    };
    // [hwpx-cowork] 한/글 2022 본문 4줄의 1+3은 0+4, 3+1은 2+2.
    // 빈 쪽에서 시작한 67줄은 33+32+2. 저장 경계와 개체·다단의 줄 배분은 별도다.
    let protect_single_lines = st.col_count == 1
        && st.wrap_around_cs < 0
        && para.controls.is_empty()
        && styles
            .para_styles
            .get(para.para_shape_id as usize)
            .is_some_and(|s| s.widow_orphan)
        && !para.line_segs.is_empty()
        && para.line_segs.iter().all(is_synthetic_line_seg);
    let mut on_entry_page = true;
    let _: () = while cursor_line < line_count {
        let confirmed = spacing::confirmed_format(st, para_idx, fmt, paragraphs);
        let fmt = confirmed.as_ref().unwrap_or(fmt);
        let reserve = if on_entry_page {
            safety.entry
        } else {
            safety.continuation
        };
        let page_avail = if column_grid > 0 {
            // [hwpx-cowork] X1: 한/글은 같은 띠의 다음 단에서도 띠 위끝을 한 번 차감한다.
            (st.available_height() - reserve - st.current_height).max(0.0)
        } else if cursor_line == 0 || on_entry_page {
            // 저장 HWPX의 실제 FootnoteArea 경계를 진입 fit과 공유한다.
            // 여기서 별도 각주 높이와 40px 여백을 다시 빼면 물리적으로
            // 들어가는 본문 줄이 다음 쪽으로 밀린다. 다른 profile은 기존
            // 분할 예산을 유지한다.
            if st.current_footnote_body_bottom_reserved
                || (st.profile.hwpx_stored_layout()
                    && st.deferred_hwpx_note_body
                    // [hwpx-cowork] 2026-11-30 주석 K13b: 각주 몫은 각주 영역 기록(`NoteArea::share_hu`)을 읽는다(`note_share_px`·`note_share_hu`) — 이 파일의 다른 자리도 같다.
                    && st.note_share_px() > 0.0)
            {
                (st.available_height() - reserve - st.current_height).max(0.0)
            } else {
                (base_available
                    - reserve
                    - st.note_share_px()
                    - st.current_height
                    - st.current_zone_y_offset)
                    .max(0.0)
            }
        } else {
            // 앞 쪽에서 넘어온 각주(쪽 전환 때 이 쪽 각주 영역에 먼저 놓인다)는
            // 이어받은 본문 줄보다 먼저 쪽 아래를 차지한다.
            (base_available - reserve - st.current_footnote_height).max(0.0)
        };

        let sp_b = if cursor_line == 0 {
            fmt.spacing_before
        } else {
            grid::column_alignment(st.current_zone_y_offset + st.current_height, column_grid, dpi)
        };
        // 진입 fit의 실제 여백 또는 이월 뒤 기본 여백은 위 예산에서 한 번만 뺀다.
        let avail_for_lines = (page_avail - sp_b).max(0.0);

        // A continuation opens a new column whose source origin is selected
        // from its first item, just as paint selects the PartialParagraph slot.
        // The entry page's lazy origin must not leak into later fragments.
        let fragment_page_vpos_base = if on_entry_page {
            current_page_vpos_base
        } else {
            st.vpos_page_base
                .or(st.vpos_lazy_base)
                .or_else(|| {
                    st.current_items
                        .first()
                        .and_then(|item| page_item_vpos_base(item, paragraphs))
                })
                .or_else(|| {
                    para.line_segs
                        .get(cursor_line)
                        .map(|line| line.vertical_pos)
                })
        };
        if std::env::var("RHWP_DIAG_SPLIT_BUDGET").is_ok() {
            eprintln!(
                "DIAG_SPLIT_BUDGET pi={para_idx} page={} line={cursor_line} entry={on_entry_page} reserve={reserve} available={avail_for_lines} current={}",
                st.pages.len(), st.current_height,
            );
        }

        // 이어지는 쪽에서도 같은 문단의 다음 저장 reset 은 물리 쪽 경계다. 첫 조각과
        // 같은 원본·흐름 일치 근거(`stored_body_reset_fragment_matches_current_flow`)로
        // 확인한 다음 reset 만 이 조각의 경계로 쓴다(합성 `cont_reset_F20_L70_N4`: 23줄째와 59줄째 reset).
        let line_scan_page = st.paragraph_line_scan_page();
        // 앞 조각이 저장 reset 에서 끝났을 때(이 조각 첫 줄이 reset 줄)만 저장 사다리가 쪽
        // 경계로 확인된 것이다. 예산으로 끊긴 조각의 다음 쪽은 원본 쪽 소속이 다르다.
        let continuation_reset_line = (!on_entry_page
            && cursor_line > 0
            && para
                .line_segs
                .get(cursor_line)
                .is_some_and(|line| line.vertical_pos == 0)
            && para.line_segs[cursor_line - 1].vertical_pos > 0
            && !st.profile.session_edited()
            && para_has_visible_text(para)
            && fmt.line_heights.len() == para.line_segs.len())
        .then(|| {
            (cursor_line + 1..line_count).find(|&line| {
                para.line_segs[line].vertical_pos < para.line_segs[line - 1].vertical_pos
            })
        })
        .flatten()
        .filter(|&break_line| {
            scan::stored_body_reset_fragment_matches_current_flow(
                &line_scan_page,
                para,
                cursor_line,
                break_line,
                fragment_page_vpos_base.unwrap_or(0),
                0.0,
                dpi,
            )
        });
        let fragment_forced_break_line = forced_page_break_line
            .filter(|&line| line > cursor_line)
            .or(continuation_reset_line);

        let base_available_height = st.base_available_height();
        let hwp5_stored_pagination = st.profile.hwp5_stored_pagination_layout();
        let scan_with = |avail: f64, cap: Option<usize>| {
            let forced = match (fragment_forced_break_line, cap) {
                (Some(line), Some(cap)) => Some(line.min(cap)),
                (line, cap) => line.or(cap),
            };
            let scan::LineScanResult {
                end_line,
                cumulative,
                used_saved_tail_vpos_fit,
            } = scan::scan_lines(
                para,
                fmt,
                paragraphs,
                para_idx,
                cursor_line,
                line_count,
                avail,
                forced,
                native_hwp5_existing_footnote_boundary,
                fragment_page_vpos_base,
                is_tac_picture_stack,
                &line_scan_page,
                dpi,
            );
            let boundary = split::refine_split_boundary(
                para,
                fmt,
                paragraphs.get(para_idx + 1),
                cursor_line,
                line_count,
                avail,
                base_available_height,
                hwp5_stored_pagination,
                dpi,
                split::SplitBoundary {
                    end_line,
                    cumulative,
                },
            );
            (boundary, used_saved_tail_vpos_fit)
        };
        // 이 조각의 앞 줄이 참조한 각주는 뒤 줄보다 먼저 쪽 아래를 차지한다.
        // 비용은 각주 참조 줄에서만 바뀌므로, 앞 k개 참조 줄의 각주를 넣은 예산마다
        // 끝 줄을 다음 참조 줄 바로 뒤까지로 제한해 훑고 가장 긴 유효 조각을 고른다.
        let mut pending_notes: Vec<_> = st
            .own_line_notes
            .iter()
            .filter(|note| {
                note.para_index == para_idx
                    && note.line >= cursor_line
                    && note.line < line_count
                    && !st
                        .line_registered_notes
                        .contains(&(para_idx, note.control_index))
            })
            .cloned()
            .collect();
        pending_notes.sort_by_key(|note| (note.line, note.number));
        let note_levels = st.own_line_note_levels(&pending_notes, |line| {
            avail_for_lines
                - fmt.line_advances_sum(cursor_line..line)
                - fmt.line_heights.get(line).copied().unwrap_or(0.0)
        });
        let mut fragment_avail = avail_for_lines;
        let (mut boundary, mut used_saved_tail_vpos_fit) = scan_with(fragment_avail, None);
        if !note_levels.is_empty() {
            let mut best: Option<(f64, split::SplitBoundary, bool)> = None;
            for level in 0..=note_levels.len() {
                let previous = level.checked_sub(1).map(|index| note_levels[index]);
                let cap = note_levels.get(level).map(|next| next.line + 1);
                let level_avail =
                    (avail_for_lines - previous.map_or(0.0, |previous| previous.cost)).max(0.0);
                let (candidate, used) = scan_with(level_avail, cap);
                let valid = previous.is_none_or(|previous| candidate.end_line >= previous.line + 2);
                if std::env::var_os("RHWP_DIAG_OWN_NOTES").is_some() {
                    eprintln!(
                        "DIAG_OWN_NOTES pi={para_idx} cursor={cursor_line} level={level} cap={cap:?} avail={level_avail:.1} end={} valid={valid}",
                        candidate.end_line
                    );
                }
                let reached_cap = cap.is_some_and(|cap| candidate.end_line >= cap);
                if valid
                    && best
                        .as_ref()
                        .is_none_or(|(_, kept, _)| candidate.end_line > kept.end_line)
                {
                    best = Some((level_avail, candidate, used));
                }
                if !reached_cap {
                    break;
                }
            }
            if let Some((level_avail, chosen, used)) = best {
                fragment_avail = level_avail;
                boundary = chosen;
                used_saved_tail_vpos_fit = used;
            }
        }
        // [hwpx-cowork] 한/글 2022의 3줄 문단은 쪽 중간에서 2+1로 나뉘지 않는다.
        if protect_single_lines
            && fragment_forced_break_line.is_none()
            && boundary.end_line < line_count
        {
            if cursor_line == 0
                && !st.current_items.is_empty()
                && (boundary.end_line <= 1 || line_count <= 3)
            {
                st.advance_column_or_new_page_with_storage(storage)?;
                on_entry_page = false;
                continue;
            }
            if boundary.end_line + 1 == line_count && boundary.end_line > cursor_line + 1 {
                boundary.end_line -= 1;
                boundary.cumulative = fmt.line_advances_sum(cursor_line..boundary.end_line);
            }
        }
        let avail_for_lines = fragment_avail;
        let split::SplitBoundary {
            end_line,
            cumulative,
        } = boundary;
        // [hwpx-cowork] 줄 단위 분할의 예산과 끝 줄을 쪽 나눔 결정 기록에 남긴다(2026-11-16 — 문단 끝 줄이
        // 본문 밖에 놓인 까닭을 기록만으로 가릴 수 없었다).
        if crate::renderer::layout_trace_log::enabled() {
            crate::renderer::layout_trace_log::record(
                st.pages.len(),
                "splitScan",
                st.current_height,
                st.current_height + cumulative,
                format!(
                    "cursor={cursor_line} end={end_line} lines={line_count} avail={avail_for_lines:.2} page_avail={page_avail:.2} reserve={reserve:.2} sb={sp_b:.2} saved_tail={used_saved_tail_vpos_fit} entry={on_entry_page} base_available={base_available:.2} footnote={:.2} zone={:.2}",
                    st.note_share_px(), st.current_zone_y_offset
                ),
                std::panic::Location::caller(),
            );
        }

        let Some(fragment) = placement::plan_fragment(
            fmt,
            para_idx,
            cursor_line,
            line_count,
            sp_b,
            avail_for_lines,
            split::SplitBoundary {
                end_line,
                cumulative,
            },
            used_saved_tail_vpos_fit,
            require_full_advance,
            &st.current_items,
        ) else {
            st.advance_column_or_new_page_with_storage(storage)?;
            if cursor_line == 0
                && try_absorb_empty_page_start_with_storage(st, para_idx, para, storage)?
            {
                return Ok(());
            }
            on_entry_page = false;
            continue;
        };
        if matches!(&fragment.item, PageItem::FullParagraph { .. }) {
            let _ = initialize_first_paragraph_origin(st, para_idx, paragraphs, styles, dpi);
        }
        if cursor_line == 0 {
            record_stored_column_top_spacing_with_storage(
                st, paragraphs, para_idx, fmt, styles, dpi, storage,
            )?;
            // 통째 fit 실패 뒤 새 단에서 전체 문단을 수용하는 재시도도
            // 같은 첫 줄 계약을 쓴다. 항목 이름이 FullParagraph여도
            // 이 경로는 place_fitted_paragraph를 통과하지 않는다.
            if st.starts_after_overheight_whole_float(paragraphs, para_idx, dpi) {
                st.record_float_pushed_line_spacing(para_idx, sp_b);
            }
        }
        content::record_first_fragment_origin(st, &fragment.item, paragraphs);
        if std::env::var("RHWP_DIAG_SPLIT_BUDGET").is_ok() {
            eprintln!(
                "DIAG_FRAGMENT_COMMIT pi={} current={} height={} content={:?} item={:?}",
                para_idx,
                st.current_height,
                fragment.height,
                fragment.content_height,
                fragment.item,
            );
        }
        if matches!(fragment.item, PageItem::FullParagraph { .. }) {
            if let Some(content_height) = fragment.content_height {
                st.record_paragraph_content_bottom_with_storage(
                    (para_idx, end_line),
                    content_height,
                    fragment.height,
                    fragment.last_line_spacing,
                    storage,
                )?;
            }
        }
        let fragment_slack = fragment
            .content_height
            .map_or(0.0, |content| (fragment.height - content).max(0.0));
        // [hwpx-cowork] 격자 35줄 분할 때 양쪽 단에 수용한 줄 구성을 전달한다.
        grid::publish(st, para_idx, fmt, storage)?;
        st.commit_split_paragraph_fragment_with_storage(fragment, storage)?;
        st.register_own_line_notes_with_storage(
            para_idx,
            cursor_line..end_line,
            fragment_slack,
            storage,
        )?;
        if continuation_reset_line == Some(end_line) {
            st.record_stored_reset_note_fragment_with_storage(para_idx, cursor_line, storage)?;
        }

        if end_line >= line_count {
            break;
        }

        // move: 나머지 줄 → 다음 단/페이지
        st.advance_column_or_new_page_with_storage(storage)?;
        cursor_line = end_line;
        on_entry_page = false;
    };
    Ok(())
}

/// 저장된 다음 문단의 쪽 되감김 앞 줄만 떠 있는 표 위 공간에 선행 배치한다.
/// 줄 끝 컷과 실제 문단 조각을 함께 생산해 다음 쪽에서 이미 소비한 줄을 다시 그리지 않는다.
#[allow(clippy::too_many_arguments)]
pub(super) fn plan_stored_float_text_prefix(
    host: &Paragraph,
    next: &Paragraph,
    fmt: &FormattedParagraph,
    next_idx: usize,
    float: crate::renderer::float_placement::ParagraphFloatPlacement,
    current_height: f64,
    dpi: f64,
) -> Option<placement::ParagraphFragment> {
    if !next.controls.is_empty()
        || next.column_type != crate::model::paragraph::ColumnBreakType::None
        || next.stored_text_partition_is_dirty()
        || next.cell_format_vpos_dirty
        || next.line_segs.len() != fmt.line_count()
        || next.line_segs.iter().any(|line| {
            is_synthetic_line_seg(line) || line.line_height <= 0 || line.vertical_pos < 0
        })
    {
        return None;
    }
    let base = host.line_segs.first()?.vertical_pos;
    let end_line = next
        .line_segs
        .windows(2)
        .position(|pair| pair[1].vertical_pos < pair[0].vertical_pos)?
        + 1;
    let first_top = float.anchor_y
        + hwpunit_to_px(next.line_segs.first()?.vertical_pos.checked_sub(base)?, dpi);
    // 현재 줄 구성의 원점과 저장 프레임이 같은 원본 정수 단위에 있어야 한다.
    // 실제 글줄 높이까지만 fit하며 마지막 줄 뒤 간격은 개체 위 빈 띠와 겹칠 수 있다.
    if (first_top - current_height - fmt.spacing_before).abs() > dpi / 7200.0 {
        return None;
    }
    let mut top = current_height + fmt.spacing_before;
    for (idx, line) in next.line_segs[..end_line].iter().enumerate() {
        let saved_top = float.anchor_y + hwpunit_to_px(line.vertical_pos.checked_sub(base)?, dpi);
        if (saved_top - top).abs() > dpi / 7200.0 || top + fmt.line_heights[idx] > float.table_top {
            return None;
        }
        top += fmt.line_advance(idx);
    }
    placement::plan_fragment(
        fmt,
        next_idx,
        0,
        fmt.line_count(),
        fmt.spacing_before,
        (float.table_top - current_height - fmt.spacing_before).max(0.0),
        split::SplitBoundary {
            end_line,
            cumulative: fmt.line_advances_sum(0..end_line),
        },
        false,
        false,
        &[],
    )
}

/// 진입 fit을 통과한 전체 문단을 배치한다. 항목 순서 확정 뒤 흐름 메트릭을 계산한다.
#[allow(clippy::too_many_arguments)]
pub(super) fn place_fitted_paragraph(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    trim_spacing_before_for_flow: bool,
    trimmed_sb_gate: f64,
    body_bottom_vpos: Option<i32>,
    dpi: f64,
) {
    match place_fitted_paragraph_with_storage(
        st,
        para_idx,
        para,
        fmt,
        paragraphs,
        styles,
        trim_spacing_before_for_flow,
        trimmed_sb_gate,
        body_bottom_vpos,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(super) fn place_fitted_paragraph_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    trim_spacing_before_for_flow: bool,
    trimmed_sb_gate: f64,
    body_bottom_vpos: Option<i32>,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    let confirmed = spacing::confirmed_format(st, para_idx, fmt, paragraphs);
    let fmt = confirmed.as_ref().unwrap_or(fmt);
    // [hwpx-cowork] fit과 paint가 같은 격자 피치와 첫 줄 간격을 쓴다.
    grid::publish(st, para_idx, fmt, storage)?;
    let defer_preceding_float =
        placement::defer_preceding_float(&st.current_items, paragraphs, para_idx, para);
    // [#8859] 표 위 틈을 채운 본문 뒤의 흐름은 표 아래에서 이어진다. 조판은 이 표를 host 줄
    // 바로 뒤에 예약했으므로(양수 오프셋 미가산), 실제 표 아래끝은 그 예약 끝보다
    // `오프셋 − host 줄 전진` 만큼 아래다. 틈의 본문이 그보다 짧으면 표 아래끝이 하한이다.
    let deferred_float_floor = defer_preceding_float
        .then(|| placement::deferred_float_flow_floor(&st.current_items, paragraphs, para, dpi))
        .flatten()
        .map(|extra| st.current_height + extra);
    let split_float_spacing_before = match st.current_items.last() {
        _ if confirmed.is_some() => None,
        Some(PageItem::PartialTable {
            para_index,
            is_continuation: true,
            ..
        }) => paragraphs.get(*para_index).and_then(|host| {
            crate::renderer::float_placement::split_float_successor_spacing_before(
                host,
                para,
                st.current_start_height,
                fmt.spacing_before,
                st.current_height,
            )
        }),
        _ => None,
    };
    record_stored_column_top_spacing_with_storage(
        st, paragraphs, para_idx, fmt, styles, dpi, storage,
    )?;
    let after_overheight_whole_float =
        st.starts_after_overheight_whole_float(paragraphs, para_idx, dpi);
    st.insert_fitted_paragraph_with_storage(para_idx, defer_preceding_float, storage)?;
    let stored_successor_flow =
        content::stored_successor_flow(st, para, fmt, paragraphs, styles, para_idx, dpi);
    if let Some(end) = stored_successor_flow.and_then(|flow| flow.paint_end) {
        st.record_stored_paragraph_flow_end_with_storage(para_idx, end, storage)?;
    }
    // [Task #391] 다단/단단 분기:
    //   - 단단 (col_count == 1): total_height (k-water-rfp p3 311px drift 차단, #359)
    //   - 다단 (col_count > 1): height_for_fit (exam_eng 8p 정상 단 채움 복원)
    // 다단에서는 layout 이 vpos 기반으로 항목을 단별로 stacking 하므로
    // typeset 누적 시 trailing_ls 인플레이션이 단을 조기 종료시킴.
    let stored_guide_advance = content::stored_overlay_guide_advance(st, fmt, paragraphs, para_idx);
    // [hwpx-cowork] 2026-11-28 단 sk20: 저장 끝·안내 줄이 정하지 않으면 수용한 문단의 흐름 하나(`accepted_flow_with_hints` —
    // 계획 길 확정과 같은 셈).
    let accepted_flow = (stored_successor_flow.is_none() && stored_guide_advance.is_none()).then(|| {
        accepted_flow_with_hints(
            st,
            para,
            paragraphs,
            styles,
            para_idx,
            dpi,
            fmt.flow_metrics(),
            &metrics::ParagraphFlowHints {
                body_bottom_vpos,
                trim_spacing_before_for_flow,
                trimmed_sb_gate,
            },
        )
    });
    let advance = stored_successor_flow
        .map(|flow| flow.advance_end - st.current_height)
        .or(stored_guide_advance)
        .unwrap_or_else(|| accepted_flow.map_or(0.0, |flow| flow.advance));
    // 앞 단의 통째 표 뒤에서 새로 수용한 앞 간격이다. 이전 단의 저장 vpos를
    // 새 단의 원점으로 해석하거나 출력 단계의 상단 트림으로 버리지 않는다.
    // 흐름이 이미 이 간격을 포함하므로 다시 더하지 않고 확정값만 공유한다.
    if after_overheight_whole_float
        && stored_successor_flow.is_none()
        && stored_guide_advance.is_none()
        && advance + dpi / 7200.0 >= fmt.total_height
    {
        st.record_float_pushed_line_spacing(para_idx, fmt.spacing_before);
    }
    // 분할 자리차지 표 조각이 앞 간격을 품었으면 흐름에서 그만큼 덜 전진하고, 출력에
    // 같은 확정 앞 간격을 넘긴다. 트림·저장 끝이 이미 정한 전진은 건드리지 않는다.
    let absorbed_spacing_before = split_float_spacing_before
        .filter(|_| {
            stored_successor_flow.is_none()
                && stored_guide_advance.is_none()
                && advance + 0.5 >= fmt.total_height
        })
        .map(|spacing| {
            st.record_float_pushed_line_spacing(para_idx, spacing);
            (fmt.spacing_before - spacing).max(0.0)
        })
        .unwrap_or(0.0);
    let advance = advance - absorbed_spacing_before;
    if std::env::var("RHWP_DIAG_ADV").is_ok() {
        eprintln!(
            "DIAG_ADV pi={} adv={:.1} total={:.1} h4f={:.1} sb={:.1} sa={:.1} cur={:.1} columns={} page_base={:?} lazy_base={:?} dirty={} trim_before={} stored_successor={:?} stored_guide={:?}",
            para_idx,
            advance,
            fmt.total_height,
            fmt.height_for_fit,
            fmt.spacing_before,
            fmt.spacing_after,
            st.current_height,
            st.col_count,
            st.vpos_page_base,
            st.vpos_lazy_base,
            st.vpos_ladder_dirty,
            trim_spacing_before_for_flow,
            stored_successor_flow,
            stored_guide_advance,
        );
    }
    let trimmed_spacing_before = accepted_flow.map_or(0.0, |flow| flow.trimmed_spacing_before);
    // 다음 저장 표가 이 문단의 후행 간격을 사용할 수는 있어도
    // 실제 글줄 안으로 들어오면 안 된다. 수용에 쓴 구성 높이를 공유한다.
    if super::controls::stored_tac::text_controls_share_line(para)
        && fmt.line_count() > 0
        && (para_has_non_whitespace_text(para) || stored_guide_advance.is_none())
    {
        st.record_paragraph_content_bottom_with_storage(
            (para_idx, fmt.line_count()),
            stored_successor_flow.map_or_else(
                || {
                    content::stored_content_bottom(st, para, fmt, paragraphs, styles, dpi)
                        .map(|bottom| bottom - st.current_height)
                        .unwrap_or_else(|| {
                            fmt.line_content_height(
                                0..fmt.line_count(),
                                fmt.spacing_before - trimmed_spacing_before,
                            )
                        })
                },
                |flow| flow.content_bottom - st.current_height,
            ),
            advance,
            fmt.line_tail_spacing(fmt.line_count()),
            storage,
        )?;
    }
    if fmt.line_count() > 0
        && para
            .controls
            .iter()
            .any(|control| matches!(control, crate::model::control::Control::Footnote(_)))
    {
        st.record_footnote_host_content_bottom(
            para_idx,
            (fmt.height_for_fit - fmt.spacing_after - trimmed_spacing_before).max(0.0),
        );
    }
    st.apply_full_paragraph_flow(
        advance,
        if stored_successor_flow.is_some() {
            advance
        } else {
            fmt.total_height - absorbed_spacing_before
        },
        trimmed_spacing_before,
        body_bottom_vpos,
    );
    // 위의 KoPub 양쪽 정렬 재조판만 의도적으로 저장 줄 위치 관계를 무효화한다.
    // HWP3에서 변환한 HWPX를 포함한 다른 문서는 별도 이유로 조판 줄 수가 줄 수 있다.
    // 그 저장 높이를 모든 뒤 vpos에서 빼면
    // 내용이 물리 쪽 경계를 넘어 당겨진다.
    let compacted_kopub_justified = st.profile.hwpx_stored_layout()
        && para.controls.iter().any(|control| {
            matches!(control, crate::model::control::Control::Picture(picture)
                if picture.common.treat_as_char)
        })
        && styles
            .para_styles
            .get(para.para_shape_id as usize)
            .is_some_and(|style| style.alignment == crate::model::style::Alignment::Justify)
        && para.char_shapes.iter().any(|reference| {
            styles
                .char_styles
                .get(reference.char_shape_id as usize)
                .is_some_and(|style| {
                    style
                        .font_families
                        .iter()
                        .any(|face| crate::renderer::kopub_face(face).is_some())
                })
        });
    let _: () = if compacted_kopub_justified
        && para.line_segs.len() > fmt.line_heights.len()
        && para
            .line_segs
            .iter()
            .all(|seg| !super::is_synthetic_line_seg(seg))
    {
        // [hwpx-cowork] 2026-11-28 단 K9c: 저장 줄 높이 = 줄 기록의 전진 합(물리 줄마다 한 번).
        let stored_lines_height: f64 = crate::renderer::typeset::line_advance::rows_advance_px(&para.line_segs, dpi);
        let compacted_lines_height = fmt.line_advances_sum(0..fmt.line_heights.len());
        st.record_compacted_stored_rows(stored_lines_height - compacted_lines_height);
    };
    if let Some(floor) = deferred_float_floor.filter(|floor| *floor > st.current_height) {
        st.align_flow_to(floor);
    }
    Ok(())
}

/// 일반 fit 실패 뒤 atomic → tail 순서로 시도한다. 성공 시 호출자는 즉시 반환한다.
#[allow(clippy::too_many_arguments)]
pub(super) fn try_place_overflow_paragraph(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    trim_spacing_before_for_flow: bool,
    body_bottom_vpos: Option<i32>,
    available: f64,
    forced_page_break_line: Option<usize>,
    stored_page_boundary_break: bool,
    current_page_vpos_base: Option<i32>,
    dpi: f64,
) -> bool {
    match try_place_overflow_paragraph_with_storage(
        st,
        para_idx,
        para,
        fmt,
        paragraphs,
        styles,
        trim_spacing_before_for_flow,
        body_bottom_vpos,
        available,
        forced_page_break_line,
        stored_page_boundary_break,
        current_page_vpos_base,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(super) fn try_place_overflow_paragraph_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    trim_spacing_before_for_flow: bool,
    body_bottom_vpos: Option<i32>,
    available: f64,
    forced_page_break_line: Option<usize>,
    stored_page_boundary_break: bool,
    current_page_vpos_base: Option<i32>,
    dpi: f64,
    storage: &S,
) -> Result<bool, S::Error> {
    let confirmed = spacing::confirmed_format(st, para_idx, fmt, paragraphs);
    let fmt = confirmed.as_ref().unwrap_or(fmt);
    let page = st.paragraph_overflow_page(current_page_vpos_base);
    if overflow::atomic_overflow_fits(
        para,
        fmt,
        paragraphs,
        para_idx,
        &page,
        available,
        stored_page_boundary_break,
        dpi,
    ) {
        st.begin_atomic_overflow_paragraph_with_storage(para_idx, storage)?;
        let stored_flow =
            content::stored_successor_flow(st, para, fmt, paragraphs, styles, para_idx, dpi);
        if let Some(end) = stored_flow.and_then(|flow| flow.paint_end) {
            st.record_stored_paragraph_flow_end_with_storage(para_idx, end, storage)?;
        }
        let advance = stored_flow.map_or_else(
            || {
                fmt.flow_advance_height(
                    para,
                    st.col_count,
                    trim_spacing_before_for_flow,
                    spacing_restoration_unavailable(st, paragraphs, styles, para_idx, dpi),
                    false,
                )
            },
            |flow| flow.advance_end - st.current_height,
        );
        st.advance_atomic_overflow_paragraph(
            advance,
            if stored_flow.is_some() {
                advance
            } else {
                fmt.total_height
            },
            body_bottom_vpos,
        );
        return Ok(true);
    }
    let tail_allowance = overflow::tail_overflow_candidate(
        para,
        fmt,
        paragraphs,
        para_idx,
        &page,
        forced_page_break_line,
        dpi,
    );
    if tail_allowance.allowed {
        let first_line_advance = fmt.line_advance(0);
        // 다음 문단이 어차피 쪽나누기로 페이지를 끝내므로, 다음 페이지 layout clamp 를
        // 막으려던 LAYOUT_DRIFT_SAFETY_PX(현재 페이지 한정) 여유는 이 경우 의미가 없다.
        // 따라서 safety 를 뺀 `available` 이 아니라 진짜 본문 하단(각주/존 차감 포함)인
        // available_height() 를 기준으로 초과량을 잰다.
        let true_available = st.available_height();
        // 초과량이 한 줄 미만(폰트 drift)일 때만 통째 배치.
        // (full-place 체크를 이미 통과 못 했으므로 overflow > -safety. 진짜 본문 하단
        //  기준으로 한 줄 미만 초과면 마지막 줄 spill 대신 통째 배치.)
        let overflow = st.current_height + fmt.height_for_fit - true_available;
        // [#7429] 문서 근거 없는 잉크 없는 꼬리는 줄이 **온전히** 들어가야 한다 — 한/글은
        // +100 HWPUNIT(1.3px)만 넘쳐도 다음 쪽으로 넘긴다. drift 안전마진을 뺀 `available`
        // 대신 진짜 본문 하단으로 재는 것은 그대로 두어, 줄이 들어가는 빈 꼬리는 마진 때문에
        // 밀리지 않는다.
        let within_limit = if tail_allowance.requires_whole_line {
            overflow <= 0.0
        } else {
            // 글자 있는 마지막 줄의 시작점도 본문 안에 있어야 한다. 줄간격을
            // 포함한 한 걸음보다 초과량이 작아도 새 줄 전체가 밖에서 시작할 수
            // 있다. 그 줄은 글꼴 잉크의 미세한 spill이 아니라 다음 쪽 소속이다.
            // 잉크 없는 꼬리의 별도 저장 경계 계약은 유지한다.
            let last_line_starts_inside = para.text.trim().is_empty()
                || fmt.line_count().checked_sub(1).is_some_and(|last| {
                    st.current_height + fmt.spacing_before + fmt.line_advances_sum(0..last)
                        < true_available
                });
            overflow < first_line_advance && last_line_starts_inside
        };
        if within_limit {
            st.commit_tail_overflow_paragraph_with_storage(
                para_idx,
                fmt.total_height,
                body_bottom_vpos,
                storage,
            )?;
            return Ok(true);
        }
    }
    Ok(false)
}

/// 일반 fit/넘침 허용 실패 뒤 빈 구성 결과 또는 분할 진입을 조정한다.
#[allow(clippy::too_many_arguments)]
pub(super) fn place_after_failed_fit(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    trim_spacing_before_for_flow: bool,
    trimmed_sb_gate: f64,
    body_bottom_vpos: Option<i32>,
    available: f64,
    require_full_advance: bool,
    mut safety: SplitSafety,
    stored_vpos_rewind_break: bool,
    stored_vpos_rewind_overflow_break: bool,
    forced_page_break_line: Option<usize>,
    native_hwp5_existing_footnote_boundary: Option<
        super::notes::footnotes::boundary::NativeHwp5FootnoteBodyBoundary,
    >,
    current_page_vpos_base: Option<i32>,
    dpi: f64,
) {
    match place_after_failed_fit_with_storage(
        st,
        para_idx,
        para,
        fmt,
        paragraphs,
        styles,
        trim_spacing_before_for_flow,
        trimmed_sb_gate,
        body_bottom_vpos,
        available,
        require_full_advance,
        safety,
        stored_vpos_rewind_break,
        stored_vpos_rewind_overflow_break,
        forced_page_break_line,
        native_hwp5_existing_footnote_boundary,
        current_page_vpos_base,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(super) fn place_after_failed_fit_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    trim_spacing_before_for_flow: bool,
    trimmed_sb_gate: f64,
    body_bottom_vpos: Option<i32>,
    available: f64,
    require_full_advance: bool,
    mut safety: SplitSafety,
    stored_vpos_rewind_break: bool,
    stored_vpos_rewind_overflow_break: bool,
    forced_page_break_line: Option<usize>,
    native_hwp5_existing_footnote_boundary: Option<
        super::notes::footnotes::boundary::NativeHwp5FootnoteBodyBoundary,
    >,
    current_page_vpos_base: Option<i32>,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    let original_fmt = fmt;
    let confirmed = spacing::confirmed_format(st, para_idx, fmt, paragraphs);
    let fmt = confirmed.as_ref().unwrap_or(fmt);
    // split: 줄 단위 분할
    let line_count = fmt.line_heights.len();
    // [#2004] tac(글자처럼) 전면 그림이 줄마다 하나씩 쌓인 "이미지 스택" 문단은 저장
    // LINE_SEG 가 각 줄 vpos=0(각자 쪽 상단)으로 인코딩되어, 아래 hwp_authoritative
    // (다음 줄 vpos==0 이고 현재 줄 bottom 이 본문 안이면 현재 쪽 유지) 가 모든 줄을 한
    // 쪽에 쌓아 버린다. 이 문단만 hwp_authoritative 를 끄고 줄별 fit 분할(쪽당 1장)로
    // 되돌린다. 게이트는 formatter 의 stacked_tac_picture_heights 와 동일 의미.
    let tac_picture_only_para = para_is_treat_as_char_picture_only(para);
    let is_tac_picture_stack = tac_picture_only_para
        && line_count >= 2
        && fmt
            .line_heights
            .iter()
            .all(|h| *h > st.base_available_height() * 0.5);
    if line_count == 0 {
        st.begin_empty_line_paragraph_with_storage(para_idx, storage)?;
        // [Task #391] 다단/단단 분기:
        //   - 단단 (col_count == 1): total_height (k-water-rfp p3 311px drift 차단, #359)
        //   - 다단 (col_count > 1): height_for_fit (exam_eng 8p 정상 단 채움 복원)
        // 다단에서는 layout 이 vpos 기반으로 항목을 단별로 stacking 하므로
        // typeset 누적 시 trailing_ls 인플레이션이 단을 조기 종료시킴.
        let advance = fmt.flow_advance_height(
            para,
            st.col_count,
            trim_spacing_before_for_flow,
            spacing_restoration_unavailable(st, paragraphs, styles, para_idx, dpi),
            false,
        );
        let trimmed_spacing_before = trimmed_sb_gate
            * fmt.flow_trimmed_spacing_before(
                para,
                st.col_count,
                trim_spacing_before_for_flow,
                spacing_restoration_unavailable(st, paragraphs, styles, para_idx, dpi),
                false,
            );
        st.apply_full_paragraph_flow(
            advance,
            fmt.total_height,
            trimmed_spacing_before,
            body_bottom_vpos,
        );
        return Ok(());
    }

    let base_available = st.base_available_height();

    let entry_fit = split_entry::inspect_entry(
        para,
        fmt,
        paragraphs,
        para_idx,
        line_count,
        available,
        &st.paragraph_split_entry_page(),
        stored_lines::stored_frame_prefix_consumed_before_page(st, paragraphs, para_idx, styles),
        dpi,
    );
    if entry_fit.hangul2024_split_refit && !para_has_visible_text(para) && para.controls.is_empty()
    {
        st.mark_blank_paragraph_spill(para_idx);
    }
    // [hwpx-cowork] 2026-11-24 문단 보호(keepLines=1) — 저장 줄이 없는 합성 문단.
    // section.rs 의 사전 검사(`keep_synthetic_paragraph_together`)는 vpos 정렬·배제 띠·각주
    // 차감 전에 돌아, 정렬 뒤 전체 fit 이 실패해도 분할 경로로 떨어졌다(한/글 2022 COM 실측:
    // keepLines=1 인 그림+주석 문단이 남은 높이에 다 안 들어가면 문단 통째로 다음 쪽 첫머리,
    // keepLines=0 이면 분할). 한 쪽에 통째로 들어가는 문단만 넘기고, 한 쪽보다 큰 문단은 계속 나눈다.
    let keep_lines_advance = st.col_count == 1
        && st.wrap_around_cs < 0
        && !st.current_items.is_empty()
        && line_count > 1
        && !para.line_segs.is_empty()
        && para.line_segs.iter().all(is_synthetic_line_seg)
        && styles
            .para_styles
            .get(para.para_shape_id as usize)
            .is_some_and(|style| style.keep_lines)
        && para.controls.iter().all(|control| match control {
            crate::model::control::Control::Table(table) => table.common.treat_as_char,
            crate::model::control::Control::Picture(picture) => picture.common.treat_as_char,
            crate::model::control::Control::Shape(shape) => shape.common().treat_as_char,
            crate::model::control::Control::Equation(eq) => eq.common.treat_as_char,
            crate::model::control::Control::Form(form) => form.common.treat_as_char,
            other => crate::renderer::composer::control_is_width_neutral_marker(other),
        })
        // [hwpx-cowork] 글로만 된 38줄 보호 문단은 25줄 뒤에서 이월한 뒤 33+5로 나뉜다.
        && (para.controls.is_empty() || fmt.height_for_fit <= base_available);
    if keep_lines_advance
        || split_entry::should_advance(
            para,
            &entry_fit,
            available,
            stored_vpos_rewind_break,
            stored_vpos_rewind_overflow_break,
            &st.paragraph_split_entry_page(),
            dpi,
        )
    {
        if entry_fit.empty_zone_first_line_overflows {
            // 부분 쪽의 어느 단에도 첫 줄이 들어가지 않으면 다음 쪽에서 시작한다.
            let opening_zone = st.current_column == 0;
            let opening_spacing = st.current_zone_design_spacing_px / 2.0;
            st.force_new_page_with_storage(storage)?;
            if opening_zone {
                st.align_zone_origin(opening_spacing);
                st.restart_zone_columns();
            }
        } else {
            st.advance_column_or_new_page_with_storage(storage)?;
        }
        if try_absorb_empty_page_start_with_storage(st, para_idx, para, storage)? {
            return Ok(());
        }
        // [hwpx-cowork] 2026-12-19 ENG C4: 첫 줄이 앞 단 끝에 들지 않아 통째 넘긴 저장 줄 없는 문단은 넘긴 단에서 시작한다 — 그 시작을
        // 다시 적는다(단을 바꿀 때 `column_generated_para_starts` 가 비워져 앞 단의 시작만 남았다). 문단 기준 개체의 원점(`section/controls.rs`
        // host_top)이 이 기록을 읽는다 — 한/글 2022 시험지 e5sq sq-flow·sq-flow-tac(앞 쪽 끝에서 넘어간 빈 host 의 본문 폭 어울림 그림 아래로
        // 뒤 문단 20000, 엔진은 띠를 등록하지 않아 1980 — 말뭉치 25-1 2단계 p36~p41 꼴).
        if crate::renderer::para_has_no_stored_line_segs(para)
            && !st.endnote_para_base.is_some_and(|base| para_idx >= base)
        {
            st.record_generated_para_start(para_idx);
        }
        // [hwpx-cowork] 2026-12-22 ups093: 넘긴 쪽 맨 위를 앞 쪽 앵커의 그림이 차지했으면 이 문단의 앞 간격은 그 띠에 묻힌다 — 앞 쪽에서 잰
        // 앞 간격 몫(`float_successor_shared_spacing_px`)은 새 쪽 띠를 모르므로 여기서 문단 위를 그만큼 올린다(첫 줄 = 띠 아래끝).
        let shared = crate::renderer::float_placement::stored_frame_successor_shared_spacing_px(
            &st.paragraph_float_placements,
            para_idx,
            fmt.spacing_before,
            st.current_height,
        );
        if shared > 0.0 && st.current_items.is_empty() {
            st.align_flow_to((st.current_height - shared).max(0.0));
        }
        st.record_moved_para_start(para_idx);
        safety.entry = safety.continuation;
    }

    place_split_paragraph_with_storage(
        st,
        para_idx,
        para,
        original_fmt,
        paragraphs,
        styles,
        line_count,
        base_available,
        safety,
        forced_page_break_line,
        native_hwp5_existing_footnote_boundary,
        current_page_vpos_base,
        is_tac_picture_stack,
        require_full_advance,
        dpi,
        storage,
    )?;

    Ok(())
}

/// 문단 진입 조정과 1회성 fit 예산 소비 결과. 실제 분할 경계는 이후에 계산한다.
pub(super) struct FitBudget {
    pub strict_after_empty_host_float: bool,
    pub layout_drift_safety_px: f64,
    pub split_safety: SplitSafety,
    pub prev_is_partial_table: bool,
    pub available: f64,
}

/// 저장 꼬리 → 진단 → 편집 그림 이월 → 보정 소비 → float 배제 → 예산 순서를 보존한다.
pub(super) fn prepare_fit_budget(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    session_edited: bool,
    dpi: f64,
) -> FitBudget {
    match prepare_fit_budget_with_storage(
        st,
        para_idx,
        para,
        fmt,
        paragraphs,
        session_edited,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(super) fn prepare_fit_budget_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    session_edited: bool,
    dpi: f64,
    storage: &S,
) -> Result<FitBudget, S::Error> {
    if entry::stored_tail_fills_page(
        para_idx,
        para,
        paragraphs,
        st.profile.hwp5_stored_pagination_layout() || st.profile.hwpx_stored_layout(),
        st.current_height,
        dpi,
        || st.available_height(),
    ) {
        st.fill_paragraph_entry_page_tail();
    }

    // [#2243 진단] 문단 진입 시 누적 높이 — 항목별 실소비 델타 추적용. 동작 불변.
    if std::env::var("RHWP_DIAG_FLOW").is_ok() {
        eprintln!(
            "DIAG_FLOW pi={} cur_h={:.1} page={} items={} ct={:?} col={} start={} anchor={} page_base={:?} lazy_base={:?} stored={} dirty={} first={:?}",
            para_idx,
            st.current_height,
            st.pages.len(),
            st.current_items.len(),
            para.column_type,
            st.current_column,
            st.current_start_height,
            st.vpos_col_anchor,
            st.vpos_page_base,
            st.vpos_lazy_base,
            st.vpos_page_base_stored,
            st.vpos_ladder_dirty,
            st.current_items.first(),
        );
        eprintln!(
            "DIAG_FLOW_METRICS pi={} heights={:?} spacings={:?} total={} fit={} before={} after={}",
            para_idx,
            fmt.line_heights,
            fmt.line_spacings,
            fmt.total_height,
            fmt.height_for_fit,
            fmt.spacing_before,
            fmt.spacing_after,
        );
    }

    if entry::edited_picture_requires_transition(
        para,
        fmt,
        session_edited,
        !st.current_items.is_empty(),
        st.current_height,
        dpi,
        || st.available_height(),
    ) {
        st.advance_column_or_new_page_with_storage(storage)?;
    }

    let strict_after_empty_host_float = st.take_strict_paragraph_fit(para);
    // 같은 재조판 글줄 상자를 fit과 배치가 소비하면 별도 drift를 예약하지 않는다.
    // 개체의 명시적 점유·각주·float 배제는 아래 실제 예산에서 계속 차감한다.
    // [hwpx-cowork] Exact reflow still observes Hancom's exclusive HU boundary.
    let layout_drift_safety_px = fit::paragraph_layout_drift_safety_px(paragraphs, para);
    let prev_is_partial_table =
        matches!(st.current_items.last(), Some(PageItem::PartialTable { .. }));
    let safety = st.take_paragraph_safety_margin(
        strict_after_empty_host_float,
        prev_is_partial_table,
        layout_drift_safety_px,
    );
    let exclusion_probe_height = fit::exclusion_probe_height(fmt);
    // [#7687] 띠 아래로 보낸 첫 줄은 앞 간격을 띠 안에서 흡수한다 — 저장 사다리가 있는 HWP5
    // (#6761 90/90)와 저장 줄이 없어 재조판하는 문단(합성 H6 정본). 저장 줄이 있는 HWPX 는
    // 생성기별로 갈려 종전(미흡수)을 유지한다. 배치 `band_absorbed_spacing_before` 와 같은 조건.
    let absorbed_spacing_before = if st.profile.hwp5_stored_pagination_layout()
        || crate::renderer::para_has_no_stored_line_segs(para)
    {
        fmt.spacing_before.max(0.0)
    } else {
        0.0
    };
    st.apply_visible_float_exclusions_absorbing(
        exclusion_probe_height,
        absorbed_spacing_before,
        Some(para_idx),
    );
    // [hwpx-cowork] 앵커 앞 문단도 쪽·종이 기준 자리차지 띠에 밀리도록 시작을 기록한다
    // (`register_page_anchored_topbottom_band`). 저장 줄 없는 본문 문단만.
    if crate::renderer::para_has_no_stored_line_segs(para)
        && !st
            .endnote_para_base
            .is_some_and(|base| para_idx >= base)
    {
        st.record_generated_para_start(para_idx);
    }
    // 배제 처리가 저장된 표 끝으로 커서를 다시 옮긴 경우에도 동일한
    // 원본 후속 줄 계약을 소비한다. paint는 같은 공유 간격을 적용한다.
    let shared = crate::renderer::float_placement::stored_visible_host_successor_spacing(
        &st.current_items,
        paragraphs,
        para_idx,
        fmt.spacing_before,
        (st.profile.hwpx_stored_layout() || st.profile.hwp5_stored_pagination_layout())
            && !st.profile.session_edited(),
        st.current_height,
        dpi,
    );
    st.reclaim_flow_by(shared.min(st.current_height));
    st.resolve_computed_float_first_line(para_idx, fmt, dpi);
    st.release_bottom_fixed_exclusion_below_band();
    let tail_overflow =
        st.take_paragraph_tail_overflow(strict_after_empty_host_float, fmt.height_for_fit);
    let available = (st.available_height() - safety + tail_overflow).max(0.0);

    Ok(FitBudget {
        strict_after_empty_host_float,
        layout_drift_safety_px,
        split_safety: SplitSafety {
            entry: safety,
            continuation: layout_drift_safety_px,
        },
        prev_is_partial_table,
        available,
    })
}

/// 다단 분기 전에만 검사한다. 흡수 시 항목이나 숨김 횟수를 추가하지 않는다.
pub(super) fn try_absorb_rowbreak_guide(
    st: &mut TypesetState,
    prev_is_partial_table: bool,
    para: &Paragraph,
    paragraphs: &[Paragraph],
    para_idx: usize,
    dpi: f64,
) -> bool {
    match try_absorb_rowbreak_guide_with_storage(
        st,
        prev_is_partial_table,
        para,
        paragraphs,
        para_idx,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(super) fn try_absorb_rowbreak_guide_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    prev_is_partial_table: bool,
    para: &Paragraph,
    paragraphs: &[Paragraph],
    para_idx: usize,
    dpi: f64,
    storage: &S,
) -> Result<bool, S::Error> {
    if empty::hide_rowbreak_guide(
        prev_is_partial_table,
        para,
        paragraphs,
        para_idx,
        st.current_height,
        dpi,
    ) {
        st.hide_empty_paragraph_with_storage(para_idx, storage)?;
        return Ok(true);
    }
    Ok(false)
}

/// 저장 줄 상자가 본문 높이를 넘으면 빈 꼬리 흡수에서 보존한다.
/// Enter 재조판은 쪽 경계에서 vpos를 되감지 않으므로 이 줄은 실제 흐름을 점유한다.
pub(super) fn stored_line_overflows_body(para: &Paragraph, body_height: f64, dpi: f64) -> bool {
    let body_height_hu = crate::renderer::px_to_hwpunit(body_height, dpi);
    para.line_segs
        .first()
        .is_some_and(|ls| ls.vertical_pos.saturating_add(ls.line_height) > body_height_hu)
}

/// 다단 조판의 조기 반환 뒤에서만 실행한다. 숨김 옵션의 페이지 수명과 구역 끝 처리를 구분한다.
#[allow(clippy::too_many_arguments)]
pub(super) fn try_absorb_empty_paragraph(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    is_last_in_section: bool,
    available: f64,
    layout_drift_safety_px: f64,
) -> bool {
    match try_absorb_empty_paragraph_with_storage(
        st,
        para_idx,
        para,
        fmt,
        is_last_in_section,
        available,
        layout_drift_safety_px,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(super) fn try_absorb_empty_paragraph_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    is_last_in_section: bool,
    available: f64,
    layout_drift_safety_px: f64,
    storage: &S,
) -> Result<bool, S::Error> {
    // [Task #362] 한컴 빈 줄 감추기 (SectionDef bit 19, hide_empty_line):
    // 빈 paragraph 가 현재 공간을 overflow 시키면 height=0 으로 처리 (페이지 당 최대 2개).
    // Paginator (engine.rs:85-106) 와 동일 시멘틱.
    // (kps-ai p67~70 case: PartialTable 후속 빈 paragraphs 가 다수 발생, 한컴은 표시 안 함.)
    if st.hide_empty_line {
        if try_absorb_empty_page_start_with_storage(st, para_idx, para, storage)? {
            return Ok(true);
        }
        if empty::hide_overflowing_empty(
            para,
            fmt,
            !st.current_items.is_empty(),
            st.current_height,
            available,
            st.hidden_empty_lines,
        ) {
            st.commit_counted_hidden_paragraph_with_storage(para_idx, storage)?;
            return Ok(true);
        }
    }
    // 마지막 빈 문단도 유효한 줄 상자를 소유한다. 저장 줄이 이미 본문 밖에
    // 있으면 미세 drift용 Unadvanced 처리로 그 소유를 없애지 않는다.
    if stored_line_overflows_body(para, st.layout.body_area.height, st.layout.dpi) {
        return Ok(false);
    }
    Ok(
        match empty::trailing_disposition(
            para,
            fmt,
            is_last_in_section,
            available,
            layout_drift_safety_px,
            &st.paragraph_empty_tail_page(),
        ) {
            empty::TailDisposition::Continue => false,
            empty::TailDisposition::Unadvanced => {
                st.place_unadvanced_empty_paragraph_with_storage(para_idx, storage)?;
                true
            }
        },
    )
}

/// 쪽 진입 후 재시도에서도 첫 빈 줄 감추기를 동일하게 적용한다.
fn try_absorb_empty_page_start_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    storage: &S,
) -> Result<bool, S::Error> {
    if !st.hide_empty_line {
        return Ok(false);
    }
    st.begin_empty_paragraph_page();
    if st.hidden_empty_lines < 2
        && crate::renderer::pagination::page_starts_with_hidden_empty_lines(
            para,
            &st.current_items,
            &st.hidden_empty_paras,
        )
    {
        st.commit_counted_hidden_paragraph_with_storage(para_idx, storage)?;
        st.set_hidden_line_reflow_active(true);
        return Ok(true);
    }
    Ok(false)
}

pub(super) struct WholeFitDecision {
    pub fits: bool,
    pub stored_vpos_rewind_break: bool,
    pub stored_vpos_rewind_overflow_break: bool,
}

/// 기존 각주 경계는 선택된 강제 경계와 별도로 후속 줄 스캔에서도 소비한다.
pub(super) struct ForcedPageBoundary {
    pub native_hwp5_existing_footnote_boundary:
        Option<super::notes::footnotes::boundary::NativeHwp5FootnoteBodyBoundary>,
    pub current_page_vpos_base: Option<i32>,
    pub forced_page_break_line: Option<usize>,
    pub anchored_stored_body_reset_line: Option<usize>,
}

/// 기존 각주 경계를 먼저 조회하고, 저장/각주/그림 후보를 원래 단락 순서로 선택한다.
/// 이 조정자는 읽기 전용이다. 각주 측정 helper의 좁은 관측 경계 분리는 R4에 남긴다.
/// 일반 줄 분할과 구분되는 저장 다단 경로. 선택된 경계가 있으면 기존처럼 이 경로가
/// 문단을 소비한다. 유효 조각이 없어 루프를 종료해도 일반 fit 경로로 재진입하지 않는다.
pub(super) fn try_place_multicolumn_paragraph(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    dpi: f64,
) -> bool {
    match try_place_multicolumn_paragraph_with_storage(
        st,
        para_idx,
        para,
        fmt,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(super) fn try_place_multicolumn_paragraph_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    dpi: f64,
    storage: &S,
) -> Result<bool, S::Error> {
    let col_breaks = columns::detect_breaks_with_storage(
        para,
        st.col_count,
        st.current_column,
        st.current_endnote_flow,
        st.base_available_height(),
        dpi,
        storage,
    )?;
    if col_breaks.len() <= 1 {
        return Ok(false);
    }
    // [hwpx-cowork] X1: 실제 저장 단 경계가 있는 두 단도 같은 격자 줄 구성을 내보낸다.
    let grid = fmt.computed_paragraph.as_ref().is_some_and(|comp| comp.grid_spacing.is_some());
    let line_count = fmt.line_heights.len();
    for (bi, &break_start) in col_breaks.iter().enumerate() {
        let break_end = if bi + 1 < col_breaks.len() {
            col_breaks[bi + 1]
        } else {
            line_count
        };
        let Some(mut fragment) =
            columns::plan_fragment(para_idx, fmt, break_start, break_end, line_count)
        else {
            break;
        };
        if grid {
            // 단을 닫으면 구성 기록이 그 단으로 이동하므로 조각마다 발행한다.
            grid::publish(st, para_idx, fmt, storage)?;
            // 첫 조각은 이미 앞 간격을 받았다. 이월은 저장된 단 시작 위끝을 쓴다.
            fragment.height += if break_start == 0 {
                fmt.spacing_before
            } else {
                hwpunit_to_px(para.line_segs[break_start].vertical_pos, dpi)
            };
        }
        if break_end >= line_count {
            // [hwpx-cowork] 2026-12-22 ups093: 단을 넘어 나뉜 문단도 마지막 조각 뒤에 문단 아래 간격이 있다(통 문단과 같음). 한/글 2022 줄 기록
            // basic/treatise 문단 21→22: 끝 줄 2996 + 1580 + 아래 200 + 위 200 = 4976, 종전 엔진 4777.
            fragment.height += fmt.spacing_after;
        }
        st.commit_multicolumn_paragraph_fragment_with_storage(fragment, storage)?;
        // 마지막 조각이 아니면 다음 단으로 진행.
        if bi + 1 < col_breaks.len() {
            st.advance_after_multicolumn_fragment_with_storage(storage)?;
        }
    }
    Ok(true)
}
