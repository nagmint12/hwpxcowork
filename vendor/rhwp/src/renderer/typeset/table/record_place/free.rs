//! [hwpx-cowork] 2026-12-25 6종 표(어울림·본문 제한 끔·쪽/종이 기준·다단)를 쪽에 놓고, 그 문단의 줄을 줄 고리로 짓는다.
//!
//! 2·3종(문단 기준 자리차지·본문 제한·1단)은 표를 모두 놓은 뒤 줄을 한 번에 지어도 답이 같다. 6종은 그렇지 않다: 어울림은 줄을 옆으로 깎아 글 나눔이 바뀌고, 앵커가
//! 든 줄이 다음 쪽으로 가면 표도 그 쪽의 줄에 기댄다. 그래서 줄마다 '짓기 → 그 줄의 표 놓기 → 다시 깎기 → 들어가는가'를 돈다.
//!
//! 규칙은 한/글 2022 실측이다(공개 문서의 6종 표 105개와 시험지 `t1_side`~`t5_rest` 105사례, `runs/s10/rules/`). 자리와 한도는 모두 단 위끝 기준 정수 HU 다.
//! - 제한 표(문단 기준 + 본문 제한)만 앞 개체를 피해 내려가고, 단에 드는지 보고, 문단째 물릴 때 함께 거둔다. 못 들면 다음 단.
//! - 자유 표(제한 끔·쪽/종이 기준)는 정한 자리에 그대로 선다. 앞 글을 침범하면 그 쪽을 처음부터 다시 조판하거나(표는 처음 자리에 남는다) 다음 쪽으로 간다.
use super::*;
use crate::model::shape::{CommonObjAttr, TextFlow, TextWrap, VertRelTo};
use crate::renderer::float_placement::{effective_horz_align, effective_vert_align, signed_hwpunit, ObjectPlacementFrame};
use crate::renderer::inline_flow::record_rows::{self, RowsFrom, RowsSite};
use crate::renderer::layout_frame::{FrameExclusion, FrameExclusionPolicy, COLUMN_WIDTH_QUANTUM_HWP};
use crate::renderer::object_alignment::Edge;
use crate::renderer::page_layout::LayoutRect;
use crate::renderer::page_placement_list::PlacedWrap;
use crate::renderer::typeset::inline_flow::{ row_top};
use crate::renderer::typeset::PageBandRecord;
use super::shared::shown_by_an_item;
use crate::renderer::list_layout::{layer_table, stacked_object};
use crate::renderer::typeset::state::record_queue::{KeptPiece, QueuedRecordTable, RecordMark, SeatedPiece};

/// 줄이 하나도 들지 않고 놓을 조각도 없이 단만 넘어가면 멈추는 수.
const MAX_IDLE_COLUMNS: usize = 8;

/// 본문 흐름과 떨어져 제자리에 서는 표인가 — 제한을 끈 문단 기준, 쪽·종이 기준(글자처럼·글 앞·글 뒤는 아니다).
pub(in crate::renderer::typeset) fn stays_on_page(control: &Control) -> bool {
    matches!(control, Control::Table(table) if free(&table.common) && !matches!(table.common.text_wrap, TextWrap::BehindText | TextWrap::InFrontOfText))
}

/// 글 앞·글 뒤 표인가. 놓이고 나뉘는 규칙은 다른 떠 있는 표와 같고, 줄도 다른 개체도 막지 않는 것만 다르다(한/글 2022 시험지 `b5_over`: 쪽 끝을 넘는 표는 행과 칸 글에서
/// 나뉘어 남은 조각이 다음 쪽 맨 위에 선다. 종이 기준은 용지 끝, 쪽 기준은 본문 끝에서 나뉜다).
pub(in crate::renderer::typeset) fn layered(table: &Table) -> bool {
    matches!(table.layout_text_wrap(), TextWrap::BehindText | TextWrap::InFrontOfText)
}

/// 본문 제한을 끄거나 쪽·종이에 기대는 개체인가.
pub(in crate::renderer::typeset) fn is_free(control: &Control) -> bool {
    crate::renderer::page_placement_list::control_common(control).is_some_and(free)
}

fn free(common: &CommonObjAttr) -> bool {
    !common.treat_as_char && (common.vert_rel_to != VertRelTo::Para || !common.flow_with_text)
}

pub(super) fn is_free_kind(measured: &MeasuredTable) -> bool {
    measured.seating == crate::renderer::list_layout::Seating::Free
}

/// 대기열에서 한 단에 한 조각만 놓는 표인가. 다단의 자리차지 제한 표는 2·3종처럼 마지막 조각까지 이어 놓는다 — 단 맨 위에서 이어지는 조각 옆에는 줄이 설 수 없다.
pub(in crate::renderer::typeset) fn steps_by_piece(entry: &QueuedRecordTable) -> bool {
    let limited_band = matches!(entry.own.host.controls.get(entry.control_index), Some(Control::Table(table))
        if !free(&table.common) && table.layout_text_wrap() == TextWrap::TopAndBottom);
    is_free_kind(&entry.own.measured) && !limited_band || waits_in_a_layer(entry)
}

/// 대기열의 글 앞·글 뒤 표인가 — 뒤 글은 이 표를 모른다.
pub(in crate::renderer::typeset) fn waits_in_a_layer(entry: &QueuedRecordTable) -> bool {
    matches!(entry.own.host.controls.get(entry.control_index), Some(Control::Table(table)) if layered(table))
}

/// 앵커 줄이 단에 놓인 뒤에 놓는 표 — 본문 제한을 끈 글 앞·글 뒤 표.
fn loose(it: &Float<'_>) -> bool {
    free(&it.table.common) && layered(it.table)
}

/// 한 단에서 표가 기대는 틀(HU). `x`·`y` 는 쪽 절대, 나머지는 길이다.
#[derive(Debug, Clone, Copy)]
struct Reach {
    column: (Hu, Hu),
    /// 단 폭(4HU 로 내린 값)과 단의 높이, 거기서 이미 등록된 각주를 뺀 높이.
    width: Hu,
    height: Hu,
    limit: Hu,
    body: (Hu, Hu, Hu, Hu),
    /// 종이의 (왼쪽, 위, 오른쪽, 아래).
    paper: (Hu, Hu, Hu, Hu),
    index: u16,
}

/// 개체 하나를 놓아 본 답.
pub(super) enum Seat {
    Placed,
    /// 대기열로 갔다. `with_anchor` = 앵커 줄도 함께 다음 단이다.
    Deferred { with_anchor: bool },
    /// 이 쪽을 처음부터 다시 조판한다(0x81). 요청은 이미 남겼다.
    Relayout,
}

/// 줄 고리가 짓는 문단.
pub(super) struct LoopHost<'a> {
    pub(super) para_idx: usize,
    pub(super) para: &'a Paragraph,
    pub(super) styles: &'a ResolvedStyleSet,
    pub(super) paragraphs: &'a [Paragraph],
    pub(super) composed: &'a [ComposedParagraph],
    pub(super) tables: &'a [MeasuredTable],
    pub(super) line_grid: i32,
    /// 문서가 저장 줄을 받는가.
    pub(super) stored: bool,
    pub(super) floats: Vec<Float<'a>>,
    /// 줄에 앉는 표의 차지 상자.
    pub(super) seated: Vec<crate::renderer::inline_flow::object_rows::TableBox>,
}

impl<'a> LoopHost<'a> {
    fn at(&self) -> super::lines::RowHost<'a> {
        super::lines::RowHost { para_idx: self.para_idx, para: self.para, styles: self.styles, beside_floats: !self.floats.is_empty() }
    }
}

/// 줄 하나로 물릴 때 되살릴 것.
struct RowMark {
    row: usize,
    mark: RecordMark,
    seen: Vec<bool>,
}

