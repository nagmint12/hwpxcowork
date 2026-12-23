//! [hwpx-cowork] 2026-11-28 표 조각 K10a·K10a-2: 표 조각 기록
//! (조각 상자·행 기록·칸 조각)의 꼴과 생산자.
//!
//! **꼴은 하나다**(이 파일이 생산자). 예전 `pagination.rs` 의 R7A `TableFragmentRecord`(조각 상자: 위끝·높이)와 K10a 의
//! `TablePieceRecord`(행·칸 조각)를 이 `TableFragmentRecord` 하나로 합쳤고 `pagination.rs`(단)는 다시 내보내기만 한다.
//!
//! **길도 하나다**: 쪽 나눔이 조각을 낼 때(`continuation/fragment/emit.rs record_table_fragment` — 그 조각의 `PageItem` 을 만든 바로
//! 뒤, 단에 넣기 전) [`fragment_record`] 가 이 기록을 만들고, 상태의 `record_table_fragment` → 단을 닫을 때
//! `ColumnContent::placement_records[(문단, 조판 부호)].fragment` → 그리기 `LayoutEngine` 의 배치 기록으로 간다(R7A 상자가 가던 길 그대로).
//! 그래서 `table_piece` 밖에서 이어 놓는 조각(대기열 이어 놓기 `continuation/job.rs`)도 같은 기록을 갖는다. 두 번째 사본은 없다 —
//! `table_piece` 는 반환 `ret` 만 쪽 내용에서 읽는다(아래 [`EmitMark`]).
//!
//! 구조 정리 2단계 ⓟ(결과 그대로): 이 기록의 새 칸(`ret`·`rows`·`cells`)은 아직 아무도 읽지 않는다. 그리기는 지금처럼 위끝·높이만 견준다
//! (`page_placement_list::table_fragment_check`). 판단은 하지 않고 이미 정해진 값을 옮겨 적기만 한다:
//! - `rows[].height_hu`: 조각 항목이 그리기에 넘기는 행 높이 그대로(조각 행 높이 `fragment_row_heights` 가 있으면 그것, 없으면 측정
//!   행 높이, 첫 행·끝 행은 `start_row_height_override`·`end_row_height_override`). 행 아래끝 확정(U = max(b, K) 또는 H)과의 대조·바꿈은
//!   2단계 ⓒ(K10b — 그리기가 이 칸을 읽을 때).
//! - `cells[]`: 이 조각에 걸친 칸마다 칸 조각. 줄 범위 `[cut_start, cut_end)` 는 그리기 `layout/table_partial.rs` 가 같은 조각
//!   항목에서 고르는 순서 그대로 읽는다 — ① 걸침 칸 몫 `straddle_page_bands[].fragment_cut`(쪽 나눔이 이 조각에 정한 창), ② 나뉜 행
//!   (`cell_cut_window` — 행 공간 `start_cut`·`end_cut` 은 그 행 `row_span == 1` 칸의 col 차례, 블록 공간은 `rowspan_block_range`
//!   블록 칸의 (행, col) 차례), ③ 나뉘지 않은 칸은 내용 전부. 그리기가 그 자리에서 높이로 다시 재는 칸(행 단위·칸 단위 표의 걸침
//!   칸 — `rowbreak_straddle_cut_units`, 나뉜 행이라도 시작 쪽이 컷에 자리가 없거나 끝 컷이 없는 병합 칸)은 정해진 값이 없어
//!   `cut_resolved == false`(범위는 0..끝)로 남긴다. `used_height_hu`(조각 사용 높이)는 칸 생산 — K10b(2026-11-28)부터 줄 범위를 정한
//!   칸은 여기서 칸 `cell_piece_used_height_hu` 로 채우고, 못 정한 칸만 비운다.
//!
//!   것, 표 항목을 하나도 못 냈으면 '첫 행도 못 둠'(대기열·다음 쪽). '놓임' 갈래는 아직 가르지 않는다.
//! - 제목 행 반복(이어지는 조각 머리에 다시 그리는 제목 행)은 이 조각의 행 기록에 넣지 않는다.

use crate::renderer::pagination::{PageItem, StraddleCellCarry};
use crate::renderer::typeset::TypesetState;

/// 행 기록 — 이 조각에 든 행 하나.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct RowRecord {
    pub row: u16,
    /// 이 조각에서 그 행의 위끝(쪽 절대 HU — 조각 상자 위끝 + 앞 행 높이 + 칸 간격).
    pub top_hu: i32,
    /// 이 조각에서 그 행의 높이(HU). 지금 값 = 조각 항목이 그리기에 넘기는 행 높이(머리 주석).
    pub height_hu: i32,
    /// [`ROW_CONTINUES`] = 그 행이 다음 조각으로 이어짐.
    pub flags: u8,
}
crate::storage::clone_copy!(RowRecord);

