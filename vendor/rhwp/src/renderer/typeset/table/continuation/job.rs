//! 표 도메인 조정. 기존 평가·상태 쓰기 순서를 보존한다.

use crate::renderer::typeset::{
    para_has_visible_text, BlockTableContinuationSource, ColumnDef, ComposedParagraph, Control,
    EndnoteDeferral, MeasuredTable, PaginationResult, Paragraph,
    ResolvedStyleSet, ResumablePaginationStep, ResumableTablePaginationJob, SectionTypesetInput,
    TypesetEngine,
};

impl TypesetEngine {
    // [hwpx-cowork] 재개형 표 쪽 나눔이 받는 문서 형상인가 — 측정 없이 알 수 있는 조건만(아래 `begin_resumable_table_pagination`
    // 의 첫 두 검사 그대로). `begin_deferred_pagination` 이 구역 측정(큰 표는 수십~백 ms) 뒤에야 이 검사에서 거절돼 Fallback 으로
    // 떨어지고, 이어지는 전체 쪽 나눔이 같은 측정을 다시 했다(2026-11-18 — 문단이 여럿인 보통 문서는 늘 거절). 측정 전에 묻는다.
    pub(crate) fn resumable_table_pagination_shape_supported(
        paragraphs: &[Paragraph],
        column_def: &ColumnDef,
        paragraph_index: usize,
        control_index: usize,
    ) -> bool {
        if paragraphs.len() != 1 || paragraph_index != 0 || column_def.column_count.max(1) != 1 {
            return false;
        }
        let Some(para) = paragraphs.get(paragraph_index) else {
            return false;
        };
        let table = match para.controls.get(control_index) {
            Some(Control::Table(table)) => table,
            _ => return false,
        };
        !(table.common.treat_as_char
            || !matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            || table.row_count <= 1
            || para_has_visible_text(para)
            || para.controls.iter().enumerate().any(|(index, control)| {
                index != control_index
                    && !matches!(
                        control,
                        Control::SectionDef(_) | Control::ColumnDef(_) | Control::Bookmark(_)
                    )
            })
            || para
                .controls
                .iter()
                .enumerate()
                .skip(control_index + 1)
                .any(|(_, control)| !matches!(control, Control::Bookmark(_))))
    }

