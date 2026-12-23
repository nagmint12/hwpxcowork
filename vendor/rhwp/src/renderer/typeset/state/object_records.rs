//! [hwpx-cowork] 2026-11-28 구조 정리 K5g( #8·#20): 개체 개체 기록 함수 — 쪽 배치 목록 끼움·
//!
use super::data::{PageBandRecord, PageBandVerdict};
use crate::renderer::typeset::{
    hwpunit_to_px, Control, PageItem, Paragraph, ResolvedStyleSet, TypesetState,
};
impl TypesetState {
    /// [#8660] 쪽 영역 안 제한 개체의 다음 쪽 이월 판정에 쓸 기준 문단 위 끝 y.
    ///
    /// 한컴이 저장한 첫 줄 위치(`vertical_pos`)가 있으면 흐름 누적과 저장 위치 중 작은
    /// 쪽을 쓴다. 어울림 표 옆 글줄처럼 흐름 누적이 한컴보다 커지는 경우가 있다(실측 33px).
    /// 저장 줄이 없는 문서는 rhwp 가 다시 조판한 흐름 위치를 쓰되, 이 단에서 기준 문단
    /// 앞에 놓인 항목이 모두 문단 항목(글줄·글자처럼 개체)일 때만 쓴다. 앞에 떠 있는
    /// 표·개체 항목이 있으면 그 둘레 글 흐름 재계산이 한컴과 어긋날 수 있어(실측 14~70px)
    /// 이월을 판정하지 않고 기존 같은 쪽 하단 끌어올림을 유지한다.
    pub(in crate::renderer::typeset) fn restricted_object_host_top(
        &self,
        para_index: usize,
        para: &Paragraph,
        flow_y: f64,
        dpi: f64,
    ) -> Option<f64> {
        let profile = &self.data.profile;
        if profile.session_edited() {
            return None;
        }
        let stored_layout = profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout();
        if let (true, Some(seg)) = (stored_layout, para.line_segs.first()) {
            let stored_y = crate::renderer::hwpunit_to_px(
                seg.vertical_pos
                    .saturating_sub(self.data.vpos_page_base.unwrap_or(0)),
                dpi,
            );
            return (stored_y.is_finite() && stored_y >= 0.0).then(|| flow_y.min(stored_y));
        }
        if !para.line_segs.is_empty() {
            return None;
        }
        let text_only_before = self
            .data
            .current_items
            .iter()
            .filter(|item| item.para_index() < para_index)
            .all(|item| {
                matches!(
                    item,
                    crate::renderer::pagination::PageItem::FullParagraph { .. }
                        | crate::renderer::pagination::PageItem::PartialParagraph { .. }
                )
            });
        text_only_before.then_some(flow_y)
    }

