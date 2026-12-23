//! 구역 vpos 책임. 기존 조건과 호출 순서를 보존한다.
use crate::renderer::typeset::{
    stored_ladder_encodes_spacing_before, ComposedParagraph, HeightCursor, Paragraph,
    ResolvedStyleSet, TypesetEngine, TypesetState,
};
impl TypesetEngine {
    fn source_height_cursor(
        &self,
        st: &TypesetState,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
    ) -> HeightCursor {
        HeightCursor {
            dpi: self.dpi,
            col_area_y: 0.0,
            col_area_height: st.base_available_height(),
            col_anchor_y: st.vpos_col_anchor,
            vpos_page_base: st.vpos_page_base,
            vpos_lazy_base: st.vpos_lazy_base,
            stored_column_origin: st.vpos_stored_column_origin,
            prev_layout_para: st.vpos_prev_layout_para,
            prev_item_was_partial_table: st.vpos_prev_partial_table,
            skip_spacing_before_prededuct: st.skip_spacing_before_prededuct,
            trimmed_prev_spacing_before_px: st.vpos_prev_trimmed_sb_px,
            allow_vpos_rewind: false,
            allow_start_height_backtrack: false,
            suppress_large_forward_jump: false,
            suppress_hwpx_stale_forward: st.profile.hwpx_stored_layout(),
            rejected_stored_forward_origin: None,
            stored_equation_reflow: st.profile.hwp5_container(),
            prev_reissued_equation_rows: st
                .vpos_prev_layout_para
                .and_then(|index| paragraphs.get(index).zip(composed.get(index)))
                .is_some_and(|(source, actual)| {
                    crate::renderer::composer::stored_row_projection::reissued_equation_rows(
                        source, actual,
                    )
                }),
            uniform_filler_ladder: self.uniform_filler_ladder.get(),
            endnote_between_notes_hu: 0,
            prev_item_content_bottom_y: None,
            // 빈 글줄 역시 수용한 구성의 점유 끝을 가진다. 저장 vpos만으로
            // 간격 소비를 추정하지 않고 실제 fit에서 보존한 끝을 전달한다.
            prev_item_flow_line_bottom_y: st.vpos_prev_layout_para.and_then(|previous| {
                let para = paragraphs.get(previous)?;
                (para.controls.is_empty() && para.line_segs.len() == 1)
                    .then(|| {
                        st.paragraph_fragment_content_bottoms
                            .get(&(previous, 1))
                            .map(|bounds| bounds.content_bottom)
                    })
                    .flatten()
            }),
            owned_origin: None,
            last_compacted_endnote_title_gap: false,
            min_flow_floor: f64::MIN,
            stored_boundary_spacing_before: 0.0,
            session_edited: self.profile.get().session_edited(),
            curr_item_is_table_fragment: false,
            // 본문 조판: 미주 제목 갈래는 `suppress_large_forward_jump` 아래에서만 발화한다.
            endnote_note_first_paras: Default::default(),
            endnote_tail_leading_hu: Default::default(),
            seed_lazy_base_from_next_stored: false,
        }
    }

    /// 저장 TAC 단축도 일반 paint와 같은 vpos 판정을 조회한다. 거절된 source만
    /// 전달하고, 정상 개체 줄의 독립 저장 원점/예약 높이는 이 조회에서 바꾸지 않는다.
    pub(in crate::renderer::typeset) fn observe_stored_table_origin(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
    ) {
        if st.col_count != 1 || !st.profile.hwpx_stored_layout() {
            return;
        }
        let mut hc = self.source_height_cursor(st, paragraphs, composed);
        if hc.bind_stored_frame_successor_flow(
            st.current_height,
            para_idx,
            paragraphs,
            styles,
            &st.paragraph_float_placements,
        ).is_none() && !hc.bind_computed_paragraph_successor(
            st.current_height,
            para_idx,
            paragraphs,
            styles,
            &st.paragraph_origins,
        ) {
            hc.vpos_adjust(st.current_height, para_idx, paragraphs, styles);
        }
        st.record_rejected_stored_forward_origin(
            hc.rejected_stored_forward_origin
                .map(|source| (para_idx, source)),
        );
    }

