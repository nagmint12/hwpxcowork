//! 문단 하나의 차례: 격자 → 각주 모으기 → 띠 피하기 → 통째로 드는가 → 나누기.

use crate::model::paragraph::Paragraph;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::notes::footnotes::boundary::first_footnote_reserve_break_line;
use crate::renderer::typeset::paragraph::{self, fit, metrics::FormattedParagraph};
use crate::renderer::typeset::{TypesetEngine, TypesetState};
use crate::storage::Storage;

pub(in crate::renderer::typeset) struct ParagraphFlowInput<'a> {
    pub para_idx: usize,
    pub para: &'a Paragraph,
    pub fmt: &'a FormattedParagraph,
    pub paragraphs: &'a [Paragraph],
    pub styles: &'a ResolvedStyleSet,
}

pub(in crate::renderer::typeset) fn place_with_note_marker<S: Storage>(
    st: &mut TypesetState,
    input: ParagraphFlowInput<'_>,
    engine: &TypesetEngine,
    note_marker: bool,
    storage: &S,
) -> Result<(), S::Error> {
    let dpi = engine.dpi;
    let ParagraphFlowInput { para_idx, para, fmt, paragraphs, styles } = input;
    st.start_below_carried(fmt.spacing_before);
    // [hwpx-cowork] A-06. 1200HU 격자의 본체·피치와 단 진입 위끝을 따로 올린다.
    let at_height = |st: &TypesetState| super::grid::at_height(st, st.current_height, fmt, para, paragraphs, styles, dpi, storage);
    let mut on_grid = at_height(st)?;
    if let Some(grid) = &on_grid {
        // [hwpx-cowork] A-06. 962HU 남은 곳에 900HU 글자가 있으면 격자 본체 1200HU를 다시 배치한다.
        let bottom = st.current_height + grid.spacing_before + grid.line_heights[0];
        if !st.current_items.is_empty() && !super::super::fit_boundary::body_fits_below(bottom, st.available_height(), dpi) {
            st.advance_column_or_new_page_with_storage(storage)?;
            on_grid = at_height(st)?;
        }
    }
    let fmt = on_grid.as_ref().unwrap_or(fmt);
    if note_marker {
        // [hwpx-cowork] Hangul registers this paragraph's only note after
        // the marker line has a page and column.
        st.replace_own_line_notes(Vec::new(), None);
    } else {
        collect_own_line_notes(st, engine, para_idx, para, fmt, styles, paragraphs);
    }

    // 첫 줄이 앞 개체의 띠에 걸리면 띠 아래로 간다. [#7687] 앞 간격은 띠 안에서 흡수된다.
    st.apply_visible_float_exclusions_absorbing(fit::exclusion_probe_height(fmt), fmt.spacing_before.max(0.0), Some(para_idx));
    // [hwpx-cowork] 앵커 앞 문단도 쪽·종이 기준 자리차지 띠에 밀리도록 시작을 기록한다(`register_page_anchored_topbottom_band`).
    st.record_generated_para_start(para_idx);
    st.resolve_computed_float_first_line(para_idx, fmt, dpi);
    st.release_bottom_fixed_exclusion_below_band();
    let available = (st.available_height() - fit::SEAT_PX).max(0.0);

    // [Task #362] 빈 줄 감추기(구역 설정): 단 끝에서 넘치는 빈 줄은 쪽마다 둘까지 높이 없이 감춘다.
    if st.hide_empty_line
        && !st.keeps_blank_text(para)
        && para.controls.is_empty()
        && para.text.chars().all(|c| c.is_control() || c.is_whitespace())
        && !st.current_items.is_empty()
        && st.hidden_empty_lines < 2
        && st.current_height + fmt.height_for_fit > available
    {
        return st.commit_counted_hidden_paragraph_with_storage(para_idx, storage);
    }

    // [hwpx-cowork] Reserve generated note prefixes before admitting later body lines.
    let reserved_break = first_footnote_reserve_break_line(st, para_idx, para, fmt, available, dpi);
    // 마지막 줄 앞의 줄이 참조한 각주는 그 뒤 본문 줄보다 먼저 쪽 아래를 차지한다.
    // 마지막 줄의 각주는 들어가지 않으면 다음 쪽으로 이어지므로 통째 fit 에서 빼지 않는다.
    let last_line = fmt.line_count().saturating_sub(1);
    let mut earlier_notes: Vec<_> = st
        .own_line_notes
        .iter()
        .filter(|note| note.para_index == para_idx && note.line < last_line)
        .cloned()
        .collect();
    earlier_notes.sort_by_key(|note| (note.line, note.number));
    let note_levels = st.own_line_note_levels(&earlier_notes, |line| {
        available
            - st.current_height
            - fmt.spacing_before
            - fmt.line_advances_sum(0..line)
            - fmt.line_heights.get(line).copied().unwrap_or(0.0)
    });
    let room = (available - note_levels.last().map_or(0.0, |level| level.cost)).max(0.0);
    fit::record_whole_fit(st, fmt.total_height, fmt.height_for_fit, fmt.height_for_fit, room, || {
        format!(
            " forced={:?} columns={} lines={:?} spacings={:?} controls={}",
            reserved_break, st.col_count, fmt.line_heights, fmt.line_spacings, para.controls.len(),
        )
    });
    if reserved_break.is_none() && st.current_height + fmt.height_for_fit <= room {
        paragraph::place_fitted_paragraph_with_storage(st, para_idx, para, fmt, storage)?;
        let slack = (fmt.total_height - fmt.height_for_fit).max(0.0);
        st.prepare_unequal_body_note_tail(engine, para_idx, para, styles, slack);
        return st.register_own_line_notes_with_storage(para_idx, 0..fmt.line_count(), slack, storage);
    }

    // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — column.fit.paragraph_split
    st.trace_fallback(para_idx, "column.fit.paragraph_split");
    paragraph::place_after_failed_fit_with_storage(st, para_idx, para, fmt, paragraphs, styles, reserved_break, dpi, storage)
}