/// 칸 조각 — 이 조각에 걸친 칸 하나.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct CellPieceRecord {
    /// 행 공간 표(`row_cursor_is_nested` 면 펼친 안쪽 표)의 `cells` 차례.
    pub cell: u32,
    /// 칸이 시작하는 행.
    pub row: u16,
    /// 그 행에서 시작하는 칸들의 원본 차례 안 몇째인가.
    pub cell_index_in_row: u16,
    /// colAddr.
    pub slot: u16,
    /// 조각 번호(= 이 기록의 `index`).
    pub piece: u32,
    /// `CELL_*` 깃발.
    pub flags: u8,
    /// 이 조각이 담은 칸 내용의 첫 유닛(앞 조각까지 쓴 유닛 수).
    pub cut_start: usize,
    /// 이 조각이 담은 칸 내용의 끝 유닛(제외). `None` = 내용 끝까지.
    pub cut_end: Option<usize>,
    /// 줄 범위를 쪽 나눔이 정한 값에서 읽었는가 — 그리기가 높이로 다시 재는 칸은 `false`(범위는 0..끝, 머리 주석).
    pub cut_resolved: bool,
    /// 칸 조각 사용 높이 — 칸 생산. 아직 비어 있다(K10b).
    pub used_height_hu: Option<i32>,
}
crate::storage::clone_copy!(CellPieceRecord);

/// [hwpx-cowork] 2026-11-26 R7A · 2026-11-28 K10a-2: 표 조각 하나(표 배치 기록 — 조각마다 하나, 쪽 배치 목록에 걸림).
/// 좌표는 쪽 절대 HU, 표 본체(테두리 틀 — 위 캡션·바깥 여백 제외) 기준. `index` 는 그 표의 몇째 조각인가(0부터).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct TableFragmentRecord {
    pub index: u32,
    pub start_row: u32,
    pub end_row: u32,
    pub top_hu: i32,
    pub height_hu: i32,
    ///
    pub ret: i8,
    /// 행·칸 기록의 행 공간이 펼친 안쪽 표인가(`PageItem::PartialTable::row_cursor_is_nested`).
    pub row_cursor_is_nested: bool,
    /// 행 기록 — 이 조각에 든 행.
    pub rows: Vec<RowRecord>,
    /// 칸 조각 — 이 조각에 걸친 칸.
    pub cells: Vec<CellPieceRecord>,
}
crate::storage::clone_fields!(TableFragmentRecord, {index, start_row, end_row, top_hu, height_hu, ret, row_cursor_is_nested, rows, cells});

impl TableFragmentRecord {
    // [hwpx-cowork] 열 편집 뒤 온전한 행의 높이·쪽 경계가 같은 경우에도 칸 조각은 새 칸 목록이 소유한다.
    // 최초 조각과 같은 생산자에서 줄 컷·사용 높이·칸 주소를 구한다.
    pub(crate) fn refresh_cells(
        &mut self, item: &PageItem, table: &crate::model::table::Table,
        layout: &crate::renderer::layout::LayoutEngine, styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) {
        let rows = self.start_row as usize..self.end_row as usize;
        let cuts = ItemCuts::of(item, rows.clone());
        self.cells = cell_pieces(layout, styles, table, &cuts, rows.start, rows.end, self.index);
    }
}

/// 행이 다음 조각으로 이어짐.
pub const ROW_CONTINUES: u8 = 0x2;
/// 칸 내용이 앞 조각에서 이어져 옴.
pub const CELL_CONTINUED_FROM: u8 = 0x1;
/// 칸 내용이 다음 조각으로 이어짐.
pub const CELL_CONTINUES: u8 = 0x2;
/// 이 조각에 칸 내용이 없음.
pub const CELL_EMPTY_HERE: u8 = 0x4;
/// 칸 내용이 이 조각에서 끝남.
pub const CELL_CONTENT_ENDS: u8 = 0x8;

/// 조각 항목에서 읽은 행 범위·컷·행 높이(한 자리에서만 푼다).
#[derive(Clone, Copy)]
struct ItemCuts<'a> {
    start_row: usize,
    end_row: usize,
    start_cut: &'a [usize],
    end_cut: &'a [usize],
    start_cut_is_block: bool,
    end_cut_is_block: bool,
    start_override: Option<f64>,
    end_override: Option<f64>,
    fragment_rows: Option<&'a [f64]>,
    straddle_bands: &'a [StraddleCellCarry],
    nested: bool,
}

impl<'a> ItemCuts<'a> {
    /// 통째 표(`PageItem::Table`)는 `rows` 범위·컷 없음.
    fn of(item: &'a PageItem, rows: std::ops::Range<usize>) -> Self {
        match item {
            PageItem::PartialTable {
                start_row,
                end_row,
                start_cut,
                end_cut,
                is_block_split,
                start_cut_is_block,
                row_cursor_is_nested,
                end_row_height_override,
                start_row_height_override,
                straddle_page_bands,
                fragment_row_heights,
                ..
            } => Self {
                start_row: *start_row,
                end_row: *end_row,
                start_cut,
                end_cut,
                start_cut_is_block: *start_cut_is_block,
                end_cut_is_block: *is_block_split,
                start_override: *start_row_height_override,
                end_override: *end_row_height_override,
                fragment_rows: fragment_row_heights.as_deref(),
                straddle_bands: straddle_page_bands,
                nested: *row_cursor_is_nested,
            },
            _ => Self {
                start_row: rows.start,
                end_row: rows.end,
                start_cut: &[],
                end_cut: &[],
                start_cut_is_block: false,
                end_cut_is_block: false,
                start_override: None,
                end_override: None,
                fragment_rows: None,
                straddle_bands: &[],
                nested: false,
            },
        }
    }
}

