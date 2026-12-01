//! [hwpx-cowork] 2026-11-27 줄 메트릭-3: 줄 상자 높이 먼저.
//!
//! 줄을 채우기 **전에** 단 폭으로 줄 시작부터 항목을 앞에서부터 쌓아 '이 줄에 들 수 있는 범위'를 정하고, 그 범위 항목 높이의
//! 최댓값을 줄 상자 높이 L 로 낸다. 어울림 깎기(줄 조각 `LayoutFrame::try_carve`)는 이 L 하나로 깎고, 채운 뒤의 줄
//! 메트릭(줄 집계·줄 간격)으로 다시 깎지 않는다. 한/글 2022 값 metric_carve·metric_carvew(`tests/fixtures/layout/
//! probe_objects_metric_carve{,w}_hangul.json`): 22pt 글자가 단 폭 안·첫 조각 밖이면 L = 2200 으로 22520HU 조각을 깎고 그 줄에는 11pt 만,
//! 단 폭 밖이면 L = 1100. 글자처럼 그림 2500 도 같음. 번호 문단 첫 줄은 머리표 높이(기준 크기)가 L 에 든다.
//!
//!
//!
//! 이 공급자는 '옛 경로 넘김'을 만들지 않는다 — 늘 값을 낸다.

use super::{BreakToken, FlowInlineControl};
use crate::model::paragraph::Paragraph;
use crate::model::style::HeadType;
use crate::renderer::style_resolver::{ResolvedParaStyle, ResolvedStyleSet};
use crate::renderer::typeset::paragraph::grid::mul_div;
use crate::renderer::HWPUNIT_PER_INCH;

pub(super) struct LineBoxInput<'a> {
    pub para: &'a Paragraph,
    pub para_style: Option<&'a ResolvedParaStyle>,
    pub styles: &'a ResolvedStyleSet,
    pub text: &'a [char],
    pub tokens: &'a [BreakToken],
    pub inline_controls: &'a [FlowInlineControl],
    pub letter_spacing_px: &'a [f64],
    /// 줄 시작 글자(문자 색인).
    pub start: usize,
    /// 문단의 첫 물리 줄(머리표 몫을 셈하는 줄).
    pub first_line: bool,
    /// 머리표 폭(px) — `list_marker_breaker_box` 와 같은 값(높이는 `heading_height_hu` 가 머리표 높이 대로 따로 셈).
    pub marker_width_px: f64,
    /// 문단 여백 안 가로 폭(HU) — 단 폭은 여기에 문단 왼·오른 여백을 더해 되찾는다(= 단 폭).
    pub frame_width_hwp: i32,
    /// 글자 토큰 뒤 문단 끝에 놓인 글자처럼 개체(`FlowInlineControl` 에 들지 않은 것 — 글 없는 문단의 그림·표)의 차지 높이 최댓값(HU,
    /// 없으면 0). 한/글은 이것도 차지 높이를 항목 높이로 센다.
    pub terminal_object_height_hwp: i32,
    pub dpi: f64,
}

fn hu(px: f64, dpi: f64) -> i32 {
    (px * HWPUNIT_PER_INCH / dpi).round() as i32
}

///
fn overflow_whitespace(ch: char) -> bool {
    matches!(ch, ' ' | '\u{3000}' | '\r' | '\n' | '\t' | '\u{1f}') || ('\u{2000}'..='\u{200b}').contains(&ch)
}

/// 항목 하나의 높이·기준점(HU) — item_metrics(간격 몫 없음). 글꼴 메트릭 문단이면 항목 공급자, 아니면 기준 크기·85%.
fn item_metrics(input: &LineBoxInput<'_>, style_id: Option<u32>, glyph: Option<char>) -> (i32, i32) {
    let Some(id) = style_id else { return (0, 0) };
    if let Some(found) = super::text_item_metrics(input.para, input.styles, id, glyph, input.dpi) {
        return found;
    }
    let size = input
        .styles
        .char_styles
        .get(id as usize)
        .map_or(0, |style| hu(style.font_size, input.dpi));
    (size, mul_div(size, 85, 100))
}

