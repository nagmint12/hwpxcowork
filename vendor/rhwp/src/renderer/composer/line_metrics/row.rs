//! [hwpx-cowork] 2026-11-28 줄 메트릭 K3b(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 메트릭 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체·칸·메서드 → `pub(super)`, 몸통의 `super::`(composer)→`super::super::` 로만 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// `baseline_distance` from a row's height — the one expression, so the frame
/// and the edit path cannot publish different baselines for the same paragraph.
///
/// They did: `frame_metrics_for_line` rounded while `make_line_seg` truncated,
/// and `make_line_seg`'s output is written to the file. Any half-point font
/// size split them — 10.5pt gives `1050 * 0.85 = 892.5`, so one published 893
/// and the other 892.
pub(in crate::renderer::composer) fn baseline_distance_hwp(line_height_hwp: i32) -> i32 {
    (line_height_hwp as f64 * 0.85).round() as i32
}

/// 재조판한 줄의 `baseline_distance` 를 문단 세로 정렬점(HWP 5.0 표 44)으로 발행한다.
///
/// 한컴은 세로 정렬이 글꼴 기준(0)이 아니면 기준선 거리 자리에 그 정렬점을 저장한다 —
/// 줄의 글자 높이에서 위 0, 가운데 절반(내림), 아래 전체. 공개 표본 1,205개의 저장 줄
/// 55,800여 개가 개체 유무와 관계없이 이 규칙을 따른다(예외는 표본 한 개의 빈 문단뿐).
/// 줄 구성은 글꼴 기준선으로 계산하므로 저장 직전 이 자리에서 바꾼다. 렌더러는 저장 줄과
/// 같은 값을 받으므로, 편집한 문단과 편집하지 않은 문단이 같은 경로로 그려진다.
pub(in crate::renderer::composer) fn publish_vertical_alignment_baselines(
    para: &mut Paragraph,
    styles: &ResolvedStyleSet,
) {
    let alignment = styles
        .para_styles
        .get(para.para_shape_id as usize)
        .map_or(0, |style| style.vertical_alignment);
    if alignment == 0 {
        return;
    }
    // 기준선만 바꾼다. 줄 경계와 함께 발행된 공백 규칙·출처 표시는 그대로 둔다.
    for row in &mut para.line_segs {
        row.baseline_distance = match alignment {
            1 => 0,
            2 => row.text_height / 2,
            _ => row.text_height,
        };
    }
}

/// 셀 폭 변경 후 확정한 원시 줄 소유에서 수식의 물리 메트릭을 발행한다.
/// 공백 scalar의 줄 끝 제외와 원시 수식 슬롯의 줄 소유는 다르다. paint와 같은
/// 슬롯 질의를 사용하며, affectLineSpacing은 개체 높이를 퍼센트 간격의 기준으로 삼는다.
pub(super) fn apply_reflowed_equation_row_metrics(
    para: &Paragraph,
    segments: &mut [LineSeg],
    styles: &ResolvedStyleSet,
    spacing_type: LineSpacingType,
    spacing_value: f64,
    dpi: f64,
) {
    let mut equations = vec![Vec::new(); segments.len()];
    for (ci, control) in para.controls.iter().enumerate() {
        let Control::Equation(equation) = control else {
            continue;
        };
        if !equation.common.treat_as_char {
            continue;
        }
        if let Some(line) = super::super::control_slot_line_index_with_starts(
            para,
            ci,
            segments.iter().map(|seg| seg.text_start),
        ) {
            equations[line].push(equation.as_ref());
        }
    }
    let chars: Vec<_> = para.text.chars().collect();
    for line in 0..segments.len() {
        if equations[line].is_empty() {
            continue;
        }
        let start = segments[line].text_start;
        let end = segments
            .get(line + 1)
            .map_or(u32::MAX, |seg| seg.text_start);
        let mut text_baseline = 0;
        let mut spacing_height = 0;
        for (index, ch) in chars.iter().enumerate() {
            let offset = char_index_to_utf16_offset(para, index);
            if offset < start || offset >= end || *ch == '\u{fffc}' {
                continue;
            }
            let shape = find_active_char_shape(&para.char_shapes, offset);
            let height = font_size_to_line_height(token_line_font_size(styles, shape), dpi);
            spacing_height = spacing_height.max(height);
            if ch.is_whitespace() || ch.is_control() {
                continue;
            }
            text_baseline = text_baseline.max(baseline_distance_hwp(height));
        }
        if spacing_height == 0 {
            spacing_height =
                font_size_to_line_height(paragraph_font_size_px(para, styles).unwrap_or(12.0), dpi);
        }
        let mut equation_baseline = 0;
        let mut affects_spacing = false;
        let seg = &mut segments[line];
        for equation in &equations[line] {
            let (_, height, baseline) = crate::renderer::equation::flow_metrics_hwp(equation);
            let height = height as i32;
            seg.line_height = seg.line_height.max(height);
            seg.text_height = seg.text_height.max(height);
            equation_baseline = equation_baseline.max(baseline);
            if equation.common.affect_line_spacing {
                affects_spacing = true;
                // 같은 줄의 큰 수식이 간격 계산에서 제외돼 있으면 작은 참여
                // 수식 때문에 그 높이까지 간격 기준으로 승격하지 않는다.
                // 줄의 점유 높이·기준선과 간격에 참여하는 높이는 다른 값이다.
                spacing_height = spacing_height.max(height);
            }
        }
        if equation_baseline > 0 {
            seg.baseline_distance = text_baseline.max(equation_baseline);
        }
        if affects_spacing {
            // [hwpx-cowork] 2026-11-28 줄 메트릭 K8: 줄 메트릭 들머리(K5m)로 — 결과 그대로.
            seg.line_spacing =
                line_spacing::spacing(spacing_type, spacing_value, spacing_height, dpi);
        }
    }
}