///
fn item_ret(cuts: &ItemCuts<'_>, row_count: usize) -> i8 {
    if !cuts.end_cut.is_empty() || cuts.end_row < row_count {
        -2
    } else {
        0
    }
}

/// [hwpx-cowork] 2026-11-28 표 조각 K10a-2: 쪽 나눔이 낸 조각 하나의 기록 — 조각 항목(`item`, 단에 넣기 직전의 것)에서 행 기록·칸 조각을
/// 옮겨 적는다(머리 주석). `outer` 는 항목이 가리키는 표, `row_geometry` 는 측정이 펼친 행 공간 표(`row_cursor_is_nested` 일 때의 행 공간),
/// `measured_rows` 는 그 행 공간의 측정 행 높이(px), `layout_engine` 은 칸 행 색인(`cells_starting_on_row`). `index` 는 상태가 매길 조각 번호(칸 조각 `piece` 에도 같은 값).
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn fragment_record(
    item: &PageItem,
    outer: &crate::model::table::Table,
    row_geometry: &crate::model::table::Table,
    measured_rows: &[f64],
    layout_engine: &crate::renderer::layout::LayoutEngine,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    rows: std::ops::Range<usize>,
    index: u32,
    top_hu: i32,
    height_hu: i32,
    dpi: f64,
) -> TableFragmentRecord {
    let cuts = ItemCuts::of(item, rows.clone());
    let table = if cuts.nested { row_geometry } else { outer };
    let row_count = usize::from(table.row_count);
    let end_row = cuts.end_row.min(row_count);
    let start_row = cuts.start_row.min(end_row);

    // 행 기록 — 위끝은 조각 상자 위끝 + 칸 간격부터.
    let measured_rows = Some(measured_rows).filter(|rows| rows.len() == row_count);
    let row_heights = cuts
        .fragment_rows
        .filter(|rows| rows.len() == row_count)
        .or(measured_rows);
    let spacing_hu = i32::from(table.cell_spacing).max(0);
    let mut row_top = top_hu + spacing_hu;
    let mut row_records = Vec::with_capacity(end_row - start_row);
    for row in start_row..end_row {
        let is_last = row + 1 == end_row;
        let height_px = match (row == start_row, is_last) {
            (true, _) if cuts.start_override.is_some() => cuts.start_override,
            (_, true) if cuts.end_override.is_some() => cuts.end_override,
            // [hwpx-cowork] 2026-12-22: 앞 조각에서 이어받은 시작 행에 높이 지정이 없으면 그 행의 이 조각 몫은 남은 내용이다 — 행 전체 높이를 적으면
            // 뒤 행의 위끝이 내려가 끝 행의 몫(조각 아래끝 − 행 위끝)이 0 에 가까워지고, 다음 조각이 그 행을 거의 처음부터 다시 잡았다.
            // 한/글 2022 issue8715 문단 6: 둘째 조각 행 7 의 몫 8813(종전 기록 315), 셋째 조각의 남은 몫 19284 − 8813.
            (true, false) if !cuts.start_cut.is_empty() && !cuts.start_cut_is_block && cuts.fragment_rows.is_none() => {
                Some(layout_engine.row_cut_content_height(table, row, cuts.start_cut, &[], styles))
            }
            _ => row_heights.and_then(|rows| rows.get(row).copied()),
        };
        let row_height = height_px.map_or(0, |px| crate::renderer::px_to_hwpunit(px, dpi));
        // [hwpx-cowork] 2026-11-30 K9e B-split: 다음 조각으로 이어지는 끝 행(이어짐)은 이 조각에 실린 몫 = 조각 아래끝 − 그 행 위끝이다
        // (U — 행 기록 높이는 조각 안 몫). 끝 행 높이 지정이 없는 블록 컷에서는 측정 행 전체 높이가 적혀
        // 다음 조각의 '행 높이 − 앞 몫' 셈(`fragment/emit.rs`)이 틀렸다(mwmovzmt 구역 3 표 254 행 16: 20860 이 적힘, 한/글 조각 몫 5053).
        // [hwpx-cowork] 2026-12-20 E-float: 앞 조각에서 이어받은 행(시작 행 높이 지정)이 이 조각에서도 끝나지 않고 다음 조각으로 또 이어지면
        // 그 행의 기록도 이 조각에 실린 몫(조각 아래끝 − 행 위끝)이다 — 시작 행 높이 지정(앞 조각이 넘긴 남은 몫 전체)을 적으면 다음 조각의
        // '행 높이 − 앞 몫' 셈(`fragment/emit.rs` split_row_consumed)이 남는 몫을 0 으로 잃었다. 한/글 2022 실측(E3 시험지 e3split2, 세 쪽에
        // 걸친 1×1 칸 선언 158400): 끝 조각 = 선언 − 첫 조각 상자 − 가운데 조각 상자(예: 상자 0·줄 간격 160% → 다음 문단 vpos 29904 =
        // 282 + 158400 − 63399 − 65381), 엔진 종전 = 남은 내용만(12225).
        let carried_row_continues = row == start_row && cuts.start_override.is_some();
        let row_height = if is_last
            && !cuts.end_cut.is_empty()
            && (cuts.end_override.is_none() || carried_row_continues)
        {
            (top_hu + height_hu - row_top).max(0)
        } else {
            row_height
        };
        row_records.push(RowRecord {
            row: row as u16,
            top_hu: row_top,
            height_hu: row_height,
            flags: if is_last && !cuts.end_cut.is_empty() {
                ROW_CONTINUES
            } else {
                0
            },
        });
        row_top += row_height + spacing_hu;
    }

    TableFragmentRecord {
        index,
        start_row: rows.start as u32,
        end_row: rows.end as u32,
        top_hu,
        height_hu,
        ret: item_ret(&cuts, row_count),
        row_cursor_is_nested: cuts.nested,
        rows: row_records,
        cells: cell_pieces(layout_engine, styles, table, &cuts, start_row, end_row, index),
    }
}

