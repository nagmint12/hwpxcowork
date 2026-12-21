//! [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 단 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`·`struct`·`const`→`pub(super) …`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체 칸·고유 impl 메서드 → `pub(super)`, 몸통의 `super::` 이어짐마다 `super::` 하나를 더 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// [hwpx-cowork] upstream v0.9.2 #9518(+ v0.9.1 #8773): 글자 앞(0번 자리)에 놓인 개체 가운데 원시 흐름에서
/// 폭 0 줄 내용 표지가 앞선 개체. 그 뒤 남은 폭에 들지 않는 개체가 오면 한/글은 표지만 담은 첫 줄(글자 높이)을
/// 두고 개체를 다음 줄에서 시작한다. 한/글 2022 `bookmark_led_wide_table`(책갈피 + 단보다 넓은 TAC 표 + ' ')·
/// `field_led_wide_table`(필드 시작 + 표 + 필드 끝 + ' '): pi5 줄 2개 — 줄 0 표지(높이 1100), 줄 1 표(14816).
/// 표지는 한/글로 확인한 것만 — 우리 폭 0 줄 항목 목록(`control_is_zero_width_line_item` — mwoip tallline·tallline2,
/// 찾아보기 표지)과 필드 시작. 앞에 표지가 없거나 구역·단 정의만 있으면 개체는 첫 줄에 남는다(그 목록에 없다).
fn marker_led_leading_control(
    para: &Paragraph,
    occupied_controls: &[(usize, u32, i32, i32)],
) -> Option<(usize, u32, i32, i32)> {
    let mut leading = occupied_controls
        .iter()
        .copied()
        .filter(|(position, _, _, _)| *position == 0);
    let candidate = leading.next()?;
    if leading.next().is_some() {
        return None;
    }
    let marker_before = para
        .controls
        .iter()
        .zip(para.control_utf16_positions())
        .any(|(control, start)| {
            start < candidate.1
                && (matches!(control, Control::Field(_))
                    || crate::renderer::composer::control_is_zero_width_line_item(control))
        });
    marker_before.then_some(candidate)
}

