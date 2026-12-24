//! [hwpx-cowork] 2026-11-28 표 칸 범위(셀 블록) 서식 — 본문 범위 서식(`range_format`)의 표 칸 몫.
//!
//! 편집기는 셀 블록(F5·표 전체)의 정렬·글자 크기를 종전에 칸 문단마다 `applyParaFormatInCell`·`applyCharFormatInCell` 로
//! 불렀다(1,000쪽 2열 표 17,996칸: 가운데 정렬 23.2초). 본문 범위처럼 표 주소·칸 목록·서식만 한 명령으로 받아 같은
//! 대기열(`interactive_layout.ranges`)에 넣고, 칸 문단은 처음 읽히는 자리에서 서식을 받는다:
//! - 행 창(`table_window::measure_band`·`edges`)이 잴 행 — 명령을 내린 자리의 첫 행 창과 그 뒤쪽 잇기(쉬는 동안)
//! - 보이는 쪽(`prepare_format_page`)의 표 행, 그 칸을 읽거나 고치는 API(편집·서식 조회·캐럿)
//! - 쉬는 동안의 단계(`step_typeset_tail` → `step_cell_range_passes`), 원문 전체가 필요한 경계(`finish_range_source`·구역
//!   쪽 나눔·표 구조 편집).
//!
//! 칸 문단 하나에 서식을 거는 단계는 종전 칸 서식과 같은 함수다(`set_cell_para_shape_for_format`·
//! `map_cell_char_shapes_for_format`, vpos 사다리 `ladder_cell_format_vpos` — 종전 배치 끝의 사다리를 칸마다). 되돌리기는
//! 명령 한 건(본문 범위와 같은 `swapBodyRangeFormat`)이며 칸 문단의 원래 모양·줄 정보를 그대로 돌려놓는다.
use super::{BodyFormat, Format, RangeChange, RangeEvents, RangePass};
use crate::document_core::DocumentCore;
use crate::error::HwpError;
use crate::model::control::Control;
use crate::model::event::DocumentEvent;
use crate::model::paragraph::{CharShapeRef, FileLines, LineSeg};
use crate::renderer::style_resolver::SpaceStyleUsage;
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub(crate) struct CellSpan {
    pub(super) section: usize,
    /// 명령을 내린 때 표를 품은 본문 문단(이후 문단 넣기·지우기는 `RangePass::edits` 가 옮긴다).
    pub(super) para: usize,
    pub(super) control: usize,
    /// 칸 번호(오름차순·중복 없음).
    cells: Arc<[usize]>,
    /// 표 모양(행·열·칸 수) — 칸 번호가 같은 칸을 가리키는지 본다.
    shape: (u16, u16, usize),
    /// 바꾼 마지막 행의 끝(마지막 행 + 행 병합).
    end_row: usize,
    /// 줄·높이·vpos 를 바꾸지 않는 서식(정렬만·밑줄·색 등).
    neutral: bool,
    /// 번호·개요 문단 모양을 바꿀 수 있는 서식 — 처음 방문을 미루지 않는다(번호는 문서 전체에서 다시 센다).
    eager: bool,
}

/// 칸 문단 하나의 원래 값 — 되돌리기는 이것을 그대로 돌려놓는다.
#[derive(Clone)]
pub(crate) struct CellPrevious {
    style_id: u8,
    para_shape_id: u16,
    char_shapes: Vec<CharShapeRef>,
    line_segs: Vec<LineSeg>,
    /// 여는 단계가 남긴 파일 줄. 빠뜨리면 새 표 조판이 되돌린 칸을 처음과 다르게 짠다.
    file_lines: Option<Box<FileLines>>,
    /// `line_segs` 가운데 파일에서 온 줄 수. 줄과 함께 돌려놓지 않으면 되돌린 칸을 새로 지은 줄로 읽는다.
    file_rows: Option<u32>,
    cell_vpos_reset: Option<bool>,
}

impl RangePass {
    pub(super) fn cell_span_pending(&self) -> bool {
        let change = self.history.0.as_ref().unwrap().lock().unwrap();
        change.cells.as_ref().is_some_and(|span| self.cell_visited.len() < span.cells.len())
    }

    fn cell_span(&self) -> Option<CellSpan> {
        self.history.0.as_ref().unwrap().lock().unwrap().cells.clone()
    }

