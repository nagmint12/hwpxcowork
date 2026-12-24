//! [hwpx-cowork] 직사각 격자의 열 편집에서 한/글 원본으로 되돌릴 때 필요한 칸은 사라질 열뿐이다.
//! 살아남은 칸은 그 문단과 인스턴스 ID를 그대로 가져간다. 표 밖까지 걸치는 테두리 개체는 일반 이력을 쓴다.
use super::{ColumnChange, DocumentCore};
use crate::error::HwpError;
use crate::model::control::Control;
use crate::model::event::DocumentEvent;
use crate::model::table::{Cell, Table};
use std::ops::Range;
use std::sync::Arc;

#[derive(Clone)]
pub(crate) struct ColumnUndo {
    pub(crate) owner: (usize, usize, usize),
    pub(crate) column: u16,
    pub(crate) removed: Option<Arc<[Cell]>>,
    table: Arc<Table>,
    layout: Option<DeletedColumnLayout>,
}

// [hwpx-cowork] 삭제 명령이 직접 연결한 앞·뒤 세대만 복원한다. 그새 다른 편집, 글꼴,
// DPI, 문서 교체가 있었다면 행 동등성은 현재 원문으로 다시 검사한다.
#[derive(Clone, Copy, PartialEq)]
struct ColumnLayoutStamp {
    document: u64,
    section: u64,
    styles: u64,
    environment: u64,
}

#[derive(Clone)]
struct DeletedColumnLayout {
    before: ColumnLayoutStamp,
    after: Option<ColumnLayoutStamp>,
    runs: Arc<[Range<usize>]>,
}

impl DocumentCore {
    fn column_layout_stamp(&self, section: usize) -> Option<ColumnLayoutStamp> {
        Some(ColumnLayoutStamp {
            document: self.render_normalization.document_epoch,
            section: *self.render_normalization.section_revisions.get(section)?,
            styles: self.typeset_resume.layout_generation.get(),
            environment: self.layout_environment_stamp(),
        })
    }

    pub(in crate::document_core) fn confirm_column_deletion(
        &mut self,
        owner: (usize, usize, usize),
        column: u16,
    ) {
        let Some(after) = self.column_layout_stamp(owner.0) else {
            return;
        };
        let Some((_, crate::document_core::UndoSnapshot::Column(undo))) =
            self.snapshot_store.last_mut()
        else {
            return;
        };
        if undo.owner != owner || undo.column != column {
            return;
        }
        if let Some(layout) = &mut undo.layout {
            let mut expected = layout.before;
            expected.section = expected.section.wrapping_add(1);
            if after == expected {
                layout.after = Some(after);
            }
        }
    }

    fn table_for_geometry_undo(&self, owner: (usize, usize, usize)) -> Option<&Table> {
        let (s, p, c) = owner;
        let section = self.document.sections.get(s)?;
        let parent = section.paragraphs.get(p)?;
        let Control::Table(t) = parent.controls.get(c)? else {
            return None;
        };
        if section.raw_stream.is_some()
            || !self.render_normalization.text_reflowed_tables.is_empty()
            || !t.row_major_unmerged()
            || t.common.treat_as_char
            || !t.zones.is_empty()
            || t.caption.is_some()
            || parent.controls.iter().enumerate().any(|(i, obj)| {
                i != c && !matches!(obj, Control::SectionDef(_) | Control::ColumnDef(_))
            })
            || t.cells
                .iter()
                .flat_map(|cell| &cell.paragraphs)
                .any(|para| !para.controls.is_empty() || para.interactive_format_dirty)
        {
            return None;
        }
        Some(t)
    }

    pub(in crate::document_core) fn capture_column_undo(
        &mut self,
        owner: (usize, usize, usize),
        column: u16,
        remove: bool,
    ) -> Option<ColumnUndo> {
        let (s, p, c) = owner;
        self.column_edit_before(s, p, c)?;
        let t = self.table_for_geometry_undo(owner)?;
        if column > t.col_count || (remove && (column == t.col_count || t.col_count < 2)) {
            return None;
        }
        let removed = remove.then(|| {
            t.cells
                .chunks_exact(usize::from(t.col_count))
                .map(|row| row[usize::from(column)].clone())
                .collect::<Vec<_>>()
                .into()
        });
        let layout = if remove && self.row_tail.is_none() {
            self.column_layout_runs(s, p, c, ColumnChange::Resize(&[]))
                .and_then(|runs| {
                    Some(DeletedColumnLayout {
                        before: self.column_layout_stamp(s)?,
                        after: None,
                        runs,
                    })
                })
        } else {
            None
        };
        Some(ColumnUndo {
            owner,
            column,
            removed,
            table: self.table_attrs_copy(s, p, c)?.into(),
            layout,
        })
    }

