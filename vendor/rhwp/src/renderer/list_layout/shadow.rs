//! [hwpx-cowork] 2026-12-23 진단 — ① 표 하나를 정해 준 한도로 되풀이해 짜고, 사건과 기록을 낸다(`replay`).
//! ② 옛 길이 조판한 자리에서 새 길이라면 무엇을 냈을지 셈한다(그림자, `shadow_paragraph`).
//!
//! 제품 길이 부르는 것은 꺼진 `shadow_enabled` 하나다. 기록은 직렬화 그대로다.
use super::engine::{lay_table_with, unsupported};
use super::*;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::shape::TextWrap;
use crate::model::table::Table;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::page_layout::LayoutRect;
use crate::renderer::page_placement_list::{PagePlacementList, PlacedObject, PlacementCandidate};
use crate::renderer::HWPUNIT_PER_INCH;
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

/// 새 길이 구조로 못 받는 까닭. 종류 스위치와 표가 놓이는 자리는 보지 않는다 — 모두 켠 것으로 짠다.
fn refused(
    cx: &ListCx<'_>,
    host: &Paragraph,
    control: usize,
    table: &Table,
) -> Option<&'static str> {
    let scope = RouteScope {
        site: TableSite::Body,
        mask: RouteMask(0x7fff),
        columns: 1,
        line_grid: cx.line_grid,
        sole: false,
        styles: Some(cx.styles),
    };
    match decide(host, control, table, scope) {
        TableRoute::Legacy(reason) => Some(reason.name()),
        TableRoute::Record(_) => unsupported(table),
    }
}

/// 표 하나를 `steps` 의 한도로 차례로 짠 결과. 첫 조각부터 이어 가고, 첫 행도 못 둔 단계는 같은 자리에서 다시 한다.
pub(crate) fn replay(
    cx: &ListCx<'_>,
    host: &Paragraph,
    control: usize,
    table: &Table,
    steps: &[ReplayStep],
) -> Value {
    let mut tables = Vec::new();
    table_shapes(table, cx.styles, "", &mut tables);
    let refused = refused(cx, host, control, table);
    let mut out = Vec::new();
    match table_spec(table, cx.styles) {
        Ok(spec) if refused.is_none() => replay_steps(cx, table, &spec, steps, &mut out),
        _ => {}
    }
    json!({ "v": 1, "refused": refused, "tables": tables, "steps": out })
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

/// 쪽에 놓인 조각 하나. `body` = 본문 왼쪽 위(쪽 절대 HU). 자리와 크기는 차지 상자(바깥 여백·캡션 포함) 기준이다.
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
        "x": placed.frame.0 - left - body.0, "y": placed.frame.1 - top - body.1,
        "size": [w, h],
        "table": { "frame": [left, top], "caption": placed.caption, "record": &placed.record },
        "tables": tables,
    })
}

// ── 그림자 ───────────────────────────────────────────────────────
// 제품은 옛 길로 조판하고, 진단 사본에서 새 길이 같은 자리에 무엇을 냈을지만 셈한다. 쪽을 나누는 동안에는 표 문단이 들어선 자리의 숫자만
// 적고, 새 길은 쪽 나눔이 다 끝난 뒤에 돌린다 — 표 조각은 (표, A, 이어 놓기)만의 함수라 나중에 불러도 답이 같고 옛 길에 끼어들 틈이 없다.

/// 표 문단이 단에 들어선 순간. 값은 모두 단 위끝 기준 px 그대로다.
#[derive(Debug, Clone, Default)]
pub(crate) struct ShadowEntry {
    pub section: usize,
    pub para: usize,
    /// 구역 안 쪽(0부터)과 단.
    pub page: usize,
    pub column: u16,
    /// 각주 몫을 뺀 가용 높이와 빼지 않은 단 높이.
    pub limited: f64,
    pub full: f64,
    /// 앞 흐름의 끝 그대로와, 거기서 셈한 표 문단의 위끝(앞 통 문단이 빼 둔 꼬리를 넣고 앞 개체의 띠를 지난 자리).
    pub flow: f64,
    pub top: f64,
    /// 단과 본문(쪽 절대 px), 종이의 폭·높이, 그리고 이 쪽에 앞서 놓인 개체 — 표가 그 개체들에 걸리면 아래로 밀린다.
    pub area: LayoutRect,
    pub body: LayoutRect,
    pub paper: (f64, f64),
    pub earlier: PagePlacementList,
    /// 앞 문단의 자리차지 개체가 남긴 띠(단 위끝 기준 위·아래). 옛 길은 표에 따라 `earlier` 가 아니라 여기에만 적는다.
    pub bands: Vec<(usize, f64, f64)>,
    /// 앞 표의 이어질 조각이 아직 대기열에 있는가. 있으면 여기서 못 놓인 표가 몇 쪽 뒤에 놓일지는 이 자리만 보고 알 수 없다.
    pub queued: bool,
}