    /// 명령 때의 본문 문단 번호가 지금 몇 번인지(`original_address` 의 반대). 지워졌으면 None.
    fn current_para(&self, section: usize, para: usize) -> Option<usize> {
        let mut p = para;
        for &(s, at, inserted) in &self.edits {
            if s != section || at > p {
                continue;
            }
            if inserted {
                p += 1;
            } else if at == p {
                return None;
            } else {
                p -= 1;
            }
        }
        Some(p)
    }
}

pub(super) fn cell_span_event(format: &Format, key: (usize, usize)) -> DocumentEvent {
    match format {
        Format::Paragraph(..) | Format::Style { .. } => DocumentEvent::ParaFormatChanged { section: key.0, para: key.1 },
        Format::Character(_) => DocumentEvent::CharFormatChanged { section: key.0, para: key.1, start: 0, end: 1 },
    }
}

impl DocumentCore {
    /// 표 칸 범위 서식 — 셀 블록 정렬·글자 크기 등. 돌려준 이력은 `swapBodyRangeFormat` 으로 되돌린다.
    pub(crate) fn apply_cell_range_format(
        &mut self,
        section: usize,
        para: usize,
        control: usize,
        mut cells: Vec<usize>,
        properties: &str,
        focus_page: u32,
        paragraph: Option<bool>,
    ) -> Result<BodyFormat, HwpError> {
        cells.sort_unstable();
        cells.dedup();
        let Some(Control::Table(table)) = self
            .document
            .sections
            .get(section)
            .and_then(|s| s.paragraphs.get(para))
            .and_then(|p| p.controls.get(control))
        else {
            return Err(HwpError::RenderError("표 칸 서식 범위가 현재 문서와 다릅니다.".into()));
        };
        if cells.is_empty() || cells.last().is_some_and(|&c| c >= table.cells.len()) {
            return Err(HwpError::RenderError("표 칸 서식 범위가 현재 문서와 다릅니다.".into()));
        }
        let shape = (table.row_count, table.col_count, table.cells.len());
        let end_row = cells
            .iter()
            .map(|&c| usize::from(table.cells[c].row) + usize::from(table.cells[c].row_span.max(1)))
            .max()
            .unwrap_or(0);
        let Some((format, reflow)) = self.parse_range_format(properties, paragraph)? else {
            return Ok(BodyFormat(None));
        };
        // [hwpx-cowork] 2026-12-16 글자 크게·작게는 블록 칸 글자 모양 하나라도 1pt~4096pt 밖이 되면 블록 전체를 그대로(한/글 실측
        // — `size_step_leaves_limits`). 칸 범위가 칸 문단마다 거는 구간(0..길이)과 같은 글자 모양을 본다.
        if let Format::Character(mods) = &format {
            if mods.base_size_step.is_some() {
                let ids: Vec<u32> = match self.document.sections.get(section).and_then(|s| s.paragraphs.get(para)).and_then(|p| p.controls.get(control)) {
                    Some(Control::Table(table)) => cells
                        .iter()
                        .filter_map(|&c| table.cells.get(c))
                        .flat_map(|cell| cell.paragraphs.iter())
                        .flat_map(|cp| cp.char_shape_ids_in_range(0, cp.text.chars().count()))
                        .collect(),
                    _ => Vec::new(),
                };
                if self.size_step_leaves_limits(mods, ids) {
                    return Ok(BodyFormat(None));
                }
            }
        }
        let (neutral, eager) = match &format {
            Format::Paragraph(mods, tabs) => (
                tabs.is_none()
                    && crate::model::style::ParaShapeMods { alignment: None, ..mods.clone() }
                        == crate::model::style::ParaShapeMods::default(),
                mods.head_type.is_some() || mods.para_level.is_some() || mods.numbering_id.is_some(),
            ),
            Format::Character(_) => (!reflow, false),
            // 번호·개요 문단이 되거나 번호를 잃는 스타일은 문서 전체의 번호를 다시 센다.
            Format::Style { id, .. } => {
                let info = &self.document.doc_info;
                let numbered = |shape: u16| {
                    info.para_shapes.get(shape as usize).is_some_and(|shape| {
                        matches!(shape.head_type, crate::model::style::HeadType::Number | crate::model::style::HeadType::Outline)
                    })
                };
                let style = &info.styles[*id];
                let numbering = style.style_type != 1
                    && (numbered(style.para_shape_id)
                        || match self.document.sections[section].paragraphs[para].controls.get(control) {
                            Some(Control::Table(table)) => cells
                                .iter()
                                .filter_map(|&cell| table.cells.get(cell))
                                .flat_map(|cell| cell.paragraphs.iter())
                                .any(|paragraph| numbered(paragraph.para_shape_id)),
                            _ => false,
                        });
                (false, numbering)
            }
        };
        let span = CellSpan { section, para, control, cells: cells.into(), shape, end_row, neutral, eager };
        let history = BodyFormat(Some(Arc::new(Mutex::new(RangeChange {
            start: (section, para, 0),
            end: (section, para, 0),
            format,
            reflow,
            applied: true,
            original: Default::default(),
            cells: Some(span),
            cell_original: Default::default(),
        }))));
        self.queue_cell_range_pass(&history, true, focus_page);
        Ok(history)
    }

