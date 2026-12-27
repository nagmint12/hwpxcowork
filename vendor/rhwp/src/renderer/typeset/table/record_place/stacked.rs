//! [hwpx-cowork] 2026-12-27 표와 한 문단인 '자리 차지' 그림·도형·글상자·수식을 줄 고리가 놓는 자리(`lane::stacked_object`).
//!
//! 한/글은 떠 있는 개체를 종류로 가르지 않는다. 앵커 줄에 닿은 차례대로 앞 개체를 피해 자리를 정하고, 단에 안 들면 다음 단으로 넘기고, 놓았으면 그 줄을 다시
//! 깎는다. 이 개체와 글자처럼 표가 섞인 문단은 2026-12-26 까지 옛 길이었다 — 줄의 높이를 저장 줄로만 알아, 앞 글을 고친 화면에서 뒤 글이 표 위로 올라오고 개체가 앞 글을 덮었다(한/글 2022 시험지
//! `n1_many` 열한 사례 · `n2_edge` 여덟 사례).
use super::free::{LoopHost, Seat};
use super::*;
use crate::renderer::float_placement::{next_page_top_placement, ObjectPlacementFrame};
use crate::renderer::layout_frame::{FrameExclusion, FrameExclusionPolicy};
use crate::renderer::page_layout::LayoutRect;
use crate::renderer::page_placement_list::{control_common, PlacedWrap};
use crate::renderer::typeset::{DeferredStoredFrameControl, DeferredStoredFrameKind};

/// 어울림 개체의 어느 쪽에 글이 서는가.
fn side_policy(common: &crate::model::shape::CommonObjAttr) -> FrameExclusionPolicy {
    use crate::model::shape::TextFlow;
    match common.text_flow {
        TextFlow::BothSides => FrameExclusionPolicy::BothSides,
        TextFlow::LargestOnly => FrameExclusionPolicy::LargestSide,
        TextFlow::LeftOnly => FrameExclusionPolicy::LeftSide,
        TextFlow::RightOnly => FrameExclusionPolicy::RightSide,
    }
}

impl TypesetEngine {
    /// 앵커 줄에 닿은 개체 하나. `base` = 개체가 기대는 y(단 위끝 기준 HU), `line_end` = 앵커 줄의 아래(줄 간격 포함). 표의 첫 조각을 놓는 셈(`seat_first_piece`)과 같은 차례다.
    pub(super) fn seat_stacked_object<S: Storage>(&self, st: &mut TypesetState, host: &LoopHost<'_>, control: usize, (base, line_end): (Hu, Hu), storage: &S) -> Result<Seat, S::Error> {
        let object = &host.para.controls[control];
        let key = (host.para_idx, control);
        let _page = st.page_index_scope();
        let column = st.inline_flow_column();
        let own = self.stacked_box(st, host, object, base);
        let (Some(common), Some(own)) = (control_common(object), own) else {
            // 크기를 모르는 개체는 줄을 막지 않는다. 항목은 남긴다.
            st.seat_layer_object(key, self.record_px(base));
            st.append_item_with_storage(PageItem::Shape { para_index: host.para_idx, control_index: control }, storage)?;
            return Ok(Seat::Placed);
        };
        if super::free::is_free(object) {
            return self.seat_free_object(st, key, common, own, (base, line_end), storage);
        }
        let height = own.vertical.end - own.vertical.start;
        let mut site = self.record_site(st, host.para_idx, 0.0);
        site.bands.extend(st.carried_frame_bands());
        let mut settled = PlacementCandidate::from_common(host.para_idx, control, common, own.horizontal, own.vertical);
        let top = placed_before(&site, self.dpi).push_below_earlier(&settled, host.styles.flow_options.require_both_overlap);
        let moved = top - settled.vertical.start;
        // 쪽 맨 위에서도 안 드는 것은 둔다(진행 보장).
        let room = st.object_room(host.styles);
        let first = moved == 0 && base <= 0 && st.column_is_bare() && !room.next_page_is_taller;
        let limit = crate::renderer::px_to_hwpunit(column.y + room.height + room.extension, self.dpi);
        if !first && top + height - 1 >= limit {
            // 밀려서 넘친 것만 제 세로 오프셋을 다시 묻는다(카드 B-02).
            if let Some(placement) = next_page_top_placement(object, moved > 0, self.dpi) {
                // 넘어간 어울림 개체는 다음 단에서도 옆의 줄을 깎는다.
                let left = crate::renderer::px_to_hwpunit(column.x, self.dpi);
                let side = (settled.wrap == PlacedWrap::Square).then(|| FrameExclusion {
                    horizontal: settled.horizontal.start - left..settled.horizontal.end - left,
                    vertical: 0..height,
                    policy: side_policy(common),
                    more: false,
                });
                let frame = DeferredStoredFrameControl { kind: DeferredStoredFrameKind::Picture, para_index: key.0, control_index: key.1, placement, following_body_para_index: None, side };
                st.defer_shape(frame, host.para, host.styles);
                // 앞 개체에 밀려 넘은 것은 '앵커와 함께'여도 개체만 간다(한/글 2022 시험지 `floats` fl-push-overflow-hold: 앵커 뒤 글 61,480 은 이 쪽).
                return Ok(Seat::Deferred { with_anchor: moved == 0 && common.prevent_page_break != 0 });
            }
        }
        settled.vertical = top..top + height;
        let policy = if settled.wrap == PlacedWrap::Square { side_policy(common) } else { FrameExclusionPolicy::TopBottom };
        st.seat_stacked(settled, common.z_order, self.record_px(base + moved), policy);
        Ok(Seat::Placed)
    }

