//! 불변 표를 빌린 계산 범위에서만 살아 있는 행 탐색 결과.
//!
//! 캐시는 Weak만 보유한다. Strong 소유자는 항상 같은 Table의 borrow를
//! 함께 보유하므로 임시 표가 소멸한 뒤 주소가 재사용돼도 결과가 남지 않는다.

use crate::model::table::Table;
use crate::model::HwpUnit;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock, Weak};

#[derive(Default)]
struct RowMembers {
    starting: Vec<usize>,
    single_by_column: Vec<usize>,
}

#[derive(Default)]
struct RowIndex {
    rows: HashMap<usize, RowMembers>,
    // [hwpx-cowork] 행 우선 격자의 열 순서와 원본 순서는 같다. 행마다 두 Vec을 만들지 않는다.
    ordered: Vec<usize>,
    spanning: Vec<usize>,
    // [hwpx-cowork] 쪽을 넘긴 걸침 칸의 높이를 계산할 때만 끝 행별 원본 칸 순서를 만든다.
    spanning_by_end_row: OnceLock<HashMap<usize, Vec<usize>>>,
    raw_heights: OnceLock<Arc<Vec<HwpUnit>>>,
    // [hwpx-cowork] 같은 불변 표의 모든 쪽에서 읽는 원본 행 시작 높이와 저장 컷 여부.
    raw_height_prefix: OnceLock<Vec<i64>>,
    stored_vpos_reset: OnceLock<bool>,
    // [hwpx-cowork] 불변 표의 저장 쪽 프레임 존재 여부. 편집 뒤 새 행 색인에서 다시 판정한다.
    stored_fragment_coordinates: OnceLock<bool>,
    // [hwpx-cowork] 저장된 물리 조각에 쓰는 열 프레임과 모든 칸의 원본 글줄 유효성.
    plain_fragment_source: OnceLock<bool>,
    declared_shrink: OnceLock<Arc<Vec<HwpUnit>>>,
    paragraph_widths: OnceLock<Arc<Vec<i32>>>,
    plain_object_row_frames: OnceLock<Option<Arc<Vec<i32>>>>,
    row_boxes_exceed_object_frame: OnceLock<bool>,
    // [hwpx-cowork] 2026-11-27 첫 조각 저장 행 프레임(표만 읽는 판정). 행마다 묻는 `row_cut_height` 가
    // 표 전체 판정을 행 수만큼 되풀이했다(1,000쪽 단일 표 열기).
    opening_row_frame: OnceLock<Option<Arc<crate::renderer::float_placement::StoredOpeningRowFrame>>>,
    row_boxes_exceed_first_frame: OnceLock<bool>,
}

impl RowIndex {
    fn new(table: &Table) -> Self {
        if table.row_major_unmerged() {
            return Self {
                ordered: (0..table.cells.len()).collect(),
                ..Self::default()
            };
        }
        let mut rows = HashMap::<usize, RowMembers>::new();
        let mut spanning = Vec::new();
        for (index, cell) in table.cells.iter().enumerate() {
            let row = rows.entry(usize::from(cell.row)).or_default();
            row.starting.push(index);
            if cell.row_span == 1 {
                row.single_by_column.push(index);
            } else if cell.row_span > 1 {
                spanning.push(index);
            }
        }
        for row in rows.values_mut() {
            // 원래 row_cut_cell_order와 같은 안정 정렬. 중복 열의 원본 순서도 보존한다.
            row.single_by_column
                .sort_by_key(|&index| table.cells[index].col);
        }
        Self {
            rows,
            spanning,
            ordered: Vec::new(),
            spanning_by_end_row: OnceLock::new(),
            raw_heights: OnceLock::new(),
            raw_height_prefix: OnceLock::new(),
            stored_vpos_reset: OnceLock::new(),
            stored_fragment_coordinates: OnceLock::new(), // [hwpx-cowork]
            plain_fragment_source: OnceLock::new(), // [hwpx-cowork]
            declared_shrink: OnceLock::new(),
            paragraph_widths: OnceLock::new(),
            plain_object_row_frames: OnceLock::new(),
            row_boxes_exceed_object_frame: OnceLock::new(),
            opening_row_frame: OnceLock::new(),
            row_boxes_exceed_first_frame: OnceLock::new(),
        }
    }
}

