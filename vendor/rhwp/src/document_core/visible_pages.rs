//! [hwpx-cowork] 2026-12-22 보는 쪽 먼저 — 용지·단처럼 구역 전체가 바뀐 편집에서, 화면이 달라고 한 쪽을 새 조건으로 먼저 짠다.
//!
//! 어느 문단이 몇 쪽에서 시작하는지는 앞쪽을 다 짜야 정해진다. 그래서 화면이 요청한 쪽의 첫 문단부터 몇 쪽만 새 용지·단으로
//! 짜서 그 자리에 **임시로** 넣고, 정확한 쪽은 `interactive_layout` 이 쉬는 동안 구역 처음부터 짜서 한 번에 바꾼다.
//! 저장·인쇄·내보내기는 그 작업을 끝낸 뒤의 쪽만 쓴다(`finish_interactive_layout_for_export`).
//!
//! 어느 쪽을 보는지는 편집기가 따로 알리지 않는다 — 쪽을 그리거나 캐럿을 묻는 API 가 모두 `prepare_format_page` 를 거친다.
use super::flow_window::{splice_heights, splice_set};
use super::DocumentCore;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::height_measurer::HeightMeasurer;
use crate::renderer::pagination::{EndnoteDeferral, PageItem};
use crate::renderer::typeset::{SectionTypesetInput, TypesetEngine};

/// 한 번에 바꾸는 지난 쪽 수(보는 쪽과 이어서 보일 두 쪽).
const RUN: usize = 3;
/// 이보다 칸이 많은 표는 임시 쪽에서 재지 않는다 — 입력을 멈추지 않기 위한 한도이고 마무리 조판이 정확히 짠다.
const MAX_CELLS: usize = 1500;

fn cells(paragraph: &Paragraph) -> usize {
    paragraph
        .controls
        .iter()
        .map(|control| match control {
            Control::Table(table) => table.cells.len(),
            _ => 0,
        })
        .sum()
}

impl DocumentCore {
    /// 구역 전체가 바뀐 뒤 `page_number` 쪽을 처음 요청받으면 그 쪽부터 임시로 짠다.
    pub(super) fn prepare_reshaped_page(&mut self, page_number: u32) {
        if !(self.interactive_layout.pending || self.typeset_tail_job.is_some())
            || self.interactive_layout.reshaped.is_empty()
            || self.interactive_layout.reshaped_pages.contains(&page_number)
        {
            return;
        }
        let mut base = 0usize;
        let Some((section_idx, local)) = self.pagination.iter().enumerate().find_map(|(index, result)| {
            let local = (page_number as usize).checked_sub(base)?;
            base += result.pages.len();
            (local < result.pages.len()).then_some((index, local))
        }) else {
            return;
        };
        if !self.interactive_layout.reshaped.contains(&section_idx) {
            return;
        }
        let (replaced, placed) = self.project_reshaped_pages(section_idx, local);
        let done = &mut self.interactive_layout.reshaped_pages;
        if replaced == 0 {
            // 짜지 못한 쪽도 다시 시도하지 않는다(같은 원문이면 같은 까닭으로 못 짠다).
            done.insert(page_number);
            return;
        }
        // 쪽 수가 달라졌으면 그 뒤 쪽의 번호가 밀린다.
        let end = page_number + replaced as u32;
        *done = done
            .drain()
            .filter(|page| *page < page_number || *page >= end)
            .map(|page| if page < page_number { page } else { page + placed as u32 - replaced as u32 })
            .chain(page_number..page_number + placed as u32)
            .collect();
        self.invalidate_page_tree_cache();
    }

    /// 구역 전체를 미룬 편집이 돌아가기 전에, 마지막으로 보던 쪽을 새 조건으로 짜 둔다. 편집기가 이어서 묻는 쪽 수·캐럿이
    /// 곧바로 그 쪽과 맞는다.
    pub(crate) fn prepare_recent_pages(&mut self) {
        let Some(&last) = self.recent_pages.last() else { return };
        let first = self.recent_pages.iter().copied().filter(|page| page.abs_diff(last) <= 2).min().unwrap_or(last);
        self.prepare_reshaped_page(first);
    }

