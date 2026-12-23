//! 본문과 번호·글머리표의 기본 크기가 같은 글줄 높이 예산을 소비한다.
use crate::model::paragraph::Paragraph;
use crate::renderer::style_resolver::ResolvedStyleSet;

pub(super) fn include_marker(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    first_row: bool,
    text_font_size: f64,
) -> f64 {
    if !first_row {
        return text_font_size;
    }
    heading_font_size_px(para, styles).map_or(text_font_size, |size| text_font_size.max(size))
}

/// 줄 높이에 드는 머리표 높이(px) — 머리표가 보이지 않으면 None. 줄 높이 첫 값(`include_marker`)과 줄 상자 첫 높이
/// (`carve_height`)가 이 한 함수를 쓴다.
///
/// [hwpx-cowork] 2026-11-28 줄 메트릭: **번호 문단**(번호 수준의 `MarkerHead` 가 문단 모델에 있는 경우)은 머리표 높이
/// = 문단 머리 글자 모양이 −1 이 아니고 그 크기가 0 이 아니면 그 기준 크기, 아니면 문단 끝 글자(CR) 모양의 기준
/// 크기 — 그리기의 번호 크기(`line_font_size_px`: −1 이면 첫 글자)가 아니다. 한/글 2022 값 metric_carve `carve-heading-bigtail`:
/// 머리 글자 모양 −1·끝 글자 22pt 번호 문단 첫 줄 = 2200/2200/1870/1320.
/// **글머리표·개요 문단은 고치기 전 길 그대로**(`line_font_size_px`) — 한/글 실측이 없어 넓히지 않는다(지휘 11-28 01:5x).
/// 머리표가 보이지 않는 머리 문단(`marker_visible` 거짓)은 None(첫 높이 0) — 이때 한/글이 머리표 높이를 넣는지는 미실측.
///
///
/// 글머리표 문단도 번호 문단과 같은 규칙일 수 있으나 미실측.
pub(in crate::renderer::composer) fn heading_font_size_px(para: &Paragraph, styles: &ResolvedStyleSet) -> Option<f64> {
    let geometry = crate::renderer::layout::list_marker_geometry(para, styles)
        .filter(|geometry| geometry.marker_visible)?;
    // [hwpx-cowork] 2026-11-28: 실측은 번호(NUMBER) 문단뿐 — 개요(OUTLINE) 문단도 `NumberingMarker::Text` 를 갖지만
    // 고치기 전 길에 둔다(같은 규칙일 수 있으나 미실측).
    let is_number = styles
        .para_styles
        .get(para.para_shape_id as usize)
        .is_some_and(|style| style.head_type == crate::model::style::HeadType::Number);
    let (true, crate::model::paragraph::NumberingMarker::Text(_, head)) = (is_number, &para.numbering_marker) else {
        return Some(geometry.line_font_size_px);
    };
    let size_of = |id: u32| styles.char_styles.get(id as usize).map(|style| style.font_size).filter(|size| *size > 0.0);
    if head.char_shape_id != u32::MAX {
        // 색인이 글자 모양 수 이상이면(망가진 문서) 글자 모양 0 을 쓴다 — 한/글은 미실측.
        let id = if (head.char_shape_id as usize) < styles.char_styles.len() { head.char_shape_id } else { 0 };
        if let Some(size) = size_of(id) {
            return Some(size);
        }
    }
    if para.char_shapes.is_empty() {
        return Some(geometry.line_font_size_px);
    }
    let end = super::find_active_char_shape(&para.char_shapes, para.char_count.saturating_sub(1));
    Some(size_of(end).unwrap_or(geometry.line_font_size_px))
}
