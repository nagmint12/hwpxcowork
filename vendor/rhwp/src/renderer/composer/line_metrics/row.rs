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

}
