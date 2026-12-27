//! 페이지 분할 표 레이아웃 (layout_partial_table)


use super::super::hwpunit_to_px;
use super::LayoutEngine;
use crate::model::shape::{CommonObjAttr, HorzRelTo};

/// 인라인으로 재분류된 부동 그림이 유지해야 할 문단 기준 가로 오프셋(px).
///
/// `[#2004]` 정규화(`reclassify_cell_floating_stacks`)는 같은 자리에 겹친 전면급
/// 부동 그림 더미를 **그림 1장짜리 인라인 문단 N개**로 쪼갠다. 한글이 이런 더미를
/// 쪽당 1장씩 놓는 것을 재현하려면 필요한 변환이다(끄면 그림이 아예 안 그려진다).
/// 다만 그 변환은 `treat_as_char` 만 바꾸고 개체의 `horzOffset` 은 그대로 두는데,
/// 인라인 배치는 그 값을 보지 않아 쪼갠 그림이 전부 셀 왼끝에 겹친다
/// (issue2004 5~8쪽: 한글 대비 −19~−28px).
///
/// 저장 글자처럼 원문 inline 그림에는 위치값을 일반 적용하지 않는다. 문단 기준
/// offset은 `reclassify_cell_floating_stacks`가 만든 합성 줄에서만 복원한다.
pub(super) fn inline_para_horizontal_offset_px(
    common: &CommonObjAttr,
    synthetic_reclassified_stack: bool,
    dpi: f64,
) -> f64 {
    if !synthetic_reclassified_stack || !matches!(common.horz_rel_to, HorzRelTo::Para) {
        return 0.0;
    }
    hwpunit_to_px(common.horizontal_offset as i32, dpi)
}

// 표 수평 정렬 보조 타입은 table_layout.rs에 통합됨

// [hwpx-cowork] 2026-11-30 N5 K10a-3: 칸 유닛 창 `[su, eu)` 셈(옛 `cell_cut_window`·`single_row_cut_index` — #4128·#6756·#6935)은
// 칸 조각 기록의 생산자 `typeset/table/piece/records.rs` 의 한 함수로 옮겼다. 그리기는 기록(`CellPieceRecord`)을 읽고, 기록이 없는
// 자리만 그 생산자 셈 [`crate::renderer::typeset::table_piece::records::cut_window`] 을 부른다(사본 없음).

impl LayoutEngine {
    /// [#2029 추출] 부분 표의 셀 방출 루프 — 셀 geometry/배경/반복 헤더와 셀
    /// 문단 배치를 `table_node.children` 에 방출한다. 셀-간 캐리 없음(실측 muts 0,
    /// 외부 sink = table_node 단일) — 원본 무변경 이동.
    #[allow(clippy::too_many_arguments)]
    /// [hwpx-cowork] 2026-11-26 R6A: 본문 표(`para_index`·`control_index`)의 칸 안 그릇 밖 쪽·종이 기준 개체(`common`)에 쪽 나눔이 남긴
    /// 글 침범·붙들기 판정 기록 — `Some(true)` 이 쪽의 기록, `Some(false)` 다른 쪽의 기록, `None` 기록 없음(쪽 나눔이 판정하지 않음 — 종전 규칙).
    /// `top_level` 이 아니면(칸 안의 나뉜 표) 열쇠가 본문 표가 아니라 `None`.
    pub(super) fn nested_page_owner(
        &self,
        top_level: bool,
        para_index: usize,
        control_index: usize,
        table: &crate::model::table::Table,
        common: &crate::model::shape::CommonObjAttr,
    ) -> Option<bool> {
        let owners = self.nested_page_owners.borrow();
        if !top_level || owners.is_empty() {
            return None;
        }
        let nested = crate::renderer::float_placement::nested_escaped_page_objects_in_table(table)
            .iter()
            .position(|c| std::ptr::eq(*c, common))?
            + 1;
        owners
            .iter()
            .find(|&&(p, c, n, _)| (p, c, n) == (para_index, control_index, nested))
            .map(|&(_, _, _, here)| here)
    }

}