/// `row` 를 품는 rowspan 블록 `[시작, 끝)`. 그리기 `layout/table_partial.rs rowspan_block_range`·쪽 나눔
/// `mt.row_block_for` 와 같은 정의(겹치는 병합 칸으로 전이적으로 넓힘).
fn rowspan_block_range(table: &crate::model::table::Table, row: usize) -> (usize, usize) {
    let (mut start, mut end) = (row, row + 1);
    loop {
        let mut changed = false;
        for cell in table.cells.iter().filter(|cell| cell.row_span > 1) {
            let cell_start = usize::from(cell.row);
            let cell_end = cell_start + usize::from(cell.row_span);
            if cell_start < end && cell_end > start {
                if cell_start < start {
                    start = cell_start;
                    changed = true;
                }
                if cell_end > end {
                    end = cell_end;
                    changed = true;
                }
            }
        }
        if !changed {
            return (start, end);
        }
    }
}

/// `cells_starting_on_row`·`spanning_cells` 가 준 칸의 `table.cells` 차례(그 둘은 이 배열의 칸을 빌려 주므로 배열 안 자리로 센다).
fn cell_index(table: &crate::model::table::Table, cell: &crate::model::table::Cell) -> usize {
    let size = std::mem::size_of::<crate::model::table::Cell>().max(1);
    (cell as *const crate::model::table::Cell as usize).wrapping_sub(table.cells.as_ptr() as usize)
        / size
}

/// 컷 배열의 칸 차례(`table.cells` 차례의 목록). 행 공간 = 그 행 `row_span == 1` 칸의 col 차례(그리기 `single_row_cut_index` =
/// 쪽 나눔 `row_cut_cell_order`), 블록 공간 = 블록에 걸친 칸의 (행, col) 차례(그리기 `block_cut_index` = 쪽 나눔 `advance_row_block_cut`).
struct CutSlots {
    order: Vec<usize>,
}

impl CutSlots {
    fn row(
        layout_engine: &crate::renderer::layout::LayoutEngine,
        table: &crate::model::table::Table,
        row: usize,
    ) -> Self {
        let mut cells: Vec<&crate::model::table::Cell> = layout_engine
            .cells_starting_on_row(table, row)
            .filter(|cell| cell.row_span == 1)
            .collect();
        cells.sort_by_key(|cell| cell.col);
        Self {
            order: cells
                .into_iter()
                .map(|cell| cell_index(table, cell))
                .collect(),
        }
    }

    fn block(table: &crate::model::table::Table, (start, end): (usize, usize)) -> Self {
        let mut cells: Vec<(u16, u16, usize)> = table
            .cells
            .iter()
            .enumerate()
            .filter(|(_, cell)| {
                let cell_start = usize::from(cell.row);
                cell_start < end && cell_start + usize::from(cell.row_span.max(1)) > start
            })
            .map(|(index, cell)| (cell.row, cell.col, index))
            .collect();
        cells.sort_by_key(|&(row, col, _)| (row, col));
        Self {
            order: cells.into_iter().map(|(_, _, index)| index).collect(),
        }
    }

    fn slot(&self, cell: usize) -> Option<usize> {
        self.order.iter().position(|&index| index == cell)
    }
}

/// 한 조각의 컷 차례 — 시작 행·끝 행(`end_row − 1`)의 행 공간 차례, 시작·끝 블록의 블록 공간 차례.
struct SliceSlots {
    start_row: CutSlots,
    end_row: CutSlots,
    start_block: Option<CutSlots>,
    end_block: Option<CutSlots>,
}

