//! [hwpx-cowork] 2026-11-28 줄 조각 K3a(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 조각 몫
//! — 틀 없는 다른 진입 `reflow_line_segs*`·`try_reflow_line_segs*`.
//! 모듈 자리는 `composer::line_breaking::reflow`(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 몸통의 `super::`(composer)→`super::super::` 로만 적었다. 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// 문단의 line_segs를 텍스트 내용과 **문단 상자**에 맞게 재계산한다.
///
/// 텍스트 편집(삽입/삭제) 후 호출하여 줄 바꿈을 재배치한다.
///
/// 인자는 폭이 아니라 [`ParagraphBox`] 다 — 호출자가 자기 좌표계를 말해야 한다.
/// 폭만 받던 종전 계약은 원점을 잃었고, 그 결과 본문 편집이 `column_start=0`,
/// `segment_width=가용폭` 을 발행해 HWP 의 저장 기록(열 기준 `column_start=여백`)
/// 과도, 렌더 프레임이 깎는 상자와도 어긋났다.
pub(crate) fn reflow_line_segs(
    para: &mut Paragraph,
    paragraph_box: ParagraphBox,
    styles: &ResolvedStyleSet,
    dpi: f64,
) {
    let _ = reflow_line_segs_impl(para, paragraph_box, styles, dpi, None, false, true);
    // [hwpx-cowork] 2026-12-25 새 길 표와 빈칸만 든 문단은 고친 뒤에도 연 때와 같은 채움으로 짓는다. 새 길의 크기가 얹혀 있을 때만 듣는다.
    if let Some(rows) = super::super::inline_box_rows::rows_beside_blanks(para, styles, dpi, None) {
        para.replace_line_segs(rows);
    }
    super::super::equation_line_metrics::publish_regenerated_rows(para, styles);
}

/// 셀 분할로 저장 폭이 stale해진 문단을 다시 조판한다.
///
/// 한컴은 좁아진 셀에서만 본문 뒤의 inline control을 별도 source line으로 저장한다.
/// 이 규칙을 일반 reflow에 적용하면 원본 문서의 이미 권위적인 control host line까지
/// 분리되어 pagination이 달라진다 (#4138/#2424). 호출자는 split 직후 stale-cell
/// 복구 경로로 한정한다.
pub(crate) fn reflow_line_segs_after_cell_split(
    para: &mut Paragraph,
    paragraph_box: ParagraphBox,
    styles: &ResolvedStyleSet,
    dpi: f64,
) {
    let _ = reflow_line_segs_impl(para, paragraph_box, styles, dpi, None, true, true);
    super::super::equation_line_metrics::publish_regenerated_rows(para, styles);
}

/// 저장 LINE_SEG가 유효한 셀 텍스트 편집은 수정된 줄 이전의 경계를 그대로 둔다.
///
/// 한컴은 중간 줄의 짧은 edit에서 문단 전체를 다시 나누지 않는다. prefix 경계를 다시
/// 계산하면 뒤 줄의 가용 폭이 인위적으로 커져 실제 HWP 저장본과 다른 다음 줄 전환을 만들 수
/// 있다. 단, prefix가 유효한 token 경계일 때만 보존하며, 합성 문단·첫 줄 edit·inline control은
/// 기존 full reflow로 안전하게 폴백한다.
pub(crate) fn reflow_line_segs_after_cell_text_edit(
    para: &mut Paragraph,
    paragraph_box: ParagraphBox,
    styles: &ResolvedStyleSet,
    dpi: f64,
    edit_char_offset: usize,
) -> bool {
    let preserved = reflow_line_segs_impl(
        para,
        paragraph_box,
        styles,
        dpi,
        Some(edit_char_offset),
        false,
        true,
    );
    super::super::equation_line_metrics::publish_regenerated_rows(para, styles);
    preserved
}

/// 저장 `LINE_SEG` 사다리가 배치 권위를 갖는 구역의 합성 문단을 재조판한다.
///
/// 익명화·부분 편집으로 저장 줄이 빠졌어도 새 개체 줄의 간격 기준은
/// 호스트 글자모양이다. 저장 좌표와의 혼합은 소비 경로에서 구분하며,
/// 쪽수 핀을 맞추기 위해 글자 크기를 고정 기본값으로 낮추지 않는다.
/// 전면 합성 문서는 `reflow_line_segs` 를 쓴다.
pub(crate) fn reflow_line_segs_in_stored_section(
    para: &mut Paragraph,
    paragraph_box: ParagraphBox,
    styles: &ResolvedStyleSet,
    dpi: f64,
) {
    let _ = reflow_line_segs_impl(para, paragraph_box, styles, dpi, None, false, true);
    super::super::equation_line_metrics::publish_regenerated_rows(para, styles);
}

/// [hwpx-cowork] 2026-12-22 ups093: 줄 간격에 영향(affectLSpacing) 글자처럼 개체가 가진 줄의 비율 간격은 그 차지 높이에 비례한다.
/// 개체만 든 줄·개체가 맨 앞인 줄은 높이만 실리고 간격은 글자 기준으로 남아 있었다. 한/글 2022 줄 기록: docs1095 10607 구역 1
/// 문단 270(120%, 표 8341 + 여백 280) 간격 1724 = 8621 × 0.2(종전 200), issue8733(160%) 표 줄 4209 → 간격 2524(종전 600).
fn apply_affect_line_spacing_rows(
    para: &Paragraph,
    lines: &mut [LineSeg],
    styles: &ResolvedStyleSet,
    ls_type: LineSpacingType,
    ls_value: f64,
    dpi: f64,
) {
    if ls_type != LineSpacingType::Percent {
        return;
    }
    for (control, start) in para.controls.iter().zip(para.control_utf16_positions()) {
        let Some(height) = inline_control_occupied_size_hwp(control, styles, dpi)
            .and_then(|(_, height)| inline_control_spacing_height_hwp(control, height))
        else {
            continue;
        };
        let Some(line) = lines.iter_mut().rev().find(|line| line.text_start <= start) else {
            continue;
        };
        if line.line_height >= height {
            // 간격의 기준은 그 줄의 글자와 개체 가운데 가장 큰 높이 하나다(`line_metrics/items.rs` 의 틀 경로와 같다) — 글자보다
            // 작은 개체나 뒤에 온 작은 개체가 이미 정한 간격을 줄이지 않는다. 비율 간격은 높이에 단조(100% 미만은 음수로 커진다).
            let spacing = super::line_spacing::spacing(ls_type, ls_value, height, dpi);
            line.line_spacing = if ls_value >= 100.0 {
                line.line_spacing.max(spacing)
            } else {
                line.line_spacing.min(spacing)
            };
        }
    }
}

pub(super) fn reflow_line_segs_impl(
    para: &mut Paragraph,
    paragraph_box: ParagraphBox,
    styles: &ResolvedStyleSet,
    dpi: f64,
    preserve_prefix_for_edit: Option<usize>,
    split_stale_cell_reflow: bool,
    object_line_font_basis: bool,
) -> bool {
    match try_reflow_line_segs_impl(
        para,
        paragraph_box,
        styles,
        dpi,
        preserve_prefix_for_edit,
        split_stale_cell_reflow,
        object_line_font_basis,
        &Unbounded,
    ) {
        Ok(result) => result,
        Err(never) => match never {},
    }
}

pub(crate) fn try_reflow_line_segs<S: Storage>(
    para: &mut Paragraph,
    paragraph_box: ParagraphBox,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    try_reflow_line_segs_impl(para, paragraph_box, styles, dpi, None, false, true, storage)?;
    super::super::equation_line_metrics::publish_regenerated_rows(para, styles);
    Ok(())
}