    /// [#2424] 단일 문단의 마지막 대형 RowBreak 표를 shadow flow state에서 시작한다.
    ///
    /// Stage D의 첫 fast path는 편집 지연 대상이 문서의 유일한 본문 표인 형상으로
    /// 의도적으로 제한한다. 지원 범위를 벗어나면 caller가 기존 full paginate로
    /// fallback할 수 있도록 `None`을 반환한다.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn begin_resumable_table_pagination(
        &self,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        section_def: &crate::model::document::SectionDef,
        column_def: &ColumnDef,
        section_index: usize,
        measured_tables: &[MeasuredTable],
        profile: crate::model::provenance::LayoutCompatibilityProfile,
        skip_spacing_before_prededuct: bool,
        hwp3_origin_page_tolerance: bool,
        paragraph_index: usize,
        control_index: usize,
        fragment_budget: usize,
    ) -> Option<ResumableTablePaginationJob> {
        // [hwpx-cowork] 2026-11-25 R4B2: 호환 옵션(머리말·꼬리말 늘림, 구역 단위 머리말)이면 쪽마다 본문 틀이 바뀌고 머리말
        // 고르기도 다르다 — 이 지름길은 그 단계를 갖지 않으므로 전체 조판(`typeset::section`)으로 물러난다.
        if styles.flow_options.extend_header_footer {
            return None;
        }
        // [hwpx-cowork] 형상 검사는 측정 전에도 쓰는 한 곳(`resumable_table_pagination_shape_supported`)에 둔다.
        if !Self::resumable_table_pagination_shape_supported(
            paragraphs,
            column_def,
            paragraph_index,
            control_index,
        ) {
            return None;
        }
        let no_breaks = Default::default();
        //
        // 원래 단의 줄·개체 판정이 만든 상태를 넘겨받는다. 가상의 단을 따로 만들지 않는다.
        let input = SectionTypesetInput {
            paragraphs, composed, styles, page_def: &section_def.page_def, column_def, section_index, measured_tables,
            hide_empty_line: section_def.hide_empty_line, profile, skip_spacing_before_prededuct, hwp3_origin_page_tolerance,
            footnote_shape: Some(&section_def.footnote_shape), endnote_shape: Some(&section_def.endnote_shape),
            force_break_before: &no_breaks, endnote_deferral: EndnoteDeferral::None,
        };
        crate::document_core::open_mark("b.state", false);
        let mut context = self.begin_table_from_section(&input, paragraph_index, control_index)?;
        // [hwpx-cowork] 2026-11-29 점진 열기 진단 — 표 시작(앞 단 판정 + 표 준비) 걸음.
        crate::document_core::open_mark("b.inner", false);
        context.fragment_budget = fragment_budget.max(1);
        Some(ResumableTablePaginationJob { context, first_column_pending: true, paragraph_index, control_index })
    }

    pub(crate) fn step_resumable_table_pagination(
        &self,
        job: &mut ResumableTablePaginationJob,
        paragraph: &Paragraph,
        paragraphs_all: &[Paragraph],
        table: &crate::model::table::Table,
        measured_table: &MeasuredTable,
        styles: &ResolvedStyleSet,
        fragment_budget: usize,
    ) -> ResumablePaginationStep {
        self.profile.set(job.context.flow_state.profile);
        let before = job.context.cursor.fragments_emitted;
        let source = BlockTableContinuationSource {
            para_index: job.paragraph_index,
            control_index: job.control_index,
            paragraph,
            paragraphs_all,
            // 재개 작업은 host 글이 없는 표만 받는다(`begin_resumable_table_pagination`).
            composed_all: &[],
            table,
            row_geometry_table: measured_table.row_geometry_table(table),
            measured_table,
            styles,
        };
        let in_current_column = std::mem::take(&mut job.first_column_pending);
        self.advance_table_columns(&mut job.context, source, fragment_budget, in_current_column);
        ResumablePaginationStep {
            fragments_processed: job.context.cursor.fragments_emitted.saturating_sub(before),
            complete: job.context.is_complete(),
        }
    }

    pub(crate) fn finish_resumable_table_pagination(
        &self,
        job: ResumableTablePaginationJob,
        paragraphs: &[Paragraph],
        section_index: usize,
    ) -> Option<PaginationResult> {
        if !job.context.is_complete() {
            return None;
        }
        Some(self.publish_table_fragments(job, paragraphs, section_index))
    }

    // [hwpx-cowork] 앞 조각의 실제 cut과 남은 행 높이에서 기존 표 조판기를 이어간다.
    pub(crate) fn resume_table_band(
        &self,
        job: &mut ResumableTablePaginationJob,
        row: usize,
        cut: &[usize],
        height: Option<f64>,
    ) {
        Self::resume_block_at_cut(&mut job.context, row, cut, height);
    }

    // [hwpx-cowork] 표만 담긴 창과 뒤 문단을 포함한 마지막 창은 같은 표 조각 하나 입구를 복원한다.
    pub(in crate::renderer::typeset) fn resume_block_at_cut(
        context: &mut crate::renderer::typeset::BlockTableContinuationContext,
        row: usize, cut: &[usize], height: Option<f64>,
    ) {
        let cursor = &mut context.cursor;
        cursor.row = row;
        cursor.is_continuation = true;
        cursor.fragments_emitted = 1;
        cursor.start_cut = cut.to_vec();
        cursor.start_row_height_override = height;
        context.prepared.first_anchor_offset_consumed = true;
    }

    // [hwpx-cowork] 다음 입력/유휴 조각은 마지막으로 발행한 실제 컷에서 이어간다.
    pub(crate) fn table_band_cursor(
        job: &ResumableTablePaginationJob,
    ) -> Option<(usize, Vec<usize>, Option<f64>)> {
        let c = &job.context.cursor;
        // [hwpx-cowork] 블록/걸침의 물리 원장은 단순 행·줄 컷으로 재현할 수 없다.
        (!c.start_cut_is_block
            && c.straddle_page_bands.is_empty()
            && c.stored_block_frame.is_none())
        .then(|| (c.row, c.start_cut.clone(), c.start_row_height_override))
    }

    pub(crate) fn publish_table_fragments(
        &self,
        job: ResumableTablePaginationJob,
        paragraphs: &[Paragraph],
        section_index: usize,
    ) -> PaginationResult {
        let mut state = job.context.into_flow_state();
        if !state.current_items.is_empty() {
            state.flush_column_always();
        }
        state.ensure_page();
        let (hf_entries, page_number_pos) =
            Self::collect_header_footer_controls(paragraphs, section_index);
        state.finalize_pages(&hf_entries, &page_number_pos, paragraphs);
        state.into_result()
    }

    pub(crate) fn resumable_table_target(job: &ResumableTablePaginationJob) -> (usize, usize) {
        (job.paragraph_index, job.control_index)
    }
}
