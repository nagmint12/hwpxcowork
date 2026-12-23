//! 확정한 항목·흐름·소유권 표시의 적용. fit 조건을 다시 계산하지 않는다.
use super::TypesetState;
use crate::renderer::typeset::{
    DeferredSquarePictureControl, EndnoteRef, HeaderFooterApply, HeaderFooterRef, PageItem,
    PaginationResult, Paragraph, VisibleFloatExclusion,
};

impl TypesetState {
    pub(in crate::renderer::typeset) fn set_hidden_line_reflow_active(&mut self, active: bool) {
        self.data.hidden_line_reflow_active = active;
    }

    pub(in crate::renderer::typeset) fn replace_deferred_table_successor_start(
        &mut self,
        start: Option<usize>,
    ) -> Option<usize> {
        std::mem::replace(&mut self.data.deferred_table_successor_start, start)
    }

    pub(in crate::renderer::typeset) fn defer_table_terminal_gap(
        &mut self,
        para_index: usize,
        control_index: usize,
    ) {
        self.data.pending_table_terminal_gap = Some(super::data::DeferredTableTerminalGap {
            para_index,
            control_index,
            flow_end: self.data.current_height,
            page_index: self.data.pages.len(),
            column_index: self.data.current_column,
        });
    }

    /// 지연 표 뒤 줄은 원래 host가 아니라 현재 물리 흐름에서 증명한다.
    /// 사이 문단이 공간을 소비하거나 쪽/단이 바뀌면 그 계약은 종료한다.
    pub(in crate::renderer::typeset) fn consume_pending_table_terminal_gap(
        &mut self,
        para_index: usize,
        paragraphs: &[Paragraph],
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
        dpi: f64,
    ) {
        let Some(witness) = self.data.pending_table_terminal_gap.take() else {
            return;
        };
        if witness.page_index != self.data.pages.len()
            || witness.column_index != self.data.current_column
            || witness.flow_end != self.data.current_height
        {
            return;
        }
        let Some(para) = paragraphs.get(para_index) else {
            return;
        };
        let Some(crate::model::control::Control::Table(table)) = paragraphs
            .get(witness.para_index)
            .and_then(|host| host.controls.get(witness.control_index))
        else {
            return;
        };
        if let Some(gap) = crate::renderer::float_placement::stored_terminal_empty_line_gap(
            para,
            table,
            styles,
            self.data.profile,
            witness.flow_end,
            dpi,
        ) {
            if std::env::var_os("RHWP_DIAG_SCAN").is_some() {
                eprintln!(
                    "DIAG_SCAN DEFERRED_TERMINAL_GAP pi={} ci={} next={} flow={:.3} gap={:.3}",
                    witness.para_index, witness.control_index, para_index, witness.flow_end, gap,
                );
            }
            self.advance_flow_by(gap);
            self.record_stored_paragraph_flow_end(witness.para_index, self.data.current_height);
        } else if para.controls.is_empty() && !super::super::para_has_visible_text(para) {
            // 글자가 없다고 줄 상자를 없애지 않는다. 기존 문단 fit가 그 줄을
            // 수용하면 실제 흐름 전진으로 다음 호출에서 witness가 폐기된다.
            self.data.pending_table_terminal_gap = Some(witness);
        }
    }

