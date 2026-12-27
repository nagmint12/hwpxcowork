//! [hwpx-cowork] 2026-12-24 새 길 표의 다음 단 대기열과 쪽 배치 목록 기록.
//!
//! 대기열에는 다음 단 맨 위부터 놓을 표가 든다: 아직 한 조각도 못 놓았거나, 첫 조각 위에 글이 더 흐를 수 있어 남은 조각을 미룬 표다. 꺼낸 표는 남은
//! 조각이 있는 동안 그 단의 뒤 줄이 모두 다음 단으로 가므로 놓는 자리가 끝까지 이어 놓는다.
use super::TypesetState;
use crate::model::paragraph::Paragraph;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::layout_frame::{FrameExclusion, FrameExclusionPolicy};
use crate::renderer::list_layout::TableCarry;
use crate::renderer::pagination::PageItem;
use crate::renderer::style_resolver::ResolvedStyleSet;
use std::sync::Arc;

/// 다음 단 맨 위를 기다리는 표 하나.
#[derive(Debug, Clone)]
pub(in crate::renderer::typeset) struct QueuedRecordTable {
    pub para_index: usize,
    pub control_index: usize,
    /// 넣은 때의 `(pages.len(), current_column)`. 단이 바뀌어야 꺼낸다.
    pub origin_column: (usize, u16),
    /// 다음 조각의 입력. `None` = 아직 한 조각도 못 놓음.
    pub carry: Option<Arc<TableCarry>>,
    pub own: Arc<QueuedInput>,
    /// 앞 개체에 밀려 단을 넘긴 수.
    pub pushed: usize,
    /// [hwpx-cowork] 2026-12-25 쪽 대기열(제한 끔·쪽/종이 기준): 단이 아니라 쪽이 바뀌어야 꺼낸다. 다음 쪽을 열 때 첫 단의 첫 줄보다 먼저, 그 쪽의 마지막 단을 가로
    /// 기준으로 놓인다(한/글 2022 시험지 `t2_cols`·`t4_cols` back-unl-late).
    pub page: bool,
    /// [hwpx-cowork] 2026-12-27 표와 함께 넘어가는 빈 앵커 줄의 자리(단 위끝 기준). 첫 조각을 놓을 때 거기 적는다.
    pub line: Option<i32>,
}

impl QueuedRecordTable {
    fn waits(&self, now: (usize, u16)) -> bool {
        if self.page { self.origin_column.0 == now.0 } else { self.origin_column == now }
    }
}

/// [hwpx-cowork] 2026-12-25 자리가 정해진 새 길 표 조각 하나(6종). 자리는 쪽 절대로 들고 있어, 지금 단에 바로 놓거나 뒤 단이 열릴 때 놓거나 쪽을 다시 조판할 때
/// 처음 자리 그대로 도로 놓는다.
#[derive(Debug, Clone)]
pub(in crate::renderer::typeset) struct SeatedPiece {
    pub key: (usize, usize),
    pub column: u16,
    /// 기록을 적은 단의 왼쪽 위(쪽 절대 HU). 다른 단이나 영역에 놓을 때 기록의 자리를 옮긴다.
    pub origin: (i32, i32),
    pub item: PageItem,
    pub piece: Arc<crate::renderer::pagination::PlacedPiece>,
    pub common: crate::model::shape::CommonObjAttr,
    /// 차지 상자(쪽 절대 HU)와 줄을 막는 꼴.
    pub line: FrameExclusion,
    pub object_box: Option<crate::renderer::object_alignment::ObjectBox>,
    /// 글이 있는 문단의 표인가(`leave_record_band` 의 두 꼴).
    pub text: bool,
    /// 남은 조각.
    pub next: Option<(Arc<TableCarry>, Arc<QueuedInput>)>,
    /// 다시 조판(0x81)이 미리 놓은 조각: 줄은 처음부터 막지만 단에는 제 문단 차례에 싣는다. 먼저 실으면 그 쪽이 '이미 시작한 쪽'으로 보여, 쪽 나누기나 저장 쪽 원점으로 시작하는
    /// 첫 문단이 쪽을 하나 더 연다(표만 놓인 빈 쪽 — `review/s10` 막음 1).
    pub late: bool,
}

/// 다시 조판(0x81)이 남기는 기록에 싣는 조각. 같은 조각인가만 견준다.
#[derive(Debug, Clone, Default)]
pub(in crate::renderer::typeset) struct KeptPiece(pub Option<Arc<SeatedPiece>>);
impl PartialEq for KeptPiece {
    fn eq(&self, other: &Self) -> bool {
        match (&self.0, &other.0) {
            (Some(a), Some(b)) => Arc::ptr_eq(a, b),
            (None, None) => true,
            _ => false,
        }
    }
}
/// 표를 놓는 데 드는 것 전부. 단은 글 문단을 나누는 가운데에도, 옛 표를 이어 놓는 가운데에도 바뀌고 거기서는 구역의 문단·측정·스타일을 모른다 —
/// 대기열이 스스로 들고 있어야 어느 자리에서 단이 바뀌든 그 단의 첫 줄보다 먼저 놓인다.
#[derive(Debug)]
pub(in crate::renderer::typeset) struct QueuedInput {
    pub host: Paragraph,
    pub measured: MeasuredTable,
    /// 목록 스타일(`ResolvedStyleSet::for_lists`).
    pub styles: Arc<ResolvedStyleSet>,
    /// 구역의 문단마다 앞 간격(px) — 이 단을 새로 시작하는 문단의 몫을 띠에 묻는다.
    pub leads: Arc<Vec<f64>>,
}