/// 본문 뒤 남은 폭에 놓이지 않는 inline control은 별도 physical line을 가진다.
///
/// 종전 cell reflow는 text token만 줄바꿈한 뒤 첫 LineSeg를 표 높이만큼 키웠다.
/// 그 결과 분할로 폭이 좁아진 셀에서 `text + inline object`가 한 줄로 합쳐졌다.
/// 한컴은 control 위치부터 object 전용 LineSeg를 만들어 다음 physical line으로 보낸다
/// (#4138: 1×2 split 뒤 nested table/picture host). control 자체가 셀 폭을 넘거나,
/// control 앞의 실제 text 폭과 합쳐 현재 줄의 폭을 넘는 경우만 대상으로 한다.
/// 같은 줄에 들어가는 작은 object와 복수 control 문단의 기존 reflow는 건드리지 않는다.
///
/// 돌려주는 값은 (개체 글자 위치, 개체 원시 위치, 개체 줄 높이, 뒤 글자를 다음 줄로 넘기는지)다.
pub(super) fn inline_control_requires_own_line(
    para: &Paragraph,
    occupied_controls: &[(usize, u32, i32, i32)],
    text_chars: &[char],
    line_breaks: &[LineBreakResult],
    available_width_px: f64,
    indent_px: f64,
    reflow_is_first_line: bool,
    styles: &ResolvedStyleSet,
    space_metric: SpaceMetric,
) -> Option<(usize, u32, i32, bool)> {
    let text_len = para.text.chars().count();
    // [hwpx-cowork] 2026-12-19 문단 맨 앞 개체 뒤 첫 항목이 옆에 들지 않는 꼴을 먼저 본다(`leading_control_suffix_row`).
    if let Some(leading) = leading_control_suffix_row(
        para,
        occupied_controls,
        text_chars,
        line_breaks,
        available_width_px,
        indent_px,
        styles,
        space_metric,
    ) {
        return Some(leading);
    }
    let mut candidates = occupied_controls
        .iter()
        .copied()
        .filter(|(position, _, _, _)| *position > 0 && *position <= text_len);
    let (position, utf16_start, control_width, height) = match candidates.next() {
        Some(candidate) => {
            // 여러 inline control은 일반 placement가 순서를 보존해야 하므로 이 좁은
            // single-control 계약 밖이다.
            if candidates.next().is_some() {
                return None;
            }
            candidate
        }
        // [hwpx-cowork] upstream v0.9.2 #9518(+ v0.9.1 #8773): 글자 앞(0번 자리) 개체라도 원시 흐름에서
        // 줄 내용 표지가 앞서면 아래 폭 판정을 받는다.
        None => marker_led_leading_control(para, occupied_controls)?,
    };

    // 같은 text offset에서 새 줄이 시작되면 control은 그 줄의 선두에 놓인다.
    // 그렇지 않으면 control 직전 text가 실제로 속한 줄을 선택한다. 마지막 글자
    // 뒤의 control은 마지막 text line에 속한다.
    let (line_idx, line) = line_breaks
        .iter()
        .enumerate()
        .find(|(_, line)| line.start_idx == position)
        .or_else(|| {
            line_breaks
                .iter()
                .enumerate()
                .rfind(|(_, line)| line.start_idx < position && position <= line.end_idx)
        })?;
    let is_first_line = reflow_is_first_line && line_idx == 0;
    let available_hwp = if indent_px > 0.0 && is_first_line {
        to_hwp((available_width_px - indent_px).max(1.0))
    } else if indent_px < 0.0 && !is_first_line {
        to_hwp((available_width_px + indent_px).max(1.0))
    } else {
        to_hwp(available_width_px)
    };
    let font_space = super::super::punctuation_slots::font_space_context(
        text_chars, &para.char_offsets, &para.char_shapes, styles,
    );
    let scope = ParagraphMetricScope::new(text_chars, styles)
        .with_space_metric(space_metric)
        .with_literal_figure_spaces(&para.literal_figure_spaces)
        .with_font_space_context(&font_space);
    let width_of = |range: Range<usize>| {
        let text: String = text_chars[range.clone()].iter().collect();
        to_hwp(measure_token_width(
            &scope,
            &text,
            range.start,
            &para.char_offsets,
            &para.char_shapes,
            styles,
            0,
            &[],
        ))
    };
    let prefix_width = width_of(line.start_idx..position);

    let tolerance_hwp = line_break_tolerance_hwp(available_hwp);
    if control_width <= available_hwp + tolerance_hwp
        && prefix_width + control_width <= available_hwp + tolerance_hwp
    {
        return None;
    }
    // 개체 줄은 첫 줄이 아니다. 개체 옆에 들어가지 않는 뒤 글자는 개체 줄 다음 줄에서
    // 시작한다. 줄 끝 공백은 줄을 넘기지 않는다.
    let row_hwp = if indent_px < 0.0 {
        to_hwp((available_width_px + indent_px).max(1.0))
    } else {
        to_hwp(available_width_px)
    };
    let suffix_end = (position..line.end_idx)
        .rfind(|&i| !text_chars[i].is_whitespace())
        .map_or(position, |i| i + 1);
    let suffix_row = suffix_end > position
        && control_width + width_of(position..suffix_end)
            > row_hwp + line_break_tolerance_hwp(row_hwp);
    Some((position, utf16_start, height, suffix_row))
}

