//! [hwpx-cowork] 2026-12-22 조판 묶음 — 별도 작업자(Worker)의 사본 엔진이 끝까지 짠 조판을 화면 쪽 엔진이 받는다.
//!
//! 화면 쪽 문서에 들어온 바꾸는 호출을 작업자의 사본 문서도 차례대로 똑같이 받는다. 엔진은 같은 입력에 같은 조판을 내므로,
//! 뒤쪽 조판(`typeset_tail`·`interactive_layout`)은 작업자가 끝내고 화면 쪽은 결과만 받는다. 화면 쪽이 하는 일은
//! 결과를 풀고, 문단마다 지문을 견주고, 보통 쪽 나눔 후처리(쪽 번호·머리말·바탕쪽)를 하는 것뿐이다.
//!
//! - 작업자: `set_layout_export(true)` → 호출 따라 하기 → `prepare_layout_package`(예산만큼) → `take_layout_package`.
//! - 화면 쪽: `layout_work_request`(맡길 구역) → `offer_layout_package` → 다음 `step_typeset_tail` 들이 예산 안에서 받는다.
//! - 지문이 하나라도 다르거나 그 사이 문서가 바뀌었으면 묶음을 버린다. 그러면 화면 쪽이 종전처럼 스스로 짠다.
//!   받은 결과가 틀려서 화면이 달라지는 일은 없어야 하므로, 확실하지 않으면 늘 버리는 쪽을 고른다.
//! - 체크포인트는 풀지 않고 들고 있다가 다음 편집이 쓸 하나만 푼다(`renderer::typeset::section::checkpoints`).
use super::typeset_tail::now_ms;
use super::DocumentCore;
use crate::model::control::Control;
use crate::model::paragraph::{FileLines, LineSeg, Paragraph, SpaceMetric};
use crate::renderer::height_measurer::{MeasuredParagraph, MeasuredSection, MeasuredTable};
use crate::renderer::page_pool::{self, PageBlobs};
use crate::renderer::pagination::{PageContent, PaginationResult};
use crate::renderer::typeset::{PackedCheckpoints, SectionCheckpoints};
use serde::{Deserialize, Serialize};
use std::hash::{Hash, Hasher};
use std::sync::Arc;

/// 측정한 문단을 묶는 단위. 한 덩이를 푸는 시간이 걸음 예산보다 짧아야 한다.
const MEASURED_CHUNK: usize = 256;

pub(crate) use page_pool::Span;

/// 문단이 가진 조판 결과(줄과 그 줄에 딸린 표지). 나머지 필드는 원본이라 옮기지 않고 지문으로만 견준다.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct ParagraphRows {
    line_segs: Vec<LineSeg>,
    hwp3_saved_space_corrections: Vec<(u32, i16)>,
    layout_space_metrics: Vec<(u32, SpaceMetric)>,
    layout_object_projection: bool,
    layout_float_band: bool,
    layout_only_fill_lines: usize,
    source_line_seg_vertical_pos: Option<Vec<i32>>,
    layout_rebased_body_axis: bool,
    layout_source_text_partition: bool,
    layout_original_body_line: Option<Box<LineSeg>>,
    file_lines: Option<Box<FileLines>>,
    file_rows: Option<u32>,
    stored_text_partition_dirty: bool,
    cell_vpos_reset: Option<bool>,
    stored_flow_shifted: bool,
    stored_flow_moved: i32,
}

impl ParagraphRows {
    fn of(para: &Paragraph) -> Self {
        Self {
            line_segs: para.line_segs.clone(),
            hwp3_saved_space_corrections: para.hwp3_saved_space_corrections.clone(),
            layout_space_metrics: para.layout_space_metrics.clone(),
            layout_object_projection: para.layout_object_projection,
            layout_float_band: para.layout_float_band,
            layout_only_fill_lines: para.layout_only_fill_lines,
            source_line_seg_vertical_pos: para.source_line_seg_vertical_pos.clone(),
            layout_rebased_body_axis: para.layout_rebased_body_axis,
            layout_source_text_partition: para.layout_source_text_partition,
            layout_original_body_line: para.layout_original_body_line.clone(),
            file_lines: para.file_lines.clone(),
            file_rows: para.file_rows,
            stored_text_partition_dirty: para.stored_text_partition_dirty,
            cell_vpos_reset: para.cell_vpos_reset,
            stored_flow_shifted: para.stored_flow_shifted,
            stored_flow_moved: para.stored_flow_moved,
        }
    }

    fn swap(&mut self, para: &mut Paragraph) {
        use std::mem::swap;
        swap(&mut self.line_segs, &mut para.line_segs);
        swap(&mut self.hwp3_saved_space_corrections, &mut para.hwp3_saved_space_corrections);
        swap(&mut self.layout_space_metrics, &mut para.layout_space_metrics);
        swap(&mut self.layout_object_projection, &mut para.layout_object_projection);
        swap(&mut self.layout_float_band, &mut para.layout_float_band);
        swap(&mut self.layout_only_fill_lines, &mut para.layout_only_fill_lines);
        swap(&mut self.source_line_seg_vertical_pos, &mut para.source_line_seg_vertical_pos);
        swap(&mut self.layout_rebased_body_axis, &mut para.layout_rebased_body_axis);
        swap(&mut self.layout_source_text_partition, &mut para.layout_source_text_partition);
        swap(&mut self.layout_original_body_line, &mut para.layout_original_body_line);
        swap(&mut self.file_lines, &mut para.file_lines);
        swap(&mut self.file_rows, &mut para.file_rows);
        swap(&mut self.stored_text_partition_dirty, &mut para.stored_text_partition_dirty);
        swap(&mut self.cell_vpos_reset, &mut para.cell_vpos_reset);
        swap(&mut self.stored_flow_shifted, &mut para.stored_flow_shifted);
        swap(&mut self.stored_flow_moved, &mut para.stored_flow_moved);
    }
}

