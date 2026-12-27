//! [hwpx-cowork] 2026-12-23 새 표 길의 그리기 — 표 조각 기록(`TablePieceRecord`)만 읽는다.
//!
//! 한/글 2022 의 그리기는 조판이 놓은 행 기록과 칸 조각을 읽기만 한다. 여기서도 행 높이·줄 나눔·줄 자리·칸 조각을
//! 다시 셈하지 않는다. 통째 표와 나뉜 표가 한 길이고, 조각마다 정렬·변·자르기 규칙이 같다. 캡션도 같은 문단 목록 그리기를 쓴다. 칸 안 개체와
//! 표의 길은 아직 켜지 않는다(종류 4·5). 셈을 남기는 이름은 `note` 에 있다.
//!
//! 글자처럼 표는 `layout_table` 들머리에서, 쪽에 놓인 떠 있는 표는 단 항목(`placed`)에서 이리로 온다.
#![allow(dead_code)]

mod body_objects;
mod body_placed;
mod borders;
mod caption;
mod cell;
mod floats;
pub(in crate::renderer::layout) mod list;
mod objects;
mod own_table;
mod placed;
pub(super) mod text_box;
#[cfg(test)]
mod note_tests;
#[cfg(test)]
mod tests;

pub(super) use list::{align_runs_to, mark_guide, RecordLines};
pub(super) use objects::Seat;
pub(super) use own_table::OwnAt;

use super::*;
use crate::renderer::list_layout::{tally, ListPiece, SeatScope, TablePieceRecord, WholeTable};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

/// 표 조각을 그릴 때 기록 밖에서 오는 것.
pub(super) struct PieceHost<'a> {
    pub section: usize,
    /// 표를 품은 문단과 조판 부호. 칸 안 표면 그 칸의 문단이다.
    pub at: Option<(usize, usize)>,
    /// 칸 안 표의 전체 경로. 본문 최상위 표는 `None`.
    pub cell_ctx: Option<CellContext>,
    /// 구역 스타일. 목록 스타일(`for_lists`)을 넘기면 그대로 쓰고, 본문 스타일을 넘기면 여기서 바꾼다 — 줄을 끊은 글꼴로 그려야 한다.
    pub styles: &'a ResolvedStyleSet,
    pub bins: &'a [BinDataContent],
    pub outline_numbering_id: u16,
    /// 표가 본문 단의 맨 위에 붙었으면 그 y(겹선이 단 자르기에 반쯤 잘리지 않게 한다).
    pub body_top: Option<f64>,
    /// 변을 그린 뒤 표 마디에 더 그릴 것(글자처럼 표의 글자 테두리). 부르는 쪽이 준다.
    pub decorate: Option<&'a dyn Fn(&mut PageLayoutContext, &mut RenderNode, BoundingBox)>,
    /// [hwpx-cowork] 2026-12-27 본문 단과, 표를 품은 본문 문단의 위끝(쪽 px). 칸 안에 들었어도 본문이 놓는 개체의 기준이다 — 안쪽 표로 그대로 물려준다.
    pub anchor: Option<(LayoutRect, f64)>,
    /// [hwpx-cowork] 2026-12-26 글상자 안 목록을 그리는 중이면 그 글상자. 표 마디의 주소가 옛 글상자 그리기의 약속을 따른다.
    pub boxed: Option<text_box::Boxed>,
}
impl PieceHost<'_> {
    /// 표 마디에 적는 (문단, 부호, 칸 경로). 본문과 칸의 표는 제 문단과 저까지의 경로를, 글상자 안의 표는 본문 문단과 저를 품은 문단까지의 경로를 적는다(`layout_embedded_table`).
    fn table_address(&self) -> (Option<usize>, Option<usize>, Option<CellContext>) {
        let (para, control) = self.at.unzip();
        match (&self.cell_ctx, self.boxed) {
            (Some(ctx), Some(_)) => {
                let mut outer = ctx.clone();
                outer.path.pop();
                (Some(ctx.parent_para_index), control, (!outer.path.is_empty()).then_some(outer))
            }
            _ => (para, control, self.cell_ctx.clone()),
        }
    }
}

/// 조각의 틀과 캡션 — `frame` 과 `caption` 은 같은 축이다(통째 표는 차지 상자, 쪽에 놓인 조각은 쪽).
pub(super) struct PieceAt<'a> {
    pub frame: (i32, i32),
    pub caption: Option<[i32; 4]>,
    pub list: Option<&'a ListPiece>,
}