    pub(super) fn validate_cell_span(&self, span: &CellSpan) -> Result<(), HwpError> {
        match self
            .document
            .sections
            .get(span.section)
            .and_then(|s| s.paragraphs.get(span.para))
            .and_then(|p| p.controls.get(span.control))
        {
            Some(Control::Table(t)) if (t.row_count, t.col_count, t.cells.len()) == span.shape => Ok(()),
            _ => Err(HwpError::RenderError("표 칸 서식 범위가 현재 문서와 다릅니다.".into())),
        }
    }

    /// 명령 등록과 되돌리기·다시 실행이 같은 길이다. 바꾸기 전 쪽에서 첫 칸의 행 창을 내고, 나머지는 쉬는 동안.
    pub(super) fn queue_cell_range_pass(&mut self, history: &BodyFormat, forward: bool, focus: u32) {
        let Some(span) = history.0.as_ref().and_then(|h| h.lock().unwrap().cells.clone()) else {
            return;
        };
        // 이 명령의 칸 서식 이벤트는 표를 품은 문단 하나로 적는다(종전 칸 서식 이벤트의 문단 번호와 같다).
        let events = RangeEvents::default();
        self.range_event_log.push((self.event_log.len(), events.clone()));
        // 바꾸기 전 쪽 나눔에서 씨앗을 잡는다 — 아직 아무 칸도 바꾸지 않았다.
        let seed = (!span.eager)
            .then(|| self.cell_format_seed(span.section, span.para, span.control, span.cells[0]))
            .flatten();
        self.interactive_layout.ranges.push(RangePass {
            history: history.clone(),
            forward,
            char_ids: Default::default(),
            para_ids: Default::default(),
            events,
            visited: Default::default(),
            edits: Vec::new(),
            cell_visited: Default::default(),
            cell_next: 0,
        });
        if !seed.is_some_and(|seed| self.publish_cell_format_window(seed, span.neutral, span.end_row)) {
            // 행 창 대상 표가 아니거나(중첩·여러 구역·검증 모드 등) 번호 문단 모양을 바꿀 수 있다 — 지금 모두 적용하고
            // 종전처럼 구역 쪽 나눔(번호는 문서 전체에서 다시 센다).
            self.finish_cell_range_passes();
            if span.eager {
                self.rebuild_resolved_styles();
            }
            self.mark_section_dirty_from(span.section, span.para);
            self.paginate_if_needed();
            return;
        }
        self.prepare_format_page(focus);
    }

    /// 표 칸 범위 명령이 아직 방문하지 않은 칸이 있다.
    pub(crate) fn cell_range_pending(&self) -> bool {
        self.interactive_layout.ranges.iter().any(RangePass::cell_span_pending)
    }

    /// 칸 하나 — 그 칸을 읽거나 고치는 API 가 먼저 부른다.
    pub(crate) fn resolve_cell_format_at(&mut self, section: usize, para: usize, control: usize, cell: usize) -> bool {
        if !self.cell_range_pending() {
            return false;
        }
        self.resolve_cells(section, para, control, std::iter::once(cell))
    }