impl TypesetEngine {
    /// 이 문단을 줄 고리로 지을 것인가: 6종 표가 달렸거나, 앞에 놓인 6종 표 옆에서 줄을 짓거나, 3종 표의 앵커 줄이 이 단에 들지 않는다(표를 앞 줄의 쪽에 놓아 보면 '넘긴 표'가
    /// 되어 오프셋을 잃는다 — 시험지 `t1_side` anc-line2-page-tb).
    pub(super) fn loops_lines<S: Storage>(&self, st: &TypesetState, input: &TableParagraphInput<'_>, storage: &S) -> Result<bool, S::Error> {
        let TableParagraphInput { para_idx, para, styles, measured_tables, paragraphs_all, .. } = *input;
        // [hwpx-cowork] 2026-12-27 글자처럼 놓인 개체가 함께 든 문단은 그 종류와 상관없이 줄마다 짓는다 — 표를 모두 놓은 뒤 줄을 한 번에 짓는 길은 줄에 앉는 상자를 모르고, 쪽 끝에서는 표를 놓기 앞에 개체
        // 높이까지의 첫 줄이 드는지부터 물어 표를 통째로 다음 쪽으로 보냈다. 한/글은 줄을 짓고 표를 놓은 뒤 다시 깎아 드는지 본다 — 표의 첫 조각은 앞 쪽에 남는다(한/글 2022 시험지
        // `n17_pairs` Fc_30·bF_30·Fxp_30, `n2_edge` FcT_30). 자리차지 그림·도형도 줄 고리만 놓는다(`stacked.rs`).
        // 글 앞·글 뒤 글상자의 각주도 줄마다 놓는 고리만 모은다.
        if para.controls.iter().any(|control| control.is_treat_as_char_object() || stacked_object(control) || layer_table(control) || crate::renderer::list_layout::holds_notes(control)) {
            return Ok(true);
        }
        let own = |control: usize| measured_of(measured_tables, para_idx, control);
        if (0..para.controls.len()).any(|control| own(control).is_some_and(is_free_kind)) || st.beside_free_records() {
            return Ok(true);
        }
        if para.text.is_empty() {
            return Ok(false);
        }
        let grid = crate::renderer::typeset::paragraph::grid::paragraphs_line_grid(paragraphs_all);
        let Some(plan) = self.record_host_rows(st, (para_idx, para), styles, (measured_tables, grid), storage)? else { return Ok(false) };
        let before = plan.text_spacing_before.unwrap_or_else(|| styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0.0, |s| s.spacing_before));
        let fits = |row: usize| !plan.exceeds_row_budget(row_bottom(&plan, row, before, self.dpi), st.available_height(), self.dpi);
        for control in (0..para.controls.len()).filter(|control| own(*control).is_some() || layer_object(&para.controls[*control])) {
            let line = line_of_control(para, control, plan.text_rows.as_deref().unwrap_or_default(), storage)?;
            if line > 0 && fits(0) && !fits(line) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn reach(&self, st: &TypesetState, index: u16) -> Reach {
        let column = st.column_frame(index);
        let zone = self.record_px(self.record_hu(st.current_zone_y_offset));
        let height = self.record_hu(st.base_available_height() - zone);
        let width = self.record_hu(column.width);
        let (body, paper) = st.object_sheets();
        Reach {
            column: (self.record_hu(column.x), self.record_hu(column.y)),
            width: width - width.rem_euclid(COLUMN_WIDTH_QUANTUM_HWP),
            height,
            limit: self.record_hu(st.object_height()),
            body: (self.record_hu(body.x), self.record_hu(body.y), self.record_hu(body.width), self.record_hu(body.height)),
            paper: (self.record_hu(paper.x), self.record_hu(paper.y), self.record_hu(paper.x + paper.width), self.record_hu(paper.y + paper.height)),
            index,
        }
    }

    /// 차지 상자(폭 `w`, 높이 `h`)의 왼쪽 위, 단 왼쪽 위 기준. `base` = 문단 기준 표가 기대는 y, `offset` = 세로 오프셋을 쓰는가.
    fn free_corner(&self, it: Float<'_>, reach: &Reach, (w, h): (Hu, Hu), base: Hu, offset: bool) -> (Hu, Hu) {
        use crate::model::shape::HorzRelTo;
        let common = &it.table.common;
        // 셈은 본문 왼쪽 위를 0 으로 한다. 가운데의 나눗셈이 0 쪽으로 버리므로 원점이 다르면 1HU 갈린다.
        let column = (reach.column.0 - reach.body.0, reach.column.1 - reach.body.1);
        let align = |(start, end): (Hu, Hu), size: Hu, edge: Edge, off: Hu| match edge {
            Edge::Start => start + off,
            Edge::Center => (start - size + end) / 2 + off,
            Edge::End => end - off - size,
        };
        let style = it.styles.para_styles.get(usize::from(it.host.para_shape_id));
        let (left, right) = style.map_or((0, 0), |s| (self.record_hu(s.margin_left), self.record_hu(s.margin_right)));
        let across = match common.horz_rel_to {
            HorzRelTo::Paper => (reach.paper.0 - reach.body.0, reach.paper.2 - reach.body.0),
            HorzRelTo::Page => (0, reach.body.2),
            HorzRelTo::Column => (column.0, column.0 + reach.width),
            HorzRelTo::Para => (column.0 + left, column.0 + reach.width - right),
        };
        let x = align(across, w, Edge::horizontal(effective_horz_align(common.horz_align)), signed_hwpunit(common.horizontal_offset));
        let off = if offset { self.record_offset(it) } else { 0 };
        let down = |frame: (Hu, Hu)| {
            let edge = Edge::vertical(effective_vert_align(common.vert_rel_to, common.layout_vert_align()));
            align(frame, h, edge, off) - column.1
        };
        let y = match common.vert_rel_to {
            VertRelTo::Para => base + off,
            VertRelTo::Page => down((0, reach.body.3)),
            VertRelTo::Paper => down((reach.paper.1 - reach.body.1, reach.paper.3 - reach.body.1)),
        };
        (x - column.0, y)
    }

    /// 조각이 받는 높이 A. `first` = 첫 조각이 문단 기준으로 서는 y, 이어지는 조각이면 `None`.
    fn free_budget(&self, it: Float<'_>, reach: &Reach, first: Option<Hu>) -> Option<Hu> {
        let common = &it.table.common;
        if !can_split(it.table) {
            return None;
        }
        let room = match common.vert_rel_to {
            VertRelTo::Para => (if free(common) { reach.height } else { reach.limit }) - 1 - first.unwrap_or(0),
            VertRelTo::Page => reach.body.3 - 1 - first.map_or(0, |_| self.record_offset(it)),
            VertRelTo::Paper => reach.paper.3 - 1 - first.map_or(0, |_| self.record_offset(it)),
        };
        Some(room.max(0))
    }

    /// 앞 개체에 걸리면 그 아래로. 제한 표의 첫 조각만 부른다.
    fn below_earlier(&self, st: &TypesetState, it: Float<'_>, reach: &Reach, (x, y): (Hu, Hu), (w, h): (Hu, Hu)) -> Hu {
        let left = crate::renderer::px_to_hwpunit(st.column_frame(reach.index).x, self.dpi);
        let top = reach.column.1;
        let mut site = self.record_site(st, it.para_idx, 0.0);
        // [hwpx-cowork] 2026-12-26 옛 대기열이 이 단 맨 위에 먼저 놓은 개체도 앞 개체다(`run_record_pieces` 와 같다).
        site.bands.extend(st.carried_frame_bands());
        let own = PlacementCandidate::from_common(it.para_idx, it.control, &it.table.common, left + x..left + x + w, top + y..top + y + h);
        placed_before(&site, self.dpi).push_below_earlier(&own, it.styles.flow_options.require_both_overlap) - top
    }

    /// 이미 단에 실은 조각의 차지 상자만(목록에 넣을 것).
    pub(super) fn listed_box(&self, st: &TypesetState, it: Float<'_>, corner: (Hu, Hu), size: (Hu, Hu), more: bool, made: &NestedTable) -> SeatedPiece {
        let reach = self.reach(st, st.current_column);
        let mut seated = self.seated(st, it, &reach, corner, size, None, made.clone(), None);
        seated.line.more = more;
        seated
    }

    /// 놓기로 한 조각의 기록. 놓지는 않는다.
    /// 표(조각)가 줄을 막는 상자(쪽 절대 HU). `more` = 다음 조각이 남는다.
    fn taken_lines(&self, st: &TypesetState, it: Float<'_>, reach: &Reach, corner: (Hu, Hu), size: (Hu, Hu), more: bool) -> FrameExclusion {
        // 목록의 자리는 줄 짓기가 줄 위끝과 단 왼쪽을 바꾸는 식(px 를 버림한 쪽 절대 HU)과 같게 적는다(`commit_record_piece`).
        let column = st.column_frame(reach.index);
        let left = crate::renderer::px_to_hwpunit(column.x, self.dpi) + corner.0;
        let to_page = |y: Hu| crate::renderer::px_to_hwpunit(column.y + self.record_px(y) + record_rows::HAIR_PX, self.dpi);
        FrameExclusion {
            more,
            horizontal: left..left + size.0,
            vertical: to_page(corner.1)..to_page(corner.1 + size.1),
            policy: match (it.table.layout_text_wrap(), it.table.common.text_flow) {
                (TextWrap::TopAndBottom, _) => FrameExclusionPolicy::TopBottom,
                (_, TextFlow::BothSides) => FrameExclusionPolicy::BothSides,
                (_, TextFlow::LargestOnly) => FrameExclusionPolicy::LargestSide,
                (_, TextFlow::LeftOnly) => FrameExclusionPolicy::LeftSide,
                (_, TextFlow::RightOnly) => FrameExclusionPolicy::RightSide,
            },
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn seated(
        &self,
        st: &TypesetState,
        it: Float<'_>,
        reach: &Reach,
        corner: (Hu, Hu),
        size: (Hu, Hu),
        budget: Option<Hu>,
        made: NestedTable,
        next: Option<(TableCarry, Arc<QueuedInput>)>,
    ) -> SeatedPiece {
        let key = (it.para_idx, it.control);
        let shape = it.measured.whole.as_deref().map(|whole| whole.shape).unwrap_or_default();
        let mut placed = PlacedPiece::seated(made, next.as_ref().map(|next| next.0.clone()), corner, 0, budget, shape);
        // 각주는 줄 아래에서 센다. 자리차지 아래에는 줄이 없으니 그 표가 바닥이지만, 어울림은 옆에 줄이 서고 각주 자리와 겹쳐도 한/글은 각주를 그 쪽에 둔다(`review/s10` 막음 5: 표
        // 49,500~64,500 · 각주 몫 8,457).
        if !free(&it.table.common) && it.table.layout_text_wrap() == TextWrap::TopAndBottom {
            placed.note_floor = Some(corner.1 + size.1);
        }
        let item = placed_item(key, it.table, &placed.record);
        let line = self.taken_lines(st, it, reach, corner, size, next.is_some());
        let object_box = crate::renderer::object_alignment::object_box_hu(&it.host.controls[it.control], None, false).map(|own| {
            crate::renderer::object_alignment::ObjectBox { height: line.vertical.end - line.vertical.start, width: size.0, ..own }
        });
        SeatedPiece {
            key,
            column: reach.index,
            origin: reach.column,
            item,
            piece: Arc::new(placed),
            common: it.table.common.clone(),
            line,
            object_box,
            text: crate::renderer::float_placement::para_has_real_text(it.host),
            next: next.map(|(carry, own)| (Arc::new(carry), own)),
            late: false,
        }
    }

    /// 앵커 줄에 닿은 표의 첫 조각. `base` = 표가 기대는 y, `line_end` = 앵커 줄의 아래(줄 간격 포함).
    fn seat_first_piece(&self, st: &mut TypesetState, it: Float<'_>, base: Hu, line_end: Hu, paragraphs: &[Paragraph]) -> Seat {
        let common = &it.table.common;
        let reach = self.reach(st, st.current_column);
        let stays = free(common);
        let key = (it.para_idx, it.control);
        let _page = st.page_index_scope();
        let budget = self.free_budget(it, &reach, Some(base + self.record_offset(it))).filter(|_| !st.band_keeps_table_whole(key));
        let defer = |st: &mut TypesetState, with_anchor: bool| {
            st.queue_free_table(key, None, self.queued_input(it, paragraphs), 0, stays);
            Seat::Deferred { with_anchor }
        };
        let Ok(TableOut::Placed { w, h, table: made, next, .. }) = self.lay_record_piece(it, None, budget, false) else {
            return defer(st, false);
        };
        let (x, mut y) = self.free_corner(it, &reach, (w, h), base, true);
        let mut again = false;
        // [hwpx-cowork] 2026-12-26 '앵커와 함께' 자리차지는 앵커 줄에 걸려도(줄 간격까지) 앞 글을 덮은 것과 같이 묻는다. 위 글만 보면 쪽 아래 맞춤 표가 앵커 줄 바로 아래에 있을 때 이 쪽에 남고 줄만 다음 쪽으로 가거나
        // 문서가 한 쪽 준다(한/글 2022 시험지 `k4_hold`: 줄 위끝에서 500~1,900 아래면 줄과 표가 함께 다음 쪽, 2,100 이면 그대로. 문단 기준 제한 끈 표도 같다 — `k5_parahold`. 공개 결재문서 `task2279__36434078` 문단 15).
        let holds = common.prevent_page_break != 0 && it.table.layout_text_wrap() == TextWrap::TopAndBottom;
        let reached = if holds { line_end.max(base) } else { base };
        if !stays {
            y = self.below_earlier(st, it, &reach, (x, y), (w, h));
            if y + h - 1 >= reach.limit {
                return defer(st, false);
            }
        } else if !layered(it.table) && base > 0 && (y < reached || st.current_column > 0 && x < 0) {
            let last = st.current_column + 1 >= st.col_count;
            // `room` = 앵커 줄의 자리에 이미 든 이 표의 몫(저장된 줄은 다시 조판한 뒤의 자리다).
            let relays = |room: Hu| if holds { line_end - room + h < reach.height - 1_000 } else { base - room < reach.height - reach.height / 4 };
            again = !last || relays(0) || {
                let own = self.taken_lines(st, it, &reach, (x, y), (w, h), next.is_some());
                relays(0)
            };
            if !again {
                return defer(st, holds);
            }
        }
        let next = next.map(|carry| (carry, self.queued_input(it, paragraphs)));
        let seated = self.seated(st, it, &reach, (x, y), (w, h), budget, made, next);
        // 자유 표는 이 쪽을 다시 조판해도 처음 정한 자리에 남는다.
        let kept = |seated: SeatedPiece| PageBandRecord {
            page: st.pages.len(),
            para_index: it.para_idx,
            control_index: it.control,
            nested: 0,
            top: self.record_px(y),
            bottom: self.record_px(y + h),
            zone_offset: 0.0,
            square: None,
            kept: KeptPiece(Some(Arc::new(seated))),
        };
        if again && st.reflow_ready() {
            let record = kept(seated);
            st.request_reflow(record);
            return Seat::Relayout;
        }
        if stays && !layered(it.table) {
            let record = kept(seated.clone());
            st.note_kept_on_relayout(record);
        }
        st.seat_piece(&seated, stays);
        Seat::Placed
    }

    /// 대기열에서 꺼낸 6종 표 한 조각. 한 단(쪽)에 한 조각만 놓고 남은 것은 도로 넣는다 — 뒤 글이 옆이나 위에 설 수 있다.
    pub(super) fn step_queued_free_table(&self, st: &mut TypesetState, entry: QueuedRecordTable) {
        let own = entry.own.clone();
        let Some(Control::Table(table)) = own.host.controls.get(entry.control_index) else { return };
        let it = Float { para_idx: entry.para_index, control: entry.control_index, host: &own.host, table, measured: &own.measured, styles: &own.styles };
        let common = &table.common;
        let stays = free(common);
        let index = if stays { st.col_count.max(1) - 1 } else { st.current_column };
        let reach = self.reach(st, index);
        let _page = st.page_index_scope();
        let carry = entry.carry.as_deref();
        // 문단 기준 표는 단 위끝에 선다. 아직 한 조각도 못 놓은 '앵커와 함께' 자리차지만 제 오프셋을 지킨다.
        let holds = common.prevent_page_break != 0 && table.layout_text_wrap() == TextWrap::TopAndBottom;
        let offset = carry.is_none() && (common.vert_rel_to != VertRelTo::Para || holds);
        let first = carry.is_none().then(|| if offset && common.vert_rel_to == VertRelTo::Para { self.record_offset(it) } else { 0 });
        let budget = self.free_budget(it, &reach, first);
        let Ok(TableOut::Placed { w, h, table: made, next, .. }) = self.lay_record_piece(it, carry, budget, true) else { return };
        let (x, mut y) = self.free_corner(it, &reach, (w, h), 0, offset);
        if !stays && carry.is_none() {
            let natural = y;
            y = self.below_earlier(st, it, &reach, (x, y), (w, h));
            if y > natural && y + h - 1 >= reach.limit {
                if entry.pushed < MAX_STUCK_COLUMNS {
                    // 이 단에 앞 표가 놓였으면 차례를 기다린 것이라 세지 않는다(`take_queued_record_tables` 의 같은 규칙).
                    let stuck = usize::from(st.current_items.is_empty() && st.carried_frame_bands().is_empty());
                    st.queue_free_table((it.para_idx, it.control), entry.carry.clone(), own.clone(), entry.pushed + stuck, stays);
                    return;
                }
                // 끝내 못 피하는 개체와는 겹쳐 놓는다 — 밀린 자리는 단 아래(종이 밖)다.
                y = natural;
            }
        }
        let next = next.map(|carry| (carry, own.clone()));
        let seated = self.seated(st, it, &reach, (x, y), (w, h), budget, made, next);
        st.seat_piece(&seated, stays);
    }

    /// 이 단의 쪽 배치 목록과 띠(쪽 절대 HU), 그리고 이 문단의 빈 앵커 줄을 막아도 줄이 제자리에 남는 표의 순번.
    fn loop_exclusions(&self, st: &TypesetState, host: &LoopHost<'_>) -> (Vec<FrameExclusion>, Option<usize>) {
        let listed = st.placement_list.entries().iter().filter(|e| e.line.is_some() && !matches!(e.wrap, PlacedWrap::BehindText | PlacedWrap::InFrontOfText));
        let indented = host.styles.para_styles.get(usize::from(host.para.para_shape_id)).is_some_and(|style| style.indent > 0.0);
        let anchor = listed.enumerate().find_map(|(at, e)| {
            let own = e.para_index == host.para_idx && record_anchor_line_stays(host.para, Some(e.control_index), host.styles, AnchorList::Other);
            // 첫 줄 들여쓰기가 있으면 폭 0 인 조각에 첫 줄이 못 든다. 나뉜 자리차지 아래에는 줄이 설 자리가 없어 그래도 남는다(`keeps_anchor_line`).
            let split = e.wrap == PlacedWrap::TopAndBottom && e.line.as_ref().is_some_and(|line| line.more);
            (own && (!indented || split)).then_some(at)
        });
        (st.placed_exclusions(host.para_idx), anchor)
    }

    fn with_rows_site<R>(&self, st: &TypesetState, host: &LoopHost<'_>, stored: bool, run: impl FnOnce(&LayoutRect, &RowsSite<'_>) -> R) -> R {
        let column = st.inline_flow_column();
        let (exclusions, anchor) = self.loop_exclusions(st, host);
        run(&column, &RowsSite { column: &column, exclusions: &exclusions, anchor, line_grid: host.line_grid, stored: stored && host.stored, tables: &host.seated, dpi: self.dpi })
    }

    /// 지금 흐름에서 문단의 첫 줄부터.
    pub(super) fn loop_plan<S: Storage>(&self, st: &TypesetState, host: &LoopHost<'_>, storage: &S) -> Result<Option<InlineFlowPlan>, S::Error> {
        let Some(style) = host.styles.para_styles.get(usize::from(host.para.para_shape_id)) else { return Ok(None) };
        let (body, paper) = st.object_sheets();
        self.with_rows_site(st, host, true, |column, site| {
            let container = LayoutRect {
                x: column.x + style.margin_left,
                width: (column.width - style.margin_left - style.margin_right).max(0.0),
                ..*column
            };
            let frame = ObjectPlacementFrame {
                container: &container,
                column,
                body: &body,
                paper: &paper,
                paragraph_y: column.y + st.current_height,
                alignment: style.alignment,
                dpi: self.dpi,
                extend_vert_limit: host.styles.flow_options.extend_vert_limit,
            };
            let plan = record_rows::plan(host.para, host.styles, &frame, site, storage)?;
            Ok(plan.map(|mut plan| {
                plan.relative_to(column.x, column.y);
                plan
            }))
        })
    }

    fn rebuild_rows<S: Storage>(
        &self,
        st: &TypesetState,
        host: &LoopHost<'_>,
        plan: &mut InlineFlowPlan,
        from: RowsFrom,
        stored: bool,
        storage: &S,
    ) -> Result<bool, S::Error> {
        self.with_rows_site(st, host, stored, |_, site| record_rows::rebuild_from(plan, host.para, host.styles, site, from, storage))
    }

    /// 표 문단(2·3·6종)을 줄 고리로. 답이 거짓이면 줄을 지을 수 없는 문단이라 아무것도 놓지 않았다.
    pub(super) fn place_loop_paragraph<S: Storage>(
        &self,
        st: &mut TypesetState,
        input: TableParagraphInput<'_>,
        storage: &S,
    ) -> Result<bool, S::Error> {
        let TableParagraphInput { para_idx, para, styles, measured_tables, paragraphs_all, composed_all, .. } = input;
        let floats: Vec<Float<'_>> = para
            .controls
            .iter()
            .enumerate()
            .filter_map(|(control, object)| match object {
                Control::Table(table) if !table.common.treat_as_char => {
                    let measured = measured_of(measured_tables, para_idx, control)?;
                    Some(Float { para_idx, control, host: para, table, measured, styles })
                }
                _ => None,
            })
            .collect();
        let stored = floats.iter().all(|it| it.measured.whole.as_deref().is_none_or(|whole| whole.setup.stored_lines));
        let host = LoopHost {
            para_idx,
            para,
            styles,
            paragraphs: paragraphs_all,
            composed: composed_all,
            tables: measured_tables,
            line_grid: crate::renderer::typeset::paragraph::grid::paragraphs_line_grid(paragraphs_all),
            stored,
            floats,
            seated: crate::renderer::inline_flow::object_rows::table_boxes((para_idx, para), styles, measured_tables, self.dpi),
        };
        let Some(plan) = self.loop_plan(st, &host, storage)? else {
            return Ok(false);
        };
        self.run_line_loop(st, &host, plan, storage)?;
        if st.follows_paragraph(para_idx) {
            self.flow_below_bands(st, &host);
            st.record_stored_paragraph_flow_end_with_storage(para_idx, st.current_height, storage)?;
        }
        Ok(true)
    }

    /// 줄 고리가 이 문단의 개체를 모두 앉힐 수 있는가. 단보다 높은 글자처럼 표는 줄 하나에 못 담는다 — 옛 길이 행에서 나눠 보여 준다(한/글은 넘친 만큼 잘린다).
    fn loop_seats_all(&self, st: &TypesetState, (para_idx, para): (usize, &Paragraph), measured_tables: &[MeasuredTable]) -> bool {
        let too_tall = |(index, object): (usize, &Control)| {
            let seated = object.is_treat_as_char_object();
            seated && measured_of(measured_tables, para_idx, index).is_some_and(|measured| measured.total_height >= st.base_available_height())
        };
        // [hwpx-cowork] 2026-12-26 새 길이 문단째 맡은 표는 옛 길로 나눌 수 없다 — 새 쪽 맨 위에 넘친 채 놓는다(`shared.rs`).
        let whole = || crate::renderer::list_layout::rows_hold_tables(para);
        super::objects::lines_hold_all(st, para_idx, para) && (whole() || !para.controls.iter().enumerate().any(too_tall))
    }

    /// 6종 표 옆의 글 문단을 줄 고리로 짓는다. 답이 거짓이면 이 길이 받지 않는 문단이다. 글자처럼 개체는 줄에 앉는 항목이라 함께 짓는다(`objects.rs`).
    pub(in crate::renderer::typeset) fn place_text_beside_records<S: Storage>(
        &self,
        st: &mut TypesetState,
        (para_idx, para): (usize, &Paragraph),
        styles: &ResolvedStyleSet,
        measured_tables: &[MeasuredTable],
        paragraphs_all: &[Paragraph],
        storage: &S,
    ) -> Result<bool, S::Error> {
        // 미주의 가상 문단은 그것까지 이은 목록을 준 부름만 받는다(`notes/endnotes/flow_table.rs`).
        if para_idx >= paragraphs_all.len() || !(st.beside_free_records() || st.holds_old_sides(para, styles)) || !self.loop_seats_all(st, (para_idx, para), measured_tables) {
            return Ok(false);
        }
        let next_para = paragraphs_all.get(para_idx + 1);
        let input = TableParagraphInput { para_idx, para, composed: None, styles, measured_tables, paragraphs_all, composed_all: &[] };
        self.place_loop_paragraph(st, input, storage)
    }

    /// 문단 뒤의 흐름이 이미 자리차지 표의 띠 안이면 띠 아래로 — 뒤 문단의 첫 줄은 제 앞 간격을 두고 서다가 걸리면 띠 아래끝에 바로 선다. 줄 고리는 스스로 피하지만,
    /// 쪽 끝의 빈 줄을 거두는 판정과 옛 길의 표는 흐름만 본다.
    fn flow_below_bands(&self, st: &mut TypesetState, host: &LoopHost<'_>) {
        let column = st.inline_flow_column();
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, self.dpi);
        let across = hu(column.x)..hu(column.x + column.width);
        let lead = following_spacing(host.paragraphs, host.para_idx, host.styles);
        loop {
            let flow = hu(column.y + st.current_height);
            let below = st.placement_list.entries().iter().filter_map(|entry| entry.line.as_ref()).find(|line| {
                let hits = line.policy == FrameExclusionPolicy::TopBottom && line.horizontal.start < across.end && across.start < line.horizontal.end;
                hits && !line.more && line.vertical.start <= flow + 1 && flow + self.record_hu(lead) < line.vertical.end - 1
            });
            let Some(bottom) = below.map(|line| line.vertical.end) else { break };
            st.align_flow_to(self.record_px(bottom - hu(column.y)) - lead);
        }
    }

    /// 앵커 부호 `control` 이 `[from, to)` 조각들의 줄에 있는가. 아직 안 지은 줄의 것이면 아니다.
    fn row_owns<S: Storage>(&self, host: &LoopHost<'_>, plan: &InlineFlowPlan, control: usize, to: usize, storage: &S) -> Result<bool, S::Error> {
        let rows = plan.text_rows.as_deref().unwrap_or_default();
        if let Some(stop) = plan.stopped_at {
            let marks = crate::renderer::composer::build_line::control_marks(host.para);
            // 남은 것이 문단 끝의 떠 있는 개체 부호뿐이면 그 부호는 지은 마지막 줄의 것이다.
            let seats = |(object, mark): (&Control, &u32)| object.is_treat_as_char_object() && *mark as usize >= stop;
            let left = record_rows::char_at(host.para, stop as u32) < host.para.text.chars().count() || host.para.controls.iter().zip(&marks).any(seats);
            if left && marks.get(control).is_some_and(|mark| *mark as usize >= stop) {
                return Ok(false);
            }
        }
        if to >= rows.len() {
            return Ok(true);
        }
        Ok(line_of_control(host.para, control, rows, storage)? < to)
    }

    /// 줄 고리.
    fn run_line_loop<S: Storage>(
        &self,
        st: &mut TypesetState,
        host: &LoopHost<'_>,
        mut plan: InlineFlowPlan,
        storage: &S,
    ) -> Result<(), S::Error> {
        let (para_idx, para) = (host.para_idx, host.para);
        let style = host.styles.para_styles.get(usize::from(para.para_shape_id));
        let (keep_lines, orphan) = style.map_or((false, false), |style| (style.keep_lines, style.widow_orphan));
        let spacing_before = style.map_or(0.0, |style| style.spacing_before);
        // [hwpx-cowork] 2026-12-27 자유 그림·도형도 처음 놓인 쪽에 남는다.
        let stays = |control: usize| host.para.controls.get(control).is_some_and(|object| stays_on_page(object) || stacked_object(object) && is_free(object));
        // [hwpx-cowork] 2026-12-26 본문 제한한 글 앞·글 뒤 개체는 표처럼 제 줄에 닿을 때, 제한을 끈 것은 그 줄이 단에 놓인 뒤 놓인다. `seen` 은 표 뒤에 그 차례로 잇는다.
        // 표가 든 문단은 문단 뒤의 조판 부호 차례(`section/controls.rs`)가 개체의 항목을 남기지 않으므로, 떠 있는 표가 없으면 줄 안 도형과 글 앞·글 뒤 표의 항목도 여기서 남긴다(`shared.rs` 와 같다).
        let tables = host.floats.len();
        let has_table = self.paragraph_has_table(para);
        let layers: Vec<usize> = match has_table || crate::renderer::list_layout::rows_hold_tables(para) {
            true => {
                let own = |object: &Control| match object {
                    Control::Shape(_) | Control::Picture(_) | Control::Equation(_) => has_table || layer_object(object),
                    _ => false,
                };
                // [hwpx-cowork] 2026-12-26 글자처럼 도형(글상자·그리기 개체·차트)은 쪽 항목이 있어야 그려진다 — 떠 있는 표와 한 문단이면 줄에 자리만 비고 안 보였다(저장소 견본 `hy-001` 2쪽 맨 아래의 띠).
                (0..para.controls.len()).filter(|control| if tables > 0 { shown_by_an_item(&para.controls[*control]) } else { own(&para.controls[*control]) || stacked_object(&para.controls[*control]) }).collect()
            }
            false => Vec::new(),
        };
        let mut seen: Vec<bool> = vec![false; tables + layers.len()];
        let mut notes: Vec<(usize, Vec<RecordNote>)> = Vec::new();
        let mut stored = true;
        if !host.floats.is_empty() {
            // 앵커 줄은 여기서 짓는다 — 그리기가 표 자리에서 줄을 따로 두지 않는다(`mark_kept_anchor_line`).
            st.mark_pre_emitted_host(para_idx);
        }
        // 줄을 물릴 때 거둘 것이 있는 문단만 줄마다 자리를 적는다.
        let noted = para.controls.iter().any(|control| matches!(control, Control::Footnote(_) | Control::Table(_)));
        let tracked = !host.floats.is_empty() || noted;
        // 이 단에서 처음 놓을 조각의 번호와, 문단이 시작한 단인가.
        let (mut start, mut opened, mut rewound) = (0usize, true, false);
        let mut idle = 0usize;
        loop {
            let before = plan.text_spacing_before.unwrap_or(spacing_before);
            let begun = !st.column_is_bare();
            let lines_above = begun && st.column_has_lines();
            let mut marks: Vec<RowMark> = Vec::new();
            let mut held = false;
            let (mut split, mut side_split) = (false, false);
            let mut reopened = false;
            let mut at = start;
            loop {
                let total = plan.text_rows.as_ref().map_or(0, Vec::len);
                if at >= total {
                    break;
                }
                let end = record_rows::row_end(plan.text_rows.as_deref().unwrap_or_default(), at);
                if tracked && marks.last().is_none_or(|mark| mark.row != at) {
                    marks.push(RowMark { row: at, mark: st.record_mark(para_idx, para.controls.len()), seen: seen.clone() });
                }
                // 그 줄에 앵커가 있는 표와 자리차지 그림·도형(`stacked.rs`): 쪽·종이 기준이 먼저, 같은 차수는 문서 차례. 값은 `seen` 의 자리다.
                let mut mine = Vec::new();
                for (index, it) in host.floats.iter().enumerate() {
                    if !seen[index] && !loose(it) && self.row_owns(host, &plan, it.control, end, storage)? {
                        mine.push((it.table.common.vert_rel_to == VertRelTo::Para, it.control, index));
                    }
                }
                for (index, &control) in layers.iter().enumerate() {
                    if !seen[tables + index] && stacked_object(&para.controls[control]) && self.row_owns(host, &plan, control, end, storage)? {
                        let by_para = crate::renderer::page_placement_list::control_common(&para.controls[control]).is_none_or(|common| common.vert_rel_to == VertRelTo::Para);
                        mine.push((by_para, control, tables + index));
                    }
                }
                mine.sort_unstable();
                for (index, &control) in layers.iter().enumerate() {
                    if !seen[tables + index] && layer_object(&para.controls[control]) && !is_free(&para.controls[control]) && self.row_owns(host, &plan, control, end, storage)? {
                        seen[tables + index] = true;
                        let lead = if at == 0 && start == 0 && opened { before } else { 0.0 };
                        self.place_layer_object(st, (para_idx, para), control, row_top(&plan, at, before, self.dpi) - lead, host.styles, storage)?;
                    }
                }
                if !mine.is_empty() {
                    let lead = if at == 0 && start == 0 && opened { before } else { 0.0 };
                    let base = self.record_hu(row_top(&plan, at, before, self.dpi) - lead);
                    let row = &plan.text_rows.as_deref().unwrap_or_default()[at];
                    let (utf16, line_end) = (row.text_start, self.record_hu(row_top(&plan, at, before, self.dpi)) + row.line_height + row.line_spacing);
                    let spans = spans_of(&plan, at, end);
                    let (mut placed, mut own_square) = (false, false);
                    for (_, control, index) in mine {
                        seen[index] = true;
                        let Some(&it) = host.floats.get(index) else {
                            if let Control::Shape(shape) = &para.controls[control] {
                                notes.push((control, self.record_shape_notes(st, shape, (para_idx, control), host.styles)));
                            }
                            match self.seat_stacked_object(st, host, control, (base, line_end), storage)? {
                                Seat::Relayout => return Ok(()),
                                Seat::Deferred { with_anchor } => held |= with_anchor,
                                Seat::Placed => {
                                    placed = true;
                                    own_square |= crate::renderer::page_placement_list::control_common(&para.controls[control]).is_some_and(|common| common.text_wrap != TextWrap::TopAndBottom);
                                }
                            }
                            continue;
                        };
                        notes.push((it.control, self.record_cell_notes(st, it.table, (para_idx, it.control), host.styles)));
                        if st.reflow_kept_page(para_idx, it.control).is_some() {
                            st.show_late_pieces(Some((para_idx, it.control)));
                            continue;
                        }
                        match self.seat_first_piece(st, it, base, line_end, host.paragraphs) {
                            Seat::Relayout => return Ok(()),
                            Seat::Deferred { with_anchor } => held |= with_anchor,
                            // 글 앞·글 뒤 표는 줄을 막지 않는다.
                            Seat::Placed if layered(it.table) => {}
                            Seat::Placed => {
                                placed = true;
                                own_square |= it.table.layout_text_wrap() == TextWrap::Square && it.table.common.vert_rel_to == VertRelTo::Para;
                                // [hwpx-cowork] 2026-12-27 어울림 표가 나뉜 것은 문단이 시작했다는 뜻이 아니다 — 줄은 그 옆에 서고, 옆의 첫 줄이 이 단에 안 들면 한/글은 표까지 거둬 문단째 넘긴다(한/글 2022
                                // 시험지 `n5_square` 넘침둘_22 꼴: 343px 줄 옆의 표가 다음 쪽 136px 에 통째, 종전에는 이 쪽에 네 행). 옆에 자리가 없어 밀린 줄은 `pushed` 가 안다.
                                if st.placement_list.get(para_idx, it.control).and_then(|e| e.line.as_ref()).is_some_and(|line| line.more) {
                                    *if it.table.layout_text_wrap() == TextWrap::TopAndBottom { &mut split } else { &mut side_split } = true;
                                }
                            }
                        }
                    }
                    if held {
                        break;
                    }
                    if placed {
                        // 같은 줄을 놓은 개체까지 피해 다시 깎는다. 앵커 부호가 뒤 줄로 밀려도 표는 움직이지 않는다.
                        let from = RowsFrom { row: at, utf16, opens: None, first: at == start };
                        let kept = plan.clone();
                        if !self.rebuild_rows(st, host, &mut plan, from, stored, storage)? {
                            plan = kept;
                        } else if own_square && stored && spans != spans_of(&plan, at, record_rows::row_end(plan.text_rows.as_deref().unwrap_or_default(), at)) {
                            // 문단 기준 자기 어울림이 앵커 줄을 깎으면 앵커 줄부터 저장 줄을 버린다. 저장 줄이 맞아도 그렇다.
                            // [hwpx-cowork] 2026-12-27 본문 폭 표처럼 옆에 자리가 없어 줄이 통째로 아래로 가면 깎은 것이 아니다 — 저장 줄을 그대로 쓴다(한/글 2022: 저장 간격 −700 인 앵커 줄에서 뒤 문단까지 1,200 ↔ 2,700).
                            stored = false;
                            self.rebuild_rows(st, host, &mut plan, from, stored, storage)?;
                        }
                        continue;
                    }
                }
                let bottom = row_bottom(&plan, at, before, self.dpi);
                if plan.exceeds_row_budget(bottom, st.available_height(), self.dpi) {
                    break;
                }
                self.seat_loose_tables(st, host, &plan, (at, end), before, &mut seen, &mut notes, storage)?;
                self.place_loop_notes(st, host, &plan, end, bottom, &mut notes, storage)?;
                at = end;
            }
            let total = plan.text_rows.as_ref().map_or(0, Vec::len);
            let mut end = at;
            if end == total && plan.stopped_at.is_none() && !held {
                let bottom = plan.end;
                let loose = self.loose_layers(host, &layers, &plan, (start, end), before, &mut seen, storage)?;
                if start == 0 && opened {
                    st.commit_inline_flow_with_storage(para_idx, para, plan, storage)?;
                } else if end > start {
                    let mut piece = plan;
                    piece.line_range = Some((start, end));
                    st.commit_inline_flow_rows_with_storage(para_idx, para, piece, start, end, storage)?;
                }
                self.place_row_objects(st, host.at(), loose, storage)?;
                return st.record_stored_paragraph_flow_end_with_storage(para_idx, bottom, storage);
            }
            // 이 단에 이 문단의 표가 남은 조각을 두고 있으면 뒤 줄은 넘친 것이 아니라 그 표에 밀린 것이다 — 보호를 걸지 않는다(`lines.rs`). 다른 문단의 표라도 다음 조각이 남은 표
            // 아래로 밀려(밀림 상태 2) 단을 떠난 줄은 같다. 옆에 걸친 줄이 단 끝을 넘친 것이면 보호가 듣는다(한/글 2022 시험지 `z6_kl`: 조각 아래끝 65,661, 넘친 줄 65,740 은 문단을
            // 나누고 65,340 은 문단째 넘긴다).
            let pushed = end == total && plan.stopped_at.is_some();
            // 옆에 자리가 없는 어울림 표는 자리차지와 같다 — 줄은 그 표에 밀린 것이고 첫 조각은 이 단에 남는다(공개 문서 `issue1891` 문단 145: 본문 폭 어울림 표 43,616).
            let split = split || side_split && pushed;
            if !(opened && split) && !pushed && !reopened {
                let taken = row_starts(&plan, start, end);
                let rest = row_starts(&plan, end, usize::MAX).len() + usize::from(plan.stopped_at.is_some());
                let mut target = end;
                if orphan && rest == 1 && taken.len() > 1 && !held {
                    target = taken[taken.len() - 1];
                }
                let left = taken.iter().filter(|row| **row < target).count();
                if start == 0 && opened && (keep_lines || orphan && left <= 1) {
                    target = 0;
                }
                // 넘어온 조각만 앞에 있으면 단의 첫 문단이다(`z4_push` c0-kl: 조각 아래에서 시작해 나뉜다).
                let first = !(lines_above && !rewound);
                if start == 0 && opened && target == 0 && first {
                    target = end;
                }
                if target < end || target == 0 && start == 0 && opened && !first {
                    if let Some(back) = marks.iter().position(|mark| mark.row == target) {
                        st.recover_limited_tables(para_idx, &marks[back].mark, stays);
                        self.forget_unplaced(st, (host, &layers), &marks[back].seen, &mut seen, &mut notes);
                    }
                    end = target;
                }
            }
            if let Some(back) = marks.iter().find(|mark| mark.row == end) {
                // 표는 놓아 봤지만 받지 못한 줄: 그 줄은 다음 단에 서므로 제한 표도 거기서 그 줄에 기댄다(공개 `task1725` 문단 4348 — 넘긴 표가 아니라 오프셋이 산다).
                // 단의 첫 줄은 물릴 수 없다 — 표는 남고 줄만 다음 단으로 간다(`r1_anchor`).
                // [hwpx-cowork] 2026-12-26 넘어온 조각이나 그림만 앞에 있어도 단의 첫 문단이다(위의 `first` 와 같다): 떠 있는 표는 조각 아래에 남고 안 드는 글자처럼 표의 줄만 다음 쪽이다(한/글 2022 시험지 `w9_tall` 뜬큰표_조각: 2쪽
                // 456px ↔ 3쪽 150px).
                let first = end == start && !(opened && lines_above && !rewound);
                if back.seen != seen && !split && !first {
                    st.recover_limited_tables(para_idx, &back.mark, stays);
                    self.forget_unplaced(st, (host, &layers), &back.seen, &mut seen, &mut notes);
                }
            }
            // [hwpx-cowork] 2026-12-26 '빈 줄 감추기'를 켠 구역에서 이 단에 안 드는 빈 줄은 설 자리(넘어온 조각의 아래끝)에 높이 없이 두고 다음 글만 다음 단으로 간다. 줄 고리가 묻지 않아 빈 줄이 다음
            // 쪽에 한 줄로 서고 뒤 글이 1,980(둘이면 3,960) 내려갔다(한/글 2022 시험지 `v1_hide`·`u4_hide`: 조각 아래 300·900·1,100 이 남은 자리). 다음 조각이 남은 표에 밀린 줄은
            // 감추지 않는다.
            if start == 0 && end == 0 && !pushed && host.floats.is_empty() && st.hides_overflowing_empty_line(para) {
                st.align_flow_to(row_top(&plan, 0, before, self.dpi));
                return st.commit_counted_hidden_paragraph_with_storage(para_idx, storage);
            }
            // [hwpx-cowork] 2026-12-26 넘어온 조각이 다음 단도 채우면 아직 아무것도 놓지 않은 문단은 그 다음 단에서도 처음부터다. 이어지는 줄로 보내면 앞 간격이 사라졌다(공개 문서 `issue10298__nqf_framework_study`
            // 1/190: 제한 끈 표가 두 쪽을 채운 뒤의 그림 문단, 한/글 700 ↔ 0, 뒤 열 줄도).
            let untouched = !seen.contains(&true) && idle <= MAX_IDLE_COLUMNS;
            if start == 0 && opened && end == 0 && begun && (lines_above && !rewound || untouched) && !split {
                idle += usize::from(rewound);
                // 문단째 다음 단에서 다시. 제한 표는 거두었고 자유 표는 놓인 쪽이나 대기열에 남는다. 나뉜 표의 첫 조각이 이 단에 있으면 문단은 이미 시작했다 — 첫 줄은
                // 이어지는 줄로 가고 앞 간격을 다시 주지 않는다(조판 회귀 `B-bccbdc197cb0`: 앞 간격 833 인 문단, 한/글 17,799 = 다음 단 마지막 조각의 아래끝).
                rewound = true;
                self.next_loop_column(st, host, storage)?;
                match self.loop_plan(st, host, storage)? {
                    Some(made) => plan = made,
                    None => return self.commit_loop_fallback(st, host, storage),
                }
                continue;
            }
            // 빈 단의 맨 위에서도 안 드는 줄은 둔다(진행 보장).
            if end == start && end < total && !held && (st.column_is_bare() || idle > MAX_IDLE_COLUMNS) {
                end = record_rows::row_end(plan.text_rows.as_deref().unwrap_or_default(), start);
                let bottom = row_bottom(&plan, start, before, self.dpi);
                self.seat_loose_tables(st, host, &plan, (start, end), before, &mut seen, &mut notes, storage)?;
                self.place_loop_notes(st, host, &plan, end, bottom, &mut notes, storage)?;
            }
            let rows = plan.text_rows.as_deref().unwrap_or_default();
            // 남은 글의 시작. 없으면 문단의 마지막 조각이다.
            let rest = rows.get(end).map(|row| row.text_start).or(plan.stopped_at.map(|at| at as u32));
            if end > start {
                let piece_start = rows[start].text_start;
                let loose = self.loose_layers(host, &layers, &plan, (start, end), before, &mut seen, storage)?;
                let mut piece = crate::storage::try_clone(&plan, storage)?;
                piece.line_range = Some((start, end));
                piece.end = row_bottom(&plan, end - 1, before, self.dpi);
                if let Some(utf16) = rest.filter(|_| end == rows.len()) {
                    // 줄을 이 단 끝까지만 지었다. 그리기는 다음 줄의 시작에서 글을 끊으므로 다음 단 첫 줄의 시작을 줄 하나로 달아 둔다(그리는 범위 밖). 없으면 이 단의 마지막 줄이
                    // 문단 끝까지 읽어 남은 글을 겹쳐 그린다(`review/s10` 막음 2).
                    end_rows_at(&mut piece, utf16);
                }
                st.commit_inline_flow_rows_with_storage(para_idx, para, piece, start, end, storage)?;
                self.place_row_objects(st, host.at(), loose, storage)?;
                // [hwpx-cowork] 2026-12-26 글자 자리가 나아가지 않는 저장 줄(모두 0 에서 시작)은 다음 단에서 처음부터 되풀이된다 — 새로 짓고, 그래도 안 나아가면 그만둔다.
                if rest.is_some_and(|utf16| utf16 <= piece_start) {
                    stored = false;
                    idle += 1;
                    if idle > MAX_IDLE_COLUMNS {
                        return Ok(());
                    }
                } else {
                    idle = 0;
                }
            } else if st.queued_record_tables.is_empty() {
                idle += 1;
            }
            let Some(utf16) = rest else { return Ok(()) };
            self.next_loop_column(st, host, storage)?;
            opened = false;
            start = end;
            // [hwpx-cowork] 2026-12-26 표는 앞 단에서 끝나고 첫 줄만 넘어온 문단은 빈 단의 맨 위에서 앞 간격을 지킨다(한/글 2022 시험지 `p2_own` 글자표_나뉨간격: 700 ↔ 0). 조각이 있는 단에서는 조각 아래끝에 바로 선다.
            let top = if start == 0 && st.current_height <= 0.5 { spacing_before.max(0.0) } else { st.current_height };
            let from = RowsFrom { row: start, utf16, opens: Some(top), first: true };
            // 저장 줄은 단 폭이 달라지면 줄마다의 견줌이 스스로 버린다.
            if !self.rebuild_rows(st, host, &mut plan, from, stored, storage)? {
                st.trace_fallback(para_idx, "table.loop.rows_none");
                self.seat_rows_in_column(st, &mut plan, start, before);
            }
        }
    }

    /// 본문 제한을 끈 글 앞·글 뒤 표는 앵커 줄이 이 단에 놓인 뒤 놓인다(그림·도형은 [`Self::loose_layers`]). `rows` = 방금 받은 줄.
    #[allow(clippy::too_many_arguments)]
    fn seat_loose_tables<S: Storage>(
        &self,
        st: &mut TypesetState,
        host: &LoopHost<'_>,
        plan: &InlineFlowPlan,
        rows: (usize, usize),
        before: f64,
        seen: &mut [bool],
        notes: &mut Vec<(usize, Vec<RecordNote>)>,
        storage: &S,
    ) -> Result<(), S::Error> {
        for (index, &it) in host.floats.iter().enumerate() {
            if seen[index] || !loose(&it) || !self.row_owns(host, plan, it.control, rows.1, storage)? {
                continue;
            }
            seen[index] = true;
            notes.push((it.control, self.record_cell_notes(st, it.table, (host.para_idx, it.control), host.styles)));
            let base = self.record_hu(self.row_anchor(plan, rows.0, before));
            self.seat_first_piece(st, it, base, base, host.paragraphs);
        }
        Ok(())
    }

    /// 줄 `rows` 에 기대는, 본문 제한을 끈 글 앞·글 뒤 개체(와 표가 든 문단의 줄 안 도형)와 그 자리. 줄이 이 단에 놓일 때 부른다.
    #[allow(clippy::too_many_arguments)]
    fn loose_layers<S: Storage>(
        &self,
        host: &LoopHost<'_>,
        layers: &[usize],
        plan: &InlineFlowPlan,
        rows: (usize, usize),
        before: f64,
        seen: &mut [bool],
        storage: &S,
    ) -> Result<Vec<(usize, f64)>, S::Error> {
        let mut out = Vec::new();
        for (index, &control) in layers.iter().enumerate() {
            if seen[host.floats.len() + index] || !self.row_owns(host, plan, control, rows.1, storage)? {
                continue;
            }
            seen[host.floats.len() + index] = true;
            let row = line_of_control(host.para, control, plan.text_rows.as_deref().unwrap_or_default(), storage)?;
            out.push((control, self.row_anchor(plan, row.clamp(rows.0, rows.1.max(rows.0 + 1) - 1), before)));
        }
        Ok(out)
    }

    /// 물린 줄의 제한 표는 다시 놓을 것으로 돌린다. 각주는 함께 거두었다 — 자유 표는 다시 놓지 않으므로 그 칸의 각주만 새 줄에 맡긴다.
    fn forget_unplaced(&self, st: &TypesetState, (host, layers): (&LoopHost<'_>, &[usize]), before: &[bool], seen: &mut [bool], notes: &mut Vec<(usize, Vec<RecordNote>)>) {
        notes.clear();
        for (index, it) in host.floats.iter().enumerate() {
            if seen[index] && !before[index] {
                seen[index] = free(&it.table.common) && !layered(it.table);
                if seen[index] {
                    notes.push((it.control, self.record_cell_notes(st, it.table, (host.para_idx, it.control), host.styles)));
                }
            }
        }
        let tables = host.floats.len();
        for (index, &control) in layers.iter().enumerate().filter(|(index, _)| seen[tables + index] && !before[tables + index]).collect::<Vec<_>>() {
            let object = &host.para.controls[control];
            seen[tables + index] = stacked_object(object) && is_free(object);
            if let Control::Shape(shape) = object {
                if seen[tables + index] {
                    notes.push((control, self.record_shape_notes(st, shape, (host.para_idx, control), host.styles)));
                }
            }
        }
    }

    /// 다음 단으로. 새 단은 대기열의 표부터다.
    fn next_loop_column<S: Storage>(&self, st: &mut TypesetState, host: &LoopHost<'_>, storage: &S) -> Result<(), S::Error> {
        st.owe_lines(Some(host.para_idx));
        self.next_column_before(st, (host.paragraphs, host.composed), host.styles, host.tables, storage)?;
        st.owe_lines(None);
        Ok(())
    }

    /// 줄을 지을 수 없는 문단은 구성된 줄 그대로 흐름에 둔다. 표는 이미 놓였거나 대기열에 있다.
    fn commit_loop_fallback<S: Storage>(&self, st: &mut TypesetState, host: &LoopHost<'_>, storage: &S) -> Result<(), S::Error> {
        st.trace_fallback(host.para_idx, "table.loop.no_plan");
        let input = st.inline_flow_column().width;
        let line = self.format_paragraph_for_flow_with_storage(
            host.para, host.composed.get(host.para_idx), host.styles, Some(input), host.styles.hwp3_variant, false, storage,
        )?;
        st.append_item_with_storage(PageItem::FullParagraph { para_index: host.para_idx }, storage)?;
        st.align_flow_to(st.current_height + line.spacing_before + line.line_advances_sum(0..line.line_count()) + line.spacing_after);
        Ok(())
    }

    /// 받은 줄(조각 `to` 앞)의 각주 가운데 아직 안 놓은 것 — 그 줄에 앵커가 있거나 앉은 표의 칸 각주와 본문 각주를 부호 차례대로 그 줄 아래에(`n02_anchor` h).
    #[allow(clippy::too_many_arguments)]
    fn place_loop_notes<S: Storage>(
        &self,
        st: &mut TypesetState,
        host: &LoopHost<'_>,
        plan: &InlineFlowPlan,
        to: usize,
        bottom: f64,
        cells: &mut Vec<(usize, Vec<RecordNote>)>,
        storage: &S,
    ) -> Result<(), S::Error> {
        let mut own = std::mem::take(cells);
        for (index, control) in host.para.controls.iter().enumerate() {
            // [hwpx-cowork] 2026-12-27 글자처럼 글상자와 글 앞·글 뒤 글상자의 각주도 제 줄 아래에(자리차지·어울림은 개체를 놓을 때 모은다).
            let waits = match control {
                Control::Table(table) => table.common.treat_as_char,
                Control::Shape(_) => !stacked_object(control) && crate::renderer::list_layout::holds_notes(control),
                _ => false,
            };
            if !waits || st.line_registered_notes.contains(&(host.para_idx, index)) || !self.row_owns(host, plan, index, to, storage)? {
                continue;
            }
            let made = match control {
                Control::Table(table) => self.record_cell_notes(st, table, (host.para_idx, index), host.styles),
                Control::Shape(shape) => self.record_shape_notes(st, shape, (host.para_idx, index), host.styles),
                _ => Vec::new(),
            };
            own.push((index, made));
            st.mark_line_note_registered(host.para_idx, index);
        }
        if st.col_count == 1 {
            for (index, control) in host.para.controls.iter().enumerate() {
                let Control::Footnote(note) = control else { continue };
                if st.line_registered_notes.contains(&(host.para_idx, index)) {
                    continue;
                }
                if self.row_owns(host, plan, index, to, storage)? {
                    own.push((index, vec![self.record_line_note(st, note, (host.para_idx, index), host.styles, host.line_grid)]));
                    st.mark_line_note_registered(host.para_idx, index);
                }
            }
        }
        own.sort_by_key(|(control, _)| *control);
        let mut own = own.into_iter().flat_map(|(_, notes)| notes).peekable();
        if own.peek().is_some() {
            st.queue_record_notes(own);
            st.step_record_notes_below_line(bottom);
        }
        Ok(())
    }

    /// 글 문단·옛 길의 표 문단이 들어서기 앞에: 첫 줄이 다음 조각이 남은 6종 표 아래나 그 띠에 걸리면 그 줄부터 다음 단이다.
    pub(in crate::renderer::typeset) fn leave_column_of_continuing_records<S: Storage>(
        &self,
        st: &mut TypesetState,
        (para_idx, paragraphs, composed): (usize, &[Paragraph], &[ComposedParagraph]),
        styles: &ResolvedStyleSet,
        tables: &[MeasuredTable],
        storage: &S,
    ) -> Result<(), S::Error> {
        let para = &paragraphs[para_idx];
        // 줄 고리가 개체째 짓는 문단은 줄마다 스스로 단을 떠난다 — 개체 앞의 줄은 이 단에 남을 수 있다(시험지 `z10_bare` c-spw).
        if para.controls.iter().any(Control::is_treat_as_char_object) && st.beside_free_records() && self.loop_seats_all(st, (para_idx, para), tables) {
            return Ok(());
        }
        let before = styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0.0, |style| style.spacing_before);
        // 글자처럼 개체의 줄은 옛 줄 계획이 자리를 정한다. 그 줄은 개체의 폭과 높이만큼의 자리를 찾는다. 글이 있는 문단은 첫 줄에 개체가 없을 수 있어 글줄 높이로만 묻는다.
        let object = |control: &Control| {
            let common = crate::renderer::page_placement_list::control_common(control).filter(|common| common.treat_as_char)?;
            Some(match control {
                Control::Table(table) => {
                    let (across, down) = (table.outer_margin_left + table.outer_margin_right, table.outer_margin_top + table.outer_margin_bottom);
                    (common.width as Hu + Hu::from(across), table.seat_height() as Hu + Hu::from(down))
                }
                _ => (common.width as Hu, common.height as Hu + Hu::from(common.margin.top) + Hu::from(common.margin.bottom)),
            })
        };
        let objects = para.controls.iter().filter(|_| !crate::renderer::float_placement::para_has_real_text(para)).filter_map(object);
        let (width, tallest) = objects.fold((0, 0), |(width, height), own| (width.max(own.0), height.max(own.1)));
        let height = anchor_line_reach(para, styles, self.dpi).1.max(1.0).max(self.record_px(tallest));
        for _ in 0..8_192 {
            if st.current_items.is_empty() {
                break;
            }
            let top = st.current_height + before;
            // 다음 단 맨 위에 어울림 조각이 기다리면 이 단에 안 드는 개체 줄은 먼저 단을 넘겨 조각을 놓는다. 옛 계획은 자리를 정한 뒤에 단을 넘겨 표 위에 표가 얹힌다(공개 문서
            // `issue6128` 0/34 를 키우면 문단 51 의 표).
            let waits = tallest > 0 && st.queued_record_tables.iter().any(steps_by_piece) && !body_fits_below(top + height, st.available_height(), self.dpi);
            if !waits && !self.line_goes_on(st, top, height, width) {
                break;
            }
            self.next_column_before(st, (paragraphs, composed), styles, tables, storage)?;
            if waits {
                break;
            }
        }
        Ok(())
    }

    /// 이 단의 `top` 에서 자리를 찾는 높이 `height`, 폭 `width` 의 줄이 다음 조각이 남은 표에 밀려 다음 단으로 가는가(밀림 상태 2).
    fn line_goes_on(&self, st: &TypesetState, top: f64, height: f64, width: Hu) -> bool {
        use crate::renderer::layout_frame::{LayoutFrame, PARAGRAPH_MIN_BOX_WIDTH_HWP};
        let exclusions: Vec<FrameExclusion> = st.placement_list.line_exclusions().collect();
        if !exclusions.iter().any(|exclusion| exclusion.more) {
            return false;
        }
        let column = st.inline_flow_column();
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, self.dpi);
        let (left, right) = (hu(column.x), hu(column.x + column.width));
        let mut frame = LayoutFrame::new(left..right, hu(column.y + top), exclusions);
        frame.minimum_width = width.max(PARAGRAPH_MIN_BOX_WIDTH_HWP).min(right - left);
        frame.carve(hu(height).max(1));
        frame.push() == Some(crate::renderer::list_layout::Push::Next)
    }