/// 본문 문단의 지문. 조판이 읽는 원본과 본문 줄을 담는다.
///
/// 표 칸 안의 줄은 담지 않는다. 화면이 그 쪽을 그릴 때 미리 재기도 해서(`prepare_cell_geometry`) 작업자와 시점이 다를 수 있다.
/// 칸의 원본(글·모양·크기)은 담으므로 원본이 갈라지면 잡힌다.
pub(crate) fn paragraph_digest(para: &Paragraph) -> u64 {
    fn source<H: Hasher>(para: &Paragraph, h: &mut H) {
        para.text.hash(h);
        (para.para_shape_id, para.style_id, para.char_count, para.raw_break_type).hash(h);
        std::mem::discriminant(&para.column_type).hash(h);
        for shape in &para.char_shapes {
            (shape.start_pos, shape.char_shape_id).hash(h);
        }
        para.char_offsets.len().hash(h);
        para.char_offsets.last().hash(h);
        para.field_ranges.len().hash(h);
        for tab in &para.tab_extended {
            tab.hash(h);
        }
        para.controls.len().hash(h);
        for control in &para.controls {
            control_source(control, h);
        }
    }
    fn common<H: Hasher>(common: &crate::model::shape::CommonObjAttr, h: &mut H) {
        (common.width, common.height, common.horizontal_offset, common.vertical_offset).hash(h);
        (common.z_order, common.treat_as_char).hash(h);
    }
    fn control_source<H: Hasher>(control: &Control, h: &mut H) {
        std::mem::discriminant(control).hash(h);
        match control {
            Control::Table(table) => {
                (table.row_count, table.col_count, table.cell_spacing, table.border_fill_id).hash(h);
                (table.outer_margin_left, table.outer_margin_right).hash(h);
                (table.outer_margin_top, table.outer_margin_bottom, table.repeat_header).hash(h);
                common(&table.common, h);
                for cell in &table.cells {
                    (cell.row, cell.col, cell.row_span, cell.col_span).hash(h);
                    (cell.width, cell.height, cell.border_fill_id, cell.text_direction).hash(h);
                    (cell.padding.left, cell.padding.right, cell.padding.top, cell.padding.bottom).hash(h);
                    (cell.line_wrap, cell.apply_inner_margin, cell.is_header).hash(h);
                    std::mem::discriminant(&cell.vertical_align).hash(h);
                    cell.paragraphs.len().hash(h);
                    for para in &cell.paragraphs {
                        source(para, h);
                    }
                }
            }
            Control::Shape(shape) => common(shape.common(), h),
            Control::Picture(picture) => common(&picture.common, h),
            Control::Equation(equation) => common(&equation.common, h),
            Control::Header(header) => header.paragraphs.iter().for_each(|p| source(p, h)),
            Control::Footer(footer) => footer.paragraphs.iter().for_each(|p| source(p, h)),
            Control::Footnote(note) => note.paragraphs.iter().for_each(|p| source(p, h)),
            Control::Endnote(note) => note.paragraphs.iter().for_each(|p| source(p, h)),
            _ => {}
        }
    }
    let mut h = std::collections::hash_map::DefaultHasher::new();
    source(para, &mut h);
    for seg in &para.line_segs {
        (seg.text_start, seg.vertical_pos, seg.line_height, seg.text_height).hash(&mut h);
        (seg.baseline_distance, seg.line_spacing, seg.column_start, seg.segment_width, seg.tag).hash(&mut h);
    }
    (para.layout_object_projection, para.layout_float_band, para.layout_only_fill_lines).hash(&mut h);
    (para.layout_rebased_body_axis, para.layout_source_text_partition).hash(&mut h);
    (para.stored_text_partition_dirty, para.interactive_format_dirty).hash(&mut h);
    h.finish()
}

#[derive(Serialize, Deserialize)]
struct WireSection {
    index: usize,
    /// 구역 조판의 문단 밖 입력(용지·단·각주 모양·호환 정책·모양 수). 화면 쪽이 같은 함수로 만들어 견준다.
    inputs: String,
    digests: Vec<u64>,
    /// 문단마다 줄 묶음의 자리.
    rows: Vec<Span>,
    measured_paragraphs: Vec<Span>,
    measured_tables: Vec<Span>,
    result: Span,
    pages: Vec<u32>,
    checkpoints: PackedCheckpoints,
    /// 나뉜 칸이 미룬 개체 띠: (칸 경로, 컷, 띠).
    bands: Vec<(Vec<u32>, usize, usize)>,
}

#[derive(Serialize, Deserialize)]
struct Wire {
    sections: Vec<WireSection>,
    blobs: Vec<Span>,
}

fn put<T: Serialize>(data: &mut Vec<u8>, value: &T) -> Option<Span> {
    let start = data.len();
    bincode::serialize_into(&mut *data, value).ok()?;
    Some(Span { start: start as u32, len: (data.len() - start) as u32 })
}

/// 쪽 나눔 한 번이 낸 구역 조판(쪽 번호 잇기 같은 후처리 전). 작업자 엔진만 남긴다.
pub(crate) struct RawSectionLayout {
    pub(crate) revision: u64,
    pub(crate) inputs: String,
    pub(crate) result: PaginationResult,
}

