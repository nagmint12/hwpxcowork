//! [hwpx-cowork] 고정 폭, 독립 행으로 이루어진 단일 본문 표는 이미 확정한
//! 쪽의 행 주소·셀별 줄 컷에서 같은 표 조판기를 재개할 수 있다. 원본 행 번호는
//! 보존하고 측정·쪽 나눔에만 인접 행을 빌린다. 표 전체에 걸친 제약은 기존 경로가 맡는다.
//!
//! [hwpx-cowork] 2026-11-28 표를 품은 문단이 구역의 0번 문단이 아니어도(표 앞뒤에 보통 문단) 같은 길을 쓴다.
//! 행 창은 그 표만 담긴 쪽(`fragment` — 쪽의 유일한 항목이 이 표 조각)끼리만 다시 조판·이어 붙인다. 앞 문단과
//! 같이 놓인 표 첫 쪽, 뒤 문단과 같이 놓인 마지막 쪽에 닿으면 종전처럼 구역 전체 쪽 나눔으로 넘긴다.
//! 실측: 1,000쪽(31,500행 × 4열) 표 앞에 문단 8개가 있는 문서에서 칸 줄이 늘면 전체 쪽 나눔 39.2초(조판 33.8초).
use super::typeset_tail::TypesetTailState;
use super::DocumentCore;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::table::{Table, TablePageBreak};
use crate::renderer::height_measurer::{HeightMeasurer, MeasuredTable};
use crate::renderer::pagination::{PageContent, PageItem};
use crate::renderer::render_normalization::RenderNormalizationOverlay;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use crate::renderer::typeset::TypesetEngine;
use std::ops::Range;
use std::sync::Arc;

// [hwpx-cowork] 2026-11-28 표 첫 쪽·끝 쪽(앞뒤 문단과 같이 놓인 쪽)의 행 창 — 모듈 설명.
mod edges;
// [hwpx-cowork] 2026-11-28 표 칸 범위(셀 블록) 서식의 쪽 나눔 — 행 창과 뒤쪽 잇기(`range_format::cells`).
mod cell_format;
mod columns;
mod column_undo;
pub(crate) use column_undo::{ColumnUndo, WidthUndo}; // [hwpx-cowork] 같은 새 행 조판을 가진 연속 구간의 확정 경계를 재사용한다.
pub(crate) use columns::ColumnChange;
// [hwpx-cowork] 2026-11-29 큰 표 하나뿐인 구역의 점진 열기 — 행 창과 같은 투영으로 표 행 일부만 재고 짠다.
mod open;
pub(crate) use open::append_open_band;
pub(crate) use cell_format::TableAttrsUndo;
pub(crate) use cell_format::TableCellsUndo; // [hwpx-cowork] 2026-11-29

// 한/글의 독립 행 하한과 전 표 비례 확장/병합 높이 배분을 혼동하지 않는다.
pub(super) fn independent_rows(table: &Table) -> bool {
    // [hwpx-cowork] 문단 기준 위 정렬의 세로 오프셋은 첫 조각에서만 소비한다
    // (한/글 tables20, continuation/fragment/budget.rs). 행 자체의 높이 제약은 바뀌지 않는다.
    if (table.common.vertical_offset != 0 && (table.common.vert_rel_to != crate::model::shape::VertRelTo::Para
        || table.common.vert_align != crate::model::shape::VertAlign::Top))
        || table.outer_margin_top != 0 || table.outer_margin_bottom != 0 {
        return false;
    }
    let Some(rows) = row_grid(table) else {
        return false;
    };
    // [hwpx-cowork] 2026-11-29 표 선언 높이가 조판 입력일 때만 행 합과 같아야 한다 — 선언 높이 맞춤
    // (`fit_measured_table_to_declared_height` 등)이 전체 표 높이로 행을 늘이거나 줄일 수 있기 때문이다. HWPX 표의 `hp:sz`
    // 높이는 한/글이 조판에 쓰지 않으므로(2026-11-04 개체 변수 검정 X4 — `Table::declared_height_hu` 가 None) 맞춤이 없고,
    // 행마다의 높이는 그 행만으로 정해진다(사용자 문서: sz 144,140,212 ↔ 행 합 143,984,000).
    table.declared_height_hu().is_none_or(|declared| {
        rows.iter().map(|h| u64::from(*h)).sum::<u64>() == u64::from(declared)
    })
        && table.cells.iter().filter(|c| c.row_span > 1).all(|c| {
            let r = usize::from(c.row);
            rows.get(r..r + usize::from(c.row_span)).is_some_and(|covered| {
                covered.iter().map(|h| u64::from(*h)).sum::<u64>() == u64::from(c.height)
            })
        })
}

/// [hwpx-cowork] 2026-11-29 행마다의 측정이 그 행만으로 정해지는 표(세로 병합 없음) — 점진 열기가 행을 나눠 재어 이어 붙인다.
/// 표 선언 높이와 행 합의 일치(`independent_rows`)는 묻지 않는다: 그 맞춤(`fit_measured_table_to_declared_height` 등)은 측정이
/// 아니라 조판(`format_table`)이 전체 표로 하고, 점진 열기의 마지막 조판은 전체 표로 한다(앞쪽 미리 보기만 잠정).
pub(super) fn independently_measured_rows(table: &Table) -> bool {
    row_grid(table).is_some() && table.cells.iter().all(|c| c.row_span == 1)
}

/// 독립 행 표의 공통 꼴 검사 — 행마다의 선언 높이(칸끼리 같아야 한다). 아니면 None.
fn row_grid(table: &Table) -> Option<Vec<u32>> {
    if table.row_count < 2
        || !table.has_direct_cell_widths()
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.repeat_header
        || table.caption.is_some()
        || !table.zones.is_empty()
        || table.cell_spacing != 0
    {
        return None;
    }
    // [hwpx-cowork] 세로 병합의 높이도 가로 폭과 같이 원래 격자의 합으로 증명한다.
    let mut rows = vec![0u32; usize::from(table.row_count)];
    for c in &table.cells {
        if c.height == 0
            || c.is_header
            || c.text_direction != 0
            || c.paragraphs.iter().any(|p| {
                p.line_segs.iter().any(|s| {
                    s.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                })
            })
        {
            return None;
        }
        if c.row_span == 1 {
            let h = rows.get_mut(usize::from(c.row))?; // [hwpx-cowork] 잘못된 저장 행은 인증하지 않는다.
            if *h != 0 && *h != c.height {
                return None;
            }
            *h = c.height;
        }
    }
    (!rows.contains(&0)).then_some(rows)
}

#[derive(Clone, Debug, PartialEq)]
struct RowStart {
    row: usize,
    cut: Vec<usize>,
    height: Option<f64>,
    continuation: bool,
}

// [hwpx-cowork] '쪽 500'만으로는 두 쪽에 걸친 한 행의 입력 위치를 복원할 수 없다.
#[derive(Clone)]
pub(crate) struct RowTail {
    pub(super) section: usize,
    para: usize, // [hwpx-cowork] 2026-11-28 표를 품은 본문 문단 번호(종전에는 늘 0).
    control: usize,
    page: usize,
    start: RowStart,
    preceding_page: bool,
    // 겹쳐 편집한 경우 이 경계까지 지난 뒤에만 이전 조판의 뒤쪽을 다시 쓸 수 있다.
    join_after: usize,
    focus_end: usize, // [hwpx-cowork] 편집한 행이 여러 쪽인 경우의 마지막 기존 조각 다음 쪽
    // [hwpx-cowork] 2026-11-28 표 첫 쪽(앞 문단과 같은 쪽)부터 다시 조판한다 — `page` 는 그 쪽, `start` 는 표 시작.
    head: bool,
    // [hwpx-cowork] 열이 바뀌면 모든 행의 칸 주소·줄 컷이 바뀔 수 있다. 새 조각이
    // 발행되기 전까지 남은 쪽은 탐색·그리기의 확정 경계로 쓰지 않는다.
    columns_changed: bool,
    transition: Option<(usize, usize)>, // [hwpx-cowork] 같은 한/글 컷으로 끝난 실제 앞 창의 (쪽 수, 행 이동량)
    runs: Option<Arc<[Range<usize>]>>, // [hwpx-cowork] 현재 열 구조로 세로 조판이 같은 행 구간
}

// [hwpx-cowork] 한 행의 여러 칸을 배치로 고치면 첫 입력의 컷에서 한 번만 재생한다.
#[derive(Default)]
pub(super) struct BatchRowEdits {
    pending: Option<(usize, RowTail)>,
    /// [hwpx-cowork] 2026-11-29 묶음 안 칸 서식 편집(`with_cell_window`) 장부 — 묶음 끝에 구역 쪽 나눔 대신 한 번의 행 창으로.
    pub(super) cells: Option<cell_format::BatchCellLedger>,
    /// [hwpx-cowork] 2026-11-29 장부 밖 편집이 쪽 나눔을 예약했다(`invalidate_batch_row_edits`) — 이 묶음은 칸 서식 장부를 열지 않는다.
    pub(super) poisoned: bool,
}

// [hwpx-cowork] 독립 행을 추가한 선형 히스토리만 그 행을 지우는 역연산을 사용한다.
// src 문서 전체를 보관하는 일반 saveSnapshot의 절대 복원 계약은 그대로 둔다.
#[derive(Clone)]
pub(crate) struct InsertRowUndo {
    section: usize,
    // [hwpx-cowork] 표 앞뒤 문단도 보존하도록 실행·취소·재실행이 같은 원본 주소를 쓴다.
    para: usize,
    control: usize,
    instance: u32,
    original_rows: u16,
    cols: u16,
    inserted: u16,
    reshaped: bool,
    dimensions: (u32, u32), // [hwpx-cowork] 한/글이 저장한 표 크기는 행·열 합과 다를 수 있다.
    row_sizes: Vec<i16>,
    raw_ctrl_data: Vec<u8>,
    properties: crate::model::document::DocProperties,
}

// [hwpx-cowork] Undo 직전의 실제 셀 내용·속성을 보관한다. Redo도 같은 격자 편집과
// 쪽 갱신을 통과하므로 재실행을 위해 원본 문서 전체를 재개방할 필요가 없다.
#[derive(Clone)]
pub(crate) struct InsertRowRedo {
    address: InsertRowUndo,
    cells: Vec<crate::model::table::Cell>,
}

impl InsertRowRedo {
    pub(super) fn apply(self, core: &mut DocumentCore) {
        let a = self.address;
        let table = core
            .get_table_mut(a.section, a.para, a.control)
            .expect("validated row owner");
        let from = usize::from(a.inserted) * usize::from(a.cols);
        for (dest, src) in table.cells[from..from + self.cells.len()]
            .iter_mut()
            .zip(self.cells)
        {
            *dest = src;
        }
        table.row_sizes = a.row_sizes;
        table.raw_ctrl_data = a.raw_ctrl_data;
        (table.common.width, table.common.height) = a.dimensions;
        core.document.doc_properties = a.properties;
    }
}