    // [hwpx-cowork] 쪽 그림보다 캐럿·줄 조회가 먼저 올 수 있다. 요청 칸과 같은 쪽의
    // 미완 서식을 그림과 같이 적용한다. 다른 쪽의 칸은 여전히 처음 읽힐 때 처리한다.
    pub(crate) fn prepare_cell_geometry_at(&mut self, s: usize, p: usize, c: usize, cell: usize, cp: usize, offset: usize) {
        self.prepare_column_cell(s, p, c, cell); // [hwpx-cowork] 열을 지운 뒤에는 앞쪽 변동까지 반영한 커서를 얻는다.
        if !self.cell_range_pending() {
            return;
        }
        self.resolve_cell_format_at(s, p, c, cell);
        if let Ok(pages) = self.find_pages_for_cell_position(s, p, c, cell, Some((cp, offset))) {
            if let Some(&page) = pages.first() {
                self.prepare_cell_format_page(page);
            }
        }
    }

    // [hwpx-cowork] 경로형 조회에서도 칸 범위 명령을 소유한 맨 바깥 칸을 먼저 반영한다.
    pub(crate) fn prepare_cell_geometry_by_path(&mut self, s: usize, p: usize, path: &str, offset: usize) -> Result<(), HwpError> {
        if self.cell_range_pending() || self.column_layout_pending() {
            if let Some(&(control, cell, cp)) = Self::parse_cell_path(path)?.first() {
                self.prepare_cell_geometry_at(s, p, control, cell, cp, offset);
            }
        }
        Ok(())
    }

    /// 행 `rows` 의 칸 — 행 창·보이는 쪽이 먼저 부른다.
    pub(crate) fn resolve_cell_format_rows(
        &mut self,
        section: usize,
        para: usize,
        control: usize,
        rows: std::ops::Range<usize>,
    ) -> bool {
        if !self.cell_range_pending() {
            return false;
        }
        let Some(Control::Table(table)) = self
            .document
            .sections
            .get(section)
            .and_then(|s| s.paragraphs.get(para))
            .and_then(|p| p.controls.get(control))
        else {
            return false;
        };
        let first = table.cells.partition_point(|c| usize::from(c.row) < rows.start);
        let last = table.cells.partition_point(|c| usize::from(c.row) < rows.end);
        self.resolve_cells(section, para, control, first..last)
    }

    fn resolve_cells(
        &mut self,
        section: usize,
        para: usize,
        control: usize,
        cells: impl Iterator<Item = usize>,
    ) -> bool {
        let mut ranges = std::mem::take(&mut self.interactive_layout.ranges);
        let targets: Vec<(usize, CellSpan)> = ranges
            .iter()
            .enumerate()
            .filter_map(|(i, pass)| {
                let span = pass.cell_span()?;
                (span.section == section
                    && span.control == control
                    && pass.original_address(section, para) == Some((span.section, span.para))
                    && pass.cell_visited.len() < span.cells.len())
                .then_some((i, span))
            })
            .collect();
        let mut changed = false;
        if !targets.is_empty() {
            for cell in cells {
                for (i, span) in &targets {
                    let pass = &mut ranges[*i];
                    if span.cells.binary_search(&cell).is_ok() && pass.cell_visited.insert(cell) {
                        self.interactive_layout.range_visits += 1; // 본문 범위와 같은 방문 수(`typesetResumeStats`)
                        changed |= self.apply_cell_pass(pass, span, (section, para, control, cell));
                    }
                }
            }
        }
        // 방문하는 동안 새 명령이 들어올 수 없다(같은 문서의 단일 호출) — 그대로 되돌려 놓는다.
        debug_assert!(self.interactive_layout.ranges.is_empty());
        self.interactive_layout.ranges = ranges;
        self.cell_reflow_styles = None;
        if changed {
            self.mark_cell_control_dirty(section, para, control);
            self.document.sections[section].raw_stream = None;
            self.invalidate_page_tree_cache_from(0);
        }
        changed
    }

