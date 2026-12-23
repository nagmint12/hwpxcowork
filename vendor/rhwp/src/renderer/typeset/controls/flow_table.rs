//! 일반/TAC 표 하나의 포맷·배치 선택과 후행 표 지연 등록 조정.
//! 배치 알고리즘은 기존 엔진 경로를 호출하며 각주 수집·반복 중단은 부모가 소유한다.
use super::super::paragraph::metrics::FormattedParagraph;
use super::super::{preceding_stored_vpos, FormattedTable, TypesetEngine, TypesetState};
use crate::model::{paragraph::Paragraph, table::Table};
use crate::renderer::{
    composer::ComposedParagraph,
    float_placement::{signed_hwpunit, FloatLaneSet},
    height_measurer::MeasuredTable,
    hwpunit_to_px,
    style_resolver::ResolvedStyleSet,
};

/// 소유 문단의 기존 입력만 빌린다. 상태와 float lane은 별도 가변 인자로 전달한다.
pub(in crate::renderer::typeset) struct FlowTableInput<'a> {
    pub para_idx: usize,
    pub ctrl_idx: usize,
    pub para: &'a Paragraph,
    pub table: &'a Table,
    pub fmt: &'a FormattedParagraph,
    pub measured_tables: &'a [MeasuredTable],
    pub styles: &'a ResolvedStyleSet,
    pub composed: Option<&'a ComposedParagraph>,
    pub next_para: Option<&'a Paragraph>,
    pub tac_count: usize,
    pub first_placed_table: Option<usize>,
    pub last_placed_table: Option<usize>,
    pub para_start_height: f64,
    pub paragraphs_all: &'a [Paragraph],
    pub composed_all: &'a [ComposedParagraph],
    pub ctrl_order: &'a [usize],
    pub order_pos: usize,
    ///
    /// 있으면 표 조각 블록 표 진입이 자기 띠 짚기·첫 조각 예산 셈 대신 이 값을 쓴다(소비는 표 조각 커밋). 없는 길은 지금대로.
    pub split_decision: Option<super::object_place::SplitTableDecision>,
}

/// strict fit 경로의 선행 배타 영역 소비에 필요한 높이만 조회한다.
fn natural_top_lead(table: &Table, ft: &FormattedTable, dpi: f64) -> Option<f64> {
    if ft.strict_following_plain_text_fit {
        Some(
            hwpunit_to_px(signed_hwpunit(table.common.vertical_offset).max(0), dpi)
                + hwpunit_to_px(table.outer_margin_top as i32, dpi),
        )
    } else {
        None
    }
}

