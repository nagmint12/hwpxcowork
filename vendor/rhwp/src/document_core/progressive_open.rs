//! [hwpx-cowork] 초기 조판의 읽기 전용 미리보기. 2026-11-10: 여러 구역 문서는 첫 쪽 예산이 끝나는 구역에서
//! 멈춘다(앞 구역은 조판 끝, 뒤 구역은 dirty 로 남아 마무리 `paginate` 가 이어서 짠다).
//! 동일한 typesetter 상태를 이어가고 완료 결과는 기존 paginate 후처리에 넘긴다.
use super::DocumentCore;
use crate::error::HwpError;
use crate::model::page::ColumnDef;
use crate::renderer::pagination::EndnoteDeferral;
use crate::model::control::Control;
use crate::renderer::typeset::{SectionTypesetInput, SectionTypesetJob, TypesetEngine};
use std::collections::HashSet;

/// [hwpx-cowork] 2026-11-29 큰 표 하나뿐인 구역(구역 하나·문단 하나·독립 행 표)의 행 단위 점진 열기.
/// 첫 행들만 투영해 재고 짠 앞쪽 쪽을 미리 보기로 낸 뒤(`begin_table_progressive_open`), 쉬는 동안 남은 행을 같은 투영으로
/// 조금씩 재어 표 측정을 잇고(`table_window::append_open_band`), 다 재면 재개형 표 쪽 나눔으로 조각씩 짠다. 끝낸 결과는
/// 종전 점진 열기의 완료 길(`progressive_open_completed` → 구역 쪽 나눔의 후처리)로 넘긴다. 열기 중 편집·저장은 종전처럼 잠긴다.
pub(crate) struct TableOpen {
    pub(crate) section: usize,
    control: usize,
    rows: usize,
    measured_rows: usize,
    measured: crate::renderer::height_measurer::MeasuredSection,
    job: Option<crate::renderer::typeset::ResumableTablePaginationJob>,
    fragments: usize,
}

