//! Grid geometry for the text lists owned by headers, footers and footnotes.

use crate::model::{control::Control, paragraph::Paragraph, style::{HeadType, LineSpacingType}};
use crate::renderer::{
    composer::{ComposedLine, ComposedParagraph},
    style_resolver::{ResolvedParaStyle, ResolvedStyleSet},
    composer::line_spacing,
    typeset::paragraph::grid::{LineCell, LineGridLine, LineGridRule},
};

/// [hwpx-cowork] X2: whether a list's lines snap to the line grid.
///
/// Header/footer lists skip the grid when `no_grid_in_header_footer` is set (MS_WORD).
pub(in crate::renderer::layout) fn eligible_list(
    paragraphs: &[Paragraph],
    grid: i32,
    styles: &ResolvedStyleSet,
    header_footer: bool,
) -> bool {
    let flow = styles.flow_options;
    grid > 0
        && !(header_footer && flow.no_grid_in_header_footer)
        && !flow.base_line_spacing_on_line_grid
        && !flow.adjust_vert_pos_of_line
        && !paragraphs.is_empty()
        && paragraphs.iter().all(|para| {
            !para.text.trim().is_empty()
                && para.controls.iter().all(|control| matches!(control, Control::AutoNumber(_)))
                && styles.para_styles.get(para.para_shape_id as usize).is_some_and(|style| {
                    style.head_type == HeadType::None
                        && style.line_spacing_type == LineSpacingType::Percent
                })
        })
}

pub(in crate::renderer::layout) fn cell(
    line: &ComposedLine,
    style: &ResolvedParaStyle,
    styles: &ResolvedStyleSet,
    grid: i32,
    dpi: f64,
) -> LineCell {
    // [hwpx-cowork] 2026-11-28 줄 메트릭 K8: 줄 메트릭 들머리(K5m)로 — 결과 그대로.
    line_spacing::advance(
        LineGridRule::for_paragraph(grid, styles.flow_options, Some(style)),
        LineGridLine::of_style(line.line_height, line.line_spacing, line.baseline_distance, style, dpi),
    )
}

/// Project list geometry onto the render copy while keeping the glyph line
/// height/baseline and source offsets intact. At a fragment end, a note list closes
/// the line at the occupied height instead of advancing to the next grid line.
pub(in crate::renderer::layout) fn apply(
    composed: &mut ComposedParagraph,
    styles: &ResolvedStyleSet,
    grid: i32,
    dpi: f64,
    last: Option<usize>,
) {
    let Some(style) = styles.para_styles.get(composed.para_style_id as usize) else {
        return;
    };
    composed.line_top_extra = composed.lines.iter_mut().enumerate().map(|(index, line)| {
        let cell = cell(line, style, styles, grid, dpi);
        let extent = if last == Some(index) { cell.body } else { cell.pitch };
        line.line_spacing = extent.saturating_sub(line.line_height);
        cell.top_extra
    }).collect();
}
