//! [hwpx-cowork] 2026-12-23 표 하나가 어느 길로 조판되는가.
//!
//! 한 표는 한 길이다. 길은 문서에 적힌 성질만으로 정한다 — 저장 줄이 있는지, 이 세션에서 고쳤는지, 어느 쪽에 놓이는지,
//! 나뉘었는지는 보지 않는다(그 값으로 정하면 글자 하나에 표가 두 길을 오가며 움직인다). 하나라도 못 받으면 바깥 표
//! 전체가 옛 길이고, 그 까닭을 이름으로 센다.
use super::{Halt, Hu};
use crate::model::control::Control;
use crate::model::page::ColumnDef;
use crate::model::paragraph::Paragraph;
use crate::model::shape::{CommonObjAttr, TextWrap, VertRelTo};
use crate::model::table::{Table, TablePageBreak, MAX_TABLE_GRID_CELLS};
use crate::renderer::height_measurer::transparent_table_wrapper_child;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::TypesetEngine;
use std::cell::RefCell;

/// 켜진 종류. `LayoutCompatibilityProfile` 에 그대로 실린다(비트 0–14).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct RouteMask(pub u16);

pub(crate) mod kind {
    /// 1종: 글자처럼 × 글만 든 칸.
    pub const INLINE_TEXT: u16 = 1;
    /// 2종: 문단 기준 자리차지·본문 제한·1단, 빈 문단에 표 하나·오프셋 ≤ 0 × 글만.
    pub const ANCHOR_TEXT: u16 = 1 << 1;
    /// 2b종: 행 창·재개형 쪽 나눔이 받는 꼴.
    pub const ROW_WINDOW: u16 = 1 << 2;
    /// 3종: 2종 자리의 나머지 문단(글·표 여럿·양수 오프셋) × 글만.
    pub const HOST_TEXT: u16 = 1 << 3;
    /// 4종: 칸 안 글자처럼 그림·도형·수식·양식.
    pub const INLINE_OBJECT: u16 = 1 << 4;
    /// 5종: 칸 안 표, 칸이 놓는 떠 있는 개체.
    pub const NESTED: u16 = 1 << 5;
    /// 6종: 어울림·본문 제한 끔·쪽/종이 기준·다단.
    pub const PLACES: u16 = 1 << 6;
    /// 7종: 각주·한 줄로·세로쓰기·다단 칸·본문이 놓는 개체.
    pub const SPECIAL_CELL: u16 = 1 << 7;
    /// 8종: 글 앞·뒤 표.
    pub const OVERLAY: u16 = 1 << 8;
    /// 머리말·각주·글상자·캡션·미주 안 표.
    pub const LISTS: u16 = 1 << 9;
    /// 구역 줄 격자.
    pub const LINE_GRID: u16 = 1 << 10;
}

/// 제품 기본값. 종류를 켜고 끄는 일은 이 한 줄의 커밋이다. 2026-12-24 1종(글자처럼 놓인, 글만 든 본문 표)을 켰다.
pub(crate) const DEFAULT_ROUTE: RouteMask = RouteMask(kind::INLINE_TEXT);

/// 표를 품은 목록.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum TableSite {
    #[default]
    Unknown,
    Body,
    HeaderFooter,
    MasterPage,
    Note,
    TextBox,
    Caption,
}

/// 재는 자리가 아는 것. 기본값은 `Unknown` + 모두 꺼짐이라, 알려 주지 않은 측정기는 옛 길로 잰다.
#[derive(Clone, Copy, Default)]
pub(crate) struct RouteScope<'a> {
    pub site: TableSite,
    pub mask: RouteMask,
    /// 이 문단이 놓이는 단 수(0·1 = 1단).
    pub columns: u16,
    pub line_grid: Hu,
    /// 구역에 이 문단 하나뿐. 재개형 쪽 나눔은 그런 구역만 받는다.
    pub sole: bool,
    /// 문단 모양(격자 맞춤·테두리 간격)과 호환 비트. 없으면 문단마다 가릴 수 없어 옛 길이다.
    pub styles: Option<&'a ResolvedStyleSet>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum TableRoute {
    Legacy(Reason),
    /// 쓰는 종류 비트의 합.
    Record(u16),
}
crate::storage::clone_copy!(TableRoute);
impl Default for TableRoute {
    fn default() -> Self {
        TableRoute::Legacy(Reason(0))
    }
}

/// 옛 길로 간 까닭 하나 = `REASONS` 의 자리.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Reason(pub u8);
impl Reason {
    pub(crate) fn name(self) -> &'static str {
        REASONS[usize::from(self.0)].0
    }
    fn stage(self) -> u8 {
        REASONS[usize::from(self.0)].1
    }
    /// 표의 성질이 아니라 칸을 짜 봐야 나오는 까닭인가(`engine::measure` 가 `decide` 뒤에 내는 것).
    fn found_by_laying(self) -> bool {
        matches!(self.name(), "line_unfit" | "vertical_cell" | "cell_columns" | "grid" | "depth" | "nested_table")
            || Halt::ALL.iter().any(|halt| halt.0 == self.name())
    }
}

/// (이름, 없앨 단계). 0 = 종류마다 또는 줄 층이 줄일 것, `u8::MAX` = 없애지 않음. 자리 0 은 `kind_off` 로 고정한다
/// (`TableRoute` 의 기본값).
pub(crate) const REASONS: &[(&str, u8)] = &[
    ("kind_off", 0),
    ("line_unfit", 0),
    ("line_grid", 6),
    ("row_window", 7),
    ("inline_object", 8),
    ("nested_table", 9),
    ("float_object", 9),
    ("wrapper", 9),
    ("side_wrap", 10),
    ("unrestricted", 10),
    ("page_relative", 10),
    ("multi_column", 10),
    ("cell_note", 11),
    ("squeeze_cell", 11),
    ("vertical_cell", 11),
    ("cell_columns", 11),
    ("escaped_object", 11),
    ("shared_paragraph", 11),
    ("track_change", 11),
    ("border_extent", 11),
    ("overlay", 11),
    ("site", 11),
    ("short_row", 11),
    ("overlap", 11),
    ("grid", 11),
    ("depth", u8::MAX),
    // 짜다가 스스로 멈춘 것(`Halt::ALL`). 아래 0 이어야 하는 셈에도 같은 이름으로 있다.
    ("list.stalled", 0),
    ("piece.stalled", 0),
    ("line.build_end", 0),
    // 받을 까닭이 없는 문서의 꼴.
    ("empty_cell", u8::MAX),
    ("grid_size", u8::MAX),
];