/// 나뉜 행 칸의 유닛 창 `[su, eu)`(`usize::MAX` = 끝까지). `start_row`·`end_cut_row` = 시작 컷·끝 컷이 담긴 행.
/// [hwpx-cowork] 2026-11-30 표 조각 K10a-3: 칸 창 셈은 이 함수 하나다 — 그리기 `layout/table_partial.rs` 에 있던 같은 셈의 사본
/// (`cell_cut_window`·`single_row_cut_index`, 블록 병합 칸 창)은 지웠고, 기록이 없는 자리는 [`cut_window`] 로 이것을 부른다.
#[allow(clippy::too_many_arguments)]
fn cell_cut_window(
    cell: &crate::model::table::Cell,
    cell_index: usize,
    cuts: &ItemCuts<'_>,
    slots: &SliceSlots,
    apply_start: bool,
    apply_end: bool,
    start_row: usize,
    end_cut_row: usize,
) -> (usize, usize) {
    let row_local = |cut_row: usize, row_slots: &CutSlots| {
        (cell.row_span == 1 && usize::from(cell.row) == cut_row)
            .then(|| row_slots.slot(cell_index))
            .flatten()
    };
    let su = if cuts.start_cut_is_block {
        match (apply_start, slots.start_block.as_ref()) {
            (true, Some(block)) => block
                .slot(cell_index)
                .filter(|slot| *slot < cuts.start_cut.len())
                .or_else(|| row_local(start_row, &slots.start_row))
                .and_then(|slot| cuts.start_cut.get(slot).copied())
                .unwrap_or(0),
            _ => 0,
        }
    } else if apply_start && cell.row_span == 1 {
        slots
            .start_row
            .slot(cell_index)
            .and_then(|slot| cuts.start_cut.get(slot).copied())
            .unwrap_or(0)
    } else {
        0
    };
    let eu = if cuts.end_cut_is_block {
        match (apply_end, slots.end_block.as_ref()) {
            (true, Some(block)) => block
                .slot(cell_index)
                .filter(|slot| *slot < cuts.end_cut.len())
                .or_else(|| row_local(end_cut_row, &slots.end_row))
                .and_then(|slot| cuts.end_cut.get(slot).copied())
                .unwrap_or(usize::MAX),
            _ => usize::MAX,
        }
    } else if apply_end && cell.row_span == 1 {
        slots
            .end_row
            .slot(cell_index)
            .and_then(|slot| cuts.end_cut.get(slot).copied())
            .unwrap_or(usize::MAX)
    } else {
        usize::MAX
    };
    (su, eu)
}

/// `cell` 의 `table.cells` 차례 — 그 배열의 칸을 빌린 참조면 자리로, 아니면(다른 사본의 칸) 같은 (행, 열) 칸으로 찾는다.
fn cell_index_of(table: &crate::model::table::Table, cell: &crate::model::table::Cell) -> usize {
    let index = cell_index(table, cell);
    if table
        .cells
        .get(index)
        .is_some_and(|own| std::ptr::eq(own, cell))
    {
        return index;
    }
    table
        .cells
        .iter()
        .position(|own| own.row == cell.row && own.col == cell.col)
        .unwrap_or(usize::MAX)
}

/// [hwpx-cowork] 2026-11-30 표 조각 K10a-3( K10a 행: 칸 하나의 유닛 창
/// `[su, eu)` — 기록을 만드는 셈([`cell_cut_window`]) 그대로를, 쪽 나눔이 기록을 남기지 않는 자리가 부른다(사본을 두지 않는다).
/// 그런 자리는 셋이다:
/// - 칸 안 표의 재귀 조각(`layout/table_partial.rs` 가 부모 칸 창에서 투영한 `NestedTableCut` — 그 투영 자체가 아직 그리기에서 정해진다,
///   쪽 나눔은 바깥 표 조각만 낸다),
/// - 기록이 줄 범위를 정하지 못한 칸(`cut_resolved == false` — 그리기가 칸 상자 높이로 다시 재는 병합 칸의 나머지 끝)과 기록 없는
///   덧그림 조각(본문 앞·뒤 표의 `overlay_cuts`),
/// - 편집 질의(`partial_table_page_contains_cell_position`·`partial_table_cell_probe_plan` — 쪽 항목만 받는다)와 그리기의 행 높이·
///   블록 병합 칸 높이 셈(같은 조각의 컷을 행·블록마다 다시 읽음).
/// `start_block`·`end_block` 은 블록 공간일 때의 rowspan 블록, `units_len` 이 있으면 그 범위로 자른다.
#[allow(clippy::too_many_arguments)]
pub(crate) fn cut_window(
    layout_engine: &crate::renderer::layout::LayoutEngine,
    table: &crate::model::table::Table,
    cell: &crate::model::table::Cell,
    start_cut_is_block: bool,
    end_cut_is_block: bool,
    apply_start: bool,
    start_block: Option<(usize, usize)>,
    apply_end: bool,
    end_block: Option<(usize, usize)>,
    start_cut: &[usize],
    end_cut: &[usize],
    units_len: Option<usize>,
    start_cut_row: usize,
    end_cut_row: usize,
) -> (usize, usize) {
    let cuts = ItemCuts {
        start_row: start_cut_row,
        end_row: end_cut_row + 1,
        start_cut,
        end_cut,
        start_cut_is_block,
        end_cut_is_block,
        start_override: None,
        end_override: None,
        fragment_rows: None,
        straddle_bands: &[],
        nested: false,
    };
    let slots = SliceSlots {
        start_row: CutSlots::row(layout_engine, table, start_cut_row),
        end_row: CutSlots::row(layout_engine, table, end_cut_row),
        start_block: start_block.map(|block| CutSlots::block(table, block)),
        end_block: end_block.map(|block| CutSlots::block(table, block)),
    };
    let (su, eu) = cell_cut_window(
        cell,
        cell_index_of(table, cell),
        &cuts,
        &slots,
        apply_start,
        apply_end,
        start_cut_row,
        end_cut_row,
    );
    match units_len {
        Some(len) => {
            let su = su.min(len);
            (su, eu.clamp(su, len))
        }
        None => (su, eu),
    }
}

