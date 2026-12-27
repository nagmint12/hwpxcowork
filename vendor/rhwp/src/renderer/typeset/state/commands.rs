//! 확정한 항목·흐름·소유권 표시의 적용. fit 조건을 다시 계산하지 않는다.
use super::TypesetState;
use crate::renderer::typeset::{
    EndnoteRef, HeaderFooterApply, HeaderFooterRef, PageItem,
    PaginationResult, Paragraph, VisibleFloatExclusion,
};

impl TypesetState {
    pub(in crate::renderer::typeset) fn set_hidden_line_reflow_active(&mut self, active: bool) {
        self.data.hidden_line_reflow_active = active;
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
        if para.controls.is_empty() && !super::super::para_has_visible_text(para) {
            // 글자가 없다고 줄 상자를 없애지 않는다. 기존 문단 fit가 그 줄을
            // 수용하면 실제 흐름 전진으로 다음 호출에서 witness가 폐기된다.
            self.data.pending_table_terminal_gap = Some(witness);
        }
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
        self.note_flow_top(&item);
        storage.push(&mut self.data.current_items, item)?;

        Ok(())
    }
    /// [hwpx-cowork] 2026-12-27 놓는 것의 흐름 자리를 적어 둔다 — 그리기가 같은 자리에서 그린다.
    pub(in crate::renderer::typeset) fn note_flow_top(&mut self, item: &PageItem) {
        if let Some(key) = item.flow_key() {
            let top = self.data.current_height;
            self.data.flow_tops.insert(key, top);
        }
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
    /// [hwpx-cowork] 나눈 각주의 뒤 조각을 다음 쪽으로 넘긴다.
    pub(in crate::renderer::typeset) fn defer_footnote_to_next_page(
        &mut self,
        note: crate::renderer::pagination::FootnoteRef,
        height: f64,
    ) {
        self.data.deferred_next_page_footnotes.push((note, height));
    }
    /// 이 쪽에 들지 않는 개체를 다음 쪽으로 넘긴다.
    pub(in crate::renderer::typeset) fn defer_stored_frame(
        &mut self,
        picture: crate::renderer::typeset::DeferredStoredFrameControl,
    ) {
        self.data.deferred_next_page_stored_frames.push(picture);
    }
    /// [hwpx-cowork] 2026-11-27 G2: 대기 중인 표 이어 놓기가 남아 있는가.
    /// [hwpx-cowork] 2026-12-25 이 단(쪽)에서 꺼낼 표가 대기열에 있는가. 옛 길의 대기열은 전처럼 비었는가만 본다.
    pub(in crate::renderer::typeset) fn has_table_queue_due(&self) -> bool {
        self.data.queued_record_tables.iter().any(|entry| !self.waits_past_this_column(entry)) || self.has_frames_behind_due()
    }
    pub(in crate::renderer::typeset) fn has_queued_table_continuations(&self) -> bool {
        !self.data.queued_record_tables.is_empty() || !self.data.frames_behind.is_empty()
    }
    /// [hwpx-cowork] 2026-12-25 대기열을 비우며 단을 `turns` 번 넘긴 고리가 더 돌아도 되는가. 옛 대기열은 128 번에서 멈춘다. 새 길의 표는 단마다 하나 이상 놓이거나 한도(`MAX_STUCK_COLUMNS`)에
    /// 닿아 제자리에 놓이므로 끝이 있다 — 128 쪽 넘게 이어지는 표들을 도중에 버리지 않는다.
    pub(in crate::renderer::typeset) fn may_drain_table_queue(&self, turns: usize) -> bool {
        !self.data.queued_record_tables.is_empty() || !self.data.frames_behind.is_empty()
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
            self.seat_carried_side(&deferred);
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

    /// [hwpx-cowork] 2026-12-26 다음 단을 기다리는 표·그림은 남은 단이 없으면 다음 쪽 맨 위로 간다. 단 대기열에 남긴 채 쪽을 넘기면 쪽 넘김(`push_new_page_with_storage`)이
    /// 이 대기열을 비우려고 다시 쪽을 넘겨 끝나지 않는다. 먼저 넘어온 것이 앞에 선다.
    pub(in crate::renderer::typeset) fn carry_next_column_frames_without_column(&mut self) {
        if self.data.current_column + 1 < self.data.col_count || self.data.deferred_next_column_stored_frames.is_empty() {
            return;
        }
        let mut frames = std::mem::take(&mut self.data.deferred_next_column_stored_frames);
        frames.append(&mut self.data.deferred_next_page_stored_frames);
        self.data.deferred_next_page_stored_frames = frames;
    }

    /// 이 쪽에서 지금 띠의 닫은 단들.
    pub(super) fn closed_zone_columns(&self) -> impl Iterator<Item = &crate::renderer::pagination::ColumnContent> {
        let zone = self.data.current_zone_y_offset;
        let columns = self.data.pages.last().map_or(&[][..], |page| page.column_contents.as_slice());
        columns.iter().rev().take_while(move |column| (column.zone_y_offset - zone).abs() < 0.1)
    }

    /// [hwpx-cowork] 2026-12-26 다단 띠의 가장 큰 사용 높이와 가장 아래 내용 끝(px, 띠 위끝에서). 내용 끝은 단마다 끝 글줄의 아래끝(줄간격과 문단 아래 간격은 빼고)이고,
    /// 자리를 차지하며 문단을 따라 흐르는 개체의 아래끝이 더 아래면 그것이다(한/글 2022 시험지 e1_body 10: 띠 위끝 16,094 + 글줄 끝 7,640 + 1,134).
    pub(in crate::renderer::typeset) fn closed_zone_content_extent(
        &self,
        paragraphs: &[Paragraph],
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> Option<(f64, f64)> {
        use crate::renderer::page_placement_list::PlacedWrap;
        let (used, content) = self
            .closed_zone_columns()
            .map(|column| (column.used_height, self.column_text_end(&column.items, &column.computed_paragraphs, column.used_height, paragraphs, styles)))
            .reduce(|a, b| (a.0.max(b.0), a.1.max(b.1)))?;
        let top = self.data.layout.body_area.y + self.data.current_zone_y_offset;
        let to_px = |hu: i32| crate::renderer::hwpunit_to_px(hu, self.data.layout.dpi) - top;
        let frames = self.data.placement_list.entries().iter().filter(|placed| placed.wrap == PlacedWrap::TopAndBottom && placed.para_flow && to_px(placed.vertical.start) > -0.5);
        let frame_end = frames.map(|placed| to_px(placed.vertical.end)).fold(0.0, f64::max);
        Some((used.max(frame_end), content.max(frame_end)))
    }

    /// [hwpx-cowork] 2026-12-26 이 쪽에서 지금 띠의 단마다 내용 끝(HU, 띠 위끝에서). 안 쓴 단은 0.
    pub(in crate::renderer::typeset) fn closed_zone_column_ends(&self, paragraphs: &[Paragraph], styles: &crate::renderer::style_resolver::ResolvedStyleSet) -> Vec<i32> {
        let dpi = self.data.layout.dpi;
        let top = crate::renderer::px_to_hwpunit(self.data.layout.body_area.y + self.data.current_zone_y_offset, dpi);
        let flows = |(para, control): &(usize, usize)| {
            let control = paragraphs.get(*para).and_then(|para| para.controls.get(*control));
            control.and_then(crate::renderer::page_placement_list::control_common).is_some_and(crate::renderer::float_placement::is_para_topbottom_float)
        };
        let mut ends = vec![0; usize::from(self.data.col_count.max(1))];
        for column in self.closed_zone_columns() {
            let frames = column.placement_records.iter().filter(|(key, record)| record.has_box && flows(key)).map(|(_, record)| record.vertical.end - top);
            // [hwpx-cowork] 2026-12-27 버리면 한 단위 모자란 한도가 되어 꼭 맞는 끝 줄이 다음 단으로 간다(공개 문서 basic__shortcut 문단 118~126: 다섯 줄 6,600 ↔ 6,599).
            let text = crate::renderer::typeset::fit_boundary::hu(self.column_text_end(&column.items, &column.computed_paragraphs, column.used_height, paragraphs, styles), dpi) as i32;
            if let Some(end) = ends.get_mut(usize::from(column.column_index)) {
                *end = frames.fold(text, i32::max).max(*end);
            }
        }
        ends
    }

    /// [hwpx-cowork] 2026-12-27 지금 단의 내용 끝(px, 단 위끝에서) — 끝 글줄의 아래끝과 이 단의 자리차지 개체 아래끝 가운데 더 아래. 줄간격과 문단 아래 간격은 뺀다.
    pub(in crate::renderer::typeset) fn open_column_content_end(&self, paragraphs: &[Paragraph], styles: &crate::renderer::style_resolver::ResolvedStyleSet) -> f64 {
        let text = self.column_text_end(&self.data.current_items, &self.data.computed_paragraphs, self.data.current_height, paragraphs, styles);
        let (column, dpi) = (self.inline_flow_column(), self.data.layout.dpi);
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, dpi);
        let across = hu(column.x)..hu(column.x + column.width);
        let band = |placed: &&crate::renderer::page_placement_list::PlacedObject| {
            placed.wrap == crate::renderer::page_placement_list::PlacedWrap::TopAndBottom
                && placed.para_flow
                && placed.horizontal.start < across.end
                && across.start < placed.horizontal.end
                && placed.vertical.start >= hu(column.y)
        };
        let ends = self.data.placement_list.entries().iter().filter(band).map(|placed| crate::renderer::hwpunit_to_px(placed.vertical.end, dpi) - column.y);
        ends.fold(text, f64::max)
    }

    /// 단의 끝 글줄 아래끝(`used` = 단의 사용 높이). 끝 항목이 개체면 그 앵커 문단의 글줄이 끝이다 — 글자처럼 놓인 개체는 그 줄에 들어 있고, 떠 있는 개체는 제 기록으로 따로 센다. 기록이 없는
    /// 개체나 글줄 없이 넘어온 개체로 끝나면 사용 높이 그대로다.
    fn column_text_end(
        &self,
        items: &[PageItem],
        computed: &std::collections::HashMap<usize, crate::renderer::composer::ComposedParagraph>,
        used: f64,
        paragraphs: &[Paragraph],
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> f64 {
        let mut owner = None;
        let mut last_row = None;
        for item in items.iter().rev() {
            let para = item.para_index();
            if owner.is_some_and(|owner| owner != para) {
                break;
            }
            let rows = || computed.get(&para).map(|composed| composed.lines.len()).or_else(|| Some(paragraphs.get(para)?.line_segs.len()));
            match item {
                PageItem::FullParagraph { .. } => last_row = rows().map(|rows| (para, rows, true)),
                PageItem::PartialParagraph { end_line, .. } => last_row = Some((para, *end_line, rows() == Some(*end_line))),
                PageItem::Table { control_index, .. } | PageItem::PartialTable { control_index, .. } | PageItem::Shape { control_index, .. } => {
                    let common = paragraphs.get(para).and_then(|para| crate::renderer::page_placement_list::control_common(para.controls.get(*control_index)?));
                    if common.is_some_and(|common| common.treat_as_char) && !matches!(item, PageItem::Shape { .. }) {
                        last_row = rows().map(|rows| (para, rows, true));
                    } else if common.is_some_and(|common| common.treat_as_char) || self.data.placement_list.get(para, *control_index).is_some() {
                        owner = Some(para);
                        continue;
                    }
                }
                _ => {}
            }
            break;
        }
        let Some((para, rows, ends_paragraph)) = last_row else {
            return used;
        };
        let bounds = self.data.paragraph_fragment_content_bottoms.get(&(para, rows));
        if let Some(bounds) = bounds.filter(|bounds| (bounds.flow_end - used).abs() < 0.1) {
            return bounds.content_bottom;
        }
        // 저장된 단 경계로 놓은 조각에는 그 기록이 없다 — 저장된 끝 줄의 줄간격과 문단 아래 간격을 뺀다.
        let Some(paragraph) = paragraphs.get(para) else {
            return used;
        };
        let line = rows.checked_sub(1).and_then(|row| paragraph.line_segs.get(row));
        // [hwpx-cowork] 2026-12-27 사용 높이가 그 저장 줄의 아래끝이면 끝 줄간격은 이미 빠졌다 — 한 번 더 빼면 한 줄짜리 단들의 띠 뒤가 줄간격만큼 위로 갔다(공개 문서 `basic__shortcut` 3쪽 '<편집 화면 분할에서>' 뒤 45줄이 6px 위).
        if line.is_some_and(|line| (crate::renderer::hwpunit_to_px(line.vertical_pos.saturating_add(line.line_height), self.data.layout.dpi) - used).abs() < 0.1) {
            return used;
        }
        let spacing = line.map_or(0.0, |line| crate::renderer::hwpunit_to_px(line.line_spacing.max(0), self.data.layout.dpi));
        let after = styles.para_styles.get(paragraph.para_shape_id as usize).filter(|_| ends_paragraph).map_or(0.0, |style| style.spacing_after.max(0.0));
        used - spacing - after
    }

    /// [hwpx-cowork] 2026-12-26 각주를 단마다(또는 가장 오른쪽 단에) 두는 구역에서 이 쪽에 각주가 있으면 새 단 띠는 이 쪽에 잇지 않고 다음 쪽에서 연다 — 각주는 그 띠의 단
    /// 맨 아래에 놓이므로 띠가 쪽 끝까지 간다(한/글 2022 시험지 f1_each·f2_merged·f3_right, e2_foot·d1_note). 저장 자리 커서를 띠마다 새로 시작하면 이것이 있어야 한다.
    pub(in crate::renderer::typeset) fn page_notes_end_bands(&self) -> bool {
        self.data.footnote_placement != crate::model::footnote::FootnotePlacement::BelowText
            && self.data.pages.last().is_some_and(|page| !page.footnotes.is_empty())
    }

    pub(in crate::renderer::typeset) fn mark_pre_emitted_host(&mut self, index: usize) {
        self.data.pre_emitted_host_paras.insert(index);
    }
    /// [hwpx-cowork] 2026-12-27 표만 넘긴 줄로 적어 두었으나 줄도 그 표가 선 단으로 갔다.
    pub(in crate::renderer::typeset) fn unmark_pre_emitted_host(&mut self, index: usize) {
        self.data.pre_emitted_host_paras.remove(&index);
    }
    pub(in crate::renderer::typeset) fn add_visible_float_exclusion(
        &mut self,
        exclusion: VisibleFloatExclusion,
    ) {
        self.data.visible_float_exclusions.push(exclusion);
    }
    pub(in crate::renderer::typeset) fn finish_behind_float_absorption(&mut self) {
        self.data.behind_float_table_para = None;
    }
}

impl TypesetState {
    // [hwpx-cowork] A-06. 격자 문단의 수용된 줄 구성을 전체·부분 배치가 공유한다.
    pub(in crate::renderer::typeset) fn record_grid_paragraph_with_storage<S: crate::storage::Storage>(
        &mut self, index: usize, paragraph: &crate::renderer::composer::ComposedParagraph, storage: &S,
    ) -> Result<(), S::Error> {
        storage.insert_map(&mut self.data.computed_paragraphs, index, crate::storage::try_clone(paragraph, storage)?)?;
        Ok(())
    }


    /// [hwpx-cowork] 2026-12-22 ups093: 본문이 끝났다(`body_exhausted`).
    pub(in crate::renderer::typeset) fn mark_body_exhausted(&mut self) {
        self.data.body_exhausted = true;
    }
    /// [hwpx-cowork] 2026-12-22 ups093: 통째 넘어간 문단의 새 시작(`moved_para_start`).
    pub(in crate::renderer::typeset) fn record_moved_para_start(&mut self, para_index: usize) {
        let start = (para_index, self.data.pages.len(), self.data.current_column, self.data.current_height);
        self.data.moved_para_start = Some(start);
    }
    pub(in crate::renderer::typeset) fn finish_stored_wrap_matching(&mut self) {
        self.data.wrap_around_cs = -1;
        self.data.wrap_around_sw = -1;
        self.data.wrap_around_any_seg = false;
        self.data.wrap_around_derived_band = false;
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
    pub(in crate::renderer::typeset) fn append_endnote_measured_table(
        &mut self,
        table: crate::renderer::height_measurer::MeasuredTable,
    ) {
        self.data.endnote_measured_tables.push(table);
    }
    pub(in crate::renderer::typeset) fn append_endnote_source(
        &mut self,
        source: crate::renderer::pagination::EndnoteParaSource,
    ) {
        self.data.endnote_para_sources.push(source);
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
            // [hwpx-cowork] 2026-12-26 앞 띠에 놓인 표·그림이 줄을 막는 띠도 영역 상대 px 다. 옮기지 않으면 새 띠의 첫 줄이 앞 띠의 표를 제 띠 안에서 한 번 더 피한다(시험 자료 `e1stored2` 문단 48: 둘째 단의 표
            // 24,042 만큼 내려가 다음 쪽, 한/글 2022 는 띠 바로 아래). 6종을 켠 문서만.
            self.data.visible_float_exclusions.retain_mut(|band| {
                band.top -= shift;
                band.bottom -= shift;
                band.bottom > 0.0
            });
        }
    }
    pub(in crate::renderer::typeset) fn restart_zone_columns(&mut self) {
        self.data.current_column = 0;
        self.data.current_height = 0.0;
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
            if let Some(key) = item.flow_key() {
                col.flow_tops.insert(key, col.used_height);
            }
            col.items.push(item);
        } else {
            self.note_flow_top(&item);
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
        if self.take_frame_host_line(para_idx) {
            return;
        }
        self.close_paragraph_float_flow(para_idx);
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
    fn close_paragraph_float_flow(&mut self, para_idx: usize) {
        // [hwpx-cowork] A terminal fragment may own a host line after its object frame. Pagination and paint consume its recorded final flow.
        if let Some(&end) = self.data.stored_paragraph_flow_ends.get(&para_idx) {
            self.data.current_height = end;
        }
    }
}