/// [hwpx-cowork] 2026-12-19 문단 맨 앞(0번 자리, 앞선 표지 없음) 글자처럼 개체 하나 뒤의 글이 그 개체 옆 남은 폭에 한 글자도 들지 않으면
/// 개체 줄 다음 줄에서 시작한다 — 개체는 줄 첫 항목이라 넘쳐도 그 줄에 남고(조각 하나 채우기 첫 항목 수용), 뒤 글은 폭 판정을 받는다. 종전에는 0번 자리
/// 개체를 이 판정에서 빼, 글 줄 나눔이 개체 폭을 보지 않아 개체와 뒤 글이 한 줄(개체 높이)로 합쳐졌다. 저장 줄이 없는 문단만(실측 범위).
/// 한/글 2022 재저장 말뭉치 24-1 2단계 s4/p107([글자처럼 표 47903 + 바깥 282 = 48185][글 '2. 임금 및 근로시간'], 단 48188): 줄 0 = 표
/// (textpos 0, 2622), 줄 1 = 글(textpos 8, 1500) — 쪽 끝에서 표 줄은 앞 쪽, 글 줄은 다음 쪽. 시험지 e2tablead 가 표 폭·뒤 글 길이를 바꿔 잰다.
#[allow(clippy::too_many_arguments)]
fn leading_control_suffix_row(
    para: &Paragraph,
    occupied_controls: &[(usize, u32, i32, i32)],
    text_chars: &[char],
    line_breaks: &[LineBreakResult],
    available_width_px: f64,
    indent_px: f64,
    styles: &ResolvedStyleSet,
    space_metric: SpaceMetric,
) -> Option<(usize, u32, i32, bool)> {
    if !crate::renderer::para_has_no_stored_line_segs(para) {
        return None;
    }
    // 첫 항목 = 0번 자리의 첫 개체(제어 차례). 그 뒤 첫 항목 = 같은 0번 자리의 다음 개체(그 차지 폭), 없으면 뒤 글의 첫 글자.
    let Some(&(0, utf16_start, control_width, height)) = occupied_controls.first() else {
        return None;
    };
    let line = line_breaks.first().filter(|line| line.start_idx == 0)?;
    // 한/글 2022 실측 e2objrun or-tblwide-pics([표 42000][그림 3000][빈칸][그림], 단 42520): 줄 0 = 표, 줄 1 = 그림·빈칸·그림(textpos 8),
    // 말뭉치 04-1 2단계 p23([표 47697 + 566][그림 6780][' '][그림 8950], 단 48188): 줄 0 표 6826·132, 줄 1 그림 3163(textpos 8).
    if let Some(&(0, _, next_width, _)) = occupied_controls.get(1) {
        let row_hwp = if indent_px > 0.0 {
            to_hwp((available_width_px - indent_px).max(1.0))
        } else {
            to_hwp(available_width_px)
        };
        return (control_width + next_width > row_hwp + line_break_tolerance_hwp(row_hwp))
            .then_some((0, utf16_start, height, true));
    }
    if occupied_controls.len() != 1 {
        return None;
    }
    // 0번 자리 개체는 첫 줄의 첫 항목 — 들여쓰기는 첫 줄 몫이다.
    let row_hwp = if indent_px > 0.0 {
        to_hwp((available_width_px - indent_px).max(1.0))
    } else {
        to_hwp(available_width_px)
    };
    // 판정 단위는 뒤 글의 첫 글자 하나 — 그 글자도 개체 옆에 들지 않을 때만(옆에 들 자리가 없으면 글 전체가 다음 줄에서 시작하고, 그
    // 줄 나눔은 지금 줄 나눔(온 폭) 그대로다). 첫 글자가 들면 옆 자리에 글을 채우는 줄 나눔이 따로 필요해 이 판정은 손대지 않는다(미실측).
    let Some(first) = (0..line.end_idx).find(|&i| !text_chars[i].is_whitespace()) else {
        return None;
    };
    let suffix_end = first + 1;
    let font_space = super::super::punctuation_slots::font_space_context(
        text_chars, &para.char_offsets, &para.char_shapes, styles,
    );
    let scope = ParagraphMetricScope::new(text_chars, styles)
        .with_space_metric(space_metric)
        .with_literal_figure_spaces(&para.literal_figure_spaces)
        .with_font_space_context(&font_space);
    let text: String = text_chars[0..suffix_end].iter().collect();
    let suffix_width = to_hwp(measure_token_width(
        &scope,
        &text,
        0,
        &para.char_offsets,
        &para.char_shapes,
        styles,
        0,
        &[],
    ));
    (control_width + suffix_width > row_hwp + line_break_tolerance_hwp(row_hwp))
        .then_some((0, utf16_start, height, true))
}

