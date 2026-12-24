//! [hwpx-cowork] 2026-11-29 큰 표 하나뿐인 구역의 점진 열기 — 행 창과 같은 투영(`project_table`)으로 표 행 일부만 재고 짠다.
//!
//! 표 문단 하나가 구역 전체인 문서(1,000쪽 넘는 표)는 문단 단위 점진 열기(`progressive_open`)로는 그 문단 하나를 끝내야
//! 첫 쪽이 보였다(표 전체 측정 + 표 전체 쪽 나눔 — 2,002쪽 표 9.6초). 독립 행 표(`independent_rows`)의 행 경계는 그 행까지의
//! 행만으로 정해지므로(행 창과 같은 근거), 첫 행들만 투영해 재고 짠 앞쪽 쪽은 전체 조판의 앞쪽 쪽과 같다. 나머지 행은 쉬는
//! 동안 같은 투영으로 조금씩 재어 표 측정을 잇고(`append_open_band`), 다 재면 재개형 표 쪽 나눔(`begin_resumable_table_pagination`
//! — 미룬 쪽 나눔과 같은 조판기)으로 조각씩 짠다. 끝낸 결과는 점진 열기의 완료 길(`progressive_open_completed`)로 넘긴다.
use super::{independently_measured_rows, project_table};
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::height_measurer::{HeightMeasurer, MeasuredSection};
use crate::renderer::pagination::PaginationResult;
use crate::renderer::render_normalization::RenderNormalizationOverlay;
use crate::renderer::typeset::TypesetEngine;
use std::ops::Range;
use std::sync::Arc;

pub(crate) struct OpenBand {
    pub(crate) measured: MeasuredSection,
    pub(crate) result: Option<PaginationResult>,
}

impl DocumentCore {
    /// 행 단위 점진 열기 대상: 구역 하나·문단 하나(재개형 표 쪽 나눔이 받는 꼴)·행마다 따로 재는 표·캡션 없음. (표 컨트롤 번호, 행 수).
    pub(crate) fn table_open_target(&self) -> Option<(usize, usize)> {
        if self.document.sections.len() != 1 || self.styles.flow_options.extend_header_footer {
            return None;
        }
        let profile = self.effective_layout_profile();
        if profile.session_edited() {
            return None;
        }
        let paragraphs = self.section_render_paragraphs(0);
        if paragraphs.len() != 1 {
            return None;
        }
        let control = paragraphs[0].controls.iter().position(|c| matches!(c, Control::Table(_)))?;
        let column = Self::find_initial_column_def(paragraphs);
        if !TypesetEngine::resumable_table_pagination_shape_supported(paragraphs, &column, 0, control) {
            return None;
        }
        let Control::Table(table) = &paragraphs[0].controls[control] else {
            return None;
        };
        (independently_measured_rows(table) && table.caption.is_none()).then_some((control, usize::from(table.row_count)))
    }

    /// 표를 품은 문단(조판이 읽는 정규화본 또는 원본)을 표 칸 벡터 없이 복제한다 — 큰 표를 걸음마다 통째로 복제하지 않는다.
    fn clone_open_host(&mut self, control: usize) -> Paragraph {
        fn swap_clone(host: &mut Paragraph, control: usize) -> Paragraph {
            let original = std::mem::replace(&mut host.controls[control], Control::Table(Box::default()));
            let local = host.clone();
            host.controls[control] = original;
            local
        }
        let revision = self.render_normalization.section_revisions.first().copied().unwrap_or(0);
        match self.render_normalization.sections.first_mut().and_then(|s| s.as_mut()) {
            Some(entry) if entry.source_revision == revision => match Arc::get_mut(&mut entry.paragraphs) {
                Some(paragraphs) => swap_clone(&mut paragraphs[0], control),
                None => entry.paragraphs[0].clone(),
            },
            _ => swap_clone(&mut self.document.sections[0].paragraphs[0], control),
        }
    }

