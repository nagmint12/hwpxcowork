//! [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 단 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`·`struct`·`const`→`pub(super) …`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체 칸·고유 impl 메서드 → `pub(super)`, 몸통의 `super::` 이어짐마다 `super::` 하나를 더 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// [#7490] 새로 조판한 줄에 한글처럼 `TAG_INDENTATION`(bit 20)을 단다.
///
/// 들여쓰기는 첫 줄에, 내어쓰기는 둘째 줄부터 적용된다(한글 저장본의 줄별 기록과
/// 같다). 렌더러는 이 비트가 꺼진 저장 줄에 들여쓰기를 얹지 않으므로, 비운 채
/// 발행하면 편집한 문단의 들여쓰기·내어쓰기가 그려지지 않는다.
///
/// 기준은 문단 모양의 `indent` 다. 렌더러가 비트를 보고 얹는 값이 이것이므로, 조판용
/// 지역 `indent_px` 를 넘겨받지 않는다. 한글 기록(`stored`, 조판 전 저장 줄)이 이 규칙과
/// 다르면 기록을 따른다.
/// - 들여쓰기가 있는데 저장 줄의 비트가 모두 꺼져 있으면, 한글이 이 문단에 들여쓰기를
///   적용하지 않은 것이다(#6190 표본). 새 줄도 끈다. 내어쓰기는 둘째 줄이 있어야 이
///   기록을 읽는다. 들여쓰기를 바꾼 문단은 [`restamp_indentation`] 이 기록을 먼저 고친다.
/// - 들여쓰기가 0 인 문단 머리(글머리표·번호·개요) 문단은 한글이 둘째 줄부터 비트를
///   켠다. 저장 줄의 둘째 줄 이후 비트를 잇는다.
pub(super) fn mark_indented_lines(
    lines: &mut [LineSeg],
    first_line_index: usize,
    para_style: Option<&ResolvedParaStyle>,
    stored: &[LineSeg],
    line_width_hwp: i32,
) {
    stamp_indentation(
        lines,
        first_line_index,
        reflow_indentation_pattern(para_style, stored, line_width_hwp),
    );
    stamp_paragraph_head(lines, first_line_index, para_style);
}

/// 새로 조판한 줄에 한글처럼 `TAG_PARAGRAPH_HEAD`(bit 21)를 단다.
///
/// 한/글(12.30 Mac)은 문단 머리(글머리표·그림 글머리표·번호·개요)가 있는 문단의 첫 줄에만
/// 이 비트를 켜고, 둘째 줄 이후와 머리를 끈 문단에서는 끈다(HWP `PARA_LINE_SEG`·HWPX
/// `flags` 모두). 비트가 꺼진 글머리표 문단은 한/글이 글머리표를 그리지 않는다.
pub(super) fn stamp_paragraph_head(
    lines: &mut [LineSeg],
    first_line_index: usize,
    para_style: Option<&ResolvedParaStyle>,
) {
    let head = paragraph_has_head(para_style);
    for (line_index, line) in (first_line_index..).zip(lines.iter_mut()) {
        if head && line_index == 0 {
            line.tag |= LineSeg::TAG_PARAGRAPH_HEAD;
        } else {
            line.tag &= !LineSeg::TAG_PARAGRAPH_HEAD;
        }
    }
}

pub(super) fn paragraph_has_head(para_style: Option<&ResolvedParaStyle>) -> bool {
    para_style.is_some_and(|style| style.head_type != HeadType::None)
}

/// 재조판이 발행할 줄별 들여쓰기 기록. 개체의 줄 폭 판정도 같은 기록을 소비한다.
///
/// [#7816] 줄 폭(`line_width_hwp`, 문단 여백을 뺀 상자)에서 들여쓰기를 빼고 남는 폭이
/// 모자라면([`indent_leaves_line_room_hwp`]) 들여쓰기를 버린다. 한/글 저장 줄의 기록이
/// 있으면 그 기록이 같은 판정의 결과이므로 먼저 따른다.
pub(super) fn reflow_indentation_pattern(
    para_style: Option<&ResolvedParaStyle>,
    stored: &[LineSeg],
    line_width_hwp: i32,
) -> (bool, bool) {
    let indent = para_style.map_or(0.0, |style| style.indent);
    let indented = |line: &LineSeg| line.tag & LineSeg::TAG_INDENTATION != 0;
    let hancom_record = !stored.is_empty()
        && stored
            .iter()
            .all(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0);
    if hancom_record
        && (indent > 0.0 || (indent < 0.0 && stored.len() > 1))
        && !stored.iter().any(indented)
    {
        (false, false)
    } else if indent == 0.0 && para_style.is_some_and(|style| style.head_type != HeadType::None) {
        (false, hancom_record && stored.iter().skip(1).any(indented))
    } else if !indent_leaves_line_room_hwp(to_hwp(indent), line_width_hwp) {
        (false, false)
    } else {
        (indent > 0.0, indent < 0.0)
    }
}

/// [#7490] 문단 모양이 바뀌어 들여쓰기가 달라졌으면 저장 줄의 bit 20 을 새 들여쓰기로
/// 다시 단다.
///
/// 저장 줄의 비트는 그 줄을 조판할 때의 들여쓰기 기록이다. 옛 기록(모두 꺼짐)을 두면
/// 다음 재조판이 이를 "들여쓰기를 적용하지 않은 문단"으로 읽어 새 들여쓰기를 버린다.
pub(crate) fn restamp_indentation(lines: &mut [LineSeg], old_indent: i32, new_indent: i32) {
    if old_indent != new_indent {
        stamp_indentation(lines, 0, (new_indent > 0, new_indent < 0));
    }
}

