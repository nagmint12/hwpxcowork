//! [hwpx-cowork] 2026-11-28 주석 K5o(구조 정리 1단계 — 결과 그대로): 다음 쪽·단 각주 대기열을
//! 감싸는 자리. 엔진의 대기열은 둘이다:
//! `deferred_body_footnotes`(VecDeque, `state/notes.rs`)와 `deferred_next_page_footnotes`(Vec, `state/commands.rs`).
//! 대기열을 하나로 합치는 것은 3단계.

use crate::renderer::typeset::TypesetState;

/// 대기열 둘 가운데 하나라도 기다리는 각주가 있는가.
/// 지금 따로 묻는 자리: `section.rs:1194–1195`·`section/checkpoints.rs:190`·`section/merged_note_refill.rs:424`.
#[allow(dead_code)]
pub(in crate::renderer::typeset) fn note_queue_pending(st: &TypesetState) -> bool {
    st.has_deferred_body_footnotes() || !st.deferred_next_page_footnotes.is_empty() || st.has_record_notes()
}
