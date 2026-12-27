//! [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 단 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`·`struct`·`const`→`pub(super) …`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체 칸·고유 impl 메서드 → `pub(super)`, 몸통의 `super::` 이어짐마다 `super::` 하나를 더 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// px를 HWPUNIT(i32)로 변환 (내림, DPI=96 기준: px * 75)
///
/// [#7702] 정수 HWPUNIT 인 폭(예: 880 HU = 11.7333…px)이 부동소수 오차로 그 아래에
/// 놓이면 절삭이 한 단위를 잃는다. 오차 범위 안이면 그 정수로 본다.
#[inline]
pub(super) fn to_hwp(px: f64) -> i32 {
    let scaled = px * 75.0;
    let nearest = scaled.round();
    if (scaled - nearest).abs() <= 1e-6 {
        nearest as i32
    } else {
        scaled as i32
    }
}

/// 공백 하나를 condense 로 줄일 수 있는 폭. `space_width_hwp` 는 자간 **적용 전** 폭이다
/// (`BreakToken::Space::condense_base`).
pub(super) fn condense_space_savings_hwp(space_width_hwp: i32, condense_min_space: u8) -> i32 {
    if condense_min_space == 0 || space_width_hwp <= 0 {
        return 0;
    }
    let shrink_percent = condense_min_space.min(75) as i32;
    space_width_hwp * shrink_percent / 100
}

/// 실제 배치도 줄 수용과 같은 원본 HU 공백 예산을 소비한다.
pub(crate) fn condense_space_savings_px(space_width_px: f64, percent: u8, dpi: f64) -> f64 {
    let source_width = to_hwp(space_width_px * crate::renderer::DEFAULT_DPI / dpi);
    crate::renderer::hwpunit_to_px(condense_space_savings_hwp(source_width, percent), dpi)
}


/// Letter spacing is excluded from the fit test and included in the pen.
///
/// The pen already carries every earlier glyph's letter spacing. The fit
/// comparison omits only the candidate token's trailing letter space—one per
/// candidate, not one per character.
///
/// Dropping it from every character instead — the reading a summary of this
/// divergence invites — is arithmetically the single-shape blindness of
/// `compose_lines`' NO_LS fallback, which measures a paragraph with
/// `char_shapes[0]`'s spacing throughout. Measured, it reproduced the retired
/// cell wrap character for character against Hancom's own PDF and cost 12 tests
/// across six unrelated fixture families. At this stage the suite is unchanged.
///
/// Negative spacing is legal, so the sign is not fixed. For non-negative 자간
/// the candidate becomes narrower; under compressed 자간 the omission makes
/// the candidate wider and the fit stricter (`76076_regulatory_analysis` runs
/// `-0.16…-1.76` px).
/// Forced to 0 under an active character grid, which is inert here: every
/// corpus section has `char_grid == 0`.
/// [#7418] 이 글자 모양의 ASCII 구두점을 영문 슬롯으로 재는가
/// ([`ResolvedCharStyle::ascii_punct_latin_slot`]).
///
/// [`ResolvedCharStyle::ascii_punct_latin_slot`]: crate::renderer::style_resolver::ResolvedCharStyle::ascii_punct_latin_slot
pub(super) fn punct_latin_slot(styles: &ResolvedStyleSet, style_id: u32) -> bool {
    styles
        .char_styles
        .get(style_id as usize)
        .is_some_and(|style| style.ascii_punct_latin_slot)
}

pub(super) fn try_resolved_letter_spacing_px<S: Storage>(
    text_chars: &[char],
    char_offsets: &[u32],
    char_shapes: &[CharShapeRef],
    styles: &ResolvedStyleSet,
    space_metric: SpaceMetric,
    literal_figure_spaces: &[usize],
    storage: &S,
) -> Result<Vec<f64>, S::Error> {
    let mut lang = 0usize;
    // [hwpx-cowork] 2026-12-10 글꼴 공백폭 공백의 크기·장평 슬롯 — 줄 구성(`try_resolve_run_slots`)과 같은 규칙.
    let font_space = super::super::punctuation_slots::try_font_space_context(
        text_chars, char_offsets, char_shapes, styles, storage,
    )?;
    let metric_scope = ParagraphMetricScope::try_new(text_chars, styles, storage)?
        .with_space_metric(space_metric)
        .with_literal_figure_spaces(literal_figure_spaces)
        .with_font_space_context(&font_space);
    let mut values = storage.vec(text_chars.len())?;
    for (idx, ch) in text_chars.iter().enumerate() {
        let utf16_pos = char_offsets.get(idx).copied().unwrap_or(idx as u32);
        let style_id = find_active_char_shape(char_shapes, utf16_pos);
        // [#7418] 영문 슬롯으로 재는 구두점은 자간도 영문 슬롯 값이다(`char_width_decision`).
        let char_lang = char_lang_slot(*ch, &mut lang, punct_latin_slot(styles, style_id));
        let spacing_lang = super::super::punctuation_slots::metric_slot(*ch, char_lang, styles, style_id);
        // [hwpx-cowork] 한/글 실측 4HU 격자 자간을 storage 경로에서도 공유한다.
        if let Some(px) = local_grid_letter_spacing_px(styles, style_id, spacing_lang, *ch) {
            values.push(px);
            continue;
        }
        // 자간이 없는 대부분의 문자에서는 스타일 복제와 재측정을 피한다.
        if resolved_letter_spacing(styles, style_id, spacing_lang) == 0.0 {
            values.push(0.0);
            continue;
        }
        let style = metric_scope.try_style(styles, style_id, char_lang, idx, storage)?;
        values.push(glyph_letter_spacing_advance(
            ch.encode_utf8(&mut [0; 4]),
            &style,
        ));
    }
    Ok(values)
}

pub(super) fn try_resolved_paragraph_letter_spacing<S: Storage>(
    para: &Paragraph,
    text_chars: &[char],
    styles: &ResolvedStyleSet,
    space_metric: SpaceMetric,
    storage: &S,
) -> Result<Vec<f64>, S::Error> {
    let mut values = try_resolved_letter_spacing_px(
        text_chars,
        &para.char_offsets,
        &para.char_shapes,
        styles,
        space_metric,
        &para.literal_figure_spaces,
        storage,
    )?;
    for (position, value) in &para.layout_field_values {
        if let Some(spacing) = values.get_mut(*position) {
            let shape = para.char_shape_id_at(*position).unwrap_or(0);
            let lang = value.chars().next().map(detect_lang_category).unwrap_or(0);
            *spacing = resolved_letter_spacing(styles, shape, lang);
        }
    }
    Ok(values)
}