pub(in crate::renderer::composer) fn apply_inline_control_line_height(seg: &mut LineSeg, height_hwp: i32) {
    if height_hwp > seg.line_height {
        seg.line_height = height_hwp;
        seg.text_height = height_hwp;
        seg.baseline_distance = baseline_distance_hwp(height_hwp);
    }
}

/// [hwpx-cowork] 2026-11-25: 글자처럼 개체가 든 줄의 고정·최소 줄 간격은 **개체를 넣은 줄 높이**에서 뺀다 —
/// 고정 = 값 − 줄 높이(음수면 다음 줄이 겹친다), 최소 = max(0, 값 − 줄 높이). 비율·여백만은 그대로(None).
/// 한/글 2022 실측(시험지 tacobj-spacing-types, 그림 3000 + 11pt 줄): 고정 2000 → 간격 −1000(다음 줄 +2000),
/// 최소 5000 → 2000, 최소 2000 → 0(종전 엔진은 글자 높이 1100 에서 빼 900·3900·900).
/// 글자만 있는 줄의 고정 간격(0 아래로 자르기)은 글자 줄 규칙이 따로 다루므로 여기서 바꾸지 않는다.
pub(crate) fn object_row_line_spacing_hwp(
    ls_type: LineSpacingType,
    ls_value: f64,
    line_height_hwp: i32,
    dpi: f64,
) -> Option<i32> {
    match ls_type {
        LineSpacingType::Fixed => Some(round_px_to_hwpunit(ls_value, dpi) - line_height_hwp),
        LineSpacingType::Minimum => Some((round_px_to_hwpunit(ls_value, dpi) - line_height_hwp).max(0)),
        _ => None,
    }
}

pub(super) fn apply_inline_control_frame_height(metrics: &mut FrameRowMetrics, height_hwp: i32) {
    if height_hwp > metrics.line_height {
        metrics.line_height = height_hwp;
        metrics.text_height = height_hwp;
        metrics.baseline_distance = baseline_distance_hwp(height_hwp);
    }
}

pub(crate) fn frame_metrics_for_line(
    max_font_size: f64,
    fallback_font_size: f64,
    line_spacing_type: LineSpacingType,
    line_spacing_value: f64,
    dpi: f64,
) -> FrameRowMetrics {
    let font_size = if max_font_size > 0.0 {
        max_font_size
    } else {
        fallback_font_size
    };
    let line_height = font_size_to_line_height(font_size, dpi).max(1);
    FrameRowMetrics {
        vertical_pos: 0,
        line_height,
        text_height: line_height,
        baseline_distance: baseline_distance_hwp(line_height),
        // [hwpx-cowork] 2026-11-28 줄 메트릭 K8: 줄 메트릭 들머리(K5m)로 — 결과 그대로.
        line_spacing: line_spacing::spacing(
            line_spacing_type,
            line_spacing_value,
            line_height,
            dpi,
        ),
    }
}

/// [hwpx-cowork] 2026-11-28 줄 메트릭 K5m(구조 정리 1단계 — 결과 그대로 K5: 줄 집계 들머리 — 단 채우기·
/// 다시 구성하는 자리(개체·단)가 부를 이름. 지금 함수를 그대로 부르는 감싸기만, 부르는 자리 바꾸기는 K5p(단).
pub(crate) mod line_metrics {
    use super::*;

