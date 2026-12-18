//! 표 도메인 조정. 기존 평가·상태 쓰기 순서를 보존한다.

use crate::renderer::typeset::{
    paragraph, table, BlockTableContinuationContext, BlockTableContinuationPreparedState,
    BlockTableContinuationSource, ComposedParagraph, Control, Issue2424TypesetProfile,
    MeasuredTable, Paragraph, QueuedTableContinuation, QueuedTableContinuationMode,
    ResolvedStyleSet, TypesetEngine, TypesetState,
};

use super::fragment::FragmentProfile;

impl TypesetEngine {
    pub(in crate::renderer::typeset) fn drain_block_table_continuation(
        &self,
        st: &mut TypesetState,
        mut continuation_context: BlockTableContinuationContext,
        source: BlockTableContinuationSource<'_>,
    ) {
        let para_idx = source.para_index;
        let ctrl_idx = source.control_index;
        let row_count = continuation_context.prepared.row_count;
        // [#2424 Stage C] Native caller는 step을 동기 drain한다. 각 step은 budget만큼의
        // fragment만 처리하며 cursor와 shadow page-flow state는 context에 남는다.
        // [hwpx-cowork] 2026-11-27 R8T15 Q2·Q3: 통째 대기 표는 이 단/쪽에 조각을 놓지 않고 바로 대기열로.
        if continuation_context.yield_before_first && continuation_context.yield_mode.is_some() {
            continuation_context.yield_before_first = false;
            continuation_context.yielded = true;
        }
        // [hwpx-cowork] 동기 조판도 같은 단 채우기에서 조각을 낸다. 다음 쪽 대기열 넣기 대기열로
        // 양보한 조각은 한 번 멈춰 아래에서 원래 단/쪽 주소와 함께 보관한다.
        self.advance_table_columns(&mut continuation_context, source, usize::MAX, true);
        if std::env::var("RHWP_2424_PROFILE").is_ok_and(|value| !value.is_empty() && value != "0") {
            eprintln!(
                "RHWP_2424_CONTINUATION_CURSOR section={} para={} control={} fragments={} steps={} budget={} final_row={} rows={}",
                continuation_context.flow_state.section_index,
                para_idx,
                ctrl_idx,
                continuation_context.cursor.fragments_emitted,
                continuation_context.steps_completed,
                continuation_context.fragment_budget,
                continuation_context.cursor.row,
                row_count,
            );
        }
        // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례 — 공통 대기열(`CommonQueue`, 다단 본문 제한 0 표): 첫 조각(또는 머리 행 조각·통째 대기)을
        // 대기열에 맡긴 뒤 표 뒤 host 줄은 끝 조각 뒤가 아니라 지금 흐름에서 이어진다(단 하나 채우기 줄 고리 — 넘치는 줄부터 다음 단, line_build).
        // 한/글 2022 줄 기록 fl_col k1b(3단): 0번 줄 1단 표 위 1980, 1~3번 줄 2단 0·1980·3960, 뒤 문단 2단 5940 — 이어짐은 다음 쪽
        // 셋째 단. 종전에는 계산 host 꼬리(`computed_host_tail`)를 끝 조각까지 들고 가 다음 쪽 셋째 단 표 아래에 냈다.
        // 본문 제한 1 표( — 끝 조각 뒤 꼬리, 1단 fl_ctrl *-split)는 이 대기열을 쓰지 않으므로 그대로다.
        if continuation_context.yielded
            && !continuation_context.is_complete()
            && continuation_context.yield_mode == Some(QueuedTableContinuationMode::CommonQueue)
        {
            if let Some(tail) = continuation_context.prepared.data.computed_host_tail.take() {
                let st = &mut continuation_context.flow_state;
                if !st.frame_host_line_owed(para_idx) {
                    // 줄마다 수용하고 단을 넘길 때 대기열을 꺼내는 일(1단은 이어짐이 다음 쪽 맨 위에 먼저 — g5·k10)은 문단 개체 고리 끝이
                    // 한다(`controls/paragraph_flow.rs` — 측정 표 목록이 있는 자리). 여기서는 꼬리를 맡기기만 한다.
                    st.set_queue_host_tail(para_idx, tail);
                }
            }
        }
        let queued = if continuation_context.yielded && !continuation_context.is_complete() {
            let origin_column = (
                continuation_context.flow_state.pages.len(),
                continuation_context.flow_state.current_column,
            );
            continuation_context.yield_mode.map(|mode| QueuedTableContinuation {
                para_index: para_idx,
                control_index: ctrl_idx,
                cursor: continuation_context.cursor.clone(),
                prepared: continuation_context.prepared.data.clone(),
                mode,
                origin_column,
                next_page_last_column: mode == QueuedTableContinuationMode::SideWrapSquare
                    && crate::renderer::typeset::page_square_split_kind(source.table),
            })
        } else {
            None
        };
        *st = continuation_context.into_flow_state();
        if let Some(entry) = queued {
            st.enqueue_table_continuation(entry);
        }
    }

