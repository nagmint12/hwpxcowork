//! 구역 문단 처리의 place_paragraph_controls 단계. 조건·예약·발행 순서를 유지한다.
use crate::renderer::typeset::{
    body_pile_stays_on_anchor_page, estimate_footnote_note_height, flow_noninline_picture,
    has_majority_fullpage_images, hwpunit_to_px, notes, Control, DeferredSquarePictureControl,
    FootnoteRef, FootnoteSource, PageItem, Paragraph, ResolvedStyleSet, TypesetEngine,
    TypesetState,
};
impl TypesetEngine {
    /// [hwpx-cowork] 2026-11-28 구조 정리 K5l( K5 `place_objects` — 차수별 개체 놓기): 문단 개체
    /// 놓기 들머리. 1단계는 지금 길(`place_paragraph_controls_with_storage` — 문서 차례 한 바퀴)을 그대로 부르는 감싸기만이고, 차수
    /// k·o 순서는 3단계. 부르는 자리 바꾸기는 K5p(단).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn place_objects<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        section_index: usize,
        has_table: bool,
        picture_host_origin: (usize, u16, f64),
        native_hwp5_footnote_break: Option<notes::footnotes::boundary::NativeHwp5FootnoteBreak>,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.place_paragraph_controls_with_storage(
            st,
            para_idx,
            para,
            paragraphs,
            styles,
            section_index,
            has_table,
            picture_host_origin,
            native_hwp5_footnote_break,
            storage,
        )?;
        // [hwpx-cowork] 2026-11-28 구조 정리 K11a: 놓은 개체의 차지 상자 기록을 생산자 하나로 채운다(ⓟ — 아무도 읽지
        // 않음, 결과 그대로). 대기열에서 이 쪽에 놓인 앞 문단 개체도 이 쪽 목록에 있으면 함께.
        st.fill_object_boxes(paragraphs, styles.flow_options.extend_vert_limit);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn place_paragraph_controls(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        section_index: usize,
        has_table: bool,
        picture_host_origin: (usize, u16, f64),
        native_hwp5_footnote_break: Option<notes::footnotes::boundary::NativeHwp5FootnoteBreak>,
    ) {
        match self.place_paragraph_controls_with_storage(
            st,
            para_idx,
            para,
            paragraphs,
            styles,
            section_index,
            has_table,
            picture_host_origin,
            native_hwp5_footnote_break,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(super) fn place_paragraph_controls_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        section_index: usize,
        has_table: bool,
        picture_host_origin: (usize, u16, f64),
        native_hwp5_footnote_break: Option<notes::footnotes::boundary::NativeHwp5FootnoteBreak>,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [#1995] 한 문단에 근접-전면(near-full-page) non-TAC 그림이 여러 장이면
        // (임베드 매뉴얼을 페이지 이미지로 삽입한 경우 등) 각 이미지는 공존 불가하므로
        // 각각 한 페이지에 단독 배치해야 한다. 미수정 시 96장이 한 앵커에 스택되어
        // 문서가 과소 페이지가 된다(오라클 268 vs rhwp 174). 한 문단에 본문높이의
        // 60% 이상인 non-TAC 그림이 2장 이상일 때만 발동(정상 단일 그림 문단 불변).
        // 글뒤로/글앞으로 그림은 후보·분모 모두에서 제외한다(#6511, `flow_noninline_picture`).
        let fullpage_img_body_h = st.base_available_height();
        let fullpage_img_ctrls: Vec<usize> = if fullpage_img_body_h > 0.0 && !has_table {
            storage.collect(para.controls.iter().enumerate().filter_map(|(ci, c)| {
                let pic = flow_noninline_picture(c)?;
                let h = hwpunit_to_px(pic.common.height as i32, self.dpi);
                (h >= fullpage_img_body_h * 0.6).then_some(ci)
            }))?
        } else {
            Vec::new()
        };
        // [#4654] 낱장 배치는 **전면 크기가 과반**인 문단에만 — 디자인
        // 보드형 pile(체육대회 4510000-202300010: 한 문단 그림 210장 중
        // 전면 ~15장, 한글은 쪽당 60여 장 통 적재에 전면 그림도 포함)에서
        // 소수 전면 그림이 낱장으로 탈출해 +12쪽이 됐다. #1995 원 취지
        // (임베드 매뉴얼: 전량 전면 96장, 오라클 268 vs 174 과소)는 과반
        // 조건으로 그대로 보존된다.
        let noninline_pic_count = para
            .controls
            .iter()
            .filter(|c| flow_noninline_picture(c).is_some())
            .count();
        // [#4770] #2004 본문 정규화와 같은 엄격한 저장 스택 계약을 쓴다. 즉 빈
        // 문단의 비-TAC Square·겹침불허 그림/그림-도형이 같은 세로 band에 있고,
        // 저장 첫 줄이 그림 폭 이상 오른쪽에서 시작하며, 그림 하단이 본문 하단 절대
        // 좌표 안에 있을 때만 #1995 낱장 배치를 억제한다. 일반 TopAndBottom·서로
        // 다른 anchor·본문 텍스트 문단은 기존 분산을 유지한다.
        let fullpage_img_min_height_hu =
            (crate::renderer::px_to_hwpunit(st.layout.body_area.height, self.dpi) / 2).max(1);
        let fullpage_img_body_bottom_hu = crate::renderer::px_to_hwpunit(
            st.layout.body_area.y + st.layout.body_area.height,
            self.dpi,
        );
        let stored_line_beside_pile = body_pile_stays_on_anchor_page(
            para,
            fullpage_img_min_height_hu,
            fullpage_img_body_bottom_hu,
        );
        // [hwpx-cowork] #8842: Hancom HWP 2022 gives each overlapping,
        // text-following picture its own page when two cannot fit.
        let cascades_picture_pile = !has_table
            && st.col_count == 1
            && fullpage_img_body_h > 0.0
            && crate::document_core::queries::rendering::floating_image_stack_extents(
                para, fullpage_img_min_height_hu.saturating_add(1),
            ).is_some()
            && para.controls.iter().all(|control| matches!(control,
                Control::Picture(pic)
                    if pic.common.flow_with_text
                        && pic.common.vert_rel_to == crate::model::shape::VertRelTo::Para
                        && pic.common.layout_vert_align() == crate::model::shape::VertAlign::Top
                        && pic.caption.is_none()
                        && hwpunit_to_px(pic.common.height as i32, self.dpi) <= fullpage_img_body_h
            ));
        let is_multi_fullpage_img_para = !cascades_picture_pile && !stored_line_beside_pile
            && has_majority_fullpage_images(fullpage_img_ctrls.len(), noninline_pic_count);

        // [#2097] 이 문단의 TopAndBottom 자리차지 float pushdown 가로 컬럼
        // (h_left, h_right, 스택_높이) px — 가로 겹침으로 스택/나란히 판별.
        let mut topbottom_cols: Vec<(f64, f64, f64)> = Vec::new();
        // [#2814] 이 문단의 pushdown 대상(비-TAC TopAndBottom vert=Para) 그림/도형 수.
        // 3장 이상이 세로로 스택되면 쪽 용량 기반 분배 대상(아래 overflow 이월).
        let pushdown_topbottom_ctrl_count = para
            .controls
            .iter()
            .filter(|c| match c {
                Control::Picture(pic) => {
                    !pic.common.treat_as_char
                        && matches!(
                            pic.common.text_wrap,
                            crate::model::shape::TextWrap::TopAndBottom
                        )
                        && matches!(pic.common.vert_rel_to, crate::model::shape::VertRelTo::Para)
                }
                Control::Shape(s) => {
                    !s.common().treat_as_char
                        && matches!(
                            s.common().text_wrap,
                            crate::model::shape::TextWrap::TopAndBottom
                        )
                        && matches!(s.common().vert_rel_to, crate::model::shape::VertRelTo::Para)
                }
                _ => false,
            })
            .count();

        // 인라인 컨트롤 처리: 도형/그림/수식/각주 (Paginator engine.rs:509-525 동일)
        // [#7860] 표 셀(중첩 표 포함) 안 미주도 소유 경로와 함께 문서 순서로 모은다.
        let endnote_refs = crate::renderer::pagination::paragraph_endnote_refs_with_storage(
            section_index,
            para_idx,
            para,
            storage,
        )?;
        for (ctrl_idx, ctrl) in para.controls.iter().enumerate() {
            // [hwpx-cowork] 2026-11-26 R6A: 문단이 쪽을 넘겼어도 개체를 놓는 지금 쪽의 홀짝으로 INSIDE·OUTSIDE 를 푼다(`page_index_scope`).
            let _page_index_scope = st.page_index_scope();
            // 확정 inline plan이 이미 등록한 도형은 같은 개체/흐름을
            // 기존 control 경로에서 다시 등록하지 않는다.
            if st.inline_flow_plans.get(&para_idx).is_some_and(|plan| {
                plan.floating_shapes
                    .iter()
                    .any(|item| item.control == ctrl_idx)
            }) {
                continue;
            }
            // [Task #836] 미주 수집 — 문서 끝에 모아서 렌더
            for (en_ref, _) in endnote_refs
                .iter()
                .filter(|(en_ref, _)| en_ref.control_index == ctrl_idx)
            {
                st.collect_endnote(en_ref.clone());
            }
            // [#1995] 다수 전면 이미지: 각 전면 그림을 새 페이지에 단독 배치.
            if cascades_picture_pile {
                if let Control::Picture(picture) = ctrl {
                    if ctrl_idx == 0 {
                        let anchor = picture_host_origin.2;
                        let top = anchor + hwpunit_to_px(
                            crate::renderer::float_placement::signed_hwpunit(picture.common.vertical_offset).max(0),
                            self.dpi,
                        );
                        st.record_paragraph_float_placement_with_storage(
                            (para_idx, ctrl_idx),
                            crate::renderer::float_placement::ParagraphFloatPlacement {
                                flow: crate::renderer::float_placement::ParagraphFloatFlow::Exclusion,
                                anchor_y: anchor,
                                stored_host_origin: Some(anchor),
                                stored_successor_line_origin: None,
                                table_left: None,
                                table_top: top,
                                occupied_bottom: top + hwpunit_to_px(picture.common.height as i32, self.dpi),
                            },
                            storage,
                        )?;
                        st.append_item_with_storage(PageItem::Shape {
                            para_index: para_idx, control_index: ctrl_idx,
                        }, storage)?;
                    } else {
                        st.queue_pile_picture(para_idx, ctrl_idx, storage)?;
                    }
                }
                continue;
            }
            if is_multi_fullpage_img_para && fullpage_img_ctrls.contains(&ctrl_idx) {
                st.force_new_page_with_storage(storage)?;
                st.append_item_with_storage(
                    PageItem::Shape {
                        para_index: para_idx,
                        control_index: ctrl_idx,
                    },
                    storage,
                )?;
                // 페이지를 채워 후속 그림/문단이 다음 페이지로 밀리도록.
                st.align_flow_to(fullpage_img_body_h);
                continue;
            }
            match ctrl {
                // [#6266] 비-TAC 양식 개체는 자기 배치(기준·정렬·오프셋)를 갖는
                // 개체다. 종전에는 IR 에 배치가 없어 무조건 인라인으로 흘렀고,
                // 쪽 하단 가운데 서식 번호가 제목 줄 안에 그려졌다.
                Control::Form(form) if !form.common.treat_as_char => {
                    st.append_item_with_storage(
                        PageItem::Shape {
                            para_index: para_idx,
                            control_index: ctrl_idx,
                        },
                        storage,
                    )?;
                }
                Control::Shape(_) | Control::Picture(_) | Control::Equation(_) => {
                    // [#6146] 저장 리셋 경계에서 떠나는 쪽의 흐름 말미에 이미 흘려
                    // 놓은 자리차지 밴드는 다시 배치하지 않는다.
                    if st.page_tail_spilled_floats.contains(&(para_idx, ctrl_idx)) {
                        continue;
                    }
                    if !has_table {
                        // 다음 본문이 그림 전체 높이에서 시작하는 저장 이월은 호스트와
                        // 개체의 쪽 소유를 분리한다. 현재 쪽 하단을 clamp해 그림을 끼우지 않는다.
                        if st.col_count == 1
                            && (self.profile.get().hwp5_stored_pagination_layout()
                                || self.profile.get().hwpx_stored_layout())
                            && !self.profile.get().session_edited()
                            && (st.pages.len(), st.current_column)
                                == (picture_host_origin.0, picture_host_origin.1)
                        {
                            if let Some(placements) = crate::renderer::float_placement::stored_picture_group_next_page_placements(
                                para, &paragraphs[para_idx + 1..], st.vpos_page_base.unwrap_or(0),
                                picture_host_origin.2, st.available_height(), self.dpi,
                            ) {
                                let placement = placements[ctrl_idx];
                                st.defer_stored_frame(crate::renderer::typeset::DeferredStoredFrameControl {
                                    following_body_para_index: None,
                                    kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
                                    para_index: para_idx,
                                    control_index: ctrl_idx,
                                    placement,
                                });
                                continue;
                            }
                            if let Some(placement) =
                                crate::renderer::float_placement::stored_picture_next_page_placement(
                                    para,
                                    &paragraphs[para_idx + 1..],
                                    st.vpos_page_base.unwrap_or(0),
                                    picture_host_origin.2,
                                    st.available_height(),
                                    self.dpi,
                                )
                                .or_else(|| crate::renderer::float_placement::stored_background_picture_next_page_placement(
                                    para, &paragraphs[para_idx + 1..],
                                    st.vpos_page_base.unwrap_or(0), picture_host_origin.2,
                                    st.available_height(), self.dpi))
                            {
                                st.defer_stored_frame(
                                    crate::renderer::typeset::DeferredStoredFrameControl {
                                        following_body_para_index: None,
                                        kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
                                        para_index: para_idx,
                                        control_index: ctrl_idx,
                                        placement,
                                    },
                                );
                                continue;
                            }
                        }
                        // [hwpx-cowork] 합성 줄 문단의 자리차지 그림이 쪽 끝에 걸리면 그림만 다음 쪽 맨 위로(위 저장 이월의 합성 짝).
                        // 저장 줄 문단은 저장 앵커 줄 자리도 넘침을 증언할 때만, 다단은 다음 단 맨 위로(한/글 2022 실측).
                        if (st.pages.len(), st.current_column)
                            == (picture_host_origin.0, picture_host_origin.1)
                            && !(matches!(ctrl, Control::Picture(p)
                                if matches!(p.common.text_wrap, crate::model::shape::TextWrap::Square))
                                && crate::renderer::float_placement::stored_successor_wraps_beside_after_reset(
                                    para,
                                    &paragraphs[para_idx + 1..],
                                ))
                        {
                            let stored_host_y = crate::renderer::float_placement::stored_float_anchor_vpos(
                                para,
                                para_idx.checked_sub(1).and_then(|i| paragraphs.get(i)),
                            )
                            .and_then(|vpos| {
                                let body_hu = crate::renderer::px_to_hwpunit(st.layout.body_area.height, self.dpi);
                                // [hwpx-cowork] 2026-12-22 ups093: 쪽 기준(`vpos_page_base`)은 단 기준 자리(`vpos_col_anchor`)에서의 저장 좌표다 — 앞 쪽에서 넘어온
                                // 그림 띠 아래에서 시작한 쪽은 기준 줄이 쪽 위가 아니라 띠 끝에 있다. 자리를 더하지 않으면 앵커가 쪽 맨 위 근처로 읽혀 쪽 끝을
                                // 넘는 개체를 넘기지 않았다(issue8842 구역 2 문단 690: 저장 64598, 기준 62678 = 835.7px).
                                let local = match st.vpos_page_base {
                                    Some(base) => vpos - base,
                                    None if (0..=body_hu).contains(&vpos) => vpos,
                                    None => return None,
                                };
                                let anchor = if st.vpos_page_base.is_some() { st.vpos_col_anchor } else { 0.0 };
                                Some(anchor + crate::renderer::hwpunit_to_px(local, self.dpi))
                            });
                            if let Some(placement) =
                                crate::renderer::float_placement::computed_picture_next_page_placement(
                                    para,
                                    picture_host_origin.2,
                                    st.available_height(),
                                    picture_host_origin.2 > 0.5,
                                    stored_host_y,
                                    self.dpi,
                                )
                            {
                                st.defer_computed_frame(
                                    crate::renderer::typeset::DeferredStoredFrameControl {
                                        kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
                                        para_index: para_idx,
                                        control_index: ctrl_idx,
                                        placement,
                                        // [hwpx-cowork] Computed overflow has no stored successor-page witness.
                                        following_body_para_index: None,
                                    },
                                );
                                continue;
                            }
                        }
                        // [#3738 Stage 22] page-tail Square picture는 anchor 본문을
                        // 현재 쪽에 남기되 그림만 다음 physical page의 narrow wrap
                        // band에 배치한다. p155 그림 64처럼 현재 PageItem에 넣으면
                        // caption이 기존 FootnoteArea와 겹친다.
                        if let Some((wrap_target_para_indices, wrap_anchor)) = self
                            .stored_square_picture_next_page_owner(
                                &st, para_idx, para, paragraphs, ctrl, styles,
                            )
                        {
                            st.defer_square_picture(DeferredSquarePictureControl {
                                para_index: para_idx,
                                control_index: ctrl_idx,
                                wrap_target_para_indices,
                                wrap_anchor,
                            });
                            continue;
                        }
                        // [Issue #476/#4092] treat_as_char 그림/도형은 박스가 속한 line 이 라우팅된
                        // 페이지/단에 등록. paragraph 가 페이지 분할되면 이 시점의
                        // st.current_items 는 마지막 페이지 상태이므로, 그대로 push 하면
                        // 박스가 잘못된 페이지에 떠 있게 된다.
                        // [#5941] `treat_as_char` 뿐 아니라 **비-TAC 그림/도형**도 앵커 줄이
                        // 라우팅된 쪽에 등록한다. 바로 위 `#476/#4092` 주석이 적은 실패 모드
                        // ("paragraph 가 페이지 분할되면 … 박스가 잘못된 페이지에 떠 있게 된다")
                        // 는 TAC 여부와 무관한데 적용 범위가 TAC 으로 좁아, 자리차지/어울림
                        // 개체가 **문단이 끝난 쪽**에 붙었다.
                        //
                        // 실측 `1490000-201600081_roadmap_research.hwp` `pi=23`(용지 기준
                        // 자리차지 묶음, 앵커 줄 0): 문단이 161~162쪽으로 나뉘어 개체가 162쪽에
                        // 붙고, 비워진 161쪽을 본문 34줄이 채워 하단을 555.8px 넘겼다.
                        // 한/글 정본(`Hancom PDF 1.3.0.534`)은 그 그림을 **161쪽**에 둔다.
                        //
                        // 넓혀도 안전하다 — 앵커 줄이 현재 쪽에 있으면
                        // `find_inline_control_target_page` 의 `in_current` 검사가 `None` 을
                        // 돌려주므로 제자리 개체는 하나도 움직이지 않는다. 같은 문서의
                        // `pi=25` 가 그 경우다(`would_route=None`).
                        // [#8660] 쪽 영역 안으로 제한한 문단 기준 개체가 본문 아래 끝을 넘으면
                        // 한컴은 개체만 다음 쪽 본문 맨 위에 그린다(기준 문단은 남는다). 같은 쪽
                        // 아래 끝으로 끌어올리는 그리기 단계 제한(#2032·#2075)보다 먼저 쪽을 정한다.
                        //
                        // 제한' 개체는 단별 대기열로 가 다음 단 처음에 첫 줄보다 먼저 놓인다(한/글 2022 기록
                        //
                        // 다음 쪽(`defer_computed_frame`).
                        if (st.pages.len(), st.current_column)
                            == (picture_host_origin.0, picture_host_origin.1)
                        {
                            if let Some(placement) = st
                                .restricted_object_host_top(para_idx, para, picture_host_origin.2, self.dpi)
                                .and_then(|host_top| {
                                    crate::renderer::float_placement::overflow_para_object_next_page_placement(
                                        ctrl,
                                        host_top,
                                        st.available_height(),
                                        st.restricted_object_limit_extension(styles),
                                        self.dpi,
                                    )
                                })
                            {
                                st.defer_computed_frame(
                                    crate::renderer::typeset::DeferredStoredFrameControl {
                                        following_body_para_index: None,
                                        kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
                                        para_index: para_idx,
                                        control_index: ctrl_idx,
                                        placement,
                                    },
                                );
                                continue;
                            }
                        }
                        //
                        // 개체만 다음 쪽으로(한/글 2022 floats `fl-page-pic-late-anchor`). 판정은 앵커 첫 줄 전과 같은 함수.
                        if (st.pages.len(), st.current_column)
                            == (picture_host_origin.0, picture_host_origin.1)
                        {
                            if let Some((placement, queued)) = st.late_page_band_next_page_placement(
                                para_idx,
                                para,
                                ctrl_idx,
                                picture_host_origin.2,
                            ) {
                                // 다음 쪽에서 단 맨 위가 아닌 띠는 그 쪽을 열 때 첫 줄보다 먼저 넣는다.
                                if let Some(record) = queued {
                                    st.queue_page_band(record);
                                }
                                st.defer_stored_frame(
                                    crate::renderer::typeset::DeferredStoredFrameControl {
                                        following_body_para_index: None,
                                        kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
                                        para_index: para_idx,
                                        control_index: ctrl_idx,
                                        placement,
                                    },
                                );
                                continue;
                            }
                        }
                        let routed =
                            if crate::renderer::pagination::is_routable_anchored_picture_or_shape(
                                ctrl,
                            ) {
                                crate::renderer::pagination::find_inline_control_target_page(
                                    &st.pages,
                                    &st.current_items,
                                    para_idx,
                                    ctrl_idx,
                                    para,
                                )
                            } else {
                                None
                            };
                        let item = PageItem::Shape {
                            para_index: para_idx,
                            control_index: ctrl_idx,
                        };
                        // [hwpx-cowork] 2026-11-26 R4P3: 다시 조판이 남긴 기록은 그 쪽에 있다 — 다시 돈 조판에서 앵커가 뒤
                        // 쪽으로 밀려도 개체는 처음 판정한 쪽에 둔다( 이 적힌 개체는 다시 놓지 않음 —).
                        let routed = match st.reflow_kept_page(para_idx, ctrl_idx) {
                            Some(kept) if kept < st.pages.len() && kept > 0 => Some((kept - 1, 0)),
                            _ => routed,
                        };
                        match routed {
                            Some((page_idx, col_idx)) => {
                                st.append_routed_item(page_idx, col_idx, item);
                            }
                            None => {
                                st.append_item_with_storage(item, storage)?;
                            }
                        }
                        // [Task #1052] 글상자 내 각주 수집 (engine.rs:1376-1398 동등)
                        // NO_LS 호스트의 측정 원점만 전달한다. 저장 vpos 소유자는
                        // 기존 저장 배치 경로에 남긴다.
                        // [hwpx-cowork] 2026-11-25 R4A: 저장 줄 없는 문단(합성 줄)도 같은 쪽·단에서 시작했으면 문단 원점을
                        // 넘겨 쪽 배치 목록에 끼운다(앞 문단 어울림 개체가 뒤 문단 줄·개체를 막는다,). 원점은
                        // 그 문단이 실제로 시작한 흐름(줄 짓기 계획의 시작 / 띠 아래로 옮긴 시작)이고 배치의 문단 위와 같다.
                        let same_frame = (st.pages.len(), st.current_column)
                            == (picture_host_origin.0, picture_host_origin.1);
                        let generated = crate::renderer::para_has_no_stored_line_segs(para);
                        let host_top = if !same_frame {
                            // [hwpx-cowork] 2026-12-19 ENG C4: 원점(`picture_host_origin`)은 줄 수용 전에 잡아, 첫 줄이 앞 단 끝에 들지 않아
                            // 통째 넘긴 문단이면 앞 단 것이다. 저장 줄 없는 문단이 이 단에서 통째 시작했으면(이 단의 시작 기록 + 문단 항목이
                            // 온전히 이 단에) 그 시작이 원점이다 — 한/글 2022 시험지 e5sq sq-flow·sq-flow-tac: 넘어간 쪽 맨 위 빈 host 의
                            // 본문 폭 어울림 그림 아래로 뒤 문단 20000(엔진은 띠를 등록하지 않아 1980), 쪽 나누기로 시작한 같은 꼴(sq-full)은
                            // 같은 쪽이라 원래 길에서 이미 맞았다. 계획 길(`register_side_wrap_picture` 의 plan.start)과 같은 뜻.
                            (generated
                                && st.current_items.iter().any(|item| {
                                    matches!(item, PageItem::FullParagraph { para_index } if *para_index == para_idx)
                                }))
                            .then(|| st.generated_para_start_in_column(para_idx))
                            .flatten()
                        } else if para.line_segs.is_empty() {
                            Some(picture_host_origin.2)
                        } else if generated {
                            Some(st.generated_paragraph_top(para_idx).unwrap_or(picture_host_origin.2))
                        } else if crate::renderer::float_placement::stored_no_room_square_picture_host(para, ctrl) {
                            // [hwpx-cowork] 2026-12-19 ENG C4(저장 줄): 빈 host 의 저장 줄이 폭 0(한/글이 그림 옆에 글 자리가 없다고 적음)이면
                            // 그 어울림 그림은 뒤 문단을 막는 띠다 — 한/글 2022 시험지 e5sq_saved(본문 폭·넘는 폭·600 남김·단 기준·
                            // LARGEST_ONLY·바깥 아래 여백): 뒤 문단 저장 줄 = 그림 아래끝(+여백), 엔진은 띠를 등록하지 않아 0(말뭉치 25-1 1단계 p36).
                            Some(picture_host_origin.2)
                        } else {
                            None
                        };
                        st.register_side_wrap_picture(para_idx, ctrl_idx, para, host_top, styles, generated);
                        st.register_page_anchored_topbottom_band(para_idx, ctrl_idx, para);
                        // 뒤 저장 어울림 줄이 소유 줄의 그림 프레임을 증명한 경우,
                        // 예약과 실제 출력이 같은 앵커 계획을 소비한다.
                        if !self.profile.get().session_edited()
                            && (self.profile.get().hwp5_stored_pagination_layout()
                                || self.profile.get().hwpx_stored_layout())
                            && (st.pages.len(), st.current_column)
                                == (picture_host_origin.0, picture_host_origin.1)
                            && st.current_items.iter().any(|item| {
                                matches!(item, PageItem::FullParagraph { para_index } if *para_index == para_idx)
                            })
                        {
                            if let Some(placement) = paragraphs.get(para_idx + 1).and_then(|next| {
                                crate::renderer::float_placement::stored_tail_square_picture_placement(
                                    para, next, ctrl_idx, picture_host_origin.2, self.dpi,
                                )
                            }) {
                                st.record_paragraph_float_placement_with_storage((para_idx, ctrl_idx), placement, storage)?;
                                st.register_side_wrap_picture(para_idx, ctrl_idx, para, Some(placement.anchor_y), styles, false);
                            }
                        }
                        // 저장된 그림 앞 공간과 뒤 호스트 줄을 하나의 프레임으로 예약한다.
                        // HWP3 변환본도 원본 줄의 앞·개체·뒤 경계가 모두 닫히면 같은 프레임이다.
                        // 현재 단에서만 확정하고 편집 흐름에는 적용하지 않는다.
                        if (self.profile.get().hwp5_stored_pagination_layout()
                            || self.profile.get().hwpx_stored_layout()
                            || self.profile.get().hwp3_layout())
                            && !self.profile.get().session_edited()
                            && (st.pages.len(), st.current_column)
                                == (picture_host_origin.0, picture_host_origin.1)
                            && st.current_items.iter().any(|item| {
                                matches!(item, PageItem::FullParagraph { para_index } if *para_index == para_idx)
                            })
                        {
                            if st.paragraph_float_placements.get(&(para_idx, ctrl_idx))
                                .is_some_and(|placement| matches!(placement.flow,
                                    crate::renderer::float_placement::ParagraphFloatFlow::StoredPictureGroup { .. }))
                            {
                                continue;
                            }
                            let grouped = para_idx.checked_sub(1).and_then(|previous| {
                                let previous = paragraphs.get(previous)?;
                                let next = paragraphs.get(para_idx + 1)?;
                                let host_style = styles.para_styles.get(para.para_shape_id as usize)?;
                                let next_style = styles.para_styles.get(next.para_shape_id as usize)?;
                                crate::renderer::float_placement::stored_picture_group_before_host_placement(
                                    previous, para, next, host_style.spacing_after,
                                    next_style.spacing_before, st.vpos_page_base.unwrap_or(0),
                                    picture_host_origin.2, self.dpi,
                                )
                            });
                            if let Some(placements) = grouped {
                                if let Some(selected) = placements.get(ctrl_idx).copied().filter(|p| {
                                    p.paragraph_end(st.current_height, 0.0) <= st.available_height()
                                        && p.paragraph_end(st.current_height, 0.0) >= st.current_height
                                }) {
                                    for (index, placement) in placements.into_iter().enumerate() {
                                        st.record_paragraph_float_placement_with_storage((para_idx, index), placement, storage)?;
                                    }
                                    st.align_flow_to(selected.paragraph_end(st.current_height, 0.0));
                                    continue;
                                }
                            }
                            let saved = para_idx.checked_sub(1).and_then(|previous| {
                                let previous = paragraphs.get(previous)?;
                                let next = paragraphs.get(para_idx + 1)?;
                                let host_style = styles.para_styles.get(para.para_shape_id as usize)?;
                                let next_style = styles.para_styles.get(next.para_shape_id as usize)?;
                                crate::renderer::float_placement::stored_picture_before_host_placement(
                                    previous, para, next, host_style.spacing_after,
                                    next_style.spacing_before, st.vpos_page_base.unwrap_or(0),
                                    picture_host_origin.2, self.dpi,
                                ).or_else(|| crate::renderer::float_placement::stored_picture_empty_host_placement(
                                    previous, para, next, next_style.spacing_before,
                                    st.vpos_page_base.unwrap_or(0), picture_host_origin.2, self.dpi,
                                )).or_else(|| {
                                    // [hwpx-cowork] 2026-12-22 ups093: 쪽 첫 줄의 앞 간격은 저장 줄에 들어 있고 흐름은 그 앞에서 시작한다 —
                                    // 저장 기준이 그 줄이면 앞 간격만큼 되돌린 것이 흐름의 원점이다(아래 `retained_before` 와 같은 셈).
                                    let base = st.vpos_page_base.unwrap_or(0);
                                    let first_before = st.current_items.iter().find_map(|item| match item {
                                        PageItem::FullParagraph { para_index } => paragraphs.get(*para_index),
                                        _ => None,
                                    })
                                    .and_then(|first| styles.para_styles.get(first.para_shape_id as usize))
                                    .map_or(0.0, |style| style.spacing_before);
                                    let retained = first_before.max(0.0).min(hwpunit_to_px(base.max(0), self.dpi));
                                    let retained_vpos = base - crate::renderer::px_to_hwpunit(retained, self.dpi);
                                    [retained_vpos, base].into_iter().find_map(|frame_vpos| {
                                        crate::renderer::float_placement::stored_spaced_picture_empty_host_placement(
                                            para, next, host_style.spacing_before, next_style.spacing_before,
                                            frame_vpos, picture_host_origin.2, self.dpi,
                                        )
                                    })
                                })
                            });
                            if let Some(placement) = saved.filter(|p| {
                                p.paragraph_end(st.current_height, 0.0) <= st.available_height()
                                    && p.paragraph_end(st.current_height, 0.0) >= st.current_height
                            }) {
                                st.record_paragraph_float_placement_with_storage((para_idx, ctrl_idx), placement, storage)?;
                                st.align_flow_to(placement.paragraph_end(st.current_height, 0.0));
                                continue;
                            }
                        }
                        if (self.profile.get().hwp5_stored_pagination_layout()
                                || self.profile.get().hwpx_stored_layout())
                                && !self.profile.get().session_edited()
                                && (st.pages.len(), st.current_column)
                                    == (picture_host_origin.0, picture_host_origin.1)
                                && st.current_items.iter().any(|item| {
                                    matches!(item, PageItem::FullParagraph { para_index } if *para_index == para_idx)
                                })
                            {
                                // 같은 호스트의 계획 묶음은 한 번에 발행했다. 형제 그림이
                                // 이미 전환한 흐름 원점을 이전 page 원점으로 다시 바꾸지 않는다.
                                if st.paragraph_float_placements.get(&(para_idx, ctrl_idx))
                                    .is_some_and(|placement| matches!(placement.flow,
                                        crate::renderer::float_placement::ParagraphFloatFlow::StoredPictureGroup { .. }))
                                {
                                    continue;
                                }
                                let saved = crate::storage::with_optional(|failure| paragraphs.get(para_idx + 1).and_then(|next| {
                                    // 앞 그림의 측정 흐름이 저장 원점과 다르면 중간부터
                                    // 절대 저장 좌표를 재개해 선행 본문을 덮지 않는다.
                                    let unresolved_picture_flow = st.current_items.iter().any(|item| {
                                        let PageItem::Shape { para_index: owner, control_index } = item else { return false; };
                                        if *owner == para_idx { return false; }
                                        let Some(Control::Picture(picture)) = paragraphs.get(*owner).and_then(|p| p.controls.get(*control_index)) else { return false; };
                                        !picture.common.treat_as_char
                                            && picture.common.text_wrap == crate::model::shape::TextWrap::TopAndBottom
                                            && !st.paragraph_float_placements.get(&(*owner, *control_index)).is_some_and(|placement| matches!(placement.flow, crate::renderer::float_placement::ParagraphFloatFlow::StoredPicture { .. } | crate::renderer::float_placement::ParagraphFloatFlow::StoredPictureGroup { .. }))
                                    });
                                    if unresolved_picture_flow { return None; }
                                    let host_style = styles.para_styles.get(para.para_shape_id as usize)?;
                                    let next_style = styles.para_styles.get(next.para_shape_id as usize)?;
                                    // 단 상단 첫 저장 줄의 앞 간격은 inset이며
                                    // 원본 저장 좌표계의 원점으로 빼지 않는다.
                                    let first_para = st.current_items.iter().find_map(|item| {
                                        match item {
                                            PageItem::FullParagraph { para_index } => paragraphs.get(*para_index),
                                            _ => None,
                                        }
                                    })?;
                                    let first_before = styles.para_styles.get(first_para.para_shape_id as usize)?.spacing_before;
                                    let base = st.vpos_page_base.unwrap_or(0);
                                    let retained_before = first_before.max(0.0).min(hwpunit_to_px(base.max(0), self.dpi));
                                    let frame_vpos = base - crate::renderer::px_to_hwpunit(retained_before, self.dpi);
                                    // 실제 앞 커서는 저장 vpos 스냅(VPOS_CORR)을 마친 문단 시작이다.
                                    // 스냅 전 측정 누적에는 앞 문단의 sb·trailing_ls drift 가 남는다.
                                    // 스냅 좌표계는 `base` 원점이므로 `frame_vpos` 원점으로 옮긴다.
                                    let actual_host_flow_y = match st.vpos_snapped_flow_start {
                                        Some((snapped, y)) if snapped == para_idx => {
                                            y + hwpunit_to_px(base - frame_vpos, self.dpi)
                                        }
                                        _ => picture_host_origin.2,
                                    };
                                    let following = paragraphs.get(para_idx + 2).and_then(|f| {
                                        let sb = styles.para_styles.get(f.para_shape_id as usize)?.spacing_before;
                                        Some((f, sb))
                                    });
                                    if let Some(placements) = crate::renderer::float_placement::stored_picture_group_frame_placement(
                                        para, next, host_style.spacing_before,
                                        next_style.spacing_before, frame_vpos, actual_host_flow_y, self.dpi,
                                    ) {
                                        let selected = *placements.get(ctrl_idx)?;
                                        if selected.occupied_bottom <= st.available_height()
                                            && selected.anchor_y <= st.current_height
                                        {
                                            for (index, placement) in placements.into_iter().enumerate() {
                                                crate::storage::optional(st.record_paragraph_float_placement_with_storage((para_idx, index), placement, storage), failure)?;
                                            }
                                            // 계획의 본문 좌표와 다음 실제 커서가 같은 축을 쓴다.
                                            st.record_vpos_page_origin(Some(frame_vpos));
                                            st.record_vpos_lazy_origin(None);
                                            st.record_vpos_snapped_flow_start(para_idx, selected.anchor_y);
                                            return Some(selected);
                                        }
                                    }
                                    crate::renderer::float_placement::stored_picture_successor_with_following_placement(
                                        para, next, following, host_style.spacing_before,
                                        host_style.spacing_after, next_style.spacing_before,
                                        frame_vpos, actual_host_flow_y,
                                        Some(st.current_height + hwpunit_to_px(base - frame_vpos, self.dpi)),
                                        self.dpi,
                                    )
                                }))?;
                                if let Some(placement) = saved.filter(|p| {
                                    p.occupied_bottom <= st.available_height()
                                        && p.anchor_y <= st.current_height
                                }) {
                                    st.record_paragraph_float_placement_with_storage((para_idx, ctrl_idx), placement, storage)?;
                                    st.align_flow_to(placement.paragraph_end(st.current_height, 0.0));
                                    continue;
                                }
                            }
                        // footnote-tbox-01.hwpx 의 글상자 안 각주 본문이 페이지 하단 영역
                        // 에 누락되는 결함 정정. engine.rs (legacy) 는 이미 처리하나
                        // typeset.rs (main, default) 만 누락 — feedback_image_renderer_paths_separate.
                        if let Control::Shape(shape_obj) = ctrl {
                            if let Some(text_box) =
                                shape_obj.drawing().and_then(|d| d.text_box.as_ref())
                            {
                                for (tp_idx, tp) in text_box.paragraphs.iter().enumerate() {
                                    for (tc_idx, tc) in tp.controls.iter().enumerate() {
                                        if let Control::Footnote(fn_ctrl) = tc {
                                            if !st.pages.is_empty() {
                                                st.record_current_footnote_with_storage(
                                                    FootnoteRef {
                                                        column_index: 0,
                                                        number: fn_ctrl.number,
                                                        source: FootnoteSource::ShapeTextBox {
                                                            para_index: para_idx,
                                                            shape_control_index: ctrl_idx,
                                                            tb_para_index: tp_idx,
                                                            tb_control_index: tc_idx,
                                                        },
                                                        fragment: None,
                                                    },
                                                    storage,
                                                )?;
                                                let fn_height = estimate_footnote_note_height(
                                                    fn_ctrl, self.dpi,
                                                );
                                                st.add_footnote_height(fn_height);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        // Task #409 v2: 비-TAC TopAndBottom + vert=Para Picture/Shape 는
                        // layout 에서 picture_footnote.rs:356 의 `y_offset + total_height`
                        // 패턴으로 후속 콘텐츠를 개체 높이만큼 밀어냄. 하지만 paragraph
                        // line_seg 의 lh 는 텍스트 baseline 만 반영하므로 페이지네이션의
                        // current_height 가 개체 높이만큼 부족하게 누적되어 page packing
                        // 시 layout 실제 y 와 어긋남 (21페이지: pagination used=803px vs
                        // layout y=1275px → pi=192 가 21페이지에 packing 되었다가
                        // overflow 로 잘림). pagination 측에서도 layout 과 동일하게
                        // 개체 높이를 current_height 에 누적.
                        use crate::model::shape::{TextWrap, VertRelTo};
                        let host_spacing_before = styles
                            .para_styles
                            .get(para.para_shape_id as usize)
                            .map_or(0.0, |style| style.spacing_before);
                        // (obj_h, extra=obj_h+margin_bottom, h_left, h_right px)
                        // [hwpx-cowork] 2026-11-25 R4A: 쪽 배치 목록의 겹침 피하기로 앵커 줄 끝 아래로 내린 자리차지
                        // 개체는 흐름을 밀지 않는다 — 줄은 그 띠를 피하고(목록의 줄 조각 배제) 흐름은 앵커 줄 뒤 그대로
                        // (한/글 2022 값 floats fl-same-square-prev: B 9980, 뒤 글 3960 x 20000).
                        // 앵커 줄은 덮이지 않으므로 흐름은 적어도 그 줄 뒤다(빈 앵커 문단은 줄 몫을 이 밀기에 맡겨 왔다).
                        let anchor_line_end = st
                            .generated_paragraph_top(para_idx)
                            .unwrap_or(picture_host_origin.2)
                            + para
                                .line_segs
                                .first()
                                .map(|ls| hwpunit_to_px(ls.line_height.saturating_add(ls.line_spacing), self.dpi))
                                .unwrap_or(0.0);
                        let pushed_clear = (st.pages.len(), st.current_column)
                            == (picture_host_origin.0, picture_host_origin.1)
                            && st.page_list_pushed_top(para_idx, ctrl_idx).is_some_and(|top| {
                                top >= st.current_height.max(anchor_line_end) + 0.5
                            });
                        // [hwpx-cowork] 2026-11-26 R4P2: 줄 짓기 계획이 자기 자리차지 개체를 피해 줄을 놓은 문단(줄 고리 —
                        // 개체를 놓은 뒤 줄을 다시 나눔)은 흐름 y 가 그 문단 마지막 줄 뒤다(흐름 y += 줄 몫). 개체 높이로
                        // 흐름을 미는 근사를 하지 않는다 — 뒤 줄은 쪽 배치 목록의 띠가 막는다.
                        let owns_lines = st.inline_flow_plans.contains_key(&para_idx)
                            && crate::renderer::inline_flow::plan_owns_topbottom_lines(para);
                        if pushed_clear && !owns_lines && st.current_height < anchor_line_end {
                            st.align_flow_to(anchor_line_end);
                        }
                        // [hwpx-cowork] 2026-12-22 ups093 #9: 단과 가로로 겹치지 않는 자리차지 개체는 글을 밀지 않는다(그리기
                        // `layout_shape_item` 의 `picture_outside_column` 과 같은 규칙 — 조판만 개체 높이를 더해 뒤 글이 모두 밀렸다).
                        // 한/글 2022 실측(수학 시험지 문단 69: 단 27638..54428, 그림 왼쪽 55170, 높이 20400): 뒤 문단 42334 = 앵커
                        // 줄 40982 + 1352, 종전 엔진 62738.
                        let outside_column = match ctrl {
                            Control::Picture(pic) => Some(&pic.common),
                            Control::Shape(shape) => Some(shape.common()),
                            _ => None,
                        }
                        .filter(|common| !common.treat_as_char)
                        .zip(st.layout.column_areas.get(st.current_column as usize))
                        .is_some_and(|(common, column)| {
                            !crate::renderer::float_placement::object_overlaps_column_horizontally(
                                common,
                                column,
                                &st.layout.body_area,
                                self.dpi,
                            )
                        });
                        let pushdown_h: Option<(f64, f64, f64, f64)> = if pushed_clear || owns_lines || outside_column {
                            None
                        } else { match ctrl {
                            Control::Picture(pic)
                                if !pic.common.treat_as_char
                                    && matches!(pic.common.text_wrap, TextWrap::TopAndBottom)
                                    && matches!(pic.common.vert_rel_to, VertRelTo::Para) =>
                            {
                                let h = crate::renderer::composer::captioned_picture_height_px(
                                    pic, self.dpi,
                                );
                                let mb = hwpunit_to_px(pic.common.margin.bottom as i32, self.dpi);
                                let hl =
                                    hwpunit_to_px(pic.common.horizontal_offset as i32, self.dpi);
                                let hr = hl + hwpunit_to_px(pic.common.width as i32, self.dpi);
                                // [#7470] 그림 띠에 흡수된 빈 host 줄은 이미 흐름에 더한 문단
                                // 높이에서 돌려준다(배치 `layout_shape_item` #683 과 같은 판별).
                                let absorbed_host_line = if pic.caption.is_none() {
                                    crate::renderer::absorbed_host_line_return_px(
                                        para,
                                        &pic.common,
                                        host_spacing_before,
                                        self.dpi,
                                    )
                                } else {
                                    0.0
                                };
                                let host_line = hwpunit_to_px(
                                    crate::renderer::hwp3_caption_host::line_advance_hwp(
                                        para,
                                        pic,
                                        self.profile.get(),
                                        paragraphs.get(para_idx + 1),
                                    ),
                                    self.dpi,
                                );
                                let source_end = ((st.pages.len(), st.current_column)
                                    == (picture_host_origin.0, picture_host_origin.1))
                                    .then(|| {
                                        crate::renderer::hwp3_caption_host::stored_flow_end_px(
                                            para,
                                            pic,
                                            self.profile.get(),
                                            paragraphs.get(para_idx + 1),
                                            picture_host_origin.2,
                                            self.dpi,
                                        )
                                    })
                                    .flatten()
                                    .filter(|end| *end <= st.available_height());
                                // [hwpx-cowork] 2026-11-24 구역 첫 문단(단 상단)의 저장 줄 `vertical_pos` 가
                                // 이미 `TopAndBottom` `Para` 그림의 자리(앞 간격 흡수 포함)를 반영하면
                                // 배치(`para_topbottom_line_vpos_base`)는 첫 줄을 `col_area.y + vpos` 에
                                // 두고 `spacing_before` 를 따로 더하지 않는다. 조판의 `place_fitted_paragraph`
                                // 는 `spacing_before` 를 이미 전진시켰으므로, 그림 pushdown 은 저장 첫 줄
                                // 위치에서 이미 낸 `spacing_before` 를 뺀 나머지만 더해 조판·배치·한/글 2022
                                // 실측(doc1_cur 표지 s0/p0: vpos=4650, sb=2000 → 끝 10250 HU)을 일치시킨다.
                                let col_top_stored_pushdown = (para_idx == 0
                                    && st.col_count == 1
                                    && !st.profile.session_edited()
                                    && pushdown_topbottom_ctrl_count == 1
                                    && picture_host_origin
                                        == (st.pages.len(), st.current_column, 0.0)
                                    && absorbed_host_line == 0.0
                                    && host_spacing_before > 0.0
                                    && !para.stored_text_partition_is_dirty()
                                    && !crate::renderer::para_has_no_stored_line_segs(para))
                                .then(|| para.line_segs.first())
                                .flatten()
                                .filter(|seg| seg.vertical_pos > 0)
                                .map(|seg| hwpunit_to_px(seg.vertical_pos, self.dpi))
                                .filter(|&vpos_px| {
                                    vpos_px >= h - 8.0
                                        && vpos_px <= st.layout.body_area.height + 60.0
                                })
                                .map(|vpos_px| {
                                    (vpos_px - host_spacing_before).max(0.0).min(h + mb) + host_line
                                });
                                // 호스트 글줄은 이미 current_height에 들어 있다. 문단
                                // 앵커에서 계산한 실제 끝까지 남은 띠만 예약한다.
                                // [hwpx-cowork] 2026-12-01 K9e P-tac-pic: 글 있는 host 의 첫 줄이 그림 띠에 걸려 띠 아래로 가면 그 줄의 앞 간격은
                                // 띠에 흡수된다( — 줄 위끝 = max(단 위 + 앞 간격, 띠 아래끝)). 흐름은 이미 앞 간격을
                                // 넣었으므로 띠 몫에서 그만큼 뺀다. 한/글 사용자 문서 mwoa36 구역 1 문단 321(쪽 맨 위, 앞·뒤 간격 100,
                                // 그림 4650): 줄 4650·다음 문단 8150 = 4650 + 2000 + 1400 + 100, 종전 8250(+100 — 뒤 문단 둘 +97).
                                // 그리기는 이미 줄을 4650 에 둔다(같은 규칙). 띠가 앞 간격보다 낮으면(띠 ≤ 앞 간격) 줄은 띠에 안 걸려 그대로.
                                // 세로 오프셋이 양수면 띠가 줄 아래에서 시작할 수 있어(줄이 띠 위에 들어감) 이 실측(오프셋 0) 밖이다.
                                let absorbed_spacing_before = if absorbed_host_line == 0.0
                                    && host_line == 0.0
                                    && crate::renderer::float_placement::signed_hwpunit(pic.common.vertical_offset) <= 0
                                {
                                    host_spacing_before.max(0.0).min(h + mb)
                                } else if absorbed_host_line > 0.0 && host_line == 0.0 {
                                    // [hwpx-cowork] 2026-12-13: 띠에 흡수된 빈 host 줄(저장 줄)의 앞 간격도 띠 안이다 — 흐름은 문단 위 + 앞 간격 + 줄을
                                    // 넣었고 띠 아래끝은 문단 위 + 세로 오프셋 + 그림이므로 더 밀 몫 = 띠 − 줄 − (앞 간격 − 오프셋)(줄 자리·가로 조각 깎기 빈 앵커
                                    // 특례 — 앵커 줄은 띠 위 제자리 폭 0, 뒤 글은 띠 아래끝). `absorbed_host_line` 은 줄 몫만 돌려준다(오프셋이 앞 간격보다
                                    // 크면 그 차이를 이미 뺌). 저장 줄 없는 문단은 아래 `generated_empty_anchor_band_extra_hu` 가 같은 값을 낸다. 한/글 2022
                                    // 재저장본 pagesplit body(위 간격 830, 그림 20000 쪽 맨 위): 앵커 줄 830, 뒤 글 20000(엔진 20828).
                                    let offset_px = hwpunit_to_px(
                                        crate::renderer::float_placement::signed_hwpunit(pic.common.vertical_offset).max(0),
                                        self.dpi,
                                    );
                                    (host_spacing_before.max(0.0) - offset_px).max(0.0)
                                } else {
                                    0.0
                                };
                                // [hwpx-cowork] 2026-12-22 ups093: 글 있는 문단의 문단 기준 자리차지 그림이 글 줄들 아래에 놓이면, 자리는 앵커 줄 위끝 +
                                // 세로 오프셋이고 뒤 글은 그림 차지 상자 아래끝에서 이어진다 — 이 문단의 뒤 간격·끝 줄 간격은 그림 옆(위)에 묻힌다.
                                // 한/글 2022 줄 기록 61건 중 57건이 정확히 그림 아래끝(나머지 4건은 그림이 뒤 글보다 아래에 놓인 꼴). 종전에는
                                // 문단 끝(뒤 간격 포함)에 그림 높이를 더했다(issue9396 구역 1 문단 28: 30061 ↔ 30100).
                                let source_end = source_end.or_else(|| {
                                    let offset = crate::renderer::float_placement::signed_hwpunit(pic.common.vertical_offset);
                                    if pushdown_topbottom_ctrl_count != 1
                                        || pic.caption.is_some()
                                        || offset <= 0
                                        || (st.pages.len(), st.current_column)
                                            != (picture_host_origin.0, picture_host_origin.1)
                                        || !crate::renderer::typeset::para_has_visible_text(para)
                                        || para.stored_text_partition_is_dirty()
                                        || crate::renderer::para_has_no_stored_line_segs(para)
                                    {
                                        return None;
                                    }
                                    let position = *para.control_utf16_positions().get(ctrl_idx)?;
                                    let first = para.line_segs.first()?;
                                    let last = para.line_segs.last()?;
                                    let anchor = para.line_segs.iter().rev().find(|line| line.text_start <= position)?;
                                    if para.line_segs.windows(2).any(|pair| pair[1].vertical_pos <= pair[0].vertical_pos) {
                                        return None;
                                    }
                                    let top = anchor.vertical_pos - first.vertical_pos + offset + pic.common.margin.top as i32;
                                    // [hwpx-cowork] 2026-12-22 ups093: 앞 간격이 있으면 첫 줄에 앵커한 그림의 원점은 줄이 아니라 문단 윗변이다. 한/글 2022 줄
                                    // 기록: 앞 간격 있는 한 줄 문단의 자리차지 개체 260건 중 253건이 문단 윗변, 첫 줄은 7건(issue8759 문단 781: 줄
                                    // 2940, 앞 간격 300, 그림 7708 = 2640 + 3651 + 1417). 뒤 문단의 앞 간격도 띠에 묻힌다 — 다음 줄이 띠 아래끝이다.
                                    let lead = host_spacing_before.max(0.0);
                                    let from_first_line = hwpunit_to_px(top, self.dpi)
                                        - if anchor.text_start == first.text_start { lead } else { 0.0 };
                                    if from_first_line + 0.01
                                        < hwpunit_to_px(last.vertical_pos - first.vertical_pos + last.line_height, self.dpi)
                                    {
                                        return None;
                                    }
                                    let first_top = picture_host_origin.2
                                        + if picture_host_origin.2 > 0.5 || first.vertical_pos > 0 { lead } else { 0.0 };
                                    let next_lead = paragraphs
                                        .get(para_idx + 1)
                                        .and_then(|next| styles.para_styles.get(next.para_shape_id as usize))
                                        .map_or(0.0, |style| style.spacing_before)
                                        .max(0.0);
                                    let end = first_top + from_first_line + h + mb;
                                    (end >= st.current_height && end <= st.available_height())
                                        .then(|| (end - next_lead).max(st.current_height))
                                });
                                // [hwpx-cowork] 2026-12-22 ups093: 음수 오프셋으로 문단 위끝 위에 걸친 몫은 흐름을 밀지 않는다.
                                let overhang =
                                    crate::renderer::float_placement::topbottom_overhang_above_para_px(
                                        &pic.common,
                                        self.dpi,
                                    );
                                let advance = source_end.map_or_else(
                                    || {
                                        col_top_stored_pushdown.unwrap_or(
                                            (h + mb - overhang - absorbed_host_line - absorbed_spacing_before).max(0.0)
                                                + host_line,
                                        )
                                    },
                                    |end| (end - st.current_height).max(0.0),
                                );
                                // [hwpx-cowork] 2026-11-04 X2: 합성 줄 빈 앵커 문단은 그리기와 같은 규칙(앵커 줄 뒤 띠가 더 미는 양).
                                // [hwpx-cowork] 2026-11-25: 띠 아래끝은 문단 시작 기준이고 흐름은 이미 앵커 위 간격을
                                // 넣었으며, 뒤 글은 자기 위 간격을 먼저 더한 뒤 띠에 걸리면 띠 아래끝으로 간다 — 두 간격을 뺀 만큼만
                                // 더 민다(한/글 paraflow20: 4000 그림·뒤 위 간격 700 → 5980, 7200·4200 → 9180). 그리기 X2 와 같은 몫.
                                let (anchor_before, next_before) = crate::renderer::generated_empty_anchor_spacing_px(
                                    para,
                                    paragraphs.get(para_idx + 1),
                                    styles,
                                );
                                // [hwpx-cowork] WORD/Hunmin 단독 그림의 뒤 줄은 그리기와 동일한 교차 규칙.
                                let extra = crate::renderer::compatible_picture_successor(
                                    para, paragraphs.get(para_idx + 1), styles, self.dpi,
                                ).filter(|_| (st.pages.len(), st.current_column) == (picture_host_origin.0, picture_host_origin.1))
                                .map(|(after, band)| {
                                    // [hwpx-cowork] 줄 자리·가로 조각 깎기. 다음 글이 띠 위에 들어가도
                                    // 같은 단의 뒤 글이 닿을 때까지 그림의 실제 배제 영역은 남는다.
                                    st.add_visible_float_exclusion(crate::renderer::typeset::VisibleFloatExclusion {
                                        para_index: para_idx,
                                        computed_first_line: true,
                                        picture_before_after_clear: Some(styles.flow_options.prev_spacing_beneath),
                                        top: picture_host_origin.2 + band.start,
                                        bottom: picture_host_origin.2 + band.end,
                                    });
                                    (picture_host_origin.2 + after - st.current_height).max(0.0)
                                })
                                // (병합 11-25: 가 띠 함수에 그림자 몫 인자를 더함 — 그림은 0)
                                .or_else(|| crate::renderer::generated_empty_anchor_band_extra_hu(para, &pic.common, pic.caption.as_ref(), 0, styles, self.dpi)
                                    .map(|hu| (hwpunit_to_px(hu, self.dpi) - anchor_before - next_before).max(0.0)))
                                .unwrap_or(advance);
                                Some((h, extra, hl, hr))

                            }
                            Control::Shape(s)
                                if !s.common().treat_as_char
                                    && matches!(s.common().text_wrap, TextWrap::TopAndBottom)
                                    && matches!(s.common().vert_rel_to, VertRelTo::Para) =>
                            {
                                let cm = s.common();
                                // [hwpx-cowork] 2026-11-25: 평행 그림자 몫(위 + 아래)도 차지 높이 — 배치(`layout_shape_item`·
                                // `generated_para_float_push_bands`)와 같은 값. 한/글 2022 tacobj-shadow-float: 오른아래 600 → 뒤 글 +1200.
                                let shadow_tb = crate::renderer::float_shape_shadow_tb_hu(ctrl);
                                // [hwpx-cowork] 2026-11-04 위·아래 캡션도 개체 점유(배치 `layout_shape_item` 과 같은 값).
                                let h = hwpunit_to_px(cm.height as i32 + shadow_tb, self.dpi)
                                    + crate::renderer::layout::shape_topbottom_caption_extent_px(
                                        s, self.dpi,
                                    );
                                let mb = hwpunit_to_px(cm.margin.bottom as i32, self.dpi);
                                let hl = hwpunit_to_px(cm.horizontal_offset as i32, self.dpi);
                                let hr = hl + hwpunit_to_px(cm.width as i32, self.dpi);
                                // 도형 띠에 흡수된 빈 host 줄도 그림과 같은 판별을 쓴다.
                                // 문단 측정이 이미 소비한 줄을 다시 예약하면 배치의
                                // layout_shape_item보다 뒤 콘텐츠의 예산이 작아진다.
                                let absorbed_host_line =
                                    crate::renderer::absorbed_host_line_return_px(
                                        para,
                                        cm,
                                        host_spacing_before,
                                        self.dpi,
                                    );
                                // [hwpx-cowork] 2026-11-04 X2: 합성 줄 빈 앵커 문단은 그리기와 같은 규칙.
                                let extra = crate::renderer::generated_empty_anchor_band_extra_hu(para, cm, s.caption(), shadow_tb, styles, self.dpi)
                                    .map(|hu| hwpunit_to_px(hu, self.dpi))
                                    .unwrap_or((h + mb - absorbed_host_line).max(0.0));
                                Some((h, extra, hl, hr))
                            }
                            _ => None,
                        } };
                        if let Some((obj_h, extra, h_left, h_right)) = pushdown_h {
                            // [Task #1079] 파일 vpos 가 이미 그림 공간을 반영(그림 para 줄
                            // 앞 gap ≥ 그림 높이)하면 VPOS_CORR sync 가 그 공간을 따르므로
                            // pushdown 가산은 이중 계상. gap 이 그림 높이 미만(파일 vpos
                            // 미반영, Task #409 계열)일 때만 가산.
                            const PUSHDOWN_GAP_TOL_PX: f64 = 8.0;
                            // [hwpx-cowork] 2026-11-25 합성 줄(저장 줄 없는 문단)의 vpos 틈은 한/글이 그림 자리를 반영한 증언이 아니다 —
                            // 그리기(`layout_shape_item` 의 같은 판별)와 함께 저장 줄 문단에만 쓴다(paraflow20 1800 그림·앵커 위 간격 700).
                            let already_accounted = para_idx > 0 && !crate::renderer::para_has_no_stored_line_segs(para) && {
                                let v_cur = para.line_segs.first().map(|s| s.vertical_pos);
                                let prev_end = paragraphs[para_idx - 1]
                                    .line_segs
                                    .last()
                                    .map(|s| s.vertical_pos.saturating_add(s.line_height));
                                match (v_cur, prev_end) {
                                    (Some(vc), Some(pe)) if vc > pe => {
                                        hwpunit_to_px((vc - pe) as i32, self.dpi)
                                            >= obj_h - PUSHDOWN_GAP_TOL_PX
                                    }
                                    _ => false,
                                }
                            };
                            // [#6888] 자기 앵커보다 아래로 떨어진 개체는 뒤따르는
                            // 문단을 밀지 않는다 — 판별은 공용 헬퍼에 둔다(배치와
                            // 같은 답을 써야 `#409` 가 막으려던 desync 가 안 생긴다).
                            let displaced_below_following_flow = match ctrl {
                                Control::Picture(pic) => {
                                    crate::renderer::topbottom_float_displaced_below_following_flow(
                                        para,
                                        paragraphs.get(para_idx + 1),
                                        &pic.common,
                                        self.dpi,
                                    )
                                }
                                Control::Shape(s) => {
                                    crate::renderer::topbottom_float_displaced_below_following_flow(
                                        para,
                                        paragraphs.get(para_idx + 1),
                                        s.common(),
                                        self.dpi,
                                    )
                                }
                                _ => false,
                            };
                            if !already_accounted && !displaced_below_following_flow {
                                // [#2814] 절반쪽급 그림이 한 문단에 여럿 스택되면 한컴은
                                // 흐름처럼 쪽을 채우며 다음 쪽으로 넘긴다(창조경제 보고서:
                                // 절반쪽 그림 37장 = 쪽당 2장 × ~19쪽; #1995 의 전면 그림
                                // 1장/쪽과 별개 축). 이 그림을 더하면 스택 하단이 본문을
                                // 넘고 현재 쪽에 이미 다른 항목이 있으면, 방금 push 한 이
                                // Shape 항목을 새 쪽으로 이월하고 스택을 리셋한다.
                                // 발동은 3장 이상으로 한정 — 2장 스택은 한컴이 razor-full
                                // 페이지에 압축 유지하는 실측 반례(1051000-201800093 p60,
                                // 158쪽 정답 유지)가 있어 제외한다.
                                // [#7470] 그림 1장: 한/글은 문단 기준 그림의 **실제 하단**(문단 시작
                                // + 세로 오프셋 + 높이)이 본문을 넘으면 host 줄은 두고 그림만 다음 쪽
                                // 맨 위로 넘긴다(memo_field pi335: 887 + 775 > 971). 흐름 누적이 아니라
                                // 그림 위치로 판정한다(issue5595: 문단 시작 0 + 506 < 548 이면 유지).
                                // 단 맨 위에서 시작한 host 는 넘겨도 다음 쪽에서 같은 높이로 넘치므로
                                // 그대로 둔다(156634833 2쪽: 쪽 맨 위 그림, 한/글도 그 쪽에 둠).
                                // 그림 뒤 흐름이 다음 쪽에서 시작한다는 저장 사다리의 증언(다음 문단
                                // vpos 되감김)이 있을 때만 넘긴다. 다음 문단이 같은 쪽 사다리를 이으면
                                // 한/글은 그림만 다음 쪽 맨 위로 미루고 흐름은 이 쪽에서 계속한다
                                // (task1725 문단 1402→1403) — 그 이월은 이 경로가 표현하지 못한다.
                                let single_picture_overflows = pushdown_topbottom_ctrl_count == 1
                                    && picture_host_origin.0 == st.pages.len()
                                    && picture_host_origin.1 == st.current_column
                                    && picture_host_origin.2 > 1.0
                                    && stored_ladder_restarts_after(
                                        para,
                                        paragraphs.get(para_idx + 1),
                                    )
                                    && match ctrl {
                                        Control::Picture(pic) => {
                                            let v_off = hwpunit_to_px(
                                                crate::renderer::float_placement::signed_hwpunit(
                                                    pic.common.vertical_offset,
                                                )
                                                .max(0),
                                                self.dpi,
                                            );
                                            picture_host_origin.2 + v_off + obj_h
                                                > st.available_height() + 0.5
                                        }
                                        _ => false,
                                    };
                                if pushdown_topbottom_ctrl_count >= 3 || single_picture_overflows {
                                    let ovl_base = topbottom_cols
                                        .iter()
                                        .filter(|c| c.1 > h_left && c.0 < h_right)
                                        .map(|c| c.2)
                                        .fold(0.0_f64, f64::max);
                                    let before_max =
                                        topbottom_cols.iter().map(|c| c.2).fold(0.0_f64, f64::max);
                                    let delta = (ovl_base + extra - before_max).max(0.0);
                                    let self_is_last = matches!(
                                        st.current_items.last(),
                                        Some(PageItem::Shape { para_index: p, control_index: c })
                                            if *p == para_idx && *c == ctrl_idx
                                    );
                                    if delta > 0.0
                                        && st.current_height + delta > st.available_height() + 0.5
                                        && self_is_last
                                        && st.current_items.len() > 1
                                    {
                                        st.remove_last_item();
                                        st.advance_column_or_new_page_with_storage(storage)?;
                                        st.append_item_with_storage(
                                            PageItem::Shape {
                                                para_index: para_idx,
                                                control_index: ctrl_idx,
                                            },
                                            storage,
                                        )?;
                                        topbottom_cols.clear();
                                    }
                                }
                                // [#2097] 같은 문단의 TopAndBottom float pushdown 을 가로
                                // 컬럼 모델로 예약한다. 판별 축은 세로 offset 이 아니라 가로
                                // 겹침 — 가로로 겹치는 float 은 세로로 스택되어 합산
                                // (1342000 취업정책연구: 큰 그림 4장이 같은 단 off≈0 에 스택,
                                // 세로 offset 은 작아 offset-union 은 오병합), 가로로 분리된
                                // float 은 나란히라 같은 세로 band 를 공유해 max 예약
                                // (17809123 자원봉사증: 좌우 그림 2장 h-range 분리). 예약
                                // 총량 = max(컬럼별 스택 높이). 새 float 이 겹치는 컬럼(들)에
                                // 스택되면 그 컬럼 높이에 extra 가산, 안 겹치면 새 컬럼. 단일
                                // float 은 컬럼 1개=extra 라 동작 불변.
                                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.overlap.paragraph_stack
                                st.trace_fallback(para_idx, "object.overlap.paragraph_stack");
                                let overlapping: Vec<usize> = storage.collect(
                                    topbottom_cols
                                        .iter()
                                        .enumerate()
                                        .filter(|(_, c)| c.1 > h_left && c.0 < h_right)
                                        .map(|(i, _)| i),
                                )?;
                                let applied_before =
                                    topbottom_cols.iter().map(|c| c.2).fold(0.0_f64, f64::max);
                                if overlapping.is_empty() {
                                    storage.push(&mut topbottom_cols, (h_left, h_right, extra))?;
                                } else {
                                    let base = overlapping
                                        .iter()
                                        .map(|&i| topbottom_cols[i].2)
                                        .fold(0.0_f64, f64::max);
                                    let new_l = overlapping
                                        .iter()
                                        .map(|&i| topbottom_cols[i].0)
                                        .fold(h_left, f64::min);
                                    let new_r = overlapping
                                        .iter()
                                        .map(|&i| topbottom_cols[i].1)
                                        .fold(h_right, f64::max);
                                    for &i in overlapping.iter().rev() {
                                        topbottom_cols.remove(i);
                                    }
                                    storage
                                        .push(&mut topbottom_cols, (new_l, new_r, base + extra))?;
                                }
                                let applied_after =
                                    topbottom_cols.iter().map(|c| c.2).fold(0.0_f64, f64::max);
                                st.advance_flow_by((applied_after - applied_before).max(0.0));
                            }
                        }
                    }
                }
                Control::Footnote(_)
                    if st.line_registered_notes.contains(&(para_idx, ctrl_idx)) =>
                {
                    // 분할 조각 확정 때 참조 줄의 쪽에 이미 등록했다.
                }
                Control::Footnote(fn_ctrl) => {
                    // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — note.notes.body_after_controls
                    st.trace_fallback(para_idx, "note.notes.body_after_controls");
                    self.register_body_footnote(
                        st,
                        para_idx,
                        para,
                        paragraphs,
                        ctrl_idx,
                        fn_ctrl,
                        styles,
                        native_hwp5_footnote_break,
                    );
                    self.reserve_current_body_note_area(st, paragraphs, styles);
                }
                _ => {}
            }
        }
        // #6950: text and its tail table may be emitted in paint order rather
        // than logical order. Finish the paragraph after ALL its controls;
        // post-text must not return flow to a position above its own table.
        let spacing_after = styles
            .para_styles
            .get(para.para_shape_id as usize)
            .map_or(0.0, |style| style.spacing_after);
        st.finish_paragraph_float_flow(para_idx, spacing_after);
        // [hwpx-cowork] 2026-12-22 ups093: 뒤 줄이 표 띠 아래끝에 선다고 저장 줄이 증명한 상자면 뒤 문단의 앞 간격은 띠에 묻힌다 — 흐름을 그만큼
        // 위에서 잇는다. 뒤 문단이 글이면 정렬 단계(`bind_stored_frame_successor_flow`)가 같은 자리를 내지만 표 문단은 정렬을 거치지 않고
        // 여기 흐름을 문단 윗변으로 쓴다(issue1880 anchor_stack 문단 103 → 104: 띠 아래끝 11331 = 104 의 줄, 104 의 표 원점 10331).
        if let Some(next) = paragraphs
            .get(para_idx + 1)
            .filter(|next| next.column_type == crate::model::paragraph::ColumnBreakType::None)
        {
            let lead = crate::renderer::height_cursor::stored_frame_successor_lead(
                next, styles, self.dpi,
            );
            let unit = self.dpi / 7200.0;
            let bound = para.controls.iter().enumerate().any(|(index, control)| {
                matches!(control, Control::Table(_))
                    && st
                        .paragraph_float_placements
                        .get(&(para_idx, index))
                        .is_some_and(|placement| {
                            placement.flow
                                == crate::renderer::float_placement::ParagraphFloatFlow::NextLine
                                && placement.stored_successor_line_origin.is_some_and(|origin| {
                                    (origin - placement.occupied_bottom).abs() <= unit
                                        && (st.current_height - origin).abs() <= unit
                                })
                        })
            });
            if bound && lead > 0.0 {
                st.align_flow_to(st.current_height - lead);
            }
        }
        // [hwpx-cowork] 2026-12-22 ups093: 빈 문단의 문단 기준 자리차지 그림 뒤 첫 줄은 그림 차지 상자 아래끝에 바로 선다 — 이 문단의 뒤
        // 간격과 다음 문단의 앞 간격은 띠가 흡수한다(기록과 줄 상자 겹침은 줄 자체를 띠 아래끝으로 민다). 한/글 2022 실측: 간격이 있는
        // 98곳 중 97곳이 0HU 차이(제주 관광교육 계획 56곳 — 종전에는 두 간격을 다 더해 600HU 낮았다).
        if let Some(next) = paragraphs.get(para_idx + 1) {
            let before = |p: &Paragraph| {
                styles
                    .para_styles
                    .get(p.para_shape_id as usize)
                    .map_or(0.0, |style| style.spacing_before.max(0.0))
            };
            if (st.pages.len(), st.current_column) == (picture_host_origin.0, picture_host_origin.1) {
                if let Some(advance) = crate::renderer::float_placement::stored_picture_successor_advance_hu(
                    para,
                    next,
                    crate::renderer::px_to_hwpunit(before(para), self.dpi),
                ) {
                    // 저장 줄 맞춤이 옮긴 뒤의 문단 시작을 쓴다(`picture_host_origin` 은 맞춤 앞 값이다).
                    let origin = st
                        .vpos_snapped_flow_start
                        .filter(|(owner, _)| *owner == para_idx)
                        .map_or(picture_host_origin.2, |(_, y)| y);
                    let end = origin + hwpunit_to_px(advance, self.dpi) - before(next);
                    if end > origin {
                        let delta = end - st.current_height;
                        if delta >= 0.0 {
                            st.advance_flow_by(delta);
                        } else {
                            st.reclaim_flow_by(-delta);
                        }
                        st.record_stored_paragraph_flow_end(para_idx, end);
                    }
                }
            }
        }

        Ok(())
    }
}

/// [#7470] 저장 사다리가 이 문단 뒤에서 되감기는가 — 다음 문단이 새 쪽에서 시작한다는 한/글의 증언.
fn stored_ladder_restarts_after(para: &Paragraph, next: Option<&Paragraph>) -> bool {
    let stored = |seg: &&crate::model::paragraph::LineSeg| {
        seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
    };
    match (
        para.line_segs.first().filter(stored),
        next.and_then(|n| n.line_segs.first()).filter(stored),
    ) {
        (Some(cur), Some(next)) => next.vertical_pos < cur.vertical_pos,
        _ => false,
    }
}
