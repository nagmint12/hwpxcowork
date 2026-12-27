//! [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 단 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`·`struct`·`const`→`pub(super) …`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체 칸·고유 impl 메서드 → `pub(super)`, 몸통의 `super::` 이어짐마다 `super::` 하나를 더 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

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