fn fragment(page: &PageContent, para: usize, control: usize) -> Option<(&PageItem, usize)> {
    let [column] = page.column_contents.as_slice() else {
        return None;
    };
    let [item] = column.items.as_slice() else {
        return None;
    };
    // [hwpx-cowork] 2026-12-23 새 길 조각의 컷은 '이어짐' 표지일 뿐 자리를 뜻하지 않는다 — 읽으면 엉뚱한 쪽에서 이어 붙는다.
    if column.placement_records.get(&(para, control)).is_some_and(|record| record.piece.is_some()) {
        return None;
    }
    match item {
        PageItem::PartialTable {
            para_index,
            control_index,
            end_row,
            row_cursor_is_nested: false,
            ..
        } if *para_index == para && *control_index == control => Some((item, *end_row)),
        _ => None,
    }
}

// [hwpx-cowork] 병합 칸의 점유 높이와 물리 프레임도 논리 행/원본 칸 주소를 갖는다.
// 줄 컷은 칸마다 소비한 유닛 수이므로 행·칸의 주소 이동에 포함하지 않는다.
fn shift_fragment(item: &mut PageItem, row_offset: isize, cell_offset: isize) -> Option<()> {
    let PageItem::PartialTable {
        start_row,
        end_row,
        straddle_row_relief,
        straddle_page_bands,
        fragment_block_frames,
        ..
    } = item
    else {
        return None;
    };
    *start_row = start_row.checked_add_signed(row_offset)?;
    *end_row = end_row.checked_add_signed(row_offset)?;
    for (row, _) in straddle_row_relief {
        *row = row.checked_add_signed(row_offset)?;
    }
    for cell in straddle_page_bands {
        cell.cell_index = cell.cell_index.checked_add_signed(cell_offset)?;
    }
    for (start, end) in fragment_block_frames {
        *start = start.checked_add_signed(row_offset)?;
        *end = end.checked_add_signed(row_offset)?;
    }
    Some(())
}

// [hwpx-cowork] 표 조각 하나가 만든 조각 기록과 쪽 항목은 같은 표 주소를 쓴다.
// 원본과 행 창 사이에서는 주소만 옮긴다. 한/글의 확정 높이·줄 컷·칸 안 순서는 그대로 옮긴다.
fn shift_fragment_record(
    fragment: &mut crate::renderer::pagination::TableFragmentRecord,
    row_offset: isize, cell_offset: isize, index: u32,
) -> Option<()> {
    fragment.start_row = (fragment.start_row as usize).checked_add_signed(row_offset)?.try_into().ok()?;
    fragment.end_row = (fragment.end_row as usize).checked_add_signed(row_offset)?.try_into().ok()?;
    fragment.index = index;
    for row in &mut fragment.rows {
        row.row = usize::from(row.row).checked_add_signed(row_offset)?.try_into().ok()?;
    }
    for cell in &mut fragment.cells {
        cell.row = usize::from(cell.row).checked_add_signed(row_offset)?.try_into().ok()?;
        cell.cell = (cell.cell as usize).checked_add_signed(cell_offset)?.try_into().ok()?;
        cell.piece = index;
    }
    Some(())
}

fn plain_start(page: &PageContent, para: usize, control: usize) -> Option<RowStart> {
    let (
        PageItem::PartialTable {
            start_cut_is_block: false,
            straddle_page_bands,
            straddle_row_relief,
            fragment_block_frames,
            ..
        },
        _,
    ) = fragment(page, para, control)?
    else {
        return None;
    };
    (straddle_page_bands.is_empty()
        && straddle_row_relief.is_empty()
        && fragment_block_frames.is_empty())
    .then(|| start_at(page, para, control))
    .flatten()
}

fn start_at(page: &PageContent, para: usize, control: usize) -> Option<RowStart> {
    let (
        PageItem::PartialTable {
            start_row,
            start_cut,
            start_row_height_override,
            is_continuation,
            ..
        },
        _,
    ) = fragment(page, para, control)?
    else {
        return None;
    };
    Some(RowStart {
        row: *start_row,
        cut: start_cut.clone(),
        height: *start_row_height_override,
        continuation: *is_continuation,
    })
}

// [hwpx-cowork] 원본 Table 복제는 모든 칸을 복사한다. 실제로 소비할 행만
// 원래 셀 폭·안 여백·높이로 투영한다. 원본이나 저장되는 HWPX는 건드리지 않는다.
fn project_table(table: &Table, range: Range<usize>) -> Option<Table> {
    let first = table
        .cells
        .partition_point(|c| usize::from(c.row) < range.start);
    let end = table
        .cells
        .partition_point(|c| usize::from(c.row) < range.end);
    let mut cells = table.cells[first..end].to_vec();
    let mut heights = vec![0u32; range.len()];
    for c in &mut cells {
        c.row = c.row.checked_sub(range.start as u16)?;
        if usize::from(c.row) + usize::from(c.row_span) > range.len() {
            return None;
        }
        if c.row_span == 1 {
            heights[usize::from(c.row)] = c.height;
        }
    }
    if heights.contains(&0) {
        return None;
    }
    let mut common = table.common.clone();
    common.height = heights.into_iter().try_fold(0u32, u32::checked_add)?;
    let mut table = Table {
        attr: table.attr,
        row_count: range.len() as u16,
        col_count: table.col_count,
        cell_spacing: table.cell_spacing,
        padding: table.padding.clone(),
        row_sizes: table
            .row_sizes
            .get(range.clone())
            .unwrap_or_default()
            .to_vec(),
        border_fill_id: table.border_fill_id,
        cells,
        page_break: table.page_break,
        common,
        outer_margin_left: table.outer_margin_left,
        outer_margin_right: table.outer_margin_right,
        raw_table_record_attr: table.raw_table_record_attr,
        ..Table::default()
    };
    table.rebuild_grid();
    table.has_direct_cell_widths().then_some(table)
}

struct Band {
    // [hwpx-cowork] 2026-11-28 이 창이 바꾸는 첫 쪽(없으면 씨앗 쪽). 뒤 끝 창은 씨앗 앞의 깨끗한 행 시작 쪽에서 시작할 수 있다.
    page: Option<usize>,
    pages: Vec<PageContent>,
    next: Option<RowStart>,
    base: usize,
    first_cell: usize, // [hwpx-cowork] 병합 행은 논리 열 수와 저장 칸 수가 다르다.
    measured: MeasuredTable,
    host: Paragraph,
    overlay: Arc<RenderNormalizationOverlay>,
}

// [hwpx-cowork] 현재 쪽을 그릴 때도 쪽 나눔에 사용한 바로 그 원본 행·측정·
// 정규화 증거를 이용한다. 그리는 동안만 상대 행 번호를 쓰고 모든 편집 주소는 복원한다.
pub(crate) struct RowPaint {
    pages: Range<usize>,
    section: usize,
    control: usize,
    revision: u64,
    first_row: usize,
    total_rows: u16,
    first_cell: usize,
    pub(super) host: Paragraph,
    pub(super) measured: MeasuredTable,
    pub(super) overlay: Arc<RenderNormalizationOverlay>,
}

impl RowPaint {
    pub(super) fn restore_source_rows(&self, node: &mut RenderNode) {
        let offset = self.first_cell;
        match &mut node.node_type {
            RenderNodeType::Table(table) => table.row_count = self.total_rows,
            RenderNodeType::TableCell(cell) => {
                cell.row += self.first_row as u16;
                if let Some(index) = &mut cell.model_cell_index {
                    *index += offset as u32;
                }
            }
            RenderNodeType::TextRun(run) => {
                if let Some(entry) = run
                    .cell_context
                    .as_mut()
                    .and_then(|ctx| ctx.path.first_mut())
                {
                    entry.cell_index += offset;
                }
            }
            // 독립 행 인증은 칸의 개체를 제외한다. 테두리·배경 노드가 소유 칸을
            // 명시할 때에도 텍스트와 같은 원본 주소를 돌려준다.
            RenderNodeType::Line(line) => {
                if let Some(i) = &mut line.cell_index {
                    *i += offset;
                }
            }
            RenderNodeType::Rectangle(rect) => {
                if let Some(i) = &mut rect.cell_index {
                    *i += offset;
                }
            }
            RenderNodeType::Image(image) => {
                if let Some(index) = &mut image.cell_index {
                    *index += offset;
                }
                if let Some(entry) = image.cell_context.as_mut().and_then(|c| c.path.first_mut()) {
                    entry.cell_index += offset;
                }
            }
            _ => {}
        }
        for child in &mut node.children {
            self.restore_source_rows(child);
        }
    }
}

impl DocumentCore {
    pub(super) fn invalidate_batch_row_edits(&mut self) {
        if let Some(batch) = &mut self.batch_row_edits {
            batch.pending = None;
            // [hwpx-cowork] 2026-11-29 칸 서식 장부도 버린다 — 장부가 거둔 그 구역의 쪽 나눔 표시를 되돌린다.
            if let Some(ledger) = batch.cells.take() {
                self.dirty_sections[ledger.section()] = true;
            }
            batch.poisoned = true;
        }
    }

    pub(super) fn finish_batch_row_edits(&mut self) -> bool {
        let Some(batch) = self.batch_row_edits.take() else {
            return false;
        };
        // [hwpx-cowork] 2026-11-29 칸 서식 장부(글 입력 장부와 섞이면 장부가 열리지 않는다 — `ledger_cell_edit`).
        if let Some(ledger) = batch.cells {
            if batch.poisoned || batch.pending.is_some() {
                self.dirty_sections[ledger.section()] = true;
                return false;
            }
            return self.close_batch_cell_ledger(ledger);
        }
        let Some((_, seed)) = batch.pending else {
            return false;
        };
        self.typeset_tail_deferral && self.certified_row_table(seed.section, seed.para, seed.control)
            && self.apply_row_window(seed)
    }
    fn current_row_paint(&self, section_index: usize) -> Option<&RowPaint> {
        let paint = self.row_paint.as_ref()?;
        if section_index != paint.section
            || self.dirty_sections[section_index]
            || self.row_text.is_some()
            || self.render_normalization.section_revisions[section_index] != paint.revision
            || !self.certified_row_table(section_index, 0, paint.control)
        {
            return None;
        }
        Some(paint)
    }

    // [hwpx-cowork] 이 행이 양쪽 경계 밖에 없다는 것이 확인되면 캐럿 후보를
    // 찾으려고 확정된 앞쪽과 아직 갱신하지 않은 뒤쪽의 모든 쪽 항목을 읽을 필요도 없다.
    pub(super) fn focused_cell_pages(
        &self,
        section_index: usize,
        para: usize,
        control: usize,
        row: usize,
    ) -> Option<Range<usize>> {
        let paint = self.current_row_paint(section_index)?;
        if para != 0 || control != paint.control {
            return None;
        }
        let range = &paint.pages;
        let pages = &self.pagination[section_index].pages;
        let first = start_at(pages.get(range.start)?, 0, control)?;
        let (_, end_row) = fragment(pages.get(range.end.checked_sub(1)?)?, 0, control)?;
        if row < first.row || row >= end_row {
            return None;
        }
        if let Some(prev) = range.start.checked_sub(1) {
            if fragment(pages.get(prev)?, 0, control)?.1 > row {
                return None;
            }
        }
        let after_row = if let Some(tail) = self
            .row_tail
            .as_ref()
            .filter(|table| table.page == range.end)
        {
            Some(tail.start.row)
        } else if let Some(page) = pages.get(range.end) {
            Some(start_at(page, 0, control)?.row)
        } else {
            None
        };
        (!after_row.is_some_and(|next| row >= next)).then(|| range.clone())
    }

