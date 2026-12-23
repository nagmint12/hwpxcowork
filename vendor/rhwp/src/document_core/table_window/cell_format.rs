//! [hwpx-cowork] 2026-11-28 표 칸 범위(셀 블록) 서식의 쪽 나눔 — 칸 서식은 원문 범위 명령(`range_format::cells`)으로 걸고,
//! 쪽 나눔은 행 창이 맡는다: 바꾸기 전 쪽에서 첫 칸의 행 창을 내고(창이 잴 행의 칸만 그 자리에서 서식을 받는다), 나머지는
//! 뒤쪽 잇기(`row_tail` — 편집기가 쉬는 동안 `stepTypesetTail`)로 끝까지 간다. 높이가 바뀔 수 있는 서식이면 바꾼 마지막 행
//! 뒤에서만 옛 쪽을 이어 붙인다(`join_after`). 정렬·밑줄처럼 줄·높이·vpos 를 바꾸지 않는 서식은 옛 쪽 경계가 그대로라
//! 첫 창의 이음매에서 옛 쪽을 다시 쓴다(그 쪽 칸은 그릴 때·쉬는 동안 서식을 받는다).
use crate::document_core::layout_coordinator::LayoutChange;
use super::{fragment, start_at, RowTail};
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::table::Table;

/// [hwpx-cowork] 2026-11-29 표 한 개의 칸 밖 속성(칸 벡터는 비운 사본). 표 같은 앵커의 자리를 바꾸는 표 속성(`table_position_seed`
/// 가 받는 꼴)의 되돌리기·다시 하기가 문서 전체 사본(1,000쪽 표: 복제 + 되돌릴 때 구역 전체 다시 조판) 대신 쓴다 — 되돌릴 때는
/// 앞으로 갈 때와 같은 행 창(`publish_cell_format_window`)으로 쪽을 낸다.
#[derive(Clone)]
pub(crate) struct TableAttrsUndo {
    section: usize,
    para: usize,
    control: usize,
    attrs: Box<Table>,
}

/// [hwpx-cowork] 2026-11-29 묶음(`begin_batch_native`~`end_batch_native`) 안 칸 서식 편집 장부. 편집기는 칸 글자·문단 서식과
/// 그 되돌리기·다시 하기, 여러 칸 속성을 묶음으로 부른다(command.ts `runInBatch`) — 묶음 끝은 종전에 구역 전체 쪽 나눔이었다
/// (1,000쪽 2열 표 0.7~1.0초). 묶음 안 편집이 모두 한 표의 칸 하나 편집(`with_cell_window` 를 거치는 것)이면 가장 앞 행 칸의
/// 행 창 씨앗 · 바꾼 칸의 끝 행 가운데 가장 뒤 · 모두 중립인지로 칸 하나 편집과 같은 행 창(`publish_cell_format_window`)을 한 번 낸다.
/// 장부 밖 편집이 쪽 나눔을 예약하면(`mark_section_pagination_dirty`·`paginate_if_needed` → `invalidate_batch_row_edits`) 장부를
/// 버리고 종전 쪽 나눔으로 간다. 장부 편집 사이에는 그 구역 쪽 나눔 표시를 거둬 두어(쪽 목록은 묶음 동안 그대로다) 더 앞 행의
/// 씨앗을 지금 쪽 목록에서 다시 잡을 수 있게 한다 — 묶음 끝에 되돌린다.
pub(crate) struct BatchCellLedger {
    /// 장부 편집이 고친 표(구역·표 문단·개체).
    table: (usize, usize, usize),
    /// 바꾼 칸 가운데 가장 앞 행과 그 칸의 씨앗(바꾸기 전 쪽 목록에서 잡은 것).
    row: usize,
    seed: super::RowTail,
    /// 바꾼 칸의 끝 행(행 + 행 병합) 가운데 가장 뒤.
    end_row: usize,
    neutral: bool,
}

impl BatchCellLedger {
    pub(in crate::document_core) fn section(&self) -> usize {
        self.table.0
    }
}

