//! [hwpx-cowork] 2026-12-22 조판 조정자 — 편집은 '무엇이 바뀌었는가'만 알리고, 어떻게 다시 조판할지는 여기서 정한다.
//!
//! 종전에는 편집 함수마다 `recompose_section`(구역 전체)·`recompose_paragraph`(문단 하나)·`rebuild_section`(스타일까지)
//! 가운데 하나를 골랐다. 바뀐 문단을 알면서 구역 전체를 고른 편집은 체크포인트(`renderer::typeset::section::checkpoints`)와
//! 뒤쪽 미루기(`typeset_tail`)를 쓰지 못해, 99쪽 문서 끝의 10칸 표를 고쳐도 1쪽부터 다시 조판했다.
//!
//! 이제 편집은 [`LayoutChange`] 를 넘긴다. 구역 전체가 바뀌는 편집도 `Section` 이라고 적어서 넘긴다.
//! - 넘긴 자리보다 앞 문단은 원문이 그대로여야 한다. 확실하지 않으면 더 앞을 넘긴다(느려질 뿐 결과는 같다).
//! - 번호 문단의 번호처럼 바뀐 자리 **뒤**의 문단이 따라 바뀌는 것은 조정자가 찾는다([`DocumentCore::refresh_numbering_markers`]).
//! - 이어 짠 결과는 처음부터 짠 결과와 같아야 한다. 확인은 `setLayoutMemoVerify(true)` 의 `typesetResumeStats`.
//!
//! 새 편집 함수는 `recompose_section`·`rebuild_section`·`mark_section_dirty` 를 직접 부르지 않는다
//! (`tests::edits_declare_what_changed` 가 막는다).
use super::DocumentCore;

/// 편집이 바꾼 것. 문단 번호는 편집을 마친 뒤 구역 안의 본문 문단 번호다(표 칸·글상자·머리말은 그것을 품은 문단).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LayoutChange {
    /// 이 문단 안쪽만 바뀌었다. 문단 수와 번호를 세는 개체 수는 그대로다.
    Paragraph(usize),
    /// 이 문단부터 뒤가 바뀌었을 수 있다(문단 넣기·지우기, 번호가 붙는 개체 넣기·지우기, 새 번호).
    From(usize),
    /// 구역 전체(용지·단·모든 문단의 폭). 앞에서부터 다시 조판한다.
    Section,
}

/// 여러 자리를 한 번에 고친 편집: 구역마다 가장 앞의 바뀐 문단.
pub(crate) fn first_change_per_section(
    changed: impl IntoIterator<Item = (usize, usize)>,
) -> std::collections::BTreeMap<usize, usize> {
    let mut first = std::collections::BTreeMap::new();
    for (section, para) in changed {
        let slot = first.entry(section).or_insert(para);
        *slot = para.min(*slot);
    }
    first
}

/// [hwpx-cowork] 2026-12-28 구역 정의에서 다른 문단·구역의 조판에 번지는 값. 바꾸기 앞뒤를 견준다.
#[derive(Clone, Copy)]
pub(crate) struct SectionDefInputs {
    /// 문단 구성이나 표 칸의 측정에 드는 값: 기본 탭, 줄·글자 격자, 원고지 정서법(flags bit 22), 단 간격, 그림·표·수식 시작 번호.
    measured: (u32, i16, i16, u32, i16, [u16; 3]),
    /// 뒤 구역이 이어 받는 쪽 번호와 그 종류.
    pages: (u16, u8),
    outline: u16,
}

impl SectionDefInputs {
    pub(crate) fn of(def: &crate::model::document::SectionDef) -> Self {
        let objects = [def.picture_num, def.table_num, def.equation_num];
        Self {
            measured: (def.default_tab_spacing, def.line_grid, def.char_grid, def.flags & (1 << 22), def.column_spacing, objects),
            pages: (def.page_num, def.page_num_type),
            outline: def.outline_numbering_id,
        }
    }
}

