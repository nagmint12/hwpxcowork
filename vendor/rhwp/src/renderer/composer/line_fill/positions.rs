//! [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 단 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`·`struct`·`const`→`pub(super) …`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체 칸·고유 impl 메서드 → `pub(super)`, 몸통의 `super::` 이어짐마다 `super::` 하나를 더 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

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