/// 칸 밖 속성 중 가로 자리만 다른가(`set_table_properties_native` 의 가로 자리 판정과 같은 열쇠).
fn only_anchor_offsets_or_alignment_changed(a: &Table, b: &Table) -> bool {
    let mut b = b.clone();
    b.common.horz_align = a.common.horz_align;
    b.common.horizontal_offset = a.common.horizontal_offset;
    // [hwpx-cowork] 같은 앵커의 세로 오프셋도 첫 행부터 쪽 경계를 검사한다.
    if a.common.vert_rel_to == crate::model::shape::VertRelTo::Para
        && a.common.vert_align == crate::model::shape::VertAlign::Top {
        b.common.vertical_offset = a.common.vertical_offset;
    }
    b.common.horz_rel_to = a.common.horz_rel_to;
    b.common.attr = a.common.attr;
    b.attr = a.attr;
    b.raw_ctrl_data.clone_from(&a.raw_ctrl_data);
    format!("{:?}", a) == format!("{:?}", b)
}

impl DocumentCore {
    /// 바꾸기 전 쪽 나눔에서 칸 `cell` 의 행 창 씨앗. 행 창 대상 표(`certified_row_table`)가 아니면 None.
    pub(crate) fn cell_format_seed(&self, section: usize, para: usize, control: usize, cell: usize) -> Option<RowTail> {
        if self.row_text.is_some() || self.deferred_pagination_descriptor.is_some() || self.pending_pagination_job.is_some() {
            return None;
        }
        self.row_window_before(section, para, control, cell, Some(0))
    }

    /// 뒤쪽 잇기의 다음 창이 잴 행(옛 쪽으로 어림 — 실제 창은 `measure_band` 가 정하고 남은 칸은 거기서 받는다).
    pub(crate) fn row_tail_band_rows(&self) -> Option<(usize, usize, usize, std::ops::Range<usize>)> {
        let t = self.row_tail.as_ref()?;
        let pages = &self.pagination.get(t.section)?.pages;
        let last = pages.len().checked_sub(1)?;
        let ahead = (t.page + 3).max(t.focus_end.saturating_add(1)).min(last);
        let end = (t.page.min(last)..=ahead)
            .rev()
            .find_map(|p| fragment(&pages[p], t.para, t.control).map(|(_, end)| end))
            .unwrap_or(t.start.row + 1);
        Some((t.section, t.para, t.control, t.start.row.saturating_sub(1)..end.max(t.start.row + 1) + 2))
    }

    /// 씨앗의 행 창을 낸다. 못 냈으면 false(호출자가 종전 쪽 나눔으로).
    pub(crate) fn publish_cell_format_window(&mut self, seed: RowTail, neutral: bool, end_row: usize) -> bool {
        if !self.typeset_tail_deferral
            || self.interactive_layout.pending
            || self.typeset_resume.disabled.get()
            || self.typeset_resume.verify.get()
            || self.typeset_tail_job.is_some()
            || self.progressive_open_pending()
            || self.dirty_sections.iter().enumerate().any(|(i, dirty)| i != seed.section && *dirty)
        {
            return false;
        }
        let mut seed = seed;
        if !neutral {
            // 바꾼 마지막 행이 끝난 뒤에 시작하는 첫 옛 쪽 — 그 앞의 옛 쪽은 다시 쓸 수 없다.
            let Some(pages) = self.pagination.get(seed.section).map(|r| &r.pages) else {
                return false;
            };
            let after = (seed.page..pages.len())
                .find(|&p| start_at(&pages[p], seed.para, seed.control).is_some_and(|s| s.row >= end_row))
                .unwrap_or(pages.len());
            seed.join_after = seed.join_after.max(after);
        }
        // 칸 서식이 바뀌었다 — 그리기 사본과 모든 쪽의 그림 트리를 버린다(쪽 경계는 행 창·뒤쪽 잇기가 정한다).
        self.layout_engine.clear_layout_caches();
        self.invalidate_page_tree_cache_from(0);
        self.row_paint = None;
        // 스타일 재해소가 비운 '투영 없음' 표(`rebuild_resolved_styles` 의 `unprojected_revisions.clear()`)를 정규화가 하던 대로
        // 구역 수만큼 빈 값으로 둔다 — 행 창 발행이 이 구역의 칸을 적는다.
        let sections = self.document.sections.len();
        if self.render_normalization.unprojected_revisions.len() < sections {
            self.render_normalization.unprojected_revisions.resize(sections, None);
        }
        self.apply_row_window(seed)
    }