/// 글자 색인마다 전진폭(px) — 토큰 폭(자간 포함). 글자처럼 개체는 그 개체의 차지 폭.
/// (자간 덧폭을 더한 전진폭, 덧폭을 뺀 폭) — 줄 상자 높이를 정할 때 쓰는 폭과 덧폭. 공백 합은 덧폭을 뺀 폭만 더한다.
fn advances(input: &LineBoxInput<'_>) -> (Vec<f64>, Vec<f64>) {
    let mut out = vec![0.0; input.text.len()];
    let mut put = |index: usize, width: f64| {
        if let Some(slot) = out.get_mut(index) {
            *slot = width;
        }
    };
    for token in input.tokens {
        match token {
            BreakToken::Text { start_idx, end_idx, base_width, char_widths, .. } => {
                let count = end_idx.saturating_sub(*start_idx);
                if char_widths.len() == count {
                    for (offset, width) in char_widths.iter().enumerate() {
                        put(start_idx + offset, *width);
                    }
                } else if count > 0 {
                    for offset in 0..count {
                        put(start_idx + offset, base_width / count as f64);
                    }
                }
            }
            BreakToken::Space { idx, width, .. } => put(*idx, *width),
            BreakToken::Tab { .. } | BreakToken::LineBreak { .. } | BreakToken::DiscretionaryHyphen { .. } => {}
        }
    }
    let base = out.clone();
    for (index, slot) in out.iter_mut().enumerate() {
        *slot += input.letter_spacing_px.get(index).copied().unwrap_or(0.0);
    }
    for control in input.inline_controls {
        let width = control.width_hwp as f64 * input.dpi / HWPUNIT_PER_INCH;
        if let Some(slot) = out.get_mut(control.char_position) {
            // [hwpx-cowork] 2026-12-01 K9e: 폭만 싣는 항목(빈 누름틀 안내문)은 그 자리 글자 앞에 더해진다.
            if control.is_width_only() {
                *slot += width;
            } else {
                *slot = slot.max(width);
            }
        }
    }
    (out, base)
}

/// 머리표 높이: 머리표 높이 — `list_marker_metrics::heading_font_size_px` 한 곳(줄 집계와 같은 값, 번호 문단만 머리표 높이 규칙).
fn heading_height_hu(input: &LineBoxInput<'_>) -> i32 {
    super::list_marker_metrics::heading_font_size_px(input.para, input.styles).map_or(0, |size| hu(size, input.dpi))
}