impl DocumentCore {
    /// 바뀐 문단의 구성을 새로 만들고, 다음 쪽 나눔이 시작할 자리를 적는다. 쪽 나눔은 부르지 않는다.
    pub(crate) fn recompose_changed(&mut self, section_idx: usize, change: LayoutChange) {
        let paragraphs = self.document.sections[section_idx].paragraphs.len();
        // 구성 목록이 아직 없거나(열기 도중) 문단 수가 어긋나 있으면 자리만으로는 맞출 수 없다.
        let Some(composed) = self.composed.get(section_idx).map(Vec::len) else {
            // 아직 조합한 적 없는 구역은 첫 쪽 나눔이 모두 만든다.
            self.mark_section_dirty(section_idx);
            return;
        };
        match change {
            LayoutChange::Paragraph(para) if para < paragraphs && composed == paragraphs => {
                self.recompose_paragraph(section_idx, para);
            }
            LayoutChange::Paragraph(para) | LayoutChange::From(para) if para < paragraphs && para <= composed => {
                self.recompose_from(section_idx, para);
            }
            LayoutChange::Section => {
                self.recompose_section(section_idx);
                self.reshaped_sections.push(section_idx);
            }
            _ => self.recompose_section(section_idx),
        }
    }

    /// 뒤쪽을 미뤄도 되는 구역인가 — 문단 수가 그대로여서 지난 쪽 목록을 잠시 더 보일 수 있고, 미룰 만큼 쪽이 많다.
    fn can_reshape_later(&self, section_idx: usize) -> bool {
        const MIN_PAGES: usize = 8;
        self.typeset_tail_deferral
            && !self.batch_mode
            && !self.progressive_open_pending()
            && !self.interactive_layout.advancing
            && !self.has_body_page_fields()
            && self.pagination.get(section_idx).is_some_and(|result| result.pages.len() >= MIN_PAGES)
            && self.typeset_checkpoints.get(section_idx).and_then(Option::as_ref).is_some_and(|store| {
                store.checkpoints.paragraph_count() == self.document.sections[section_idx].paragraphs.len()
            })
    }

    /// 되돌린 원문은 문단의 줄 수가 지난 쪽 목록과 다를 수 있다. 곧 새로 짤 쪽이므로 없는 줄만 가리키지 않게 줄인다.
    pub(crate) fn clamp_previous_lines(&mut self) {
        if !self.typeset_tail_deferral {
            return;
        }
        for (result, section) in self.pagination.iter_mut().zip(&self.document.sections) {
            for column in result.pages.iter_mut().flat_map(|page| &mut page.column_contents) {
                let plans = &column.inline_flow_plans;
                for item in &mut column.items {
                    let crate::renderer::pagination::PageItem::PartialParagraph { para_index, start_line, end_line } = item else { continue };
                    // [hwpx-cowork] 2026-12-28 줄 번호는 그 단의 줄 계획이 센 것이고 그리기도 계획의 줄을 읽는다. 문서의 줄 수로 자르면 줄 하나인 표 문단이 통째로 빠져
                    // 되돌린 바로 뒤 그 칸에 캐럿을 놓지 못했다.
                    if plans.get(para_index).and_then(|plan| plan.text_rows.as_ref()).is_some_and(|rows| *end_line <= rows.len()) {
                        continue;
                    }
                    let lines = section.paragraphs.get(*para_index).map_or(0, |paragraph| paragraph.line_segs.len());
                    *end_line = (*end_line).min(lines);
                    *start_line = (*start_line).min(*end_line);
                }
            }
        }
    }

    /// 문서 사본으로 되돌린 뒤 지난 쪽을 잠시 더 보여도 되는가 — 문단 수가 같고 쪽 항목이 모두 지금 원문 안을 가리킨다.
    pub(crate) fn previous_pages_fit(&self) -> bool {
        const MIN_PAGES: usize = 8;
        self.typeset_tail_deferral
            && !self.batch_mode
            && !self.progressive_open_pending()
            && !self.has_body_page_fields()
            && self.pagination.len() == self.document.sections.len()
            && self.pagination.iter().map(|result| result.pages.len()).sum::<usize>() >= MIN_PAGES
            && self.document.sections.iter().zip(&self.pagination).enumerate().all(|(index, (section, result))| {
                self.measured_sections.get(index).is_some_and(|m| m.paragraphs == section.paragraphs.len())
                    && result.endnotes.is_empty()
                    && crate::renderer::typeset::tail_items_fit(&result.pages, 0, &section.paragraphs, &[])
            })
    }

