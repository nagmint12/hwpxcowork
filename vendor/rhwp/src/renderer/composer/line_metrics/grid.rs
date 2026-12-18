//! [hwpx-cowork] 2026-11-28 줄 메트릭 K3b(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 메트릭 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체·칸·메서드 → `pub(super)`, 몸통의 `super::`(composer)→`super::super::` 로만 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

pub(crate) struct TextboxGridLayout {
    pub(crate) paragraphs: Vec<Paragraph>,
    pub(crate) line_top_extras: Vec<Vec<i32>>,
    pub(crate) height_hu: i32,
    pub(crate) mixed_line_index: usize,
}

// [hwpx-cowork] X1: 줄 간격·격자. 글상자 목록에서 실제 폭의
// 줄 소속을 정한 뒤 grid_top_pad과 다음 위끝을 함께 발행한다. x1textboxgrid-on에서
// 자동 높이는 마지막 줄도 전체 걸음을 소비한다. 원본 저장 줄은 보존한다.
pub(crate) fn prepare_textbox_grid(
    textbox: &crate::model::shape::TextBox,
    paragraphs: &[Paragraph],
    inner_width: f64,
    styles: &ResolvedStyleSet,
    dpi: f64,
    section_grid: i32,
) -> Option<TextboxGridLayout> {
    use crate::model::table::VerticalAlign;
    use crate::renderer::typeset::paragraph::grid::{LineGridLine, LineGridRule};

    if section_grid <= 0 || !styles.word_compat_target
        || !styles.flow_options.base_line_spacing_on_line_grid
        || !styles.flow_options.adjust_vert_pos_of_line
        || textbox.list_attr & 0x07 != 0 || textbox.vertical_all
        || textbox.vertical_align != VerticalAlign::Top
        || inner_width <= 0.0 || paragraphs.is_empty()
    {
        return None;
    }
    let first_style = styles.para_styles.get(paragraphs[0].para_shape_id as usize)?;
    if !first_style.snap_to_line_grid {
        return None;
    }
    let mut result = TextboxGridLayout {
        paragraphs: Vec::with_capacity(paragraphs.len()),
        line_top_extras: Vec::with_capacity(paragraphs.len()),
        height_hu: 0,
        mixed_line_index: 0,
    };
    let width_hu = px_to_hwpunit(inner_width, dpi);
    for (index, mut paragraph) in paragraphs.iter().cloned().enumerate() {
        let style = styles.para_styles.get(paragraph.para_shape_id as usize)?;
        if !matches!(style.head_type, HeadType::None)
            || style.line_spacing_type != LineSpacingType::Percent
            || style.spacing_before != 0.0 || style.spacing_after != 0.0
            || style.margin_left != 0.0 || style.margin_right != 0.0 || style.indent != 0.0
            || paragraph.text.trim().is_empty() || paragraph.text.contains(['\n', '\r', '\t'])
            || (index > 0 && (style.snap_to_line_grid || !paragraph.controls.is_empty()))
        {
            return None;
        }
        // [hwpx-cowork] X1: `occupied_box` needs each picture's caption box here
        // before filling a new row.
        for control in &mut paragraph.controls {
            let Control::Picture(picture) = control else { continue; };
            if !picture.common.treat_as_char {
                continue;
            }
            let (picture_width, _) = super::super::inline_picture_size_hu(picture);
            let Some(caption) = picture.caption.as_mut() else { continue; };
            if !matches!(caption.direction, crate::model::shape::CaptionDirection::Top
                | crate::model::shape::CaptionDirection::Bottom)
            {
                continue;
            }
            for row in &mut caption.paragraphs {
                if row.line_segs.iter().all(|line| line.line_height <= 0) {
                    let style = styles.para_styles.get(row.para_shape_id as usize)?;
                    let width = hwpunit_to_px(picture_width, dpi);
                    reflow_line_segs(
                        row, ParagraphBox::content_for_style(width, Some(style), dpi), styles, dpi,
                    );
                }
            }
        }
        let use_saved = !paragraph.has_no_stored_line_segs()
            && !paragraph.stored_text_partition_is_dirty() && !paragraph.cell_format_vpos_dirty
            && paragraph.line_segs.iter().all(|line| line.segment_width == width_hu
                && line.column_start == 0 && line.line_height > 0)
            && paragraph.line_segs.windows(2).all(|rows| rows[0].text_start < rows[1].text_start
                && rows[0].vertical_pos < rows[1].vertical_pos);
        if !use_saved {
            paragraph.line_segs.clear();
            let paragraph_box = ParagraphBox::content_for_style(inner_width, Some(style), dpi);
            let mut frame = paragraph_box.frame(0);
            let purpose = if index == 0 { FramePurpose::TextboxGrid } else { FramePurpose::Body };
            let lines = layout_paragraph_in_frame_impl(
                &paragraph, &mut frame, styles, dpi, true, 0, purpose,
            )?;
            let spaces = match frame.try_project_space_metrics_since(0, &Unbounded) {
                Ok(spaces) => spaces,
                Err(never) => match never {},
            };
            paragraph.replace_line_segs_with_space_metrics(lines, spaces);
        }
        if paragraph.line_segs.is_empty() {
            return None;
        }
        if index == 0 {
            result.mixed_line_index = paragraph.controls.iter().position(Control::is_treat_as_char_object)
                .and_then(|control| super::super::control_slot_line_index_with_starts(
                    &paragraph, control, paragraph.line_segs.iter().map(|row| row.text_start),
                ))
                .unwrap_or(0);
        }
        let rule = LineGridRule::for_paragraph(section_grid, styles.flow_options, Some(style));
        let mut extras = Vec::with_capacity(paragraph.line_segs.len());
        for line in &mut paragraph.line_segs {
            // [hwpx-cowork] 2026-11-28 줄 메트릭 K8: 줄 메트릭 들머리(K5m)로 — 결과 그대로.
            let cell = line_spacing::advance(rule, LineGridLine::of_style(
                line.line_height, line.line_spacing, line.baseline_distance, style, dpi,
            ));
            if line.line_height <= 0 || cell.pitch < line.line_height {
                return None;
            }
            line.vertical_pos = result.height_hu;
            line.line_spacing = cell.pitch - line.line_height;
            result.height_hu = result.height_hu.checked_add(cell.pitch)?;
            extras.push(cell.top_extra);
        }
        result.paragraphs.push(paragraph);
        result.line_top_extras.push(extras);
    }
    Some(result)
}