    pub(super) fn row_paint_page(&self, page: &PageContent) -> Option<(&RowPaint, PageContent)> {
        let paint = self.current_row_paint(page.section_index)?;
        if !paint.pages.contains(&(page.page_index as usize)) {
            return None;
        }
        fragment(page, 0, paint.control)?;
        let mut local = page.clone();
        let record = local.column_contents[0].placement_records.get_mut(&(0, paint.control))?.fragment.as_mut()?;
        shift_fragment_record(record, -(paint.first_row as isize), -(paint.first_cell as isize), record.index)?;
        let item = &mut local.column_contents[0].items[0];
        shift_fragment(
            item,
            -(paint.first_row as isize),
            -(paint.first_cell as isize),
        )?;
        let PageItem::PartialTable {
            end_row,
            fragment_row_heights,
            ..
        } = item
        else {
            return None;
        };
        if let Some(heights) = fragment_row_heights {
            *heights = heights
                .get(paint.first_row..paint.first_row + paint.measured.row_heights.len())?
                .to_vec();
        }
        (*end_row <= paint.measured.row_heights.len()).then_some((paint, local))
    }

    pub(super) fn capture_insert_row_undo(
        &mut self,
        section_index: usize,
        para_index: usize,
        control_index: usize,
        row: u16,
        below: bool,
    ) -> Option<InsertRowUndo> {
        self.row_structure_before(section_index, para_index, control_index, row)?;
        let section = &self.document.sections[section_index];
        if section.raw_stream.is_some()
            || !self.render_normalization.text_reflowed_tables.is_empty()
        {
            return None;
        }
        let Control::Table(table) = &section.paragraphs[para_index].controls[control_index] else {
            return None;
        };
        if !table.row_major_unmerged() {
            return None;
        } // [hwpx-cowork] 세로 span 구조 복원은 일반 이력을 사용한다.
        Some(InsertRowUndo {
            section: section_index,
            para: para_index,
            control: control_index,
            instance: table.common.instance_id,
            original_rows: table.row_count,
            cols: table.col_count,
            inserted: if below { row.checked_add(1)? } else { row },
            reshaped: table.reshaped,
            dimensions: (table.common.width, table.common.height),
            row_sizes: table.row_sizes.clone(),
            raw_ctrl_data: table.raw_ctrl_data.clone(),
            properties: self.document.doc_properties.clone(),
        })
    }

    pub(super) fn capture_row_redo(&self, before: &InsertRowUndo) -> Option<InsertRowRedo> {
        let section = self.document.sections.get(before.section)?;
        let Control::Table(t) = section.paragraphs.get(before.para)?.controls.get(before.control)? else {
            return None;
        };
        if section.raw_stream.is_some()
            || t.common.instance_id != before.instance
            || t.col_count != before.cols
            || Some(t.row_count) != before.original_rows.checked_add(1)
            || !t.row_major_unmerged()
            || !self.render_normalization.text_reflowed_tables.is_empty()
        {
            return None;
        }
        let cols = usize::from(t.col_count);
        let from = usize::from(before.inserted) * cols;
        Some(InsertRowRedo {
            address: InsertRowUndo {
                reshaped: t.reshaped,
                dimensions: (t.common.width, t.common.height),
                row_sizes: t.row_sizes.clone(),
                raw_ctrl_data: t.raw_ctrl_data.clone(),
                properties: self.document.doc_properties.clone(),
                ..before.clone()
            },
            cells: t.cells.get(from..from + cols)?.to_vec(),
        })
    }

    // [hwpx-cowork] 줄 삭제의 실행 취소는 삭제 전 원본 칸·표 크기를 가진 '한 줄 더 있는 상태'다.
    pub(super) fn capture_deleted_row(&mut self, s: usize, p: usize, c: usize, row: u16) -> Option<InsertRowRedo> {
        let mut address = self.capture_insert_row_undo(s, p, c, row, false)?;
        if address.original_rows <= 2 { return None; }
        address.original_rows -= 1;
        self.capture_row_redo(&address)
    }

    // [hwpx-cowork] 삭제의 다시 실행은 줄이 줄어 있는 현재 상태를 실제 크기와 함께 보관한다.
    pub(super) fn capture_row_after_delete(&self, before: &InsertRowRedo) -> Option<InsertRowUndo> {
        let a = &before.address;
        let section = self.document.sections.get(a.section)?;
        let Control::Table(t) = section.paragraphs.get(a.para)?.controls.get(a.control)? else { return None };
        if t.common.instance_id != a.instance || t.row_count != a.original_rows || t.col_count != a.cols
            || section.raw_stream.is_some() || !t.row_major_unmerged()
            || !self.render_normalization.text_reflowed_tables.is_empty() { return None; }
        Some(InsertRowUndo {
            reshaped: t.reshaped,
            dimensions: (t.common.width, t.common.height),
            row_sizes: t.row_sizes.clone(),
            raw_ctrl_data: t.raw_ctrl_data.clone(),
            properties: self.document.doc_properties.clone(),
            ..a.clone()
        })
    }

    pub(super) fn redo_insert_row(
        &mut self,
        saved: InsertRowRedo,
    ) -> Result<(), crate::error::HwpError> {
        let a = &saved.address;
        let t = self.get_table_mut(a.section, a.para, a.control)?;
        if t.common.instance_id != a.instance
            || t.col_count != a.cols
            || !(t.row_count == a.original_rows || Some(t.row_count) == a.original_rows.checked_add(1))
            || a.inserted > t.row_count
            || !t.row_major_unmerged()
        {
            return Err(crate::error::HwpError::RenderError(
                "줄 추가 재실행의 표 상태가 달라졌습니다.".into(),
            ));
        }
        if t.row_count != a.original_rows {
            // [hwpx-cowork] 실행 중단 또는 같은 이력의 재복원은 이미 그 줄이 있는 상태다.
            // 추가하지 않고 보관한 줄 내용으로 돌린 뒤 그 줄의 주소·그림을 새로 확정한다.
            let (section, para) = (a.section, a.para);
            saved.apply(self);
            self.recompose_paragraph(section, para);
            self.paginate_if_needed();
            return Ok(());
        }
        self.insert_table_row_with_state(
            a.section,
            a.para,
            a.control,
            a.inserted.saturating_sub(1),
            a.inserted > 0,
            Some(saved),
        )?;
        Ok(())
    }

    pub(super) fn undo_insert_row(
        &mut self,
        saved: InsertRowUndo,
    ) -> Result<(), crate::error::HwpError> {
        let section_index = saved.section;
        let control_index = saved.control;
        let table = self.get_table_mut(section_index, saved.para, control_index)?;
        let count = table.row_count;
        if table.common.instance_id != saved.instance
            || table.col_count != saved.cols
            || !(count == saved.original_rows || count.checked_sub(1) == Some(saved.original_rows))
        {
            return Err(crate::error::HwpError::RenderError(
                "줄 추가 실행 취소의 원본 표와 행 수가 다릅니다.".into(),
            ));
        }
        if count != saved.original_rows {
            self.delete_table_row_native(section_index, saved.para, control_index, saved.inserted)?;
        }
        let table = self.get_table_mut(section_index, saved.para, control_index)?;
        table.row_sizes = saved.row_sizes;
        table.raw_ctrl_data = saved.raw_ctrl_data;
        (table.common.width, table.common.height) = saved.dimensions;
        table.reshaped = saved.reshaped;
        self.document.doc_properties = saved.properties;
        Ok(())
    }

    // [hwpx-cowork] 행 삽입/삭제는 원본 셀 서수를 바꾼다. 조판은 주변 행에만
    // 적용하고 뒷부분의 이미 측정한 행과 쪽에는 바뀐 논리 주소만 반영한다.
    pub(super) fn row_structure_before(
        &mut self,
        section_index: usize,
        para_index: usize,
        control_index: usize,
        row: u16,
    ) -> Option<RowTail> {
        self.settle_row_text();
        let Control::Table(table) = self
            .document
            .sections
            .get(section_index)?
            .paragraphs
            .get(para_index)?
            .controls
            .get(control_index)?
        else {
            return None;
        };
        let cell = table.cell_index_at(row, 0)?;
        // [hwpx-cowork] 행별 측정 벡터를 열 수만큼 옮기는 것은 편집 전후 모두 직사각 격자일 때만 성립한다.
        if !table.row_major_unmerged() {
            return None;
        }
        self.row_window_before(section_index, para_index, control_index, cell, None)
    }

    pub(super) fn cell_topology_before(&mut self, section: usize, para: usize, control: usize, row: u16, col: u16) -> Option<RowTail> {
        self.settle_row_text();
        let Control::Table(table) = self.document.sections.get(section)?.paragraphs.get(para)?.controls.get(control)? else { return None };
        // [hwpx-cowork] 다른 행을 관통하는 셀의 블록·컷·서수는 가로 병합의 국소 교체에 들어가지 않는다.
        if table.cells.iter().any(|c| c.row_span != 1) { return None; }
        let cell = table.cell_index_at(row, col)?;
        let seed = self.row_window_before(section, para, control, cell, None)?;
        (seed.start.row < usize::from(row) || seed.start.cut.is_empty()).then_some(seed)
    }

    pub(super) fn finish_cell_topology(&mut self, seed: RowTail, row: usize) -> bool {
        let Control::Table(table) = &self.document.sections[seed.section].paragraphs[seed.para].controls[seed.control] else { return false };
        if !independent_rows(table) || table.cells.iter().any(|c| c.row_span != 1) { return false; }
        self.invalidate_page_tree_cache();
        self.layout_engine.clear_layout_caches();
        self.publish_row_edit(seed, true, Some(row))
    }

    // [hwpx-cowork] 한 표 안에서 칸 소유자만 바뀐 편집은 해당 문단을 재구성한다.
    pub(super) fn finish_horizontal_cell_edit(&mut self, section: usize, para: usize, seed: Option<RowTail>, row: usize) {
        if let Some(seed) = seed {
            self.recompose_paragraph(section, para);
            if self.finish_cell_topology(seed, row) { return; }
        }
        // [hwpx-cowork] 2026-12-16 표 구조 편집은 표를 품은 문단 하나만 바꾼다 — 구역 전체를 다시 조합(`recompose_section`)하면
        // 바뀐 자리를 모르게 되어 쪽 나눔이 구역 처음부터 끝까지 돌았다(문단 1만 개·278쪽: 줄 넣기 0.9~1.9초). 그 문단만 조합하면
        // 글 입력과 같이 앞쪽 조판을 다시 쓰고 편집한 쪽 근처까지만 짠 뒤 뒤쪽을 미룬다(결과는 같다 — 쪽 SVG·저장 바이트 대조).
        self.recompose_paragraph(section, para);
        self.paginate_if_needed();
    }

    // [hwpx-cowork] 연달아 열을 고치면 앞선 칸 입력이 만든 현재 조각까지 발행하고 그 뒤에서 이어 간다.
    pub(crate) fn column_edit_before(&mut self, section: usize, para: usize, control: usize) -> Option<RowTail> {
        if self.batch_mode || self.cell_range_pending() { return None; }
        self.settle_row_text();
        self.cell_format_seed(section, para, control, 0)
    }