type Entries = std::collections::BTreeMap<(usize, usize), Vec<ShadowEntry>>;
thread_local! {
    static ENTRIES: std::cell::RefCell<Option<Entries>> = const { std::cell::RefCell::new(None) };
}

/// 적는 중인가. 제품 조판이 표 문단마다 한 번 묻는 것은 이것뿐이다.
#[inline]
pub(crate) fn shadow_enabled() -> bool {
    ENTRIES.with_borrow(Option::is_some)
}

/// 켜진 동안만 살아 있는 표지. 오류로 빠져나가도 꺼진다 — 켜진 채 남으면 다음 문서의 조판이 계속 적는다.
pub(crate) struct ShadowRecording(());
impl ShadowRecording {
    pub(crate) fn start() -> Self {
        ENTRIES.set(Some(Entries::new()));
        ShadowRecording(())
    }
    /// 문단마다 마지막으로 조판한 때의 들른 자리들.
    pub(crate) fn finish(self) -> Entries {
        ENTRIES.take().unwrap_or_default()
    }
}
impl Drop for ShadowRecording {
    fn drop(&mut self) {
        ENTRIES.set(None);
    }
}

/// 문단에 들어섰다. 뒤 문단의 기록이 있으면 앞으로 되감아 다시 조판하는 것이라 버린다. 같은 문단을 앞보다 뒤의 단에서 다시 들르면 옛 길이
/// 문단째 단을 넘긴 것이라 이어 적고(새 길은 첫 자리에서 이미 정한다), 같거나 앞 자리면 다시 조판한 것이라 갈아 끼운다.
pub(crate) fn shadow_enter(entry: ShadowEntry) {
    ENTRIES.with_borrow_mut(|entries| {
        let Some(entries) = entries else { return };
        let at = (entry.section, entry.para);
        let mut later = entries.split_off(&(at.0, at.1 + 1));
        entries.append(&mut later.split_off(&(at.0 + 1, 0)));
        let visits = entries.entry(at).or_default();
        if visits
            .last()
            .is_some_and(|last| (last.page, last.column) >= (entry.page, entry.column))
        {
            visits.clear();
        }
        visits.push(entry);
    });
}

/// 표 하나의 첫 판정.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum First {
    /// 이 단에 한 조각도 못 두어 다음 단 맨 위로.
    Deferred,
    Whole,
    Split,
}
impl First {
    fn name(self) -> &'static str {
        match self {
            First::Deferred => "deferred",
            First::Whole => "whole",
            First::Split => "split",
        }
    }
}

/// 짜진 조각도 `y + 차지 높이 − 1` 이 단 끝에 닿으면 물린다. 한 조각으로 끝났는지는 A 와 견주지 않고 짠 결과가 말한다.
pub(super) fn first_verdict(out: &TableOut, y: Hu, limit: Hu) -> First {
    match out {
        TableOut::Placed { h, next, .. } if y + h - 1 < limit => {
            if next.is_some() {
                First::Split
            } else {
                First::Whole
            }
        }
        _ => First::Deferred,
    }
}