/// 이름으로 까닭을 만든다. 표에 없는 이름은 디버그 빌드에서 멈춘다(제품에서는 `kind_off`).
pub(crate) fn reason(name: &'static str) -> Reason {
    let at = REASONS.iter().position(|(known, _)| *known == name);
    debug_assert!(at.is_some(), "까닭 표에 없는 이름: {name}");
    Reason(at.unwrap_or(0) as u8)
}

/// 새 길로 짜다가 멈춘 표가 옛 길로 가는 까닭. 0 이어야 하는 멈춤이면 함께 센다 — '종류가 꺼짐'으로 보이면 줄 층의 실패가 묻힌다.
pub(crate) fn halted(halt: Halt) -> Reason {
    if TALLIES.contains(&halt.0) {
        tally(halt.0);
    }
    reason(halt.0)
}

/// 행 × 열이 이 수를 넘고 칸 수의 [`SLOTS_PER_CELL`] 배도 넘는 표는 옛 길로 보낸다. 기록과 변 그리기는 행 × 열만큼 자리를 잡으므로, 칸 하나가 3,000 ×
/// 3,000 자리를 덮는 몇 KB 짜리 파일이 메모리 787MB 와 31.7초를 썼다(2026-12-24). 두 한도 안의 표는 자리 수가 칸 수에 비례한다.
const FREE_SLOTS: usize = 16_384;
const SLOTS_PER_CELL: usize = 64;

/// 안쪽 표 깊이의 한계(바깥 표 = 0).
const MAX_DEPTH: usize = 16;

/// 표 하나가 요구하는 종류 비트와, 켜지지 않아 막힌 까닭.
struct Needs<'a> {
    scope: RouteScope<'a>,
    styles: &'a ResolvedStyleSet,
    bits: u16,
    blocked: Option<Reason>,
}
impl Needs<'_> {
    /// `bit` 가 켜져 있어야 한다. `bit == 0` 이면 어떤 비트로도 받지 않는다(그 단계의 커밋이 검사를 뗀다).
    fn need(&mut self, bit: u16, name: &'static str) {
        self.bits |= bit;
        if bit != 0 && self.scope.mask.0 & bit != 0 {
            return;
        }
        // 까닭이 여럿이면 가장 늦게 없어질 것 하나만 적는다. 그래야 까닭 수의 합이 표 수이고, 단계가 끝나면 그 이름이 0 이 된다.
        let found = reason(name);
        if self
            .blocked
            .is_none_or(|known| known.stage() < found.stage())
        {
            self.blocked = Some(found);
        }
    }

    fn cells(&mut self, table: &Table, depth: usize) {
        if depth > MAX_DEPTH {
            return self.need(0, "depth");
        }
        self.grid(table);
        for cell in &table.cells {
            if cell.text_direction != 0 {
                self.need(kind::SPECIAL_CELL, "vertical_cell");
            }
            // 문단이 하나도 없는 칸(깨진 HML·HWP). 목록 조판은 첫 문단이 있다고 보고 읽는다.
            if cell.paragraphs.is_empty() {
                self.need(0, "empty_cell");
            }
            if cell.line_wrap != 0 {
                self.need(kind::SPECIAL_CELL, "squeeze_cell");
            }
            for para in &cell.paragraphs {
                self.para_shape(para);
            }
            for control in cell.paragraphs.iter().flat_map(|para| &para.controls) {
                match control {
                    Control::Footnote(_) | Control::Endnote(_) => {
                        self.need(kind::SPECIAL_CELL, "cell_note")
                    }
                    Control::ColumnDef(def) if def.column_count > 1 => {
                        self.need(kind::SPECIAL_CELL, "cell_columns")
                    }
                    Control::Table(inner) => {
                        self.need(kind::NESTED, "nested_table");
                        if escapes(&inner.common) {
                            self.need(kind::SPECIAL_CELL, "escaped_object");
                        }
                        self.cells(inner, depth + 1);
                    }
                    _ => {
                        if let Some(common) = object_common(control) {
                            if common.treat_as_char {
                                self.need(kind::INLINE_OBJECT, "inline_object");
                            } else if escapes(common) {
                                self.need(kind::SPECIAL_CELL, "escaped_object");
                            } else {
                                self.need(kind::NESTED, "float_object");
                            }
                        }
                    }
                }
            }
        }
        // [hwpx-cowork] 2026-12-24 캡션도 목록이라 그 안의 표를 새 길이 짠다. 칸 안의 표와 똑같이 묻지 않으면, 행 × 열만 큰 표가 여는 순간 엔진을
        // 멈추고 세로쓰기 글·글상자·표 안의 표는 그려지지 않는다. 캡션에 바로 놓인 개체는 아래 하나만 묻는다(그림·도형은 옛 캡션 그리기가 받는다).
        for inner in caption_tables(table) {
            self.cells(inner, depth + 1);
        }
        // 캡션에 바로 놓였는데 본문이 놓는 '자리 차지' 개체는 한/글에서 캡션 높이에 들어 표 뒤 글을 민다. 새 캡션 목록은 본문이 놓는 개체를 세지 않아
        // 뒤 문단이 그만큼 올라와 겹쳤다(조판 회귀 A 묶음 caption 49건, 보기 A-0184851992c9: 한/글 17,770 · 새 길 14,770). '어울림'은 새 길이 한/글과
        // 같으므로 묻지 않는다.
        if caption_objects(table).any(|common| escapes(common) && common.text_wrap == TextWrap::TopAndBottom) {
            self.need(0, "escaped_object");
        }
    }

    /// 칸 문단의 모양 가운데 줄 높이의 셈을 바꾸는 것.
    fn para_shape(&mut self, para: &Paragraph) {
        let Some(style) = self.styles.para_styles.get(usize::from(para.para_shape_id)) else {
            return;
        };
        if self.scope.line_grid != 0 && style.snap_to_line_grid {
            self.need(kind::LINE_GRID, "line_grid");
        }
        // 문단 호환 비트 14 문서는 문단 테두리와 글 사이의 간격이 줄 높이에 든다. 그 몫의 식은 아직 옮기지 않았다.
        if self.styles.flow_options.border_offset_in_line_height
            && style.border_spacing.iter().any(|gap| *gap != 0.0)
        {
            self.need(0, "border_extent");
        }
    }

    /// 새 길이 받을 수 있는 격자인가([`grid_fault`]).
    fn grid(&mut self, table: &Table) {
        if let Some(name) = grid_fault(table) {
            self.need(0, name);
        }
    }

    /// 표가 놓이는 자리.
    fn place(&mut self, host: &Paragraph, control: usize, table: &Table) {
        let scope = self.scope;
        let common = &table.common;
        if common.treat_as_char {
            // [hwpx-cowork] 2026-12-24 글이나 다른 개체와 한 문단인 본문 표는 옛 길로 짠다. 그 문단의 줄은 표 하나의 줄이 아니라서, 표 높이로 줄을 맞추면 표가
            // 엉뚱한 자리로 뛰거나 옆 표와 겹친다(공개 문서 `hcar-001` 2/6/0 글자 30pt: 둘째 표가 쪽 위로 사라짐, `issue6140` 0/138/0 행 셋: 옆 표와 36px).
            if matches!(scope.site, TableSite::Body) && !sole_in_empty_paragraph(host, control) {
                self.need(0, "shared_paragraph");
            }
            return self.need(kind::INLINE_TEXT, "kind_off");
        }
        let wrap = table.layout_text_wrap();
        let bits = self.bits;
        if matches!(wrap, TextWrap::BehindText | TextWrap::InFrontOfText) {
            self.need(kind::OVERLAY, "overlay");
        } else {
            if wrap != TextWrap::TopAndBottom {
                self.need(kind::PLACES, "side_wrap");
            }
            if common.vert_rel_to != VertRelTo::Para {
                self.need(kind::PLACES, "page_relative");
            } else if !common.flow_with_text {
                self.need(kind::PLACES, "unrestricted");
            }
            if scope.columns > 1 {
                self.need(kind::PLACES, "multi_column");
            }
        }
        if self.bits == bits {
            let alone = sole_in_empty_paragraph(host, control);
            let base = if alone && common.vertical_offset as i32 <= 0 {
                kind::ANCHOR_TEXT
            } else {
                kind::HOST_TEXT
            };
            self.need(base, "kind_off");
        }
        if row_window_shape(host, control, table, scope) {
            self.need(kind::ROW_WINDOW, "row_window");
        }
    }
}