/// [hwpx-cowork] 한/글 문단 모양 '한 줄로 입력'(`lineWrap="SQUEEZE"`): 줄을 나누지 않는다 — 다시 나눈 줄이 여럿이면 첫 줄 하나로 모은다
/// (줄 높이는 가장 큰 줄). 넘친 폭은 그릴 때 자간으로 줄인다(paragraph_layout — 한/글 2022 PDF 실측: 글자 폭은 그대로, 글자 사이만 좁힌다).
/// [hwpx-cowork] 강제 줄 바꿈은 줄 채움에서 처리하므로 여기서 서로 다른 줄을 합치지 않는다.
pub(super) fn squeeze_to_single_line(para: &mut Paragraph, styles: &ResolvedStyleSet) {
    if !squeeze_text_lines(para, styles.para_styles.get(para.para_shape_id as usize))
        || para.line_segs.len() <= 1
        || para.text.contains('\n')
    {
        return;
    }
    let mut first = para.line_segs[0].clone();
    for seg in &para.line_segs[1..] {
        if seg.line_height > first.line_height {
            first.line_height = seg.line_height;
            first.text_height = seg.text_height;
            first.baseline_distance = seg.baseline_distance;
            first.line_spacing = seg.line_spacing;
        }
    }
    para.line_segs = vec![first];
}

pub(super) fn try_reflow_line_segs_impl<S: Storage>(
    para: &mut Paragraph,
    paragraph_box: ParagraphBox,
    styles: &ResolvedStyleSet,
    dpi: f64,
    preserve_prefix_for_edit: Option<usize>,
    split_stale_cell_reflow: bool,
    object_line_font_basis: bool,
    storage: &S,
) -> Result<bool, S::Error> {
    let usable = paragraph_box.is_usable();
    let preserved = try_reflow_line_segs_body(
        para, paragraph_box, styles, dpi, preserve_prefix_for_edit,
        split_stale_cell_reflow, object_line_font_basis, storage,
    )?;
    if usable { squeeze_to_single_line(para, styles); }
    Ok(preserved)
}