/// 칸 조각 — 이 조각의 행에 걸친 칸마다(머리 주석의 ①②③ 순서). 칸은 행 색인으로 그 조각의 행 몫과 앞 행에서 걸쳐 온 병합 칸만 본다
/// (표 전체를 조각마다 훑지 않는다).
fn cell_pieces(
    layout_engine: &crate::renderer::layout::LayoutEngine,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    table: &crate::model::table::Table,
    cuts: &ItemCuts<'_>,
    start_row: usize,
    end_row: usize,
    piece: u32,
) -> Vec<CellPieceRecord> {
    // 행 색인 — 쪽 나눔 단계(`continuation/step.rs`)가 이미 열어 둔 것을 함께 쓰고, 없으면 이 조각 동안만 만든다.
    let _rows = layout_engine.table_rows_scope(table);
    // [hwpx-cowork] 2026-11-30 표 조각 K10a-3: 행 공간 시작 컷은 이 조각이 실제로 소비하는 물리 시작으로 적는다 — 앞 쪽 저장 프레임
    // 꼬리의 빈 spacer 뒤(`skip_leading_free_spacers_in_row_cut`: 컷 선택·예약·그리기가 같은 물리 시작점을 소비한다, cut.rs 의 그 함수
    // 머리 주석 — 1382000 24쪽 실측). 항목의 `start_cut` 은 내용 소유를 나타내는 연속 소스 컷이라 그대로 두고, 칸 조각 기록만 물리
    // 창을 싣는다(그리기가 기록을 읽을 때 예전 그리기 셈 — 같은 물리 시작 — 과 같은 창. K10b 는 소스 컷을 실었다). 블록 공간 컷은 바꾸지 않는다.
    let physical_start = if !cuts.start_cut_is_block && !cuts.start_cut.is_empty() {
        layout_engine.skip_leading_free_spacers_in_row_cut(table, start_row, cuts.start_cut, styles)
    } else {
        Vec::new()
    };
    let physical_cuts = ItemCuts {
        start_cut: if physical_start.is_empty() {
            cuts.start_cut
        } else {
            physical_start.as_slice()
        },
        ..*cuts
    };
    let cuts = &physical_cuts;
    let start_block = (cuts.start_cut_is_block && !cuts.start_cut.is_empty())
        .then(|| rowspan_block_range(table, start_row));
    let end_block = (cuts.end_cut_is_block && !cuts.end_cut.is_empty())
        .then(|| rowspan_block_range(table, end_row.saturating_sub(1)));
    let slots = SliceSlots {
        start_row: CutSlots::row(layout_engine, table, start_row),
        end_row: CutSlots::row(layout_engine, table, end_row.saturating_sub(1)),
        start_block: start_block.map(|block| CutSlots::block(table, block)),
        end_block: end_block.map(|block| CutSlots::block(table, block)),
    };
    let height_split = matches!(
        table.layout_page_break(),
        crate::model::table::TablePageBreak::RowBreak
            | crate::model::table::TablePageBreak::CellBreak
    );
    let start_row_has_single_span_cell = layout_engine
        .cells_starting_on_row(table, start_row)
        .any(|cell| cell.row_span == 1);
    // 앞 행에서 걸쳐 온 병합 칸(원본 차례) + 이 조각 행에서 시작하는 칸(행 차례, 행 안은 원본 차례).
    let straddling = layout_engine
        .spanning_cells(table)
        .filter(|cell| {
            let cell_row = usize::from(cell.row);
            cell_row < start_row && cell_row + usize::from(cell.row_span.max(1)) > start_row
        })
        .map(|cell| (None, cell));
    let starting = (start_row..end_row).flat_map(|row| {
        layout_engine
            .cells_starting_on_row(table, row)
            .enumerate()
            .map(|(in_row, cell)| (Some(in_row), cell))
    });
    let mut out = Vec::new();
    for (in_row, cell) in straddling.chain(starting) {
        let cell_index = cell_index(table, cell);
        let cell_row = usize::from(cell.row);
        let cell_index_in_row = in_row.unwrap_or_else(|| {
            layout_engine
                .cells_starting_on_row(table, cell_row)
                .position(|other| std::ptr::eq(other, cell))
                .unwrap_or(0)
        }) as u16;
        let cell_end = cell_row + usize::from(cell.row_span.max(1));
        if cell_row >= end_row || cell_end <= start_row {
            continue;
        }
        let overlaps = |block: Option<(usize, usize)>| {
            block.is_some_and(|(start, end)| cell_row < end && cell_end > start)
        };
        // 그리기와 같은 나뉜 행 판정(`start_cut_covers_cell`·끝 행 판정).
        let split_start = if cuts.start_cut_is_block {
            overlaps(start_block)
        } else {
            !cuts.start_cut.is_empty() && cell_row == start_row && cell.row_span == 1
        };
        let split_end = if cuts.end_cut_is_block {
            overlaps(end_block)
        } else {
            !cuts.end_cut.is_empty() && cell.row_span == 1 && cell_row + 1 == end_row
        };
        let straddles_start = cell_row < start_row;
        let crosses_end = cell_end > end_row || (cell_end == end_row && !cuts.end_cut.is_empty());
        let carry = cuts
            .straddle_bands
            .iter()
            .find(|carry| carry.cell_index == cell_index);
        // 그리기가 걸침 칸 컷을 높이로 다시 재는 조건(`straddle_start_uncovered`·`straddle_end_uncovered` — 끝 행 높이 덮어쓰기로
        // 닫히는 병합 칸은 넓게 잡는다).
        let start_uncovered = (straddles_start
            && (!cuts.start_cut_is_block || cuts.start_cut.is_empty()))
            || (cell.row_span > 1
                && cell_row == start_row
                && (carry
                    .and_then(|carry| carry.next_unit)
                    .is_some_and(|unit| unit > 0)
                    || (!cuts.start_cut_is_block && !cuts.start_cut.is_empty())
                    || (cuts.start_override.is_some()
                        && cuts.start_cut.is_empty()
                        && !start_row_has_single_span_cell)));
        let end_uncovered = (crosses_end || (cell_end == end_row && cuts.end_override.is_some()))
            && (!cuts.end_cut_is_block || cuts.end_cut.is_empty());

        let (su, eu, resolved, from_end_cut) = if let Some((su, eu)) =
            carry.and_then(|carry| carry.fragment_cut)
        {
            // ① 쪽 나눔이 이 조각에 정한 걸침 칸 창.
            (su, eu, true, false)
        } else if split_start || split_end {
            // ② 나뉜 행 — 컷 배열에서 읽음. 병합 칸의 빈 시작·끝은 그리기가 높이로 다시 잰다.
            let (su, eu) = cell_cut_window(
                cell,
                cell_index,
                cuts,
                &slots,
                split_start,
                split_end,
                start_row,
                end_row.saturating_sub(1),
            );
            let measured = cell.row_span > 1
                && ((start_uncovered && !cuts.start_cut_is_block)
                    || (eu == usize::MAX && cell_end > end_row));
            (su, eu, !measured, true)
        } else {
            // ③ 나뉘지 않은 칸 — 내용 전부. 행·칸 단위 표의 걸침 칸은 그리기가 높이로 다시 잰다.
            let measured = cell.row_span > 1 && height_split && (start_uncovered || end_uncovered);
            (0, usize::MAX, !measured, false)
        };
        // [hwpx-cowork] 2026-11-28 칸 K10b: 그리기가 이 칸에 쓰는 컷 — ①② 는 정한 창, ③ 은 컷 없음(내용 전부)
        // (`layout/table_partial.rs` 의 `cut_units` 와 같은 갈래).
        let drawing_cut = (from_end_cut || carry.and_then(|carry| carry.fragment_cut).is_some()).then_some((su, eu));
        let (cut_start, cut_end) = if resolved {
            (su, (eu != usize::MAX).then_some(eu))
        } else {
            (0, None)
        };
        // 다음 조각으로 이어지는 칸: 조각 끝을 넘는 칸, 또는 끝 컷이 이 칸 내용을 끊은 칸.
        let continues = crosses_end || (from_end_cut && cut_end.is_some());
        let mut flags = 0u8;
        if straddles_start || cut_start > 0 {
            flags |= CELL_CONTINUED_FROM;
        }
        if continues {
            flags |= CELL_CONTINUES;
        } else {
            flags |= CELL_CONTENT_ENDS;
        }
        if cut_end.is_some_and(|end| end <= cut_start) {
            flags |= CELL_EMPTY_HERE;
        }
        out.push(CellPieceRecord {
            cell: cell_index as u32,
            row: cell.row,
            cell_index_in_row,
            slot: cell.col,
            piece,
            flags,
            cut_start,
            cut_end,
            cut_resolved: resolved,
            // [hwpx-cowork] 2026-11-28 칸 K10b: 사용 높이는 여기서 한 번 세어 기록한다 — 칸 생산자
            // `cell_piece_shift::cell_piece_used_height_hu`(그리기는 읽기만). 줄 범위를 못 정한 칸은 비움(그리기가 정한 컷으로 셈 —
            // 경계 연결부, 제거 조건 = 그 칸의 창도 기록 K10a-3).
            used_height_hu: resolved
                .then(|| layout_engine.cell_piece_used_height_hu(cell, table, styles, drawing_cut)),
        });
    }
    out
}