/// 문단의 본문 각주와 참조 줄을 모은다. 줄 대응은 저장 줄 상자가 측정 줄과
/// 일대일일 때만 쓴다(재조판 줄은 저장 text_start 와 다른 컷을 가진다).
fn collect_own_line_notes(
    st: &mut TypesetState,
    engine: &TypesetEngine,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    styles: &ResolvedStyleSet,
    paragraphs: &[Paragraph],
) {
    let mut notes = Vec::new();
    if st.column_body_notes.enabled {
        st.set_note_column_body_line(fmt.line_heights.iter().copied().reduce(f64::min));
    }
    let mut column_fit = None;
    if fmt.line_count() == 0 || fmt.line_count() != para.line_segs.len() {
        st.replace_own_line_notes(notes, None);
        return;
    }
    let measure =
        crate::renderer::typeset::notes::footnotes::measure::BodyFootnoteMeasure { engine, styles };
    let section_grid = super::grid::paragraphs_line_grid(paragraphs);
    for (control_index, control) in para.controls.iter().enumerate() {
        let crate::model::control::Control::Footnote(footnote) = control else {
            continue;
        };
        let Some(line) = crate::renderer::layout::control_line_seg_index(para, control_index)
        else {
            continue;
        };
        // [hwpx-cowork] X2: Hangul registers the last line's note after the
        // marker line is placed. Use register_body_footnote so the note list's
        // occupied height and fragment capacity are shared with note paint.
        if line + 1 == fmt.line_count()
            && section_grid > 0
            && measure.configured_layout_for_section(st, paragraphs)
                .footnote_text_grid_enabled(&footnote.paragraphs, styles)
        {
            continue;
        }
        let recorded = |st: &TypesetState| {
            let record = engine.record_line_note(st, footnote, (para_idx, control_index), styles, section_grid);
            let (content_height, number) = (record.height, footnote.number);
            crate::renderer::typeset::OwnLineNote { para_index: para_idx, line, control_index, number, content_height, lines: Vec::new(), record: Some(record) }
        };
        if measure.has_floating_objects(st, footnote) {
            notes.push(recorded(st));
            continue;
        }
        let block_content_height = measure.block_content_height(st, footnote, None);
        let content_height =
            block_content_height.unwrap_or_else(|| measure.content_height(st, footnote));
        let mut lines = Vec::new();
        for note_para in &footnote.paragraphs {
            let composed = crate::renderer::composer::compose_paragraph(note_para);
            if composed.lines.is_empty() || composed.lines.len() != note_para.line_segs.len() {
                lines.clear();
                break;
            }
            lines.extend(composed.lines.iter().map(|line| {
                (
                    crate::renderer::hwpunit_to_px(line.line_height, engine.dpi),
                    crate::renderer::hwpunit_to_px(line.line_spacing, engine.dpi),
                )
            }));
        }
        // [hwpx-cowork] 2026-11-09 줄 장부가 각주 줄과 일대일이 아니면(글자처럼 블록 표 + 뒤 글이 한 저장 줄에서 표 줄·글 줄로 나뉘는 문단 등) 그리는 줄로 나눈다:
        // 넘치는 각주는 줄 단위로 나눠 들어가는 데까지 표시 쪽에 둔다(한/글 2022 회귀 W footNote TAC 표 at=next: 표시 쪽에 앞 줄, 다음 쪽에 나머지 — 뒤 본문 문단이 다음 쪽으로).
        if lines.is_empty() {
            notes.push(recorded(st));
            continue;
        }
        if let Some(width) = st.next_body_note_column_width() {
            let same_width = (width - st.footnote_area_width()).abs() < 1e-6;
            let whole_height = if same_width {
                content_height
            } else {
                measure.configured_layout(st).footnote_paragraphs_content_height(
                    &footnote.paragraphs, styles, width, None, 0.0, false,
                )
            };
            column_fit = Some(crate::renderer::typeset::state::ColumnNoteFit {
                para_index: para_idx,
                control_index,
                whole_height,
                same_width,
                allow_partial: matches!(footnote.paragraphs.as_slice(), [p] if p.controls.is_empty()),
                text_tail: None,
            });
        }
        if block_content_height.is_some() {
            // 각주 안의 블록 표는 표 host 줄의 줄 높이·줄간격 밖을 차지한다. 조각 높이를
            // 줄 합이 아니라 paint 와 같은 조각 측정에서 받아 비용·배치·예약이 같은 상자를 쓴다
            // (i628 95쪽 각주 56: 줄 합 219.1px, 저장 사다리·paint·한컴 280.1px).
            let fragment_height = |start_line: usize, end_line: usize| {
                measure.block_content_height(
                    st,
                    footnote,
                    Some(crate::renderer::pagination::FootnoteFragment {
                        start_line,
                        end_line,
                        draw_separator: true,
                        draw_number: start_line == 0,
                        defer_floats_from: None,
                        carry_floats_from: None,
                        float_cut: None,
                    }),
                )
            };
            // 줄 단위 앞 조각 `0..end` 의 높이가 paint 조각 측정과 같도록 각 줄 높이에
            // 그 줄까지의 전진을 싣는다(줄간격은 저장값 유지).
            let prefix_heights: Option<Vec<f64>> = (1..=lines.len())
                .map(|end| fragment_height(0, end))
                .collect();
            if let Some(prefix_heights) = prefix_heights {
                let mut previous_end = 0.0;
                let mut previous_spacing = 0.0;
                for (line, end_height) in lines.iter_mut().zip(prefix_heights) {
                    line.0 = (end_height - previous_end - previous_spacing).max(0.0);
                    previous_end = end_height;
                    previous_spacing = line.1;
                }
            }
        }
        notes.push(crate::renderer::typeset::OwnLineNote {
            para_index: para_idx,
            line,
            control_index,
            number: footnote.number,
            content_height,
            lines,
            record: None,
        });
    }
    st.replace_own_line_notes(notes, column_fit);
}