/// 글자처럼 표를 놓는 줄 쪽 값. `inline_x` 가 없으면 줄이 x 를 정하지 않은 부름이라 문단 정렬로 셈한다.
pub(super) struct WholeAt<'a> {
    pub area: &'a LayoutRect,
    /// 받은 자리의 위끝 — 바깥 위 여백을 이미 더한 값이다.
    pub y: f64,
    /// 받은 자리의 왼쪽 끝 — 바깥 왼 여백을 이미 더한 값이다.
    pub inline_x: Option<f64>,
    /// 조판이 확정한 자리(표 왼쪽 끝, 위 캡션까지 든 위끝). 있으면 그 자리에 그린다 — 앞의 떠 있는 표 아래로 밀린 줄이 이렇게 온다. 뒤 글은 그래도 `y`
    /// 에서 잇는다(옛 그리기의 약속).
    pub resolved: Option<(Option<f64>, f64)>,
    pub align: Alignment,
    pub host_margins: (f64, f64),
}

/// 본문 단을 그리는 동안만 있는, 구역의 본문 최상위 표마다의 길.
pub(super) struct BodyTables {
    section: usize,
    tables: HashMap<(usize, usize), Option<Arc<WholeTable>>>,
    /// 목록 스타일. 본문과 다른 글꼴을 고르는 문서에만 있다(구역마다 한 번 만든다).
    lists: Option<Arc<ResolvedStyleSet>>,
    /// 쪽을 그리는 중이 아니라 높이만 재려고 지어 보는 단이다 — 그린 표로 세지 않는다.
    trial: bool,
}

/// 본문 표의 기록을 물은 답.
pub(super) enum BodyTable {
    /// 본문 단을 그리는 중이 아니거나 그 표가 옛 길이다.
    Old,
    Whole(Arc<WholeTable>),
    /// 새 길인데 통째 기록이 없다 — 쪽에서 나뉘는 표면 쪽 기록에서 찾아야 하는데 그 자리로 오지 않았다.
    Missing,
}

/// 목록 스타일 — 구역이 함께 쓰는 것이거나 이번에 만든 것(본문 스타일이 목록과 같으면 빌린 것).
enum ListStyles<'a> {
    Shared(Arc<ResolvedStyleSet>),
    Own(std::borrow::Cow<'a, ResolvedStyleSet>),
}
impl std::ops::Deref for ListStyles<'_> {
    type Target = ResolvedStyleSet;
    fn deref(&self) -> &ResolvedStyleSet {
        match self {
            Self::Shared(lists) => lists,
            Self::Own(own) => own,
        }
    }
}

/// 그리기 상태를 바꾼 동안의 표지. 사라질 때 앞 상태로 되돌린다.
pub(super) struct BodyTablesScope<'a> {
    slot: &'a RefCell<Option<Arc<BodyTables>>>,
    before: Option<Arc<BodyTables>>,
    /// 본문 표에 얹은 크기. 상태와 함께 사라진다.
    #[allow(dead_code)]
    seats: Option<SeatScope<'a>>,
}
impl Drop for BodyTablesScope<'_> {
    fn drop(&mut self) {
        *self.slot.borrow_mut() = self.before.take();
    }
}

thread_local! {
    /// 새 그리기가 실제로 그린 본문 최상위 표(문서, 구역, 문단, 조판 부호). 여러 쪽·여러 번 그려도 하나다.
    static PAINTED: RefCell<HashSet<(u64, usize, usize, usize)>> = RefCell::default();
    static NOTES: RefCell<BTreeMap<&'static str, u64>> = const { RefCell::new(BTreeMap::new()) };
    /// [hwpx-cowork] 2026-12-26 새 고리로 그린 글상자(문서, 구역, 주소)와 거기 바로 든 표의 수.
    static BOXES: RefCell<HashMap<(u64, usize, String), usize>> = RefCell::default();
}
/// `tableRouteStats.painted` — 문서 `doc`(`DocumentCore::split_cell_doc_id`)에서 새 그리기가 그린 서로 다른 본문 최상위 표의 수.
pub(crate) fn painted_tables(doc: u64) -> usize {
    PAINTED.with_borrow(|painted| painted.iter().filter(|at| at.0 == doc).count())
}
/// 그리기가 기록만으로 한/글과 같게 못 그린 자리의 이름과 수. 0 이어야 하는 셈이 아니라, 남은 다름을 세는 것이다.
///
/// `line_split` 구성한 줄 수 ≠ 기록의 줄 수 · `guide_lost` 적힌 안내 글을 글 조각에서 못 찾음 · `guide_hidden` 한/글이 폭을 안 준 안내 글 ·
/// `objects` 아직 안 그리는 개체 · `caption` 옛 그리기로 그린 캡션(줄 층이 못 지었거나 떠 있는 개체가 든 것) · `vertical_cell` 세로쓰기 칸의 글 · `b10_fill` 앞뒤 조각을 더한 상자로
/// 칠해야 하는 배경 · `overlap_width` 조판과 폭이 다르게 놓인 글자 겹침 ·
/// `line_width` 새로 지은 줄인데 그린 글이 줄 상자를 1px 넘게 벗어남.
pub(super) fn note(name: &'static str) {
    NOTES.with_borrow_mut(|notes| *notes.entry(name).or_default() += 1);
}