/// 문단의 떠 있는 개체 하나가 놓일 차지 상자 — 옛 길과 같은 자리식이다. 글자처럼 개체와 글 앞·뒤 개체는 표를 밀지 않아 `None`.
/// 껍데기를 벗겨 잰 표는 가로 자리를 알 수 없어 단 폭을 다 쓰는 것으로 본다.
fn candidate(
    cx: &ListCx<'_>,
    host: &Paragraph,
    (para, control): (usize, usize),
    object: &Control,
    visit: &ShadowEntry,
    measured: Option<&MeasuredTable>,
) -> Option<PlacementCandidate> {
    let common = crate::renderer::page_placement_list::control_common(object)?;
    if common.treat_as_char || matches!(common.text_wrap, TextWrap::BehindText | TextWrap::InFrontOfText) {
        return None;
    }
    let style = cx.styles.para_styles.get(usize::from(host.para_shape_id));
    let (left, right) = style.map_or((0.0, 0.0), |s| (s.margin_left, s.margin_right));
    let container = LayoutRect {
        x: visit.area.x + left,
        width: (visit.area.width - left - right).max(0.0),
        ..visit.area
    };
    let paper = LayoutRect { x: 0.0, y: 0.0, width: visit.paper.0, height: visit.paper.1 };
    let frame = crate::renderer::float_placement::ObjectPlacementFrame {
        container: &container,
        column: &visit.area,
        body: &visit.body,
        paper: &paper,
        paragraph_y: visit.area.y + visit.top,
        alignment: style.map_or(crate::model::style::Alignment::Left, |s| s.alignment),
        dpi: cx.dpi,
        extend_vert_limit: cx.styles.flow_options.extend_vert_limit,
    };
    let own = match object {
        Control::Table(table) => crate::renderer::inline_flow::table_occupied(&frame, table, measured),
        Control::Picture(picture) => frame.picture_occupied_natural(picture, host, control, cx.styles),
        Control::Shape(shape) => frame.shape_occupied(shape),
        Control::Equation(equation) => frame.equation_occupied(equation),
        _ => None,
    };
    let (horizontal, vertical) = match (own, object, measured) {
        (Some(own), ..) => (own.horizontal, own.vertical),
        (None, Control::Table(table), Some(measured)) => {
            let hu = |px| crate::renderer::px_to_hwpunit(px, cx.dpi);
            let margins = Hu::from(table.outer_margin_top).max(0) + Hu::from(table.outer_margin_bottom).max(0);
            let top = hu(visit.area.y + visit.top);
            (hu(visit.area.x)..hu(visit.area.x + visit.area.width), top..top + hu(measured.total_height) + margins)
        }
        _ => return None,
    };
    Some(PlacementCandidate::from_common(para, control, common, horizontal, vertical))
}

/// 이 문단이 들어서기 전에 단에 놓여 있던 것. 목록에 없고 띠로만 남은 앞 표는 단 폭을 다 쓰는 자리차지 개체로 넣는다 — 띠에는 가로 범위가 없어,
/// 목록에 진짜 상자가 있는 문단의 띠까지 넣으면 옆에 나란히 설 표가 밀린다(공개 `issue7687` 문단 5).
fn placed_before(visit: &ShadowEntry, dpi: f64) -> PagePlacementList {
    let hu = |px: f64| crate::renderer::px_to_hwpunit(px, dpi);
    let mut list = visit.earlier.clone();
    let band = crate::model::shape::CommonObjAttr {
        text_wrap: TextWrap::TopAndBottom,
        vert_rel_to: crate::model::shape::VertRelTo::Para,
        flow_with_text: true,
        ..Default::default()
    };
    let columns = hu(visit.area.x)..hu(visit.area.x + visit.area.width);
    for (index, (para, top, bottom)) in visit.bands.iter().enumerate() {
        if visit.earlier.entries().iter().any(|placed| placed.para_index == *para) {
            continue;
        }
        let rows = hu(visit.area.y + top)..hu(visit.area.y + bottom);
        // 부호 번호는 그 문단의 진짜 개체와 겹치지 않는 것이면 된다.
        let band = PlacementCandidate::from_common(*para, usize::MAX - index, &band, columns.clone(), rows);
        let _ = list.insert_with_storage(PlacedObject::from_candidate(&band, 0, None), &crate::storage::Unbounded);
    }
    list
}

/// 한 단에 놓인 것들. 자리는 단 위끝(쪽 절대 HU `top`) 기준으로 주고받는다.
struct Spot {
    list: PagePlacementList,
    top: Hu,
    overlap: bool,
}
impl Spot {
    fn moved(&self, own: &PlacementCandidate, y: Hu, h: Hu) -> PlacementCandidate {
        PlacementCandidate { vertical: self.top + y..self.top + y + h, ..own.clone() }
    }
    /// `y` 에 놓을 표가 앞 개체에 걸리면 그 아래로.
    fn push(&self, own: Option<&PlacementCandidate>, y: Hu, h: Hu) -> Hu {
        own.map_or(y, |own| self.list.push_below_earlier(&self.moved(own, y, h), self.overlap) - self.top)
    }
    fn occupy(&mut self, own: Option<PlacementCandidate>, y: Hu, h: Hu) {
        if let Some(own) = own {
            let placed = PlacedObject::from_candidate(&self.moved(&own, y, h), 0, None);
            let _ = self.list.insert_with_storage(placed, &crate::storage::Unbounded);
        }
    }
}

