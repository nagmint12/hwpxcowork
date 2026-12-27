//! [hwpx-cowork] 2026-11-28 주석 K5j(구조 정리 1단계 — 결과 그대로): `typeset/table/footnotes.rs`(표 조각 파일)에
//! 있던 주석 몫 — 표 칸 각주 등록·높이(`register_unqueued_table_footnote`·`…_with_content_height`·
//! `register_queued_table_footnotes`·`first_table_footnote_anchor_offset`)를 몸통 글자 그대로 옮겼다(옛 이름 그대로).
//! 각주 목록 높이·넣기 판정의 칸 각주 자리.

use crate::renderer::typeset::{
    estimate_footnote_note_height, Footnote, FootnoteRef, FootnoteSource, TypesetEngine, TypesetState,
};

impl TypesetEngine {
    /// 표 칸의 각주를 이 쪽에 통째로 싣는다(단이 여럿인 본문의 글자처럼 표).
    pub(in crate::renderer::typeset) fn register_unqueued_table_footnote(&self, st: &mut TypesetState, footnote: &Footnote, source: FootnoteSource) {
        st.record_current_footnote(FootnoteRef {
            column_index: 0,
            number: footnote.number,
            source,
            fragment: None,
        });
        st.add_footnote_height(estimate_footnote_note_height(footnote, self.dpi));
    }
}