/// 작업자 엔진의 상태. `None` 이면 화면 쪽(또는 서버) 엔진이다.
#[derive(Default)]
pub(crate) struct LayoutExport {
    pub(crate) raw: Vec<Option<RawSectionLayout>>,
    /// 후처리 전 결과가 없어 구역 조판을 한 번 더 시킨 구역(되풀이하지 않는다).
    forced: std::collections::HashSet<usize>,
    /// 호출을 따라 하는 동안에는 쪽을 나누지 않는다. 맡은 구역을 짤 때 푼다.
    pub(crate) waiting: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrepareState {
    Pending,
    Ready,
    /// 이 구역은 묶어 보낼 수 없다(미주 등). 화면 쪽이 스스로 짠다.
    Unsupported,
}

/// 화면 쪽이 받은 구역 하나.
struct SuppliedSection {
    wire: WireSection,
    revision: u64,
    verified: usize,
    measured: MeasuredSection,
    pages: Vec<PageContent>,
    ready: bool,
}

/// 줄을 받기 전 문단의 상태 — 지문이 다르면 되돌려 놓고 스스로 짠다.
struct ReplacedRows {
    at: (usize, usize),
    rows: ParagraphRows,
    dirty: bool,
    reflow: bool,
    spacing: bool,
    fresh: bool,
}

/// 화면 쪽에 남아 있던 조판의 종류.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Remaining {
    /// 구역 전체의 줄·측정·조판(`interactive_layout`).
    Interactive,
    /// 측정은 끝났고 뒤쪽 조판만(`typeset_tail`).
    Tail,
    /// 표의 행 창(`table_window`) — 원본은 다 바뀌었고 뒤 행의 측정·조판이 남았다.
    Rows,
}

pub(crate) struct SuppliedLayout {
    data: Arc<PageBlobs>,
    remaining: Remaining,
    /// 측정도 받는다. 멈춘 뒤 글자를 친 문단은 화면 쪽 측정이 아직 옛 글의 것이다.
    with_measured: bool,
    interactive_revision: u64,
    sections: Vec<SuppliedSection>,
    replaced: Vec<ReplacedRows>,
    /// 문단 밖 입력이 달라 쓰지 않은 구역 수.
    pub(crate) mismatched: u64,
}

/// 쪽 나눔이 측정·조판 대신 쓰는 구역 결과.
pub(crate) struct ReadySection {
    pub(crate) measured: Option<MeasuredSection>,
    pub(crate) result: PaginationResult,
    pub(crate) checkpoints: SectionCheckpoints,
    pub(crate) bands: Vec<(Vec<u32>, usize, usize)>,
}

impl SuppliedLayout {
    /// `idx` 구역의 준비가 끝났고 문단 밖 입력도 같으면 내준다.
    pub(crate) fn take_ready(&mut self, idx: usize, inputs: &str) -> Option<ReadySection> {
        let at = self.sections.iter().position(|s| s.wire.index == idx && s.ready)?;
        let supplied = self.sections.swap_remove(at);
        if supplied.wire.inputs != inputs {
            self.mismatched += 1;
            return None;
        }
        let mut result: PaginationResult = self.data.read(supplied.wire.result)?;
        result.pages = supplied.pages;
        Some(ReadySection {
            measured: self.with_measured.then_some(supplied.measured),
            result,
            checkpoints: SectionCheckpoints::from_packed(supplied.wire.checkpoints, Arc::clone(&self.data)),
            bands: supplied.wire.bands,
        })
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.sections.is_empty()
    }
}

/// 문단 목록의 모든 표 칸을 경로와 함께 훑는다(경로 = 문단·개체·칸을 되풀이).
fn walk_cells(paragraphs: &[Paragraph], path: &mut Vec<u32>, visit: &mut impl FnMut(&[u32], usize)) {
    for (pi, para) in paragraphs.iter().enumerate() {
        for (ci, control) in para.controls.iter().enumerate() {
            let Control::Table(table) = control else { continue };
            for (cell_index, cell) in table.cells.iter().enumerate() {
                path.extend([pi as u32, ci as u32, cell_index as u32]);
                visit(path, cell as *const crate::model::table::Cell as usize);
                walk_cells(&cell.paragraphs, path, visit);
                path.truncate(path.len() - 3);
            }
        }
    }
}

/// 경로가 가리키는 칸의 주소.
pub(crate) fn cell_at_path(paragraphs: &[Paragraph], path: &[u32]) -> Option<usize> {
    let (step, rest) = path.split_at_checked(3)?;
    let control = paragraphs.get(step[0] as usize)?.controls.get(step[1] as usize)?;
    let Control::Table(table) = control else { return None };
    let cell = table.cells.get(step[2] as usize)?;
    if rest.is_empty() {
        Some(cell as *const crate::model::table::Cell as usize)
    } else {
        cell_at_path(&cell.paragraphs, rest)
    }
}

/// 구역 조판이 읽는 문단 밖 입력의 표지.
pub(crate) fn section_inputs(
    section: &crate::model::document::Section,
    column_def: &crate::model::page::ColumnDef,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    policy: impl std::fmt::Debug,
) -> String {
    let def = &section.section_def;
    format!(
        "{:?}|{:?}|{:?}|{:?}|{}|{}|{}|{}|{}|{:?}",
        def.page_def,
        column_def,
        def.footnote_shape,
        def.endnote_shape,
        def.hide_empty_line,
        def.column_spacing,
        def.default_tab_spacing,
        styles.char_styles.len(),
        styles.para_styles.len(),
        policy,
    )
}

impl DocumentCore {
    /// 작업자 엔진으로 쓴다. 뒤쪽 미루기도 함께 켜서 호출을 따라 하는 동안 끝까지 짜지 않는다.
    pub fn set_layout_export(&mut self, enabled: bool) {
        self.layout_export = enabled.then(LayoutExport::default);
        self.set_typeset_tail_deferral(enabled);
        if let Some(export) = &mut self.layout_export {
            export.waiting = true;
        }
    }