/// `from` 번째 뒤 단부터 앞 조각들 아래에 들어가는 첫 단에 놓는다. 어느 단이든 맨 위에서는 넘쳐도 놓는다(이어 놓기). → (몇째 단, 위끝)
fn stack(ahead: &mut Vec<Spot>, from: usize, own: Option<PlacementCandidate>, h: Hu, full: Hu, overlap: bool) -> (usize, Hu) {
    let mut at = from;
    loop {
        while ahead.len() <= at {
            ahead.push(Spot { list: PagePlacementList::default(), top: 0, overlap });
        }
        let y = ahead[at].push(own.as_ref(), 0, h);
        if y == 0 || y + h - 1 < full {
            ahead[at].occupy(own, y, h);
            return (at, y);
        }
        at += 1;
    }
}

/// 옛 길의 값. 쪽·단은 `ShadowEntry` 와 같은 뜻이고 `more` 는 첫 조각이 표를 다 못 담았는가.
pub(crate) struct ShadowOld<'a> {
    pub measured: Option<&'a MeasuredTable>,
    pub first: Option<(usize, u16, bool)>,
}

/// 이어지는 조각을 어림해 짜는 수의 한계. 한 쪽보다 큰 제목 행처럼 조각마다 거의 나아가지 못하는 표에서 멈추기 위한 것이다.
const MAX_REST: usize = 2000;

