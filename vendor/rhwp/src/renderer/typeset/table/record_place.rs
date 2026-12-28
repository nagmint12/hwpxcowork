//! [hwpx-cowork] 2026-12-24 새 구조로 짠 떠 있는 표를 쪽에 놓는다(못 놓으면 다음 쪽 대기열로).
//!
//! 표 조각은 (표, 남은 높이 A, 이어 놓기)만의 함수다(`list_layout::lay_page_piece`). 여기서는 A 를 셈하고, 나온 조각을 이 단에 받을지 정하고,
//! 받은 조각을 기록(`PlacedPiece`)·쪽 항목·쪽 배치 목록에 남긴다. 행 높이·행 나눔은 여기서 다시 셈하지 않는다.
//!
//! 자리의 셈은 모두 단 위끝 기준 정수 HU 이고, 흐름(px)과 오가는 자리는 `hu`·`px` 둘뿐이다. 진단 그림자(`list_layout::shadow`)와 같은 자리식·같은
//! 겹침 피하기를 쓴다 — 그림자가 한/글과 견준 답이 그대로 제품의 답이다.
use super::super::controls::paragraph_flow::TableParagraphInput;
use super::super::state::record_notes::RecordNote;
use super::super::state::record_queue::{FloatFacts, QueuedInput};
use super::super::{fit_boundary::body_fits_below, inline_flow::row_bottom, TypesetEngine, TypesetState};
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::table::Table;
use crate::renderer::composer::ComposedParagraph;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::inline_flow::InlineFlowPlan;
use crate::renderer::line_pieces::{record_anchor_line_stays, AnchorList};
use crate::renderer::list_layout::{
    candidate, lay_page_piece, layer_object, placed_before, table_spec, tally, Halt, Hu,
    NestedTable, PageSite, Seating, TableCarry, TableOut, TablePieceRecord, RESUMED,
};
use crate::renderer::object_alignment::{table_box_of_width_hu, ObjectBox};
use crate::renderer::page_placement_list::{PagePlacementList, PlacementCandidate};
use crate::renderer::pagination::{PageItem, PlacedPiece};
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::HWPUNIT_PER_INCH;
use crate::storage::Storage;
use std::sync::Arc;

/// 대기열이 한 조각도 줄지 않은 단에서 앞 개체에 밀린 수의 한도(쪽마다 되풀이되는 쪽 기준 개체). 앞 표가 놓여 차례를 기다린 단은 세지 않는다 — 다음 단에는 그 표가
/// 없으므로 끝이 있다. 한도에 닿으면 앞 개체를 피하지 않고 제자리에 둔다(글을 잃지 않게).
const MAX_STUCK_COLUMNS: usize = 8;

/// 놓을 표 하나.
#[derive(Clone, Copy)]
struct Float<'a> {
    para_idx: usize,
    control: usize,
    host: &'a Paragraph,
    table: &'a Table,
    measured: &'a MeasuredTable,
    styles: &'a ResolvedStyleSet,
    facts: &'a FloatFacts,
}

impl Float<'_> {
    /// 표의 차지 상자 — `object_box_hu(표, None, false)` 와 같다. 흐름 폭은 한 번만 구한다.
    fn object_box(&self) -> Option<ObjectBox> {
        (!self.table.common.treat_as_char).then(|| table_box_of_width_hu(self.table, self.facts.flow_width(self.table), None, None, false))
    }
}