pub(crate) struct TableRows<'a> {
    table: &'a Table,
    index: Arc<RowIndex>,
}

// Drop glue alone does not keep the Table borrow live: NLL may end it after
// the last field use while the Arc still owns an index. An explicit destructor
// makes drop checking retain that borrow until this strong owner is dropped.
impl Drop for TableRows<'_> {
    fn drop(&mut self) {}
}

impl TableRows<'_> {
    pub(super) fn stored_fragment_coordinates(&self, read_source: impl FnOnce() -> bool) -> bool {
        *self.index.stored_fragment_coordinates.get_or_init(read_source)
    }

    pub(super) fn plain_fragment_source(&self, read_source: impl FnOnce() -> bool) -> bool {
        *self.index.plain_fragment_source.get_or_init(read_source)
    }

    fn ordered_row(&self, row: usize) -> Option<&[usize]> {
        if self.index.ordered.is_empty() {
            return None;
        }
        let cols = usize::from(self.table.col_count);
        Some(if row < usize::from(self.table.row_count) {
            &self.index.ordered[row * cols..(row + 1) * cols]
        } else {
            &[]
        })
    }

    pub(super) fn starting(&self, row: usize) -> &[usize] {
        if let Some(indices) = self.ordered_row(row) {
            return indices;
        }
        self.index
            .rows
            .get(&row)
            .map_or(&[], |members| &members.starting)
    }

    pub(super) fn single_by_column(&self, row: usize) -> &[usize] {
        if let Some(indices) = self.ordered_row(row) {
            return indices;
        }
        self.index
            .rows
            .get(&row)
            .map_or(&[], |members| &members.single_by_column)
    }

    pub(super) fn spanning(&self) -> &[usize] {
        &self.index.spanning
    }

    // [hwpx-cowork] 같은 불변 표를 빌린 모든 조각이 공유한다. 걸침 칸이 많은 표도 행마다 다시 훑지 않는다.
    pub(super) fn spans_ending_on(&self, row: usize) -> &[usize] {
        let by_end = self.index.spanning_by_end_row.get_or_init(|| {
            let mut by_end = HashMap::<usize, Vec<usize>>::new();
            for &idx in self.spanning() {
                let cell = &self.table.cells[idx];
                let end = usize::from(cell.row) + usize::from(cell.row_span) - 1;
                by_end.entry(end).or_default().push(idx);
            }
            by_end
        });
        by_end.get(&row).map_or(&[], Vec::as_slice)
    }

    pub(super) fn raw_heights(&self) -> Arc<Vec<HwpUnit>> {
        Arc::clone(
            self.index
                .raw_heights
                .get_or_init(|| Arc::new(self.table.get_raw_row_heights())),
        )
    }

    pub(super) fn raw_height_before(&self, row: usize) -> i64 {
        let prefix = self.index.raw_height_prefix.get_or_init(|| {
            let rows = self.raw_heights();
            let mut prefix = Vec::with_capacity(rows.len() + 1);
            let mut total = 0i64;
            prefix.push(total);
            for &h in rows.iter() {
                total += i64::from(h);
                prefix.push(total);
            }
            prefix
        });
        prefix[row.min(prefix.len() - 1)]
    }

    pub(super) fn stored_vpos_reset(&self) -> bool {
        *self.index.stored_vpos_reset.get_or_init(|| {
            crate::renderer::typeset::rowbreak_table_has_internal_saved_vpos_reset(self.table)
        })
    }

    /// 표 전체에서 해석한 문단 프레임 소유 폭을 같은 borrow 범위에서 재사용한다.
    pub(super) fn paragraph_widths(&self) -> Arc<Vec<i32>> {
        Arc::clone(
            self.index
                .paragraph_widths
                .get_or_init(|| Arc::new(self.table.paragraph_frame_owner_widths())),
        )
    }

    /// 표 전체 저장 행 상자에서 얻는 개체 행 프레임. 행마다 묻지만 표 단위 사실이다.
    pub(super) fn plain_object_row_frames(&self) -> Option<Arc<Vec<i32>>> {
        self.index
            .plain_object_row_frames
            .get_or_init(|| {
                crate::renderer::float_placement::stored_plain_object_row_frame_heights(self.table)
                    .map(Arc::new)
            })
            .clone()
    }

    /// 저장 행 상자 합이 개체 높이를 넘는지(조각 증거). 셀마다 묻지만 표 단위 사실이다.
    pub(super) fn row_boxes_exceed_object_frame(&self) -> bool {
        *self
            .index
            .row_boxes_exceed_object_frame
            .get_or_init(|| super::LayoutEngine::stored_row_boxes_exceed_object_frame(self.table))
    }

    /// 첫 조각 저장 행 프레임. 재조판 여부는 호출자가 매번 따로 본다 — 여기는 표만 읽는 부분이다.
    pub(super) fn opening_row_frame(
        &self,
    ) -> Option<Arc<crate::renderer::float_placement::StoredOpeningRowFrame>> {
        self.index
            .opening_row_frame
            .get_or_init(|| {
                crate::renderer::float_placement::stored_plain_opening_row_frame(self.table)
                    .map(Arc::new)
            })
            .clone()
    }

    /// 저장 행 상자 합이 첫 개체 상자를 넘는지. 행마다 묻지만 표 단위 사실이다.
    pub(super) fn row_boxes_exceed_first_frame(&self) -> bool {
        *self.index.row_boxes_exceed_first_frame.get_or_init(|| {
            super::LayoutEngine::stored_row_boxes_exceed_first_frame_uncached(self.table)
        })
    }

    pub(super) fn declared_shrink(&self) -> Arc<Vec<HwpUnit>> {
        Arc::clone(
            self.index
                .declared_shrink
                .get_or_init(|| Arc::new(self.table.rowspan_declared_overflow_shrink())),
        )
    }
}