    /// 칸 하나에 이 명령을 건다(종전 칸 서식과 같은 함수).
    fn apply_cell_pass(
        &mut self,
        pass: &mut RangePass,
        span: &CellSpan,
        (s, p, c, cell): (usize, usize, usize, usize),
    ) -> bool {
        let shared = Arc::clone(pass.history.0.as_ref().unwrap());
        let mut change = shared.lock().unwrap();
        let count = match self.document.sections[s].paragraphs[p].controls.get(c) {
            Some(Control::Table(t)) if (t.row_count, t.col_count, t.cells.len()) == span.shape => {
                t.cells.get(cell).map_or(0, |x| x.paragraphs.len())
            }
            _ => return false,
        };
        let stored_layout = self.document.layout_profile().hwpx_stored_layout();
        let mut changed = false;
        let mut usage_changed = false;
        let mut first_len = 0;
        for cp in 0..count {
            let key = (cell, cp);
            let loc = (s, p, c, cell, cp);
            let Some(para) = self.get_cell_paragraph_ref(s, p, c, cell, cp) else {
                continue;
            };
            let len = para.text.chars().count();
            if cp == 0 {
                first_len = len;
            }
            if pass.forward {
                change.cell_original.entry(key).or_insert_with(|| CellPrevious {
                    style_id: para.style_id,
                    para_shape_id: para.para_shape_id,
                    char_shapes: para.char_shapes.clone(),
                    line_segs: para.line_segs.clone(),
                    file_lines: para.file_lines.clone(),
                    file_rows: para.file_rows,
                    cell_vpos_reset: para.cell_vpos_reset,
                });
                let reflow = change.reflow;
                match &change.format {
                    // [hwpx-cowork] 2026-12-22 스타일도 같은 대기열로 — 종전에는 칸마다 문서 전체의 스타일을 다시 풀고 끝에
                    // 구역 전체를 다시 나눴다(1만 8천 칸: 적용만 37초).
                    Format::Style { id, reset } => {
                        let (id, reset) = (*id, *reset);
                        let old_spaces = stored_layout.then(|| SpaceStyleUsage::paragraph_ids(para));
                        let before = self.document.doc_info.para_shapes.len();
                        if self.set_cell_style_for_format(s, p, &[(c, cell, cp)], id, reset).is_err() {
                            continue;
                        }
                        if let Some(old) = old_spaces {
                            if let Some(para) = self.get_cell_paragraph_ref(s, p, c, cell, cp) {
                                let new = SpaceStyleUsage::paragraph_ids(para);
                                usage_changed |= old != new
                                    && Arc::make_mut(&mut self.styles.space_usage).replace_table(&old, &new);
                            }
                        }
                        if self.document.doc_info.para_shapes.len() != before {
                            self.refresh_range_style_definitions(false);
                            self.cell_reflow_styles = None;
                        }
                        self.ensure_cell_reflow_styles();
                        self.reflow_cell_paragraph(s, p, c, cell, cp);
                    }
                    Format::Character(mods) => {
                        // 문단 전체(0..길이)에 건다.
                        // [hwpx-cowork] 2026-12-10 한/글 2022 실측(셀 블록 진하게·글자 크기·장평 등):
                        // 빈 칸 문단도 글자 모양을 받는다(그 칸에 새로 쓰는 글이 그 모양). 종전에는
                        // 빈 문단을 건너뛰었다. 빈 문단의 범위 경계는 (0, 끝)이라 0..0 으로 맞는다.
                        // 근거 artifacts/cell-block-hangul-20261210/compare-before.txt .
                        let old_spaces = stored_layout.then(|| SpaceStyleUsage::paragraph_ids(para));
                        let base_ids = para.char_shape_ids_in_range(0, len);
                        let before = self.document.doc_info.char_shapes.len();
                        for id in base_ids {
                            pass.char_ids
                                .entry(id)
                                .or_insert_with(|| self.document.find_or_create_char_shape(id, mods));
                        }
                        if self.document.doc_info.char_shapes.len() != before {
                            self.refresh_range_style_definitions(false);
                            self.cell_reflow_styles = None;
                        }
                        if reflow {
                            self.ensure_cell_reflow_styles();
                        }
                        if self.map_cell_char_shapes_for_format(loc, 0, len, &pass.char_ids, reflow).is_err() {
                            continue;
                        }
                        if let Some(old) = old_spaces {
                            if let Some(para) = self.get_cell_paragraph_ref(s, p, c, cell, cp) {
                                let new = SpaceStyleUsage::paragraph_ids(para);
                                usage_changed |= old != new
                                    && Arc::make_mut(&mut self.styles.space_usage).replace_table(&old, &new);
                            }
                        }
                    }
                    Format::Paragraph(mods, tabs) => {
                        let old = para.para_shape_id;
                        let before = self.document.doc_info.para_shapes.len();
                        let id = *pass.para_ids.entry(old).or_insert_with(|| {
                            let mut mods = mods.clone();
                            if let Some(json) = tabs {
                                let base = self
                                    .document
                                    .doc_info
                                    .para_shapes
                                    .get(old as usize)
                                    .map_or(0, |shape| shape.tab_def_id);
                                let tab = super::super::helpers::build_tab_def_from_json(
                                    json,
                                    base,
                                    &self.document.doc_info.tab_defs,
                                );
                                mods.tab_def_id = Some(self.document.find_or_create_tab_def(tab));
                            }
                            self.document.find_or_create_para_shape(old, &mods)
                        });
                        if self.document.doc_info.para_shapes.len() != before {
                            self.refresh_range_style_definitions(false);
                            self.cell_reflow_styles = None;
                        }
                        if reflow {
                            self.ensure_cell_reflow_styles();
                        }
                        if self.set_cell_para_shape_for_format(loc, id, reflow).is_err() {
                            continue;
                        }
                    }
                }
                changed = true;
            } else if let Some(prev) = change.cell_original.get(&key).cloned() {
                let old_spaces = stored_layout.then(|| SpaceStyleUsage::paragraph_ids(para));
                let Ok(para) = self.get_cell_paragraph_mut(s, p, c, cell, cp) else {
                    continue;
                };
                para.style_id = prev.style_id;
                para.para_shape_id = prev.para_shape_id;
                para.char_shapes = prev.char_shapes;
                para.line_segs = prev.line_segs;
                para.file_lines = prev.file_lines;
                para.file_rows = prev.file_rows;
                para.cell_vpos_reset = prev.cell_vpos_reset;
                para.cell_format_vpos_dirty = false;
                if let Some(old) = old_spaces {
                    let new = SpaceStyleUsage::paragraph_ids(para);
                    usage_changed |=
                        old != new && Arc::make_mut(&mut self.styles.space_usage).replace_table(&old, &new);
                }
                changed = true;
            }
        }
        if !changed {
            return false;
        }
        if usage_changed {
            // 공백 글자 모양의 표 쓰임이 바뀌었다 — 그 모양의 해소 값이 달라질 수 있다.
            self.refresh_range_style_definitions(true);
        }
        // 칸 문단 목록의 vpos 사다리(종전 배치 끝의 `flush_cell_format_vpos` 가 이 칸에 하던 것).
        let styles = &self.styles;
        let dpi = self.dpi;
        let hwp3 = self.document.layout_profile().hwp3_layout();
        if let Some(Control::Table(t)) = self.document.sections[s].paragraphs[p].controls.get_mut(c) {
            if let Some(cell) = t.cells.get_mut(cell) {
                crate::document_core::commands::ladder_cell_format_vpos(
                    &mut cell.paragraphs,
                    styles,
                    dpi,
                    hwp3,
                );
            }
        }
        let key = (span.section, span.para);
        pass.events.lock().unwrap().entry(key).or_insert_with(|| match &change.format {
            Format::Paragraph(..) | Format::Style { .. } => DocumentEvent::ParaFormatChanged { section: key.0, para: key.1 },
            Format::Character(_) => {
                DocumentEvent::CharFormatChanged { section: key.0, para: key.1, start: 0, end: first_len }
            }
        });
        true
    }