    pub(in crate::renderer::typeset) fn discard_terminal_blank_only_page(
        &mut self,
        paragraphs: &[Paragraph],
    ) {
        super::finalize::discard_terminal_blank_only_page(&mut self.data.pages, paragraphs);
        // [hwpx-cowork] 2026-11-28 K14ⓟ: 버린 끝 쪽의 기록도 뺀다(읽는 곳 없음).
        let count = self.data.value.pages.len();
        self.data.value.page_records.truncate(count);
    }
    pub(in crate::renderer::typeset) fn finalize_pages(
        &mut self,
        entries: &[(usize, HeaderFooterRef, bool, HeaderFooterApply)],
        number: &Option<crate::model::control::PageNumberPos>,
        paragraphs: &[Paragraph],
    ) {
        super::finalize::finalize_pages(&mut self.data.pages, entries, number, paragraphs);
    }
    pub(in crate::renderer::typeset) fn finalize_pages_with_storage<S: crate::storage::Storage>(
        &mut self,
        entries: &[(usize, HeaderFooterRef, bool, HeaderFooterApply)],
        number: &Option<crate::model::control::PageNumberPos>,
        paragraphs: &[Paragraph],
        storage: &S,
    ) -> Result<(), S::Error> {
        super::finalize::finalize_pages_with_storage(
            &mut self.data.pages,
            entries,
            number,
            paragraphs,
            storage,
        )
    }
    #[track_caller]
    pub(in crate::renderer::typeset) fn append_item(&mut self, item: PageItem) {
        match self.append_item_with_storage(item, &crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn queue_pile_picture<S: crate::storage::Storage>(
        &mut self,
        para_index: usize,
        control_index: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.queue.picture_pile
        self.trace_fallback(para_index, "object.queue.picture_pile");
        storage.push(&mut self.data.pending_picture_pile, (para_index, control_index))
    }

    /// [hwpx-cowork] 2026-12-08: 조판 결정 기록(`getLayoutDecisions`)에 방금 넣은 항목을 부른 코드 줄과 함께 적는다 —
    /// `append_item_with_storage` 를 거치지 않는 문단 항목 넣기(줄 수용·조각 확정)도 기록에 보이게. 기록을 켰을 때만.
    #[track_caller]
    pub(in crate::renderer::typeset) fn trace_last_item(&self) {
        if crate::renderer::layout_trace_log::enabled() {
            if let Some(item) = self.data.current_items.last() {
                let h = self.data.current_height;
                crate::renderer::layout_trace_log::record(
                    self.data.pages.len(),
                    "item",
                    h,
                    h,
                    format!("{:?}", item),
                    std::panic::Location::caller(),
                );
            }
        }
    }

    #[track_caller]
    pub(in crate::renderer::typeset) fn append_item_with_storage<S: crate::storage::Storage>(
        &mut self,
        item: PageItem,
        storage: &S,
    ) -> Result<(), S::Error> {
        // 본문 표의 공통 이어받기도 등록된 미주 문단의 소속을 유지한다.
        // 단 전환은 이 표시를 초기화하므로 각 조각의 소유에서 다시 게시한다.
        if crate::renderer::typeset::page_item_para_index(&item).is_some_and(|index| {
            self.data.endnote_para_base.is_some_and(|base| {
                index >= base && index - base < self.data.endnote_paragraphs.len()
            })
        }) {
            self.data.current_endnote_flow = true;
        }
        // [hwpx-cowork] Record the accepted item on both bounded and ordinary storage paths.
        if crate::renderer::layout_trace_log::enabled() {
            let h = self.data.current_height;
            crate::renderer::layout_trace_log::record(
                self.data.pages.len(),
                "item",
                h,
                h,
                format!("{:?}", item),
                std::panic::Location::caller(),
            );
        }
        storage.push(&mut self.data.current_items, item)?;

        Ok(())
    }
    /// [hwpx-cowork] 현재 단에서 시작한 저장 줄 없는 본문 문단의 시작을 기록한다
    /// (`register_page_anchored_topbottom_band` 의 앵커 앞 문단 밀기).
    pub(in crate::renderer::typeset) fn record_generated_para_start(&mut self, para_index: usize) {
        let start = self.data.current_height;
        self.data
            .column_generated_para_starts
            .push((para_index, start));
    }
    /// [hwpx-cowork] 2026-12-19 ENG C4: 저장 줄 없는 문단이 **현재 단에서** 시작했다고 적힌 흐름(단 상대 px)만 — 단을 바꾸면 기록이 비므로
    /// 앞 단의 계획 시작(`inline_flow_plans`)은 보지 않는다(통째 넘긴 문단의 원점 — `section/controls.rs`).
    pub(in crate::renderer::typeset) fn generated_para_start_in_column(&self, para_index: usize) -> Option<f64> {
        self.data
            .column_generated_para_starts
            .iter()
            .rev()
            .find(|(pi, _)| *pi == para_index)
            .map(|(_, start)| *start)
    }
    /// [hwpx-cowork] 2026-11-25 R4A: 저장 줄 없는 문단이 현재 단에서 실제로 시작한 흐름(단 상대 px) — 줄 짓기 계획이
    /// 소유한 문단은 그 계획의 시작, 아니면 맞춤 전에 띠 아래로 옮긴 시작(`record_generated_para_start`). 문단 기준 개체의
    /// 자리식이 쓰는 문단 위이고 배치의 문단 위와 같다.
    pub(in crate::renderer::typeset) fn generated_paragraph_top(&self, para_index: usize) -> Option<f64> {
        self.data
            .inline_flow_plans
            .get(&para_index)
            .map(|plan| plan.start)
            .or_else(|| {
                self.data
                    .column_generated_para_starts
                    .iter()
                    .rev()
                    .find(|(pi, _)| *pi == para_index)
                    .map(|(_, start)| *start)
            })
    }
    /// [hwpx-cowork] 2026-11-25 R4A: 쪽 배치 목록의 겹침 피하기로 내린 개체의 차지 상자 위끝(단 상대 px).
    pub(in crate::renderer::typeset) fn page_list_pushed_top(&self, para_index: usize, control_index: usize) -> Option<f64> {
        self.data
            .paragraph_float_placements
            .get(&(para_index, control_index))
            .filter(|placement| {
                matches!(
                    placement.flow,
                    crate::renderer::float_placement::ParagraphFloatFlow::PageListPushed { .. }
                )
            })
            .map(|placement| placement.table_top)
    }
    /// [hwpx-cowork] 현재 단에서 같은 항목 하나를 뺀다(다음 쪽으로 미룬 개체).
    pub(in crate::renderer::typeset) fn remove_shape_item(&mut self, para_index: usize, control_index: usize) -> bool {
        let Some(at) = self.data.current_items.iter().rposition(|it| {
            matches!(it, PageItem::Shape { para_index: p, control_index: c } if *p == para_index && *c == control_index)
        }) else {
            return false;
        };
        self.data.current_items.remove(at);
        true
    }
    pub(in crate::renderer::typeset) fn remove_last_item(&mut self) -> Option<PageItem> {
        self.data.current_items.pop()
    }
    #[track_caller]
    pub(in crate::renderer::typeset) fn advance_flow_by(&mut self, height: f64) {
        let before = self.data.current_height;
        self.data.current_height += height;
        if crate::renderer::layout_trace_log::enabled() {
            crate::renderer::layout_trace_log::record(
                self.data.pages.len(),
                "advance",
                before,
                self.data.current_height,
                String::new(),
                std::panic::Location::caller(),
            );
        }
    }
    #[track_caller]
    pub(in crate::renderer::typeset) fn reclaim_flow_by(&mut self, height: f64) {
        let before = self.data.current_height;
        self.data.current_height -= height;
        if crate::renderer::layout_trace_log::enabled() {
            crate::renderer::layout_trace_log::record(
                self.data.pages.len(),
                "reclaim",
                before,
                self.data.current_height,
                String::new(),
                std::panic::Location::caller(),
            );
        }
    }
    #[track_caller]
    pub(in crate::renderer::typeset) fn align_flow_to(&mut self, height: f64) {
        let before = self.data.current_height;
        self.data.current_height = height;
        if crate::renderer::layout_trace_log::enabled() {
            crate::renderer::layout_trace_log::record(
                self.data.pages.len(),
                "align",
                before,
                height,
                String::new(),
                std::panic::Location::caller(),
            );
        }
    }
    pub(in crate::renderer::typeset) fn collect_endnote(&mut self, note: EndnoteRef) {
        self.data.endnotes.push(note);
    }
    pub(in crate::renderer::typeset) fn suppress_endnotes(&mut self) {
        self.data.endnotes.clear();
    }
    pub(in crate::renderer::typeset) fn defer_behind_wrap_absorption(
        &mut self,
        para: crate::renderer::pagination::WrapAroundPara,
    ) {
        self.data.behind_pending_absorbs.push(para);
    }
    /// [hwpx-cowork] 나눈 각주의 뒤 조각을 다음 쪽으로 넘긴다.
    pub(in crate::renderer::typeset) fn defer_footnote_to_next_page(
        &mut self,
        note: crate::renderer::pagination::FootnoteRef,
        height: f64,
    ) {
        self.data.deferred_next_page_footnotes.push((note, height));
    }
    pub(in crate::renderer::typeset) fn defer_square_picture(
        &mut self,
        picture: DeferredSquarePictureControl,
    ) {
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.queue.square_picture
        self.trace_fallback(picture.para_index, "object.queue.square_picture");
        self.data.deferred_next_page_square_pictures.push(picture);
    }
    /// 저장 프레임의 다음 쪽 소유를 현재 호스트 흐름과 분리해 보관한다.
    pub(in crate::renderer::typeset) fn defer_stored_frame(
        &mut self,
        picture: crate::renderer::typeset::DeferredStoredFrameControl,
    ) {
        let data = &mut *self.data;
        if let Some(index) = picture.following_body_para_index {
            data.deferred_source_frame_body_pages
                .insert(index, data.pages.len() + 2);
        }
        if matches!(
            picture.kind,
            super::super::DeferredStoredFrameKind::AbsoluteShape
        ) {
            // 원래 호스트에 도달하기 전 쪽 시작에서 이미 소유한 개체다.
            data.page_tail_spilled_floats
                .insert((picture.para_index, picture.control_index));
        }
        data.deferred_next_page_stored_frames.push(picture);
    }
    /// [hwpx-cowork] 2026-11-27 G2: 다음 쪽(단) 대기열(다음 쪽 대기열)에 표 이어 놓기를 넣는다.
    pub(in crate::renderer::typeset) fn enqueue_table_continuation(
        &mut self,
        entry: crate::renderer::typeset::QueuedTableContinuation,
    ) {
        self.data.queued_table_continuations.push(entry);
    }
    /// [hwpx-cowork] 2026-12-08: 이 쪽(대기열에 넣은 쪽이 아닌 쪽)의 마지막 단에서 꺼낼 공통 대기열(`CommonQueue`) 조각이 있는가.
    pub(in crate::renderer::typeset) fn has_common_queue_due_on_this_page(&self) -> bool {
        let page = self.data.pages.len();
        self.data.queued_table_continuations.iter().any(|entry| {
            entry.waits_for_next_page_last_column() && entry.origin_column.0 != page
        })
    }
    /// [hwpx-cowork] 2026-12-22 ups093: `para_index` 문단의 자리차지 표가 통째로 다음 쪽 맨 위로 밀려 기다리는가.
    pub(in crate::renderer::typeset) fn table_of_para_awaits_next_page(&self, para_index: usize) -> bool {
        self.has_deferred_table_controls()
            || self
                .data
                .deferred_next_page_stored_frames
                .iter()
                .any(|frame| frame.para_index == para_index)
            || self.data.queued_table_continuations.iter().any(|entry| entry.para_index == para_index)
    }
    /// [hwpx-cowork] 2026-11-27 G2: 대기 중인 표 이어 놓기가 남아 있는가.
    pub(in crate::renderer::typeset) fn has_queued_table_continuations(&self) -> bool {
        !self.data.queued_table_continuations.is_empty()
    }
    /// [hwpx-cowork] 2026-11-27 G2: 현재 단/쪽에서 꺼낼 준비가 된(넣은 단/쪽을 떠난) 표 이어 놓기를 FIFO 로 꺼낸다.
    pub(in crate::renderer::typeset) fn take_ready_table_continuations(
        &mut self,
    ) -> Vec<crate::renderer::typeset::QueuedTableContinuation> {
        if self.data.queued_table_continuations.is_empty() {
            return Vec::new();
        }
        let current = (self.data.pages.len(), self.data.current_column);
        let col_count = self.data.col_count;
        // [hwpx-cowork] 2026-12-08: 공통 대기열(`CommonQueue`)은 쪽이 바뀐 뒤 그 쪽의 마지막 단에서만 꺼낸다(한/글 2022 fl_col k1~k3).
        let is_ready = |entry: &crate::renderer::typeset::QueuedTableContinuation| {
            if entry.waits_for_next_page_last_column() {
                entry.origin_column.0 != current.0 && usize::from(current.1) + 1 >= usize::from(col_count)
            } else {
                entry.origin_column != current
            }
        };
        if !self.data.queued_table_continuations.iter().any(|entry| is_ready(entry)) {
            return Vec::new();
        }
        let mut ready = Vec::new();
        let mut remaining = Vec::new();
        for entry in std::mem::take(&mut self.data.queued_table_continuations) {
            if is_ready(&entry) {
                ready.push(entry);
            } else {
                remaining.push(entry);
            }
        }
        self.data.queued_table_continuations = remaining;
        ready
    }
    // [hwpx-cowork] A computed overflow belongs to the next flow column, whereas
    // a stored successor-page witness may require a physical page. Hancom's
    // two-column straddle cases place the object above the second-column body.
    pub(in crate::renderer::typeset) fn defer_computed_frame(
        &mut self,
        frame: crate::renderer::typeset::DeferredStoredFrameControl,
    ) {
        if self.data.current_column + 1 < self.data.col_count {
            // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.queue.computed_column
            self.trace_fallback(frame.para_index, "object.queue.computed_column");
            self.data.deferred_next_column_stored_frames.push(frame);
        } else {
            self.defer_stored_frame(frame);
        }
    }
    /// 첫 쪽의 인증된 시작 밴드를 측정 커서에 설정한다.
    pub(in crate::renderer::typeset) fn initialize_stored_column_band(&mut self, band: f64) {
        self.data.stored_initial_column_band = band;
        self.data.current_height = band;
        self.data.current_start_height = band;
    }

    /// OLE를 넘겨도 현재 단의 뒤 본문은 남은 예산을 계속 소비한다.
    /// 다음 단의 확정 원점은 첫 쪽 공통 밴드를 소비한다.
    pub(in crate::renderer::typeset) fn defer_table_host_ole_to_next_column(
        &mut self,
        para_idx: usize,
        ctrl_idx: usize,
        ctrl: &crate::model::control::Control,
        dpi: f64,
    ) -> bool {
        if self.data.current_column + 1 >= self.data.col_count {
            return false;
        }
        let crate::model::control::Control::Shape(shape) = ctrl else {
            return false;
        };
        let anchor_y = self
            .data
            .deferred_next_column_stored_frames
            .iter()
            .map(|frame| frame.placement.occupied_bottom)
            .fold(
                self.data
                    .pending_body_wide_top_reserve
                    .max(self.data.stored_initial_column_band),
                f64::max,
            );
        let Some(placement) =
            crate::renderer::float_placement::column_ole_placement(shape, anchor_y, dpi)
        else {
            return false;
        };
        let required_height = placement.occupied_bottom - placement.anchor_y;
        if self.data.current_height < 1.0
            || self.data.current_height + required_height <= self.available_height() + 0.5
            || placement.occupied_bottom > self.available_height()
        {
            return false;
        }
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.queue.table_host_ole
        self.trace_fallback(para_idx, "object.queue.table_host_ole");
        self.data.deferred_next_column_stored_frames.push(
            crate::renderer::typeset::DeferredStoredFrameControl {
                kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
                para_index: para_idx,
                control_index: ctrl_idx,
                placement,
                following_body_para_index: None,
            },
        );
        true
    }
    pub(in crate::renderer::typeset) fn activate_next_column_stored_frames(&mut self) {
        match self.activate_next_column_stored_frames_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn activate_next_column_stored_frames_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        if self.data.deferred_next_column_stored_frames.is_empty() {
            return Ok(());
        }
        for deferred in std::mem::take(&mut self.data.deferred_next_column_stored_frames) {
            // [hwpx-cowork] Consume the same flow reservation as the page path;
            // a picture's occupied ink bottom can differ from its body origin.
            let next_flow_y = match deferred.placement.flow {
                crate::renderer::float_placement::ParagraphFloatFlow::StoredPicture {
                    next_flow_y,
                }
                | crate::renderer::float_placement::ParagraphFloatFlow::StoredPictureGroup {
                    next_flow_y,
                }
                | crate::renderer::float_placement::ParagraphFloatFlow::InlineHostPicture {
                    next_flow_y,
                } => next_flow_y,
                _ => deferred.placement.occupied_bottom,
            };
            self.data.current_height = self.data.current_height.max(next_flow_y);
            storage.insert_map(
                &mut self.data.paragraph_float_placements,
                (deferred.para_index, deferred.control_index),
                deferred.placement,
            )?;
            storage.push(&mut self.data.page_start_stored_frames, deferred)?;
        }
        self.data.current_start_height = self.data.current_height;
        Ok(())
    }

    /// 뒤 본문이 없거나 명시적 쪽 나눔이 있어도 이월 개체의 원래 쪽 소유를 닫는다.
    pub(in crate::renderer::typeset) fn finish_next_column_stored_frames(&mut self) {
        match self.finish_next_column_stored_frames_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn finish_next_column_stored_frames_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        if !self.data.deferred_next_column_stored_frames.is_empty() {
            self.advance_column_or_new_page_with_storage(storage)?;
            // [hwpx-cowork] 2026-11-28 K5p 권고 2): 단 마감 `close_column`.
            self.close_column_with_storage(storage)?;
        }
        Ok(())
    }
    pub(in crate::renderer::typeset) fn apply_deferred_source_frame_body_page(
        &mut self,
        index: usize,
    ) {
        match self
            .apply_deferred_source_frame_body_page_with_storage(index, &crate::storage::Unbounded)
        {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn apply_deferred_source_frame_body_page_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        index: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        if let Some(page) = self.data.deferred_source_frame_body_pages.remove(&index) {
            while self.data.pages.len() < page {
                self.advance_column_or_new_page_with_storage(storage)?;
            }
        }
        Ok(())
    }
    pub(in crate::renderer::typeset) fn mark_pre_emitted_host(&mut self, index: usize) {
        self.data.pre_emitted_host_paras.insert(index);
    }
    pub(in crate::renderer::typeset) fn record_pre_emitted_host_height(
        &mut self,
        index: usize,
        height: f64,
        content_height: f64,
    ) {
        self.data.pre_emitted_host_heights.insert(index, height);
        self.data
            .pre_emitted_host_content_heights
            .insert(index, content_height);
    }
    pub(in crate::renderer::typeset) fn mark_prefilled_paragraph(&mut self, index: usize) {
        self.data.prefilled_paras.insert(index);
    }
    pub(in crate::renderer::typeset) fn record_prefilled_line_prefix(
        &mut self,
        index: usize,
        end_line: usize,
    ) {
        self.data.prefilled_line_prefixes.insert(index, end_line);
    }
    pub(in crate::renderer::typeset) fn take_prefilled_line_prefix(
        &mut self,
        index: usize,
    ) -> usize {
        self.data
            .prefilled_line_prefixes
            .remove(&index)
            .unwrap_or(0)
    }
    pub(in crate::renderer::typeset) fn add_visible_float_exclusion(
        &mut self,
        exclusion: VisibleFloatExclusion,
    ) {
        self.data.visible_float_exclusions.push(exclusion);
    }
    pub(in crate::renderer::typeset) fn require_strict_following_text_fit(&mut self) {
        self.data.strict_plain_text_fit_after_empty_host_float_once = true;
    }
    pub(in crate::renderer::typeset) fn mark_vpos_ladder_dirty(&mut self) {
        self.data.vpos_ladder_dirty = true;
    }
    pub(in crate::renderer::typeset) fn record_compacted_stored_rows(&mut self, delta: f64) {
        self.data.vpos_compacted_stored_delta += delta.max(0.0);
    }
    pub(in crate::renderer::typeset) fn request_vpos_reset_after_queued_footnote(&mut self) {
        self.data.reset_vpos_after_queued_table_footnote_page = true;
    }
    /// 이어지는 쪽에서 저장 reset 으로 끝낸 문단 조각을 기록한다(그 안 표시의 각주 소유).
    pub(in crate::renderer::typeset) fn record_stored_reset_note_fragment(
        &mut self,
        para_idx: usize,
        start_line: usize,
    ) {
        match self.record_stored_reset_note_fragment_with_storage(
            para_idx,
            start_line,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }
    pub(in crate::renderer::typeset) fn record_stored_reset_note_fragment_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        para_idx: usize,
        start_line: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        storage.push(
            &mut self.data.stored_reset_note_fragments,
            (para_idx, start_line),
        )
    }
    pub(in crate::renderer::typeset) fn finish_behind_float_absorption(&mut self) {
        self.data.behind_float_table_para = None;
    }
    pub(in crate::renderer::typeset) fn mark_compact_endnote_rewind(&mut self) {
        self.data.column_had_compact_endnote_rewind = true;
    }
    pub(in crate::renderer::typeset) fn mark_endnote_flow(&mut self) {
        self.data.current_endnote_flow = true;
    }
    pub(in crate::renderer::typeset) fn allow_tail_safety_margin_once(&mut self) {
        self.data.skip_safety_margin_once = true;
    }
    /// [hwpx-cowork] 2026-11-30 K9e: 옛 문단 흐름 fit 의 1회 몫(안전 여유 끔·저장 꼬리 하단)을 버린다 — 줄 짓기 계획이 문단을 받았을 때.
    pub(in crate::renderer::typeset) fn discard_paragraph_fit_once(&mut self) {
        self.data.skip_safety_margin_once = false;
        self.data.tail_saved_bounds_once = None;
    }
    pub(in crate::renderer::typeset) fn mark_page_absolute_top_table(&mut self) {
        self.data.page_has_page_abs_top_table = true;
    }
    pub(in crate::renderer::typeset) fn finish_deferred_host_line(&mut self) {
        self.data.defer_host_line_item_para = None;
    }
}

impl TypesetState {
    pub(in crate::renderer::typeset) fn reserve_saved_tail_bounds(
        &mut self,
        value: Option<(f64, f64)>,
    ) {
        self.data.tail_saved_bounds_once = value;
    }
    pub(in crate::renderer::typeset) fn acknowledge_queued_footnote_reset(&mut self, value: bool) {
        self.data.reset_vpos_after_queued_table_footnote_page = value;
    }
    pub(in crate::renderer::typeset) fn record_previous_layout_paragraph(
        &mut self,
        value: Option<usize>,
    ) {
        self.data.vpos_prev_layout_para = value;
    }
    pub(in crate::renderer::typeset) fn record_previous_partial_table(&mut self, value: bool) {
        self.data.vpos_prev_partial_table = value;
    }
    pub(in crate::renderer::typeset) fn record_vpos_snapped_flow_start(
        &mut self,
        para_idx: usize,
        y: f64,
    ) {
        self.data.vpos_snapped_flow_start = Some((para_idx, y));
    }
    /// [hwpx-cowork] 2026-11-30 K9e 갈래 1: 들머리 스냅 앞의 진행 y(`vpos_snap_pre_flow`).
    pub(in crate::renderer::typeset) fn record_vpos_snap_pre_flow(&mut self, para_idx: usize, y: f64) {
        self.data.vpos_snap_pre_flow = Some((para_idx, y));
    }
    pub(in crate::renderer::typeset) fn record_vpos_lazy_origin(&mut self, value: Option<i32>) {
        self.data.vpos_lazy_base = value;
    }
    pub(in crate::renderer::typeset) fn record_rejected_stored_forward_origin(
        &mut self,
        value: Option<(usize, i32)>,
    ) {
        self.data.rejected_stored_forward_origin = value;
    }
    pub(in crate::renderer::typeset) fn record_stored_column_origin(
        &mut self,
        value: Option<(i32, f64)>,
    ) {
        self.data.vpos_stored_column_origin = value;
    }
    /// 수용한 줄의 구성 결과를 같은 단의 실제 배치에 전달한다.
    pub(in crate::renderer::typeset) fn record_computed_paragraph(
        &mut self,
        index: usize,
        composed: &crate::renderer::composer::ComposedParagraph,
    ) {
        self.data
            .computed_paragraphs
            .insert(index, composed.clone());
    }

    // [hwpx-cowork]. 격자 문단의 수용된 줄 구성을 전체·부분 배치가 공유한다.
    pub(in crate::renderer::typeset) fn record_grid_paragraph_with_storage<S: crate::storage::Storage>(
        &mut self, index: usize, paragraph: &crate::renderer::composer::ComposedParagraph, storage: &S,
    ) -> Result<(), S::Error> {
        storage.insert_map(&mut self.data.computed_paragraphs, index, crate::storage::try_clone(paragraph, storage)?)?;
        Ok(())
    }

    pub(in crate::renderer::typeset) fn discard_pending_paragraph_origins(&mut self) {
        self.data.pending_paragraph_origins.clear();
    }
    /// 같은 단에서 실제로 이웃한 전체 문단만 하나의 미확정 소비로 이어 받는다.
    pub(in crate::renderer::typeset) fn queue_paragraph_origin(
        &mut self,
        paragraph_index: usize,
        spacing_before: f64,
        advance: f64,
        tolerance: f64,
    ) {
        let data = &mut *self.data;
        let continues = data.pending_paragraph_origins.last().is_some_and(|last| {
            last.paragraph_index.checked_add(1) == Some(paragraph_index)
                && (last.flow_end - data.current_height).abs() <= tolerance
                && data.current_items.len().checked_sub(2).is_some_and(|index| {
                    matches!(data.current_items.get(index), Some(PageItem::FullParagraph { para_index })
                        if *para_index == last.paragraph_index)
                })
        });
        if !continues {
            data.pending_paragraph_origins.clear();
        }
        data.pending_paragraph_origins
            .push(super::data::PendingParagraphOrigin {
                paragraph_index,
                spacing_before,
                flow_start: data.current_height,
                flow_end: data.current_height + advance,
            });
    }

    /// 후속 원본 줄이 연속 소비를 입증한 뒤에만 배치 결과로 공개한다.
    pub(in crate::renderer::typeset) fn confirm_pending_paragraph_origins(&mut self, base: i32) {
        for pending in std::mem::take(&mut self.data.pending_paragraph_origins) {
            self.record_paragraph_origin(crate::renderer::pagination::ParagraphOrigin {
                paragraph_index: pending.paragraph_index,
                spacing_before: pending.spacing_before,
                source_vpos_base: base,
                flow_start: pending.flow_start,
                flow_end: pending.flow_end,
            });
        }
    }

    /// fit 뒤 확정한 문단 소비와 원본 단 축을 함께 기록한다.
    pub(in crate::renderer::typeset) fn record_paragraph_origin(
        &mut self,
        origin: crate::renderer::pagination::ParagraphOrigin,
    ) {
        match self.record_paragraph_origin_with_storage(origin, &crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn record_paragraph_origin_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        origin: crate::renderer::pagination::ParagraphOrigin,
        storage: &S,
    ) -> Result<(), S::Error> {
        storage.insert_map(
            &mut self.data.paragraph_origins,
            origin.paragraph_index,
            origin,
        )?;
        self.data.vpos_page_base = Some(origin.source_vpos_base);
        self.data.vpos_lazy_base = None;
        self.data.vpos_col_anchor = 0.0;
        self.data.vpos_page_base_stored = true;
        self.data.vpos_ladder_dirty = false;

        Ok(())
    }
    pub(in crate::renderer::typeset) fn record_vpos_page_origin(&mut self, value: Option<i32>) {
        self.data.vpos_page_base = value;
    }
    pub(in crate::renderer::typeset) fn record_vpos_origin_provenance(&mut self, value: bool) {
        self.data.vpos_page_base_stored = value;
    }
    pub(in crate::renderer::typeset) fn record_vpos_ladder_validity(&mut self, value: bool) {
        self.data.vpos_ladder_dirty = value;
    }
    /// [hwpx-cowork] 2026-12-22 ups093: 본문이 끝났다(`body_exhausted`).
    pub(in crate::renderer::typeset) fn mark_body_exhausted(&mut self) {
        self.data.body_exhausted = true;
    }
    /// [hwpx-cowork] 2026-12-22 ups093: 통째 넘어간 문단의 새 시작(`moved_para_start`).
    pub(in crate::renderer::typeset) fn record_moved_para_start(&mut self, para_index: usize) {
        let start = (para_index, self.data.pages.len(), self.data.current_column, self.data.current_height);
        self.data.moved_para_start = Some(start);
        // 저장 줄 맞춤이 적은 문단 시작은 넘어가기 전 쪽의 값이다 — 새 쪽에서 쓰면 그림 끝 자리가 앞 쪽 높이만큼 낮아진다(issue8795 문단 972).
        if self.data.vpos_snapped_flow_start.is_some_and(|(owner, _)| owner == para_index) {
            self.data.vpos_snapped_flow_start = None;
        }
    }
    pub(in crate::renderer::typeset) fn record_vpos_column_anchor(&mut self, value: f64) {
        self.data.vpos_col_anchor = value;
    }
    pub(in crate::renderer::typeset) fn arm_behind_float_absorption(
        &mut self,
        value: Option<usize>,
    ) {
        self.data.behind_float_table_para = value;
    }
    pub(in crate::renderer::typeset) fn reserve_body_wide_top(&mut self, value: f64) {
        self.data.pending_body_wide_top_reserve = value;
    }
    pub(in crate::renderer::typeset) fn defer_host_line(&mut self, value: Option<usize>) {
        self.data.defer_host_line_item_para = value;
    }
    pub(in crate::renderer::typeset) fn record_inline_flow_bottom(&mut self, value: f64) {
        self.data.inline_box_flow_bottom = value;
    }
    pub(in crate::renderer::typeset) fn record_column_flow_origin(&mut self, value: f64) {
        self.data.current_start_height = value;
    }
    pub(in crate::renderer::typeset) fn record_endnote_between_margin(&mut self, value: i32) {
        self.data.endnote_between_notes_hu = value;
    }
    pub(in crate::renderer::typeset) fn record_endnote_separator_above(&mut self, value: i32) {
        self.data.endnote_separator_above_hu = value;
    }
    pub(in crate::renderer::typeset) fn record_endnote_separator_below(&mut self, value: i32) {
        self.data.endnote_separator_below_hu = value;
    }
    pub(in crate::renderer::typeset) fn finish_stored_wrap_matching(&mut self) {
        self.data.wrap_around_cs = -1;
        self.data.wrap_around_sw = -1;
        self.data.wrap_around_any_seg = false;
        self.data.wrap_around_derived_band = false;
        self.data.wrap_around_stored_flow = false;
    }
    /// 표 배치가 host 줄만 전진시켰다. 이 host 가 여는 밴드 옆의 문단은 흡수하지 않는다.
    pub(in crate::renderer::typeset) fn record_stored_flow_wrap_host(&mut self, para_index: usize) {
        self.data.stored_flow_wrap_host = Some(para_index);
    }
    pub(in crate::renderer::typeset) fn arm_control_wrap(
        &mut self,
        cs: i32,
        sw: i32,
        para_index: usize,
        any_segment: bool,
    ) {
        self.data.wrap_around_cs = cs;
        self.data.wrap_around_sw = sw;
        self.data.wrap_around_table_para = para_index;
        self.data.wrap_around_any_seg = any_segment;
        self.data.wrap_around_derived_band = false;
        self.data.wrap_around_stored_flow = self.data.stored_flow_wrap_host == Some(para_index);
    }
    pub(in crate::renderer::typeset) fn protect_current_ladder_floor(&mut self) {
        self.data.ladder_band_floor = self.data.ladder_band_floor.max(self.data.current_height);
    }
    /// Keep the source host origin separate from the object's physical box.
    /// Following stored paragraph offsets use this origin; closing flow uses
    /// the occupied bottom supplied by the accepted object placement.
    pub(in crate::renderer::typeset) fn register_square_band(
        &mut self,
        source_origin: f64,
        bottom: f64,
    ) {
        self.data.square_band_bottom = self.data.square_band_bottom.max(bottom);
        if self.data.square_band_top != Some(source_origin) {
            self.data.square_band_source_pen = None;
        }
        self.data.square_band_top = Some(source_origin);
    }
    pub(in crate::renderer::typeset) fn record_ladder_band_table(&mut self, key: (usize, usize)) {
        self.data.current_ladder_band_tables.push(key);
    }
    pub(in crate::renderer::typeset) fn record_inline_placement(
        &mut self,
        key: (usize, usize),
        placement: crate::renderer::float_placement::InlineBoxPlacement,
    ) {
        self.data.inline_placements.insert(key, placement);
    }
    /// [#7330] 자리차지 표가 민 host 첫 글줄의 앞 간격을 흐름에 한 번 소비하고 기록한다.
    /// 배치는 이 기록을 확정 앞 간격으로 받아 같은 값을 소비한다.
    pub(in crate::renderer::typeset) fn consume_float_pushed_line_spacing(
        &mut self,
        para_idx: usize,
        spacing: f64,
    ) {
        self.data.current_height += spacing;
        self.data
            .float_pushed_line_spacings
            .entry(para_idx)
            .and_modify(|line| line.spacing_before = spacing)
            .or_insert_with(|| {
                crate::renderer::float_placement::FloatPushedFirstLine::spacing(spacing)
            });
    }
    /// [#7677] 흐름이 이미 전진한 몫(마지막 표 조각 뒤 바깥 아래 여백)을 host 첫 글줄의 확정
    /// 앞 간격으로 **기록만** 한다 — 배치는 조각 하단에서 그만큼 내려 같은 자리에 줄을 둔다.
    pub(in crate::renderer::typeset) fn record_float_pushed_line_spacing(
        &mut self,
        para_idx: usize,
        spacing: f64,
    ) {
        self.data
            .float_pushed_line_spacings
            .entry(para_idx)
            .and_modify(|line| line.spacing_before = spacing)
            .or_insert_with(|| {
                crate::renderer::float_placement::FloatPushedFirstLine::spacing(spacing)
            });
    }
    pub(in crate::renderer::typeset) fn record_paragraph_float_placement(
        &mut self,
        key: (usize, usize),
        placement: crate::renderer::float_placement::ParagraphFloatPlacement,
    ) {
        match self.record_paragraph_float_placement_with_storage(
            key,
            placement,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn record_paragraph_float_placement_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        key: (usize, usize),
        placement: crate::renderer::float_placement::ParagraphFloatPlacement,
        storage: &S,
    ) -> Result<(), S::Error> {
        storage.insert_map(&mut self.data.paragraph_float_placements, key, placement)?;

        Ok(())
    }
    /// fit이 수용한 저장 문단 끝을 paint에 그대로 전달한다.
    pub(in crate::renderer::typeset) fn record_stored_paragraph_flow_end(
        &mut self,
        para_idx: usize,
        end: f64,
    ) {
        match self.record_stored_paragraph_flow_end_with_storage(
            para_idx,
            end,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn record_stored_paragraph_flow_end_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        para_idx: usize,
        end: f64,
        storage: &S,
    ) -> Result<(), S::Error> {
        storage.insert_map(&mut self.data.stored_paragraph_flow_ends, para_idx, end)?;

        Ok(())
    }

    pub(in crate::renderer::typeset) fn record_stored_column_top_spacing(
        &mut self,
        para_idx: usize,
        frame: crate::renderer::float_placement::StoredColumnTopSpacing,
    ) {
        match self.record_stored_column_top_spacing_with_storage(
            para_idx,
            frame,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn record_stored_column_top_spacing_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        para_idx: usize,
        frame: crate::renderer::float_placement::StoredColumnTopSpacing,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.data.vpos_page_base = Some(frame.source_origin_hu);
        self.data.vpos_lazy_base = None;
        self.data.vpos_col_anchor = self.data.current_height;
        self.data.vpos_stored_column_origin =
            Some((frame.source_origin_hu, self.data.current_height));
        storage.insert_map(&mut self.data.stored_column_top_spacings, para_idx, frame)?;

        Ok(())
    }
    /// [hwpx-cowork] 각주 표시 문단의 글 하단(뒤 줄간격·아래 간격 제외)을 보존한다.
    pub(in crate::renderer::typeset) fn record_footnote_host_content_bottom(
        &mut self,
        para_idx: usize,
        content_height: f64,
    ) {
        self.data.footnote_host_content_bottom =
            Some((para_idx, self.data.current_height + content_height));
    }
    /// 뒤 줄간격과 문단 아래 여백을 제외한 확정 본문 하단을 보존한다.
    pub(in crate::renderer::typeset) fn record_paragraph_content_bottom(
        &mut self,
        key: (usize, usize),
        content_height: f64,
        flow_advance: f64,
        last_line_spacing: Option<f64>,
    ) {
        match self.record_paragraph_content_bottom_with_storage(
            key,
            content_height,
            flow_advance,
            last_line_spacing,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn record_paragraph_content_bottom_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        key: (usize, usize),
        content_height: f64,
        flow_advance: f64,
        last_line_spacing: Option<f64>,
        storage: &S,
    ) -> Result<(), S::Error> {
        let data = &mut *self.data;
        storage.insert_map(
            &mut data.paragraph_fragment_content_bottoms,
            key,
            super::paragraph_fragment::ParagraphFragmentBounds {
                content_bottom: data.current_height + content_height,
                flow_end: data.current_height + flow_advance,
                last_line_spacing,
                stored_frame: None,
            },
        )?;

        Ok(())
    }
    pub(in crate::renderer::typeset) fn append_endnote_paragraph(
        &mut self,
        paragraph: crate::model::paragraph::Paragraph,
    ) {
        self.data.endnote_paragraphs.push(paragraph);
    }
    pub(in crate::renderer::typeset) fn begin_endnote_paragraphs(&mut self, base: usize) {
        self.data.endnote_para_base = Some(base);
    }
    pub(in crate::renderer::typeset) fn record_reissued_endnote_rows(
        &mut self,
        local_index: usize,
        tail_leading_consumed_hu: i32,
    ) {
        self.data
            .reissued_endnote_rows
            .insert(local_index, tail_leading_consumed_hu);
    }
    pub(in crate::renderer::typeset) fn append_endnote_measured_table(
        &mut self,
        table: crate::renderer::height_measurer::MeasuredTable,
    ) {
        self.data.endnote_measured_tables.push(table);
    }
    pub(in crate::renderer::typeset) fn append_endnote_source(
        &mut self,
        mut source: crate::renderer::pagination::EndnoteParaSource,
    ) {
        source.tail_leading_consumed_hu = self
            .data
            .reissued_endnote_rows
            .get(&self.data.endnote_para_sources.len())
            .copied()
            .unwrap_or(0);
        self.data.endnote_para_sources.push(source);
    }
    pub(in crate::renderer::typeset) fn mark_fragment_footnotes_queued(
        &mut self,
        key: (usize, usize),
    ) {
        self.data.fragment_queued_table_footnotes.insert(key);
    }
}

impl TypesetState {
    pub(in crate::renderer::typeset) fn initialize_source(
        &mut self,
        hide_empty_line: bool,
        profile: crate::model::provenance::LayoutCompatibilityProfile,
        has_stored_line_segs: bool,
        skip_spacing_before_prededuct: bool,
    ) {
        self.data.hide_empty_line = hide_empty_line;
        self.data.profile = profile;
        self.data.has_stored_line_segs = has_stored_line_segs;
        self.data.skip_spacing_before_prededuct = skip_spacing_before_prededuct;
    }
    pub(in crate::renderer::typeset) fn classify_omitted_spacing(&mut self, omitted: bool) {
        self.data.omit_fresh_recalc_doc = omitted;
    }
    pub(in crate::renderer::typeset) fn mark_stored_spacing_omitted(&mut self) {
        self.data.stored_ladder_spacing_omitted = true;
    }
    pub(in crate::renderer::typeset) fn initialize_zone_spacing(
        &mut self,
        spacing: f64,
        plain_text: bool,
    ) {
        self.data.current_zone_design_spacing_px = spacing;
        self.data.current_zone_plain_text = plain_text;
    }
    pub(in crate::renderer::typeset) fn observe_following_paragraph(
        &mut self,
        vpos: Option<i32>,
        empty_float: bool,
        plain_text: bool,
        lane_probe: Option<crate::renderer::float_placement::StoredLineLaneProbe>,
    ) {
        self.data.next_para_first_stored_vpos = vpos;
        self.data.next_para_lane_probe = lane_probe;
        self.data.next_para_is_empty_float_table_anchor = empty_float;
        self.data.next_para_is_plain_text = plain_text;
    }
    pub(in crate::renderer::typeset) fn enter_column_definition(&mut self, count: u16) {
        self.data.col_count = count;
    }
    pub(in crate::renderer::typeset) fn install_zone_layout(
        &mut self,
        mut layout: crate::renderer::page_layout::PageLayoutInfo,
        column_type: crate::model::page::ColumnType,
    ) {
        // [hwpx-cowork] 2026-11-25 R4B2: 단 정의로 새로 만든 배치도 같은 쪽의 머리말·꼬리말 늘림을 잇는다.
        layout.inherit_header_footer_extension(&self.data.layout);
        self.data.current_zone_layout = Some(layout.clone());
        self.data.layout = layout;
        self.data.current_zone_column_type = column_type;
    }
    /// 명시적으로 만든 새 쪽의 첫 영역과 편집용 쪽 정보에 같은 단 배치를 발행한다.
    /// 쪽 중간 영역 전환은 install_zone_layout을 사용해 기존 쪽 정보를 보존한다.
    pub(in crate::renderer::typeset) fn install_page_start_layout(
        &mut self,
        mut layout: crate::renderer::page_layout::PageLayoutInfo,
        column_type: crate::model::page::ColumnType,
    ) {
        layout.inherit_header_footer_extension(&self.data.layout);
        if let Some(page) = self.data.pages.last_mut() {
            page.layout = layout.clone();
        }
        self.install_zone_layout(layout, column_type);
    }
    /// [hwpx-cowork] 2026-11-25 R4B2: 구역 머리말·꼬리말 늘림(호환 applyExtendHeaderFooterEachSection)을 구역 첫 쪽 배치에 건다.
    /// 다음 쪽부터는 `push_new_page` 가 그 쪽 홀짝 값으로 옮긴다 — 한/글이 쪽마다 머리말·꼬리말 늘림을 다시 셈하는 것과 같다.
    pub(in crate::renderer::typeset) fn install_header_footer_extension(
        &mut self,
        extension: crate::renderer::page_layout::HeaderFooterExtension,
    ) {
        if extension.is_empty() {
            return;
        }
        self.data.layout.header_footer_extension = extension;
        let page_number = (self.data.pages.len() as u32).max(1);
        self.data.layout.apply_header_footer_extension(page_number);
    }
    pub(in crate::renderer::typeset) fn advance_zone_origin(&mut self, height: f64) {
        self.move_zone_origin(self.data.current_zone_y_offset + height);
    }
    pub(in crate::renderer::typeset) fn align_zone_origin(&mut self, height: f64) {
        self.move_zone_origin(height);
    }
    /// [hwpx-cowork] 2026-11-30 K9d: 영역 원점을 옮기면 쪽·종이 기준 띠(`page_anchored_bands` — 영역 상대 px)도 같은 쪽 자리에 남게 옮긴다.
    /// 쪽 배치 목록의 기록은 쪽 축이라(단의 줄마다 그 쪽 기록을 본다) 단 정의 전환으로 내려온 영역의 줄은 그 띠와 쪽에서 겹칠
    /// 때만 피한다 — 위 영역에서 넣은 띠(object-r-band-* 다시 조판 뒤 쪽 처음 띠 0..4000)를 새 영역 0..4000 으로 다시 읽어 2단 첫 줄을 또 밀던 것.
    fn move_zone_origin(&mut self, offset: f64) {
        let shift = offset - self.data.current_zone_y_offset;
        self.data.current_zone_y_offset = offset;
        if shift != 0.0 {
            for zone in &mut self.data.page_anchored_bands {
                zone.top -= shift;
                zone.bottom -= shift;
            }
        }
    }
    pub(in crate::renderer::typeset) fn restart_zone_columns(&mut self) {
        self.data.current_column = 0;
        self.data.current_height = 0.0;
        // 저장 첫 줄의 밴드는 첫 존이 소유한다. 뒤 존의 측정과 paint가
        // 이전 존의 시작 높이를 물려받지 않도록 소유 상태를 함께 닫는다.
        if self.data.stored_initial_column_band > 0.0 {
            self.data.stored_initial_column_band = 0.0;
            self.data.current_start_height = 0.0;
        }
        self.data.on_first_multicolumn_page = true;
    }
    pub(in crate::renderer::typeset) fn reserve_bottom_fixed_flow(
        &mut self,
        consumed: f64,
        exclusion: f64,
        band_bottom: f64,
    ) {
        self.data.bottom_fixed_consumed_flow += consumed;
        self.data.current_bottom_fixed_exclusion = exclusion;
        self.data.current_bottom_fixed_band_bottom =
            self.data.current_bottom_fixed_band_bottom.max(band_bottom);
    }
    /// 흐름이 하단 고정 표 띠 아래로 내려왔으면 그 아래 본문은 배타 영역이 아니다.
    pub(in crate::renderer::typeset) fn release_bottom_fixed_exclusion_below_band(&mut self) {
        if self.data.current_bottom_fixed_exclusion > 0.0
            && self.data.current_bottom_fixed_band_bottom > 0.0
            && self.data.current_height >= self.data.current_bottom_fixed_band_bottom - 0.5
        {
            self.data.released_bottom_fixed_exclusion = self.data.current_bottom_fixed_exclusion;
            self.data.current_bottom_fixed_exclusion = 0.0;
        }
    }
    pub(in crate::renderer::typeset) fn prepend_endnotes(
        &mut self,
        mut notes: Vec<crate::renderer::pagination::EndnoteRef>,
    ) {
        notes.append(&mut self.data.endnotes);
        self.data.endnotes = notes;
    }
    pub(in crate::renderer::typeset) fn record_current_footnote(
        &mut self,
        note: crate::renderer::pagination::FootnoteRef,
    ) {
        match self.record_current_footnote_with_storage(note, &crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn record_current_footnote_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        mut note: crate::renderer::pagination::FootnoteRef,
        storage: &S,
    ) -> Result<(), S::Error> {
        note.column_index = self.data.current_column;
        if let Some(page) = self.data.pages.last_mut() {
            storage.push(&mut page.footnotes, note)?;
        }
        Ok(())
    }
    pub(in crate::renderer::typeset) fn mark_deferred_hwpx_note_body(&mut self) {
        self.data.deferred_hwpx_note_body = true;
    }
    pub(in crate::renderer::typeset) fn shift_endnote_render_lines(
        &mut self,
        index: usize,
        delta: i32,
    ) {
        if let Some(render_para) = self.data.endnote_paragraphs.get_mut(index) {
            for ls in &mut render_para.line_segs {
                ls.vertical_pos += delta;
            }
        }
    }
    pub(in crate::renderer::typeset) fn retract_endnote_render_lines(
        &mut self,
        index: usize,
        delta: i32,
    ) {
        if let Some(render_para) = self.data.endnote_paragraphs.get_mut(index) {
            for ls in &mut render_para.line_segs {
                ls.vertical_pos -= delta;
            }
        }
    }
    pub(in crate::renderer::typeset) fn attach_pending_behind_absorptions(&mut self) {
        for wrap_para in std::mem::take(&mut self.data.behind_pending_absorbs) {
            let anchor = wrap_para.table_para_index;
            let is_first_fragment = |it: &PageItem| match it {
                PageItem::Table { para_index, .. } => *para_index == anchor,
                PageItem::PartialTable {
                    para_index,
                    is_continuation,
                    ..
                } => *para_index == anchor && !*is_continuation,
                _ => false,
            };
            let mut attached = false;
            'outer: for page in self.data.pages.iter_mut() {
                for col in page.column_contents.iter_mut() {
                    if col.items.iter().any(is_first_fragment) {
                        col.wrap_around_paras.push(wrap_para.clone());
                        attached = true;
                        break 'outer;
                    }
                }
            }
            if !attached {
                // anchor 미발견(예: 표가 배치 제외) — 마지막 단에 부착해 문단 누락 방지
                if let Some(col) = self
                    .data
                    .pages
                    .last_mut()
                    .and_then(|p| p.column_contents.last_mut())
                {
                    col.wrap_around_paras.push(wrap_para);
                }
            }
        }
    }
    /// [hwpx-cowork] 진행 상태를 확정하거나 소비하지 않고 완료된 쪽을 복사한다.
    /// 마지막 쪽의 현재 단에는 아직 반영하지 않은 항목이 남아 있을 수 있다.
    pub(in crate::renderer::typeset) fn snapshot_closed_pages(&self) -> PaginationResult {
        self.snapshot_closed_pages_from(0)
    }
    /// [hwpx-cowork] 2026-11-20 `first` 번째 쪽부터의 완료된 쪽만 복사한다(앞쪽은 호출자가 다른 데서 채운다 —
    /// 뒤쪽 미루기의 잠정 결과).
    pub(in crate::renderer::typeset) fn snapshot_closed_pages_from(&self, first: usize) -> PaginationResult {
        let closed = self.data.pages.len().saturating_sub(1);
        PaginationResult {
            pages: self.data.pages[first.min(closed)..closed].to_vec(),
            wrap_around_paras: Vec::new(),
            hidden_empty_paras: self.data.hidden_empty_paras.clone(),
            pre_emitted_host_paras: self.data.pre_emitted_host_paras.clone(),
            pre_emitted_host_heights: self.data.pre_emitted_host_heights.clone(),
            pre_emitted_host_content_heights: self.data.pre_emitted_host_content_heights.clone(),
            endnotes: self.data.endnotes.clone(),
            endnote_paragraphs: self.data.endnote_paragraphs.clone(),
            endnote_para_sources: self.data.endnote_para_sources.clone(),
            // [hwpx-cowork] Resumed paint uses the same measured endnote tables as final paint.
            endnote_measured_tables: self.data.endnote_measured_tables.clone(),
            endnote_between_notes_hu: self.data.endnote_between_notes_hu,
            endnote_separator_above_hu: self.data.endnote_separator_above_hu,
            endnote_separator_below_hu: self.data.endnote_separator_below_hu,
        }
    }
    pub(in crate::renderer::typeset) fn into_result(
        self,
    ) -> crate::renderer::pagination::PaginationResult {
        let data = self.data.value;
        PaginationResult {
            pages: data.pages,
            wrap_around_paras: Vec::new(),
            hidden_empty_paras: data.hidden_empty_paras,
            pre_emitted_host_paras: data.pre_emitted_host_paras,
            pre_emitted_host_heights: data.pre_emitted_host_heights,
            pre_emitted_host_content_heights: data.pre_emitted_host_content_heights,
            endnotes: data.endnotes,
            endnote_paragraphs: data.endnote_paragraphs,
            endnote_para_sources: data.endnote_para_sources,
            endnote_measured_tables: data.endnote_measured_tables,
            endnote_between_notes_hu: data.endnote_between_notes_hu,
            endnote_separator_above_hu: data.endnote_separator_above_hu,
            endnote_separator_below_hu: data.endnote_separator_below_hu,
        }
    }
}

impl TypesetState {
    #[inline]
    #[track_caller]
    pub(in crate::renderer::typeset) fn trace_fallback(&self, para_index: usize, site: &'static str) {
        crate::renderer::layout_trace_log::fallback(site, || {
            (self.section_index, self.pages.len(), para_index)
        });
    }

    pub(in crate::renderer::typeset) fn record_reclaimed_host_spacing(&mut self, height: f64) {
        self.data.hangul2024_reclaimed += height;
    }
    pub(in crate::renderer::typeset) fn invalidate_vpos_after_clearance(&mut self, clearance: f64) {
        self.data.vpos_ladder_dirty |= clearance > 0.0;
    }
    fn owns_endnote_tail(&self, paragraph_index: usize, line_count: usize) -> bool {
        self.data.current_items.iter().any(|item| match item {
            PageItem::FullParagraph { para_index } => *para_index == paragraph_index,
            PageItem::PartialParagraph {
                para_index,
                end_line,
                ..
            } => *para_index == paragraph_index && *end_line == line_count,
            _ => false,
        })
    }
    /// 미주 사이 0 경계는 앞 미주의 내용 높이를 보존하고 마지막 줄 간격만 회수한다.
    /// 앞 단의 tail이나 아직 마지막 줄을 소비하지 않은 조각은 변경하지 않는다.
    pub(in crate::renderer::typeset) fn reclaim_endnote_tail_spacing(
        &mut self,
        index: usize,
        paragraph_index: usize,
        dpi: f64,
    ) -> i32 {
        let Some(paragraph) = self.data.endnote_paragraphs.get(index) else {
            return 0;
        };
        let Some(line) = paragraph.line_segs.last() else {
            return 0;
        };
        let spacing = line.line_spacing.max(0);
        if spacing == 0 || !self.owns_endnote_tail(paragraph_index, paragraph.line_segs.len()) {
            return 0;
        }
        if let Some(line) = self.data.endnote_paragraphs[index].line_segs.last_mut() {
            line.line_spacing = 0;
        }
        self.data.current_height -= crate::renderer::hwpunit_to_px(spacing, dpi);
        spacing
    }
    pub(in crate::renderer::typeset) fn apply_endnote_tail_spacing(
        &mut self,
        index: usize,
        paragraph_index: usize,
        spacing: i32,
        dpi: f64,
    ) -> f64 {
        // 내용 높이에 옮겨 담은 leading을 새 미주 간격으로 다시 예약하지 않는다.
        // source vpos의 전체 전진은 보존하며 실제 남은 빈 밴드만 발행한다.
        let consumed = self
            .data
            .reissued_endnote_rows
            .get(&index)
            .copied()
            .unwrap_or(0);
        let spacing = spacing.saturating_sub(consumed).max(0);
        let Some(paragraph) = self.data.endnote_paragraphs.get_mut(index) else {
            return 0.0;
        };
        let line_count = paragraph.line_segs.len();
        let Some(line) = paragraph.line_segs.last_mut() else {
            return 0.0;
        };
        let added = spacing.saturating_sub(line.line_spacing).max(0);
        line.line_spacing = spacing;
        // 간격은 완성된 마지막 줄이 소유한다. 앞 단의 tail이나 현재 단의
        // 미완성 조각에 같은 공간을 다시 청구하지 않는다.
        let owns_tail = self.owns_endnote_tail(paragraph_index, line_count);
        if owns_tail {
            let reserved = crate::renderer::hwpunit_to_px(added, dpi);
            self.data.current_height += reserved;
            reserved
        } else {
            0.0
        }
    }

    pub(in crate::renderer::typeset) fn append_routed_item(
        &mut self,
        page_idx: usize,
        col_idx: usize,
        item: PageItem,
    ) {
        if let Some(col) = self
            .data
            .pages
            .get_mut(page_idx)
            .and_then(|p| p.column_contents.get_mut(col_idx))
        {
            col.items.push(item);
        } else {
            self.data.current_items.push(item);
        }
    }
    /// [hwpx-cowork] 2026-11-20: 문단을 닫으며 흐름을 개체 계획의 끝으로 옮긴다 — 되감을 수도 있어
    /// 쪽 나눔 결정 기록(`layout:trace --decisions`)에 남긴다(쪽 끝을 채운 표 뒤 문단이 그 표 위에
    /// 겹친 결함에서, 958.5 → 229.3 으로 되감은 자리가 기록에 없어 찾기 어려웠다).
    #[track_caller]
    pub(in crate::renderer::typeset) fn finish_paragraph_float_flow(
        &mut self,
        para_idx: usize,
        spacing_after: f64,
    ) {
        let flow_before = self.data.current_height;
        // [hwpx-cowork] 2026-11-30 표 조각 K9e (B): host 줄을 줄 짓기 틀 길이 지은 표 host 문단은 흐름 끝 = 그 줄 기록 끝 + 아래 간격(들머리
        // `place_object_host_text_with_storage` 가 정함)이라 개체 배치 기록으로 끝을 다시 셈하지 않는다(이중 금지 — k9eb-4 mwmovzmt
        // 3/254: 틀 길 끝 19330 을 표 배치 기록 끝 17730 이 덮어 다음 문단이 host 줄과 겹침, 저장 19351).
        // [hwpx-cowork] 2026-12-07: `TopBottomBand` 표 조각은 뒤 문단이 띠 위(`st.current_height`)로 흐르도록
        // 흐름 커서를 host 끝으로 되돌려 두었다(`emit.rs` `finalize_topbottom_band_fragment`) — 표 배치 기록의
        // `occupied_bottom` 으로 다시 덮어쓰지 않는다.
        if self.take_frame_host_line(para_idx)
            || self.data.queued_table_continuations.iter().any(|q| {
                q.para_index == para_idx
                    && q.mode == crate::renderer::typeset::QueuedTableContinuationMode::TopBottomBand
            })
        {
            return;
        }
        self.close_paragraph_float_flow(para_idx, spacing_after);
        if crate::renderer::layout_trace_log::enabled()
            && (self.data.current_height - flow_before).abs() > 0.05
        {
            crate::renderer::layout_trace_log::record(
                self.data.pages.len(),
                "floatFlowEnd",
                flow_before,
                self.data.current_height,
                String::new(),
                std::panic::Location::caller(),
            );
        }
    }
    fn close_paragraph_float_flow(&mut self, para_idx: usize, spacing_after: f64) {
        let data = &mut *self.data;
        for placement in crate::renderer::float_placement::paragraph_flow_placements(
            &data.paragraph_float_placements,
            para_idx,
        ) {
            if matches!(
                placement.flow,
                crate::renderer::float_placement::ParagraphFloatFlow::ComputedEmptyHost { .. }
            ) {
                data.current_height = placement.paragraph_end(data.current_height, spacing_after);
            }
            if matches!(
                placement.flow,
                crate::renderer::float_placement::ParagraphFloatFlow::NextLine
                    | crate::renderer::float_placement::ParagraphFloatFlow::CoanchoredTable
                    | crate::renderer::float_placement::ParagraphFloatFlow::SplitHost { .. }
                    | crate::renderer::float_placement::ParagraphFloatFlow::EmptyHost
            ) {
                data.current_height = placement.paragraph_end(data.current_height, spacing_after);
                data.ladder_band_floor = data.ladder_band_floor.max(data.current_height);
            }
        }
        // [hwpx-cowork] A terminal fragment may own a host line after its
        // object frame. Pagination and paint consume its recorded final flow;
        // EmptyHost's frame-only endpoint must not erase that line here.
        if let Some(&end) = data.stored_paragraph_flow_ends.get(&para_idx) {
            data.current_height = end;
        }
    }
}
