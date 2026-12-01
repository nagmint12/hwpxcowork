//! [hwpx-cowork] 2026-11-28 주석 K5o(구조 정리 1단계 — 결과 그대로): 다음 쪽·단 각주 대기열을
//! 감싸는 자리. 엔진의 대기열은 둘이다:
//! `deferred_body_footnotes`(VecDeque, `state/notes.rs`)와 `deferred_next_page_footnotes`(Vec, `state/commands.rs`).
//! 이 파일은 지금 함수를 그대로 부르기만 한다. 부르는 자리(`state/transition.rs` 쪽 들머리·단 들머리)를 이리로 바꾸는 것은
//! K5p, 대기열을 하나로 합치는 것은 3단계.

use crate::renderer::typeset::TypesetState;

/// 대기열을 꺼내는 들머리(쪽 들머리, 단 들머리).
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::renderer::typeset) enum NoteQueueScope {
    /// 새 쪽 들머리.
    Page,
    /// 같은 쪽의 다음 단 들머리.
    Column,
}

/// 대기열 둘 가운데 하나라도 기다리는 각주가 있는가(대기열 하나가 비었는가의 반대).
/// 지금 따로 묻는 자리: `section.rs:1194–1195`·`section/checkpoints.rs:190`·`section/merged_note_refill.rs:424`.
#[allow(dead_code)]
pub(in crate::renderer::typeset) fn note_queue_pending(st: &TypesetState) -> bool {
    st.has_deferred_body_footnotes() || !st.deferred_next_page_footnotes.is_empty()
}

/// 들머리에서 대기열을 꺼낸다 — 지금 함수를 그대로 부른다.
/// - `Page`: `state/transition.rs` 쪽 들머리의 두 자리와 같은 차례 — 먼저 `deferred_next_page_footnotes`
///   조각(지금 `push_new_page` 안 고리, transition.rs:1486–1490 과 같은 글), 그다음
///   `drain_deferred_body_footnotes_with_storage`(transition.rs:1516). 둘 사이 transition.rs 의 다른 일(쪽 첫 개체 등)은
///   부르는 쪽(K5p)이 지금 차례 그대로 둔다 — 이 함수는 K5p 가 두 자리를 한꺼번에 바꿀 수 있을 때만 쓴다.
/// - `Column`: `drain_next_column_body_notes_with_storage`(transition.rs:1331).
#[allow(dead_code)]
pub(in crate::renderer::typeset) fn drain_note_queue<S: crate::storage::Storage>(
    st: &mut TypesetState,
    scope: NoteQueueScope,
    storage: &S,
) -> Result<(), S::Error> {
    match scope {
        NoteQueueScope::Page => {
            drain_next_page_fragments(st, storage)?;
            st.drain_deferred_body_footnotes_with_storage(storage)
        }
        NoteQueueScope::Column => st.drain_next_column_body_notes_with_storage(storage),
    }
}

/// 쪽 들머리의 `deferred_next_page_footnotes` 꺼내기 — 상태 필드는 `state` 안에서만 고칠 수 있어
/// `state/notes.rs drain_next_page_footnote_fragments_with_storage`(transition.rs:1486–1490 고리와 같은 글)를 부른다.
#[allow(dead_code)]
pub(in crate::renderer::typeset) fn drain_next_page_fragments<S: crate::storage::Storage>(
    st: &mut TypesetState,
    storage: &S,
) -> Result<(), S::Error> {
    st.drain_next_page_footnote_fragments_with_storage(storage)
}