    /// 칸 리플로우가 쓸 해소 — 종전처럼 지금 문서로 새로 푼 것(`resolve_render_styles`). 한 번의 방문 동안 같이 쓴다.
    fn ensure_cell_reflow_styles(&mut self) {
        let stamp = [
            self.document.doc_info.char_shapes.len(),
            self.document.doc_info.para_shapes.len(),
            self.document.doc_info.border_fills.len(),
            self.document.doc_info.tab_defs.len(),
        ];
        if self.cell_reflow_styles.as_ref().is_none_or(|(s, _)| *s != stamp) {
            self.cell_reflow_styles = Some((stamp, Arc::new(self.resolve_render_styles())));
        }
    }

    /// 보이는 쪽과 다음 쪽의 표 행.
    pub(crate) fn prepare_cell_format_page(&mut self, page: u32) {
        if !self.cell_range_pending() {
            return;
        }
        use crate::renderer::pagination::PageItem;
        let mut rows = Vec::new();
        for index in [page, page.saturating_add(1)] {
            let Ok((published, _, _)) = self.find_page(index) else {
                continue;
            };
            let section = published.section_index;
            for item in published.column_contents.iter().flat_map(|c| &c.items) {
                match item {
                    PageItem::PartialTable { para_index, control_index, start_row, end_row, .. } => {
                        rows.push((section, *para_index, *control_index, *start_row..*end_row))
                    }
                    PageItem::Table { para_index, control_index } => {
                        rows.push((section, *para_index, *control_index, 0..usize::MAX))
                    }
                    _ => {}
                }
            }
        }
        for (s, p, c, r) in rows {
            self.resolve_cell_format_rows(s, p, c, r);
        }
    }