    /// 렌더러 `build_single_column` 의 inter-item VPOS_CORR(Stage C `HeightCursor::vpos_adjust`)
    /// 를 페이지네이터에서도 적용해, 단락마다 `+= total_height` 로 누적된 sb·trailing_ls
    /// drift 를 다음 항목 진입 시 제거한다(렌더러와 동일 측정). 단단(col_count==1) 전용 —
    /// 다단/flow-around 는 Stage E.
    ///
    /// HeightCursor 는 `current_height` 상대공간(col_area_y=0)에서 구동한다.
    pub(in crate::renderer::typeset) fn vpos_snap_current_height(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        spacing_before_px: f64,
    ) {
        match self.vpos_snap_current_height_with_storage(
            st,
            para_idx,
            paragraphs,
            composed,
            styles,
            spacing_before_px,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn vpos_snap_current_height_with_storage<
        S: crate::storage::Storage,
    >(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        spacing_before_px: f64,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [hwpx-cowork] 2026-11-29 K9d: 앞 꼬리 트림은 바로 앞 통 문단에서 이어질 때만 이 문단의 진행 y 몫이다(다단도 — 스냅 없음).
        // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 앞 통 문단의 글 뒤·앞 개체 항목(흐름을 밀지 않음)은 건너뛴다(`inline_flow::previous_full_paragraph`).
        let follows_full_paragraph = crate::renderer::inline_flow::previous_full_paragraph(&st.current_items, paragraphs)
            .is_some_and(|previous| previous + 1 == para_idx);
        // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 스냅 앞 진행 y = 앞 문단 끝 + 되돌릴 꼬리 트림(`typeset_inline_flow` 의 `restored_trim` 과 같은 몫).
        let pre_snap_flow = st.current_height + if follows_full_paragraph { st.vpos_pending_flow_trim_px } else { 0.0 };
        if !follows_full_paragraph {
            st.settle_pending_flow_trim();
        }
        // [hwpx-cowork] 2026-11-29 K9d: 시작 증언의 사슬 — 단의 첫 항목이거나, 바로 앞 문단이 증언된 시작에서 놓인 개체 없는 통 문단이면
        // 이 문단의 시작(흐름 + 되돌릴 꼬리 트림)도 앞 문단 끝 = 진행 y 다. 앞이 표·그림·도형·수식 문단이면 옛 길이 그 끝을 그리기 커서로
        // 따로 잡아 조판 흐름과 갈릴 수 있어 끊는다(k9d2·k9d3: mwmovzmt 3/233 도형 뒤 −130 — 쪽 기준이 있어도 스냅이 움직이지 않았다,
        // mwoip 3/165 글자처럼 표 뒤 빈 문단 다음 +2805). 아래에서 스냅이 저장 좌표로 흐름을 옮기면 그것도 증언이다.
        let previous_plain = para_idx > 0
            && paragraphs.get(para_idx - 1).is_some_and(|prev| {
                !prev.controls.iter().any(|control| {
                    matches!(control,
                        crate::model::control::Control::Table(_)
                            | crate::model::control::Control::Shape(_)
                            | crate::model::control::Control::Picture(_)
                            | crate::model::control::Control::Equation(_)
                            | crate::model::control::Control::Form(_)
                            | crate::model::control::Control::Unknown(_))
                })
            });
        // 다단은 들머리 스냅이 없다(아래 `col_count != 1`) — 옛 길 통 문단의 흐름 끝을 저장 좌표로 확인할 길이 없고, 저장 줄 격자 문단은
        // 마지막 줄 전진을 격자 칸 없이 세어 흐름이 짧다(x1colgrid2-resaved 2열 문단 3 → 문단 4: 흐름 6100 ↔ 한/글 7200, 띠 기준). 다단의
        // 사슬은 단 첫 항목과 앞 계획에서 이어진 문단만(`typeset/inline_flow.rs`).
        if st.current_items.is_empty()
            || (st.col_count == 1
                && follows_full_paragraph
                && previous_plain
                && st.vpos_snap_witnessed_para == Some(para_idx - 1))
        {
            st.record_vpos_snap_witness(para_idx);
        } else {
            st.clear_vpos_snap_witness();
        }
        if st.col_count != 1 {
            return Ok(()); // 다단은 Stage E
        }
        let first_item_stored_top = super::super::paragraph::initialize_first_paragraph_origin(
            st, para_idx, paragraphs, styles, self.dpi,
        );
        // [#7824] 합성 줄(`TAG_IMPLEMENTATION_PROPERTY`)만 가진 문단이 흐름에 들어오면 이 쪽의
        // 사다리는 한/글 사다리가 아니다 — 로드 재구성이 그 문단에 rhwp 의 누적 좌표를 주므로,
        // 뒤 저장 문단의 쪽-상대 vpos 와 같은 좌표계가 아니다. 그러면 뒤 저장 문단의 스냅이
        // 성립하지 않아, 스냅이 되돌려 준다는 전제의 간격 트림(`flow_advance_height`)분이 흐름에서
        // 그냥 사라진다(HWP5-nopassword 14쪽: 트림 8회 ≈125px, 그리기는 본문 아래 100px 넘침).
        // `#2279 ①-2` 가 말하는 «합성 혼합 사다리» 를 여기서 표시한다.
        if paragraphs.get(para_idx).is_some_and(|para| {
            !para.line_segs.is_empty()
                && para.line_segs.iter().all(|seg| {
                    seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                })
        }) {
            st.mark_vpos_ladder_dirty();
        }
        let mut hc = self.source_height_cursor(st, paragraphs, composed);
        let bound_frame = hc.bind_stored_frame_successor_flow(
            st.current_height,
            para_idx,
            paragraphs,
            styles,
            &st.paragraph_float_placements,
        );
        let bound_successor = bound_frame.is_some() || hc.bind_computed_paragraph_successor(
            st.current_height,
            para_idx,
            paragraphs,
            styles,
            &st.paragraph_origins,
        );
        // [hwpx-cowork] 2026-11-04 쪽(단)에 저장 기준이 아직 없을 때 지연 기준을 처음 세우는 자리에서, 바로 앞 통 문단이 앞 간격을
        // 흐름에서 트림했으면(셈의 커서는 그 앞 간격만큼 위) 역산도 트림 전 자리로 한다 — HWP5 만 켜 둔 `#6753` 과 같은 식이다.
        // 실문서A 26쪽: 쪽이 문단 77 의 이어진 줄로 시작하고, '나.' 제목(pi78, 앞 간격 700)이 트림된 채 기준이 700 으로 잡혀
        // 셈 전체가 9.3px 위였다(그리기·한/글은 pi79 = vpos 8780 → 117.1px). 기준이 아직 없을 때만, 앞 문단에 개체가 없을 때만.
        if st.profile.hwpx_stored_layout()
            && !st.profile.session_edited()
            && hc.vpos_page_base.is_none()
            && hc.vpos_lazy_base.is_none()
            && hc.trimmed_prev_spacing_before_px == 0.0
            && para_idx > 0
            && matches!(st.current_items.last(),
                Some(crate::renderer::pagination::PageItem::FullParagraph { para_index })
                    if *para_index + 1 == para_idx)
            && paragraphs[para_idx - 1].controls.is_empty()
        {
            let prev_sb = styles
                .para_styles
                .get(paragraphs[para_idx - 1].para_shape_id as usize)
                .map(|style| style.spacing_before)
                .unwrap_or(0.0);
            if prev_sb > 0.5 && st.vpos_prev_flow_trim_px + 0.5 >= prev_sb {
                hc.trimmed_prev_spacing_before_px = prev_sb;
            }
        }
        let mut y = if bound_successor {
            st.record_vpos_column_anchor(0.0);
            st.record_vpos_origin_provenance(true);
            bound_frame.unwrap_or(st.current_height)
        } else {
            hc.vpos_adjust(st.current_height, para_idx, paragraphs, styles)
        };
        // [hwpx-cowork] 2026-11-04 쪽(단)이 이어진 표 조각으로 시작해 저장 기준이 아직 없고 이번에도 못 세웠으면(저장 사다리가
        // 흐름보다 위 — 지연 기준 음수) 스냅이 직전 문단의 트림(줄간격·문단 뒤 간격)을 복원하지 못한다. 그리기는 이때 순차
        // 커서(트림 없음)를 쓰므로 트림분을 되돌려 같은 자리를 센다 — 실문서A 114쪽: 빈 문단 496 뒤 '제5절' 이 조판 셈
        // 129.9 / 그리기 148.3(한/글 간격 2480HU 와 같음), 셈이 짧아 쪽 끝 줄이 본문 아래(927 > 914.6)로 그려졌다.
        if !bound_successor
            && st.profile.hwpx_stored_layout()
            && !st.profile.session_edited()
            && hc.vpos_page_base.is_none()
            && hc.vpos_lazy_base.is_none()
            && (y - st.current_height).abs() < 0.01
            && st.vpos_prev_flow_trim_px > 0.0
            && matches!(st.current_items.last(),
                Some(crate::renderer::pagination::PageItem::FullParagraph { para_index })
                    if *para_index + 1 == para_idx)
        {
            y = st.current_height + st.vpos_prev_flow_trim_px;
        }
        if let Some(top) = first_item_stored_top {
            y = y.max(top);
        }
        // 재조판된 저장 문단이 행을 줄였으면 후속 저장 사다리의 절대 vpos는
        // 옛 행 수를 담고 있다. 동일 쪽에서 회수한 높이를 뺀 뒤 흐름 뒤로만 스냅한다.
        if st.profile.hwpx_stored_layout()
            && st.vpos_compacted_stored_delta > 0.0
            && y > st.current_height
        {
            y = (y - st.vpos_compacted_stored_delta).max(st.current_height);
        }
        // [hwpx-cowork] 2026-12-09 lane S: 바로 앞 통 문단의 저장 줄을 한/글이 다시 짓는 문단(가로 기하가 본문 틀과 다름 —
        // `stored_body_rows_rebuilt_by_frame`)이면 그 문단은 다시 지은 줄 수만큼 흐름을 썼고, 이 문단의 저장 vpos 는 옛 줄 수를
        // 담고 있다. 한/글 2022 실측(fl_stored st-lane-narrow34000: 저장 4줄 → 3줄, 뒤 문단 저장 vpos 9900 → 한/글 7920 = 흐름)
        // 대로 흐름에 두고, 그 차이를 뒤 저장 사다리에서도 뺀다(`vpos_compacted_stored_delta` — 위 갈래와 같은 몫).
        // 이 쪽에 어울림 개체가 있으면 본문 틀에 배제가 없어 판정이 서지 않으므로 거른다(fl_stored float-* 는 그대로 — 남은 일).
        if st.profile.hwpx_stored_layout()
            && !st.profile.session_edited()
            && follows_full_paragraph
            && para_idx > 0
            && y > st.current_height
            && crate::renderer::composer::stored_body_rows_rebuilt_by_frame(
                &paragraphs[para_idx - 1],
                Self::current_column_width_px(st),
                styles,
                self.dpi,
            )
            && {
                // 이 쪽에 이미 놓인 문단(쪽 첫 항목 문단부터 이 문단까지)에 어울림 개체가 없을 때만 — 본문 틀에 배제가 없어서다.
                let page_first = st.current_items.first().map_or(para_idx, |item| item.para_index());
                paragraphs[page_first.min(para_idx)..=para_idx].iter().all(|para| {
                    !para.controls.iter().any(|control| {
                        use crate::model::control::Control;
                        use crate::model::shape::TextWrap;
                        let common = match control {
                            Control::Picture(picture) => &picture.common,
                            Control::Shape(shape) => shape.common(),
                            Control::Table(table) => &table.common,
                            _ => return false,
                        };
                        !common.treat_as_char
                            && matches!(common.text_wrap, TextWrap::Square | TextWrap::Tight | TextWrap::Through)
                    })
                })
            }
        {
            st.record_compacted_stored_rows(y - st.current_height);
            y = st.current_height;
        }
        // [#5699 H1] 저장 사다리가 자리차지 표 밴드를 계상하지 않은 문서: 흐름이
        // 계상 교정으로 확보한 표 밴드 위로 저장 vpos 스냅으로 되감기지 못한다.
        // 저장 경계가 위 간격을 이미 소유하면 실제 글줄은 그 간격 뒤에 있다.
        // 논리 문단 상단을 표 밴드 안쪽 잉크로 오인해 같은 간격을 다시 더하지 않는다.
        if y + hc.stored_boundary_spacing_before < st.ladder_band_floor {
            y = st.ladder_band_floor - hc.stored_boundary_spacing_before;
        }
        // 렌더의 min_flow_floor는 floor뿐 아니라 직전 순차 cursor도 보호한다.
        // 회피한 표 이후 분할기만 저장 vpos로 되감으면 쪽 fit와 출력이 갈라진다.
        if !st.inline_placements.is_empty()
            || !st.inline_flow_plans.is_empty()
            || st
                .paragraph_float_placements
                .iter()
                .any(|(&(owner, _), placement)| {
                    owner < para_idx && placement.advances_paragraph_flow()
                })
        {
            y = y.max(st.current_height - hc.stored_boundary_spacing_before);
        }
        // [#2243] dirty 저장-앵커 사다리의 역스냅 금지 — 저장 lineseg 누락 문단의
        // fresh 재계산 성장분을 낡은 기계 v0 가 되돌리지 못하게 한다(전방만 허용).
        // [#2279 OMIT-sa] spacing-누락 문서군은 합성(비저장) base 사다리도 동일 —
        // 사다리 자체가 spacing 을 누락하므로 dirty 성장분의 역스냅을 base 저장
        // 여부와 무관하게 금지한다 (36392557 p4: pi61 저장 anchor 로의 역스냅이
        // sa 성장분 +20.1px 를 되감아 페이지 경계를 한 문단 뒤로 밀던 형상).
        if st.vpos_ladder_dirty
            && (st.vpos_page_base_stored || st.omit_fresh_recalc_doc)
            && y < st.current_height
        {
            y = st.current_height;
        }
        // [#2279 OMIT-sa] 합성(비저장) lineseg 경계의 후방 스냅량이 직전 문단의
        // spacing_after 와 일치(±2px)하면 합성 사다리의 sa-누락이다 — 한글
        // fresh 는 sa 를 가산하므로 되감지 않는다 (36392557 p4 pi42/43/44
        // sa 6.7px ×3, 한글 PDF 절대좌표 +20.1px 실측). OMIT 문서군 + 합성
        // seg 직전 문단 한정. 이후 저장 anchor 역스냅이 성장분을 되돌리지
        // 못하게 dirty 처리(위 #2243 확장과 짝).
        if st.omit_fresh_recalc_doc && y < st.current_height && para_idx > 0 {
            let prev = &paragraphs[para_idx - 1];
            let prev_synthetic = !prev.line_segs.is_empty()
                && prev.line_segs.iter().all(|s| {
                    s.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                });
            let prev_sa = styles
                .para_styles
                .get(prev.para_shape_id as usize)
                .map(|s| s.spacing_after)
                .unwrap_or(0.0);
            if prev_synthetic && prev_sa > 0.5 && (st.current_height - y - prev_sa).abs() < 2.0 {
                y = st.current_height;
                st.mark_vpos_ladder_dirty();
            }
        }
        // [#2279 ladder-sb] 후방 스냅량이 이 문단의 spacing_before 와 정확히
        // 일치(±2px)하고, **저장 ladder 스텝 자체가 sb 를 누락**했으면 생성기
        // ladder 의 sb-누락이다 — 한글 fresh 는 sb 를 가산하므로(서브픽셀
        // 하니스 실측: 36398709 문단당 −5.0pt 균일 = sb 6.7px) 스냅으로 되감지
        // 않는다. 스텝-검사 없이 ±2px 우연 일치만으로 스킵하면 sb-포함 정상
        // ladder 에서 이중 가산(+1쪽 과다, issue_1853 실측 반증)이 난다.
        if st.profile.hwpx_stored_layout()
            && spacing_before_px > 0.5
            && y < st.current_height
            && (st.current_height - y - spacing_before_px).abs() < 2.0
        {
            y = st.current_height;
        }
        // [#6031] sb-누락 ladder 는 경계 하나가 아니라 **문서 전체 서명**이다 —
        // 위 ±2px 일치 스킵만으로는 누락분이 다음 sb=0 경계의 후방 스냅으로
        // 흘러가 되감긴다(3249937 p3: pi=36 스킵분 −6.7px 가 pi=37 스냅으로
        // 제거, 쪽 말미 누적 +53.3px 를 typeset 만 안 본다). 렌더는 후방 스냅
        // 상한(8px)으로 이 되감김을 거부하므로 판정 좌표와 배치 좌표가 갈라져
        // 쪽-말미 줄이 본문 하단 밖에 그려진다(#5801 코어). 경계 검사
        // (`stored_ladder_encodes_spacing_before`)가 누락을 확정하면 남은 열의
        // 후방 스냅·트림을 dirty 로 철회해 두 좌표계를 일치시킨다 — 한글
        // fresh 도 sb 를 가산한 흐름으로 쪽을 끊는다(p3 말미 810.7px 실측
        // = 한글 809.7pt 정합, 꼬리 '바.' 줄은 한글도 4쪽 첫 줄).
        if st.profile.hwpx_stored_layout()
            && !st.profile.hwp3_layout()
            && spacing_before_px > 5.0
            && !st.vpos_ladder_dirty
            && !stored_ladder_encodes_spacing_before(
                paragraphs,
                para_idx,
                spacing_before_px,
                self.dpi,
            )
        {
            st.mark_vpos_ladder_dirty();
            if y < st.current_height {
                y = st.current_height;
            }
        }
        // [#7552] 글자 없는 자리차지 표 host(세로 오프셋 0)는 스냅이 미리 뺀 앞 간격을 다시
        // 더하는 글줄이 없다. 후방 이동이 정확히 그 앞 간격뿐이면 흐름 커서를 유지한다 —
        // 렌더의 `empty_float_vpos_snap_flow_top` 과 같은 판정이고, 조판은 표 위 바깥 여백을
        // 이미 예약하므로 두 경로 모두 표 윗변이 흐름 + 바깥 위 여백이 된다(hwpspec 50쪽
        // pi=327 정본 713.8, 그 뒤 pi=328 이 같은 흐름에서 이어진다).
        if spacing_before_px > 0.5
            && y < st.current_height
            && (st.current_height - y - spacing_before_px).abs() <= 0.5
            && paragraphs.get(para_idx).is_some_and(|para| {
                !crate::renderer::typeset::para_has_visible_text(para)
                    && para.controls.len() == 1
                    && matches!(&para.controls[0], crate::model::control::Control::Table(table)
                        if !table.common.treat_as_char
                            && table.common.vertical_offset == 0
                            && crate::renderer::float_placement::is_para_topbottom_float(&table.common))
            })
        {
            y = st.current_height;
        }
        // 페이지 배분이 확정한 단 상대 흐름 경계는 배치도 그대로 소비한다.
        // 앞 문단을 완전히 수용한 같은 단에서 다음 시작으로 이동했으면 그
        // 위치가 앞 문단의 흐름 끝이다. 글자 유무·TAC·개체 조합으로 저장 줄을
        // 다시 판정하거나 paint에서 별도의 높이를 누적하지 않는다.
        // 다른 단의 항목이나 부분 문단은 이 전체 문단 완료의 소유자가 아니다.
        // 같은 원본 HU 좌표의 변환·누적 오차는 흐름 이동이 아니다. f64의
        // 끝자리 차이로 완료 경계를 새로 기록하면 실제 이동이 없는 문단까지
        // 다른 저장 원점의 절대 끝으로 되감는다.
        let flow_moved = crate::renderer::px_to_hwpunit(y, self.dpi)
            != crate::renderer::px_to_hwpunit(st.current_height, self.dpi);
        // lazy 역산은 현재 순차 흐름에 저장 사다리를 맞춘 값일 뿐, 단의 실제
        // 원점을 인증하지 않는다. 수용한 줄/개체가 고정한 축이 있는 경우만
        // 절대 종료값으로 전달해야 paint의 다른 실제 프레임을 덮어쓰지 않는다.
        let owns_column_axis = hc.vpos_page_base.is_some()
            || hc
                .stored_column_origin
                .is_some_and(|(base, _)| hc.vpos_lazy_base == Some(base));
        if flow_moved && owns_column_axis && y >= 0.0 && y <= st.available_height() {
            if let Some(crate::renderer::typeset::PageItem::FullParagraph {
                para_index: previous,
            }) = st.current_items.last()
            {
                let previous = *previous;
                if previous != para_idx && st.vpos_prev_layout_para == Some(previous) {
                    st.record_stored_paragraph_flow_end_with_storage(previous, y, storage)?;
                }
            }
        }
        // 재조판 뒤 저장 줄의 원점 연결과 지연 기준 산출을 모두 회수한다.
        st.record_vpos_page_origin(hc.vpos_page_base);
        st.record_vpos_lazy_origin(hc.vpos_lazy_base);
        st.record_stored_column_origin(hc.stored_column_origin);
        st.record_vpos_column_anchor(hc.col_anchor_y);
        // [hwpx-cowork] 2026-11-29 K9d: 스냅이 흐름을 옮겼거나 저장 기준(쪽·지연)으로 셌으면 y 는 한/글 저장 줄의 진행 y(앞 문단 끝 + 간격)
        // 다 — 꼬리 트림은 이 스냅이 정산했다. 계획 길이 다시 더하면 두 번(sk20 127→130쪽: mwmovzmt 2/2 +1040 = 앞 줄 간격).
        if flow_moved || hc.vpos_page_base.is_some() || hc.vpos_lazy_base.is_some() {
            st.settle_pending_flow_trim();
        }
        // 증언은 단의 실제 축을 가진 스냅만(아래 `owns_column_axis` 와 같은 뜻) 또는 저장 좌표로 흐름을 옮긴 스냅 — 지연 기준만 있으면
        // 그 기준은 지금 흐름에 사다리를 맞춘 값이라 흐름이 틀려도 그대로 남는다(k9d2: mwmovzmt 3/233 도형 뒤 −130, mwoi74u3 0/1 −2003).
        // 흐름을 옮긴 스냅은 앞이 통 문단일 때만 증언이다 — 표·개체 뒤에서는 그 옛 길의 흐름 끝이 틀려 기준이 함께 어긋난다
        // (tables20_resaved squarefirst-1381 문단 840: 나뉜 표 조각 뒤 흐름 9880 → 스냅 10760, 한/글 9000 — 계획이 스냅 자리에 그려
        // 옛 그리기 9880 보다 880 더 아래, 편집 질의 cursorDiff 1).
        if flow_moved && follows_full_paragraph {
            st.record_vpos_snap_witness(para_idx);
        }
        st.record_vpos_snap_pre_flow(para_idx, pre_snap_flow);
        st.align_flow_to(y);
        st.record_vpos_snapped_flow_start(para_idx, y);
        st.record_rejected_stored_forward_origin(
            hc.rejected_stored_forward_origin
                .map(|source| (para_idx, source)),
        );

        Ok(())
    }
}
