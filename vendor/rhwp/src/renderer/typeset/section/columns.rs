//! 단 나누기와 단 띠.
//!
//! [hwpx-cowork] 2026-12-27 한/글 2022 시험지 `b7_band`·`b8_break`·`b9_band2`(122사례)에서 잰 규칙은 셋이다.
//! 1. 단 정의가 든 문단은 나누기 표시와 상관없이 새 띠를 연다. 띠는 앞 띠의 내용 끝(가장 긴 단, 끝 줄간격은 빼고)에 구역의 단 간격(spaceColumns)을 더한 데서 시작하고
//!, 첫 줄이 안 들면 다음 쪽 맨 위에서 시작한다. 쪽 나누기가 함께 있어도 새 쪽 맨 위다.
//! 2. 단 정의 없는 단 나누기는 빈 문단이나 개체뿐인 문단이라도 늘 다음 단(마지막 단이면 다음 쪽)으로 간다. 배분 단은 그 자리에서, 평행 단은 마지막 단에서 띠를 끝내고 같은
//!    꼴의 새 띠를 연다.
//! 3. 띠의 단은 `state/band_fill.rs` 가 고르게 맞춘다.
use super::SectionTypesetInput;
use crate::renderer::typeset::fit_boundary::body_fits_below;
use crate::renderer::typeset::{hwpunit_to_px, ColumnDef, PageItem, PageLayoutInfo, TypesetEngine, TypesetState};
use crate::storage::Storage;

impl TypesetEngine {
    /// 앞 띠를 닫고 다음 띠를 연다. `definition` 이 없으면 앞 띠와 같은 꼴이다.
    pub(super) fn open_band_with_storage<S: Storage>(
        &self,
        st: &mut TypesetState,
        input: &SectionTypesetInput<'_>,
        para_idx: usize,
        definition: Option<&ColumnDef>,
        storage: &S,
    ) -> Result<(), S::Error> {
        let (paragraphs, styles) = (input.paragraphs, input.styles);
        // [hwpx-cowork] 2026-12-26 다음 단에서 놓으려고 기다리는 표·그림은 이 띠의 것이다 — 뒤 글이 짧아 단을 안 넘겼어도 띠를 닫기 전에 그 단에 놓는다
        // (한/글 2022 시험지 k5_zone 13). 남기면 한 단이 된 뒤 갈 단이 없어 쪽 넘김이 저를 끝없이 되불렀다.
        st.finish_next_column_stored_frames();
        if st.settle_tables_in_later_columns(storage)? {
            st.close_column_with_storage(storage)?;
        }
        st.flush_column_with_storage(storage)?;
        self.judge_closed_band(st, input);

        let gap = self.section_column_spacing_hu.get().filter(|gap| *gap >= 0).unwrap_or(0);
        let content = st.closed_zone_content_extent(paragraphs, styles).map_or(0.0, |(_, content)| content + hwpunit_to_px(gap, self.dpi));
        let origin = st.current_zone_y_offset + content;
        let line = paragraphs[para_idx].line_segs.first().map_or(0.0, |line| hwpunit_to_px(line.line_height, self.dpi));
        let new_page = st.page_notes_end_bands() || !body_fits_below(origin + line, st.base_available_height(), self.dpi);
        if crate::renderer::layout_trace_log::enabled() {
            let used: Vec<f64> = st.pages.last().map_or_else(Vec::new, |page| page.column_contents.iter().map(|column| column.used_height).collect());
            let detail = format!("columns={} zone={:.2} used={used:.2?} gap={gap} origin={origin:.2} new_page={new_page}", st.col_count, st.current_zone_y_offset);
            crate::renderer::layout_trace_log::record(st.pages.len(), "bandEnd", st.current_height, origin, detail, std::panic::Location::caller());
        }
        if new_page {
            st.push_new_page();
            st.align_zone_origin(0.0);
        } else {
            st.align_zone_origin(origin);
        }
        st.restart_zone_columns();
        if let Some(definition) = definition {
            st.enter_column_definition(definition.column_count.max(1));
            st.install_zone_layout(PageLayoutInfo::from_page_def(input.page_def, definition, self.dpi), definition.column_type);
        }
        st.enter_band(para_idx);
        Ok(())
    }

    /// 단 정의 없는 단 나누기.
    pub(super) fn break_column_with_storage<S: Storage>(
        &self,
        st: &mut TypesetState,
        input: &SectionTypesetInput<'_>,
        para_idx: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [hwpx-cowork] #9009 한/글 2022: 이어진 표 뒤 제목은 8쪽에 있다. 단 나누기는 앞 문단의 마지막 줄이 놓인 단의 다음 단에서 시작한다. 이 단에 바로 앞 문단의 표가
        // 앞 쪽에서 이어진 조각만 있으면 그 문단의 줄은 앞 단에 있으므로 지금 단이 이미 다음 단이다. 여러 쪽에 걸친 글 문단의 마지막 줄이나, 이 단에 놓인(숨은 빈 문단 포함)
        // 다른 앞 문단은 이 단에 있으므로 나눈다.
        let already_there = st.current_items.iter().all(|item| {
            matches!(item, PageItem::PartialTable { para_index, is_continuation: true, .. } if *para_index + 1 == para_idx)
        });
        if already_there {
            return Ok(());
        }
        if st.break_ends_band() {
            return self.open_band_with_storage(st, input, para_idx, None, storage);
        }
        let leaves_page = st.current_column + 1 >= st.col_count;
        st.advance_column_or_new_page_with_storage(storage)?;
        if leaves_page {
            st.enter_band(para_idx);
        }
        // [hwpx-cowork] 2026-11-27 G2: 단나누기 뒤 새 단 처음에 대기열 표 조각을 먼저 놓는다.
        self.drain_fill_column_entry_queue_parts(st, input.paragraphs, input.composed, input.styles, input.measured_tables);
        Ok(())
    }

    /// 띠를 닫는 자리(새 띠·쪽 나누기·구역 끝)에서 단을 고르게 맞출지 정한다. 다시 채울 것이면 참이고, 부르는 쪽이 띠의 처음으로 되돌린다.
    pub(super) fn close_band_with_storage<S: Storage>(&self, st: &mut TypesetState, input: &SectionTypesetInput<'_>, storage: &S) -> Result<bool, S::Error> {
        if st.band_fill.is_none() {
            return Ok(false);
        }
        st.flush_column_with_storage(storage)?;
        self.judge_closed_band(st, input);
        Ok(st.band_refill.is_some())
    }

    fn judge_closed_band(&self, st: &mut TypesetState, input: &SectionTypesetInput<'_>) {
        if st.band_fill.is_some() {
            let ends = st.closed_zone_column_ends(input.paragraphs, input.styles);
            st.judge_band_fill(&ends);
        }
    }
}
