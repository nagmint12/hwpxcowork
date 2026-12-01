//! [hwpx-cowork] 2026-11-28 행 창의 앞·뒤 끝 — 표 앞뒤에 보통 문단이 있는 구역.
//!
//! 행 창(`measure_band`)은 표 문단 하나만 떼어 재개형 표 쪽 나눔으로 다시 조판한다. 그래서 표만 담긴 쪽끼리만
//! 이을 수 있다. 앞 문단과 같이 놓인 표 첫 쪽, 뒤 문단과 같이 놓인 표 끝 쪽은 그 문단까지 조판해야 한다.
//! 이 두 곳은 '바뀌지 않은 앞(뒤) 문단 + 투영한 표 행'만으로 된 작은 구역을 보통 구역 조판기(`begin_section` →
//! `step_section` → `finish_section`, `flow_window::apply_flow_window` 와 같은 길)로 조판해 그 쪽들만 바꾼다.
//!
//! - 앞 끝(`measure_head_band`): 구역 처음 ~ 표 문단(표는 0..end 행)을 처음부터 조판한다 — 앞 문단·표 시작이 전체
//!   조판과 같은 상태에서 시작하므로 그 쪽들은 전체 조판과 같다. 투영 끝 근처 쪽(잘린 표의 끝)은 버리고, 표만 담긴
//!   쪽의 시작 컷에서 종전 행 창(이음매 찾기·뒤쪽 이어 가기)으로 넘긴다.
//! - 뒤 끝(`measure_tail_band`): 깨끗한 행 경계에서 시작하는 표만 담긴 쪽부터 표 끝 행 + 뒤 문단을 새 구역의 첫 쪽에서
//!   조판한다. 그 쪽 맨 위에서 표가 이어지는 것과 새로 시작하는 것이 같은 자리가 되게, 앞 여백 없는 표 문단(문단 위
//!   간격 0 — `independent_rows` 가 표 바깥 위 여백 0 을 이미 요구)만 받는다. 첫 조각은 '이어짐'으로 고친다.
//! - 앞·뒤 문단의 쪽 밖 기록(빈 줄 감추기·host 미리 내보냄)이 지난 조판과 다르면 쓰지 않는다(종전 길로).
//! - 어느 쪽이든 결과가 보통 쪽(머리말·각주 등 없음)이 아니면 쓰지 않는다.
use super::{fragment, plain_start, project_table, shift_fragment, Band, RowStart, RowTail};
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::height_measurer::{HeightMeasurer, MeasuredTable};
use crate::renderer::pagination::{EndnoteDeferral, PageContent, PageItem, PaginationResult};
use crate::renderer::render_normalization::RenderNormalizationOverlay;
use crate::renderer::typeset::{SectionTypesetInput, TypesetEngine};
use std::sync::Arc;

/// 앞 끝: 표 첫 쪽이 이보다 뒤면(앞 문단이 길면) 처음부터 조판하는 값이 커서 종전 길로 둔다.
const HEAD_MAX_FIRST_PAGE: usize = 8;
/// 앞 끝: 편집한 쪽 뒤로 이만큼 쪽을 더 조판해 이음매를 찾는다(행 창 `measure_band` 의 앞당김과 같은 몫).
const HEAD_PAGES_AFTER_EDIT: usize = 3;
/// 뒤 끝: 씨앗 쪽이 행 안에서 이어지면 이만큼 앞 쪽까지 깨끗한 행 시작을 찾는다.
const TAIL_MAX_BACK_PAGES: usize = 8;

fn ordinary(result: &PaginationResult) -> bool {
    result.wrap_around_paras.is_empty()
        && result.endnotes.is_empty()
        && result.endnote_paragraphs.is_empty()
        && result.pages.iter().all(|p| {
            p.column_contents.len() == 1
                && p.footnotes.is_empty()
                && p.active_header.is_none()
                && p.active_footer.is_none()
                && p.active_master_page.is_none()
                && p.extra_master_pages.is_empty()
                && !p.page_number_restarted
                && p.page_hide.is_none()
                && p.page_number_pos.is_none()
                && p.ladder_band_tables.is_empty()
        })
}

