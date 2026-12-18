//! [hwpx-cowork] 2026-11-28 줄 메트릭 K3b(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 메트릭 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체·칸·메서드 → `pub(super)`, 몸통의 `super::`(composer)→`super::super::` 로만 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// The metrics for one stored physical row, computed — never read off the
/// record.
///
/// HWP recomputes `vertical_pos`, `line_height`, `text_height`,
/// `baseline_distance` and `line_spacing` when it lays the row out, rather
/// than trusting the stored values, so the frame must never take them from the file.
/// The row's span is its own `text_start` to the next row's, and its size is
/// the largest char shape active over that span.
///
/// `line_spacing` agrees with HWP's stored value on 98.53% of rows
/// (1,133,166 measured); the residual comes from
/// rounding rules not reproduced here, and is not modelled.
pub(crate) fn stored_row_metrics(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
    row: &[LineSeg],
) -> Option<FrameRowMetrics> {
    let para_style = styles.para_styles.get(para.para_shape_id as usize);
    let line_spacing_type = para_style
        .map(|style| style.line_spacing_type)
        .unwrap_or(LineSpacingType::Percent);
    let line_spacing_value = para_style.map(|style| style.line_spacing).unwrap_or(160.0);
    let fallback_font_size = para
        .char_shapes
        .first()
        .and_then(|shape| styles.char_styles.get(shape.char_shape_id as usize))
        .map(|style| style.font_size)
        .unwrap_or(12.0);

    let span_start = row.first()?.text_start;
    let row_end = row.last()?.text_start;
    let span_end = para
        .line_segs
        .iter()
        .map(|segment| segment.text_start)
        .filter(|start| *start > row_end)
        .min()
        .unwrap_or(u32::MAX);
    let active = para
        .char_shapes
        .iter()
        .filter(|shape| shape.start_pos <= span_start)
        .map(|shape| shape.start_pos)
        .max();
    let max_font_size = para
        .char_shapes
        .iter()
        .filter(|shape| {
            (shape.start_pos >= span_start && shape.start_pos < span_end)
                || Some(shape.start_pos) == active
        })
        .filter_map(|shape| styles.char_styles.get(shape.char_shape_id as usize))
        .map(|style| style.font_size)
        .fold(0.0f64, f64::max);

    // [hwpx-cowork] 2026-11-28 줄 메트릭 K8: 줄 메트릭 들머리(K5m)로 — 결과 그대로.
    Some(line_metrics::aggregate(
        list_marker_metrics::include_marker(para, styles, span_start == 0, max_font_size),
        fallback_font_size,
        line_spacing_type,
        line_spacing_value,
        dpi,
    ))
}