    /// 줄 전체 H·글자 H·기준선·간격. = [`frame_metrics_for_line`].
    #[allow(dead_code)]
    pub(crate) fn aggregate(
        max_font_size: f64,
        fallback_font_size: f64,
        line_spacing_type: LineSpacingType,
        line_spacing_value: f64,
        dpi: f64,
    ) -> FrameRowMetrics {
        frame_metrics_for_line(max_font_size, fallback_font_size, line_spacing_type, line_spacing_value, dpi)
    }

    /// [hwpx-cowork] 2026-11-28 줄 메트릭 K9b(구조 정리 2단계 ⓟ — 채우기만, 읽는 곳 없음 K9b): 줄 기록에서 `LineSeg` 에
    /// 칸이 없는 줄 메트릭 값 넷. 셈은 새로 짓지 않고 지금 함수를 부른다 — 두 번째 셈 없음.
    #[allow(dead_code)]
    #[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
    pub(crate) struct RecordExtras {
        /// 글자 H(글자 항목만의 최대 H, 글자처럼 개체 차지 높이는 넣지 않음).
        pub(crate) glyph_h: i32,
        /// 줄 위 덧붙임 grid_top_pad(격자 걸음의 위 몫).
        pub(crate) grid_top_pad: i32,
        /// 위 돌출. 지금 엔진에 이 셈이 없어 0(미구현 — 위/아래 첨자·글자 위치 의 돌출).
        pub(crate) over_top: i32,
        /// 아래 돌출. 위와 같음 — 0.
        pub(crate) over_bottom: i32,
    }

    /// 줄 기록 하나(`LineRecord::project(&para.line_segs)` 의 한 줄)의 줄 메트릭 덧칸 생산자(줄 높이를 모은 뒤 줄 간격·격자 값을 셈).
    /// - `glyph_h`: 틀 생산자(`line_build.rs` 채운 뒤 메트릭)와 같은 차례 — 글꼴 메트릭 문단은 `word_line_metrics::for_row`
    ///   (그 줄 글자 범위, 필드 자리는 틀과 같이 글리프 없는 표지), 아니면 글자 크기 규칙 `stored_row_metrics`(그 줄 글자 모양
    ///   최대 크기 + 머리표 — 개체를 보지 않음)의 `line_height`. 틀 생산자가 투영 입력(`inline_frame_input`)으로 지은 문단은 원문
    ///   글로 잰다(미검증 — 읽는 곳이 생길 때 대조).
    /// - `grid_top_pad`: `line_spacing::advance`(= `grid::line_cell`)의 `top_extra` — 그리기 `inline_picture_alignment.rs line_top_extra_px`
    ///   의 저장 줄 갈래와 같은 입력(줄 높이·간격·기준선, 구역 격자 `section_grid`, 문단 모양). 문단 모양이 없으면 0.
    /// - `over_top`·`over_bottom`: 0(위 칸 설명).
    #[allow(dead_code)]
    pub(crate) fn record_extras(
        para: &Paragraph,
        styles: &ResolvedStyleSet,
        record: &crate::renderer::line_pieces::LineRecord,
        section_grid: i32,
        dpi: f64,
    ) -> RecordExtras {
        let first = para
            .line_segs
            .iter()
            .position(|seg| seg.text_start == record.text_start && seg.vertical_pos == record.y);
        let rows = first.and_then(|at| para.line_segs.get(at..at + record.pieces.len()));
        let glyph_h = match (first, rows) {
            (Some(at), Some(rows)) => {
                let mut text: Vec<char> = para.text.chars().collect();
                for (position, _) in &para.layout_field_values {
                    if let Some(character) = text.get_mut(*position) {
                        *character = '\u{0015}';
                    }
                }
                let to_char = |utf16: u32| para.char_offsets.partition_point(|&offset| offset < utf16);
                let start = to_char(record.text_start);
                let (end, includes_end) = para
                    .line_segs
                    .get(at + rows.len())
                    .map_or((text.len(), true), |next| (to_char(next.text_start), false));
                word_line_metrics::for_row(para, styles, &text, start..end.max(start), includes_end, dpi)
                    .map(|word| word.height)
                    .or_else(|| stored_row_metrics(para, styles, dpi, rows).map(|metrics| metrics.line_height))
                    .unwrap_or(0)
            }
            _ => 0,
        };
        let grid_top_pad = styles.para_styles.get(para.para_shape_id as usize).map_or(0, |style| {
            use crate::renderer::typeset::paragraph::grid::{LineGridLine, LineGridRule};
            line_spacing::advance(
                LineGridRule::for_paragraph(section_grid, styles.flow_options, Some(style)),
                LineGridLine::of_style(record.box_height, record.spacing, record.baseline, style, dpi),
            )
            .top_extra
        });
        RecordExtras { glyph_h, grid_top_pad, over_top: 0, over_bottom: 0 }
    }
}