    // [hwpx-cowork] 열 변경의 현재 원문으로 조각을 발행한다. 기존 행 경계는 인증된 곳에서만 쓴다.
    pub(super) fn finish_column_edit(&mut self, section: usize, para: usize, control: usize, seed: Option<RowTail>, change: ColumnChange<'_>) {
        if let Some(seed) = seed {
            let table = &self.document.sections[section].paragraphs[para].controls[control];
            // [hwpx-cowork] 전체 열 편집도 한/글의 행 시작/칸 컷에서 같은 조판기를 재개한다.
            // 세로 병합 등 행 사이의 높이 제약은 정규 조판이 맡는다.
              // [hwpx-cowork] 병합 높이가 덮은 행의 합이고 셀이 원문 순서인 표도 행 창을 쓸 수 있다.
              // 병합에 걸린 창은 measure_band가 양쪽 끝을 확장한다. 반복 경계 복제는 직사각 격자에만 적용한다.
              let independent = matches!(table, Control::Table(t) if independent_rows(t)
                  && t.cells.windows(2).all(|pair| (pair[0].row,pair[0].col) < (pair[1].row,pair[1].col)));
              let runs = (independent && matches!(table, Control::Table(t) if t.row_major_unmerged()))
                  .then(|| self.column_layout_runs(section, para, control, change)).flatten();
            self.recompose_paragraph(section, para);
            if independent {
                let mut dirty = seed.clone();
                dirty.columns_changed = true;
                dirty.join_after = usize::MAX;
                self.typeset_resume.column_run_rows.set(runs.as_deref().unwrap_or_default().iter().map(|r| r.len()).sum());
                dirty.runs = runs;
                if self.publish_cell_format_window(dirty, true, 0) { return; }
            }
            let table = &self.document.sections[section].paragraphs[para].controls[control];
            let whole_rows = self.pagination[section].pages.iter().flat_map(|p| &p.column_contents)
                .flat_map(|c| &c.items).all(|item| match item {
                    PageItem::PartialTable { para_index, control_index, start_cut, end_cut, straddle_page_bands, .. }
                        if (*para_index, *control_index) == (para, control) =>
                        start_cut.is_empty() && end_cut.is_empty() && straddle_page_bands.is_empty(),
                    _ => true,
                });
            if whole_rows && matches!(table, Control::Table(t) if independent_rows(t) && t.row_major_unmerged()
                && t.cells.iter().all(|cell| cell.paragraphs.len() == 1 && cell.paragraphs[0].controls.is_empty())) {
                self.compute_render_normalized();
                if self.render_normalization.sections[section].is_none() {
                    let measured = {
                        let _tabs = self.styles.section_tab_scope(self.document.sections[section].section_def.default_tab_spacing, self.dpi);
                        let _split = crate::renderer::layout::split_cell_doc_scope(self.split_cell_doc_id);
                        self.measure_window_section(section, self.section_render_paragraphs(section),
                            self.section_render_composed(section), Arc::clone(&self.render_normalization.overlay))
                    };
                    let owner = |t: &&MeasuredTable| t.para_index == para && t.control_index == control;
                    if self.measured_sections[section].tables.iter().find(owner)
                        .zip(measured.tables.iter().find(owner))
                        .is_some_and(|(old, new)| same_single_line_rows(old, new))
                    {
                        self.measured_tables[section] = measured.tables.clone();
                        self.measured_sections[section] = measured;
                        self.layout_engine.clear_layout_caches();
                        if self.refresh_whole_row_column_records(section, para, control)
                            && self.publish_row_window(seed, true) { return; }
                    }
                }
            }
        }
        // [hwpx-cowork] 2026-12-16 표 구조 편집은 표를 품은 문단 하나만 바꾼다 — 구역 전체를 다시 조합(`recompose_section`)하면
        // 바뀐 자리를 모르게 되어 쪽 나눔이 구역 처음부터 끝까지 돌았다(문단 1만 개·278쪽: 줄 넣기 0.9~1.9초). 그 문단만 조합하면
        // 글 입력과 같이 앞쪽 조판을 다시 쓰고 편집한 쪽 근처까지만 짠 뒤 뒤쪽을 미룬다(결과는 같다 — 쪽 SVG·저장 바이트 대조).
        self.recompose_paragraph(section, para);
        self.paginate_if_needed();
    }

    // [hwpx-cowork] 행 경계 보존을 인증한 열 편집에서 새 칸 조각 기록을 모든 보존 쪽에 연결한다.
    fn refresh_whole_row_column_records(&mut self, section: usize, para: usize, control: usize) -> bool {
        let key = (para, control);
        let source = &self.document.sections[section];
        let Control::Table(table) = &source.paragraphs[para].controls[control] else { return false };
        let layout = &self.layout_engine;
        layout.set_layout_profile(self.effective_layout_profile());
        layout.set_section_column_spacing_hu(i32::from(source.section_def.column_spacing));
        layout.set_render_normalization_overlay(Arc::clone(&self.render_normalization.overlay));
        let _rows = layout.table_rows_scope(table);
        let _tabs = self.styles.section_tab_scope(source.section_def.default_tab_spacing, self.dpi);
        for page in &mut self.pagination[section].pages {
            layout.prime_column_layout_env(&page.layout);
            for col in &mut page.column_contents {
                for item in &col.items {
                    let PageItem::PartialTable { para_index, control_index, start_row, end_row, .. } = item else { continue };
                    if (*para_index, *control_index) != key { continue; }
                    let Some(record) = col.placement_records.get_mut(&key).and_then(|r| r.fragment.as_mut()) else { return false };
                    if record.row_cursor_is_nested || (record.start_row as usize, record.end_row as usize) != (*start_row, *end_row) {
                        return false;
                    }
                    record.refresh_cells(item, table, layout, &self.styles);
                }
            }
        }
        true
    }

    // [hwpx-cowork] 물리 프레임에 걸린 행은 다른 쪽의 조각에도 별도 전체 높이 벡터가 있다.
    fn has_saved_fragment_rows(&self, section: usize, para: usize, control: usize) -> bool {
        self.pagination[section].pages.iter().flat_map(|p| &p.column_contents)
            .flat_map(|column| &column.items).any(|item| matches!(item,
                PageItem::PartialTable { para_index, control_index, fragment_row_heights,
                    straddle_row_relief, straddle_page_bands, fragment_block_frames, .. }
                if (*para_index, *control_index) == (para, control) && (fragment_row_heights.is_some()
                    || !straddle_row_relief.is_empty() || !straddle_page_bands.is_empty() || !fragment_block_frames.is_empty())))
    }

    // [hwpx-cowork] 편집 뒤에도 행마다 독립된 높이를 가진다. 경계 양쪽을 지난 곳에서만 접합한다.
    pub(super) fn publish_resized_rows(&mut self, seed: RowTail, end: usize) -> bool {
        let Control::Table(t) = &self.document.sections[seed.section].paragraphs[seed.para].controls[seed.control]
            else { return false };
        if !independent_rows(t) || self.has_saved_fragment_rows(seed.section, seed.para, seed.control) {
            return false;
        }
        self.recompose_paragraph(seed.section, seed.para);
        self.publish_cell_format_window(seed, false, end)
    }

    pub(super) fn apply_row_structure(&mut self, seed: RowTail, row: usize, insert: bool) -> bool {
        let section_index = seed.section;
        let control_index = seed.control;
        let para = seed.para;
        let Control::Table(table) =
            &self.document.sections[section_index].paragraphs[para].controls[control_index]
        else {
            return false;
        };
        if !table.row_major_unmerged() || !independent_rows(table) {
            return false;
        }
        let rows = usize::from(table.row_count);
        let cols = usize::from(table.col_count);
        let old_rows = if insert { rows - 1 } else { rows + 1 };
        if rows < 2
            || seed.start.row >= rows
            || (row == seed.start.row && !seed.start.cut.is_empty())
        {
            return false;
        }
        // [hwpx-cowork] 단순 주소 이동으로는 이미 예약한 물리 프레임 벡터를 갱신할 수 없다.
        // 해당 표의 조각에 그런 증거가 있으면 정규 조판기로 새 증거를 만든다.
        if self.has_saved_fragment_rows(section_index, para, control_index) {
            return false;
        }
        let find =
            |table: &MeasuredTable| table.para_index == para && table.control_index == control_index;
        let Some(prev) = self.measured_sections[section_index]
            .tables
            .iter_mut()
            .find(|table| find(table))
        else {
            return false;
        };
        let Some(paint) = self.measured_tables[section_index]
            .iter_mut()
            .find(|table| find(table))
        else {
            return false;
        };
        if [&*prev, &*paint].iter().any(|table| {
            table.row_heights.len() != old_rows
                || table.cumulative_heights.len() != old_rows + 1
                || (!table.cells.is_empty() && table.cells.len() != old_rows * cols)
        }) {
            return false;
        }
        for table in [prev, paint] {
            shift_metrics(table, row, cols, insert);
        }
        let shift = |r: usize| if insert { r + 1 } else { r - 1 };
        for col in self.pagination[section_index].pages[seed.page..].iter_mut().flat_map(|p| &mut p.column_contents) {
            // [hwpx-cowork] 재사용할 다음 조각의 행·칸 기록도 새 행·칸 주소에 둔다.
            // 삽입·삭제점에 걸친 조각은 아래 행 창이 새 원본에서 다시 생산한다.
            let key = (para, control_index);
            if let Some(record) = col.placement_records.get_mut(&key).and_then(|v| v.fragment.as_mut()) {
                if record.start_row as usize > row || (insert && record.start_row as usize == row) {
                    let delta = if insert { 1 } else { -1 };
                    let index = record.index;
                    if shift_fragment_record(record, delta, delta * cols as isize, index).is_none() {
                        return false;
                    }
                }
            }
            for item in &mut col.items {
                if let PageItem::PartialTable { para_index, control_index: ci, start_row, end_row, .. } = item {
                    if (*para_index, *ci) != (para, control_index) { continue; }
                    if *start_row > row || (insert && *start_row == row) {
                        *start_row = shift(*start_row);
                    }
                    if *end_row > row {
                        *end_row = shift(*end_row);
                    }
                }
            }
        }
        let base: usize = self.pagination[..section_index].iter().map(|s| s.pages.len()).sum();
        self.invalidate_page_tree_cache_from((base + seed.page) as u32);
        self.layout_engine.clear_layout_caches();
        if self.apply_row_window(seed) {
            return true;
        }
        // 투영이 끝 경계에 이르지 못했으면 원본 행을 전체 재측정한다.
        self.measured_sections[section_index]
            .tables
            .retain(|table| !find(table));
        false
    }

    // [hwpx-cowork] 여러 칸의 연속 입력에서도 마지막 descriptor가 이전 칸의
    // 미확정 변경을 덮어쓰지 않도록 다음 편집 전 직전 두 쪽만 마무리한다.
    pub(super) fn settle_row_text(&mut self) -> bool {
        let Some((rev, seed)) = self.row_text.take() else {
            return false;
        };
        self.deferred_pagination_descriptor
            .as_ref()
            .is_some_and(|d| d.revision == rev)
            && self.certified_row_table(seed.section, seed.para, seed.control)
            && self.apply_row_window(seed)
    }

