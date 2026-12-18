//! [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 단 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`·`struct`·`const`→`pub(super) …`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체 칸·고유 impl 메서드 → `pub(super)`, 몸통의 `super::` 이어짐마다 `super::` 하나를 더 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

// [hwpx-cowork] 2026-11-28 단 K3d( — 결과 그대로): `line_breaking.rs` 머리에서 옮긴 꼴 — PreparedParagraphKerning, PreparedParagraphProjection.
pub(super) struct PreparedParagraphKerning {
    pub(super) context: std::sync::Arc<crate::renderer::kerning::KerningMeasurementContext>,
    pub(super) scalar_styles: Vec<crate::renderer::kerning::KerningParagraphScalarStyle>,
    pub(super) hard_boundaries: Vec<bool>,
    pub(super) measurement: std::sync::Arc<crate::renderer::kerning::KerningParagraphMeasurement>,
}

pub(super) struct PreparedParagraphProjection {
    pub(super) base_positions: Vec<f64>,
    pub(super) kerning_scalar_styles: Vec<crate::renderer::kerning::KerningParagraphScalarStyle>,
    pub(super) shaping_scalar_styles:
        Vec<crate::renderer::shaping_paragraph::HorizontalShapingParagraphScalarStyle>,
    pub(super) hard_boundaries: Vec<bool>,
}

/// 기존 scalar tokenization과 같은 문자별 base pen을 만든 뒤, 그 입력 전체를
/// transaction-shared paragraph measurement cache에 건넨다.
pub(super) fn prepare_paragraph_projection(
    para: &Paragraph,
    text_chars: &[char],
    styles: &ResolvedStyleSet,
    space_metric: SpaceMetric,
    inline_controls: &[FlowInlineControl],
) -> Option<PreparedParagraphProjection> {
    if text_chars.is_empty() {
        return None;
    }
    let mut current_lang = 0usize;
    let mut base_positions = Vec::with_capacity(text_chars.len().saturating_add(1));
    let font_space = super::super::punctuation_slots::font_space_context(
        text_chars, &para.char_offsets, &para.char_shapes, styles,
    );
    let metric_scope = ParagraphMetricScope::new(text_chars, styles)
        .with_space_metric(space_metric)
        .with_literal_figure_spaces(&para.literal_figure_spaces)
        .with_font_space_context(&font_space);
    let mut kerning_scalar_styles = Vec::with_capacity(text_chars.len());
    let mut shaping_scalar_styles = Vec::with_capacity(text_chars.len());
    let mut hard_boundaries = vec![false; text_chars.len().saturating_add(1)];
    let mut pen = 0.0f64;
    base_positions.push(pen);

    for (index, character) in text_chars.iter().copied().enumerate() {
        let language_index = if is_lang_neutral(character) {
            current_lang
        } else {
            let detected = detect_lang_category(character);
            current_lang = detected;
            detected
        };
        let utf16_pos = para
            .char_offsets
            .get(index)
            .copied()
            .unwrap_or(index as u32);
        let char_shape_id = find_active_char_shape(&para.char_shapes, utf16_pos);
        let text_style = metric_scope.style(styles, char_shape_id, language_index, index);
        let base_font_size = text_style.effective_font_size();
        let effective_font_size_px = text_style.script_font_size(base_font_size);
        let width_ratio = if text_style.ratio > 0.0 {
            text_style.ratio
        } else {
            1.0
        };
        let slot = crate::renderer::kerning::ExactFontSlot::new(char_shape_id, language_index);
        kerning_scalar_styles.push(crate::renderer::kerning::KerningParagraphScalarStyle {
            slot,
            requested: text_style.kerning,
            effective_font_size_px,
            width_ratio,
        });
        shaping_scalar_styles.push(
            crate::renderer::shaping_paragraph::HorizontalShapingParagraphScalarStyle {
                slot,
                effective_font_size_px,
                width_ratio,
                letter_spacing_px: text_style.letter_spacing,
                kerning: text_style.kerning,
                bold: text_style.bold,
                italic: text_style.italic,
                superscript: text_style.superscript,
                subscript: text_style.subscript,
            },
        );

        let scalar_width = match character {
            '\u{FFFC}'
                if inline_controls
                    .iter()
                    .any(|control| control.char_position == index) =>
            {
                0.0
            }
            '\t' | '\n' | '\r' => 0.0,
            ' ' => space_metric.space_advance(&text_style),
            _ => reflow_scalar_width(character, &text_style),
        } + inline_width_px_at(inline_controls, index, styles);
        pen += scalar_width.max(0.0);
        base_positions.push(pen);
    }

    for control in inline_controls {
        let boundary = control.char_position.min(text_chars.len());
        hard_boundaries[boundary] = true;
        if boundary < text_chars.len() {
            hard_boundaries[boundary + 1] = true;
        }
    }
    Some(PreparedParagraphProjection {
        base_positions,
        kerning_scalar_styles,
        shaping_scalar_styles,
        hard_boundaries,
    })
}

