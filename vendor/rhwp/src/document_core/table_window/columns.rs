//! [hwpx-cowork] 전체 열을 고쳐도 한/글이 확정한 온전한 한 쪽의 전이를 재사용할 수 있다.
//! 입구·출구가 모두 행 경계이고 다음 행들의 세로 조판 입력이 같을 때만 행/칸 주소를 옮긴다.
//! 줄이 늘어난 행, 병합·개체·저장 프레임, 서로 다른 쪽 틀은 원래의 행 창에서 다시 조판한다.
use super::{
    fragment, shift_fragment, shift_fragment_record, DocumentCore, MeasuredTable, PageItem,
};
use crate::model::control::Control;
use crate::model::table::Cell;
use crate::renderer::composer::cell_compose_memo::{paragraph_fingerprint, FingerprintScope};
use crate::renderer::height_measurer::MeasuredCell;
use std::ops::Range;
use std::sync::Arc;

pub(crate) enum ColumnChange<'a> {
    Insert(usize),
    Delete(usize),
    Resize(&'a [(usize, usize)]),
    // [hwpx-cowork] 같은 원문·글꼴 세대에서 방금 지운 열을 정확히 되살린 경우.
    Restore(&'a Arc<[Range<usize>]>),
}

#[derive(PartialEq)]
struct CellGeometry<'a> {
    raw: &'a [u8],
    dirty: bool,
    paragraph: (u64, u64),
    old_line: Option<[f64; 5]>,
    size: (u32, u32),
    padding: [i32; 4],
    frame: (u16, u16, u8, crate::model::table::VerticalAlign, bool),
}

fn geometry<'a>(
    cell: &'a Cell,
    old: Option<&MeasuredCell>,
    prior_equivalent: bool,
) -> Option<CellGeometry<'a>> {
    let [p] = cell.paragraphs.as_slice() else {
        return None;
    };
    if p.interactive_format_dirty
        || cell.field_name.is_some()
        || cell.is_header
        || cell.text_direction != 0
    {
        return None;
    }
    let old_line = old.and_then(|m| {
        let [height] = m.line_heights.as_slice() else {
            return None;
        };
        (m.row_span == 1
            && m.para_line_counts == [1]
            && !m.has_nested_table
            && m.nested_split_row_count == 0)
            .then_some([
                *height,
                m.total_content_height,
                m.padding_top,
                m.padding_bottom,
                m.content_width,
            ])
    });
    let scope = if old_line.is_some() || prior_equivalent {
        FingerprintScope::MeasuredSingleLine
    } else {
        FingerprintScope::CellLayout
    };
    let pad = cell.padding;
    Some(CellGeometry {
        raw: &cell.raw_list_extra,
        dirty: cell.dirty_flag,
        paragraph: paragraph_fingerprint(p, scope)?,
        old_line,
        size: (cell.width, cell.height),
        padding: [
            pad.left.into(),
            pad.right.into(),
            pad.top.into(),
            pad.bottom.into(),
        ],
        frame: (
            cell.border_fill_id,
            cell.list_header_width_ref,
            cell.line_wrap,
            cell.vertical_align,
            cell.apply_inner_margin,
        ),
    })
}