    pub(super) fn table_attrs_copy(&mut self, section: usize, para: usize, control: usize) -> Option<Box<Table>> {
        let Control::Table(table) =
            self.document.sections.get_mut(section)?.paragraphs.get_mut(para)?.controls.get_mut(control)?
        else {
            return None;
        };
        let cells = std::mem::take(&mut table.cells);
        let copy = table.clone();
        table.cells = cells;
        Some(copy)
    }

    /// 표 같은 앵커의 자리를 바꾸는 표 속성(`props_json`)이면 그 표의 칸 밖 속성만 보존한다. 아니면 None(호출자가 전체 사본으로).
    pub(crate) fn capture_table_attrs_undo(
        &mut self,
        section: usize,
        para: usize,
        control: usize,
        props_json: &str,
    ) -> Option<TableAttrsUndo> {
        self.anchored_table_position_props(section, para, control, props_json).then_some(())?;
        let attrs = self.table_attrs_copy(section, para, control)?;
        Some(TableAttrsUndo { section, para, control, attrs })
    }

    /// 다시 하기: 되돌리기 직전(지금) 같은 표의 칸 밖 속성.
    pub(crate) fn capture_table_attrs_redo(&mut self, before: &TableAttrsUndo) -> Option<TableAttrsUndo> {
        let attrs = self.table_attrs_copy(before.section, before.para, before.control)?;
        Some(TableAttrsUndo { attrs, ..before.clone() })
    }