    /// 용지·단이 바뀐 구역. `reflow` 면 본문 줄을 새 폭으로 다시 나눈다 — 미룰 수 있으면 보는 쪽 문단부터, 나머지는 쉬는 동안.
    pub(crate) fn reshape_section(&mut self, section_idx: usize, reflow: bool) {
        let later = reflow
            && self.can_reshape_later(section_idx)
            && self.document.sections[section_idx].section_def.cell_grid().is_none()
            && self.composed.get(section_idx).is_some_and(|c| c.len() == self.document.sections[section_idx].paragraphs.len());
        if !later {
            if reflow {
                self.reflow_body_paragraphs_in_section(section_idx);
            }
            self.recompose_changed(section_idx, LayoutChange::Section);
            return;
        }
        for paragraph in &mut self.document.sections[section_idx].paragraphs {
            paragraph.interactive_format_dirty = true;
            paragraph.interactive_format_reflow = true;
            paragraph.interactive_format_fresh = true;
        }
        self.mark_section_dirty(section_idx);
        if let Some(bits) = self.dirty_paragraphs.get_mut(section_idx) {
            *bits = None;
        }
        let columns = Self::find_initial_column_def(&self.document.sections[section_idx].paragraphs);
        if let Some(slot) = self.interactive_layout.initial_columns.get_mut(section_idx) {
            *slot = columns;
        }
        let first = (section_idx, 0);
        let cursor = &mut self.interactive_layout.format_cursor;
        *cursor = Some(cursor.map_or(first, |at| at.min(first)));
        self.reshaped_sections.push(section_idx);
    }

    /// [hwpx-cowork] 2026-12-28 구역 정의·단·번호 정의가 바뀌었으나 본문 줄은 그대로인 구역. 측정과 쪽 나눔만 앞에서부터 다시 한다.
    /// 문단 구성은 스타일이 풀린 값이 달라졌을 때만 `recompose` 로 새로 만든다.
    pub(crate) fn redefine_section(&mut self, section_idx: usize, recompose: bool) {
        let paragraphs = self.document.sections[section_idx].paragraphs.len();
        if recompose || self.composed.get(section_idx).is_none_or(|composed| composed.len() != paragraphs) {
            self.recompose_changed(section_idx, LayoutChange::Section);
            return;
        }
        self.remeasure_section(section_idx);
        self.reshaped_sections.push(section_idx);
    }

    /// 구성은 두고 모든 문단을 다시 재어 처음부터 짜게 한다. 앞 구역의 번호를 잇는 뒤 구역에도 쓴다 — 미루는 조건은 묻지 않는다.
    fn remeasure_section(&mut self, section_idx: usize) {
        self.mark_section_dirty(section_idx);
        if let Some(bits) = self.dirty_paragraphs.get_mut(section_idx) {
            *bits = None;
        }
    }

    /// [hwpx-cowork] 2026-12-28 구역 정의를 바꾼 뒤의 조판. `before` 는 바꾸기 전의 값(구역, [`SectionDefInputs`])이다.
    /// 종전에는 어느 값이 바뀌었든 문서 전체를 다시 구성하고 끝까지 짠 뒤에 돌아왔다(1,002쪽 문서 1.6초 이상).
    pub(crate) fn layout_after_section_def(&mut self, before: &[(usize, SectionDefInputs)]) {
        let now: Vec<_> =
            before.iter().map(|&(index, _)| SectionDefInputs::of(&self.document.sections[index].section_def)).collect();
        if before.iter().zip(&now).any(|((_, old), new)| old.measured != new.measured) {
            // 종전 길은 표 칸의 지난 측정을 그대로 쓴다(표 문서에 줄 격자를 주면 다시 연 문서와 쪽 수가 다르다).
            // 여기서 다시 재면 결과가 달라지므로 그 값은 아직 종전대로 둔다.
            self.recompose_and_paginate();
            return;
        }
        let hwpx = self.source_format == crate::parser::FileFormat::Hwpx;
        let mut later: Option<usize> = None;
        for (&(section_idx, old), new) in before.iter().zip(&now) {
            self.redefine_section(section_idx, false);
            // 쪽 번호는 뒤 구역으로 이어진다. HWPX 가 아니면 쪽 나눔이 다시 짜지 않는 구역의 번호를 옮기지 않는다.
            if !hwpx || new.pages != old.pages {
                later = Some(later.map_or(section_idx, |from| from.min(section_idx)));
            }
        }
        for section_idx in later.map_or(0..0, |from| from..self.document.sections.len()) {
            if !self.reshaped_sections.contains(&section_idx) {
                self.remeasure_section(section_idx);
            }
        }
        if before.iter().zip(&now).any(|((_, old), new)| old.outline != new.outline) {
            // 보는 쪽은 쪽 나눔 머리보다 먼저 그린다 — 번호 글을 지금 다시 센다.
            self.refresh_numbering_markers();
        }
        self.layout_after_change();
    }