/// 조판 결과의 쪽 밖 문단 기록(빈 줄 감추기·host 미리 내보냄)이 `keep` 문단들에서 지난 조판과 같은가.
/// `offset` 은 로컬 문단 번호 → 원래 문단 번호.
fn same_paragraph_records(
    local: &PaginationResult,
    old: &PaginationResult,
    offset: usize,
    keep: impl Fn(usize) -> bool,
) -> bool {
    let set = |s: &std::collections::HashSet<usize>, shift: usize| {
        let mut v: Vec<usize> = s.iter().map(|i| i + shift).filter(|i| keep(*i)).collect();
        v.sort_unstable();
        v
    };
    let map = |m: &std::collections::HashMap<usize, f64>, shift: usize| {
        let mut v: Vec<(usize, u64)> = m
            .iter()
            .map(|(i, h)| (i + shift, h.to_bits()))
            .filter(|(i, _)| keep(*i))
            .collect();
        v.sort_unstable();
        v
    };
    set(&local.hidden_empty_paras, offset) == set(&old.hidden_empty_paras, 0)
        && set(&local.pre_emitted_host_paras, offset) == set(&old.pre_emitted_host_paras, 0)
        && map(&local.pre_emitted_host_heights, offset) == map(&old.pre_emitted_host_heights, 0)
        && map(&local.pre_emitted_host_content_heights, offset)
            == map(&old.pre_emitted_host_content_heights, 0)
}

/// 로컬 조판의 이 표 조각 행 높이 목록(투영 행 기준)을 원래 표의 행 높이 목록으로 바꾼다(`measure_band` 와 같다).
fn widen_fragment_heights(item: &mut PageItem, source_heights: &[f64], base: usize) -> Option<()> {
    if let PageItem::PartialTable {
        fragment_row_heights: Some(heights),
        ..
    } = item
    {
        let mut all = source_heights.to_vec();
        all.get_mut(base..base + heights.len())?
            .copy_from_slice(heights);
        *heights = all;
    }
    Some(())
}