    ///
    /// extendVertLimitToPageMargins(Hunmin·MS_WORD 묶음)이면 한계 = 본문 높이 + 아래 여백(엔진 쪽 배치의 꼬리말 영역 =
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
                    self.defer_computed_frame(crate::renderer::typeset::DeferredStoredFrameControl {
                        following_body_para_index: None,
                        kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
                        para_index,
                        control_index,
                        placement,
                    });
                }
            }
            return 0.0;
        }
        // [hwpx-cowork] 2026-11-26 R6B: 저장 줄 있는 표 문단이라도 줄 고리 계획이 놓은 자기 도형은 목록의 기록이다(개체 자리는
        // 한/글이 저장 줄과 별개로 다시 정함 — 개체 자리·겹침 피하기).
        let planned_stored = !crate::renderer::para_has_no_stored_line_segs(para)
            && self
                .data
                .inline_flow_plans
                .get(&para_index)
                .is_some_and(|plan| plan.own_floats.iter().any(|own| own.control == control_index));
        let common = match para.controls.get(control_index) {
            Some(Control::Picture(picture)) => &picture.common,
            Some(Control::Shape(shape))
                if crate::renderer::para_has_no_stored_line_segs(para) || planned_stored =>
            {
                shape.common()
            }
            // [hwpx-cowork] 2026-12-22: 떠 있는 수식도 쪽 배치 목록의 기록이다(뒤 문단이 피하는 띠 — 한/글 2022 A-8fd8125a6cc0: 오프셋 2000 수식 아래
            // 뒤 문단 11960).
            Some(Control::Equation(equation))
                if crate::renderer::para_has_no_stored_line_segs(para) || planned_stored =>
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
            if !crate::renderer::para_has_no_stored_line_segs(para) && !planned_stored {
                return None;
            }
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
        let paper = crate::renderer::page_layout::LayoutRect {
            x: 0.0,
            y: 0.0,
            width: self.data.layout.page_width,
            height: self.data.layout.page_height,
        };
        let frame = crate::renderer::float_placement::ObjectPlacementFrame {
            container: &container,
            column: &column,
            body: &self.data.layout.body_area,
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
            && (avoid || planned_stored)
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
        if crate::renderer::para_has_no_stored_line_segs(para) && !topbottom {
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
        if planned_stored {
            // [hwpx-cowork] 2026-11-26 R6B: 저장 줄 있는 문단의 계획 개체는 배치 기록(개체 크기·자리 x·y)을 그리기에 '확정 자리 + 뒤 글줄 원점'
            // 으로 넘긴다 — 같은 빈 앵커의 공동 개체(`sibling_objects`)와 같은 계약(그림 = 차지 상자 위끝, 도형 = 앵커 원점, 문단 끝 =
            // 계획의 흐름 끝). 저장 줄 문단의 그리기는 저장 vpos 틈으로 그림 자리를 다시 추정하므로(#1079 바닥 정렬·첫 줄 밀림 되돌리기)
            // 내린 양(`PageListPushed`)만으로는 계획 자리가 되지 않는다.
            let next_flow_y = self
                .data
                .inline_flow_plans
                .get(&para_index)
                .map_or(0.0, |plan| plan.end);
            self.record_line_loop_float_placement(
                para_index,
                control_index,
                para,
                &line,
                paragraph_top.unwrap_or(0.0),
                next_flow_y,
                styles,
            );
            return crate::renderer::hwpunit_to_px(dy_hu, dpi);
        }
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

    /// [hwpx-cowork] 2026-11-26 R6B: 줄 고리가 자리를 정한 자리차지 그림·도형을 그리기에 '확정 자리(개체 크기·자리 배치 기록) + 뒤
    /// 흐름 원점'으로 넘긴다 — 같은 빈 앵커의 공동 개체(`sibling_objects`)와 같은 계약: 그림 = `SiblingObjects`(차지 상자 위끝),
    /// 도형 = `StoredPicture`(앵커 원점 = 상자 위끝 − vertical_offset 세로 오프셋 — 도형 그리기가 오프셋을 한 번 더함), 문단 끝·뒤 흐름 =
    /// `next_flow_y`(단 상대 px). `occupied` 는 쪽 절대 HU 차지 상자.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn record_line_loop_float_placement(
        &mut self,
        para_index: usize,
        control_index: usize,
        para: &Paragraph,
        occupied: &crate::renderer::layout_frame::FrameExclusion,
        anchor: f64,
        next_flow_y: f64,
        styles: &ResolvedStyleSet,
    ) {
        let column = self.inline_flow_column();
        let dpi = self.data.layout.dpi;
        let to_column = |hu: i32| crate::renderer::hwpunit_to_px(hu, dpi) - column.y;
        // [hwpx-cowork] 2026-12-01 K9e: '뒤 문단 글줄 원점 = 흐름 끝'(뒤 문단 앞 간격을 개체 띠가 흡수 — `stored_frame_successor_shared_spacing_px`)은
        // 글 없는 앵커(공동 개체 `sibling_objects` 와 같은 계약)만이다. 글 있는 host 는 마지막 글줄 끝(뒤 간격 포함)이 흐름 끝이고 뒤 문단은 제 앞
        // 간격을 더한다. 한/글 사용자 문서 mwwzt663 구역 0 문단 0(글 + 자리차지 그림 + 종이 기준 글 앞 선, 저장 줄 4650): 다음 문단 12250 =
        // 8250 + 뒤 2000 + 앞 2000. 종전 10250(앞 간격을 흡수로 셈) — 5bbe4c0bd2 로 이 꼴이 틀 길(줄 고리)에 든 뒤 생긴 회귀(같은 꼴 다섯 문서).
        let successor_origin = (!crate::renderer::typeset::para_has_visible_text(para)).then_some(next_flow_y);
        let placement = match para.controls.get(control_index) {
            Some(Control::Picture(_)) => crate::renderer::float_placement::ParagraphFloatPlacement {
                flow: crate::renderer::float_placement::ParagraphFloatFlow::SiblingObjects { next_flow_y },
                anchor_y: anchor,
                stored_host_origin: Some(anchor),
                stored_successor_line_origin: successor_origin,
                table_left: None,
                table_top: to_column(occupied.vertical.start),
                occupied_bottom: to_column(occupied.vertical.end),
            },
            // [hwpx-cowork] 2026-12-22: 수식도 도형과 같은 떠 있는 개체다(같은 `ShapeObject` 그리기 길 — 한/글 개체 크기·자리는 개체 종류를 가르지 않는다).
            // 종전에는 여기서 빠져 문단 끝을 개체 줄이 다시 앵커 앞으로 되돌렸다 — 한/글 2022 `A-0b4f878d7ea0`: 앵커 글 9960·다음 문단 11940,
            // 종전 엔진은 다음 문단 5942(수식 5998..11998 위에 겹침).
            Some(control @ (Control::Shape(_) | Control::Equation(_))) => crate::renderer::float_placement::ParagraphFloatPlacement {
                flow: crate::renderer::float_placement::ParagraphFloatFlow::StoredPicture { next_flow_y },
                anchor_y: to_column(occupied.vertical.start)
                    - crate::renderer::hwpunit_to_px(
                        crate::renderer::object_alignment::vertical_offset_hu(
                            crate::renderer::page_placement_list::control_common(control)
                                .expect("도형·수식은 개체 공통 속성을 가진다"),
                            styles.flow_options.extend_vert_limit,
                        ),
                        dpi,
                    ),
                stored_host_origin: None,
                stored_successor_line_origin: successor_origin,
                table_left: None,
                table_top: to_column(occupied.vertical.start),
                occupied_bottom: to_column(occupied.vertical.end),
            },
            _ => return,
        };
        self.data
            .paragraph_float_placements
            .insert((para_index, control_index), placement);
    }

    /// [hwpx-cowork] 2026-11-26 R5B: 줄 짓기 계획(줄 고리의 개체 놓기)이 놓은 자기 표를 쪽 배치 목록
    ///에 끼운다 — 그림·도형과 같은 기록(차지 상자 = 계획이 겹침 피하기 뒤 정한 자리, 줄 조각 = 문단 상자와
    /// 가로로 겹치면 단 전폭 띠 기록과 줄 상자 겹침). 다시 재지 않는다(측정·배치 공통 결과). 뒤 문단의 줄·개체가 이 기록을 피한다.
    pub(in crate::renderer::typeset) fn register_planned_own_table(
        &mut self,
        para_index: usize,
        control_index: usize,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
    ) {
        let Some(common) = para
            .controls
            .get(control_index)
            .and_then(crate::renderer::page_placement_list::control_common)
        else {
            return;
        };
        let Some(own) = self
            .data
            .inline_flow_plans
            .get(&para_index)
            .and_then(|plan| plan.own_floats.iter().find(|own| own.control == control_index))
            .cloned()
        else {
            return;
        };
        let column = self.inline_flow_column();
        let style = styles.para_styles.get(para.para_shape_id as usize);
        let left = style.map_or(0.0, |s| s.margin_left);
        let right = style.map_or(0.0, |s| s.margin_right);
        let container = crate::renderer::page_layout::LayoutRect {
            x: column.x + left,
            width: (column.width - left - right).max(0.0),
            ..column
        };
        let band = crate::renderer::inline_flow::topbottom_line_band(
            &own.occupied,
            &column,
            &container,
            self.data.layout.dpi,
        );
        let candidate = crate::renderer::page_placement_list::PlacementCandidate::from_common(
            para_index,
            control_index,
            common,
            own.occupied.horizontal.clone(),
            own.occupied.vertical.clone(),
        );
        // [hwpx-cowork] 2026-11-26 R8fix: 계획이 놓은 자리차지 표의 띠가 계획 흐름 끝(글 줄 끝) 아래로 이어지면(세로 오프셋 > 0 —
        // 글 줄은 띠 위에서 끝남) 뒤 문단은 그 띠에 걸린 첫 줄부터 띠 아래로 간다(쪽 배치 목록의 앞 개체 띠). 계획 길의
        // 글 문단은 목록 줄 배제로 피하지만, 계획 밖 표 문단 길(빈 앵커 + 표 — `prepare_table_paragraph_column`·`#6764` 블록 표
        // 짚기)과 저장 줄 글 문단은 흐름 배제 띠(`visible_float_exclusions`)로만 피한다 — 같은 띠를 거기에도 둔다(R6B 전 표 경로가
        // 같은 표에 남기던 띠). 한/글 2022 값 r8fix ob-text-empty: 글 + 표 A(오프셋 1300, 3280..11280) 뒤 빈 앵커 줄 11280·표 B
        // 12580, ob-big-text-empty: 오프셋 6000 이면 빈 앵커 줄 3960 제자리·표 B 는 A 아래 15980, ob-pageend: 쪽 끝을 넘는 B 는 다음 쪽.
        let flow_end = self.data.inline_flow_plans.get(&para_index).map(|plan| plan.end);
        let dpi = self.data.layout.dpi;
        if let (Some(line), Some(flow_end)) = (band.as_ref(), flow_end) {
            let top = crate::renderer::hwpunit_to_px(line.vertical.start, dpi) - column.y;
            let bottom = crate::renderer::hwpunit_to_px(line.vertical.end, dpi) - column.y;
            if bottom > flow_end + 0.5 && bottom > top {
                // [hwpx-cowork] 2026-11-27 개체 조각 2a 고침(묶음 object-d 멀어짐 둘·object-f 되돌아감, G2 조건 ②③) — 기록과 줄 상자 겹침:
                // 앞 개체 띠와 겹친 뒤 줄은 앵커 글 유무와 무관하게 띠 아래끝으로 간다. 계획이 놓은 표의 띠는 옛 순차 길이 남기던 계산 호스트 띠
                // (`computed_first_line` — `ComputedEmptyHost`)로도 둔다 — 그 띠만 읽는 소비자: 뒤 글 문단 첫 줄 `resolve_computed_float_first_line`
                // (그리기 기록 `float_pushed_line_spacings`)·뒤 빈 앵커 표 문단 `push_empty_anchor_line_below_computed_bands`. 한/글 2022 값(사용자
                // 문서 mwoip342183149): 빈·공백 앵커 3:1264 24662, 글 앵커 3:751 66068·3:888 17675·3:928 36893(글 앵커에서 사본을 뺀 object-f 는 그리기가 띠 안
                // 49763·8288·27713). 빈·공백 앵커는 계산 띠 하나만(흐름 배제 띠를 같이 두면 저장 줄 글 문단이 앞 간격을 흡수하지 않고 먼저 밀림 —
                // 은 줄 위 = 띠 아래, object_spacing nb1000). 글 앵커는 종전(R8fix) 흐름 배제 띠도 같이 둔다(r8fix ob-* 의 표 문단 소비자) — 그 꼴에서 뒤
                // 문단 앞 간격 > 0 은 사용자 문서 65개에 0건(미실측). 경계 — 제거 조건 = 줄 조각 2-b( 한 함수), M2 `object.pf.computed_band_copy`.
                let visible_text = para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}' && !c.is_whitespace());
                self.trace_fallback(para_index, "object.pf.computed_band_copy");
                if visible_text {
                    self.data.visible_float_exclusions.push(crate::renderer::typeset::VisibleFloatExclusion {
                        para_index,
                        picture_before_after_clear: None,
                        computed_first_line: false,
                        top,
                        bottom,
                    });
                }
                self.data.visible_float_exclusions.push(crate::renderer::typeset::VisibleFloatExclusion {
                    para_index,
                    picture_before_after_clear: None,
                    computed_first_line: true,
                    top,
                    bottom,
                });
            }
        }
        if let Err(never) = self.data.placement_list.upsert_with_storage(
            crate::renderer::page_placement_list::PlacedObject::from_candidate(&candidate, common.z_order, band),
            &crate::storage::Unbounded,
        ) {
            match never {}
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
        let paper = crate::renderer::page_layout::LayoutRect {
            x: 0.0,
            y: 0.0,
            width: self.data.layout.page_width,
            height: self.data.layout.page_height,
        };
        let frame = crate::renderer::float_placement::ObjectPlacementFrame {
            container: &column,
            column: &column,
            body: &self.data.layout.body_area,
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

    /// [hwpx-cowork] 2026-12-21 ups093 fl_reltb: 쪽 기준 띠 표를 글 침범·붙들기 판정 = 0 으로 그대로 놓은 쪽을 남긴다(`band_table_place_pages`).
    pub(in crate::renderer::typeset) fn note_band_table_place_page(&mut self, para_index: usize, page: usize) {
        self.data.band_table_place_pages.retain(|&(pi, _)| pi != para_index);
        self.data.band_table_place_pages.push((para_index, page));
    }

    /// [hwpx-cowork] 2026-12-21 ups093 fl_reltb: 그대로 놓은 쪽을 꺼낸다(한 번만 — 표 항목을 낼 때).
    pub(in crate::renderer::typeset) fn take_band_table_place_page(&mut self, para_index: usize) -> Option<usize> {
        let page = self.data.band_table_place_pages.iter().find(|&&(pi, _)| pi == para_index).map(|&(_, page)| page);
        self.data.band_table_place_pages.retain(|&(pi, _)| pi != para_index);
        page
    }

    ///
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
        self.late_page_band_next_page_placement_with_height(para_index, para, control_index, anchor_flow_y, None)
    }

    /// [hwpx-cowork] 2026-12-21 ups093 fl_reltb: 쪽 기준 띠 표도 같은 넘김 신호(개체만 다음 쪽) 갈래 — 띠 상자에 잰 표 높이가 든다.
    /// 한/글 2022 실측 fl_reltb a-bottom-h20000-n25·n28(앵커 49500·55440 ≥ H − ⌊H/4⌋ = 49322)·c-top-v30000-n26(띠 30000..50000,
    ///
    pub(in crate::renderer::typeset) fn late_page_band_next_page_placement_with_height(
        &self,
        para_index: usize,
        para: &Paragraph,
        control_index: usize,
        anchor_flow_y: f64,
        table_height: Option<f64>,
    ) -> Option<(crate::renderer::float_placement::ParagraphFloatPlacement, Option<PageBandRecord>)> {
        let judged = self.page_band_verdict(para_index, para, control_index, anchor_flow_y, None, table_height)?;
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

    /// [hwpx-cowork] 저장 줄 없는 문단의 쪽 기준 자리차지 표 띠(`float_placement::page_band_table`).
    /// 한/글 2022 는 쪽 기준 그림과 같은 띠로 다룬다(floats 실측: 쪽 가운데 표 띠 30881..34881HU, 걸린 줄 → 34881).
    /// 상자는 측정 높이 + 바깥 위·아래 여백을 본문 안에서 정렬한 차지 상자(`page_band_table_box_px`).
    pub(in crate::renderer::typeset) fn register_page_band_table(
        &mut self,
        para_index: usize,
        para: &Paragraph,
        table: &crate::model::table::Table,
        total_height: f64,
    ) {
        // [hwpx-cowork] 2026-11-26 R4P3: 앵커 첫 줄 전에 판정·놓은 띠(그대로 놓기 판정)와 다시 조판이 남긴 기록은 이미 이 단의 띠다.
        let page = self.data.pages.len();
        if self
            .data
            .page_band_preplaced
            .iter()
            .any(|r| r.page == page && r.para_index == para_index && r.control_index == 0 && r.nested == 0)
            || self.reflow_kept_page(para_index, 0) == Some(page)
        {
            return;
        }
        let body = self.data.layout.body_area.clone();
        let Some((top, bottom)) = crate::renderer::float_placement::page_band_table_box_px(
            table,
            total_height,
            body.height,
            self.data.layout.dpi,
        ) else {
            return;
        };
        let column = self.inline_flow_column();
        self.register_page_band_zone(para_index, para, body.y + top - column.y, body.y + bottom - column.y);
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
        if !anchor_in_endnote && crate::renderer::para_has_no_stored_line_segs(para) {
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

    /// [#7548] 쪽·종이 기준 어울림 표를 뒤 재조판 문단의 배제 영역으로 등록한다. 뒤 문단의 측정(`typeset_inline_flow`)과
    /// 배치(layout 의 `inline_flow_plans` 소비)가 이 한 상자로 만든 같은 줄 구성을 쓴다.
    /// `anchor_start_px` = host 문단 위끝(단 상대 px) — 같은 쪽 다시 조판(재조판 신호) 판정의 Y.
    pub(in crate::renderer::typeset) fn register_page_anchored_square_table(
        &mut self,
        para_index: usize,
        control_index: usize,
        para: &Paragraph,
        table: &crate::model::table::Table,
        anchor_start_px: f64,
    ) {
        match self.register_page_anchored_square_table_with_storage(
            para_index,
            control_index,
            para,
            table,
            anchor_start_px,
            &crate::storage::Unbounded,
        ) {
            Ok(()) => {}
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn register_page_anchored_square_table_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        para_index: usize,
        control_index: usize,
        _para: &Paragraph,
        table: &crate::model::table::Table,
        anchor_start_px: f64,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [hwpx-cowork] 2026-12-08 rel-square r5: '저장 줄 없는 host 만' 조건을 걷었다 — 쪽 배치 목록(기록과 줄 상자 겹침이 읽는 목록)은 저장 줄을 읽지
        // 않는다. 한/글 2022 실측 fl_rel 원본·재저장본의 줄·개체가 바이트까지 같다(앞선 일 실측 과 같은 결과).
        if let Some(record) = self.page_square_reflow_record(para_index, control_index, table, anchor_start_px) {
            self.request_reflow(record);
        }
        if let Some(exclusion) = self.page_anchored_square_table_exclusion(table) {
            self.data
                .unwitnessed_side_wraps
                .insert((para_index, control_index));
            // [hwpx-cowork] R4A: 쪽 배치 목록에 끼운다(쪽·종이 기준이라 겹침 피하기 대상 아님).
            self.data.placement_list.place_with_storage(
                para_index,
                control_index,
                &table.common,
                exclusion,
                false,
                false,
                storage,
            )?;
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-12-08 rel-square r5: 글 침범·붙들기 판정 — 쪽·종이 기준 어울림 표의 차지 상자가 앵커 문단 위끝보다 위에서 시작하고(이 쪽에 이미
    /// 놓인 앞 줄과 겹칠 수 있음) 이 쪽에 앞 내용이 있으면, E(상자 끝) < H − 1000 이거나 Y(앵커 위끝) < H − trunc(H/4) 일 때 재조판 신호 —
    /// 그 쪽을 처음부터 다시 조판하며 표 상자를 남긴다(쪽 준비(1) → 되감기 자리 정리는 쪽·종이 기준 보통 층을 남김). H = 본문 높이(HU), 엄격 비교.
    /// 그 밖(E·Y 모두 문턱 이상 — 넘김 신호)은 통째 표에서 재지 않아 맡지 않는다. 다시 조판할 사본이 없거나 이미 남긴 표면 None.
    /// 한/글 2022 실측 fl_rel a-page-anchor-late(앵커 15840, 표 쪽 위 283: 앞 채움 줄 0·1980·3960 x15566 w26954)·
    /// d-2col-page-fit-right(앞 문단 '시작' 줄이 표 옆 w10094 로 두 줄 → 뒤 줄 1980 아래로).
    fn page_square_reflow_record(
        &self,
        para_index: usize,
        control_index: usize,
        table: &crate::model::table::Table,
        anchor_start_px: f64,
    ) -> Option<PageBandRecord> {
        use crate::model::shape::{TextWrap, VertRelTo};
        let common = &table.common;
        if common.treat_as_char
            || table.layout_text_wrap() != TextWrap::Square
            || !matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
        {
            return None;
        }
        let page = self.data.pages.len();
        if self.reflow_kept_page(para_index, control_index) == Some(page) || !self.reflow_ready() {
            return None;
        }
        if !self.data.current_items.iter().any(|item| item.para_index() != para_index) {
            return None;
        }
        let exclusion = self.page_anchored_square_table_exclusion(table)?;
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
        })
    }

    /// [hwpx-cowork] 2026-12-08 rel-square r2·r4: 쪽·종이 기준 어울림 표의 차지 상자 아래끝이 틀(쪽 = 본문, 종이 = 용지) 아래끝을 넘는가.
    /// 넘으면 나누는 표는 그 자리에서 나뉜다(`object_place::place_line_rows`·`block/entry.rs`). 한/글 2022 실측 fl_rel
    /// b-page-v47000-cell(상자 아래 67566 > 65762 → 나뉨)·b-page-v40000-h20000(60566 → 통째)·a-page-vbottom(상자 아래 = 본문 아래 65762 →
    /// 통째 — 쪽 끝 여유 101 을 빼면 안 됨).
    /// 높이는 잰 표 높이(`measured_height_px`)를 쓴다 — 한/글이 다시 저장한 `sz height` 는 첫 조각 높이라(실측 선언 높이로는 재저장본이
    /// '들어감'으로 읽힌다(fl_rel 재저장 c-page-right-split-f0 63150).
    pub(in crate::renderer::typeset) fn page_square_table_overflows_frame(
        &self,
        table: &crate::model::table::Table,
        measured_height_px: Option<f64>,
    ) -> bool {
        let dpi = self.data.layout.dpi;
        let Some(mut exclusion) = self.page_anchored_square_table_exclusion(table) else {
            return false;
        };
        if let Some(height) = measured_height_px.filter(|h| h.is_finite() && *h > 0.0) {
            let declared = crate::renderer::float_placement::signed_hwpunit(table.common.height);
            exclusion.vertical.end += crate::renderer::px_to_hwpunit(height, dpi) - declared;
        }
        let frame_bottom = match table.common.vert_rel_to {
            crate::model::shape::VertRelTo::Paper => self.data.layout.page_height,
            _ => self.data.layout.body_area.y + self.data.layout.body_area.height,
        };
        exclusion.vertical.end > crate::renderer::px_to_hwpunit(frame_bottom, dpi)
    }

    /// 쪽·종이 기준 어울림 표의 상자. 위치가 host 흐름과 무관하므로 단 원점만 쓴다.
    fn page_anchored_square_table_exclusion(
        &self,
        table: &crate::model::table::Table,
    ) -> Option<crate::renderer::layout_frame::FrameExclusion> {
        let column = self.inline_flow_column();
        let paper = crate::renderer::page_layout::LayoutRect {
            x: 0.0,
            y: 0.0,
            width: self.data.layout.page_width,
            height: self.data.layout.page_height,
        };
        let frame = crate::renderer::float_placement::ObjectPlacementFrame {
            container: &column,
            column: &column,
            body: &self.data.layout.body_area,
            paper: &paper,
            paragraph_y: column.y,
            alignment: crate::model::style::Alignment::Left,
            dpi: self.data.layout.dpi,
            // 쪽·종이 기준 어울림 표만 본다(vertical_offset 의 문단 기준 갈래 밖).
            extend_vert_limit: false,
        };
        frame.page_anchored_square_table_exclusion(table)
    }

    /// [hwpx-cowork] 2026-11-30 K9e (B)②: 이 단의 쪽 배치 목록을 바꿔 넣고 앞 목록을 돌려준다 — 틀 길 host 들머리
    /// (`object_place::place_frame_host_objects`)가 개체를 끼운 사본으로 글줄 계획을 지어 보고, 안 서면 앞 목록을 되돌린다.
    pub(in crate::renderer::typeset) fn replace_placement_list(
        &mut self,
        list: crate::renderer::page_placement_list::PagePlacementList,
    ) -> crate::renderer::page_placement_list::PagePlacementList {
        std::mem::replace(&mut self.data.placement_list, list)
    }

    /// [hwpx-cowork] 2026-11-30 K9e (B)②: 기록의 줄 조각 배제(자리차지 = 단 전폭 띠)를 바꾼다.
    pub(in crate::renderer::typeset) fn set_placement_line(
        &mut self,
        para_index: usize,
        control_index: usize,
        line: Option<crate::renderer::layout_frame::FrameExclusion>,
    ) {
        self.data.placement_list.set_line(para_index, control_index, line);
    }

    /// [hwpx-cowork] 2026-11-30 K9e (B): 문단 기준 자리차지(TOP_AND_BOTTOM) 표 조각의 배치 기록(나뉜 조각)을 이 단의 쪽
    /// 배치 목록에 끼운다 — 같은 쪽의 host 글줄(`TypesetEngine::place_object_host_text_with_storage`)·뒤 형제 개체의 겹침 피하기가
    /// 이 조각을 본다. 조각 자리는 부르는 쪽(표 조각 조각 내기)이 정한 단 상대 px(`left`·`top`·`width`·`height` — 바깥 여백·캡션 포함 차지 상자).
    /// 줄 조각 배제는 단 전폭 띠(기록과 줄 상자 겹침의 자리차지 — `inline_flow::topbottom_line_band`).
    #[allow(dead_code)] // K13b(표 조각 emit)가 부르기 전까지
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn register_topbottom_table_fragment(
        &mut self,
        para_index: usize,
        control_index: usize,
        table: &crate::model::table::Table,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
    ) {
        let column = self.inline_flow_column();
        let dpi = self.data.layout.dpi;
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, dpi);
        let occupied = crate::renderer::layout_frame::FrameExclusion {
            horizontal: hu(column.x + left)..hu(column.x + left + width),
            vertical: hu(column.y + top)..hu(column.y + top + height),
            policy: crate::renderer::layout_frame::FrameExclusionPolicy::BothSides,
        };
        let line = crate::renderer::inline_flow::topbottom_line_band(&occupied, &column, &column, dpi);
        match self.data.placement_list.place_settled_with_storage(
            para_index,
            control_index,
            &table.common,
            occupied,
            line,
            &crate::storage::Unbounded,
        ) {
            Ok(()) => {}
            Err(never) => match never {},
        }
    }

    /// [hwpx-cowork] 2026-11-27 G2: 나뉜 어울림(SQUARE) 표 조각의 배제 상자를 현재 단의
    /// 쪽 배치 목록(`placement_list`)에 올려 같은 단/쪽의 앵커 줄과 뒤 문단이 옆으로 흐르게 한다.
    pub(in crate::renderer::typeset) fn register_square_table_fragment_exclusion(
        &mut self,
        para_index: usize,
        control_index: usize,
        para: &Paragraph,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        fragment_body_top: f64,
        fragment_body_height: f64,
    ) {
        if let Some(exclusion) = self.square_table_fragment_exclusion(
            para,
            table,
            styles,
            fragment_body_top,
            fragment_body_height,
        ) {
            self.data
                .unwitnessed_side_wraps
                .insert((para_index, control_index));
            match self.data.placement_list.place_with_storage(
                para_index,
                control_index,
                &table.common,
                exclusion,
                false,
                false,
                &crate::storage::Unbounded,
            ) {
                Ok(_) => {}
                Err(never) => match never {},
            }
        }
    }

    /// [hwpx-cowork] 2026-11-28 구조 정리 K11a: 쪽 배치 목록 기록 중 차지 상자 기록이 빈 것을 생산자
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
