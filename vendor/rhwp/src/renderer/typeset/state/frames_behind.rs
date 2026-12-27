//! [hwpx-cowork] 2026-12-27 새 길 표의 뒤에서 다음 단을 기다리는 옛 길의 자리차지 그림·도형.
//!
//! 한/글의 대기열은 하나라 넣은 차례대로 놓고, 뒤의 것이 앞의 것을 피한다. 옛 대기열은 단을 열자마자 제 개체를 맨 위에 놓으므로, 앞 문단의 표가 아직 남은 조각을 기다리면 그
//! 조각 위에 겹쳤다. 그런 개체만 표와 같은 차례에 둔다(한/글 2022 시험지 `v2_all` 문단 17 → 19 → 20: 표 조각 0~1,800 · 글상자 1,800 · 다음 표 8,800, 둘째 쪽 첫 글은 조각 옆의 0).
use super::super::{DeferredStoredFrameControl, TypesetEngine, TypesetState};
use crate::renderer::float_placement::ParagraphFloatFlow;
use crate::renderer::hwpunit_to_px;
use crate::renderer::layout_frame::{FrameExclusion, FrameExclusionPolicy};
use crate::renderer::page_placement_list::{control_common, PlacedObject, PlacedWrap, PlacementCandidate};
use crate::renderer::pagination::PageItem;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::style_resolver::ResolvedStyleSet;
use std::ops::Range;

/// 기다리는 개체 하나.
#[derive(Debug, Clone)]
pub(in crate::renderer::typeset) struct FrameBehind {
    frame: DeferredStoredFrameControl,
    /// 단 왼끝에서 잰 차지 상자와 그 높이(HU).
    across: Range<i32>,
    height: i32,
    /// 글이 개체의 어느 쪽에 서는가. 자리차지면 아무 쪽에도 서지 않는다.
    policy: FrameExclusionPolicy,
    allow_overlap: bool,
    require_both_overlap: bool,
    z_order: i32,
    /// 넣은 쪽·단.
    origin: (usize, u16),
}

impl FrameBehind {
    fn key(&self) -> (usize, usize) {
        (self.frame.para_index, self.frame.control_index)
    }
}

impl TypesetState {
    /// 이 단에 안 드는 그림·도형을 다음 단으로 넘긴다. 앞 문단의 새 길 표가 다음 단을 기다리면 그 뒤에 선다.
    pub(in crate::renderer::typeset) fn defer_shape(&mut self, frame: DeferredStoredFrameControl, para: &Paragraph, styles: &ResolvedStyleSet) {
        let occupied = self.occupied_here(frame.para_index, frame.control_index, para, styles);
        let control = &para.controls[frame.control_index];
        if !occupied.is_some_and(|own| self.queue_frame_behind_tables(&frame, control, &own, styles.flow_options.require_both_overlap)) {
            self.defer_computed_frame(frame);
        }
    }

    /// 답이 거짓이면 옛 대기열의 것이다. `occupied` = 차지 상자(쪽 절대 HU).
    fn queue_frame_behind_tables(&mut self, frame: &DeferredStoredFrameControl, control: &Control, occupied: &FrameExclusion, require_both_overlap: bool) -> bool {
        let key = (frame.para_index, frame.control_index);
        let Some(common) = control_common(control) else { return false };
        let after_a_table = self.data.queued_record_tables.iter().any(|entry| (entry.para_index, entry.control_index) < key);
        // [hwpx-cowork] 2026-12-27 어울림 개체도 같은 대기열이다. 단 맨 위에 두면 표 조각을 덮고 표 옆의 글까지 그 아래로 민다(한/글 2022 시험지 `push_behind` b-ps: 뒤 글은 표 옆 0 부터).
        let policy = match PlacedWrap::from_text_wrap(common.text_wrap) {
            PlacedWrap::TopAndBottom if matches!(frame.placement.flow, ParagraphFloatFlow::StoredPicture { .. }) => Some(FrameExclusionPolicy::TopBottom),
            PlacedWrap::Square => frame.side.as_ref().map(|side| side.policy),
            _ => None,
        };
        let Some(policy) = policy.filter(|_| after_a_table) else { return false };
        let left = crate::renderer::px_to_hwpunit(self.inline_flow_column().x, self.data.layout.dpi);
        let origin = (self.data.pages.len(), self.data.current_column);
        self.data.frames_behind.push(FrameBehind {
            across: occupied.horizontal.start - left..occupied.horizontal.end - left,
            height: occupied.vertical.end - occupied.vertical.start,
            policy,
            allow_overlap: common.allow_overlap,
            require_both_overlap,
            z_order: common.z_order,
            origin,
            frame: frame.clone(),
        });
        true
    }