impl DocumentCore {
    /// 투영한 표를 담은 로컬 문단 목록으로 보통 구역 조판을 한다. `prefix`·`suffix` 는 원래 구역의 문단 범위(복제),
    /// 표 문단은 그 사이에 둔다. 반환: (조판 결과, 투영 표 측정, 로컬 표 문단, 겹친 정규화 증거).
    #[allow(clippy::too_many_arguments)]
    fn typeset_local_band_section(
        &mut self,
        section_index: usize,
        para: usize,
        control_index: usize,
        rows: std::ops::Range<usize>,
        prefix: std::ops::Range<usize>,
        suffix: std::ops::Range<usize>,
        initial_cut: Option<&RowStart>,
    ) -> Option<(PaginationResult, MeasuredTable, Paragraph, Arc<RenderNormalizationOverlay>)> {
        // 앞뒤 문단에 표·개체가 있으면 그 측정까지 옮겨야 한다 — 이 길은 표가 그 하나뿐인 구역만 받는다.
        if self.measured_sections[section_index]
            .tables
            .iter()
            .any(|m| m.para_index != para)
        {
            return None;
        }
        // [hwpx-cowork] 2026-11-28 표 칸 범위 서식: 이 창이 잴 행의 칸은 여기서 처음 방문한다(`range_format::cells`).
        self.resolve_cell_format_rows(section_index, para, control_index, rows.clone());
        let Control::Table(source) =
            &self.document.sections[section_index].paragraphs[para].controls[control_index]
        else {
            return None;
        };
        let base = rows.start;
        let mut projected = project_table(source, rows)?;
        // [hwpx-cowork] 뒤 문단을 포함한 창은 전체 구역 조판기로 다시 들어간다. 이미 앞 조각에서
        // 소비한 앵커 오프셋은 이 창이 시작하는 이어진 행 위에 한 번 더 놓지 않는다.
        if base > 0 { projected.common.vertical_offset = 0; }
        // 복제할 host 에서 원본의 전체 칸 벡터를 빼고 복제한다(`measure_band` 와 같다).
        let host = &mut self.document.sections[section_index].paragraphs[para];
        let original = std::mem::replace(
            &mut host.controls[control_index],
            Control::Table(Box::default()),
        );
        let mut local_host: Paragraph = host.clone();
        host.controls[control_index] = original;
        local_host.controls[control_index] = Control::Table(Box::new(projected));
        let section = &self.document.sections[section_index];
        let Control::Table(source) = &section.paragraphs[para].controls[control_index] else {
            return None;
        };
        let Control::Table(table) = &local_host.controls[control_index] else {
            return None;
        };
        let overlay = Arc::new(
            self.render_normalization
                .overlay
                .for_row_band(source, table, base)?,
        );
        let mut local: Vec<Paragraph> = section.paragraphs.get(prefix.clone())?.to_vec();
        let host_local_index = local.len();
        local.push(local_host.clone());
        local.extend(section.paragraphs.get(suffix.clone())?.iter().cloned());
        let composed: Vec<_> = self.composed[section_index]
            .get(prefix.start..suffix.end.max(para + 1))?
            .to_vec();
        if composed.len() != local.len() {
            return None;
        }
        let def = &section.section_def;
        let column = Self::find_initial_column_def(&section.paragraphs);
        let profile = self.effective_layout_profile();
        if profile.session_edited() {
            return None;
        }
        let _tabs = self
            .styles
            .section_tab_scope(def.default_tab_spacing, self.dpi);
        let _split_cell = crate::renderer::layout::split_cell_doc_scope(self.split_cell_doc_id);
        let measurer = HeightMeasurer::new(self.dpi)
            .with_stored_geometry_policy(profile.stored_geometry_policy())
            .with_native_hwp5(profile.hwp5_stored_pagination_layout())
            .with_hwpx_stored_layout(profile.hwpx_stored_layout())
            .with_hwp5_origin_hwpx(profile.hwp5_origin_hwpx())
            .with_session_edited(profile.session_edited())
            .with_render_normalization(overlay.clone())
            .with_cell_compose_memo(Some(self.cell_compose_memo.clone()))
            .with_measure_frame_memo(Some(self.measure_frame_memo.clone()));
        measurer.set_section_column_spacing_hu(i32::from(def.column_spacing));
        let local_table = match &local[host_local_index].controls[control_index] {
            Control::Table(t) => t,
            _ => return None,
        };
        let measured =
            measurer.measure_table(local_table, host_local_index, control_index, &self.styles);
        let engine = TypesetEngine::new_with_render_normalization(self.dpi, overlay.clone())
            .with_section_column_spacing_hu(i32::from(def.column_spacing))
            .with_cell_compose_memo(Some(self.cell_compose_memo.clone()))
            .with_paragraph_format_memo(Some(self.paragraph_format_memo.clone()));
        let no_breaks = Default::default();
        let input = SectionTypesetInput {
            paragraphs: &local,
            composed: &composed,
            styles: &self.styles,
            page_def: &def.page_def,
            column_def: &column,
            section_index,
            measured_tables: std::slice::from_ref(&measured),
            hide_empty_line: def.hide_empty_line,
            profile,
            // 행 창 대상 구역은 HWP3 원본 보정이 없는 구역뿐이다(`classify_flow_section`).
            skip_spacing_before_prededuct: false,
            hwp3_origin_page_tolerance: false,
            footnote_shape: Some(&def.footnote_shape),
            endnote_shape: Some(&def.endnote_shape),
            force_break_before: &no_breaks,
            endnote_deferral: EndnoteDeferral::None,
        };
        let mut job = engine.begin_section(&input);
        if let Some(start) = initial_cut {
            engine.resume_section_table_cut(&mut job, host_local_index, control_index, &start.cut, start.height);
        }
        engine.step_section(&mut job, &input, usize::MAX, usize::MAX);
        let result = engine.finish_section(job, &input);
        ordinary(&result).then_some((result, measured, local_host, overlay))
    }

