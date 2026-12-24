//! 실제 텍스트 경계에 속한 인라인 개체의 흐름 메트릭 목록.

use super::{
    flow_inline_baseline_hwp, inline_control_size_hwp, inline_control_spacing_height_hwp, Control,
    LineBreakResult, Paragraph, ResolvedStyleSet,
};
use crate::renderer::{hwpunit_to_px, px_to_hwpunit};

// [hwpx-cowork] 2026-11-28 단 K3d-2( — 결과 그대로): 만드는 곳(`flow_inline_controls*`)의 꼴 — `line_breaking.rs` 머리에서 옮김.
/// 글자처럼 취급되는 인라인 제어문의 문단 내 위치와 물리 크기.
///
/// HWP `PARA_TEXT`에는 수식·그림 본문이 보이지 않는 8 UTF-16 단위 제어문자로
/// 들어가므로, visible text만 토큰화하면 제어문이 차지한 폭이 사라진다. 재조판은
/// 그 폭과 높이를 별도로 들고 줄나눔과 line box에 반영해야 한다 .
#[derive(Debug, Clone, Copy)]
pub(super) struct FlowInlineControl {
    pub(super) char_position: usize,
    pub(super) utf16_position: u32,
    pub(super) width_hwp: i32,
    pub(super) height_hwp: i32,
    /// Equation supplies an object-owned baseline for the physical row. Other
    /// inline objects keep the text metrics already selected by the caller.
    pub(super) baseline_distance_hwp: Option<i32>,
    /// Source-owned participation in paragraph line spacing is separate from
    /// the object's occupied height. A larger non-participant must not enlarge it.
    pub(super) spacing_height_hwp: Option<i32>,
}

