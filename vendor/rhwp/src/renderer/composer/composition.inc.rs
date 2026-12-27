/// 구역의 문단 목록을 구성한다.
pub fn compose_section(section: &Section) -> Vec<ComposedParagraph> {
    section
        .paragraphs
        .iter()
        .map(|para| {
            let mut composed = compose_paragraph(para);
            auto_number_projection::project(&mut composed, para);
            click_here_guide::project(&mut composed, para);
            composed
        })
        .collect()
}

/// Exact-font contexts가 준비된 DocumentCore 파생-state 경계만 사용하는 opt-in
/// composition path. 기존 공개 composition 경로의 결과는 그대로 유지한다.
pub(crate) fn compose_section_with_horizontal_shaping(
    section: &Section,
    styles: &ResolvedStyleSet,
) -> Vec<ComposedParagraph> {
    match try_compose_section_with_horizontal_shaping(section, styles, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn try_compose_section_with_horizontal_shaping<S: crate::storage::Storage>(
    section: &Section,
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<Vec<ComposedParagraph>, S::Error> {
    let _tabs = styles.section_tab_scope(
        section.section_def.default_tab_spacing,
        styles.resolved_dpi.unwrap_or(crate::renderer::DEFAULT_DPI),
    );
    let mut paragraphs = storage.vec(section.paragraphs.len())?;
    for paragraph in &section.paragraphs {
        paragraphs.push(try_compose_paragraph_with_horizontal_shaping(
            paragraph, styles, storage,
        )?);
    }
    Ok(paragraphs)
}

/// [Task #991] HWP5 parser 가 extended ctrl (1-3, 11-12, 14-18, 21-23) 의
/// inline visible marker (\u{FFFC}) 를 text 에 push 하지 않아서 발생하는 layout
/// 어긋남 보정. HWP3 parser 는 마커를 push 하므로 HWP3/HWPX 동일 IR 보장.
///
/// 검사: para.text 의 \u{FFFC} count < extended inline-visible ctrl count.
/// 부족하면 char_offsets gap (8 wchar 단위) 에 마커 삽입한 synth paragraph 반환.
///
/// 영향 범위: composer 내부만 (rendering pipeline). para 원본 (editor) 영향 없음.
fn try_synthesize_marker_paragraph<S: crate::storage::Storage>(
    para: &Paragraph,
    storage: &S,
) -> Result<Option<Paragraph>, S::Error> {
    fn needs_synthesized_inline_marker(ctrl: &Control) -> bool {
        is_render_inline_control(ctrl)
    }

    // 렌더에 실제 자리를 차지하는 TAC/개체 컨트롤 수 계산.
    // Field/ColumnDef/SectionDef 같은 비가시 컨트롤은 char_offsets gap에 있어도
    // 본문 텍스트 char_start를 밀면 안 된다.
    let inline_ctrl_count = para
        .controls
        .iter()
        .filter(|ctrl| needs_synthesized_inline_marker(ctrl))
        .count();

    if inline_ctrl_count == 0 {
        return Ok(None);
    }

    // HWP3 정답지의 미주 수식 문단은 본문 텍스트 없이 줄바꿈/탭과
    // TAC 수식만으로 LINE_SEG를 구성한다. 이 경우 char_offsets와 line_seg
    // text_start가 이미 컨트롤 줄 위치를 표현하므로 HWP5 누락 마커 보정을 적용하면
    // 수식이 뒤 줄로 밀린다.
    let text_has_only_layout_space = para
        .text
        .chars()
        .all(|ch| matches!(ch, '\n' | '\r' | '\t' | ' ' | '\u{2007}'));
    let controls_are_tac_objects = para.controls.iter().all(|ctrl| {
        matches!(
            ctrl,
            Control::Equation(eq) if eq.common.treat_as_char
        ) || matches!(
            ctrl,
            Control::Picture(_) | Control::Shape(_) | Control::Table(_) | Control::Form(_)
        )
    });
    if text_has_only_layout_space && controls_are_tac_objects {
        return Ok(None);
    }

    let existing_markers = para.text.chars().filter(|c| *c == '\u{FFFC}').count();
    if existing_markers >= inline_ctrl_count {
        // HWP3 path — 이미 마커 충분
        return Ok(None);
    }

    // [Task #991 좁힘] 단일 control 또는 단일 leading ctrl 경우는 fix 미적용.
    // 본 fix 의 root cause 는 "여러 TAC controls 가 한 paragraph 의 char_offsets
    // gap 으로 인해 모두 position 0 으로 분석되는" 특정 case (sample16 pi=394).
    // 일반 case (1-2 TAC + 텍스트) 는 기존 control_text_positions 의 marker 보조
    // 분기 또는 inline rendering 로 처리 — F2 적용 시 \u{FFFC} 가 text run 에
    // 추가되어 다른 sample (exam_eng p8 puko box 등) 위치 shift 발생.
    //
    // 좁힘 조건:
    //   - inline_ctrl_count >= 3 (pi=394 = 3 TAC controls 기준)
    //   - n_leading >= 2 (leading gap 에 2+ ctrl)
    let offsets = &para.char_offsets;
    let first_off = offsets.first().copied().unwrap_or(0) as usize;
    let n_leading = first_off / 8;
    if n_leading < 2 || inline_ctrl_count < 3 {
        return Ok(None);
    }

    // 원본 char_offsets 갭 분석이 이미 컨트롤을 텍스트 중간/뒤 위치로
    // 분산해 주는 문단은 합성 마커를 만들지 않는다. 예: 수식 TAC 여러 개와
    // 쉼표/고정탭/일반 글자가 한 줄에 섞인 문단은 [0,0,2,2,4] 같은 raw
    // position 자체가 편집자가 입력한 순서다. 여기에 \u{FFFC}를 재합성하면
    // TAC가 쉼표/탭 뒤로 밀려 순서가 깨진다.
    let raw_positions = para.try_control_text_positions(storage)?;
    let raw_inline_positions: Vec<usize> = storage.collect(
        para.controls
            .iter()
            .enumerate()
            .filter(|(_, ctrl)| needs_synthesized_inline_marker(ctrl))
            .filter_map(|(i, _)| raw_positions.get(i).copied()),
    )?;
    if raw_inline_positions.iter().any(|pos| *pos > 0) {
        return Ok(None);
    }
    // 좁힘 조건 (n_leading >= 2) 통과 ⇒ offsets 비어있지 않음.
    // 따라서 빈 paragraph (offsets/chars empty) 경로는 본 좁힘 하에 도달 불가 —
    // 별도 분기 두지 않음 (검토 PR #995 §3.3 b).

    // HWP5 path — char_offsets gap 분석으로 누락된 마커 위치 합성
    let chars: Vec<char> = storage.collect(para.text.chars())?;
    let mut new_text = storage.string("")?;
    let mut new_offsets: Vec<u32> = storage.vec(
        para.char_offsets
            .len()
            .saturating_add(inline_ctrl_count - existing_markers),
    )?;

    let mut literal_figure_spaces = Vec::new();

    // 첫 visible char 전 leading gap (좁힘 가드에서 계산한 n_leading 재사용)
    for i in 0..n_leading {
        storage.push(&mut new_offsets, (i * 8) as u32)?;
        storage.push_char(&mut new_text, '\u{FFFC}')?;
    }

    // visible chars 사이 / 후행
    for (i, &off) in offsets.iter().enumerate() {
        let ch = chars.get(i).copied().unwrap_or(' ');
        if para.literal_figure_spaces.binary_search(&i).is_ok() {
            storage.push(&mut literal_figure_spaces, new_offsets.len())?;
        }
        storage.push(&mut new_offsets, off)?;
        storage.push_char(&mut new_text, ch)?;

        // 다음 char 까지의 gap 분석
        let char_width: u32 = if (ch as u32) > 0xFFFF { 2 } else { 1 };
        let next_off = if i + 1 < offsets.len() {
            offsets[i + 1] as usize
        } else {
            // 마지막 char 후행 controls — trailing gap 추정 불가능하면 종료
            // (line_segs 분석 등 더 정교한 방법 가능하지만 본 fix 의 좁은 범위 유지)
            continue;
        };
        let gap = next_off
            .saturating_sub(off as usize)
            .saturating_sub(char_width as usize);
        let n_ctrls_between = gap / 8;
        for k in 0..n_ctrls_between {
            storage.push(
                &mut new_offsets,
                (off as usize + char_width as usize + k * 8) as u32,
            )?;
            storage.push_char(&mut new_text, '\u{FFFC}')?;
        }
    }

    // 모든 후행 controls 처리 — line_segs.ts 마지막 + 8 단위로 추정
    let added_so_far = new_text.chars().filter(|c| *c == '\u{FFFC}').count();
    let still_needed = inline_ctrl_count.saturating_sub(added_so_far);
    if still_needed > 0 {
        // 마지막 char_offsets 의 stream pos + char_width 부터 8 단위씩
        let last_off = offsets.last().copied().unwrap_or(0) as usize;
        let last_ch = chars.last().copied().unwrap_or(' ');
        let last_w: usize = if (last_ch as u32) > 0xFFFF { 2 } else { 1 };
        let mut next_pos = last_off + last_w;
        for _ in 0..still_needed {
            storage.push(&mut new_offsets, next_pos as u32)?;
            storage.push_char(&mut new_text, '\u{FFFC}')?;
            next_pos += 8;
        }
    }

    let mut synth = storage.clone_paragraph(para)?;
    synth.text = new_text;
    synth.char_offsets = new_offsets;
    synth.literal_figure_spaces = literal_figure_spaces;
    Ok(Some(synth))
}

/// 문단을 줄별 텍스트 런으로 분할한다.
pub fn compose_paragraph(para: &Paragraph) -> ComposedParagraph {
    compose_paragraph_scoped(para, false, None)
}

/// Supplemental width contexts may subdivide a nominal run; portable composition must not.
pub(crate) fn compose_paragraph_in_context(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
) -> ComposedParagraph {
    compose_paragraph_scoped(para, styles.supplemental_metrics.is_some(), Some(styles))
}

pub(crate) fn compose_paragraph_in_context_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<ComposedParagraph, S::Error> {
    try_compose_paragraph_scoped(
        para,
        styles.supplemental_metrics.is_some(),
        Some(styles),
        storage,
    )
}
pub(crate) fn compose_paragraph_for_metric_requests(para: &Paragraph) -> ComposedParagraph {
    compose_paragraph_scoped(para, true, None)
}

fn compose_paragraph_scoped(
    para: &Paragraph,
    protect_metrics: bool,
    metric_styles: Option<&ResolvedStyleSet>,
) -> ComposedParagraph {
    match try_compose_paragraph_scoped(
        para,
        protect_metrics,
        metric_styles,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

fn try_compose_paragraph_scoped<S: crate::storage::Storage>(
    para: &Paragraph,
    protect_metrics: bool,
    metric_styles: Option<&ResolvedStyleSet>,
    storage: &S,
) -> Result<ComposedParagraph, S::Error> {
    try_compose_paragraph_scoped_with_frame_tables(
        para, protect_metrics, metric_styles, &[], storage,
    )
}

fn try_compose_paragraph_scoped_with_frame_tables<S: crate::storage::Storage>(
    para: &Paragraph,
    protect_metrics: bool,
    metric_styles: Option<&ResolvedStyleSet>,
    frame_tables: &[(usize, u32)],
    storage: &S,
) -> Result<ComposedParagraph, S::Error> {
    // [Task #991] HWP5 parser 의 inline marker 누락 보정 (rendering 전용)
    let synth_para = try_synthesize_marker_paragraph(para, storage)?;
    let para = synth_para.as_ref().unwrap_or(para);

    let mut lines = try_compose_lines(para, storage)?;
    if let Some(styles) = metric_styles {
        let mut chars = storage.vec(para.text.chars().count())?;
        chars.extend(para.text.chars());
        let font_space = punctuation_slots::try_font_space_context(
            &chars, &para.char_offsets, &para.char_shapes, styles, storage,
        )?;
        punctuation_slots::try_resolve_run_slots(
            &mut lines,
            styles,
            para.lines_are_built(),
            &font_space,
            storage,
        )?;
    }
    let inline_controls = try_identify_inline_controls(para, storage)?;

    // treat_as_char 컨트롤의 텍스트 위치와 HWPUNIT 너비 수집
    let tac_positions = try_find_render_inline_control_positions(para, storage)?;
    let seg_width = para.line_segs.first().map(|s| s.segment_width).unwrap_or(0);
    let tac_controls: Vec<(usize, i32, usize)> =
        storage.collect(para.controls.iter().enumerate().filter_map(|(i, ctrl)| {
            let pos = *tac_positions.get(i)?;
            match ctrl {
                Control::Picture(p) if p.common.treat_as_char => {
                    Some((pos, inline_picture_size_hu(p).0, i))
                }
                Control::Shape(s) if s.common().treat_as_char => {
                    Some((pos, inline_shape_width_hu(s), i))
                }
                Control::Equation(eq) if eq.common.treat_as_char => {
                    // HWP 저장값을 사용 — 한컴 편집기가 실제 폰트로 계산한 정확한 너비
                    Some((
                        pos,
                        crate::renderer::equation::inline_advance_width_hwp(eq),
                        i,
                    ))
                }
                // [hwpx-cowork] 2026-11-04 양식 몫 폭 = sz.width + 바깥 여백 좌·우(한/글 실측 form1·2).
                Control::Form(f) if f.common.treat_as_char => Some((
                    pos,
                    (f.width as i32)
                        .saturating_add(i32::from(f.common.margin.left).max(0))
                        .saturating_add(i32::from(f.common.margin.right).max(0)),
                    i,
                )),
                Control::Table(t)
                    if t.common.treat_as_char
                        && (frame_tables.iter().any(|&(owner, _)| owner == i)
                        || super::height_measurer::is_tac_table_inline_in_para(
                            t, seg_width, para,
                        )) =>
                {
                    // [#5785 후속] 선언 폭 우선.
                    let table_width: u32 = t.flow_width_hu();
                    Some((pos, table_width as i32, i))
                }
                _ => None,
            }
        }))?;

    // 각주/미주 위치 수집
    let footnote_positions: Vec<(usize, u16, usize)> =
        storage.collect(para.controls.iter().enumerate().filter_map(|(i, ctrl)| {
            let pos = *tac_positions.get(i)?;
            match ctrl {
                Control::Footnote(fn_) => Some((pos, fn_.number, i)),
                Control::Endnote(en) => Some((pos, en.number, i)),
                _ => None,
            }
        }))?;

    // 각주 마커는 paragraph_layout에서 FootnoteMarker 노드로 처리 (텍스트에 삽입하지 않음)

    // [#6101] 블록(비인라인) TAC 표와 뒤따르는 본문 텍스트가 저장 lineseg **한
    // 줄**에 함께 담긴 문단: 블록 표(폭 ≥ 줄폭 90%)와 텍스트는 물리적으로 한
    // 줄에 공존할 수 없고, 한글은 표를 줄 머리에 두고 텍스트를 다음 줄로
    // 내린다(36361137 7쪽 오라클 실측: 표 x 69.7, 텍스트는 표 아래 y 517.6).
    // 분리하지 않으면 ① 레이아웃 TAC 폴백이 line0 전체 폭(=뒤 텍스트 558px)을
    // leading 으로 오산해 표가 텍스트 폭만큼 우측으로 밀려 쪽 밖으로 잘리고
    // ② 조판이 텍스트 줄을 계상·발행하지 않아 본문이 통째로 소실된다.
    // 표 줄(빈 runs — TAC \n 경로의 "표 줄" 선례와 동형)과 텍스트 줄로 분리
    // 한다. 텍스트 줄 메트릭은 저장 줄높이(=표 높이)를 물려받으면 표가 이중
    // 계상되므로 lineseg-부재 합성 폴백과 같은 소형 값(400/320HU)으로 두어
    // 소비자(조판 max_fs 재산출·레이아웃 corrected_line_height)가 스타일로
    // 재산출하게 한다. 스트림상 텍스트가 표 앞이든 뒤든 같은 서명이다 —
    // 36501883(텍스트→표 순서)도 한글은 표를 줄 머리(x 76.8)에, 텍스트를 표
    // 아래(y 766.8)에 둔다. 저장 사다리가 이미 표에 자기 줄을 준 다중 줄
    // 문단(#842 선행 텍스트 축)은 표 줄에 가시 글자가 없어 여기 걸리지 않는다.
    let block_tac_split_pos = para
        .controls
        .iter()
        .enumerate()
        .find_map(|(i, ctrl)| match ctrl {
            Control::Table(t)
                if t.common.treat_as_char
                    && !tac_controls.iter().any(|(_, _, ci)| *ci == i)
                    && !super::height_measurer::is_tac_table_inline_in_para(t, seg_width, para) =>
            {
                tac_positions.get(i).copied()
            }
            _ => None,
        });
    if let Some(ctrl_pos) = block_tac_split_pos {
        let total_chars = para.text.chars().count();
        let chars: Vec<char> = storage.collect(para.text.chars())?;
        let line_end = |lines: &[ComposedLine], idx: usize| {
            lines
                .get(idx + 1)
                .map(|l| l.char_start)
                .unwrap_or(total_chars)
        };
        let host_line = (0..lines.len()).find(|&i| {
            let end = line_end(&lines, i).max(lines[i].char_start + 1);
            // 마지막 줄은 끝 경계 포함 — 텍스트→표 순서(36501883)는 컨트롤
            // 위치가 줄 끝(== 텍스트 길이)에 앵커된다.
            let end_inclusive = if i + 1 == lines.len() { end + 1 } else { end };
            lines[i].char_start <= ctrl_pos && ctrl_pos < end_inclusive
        });
        if let Some(li) = host_line {
            let start = lines[li].char_start.min(total_chars);
            // 손상된 파일은 뒤 줄의 글 자리가 앞 줄보다 앞일 수 있다.
            let end = line_end(&lines, li).min(total_chars).max(start);
            // 가시 글자 판정: 공백·제어문자·오브젝트마커(U+FFFC)·한컴 PUA 필러
            // (BMP U+E000~F8FF, 보충평면 U+F0000~ — U+F081C 등)는 제외한다.
            // is_alphanumeric 으로 좁히면 별표(`*`)만으로 채운 마스킹 줄
            // (36501883)을 놓친다.
            let is_visible_glyph = |ch: char| {
                !ch.is_whitespace()
                    && ch > '\u{001F}'
                    && ch != '\u{FFFC}'
                    && !('\u{E000}'..='\u{F8FF}').contains(&ch)
                    && (ch as u32) < 0xF0000
            };
            let line_has_visible_text = chars[start..end].iter().any(|&c| is_visible_glyph(c));
            if line_has_visible_text {
                let table_line = ComposedLine {
                    runs: Vec::new(),
                    line_height: lines[li].line_height,
                    baseline_distance: lines[li].baseline_distance,
                    segment_width: lines[li].segment_width,
                    column_start: lines[li].column_start,
                    line_spacing: lines[li].line_spacing,
                    has_line_break: true,
                    char_start: lines[li].char_start,
                };
                lines[li].line_height = 400;
                lines[li].baseline_distance = 320;
                storage.reserve(&mut lines, 1)?;
                lines.insert(li, table_line);
            }
        }
    }

    let mut composed = ComposedParagraph {
        grid_spacing: None,
        line_top_extra: Vec::new(),
        cell_line_wrap_squeeze: false,
        lines,
        para_style_id: para.para_shape_id,
        inline_controls,
        numbering_text: None,
        tac_controls,
        footnote_positions,
        // 탭의 저장 전진폭은 저장 줄에 속한다. 줄이 없거나 합성 줄이면 현재
        // 커서와 문단 TabDef로 다시 배치해야 인라인 개체 폭을 이중 반영하지 않는다.
        tab_extended: if para.lines_are_built() {
            Vec::new()
        } else {
            storage.copy_slice(&para.tab_extended)?
        },
        horizontal_shaping: None,
        frame_geometry: None,
    };

    if let Some(styles) = metric_styles {
        equation_line_metrics::try_refresh_equation_rows(&mut composed, para, styles, storage)?;
        empty_line_metrics::refresh_with_storage(&mut composed, para, styles, storage)?;
        inline_picture_metrics::refresh_picture_rows_with_storage(&mut composed, para, styles, storage)?;
    }

    supplemental_clusters::preserve_literal_spaces_with_storage(&mut composed, &para.literal_figure_spaces, storage)?;

    // CharOverlap 글자를 조합된 텍스트에 삽입
    try_inject_char_overlap_text(&mut composed, para, metric_styles, storage)?;
    // [hwpx-cowork] 2026-12-01 줄 시작 2: 결과 글이 빈 상호 참조의 표시 글(대상 표 번호 — `Field::layout_crossref_display`).
    auto_number_projection::inject_crossref_display_text(&mut composed, para);

    // PUA 테두리 숫자(사각형/원형 안의 숫자) → CharOverlap 런으로 변환
    try_convert_pua_enclosed_numbers(&mut composed, storage)?;

    // Hanyang-PUA 옛한글 / 한컴 PUA와 legacy 제품명 표시 문자열 변환 (렌더링·측정용)
    // 제어 표기의 소프트 하이픈만 줄 끝에 표시한다. 모델 글자와 offset은 유지한다.
    let soft_hyphen_control = para.control_mask & (1u32 << 0x0018) != 0;
    try_convert_pua_display_text(&mut composed, soft_hyphen_control, metric_styles, storage)?;

    // Keep existing display projection intact; inserted control text has no source span.
    if protect_metrics {
        supplemental_clusters::preserve_boundaries(&mut composed, &para.text, metric_styles);
    }

    mapped_symbol_fonts::try_split_mapped_symbol_font_runs(&mut composed, storage)?;
    resolved_fields::try_apply(para, &mut composed, storage)?;
    if let Some(styles) = metric_styles {
        conjoining_jamo::split_runs_with_storage(&mut composed, styles, storage)?;
    }

    storage.bytes(0)?;
    Ok(composed)
}

/// Legacy composition을 먼저 완성한 뒤 Q2-C shadow transaction의 qualified
/// 결과만 같은 paragraph owner에 붙인다. 실패·상한·range mismatch는 기존
/// `compose_paragraph()` 결과를 그대로 반환한다.
pub(crate) fn compose_paragraph_with_horizontal_shaping(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
) -> ComposedParagraph {
    match try_compose_paragraph_with_horizontal_shaping(para, styles, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

fn try_compose_paragraph_with_horizontal_shaping<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<ComposedParagraph, S::Error> {
    let mut composed = try_compose_paragraph_scoped(
        para,
        styles.supplemental_metrics.is_some(),
        Some(styles),
        storage,
    )?;
    // 본문 최초 composition과 편집 후 재조판이 같은 표제 투영을 소비한다.
    auto_number_projection::project(&mut composed, para);
    // [hwpx-cowork] 2026-12-01 K9e: 빈 누름틀 안내문 런(`click_here_guide`).
    click_here_guide::project(&mut composed, para);
    composed.horizontal_shaping =
        line_breaking::compose_horizontal_shaping_handoff(para, &composed, styles);
    storage.bytes(0)?;
    Ok(composed)
}

/// Height of the physical LineSeg that owns a splittable TAC table.
///
/// A stored one-row table keeps the ordinary saved-ladder cap because its box
/// may overlap the following saved row. A current reflow row, or a multi-row
/// RowBreak table, uses the owning LineSeg as its vertical frame when that row
/// covers the declared object.
pub(crate) fn owned_rowbreak_tac_height(para: &Paragraph, control_index: usize) -> Option<i32> {
    let Control::Table(table) = para.controls.get(control_index)? else {
        return None;
    };
    if !table.common.treat_as_char
        || !matches!(
            table.page_break,
            crate::model::table::TablePageBreak::RowBreak
        )
    {
        return None;
    }
    let seg = para
        .line_segs
        .get(control_line_seg_index(para, control_index)?)?;
    let is_current_row = seg.is_built();
    if table.row_count <= 1 && !is_current_row {
        return None;
    }
    // 현재 재조판 줄은 그리는 표로 줄 높이를 정한다(#8507). 행 합이 선언보다 작으면 줄도
    // 선언보다 작지만 그 줄이 표 프레임을 소유한다. 저장 줄은 선언 개체를 덮을 때만 소유한다.
    (is_current_row || i64::from(seg.line_height) >= i64::from(table.seat_height()))
        .then_some(seg.line_height)
}

