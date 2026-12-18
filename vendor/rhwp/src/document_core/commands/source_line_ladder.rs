//! XML 본문 캐시가 단·쪽 좌표를 아직 갖지 않는 경우의 재조판 판정.

use crate::model::control::Control;
use crate::model::paragraph::{ColumnBreakType, LineSeg, Paragraph};
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::{
    control_is_body_flow_neutral_marker, layout_frame::ParagraphBox, px_to_hwpunit,
};

/// 여러 본문 문단의 저장 줄이 모두 원점에 머물면 연속 본문의 저장 위치가 아니다.
/// 현재 글자모양과 개체로 다시 만든 같은 줄 결과를 측정과 배치에 공급해야 한다.
/// 호출자는 XML import 계약을 확인하고, 셀의 정상 로컬 좌표와 구분해 본문만 넘긴다.
pub(super) fn body_ladder_is_unpositioned(paragraphs: &[Paragraph]) -> bool {
    if paragraphs.len() < 2
        || paragraphs
            .iter()
            .skip(1)
            .any(|para| para.column_type != ColumnBreakType::None)
    {
        return false;
    }

    let mut has_cache = false;
    for para in paragraphs {
        for line in &para.line_segs {
            // 양수 저장 위치는 프레임의 증거이고, 0높이는 의도적으로 접힌 줄일 수 있다.
            if line.vertical_pos != 0 || line.line_height <= 0 {
                return false;
            }
            has_cache = true;
        }
    }
    has_cache
}

/// 원본 줄 출처를 구현이 만든 재조판 캐시와 구분한다.
/// 저장 줄이 전혀 없는 본문의 수식 선언은 호출자가 별도로 판정한다.
pub(super) fn body_ladder_has_original_source(paragraphs: &[Paragraph]) -> bool {
    paragraphs
        .iter()
        .flat_map(|para| &para.line_segs)
        .all(|line| line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)
}

pub(super) fn retain_declared_equation_frames(paragraph: &mut Paragraph) {
    for control in &mut paragraph.controls {
        if let crate::model::control::Control::Equation(equation) = control {
            crate::renderer::equation::declared_frame::retain_unpositioned_host_frame(equation);
        }
    }
}

fn original_line(line: &LineSeg) -> bool {
    line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
        && line.vertical_pos >= 0
        && line.line_height > 0
}