impl DocumentCore {
    pub(super) fn column_layout_runs(
        &self,
        s: usize,
        p: usize,
        c: usize,
        change: ColumnChange<'_>,
    ) -> Option<Arc<[Range<usize>]>> {
        // 이미 혼합된 열의 측정에서는 바뀌기 전 열 번호로 문단 높이를 빌리지 않는다.
        if self.cell_range_pending() {
            return None;
        }
        if let ColumnChange::Restore(runs) = change {
            return Some(Arc::clone(runs));
        }
        let prior = self.row_tail.as_ref();
        let prior_runs = prior.and_then(|t| t.runs.as_deref()).unwrap_or_default();
        let Control::Table(table) = &self.document.sections[s].paragraphs[p].controls[c] else {
            return None;
        };
        let old = self.measured_sections[s]
            .tables
            .iter()
            .find(|m| (m.para_index, m.control_index) == (p, c))?;
        let cols = usize::from(table.col_count);
        let rows = usize::from(table.row_count);
        let old_cols = match change {
            ColumnChange::Insert(_) => cols.checked_sub(1)?,
            ColumnChange::Delete(_) => cols + 1,
            _ => cols,
        };
        if old.row_heights.len() != rows
            || (prior.is_none() && old.cells.len() != rows * old_cols)
            || cols == 0
        {
            return None;
        }
        let mut resized = Vec::new();
        if let ColumnChange::Resize(changed) = change {
            resized.resize(table.cells.len(), false);
            for &(i, _) in changed {
                *resized.get_mut(i)? = true;
            }
        }
        let mut runs = Vec::new();
        let mut start = 0;
        let mut previous = Vec::with_capacity(cols);
        let mut current = Vec::with_capacity(cols);
        let mut prior_index = 0;
        for (r, row) in table.cells.chunks_exact(cols).enumerate() {
            while prior_runs.get(prior_index).is_some_and(|run| r >= run.end) {
                prior_index += 1;
            }
            let run = prior_runs.get(prior_index).filter(|run| run.contains(&r));
            current.clear();
            for (col, cell) in row.iter().enumerate() {
                let old_col = match change {
                    ColumnChange::Insert(at) if col == at => None,
                    ColumnChange::Insert(at) => Some(col - usize::from(col > at)),
                    ColumnChange::Delete(at) => Some(col + usize::from(col >= at)),
                    ColumnChange::Resize(_) => (!resized[r * cols + col]).then_some(col),
                    ColumnChange::Restore(_) => unreachable!("restored row runs were returned above"),
                };
                let measured = old_col.filter(|_| prior.is_none()).and_then(|k| {
                    old.cells
                        .get(r * old_cols + k)
                        .filter(|m| m.row == r && m.col == k)
                });
                let Some(key) = geometry(cell, measured, old_col.is_some() && run.is_some()) else {
                    break;
                };
                current.push(key);
            }
            let floor = |r: usize| old.baseline_row_heights.as_ref().and_then(|a| a.get(r));
            if current.len() != cols
                || previous != current
                || (r > 0 && floor(r - 1) != floor(r))
                || run.is_some_and(|run| r == run.start)
                || (prior_index > 0 && prior_runs[prior_index - 1].end == r)
            {
                if previous.len() == cols && r - start > 1 {
                    runs.push(start..r);
                }
                start = r;
            }
            std::mem::swap(&mut previous, &mut current);
        }
        if previous.len() == cols && rows - start > 1 {
            runs.push(start..rows);
        }
        (!runs.is_empty()).then(|| runs.into())
    }

    pub(super) fn repeat_column_pages(&mut self, through_row: Option<usize>, limit: usize) -> bool {
        self.repeated_columns(through_row, limit).is_some()
    }

