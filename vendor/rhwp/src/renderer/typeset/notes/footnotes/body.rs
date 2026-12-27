//! 본문 각주 등록 조정. 앵커/현재/다음 쪽 선택 뒤 원래 예약 순서로 확정한다.

use crate::renderer::typeset::{
    Control, Footnote,
    FootnoteRef, FootnoteSource, Paragraph, ResolvedStyleSet, TypesetEngine, TypesetState,
};

fn marker_content_bottom(st: &TypesetState, para_idx: usize, para: &Paragraph) -> f64 {
    use crate::renderer::pagination::PageItem;
    match st.current_items.last() {
        Some(PageItem::FullParagraph { para_index }) if *para_index == para_idx => st
            .footnote_host_content_bottom
            .filter(|(host, _)| *host == para_idx)
            .map(|(_, bottom)| bottom),
        Some(PageItem::PartialParagraph { para_index, end_line, .. })
            if *para_index == para_idx && *end_line >= para.line_segs.len() => st
                .paragraph_fragment_content_bottoms
                .get(&(para_idx, *end_line))
                .map(|bounds| bounds.content_bottom),
        _ => None,
    }.filter(|bottom| *bottom <= st.current_height).unwrap_or(st.current_height)
}

impl TypesetEngine {
    /// [hwpx-cowork] 2026-12-25 다음 쪽 맨 위를 기다리는 새 길 표가 있으면 넘기는 각주(`rest` = 남은 줄, 없으면 통째)를 그 표 아래에서 줄 단위로 잇게 한다
    /// (`body_notes_wait_for_tables` 와 같은 차례). 앞 번호인 칸 안 각주가 기다릴 때도 그 뒤에 선다. 다른 대기열에 앞 번호가 있으면 차례를 지켜 그 대기열로 간다.
    fn leave_rest_below_tables(
        &self,
        st: &mut TypesetState,
        note: &Footnote,
        at: (usize, usize),
        styles: &ResolvedStyleSet,
        paragraphs: &[Paragraph],
        rest: Option<(crate::renderer::pagination::FootnoteFragment, f64)>,
    ) -> bool {
        if st.has_deferred_body_footnotes() || st.queued_record_tables.is_empty() && !st.has_record_notes() {
            return false;
        }
        let grid = crate::renderer::typeset::paragraph::grid::paragraphs_line_grid(paragraphs);
        let mut waiting = self.record_line_note(st, note, at, styles, grid);
        if let Some((fragment, height)) = rest {
            waiting.full.fragment = Some(fragment);
            waiting.height = height;
        }
        st.queue_record_notes([waiting]);
        true
    }

    /// 문단이 다 놓인 뒤 표시가 놓인 쪽에 본문 각주를 싣는다. 들어가는 줄까지 이 쪽에 두고 나머지는 다음 쪽 각주 영역으로 넘긴다.
    /// 표시 줄과 함께 놓는 각주는 `register_own_line_notes_with_storage` 가 먼저 싣는다.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn register_body_footnote(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        ctrl_idx: usize,
        fn_ctrl: &Footnote,
        styles: &ResolvedStyleSet,
    ) {
        let measure = super::measure::BodyFootnoteMeasure { engine: self, styles };
        let height = measure
            .block_content_height(st, fn_ctrl, None)
            .unwrap_or_else(|| measure.content_height_in_section(st, fn_ctrl, paragraphs));
        let note = |fragment| FootnoteRef {
            // [hwpx-cowork] Current/deferred registration resolves the owning column.
            column_index: 0,
            number: fn_ctrl.number,
            source: FootnoteSource::Body { para_index: para_idx, control_index: ctrl_idx },
            fragment,
        };
        // 번호는 문서 순서다. 앞 각주의 나머지가 다음 쪽을 기다리면 뒤 번호도 그 뒤에 선다.
        if st.has_deferred_body_footnotes() || st.has_record_notes() {
            if !self.leave_rest_below_tables(st, fn_ctrl, (para_idx, ctrl_idx), styles, paragraphs, None) {
                st.defer_body_footnote_for_next_page(note(None), height);
            }
            return;
        }
        // [hwpx-cowork] 줄 단위로 나눠 들어가는 줄까지 이 쪽에 둔다(글자처럼 개체 줄·떠 있는 개체를 가진 문단은 통째로 넘어간다). 한/글 2022 재저장본: 각주 줄
        // vpos 가 0 으로 다시 시작하고 본문 뒤 문단은 남은 자리가 없을 때만 다음 쪽으로 간다.
        if st.col_count == 1 {
            // [hwpx-cowork] 표시 문단이 이 쪽에서 끝나면 그 마지막 줄 뒤 줄간격·문단 아래 간격은 각주 영역과 겹쳐도 된다 — 한/글 2022 회귀 F(채움 28, 한 줄 표시
            // 문단이 쪽 끝 줄): 줄 바닥 62480HU 아래에 각주 첫 줄(구분선 포함 2558HU)이 들어가 0쪽에 한 줄, 줄간격 880 까지 치면 들어가지 않는다.
            let content_bottom = marker_content_bottom(st, para_idx, para);
            let fits = |h: f64| st.footnote_fragment_fits_body_bottom(h, true, false, content_bottom, false);
            let split = measure.configured_layout_for_section(st, paragraphs).split_footnote_for_capacity(
                &note(None),
                paragraphs,
                styles,
                st.layout.body_area.width,
                &fits,
            );
            // [hwpx-cowork] Recorded only by the explicit decision query.
            if crate::renderer::layout_trace_log::enabled() {
                crate::renderer::layout_trace_log::record(st.pages.len(), "bodyNoteCapacity",
                    st.current_height, st.current_height,
                    format!("content={height} bottom={content_bottom} fits={} split={split:?}", fits(height)),
                    std::panic::Location::caller());
            }
            if let Some((prefix, prefix_height, suffix, suffix_height)) = split {
                st.record_current_footnote(note(Some(prefix)));
                st.add_footnote_fragment_height(prefix_height, prefix.draw_separator);
                if !self.leave_rest_below_tables(st, fn_ctrl, (para_idx, ctrl_idx), styles, paragraphs, Some((suffix, suffix_height))) {
                    st.defer_footnote_to_next_page(note(Some(suffix)), suffix_height);
                }
                return;
            }
            // [hwpx-cowork] 첫 줄조차 들어가지 않으면 표시는 이 쪽에 두고 각주를 통째로 다음 쪽 각주 영역으로 넘긴다 — 한/글 2022 경찰대학 발전방안 각주 78(108쪽
            // 끝 제목 문단의 표시, 각주 8줄은 109쪽 79 위).
            let text_only = |p: &Paragraph| p.controls.iter().all(|control| matches!(control, Control::AutoNumber(_)));
            if !fits(height) && fn_ctrl.paragraphs.iter().all(text_only) {
                st.defer_footnote_to_next_page(note(None), height);
                return;
            }
        }
        st.record_current_footnote(note(None));
        st.add_footnote_height(height);
    }
}
