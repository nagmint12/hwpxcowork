//! [hwpx-cowork] 2026-11-28 단 K7( K7 grid.rs 행 — 결과 그대로): 단 다시 채우기(배분 단 균형)가
//! 받는 '일반 본문 문단' 판정. `typeset/paragraph/grid.rs`(줄 메트릭)에서 함수 하나를 몸통 그대로 옮겼다 — 나머지 grid.rs 는 줄 메트릭.
//! 옛 이름 `paragraph::grid::is_plain_column_text` 는 grid.rs 의 다시 내보내기가 살린다.

use crate::model::{
    control::Control,
    paragraph::Paragraph,
    style::{HeadType, LineSpacingType},
};
use crate::renderer::style_resolver::ResolvedParaStyle;

pub(in crate::renderer::typeset) fn is_plain_column_text(para: &Paragraph, style: &ResolvedParaStyle) -> bool {
    !para.text.is_empty()
        && para.controls.iter().all(|control| {
            matches!(control, Control::ColumnDef(_) | Control::SectionDef(_))
        })
        && matches!(style.head_type, HeadType::None)
        && matches!(style.line_spacing_type, LineSpacingType::Percent)
        && style.spacing_before == 0.0
        && style.spacing_after == 0.0
        && !style.keep_with_next
        && !style.keep_lines
        && !style.widow_orphan
}
