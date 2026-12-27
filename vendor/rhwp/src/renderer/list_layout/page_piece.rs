//! [hwpx-cowork] 2026-12-24 쪽에 놓을 표 조각 하나를 짠다 — 구역 측정이 한도 없이 짜 둔 표(`WholeTable`)에서 시작한다.
//!
//! 측정이 곧 시험 조판이라 새로 시작하는 칸의 목록은 이미 있다. 그 목록이 이 한도에서도 그대로 나오면(`ListPiece::need`) 다시 짜지 않는다 —
//! 쪽마다 다시 짜는 것은 경계에 걸린 칸과 앞 조각에서 이어지는 칸뿐이다.
use super::engine::lay_table_with;
use super::*;
use crate::model::table::Table;
use std::sync::Arc;

/// 목록 조판 문맥에서 구역·문서가 정하는 값. 쪽 나눔은 문서를 모르므로 측정이 표에 실어 보낸다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct ListSetup {
    pub line_grid: Hu,
    pub space_columns: Hu,
    pub stored_lines: bool,
}
impl ListSetup {
    /// 구역을 모르는 부름의 값.
    pub(crate) const PLAIN: Self = Self { line_grid: 0, space_columns: 0, stored_lines: true };

    pub(crate) fn of(cx: &ListCx<'_>) -> Self {
        Self { line_grid: cx.line_grid, space_columns: cx.space_columns, stored_lines: cx.stored_lines }
    }
    pub(crate) fn cx<'a>(self, styles: &'a crate::renderer::style_resolver::ResolvedStyleSet, dpi: f64) -> ListCx<'a> {
        ListCx {
            styles,
            dpi,
            line_grid: self.line_grid,
            space_columns: self.space_columns,
            stored_lines: self.stored_lines,
            memo: None,
            depth: 0,
        }
    }
}

/// 새 칸이면 측정이 짜 둔 목록을 먼저 본다.
struct FromWhole<'a> {
    cells: EngineCells<'a>,
    /// 칸 번호 → 한도 없이 짠 목록.
    lists: Vec<Option<&'a Arc<ListPiece>>>,
}
impl CellLayer for FromWhole<'_> {
    fn lay(&mut self, cell: u32, slot: &Slot, budget: Option<Hu>, carry: Option<&ListCarry>) -> Result<CellOut, Halt> {
        let pad_v = self.cells.spec.cells.get(cell as usize).map_or(0, |c| c.pad_v);
        let limit = budget.map(|b| (b - pad_v).max(0));
        let known = self.lists.get(cell as usize).copied().flatten().filter(|_| carry.is_none() && !slot.has(RESUMED));
        match known.filter(|list| limit.is_none_or(|l| list.need.is_some_and(|need| need <= l))) {
            Some(list) => Ok(CellOut { ret: ListRet::Done, content_h: list.used + pad_v, list: Some(list.clone()), next: None }),
            None => self.cells.lay(cell, slot, budget, carry),
        }
    }
}

/// 표 조각 하나. `a` = 바깥 여백·캡션을 빼기 전의 남은 높이(`None` = 나눌 수 없는 표), `force` = 이어 놓기.
pub(crate) fn lay_page_piece(
    cx: &ListCx<'_>,
    table: &Table,
    spec: &TableSpec,
    whole: &WholeTable,
    carry: Option<&TableCarry>,
    a: Option<Hu>,
    force: bool,
) -> Result<TableOut, Halt> {
    let made = &whole.table.record;
    if carry.is_none() {
        // 온 표가 들면 짜 둔 것이 그대로 답이다.
        let take = whole.size.1 - made.piece.h;
        if a.is_none_or(|a| made.need.is_some_and(|need| need <= (a - take).max(0))) {
            let need = made.need.map(|need| need + take);
            return Ok(TableOut::Placed { w: whole.size.0, h: whole.size.1, table: whole.table.clone(), next: None, need });
        }
    }
    let mut lists = vec![None; table.cells.len()];
    for content in &made.contents {
        let owner = made.piece.slots.get(content.slot as usize).filter(|slot| slot.owned());
        if let Some(at) = owner.and_then(|slot| lists.get_mut(slot.cell as usize)) {
            *at = Some(&content.list);
        }
    }
    let mut cells = FromWhole { cells: EngineCells { cx, table, spec }, lists };
    lay_table_with(cx, table, spec, carry, a, force, &mut cells)
}