    /// 앞 끝 — 표 첫 쪽(앞 문단과 같은 쪽)부터 다시 조판한다(모듈 설명).
    pub(super) fn measure_head_band(&mut self, seed: &RowTail) -> Option<Band> {
        let (section_index, para, control_index) = (seed.section, seed.para, seed.control);
        if para == 0 {
            return None;
        }
        let pages = &self.pagination[section_index].pages;
        let first_page = seed.page;
        let first_pure = pages
            .iter()
            .position(|p| fragment(p, para, control_index).is_some())?;
        if first_page >= first_pure || first_page > HEAD_MAX_FIRST_PAGE {
            return None;
        }
        // 편집한 쪽 뒤로 몇 쪽 — 그 쪽의 끝 행까지 투영한다(투영 끝 근처는 버린다).
        let target = seed.focus_end.max(first_pure) + HEAD_PAGES_AFTER_EDIT;
        let (_, ahead_end) = fragment(pages.get(target)?, para, control_index)?;
        let Control::Table(table) =
            &self.document.sections[section_index].paragraphs[para].controls[control_index]
        else {
            return None;
        };
        let rows = usize::from(table.row_count);
        let mut end = (ahead_end + 2).min(rows);
        if end >= rows {
            return None;
        }
        // 투영 끝이 세로 병합을 자르지 않게(`measure_band` 와 같은 확장)
        loop {
            let mut last = end;
            for col in 0..table.col_count {
                let right = table.cell_index_at((end - 1) as u16, col)?;
                last = last.max(
                    usize::from(table.cells[right].row) + usize::from(table.cells[right].row_span),
                );
            }
            if last == end {
                break;
            }
            end = last;
        }
        if end >= rows {
            return None;
        }
        let (result, measured, host, overlay) = self.typeset_local_band_section(
            section_index,
            para,
            control_index,
            0..end,
            0..para,
            para + 1..para + 1,
            None,
        )?;
        let old = &self.pagination[section_index];
        // 표 첫 쪽 앞(앞 문단만의 쪽)과 표 첫 쪽의 앞 문단 항목은 지난 조판과 같아야 한다.
        if result.pages.len() <= target {
            return None;
        }
        for k in 0..=first_page {
            let (new, prev) = (&result.pages[k].column_contents[0], &old.pages.get(k)?.column_contents[0]);
            let new_items: Vec<&PageItem> = new.items.iter().filter(|i| i.para_index() < para).collect();
            let old_items: Vec<&PageItem> = prev.items.iter().filter(|i| i.para_index() < para).collect();
            if new_items.len() != old_items.len()
                || !new_items.iter().zip(&old_items).all(|(a, b)| a.matches_with_offset(b, 0))
            {
                return None;
            }
        }
        if !same_paragraph_records(&result, old, 0, |i| i < para) {
            return None;
        }
        // 이음매 후보: 편집한 쪽 다음의 표만 담긴 쪽(투영 끝 근처 두 쪽은 잘린 표라 쓰지 않는다)
        let split = (first_pure.max(seed.focus_end + 1)..result.pages.len().saturating_sub(2))
            .find(|&k| plain_start(&result.pages[k], para, control_index).is_some())?;
        let next = plain_start(&result.pages[split], para, control_index)?;
        let source_heights = old
            .pages
            .get(first_page)
            .and(self.measured_sections[section_index].tables.iter().find(|m| {
                m.para_index == para && m.control_index == control_index
            }))?
            .row_heights
            .clone();
        let mut band_pages: Vec<PageContent> = result.pages[first_page..split].to_vec();
        for page in &mut band_pages {
            for item in &mut page.column_contents[0].items {
                if matches!(item, PageItem::PartialTable { para_index, control_index: c, .. }
                    if *para_index == para && *c == control_index)
                {
                    widen_fragment_heights(item, &source_heights, 0)?;
                }
            }
        }
        Some(Band {
            page: None,
            pages: band_pages,
            next: Some(RowStart {
                continuation: true,
                ..next
            }),
            base: 0,
            first_cell: 0,
            measured,
            host,
            overlay,
        })
    }