    fn next_column_before<S: Storage>(
        &self,
        st: &mut TypesetState,
        (paragraphs, composed): (&[Paragraph], &[ComposedParagraph]),
        styles: &ResolvedStyleSet,
        tables: &[MeasuredTable],
        storage: &S,
    ) -> Result<(), S::Error> {
        st.advance_column_or_new_page_with_storage(storage)?;
        self.drain_fill_column_entry_queue_parts(st, paragraphs, composed, styles, tables);
        Ok(())
    }
}

/// 물리 줄 `[from, to)` 의 조각들(시작, 폭).
fn spans_of(plan: &InlineFlowPlan, from: usize, to: usize) -> Vec<(i32, i32)> {
    let rows = plan.text_rows.as_deref().unwrap_or_default();
    rows.get(from..to.min(rows.len())).unwrap_or_default().iter().map(|row| (row.column_start, row.segment_width)).collect()
}

/// 계획의 줄 뒤에 '다음 줄은 `utf16` 에서 시작한다'만 말하는 줄을 단다.
fn end_rows_at(plan: &mut InlineFlowPlan, utf16: u32) {
    let Some(rows) = &mut plan.text_rows else { return };
    let Some(last) = rows.last().cloned() else { return };
    let count = rows.len();
    rows.push(crate::model::paragraph::LineSeg { text_start: utf16, ..last });
    for list in [&mut plan.text_line_top_extra, &mut plan.text_line_body] {
        if list.len() == count {
            let same = list[count - 1];
            list.push(same);
        }
    }
}

/// 조각 `[from, to)` 에 든 물리 줄마다 첫 조각의 번호.
fn row_starts(plan: &InlineFlowPlan, from: usize, to: usize) -> Vec<usize> {
    let rows = plan.text_rows.as_deref().unwrap_or_default();
    let (mut at, mut out) = (from, Vec::new());
    while at < rows.len().min(to) {
        out.push(at);
        at = record_rows::row_end(rows, at);
    }
    out
}