/// 표의 성질이 요구하는 종류 비트와, 지금 켜진 비트로 갈 길.
pub(crate) fn survey(
    host: &Paragraph,
    control: usize,
    table: &Table,
    scope: RouteScope<'_>,
) -> (u16, TableRoute) {
    let Some(styles) = scope.styles else {
        return (0, TableRoute::Legacy(reason("site")));
    };
    let mut needs = Needs {
        scope,
        styles,
        bits: 0,
        blocked: None,
    };
    match scope.site {
        TableSite::Body => {}
        TableSite::Unknown => needs.need(0, "site"),
        _ => needs.need(kind::LISTS, "site"),
    }
    needs.place(host, control, table);
    // 지금 엔진은 이 껍데기를 벗기고 안쪽 표를 바로 재고 그린다.
    if transparent_table_wrapper_child(table, styles).is_some() {
        needs.need(kind::NESTED, "wrapper");
    }
    needs.cells(table, 0);
    let route = needs
        .blocked
        .map_or(TableRoute::Record(needs.bits), TableRoute::Legacy);
    (needs.bits, route)
}

/// 문단·표의 성질만 읽는다. 칸 안의 표까지 내려가 하나라도 못 받으면 바깥 표 전체가 옛 길.
pub(crate) fn decide(
    host: &Paragraph,
    control: usize,
    table: &Table,
    scope: RouteScope<'_>,
) -> TableRoute {
    survey(host, control, table, scope).1
}

/// 표마다 원본의 성질로 물은 길과 측정이 정한 길을 견준 수.
#[derive(Debug, Default)]
pub(crate) struct MeasuredRoutes {
    /// 둘을 견준 표와, 측정이 없어 못 견준 표.
    pub compared: u64,
    pub missing: u64,
    /// 측정이 새 길로 정한 표.
    pub record: u64,
    /// 성질로는 새 길인데 다 짜 보니 못 받은 표 — 칸을 짜 봐야 아는 까닭마다.
    pub refused: std::collections::BTreeMap<&'static str, u64>,
    /// 두 길이 다른 표(0 이어야 한다).
    pub split: u64,
}
impl MeasuredRoutes {
    /// 옛 길끼리는 까닭까지 견주지 않는다 — 스위치가 꺼진 동안 측정은 까닭을 묻지 않고 기본값(`kind_off`)으로 남는다.
    pub(crate) fn compare(&mut self, asked: TableRoute, measured: Option<TableRoute>) {
        let Some(measured) = measured else {
            self.missing += 1;
            return;
        };
        self.compared += 1;
        self.record += u64::from(matches!(measured, TableRoute::Record(_)));
        match (asked, measured) {
            (TableRoute::Legacy(_), TableRoute::Legacy(_)) => {}
            (TableRoute::Record(_), TableRoute::Legacy(reason)) if reason.found_by_laying() => {
                *self.refused.entry(reason.name()).or_default() += 1;
            }
            (asked, measured) => self.split += u64::from(asked != measured),
        }
    }
}

/// 종류 비트의 합을 종류 하나로 부르는 이름. 여러 비트가 섞이면 특수한 쪽이 이긴다.
pub(crate) fn kind_name(bits: u16) -> &'static str {
    const NAMES: [(u16, &str); 9] = [
        (kind::SPECIAL_CELL, "special_cell"),
        (kind::OVERLAY, "overlay"),
        (kind::PLACES, "places"),
        (kind::NESTED, "nested"),
        (kind::INLINE_OBJECT, "inline_object"),
        (kind::ROW_WINDOW, "row_window"),
        (kind::HOST_TEXT, "host_text"),
        (kind::ANCHOR_TEXT, "anchor_text"),
        (kind::INLINE_TEXT, "inline_text"),
    ];
    NAMES
        .iter()
        .find(|(bit, _)| bits & bit != 0)
        .map_or("none", |(_, name)| name)
}

