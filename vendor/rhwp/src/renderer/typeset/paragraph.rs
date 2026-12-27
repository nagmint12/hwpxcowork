//! 글 문단을 단에 놓는다. 줄 고리 계획(`typeset/inline_flow.rs`)이 맡지 않는 문단만 여기로 온다.
//!
//! 규칙은 하나다: 줄의 아래끝이 단의 남은 높이보다 위면 이 단에 놓고, 아니면 다음 단으로 넘긴다.
//! 파일에 적힌 줄의 세로 자리와 쪽 경계는 묻지 않는다(2026-12-27 — 한/글 2022 는 그 값을 읽지 않는다).

pub(super) mod context;
pub(super) mod fit;
pub(super) mod flow;
pub(super) mod format;
// [hwpx-cowork] 문단 구성 결과의 기억(열쇠·보관 꼴).
pub(super) mod format_memo;
// [hwpx-cowork] 편집 가능한 본문 일반 글줄의 구역 격자.
pub(crate) mod grid;
pub(super) mod line_queries;
pub(super) mod metrics;

use super::fit_boundary::body_fits_below;
use super::section::heading::holds_only_line_objects;
use super::TypesetState;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::pagination::PageItem;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::storage::Storage;
use metrics::FormattedParagraph;

/// 한 단에 놓을 문단 조각. 상태는 다시 재지 않고 그대로 적용한다.
pub(in crate::renderer::typeset) struct ParagraphFragment {
    pub item: PageItem,
    /// 흐름이 나아갈 높이(앞·뒤 간격과 줄 간격까지).
    pub height: f64,
    /// 줄·문단 뒤 간격을 뺀 점유 높이.
    pub content_height: f64,
    pub last_line_spacing: Option<f64>,
}

/// 통째로 드는 문단을 놓는다.
pub(super) fn place_fitted_paragraph_with_storage<S: Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    storage: &S,
) -> Result<(), S::Error> {
    // [hwpx-cowork] A-06. fit과 paint가 같은 격자 피치와 첫 줄 간격을 쓴다.
    grid::publish(st, para_idx, fmt, storage)?;
    st.append_item_with_storage(PageItem::FullParagraph { para_index: para_idx }, storage)?;
    let lines = fmt.line_count();
    // 뒤 표가 이 문단의 줄 안으로 들어오지 않게 글줄의 아래끝을 적는다.
    if lines > 0 && super::controls::stored_tac::text_controls_share_line(para) {
        st.record_paragraph_content_bottom_with_storage(
            (para_idx, lines),
            fmt.line_content_height(0..lines, fmt.spacing_before),
            fmt.total_height,
            fmt.line_tail_spacing(lines),
            storage,
        )?;
    }
    if lines > 0 && para.controls.iter().any(|control| matches!(control, Control::Footnote(_))) {
        st.record_footnote_host_content_bottom(para_idx, (fmt.height_for_fit - fmt.spacing_after).max(0.0));
    }
    st.advance_past_paragraph(fmt.total_height);
    Ok(())
}

/// 나누지 않고 다음 단으로 보내는 문단인가 — '문단 보호'(keepLines). 단에 앞서 선 줄이 있을 때만이다(없으면 물릴 데가 없다).
fn keeps_lines_together(
    st: &TypesetState,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
) -> bool {
    // [hwpx-cowork] 2026-11-24 한/글 2022 COM 실측: keepLines=1 인 그림+주석 문단이 남은 높이에 다 안 들어가면 문단 통째로 다음 쪽 첫머리,
    // keepLines=0 이면 분할. 한 쪽에 통째로 들어가는 문단만 넘기고, 한 쪽보다 큰 문단은 계속 나눈다.
    st.col_count == 1
        && st.wrap_around_cs < 0
        && fmt.line_count() > 1
        && st.first_lined_paragraph(paragraphs, styles).is_some()
        && styles.para_styles.get(para.para_shape_id as usize).is_some_and(|style| style.keep_lines)
        && holds_only_line_objects(para)
        // [hwpx-cowork] A-02. 글로만 된 38줄 보호 문단은 25줄 뒤에서 이월한 뒤 33+5로 나뉜다.
        && (para.controls.is_empty() || fmt.height_for_fit <= st.base_available_height())
}