    /// 화면이 요청한 쪽을 몇 개만 기억한다.
    pub(super) fn note_requested_page(&mut self, page: u32) {
        self.recent_pages.retain(|&seen| seen != page);
        if self.recent_pages.len() == 4 {
            self.recent_pages.remove(0);
        }
        self.recent_pages.push(page);
    }

    /// `local` 쪽부터 지난 쪽 [`RUN`] 개가 싣던 문단을 새 조건으로 모두 짜서 그 자리에 넣는다 — 빠지는 문단이 없어야 캐럿을 놓을 수
    /// 있다. (바꾼 지난 쪽 수, 넣은 쪽 수). 못 짜면 (0, 0).
    fn project_reshaped_pages(&mut self, section_idx: usize, local: usize) -> (usize, usize) {
        let pages = &self.pagination[section_idx].pages;
        let owners = |index: usize| {
            pages[index].column_contents.iter().flat_map(|column| column.items.iter()).map(PageItem::para_index)
        };
        let Some(first) = owners(local).filter(|&para| para != usize::MAX).min() else {
            return (0, 0);
        };
        let section = &self.document.sections[section_idx];
        let until = (local + RUN).min(pages.len());
        // 다음 지난 쪽의 첫 문단 앞까지. 그 문단이 앞 쪽에서 이어지면 앞부분이 빠지지 않게 함께 짠다(잠시 겹쳐 보인다).
        let end = if until == pages.len() {
            section.paragraphs.len()
        } else {
            let Some(next) = owners(until).filter(|&para| para != usize::MAX).min() else {
                return (0, 0);
            };
            next + usize::from(owners(until - 1).any(|para| para == next))
        }
        .min(section.paragraphs.len());
        if end <= first
            || self.composed[section_idx].len() < end
            || section.paragraphs[first..end].iter().map(cells).sum::<usize>() > MAX_CELLS
        {
            return (0, 0);
        }
        // 아직 새 폭으로 줄을 나누지 않은 문단부터 나눈다.
        let body_width = self.range_body_width(section_idx);
        for para in first..end {
            if self.document.sections[section_idx].paragraphs[para].interactive_format_dirty {
                self.materialize_body_format(section_idx, para, body_width);
            }
        }
        let pages = &self.pagination[section_idx].pages;
        let section = &self.document.sections[section_idx];
        let column_def = Self::find_column_def_for_paragraph(&section.paragraphs, first);
        let layout = crate::renderer::page_layout::PageLayoutInfo::from_page_def(
            &section.section_def.page_def,
            &column_def,
            self.dpi,
        );
        let width = layout.column_areas.first().map_or(layout.body_area.width, |area| area.width);
        let paragraphs = &section.paragraphs[first..end];
        let composed = &self.composed[section_idx][first..end];
        let _split = crate::renderer::layout::split_cell_doc_scope(self.split_cell_doc_id);
        let _tabs = self.styles.section_tab_scope(section.section_def.default_tab_spacing, self.dpi);
        let profile = self.effective_layout_profile();
        let spacing = i32::from(section.section_def.column_spacing);
        let measurer = HeightMeasurer::new(self.dpi)
            .with_hwp3_variant(profile.hwp3_layout())
            .with_stored_geometry_policy(profile.stored_geometry_policy())
            .with_native_hwp5(profile.hwp5_stored_pagination_layout())
            .with_hwpx_stored_layout(profile.hwpx_stored_layout())
            .with_hwp5_origin_hwpx(profile.hwp5_origin_hwpx())
            .with_session_edited(profile.session_edited())
            .with_render_normalization(self.render_normalization.overlay.clone())
            .with_cell_compose_memo(Some(self.cell_compose_memo.clone()))
            .with_measure_frame_memo(Some(self.measure_frame_memo.clone()));
        measurer.set_section_column_spacing_hu(spacing);
        measurer.set_record_tables(self.record_tables_in(section_idx, first..end)); // [hwpx-cowork] 2026-12-23
        let measured = measurer.measure_section(paragraphs, composed, &self.styles, Some(width));
        let engine = TypesetEngine::new_with_render_normalization(self.dpi, self.render_normalization.overlay.clone())
            .with_section_column_spacing_hu(spacing)
            .with_cell_compose_memo(Some(self.cell_compose_memo.clone()))
            .with_paragraph_format_memo(Some(self.paragraph_format_memo.clone()));
        let breaks = Default::default();
        let input = SectionTypesetInput {
            paragraphs,
            composed,
            styles: &self.styles,
            page_def: &section.section_def.page_def,
            column_def: &column_def,
            section_index: section_idx,
            measured_tables: &measured.tables,
            hide_empty_line: section.section_def.hide_empty_line,
            profile,
            skip_spacing_before_prededuct: false,
            hwp3_origin_page_tolerance: super::queries::rendering::uses_hwp3_origin_page_tolerance(&self.document),
            footnote_shape: Some(&section.section_def.footnote_shape),
            endnote_shape: Some(&section.section_def.endnote_shape),
            force_break_before: &breaks,
            // 미주는 구역 끝에 모인다 — 임시 쪽에는 그리지 않는다.
            endnote_deferral: EndnoteDeferral::Suppress,
        };
        let mut job = engine.begin_section(&input);
        engine.step_section(&mut job, &input, usize::MAX, usize::MAX);
        let result = engine.finish_section(job, &input);
        if result.pages.is_empty() {
            return (0, 0);
        }
        let (replaced, placed) = (until - local, result.pages.len());
        let range = first..end;

        let tables = &mut self.measured_tables[section_idx];
        let begin = tables.partition_point(|table| table.para_index < range.start);
        let table_end = tables.partition_point(|table| table.para_index < range.end);
        tables.splice(
            begin..table_end,
            measured.tables.into_iter().map(|mut table| {
                table.para_index += first;
                table
            }),
        );
        let published = &mut self.pagination[section_idx];
        let old: Vec<_> = published.pages[local..until].to_vec();
        let shift = placed as i64 - replaced as i64;
        let fresh: Vec<_> = result
            .pages
            .into_iter()
            .enumerate()
            .map(|(offset, patch)| {
                // 쪽 번호·머리말·바탕쪽은 앞쪽이 정한다 — 지난 값을 잇는다.
                let mut page = old[offset.min(replaced - 1)].clone();
                let patch = patch.into_shifted(first as i32);
                page.page_number = old[0].page_number + offset as u32;
                page.layout = patch.layout;
                page.column_contents = patch.column_contents;
                page.footnotes = patch.footnotes;
                page.ladder_band_tables = patch.ladder_band_tables;
                page
            })
            .collect();
        published.pages.splice(local..until, fresh);
        for (index, page) in published.pages.iter_mut().enumerate().skip(local) {
            page.page_index = index as u32;
        }
        let mut carried = true;
        for page in &mut published.pages[local + placed..] {
            carried &= !page.page_number_restarted;
            if carried {
                page.page_number = (i64::from(page.page_number) + shift).max(1) as u32;
            }
        }
        splice_set(&mut published.hidden_empty_paras, result.hidden_empty_paras, &range, 0);
        splice_set(&mut published.pre_emitted_host_paras, result.pre_emitted_host_paras, &range, 0);
        splice_heights(&mut published.pre_emitted_host_heights, result.pre_emitted_host_heights, &range, 0);
        splice_heights(&mut published.pre_emitted_host_content_heights, result.pre_emitted_host_content_heights, &range, 0);
        (replaced, placed)
    }
}

