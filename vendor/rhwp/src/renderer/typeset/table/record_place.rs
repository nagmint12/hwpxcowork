//! [hwpx-cowork] 2026-12-24 새 구조로 짠 떠 있는 표를 쪽에 놓는다(못 놓으면 다음 쪽 대기열로).
//!
//! 표 조각은 (표, 남은 높이 A, 이어 놓기)만의 함수다(`list_layout::lay_page_piece`). 여기서는 A 를 셈하고, 나온 조각을 이 단에 받을지 정하고,
//! 받은 조각을 기록(`PlacedPiece`)·쪽 항목·쪽 배치 목록에 남긴다. 행 높이·행 나눔은 여기서 다시 셈하지 않는다.
//!
//! 자리의 셈은 모두 단 위끝 기준 정수 HU 이고, 흐름(px)과 오가는 자리는 `hu`·`px` 둘뿐이다. 진단 그림자(`list_layout::shadow`)와 같은 자리식·같은
//! 겹침 피하기를 쓴다 — 그림자가 한/글과 견준 답이 그대로 제품의 답이다.
use super::super::controls::paragraph_flow::{anchor_line_reach, TableParagraphInput};
use super::super::state::record_notes::RecordNote;
use super::super::state::record_queue::QueuedInput;
use super::super::{fit_boundary::body_fits_below, inline_flow::row_bottom, TypesetEngine, TypesetState};
use crate::model::control::Control;
use crate::model::paragraph::{ColumnBreakType, Paragraph};
use crate::model::table::Table;
use crate::renderer::composer::ComposedParagraph;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::inline_flow::InlineFlowPlan;
use crate::renderer::line_pieces::{record_anchor_line_stays, AnchorList};
use crate::renderer::list_layout::{
    can_split, candidate, lay_page_piece, layer_object, placed_before, table_spec, tally, Halt, Hu,
    NestedTable, PageSite, Seating, TableCarry, TableOut, TablePieceRecord, RESUMED,
};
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