    /// [hwpx-cowork] 2026-11-27 G2: 다음 쪽(단) 대기열(단 처음, 첫 줄보다 먼저)에
    /// 보관된 표 이어 놓기 조각을 현재 단/쪽에 한 조각씩 놓는다. 조각이 더 남으면 새 단/쪽 기준으로
    /// 다시 대기열에 돌려놓는다.
    pub(in crate::renderer::typeset) fn drain_queued_table_continuations_for_current_column(
        &self,
        st: &mut TypesetState,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        measured_tables: &[MeasuredTable],
    ) {
        let ready = st.take_ready_table_continuations();
        if ready.is_empty() {
            return;
        }
        for entry in ready {
            let Some(para) = paragraphs.get(entry.para_index) else {
                continue;
            };
            let Some(Control::Table(table)) = para.controls.get(entry.control_index) else {
                continue;
            };
            let Some(mt) = measured_tables.iter().find(|measured| {
                measured.para_index == entry.para_index
                    && measured.control_index == entry.control_index
            }) else {
                continue;
            };
            //
            if entry.mode == QueuedTableContinuationMode::DeferredTableBreak
                && entry.cursor.fragments_emitted == 0
                && crate::renderer::typeset::controls::object_place::queued_table_pushed_at_column_top(
                    st,
                    para,
                    entry.para_index,
                    entry.control_index,
                    table,
                    mt.total_height,
                    styles,
                    self.dpi,
                )
            {
                let origin_column = (st.pages.len(), st.current_column);
                st.enqueue_table_continuation(QueuedTableContinuation { origin_column, ..entry });
                continue;
            }
            let row_geometry_table = mt.row_geometry_table(table);
            let layout_engine = crate::renderer::layout::LayoutEngine::new(self.dpi);
            self.prime_section_cell_context(&layout_engine);
            layout_engine.set_layout_profile(st.profile);
            layout_engine.prime_column_layout_env(&st.layout);
            layout_engine
                .set_render_normalization_overlay(std::sync::Arc::clone(&self.render_normalization));
            layout_engine.set_cell_compose_memo(self.cell_compose_memo.clone());
            layout_engine.remember_stored_frame_rows(
                row_geometry_table,
                &entry.prepared.whole_row_fit_heights,
            );
            let prepared = BlockTableContinuationPreparedState {
                data: entry.prepared,
                layout_engine,
            };
            let source = BlockTableContinuationSource {
                para_index: entry.para_index,
                control_index: entry.control_index,
                paragraph: para,
                paragraphs_all: paragraphs,
                composed_all: composed,
                table,
                row_geometry_table,
                measured_table: mt,
                styles,
            };
            let placeholder = st.transfer_placeholder();
            let flow_state = std::mem::replace(st, placeholder);
            let mut context = BlockTableContinuationContext::new(1, prepared, flow_state);
            context.cursor = entry.cursor;
            context.yield_mode = Some(entry.mode);
            // [hwpx-cowork] 대기 개체 먼저 놓기의 대기열을 꺼낸 현재 단에서 한 조각만 낸다.
            self.step_block_table_continuation(&mut context, source);
            let re_queued = if !context.is_complete() {
                let origin_column = (context.flow_state.pages.len(), context.flow_state.current_column);
                Some(QueuedTableContinuation {
                    para_index: entry.para_index,
                    control_index: entry.control_index,
                    cursor: context.cursor.clone(),
                    prepared: context.prepared.data.clone(),
                    mode: entry.mode,
                    origin_column,
                    next_page_last_column: entry.next_page_last_column,
                })
            } else {
                None
            };
            *st = context.into_flow_state();
            if let Some(next_entry) = re_queued {
                st.enqueue_table_continuation(next_entry);
            }
        }
    }

