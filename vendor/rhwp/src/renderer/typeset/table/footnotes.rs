//! 표 도메인 조정. 기존 평가·상태 쓰기 순서를 보존한다.

// [hwpx-cowork] 2026-11-28 주석 K5j: 칸 각주 등록·높이(주석 몫)는 `typeset/notes/table.rs` 로 옮겼다(몸통 글자 그대로).
// 옛 경로 `table::footnotes::first_table_footnote_anchor_offset` 를 부르는 자리(`table/block/prepare.rs`)를 위해 다시 내보낸다.
pub(in crate::renderer::typeset) use crate::renderer::typeset::notes::table::first_table_footnote_anchor_offset;