pub(super) fn try_reflow_line_segs_body<S: Storage>(
    para: &mut Paragraph,
    paragraph_box: ParagraphBox,
    styles: &ResolvedStyleSet,
    dpi: f64,
    preserve_prefix_for_edit: Option<usize>,
    split_stale_cell_reflow: bool,
    object_line_font_basis: bool,
    storage: &S,
) -> Result<bool, S::Error> {
    // An impossible box publishes nothing, and this must be the first thing
    // that happens — before the memo invalidation below, which is already a
    // mutation.
    //
    // The render path has refused since it had a box to refuse
    // (`recompose_stored_lines_in_frame`); the edit path never did, so a
    // paragraph whose margins exceed its column reached `make_line_seg` with a
    // negative `seg_width_hwp` and published `segment_width < 0` on every row.
    // That is not a rendering artifact: `segment_width` goes to disk through
    // `serializer::body_text`'s `write_i32` and raw into the HWPX
    // `linesegarray`, so the corrupt extent is written to the file. Both paths
    // now ask `ParagraphBox::is_usable()`, which is where the reasoning for
    // refusing rather than flooring lives.
    //
    // `false` is the right return: it is the "prefix was not preserved" value,
    // so the one consumer that reads it (`reflow_cell_paragraph`) takes its
    // conservative branch.
    if !paragraph_box.is_usable() {
        return Ok(false);
    }
    // [#4677] 줄을 다시 계산하면 이전에 붙여 둔 조판 전용 보강 줄은 사라진다 — 표식을
    // 남겨 두면 실제 줄을 저장에서 잘라 내게 된다.
    para.layout_only_fill_lines = 0;
    let orig = para.line_segs.first().cloned();
    // 상자 하나가 발행 기록과 프레임 둘 다의 출처다 — 종전엔 `segment_width` 를
    // 폭에서, 프레임 상자를 또 폭에서 따로 만들어 둘이 어긋날 수 있었다.
    let published_horizontal = paragraph_box.effective();
    let seg_width_hwp = paragraph_box.width_hwp();
    // [#7418·#7436] 판정 폭에서만 목록 마커 폭을 뺀다 — 프레임 채움
    // (`layout_paragraph_in_frame`)과 같은 계약이다. 게시 폭(`seg_width_hwp`)은 마커 자리를 포함한다.
    let para_style = styles.para_styles.get(para.para_shape_id as usize);
    let indent_px = if reflow_indentation_pattern(para_style, &para.line_segs, seg_width_hwp)
        == (false, false)
    {
        0.0
    } else {
        para_style.map_or(0.0, |style| style.indent)
    };
    let (marker_hang_px, indent_px) = list_marker_breaker_box(para, styles, indent_px);
    let available_width_px = (paragraph_box.width_px(dpi) - marker_hang_px).max(1.0);

    if !split_stale_cell_reflow
        && (supports_inline_picture_frame_controls(para)
            || supports_inline_form_frame_controls(para))
    {
        // An edit invalidates the old text/control partition together. Project
        // invisible control slots before filling, rather than measuring text
        // alone and attaching an end-of-paragraph picture during paint. The
        // returned raw UTF-16 rows are consumed by measurement, paint and save.
        let mut input = storage.clone_record(para)?;
        input.line_segs.clear();
        let mut frame = paragraph_box.frame(orig.as_ref().map_or(0, |line| line.vertical_pos));
        if let Some(lines) = try_layout_paragraph_in_frame_impl(
            &input,
            &mut frame,
            styles,
            dpi,
            true,
            0,
            FramePurpose::Body,
            storage,
        )? {
            para.replace_line_segs_with_space_metrics(
                lines,
                frame.try_project_space_metrics_since(0, storage)?,
            );
            return Ok(false);
        }
    }

    // ParaPr의 줄간격 설정 (합성 LineSeg에서 line_spacing 계산에 사용)
    let para_style = styles.para_styles.get(para.para_shape_id as usize);
    let ls_type = para_style
        .map(|s| s.line_spacing_type)
        .unwrap_or(LineSpacingType::Percent);
    let ls_value = para_style.map(|s| s.line_spacing).unwrap_or(160.0);

    // 줄별 max_font_size에 따라 line_height/text_height/baseline_distance를 계산
    // 한컴은 줄마다 최대 폰트 크기에 맞게 다른 치수를 사용
    let make_line_seg = |utf16_start: u32, max_font_size: f64| -> LineSeg {
        let max_font_size =
            list_marker_metrics::include_marker(para, styles, utf16_start == 0, max_font_size);
        let fs = if max_font_size > 0.0 {
            max_font_size
        } else {
            12.0
        };
        let line_height_hwp = font_size_to_line_height(fs, dpi);
        let text_height_hwp = line_height_hwp;
        let baseline_distance_hwp = baseline_distance_hwp(line_height_hwp);
        // [hwpx-cowork]·. 스칼라 재조판도 1150HU·199%의 간격 1136HU를 발행한다(R5C: 모든 문단 같은 한 식).
        let line_spacing_hwp = super::line_spacing::spacing(ls_type, ls_value, line_height_hwp, dpi); // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
        // [Task #1811] 원본 linesegarray 부재(orig=None) 시 합성 seg 에 구현속성
        // 태그를 부여 — vpos 보정 등에서 실제 저장 증거와 구분한다 (컨버터의
        // 합성 lineseg flags=0x8000_0000 관례와 정합).
        let orig_tag = orig
            .as_ref()
            // [hwpx-cowork] 2026-12-27 새로 지은 줄은 파일의 줄이 아니다.
            .map(|ls| ls.tag & !LineSeg::TAG_FILE_LINE)
            .unwrap_or(LineSeg::TAG_SINGLE_SEGMENT_LINE | LineSeg::TAG_IMPLEMENTATION_PROPERTY);
        LineSeg {
            text_start: utf16_start,
            line_height: line_height_hwp,
            text_height: text_height_hwp,
            baseline_distance: baseline_distance_hwp,
            line_spacing: line_spacing_hwp,
            column_start: published_horizontal.start,
            segment_width: seg_width_hwp,
            tag: if orig_tag != 0 {
                orig_tag
            } else {
                LineSeg::TAG_SINGLE_SEGMENT_LINE
            },
            ..Default::default()
        }
    };

    if para.text.is_empty() {
        // [#4677] 각 인라인 개체의 **UTF-16 오프셋**을 함께 들고 다닌다. lineseg 의
        // `text_start` 는 PARA_TEXT 안의 코드유닛 위치이고 확장 제어문자 하나가 8 유닛을
        // 차지하므로, 컨트롤 인덱스를 그대로 쓰면 둘째 줄이 첫 제어문자 블록 한가운데(=1)를
        // 가리킨다. 한글 2022 는 그런 문서를 열 때 본문을 통째로 버리고 빈 1쪽으로 연다
        // (10k 전수 스윕의 x2h 본문 소실군 — 저장본은 rhwp 재파싱만 통과하는 함정).
        let inline_sizes = storage.collect(
            para.controls
                .iter()
                .scan(0u32, |utf16_pos, ctrl| {
                    let start = *utf16_pos;
                    if ctrl.occupies_ctrl_char_slot() {
                        *utf16_pos += CTRL_CHAR_CODE_UNITS;
                    }
                    Some((start, ctrl))
                })
                .filter_map(|(start, ctrl)| {
                    inline_control_occupied_size_hwp(ctrl, styles, dpi)
                        .map(|occupied| (start, Some(occupied)))
                        // [hwpx-cowork] 2026-11-30 mwoip 첫 갈림: 폭 0 줄 항목 부호도 필드 시작처럼 폭 없는 줄 내용이다
                        // (`control_is_zero_width_line_item`, 한/글 2022 값 tallline·tallline2).
                        // [hwpx-cowork] 2026-12-19 머리말·꼬리말 정의 부호도 같다(`control_is_row_marker` — 한/글 2022 실측 e2tacctl-wide).
                        .or_else(|| {
                            (matches!(ctrl, Control::Field(_))
                                || crate::renderer::composer::line_breaking::control_is_row_marker(ctrl))
                            .then_some((start, None))
                        })
                }),
        )?;
        if inline_sizes.iter().any(|(_, occupied)| occupied.is_some()) {
            let max_line_width = seg_width_hwp.max(1);
            let mut line_specs: Vec<(u32, i32, i32)> = Vec::new();
            let mut line_start = 0u32;
            let mut line_width = 0i32;
            let mut line_height = 0i32;
            // [#8507] 필드 시작(누름틀 등)은 폭이 없어도 줄의 내용이다. 한/글 2020 은 그 뒤
            // 글자처럼 취급 개체가 남은 폭에 들지 않으면 개체를 다음 줄로 넘기고 필드 줄을
            // 글자 높이의 빈 줄로 남긴다(합성 field_over19: 표 바깥 폭이 줄보다 19HU 넓으면
            // 표가 160%·10pt 빈 줄 1600HU 만큼 아래). 줄 맨 앞 개체는 넘쳐도 그 줄에 둔다.
            let mut line_has_field = false;

            for (utf16_start, occupied) in inline_sizes.iter().copied() {
                let Some((ctrl_width, ctrl_height)) = occupied else {
                    line_has_field = true;
                    continue;
                };
                if (line_width > 0 || line_has_field) && line_width + ctrl_width > max_line_width {
                    storage.push(&mut line_specs, (line_start, line_width, line_height))?;
                    line_start = utf16_start;
                    line_width = 0;
                    line_height = 0;
                    line_has_field = false;
                }
                line_width += ctrl_width;
                line_height = line_height.max(ctrl_height);
            }
            storage.push(&mut line_specs, (line_start, line_width, line_height))?;

            let orig_line_segs = storage.collect(para.line_segs.iter().cloned())?;
            let mut new_line_segs = storage.vec(line_specs.len())?;
            // 개체만 있는 줄도 줄간격 기준은 **그 문단의 글자모양 크기**다. 한컴은 개체 높이를
            // line_height 에만 반영하고 spacing 은 글자 높이로 계산한다(정답지 개체 줄 18/18:
            // 165%·14pt 문단의 표 줄 spacing 912 = 1400×0.65, 160%·10pt 문단의 그림 줄 600 = 1000×0.6).
            // 0.0 을 넘기면 내부 기본 12px(900 HU)로 떨어져 585 가 되고, 쪽마다 327 HU 씩 덜 쌓인다.
            //
            // 음수 Percent 간격은 글자 크기에 대한 줄 전진 감소량이다.
            // 저장 줄 사이의 보충 줄에서도 실제 글자 크기로 환산해야 한다.
            // 양수 간격의 저장-사다리 호환 경로는 이번 압축 간격 보정과 분리한다.
            let negative_percent_spacing =
                matches!(ls_type, LineSpacingType::Percent) && ls_value < 100.0;
            let paragraph_font_px = if object_line_font_basis || negative_percent_spacing {
                paragraph_font_size_px(para, styles).unwrap_or(12.0)
            } else {
                0.0
            };
            // [hwpx-cowork] 2026-12-01 T-tacsq-line: 줄 집계는 줄마다 **그 줄의 항목**(개체·폭 0 부호, 마지막 줄은 문단 끝 표지)이
            // 가진 글자 모양만 본다 — 문단 단위 최댓값(`paragraph_font_size_px`)은 다른 줄의 큰 글자 모양으로 간격을 키운다. 한/글 2022 줄
            // 기록 mwu2xx1g9127bb 구역 3 문단 125([글자처럼 표 run 11pt][글자처럼 표 + 문단 끝 run 14pt], 180%): 줄 0 간격 880 = 1100 × 80%,
            // 줄 1 간격 1120 = 1400 × 80%(종전 엔진 둘 다 1120 — 둘째 표 줄이 240 아래).
            let line_starts: Vec<u32> = line_specs.iter().map(|spec| spec.0).collect();
            // [hwpx-cowork] 2026-12-18 줄 항목 부호(`control_is_line_marker_item`)는 줄 나눔에 끼지 않아도(문단 앞머리 구역·단 정의) 그
            // 줄의 높이·간격 기준에 든다 — 한/글 2022 `probe_objects_lineitems` li-col-pic: [단 정의 15pt][그림 1pt] → 간격 1200(종전 80).
            let marker_positions = storage.collect(
                para.controls
                    .iter()
                    .scan(0u32, |utf16_pos, ctrl| {
                        let start = *utf16_pos;
                        if ctrl.occupies_ctrl_char_slot() {
                            *utf16_pos += CTRL_CHAR_CODE_UNITS;
                        }
                        Some((start, ctrl))
                    })
                    .filter(|(_, ctrl)| crate::renderer::composer::control_is_line_marker_item(ctrl))
                    .map(|(start, _)| start),
            )?;
            let line_items_font_px = |line_idx: usize, start_pos: u32| -> Option<f64> {
                let end_pos = line_starts.get(line_idx + 1).copied().unwrap_or(u32::MAX);
                let last_line = line_idx + 1 == line_starts.len();
                inline_sizes
                    .iter()
                    .map(|(pos, _)| *pos)
                    .chain(marker_positions.iter().copied())
                    .filter(|pos| *pos >= start_pos && *pos < end_pos)
                    .chain(last_line.then(|| para.char_count.saturating_sub(1)).into_iter())
                    .filter_map(|pos| item_font_size_px(para, styles, pos))
                    .fold(None, |acc: Option<f64>, fs| Some(acc.map_or(fs, |a| a.max(fs))))
            };
            for (line_idx, (start_pos, _line_width, height_hwp)) in
                line_specs.into_iter().enumerate()
            {
                let line_font_px = if paragraph_font_px > 0.0 {
                    line_items_font_px(line_idx, start_pos).unwrap_or(paragraph_font_px)
                } else {
                    paragraph_font_px
                };
                let mut seg = make_line_seg(start_pos, line_font_px);
                // [hwpx-cowork] 2026-11-26 R5C: 개체만 든 줄의 글자 항목 값(간격 기준)도 틀 경로와 같은 함수 — 글꼴 메트릭
                // 문단이면 그 자리(문단 끝 표지) 글꼴 메트릭(item_metrics). 한/글 기준값 compatlimitw cell-*: MS_WORD 표 줄 간격 1760
                // = 180% × 2203(종전 880 = 글자 크기 1100 기준).
                if paragraph_font_px > 0.0 {
                    if let Some(word) =
                        word_line_metrics::for_row(para, styles, &[], 0..0, true, dpi)
                    {
                        word.apply_to(&mut seg, ls_type, ls_value, dpi);
                    }
                }
                if let Some(template) = orig_line_segs
                    .get(line_idx)
                    .or_else(|| orig_line_segs.first())
                {
                    seg.line_spacing = template.line_spacing;
                    seg.segment_width = if template.segment_width > 0 {
                        template.segment_width
                    } else {
                        seg_width_hwp
                    };
                    seg.tag = if template.tag != 0 {
                        template.tag
                    } else {
                        seg.tag
                    };
                }
                let (text_bl, text_lh) = (seg.baseline_distance, seg.line_height);
                let equation_baseline = inline_equation_baseline_hwp(para, None, 0);
                if equation_baseline.is_none() && word_line_metrics::bottom_object_baseline(para, styles) {
                    // [hwpx-cowork] 2026-11-26 R5C: 개체 호환 adjustBaselineOfObjectToBottom — 기준점 = 차지 높이, 글자 항목 없는 줄은
                    // 디센트 없음(글자처럼 개체 기준점, `object_row_metrics`). compatlimitw cell-*: 줄 4245·기준선 4245(종전 3608).
                    let (height, baseline) = word_line_metrics::object_row_metrics(
                        seg.line_height,
                        seg.baseline_distance,
                        false,
                        height_hwp,
                        true,
                    );
                    seg.line_height = height;
                    seg.text_height = height;
                    seg.baseline_distance = baseline;
                } else {
                    apply_inline_control_line_height(&mut seg, height_hwp);
                }
                // [hwpx-cowork] 2026-11-04 수식 기준선 = max(둘레, 위 여백 + sz.height × baseLine%).
                if let Some(eq_baseline) = equation_baseline {
                    seg.baseline_distance = combined_equation_row_baseline(
                        text_bl,
                        text_lh,
                        non_equation_inline_height_hwp(para),
                        eq_baseline,
                    );
                }
                storage.push(&mut new_line_segs, seg)?;
            }

            if split_stale_cell_reflow {
                apply_reflowed_equation_row_metrics(
                    para,
                    &mut new_line_segs,
                    styles,
                    ls_type,
                    ls_value,
                    dpi,
                );
            }
            apply_affect_line_spacing_rows(para, &mut new_line_segs, styles, ls_type, ls_value, dpi);
            let mut vpos = orig.as_ref().map(|ls| ls.vertical_pos).unwrap_or(0);
            for seg in &mut new_line_segs {
                seg.vertical_pos = vpos;
                vpos += seg.line_height.saturating_add(seg.line_spacing);
            }
            para.replace_line_segs(new_line_segs);
        } else {
            // 빈 문단도 활성 글자 모양의 크기로 줄을 만든다. 앞 문단 LINE_SEG의
            // 치수를 복사하면 TAC 그림 높이까지 상속되므로 vpos 원점만 보존한다.
            let font_size = paragraph_font_size_px(para, styles).unwrap_or(12.0);
            let mut seg = make_line_seg(0, font_size);
            if let Some(word) = word_line_metrics::for_row(para, styles, &[], 0..0, true, dpi) {
                word.apply_to(&mut seg, ls_type, ls_value, dpi);
            }
            if let Some(template) = orig.as_ref() {
                seg.vertical_pos = template.vertical_pos;
                // 폭0인 빈 floating table 호스트는 개체 앵커다. 본문 글줄의
                // 가용 폭으로 바꾸면 저장 후 바깥 여백의 소유가 사라진다.
                // TAC와 글자가 있는 호스트는 위의 실제 글줄 경로를 따른다.
                if template.segment_width == 0
                    && matches!(para.controls.as_slice(), [Control::Table(table)]
                        if !table.common.treat_as_char)
                {
                    seg.segment_width = 0;
                }
            }
            let (text_bl, text_lh) = (seg.baseline_distance, seg.line_height);
            if let Some(height_hwp) = inline_control_line_height_hwp(para) {
                if inline_equation_baseline_hwp(para, None, 0).is_none()
                    && word_line_metrics::bottom_object_baseline(para, styles)
                {
                    // [hwpx-cowork] 2026-11-26 R5C: 개체 줄 높이·기준선 한 식(`object_row_metrics`, 줄 집계).
                    let (height, baseline) = word_line_metrics::object_row_metrics(
                        seg.line_height,
                        seg.baseline_distance,
                        false,
                        height_hwp,
                        true,
                    );
                    seg.line_height = height;
                    seg.text_height = height;
                    seg.baseline_distance = baseline;
                } else {
                    apply_inline_control_line_height(&mut seg, height_hwp);
                }
            }
            // 덧말만 든 문단도 글자 있는 줄처럼 덧말 높이·기준선·간격을 쓴다(한컴 12.30 저장 줄).
            if let Some((height_hwp, baseline)) =
                inline_control_flow::empty_text_ruby_row(para, styles)
            {
                if height_hwp > seg.line_height {
                    apply_inline_control_line_height(&mut seg, height_hwp);
                    seg.baseline_distance = baseline;
                    seg.line_spacing = super::line_spacing::spacing(ls_type, ls_value, height_hwp, dpi); // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
                }
            }
            // [hwpx-cowork] 2026-11-04 수식 기준선 = max(둘레, 위 여백 + sz.height × baseLine%).
            if let Some(eq_baseline) = inline_equation_baseline_hwp(para, None, 0) {
                seg.baseline_distance = combined_equation_row_baseline(
                    text_bl,
                    text_lh,
                    non_equation_inline_height_hwp(para),
                    eq_baseline,
                );
            }
            mark_indented_lines(
                std::slice::from_mut(&mut seg),
                0,
                para_style,
                &para.line_segs,
                seg_width_hwp,
            );
            para.replace_line_segs(storage.collect([seg])?);
        }
        return Ok(false);
    }

    // The frame owns physical-row recurrence only for an ordinary scalar
    // reflow. Stored-prefix edits, split-cell recovery, empty paragraphs, and
    // inline controls retain their established specialized paths below.
    let frame_eligible = !split_stale_cell_reflow
        && preserve_prefix_for_edit.is_none()
        && !para.text.is_empty()
        && para.controls.is_empty();
    if frame_eligible {
        // 편집 프레임과 렌더 프레임이 이제 같은 상자에서 나온다 — 종전엔 이쪽만
        // `0..seg_width_hwp`(문단 기준, 미스냅)라 열 기준 렌더 프레임과 어긋났다.
        let mut frame =
            paragraph_box.frame(orig.as_ref().map(|line| line.vertical_pos).unwrap_or(0));
        if let Some(projected) = try_layout_paragraph_in_frame_impl(
            para,
            &mut frame,
            styles,
            dpi,
            true,
            0,
            FramePurpose::Body,
            storage,
        )? {
            para.replace_line_segs_with_space_metrics(
                projected,
                frame.try_project_space_metrics_since(0, storage)?,
            );
            return Ok(false);
        }
    }

    let mut text_chars = storage.collect(para.text.chars())?;
    // 필드는 공백을 건너뛰는 줄 경계가 아닌 원자 토큰이다. 토큰화 전용
    // 필드 마커로 투영하며 원문과 모델 축은 바꾸지 않는다.
    for (position, _) in &para.layout_field_values {
        if let Some(character) = text_chars.get_mut(*position) {
            *character = '\u{0015}';
        }
    }

    let text_len = text_chars.len();
    // [hwpx-cowork] X1: use the same table slots as frame fill when the
    // paragraph owns inline table geometry during Word editing.
    let mut inline_controls = if styles.flow_options.bottom_object_baseline
        && supports_tac_table_band_frame_controls(para)
    {
        flow_inline_controls_with_tac_tables_with_storage(para, styles, dpi, storage)?
    } else {
        flow_inline_controls_with_storage(para, styles, storage)?
    };
    // [hwpx-cowork] 2026-12-01 줄·틀: 각주·미주 표지 폭도 줄 채우기에(그리기와 같은 셈 — `push_note_marker_controls`).
    push_note_marker_controls(para, styles, dpi, &mut inline_controls, storage)?;
    // [hwpx-cowork] 2026-12-01 줄 시작 2: 결과 글이 빈 상호 참조의 표시 글 폭도(`push_crossref_display_controls`).
    push_crossref_display_controls(para, styles, dpi, &mut inline_controls, storage)?;
    let inline_controls = inline_controls;

    // 문단 스타일에서 들여쓰기 및 줄 나눔 설정 조회 (들여쓰기는 목록 마커를 얹은 값)
    let para_style = styles.para_styles.get(para.para_shape_id as usize);
    let english_break_unit = para_style.map(|s| s.english_break_unit).unwrap_or(0);
    let korean_break_unit = para_style.map(|s| s.korean_break_unit).unwrap_or(0);
    let condense_min_space = para_style.map(|s| s.condense_min_space).unwrap_or(0);

    // 토큰화 → 줄 채움 → LineSeg 생성
    let reflow_space_metric = if split_stale_cell_reflow {
        SpaceMetric::HancomRegenerated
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
        // 종전 동작 보존: 이 인자가 곧 공백 규칙이었다.
        reflow_space_metric,
        &inline_controls,
        para.control_mask & (1 << 0x18) != 0,
        &para.literal_figure_spaces,
        storage,
    )?;
    apply_resolved_field_tokens_with_storage(para, styles, &inline_controls, &mut tokens, storage)?;
    apply_auto_number_tokens_with_storage(para, styles, &inline_controls, &mut tokens, storage)?;
    apply_auto_left_tab_targets(&mut tokens, para_style);
    let prepared_kerning = prepare_paragraph_kerning(
        para,
        &text_chars,
        styles,
        reflow_space_metric,
        &inline_controls,
    )
    .and_then(|prepared| {
        apply_paragraph_kerning_to_tokens(&mut tokens, &prepared.measurement).map(|_| prepared)
    });
    // 저장 LINE_SEG 기반 incremental edit는 앞선 줄을 유지한다. LINE_SEG start가 현재
    // char_offsets와 token 경계 모두에 정확히 대응할 때만 suffix reflow를 허용한다.
    // 그렇지 않으면 (HWPX 합성 boundary, inline control, token 내부 boundary 등) full
    // reflow가 보수적인 경로다.
    let original_line_segs = storage.collect(para.line_segs.iter().cloned())?;
    let token_start_idx = |token: &BreakToken| match token {
        BreakToken::Text { start_idx, .. } => *start_idx,
        BreakToken::DiscretionaryHyphen { idx, .. }
        | BreakToken::Space { idx, .. }
        | BreakToken::Tab { idx, .. }
        | BreakToken::LineBreak { idx } => *idx,
    };
    let mut preserved_prefix = Vec::new();
    let mut reflow_start_idx = 0usize;
    let mut reflow_is_first_line = true;
    let mut token_start = 0usize;
    // `DocumentCore::new_empty()`의 기본 source_format도 Hwp이므로 형식만으로는
    // 합성 test/new-document LineSeg를 native 저장 경계로 오인할 수 없다. 실제 HWP
    // LINE_SEG가 가진 line-height와, 0에서 시작해 엄격히 증가하는 start가 모두
    // 있어야 prefix를 권위 경계로 채택한다. 범위 삭제는 삭제된 여러 줄을 같은
    // start로 접을 수 있으므로 duplicate/역행 경계는 full reflow가 안전하다.
    let has_valid_orig = original_line_segs
        .iter()
        .all(|seg| !seg.is_built());
    let authoritative_line_seg_prefix = has_valid_orig
        && original_line_segs
            .first()
            .is_some_and(|seg| seg.text_start == 0)
        && original_line_segs
            .windows(2)
            .all(|pair| pair[0].text_start < pair[1].text_start);
    if para.controls.is_empty() && authoritative_line_seg_prefix {
        if let Some(edit_char_offset) = preserve_prefix_for_edit {
            // Delete-at-end는 삭제 뒤 `char_offsets`에 caret 위치가 없지만, 텍스트
            // UTF-16 끝은 정확한 token boundary다. 삭제된 마지막 글자가 있던 줄의
            // 앞줄부터 다시 채워야 5→4 shrink도 표현할 수 있다.
            let edit_is_document_end = edit_char_offset == text_len;
            let edit_utf16 = para
                .char_offsets
                .get(edit_char_offset)
                .copied()
                .or_else(|| edit_is_document_end.then(|| para.text.encode_utf16().count() as u32));
            let affected_line = edit_utf16.and_then(|offset| {
                let line = original_line_segs
                    .iter()
                    .rposition(|seg| seg.text_start <= offset)?;
                if edit_is_document_end && original_line_segs[line].text_start < offset {
                    // 삭제 대상이 들어 있던 마지막 줄도 다시 채워야 직전 줄에
                    // 합쳐질 수 있다. line=0이면 prefix 없이 full reflow한다.
                    line.checked_sub(1)
                } else {
                    Some(line)
                }
            });
            if let Some(affected_line) = affected_line.filter(|line| *line > 0) {
                let reflow_utf16 = original_line_segs[affected_line].text_start;
                let reflow_char_idx = para
                    .char_offsets
                    .iter()
                    .position(|offset| *offset == reflow_utf16);
                let suffix_token_start = reflow_char_idx.and_then(|char_idx| {
                    tokens
                        .iter()
                        .position(|token| token_start_idx(token) == char_idx)
                        .map(|token_idx| (char_idx, token_idx))
                });
                if let Some((char_idx, token_idx)) = suffix_token_start {
                    preserved_prefix =
                        storage.collect(original_line_segs[..affected_line].iter().cloned())?;
                    reflow_start_idx = char_idx;
                    reflow_is_first_line = false;
                    token_start = token_idx;
                }
            }
        }
    }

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
    // [hwpx-cowork] 편집·셀 재조판의 별도 채움에서도 명시한 줄 안의 자동 개행만 금지.
    let wrap_width = if squeeze_text_lines(para, para_style) && para.text.contains('\n') {
        super::line_build::NO_SOFT_WRAP_PX
    } else {
        available_width_px
    };
    let mut line_breaks = try_fill_lines(
        &tokens[token_start..],
        &text_chars,
        wrap_width,
        indent_px,
        TabFill::for_paragraph(para_style, indent_px, available_width_px)
            .with_word_compat_target(styles),
        korean_break_unit,
        condense_min_space,
        &try_resolved_paragraph_letter_spacing(
            para,
            &text_chars,
            styles,
            reflow_space_metric,
            storage,
        )?,
        reflow_start_idx,
        reflow_is_first_line,
        // A split supplies the new cell's physical box, just like Frame fill.
        // The legacy scalar estimate tolerance must not admit a token beyond
        // that box and change the persisted logical row partition.
        // [hwpx-cowork] 2026-11-30 mwoip: 폭은 한/글 4HU 격자 셈(localFontHancomGrid)이므로 추정 여유를 두지 않는다 — 조각 채움은
        // '글자 폭 + 덧폭 + 쌓인 x ≤ 쓸 폭'(여유 없음)이고, 틀 길(`line_build.rs`)은 이미 여유를 끈다. 한/글 2022 재저장 줄
        // probe_objects_fontwidth(KoPubWorld 돋움·바탕 Light·바탕 × 장평 × 자간, 줄 폭 4628 칸): 여유 15HU 가 넘친 끝 글자를 받아
        // 7사례 한 줄 덜 감김, 사용자 문서 mwoa36 s1/269 r0c1·mwoi74 s1/352 r6c3 과 같은 꼴.
        false,
        kerning_break_session.as_mut(),
        storage,
    )?;
    let kerning_failed = kerning_break_session
        .as_ref()
        .and_then(|session| session.failed_reason())
        .is_some();
    drop(kerning_break_session);
    drop(kerning_transaction);
    if kerning_failed {
        line_breaks = try_fill_lines(
            &tokens[token_start..],
            &text_chars,
            wrap_width,
            indent_px,
            TabFill::for_paragraph(para_style, indent_px, available_width_px)
                .with_word_compat_target(styles),
            korean_break_unit,
            condense_min_space,
            &try_resolved_paragraph_letter_spacing(
                para,
                &text_chars,
                styles,
                reflow_space_metric,
                storage,
            )?,
            reflow_start_idx,
            reflow_is_first_line,
            false, // [hwpx-cowork] 2026-11-30 위와 같은 까닭(여유 없음)
            None,
            storage,
        )?;
    }
    // TAC 표의 호스트를 편집하면 이전 줄 경계는 더 이상 권위가 없다.
    // 표 앞의 실제 텍스트와 표가 남은 폭에 함께 들어가는지 판정하고, 실패하면
    // 표 앵커에서 물리 줄을 발행한다. 배치도 그 줄을 소유 줄로 사용한다 .
    // 기존 셀 분할 경로와 달리 저장본에서 들여쓰지 않은 본문 표 호스트는 새로
    // 발행할 bit20 기록과 같은 폭을 사용한다 (#6190 편집 후 한컴 PDF).
    let edited_tac_table = supports_tac_table_band_frame_controls(para);
    let table_indent_px = if edited_tac_table
        && reflow_indentation_pattern(para_style, &original_line_segs, seg_width_hwp)
            == (false, false)
    {
        0.0
    } else {
        indent_px
    };
    // 실제 측정한 표 본체와 바깥 여백을 줄 폭과 줄 높이에서 함께 사용한다.
    // 개체 줄은 개체 자신의 원시 위치에서 시작한다. 뒤 글자 위치(`char_offsets`)로
    // 시작하면 저장 줄 경계가 개체 뒤에 놓여 개체가 앞 줄 끝에 남는다.
    let terminal_inline_control = para
        .controls
        .iter()
        .zip(para.try_control_text_positions(storage)?)
        .any(|(control, position)| position == text_len && control.is_treat_as_char_object());
    let occupied_controls: Vec<_> = if split_stale_cell_reflow
        || edited_tac_table
        || terminal_inline_control
        || inline_controls.is_empty()
    {
        para.controls
            .iter()
            .zip(para.control_text_positions())
            .zip(para.control_utf16_positions())
            .filter_map(|((control, position), utf16_start)| {
                let (width, height) = inline_control_occupied_size_hwp(control, styles, dpi)?;
                Some((position, utf16_start, width, height))
            })
            .collect()
    } else {
        Vec::new()
    };
    // 마지막 글자 뒤의 글자처럼 취급 개체는 뒤 글자가 없어 채움 토큰에 폭이 실리지 않는다
    // (`flow_inline_controls`). 채움이 그 앞에서 줄을 나눌 수 없으므로 표와 같은 개체 줄
    // 판정을 받는다. 판정이 없으면 넓은 그림이 앞 글자와 한 줄에 남아 오른쪽 여백을 넘는다.
    let forced_inline_line =
        (split_stale_cell_reflow || edited_tac_table || terminal_inline_control)
            .then(|| {
                inline_control_requires_own_line(
                    para,
                    &occupied_controls,
                    &text_chars,
                    &line_breaks,
                    available_width_px,
                    table_indent_px,
                    reflow_is_first_line,
                    styles,
                    reflow_space_metric,
                )
            })
            .flatten();
    let floating_anchors = floating_anchor_char_font_sizes_with_storage(para, styles, storage)?;
    let marker_items = marker_item_char_font_sizes_with_storage(para, styles, storage)?;
    // [hwpx-cowork] 2026-12-19 글자처럼 표·그림·수식 run 의 글자 모양 — 그 개체가 든 줄의 간격 기준에만(`tac_object_run_font_sizes_with_storage`,
    // 한/글 2022 실측 e2objrun). 높이는 그대로 둔다.
    let object_runs_utf16 = tac_object_run_font_sizes_with_storage(para, styles, storage)?;
    let object_runs: Vec<(usize, f64)> = object_runs_utf16
        .iter()
        .map(|(text_pos, _, fs)| (*text_pos, *fs))
        .collect();
    // [hwpx-cowork] 2026-12-26 줄 바꿈으로 나뉜, 글 없이 개체만 든 문단의 글자처럼 표마다 (글 자리, 차지하는 높이).
    let object_only_tables: Vec<(usize, i32)> = if text_chars.contains(&'\n') && !row_has_visible_text(&text_chars) {
        para.controls
            .iter()
            .zip(para.control_text_positions())
            .filter(|(control, _)| matches!(control, Control::Table(table) if table.common.treat_as_char))
            .filter_map(|(control, position)| Some((position, inline_control_occupied_size_hwp(control, styles, dpi)?.1)))
            .collect()
    } else {
        Vec::new()
    };
    let preserved_prefix_len = preserved_prefix.len();
    let mut new_line_segs: Vec<LineSeg> = preserved_prefix;
    for (line_idx, lb) in line_breaks.iter().enumerate() {
        storage.reserve(&mut new_line_segs, 3)?;
        let utf16_start = if new_line_segs.is_empty() {
            0 // 첫 번째 줄의 text_start는 항상 0 (문단 시작)
        } else {
            match forced_inline_line {
                Some((position, control_start, ..)) if position == lb.start_idx => control_start,
                _ => line_start_utf16_offset(para, lb.start_idx, &inline_controls),
            }
        };
        let fs = if lb.max_font_size > 0.0 {
            lb.max_font_size
        } else if let Some(fs) = line_break_char_font_size_px(para, styles, lb) {
            fs
        } else {
            paragraph_font_size_px(para, styles).unwrap_or(12.0)
        };
        // 줄 안에 놓인 비-글자취급 개체의 기준 문자도 그 줄의 글자다.
        let fs = fs.max(floating_anchor_font_size_px(
            &floating_anchors,
            lb.start_idx..lb.end_idx,
            lb.end_idx == text_len,
            text_len,
        ));
        // [hwpx-cowork] 2026-11-30 Z-ctrlrun-height: 폭 0 부호 항목의 글자 모양도 그 줄 높이.
        let fs = fs.max(floating_anchor_font_size_px(
            &marker_items,
            lb.start_idx..lb.end_idx,
            lb.end_idx == text_len,
            text_len,
        ));
        // A control assigned its own row after this text prefix owns that
        // row's height only. A terminal anchor can also equal text_len; the
        // general last-line ownership rule must not reserve it in both rows.
        let control_after_text = forced_inline_line.is_some_and(|(position, ..)| {
            position > lb.start_idx
                && (position < lb.end_idx
                    || (position == lb.end_idx && line_idx + 1 == line_breaks.len()))
        });
        // [hwpx-cowork] 2026-12-19 마지막 글 뒤의 개체가 제 줄로 넘어가면 문단 끝 표지는 그 개체 줄의 항목이다 — 글 줄 높이·간격에 넣지
        // 않는다. 한/글 2022 실측 e2objrun([글 10pt][넓은 표 run 15pt][문단 끝 17pt]): 글 줄 1000·800, 표 줄 3000·1360(종전 엔진 글 줄
        // 1700·1360), 말뭉치 18-2 2단계 p1133([글 9pt][넓은 표 run 15pt + 문단 끝]): 글 줄 900·92, 표 줄 56670·152(엔진 1500·152).
        let end_on_control_line = control_after_text
            && line_idx + 1 == line_breaks.len()
            && forced_inline_line.is_some_and(|(position, ..)| position == lb.end_idx);
        let fs = if line_idx + 1 == line_breaks.len() && !end_on_control_line {
            fs.max(paragraph_end_font_size_px(para, styles))
        } else {
            fs
        };
        let mut text_seg = make_line_seg(utf16_start, fs);
        let word = word_line_metrics::for_row(
            para, styles, &text_chars, lb.start_idx..lb.end_idx,
            line_idx + 1 == line_breaks.len(), dpi,
        );
        if let Some(word) = word.as_ref() {
            word.apply_to(&mut text_seg, ls_type, ls_value, dpi);
        } else {
            // [hwpx-cowork] 2026-12-19 이 줄의 글자처럼 개체 run 글자 모양은 간격 기준에만(높이 그대로). 제 줄로 넘어간 개체는 빼고
            // (그 줄은 아래 `control_seg`), 문단 끝 개체는 마지막 줄에.
            let forced_position = forced_inline_line
                .filter(|_| control_after_text)
                .map(|(position, ..)| position);
            let object_fs = object_runs
                .iter()
                .filter(|(pos, _)| Some(*pos) != forced_position)
                .filter(|(pos, _)| {
                    (lb.start_idx..lb.end_idx).contains(pos)
                        || (line_idx + 1 == line_breaks.len() && *pos == text_len)
                })
                .map(|(_, fs)| *fs)
                .fold(0.0, f64::max);
            if object_fs > fs {
                text_seg.line_spacing = line_spacing_for_font_px(ls_type, ls_value, object_fs, dpi);
            }
        }
        // [hwpx-cowork] 자리차지 개체 앵커 + 줄 바꿈만 있는 줄: 한/글은 높이(vertsize)를 문단 글자 크기(900)로, 전진은 그 줄
        // 글자(textheight 100 + 줄간격 12 = 112)로 쓴다. 쪽 끝 판정은 vertsize 다 — 표는 들어가도 이 줄이 900 을 못 담으면
        // 앵커 줄과 글이 함께 다음 쪽으로 간다(조판 시험 whole X=160·300: 앵커 줄 다음 쪽 vertpos 0). 높이를 900 으로 두고
        // 줄간격을 그만큼 음수로 줄여 전진 112 를 지킨다.
        if lb.max_font_size <= 0.0
            && lb.has_line_break
            && line_idx + 1 < line_breaks.len()
            && floating_anchors
                .iter()
                .any(|(pos, _)| (lb.start_idx..lb.end_idx).contains(pos))
        {
            if let Some(para_fs) = paragraph_font_size_px(para, styles) {
                let fit_height = font_size_to_line_height(para_fs, dpi);
                if fit_height > text_seg.line_height {
                    let advance = text_seg.line_height + text_seg.line_spacing;
                    text_seg.line_height = fit_height;
                    text_seg.line_spacing = advance - fit_height;
                }
            }
        }
        let text_only_baseline = text_seg.baseline_distance;
        let text_only_height = text_seg.line_height;
        if forced_inline_line.is_some_and(|(position, ..)| position == lb.start_idx) {
            let (position, _, height_hwp, suffix_row) = forced_inline_line.expect("checked inline control");
            // [hwpx-cowork] 2026-12-19 문단 맨 앞 개체 뒤 글이 다음 줄로 가면(`leading_control_suffix_row`) 이 줄의 항목은 개체뿐이다 —
            // 글자·문단 끝 표지는 다음 줄(아래 `suffix_row` 줄)의 몫이고, 간격 기준은 개체 run 글자 모양(말뭉치 24-1 s4/p107).
            if position == 0 && lb.start_idx == 0 && suffix_row && word.is_none() {
                let control_utf16 = forced_inline_line.map(|(_, utf16, ..)| utf16);
                let object_fs = object_runs_utf16
                    .iter()
                    .filter(|(_, utf16, _)| Some(*utf16) == control_utf16)
                    .map(|(_, _, fs)| *fs)
                    .fold(0.0, f64::max);
                if object_fs > 0.0 {
                    text_seg = make_line_seg(utf16_start, object_fs);
                }
            }
            apply_inline_control_line_height(&mut text_seg, height_hwp);
        }
        // [hwpx-cowork] 2026-12-19 문단 맨 앞 개체가 제 줄을 가지면(`leading_control_suffix_row`) 이 줄의 다른 글자처럼 개체는 다음 줄 몫이다.
        let leading_split = lb.start_idx == 0
            && forced_inline_line.is_some_and(|(position, _, _, suffix_row)| position == 0 && suffix_row);
        let row_controls = inline_controls
            .iter()
            .filter(|_| !leading_split)
            .filter(|control| {
                inline_control_flow::owns_line(control, lb, text_len)
                    && !(control_after_text
                        && forced_inline_line
                            .is_some_and(|(position, ..)| position == control.char_position))
            })
            // 별도 줄로 분리된 개체 높이는 앞 텍스트 줄에 중복 계상하지 않는다.
            .filter(|control| {
                !forced_inline_line.is_some_and(|(position, start, ..)| {
                    position > lb.start_idx && start == control.utf16_position
                })
            });
        let mut row_objects = InlineRowMetrics::default();
        for control in row_controls.clone() {
            row_objects.include(
                control.height_hwp, control.baseline_distance_hwp, control.spacing_height_hwp,
            );
        }
        let use_inline_metrics = row_objects.height > 0 && styles.flow_options.bottom_object_baseline;
        if use_inline_metrics {
            let row = row_objects.finish(
                FrameRowMetrics {
                    vertical_pos: text_seg.vertical_pos,
                    line_height: text_seg.line_height,
                    text_height: text_seg.text_height,
                    baseline_distance: text_seg.baseline_distance,
                    line_spacing: text_seg.line_spacing,
                },
                text_chars.get(lb.start_idx..lb.end_idx).is_some_and(row_has_visible_text),
                styles.flow_options.bottom_object_baseline,
                para_style.map_or(0, |style| style.vertical_alignment),
                ls_type, ls_value, dpi,
            );
            text_seg.line_height = row.line_height;
            text_seg.text_height = row.text_height;
            text_seg.baseline_distance = row.baseline_distance;
            text_seg.line_spacing = row.line_spacing;
        } else if let Some(control) = row_controls
            .max_by_key(|control| (control.height_hwp, control.baseline_distance_hwp))
        {
            let inline_owns_row_height = control.height_hwp > text_seg.line_height;
            apply_inline_control_line_height(&mut text_seg, control.height_hwp);
            if inline_owns_row_height {
                if let Some(baseline) = control.baseline_distance_hwp {
                    text_seg.baseline_distance = baseline;
                }
                // 프레임 채움과 같이 줄 간격에 참여하는 개체(덧말 등)는 그 높이로 간격을 잰다.
                if let Some(height) = control.spacing_height_hwp {
                    text_seg.line_spacing = super::line_spacing::spacing( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
                        ls_type,
                        ls_value,
                        text_seg.line_height.max(height),
                        dpi,
                    );
                }
            }
        }
        // [hwpx-cowork] 2026-12-26 글 없이 개체와 줄 바꿈만 든 문단에서 글자처럼 표가 앉은 줄은 표가 차지하는 높이다(한/글 2022 의 저장 줄: 표 6000 + 줄 바꿈 + 그림 5000 =
        // 6000/600 · 5000/600). 표만 빠져 표 줄이 글자 높이(1000)가 되고, 뒤 줄의 그림과 다음 문단이 그만큼 올라가 표를 덮었다(시험지 `z1_line`).
        for (position, height) in &object_only_tables {
            if (lb.start_idx..lb.end_idx).contains(position) || (line_idx + 1 == line_breaks.len() && *position == text_len) {
                apply_inline_control_line_height(&mut text_seg, *height);
            }
        }
        // [hwpx-cowork] 2026-11-04 수식 기준선 = max(둘레 글자, 위 여백 + sz.height × baseLine%) — 줄 높이와 따로.
        if !use_inline_metrics {
            let on_line: Vec<&FlowInlineControl> = inline_controls
                .iter()
                .filter(|control| {
                    (lb.start_idx..lb.end_idx).contains(&control.char_position)
                        || (lb.end_idx == text_len && control.char_position == text_len)
                })
                .collect();
            if let Some(eq_baseline) = on_line.iter().filter_map(|c| c.baseline_distance_hwp).max() {
                let other = on_line
                    .iter()
                    .filter(|c| c.baseline_distance_hwp.is_none())
                    .map(|c| c.height_hwp)
                    .max()
                    .unwrap_or(0);
                text_seg.baseline_distance = combined_equation_row_baseline(
                    text_only_baseline,
                    text_only_height,
                    other,
                    eq_baseline,
                );
            }
        }
        new_line_segs.push(text_seg);

        // control이 text line 한가운데/끝에 있으면 먼저 text prefix를 확정하고,
        // control offset에서 다음 LineSeg를 삽입한다. 단순히 vector 끝에 붙이면
        // 중간 nested table 뒤의 text가 control보다 앞에서 그려진다.
        if control_after_text {
            let (_, control_start, height_hwp, _) =
                forced_inline_line.expect("checked inline control");
            // [hwpx-cowork] 2026-12-19 개체 줄의 글자 항목 = 문단 끝 표지(마지막이면), 간격 기준에는 그 개체 run 글자 모양도
            // (`tac_object_run_font_sizes_with_storage` — 한/글 2022 실측 e2objrun 넓은 표 줄 1200·1360, 18-2 p1133 152).
            let control_fs = if end_on_control_line {
                paragraph_end_font_size_px(para, styles)
            } else {
                fs
            };
            let mut control_seg = make_line_seg(control_start, control_fs);
            apply_inline_control_line_height(&mut control_seg, height_hwp);
            if word.is_none() {
                let forced_position = forced_inline_line.map(|(position, ..)| position);
                let object_fs = object_runs
                    .iter()
                    .filter(|(pos, _)| Some(*pos) == forced_position)
                    .map(|(_, fs)| *fs)
                    .fold(0.0, f64::max);
                if object_fs > control_fs {
                    control_seg.line_spacing = line_spacing_for_font_px(ls_type, ls_value, object_fs, dpi);
                }
            }
            new_line_segs.push(control_seg);
        }
        if leading_split {
            // [hwpx-cowork] 2026-12-19 맨 앞 개체 줄 다음 줄 = 같은 0번 자리의 다음 개체(있으면 그 원시 자리)부터 — 그 줄의 글자처럼 개체
            // 높이·기준선과 개체 run 간격 기준(`tac_object_run_font_sizes_with_storage`)을 이 줄에 싣는다(한/글 2022 e2objrun or-tblwide-pics,
            // 04-1 p23: 줄 1 textpos 8, 그림 높이).
            let control_utf16 = forced_inline_line.map(|(_, utf16, ..)| utf16);
            let suffix_start = occupied_controls
                .iter()
                .filter(|(position, ..)| *position == 0)
                .nth(1)
                .map(|(_, utf16, ..)| *utf16)
                .unwrap_or_else(|| char_index_to_utf16_offset(para, 0));
            let mut suffix_seg = make_line_seg(suffix_start, fs);
            let owned: Vec<&FlowInlineControl> = inline_controls
                .iter()
                .filter(|control| inline_control_flow::owns_line(control, lb, text_len))
                .collect();
            if let Some(control) = owned
                .iter()
                .max_by_key(|control| (control.height_hwp, control.baseline_distance_hwp))
            {
                let owns_height = control.height_hwp > suffix_seg.line_height;
                apply_inline_control_line_height(&mut suffix_seg, control.height_hwp);
                if owns_height {
                    if let Some(baseline) = control.baseline_distance_hwp {
                        suffix_seg.baseline_distance = baseline;
                    }
                }
            }
            if word.is_none() {
                let object_fs = object_runs_utf16
                    .iter()
                    .filter(|(text_pos, utf16, _)| {
                        Some(*utf16) != control_utf16
                            && ((lb.start_idx..lb.end_idx).contains(text_pos)
                                || (line_idx + 1 == line_breaks.len() && *text_pos == text_len))
                    })
                    .map(|(_, _, fs)| *fs)
                    .fold(0.0, f64::max);
                if object_fs > fs {
                    suffix_seg.line_spacing = line_spacing_for_font_px(ls_type, ls_value, object_fs, dpi);
                }
            }
            new_line_segs.push(suffix_seg);
        } else if let Some((position, _, _, true)) = forced_inline_line
            .filter(|(position, ..)| control_after_text || *position == lb.start_idx)
        {
            new_line_segs.push(make_line_seg(
                char_index_to_utf16_offset(para, position),
                fs,
            ));
        }
    }

    if new_line_segs.is_empty() {
        storage.reserve(&mut new_line_segs, 1)?;
        new_line_segs.push(make_line_seg(
            0,
            paragraph_font_size_px(para, styles).unwrap_or(12.0),
        ));
    }

    if forced_inline_line.is_none() && inline_controls.is_empty() {
        for &(position, _, _, height_hwp) in &occupied_controls {
            // 명시적 개행으로 정해진 개체 줄에 높이를 싣는다. 최초 줄에 일괄
            // 적용하면 표 앞 제목이 표 줄로 오인되어 표 뒤로 재배치된다.
            let line_index = line_breaks
                .iter()
                .rposition(|line| line.start_idx <= position)
                .unwrap_or(0);
            if let Some(seg) = new_line_segs.get_mut(preserved_prefix_len + line_index) {
                apply_inline_control_line_height(seg, height_hwp);
            }
        }
    }

    // [hwpx-cowork] 줄 집계. 한 줄에 실린 그림의 실측 본체·기준선을
    // 저장용 재조판에도 발행한다. 같은 글꼴/글자 모양의 단독 TAC 그림만 대상이다.
    if preserved_prefix_len == 0 && new_line_segs.len() == 1 {
        if let (Some(text), Some(height)) = (
            bottom_picture_text_metrics(para, styles, dpi),
            inline_control_line_height_hwp(para),
        ) {
            let line = &mut new_line_segs[0];
            // [hwpx-cowork] 2026-11-26 R5C: 글자 항목이 없는 줄은 글자 디센트를 더하지 않는다(`object_row_metrics`).
            let has_text = para
                .text
                .chars()
                .any(|ch| !ch.is_whitespace() && !ch.is_control() && ch != '\u{fffc}');
            (line.line_height, line.baseline_distance) = text.with_picture(height, has_text);
            line.text_height = line.line_height;
            line.line_spacing = object_row_line_spacing_hwp(ls_type, ls_value, line.line_height, dpi)
                // [hwpx-cowork] 줄 집계. frame과 같은 글자 기준의 간격을 발행한다.
                .unwrap_or_else(|| text.line_spacing(ls_type, ls_value, dpi));
        }
    }

    if split_stale_cell_reflow {
        apply_reflowed_equation_row_metrics(
            para,
            &mut new_line_segs,
            styles,
            ls_type,
            ls_value,
            dpi,
        );
    }

    apply_affect_line_spacing_rows(para, &mut new_line_segs[preserved_prefix_len..], styles, ls_type, ls_value, dpi);

    // vertical_pos 누적 계산 (각 줄의 문단 내 Y 오프셋)
    // 원본 첫 LineSeg의 vertical_pos를 보존하여 vpos 체계 연속성 유지
    // (layout.rs의 vpos 보정이 문단 간 vpos 연속성을 가정하므로)
    let mut vpos = if preserved_prefix_len > 0 {
        let last = &new_line_segs[preserved_prefix_len - 1];
        last.vertical_pos
            .saturating_add(last.line_height)
            .saturating_add(last.line_spacing)
    } else {
        orig.as_ref().map(|ls| ls.vertical_pos).unwrap_or(0)
    };
    for i in preserved_prefix_len..new_line_segs.len() {
        new_line_segs[i].vertical_pos = vpos;
        vpos += new_line_segs[i].line_height + new_line_segs[i].line_spacing;
    }
    mark_indented_lines(
        &mut new_line_segs[preserved_prefix_len..],
        preserved_prefix_len,
        para_style,
        &original_line_segs,
        seg_width_hwp,
    );

    let space_metrics =
        storage.collect(new_line_segs.iter().enumerate().map(|(index, line)| {
            let rule = if index < preserved_prefix_len {
                para.line_space_metric(index)
            } else {
                reflow_space_metric
            };
            (line.text_start, rule)
        }))?;
    para.replace_line_segs_with_space_metrics(new_line_segs, space_metrics);
    Ok(preserved_prefix_len > 0)
}