    fn repeated_columns(&mut self, through_row: Option<usize>, limit: usize) -> Option<()> {
        let job = self.row_tail.as_ref()?;
        let runs = job.runs.as_ref()?;
        if !job.columns_changed || self.dirty_sections[job.section] {
            return None;
        }
        let (s, p, c) = (job.section, job.para, job.control);
        if !self.certified_row_table(s, p, c) {
            return None;
        }
        let (period, stride) = job.transition?;
        let first_row = job.start.row;
        let sample = first_row.checked_sub(stride)?;
        let run = runs.get(runs.partition_point(|r| r.end <= first_row))?;
        // 한 행 앞뒤의 여백·마지막 행 판정도 같은 원문 구간 안에 둔다.
        if sample <= run.start || first_row + 1 >= run.end {
            return None;
        }
        let pages = &self.pagination[s].pages;
        let at = job.page;
        let key = (p, c);
        let mut template = Vec::with_capacity(period);
        for page in pages.get(at.checked_sub(period)?..at)? {
            let (item, end) = fragment(page, p, c)?;
            let PageItem::PartialTable {
                start_row,
                is_continuation: true,
                straddle_row_relief,
                straddle_page_bands,
                fragment_row_heights: None,
                fragment_block_frames,
                is_block_split: false,
                start_cut_is_block: false,
                ..
            } = item
            else {
                return None;
            };
            if *start_row <= run.start
                || end >= run.end
                || !straddle_row_relief.is_empty()
                || !straddle_page_bands.is_empty()
                || !fragment_block_frames.is_empty()
            {
                return None;
            }
            let record = page.column_contents[0]
                .placement_records
                .get(&key)?
                .fragment
                .as_ref()?;
            if record.ret != -2 || record.row_cursor_is_nested {
                return None;
            }
            template.push((page.column_contents[0].clone(), record.index));
        }
        let target = through_row
            .unwrap_or(run.end)
            .min(run.end.saturating_sub(stride + 1));
        let count = (target.saturating_sub(first_row) / stride)
            .min(limit / period)
            .min(pages.len().saturating_sub(at + 1) / period);
        let slots = pages[at..at + count * period]
            .iter()
            .enumerate()
            .take_while(|(i, dst)| {
                let src = &pages[at - period + i % period];
                dst.layout.column_areas == src.layout.column_areas
                    && dst.layout.body_area == src.layout.body_area
                    && dst.layout.pagination_tolerance_px == src.layout.pagination_tolerance_px
                    && fragment(dst, p, c).is_some()
            })
            .count();
        let count = slots / period;
        if count == 0 {
            return None;
        }
        let stop = first_row + count * stride;
        let Control::Table(table) = &self.document.sections[s].paragraphs[p].controls[c] else {
            return None;
        };
        let cols = usize::from(table.col_count);
        let select = |m: &&mut MeasuredTable| (m.para_index, m.control_index) == key;
        let measured = self.measured_sections[s].tables.iter_mut().find(select)?;
        let paint = self.measured_tables[s].iter_mut().find(select)?;
        if !can_repeat_measurement(measured, sample, cols, stop)
            || !can_repeat_measurement(paint, sample, cols, stop)
        {
            return None;
        }
        repeat_measurement(measured, sample, cols, first_row..stop);
        repeat_measurement(paint, sample, cols, first_row..stop);
        let pages = &mut self.pagination[s].pages;
        for (repeat, group) in pages[at..at + count * period]
            .chunks_exact_mut(period)
            .enumerate()
        {
            let delta = ((repeat + 1) * stride) as isize;
            let step = ((repeat + 1) * period) as u32;
            for (dest, (column, index)) in group.iter_mut().zip(&template) {
                let col = &mut dest.column_contents[0];
                col.clone_from(column);
                // 유효한 u16 행·열 범위 안의 실제 조각만 복제한다. 쪽 고유 번호·머리말은 원래 쪽 소유다.
                shift_fragment(&mut col.items[0], delta, delta * cols as isize)
                    .expect("validated table rows");
                let record = col
                    .placement_records
                    .get_mut(&key)
                    .unwrap()
                    .fragment
                    .as_mut()
                    .unwrap();
                shift_fragment_record(record, delta, delta * cols as isize, index + step)
                    .expect("validated fragment rows");
            }
        }
        let job = self.row_tail.as_mut().unwrap();
        job.page += count * period;
        job.start.row = stop;
        let counter = &self.typeset_resume.column_reused_pages;
        counter.set(counter.get() + (count * period) as u64);
        Some(())
    }
}

fn can_repeat_measurement(m: &MeasuredTable, sample: usize, cols: usize, stop: usize) -> bool {
    m.row_heights.len() >= stop
        && m.cumulative_heights.len() == m.row_heights.len() + 1
        && m.cells
            .get(sample * cols..(sample + 1) * cols)
            .is_some_and(|row| {
                row.iter()
                    .enumerate()
                    .all(|(col, m)| m.row == sample && m.col == col)
            })
}

fn repeat_measurement(m: &mut MeasuredTable, sample: usize, cols: usize, rows: Range<usize>) {
    let prototype = m.cells[sample * cols..(sample + 1) * cols].to_vec();
    let begin = m.cells.partition_point(|cell| cell.row < rows.start);
    let end = m.cells.partition_point(|cell| cell.row < rows.end);
    if end - begin == rows.len() * cols {
        for (i, dest) in m.cells[begin..end].iter_mut().enumerate() {
            dest.clone_from(&prototype[i % cols]);
            dest.row = rows.start + i / cols;
        }
    } else {
        m.cells.splice(
            begin..end,
            rows.clone().flat_map(|row| {
                prototype.iter().cloned().map(move |mut cell| {
                    cell.row = row;
                    cell
                })
            }),
        );
    }
    let height = m.row_heights[sample];
    if m.row_heights[rows.clone()].iter().any(|h| *h != height) {
        m.row_heights[rows.clone()].fill(height);
        let previous = *m.cumulative_heights.last().unwrap();
        for row in rows.start..m.row_heights.len() {
            m.cumulative_heights[row + 1] = m.cumulative_heights[row]
                + m.row_heights[row]
                + if row == 0 { 0.0 } else { m.cell_spacing };
        }
        m.total_height += m.cumulative_heights.last().unwrap() - previous;
    }
    if let Some(frames) = &mut m.row_frame_heights {
        let value = frames[sample];
        frames[rows].fill(value);
    }
}