#[derive(Default)]
pub(super) struct TableRowIndexCache {
    entries: RefCell<HashMap<usize, Weak<RowIndex>>>,
}

impl TableRowIndexCache {
    pub(super) fn lookup<'a>(&self, table: &'a Table) -> Option<TableRows<'a>> {
        let key = table as *const Table as usize;
        let index = self.entries.borrow().get(&key)?.upgrade()?;
        Some(TableRows { table, index })
    }

    pub(super) fn scope<'a>(&self, table: &'a Table) -> TableRows<'a> {
        if let Some(rows) = self.lookup(table) {
            return rows;
        }
        let index = Arc::new(RowIndex::new(table));
        self.entries
            .borrow_mut()
            .insert(table as *const Table as usize, Arc::downgrade(&index));
        TableRows { table, index }
    }

    pub(super) fn clear(&self) {
        self.entries.borrow_mut().clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::table::Cell;

    // [hwpx-cowork] 시작 행 순서가 섞인 병합 칸도 같은 끝 행 안에서는 원본 칸 순서를 지킨다.
    #[test]
    fn spans_ending_on_row_follow_source_order_and_refresh_after_edit() {
        let mut table = Table::default();
        table.cells = [(1, 2), (2, 1), (0, 3), (2, 2), (1, 0)]
            .into_iter()
            .map(|(row, row_span)| Cell { row, row_span, ..Default::default() })
            .collect();
        let cache = TableRowIndexCache::default();
        {
            let rows = cache.scope(&table);
            assert!(rows.spans_ending_on(1).is_empty());
            assert_eq!(rows.spans_ending_on(2), &[0, 2]);
            assert_eq!(rows.spans_ending_on(3), &[3]);
        }
        table.cells[0].row_span = 3;
        let rows = cache.scope(&table);
        assert_eq!(rows.spans_ending_on(2), &[2]);
        assert_eq!(rows.spans_ending_on(3), &[0, 3]);
    }
}