#[cfg(test)]
mod affect_line_spacing_tests {
    use super::*;

    fn picture(height: u32) -> Control {
        let mut picture = crate::model::image::Picture::default();
        picture.common.treat_as_char = true;
        picture.common.affect_line_spacing = true;
        picture.common.width = 2000;
        picture.common.height = height;
        Control::Picture(Box::new(picture))
    }

    /// 10pt 160% 글줄(간격 600)에 놓인 개체들 뒤의 (줄 높이, 간격).
    fn spacing_with(value: f64, text_spacing: i32, line_height: i32, heights: &[u32]) -> i32 {
        let para = Paragraph {
            controls: heights.iter().map(|height| picture(*height)).collect(),
            ..Default::default()
        };
        let mut lines = vec![LineSeg {
            line_height,
            text_height: line_height,
            line_spacing: text_spacing,
            ..Default::default()
        }];
        apply_affect_line_spacing_rows(
            &para,
            &mut lines,
            &ResolvedStyleSet::default(),
            LineSpacingType::Percent,
            value,
            96.0,
        );
        lines[0].line_spacing
    }

    /// [hwpx-cowork] 2026-12-22 ups093: 간격은 글자와 모든 개체 가운데 가장 큰 높이 하나로 정한다.
    #[test]
    fn percent_spacing_follows_the_tallest_member_of_the_line() {
        // 글자보다 작은 개체는 글자 간격을 줄이지 않는다.
        assert_eq!(spacing_with(160.0, 600, 1000, &[500]), 600);
        // 높은 개체가 간격을 키운다 — 뒤에 온 작은 개체와 차례에 상관없다.
        assert_eq!(spacing_with(160.0, 600, 10000, &[10000]), 6000);
        assert_eq!(spacing_with(160.0, 600, 10000, &[10000, 1000]), 6000);
        assert_eq!(spacing_with(160.0, 600, 10000, &[1000, 10000]), 6000);
        // 100% 미만은 음수 간격이 높이만큼 커진다.
        assert_eq!(spacing_with(80.0, -200, 10000, &[10000, 1000]), -2000);
    }
}