/// 문단 하나에 든 표마다 결과 한 줄. 표는 **원본** 문단(`source`)의 것을 짠다. 조판에 쓰는 정규화 사본(`host`)은 수식 칸 줄·겹친 그림처럼 칸
/// 안까지 옛 그리기에 맞춰 고친 것이라, 그것을 짜면 한/글 높이가 안 나오는 표가 있다(공개 `issue6300` 문단 408: 69,044 ↔ 68,746) — 사본으로
/// 짠 높이가 다르면 `copy` 로 함께 낸다. 앵커 줄은 조판이 읽는 `host` 에서 본다. `page0` = 구역 첫 쪽의 문서 쪽 번호.
pub(crate) fn shadow_paragraph<'m>(
    cx: &ListCx<'_>,
    (source, host): (&Paragraph, &Paragraph),
    at: (usize, usize),
    page0: usize,
    scope: RouteScope<'_>,
    visits: &[ShadowEntry],
    old: impl Fn(usize) -> ShadowOld<'m>,
) -> Vec<Value> {
    // 흐름은 정수 HU 의 합을 px 로 쌓은 값이다. `px_to_hwpunit` 은 끝수를 버려 쌓인 오차만큼 1HU 모자란다(시험지 q02: 19,799 ↔ 한/글 19,800).
    let hu = |px: f64| (px * HWPUNIT_PER_INCH / cx.dpi).round() as Hu;
    let tables: Vec<(usize, &Table)> = source
        .controls
        .iter()
        .enumerate()
        .filter_map(|(index, control)| match control {
            Control::Table(table) => Some((index, &**table)),
            _ => None,
        })
        .collect();
    let measured: Vec<_> = tables
        .iter()
        .map(|(control, table)| measure(cx, source, *control, table, scope))
        .collect();
    let before = cx
        .styles
        .para_styles
        .get(usize::from(host.para_shape_id))
        .map_or(0, |style| hu(style.spacing_before));
    // 파일에 적힌 첫 줄에서 되짚은 문단 위끝. 조판은 이 값을 따르지 않지만, 한/글이 저장한 문서에서는 본문 흐름이 어디서 갈렸는지 가른다.
    let written = host
        .line_segs
        .first()
        .filter(|seg| seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)
        .map(|seg| seg.vertical_pos - before);
    let mut tries: Vec<Vec<Value>> = vec![Vec::new(); tables.len()];
    for visit in visits {
        // 이 단에 앞서 놓인 개체와 이 문단이 먼저 놓은 표, 그리고 이 문단이 뒤 단들로 넘긴 조각.
        let overlap = cx.styles.flow_options.require_both_overlap;
        let mut here = Spot { list: placed_before(visit, cx.dpi), top: hu(visit.area.y), overlap };
        let mut ahead: Vec<Spot> = Vec::new();
        for (control, object) in source.controls.iter().enumerate() {
            let Some(common) = crate::renderer::page_placement_list::control_common(object).filter(|c| !c.treat_as_char) else {
                continue;
            };
            let limit = hu(if common.flow_with_text { visit.limited } else { visit.full });
            let top = hu(visit.top);
            let line = line_drop(host, control, before);
            let v_off = crate::renderer::object_alignment::vertical_offset_hu(common, cx.styles.flow_options.extend_vert_limit);
            let anchor = top + line + v_off;
            let own = candidate(cx, host, (at.1, control), object, visit, old(control).measured);
            let index = tables.iter().position(|(index, _)| *index == control);
            if let Some((index, table)) = index.map(|index| (index, tables[index].1)) {
                let a = can_split(table).then(|| (limit - 1 - anchor).max(0));
                let mut row = json!({
                    "page": page0 + visit.page, "col": visit.column, "limit": limit, "full": hu(visit.full),
                    "flow": hu(visit.flow), "top": top,
                    "written": written, "line": line, "v_off": v_off, "A": a, "queued": visit.queued, "before": before,
                });
                if let Ok(whole) = &measured[index] {
                    let slot = (anchor, limit, hu(visit.full), a);
                    first_try(cx, table, &whole.spec, slot, own, (&mut here, &mut ahead), &mut row);
                    tries[index].push(row);
                    continue;
                }
                tries[index].push(row);
            }
            // 그림과, 새 길이 받지 않는 표도 뒤 표를 민다 — 옛 크기로 자리만 차지한다. 문단 기준·본문 제한이 아니면 제자리에 그대로 선다.
            let Some(own) = own else { continue };
            let h = own.vertical.end - own.vertical.start;
            if !own.para_flow {
                let y = own.vertical.start - here.top;
                here.occupy(Some(own), y, h);
                continue;
            }
            let y = here.push(Some(&own), anchor, h);
            if y + h - 1 < limit {
                here.occupy(Some(own), y, h);
            } else {
                stack(&mut ahead, 0, Some(own), h, hu(visit.full), overlap);
            }
        }
    }
    let rows = tables.iter().zip(measured).zip(tries);
    rows.map(|(((control, table), made), tries)| {
        let old = old(*control);
        let bits = survey(source, *control, table, scope).0;
        let copy = match host.controls.get(*control) {
            Some(Control::Table(copy)) if !std::ptr::eq(&**copy, *table) => measure(cx, host, *control, copy, scope).ok(),
            _ => None,
        };
        let copy = copy.map(|made| made.whole.table.record.piece.h);
        let reason = made.as_ref().err().map_or("", |reason| reason.name());
        let whole = made.ok().map(|made| {
            let piece = &made.whole.table.record.piece;
            json!({ "h": piece.h, "copy": copy.filter(|h| *h != piece.h), "size": [made.whole.size.0, made.whole.size.1], "split": can_split(table),
                "rows": row_changes(piece, made.spec.spacing, &old, cx.dpi) })
        });
        json!({
            "at": [at.0, at.1, control], "bits": bits, "kind": kind_name(bits), "reason": reason,
            "whole": whole, "line_h": line_height(host, *control), "decl": table.common.height, "tries": tries,
            "old": {
                // 캡션을 뺀 표 높이. `total_height` 에서 `caption_height` 만 빼면 캡션과 표 사이의 간격이 남는다.
                "h": old.measured.map(|m| hu(m.cumulative_heights.last().copied().unwrap_or(0.0))),
                "first": old.first.map(|(page, column, more)| json!([page0 + page, column, more])),
            },
        })
    })
    .collect()
}