pub(super) fn char_index_to_utf16_offset(para: &Paragraph, char_index: usize) -> u32 {
    if let Some(offset) = para.char_offsets.get(char_index) {
        return *offset;
    }

    // char_offsets에는 visible text 앞의 control stream gap도 반영된다. 따라서
    // 끝의 빈 physical line(예: trailing Shift+Enter)을 단순 text 길이로 매핑하면
    // SectionDef/ColumnDef가 앞선 문단에서 21이어야 할 start가 5로 되돌아간다.
    // 마지막 visible char의 실제 stream offset을 기준으로 종단을 계산한다.
    // 탭은 한 scalar지만 PARA_TEXT에서 8유닛이다. 한 유닛만 더하면 문단 끝 뒤 줄 조각이
    // 탭 제어 문자 가운데서 시작하고, 한/글은 그 저장본을 손상된 문서로 보고 열지 않는다.
    para.char_offsets
        .last()
        .zip(para.text.chars().last())
        .map(|(offset, ch)| *offset + Paragraph::char_stream_len(ch))
        .unwrap_or_else(|| {
            // 합성 문단처럼 char_offsets가 비어 있으면 char_index(Unicode scalar
            // index)를 UTF-16 code-unit 위치로 직접 환산한다. 단순 `as u32`는
            // 보충 평면 문자를 1 unit으로 세어 후행 줄의 start를 당긴다.
            para.text
                .chars()
                .take(char_index)
                .map(Paragraph::char_stream_len)
                .sum()
        })
}

/// A physical line begins before the inline objects owned by its first scalar.
/// Visible character offsets point after their control gaps; publishing that
/// offset would leave a leading equation/picture owned by the preceding line.
pub(super) fn line_start_utf16_offset(
    para: &Paragraph,
    char_index: usize,
    inline_controls: &[FlowInlineControl],
) -> u32 {
    // 개체 투영 입력(`inline_frame_input`)은 개체를 원시 위치의 U+FFFC 한 scalar로 싣는다.
    // 그 자리표가 문단의 마지막 scalar면 문단 끝은 개체 제어 문자 8유닛 뒤다.
    let end = (char_index > 0 && char_index == para.char_offsets.len())
        .then(|| para.char_offsets[char_index - 1])
        .filter(|&raw| {
            inline_controls.iter().any(|control| {
                control.char_position == char_index - 1 && control.utf16_position == raw
            })
        })
        .map_or_else(
            || char_index_to_utf16_offset(para, char_index),
            |raw| raw + CTRL_CHAR_CODE_UNITS,
        );
    // [hwpx-cowork] 2026-11-30 K9e(rewind (a)): 강제 줄 바꿈 바로 뒤 줄은 그 줄 바꿈 부호 바로 뒤에서 시작한다 — 그 사이의 떠 있는
    // 개체 부호(8유닛)도 이 줄 것이다. 한/글 2022 줄 기록 probe_objects_object-s2_reflow 문단 394·425·456·487(두 줄 바꿈 뒤 그림, 셋째
    // 줄 앞): 줄 시작 0·13·26·47(그림 부호 26..34 가 셋째 줄) — 종전 엔진 0·13·34·47 이라 그림 앵커 줄이 둘째 줄로 읽혔다(줄 오프셋
    // 1980 ↔ 한/글 3960). 글자처럼 개체는 위의 `inline_controls` 가 이미 당긴다(같은 규칙의 한 경우).
    let after_break = char_index
        .checked_sub(1)
        .and_then(|prev| {
            let ch = para.text.chars().nth(prev).filter(|ch| *ch == '\n')?;
            para.char_offsets.get(prev).map(|offset| offset + Paragraph::char_stream_len(ch))
        })
        .unwrap_or(end);
    inline_controls
        .iter()
        .filter(|control| control.char_position == char_index)
        .map(|control| control.utf16_position)
        .fold(end.min(after_break), u32::min)
}
