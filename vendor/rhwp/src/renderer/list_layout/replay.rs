//! [hwpx-cowork] 2026-12-23 진단 — 표 하나를 정해 준 한도로 되풀이해 짜고, 그 사건과 기록을 낸다(`replay`).
//! 기록은 직렬화 그대로다.
use super::engine::lay_table_with;
use super::*;
use crate::model::control::Control;
use crate::model::table::Table;
use serde_json::{json, Value};
use std::sync::Arc;

/// 한 번 짤 때의 입력: 바깥 여백·캡션을 빼기 전의 남은 높이(`None` = 한도 없음)와 이어 놓기.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
pub(crate) struct ReplayStep {
    #[serde(rename = "A")]
    pub a: Option<Hu>,
    pub force: bool,
}

/// 바깥 표의 칸 조판을 감싸 사건을 적는다. 안쪽 표의 사건은 적지 않는다(결과에 기록이 있다).
struct Traced<'a> {
    cells: EngineCells<'a>,
    events: Vec<Value>,
}
impl CellLayer for Traced<'_> {
    fn lay(
        &mut self,
        cell: u32,
        slot: &Slot,
        budget: Option<Hu>,
        carry: Option<&ListCarry>,
    ) -> Result<CellOut, Halt> {
        let out = self.cells.lay(cell, slot, budget, carry)?;
        let (ret, content) = match out.ret {
            ListRet::Done => (1, Some(out.content_h)),
            ListRet::More => (2, Some(out.content_h)),
            ListRet::Nothing => (3, None),
        };
        self.events
            .push(json!(["cell", cell, slot.piece, budget, ret, content]));
        Ok(out)
    }
    fn event(&mut self, event: PieceEvent<'_>) {
        self.events.push(match event {
            PieceEvent::Row(row, piece) => json!(["row", row, last_row(piece)]),
            PieceEvent::Laid(budget, ret, piece) => json!(["laid", budget, ret, last_row(piece)]),
            PieceEvent::Closed(last, bottom) => json!(["closed", last, bottom]),
        });
    }
}
fn last_row(piece: &TablePiece) -> Value {
    let Some(row) = piece.rows.last() else {
        return Value::Null;
    };
    let from = (piece.rows.len() - 1) * usize::from(piece.cols);
    json!({ "n": piece.rows.len(), "row": row, "slots": piece.slots[from..] })
}

/// 이 표와 그 안의 표 모두의 꼴. 자리 이름은 '칸.문단.부호'를 '/' 로 이은 것이다.
fn table_shapes(
    table: &Table,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    path: &str,
    out: &mut Vec<Value>,
) {
    let cells: Vec<[u16; 4]> = table
        .cells
        .iter()
        .map(|c| [c.row, c.col, c.row_span, c.col_span])
        .collect();
    let header_rows = table_spec(table, styles).map_or(0, |spec| spec.header_rows);
    out.push(json!({
        "path": path, "rows": table.row_count, "cols": table.col_count, "header_rows": header_rows, "cells": cells,
    }));
    for (cell_index, cell) in table.cells.iter().enumerate() {
        for (para_index, para) in cell.paragraphs.iter().enumerate() {
            // 기록의 부호 번호는 목록 조판이 읽은 사본의 차례다.
            let own = list_axis(para);
            let para = own.as_ref().unwrap_or(para);
            for (control_index, control) in para.controls.iter().enumerate() {
                if let Control::Table(inner) = control {
                    let slash = if path.is_empty() { "" } else { "/" };
                    let path = format!("{path}{slash}{cell_index}.{para_index}.{control_index}");
                    table_shapes(inner, styles, &path, out);
                }
            }
        }
    }
}

/// 표 하나를 `steps` 의 한도로 차례로 짠 결과. 첫 조각부터 이어 가고, 첫 행도 못 둔 단계는 같은 자리에서 다시 한다.
pub(crate) fn replay(
    cx: &ListCx<'_>,
    table: &Table,
    steps: &[ReplayStep],
) -> Value {
    let mut tables = Vec::new();
    table_shapes(table, cx.styles, "", &mut tables);
    let mut out = Vec::new();
    if let Ok(spec) = table_spec(table, cx.styles) {
        replay_steps(cx, table, &spec, steps, &mut out);
    }
    json!({ "v": 1, "tables": tables, "steps": out })
}

fn replay_steps(
    cx: &ListCx<'_>,
    table: &Table,
    spec: &TableSpec,
    steps: &[ReplayStep],
    out: &mut Vec<Value>,
) {
    let mut carry: Option<TableCarry> = None;
    for step in steps {
        let k = carry.as_ref().map_or(0, |c| c.k);
        let mut traced = Traced {
            cells: EngineCells { cx, table, spec },
            events: Vec::new(),
        };
        let laid = lay_table_with(
            cx,
            table,
            spec,
            carry.as_ref(),
            step.a,
            step.force,
            &mut traced,
        );
        let events = traced.events;
        let (mut ret, mut halt, mut size, mut need, mut record) =
            (Value::Null, None, None, None, Value::Null);
        let mut more = true;
        match laid {
            Err(stopped) => halt = Some(stopped.0),
            Ok(TableOut::NoFit) => ret = json!(-3),
            Ok(TableOut::Placed {
                w,
                h,
                mut table,
                next,
                need: least,
            }) => {
                (ret, size, need, more) = (json!(1), Some([w, h]), least, next.is_some());
                // 다음 조각의 입력을 기록에 되돌려 넣는다 — 쪽에 놓은 기록과 같은 꼴이다.
                if let Some(record) = Arc::get_mut(&mut table.record) {
                    record.next = next.clone().map(Box::new);
                }
                record = json!(table);
                carry = next;
            }
        }
        out.push(json!({
            "k": k, "ret": ret, "halt": halt, "size": size, "need": need, "table": record, "events": events,
        }));
        if halt.is_some() || !more {
            break;
        }
    }
}

/// 쪽에 놓인 조각 하나. `body` = 본문 왼쪽 위에서 본 단의 왼쪽 위(HU). 자리와 크기는 차지 상자(바깥 여백·캡션 포함) 기준이다.
pub(crate) fn placed_json(
    placed: &crate::renderer::pagination::PlacedPiece,
    table: &Table,
    cx: &ListCx<'_>,
    (section, para, control): (usize, usize, usize),
    body: (Hu, Hu),
) -> Value {
    let piece = &placed.record.piece;
    let ((left, top), (w, h)) = super::engine::occupied_of(cx, table, piece);
    let mut tables = Vec::new();
    table_shapes(table, cx.styles, "", &mut tables);
    json!({
        "section": section, "para": para, "control": control,
        "x": placed.frame.0 - left + body.0, "y": placed.frame.1 - top + body.1,
        "size": [w, h],
        "table": { "frame": [left, top], "caption": placed.caption, "record": &placed.record },
        "tables": tables,
    })
}
