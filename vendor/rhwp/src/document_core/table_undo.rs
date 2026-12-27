//! [hwpx-cowork] 2026-11-29 표 하나만 바꾸는 명령의 되돌리기·다시 하기 — 문서 전체 사본(2,002쪽 표: 복제 둘 + 파생 상태 다시 만들기 ≈0.97초) 대신 표의 칸 밖 속성이나
//! 바뀐 칸만 보존한다. 표를 품은 문단 하나만 다시 조판한다.
use super::layout_coordinator::LayoutChange;
use super::DocumentCore;
use crate::error::HwpError;
use crate::model::control::Control;
use crate::model::table::{Cell, Table};

/// 표 한 개의 칸 밖 속성(칸 벡터는 비운 사본).
#[derive(Clone)]
pub(crate) struct TableAttrsUndo {
    section: usize,
    para: usize,
    control: usize,
    attrs: Box<Table>,
}

/// 표 한 개의 몇 칸(칸 통째 — 칸 문단·칸 속성). 표 격자(행·열 수, 칸마다 행·열·병합)가 그대로일 때만 쓸 수 있어 격자 지문을 함께 둔다.
#[derive(Clone)]
pub(crate) struct TableCellsUndo {
    section: usize,
    para: usize,
    control: usize,
    grid: u64,
    cells: Vec<(usize, Cell)>,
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
    fn table_attrs_copy(&mut self, section: usize, para: usize, control: usize) -> Option<Box<Table>> {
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

    /// 같은 앵커의 자리만 바꾸는 표 속성(`props_json`)이면 그 표의 칸 밖 속성만 보존한다. 아니면 `None`(부르는 쪽이 전체 사본으로).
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

    /// 보존한 칸 밖 속성으로 되돌린다.
    pub(crate) fn restore_table_attrs(&mut self, saved: TableAttrsUndo) -> Result<(), HwpError> {
        let TableAttrsUndo { section, para, control, attrs } = saved;
        let table = self
            .document
            .sections
            .get_mut(section)
            .and_then(|s| s.paragraphs.get_mut(para))
            .and_then(|p| p.controls.get_mut(control));
        let Some(Control::Table(table)) = table else {
            return Err(HwpError::RenderError("표 속성 되돌리기: 표 없음".to_string()));
        };
        let cells = std::mem::take(&mut table.cells);
        **table = *attrs;
        table.cells = cells;
        // 앞으로 갈 때(`set_table_properties_native`)의 끝과 같다.
        self.document.sections[section].raw_stream = None;
        self.recompose_changed(section, LayoutChange::Paragraph(para));
        self.paginate_if_needed();
        Ok(())
    }

    /// 칸 `cells` 를 통째로 보존한다. 표가 없거나 칸 번호가 범위 밖이면 `None`(부르는 쪽이 전체 사본으로).
    pub(crate) fn capture_table_cells_undo(&self, section: usize, para: usize, control: usize, cells: &[usize]) -> Option<TableCellsUndo> {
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

    /// 다시 하기: 되돌리기 직전(지금) 같은 칸. 격자가 달라졌으면 `None`(전체 사본으로).
    pub(crate) fn capture_table_cells_redo(&self, before: &TableCellsUndo) -> Option<TableCellsUndo> {
        let cells: Vec<usize> = before.cells.iter().map(|(c, _)| *c).collect();
        let now = self.capture_table_cells_undo(before.section, before.para, before.control, &cells)?;
        (now.grid == before.grid).then_some(now)
    }

    /// 보존한 칸으로 되돌린다.
    pub(crate) fn restore_table_cells(&mut self, saved: TableCellsUndo) -> Result<(), HwpError> {
        let TableCellsUndo { section, para, control, grid, cells } = saved;
        let table = self
            .document
            .sections
            .get_mut(section)
            .and_then(|s| s.paragraphs.get_mut(para))
            .and_then(|p| p.controls.get_mut(control));
        let Some(Control::Table(table)) = table.filter(|control| matches!(control, Control::Table(t) if table_grid(t) == grid)) else {
            return Err(HwpError::RenderError("칸 되돌리기: 표 격자가 다름".to_string()));
        };
        for (c, cell) in cells {
            table.cells[c] = cell;
        }
        self.mark_cell_control_dirty(section, para, control);
        self.document.sections[section].raw_stream = None;
        self.rebuild_changed_in_batch(section, LayoutChange::Paragraph(para), true);
        Ok(())
    }
}