    /// 화면 쪽: 지금 작업자에게 맡길 수 있는 구역. 비어 있으면 스스로 짠다.
    pub fn layout_work_request(&self) -> Vec<usize> {
        // 칸 범위 서식은 칸 원본에 펼칠 것이 남아 있어 결과만 받을 수 없다 — 화면 쪽이 창마다 잇고, 다 펼치면 나머지를 맡긴다.
        // 미룬 칸 글(`row_text`)도 다음 걸음이 먼저 원본 쪽에 발행한다.
        if self.batch_mode || self.progressive_open_pending() || self.row_text.is_some() || self.cell_range_pending() {
            return Vec::new();
        }
        let Some(remaining) = self.remaining_layout() else { return Vec::new() };
        if remaining == Remaining::Rows && !self.row_tail_is_worth_sending() {
            return Vec::new();
        }
        let mut sections: Vec<usize> =
            self.dirty_sections.iter().enumerate().filter(|(_, dirty)| **dirty).map(|(index, _)| index).collect();
        sections.extend(self.typeset_tail_job.as_ref().map(|job| job.config.section_index));
        sections.extend(self.row_tail.as_ref().map(|row| row.section));
        sections.sort_unstable();
        sections.dedup();
        sections
    }

    fn remaining_layout(&self) -> Option<Remaining> {
        if self.interactive_layout.pending {
            Some(Remaining::Interactive)
        } else if self.row_tail.is_some() {
            Some(Remaining::Rows)
        } else {
            self.typeset_tail_job.is_some().then_some(Remaining::Tail)
        }
    }

    /// 표 하나의 측정은 한 덩이로 풀어야 한다. 칸이 아주 많은 표는 푸는 걸음이 행 창 한 번보다 길어 화면 쪽이 창마다 잇는다.
    fn row_tail_is_worth_sending(&self) -> bool {
        const MAX_CELLS: usize = 12_000;
        self.row_tail.as_ref().and_then(|row| self.measured_sections.get(row.section)).is_some_and(|measured| {
            measured.tables.iter().all(|table| {
                // [hwpx-cowork] 2026-12-23 새 길로 잰 표는 칸마다의 옛 측정이 비어 있다 — 칸 수는 표의 입력에서 센다.
                let cells = table.spec.as_ref().map_or(table.cells.len(), |spec| spec.cells.len());
                cells.max(table.row_heights.len()) <= MAX_CELLS
            })
        })
    }

    /// 작업자: 맡은 구역을 `budget_ms` 동안 짠다.
    pub fn prepare_layout_package(&mut self, sections: &[usize], budget_ms: f64) -> PrepareState {
        if self.layout_export.is_none() || self.batch_mode {
            return PrepareState::Unsupported;
        }
        let started = now_ms();
        if self.layout_export.as_mut().is_some_and(|export| std::mem::take(&mut export.waiting)) {
            // 기다리는 동안 쌓인 변경을 한 번에 나눈다.
            let changed = self.dirty_sections.iter().any(|dirty| *dirty)
                || !self.reshaped_sections.is_empty()
                || self.interactive_layout.format_cursor.is_some();
            if changed {
                self.layout_after_change();
            }
        }
        // 미룬 칸 글의 쪽 나눔은 화면 쪽이 조각조각 잇는다 — 사본은 그 진행을 따라 하지 않고 여기서 끝낸다.
        if self.deferred_pagination_descriptor.is_some() {
            self.flush_deferred_pagination();
        }
        loop {
            while self.typeset_tail_pending() {
                self.step_typeset_tail(budget_ms);
                if now_ms() - started >= budget_ms {
                    return PrepareState::Pending;
                }
            }
            let missing = sections.iter().copied().find(|&index| !self.has_raw_layout(index));
            let Some(index) = missing else { break };
            if index >= self.document.sections.len() {
                return PrepareState::Unsupported;
            }
            let forced = self.layout_export.as_mut().is_some_and(|export| export.forced.insert(index));
            if !forced {
                return PrepareState::Unsupported;
            }
            self.mark_section_pagination_dirty(index);
            self.paginate();
        }
        if let Some(export) = &mut self.layout_export {
            export.forced.clear();
        }
        let supported = sections.iter().all(|&index| {
            let raw = &self.layout_export.as_ref().and_then(|export| export.raw[index].as_ref());
            raw.is_some_and(|raw| raw.result.endnotes.is_empty() && raw.result.endnote_paragraphs.is_empty())
                && self.typeset_checkpoints.get(index).is_some_and(Option::is_some)
        });
        if supported { PrepareState::Ready } else { PrepareState::Unsupported }
    }

    fn has_raw_layout(&self, index: usize) -> bool {
        let revision = self.render_normalization.section_revisions.get(index).copied().unwrap_or(0);
        self.dirty_sections.get(index) == Some(&false)
            && self.layout_export.as_ref().is_some_and(|export| {
                export.raw.get(index).and_then(Option::as_ref).is_some_and(|raw| raw.revision == revision)
            })
    }