    /// 보존한 칸 밖 속성으로 되돌린다. 가로 자리만 다르면 앞으로 갈 때와 같은 행 창으로, 아니면 종전 쪽 나눔으로.
    pub(crate) fn restore_table_attrs(&mut self, saved: TableAttrsUndo) -> Result<(), crate::error::HwpError> {
        let TableAttrsUndo { section, para, control, attrs } = saved;
        let not_found = || crate::error::HwpError::RenderError("표 속성 되돌리기: 표 없음".to_string());
        // 지금 칸 밖 속성(칸 벡터는 복제하지 않는다).
        let current = self.table_attrs_copy(section, para, control).ok_or_else(not_found)?;
        let seed = (only_anchor_offsets_or_alignment_changed(&current, &attrs)
            && !attrs.common.treat_as_char
            && attrs.common.text_wrap == crate::model::shape::TextWrap::TopAndBottom)
            .then(|| self.cell_format_seed(section, para, control, 0))
            .flatten();
        let Some(Control::Table(table)) = self.document.sections[section].paragraphs[para].controls.get_mut(control) else {
            return Err(not_found());
        };
        let cells = std::mem::take(&mut table.cells);
        **table = *attrs;
        table.cells = cells;
        // 앞으로 갈 때(`set_table_properties_apply`)의 끝과 같다.
        self.document.sections[section].raw_stream = None;
        let was = std::mem::replace(&mut self.batch_mode, seed.is_some());
        self.recompose_changed(section, LayoutChange::Paragraph(para));
        self.batch_mode = was;
        if !seed.is_some_and(|seed| self.publish_cell_format_window(seed, true, 0)) {
            self.paginate_if_needed();
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-11-29 표 칸 하나만 바꾸는 편집(칸 문단 서식·글자 서식·칸 세로 정렬)의 쪽 나눔 — 표 칸 범위 서식
    /// (`range_format::cells`)과 같은 길: 바꾸기 전 쪽에서 그 칸의 행 창 씨앗을 잡고, 편집은 묶음(배치)처럼 원문만 고친 뒤
    /// 행 창(`publish_cell_format_window`)으로 보이는 쪽을 내고 나머지는 쉬는 동안 잇는다. `neutral` 은 줄·높이를 바꾸지 않는
    /// 편집(정렬)이다 — 옛 쪽 경계를 다시 쓴다. 행 창 대상이 아니거나(묶음 중·중첩 표·여러 구역·검증 모드 등) 못 내면 종전 그대로.
    pub(crate) fn with_cell_window<T>(
        &mut self,
        (section, para, control, cell): (usize, usize, usize, usize),
        neutral: bool,
        edit: impl FnOnce(&mut Self) -> Result<T, crate::error::HwpError>,
    ) -> Result<T, crate::error::HwpError> {
        let end_row = self.cell_end_row(section, para, control, cell);
        self.with_cells_window((section, para, control, cell), end_row, neutral, edit)
    }

    /// `with_cell_window` 의 몸 — 씨앗 칸 `cell` 은 바꾸는 칸 가운데 가장 앞 행이고 `end_row` 는 바꾸는 칸의 끝 행(행 + 행 병합)
    /// 가운데 가장 뒤다(여러 칸을 함께 바꾸는 칸 되돌리기 `restore_table_cells`).
    pub(crate) fn with_cells_window<T>(
        &mut self,
        (section, para, control, cell): (usize, usize, usize, usize),
        end_row: usize,
        neutral: bool,
        edit: impl FnOnce(&mut Self) -> Result<T, crate::error::HwpError>,
    ) -> Result<T, crate::error::HwpError> {
        // [hwpx-cowork] 2026-11-29 바깥 묶음 안이면 장부에 적고 묶음 끝에 한 번 낸다(`BatchCellLedger`).
        if self.batch_mode {
            return if self.batch_row_edits.is_some() {
                self.ledger_cell_edit((section, para, control, cell), end_row, neutral, edit)
            } else {
                edit(self)
            };
        }
        let Some(seed) = self.cell_format_seed(section, para, control, cell) else {
            return edit(self);
        };
        let vpos_before = self.pending_cell_format_vpos;
        self.batch_mode = true;
        let result = edit(self);
        self.batch_mode = false;
        if !vpos_before {
            self.ladder_one_cell_vpos(section, para, control, cell);
        }
        if result.is_err() || !self.publish_cell_format_window(seed, neutral, end_row) {
            self.flush_cell_format_vpos();
            self.mark_section_dirty_from(section, para);
            self.paginate_if_needed();
        }
        result
    }

    fn cell_end_row(&self, section: usize, para: usize, control: usize, cell: usize) -> usize {
        match self.document.sections[section].paragraphs[para].controls.get(control) {
            Some(Control::Table(t)) => t.cells.get(cell).map_or(0, |c| usize::from(c.row) + usize::from(c.row_span.max(1))),
            _ => 0,
        }
    }

    /// 묶음 끝의 vpos 사다리(`flush_cell_format_vpos`)를 이 칸 문단 목록에만(표 칸 범위 서식과 같다).
    fn ladder_one_cell_vpos(&mut self, section: usize, para: usize, control: usize, cell: usize) {
        if !std::mem::take(&mut self.pending_cell_format_vpos) {
            return;
        }
        let styles = &self.styles;
        let (dpi, hwp3) = (self.dpi, self.document.layout_profile().hwp3_layout());
        if let Some(Control::Table(t)) = self.document.sections[section].paragraphs[para].controls.get_mut(control) {
            if let Some(c) = t.cells.get_mut(cell) {
                crate::document_core::commands::ladder_cell_format_vpos(&mut c.paragraphs, styles, dpi, hwp3);
            }
        }
    }

    /// 묶음 안 칸 하나 편집. 장부에 들 수 있으면 원문만 고치고 장부에 적는다. 아니면 장부를 버리고 편집만 한다(묶음 끝은 종전 쪽 나눔).
    fn ledger_cell_edit<T>(
        &mut self,
        (section, para, control, cell): (usize, usize, usize, usize),
        end_row: usize,
        neutral: bool,
        edit: impl FnOnce(&mut Self) -> Result<T, crate::error::HwpError>,
    ) -> Result<T, crate::error::HwpError> {
        // 장부를 꺼내 두고 편집한다 — 편집 안의 쪽 나눔 예약(`invalidate_batch_row_edits`)이 이 편집 자신의 것으로 장부를 버리지 않게,
        // 편집 안에서 다시 부르는 칸 편집이 장부에 두 번 들지 않게.
        let Some(mut batch) = self.batch_row_edits.take() else {
            return edit(self);
        };
        let row = match self.document.sections[section].paragraphs[para].controls.get(control) {
            Some(Control::Table(t)) => t.cells.get(cell).map(|c| usize::from(c.row)),
            _ => None,
        };
        // 첫 장부 편집: 쪽 나눔이 끝난 상태에서 칸 하나 편집과 같은 인증(바꾸기 전 쪽의 씨앗)을 받는다.
        // 다음 장부 편집: 같은 표여야 하고, 더 앞 행이면 지금(그대로인) 쪽 목록에서 그 칸의 씨앗을 다시 잡는다.
        let seed: Option<Option<super::RowTail>> = match (&batch.cells, row) {
            (_, None) => None,
            (None, Some(_))
                if batch.poisoned
                    || batch.pending.is_some()
                    || self.pending_cell_format_vpos
                    || self.dirty_sections.iter().any(|d| *d) =>
            {
                None
            }
            (None, Some(_)) => {
                self.batch_mode = false;
                let seed = self.cell_format_seed(section, para, control, cell);
                self.batch_mode = true;
                seed.map(Some)
            }
            (Some(l), Some(r)) if l.table == (section, para, control) && !self.pending_cell_format_vpos => {
                if r < l.row {
                    self.row_window_on_pages(section, para, control, cell, Some(0)).map(Some)
                } else {
                    Some(None)
                }
            }
            (Some(_), Some(_)) => None,
        };
        let Some(seed) = seed else {
            // 장부에 들 수 없다 — 장부가 거둔 쪽 나눔 표시를 되돌리고 버린다.
            if let Some(l) = batch.cells.take() {
                self.dirty_sections[l.table.0] = true;
            }
            batch.poisoned = true;
            self.batch_row_edits = Some(batch);
            return edit(self);
        };
        let result = edit(self);
        if result.is_err() {
            // 고치다 만 원문일 수 있다 — 종전 쪽 나눔이 구역을 다시 짠다.
            if let Some(l) = batch.cells.take() {
                self.dirty_sections[l.table.0] = true;
            }
            self.dirty_sections[section] = true;
            batch.poisoned = true;
            self.batch_row_edits = Some(batch);
            return result;
        }
        self.ladder_one_cell_vpos(section, para, control, cell);
        // 쪽 목록은 묶음 끝까지 그대로다 — 이 편집이 남긴 이 구역의 쪽 나눔 표시를 거둔다(묶음 끝에 되돌린다).
        self.dirty_sections[section] = false;
        let row = row.unwrap_or(0);
        match (&mut batch.cells, seed) {
            (Some(l), new_seed) => {
                if let Some(new_seed) = new_seed {
                    l.row = row;
                    l.seed = new_seed;
                }
                l.end_row = l.end_row.max(end_row);
                l.neutral &= neutral;
            }
            (None, Some(seed)) => {
                batch.cells = Some(BatchCellLedger { table: (section, para, control), row, seed, end_row, neutral });
            }
            (None, None) => unreachable!("첫 장부 편집은 씨앗이 있다"),
        }
        self.batch_row_edits = Some(batch);
        result
    }

    /// 묶음 끝: 장부의 행 창을 낸다. 못 내면 거둔 표시를 되돌리고 false — 호출자가 종전처럼 구역 쪽 나눔을 한다.
    pub(in crate::document_core) fn close_batch_cell_ledger(&mut self, ledger: BatchCellLedger) -> bool {
        let section = ledger.table.0;
        self.dirty_sections[section] = true;
        if self.publish_cell_format_window(ledger.seed, ledger.neutral, ledger.end_row) {
            return true;
        }
        self.mark_section_dirty_from(section, ledger.table.1);
        false
    }
}

/// [hwpx-cowork] 2026-11-29 표 한 개의 몇 칸(칸 통째 — 칸 문단·칸 속성)의 되돌리기·다시 하기. 칸 안 내용과 칸 속성만 바꾸는 명령
/// (편집기 셀 9방향 정렬·자동 채우기·블록 계산·쉼표·음영·셀 번호 모양 — `SnapshotCommand` 의 `captureBefore`)이 문서 전체 사본
/// (2,002쪽 표: 복제 둘 + 파생 상태 다시 만들기 ≈0.97초) 대신 쓴다. 표 격자(행·열 수, 칸마다 행·열·병합)가 그대로일 때만 되돌릴 수
/// 있다 — 저장할 때 격자 지문을 함께 두고, 되돌릴 때 다르면 오류(격자를 바꾸는 명령은 이 꼴을 쓰지 않는다). 되돌릴 때는 칸 하나
/// 편집과 같은 행 창(`with_cells_window` — 가장 앞 칸 씨앗 · 바꾼 칸의 끝 행 · 중립 아님)으로 쪽을 낸다.
#[derive(Clone)]
pub(crate) struct TableCellsUndo {
    section: usize,
    para: usize,
    control: usize,
    grid: u64,
    cells: Vec<(usize, crate::model::table::Cell)>,
}

fn table_grid(table: &Table) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (table.row_count, table.col_count, table.cells.len()).hash(&mut h);
    for c in &table.cells {
        (c.row, c.col, c.row_span, c.col_span).hash(&mut h);
    }
    h.finish()
}

impl DocumentCore {
    /// 칸 `cells` 를 통째로 보존한다. 표가 없거나 칸 번호가 범위 밖이면 None(호출자가 전체 사본으로).
    pub(crate) fn capture_table_cells_undo(
        &self,
        section: usize,
        para: usize,
        control: usize,
        cells: &[usize],
    ) -> Option<TableCellsUndo> {
        let Control::Table(table) = self.document.sections.get(section)?.paragraphs.get(para)?.controls.get(control)? else {
            return None;
        };
        let mut idx: Vec<usize> = cells.to_vec();
        idx.sort_unstable();
        idx.dedup();
        if idx.is_empty() || idx.last().is_some_and(|&c| c >= table.cells.len()) {
            return None;
        }
        Some(TableCellsUndo {
            section,
            para,
            control,
            grid: table_grid(table),
            cells: idx.into_iter().map(|c| (c, table.cells[c].clone())).collect(),
        })
    }