    /// [hwpx-cowork] 2026-12-28 번호 정의의 값만 바뀐 뒤의 조판. 본문의 저장 줄은 그대로이고, 구성이 번호를 읽는 것은 번호·개요 문단뿐이다.
    /// 종전의 `rebuild_derived_state` 는 문서 전체의 파생 상태를 버리고 끝까지 짰다.
    pub(crate) fn layout_after_numbering(&mut self) {
        use crate::model::style::HeadType;
        self.finish_range_source();
        self.snapshot_layouts.clear();
        self.rebuild_resolved_styles();
        self.flush_cell_format_vpos();
        for section_idx in 0..self.document.sections.len() {
            let paragraphs = &self.document.sections[section_idx].paragraphs;
            if self.composed.get(section_idx).is_some_and(|composed| composed.len() == paragraphs.len()) {
                let numbered: Vec<usize> = paragraphs
                    .iter()
                    .enumerate()
                    .filter(|(_, paragraph)| {
                        let style = self.styles.para_styles.get(paragraph.para_shape_id as usize);
                        style.is_some_and(|style| matches!(style.head_type, HeadType::Number | HeadType::Outline))
                    })
                    .map(|(para, _)| para)
                    .collect();
                for para in numbered {
                    self.recompose_paragraph(section_idx, para);
                }
            }
            self.redefine_section(section_idx, false);
        }
        self.layout_after_change();
    }

    /// 편집을 마친 뒤의 쪽 나눔. 어디까지 지금 짤지는 여기서 정한다.
    /// - 자리를 아는 변경: 그 앞 체크포인트부터 편집한 쪽 근처까지 짜고 뒤쪽은 미룬다(`paginate`).
    /// - 구역 전체: 화면이 요청하는 쪽만 임시로 짜고(`visible_pages`) 정확한 쪽은 쉬는 동안 짠다.
    ///
    /// 서버·내보내기처럼 미루기를 켜지 않은 곳에서는 늘 끝까지 바로 짠다.
    pub(crate) fn layout_after_change(&mut self) {
        // 작업자의 사본은 화면이 없다 — 마지막 호출까지 받은 뒤 한 번만 짠다(`layout_package`).
        if self.layout_export.as_ref().is_some_and(|export| export.waiting) {
            return;
        }
        let mut reshaped = std::mem::take(&mut self.reshaped_sections);
        if self.typeset_tail_deferral && !self.interactive_layout.pending {
            // 문서를 연 뒤 첫 편집처럼 측정 환경이 달라졌으면 자리를 알아도 지난 조판을 쓸 수 없다 — 구역 전체와 같다.
            let environment = self.layout_environment_stamp();
            let generation = self.typeset_resume.layout_generation.get();
            for (index, store) in self.typeset_checkpoints.iter().enumerate() {
                let stale = store.as_ref().is_some_and(|s| s.environment != environment || s.layout_generation != generation);
                if stale && self.dirty_sections.get(index) == Some(&true) && !reshaped.contains(&index) {
                    reshaped.push(index);
                }
            }
        }
        let defer = !reshaped.is_empty()
            && reshaped.iter().all(|&idx| self.interactive_layout.reshaped.contains(&idx) || self.can_reshape_later(idx));
        if !defer {
            // 미루기로 하고 펼치지 않은 줄이 있으면 먼저 펼친다.
            if self.interactive_layout.format_cursor.is_some() && !self.interactive_layout.pending {
                self.step_format_rows(0.0, f64::INFINITY);
                self.interactive_layout.formatted_rows.clear();
            }
            self.paginate();
            return;
        }
        self.interactive_layout.reshaped.extend(reshaped);
        self.interactive_layout.reshaped_pages.clear();
        self.request_interactive_layout();
        self.prepare_recent_pages();
    }