/// 문단의 표를 놓기 바로 앞의 자리. 첫 줄이 제 표에 밀려 이 단에 들지 않으면 여기까지 물린다.
pub(in crate::renderer::typeset) struct RecordMark {
    items: usize,
    queued: usize,
    list: crate::renderer::page_placement_list::PagePlacementList,
    pre_emitted: bool,
    trace: usize,
    notes: super::record_notes::NoteMark,
    bands: usize,
}

/// 옛 대기열의 개체가 다음 단에서 흐름을 미는 자리(px).
fn carried_bottom(frame: &crate::renderer::typeset::DeferredStoredFrameControl) -> f64 {
    use crate::renderer::float_placement::ParagraphFloatFlow as Flow;
    match frame.placement.flow {
        Flow::StoredPicture { next_flow_y } | Flow::StoredPictureGroup { next_flow_y } | Flow::InlineHostPicture { next_flow_y } => next_flow_y,
        _ => frame.placement.occupied_bottom,
    }
}

impl TypesetState {
    /// [hwpx-cowork] 2026-12-26 옛 대기열이 이 단 맨 위에 먼저 놓은 개체의 띠(문단, 단 위끝 기준 위·아래 px). 한/글의 대기열은 하나라 뒤에 놓는 표가 앞의 것을
    /// 피한다. 옛 길은 이 개체들을 쪽 배치 목록에 적지 않는다. 아래끝은 흐름이 예약한 값과 같다 — 흐름을 밀지 않는 글 앞·글 뒤 표는 0 이라 빠진다.
    pub(in crate::renderer::typeset) fn carried_frame_bands(&self) -> Vec<(usize, f64, f64)> {
        let band = |frame: &crate::renderer::typeset::DeferredStoredFrameControl| {
            let bottom = carried_bottom(frame);
            (bottom > frame.placement.table_top + 0.5).then_some((frame.para_index, frame.placement.table_top.max(0.0), bottom))
        };
        self.data.page_start_stored_frames.iter().filter_map(band).collect()
    }

    /// [hwpx-cowork] 2026-12-27 앞 단에서 넘어온 개체만 선 단에서 새 문단이 시작한다. 첫 줄의 위끝은 max(단 위끝 + 앞 간격, 개체 아래끝)이다 — 줄이 띠에 밀릴 뿐이라
    /// 앞 간격은 띠에 묻힌다. 흐름을 그만큼 올려 두고 문단이 제 앞 간격을 그대로 더한다. 한/글 2022: 기록 issue8732 문단 265(앞 간격 1,000 · 띠 끝 16,285 = 첫 줄), 시험지
    /// `z2_far`(그림 64,162 · 앞 간격 1,000 → 64,162)·`a1_far`(62,182 → 62,182·64,162)·`d1_wo`·`w2_mix`. 한 번 올린 뒤에는 아무 일도 하지 않는다.
    pub(in crate::renderer::typeset) fn start_below_carried(&mut self, spacing_before: f64) {
        let bottom = self.data.page_start_stored_frames.iter().map(carried_bottom).fold(0.0, f64::max);
        if spacing_before > 0.0 && bottom > 0.0 && self.data.current_items.is_empty() && (bottom - self.data.current_height).abs() <= 0.01 {
            self.align_flow_to((bottom - spacing_before).max(0.0));
        }
    }

    /// 문단 `index` 가 이 단에 세운 첫 줄: (저장 줄 번호, 단 위끝에서 잰 위끝). 앞 단에 줄을 두고 표만 이어 온 문단이면 `None`.
    fn line_in_this_column(&self, index: usize, paragraphs: &[Paragraph], styles: &ResolvedStyleSet) -> Option<(usize, i64)> {
        let dpi = self.data.layout.dpi;
        if let Some(plan) = self.data.inline_flow_plans.get(&index).filter(|plan| plan.text_rows.is_some()) {
            let row = plan.line_range.map_or(0, |range| range.0);
            let style = paragraphs.get(index).and_then(|p| styles.para_styles.get(usize::from(p.para_shape_id)));
            let before = plan.text_spacing_before.unwrap_or(style.map_or(0.0, |style| style.spacing_before));
            let top = crate::renderer::typeset::inline_flow::row_top(plan, row, before, dpi);
            return Some((row, crate::renderer::typeset::fit_boundary::hu(top, dpi)));
        }
        // 제 표에 밀리지 않은 빈 앵커 줄은 첫 조각에 적혀 있다(`record_anchor_line`).
        let anchor = self.data.table_pieces.iter().filter(|(key, _)| key.0 == index).find_map(|(_, piece)| piece.anchor_line);
        anchor.map(|top| (0, i64::from(top)))
    }