    /// 표 행 `rows` 만 담은 표 문단(행 창과 같은 투영)을 잰다. `typeset` 이면 그 문단만의 구역으로 쪽까지 짠다.
    pub(crate) fn measure_table_open_band(&mut self, control: usize, rows: Range<usize>, typeset: bool) -> Option<OpenBand> {
        let base = rows.start;
        // 복제할 문단에서 원본의 전체 칸 벡터를 빼고 복제한다(`measure_band` 와 같다).
        let mut local = self.clone_open_host(control);
        let paragraphs = self.section_render_paragraphs(0);
        let Control::Table(source) = &paragraphs[0].controls[control] else {
            return None;
        };
        local.controls[control] = Control::Table(Box::new(project_table(source, rows)?));
        let Control::Table(table) = &local.controls[control] else {
            return None;
        };
        let overlay = Arc::new(self.render_normalization.overlay.for_row_band(source, table, base)?);
        let composed = self.section_render_composed(0).get(..1)?;
        let def = &self.document.sections[0].section_def;
        let column = Self::find_initial_column_def(paragraphs);
        let profile = self.effective_layout_profile();
        let hwp3_origin_flow_spacing_before =
            crate::document_core::queries::rendering::uses_hwp3_origin_flow_spacing_before(&self.document);
        let _tabs = self.styles.section_tab_scope(def.default_tab_spacing, self.dpi);
        let _split_cell = crate::renderer::layout::split_cell_doc_scope(self.split_cell_doc_id);
        let local_slice = std::slice::from_ref(&local);
        let measured = self.measure_window_section(0, local_slice, composed, Arc::clone(&overlay));
        if !typeset {
            return Some(OpenBand { measured, result: None });
        }
        let engine = TypesetEngine::new_with_render_normalization(self.dpi, Arc::clone(&overlay))
            .with_section_column_spacing_hu(i32::from(def.column_spacing))
            .with_cell_compose_memo(Some(Arc::clone(&self.cell_compose_memo)))
            .with_paragraph_format_memo(Some(Arc::clone(&self.paragraph_format_memo)));
        let mut job = engine.begin_resumable_table_pagination(
            local_slice,
            composed,
            &self.styles,
            def, // [hwpx-cowork] 쪽·단 고리가 원래 구역의 주석·쪽 설정을 함께 받는다.
            &column,
            0,
            &measured.tables,
            profile,
            hwp3_origin_flow_spacing_before,
            crate::document_core::queries::rendering::uses_hwp3_origin_page_tolerance(&self.document),
            0,
            control,
            usize::MAX,
        )?;
        let measured_table = measured.tables.first()?;
        while !engine
            .step_resumable_table_pagination(&mut job, &local, local_slice, table, measured_table, &self.styles, usize::MAX)
            .complete
        {}
        let result = engine.finish_resumable_table_pagination(job, local_slice, 0)?;
        Some(OpenBand { measured, result: Some(result) })
    }

    /// 구역 0 의 문단들을 구역 쪽 나눔(`paginate_with_storage`)과 같은 측정기 설정으로 잰다 — 정규화 덮개만 받은 것.
    pub(super) fn measure_window_section(
        &self,
        section: usize,
        paragraphs: &[Paragraph],
        composed: &[crate::renderer::composer::ComposedParagraph],
        overlay: Arc<RenderNormalizationOverlay>,
    ) -> MeasuredSection {
        // [hwpx-cowork] 열 구조 편집과 점진 열기가 같은 구역의 여백·단·측정기를 사용한다.
        let def = &self.document.sections[section].section_def;
        let column = Self::find_initial_column_def(self.section_render_paragraphs(section));
        let profile = self.effective_layout_profile();
        let measurer = HeightMeasurer::new(self.dpi)
            .with_hwp3_variant(profile.hwp3_layout())
            .with_stored_geometry_policy(profile.stored_geometry_policy())
            .with_native_hwp5(profile.hwp5_stored_pagination_layout())
            .with_hwpx_stored_layout(profile.hwpx_stored_layout())
            .with_hwp5_origin_hwpx(profile.hwp5_origin_hwpx())
            .with_session_edited(profile.session_edited())
            .with_hwp3_origin_flow_spacing_before(
                crate::document_core::queries::rendering::uses_hwp3_origin_flow_spacing_before(&self.document),
            )
            .with_render_normalization(overlay)
            .with_cell_compose_memo(Some(Arc::clone(&self.cell_compose_memo)))
            .with_measure_frame_memo(Some(Arc::clone(&self.measure_frame_memo)));
        measurer.set_section_column_spacing_hu(i32::from(def.column_spacing));
        // [hwpx-cowork] 2026-12-23 구역 전체를 잴 때만 — 행 띠를 떼어 낸 사본은 나뉘는 표 하나뿐이고 새 길의 글자처럼 표가 아니다.
        if std::ptr::eq(paragraphs, self.section_render_paragraphs(section)) {
            measurer.set_record_tables(self.record_tables(section));
        }
        let layout = crate::renderer::page_layout::PageLayoutInfo::from_page_def(&def.page_def, &column, self.dpi);
        let width = layout.column_areas.first().map_or(layout.body_area.width, |a| a.width);
        measurer.measure_section(paragraphs, composed, &self.styles, Some(width))
    }