    /// `para` 앞의 구성·측정은 그대로 두고 그 뒤를 새로 만든다.
    pub(super) fn recompose_from(&mut self, section_idx: usize, para: usize) {
        self.invalidate_page_tree_cache();
        let composed_before = self.composed[section_idx].as_ptr() as usize;
        // [hwpx-cowork] 2026-12-28 원문이 그대로인 뒤 문단은 앞 구성을 그대로 쓴다.
        let before = self.composed[section_idx].split_off(para);
        let after = self.compose_reusing(section_idx, para, before);
        self.composed[section_idx].extend(after);
        self.mark_section_dirty_from(section_idx, para);
        self.follow_typeset_checkpoint_lists(section_idx, composed_before);
        // `None` 은 이미 '모두 다시 잰다'이다.
        let paragraphs = self.document.sections[section_idx].paragraphs.len();
        if let Some(Some(bits)) = self.dirty_paragraphs.get_mut(section_idx) {
            bits.resize(paragraphs, true);
            bits[para..].fill(true);
        }
    }

    /// 새 글자·문단 모양이 생긴 편집: 스타일을 다시 풀고 바뀐 자리부터 쪽을 나눈다.
    pub(crate) fn rebuild_changed(&mut self, section_idx: usize, change: LayoutChange) {
        let generation = self.typeset_resume.layout_generation.get();
        self.rebuild_resolved_styles();
        self.flush_cell_format_vpos();
        // 이미 있던 모양의 풀린 값이 달라졌으면(스타일 정의·글꼴 문맥) 앞 문단의 구성도 낡았다.
        if self.typeset_resume.layout_generation.get() == generation {
            self.recompose_changed(section_idx, change);
        } else {
            self.recompose_section(section_idx);
            // [hwpx-cowork] 2026-12-24 구역을 다 다시 재도 고친 자리는 안다(`tac_host_row_candidates`).
            if let LayoutChange::Paragraph(para) = change {
                self.interactive_layout.touched.insert((section_idx, para));
            }
        }
        self.layout_after_change();
    }

    /// [`Self::rebuild_changed`] 와 같되 묶음(batch) 안에서는 쪽 나눔을 묶음 끝에 맡긴다.
    ///
    /// 표 칸 편집은 묶음 안에서 칸마다 부른다. 표를 품은 문단의 구성은 칸 글을 담지 않으므로 `in_cell` 이면 묶음 안에서
    /// 다시 만들지 않는다.
    pub(crate) fn rebuild_changed_in_batch(&mut self, section_idx: usize, change: LayoutChange, in_cell: bool) {
        if !self.batch_mode {
            self.rebuild_changed(section_idx, change);
            return;
        }
        self.rebuild_resolved_styles();
        self.styles.supplemental_metrics = self
            .canvas_metrics
            .as_ref()
            .and_then(super::canvas_metrics::CanvasMetricSession::active_snapshot);
        match change {
            LayoutChange::Paragraph(para) if in_cell => {
                self.mark_section_dirty_from(section_idx, para);
                self.mark_paragraph_dirty(section_idx, para);
            }
            _ => self.recompose_changed(section_idx, change),
        }
    }