/// 문단의 글 앞·글 뒤 그림·도형, 부호 차례대로.
fn layers_of(para: &Paragraph) -> impl Iterator<Item = usize> + '_ {
    para.controls.iter().enumerate().filter(|(_, object)| shared::shown_by_an_item(object)).map(|(control, _)| control)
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
        let made;
        let spec = match &it.measured.spec {
            Some(spec) => &**spec,
            // 작업자에게서 받은 측정에는 바뀌지 않는 입력이 없다.
            None => {
                made = table_spec(it.table, styles)?;
                &made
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
        let budget = (can_split(it.table) && !whole).then(|| (limit - 1 - if force { 0 } else { at }).max(0));
        let Ok(TableOut::Placed { w, h, table: made, next, .. }) = self.lay_record_piece(it, carry, budget, force) else {
            return Ok(Placement::Deferred);
        };
        let column = self.record_hu(site.area.y);
        let lists = self.record_styles(it.styles);
        let setup = it.measured.whole.as_deref().map(|whole| whole.setup).unwrap_or_default();
        let cx = setup.cx(&lists, self.dpi);
        let object = &it.host.controls[it.control];
        let own = candidate(&cx, it.host, (it.para_idx, it.control), object, site, Some(it.measured));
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
            None => st.register_record_box(key, &it.host.controls[it.control], across, down, line_bottom),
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
            let it = Float { para_idx, control, host: &own.host, table, measured: &own.measured, styles: &own.styles };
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

    /// 지금 흐름 자리에서 지은 이 문단의 글줄(개체는 이 단의 목록에 이미 놓인 것만 피한다). 저장 줄이 그 조각에 맞으면 저장 줄의 글 나눔을 쓴다
    /// (`object_place::place_paragraph_objects` 와 같은 승인).
    fn record_host_rows<S: Storage>(
        &self,
        st: &TypesetState,
        it: (usize, &Paragraph),
        styles: &ResolvedStyleSet,
        (measured_tables, line_grid): (&[MeasuredTable], i32),
        storage: &S,
    ) -> Result<Option<InlineFlowPlan>, S::Error> {
        let (para_idx, para) = it;
        let mut input = st.inline_flow_input(st.current_height, true);
        input.host_text_only = true;
        input.any_head = true;
        input.line_grid = line_grid;
        let plan = super::super::inline_flow::plan::build_plan_with_storage(
            input, para, para_idx, styles, measured_tables, self.dpi, storage,
        )?;
        let Some(mut plan) = plan else { return Ok(None) };
        let stored = crate::renderer::inline_flow::record_rows::takes_stored_rows(para, styles);
        if let (true, Some(planned)) = (stored, plan.text_rows.as_deref()) {
            if let Some(mut rows) = crate::renderer::composer::recut_stored_line(&para.line_segs, planned, plan.carved) {
                // [hwpx-cowork] 2026-12-26 깎이지 않은 줄의 자리는 저장된 줄 사이가 아니라 글의 높이와 간격으로 잰다(상자의 높이가 아니다: 공개 문서
                // `issue10087` 문단 1304 의 셋째 줄은 상자 1,200 · 글 1,100 이고 다음 줄은 1,100 + 간격 아래다).
                // 저장된 줄 사이에는 이 문단의 표가 민 몫이 들어 있어, 둘째 줄에 기대는 표가 제 높이만큼 더 내려갔다(한/글 2022 시험지 `m5_only` mid2-only 를 한/글이 다시 저장한 것:
                // 3,960 ↔ 7,960).
                if !plan.carved && plan.text_line_grid.is_none() {
                    for at in 1..rows.len() {
                        let above = &rows[at - 1];
                        let y = if rows[at].is_first_segment() { above.vertical_pos + above.standing_height() + above.line_spacing } else { above.vertical_pos };
                        rows[at].vertical_pos = y;
                    }
                }
                let style = styles.para_styles.get(usize::from(para.para_shape_id));
                let (before, after) = style.map_or((0.0, 0.0), |s| (s.spacing_before, s.spacing_after));
                plan.adopt_stored_rows(rows, before, after, self.dpi);
            }
        }
        Ok(Some(plan))
    }

    /// 표가 기대는 자리: 부호가 첫 줄에 있으면 문단 위끝(앞 간격은 들지 않는다), 뒤 줄에 있으면 그 줄의 위끝. 표를 놓기 **전에** 지은 줄에서
    /// 읽는다 — 저장된 줄은 이 표에 밀린 뒤의 자리일 수 있다(한/글 `issue6184` 문단 38: 1,800 ↔ 8,663).
    fn record_anchor<S: Storage>(
        &self,
        (host, control): (&Paragraph, usize),
        styles: &ResolvedStyleSet,
        rows: Option<&InlineFlowPlan>,
        top: f64,
        storage: &S,
    ) -> Result<(usize, f64), S::Error> {
        let Some((plan, lines)) = rows.and_then(|plan| Some((plan, plan.text_rows.as_deref()?))) else {
            return Ok((0, top));
        };
        let line = line_of_control(host, control, lines, storage)?;
        if line == 0 {
            return Ok((0, top));
        }
        let style = styles.para_styles.get(usize::from(host.para_shape_id));
        let before = plan.text_spacing_before.unwrap_or_else(|| style.map_or(0.0, |s| s.spacing_before));
        let down = lines.get(line).map_or(0, |row| row.vertical_pos.max(0));
        Ok((line, plan.start + before + self.record_px(down)))
    }

    /// 앵커 줄 `line` 의 본문 각주 가운데 부호가 `until` 앞이고 아직 모으지 않은 것을 `notes` 에 더한다(한/글 2022 `n02_anchor` h: 한 줄의 칸 각주와 본문 각주가
    /// 부호 차례대로 한꺼번에 놓인다). 문단 뒤에 따로 등록하면 글줄 끝만 보아 표 조각을 덮는다(공개 간장 문서 0/962·0/1000). 앞 줄의 것은 돌려준다 — 그 줄을 놓을
    /// 때 이미 자리를 잡았으므로 이 줄의 표는 그만큼 준 한도를 받는다.
    #[allow(clippy::too_many_arguments)]
    fn gather_anchor_notes<S: Storage>(
        &self,
        st: &mut TypesetState,
        it: Float<'_>,
        line: usize,
        rows: Option<&InlineFlowPlan>,
        line_grid: i32,
        until: usize,
        notes: &mut Vec<RecordNote>,
        storage: &S,
    ) -> Result<Vec<RecordNote>, S::Error> {
        let mut earlier = Vec::new();
        for (index, control) in it.host.controls.iter().enumerate().take(until) {
            let Control::Footnote(note) = control else { continue };
            let known = st.line_registered_notes.contains(&(it.para_idx, index));
            if known || st.col_count != 1 {
                continue;
            }
            let own = match rows.and_then(|plan| plan.text_rows.as_deref()) {
                Some(lines) => line_of_control(it.host, index, lines, storage)?,
                None => crate::renderer::composer::control_slot_line_index(it.host, index).unwrap_or(0),
            };
            if own > line {
                continue;
            }
            let note = self.record_line_note(st, note, (it.para_idx, index), it.styles, line_grid);
            if own == line { notes.push(note) } else { earlier.push(note) }
            st.mark_line_note_registered(it.para_idx, index);
        }
        Ok(earlier)
    }

    /// 앵커 줄 `owner` 의 각주를 그 줄 아래로 놓는다. `level` = 이미 아는 줄 아래끝(단 위끝 기준), 없으면 지금 띠를 피해 지은 줄에서 읽는다. 그 줄이 이 단에 들지 않으면
    /// `notes` 에 남긴다 — 줄을 놓은 단에서 놓는다.
    fn leave_anchor_notes<S: Storage>(
        &self,
        st: &mut TypesetState,
        host: (usize, &Paragraph),
        styles: &ResolvedStyleSet,
        measure: (&[MeasuredTable], i32),
        (owner, level): (usize, Option<f64>),
        notes: &mut Vec<RecordNote>,
        storage: &S,
    ) -> Result<(), S::Error> {
        if notes.is_empty() {
            return Ok(());
        }
        let bottom = match level {
            Some(bottom) => Some(bottom),
            None => self.record_host_rows(st, host, styles, measure, storage)?.map(|plan| {
                let before = styles.para_styles.get(usize::from(host.1.para_shape_id)).map_or(0.0, |s| s.spacing_before);
                row_bottom(&plan, owner, plan.text_spacing_before.unwrap_or(before), self.dpi)
            }),
        };
        if let Some(bottom) = bottom.filter(|bottom| body_fits_below(*bottom, st.available_height(), self.dpi)) {
            st.queue_record_notes(notes.drain(..));
            st.step_record_notes_below_line(bottom);
        }
        Ok(())
    }

    /// 옛 길로 가는 표 문단이, 앞 문단의 남은 조각이 있는 표의 띠에 첫 줄이 걸리면 그 줄부터 다음 단이다. 글 문단은 줄 짓기가 같은 띠를
    /// 보고 스스로 넘어가지만 옛 표 길은 띠 아래끝(= 단 끝)에 줄을 그냥 둔다(한/글 `issue4514` 문단 119: 다음 쪽 12,864 ↔ 앞 쪽 바닥 72,848).
    pub(in crate::renderer::typeset) fn leave_blocked_column<S: Storage>(
        &self,
        st: &mut TypesetState,
        input: &TableParagraphInput<'_>,
        storage: &S,
    ) -> Result<(), S::Error> {
        if st.queued_record_tables.iter().all(|entry| entry.carry.is_none()) || st.current_items.is_empty() {
            return Ok(());
        }
        let before = input.styles.para_styles.get(usize::from(input.para.para_shape_id)).map_or(0.0, |s| s.spacing_before);
        let line = st.current_height + before;
        let height = anchor_line_reach(input.para, input.styles, self.dpi).1.max(1.0);
        let end = st.base_available_height();
        let blocked = |band: &crate::renderer::typeset::VisibleFloatExclusion| band.bottom + 0.5 >= end && band.top < line + height;
        // 흐름이 이미 단 끝이면(앵커 줄이 띠에 바로 이어진 표) 남길 띠가 없다 — 그래도 줄이 설 자리는 마지막 조각 아래다.
        if line + 0.5 >= end || st.visible_float_exclusions.iter().any(blocked) {
            st.advance_column_or_new_page_with_storage(storage)?;
            self.drain_fill_column_entry_queue_parts(st, input.paragraphs_all, input.composed_all, input.styles, input.measured_tables);
        }
        Ok(())
    }

    /// 떠 있는 표만 든 문단(2·3종). 문단째 새 길이 맡는다 — 표를 문서 차례로 놓고, 놓인 띠를 피해 글줄을 짓는다.
    pub(in crate::renderer::typeset) fn place_record_paragraph<S: Storage>(
        &self,
        st: &mut TypesetState,
        input: TableParagraphInput<'_>,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [hwpx-cowork] 2026-12-25 6종 표가 달렸거나 그 옆에 서는 문단은 줄 고리로(`free.rs`).
        if self.loops_lines(st, &input, storage)? && self.place_loop_paragraph(st, input, storage)? {
            return Ok(());
        }
        self.place_record_paragraph_from(st, input, false, storage)?;
        // [hwpx-cowork] 2026-12-26 줄 고리가 줄을 지을 수 없는 문단(여백이 단보다 넓음)의 글자처럼 표는 위 길이 모른다 — 문단 아래에 차례로 둔다. 두지 않으면 표가 사라진다.
        let TableParagraphInput { para_idx, para, measured_tables, .. } = input;
        for (control, _) in para.controls.iter().enumerate().filter(|(_, object)| matches!(object, Control::Table(table) if table.common.treat_as_char)) {
            let height = measured_tables.iter().find(|m| (m.para_index, m.control_index) == (para_idx, control)).map_or(0.0, |m| m.total_height);
            if !body_fits_below(st.current_height + height, st.available_height(), self.dpi) && !st.current_items.is_empty() {
                st.advance_column_or_new_page_with_storage(storage)?;
            }
            st.append_item_with_storage(PageItem::Table { para_index: para_idx, control_index: control }, storage)?;
            st.align_flow_to(st.current_height + height);
        }
        Ok(())
    }

    /// `rewound` = 앞 단에서 한 번 물리고 온 문단. 한 문단은 한 번만 물린다.
    fn place_record_paragraph_from<S: Storage>(
        &self,
        st: &mut TypesetState,
        input: TableParagraphInput<'_>,
        mut rewound: bool,
        storage: &S,
    ) -> Result<(), S::Error> {
        let TableParagraphInput { para_idx, para, composed, styles, measured_tables, paragraphs_all, composed_all, .. } = input;
        let floats: Vec<Float<'_>> = para
            .controls
            .iter()
            .enumerate()
            .filter_map(|(control, object)| match object {
                Control::Table(table) => {
                    let measured = measured_of(measured_tables, para_idx, control)?;
                    Some(Float { para_idx, control, host: para, table, measured, styles })
                }
                _ => None,
            })
            .collect();
        let line_grid = crate::renderer::typeset::paragraph::grid::paragraphs_line_grid(paragraphs_all);
        let flow = Input::Section((paragraphs_all, composed_all, measured_tables));
        let mut stays = match floats.as_slice() {
            [only] => keeps_anchor_line(para, only.control, styles, true),
            _ => false,
        };
        let line = loop {
            // 첫 줄이 앞 개체의 띠에 걸리면 띠 아래로 간다.
            let (absorbed, line_height) = anchor_line_reach(para, styles, self.dpi);
            let width = st.prepare_table_paragraph_column(para_idx, absorbed, line_height);
            let line = self.format_paragraph_for_flow_with_storage(
                para, composed, styles, Some(width), styles.hwp3_variant, false, storage,
            )?;
            // 글이 든 문단의 첫 줄도 같은 띠를 피한다(한/글은 줄의 주인을 가리지 않는다). 이 함수는 빈 앵커만 받으므로 빈 문단으로 묻는다.
            let blank = Paragraph::default();
            let asked = if para.text.trim().is_empty() { para } else { &blank };
            st.push_empty_anchor_line_below_computed_bands(para_idx, asked, &line);
            // 첫 줄이 이 단에 들지 않으면 표를 놓기 전에 문단째 다음 단으로 되감는다.
            let height = line.line_heights.first().copied().unwrap_or(0.0);
            let bottom = st.current_height + line.spacing_before + height;
            if rewound || st.current_items.is_empty() || body_fits_below(bottom, st.available_height(), self.dpi) {
                break line;
            }
            rewound = true;
            st.advance_column_or_new_page_with_storage(storage)?;
            self.drain_fill_column_entry_queue_parts(st, paragraphs_all, composed_all, styles, measured_tables);
        };
        let top = st.current_height;
        let anchor_line = self.record_hu(top + line.spacing_before);
        let line_end = top + line.spacing_before + line.line_advances_sum(0..line.line_count()) + line.spacing_after;
        let host = (para_idx, para);
        let measure = (measured_tables, line_grid);
        let column = (st.pages.len(), st.current_column);
        // 줄 고리 계획이 못 짓는 문단 모양(글머리표 등)은 구성된 줄로 센다. 모든 줄이 표 위에서 끝나면 글을 먼저 놓는다 — 문단 항목은 앞 항목이 끝난 자리에서
        // 그려진다(한/글 `issue8480` 문단 838: 줄 3,852·5,832, 표는 둘째 줄 + 3,703).
        let plain = !stays && self.record_host_rows(st, host, styles, measure, storage)?.is_none();
        let rows = line.line_count();
        let plain_anchor = |control: usize| {
            let at = crate::renderer::composer::control_slot_line_index(para, control).unwrap_or(0).min(rows.saturating_sub(1));
            (at, if at == 0 { top } else { top + line.spacing_before + line.line_advances_sum(0..at) })
        };
        let plain_bottom = |at: usize| {
            top + line.spacing_before + line.line_advances_sum(0..at) + line.line_heights.get(at).copied().unwrap_or(0.0)
        };
        let text_end = top
            + line.spacing_before
            + line.line_advances_sum(0..rows.saturating_sub(1))
            + line.line_heights.last().copied().unwrap_or(0.0);
        let clear = |it: &Float<'_>| plain_anchor(it.control).1 + self.record_px(self.record_offset(*it)) + 0.01 >= text_end;
        let above = plain && floats.iter().all(clear);
        let mark = (!rewound && !st.current_items.is_empty()).then(|| st.record_mark(para_idx, para.controls.len()));
        if above {
            st.append_item_with_storage(PageItem::FullParagraph { para_index: para_idx }, storage)?;
        }
        // 이 단에 놓은 띠(단 위끝 기준 위·아래).
        let mut bands: Vec<(f64, f64)> = Vec::new();
        let mut placed_here = false;
        let mut last = None;
        let mut anchored: Option<(usize, f64)> = None;
        let mut split = false;
        // 칸 안 각주의 주인은 앵커 줄이다(한/글 2022 실측 `n02_anchor`): 줄이 놓인 쪽부터, 그 줄과 표 조각 아래로 놓인다. 같은 줄에 기대는 뒤 표의 한도는 앞 표의
        // 각주로 줄지 않는다(`n01_notes` c·d).
        let mut notes: Vec<RecordNote> = Vec::new();
        let level = stays || above;
        // [hwpx-cowork] 2026-12-26 글 앞·글 뒤 그림·도형도 부호 차례에 제 줄에 기대어 놓인다. 본문 제한을 끈 것은 줄이 다 놓인 뒤의 자리에 선다(한/글 2022 시험지 `m2_layer`·`m3_free`).
        let (limited, loose): (Vec<usize>, Vec<usize>) = layers_of(para).partition(|control| layer_object(&para.controls[*control]) && !free::is_free(&para.controls[*control]));
        let row_host = lines::RowHost { para_idx, para, styles, beside_floats: true };
        let mut limited = limited.into_iter().peekable();
        let steps = floats.iter().map(Some).chain([None]);
        for step in steps {
            while let Some(control) = limited.next_if(|control| step.is_none_or(|it| *control < it.control)) {
                let (line, anchor) = if stays || plain {
                    plain_anchor(control)
                } else {
                    let rows = self.record_host_rows(st, host, styles, measure, storage)?;
                    self.record_anchor((para, control), styles, rows.as_ref(), top, storage)?
                };
                let anchor = anchored.filter(|known| known.0 == line).map_or(anchor, |known| known.1);
                self.place_layer_object(st, host, control, anchor, styles, storage)?;
            }
            let Some(it) = step else { break };
            let host_rows = if stays || plain { None } else { self.record_host_rows(st, host, styles, measure, storage)? };
            let (line, anchor) = if stays || plain {
                plain_anchor(it.control)
            } else {
                self.record_anchor((para, it.control), styles, host_rows.as_ref(), top, storage)?
            };
            // 한 줄에 기대는 표들은 같은 자리에서 시작한다 — 앞 표를 놓은 뒤 다시 지은 줄은 그 표에 이미 밀려 있다(한/글 `issue5699` 문단 229: 둘째 표는
            // 첫 표의 차지 상자 바로 아래).
            if let Some((owner, _)) = anchored.filter(|known| known.0 != line) {
                let at = if level { Some(plain_bottom(owner)) } else { None };
                self.leave_anchor_notes(st, host, styles, measure, (owner, at), &mut notes, storage)?;
            }
            let earlier = self.gather_anchor_notes(st, *it, line, host_rows.as_ref(), line_grid, it.control, &mut notes, storage)?;
            if let (false, Some(above)) = (earlier.is_empty(), line.checked_sub(1)) {
                let before = styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0.0, |s| s.spacing_before);
                let bottom = host_rows.as_ref().map_or_else(
                    || plain_bottom(above),
                    |plan| row_bottom(plan, above, plan.text_spacing_before.unwrap_or(before), self.dpi),
                );
                st.queue_record_notes(earlier);
                st.step_record_notes_below_line(bottom);
            }
            let own_notes = self.record_cell_notes(st, it.table, (para_idx, it.control), styles);
            let anchor = anchored.filter(|known| known.0 == line).map_or(anchor, |known| known.1);
            anchored = Some((line, anchor));
            let site = self.record_site(st, para_idx, anchor);
            let at = self.record_hu(anchor) + self.record_offset(*it);
            let key = (para_idx, it.control);
            match self.place_record_piece(st, *it, &site, at, None, false, false, storage)? {
                Placement::Deferred => {
                    // 표만 다음 단으로 간다. 글줄은 이 단에 남고 뒤 글이 이어진다.
                    st.queue_record_table(key, None, self.queued_input(*it, paragraphs_all), 0);
                    st.mark_pre_emitted_host(para_idx);
                    notes.extend(own_notes);
                }
                Placement::Placed(Some(carry), _) if stays && at <= self.record_hu(top) => {
                    st.record_anchor_line(key, anchor_line); // 단을 닫기 전에
                    // 앵커 줄 위에 글이 흐를 자리가 없다 — 바로 이어 놓는다.
                    notes.extend(own_notes);
                    self.gather_anchor_notes(st, *it, line, None, line_grid, para.controls.len(), &mut notes, storage)?;
                    st.queue_record_notes(notes.drain(..));
                    let bottom = self.run_record_pieces(st, *it, Some(carry), true, 0, None, flow, storage)?;
                    last = Some(bottom.map_or(st.current_height, |bottom| self.record_px(bottom)));
                    st.step_record_notes();
                }
                Placement::Placed(carry, bottom) => {
                    placed_here = true;
                    stays = stays && keeps_anchor_line(para, it.control, styles, carry.is_some());
                    if stays {
                        st.record_anchor_line(key, anchor_line);
                    }
                    let end = if carry.is_some() { self.record_px(bottom).max(st.base_available_height()) } else { self.record_px(bottom) };
                    // 단과 가로로 겹치지 않는 표는 줄을 밀지 않는다(한/글은 가로가 겹치는 것만 피한다): 가로 오프셋 70,000 의 표 뒤 문단은 한/글에서 표가 없는 자리
                    // 그대로다(조판 회귀 `A-fe48f44fbe05`: 5,940 ↔ 표 아래 9,963).
                    let blocks = st.placement_list.entries().iter().any(|e| (e.para_index, e.control_index) == key && e.line.is_some());
                    if blocks || carry.is_some() {
                        bands.push((self.record_px(at), end));
                    }
                    notes.extend(own_notes);
                    if carry.is_some() {
                        split = true;
                        st.queue_record_table(key, carry, self.queued_input(*it, paragraphs_all), 0);
                    }
                }
            }
        }
        // 줄이 이 단에 들지 않아 문단째 물릴 때(통째로 놓인 제 표에 밀린 첫 줄, 외톨이줄·문단 보호)는 놓은 표와 대기열에 넣은 표까지 모두 거두고
        // 문단째 다음 단에서 다시 놓는다(`lines.rs`). 거두는 것은 본문 제한 개체뿐이다. 나뉜 표가 있으면 줄은 마지막 조각 아래로 가고, 단의 첫 문단이면 표는
        // 남고 줄만 넘어간다. 한/글 2022 시험지 `r1_anchor`·`r2_*`: 표 55,440~65,440 아래에 줄이 설 322 가 없으면 들여쓴 빈 앵커·필드 끝·글 있는 문단·표 둘 모두
        // 다음 쪽(표 0, 줄 10,000).
        let plan = if stays || above { None } else { self.record_host_rows(st, host, styles, measure, storage)? };
        if let (None, Some((owner, _)), Some(last)) = (&plan, anchored, floats.last()) {
            // 줄 고리가 놓지 않는 문단: 앵커 줄의 각주를 여기서 놓는다.
            self.gather_anchor_notes(st, *last, owner, None, line_grid, para.controls.len(), &mut notes, storage)?;
            let at = if stays || above { Some(plain_bottom(owner)) } else { None };
            self.leave_anchor_notes(st, host, styles, measure, (owner, at), &mut notes, storage)?;
        }
        let end = if !stays {
            match plan {
                Some(plan) => {
                    let owner = anchored.map_or(0, |known| known.0);
                    let mut own: Vec<(usize, RecordNote)> = notes.drain(..).map(|note| (owner, note)).collect();
                    own.extend(self.unplaced_line_notes(st, host, &plan, styles, line_grid, storage)?);
                    own.sort_by_key(|note| note.0);
                    let lines = lines::HostLines {
                        para_idx,
                        para,
                        styles,
                        paragraphs: paragraphs_all,
                        composed: composed_all,
                        tables: measured_tables,
                        notes: own,
                        split,
                        rewindable: mark.is_some(),
                        limited: floats.iter().all(|it| it.table.common.flow_with_text),
                        objects: match plan.text_rows.as_deref() {
                            Some(rows) => {
                                let row = |&control: &usize| Ok((line_of_control(para, control, rows, storage)?, control));
                                loose.iter().map(row).collect::<Result<_, S::Error>>()?
                            }
                            None => loose.iter().map(|&control| (0, control)).collect(),
                        },
                        beside_floats: true,
                    };
                    match (self.place_host_lines(st, plan, lines, storage)?, mark) {
                        (lines::HostEnd::Placed(end), _) => end,
                        (lines::HostEnd::Rewind, mark) => {
                            if let Some(mark) = mark {
                                st.recover_record_tables(para_idx, mark);
                            }
                            st.advance_column_or_new_page_with_storage(storage)?;
                            self.drain_fill_column_entry_queue_parts(st, paragraphs_all, composed_all, styles, measured_tables);
                            return self.place_record_paragraph_from(st, input, true, storage);
                        }
                    }
                }
                None if above => {
                    self.place_row_objects(st, row_host, loose.iter().map(|&control| (control, plain_anchor(control).1)).collect(), storage)?;
                    line_end
                }
                None => {
                    // 줄 기록을 띠 아래에 통째로 둔다. 남은 조각이 있는 띠 아래에는 줄이 설 자리가 없다 — 다음 단에서 마지막 조각 아래다.
                    st.trace_fallback(para_idx, "table.table.frame_host_line_none");
                    let end = st.base_available_height();
                    let below = if bands.iter().any(|band| band.1 >= end) {
                        st.advance_column_or_new_page_with_storage(storage)?;
                        self.drain_fill_column_entry_queue_parts(st, paragraphs_all, composed_all, styles, measured_tables);
                        st.current_height - line.spacing_before
                    } else {
                        bands.iter().fold(top, |y, band| y.max(band.1 - line.spacing_before))
                    };
                    st.align_flow_to(below);
                    st.append_item_with_storage(PageItem::FullParagraph { para_index: para_idx }, storage)?;
                    for &control in &loose {
                        let (at, own) = plain_anchor(control);
                        let lead = if at == 0 && below > top + 0.5 { line.spacing_before } else { 0.0 };
                        self.place_row_objects(st, row_host, vec![(control, below + own - top + lead)], storage)?;
                    }
                    below + line_end - top
                }
            }
        } else if let Some(bottom) = last {
            // 마지막 조각의 단에서 뒤 문단의 첫 줄은 단 위끝부터 서다가 띠에 걸려 띠 아래끝에 바로 선다 — 앞 간격은 띠에 묻힌다. 앞 간격이 띠보다
            // 커도 그렇다(단 맨 위 문단의 앞 간격은 없다): 한/글 `issue8141` 문단 499 → 500, 띠 아래끝 2,243 · 앞 간격 2,417 · 줄 2,243.
            bottom - following_spacing(paragraphs_all, para_idx, styles)
        } else {
            match bands.as_slice() {
                // 줄 자리에서 시작하는 띠: 뒤 문단의 첫 줄은 제 앞 간격을 두고 서다가 걸리면 띠 아래끝이다.
                [(band, bottom)] if *band <= top + 0.5 => {
                    line_end.max(bottom - following_spacing(paragraphs_all, para_idx, styles))
                }
                _ => line_end,
            }
        };
        // [hwpx-cowork] 2026-12-27 표를 넘기고 줄도 이 단에 안 들면 줄은 그 표가 맨 위에 선 단으로 간다. 거기서 그 줄을 막는 것은 제 표뿐이라 특례대로 단 위끝에 폭 0 으로 남는다 — 보통 줄로 두면 표 아래로 내려가 뒤 글이 한 줄
        // 낮았다(공개 문서 `issue6032` 표 0/3 에 행 넷: 문단 4 의 줄 0 · 다음 문단 6,164 ↔ 6,167 · 8,725).
        let over_the_edge = stays && last.is_none() && !placed_here && !st.current_items.is_empty()
            && !body_fits_below(st.current_height + line.spacing_before + line.line_heights.first().copied().unwrap_or(0.0), st.available_height(), self.dpi);
        let seated = if over_the_edge {
            // [hwpx-cowork] 2026-12-27 표가 그 단에서 나뉘면 줄은 첫 조각의 단에 남고 흐름은 끝 조각 아래에서 잇는다(공개 문서 `issue9060` 구역 2 문단 76: 줄 147쪽 300, 표
            // 147쪽 2,416 · 148쪽 566, 다음 문단 148쪽 21,688).
            for it in &floats {
                st.seat_line_on_queued_table((para_idx, it.control), self.record_hu(line.spacing_before));
            }
            st.advance_column_or_new_page_with_storage(storage)?;
            self.drain_fill_column_entry_queue_parts(st, paragraphs_all, composed_all, styles, measured_tables);
            let last_piece = |key: &(usize, usize)| st.table_pieces.get(key).filter(|piece| !piece.record.piece.more).map(|piece| piece.record.piece.k > 0);
            floats.iter().map(|it| (para_idx, it.control)).find_map(|key| Some((key, last_piece(&key)?)))
        } else {
            None
        };
        // 표만 넘긴 빈 앵커 줄은 보통 줄이다.
        let end = if let Some((key, split)) = seated {
            st.unmark_pre_emitted_host(para_idx);
            let column_top = self.record_hu(st.inline_flow_column().y);
            let bottom = st.placement_list.get(key.0, key.1).map_or(st.current_height, |placed| self.record_px(placed.vertical.end - column_top));
            let below = bottom - following_spacing(paragraphs_all, para_idx, styles);
            let end = if split { below } else { (line_end - top).max(below) };
            st.settle_record_flow(key, self.record_hu(end));
            end
        } else if stays && last.is_none() && !placed_here {
            let placed = self.commit_object_host_text_rows_with_storage(
                st, para_idx, para, styles, measured_tables, paragraphs_all, line_grid, false, storage,
            )?;
            if placed.is_none() {
                // [hwpx-cowork] 2026-12-25 줄 계획을 못 짓는 빈 앵커(높이 0 으로 적힌 저장 줄 등)도 줄은 이 쪽에 있다 — 항목이 없으면 문단 부호와 캐럿이 사라진다
                // (공개 문서 `issue1891__80168` 문단 292: 한/글 35쪽 71,144, 표는 36쪽).
                st.append_item_with_storage(PageItem::FullParagraph { para_index: para_idx }, storage)?;
            }
            placed.unwrap_or(end)
        } else {
            end
        };
        st.align_flow_to(end);
        if !notes.is_empty() {
            // 앵커 줄이 표에 밀려 뒤 단에 놓였다.
            let tail = rows.checked_sub(1).map_or(0.0, |last| line.line_advances_sum(last..rows) - line.line_heights[last]) + line.spacing_after;
            st.queue_record_notes(notes);
            st.step_record_notes_below_line(end - tail);
        }
        if (st.pages.len(), st.current_column) == column {
            let text = crate::renderer::float_placement::para_has_real_text(para);
            for band in bands.into_iter().filter(|band| band.0 > top + 0.5 || !stays) {
                st.leave_record_band(para_idx, band, text);
            }
        }
        for it in floats.iter().filter(|_| stays || above) {
            st.settle_record_flow((para_idx, it.control), self.record_hu(end));
        }
        // [hwpx-cowork] 2026-12-25 구역 들머리가 이 문단의 옛 흐름 fit 에 쓰라고 남긴 한 번 몫(안전 여유 끔·저장 꼬리 하단)은 새 길이 읽지 않는다 — 버리지 않으면 다음 문단이 제 것처럼 써
        // 쪽 예산이 부푼다(시험지 `x05_origin` a: 876.8 → 1,748.0, 33줄이 통째로 종이 밖까지. 줄 짓기 길은 `typeset/inline_flow.rs` 가 이미 버린다).
        st.record_stored_paragraph_flow_end_with_storage(para_idx, end, storage)?;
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

/// 다음 문단이 이 단에서 이어질 때 그 첫 줄 앞의 간격.
fn following_spacing(paragraphs: &[Paragraph], para_idx: usize, styles: &ResolvedStyleSet) -> f64 {
    paragraphs
        .get(para_idx + 1)
        .filter(|next| next.column_type == ColumnBreakType::None)
        .and_then(|next| styles.para_styles.get(usize::from(next.para_shape_id)))
        .map_or(0.0, |style| style.spacing_before.max(0.0))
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