    /// 검증 모드(`setLayoutMemoVerify`): 이어 붙인 측정을 구역 전체를 한 번에 잰 측정과 견준다. 다르면 (설명, 전체 측정).
    pub(crate) fn verify_open_measure(&self, acc: &MeasuredSection) -> Option<(String, MeasuredSection)> {
        let _tabs = self.styles.section_tab_scope(self.document.sections[0].section_def.default_tab_spacing, self.dpi);
        let _split_cell = crate::renderer::layout::split_cell_doc_scope(self.split_cell_doc_id);
        let full = self.measure_window_section(
            0,
            self.section_render_paragraphs(0),
            self.section_render_composed(0),
            Arc::clone(&self.render_normalization.overlay),
        );
        let (a, b) = (format!("{:?}", acc.tables), format!("{:?}", full.tables));
        if a == b {
            return None;
        }
        let at = a.bytes().zip(b.bytes()).position(|(x, y)| x != y).unwrap_or(a.len().min(b.len()));
        let lo = at.saturating_sub(80);
        let clip = |t: &str| t.get(lo..(at + 80).min(t.len())).unwrap_or("").to_string();
        Some((format!("table open measure: {} | {}", clip(&a), clip(&b)), full))
    }
}

/// [hwpx-cowork] 2026-11-29 행 `base..` 를 투영해 잰 표 측정을 앞 행들의 측정 뒤에 잇는다(독립 행 — 행마다 높이는 그 행만으로
/// 정해진다. 누적 높이·전체 높이는 `MeasuredTable` 의 정의대로 다시 쌓는다). 잇지 못하는 꼴이면 false(종전 전체 측정으로).
pub(crate) fn append_open_band(acc: &mut MeasuredSection, band: &MeasuredSection, base: usize) -> bool {
    let (Some(all), Some(part)) = (acc.tables.first_mut(), band.tables.first()) else {
        return false;
    };
    if part.row_heights.is_empty()
        || all.row_heights.len() != base
        || all.cumulative_heights.len() != all.row_heights.len() + 1
        || !all.fragment_block_frames.is_empty()
        || !part.fragment_block_frames.is_empty()
        || all.row_frame_heights.is_some() != part.row_frame_heights.is_some()
        || all.baseline_row_heights.is_some() != part.baseline_row_heights.is_some()
        || (all.row_block_start.is_empty()) != (part.row_block_start.is_empty())
        || (all.row_block_end.is_empty()) != (part.row_block_end.is_empty())
        || all.cell_spacing != part.cell_spacing
    {
        return false;
    }
    let start = all.row_heights.len();
    all.row_heights.extend_from_slice(&part.row_heights);
    if let (Some(a), Some(b)) = (&mut all.row_frame_heights, &part.row_frame_heights) {
        a.extend_from_slice(b);
    }
    if let (Some(a), Some(b)) = (&mut all.baseline_row_heights, &part.baseline_row_heights) {
        a.extend_from_slice(b);
    }
    all.row_block_start.extend(part.row_block_start.iter().map(|r| r + base));
    all.row_block_end.extend(part.row_block_end.iter().map(|r| r + base));
    all.cells.extend(part.cells.iter().cloned().map(|mut c| {
        c.row += base;
        c
    }));
    let before = *all.cumulative_heights.last().unwrap();
    for i in start..all.row_heights.len() {
        let next = all.cumulative_heights[i] + all.row_heights[i] + if i > 0 { all.cell_spacing } else { 0.0 };
        all.cumulative_heights.push(next);
    }
    all.total_height += *all.cumulative_heights.last().unwrap() - before;
    true
}