/// `table_piece` 가 블록 표 경로를 부르기 전의 쪽 내용 자리 — 반환 `ret` 은 그 뒤에 생긴 이 표의 항목에서 읽는다.
#[derive(Debug, Clone, Copy)]
pub(in crate::renderer::typeset) struct EmitMark {
    /// 부르기 전 마지막 쪽 차례(쪽이 없으면 `None`)와 그 쪽의 닫힌 단 수.
    last_page: Option<(usize, usize)>,
    /// 부르기 전 지금 단에 이미 있던 이 표의 항목 수(단을 닫을 때 앞에 끼는 항목이 있어 전체 항목 수로 건너뛰지 않는다).
    own_items: usize,
}

impl EmitMark {
    pub(in crate::renderer::typeset) fn take(st: &TypesetState, key: (usize, usize)) -> Self {
        Self {
            last_page: st
                .pages
                .len()
                .checked_sub(1)
                .map(|index| (index, st.pages[index].column_contents.len())),
            own_items: st
                .current_items
                .iter()
                .filter(|item| is_table_item(item, key))
                .count(),
        }
    }

    ///
    /// 기록의 `ret`, 없으면(조각 기록을 남기지 않는 통째 놓기 길) 같은 셈으로 항목에서 읽는다.
    pub(in crate::renderer::typeset) fn last_ret(
        self,
        st: &TypesetState,
        key: (usize, usize),
        table: &crate::model::table::Table,
    ) -> i8 {
        let Some((item, placed)) = last_emitted_item(st, self, key) else {
            return -3;
        };
        if let Some(record) = placed {
            return record.ret;
        }
        let cuts = ItemCuts::of(item, 0..usize::from(table.row_count));
        if cuts.nested {
            // 펼친 행 공간의 행 수는 기록에만 있다 — 기록 없는 이어지는 조각은 이어짐으로 본다.
            return if cuts.end_cut.is_empty() { 0 } else { -2 };
        }
        item_ret(&cuts, usize::from(table.row_count))
    }
}