    /// 다시 하기: 되돌리기 직전(지금) 같은 칸. 격자가 달라졌으면 None(전체 사본으로).
    pub(crate) fn capture_table_cells_redo(&self, before: &TableCellsUndo) -> Option<TableCellsUndo> {
        let cells: Vec<usize> = before.cells.iter().map(|(c, _)| *c).collect();
        let now = self.capture_table_cells_undo(before.section, before.para, before.control, &cells)?;
        (now.grid == before.grid).then_some(now)
    }

    /// 보존한 칸으로 되돌린다 — 행 창(칸 하나 편집과 같은 길), 행 창 대상이 아니면 종전 구역 쪽 나눔.
    pub(crate) fn restore_table_cells(&mut self, saved: TableCellsUndo) -> Result<(), crate::error::HwpError> {
        let TableCellsUndo { section, para, control, grid, cells } = saved;
        let mismatch = || crate::error::HwpError::RenderError("칸 되돌리기: 표 격자가 다름".to_string());
        let first = match self
            .document
            .sections
            .get(section)
            .and_then(|s| s.paragraphs.get(para))
            .and_then(|p| p.controls.get(control))
        {
            Some(Control::Table(t)) if table_grid(t) == grid => {
                cells.iter().min_by_key(|(c, _)| (t.cells[*c].row, *c)).map(|(c, _)| *c).ok_or_else(mismatch)?
            }
            _ => return Err(mismatch()),
        };
        let end_row = cells.iter().map(|(c, _)| self.cell_end_row(section, para, control, *c)).max().unwrap_or(0);
        self.with_cells_window((section, para, control, first), end_row, false, move |doc| {
            let Some(Control::Table(t)) = doc.document.sections[section].paragraphs[para].controls.get_mut(control) else {
                return Err(mismatch());
            };
            for (c, cell) in cells {
                t.cells[c] = cell;
            }
            doc.mark_cell_control_dirty(section, para, control);
            doc.document.sections[section].raw_stream = None;
            doc.rebuild_changed_in_batch(section, LayoutChange::Paragraph(para), true);
            Ok(())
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
        format!(
            "{:?}",
            core.pagination[0]
                .pages
                .iter()
                .map(|p| (p.page_number, p.column_contents.iter().map(|c| format!("{:?}", c.items)).collect::<Vec<_>>()))
                .collect::<Vec<_>>()
        )
    }

    /// 편집기 차례(command.ts ApplyCharFormatCommand·ApplyParaFormatCommand·SnapshotCommand)를 두 문서에 똑같이 한다.
    fn editor_steps(core: &mut DocumentCore, para: usize, cells: [usize; 2]) {
        let path = |cell: usize| [(0usize, cell, 0usize)];
        // 글자 크기(묶음 안 경로형) — 뒤 칸 먼저, 앞 칸 나중(장부의 가장 앞 칸 씨앗).
        core.begin_batch_native().unwrap();
        for cell in [cells[1], cells[0]] {
            let len = core.get_cell_paragraph_mut_by_path(0, para, &path(cell)).unwrap().text.chars().count().max(1);
            core.apply_char_format_in_cell_by_path(0, para, &path(cell), 0, len, r#"{"fontSize":2400}"#).unwrap();
        }
        core.end_batch_native().unwrap();
        // 문단 줄 간격(묶음 안 경로형) → 되돌리기(묶음 안 모양 ID 복원).
        let before = core.get_cell_paragraph_mut_by_path(0, para, &path(cells[0])).unwrap().para_shape_id;
        core.begin_batch_native().unwrap();
        core.apply_para_format_in_cell_by_path(0, para, &path(cells[0]), r#"{"lineSpacing":250}"#).unwrap();
        core.end_batch_native().unwrap();
        core.begin_batch_native().unwrap();
        core.set_cell_para_shape_id_by_path(0, para, &path(cells[0]), before).unwrap();
        core.end_batch_native().unwrap();
        // 칸 사본 되돌리기(셀 정렬·자동 채우기 꼴) — 글을 넣어 줄을 늘리고 되돌린 뒤 다시 한다.
        let id = core.save_table_cells_undo(0, para, 0, &cells);
        for cell in cells {
            core.insert_text_in_cell_native(0, para, 0, cell, 0, 0, &"채움 ".repeat(30)).unwrap();
        }
        let redo = core.save_redo_snapshot(id);
        core.restore_snapshot_native(id).unwrap();
        core.restore_snapshot_native(redo).unwrap();
        while core.typeset_tail_pending() {
            core.step_typeset_tail(8.0);
        }
    }

    /// [hwpx-cowork] 2026-11-29 묶음 안 칸 서식(장부)·칸 사본 되돌리기가 행 창으로 끝나고, 뒤쪽 미루기를 끈 문서(편집마다
    /// 구역 전체 쪽 나눔)와 쪽 나눔이 같다.
    #[test]
    fn batch_cell_ledger_and_cell_undo_use_row_windows_with_identical_pages() {
        let bytes = fixture();
        let mut direct = DocumentCore::from_bytes(&bytes).unwrap();
        let mut windowed = DocumentCore::from_bytes(&bytes).unwrap();
        windowed.set_typeset_tail_deferral(true);
        let para = windowed.document.sections[0]
            .paragraphs
            .iter()
            .position(|p| p.controls.iter().any(|c| matches!(c, crate::model::control::Control::Table(_))))
            .expect("표 문단");
        let full = windowed.typeset_resume.full.get();
        let windows = windowed.typeset_resume.table_windows.get();
        let cells = [1200 * 4 + 1, 1205 * 4 + 2];
        editor_steps(&mut direct, para, cells);
        editor_steps(&mut windowed, para, cells);
        assert!(windowed.typeset_resume.table_windows.get() > windows, "행 창을 써야 한다");
        assert_eq!(windowed.typeset_resume.full.get(), full, "구역 전체 쪽 나눔으로 물러나지 않아야 한다");
        windowed.flush_deferred_pagination();
        direct.flush_deferred_pagination();
        assert_eq!(canonical(&windowed), canonical(&direct));
    }
}