/// 이어 놓는 표가 어디서 왔는가.
#[derive(Clone, Copy)]
enum Input<'a> {
    /// 문단을 조판하는 중 — 구역의 (문단, 구성, 측정).
    Section((&'a [Paragraph], &'a [ComposedParagraph], &'a [MeasuredTable])),
    /// 대기열에서 꺼냄.
    Queued(&'a Arc<QueuedInput>),
}

/// 한 조각을 놓은 답.
enum Placement {
    /// 남은 조각의 입력과 차지 상자의 아래끝(단 위끝 기준).
    Placed(Option<TableCarry>, Hu),
    /// 이 단에 못 놓는다(0x200).
    Deferred,
}

/// 이 문단에 떠 있는 표가 있는가(측정에 든 것).
pub(in crate::renderer::typeset) fn has_record_floats(
    para_idx: usize,
    para: &Paragraph,
    measured_tables: &[MeasuredTable],
) -> bool {
    para.controls.iter().enumerate().any(|(control, object)| {
        matches!(object, Control::Table(table) if !table.common.treat_as_char) && measured_of(measured_tables, para_idx, control).is_some()
    })
}

fn measured_of(measured_tables: &[MeasuredTable], para_idx: usize, control: usize) -> Option<&MeasuredTable> {
    measured_tables
        .iter()
        .find(|m| m.para_index == para_idx && m.control_index == control)
        .filter(|m| m.seating != Seating::Inline && m.whole.is_some())
}

impl TypesetEngine {
    /// 단 위끝 기준 px → HU. 흐름은 정수 HU 의 합을 px 로 쌓은 값이라 반올림해야 제 값이 나온다(시험지 q02: 끝수를 버리면 19,799 ↔ 한/글 19,800).
    fn record_hu(&self, px: f64) -> Hu {
        (px * HWPUNIT_PER_INCH / self.dpi).round() as Hu
    }

    fn record_px(&self, hu: Hu) -> f64 {
        crate::renderer::hwpunit_to_px(hu, self.dpi)
    }

    /// 목록 스타일. 본문과 다른 글꼴을 고르는 문서에서는 사본이 크므로 엔진이 하나를 쥐고 함께 쓴다.
    pub(in crate::renderer::typeset) fn record_styles(&self, styles: &ResolvedStyleSet) -> Arc<ResolvedStyleSet> {
        let key = (std::ptr::from_ref(styles) as usize, styles.section_tab_key());
        let mut kept = self.record_list_styles.borrow_mut();
        match kept.as_ref().filter(|(known, _)| *known == key) {
            Some((_, lists)) => lists.clone(),
            None => {
                let lists = Arc::new(styles.for_lists().into_owned());
                *kept = Some((key, lists.clone()));
                lists
            }
        }
    }

    fn lay_record_piece(&self, it: Float<'_>, carry: Option<&TableCarry>, a: Option<Hu>, force: bool) -> Result<TableOut, Halt> {
        let whole = it.measured.whole.as_deref().ok_or(Halt::PIECE_STALLED)?;
        let lists = self.record_styles(it.styles);
        let styles = &*lists;
        let spec = match (&it.measured.spec, it.facts.spec.get()) {
            (Some(spec), _) => &**spec,
            (None, Some(spec)) => spec,
            // 작업자에게서 받은 측정에는 바뀌지 않는 입력이 없다.
            (None, None) => {
                let made = table_spec(it.table, styles)?;
                it.facts.spec.get_or_init(|| made)
            }
        };
        let cx = whole.setup.cx(styles, self.dpi);
        let laid = lay_page_piece(&cx, it.table, spec, whole, carry, a, force);
        match laid {
            Ok(TableOut::NoFit) if !force => return laid,
            Ok(TableOut::Placed { .. }) => return laid,
            // 이어 놓기는 늘 한 행은 둔다.
            Ok(TableOut::NoFit) => tally("piece.stalled"),
            Err(_) => tally("late_halt"),
        }
        // 한도 없이는 다 짜졌던 표다. 글을 잃지 않게 남은 것을 한 조각으로 둔다(위 셈이 0 이어야 한다).
        lay_page_piece(&cx, it.table, spec, whole, carry, None, true)
    }

    /// 이 단에서 표가 받는 자리의 재료. `top` = 문단 위끝.
    fn record_site(&self, st: &TypesetState, para: usize, top: f64) -> PageSite {
        let (body, paper) = st.object_sheets();
        PageSite {
            limited: st.object_height(),
            full: st.base_available_height(),
            top,
            area: st.inline_flow_column(),
            body,
            paper,
            earlier: st.placement_list.clone(),
            bands: st.visible_float_exclusions.iter().map(|band| (band.para_index, band.top, band.bottom)).collect(),
        }
    }

    /// 조각 하나를 놓아 본다. 받지 못하면 상태를 바꾸지 않는다. `at` = 놓을 자리(문단 위끝 + 세로 오프셋, 이어 놓기면 단 위끝).
    #[allow(clippy::too_many_arguments)]
    fn place_record_piece<S: Storage>(
        &self,
        st: &mut TypesetState,
        it: Float<'_>,
        site: &PageSite,
        at: Hu,
        carry: Option<&TableCarry>,
        force: bool,
        settle: bool,
        storage: &S,
    ) -> Result<Placement, S::Error> {
        let common = &it.table.common;
        // 나눌 수 없는 표는 A 를 받지 않는다. 이어 놓는 조각의 A 는 단 전체다.
        let limit = self.record_hu(if common.flow_with_text { site.limited } else { site.full });
        let whole = carry.is_none() && st.band_keeps_table_whole((it.para_idx, it.control));
        let budget = (it.facts.can_split(it.table) && !whole).then(|| (limit - 1 - if force { 0 } else { at }).max(0));
        let Ok(TableOut::Placed { w, h, table: made, next, .. }) = self.lay_record_piece(it, carry, budget, force) else {
            return Ok(Placement::Deferred);
        };
        let column = self.record_hu(site.area.y);
        let lists = self.record_styles(it.styles);
        let setup = it.measured.whole.as_deref().map(|whole| whole.setup).unwrap_or_default();
        let cx = setup.cx(&lists, self.dpi);
        let object = &it.host.controls[it.control];
        let own = candidate(&cx, it.host, (it.para_idx, it.control), object, site, Some(it.measured), Some(it.facts.flow_width(it.table)));
        // 앞 개체에 걸리면 그 아래로. A 는 밀리기 전 자리로 이미 정해졌다.
        let y = own.as_ref().map_or(at, |own| {
            // [hwpx-cowork] 2026-12-25 이어지는 조각은 겹쳐도 단 위끝이다(한/글 2022 시험지 `t5_rest` k1-push-sq·tb).
            if carry.is_some() {
                return at;
            }
            let moved = PlacementCandidate { vertical: column + at..column + at + h, ..own.clone() };
            let before: PagePlacementList = placed_before(site, self.dpi);
            before.push_below_earlier(&moved, it.styles.flow_options.require_both_overlap) - column
        });
        // 끝내 못 피하는 개체와는 겹쳐 놓는다 — 밀린 자리에 두면 단 아래(종이 밖)라 글이 안 보인다.
        let y = if settle && y + h > limit { at } else { y };
        // 다 짜진 조각도 이 검사로 물린다. 이어 놓기는 밀렸을 때만 본다.
        if !(y + h - 1 < limit || settle || force && y == at) {
            return Ok(Placement::Deferred);
        }
        let left = own.map_or(self.record_hu(site.area.x), |own| own.horizontal.start);
        self.commit_record_piece(st, it, (left, column + y), (w, h), y + h, budget, made, next.as_ref(), storage)?;
        Ok(Placement::Placed(next, y + h))
    }

    /// 받은 조각을 남긴다 — 기록, 쪽 항목, 쪽 배치 목록. 단을 닫기 전이어야 그 단의 것이 된다. `corner` = 차지 상자의 왼쪽 위(쪽 절대 HU).
    #[allow(clippy::too_many_arguments)]
    fn commit_record_piece<S: Storage>(
        &self,
        st: &mut TypesetState,
        it: Float<'_>,
        corner: (Hu, Hu),
        size: (Hu, Hu),
        flow_after: Hu,
        budget: Option<Hu>,
        made: NestedTable,
        next: Option<&TableCarry>,
        storage: &S,
    ) -> Result<(), S::Error> {
        let key = (it.para_idx, it.control);
        let column = st.inline_flow_column();
        let own = (corner.0 - self.record_hu(column.x), corner.1 - self.record_hu(column.y));
        let seated = free::is_free_kind(it.measured).then(|| self.listed_box(st, it, own, size, next.is_some(), &made));
        let shape = it.measured.whole.as_deref().map(|whole| whole.shape).unwrap_or_default();
        let placed = PlacedPiece::seated(made, next.cloned(), own, flow_after, budget, shape);
        let item = placed_item(key, it.table, &placed.record);
        st.record_piece(key, Arc::new(placed));
        st.append_item_with_storage(item, storage)?;
        // 남은 조각이 있는 띠에 걸린 줄은 다음 단으로 간다 — 띠를 단 끝까지로 남긴다.
        // 목록의 자리는 줄 짓기가 줄 위끝을 바꾸는 식(px 를 버림한 쪽 절대 HU)과 같게 적는다. 반올림한 값이면 띠 아래끝에 바로 선 줄이 1HU 걸려 '깎인
        // 줄'이 된다(`wmf-zero-advance` 문단 357: 쪽 끝의 숨기는 빈 줄이 다음 쪽으로 넘어갔다).
        let to_page = |y: Hu| crate::renderer::px_to_hwpunit(column.y + self.record_px(y), self.dpi);
        let line_bottom = if next.is_some() { crate::renderer::px_to_hwpunit(column.y + st.base_available_height(), self.dpi) } else { 0 };
        let (across, down) = (corner.0..corner.0 + size.0, to_page(own.1)..to_page(own.1 + size.1));
        match seated {
            // [hwpx-cowork] 2026-12-25 다단의 자리차지: 단보다 넓은 표는 옆 단의 줄도 막는다 — 단 폭 띠 대신 차지 상자 그대로.
            Some(seated) => st.list_seated_box(&seated),
            None => st.register_record_box(key, &it.host.controls[it.control], it.object_box(), across, down, line_bottom),
        }
        Ok(())
    }

    /// 다음 단들에 남은 조각을 이어 놓는다. 남은 조각이 있는 표가 있으면 그 단의 뒤 줄은 모두 다음 단으로 가므로 앵커 줄과 뒤 글은 어차피
    /// 마지막 조각 아래다. `advance` 가 거짓이면 지금 단부터 놓는다(대기열에서 꺼낸 표). → 마지막 조각의 아래끝. 앞 개체에 밀려 이 단에 못 드는 조각은
    /// 대기열로 돌아가고 이 단의 글은 계속 흐른다 — 그때는 `None` 이다.
    #[allow(clippy::too_many_arguments)]
    fn run_record_pieces<S: Storage>(
        &self,
        st: &mut TypesetState,
        it: Float<'_>,
        mut carry: Option<TableCarry>,
        mut advance: bool,
        mut pushed: usize,
        line: Option<Hu>,
        input: Input<'_>,
        storage: &S,
    ) -> Result<Option<Hu>, S::Error> {
        loop {
            if advance {
                st.advance_past_record_piece(storage)?;
                // 새 단은 앞 문단이 넘긴 것부터. 새 길의 대기열은 단을 바꿀 때 이미 놓였다.
                if let Input::Section(flow) = input {
                    self.drain_fill_column_entry_queue_parts(st, flow.0, flow.1, it.styles, flow.2);
                }
            }
            advance = true;
            let mut site = self.record_site(st, it.para_idx, 0.0);
            // [hwpx-cowork] 2026-12-26 아직 한 조각도 못 놓은 표는 옛 대기열이 이 단에 먼저 놓은 개체 아래로 간다. 나뉜 표의 나머지 조각은 한/글도 피하지 않고 단 맨 위에
            // 겹쳐 둔다(한/글 2022 시험지 `p2_queue` 옛+두표 20,166 아래 ↔ `p4_split` 옛+나뉜표 0).
            let carried = st.carried_frame_bands();
            if carry.is_none() {
                site.bands.extend(carried.iter().copied());
            }
            // 아직 한 조각도 못 놓은 표가 '앵커와 함께'면 다음 단에서도 제 오프셋만큼 내려온다.
            let common = &it.table.common;
            let at = if carry.is_none() && common.prevent_page_break != 0 { self.record_offset(it) } else { 0 };
            let settle = pushed >= MAX_STUCK_COLUMNS;
            let placed = self.place_record_piece(st, it, &site, at, carry.as_ref(), true, settle, storage)?;
            if let (Some(top), Placement::Placed(..)) = (line, &placed) {
                st.record_anchor_line((it.para_idx, it.control), top); // 첫 조각에만 적힌다
            }
            match placed {
                Placement::Placed(None, bottom) => {
                    // [hwpx-cowork] 2026-12-26 옛 대기열이 이 단에 먼저 놓은 개체가 조각보다 아래까지 가면 뒤 줄은 그 아래다(줄은 두 띠를 모두 피한다. 한/글 2022 시험지 `h01_pec` 문단 14~16: 쪽 끝에서 넘어온 그림 0~30,000 과
                    // 나뉜 표의 끝 조각 0~25,766, 뒤 글 30,000 ↔ 그림 위 25,766).
                    let mut end = self.record_px(bottom);
                    while let Some(band) = carried.iter().find(|(_, top, band)| *top <= end + 0.5 && end + 0.5 < *band) {
                        end = band.2;
                    }
                    return Ok(Some(self.record_hu(end)));
                }
                Placement::Placed(next, _) => {
                    carry = next;
                    pushed = 0;
                }
                Placement::Deferred => {
                    let own = match input {
                        Input::Section(flow) => self.queued_input(it, flow.0),
                        Input::Queued(own) => own.clone(),
                    };
                    // [hwpx-cowork] 2026-12-25 이 단에 무엇이든 놓였으면(앞 표, 옛 길 표의 이어지는 조각) 차례를 기다린 것이다 — 놓을 것은 끝이 있으니 언젠가 비켜난다. 그것까지
                    // 세면 한 문단의 떠 있는 표가 열 쪽을 넘길 때 남은 표가 모두 한 쪽에 몰려 종이 밖에 놓였다(반 쪽 표 40개: 한/글 2022 41쪽 ↔ 10쪽).
                    let stuck = usize::from(st.current_items.is_empty() && carried.is_empty());
                    st.queue_record_table((it.para_idx, it.control), carry, own, pushed + stuck);
                    if let Some(top) = line {
                        st.seat_line_on_queued_table((it.para_idx, it.control), top);
                    }
                    return Ok(None);
                }
            }
        }
    }

    fn record_offset(&self, it: Float<'_>) -> Hu {
        crate::renderer::object_alignment::vertical_offset_hu(&it.table.common, it.styles.flow_options.extend_vert_limit)
    }

    /// 대기열에 맡길 입력. 표를 넘기는 때에만 만든다.
    fn queued_input(&self, it: Float<'_>, paragraphs: &[Paragraph]) -> Arc<QueuedInput> {
        let lead = |p: &Paragraph| it.styles.para_styles.get(usize::from(p.para_shape_id)).map_or(0.0, |s| s.spacing_before.max(0.0));
        Arc::new(QueuedInput {
            facts: FloatFacts::default(),
            host: it.host.clone(),
            measured: it.measured.clone(),
            styles: self.record_styles(it.styles),
            leads: Arc::new(paragraphs.iter().map(lead).collect()),
        })
    }

    /// 대기열의 새 길 표를 이 단 맨 위부터 놓는다(이 단의 첫 줄보다 먼저).
    pub(in crate::renderer::typeset) fn step_record_queue(&self, st: &mut TypesetState) {
        let ready = st.take_ready_record_tables();
        if ready.is_empty() && !st.has_frames_behind_due() {
            return;
        }
        // [hwpx-cowork] 2026-12-26 옛 대기열이 먼저 놓은 개체만 있는 단도 아직 줄이 없는 단이다.
        let opened = st.current_height <= 0.5 || st.current_items.is_empty() && !st.carried_frame_bands().is_empty();
        let next = st.fresh_paragraph_after_column();
        let mut last = None;
        for entry in ready {
            self.step_frames_behind(st, Some((entry.para_index, entry.control_index)));
            // [hwpx-cowork] 2026-12-25 어울림과 자유 표는 한 단에 한 조각씩 — 뒤 글이 옆이나 위에 선다(`free.rs`).
            if free::steps_by_piece(&entry) {
                self.step_queued_free_table(st, entry);
                continue;
            }
            let (para_idx, control, own) = (entry.para_index, entry.control_index, entry.own);
            let Some(Control::Table(table)) = own.host.controls.get(control) else { continue };
            let it = Float { para_idx, control, host: &own.host, table, measured: &own.measured, styles: &own.styles, facts: &own.facts };
            let carry = entry.carry.map(Arc::unwrap_or_clone);
            let done = self.run_record_pieces(st, it, carry, false, entry.pushed, entry.line, Input::Queued(&own), &crate::storage::Unbounded);
            let bottom = match done {
                Ok(Some(bottom)) => bottom,
                Ok(None) => continue,
                Err(never) => match never {},
            };
            // [hwpx-cowork] 2026-12-27 앞의 어울림 조각에 밀려 흐름보다 아래에 선 표는 그 위에 빈 자리를 남긴다 — 한/글은 거기부터 글을 세운다(한/글이 저장한 시험지 `v2_all` 문단 22: 어울림 조각 0~1,800 옆의 0 ↔ 다음 쪽).
            let top = st.placement_list.get(para_idx, control).map(|placed| self.record_px(placed.vertical.start - self.record_hu(st.inline_flow_column().y)));
            if let Some(top) = top.filter(|top| *top > st.current_height + 0.5 && st.beside_free_records()) {
                st.leave_record_band(para_idx, (top, self.record_px(bottom)), true);
                last = None;
                continue;
            }
            // 같은 단에 표가 여럿이면 나란히 설 수 있다 — 흐름은 가장 아래끝이다.
            st.align_flow_to(st.current_height.max(self.record_px(bottom)));
            // [hwpx-cowork] 2026-12-27 뒤 문단의 앞 간격은 가장 아래 띠에 묻힌다. 마지막에 놓은 표가 앞 표보다 위에서 끝나면 그 몫을 빼지 않아 뒤 글이 앞 간격만큼
            // 내려갔다(공개 문서 `issue1880_takeplace_host_before` 의 칸에 글을 넣어 저장한 것: 15쪽 끝 빈 줄 한/글 68,730 ↔ 69,230).
            if last.as_ref().is_none_or(|(_, lowest, _)| bottom >= *lowest) {
                last = Some(((para_idx, control), bottom, own.leads.clone()));
            }
        }
        self.step_frames_behind(st, None);
        st.step_record_notes();
        // 이 단이 새 문단으로 시작하면 그 첫 줄은 띠 아래끝에 바로 선다 — 앞 간격은 띠에 묻힌다. 앞 단에서 이어지는 줄에는 앞 간격이 없다.
        if let (Some((key, bottom, leads)), Some(next), true) = (last, next, opened) {
            if self.record_px(bottom) + 0.5 >= st.current_height && st.queued_record_tables.is_empty() {
                let flow = st.current_height - leads.get(next).copied().unwrap_or(0.0);
                st.align_flow_to(flow);
                st.settle_record_flow(key, self.record_hu(flow));
            }
        }
    }

    /// 본문 문단 하나를 줄 고리로 놓는다.
    pub(in crate::renderer::typeset) fn place_body_paragraph<S: Storage>(
        &self,
        st: &mut TypesetState,
        input: TableParagraphInput<'_>,
        storage: &S,
    ) -> Result<(), S::Error> {
        let TableParagraphInput { para_idx, para, measured_tables, styles, paragraphs_all, .. } = input;
        if self.place_loop_paragraph(st, input, storage)? {
            return Ok(());
        }
        // 줄을 채울 폭이 없는 문단(여백이 단보다 넓음): 줄은 구성된 대로 쌓고 개체는 문단 위끝에 기대어 둔다(글도 개체도 잃지 않게).
        let top = st.current_height;
        for (control, object) in para.controls.iter().enumerate() {
            let (Control::Table(table), Some(measured)) = (object, measured_of(measured_tables, para_idx, control)) else { continue };
            self.seat_first_piece(st, Float { para_idx, control, host: para, table, measured, styles, facts: &FloatFacts::default() }, self.record_hu(top), self.record_hu(top), paragraphs_all);
        }
        self.stack_composed_lines(st, input, storage)?;
        for (control_index, object) in para.controls.iter().enumerate() {
            match object {
                Control::Table(table) if table.common.treat_as_char => {
                    let height = measured_tables.iter().find(|m| (m.para_index, m.control_index) == (para_idx, control_index)).map_or(0.0, |m| m.total_height);
                    if !body_fits_below(st.current_height + height, st.available_height(), self.dpi) && !st.current_items.is_empty() {
                        st.advance_column_or_new_page_with_storage(storage)?;
                    }
                    st.append_item_with_storage(PageItem::Table { para_index: para_idx, control_index }, storage)?;
                    st.align_flow_to(st.current_height + height);
                }
                object if layer_object(object) || crate::renderer::list_layout::stacked_object(object) => {
                    st.seat_layer_object((para_idx, control_index), top);
                    st.append_item_with_storage(PageItem::Shape { para_index: para_idx, control_index }, storage)?;
                }
                _ => {}
            }
        }
        Ok(())
    }
}

/// 파일에서 연 뒤 칸을 고친 표인가(칸 글의 줄을 다시 지었거나 행·열·크기를 바꿨다). 표가 아니면 거짓.
pub(crate) fn cells_were_edited(control: &Control) -> bool {
    let Control::Table(table) = control else { return false };
    let rebuilt = |p: &Paragraph| p.file_rows.is_some() || p.stored_text_partition_is_dirty();
    table.reshaped || table.cells.iter().flat_map(|cell| &cell.paragraphs).any(|p| rebuilt(p) || p.controls.iter().any(cells_were_edited))
}

/// 지은 줄 `lines` 가운데 부호 `control` 이 든 줄. 저장 줄을 그대로 쓰는 문단은 저장 줄의 글자 축으로 찾는다(첫 글자 앞의 조판 부호를 빼고 적은 줄이 있다 —
/// `issue8480` 문단 838 의 둘째 줄).
fn line_of_control<S: Storage>(
    host: &Paragraph,
    control: usize,
    lines: &[crate::model::paragraph::LineSeg],
    storage: &S,
) -> Result<usize, S::Error> {
    use crate::renderer::composer::{control_slot_line_index, control_slot_line_index_with_starts_with_storage};
    if lines.len() < 2 {
        return Ok(0);
    }
    let stored = &host.line_segs;
    if lines.len() == stored.len() && lines.iter().zip(stored).all(|(a, b)| a.text_start == b.text_start) {
        return Ok(control_slot_line_index(host, control).unwrap_or(0));
    }
    let starts = lines.iter().map(|row| row.text_start);
    Ok(control_slot_line_index_with_starts_with_storage(host, control, starts, storage)?.unwrap_or(0))
}

/// 놓인 조각의 쪽 항목. 행 범위는 이 조각에 든 행이고, 컷은 행 가운데에서 이어받고 이어지는가만 뜻한다 — 번호를 실으면 옛 함수가 그럴듯한 틀린 값을 읽는다.
pub(crate) fn placed_item((para_index, control_index): (usize, usize), table: &Table, record: &TablePieceRecord) -> PageItem {
    // 글 앞·글 뒤 표는 그림·도형과 같은 층에 그린다.
    if free::layered(table) {
        return PageItem::Shape { para_index, control_index };
    }
    let (piece, cells) = (&record.piece, table.cells.len());
    if piece.k == 0 && !piece.more {
        return PageItem::Table { para_index, control_index };
    }
    let marks = |on: bool| if on { vec![1; cells] } else { Vec::new() };
    let resumed = piece.slots.iter().take(usize::from(piece.cols)).any(|slot| slot.owned() && slot.has(RESUMED));
    let cut = record.next.as_ref().is_some_and(|next| !next.lists.is_empty() || !next.spent.is_empty());
    PageItem::PartialTable {
        para_index,
        control_index,
        start_row: piece.rows.first().map_or(0, |row| usize::from(row.row)),
        end_row: piece.rows.last().map_or(0, |row| usize::from(row.row) + 1),
        is_continuation: piece.k > 0,
        start_cut: marks(resumed),
        end_cut: marks(cut),
        is_block_split: false,
        start_cut_is_block: false,
        row_cursor_is_nested: false,
        end_row_height_override: None,
        start_row_height_override: None,
        straddle_row_relief: Vec::new(),
        straddle_page_bands: Vec::new(),
        fragment_row_heights: None,
        fragment_block_frames: Vec::new(),
        end_row_owns_stored_frame: false,
    }
}

/// 단을 바꾼 자리(`TypesetState::advance_column_or_new_page_with_storage`)에서 대기열의 새 길 표를 먼저 놓는다.
pub(in crate::renderer::typeset) fn drain_record_tables(st: &mut TypesetState) {
    let Some(first) = st.queued_record_tables.first() else { return };
    let styles = first.own.styles.clone();
    let engine = TypesetEngine::new(st.layout.dpi);
    // 대기열이 든 것이 곧 목록 스타일이다 — 다시 베끼지 않는다.
    *engine.record_list_styles.borrow_mut() = Some(((Arc::as_ptr(&styles) as usize, styles.section_tab_key()), styles));
    engine.step_record_queue(st);
}

/// 빈 앵커 줄이 제 표에 밀리지 않고 문단 위끝에 폭 0 으로 남는가. 첫 줄 들여쓰기가 양수면 폭 0 인 조각에 첫 줄이 못 들어 표 아래로
/// 간다(한/글 2022 실측은 `line_pieces::empty_anchor_pushed_by_indent`). 부호를 보는 법은 `line_pieces::record_anchor_line_stays`. 다만 표가 이 단에서 나뉘면(`split`) 그 아래에 줄이 설 자리가 없어 들여쓰기가
/// 있어도 위끝에 남는다(한/글 `issue8485` 3/84 통째 → 줄 46,624 = 표 아래, 3/90 나뉨 → 줄 42,808 = 표 위끝·폭 0).
pub(crate) fn keeps_anchor_line(para: &Paragraph, control: usize, styles: &ResolvedStyleSet, split: bool) -> bool {
    let indented = || styles.para_styles.get(usize::from(para.para_shape_id)).is_some_and(|style| style.indent > 0.0);
    record_anchor_line_stays(para, Some(control), styles, AnchorList::Other) && (split || !indented())
}

pub(in crate::renderer::typeset) mod free;
mod lines;
mod shared;
mod stacked; // [hwpx-cowork] 2026-12-27
pub(in crate::renderer::typeset) mod objects;
pub(in crate::renderer::typeset) mod saved_lines;
#[cfg(test)]
mod hangul_tests;
#[cfg(test)]
mod plate_tests;
#[cfg(test)]
mod stacked_tests; // [hwpx-cowork] 2026-12-27
#[cfg(test)]
mod tests;