    /// 뒤 끝 — 표 끝 행 + 뒤 문단을 새 구역의 첫 쪽부터 조판한다(모듈 설명). `measure_band` 가 표를 끝까지 냈을 때 부른다.
    pub(super) fn measure_tail_band(&mut self, seed: &RowTail) -> Option<Band> {
        let (section_index, para, control_index) = (seed.section, seed.para, seed.control);
        let count = self.document.sections[section_index].paragraphs.len();
        if para + 1 >= count {
            return None;
        }
        // 시작 쪽은 행 경계에서 깨끗하게 이어지는 표 조각으로 시작해야 한다(조각 안 컷·남은 행 높이 없이). 지난 조판의 이 쪽은
        // 뒤쪽 이어 가기(`row_tail`)에서는 아직 옛 시작을 가질 수 있다 — 그 쪽부터 끝까지 모두 새로 낸다.
        // 씨앗 쪽이 행 안에서 이어지면(긴 칸이 쪽을 넘음) 그 앞의 표만 담긴 쪽 가운데 깨끗한 시작을 찾는다 — 그 앞쪽은
        // 이미 지금 상태다(편집 앞이거나 이어 가기가 이미 발행한 쪽).
        let clean = |s: &RowStart| s.continuation && s.cut.is_empty() && s.height.is_none();
        let pages = &self.pagination[section_index].pages;
        if seed.page >= pages.len() {
            return None;
        }
        // [hwpx-cowork] 열 편집이 낸 행 창의 실제 컷은 이전 표 조각 조판에서 이미 검증됐다.
        // 깨끗한 행 시작이 수백 쪽 동안 없어도 뒤 문단만 같은 단에 이어 붙인다.
        let resume_cut = seed.columns_changed && !clean(&seed.start) && seed.start.continuation
            && self.row_tail.as_ref().is_some_and(|j| j.page == seed.page && j.start == seed.start);
        let (start_page, start) = if clean(&seed.start) || resume_cut {
            (seed.page, seed.start.clone())
        } else {
            (1..=TAIL_MAX_BACK_PAGES)
                .filter_map(|back| seed.page.checked_sub(back))
                .find_map(|p| {
                    plain_start(&pages[p], para, control_index)
                        .filter(|s| clean(s))
                        .map(|s| (p, s))
                })?
        };
        let start = &start;
        let host = &self.document.sections[section_index].paragraphs[para];
        // 새 구역 첫 쪽 맨 위의 표 시작이 이어지는 쪽 맨 위와 같은 자리가 되도록, 문단 위 간격이 없는 표 문단만.
        if self
            .document
            .doc_info
            .para_shapes
            .get(host.para_shape_id as usize)
            .is_none_or(|s| s.spacing_before != 0)
        {
            return None;
        }
        let Control::Table(table) = &host.controls[control_index] else {
            return None;
        };
        let rows = usize::from(table.row_count);
        let base = start.row;
        if base == 0 || base >= rows {
            return None;
        }
        let first_cell = table.cells.partition_point(|c| usize::from(c.row) < base);
        let Some((result, measured, local_host, overlay)) = self.typeset_local_band_section(
            section_index,
            para,
            control_index,
            base..rows,
            para..para,
            para + 1..count,
            resume_cut.then_some(start),
        ) else {
            return None;
        };
        let old = &self.pagination[section_index];
        if !same_paragraph_records(&result, old, para, |i| i > para) {
            return None;
        }
        let source_heights = self.measured_sections[section_index]
            .tables
            .iter()
            .find(|m| m.para_index == para && m.control_index == control_index)?
            .row_heights
            .clone();
        let mut pages: Vec<PageContent> = Vec::with_capacity(result.pages.len());
        for (i, page) in result.pages.into_iter().enumerate() {
            let mut page = page.into_shifted(para as i32);
            for item in &mut page.column_contents[0].items {
                if let PageItem::PartialTable {
                    para_index,
                    control_index: c,
                    ..
                } = item
                {
                    if *para_index != para || *c != control_index {
                        return None;
                    }
                    shift_fragment(item, base as isize, first_cell as isize)?;
                    widen_fragment_heights(item, &source_heights, base)?;
                }
            }
            if i == 0 {
                // 새 구역의 첫 조각은 표의 시작으로 조판됐다 — 원래 쪽에서는 이어지는 조각이다.
                let first = page.column_contents[0].items.first_mut()?;
                match first {
                    PageItem::PartialTable {
                        para_index,
                        start_row,
                        is_continuation,
                        start_cut,
                        start_row_height_override,
                        ..
                    } if *para_index == para && *start_row == base && if resume_cut {
                        *is_continuation && *start_cut == start.cut && *start_row_height_override == start.height
                    } else { start_cut.is_empty() } => {
                        *is_continuation = true;
                    }
                    _ => return None,
                }
            }
            pages.push(page);
        }
        if pages.is_empty() {
            return None;
        }
        Some(Band {
            page: Some(start_page),
            pages,
            next: None,
            base,
            first_cell,
            measured,
            host: local_host,
            overlay,
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::document_core::DocumentCore;

    /// 표 앞에 문단 8개, 2,400행 × 4열 표, 표 뒤에 문단 하나인 76쪽 합성 시험지(`benchmarks/typing-latency/06_*`).
    fn fixture() -> Vec<u8> {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../benchmarks/typing-latency");
        let path = std::fs::read_dir(&dir)
            .unwrap_or_else(|e| panic!("시험지 폴더 {}: {e}", dir.display()))
            .filter_map(Result::ok)
            .map(|e| e.path())
            .find(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("06_")))
            .expect("06 시험지");
        std::fs::read(path).expect("06 시험지 읽기")
    }

    fn canonical(core: &DocumentCore) -> String {
        core.pagination
            .iter()
            .map(|section| {
                format!(
                    "{:?}",
                    section
                        .pages
                        .iter()
                        .map(|p| (p.page_number, p.column_contents.iter().map(|c| format!("{:?}", c.items)).collect::<Vec<_>>()))
                        .collect::<Vec<_>>()
                )
            })
            .collect()
    }

    fn table_para(core: &DocumentCore) -> usize {
        core.document.sections[0]
            .paragraphs
            .iter()
            .position(|p| p.controls.iter().any(|c| matches!(c, crate::model::control::Control::Table(_))))
            .expect("표 문단")
    }

    /// 편집기 차례: 칸 글 넣기(쪽 나눔 미룸) → 줄 수가 바뀌면 재개형 쪽 나눔, 안 되면 동기 마무리 → 쉬는 동안 뒤쪽 잇기.
    fn type_in(core: &mut DocumentCore, para: usize, cell: usize, n: usize) {
        for _ in 0..n {
            let len = core.document.sections[0].paragraphs[para].controls.iter().find_map(|c| match c {
                crate::model::control::Control::Table(t) => Some(t.cells[cell].paragraphs[0].text.chars().count()),
                _ => None,
            }).unwrap();
            let r = core
                .insert_text_in_cell_native_deferred_pagination(0, para, 0, cell, 0, len, "가")
                .expect("칸 글 넣기");
            if r.contains("\"cellFlowChanged\":true") {
                let begin = core.begin_deferred_pagination(1);
                if begin.state == crate::document_core::DeferredPaginationJobState::Pending {
                    core.flush_deferred_pagination();
                } else if begin.state == crate::document_core::DeferredPaginationJobState::Fallback {
                    core.flush_deferred_pagination();
                }
            }
            while core.typeset_tail_pending() {
                core.step_typeset_tail(8.0);
            }
        }
    }

    /// [hwpx-cowork] 2026-11-28 표 앞뒤에 문단이 있는 구역: 표 첫 쪽·가운데·끝 쪽 칸의 줄이 늘고 줄어 쪽이 끝까지 밀려도
    /// 행 창(앞 끝·뒤 끝 포함)으로 끝나고, 쪽 나눔이 뒤쪽 미루기를 끈 문서(편집마다 전체 쪽 나눔)와 같다.
    #[test]
    fn table_with_surrounding_paragraphs_uses_row_windows_with_identical_pages() {
        let bytes = fixture();
        let mut direct = DocumentCore::from_bytes(&bytes).unwrap();
        let mut windowed = DocumentCore::from_bytes(&bytes).unwrap();
        windowed.set_typeset_tail_deferral(true);
        let para = table_para(&windowed);
        assert!(para > 0, "표 앞에 문단이 있어야 한다");
        let pages = windowed.page_count();
        assert!(pages > 50, "여러 쪽짜리 표: {pages}");
        let full_before = windowed.typeset_resume.full.get();
        // 표 첫 쪽(0행) · 가운데 · 표 끝 쪽(마지막 몇 행): 줄이 여러 번 늘도록 넣는다.
        let rows = 2400usize;
        for row in [1usize, rows / 2, rows - 3] {
            let cell = row * 4 + 1;
            type_in(&mut direct, para, cell, 40);
            type_in(&mut windowed, para, cell, 40);
            assert_eq!(canonical(&windowed), canonical(&direct), "{row}행 늘이기 뒤 쪽 나눔");
        }
        assert!(windowed.typeset_resume.table_windows.get() > 0, "행 창을 써야 한다");
        assert_eq!(
            windowed.typeset_resume.full.get(),
            full_before,
            "구역 전체 쪽 나눔으로 물러나지 않아야 한다"
        );
        windowed.flush_deferred_pagination();
        direct.flush_deferred_pagination();
        assert_eq!(canonical(&windowed), canonical(&direct));
    }

    //
    // 가운데 행의 편집에서 전체 쪽 나눔으로 돌아가거나 표에 곧바로 진입하면 검출한다.
    #[test]
    fn table_edit_uses_hangul_column_and_table_piece() {
        let mut core = DocumentCore::from_bytes(&fixture()).unwrap();
        core.set_typeset_tail_deferral(true);
        let para = table_para(&core);
        let table = core.get_table_mut(0, para, 0).unwrap();
        let row = table.row_count / 2;
        let mut updates = Vec::new();
        for (r, delta) in [(row, 300), (row + 1, -300)] {
            for col in 0..table.col_count {
                let cell = table.cell_index_at(r, col).unwrap();
                updates.push(serde_json::json!({"cellIdx":cell,"heightDelta":delta}));
            }
        }
        let full = core.typeset_resume.full.get();
        let windows = core.typeset_resume.table_windows.get();
        crate::renderer::layout_trace_log::start();
        let result = core.resize_table_cells_native(0, para, 0, &serde_json::to_string(&updates).unwrap());
        let events = crate::renderer::layout_trace_log::finish();
        result.unwrap();
        assert!(core.typeset_resume.table_windows.get() > windows);
        assert_eq!(core.typeset_resume.full.get(), full);
        assert!(!events.iter().any(|e| e.detail == "column.legacy_entry.table_window"), "direct table entry");
        assert!(events.iter().any(|e| e.detail == "table.table.block_entry"), "canonical anchor placement");
        let stages: Vec<_> = events.iter().filter(|e| e.op == "tableRoute").map(|e| e.detail.as_str()).collect();
        assert!(stages.starts_with(&["page", "column", "fill", "piece", "fragment"]), "{stages:?}");
        assert!(stages.len() >= 9 && stages[5..].chunks(4).all(|s| s == ["page", "column", "fill", "fragment"]), "{stages:?}");

        // [hwpx-cowork] 표 조각 조판이 내는 행·칸 배치는 쪽을 그릴 때 원본 표 주소로 읽는다.
        // 같은 편집을 전체 쪽 나눔으로 적용해 문단 소유자·조각 차례·칸 컷과 높이를 모두 견준다.
        let mut full_layout = DocumentCore::from_bytes(&fixture()).unwrap();
        full_layout.set_typeset_tail_deferral(false);
        full_layout.resize_table_cells_native(0, para, 0, &serde_json::to_string(&updates).unwrap()).unwrap();
        while core.typeset_tail_pending() { core.step_typeset_tail(8.0); }
        assert_equal_source_fragments(&core, &full_layout, para);
    }

    fn assert_equal_source_fragments(core: &DocumentCore, full_layout: &DocumentCore, para: usize) {
        let fragments = |doc: &DocumentCore| {
            doc.pagination[0].pages.iter().map(|p| {
                p.column_contents.iter().flat_map(|c| c.placement_records.get(&(para, 0)))
                    .filter_map(|record| record.fragment.clone()).collect::<Vec<_>>()
            }).collect::<Vec<_>>()
        };
        let expected = fragments(full_layout);
        assert!(expected.iter().flatten().count() > 2);
        let actual = fragments(core);
        assert_eq!(actual.len(), expected.len());
        for (page, (got, want)) in actual.iter().zip(&expected).enumerate() {
            assert!(got == want, "쪽 {page} 원본 표 조각 기록: {:?} / {:?}",
                got.first().map(|f| (f.index, f.start_row, f.end_row)),
                want.first().map(|f| (f.index, f.start_row, f.end_row)));
        }
    }

    // [hwpx-cowork] 표 조각 조판의 행·칸 배치 기록은 표를 편집한 뒤에도 원본 칸을
    // 가리킨다. 변경점에서 멀리 떨어져 재사용된 쪽까지 동기 조판과 대조한다.
    #[test]
    fn structural_table_edit_retains_source_fragment_addresses() {
        let bytes = fixture();
        for operation in ["insert", "delete", "merge"] {
            let mut edit = DocumentCore::from_bytes(&bytes).unwrap();
            let mut sync = DocumentCore::from_bytes(&bytes).unwrap();
            edit.set_typeset_tail_deferral(true);
            sync.set_typeset_tail_deferral(false);
            let para = table_para(&edit);
            let row = edit.get_table_mut(0, para, 0).unwrap().row_count / 2;
            for doc in [&mut edit, &mut sync] {
                match operation {
                    "insert" => doc.insert_table_row_native(0, para, 0, row, true),
                    "delete" => doc.delete_table_row_native(0, para, 0, row),
                    _ => doc.merge_table_cells_native(0, para, 0, row, 0, row, 1),
                }.unwrap();
                while doc.typeset_tail_pending() { doc.step_typeset_tail(8.0); }
            }
            assert!(edit.typeset_resume.table_windows.get() > 0, "{operation}");
            assert_equal_source_fragments(&edit, &sync, para);
        }
    }

    // [hwpx-cowork] 열을 고친 뒤 유휴 콜백 전에 먼 칸을 읽고 다음 열을 고쳐도 한/글 조각의
    // 원문 행·칸 주소와 다음 입력을 마친 뒤 모든 쪽의 배치 기록이 정규 조판과 같아야 한다.
    #[test]
    fn column_edit_and_next_key_keep_canonical_fragment_records() {
        let bytes = fixture();
        let mut edit = DocumentCore::from_bytes(&bytes).unwrap();
        let mut sync = DocumentCore::from_bytes(&bytes).unwrap();
        edit.set_typeset_tail_deferral(true);
        sync.set_typeset_tail_deferral(false);
        let para = table_para(&edit);
        let full = edit.typeset_resume.full.get();
        for doc in [&mut edit, &mut sync] {
            doc.insert_table_column_native(0, para, 0, 0, true).unwrap();
            let table = doc.get_table_mut(0, para, 0).unwrap();
            let cell = table.cell_index_at(table.row_count / 2, 1).unwrap();
            doc.prepare_cell_geometry_at(0, para, 0, cell, 0, 0);
            doc.insert_text_in_cell_native(0, para, 0, cell, 0, 0, "Q").unwrap();
            doc.delete_table_column_native(0, para, 0, 0).unwrap();
            let middle_page = doc.page_count() / 2;
            doc.prepare_format_page(middle_page);
        }
        assert_eq!(edit.typeset_resume.full.get(), full);
        assert!(edit.typeset_tail_pending());
        while edit.typeset_tail_pending() { edit.step_typeset_tail(8.0); }
        assert_equal_source_fragments(&edit, &sync, para);
    }

    // [hwpx-cowork] 표 조각 조판의 행 안 컷을 마지막 구역 창에도 그대로 넘긴다.
    // 독립된 동기 조판과 뒤 본문까지 대조하고, 행 시작이 없는 긴 연속 구간에서
    // 전체 조판으로 물러나면 검출한다. 합성 입력의 동치 계약이며 한/글 실측값은 아니다.
    #[test]
    fn irregular_column_edit_resumes_partial_rows_and_preserves_following_text() {
        use crate::model::control::Control;
        let bytes = fixture();
        let mut edit = DocumentCore::from_bytes(&bytes).unwrap();
        let mut sync = DocumentCore::from_bytes(&bytes).unwrap();
        let para = table_para(&edit);
        for doc in [&mut edit, &mut sync] {
            let table = doc.get_table_mut(0, para, 0).unwrap();
            let mut total = 0;
            for row in 0..usize::from(table.row_count) {
                let height = 1850 + (row as u32 * 173) % 3001;
                total += height;
                for col in 0..table.col_count {
                    let cell = table.cell_index_at(row as u16, col).unwrap();
                    let cell = &mut table.cells[cell];
                    cell.height = height;
                    let p = &mut cell.paragraphs[0];
                    p.text = "가나다 ABC ".repeat(1 + (row + 5 * usize::from(col)) % 8);
                    p.char_offsets = (0..p.text.chars().count() as u32).collect();
                    p.line_segs.clear();
                }
            }
            table.common.height = total;
            doc.invalidate_layout_memos();
            doc.recompose_section(0);
            doc.paginate();
        }
        edit.set_typeset_tail_deferral(true);
        sync.set_typeset_tail_deferral(false);
        let full = edit.typeset_resume.full.get();
        for doc in [&mut edit, &mut sync] {
            doc.delete_table_column_native(0, para, 0, 0).unwrap();
            let Control::Table(table) = &doc.document.sections[0].paragraphs[para].controls[0] else {
                panic!("표 문단");
            };
            let cell = table.cell_index_at(table.row_count / 2, 1).unwrap();
            doc.prepare_cell_geometry_at(0, para, 0, cell, 0, 0);
        }
        let mut partial_tail = false;
        while edit.typeset_tail_pending() {
            if let Some(job) = &edit.row_tail {
                partial_tail |= job.start.continuation && !job.start.cut.is_empty();
            }
            edit.step_typeset_tail(8.0);
        }
        assert!(partial_tail, "행 안 컷에서 이어 가는 사례여야 한다");
        assert_eq!(edit.typeset_resume.full.get(), full, "뒤 본문 때문에 전체 조판으로 돌아가면 안 된다");
        assert_eq!(canonical(&edit), canonical(&sync), "표 뒤 본문까지 쪽 항목이 같아야 한다");
        assert_equal_source_fragments(&edit, &sync, para);
    }

}