/// 통째로 들지 않는 문단을 놓는다: 첫 줄도 들지 않거나 나누지 않는 문단이면 다음 단에서 시작하고, 드는 줄까지 놓으며 이어 간다.
/// `reserved_break` = 이 단에 잡은 각주 자리 때문에 다음 단에서 시작할 줄.
pub(super) fn place_after_failed_fit_with_storage<S: Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    mut reserved_break: Option<usize>,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    if fmt.line_count() == 0 {
        st.append_item_with_storage(PageItem::FullParagraph { para_index: para_idx }, storage)?;
        st.advance_past_paragraph(fmt.total_height);
        return Ok(());
    }
    // [#8149] 첫 줄은 문단 앞 간격 뒤에 놓인다.
    let first_line_fits = fit::column_room(st) - fmt.spacing_before.max(0.0) >= fmt.line_heights[0];
    let mut moved = false;
    if !st.current_items.is_empty() {
        if !first_line_fits || keeps_lines_together(st, para, fmt, paragraphs, styles) {
            st.advance_column_or_new_page_with_storage(storage)?;
            moved = true;
        }
    } else if !first_line_fits && st.current_zone_y_offset > 0.0 {
        // 쪽 가운데서 시작한 띠의 어느 단에도 첫 줄이 들지 않으면 띠째 다음 쪽 맨 위에서 시작한다.
        st.force_new_page_with_storage(storage)?;
        moved = true;
    }
    if moved {
        st.start_below_carried(fmt.spacing_before);
        // [hwpx-cowork] 2026-12-19 ENG C4: 문단 기준 개체의 원점(`section/controls.rs` 의 host_top)이 이 기록을 읽는다 — 한/글 2022 시험지 e5sq
        // sq-flow·sq-flow-tac(앞 쪽 끝에서 넘어간 빈 host 의 본문 폭 그림 아래로 뒤 문단 20000).
        st.record_generated_para_start(para_idx);
        st.record_moved_para_start(para_idx);
        reserved_break = None; // 각주 자리는 앞 단의 것이었다.
    }
    place_split_paragraph_with_storage(st, para_idx, para, fmt, paragraphs, styles, reserved_break, dpi, storage)
}