/// 본문 문단 차례로 돌 때 이 문단의 단 수. 단 정의는 그 문단부터 듣는다.
pub(crate) fn columns_at(para: &Paragraph, before: u16) -> u16 {
    para.controls
        .iter()
        .fold(before, |columns, control| match control {
            Control::ColumnDef(def) => def.column_count.max(1),
            _ => columns,
        })
}

/// 본문이 놓는 개체(칸이 놓지 않음): 쪽·종이 기준이거나 본문 제한을 끔.
fn escapes(common: &CommonObjAttr) -> bool {
    !common.treat_as_char && (common.vert_rel_to != VertRelTo::Para || !common.flow_with_text)
}

/// 행 × 열만큼 자리를 잡기 전에 거를 표의 까닭: 칸 수에 견줘 자리만 많거나, 격자 밖으로 나간 칸이 있다. 자리를 잡지 않고 칸만 훑는다.
///
/// 길을 정하는 [`Needs::grid`] 만이 아니라 표를 짜는 모든 자리가 먼저 부르는 `facts::table_spec` 도 이것을 본다. 길을 정할 때는 캡션에 바로 놓인 글상자
/// 안을 묻지 않는데, 글상자의 높이를 재는 조판이 그 안의 표를 짠다.
pub(super) fn slots_fault(table: &Table) -> Option<&'static str> {
    let (rows, cols) = (usize::from(table.row_count), usize::from(table.col_count));
    let slots = rows.saturating_mul(cols);
    if slots > MAX_TABLE_GRID_CELLS || slots > FREE_SLOTS.max(table.cells.len().saturating_mul(SLOTS_PER_CELL)) {
        return Some("grid_size");
    }
    let inside = |c: &crate::model::table::Cell| {
        c.row_span > 0
            && c.col_span > 0
            && usize::from(c.row) + usize::from(c.row_span) <= rows
            && usize::from(c.col) + usize::from(c.col_span) <= cols
    };
    (rows == 0 || !table.cells.iter().all(inside)).then_some("grid")
}

/// 칸이 행·열 격자를 빈틈없이 한 번씩 덮지 않는 까닭. 덮지 않으면 어느 칸이 자리의 주인인지 한/글로 확인하지 못했다.
fn grid_fault(table: &Table) -> Option<&'static str> {
    if let Some(name) = slots_fault(table) {
        return Some(name);
    }
    if table.hancom_column_boundaries_hu().is_none() {
        return Some("grid");
    }
    let (rows, cols) = (usize::from(table.row_count), usize::from(table.col_count));
    // 열마다 아직 안 덮인 첫 행. 행 차례로 놓으면 빈틈은 이 값이 칸의 행보다 작은 것, 겹침은 큰 것으로 드러난다.
    let mut order: Vec<&crate::model::table::Cell> = table.cells.iter().collect();
    order.sort_by_key(|c| c.row);
    let mut next = vec![0u32; cols];
    let mut gap = false;
    for c in order {
        let (row, col) = (u32::from(c.row), usize::from(c.col));
        for free in &mut next[col..col + usize::from(c.col_span)] {
            if *free > row {
                return Some("overlap");
            }
            gap |= *free < row;
            *free = row + u32::from(c.row_span);
        }
    }
    (gap || next.iter().any(|free| (*free as usize) < rows)).then_some("short_row")
}

/// 어떤 종류를 켜도 새 길이 짜지 않는 표인가 — 깨진 격자와 문단 없는 칸(안쪽 표와 캡션 안의 표까지). 길을 정하지 않고 표를 바로 짜는 자리가 묻는다.
pub(super) fn broken(table: &Table) -> bool {
    let inner = |control: &Control| matches!(control, Control::Table(inner) if broken(inner));
    grid_fault(table).is_some()
        || table.cells.iter().any(|cell| cell.paragraphs.is_empty() || cell.paragraphs.iter().flat_map(|p| &p.controls).any(inner))
        || caption_tables(table).any(broken)
}

/// 표의 캡션에 바로 놓인 표들.
pub(super) fn caption_tables(table: &Table) -> impl Iterator<Item = &Table> {
    let paragraphs = table.caption.iter().flat_map(|caption| &caption.paragraphs);
    paragraphs.flat_map(|para| &para.controls).filter_map(|control| match control {
        Control::Table(inner) => Some(&**inner),
        _ => None,
    })
}

/// 표의 캡션에 바로 놓인 개체(표도)의 배치 속성.
fn caption_objects(table: &Table) -> impl Iterator<Item = &CommonObjAttr> {
    let paragraphs = table.caption.iter().flat_map(|caption| &caption.paragraphs);
    paragraphs.flat_map(|para| &para.controls).filter_map(|control| match control {
        Control::Table(inner) => Some(&inner.common),
        _ => object_common(control),
    })
}

/// 표가 아닌 개체의 배치 속성.
fn object_common(control: &Control) -> Option<&CommonObjAttr> {
    match control {
        Control::Picture(picture) => Some(&picture.common),
        Control::Shape(shape) => Some(shape.common()),
        Control::Equation(equation) => Some(&equation.common),
        Control::Form(form) => Some(&form.common),
        _ => None,
    }
}

/// 글 없는 문단에 이 표 하나뿐인가. 줄에 무엇을 그리는 부호(각주 번호·자동 번호·필드 따위)가 있으면 아니다.
pub(crate) fn sole_in_empty_paragraph(host: &Paragraph, control: usize) -> bool {
    host.text.chars().all(|c| c == '\u{FFFC}')
        && host.controls.iter().enumerate().all(|(index, other)| {
            index == control
                || matches!(
                    other,
                    Control::SectionDef(_)
                        | Control::ColumnDef(_)
                        | Control::Header(_)
                        | Control::Footer(_)
                        | Control::NewNumber(_)
                        | Control::PageNumberPos(_)
                        | Control::Bookmark(_)
                        | Control::IndexMark(_)
                        | Control::PageNumCtrl(_)
                        | Control::PageHide(_)
                        | Control::HiddenComment(_)
                )
        })
}