#[cfg(test)]
mod tests {
    use crate::document_core::typeset_tail::TypesetTailState;
    use crate::document_core::DocumentCore;

    const LINE: &str = "용지를 바꾼 뒤 보는 쪽을 먼저 짠 결과와 마무리한 결과를 보려고 여러 줄에 걸치게 넣는 시험 글입니다. ";

    fn many_pages(paragraphs: usize) -> DocumentCore {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();
        core.insert_text_native(0, 0, 0, &LINE.repeat(3)).unwrap();
        for index in 1..paragraphs {
            let end = core.document.sections[0].paragraphs[index - 1].text.chars().count();
            core.split_paragraph_native(0, index - 1, end, None).unwrap();
            core.insert_text_native(0, index, 0, &LINE.repeat(3)).unwrap();
        }
        core
    }

    /// 가운데 쪽을 보며 용지를 바꾸면: 돌아올 때 뒤쪽은 미뤄져 있고, 보는 쪽은 새 용지이며, 마무리한 쪽은 바로 조판한 쪽과 같다.
    #[test]
    fn page_setup_shows_the_requested_page_first_and_settles_to_a_full_layout() {
        let mut direct = many_pages(200);
        let mut edited = many_pages(200);
        edited.set_typeset_tail_deferral(true);
        let middle = edited.page_count() / 2;
        let before = edited.find_page(middle).unwrap().0.layout.body_area.width;
        for json in [r#"{"marginLeft":14000}"#, r#"{"marginLeft":4000,"height":70000}"#] {
            direct.set_page_def_native(0, json).unwrap();
            edited.set_page_def_native(0, json).unwrap();
            assert!(edited.typeset_tail_pending(), "구역 전체 조판을 그 자리에서 끝냈다");
            edited.prepare_format_page(middle);
            let expected = direct.find_page(0).unwrap().0.layout.body_area;
            let shown = edited.find_page(middle).unwrap().0;
            assert_eq!((shown.layout.body_area.width, shown.layout.body_area.height), (expected.width, expected.height));
            assert_ne!(before, expected.width);
            assert!(!shown.column_contents[0].items.is_empty());
            edited.get_page_layer_tree_native(middle).unwrap();
            while edited.step_typeset_tail(0.0) == TypesetTailState::Pending {}
            assert!(!edited.typeset_tail_pending());
            assert_eq!(edited.page_count(), direct.page_count());
            for page in 0..direct.page_count() {
                assert_eq!(edited.get_page_layer_tree_native(page).unwrap(), direct.get_page_layer_tree_native(page).unwrap(), "{page}쪽");
            }
        }
    }

    /// 마무리 전에 글을 고쳐도 마지막 결과는 바로 조판한 것과 같다.
    #[test]
    fn editing_while_the_section_settles_keeps_the_final_layout() {
        let mut direct = many_pages(120);
        let mut edited = many_pages(120);
        edited.set_typeset_tail_deferral(true);
        direct.set_page_def_native(0, r#"{"marginRight":12000}"#).unwrap();
        edited.set_page_def_native(0, r#"{"marginRight":12000}"#).unwrap();
        edited.prepare_format_page(4);
        edited.step_typeset_tail(0.0);
        direct.insert_text_native(0, 60, 0, LINE).unwrap();
        edited.insert_text_native(0, 60, 0, LINE).unwrap();
        direct.split_paragraph_native(0, 70, 9, None).unwrap();
        edited.split_paragraph_native(0, 70, 9, None).unwrap();
        edited.flush_typeset_tail();
        assert_eq!(edited.page_count(), direct.page_count());
        for page in 0..direct.page_count() {
            assert_eq!(edited.get_page_layer_tree_native(page).unwrap(), direct.get_page_layer_tree_native(page).unwrap(), "{page}쪽");
        }
    }
}