    // [hwpx-cowork] 글자의 가로 위치만 바뀌면 같은 칸의 편집을 합친다. 줄 높이나
    // 쪽 안에서 소비할 줄 수가 바뀌면 다음 그리기·적중 검사 전에 근접한 행 컷을
    // 발행한다. 그러지 않으면 다음 쪽 첫 행이 이전 쪽 꼬리말에 그려질 수 있다.
    pub(super) fn defer_row_text(&mut self, seed: Option<RowTail>, changed_cut: bool) {
        self.row_text = seed.map(|s| (self.deferred_pagination_revision, s));
        if changed_cut && self.row_text.is_some() && !self.settle_row_text() {
            self.paginate_if_needed();
        }
    }

    // [hwpx-cowork] 같은 칸의 입력·IME 교체·Enter는 아직 발행하지 않은 첫 컷에서
    // 최신 IR을 한 번만 측정한다. 다른 칸으로 이동할 때만 이전 칸의 변경을 확정한다.
    pub(super) fn row_text_before(
        &mut self,
        section: usize,
        para: usize,
        control: usize,
        cell: usize,
        cell_para: usize,
    ) -> Option<RowTail> {
        self.prepare_column_cell(section, para, control, cell); // [hwpx-cowork] 논리 칸을 편집하기 전 최신 행 경계를 사용한다.
        // [hwpx-cowork] 원문만 고치는 외부 배치에서도 깨끗한 첫 컷을 얻는다. 섞인 편집은
        // mark_section_pagination_dirty에서 보관한 컷을 지우므로 앞의 변경을 누락할 수 없다.
        if self.batch_mode && self.batch_row_edits.is_some() {
            if let Some((old_cell, seed)) = self.batch_row_edits.as_ref()?.pending.as_ref() {
                if (seed.section, seed.para, seed.control) == (section, para, control) {
                    let Control::Table(table) = &self.document.sections[section].paragraphs[para].controls[control] else {
                        return None;
                    };
                    if table.cells.get(*old_cell)?.row == table.cells.get(cell)?.row {
                        return Some(seed.clone());
                    }
                }
                // [hwpx-cowork] 다른 행으로 건너갈 때 먼저 이전 행의 실제 컷을 확정한다. 줄 수가
                // 바뀌어 아직 미확정인 뒤쪽에 새 입력이 있으면 일반 쪽 나눔이 두 변경을 함께 소비한다.
                let (_, previous) = self.batch_row_edits.as_mut()?.pending.take()?;
                self.batch_mode = false;
                let published = self.certified_row_table(previous.section, previous.para, previous.control)
                    && self.apply_row_window(previous);
                self.batch_mode = true;
                if !published { return None; }
            }
            if self.dirty_sections.iter().any(|dirty| *dirty) || self.typeset_tail_pending() {
                return None;
            }
            self.batch_mode = false;
            let seed = self.row_window_before(section, para, control, cell, None);
            self.batch_mode = true;
            return seed;
        }
        if let (Some((revision, seed)), Some(d)) =
            (&self.row_text, &self.deferred_pagination_descriptor)
        {
            if *revision == d.revision
                && (d.section_index, d.para_index, d.control_index, d.cell_index)
                    == (section, para, control, cell)
                && d.cell_para_index == cell_para
                && self.certified_row_table(section, para, control)
            {
                return Some(seed.clone());
            }
        }
        self.settle_row_text();
        let mut seed = self.row_window_before(section, para, control, cell, Some(cell_para));
        // [hwpx-cowork] 글을 고친 행 이후의 열 구조는 그대로다. 해당 행을 가로질러 같은 전이를 빌리지는 않는다.
        if let (Some(seed), Some(runs)) = (seed.as_mut(), self.row_tail.as_ref().and_then(|job| job.runs.as_ref())) {
            let Control::Table(table) = &self.document.sections[section].paragraphs[para].controls[control] else { return None };
            let changed = table.cells.get(cell)?;
            let end = usize::from(changed.row) + usize::from(changed.row_span);
            let row = usize::from(changed.row);
            let unaffected: Vec<_> = runs.iter().flat_map(|run| {
                [run.start..row.min(run.end), end.max(run.start)..run.end]
            }).filter(|r| !r.is_empty()).collect();
            seed.runs = (!unaffected.is_empty()).then(|| unaffected.into());
        }
        if seed.is_some() || self.cell_range_pending() || !self.certified_row_table(section, para, control) {
            return seed;
        }
        // [hwpx-cowork] 먼 칸으로 곧장 이동하면 직전 칸에서 시작한 조판이 아직 그 쪽을
        // 확정하지 않았을 수 있다. 한/글의 같은 행·칸 컷에서 다음 조각을 한 번만 이어 본다.
        // 옛 쪽과 다시 만난 경우에만 새 칸의 경계를 사용한다. 남은 구역을 입력 중에 완주하지 않는다.
        let previous = self.row_tail.as_ref()?;
        if (previous.section, previous.para, previous.control) != (section, para, control)
            || self.dirty_sections[section]
        {
            return None;
        }
        let next = previous.clone();
        if !self.publish_row_window(next, false) {
            return None;
        }
        self.row_window_before(section, para, control, cell, Some(cell_para))
    }

    pub(super) fn row_window_before(
        &self,
        section_index: usize,
        para_index: usize,
        control_index: usize,
        cell: usize,
        cell_para: Option<usize>,
    ) -> Option<RowTail> {
        // [hwpx-cowork] 2026-11-28 표 문단이 0번이 아니어도 된다(구역에 그런 표 문단이 하나 — `certified_row_table`).
        if !self.certified_row_table(section_index, para_index, control_index) {
            return None;
        }
        self.row_window_on_pages(section_index, para_index, control_index, cell, cell_para)
    }

    /// [hwpx-cowork] 2026-11-29 `row_window_before` 에서 표 인증(`certified_row_table`)을 뺀 몸 — 지금 쪽 목록에서 칸 `cell` 의
    /// 행 창 씨앗을 잡는다. 묶음 안 칸 서식 장부(`cell_format::BatchCellLedger`)는 첫 편집 앞에서 인증을 받고, 그 뒤로는 장부 칸의
    /// 원문만 바뀌고 쪽 목록은 그대로이므로 더 앞 행의 칸이 오면 이 몸으로 씨앗을 다시 잡는다(인증의 구역 revision 은 장부 편집이
    /// 올린 것이라 다시 견주지 않는다).
    pub(super) fn row_window_on_pages(
        &self,
        section_index: usize,
        para_index: usize,
        control_index: usize,
        cell: usize,
        cell_para: Option<usize>,
    ) -> Option<RowTail> {
        let section = &self.document.sections[section_index];
        let Control::Table(table) = section.paragraphs[para_index].controls.get(control_index)?
        else {
            return None;
        };
        // [hwpx-cowork] 2026-12-23 행 창이 받는 표는 모두 옛 길에 남으므로(`lane::row_window_shape`) 여기 닿으면 두 길이 섞인 것이다.
        if self.placed_by_record(section_index, para_index, control_index) {
            crate::renderer::list_layout::tally("route_mixed");
            return None;
        }
        let row = usize::from(table.cells.get(cell)?.row);
        let pages = &self.pagination[section_index].pages;
        let known = self.row_tail.as_ref().map_or(pages.len(), |job| job.page.min(pages.len()));
        // [hwpx-cowork] 2026-11-28 이 표만 담긴 쪽(`fragment`)은 표 첫 쪽(앞 문단과 같이 놓임) 뒤에서 시작한다. 이분 탐색은
        // 그 쪽부터 한다(앞 문단 쪽은 조각이 아니라서 판정이 단조롭지 않다). 0번 문단 표는 0쪽부터 — 종전과 같다.
        let first_pure = pages[..known]
            .iter()
            .position(|p| fragment(p, para_index, control_index).is_some())?;
        let page = first_pure
            + pages[first_pure..known].partition_point(|p| {
                fragment(p, para_index, control_index).is_some_and(|(_, end)| end <= row)
            });
        if page >= known {
            return None;
        }
        // [hwpx-cowork] 2026-11-28 표 끝 쪽(뒤 문단과 같은 쪽)의 행이면 그 앞의 표만 담긴 쪽에서 시작한다 — 창이 표 끝에
        // 닿으면 뒤 끝 창(`edges::measure_tail_band`)이 뒤 문단까지 조판한다.
        let page = if fragment(pages.get(page)?, para_index, control_index).is_none() && page > first_pure {
            page - 1
        } else {
            page
        };
        let start = start_at(pages.get(page)?, para_index, control_index)?;
        // 한 행의 셀 내용 자체가 여러 쪽에 걸치면 문단의 컷 위치도 필요하다.
        let row_end = row + usize::from(table.cells[cell].row_span);
        let focus_end = first_pure
            + pages[first_pure..known].partition_point(|p| {
                start_at(p, para_index, control_index).is_some_and(|s| s.row < row_end)
            });
        // [hwpx-cowork] 2026-11-28 표 첫 쪽(앞 문단과 같은 쪽)에서부터 다시 해야 하면 앞 끝 씨앗(`edges::measure_head_band`).
        let head = || -> Option<RowTail> {
            if para_index == 0 || self.dirty_sections[section_index] {
                return None;
            }
            let first_page = pages[..first_pure].iter().position(|p| {
                p.column_contents.iter().any(|c| {
                    c.items.iter().any(|i| {
                        matches!(i, PageItem::PartialTable { para_index: pi, control_index: ci, .. }
                            if *pi == para_index && *ci == control_index)
                    })
                })
            })?;
            Some(RowTail {
                section: section_index,
                para: para_index,
                control: control_index,
                page: first_page,
                start: RowStart { row: 0, cut: Vec::new(), height: None, continuation: false },
                preceding_page: false,
                focus_end: focus_end.max(first_pure),
                join_after: self
                    .row_tail
                    .as_ref()
                    .map_or(0, |old| old.join_after.max(old.page))
                    .max(focus_end),
                head: true,
                columns_changed: self.row_tail.as_ref().is_some_and(|tail| tail.columns_changed),
                transition: None,
                runs: None,
            })
        };
        if start.row > row {
            // 편집한 행이 표 첫 쪽에 있다.
            return if page == first_pure { head() } else { None };
        }
        if focus_end == known
            && known < pages.len()
            && self
                .row_tail
                .as_ref()
                .is_some_and(|t| t.start.row < row_end)
        {
            return None;
        }
        // 앞 쪽이 같은 행을 소유하면 첫 조각부터, 행이 경계에서 짧아질 수
        // 있으면 바로 앞 한 쪽부터 재생한다. 기존 미확정 쪽에서는 이전 컷을 쓰지 않는다.
        let mut preceding_page = page > 0 && start.row == row && start.cut.is_empty();
        // [hwpx-cowork] 2026-11-28 앞 쪽이 표만 담긴 쪽이 아니면(표 첫 쪽) 그 쪽부터 — 앞 끝 씨앗.
        if preceding_page && page <= first_pure {
            return head();
        }
        let mut page = if preceding_page { page - 1 } else { page };
        let mut focus = focus_end;
        // [hwpx-cowork] 긴 칸에서는 이미 소비한 문단의 줄 수와 실제 쪽 시작 컷을
        // 대조한다. 편집 문단보다 앞선 컷을 그대로 쓸 수 있으면 그 자리에서 재개한다.
        // 세로 병합의 컷은 블록 원장을 사용하므로 아래 단일 행 증명에 넣지 않는다.
        if let Some(paragraph) = cell_para.filter(|_| focus_end.saturating_sub(page) > 2) {
            let cell_model = &table.cells[cell];
            let first = table.cells.partition_point(|c| usize::from(c.row) < row);
            let row_cells =
                &table.cells[first..table.cells.partition_point(|c| usize::from(c.row) <= row)];
            let measured = self.measured_sections[section_index]
                .tables
                .iter()
                .find(|m| m.para_index == para_index && m.control_index == control_index)
                .and_then(|m| m.cells.get(cell));
            if let Some(m) = measured.filter(|m| {
                row_cells.iter().all(|c| c.row_span == 1)
                    && m.row == row
                    && m.col == usize::from(cell_model.col)
                    && m.para_line_counts.len() == cell_model.paragraphs.len()
                    && paragraph < m.para_line_counts.len()
            }) {
                let prefix: usize = m.para_line_counts[..paragraph].iter().sum();
                let origin = page;
                let upto = pages[page..focus_end].partition_point(|p| {
                    start_at(p, para_index, control_index).is_some_and(|s| {
                        s.row < row
                            || (s.row == row
                                && s.height.is_none()
                                && (s.cut.is_empty()
                                    || s.cut.get(cell - first).is_some_and(|&v| v <= prefix)))
                    })
                });
                if upto > 0 {
                    let target = origin + upto - 1;
                    page = target.saturating_sub(1).max(origin);
                    preceding_page = page < target || (page == origin && preceding_page);
                    focus = target;
                }
            }
        }
        if self.dirty_sections[section_index] {
            return None;
        }
        while plain_start(pages.get(page)?, para_index, control_index).is_none() {
            match page.checked_sub(1).filter(|&p| p >= first_pure) {
                Some(p) => page = p,
                None => return head(),
            }
            preceding_page = true;
        }
        Some(RowTail {
            section: section_index,
            para: para_index,
            control: control_index,
            page,
            start: start_at(pages.get(page)?, para_index, control_index)?,
            preceding_page,
            focus_end: focus,
            join_after: self
                .row_tail
                .as_ref()
                .map_or(0, |old| old.join_after.max(old.page))
                .max(focus_end),
            head: false,
            columns_changed: self.row_tail.as_ref().is_some_and(|tail| tail.columns_changed),
            transition: None,
            runs: None,
        })
    }

