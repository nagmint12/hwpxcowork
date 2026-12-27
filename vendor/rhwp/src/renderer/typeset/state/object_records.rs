//! [hwpx-cowork] 2026-11-28 구조 정리 K5g( #8·#20): 개체 개체 기록 함수 — 쪽 배치 목록 끼움·
//!
use super::data::{PageBandRecord, PageBandVerdict};
use crate::renderer::typeset::{
    Control, PageItem, Paragraph, ResolvedStyleSet, TypesetState,
};
impl TypesetState {
    /// [hwpx-cowork] 2026-11-27 R8T compatlimit 원인 2: 본문 제한 개체 세로 들어감 검사의 한계 늘림(px). 개체 비트 5
    /// extendVertLimitToPageMargins(Hunmin 0x24·MS_WORD 0x1ec 묶음)이면 한계 = 본문 높이 + 아래 여백(엔진 쪽 배치의 꼬리말 영역 =
    /// 본문 아래끝 ~ 용지 − 꼬리말 여백). 한/글 2022 값 probe_objects_compatlimith picture-edge-*-2000: 그림 61400..69400 이
    /// 본문(65762) + 4252 안이라 이 쪽에 남는다. 글줄 쪽 끝 판정에는 쓰지 않는다. (용지 끝까지인지 — 꼬리말 여백 포함 — 는 이 시험지로
    /// 가르지 못한다: 4252 와 8504 사이 실측 없음.)
    pub(in crate::renderer::typeset) fn restricted_object_limit_extension(
        &self,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> f64 {
        Self::object_limit_extension_px(self.data.layout.footer_area.height, styles)
    }

    /// [hwpx-cowork] 2026-11-30 K9e (A)·개체: 늘림 몫 규칙 하나 — 옛 길(`restricted_object_limit_extension`)과 줄 짓기 계획의 들어감 검사
    /// (`InlineFlowFrame::object_limit_extension_hu`)가 같이 쓴다.
    pub(in crate::renderer::typeset) fn object_limit_extension_px(
        footer_area_height: f64,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> f64 {
        if styles.flow_options.extend_vert_limit {
            footer_area_height.max(0.0)
        } else {
            0.0
        }
    }

    /// 실제로 현재 단에 방출한 그림만 등록한다. 미래/다른 쪽의 그림은 예약하지 않는다.
    ///
    /// [#8282] 어울림 도형은 저장 줄이 없는 host 의 것만 등록한다. 저장 host 의 뒤 문단
    /// 위치는 저장 vpos 가 증언하므로(`register_page_anchored_square_table` 과 같은 계약)
    /// 저장 경로는 바꾸지 않는다.
    ///
    /// [hwpx-cowork] 2026-11-25 R4A: 등록 = 쪽 배치 목록에 끼우기. `avoid` 이면 끼우기 전에 겹침 피하기
    /// (같은 쪽의 문서 순서로 앞인 개체, 앞 문단 것 포함)로 내리고, 내린 자리를 배치(`PageListPushed`)가
    /// 그대로 쓰게 기록한다. 내린 양(px)을 돌려준다.
    pub(in crate::renderer::typeset) fn register_side_wrap_picture(
        &mut self,
        para_index: usize,
        control_index: usize,
        para: &Paragraph,
        paragraph_top: Option<f64>,
        styles: &ResolvedStyleSet,
        avoid: bool,
    ) -> f64 {
        //
        // 끼우지 않는다 — 다음 쪽(마지막 단이 아니면 다음 단) 맨 위 대기열로 보내고, 부른 쪽(순차 고리의 개체 차례)이 방금 이 단에 넣은 개체
        // 항목을 거둔다. 계획을 받은 문단의 개체 차례가 순차 고리로 도는 길(`typeset/inline_flow.rs` 확정 → `section/controls.rs`)도 계획의
        // 결정 하나를 따르게(계획 길 `object_place` 는 같은 대기열에 직접 넣음).
        if self
            .data
            .inline_flow_plans
            .get(&para_index)
            .is_some_and(|plan| plan.own_floats.iter().any(|own| own.control == control_index && own.deferred))
        {
            let is_item = |item: &crate::renderer::pagination::PageItem| {
                matches!(item, crate::renderer::pagination::PageItem::Shape { para_index: p, control_index: c }
                    if *p == para_index && *c == control_index)
            };
            if let Some(position) = self.data.current_items.iter().rposition(is_item) {
                self.data.current_items.remove(position);
            }
            let queued = self
                .data
                .deferred_next_page_stored_frames
                .iter()
                .chain(self.data.deferred_next_column_stored_frames.iter())
                .any(|frame| frame.para_index == para_index && frame.control_index == control_index);
            if !queued {
                if let Some(placement) = para.controls.get(control_index).and_then(|control| {
                    crate::renderer::float_placement::next_page_top_placement(control, true, self.data.layout.dpi)
                }) {
                    let side = self.side_carried_to_next_column(para_index, control_index, para, styles);
                    let frame = crate::renderer::typeset::DeferredStoredFrameControl {
                        following_body_para_index: None, side,
                        kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
                        para_index,
                        control_index,
                        placement,
                    };
                    self.defer_shape(frame, para, styles);
                }
            }
            return 0.0;
        }
        let common = match para.controls.get(control_index) {
            Some(Control::Picture(picture)) => &picture.common,
            Some(Control::Shape(shape))
                if true =>
            {
                shape.common()
            }
            // [hwpx-cowork] 2026-12-22: 떠 있는 수식도 쪽 배치 목록의 기록이다(뒤 문단이 피하는 띠 — 한/글 2022 A-8fd8125a6cc0: 오프셋 2000 수식 아래
            // 뒤 문단 11960).
            Some(Control::Equation(equation))
                if true =>
            {
                &equation.common
            }
            _ => return 0.0,
        };
        // [hwpx-cowork] 2026-11-30 K9e — 쪽 배치 목록: 줄 짓기 계획이 놓은 자기 개체(저장 줄 없는 문단 — `own_floats`)는 계획이 이 단에서
        // 정한 자리가 배치 기록이다 — 문단 원점은 그 계획의 시작(단 상대)이다. 부른 쪽의 원점(`picture_host_origin` — 줄 수용 전에 잡음)은
        // 앵커째 넘김(section/flow.rs 의 newPage)으로 문단이 새 쪽에서 시작하면 앞 쪽 것이라 None 으로 오는데, 종전에는 여기서 돌아가 띠를
        // 목록에 끼우지 않았다(compatlimits picture-edge-1-0 문단 107 → 뒤 글 108 이 띠를 안 봄: 1980 ↔ 한/글 8000).
        // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 저장 줄 있는 글 문단도 줄 짓기 계획이 자기 개체를 놓았으면(`planned_stored` — 겹침 피하기 뒤 자리,
        // `inline_flow::supports_stored_float_host`) 그 자리가 배치 기록이다. 부른 쪽(`section/controls.rs`)은 저장 줄 문단에 원점을 넘기지
        // 않아(저장 vpos 소유) 종전에는 여기서 돌아가 목록에 끼우지 않았다 — 뒤 문단 계획이 그 그림을 못 보고 전폭 줄을 지었다(line-s2_saved_flags
        // retry-with-next-record 문단 87: 한/글 2022 저장 줄 10440 [0..31000]·[40000..] ↔ 전폭).
        let paragraph_top = paragraph_top.or_else(|| {
            self.data
                .inline_flow_plans
                .get(&para_index)
                .filter(|plan| plan.own_floats.iter().any(|own| own.control == control_index && !own.deferred))
                .map(|plan| plan.start)
        });
        if common.vert_rel_to == crate::model::shape::VertRelTo::Para && paragraph_top.is_none() {
            // 배치 소유자가 아직 문단 원점을 전달하지 않은 경로는 원시 vpos로 추정하지 않는다.
            return 0.0;
        }
        if !self.data.current_items.iter().any(|item| {
            matches!(item, PageItem::Shape { para_index: pi, control_index: ci }
            if *pi == para_index && *ci == control_index)
        }) {
            return 0.0;
        }
        let column = self.inline_flow_column();
        let style = styles.para_styles.get(para.para_shape_id as usize);
        let left = style.map_or(0.0, |s| s.margin_left);
        let right = style.map_or(0.0, |s| s.margin_right);
        let container = crate::renderer::page_layout::LayoutRect {
            x: column.x + left,
            width: (column.width - left - right).max(0.0),
            ..column
        };
        let (body, paper) = self.object_sheets();
        let frame = crate::renderer::float_placement::ObjectPlacementFrame {
            container: &container,
            column: &column,
            body: &body,
            paper: &paper,
            paragraph_y: column.y + paragraph_top.unwrap_or(0.0),
            alignment: style.map_or(crate::model::style::Alignment::Left, |s| s.alignment),
            dpi: self.data.layout.dpi,
            extend_vert_limit: styles.flow_options.extend_vert_limit,
        };
        let control = &para.controls[control_index];
        let exclusion = match control {
            Control::Picture(picture) => {
                frame.picture_exclusion(picture, para, control_index, styles)
            }
            Control::Shape(shape) => frame.shape_exclusion(shape),
            Control::Equation(equation) => frame.equation_exclusion(equation),
            _ => None,
        };
        // [hwpx-cowork] 2026-11-25 R4A: 자리차지 개체도 쪽 배치 목록의 기록이다 — 뒤 개체의 겹침 피하기 장애물이고, 자기도
        // 문서 순서로 앞인 기록 아래로 내려간다(어울림 앞 개체도 민다: floats fl-same-square-prev B 9980).
        // 줄은 지금처럼 흐름 밀기가 막으므로 줄 조각 배제는 내렸을 때만 단 전폭 띠로 둔다(기록과 줄 상자 겹침의 자리차지 = 그 줄을 비움).
        // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 저장 줄 문단이라도 줄 짓기 계획이 놓은 자기 자리차지 개체(`planned_stored`)는 같은 기록이다 —
        // 부른 쪽은 저장 줄 문단에 `avoid` 를 끄므로(저장 vpos 소유) 종전에는 여기서 돌아가 그리기가 저장 vpos 틈으로 자리를 다시 추정했다
        // (line-s2_saved_flags retry-with-next-record 문단 86: 전폭 자리차지 그림이 문단 위 1980 이 아니라 뒤 문단 자리 10440 에 그려짐).
        let topbottom = exclusion.is_none()
            && (avoid)
            && common.text_wrap == crate::model::shape::TextWrap::TopAndBottom;
        let natural = match exclusion {
            Some(exclusion) => exclusion,
            None if topbottom => {
                let occupied = match control {
                    Control::Picture(picture) => {
                        frame.picture_occupied(picture, para, control_index, styles)
                    }
                    Control::Shape(shape) => frame.shape_occupied(shape),
                    Control::Equation(equation) => frame.equation_occupied(equation),
                    _ => None,
                };
                let Some(occupied) = occupied else {
                    return 0.0;
                };
                occupied
            }
            None => return 0.0,
        };
        if !topbottom {
            self.data
                .unwitnessed_side_wraps
                .insert((para_index, control_index));
        }
        //
        let limit = crate::renderer::px_to_hwpunit(column.y + self.available_height(), self.data.layout.dpi);
        // [hwpx-cowork] 2026-11-26 R4P2: 줄 짓기 계획이 놓은 자기 개체(앵커 줄 오프셋·겹침 피하기 — 단 하나 채우기 줄 고리)는 그 자리를
        // 그대로 목록에 끼운다(다시 재지 않음 — 측정·배치 공통 결과).
        let planned = self
            .data
            .inline_flow_plans
            .get(&para_index)
            .and_then(|plan| plan.own_floats.iter().find(|own| own.control == control_index))
            .cloned();
        let (line, dy_hu) = if let Some(own) = planned {
            let candidate = crate::renderer::page_placement_list::PlacementCandidate::from_common(
                para_index,
                control_index,
                common,
                own.occupied.horizontal.clone(),
                own.occupied.vertical.clone(),
            );
            if let Err(never) = self.data.placement_list.upsert_with_storage(
                crate::renderer::page_placement_list::PlacedObject::from_candidate(
                    &candidate,
                    common.z_order,
                    Some(own.occupied.clone()),
                ),
                &crate::storage::Unbounded,
            ) {
                match never {}
            }
            (own.occupied, own.dy_hu)
        } else {
            match self.data.placement_list.place_fitting_with_storage(
                para_index,
                control_index,
                common,
                natural,
                avoid,
                styles.flow_options.require_both_overlap,
                limit,
                &crate::storage::Unbounded,
            ) {
                Ok(placed) => placed,
                Err(never) => match never {},
            }
        };
        if topbottom {
            // [hwpx-cowork] 2026-11-26 R4P2: 줄 짓기 계획이 자기 자리차지를 피해 줄을 놓은 문단(`supports_topbottom_float_host`
            // + 확정 계획 — 개체를 놓고 줄을 다시 나눈 계획)은 내리지 않은 개체도 뒤 줄을 막는다. 띠는 계획과 같은 값.
            let owns_lines = self.data.inline_flow_plans.contains_key(&para_index)
                && crate::renderer::inline_flow::plan_owns_topbottom_lines(para);
            let band = (dy_hu > 0 || owns_lines)
                .then(|| {
                    crate::renderer::inline_flow::topbottom_line_band(
                        &line,
                        &column,
                        &container,
                        self.data.layout.dpi,
                    )
                })
                .flatten();
            self.data.placement_list.set_line(para_index, control_index, band);
        }
        let dpi = self.data.layout.dpi;
        let to_column = |hu: i32| crate::renderer::hwpunit_to_px(hu, dpi) - column.y;
        if dy_hu == 0 {
            return 0.0;
        }
        // 배치(그리기)는 자리식으로 다시 잰 자리에 이 양만큼 더한다 — 측정과 같은 겹침 피하기 결과를 쓴다.
        let dy = crate::renderer::hwpunit_to_px(dy_hu, dpi);
        self.data.paragraph_float_placements.insert(
            (para_index, control_index),
            crate::renderer::float_placement::ParagraphFloatPlacement {
                flow: crate::renderer::float_placement::ParagraphFloatFlow::PageListPushed { dy },
                anchor_y: paragraph_top.unwrap_or(0.0),
                stored_host_origin: None,
                stored_successor_line_origin: None,
                table_left: None,
                table_top: to_column(line.vertical.start),
                occupied_bottom: to_column(line.vertical.end),
            },
        );
        dy
    }

    /// [hwpx-cowork] 2026-12-26 새 길로 짠 표와 한 문단인 글 앞·글 뒤 개체가 기대는 자리(단 위끝 기준 px).
    pub(in crate::renderer::typeset) fn seat_layer_object(&mut self, key: (usize, usize), anchor: f64) {
        let placement = crate::renderer::float_placement::ParagraphFloatPlacement {
            flow: crate::renderer::float_placement::ParagraphFloatFlow::OnRow,
            anchor_y: anchor,
            stored_host_origin: None,
            stored_successor_line_origin: None,
            table_left: None,
            table_top: anchor,
            occupied_bottom: anchor,
        };
        self.data.paragraph_float_placements.insert(key, placement);
    }

    /// [hwpx-cowork] 2026-12-27 다음 단 맨 위로 넘어가는 제 어울림 개체의 차지 상자(단 왼쪽·위끝 기준). 다른 종류는 흐름이나 제 층이 맡는다.
    pub(in crate::renderer::typeset) fn side_carried_to_next_column(
        &self,
        para_index: usize,
        control_index: usize,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
    ) -> Option<crate::renderer::layout_frame::FrameExclusion> {
        use crate::renderer::page_placement_list::{control_common, PlacedWrap};
        let common = control_common(para.controls.get(control_index)?)?;
        if PlacedWrap::from_text_wrap(common.text_wrap) != PlacedWrap::Square {
            return None;
        }
        let planned = self.data.inline_flow_plans.get(&para_index).and_then(|plan| plan.own_floats.iter().find(|own| own.control == control_index));
        let occupied = planned.map(|own| own.occupied.clone()).or_else(|| self.occupied_here(para_index, control_index, para, styles))?;
        let left = crate::renderer::px_to_hwpunit(self.inline_flow_column().x, self.data.layout.dpi);
        let across = occupied.horizontal.start - left..occupied.horizontal.end - left;
        let height = occupied.vertical.end - occupied.vertical.start;
        Some(crate::renderer::layout_frame::FrameExclusion { horizontal: across, vertical: 0..height, ..occupied })
    }

    /// 넘어온 어울림 개체의 상자를 이 단의 배치 목록에 넣는다.
    pub(in crate::renderer::typeset) fn seat_carried_side(&mut self, frame: &crate::renderer::typeset::DeferredStoredFrameControl) {
        use crate::renderer::page_placement_list::{PlacedObject, PlacedWrap, PlacementCandidate};
        let Some(side) = &frame.side else { return };
        let column = self.inline_flow_column();
        let (left, top) = (crate::renderer::px_to_hwpunit(column.x, self.data.layout.dpi), crate::renderer::px_to_hwpunit(column.y, self.data.layout.dpi));
        let (horizontal, vertical) = (side.horizontal.start + left..side.horizontal.end + left, side.vertical.start + top..side.vertical.end + top);
        let line = crate::renderer::layout_frame::FrameExclusion { horizontal: horizontal.clone(), vertical: vertical.clone(), ..side.clone() };
        let candidate = PlacementCandidate {
            para_index: frame.para_index, control_index: frame.control_index, wrap: PlacedWrap::Square, para_flow: true, allow_overlap: false, horizontal, vertical,
        };
        if let Err(never) = self.data.placement_list.upsert_with_storage(PlacedObject::from_candidate(&candidate, 0, Some(line)), &crate::storage::Unbounded) {
            match never {}
        }
    }

    /// [hwpx-cowork] 2026-12-27 쪽·종이 기준 어울림 그림·도형도 어울림 표와 같은 판정이다([`Self::page_square_reflow_record`]): 이미 놓인 앞 줄보다 위에서 시작하면
    /// 개체를 남기고 그 쪽을 처음부터 다시 조판한다. 공개 문서 `issue8842` 구역 2 문단 734: 그림 −1,575~60,763, 앵커는 3,840 → 그 쪽의 줄이 60,763 부터.
    pub(in crate::renderer::typeset) fn redo_page_under_square_object(&mut self, para_index: usize, control_index: usize, para: &Paragraph, anchor_start_px: f64) {
        use crate::model::shape::VertRelTo;
        use crate::renderer::page_placement_list::{control_common, PlacedWrap};
        let anchored = para.controls.get(control_index).and_then(control_common).is_some_and(|common| {
            !common.treat_as_char && PlacedWrap::from_text_wrap(common.text_wrap) == PlacedWrap::Square && matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
        });
        if !anchored {
            return;
        }
        let Some(exclusion) = self.data.placement_list.get(para_index, control_index).and_then(|entry| entry.line.clone()) else { return };
        if let Some(record) = self.square_reflow_record(para_index, control_index, exclusion, anchor_start_px) {
            self.request_reflow(record);
        }
    }

    /// [#7696] 쪽·종이 기준 자리차지(TopAndBottom) 그림·도형의 바깥 여백 포함 세로 밴드를
    /// 현재 단의 흐름 배제 구간으로 등록한다.
    ///
    /// 자리차지 개체는 위치와 무관하게 그 세로 구간에서 본문을 받지 않는다. 문단 기준 개체는
    /// 흐름 전진(pushdown)으로 계상되지만, 쪽·종이 기준 개체는 흐름 밖의 절대 위치라 흐름이
    /// 밴드에 들어와도 아무도 밀어내지 않았다. 한/글은 밴드 안에서 시작하는 문단을 밴드 아래로
    /// 보내고, 밴드가 본문 아래까지 이어지면 다음 쪽으로 보낸다(hwpspec 구역 3 표제 쪽:
    /// 종이 기준 그림 아래 빈 문단의 저장 vpos 가 그림 하단과 같고 정본은 다음 쪽에 둔다).
    ///
    /// 실제로 현재 단에 방출한 개체만, 현재 단과 가로로 겹칠 때만 등록한다.
    pub(in crate::renderer::typeset) fn register_page_anchored_topbottom_band(
        &mut self,
        para_index: usize,
        control_index: usize,
        para: &Paragraph,
    ) {
        let Some(control) = para.controls.get(control_index) else {
            return;
        };
        if !self.data.current_items.iter().any(|item| {
            matches!(item, PageItem::Shape { para_index: pi, control_index: ci }
            if *pi == para_index && *ci == control_index)
        }) {
            return;
        }
        // [hwpx-cowork] 2026-11-26 R4P3: 앵커 첫 줄보다 먼저 판정·놓은 차수 0 띠(그대로 놓기 판정)와 다시 조판이 남긴 기록
        // (쪽 처음에 넣음)은 이미 이 단의 띠다 — 앞 문단 시작을 미는 종전 근사(`register_page_band_zone`)를 쓰지 않는다.
        let page = self.data.pages.len();
        if self.data.page_band_preplaced.iter().any(|r| {
            r.page == page && r.para_index == para_index && r.control_index == control_index && r.nested == 0
        }) || self.reflow_kept_page(para_index, control_index) == Some(page)
        {
            return;
        }
        let column = self.inline_flow_column();
        let (body, paper) = self.object_sheets();
        let frame = crate::renderer::float_placement::ObjectPlacementFrame {
            container: &column,
            column: &column,
            body: &body,
            paper: &paper,
            paragraph_y: column.y,
            alignment: crate::model::style::Alignment::Left,
            dpi: self.data.layout.dpi,
            // 쪽·종이 기준 자리차지 띠만 본다(vertical_offset 의 문단 기준 갈래 밖).
            extend_vert_limit: false,
        };
        let Some((top, bottom)) = frame.page_anchored_topbottom_band(control) else {
            return;
        };
        self.register_page_band_zone(para_index, para, top - column.y, bottom - column.y);
    }

    /// [hwpx-cowork] 2026-11-26: 흐름 관계 판정이 보통 갈래(개체만 다음 쪽 대기열)를 낸 개체의 다음 쪽 자리.
    /// 다음 쪽 단 처음에 첫 줄보다 먼저 같은 쪽 자리(세로 오프셋 그대로)에 놓이고, 이 쪽 글은 제자리다.
    /// 한/글 2022: floats fl-page-pic-late-anchor(쪽 위 그림 0..8000 → 다음 쪽 맨 위, 다음 쪽 흐름은 그림 아래),
    /// r4p3reflow rf-plain-late(세로 10000·높이 5000 → 다음 쪽 10000, 다음 쪽 줄 0·1980·3960 은 띠 위에 그대로).
    /// 띠가 단 맨 위에서 시작하면 다음 쪽 흐름을 띠 아래끝에서 시작하고(종전 길), 아니면 다음 쪽을 열 때 띠로 넣어 걸린 줄만
    /// 띠 아래로 보낸다(`page_band_queue`). 개체 차지 상자가 본문 아래를 넘으면 맡지 않는다(실측 없음).
    pub(in crate::renderer::typeset) fn late_page_band_next_page_placement(
        &self,
        para_index: usize,
        para: &Paragraph,
        control_index: usize,
        anchor_flow_y: f64,
    ) -> Option<(crate::renderer::float_placement::ParagraphFloatPlacement, Option<PageBandRecord>)> {
        self.next_page_of_late_band(self.page_band_verdict_at(para_index, para, control_index, 0, anchor_flow_y, None)?)
    }

    /// 0x200(개체만 다음 쪽)을 받은 띠의 다음 쪽 자리.
    pub(in crate::renderer::typeset) fn next_page_of_late_band(
        &self,
        judged: super::data::PageBandJudgement,
    ) -> Option<(crate::renderer::float_placement::ParagraphFloatPlacement, Option<PageBandRecord>)> {
        let PageBandRecord { top, bottom, .. } = judged.record;
        let body_height = self.data.layout.body_area.height;
        if judged.verdict != PageBandVerdict::NextPage || bottom > body_height + 0.5 {
            return None;
        }
        let at_top = top.abs() <= 0.5;
        let placement = crate::renderer::float_placement::ParagraphFloatPlacement {
            flow: crate::renderer::float_placement::ParagraphFloatFlow::StoredPicture {
                next_flow_y: if at_top { bottom } else { 0.0 },
            },
            anchor_y: 0.0,
            stored_host_origin: None,
            stored_successor_line_origin: None,
            table_left: None,
            table_top: top,
            occupied_bottom: bottom,
        };
        let queued = (!at_top).then(|| PageBandRecord { page: self.data.pages.len() + 1, ..judged.record });
        Some((placement, queued))
    }

    fn register_page_band_zone(&mut self, para_index: usize, para: &Paragraph, top: f64, bottom: f64) {
        // [hwpx-cowork] 한/글 2022 는 쪽·종이 기준 자리차지 개체의 띠 안에서 시작하는 문단을
        // 앵커 뒤뿐 아니라 **같은 단의 앵커 앞 문단·앵커 문단 자신**도 띠 아래로 보낸다 — 조판 회귀
        // 시험 A 본문·다단 `v-PAGE-TOP`·`v-PAGE-INSIDE`·`v-PAPER-*` 생성본(한/글 2022 쪽 그림·재저장
        // 줄): 본문 맨 위 개체(높이 6000) 아래로 첫 문단 6000, 둘째 7980, 앵커 9960, 뒤 문단 11940.
        // 띠가 아직 아래(`v-PAGE-CENTER`)면 앞 문단·앵커를 밀지 않는다(앵커 글 3960). fork 는 배치에서만
        // 밀었다(layout `shape_reserved` 앞 문단 규칙, 측정은 몰랐다). 여기서는 측정이 띠에 든 첫 문단의
        // 시작을 띠 하단으로 확정하고(`page_band_flow_starts`, 배치가 같은 값을 소비) 뒤 흐름을 같은 양만큼
        // 민다. 저장 줄 없는 문단만(저장본은 한/글 사다리가 그 자리를 이미 담는다). 미주 안 개체는 본문을
        // 밀지 않는다(같은 시험 미주 `v-PAGE-TOP`: 뒤 문단 5940). 민 흐름이 단을 넘치면 다시 나누지 않으므로
        // 그때는 종전대로 둔다.
        let anchor_in_endnote = self
            .data
            .endnote_para_base
            .is_some_and(|base| para_index >= base);
        if !anchor_in_endnote {
            let first_in_band = self
                .data
                .column_generated_para_starts
                .iter()
                .copied()
                .find(|&(pi, start)| pi <= para_index && start + 0.5 >= top && start < bottom - 0.5);
            if let Some((pushed_para, start)) = first_in_band {
                let delta = bottom - start;
                if self.data.current_height + delta <= self.available_height() + 0.5 {
                    self.advance_flow_by(delta);
                    self.data.page_band_flow_starts.insert(pushed_para, bottom);
                    for entry in self.data.column_generated_para_starts.iter_mut() {
                        if entry.0 >= pushed_para {
                            entry.1 += delta;
                        }
                    }
                }
            }
        }
        if bottom <= self.data.current_height + 0.5 {
            return;
        }
        self.data
            .page_anchored_bands
            .push(crate::renderer::typeset::VisibleFloatExclusion {
                para_index,
                picture_before_after_clear: None,
                computed_first_line: false,
                top,
                bottom,
            });
    }

    fn square_reflow_record(
        &self,
        para_index: usize,
        control_index: usize,
        exclusion: crate::renderer::layout_frame::FrameExclusion,
        anchor_start_px: f64,
    ) -> Option<PageBandRecord> {
        let page = self.data.pages.len();
        if self.reflow_kept_page(para_index, control_index) == Some(page) || !self.reflow_ready() {
            return None;
        }
        if !self.data.current_items.iter().any(|item| item.para_index() != para_index) {
            return None;
        }
        let dpi = self.data.layout.dpi;
        let column = self.inline_flow_column();
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, dpi);
        let anchor_abs = hu(column.y + anchor_start_px);
        if exclusion.vertical.start >= anchor_abs {
            return None;
        }
        let body_top = hu(self.data.layout.body_area.y);
        let h = hu(self.data.layout.body_area.height);
        let e = exclusion.vertical.end - body_top;
        let y = anchor_abs - body_top;
        if !(e < h - 1000 || y < h - h / 4) {
            return None;
        }
        Some(PageBandRecord {
            page,
            para_index,
            control_index,
            nested: 0,
            top: crate::renderer::hwpunit_to_px(exclusion.vertical.start, dpi) - column.y,
            bottom: crate::renderer::hwpunit_to_px(exclusion.vertical.end, dpi) - column.y,
            zone_offset: self.data.current_zone_y_offset,
            square: Some(exclusion),
            kept: Default::default(),
        })
    }

    /// [hwpx-cowork] 2026-11-28: 쪽 배치 목록 기록 중 차지 상자 기록이 빈 것을 생산자
    /// `object_alignment::object_box_hu` 하나로 채운다(2단계 ⓟ — 아무도 읽지 않음, 결과 그대로). 목록은 구역마다의 상태라 기록의
    /// 문단 번호는 이 구역 `paragraphs` 의 것이다. 표의 몸 높이 = 그 표를 놓은 기록의 차지 높이 − 바깥 위·아래 여백 − 위/아래 캡션
    /// (놓기가 이미 쓴 표 조각/칸 조판 높이 — 다시 재지 않는다). 기록은 `self.data.value` 로 직접 써 상태 세대(revision)를 새로 받지 않는다
    /// (ⓟ — 읽는 곳이 없어 세대가 바뀔 까닭이 없고, 세대를 열쇠로 쓰는 미주 측정 기억·체크포인트를 더 비우지 않게 — 단 K14ⓟ 와 같은 방식).
    pub(in crate::renderer::typeset) fn fill_object_boxes(&mut self, paragraphs: &[Paragraph], extend_vert_limit: bool) {
        let count = self.data.placement_list.entries().len();
        for index in 0..count {
            let entry = &self.data.placement_list.entries()[index];
            if entry.object_box.is_some() {
                continue;
            }
            let Some(control) = paragraphs
                .get(entry.para_index)
                .and_then(|para| para.controls.get(entry.control_index))
            else {
                continue;
            };
            let table_height_hu = match control {
                Control::Table(table) => Some(
                    entry
                        .vertical
                        .end
                        .saturating_sub(entry.vertical.start)
                        .saturating_sub(i32::from(table.outer_margin_top).max(0))
                        .saturating_sub(i32::from(table.outer_margin_bottom).max(0))
                        // [hwpx-cowork] 2026-11-30 K11b: 캡션 몫은 차지 상자 규칙 하나(`object_box_hu` 와 같은 캡션 높이 + 간격).
                        .saturating_sub(
                            table.caption.as_ref().filter(|c| !c.paragraphs.is_empty() && matches!(c.direction, crate::model::shape::CaptionDirection::Top | crate::model::shape::CaptionDirection::Bottom))
                                .map_or(0, |c| crate::renderer::object_alignment::caption_box_height_hu(Some(c)).saturating_add(i32::from(c.spacing))),
                        ),
                ),
                _ => None,
            };
            if let Some(object_box) =
                crate::renderer::object_alignment::object_box_hu(control, table_height_hu, extend_vert_limit)
            {
                self.data.value.placement_list.set_object_box_at(index, object_box);
            }
        }
    }
}