    /// 남은 칸을 모두 — 원문 전체가 필요한 경계(저장·스냅샷·구역 쪽 나눔·표 구조 편집).
    pub(crate) fn finish_cell_range_passes(&mut self) {
        if !self.cell_range_pending() {
            return;
        }
        let spans: Vec<(usize, usize, usize)> = self
            .interactive_layout
            .ranges
            .iter()
            .filter(|pass| pass.cell_span_pending())
            .filter_map(|pass| {
                let span = pass.cell_span()?;
                Some((span.section, pass.current_para(span.section, span.para)?, span.control))
            })
            .collect();
        for (s, p, c) in spans {
            let n = match self
                .document
                .sections
                .get(s)
                .and_then(|x| x.paragraphs.get(p))
                .and_then(|x| x.controls.get(c))
            {
                Some(Control::Table(t)) => t.cells.len(),
                _ => 0,
            };
            self.resolve_cells(s, p, c, 0..n);
        }
        self.interactive_layout.ranges.retain(|pass| pass.cell_span().is_none() || pass.cell_span_pending());
    }

    /// 쉬는 동안, 뒤쪽 잇기의 다음 창이 잴 행의 칸을 먼저 받는다 — 한 걸음이 칸 서식(칸마다 줄 다시 나눔)과 창 측정을 함께
    /// 다 하지 않게 한다(1,000쪽 4열 표 글자 크기: 한 걸음 최대 60ms). 이번 걸음에 칸을 받았으면 true(측정은 다음 걸음).
    /// 칸 리플로우가 쓰는 새 해소는 한 번의 방문마다 한 번 푼다(문서 전체를 훑는다) — 창 하나를 한 번에 받는다.
    pub(crate) fn pre_resolve_row_tail_cells(&mut self, _started: f64, _budget: f64) -> bool {
        let Some((s, p, c, rows)) = self.row_tail_band_rows() else {
            return false;
        };
        let before = self.interactive_layout.range_visits;
        self.resolve_cell_format_rows(s, p, c, rows);
        self.interactive_layout.range_visits != before
    }

    /// 쉬는 동안 — 남은 칸을 예산만큼(칸 목록 차례). 다 했으면 true.
    pub(crate) fn step_cell_range_passes(&mut self, started: f64, budget: f64) -> bool {
        const CHUNK: usize = 64;
        loop {
            // 아직 방문하지 않은 칸이 있는 첫 명령과 그 다음 칸.
            let mut target = None;
            for pass in &mut self.interactive_layout.ranges {
                let Some(span) = pass.cell_span() else {
                    continue;
                };
                while pass.cell_next < span.cells.len() && pass.cell_visited.contains(&span.cells[pass.cell_next]) {
                    pass.cell_next += 1;
                }
                if pass.cell_next < span.cells.len() {
                    if let Some(p) = pass.current_para(span.section, span.para) {
                        target = Some((span.section, p, span.control, span.cells[pass.cell_next]));
                        break;
                    }
                }
            }
            let Some((s, p, c, next)) = target else {
                break;
            };
            let n = match self
                .document
                .sections
                .get(s)
                .and_then(|x| x.paragraphs.get(p))
                .and_then(|x| x.controls.get(c))
            {
                Some(Control::Table(t)) => t.cells.len(),
                _ => 0,
            };
            if next >= n || !self.resolve_cells_progress(s, p, c, next, (next + CHUNK).min(n)) {
                // 표가 달라졌다(검사한 모양과 다름) — 이 명령은 더 할 수 없다.
                break;
            }
            if super::super::typeset_tail::now_ms() - started >= budget {
                return false;
            }
        }
        self.interactive_layout.ranges.retain(|pass| pass.cell_span().is_none() || pass.cell_span_pending());
        !self.cell_range_pending()
    }