pub(super) fn prepare_paragraph_kerning(
    para: &Paragraph,
    text_chars: &[char],
    styles: &ResolvedStyleSet,
    space_metric: SpaceMetric,
    inline_controls: &[FlowInlineControl],
) -> Option<PreparedParagraphKerning> {
    // 모델 한 칸→표시 여러 글자의 값은 현재 scalar 커닝 투영의 지원 범위 밖이다.
    if !para.layout_field_values.is_empty() {
        return None;
    }
    let paragraph_requests_kerning = if para.char_shapes.is_empty() {
        styles
            .char_styles
            .first()
            .is_some_and(|style| style.kerning)
    } else {
        para.char_shapes.iter().any(|shape| {
            styles
                .char_styles
                .get(shape.char_shape_id as usize)
                .is_some_and(|style| style.kerning)
        })
    };
    if !paragraph_requests_kerning {
        return None;
    }
    let context = styles.kerning_measurement_context.as_ref()?.clone();
    let projection =
        prepare_paragraph_projection(para, text_chars, styles, space_metric, inline_controls)?;
    if !projection
        .kerning_scalar_styles
        .iter()
        .any(|style| style.requested)
    {
        return None;
    }
    let measurement = context.paragraph_measurement(
        &para.text,
        projection.base_positions,
        &projection.kerning_scalar_styles,
        &projection.hard_boundaries,
    );
    if measurement.disposition
        != crate::renderer::kerning::KerningParagraphMeasurementDisposition::PairAdjusted
    {
        return None;
    }

    Some(PreparedParagraphKerning {
        context,
        scalar_styles: projection.kerning_scalar_styles,
        hard_boundaries: projection.hard_boundaries,
        measurement,
    })
}

pub(super) fn has_rtl_or_bidi_control(text: &str) -> bool {
    text.chars().any(|character| {
        matches!(
            character as u32,
            0x0590..=0x08FF
                | 0xFB1D..=0xFDFF
                | 0xFE70..=0xFEFF
                | 0x10800..=0x10FFF
                | 0x1E800..=0x1EEFF
                | 0x200E..=0x200F
                | 0x202A..=0x202E
                | 0x2066..=0x2069
        )
    })
}

