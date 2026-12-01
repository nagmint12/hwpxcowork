//! [hwpx-cowork] 2026-11-28 표 조각 K5n( K5 표 조각 하나 행-표 조각): 표 조각 자리 함수 `table_piece`.
//!
//! 구조 정리 1단계(결과 그대로)라 안에서 지금의 블록 표 경로를 그대로 부른다 — `TypesetEngine::typeset_block_table`
//! (→ `block/prepare.rs prepare_block_table_continuation` 첫 행 이월 → `scan/runner.rs scan_block_table_split_rows` 행 스캔 →
//! `continuation/fragment/emit.rs emit_table_fragment` 조각 내보내기). 판단 기록·넘김 기록(`table.table.block_entry` 등)은 그 안의
//! 제자리에서 그대로 남는다.
//! - 부르는 자리 바꾸기(`controls/flow_table.rs` 의 `typeset_block_table` 부르기 → `table_piece`)는 K5p(단).
//!
//!   조각 기록(행 기록·칸 조각, `records.rs TableFragmentRecord`)은 K10a-2 부터 쪽 나눔이 조각을 낼 때 그 자리에서 만들어
//!   쪽 배치 기록으로 그리기까지 간다(`continuation/fragment/emit.rs record_table_fragment`) — 여기서 따로 만들지 않는다(사본 없음).
//! - 입력의 `decision`(개체 `SplitTableDecision`)은 지금 `state.rs pending_split_decision` 다리로 넘어가는 값과 같은 것을 받을 자리다(2단계에서
//!   그 다리를 지우고 이 인자로 바꾼다). 1단계에서는 읽지 않는다.

use crate::renderer::typeset::controls::object_place::SplitTableDecision;
use crate::renderer::typeset::{
    ComposedParagraph, FormattedParagraph, FormattedTable, MeasuredTable, Paragraph, ResolvedStyleSet, TypesetEngine,
    TypesetState,
};

/// 표 조각 자리 함수의 입력 — 지금 `typeset_block_table` 이 받는 값 그대로 + 개체 결정(2단계에서 쓰임).
#[allow(dead_code)]
pub(in crate::renderer::typeset) struct TablePieceInput<'a> {
    pub(in crate::renderer::typeset) para_idx: usize,
    pub(in crate::renderer::typeset) ctrl_idx: usize,
    pub(in crate::renderer::typeset) para: &'a Paragraph,
    pub(in crate::renderer::typeset) table: &'a crate::model::table::Table,
    pub(in crate::renderer::typeset) ft: &'a FormattedTable,
    pub(in crate::renderer::typeset) fmt: &'a FormattedParagraph,
    pub(in crate::renderer::typeset) mt: Option<&'a MeasuredTable>,
    pub(in crate::renderer::typeset) styles: &'a ResolvedStyleSet,
    pub(in crate::renderer::typeset) para_start_height: f64,
    pub(in crate::renderer::typeset) budget_para_start_height: f64,
    pub(in crate::renderer::typeset) is_first_placed: bool,
    pub(in crate::renderer::typeset) is_last_placed: bool,
    pub(in crate::renderer::typeset) paragraphs_all: &'a [Paragraph],
    pub(in crate::renderer::typeset) composed_all: &'a [ComposedParagraph],
    /// 개체 나뉘는 표 결정 — 조판은 아직 읽지 않음(K10a 부터 기록의 a_hu·b_hu 에만 실음).
    pub(in crate::renderer::typeset) decision: Option<SplitTableDecision>,
}

/// 표 조각 자리 함수의 출력(-표 조각.
#[allow(dead_code)]
#[derive(Debug, Clone, Default)]
pub(in crate::renderer::typeset) struct TablePiece {
    ///
    /// 조각을 하나도 못 냈으면 '첫 행도 못 둠'(`records.rs` 머리 주석).
    pub(in crate::renderer::typeset) ret: Option<i8>,
    /// [hwpx-cowork] 2026-11-28 표 조각 K10a-2: 이 부르기 첫 조각의 A(남은 높이)·b(행 예산 — , b = A − (noAdjust 면 1, 아니면 100),
    /// table_firstrow 실측 13/13). 개체 결정이 있을 때만. 조각 기록은 쪽 나눔이 조각마다 쓰므로(이 결정을 모름) 이 둘은 반환에 둔다.
    pub(in crate::renderer::typeset) a_hu: Option<i32>,
    pub(in crate::renderer::typeset) b_hu: Option<i32>,
}

/// [hwpx-cowork] 2026-11-28 표 조각 K5n: 표 조각 자리 — 1단계는 지금의 블록 표 경로를 그대로 부른다(결과 그대로).
#[allow(dead_code)]
pub(in crate::renderer::typeset) fn table_piece(
    engine: &TypesetEngine,
    st: &mut TypesetState,
    input: TablePieceInput<'_>,
) -> TablePiece {
    // [hwpx-cowork] 개체가 선택해 실제 표 조각 하나 자리로 들어온 재개 요청만 기록한다.
    if matches!(st.table_start, crate::renderer::typeset::state::TableStart::Requested(p,c)
        if (p,c) == (input.para_idx,input.ctrl_idx)) {
        crate::renderer::layout_trace_log::table_stage("piece", st.section_index,
            st.pages.len().saturating_sub(1), input.para_idx);
    }
    let TablePieceInput {
        para_idx,
        ctrl_idx,
        para,
        table,
        ft,
        fmt,
        mt,
        styles,
        para_start_height,
        budget_para_start_height,
        is_first_placed,
        is_last_placed,
        paragraphs_all,
        composed_all,
        decision,
    } = input;
    // [hwpx-cowork] 2026-11-28 표 조각 K10a: 부르기 전 쪽 내용 자리 — 기록은 그 뒤에 생긴 이 표의 항목만 읽는다.
    let mark = super::records::EmitMark::take(st, (para_idx, ctrl_idx));
    engine.typeset_block_table(
        st,
        para_idx,
        ctrl_idx,
        para,
        table,
        ft,
        fmt,
        mt,
        styles,
        para_start_height,
        budget_para_start_height,
        is_first_placed,
        is_last_placed,
        paragraphs_all,
        composed_all,
    );
    let a_hu = decision.as_ref().map(|decision| decision.budget_hu);
    let no_adjust = (table.attr | table.raw_table_record_attr) & 0x08 != 0;
    TablePiece {
        ret: Some(mark.last_ret(st, (para_idx, ctrl_idx), table)),
        a_hu,
        b_hu: a_hu.map(|a| a - if no_adjust { 1 } else { 100 }),
    }
}