    /// 이 단에 처음 줄을 세운 문단. `None` = 앞 단에서 이어 온 떠 있는 표뿐이다 — 다음 문단이 단의 첫 문단이라 물릴 데가 없고, 한/글 2022 는 문단 보호도 다음 문단과 함께도 걸지
    /// 않는다(시험지 `x01_passed` a: 표 아래 16,800 에서 25 + 1 줄. 기록에서 쪽을 넘으며 나뉜 문단 보호 문단 9 가 모두 이런 단이다).
    pub(in crate::renderer::typeset) fn first_lined_paragraph(&self, paragraphs: &[Paragraph], styles: &ResolvedStyleSet) -> Option<usize> {
        let inline = |(para, control): (usize, usize)| {
            let object = paragraphs.get(para).and_then(|p| p.controls.get(control)).and_then(crate::renderer::page_placement_list::control_common);
            object.is_some_and(|common| common.treat_as_char)
        };
        self.data.current_items.iter().find_map(|item| match item {
            PageItem::Table { para_index, control_index } | PageItem::PartialTable { para_index, control_index, .. }
                if self.data.table_pieces.contains_key(&(*para_index, *control_index)) && !inline((*para_index, *control_index)) =>
            {
                self.line_in_this_column(*para_index, paragraphs, styles).map(|_| *para_index)
            }
            item => Some(item.para_index()),
        })
    }

    /// 지금 흐름 아래로 줄이 피할 것이 쪽 배치 목록에 있는가. 새 길로 놓은 표의 띠가 흐름보다 위에서 끝났으면 뒤 줄과 상관없다 — 세지 않으면 나뉜 표 뒤의 글자처럼 표가
    /// 저장 줄 길을 못 타고, 그 뒤 그리기가 문단마다 141 씩 올라간다(`issue4599` 구역 2 문단 239·240: 한/글보다 140·288HU 위).
    pub(in crate::renderer::typeset) fn has_line_exclusions_ahead(&self) -> bool {
        let dpi = self.data.layout.dpi;
        let flow = crate::renderer::px_to_hwpunit(self.inline_flow_column().y + self.data.current_height, dpi) + 1;
        self.data.placement_list.entries().iter().any(|entry| {
            let Some(line) = &entry.line else { return false };
            let end = entry.object_box.map_or(line.vertical.end, |own| line.vertical.start.saturating_add(own.height));
            end > flow || !self.data.table_pieces.contains_key(&(entry.para_index, entry.control_index))
        })
    }