/// 들어선 자리에서 첫 조각을 놓아 보고, 남은 조각은 각주도 이어받은 띠도 없는 단으로 어림해 잇는다. `y` 는 차지 상자의, `frame` 은 표 틀의
/// 위끝(단 위끝 기준)이고 `rest` 는 조각마다 `[틀 위끝, 높이, 몇째 뒤 단]` 이다.
fn first_try(
    cx: &ListCx<'_>,
    table: &Table,
    spec: &TableSpec,
    (anchor, limit, full, a): (Hu, Hu, Hu, Option<Hu>),
    own: Option<PlacementCandidate>,
    (here, ahead): (&mut Spot, &mut Vec<Spot>),
    row: &mut Value,
) {
    let out = match lay_table(cx, table, spec, None, a, false) {
        Ok(out) => out,
        // 한도 없이는 다 짜졌는데 한도를 넣으니 멈췄다.
        Err(halt) => {
            tally("late_halt");
            row["halt"] = json!(halt.0);
            return;
        }
    };
    let y = match &out {
        TableOut::Placed { h, .. } => here.push(own.as_ref(), anchor, *h), // A 는 밀리기 전 자리로 이미 정해졌다
        TableOut::NoFit => anchor,
    };
    let verdict = first_verdict(&out, y, limit);
    row["verdict"] = json!(verdict.name());
    row["y"] = json!(y);
    let mut carry = match (out, verdict) {
        (TableOut::Placed { h, table: laid, next, .. }, First::Whole | First::Split) => {
            here.occupy(own.clone(), y, h);
            row["frame"] = json!(y + laid.frame.1);
            row["h"] = json!(laid.record.piece.h);
            row["occupied"] = json!(h);
            if verdict == First::Whole {
                return;
            }
            next
        }
        _ => None,
    };
    let (mut rest, mut from) = (Vec::new(), 0);
    while rest.len() < MAX_REST {
        let a = can_split(table).then(|| (full - 1).max(0));
        match lay_table(cx, table, spec, carry.as_ref(), a, true) {
            Ok(TableOut::Placed { h, table: laid, next: following, .. }) => {
                let (at, y) = stack(ahead, from, own.clone(), h, full, here.overlap);
                from = at + 1;
                rest.push([y + laid.frame.1, laid.record.piece.h, at as Hu]);
                carry = following;
                if carry.is_none() {
                    break;
                }
            }
            Ok(TableOut::NoFit) => {
                tally("piece.stalled");
                break;
            }
            Err(_) => {
                tally("late_halt");
                break;
            }
        }
    }
    row["rest_cut"] = json!(rest.len() == MAX_REST);
    row["rest"] = json!(rest);
}

/// 문단 위끝에서 표 부호가 든 줄의 위끝까지. 첫 줄이면 0 이고(앞 간격이 들지 않는다), 뒤 줄이면 앞 간격과 앞줄들 아래다. 그 줄의 저장된 위끝은
/// 이 표에 밀린 뒤의 값일 수 있으므로 앞줄에서 한 걸음보다 멀면 한 걸음만 내려온다. 쪽을 넘어 위로 돌아간 줄도 한 걸음으로 센다.
fn line_drop(host: &Paragraph, control: usize, before: Hu) -> Hu {
    let line = crate::renderer::composer::control_slot_line_index(host, control).unwrap_or(0);
    let Some(lines) = host.line_segs.get(..=line).filter(|lines| lines.len() > 1) else {
        return 0;
    };
    let down: Hu = lines
        .windows(2)
        .enumerate()
        .map(|(index, pair)| {
            let step = pair[0].line_height + pair[0].line_spacing;
            match pair[1].vertical_pos - pair[0].vertical_pos {
                written if written <= 0 => step,
                written if index + 1 == line => written.min(step),
                written => written,
            }
        })
        .sum();
    before + down
}

/// 글자처럼 표가 든 본문 줄의 높이(지금 줄 그대로). 표 높이가 이것과 다르게 바뀌면 뒤 문단이 따라오지 않는다.
fn line_height(host: &Paragraph, control: usize) -> Option<Hu> {
    let Some(Control::Table(table)) = host.controls.get(control) else {
        return None;
    };
    let line = crate::renderer::composer::control_slot_line_index(host, control).unwrap_or(0);
    table
        .common
        .treat_as_char
        .then(|| host.line_segs.get(line).map(|seg| seg.line_height))
        .flatten()
}