    /// `Err(())` = 표를 끝까지 냈는데 뒤 문단이 있다 — 뒤 끝 창(`edges::measure_tail_band`)으로 다시 한다.
    fn measure_band(&mut self, seed: &RowTail) -> Option<Result<Band, ()>> {
        let section_index = seed.section;
        let control_index = seed.control;
        let page = seed.page;
        let pages = &self.pagination[section_index].pages;
        let old_page = pages.get(page.min(pages.len().checked_sub(1)?))?;
        let para = seed.para; // [hwpx-cowork] 2026-11-28 표를 품은 본문 문단(종전에는 0)
        let old_start = start_at(old_page, para, control_index)?;
        let span = fragment(old_page, para, control_index)?
            .1
            .saturating_sub(old_start.row)
            .max(1);
        let Control::Table(table) =
            &self.document.sections[section_index].paragraphs[para].controls[control_index]
        else {
            return None;
        };
        let rows = usize::from(table.row_count);
        let previous = pages
            .get(page.saturating_sub(1))
            .and_then(|p| start_at(p, para, control_index));
        let mut base = previous.as_ref()
            .map_or(seed.start.row, |s| s.row)
            .min(seed.start.row.saturating_sub(span));
        let ahead_page = &pages[(page + 3)
            .max(seed.focus_end.saturating_add(1))
            .min(pages.len() - 1)];
        let ahead = match fragment(ahead_page, para, control_index) {
            Some((_, end)) => end,
            // [hwpx-cowork] 2026-11-28 창이 표 끝 쪽(뒤 문단과 같이 놓인 쪽) 또는 그 뒤 뒤 문단만의 쪽에 닿는다 — 뒤 끝 창
            // (`edges::measure_tail_band`)으로. 표만 담긴 쪽은 표 첫 쪽 뒤에 이어져 있으므로, 씨앗 쪽 뒤의 그런 쪽이 아닌 쪽은 표 끝 쪽부터다.
            None if para + 1 != self.document.sections[section_index].paragraphs.len() => {
                return Some(Err(()));
            }
            None => return None,
        };
        // [hwpx-cowork] 열 삭제로 쪽당 행 수가 달라지면 옛 쪽 번호의 끝은 실제 컷보다 뒤처진다.
        // 먼 칸을 읽는 묶음도 잘린 로컬 표를 실제 문서의 끝으로 오인하지 않도록 여유 행을 준다.
        let requested = seed.focus_end.saturating_sub(page);
        let lookahead = if seed.columns_changed && requested > 3 { requested + 5 } else { 3 };
        let recent_span = previous.as_ref().map_or(0, |prev| seed.start.row.saturating_sub(prev.row));
        let expected_span = if lookahead > 3 { span.max(recent_span) } else { span };
        let mut end = (ahead + 1)
            .max(
                seed.start
                    .row
                    .saturating_add(expected_span.saturating_mul(lookahead))
                    .saturating_add(2),
            )
            .min(rows);
        // [hwpx-cowork] 투영 경계가 세로 병합을 자르지 않게 한다. 실제 저장 칸을
        // 기준으로 양쪽을 확장하므로 새로 삽입·삭제한 뒤의 격자에도 동일하게 적용된다.
        loop {
            let mut first = base;
            let mut last = end;
            for col in 0..table.col_count {
                let left = table.cell_index_at(base as u16, col)?;
                let right = table.cell_index_at((end - 1) as u16, col)?;
                first = first.min(usize::from(table.cells[left].row));
                last = last.max(
                    usize::from(table.cells[right].row) + usize::from(table.cells[right].row_span),
                );
            }
            if (base, end) == (first, last) {
                break;
            }
            base = first;
            end = last;
        }
        // [hwpx-cowork] 2026-11-28 표 칸 범위 서식: 이 창이 잴 행의 칸은 여기서 처음 방문한다(`range_format::cells`).
        self.resolve_cell_format_rows(section_index, para, control_index, base..end);
        let Control::Table(table) =
            &self.document.sections[section_index].paragraphs[para].controls[control_index]
        else {
            return None;
        };
        let first_cell = table.cells.partition_point(|c| usize::from(c.row) < base);
        let projected = project_table(table, base..end)?;
        // 복제할 host에서 원본의 전체 칸 벡터를 제외한다. 교환 구간에는 조판 호출이 없다.
        let host = &mut self.document.sections[section_index].paragraphs[para];
        let original = std::mem::replace(
            &mut host.controls[control_index],
            Control::Table(Box::default()),
        );
        let mut local: Paragraph = host.clone();
        host.controls[control_index] = original;
        local.controls[control_index] = Control::Table(Box::new(projected));
        let Control::Table(table) = &local.controls[control_index] else {
            return None;
        };
        let section = &self.document.sections[section_index];
        let Control::Table(source) = &section.paragraphs[para].controls[control_index] else {
            return None;
        };
        let overlay = std::sync::Arc::new(
            self.render_normalization
                .overlay
                .for_row_band(source, table, base)?,
        );
        let def = &section.section_def;
        let column = Self::find_initial_column_def(&section.paragraphs);
        let profile = self.effective_layout_profile();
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
        // HWPX는 native HWP5 편집 전용 행 하한 배분을 사용하지 않는다(HeightMeasurer).
        if profile.session_edited() {
            return None;
        }
        let measured = measurer.measure_table(table, 0, control_index, &self.styles);
        let engine = TypesetEngine::new_with_render_normalization(self.dpi, overlay.clone())
            .with_section_column_spacing_hu(i32::from(def.column_spacing))
            .with_cell_compose_memo(Some(self.cell_compose_memo.clone()))
            .with_paragraph_format_memo(Some(self.paragraph_format_memo.clone()));
        let paragraphs = std::slice::from_ref(&local);
        // [hwpx-cowork] 투영한 원본 행도 공통 구역의 쪽·단·표 조각 진입에서 배치한다.
        // 앞 조각의 실제 행·칸별 컷은 첫 조각이 방출되기 전에 복원한다.
        let mut job = engine.begin_resumable_table_pagination(
            paragraphs,
            // [hwpx-cowork] 2026-11-28 로컬 문단 목록의 0번은 표 문단 — 그 문단의 구성부터 준다(0번 문단 표는 종전 그대로).
            self.composed[section_index].get(para..)?,
            &self.styles,
            def,
            &column,
            section_index,
            std::slice::from_ref(&measured),
            profile,
            false,
            crate::document_core::queries::rendering::uses_hwp3_origin_page_tolerance(&self.document),
            0,
            control_index,
            2,
        )?;
        if seed.start.continuation {
            engine.resume_table_band(
                &mut job,
                seed.start.row - base,
                &seed.start.cut,
                seed.start.height,
            );
        }
        let budget = (if seed.preceding_page { 3 } else { 2 })
            .max(seed.focus_end.saturating_sub(seed.page) + 1);
        let mut step = engine.step_resumable_table_pagination(
            &mut job,
            &local,
            paragraphs,
            table,
            &measured,
            &self.styles,
            budget,
        );
        // [hwpx-cowork] 마지막 쪽에서 세로 병합이 이어지면 기존 조판기의 원장을
        // 유지한 채 다음 쪽까지 마쳐서 독립적으로 재개 가능한 경계에 선다.
        let mut emitted_budget = budget;
        if !step.complete && TypesetEngine::table_band_cursor(&job).is_none() {
            step = engine.step_resumable_table_pagination(
                &mut job,
                &local,
                paragraphs,
                table,
                &measured,
                &self.styles,
                1,
            );
            emitted_budget += 1;
        }
        if step.complete && end != rows {
            return None;
        }
        // [hwpx-cowork] 2026-11-28 표 뒤에 문단이 있으면 표 끝 쪽은 그 문단과 같이 놓인다 — 로컬 조판(표 문단만)이 그 쪽을
        // 낼 수 없으므로 표를 끝까지 낸 창은 쓰지 않는다(종전 길로 넘긴다).
        if step.complete && para + 1 != self.document.sections[section_index].paragraphs.len() {
            return Some(Err(()));
        }
        let next = if step.complete {
            None
        } else {
            let (row, cut, height) = TypesetEngine::table_band_cursor(&job)?;
            Some(RowStart {
                row: base + row,
                cut,
                height,
                continuation: true,
            })
        };
        let pages = engine
            .publish_table_fragments(job, paragraphs, section_index)
            .pages;
        // [hwpx-cowork] 원본 문단 번호는 표 항목과 단의 배치 기록 키 양쪽에 쓰인다.
        let mut pages: Vec<_> = pages.into_iter()
            .filter(|p| p.column_contents.iter().any(|col| !col.items.is_empty()))
            .map(|p| p.into_shifted(para as i32)).collect();
        if pages.is_empty() || pages.len() > emitted_budget {
            return None;
        }
        for page in &mut pages {
            fragment(page, para, control_index)?;
            let item = &mut page.column_contents[0].items[0];
            shift_fragment(item, base as isize, first_cell as isize)?;
            if let PageItem::PartialTable {
                fragment_row_heights: Some(heights),
                ..
            } = item
            {
                let previous = self.measured_sections[section_index]
                    .tables
                    .iter()
                    .find(|m| m.control_index == control_index && m.para_index == para)?;
                let mut source_heights = previous.row_heights.clone();
                source_heights
                    .get_mut(base..base + heights.len())?
                    .copy_from_slice(heights);
                *heights = source_heights;
            }
        }
        Some(Ok(Band {
            page: None,
            pages,
            next,
            base,
            first_cell,
            measured,
            host: local,
            overlay,
        }))
    }