/// 줄 상자 높이 L(HU, 1 이상).
pub(super) fn line_box_height_hwp(input: &LineBoxInput<'_>) -> i32 {
    let para = input.para;
    let flow = input.styles.flow_options;
    let has_head = input.para_style.is_some_and(|style| style.head_type != HeadType::None);
    let object_at = |index: usize| {
        input.inline_controls.iter().find(|control| control.char_position == index && !control.is_width_only())
    };
    let end_style = || {
        let utf16 = para.char_count.saturating_sub(1);
        super::find_active_char_shape(&para.char_shapes, utf16)
    };

    // 빠른 길: 글자 모양 구간 하나·머리표/fontLineHeight 없음·adjustLineheightToFont 끔이고 줄 시작 뒤에
    // 글자처럼 개체가 없으면 위치 0 글자 모양의 기준 크기. 폭을 재지 않는다(metric_carve `carve-small` — L = 1100).
    if para.char_shapes.len() == 1
        && !has_head
        && !input.para_style.is_some_and(|style| style.font_line_height)
        && !flow.adjust_lineheight_to_font
        && !input.inline_controls.iter().any(|control| control.char_position >= input.start)
        // [hwpx-cowork] 2026-11-28: 문단 끝 글자처럼 개체도 훑기에 걸려 느린 길로.
        && input.terminal_object_height_hwp <= 0
    {
        let id = para.char_shapes[0].char_shape_id;
        let size = input.styles.char_styles.get(id as usize).map_or(0, |style| hu(style.font_size, input.dpi));
        return size.max(1);
    }

    // 가용 폭 W = 단 폭(문단 여백·들여쓰기를 빼지 않음). 격자에 맞춘 문단 폭은 다루지 않는다.
    let margins = input.para_style.map_or(0, |style| hu(style.margin_left, input.dpi) + hu(style.margin_right, input.dpi));
    let column_px = f64::from(input.frame_width_hwp.saturating_add(margins)) * input.dpi / HWPUNIT_PER_INCH;
    let condense = input.para_style.map_or(0, |style| style.condense_min_space) as f64;
    // lineWrap 이 SQUEEZE 이면 폭으로 끊지 않는다.
    let squeeze = input.para_style.is_some_and(|style| style.line_wrap_squeeze);
    let (widths, base_widths) = advances(input);

    // 머리표 첫 줄은 머리표 폭·높이에서 시작. 높이 = `heading_font_size_px`(번호 문단은 머리표 높이 — 머리 글자 모양 −1 이면 문단
    // 끝 글자, 글머리표는 고치기 전 길: 미실측). 한/글 2022 값 metric_carve `carve-heading-bigtail`: 번호 글자 모양 −1, 끝 글자 22pt
    // → 첫 줄 L = 2200(항목 최대 1100).
    let (mut x, mut height) = if input.first_line && has_head {
        (input.marker_width_px, heading_height_hu(input))
    } else {
        (0.0, 0)
    };
    let (mut text_height, mut text_baseline) = (0, 0);
    let mut spaces = 0.0;
    let mut placed = false;
    let mut reached_end = true;
    for index in input.start..input.text.len() {
        let ch = input.text[index];
        let style_id = para.char_shape_id_at(index);
        let (item_height, item_baseline, glyph) = if let Some(control) = object_at(index) {
            // 글자처럼 개체는 차지 상자 높이가 항목 H.
            (control.height_hwp, 0, false)
        } else if ch.is_control() || ch == '\u{fffc}' {
            let (h, b) = item_metrics(input, style_id, None);
            (h, b, false)
        } else {
            let (h, b) = item_metrics(input, style_id, Some(ch));
            (h, b, true)
        };
        let mut width = widths[index];
        if ch == '\t' {
            width = 0.0;
            spaces = 0.0;
        }
        if ch == ' ' || ch == '\u{3000}' {
            // 공백 합은 자간 덧폭을 뺀 폭(덧폭은 더하지 않음).
            spaces += base_widths[index];
        }
        // 한도 = W + 공백 최소 % × 공백 합. 넣은 항목이 있고 줄 시작 뒤이며 넘치면 끊는다 — 공백류는 넘쳐도 넣고,
        // 한도 안에서 시작한 마침표류는 doNotAlignLastPeriod(호환 bit21)면 넣는다.
        let limit = column_px + condense * spaces / 100.0;
        let overflows = limit + 0.01 < x + width;
        let hanging = !(limit + 0.01 < x) && flow.do_not_align_last_period && matches!(ch, '.' | ',' | '?' | '!');
        if !squeeze && placed && index > input.start && overflows && !hanging && !overflow_whitespace(ch) {
            reached_end = false;
            break;
        }
        // 넣은 항목 표지는 글자·개체만, X·줄 H 갱신은 모든 항목.
        placed |= glyph || object_at(index).is_some();
        x += width;
        height = height.max(item_height);
        if glyph {
            text_height = text_height.max(item_height);
            text_baseline = text_baseline.max(item_baseline);
        }
    }
    // 문단 끝 CR 도 항목이다(폭 0, 공백류 — 문단 끝 글자까지 항목으로 센다).
    if reached_end {
        // 문단 끝 글자처럼 개체(글 없는 문단의 그림·표)의 차지 높이도 항목 H — 종전 고리가 채운 뒤 다시 깎아 닿던 값.
        height = height.max(input.terminal_object_height_hwp);
        height = height.max(item_metrics(input, Some(end_style()), None).0);
    }
    // adjustBaselineOfObjectToBottom(호환 OBJECT bit8)이고 글자만 최대 H < 줄 H 이면 글자 디센트를 더한다.
    if flow.bottom_object_baseline && text_height > 0 && text_height < height {
        height = height.saturating_add(text_height - text_baseline);
    }
    height.max(1)
}