    /// 이 단에서 꺼낼 것이 있는가.
    pub(in crate::renderer::typeset) fn has_frames_behind_due(&self) -> bool {
        self.data.frames_behind.iter().any(|own| own.origin != (self.data.pages.len(), self.data.current_column))
    }

    /// `before` 보다 앞선(없으면 모든) 개체를 이 단에 놓는다. 앞의 것에 밀려 안 들면 다음 단을 더 기다린다 — 아무것도 밀지 않는 자리에서도 안 들면 둔다(진행 보장).
    fn place_frames_behind(&mut self, before: Option<(usize, usize)>) {
        if !self.has_frames_behind_due() {
            return;
        }
        let here = (self.data.pages.len(), self.data.current_column);
        let dpi = self.data.layout.dpi;
        let column = self.inline_flow_column();
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, dpi);
        let (left, top) = (hu(column.x), hu(column.y));
        let mut waits = false;
        for mut own in std::mem::take(&mut self.data.frames_behind) {
            if own.origin == here || waits || before.is_some_and(|before| own.key() > before) {
                self.data.frames_behind.push(own);
                continue;
            }
            // 앞과 뒤 붙들기로 남은 세로 오프셋까지가 이 개체의 자연 자리다.
            let lead = (hu(own.frame.placement.occupied_bottom) - own.height).max(0);
            let mut candidate = PlacementCandidate {
                para_index: own.frame.para_index,
                control_index: own.frame.control_index,
                wrap: if own.policy == FrameExclusionPolicy::TopBottom { PlacedWrap::TopAndBottom } else { PlacedWrap::Square },
                para_flow: true,
                allow_overlap: own.allow_overlap,
                horizontal: left + own.across.start..left + own.across.end,
                vertical: top + lead..top + lead + own.height,
            };
            let pushed = self.data.placement_list.push_below_earlier(&candidate, own.require_both_overlap);
            let moved = pushed - candidate.vertical.start;
            if moved > 0 && pushed + own.height >= hu(column.y + self.available_height()) {
                own.origin = here;
                waits = true;
                self.data.frames_behind.push(own);
                continue;
            }
            candidate.vertical = pushed..pushed + own.height;
            let shift = hwpunit_to_px(moved, dpi);
            let mut placement = own.frame.placement;
            placement.anchor_y += shift;
            placement.occupied_bottom += shift;
            if let ParagraphFloatFlow::StoredPicture { next_flow_y } = &mut placement.flow {
                *next_flow_y += shift;
            }
            self.record_paragraph_float_placement(own.key(), placement);
            self.put_shape(candidate, own.z_order, top, own.policy);
        }
    }

    /// 정한 자리(`candidate`, 쪽 절대 HU)에 개체를 싣는다. 그리기는 쪽 배치 목록의 기록을 읽는다. `top` = 단 위끝.
    fn put_shape(&mut self, candidate: PlacementCandidate, z_order: i32, top: i32, policy: FrameExclusionPolicy) {
        let dpi = self.data.layout.dpi;
        let (para_index, control_index) = (candidate.para_index, candidate.control_index);
        let line = FrameExclusion { horizontal: candidate.horizontal.clone(), vertical: candidate.vertical.clone(), policy, more: false };
        let _ = self.data.placement_list.insert_with_storage(PlacedObject::from_candidate(&candidate, z_order, Some(line)), &crate::storage::Unbounded);
        self.note_flow_top(&PageItem::Shape { para_index, control_index });
        self.data.current_items.push(PageItem::Shape { para_index, control_index });
        if policy != FrameExclusionPolicy::TopBottom {
            self.seat_beside((para_index, control_index));
            return;
        }
        // 흐름에 바로 이어지면 흐름이 그 아래로 가고, 떨어져 있으면 그 위의 자리에 글이 선다.
        let (band_top, band_bottom) = (hwpunit_to_px(candidate.vertical.start - top, dpi), hwpunit_to_px(candidate.vertical.end - top, dpi));
        if band_top <= self.data.current_height + 0.5 {
            self.align_flow_to(self.data.current_height.max(band_bottom));
        } else {
            for computed_first_line in [false, true] {
                self.data.visible_float_exclusions.push(crate::renderer::typeset::VisibleFloatExclusion { para_index, picture_before_after_clear: None, computed_first_line, top: band_top, bottom: band_bottom });
            }
        }
    }

    /// [hwpx-cowork] 2026-12-27 줄 고리가 제 앵커 줄에서 놓은 자리차지 그림·도형(`record_place/stacked.rs`)을 단에 싣는다. `own` = 정한 차지 상자(쪽 절대 HU), `anchor` = 그리기가 세로 오프셋을 더할 자리(단 위끝 기준 px).
    /// 흐름은 옮기지 않는다 — 이 문단의 줄은 고리가 목록을 보고 다시 깎고, 뒤 문단은 목록과 띠를 피한다.
    pub(in crate::renderer::typeset) fn seat_stacked(&mut self, own: PlacementCandidate, z_order: i32, anchor: f64, policy: FrameExclusionPolicy) {
        let dpi = self.data.layout.dpi;
        let (para_index, control_index) = (own.para_index, own.control_index);
        self.seat_layer_object((para_index, control_index), anchor);
        let line = FrameExclusion { horizontal: own.horizontal.clone(), vertical: own.vertical.clone(), policy, more: false };
        let _ = self.data.placement_list.insert_with_storage(PlacedObject::from_candidate(&own, z_order, Some(line)), &crate::storage::Unbounded);
        self.note_flow_top(&PageItem::Shape { para_index, control_index });
        self.data.current_items.push(PageItem::Shape { para_index, control_index });
        // [hwpx-cowork] 2026-12-27 어울림 개체의 옆에는 뒤 문단의 글도 선다 — 어울림 표처럼 그 옆의 문단을 줄 고리로 짓게 한다.
        if policy != FrameExclusionPolicy::TopBottom {
            self.seat_beside((para_index, control_index));
            return;
        }
        // 줄 고리가 짓지 않는 뒤 문단은 쪽 배치 목록이 아니라 띠를 본다(`note_seated_band` 와 같다). 단과 가로로 겹치지 않으면 줄을 막지 않는다.
        let column = self.inline_flow_column();
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, dpi);
        if own.horizontal.start >= hu(column.x + column.width) || hu(column.x) >= own.horizontal.end {
            return;
        }
        let (top, bottom) = (hwpunit_to_px(own.vertical.start - hu(column.y), dpi), hwpunit_to_px(own.vertical.end - hu(column.y), dpi));
        for computed_first_line in [false, true] {
            self.data.visible_float_exclusions.push(crate::renderer::typeset::VisibleFloatExclusion { para_index, picture_before_after_clear: None, computed_first_line, top, bottom });
        }
    }

    /// 어울림 개체의 옆에는 뒤 문단의 글도 선다 — 그 문단들을 줄 고리로 짓게 한다.
    fn seat_beside(&mut self, key: (usize, usize)) {
        if !self.data.free_records.contains(&key) {
            self.data.free_records.push(key);
        }
    }

    /// 문단을 물릴 때: 앞 표의 뒤에 세운 이 문단의 개체도 거둔다.
    pub(super) fn forget_frames_behind(&mut self, para_index: usize) {
        self.data.frames_behind.retain(|own| own.frame.para_index != para_index);
    }

    /// 표 조각 옆에 선 문단의 자리차지 그림·도형이 그 아래로 밀리고 이 단에 드는 것: 밀린 자리에 놓는다. 옛 길은 문단 자리에 그려 표를 덮는다. 단에 안 드는 것은 [`Self::a_table_pushes_it_out`] 의 것이다.
    /// 각주가 든 글상자는 옛 길이 각주를 걷는 자리를 지나야 하므로 받지 않는다.
    pub(in crate::renderer::typeset) fn place_shape_below_tables(&mut self, (para_index, control_index): (usize, usize), para: &Paragraph, styles: &ResolvedStyleSet) -> bool {
        let control = &para.controls[control_index];
        let Some(own) = self.meets_a_table(para_index, control_index, para, styles) else { return false };
        if own.wrap != PlacedWrap::TopAndBottom || crate::renderer::list_layout::holds_notes(control) {
            return false;
        }
        let pushed = self.data.placement_list.push_below_earlier(&own, styles.flow_options.require_both_overlap);
        let Some(common) = control_common(control).filter(|_| pushed > own.vertical.start) else { return false };
        let top = crate::renderer::px_to_hwpunit(self.inline_flow_column().y, self.data.layout.dpi);
        // 글이 든 문단의 줄은 이미 섰다. 개체가 그 줄보다 위나 사이로 내려오면 줄이 개체를 피해 다시 서야 하므로 옛 길에 둔다(시험지 `z2_offunder` 문단 108).
        let lined = !para.text.trim().is_empty() || para.controls.iter().any(Control::is_treat_as_char_object);
        if lined && hwpunit_to_px(pushed - top, self.data.layout.dpi) + 0.5 < self.data.current_height {
            return false;
        }
        let candidate = PlacementCandidate { vertical: pushed..pushed + own.vertical.end - own.vertical.start, ..own };
        self.put_shape(candidate, common.z_order, top, FrameExclusionPolicy::TopBottom);
        true
    }
}

impl TypesetEngine {
    /// 새 길 표를 하나 놓기 앞(`Some`)과 모두 놓은 뒤(`None`)에 부른다.
    pub(in crate::renderer::typeset) fn step_frames_behind(&self, st: &mut TypesetState, before: Option<(usize, usize)>) {
        st.place_frames_behind(before);
    }
}
