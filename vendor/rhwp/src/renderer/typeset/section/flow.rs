//! 구역 문단 처리의 place_paragraph_flow 단계. 조건·예약·발행 순서를 유지한다.
use crate::renderer::typeset::{
    hwpunit_to_px, is_synthetic_line_seg, native_hwp5_first_footnote_overlap_break_line, notes,
    original_hwpx_tac_filled_page_keeps_short_trail, ComposedParagraph,
    Control, Issue2424TypesetProfile, MeasuredTable, PageBandRecord, PageBandVerdict, PageDef, PageItem,
    Paragraph, ResolvedStyleSet, TypesetEngine, TypesetState,
};
impl TypesetEngine {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn place_paragraph_flow_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        measured_tables: &[MeasuredTable],
        page_def: &PageDef,
        has_table: bool,
        note_marker: bool,
        issue2424_ts_enabled: bool,
        issue2424_prof: &mut Issue2424TypesetProfile,
        storage: &S,
    ) -> Result<Option<notes::footnotes::boundary::NativeHwp5FootnoteBreak>, S::Error> {
        let issue2424_branch_started = issue2424_ts_enabled.then(std::time::Instant::now);
        let mut native_hwp5_footnote_break = None;
        if !has_table {
            // --- 핵심: format → fits → place/split ---
            let col_w = st
                .layout
                .column_areas
                .get(st.current_column as usize)
                .map(|a| a.width)
                .unwrap_or(st.layout.body_area.width);
            // [hwpx-cowork] 2026-11-27 줄 조각/: HWP5 저장 쪽 나눔 NO_LS 문단의 합성 어울림 앵커(그림 오프셋·폭으로 왼쪽
            // 조각을 따로 추정하고 남는 폭이 단 폭 25% 이상일 때만 등록)는 지웠다 — 줄 조각은 놓인 개체의 차지 상자를 쪽 배치 목록
            //
            // `line.wrap.synthetic_column` 넘김 0건(31,002문서).
            // [#6175] devel 의 known-square-band 인자를 그대로 전달한다.
            self.format_next_stored_vpos.set(
                paragraphs
                    .get(para_idx + 1)
                    .and_then(|next| next.line_segs.first())
                    .filter(|line| !is_synthetic_line_seg(line))
                    .map(|line| line.vertical_pos),
            );
            let formatted = self.format_paragraph_with_known_square_band_with_storage(
                para,
                composed.get(para_idx),
                styles,
                Some(col_w),
                st.wrap_around_derived_band
                    || st.current_column_wrap_anchors.contains_key(&para_idx),
                storage,
            );
            self.format_next_stored_vpos.set(None);
            let mut formatted = formatted?;
            //
            //. 문단 차례대로 판정해
            //   그대로 → 띠를 이 단에 먼저 넣는다(앵커 줄부터 띠를 피함). 종전에는 문단을 다 놓은 뒤 앞 문단 시작을 밀었다.
            //
            //           쪽이면 종전 길(개체를 놓을 때 앞 문단 시작을 미는 근사)로 남는다.
            //
            //   넘김 → 개체만 다음 쪽 — 개체를 놓는 자리(`late_page_band_next_page_placement`)가 넘긴다.
            // 앵커 줄 아래끝 B 는 이 문단의 첫 줄(앞 간격 + 줄 높이 + 줄 뒤 간격). 판정 갈래·실측은 `page_band_verdict` 주석.
            if formatted.line_count() > 0 {
                // 쪽 기준 띠 표는 측정 높이로 차지 상자를 낸다.
                // [hwpx-cowork] 2026-12-21 ups093 task2279: 1×1 틀은 펼친 자식 높이를 틀로 다시 감싼 높이(`page_band_table_height_px`).
                let band_table_height = crate::renderer::float_placement::page_band_table(para).and_then(|table| {
                    measured_tables
                        .iter()
                        .find(|mt| mt.para_index == para_idx && mt.control_index == 0)
                        .map(|mt| crate::renderer::float_placement::page_band_table_height_px(table, mt, self.dpi, styles))
                });
                let first_line_lead = formatted.spacing_before + formatted.line_advances_sum(0..1);
                // [hwpx-cowork] 2026-12-22 ups093: 앵커 줄이 이 쪽에 들지 않으면 문단째 다음 쪽으로 가고, 쪽·종이 기준 자리차지 그림의 띠도 그 쪽에서
                // 정해진다. 넘기기 전 쪽에서 판정하면 새 쪽에 띠가 없어 앵커 줄과 뒤 글이 그림 위에 겹쳤다. 한/글 2022 실측 제주
                // 관광교육 계획 문단 3244: 앞 쪽 끝 64172 에서 넘어가 그림 764..57964, 앵커 줄 57964, 다음 줄 59884.
                let anchors_page_band = para.controls.iter().any(|control| {
                    let common = match control {
                        Control::Picture(picture) => &picture.common,
                        Control::Shape(shape) => shape.common(),
                        Control::Equation(equation) => &equation.common,
                        _ => return false,
                    };
                    !common.treat_as_char
                        && common.text_wrap == crate::model::shape::TextWrap::TopAndBottom
                        && matches!(
                            common.vert_rel_to,
                            crate::model::shape::VertRelTo::Page | crate::model::shape::VertRelTo::Paper
                        )
                });
                let first_line_bottom = st.current_height
                    + formatted.spacing_before
                    + formatted.line_heights.first().copied().unwrap_or(0.0);
                if anchors_page_band
                    && st.col_count == 1
                    && !st.current_items.is_empty()
                    && first_line_bottom > st.available_height() + 4.0
                {
                    st.advance_column_or_new_page_with_storage(storage)?;
                }
                self.judge_page_bands_with_storage(
                    st,
                    para_idx,
                    para,
                    Some(first_line_lead),
                    band_table_height,
                    false,
                    paragraphs,
                    storage,
                )?;
                self.judge_para_object_anchor_break_with_storage(
                    st,
                    para_idx,
                    para,
                    paragraphs.get(para_idx + 1),
                    &formatted,
                    styles,
                    storage,
                )?;
            }
            // HWP5 컨테이너는 파서의 raw 출처 봉인으로 편집 여부를 확인할 수 있다.
            // HWPX/원본 HWP3는 같은 출처 봉인이 없으므로 이 저장 증언 경로에 넣지 않는다.
            // 편집 중 복제한 줄을 정상 저장 원점으로 믿지 않고 기존 소유자에 남긴다.
            // [hwpx-cowork] 2026-12-13: 한/글이 저장한 HWPX 도 같은 증언을 읽는다 — 빈 어울림 그림 host 의 저장 줄(1100 + 880)과 다음 문단의
            // 저장 원점(+1980)이 맞으면 그 줄은 흐름을 차지한다(옛 Task #901 '어울림 host 의 빈 줄 = 높이 0' 이 뒤 글을 host 줄에 겹쳤다).
            // 한/글 2022 재저장본 pagesplit body(쪽 맨 위 host 0 · 뒤 글 1980) · column C117(19800 · 21780) · C121(49500 · 51480) ·
            // C122(50330 · 52310) — 같은 생성본(A)의 한/글 기준값과 같다. 판정은 이 함수의 저장 줄·다음 원점 검사 그대로(편집으로 낡은 줄은 받지 않음).
            if let Some(plan) = ((st.profile.hwp5_container() || st.profile.hwpx_stored_layout())
                && !st.profile.session_edited())
                .then(|| paragraphs.get(para_idx + 1))
                .flatten()
                .and_then(|next| {
                    crate::renderer::inline_flow::plan_stored_empty_square_host(
                        para, next, styles, self.dpi,
                    )
                })
            {
                formatted.use_square_host_plan(plan, self.dpi);
            }
            native_hwp5_footnote_break =
                native_hwp5_first_footnote_overlap_break_line(&st, para, &formatted, self.dpi);
            let is_last_in_section = para_idx + 1 == paragraphs.len();
            // [Task #1027 Stage D] fit 직전 vpos 스냅으로 누적 drift 제거 (렌더러 정합).
            self.vpos_snap_current_height_with_storage(
                st,
                para_idx,
                paragraphs,
                composed,
                styles,
                formatted.spacing_before,
                storage,
            )?;
            // 단 첫 줄이 완전한 자리차지 상자 뒤에 저장됐으면, 상자와 줄의
            // 닫힌 경계가 쪽 축 0을 인증한다. 그 줄의 양수 vpos를 쪽 원점으로
            // 빼면 뒤 본문이 올라가고 문단 내부의 다음 쪽 reset도 사라진다.
            let opening_float_line = (st.col_count == 1
                && st.current_items.is_empty()
                && !st.profile.session_edited()
                && (st.profile.hwp5_stored_pagination_layout() || st.profile.hwpx_stored_layout()))
            .then(|| {
                let body = &st.layout.body_area;
                let paper = crate::renderer::page_layout::LayoutRect {
                    x: 0.0,
                    y: 0.0,
                    width: st.layout.page_width,
                    height: st.layout.page_height,
                };
                let frame = crate::renderer::float_placement::ObjectPlacementFrame {
                    container: body,
                    column: body,
                    body,
                    paper: &paper,
                    paragraph_y: body.y,
                    alignment: crate::model::style::Alignment::Left,
                    dpi: self.dpi,
                    // 쪽·종이 기준 자리차지 띠만 본다(vertical_offset 의 문단 기준 갈래 밖).
                    extend_vert_limit: false,
                };
                frame.stored_topbottom_host_line_origin(para)
            })
            .flatten()
            .filter(|origin| {
                *origin >= formatted.spacing_before
                    && *origin + formatted.total_height - formatted.spacing_before
                        <= st.available_height()
            });
            let opening_page = (st.pages.len(), st.current_column);
            if let Some(origin) = opening_float_line {
                st.align_flow_to(origin - formatted.spacing_before);
                st.record_vpos_page_origin(Some(0));
                st.record_vpos_lazy_origin(None);
                st.record_vpos_column_anchor(0.0);
                st.record_stored_column_origin(Some((0, 0.0)));
                st.record_vpos_origin_provenance(true);
            }
            if let Some(crate::model::control::Control::Table(prev_table)) =
                st.current_items.last().and_then(|item| match item {
                    PageItem::Table {
                        para_index,
                        control_index,
                    } => paragraphs
                        .get(*para_index)
                        .and_then(|p| p.controls.get(*control_index)),
                    _ => None,
                })
            {
                // [hwpx-cowork] 2026-11-28 단 K9c: 다음 문단 높이 = 줄 기록의 전진 합(물리 줄마다 한 번).
                let next_h = paragraphs
                    .get(para_idx + 1)
                    .map(|next| crate::renderer::typeset::line_advance::rows_advance_px(&next.line_segs, self.dpi));
                let remaining = st.available_height() - st.current_height;
                let table_h = hwpunit_to_px(prev_table.common.height as i32, self.dpi);
                if original_hwpx_tac_filled_page_keeps_short_trail(
                    !st.profile.hwp5_stored_pagination_layout(),
                    prev_table,
                    table_h,
                    st.layout.body_area.height,
                    remaining,
                    formatted.height_for_fit.max(formatted.total_height),
                    next_h.unwrap_or(0.0),
                ) {
                    st.advance_column_or_new_page_with_storage(storage)?;
                }
            }
            // [hwpx-cowork] 2026-11-27 G2: 다음 쪽(단) 표 대기열이 있을 때 이 문단 첫 줄이
            // 현재 단/쪽에 안 들어가면 먼저 단/쪽을 넘기고 대기열 표 조각을 첫 줄보다 먼저
            // 놓는다(한/글 2022 실측 C1 자연 넘침: 조각 1 옆에 뒤문단 이어짐).
            if st.has_queued_table_continuations() && !st.current_items.is_empty() {
                let first_line_need = formatted.spacing_before
                    + formatted
                        .line_heights
                        .first()
                        .copied()
                        .unwrap_or(formatted.height_for_fit);
                let mut overflow_drain_guard = 0usize;
                while st.has_queued_table_continuations()
                    && !st.current_items.is_empty()
                    && st.current_height + first_line_need > st.available_height() + 0.5
                    && overflow_drain_guard < 128
                {
                    overflow_drain_guard += 1;
                    st.advance_column_or_new_page_with_storage(storage)?;
                    self.drain_fill_column_entry_queue_parts(
                        st,
                        paragraphs,
                        composed,
                        styles,
                        measured_tables,
                    );
                }
            }
            if !self.typeset_inline_flow_with_storage(
                st,
                para_idx,
                para,
                styles,
                measured_tables,
                paragraphs, // [hwpx-cowork] 2026-11-28 줄 조각 K9d sk20: 수용한 문단의 흐름 전진이 읽음
                // [hwpx-cowork] 2026-11-26 R6C: 구역 줄 격자(구역 줄 격자 공급 입력) — 인라인 흐름 줄도 줄 간격·격자 셈 칸으로.
                super::super::paragraph::grid::paragraphs_line_grid(paragraphs),
                storage,
            )? {
                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — column.section.paragraph_flow
                st.trace_fallback(para_idx, "column.section.paragraph_flow");
                use crate::renderer::typeset::paragraph::flow::{self, ParagraphFlowInput};
                flow::place_with_note_marker(
                    st,
                    ParagraphFlowInput { para_idx, para, fmt: &formatted, paragraphs, styles, is_last_in_section },
                    self,
                    note_marker,
                    storage,
                )?;
            }
            if let Some(origin) = opening_float_line.filter(|_| {
                opening_page == (st.pages.len(), st.current_column)
                    && matches!(st.current_items.first(), Some(PageItem::FullParagraph { para_index })
                        if *para_index == para_idx)
            }) {
                // 실제 fit이 수용한 같은 원점·끝을 paint에도 전달한다.
                st.record_paragraph_origin_with_storage(crate::renderer::pagination::ParagraphOrigin {
                    paragraph_index: para_idx,
                    spacing_before: formatted.spacing_before,
                    source_vpos_base: 0,
                    flow_start: origin - formatted.spacing_before,
                    flow_end: st.current_height,
                }, storage)?;
            }
            if let Some(mut plan) = formatted
                .square_host_plan
                .clone()
                .filter(|plan| plan.stored_empty_host)
            {
                // fit 후 실제 같은 단에 수용한 전체 줄 결과만 게시한다.
                // 이월·숨김·분할 경로를 소유했다고 추정하지 않는다.
                if !st.hidden_empty_paras.contains(&para_idx) && st.current_items.iter().any(|item| {
                    matches!(item, PageItem::FullParagraph { para_index } if *para_index == para_idx)
                }) {
                    let origin = st.current_height - (plan.end - plan.start);
                    plan.relative_to(0.0, -origin);
                    st.record_square_host_flow(para_idx, para, plan);
                }
            }
            // HWPX가 수식 인라인 개체를 포함한 문단의 line_seg 높이를 실제
            // 조판보다 작게 저장하는 경우, 다음 문단의 양수 VPOS가 같은 물리
            // 쪽의 정확한 흐름 끝을 가리킨다. 일반 문단과 표에는 적용하지 않고,
            // 수식 전용 host가 같은 본문 영역의 다음 앵커를 넘겨 소비했을
            // 때에만 source flow 끝으로 되돌린다.
            let saved_equation_host_next_anchor = st.profile.hwpx_stored_layout()
                && st.col_count == 1
                && !para.controls.is_empty()
                && para
                    .controls
                    .iter()
                    .all(|ctrl| matches!(ctrl, Control::Equation(_)));
            if saved_equation_host_next_anchor {
                // 수식 host의 조판 높이를 다음 저장 VPOS로 되돌릴 근거는
                // 수식 control과 같은 위치의 source LineSeg가 서로 다른 높이를
                // 기록한 경우다. 두 높이가 일치하면 다음 앵커는 일반 본문 흐름의
                // 정상 간격이므로 이를 압축하면 후속 쪽 owner를 앞당긴다.
                let saved_equation_line_height_mismatch = para.line_segs.len()
                    == para.controls.len()
                    && para
                        .line_segs
                        .iter()
                        .zip(&para.controls)
                        .any(|(seg, ctrl)| {
                            matches!(ctrl, Control::Equation(equation)
                                if !is_synthetic_line_seg(seg)
                                    && seg.line_height > 0
                                    && equation.common.height > 0
                                    && seg.line_height != equation.common.height as i32)
                        });
                let source_host = para
                    .line_segs
                    .iter()
                    .rev()
                    .find(|seg| !is_synthetic_line_seg(seg));
                let source_next = paragraphs.get(para_idx + 1).and_then(|next| {
                    next.line_segs
                        .iter()
                        .find(|seg| !is_synthetic_line_seg(seg))
                });
                if let (Some(base), Some(source_host), Some(source_next)) =
                    (st.vpos_page_base, source_host, source_next)
                {
                    let source_host_y = st.vpos_col_anchor
                        + hwpunit_to_px(
                            (source_host.vertical_pos as i64 - base as i64) as i32,
                            self.dpi,
                        );
                    let source_next_y = st.vpos_col_anchor
                        + hwpunit_to_px(
                            (source_next.vertical_pos as i64 - base as i64) as i32,
                            self.dpi,
                        );
                    if saved_equation_line_height_mismatch
                        && source_next.vertical_pos > source_host.vertical_pos
                        && source_host_y >= 0.0
                        && source_next_y <= st.base_available_height() + 0.5
                        && st.current_height > source_next_y
                    {
                        st.align_flow_to(source_next_y);
                    }
                }
            }
        } else {
            // 쪽 첫 저장 줄이 제목 표(쪽·종이 기준 어울림 표) 바깥 아래에서 시작한 쪽은, 한/글처럼
            // 그 줄부터 저장 위치에 둔다. 쪽 원점은 0 이다. 제목 표 host 가 쪽을 열었든, 앞의
            // 빈 문단 뒤에 오든 같다. 흐름은 host 를 배치한 뒤 그 저장 줄 아래끝으로 맞춘다.
            // 미리 내리면 쪽을 거의 채운 어울림 표가 내려간 흐름 아래에서 자리를 못 찾아 쪼개진다.
            let page_opener = st
                .current_items
                .first()
                .and_then(crate::renderer::typeset::page_item_para_index)
                .unwrap_or(para_idx);
            let title_page = st.col_count == 1
                && (st.profile.hwpx_stored_layout() || st.profile.hwp5_stored_pagination_layout())
                && crate::renderer::layout::stored_page_square_preserves_source_origin(
                    paragraphs,
                    page_opener,
                    &st.layout,
                    self.dpi,
                );
            let title_page_start = title_page && st.current_items.is_empty();
            if title_page_start {
                st.record_vpos_column_anchor(st.current_height);
                st.record_vpos_page_origin(Some(0));
                st.record_vpos_lazy_origin(None);
                st.record_vpos_origin_provenance(true);
                // 원점만 바로잡는다. 이 쪽의 저장 사다리는 지금까지처럼 앞 간격 회수나
                // 뒤로 스냅하는 근거로 쓰지 않는다(그리는 쪽의 순차 흐름과 같게).
                st.record_vpos_ladder_validity(true);
            }
            // 절대 위치 표의 앵커 줄 뒤 TAC도 일반 글줄과 같은 저장 원점을
            // 소비한다. 앵커가 옆 차선에 남으면 그 줄의 끝과 표 아래의 다음
            // 저장 줄 사이에 빈 밴드가 있다. 이 간격을 paint에서 따로 더하지
            // 않고 공통 HeightCursor를 통해 fit와 실제 배치에 함께 전달한다.
            if title_page
                && !title_page_start
                && para.controls.iter().any(|control| {
                    matches!(control, Control::Table(table) if table.common.treat_as_char)
                })
                && !para.controls.iter().any(|control| {
                    matches!(control, Control::Table(table)
                        if !table.common.treat_as_char
                            && matches!(table.common.vert_rel_to,
                                crate::model::shape::VertRelTo::Page | crate::model::shape::VertRelTo::Paper))
                })
            {
                let spacing_before = styles
                    .para_styles
                    .get(para.para_shape_id as usize)
                    .map_or(0.0, |style| style.spacing_before);
                self.vpos_snap_current_height_with_storage(
                    st, para_idx, paragraphs, composed, styles, spacing_before, storage,
                )?;
            }
            // [hwpx-cowork] 2026-11-26 R6A: 표 칸 안 그릇 밖 쪽·종이 기준 자리차지 개체도 표를 놓기 전에 글 침범·붙들기 판정 판정 — 표 칸 목록도
            // 본문 글상자 안 개체와 같은 길(한/글 2022 기록 regression-20261103 A-149b4b3521b2
            //
            self.judge_page_bands_with_storage(st, para_idx, para, None, None, true, paragraphs, storage)?;
            self.place_fixed_cell_child(st, para_idx, para, measured_tables);
            // 표 문단: Phase 2에서 전환 예정. 현재는 기존 방식 호환용 stub.
            self.typeset_table_paragraph_with_storage(
                st,
                para_idx,
                para,
                composed.get(para_idx),
                paragraphs.get(para_idx + 1),
                styles,
                measured_tables,
                page_def,
                paragraphs,
                composed,
                storage,
            )?;
            // 그 쪽 제목 표 host 의 저장 줄(제목 표 앵커만 든 줄 포함)도 흐름을 차지한다. 그리는
            // 쪽은 이 줄을 그린 뒤 다음 문단을 잇는다.
            if title_page
                && st.current_items.iter().any(|item| {
                    matches!(item, PageItem::Table { para_index, control_index }
                        if *para_index == para_idx
                            && matches!(para.controls.get(*control_index),
                                Some(Control::Table(table))
                                    if !table.common.treat_as_char
                                        && matches!(table.common.text_wrap, crate::model::shape::TextWrap::Square)
                                        && matches!(table.common.vert_rel_to,
                                            crate::model::shape::VertRelTo::Page | crate::model::shape::VertRelTo::Paper)))
                })
            {
                if let Some(last) = para.line_segs.last() {
                    let bottom = last
                        .vertical_pos
                        .saturating_add(last.line_height)
                        .saturating_add(last.line_spacing);
                    let host_bottom = st.vpos_col_anchor + hwpunit_to_px(bottom, self.dpi);
                    if host_bottom > st.current_height {
                        st.align_flow_to(host_bottom);
                    }
                }
            }
        }
        Issue2424TypesetProfile::add(
            if has_table {
                &mut issue2424_prof.table_para
            } else {
                &mut issue2424_prof.text_para
            },
            issue2424_branch_started,
        );

        Ok(native_hwp5_footnote_break)
    }

    /// [hwpx-cowork] X2 flow0: 개체 크기·자리는 밀리기 전 본문 위끝에 칸 그림을 놓고,
    /// 기록과 줄 상자 겹침은 그 차지 상자와 겹치는 글자처럼 바깥 표 줄을 아래로 보낸다.
    fn place_fixed_cell_child(
        &self,
        st: &mut TypesetState,
        para_index: usize,
        para: &Paragraph,
        measured_tables: &[MeasuredTable],
    ) {
        use crate::renderer::float_placement::{
            fixed_cell_body_band, fixed_cell_rowbreak_child, fixed_cell_tac_object, nested_escaped_page_objects,
        };

        let [control @ Control::Table(table)] = para.controls.as_slice() else {
            return;
        };
        if para.text.chars().any(|ch| !ch.is_whitespace() && !ch.is_control() && ch != '\u{FFFC}') {
            return;
        }
        let common = if table.common.treat_as_char {
            fixed_cell_tac_object(table).map(|(_, _, _, common)| common)
        } else {
            fixed_cell_rowbreak_child(table, &st.layout.body_area, self.dpi)
                .map(|(_, _, common)| common)
        };
        let Some(common) = common else { return; };
        let Some(measured) = measured_tables.iter().find(|m| m.para_index == para_index && m.control_index == 0) else {
            return;
        };
        let column = st.inline_flow_column();
        let anchor = st.current_height;
        let Some(band) = fixed_cell_body_band(common, &column, anchor, self.dpi) else {
            return;
        };
        let bottom = band.y + band.height;
        let spacing = para.line_segs.first().map_or(0, |seg| seg.line_spacing.max(0));
        let outer_margin = i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom);
        let host_height = measured.total_height + hwpunit_to_px(spacing + outer_margin, self.dpi);
        if table.common.treat_as_char {
            if band.y >= anchor + measured.total_height || bottom + host_height > st.base_available_height() {
                return;
            }
        } else if bottom >= st.base_available_height() {
            return;
        }
        st.preplace_page_band(PageBandRecord {
            page: st.pages.len(),
            para_index,
            control_index: 0,
            nested: nested_escaped_page_objects(control).len() + 1,
            top: band.y,
            bottom,
            zone_offset: st.current_zone_y_offset,
            square: None,
        });
        // [hwpx-cowork] X2 flow0: 부동 바깥 표는 첫 조각을 원래 본문 위끝에서 연다.
        if table.common.treat_as_char {
            st.apply_visible_float_exclusions(measured.total_height, Some(para_index));
        }
    }

    /// [hwpx-cowork] 2026-11-26 R4P3 → R6A: 앵커 첫 줄보다 먼저 이 문단의 차수 0 개체를 글 침범·붙들기 판정으로 판정한다(문단 차례 · 조판 부호
    /// 차례). 조판 부호 자신(`nested` 0) 다음에 그 안(글상자 글·표 칸)의 그릇 밖 쪽·종이 기준 자리차지 개체(1..)도 같은 판정 — 한/글
    ///
    /// 앵커와 함께)은 실측이 없어 종전대로(아무것도 안 함) 둔다. `first_line_lead` = 앵커 첫 줄 아래끝까지(앞 간격 + 첫 줄 전진) —
    /// 없으면 붙들기 갈래가 '앵커 줄에 걸림'을 보지 않는다. `nested_only` 면 조판 부호 자신은 판정하지 않는다(표 문단).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn judge_page_bands_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        first_line_lead: Option<f64>,
        band_table_height: Option<f64>,
        nested_only: bool,
        paragraphs: &[Paragraph],
        storage: &S,
    ) -> Result<(), S::Error> {
        for _ in 0..2 {
            let anchor_flow_y = st.current_height;
            let anchor_line_bottom = first_line_lead.map(|lead| anchor_flow_y + lead);
            let mut advanced = false;
            let mut reflow = false;
            'controls: for control_index in 0..para.controls.len() {
                let nested_count = para
                    .controls
                    .get(control_index)
                    .map_or(0, |c| crate::renderer::float_placement::nested_escaped_page_objects(c).len());
                let first = usize::from(nested_only);
                for nested in first..=nested_count {
                    let Some(judged) = st.page_band_verdict_at(
                        para_idx,
                        para,
                        control_index,
                        nested,
                        anchor_flow_y,
                        anchor_line_bottom,
                        band_table_height,
                    ) else {
                        continue;
                    };
                    match judged.verdict {
                        PageBandVerdict::Place => {
                            // [hwpx-cowork] 2026-12-21 ups093 fl_reltb: 쪽 기준 띠 표는 그대로 놓은 쪽을 남긴다 — 앵커 줄이 띠에 밀려
                            // 쪽을 넘쳐도 표는 이 쪽(`band_table_place_pages`, 소비 = section.rs 띠 표 항목).
                            if nested == 0
                                && crate::renderer::float_placement::page_band_table(para)
                                    .is_some_and(|t| matches!(para.controls.get(control_index), Some(Control::Table(c)) if std::ptr::eq(&**c, t)))
                            {
                                st.note_band_table_place_page(para_idx, judged.record.page);
                            }
                            st.preplace_page_band(judged.record)
                        }
                        PageBandVerdict::Reflow
                            if nested == 0
                                && st.col_count == 1
                                && crate::renderer::float_placement::page_band_table(para).is_none()
                                && !st.stored_page_top_agrees_with_band(paragraphs, judged.record.bottom, self.dpi) =>
                        {
                            st.trace_fallback(para_idx, "object.band.stored_page_top");
                        }
                        PageBandVerdict::Reflow if st.reflow_ready() => {
                            st.request_reflow(judged.record);
                            reflow = true;
                            break 'controls;
                        }
                        PageBandVerdict::NextPageWithAnchor if nested == 0 => {
                            st.advance_column_or_new_page_with_storage(storage)?;
                            advanced = true;
                            break 'controls;
                        }
                        // 다시 조판할 사본이 없는 쪽의 다시 조판과 개체만 넘기는 넘김은 개체를 놓는 자리의 종전 길.
                        PageBandVerdict::Reflow
                        | PageBandVerdict::NextPage
                        | PageBandVerdict::NextPageWithAnchor => {
                            // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.band.defer_to_object_path
                            st.trace_fallback(para_idx, "object.band.defer_to_object_path");
                        }
                    }
                }
            }
            if !advanced || reflow {
                break;
            }
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-11-27 R8T compatlimit 원인 2·3: 문단 기준 + 본문 제한 자리차지 그림·도형이 앵커 줄과 함께 다음 쪽으로
    /// 가야 하는 두 갈래를 앵커 첫 줄보다 먼저 판정한다(쪽 기준 개체의 `NextPageWithAnchor` 와 같은 길 — 앵커 줄에서 쪽 넘김).
    ///
    ///     . 다음 쪽에서는 보통 첫 배치라 세로 오프셋이 그대로다. 한/글 2022 값 compatlimits(HWP201X)
    ///      picture-edge-1-0: 다음 쪽 그림 0..8000·뒤 글 8000, picture-edge-1-2000: 그림 2000..10000·뒤 글 10000.
    ///   ② 개체는 들어가지만(늘린 한계 포함) doNotAdjustEmptyAnchorLine 로 개체 아래로 내려간 빈 앵커 줄이 쪽 끝을
    ///      넘으면 한/글은 문단과 그 개체를 함께 다음 쪽으로 넘긴다. 한/글 2022 값 compatlimith(Hunmin) picture-edge-*-0:
    ///      그림 59400..67400 이 늘린 한계 안 → 앵커 줄 67400 + 1100 > 65762 → 다음 쪽 그림 0..8000·앵커 줄 8000·뒤 글 9980.
    /// 단 하나·저장 줄 없는 계산 흐름만(`restricted_object_host_top` 이 주는 앵커 위끝), 쪽 맨 위 앵커는 넘기지 않는다(진행 보장).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn judge_para_object_anchor_break_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        next: Option<&Paragraph>,
        formatted: &crate::renderer::typeset::paragraph::metrics::FormattedParagraph,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
        storage: &S,
    ) -> Result<(), S::Error> {
        if st.col_count != 1 || st.current_items.is_empty() || !para.line_segs.iter().all(|line| {
            line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        }) {
            return Ok(());
        }
        let Some(host_top) = st.restricted_object_host_top(para_idx, para, st.current_height, self.dpi)
            .filter(|&top| top > 0.5)
        else {
            return Ok(());
        };
        let available = st.available_height();
        let extension = st.restricted_object_limit_extension(styles);
        let mut anchor_break = false;
        let mut any_overflow = false;
        for control in &para.controls {
            let Some((common, overflows)) = crate::renderer::float_placement::restricted_para_object_overflows(
                control, host_top, available, extension, self.dpi,
            ) else {
                continue;
            };
            if common.text_wrap != crate::model::shape::TextWrap::TopAndBottom || !overflows {
                continue;
            }
            any_overflow = true;
            if common.prevent_page_break != 0 {
                anchor_break = true;
            }
        }
        if !anchor_break && !any_overflow && styles.flow_options.keep_empty_anchor_line {
            if let Some((_, band)) = crate::renderer::compatible_picture_successor(para, next, styles, self.dpi) {
                let line_height = formatted.line_heights.first().copied().unwrap_or(0.0);
                let y = if styles.flow_options.prev_spacing_beneath { 0.0 } else { formatted.spacing_before };
                let top = if y < band.end && y + line_height > band.start { band.end } else { y };
                anchor_break = host_top + top + line_height > available + 0.5;
            }
        }
        if anchor_break {
            st.advance_column_or_new_page_with_storage(storage)?;
        }
        Ok(())
    }
}