/// 큰 표의 행 창이나 재개형 쪽 나눔이 받는 꼴인가. 두 장치는 옛 조각 기록으로 이어 가므로 새 길과 섞이면 안 된다.
fn row_window_shape(
    host: &Paragraph,
    control: usize,
    table: &Table,
    scope: RouteScope<'_>,
) -> bool {
    if table.page_break != TablePageBreak::RowBreak || table.row_count < 2 {
        return false;
    }
    let window = !table.repeat_header
        && table.caption.is_none()
        && table.cell_spacing == 0
        && table.zones.is_empty();
    window
        || (scope.sole
            && TypesetEngine::resumable_table_pagination_shape_supported(
                std::slice::from_ref(host),
                &ColumnDef {
                    column_count: scope.columns,
                    ..Default::default()
                },
                0,
                control,
            ))
}

// ── 0 이어야 하는 셈 ─────────────────────────────────────────────
/// 하나라도 0 이 아니면 두 길이 섞였거나 새 길이 멈춘 것이다.
/// 정규화 사본과 원본의 칸 수가 다른 표(`cell_count_split`)는 문서를 훑어 바로 세므로 여기 없다.
pub(crate) const TALLIES: [&str; 9] = [
    "route_mixed",
    "legacy_call",
    "late_halt",
    "list.stalled",
    "piece.stalled",
    "line.build_end",
    "inline_height_split",
    "record_missing",
    // 그리려던 기록이 지금 표의 것이 아니어서 옛 길로 그렸다(`WholeTable::fits`). 미룬 편집이 기록을 다시 짜지 않은 것이다.
    "record_stale",
];
thread_local! {
    static TALLY: RefCell<[u64; TALLIES.len()]> = const { RefCell::new([0; TALLIES.len()]) };
}
/// 스레드 전역 누적. 스위치를 바꾸면 비운다.
pub(crate) fn tally(name: &'static str) {
    let at = TALLIES.iter().position(|known| *known == name);
    debug_assert!(at.is_some(), "셈 표에 없는 이름: {name}");
    if let Some(at) = at {
        TALLY.with_borrow_mut(|counts| counts[at] += 1);
    }
}
pub(crate) fn tallies() -> [(&'static str, u64); TALLIES.len()] {
    TALLY.with_borrow(|counts| std::array::from_fn(|at| (TALLIES[at], counts[at])))
}
pub(crate) fn reset_tallies() {
    TALLY.with_borrow_mut(|counts| *counts = Default::default());
}
/// 진단 사본이 제 셈을 따로 모으는 동안 제품의 셈을 빼 둔다. 사라질 때(오류로 빠져나갈 때도) 되돌려, 진단이 낸 멈춤이 제품의 셈에 섞이지 않는다.
pub(crate) struct OwnTallies([u64; TALLIES.len()]);
impl OwnTallies {
    pub(crate) fn begin() -> Self {
        Self(TALLY.replace(Default::default()))
    }
}
impl Drop for OwnTallies {
    fn drop(&mut self) {
        TALLY.set(self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::control::Bookmark;
    use crate::model::image::Picture;
    use crate::model::paragraph::LineSeg;
    use crate::model::table::Cell;

    const ALL: u16 = 0x7ff;

    fn cell(row: u16, col: u16, row_span: u16, col_span: u16) -> Cell {
        let paragraphs = vec![Paragraph::default()];
        Cell {
            row,
            col,
            row_span,
            col_span,
            width: 5000,
            height: 1000,
            paragraphs,
            ..Default::default()
        }
    }
    /// 문단 기준 자리차지·본문 제한을 켠 2×2 표.
    fn table() -> Table {
        let mut t = Table {
            row_count: 2,
            col_count: 2,
            repeat_header: true,
            ..Default::default()
        };
        t.cells = vec![
            cell(0, 0, 1, 1),
            cell(0, 1, 1, 1),
            cell(1, 0, 1, 1),
            cell(1, 1, 1, 1),
        ];
        t.common.text_wrap = TextWrap::TopAndBottom;
        t.common.vert_rel_to = VertRelTo::Para;
        t.common.flow_with_text = true;
        t
    }
    fn host(t: &Table) -> Paragraph {
        Paragraph {
            controls: vec![Control::Table(Box::new(t.clone()))],
            ..Default::default()
        }
    }
    /// 문단 모양 0 은 격자 맞춤과 테두리 간격이 있다.
    fn styles(border_in_line: bool) -> &'static ResolvedStyleSet {
        static SETS: std::sync::LazyLock<[ResolvedStyleSet; 2]> = std::sync::LazyLock::new(|| {
            [false, true].map(|border_in_line| {
                let mut styles = ResolvedStyleSet::default();
                let mut para = crate::renderer::style_resolver::ResolvedParaStyle::default();
                para.snap_to_line_grid = true;
                para.border_spacing = [0.0, 0.0, 1.0, 0.0];
                styles.para_styles = vec![para, Default::default()];
                styles.flow_options.border_offset_in_line_height = border_in_line;
                styles
            })
        });
        &SETS[usize::from(border_in_line)]
    }
    fn body(mask: u16) -> RouteScope<'static> {
        let styles = Some(styles(false));
        RouteScope {
            site: TableSite::Body,
            mask: RouteMask(mask),
            columns: 1,
            styles,
            ..Default::default()
        }
    }
    fn picture(tac: bool, flow: bool) -> Control {
        let mut p = Picture::default();
        p.common.treat_as_char = tac;
        p.common.vert_rel_to = VertRelTo::Para;
        p.common.flow_with_text = flow;
        Control::Picture(Box::new(p))
    }
    fn with(control: Control) -> Table {
        let mut t = table();
        t.cells[0].paragraphs[0].controls.push(control);
        t
    }
    /// 모두 끈 때의 까닭과, 모두 켠 때의 종류 비트(그래도 옛 길이면 0).
    fn look(t: &Table, scope: impl Fn(u16) -> RouteScope<'static>) -> (&'static str, u16) {
        let host = host(t);
        let off = match decide(&host, 0, t, scope(0)) {
            TableRoute::Legacy(reason) => reason.name(),
            TableRoute::Record(_) => "record",
        };
        let on = match decide(&host, 0, t, scope(ALL)) {
            TableRoute::Record(bits) => bits,
            TableRoute::Legacy(_) => 0,
        };
        (off, on)
    }

    #[test]
    fn the_product_sends_only_inline_text_tables_to_the_new_route() {
        assert_eq!(DEFAULT_ROUTE, RouteMask(kind::INLINE_TEXT));
        assert_eq!(
            TableRoute::default(),
            TableRoute::Legacy(reason("kind_off"))
        );
        let t = table();
        let site = TableRoute::Legacy(reason("site"));
        assert_eq!(
            decide(
                &host(&t),
                0,
                &t,
                RouteScope {
                    mask: RouteMask(ALL),
                    ..Default::default()
                }
            ),
            site
        );
        assert_eq!(
            decide(
                &host(&t),
                0,
                &t,
                RouteScope {
                    site: TableSite::Unknown,
                    ..body(ALL)
                }
            ),
            site
        );
        assert_eq!(
            decide(
                &host(&t),
                0,
                &t,
                RouteScope {
                    styles: None,
                    ..body(ALL)
                }
            ),
            site
        );
        let names: std::collections::BTreeSet<_> = REASONS.iter().map(|r| r.0).collect();
        assert_eq!(names.len(), REASONS.len());
    }

    #[test]
    fn place_of_the_table_picks_its_kind() {
        use kind::*;
        type Change = fn(&mut Table);
        let cases: [(Change, &str, u16); 9] = [
            (|t| t.common.treat_as_char = true, "kind_off", INLINE_TEXT),
            (|_| (), "kind_off", ANCHOR_TEXT),
            (
                |t| t.common.vertical_offset = -300i32 as u32,
                "kind_off",
                ANCHOR_TEXT,
            ),
            (|t| t.common.vertical_offset = 1, "kind_off", HOST_TEXT),
            (
                |t| t.common.text_wrap = TextWrap::Tight,
                "side_wrap",
                PLACES,
            ),
            (|t| t.common.flow_with_text = false, "unrestricted", PLACES),
            (
                |t| t.common.vert_rel_to = VertRelTo::Page,
                "page_relative",
                PLACES,
            ),
            (
                |t| t.common.text_wrap = TextWrap::BehindText,
                "overlay",
                OVERLAY,
            ),
            (
                |t| {
                    t.page_break = TablePageBreak::RowBreak;
                    t.repeat_header = false;
                },
                "row_window",
                ANCHOR_TEXT | ROW_WINDOW,
            ),
        ];
        for (index, (change, off, on)) in cases.into_iter().enumerate() {
            let mut t = table();
            change(&mut t);
            assert_eq!(look(&t, body), (off, on), "{index}");
        }
        let t = table();
        assert_eq!(
            look(&t, |m| RouteScope {
                columns: 2,
                ..body(m)
            }),
            ("multi_column", PLACES)
        );
        assert_eq!(
            look(&t, |m| RouteScope {
                line_grid: 100,
                ..body(m)
            }),
            ("line_grid", ANCHOR_TEXT | LINE_GRID)
        );
        let bordered = |m| RouteScope {
            styles: Some(styles(true)),
            ..body(m)
        };
        assert_eq!(look(&t, bordered), ("border_extent", 0));
        // 격자 맞춤도 테두리 간격도 없는 문단 모양만 쓰면 걸리지 않는다.
        let mut plain = table();
        for cell in &mut plain.cells {
            cell.paragraphs[0].para_shape_id = 1;
        }
        let both = |m| RouteScope {
            line_grid: 100,
            ..bordered(m)
        };
        assert_eq!(look(&plain, both), ("kind_off", ANCHOR_TEXT));
        assert_eq!(
            look(&t, |m| RouteScope {
                site: TableSite::Note,
                ..body(m)
            }),
            ("site", ANCHOR_TEXT | LISTS)
        );
    }

    #[test]
    fn host_paragraph_must_hold_the_table_alone() {
        let t = table();
        let kinds = |p: &Paragraph| survey(p, 0, &t, body(0)).0;
        let mut p = host(&t);
        p.controls.push(Control::Bookmark(Bookmark::default()));
        assert_eq!(kinds(&p), kind::ANCHOR_TEXT);
        p.controls.push(picture(true, true));
        assert_eq!(kinds(&p), kind::HOST_TEXT);
        let mut p = host(&t);
        p.text = " ".into(); // 빈칸도 글이다(한/글의 빈 앵커 줄 규칙과 같다)
        assert_eq!(kinds(&p), kind::HOST_TEXT);
    }

    #[test]
    fn repeated_header_table_alone_in_its_section_belongs_to_the_resumable_pager() {
        let mut t = table();
        t.page_break = TablePageBreak::RowBreak;
        assert_eq!(look(&t, body).0, "kind_off");
        assert_eq!(
            look(&t, |m| RouteScope {
                sole: true,
                ..body(m)
            })
            .0,
            "row_window"
        );
        t.common.treat_as_char = true;
        assert_eq!(
            look(&t, |m| RouteScope {
                sole: true,
                ..body(m)
            })
            .0,
            "kind_off"
        );
    }

    #[test]
    fn cell_contents_add_their_kinds() {
        use kind::*;
        let columns = ColumnDef {
            column_count: 2,
            ..Default::default()
        };
        let mut inner = table();
        inner.common.treat_as_char = true;
        let mut deep = table();
        deep.cells[0].paragraphs[0]
            .controls
            .push(Control::Table(Box::new(with(Control::ColumnDef(
                columns.clone(),
            )))));
        let mut squeeze = table();
        squeeze.cells[1].line_wrap = 1;
        let mut vertical = table();
        vertical.cells[1].text_direction = 1;
        let cases = [
            (with(picture(true, false)), "inline_object", INLINE_OBJECT),
            (with(picture(false, true)), "float_object", NESTED),
            (with(picture(false, false)), "escaped_object", SPECIAL_CELL),
            (
                with(Control::Table(Box::new(inner))),
                "nested_table",
                NESTED,
            ),
            (
                with(Control::Footnote(Default::default())),
                "cell_note",
                SPECIAL_CELL,
            ),
            (
                with(Control::ColumnDef(columns)),
                "cell_columns",
                SPECIAL_CELL,
            ),
            (
                with(Control::ColumnDef(ColumnDef::default())),
                "kind_off",
                0,
            ),
            (deep, "cell_columns", NESTED | SPECIAL_CELL),
            (squeeze, "squeeze_cell", SPECIAL_CELL),
            (vertical, "vertical_cell", SPECIAL_CELL),
        ];
        for (index, (t, off, on)) in cases.into_iter().enumerate() {
            assert_eq!(look(&t, body), (off, ANCHOR_TEXT | on), "{index}");
        }
        let mut shell = Table {
            row_count: 1,
            col_count: 1,
            cells: vec![cell(0, 0, 1, 1)],
            ..table()
        };
        shell.cells[0].paragraphs[0]
            .controls
            .push(Control::Table(Box::new(table())));
        assert_eq!(look(&shell, body), ("wrapper", ANCHOR_TEXT | NESTED));
    }

    #[test]
    fn one_missing_kind_keeps_the_whole_table_old_and_names_the_last_to_go() {
        let t = with(picture(true, true));
        let host = host(&t);
        let at = |mask| decide(&host, 0, &t, body(mask));
        assert_eq!(
            at(kind::ANCHOR_TEXT),
            TableRoute::Legacy(reason("inline_object"))
        );
        assert_eq!(
            at(kind::INLINE_OBJECT),
            TableRoute::Legacy(reason("kind_off"))
        );
        let both = kind::ANCHOR_TEXT | kind::INLINE_OBJECT;
        assert_eq!(at(both), TableRoute::Record(both));
    }

    #[test]
    fn broken_grids_and_deep_nesting_are_never_taken() {
        let mut short = table();
        short.cells.pop();
        let mut middle = table();
        middle.cells.remove(1);
        let mut double = table();
        double.cells[3] = cell(1, 0, 1, 1);
        let mut out = table();
        out.cells[3] = cell(1, 1, 1, 2);
        let mut merged = table();
        merged.cells = vec![cell(0, 0, 2, 1), cell(0, 1, 1, 1), cell(1, 1, 1, 1)];
        assert_eq!(look(&short, body), ("short_row", 0));
        assert_eq!(look(&middle, body), ("short_row", 0));
        assert_eq!(look(&double, body), ("overlap", 0));
        assert_eq!(look(&out, body), ("grid", 0));
        assert_eq!(look(&merged, body), ("kind_off", kind::ANCHOR_TEXT));
        let nest =
            |levels: usize| (0..levels).fold(table(), |t, _| with(Control::Table(Box::new(t))));
        assert_eq!(
            look(&nest(MAX_DEPTH), body),
            ("nested_table", kind::ANCHOR_TEXT | kind::NESTED)
        );
        assert_eq!(look(&nest(MAX_DEPTH + 1), body), ("depth", 0));
    }

    #[test]
    fn stored_lines_and_edit_marks_do_not_move_a_table() {
        let t = table();
        let before = survey(&host(&t), 0, &t, body(ALL));
        let mut edited = t.clone();
        for cell in &mut edited.cells {
            cell.dirty_flag = true;
            cell.paragraphs[0].line_segs = vec![LineSeg {
                vertical_pos: 77,
                ..Default::default()
            }];
            cell.paragraphs[0].interactive_format_dirty = true;
        }
        let mut host = host(&edited);
        host.line_segs = vec![LineSeg::default()];
        assert_eq!(survey(&host, 0, &edited, body(ALL)), before);
    }

    #[test]
    fn tallies_add_up_by_name() {
        reset_tallies();
        tally("late_halt");
        tally("late_halt");
        assert_eq!(tallies().iter().map(|(_, n)| n).sum::<u64>(), 2);
        assert!(tallies().contains(&("late_halt", 2)));
        reset_tallies();
        assert!(tallies().iter().all(|(_, n)| *n == 0));
    }

    /// 측정이 정한 길이 성질로 물은 길과 다르면 드러난다. 칸을 짜 봐야 아는 까닭으로 물러난 것과 옛 길끼리의 까닭 차이는 다름이 아니다.
    #[test]
    fn measured_routes_are_compared_table_by_table() {
        let old = |name| TableRoute::Legacy(reason(name));
        let mut routes = MeasuredRoutes::default();
        routes.compare(old("side_wrap"), Some(old("kind_off")));
        routes.compare(TableRoute::Record(1), Some(TableRoute::Record(1)));
        routes.compare(TableRoute::Record(1), Some(old("line_unfit")));
        routes.compare(TableRoute::Record(1), Some(old("list.stalled")));
        assert_eq!((routes.compared, routes.record, routes.split), (4, 1, 0));
        assert_eq!(routes.refused.iter().collect::<Vec<_>>(), [(&"line_unfit", &1), (&"list.stalled", &1)]);
        routes.compare(TableRoute::Record(1), Some(old("kind_off")));
        routes.compare(old("kind_off"), Some(TableRoute::Record(1)));
        routes.compare(TableRoute::Record(1), Some(TableRoute::Record(3)));
        routes.compare(TableRoute::Record(1), None);
        assert_eq!((routes.compared, routes.missing, routes.split), (7, 1, 3));
    }

    /// 진단이 세는 동안의 셈은 제품의 셈에 섞이지 않고, 도중에 빠져나가도 제품의 셈이 돌아온다.
    /// 문단이 없는 칸과, 칸 수에 견줘 행·열만 큰 표는 어떤 종류를 켜도 받지 않는다. 칸이 그만큼 있는 큰 표와 작은 격자는 받는다.
    #[test]
    fn empty_cells_and_grids_without_cells_are_never_taken() {
        let mut t = table();
        t.common.treat_as_char = true;
        t.cells[3].paragraphs.clear();
        assert_eq!(look(&t, body), ("empty_cell", 0));
        let whole = |rows: u16, cols: u16| {
            let mut t = table();
            t.common.treat_as_char = true;
            (t.row_count, t.col_count) = (rows, cols);
            t.cells = vec![cell(0, 0, rows, cols)];
            t
        };
        assert_eq!(look(&whole(3_000, 3_000), body), ("grid_size", 0));
        assert_eq!(look(&whole(129, 128), body), ("grid_size", 0));
        assert_eq!(look(&whole(128, 128), body), ("kind_off", kind::INLINE_TEXT));
        let mut full = whole(300, 100);
        full.cells = (0..30_000).map(|at| cell(at / 100, at % 100, 1, 1)).collect();
        assert_eq!(look(&full, body), ("kind_off", kind::INLINE_TEXT));
    }

    /// 글자처럼 놓인 본문 표는 문단을 혼자 쓸 때만 새 길이 받는다. 구역·단 정의 같은 줄에 안 보이는 부호는 함께 있어도 된다. 칸 안의 표에는 묻지 않는다.
    #[test]
    fn an_inline_body_table_sharing_its_paragraph_stays_on_the_old_route() {
        let mut t = table();
        t.common.treat_as_char = true;
        let ask = |text: &str, others: Vec<Control>, site: TableSite| {
            let controls = [vec![Control::Table(Box::new(t.clone()))], others].concat();
            let host = Paragraph { text: text.into(), controls, ..Default::default() };
            match decide(&host, 0, &t, RouteScope { site, ..body(ALL) }) {
                TableRoute::Record(_) => "record",
                TableRoute::Legacy(reason) => reason.name(),
            }
        };
        let column = || Control::ColumnDef(Default::default());
        assert_eq!(ask("", vec![], TableSite::Body), "record");
        assert_eq!(ask("\u{FFFC}", vec![column()], TableSite::Body), "record");
        assert_eq!(ask("가", vec![], TableSite::Body), "shared_paragraph");
        assert_eq!(ask("", vec![Control::Table(Box::new(t.clone()))], TableSite::Body), "shared_paragraph");
        assert_eq!(ask("", vec![picture(true, true)], TableSite::Body), "shared_paragraph");
        // 떠 있는 개체도 같은 문단이면 받지 않는다.
        assert_eq!(ask("", vec![picture(false, true)], TableSite::Body), "shared_paragraph");
        assert_eq!(ask("가", vec![], TableSite::Caption), "record");
    }

    /// 캡션 안의 표도 칸 안의 표와 같은 물음을 지난다: 새 길이 못 짜거나 못 그리는 것이 있으면 바깥 표째 옛 길이다. 글만 든 표와 캡션에 바로 놓인 개체는
    /// 새 길에 남는다.
    #[test]
    fn tables_in_a_caption_are_asked_like_tables_in_a_cell() {
        let captioned = |controls: Vec<Control>| {
            let mut t = table();
            t.common.treat_as_char = true;
            let paragraphs = vec![Paragraph { controls, ..Default::default() }];
            t.caption = Some(crate::model::shape::Caption { paragraphs, ..Default::default() });
            t
        };
        let inside = |change: &dyn Fn(&mut Table)| {
            let mut inner = table();
            inner.common.treat_as_char = true;
            change(&mut inner);
            captioned(vec![Control::Table(Box::new(inner))])
        };
        let route = |t: &Table| decide(&host(t), 0, t, body(kind::INLINE_TEXT));
        let old = |name| TableRoute::Legacy(reason(name));
        assert_eq!(route(&inside(&|_| ())), TableRoute::Record(kind::INLINE_TEXT));
        for tac in [true, false] {
            assert_eq!(route(&captioned(vec![picture(tac, true)])), TableRoute::Record(kind::INLINE_TEXT));
        }
        // 본문이 놓는 '자리 차지' 개체만 옛 길이다: 쪽 영역 제한을 껐거나 쪽·종이 기준. '어울림'과 문단 기준·제한 켬은 새 길에 남는다.
        for wrap in [TextWrap::TopAndBottom, TextWrap::Square] {
            for (rel, flow) in [(VertRelTo::Para, true), (VertRelTo::Para, false), (VertRelTo::Page, true), (VertRelTo::Paper, true)] {
                let mut p = Picture::default();
                (p.common.vert_rel_to, p.common.flow_with_text, p.common.text_wrap) = (rel, flow, wrap);
                let mut t = table();
                t.common = p.common.clone();
                for control in [Control::Picture(Box::new(p)), Control::Table(Box::new(t))] {
                    let taken = wrap != TextWrap::TopAndBottom || (rel == VertRelTo::Para && flow);
                    let want = if taken { TableRoute::Record(kind::INLINE_TEXT) } else { old("escaped_object") };
                    assert_eq!(route(&captioned(vec![control])), want, "{wrap:?} {rel:?} {flow}");
                }
            }
        }
        assert_eq!(route(&inside(&|t| t.col_count = 65_535)), old("grid_size"));
        assert_eq!(route(&inside(&|t| t.cells[1].paragraphs.clear())), old("empty_cell"));
        assert_eq!(route(&inside(&|t| t.cells[1].text_direction = 1)), old("vertical_cell"));
        assert_eq!(route(&inside(&|t| t.cells[0].paragraphs[0].controls.push(picture(true, true)))), old("inline_object"));
        assert_eq!(route(&inside(&|t| t.cells[0].paragraphs[0].controls.push(picture(false, true)))), old("float_object"));
        let deep = inside(&|t| t.cells[0].paragraphs[0].controls.push(Control::Table(Box::new(table()))));
        assert_eq!(route(&deep), old("nested_table"));
        // 캡션 안 표의 캡션도 본다.
        let twice = captioned(vec![Control::Table(Box::new(inside(&|t| t.cells[1].text_direction = 1)))]);
        assert_eq!(route(&twice), old("vertical_cell"));
    }

    #[test]
    fn a_diagnosis_counts_apart_from_the_product() {
        reset_tallies();
        tally("late_halt");
        let own = std::panic::catch_unwind(|| {
            let _own = OwnTallies::begin();
            assert!(tallies().iter().all(|(_, n)| *n == 0));
            tally("late_halt");
            tally("list.stalled");
            assert!(tallies().contains(&("list.stalled", 1)));
            panic!("도중에 끝남");
        });
        assert!(own.is_err());
        assert!(tallies().contains(&("late_halt", 1)) && tallies().contains(&("list.stalled", 0)));
        reset_tallies();
    }

    /// 순수 함수의 멈춤은 제 이름으로 남고, 0 이어야 하는 셈이 오른다.
    #[test]
    fn a_halt_keeps_its_name_and_is_counted() {
        reset_tallies();
        for halt in Halt::ALL {
            assert_eq!(halted(halt).name(), halt.0);
            assert!(tallies().contains(&(halt.0, 1)), "{}", halt.0);
        }
        // 줄 층이 못 받는 문단은 까닭일 뿐 셈이 아니다.
        assert_eq!(halted(Halt("line_unfit")).name(), "line_unfit");
        assert_eq!(
            tallies().iter().map(|(_, n)| n).sum::<u64>(),
            Halt::ALL.len() as u64
        );
        reset_tallies();
    }
}