    /// 쪽·종이에 기대거나 본문 제한을 끈 개체. 앞 개체를 피하지 않고 정한 자리에 그대로 서며, 앞 글을 침범하면 그 쪽을 처음부터 다시 조판하거나 개체만 다음 쪽이다(`free.rs` 의 자유 표와 같은 판정).
    fn seat_free_object<S: Storage>(
        &self,
        st: &mut TypesetState,
        key: (usize, usize),
        common: &crate::model::shape::CommonObjAttr,
        own: FrameExclusion,
        (base, line_end): (Hu, Hu),
        storage: &S,
    ) -> Result<Seat, S::Error> {
        let band = PlacedWrap::from_text_wrap(common.text_wrap) == PlacedWrap::TopAndBottom;
        if let Some(kept) = st.reflow_kept_page(key.0, key.1) {
            // 다시 조판한 쪽에 이미 서 있다. 항목만 그 쪽에 남긴다.
            let item = PageItem::Shape { para_index: key.0, control_index: key.1 };
            st.seat_layer_object(key, self.record_px(base));
            match kept > 0 && kept < st.pages.len() {
                true => st.append_routed_item(kept - 1, 0, item),
                false => st.append_item_with_storage(item, storage)?,
            }
            return Ok(Seat::Placed);
        }
        let policy = if band { FrameExclusionPolicy::TopBottom } else { side_policy(common) };
        let column = crate::renderer::px_to_hwpunit(st.inline_flow_column().y, self.dpi);
        let (top, height) = (own.vertical.start - column, own.vertical.end - own.vertical.start);
        let holds = common.prevent_page_break != 0 && band;
        if base > 0 && top < if holds { line_end.max(base) } else { base } {
            let room = self.record_hu(st.base_available_height());
            let last = st.current_column + 1 >= st.col_count;
            let relays = if holds { line_end + height < room - 1_000 } else { base < room - room / 4 };
            if last && !relays {
                // 다음 쪽의 같은 자리. 단 맨 위에 걸치면 그 쪽의 흐름은 개체 아래에서 시작한다.
                let (top, bottom) = (self.record_px(top), self.record_px(top + height));
                let flow = crate::renderer::float_placement::ParagraphFloatFlow::StoredPicture { next_flow_y: if band && top <= 0.5 { bottom } else { 0.0 } };
                let placement = crate::renderer::float_placement::ParagraphFloatPlacement {
                    flow, anchor_y: 0.0, stored_host_origin: None, stored_successor_line_origin: None, table_left: None, table_top: top, occupied_bottom: bottom,
                };
                let side = (!band).then(|| {
                    let left = crate::renderer::px_to_hwpunit(st.inline_flow_column().x, self.dpi);
                    FrameExclusion { horizontal: own.horizontal.start - left..own.horizontal.end - left, vertical: own.vertical.start - column..own.vertical.end - column, policy, more: false }
                });
                // [hwpx-cowork] 2026-12-27 쪽 맨 위가 아닌 자리의 띠는 다음 쪽을 열 때 첫 줄보다 먼저 넣는다. 넣지 않으면 그 쪽의 글이 개체 위를 지나간다(공개 문서 `issue8759` 문단 735: 종이 기준 그림 4,264~23,060 옆의 문단 737 이
                // 23,060 ↔ 5,280). 어울림은 다음 단의 옆자리(`side`)가 같은 일을 한다.
                if band && top > 0.5 {
                    st.queue_page_band(crate::renderer::typeset::PageBandRecord {
                        page: st.pages.len() + 1,
                        para_index: key.0,
                        control_index: key.1,
                        nested: 0,
                        top,
                        bottom,
                        zone_offset: 0.0,
                        square: Some(FrameExclusion { policy, more: false, horizontal: own.horizontal.clone(), vertical: own.vertical.clone() }),
                        kept: Default::default(),
                    });
                }
                st.defer_stored_frame(DeferredStoredFrameControl { kind: DeferredStoredFrameKind::Picture, para_index: key.0, control_index: key.1, placement, following_body_para_index: None, side });
                return Ok(Seat::Deferred { with_anchor: holds });
            }
            if st.reflow_ready() {
                st.request_reflow(crate::renderer::typeset::PageBandRecord {
                    page: st.pages.len(),
                    para_index: key.0,
                    control_index: key.1,
                    nested: 0,
                    top: self.record_px(top),
                    bottom: self.record_px(top + height),
                    zone_offset: st.current_zone_y_offset,
                    square: Some(FrameExclusion { policy, ..own }),
                    kept: Default::default(),
                });
                return Ok(Seat::Relayout);
            }
        }
        let settled = PlacementCandidate::from_common(key.0, key.1, common, own.horizontal, own.vertical);
        st.seat_stacked(settled, common.z_order, self.record_px(base), policy);
        Ok(Seat::Placed)
    }

    /// 개체의 차지 상자(쪽 절대 HU, 밀리기 전).
    fn stacked_box(&self, st: &TypesetState, host: &LoopHost<'_>, object: &Control, base: Hu) -> Option<crate::renderer::layout_frame::FrameExclusion> {
        let style = host.styles.para_style(host.para);
        let column = st.inline_flow_column();
        let (body, paper) = st.object_sheets();
        let container = LayoutRect { x: column.x + style.margin_left, width: (column.width - style.margin_left - style.margin_right).max(0.0), ..column };
        let frame = ObjectPlacementFrame {
            container: &container,
            column: &column,
            body: &body,
            paper: &paper,
            paragraph_y: column.y + self.record_px(base),
            alignment: style.alignment,
            dpi: self.dpi,
            extend_vert_limit: host.styles.flow_options.extend_vert_limit,
        };
        frame.occupied_on_row(object)
    }
}