    /// [hwpx-cowork] 2026-12-26 저장된 자리를 떠난 단에서, 이 문단의 줄이 옛 어울림 개체 옆에 좁게 나뉘어 있는가. 옆에 개체가 없는 쪽으로 옮겨진 뒤에도 옛 조각대로 두면 줄이 늘어난 채 남는다(공개 문서
    /// `issue6778` 표 0/3 에 행 셋을 넣어 저장한 파일에서 그 행을 지움: 쪽을 넘던 어울림 표 옆의 문단 16 이 다음 쪽 맨 위에서 다섯 줄, 한/글 2022 는 세 줄).
    pub(in crate::renderer::typeset) fn holds_old_sides(&self, para: &Paragraph, styles: &ResolvedStyleSet) -> bool {
        // [hwpx-cowork] 2026-12-27 파일 줄의 폭은 그때 옆에 있던 개체의 것이고, 줄 고리가 지금 배치로 깎아 보아 같으면 그대로, 다르면 새로 짓는다
        // (한/글 2022 시험지 `n3_under` 옆_bxs 꼴: 어울림 표를 글자처럼 바꾸면 옆의 도형 문단은 두 줄 → 한 줄).
        if !para.keeps_file_lines() {
            return false;
        }
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, self.data.layout.dpi);
        let margins = styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0.0, |style| style.margin_left.max(0.0) + style.margin_right.max(0.0) + style.indent.abs());
        let full = hu(self.inline_flow_column().width - margins);
        // 한 글자 폭보다 좁아야 어울림이다.
        para.line_segs.iter().any(|line| line.segment_width > 0 && line.segment_width < full - line.text_height.max(1_000))
    }

    pub(in crate::renderer::typeset) fn record_mark(&self, para_index: usize, controls: usize) -> RecordMark {
        RecordMark {
            items: self.data.current_items.len(),
            queued: self.data.queued_record_tables.len(),
            list: self.data.placement_list.clone(),
            pre_emitted: self.data.pre_emitted_host_paras.contains(&para_index),
            trace: crate::renderer::layout_trace_log::len(),
            notes: self.note_mark(para_index, controls),
            bands: self.data.visible_float_exclusions.len(),
        }
    }

    /// 표시 뒤에 이 문단이 이 단에 놓은 표와 각주, 대기열에 넣은 표를 모두 거둔다. 단이 바뀐 뒤에는 부르지 않는다.
    pub(in crate::renderer::typeset) fn recover_record_tables(&mut self, para_index: usize, mark: RecordMark) {
        self.data.deferred_next_page_stored_frames.retain(|frame| frame.para_index != para_index);
        self.data.deferred_next_column_stored_frames.retain(|frame| frame.para_index != para_index);
        self.forget_frames_behind(para_index);
        for item in self.data.current_items.split_off(mark.items) {
            if let PageItem::Table { para_index, control_index } | PageItem::PartialTable { para_index, control_index, .. } | PageItem::Shape { para_index, control_index } = item {
                self.data.table_pieces.remove(&(para_index, control_index));
            }
        }
        self.data.queued_record_tables.truncate(mark.queued);
        self.data.placement_list = mark.list;
        if !mark.pre_emitted {
            self.data.pre_emitted_host_paras.remove(&para_index);
        }
        self.recover_notes(para_index, mark.notes);
        crate::renderer::layout_trace_log::truncate(mark.trace);
    }

    pub(in crate::renderer::typeset) fn queue_record_table(
        &mut self,
        (para_index, control_index): (usize, usize),
        carry: Option<TableCarry>,
        own: Arc<QueuedInput>,
        pushed: usize,
    ) {
        let origin_column = (self.data.pages.len(), self.data.current_column);
        self.data.queued_record_tables.push(QueuedRecordTable { para_index, control_index, origin_column, carry: carry.map(Arc::new), own, pushed, page: false, line: None });
    }

    /// [hwpx-cowork] 2026-12-25 6종 표를 대기열에 넣는다. `page` = 쪽 대기열.
    pub(in crate::renderer::typeset) fn queue_free_table(
        &mut self,
        (para_index, control_index): (usize, usize),
        carry: Option<Arc<TableCarry>>,
        own: Arc<QueuedInput>,
        pushed: usize,
        page: bool,
    ) {
        let origin_column = (self.data.pages.len(), self.data.current_column);
        self.data.queued_record_tables.push(QueuedRecordTable { para_index, control_index, origin_column, carry, own, pushed, page, line: None });
    }

    /// [hwpx-cowork] 2026-12-25 조각을 쪽에 놓는다. 차지 상자는 바로 쪽 배치 목록에 들어 어느 단의 줄이든 피하고, 기록과 항목은 제 단에 실린다 — 아직 안 열린 단이면
    /// 그 단이 열릴 때([`Self::open_waiting_pieces`]).
    pub(in crate::renderer::typeset) fn seat_piece(&mut self, seated: &SeatedPiece, page_queue: bool) {
        self.list_seated_box(seated);
        if let Some((carry, own)) = &seated.next {
            self.queue_free_table(seated.key, Some(carry.clone()), own.clone(), 0, page_queue);
        }
        let later = seated.column > self.data.current_column && seated.column < self.data.col_count;
        if later || seated.late {
            self.data.waiting_pieces.push(seated.clone());
            if !later {
                self.note_seated_band(seated);
            }
        } else {
            self.show_seated_piece(seated);
        }
    }

    /// 다시 조판이 미리 놓은 조각을 단에 싣는다: 그 표가 달린 문단의 차례(`key`)이거나, 단을 닫는다(`None` — 문단이 다른 쪽으로 갔어도 표는 이 쪽에 남는다).
    pub(in crate::renderer::typeset) fn show_late_pieces(&mut self, key: Option<(usize, usize)>) {
        if self.data.waiting_pieces.iter().all(|piece| !piece.late) {
            return;
        }
        let column = self.data.current_column;
        let mut now = Vec::new();
        self.data.waiting_pieces.retain_mut(|piece| {
            if !piece.late || key.is_some_and(|key| key != piece.key) {
                return true;
            }
            if piece.column > column {
                // 제 단이 열릴 때 실린다.
                piece.late = key.is_none();
                return true;
            }
            now.push(piece.clone());
            false
        });
        for piece in &now {
            self.show_seated_piece(piece);
        }
    }

    /// 차지 상자만 쪽 배치 목록에 넣는다.
    pub(in crate::renderer::typeset) fn list_seated_box(&mut self, seated: &SeatedPiece) {
        let (para, control) = seated.key;
        let occupied = seated.line.clone();
        // 이 쪽의 앞 단에 놓인 같은 표의 앞 조각도 줄을 막는다(첫 단에서 나뉜 단보다 넓은 표 — `t4_cols` tb-lim-split-wide).
        self.data.placement_list.set_aside(para, control, &occupied.vertical, &occupied.horizontal);
        let placed = self.data.placement_list.place_settled_with_storage(
            para,
            control,
            &seated.common,
            occupied.clone(),
            Some(occupied),
            &crate::storage::Unbounded,
        );
        if let Err(never) = placed {
            match never {}
        }
        let at = self.data.placement_list.entries().iter().position(|e| (e.para_index, e.control_index) == seated.key);
        if let (Some(at), Some(own)) = (at, seated.object_box) {
            self.data.placement_list.set_object_box_at(at, own);
        }
        if !self.data.free_records.contains(&seated.key) {
            self.data.free_records.push(seated.key);
        }
    }

    /// 자유 표를 바로 놓았다 — 이 쪽을 다시 조판하게 되면 처음 자리 그대로 남긴다. 대기열이 쪽 처음에 놓은 조각은 다시 조판이 같은 대기열에서 도로 놓는다.
    pub(in crate::renderer::typeset) fn note_kept_on_relayout(&mut self, record: super::data::PageBandRecord) {
        self.data.page_band_preplaced.push(record);
    }

    /// 이 쪽에 6종으로 놓인 표가 달린 문단인가.
    pub(in crate::renderer::typeset) fn is_free_record_host(&self, para: usize) -> bool {
        self.data.free_records.iter().any(|key| key.0 == para)
    }

    /// 기록과 항목을 지금 단에 싣는다.
    fn show_seated_piece(&mut self, seated: &SeatedPiece) {
        let dpi = self.data.layout.dpi;
        let column = self.inline_flow_column();
        let hu = |px: f64| (px * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i32;
        let (dx, dy) = (seated.origin.0 - hu(column.x), seated.origin.1 - hu(column.y));
        let mut piece = seated.piece.clone();
        if (dx, dy) != (0, 0) {
            let own = Arc::make_mut(&mut piece);
            own.frame = (own.frame.0 + dx, own.frame.1 + dy);
            own.corner = (own.corner.0 + dx, own.corner.1 + dy);
            if let Some(caption) = &mut own.caption {
                (caption[0], caption[1]) = (caption[0] + dx, caption[1] + dy);
            }
        }
        // 이 조각 뒤의 글은 표 아래가 아니라 지금 흐름에서 잇는다.
        Arc::make_mut(&mut piece).flow_after = hu(self.data.current_height);
        self.record_piece(seated.key, piece);
        self.data.current_items.push(seated.item.clone());
        if !seated.late {
            self.note_seated_band(seated);
        }
    }

    /// 옛 길의 표와 줄 계획이 없는 문단은 쪽 배치 목록이 아니라 띠를 본다.
    fn note_seated_band(&mut self, seated: &SeatedPiece) {
        let dpi = self.data.layout.dpi;
        let column = self.inline_flow_column();
        let hu = |px: f64| (px * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i32;
        let (top, bottom) = (seated.line.vertical.start - hu(column.y), seated.line.vertical.end - hu(column.y));
        let across = hu(column.x)..hu(column.x + column.width);
        if seated.line.policy == FrameExclusionPolicy::TopBottom && seated.line.horizontal.start < across.end && across.start < seated.line.horizontal.end {
            let px = |y: i32| crate::renderer::hwpunit_to_px(y, dpi);
            let end = if seated.line.more { px(bottom).max(self.base_available_height()) } else { px(bottom) };
            for computed_first_line in [false, true].into_iter().filter(|computed| *computed || seated.text) {
                self.data.visible_float_exclusions.push(crate::renderer::typeset::VisibleFloatExclusion {
                    para_index: seated.key.0,
                    picture_before_after_clear: None,
                    computed_first_line,
                    top: px(top),
                    bottom: end,
                });
            }
        }
    }

    /// 방금 연 단에 놓기로 한 조각을 싣는다. 단을 고를 때마다 부른다.
    pub(in crate::renderer::typeset) fn open_waiting_pieces(&mut self) {
        if self.data.waiting_pieces.is_empty() {
            return;
        }
        let column = self.data.current_column;
        let (now, later) = std::mem::take(&mut self.data.waiting_pieces).into_iter().partition(|piece| piece.column <= column && !piece.late);
        self.data.waiting_pieces = later;
        let now: Vec<SeatedPiece> = now;
        for piece in &now {
            self.show_seated_piece(piece);
        }
    }

    /// 쪽을 닫기 바로 앞: 끝내 열리지 않은 단에 놓기로 한 조각은 그 단에 저마다 싣는다. 지금 단은 이미 닫혀 있어야 한다.
    pub(in crate::renderer::typeset) fn close_waiting_columns<S: crate::storage::Storage>(&mut self, storage: &S) -> Result<(), S::Error> {
        self.data.waiting_pieces.iter_mut().for_each(|piece| piece.late = false);
        while let Some(column) = self.data.waiting_pieces.iter().map(|piece| piece.column).min() {
            self.data.current_column = column;
            self.data.current_height = 0.0;
            self.open_waiting_pieces();
            self.flush_column_with_storage(storage)?;
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-12-26 이 단에 아직 아무것도 없는가. 옛 대기열이 단 맨 위에 먼저 놓은 그림은 항목 목록에 없지만 흐름을 민다 — 그 아래에 안 드는 줄은 다음 단으로 갈 수 있다. 항목만 세면 넘어온 그림 아래의 큰
    /// 글자처럼 표를 '빈 단의 맨 위에서도 안 드는 줄'로 보아 종이 밖에 두었다(한/글 2022 시험지 `y3_lost` b1: 그림 0~30,000 다음의 44,800 높이 표, 한/글 다음 쪽 0).
    pub(in crate::renderer::typeset) fn column_is_bare(&self) -> bool {
        self.data.current_items.is_empty() && (self.data.current_height <= 0.5 || self.carried_frame_bands().is_empty())
    }

    /// 다음 단이 열리면 놓을 새 길 표가 기다리는가(쪽이 바뀌어야 꺼내는 자유 표는 빼고).
    pub(in crate::renderer::typeset) fn waits_for_the_next_column(&self) -> bool {
        self.data.queued_record_tables.iter().any(|entry| !entry.page)
    }

    /// 이 단에 본문의 줄이 이미 있는가. 앞 쪽에서 넘어온 떠 있는 표의 조각은 줄이 아니다.
    pub(in crate::renderer::typeset) fn column_has_lines(&self) -> bool {
        self.data.current_items.iter().any(|item| match item {
            PageItem::Table { para_index, control_index } | PageItem::PartialTable { para_index, control_index, .. } => {
                self.data.placement_list.get(*para_index, *control_index).is_none()
            }
            PageItem::Shape { .. } => false,
            _ => true,
        })
    }

    /// 여기서 시작하는 문단의 줄이 6종 표를 만날 수 있는가: 이 단의 흐름 아래에 걸리는 표가 있거나, 이 쪽의 뒤 단에 걸리는 표가 있거나, 다음 단(쪽)에 옆이나 위로 글이 서는
    /// 표가 기다린다. 그런 문단은 단을 넘을 때 줄을 다시 지어야 한다.
    pub(in crate::renderer::typeset) fn beside_free_records(&self) -> bool {
        use crate::renderer::typeset::table::record_place::free::{steps_by_piece, waits_in_a_layer};
        if self.data.queued_record_tables.iter().any(|entry| steps_by_piece(entry) && !waits_in_a_layer(entry)) {
            return true;
        }
        // 다시 조판(0x81)이 다음 쪽에 미리 놓을 표: 저절로 그 쪽으로 넘어간 문단의 줄도 표를 피해 선다. 보통 문단 길은 넘어간 줄을 쪽 맨 위에 그대로 둔다(`review/s10` 막음 6: 쪽 첫
        // 줄이 0~4,000 의 표 밑에 숨음, 한/글 4,000).
        let next = self.data.pages.len() + 1;
        // [hwpx-cowork] 2026-12-27 쪽·종이 기준 어울림 그림도 같다(공개 문서 `issue8842` 구역 2 문단 735: 쪽을 채운 그림 아래 61,087 ↔ 0).
        if self.data.reflow_kept.iter().any(|record| record.page == next && (record.kept.0.is_some() || record.square.is_some())) {
            return true;
        }
        let here = self.data.current_column;
        !self.data.free_records.is_empty() && (here..self.data.col_count.max(1)).any(|column| self.column_meets_free_records(column, column == here))
    }

    fn column_meets_free_records(&self, index: u16, current: bool) -> bool {
        let dpi = self.data.layout.dpi;
        let column = self.column_frame(index);
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, dpi);
        let flow = if current { hu(column.y + self.data.current_height) } else { i32::MIN };
        let across = hu(column.x)..hu(column.x + column.width);
        self.data.placement_list.entries().iter().filter(|entry| !entry.wrap.is_layered()).any(|entry| {
            entry.line.as_ref().is_some_and(|line| {
                (line.more || line.policy == FrameExclusionPolicy::TopBottom || entry.wrap == crate::renderer::page_placement_list::PlacedWrap::Square)
                    && self.free_record(entry.para_index, entry.control_index)
                    && line.horizontal.start < across.end
                    && across.start < line.horizontal.end
                    && (line.more || line.vertical.end > flow)
            })
        })
    }

    /// 새 길이 6종으로 놓은 표인가.
    fn free_record(&self, para: usize, control: usize) -> bool {
        self.data.free_records.contains(&(para, control))
    }

    /// [hwpx-cowork] 2026-12-25 표시 뒤에 이 문단이 놓거나 대기열에 넣은 표 가운데 본문 제한 표만 거둔다. 제한을 끈 표와 쪽·종이 기준 표(`stays`)는 이미 놓인
    /// 쪽이나 대기열에 남는다(한/글 2022 시험지 `t1_side` end-tb-unl·end-sq-unl-cell).
    pub(in crate::renderer::typeset) fn recover_limited_tables(&mut self, para_index: usize, mark: &RecordMark, stays: impl Fn(usize) -> bool) {
        let kept = mark.items.min(self.data.current_items.len());
        let tail = self.data.current_items.split_off(kept);
        self.data.deferred_next_page_stored_frames.retain(|frame| frame.para_index != para_index || stays(frame.control_index));
        self.data.deferred_next_column_stored_frames.retain(|frame| frame.para_index != para_index || stays(frame.control_index));
        self.forget_frames_behind(para_index);
        for item in tail {
            match &item {
                PageItem::Table { para_index: para, control_index } | PageItem::PartialTable { para_index: para, control_index, .. }
                    if *para == para_index && !stays(*control_index) =>
                {
                    self.data.table_pieces.remove(&(*para, *control_index));
                }
                // [hwpx-cowork] 2026-12-26 그 줄에 기대던 글 앞·글 뒤 개체는 줄을 다시 놓을 때 함께 놓는다.
                PageItem::Shape { para_index: para, control_index } if *para == para_index && !stays(*control_index) => {
                    self.data.table_pieces.remove(&(*para, *control_index));
                }
                _ => self.data.current_items.push(item),
            }
        }
        let gone: Vec<usize> = self
            .data
            .placement_list
            .entries()
            .iter()
            .filter(|e| e.para_index == para_index && !stays(e.control_index) && mark.list.get(para_index, e.control_index).is_none())
            .map(|e| e.control_index)
            .collect();
        for control in gone {
            self.data.placement_list.remove(para_index, control);
        }
        let mut index = 0;
        let data = &mut *self.data;
        data.queued_record_tables.retain(|entry| {
            index += 1;
            index <= mark.queued || entry.para_index != para_index || stays(entry.control_index)
        });
        // 이 뒤에는 늘 단을 넘기므로 남는 표의 띠도 이 단에서는 더 쓰이지 않는다.
        let mut index = 0;
        self.data.visible_float_exclusions.retain(|band| {
            index += 1;
            index <= mark.bands || band.para_index != para_index
        });
        self.recover_notes(para_index, mark.notes.clone());
    }

    /// 아직 넣은 단(쪽 대기열이면 쪽)에 있어 꺼내지 않는 표인가.
    pub(in crate::renderer::typeset) fn waits_past_this_column(&self, entry: &QueuedRecordTable) -> bool {
        entry.waits((self.data.pages.len(), self.data.current_column))
    }

    /// [hwpx-cowork] 2026-12-26 띠를 닫거나 사람이 쪽을 나누기 바로 앞: 다음 단을 기다리는 표를 이 띠에 남은 단에 놓는다(단을 열면 그 단의 몫이 놓인다). 뒤 글이 짧아 단을 안 넘겼어도
    /// 그 단의 것이다 — 남기면 다음 쪽 맨 위에 서서 띠 뒤 글을 밀었다(한/글 2022 시험지 `n2_obj` 1·3·9·11·17·19·28·31). 쪽 대기열의 표는 다음 쪽의 것이다. 단을 연 적이 있으면 참.
    pub(in crate::renderer::typeset) fn settle_tables_in_later_columns<S: crate::storage::Storage>(&mut self, storage: &S) -> Result<bool, S::Error> {
        let mut opened = false;
        while self.data.current_column + 1 < self.data.col_count && self.data.queued_record_tables.iter().any(|entry| !entry.page) {
            self.advance_column_or_new_page_with_storage(storage)?;
            opened = true;
        }
        Ok(opened)
    }

    /// 넣은 단(쪽 대기열이면 쪽)을 떠난 표를 넣은 차례로.
    pub(in crate::renderer::typeset) fn take_ready_record_tables(&mut self) -> Vec<QueuedRecordTable> {
        let now = (self.data.pages.len(), self.data.current_column);
        let waits = |entry: &QueuedRecordTable| entry.waits(now);
        if self.data.queued_record_tables.iter().all(waits) {
            return Vec::new();
        }
        let (ready, waiting) = std::mem::take(&mut self.data.queued_record_tables)
            .into_iter()
            .partition(|entry| !waits(entry));
        self.data.queued_record_tables = waiting;
        ready
    }

    /// 놓은 조각의 차지 상자(쪽 절대 HU)를 이 단의 쪽 배치 목록에 끼운다. 자리차지 표는 단 폭의 띠로 줄을 막는다. 남은 조각이 있는 표의 띠는 단
    /// 끝(`line_bottom`)까지다 — 그 띠에 걸린 줄은 띠 아래가 아니라 다음 단으로 간다.
    pub(in crate::renderer::typeset) fn register_record_box(
        &mut self,
        key: (usize, usize),
        control: &crate::model::control::Control,
        horizontal: std::ops::Range<i32>,
        vertical: std::ops::Range<i32>,
        line_bottom: i32,
    ) {
        let Some(common) = crate::renderer::page_placement_list::control_common(control) else { return };
        // 줄은 띠의 아래끝을 차지 상자 기록에서 읽는다. 그 기록을 나중에 채우는 자리(`fill_object_boxes`)는 조각마다 캡션 몫이 다른 것을 모르므로
        // (이어지는 조각에 위 캡션 몫까지 더해 줄을 밀었다 — `issue8141` 문단 500 이 173HU 아래) 여기서 이 조각의 값으로 적어 둔다.
        let end = vertical.end.max(line_bottom);
        let own = crate::renderer::object_alignment::object_box_hu(control, None, false).map(|own| {
            crate::renderer::object_alignment::ObjectBox { height: end - vertical.start, width: horizontal.end - horizontal.start, ..own }
        });
        let column = self.inline_flow_column();
        let occupied = FrameExclusion { more: false, horizontal, vertical, policy: FrameExclusionPolicy::BothSides };
        let mut line = crate::renderer::inline_flow::topbottom_line_band(&occupied, &column, &column, self.data.layout.dpi);
        if let Some(line) = &mut line {
            line.vertical.end = end;
        }
        let placed = self.data.placement_list.place_settled_with_storage(
            key.0,
            key.1,
            common,
            occupied,
            line,
            &crate::storage::Unbounded,
        );
        if let Err(never) = placed {
            match never {}
        }
        let at = self.data.placement_list.entries().iter().position(|e| (e.para_index, e.control_index) == key);
        if let (Some(at), Some(own)) = (at, own) {
            self.data.placement_list.set_object_box_at(at, own);
        }
    }

    /// 마지막 조각 뒤의 흐름 끝을 그 조각의 기록에 적는다 — 뒤 문단의 앞 간격이 띠에 묻히면 차지 상자의 아래끝보다 위다.
    pub(in crate::renderer::typeset) fn settle_record_flow(&mut self, key: (usize, usize), flow_after: i32) {
        if let Some(piece) = self.data.table_pieces.get_mut(&key) {
            std::sync::Arc::make_mut(piece).flow_after = flow_after;
        }
    }

    /// 제 표에 밀리지 않고 남은 앵커 줄의 위끝(단 위끝 기준 HU)을 첫 조각에 적는다. 그리기가 그 자리에 문단 부호와 캐럿을 둔다.
    pub(in crate::renderer::typeset) fn record_anchor_line(&mut self, key: (usize, usize), top: i32) {
        if let Some(piece) = self.data.table_pieces.get_mut(&key).filter(|piece| piece.record.piece.k == 0) {
            std::sync::Arc::make_mut(piece).anchor_line = Some(top);
        }
    }

    /// [hwpx-cowork] 2026-12-27 대기열에서 기다리는 이 표의 첫 조각이 놓일 때 앵커 줄도 그 단의 `top` 에 선다.
    pub(in crate::renderer::typeset) fn seat_line_on_queued_table(&mut self, key: (usize, usize), top: i32) {
        for entry in self.data.queued_record_tables.iter_mut().filter(|entry| (entry.para_index, entry.control_index) == key && entry.carry.is_none()) {
            entry.line = Some(top);
        }
    }

    /// 이 단에 놓은 띠(단 위끝 기준 px) 가운데 문단의 흐름 끝 아래로 이어지는 것을 뒤 문단이 피하게 남긴다 — 줄 고리 계획이 놓은 표
    /// (`register_planned_own_table`)와 같은 두 꼴이다.
    pub(in crate::renderer::typeset) fn leave_record_band(&mut self, para_index: usize, (top, bottom): (f64, f64), text: bool) {
        if bottom <= self.data.current_height + 0.5 || bottom <= top {
            return;
        }
        for computed_first_line in [false, true].into_iter().filter(|computed| *computed || text) {
            self.data.visible_float_exclusions.push(crate::renderer::typeset::VisibleFloatExclusion {
                para_index,
                picture_before_after_clear: None,
                computed_first_line,
                top,
                bottom,
            });
        }
    }

    /// 줄을 다 놓지 못한 문단(`owing_lines`). 단을 넘기는 동안만 적는다.
    pub(in crate::renderer::typeset) fn owe_lines(&mut self, para: Option<usize>) {
        self.data.owing_lines = para;
    }

    /// 앞 단이 문단의 끝에서 닫혔으면 이 단을 새로 시작할 문단. 앞 단의 마지막 항목이 나뉜 문단이나 옛 길의 나뉜 표면 그것이 이어지므로 `None`. 새 길의 나뉜
    /// 표는 남은 조각이 대기열에 있어 이 단에서 먼저 놓이고, 그 뒤가 새 문단이다.
    pub(in crate::renderer::typeset) fn fresh_paragraph_after_column(&self) -> Option<usize> {
        let columns = self.data.pages.iter().rev().flat_map(|page| page.column_contents.iter().rev());
        let (column, item) = columns.filter_map(|column| Some((column, column.items.last()?))).next()?;
        match item {
            PageItem::PartialParagraph { .. } => None,
            // [hwpx-cowork] 2026-12-26 표가 나뉜 문단의 줄이 아직 남았으면 새 문단이 아니다. 뒤 문단의 앞 간격만큼 그 줄이 올라가 조각에 걸쳤다(시험지 `d09_mix` 문단 20: 떠 있는 표 + 글자처럼 표, 28,566 ↔ 27,366).
            PageItem::PartialTable { para_index, .. } if self.data.owing_lines == Some(*para_index) => None,
            PageItem::PartialTable { para_index, control_index, .. } => {
                let placed = column.placement_records.get(&(*para_index, *control_index))?;
                placed.piece.as_ref().map(|_| para_index + 1)
            }
            item => Some(item.para_index() + 1),
        }
    }

    /// 지금 단의 마지막 항목이 이 문단의 글줄인가.
    pub(in crate::renderer::typeset) fn follows_paragraph(&self, para: usize) -> bool {
        matches!(self.data.current_items.last(), Some(PageItem::FullParagraph { para_index } | PageItem::PartialParagraph { para_index, .. }) if *para_index == para)
    }

    /// 지금 단의 마지막 항목이 새 길로 놓은 표인가(그 문단 번호). 그 표의 흐름 끝에는 뒤 문단의 앞 간격이 띠에 묻히는 몫이 이미 들어 있다.
    pub(in crate::renderer::typeset) fn follows_record_table(&self) -> Option<usize> {
        match self.data.current_items.last() {
            Some(PageItem::Table { para_index, control_index } | PageItem::PartialTable { para_index, control_index, .. }) => {
                self.data.table_pieces.contains_key(&(*para_index, *control_index)).then_some(*para_index)
            }
            _ => None,
        }
    }
}

/// 제 떠 있는 '자리 차지' 표에 걸려 표 아래에서 시작하는 줄인가 — 글이나 글자처럼 개체가 든 줄이 세로 오프셋보다 높다. 그 줄이 쪽 원점에 저장됐으면 표가 앞 쪽들을 채우고 난 자리이고, 문단(표)은 앞 쪽에서 시작했다. 거기서
/// 쪽을 넘기면 나뉜 표가 한 쪽 늦게 시작한다(공개 문서 `rowbreak-problem-pages` 표 1/28/1 에 행을 넣어 한/글 2022 가 저장한 파일: 줄 500, 표는 두 쪽 앞 48,548 에서 시작).
pub(crate) fn line_follows_its_own_table(para: &Paragraph) -> bool {
    use crate::model::control::Control;
    let height = para.line_segs.first().map_or(0, |line| line.text_height);
    let covers = |control: &Control| matches!(control, Control::Table(table) if crate::renderer::float_placement::is_para_topbottom_float(&table.common)
        && crate::renderer::float_placement::signed_hwpunit(table.common.vertical_offset) < height);
    (crate::renderer::typeset::para_has_visible_text(para) || holds_only_objects(para)) && para.controls.iter().any(covers)
}

/// 글 없이 글자처럼 개체가 든 문단인가.
fn holds_only_objects(para: &Paragraph) -> bool {
    let inline = |control: &crate::model::control::Control| crate::renderer::page_placement_list::control_common(control).is_some_and(|common| common.treat_as_char);
    !crate::renderer::typeset::para_has_visible_text(para) && para.controls.iter().any(inline)
}