    /// 작업자: 다 짠 구역들을 한 덩이 바이트로.
    pub fn take_layout_package(&self, sections: &[usize]) -> Option<Vec<u8>> {
        let export = self.layout_export.as_ref()?;
        let mut data = Vec::new();
        let _pool = page_pool::collect();
        let mut wires = Vec::with_capacity(sections.len());
        let has_bands = crate::renderer::layout::split_cell_deferred_bands_any(self.split_cell_doc_id);
        for &index in sections {
            let raw = export.raw.get(index)?.as_ref()?;
            let paragraphs = &self.document.sections.get(index)?.paragraphs;
            let measured = self.measured_sections.get(index)?;
            let store = self.typeset_checkpoints.get(index)?.as_ref()?;
            let bands = if has_bands {
                let _doc = crate::renderer::layout::split_cell_doc_scope(self.split_cell_doc_id);
                let mut out = Vec::new();
                walk_cells(self.section_render_paragraphs(index), &mut Vec::new(), &mut |path, key| {
                    for (cut, band) in crate::renderer::layout::split_cell_deferred_cuts_of_cell(key) {
                        out.push((path.to_vec(), cut, band));
                    }
                });
                out
            } else {
                Vec::new()
            };
            wires.push(WireSection {
                index,
                inputs: raw.inputs.clone(),
                digests: paragraphs.iter().map(paragraph_digest).collect(),
                rows: paragraphs
                    .iter()
                    .map(|para| put(&mut data, &ParagraphRows::of(para)))
                    .collect::<Option<_>>()?,
                measured_paragraphs: measured
                    .fallback_paragraphs
                    .chunks(MEASURED_CHUNK)
                    .map(|chunk| put(&mut data, &chunk))
                    .collect::<Option<_>>()?,
                measured_tables: measured
                    .tables
                    .iter()
                    .map(|table| put(&mut data, table))
                    .collect::<Option<_>>()?,
                pages: raw.result.pages.iter().map(page_pool::intern).collect::<Option<_>>()?,
                result: put(&mut data, &raw.result.without_pages())?,
                checkpoints: store.checkpoints.pack(&mut data),
                bands,
            });
        }
        let blobs = page_pool::take_blobs()
            .into_iter()
            .map(|blob| {
                let start = data.len() as u32;
                data.extend_from_slice(&blob);
                Span { start, len: blob.len() as u32 }
            })
            .collect();
        let header = bincode::serialize(&Wire { sections: wires, blobs }).ok()?;
        let mut out = Vec::with_capacity(4 + header.len() + data.len());
        out.extend_from_slice(&(header.len() as u32).to_le_bytes());
        out.extend_from_slice(&header);
        out.extend_from_slice(&data);
        Some(out)
    }

    /// 화면 쪽: 묶음을 걸어 둔다. 다음 `step_typeset_tail` 들이 예산 안에서 받는다.
    pub fn offer_layout_package(&mut self, bytes: Vec<u8>) -> bool {
        let wanted = self.layout_work_request();
        let Some((wire, data)) = parse(bytes) else { return false };
        let revision = |index: usize| self.render_normalization.section_revisions.get(index).copied().unwrap_or(0);
        let fits = !wanted.is_empty()
            && wire.sections.iter().any(|section| wanted.contains(&section.index))
            && wire.sections.iter().all(|section| {
                self.document.sections.get(section.index).is_some_and(|s| {
                    s.paragraphs.len() == section.digests.len() && section.rows.len() == section.digests.len()
                })
            });
        if !fits {
            return false;
        }
        let sections = wire
            .sections
            .into_iter()
            .filter(|section| wanted.contains(&section.index))
            .map(|wire| SuppliedSection {
                revision: revision(wire.index),
                verified: 0,
                measured: MeasuredSection { fallback_paragraphs: Vec::new(), tables: Vec::new() },
                pages: Vec::with_capacity(wire.pages.len()),
                ready: false,
                wire,
            })
            .collect();
        let Some(remaining) = self.remaining_layout() else { return false };
        let with_measured =
            remaining != Remaining::Tail || self.typeset_tail_job.as_ref().is_none_or(|job| !self.typeset_tail_current(&job.config));
        self.supplied_layout = Some(SuppliedLayout {
            data: Arc::new(data),
            remaining,
            with_measured,
            interactive_revision: self.interactive_layout.revision,
            sections,
            replaced: Vec::new(),
            mismatched: 0,
        });
        true
    }

    /// 묶음을 버린다(그 사이 문서가 바뀌었다). 아직 확인을 마치지 않은 줄은 되돌린다.
    ///
    /// 작업자는 호출을 따라 하기 전마다 부른다. 표의 행 창·본문 흐름 창은 쪽 나눔을 거치지 않고 쪽을 고치므로,
    /// 앞 호출 때 남긴 후처리 전 조판을 두면 옛 쪽을 보낼 수 있다.
    pub fn drop_layout_package(&mut self) {
        if let Some(export) = &mut self.layout_export {
            export.raw.clear();
            export.forced.clear();
            export.waiting = true;
        }
        let Some(supplied) = self.supplied_layout.take() else { return };
        self.restore_replaced_rows(supplied.replaced);
    }

    fn restore_replaced_rows(&mut self, replaced: Vec<ReplacedRows>) {
        let mut first: Option<(usize, usize)> = None;
        for ReplacedRows { at: (s, p), mut rows, dirty, reflow, spacing, fresh } in replaced.into_iter().rev() {
            let Some(para) = self.document.sections.get_mut(s).and_then(|section| section.paragraphs.get_mut(p)) else {
                continue;
            };
            rows.swap(para);
            para.interactive_format_dirty = dirty;
            para.interactive_format_reflow = reflow;
            para.interactive_format_spacing = spacing;
            para.interactive_format_fresh = fresh;
            if dirty {
                first = Some(first.map_or((s, p), |at| at.min((s, p))));
            }
            self.compose_supplied(s, p);
        }
        if let Some(at) = first {
            let cursor = &mut self.interactive_layout.format_cursor;
            *cursor = Some(cursor.map_or(at, |now| now.min(at)));
        }
    }