impl LayoutEngine {
    // ── 본문 단의 상태 ───────────────────────────────────────────
    /// 본문 단을 그리기 시작한다. 새 길이 꺼져 있으면 상태를 만들지 않는다 — 아무 자리도 묻지 않고 옛 길로 간다. 사는 동안 새 길 표에는 줄에 앉힐
    /// 크기가 얹혀 있다(`Table::seat_height`).
    ///
    /// 머리말·각주·글상자·칸 안의 표도 (문단, 부호) 번호로 불리므로, 그 목록에 들어갈 때는 [`Self::leave_body_tables`] 로 꺼야 본문의 같은
    /// 번호 표의 기록을 집지 않는다. `trial` 이면 높이만 재려고 지어 보는 단이다.
    pub(super) fn enter_body_tables<'a>(
        &'a self,
        section: usize,
        paragraphs: &'a [Paragraph],
        measured: &[MeasuredTable],
        styles: &ResolvedStyleSet,
        trial: bool,
    ) -> BodyTablesScope<'a> {
        let kept = self.body_tables.borrow().clone().filter(|now| now.section == section);
        let tables = (!measured.is_empty()).then(|| {
            let lists = match kept.and_then(|now| now.lists.clone()) {
                Some(lists) => Some(lists),
                None => match styles.for_lists() {
                    std::borrow::Cow::Borrowed(_) => None,
                    std::borrow::Cow::Owned(lists) => Some(Arc::new(lists)),
                },
            };
            let tables = measured
                .iter()
                .map(|t| ((t.para_index, t.control_index), t.whole.clone()))
                .collect();
            Arc::new(BodyTables { section, tables, lists, trial })
        });
        let mut scope = self.swap_body_tables(tables);
        scope.seats = Some(SeatScope::from_measured(paragraphs, measured));
        scope
    }

    /// 본문이 아닌 목록(머리말·꼬리말·바탕쪽·각주·글상자·캡션·칸)을 그리는 동안 본문 표의 기록을 못 보게 한다.
    pub(super) fn leave_body_tables(&self) -> BodyTablesScope<'_> {
        self.swap_body_tables(None)
    }

    fn swap_body_tables(&self, next: Option<Arc<BodyTables>>) -> BodyTablesScope<'_> {
        let before = std::mem::replace(&mut *self.body_tables.borrow_mut(), next);
        BodyTablesScope { slot: &self.body_tables, before, seats: None }
    }

    /// 본문 최상위 표의 통째 기록. 새 길인데 기록이 없거나 본문 표가 측정에 없으면 `record_missing` 을 센다. 미주 문단은 본문 문단 뒤의 번호를 받아
    /// 본문 단에 그려지지만 본문 표가 아니다.
    pub(super) fn body_table(&self, section: usize, at: (usize, usize)) -> BodyTable {
        let state = self.body_tables.borrow();
        let Some(state) = state.as_ref() else {
            return BodyTable::Old;
        };
        // 미주의 가상 문단은 줄 고리가 놓은 것만 기록이 있다(`notes/endnotes/flow_table.rs`).
        if self.is_endnote_virtual_para(at.0) && !state.tables.contains_key(&at) {
            return BodyTable::Old;
        }
        match state.tables.get(&at).filter(|_| state.section == section) {
            Some(Some(whole)) => BodyTable::Whole(whole.clone()),
            Some(None) | None => {
                tally("record_missing");
                BodyTable::Missing
            }
        }
    }

    /// 줄을 끊은 목록 스타일. 본문 단에서는 구역이 만들어 둔 것을 함께 쓰고, 없으면 만든다. 본문 표의 상태를 끄기 전에 부른다.
    fn list_styles<'a>(&self, styles: &'a ResolvedStyleSet) -> ListStyles<'a> {
        let shared = || self.body_tables.borrow().as_ref()?.lists.clone();
        match styles.list_char_styles.as_ref().and_then(|_| shared()) {
            Some(lists) => ListStyles::Shared(lists),
            None => ListStyles::Own(styles.for_lists()),
        }
    }

    // ── 표 ──────────────────────────────────────────────────────
    /// 줄에 앉은 본문 글자처럼 표를 그리고, 부르는 쪽이 뒤 글을 이어 가는 y(표와 아래 캡션의 아래끝, 바깥 아래 여백은 뺌)를 돌려준다. 옛 길로 가야
    /// 하면 `None` 이고, 그때는 마디 번호를 하나도 쓰지 않는다(꺼진 결과의 마디 번호가 밀리지 않게).
    pub(super) fn paint_body_table(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        table: &crate::model::table::Table,
        host: &PieceHost<'_>,
        at: &WholeAt<'_>,
    ) -> Option<f64> {
        if host.cell_ctx.is_some() || !table.common.treat_as_char {
            return None;
        }
        let BodyTable::Whole(whole) = self.body_table(host.section, host.at?) else {
            return None;
        };
        // [hwpx-cowork] 2026-12-24 앞 표의 기록이면 옛 길로 그린다. 얹힌 크기도 앞 표의 것이라 옛 길이 스스로 재게 걷는다.
        if !whole.fits(table) {
            tally("record_stale");
            table.seat.swap(0);
            return None;
        }
        // 본문의 새 길 표에는 크기가 얹혀 있다. 번호만 같고 얹힌 것이 없으면 본문 표가 아니다 — 상태를 끄지 않은 목록에서 온 것이라 센다.
        if table.seat.get().is_none() {
            tally("record_missing");
            return None;
        }
        let origin = self.whole_origin(table, &whole, at);
        let made = &whole.table;
        let piece = PieceAt { frame: made.frame, caption: made.caption, list: made.caption_list.as_deref() };
        self.paint_piece_with_caption(tree, parent, table, &made.record, &piece, origin, host);
        let moved = at.resolved.map_or(0.0, |(_, top)| top - at.y);
        Some(origin.1 - moved + self.px(whole.table.record.piece.h + bottom_caption(table, &whole)))
    }

    /// 통째 표의 틀 왼쪽 위. 기록의 틀(`frame`)은 차지 상자 기준이라 바깥 여백이 들어 있고, 부르는 쪽이 준 자리에도 들어 있다 — 한 번만 넣으면
    /// 왼·위 캡션 몫만 남는다.
    fn whole_origin(
        &self,
        table: &crate::model::table::Table,
        whole: &WholeTable,
        at: &WholeAt<'_>,
    ) -> (f64, f64) {
        let frame = whole.table.frame;
        let left = frame.0 - i32::from(table.outer_margin_left).max(0);
        let top = frame.1 - i32::from(table.outer_margin_top).max(0);
        let paper = self.current_paper_width.get();
        // 줄이 x 를 주지 않은 부름은 표 스스로 문단 정렬·여백으로 자리를 정한다(옛 그리기와 같은 함수).
        let x = at.resolved.and_then(|(left, _)| left).unwrap_or_else(|| {
            self.compute_table_x_position(
                table,
                self.px(whole.table.record.piece.w),
                at.area,
                0,
                at.align,
                at.host_margins.0,
                at.host_margins.1,
                at.inline_x,
                false,
                (paper > 0.0).then_some(paper),
            )
        });
        (x + self.px(left), at.resolved.map_or(at.y, |(_, top)| top) + self.px(top))
    }

    /// 쪽에 놓인 표 조각 하나. 자리는 쪽 나눔이 정해 두었다. `column` = 단의 왼쪽 위(쪽 px).
    pub(super) fn paint_placed_piece(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        table: &crate::model::table::Table,
        piece: &PlacedPiece,
        column: (f64, f64),
        host: &PieceHost<'_>,
    ) {
        let origin = (column.0 + self.px(piece.frame.0), column.1 + self.px(piece.frame.1));
        let at = PieceAt { frame: piece.frame, caption: piece.caption, list: piece.caption_list.as_deref() };
        self.paint_piece_with_caption(tree, parent, table, &piece.record, &at, origin, host);
    }

    /// 표 조각과 그 조각이 그리는 캡션. 캡션은 표 마디의 형제로 표 뒤에 놓인다. `origin` = 표 틀 왼쪽 위(쪽 px).
    #[allow(clippy::too_many_arguments)]
    fn paint_piece_with_caption(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        table: &crate::model::table::Table,
        record: &TablePieceRecord,
        at: &PieceAt<'_>,
        origin: (f64, f64),
        host: &PieceHost<'_>,
    ) {
        self.paint_table_piece(tree, parent, table, record, origin, host);
        let size = (record.piece.w, record.piece.h);
        self.paint_caption(tree, parent, table, at, size, origin, host);
    }

    /// 표 조각 하나. `origin` = 표 틀 왼쪽 위(쪽 px). 표 마디의 직계 자식이 칸 마디이고, 차례는 표 배경 → 셀 영역 배경 → 제목 띠와 이 조각의 칸들 →
    /// 셀 영역 대각선 → 변이다. 캡션은 표 마디의 형제라 여기서 그리지 않는다.
    pub(super) fn paint_table_piece(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        table: &crate::model::table::Table,
        record: &TablePieceRecord,
        origin: (f64, f64),
        host: &PieceHost<'_>,
    ) {
        let styles = &*self.list_styles(host.styles);
        let piece = &record.piece;
        let bounds = BoundingBox::new(origin.0, origin.1, self.px(piece.w), self.px(piece.h));
        let (para_index, control_index, cell_context) = host.table_address();
        let mut node = RenderNode::new(
            tree.next_id(),
            RenderNodeType::Table(TableNode {
                row_count: table.row_count,
                col_count: table.col_count,
                border_fill_id: table.border_fill_id,
                section_index: Some(host.section),
                para_index,
                control_index,
                cell_context,
            }),
            bounds,
        );
        Self::publish_table_paint_layer(table, &mut node);

        let fill = border_style(styles, table.border_fill_id);
        if piece.k > 0 || piece.more {
            note_split_fill(fill);
        }
        self.render_cell_background(
            tree, &mut node, fill, bounds.x, bounds.y, bounds.width, bounds.height, host.bins,
        );
        let grid = borders::Grid::new(table, record);
        let zones = self.paint_zone_fills(tree, &mut node, table, &grid, origin, styles, host);

        let (trial, in_body) = self.body_tables.borrow().as_ref().map_or((false, false), |state| (state.trial, state.section == host.section));
        // 칸 안에 들어가면 본문 표의 기록을 못 보게 한다.
        let _cells = self.leave_body_tables();
        let header = record.header.as_deref().filter(|_| grid.header_rows > 0);
        for part in header.into_iter().chain([record]) {
            self.paint_cells(tree, &mut node, table, part, origin, styles, host, &zones);
        }
        node.children.extend(zones.diagonals);
        self.paint_edges(tree, &mut node, table, &grid, origin, styles, host);
        self.paint_body_placed_objects(tree, &mut node, table, record, styles, host);
        if let Some(decorate) = host.decorate {
            decorate(tree, &mut node, bounds);
        }
        parent.children.push(node);

        if let (Some(at), None, false, true) = (host.at, host.cell_ctx.as_ref(), trial, in_body) {
            let doc = SPLIT_CELL_CURRENT_DOC.with(|doc| doc.get());
            PAINTED.with_borrow_mut(|painted| painted.insert((doc, host.section, at.0, at.1)));
        }
    }

    fn px(&self, hu: i32) -> f64 {
        hwpunit_to_px(hu, self.dpi)
    }
}