    /// 문단 번호 글자를 문서 순서로 다시 정하고, 글자가 달라진 문단을 다시 재게 한다.
    /// 앞쪽 편집으로 뒤 문단의 번호가 바뀌는 것은 편집이 알릴 수 없어 여기서 찾는다.
    pub(crate) fn refresh_numbering_markers(&mut self) {
        let changed = crate::renderer::layout::assign_numbering_markers(&mut self.document.sections, &self.styles);
        for (section_idx, para) in changed {
            self.mark_paragraph_dirty(section_idx, para);
            if let Some(dirty) = self.dirty_sections.get_mut(section_idx) {
                if !*dirty {
                    *dirty = true;
                    self.invalidate_render_normalization_section(section_idx);
                }
            }
            if let Some(Some(floor)) = self.typeset_unchanged_before.get_mut(section_idx) {
                *floor = (*floor).min(para);
            }
        }
    }

    /// 나뉜 칸이 다음 조각으로 미룬 개체 띠의 기록 가운데, 이번 쪽 나눔이 다시 짜지 않는 칸의 것은 남긴다.
    ///
    /// 종전에는 쪽 나눔마다 문서 몫을 모두 비웠다. 처음부터 다 짤 때는 맞지만, 앞쪽을 체크포인트에서 이어 쓰거나 나눠 짠 결과를
    /// 마무리할 때는 다시 채워지지 않아 그 칸의 개체가 앞 조각에 겹쳐 그려졌다.
    pub(crate) fn retain_deferred_cell_bands(&mut self) {
        use crate::renderer::layout::{
            split_cell_deferred_bands_any, split_cell_deferred_bands_clear_doc, split_cell_deferred_bands_retain,
        };
        let doc = self.split_cell_doc_id;
        if !split_cell_deferred_bands_any(doc) {
            return;
        }
        // 이미 다 짠 결과를 후처리에 넘기는 쪽 나눔은 새로 채우지 않는다.
        if self.typeset_tail_completed.is_some() || self.progressive_open_completed.is_some() {
            return;
        }
        fn collect(paragraphs: &[crate::model::paragraph::Paragraph], live: &mut std::collections::HashSet<usize>) {
            for control in paragraphs.iter().flat_map(|paragraph| &paragraph.controls) {
                if let crate::model::control::Control::Table(table) = control {
                    for cell in &table.cells {
                        live.insert(cell as *const crate::model::table::Cell as usize);
                        collect(&cell.paragraphs, live);
                    }
                }
            }
        }
        let mut live = std::collections::HashSet::new();
        for index in 0..self.document.sections.len() {
            if self.dirty_sections.get(index) == Some(&false) {
                collect(self.section_render_paragraphs(index), &mut live);
                continue;
            }
            let normalized = self.render_normalization.sections.get(index).is_some_and(Option::is_some);
            let floor = self.typeset_unchanged_before.get(index).copied().flatten().filter(|&floor| floor != usize::MAX);
            match floor {
                // 정규화본은 이번에 새로 만들어 칸 주소가 바뀐다. 기록을 옮길 수 없으니 이 구역은 처음부터 짠다.
                Some(_) if normalized => self.typeset_unchanged_before[index] = None,
                Some(floor) => {
                    let paragraphs = &self.document.sections[index].paragraphs;
                    collect(&paragraphs[..floor.min(paragraphs.len())], &mut live);
                }
                None => {}
            }
        }
        if live.is_empty() {
            split_cell_deferred_bands_clear_doc(doc);
        } else {
            split_cell_deferred_bands_retain(doc, &live);
        }
    }