/// 이 표(`key`)의 표 항목인가.
fn is_table_item(item: &PageItem, key: (usize, usize)) -> bool {
    match item {
        PageItem::Table {
            para_index,
            control_index,
        }
        | PageItem::PartialTable {
            para_index,
            control_index,
            ..
        } => (*para_index, *control_index) == key,
        _ => false,
    }
}

/// 부르기 뒤 쪽 내용에서 이 표(`key`)의 마지막 표 항목과 그 단의 조각 기록 — 부르기 전 자리(`mark`) 뒤만.
fn last_emitted_item<'a>(
    st: &'a TypesetState,
    mark: EmitMark,
    key: (usize, usize),
) -> Option<(&'a PageItem, Option<&'a TableFragmentRecord>)> {
    let is_this_table = |item: &&PageItem| is_table_item(item, key);
    let mut last = None;
    // 부르기 전 지금 단은 (마지막 쪽, 닫힌 단 수) 자리로 닫힌다 — 쪽이 없었으면 새 첫 쪽의 첫 단.
    let (first_page, first_column) = mark.last_page.unwrap_or((0, 0));
    let mut skip_in_call_column = true;
    for (page_index, page) in st.pages.iter().enumerate().skip(first_page) {
        let column_start = if page_index == first_page {
            first_column
        } else {
            0
        };
        for (column_index, column) in page.column_contents.iter().enumerate().skip(column_start) {
            let skip = if skip_in_call_column
                && page_index == first_page
                && column_index == first_column
            {
                mark.own_items
            } else {
                0
            };
            skip_in_call_column = false;
            let placed = column
                .placement_records
                .get(&key)
                .and_then(|record| record.fragment.as_ref());
            if let Some(item) = column.items.iter().filter(is_this_table).skip(skip).last() {
                last = Some((item, placed));
            }
        }
    }
    // 지금 단: 부르기 동안 단이 닫히지 않았으면 부르기 전 항목은 건너뛴다.
    let skip = if skip_in_call_column {
        mark.own_items
    } else {
        0
    };
    if let Some(item) = st
        .current_items
        .iter()
        .filter(is_this_table)
        .skip(skip)
        .last()
    {
        last = Some((item, st.table_fragments.get(&key)));
    }
    last
}