/// 단마다 드는 줄까지 놓는다.
fn place_split_paragraph_with_storage<S: Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    reserved_break: Option<usize>,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    let line_count = fmt.line_count();
    // [hwpx-cowork] A-02·A-06. 한/글 2022 본문 4줄의 1+3은 0+4, 3+1은 2+2. 빈 쪽에서 시작한 67줄은 33+32+2.
    // [hwpx-cowork] 2026-12-26 글자처럼 개체도 줄 하나다: 글 한 줄 뒤에 글자처럼 표가 든 두 줄 문단은 표가 안 들면 문단째 넘어간다.
    let widow_orphan = st.col_count == 1
        && st.wrap_around_cs < 0
        && holds_only_line_objects(para)
        && styles.para_styles.get(para.para_shape_id as usize).is_some_and(|style| style.widow_orphan);
    let mut cursor = 0;
    let mut on_entry_page = true;
    let mut filled_columns = 0usize;
    let mut ended_inside = false;
    while cursor < line_count {
        let lead = if cursor == 0 { fmt.spacing_before } else { 0.0 };
        st.start_below_carried(lead);
        let room = (fit::column_room(st) - lead).max(0.0);
        // [hwpx-cowork] 2026-12-25 앞 쪽에서 넘어온 개체가 단을 채워 다음 줄도 안 들면 그 단에는 글을 두지 않는다. 한 줄이라도 들면 거기까지 둔다
        // (한/글 2022 시험지 y1_full: 표 64,662·64,700, 그림 65,000 아래 글 0줄, 표 63,800 아래 1줄. 본문 65,762 · 줄 1,100).
        // 새 길로 놓은 표만 든 단도 같다. 앞 쪽에서 이어진 각주가 단을 채운 쪽도 같다 — 그 쪽에는 본문이 없다.
        let below_tables = !st.current_items.is_empty() && st.first_lined_paragraph(paragraphs, styles).is_none();
        let below_carried = !on_entry_page || cursor > 0 || below_tables || (st.current_items.is_empty() && !st.page_start_stored_frames.is_empty());
        let beside_notes = st.notes_may_fill_the_column() && (!on_entry_page || st.current_items.is_empty());
        let most_columns = if beside_notes { 1024 } else { 128 };
        if (below_carried && st.current_height > 0.0 || beside_notes)
            && filled_columns < most_columns
            && !body_fits_below(fmt.line_heights[cursor], room + fit::SEAT_PX, dpi)
        {
            filled_columns += 1;
            st.advance_for_rest_with_storage(ended_inside, storage)?;
            on_entry_page = false;
            continue;
        }

        let stop = reserved_break.filter(|&line| line > cursor);
        // `room` 에 드는 줄까지(적어도 한 줄).
        let reach = |room: f64, cap: Option<usize>| {
            let stop = match (stop, cap) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
            let (mut end, mut height) = (cursor, 0.0);
            while end < line_count && (end == cursor || stop != Some(end) && height + fmt.line_heights[end] <= room) {
                height += fmt.line_advance(end);
                end += 1;
            }
            end
        };
        // 이 조각의 앞 줄이 참조한 각주는 뒤 줄보다 먼저 쪽 아래를 차지한다. 비용은 각주 참조 줄에서만 바뀌므로, 앞 k개 참조 줄의 각주를 넣은
        // 예산마다 끝 줄을 다음 참조 줄 바로 뒤까지로 제한해 훑고 가장 긴 유효 조각을 고른다.
        let mut pending_notes: Vec<_> = st
            .own_line_notes
            .iter()
            .filter(|note| {
                note.para_index == para_idx
                    && note.line >= cursor
                    && note.line < line_count
                    && !st.line_registered_notes.contains(&(para_idx, note.control_index))
            })
            .cloned()
            .collect();
        pending_notes.sort_by_key(|note| (note.line, note.number));
        let levels = st.own_line_note_levels(&pending_notes, |line| {
            room - fmt.line_advances_sum(cursor..line) - fmt.line_heights.get(line).copied().unwrap_or(0.0)
        });
        let mut end = reach(room, None);
        if !levels.is_empty() {
            let mut best = None;
            for level in 0..=levels.len() {
                let previous = level.checked_sub(1).map(|index| levels[index]);
                let cap = levels.get(level).map(|next| next.line + 1);
                let candidate = reach((room - previous.map_or(0.0, |previous| previous.cost)).max(0.0), cap);
                if previous.is_none_or(|previous| candidate >= previous.line + 2) && best.is_none_or(|kept| candidate > kept) {
                    best = Some(candidate);
                }
                if !cap.is_some_and(|cap| candidate >= cap) {
                    break;
                }
            }
            end = best.unwrap_or(end);
        }
        // [hwpx-cowork] A-02. 한/글 2022의 3줄 문단은 쪽 중간에서 2+1로 나뉘지 않는다.
        if widow_orphan && stop.is_none() && end < line_count {
            // [hwpx-cowork] 2026-12-26 단에 앞서 선 줄이 없으면(넘어온 표뿐) 물릴 데가 없다(한/글 2022 시험지 g5_three).
            if cursor == 0 && !st.current_items.is_empty() && !below_tables && (end <= 1 || line_count <= 3) {
                st.advance_column_or_new_page_with_storage(storage)?;
                on_entry_page = false;
                continue;
            }
            // 문단의 첫 조각이 두 줄이면 당기지 않는다 — 첫 조각이 한 줄이 된다(g5_three: 표 62,562 아래 세 줄은 2 + 1).
            if end + 1 == line_count && end > cursor + 1 + usize::from(cursor == 0) {
                end -= 1;
            }
        }
        // [hwpx-cowork] 줄 단위 분할의 예산과 끝 줄을 쪽 나눔 결정 기록에 남긴다(2026-11-16 — 문단 끝 줄이 본문 밖에 놓인 까닭을 기록만으로 가릴 수
        // 없었다).
        let advances = fmt.line_advances_sum(cursor..end);
        if crate::renderer::layout_trace_log::enabled() {
            crate::renderer::layout_trace_log::record(
                st.pages.len(),
                "splitScan",
                st.current_height,
                st.current_height + advances,
                format!("cursor={cursor} end={end} lines={line_count} avail={room:.2} notes={:.2} zone={:.2} forced={stop:?}", st.note_share_px(), st.current_zone_y_offset),
                std::panic::Location::caller(),
            );
        }

        let whole = cursor == 0 && end >= line_count;
        let fragment = ParagraphFragment {
            item: if whole {
                PageItem::FullParagraph { para_index: para_idx }
            } else {
                PageItem::PartialParagraph { para_index: para_idx, start_line: cursor, end_line: end }
            },
            height: lead + advances + if end >= line_count { fmt.spacing_after } else { 0.0 },
            content_height: fmt.line_content_height(cursor..end, lead),
            last_line_spacing: fmt.line_tail_spacing(end),
        };
        let slack = (fragment.height - fragment.content_height).max(0.0);
        // [hwpx-cowork] A-06. 격자 35줄 분할 때 양쪽 단에 수용한 줄 구성을 전달한다.
        grid::publish(st, para_idx, fmt, storage)?;
        ended_inside = {
            let bottom = st.current_height + lead + fmt.line_advances_sum(cursor..end - 1) + fmt.line_heights[end - 1];
            body_fits_below(bottom, st.base_available_height() - st.current_zone_y_offset, dpi)
        };
        st.commit_paragraph_fragment_with_storage(para_idx, end, fragment, storage)?;
        st.register_own_line_notes_with_storage(para_idx, cursor..end, slack, storage)?;
        if end >= line_count {
            break;
        }
        // 나머지 줄은 다음 단으로.
        st.advance_for_rest_with_storage(ended_inside, storage)?;
        cursor = end;
        on_entry_page = false;
    }
    Ok(())
}