    pub(in crate::document_core) fn restore_column_undo(
        &mut self,
        saved: ColumnUndo,
    ) -> Result<(), HwpError> {
        let (s, p, c) = saved.owner;
        let seed = self.column_edit_before(s, p, c);
        let stamp = self.column_layout_stamp(s);
        let original_runs = saved
            .layout
            .as_ref()
            .filter(|old| old.after.is_some() && old.after == stamp);
        let t = self.get_table_mut(s, p, c)?;
        let k = saved.column;
        let width = saved.table.col_count;
        // [hwpx-cowork] 명령 적용 전 오류로 롤백하거나 같은 이미 복원된 이력을 다시 읽을 수 있다.
        if t.col_count == width
            && t.row_count == saved.table.row_count
            && t.common.instance_id == saved.table.common.instance_id
            && t.row_major_unmerged()
        {
            return Ok(());
        }
        let inserting = saved.removed.is_some();
        let ok = t.common.instance_id == saved.table.common.instance_id
            && t.row_count == saved.table.row_count
            && t.row_major_unmerged()
            && if inserting {
                t.col_count.checked_add(1) == Some(width) && k < width
            } else {
                width.checked_add(1) == Some(t.col_count) && k <= width
            };
        if !ok {
            return Err(HwpError::RenderError(
                "열 이력과 현재 표 격자가 다릅니다".into(),
            ));
        }
        let cells = if let Some(removed) = &saved.removed {
            let mut result = Vec::with_capacity(usize::from(t.row_count) * usize::from(width));
            let mut source = std::mem::take(&mut t.cells).into_iter();
            for restore in removed.iter() {
                for col in 0..width {
                    let mut cell = if col == k {
                        restore.clone()
                    } else {
                        source.next().expect("validated grid")
                    };
                    cell.col = col;
                    result.push(cell);
                }
            }
            result
        } else {
            let mut result = std::mem::take(&mut t.cells);
            result.retain_mut(|cell| {
                if cell.col == k {
                    return false;
                }
                if cell.col > k {
                    cell.col -= 1;
                }
                true
            });
            result
        };
        *t = (*saved.table).clone();
        t.cells = cells;
        self.document.sections[s].raw_stream = None;
        let (change, event) = if inserting {
            (
                original_runs.map_or(ColumnChange::Insert(usize::from(k)), |layout| {
                    ColumnChange::Restore(&layout.runs)
                }),
                DocumentEvent::TableColumnInserted {
                    section: s,
                    para: p,
                    ctrl: c,
                },
            )
        } else {
            (
                ColumnChange::Delete(usize::from(k)),
                DocumentEvent::TableColumnDeleted {
                    section: s,
                    para: p,
                    ctrl: c,
                },
            )
        };
        self.finish_column_edit(s, p, c, seed, change);
        self.event_log.push(event);
        Ok(())
    }
}

// [hwpx-cowork] 너비 조절은 각 칸 원문 중 다시 생성한 줄과 격자만 바꾼다.
// Paragraph::replace_line_segs가 소유하는 필드 전체를 보존하며 문자·글자모양·문단 ID는 현재 칸에 남긴다.
#[derive(Clone)]
struct Lines {
    segs: Vec<crate::model::paragraph::LineSeg>,
    spaces: Vec<(u32, crate::model::paragraph::SpaceMetric)>,
    corrections: Vec<(u32, i16)>,
    vpos: Option<Vec<i32>>,
    original: Option<Box<crate::model::paragraph::LineSeg>>,
    file: Option<Box<crate::model::paragraph::FileLines>>,
    file_rows: Option<u32>,
    fill: usize,
    shift: u32,
    projection: bool,
    float_band: bool,
    rebased: bool,
    partition: bool,
    dirty: bool,
}
impl Lines {
    fn capture(p: &crate::model::paragraph::Paragraph) -> Self {
        Self {
            segs: p.line_segs.clone(),
            spaces: p.layout_space_metrics.clone(),
            corrections: p.hwp3_saved_space_corrections.clone(),
            vpos: p.source_line_seg_vertical_pos.clone(),
            original: p.layout_original_body_line.clone(),
            file: p.file_lines.clone(),
            file_rows: p.file_rows,
            fill: p.layout_only_fill_lines,
            shift: p.hwpx_axis_shift,
            projection: p.layout_object_projection,
            float_band: p.layout_float_band,
            rebased: p.layout_rebased_body_axis,
            partition: p.layout_source_text_partition,
            dirty: p.stored_text_partition_dirty,
        }
    }
    fn restore(&self, p: &mut crate::model::paragraph::Paragraph) {
        p.line_segs.clone_from(&self.segs);
        p.layout_space_metrics.clone_from(&self.spaces);
        p.hwp3_saved_space_corrections.clone_from(&self.corrections);
        p.source_line_seg_vertical_pos.clone_from(&self.vpos);
        p.layout_original_body_line.clone_from(&self.original);
        p.file_lines.clone_from(&self.file);
        p.file_rows = self.file_rows;
        p.layout_only_fill_lines = self.fill;
        p.hwpx_axis_shift = self.shift;
        p.layout_object_projection = self.projection;
        p.layout_float_band = self.float_band;
        p.layout_rebased_body_axis = self.rebased;
        p.layout_source_text_partition = self.partition;
        p.stored_text_partition_dirty = self.dirty;
    }
}