pub(in crate::renderer::typeset) fn place(
    engine: &TypesetEngine,
    st: &mut TypesetState,
    input: FlowTableInput<'_>,
    para_float_lanes: &mut FloatLaneSet,
) -> bool {
    let FlowTableInput {
        para_idx,
        ctrl_idx,
        para,
        table,
        fmt,
        measured_tables,
        styles,
        composed,
        next_para,
        tac_count,
        first_placed_table,
        last_placed_table,
        para_start_height,
        paragraphs_all,
        composed_all,
        ctrl_order,
        order_pos,
        // [hwpx-cowork] 2026-11-27 개체 조각 2b-2: 결정 값은 표 조각 소비 커밋이 블록 표 진입으로 넘긴다. 2026-11-28 K8: `table_piece` 의
        // `decision` 자리로 넘김(1단계 `table_piece` 는 읽지 않음 — 결과 그대로).
        split_decision,
    } = input;
    let mut break_after_current_table = false;
    let is_column_top = st.flow_table_column_top();
    let ft = engine.format_table(
        para,
        para_idx,
        ctrl_idx,
        table,
        measured_tables,
        styles,
        composed,
        next_para,
        is_column_top,
        Some(TypesetEngine::current_column_width_px(st)),
    );

    let issue2439_para_start_height =
        st.prepare_flow_table_anchor(natural_top_lead(table, &ft, engine.dpi), para_start_height);

    let mt = measured_tables
        .iter()
        .find(|mt| mt.para_index == para_idx && mt.control_index == ctrl_idx);
    let is_first_placed = first_placed_table == Some(ctrl_idx);
    let is_last_placed = last_placed_table == Some(ctrl_idx);
    if engine.is_effective_tac_table(para, table, fmt) {
        if !engine.render_normalization.table_text_reflowed(table)
            && !engine
                .render_normalization
                .inline_host_frame_expanded(table)
        {
            if let Some(placement) = super::stored_tac::prepare_coanchored_first_line(
                ctrl_idx,
                para,
                next_para,
                next_para
                    .and_then(|next| styles.para_styles.get(next.para_shape_id as usize))
                    .map_or(0.0, |style| style.spacing_before),
                fmt,
                ft.effective_height,
                st.stored_tac_page(paragraphs_all),
                st.available_height(),
                engine.dpi,
            ) {
                st.commit_stored_tac_control(para_idx, placement);
                return false;
            }
        }
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.table.sequential_tac
        st.trace_fallback(para_idx, "object.table.sequential_tac");
        // [hwpx-cowork] 2026-12-22 ups093 #20: 앞 통 문단이 쪽 끝 맞춤용으로 트림해 둔 꼬리(마지막 줄 간격)는 다음 문단 시작의
        // vpos 스냅이 되돌리는데, 글자처럼 취급한 표 문단은 그 스냅을 거치지 않아 표와 뒤 글이 모두 그 간격만큼 위로 갔다.
        // 계획 길(`object_place`)과 같은 몫을 표를 놓기 전에 되돌린다. 한/글 2022 실측(hwp3-sample16 문단 142 → 표 문단 143):
        // 12328 + 1300 + 652 = 14280, 종전 엔진 13628.
        if is_first_placed {
            let restored = st.pending_tail_before(para_idx);
            if restored > 0.0 {
                st.advance_flow_by(restored);
                st.consume_prev_flow_trim();
            }
        }
        engine.typeset_tac_table(
            st,
            para_idx,
            ctrl_idx,
            para,
            table,
            &ft,
            fmt,
            tac_count,
            is_first_placed,
            is_last_placed,
            styles,
            composed,
            next_para,
            preceding_stored_vpos(paragraphs_all, para_idx),
        );
    } else if !crate::renderer::float_placement::is_textless_coanchored_float_host(para)
        // [#7687] 양수 오프셋 표를 품은 글자 없는 다중 자리차지 host 는 lane 적층이 아니라
        // 글 있는 host 와 같은 공동 앵커 경로(`place_table_with_text`)로 간다.
        && engine.try_typeset_empty_para_float_table(
        st,
        para_idx,
        ctrl_idx,
        para,
        table,
        &ft,
        composed,
        para_idx
            .checked_sub(1)
            .and_then(|index| paragraphs_all.get(index)),
        next_para,
        styles,
        para_start_height,
        para_float_lanes,
        paragraphs_all,
    ) {
        // Empty host para-float table placed by horizontal lane reservation.
    } else {
        let pages_before_block_table = st.flow_table_page_count();
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — table.table.block_entry
        st.trace_fallback(para_idx, "table.table.block_entry");
        // [hwpx-cowork] 2026-12-22: 같은 문단의 글자처럼 표 줄을 이미 놓았고 이 표의 문단 기준 오프셋이 그 줄의 상자 아래면 줄 간격까지 지나지 않고
        // 제 오프셋에서 시작한다(`empty_float` 의 같은 규칙). 한/글 2022 issue6900 문단 30: 표 줄 0..3396(간격 1120), 뒤 표 오프셋 3974 → 3974
        // (종전 4516 이라 마지막 문단이 다음 쪽으로 넘쳤다).
        if let Some(origin) = crate::renderer::float_placement::float_origin_below_own_table_line(
            para, ctrl_idx, para_start_height, st.current_height, engine.dpi,
        ) {
            st.align_flow_to(origin);
        }
        // [hwpx-cowork] 2026-11-28 구조 정리 K8: 표 조각 들머리 `table_piece`(K5n)로 — 안에서 같은
        // `typeset_block_table` 을 같은 값으로 부른다(결과 그대로). 개체 나뉘는 표 결정은 받을 자리에 그대로 넘긴다(1단계에서는 읽지 않음).
        let _ = crate::renderer::typeset::table::piece::table_piece(
            engine,
            st,
            crate::renderer::typeset::table::piece::TablePieceInput {
                para_idx,
                ctrl_idx,
                para,
                table,
                ft: &ft,
                fmt,
                mt,
                styles,
                para_start_height: issue2439_para_start_height,
                // [Task #1860] 비지연 경로: para_start_height 가 곧 참 para_start.
                budget_para_start_height: issue2439_para_start_height,
                is_first_placed,
                is_last_placed,
                paragraphs_all,
                composed_all,
                decision: split_decision,
            },
        );
        let deferred_query =
            super::deferred::CoanchoredTableQuery::new(para, fmt, engine.tac_flow_query());
        let (page_count, current_items) = st.coanchored_table_page();
        // [hwpx-cowork] 2026-12-22 ups093: 뒤에 글자처럼 표(이 문단의 글줄)가 남아 있으면 미루지 않는다 — 글줄이 아직 놓이지 않은 문단을 다음
        // 문단이 앞설 수 없고, 대기열은 떨어진 표만 담아 글자처럼 표가 통째로 사라졌다. 한/글 2022 실측(표가 여러 쪽에 걸친
        // 여러 표 문단 39건): 글자처럼 개체가 있으면 다음 문단은 언제나 그 글줄 쪽 뒤다(농업계고 보고서 문단 2133: 표 274·276쪽,
        // 글자처럼 표 278쪽, 다음 문단 279쪽).
        let host_line_remains = ctrl_order.iter().skip(order_pos + 1).any(|&index| {
            matches!(para.controls.get(index), Some(crate::model::control::Control::Table(next))
                if engine.is_effective_tac_table(para, next, fmt))
        });
        // [hwpx-cowork] 2026-12-22 ups093: 한 단 문서는 뒤 표를 하나씩 이 길로 놓는다 — 이 쪽에 들지 않으면 준비 단계가 다음 쪽 대기열로
        // 보낸다(`prepare.rs` queue_whole_table). 이 묶음 대기열은 다음 표 문단을 만나면 비워져 뒤 문단이 앞 쪽을 채우지 못했다.
        if st.col_count != 1 && !host_line_remains && deferred_query.should_defer_remaining_coanchored_rowbreak_tables(
            table,
            page_count,
            current_items,
            pages_before_block_table,
        ) {
            let deferred = deferred_query.remaining_controls(
                para_idx,
                ctrl_order,
                order_pos,
                first_placed_table,
                last_placed_table,
                para_start_height,
            );
            if !deferred.is_empty() {
                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.queue.coanchored_table
                st.trace_fallback(para_idx, "object.queue.coanchored_table");
                st.enqueue_deferred_table_controls(deferred);
                break_after_current_table = true;
            }
        }
    }

    break_after_current_table
}