thread_local! {
    /// [hwpx-cowork] 2026-11-29 마지막 문서 열기의 단계별 시각(진단용 — `HwpDocument.lastOpenProfile`).
    static OPEN_PROFILE: std::cell::RefCell<Vec<(&'static str, f64)>> = const { std::cell::RefCell::new(Vec::new()) };
    static OPEN_PROFILE_ON: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// 열기 단계 표지. `reset` 이면 새 열기의 처음(그때부터 `open_mark_end` 까지만 적는다 — 편집의 쪽 나눔은 적지 않는다).
pub(crate) fn open_mark(name: &'static str, reset: bool) {
    if reset {
        OPEN_PROFILE_ON.with(|on| on.set(true));
    } else if !OPEN_PROFILE_ON.with(std::cell::Cell::get) {
        return;
    }
    let now = super::typeset_tail::now_ms();
    OPEN_PROFILE.with(|p| {
        let mut p = p.borrow_mut();
        if reset {
            p.clear();
        }
        p.push((name, now));
    });
}

/// 적기를 멈춘다.
pub(crate) fn open_mark_end(name: &'static str) {
    open_mark(name, false);
    OPEN_PROFILE_ON.with(|on| on.set(false));
}

/// 단계마다 걸린 ms(앞 표지부터) — JSON.
pub(crate) fn open_profile_json() -> String {
    OPEN_PROFILE.with(|p| {
        let p = p.borrow();
        let parts: Vec<String> = p
            .windows(2)
            .map(|w| format!("\"{}\":{:.1}", w[1].0, w[1].1 - w[0].1))
            .collect();
        format!("{{{}}}", parts.join(","))
    })
}

/// 한 단위에 재는 행 수·짜는 조각 수, 한 걸음의 시간(편집기는 한 프레임 8ms 안에서 걸음을 되풀이한다 — 걸음 하나는 그보다 짧게).
const OPEN_MEASURE_ROWS: usize = 16;
const OPEN_TYPESET_FRAGMENTS: usize = 1;
const OPEN_STEP_MS: f64 = 5.0;

impl TableOpen {
    /// 진행 단위(잰 행 + 짠 행 + 짠 조각)와 그 전체(늘 진행 이상). 편집기는 정수·단조 증가·전체 이하를 요구한다.
    fn units(&self) -> (usize, usize) {
        let typeset_row = self
            .job
            .as_ref()
            .and_then(crate::renderer::typeset::TypesetEngine::table_band_cursor)
            .map_or(0, |c| c.0)
            .min(self.rows);
        (self.measured_rows + typeset_row + self.fragments, 2 * self.rows + self.fragments + 1)
    }
}

pub(crate) struct ProgressiveOpenJob {
    pub typesetter: TypesetEngine,
    pub job: SectionTypesetJob,
    // [hwpx-cowork] 미리보기와 같은 조판 작업에서 수집한다. 완료할 때만 공개한다.
    pub checkpoints: Option<super::TypesetCheckpointStore>,
    /// 멈춘 구역.
    pub section_index: usize,
    pub config: ProgressiveOpenConfig,
}

pub(crate) struct ProgressiveOpenConfig {
    /// 문서 끝 미주 구역(마지막 아님): 미주 본문을 이 구역에서 그리지 않는다(`EndnoteDeferral::Suppress`).
    pub suppress_endnotes: bool,
    pub deferred_endnotes: Vec<crate::renderer::pagination::DeferredEndnote>, // [hwpx-cowork] 구역 사이 미주의 원본 번호와 내용 유지
    pub column_def: ColumnDef,
    pub skip_spacing_before_prededuct: bool,
    pub hwp3_origin_page_tolerance: bool,
    pub force_break_before: HashSet<usize>,
}

impl DocumentCore {
    /// 직렬화는 완주한 조판/저장 프레임만 소비한다. UI는 완료까지 저장을 잠근다.
    /// [hwpx-cowork] 2026-11-29 열기 조판이 아직 끝나지 않았다(문단 단위 작업 또는 행 단위 표 열기).
    pub(crate) fn progressive_open_pending(&self) -> bool {
        self.progressive_open_job.is_some() || self.progressive_table_open.is_some()
    }

    pub(crate) fn require_progressive_open_complete(&self) -> Result<(), HwpError> {
        if self.progressive_open_pending() {
            return Err(HwpError::RenderError("문서 조판 중입니다. 완료 후 저장하세요".to_string()));
        }
        Ok(())
    }
    pub(super) fn progressive_open_input<'a>(&'a self, section_index: usize, config: &'a ProgressiveOpenConfig) -> SectionTypesetInput<'a> {
        let section = &self.document.sections[section_index];
        let source_revision = self.render_normalization.section_revisions[section_index];
        let normalized = self.render_normalization.sections[section_index].as_ref()
            .filter(|section| section.source_revision == source_revision);
        SectionTypesetInput {
            paragraphs: normalized.map_or(section.paragraphs.as_slice(), |section| section.paragraphs.as_slice()),
            composed: normalized.map_or(self.composed[section_index].as_slice(), |section| section.composed.as_slice()),
            styles: &self.styles,
            page_def: &section.section_def.page_def,
            column_def: &config.column_def,
            section_index,
            measured_tables: &self.measured_tables[section_index],
            hide_empty_line: section.section_def.hide_empty_line,
            profile: self.effective_layout_profile(),
            skip_spacing_before_prededuct: config.skip_spacing_before_prededuct,
            hwp3_origin_page_tolerance: config.hwp3_origin_page_tolerance,
            footnote_shape: Some(&section.section_def.footnote_shape),
            endnote_shape: Some(&section.section_def.endnote_shape),
            force_break_before: &config.force_break_before,
            endnote_deferral: if !config.deferred_endnotes.is_empty() { EndnoteDeferral::RenderAll(&config.deferred_endnotes) } else if config.suppress_endnotes { EndnoteDeferral::Suppress } else { EndnoteDeferral::None },
        }
    }

    pub fn progressive_open_state_json(&self) -> String {
        let total: usize = self.document.sections.iter().map(|s| s.paragraphs.len()).sum();
        if let Some(open) = &self.progressive_table_open {
            // 문단 하나뿐이라 진행은 표 행·조각으로 센다(`TableOpen::units`).
            let (done, all) = open.units();
            return serde_json::json!({
                "state": "pending",
                "pageCount": self.page_count(),
                "processedParagraphs": done,
                "totalParagraphs": all,
            }).to_string();
        }
        if self.progressive_table_open_units > 0 && self.progressive_open_job.is_none() {
            let units = self.progressive_table_open_units;
            return serde_json::json!({
                "state": "complete",
                "pageCount": self.page_count(),
                "processedParagraphs": units,
                "totalParagraphs": units,
            }).to_string();
        }
        serde_json::json!({
            "state": if self.progressive_open_job.is_some() { "pending" } else { "complete" },
            "pageCount": self.page_count(),
            "processedParagraphs": self.progressive_open_job.as_ref().map_or(total, |p| p.job.processed_paragraphs()),
            "totalParagraphs": self.progressive_open_job.as_ref().map_or(total, |p| p.job.paragraph_count()),
        }).to_string()
    }

    /// 본문 문단 경계에서 중단한다. 단일 거대 표는 한 호출의 예산을 넘을 수 있다.
    pub fn step_progressive_open(&mut self, paragraph_budget: usize) -> String {
        if self.progressive_table_open.is_some() {
            self.step_table_progressive_open(paragraph_budget);
            return self.progressive_open_state_json();
        }
        let Some(mut pending) = self.progressive_open_job.take() else {
            return self.progressive_open_state_json();
        };
        // 입력은 편집 불가인 같은 세대다. 미리보기를 위해 작업 본체를 finalize하지 않는다.
        let section_index = pending.section_index;
        let input = self.progressive_open_input(section_index, &pending.config);
        // [hwpx-cowork] 나뉜 칸 미룬 개체 띠 표는 이 문서 키로 채운다.
        let _split_cell_doc = crate::renderer::layout::split_cell_doc_scope(self.split_cell_doc_id);
        // [hwpx-cowork] flush(usize::MAX)도 정상적인 점진 열기와 같은 재개 지점을 남긴다.
        let start = pending.job.processed_paragraphs();
        let complete = loop {
            let remaining = paragraph_budget.max(1).saturating_sub(pending.job.processed_paragraphs() - start);
            if remaining == 0 { break false; }
            let page_budget = if pending.checkpoints.is_some() { 2 } else { usize::MAX };
            if pending.typesetter.step_section(&mut pending.job, &input, remaining, page_budget) {
                break true;
            }
            if let Some(store) = pending.checkpoints.as_mut() {
                store.checkpoints.record_open_step(&pending.job);
            }
        };
        if complete {
            let input = self.progressive_open_input(section_index, &pending.config);
            // [hwpx-cowork] 2026-11-26 R4P3: 다시 조판으로 되감은 자리 뒤의 사본은 버린다.
            if let Some(store) = pending.checkpoints.as_mut() {
                store.checkpoints.prune_rewound(&pending.job);
            }
            let result = pending.typesetter.finish_section(pending.job, &input);
            self.typeset_checkpoints[section_index] = pending.checkpoints;
            self.progressive_open_completed = Some((section_index, result, self.measured_sections[section_index].clone()));
            // 앞 구역은 끝난 조판을 그대로 쓰고(dirty 아님), 뒤 구역은 처음부터 dirty 다.
            self.dirty_sections[section_index] = true;
            self.paginate();
            // 일반 생성자처럼 초기 materialization이 끝난 뒤 다시 봉인한다.
            self.document.seal_body_raw_provenance();
        } else {
            // 첫 미리보기를 유지한다. 이미 처리한 모든 쪽을 매 조각마다 복제하면
            // 큰 문서의 전체 열기가 O(조각 수×쪽 수) 추가 비용을 지게 된다.
            // 진행률은 문단 수로 알리고, 최종 결과는 기존 후처리에서 한 번만 발행한다.
            self.progressive_open_job = Some(pending);
        }
        self.progressive_open_state_json()
    }

    pub fn flush_progressive_open(&mut self) -> String {
        while self.progressive_open_pending() {
            self.step_progressive_open(usize::MAX);
        }
        self.progressive_open_state_json()
    }

    /// 첫 쪽들의 행만 투영해 재고 짠다 — (구역, 그 행들의 측정, 앞쪽 `page_budget` 쪽의 미리 보기, 이어 갈 상태).
    /// 대상이 아니거나 표가 미리 보기 쪽 안에 다 들면 None(종전 길).
    pub(crate) fn begin_table_progressive_open(
        &mut self,
    ) -> Option<(usize, crate::renderer::height_measurer::MeasuredSection, crate::renderer::pagination::PaginationResult, TableOpen)> {
        let budget = self.progressive_open_page_budget?;
        let (control, rows) = self.table_open_target()?;
        let mut end = OPEN_MEASURE_ROWS.min(rows);
        loop {
            if end >= rows {
                return None;
            }
            let band = self.measure_table_open_band(control, 0..end, true)?;
            let mut preview = band.result?;
            // 투영한 마지막 행이 들어간 쪽은 뒤 행에 따라 달라질 수 있다 — 그 앞의 쪽만 낸다.
            if preview.pages.len() > budget {
                preview.pages.truncate(budget);
                let open = TableOpen {
                    section: 0,
                    control,
                    rows,
                    measured_rows: end,
                    measured: band.measured.clone(),
                    job: None,
                    fragments: 0,
                };
                return Some((0, band.measured, preview, open));
            }
            end = end.saturating_mul(4).min(rows);
        }
    }

    /// 쉬는 동안 한 걸음 — 남은 행을 재고(`OPEN_MEASURE_ROWS` 씩), 다 재면 재개형 표 쪽 나눔을 조각씩. 끝나면 결과를 넘긴다.
    /// 잇지 못하는 꼴을 만나면 종전 구역 쪽 나눔으로 끝낸다(결과는 같다).
    fn step_table_progressive_open(&mut self, budget: usize) {
        let Some(mut open) = self.progressive_table_open.take() else {
            return;
        };
        let mut units = 0usize;
        let started = crate::document_core::typeset_tail::now_ms();
        loop {
            // 걸음 하나는 단위 수와 시간(`OPEN_STEP_MS`) 안에서 — 마무리(usize::MAX)는 끝까지.
            if units >= budget.max(1)
                || (budget != usize::MAX && units > 0 && crate::document_core::typeset_tail::now_ms() - started >= OPEN_STEP_MS)
            {
                self.progressive_table_open_units = open.units().1;
                self.progressive_table_open = Some(open);
                return;
            }
            units += 1;
            if open.measured_rows < open.rows {
                let end = (open.measured_rows + OPEN_MEASURE_ROWS).min(open.rows);
                let band = self.measure_table_open_band(open.control, open.measured_rows..end, false);
                if !band.is_some_and(|band| crate::document_core::table_window::append_open_band(&mut open.measured, &band.measured, open.measured_rows)) {
                    return self.fallback_table_progressive_open();
                }
                open.measured_rows = end;
                continue;
            }
            if open.job.is_none() && self.typeset_resume.verify.get() {
                // 검증 모드: 이어 붙인 측정이 구역 전체를 한 번에 잰 것과 같은지 본다(다르면 종전 길로 끝낸다).
                let control = &self.typeset_resume;
                control.verify_checks.set(control.verify_checks.get() + 1);
                if let Some((note, _)) = self.verify_open_measure(&open.measured) {
                    let control = &self.typeset_resume;
                    control.verify_mismatches.set(control.verify_mismatches.get() + 1);
                    control.first_mismatch.borrow_mut().get_or_insert(note);
                    return self.fallback_table_progressive_open();
                }
            }
            let section = &self.document.sections[open.section];
            let paragraphs = self.section_render_paragraphs(open.section);
            let composed = self.section_render_composed(open.section);
            let column = Self::find_initial_column_def(paragraphs);
            let profile = self.effective_layout_profile();
            let engine = TypesetEngine::new(self.dpi)
                .with_section_column_spacing_hu(i32::from(section.section_def.column_spacing))
                .with_render_normalization(std::sync::Arc::clone(&self.render_normalization.overlay))
                .with_cell_compose_memo(Some(std::sync::Arc::clone(&self.cell_compose_memo)));
            let _tabs = self.styles.section_tab_scope(section.section_def.default_tab_spacing, self.dpi);
            let _split_cell = crate::renderer::layout::split_cell_doc_scope(self.split_cell_doc_id);
            if open.job.is_none() {
                open_mark("job", true);
            }
            let Some(mut job) = open.job.take().or_else(|| {
                engine.begin_resumable_table_pagination(
                    paragraphs,
                    composed,
                    &self.styles,
                    &section.section_def, // [hwpx-cowork] 편집과 같은 쪽·단 고리의 구역 설정.
                    &column,
                    open.section,
                    &open.measured.tables,
                    profile,
                    crate::document_core::queries::rendering::uses_hwp3_origin_flow_spacing_before(&self.document),
                    crate::document_core::queries::rendering::uses_hwp3_origin_page_tolerance(&self.document),
                    0,
                    open.control,
                    OPEN_TYPESET_FRAGMENTS,
                )
            }) else {
                return self.fallback_table_progressive_open();
            };
            let (Some(Control::Table(table)), Some(measured)) =
                (paragraphs[0].controls.get(open.control), open.measured.tables.first())
            else {
                return self.fallback_table_progressive_open();
            };
            let step = engine.step_resumable_table_pagination(
                &mut job,
                &paragraphs[0],
                paragraphs,
                table,
                measured,
                &self.styles,
                if budget == usize::MAX { usize::MAX } else { OPEN_TYPESET_FRAGMENTS },
            );
            open_mark("job.step", false);
            open.fragments += step.fragments_processed.max(1);
            if !step.complete {
                open.job = Some(job);
                continue;
            }
            open_mark("done", true);
            let Some(result) = engine.finish_resumable_table_pagination(job, paragraphs, open.section) else {
                return self.fallback_table_progressive_open();
            };
            // 종전 점진 열기의 완료와 같다: 구역 쪽 나눔의 후처리(쪽 번호·바탕쪽·측정 공개)가 이 결과를 쓴다.
            let section_index = open.section;
            self.progressive_table_open_units = open.units().1;
            open_mark("done.finish", false);
            self.progressive_open_completed = Some((section_index, result, open.measured));
            self.dirty_sections[section_index] = true;
            self.paginate();
            open_mark("done.paginate", false);
            self.document.seal_body_raw_provenance();
            open_mark_end("done.seal");
            return;
        }
    }

    fn fallback_table_progressive_open(&mut self) {
        self.progressive_table_open = None;
        if let Some(dirty) = self.dirty_sections.get_mut(0) {
            *dirty = true;
        }
        self.paginate();
        self.document.seal_body_raw_provenance();
    }
}
