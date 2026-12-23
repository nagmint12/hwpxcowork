//! 통째 배치가 실패한 뒤 표 분할 기하와 예약을 준비한다.

use crate::renderer::typeset::{
    cell_unit_row_is_atomic_here, controls, hwpunit_to_px,
    hwpx_stored_tac_table_starts_at_page_top, is_para_topbottom_float, is_synthetic_line_seg,
    line_seg_visible_bounds_px,
    native_hwp5_rowbreak_host_precedes_first_fragment, native_terminal_child_host_line_spacing,
    none_table_is_atomic_here, notes, para_has_visible_text,
    paragraph, partial_rowbreak_fragment_spacing_px, rowbreak_table_has_internal_saved_vpos_reset,
    stored_square_picture_has_adjacent_text, table, BlockTableContinuationContext,
    BlockTableContinuationPreparedData, BlockTableContinuationPreparedState,
    BlockTableContinuationSource, CaptionDirection, Control, PageItem, TypesetEngine,
    TypesetState, MIN_TOP_KEEP_PX, SINGLE_ROW_DECLARED_TRUST_MAX_RATIO,
};

use super::{BlockTableInput, SplitTableEntry};

impl TypesetEngine {
    pub(super) fn prepare_block_table_continuation<'a>(
        &self,
        st: &mut TypesetState,
        input: BlockTableInput<'a>,
        entry: SplitTableEntry<'a>,
    ) -> (
        BlockTableContinuationContext,
        BlockTableContinuationSource<'a>,
    ) {
        let mut first_anchor_offset_consumed = false;
        //
        let mut first_row_deferred_to_next = false;
        // [hwpx-cowork] 2026-11-27 R8T15 Q2·Q3: 표 통째를 다음 쪽(단) 대기열에 맡겼는가(앵커 줄은 이 쪽에 냄).
        let mut queue_whole_table = false;
        // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례: 단 끝 머리 행 조각의 머리 행 수(`BlockTableContinuationPreparedData::header_stub_rows`)와
        // 뒤 조각을 공통 대기열(`QueuedTableContinuationMode::CommonQueue` — 다음 쪽 마지막 단)에 맡기는가.
        let mut header_stub_rows: Option<usize> = None;
        let mut common_queue = false;
        let BlockTableInput {
            para_idx,
            ctrl_idx,
            para,
            table,
            ft,
            fmt,
            styles,
            budget_para_start_height,
            paragraphs_all,
            composed_all,
            ..
        } = input;
        let SplitTableEntry {
            computed_host_tail,
            mut total_footnote,
            next_starts_new_page,
            next_rewinds_after_table,
            host_spacing_total,
            mut table_total,
            stored_ordinary_rowbreak_rewind_uses_actual_footnote_boundary,
            mut available,
            declared_object_total,
            native_hwp5_internal_reset_rewind_needs_anchor_resync,
            placement_para_start_height,
            source_anchor_splits_here,
            stored_rewinding_rowbreak_uses_painted_row_footprint,
            closed_source_frame_placement,
            closed_source_frame_key,
            unconstrained_host_placement,
            constrain_host_placement,
            mt,
            row_geometry_table,
            declared_table_height,
            ..
        } = entry;
        let row_count = mt.row_heights.len();
        // [hwpx-cowork] 2026-11-30 K9e ③ —: 문단 들머리(틀 길 host)가 맡긴 문단에서 앞 개체에 밀려 넘치는 나뉘는 표는 통째로 다음 쪽 대기열
        //
        // 짓는다(여기서 앵커 줄을 내지 않음).
        // [hwpx-cowork] 2026-12-01 K9e: 같은 판정을 저장 줄 없는 빈 앵커(표 하나뿐인 문단)에도 — 앞 문단 표가 띠 대기열(`TopBottomBand`)로
        // 이 쪽 목록에 띠를 올렸으면 그 띠에 밀려 넘치는 나뉘는 표는 통째로 다음 쪽 대기열, 빈 앵커 줄은 이 쪽에 남는다(아래 `pre_emit_deferred_host_lines`).
        //
        let empty_unstored_host = !para_has_visible_text(para)
            && crate::renderer::para_has_no_stored_line_segs(para)
            && para.controls.len() == 1;
        let frame_pushed_queue = (st.frame_host_line_owed(para_idx) || empty_unstored_host)
            && crate::renderer::typeset::controls::object_place::split_table_pushed_by_earlier(
                st,
                para,
                para_idx,
                ctrl_idx,
                table,
                input.para_start_height,
                styles,
                std::slice::from_ref(mt),
                self.dpi,
            );
        let cs = mt.cell_spacing;
        let can_intra_split = !mt.cells.is_empty()
            || super::unrestricted_float::independent_child_can_split(
                input,
                st.base_available_height(),
            );
        let base_available = st.base_available_height();
        // 표 조각의 괘선은 실제 본문 영역에 그린다. 쪽 하단 허용치는 글줄 수용에
        // 사용하지만, 행 컷이 이 공간까지 쓰면 표 조각이 꼬리말이나 본문 경계에
        // 걸려 잘릴 수 있다.
        let mut table_available = (available - st.layout.pagination_tolerance_px).max(0.0);

        // Cut projection also depends on the document's full body height.
        // Prime it before filling CellUnit caches, as actual paint does, so a
        // small page cannot cache the 900px fallback's different child ledger.
        let layout_engine = crate::renderer::layout::LayoutEngine::new(self.dpi);
        self.prime_section_cell_context(&layout_engine);
        layout_engine.set_layout_profile(st.profile);
        layout_engine.prime_column_layout_env(&st.layout);
        // 행 컷 측정도 같은 렌더링의 일부이므로 조판기와 동일한 표 출처를 사용한다.
        layout_engine
            .set_render_normalization_overlay(std::sync::Arc::clone(&self.render_normalization));
        // [hwpx-cowork] 칸 유닛의 줄 구성도 문서의 기억을 쓴다(측정과 같은 결과를 다시 나누지 않는다).
        layout_engine.set_cell_compose_memo(self.cell_compose_memo.clone());
        let _geometry_rows = layout_engine.table_rows_scope(row_geometry_table);
        let _host_rows = layout_engine.table_rows_scope(table);
        layout_engine.remember_stored_frame_rows(row_geometry_table, &mt.row_heights);
        // [Task #993] rowspan(row_span>1) 셀이 걸친 행 — 컷 모델(advance_row_cut)은
        // row_span==1 셀만 다루므로 rowspan 셀 높이를 측정하지 못한다. 구현계획서
        // §4대로 rowspan 행은 MeasuredTable 행 높이를 권위로 쓴다(렌더러도 동일).
        let rowspan_touched = row_geometry_table.rows_touched_by_rowspans(row_count);
        // [Task #993/#1022] 행별 전체 높이(fresh, 빈 컷). HeightMeasurer 와 정합된
        // row_cut_content_height(셀별 max(cell.height, content+pad_cell) 의 행 max)
        // 로 측정해 렌더러와 단일 측정 공간을 공유한다.
        //
        // rowspan 행은 기본적으로 저장 행 높이(MeasuredTable)를 기준으로 삼는다. 다만
        // 같은 행의 row_span==1 셀 내용이 저장 행 높이를 초과하면, 저장 높이가 실제
        // 셀 내용보다 작게 기록된 경우이므로 컷 높이를 쓴다.
        // 이 판정은 파일명/페이지가 아니라 표 셀 내용 높이와 저장 행 높이의 차이에 근거한다.
        let row_has_stored_square_picture_flow = |row: usize| {
            if !st.profile.hwp5_stored_pagination_layout()
                || !matches!(
                    row_geometry_table.layout_page_break(),
                    crate::model::table::TablePageBreak::RowBreak
                )
            {
                return false;
            }
            layout_engine
                .cells_starting_on_row(row_geometry_table, row)
                .any(|cell| {
                    cell.row as usize == row
                        && cell.row_span == 1
                        && cell.paragraphs.iter().enumerate().any(|(para_idx, para)| {
                            para.controls.iter().enumerate().any(|(control_idx, _)| {
                                stored_square_picture_has_adjacent_text(cell, para_idx, control_idx)
                            })
                        })
                })
        };
        // 저장 줄 없는 빈 문단이 비-TAC 어울림 그림·도형만 앵커한 칸은 cell_units 가
        // 400HU 자리 줄·개체 높이(오프셋 제외)·뒤 줄을 세로로 쌓는다. 측정과 그리기는
        // 같은 칸을 `max(글줄, 개체 바닥)` 으로 잰다(height_measurer 의 wrap_bottom).
        // 온전한 행 높이를 쌓기 값으로 예약하면 표 뒤 흐름이 그 차이만큼 내려간다.
        // 칸 안에서 앵커 문단 뒤에 다른 문단이 이어질 때만 그 뒤 줄이 개체 옆에 놓여
        // 쌓기가 과대해진다. 앵커 문단 하나뿐인 그림 앵커 칸은 쌓기 예약을 유지한다 —
        // 줄이면 다음 작은 표의 머리행이 쪽 끝에 홀로 남는다.
        let unstored_stamp_table = !row_geometry_table.common.treat_as_char
            && crate::renderer::para_has_no_stored_line_segs(para)
            && para.text.trim().is_empty();
        let row_has_unstored_square_object_anchor = |row: usize| {
            unstored_stamp_table
                && layout_engine
                    .cells_starting_on_row(row_geometry_table, row)
                    .any(|cell| {
                        cell.row as usize == row
                            && cell.row_span == 1
                            && cell.paragraphs.split_last().is_some_and(|(_, anchors)| {
                                anchors.iter().any(|cell_para| {
                                    crate::renderer::para_has_no_stored_line_segs(cell_para)
                                        && cell_para.text.trim().is_empty()
                                        && cell_para.controls.iter().any(|control| {
                                            let common = match control {
                                                Control::Picture(pic) => &pic.common,
                                                Control::Shape(shape) => shape.common(),
                                                _ => return false,
                                            };
                                            !common.treat_as_char
                                                && matches!(
                                                    common.text_wrap,
                                                    crate::model::shape::TextWrap::Square
                                                )
                                        })
                                })
                            })
                    })
        };
        let cut_row_h: Vec<f64> = (0..row_count)
            .map(|r| {
                let has_single_row_cells = layout_engine
                    .cells_starting_on_row(row_geometry_table, r)
                    .any(|c| c.row_span == 1);
                let row_cut_h = if row_has_stored_square_picture_flow(r)
                    || row_has_unstored_square_object_anchor(r)
                {
                    // native HWP5 RowBreak stores the adjacent text LINE_SEG ladder as
                    // the authoritative row height. Recomputing this whole row from
                    // cell_units would add the same Square flow band again.
                    mt.row_heights[r]
                } else if has_single_row_cells {
                    layout_engine.row_cut_content_height(row_geometry_table, r, &[], &[], styles)
                } else {
                    0.0
                };
                let row_content_exceeds_stored =
                    has_single_row_cells && row_cut_h > mt.row_heights[r];
                let allow_rowspan_content_height = row_content_exceeds_stored;
                if rowspan_touched[r] && (!has_single_row_cells || !allow_rowspan_content_height) {
                    mt.row_heights[r]
                } else if has_single_row_cells {
                    row_cut_h
                } else {
                    mt.row_heights[r]
                }
            })
            .collect();
        // 온전한 행을 받는 경로는 실제 paint footprint를 예약한다. 셀 선언
        // 높이에 비해 패딩이 과대하면 내용 컷은 축소된 패딩을 쓰지만, 전체 행은
        // MeasuredTable의 콘텐츠+패딩 높이를 그린다(#7234). 부분 컷 좌표는 유지한다.
        // 중첩 표 등 컷 높이를 실제 배치에도 쓰는 행은 같은 owner 판정으로 제외한다.
        let painted_row_heights = layout_engine.resolve_row_heights_trusting_declared(
            row_geometry_table,
            row_geometry_table.col_count as usize,
            row_count,
            Some(mt),
            styles,
            row_geometry_table.common.treat_as_char,
            false,
        );
        // CellBreak의 선언 상자가 온전한 앞 행들의 실제 paint 높이 합과 닫히면
        // 그 상자는 전체 표가 아닌 첫 저장 조각의 소유를 기록한다. 원점은 현재
        // 배치가 정하며, 이 결과는 같은 행 스캔의 종료 경계에만 전달한다.
        let declared_cellbreak_prefix_end = (st.profile.hwp5_stored_pagination_layout()
            && !st.profile.session_edited()
            && !para.stored_text_partition_is_dirty()
            && !para_has_visible_text(para)
            && !self
                .render_normalization
                .table_text_reflowed(row_geometry_table)
            && std::ptr::eq(row_geometry_table, table)
            && table.layout_page_break() == crate::model::table::TablePageBreak::CellBreak
            && !table.common.treat_as_char
            && is_para_topbottom_float(&table.common)
            && table.common.height > 0
            && table.common.height <= i32::MAX as u32
            && table.cells.iter().all(|cell| cell.row_span == 1)
            && para.line_segs.len() == 1
            && para
                .line_segs
                .iter()
                .all(|line| !is_synthetic_line_seg(line)))
        .then(|| {
            let frame = hwpunit_to_px(table.common.height as i32, self.dpi);
            let mut bottom = 0.0;
            for (row, height) in painted_row_heights
                .iter()
                .enumerate()
                .take(row_count.saturating_sub(1))
            {
                if !layout_engine.whole_fragment_row_uses_measured_height(row_geometry_table, row)
                    || table
                        .cells
                        .iter()
                        .filter(|cell| usize::from(cell.row) == row)
                        .any(|cell| {
                            cell.dirty_flag
                                || cell.paragraphs.iter().any(|paragraph| {
                                    paragraph.stored_text_partition_is_dirty()
                                        || paragraph.cell_format_vpos_dirty
                                        || paragraph.line_segs.is_empty()
                                        || paragraph.line_segs.iter().any(|line| {
                                            line.line_height <= 0 || is_synthetic_line_seg(line)
                                        })
                                })
                        })
                {
                    return None;
                }
                bottom += height + if row > 0 { cs } else { 0.0 };
                let roundoff =
                    f64::EPSILON * (bottom.abs() + frame.abs()).max(1.0) * (row + 2) as f64;
                if (bottom - frame).abs() <= roundoff {
                    return Some(row + 1);
                }
                if bottom > frame {
                    return None;
                }
            }
            None
        })
        .flatten();
        // 선언 높이가 첫 저장 조각만 나타내는 표는 전체 MeasuredTable 높이를
        // 행별 예약으로 되돌려 넣을 수 없다. 전체 행의 paint 합과 선언 object
        // 상자가 일치할 때만 같은 온전한 표의 패딩 차이라고 입증된다.
        let declared_whole_table_matches_paint = row_geometry_table.common.height > 0
            && (painted_row_heights
                .iter()
                .zip(&cut_row_h)
                .enumerate()
                .map(|(row, (painted, cut))| {
                    // 중첩 행은 아래 paint에서도 내용 컷 높이를 소비한다. 서로 다른
                    // 소유자의 높이를 모두 MeasuredTable로 합치면 짧은 중첩 꼬리가
                    // 있는 표의 앞 행까지 과예약한다(76076 p81).
                    if layout_engine
                        .whole_fragment_row_uses_measured_height(row_geometry_table, row)
                    {
                        *painted
                    } else {
                        *cut
                    }
                })
                .sum::<f64>()
                + cs * row_count.saturating_sub(1) as f64
                - hwpunit_to_px(row_geometry_table.common.height as i32, self.dpi))
            .abs()
                <= 0.1;
        let whole_row_fit_h: Vec<f64> = cut_row_h
            .iter()
            .zip(&painted_row_heights)
            .enumerate()
            .map(|(row, (cut, painted))| {
                let padding_explains_drift = layout_engine
                    .whole_row_height_diff_is_padding_reduction(
                        row_geometry_table,
                        row,
                        *cut,
                        *painted,
                    );
                if stored_rewinding_rowbreak_uses_painted_row_footprint
                    || layout_engine
                        .reflowed_fragment_row_uses_measured_height(row_geometry_table, row)
                {
                    // 온전한 행은 실제 배치가 소유한 측정 높이를 함께 예약한다.
                    // 재조판에서는 원본 저장 프레임이나 저장 안전 여유를 재사용하지 않는다.
                    cut.max(mt.row_heights[row])
                } else if (declared_whole_table_matches_paint && padding_explains_drift
                    || layout_engine.stored_whole_row_padding_frame(
                        row_geometry_table,
                        row,
                        *cut,
                        *painted,
                    ))
                    && layout_engine
                        .whole_fragment_row_uses_measured_height(row_geometry_table, row)
                {
                    cut.max(*painted)
                } else {
                    *cut
                }
            })
            .collect();
        // 첫 저장 프레임의 잔여도 스캔이 수용하는 앞 행의 물리 원점으로 계산한다.
        // 중간 paint 높이 해소가 캐시에 남으면 같은 컷을 받은 뒤 끝 행을 다시 늘린다.
        layout_engine.remember_stored_frame_rows(row_geometry_table, &whole_row_fit_h);
        // p106은 paint footprint 기준 row 0–3이 body bottom보다 3.9px 앞에서
        // 끝나지만, 한컴은 다음 행을 이어받기 조각으로 소유한다. 이 4px은 저장
        // 되감김 첫 조각의 꼬리말 경계에 있는 기존 여유이며 전역 안전
        // margin이 아니다. partial row와 continuation에는 적용하지 않는다.
        const STORED_REWIND_FIRST_FRAGMENT_PAINT_FOOTER_GUARD_PX: f64 = 4.0;
        let first_fragment_painted_row_footer_guard =
            if stored_rewinding_rowbreak_uses_painted_row_footprint
                // 가시 호스트가 표의 양수 오프셋 구간을 점유하면 남은 오프셋만
                // 조각을 내린다. 이 경로는 정확한 기존 각주 경계를 이미 쓰므로
                // 빈 호스트 안전값까지 다시 빼면 캡션을 복원한 표27의 들어가는
                // 마지막 행이 약1px 차이로 불필요하게 이월된다.
                && !native_hwp5_rowbreak_host_precedes_first_fragment(para, table)
                && whole_row_fit_h
                    .iter()
                    .zip(&cut_row_h)
                    .any(|(painted, cut)| painted > &(cut + 0.5))
            {
                STORED_REWIND_FIRST_FRAGMENT_PAINT_FOOTER_GUARD_PX
            } else {
                0.0
            };

        // [Task #1046 Stage 1] 분할 표 cut 행높이 vs 렌더러 MeasuredTable 행높이 비교.
        if std::env::var("RHWP_TABLE_DRIFT").is_ok() {
            let cut_sum: f64 = cut_row_h.iter().sum();
            let mt_sum: f64 = mt.row_heights.iter().sum();
            eprintln!(
                "TABLE_CUT_DRIFT: pi={} sec={} cut_sum={:.1} mt_sum={:.1} diff={:+.1} cut_rows={:?} mt_rows={:?}",
                para_idx, st.section_index, cut_sum, mt_sum, mt_sum - cut_sum,
                cut_row_h.iter().map(|h| (h * 10.0).round() / 10.0).collect::<Vec<_>>(),
                mt.row_heights.iter().map(|h| (h * 10.0).round() / 10.0).collect::<Vec<_>>(),
            );
        }

        // [hwpx-cowork] 2026-11-30 주석 K13b: 각주 몫은 기록(`note_share_px`) — 본문 한도 셈은 `note_limited_body_height` 하나.
        // [hwpx-cowork] 2026-12-08: 각주 몫은 개체 예산 판(`object_note_limited_body_height` — 본문 제한 0 표는 이 쪽 본문 각주를 보지 않음).
        let actual_first_boundary = st.object_note_limited_body_height(&table.common);
        let source_single_cell_row_frames = paragraphs_all.get(para_idx + 1).and_then(|next| {
            layout_engine.native_single_cell_source_row_frames(para, next, table, styles)
        });
        let source_single_cell_first_frame_fits = st.col_count == 1
            && std::ptr::eq(table, row_geometry_table)
            && ft.table_footnotes.is_empty()
            && source_single_cell_row_frames.is_some_and(|frame| {
                let base = st.vpos_page_base.unwrap_or(0);
                frame.opening_anchor_hu >= base
                    && frame.opening_table_top_hu >= frame.opening_anchor_hu
                    && frame
                        .opening_table_top_hu
                        .checked_sub(base)
                        .is_some_and(|top| {
                            hwpunit_to_px(top, self.dpi) + frame.opening_height
                                <= actual_first_boundary
                        })
            });
        let empty_opening_row_frame = (st.col_count == 1
            && std::ptr::eq(table, row_geometry_table))
        .then(|| paragraphs_all.get(para_idx + 1))
        .flatten()
        .and_then(|next| {
            layout_engine.saved_picture_row_empty_opening_frame(para, next, table, styles)
        })
        .filter(|frame| {
            let positive_offset =
                hwpunit_to_px((table.common.vertical_offset as i32).max(0), self.dpi);
            st.current_height > 0.0
                && st.current_height
                    + ft.host_spacing.before
                    + positive_offset
                    + frame.opening_height
                    <= actual_first_boundary + 0.5
                && frame.continuation_height <= base_available
        });

        // [#3738 Stage 9/17] RowBreak 표의 셀 각주를 첫 행 전부터 전부 예약하면,
        // 표가 여러 physical page로 나뉘는 경우에도 첫 fragment가 통째로 밀린다.
        // 실제로 표 25(pi=885)는 18개 URL 각주 667px을 먼저 빼서 p78의 표 시작을
        // 막고, 마지막 fragment에 전부 등록해 p80 표 위로 겹쳤다. native HWP5의
        // rowspan 없는 RowBreak 표는 fragment를 먼저 확정한 뒤 그 page에 들어가는
        // 각주만 순서대로 queue한다. HWPX와 rowspan/intra-row ownership은 기존 경로를
        // 유지한다.
        let no_table_note_available = {
            let projected = st.projected_footnote_height(0.0, 0);
            (st.base_available_height()
                - projected
                - st.current_zone_y_offset
                - st.layout.pagination_tolerance_px)
                .max(0.0)
        };
        // [#3820 Stage 11] p174의 표 46처럼 1×1 빈-host RowBreak 표도 실제 셀은
        // 여러 physical fragment로 나뉠 수 있다. 이 형상에 표 전체 각주를 먼저
        // 예약하면, 첫 marker(223)가 현쪽에 있더라도 그림과 뒤 문단을 위한 본문
        // 공간까지 빼앗아 p174→p176으로 한 쪽씩 늦어진다. 한글은 첫 fragment에는
        // marker만 두고, 다음 fragment의 footer lane에 223–231을 둔다.
        //
        // 일반 단일 행 표까지 queue로 넓히면 작은 고정-height 표의 각주 ownership이
        // 바뀐다. native HWP5·비-TAC·TopAndBottom·빈 host·RowBreak·1×1,
        // 8개 이상 각주, 그리고 measured 높이가 declared 높이의 1.5배를 넘는
        // 실제 대형 cell이라는 저장/측정 계약을 모두 요구한다. 최소 한 줄만
        // 시작할 수 있는 본문 여백도 확인해, 빈 조각을 만드는 경우는 제외한다.
        let native_hwp5_oversized_single_row_fragment_queues_footnotes =
            !table.common.treat_as_char
                && st.profile.hwp5_stored_pagination_layout()
                && is_para_topbottom_float(&table.common)
                && matches!(
                    table.layout_page_break(),
                    crate::model::table::TablePageBreak::RowBreak
                )
                && !para_has_visible_text(para)
                && row_count == 1
                && table.cells.len() == 1
                && ft.table_footnote_count >= 8
                && table_total > declared_object_total * SINGLE_ROW_DECLARED_TRUST_MAX_RATIO
                && st.current_height > 0.5
                && no_table_note_available >= st.current_height + MIN_TOP_KEEP_PX + 0.5;
        // 한컴이 cell-footnote의 첫 두 stored line을 모두 `vpos=0`으로 저장한
        // 경우에는 표가 작고 terminal이어도 각주 자체가 physical page 둘을
        // 소유한다(p176 note 234). 전체 각주를 먼저 예약하는 일반 경로에서는
        // 이 명시적 경계를 보존할 수 없으므로 fragment queue가 맡는다.
        let native_hwp5_stored_page_footnote_split = ft.table_footnotes.iter().any(|note| {
            note.fragment_split
                .is_some_and(|split| split.force_next_page)
        });
        // 각 각주가 통째 단위여도 수용한 RowBreak 본문 조각이 각주 큐를 소유한다.
        // 각주 내부 재시작은 그 각주의 앞·뒤 조각을 선택하며,
        // 다른 조각의 각주를 이월하기 위한 필수 조건이 아니다.
        // 진입점의 통째 표 예약과 편집·재조판 경로에는 적용하지 않는다.
        let hwpx_saved_single_cell_frame = (!ft.table_footnotes.is_empty())
            .then(|| layout_engine.saved_single_cell_opening_frame_cut(table, styles))
            .flatten()
            .filter(|(_, height)| no_table_note_available >= st.current_height + height);
        let hwpx_stored_table_footnote_queue = st.profile.hwpx_stored_layout()
            && !st.profile.session_edited()
            && !self.render_normalization.table_text_reflowed(table)
            && is_para_topbottom_float(&table.common)
            && st.col_count == 1
            && (table.row_count > 1 || hwpx_saved_single_cell_frame.is_some());
        let queue_table_footnotes = !table.common.treat_as_char
            && (st.profile.hwp5_stored_pagination_layout() || hwpx_stored_table_footnote_queue)
            && matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            && !ft.table_footnotes.is_empty()
            // 병합 셀 각주의 마지막 조각 소유는 emit의 같은 큐가 판정한다.
            // 여기서 병합 셀을 제외하면 그 경로에 도달하지 못하고 표 전체
            // 각주를 첫 조각 예산에서 미리 예약하게 된다.
            && table.cells.iter().all(|cell| cell.row_span >= 1)
            && ((row_count > 1
                // 기존 page의 일반 각주는 유지한 채, 표 첫 행만은 실제로 시작할 수 있어야 한다.
                && no_table_note_available >= st.current_height + cut_row_h[0] + 0.5)
                || empty_opening_row_frame.is_some()
                || hwpx_saved_single_cell_frame.is_some()
                || native_hwp5_oversized_single_row_fragment_queues_footnotes
                || native_hwp5_stored_page_footnote_split);
        if queue_table_footnotes {
            if std::env::var("RHWP_TABLE_DRIFT").is_ok() {
                eprintln!(
                    "TABLE_FOOTNOTE_QUEUE pi={} rows={} notes={} no_table_available={:.1} cur_h={:.1}",
                    para_idx,
                    row_count,
                    ft.table_footnote_count,
                    no_table_note_available,
                    st.current_height,
                );
            }
            // 이미 이 쪽에 속한 저장 각주는 paint와 같은 선택 줄 상자로 예약한다.
            // 뒤 표 각주의 큐를 여는 것과 현재 각주 영역의 높이는 별개 소유다.
            let current_painted_note_height = (st.col_count == 1)
                .then(|| {
                    crate::renderer::typeset::notes::footnotes::measure::BodyFootnoteMeasure {
                        engine: self,
                        styles,
                    }
                    .stored_current_area_height(st, paragraphs_all)
                })
                .flatten();
            if let Some(height) = current_painted_note_height {
                st.reserve_painted_footnote_area(height);
            }
            total_footnote = st.projected_footnote_height(0.0, 0);
            available =
                (st.base_available_height() - total_footnote - st.current_zone_y_offset).max(0.0);
            // row cut과 문서 저장 높이의 sub-pixel 변환 차이로, 기준 PDF에서
            // 정확히 바닥에 닿는 마지막 행을 불필요하게 다음 fragment로 보내지
            // 않도록 이 작은 queue 경로에만 round-off 여유를 준다. 위의 대형
            // 단일-cell 계약은 그림 66 뒤 마지막 1줄을 2.4px 차이로 p175에
            // 남기는 실제 HWP5 저장 반올림도 함께 보정한다. 이 값은 해당
            // footnote-queue 형상에만 적용되며 일반 표의 body 경계를 넓히지 않는다.
            let queue_footer_roundoff_slack =
                if native_hwp5_oversized_single_row_fragment_queues_footnotes {
                    4.0
                } else {
                    1.0
                };
            table_available = (available - st.layout.pagination_tolerance_px
                + queue_footer_roundoff_slack)
                .min(st.base_available_height() + queue_footer_roundoff_slack)
                .max(0.0);
            st.mark_fragment_footnotes_queued((para_idx, ctrl_idx));
        }

        // 첫 행이 남은 공간보다 크면 다음 페이지로 (인트라-로우 분할 가능성 확인).
        let host_frame = (
            st.pages.len(),
            st.current_column,
            st.current_zone_y_offset.to_bits(),
        );
        // 첫 조각의 괘선은 문단 기준이며 통째 개체는 바깥 여백 상자를 포함한다.
        // 원본 프레임은 소유 단이 같을 때만 재사용한다. 일반 문단 프레임은
        // 배제 영역을 만들기 전에 변환해 행 예산과 실제 배치에서 함께 소비한다.
        let source_control_frame =
            closed_source_frame_placement.filter(|_| closed_source_frame_key == host_frame);
        // 계산된 호스트 배치는 이미 현재 글줄의 점유 끝으로 인증됐다.
        // 저장 줄 전용 질의로 다시 거부하면 편집 후 호스트가 표 뒤에 중복 방출된다.
        // 빈 개체 앵커는 계산 줄이 있어도 별도 텍스트 공간을 소유하지 않는다.
        // [hwpx-cowork] 2026-11-24 저장 줄 없는 공백뿐 host 도 글 있는 host(`para_float_host_has_text`).
        let host_owns_opening_line = (fmt.computed_host_lines.is_some()
            && crate::renderer::float_placement::para_float_host_has_text(para))
            || crate::renderer::float_placement::partial_table_opening_host_owns_lead(
                para, table, ctrl_idx, false,
            );
        let frame_host_band_top = st.take_frame_host_table_band_top(para_idx, ctrl_idx);
        // [hwpx-cowork] 2026-12-07 개체 크기·자리(vertical_offset) → 기록과 줄 상자 겹침: `place_frame_host_objects` 가
        // 나뉘는 자리차지 표 위에 host 줄(전체 또는 앞부분)을 이미 확정했으면 첫 조각 원점은
        // 그 결정의 바깥 위끝 + 바깥 위 여백 하나로 맞춘다(예산·조각 기록·그리기 공통).
        let band_host_placement = frame_host_band_top.map(|band_top_px| {
            let top = band_top_px + hwpunit_to_px(i32::from(table.outer_margin_top), self.dpi);
            crate::renderer::float_placement::ParagraphFloatPlacement {
                flow: crate::renderer::float_placement::ParagraphFloatFlow::NextLine,
                anchor_y: placement_para_start_height,
                stored_host_origin: None,
                stored_successor_line_origin: None,
                table_left: None,
                table_top: top,
                occupied_bottom: top
                    + ft.effective_height
                    + hwpunit_to_px(i32::from(table.outer_margin_bottom), self.dpi),
            }
        });
        // [hwpx-cowork] 2026-12-07 저장 줄 있는 문단은 띠 위끝 넘기기로 첫 조각 원점(위끝)만 옮기고, 그 문단의 배치
        // 기록(흐름 꼴·앵커·뒤 줄 인증)은 종전 길 그대로 둔다 — 그 문단의 흐름은 저장 줄 기록이 맡는다(`Exclusion`).
        // 띠 배치(`NextLine`, 바닥 = 표 전체)로 바꾸면 나뉜 표의 끝 조각 뒤 문단을 닫을 때 그 기록 + host 아래 간격으로
        // 흐름을 다시 내린다 — 한/글 2022 줄 기록(뒤 문단 = 끝 조각 바로 아래): 1613000-202500122_urban_mixed_use_report
        // 구역 4 문단 141(→ 142 +1254), 6500000-201700118_jeju_tourism_education_plan 문단 434·456(→ +298·+296),
        // oda-1092000-201600017 문단 1281(→ 1282 +295). 종전 길의 배치가 없으면 띠 배치를 쓴다.
        let stored_band_placement = band_host_placement
            .filter(|_| !crate::renderer::para_has_no_stored_line_segs(para));
        let fragment_host_placement = if let Some(band) =
            band_host_placement.filter(|_| stored_band_placement.is_none())
        {
            Some(band)
        } else {
        let base_host_placement = if computed_host_tail.is_some() {
            // prefix·표 위 여백은 entry의 같은 계획이 이미 소비했다.
            // 마지막 호스트 줄의 높이나 양수 offset을 다시 가산하지 않는다.
            unconstrained_host_placement
        } else {
            source_control_frame.or_else(|| {
            unconstrained_host_placement
                .filter(|_| placement_para_start_height + fmt.height_for_fit <= available)
                .map(|placement| {
                    // 저장 글줄과 공유한 원점이 있는 글 앞 앵커는 entry에서
                    // 이미 앞 간격 이전 문단 원점으로 만들었다. 같은 간격을
                    // 다시 빼지 않는다. 원점 인증이 없는 기존 흐름 앵커와
                    // 계산 줄·글 끝 앵커는 기존 첫 조각 변환을 유지한다.
                    let anchor_includes_before = fmt.computed_host_lines.is_some()
                        || placement.stored_host_origin.is_none()
                        || !crate::renderer::float_placement::ParagraphFloatPlacement::stored_head_host_lines_are_valid(
                            para, table, ctrl_idx,
                        );
                    let applied_before = if anchor_includes_before
                        && placement_para_start_height > 0.0
                    {
                        fmt.spacing_before
                    } else {
                        0.0
                    };
                    // 빈 개체 앵커에는 표 앞에서 소비할 독립 글줄이 없다.
                    // 실제 paint와 같은 호스트 소유 질의로 첫 조각의 하한을 정한다.
                    let host_line_height = if host_owns_opening_line { fmt.computed_host_lines.as_ref().map_or_else(
                        || {
                            para.line_segs
                                .last()
                                .map_or(0.0, |line| hwpunit_to_px(line.line_height, self.dpi))
                        },
                        |lines| lines.last().map_or(0.0, |line| line.height),
                    ) } else { 0.0 };
                    let reflow_empty_host =
                        crate::renderer::float_placement::empty_table_host_uses_shared_formatted_box(
                            para, table, Some(&placement),
                        );
                    let keeps_empty_outer_box = reflow_empty_host
                        || (!host_owns_opening_line && !crate::renderer::float_placement::para_float_host_has_text(para));
                    let mut fragment = if keeps_empty_outer_box {
                        // 빈 앵커의 앞 간격·바깥 위 여백은 이미 개체 상자에 있다.
                        // 글줄 하한으로 재변환하면 그 원점을 버리므로 상자를 보존한다.
                        let mut fragment = placement;
                        fragment.stored_successor_line_origin = None;
                        fragment
                    } else {
                        placement.for_first_fragment(
                            table,
                            placement_para_start_height,
                            applied_before,
                            host_line_height,
                            self.dpi,
                        )
                    };
                    // 전체 개체 상자를 첫 조각으로 바꾸면서 빠진 바깥 위 여백도
                    // 예약·배치가 소비할 같은 원점에 한 번만 포함한다.
                    // 저장 줄 없이 계산한 host 글줄은 `from_computed_*host` 가 모든 글줄이 문단
                    // 기준 오프셋 위끝 전에 끝날 때만 이 배치를 만든다 — 저장 글줄이 표 앞에서
                    // 끝나는 #7531 형상과 같은 독립 밴드라 글줄이 표 위 여백을 소유하지 않는다.
                    // 첫 조각 예산(`host_before_overhead`)은 이미 그 여백을 예약하므로 원점도
                    // 같이 연다(70833 12쪽 `pi=83`: 한/글 2020 괘선 275.06px = 제목 줄 상단
                    // 235.6 + 오프셋 23.79 + 바깥 위 1.88 + 캡션 2.67 + 캡션 간격 11.33).
                    if !keeps_empty_outer_box
                        && (crate::renderer::float_placement::stored_hwpx_cut_owns_outer_frame(
                            st.profile.hwpx_stored_layout() && !st.profile.hwp5_origin_hwpx() && !st.profile.session_edited(),
                            para, table,
                        ) || crate::renderer::float_placement::stored_body_filling_rowbreak_frame(
                        para,
                        table,
                        st.layout.body_area.height,
                        self.dpi,
                        st.profile.hwpx_stored_layout(),
                        st.profile.session_edited(),
                    ) || crate::renderer::float_placement::column_rowbreak_fragment_opens_outer_top(
                        false,
                        (st.profile.hwpx_stored_layout()
                            || self.profile.get().hwp5_stored_pagination_layout()).then_some(para),
                        table,
                        false,
                        0,
                        &[],
                        false,
                    ) || crate::renderer::float_placement::empty_host_cellbreak_fragment_repeats_outer_margin(
                        st.profile.hwpx_stored_layout() || self.profile.get().hwp5_stored_pagination_layout(),
                        para, table,
                    ) || ((st.profile.hwp5_stored_pagination_layout()
                        || st.profile.hwpx_stored_layout())
                        && !st.profile.session_edited()
                        && matches!(table.layout_page_break(), crate::model::table::TablePageBreak::RowBreak)
                        && crate::renderer::float_placement::ParagraphFloatPlacement::stored_host_lines_are_valid(
                            para, table, ctrl_idx,
                        )) || (crate::renderer::float_placement::para_float_host_has_text(para)
                        && fmt.computed_host_lines.is_some())) {
                        let top_margin = hwpunit_to_px(table.outer_margin_top as i32, self.dpi);
                        fragment.table_top += top_margin;
                        fragment.occupied_bottom += top_margin;
                    }
                    constrain_host_placement.constrain(fragment, st)
                })
        })
        };
        match (stored_band_placement, base_host_placement) {
            (Some(band), Some(mut base)) => {
                let dy = band.table_top - base.table_top;
                base.table_top = band.table_top;
                base.occupied_bottom += dy;
                Some(base)
            }
            (Some(band), None) => Some(band),
            (None, base) => base,
        }
        };
        // 닫힌 폭0 개체 앵커는 표 공간을 소유하며 별도 빈 글줄을 전진시키지 않는다.
        // 실제 호스트 텍스트가 있는 내부 개체는 그 글줄의 기존 소유를 유지한다.
        // 계산한 앞·뒤 줄 계획은 entry와 continuation이 각 범위를 방출한다.
        // 같은 호스트 전체를 여기서 다시 pre-emit하면 첫 조각과 끝 조각에 중복된다.
        let host_owns_text_lines = computed_host_tail.is_none()
            && host_owns_opening_line
            && !crate::renderer::float_placement::empty_table_host_uses_shared_formatted_box(
                para,
                table,
                fragment_host_placement.as_ref(),
            )
            && (source_control_frame.is_none() || crate::renderer::float_placement::para_float_host_has_text(para));
        if std::env::var("RHWP_TABLE_DRIFT").is_ok() {
            eprintln!(
                "TABLE_FRAGMENT_HOST pi={para_idx} ci={ctrl_idx} source={source_control_frame:?} placement={fragment_host_placement:?} owns_lines={host_owns_text_lines} line_count={} computed_lines={} flow={:.6} origin={placement_para_start_height:.6}",
                fmt.line_heights.len(),
                fmt.computed_host_lines.as_ref().map_or(0, Vec::len),
                st.current_height,
            );
        }
        if host_owns_text_lines
            // [hwpx-cowork] 2026-11-30 K9e ③: 들머리가 맡긴 문단의 표를 대기열로 보낼 때는 앞 글을 여기서 내지 않는다 — 들머리가 이 단에 든다고
            // 확인한 글줄 계획을 고리 끝 틀 길이 짓는다(두 번 내지 않음).
            && !frame_pushed_queue
            // [hwpx-cowork] 2026-12-07: 앞/뒤 분할 문단은 앞 줄을 이미 확정했고 뒤 줄은 끝 조각 뒤에서
            // `commit_object_host_tail_rows_with_storage` 가 짓는다 — 여기서 `pre_emitted_host_paras` 표지를
            // 미리 세우면 끝 조각이 틀 길 맡김을 건너뛴다.
            && !st.has_frame_host_line_tail(para_idx)
            && fragment_host_placement.is_some()
            && !st.pre_emitted_host_paras.contains(&para_idx)
        {
            // 첫 조각과 이월 모두 같은 계산 줄을 소비한다. 저장 줄로 재측정하지 않는다.
            let already_emitted = st.current_items.iter().any(|item| {
                matches!(item,
                PageItem::FullParagraph { para_index }
                | PageItem::PartialParagraph { para_index, start_line: 0, .. }
                if *para_index == para_idx)
            });
            if !already_emitted {
                st.append_item(PageItem::PartialParagraph {
                    para_index: para_idx,
                    start_line: 0,
                    end_line: fmt.line_heights.len(),
                });
                let host_h = fmt.line_advances_sum(0..fmt.line_heights.len());
                st.align_flow_to(st.current_height.max(placement_para_start_height + host_h));
                let host_trailing_spacing =
                    fmt.line_spacings.last().copied().unwrap_or(0.0).max(0.0);
                st.record_pre_emitted_host_height(para_idx, host_h, host_h - host_trailing_spacing);
            }
            // [hwpx-cowork] upstream v0.9.1 #8808 + #9074: host 줄을 같은 문단의 앞 형제가 이미 냈어도 표 위 틈은 같다 —
            // 그 틈에 드는 후속 문단을 이 쪽에 먼저 채운다(`fill_float_band_gap_successors`). K9e ③ 들머리가 맡긴 문단
            // (`frame_pushed_queue`)은 위 조건에서 이미 빠진다(글줄 계획을 고리 끝 틀 길이 짓는다).
            if let Some(table_top) = fragment_host_placement.as_ref().map(|p| p.table_top) {
                self.fill_float_band_gap_successors(
                    st,
                    para_idx,
                    para,
                    table,
                    table_top,
                    paragraphs_all,
                    composed_all,
                    styles,
                );
            }
            st.mark_pre_emitted_host(para_idx);
        }
        // [hwpx-cowork] Compute caption ownership before the first-row fit
        // gate. The gate and the fragment scanner must reserve the same top
        // caption; otherwise a forced first row can overflow its real budget.
        let caption_is_top = para
            .controls
            .get(ctrl_idx)
            .and_then(|c| {
                if let Control::Table(t) = c {
                    t.caption
                        .as_ref()
                        .map(|cap| matches!(cap.direction, CaptionDirection::Top))
                } else {
                    None
                }
            })
            .unwrap_or(false);

        let host_line_spacing_for_caption =
            crate::renderer::float_placement::block_table_caption_host_spacing_px(
                para, table, self.dpi,
            );
        let caption_base_overhead = {
            let ch = ft.caption_height;
            if ch > 0.0 {
                let cs_val = para
                    .controls
                    .get(ctrl_idx)
                    .and_then(|c| {
                        if let Control::Table(t) = c {
                            t.caption
                                .as_ref()
                                .map(|cap| hwpunit_to_px(cap.spacing as i32, self.dpi))
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0.0);
                ch + cs_val
            } else {
                0.0
            }
        };
        let caption_overhead = if caption_base_overhead > 0.0 && !caption_is_top {
            caption_base_overhead + host_line_spacing_for_caption
        } else {
            caption_base_overhead
        };
        let first_top_caption_overhead = if caption_is_top { caption_overhead } else { 0.0 };
        // Task #398: rowspan>1 셀이 행 0의 시작점이면 블록 전체 높이로 판정.
        // [Task #1046 Stage 2] 첫(비연속) fragment 의 렌더러 y_start 점프 — host_spacing.before
        // 와 문단 기준 양수 vertical_offset — 를 잔여공간에서 차감한다.
        // 종전엔 미차감해 잔여를 과대평가 → 첫 행이 실제 안 들어가는데도 가드를 통과시켜
        // 일반 행 강제 배치 경로가 통째로 밀어넣어 본문 초과(예: pi=242 vert_off 38px,
        // 잔여 65.4px 로 보였으나 실가용 23.4px < 행0 34.9px). 루프 내 page_avail
        // (host_before_overhead/vert_offset_overhead) 와 동일 overhead 를 가드에도 적용.
        let (first_frag_overhead, first_fragment_outer_bottom) = {
            let (host_before, fragment_outer_bottom) = partial_rowbreak_fragment_spacing_px(
                Some(para),
                table,
                ft.host_spacing.before,
                false,
                ft.strict_following_plain_text_fit || computed_host_tail.is_some(),
                computed_host_tail.is_some() || crate::renderer::float_placement::empty_host_cellbreak_fragment_repeats_outer_margin(
                    self.profile.get().hwp5_stored_pagination_layout() || self.profile.get().hwpx_stored_layout(),
                    para,
                    table,
                ),
                self.dpi,
            );
            let vert_off = {
                use crate::model::shape::VertRelTo as VR;
                let is_para_relative_table =
                    !table.common.treat_as_char && matches!(table.common.vert_rel_to, VR::Para);
                let v = table.common.vertical_offset as i32;
                if is_para_relative_table && v > 0 {
                    // [hwpx-cowork] 2026-11-26 R7A: host 간격(`before`)에 이미 든 오프셋은 다시 빼지 않는다 — vertical_offset 오프셋은
                    // 개체 자리에 한 번. 한/글 2022 tables20 squarefirst-1382·1874·1876: 남은 높이 = 쪽 끝 − 앵커 − 오프셋 한 번.
                    (hwpunit_to_px(v, self.dpi) - ft.host_spacing.before_vertical_offset).max(0.0)
                } else {
                    0.0
                }
            };
            // [#8149] 첫 조각 행 예산과 같은 빈 host 바닥 예약으로 첫 행 수용을 판정한다.
            // 선언 개체 높이가 첫 조각만 덮으면(#7147) 한/글이 이 표를 거기서 나눴다는 저장
            // 증거이므로 이월 판정에는 쓰지 않는다 — 한글문서파일형식 51쪽 표 334 는 선언
            // 19.5px = 제목 행이고 한/글도 제목 행만 51쪽에 둔다. 선언이 모든 행을 덮는
            // 표 199(선언 117.9px = 7행)는 한/글이 통째로 33쪽에 둔다.
            let declared_covers_rows = mt.row_heights.iter().sum::<f64>()
                + cs * row_count.saturating_sub(1) as f64
                <= hwpunit_to_px(table.common.height.min(i32::MAX as u32) as i32, self.dpi) + 1.0;
            let has_source_text_first_frame = st.profile.hwp5_stored_pagination_layout()
                && layout_engine
                    .native_text_frame_first_fragment_saved_top(
                        para,
                        para_idx.checked_sub(1).and_then(|i| paragraphs_all.get(i)),
                        table,
                        &st.inline_flow_column(),
                        styles,
                    )
                    .is_some();
            let empty_host_reserve = if !declared_covers_rows {
                0.0
            } else {
                crate::renderer::typeset::empty_host_float_first_fragment_reserve_px(
                    para,
                    table,
                    fragment_outer_bottom,
                    has_source_text_first_frame,
                    caption_overhead,
                    caption_is_top,
                    self.dpi,
                )
            };
            (
                host_before + vert_off + fragment_outer_bottom + empty_host_reserve,
                fragment_outer_bottom,
            )
        };
        // [hwpx-cowork] Top caption consumes the same first-row budget as paint.
        let first_row_overhead = first_frag_overhead + first_top_caption_overhead;
        let first_frag_origin = super::super::first_fragment_flow_origin(
            para,
            table,
            budget_para_start_height,
            st.current_height,
            st.current_items
                .iter()
                .any(|item| item.para_index() == para_idx),
        );
        let remaining_with = |released: f64| {
            fragment_host_placement.map_or_else(
                || (table_available + released - first_frag_origin - first_row_overhead).max(0.0),
                |p| {
                    (table_available + released
                        - p.table_top
                        // 첫 조각은 실제 분할 예산이 소유하는 아래 여백만 예약한다.
                        // 통째 표의 종료 여백을 별도로 빼면 수용 가능한 첫 줄도 이월한다.
                        - first_fragment_outer_bottom
                        - table
                            .caption
                            .as_ref()
                            .filter(|cap| {
                                matches!(cap.direction, CaptionDirection::Top)
                                    && ft.caption_height > 0.0
                            })
                            .map_or(0.0, |cap| {
                                ft.caption_height + hwpunit_to_px(cap.spacing as i32, self.dpi)
                            }))
                    .max(0.0)
                },
            )
        };
        let remaining_on_page = remaining_with(0.0);
        let (first_block_start, first_block_end, first_block_h) = if row_count > 0 {
            mt.row_block_for(0)
        } else {
            (0, 0, 0.0)
        };
        let first_block_size = first_block_end.saturating_sub(first_block_start);
        let first_block_is_single_row = first_block_size == 1;
        let first_block_has_protectable_rowspan = mt
            .rowspan_block_uses_whole_unit(first_block_start, first_block_end)
            && (first_block_start..first_block_end)
                .any(|r| rowspan_touched.get(r).copied().unwrap_or(false));
        let first_rowbreak_block_has_hard_break =
            if mt.allows_row_break_split() && first_block_has_protectable_rowspan {
                layout_engine.row_block_has_internal_hard_break(
                    table,
                    first_block_start,
                    first_block_end,
                    styles,
                )
            } else {
                false
            };
        // [Task #1145] RowBreak 표도 작은 rowspan 제목/라벨 블록은 내부 hard-break가
        // 없으면 중간 행에서 자르지 않는다. 일반 RowBreak 행 경계 분할은 유지한다.
        // RowBreak(«나눔») 표는 쪽 끝에서 rowspan 칸도 자른다 — 0행이 잔여에 들고 0행에서
        // 시작하는 rowspan 칸의 내용이 0행 안에 다 들 때. 1480000-201900698 표 9·17 은
        // 잔여 56.6px 에 0행 47.0px 가 들어 0행 뒤에서 자른다(표의 저장 높이 3526 HU 도
        // 0행과 같다). #1145 표본처럼 그 조건이 안 서면 기존대로 묶음을 통째로 넘긴다.
        // 0행이 제목 행이면 그 조각에는 본문이 없다 — 한/글은 제목 행만 쪽 끝에 두지 않고
        // 표를 넘긴다(1613000-202200037 pi=1143 `용어(A→Z)`, task1753 pi=51).
        let first_row_is_header = !table.leading_header_rows().is_empty();
        let first_row_holds_rowspan_opening = first_block_has_protectable_rowspan
            && !first_row_is_header
            && mt.rowbreak_block_first_row_holds_opening(
                0,
                mt.row_heights
                    .first()
                    .copied()
                    .unwrap_or(0.0)
                    .max(cut_row_h.first().copied().unwrap_or(0.0)),
                remaining_on_page,
            );
        // 묶음 전체가 남은 공간에 들면 #1145 대로 통째로 둔다 — 자르는 것은 묶음이 넘칠 때뿐이다.
        let opening_rowspan_block_cuts_after_first_row =
            first_row_holds_rowspan_opening && remaining_on_page < first_block_h;
        let first_block_protected = first_block_has_protectable_rowspan
            && (!mt.allows_row_break_split()
                || (!first_rowbreak_block_has_hard_break
                    && !opening_rowspan_block_cuts_after_first_row));
        // CellBreak는 병합 셀 그룹 전체를 단위로 판정한다. 실제 page-larger는
        // 아래 fresh-page fit과 scan의 블록 컷으로 구분한다.
        // [#2097] 이월 게이트는 스캔과 같은 측정 공간을 본다: 스캔은 cut_row_h
        // (콘텐츠)로 배치를 판정하는데 게이트가 선언(mt.row_heights)만 보면,
        // 내용이 선언을 크게 웃도는 첫 행(82802 pi67: 선언 40.3px vs 컷
        // 465.3px, 셀 내 중첩 확장)에서 게이트가 침묵해 unsplittable 행이
        // 잔여 84.9px 에 강제 통째 배치 — 쪽 밖 428px 오버플로. max() 로
        // 콘텐츠 초과분을 게이트에 반영한다 (#874 선언>내용 형상은 불변).
        // [#7288] «쪽 경계에서» 가 원자 단위를 정한다. 값 0 «나누지 않음» 은 표
        // **전체**가 단위이므로, 첫 행만 보고 남은 공간에 붙잡으면 안 된다. 행 높이와
        // 같은 측정 공간(선언과 컷의 max)을 써서 이월 게이트가 스캔과 어긋나지 않게 한다.
        let all_rows_h = {
            let mut sum = 0.0;
            for r in 0..row_count {
                if r > 0 {
                    sum += cs;
                }
                sum += mt
                    .row_heights
                    .get(r)
                    .copied()
                    .unwrap_or(0.0)
                    .max(cut_row_h.get(r).copied().unwrap_or(0.0));
            }
            sum
        };
        // 저장본이 이 표 **안**에 쪽 프레임 리셋을 기록했다면, 그 문서는 실제로 이
        // 표를 나눠 저장한 것이다. 기록된 분할은 «쪽 경계에서» 의 재조판 규칙보다
        // 구체적인 증거이므로 원자 단위 규칙을 적용하지 않는다 (#6132 저장 vpos 계약).
        let stored_declares_table_split = rowbreak_table_has_internal_saved_vpos_reset(table);
        // [#7288] «나누지 않음» 의 원자 규칙은 **흐름이 표 밴드를 소비하는 배치**에만 건다.
        // 양수 세로 오프셋의 가시-host 자리차지 float 은 흐름을 전진시키지 않고 배제 영역에
        // 맡기는 별도 갈래이고(signed_vertical_offset > 0), 뒤 본문의 y 는 저장 사다리에서
        // 온다. 두 좌표계가 화해되지 않은 상태(#7198 축)에서 표만 옮기면 글 위에 표가
        // 그려진다(1490000 149쪽 실측: 겹침 134→156). 그 축을 먼저 풀기 전까지 미적용으로
        // 둔다 — 오프셋 0 float 과 treat_as_char 표는 흐름이 밴드를 소비하므로 해당 없다.
        // 값 1 «셀 단위로 나눔» 은 행 경계에서만 끊으므로 같은 이월 게이트를 받는다.
        // 다만 아래 «표 통째» 분할 단위는 값 0 에만 해당한다 — 값 1 은 행 단위다.
        let atomic_rule_applies = (none_table_is_atomic_here(table)
            || cell_unit_row_is_atomic_here(table))
            && !stored_declares_table_split
            && !super::unrestricted_float::independent_child_can_split(
                input,
                st.base_available_height(),
            );
        let split_unit_h = if atomic_rule_applies && none_table_is_atomic_here(table) {
            all_rows_h
        } else if first_block_protected {
            first_block_h
        } else {
            mt.row_heights
                .first()
                .copied()
                .unwrap_or(0.0)
                .max(cut_row_h.first().copied().unwrap_or(0.0))
        };
        // [#8081] 이월 판정에서 표 자신의 각주 예약을 되돌릴지. 한/글은 각주를 앵커 줄과
        // 함께 옮긴다 — 첫 단위(위 `split_unit_h`) 안에 각주 앵커가 하나도 없으면 그 각주는
        // 이 쪽에 오지 않으므로, 표 전체 각주를 미리 뺀 잔여로 첫 단위를 이월하지 않는다.
        // 조각 스캔의 첫 조각 재맞춤(#2097 `FN_REFIT`)과 같은 앵커 위치·같은 예약 몫을
        // 쓴다. 1382000 96쪽: 49×2 표의 각주 3)~5) 앵커는 98쪽 행에 있는데 280px 예약이
        // 잔여를 0 으로 만들어 표 전체가 97쪽으로 갔다(한/글은 96쪽 바닥에 캡션·머리 행·4행).
        // [#7732] 표 각주를 이 쪽에서 빼면 남는 각주는 이미 정해진 쪽 각주뿐이라 경계가 확정이다.
        // 그 경계를 지키는 40px 여유도 함께 되돌린다(한/글은 각주 구분선 바로 위까지 행을 놓는다).
        // [#7732] 이 쪽에 표가 다 들어가지 않으면 표 각주는 첫 조각 쪽에 오지 않는다 — 한/글은
        // 행을 칸 각주 때문에 줄이지 않고, 칸 각주는 조각 뒤 남는 공간이나 표가 끝나는 쪽에
        // 놓는다(합성 `samples/issue1937/gen_cell_notes_multipage.py`, 한/글 2020·2024).
        // [hwpx-cowork] 2026-12-08: `total_footnote` 가 이 쪽 본문 각주 몫을 품는지는 개체 예산 판과 같다(`object_note_share_px`).
        let table_fn_reserved = (total_footnote - st.object_note_share_px(&table.common)).max(0.0);
        let table_continues_past_page = all_rows_h > remaining_with(table_fn_reserved) + 0.5;
        let first_unit_note_release = if table_fn_reserved > 0.5
            && !ft.table_footnotes.is_empty()
            && (table_continues_past_page
                || table::footnotes::first_table_footnote_anchor_offset(
                    &layout_engine,
                    row_geometry_table,
                    styles,
                    &cut_row_h,
                    cs,
                )
                .is_some_and(|anchor| anchor >= split_unit_h))
        {
            table_fn_reserved
        } else {
            0.0
        };
        let remaining_on_page_for_first_unit = remaining_with(first_unit_note_release);
        // native HWP5의 이 좁은 그림+caption 형상은 일반 RowBreak table의
        // conservative clean-defer budget보다, 실제 기존 FootnoteArea 경계가
        // 우선한다. `table_total`은 첫 fragment의 host/row/caption fit overhead를
        // 이미 포함하므로, 이 경계 안에 들어오는지 한 번 계산해 뒤의 두 defer
        // gate에서 같은 계약으로 사용한다.
        // [#3674 진단] 분할 경로 도달 브래킷 — 동작 불변.
        if std::env::var("RHWP_DIAG_SPLITSCAN").is_ok() {
            eprintln!(
                "DIAG_PRESPLIT pi={} sec={} remaining={:.1} unit_h={:.1} blk=({},{},{:.1}) items={}",
                para_idx, st.section_index,
                remaining_on_page_for_first_unit,
                split_unit_h,
                first_block_start,
                first_block_end,
                first_block_h,
                st.current_items.len(),
            );
        }
        // [hwpx-cowork] 2026-11-27 표 조각 차례 2-c( 차례 3 행): native HWP5 2×1 그림+캡션 표 지문으로 각주 안전 여유를 덜던
        // `native_picture_caption_fits_actual_footnote_boundary` 지움(다행 표 이월·대기열·첫 조각 각주 경계 세 소비 갈래 함께).
        let stored_page_top_tac_table = st.profile.hwpx_stored_layout()
            && hwpx_stored_tac_table_starts_at_page_top(
                para,
                table,
                st.current_items.is_empty(),
                st.current_height,
                st.base_available_height(),
                self.dpi,
            );
        // 같은 빈 문단의 앞 자리차지 표 뒤에 남은 공간이 글줄 한 줄(줄 높이, 줄간격 제외)보다
        // 작으면 한/글은 그 글줄을 다음 쪽으로 넘기고, 거기서 이 표 아래로 다시 민다.
        // 웹한글기안기 합성 스윕(앞 표 뒤 잔여 0.6·8.9px → 표 끝 뒤 빈 쪽, 15.1·25.0px → 없음,
        // 줄 높이 13.3px)과 같은 형상. 이월 여부는 아래 두 이월 경로가 정하므로 여기서는
        // 이월 직전 잔여만 잰다.
        let flow_position_before_defer = (st.pages.len(), st.current_column);
        let host_line_lacks_room_after_same_para_float = !para_has_visible_text(para)
            && is_para_topbottom_float(&table.common)
            && fmt
                .line_heights
                .first()
                .is_some_and(|&line_h| (table_available - st.current_height) + 0.5 < line_h)
            && st.current_items.iter().any(|it| match it {
                PageItem::Table {
                    para_index,
                    control_index,
                }
                | PageItem::PartialTable {
                    para_index,
                    control_index,
                    ..
                } if *para_index == para_idx && *control_index < ctrl_idx => matches!(
                    para.controls.get(*control_index),
                    Some(Control::Table(t)) if is_para_topbottom_float(&t.common)
                ),
                _ => false,
            });
        // [hwpx-cowork] 2026-11-27 R8T15 Q3: 앞 그림·도형에 밀린 빈 쪽보다 큰 표는 남은 자리에서 쪼개지 않고 다음 쪽 처음에서
        // 나눈다(`deferred_float::pushed_by_order_sibling_oversize`). 아래 이월 갈래(뒤 글 미리 채우기 + 쪽 넘김)를 그대로 탄다.
        let pushed_oversize_waits = super::deferred_float::pushed_by_order_sibling_oversize(st, &input, self.dpi)
            && st.current_height + table_total > table_available + 0.5;
        // [hwpx-cowork] 2026-11-30 K9e (mwoi74 표 291): 되풀이 머리행은 첫 조각에서 자르지 않고, 캡션 + 머리행이 이 쪽에 안 들면 표를 통째로
        // 넘긴다(표 조각 하나 + 개체 크기·자리 — 판정 `object_place::repeated_header_rows_overflow`).
        let repeated_header_overflow = !st.current_items.is_empty()
            && crate::renderer::typeset::controls::object_place::repeated_header_rows_overflow(
                row_geometry_table,
                &(0..row_count)
                    .map(|row| {
                        mt.row_heights
                            .get(row)
                            .copied()
                            .unwrap_or(0.0)
                            .max(cut_row_h.get(row).copied().unwrap_or(0.0))
                    })
                    .collect::<Vec<_>>(),
                cs,
                remaining_on_page_for_first_unit,
            );
        // [hwpx-cowork] 2026-12-08 rel-square r4: 쪽 기준 어울림 나뉘는 표의 글 침범·붙들기 판정 문턱 ③ — 차지 상자 끝 E 가 H − 1000 이상(나뉘는 표 —
        //
        // 다시 셈)로 가고 host 줄·뒤 문단은 이 쪽에 전폭으로 남는다. Y 가 그보다 위면 재조판 신호(같은 쪽 다시 조판 — 표는 이 쪽 자기 자리, budget 의
        // 음수 overhead). H = 본문 높이(HU), 엄격 비교. 한/글 2022 실측 fl_rel(원본·재저장 같음): c-page-split-anchor-late(앵커 49500 ≥ 49322)
        // → 표 다음 쪽 2228·63150, 앵커 쪽 host 줄 49500~53460·뒤 문단 55440·57420 전폭; c-page-split-anchor-24(앵커 47520) → 표가 앵커 쪽
        // 2228. 종이 기준·다단은 재지 않아 넓히지 않는다.
        let page_square_queue_here = crate::renderer::typeset::page_square_split_kind(table)
            && table.common.vert_rel_to == crate::model::shape::VertRelTo::Page
            && st.col_count == 1
            && !st.current_items.is_empty()
            && {
                let body_h = crate::renderer::px_to_hwpunit(st.layout.body_area.height, self.dpi);
                crate::renderer::px_to_hwpunit(st.current_height, self.dpi) >= body_h - body_h / 4
            }
            && st.page_square_table_overflows_frame(table, Some(mt.total_height))
            && self.pre_emit_deferred_host_lines(st, para_idx, para, composed_all, styles);
        if page_square_queue_here {
            queue_whole_table = true;
            first_row_deferred_to_next = true;
        }
        if !page_square_queue_here
            && empty_opening_row_frame.is_none()
            // The same authenticated opening box that scan/paint consume fits
            // the real note boundary. An earlier safety-band probe must not
            // discard its page owner before that shared plan is consulted.
            && !source_single_cell_first_frame_fits
            && (stored_page_top_tac_table
                || pushed_oversize_waits
                || frame_pushed_queue
                || repeated_header_overflow
                || (remaining_on_page_for_first_unit < split_unit_h && !st.current_items.is_empty()))
        {
            // [#7288] 원자 단위가 새 쪽에 통째로 들어가면 여기서 자르지 않고 이월한다.
            // 값 2 «나눔» 만 그 자리에서 행 내부를 자르고, 값 0 «나누지 않음»·값 1
            // «셀 단위로 나눔» 은 단위가 한 쪽에도 안 들어갈 때만 불가피하게 자른다.
            // 한/글 정본: 편람 PDF 158→159쪽은 큰 행을 통째로 넘기며 앞쪽 바닥에 빈
            // 공간을 남긴다(값 1), 315→316쪽은 문장 한가운데를 자른다(값 2).
            let atomic_host_band_h =
                layout_engine.reflow_cellbreak_row_host_band_height(row_geometry_table, 0, styles);
            let atomic_band_h = atomic_host_band_h.unwrap_or(split_unit_h);
            let unit_fits_fresh_page =
                atomic_band_h <= (base_available - first_row_overhead).max(0.0);
            // [hwpx-cowork] 2026-11-27 R8T15 Q2: 빈 쪽보다 큰 첫 행도 행 안을 자르지 않고 표를 다음 쪽 처음으로(앵커 줄·뒤 글은
            // 아래 이월 갈래의 미리 채우기로 이 쪽) — `cell_unit_oversize_row_stays_whole`.
            let intra_row_cut_here = !atomic_rule_applies
                || (!unit_fits_fresh_page
                    && !crate::renderer::typeset::cell_unit_oversize_row_stays_whole(
                        table,
                        st.col_count,
                    ));
            let first_row_splittable = (first_block_is_single_row || !first_block_protected)
                && can_intra_split
                && intra_row_cut_here
                && mt.is_row_splittable(0);
            // [Task #874 #6] 한컴 PDF (aift.hwp p19~20 표 pi=236 "기능 간 이벤트 연계
            // 구성도 이미지") 정합: 1×1 표 의 셀이 content 보다 훨씬 큰 cell.height
            // 를 가질 때 (line_count == 1 → is_row_splittable=false 라 의도 분할 불가)
            // 한컴은 page 경계에서 셀 빈 영역을 자르고 다음 페이지로 연속 렌더한다.
            // can_intra_split 이고 첫 행이 가용 공간보다 큰 force-split 케이스로 분기.
            // 빈 host의 단일 RowBreak 그림 표는 셀 안 그림의 실제 높이가 표 선언 높이보다
            // 커도, 다음 문단의 저장 vpos가 되감기면 새 물리 페이지에서 시작한다. 이를
            // 일반 1×1 force-split으로 처리하면 남은 공간에 표 상자만 두고 그림을 위로
            // 끌어올린다(정책연구용역 보고서 그림 23: PDF p24 → rhwp p23). 한 페이지에
            // 통째로 들어가는 native HWP 및 original HWPX 저장 그림 표에만 적용해,
            // 실제로 페이지보다 큰 1×1 표의 셀 내부 분할 계약은 보존한다.
            let rewound_empty_figure_float_should_defer =
                (st.profile.hwp5_stored_pagination_layout() || st.profile.hwpx_stored_layout())
                    && !table.common.treat_as_char
                    && is_para_topbottom_float(&table.common)
                    && matches!(
                        table.layout_page_break(),
                        crate::model::table::TablePageBreak::RowBreak
                    )
                    && !para_has_visible_text(para)
                    && table.row_count == 1
                    && table.col_count == 1
                    && table.cells.len() == 1
                    && table.cells.iter().any(|cell| {
                        cell.paragraphs.iter().any(|cell_para| {
                            cell_para
                                .controls
                                .iter()
                                .any(|control| matches!(control, Control::Picture(_)))
                        })
                    })
                    && para
                        .line_segs
                        .iter()
                        .find(|seg| !is_synthetic_line_seg(seg))
                        .zip(paragraphs_all.get(para_idx + 1).and_then(|next| {
                            next.line_segs
                                .iter()
                                .find(|seg| !is_synthetic_line_seg(seg))
                        }))
                        .is_some_and(|(current, next)| next.vertical_pos < current.vertical_pos)
                    && table_total <= (base_available - first_row_overhead).max(0.0);
            let first_row_force_splittable = !first_block_protected
                && can_intra_split
                // [#7288] force-split 은 «나눔» 의 갈래다. 값 0·1 표를 한 줄 + padding
                // 예산으로 현재 쪽에 붙잡으면 정책이 정한 원자 단위가 깨진다.
                && intra_row_cut_here
                && remaining_on_page_for_first_unit > 0.0
                && !rewound_empty_figure_float_should_defer;
            // [hwpx-cowork] 2026-11-25 R4B1b: «나눔»(CELL) 표가 쪽 중간에서 시작할 때 첫 행의 수용 = 칸마다 첫 줄 판단 —
            //
            //
            //. 종전 추정 — 첫 줄을 '행 높이와 20px 중 작은 값'으로 잡거나 칸 첫 줄의 최솟값을 씀 —
            // 을 칸들의 실제 첫 줄 요구 높이의 최댓값(`row_first_lines_need`)으로 바꾸고, 행 스캐너와 같은 쪽 끝 경계
            // (`rowbreak_content_guard_px` — 표 조각 하나 하단 여유 100HU·remaining_height −1 에 반 HU 경계)를 더한다.
            // 한/글 2022 tables20 first-1381·1382·1383(자리차지, 한 줄 칸 K = 1382): A = 1381 이면 표 통째로 다음 쪽, 1382·1383 이면
            // 이 쪽에서 첫 조각 A, 다음 조각 (6000 − A) + 3000.
            let hangul_first_row_guard = crate::renderer::float_placement::rowbreak_content_guard_px(table, self.dpi);
            let hangul_first_row_need = (mt.allows_row_break_split()
                && !table.common.treat_as_char
                && !st.profile.hwp5_stored_pagination_layout()
                && (first_row_splittable || first_row_force_splittable))
                .then(|| layout_engine.row_first_lines_need(row_geometry_table, 0, styles))
                .filter(|need| *need > 0.0)
                .map(|need| need + hangul_first_row_guard);
            let min_content = if let Some(need) = hangul_first_row_need {
                need
            } else if first_row_splittable {
                mt.min_first_line_height_for_row(0, 0.0) + mt.max_padding_for_row(0)
            } else if first_row_force_splittable {
                // force-split 케이스: 콘텐츠 한 줄 + padding 정도면 분할 가능
                let pad = mt.max_padding_for_row(0);
                let line_h = mt.row_heights.first().copied().unwrap_or(0.0).min(20.0);
                pad + line_h
            } else {
                f64::MAX
            };
            // NO_LS 블록 호스트의 작은 글자 상자는 자식 첫 유닛의 수용 근거가
            // 아니다. 실제 컷이 요구하는 높이까지 들어가야 현재 쪽을 유지한다.
            let opening_cut_height = layout_engine
                .reflow_row_opening_cut_height(row_geometry_table, 0, styles)
                .unwrap_or(0.0);
            let min_content = min_content.max(opening_cut_height);
            // [hwpx-cowork] #9060 한/글 2022: 첫 저장 재시작 앞의 줄은
            // 쪽 끝에서 줄간격을 남기지 않는다. 실제 행 컷과 칸 여백으로
            // 판정하고, 저장 재시작이 없는 100/101HU 경계는 그대로 둔다.
            let first_unit_before_stored_break_fits = first_row_splittable
                && remaining_on_page_for_first_unit < min_content
                && layout_engine.first_row_before_saved_restart_fits(
                    row_geometry_table,
                    remaining_on_page_for_first_unit,
                    mt.max_padding_for_row(0),
                    styles,
                );
            // [Task #1046 Stage 3] 다행(多行) 표의 비분할 첫 행/블록이 잔여공간엔 안
            // 들어가지만 fresh 페이지엔 통째 들어가면 다음 페이지로 이월한다. 첫 행은
            // 행 내부 분할이 안 되고(=is_row_splittable=false) 표에 후속 행 경계가 있어
            // 깨끗한 이월이 가능하므로(요구사항 표 계열, 한컴 PDF상 통째 배치) force-split
            // 추정으로 현재 페이지에 붙잡지 않는다(pi=290 8.7px). genuine page-larger 와
            // 1×1 단일 셀(row_count==1, 행 경계 없어 셀 내부 컷 필요, #874)은 제외 —
            // fits_fresh_page/row_count 조건으로 기존 force-split(렌더러 경계 컷) 유지.
            let fits_fresh_page = unit_fits_fresh_page;
            // 셀 단위로 나누는 표의 첫 행은 선언 높이가 아니라 내용으로 수용한다. 내용과 안
            // 여백이 남은 공간에 들면 한/글은 행을 이 쪽에 두고 쪽 바닥에서 닫는다(행 스캐너의
            // 같은 규칙과 한 계약). 넘치는 선언 몫은 다음 조각이 행 자신의 칸 선언으로 다시
            // 재며 1282HU 이하이면 쪽 경계에서 버린다.
            // 머리 행은 본문 행 없이 쪽 끝에 홀로 남지 않는다 — 다음 조각이 같은 머리 행을 다시
            // 그리므로 그 조각은 머리만 두 번 나오는 빈 조각이다(한/글 2020: 1740000 중간보고서
            // 59쪽 31×6 표, 첫 행 머리 행이 남은 30.9px 에 내용이 들어도 표 전체가 60쪽에서 시작).
            let first_row_is_repeated_header = row_geometry_table.repeat_header
                && row_geometry_table
                    .cells
                    .iter()
                    .any(|cell| cell.row == 0 && cell.is_header);
            // 저장 줄이 앞 문단보다 위로 되감기면 한/글은 이 호스트를 다음 쪽에서 시작했다 — 그
            // 기록이 쪽 경계다(실문서A 57→58쪽 <표 19> 4×3 표: 호스트 vpos 6198 <
            // 앞 문단 49523, 남은 25.3px 에 첫 행 내용이 들어도 표는 58쪽에서 시작).
            let host_starts_new_stored_page = (st.profile.hwp5_stored_pagination_layout()
                || st.profile.hwpx_stored_layout())
                && !st.profile.session_edited()
                && para
                    .line_segs
                    .iter()
                    .find(|seg| !is_synthetic_line_seg(seg))
                    .zip(
                        para_idx
                            .checked_sub(1)
                            .and_then(|previous| paragraphs_all.get(previous))
                            .and_then(|previous| {
                                previous
                                    .line_segs
                                    .iter()
                                    .rev()
                                    .find(|seg| !is_synthetic_line_seg(seg))
                            }),
                    )
                    .is_some_and(|(current, previous)| {
                        current.vertical_pos < previous.vertical_pos
                            // [hwpx-cowork] 2026-11-09 K4: 표가 문단 첫머리이고 host 글(또는 표 뒤 빈 앵커 줄)이 표 **뒤**에
                            // 저장됐으면, 되감긴 그 줄은 표 끝 조각 뒤 줄이다(fork 규칙 `synthetic_rowbreak_host_text_after_px`:
                            // 한/글 2022 재저장본 앵커 줄 vertpos = 끝 조각 끝 + 아래 여백, 회귀 20261103 B·20261104 W 본문
                            // straddle 17799·18931). 표 전체가 새 쪽에서 시작했다면 그 줄은 표 전체 높이 아래여야 하므로,
                            // 줄이 표 행 높이 합보다 위면 표는 앞 쪽에서 시작해 나뉜 것이다 — 새 쪽 시작의 증거가 아니다.
                            && !(para.control_text_positions().get(ctrl_idx).copied() == Some(0)
                                // [hwpx-cowork] 2026-11-09 R2: 공백 host 도 글로 센다(fork 규칙 «공백도 글로 셈»
                                // — `synthetic_rowbreak_host_text_after_px`). 한/글 2022 재저장본 W 본문 tbl SQUARE
                                // straddle 공백 host(W-37a99c438b70 등): 공백 줄 vertpos 18931 = 끝 조각 끝 + 아래 여백.
                                && (para
                                    .text
                                    .chars()
                                    .any(|c| c > '\u{001F}' && c != '\u{FFFC}')
                                    || crate::renderer::float_placement::stored_empty_host_line_position(
                                        None, para, table,
                                    ) == Some(crate::renderer::float_placement::StoredEmptyHostLine::AfterTable))
                                && i64::from(current.vertical_pos)
                                    < table
                                        .get_raw_row_heights()
                                        .iter()
                                        .map(|height| i64::from(*height))
                                        .sum::<i64>()
                                        + i64::from(table.cell_spacing)
                                            * i64::from(table.row_count.saturating_sub(1))
                                        + i64::from(table.outer_margin_top)
                                        + i64::from(table.outer_margin_bottom))
                    });
            // [hwpx-cowork] 2026-11-09 K4: 어울림 표도 같은 행 수용을 받는다 — 행 스캐너
            // (`row_step.rs` `page_rest_admits_content_row`)와 같은 계약으로, 어울림 표는 남은 자리가
            // `MIN_TOP_KEEP_PX` 이상일 때만. fork 규칙(한/글 2022 실측 2026-11-03, «나눔»(CELL) 표는 첫 행 칸의
            // 첫 줄이 남은 자리에 들면 쪽 끝에서 자른다 — 회귀 20261103 B·20261104 W 본문·다단 SQUARE straddle:
            // 앞 쪽 163px + 다음 쪽 238px)이 자리차지 한정으로 좁혀져 어울림 표가 통째로 다음 쪽으로 갔다.
            // [hwpx-cowork] 2026-11-25 R4B1b: 어울림 표의 25px 하한을 지운다 — 행 스캐너의 선언 초과 행 갈래와 같은 판단
            //
            // 25px 미만의 남은 높이에 한 줄 칸(1382HU)을 받는다. 남은 높이는 행 스캐너처럼 쪽 끝 경계를 뺀 값이다.
            let first_row_content_fits_here = mt.allows_row_break_split()
                && first_block_is_single_row
                && !first_row_is_repeated_header
                && !host_starts_new_stored_page
                && !st.current_items.is_empty()
                && {
                    let (res, _) = layout_engine.advance_row_cut_for_physical_band(
                        row_geometry_table,
                        0,
                        &[],
                        remaining_on_page_for_first_unit,
                        styles,
                    );
                    res.fully_consumed
                        && !res.end_cut.is_empty()
                        && layout_engine.row_content_fits_page_rest(
                            res.consumed_height + mt.max_padding_for_row(0),
                            remaining_on_page_for_first_unit
                                - hangul_first_row_need.map_or(0.0, |_| hangul_first_row_guard),
                        )
                };
            let multirow_clean_defer = !first_row_splittable
                && row_count > 1
                && first_block_end < row_count
                && fits_fresh_page
                && !first_row_content_fits_here;
            // A native HWP5 host whose stored anchor overlaps the current flow,
            // whose declared bottom crosses this body frame, and whose following
            // paragraph rewinds owns a physical first fragment here.  The generic
            // clean-defer rule must not move that source-owned prefix wholesale to
            // the next page merely because its first row is atomic.  The force-split
            // floor above proves that at least the visible first-row content fits;
            // the row scanner then admits only that first row and resumes at the
            // recorded next-page frame.
            let source_owned_atomic_first_fragment = source_anchor_splits_here
                && next_rewinds_after_table
                && first_row_force_splittable
                && remaining_on_page_for_first_unit >= min_content;
            let multirow_clean_defer = multirow_clean_defer && !source_owned_atomic_first_fragment;
            // [#2097 진단] 첫 행 이월 결정 입력 — 동작 불변.
            if std::env::var("RHWP_DIAG_SCAN").is_ok() {
                eprintln!(
                    "DIAG_SCAN FIRSTROW_DEFER? pi={} remaining={:.1} unit_h={:.1} min_content={:.1} splittable={} force={} clean_defer={}",
                    para_idx,
                    remaining_on_page_for_first_unit,
                    split_unit_h,
                    min_content,
                    first_row_splittable,
                    first_row_force_splittable,
                    multirow_clean_defer
                );
            }
            if stored_page_top_tac_table
                || pushed_oversize_waits
                || frame_pushed_queue
                || repeated_header_overflow
                || (!first_row_splittable && !first_row_force_splittable)
                || (remaining_on_page_for_first_unit < min_content
                    && !first_unit_before_stored_break_fits)
                || multirow_clean_defer
            {
                // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례 — 본문 제한 0(flowWithText=0) 문단 기준 자리차지 표의 첫 행이 이 단에 안 들 때
                // (개체 크기·자리는 fW=0 개체의 들어감을 재지 않는다): 되풀이 머리 행(표 조각 하나 — 행 예산 −1, 통째)이 있으면 첫 조각은
                // 머리 행만(행 하나 칸 조판이 못 드는 본문 행을 지움) 지금 자리에 — 단 바닥 밖이어도. 나머지(머리 행 되풀이 + 본문 행)는 공통 대기열.
                // 머리 행이 없으면 표 통째가 대기열(넘김 신호) — 다단이면 공통 대기열(다음 쪽 마지막 단), 1단은 종전 길(다음 쪽 맨 위, 같은 결과).
                // 어느 쪽이든 흐름은 이 자리에서 잇는다 — host 줄·뒤 문단은 같은 쪽 다음 단(다단) 또는 다음 쪽 대기열 조각 아래(1단).
                // 한/글 2022 실측 fl_col k5~k11(1단·2단, 머리 행 되풀이 1/0, 바깥 여백 141/285, 행 2000/5000, 가로 기준 문단/단) ·
                // fl_geom g6 colend-fit-f0: 머리 행 조각 y65481(문단 위 65340 + 바깥 141), 이어짐 다음 쪽 마지막 단 y141.
                // 본문 제한 1 은 머리 행 조각 없이 문단째 다음 단( — g6 colend-fit-f1), 종전 길 그대로.
                let fw0_common_candidate = is_para_topbottom_float(&table.common)
                    && !table.common.flow_with_text
                    && !table.common.treat_as_char
                    && !stored_page_top_tac_table
                    && !pushed_oversize_waits
                    && !frame_pushed_queue;
                let stub_rows = fw0_common_candidate
                    .then(|| {
                        crate::renderer::typeset::controls::object_place::repeated_header_rows_height(
                            row_geometry_table,
                            &mt.row_heights,
                            cs,
                        )
                        .map(|_| row_geometry_table.leading_header_rows().len())
                    })
                    .flatten()
                    .filter(|&rows| rows > 0 && rows < row_count);
                if let Some(rows) = stub_rows {
                    header_stub_rows = Some(rows);
                    common_queue = true;
                } else if fw0_common_candidate && st.col_count > 1 {
                    queue_whole_table = true;
                    first_row_deferred_to_next = true;
                    common_queue = true;
                } else {
                // 첫 내용이 실제로 이월되는 계산된 빈 호스트는 원자 셀 밴드와
                // 마찬가지로 자기 글줄과 들어가는 후속 본문을 원래 쪽에 남긴다.
                // 표와 함께 본문 cursor까지 넘기면 앞 쪽에 들어간 빈 줄을 뒤 쪽에
                // 다시 예약한다. 저장 원점·음수 offset·어울림 개체는 기존 계약을 유지한다.
                // [hwpx-cowork] 2026-11-27 R8T15 Q2·Q3: 빈 쪽보다 큰 첫 행의 셀 단위 나눔 표(Q2)·앞 그림에 밀린 빈 쪽보다 큰 표(Q3)는
                // 미리 채우기(뒤 문단 몇 개만 이 쪽에) + 쪽 넘김 대신 한/글 구조 그대로 — 앵커 줄만 이 쪽에 내고 표는 다음 쪽(단) 대기열
                //
                // 한/글 2022 실측: G2 C5(앵커 쪽에 뒤 글 35문단이 쪽 끝 63360 까지), r6b3-pic-big(앵커 줄 7980·뒤 글 9960 이 7쪽).
                //
                // 그 차례가 무엇이든(빈 쪽보다 큰 첫 행·밀린 표뿐 아니라 보통 표도) 표만 대기열로 가고 빈 앵커 줄은 이 쪽에 남는다 — 한/글 2022 값
                // tables20(_resaved) squarefirst-1381 문단 839: 앵커 줄 56쪽 63360, 표 57쪽 0..9000, 뒤 글 840 = 9000. 저장 줄이 있는 문단도 같다
                // (저장 줄은 그 자리의 증언). 종전에는 이 두 갈래만 대기열이고 나머지는 앵커 줄까지 다음 쪽으로 넘겨(쪽 넘김) 앵커 줄이 사라지고
                // 뒤 글이 표 + 줄 간격 아래(9878)였다.
                // 저장 줄 없는 보통 이월 표의 빈 앵커는 아직 넓히지 않는다 — 그 줄 높이를 `pre_emit_deferred_host_lines` 의 다시 짠 줄
                // (`format_paragraph`)이 어울림 표 앵커 줄에서 5.33px 로 내어(1100 + 880) 뒤 글이 이 쪽에 들어왔다(k9eb3-1 tables20 840
                // 56쪽 65340 ↔ 한/글 57쪽 9000). 그 줄 높이를 틀 길 앵커 줄로 바꿀 때 함께 넓힌다.
                let stored_host = !crate::renderer::para_has_no_stored_line_segs(para);
                //
                // 주석의 어울림 앵커 줄 높이 문제(다시 짠 줄 5.33px)는 어울림 표의 것이라 자리차지만 넓힌다. 한/글 2022 값 mwk6n90e88937c 문단 16
                //
                let empty_topbottom_host = empty_unstored_host
                    && !table.common.treat_as_char
                    && table.layout_text_wrap() == crate::model::shape::TextWrap::TopAndBottom;
                let queue_candidate = (pushed_oversize_waits
                    || (crate::renderer::typeset::cell_unit_oversize_row_stays_whole(table, st.col_count)
                        && !unit_fits_fresh_page)
                    || stored_host
                    || empty_topbottom_host)
                    && !stored_page_top_tac_table
                    && !para_has_visible_text(para)
                    && (stored_host || crate::renderer::para_has_no_stored_line_segs(para));
                // 앞 그림·도형에 밀린 표(Q3)의 빈 앵커 줄은 그 개체의 그리기가 개체 아래에 낸다(`shape_item` 의 호스트 줄 —
                // 줄 항목을 따로 두면 그림 높이를 한 번 더 내려 그린다). 조판 흐름만 앵커 줄만큼 내린다.
                let host_fit = fmt.height_for_fit.min(fmt.total_height);
                let host_line_kept = queue_candidate
                    && fmt.line_count() > 0
                    && if pushed_oversize_waits {
                        st.current_height + host_fit <= st.available_height() && {
                            st.advance_flow_by(fmt.total_height);
                            st.mark_pre_emitted_host(para_idx);
                            true
                        }
                    } else {
                        self.pre_emit_deferred_host_lines(st, para_idx, para, composed_all, styles)
                    };
                // [hwpx-cowork] 2026-12-01 K9e: 빈 앵커의 밀린 표도 앵커 줄은 이 쪽에(들머리가 맡은 문단은 고리 끝 틀 길이 지음).
                if frame_pushed_queue && !st.frame_host_line_owed(para_idx) && fmt.line_count() > 0 {
                    self.pre_emit_deferred_host_lines(st, para_idx, para, composed_all, styles);
                }
                if frame_pushed_queue || host_line_kept {
                    queue_whole_table = true;
                    first_row_deferred_to_next = true;
                } else {
                let computed_empty_float = is_para_topbottom_float(&table.common)
                    && table.common.flow_with_text
                    && crate::renderer::float_placement::signed_hwpunit(
                        table.common.vertical_offset,
                    ) >= 0
                    && unconstrained_host_placement.is_some_and(|placement| {
                        matches!(
                            placement.flow,
                            crate::renderer::float_placement::ParagraphFloatFlow::ComputedEmptyHost {
                                ..
                            }
                        )
                    });
                if atomic_host_band_h.is_some() || computed_empty_float {
                    self.prefill_computed_deferred_float(
                        st,
                        para_idx,
                        para,
                        paragraphs_all,
                        composed_all,
                        styles,
                    );
                }
                // [Task #1753] visible-host 자리차지 RowBreak 표가 다음 쪽으로 이월되기
                // 직전, 후속 문단을 현재 쪽 잔여 공간에 선행 채움(한글 fill-before-
                // deferred-float 정합 — 2814765 pi52/53 은 9쪽 하단, 표는 10쪽부터).
                self.prefill_before_deferred_table(
                    st,
                    para_idx,
                    para,
                    table,
                    paragraphs_all,
                    composed_all,
                    styles,
                );
                // 내용 유닛을 수용하지 못한 저장 흐름 표는 호스트 쪽을 떠났다.
                // 거리 소진은 추정 임계값이 아니라 이 실제 전이에서 확정한다.
                first_anchor_offset_consumed = st.col_count == 1
                    && (st.profile.hwpx_stored_layout()
                        || st.profile.hwp5_stored_pagination_layout())
                    && !st.profile.session_edited()
                    && !para.stored_text_partition_is_dirty()
                    && !para.line_segs.is_empty()
                    && para
                        .line_segs
                        .iter()
                        .all(|line| !is_synthetic_line_seg(line))
                    && !para_has_visible_text(para)
                    && is_para_topbottom_float(&table.common)
                    && table.common.flow_with_text
                    // 이월 사실만으로 셀의 전체 측정 상자가 흐름을 소비한다고 가정하지 않는다.
                    // 선언 프레임이 실제 행 점유를 덮는 경우에만 공통 새 쪽 원점을 연다.
                    // 선언 높이가 첫 물리 조각만 나타내는 표는 기존 저장 프레임 경로를 따른다.
                    && mt.row_heights.iter().sum::<f64>()
                        + cs * row_count.saturating_sub(1) as f64
                        <= (declared_object_total - host_spacing_total).max(0.0) + 0.5
                    && !table.common.allow_overlap
                    && (table.common.vertical_offset as i32) > 0;
                first_row_deferred_to_next = true;
                st.advance_column_or_new_page();
                }
                }
            }
        }

        // [Task #1831] 한글 float 정합 — **같은 문단에 앵커된 선행 float(표)
        // 아래로 밀려 내려온** 다행(多行) 자리차지 표가 현재 단 잔여 공간에
        // 통째로 들어가지 않으면 첫 조각을 단 중간에 만들지 않고 표 전체를
        // 다음 단/페이지 상단으로 민다. 실측(2448877 별표4 + 변형 스윕,
        // output/poc/task1831/):
        // - 표1(같은 문단) 뒤 잔여 197px: 한글은 표2 전체를 다음 쪽으로
        //   (repeat_header·제목셀 유무 무관, 표가 새 페이지보다 커도 동일).
        // - 표1을 지우고 텍스트 필러로 잔여 133~880px 스윕: 전 구간 분할 —
        //   텍스트만 선행하면 잔여와 무관하게 기존대로 분할한다.
        // - 다른 문단의 선행 float 는 밀기를 유발하지 않는다: 36387040 결재문서
        //   pi=46(8×3)은 위에 pi=41/43/44 표가 있어도 한글이 p4/p5 로 분할.
        // 즉 같은 앵커 문단의 float 스택 멤버만 통째-이월 그룹으로 다뤄진다.
        // 단 상단 시작 표(18151945 별표7)와 텍스트 선행 표는 기존 분할 유지.
        let total_rows_h: f64 =
            whole_row_fit_h.iter().sum::<f64>() + cs * row_count.saturating_sub(1) as f64;
        // [Task #1853] 이월 그룹은 같은 문단의 **진짜 flow 스택 float**(자리차지·문단
        // 앵커·글자처럼 아님)로 한정한다. 선행 항목의 소스 컨트롤을 조회해
        // is_para_topbottom(!tac && TopAndBottom && vert=Para) 인 표만 선행 float 로
        // 센다. `para_index` 만 비교하면 (a) 표 자신의 tac=true 캡션 상자(156767631
        // 캡션 ci=1, 78842 캡션 ci=0)나 (b) vert=용지 페이지-절대 앵커 상자(3143097
        // pi2 의 상자 22개)까지 "선행 형제 float" 로 오분류해, 분할 가능한 본체 표를
        // 통째로 다음 쪽으로 밀어 +1쪽 회귀가 났다(#1844 서베이). 별표4(2448877)의
        // 표1 은 tac=false·TopAndBottom·vert=Para 라 그대로 인정되어 정합을 유지한다.
        let preceded_by_same_para_float = st.current_items.iter().any(|it| {
            let ci = match it {
                PageItem::Table {
                    para_index,
                    control_index,
                }
                | PageItem::PartialTable {
                    para_index,
                    control_index,
                    ..
                } if *para_index == para_idx => *control_index,
                _ => return false,
            };
            matches!(
                para.controls.get(ci),
                Some(Control::Table(t)) if is_para_topbottom_float(&t.common)
            ) && st
                .paragraph_float_placements
                .get(&(para_idx, ci))
                // 자기 세로 오프셋이 앞 형제의 점유 끝 아래이면 이 표는 밀려 내려온 것이
                // 아니라 자기 자리에 놓인다. 한/글은 그 자리에서 첫 조각을 시작한다
                // (대전광역시 사무위임 조례 [별표 1]: 머리 표 바닥 4604HU, 본표 오프셋 6646HU).
                .is_none_or(|previous| {
                    previous.occupied_bottom
                        > previous.anchor_y
                            + hwpunit_to_px(
                                crate::renderer::float_placement::signed_hwpunit(
                                    table.common.vertical_offset,
                                ),
                                self.dpi,
                            )
                            + 0.5
                })
        });
        if row_count > 1 && preceded_by_same_para_float && !queue_whole_table {
            let remaining_now =
                (table_available - st.current_height - first_frag_overhead).max(0.0);
            //
            // 다음 쪽 대기열 넣기 → 대기 개체 먼저 놓기), 문단의 글줄은 앞 표 바로 아래, 뒤 문단은(표를 품은 문단도) 이 쪽을 끝까지 채운다. 한/글 2022 줄 기록
            // 20/20 문단(pr-1674 문단 27: 첫 표 2쪽 26488 에서 끝, 글줄 26488, 뒤 문단 28~37 과 표 29 는 2쪽, 둘째 표 3·4쪽).
            if total_rows_h + caption_base_overhead > remaining_now
                && is_para_topbottom_float(&table.common)
                && table.layout_page_break() == crate::model::table::TablePageBreak::RowBreak
                && !para_has_visible_text(para)
                && self.pre_emit_deferred_host_lines(st, para_idx, para, composed_all, styles)
            {
                queue_whole_table = true;
                first_row_deferred_to_next = true;
            } else if total_rows_h + caption_base_overhead > remaining_now {
                self.prefill_before_deferred_table(
                    st,
                    para_idx,
                    para,
                    table,
                    paragraphs_all,
                    composed_all,
                    styles,
                );
                st.advance_column_or_new_page();
            }
        }
        let host_line_trails_table = host_line_lacks_room_after_same_para_float
            && (st.pages.len(), st.current_column) != flow_position_before_defer;

        // [Task #1811] visible-host RowBreak 자리차지 표가 현재 쪽에서 곧바로 부분
        // 분할되면, layout 단계의 fragment host 후처리보다 먼저 문서 흐름의 host 텍스트
        // 줄을 소비한다. 기준은 샘플명이 아니라 같은 문단의 visible text 와 RowBreak
        // 자리차지 표 속성이다.
        let host_vpos_is_cumulative = para
            .line_segs
            .iter()
            .find(|ls| !is_synthetic_line_seg(ls))
            .is_some_and(|seg| {
                seg.vertical_pos
                    > crate::renderer::px_to_hwpunit(st.layout.body_area.height, self.dpi)
            });
        let native_hwp5_host_precedes_first_fragment = st.profile.hwp5_stored_pagination_layout()
            && native_hwp5_rowbreak_host_precedes_first_fragment(para, table);
        if computed_host_tail.is_none()
            && ((st.profile.hwpx_stored_layout()
                && host_vpos_is_cumulative
                && !table.common.treat_as_char
                && is_para_topbottom_float(&table.common)
                && matches!(
                    table.layout_page_break(),
                    crate::model::table::TablePageBreak::RowBreak
                ))
                || native_hwp5_host_precedes_first_fragment)
        {
            self.pre_emit_visible_rowbreak_host_text(st, para_idx, para, composed_all, styles);
        }

        #[cfg(not(target_arch = "wasm32"))]
        let continuation_fragment_budget = std::env::var("RHWP_2424_FRAGMENT_BUDGET")
            .ok()
            .and_then(|value| value.parse::<usize>().ok())
            .filter(|budget| *budget > 0)
            .unwrap_or(usize::MAX);
        #[cfg(target_arch = "wasm32")]
        let continuation_fragment_budget = usize::MAX;
        let terminal_host_spacing = native_terminal_child_host_line_spacing(
            self.profile.get().hwp5_stored_pagination_layout(),
            self.render_normalization.table_text_reflowed(table),
            table,
            self.dpi,
        ) + layout_engine
            .saved_single_cell_terminal_host_spacing_px(table, para, styles)
            + crate::renderer::layout::stored_unconsumed_rowbreak_host_advance_hu(
                self.profile.get().hwp5_stored_pagination_layout(),
                para,
                table,
                paragraphs_all.get(para_idx + 1),
                st.pre_emitted_host_paras.contains(&para_idx),
            )
            .map(|advance| hwpunit_to_px(advance, self.dpi))
            .unwrap_or(0.0);
        // 호스트 배치를 처음 조회한 뒤 내용 소비 없는 이월로 조각이 바뀔 수 있다.
        // 실제 새 프레임에서 닫힌 원본 상자를 다시 결정하고,
        // 스캐너 예산과 확정 단계가 그 원점·흐름 끝을 함께 사용하게 한다.
        let closed_source_frame_placement = self.query_closed_source_frame_placement(
            st,
            paragraphs_all,
            para_idx,
            table,
            ft.effective_height,
            table_available,
        );
        let captioned_column_placement = self.query_captioned_column_rowbreak_placement(
            st,
            para,
            table,
            ft.host_spacing.before,
            ft.effective_height,
        );
        let stored_whole_flow_anchor = self.query_stored_whole_flow_anchor(
            st,
            para_idx,
            ctrl_idx,
            para,
            table,
            ft.effective_height,
        );
        let (fragment_host_placement, host_frame) = if let Some(placement) =
            closed_source_frame_placement
                .or(captioned_column_placement)
                .or(stored_whole_flow_anchor)
        {
            (
                Some(placement),
                (
                    st.pages.len(),
                    st.current_column,
                    st.current_zone_y_offset.to_bits(),
                ),
            )
        } else {
            (fragment_host_placement, host_frame)
        };
        // 유효 저장 글 앞 앵커의 빈 띠에 실제로 들어가는 후속 첫 조각을 확정한다.
        // 표 조각의 원점/예산은 이미 같은 배치 계획으로 결정돼 있으므로 다시 이동시키지 않는다.
        if st.col_count == 1
            && st.profile.hwp5_stored_pagination_layout()
            && !st.profile.session_edited()
            && crate::renderer::float_placement::ParagraphFloatPlacement::stored_head_host_lines_are_valid(
                para, table, ctrl_idx,
            )
        {
            if let (Some(placement), Some(next)) =
                (fragment_host_placement, paragraphs_all.get(para_idx + 1))
            {
                let next_idx = para_idx + 1;
                let next_style_id = composed_all
                    .get(next_idx)
                    .map_or(next.para_shape_id as usize, |p| p.para_style_id as usize);
                if !st.prefilled_line_prefixes.contains_key(&next_idx)
                    && !st.prefilled_paras.contains(&next_idx)
                    && !styles
                        .para_styles
                        .get(next_style_id)
                        .is_some_and(|style| style.page_break_before)
                {
                    let fmt_next = self.format_paragraph(
                        next,
                        composed_all.get(next_idx),
                        styles,
                        Some(st.inline_flow_column().width),
                    );
                    if let Some(prefix) = super::super::super::paragraph::plan_stored_float_text_prefix(
                        para,
                        next,
                        &fmt_next,
                        next_idx,
                        placement,
                        st.current_height,
                        self.dpi,
                    ) {
                        if let PageItem::PartialParagraph { end_line, .. } = prefix.item {
                            st.record_prefilled_line_prefix(next_idx, end_line);
                            st.commit_split_paragraph_fragment(prefix);
                        }
                    }
                }
            }
        }
        let legacy_source_top =
            crate::renderer::layout::native_hwp5_internal_reset_rowbreak_first_fragment_saved_top(
                self.profile.get().hwp5_stored_pagination_layout(),
                para,
                para_idx.checked_sub(1).and_then(|i| paragraphs_all.get(i)),
                paragraphs_all.get(para_idx + 1),
                table,
                &st.inline_flow_column(),
                self.dpi,
            );
        // 원본 text-frame 계약은 원점뿐 아니라 선언 상한과 기존 각주의 물리
        // 경계도 소유한다. legacy 원점이 있다고 이 조회를 생략하면 후속 컷은
        // safety band에서 먼저 잘려 원본 frame 중간에 여분 쪽을 만든다.
        // 인증한 text frame을 우선하고 같은 원점을 fit과 paint에 전달한다.
        let source_text_frame_top = layout_engine.native_text_frame_first_fragment_saved_top(
            para,
            para_idx.checked_sub(1).and_then(|i| paragraphs_all.get(i)),
            table,
            &st.inline_flow_column(),
            styles,
        );
        // The authenticated cut and both boxes also own their original first
        // anchor. Reusing only the cut while keeping a drifted sequential
        // cursor places a correct fragment in the wrong part of the page.
        let source_single_cell_first_placement = source_single_cell_row_frames.and_then(|frame| {
            if st.col_count != 1
                || !std::ptr::eq(table, row_geometry_table)
                || host_frame
                    != (
                        st.pages.len(),
                        st.current_column,
                        st.current_zone_y_offset.to_bits(),
                    )
            {
                return None;
            }
            let base = st.vpos_page_base.unwrap_or(0);
            let anchor = hwpunit_to_px(frame.opening_anchor_hu.checked_sub(base)?, self.dpi);
            let top = hwpunit_to_px(frame.opening_table_top_hu.checked_sub(base)?, self.dpi);
            if anchor < 0.0 || top < anchor || top + frame.opening_height > actual_first_boundary {
                return None;
            }
            // The shared first-fragment conversion opens outer_top once.
            let pre_margin_top = top - hwpunit_to_px(table.outer_margin_top as i32, self.dpi);
            Some(crate::renderer::float_placement::ParagraphFloatPlacement {
                flow: crate::renderer::float_placement::ParagraphFloatFlow::NextLine,
                anchor_y: anchor,
                stored_host_origin: Some(anchor),
                stored_successor_line_origin: None,
                table_left: None,
                table_top: pre_margin_top,
                occupied_bottom: top + frame.opening_height,
            })
        });
        // [#8149] 앞 쪽에서 포맷한 표를 이월해 새 단 첫머리에서 열면 host 문단 앞 간격은
        // 쓰지 않는다(배치도 같은 자리에 그린다). 한글문서파일형식 42쪽 표 270 은 41쪽에서
        // 포맷돼 앞 간격 6.7px 를 흐름에 더해 뒤 표 271 이 그만큼 내려갔다.
        let deferred_column_top_released_before = if st.flow_table_column_top() {
            (ft.host_spacing.before - ft.host_spacing.column_top_before).max(0.0)
                // [hwpx-cowork] 2026-11-26 R7A: 첫 행이 안 들어 다음 쪽(단) 맨 위로 넘긴 표는 host 간격에 든 세로 오프셋도 버린다 —
                //
                // 한/글 2022 tables20 squarefirst-1381: 어울림 표 다음 쪽 y 0, 뒤 문단 = 표 끝.
                + if first_row_deferred_to_next {
                    ft.host_spacing.before_vertical_offset
                } else {
                    0.0
                }
        } else {
            0.0
        };
        let side_wrap_host_style = styles.para_styles.get(para.para_shape_id as usize);
        let side_wrap_host_advance = side_wrap_host_style.map_or(0.0, |s| s.spacing_before)
            + fmt.line_advances_sum(0..fmt.line_count())
            + side_wrap_host_style.map_or(0.0, |s| s.spacing_after);
        // [hwpx-cowork] 2026-11-27 G2: 옆 줄 조각(>= 1440 HU)이 남는 문단 기준 어울림(SQUARE) 표가
        // 쪽/단 끝에서 나뉠 때는 첫 조각만 현재 단/쪽에 놓고 뒤 조각은 다음 쪽(단) 대기열
        // (`StateView::queued_table_continuations`, 다음 쪽 대기열)으로 보낸다.
        // 근거: 한/글 2022 regression-20261103 B 본문·다단 tbl SQUARE straddle 32사례 +
        // 합성 경계 실측(probes/g2_nextpage_queue_hangul.json C1~C4).
        let side_wrap_square_queue = !first_row_deferred_to_next
            && !table.common.treat_as_char
            && table.layout_text_wrap() == crate::model::shape::TextWrap::Square
            // [hwpx-cowork] 2026-12-08 rel-square r2: 쪽·종이 기준 어울림 나뉘는 표도 첫 조각만 이 쪽, 뒤 조각은 대기열, 뒤 문단은 첫 조각
            // 옆이다 — 한/글 2022 실측 fl_rel c-page-right-split-f0·f1(뒤 문단 7920·9900 w26954, 이어짐 다음 쪽 283)·d-2col-page-split-f0
            // (이어짐 다음 쪽 마지막 단). 잰 꼴(`page_square_split_kind` — 쪽 → 가로 단, 종이 → 가로 단·종이, 위 정렬)만.
            && (table.common.vert_rel_to == crate::model::shape::VertRelTo::Para
                || crate::renderer::typeset::page_square_split_kind(table))
            && matches!(
                table.common.layout_vert_align(),
                crate::model::shape::VertAlign::Top | crate::model::shape::VertAlign::Inside
            )
            && table.caption.is_none()
            && ft.table_footnotes.is_empty()
            // [hwpx-cowork] 2026-12-08 첫 줄 한/글 순서 정리: '저장 줄 없음' 조건을 뺐다 — 대기열(다음 쪽 대기열 넣기 → 대기 개체 먼저 놓기)과 옆 줄 조각
            // (기록과 줄 상자 겹침)은 저장 줄을 읽지 않는다. 한/글 2022 재저장본 한/글 실측 fl_geom g7-square-tbl-right-split: 뒤 문단 7920·9900 이
            // 원본처럼 첫 조각 옆(폭 26954)에 온다 — 종전 저장 줄 문단은 표를 따라 다음 쪽 끝 조각 아래(22132)로 갔다.
            && para.controls.len() == 1
            && st.square_table_has_side_line_slice(para, table, styles)
            // [hwpx-cowork] 2026-11-27 R8T15: 뒤 문단 줄이 조각 옆으로 흐르는 소비 지점은 인라인 흐름 계획(쪽 배치 목록의
            // 차지 상자로 줄 조각을 자름 — 어울림 가로 조각 깎기)이다. 그 계획이 받지 않는 문단(머리 번호·개요
            // 문단, 개체를 품은 문단)은 쪽 나눔이 옆 자리에 두어도 그리기가 조각 아래로 밀어 본문 끝을 넘긴다(G2 시험지 C1:
            // 번호 문단 줄 65663~79740 / 본문 65761). 그런 문단이 같은 쪽 안에 이어질 수 있으면 종전 길(표를 따라 다음 쪽)로 둔다.
            && paragraphs_all
                .iter()
                .skip(para_idx + 1)
                .take(64)
                .take_while(|next| !next.has_page_break())
                .all(|next| {
                    // [hwpx-cowork] 2026-11-27 R8T16: 받는 머리는 계획과 같은 판정(번호·개요 문단 포함).
                    let plain_style = styles
                        .para_styles
                        .get(next.para_shape_id as usize)
                        .is_some_and(|s| crate::renderer::inline_flow::inline_plan_accepts_head(next, s));
                    // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례: 뒤 문단의 '저장 줄 없음' 조건도 뺐다 — 옆 줄 조각(기록과 줄 상자 겹침)은 저장 줄을
                    // 읽지 않는다(fl_geom g7 재저장본 뒤 문단 둘 = 원본과 같은 7920·9900, 폭 26954).
                    plain_style && next.controls.is_empty()
                });
        //
        // 앵커 줄 아래에 자리를 남기는 문단 기준 자리차지 나뉘는 표(저장 줄 없는 빈 앵커, 표 하나, 캡션·칸 각주 없음, 한 단)는 첫 조각만 이 쪽에
        // 놓고 띠를 배치 목록에 올린 뒤 흐름을 앵커 줄 끝으로 — 뒤 조각은 다음 쪽(단) 대기열(`TopBottomBand`). 한/글 2022 값 mwk6n90e88937c
        // 문단 1(오프셋 10879): 뒤 문단 2~7 첫 줄이 쪽 0 의 띠 위(2600~11280), 표는 쪽 0~4, 문단 7 둘째 줄 = 쪽 4 17881.
        // [hwpx-cowork] 2026-12-07: 보이는 글이 있는 host 도 모든 글줄을 표 위에 확정했으면(`FullParagraph` +
        // `inline_flow_plans`) 뒤 문단 시작 자리 = 확정된 host 끝(`st.current_height`)이 표 띠 위끝보다 위일 때
        //
        let visible_host_all_above = st.inline_flow_plans.contains_key(&para_idx)
            && st.current_items.iter().any(|item| {
                matches!(item, PageItem::FullParagraph { para_index } if *para_index == para_idx)
            });
        let anchor_bottom = if visible_host_all_above {
            st.current_height
        } else {
            input.para_start_height
                + fmt.spacing_before
                + fmt.line_heights.first().copied().unwrap_or(0.0)
        };
        let topbottom_band_queue = !first_row_deferred_to_next
            && !queue_whole_table
            && !side_wrap_square_queue
            && st.col_count == 1
            // [hwpx-cowork] 2026-12-01: 빈 앵커가 조판 부호 하나뿐인 꼴(종전 `empty_unstored_host`)에서, 구역·단 정의와 이 단에 먼저 놓인
            // 어울림·글 뒤·글 앞 표가 함께 든 빈 앵커까지(`band_anchor_host_controls` — 줄 자리·가로 조각 깎기 앵커 줄은 그 상자를 옆으로만 피함, mwy9ont77526ec 문단 0).
            && crate::renderer::typeset::controls::object_place::band_anchor_host_controls(st, para, para_idx, ctrl_idx)
            && table.caption.is_none()
            && ft.table_footnotes.is_empty()
            && crate::renderer::typeset::controls::object_place::split_table_leaves_band_room(
                st,
                para,
                para_idx,
                ctrl_idx,
                table,
                input.para_start_height,
                anchor_bottom,
                styles,
                std::slice::from_ref(mt),
                self.dpi,
            );
        // [hwpx-cowork] 2026-12-08 rel-square r11: 옆 조각이 없는 쪽·종이 기준 어울림 나뉘는 표 — host 줄은 **줄마다** 판정한다(기록과 줄 상자 겹침
        ///: 차지 상자와 안 겹치는 줄은 제자리, 걸린 줄은 상자 아래 — 상자가 쪽을 넘으므로 그 단 끝). 상자 위에 다 드는 앞 줄
        // `[0, k)` 만 지금 내고, 나머지 `[k, n)` 은 공통 대기열 꼬리(`computed_host_tail` → `step.rs` → `paragraph_flow.rs` 의 대기열 꼬리)로
        // 맡겨 다음 쪽에서 이어진 조각(대기열이 먼저 — 대기 개체 먼저 놓기) 아래에 잇는다. 문단 기준 R8T(문단째 밀기)는 건드리지 않는다.
        // 한/글 2022 실측 fl_rel c-page-split-full-w42000(원본·재저장 같음): 표 폭 42000(옆 폭 < 1440), 상자 1945~ → host 0번 줄 0 제자리,
        // 1·2번 줄 다음 쪽 22416·24396(= 이어진 조각 283 + 21850 + 283), 뒤 문단 26376.
        let mut computed_host_tail = computed_host_tail;
        if computed_host_tail.is_none()
            && !first_row_deferred_to_next
            && !queue_whole_table
            && !side_wrap_square_queue
            && !topbottom_band_queue
            && header_stub_rows.is_none()
            && st.col_count == 1
            && para_has_visible_text(para)
            && ((crate::renderer::typeset::page_square_split_kind(table)
                && !st.square_table_has_side_line_slice(para, table, styles)
                && crate::renderer::float_placement::page_square_split_leaves_no_line_slice(
                    table,
                    i64::from(crate::renderer::px_to_hwpunit(st.inline_flow_column().width, self.dpi)),
                )
                && st.page_square_table_overflows_frame(table, Some(mt.total_height)))
                // [hwpx-cowork] 2026-12-09 held-cases: 쪽 기준 자리차지 나뉘는 표도 host 줄마다(기록과 줄 상자 겹침 ① — 자리차지는 옆 조각이 없다).
                //
                || crate::renderer::typeset::page_topbottom_split_overflows(st, table, Some(mt.total_height)))
        {
            if let Some(origin) = crate::renderer::typeset::page_anchored_square_origin_px(st, table) {
                let box_top = origin
                    + hwpunit_to_px(
                        crate::renderer::float_placement::signed_hwpunit(table.common.vertical_offset),
                        self.dpi,
                    );
                let total = fmt.line_count();
                let mut y = st.current_height + fmt.spacing_before;
                let mut k = 0;
                while k < total && y + fmt.line_heights[k] <= box_top + 0.01 {
                    y += fmt.line_advance(k);
                    k += 1;
                }
                if k < total {
                    if k > 0 {
                        st.append_item(PageItem::PartialParagraph { para_index: para_idx, start_line: 0, end_line: k });
                        st.advance_flow_by(fmt.spacing_before + (0..k).map(|i| fmt.line_advance(i)).sum::<f64>());
                    }
                    st.mark_pre_emitted_host(para_idx);
                    computed_host_tail = Some(crate::renderer::typeset::paragraph::metrics::FormattedHostTail {
                        first_line: k,
                        paragraph: fmt.clone(),
                    });
                    common_queue = true;
                }
            }
        }
        let prepared = BlockTableContinuationPreparedState {
            data: BlockTableContinuationPreparedData {
                computed_host_tail,
                first_anchor_offset_consumed,
                opening_rowspan_block_cuts_after_first_row,
                host_placement: source_single_cell_first_placement.or(fragment_host_placement),
                frame_host_band_top,
                host_frame,
                empty_opening_row_frame,
                row_count,
                cell_spacing: cs,
                can_intra_split,
                base_available,
                table_available,
                // Native 개체의 선언 높이를 첫 텍스트 프레임 예산으로 쓰는 계약이다.
                // HWPX에서는 저장 원점이 유효해도 inline 개체 줄의 마지막 간격이
                // cut 전진 높이에 포함되므로 같은 선언 높이가 cut의 상한은 아니다.
                // 그 포맷의 첫 물리 상자는 saved_single_cell_opening_frame_cut이
                // 종료 줄·패딩과 선언 상자를 독립적으로 인증한 경로에서 예약한다.
                source_text_first_frame_height: source_text_frame_top
                    .filter(|_| st.profile.hwp5_stored_pagination_layout())
                    .map(|_| hwpunit_to_px(table.common.height as i32, self.dpi)),
                source_single_cell_row_frames,
                rowspan_touched,
                cut_row_heights: cut_row_h,
                splittable_rows: mt.splittable_rows(row_count), // [hwpx-cowork]
                stored_row_heights: Default::default(),
                stored_coordinate_evidence: Default::default(),
                page_end_guard: Default::default(), // [hwpx-cowork]
                whole_row_fit_heights: whole_row_fit_h,
                stored_rewinding_rowbreak_uses_painted_row_footprint,
                first_fragment_painted_row_footer_guard,
                caption_is_top,
                caption_overhead,
                total_rows_height: total_rows_h,
                total_footnote_height: total_footnote,
                queue_table_footnotes,
                table_footnotes: ft.table_footnotes.clone(),
                host_spacing_total: host_spacing_total - deferred_column_top_released_before,
                host_spacing_before: ft.host_spacing.before - deferred_column_top_released_before,
                host_spacing_owns_vertical_offset: ft.host_spacing.before_vertical_offset > 0.0,
                first_row_deferred_to_next,
                header_stub_rows,
                host_spacing_after_only: ft.host_spacing.spacing_after_only,
                terminal_outer_bottom_flow: ft.host_spacing.terminal_outer_bottom_flow,
                terminal_host_spacing,
                strict_following_plain_text_fit: ft.strict_following_plain_text_fit,
                budget_para_start_height,
                first_fragment_actual_footnote_boundary:
                    (stored_ordinary_rowbreak_rewind_uses_actual_footnote_boundary
                        || native_hwp5_internal_reset_rewind_needs_anchor_resync
                        // An authenticated first text frame is capped by its source
                        // object box. Reserve actual existing notes, rather than
                        // shortening that box again by a heuristic safety band.
                        // The cut and paint consume the same saved origin and cap;
                        // queued new notes still require their own physical fit.
                        || (st.profile.hwp5_stored_pagination_layout()
                            && source_text_frame_top.is_some())
                        || empty_opening_row_frame.is_some()
                        || source_single_cell_first_placement.is_some()
                        // [#8105] 한/글 실측(사다리 D): 쪽 끝 경계는 이미 놓인 각주 영역의 위(구분선 위
                        // 여백 포함)다 — 보수 안전띠는 없다(1130000 50쪽 표 pi=532 행 0 이 각주 위까지
                        // 통째로 든다). 각주가 없는 쪽은 띠도 없어 그대로 두고, 표 자신의 각주는 따로
                        // 수용을 판정하므로 제외한다.
                        // [hwpx-cowork] 2026-12-08: 이 쪽 각주 몫은 개체 예산 판 — 본문 제한 0 표에는 이 경계가 없다(fl_note cell-f0 첫 조각 61454).
                        || (st.object_note_share_px(&table.common) > 0.0 && ft.table_footnotes.is_empty()))
                    .then(|| st.object_note_limited_body_height(&table.common)),
                source_next_positive_rewind: next_rewinds_after_table && !next_starts_new_page,
                source_terminal_suffix_start: (st.profile.hwp5_stored_pagination_layout()
                    || st.profile.hwpx_stored_layout())
                .then(|| {
                    if st.profile.session_edited()
                        || !std::ptr::eq(table, row_geometry_table)
                        || self.render_normalization.table_text_reflowed(table)
                    {
                        return None;
                    }
                    crate::renderer::float_placement::stored_table_terminal_suffix_start(
                        para,
                        paragraphs_all.get(para_idx + 1)?,
                        table,
                    )
                })
                .flatten(),
                first_fragment_saved_offset: {
                    let column = st.inline_flow_column();
                    source_single_cell_first_placement
                        .map(|placement| placement.anchor_y)
                        .or_else(|| {
                            source_text_frame_top
                                .or(legacy_source_top)
                                .map(|top| top - column.y)
                        })
                        .or_else(|| {
                            // HWPX의 한 줄 캡션 다음에 오는 빈 호스트의 Square RowBreak 표는
                            // 저장 LineSeg 사다리에서 표의 첫 원점이 확정된다. 앞 문단을
                            // 재측정한 흐름이 한 줄 이상 길어져도 분할 스캐너는 paint와
                            // 같은 저장 원점에서 남은 쪽 높이를 계산해야 한다.
                            let prev = para_idx
                                .checked_sub(1)
                                .and_then(|i| paragraphs_all.get(i))?;
                            if !st.profile.hwpx_stored_layout()
                                || st.profile.session_edited()
                                || !prev.controls.is_empty()
                                || !para_has_visible_text(prev)
                                || para_has_visible_text(para)
                                || para.controls.len() != 1
                                || table.common.treat_as_char
                                || !matches!(
                                    table.layout_text_wrap(),
                                    crate::model::shape::TextWrap::Square
                                )
                                || !matches!(
                                    table.common.vert_rel_to,
                                    crate::model::shape::VertRelTo::Para
                                )
                                || table.common.vertical_offset != 0
                                || !matches!(
                                    table.layout_page_break(),
                                    crate::model::table::TablePageBreak::RowBreak
                                )
                                || table.row_count <= 1
                            {
                                return None;
                            }
                            let mut previous_lines = prev
                                .line_segs
                                .iter()
                                .filter(|seg| !is_synthetic_line_seg(seg));
                            let previous = previous_lines.next()?;
                            if previous_lines.next().is_some() {
                                return None;
                            }
                            let mut host_lines = para
                                .line_segs
                                .iter()
                                .filter(|seg| !is_synthetic_line_seg(seg));
                            let host = host_lines.next()?;
                            if host_lines.next().is_some()
                                || previous
                                    .vertical_pos
                                    .saturating_add(previous.line_height)
                                    .saturating_add(previous.line_spacing)
                                    != host.vertical_pos
                            {
                                return None;
                            }
                            let (saved_top, _) = line_seg_visible_bounds_px(
                                host,
                                st.vpos_page_base.unwrap_or(0),
                                self.dpi,
                            )?;
                            (saved_top <= st.current_height && saved_top < table_available)
                                .then_some(saved_top)
                        })
                },
                next_para_stored_top: paragraphs_all.get(para_idx + 1).and_then(|next| {
                    let seg = next
                        .line_segs
                        .first()
                        .filter(|seg| !is_synthetic_line_seg(seg))?;
                    let spacing_before = styles
                        .para_styles
                        .get(next.para_shape_id as usize)
                        .map_or(0.0, |style| style.spacing_before);
                    Some((seg.vertical_pos, spacing_before))
                }),
                source_cellbreak_row_end: (self.profile.get().hwp5_stored_pagination_layout()
                    && !self.profile.get().session_edited())
                .then(|| paragraphs_all.get(para_idx + 1))
                .flatten()
                .and_then(|next| {
                    crate::renderer::float_placement::stored_cellbreak_fragment_row_end(
                        table, para, next,
                    )
                })
                .or_else(|| {
                    let end = declared_cellbreak_prefix_end?;
                    let frame = hwpunit_to_px(table.common.height as i32, self.dpi);
                    let top = fragment_host_placement.map_or(
                        st.current_height
                            + ft.host_spacing.before
                            + hwpunit_to_px(table.common.vertical_offset as i32, self.dpi),
                        |placement| placement.table_top,
                    );
                    // 같은 선언이어도 현재 호스트·캡션·바깥 여백이 본문 안에 들어야 한다.
                    (top >= st.current_height
                        && top
                            + caption_overhead
                            + frame
                            + hwpunit_to_px(table.outer_margin_bottom as i32, self.dpi)
                            <= table_available + 0.5)
                        .then_some(end)
                }),
                // 표 25처럼 저장 table 높이 안에는 들어가지만 셀 원문은 그보다 훨씬 긴
                // HWP5 RowBreak 표는 PDF가 마지막 continuation 표와 URL 각주 사이에
                // 일반 40px safety margin을 두지 않는다. 이 예외는 셀 각주가 많은
                // 고정-height 표로 한정한다. 실제 FootnoteArea 높이는 queue의 composed
                // line 측정으로 계속 예약하므로 본문/각주 충돌을 허용하지 않는다.
                relax_terminal_table_footnote_fit: st.profile.hwp5_stored_pagination_layout()
                    && queue_table_footnotes
                    && ft.table_footnotes.len() >= 8
                    && declared_table_height > 0.0
                    && total_rows_h > declared_table_height * 2.0,
                host_line_trails_table,
                side_wrap_host_advance,
            },
            layout_engine,
        };
        let source = BlockTableContinuationSource {
            para_index: para_idx,
            control_index: ctrl_idx,
            paragraph: para,
            paragraphs_all,
            composed_all,
            table,
            row_geometry_table,
            measured_table: mt,
            styles,
        };
        let placeholder = st.transfer_placeholder();
        let flow_state = std::mem::replace(st, placeholder);
        let mut context =
            BlockTableContinuationContext::new(continuation_fragment_budget, prepared, flow_state);
        // [hwpx-cowork] 2026-12-08: 다단의 본문 제한 0 문단 기준 자리차지 표는 첫 조각 뒤 조각을 공통 대기열로(다음 쪽 마지막 단 —
        // `QueuedTableContinuationMode::CommonQueue`, 한/글 2022 fl_geom g6 · fl_note n4 · fl_col k1~k3).
        let common_queue = common_queue
            || (st.col_count > 1
                && is_para_topbottom_float(&table.common)
                && !table.common.flow_with_text
                && !table.common.treat_as_char
                && !topbottom_band_queue
                && !side_wrap_square_queue);
        if header_stub_rows.is_some() || (common_queue && !topbottom_band_queue && !side_wrap_square_queue) {
            context.yield_mode =
                Some(crate::renderer::typeset::QueuedTableContinuationMode::CommonQueue);
            context.yield_before_first = queue_whole_table;
        } else if topbottom_band_queue {
            context.yield_mode =
                Some(crate::renderer::typeset::QueuedTableContinuationMode::TopBottomBand);
        } else if side_wrap_square_queue {
            context.yield_mode =
                Some(crate::renderer::typeset::QueuedTableContinuationMode::SideWrapSquare);
        } else if queue_whole_table {
            context.yield_mode =
                Some(crate::renderer::typeset::QueuedTableContinuationMode::DeferredTableBreak);
            context.yield_before_first = true;
        }
        (context, source)
    }
}
