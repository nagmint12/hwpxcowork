//! 문단 하나의 차례: 격자 → 각주 모으기 → 띠 피하기 → 통째로 드는가 → 나누기.

use crate::model::paragraph::Paragraph;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::{TypesetEngine, TypesetState};
use crate::storage::Storage;

/// 문단의 본문 각주와 참조 줄을 모은다. 줄 대응은 저장 줄 상자가 측정 줄과
/// 일대일일 때만 쓴다(재조판 줄은 저장 text_start 와 다른 컷을 가진다).
pub(in crate::renderer::typeset) fn collect_own_line_notes(
    st: &mut TypesetState,
    engine: &TypesetEngine,
    (para_idx, para): (usize, &Paragraph),
    (count, shortest): (usize, Option<f64>),
    line_of: &dyn Fn(usize) -> Option<usize>,
    styles: &ResolvedStyleSet,
    paragraphs: &[Paragraph],
) {
    let mut notes = Vec::new();
    if st.column_body_notes.enabled {
        st.set_note_column_body_line(shortest);
    }
    let mut column_fit = None;
    if count == 0 {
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
        let Some(line) = line_of(control_index) else { continue };
        // [hwpx-cowork] Registers the last line's note after the
        // marker line is placed. Use register_body_footnote so the note's
        // occupied height and fragment capacity are shared with note paint.
        if line + 1 == count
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