pub(super) fn stored_text_frame_width_mismatch(
    para: &Paragraph,
    column_width: f64,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> bool {
    let [line] = para.line_segs.as_slice() else {
        return false;
    };
    if !original_line(line)
        || !(para.controls.is_empty()
            || crate::renderer::controls_mark_section_start(&para.controls))
    {
        return false;
    }
    let style = styles.para_styles.get(para.para_shape_id as usize);
    let frame = ParagraphBox::body_for_style(column_width, style, dpi);
    frame.is_usable() && line.segment_width != frame.width_hwp()
}

fn inline_table_line_height(para: &Paragraph) -> Option<i32> {
    let [Control::Table(table)] = para.controls.as_slice() else {
        return None;
    };
    if !para.text.is_empty()
        || !table.common.treat_as_char
        || table.common.height == 0
        || table.caption.is_some()
    {
        return None;
    }
    i32::try_from(
        i64::from(table.common.height)
            + i64::from(table.outer_margin_top)
            + i64::from(table.outer_margin_bottom),
    )
    .ok()
    .filter(|height| *height > 0)
}

// [hwpx-cowork] 한/글 2022는 단독 글자 취급 표 줄에 기록한 과대
// 높이·간격을 표 본체, 바깥 여백과 호스트 서식에서 다시 만든다.
pub(super) fn oversized_inline_table_line(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> bool {
    let ([line], Some(height)) = (para.line_segs.as_slice(), inline_table_line_height(para)) else {
        return false;
    };
    if !original_line(line) {
        return false;
    }
    if line.line_height.max(line.text_height) > height {
        return true;
    }
    let Some(style) = styles.para_styles.get(para.para_shape_id as usize) else {
        return false;
    };
    if style.line_spacing_type != crate::model::style::LineSpacingType::Percent {
        return false;
    }
    crate::renderer::composer::paragraph_font_size_px(para, styles).is_some_and(|font| {
        line.line_spacing
            > crate::renderer::composer::line_spacing::spacing( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
                style.line_spacing_type,
                style.line_spacing,
                px_to_hwpunit(font, dpi),
                dpi,
            )
    })
}

// [hwpx-cowork] 한/글 2022에서 본문 글줄의 전진은 textheight를 따른다.
// vertsize만 크게 기록되어도 전진하지 않으며 textheight가 큰 줄은 점유한다.
// 줄을 직접 읽는 fit·원점 계산과 렌더에 같은 높이를 공급한다.
pub(super) fn repair_body_text_line_height(
    para: &mut Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<LineSeg> {
    let [line] = para.line_segs.as_slice() else {
        return None;
    };
    if !(para.controls.is_empty() || crate::renderer::controls_mark_section_start(&para.controls))
        || !original_line(line)
        || line.text_height <= 0
        || line.text_height == line.line_height
        || line.baseline_distance <= 0
    {
        return None;
    }
    let font_size = crate::renderer::composer::paragraph_font_size_px(para, styles)?;
    if crate::renderer::hwpunit_to_px(line.text_height, dpi) + 0.5 < font_size * 0.8 {
        return None;
    }
    let original = line.clone();
    para.line_segs[0].line_height = original.text_height;
    Some(original)
}

fn before(para: &Paragraph, styles: &ResolvedStyleSet, dpi: f64) -> i64 {
    styles
        .para_styles
        .get(para.para_shape_id as usize)
        .map_or(0, |style| {
            i64::from(px_to_hwpunit(style.spacing_before, dpi))
        })
}

fn after(para: &Paragraph, styles: &ResolvedStyleSet, dpi: f64) -> i64 {
    styles
        .para_styles
        .get(para.para_shape_id as usize)
        .map_or(0, |style| {
            i64::from(px_to_hwpunit(style.spacing_after, dpi))
        })
}

// [hwpx-cowork] 한/글 2022는 저장 textheight와 spacing을 따르되,
// 줄에 겹치거나 커지기 전 간격을 가진 후속 문단의 원점을 다시 배치한다.
pub(super) fn body_text_misaligns_successor(
    para: &Paragraph,
    next: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> bool {
    let ([line], Some(next_line)) = (para.line_segs.as_slice(), next.line_segs.first()) else {
        return false;
    };
    if !(para.controls.is_empty() || crate::renderer::controls_mark_section_start(&para.controls))
        || !next.controls.is_empty()
        || next.column_type != ColumnBreakType::None
        || !original_line(line)
        || !original_line(next_line)
        || line.line_height != line.text_height
        || line.line_spacing < 0
        || next_line.vertical_pos <= line.vertical_pos
    {
        return false;
    }
    let next_top = i64::from(next_line.vertical_pos);
    let painted_end = i64::from(line.vertical_pos) + i64::from(line.line_height);
    let boundary_space = after(para, styles, dpi) + before(next, styles, dpi);
    if next_top < painted_end && next_top < painted_end + boundary_space {
        return true;
    }
    let Some(style) = styles.para_styles.get(para.para_shape_id as usize) else {
        return false;
    };
    let style_spacing = crate::renderer::composer::line_spacing::spacing( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
        style.line_spacing_type,
        style.line_spacing,
        line.text_height,
        dpi,
    );
    line.line_spacing > style_spacing
        && (next_top - (painted_end + boundary_space + i64::from(style_spacing))).abs() <= 1
}

fn owns_body_advance(para: &Paragraph) -> bool {
    !para.stored_text_partition_is_dirty()
        && !para.cell_format_vpos_dirty
        && (para
            .controls
            .iter()
            .all(control_is_body_flow_neutral_marker)
            || inline_table_line_height(para).is_some_and(
                |height| matches!(para.line_segs.as_slice(), [line] if line.line_height == height),
            ))
}

// [hwpx-cowork] 한/글 2022 재저장본은 누락 줄을 채운 끝점이 원래 다음
// 줄 원점과 일치하면 그 뒤의 저장 좌표와 쪽 경계를 그대로 둔다.
// 새로운 문단을 사이에 끼운 경우처럼 점유 끝이 다르면 재조판을 계속한다.
pub(super) fn body_repair_rejoins_at(
    paragraphs: &[Paragraph],
    changed: &[bool],
    start: usize,
    body_height: i32,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<usize> {
    let previous = paragraphs.get(start.checked_sub(1)?)?;
    let last = previous
        .line_segs
        .last()
        .filter(|line| original_line(line))?;
    if !owns_body_advance(previous) {
        return None;
    }
    let body_bottom = i64::from(body_height);
    let mut pen = i64::from(last.vertical_pos)
        + i64::from(last.line_height)
        + i64::from(last.line_spacing)
        + after(previous, styles, dpi);
    for (index, para) in paragraphs.iter().enumerate().skip(start) {
        if para.starts_flow_zone() || !owns_body_advance(para) {
            return None;
        }
        pen += before(para, styles, dpi);
        if !changed[index] {
            let first = para.line_segs.first().filter(|line| original_line(line))?;
            return (pen > 0
                && pen < body_bottom
                && (pen - i64::from(first.vertical_pos)).abs() <= 1)
                .then_some(index);
        }
        if para.line_segs.is_empty() {
            return None;
        }
        for line in &para.line_segs {
            let painted_end = pen + i64::from(line.line_height);
            if pen < 0 || line.line_height <= 0 || painted_end > body_bottom {
                return None;
            }
            pen = painted_end + i64::from(line.line_spacing);
        }
        pen += after(para, styles, dpi);
    }
    None
}