    pub(super) fn apply_row_window(&mut self, seed: RowTail) -> bool {
        self.publish_row_window(seed, true)
    }

    // [hwpx-cowork] 배치 안에서는 아직 어떤 중간 쪽도 발행하지 않는다.
    pub(super) fn apply_cell_text_window(&mut self, seed: RowTail, cell: usize) -> bool {
        if self.batch_mode {
            if let Some(batch) = &mut self.batch_row_edits {
                batch.pending = Some((cell, seed));
                return true;
            }
        }
        self.apply_row_window(seed)
    }

    fn publish_row_window(&mut self, seed: RowTail, focused: bool) -> bool {
        self.publish_row_edit(seed, focused, None)
    }

    // [hwpx-cowork] 가로 병합·나누기는 행 수가 같아도 그 행의 원본 칸 서수가 바뀐다.
    // 행 창의 같은 측정이 쪽 배치와 그리기 양쪽의 칸 슬라이스를 함께 교체한다.
    fn publish_row_edit(&mut self, seed: RowTail, focused: bool, changed_row: Option<usize>) -> bool {
        // [hwpx-cowork] 2026-11-28 표 첫 쪽·끝 쪽(앞뒤 문단과 같은 쪽)은 작은 구역 조판(`edges`)으로.
        let band = if seed.head {
            self.measure_head_band(&seed)
        } else {
            match self.measure_band(&seed) {
                Some(Ok(band)) => Some(band),
                Some(Err(())) => self.measure_tail_band(&seed),
                None => None,
            }
        };
        let Some(mut band) = band else {
            return false;
        };
        let start_page = band.page.unwrap_or(seed.page); // [hwpx-cowork] 2026-11-28
        let section_index = seed.section;
        let control_index = seed.control;
        let para = seed.para; // [hwpx-cowork] 2026-11-28
        let rows =
            match &self.document.sections[section_index].paragraphs[para].controls[control_index] {
                Control::Table(table) => table.row_count,
                _ => return false,
            };
        let eligible =
            |table: &MeasuredTable| table.para_index == para && table.control_index == control_index;
        let Some(old) = self.measured_sections[section_index]
            .tables
            .iter_mut()
            .find(|m| eligible(m))
        else {
            return false;
        };
        let Some(paint) = self.measured_tables[section_index]
            .iter_mut()
            .find(|m| eligible(m))
        else {
            return false;
        };
        if !can_patch_metrics(old, &band, changed_row, seed.columns_changed) || !can_patch_metrics(paint, &band, changed_row, seed.columns_changed) {
            return false;
        }
        let pages = &self.pagination[section_index].pages;
        let first_number = pages.first().map_or(1, |p| p.page_number);
        // [hwpx-cowork] 이어지는 조각 번호는 직전 원본 단의 기록에서 잇는다. 앞에 본문만 있는
        // 쪽 수는 세지 않으며 앞쪽 조각과 같은 쪽에 놓인 뒤 문단도 번호를 소비하지 않는다.
        let key = (para, control_index);
        // [hwpx-cowork] 가로 합치기·나누기는 뒤 행의 원본 칸 차례를 바꾼다. 편집한 행 뒤의
        // 실제 칸 조각 기록 하나를 원본 행 색인과 대조해 이 이동량을 얻는다. 쪽/행/열 수를 추측하지 않는다.
        let cell_shift = changed_row.filter(|_| !seed.columns_changed).and_then(|row| {
            let q = pages[start_page.min(pages.len())..].iter().flat_map(|p| &p.column_contents)
                .filter_map(|c| c.placement_records.get(&key)?.fragment.as_ref())
                .flat_map(|r| &r.cells).find(|q| usize::from(q.row) > row)?;
            let Control::Table(t) = &self.document.sections[section_index].paragraphs[para].controls[control_index]
                else { return None };
            let source = t.cells.partition_point(|c| c.row < q.row) + usize::from(q.cell_index_in_row);
            Some((row, source as isize - q.cell as isize))
        });
        let mut next_index = start_page.checked_sub(1).and_then(|prev| pages.get(prev))
            .and_then(|p| p.column_contents.iter().rev().find_map(|c| c.placement_records.get(&key)?.fragment.as_ref()))
            .map_or(0, |r| r.index + 1);
        for col in band.pages.iter_mut().flat_map(|p| &mut p.column_contents) {
            if let Some(record) = col.placement_records.get_mut(&key).and_then(|r| r.fragment.as_mut()) {
                if shift_fragment_record(record, band.base as isize, band.first_cell as isize, next_index).is_none() {
                    return false;
                }
                next_index += 1;
            }
        }
        let next_page = start_page + band.pages.len();
        // 한 행이 한 쪽을 채우면 삽입 시 접합할 옛 쪽 번호도 하나 달라진다.
        let seam = band.next.as_ref().and_then(|cursor| {
            [
                Some(next_page),
                next_page.checked_sub(1),
                next_page.checked_add(1),
            ]
            .into_iter()
            .flatten()
            .filter(|&p| p > start_page && p >= seed.join_after)
            .find(|&p| {
                pages
                    .get(p)
                    .and_then(|old| plain_start(old, para, control_index))
                    .as_ref()
                    == Some(cursor)
            })
        });
        let end = if band.next.is_none() {
            pages.len()
        } else {
            seam.unwrap_or(next_page.min(pages.len()))
        };
        // [hwpx-cowork] 구역 내부 쪽 번호와 화면 캐시의 문서 전체 번호를 구분한다.
        // 번호 재시작·홀짝 머리말·바탕쪽 등이 있으면 구역 간 carry는 정규 조판에서 다시 결정한다.
        let page_base: usize = self.pagination[..section_index].iter().map(|s| s.pages.len()).sum();
        let delta = next_page as i64 - end as i64;
        if delta != 0 && (section_index + 1..self.document.sections.len()).any(|i| {
            let def = &self.document.sections[i].section_def;
            self.flow_sections.get(i).and_then(Option::as_ref).is_none() || def.page_num != 0 || def.page_num_type != 0
        }) {
            return false;
        }
        self.typeset_resume.window_pages.set(band.pages.len());
        self.typeset_resume.window_rows.set(band.measured.row_heights.len());
        self.typeset_resume.table_windows.set(self.typeset_resume.table_windows.get() + 1);
        let replace_cells = changed_row.is_some() || seed.columns_changed;
        patch_metrics(old, &band, replace_cells);
        patch_metrics(paint, &band, replace_cells);
        let pages = &mut self.pagination[section_index].pages;
        pages.splice(
            start_page..end,
            band.pages.into_iter().enumerate().map(|(i, mut p)| {
                p.page_index = (start_page + i) as u32;
                p.page_number = first_number + p.page_index;
                p
            }),
        );
        if let Some((row, cell_offset)) = cell_shift.filter(|(_, shift)| *shift != 0) {
            for record in pages[next_page..].iter_mut().flat_map(|p| &mut p.column_contents)
                .filter_map(|c| c.placement_records.get_mut(&key)?.fragment.as_mut())
            {
                for q in record.cells.iter_mut().filter(|q| usize::from(q.row) > row) {
                    q.cell = (q.cell as isize + cell_offset) as u32;
                }
            }
        }
        if end != next_page {
            for (i, page) in pages.iter_mut().enumerate().skip(next_page) {
                page.page_index = i as u32;
                page.page_number = first_number + page.page_index;
                for col in &mut page.column_contents {
                    if let Some(record) = col.placement_records.get_mut(&key).and_then(|r| r.fragment.as_mut()) {
                        record.index = next_index;
                        for cell in &mut record.cells { cell.piece = next_index; }
                        next_index += 1;
                    }
                }
            }
            for following in &mut self.pagination[section_index + 1..] {
                for page in &mut following.pages {
                    page.page_number = (i64::from(page.page_number) + delta) as u32;
                }
            }
            self.invalidate_page_tree_cache_from((page_base + start_page) as u32);
        }
        // [hwpx-cowork] 한/글의 끝 줄 컷이 남았어도 다음 창 진입에서 다 소비할 수 있다.
        // 그 경우까지 포함해 조판기에 실제로 넣고 돌려받은 컷·높이·이어짐 상태가 같은 전이만 반복한다.
        let transition = band.next.as_ref().and_then(|end| {
            (seed.columns_changed && seed.runs.is_some() && !seed.head && seed.start.continuation
                && end.continuation && end.cut == seed.start.cut && end.height == seed.start.height
                && end.row > seed.start.row && start_page == seed.page)
                .then(|| (next_page - start_page, end.row - seed.start.row))
        });
        if transition.is_some() { let n = &self.typeset_resume.column_transitions; n.set(n.get() + 1); }
        self.row_tail = match band.next {
            Some(start) if seam.is_none() => Some(RowTail {
                section: section_index,
                para,
                control: control_index,
                page: next_page,
                start,
                preceding_page: false,
                focus_end: 0,
                join_after: seed.join_after,
                head: false,
                columns_changed: seed.columns_changed,
                transition,
                runs: seed.runs,
            }),
            _ => None,
        };
        self.dirty_sections[section_index] = false;
        if let Some(bits) = &mut self.dirty_paragraphs[section_index] {
            bits.fill(false);
        }
        self.only_text_edits_pending.set(false);
        self.deferred_pagination_descriptor = None;
        self.row_text = None; // [hwpx-cowork] 같은 칸에서 이어 친 최신 상태까지 발행했다.
        self.pending_pagination_job = None;
        self.typeset_unchanged_before[section_index] = None;
        let rev = self.render_normalization.section_revisions[section_index];
        self.render_normalization.unprojected_revisions[section_index] = Some(rev);
        self.accept_row_table_revision(section_index);
        // [hwpx-cowork] 2026-11-28 그리기 사본(`row_paint_page`)은 로컬 문단 목록 하나로 그려 0번 문단 표만 안다 — 다른 문단의
        // 표는 보통 그리기(패치한 측정값·새 쪽 목록)로 그린다.
        if focused && para != 0 {
            self.row_paint = None;
        } else if focused {
            self.row_paint = Some(RowPaint {
                pages: start_page..next_page,
                section: section_index,
                control: control_index,
                revision: rev,
                first_row: band.base,
                total_rows: rows,
                first_cell: band.first_cell,
                host: band.host,
                measured: band.measured,
                overlay: band.overlay,
            });
        }
        // 이 표에는 머리말·필드·바탕쪽이 없으므로 변하지 않은 앞뒤 쪽의
        // 그림 트리까지 버리지 않는다. 행 번호 자체가 이동한 경우는 위에서 별도로 처리했다.
        for page in page_base + start_page..page_base + next_page {
            if let Some(slot) = self.page_tree_cache.borrow_mut().get_mut(page) {
                *slot = None;
            }
            if let Some(slot) = self.layer_tree_json_cache.borrow_mut().get_mut(page) {
                slot.clear();
            }
            if let Some(slot) = self.page_layer_tree_cache.borrow_mut().get_mut(page) {
                slot.clear();
            }
        }
        self.header_footer_preview_tree_cache.borrow_mut().take();
        self.typeset_resume
            .flow_window_edits
            .set(self.typeset_resume.flow_window_edits.get() + 1);
        true
    }