#[derive(Clone)]
struct SavedWidth {
    row: u16,
    col: u16,
    span: u16,
    width: u32,
    count: usize,
    text_area: Option<[u8; 2]>,
}

#[derive(Clone)]
pub(crate) struct WidthUndo {
    pub(crate) owner: (usize, usize, usize),
    table: Arc<Table>,
    cells: Arc<[SavedWidth]>,
    lines: Arc<[Lines]>,
}

impl DocumentCore {
    pub(in crate::document_core) fn capture_width_undo(
        &mut self,
        owner: (usize, usize, usize),
    ) -> Option<WidthUndo> {
        let (s, p, c) = owner;
        self.column_edit_before(s, p, c)?;
        let table = self.table_for_geometry_undo(owner)?;
        let cells = table
            .cells
            .iter()
            .map(|cell| SavedWidth {
                row: cell.row,
                col: cell.col,
                span: cell.col_span,
                width: cell.width,
                count: cell.paragraphs.len(),
                text_area: cell.raw_list_extra.get(..2).and_then(|v| v.try_into().ok()),
            })
            .collect::<Vec<_>>();
        let lines = table
            .cells
            .iter()
            .flat_map(|cell| cell.paragraphs.iter().map(Lines::capture))
            .collect::<Vec<_>>();
        Some(WidthUndo {
            owner,
            table: self.table_attrs_copy(s, p, c)?.into(),
            cells: cells.into(),
            lines: lines.into(),
        })
    }

    pub(in crate::document_core) fn restore_width_undo(
        &mut self,
        saved: WidthUndo,
    ) -> Result<(), HwpError> {
        let (s, p, c) = saved.owner;
        let seed = self.column_edit_before(s, p, c);
        let t = self.get_table_mut(s, p, c)?;
        if t.common.instance_id != saved.table.common.instance_id
            || t.row_count != saved.table.row_count
            || t.cells.len() != saved.cells.len()
            || t.cells.iter().zip(saved.cells.iter()).any(|(cell, old)| {
                cell.row != old.row
                    || cell.paragraphs.len() != old.count
                    || (cell.raw_list_extra.len() >= 2) != old.text_area.is_some()
            })
        {
            return Err(HwpError::RenderError(
                "너비 이력과 현재 칸 구조가 다릅니다".into(),
            ));
        }
        let mut changed = Vec::new();
        let mut lines = saved.lines.iter();
        for (i, (cell, old)) in t.cells.iter_mut().zip(saved.cells.iter()).enumerate() {
            if cell.width != old.width {
                changed.push((i, old.count));
            }
            cell.col = old.col;
            cell.col_span = old.span;
            cell.width = old.width;
            if let Some(bytes) = old.text_area {
                cell.raw_list_extra[..2].copy_from_slice(&bytes);
            }
            for p in &mut cell.paragraphs {
                lines.next().expect("validated paragraph count").restore(p);
            }
        }
        let cells = std::mem::take(&mut t.cells);
        *t = (*saved.table).clone();
        t.cells = cells;
        self.document.sections[s].raw_stream = None;
        self.finish_column_edit(s, p, c, seed, ColumnChange::Resize(&changed));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::Lines;
    use crate::model::paragraph::{FileLines, LineSeg, Paragraph};

    /// 너비 조절을 되돌리면 여는 단계가 남긴 파일 줄도 처음 그대로다(새 표 조판이 그 줄을 읽는다).
    #[test]
    fn restored_lines_keep_the_rows_of_the_file() {
        let line_segs = vec![LineSeg { line_height: 1_600, ..Default::default() }];
        let file = FileLines { line_segs, axis_shift: 0, stale_at: None };
        let mut p = Paragraph { file_lines: Some(Box::new(file)), file_rows: None, ..Paragraph::new_empty() };
        let (saved, before) = (Lines::capture(&p), p.file_lines.clone());
        p.replace_line_segs(vec![LineSeg::default()]);
        assert_eq!((&p.file_lines, p.file_rows), (&None, Some(0)));
        saved.restore(&mut p);
        assert_eq!((&p.file_lines, p.file_rows), (&before, None));
    }
}
