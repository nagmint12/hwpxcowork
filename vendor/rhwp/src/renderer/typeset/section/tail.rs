//! 구역 문단 처리의 absorb_section_tail 단계. 조건·예약·발행 순서를 유지한다.
use crate::renderer::typeset::paragraph::stored_lines::stored_tail_boundary_invalidated_at_current_flow;
use crate::renderer::typeset::{
    hwpunit_to_px, is_para_topbottom_float, is_synthetic_line_seg, para_has_visible_text,
    paragraph_saved_visible_bounds, paragraph_saved_vpos_reset_starts_new_page_after,
    stored_vpos_rewinds, ColumnBreakType, Control, PageItem, Paragraph, ResolvedStyleSet,
    TypesetEngine, TypesetState, LADDER_FIT_EPSILON_PX,
};

// [hwpx-cowork] 한/글 2022에서는 빈 문단도 실제 줄 상자를 차지한다.
// 다음 쪽으로 간 문단의 앞 간격까지 현재 쪽에 들일 필요는 없다.
fn stored_empty_line_fits_current_page(
    st: &TypesetState,
    para_idx: usize,
    para: &Paragraph,
    previous: Option<&Paragraph>,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> bool {
    // [hwpx-cowork] 2026-12-22 ups093: HWP 저장 줄도 같다 — 한/글 2022 줄 기록에서 쪽 끝 빈 문단은 형식과 무관하게 제 줄에 있다(issue8382 문단
    // 270·271: 62760·64920, 엔진은 둘 다 62760 에 접었다).
    if !(st.profile.hwpx_stored_layout() || st.profile.hwp5_stored_pagination_layout())
        || st.wrap_around_cs >= 0
        || !para.text.is_empty() || !para.controls.is_empty()
    {
        return false;
    }
    let [line] = para.line_segs.as_slice() else {
        return false;
    };
    if is_synthetic_line_seg(line) || line.line_height <= 0 {
        return false;
    }
    // [hwpx-cowork] 2026-12-22 ups093: 단·쪽 끝에 들지 않는 빈 문단은 한/글이 앞 문단 줄과 같은 자리에 접어 둔다(issue7826
    // 문단 152·153 둘 다 69325, 177·178 둘 다 69352) — 앞 줄과 같은 자리의 저장 줄은 따로 차지한 자리가 아니다.
    if previous
        .and_then(|para| para.line_segs.last())
        .is_some_and(|seg| {
            // 앞 줄의 줄 간격이 음수라 제 다음 자리가 원래 그곳이면(issue8715 문단 2·3: 1400 − 1400) 접힌 것이 아니다.
            !is_synthetic_line_seg(seg)
                && seg.vertical_pos == line.vertical_pos
                && seg.line_height.saturating_add(seg.line_spacing) != 0
        })
    {
        return false;
    }
    let origin = st.vpos_page_base.unwrap_or(0);
    let top = st.vpos_col_anchor + hwpunit_to_px(line.vertical_pos.saturating_sub(origin), dpi);
    let bottom = top + hwpunit_to_px(line.line_height, dpi);
    // [hwpx-cowork] 2026-12-19 E1: 저장 줄의 vertpos 는 그 문단의 앞 간격 뒤다(한/글 2022 재저장 — 18-2 p813 43140+700=43840,
    // 02-2 p429 66525+500≈67028, 30-2 s1/p96 +800). 앞 간격이 있는 빈 문단은 '흐름 + 앞 간격' 자리에 저장 줄이 있으면 이 쪽에 든다.
    // 종전 비교(흐름 그대로)는 앞 간격 0 일 때만 맞아, 앞 간격 있는 빈 문단을 들지 않는다고 보고 0 높이로 거둬 한/글보다 앞 간격만큼 위에 두었다.
    // 흐름 그대로인 저장 줄(앞 간격을 담지 않은 사다리)은 종전대로 받는다.
    let spacing_before = styles
        .para_styles
        .get(para.para_shape_id as usize)
        .map(|style| style.spacing_before)
        .unwrap_or(0.0)
        .max(0.0);
    // [hwpx-cowork] 2026-12-22 ups093: 앞 통 문단이 쪽 끝 맞춤용으로 트림해 둔 꼬리(마지막 줄 간격)도 흐름의 일부다 — 다음 문단 시작의 스냅이
    // 되돌린다. 빼고 견주면 이어지는 빈 문단이 모두 한자리에 접힌다(2025 편람 문단 159·160: 43010·44930).
    let flows = [st.current_height, st.current_height + st.pending_tail_before(para_idx)];
    // [hwpx-cowork] 2026-12-22 ups093b: 앞 문단의 떠 있는 개체가 흐름 자리를 덮고 있으면(쪽 배치 목록) 줄은 그 띠 아래끝에 선다. 흐름만
    // 보면 띠 아래 빈 줄이 '들지 않는 줄'로 접혀 개체 위에 겹치고, 뒤 개체가 이 쪽에 남는다(한/글 2022 issue5714 구역 1 문단
    // 1005 그림 47085 + 19477 → 1006 빈 줄 66562, 1007 은 다음 쪽).
    let column_top = st.inline_flow_column().y;
    let below_band = st
        .inline_flow_input(st.current_height, true)
        .exclusions
        .into_iter()
        .flat_map(|list| list.line_exclusions())
        .map(|band| {
            (
                hwpunit_to_px(band.vertical.start, dpi) - column_top,
                hwpunit_to_px(band.vertical.end, dpi) - column_top,
            )
        })
        .filter(|(start, end)| *start < st.current_height + hwpunit_to_px(line.line_height, dpi) && *end > st.current_height)
        .map(|(_, end)| end)
        .fold(f64::NEG_INFINITY, f64::max);
    let flows: [f64; 3] = [flows[0], flows[1], below_band];
    let at_flow = flows.iter().any(|flow| {
        (top - flow).abs() <= LADDER_FIT_EPSILON_PX
            || (spacing_before > 0.0 && (top - (flow + spacing_before)).abs() <= LADDER_FIT_EPSILON_PX)
    });
    at_flow && bottom <= st.available_height() + LADDER_FIT_EPSILON_PX
}

/// [hwpx-cowork] 2026-12-22 ups093: 빈 문단의 저장 줄이 지금 흐름 끝에 서 있고 그 시작이 본문 안인가 — 한/글이 이 쪽에 둔 줄이라는 증거다.
pub(in crate::renderer::typeset) fn stored_empty_line_sits_at_flow_end(
    st: &TypesetState,
    para: &Paragraph,
    dpi: f64,
) -> bool {
    let [line] = para.line_segs.as_slice() else {
        return false;
    };
    let top = hwpunit_to_px(
        line.vertical_pos.saturating_sub(st.vpos_page_base.unwrap_or(0)),
        dpi,
    );
    (st.profile.hwpx_stored_layout() || st.profile.hwp5_stored_pagination_layout())
        && !st.profile.session_edited()
        && st.col_count == 1
        && para.text.is_empty()
        && para.controls.is_empty()
        && para.column_type == ColumnBreakType::None
        && !para.stored_text_partition_is_dirty()
        && !is_synthetic_line_seg(line)
        && line.vertical_pos > 0
        && st.current_height > 0.5
        && (top - st.current_height).abs() <= 3.0 * dpi / 7200.0
        && top < st.available_height()
}

impl TypesetEngine {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn absorb_section_tail(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        has_table: bool,
        last_content_para_idx: Option<usize>,
        para_style_break: bool,
        force_page_break: bool,
    ) -> bool {
        match self.absorb_section_tail_with_storage(
            st,
            para_idx,
            para,
            paragraphs,
            styles,
            has_table,
            last_content_para_idx,
            para_style_break,
            force_page_break,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(super) fn absorb_section_tail_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        has_table: bool,
        last_content_para_idx: Option<usize>,
        para_style_break: bool,
        force_page_break: bool,
        storage: &S,
    ) -> Result<bool, S::Error> {
        // 이 단계에서는 이미 확정한 각주 영역의 기존 빈 줄 이월만 준비한다.
        // 새 물리 예약은 뒤의 실제 문단 원점 선택 후 paragraph::flow에서 조회한다.
        st.prepare_saved_empty_run(para_idx, paragraphs, self.dpi, |_| None);
        if st.saved_empty_run_contains(para_idx) {
            // 실제 줄 상자를 fit/이월한다. 저장 reset 앞이라는 이유로
            // 줄의 물리 점유를 감추지 않는다.
            return Ok(false);
        }
        // 이어받기 컷이 이미 다음 쪽을 열었다면 빈 줄도 그 쪽의 점유다.
        // 뒤의 같은 저장 리셋을 앞 쪽 꼬리로 해석해 줄 상자를 숨기지 않는다.
        if para.text.is_empty()
            && para.controls.is_empty()
            && para_idx + 1 < paragraphs.len()
            && st.stored_paragraph_boundary_already_open(paragraphs, para_idx + 1)
        {
            return Ok(false);
        }
        // [Task #359] 단독 항목 페이지 차단:
        // 다음 pi 가 vpos-reset 가드를 발동할 예정이고 현재 pi 가 잔여 공간 부족으로
        // 새 페이지를 시작하면 단독 항목 페이지가 발생.
        //   - 현재 pi 가 빈 문단이면: skip (한컴은 표시하지 않음)
        //   - 현재 pi 가 일반 텍스트이면: fit 안전마진 (10px) 1회 비활성화
        //     (kps-ai pi=317 case: 0.x px 차이로 fit 실패하여 단독 페이지 35 발생)
        // 가드 제외 조건:
        //   - 다음 pi 가 force_page_break (column_type==Page/Section) 인 경우 발동 안 함
        //     (정상 쪽나누기 신호 — 단독 페이지 발생 안 함, hwp-multi-001 회귀 차단)
        let next_will_vpos_reset = if (!st.current_items.is_empty() || !st.pages.is_empty())
            && para_idx + 1 < paragraphs.len()
        {
            let next_para = &paragraphs[para_idx + 1];
            let next_force_break = next_para.column_type == ColumnBreakType::Page
                || next_para.column_type == ColumnBreakType::Section;
            if next_force_break {
                false
            } else {
                // [Task #470] 다단 섹션에서는 nv == 0 → nv < cl 로 완화 (컬럼 헤더 오프셋).
                // 단일 단에서는 partial-table split 회귀 (issue #418) 회피 위해 nv == 0 유지.
                paragraph_saved_vpos_reset_starts_new_page_after(
                    para,
                    next_para,
                    st.col_count,
                    st.profile.hwp3_layout(),
                ) && !stored_tail_boundary_invalidated_at_current_flow(
                    st,
                    paragraphs,
                    para_idx + 1,
                    styles,
                )
            }
        } else {
            false
        };

        // [Task #1725 v2] 현재 일반텍스트 tail 과 새 페이지(vpos-reset) 사이에 빈 문단이 1개
        // 끼어 immediate-next reset 을 놓치는 각주-tail 케이스(국제고속선기준 pi=537/2378).
        // 이 경우도 tail 로 보고 fit 완화 플래그(각주 버퍼/안전마진)만 켠다. 빈 문단 skip
        // 로직(아래 next_will_vpos_reset 분기)에는 영향 없음.
        let tail_before_break_through_empty = !next_will_vpos_reset
            && !st.current_items.is_empty()
            && para_has_visible_text(para)
            && para.controls.is_empty()
            && para_idx + 2 < paragraphs.len()
            && {
                let mid = &paragraphs[para_idx + 1];
                let after = &paragraphs[para_idx + 2];
                mid.text.trim().is_empty()
                    && mid.controls.is_empty()
                    && after.column_type != ColumnBreakType::Page
                    && after.column_type != ColumnBreakType::Section
                    && paragraph_saved_vpos_reset_starts_new_page_after(
                        mid,
                        after,
                        st.col_count,
                        st.profile.hwp3_layout(),
                    )
                    && !stored_tail_boundary_invalidated_at_current_flow(
                        st,
                        paragraphs,
                        para_idx + 2,
                        styles,
                    )
            };
        if tail_before_break_through_empty {
            st.allow_tail_safety_margin_once();
            st.reserve_saved_tail_bounds(paragraph_saved_visible_bounds(para, 0, self.dpi));
        }

        // [Task #1733] 페이지 하단 빈 줄이 다음 vpos-reset 흐름 앞에 1개 이상 끼는 경우.
        // 기존 가드는 "현재 빈 문단 바로 다음이 reset" 인 경우만 흡수한다. 국제고속선기준은
        // 빈 줄 2개 뒤 본문이 새 쪽 상단으로 reset 되는 형태가 있어 단독 꼬리 쪽이 남는다.
        // 빈 줄 뒤 첫 본문이 소유한 경계만 확인한다. 현재 빈 문단이
        // 이미 페이지 하단 vpos 를 가지고 있고, 뒤쪽 저장 flow 가 reset 을 명확히 보일 때만
        // 0-높이로 흡수한다.
        let empty_line_fits = stored_empty_line_fits_current_page(
            st,
            para_idx,
            para,
            para_idx.checked_sub(1).and_then(|i| paragraphs.get(i)),
            styles,
            self.dpi,
        );
        // [hwpx-cowork] 2026-12-22 ups093: 빈 문단 자신의 저장 줄이 앞 문단보다 위로 되감겼으면 저장본에서 이미 다음 쪽 줄이다 — 이 쪽 꼬리로
        // 거두지 않고 다음 쪽에서 자리를 차지한다(issue8842 구역 2 문단 723~729: 앞 문단 65125, 이 줄들은 53737~65257 = 다음 쪽 맨 위로
        // 넘어간 그림(높이 53737) 아래. 한/글도 167쪽 같은 자리).
        let rewound_to_next_page = para_idx.checked_sub(1).and_then(|i| paragraphs.get(i)).is_some_and(|previous| {
            stored_vpos_rewinds(
                previous
                    .line_segs
                    .iter()
                    .rev()
                    .find(|seg| !is_synthetic_line_seg(seg))
                    .map(|seg| seg.vertical_pos),
                para,
            )
        });
        let empty_tail_bridge_to_reset = !next_will_vpos_reset
            && !empty_line_fits
            && !rewound_to_next_page
            && !st.current_items.is_empty()
            && !st
                .current_items
                .iter()
                .any(|item| matches!(item, PageItem::PartialTable { .. }))
            && para.text.is_empty()
            && para.controls.is_empty()
            && para.line_segs.first().is_some_and(|seg| {
                let body_h_hu =
                    crate::renderer::px_to_hwpunit(st.layout.body_area.height, self.dpi);
                !is_synthetic_line_seg(seg) && seg.vertical_pos > body_h_hu * 70 / 100
            })
            && {
                let mut idx = para_idx + 1;
                let mut prev = para;
                let mut found = false;
                // [hwpx-cowork] 2026-11-28 단 K9c: 빈 줄 전진 = 줄 기록의 전진 합(물리 줄마다 한 번).
                let mut empty_advance_hu: i32 = crate::renderer::typeset::line_advance::rows_advance_hu(&para.line_segs);
                while let Some(next_para) = paragraphs.get(idx) {
                    if next_para.text.is_empty() && next_para.controls.is_empty() {
                        empty_advance_hu = empty_advance_hu
                            .saturating_add(crate::renderer::typeset::line_advance::rows_advance_hu(&next_para.line_segs));
                        prev = next_para;
                        idx += 1;
                        continue;
                    }

                    let reset_after_empty_run = paragraph_saved_vpos_reset_starts_new_page_after(
                        prev,
                        next_para,
                        st.col_count,
                        st.profile.hwp3_layout(),
                    );
                    // 글이 있는 문단은 앞 빈 줄의 뒤쪽 경계다. 그 문단 다음의
                    // reset을 앞당겨 적용하면 실제 본문 앞 빈 줄의 점유가 사라진다.
                    found = reset_after_empty_run
                        && !(st.col_count == 1
                            && crate::renderer::pagination::reconsider_synthetic_text_page_break(
                                next_para,
                                &st.current_items,
                                &st.hidden_empty_paras,
                                st.hide_empty_line,
                                st.hidden_line_reflow_active,
                                st.available_height()
                                    - st.current_height
                                    - hwpunit_to_px(empty_advance_hu, self.dpi),
                                self.dpi,
                            ))
                        && !stored_tail_boundary_invalidated_at_current_flow(
                            st, paragraphs, idx, styles,
                        );
                    break;
                }
                found
            };
        if empty_tail_bridge_to_reset {
            st.hide_empty_paragraph_with_storage(para_idx, storage)?;
            st.append_item_with_storage(
                PageItem::FullParagraph {
                    para_index: para_idx,
                },
                storage,
            )?;
            return Ok(true);
        }

        // [hwpx-cowork] 2026-12-22 ups093: 쪽을 꽉 채운 표 끝 조각 바로 아래 빈 문단 — 저장 줄이 지금 흐름 끝에 서 있으면 줄 상자가 본문을 넘어도
        // 한/글은 이 쪽에 둔다(보이는 것이 없어 아래로 넘친다). 새 쪽을 열지 않고 높이 없이 둔다(2025 편람 구역 10 문단 5).
        if !empty_line_fits
            && matches!(st.current_items.last(), Some(PageItem::PartialTable { .. }))
            && stored_empty_line_sits_at_flow_end(st, para, self.dpi)
            && para.line_segs.first().is_some_and(|line| {
                // 줄이 본문 안에 다 들면 보통 빈 줄이다 — 높이를 그대로 차지한다(issue6854 별표13 문단 5, issue5679 문단 109).
                st.current_height + hwpunit_to_px(line.line_height, self.dpi)
                    > st.available_height() + LADDER_FIT_EPSILON_PX
            })
        {
            st.hide_empty_paragraph_with_storage(para_idx, storage)?;
            st.append_item_with_storage(
                PageItem::FullParagraph {
                    para_index: para_idx,
                },
                storage,
            )?;
            return Ok(true);
        }

        // [#7288] **앞 프레임에 속한 빈 문단이 새 프레임의 첫 줄을 밀지 않는다.**
        //
        // 저장 사다리가 다음 문단에서 되감기면 그 자리가 새 프레임의 시작이고, 이
        // 빈 문단의 저장 vpos 는 **막 떠난 프레임**의 좌표다. 그런데도 여기서 줄
        // 상자를 주면 새 프레임의 모든 줄이 한 줄씩 밀린다.
        //
        // 증거는 문서가 준다 — `#6900` 과 같은 판별로, **다음 문단의 저장 vpos 가
        // 지금 조판 위치와 정확히 일치**할 때만 거둔다. 그 일치는 사다리가 이 자리를
        // 이미 다음 문단에게 줬다는 뜻이다. 좌표계가 다른 경로(다단·zone 오프셋)는
        // 값이 어긋나 스스로 비켜 간다.
        //
        // 실측 — `samples/task1725/text_footnote_tail_overpagination.hwp` 63쪽,
        // 7x7 «나누지 않음» 표가 통째로 이 쪽에 온 뒤(본문 top 75.6px):
        //
        // ```text
        //   pi=1372 빈 문단  저장 vpos 73300 -> 977.3px  (앞 프레임 바닥)
        //   pi=1373 빈 문단  저장 vpos 19720 -> 262.9px  = 지금 조판 위치
        //   pi=1374 "주) ..."  저장 vpos 21640 -> 288.5px = 한컴 PDF 363.9 - 75.6
        // ```
        //
        // 종전에는 pi=1372 가 25.6px 를 먹어 그 쪽의 마지막 줄이 본문을 12.2px
        // 넘었다. 거둔 뒤 pi=1374 가 사다리·한컴 PDF 와 같은 자리에 선다.
        let stale_frame_empty_absorbed = !st.current_items.is_empty()
            && (st.profile.hwp5_stored_pagination_layout() || st.profile.hwpx_stored_layout())
            && para.text.is_empty()
            && para.controls.is_empty()
            && !stored_tail_boundary_invalidated_at_current_flow(
                st,
                paragraphs,
                para_idx + 1,
                styles,
            )
            && paragraphs.get(para_idx + 1).is_some_and(|next_para| {
                stored_vpos_rewinds(
                    para.line_segs
                        .iter()
                        .find(|seg| !is_synthetic_line_seg(seg))
                        .map(|seg| seg.vertical_pos),
                    next_para,
                ) && next_para
                    .line_segs
                    .iter()
                    .find(|seg| !is_synthetic_line_seg(seg))
                    .is_some_and(|next_first| {
                        (hwpunit_to_px(next_first.vertical_pos, self.dpi) - st.current_height).abs()
                            <= 0.5
                    })
            });
        if stale_frame_empty_absorbed {
            st.hide_empty_paragraph_with_storage(para_idx, storage)?;
            st.append_item_with_storage(
                PageItem::FullParagraph {
                    para_index: para_idx,
                },
                storage,
            )?;
            return Ok(true);
        }

        if next_will_vpos_reset {
            // [Task #362] 빈 paragraph 가 표/도형/그림 컨트롤을 포함하면 skip 안 함
            // (kps-ai pi=778 case: 빈 텍스트 + 3x3 wrap=Square 표를 가진 paragraph 가
            //  잘못 skip 되어 표 누락).
            let is_empty_no_ctrl = para.text.is_empty() && para.controls.is_empty();
            if is_empty_no_ctrl {
                if empty_line_fits {
                    return Ok(false);
                }
                // 페이지 하단 vpos 를 가진 빈 문단이 다음 vpos=0 본문을 잇는 경우.
                // fit 가능으로 emit 하더라도 뒤쪽 overflow 방어에서 빈 문단 단독 페이지로
                // 이동할 수 있으므로, fit 판정 전에 0-높이로 흡수한다.
                let page_bottom_empty_reset_bridge = para.line_segs.first().is_some_and(|seg| {
                    let body_h_hu =
                        crate::renderer::px_to_hwpunit(st.layout.body_area.height, self.dpi);
                    seg.vertical_pos > body_h_hu * 70 / 100
                });
                // [hwpx-cowork] 2026-12-22 ups093: 앞 문단의 자리차지 표가 다음 쪽으로 밀려 있고 이 빈 문단의 저장 줄이 그 앞 문단 줄보다 위로
                // 되감겼으면, 이 줄은 밀린 표 **아래**(다음 쪽)에 있다 — 떠나는 쪽 바닥에 0 높이로 흡수하지 않고 보통 흐름에 맡긴다(줄이 이 쪽에
                // 안 들어가 쪽을 넘기면 밀린 표가 먼저 놓인다). 한/글 2022 줄 기록 issue8596 정책위원회 안건 문단 107·108: 107 줄 7쪽 64384,
                // 그 표 8쪽 141(높이 63720), 108 줄 8쪽 64002 = 141 + 63720 + 141. 종전 엔진은 7쪽에 흡수해 뒤 표가 둘로 나뉘고 한 쪽이 늘었다.
                let line_follows_deferred_table = para_idx > 0
                    && st.table_of_para_awaits_next_page(para_idx - 1)
                    && para_idx.checked_sub(1).and_then(|index| paragraphs.get(index)).is_some_and(|host| {
                        host.line_segs
                            .last()
                            .zip(para.line_segs.first())
                            .is_some_and(|(before, own)| {
                                !is_synthetic_line_seg(before)
                                    && !is_synthetic_line_seg(own)
                                    && (own.vertical_pos < before.vertical_pos
                                        || host.controls.iter().any(|control| {
                                            // 새 쪽 맨 위에 놓인 표의 바깥 아래끝 = 이 줄(같은 문서 문단 113: 64963 = 141 + 64681 + 141).
                                            matches!(control, Control::Table(table)
                                                if !table.common.treat_as_char
                                                    && i64::from(own.vertical_pos)
                                                        == i64::from(table.common.height)
                                                            + i64::from(table.outer_margin_top)
                                                            + i64::from(table.outer_margin_bottom))
                                        }))
                            })
                    });
                if line_follows_deferred_table {
                    return Ok(false);
                }
                if page_bottom_empty_reset_bridge {
                    st.hide_empty_paragraph_with_storage(para_idx, storage)?;
                    if !st.current_items.is_empty() {
                        st.append_item_with_storage(
                            PageItem::FullParagraph {
                                para_index: para_idx,
                            },
                            storage,
                        )?;
                    }
                    return Ok(true);
                }

                // [#1648] 빈 문단이 현재 페이지에 들어가면 정상 배치한다(한글 동작 —
                //   페이지 하단에 빈 줄 1개). 들어가지 않을 때만 skip 하여 단독 빈 페이지를
                //   차단한다. 종전엔 fit 무검사로 fit 하는 빈 문단까지 드롭하여, 페이지를
                //   채운 TAC 표 직후의 빈 문단이 누락되고 페이지↔PI 가 한글과 어긋났다
                //   (#1643 rhwp_pNone).
                //
                // 1) height fit: 합산 current_height 기준 (종전 #1648 판정).
                // [hwpx-cowork] 2026-11-28 단 K9c: 첫 줄 전진 = 줄 기록.
                let empty_h_px = crate::renderer::typeset::line_advance::first_line_advance_hu(&para.line_segs)
                    .map(|advance| hwpunit_to_px(advance, self.dpi))
                    .unwrap_or(0.0);
                let height_fits = empty_h_px <= st.available_height() - st.current_height;

                // 2) [#1659] vpos fit: 합산 height 는 음수 줄간격 문단에서 실제 vpos 진행을
                //   과소평가 → 페이지 하단 빈 문단을 height fit 으로 오판 emit 하지만 placement
                //   (아래 vpos overflow 가드, ~L2300)는 vpos overflow 로 새 페이지에 단독 배치
                //   → 단독 빈 페이지 +1 회귀(synam-001 35→36). placement(L2333/L2339)와 동일한
                //   page_top_vpos 기준 vpos 판정을 AND 로 더해, height·vpos 둘 다 fit 일 때만
                //   emit. placement 가 height 기반인 다단/wrap 에선 vpos 판정을 생략(true).
                let vpos_fits = if st.col_count == 1 && st.wrap_around_cs < 0 {
                    // 페이지 첫 실 item 의 top vpos. PartialParagraph continuation 은 원
                    //   문단의 첫 줄이 아니라 fragment 시작 줄(start_line)의 vpos 가 페이지
                    //   상단이다 → line_segs[start_line] 사용. 줄 기준 vpos 가 없는 항목
                    //   (PartialTable continuation)은 None 으로 두어 vpos 판정을 보류(height
                    //   fit 에 위임) — 잘못된 baseline 으로 skip/emit 오판 방지(#1659 리뷰).
                    let page_top_vpos =
                        st.current_items
                            .iter()
                            .find(|item| !matches!(item, PageItem::EndnoteSeparator { .. }))
                            .and_then(|item| match item {
                                PageItem::FullParagraph { para_index }
                                | PageItem::Table { para_index, .. }
                                | PageItem::Shape { para_index, .. } => paragraphs
                                    .get(*para_index)
                                    .and_then(|p| p.line_segs.first())
                                    .map(|s| s.vertical_pos),
                                PageItem::PartialParagraph {
                                    para_index,
                                    start_line,
                                    ..
                                } => paragraphs
                                    .get(*para_index)
                                    .and_then(|p| p.line_segs.get(*start_line))
                                    .map(|s| s.vertical_pos),
                                // 줄 기준 vpos 없음 → 판정 보류.
                                PageItem::PartialTable { .. }
                                | PageItem::EndnoteSeparator { .. } => None,
                            });
                    match (para.line_segs.last(), page_top_vpos) {
                        (Some(last_seg), Some(top)) => {
                            let body_h_hu = crate::renderer::px_to_hwpunit(
                                st.layout.body_area.height,
                                self.dpi,
                            );
                            let vpos_end =
                                last_seg.vertical_pos.saturating_add(last_seg.line_height);
                            vpos_end <= top + body_h_hu + 283
                        }
                        // vpos 판정 불가 → 제약 없음(height fit 에 위임).
                        _ => true,
                    }
                } else {
                    true
                };

                if !(height_fits && vpos_fits) {
                    // [#1706] 빈 문단이 현재 페이지에 안 들어감.
                    // 종전엔 통째로 drop(continue) → 문단이 모델에서 사라져 한글 대비
                    // 문단→페이지 매핑이 어긋났다(rhwp_pNone; 대형 TAC 표가 페이지를 채운
                    // 직후의 빈 문단). 한글은 이 빈 문단을 현재 페이지 하단의 빈 줄 1개로 유지.
                    // → drop 대신 현재 페이지에 0-높이로 흡수 기록(hide_empty_line 와 동일
                    //   시멘틱). 페이지를 advance 하지 않으므로 단독 빈 페이지 회귀(synam-001
                    //   등)는 발생하지 않는다.
                    st.hide_empty_paragraph_with_storage(para_idx, storage)?;
                    st.append_item_with_storage(
                        PageItem::FullParagraph {
                            para_index: para_idx,
                        },
                        storage,
                    )?;
                    return Ok(true);
                }
                // height·vpos 둘 다 fit → 정상 emit (아래로 진행)
            } else {
                // 일반 텍스트 또는 컨트롤 보유: 안전마진 1회 비활성화 (단독 텍스트 페이지 차단)
                st.allow_tail_safety_margin_once();
                // [Task #1725 v2] 각주 없이 페이지가 수 px over-fill 되어 tail 이 밀리는 경우도
                // 한글은 저장 tail의 본문 하단 좌표를 유지한다. 다음 fit에서 실제
                // 저장 bottom까지의 차이만 허용하도록 bounds를 전달한다.
                st.reserve_saved_tail_bounds(paragraph_saved_visible_bounds(para, 0, self.dpi));
            }
        } else if !st.current_items.is_empty() && para_idx + 1 < paragraphs.len() {
            // [Task #967] 빈 paragraph 직후 force page break (쪽나누기) case 가드:
            // 빈 paragraph 가 현재 page 잔여 공간 초과 시 별도 page 분기 →
            // +1 page inflate 회귀 (sample18.hwp 의 pi=27, pi=164).
            // 한컴은 빈 paragraph 를 trailing overflow 로 흡수 + 쪽나누기로 새 page 시작.
            // next_will_vpos_reset 가드는 next_force_break 인 경우 발동 안 함
            // (hwp-multi-001 회귀 차단). 본 추가 가드는 빈 paragraph + 다음 쪽나누기
            // case 중에서 **현재 page 잔여 공간 부족 (overflow) 시에만** skip — 빈
            // paragraph 가 page 에 fit 하면 정상 emit (aift.hwp 의 18 case 회귀 방지).
            let next_para = &paragraphs[para_idx + 1];
            let next_force_break = next_para.column_type == ColumnBreakType::Page
                || next_para.column_type == ColumnBreakType::Section;
            let is_curr_empty = para.text.is_empty() && para.controls.is_empty();
            // [#7429] 흡수는 **문서가 적어 둔 배치**일 때만 한다.
            //
            // 이 가드(#967)는 빈 문단이 잔여에 안 들어가면 쪽을 넘기지 않고 현재 쪽 하단에
            // 0-높이로 거둔다. 그런데 한/글은 그러지 않는다 — 합성 실험
            // (`samples/issue7429/inkless_tail_synthetic`, 한 줄 문단 39개 + 빈 문단 + 쪽 나누기를
            // 블록 14개로 두고 첫 문단 글자 크기로 넘침을 100 HWPUNIT 씩 조절)에서 한/글은 빈
            // 문단 줄이 **온전히** 들어갈 때만(넘침 −0.4 HWPUNIT) 그 쪽에 두고, +100 HWPUNIT
            // (1.3px)만 넘쳐도 다음 쪽으로 넘겨 쪽번호만 남은 빈 쪽을 만든다. 80168 152쪽도
            // 같다(넘침 +7.9px → 한/글 빈 쪽 153).
            //
            // `#967` 의 근거 문서(sample18.hwp pi=27·164)는 저장 사다리가 있는 native HWP5 다 —
            // 그 문서에서는 빈 문단의 자리를 파일이 적어 두었고, 흡수는 그 기록을 따르는 일이다.
            // 사다리가 없어 우리가 합성한 줄에는 그 근거가 없으므로, 추정으로 쪽 경계를 옮기지
            // 않는다. `4859b3b0f`(#7429)가 고친 `tail_overflow_candidate` 는 이 가드가 먼저
            // 결론을 내려 닿지 못했다.
            // [hwpx-cowork] 2026-12-19 E1: 파일이 적어 둔 배치가 '다음 쪽'이면 흡수하지 않는다 — 빈 문단의 저장 줄이 앞 문단의
            // 저장 줄에서 되감기면(쪽 위로 다시 시작) 그 문단은 저장 사다리상 새 쪽의 첫 줄이다. 한/글 2022 재저장(18-2 p19:
            // 앞 문단 vpos 54994 → 이 빈 문단 vpos 500 = 앞 간격, 다음 문단 쪽 나누기)도 그 빈 줄만 든 쪽을 만든다 — 흡수하면
            // 한 쪽이 모자라 뒤 392문단이 한 쪽씩 앞당겨졌다. 저장 줄이 없는 길(위 #7429)과 같은 결론이 된다.
            let empty_tail_recorded_on_next_page = para_idx > 0
                && stored_vpos_rewinds(
                    paragraphs[para_idx - 1]
                        .line_segs
                        .iter()
                        .rev()
                        .find(|seg| !is_synthetic_line_seg(seg))
                        .map(|seg| seg.vertical_pos),
                    para,
                );
            let empty_tail_placement_is_stored =
                para.line_segs.iter().any(|seg| !is_synthetic_line_seg(seg))
                    && !empty_tail_recorded_on_next_page;
            if next_force_break && is_curr_empty && empty_tail_placement_is_stored {
                // empty paragraph 의 예상 height = first line_seg 의 lh + ls
                // [hwpx-cowork] 2026-11-28 단 K9c: 첫 줄 전진 = 줄 기록.
                let empty_h_px = crate::renderer::typeset::line_advance::first_line_advance_hu(&para.line_segs)
                    .map(|advance| hwpunit_to_px(advance, self.dpi))
                    .unwrap_or(0.0);
                let avail = st.available_height() - st.current_height;
                if empty_h_px > avail {
                    // [#1706] 빈 paragraph 가 fit 안 됨.
                    // 종전엔 drop(continue) → 문단이 모델에서 사라져 한글 대비 매핑이
                    // 어긋났다(rhwp_pNone). 한컴은 이 빈 문단을 현재 page 하단의 빈 줄로
                    // 흡수(위 주석)하므로, drop 대신 현재 페이지에 0-높이로 흡수 기록한다.
                    // 페이지를 advance 하지 않으므로 단독 page 회귀(sample18 등)는 없다.
                    st.hide_empty_paragraph_with_storage(para_idx, storage)?;
                    st.append_item_with_storage(
                        PageItem::FullParagraph {
                            para_index: para_idx,
                        },
                        storage,
                    )?;
                    return Ok(true);
                }
                // fit 가능 — 정상 emit (기존 동작)
            }
        }

        // co-anchored 자리차지 표가 페이지를 가득 채운 뒤(위 orphan 가드로 통째 이월된
        // 표 등) 오는, 문서 말미의 trailing 빈 문단(텍스트·컨트롤 없음, 뒤에 가시 콘텐츠
        // 없음)이 현재 page 잔여 공간을 초과하면 새 page 를 만들지 않고 skip 한다. 한컴은
        // page 를 채운 자리차지 표 뒤의 빈 문단을 trailing overflow 로 흡수하고 빈 page 를
        // 추가하지 않는다(검증점검표: 결재+점검표 표 뒤 빈 문단 2개로 빈 3쪽이 생기던 회귀).
        // 단독 anchored 표·일반 문단 흐름의 trailing 빈 줄은 정상 페이지네이션을 유지해야
        // 하므로, page 마지막 항목이 co-anchored 자리차지 표일 때로 한정한다(orphan 가드와
        // 동일 신호). 명시적 쪽나누기가 걸린 빈 문단은 사용자 의도이므로 제외한다.
        let last_item_is_coanchored_float_table = match st.current_items.last() {
            Some(PageItem::Table {
                para_index: tpi,
                control_index: tci,
            })
            | Some(PageItem::PartialTable {
                para_index: tpi,
                control_index: tci,
                ..
            }) => paragraphs.get(*tpi).is_some_and(|hp| {
                let this_is_float = hp.controls.get(*tci).is_some_and(
                    |c| matches!(c, Control::Table(t) if is_para_topbottom_float(&t.common)),
                );
                let has_preceding_float =
                    hp.controls.iter().take(*tci).any(
                        |c| matches!(c, Control::Table(t) if is_para_topbottom_float(&t.common)),
                    );
                this_is_float && has_preceding_float
            }),
            _ => false,
        };
        let is_trailing_empty = para.text.is_empty()
            && para.controls.is_empty()
            && last_content_para_idx.is_some_and(|lc| para_idx > lc)
            && last_item_is_coanchored_float_table
            && !force_page_break
            && !para_style_break;
        if is_trailing_empty {
            // [hwpx-cowork] 2026-11-28 단 K9c: 첫 줄 전진 = 줄 기록.
            let empty_h_px = crate::renderer::typeset::line_advance::first_line_advance_hu(&para.line_segs)
                .map(|advance| hwpunit_to_px(advance, self.dpi))
                .unwrap_or(0.0);
            let avail = st.available_height() - st.current_height;
            if empty_h_px > avail {
                return Ok(true);
            }
        }

        // [#1955] 글뒤로/글앞으로 표 직후의 빈 후행 문단 흡수.
        // 이 wrap 은 본문 플로우를 소비하지 않아야 하나(한글 시멘틱) 현재
        // 페이지네이션은 fragment 로 플로우를 소비하므로, 최소한 빈 후행 문단은
        // anchor 첫 fragment 단에 소급 기록하여 pi-page 정합을 복원한다.
        // (조례 [별표] 서식: 표 끝 쪽으로 밀리던 후행 빈 문단 — pi 9쪽 이탈)
        if let Some(anchor_pi) = st.behind_float_table_para {
            if !has_table {
                let is_empty_para = para
                    .text
                    .chars()
                    .all(|ch| ch.is_whitespace() || ch == '\r' || ch == '\n')
                    && para.controls.is_empty();
                if is_empty_para {
                    // 표 fragment 가 지연 flush 라 지금은 anchor 단을 특정할 수
                    // 없다 — 보류 목록에 넣고 페이지 확정 후 일괄 부착.
                    st.defer_behind_wrap_absorption(crate::renderer::pagination::WrapAroundPara {
                        para_index: para_idx,
                        table_para_index: anchor_pi,
                        has_text: false,
                        start_line: 0,
                        end_line: usize::MAX,
                    });
                    return Ok(true);
                }
                st.finish_behind_float_absorption();
            } else {
                st.finish_behind_float_absorption();
            }
        }

        Ok(false)
    }
}