    fn compose_supplied(&mut self, s: usize, p: usize) {
        let _tabs = self.styles.section_tab_scope(self.document.sections[s].section_def.default_tab_spacing, self.dpi);
        let composed = crate::renderer::composer::compose_paragraph_with_horizontal_shaping(
            &self.document.sections[s].paragraphs[p],
            &self.styles,
        );
        if let Some(slot) = self.composed.get_mut(s).and_then(|section| section.get_mut(p)) {
            *slot = composed;
        }
        self.mark_paragraph_dirty(s, p);
    }

    /// 줄을 다시 나눌 차례인 문단에 작업자의 줄을 넣는다. 묶음이 없으면 `false` — 스스로 나눈다.
    pub(super) fn take_supplied_rows(&mut self, s: usize, p: usize) -> bool {
        let Some(supplied) = &mut self.supplied_layout else { return false };
        let Some(section) = supplied.sections.iter().find(|section| section.wire.index == s) else { return false };
        let Some(mut rows) = section.wire.rows.get(p).and_then(|&span| supplied.data.read::<ParagraphRows>(span)) else {
            return false;
        };
        let para = &mut self.document.sections[s].paragraphs[p];
        rows.swap(para);
        supplied.replaced.push(ReplacedRows {
            at: (s, p),
            rows,
            dirty: std::mem::take(&mut para.interactive_format_dirty),
            reflow: std::mem::take(&mut para.interactive_format_reflow),
            spacing: std::mem::take(&mut para.interactive_format_spacing),
            fresh: std::mem::take(&mut para.interactive_format_fresh),
        });
        self.interactive_layout.formatted_rows.insert((s, p));
        self.compose_supplied(s, p);
        true
    }

    /// 걸어 둔 묶음을 예산만큼 받는다. `None` 이면 받을 것이 없거나 준비가 끝났다 — 보통 걸음을 잇는다.
    pub(super) fn step_supplied_layout(&mut self, budget_ms: f64) -> Option<super::typeset_tail::TypesetTailState> {
        use super::typeset_tail::TypesetTailState;
        let supplied = self.supplied_layout.as_ref()?;
        let remaining = supplied.remaining;
        let interactive = remaining == Remaining::Interactive;
        let current = Some(remaining) == self.remaining_layout()
            && (!interactive || supplied.interactive_revision == self.interactive_layout.revision)
            && supplied.sections.iter().all(|section| {
                self.render_normalization.section_revisions.get(section.wire.index).copied().unwrap_or(0)
                    == section.revision
            });
        if !current || supplied.is_empty() {
            let control = &self.typeset_resume;
            control.package_rejected.set(control.package_rejected.get() + supplied.mismatched);
            control.package_expired.set(control.package_expired.get() + supplied.sections.len() as u64);
            self.drop_layout_package();
            return None;
        }
        let started = now_ms();
        let over = || now_ms() - started >= budget_ms;
        if interactive && self.interactive_layout.format_cursor.is_some() {
            self.interactive_layout.advancing = true;
            self.step_format_rows(started, budget_ms);
            self.interactive_layout.advancing = false;
            // 미뤄 둔 서식을 원문에 펼치면 원문 세대가 오른다. 이 걸음이 올린 것이므로 묶음은 그대로 맞다(지문으로 다시 확인한다).
            let revisions = &self.render_normalization.section_revisions;
            if let Some(supplied) = &mut self.supplied_layout {
                supplied.interactive_revision = self.interactive_layout.revision;
                for section in &mut supplied.sections {
                    section.revision = revisions.get(section.wire.index).copied().unwrap_or(0);
                }
            }
            return Some(TypesetTailState::Pending);
        }
        let mut supplied = self.supplied_layout.take()?;
        let mut matches = true;
        'sections: for section in supplied.sections.iter_mut().filter(|section| !section.ready) {
            let s = section.wire.index;
            while section.verified < section.wire.digests.len() {
                let p = section.verified;
                let expected = section.wire.digests[p];
                if paragraph_digest(&self.document.sections[s].paragraphs[p]) != expected {
                    // 앞 문단의 서식이 뒤 문단의 줄 자리를 옮긴 경우 — 줄만 다르면 받은 줄로 바꾼다.
                    let rows = interactive.then(|| supplied.data.read::<ParagraphRows>(section.wire.rows[p])).flatten();
                    let Some(mut rows) = rows else {
                        matches = false;
                        break 'sections;
                    };
                    let para = &mut self.document.sections[s].paragraphs[p];
                    rows.swap(para);
                    if paragraph_digest(para) != expected {
                        rows.swap(para);
                        matches = false;
                        break 'sections;
                    }
                    supplied.replaced.push(ReplacedRows {
                        at: (s, p), rows, dirty: false, reflow: false, spacing: false, fresh: false,
                    });
                    self.compose_supplied(s, p);
                }
                section.verified += 1;
                if section.verified % 16 == 0 && over() {
                    break 'sections;
                }
            }
            let measured = &mut section.measured;
            if supplied.with_measured {
                while measured.fallback_paragraphs.len().div_ceil(MEASURED_CHUNK) < section.wire.measured_paragraphs.len() {
                    let at = measured.fallback_paragraphs.len().div_ceil(MEASURED_CHUNK);
                    let chunk = supplied.data.read::<Vec<MeasuredParagraph>>(section.wire.measured_paragraphs[at]);
                    let Some(chunk) = chunk.filter(|chunk| !chunk.is_empty()) else {
                        matches = false;
                        break 'sections;
                    };
                    measured.fallback_paragraphs.extend(chunk);
                    if over() {
                        break 'sections;
                    }
                }
                while measured.tables.len() < section.wire.measured_tables.len() {
                    let table = supplied.data.read::<MeasuredTable>(section.wire.measured_tables[measured.tables.len()]);
                    let Some(table) = table else {
                        matches = false;
                        break 'sections;
                    };
                    measured.tables.push(table);
                    if over() {
                        break 'sections;
                    }
                }
            }
            while section.pages.len() < section.wire.pages.len() {
                let Some(page) = supplied.data.page(section.wire.pages[section.pages.len()]) else {
                    matches = false;
                    break 'sections;
                };
                section.pages.push(page);
                if over() {
                    break 'sections;
                }
            }
            section.ready = true;
        }
        if !matches {
            self.typeset_resume.package_rejected.set(self.typeset_resume.package_rejected.get() + 1);
            self.restore_replaced_rows(std::mem::take(&mut supplied.replaced));
            return None;
        }
        let ready = supplied.sections.iter().all(|section| section.ready);
        if ready {
            supplied.replaced.clear(); // 지문을 모두 확인했다 — 받은 줄이 이 문서의 줄이다.
        }
        self.supplied_layout = Some(supplied);
        if !ready {
            return Some(TypesetTailState::Pending);
        }
        if interactive {
            // 하던 측정·조판은 버리고 받은 것을 쓴다. 저장 줄 투영이 남았으면 그 걸음이 이어지고, 끝나면 쪽 나눔이 받는다.
            let supplied = self.supplied_layout.as_ref()?;
            let ours = |index: usize| supplied.sections.iter().any(|section| section.wire.index == index);
            self.interactive_layout.measuring.take_if(|job| ours(job.section));
            self.interactive_layout.measured.take_if(|(index, _)| ours(*index));
            self.interactive_layout.section.take_if(|(job, _)| ours(job.section_index));
            return None;
        }
        if let Some(row) = self.row_tail.take() {
            self.row_paint = None;
            self.dirty_sections[row.section] = true;
            self.paginate();
            return Some(if self.typeset_tail_pending() { TypesetTailState::Pending } else { TypesetTailState::Complete });
        }
        // 멈춰 둔 조판을 버리고 받은 조판으로 마무리한다.
        let with_measured = self.supplied_layout.as_ref().is_some_and(|supplied| supplied.with_measured);
        let job = self.typeset_tail_job.take()?;
        if !with_measured && !self.typeset_tail_current(&job.config) {
            self.typeset_tail_job = Some(job);
            self.drop_layout_package();
            return None;
        }
        self.typeset_resume.tail_completed.set(self.typeset_resume.tail_completed.get() + 1);
        self.interactive_layout.reshaped.remove(&job.config.section_index);
        self.interactive_layout.reshaped_pages.clear();
        self.dirty_sections[job.config.section_index] = true;
        self.paginate();
        Some(if self.typeset_tail_pending() { TypesetTailState::Pending } else { TypesetTailState::Complete })
    }
}