    pub(in crate::renderer::typeset) fn step_block_table_continuation(
        &self,
        continuation_context: &mut BlockTableContinuationContext,
        source: BlockTableContinuationSource<'_>,
    ) {
        let para_idx = source.para_index;
        crate::renderer::layout_trace_log::table_stage("fragment", continuation_context.flow_state.section_index,
            continuation_context.flow_state.pages.len().saturating_sub(1), para_idx);
        let ctrl_idx = source.control_index;
        let para = source.paragraph;
        let table = source.table;
        let row_geometry_table = source.row_geometry_table;
        let mt = source.measured_table;
        let styles = source.styles;
        let _geometry_rows = continuation_context
            .prepared
            .layout_engine
            .table_rows_scope(row_geometry_table);
        let _host_rows = continuation_context
            .prepared
            .layout_engine
            .table_rows_scope(table);
        // [Issue #4326] 이 continuation이 방출하는 모든 PartialTable의 start_row/end_row/
        // start_cut/end_cut은 `row_geometry_table` 기준(투명 1×1 래퍼를 벗긴 표일 수
        // 있다)이다. 렌더러가 `end_row <= table.row_count` 로 값을 되추론하던 것을,
        // 결정 시점의 이 포인터 비교로 데이터화해 PageItem에 함께 싣는다.
        let row_cursor_is_nested = !std::ptr::eq(row_geometry_table, table);
        // [#2424 프로파일] fragment 루프 하위 단계 누적 — closure 1회 = fragment 판정 1회.
        // 스캔 두 곳 외의 잔여(배치·각주 큐·커서 전진)는 total−scan−refit 로 산출한다.
        let issue2424_step_enabled =
            crate::renderer::layout::table_layout::issue2424_profile_enabled();
        let issue2424_step_started = issue2424_step_enabled.then(std::time::Instant::now);
        let mut profile = FragmentProfile {
            enabled: issue2424_step_enabled,
            iterations: 0,
            scan: (std::time::Duration::ZERO, 0),
            refit: (std::time::Duration::ZERO, 0),
        };
        let yield_mode = continuation_context.yield_mode;
        continuation_context.step(|prepared, st, continuation| {
            self.step_block_table_fragment(
                prepared,
                st,
                continuation,
                source,
                row_cursor_is_nested,
                yield_mode,
                &mut profile,
            )
        });
        if continuation_context.is_complete() {
            if let Some(tail) = continuation_context.prepared.computed_host_tail.take() {
                let st = &mut continuation_context.flow_state;
                // [hwpx-cowork] 2026-11-30 K9e ②: 끝 조각이 이 문단의 글줄을 줄 짓기 틀 길에 맡겼으면(`frame_host_line_owed` — 문단 개체 고리
                // 끝 들머리가 지음) 계산 host 꼬리를 여기서 또 내지 않는다(이중 금지 — line_build 글줄은 한 번).
                if st.frame_host_line_owed(para_idx) {
                    drop(tail);
                } else {
                let fmt = &tail.paragraph;
                let range = tail.first_line..fmt.line_count();
                let fit = fmt.line_content_height(range.clone(), 0.0);
                if st.current_height + fit > st.available_height() && !st.current_items.is_empty() {
                    st.advance_column_or_new_page();
                }
                st.record_host_text_fragment(para_idx, range.clone(), para, fmt, self.dpi);
                st.append_item(crate::renderer::pagination::PageItem::PartialParagraph {
                    para_index: para_idx,
                    start_line: range.start,
                    end_line: range.end,
                });
                st.advance_flow_by(fmt.line_advances_sum(range) + fmt.spacing_after);
                st.record_stored_paragraph_flow_end(para_idx, st.current_height);
                }
            }
        }
        if let Some(started) = issue2424_step_started {
            use crate::renderer::layout::table_layout as issue2424_tl;
            use std::sync::atomic::Ordering::Relaxed;
            let total = started.elapsed();
            let other = total
                .saturating_sub(profile.scan.0)
                .saturating_sub(profile.refit.0);
            // cum: 프로세스 누적 스냅샷 (advance_row_cut / cell_units 프리미티브).
            eprintln!(
                "RHWP_2424_STEP_PROFILE sec={} para={} iters={} total_ms={:.2} \
                 scan={:.2}/{} refit={:.2}/{} other={:.2} | cum arc_calls={} arc_ms={:.2} \
                 cu_hit={} cu_miss={} cu_miss_ms={:.2}",
                continuation_context.flow_state.section_index,
                para_idx,
                profile.iterations,
                Issue2424TypesetProfile::ms(total),
                Issue2424TypesetProfile::ms(profile.scan.0),
                profile.scan.1,
                Issue2424TypesetProfile::ms(profile.refit.0),
                profile.refit.1,
                Issue2424TypesetProfile::ms(other),
                issue2424_tl::ISSUE2424_ADVANCE_ROW_CUT_CALLS.load(Relaxed),
                issue2424_tl::ISSUE2424_ADVANCE_ROW_CUT_NANOS.load(Relaxed) as f64 / 1e6,
                issue2424_tl::ISSUE2424_CELL_UNITS_HITS.load(Relaxed),
                issue2424_tl::ISSUE2424_CELL_UNITS_MISSES.load(Relaxed),
                issue2424_tl::ISSUE2424_CELL_UNITS_MISS_NANOS.load(Relaxed) as f64 / 1e6,
            );
        }
    }
}
