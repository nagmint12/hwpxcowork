//! [hwpx-cowork] 2026-11-28 줄 조각 K3a(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 조각 몫
//! — 줄 고리 `layout_paragraph_in_frame*`·`try_layout_paragraph_in_frame_impl`.
//! 모듈 자리는 `composer::line_breaking::line_build`(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 몸통의 `super::`(composer)→`super::super::` 로만 적었다. 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

// [hwpx-cowork] 한/글 2022 재저장 줄로 확인. 문단 SQUEEZE는 폭에 의한 분할만
// 막는다. Shift+Enter는 채움의 LineBreak 토큰이 소비하므로 각 줄의 끝을 보존한다.
pub(crate) fn squeeze_text_lines(para: &Paragraph, style: Option<&ResolvedParaStyle>) -> bool {
    style.is_some_and(|s| s.line_wrap_squeeze)
        && para.controls.iter().all(control_is_width_neutral_marker)
}

// [hwpx-cowork] 폭 비교에만 쓰는 한계. 실제 문단 상자와 탭·정렬 기준은 그대로 둔다.
pub(super) const NO_SOFT_WRAP_PX: f64 = (i32::MAX / 4) as f64 / 75.0;

/// Lay out the small scalar/Picture-band paragraph subset through a
/// caller-owned physical frame.
///
/// Every interval returned by one carve belongs to the same physical row. The
/// cursor continues from left to right and the frame does not advance until
/// that complete row has been committed.
pub(crate) fn layout_paragraph_in_frame(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<Vec<LineSeg>> {
    layout_paragraph_in_frame_impl(para, frame, styles, dpi, true, 0, FramePurpose::Body)
}

pub(crate) fn layout_paragraph_in_frame_with_storage<S: Storage>(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<Option<Vec<LineSeg>>, S::Error> {
    try_layout_paragraph_in_frame_impl(
        para,
        frame,
        styles,
        dpi,
        true,
        0,
        FramePurpose::Body,
        storage,
    )
}

/// [hwpx-cowork] 2026-11-26 R4P2: 자기 떠 있는 개체 host 의 줄 짓기(줄 자리 깎기·차수 뒤 줄 다시 나눔). 본문 채움과 같고,
/// 떠 있는 그림·도형이 여럿이거나 자리차지인 문단도 받는다 — 그 개체들은 글자 토큰이 없고(`inline_control_size_hwp`
/// 가 글자처럼 아닌 개체에 `None`) 부른 쪽이 넘긴 줄 조각 배제(`frame.exclusions`)로만 줄을 막는다.
pub(crate) fn layout_float_host_in_frame_with_storage<S: Storage>(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<Option<Vec<LineSeg>>, S::Error> {
    try_layout_paragraph_in_frame_impl(
        para,
        frame,
        styles,
        dpi,
        true,
        0,
        FramePurpose::FloatHost,
        storage,
    )
}

/// 일반 본문 수용 조건을 유지하고 원본 선두 번호와 그림 앵커만 조회한다.
pub(crate) fn layout_picture_anchor_in_frame(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<Vec<LineSeg>> {
    layout_paragraph_in_frame_impl(
        para,
        frame,
        styles,
        dpi,
        true,
        0,
        FramePurpose::PictureAnchor,
    )
}

pub(super) fn layout_paragraph_in_frame_impl(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    allow_kerning: bool,
    start_char: usize,
    purpose: FramePurpose,
) -> Option<Vec<LineSeg>> {
    match try_layout_paragraph_in_frame_impl(
        para,
        frame,
        styles,
        dpi,
        allow_kerning,
        start_char,
        purpose,
        &Unbounded,
    ) {
        Ok(lines) => lines,
        Err(never) => match never {},
    }
}

pub(super) fn try_layout_paragraph_in_frame_impl<S: Storage>(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    allow_kerning: bool,
    start_char: usize,
    purpose: FramePurpose,
    storage: &S,
) -> Result<Option<Vec<LineSeg>>, S::Error> {
    // [#6102] 폭-중립 자리차지 표 host 도 fill 대상 — 표는 줄 폭을 소비하지
    // 않으므로(자기 레이아웃 소유자가 따로 배치) 텍스트만 재래핑하면 된다.
    // [#7160] 저장 줄이 없는 글자처럼 취급 표 host 는 이 채움이 유일한 소유자다.
    let supported = match purpose {
        FramePurpose::Body => {
            supports_picture_band_frame_controls(para)
                || supports_cached_body_frame_controls(para)
                || supports_inline_form_frame_controls(para)
                || (para.line_segs.is_empty() && supports_tac_table_band_frame_controls(para))
                || (para.line_segs.is_empty() && supports_overlay_table_frame_controls(para))
                || supports_overlay_shape_frame_controls(para)
                || no_ls_inline_picture_host_fill(para)
        }
        FramePurpose::PictureAnchor => picture_anchor_projection::admits(para),
        FramePurpose::TextboxGrid | FramePurpose::RecordRows => true,
        // [hwpx-cowork] 2026-11-26 R6B: 저장 줄 있는 표 문단의 줄 고리 계획도 같은 채움(줄은 부른 쪽이 저장 줄과 견줌).
        // [hwpx-cowork] 2026-11-27 개체 조각 2b-1: 계획이 받은 빈 앵커 + 자리차지 개체 하나(`empty_anchor_single_float` — 표 문단 진입만
        // 연다)도 같은 채움 — 이 판정이 빠져 그 문단의 줄 짓기가 없음(`line.pf.float_host_rows` 349문단)으로 떨어졌다.
        FramePurpose::FloatHost => {
            crate::renderer::inline_flow::supports_float_host(para)
                || crate::renderer::inline_flow::supports_stored_topbottom_float_host(para)
                || crate::renderer::inline_flow::empty_anchor_single_float(para)
                // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 저장 줄 있는 글 문단의 자기 떠 있는 개체 host(어울림 여럿 포함)도 같은 채움.
                || crate::renderer::inline_flow::supports_stored_float_host(para)
                || crate::renderer::inline_flow::supports_stored_layered_text(para)
                // [hwpx-cowork] 2026-12-25 새 길로 놓은 표의 문단: 개체는 이미 놓였다 — 표의 칸에 무엇이 들었는지는 줄과 상관없다.
                || (frame.counts_float_codes && crate::renderer::inline_flow::placed_float_host_controls(para))
        }
    };
    if !supported {
        return Ok(None);
    }

    let projected = if (para.line_segs.is_empty()
        && (supports_tac_table_band_frame_controls(para)
            || supports_inline_form_frame_controls(para)))
        || no_ls_inline_picture_host_fill(para) || purpose == FramePurpose::TextboxGrid
    {
        inline_frame_input::project_with_storage(para, styles, dpi, storage)?
    } else {
        None
    };
    // [hwpx-cowork] 2026-12-18 줄 항목 부호의 글자 상자(줄 집계) — 원래 문단의 원시 자리로 센다(투영 문단은 토큰이 아닌 부호의 자리를
    // 잃는다). 한/글 2022 `probe_objects_lineitems` li-col-pic: [단 정의 15pt][그림 1pt] → 간격 1200(이 길 종전 80).
    let marker_items_utf16 = marker_item_utf16_font_sizes_with_storage(para, styles, storage)?;
    let para = projected.as_ref().map_or(para, |(input, _)| input);
    let mut text_chars = storage.collect(para.text.chars())?;
    // 필드는 공백을 건너뛰는 줄 경계가 아닌 원자 토큰이다. 토큰화 전용
    // 필드 마커로 투영하며 원문과 모델 축은 바꾸지 않는다.
    for (position, _) in &para.layout_field_values {
        if let Some(character) = text_chars.get_mut(*position) {
            *character = '\u{0015}';
        }
    }

    // 문단 끝의 빈 run도 마지막 물리 줄의 글자 상자를 소유한다. 가시 글자와
    // 별개인 종단 CharShapeRef를 보존해야 줄 높이·간격·베이스라인을 프레임의
    // 공통 결과로 게시할 수 있다. 앞선 줄이나 개체 마커의 글꼴에는 적용하지 않는다.
    let paragraph_end_font_size = para
        .char_shapes
        .iter()
        .find(|shape| shape.start_pos == para.char_count.saturating_sub(1))
        .and_then(|shape| styles.char_styles.get(shape.char_shape_id as usize))
        .map_or(0.0, |style| style.font_size);
    let para_style = styles.para_styles.get(para.para_shape_id as usize);
    // [hwpx-cowork] 2026-12-13 머리말·꼬리말 기준 문자의 글자 상자: 이 틀 채우기는 2026-12-07(`c3f4ce2566`)부터 저장 줄 없는
    // 문단의 머리말·꼬리말 부호를 받는데(`supports_cached_body_frame_controls`), 그 부호의 글자 모양 높이를 줄 높이에 넣지 않았다.
    // 줄 집계는 줄에 놓인 항목마다 그 글자 모양 높이를 줄 높이에 넣는다 — 한/글 2022 줄 기록(시험지
    // `tests/asan_empty_paragraph.test.mjs` 의 머리말·꼬리말 변형):
    // 12pt 부호 + 10pt 'MARK' 줄 = 12pt 줄(BEFORE→MARK 14.7pt), 20pt 부호 = 21.5pt, 6pt 부호 = 바뀌지 않음.
    // 이 틀 채우기로 오기 전 길(`reflow.rs` 의 `floating_anchor_char_font_sizes`)이 쓰던 같은 목록에서 머리말·꼬리말만 읽는다
    // (다른 떠 있는 개체 기준 문자는 이 길에서 한/글 실측으로 다시 맞춘 적이 없어 넓히지 않는다 — 미검증).
    let header_footer_anchors: Vec<(usize, f64)> = {
        let all = floating_anchor_char_font_sizes_with_storage(para, styles, storage)?;
        let positions: Vec<usize> = para
            .controls
            .iter()
            .zip(para.try_control_text_positions(storage)?)
            // [hwpx-cowork] 2026-12-25 새 길로 놓은 표의 문단은 떠 있는 개체의 부호도 센다: 한/글 2022 저장 줄 지운 `pr-1674` 문단 27(14pt 부호의 표 + 11pt
            // 부호의 표 + 빈 글)의 줄 1,400 — 끝 글자 모양만 보면 1,100 이라 뒤 문단이 493 위로 올라갔다.
            .filter(|(control, _)| frame.counts_float_codes || matches!(control, Control::Header(_) | Control::Footer(_)))
            .map(|(_, position)| position)
            .collect();
        all.into_iter().filter(|(position, _)| positions.contains(position)).collect()
    };
    // [#7418·#7436] 목록 마커(글머리표·번호)는 줄 앞을 차지한다. 배치가 마커 기하만큼
    // 줄 시작을 옮기고 가용폭을 줄이므로 채움도 각 행의 첫 구간에서 같은 상자로 줄을 나눈다
    // (`ListMarkerGeometry::breaker_box`). 게시하는 행 기하(구간)는 마커를 포함한 그대로다 —
    // 한/글 저장 행도 마커 자리부터 시작한다.
    let frame_width_hwp = frame.horizontal.end.saturating_sub(frame.horizontal.start);
    let indentation_pattern =
        reflow_indentation_pattern(para_style, &para.line_segs, frame_width_hwp);
    let indent_px = if indentation_pattern == (false, false) {
        0.0
    } else {
        para_style.map_or(0.0, |style| style.indent)
    };
    let indentation_marks = crate::renderer::layout::list_marker_geometry(para, styles)
        .map_or(indentation_pattern, |marker| marker.indentation_marks(indent_px, dpi));
    // 저장 기록이 끄는 것은 문단 들여쓰기뿐이다. 마커의 첫/후속 줄 차이는 유지한다.
    let (marker_hang_px, indent_px) = list_marker_breaker_box(para, styles, indent_px);
    let marker_font_size = list_marker_metrics::include_marker(para, styles, true, 0.0);
    let mut tab_fill = TabFill::for_paragraph(
        para_style,
        indent_px,
        crate::renderer::hwpunit_to_px(
            frame.horizontal.end.saturating_sub(frame.horizontal.start),
            dpi,
        ),
    );
    tab_fill.default_width_px = styles.default_tab_width(tab_fill.default_width_px);
    tab_fill.word_compat_target = styles.word_compat_target;
    tab_fill.hang_last_period = styles.flow_options.do_not_align_last_period;
    let english_break_unit = para_style
        .map(|style| style.english_break_unit)
        .unwrap_or(0);
    let korean_break_unit = para_style.map(|style| style.korean_break_unit).unwrap_or(0);
    let condense_min_space = para_style
        .map(|style| style.condense_min_space)
        .unwrap_or(0);
    let line_spacing_type = para_style
        .map(|style| style.line_spacing_type)
        .unwrap_or(LineSpacingType::Percent);
    let line_spacing_value = para_style.map(|style| style.line_spacing).unwrap_or(160.0);
    // Keep Equation width and height ownership with the current scalar
    // `FlowInlineControl` path. A non-TAC Picture deliberately contributes no
    // inline token: it is represented by the caller's exclusion instead.
    let mut inline_controls = if let Some((_, controls)) = projected.as_ref() {
        storage.copy_slice(controls)?
    } else if para.line_segs.is_empty() && supports_tac_table_band_frame_controls(para) {
        // [#7160] 저장 줄이 없는 TAC 표 host 는 표 폭까지 줄 경계 판정에 넣는다.
        flow_inline_controls_with_tac_tables_with_storage(para, styles, dpi, storage)?
    } else {
        flow_inline_controls_with_storage(para, styles, storage)?
    };
    // [hwpx-cowork] 2026-12-01 줄·틀: 각주·미주 표지 폭도 틀 줄 채우기에(옛 줄 채우기와 같은 셈 — `push_note_marker_controls`).
    if projected.is_none() {
        push_note_marker_controls(para, styles, dpi, &mut inline_controls, storage)?;
        // [hwpx-cowork] 2026-12-01 줄 시작 2: 결과 글이 빈 상호 참조의 표시 글 폭도(`push_crossref_display_controls`).
        push_crossref_display_controls(para, styles, dpi, &mut inline_controls, storage)?;
    }
    if purpose == FramePurpose::PictureAnchor {
        let prefix = crate::renderer::layout::leading_endnote_prefix_geometry(para, styles, 0);
        if prefix.advance > 0.0 && prefix.height > 0.0 {
            if std::env::var_os("RHWP_PICTURE_ANCHOR_DEBUG").is_some() {
                eprintln!(
                    "PICTURE_ANCHOR_PREFIX advance={:.4} height={:.4} baseline={:.4}",
                    prefix.advance, prefix.height, prefix.baseline,
                );
            }
            // 표시가 전진시키는 첫 본문의 원점을 동일한 inline 채움에 연결한다.
            // 원본 scalar/control offset을 바꾸거나 번호를 문서에 삽입하지 않는다.
            storage.reserve(&mut inline_controls, 1)?;
            inline_controls.push(FlowInlineControl {
                char_position: 0,
                utf16_position: 0,
                width_hwp: px_to_hwpunit(prefix.advance, dpi),
                height_hwp: px_to_hwpunit(prefix.height, dpi),
                baseline_distance_hwp: Some(px_to_hwpunit(prefix.baseline, dpi)),
                spacing_height_hwp: None,
            });
            storage.bytes(std::mem::size_of_val(inline_controls.as_slice()))?;
            inline_controls.sort_by_key(|control| control.char_position);
        }
    }
    // [#3128] 프레임이 들여쓰기 추적을 잃던 자리. 종전에는 여기서 `false` 를 박아
    // 두어, 저장 `LINE_SEG` 가 없는 들여쓴 셀 문단도 글꼴 고유 공백 폭으로 쟀다.
    // 실측: `76076_regulatory_analysis.hwp` 에서 이 술어를 만족하는 문단이 74 개고,
    // 그 전부가 이 경로로 들어온다.
    let space_metric =
        if super::super::missing_lineseg_indented_cell_has_uniform_metrics_with_tracking(para, styles) {
            SpaceMetric::HalfCell
        } else if frame.kopub_justified_space
            && para_style.is_some_and(|style| style.alignment == Alignment::Justify)
        {
            SpaceMetric::KoPubJustified
        } else {
            SpaceMetric::Stored
        };
    let mut tokens = try_tokenize_paragraph_with_regenerated_space_metric(
        &text_chars,
        &para.char_offsets,
        &para.char_shapes,
        styles,
        english_break_unit,
        korean_break_unit,
        space_metric,
        &inline_controls,
        para.control_mask & (1 << 0x18) != 0,
        &para.literal_figure_spaces,
        storage,
    )?;
    apply_resolved_field_tokens_with_storage(para, styles, &inline_controls, &mut tokens, storage)?;
    apply_auto_number_tokens_with_storage(para, styles, &inline_controls, &mut tokens, storage)?;
    apply_auto_left_tab_targets(&mut tokens, para_style);
    let prepared_kerning = allow_kerning
        .then(|| {
            prepare_paragraph_kerning(para, &text_chars, styles, space_metric, &inline_controls)
        })
        .flatten()
        .and_then(|prepared| {
            apply_paragraph_kerning_to_tokens(&mut tokens, &prepared.measurement).map(|_| prepared)
        });
    let mut kerning_transaction = prepared_kerning
        .as_ref()
        .map(|prepared| prepared.context.layout_session());
    let mut kerning_break_session = prepared_kerning.as_ref().and_then(|prepared| {
        crate::renderer::kerning::KerningParagraphBreakSession::new(
            &para.text,
            &prepared.scalar_styles,
            &prepared.hard_boundaries,
            &prepared.measurement,
            kerning_transaction.as_mut()?,
        )
        .ok()
    });
    // 양쪽정렬의 마지막 가시 줄은 공백 분배 대상이 아니다. 들여쓴 셀의
    // 중간 줄은 기존 반각 채움을 유지하고, 남은 문단 전체가 현재 구간에
    // 들어가는 마지막 줄만 글꼴 공백으로 확정한다. 첫 줄에만 한정하면
    // 다줄 문단 끝의 불필요한 줄바꿈과 다음 페이지 밀림이 남는다.
    // 커닝은 별도 paragraph transaction이 폭을 소유하므로 그 경로는 유지한다.
    let terminal_tokens = (space_metric == SpaceMetric::HalfCell
        && prepared_kerning.is_none()
        && para_style
            .is_some_and(|style| style.alignment == crate::model::style::Alignment::Justify))
    .then(|| {
        let mut tokens = try_tokenize_paragraph_with_regenerated_space_metric(
            &text_chars,
            &para.char_offsets,
            &para.char_shapes,
            styles,
            english_break_unit,
            korean_break_unit,
            SpaceMetric::Stored,
            &inline_controls,
            para.control_mask & (1 << 0x18) != 0,
            &para.literal_figure_spaces,
            storage,
        )?;
        apply_resolved_field_tokens_with_storage(
            para,
            styles,
            &inline_controls,
            &mut tokens,
            storage,
        )?;
        apply_auto_number_tokens_with_storage(para, styles, &inline_controls, &mut tokens, storage)?;
        apply_auto_left_tab_targets(&mut tokens, para_style);
        Ok(tokens)
    })
    .transpose()?;
    let mut letter_spacing_px =
        try_resolved_paragraph_letter_spacing(para, &text_chars, styles, space_metric, storage)?;
    if projected.is_some() {
        for control in &inline_controls {
            letter_spacing_px[control.char_position] = 0.0;
        }
    }
    let fallback_font_size = if para.text.is_empty() {
        para.char_shapes
            .first()
            .and_then(|char_shape| styles.char_styles.get(char_shape.char_shape_id as usize))
            .map(|style| style.font_size)
            .unwrap_or(12.0)
    } else {
        12.0
    };
    // This matches the scalar path's terminal-control behavior: controls not
    // admitted to `FlowInlineControl` because they sit after the last visible
    // character enlarge the first line box without inventing a second width
    // accounting path.
    let mut terminal_objects = InlineRowMetrics::default();
    if inline_controls.is_empty() {
        for control in &para.controls {
            if let Some((_, height)) =
                inline_control_occupied_size_hwp_with_storage(control, styles, dpi, storage)?
            {
                terminal_objects.include(
                    height,
                    flow_inline_baseline_hwp(control, height),
                    inline_control_spacing_height_hwp(control, height),
                );
            }
        }
    }
    // Fresh rows inherit only provenance. Page/column-first, empty, indent,
    // paragraph-head, and FIRST/LAST are properties of the newly projected
    // physical row and must not leak from the cached first row.
    let source_tag = para
        .line_segs
        .first()
        .map(|segment| segment.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY)
        .unwrap_or(LineSeg::TAG_IMPLEMENTATION_PROPERTY);
    let first_row = frame.row_count();
    let frame_checkpoint = frame.try_append_checkpoint(storage)?;
    let mut cursor = FillCursor::replay_from_boundary(&tokens, start_char, start_char == 0);
    // 확정된 물리 구간은 원본 격자 폭 자체가 경계다. 추정 여유를 더하면
    // 4 HU 격자로 내린 칸에도 26 HU 초과 글자가 들어가 격자 계약이 무효화된다.
    cursor.allow_metric_tolerance = false;

    let result = (|| {
        while !cursor.finished {
            // [hwpx-cowork] 2026-11-27 줄 메트릭-3: 깎기 높이는 줄을 채우기 전에 한 번 — 줄 상자 높이 L(
            //). 단 폭으로 줄 시작부터 쌓은 범위의 항목 높이 최댓값이다. 채운 뒤의 줄 메트릭
            // (줄 간격·격자 셈)으로 다시 깎지 않는다(다시 깎는 것은 모든 조각이 비었을 때 같은 L 로
            // 다음 y 뿐, 줄 조각 = `try_carve` 안). 한/글 2022 값 metric_carve·metric_carvew(`tests/fixtures/layout/probe_objects_metric_carve{,w}_hangul.json`).
            let line_box_hwp = carve_height::line_box_height_hwp(&carve_height::LineBoxInput {
                para,
                para_style,
                styles,
                text: &text_chars,
                tokens: &tokens,
                inline_controls: &inline_controls,
                letter_spacing_px: &letter_spacing_px,
                start: cursor.line_start_idx,
                first_line: start_char == 0 && frame.row_count() == first_row,
                marker_width_px: marker_hang_px,
                frame_width_hwp,
                terminal_object_height_hwp: terminal_objects.height,
                dpi,
            });
            // [hwpx-cowork] 2026-11-27 줄 조각: 줄 첫 글자 수용 — 최소 폭 이상 조각을 깎은 뒤 첫 글자 판단.
            // 규칙: 이 물리 줄의 모든 조각이
            // 줄 첫 글자의 전진폭보다 좁고 그 아래에 다시 시도할 y(배제 띠 끝)가 있으면, 그 줄에는 글자를 넣지 않는다. 문단 첫 줄이
            // 글자 앞의 폭 없는 조판 부호(개체 제어 문자)를 가지면 그 부호만 이 줄에 남기고, 글자는 띠가 끝나는 y 에서 다시 시작한다.
            // 한/글 2022 실측(compatwidthh·w): 283HU 옆 조각 + Hunmin 11pt i·가·W — 그림 제어만 위 줄, 글자는 개체 아래.
            // 종전의 시험지 지문 가드(최소 폭 283·배제 1개·컨트롤이 어울림 그림 하나일 때만)를 이 일반 규칙으로 바꿨다.
            // 최소 폭 1440HU 문서·문단 둘째 줄 이후의 같은 경우는 미실측(같은 규칙을 쓴다).
            if cursor.fallback_char_idx.is_none() {
                if let Some(BreakToken::Text { start_idx, end_idx, base_width, char_widths, max_font_size, .. }) =
                    tokens.get(cursor.token_index)
                {
                    // [hwpx-cowork] 2026-11-27 줄 조각: '첫 글자'는 글자 하나(첫가끝 묶음)다. 글자 모드 토큰은 줄머리 금칙 글자(`뒤.` 의
                    // `.`)를 붙여 한 토큰으로 재고 글자별 폭을 두지 않으므로, 토큰 폭을 쓰면 붙은 금칙 글자까지 첫 글자로 센다.
                    // 한/글 2022 실측(compatwidthh·w, 자간 −3% 11pt): `뒤.` 는 1099HU 조각에 들고(`뒤` 1067HU) 900HU 에서 내려간다.
                    let first_width = round_px_to_hwpunit(
                        match char_widths.first() {
                            Some(width) => *width,
                            None if hangul_jamo_cluster_end(&text_chars, *start_idx) < *end_idx => {
                                try_first_cluster_width_px(
                                    &text_chars, *start_idx, &para.char_offsets, &para.char_shapes, styles,
                                    space_metric, &inline_controls, &para.literal_figure_spaces, storage,
                                )?
                            }
                            None => *base_width,
                        },
                        dpi,
                    );
                    let probe = frame.try_append_checkpoint(storage)?;
                    let mut metrics = super::line_metrics::aggregate( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
                        *max_font_size, *max_font_size, line_spacing_type, line_spacing_value, dpi,
                    );
                    let at = cursor.line_start_idx;
                    if let Some(word) =
                        word_line_metrics::for_row(para, styles, &text_chars, at..at + 1, false, dpi)
                    {
                        metrics.line_height = word.height;
                        metrics.text_height = word.height;
                        metrics.baseline_distance = 0;
                    }
                    // [hwpx-cowork] 2026-11-27 줄 메트릭-3: 탐침 깎기도 줄 상자 높이 L — 가로 조각은 줄 상자 높이 L 하나로 깎는다(첫 글자 높이가 아님).
                    frame.try_carve(line_box_hwp, storage)?;
                    // [hwpx-cowork] 2026-12-25 밀림 상태 2: 다음 조각이 남은 개체 아래의 줄은 이 단에서 짓지 않는다. 지은 줄까지 돌려주고 남은 글의
                    // 시작을 틀에 적는다 — 부르는 쪽이 다음 단에서 그 자리부터 새 폭으로 다시 짓는다.
                    if frame.push() == Some(crate::renderer::list_layout::Push::Next) {
                        frame.stopped_at = Some(cursor.line_start_idx);
                        break;
                    }
                    let widest = frame
                        .current_intervals
                        .iter()
                        .map(|lane| lane.end - lane.start)
                        .max()
                        .unwrap_or(0);
                    let retry_at = frame.next_geometry_event.filter(|event| *event > frame.top);
                    if let (Some(event), true) =
                        (retry_at, frame.carved_row_is_usable() && widest < first_width)
                    {
                        let prefix_end = (start_char == 0 && frame.row_count() == first_row)
                            .then(|| para.char_offsets.first().copied())
                            .flatten()
                            .filter(|offset| *offset > 0);
                        if let Some(end) = prefix_end {
                            let mut anchor = storage.vec(frame.current_intervals.len())?;
                            for (index, lane) in frame.current_intervals.iter().enumerate() {
                                let segment = if index == 0 {
                                    RowSegment::new(0..end, lane.clone(), source_tag)
                                } else {
                                    RowSegment::new(end..end, lane.clone(), source_tag | LineSeg::TAG_EMPTY_SEGMENT)
                                };
                                storage.push(&mut anchor, segment)?;
                            }
                            if frame.try_commit_carved_row(metrics, anchor, storage)?.is_none() {
                                return Ok(None);
                            }
                        }
                        frame.top = frame.top.max(event);
                        continue;
                    }
                    frame.try_restore_append_checkpoint(&probe, storage)?;
                }
            }
            let cursor_checkpoint = cursor.clone();
            // [hwpx-cowork] 2026-11-27 줄 메트릭-3: 대체 글꼴 높이로 깎고 → 채우고 → 잰 높이가 다르면 다시 깎던 시행 고리
            // (`MAX_ROW_HEIGHT_TRIALS` 8회·같은 시도면 `return Ok(None)`)를 지웠다 — 한/글 에는 채운 뒤 잰 높이로 다시 깎기가 없다.
            // 한/글 2022 metric_carve `carve-big-out`: 22pt 글자가 단 폭 안·첫 조각 밖이면 L = 2200 으로 22520HU 조각을 깎고 줄에는
            // 11pt 만 든다 — 종전 고리는 2200↔1100 을 오가다 같은 시도로 넘겨 어울림 그림을 피하지 않은 단 폭 줄이 됐다.
            {
                let intervals =
                    storage.collect(frame.try_carve(line_box_hwp, storage)?.iter().cloned())?;
                if frame.push() == Some(crate::renderer::list_layout::Push::Next) {
                    frame.stopped_at = Some(cursor.line_start_idx); // [hwpx-cowork] 2026-12-25 위와 같음
                    break;
                }
                // Asked before filling so a degenerate carve costs no
                // tokenization, but it is the same question
                // `commit_carved_row` asks — one rule, not two.
                // [hwpx-cowork] 2026-11-27 줄 메트릭-3: 남김 — 쓸 수 있는 가로 조각이 없으면 이 줄 짓기를 끝낸다.
                if !frame.carved_row_is_usable() {
                    return Ok(None);
                }

                let mut segments = storage.vec(intervals.len())?;
                // 번호·글머리표도 첫 물리 줄의 글자다. 뒤 줄에는 참여하지 않는다.
                let mut maximum_font_size = if start_char == 0 && frame.row_count() == first_row {
                    marker_font_size
                } else {
                    0.0
                };
                let mut row_objects = if frame.row_count() == first_row {
                    terminal_objects
                } else {
                    InlineRowMetrics::default()
                };
                let mut row_terminated = false;
                // [hwpx-cowork] 2026-12-19 글자 줄의 개체 슬롯 글자 모양(간격 기준만 — 아래 `slot_fs`).
                let mut slot_spacing_font_size = 0.0_f64;
                let mut row_end = cursor_checkpoint.line_start_idx;
                // [hwpx-cowork] 저장 줄이 없는 칸도 문단의 '한 줄로 입력'을
                // 실제 프레임 채움에 전달한다. 원래 상자 폭은 배치·자간에 쓴다.
                // [hwpx-cowork] 강제 개행이 있는 문단도 각 줄 안에서는 같은 규칙이다.
                let squeeze = squeeze_text_lines(para, para_style);
                let interval_width = |index: usize, interval: &std::ops::Range<i32>| {
                    if squeeze {
                        return NO_SOFT_WRAP_PX;
                    }
                    let width = crate::renderer::hwpunit_to_px(
                        interval.end.saturating_sub(interval.start),
                        dpi,
                    );
                    if index == 0 {
                        (width - marker_hang_px).max(1.0)
                    } else {
                        width
                    }
                };
                // [hwpx-cowork] 2026-12-25 들여쓰기·내어쓰기도 첫 구간의 몫이다: 내어쓰기만큼 안에서 시작하는 뒤 줄은 왼쪽 조각이 그보다 좁으면 비운다(공개 문서 `issue9228` 문단
                // 81: 내어쓰기 10,785, 왼쪽 조각 3,480 은 빈 조각이고 글은 오른쪽에서 시작한다). 새 길로 놓은 표 옆의 줄만.
                let lead_px = match purpose {
                    FramePurpose::RecordRows if cursor.is_first_line => indent_px.max(0.0),
                    FramePurpose::RecordRows => (-indent_px).max(0.0),
                    _ => 0.0,
                };
                let word_width = |index: usize, interval: &std::ops::Range<i32>| {
                    interval_width(index, interval) - if index == 0 { lead_px } else { 0.0 }
                };
                // 마커는 첫 구간만 소유한다. 낱말 회피도 같은 실제 가용 폭을 비교한다.
                let widest_available_px = intervals
                    .iter()
                    .enumerate()
                    .map(|(index, interval)| word_width(index, interval))
                    .fold(0.0, f64::max);
                for (interval_index, interval) in intervals.into_iter().enumerate() {
                    let available_width_px = interval_width(interval_index, &interval);
                    let word_width_px = word_width(interval_index, &interval);
                    // 들여쓰기·내어쓰기는 물리 행의 첫 구간만 소유한다.
                    // 같은 행에서 개체 반대편 구간으로 이어져도 다시 차감하지 않는다.
                    let interval_indent_px = if interval_index == 0 { indent_px } else { 0.0 };
                    // 같은 물리 줄의 다른 구간에 온전한 낱말이 들어가면 그대로 보존한다.
                    // 넓은 구간을 채운 뒤 좁은 옆 구간 때문에 글자 단위로 쪼개지 않는다.
                    if cursor.fallback_char_idx.is_none() {
                        if let Some(BreakToken::Text {
                            base_width,
                            end_idx,
                            ..
                        }) = tokens.get(cursor.token_index)
                        {
                            let word = FitWidthHwp::trimmed(
                                to_hwp(*base_width),
                                &letter_spacing_px,
                                *end_idx,
                            );
                            let fits = |width| {
                                text_token_fits_in_line_with_tolerance_hwp(
                                    0, word, 0, width, None, 0,
                                )
                            };
                            let widest_available = to_hwp(widest_available_px);
                            if word_width_px < widest_available_px
                                && !fits(to_hwp(word_width_px))
                                && fits(widest_available)
                            {
                                let boundary =
                                    char_index_to_utf16_offset(para, cursor.line_start_idx);
                                segments.push(RowSegment::new(
                                    boundary..boundary,
                                    interval,
                                    source_tag | LineSeg::TAG_EMPTY_SEGMENT,
                                ));
                                continue;
                            }
                        }
                    }
                    let tab_grid_origin_px = crate::renderer::hwpunit_to_px(interval.start, dpi)
                        + if interval_index == 0 {
                            marker_hang_px
                        } else {
                            0.0
                        };
                    cursor.tab_grid_origin_px = Some(tab_grid_origin_px);
                    let terminal = terminal_tokens.as_ref().and_then(|terminal_tokens| {
                        let mut replay = FillCursor::replay_from_boundary(
                            terminal_tokens,
                            cursor.line_start_idx,
                            cursor.is_first_line,
                        );
                        replay.allow_metric_tolerance = false;
                        replay.tab_grid_origin_px = Some(tab_grid_origin_px);
                        let filled = fill_one_interval(
                            terminal_tokens,
                            &text_chars,
                            available_width_px,
                            interval_indent_px,
                            tab_fill,
                            korean_break_unit,
                            condense_min_space,
                            &letter_spacing_px,
                            &mut replay,
                            None,
                        )?;
                        (filled.termination == FillTermination::ParagraphEnd)
                            .then_some((filled, replay))
                    });
                    let selected_space_metric = if terminal.is_some() {
                        SpaceMetric::Stored
                    } else {
                        space_metric
                    };
                    let filled = if let Some((filled, replay)) = terminal {
                        cursor = replay;
                        filled
                    } else {
                        let Some(filled) = fill_one_interval(
                            &tokens,
                            &text_chars,
                            available_width_px,
                            interval_indent_px,
                            tab_fill,
                            korean_break_unit,
                            condense_min_space,
                            &letter_spacing_px,
                            &mut cursor,
                            kerning_break_session.as_mut(),
                        ) else {
                            return Ok(None);
                        };
                        filled
                    };
                    let line = &filled.line;
                    // [hwpx-cowork] 2026-12-19 개체 슬롯(투영 문단의 U+FFFC — 그 개체 run 의 글자 모양)은 글자 줄의 간격 기준에만 든다.
                    // 높이는 개체 차지 높이(`row_objects`)와 글자 항목이 정한다. 한/글 2022 실측 e2objrun: [글 10pt][그림 1000 run 17pt][글]
                    // → 줄 1000·간격 1360(종전 엔진 1700·1360). 글 없는 줄(개체·빈칸만)은 종전대로(재지 않음).
                    let slot_fs = text_chars
                        .get(line.start_idx..line.end_idx)
                        .unwrap_or(&[])
                        .iter()
                        .enumerate()
                        .filter(|(_, ch)| **ch == '\u{FFFC}')
                        .filter_map(|(offset, _)| para.char_shape_id_at(line.start_idx + offset))
                        .filter_map(|id| styles.char_styles.get(id as usize))
                        .map(|style| style.font_size)
                        .fold(0.0, f64::max);
                    let glyph_fs = text_chars
                        .get(line.start_idx..line.end_idx)
                        .unwrap_or(&[])
                        .iter()
                        .enumerate()
                        .filter(|(_, ch)| **ch != '\u{FFFC}')
                        .filter_map(|(offset, _)| para.char_shape_id_at(line.start_idx + offset))
                        .filter_map(|id| styles.char_styles.get(id as usize))
                        .map(|style| style.font_size)
                        .fold(0.0, f64::max);
                    let line_has_glyph = text_chars
                        .get(line.start_idx..line.end_idx)
                        .is_some_and(row_has_visible_text);
                    if line_has_glyph && slot_fs > glyph_fs && line.max_font_size > glyph_fs {
                        maximum_font_size = maximum_font_size.max(glyph_fs);
                        slot_spacing_font_size = slot_spacing_font_size.max(slot_fs);
                    } else {
                        maximum_font_size = maximum_font_size.max(line.max_font_size);
                    }
                    if filled.termination == FillTermination::ParagraphEnd {
                        maximum_font_size = maximum_font_size.max(paragraph_end_font_size);
                    }
                    // 강제 줄 나눔 글자도 문단 끝 표지처럼 제 줄의 글자 상자를 갖는다.
                    // 나눔만 남은 줄이 12px 기본값으로 접히면 한/글 정본보다 줄마다
                    // 4.8px 짧다(80168 표 칸 `⏎②…` 첫 줄: 한/글 19.2px 간격).
                    if filled.termination == FillTermination::ForcedBreak {
                        let break_font_size = line
                            .end_idx
                            .checked_sub(1)
                            .and_then(|idx| para.char_shape_id_at(idx))
                            .and_then(|id| styles.char_styles.get(id as usize))
                            .map_or(0.0, |style| style.font_size);
                        maximum_font_size = maximum_font_size.max(break_font_size);
                    }
                    // [hwpx-cowork] scalar 재조판과 같은 명시 줄바꿈 글자 모양.
                    // 끝의 빈 줄을 프레임의 12px 안내 폴백으로 재면 줄 간격이 갈린다.
                    if line.max_font_size <= 0.0 {
                        maximum_font_size = maximum_font_size.max(
                            line_break_char_font_size_px(para, styles, line).unwrap_or(0.0),
                        );
                    }
                    for control in inline_controls.iter().filter(|control| {
                        inline_control_flow::owns_line(control, line, text_chars.len())
                    }) {
                        row_objects.include(
                            control.height_hwp,
                            control.baseline_distance_hwp,
                            control.spacing_height_hwp,
                        );
                    }
                    row_end = row_end.max(line.end_idx);
                    let text_start =
                        if start_char == 0 && frame.row_count() == first_row && segments.is_empty()
                        {
                            0
                        } else {
                            line_start_utf16_offset(para, line.start_idx, &inline_controls)
                        };
                    let text_end = line_start_utf16_offset(para, line.end_idx, &inline_controls)
                        .max(text_start);
                    let mut segment = RowSegment::new(text_start..text_end, interval, source_tag);
                    segment.space_metric = selected_space_metric;
                    segments.push(segment);

                    if filled.termination != FillTermination::IntervalFull {
                        row_terminated = true;
                        break;
                    }
                }

                // [hwpx-cowork] 2026-12-18 이 줄(행)의 원시 범위에 놓인 줄 항목 부호(위 `marker_items_utf16`)의 글자 상자 — 행은 첫 조각
                // 시작부터 끝 조각 끝까지([시작, 끝) — 경계 자리는 뒤 행, 글줄 길 `marker_item_char_font_sizes_with_storage` 와 같음),
                // 문단 끝까지 채운 행은 끝 뒤 부호까지.
                if let (Some(first), Some(last)) = (segments.first(), segments.last()) {
                    let (row_start, row_end_utf16) = (first.text_range.start, last.text_range.end);
                    for &(utf16_pos, font_size) in &marker_items_utf16 {
                        if utf16_pos >= row_start && (utf16_pos < row_end_utf16 || cursor.finished) {
                            maximum_font_size = maximum_font_size.max(font_size);
                        }
                    }
                }
                // [hwpx-cowork] 2026-12-13 이 줄에 놓인 머리말·꼬리말 기준 문자(위 `header_footer_anchors`)의 글자 상자.
                if !header_footer_anchors.is_empty() {
                    maximum_font_size = maximum_font_size.max(floating_anchor_font_size_px(
                        &header_footer_anchors,
                        cursor_checkpoint.line_start_idx..row_end,
                        cursor.finished,
                        text_chars.len(),
                    ));
                }
                // 문단 끝까지 채운 물리 줄에서만 종료 문자의 높이를 반영한다.
                // [hwpx-cowork] 2026-11-28 줄 메트릭-3: 이 높이로 다시 깎지 않는다 — 깎기는 줄 머리의 L 한 번, 여기 높이는 줄 집계 몫.
                if cursor.finished {
                    maximum_font_size =
                        maximum_font_size.max(paragraph_end_font_size_px(para, styles));
                }
                let mut metrics = super::line_metrics::aggregate( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
                    maximum_font_size,
                    fallback_font_size,
                    line_spacing_type,
                    line_spacing_value,
                    dpi,
                );
                let word = word_line_metrics::for_row(
                    para, styles, &text_chars, cursor_checkpoint.line_start_idx..row_end,
                    cursor.finished, dpi,
                );
                if word.is_none() && slot_spacing_font_size > maximum_font_size {
                    metrics.line_spacing = line_spacing_for_font_px(
                        line_spacing_type,
                        line_spacing_value,
                        slot_spacing_font_size,
                        dpi,
                    );
                }
                if let Some(word) = word.as_ref() {
                    metrics.line_height = word.height;
                    metrics.text_height = word.height;
                    metrics.baseline_distance = word.baseline;
                    // [hwpx-cowork] 줄 집계. 일반 frame도 저장 줄과 같은 4HU 단위로 전진한다.
                    metrics.line_spacing = word.line_spacing(line_spacing_type, line_spacing_value, dpi);
                }
                if row_objects.height > 0 && styles.flow_options.bottom_object_baseline {
                    metrics = row_objects.finish(
                        metrics,
                        text_chars.get(cursor_checkpoint.line_start_idx..row_end)
                            .is_some_and(row_has_visible_text),
                        styles.flow_options.bottom_object_baseline,
                        para_style.map_or(0, |style| style.vertical_alignment),
                        line_spacing_type, line_spacing_value, dpi,
                    );
                } else if row_objects.height > 0 {
                    let text_baseline = metrics.baseline_distance;
                    let text_line_height = metrics.line_height;
                    if let Some(height) = row_objects.spacing_height {
                        metrics.line_spacing = super::line_spacing::spacing( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
                            line_spacing_type, line_spacing_value, text_line_height.max(height), dpi,
                        );
                    }
                    apply_inline_control_frame_height(&mut metrics, row_objects.height);
                    if let Some(spacing) = object_row_line_spacing_hwp(
                        line_spacing_type,
                        line_spacing_value,
                        metrics.line_height,
                        dpi,
                    ) {
                        metrics.line_spacing = spacing;
                    }
                    if let Some(ascent) = row_objects.intrinsic_ascent {
                        metrics.baseline_distance = combined_equation_row_baseline(
                            text_baseline, text_line_height,
                            row_objects.height_without_intrinsic_ascent, ascent,
                        );
                    }
                }

                if row_terminated && segments.len() < frame.current_intervals.len() {
                    let text_start = segments
                        .last()
                        .map(|segment| segment.text_range.end)
                        .unwrap_or(0);
                    for interval in frame.current_intervals[segments.len()..].iter().cloned() {
                        segments.push(RowSegment::new(
                            text_start..text_start,
                            interval,
                            source_tag | LineSeg::TAG_EMPTY_SEGMENT,
                        ));
                    }
                }

                // 반환용 LineSeg 사본만 표시하면 공통 프레임을 다시 읽는 소비자가
                // 들여쓰기를 잃는다. 확정하는 실제 행에도 같은 기록을 보존한다.
                // [hwpx-cowork] 2026-12-25 문단 가운데부터 다시 짓는 줄에는 첫 줄이 없다.
                let indented = if frame.row_count() == first_row && (start_char == 0 || purpose != FramePurpose::RecordRows) {
                    indentation_marks.0
                } else {
                    indentation_marks.1
                };
                let head = start_char == 0
                    && frame.row_count() == first_row
                    && paragraph_has_head(para_style);
                for (index, segment) in segments.iter_mut().enumerate() {
                    if indented && index == 0 {
                        segment.source_tag |= LineSeg::TAG_INDENTATION;
                    } else {
                        segment.source_tag &= !LineSeg::TAG_INDENTATION;
                    }
                    if head && index == 0 {
                        segment.source_tag |= LineSeg::TAG_PARAGRAPH_HEAD;
                    }
                }
                if frame
                    .try_commit_carved_row(metrics, segments, storage)?
                    .is_none()
                {
                    return Ok(None);
                }
            }
        }
        // [#7160] 저장 줄이 없는 TAC 표 host 에서만 말미 공백 줄을 앞 줄이 흡수한다 —
        // 표가 자기 줄을 얻으면서 그 앞에 남던 공백 줄이 한/글에는 없다.
        if para.line_segs.is_empty() && supports_tac_table_band_frame_controls(para) {
            frame.try_absorb_whitespace_only_rows(&para.text, first_row, storage)?;
        }
        // 실제 행에 확정한 플래그를 그대로 투영한다. 평탄화한 segment 번호로
        // 첫/후속 줄을 다시 추측하면 같은 물리 행의 뒤 구간에 내어쓰기가 붙는다.
        Ok(Some(frame.try_project_line_segs_since(first_row, storage)?))
    })();

    let kerning_failed = kerning_break_session
        .as_ref()
        .and_then(|session| session.failed_reason())
        .is_some();
    if !matches!(result, Ok(Some(_))) {
        frame.restore_owned_append_checkpoint(frame_checkpoint);
    }
    drop(kerning_break_session);
    drop(kerning_transaction);
    if kerning_failed && result.is_ok() {
        // 한 boundary라도 예산/범위 검증에 실패하면 일부 K1 row를 게시하지
        // 않고 문단 전체를 원래 scalar transaction으로 다시 실행한다.
        return try_layout_paragraph_in_frame_impl(
            para, frame, styles, dpi, false, start_char, purpose, storage,
        );
    }
    // [hwpx-cowork] 2026-11-28 줄 메트릭: 틀 생산자가 받아들인 문단을 끝내 짓지 못해 None 을 내면 부른 쪽이 기록 없이 다른 길로
    // 간다 — 그 넘김을 기록 이름 `metric.frame.none` 으로 남긴다(결과 그대로, 기록만). 이 길의 대상이 아닌 문단(머리의 `supported`
    // 거절)은 세지 않는다. 글자 사이 맞춤 다시 하기(위 `return`)는 안쪽 호출이 스스로 남긴다.
    if matches!(result, Ok(None)) {
        crate::renderer::layout_trace_log::fallback_in_context("metric.frame.none");
    }
    result
}

/// [hwpx-cowork] 2026-11-28 줄 조각 K5k(구조 정리 1단계 — 결과 그대로): 줄 짓기 들머리 —
/// 줄을 짓는 공통 이름. 지금 줄을 짓는 길마다 그 함수를 그대로 부르는 감싸기만, 부르는 자리 바꾸기는 K5p.
/// 2단계에서 `build_line(ctx, para, line_no, redo) -> LineOutcome` 하나로 모으고 줄 기록(`LineRecord`)을 채운다.
/// 계획 길(`inline_flow.rs plan_*`)은 이 파일 밖이라 여기 없다.
pub(crate) mod build_line {
    use super::*;
    // [hwpx-cowork] 2026-12-23 목록 조판(`list_layout`)이 부르는 이름들 — `composer::build_line::…`.
    pub(crate) use super::super::line_list::forbidden_words::ForbiddenWords;
    pub(crate) use super::super::line_list::{
        control_marks, fill_rows, head_forbidden, list_fill_supported, object_baseline, row_metrics, tail_forbidden,
        FillFrom, FillOptions, FillStep, RowsEnd,
    };

    /// [hwpx-cowork] 2026-12-23 표가 아닌 글자처럼 개체의 차지 크기 — 줄 채움과 같은 값.
    pub(crate) fn inline_object_size(control: &Control) -> Option<(i32, i32)> {
        inline_control_size_hwp(control)
    }
    /// [hwpx-cowork] 2026-12-23 양식 개체의 차지 크기.
    pub(crate) fn form_size(control: &Control) -> Option<(i32, i32)> {
        match control {
            Control::Form(form) => Some(form_occupied_size_hwp(form)),
            _ => None,
        }
    }


    /// 틀 채움(줄 상자 높이 → 가로 조각 깎기 → 채움). = [`layout_paragraph_in_frame_with_storage`].
    #[allow(dead_code)]
    pub(crate) fn fill_frame<S: Storage>(
        para: &Paragraph,
        frame: &mut LayoutFrame,
        styles: &ResolvedStyleSet,
        dpi: f64,
        storage: &S,
    ) -> Result<Option<Vec<LineSeg>>, S::Error> {
        // 줄이 지어진 길.
        crate::renderer::layout_trace_log::fallback_in_context("line.build_line.frame");
        layout_paragraph_in_frame_with_storage(para, frame, styles, dpi, storage)
    }

    /// 떠 있는 개체를 둔 문단의 틀 채움. = [`layout_float_host_in_frame_with_storage`].
    #[allow(dead_code)]
    pub(crate) fn fill_float_host<S: Storage>(
        para: &Paragraph,
        frame: &mut LayoutFrame,
        styles: &ResolvedStyleSet,
        dpi: f64,
        storage: &S,
    ) -> Result<Option<Vec<LineSeg>>, S::Error> {
        crate::renderer::layout_trace_log::fallback_in_context("line.build_line.float_host");
        layout_float_host_in_frame_with_storage(para, frame, styles, dpi, storage)
    }

    /// [hwpx-cowork] 2026-12-25 새 길로 놓은 표가 있는 단의 글줄을 `start_char`(문단 글의 글자 번호)부터 짓는다. 문단의 꼴을 가리지 않는다 — 부르는 쪽이 받는
    /// 문단은 떠 있는 표와 줄 안 부호뿐이다.
    pub(crate) fn fill_record_rows<S: Storage>(
        para: &Paragraph,
        frame: &mut LayoutFrame,
        styles: &ResolvedStyleSet,
        dpi: f64,
        start_char: usize,
        storage: &S,
    ) -> Result<Option<Vec<LineSeg>>, S::Error> {
        crate::renderer::layout_trace_log::fallback_in_context("line.build_line.record");
        try_layout_paragraph_in_frame_impl(para, frame, styles, dpi, true, start_char, FramePurpose::RecordRows, storage)
    }

    /// 스칼라 다시 짓기(틀 없음 — 다른 진입). = [`try_reflow_line_segs`].
    #[allow(dead_code)]
    pub(crate) fn reflow_scalar<S: Storage>(
        para: &mut Paragraph,
        paragraph_box: ParagraphBox,
        styles: &ResolvedStyleSet,
        dpi: f64,
        storage: &S,
    ) -> Result<(), S::Error> {
        crate::renderer::layout_trace_log::fallback_in_context("line.build_line.scalar");
        try_reflow_line_segs(para, paragraph_box, styles, dpi, storage)
    }

    /// 저장 줄 받기(차수 뒤 줄 다시 나눔 대조를 지나면 저장 줄, 아니면 틀로 다시 지음). = [`resolve_stored_line_segs_in_frame_with_storage`].
    #[allow(dead_code, clippy::too_many_arguments)]
    pub(crate) fn admit_stored<S: crate::storage::Storage>(
        para: &Paragraph,
        frame: &mut LayoutFrame,
        styles: &ResolvedStyleSet,
        dpi: f64,
        legacy_hwp3_stored_geometry: bool,
        miss_policy: StoredRowMissPolicy,
        stale: bool,
        float_carve_evidence: &[crate::renderer::float_placement::FloatCarveEvidence],
        known_square_band: bool,
        storage: &S,
    ) -> Result<Option<StoredRowResolution>, S::Error> {
        crate::renderer::layout_trace_log::fallback_in_context("line.build_line.stored");
        resolve_stored_line_segs_in_frame_with_storage(
            para,
            frame,
            styles,
            dpi,
            legacy_hwp3_stored_geometry,
            miss_policy,
            stale,
            float_carve_evidence,
            known_square_band,
            storage,
        )
    }
}