fn parse(bytes: Vec<u8>) -> Option<(Wire, PageBlobs)> {
    let len = u32::from_le_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
    let mut wire: Wire = bincode::deserialize(bytes.get(4..4 + len)?).ok()?;
    let blobs = std::mem::take(&mut wire.blobs);
    Some((wire, PageBlobs::new(bytes, 4 + len, blobs)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_core::typeset_tail::TypesetTailState;

    const LINE: &str = "작업자가 짠 조판을 받은 문서가 스스로 끝까지 짠 문서와 같은 쪽을 내는지 보려고 여러 줄에 걸치게 넣는 시험 글입니다. ";

    fn many_pages(paragraphs: usize) -> DocumentCore {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();
        core.insert_text_native(0, 0, 0, &LINE.repeat(3)).unwrap();
        for index in 1..paragraphs {
            let end = core.document.sections[0].paragraphs[index - 1].text.chars().count();
            core.split_paragraph_native(0, index - 1, end, None).unwrap();
            core.insert_text_native(0, index, 0, &LINE.repeat(1 + index % 3)).unwrap();
        }
        core
    }

    fn pages(core: &DocumentCore) -> Vec<String> {
        (0..core.page_count()).map(|page| core.build_page_tree_cached(page).unwrap().root.to_json()).collect()
    }

    fn hand_over(screen: &mut DocumentCore, worker: &mut DocumentCore) {
        let sections = screen.layout_work_request();
        assert!(!sections.is_empty(), "맡길 뒤쪽이 있다");
        while worker.prepare_layout_package(&sections, 5.0) == PrepareState::Pending {}
        let package = worker.take_layout_package(&sections).expect("묶음");
        assert!(screen.offer_layout_package(package));
    }

    /// 화면 쪽·작업자·바로 짠 문서에 같은 편집을 하고, 작업자의 조판을 받은 화면 쪽이 바로 짠 문서와 같은지 본다.
    #[test]
    fn a_supplied_layout_matches_direct_layout() {
        let (mut direct, mut screen, mut worker) = (many_pages(260), many_pages(260), many_pages(260));
        screen.set_typeset_tail_deferral(true);
        worker.set_layout_export(true);
        let edits: [fn(&mut DocumentCore); 4] = [
            |core| {
                core.split_paragraph_native(0, 20, 5, None).unwrap();
            },
            |core| {
                let mut page = core.document.sections[0].section_def.page_def.clone();
                page.margin_left += 4000;
                core.document.sections[0].section_def.page_def = page;
                core.reshape_section(0, true);
                core.layout_after_change();
            },
            // 받은 체크포인트에서 이어 간다.
            |core| {
                core.split_paragraph_native(0, 150, 7, None).unwrap();
            },
            |core| {
                core.insert_text_native(0, 230, 0, LINE).unwrap();
            },
        ];
        for (index, edit) in edits.into_iter().enumerate() {
            edit(&mut direct);
            edit(&mut screen);
            worker.drop_layout_package();
            edit(&mut worker);
            if screen.typeset_tail_pending() {
                hand_over(&mut screen, &mut worker);
                while screen.step_typeset_tail(0.0) == TypesetTailState::Pending {}
            }
            assert_eq!(pages(&screen), pages(&direct), "편집 {index}");
        }
        assert!(screen.typeset_resume.package_sections.get() >= 2, "{}", screen.typeset_resume.package_sections.get());
        assert_eq!(screen.typeset_resume.package_rejected.get(), 0);
        assert!(screen.typeset_resume.resumed.get() > 0, "받은 체크포인트에서 이어 갔다");
    }

    /// 미뤄 둔 범위 서식을 원문에 펼치면서도 받은 조판을 쓴다.
    #[test]
    fn a_pending_range_format_still_uses_the_package() {
        let (mut direct, mut screen, mut worker) = (many_pages(260), many_pages(260), many_pages(260));
        screen.set_typeset_tail_deferral(true);
        worker.set_layout_export(true);
        let edit = |core: &mut DocumentCore| {
            let last = core.document.sections[0].paragraphs.len() - 1;
            let end = core.document.sections[0].paragraphs[last].text.chars().count();
            core.apply_body_range_format((0, 0, 0), (0, last, end), "{\"fontSize\":1300}", 0, None).unwrap();
        };
        edit(&mut direct);
        direct.flush_typeset_tail();
        edit(&mut screen);
        edit(&mut worker);
        hand_over(&mut screen, &mut worker);
        while screen.step_typeset_tail(0.0) == TypesetTailState::Pending {}
        assert_eq!(pages(&screen), pages(&direct));
        assert_eq!(screen.typeset_resume.package_sections.get(), 1);
        assert_eq!(screen.typeset_resume.package_expired.get(), 0);
    }

    /// 뒤쪽을 멈춘 뒤 글자를 쳐도(쪽 나눔은 미룬 채) 받은 조판을 쓴다.
    #[test]
    fn typing_after_the_tail_parked_still_uses_the_package() {
        let (mut direct, mut screen, mut worker) = (many_pages(260), many_pages(260), many_pages(260));
        screen.set_typeset_tail_deferral(true);
        worker.set_layout_export(true);
        let edit = |core: &mut DocumentCore| {
            core.split_paragraph_native(0, 20, 5, None).unwrap();
            for (at, text) in [(0, "가"), (1, "나"), (2, "다")] {
                core.replace_body_text_local_native(0, 21, at, 0, text).unwrap();
            }
        };
        for core in [&mut direct, &mut screen, &mut worker] {
            edit(core);
        }
        direct.flush_deferred_pagination();
        direct.paginate_if_needed();
        hand_over(&mut screen, &mut worker);
        while screen.step_typeset_tail(0.0) == TypesetTailState::Pending {}
        assert_eq!(pages(&screen), pages(&direct));
        assert_eq!(screen.typeset_resume.package_sections.get(), 1);
        for core in [&mut direct, &mut screen] {
            core.split_paragraph_native(0, 21, 2, None).unwrap();
        }
        screen.flush_typeset_tail();
        assert_eq!(pages(&screen), pages(&direct), "받은 측정으로 이어서 고친다");
    }

    /// 사본이 갈라졌으면 받지 않고 스스로 짠다. 받는 도중 고쳐도 옛 조판이 남지 않는다.
    #[test]
    fn a_diverged_or_outdated_package_is_not_used() {
        let (mut direct, mut screen, mut worker) = (many_pages(200), many_pages(200), many_pages(200));
        screen.set_typeset_tail_deferral(true);
        worker.set_layout_export(true);
        for core in [&mut direct, &mut screen] {
            core.split_paragraph_native(0, 20, 5, None).unwrap();
        }
        worker.split_paragraph_native(0, 20, 6, None).unwrap();
        hand_over(&mut screen, &mut worker);
        while screen.step_typeset_tail(0.0) == TypesetTailState::Pending {}
        assert_eq!(screen.typeset_resume.package_rejected.get(), 1);
        assert_eq!(pages(&screen), pages(&direct));

        let (mut screen, mut worker) = (many_pages(200), many_pages(200));
        let mut direct = many_pages(200);
        screen.set_typeset_tail_deferral(true);
        worker.set_layout_export(true);
        for core in [&mut direct, &mut screen, &mut worker] {
            core.split_paragraph_native(0, 20, 5, None).unwrap();
        }
        hand_over(&mut screen, &mut worker);
        screen.step_typeset_tail(0.0);
        for core in [&mut direct, &mut screen] {
            core.split_paragraph_native(0, 60, 3, None).unwrap();
        }
        screen.flush_typeset_tail();
        assert_eq!(pages(&screen), pages(&direct));
        assert_eq!(screen.typeset_resume.package_sections.get(), 0);
    }

    /// 경로로 옮긴 칸 주소가 제자리로 돌아온다(나뉜 칸의 미룬 띠).
    #[test]
    fn cell_paths_round_trip() {
        let mut core = many_pages(3);
        core.create_table_native(0, 1, 0, 3, 2).unwrap();
        let paragraphs = &core.document.sections[0].paragraphs;
        let mut seen = 0;
        walk_cells(paragraphs, &mut Vec::new(), &mut |path, key| {
            seen += 1;
            assert_eq!(cell_at_path(paragraphs, path), Some(key));
        });
        assert_eq!(seen, 6);
    }
}