/// 첫 줄과 둘째 줄 이후에 각각 bit 20 을 켜거나 끈다.
pub(super) fn stamp_indentation(lines: &mut [LineSeg], first_line_index: usize, (first, rest): (bool, bool)) {
    for (line_index, line) in (first_line_index..).zip(lines.iter_mut()) {
        if (line_index == 0 && first) || (line_index > 0 && rest) {
            line.tag |= LineSeg::TAG_INDENTATION;
        } else {
            line.tag &= !LineSeg::TAG_INDENTATION;
        }
    }
}

pub(super) fn apply_resolved_field_tokens(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    inline: &[FlowInlineControl],
    tokens: &mut Vec<BreakToken>,
) {
    match apply_resolved_field_tokens_with_storage(
        para,
        styles,
        inline,
        tokens,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(super) fn apply_resolved_field_tokens_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    inline: &[FlowInlineControl],
    tokens: &mut Vec<BreakToken>,
    storage: &S,
) -> Result<(), S::Error> {
    {
        if para.layout_field_values.is_empty() {
            return Ok(());
        }
        let mut resolved = Vec::new();
        for token in tokens.drain(..) {
            let field = match &token {
                BreakToken::Space { idx, .. } => Some(*idx),
                BreakToken::Text {
                    start_idx, end_idx, ..
                } if *end_idx == *start_idx + 1 => Some(*start_idx),
                _ => None,
            }
            .and_then(|position| {
                super::super::resolved_fields::token_width(para, position, styles).map(|(width, size)| {
                    (
                        position,
                        width + inline_width_px_at(inline, position, styles),
                        size,
                    )
                })
            });
            if let Some((position, width, size)) = field {
                storage.push(
                    &mut resolved,
                    BreakToken::Text {
                        start_idx: position,
                        end_idx: position + 1,
                        base_width: width,
                        width,
                        max_font_size: size,
                        base_char_widths: storage.collect([width])?,
                        char_widths: storage.collect([width])?,
                    },
                )?;
            } else {
                storage.push(&mut resolved, token)?;
            }
        }
        *tokens = resolved;
    };
    Ok(())
}

/// [hwpx-cowork] 자동 번호(표·그림·수식 번호 등)는 원문 자리표 한 칸(HWPX 파서는 `' '`)으로 토큰화되지만
/// 그려지는 것은 번호 글자다(`auto_number_projection` 이 같은 자리에 표시 문자열을 투영한다). 한/글은 줄 끝을 그 번호
/// 글자 폭으로 잰다 — 2026-11-16 한/글 2022 COM 캡션 시험(`artifacts/pagefix-20261116/capnum-probe.mjs`: 표 캡션
/// "[표 <번호>] 글…" 의 상자를 번호를 글자로 쓴 자연 폭보다 d HU 좁힘, 한 자리·두 자리 × d −800~+400): 한/글은 정확히
/// 그 자연 폭이 상자를 넘을 때(d > 0, 두 자리는 d = 0 부터) 두 줄로 나눴다. 종전 엔진은 자리표를 공백 폭으로 재어
/// 한 자리는 +400, 두 자리는 끝내 나누지 않았다(표준서식 생성 보고서 [그림 16] 캡션이 한 줄 → 그림 줄이 1,980HU 낮아
/// 뒤 쪽이 모두 하나씩 당겨짐). 공백 토큰을 표시 문자열 폭의 나눌 수 없는 글자 토큰으로 바꾼다. 쪽 번호·총 쪽수는 쪽
/// 계획 뒤에 정해지므로(`resolved_fields`) 대상이 아니고, 위 첨자 번호(각주 표지)도 종전대로 둔다.
pub(super) fn apply_auto_number_tokens_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    inline: &[FlowInlineControl],
    tokens: &mut [BreakToken],
    storage: &S,
) -> Result<(), S::Error> {
    if !para
        .controls
        .iter()
        .any(|control| matches!(control, Control::AutoNumber(_)))
    {
        return Ok(());
    }
    let sources = para.control_source_positions();
    let mut widths = Vec::new();
    for (index, control) in para.controls.iter().enumerate() {
        let Control::AutoNumber(number) = control else {
            continue;
        };
        if number.superscript
            || matches!(
                number.number_type,
                crate::model::control::AutoNumberType::Page
                    | crate::model::control::AutoNumberType::TotalPage
            )
        {
            continue;
        }
        let Some(source) = sources.get(index).filter(|source| source.owns_char) else {
            continue;
        };
        let style_id = find_active_char_shape(&para.char_shapes, source.utf16);
        let label = super::super::auto_number_projection::label(number);
        let mut width = 0.0;
        for ch in label.chars() {
            let style = crate::renderer::layout::resolved_to_text_style(
                styles,
                style_id,
                crate::renderer::style_resolver::detect_lang_category(ch),
            );
            let mut bytes = [0u8; 4];
            width += estimate_text_width_unrounded(ch.encode_utf8(&mut bytes), &style);
        }
        storage.push(
            &mut widths,
            (
                source.char_index,
                width + inline_width_px_at(inline, source.char_index, styles),
                token_line_font_size(styles, style_id),
            ),
        )?;
    }
    for token in tokens.iter_mut() {
        let position = match token {
            BreakToken::Space { idx, .. } => *idx,
            BreakToken::Text {
                start_idx, end_idx, ..
            } if *end_idx == *start_idx + 1 => *start_idx,
            _ => continue,
        };
        let Some(&(_, width, size)) = widths.iter().find(|(at, _, _)| *at == position) else {
            continue;
        };
        *token = BreakToken::Text {
            start_idx: position,
            end_idx: position + 1,
            base_width: width,
            width,
            max_font_size: size,
            base_char_widths: storage.collect([width])?,
            char_widths: storage.collect([width])?,
        };
    }
    Ok(())
}
