//! 조합에 속하지 않는 자모의 원점과 표시 프로그램을 같은 런에 보존한다.

use super::{ComposedParagraph, ComposedTextRun, ResolvedStyleSet};
use crate::renderer::TextStyle;

pub(super) fn apply_font(run: &ComposedTextRun, style: &mut TextStyle) {
    if style.isolated_jamo_font == Some(crate::renderer::IsolatedJamoFont::HcrDotum)
        && run.display_text.is_none()
        && !run.text.is_empty()
        && run
            .text
            .chars()
            .all(crate::renderer::conjoining_jamo::is_mark)
        && run.char_overlap.is_none()
        && !run.inserted_control_text
        && run.footnote_marker.is_none()
    {
        style.font_family = "HCR Dotum, 함초롬돋움".to_owned();
        style.metric_font_family = Some("함초롬돋움".to_owned());
        style.font_metric_trusted = true;
        style.source_font_is_hft = false;
        style.source_font_is_ttf = false;
        style.hft_hangul_face = false;
        style.hft_font_face = false;
        style.hft_fullwidth_dot = false;
    }
}

pub(super) fn split_runs_with_storage<S: crate::storage::Storage>(
    composed: &mut ComposedParagraph,
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<(), S::Error> {
    for line in &mut composed.lines {
        let mut output = storage.vec(line.runs.len())?;
        for run in std::mem::take(&mut line.runs) {
            let program = crate::renderer::layout::try_resolved_to_text_style(
                styles,
                run.char_style_id,
                run.lang_index,
                storage,
            )?
            .isolated_jamo_font;
            if program != Some(crate::renderer::IsolatedJamoFont::HcrDotum)
                || run.display_text.is_some()
                || run.char_overlap.is_some()
                || run.inserted_control_text
                || run.footnote_marker.is_some()
            {
                storage.push(&mut output, run)?;
                continue;
            }
            let chars = storage.collect(run.text.chars())?;
            let marks =
                crate::renderer::conjoining_jamo::isolated_positions_with_storage(&chars, storage)?;
            if !marks.iter().any(|&mark| mark) {
                storage.push(&mut output, run)?;
                continue;
            }
            let mut start = 0;
            for end in 1..=chars.len() {
                if end == chars.len() || marks[end] != marks[start] {
                    let mut piece = crate::storage::try_clone(&run, storage)?;
                    piece.text = storage.chars(chars[start..end].iter().copied())?;
                    storage.push(&mut output, piece)?;
                    start = end;
                }
            }
        }
        line.runs = output;
    }
    Ok(())
}