    // [hwpx-cowork] 열 변화의 미발행 부분은 예전 쪽 번호에서 높이만 고쳐 그릴 수 없다.
    // 페이지와 논리 칸의 두 조회 모두 같은 한/글 조판 진행점을 소비한다.
    pub(super) fn column_layout_pending(&self) -> bool {
        self.row_tail.as_ref().is_some_and(|job| job.columns_changed)
    }

    // [hwpx-cowork] 반복되지 않는 앞쪽도 같은 한/글 조판기에 여러 쪽을 한 번에 준다.
    // 유휴 콜백의 작은 예산은 그대로 두고, 먼 칸을 즉시 읽는 동기 경로에서만 사용한다.
    fn advance_column_prefix(&mut self, distance: usize) -> bool {
        let Some(job) = self.row_tail.as_ref() else { return false };
        if !job.columns_changed || job.head || job.runs.is_some() || distance < 5
            || !self.certified_row_table(job.section, job.para, job.control) || self.dirty_sections[job.section] {
            return false;
        }
        let end = job.page.saturating_add(distance.min(24));
        let pages = &self.pagination[job.section].pages;
        if pages.get(end.saturating_add(1)).and_then(|p| fragment(p, job.para, job.control)).is_none() {
            return false;
        }
        let mut seed = job.clone();
        seed.focus_end = end;
        self.publish_row_window(seed, false)
    }

    pub(super) fn prepare_column_cell(&mut self, section: usize, para: usize, control: usize, cell: usize) {
        let Some(job) = self.row_tail.as_ref().filter(|j| j.columns_changed) else { return };
        if (section, para, control) != (job.section, job.para, job.control) { return; }
        let Some(Control::Table(table)) = self.document.sections[section].paragraphs[para].controls.get(control)
            else { return };
        let Some(cell) = table.cells.get(cell) else { return };
        let end = usize::from(cell.row) + usize::from(cell.row_span);
        let mut max_pages = 24;
        while self.row_tail.as_ref().is_some_and(|j| j.columns_changed && j.start.row < end) {
            if !self.repeat_column_pages(Some(end), usize::MAX) {
                // [hwpx-cowork] 논리 캐럿에 닿는 창은 배치에 쓴 행 사본으로 바로 그린다.
                let j = self.row_tail.as_ref().unwrap();
                let span = self.pagination[section].pages.get(j.page).and_then(|pg| {
                    let first = start_at(pg, para, control)?.row;
                    Some(fragment(pg, para, control)?.1.saturating_sub(first))
                }).unwrap_or(1);
                let rows = end.saturating_sub(j.start.row);
                let distance = (rows / span.max(1)).saturating_sub(2).min(max_pages);
                if distance >= 5 && j.runs.is_none() {
                    if self.advance_column_prefix(distance) { continue; }
                    max_pages = distance / 2;
                }
                self.advance_one_row_band(rows <= span.saturating_mul(2) + 1);
            }
        }
    }

    pub(super) fn prepare_column_page(&mut self, page: u32) {
        let Some(job) = self.row_tail.as_ref().filter(|j| j.columns_changed) else { return };
        let base: usize = self.pagination[..job.section].iter().map(|section| section.pages.len()).sum();
        let Some(local) = (page as usize).checked_sub(base) else { return };
        let mut max_pages = 24;
        while self.row_tail.as_ref().is_some_and(|j| j.columns_changed && j.page <= local.saturating_add(1)) {
            let at = self.row_tail.as_ref().unwrap().page;
            let remaining = local.saturating_sub(at);
            if remaining == 0 || !self.repeat_column_pages(None, remaining) {
                let focused = at <= local && local.saturating_sub(at) < 2;
                let distance = remaining.saturating_sub(2).min(max_pages);
                if distance >= 5 && self.row_tail.as_ref().is_some_and(|j| j.runs.is_none()) {
                    if self.advance_column_prefix(distance) { continue; }
                    max_pages = distance / 2;
                }
                self.advance_one_row_band(focused);
            }
        }
    }

    pub(super) fn advance_row_tail(&mut self) -> TypesetTailState {
        if self.repeat_column_pages(None, 16) { return TypesetTailState::Pending; } // [hwpx-cowork] 유휴 작업 한 번의 복사량을 제한한다.
        self.advance_one_row_band(false)
    }

    fn advance_one_row_band(&mut self, focused: bool) -> TypesetTailState {
        let seed = self.row_tail.as_ref().unwrap().clone();
        let idx = seed.section;
        if self.certified_row_table(idx, seed.para, seed.control)
            && !self.dirty_sections[idx]
            && self.publish_row_window(seed, focused)
        {
            return if self.row_tail.is_some() {
                TypesetTailState::Pending
            } else {
                TypesetTailState::Complete
            };
        }
        self.row_tail = None;
        self.mark_section_pagination_dirty(idx);
        self.paginate();
        TypesetTailState::Complete
    }
}

fn shift_metrics(table: &mut MeasuredTable, row: usize, cols: usize, insert: bool) {
    let neighbour = row.min(table.row_heights.len() - 1);
    let change = |v: &mut Vec<f64>| {
        if insert {
            v.insert(row, v[neighbour]);
        } else {
            v.remove(row);
        }
    };
    change(&mut table.row_heights);
    if let Some(v) = &mut table.row_frame_heights {
        change(v);
    }
    // 전체 재측정도 행 수가 달라지면 이전 행 수의 하한을 사용하지 않는다.
    table.baseline_row_heights = None;
    let rows = table.row_heights.len();
    if !table.cells.is_empty() {
        if insert {
            let copy = table.cells[neighbour * cols..(neighbour + 1) * cols].to_vec();
            table.cells.splice(row * cols..row * cols, copy);
        } else {
            table.cells.drain(row * cols..(row + 1) * cols);
        }
        for (i, c) in table.cells.iter_mut().enumerate().skip(row * cols) {
            c.row = i / cols;
        }
    }
    if !table.row_block_start.is_empty() {
        table.row_block_start = (0..rows).collect();
    }
    if !table.row_block_end.is_empty() {
        table.row_block_end = (1..=rows).collect();
    }
    let prev = *table.cumulative_heights.last().unwrap();
    table.cumulative_heights.resize(rows + 1, 0.0);
    for i in row..rows {
        table.cumulative_heights[i + 1] = table.cumulative_heights[i]
            + table.row_heights[i]
            + if i > 0 { table.cell_spacing } else { 0.0 };
    }
    table.total_height += table.cumulative_heights[rows] - prev;
}

// [hwpx-cowork] 열 너비는 새 측정·그리기가 소유한다. 쪽 경계 재사용에는 모든 행에 대해
// 셀별 줄 컷·위아래 여백·행과 프레임 높이가 같고 쪼갤 내용이 없다는 증거가 필요하다.
fn same_single_line_rows(old: &MeasuredTable, new: &MeasuredTable) -> bool {
    let rows = old.row_heights.len();
    if rows == 0 || old.row_heights != new.row_heights || old.row_frame_heights != new.row_frame_heights
        || old.total_height != new.total_height || old.cell_spacing != new.cell_spacing
        || !old.fragment_block_frames.is_empty() || !new.fragment_block_frames.is_empty()
        || old.cells.len() < rows || new.cells.len() < rows
        || old.cells.len() % rows != 0 || new.cells.len() % rows != 0 {
        return false;
    }
    let old_rows = old.cells.chunks_exact(old.cells.len() / rows);
    let new_rows = new.cells.chunks_exact(new.cells.len() / rows);
    old_rows.zip(new_rows).enumerate().all(|(row, (before, after))| {
        let first = &before[0];
        before.iter().enumerate().chain(after.iter().enumerate()).all(|(col, c)| {
            c.row == row && c.col == col && c.row_span == 1 && !c.has_nested_table
                && c.nested_split_row_count == 0 && c.para_line_counts.as_slice() == [1]
                && c.padding_top == first.padding_top && c.padding_bottom == first.padding_bottom
                && c.line_heights == first.line_heights && c.total_content_height == first.total_content_height
        })
    })
}

fn can_patch_metrics(old: &MeasuredTable, band: &Band, changed_row: Option<usize>, columns_changed: bool) -> bool {
    let fresh = &band.measured;
    let end = band.base + fresh.row_heights.len();
    if old.row_heights.len() < end || old.cumulative_heights.len() != old.row_heights.len() + 1
        || old.row_frame_heights.is_some() != fresh.row_frame_heights.is_some() {
        return false;
    }
    if columns_changed {
        // [hwpx-cowork] 한 창에 서로 다른 열 수를 가진 구세대·신세대 행이 함께 있을 수 있다.
        return old.cells.is_empty() == fresh.cells.is_empty();
    }
    if let Some(row) = changed_row {
        return (band.base..end).contains(&row)
            && old.cells.is_empty() == fresh.cells.is_empty()
            && (old.cells.is_empty() || old.cells.partition_point(|c| c.row < band.base) == band.first_cell);
    }
    (fresh.cells.is_empty() && old.cells.is_empty())
            || (!fresh.cells.is_empty()
                && old
                    .cells
                    .get(band.first_cell..band.first_cell + fresh.cells.len())
                    .is_some_and(|cells| {
                        cells
                            .iter()
                            .zip(&fresh.cells)
                            .all(|(a, b)| a.row == band.base + b.row && a.col == b.col)
                    }))
}

fn patch_metrics(old: &mut MeasuredTable, band: &Band, splice_cells: bool) {
    let fresh = &band.measured;
    let range = band.base..band.base + fresh.row_heights.len();
    if old.row_heights[range.clone()] != fresh.row_heights {
        old.row_heights[range.clone()].copy_from_slice(&fresh.row_heights);
        let prev = *old.cumulative_heights.last().unwrap();
        for i in range.start..old.row_heights.len() {
            old.cumulative_heights[i + 1] = old.cumulative_heights[i]
                + old.row_heights[i]
                + if i > 0 { old.cell_spacing } else { 0.0 };
        }
        old.total_height += *old.cumulative_heights.last().unwrap() - prev;
    }
    if let (Some(all), Some(local)) = (&mut old.row_frame_heights, &fresh.row_frame_heights) {
        all[range.clone()].copy_from_slice(local);
    }
    if splice_cells && !fresh.cells.is_empty() {
        let end = old.cells.partition_point(|c| c.row < range.end);
        let begin = old.cells.partition_point(|c| c.row < range.start);
        old.cells.splice(begin..end, fresh.cells.iter().cloned().map(|mut c| {
            c.row += range.start;
            c
        }));
    } else if !fresh.cells.is_empty() {
        for (target, item) in old.cells[band.first_cell..band.first_cell + fresh.cells.len()]
            .iter_mut()
            .zip(&fresh.cells)
        {
            target.clone_from(item);
            target.row += range.start;
        }
    }
}