    /// `step_cell_range_passes` 의 한 조각 — 칸 `from..to` 를 방문한다. 하나라도 이 명령의 칸이 남았으면 진행했는지 돌려준다.
    fn resolve_cells_progress(&mut self, s: usize, p: usize, c: usize, from: usize, to: usize) -> bool {
        let before: usize = self.interactive_layout.ranges.iter().map(|pass| pass.cell_visited.len()).sum();
        self.resolve_cells(s, p, c, from..to);
        let after: usize = self.interactive_layout.ranges.iter().map(|pass| pass.cell_visited.len()).sum();
        if after == before {
            // 방문할 수 없었다(표 모양이 달라짐 등) — 남은 칸을 방문한 것으로 치고 명령을 닫는다.
            for pass in &mut self.interactive_layout.ranges {
                if let Some(span) = pass.cell_span() {
                    if span.section == s && span.control == c {
                        pass.cell_visited.extend(span.cells.iter().copied());
                    }
                }
            }
            return false;
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use crate::document_core::DocumentCore;

    fn table_core() -> DocumentCore {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();
        core.create_table_native(0, 0, 0, 40, 3).unwrap();
        core
    }

    fn table(core: &DocumentCore) -> (usize, usize) {
        core.document.sections[0].paragraphs.iter().enumerate()
            .find_map(|(p, para)| para.controls.iter().position(|c| matches!(c, crate::model::control::Control::Table(_))).map(|c| (p, c)))
            .unwrap()
    }

    fn cell_state(core: &DocumentCore, para: usize, control: usize) -> Vec<String> {
        (0..120)
            .map(|cell| {
                let p = core.get_cell_paragraph_ref(0, para, control, cell, 0).unwrap();
                format!("{} {} {:?} {:?} {:?} {:?}", p.style_id, p.para_shape_id, p.char_shapes, p.line_segs, p.file_lines, p.file_rows)
            })
            .collect()
    }

    /// 칸 범위 스타일 = 칸마다 건 스타일. 되돌리면 스타일 번호까지 처음 그대로다.
    #[test]
    fn cell_range_style_matches_per_cell_style_and_undoes() {
        let mut each = table_core();
        let mut range = table_core();
        let (para, control) = table(&each);
        for core in [&mut each, &mut range] {
            for cell in 0..120 {
                core.insert_text_in_cell_native(0, para, control, cell, 0, 0, "칸 글").unwrap();
            }
        }
        // 여는 단계가 남긴 파일 줄도 되돌아온다(새 표 조판이 그 줄을 읽는다).
        for core in [&mut each, &mut range] {
            let p = core.get_cell_paragraph_mut(0, para, control, 3, 0).unwrap();
            let line_segs = vec![crate::model::paragraph::LineSeg { line_height: 1_600, ..p.line_segs[0].clone() }];
            p.file_lines = Some(Box::new(crate::model::paragraph::FileLines { line_segs, axis_shift: 0, stale_at: None }));
            // 한 줄짜리 칸이라 편집으로는 남는 줄이 없다. 되돌리기가 이 값을 돌려놓는지 보려고 하나 남은 것으로 둔다.
            p.file_rows = Some(1);
        }
        let style = each.document.doc_info.styles.iter().position(|s| s.style_type == 0 && s.para_shape_id != 0).unwrap_or(1);
        let before = cell_state(&range, para, control);
        each.begin_batch_native().unwrap();
        for cell in 0..120 {
            each.apply_cell_style_native_ex(0, para, control, cell, 0, style, true).unwrap();
        }
        each.end_batch_native().unwrap();
        range.set_typeset_tail_deferral(true);
        let json = format!(r#"{{"styleId":{style},"styleReset":true}}"#);
        let mut history = range.apply_cell_range_format(0, para, control, (0..120).collect(), &json, 0, Some(true)).unwrap();
        range.flush_typeset_tail();
        assert_eq!(cell_state(&range, para, control), cell_state(&each, para, control));
        for page in 0..each.page_count() {
            assert_eq!(range.get_page_layer_tree_native(page).unwrap(), each.get_page_layer_tree_native(page).unwrap(), "{page}쪽");
        }
        range.swap_body_range_format(&mut history, 0).unwrap();
        range.flush_typeset_tail();
        assert_eq!(cell_state(&range, para, control), before);
    }
}