/// Run Q2-C only at the opt-in composition boundary and retain the exact Arc
/// returned by the transaction.  Every malformed or unsupported input maps to
/// `None`; the legacy `ComposedParagraph` fields are never rewritten here.
pub(in crate::renderer::composer) fn compose_horizontal_shaping_handoff(
    para: &Paragraph,
    composed: &ComposedParagraph,
    styles: &ResolvedStyleSet,
) -> Option<std::sync::Arc<crate::renderer::shaping_paragraph::HorizontalShapingLineOutcome>> {
    let kerning_context = styles.kerning_measurement_context.as_ref()?;
    let shaping_context = styles.horizontal_shaping_context.as_ref()?;
    if kerning_context.registry_generation() != shaping_context.registry_generation() {
        return None;
    }
    let q2_candidate =
        crate::renderer::shaping_paragraph::is_bounded_horizontal_shaping_candidate_text(
            &para.text,
        );
    if !q2_candidate && shaping_context.instance_request_count() == 0 {
        return None;
    }

    let text_chars = para.text.chars().collect::<Vec<_>>();
    let inline_controls = flow_inline_controls(para, styles);
    let projection = prepare_paragraph_projection(
        para,
        &text_chars,
        styles,
        SpaceMetric::Stored,
        &inline_controls,
    )?;
    let kerning_measurement = kerning_context.paragraph_measurement(
        &para.text,
        projection.base_positions.clone(),
        &projection.kerning_scalar_styles,
        &projection.hard_boundaries,
    );
    let (fallback_positions, fallback_owner) = if kerning_measurement.disposition
        == crate::renderer::kerning::KerningParagraphMeasurementDisposition::PairAdjusted
    {
        (
            kerning_measurement.positions(),
            crate::renderer::shaping_paragraph::HorizontalShapingFallbackOwner::W9K1,
        )
    } else {
        (
            projection.base_positions.as_slice(),
            crate::renderer::shaping_paragraph::HorizontalShapingFallbackOwner::ExistingK0,
        )
    };

    let code_point_count = text_chars.len();
    let mut candidate_boundaries = composed
        .lines
        .iter()
        .map(|line| line.char_start)
        .chain(std::iter::once(code_point_count))
        .collect::<Vec<_>>();
    candidate_boundaries.sort_unstable();
    candidate_boundaries.dedup();
    if candidate_boundaries
        .iter()
        .any(|index| *index > code_point_count)
    {
        return None;
    }
    let available_widths_px = composed
        .lines
        .iter()
        .map(|line| hwpunit_to_px(line.segment_width, 96.0))
        .collect::<Vec<_>>();
    if available_widths_px.is_empty()
        || available_widths_px
            .iter()
            .any(|width| !width.is_finite() || *width <= 0.0)
    {
        return None;
    }

    let composed_text = composed
        .lines
        .iter()
        .flat_map(|line| line.runs.iter())
        .map(|run| run.text.as_str())
        .collect::<String>();
    let has_char_overlap = composed
        .lines
        .iter()
        .flat_map(|line| line.runs.iter())
        .any(|run| run.char_overlap.is_some());
    let para_style = styles.para_styles.get(para.para_shape_id as usize);
    let paragraph = crate::renderer::shaping_paragraph::HorizontalShapingParagraphRequest {
        attempt_id_base: 1,
        text: &para.text,
        fallback_positions,
        scalar_styles: &projection.shaping_scalar_styles,
        hard_boundaries: &projection.hard_boundaries,
        fallback_owner,
        model_text_matches_shaping_text: composed_text == para.text,
        horizontal_ltr_bidi0: !has_rtl_or_bidi_control(&para.text),
        condense_min_space: para_style
            .map(|style| style.condense_min_space)
            .unwrap_or(0),
        has_inline_controls: !para.controls.is_empty(),
        has_tabs: para.text.contains('\t'),
        has_rotation: false,
        has_char_overlap,
    };
    let request = crate::renderer::shaping_paragraph::HorizontalShapingLineRequest {
        paragraph,
        candidate_boundaries: &candidate_boundaries,
        available_widths_px: &available_widths_px,
    };
    let outcome = if q2_candidate {
        let mut transaction = shaping_context.transaction();
        std::sync::Arc::new(
            crate::renderer::shaping_paragraph::run_horizontal_shaping_line_transaction(
                &mut transaction,
                &request,
            ),
        )
    } else {
        let line = composed.lines.first()?;
        let run = line.runs.first()?;
        if composed.lines.len() != 1
            || line.runs.len() != 1
            || line.has_line_break
            || line.char_start != 0
            || run.text != para.text
            || run.display_text.is_some()
        {
            return None;
        }
        let slot = projection.shaping_scalar_styles.first()?.slot;
        let mut transaction = shaping_context.explicit_instance_transaction(slot).ok()?;
        // An explicit default remains distinct in the request registry and
        // shaping cache, but must not widen the product activation surface.
        // Returning to the existing composer here preserves Q2 pixels and
        // geometry; only a canonical non-default instance may publish the
        // Q3-E portable pair.
        if transaction.is_default_instance() {
            return None;
        }
        if !crate::renderer::shaping_paragraph::is_bounded_explicit_instance_candidate_text(
            &para.text,
        ) {
            return None;
        }
        std::sync::Arc::new(
            crate::renderer::shaping_paragraph::run_bounded_explicit_instance_line_transaction(
                &mut transaction,
                &request,
            ),
        )
    };
    crate::renderer::shaping_composition::retain_qualified_horizontal_shaping_outcome(outcome)
}

pub(super) fn apply_paragraph_kerning_to_tokens(
    tokens: &mut [BreakToken],
    measurement: &crate::renderer::kerning::KerningParagraphMeasurement,
) -> Option<()> {
    for token in tokens {
        let BreakToken::Text {
            start_idx,
            end_idx,
            width,
            char_widths,
            ..
        } = token
        else {
            continue;
        };
        *width = measurement.range_width(*start_idx, *end_idx)?;
        *char_widths = (*start_idx..*end_idx)
            .map(|index| measurement.range_width(index, index + 1))
            .collect::<Option<Vec<_>>>()?;
    }
    Some(())
}