/// 행 높이가 옛 측정과 8HU 넘게 다른 행 수와 그 첫 행 `[행, 옛, 새]`. 옛 길이 투명한 껍데기를 벗겨 안쪽 표를 쟀으면 견줄 수 없다.
fn row_changes(piece: &TablePiece, spacing: Hu, old: &ShadowOld<'_>, dpi: f64) -> Value {
    let Some(measured) = old.measured.filter(|m| {
        m.unwrapped_table_depth == 0 && m.row_heights.len() == piece.rows.len()
    }) else {
        return Value::Null;
    };
    let heights = row_heights(piece, spacing);
    let mut changed = heights
        .iter()
        .zip(&measured.row_heights)
        .map(|(new, old)| (*new, crate::renderer::px_to_hwpunit(*old, dpi)))
        .enumerate()
        .filter(|(_, (new, old))| (new - old).abs() > 8);
    let first = changed.next().map(|(row, (new, old))| json!([row, old, new]));
    json!({ "n": heights.len(), "changed": usize::from(first.is_some()) + changed.count(), "first": first })
}

/// 행 높이 = 다음 행의 위끝 − 제 위끝 − 칸 간격, 마지막 행은 거기서 끝나는 칸(병합이면 주인)의 아래끝까지.
pub(super) fn row_heights(piece: &TablePiece, spacing: Hu) -> Vec<Hu> {
    (0..piece.rows.len())
        .map(|row| match piece.rows.get(row + 1) {
            Some(next) => next.y - piece.rows[row].y - spacing,
            None => piece
                .slots
                .iter()
                .filter(|slot| slot.owned())
                .map(|slot| slot.y + slot.h - piece.rows[row].y)
                .max()
                .unwrap_or(0),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(para: usize, page: usize, column: u16) -> ShadowEntry {
        ShadowEntry {
            section: 0,
            para,
            page,
            column,
            top: 10.0,
            ..Default::default()
        }
    }
    fn placed(h: Hu, more: bool) -> TableOut {
        let record = TablePieceRecord {
            piece: TablePiece { h, more, ..Default::default() },
            need: None,
            col_edges: Vec::new(),
            contents: Vec::new(),
            next: None,
            header: None,
        };
        let table = NestedTable { frame: (0, 0), caption: None, record: Arc::new(record), caption_list: None };
        TableOut::Placed { w: 0, h, table, next: more.then(TableCarry::default), need: None }
    }

    /// 꺼져 있으면 아무것도 남지 않고, 도중에 빠져나가도 꺼진다.
    #[test]
    fn entries_are_kept_only_while_recording() {
        assert!(!shadow_enabled());
        shadow_enter(entry(1, 0, 0));
        let recording = ShadowRecording::start();
        assert!(shadow_enabled());
        shadow_enter(entry(2, 0, 0));
        let entries = recording.finish();
        assert_eq!(entries.keys().collect::<Vec<_>>(), [&(0, 2)]);
        assert!(!shadow_enabled());
        let left = std::panic::catch_unwind(|| {
            let _recording = ShadowRecording::start();
            panic!("도중에 끝남");
        });
        assert!(left.is_err() && !shadow_enabled());
    }

    /// 되감아 다시 조판한 문단의 앞 기록은 버리고, 문단째 뒤 단으로 넘긴 것은 이어 적는다.
    #[test]
    fn a_replayed_paragraph_replaces_its_entry_and_a_moved_one_keeps_the_first() {
        let recording = ShadowRecording::start();
        for (para, page) in [(3, 0), (5, 1), (7, 2)] {
            shadow_enter(entry(para, page, 0));
        }
        shadow_enter(ShadowEntry { section: 1, ..entry(0, 0, 0) });
        // 문단 5 부터 다시 조판: 7 은 버리고 5 는 갈아 끼운다. 다른 구역은 그대로다.
        shadow_enter(ShadowEntry { top: 20.0, ..entry(5, 1, 0) });
        // 문단 5 가 다음 단으로 넘어감.
        shadow_enter(entry(5, 1, 1));
        let entries = recording.finish();
        assert_eq!(entries.keys().copied().collect::<Vec<_>>(), [(0, 3), (0, 5), (1, 0)]);
        let visits = &entries[&(0, 5)];
        assert_eq!(visits.iter().map(|v| (v.page, v.column, v.top)).collect::<Vec<_>>(), [
            (1, 0, 20.0),
            (1, 1, 10.0),
        ]);
    }

    /// 한/글 `q08 d-hdr-toobig`: 조각은 짜졌지만 `y + 높이 − 1` 이 단 끝에 닿아 다음 쪽으로 간다. 경계는 1HU 다.
    #[test]
    fn a_laid_piece_past_the_column_end_is_deferred() {
        assert_eq!(first_verdict(&TableOut::NoFit, 0, 65_762), First::Deferred);
        let y = 61_380;
        for (h, more, verdict) in [
            (4_381, false, First::Whole),
            (4_382, false, First::Whole),
            (4_383, false, First::Deferred),
            (4_382, true, First::Split),
            (4_383, true, First::Deferred),
            (33_000, true, First::Deferred),
        ] {
            assert_eq!(first_verdict(&placed(h, more), y, 65_762), verdict, "{h} {more}");
        }
    }

    /// 한/글 `issue8311`: 한 문단의 표 셋이 차례로 넘어가면 앞 조각 아래에 들어갈 자리가 있는 첫 단에 선다. 한 단보다 큰 조각은 맨 위에 넘친 채 선다.
    #[test]
    fn deferred_tables_of_a_paragraph_stack_from_the_next_column() {
        let own = |control| {
            let common = crate::model::shape::CommonObjAttr {
                vert_rel_to: crate::model::shape::VertRelTo::Para,
                flow_with_text: true,
                text_wrap: crate::model::shape::TextWrap::TopAndBottom,
                ..Default::default()
            };
            Some(PlacementCandidate::from_common(0, control, &common, 0..1_000, 0..0))
        };
        let mut ahead = Vec::new();
        let mut at = |from, control, h| stack(&mut ahead, from, own(control), h, 65_000, false);
        assert_eq!(at(0, 0, 40_000), (0, 0));
        assert_eq!(at(0, 1, 25_000), (0, 40_000));
        assert_eq!(at(0, 2, 63_000), (1, 0));
        assert_eq!(at(0, 3, 70_000), (2, 0));
    }

    /// 표 부호가 든 줄의 위끝은 제 저장 위끝(표에 밀린 값)이 아니라 앞줄에서 한 걸음 아래다(한/글 `issue6184` 문단 38: 1,800).
    #[test]
    fn the_anchor_line_starts_one_step_below_the_line_before_it() {
        use crate::model::paragraph::LineSeg;
        let line = |text_start, vertical_pos| LineSeg { text_start, vertical_pos, line_height: 1_200, line_spacing: 600, segment_width: 100, ..Default::default() };
        let host = Paragraph {
            text: "가나다라".into(),
            char_offsets: vec![0, 1, 2, 11],
            char_count: 13,
            controls: vec![Control::Table(Default::default())],
            line_segs: vec![line(0, 35_124), line(2, 43_787)],
            ..Default::default()
        };
        assert_eq!(crate::renderer::composer::control_slot_line_index(&host, 0), Some(1));
        assert_eq!(line_drop(&host, 0, 500), 2_300);
        let close = Paragraph { line_segs: vec![line(0, 35_124), line(2, 36_824)], ..host.clone() };
        assert_eq!(line_drop(&close, 0, 500), 2_200);
        let next_page = Paragraph { line_segs: vec![line(0, 64_000), line(2, 0)], ..host.clone() };
        assert_eq!(line_drop(&next_page, 0, 500), 2_300);
        let first = Paragraph { line_segs: vec![line(0, 35_124)], ..host };
        assert_eq!(line_drop(&first, 0, 500), 0);
    }

    /// 마지막 행의 높이는 그 행에서 끝나는 병합 칸의 아래끝까지다.
    #[test]
    fn row_heights_come_from_row_tops_and_the_last_owner() {
        let slot = |cell, flags, y, h| Slot { cell, flags, y, h, ..Slot::HOLE };
        let piece = TablePiece {
            cols: 2,
            rows: vec![
                RowRec { row: 0, flags: 0, y: 300 },
                RowRec { row: 1, flags: 0, y: 1_600 },
            ],
            slots: vec![slot(0, 0, 300, 3_300), slot(1, 0, 300, 1_000), slot(0, SHADOW, 0, 0), slot(2, 0, 1_600, 2_000)],
            ..Default::default()
        };
        assert_eq!(row_heights(&piece, 300), [1_000, 2_000]);
    }
}