pub(super) fn flow_inline_controls(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
) -> Vec<FlowInlineControl> {
    match flow_inline_controls_with_storage(para, styles, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

/// 덧말 한 칸의 흐름 메트릭. 한컴 12.30 저장 줄 기준: 위 덧말은 줄 위에 덧말 높이(본말의
/// 절반)를 더하고 기준선을 그만큼 내린다(10pt 본말 → 높이 1500, 기준선 1350). 아래 덧말은
/// 기준선을 두고 줄을 덧말 높이의 약 0.816배 늘인다(10pt → 1408). 줄 간격도 이 높이를 따른다.
pub(super) fn ruby_flow_size(
    para: &Paragraph,
    ruby: &crate::model::control::Ruby,
    utf16_position: u32,
    styles: &ResolvedStyleSet,
) -> Option<(i32, i32, i32)> {
    let host = para
        .char_shapes
        .iter()
        .filter(|shape| shape.start_pos <= utf16_position)
        .max_by_key(|shape| shape.start_pos)
        .or_else(|| para.char_shapes.first())
        .map_or(0, |shape| shape.char_shape_id);
    let composition = crate::renderer::char_overlap::Composition::from_ruby(ruby, styles, host)?;
    let dpi = styles.resolved_dpi.unwrap_or(crate::renderer::DEFAULT_DPI);
    let main_px = styles.char_styles.get(host as usize)?.font_size;
    let main = px_to_hwpunit(main_px, dpi);
    let ratio = if ruby.sz_ratio == 0 {
        0.5
    } else {
        f64::from(ruby.sz_ratio) / 100.0
    };
    let ruby_height = px_to_hwpunit(main_px * ratio, dpi);
    let width = px_to_hwpunit(composition.advance_px(), dpi);
    let baseline = px_to_hwpunit(hwpunit_to_px(main, dpi) * 0.85, dpi);
    Some(if ruby.pos_type == 1 {
        (
            width,
            main + (f64::from(ruby_height) * 0.816).round() as i32,
            baseline,
        )
    } else {
        (width, main + ruby_height, baseline + ruby_height)
    })
}

/// 글자 없이 덧말만 든 문단의 줄 메트릭 `(높이, 기준선)`. 글자 흐름(`flow_inline_controls`)은
/// 글이 있는 문단만 다루므로, 빈 문단 줄도 글자 있는 줄처럼 가장 큰 덧말 높이를 따른다.
pub(super) fn empty_text_ruby_row(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
) -> Option<(i32, i32)> {
    para.controls
        .iter()
        .zip(para.control_utf16_positions())
        .filter_map(|(control, utf16_position)| match control {
            Control::Ruby(ruby) => ruby_flow_size(para, ruby, utf16_position, styles)
                .map(|(_, height, baseline)| (height, baseline)),
            _ => None,
        })
        .max()
}

pub(crate) fn flow_inline_controls_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<Vec<FlowInlineControl>, S::Error> {
    Ok({
        if para.controls.is_empty() {
            return Ok(Vec::new());
        }
        let text_len = para.text.chars().count();
        storage.collect(
            para.controls
                .iter()
                .zip(para.try_control_text_positions(storage)?)
                .zip(para.control_utf16_positions_with_storage(storage)?)
                .filter_map(|((control, char_position), utf16_position)| {
                    // 글자처럼 취급되는 표는 renderer가 control 위치를 기준으로 별도
                    // TextRun/Table 경계를 만든다. 보이지 않는 PARA_TEXT 위치의 다음
                    // 글자 폭에 표 전체 폭을 더하면 HML의 `abc + table + efg`처럼
                    // 기존 경계를 잃는다. #3211의 HWP oracle은 수식·그림 계열의
                    // 재조판 폭을 대상으로 하므로 표는 기존 control 배치 경로에 둔다.
                    if matches!(control, Control::Table(_)) {
                        return None;
                    }
                    if let Control::Ruby(ruby) = control {
                        let (width_hwp, height_hwp, baseline) =
                            ruby_flow_size(para, ruby, utf16_position, styles)?;
                        return (text_len > 0 && char_position <= text_len).then_some(
                            FlowInlineControl {
                                char_position,
                                utf16_position,
                                width_hwp,
                                height_hwp,
                                baseline_distance_hwp: Some(baseline),
                                spacing_height_hwp: Some(height_hwp),
                            },
                        );
                    }
                    let (width_hwp, height_hwp) = inline_control_size_hwp(control)?;
                    let baseline_distance_hwp = flow_inline_baseline_hwp(control, height_hwp);
                    // 마지막 scalar 뒤 개체도 마지막 물리 줄의 높이·기준선을 소유한다.
                    // 빈 텍스트의 퇴화 수식 배정은 기존 전용 경로에 남긴다.
                    (text_len > 0 && char_position <= text_len).then_some(FlowInlineControl {
                        char_position,
                        utf16_position,
                        width_hwp,
                        height_hwp,
                        baseline_distance_hwp,
                        spacing_height_hwp: inline_control_spacing_height_hwp(control, height_hwp),
                    })
                }),
        )?
    })
    .and_then(|mut controls: Vec<FlowInlineControl>| {
        // [hwpx-cowork] 2026-12-01 K9e: 빈 누름틀 안내문은 그 자리에서 글처럼 폭을 차지한다(한/글 2022 화면 조판·재저장 줄 —
        // `composer::click_here_guide`). 높이는 둘레 글자가 정한다 — 폭만 싣는다(`is_width_only`).
        let text_len = para.text.chars().count();
        let dpi = styles.resolved_dpi.unwrap_or(crate::renderer::DEFAULT_DPI);
        for guide in super::super::click_here_guide::empty_click_here_guides(para) {
            if text_len == 0 || guide.char_position > text_len {
                continue;
            }
            storage.push(
                &mut controls,
                FlowInlineControl {
                    char_position: guide.char_position,
                    utf16_position: guide.utf16_position,
                    width_hwp: px_to_hwpunit(super::super::click_here_guide::guide_width_px(&guide, styles), dpi),
                    height_hwp: 0,
                    baseline_distance_hwp: None,
                    spacing_height_hwp: None,
                },
            )?;
        }
        Ok(controls)
    })
}

impl FlowInlineControl {
    /// [hwpx-cowork] 2026-12-01 K9e: 자리표 글자 없이 폭만 싣는 항목(빈 누름틀 안내문). 그 자리의 실제 글자는 그대로 글자다 —
    /// 개체 자리표로 보지 않는다(`carve_height`).
    pub(crate) fn is_width_only(&self) -> bool {
        self.height_hwp == 0 && self.baseline_distance_hwp.is_none() && self.spacing_height_hwp.is_none()
    }
}

/// [hwpx-cowork] 2026-12-01 줄·틀: 본문 각주·미주 표지를 줄 채우기의 폭 항목으로 더한다 — 표지는 글에 들지 않는 조판 부호라
/// 종전 줄 채우기는 폭 0 으로 보고 그 줄에 글자를 더 담았다(그리기는 표지 폭만큼 오른쪽으로 밀어 줄이 넘침). 폭은 그리기와 같은
/// `layout::note_marker_advance_px` 하나, 높이·기준선은 내지 않는다(줄 높이는 글자 몫). 한/글 2022 줄 기록: 사용자 문서
/// mwu2xx1g9127bb 구역 3 문단 74(14줄 ↔ 종전 엔진 13줄)·215(7 ↔ 6), 합성 notew5('가'×28 + 표지 '1)' + 글: 한/글 줄 둘째가 45 에서,
/// 종전 엔진 46 — 표지 없이 한 글자 더).
pub(super) fn push_note_marker_controls<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
    controls: &mut Vec<FlowInlineControl>,
    storage: &S,
) -> Result<(), S::Error> {
    let text_len = para.text.chars().count();
    if text_len == 0
        || !para
            .controls
            .iter()
            .any(|control| matches!(control, Control::Footnote(_) | Control::Endnote(_)))
    {
        return Ok(());
    }
    for (index, (char_position, utf16_position)) in para
        .try_control_text_positions(storage)?
        .into_iter()
        .zip(para.control_utf16_positions_with_storage(storage)?)
        .enumerate()
    {
        if char_position > text_len {
            continue;
        }
        let Some(width) = crate::renderer::layout::note_marker_advance_px(para, styles, index) else {
            continue;
        };
        // 표지는 앞 글자에 붙는다 — 그 글자와 함께 줄 끝에 남고 뒤 글자를 따라 다음 줄로 가지 않는다(한/글 2022 줄 기록 notew5
        // '가'×37 + 표지 + 글: 한/글 둘째 줄 = 표지 뒤, 표지를 뒤 글자에 붙이면 엔진은 표지 앞에서 끊음). 문단 처음 표지는 그 자리.
        storage.push(
            controls,
            FlowInlineControl {
                char_position: char_position.saturating_sub(1),
                utf16_position,
                width_hwp: px_to_hwpunit(width, dpi),
                height_hwp: 0,
                baseline_distance_hwp: None,
                spacing_height_hwp: None,
            },
        )?;
    }
    controls.sort_by_key(|control| control.char_position);
    Ok(())
}

/// [hwpx-cowork] 2026-12-01 줄 시작 2: 결과 글이 빈 상호 참조 필드의 표시 글(`Field::layout_crossref_display` — 대상 표 번호) 폭을
/// 줄 채우기 항목으로 더한다. 그리기(`auto_number_projection::inject_crossref_display_text`)와 같은 글·같은 글자 모양(필드 끝 자리)으로
/// 재고, 뒤 글자에 붙인다(필드 끝 = 뒤 글자 앞). 높이·기준선은 내지 않는다(줄 높이는 글자 몫). 근거: 사용자 문서 mwrkaod594e281
/// 구역 3 문단 54 — `parser::auto_numbers::resolve_crossref_displays` 참조.
pub(super) fn push_crossref_display_controls<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
    controls: &mut Vec<FlowInlineControl>,
    storage: &S,
) -> Result<(), S::Error> {
    let text_len = para.text.chars().count();
    let mut pushed = false;
    for range in &para.field_ranges {
        let Some(Control::Field(field)) = para.controls.get(range.control_idx) else {
            continue;
        };
        let Some(text) = field.layout_crossref_display.as_ref() else {
            continue;
        };
        if range.start_char_idx != range.end_char_idx || range.end_char_idx > text_len || text_len == 0 {
            continue;
        }
        let position = range.end_char_idx;
        let utf16 = para
            .char_offsets
            .get(position)
            .copied()
            .unwrap_or_else(|| para.char_offsets.last().map_or(0, |o| o + 1));
        let style_id = super::find_active_char_shape(&para.char_shapes, utf16);
        let style = crate::renderer::layout::resolved_to_text_style(styles, style_id, 1);
        let width = crate::renderer::layout::estimate_text_width_exact(text, &style);
        storage.push(
            controls,
            FlowInlineControl {
                char_position: position,
                utf16_position: utf16,
                width_hwp: px_to_hwpunit(width, dpi),
                height_hwp: 0,
                baseline_distance_hwp: None,
                spacing_height_hwp: None,
            },
        )?;
        pushed = true;
    }
    if pushed {
        controls.sort_by_key(|control| control.char_position);
    }
    Ok(())
}

/// 종단 개체는 명시적 개행 뒤의 마지막 빈 줄이 소유한다.
/// 개행 앞 줄의 end_idx도 text_len과 같으므로 끝 좌표만으로 고르지 않는다.
pub(super) fn owns_line(
    control: &FlowInlineControl,
    line: &LineBreakResult,
    text_len: usize,
) -> bool {
    (line.start_idx..line.end_idx).contains(&control.char_position)
        || (!line.has_line_break && line.end_idx == text_len && control.char_position == text_len)
}