/// 아래 캡션이 표 아래끝에서 더 차지하는 높이(간격 포함). 위 캡션은 원점에 이미 들었고 옆 캡션은 높이에 들지 않는다.
fn bottom_caption(table: &crate::model::table::Table, whole: &WholeTable) -> i32 {
    let below = table.caption.as_ref().is_some_and(|c| c.direction == CaptionDirection::Bottom);
    let bottom = whole.table.frame.1 + whole.table.record.piece.h;
    whole.table.caption.filter(|_| below).map_or(0, |caption| caption[1] + caption[3] - bottom)
}

fn border_style(
    styles: &ResolvedStyleSet,
    id: u16,
) -> Option<&crate::renderer::style_resolver::ResolvedBorderStyle> {
    usize::from(id).checked_sub(1).and_then(|index| styles.border_styles.get(index))
}

/// 분리선을 켠 나뉜 표의 그러데이션·그림 배경은 한/글이 앞뒤 조각을 더한 온 상자에 맞춰 칠한다. 앞 쪽은 뒤 조각의 높이를 모르므로 조각 상자로 칠하고
/// 센다(단색은 차이가 없다).
fn note_split_fill(style: Option<&crate::renderer::style_resolver::ResolvedBorderStyle>) {
    if style.is_some_and(|s| s.gradient.is_some() || s.image_fill.is_some()) {
        note("b10_fill");
    }
}

#[cfg(test)]
pub(crate) fn paint_notes() -> BTreeMap<&'static str, u64> {
    NOTES.with_borrow(Clone::clone)
}