    /// 머리말·꼬리말을 품은 본문 문단부터 바뀌었다. 못 찾으면(방금 지움) 구역 전체.
    pub(crate) fn header_footer_change(&self, section_idx: usize, is_header: bool, apply_to: u8) -> LayoutChange {
        let apply = super::header_footer_apply_from_u8(apply_to);
        self.find_header_footer_control(section_idx, is_header, apply)
            .map_or(LayoutChange::Section, |(para, _)| LayoutChange::Paragraph(para))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINE: &str = "바뀐 자리부터 조판한 결과가 처음부터 조판한 결과와 같은지 보려고 여러 줄에 걸치게 넣는 시험 글입니다. ";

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

    fn pages(core: &DocumentCore) -> Vec<String> {
        (0..core.page_count())
            .map(|page| core.get_page_layer_tree_native(page).unwrap())
            .collect()
    }

    /// 편집 뒤의 쪽 = 같은 원문을 처음부터 조판한 쪽. 그리고 앞쪽을 다시 썼다.
    fn assert_same_as_full(core: &mut DocumentCore, resumed_before: u64, name: &str) {
        let resumed = core.typeset_resume.resumed.get();
        assert!(resumed > resumed_before, "{name}: 앞쪽을 다시 쓰지 않았다");
        let edited = pages(core);
        core.recompose_section(0);
        core.paginate();
        assert_eq!(edited, pages(core), "{name}: 처음부터 조판한 쪽과 다르다");
    }

    #[test]
    fn edits_near_the_end_resume_and_match_a_full_layout() {
        let mut core = many_pages(240);
        let last = 230;
        core.create_table_native(0, last, 0, 5, 2).unwrap();
        let table = (last..last + 3)
            .find(|&p| core.document.sections[0].paragraphs[p].controls.iter().any(|c| matches!(c, crate::model::control::Control::Table(_))))
            .unwrap();
        let edits: Vec<(&str, Box<dyn Fn(&mut DocumentCore)>)> = vec![
            ("문단 정렬", Box::new(move |c| { c.apply_para_format_native(0, last - 2, r#"{"alignment":"center"}"#).unwrap(); })),
            ("글자 크기", Box::new(move |c| { c.apply_char_format_native(0, last - 3, 0, 20, r#"{"fontSize":1800}"#).unwrap(); })),
            ("표 칸 스타일", Box::new(move |c| {
                c.begin_batch_native().unwrap();
                for cell in 0..10 { c.apply_cell_style_native_ex(0, table, 0, cell, 0, 1, true).unwrap(); }
                c.end_batch_native().unwrap();
            })),
            ("표 칸 정렬", Box::new(move |c| { c.apply_para_format_in_cell_native(0, table, 0, 1, 0, r#"{"alignment":"right"}"#).unwrap(); })),
            ("쪽 나누기 지정", Box::new(move |c| { c.mark_page_break_at_paragraph_start_native(0, last - 4).unwrap(); })),
        ];
        for (name, edit) in edits {
            let before = core.typeset_resume.resumed.get();
            edit(&mut core);
            assert_same_as_full(&mut core, before, name);
        }
    }

    /// 앞에서 번호 문단을 넣으면 뒤 번호가 바뀐다 — 알리지 않은 뒤 문단도 다시 잰다.
    #[test]
    fn numbering_changes_mark_later_paragraphs() {
        let mut core = many_pages(12);
        core.refresh_numbering_markers();
        core.paginate();
        let marker = |n: &str| crate::model::paragraph::NumberingMarker::Text(n.into(), Default::default());
        core.document.sections[0].paragraphs[9].numbering_marker = marker("9.");
        core.refresh_numbering_markers();
        assert_eq!(core.dirty_paragraphs[0].as_ref().map(|bits| bits[9]), Some(true));
        assert!(core.dirty_sections[0]);
    }

    /// 편집 함수가 바뀐 자리를 적지 않고 구역 전체를 고르지 못하게 한다.
    #[test]
    fn edits_declare_what_changed() {
        fn visit(dir: &std::path::Path, found: &mut Vec<String>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    visit(&path, found);
                    continue;
                }
                let name = path.to_string_lossy().replace('\\', "/");
                if !name.ends_with(".rs") || name.contains("test") || name.ends_with("queries/rendering.rs") {
                    continue;
                }
                let source = String::from_utf8_lossy(&std::fs::read(&path).unwrap()).into_owned();
                let source = source.split("#[cfg(test)]\nmod ").next().unwrap_or_default().to_owned();
                for (index, line) in source.lines().enumerate() {
                    let code = line.split("//").next().unwrap_or_default();
                    if ["self.recompose_section(", "self.rebuild_section(", "self.mark_section_dirty("]
                        .iter()
                        .any(|call| code.contains(call))
                    {
                        found.push(format!("{name}:{}", index + 1));
                    }
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/document_core");
        let mut found = Vec::new();
        visit(&root.join("commands"), &mut found);
        visit(&root.join("queries"), &mut found);
        assert!(found.is_empty(), "LayoutChange 로 바뀐 자리를 넘겨야 한다: {found:#?}");
    }
}
